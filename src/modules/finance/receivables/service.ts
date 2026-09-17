import type { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { decimal, money } from '@/shared/domain';

interface ListOptions {
  page: number;
  pageSize: number;
  customerId?: string;
  overdue?: boolean;
}

export interface AgingBuckets {
  current: number;
  days1To30: number;
  days31To60: number;
  days61To90: number;
  over90: number;
  total: number;
}

export function ageBalance(dueDate: Date, balance: number, asOf: Date, buckets: AgingBuckets) {
  const days = Math.floor((asOf.getTime() - dueDate.getTime()) / 86_400_000);
  if (days <= 0) buckets.current += balance;
  else if (days <= 30) buckets.days1To30 += balance;
  else if (days <= 60) buckets.days31To60 += balance;
  else if (days <= 90) buckets.days61To90 += balance;
  else buckets.over90 += balance;
  buckets.total += balance;
}

export class ReceivablesService {
  async list(orgId: string, options: ListOptions) {
    const where: Prisma.FinArEntryWhereInput = {
      orgId,
      balance: { gt: 0 },
      ...(options.customerId ? { customerId: options.customerId } : {}),
      ...(options.overdue ? { dueDate: { lt: new Date() } } : {}),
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
      data: data.map((row) => ({ ...row, daysPastDue: Math.max(0, Math.floor((Date.now() - row.dueDate.getTime()) / 86_400_000)) })),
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
    const buckets: AgingBuckets = { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0, total: 0 };
    const byCustomer = new Map<string, { customer: typeof entries[number]['customer']; buckets: AgingBuckets }>();
    for (const entry of entries) {
      const cancelledByCutoff = entry.invoice.status === 'CANCELLED' && entry.invoice.updatedAt <= asOf;
      const appliedByCutoff = entry.invoice.paymentApplications.reduce((sum, application) => {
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
      const group = byCustomer.get(entry.customerId) ?? {
        customer: entry.customer,
        buckets: { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0, total: 0 },
      };
      ageBalance(entry.dueDate, balance, asOf, group.buckets);
      byCustomer.set(entry.customerId, group);
    }
    for (const key of Object.keys(buckets) as Array<keyof AgingBuckets>) buckets[key] = money(buckets[key]);
    for (const group of byCustomer.values()) {
      for (const key of Object.keys(group.buckets) as Array<keyof AgingBuckets>) {
        group.buckets[key] = money(group.buckets[key]);
      }
    }
    return { asOf, buckets, customers: [...byCustomer.values()] };
  }
}
