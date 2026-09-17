import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    finArEntry: { findMany: vi.fn(), count: vi.fn() },
  },
}));

import { db } from '@/shared/db/client';
import { ageBalance, ReceivablesService, type AgingBuckets } from './service';

function emptyBuckets(): AgingBuckets {
  return { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0, total: 0 };
}

describe('receivables aging', () => {
  const asOf = new Date('2026-08-31T00:00:00.000Z');

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['current', '2026-08-31', 'current'],
    ['1-30', '2026-08-01', 'days1To30'],
    ['31-60', '2026-07-02', 'days31To60'],
    ['61-90', '2026-06-02', 'days61To90'],
    ['over 90', '2026-06-01', 'over90'],
  ] as const)('classifies the %s boundary deterministically', (_label, due, bucket) => {
    const buckets = emptyBuckets();

    ageBalance(new Date(`${due}T00:00:00.000Z`), 25, asOf, buckets);

    expect(buckets[bucket]).toBe(25);
    expect(buckets.total).toBe(25);
  });

  it('lists only positive tenant receivables with pagination', async () => {
    vi.mocked(db.finArEntry.findMany).mockResolvedValue([]);
    vi.mocked(db.finArEntry.count).mockResolvedValue(22);
    const service = new ReceivablesService();

    const result = await service.list('org-a', {
      page: 2,
      pageSize: 20,
      customerId: 'customer-1',
      overdue: true,
    });

    expect(db.finArEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: 'org-a',
          balance: { gt: 0 },
          customerId: 'customer-1',
          dueDate: { lt: expect.any(Date) },
        },
        skip: 20,
        take: 20,
      })
    );
    expect(result.totalPages).toBe(2);
  });

  it('returns rounded consolidated and per-customer aging totals', async () => {
    vi.mocked(db.finArEntry.findMany).mockResolvedValue([
      {
        id: 'ar-1', customerId: 'customer-1', amount: 10.005, balance: 0,
        dueDate: new Date('2026-08-31T00:00:00.000Z'), customer: { id: 'customer-1' },
        invoice: { status: 'SENT', updatedAt: asOf, paymentApplications: [] },
      },
      {
        id: 'ar-2', customerId: 'customer-1', amount: 20, balance: 20,
        dueDate: new Date('2026-07-01T00:00:00.000Z'), customer: { id: 'customer-1' },
        invoice: { status: 'SENT', updatedAt: asOf, paymentApplications: [] },
      },
    ] as never);
    const service = new ReceivablesService();

    const result = await service.aging('org-a', asOf);

    expect(db.finArEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-a', invoice: { issueDate: { lte: asOf } } },
      })
    );
    expect(result.buckets).toEqual({
      current: 10.01,
      days1To30: 0,
      days31To60: 0,
      days61To90: 20,
      over90: 0,
      total: 30.01,
    });
    expect(result.customers).toHaveLength(1);
    expect(result.customers[0].buckets.total).toBe(30.01);
  });

  it('reconstructs the balance at the cutoff instead of using today\'s mutable balance', async () => {
    vi.mocked(db.finArEntry.findMany).mockResolvedValue([{
      id: 'ar-1', customerId: 'customer-1', amount: 100, balance: 0,
      dueDate: new Date('2026-08-15T00:00:00.000Z'), customer: { id: 'customer-1' },
      invoice: {
        status: 'PAID', updatedAt: new Date('2026-09-02T00:00:00.000Z'),
        paymentApplications: [{
          amount: 100,
          createdAt: new Date('2026-08-01T00:00:00.000Z'),
          payment: { date: new Date('2026-09-01T00:00:00.000Z'), reversedAt: null },
        }],
      },
    }] as never);

    const result = await new ReceivablesService().aging('org-a', asOf);

    expect(result.buckets.total).toBe(100);
  });

  it('uses the payment date rather than application insertion time at the cutoff', async () => {
    vi.mocked(db.finArEntry.findMany).mockResolvedValue([{
      id: 'ar-1', customerId: 'customer-1', amount: 100, balance: 0,
      dueDate: new Date('2026-08-15T00:00:00.000Z'), customer: { id: 'customer-1' },
      invoice: {
        status: 'PAID', updatedAt: asOf,
        paymentApplications: [{
          amount: 40,
          createdAt: new Date('2026-09-10T00:00:00.000Z'),
          payment: { date: new Date('2026-08-20T00:00:00.000Z'), reversedAt: null },
        }],
      },
    }] as never);

    const result = await new ReceivablesService().aging('org-a', asOf);

    expect(result.buckets.total).toBe(60);
  });

  it('keeps a cancelled invoice in periods before cancellation and removes it afterward', async () => {
    vi.mocked(db.finArEntry.findMany).mockResolvedValue([{
      id: 'ar-1', customerId: 'customer-1', amount: 80, balance: 0,
      dueDate: new Date('2026-08-15T00:00:00.000Z'), customer: { id: 'customer-1' },
      invoice: {
        status: 'CANCELLED',
        updatedAt: new Date('2026-09-01T12:00:00.000Z'),
        paymentApplications: [],
      },
    }] as never);
    const service = new ReceivablesService();

    expect((await service.aging('org-a', asOf)).buckets.total).toBe(80);
    expect((await service.aging('org-a', new Date('2026-09-02T00:00:00.000Z'))).buckets.total).toBe(0);
  });
});
