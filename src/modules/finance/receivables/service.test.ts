import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    organization: { findUnique: vi.fn(async () => ({ settings: { timezone: 'UTC' } })) },
    finArEntry: { findMany: vi.fn(), count: vi.fn() },
    salesCustomer: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

import { db } from '@/shared/db/client';
import { Prisma } from '@prisma/client';
import { ageBalance, ageOpenItems, emptyAgingBuckets, openItemsAsOf, ReceivablesService } from './service';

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
    const buckets = emptyAgingBuckets();

    ageBalance(new Date(`${due}T00:00:00.000Z`), 25, asOf, buckets);

    expect(buckets[bucket]).toEqual(25);
    expect(buckets.total).toEqual(25);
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

  it('ages open items consolidated and per customer', async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([
      { partnerId: 'customer-1', dueDate: new Date('2026-08-31T00:00:00.000Z'), balance: new Prisma.Decimal('10.01') },
      { partnerId: 'customer-1', dueDate: new Date('2026-07-01T00:00:00.000Z'), balance: new Prisma.Decimal(20) },
      { partnerId: 'customer-2', dueDate: new Date('2026-08-20T00:00:00.000Z'), balance: new Prisma.Decimal(5) },
    ] as never);
    vi.mocked(db.salesCustomer.findMany).mockResolvedValue([
      { id: 'customer-1', name: 'One' },
      { id: 'customer-2', name: 'Two' },
    ] as never);

    const result = await new ReceivablesService().aging('org-a', asOf);

    expect(db.salesCustomer.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-a', id: { in: ['customer-1', 'customer-2'] } },
    });
    expect(result.buckets).toEqual({
      current: 10.01,
      days1To30: 5,
      days31To60: 0,
      days61To90: 20,
      over90: 0,
      total: 35.01,
    });
    expect(result.customers.map((group) => [group.customer.id, group.buckets.total.toFixed(2)])).toEqual([
      ['customer-1', '30.01'],
      ['customer-2', '5.00'],
    ]);
  });

  it('computes open balances at the cutoff in the database', async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([] as never);

    await openItemsAsOf('receivables', 'org-a', asOf, 'America/Los_Angeles');

    const query = vi.mocked(db.$queryRaw).mock.calls[0][0] as unknown as { sql: string; values: unknown[] };
    // Payments count when dated by the cutoff and not reversed by then; cancellations after the
    // cutoff do not remove the invoice from earlier periods; only open items come back.
    expect(query.sql).toContain('application."applied_on" <= CAST(');
    expect(query.sql).toContain('payment."reversed_at" IS NULL OR payment."reversed_at" >');
    expect(query.sql).toContain('NOT (document."status" = \'CANCELLED\' AND document."updated_at" <=');
    // An opening balance counts from the cut-over date, as in the ledger, not from its issue date.
    expect(query.sql).toContain('COALESCE(document."opening_date", document."issue_date") < CAST(');
    expect(query.sql).toContain('"fin_ar_entries"');
    expect(query.sql).toMatch(/HAVING[\s\S]*> 0/);
    expect(query.values).toContain('org-a');
    // Calendar dates compare with the day; instants with the end of that day in Los Angeles.
    expect(query.values).toContain('2026-08-31');
    expect(query.values).toContain('2026-09-01');
    expect(query.values).toContain('2026-09-01T06:59:59.999Z');
    // Credit notes and write-offs count from their date until the day they were undone.
    expect(query.sql).toMatch(/"sales_credit_notes"\s+UNION ALL[^)]*"sales_write_offs"/);
    expect(query.sql).toContain('correction."date" <= CAST(');
    expect(query.sql).toContain('correction."cancelled_on" IS NULL OR correction."cancelled_on" > CAST(');
  });

  it('skips items whose partner is not in the tenant', () => {
    const { groups, buckets } = ageOpenItems(
      [{ partnerId: 'other-tenant', dueDate: asOf, balance: new Prisma.Decimal(9) }],
      [],
      asOf
    );

    expect(groups).toEqual([]);
    expect(buckets.total.isZero()).toBe(true);
  });

  it('ages as of the end of the organization\'s current day by default', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-17T18:54:00.000Z'), toFake: ['Date'] });
    try {
      vi.mocked(db.organization.findUnique).mockResolvedValueOnce({ settings: { timezone: 'Pacific/Kiritimati' } } as never);
      vi.mocked(db.$queryRaw).mockResolvedValue([] as never);
      vi.mocked(db.salesCustomer.findMany).mockResolvedValue([]);

      const result = await new ReceivablesService().aging('org-a');

      // 18:54 UTC is already 18 November in Kiritimati (UTC+14).
      expect(result.asOf.toISOString()).toBe('2026-11-18T23:59:59.999Z');
      const query = vi.mocked(db.$queryRaw).mock.calls[0][0] as unknown as { values: unknown[] };
      expect(query.values).toContain('2026-11-18');
      // The end of 18 November in Kiritimati is 09:59:59.999 UTC.
      expect(query.values).toContain('2026-11-18T09:59:59.999Z');
    } finally {
      vi.useRealTimers();
    }
  });
});
