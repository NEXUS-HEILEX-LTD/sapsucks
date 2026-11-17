import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { businessDateFor } from '@/shared/db/erp';
import { endOfDay } from '@/shared/business-date';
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
 * Open receivable or payable items at a cutoff, computed in the database: documents issued by the
 * cutoff and not cancelled by then, less the payment applications whose payment is dated on or
 * before the cutoff and was not reversed by then. Only items with a balance are returned, so
 * settled history is never loaded.
 */
export async function openItemsAsOf(
  ledger: keyof typeof LEDGERS,
  orgId: string,
  asOf: Date
): Promise<OpenItem[]> {
  const tables = LEDGERS[ledger];
  // Timestamp columns hold UTC; compare against the cutoff in UTC whatever the session time zone.
  const cutoff = Prisma.sql`(CAST(${asOf.toISOString()} AS timestamptz) AT TIME ZONE 'UTC')`;
  const applied = Prisma.sql`COALESCE(SUM(application."amount") FILTER (
    WHERE payment."date" <= CAST(${cutoff} AS date)
      AND (payment."reversed_at" IS NULL OR payment."reversed_at" > ${cutoff})
  ), 0)`;
  return db.$queryRaw<OpenItem[]>(Prisma.sql`
    SELECT entry.${tables.partnerKey} AS "partnerId", entry."due_date" AS "dueDate",
      entry."amount" - ${applied} AS "balance"
    FROM ${tables.entries} AS entry
    JOIN ${tables.documents} AS document ON document."id" = entry.${tables.documentKey}
    LEFT JOIN "fin_payment_applications" AS application ON application.${tables.documentKey} = entry.${tables.documentKey}
    LEFT JOIN "fin_payments" AS payment ON payment."id" = application."payment_id"
    WHERE entry."org_id" = ${orgId}
      AND document."issue_date" <= ${cutoff}
      AND NOT (document."status" = 'CANCELLED' AND document."updated_at" <= ${cutoff})
    GROUP BY entry."id", entry.${tables.partnerKey}, entry."due_date", entry."amount"
    HAVING entry."amount" - ${applied} > 0
    ORDER BY entry."due_date"
  `);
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
        orderBy: { dueDate: 'asc' },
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

  /** Aging at a cutoff; by default the end of the organization's current day. */
  async aging(orgId: string, cutoff?: Date) {
    const asOf = cutoff ?? endOfDay(await businessDateFor(db, orgId));
    const items = await openItemsAsOf('receivables', orgId, asOf);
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
