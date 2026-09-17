import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { decimal, money } from '@/shared/domain';
import { ageBalance, type AgingBuckets } from '@/modules/finance/receivables/service';

interface ListOptions {
  page: number;
  pageSize: number;
  vendorId?: string;
  overdue?: boolean;
}

export class PayablesService {
  async list(orgId: string, options: ListOptions) {
    const where: Prisma.FinApEntryWhereInput = {
      orgId,
      balance: { gt: 0 },
      ...(options.vendorId ? { vendorId: options.vendorId } : {}),
      ...(options.overdue ? { dueDate: { lt: new Date() } } : {}),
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
      data: data.map((row) => ({ ...row, daysPastDue: Math.max(0, Math.floor((Date.now() - row.dueDate.getTime()) / 86_400_000)) })),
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
    const buckets: AgingBuckets = { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0, total: 0 };
    const byVendor = new Map<string, { vendor: typeof entries[number]['vendor']; buckets: AgingBuckets }>();
    for (const entry of entries) {
      const cancelledByCutoff = entry.bill.status === 'CANCELLED' && entry.bill.updatedAt <= asOf;
      const appliedByCutoff = entry.bill.paymentApplications.reduce((sum, application) => {
        const payment = application.payment;
        const effective = payment.date <= asOf &&
          (!payment.reversedAt || payment.reversedAt > asOf);
        return effective ? sum + decimal(application.amount) : sum;
      }, 0);
      const balance = cancelledByCutoff
        ? 0
        : Math.max(0, money(decimal(entry.amount) - appliedByCutoff));
      if (balance <= 0) continue;
      ageBalance(entry.dueDate, balance, asOf, buckets);
      const group = byVendor.get(entry.vendorId) ?? {
        vendor: entry.vendor,
        buckets: { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0, total: 0 },
      };
      ageBalance(entry.dueDate, balance, asOf, group.buckets);
      byVendor.set(entry.vendorId, group);
    }
    for (const key of Object.keys(buckets) as Array<keyof AgingBuckets>) buckets[key] = money(buckets[key]);
    for (const group of byVendor.values()) {
      for (const key of Object.keys(group.buckets) as Array<keyof AgingBuckets>) {
        group.buckets[key] = money(group.buckets[key]);
      }
    }
    return { asOf, buckets, vendors: [...byVendor.values()] };
  }
}
