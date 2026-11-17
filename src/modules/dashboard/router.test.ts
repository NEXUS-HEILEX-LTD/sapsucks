import { beforeEach, describe, expect, it, vi } from 'vitest';

const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn(async () => []) }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

vi.mock('@/shared/db/client', () => ({
  db: {
    salesInvoice: { findMany: vi.fn(), aggregate: vi.fn(), count: vi.fn() },
    salesOrder: { count: vi.fn() },
    salesQuote: { count: vi.fn() },
    salesCustomer: { count: vi.fn() },
    invProduct: { count: vi.fn() },
    finPayment: { aggregate: vi.fn() },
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
    vi.mocked(db.salesInvoice.aggregate).mockResolvedValue({ _sum: { subtotal: null }, _count: { _all: 0 } } as never);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(0);
    vi.mocked(db.salesOrder.count).mockResolvedValue(0);
    vi.mocked(db.salesQuote.count).mockResolvedValue(0);
    vi.mocked(db.salesCustomer.count).mockResolvedValue(0);
    vi.mocked(db.invProduct.count).mockResolvedValue(4);
    vi.mocked(db.finPayment.aggregate).mockResolvedValue(prismaDecimals({ _sum: { amount: null } } as never));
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
    expect(db.salesInvoice.aggregate).not.toHaveBeenCalled();
    expect(db.salesInvoice.count).not.toHaveBeenCalled();
    expect(db.salesOrder.count).not.toHaveBeenCalled();
    expect(db.finPayment.aggregate).not.toHaveBeenCalled();
    expect(db.finArEntry.aggregate).not.toHaveBeenCalled();
    expect(db.finApEntry.aggregate).not.toHaveBeenCalled();
    expect(db.finApEntry.count).not.toHaveBeenCalled();
    expect(db.invProduct.count).toHaveBeenCalledWith({
      where: { orgId: 'org-1', deletedAt: null, isActive: true },
    });
  });

  it('returns tenant-scoped metrics to an administrator', async () => {
    vi.mocked(db.salesInvoice.aggregate).mockResolvedValue({
      _sum: { subtotal: new Prisma.Decimal(100) },
      _count: { _all: 2 },
    } as never);
    vi.mocked(db.salesInvoice.count).mockResolvedValue(1);
    rawResults({ lowStock: 2, stockValue: 60, trend: [{ month: '2026-08', value: 100 }] });
    vi.mocked(db.salesOrder.count).mockResolvedValueOnce(7).mockResolvedValueOnce(2);
    vi.mocked(db.salesQuote.count).mockResolvedValue(1);
    vi.mocked(db.salesCustomer.count).mockResolvedValue(5);
    vi.mocked(db.finPayment.aggregate).mockResolvedValue(prismaDecimals({ _sum: { amount: 50 } } as never));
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
    expect(db.salesInvoice.aggregate).toHaveBeenCalledWith({
      where: {
        orgId: 'org-1',
        status: { notIn: ['DRAFT', 'CANCELLED'] },
        issueDate: { gte: new Date('2026-08-01T00:00:00.000Z'), lte: new Date('2026-08-31T23:59:59.000Z') },
      },
      _sum: { subtotal: true },
      _count: { _all: true },
    });
    // Overdue invoices are counted across all periods.
    expect(db.salesInvoice.count).toHaveBeenCalledWith({ where: { orgId: 'org-1', status: 'OVERDUE' } });
    expect(db.finPayment.aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ orgId: 'org-1' }),
    }));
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
