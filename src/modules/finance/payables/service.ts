import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { businessDateFor } from '@/shared/db/erp';
import { endOfDay } from '@/shared/business-date';
import { ageOpenItems, daysPastDue, openItemsAsOf } from '@/modules/finance/receivables/service';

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

  /** Aging at a cutoff; by default the end of the organization's current day. */
  async aging(orgId: string, cutoff?: Date) {
    const asOf = cutoff ?? endOfDay(await businessDateFor(db, orgId));
    const items = await openItemsAsOf('payables', orgId, asOf);
    const vendors = await db.purVendor.findMany({
      where: { orgId, id: { in: [...new Set(items.map((item) => item.partnerId))] } },
    });
    const { buckets, groups } = ageOpenItems(items, vendors, asOf);
    return {
      asOf,
      buckets,
      vendors: groups.map((group) => ({ vendor: group.partner, buckets: group.buckets })),
    };
  }
}
