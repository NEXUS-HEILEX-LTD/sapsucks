import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    finAccount: { findMany: vi.fn(), findFirst: vi.fn() },
    finJournalLine: { findMany: vi.fn() },
    salesInvoice: { findMany: vi.fn() },
    invStock: { findMany: vi.fn() },
  },
}));

import { db } from '@/shared/db/client';
import { prismaDecimals } from '@/test/decimals';
import { ReportsService } from './service';

describe('ReportsService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('calculates a tenant-scoped balanced trial balance with normal balances', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue(prismaDecimals([
      {
        id: 'cash', code: '1000', name: 'Cash', type: 'ASSET',
        journalLines: [{ debit: 125, credit: 25 }],
      },
      {
        id: 'revenue', code: '4000', name: 'Revenue', type: 'REVENUE',
        journalLines: [{ debit: 0, credit: 100 }],
      },
    ]) as never);
    const fromDate = new Date('2026-01-01');
    const toDate = new Date('2026-12-31');
    const service = new ReportsService();

    const result = await service.trialBalance('org-a', { fromDate, toDate });

    expect(db.finAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-a' },
        include: {
          journalLines: {
            where: {
              journal: {
                orgId: 'org-a',
                status: { in: ['POSTED', 'REVERSED'] },
                date: { gte: fromDate, lte: toDate },
              },
            },
          },
        },
      })
    );
    expect(result.rows).toEqual([
      expect.objectContaining({ code: '1000', debit: 125, credit: 25, balance: 100 }),
      expect.objectContaining({ code: '4000', debit: 0, credit: 100, balance: 100 }),
    ]);
    expect(result).toMatchObject({ totalDebit: 125, totalCredit: 125 });
  });

  it('nets a reversed journal and its posted reversal to zero in the trial balance', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue(prismaDecimals([
      {
        id: 'cash',
        code: '1000',
        name: 'Cash',
        type: 'ASSET',
        journalLines: [
          { debit: 100, credit: 0 },
          { debit: 0, credit: 100 },
        ],
      },
    ]) as never);
    const service = new ReportsService();

    const result = await service.trialBalance('org-a', {});

    expect(db.finAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          journalLines: {
            where: {
              journal: {
                orgId: 'org-a',
                status: { in: ['POSTED', 'REVERSED'] },
              },
            },
          },
        },
      })
    );
    expect(result.rows[0]).toMatchObject({ debit: 100, credit: 100, balance: 0 });
    expect(result).toMatchObject({ totalDebit: 100, totalCredit: 100 });
  });

  it('returns null instead of leaking a general ledger account from another tenant', async () => {
    vi.mocked(db.finAccount.findFirst).mockResolvedValue(null);
    const service = new ReportsService();

    await expect(service.generalLedger('org-a', 'account-from-org-b', {})).resolves.toBeNull();

    expect(db.finAccount.findFirst).toHaveBeenCalledWith({
      where: { id: 'account-from-org-b', orgId: 'org-a' },
    });
    expect(db.finJournalLine.findMany).not.toHaveBeenCalled();
  });

  it('computes running general-ledger balances using the account normal side', async () => {
    vi.mocked(db.finAccount.findFirst).mockResolvedValue({ id: 'cash', type: 'ASSET' } as never);
    vi.mocked(db.finJournalLine.findMany).mockResolvedValue(prismaDecimals([
      { id: 'line-1', debit: 100, credit: 0, journal: {} },
      { id: 'line-2', debit: 0, credit: 30, journal: {} },
    ]) as never);
    const service = new ReportsService();

    const result = await service.generalLedger('org-a', 'cash', {});

    expect(db.finJournalLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          accountId: 'cash',
          journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] } },
        },
      })
    );
    expect(result?.rows.map((row) => row.runningBalance)).toEqual([100, 70]);
  });

  it('returns a zero running balance after a posted reversal of a reversed journal', async () => {
    vi.mocked(db.finAccount.findFirst).mockResolvedValue({ id: 'cash', type: 'ASSET' } as never);
    vi.mocked(db.finJournalLine.findMany).mockResolvedValue(prismaDecimals([
      { id: 'original-line', debit: 100, credit: 0, journal: { status: 'REVERSED' } },
      { id: 'reversal-line', debit: 0, credit: 100, journal: { status: 'POSTED' } },
    ]) as never);
    const service = new ReportsService();

    const result = await service.generalLedger('org-a', 'cash', {});

    expect(db.finJournalLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          accountId: 'cash',
          journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] } },
        },
      })
    );
    expect(result?.rows.map((row) => row.runningBalance)).toEqual([100, 0]);
  });

  it('rolls current-period earnings into balance-sheet equity', async () => {
    const service = new ReportsService();
    vi.spyOn(service, 'trialBalance').mockResolvedValue(prismaDecimals({
      range: {},
      totalDebit: 0,
      totalCredit: 0,
      rows: [
        { id: 'a', code: '1000', name: 'Cash', type: 'ASSET', debit: 0, credit: 0, balance: 180 },
        { id: 'l', code: '2000', name: 'AP', type: 'LIABILITY', debit: 0, credit: 0, balance: 50 },
        { id: 'e', code: '3000', name: 'Equity', type: 'EQUITY', debit: 0, credit: 0, balance: 100 },
        { id: 'r', code: '4000', name: 'Revenue', type: 'REVENUE', debit: 0, credit: 0, balance: 60 },
        { id: 'x', code: '5000', name: 'Expense', type: 'EXPENSE', debit: 0, credit: 0, balance: 30 },
      ],
    }) as never);

    const result = await service.balanceSheet('org-a');

    expect(result).toMatchObject({
      retainedEarnings: 30,
      totalAssets: 180,
      totalLiabilities: 50,
      totalEquity: 130,
    });
  });

  it('summarizes issued documents while deriving revenue and tax from period ledger activity', async () => {
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue(prismaDecimals([
      { subtotal: 100, taxAmount: 8, total: 108, paidAmount: 50, customer: {} },
      { subtotal: 20, taxAmount: 1.6, total: 21.6, paidAmount: 21.6, customer: {} },
    ]) as never);
    vi.mocked(db.finJournalLine.findMany).mockResolvedValue(prismaDecimals([
      { debit: 0, credit: 120, account: { code: '4000' } },
      { debit: 0, credit: 9.6, account: { code: '2100' } },
    ]) as never);
    const service = new ReportsService();

    const result = await service.salesSummary('org-a', {});

    expect(db.salesInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: 'org-a', status: { not: 'DRAFT' } } })
    );
    expect(result).toMatchObject({ invoiceCount: 2, subtotal: 120, tax: 9.6, revenue: 120, paid: 71.6 });
  });

  it('reports a later-period invoice cancellation as negative revenue and tax', async () => {
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.finJournalLine.findMany).mockResolvedValue(prismaDecimals([
      { debit: 100, credit: 0, account: { code: '4000' } },
      { debit: 8, credit: 0, account: { code: '2100' } },
    ]) as never);
    const service = new ReportsService();

    const result = await service.salesSummary('org-a', {
      fromDate: new Date('2026-08-01'),
      toDate: new Date('2026-08-31'),
    });

    expect(result).toMatchObject({ invoiceCount: 0, subtotal: -100, revenue: -100, tax: -8 });
  });

  it('values tenant inventory from on-hand quantity and product cost', async () => {
    vi.mocked(db.invStock.findMany).mockResolvedValue(prismaDecimals([
      { id: 'stock-1', quantity: 3, product: { cost: 19.995 }, warehouse: {} },
      { id: 'stock-2', quantity: 2, product: { cost: 10 }, warehouse: {} },
    ]) as never);
    const service = new ReportsService();

    const result = await service.inventoryValuation('org-a');

    expect(db.invStock.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-a' },
      include: { product: true, warehouse: true },
    });
    expect(result.rows.map((row) => row.value)).toEqual([59.99, 20]);
    expect(result.totalValue).toEqual(79.99);
  });

  it('nets ledger-backed output and input tax including dated reversals', async () => {
    vi.mocked(db.finJournalLine.findMany).mockResolvedValue(prismaDecimals([
      { debit: 0, credit: 40, account: { code: '2100' } },
      { debit: 5, credit: 0, account: { code: '2100' } },
      { debit: 15.25, credit: 0, account: { code: '1300' } },
      { debit: 0, credit: 2, account: { code: '1300' } },
    ]) as never);
    const service = new ReportsService();

    const result = await service.taxSummary('org-a', {});

    expect(db.finJournalLine.findMany).toHaveBeenCalledWith({
      where: {
        account: { orgId: 'org-a', code: { in: ['2100', '1300'] } },
        journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] } },
      },
      select: { debit: true, credit: true, account: { select: { code: true } } },
    });
    expect(result).toMatchObject({ outputTax: 35, inputTax: 13.25, netTaxPayable: 21.75 });
  });
});
