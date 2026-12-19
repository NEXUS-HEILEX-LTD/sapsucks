import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    finAccount: { findMany: vi.fn(), findFirst: vi.fn() },
    finJournalLine: { findMany: vi.fn(), groupBy: vi.fn(), aggregate: vi.fn() },
    finJournal: { findMany: vi.fn() },
    salesInvoice: { findMany: vi.fn() },
    salesCreditNote: { findMany: vi.fn(async () => []) },
    purBill: { findMany: vi.fn() },
    invStock: { findMany: vi.fn() },
    finArEntry: { aggregate: vi.fn() },
    finApEntry: { aggregate: vi.fn() },
    finPayment: { aggregate: vi.fn() },
    finPaymentApplication: { aggregate: vi.fn() },
    finPaymentRefund: { aggregate: vi.fn(async () => ({ _sum: { amount: null } })) },
    $queryRaw: vi.fn(),
    organization: { findUnique: vi.fn(async () => ({ settings: { fiscalYearStartMonth: 4, timezone: 'UTC' } })) },
  },
}));

const valuation = vi.hoisted(() => ({ inventoryValuation: vi.fn() }));
vi.mock('@/modules/inventory/valuation', () => valuation);

import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { prismaDecimals } from '@/test/decimals';
import { cashFlowActivity, ReportsService } from './service';

const sums = (debit: number, credit: number) => ({
  _sum: { debit: new Prisma.Decimal(debit), credit: new Prisma.Decimal(credit) },
});

describe('ReportsService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('brings balance-sheet balances and earlier earnings forward into a period trial balance', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'cash', code: '1000', name: 'Cash', type: 'ASSET' },
      { id: 'equity', code: '3000', name: 'Equity', type: 'EQUITY' },
      { id: 'revenue', code: '4000', name: 'Revenue', type: 'REVENUE' },
      { id: 'unused', code: '5100', name: 'Unused', type: 'EXPENSE' },
    ] as never);
    // 2025: Dr 1000 / Cr 3000 10,000 and a 300 cash sale. 2026: a 500 cash sale.
    vi.mocked(db.finJournalLine.groupBy).mockImplementation((async (args: { where: { journal: { date: { lt?: Date } } } }) =>
      args.where.journal.date.lt
        ? [
            { accountId: 'cash', ...sums(10300, 0) },
            { accountId: 'equity', ...sums(0, 10000) },
            { accountId: 'revenue', ...sums(0, 300) },
          ]
        : [
            { accountId: 'cash', ...sums(500, 0) },
            { accountId: 'revenue', ...sums(0, 500) },
          ]) as never);
    const fromDate = new Date('2026-01-01');
    const toDate = new Date('2026-12-31');
    const service = new ReportsService(db);

    const result = await service.trialBalanceReport('org-a', { fromDate, toDate });

    expect(db.finAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: 'org-a' } }));
    expect(db.finJournalLine.groupBy).toHaveBeenCalledWith({
      by: ['accountId'],
      where: {
        account: { orgId: 'org-a' },
        journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] }, date: { gte: fromDate, lte: toDate } },
      },
      _sum: { debit: true, credit: true },
    });
    expect(db.finJournalLine.groupBy).toHaveBeenCalledWith({
      by: ['accountId'],
      where: {
        account: { orgId: 'org-a' },
        journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] }, date: { lt: fromDate } },
      },
      _sum: { debit: true, credit: true },
    });
    // Cash and equity agree with the balance sheet; revenue shows 2026 only; 2025's revenue is
    // brought forward in equity, so the report still foots.
    expect(result.rows).toEqual([
      expect.objectContaining({ code: '1000', debit: 10800, credit: 0, balance: 10800 }),
      expect.objectContaining({ code: '3000', debit: 0, credit: 10000, balance: 10000 }),
      { id: null, code: '', name: 'Earnings brought forward', type: 'EQUITY', debit: 0, credit: 300, balance: 300 },
      expect.objectContaining({ code: '4000', debit: 0, credit: 500, balance: 500 }),
      expect.objectContaining({ code: '5100', debit: 0, credit: 0, balance: 0 }),
    ]);
    expect(result).toMatchObject({ totalDebit: 10800, totalCredit: 10800 });
  });

  it('shows the whole ledger, with nothing brought forward, in a trial balance without a start date', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'cash', code: '1000', name: 'Cash', type: 'ASSET' },
      { id: 'revenue', code: '4000', name: 'Revenue', type: 'REVENUE' },
    ] as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([
      { accountId: 'cash', ...sums(125, 25) },
      { accountId: 'revenue', ...sums(0, 100) },
    ] as never);

    const result = await new ReportsService(db).trialBalanceReport('org-a', {});

    expect(db.finJournalLine.groupBy).toHaveBeenCalledTimes(1);
    expect(result.rows).toEqual([
      expect.objectContaining({ code: '1000', debit: 125, credit: 25, balance: 100 }),
      expect.objectContaining({ code: '4000', debit: 0, credit: 100, balance: 100 }),
    ]);
    expect(result).toMatchObject({ totalDebit: 125, totalCredit: 125 });
  });

  it('sums the period only in the trial balance shared by the balance sheet and profit and loss', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'cash', code: '1000', name: 'Cash', type: 'ASSET' },
    ] as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([{ accountId: 'cash', ...sums(125, 25) }] as never);
    const fromDate = new Date('2026-01-01');

    const result = await new ReportsService(db).trialBalance('org-a', { fromDate });

    expect(db.finJournalLine.groupBy).toHaveBeenCalledTimes(1);
    expect(result.rows).toEqual([expect.objectContaining({ code: '1000', debit: 125, credit: 25, balance: 100 })]);
  });

  it('nets a reversed journal and its posted reversal to zero in the trial balance', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'cash', code: '1000', name: 'Cash', type: 'ASSET' },
    ] as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([{ accountId: 'cash', ...sums(100, 100) }] as never);
    const service = new ReportsService(db);

    const result = await service.trialBalance('org-a', {});

    expect(db.finJournalLine.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: { account: { orgId: 'org-a' }, journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] } } },
    }));
    expect(result.rows[0]).toMatchObject({ debit: 100, credit: 100, balance: 0 });
    expect(result).toMatchObject({ totalDebit: 100, totalCredit: 100 });
  });

  it('starts the general-ledger running balance from the balance before the period', async () => {
    vi.mocked(db.finAccount.findFirst).mockResolvedValue({ id: 'cash', type: 'ASSET' } as never);
    vi.mocked(db.finJournalLine.findMany).mockResolvedValue(prismaDecimals([
      { id: 'line-1', debit: 50, credit: 0, journal: {} },
      { id: 'line-2', debit: 0, credit: 20, journal: {} },
    ]) as never);
    vi.mocked(db.finJournalLine.aggregate).mockResolvedValue(sums(300, 100) as never);
    const fromDate = new Date('2026-11-01T00:00:00Z');

    const result = await new ReportsService(db).generalLedger('org-a', 'cash', { fromDate });

    expect(db.finJournalLine.aggregate).toHaveBeenCalledWith({
      where: {
        accountId: 'cash',
        journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] }, date: { lt: fromDate } },
      },
      _sum: { debit: true, credit: true },
    });
    expect(result?.openingBalance).toEqual(200);
    expect(result?.rows.map((row) => row.runningBalance)).toEqual([250, 230]);
    expect(result?.closingBalance).toEqual(230);
  });

  it('returns null instead of leaking a general ledger account from another tenant', async () => {
    vi.mocked(db.finAccount.findFirst).mockResolvedValue(null);
    const service = new ReportsService(db);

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
    const service = new ReportsService(db);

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
    const service = new ReportsService(db);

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
    const service = new ReportsService(db);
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
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([
      { accountId: 'revenue', ...sums(0, 120) },
      { accountId: 'tax', ...sums(0, 9.6) },
    ] as never);
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'revenue', code: '4000' },
      { id: 'tax', code: '2100' },
    ] as never);
    const service = new ReportsService(db);

    const result = await service.salesSummary('org-a', {});

    expect(db.salesInvoice.findMany).toHaveBeenCalledWith(
      // Invoices brought over from another system (with an openingDate) were sales there.
      expect.objectContaining({ where: { orgId: 'org-a', status: { not: 'DRAFT' }, openingDate: null } })
    );
    expect(db.finJournalLine.groupBy).toHaveBeenCalledWith({
      by: ['accountId'],
      where: {
        account: { orgId: 'org-a', code: { in: ['4000', '2100'] } },
        journal: { orgId: 'org-a', status: { in: ['POSTED', 'REVERSED'] } },
      },
      _sum: { debit: true, credit: true },
    });
    expect(result).toMatchObject({ invoiceCount: 2, subtotal: 120, tax: 9.6, revenue: 120, paid: 71.6 });
  });

  it('reports a later-period invoice cancellation as negative revenue and tax', async () => {
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([
      { accountId: 'revenue', ...sums(100, 0) },
      { accountId: 'tax', ...sums(8, 0) },
    ] as never);
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'revenue', code: '4000' },
      { id: 'tax', code: '2100' },
    ] as never);
    const service = new ReportsService(db);

    const result = await service.salesSummary('org-a', {
      fromDate: new Date('2026-08-01'),
      toDate: new Date('2026-08-31'),
    });

    expect(result).toMatchObject({ invoiceCount: 0, subtotal: -100, revenue: -100, tax: -8 });
  });

  it('lists the credit notes of the period by their own dates', async () => {
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.salesCreditNote.findMany).mockResolvedValueOnce(prismaDecimals([
      { id: 'note-1', creditNoteNumber: 'CN-000001', subtotal: 40, taxAmount: 4, total: 44 },
    ]) as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([]);
    const period = { fromDate: new Date('2026-12-01T00:00:00.000Z'), toDate: new Date('2026-12-31T23:59:59.999Z') };

    const result = await new ReportsService(db).salesSummary('org-a', period);

    expect(db.salesCreditNote.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: 'org-a', date: { gte: period.fromDate, lte: period.toDate } },
    }));
    expect(result).toMatchObject({ invoiceCount: 0, creditNoteCount: 1, creditNotes: [{ creditNoteNumber: 'CN-000001', total: 44 }] });
  });

  it('values tenant inventory from on-hand quantity and product cost', async () => {
    vi.mocked(db.invStock.findMany).mockResolvedValue(prismaDecimals([
      { id: 'stock-1', quantity: 3, product: { cost: 19.995 }, warehouse: {} },
      { id: 'stock-2', quantity: 2, product: { cost: 10 }, warehouse: {} },
    ]) as never);
    const service = new ReportsService(db);

    const result = await service.inventoryValuation('org-a');

    expect(db.invStock.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: 'org-a', quantity: { gt: 0 } },
    }));
    expect(result.rows.map((row) => row.value)).toEqual([59.985, 20]);
    expect(result.totalValue).toEqual(79.99);
  });

  it('totals inventory value like the ledger figures: the exact row values, rounded once', async () => {
    vi.mocked(db.invStock.findMany).mockResolvedValue(prismaDecimals([
      { id: 'stock-1', quantity: 1, product: { cost: 0.005 }, warehouse: {} },
      { id: 'stock-2', quantity: 1, product: { cost: 0.005 }, warehouse: {} },
    ]) as never);

    const result = await new ReportsService(db).inventoryValuation('org-a');

    // Reconciliation, the valuation adjustment and the dashboard all round the sum: 0.01, not 0.02.
    expect(result.rows.map((row) => row.value)).toEqual([0.005, 0.005]);
    expect(result.totalValue).toEqual(0.01);
  });

  it('nets ledger-backed output and input tax and details it by rate', async () => {
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([
      { accountId: 'output-tax', ...sums(5, 40) },
      { accountId: 'input-tax', ...sums(15.25, 2) },
    ] as never);
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'output-tax', code: '2100' },
      { id: 'input-tax', code: '1300' },
    ] as never);
    vi.mocked(db.finJournal.findMany).mockResolvedValue([
      { referenceType: 'SALES_INVOICE', referenceId: 'invoice-1', reversalOf: null },
      { referenceType: 'SALES_INVOICE', referenceId: 'invoice-2', reversalOf: null },
      { referenceType: 'JOURNAL_REVERSAL', referenceId: 'journal-x', reversalOf: { referenceType: 'SALES_INVOICE', referenceId: 'invoice-3' } },
      { referenceType: 'PURCHASE_BILL', referenceId: 'bill-1', reversalOf: null },
    ] as never);
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', taxRate: 10, subtotal: 200, taxAmount: 20 },
      { id: 'invoice-2', taxRate: 10, subtotal: 200, taxAmount: 20 },
      { id: 'invoice-3', taxRate: 5, subtotal: 100, taxAmount: 5 },
    ]) as never);
    vi.mocked(db.purBill.findMany).mockResolvedValue(prismaDecimals([
      { id: 'bill-1', taxRate: 8, subtotal: 140, taxAmount: 11.2 },
    ]) as never);
    const service = new ReportsService(db);

    const result = await service.taxSummary('org-a', {});

    expect(result).toMatchObject({ outputTax: 35, inputTax: 13.25, netTaxPayable: 21.75 });
    expect(result.rates.map((rate) => [rate.direction, rate.taxRate === null ? null : rate.taxRate.toNumber(),
      rate.taxableAmount.toNumber(), rate.taxAmount.toNumber(), rate.postings])).toEqual([
      ['OUTPUT', 5, -100, -5, 1],
      ['OUTPUT', 10, 400, 40, 2],
      ['INPUT', 8, 140, 11.2, 1],
      // 13.25 of input tax is in the ledger; 2.05 of it came from a manual adjustment.
      ['INPUT', null, 0, 2.05, 0],
    ]);
  });

  it('takes the tax of credit notes off at the rate of their invoice, and adds it back when they are cancelled', async () => {
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([{ accountId: 'output-tax', ...sums(7, 20) }] as never);
    vi.mocked(db.finAccount.findMany).mockResolvedValue([{ id: 'output-tax', code: '2100' }] as never);
    vi.mocked(db.finJournal.findMany).mockResolvedValue([
      { referenceType: 'SALES_INVOICE', referenceId: 'invoice-1', reversalOf: null },
      { referenceType: 'SALES_CREDIT_NOTE', referenceId: 'note-1', reversalOf: null },
      { referenceType: 'SALES_CREDIT_NOTE', referenceId: 'note-2', reversalOf: null },
      { referenceType: 'JOURNAL_REVERSAL', referenceId: 'journal-x', reversalOf: { referenceType: 'SALES_CREDIT_NOTE', referenceId: 'note-2' } },
      // Took back free goods: there is a journal for their cost, but no sales to take off.
      { referenceType: 'SALES_CREDIT_NOTE', referenceId: 'note-3', reversalOf: null },
    ] as never);
    vi.mocked(db.salesInvoice.findMany).mockResolvedValue(prismaDecimals([
      { id: 'invoice-1', taxRate: 10, subtotal: 200, taxAmount: 20 },
    ]) as never);
    vi.mocked(db.salesCreditNote.findMany).mockResolvedValueOnce(prismaDecimals([
      { id: 'note-1', taxRate: 10, subtotal: 50, taxAmount: 5 },
      { id: 'note-2', taxRate: 5, subtotal: 40, taxAmount: 2 },
    ]) as never);
    vi.mocked(db.purBill.findMany).mockResolvedValue([]);

    const result = await new ReportsService(db).taxSummary('org-a', {});

    expect(result.rates.map((rate) => [rate.direction, rate.taxRate?.toNumber() ?? null,
      rate.taxableAmount.toNumber(), rate.taxAmount.toNumber(), rate.postings])).toEqual([
      ['OUTPUT', 5, 0, 0, 2],
      ['OUTPUT', 10, 150, 15, 2],
      // The ledger has 13.00 of output tax here, so the missing 2.00 would show up.
      ['OUTPUT', null, 0, -2, 0],
    ]);
    expect(db.salesCreditNote.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: 'org-a', id: { in: ['note-1', 'note-2', 'note-3'] }, total: { gt: 0 } },
    }));
  });

  it('groups cash movements by operating, investing and financing activity', async () => {
    vi.mocked(db.finAccount.findMany)
      .mockResolvedValueOnce([{ id: 'cash' }] as never)
      .mockResolvedValueOnce([
        { id: 'receivables', code: '1100', name: 'Accounts Receivable', type: 'ASSET' },
        { id: 'equipment', code: '1500', name: 'Equipment', type: 'ASSET' },
        { id: 'loan', code: '2500', name: 'Bank Loan', type: 'LIABILITY' },
        { id: 'equity', code: '3000', name: 'Owner Equity', type: 'EQUITY' },
        { id: 'payables', code: '2000', name: 'Accounts Payable', type: 'LIABILITY' },
      ] as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([
      { accountId: 'receivables', ...sums(0, 900) },
      { accountId: 'payables', ...sums(300, 0) },
      { accountId: 'equipment', ...sums(1200, 0) },
      { accountId: 'loan', ...sums(0, 1000) },
      { accountId: 'equity', ...sums(0, 500) },
    ] as never);
    // The period includes 250 in the bank that were brought over from another system.
    vi.mocked(db.finAccount.findFirst).mockResolvedValueOnce({ id: 'opening', code: '3900' } as never);
    vi.mocked(db.finJournalLine.aggregate)
      .mockResolvedValueOnce(sums(2650, 1500) as never)
      .mockResolvedValueOnce(sums(5000, 1000) as never)
      .mockResolvedValueOnce(sums(250, 0) as never);
    const service = new ReportsService(db);

    const result = await service.cashFlow('org-a', { fromDate: new Date('2026-11-01T00:00:00Z') });

    expect(db.finJournalLine.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['accountId'],
      where: {
        accountId: { notIn: ['cash'] },
        journal: expect.objectContaining({
          lines: { some: { accountId: { in: ['cash'] } } }, NOT: { lines: { some: { accountId: 'opening' } } },
        }),
      },
    }));
    expect(result.sections.map((section) => [section.activity, section.total.toNumber(), section.lines.map((line) => line.code)]))
      .toEqual([
        ['OPERATING', 600, ['1100', '2000']],
        ['INVESTING', -1200, ['1500']],
        ['FINANCING', 1500, ['2500', '3000']],
      ]);
    expect(result).toMatchObject({ netCashFlow: 900, openingCash: 4250, closingCash: 5150 });
  });

  it('classifies cash-flow counterparts by account type and code range', () => {
    expect(cashFlowActivity({ code: '4000', type: 'REVENUE' })).toBe('OPERATING');
    expect(cashFlowActivity({ code: '1200', type: 'ASSET' })).toBe('OPERATING');
    expect(cashFlowActivity({ code: '1750', type: 'ASSET' })).toBe('INVESTING');
    expect(cashFlowActivity({ code: '2100', type: 'LIABILITY' })).toBe('OPERATING');
    expect(cashFlowActivity({ code: '2600', type: 'LIABILITY' })).toBe('FINANCING');
    expect(cashFlowActivity({ code: 'EQ-1', type: 'EQUITY' })).toBe('FINANCING');
  });

  it('reconciles control accounts with their sub-ledgers', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'receivables', code: '1100', name: 'Accounts Receivable', type: 'ASSET' },
      { id: 'inventory', code: '1200', name: 'Inventory', type: 'ASSET' },
      { id: 'payables', code: '2000', name: 'Accounts Payable', type: 'LIABILITY' },
    ] as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([
      { accountId: 'receivables', ...sums(500, 450) },
      { accountId: 'inventory', ...sums(300, 100) },
      { accountId: 'payables', ...sums(100, 160) },
    ] as never);
    vi.mocked(db.finArEntry.aggregate).mockResolvedValue({ _sum: { balance: new Prisma.Decimal(70) } } as never);
    vi.mocked(db.finApEntry.aggregate).mockResolvedValue({ _sum: { balance: new Prisma.Decimal(75) } } as never);
    vi.mocked(db.finPayment.aggregate)
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(120) } } as never)
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(40) } } as never);
    vi.mocked(db.finPaymentApplication.aggregate)
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(100) } } as never)
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(25) } } as never);
    valuation.inventoryValuation.mockResolvedValue({
      postedValue: new Prisma.Decimal(200),
      stockValue: new Prisma.Decimal(200),
      difference: new Prisma.Decimal(0),
    });
    const service = new ReportsService(db);

    const result = await service.reconciliation('org-a');

    expect(result.rows.map((row) => [row.code, row.ledgerBalance.toNumber(), row.subledgerBalance.toNumber(),
      row.difference.toNumber(), row.status])).toEqual([
      ['1100', 50, 50, 0, 'BALANCED'],
      ['1200', 200, 200, 0, 'BALANCED'],
      ['2000', 60, 60, 0, 'BALANCED'],
    ]);
    expect(result.mismatches).toBe(0);
    expect(db.finPaymentApplication.aggregate).toHaveBeenCalledWith({
      where: { payment: { orgId: 'org-a', type: 'CUSTOMER_PAYMENT', reversedAt: null } },
      _sum: { amount: true },
    });
  });

  it('reports a control account that disagrees with its sub-ledger', async () => {
    vi.mocked(db.finAccount.findMany).mockResolvedValue([
      { id: 'receivables', code: '1100', name: 'Accounts Receivable', type: 'ASSET' },
    ] as never);
    vi.mocked(db.finJournalLine.groupBy).mockResolvedValue([{ accountId: 'receivables', ...sums(110, 0) }] as never);
    vi.mocked(db.finArEntry.aggregate).mockResolvedValue({ _sum: { balance: new Prisma.Decimal(100) } } as never);
    vi.mocked(db.finApEntry.aggregate).mockResolvedValue({ _sum: { balance: null } } as never);
    vi.mocked(db.finPayment.aggregate).mockResolvedValue({ _sum: { amount: null } } as never);
    vi.mocked(db.finPaymentApplication.aggregate).mockResolvedValue({ _sum: { amount: null } } as never);
    valuation.inventoryValuation.mockResolvedValue({
      postedValue: new Prisma.Decimal(0),
      stockValue: new Prisma.Decimal('0.01'),
      difference: new Prisma.Decimal('0.01'),
    });

    const result = await new ReportsService(db).reconciliation('org-a');

    expect(result.rows[0]).toMatchObject({ code: '1100', difference: 10, status: 'OUT_OF_BALANCE' });
    // Inventory reconciles with its posted values; valuation drift is reported, not a mismatch.
    expect(result.rows[1]).toMatchObject({ code: '1200', subledgerBalance: 0, status: 'BALANCED' });
    expect(result).toMatchObject({ stockValue: 0.01, inventoryValuationDifference: 0.01 });
    expect(result.mismatches).toBe(1);
  });

  it('splits earnings at the start of the fiscal year containing the balance-sheet date', async () => {
    const service = new ReportsService(db);
    const rows = (revenue: number, expense: number) => prismaDecimals({
      range: {},
      totalDebit: 0,
      totalCredit: 0,
      rows: [
        { id: 'e', code: '3000', name: 'Equity', type: 'EQUITY', debit: 0, credit: 0, balance: 100 },
        { id: 'r', code: '4000', name: 'Revenue', type: 'REVENUE', debit: 0, credit: 0, balance: revenue },
        { id: 'x', code: '5000', name: 'Expense', type: 'EXPENSE', debit: 0, credit: 0, balance: expense },
      ],
    });
    const trialBalance = vi.spyOn(service, 'trialBalance')
      .mockResolvedValueOnce(rows(90, 30) as never)
      .mockResolvedValueOnce(rows(50, 20) as never);

    const result = await service.balanceSheet('org-a', new Date('2026-11-17T23:59:59.999Z'));

    // The fiscal year starting in April that contains 17 Nov 2026 began on 1 Apr 2026.
    expect(trialBalance).toHaveBeenNthCalledWith(2, 'org-a', { toDate: new Date('2026-03-31T00:00:00.000Z') });
    expect(result.fiscalYearStart).toEqual(new Date('2026-04-01T00:00:00.000Z'));
    expect(result).toMatchObject({ retainedEarnings: 30, currentYearEarnings: 30, totalEquity: 160 });
  });
});
