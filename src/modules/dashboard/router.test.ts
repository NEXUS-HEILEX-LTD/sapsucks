import { beforeEach, describe, expect, it, vi } from 'vitest';

const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn(async () => []) }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

vi.mock('@/shared/db/client', () => ({
  db: {
    salesInvoice: { findMany: vi.fn(), count: vi.fn() },
    salesOrder: { count: vi.fn() },
    salesQuote: { count: vi.fn() },
    salesCustomer: { count: vi.fn() },
    invProduct: { count: vi.fn() },
    finPayment: { aggregate: vi.fn() },
    finJournal: { count: vi.fn() },
    finJournalLine: { aggregate: vi.fn() },
    finArEntry: { aggregate: vi.fn() },
    finApEntry: { aggregate: vi.fn(), count: vi.fn() },
    purOrder: { count: vi.fn() },
    invStock: { count: vi.fn(), findMany: vi.fn() },
    $queryRaw: vi.fn(),
    organization: { findUnique: vi.fn(async () => ({ settings: { timezone: 'UTC' } })) },
    auditLog: { findMany: vi.fn() },
  },
}));

import { db } from '@/shared/db/client';
import { createCallerFactory, type Context } from '@/server/trpc/trpc';
import { dashboardRouter } from './router';
import { prismaDecimals } from '@/test/decimals';
import { Prisma } from '@prisma/client';

/** Answers the dashboard's raw SQL aggregates by recognizing each query. */
function rawResults(results: { lowStock?: number; stockValue?: number | null; trend?: Array<{ month: string; value: number }> }) {
  vi.mocked(db.$queryRaw).mockImplementation((async (query: { sql: string }) => {
    if (query.sql.includes('"reorder_level"')) return [{ count: results.lowStock ?? 0 }];
    if (query.sql.includes('SUM(stock."quantity" * product."cost")')) {
      return [{ value: results.stockValue === null || results.stockValue === undefined ? null : new Prisma.Decimal(results.stockValue) }];
    }
    if (query.sql.includes('date_trunc')) {
      return (results.trend ?? []).map((row) => ({ month: row.month, value: new Prisma.Decimal(row.value) }));
    }
    throw new Error(`Unexpected query: ${query.sql}`);
  }) as never);
}

const createCaller = createCallerFactory(dashboardRouter);

function context(role: string, permissions: string[] = []): Context {
  return {
    user: {
      id: 'user-1',
      email: 'user@example.com',
      name: 'User',
      orgId: 'org-1',
      role,
      permissions,
      mustChangePassword: false,
    },
  };
}

describe('dashboardRouter.summary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.salesInvoice.count).mockResolvedValue(0);
    vi.mocked(db.salesOrder.count).mockResolvedValue(0);
    vi.mocked(db.salesQuote.count).mockResolvedValue(0);
    vi.mocked(db.salesCustomer.count).mockResolvedValue(0);
    vi.mocked(db.invProduct.count).mockResolvedValue(4);
    vi.mocked(db.finJournal.count).mockResolvedValue(0);
    vi.mocked(db.finJournalLine.aggregate).mockResolvedValue({ _sum: { debit: null, credit: null } } as never);
    vi.mocked(db.finArEntry.aggregate).mockResolvedValue(prismaDecimals({ _sum: { balance: null } } as never));
    vi.mocked(db.finApEntry.aggregate).mockResolvedValue(prismaDecimals({ _sum: { balance: null } } as never));
    vi.mocked(db.finApEntry.count).mockResolvedValue(0);
    vi.mocked(db.purOrder.count).mockResolvedValue(3);
    rawResults({ lowStock: 2, stockValue: 60 });
  });

  it('does not query or return finance and sales metrics for warehouse users', async () => {
    const result = await createCaller(context('WAREHOUSE')).summary({});

    expect(result).toMatchObject({
      netSales: null,
      cashCollected: null,
      invoiceCount: null,
      orderCount: null,
      openReceivables: null,
      openPayables: null,
      products: 4,
      inventoryValue: 60,
      lowStockCount: 2,
      pendingPurchaseOrders: 3,
    });
    expect(db.finJournal.count).not.toHaveBeenCalled();
    expect(db.salesInvoice.count).not.toHaveBeenCalled();
    expect(db.salesOrder.count).not.toHaveBeenCalled();
    expect(db.finJournalLine.aggregate).not.toHaveBeenCalled();
    expect(vi.mocked(db.$queryRaw).mock.calls.some(([query]) => (query as unknown as { sql: string }).sql.includes('date_trunc')))
      .toBe(false);
    expect(db.finArEntry.aggregate).not.toHaveBeenCalled();
    expect(db.finApEntry.aggregate).not.toHaveBeenCalled();
    expect(db.finApEntry.count).not.toHaveBeenCalled();
    expect(db.invProduct.count).toHaveBeenCalledWith({
      where: { orgId: 'org-1', deletedAt: null, isActive: true },
    });
  });

  it('returns tenant-scoped metrics to an administrator', async () => {
    // Two invoices issued in the period, none cancelled.
    vi.mocked(db.finJournal.count).mockImplementation((async ({ where }: { where: { referenceType?: string } }) =>
      where.referenceType === 'SALES_INVOICE' ? 2 : 0) as never);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(1);
    rawResults({ lowStock: 2, stockValue: 60, trend: [{ month: '2026-08', value: 100 }] });
    vi.mocked(db.salesOrder.count).mockResolvedValueOnce(7).mockResolvedValueOnce(2);
    vi.mocked(db.salesQuote.count).mockResolvedValue(1);
    vi.mocked(db.salesCustomer.count).mockResolvedValue(5);
    vi.mocked(db.finJournalLine.aggregate).mockResolvedValue(prismaDecimals({ _sum: { debit: 0, credit: 50 } } as never));
    vi.mocked(db.finArEntry.aggregate)
      .mockResolvedValueOnce(prismaDecimals({ _sum: { balance: 110 } } as never))
      .mockResolvedValueOnce(prismaDecimals({ _sum: { balance: 30 } } as never));
    vi.mocked(db.finApEntry.aggregate).mockResolvedValue(prismaDecimals({ _sum: { balance: 45 } } as never));
    vi.mocked(db.finApEntry.count).mockResolvedValue(2);

    const result = await createCaller(context('ADMIN')).summary({
      fromDate: new Date('2026-08-01T00:00:00.000Z'),
      toDate: new Date('2026-08-31T23:59:59.000Z'),
    });

    expect(result).toMatchObject({
      netSales: 100,
      cashCollected: 50,
      invoiceCount: 2,
      orderCount: 7,
      openOrderCount: 2,
      quotesAwaitingResponse: 1,
      customers: 5,
      openReceivables: 110,
      overdueReceivables: 30,
      openPayables: 45,
      billsDueSoon: 2,
      overdueInvoices: 1,
      revenueTrend: [{ month: '2026-08', value: 100 }],
    });
    // Invoices count when issued and, negatively, when cancelled: neither rewrites the other's period.
    const period = { gte: new Date('2026-08-01T00:00:00.000Z'), lte: new Date('2026-08-31T23:59:59.000Z') };
    expect(db.finJournal.count).toHaveBeenCalledWith({
      where: { orgId: 'org-1', status: { in: ['POSTED', 'REVERSED'] }, referenceType: 'SALES_INVOICE', date: period },
    });
    expect(db.finJournal.count).toHaveBeenCalledWith({
      where: { orgId: 'org-1', status: { in: ['POSTED', 'REVERSED'] }, reversalOf: { referenceType: 'SALES_INVOICE' }, date: period },
    });
    // Overdue invoices are counted across all periods.
    expect(db.salesInvoice.count).toHaveBeenCalledWith({ where: { orgId: 'org-1', status: 'OVERDUE' } });
    expect(db.finJournalLine.aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ account: { orgId: 'org-1', code: '1100' } }),
    }));
  });

  it('keeps an invoice in the month it was issued and subtracts its cancellation in the month it was cancelled', async () => {
    // November: a 1,000 invoice. December: a 400 invoice, and the November invoice cancelled.
    rawResults({ trend: [{ month: '2026-11', value: 1000 }, { month: '2026-12', value: -600 }] });
    vi.mocked(db.finJournal.count).mockImplementation((async ({ where }: { where: { referenceType?: string } }) =>
      where.referenceType === 'SALES_INVOICE' ? 2 : 1) as never);

    const result = await createCaller(context('ADMIN')).summary({
      fromDate: new Date('2026-11-01T00:00:00.000Z'),
      toDate: new Date('2026-12-31T23:59:59.999Z'),
    });

    expect(result).toMatchObject({
      netSales: 400,
      invoiceCount: 1,
      revenueTrend: [{ month: '2026-11', value: 1000 }, { month: '2026-12', value: -600 }],
    });
    // Net sales come from sales revenue (4000) in the ledger, as in the profit and loss and the
    // sales summary, not from the invoices' current status.
    const trend = vi.mocked(db.$queryRaw).mock.calls
      .map(([call]) => call as unknown as { sql: string; values: unknown[] })
      .find((call) => call.sql.includes('date_trunc'))!;
    expect(trend.sql).toContain('FROM "fin_journal_lines" AS line');
    expect(trend.sql).toContain('account."code" = \'4000\'');
    expect(trend.sql).toContain('journal."status" IN (\'POSTED\', \'REVERSED\')');
    expect(trend.sql).not.toContain('CANCELLED');
    expect(trend.values).toEqual(['org-1', 'org-1', '2026-11-01T00:00:00.000Z', '2026-12-31T23:59:59.999Z']);
  });

  it('counts payments on their date and subtracts reversals and refunds on theirs', async () => {
    // 150 received; 30 of it reversed or refunded within the period.
    vi.mocked(db.finJournalLine.aggregate).mockResolvedValue(prismaDecimals({ _sum: { debit: 30, credit: 150 } } as never));

    const result = await createCaller(context('ADMIN')).summary({
      fromDate: new Date('2026-12-01T00:00:00.000Z'),
      toDate: new Date('2026-12-31T23:59:59.999Z'),
    });

    expect(result.cashCollected).toEqual(120);
    // Customer receipts, their reversals and refunds are the payment journals that touch receivables.
    expect(db.finJournalLine.aggregate).toHaveBeenCalledWith({
      where: {
        account: { orgId: 'org-1', code: '1100' },
        journal: {
          orgId: 'org-1',
          status: { in: ['POSTED', 'REVERSED'] },
          date: { gte: new Date('2026-12-01T00:00:00.000Z'), lte: new Date('2026-12-31T23:59:59.999Z') },
          OR: [
            { referenceType: { in: ['FIN_PAYMENT', 'FIN_PAYMENT_REFUND'] } },
            { reversalOf: { referenceType: 'FIN_PAYMENT' } },
          ],
        },
      },
      _sum: { debit: true, credit: true },
    });
    expect(db.finPayment.aggregate).not.toHaveBeenCalled();
  });

  it('applies automatic document statuses before counting', async () => {
    await createCaller(context('OWNER', ['*'])).summary({});

    expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledWith('org-1');
  });

  it('counts low stock against product reorder levels', async () => {
    await createCaller(context('WAREHOUSE')).summary({});

    const query = vi.mocked(db.$queryRaw).mock.calls
      .map(([call]) => call as unknown as { sql: string; values: unknown[] })
      .find((call) => call.sql.includes('"reorder_level"'))!;
    expect(query.sql).toContain('"reorder_level" IS NOT NULL');
    expect(query.sql).toContain('COALESCE(stock."available", 0) <= product."reorder_level"');
    expect(query.values).toEqual(['org-1', 'org-1']);
  });
});
