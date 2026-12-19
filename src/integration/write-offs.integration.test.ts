import { afterAll, describe, expect, it } from 'vitest';
import { addDays, businessDate, endOfDay, isoDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { createBusiness } from './business';
import { databaseAvailable, interleaveAfterFirstRead, removeCreatedOrganizations } from './support';

afterAll(removeCreatedOrganizations);

/** A business with an account for bad debts, and shortcuts to write off invoices of one widget. */
async function writingOff(label: string) {
  const business = await createBusiness(label);
  const { caller, customer, orgId } = business;
  const today = businessDate(new Date(), 'UTC');
  const badDebts = await caller.finance.accounts.create({ code: '6500', name: 'Bad debts', type: 'EXPENSE' });

  const sell = async (unitPrice: number, taxRate = 0, issuedOn = today) => {
    const invoice = await business.issuedInvoice({ unitPrice, taxRate });
    await db.salesInvoice.update({ where: { id: invoice.id }, data: { issueDate: issuedOn, dueDate: issuedOn } });
    await db.finArEntry.update({ where: { invoiceId: invoice.id }, data: { dueDate: issuedOn } });
    await db.finJournal.updateMany({ where: { orgId, referenceId: invoice.id }, data: { date: issuedOn } });
    return invoice;
  };
  const writeOff = (invoice: { id: string }, amount: number, date?: Date) =>
    caller.sales.invoices.writeOff({ invoiceId: invoice.id, amount, accountId: badDebts.id, reason: 'Went out of business', date });
  const undo = (id: string) => caller.sales.invoices.undoWriteOff({ id, reason: 'Paid after all' });
  const pay = (invoice: { id: string }, amount: number) => caller.finance.payments.createCustomer({
    customerId: customer.id, amount, method: 'ACH', date: today, applications: [{ invoiceId: invoice.id, amount }],
  });
  /** Status, paid, written off and open amount of an invoice. Its receivable must have the same open amount. */
  const state = async ({ id }: { id: string }) => {
    const invoice = await caller.sales.invoices.getById({ id });
    expect(invoice.arEntries[0].balance.toFixed(2)).toBe(invoice.balance.toFixed(2));
    return [invoice.status, invoice.paidAmount.toFixed(2), invoice.writtenOffAmount.toFixed(2), invoice.balance.toFixed(2)];
  };
  const expectReconciled = async () => {
    const { mismatches, rows } = await caller.finance.reports.reconciliation();
    expect(mismatches, JSON.stringify(rows)).toBe(0);
  };
  return { ...business, today, badDebts, sell, writeOff, undo, pay, state, expectReconciled };
}

describe.skipIf(!databaseAvailable)('Write-offs on PostgreSQL', () => {
  it('settle an invoice with an expense, and show neither as cash nor as lower sales', async () => {
    const org = await writingOff('Bad Debt');
    const { caller, customer, orgId } = org;
    const invoice = await org.sell(60, 10);
    await org.pay(invoice, 40);

    const writeOff = await org.writeOff(invoice, 26);

    const journal = await db.finJournal.findFirstOrThrow({
      where: { orgId, referenceType: 'SALES_WRITE_OFF', referenceId: writeOff.id },
      include: { lines: { include: { account: true }, orderBy: { lineNumber: 'asc' } } },
    });
    expect([isoDay(journal.date), ...journal.lines.map((line) => [line.account.code, line.debit.toFixed(2), line.credit.toFixed(2)])])
      .toEqual([isoDay(org.today), ['6500', '26.00', '0.00'], ['1100', '0.00', '26.00']]);
    expect(await org.state(invoice)).toEqual(['WRITTEN_OFF', '40.00', '26.00', '0.00']);
    expect([await org.balance('1100'), await org.balance('4000'), await org.balance('2100'), await org.balance('6500')])
      .toEqual(['0.00', '60.00', '6.00', '26.00']);
    await org.expectReconciled();

    const { netSales, cashCollected, openReceivables, overdueInvoices } = await caller.dashboard.summary({});
    expect([netSales?.toFixed(2), cashCollected?.toFixed(2), openReceivables?.toFixed(2), overdueInvoices]).toEqual(['60.00', '40.00', '0.00', 0]);
    const sales = await caller.finance.reports.salesSummary({});
    expect([sales.revenue.toFixed(2), sales.paid.toFixed(2)]).toEqual(['60.00', '40.00']);
    expect((await caller.finance.reports.cashFlow({})).netCashFlow.toFixed(2)).toBe('40.00');
    expect((await caller.finance.reports.taxSummary({})).rates.map((rate) => rate.taxAmount.toFixed(2))).toEqual(['6.00']);
    expect((await caller.sales.invoices.list({ status: 'WRITTEN_OFF' })).data.map((row) => row.id)).toEqual([invoice.id]);
    expect((await caller.finance.receivables.list({})).total).toBe(0);
    // It is settled, so the customer has no open documents.
    await caller.sales.customers.update({ id: customer.id, isActive: false });
  }, 30_000);

  it('can cover a part, and be undone when the customer pays after all', async () => {
    const org = await writingOff('Partial Write-off');
    const { caller, orgId, registration } = org;
    const invoice = await org.sell(100, 0, addDays(org.today, -40));
    const first = await org.writeOff(invoice, 30);
    // It stays overdue with the rest.
    expect(await org.state(invoice)).toEqual(['OVERDUE', '0.00', '30.00', '70.00']);
    await expect(org.writeOff(invoice, 70.01)).rejects.toThrow('Only 70.00 is left to pay on this invoice');
    await org.pay(invoice, 69.5);
    await org.writeOff(invoice, 0.5);
    expect(await org.state(invoice)).toEqual(['WRITTEN_OFF', '69.50', '30.50', '0.00']);
    await expect(org.pay(invoice, 1)).rejects.toThrow('Application exceeds balance');
    await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'PAID' })).rejects.toThrow('Invoice in WRITTEN_OFF status cannot be changed');

    expect(await org.undo(first.id)).toMatchObject({ cancelledOn: org.today, cancellationReason: 'Paid after all' });

    expect(await org.state(invoice)).toEqual(['OVERDUE', '69.50', '0.50', '30.00']);
    await expect(org.undo(first.id)).rejects.toThrow('This write-off has already been undone');
    await org.pay(invoice, 30);
    expect(await org.state(invoice)).toEqual(['WRITTEN_OFF', '99.50', '0.50', '0.00']);
    expect(await org.balance('6500')).toBe('0.50');
    await org.expectReconciled();
    const events = await db.auditLog.findMany({
      where: { orgId, entityType: 'SalesInvoice', entityId: invoice.id, action: { in: ['WRITE_OFF', 'UNDO_WRITE_OFF'] } }, orderBy: { timestamp: 'asc' },
    });
    expect(events.map((event) => [event.action, event.userId])).toEqual(
      ['WRITE_OFF', 'WRITE_OFF', 'UNDO_WRITE_OFF'].map((action) => [action, registration.user.id])
    );
  }, 30_000);

  it('count in aging from their own date until they are undone', async () => {
    const org = await writingOff('Write-off Aging');
    const ago = (days: number) => addDays(org.today, -days);
    const open = async (day: Date) => (await org.caller.finance.reports.arAging({ asOf: endOfDay(day) })).buckets.total.toFixed(2);
    const invoice = await org.sell(50, 0, ago(20));
    await expect(org.writeOff(invoice, 50, ago(21))).rejects.toThrow(`The date cannot be before the date of the invoice, ${isoDay(ago(20))}`);
    await expect(org.writeOff(invoice, 50, addDays(org.today, 1))).rejects.toThrow('The date cannot be in the future');

    const { id } = await org.writeOff(invoice, 50, ago(5));
    expect([await open(ago(6)), await open(ago(5)), await open(org.today)]).toEqual(['50.00', '0.00', '0.00']);
    await org.undo(id);
    expect([await open(ago(6)), await open(ago(5)), await open(org.today)]).toEqual(['50.00', '0.00', '50.00']);
    await org.expectReconciled();
  });

  it('go together with credit notes, which credit only what was not written off', async () => {
    const org = await writingOff('Write-off And Credit');
    const { caller } = org;
    const invoice = await org.sell(100);
    await org.pay(invoice, 60);
    const writeOff = await org.writeOff(invoice, 40);
    const credit = (unitPrice?: number) => caller.sales.creditNotes.create({
      invoiceId: invoice.id, reason: 'Broken', lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 1, unitPrice }],
    });

    await expect(credit()).rejects.toThrow(
      '40.00 of this invoice was written off, so only 60.00 of it can be credited. Undo the write-off to credit more'
    );
    await expect(caller.sales.creditNotes.preview({ invoiceId: invoice.id, lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 1 }] }))
      .rejects.toThrow('Undo the write-off to credit more');
    const partly = await credit(25);
    expect(await org.state(invoice)).toEqual(['WRITTEN_OFF', '35.00', '40.00', '0.00']);
    await org.expectReconciled();
    await caller.sales.creditNotes.cancel({ id: partly.id, reason: 'Mistake' });
    await org.undo(writeOff.id);
    await credit();
    expect(await org.state(invoice)).toEqual(['CREDITED', '0.00', '0.00', '0.00']);
    await org.expectReconciled();

    const unpaid = await org.sell(10);
    const { id } = await org.writeOff(unpaid, 10);
    await expect(caller.sales.invoices.updateStatus({ id: unpaid.id, status: 'CANCELLED' })).rejects.toThrow('Undo the write-off first');
    await org.undo(id);
    expect((await caller.sales.invoices.updateStatus({ id: unpaid.id, status: 'CANCELLED' })).status).toBe('CANCELLED');
    await org.expectReconciled();
  }, 30_000);

  it('never exceed what is left to pay, also when two people do it at once', async () => {
    const org = await writingOff('Two Write-offs');
    const invoice = await org.sell(50);

    const spy = interleaveAfterFirstRead('salesInvoice', () => org.writeOff(invoice, 30));
    try {
      await expect(org.writeOff(invoice, 30)).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('Please try again') });
    } finally {
      spy.mockRestore();
    }

    await expect(org.writeOff(invoice, 30)).rejects.toThrow('Only 20.00 is left to pay on this invoice');
    expect(await org.state(invoice)).toEqual(['SENT', '0.00', '30.00', '20.00']);
    await expect(db.salesInvoice.update({ where: { id: invoice.id }, data: { paidAmount: 20.01 } })).rejects.toThrow('sales_invoices_settlement_valid');
  });

  it('are posted only to active expense accounts', async () => {
    const org = await writingOff('Write-off Accounts');
    const { caller, badDebts, orgId } = org;
    const invoice = await org.sell(100);
    const receivables = await db.finAccount.findFirstOrThrow({ where: { orgId, code: '1100' } });
    const to = (accountId: string) => caller.sales.invoices.writeOff({ invoiceId: invoice.id, amount: 50, accountId, reason: 'Never paid' });

    expect((await caller.sales.invoices.writeOffAccounts()).map((account) => account.code)).toEqual(['5000', '5100', '6500']);
    await expect(to(receivables.id)).rejects.toThrow('Choose an active expense account');
    const { id } = await to(badDebts.id);
    await caller.finance.accounts.update({ id: badDebts.id, isActive: false });
    await expect(to(badDebts.id)).rejects.toThrow('Choose an active expense account');
    expect((await caller.sales.invoices.writeOffAccounts()).map((account) => account.code)).toEqual(['5000', '5100']);
    // What was posted to it before can still be undone.
    await org.undo(id);
    expect(await org.state(invoice)).toEqual(['SENT', '0.00', '0.00', '100.00']);
    await org.expectReconciled();
  });
});
