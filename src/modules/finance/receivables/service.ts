import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { businessDateFor } from '@/shared/db/erp';
import { sumDecimals, toDecimal, type Decimal, type DecimalValue } from '@/shared/money';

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

/**
 * Open balance of a receivable or payable at a cutoff: the original amount less every
 * payment application dated on or before the cutoff and not reversed by then.
 */
export function balanceAsOf(
  amount: DecimalValue,
  applications: Array<{ amount: DecimalValue; payment: { date: Date; reversedAt: Date | null } }>,
  asOf: Date,
  cancelledByCutoff: boolean
): Decimal {
  if (cancelledByCutoff) return toDecimal(0);
  const applied = sumDecimals(
    applications
      .filter(({ payment }) => payment.date <= asOf && (!payment.reversedAt || payment.reversedAt > asOf))
      .map((application) => application.amount)
  );
  const balance = toDecimal(amount).minus(applied);
  return balance.isNegative() ? toDecimal(0) : balance;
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

  async aging(orgId: string, asOf = new Date()) {
    const entries = await db.finArEntry.findMany({
      where: { orgId, invoice: { issueDate: { lte: asOf } } },
      include: {
        customer: true,
        invoice: {
          include: {
            paymentApplications: { include: { payment: true } },
          },
        },
      },
      orderBy: { dueDate: 'asc' },
    });
    const buckets = emptyAgingBuckets();
    const byCustomer = new Map<string, { customer: typeof entries[number]['customer']; buckets: AgingBuckets }>();
    for (const entry of entries) {
      const cancelledByCutoff = entry.invoice.status === 'CANCELLED' && entry.invoice.updatedAt <= asOf;
      const balance = balanceAsOf(entry.amount, entry.invoice.paymentApplications, asOf, cancelledByCutoff);
      if (balance.lessThanOrEqualTo(0)) continue;
      ageBalance(entry.dueDate, balance, asOf, buckets);
      const group = byCustomer.get(entry.customerId) ?? {
        customer: entry.customer,
        buckets: emptyAgingBuckets(),
      };
      ageBalance(entry.dueDate, balance, asOf, group.buckets);
      byCustomer.set(entry.customerId, group);
    }
    return { asOf, buckets, customers: [...byCustomer.values()] };
  }
}
