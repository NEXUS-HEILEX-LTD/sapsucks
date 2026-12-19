import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { businessDateFor } from '@/shared/db/erp';
import {
  addDays,
  businessDate,
  calendarDay,
  endOfDay,
  endOfDayInTimeZone,
  organizationTimeZone,
} from '@/shared/business-date';
import { organizationSettings } from '@/shared/db/organization-defaults';
import { toDecimal, type Decimal, type DecimalValue } from '@/shared/money';

interface ListOptions {
  page: number;
  pageSize: number;
  customerId?: string;
  overdue?: boolean;
}

export interface AgingBuckets {
  current: Decimal;
  days1To30: Decimal;
  days31To60: Decimal;
  days61To90: Decimal;
  over90: Decimal;
  total: Decimal;
}

export function emptyAgingBuckets(): AgingBuckets {
  return {
    current: toDecimal(0),
    days1To30: toDecimal(0),
    days31To60: toDecimal(0),
    days61To90: toDecimal(0),
    over90: toDecimal(0),
    total: toDecimal(0),
  };
}

/** Whole calendar days a due date lies before today (0 when not yet due). */
export function daysPastDue(dueDate: Date, today: Date): number {
  const due = Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth(), dueDate.getUTCDate());
  return Math.max(0, Math.round((today.getTime() - due) / 86_400_000));
}

export function ageBalance(dueDate: Date, balance: DecimalValue, asOf: Date, buckets: AgingBuckets) {
  const amount = toDecimal(balance);
  const days = Math.floor((asOf.getTime() - dueDate.getTime()) / 86_400_000);
  const bucket: keyof AgingBuckets = days <= 0
    ? 'current'
    : days <= 30
      ? 'days1To30'
      : days <= 60
        ? 'days31To60'
        : days <= 90
          ? 'days61To90'
          : 'over90';
  buckets[bucket] = buckets[bucket].plus(amount);
  buckets.total = buckets.total.plus(amount);
}

interface OpenItem {
  partnerId: string;
  dueDate: Date;
  balance: Prisma.Decimal;
}

const LEDGERS = {
  receivables: {
    entries: Prisma.raw('"fin_ar_entries"'),
    documents: Prisma.raw('"sales_invoices"'),
    documentKey: Prisma.raw('"invoice_id"'),
    partnerKey: Prisma.raw('"customer_id"'),
  },
  payables: {
    entries: Prisma.raw('"fin_ap_entries"'),
    documents: Prisma.raw('"pur_bills"'),
    documentKey: Prisma.raw('"bill_id"'),
    partnerKey: Prisma.raw('"vendor_id"'),
  },
} as const;

/**
 * Open receivable or payable items as of a calendar day, computed in the database: documents
 * issued by that day (opening balances: brought over by that day, on the cut-over date, as in the
 * ledger) and not cancelled by its end, less the payment applications made by that day whose payment
 * was not reversed by its end, and less the credit notes and write-offs in effect on that day.
 * Calendar dates (those of invoices, payments, credit notes and write-offs) compare with the day;
 * instants (reversals of payments, cancellations of invoices and bills) with the end of the day in
 * the organization's time zone. Only items with a balance are returned, so settled history is never
 * loaded.
 */
export async function openItemsAsOf(
  ledger: keyof typeof LEDGERS,
  orgId: string,
  asOf: Date,
  timeZone: string
): Promise<OpenItem[]> {
  const tables = LEDGERS[ledger];
  const day = calendarDay(asOf);
  const dayParam = day.toISOString().slice(0, 10);
  const nextDayParam = addDays(day, 1).toISOString().slice(0, 10);
  // Timestamp columns hold UTC wall-clock time; convert the instant to UTC whatever the session
  // time zone.
  const endOfLocalDay = Prisma.sql`(CAST(${endOfDayInTimeZone(day, timeZone).toISOString()} AS timestamptz) AT TIME ZONE 'UTC')`;
  // An application counts from the day it was made (the payment date when made with the payment),
  // so applying an on-account payment later does not change earlier periods.
  const applied = Prisma.sql`COALESCE(SUM(application."amount") FILTER (
    WHERE application."applied_on" <= CAST(${dayParam} AS date)
      AND (payment."reversed_at" IS NULL OR payment."reversed_at" > ${endOfLocalDay})
  ), 0)`;
  // Credit notes and write-offs count from their date until the day they were undone, like their
  // journals.
  const corrected = ledger === 'receivables'
    ? Prisma.sql`COALESCE((
        SELECT SUM(correction."amount")
        FROM (
          SELECT "invoice_id", "total" AS "amount", "date", "cancelled_on" FROM "sales_credit_notes"
          UNION ALL SELECT "invoice_id", "amount", "date", "cancelled_on" FROM "sales_write_offs"
        ) AS correction
        WHERE correction."invoice_id" = entry."invoice_id"
          AND correction."date" <= CAST(${dayParam} AS date)
          AND (correction."cancelled_on" IS NULL OR correction."cancelled_on" > CAST(${dayParam} AS date))
      ), 0)`
    : Prisma.sql`0`;
  return db.$queryRaw<OpenItem[]>(Prisma.sql`
    SELECT entry.${tables.partnerKey} AS "partnerId", entry."due_date" AS "dueDate",
      entry."amount" - ${applied} - ${corrected} AS "balance"
    FROM ${tables.entries} AS entry
    JOIN ${tables.documents} AS document ON document."id" = entry.${tables.documentKey}
    LEFT JOIN "fin_payment_applications" AS application ON application.${tables.documentKey} = entry.${tables.documentKey}
    LEFT JOIN "fin_payments" AS payment ON payment."id" = application."payment_id"
    WHERE entry."org_id" = ${orgId}
      AND COALESCE(document."opening_date", document."issue_date") < CAST(${nextDayParam} AS timestamp)
      AND NOT (document."status" = 'CANCELLED' AND document."updated_at" <= ${endOfLocalDay})
    GROUP BY entry."id", entry.${tables.partnerKey}, entry."due_date", entry."amount"
    HAVING entry."amount" - ${applied} - ${corrected} > 0
    ORDER BY entry."due_date"
  `);
}

/**
 * The calendar day an aging report is as of (the cutoff's day, or the organization's current day)
 * as its last millisecond, and the organization's time zone.
 */
export async function agingCutoff(orgId: string, cutoff?: Date, now = new Date()) {
  const timeZone = organizationTimeZone(await organizationSettings(db, orgId));
  const day = cutoff ? calendarDay(cutoff) : businessDate(now, timeZone);
  return { asOf: endOfDay(day), timeZone };
}

/** Ages open items into consolidated and per-partner buckets. */
export function ageOpenItems<P extends { id: string }>(items: OpenItem[], partners: P[], asOf: Date) {
  const buckets = emptyAgingBuckets();
  const partnerById = new Map(partners.map((partner) => [partner.id, partner]));
  const byPartner = new Map<string, { partner: P; buckets: AgingBuckets }>();
  for (const item of items) {
    const partner = partnerById.get(item.partnerId);
    if (!partner) continue;
    ageBalance(item.dueDate, item.balance, asOf, buckets);
    const group = byPartner.get(item.partnerId) ?? { partner, buckets: emptyAgingBuckets() };
    ageBalance(item.dueDate, item.balance, asOf, group.buckets);
    byPartner.set(item.partnerId, group);
  }
  return { buckets, groups: [...byPartner.values()] };
}

export class ReceivablesService {
  async list(orgId: string, options: ListOptions) {
    // Due dates are calendar days: a receivable is overdue from the day after it is due.
    const today = await businessDateFor(db, orgId);
    const where: Prisma.FinArEntryWhereInput = {
      orgId,
      balance: { gt: 0 },
      ...(options.customerId ? { customerId: options.customerId } : {}),
      ...(options.overdue ? { dueDate: { lt: today } } : {}),
    };
    const [data, total] = await Promise.all([
      db.finArEntry.findMany({
        where,
        include: { customer: true, invoice: true },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.finArEntry.count({ where }),
    ]);
    return {
      data: data.map((row) => ({ ...row, daysPastDue: daysPastDue(row.dueDate, today) })),
      total,
      page: options.page,
      pageSize: options.pageSize,
      totalPages: Math.ceil(total / options.pageSize),
    };
  }

  /** Aging as of a calendar day; by default the organization's current day. */
  async aging(orgId: string, cutoff?: Date) {
    const { asOf, timeZone } = await agingCutoff(orgId, cutoff);
    const items = await openItemsAsOf('receivables', orgId, asOf, timeZone);
    const customers = await db.salesCustomer.findMany({
      where: { orgId, id: { in: [...new Set(items.map((item) => item.partnerId))] } },
    });
    const { buckets, groups } = ageOpenItems(items, customers, asOf);
    return {
      asOf,
      buckets,
      customers: groups.map((group) => ({ customer: group.partner, buckets: group.buckets })),
    };
  }
}
