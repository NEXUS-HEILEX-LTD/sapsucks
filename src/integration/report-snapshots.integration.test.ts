import { afterAll, describe, expect, it, vi } from 'vitest';
import { ReportsService } from '@/modules/finance/reports/service';
import { addDays, businessDate } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import type { TransactionClient } from '@/shared/db/erp';
import { sumDecimals } from '@/shared/money';
import { databaseAvailable, interleaveBeforeQuery, registerOrganization, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

/** An organization with shortcuts for postings that can land in the middle of a report. */
async function trading(label: string) {
  const { runId, orgId, caller } = await registerOrganization(label);
  const today = businessDate(new Date(), 'UTC');
  const warehouse = await caller.inventory.warehouses.create({ code: `W-${runId.slice(0, 8)}`, name: 'Main' });
  const product = await caller.inventory.products.create({ sku: `P-${runId}`, name: 'Widget', cost: 5 });
  const customer = await caller.sales.customers.create({ name: 'Example Customer' });
  await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 10, type: 'IN' });
  const accounts = new Map(
    (await db.finAccount.findMany({ where: { orgId } })).map((account) => [account.code, account.id])
  );

  /** Prepares an invoice for 100 plus 10 tax, and returns the step that issues it. */
  const invoiceToIssue = async () => {
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      taxRate: 10,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: addDays(today, 30) });
    return () => caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
  };
  const cashSale = (date: Date) => async () => {
    const journal = await caller.finance.journalEntries.create({
      date,
      description: 'Cash sale',
      lines: [
        { accountId: accounts.get('1000')!, debit: 100, credit: 0 },
        { accountId: accounts.get('4000')!, debit: 0, credit: 100 },
      ],
    });
    return caller.finance.journalEntries.post({ id: journal.id });
  };
  return { orgId, caller, today, invoiceToIssue, cashSale };
}

/** Reads a report while `change` is committed right before one of its queries. */
async function readDuring<T>(
  [model, method]: [Parameters<typeof interleaveBeforeQuery>[0], string],
  change: () => Promise<unknown>,
  read: () => Promise<T>
): Promise<T> {
  const committed = vi.fn(change);
  const spy = interleaveBeforeQuery(model, method, committed);
  try {
    const report = await read();
    expect(committed).toHaveBeenCalledTimes(1);
    return report;
  } finally {
    spy.mockRestore();
  }
}

/** The same queries in a transaction where each one sees what was committed before it. */
const withoutSnapshot = <T>(read: (reports: ReportsService) => Promise<T>) =>
  db.$transaction((tx: TransactionClient) => read(new ReportsService(tx)));

// Each report is read twice while something is posted: first without a snapshot, to show that
// the posting does land between its queries, then as the API reads it.
describe.skipIf(!databaseAvailable)('Reports read while others post, on PostgreSQL', () => {
  it('reconciles control accounts with their sub-ledgers', async () => {
    const org = await trading('Reconciled Meanwhile');
    const subledger: Parameters<typeof readDuring>[0] = ['finArEntry', 'aggregate'];

    const torn = await readDuring(subledger, await org.invoiceToIssue(), () =>
      withoutSnapshot((reports) => reports.reconciliation(org.orgId)));
    expect(torn.rows.find((row) => row.code === '1100')).toMatchObject({ status: 'OUT_OF_BALANCE' });

    const report = await readDuring(subledger, await org.invoiceToIssue(), () => org.caller.finance.reports.reconciliation());
    expect(report.mismatches).toBe(0);
    // The invoice posted meanwhile is in the next report, on both sides.
    expect(report.openReceivables.toFixed(2)).toBe('110.00');
    const next = await org.caller.finance.reports.reconciliation();
    expect([next.mismatches, next.openReceivables.toFixed(2)]).toEqual([0, '220.00']);
  });

  it('explains the whole cash movement in the cash flow', async () => {
    const org = await trading('Cash Meanwhile');
    const cashMovement: Parameters<typeof readDuring>[0] = ['finJournalLine', 'aggregate'];
    const unexplained = (report: Awaited<ReturnType<ReportsService['cashFlow']>>) =>
      report.closingCash.minus(report.openingCash).minus(report.netCashFlow).toFixed(2);

    expect(unexplained(await readDuring(cashMovement, org.cashSale(org.today), () =>
      withoutSnapshot((reports) => reports.cashFlow(org.orgId, {}))))).toBe('100.00');
    expect(unexplained(await readDuring(cashMovement, org.cashSale(org.today), () =>
      org.caller.finance.reports.cashFlow({})))).toBe('0.00');
  });

  it('lists the invoices behind the revenue in the sales summary', async () => {
    const org = await trading('Sales Meanwhile');
    const revenue: Parameters<typeof readDuring>[0] = ['finJournalLine', 'groupBy'];
    const unlisted = (report: Awaited<ReturnType<ReportsService['salesSummary']>>) =>
      report.revenue.minus(sumDecimals(report.invoices.map((invoice) => invoice.subtotal))).toFixed(2);

    expect(unlisted(await readDuring(revenue, await org.invoiceToIssue(), () =>
      withoutSnapshot((reports) => reports.salesSummary(org.orgId, {}))))).toBe('100.00');
    expect(unlisted(await readDuring(revenue, await org.invoiceToIssue(), () =>
      org.caller.finance.reports.salesSummary({})))).toBe('0.00');
  });

  it('attributes all tax to documents when there are no manual tax journals', async () => {
    const org = await trading('Tax Meanwhile');
    const documents: Parameters<typeof readDuring>[0] = ['finJournal', 'findMany'];
    const other = (report: Awaited<ReturnType<ReportsService['taxSummary']>>) =>
      report.rates.filter((rate) => rate.taxRate === null).map((rate) => rate.taxAmount.toFixed(2));

    expect(other(await readDuring(documents, await org.invoiceToIssue(), () =>
      withoutSnapshot((reports) => reports.taxSummary(org.orgId, {}))))).toEqual(['-10.00']);
    expect(other(await readDuring(documents, await org.invoiceToIssue(), () =>
      org.caller.finance.reports.taxSummary({})))).toEqual([]);
  });

  it('keeps earlier years out of current-year earnings in the balance sheet', async () => {
    const org = await trading('Earnings Meanwhile');
    const balances: Parameters<typeof readDuring>[0] = ['finJournalLine', 'groupBy'];
    const lastYear = addDays(org.today, -400);
    const before = (await org.caller.finance.reports.balanceSheet({})).currentYearEarnings.toFixed(2);

    const torn = await readDuring(balances, org.cashSale(lastYear), () =>
      withoutSnapshot((reports) => reports.balanceSheet(org.orgId)));
    expect(torn.currentYearEarnings.minus(before).toFixed(2)).toBe('100.00');
    const report = await readDuring(balances, org.cashSale(lastYear), () => org.caller.finance.reports.balanceSheet({}));
    expect(report.currentYearEarnings.toFixed(2)).toBe(before);
  });
});
