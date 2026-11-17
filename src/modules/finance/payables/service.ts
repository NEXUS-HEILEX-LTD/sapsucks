import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { businessDateFor } from '@/shared/db/erp';
import {
  ageBalance,
  balanceAsOf,
  daysPastDue,
  emptyAgingBuckets,
  type AgingBuckets,
} from '@/modules/finance/receivables/service';

interface ListOptions {
  page: number;
  pageSize: number;
  vendorId?: string;
  overdue?: boolean;
}

export class PayablesService {
  async list(orgId: string, options: ListOptions) {
    // Due dates are calendar days: a payable is overdue from the day after it is due.
    const today = await businessDateFor(db, orgId);
    const where: Prisma.FinApEntryWhereInput = {
      orgId,
      balance: { gt: 0 },
      ...(options.vendorId ? { vendorId: options.vendorId } : {}),
      ...(options.overdue ? { dueDate: { lt: today } } : {}),
    };
    const [data, total] = await Promise.all([
      db.finApEntry.findMany({
        where,
        include: { vendor: true, bill: true },
        orderBy: { dueDate: 'asc' },
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      db.finApEntry.count({ where }),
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
    const entries = await db.finApEntry.findMany({
      where: { orgId, bill: { issueDate: { lte: asOf } } },
      include: {
        vendor: true,
        bill: {
          include: {
            paymentApplications: { include: { payment: true } },
          },
        },
      },
      orderBy: { dueDate: 'asc' },
    });
    const buckets = emptyAgingBuckets();
    const byVendor = new Map<string, { vendor: typeof entries[number]['vendor']; buckets: AgingBuckets }>();
    for (const entry of entries) {
      const cancelledByCutoff = entry.bill.status === 'CANCELLED' && entry.bill.updatedAt <= asOf;
      const balance = balanceAsOf(entry.amount, entry.bill.paymentApplications, asOf, cancelledByCutoff);
      if (balance.lessThanOrEqualTo(0)) continue;
      ageBalance(entry.dueDate, balance, asOf, buckets);
      const group = byVendor.get(entry.vendorId) ?? {
        vendor: entry.vendor,
        buckets: emptyAgingBuckets(),
      };
      ageBalance(entry.dueDate, balance, asOf, group.buckets);
      byVendor.set(entry.vendorId, group);
    }
    return { asOf, buckets, vendors: [...byVendor.values()] };
  }
}
