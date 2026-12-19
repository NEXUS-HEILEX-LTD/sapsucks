import { afterAll, describe, expect, it } from 'vitest';
import { addDays, businessDate, endOfDay, isoDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { sumDecimals } from '@/shared/money';
import { seededRandom } from '@/test/random';
import { createBusiness, DUE_DATE } from './business';
import {
  createCaller,
  databaseAvailable,
  interleaveAfterFirstRead,
  removeCreatedOrganizations,
  requestContext,
} from './support';

afterAll(removeCreatedOrganizations);

const RETRYABLE = { code: 'CONFLICT', message: expect.stringContaining('Please try again') };

interface SoldLine {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

/** A business that corrects its invoices, with shortcuts to do so and to look at the result. */
async function correcting(label: string) {
  const business = await createBusiness(label);
  const { caller, customer, orgId, warehouse } = business;
  const today = businessDate(new Date(), 'UTC');

  const stockedProduct = async (quantity: number, cost: number) => {
    const product = await caller.inventory.products.create({ sku: `${label}-${quantity}-${cost}`, name: `Item at ${cost}`, cost });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity, type: 'IN' });
    return product.id;
  };
  const shipAndInvoice = async (lines: SoldLine[], taxRate = 0) => {
    const order = await caller.sales.orders.create({ customerId: customer.id, warehouseId: warehouse.id, taxRate, lines });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    const draft = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: DUE_DATE });
    return caller.sales.invoices.updateStatus({ id: draft.id, status: 'SENT' });
  };
  type Invoice = Awaited<ReturnType<typeof shipAndInvoice>>;
  /** Moves an invoice, its journal and its due date into the past. */
  const backdate = async (invoice: Invoice, issuedOn: Date, dueDate = issuedOn) => {
    await db.salesInvoice.update({ where: { id: invoice.id }, data: { issueDate: issuedOn, dueDate } });
    await db.finArEntry.update({ where: { invoiceId: invoice.id }, data: { dueDate } });
    await db.finJournal.updateMany({ where: { orgId, referenceId: invoice.id }, data: { date: issuedOn } });
  };
  /** Credits a quantity of each line; a warehouse takes the goods of all of them back. */
  const credit = (invoice: Invoice, quantities: number[], { warehouseId, unitPrice, date }: { warehouseId?: string; unitPrice?: number; date?: Date } = {}) =>
    caller.sales.creditNotes.create({
      invoiceId: invoice.id,
      reason: 'Returned',
      date,
      lines: quantities.flatMap((quantity, index) => (quantity > 0 ? [{ invoiceLineId: invoice.lines[index].id, quantity, warehouseId, unitPrice }] : [])),
    });
  const cancel = (id: string) => caller.sales.creditNotes.cancel({ id, reason: 'Mistake' });
  const pay = (invoice: Invoice, amount: number, date = today) => caller.finance.payments.createCustomer({
    customerId: customer.id, amount, method: 'ACH', date, applications: [{ invoiceId: invoice.id, amount }],
  });
  const onAccount = async (paymentId: string) => (await caller.finance.payments.getById({ id: paymentId })).unappliedAmount.toFixed(2);

  /** Status, paid, credited and open amount of an invoice. Its receivable must have the same open amount. */
  const state = async ({ id }: { id: string }) => {
    const invoice = await caller.sales.invoices.getById({ id });
    expect(invoice.arEntries[0].balance.toFixed(2)).toBe(invoice.balance.toFixed(2));
    return [invoice.status, invoice.paidAmount.toFixed(2), invoice.creditedAmount.toFixed(2), invoice.balance.toFixed(2)];
  };
  const stock = async (productId: string) => {
    const rows = await db.invStock.findMany({ where: { orgId, productId }, include: { product: true } });
    return { onHand: sumDecimals(rows.map((row) => row.quantity)).toNumber(), cost: rows[0].product.cost.toNumber() };
  };
  /** Account code, debit and credit of each line of a credit note's journal. */
  const journal = async (creditNoteId: string) => {
    const entry = await db.finJournal.findFirstOrThrow({
      where: { orgId, referenceType: 'SALES_CREDIT_NOTE', referenceId: creditNoteId },
      include: { lines: { include: { account: true }, orderBy: { lineNumber: 'asc' } } },
    });
    return { date: isoDay(entry.date), lines: entry.lines.map((line) => [line.account.code, line.debit.toFixed(2), line.credit.toFixed(2)]) };
  };
  const expectReconciled = async (context = '') => {
    const { mismatches, rows } = await caller.finance.reports.reconciliation();
    expect(mismatches, `${context} ${JSON.stringify(rows)}`).toBe(0);
  };
  const openAsOf = async (day: Date) => (await caller.finance.reports.arAging({ asOf: endOfDay(day) })).buckets.total.toFixed(2);

  return {
    ...business, today, stockedProduct, shipAndInvoice, backdate, credit, cancel, pay, onAccount, state, stock, journal, expectReconciled, openAsOf,
  };
}

describe.skipIf(!databaseAvailable)('Credit notes on PostgreSQL', () => {
  it('credit part of an invoice and take the goods back at the cost they left with', async () => {
    const org = await correcting('Partial Return');
    const { caller, orgId } = org;
    const productId = await org.stockedProduct(10, 4);
    const invoice = await org.shipAndInvoice([{ productId, quantity: 3, unitPrice: 20 }], 10);
    // 7 are left at 4.00, and one more arrives at 12.00.
    await org.receive(await org.approvedPurchaseOrder({ productId, unitCost: 12 }));
    expect(await org.stock(productId)).toEqual({ onHand: 8, cost: 5 });
    const annex = await caller.inventory.warehouses.create({ code: 'ANNEX', name: 'Annex' });

    const creditNote = await org.credit(invoice, [2], { warehouseId: annex.id });

    expect(creditNote).toMatchObject({
      creditNoteNumber: 'CN-000001', status: 'ISSUED', date: org.today, reason: 'Returned', invoice: { invoiceNumber: invoice.invoiceNumber },
    });
    expect([creditNote.subtotal, creditNote.taxAmount, creditNote.total, creditNote.returnedCost].map((amount) => amount.toFixed(2)))
      .toEqual(['40.00', '4.00', '44.00', '8.00']);
    expect(await org.journal(creditNote.id)).toEqual({
      date: isoDay(org.today),
      lines: [
        ['4000', '40.00', '0.00'], ['2100', '4.00', '0.00'], ['1100', '0.00', '44.00'], ['1200', '8.00', '0.00'], ['5000', '0.00', '8.00'],
      ],
    });
    expect(await org.state(invoice)).toEqual(['SENT', '0.00', '44.00', '22.00']);
    // 8 at 5.00 and 2 at 4.00 are 48.00 for 10.
    expect(await org.stock(productId)).toEqual({ onHand: 10, cost: 4.8 });
    expect(await db.invMovement.findMany({ where: { orgId, referenceType: 'SALES_CREDIT_NOTE' } })).toEqual([
      expect.objectContaining({ referenceId: creditNote.id, warehouseId: annex.id, productId, type: 'IN', reason: 'Returned with CN-000001' }),
    ]);
    const { inventoryValuationDifference } = await caller.finance.reports.reconciliation();
    expect(inventoryValuationDifference.toFixed(2)).toBe('0.00');
    await org.expectReconciled();

    // The rest is paid, and the last unit comes back after that.
    await org.pay(invoice, 22);
    expect(await org.state(invoice)).toEqual(['PAID', '22.00', '44.00', '0.00']);
    await org.credit(invoice, [1], { warehouseId: annex.id });
    expect(await org.state(invoice)).toEqual(['CREDITED', '0.00', '66.00', '0.00']);
    expect([await org.balance('4000'), await org.balance('2100'), await org.balance('5000')]).toEqual(['0.00', '0.00', '0.00']);
    await org.expectReconciled();
  }, 30_000);

  it('put money that was already paid on the customer\'s account, for other invoices or a refund', async () => {
    const org = await correcting('Paid Return');
    const { caller, customer, product } = org;
    const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 3, unitPrice: 20 }], 10);
    const other = await org.shipAndInvoice([{ productId: product.id, quantity: 1, unitPrice: 100 }]);
    const first = await org.pay(invoice, 50);
    const last = await org.pay(invoice, 16);
    expect(await org.state(invoice)).toEqual(['PAID', '66.00', '0.00', '0.00']);

    await org.credit(invoice, [1]);

    // 22.00 less is owed: all of the last payment, and 6.00 of the first.
    expect(await org.state(invoice)).toEqual(['PAID', '44.00', '22.00', '0.00']);
    expect([await org.onAccount(first.id), await org.onAccount(last.id)]).toEqual(['6.00', '16.00']);
    expect(await org.balance('1100')).toBe('78.00');
    await org.expectReconciled('released');
    await expect(caller.sales.customers.update({ id: customer.id, isActive: false })).rejects.toThrow('2 payments with unapplied balances');

    await caller.finance.payments.applyToDocuments({ id: last.id, applications: [{ invoiceId: other.id, amount: 16 }] });
    await caller.finance.payments.refund({ id: first.id, amount: 6, method: 'ACH' });
    expect(await org.state(other)).toEqual(['PARTIAL', '16.00', '0.00', '84.00']);
    expect([await org.onAccount(first.id), await org.onAccount(last.id)]).toEqual(['0.00', '0.00']);
    await org.expectReconciled('used');

    // Reversing the payment takes 16.00 off the other invoice, and nothing off the credited one.
    await caller.finance.payments.reverse({ id: last.id, reason: 'Bounced' });
    expect(await org.state(invoice)).toEqual(['PAID', '44.00', '22.00', '0.00']);
    expect(await org.state(other)).toEqual(['SENT', '0.00', '0.00', '100.00']);
    await org.expectReconciled('reversed');
  }, 30_000);

  it('settle an invoice without calling it paid', async () => {
    const org = await correcting('Credited Only');
    const { caller, customer, product } = org;
    const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 2, unitPrice: 30 }]);
    await org.backdate(invoice, addDays(org.today, -40));
    expect(await org.state(invoice)).toEqual(['OVERDUE', '0.00', '0.00', '60.00']);

    await org.credit(invoice, [1]);
    // Still overdue with what is left, not "partially paid".
    expect(await org.state(invoice)).toEqual(['OVERDUE', '0.00', '30.00', '30.00']);
    await org.credit(invoice, [1]);

    expect(await org.state(invoice)).toEqual(['CREDITED', '0.00', '60.00', '0.00']);
    expect((await caller.sales.invoices.getById({ id: invoice.id })).paidAt).toBeNull();
    const listed = async (filter: Parameters<typeof caller.sales.invoices.list>[0]) => (await caller.sales.invoices.list(filter)).data.map((row) => row.id);
    expect(await listed({ status: 'CREDITED' })).toEqual([invoice.id]);
    expect(await listed({ status: 'PAID' })).toEqual([]);
    expect(await listed({ overdue: true })).toEqual([]);
    expect((await caller.finance.receivables.list({})).total).toBe(0);
    const { overdueInvoices, openReceivables, cashCollected } = await caller.dashboard.summary({});
    expect([overdueInvoices, openReceivables?.toFixed(2), cashCollected?.toFixed(2)]).toEqual([0, '0.00', '0.00']);

    // Nothing more can happen to it, and the customer has no open documents.
    await expect(caller.sales.invoices.recordPayment({ id: invoice.id, amount: 1 })).rejects.toThrow('Invoice is not open for payment');
    await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'PAID' })).rejects.toThrow('Invoice in CREDITED status cannot be changed');
    await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'CANCELLED' }))
      .rejects.toThrow('This invoice was credited. Cancel its credit notes first: CN-000001, CN-000002');
    await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'CREDITED' as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await caller.sales.customers.update({ id: customer.id, isActive: false });
    await org.expectReconciled();
  }, 30_000);

  it('credit an invoice to the cent, however it is split up', async () => {
    const org = await correcting('Cents');
    const random = seededRandom(410);
    for (let round = 0; round < 4; round += 1) {
      const lines: SoldLine[] = [];
      for (const number of [1, 2, 3]) {
        lines.push({
          productId: await org.stockedProduct(20 + number, random.integer(1, 99_999) / 10_000 + round),
          quantity: random.integer(16, 120) / 8,
          unitPrice: random.integer(1, 999_999) / 10_000,
          discount: random.integer(0, 3_000) / 100,
        });
      }
      const invoice = await org.shipAndInvoice(lines, 8.875);
      if (round % 2 === 0) await org.pay(invoice, invoice.total.toNumber());
      const warehouseId = org.warehouse.id;

      const first = await org.credit(invoice, lines.map(() => 1), { warehouseId });
      await org.credit(invoice, [lines[0].quantity - 1, 0, 0.25], { warehouseId });
      await org.cancel(first.id);
      await org.credit(invoice, [1, 0.5, 0], { warehouseId });
      await org.expectReconciled(`round ${round}`);
      const { lines: left } = await org.caller.sales.creditNotes.creditable({ invoiceId: invoice.id });
      await org.credit(invoice, left.map((line) => line.quantityLeft.toNumber()), { warehouseId });

      const [status, paid, credited, open] = await org.state(invoice);
      expect([status, paid, credited, open], `round ${round}`).toEqual(['CREDITED', '0.00', invoice.total.toFixed(2), '0.00']);
      const notes = await db.salesCreditNote.findMany({ where: { invoiceId: invoice.id, status: 'ISSUED' } });
      expect(sumDecimals(notes.map((note) => note.subtotal)).toFixed(2)).toBe(invoice.subtotal.toFixed(2));
      expect(sumDecimals(notes.map((note) => note.taxAmount)).toFixed(2)).toBe(invoice.taxAmount.toFixed(2));
      // Nothing is left of the sale in the ledger.
      for (const account of ['4000', '2100', '5000']) expect(await org.balance(account), `round ${round}, ${account}`).toBe('0.00');
      await org.expectReconciled(`round ${round}`);
    }
  }, 120_000);

  it('never credit more than was invoiced, also when two people do it at once', async () => {
    const org = await correcting('Two People');
    const { product } = org;
    const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 3, unitPrice: 20 }]);

    const spy = interleaveAfterFirstRead('salesInvoice', () => org.credit(invoice, [2]));
    try {
      await expect(org.credit(invoice, [2])).rejects.toMatchObject(RETRYABLE);
    } finally {
      spy.mockRestore();
    }

    // Trying again tells the second person what happened.
    await expect(org.credit(invoice, [2])).rejects.toThrow(
      `Only 1 of the 3 Two People widget on ${invoice.invoiceNumber} can still be credited`
    );
    expect(await org.state(invoice)).toEqual(['SENT', '0.00', '40.00', '20.00']);
    expect(await db.salesCreditNote.count({ where: { orgId: org.orgId } })).toBe(1);
    // The database holds the rule as well.
    const line = { where: { id: invoice.lines[0].id } };
    await expect(db.salesInvoiceLine.update({ ...line, data: { creditedQuantity: 3.0001 } })).rejects.toThrow('sales_invoice_lines_credit_valid');
    await expect(db.salesInvoiceLine.update({ ...line, data: { creditedTotal: 60.01 } })).rejects.toThrow('sales_invoice_lines_credit_valid');
    await expect(db.salesInvoice.update({ where: { id: invoice.id }, data: { paidAmount: 20.01 } })).rejects.toThrow('sales_invoices_settlement_valid');
  });

  it('reduce a price without a return, and take back free goods', async () => {
    const org = await correcting('Price Reduction');
    const productId = await org.stockedProduct(10, 4);
    const invoice = await org.shipAndInvoice([{ productId, quantity: 5, unitPrice: 20, discount: 10 }, { productId, quantity: 2, unitPrice: 0 }], 10);

    const reduction = await org.credit(invoice, [5], { unitPrice: 3 });
    // Five times 3.00 less the 10% discount of the line.
    expect((await org.journal(reduction.id)).lines).toEqual([['4000', '13.50', '0.00'], ['2100', '1.35', '0.00'], ['1100', '0.00', '14.85']]);
    expect(await org.stock(productId)).toEqual({ onHand: 3, cost: 4 });

    const samples = await org.credit(invoice, [0, 2], { warehouseId: org.warehouse.id });
    expect(samples.total.toFixed(2)).toBe('0.00');
    expect((await org.journal(samples.id)).lines).toEqual([['1200', '8.00', '0.00'], ['5000', '0.00', '8.00']]);
    expect(await org.stock(productId)).toEqual({ onHand: 5, cost: 4 });
    expect(await org.state(invoice)).toEqual(['SENT', '0.00', '14.85', '84.15']);
    await org.expectReconciled();
  });

  it('show in aging from their own date, and until they are cancelled', async () => {
    const org = await correcting('Credit Aging');
    const { product, today } = org;
    const ago = (days: number) => addDays(today, -days);
    const sell = async (unitPrice: number) => {
      const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 1, unitPrice }]);
      await org.backdate(invoice, ago(20));
      return invoice;
    };
    // Paid in full 5 days ago. Today 40.00 of it are credited as of 10 days ago, before it was paid.
    const paid = await sell(100);
    const payment = await org.pay(paid, 100, ago(5));
    const early = await org.credit(paid, [1], { unitPrice: 40, date: ago(10) });
    expect([await org.openAsOf(ago(12)), await org.openAsOf(ago(10)), await org.openAsOf(ago(6)), await org.openAsOf(ago(5)), await org.openAsOf(today)])
      .toEqual(['100.00', '60.00', '60.00', '0.00', '0.00']);
    expect((await db.finPaymentApplication.findMany({ where: { paymentId: payment.id }, orderBy: { createdAt: 'asc' } }))
      .map((application) => [application.amount.toNumber(), isoDay(application.appliedOn)]))
      .toEqual([[100, isoDay(ago(5))], [-40, isoDay(ago(5))]]);

    // Cancelled today: earlier days stay as they were, and the payment covers all of it again.
    await org.cancel(early.id);
    expect([await org.openAsOf(ago(12)), await org.openAsOf(ago(10)), await org.openAsOf(ago(5)), await org.openAsOf(today)])
      .toEqual(['100.00', '60.00', '0.00', '0.00']);

    const unpaid = await sell(50);
    const late = await org.credit(unpaid, [1], { unitPrice: 30, date: ago(3) });
    expect([await org.openAsOf(ago(4)), await org.openAsOf(ago(3)), await org.openAsOf(today)]).toEqual(['50.00', '20.00', '20.00']);
    const aging = await org.caller.finance.receivables.aging({});
    expect(aging.customers.map((row) => [row.customer.id, row.buckets.days1To30.toFixed(2)])).toEqual([[org.customer.id, '20.00']]);
    await org.cancel(late.id);
    expect([await org.openAsOf(ago(4)), await org.openAsOf(ago(3)), await org.openAsOf(today)]).toEqual(['50.00', '20.00', '50.00']);
    await org.expectReconciled();
  }, 30_000);

  it('reduce sales and tax in the period they are dated in', async () => {
    const org = await correcting('Credit Reports');
    const { caller, product, today } = org;
    const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 4, unitPrice: 25 }], 10);
    await org.backdate(invoice, addDays(today, -60));
    const before = { toDate: endOfDay(addDays(today, -30)) };
    const since = { fromDate: addDays(today, -29), toDate: endOfDay(today) };
    const figures = async (period: { fromDate?: Date; toDate?: Date }) => {
      const sales = await caller.finance.reports.salesSummary(period);
      const tax = await caller.finance.reports.taxSummary(period);
      const { netSales, invoiceCount } = await caller.dashboard.summary(period);
      return {
        revenue: sales.revenue.toFixed(2),
        tax: sales.tax.toFixed(2),
        documents: [...sales.invoices.map((row) => row.invoiceNumber), ...sales.creditNotes.map((row) => `${row.creditNoteNumber} ${row.status}`)],
        rates: tax.rates.map((rate) => [rate.taxRate?.toNumber(), rate.taxableAmount.toFixed(2), rate.taxAmount.toFixed(2)]),
        netSales: netSales?.toFixed(2),
        invoiceCount,
      };
    };
    const issued = { revenue: '100.00', tax: '10.00', documents: [invoice.invoiceNumber], rates: [[10, '100.00', '10.00']], netSales: '100.00', invoiceCount: 1 };
    expect(await figures(before)).toEqual(issued);

    const creditNote = await org.credit(invoice, [1]);

    expect(await figures(before)).toEqual(issued);
    expect(await figures(since)).toEqual({
      revenue: '-25.00', tax: '-2.50', documents: ['CN-000001 ISSUED'], rates: [[10, '-25.00', '-2.50']], netSales: '-25.00', invoiceCount: 0,
    });
    expect((await caller.finance.reports.incomeStatement(since)).totalRevenue.toFixed(2)).toBe('-25.00');
    await org.cancel(creditNote.id);
    expect(await figures(since)).toEqual({
      revenue: '0.00', tax: '0.00', documents: ['CN-000001 CANCELLED'], rates: [[10, '0.00', '0.00']], netSales: '0.00', invoiceCount: 0,
    });
  }, 30_000);

  it('can be cancelled, which undoes all of their effects', async () => {
    const org = await correcting('Cancelled Credit');
    const { caller, orgId, registration } = org;
    const productId = await org.stockedProduct(9, 3.3333);
    const invoice = await org.shipAndInvoice([{ productId, quantity: 6, unitPrice: 20 }], 10);
    // Three are left; the average of one more at 5.0000 doesn't divide evenly.
    await org.receive(await org.approvedPurchaseOrder({ productId, unitCost: 5 }));
    const payment = await org.pay(invoice, 100);
    const accounts = ['1100', '1200', '2100', '4000', '5000'];
    const ledger = () => Promise.all(accounts.map((account) => org.balance(account)));
    const snapshot = async () => ({ state: await org.state(invoice), stock: await org.stock(productId), ledger: await ledger(), onAccount: await org.onAccount(payment.id) });
    const before = await snapshot();

    const creditNote = await org.credit(invoice, [6], { warehouseId: org.warehouse.id });
    expect(await snapshot()).not.toEqual(before);
    const cancelled = await org.cancel(creditNote.id);

    expect(cancelled).toMatchObject({
      status: 'CANCELLED', cancelledOn: org.today, cancellationReason: 'Mistake', canceller: { name: registration.user.name },
    });
    expect(await snapshot()).toEqual(before);
    await org.expectReconciled();
    await expect(org.cancel(creditNote.id)).rejects.toThrow('This credit note is already cancelled');
    // The same units can be credited again, and once no credit note is in effect the invoice itself can be cancelled.
    const again = await org.credit(invoice, [6]);
    await org.cancel(again.id);
    await caller.finance.payments.reverse({ id: payment.id, reason: 'Bounced' });
    expect((await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'CANCELLED' })).status).toBe('CANCELLED');
    await org.expectReconciled();
    expect(await db.auditLog.findMany({
      where: { orgId, entityType: 'SalesCreditNote', entityId: creditNote.id }, orderBy: { timestamp: 'asc' }, select: { action: true, userId: true },
    })).toEqual(['CREATE', 'CANCEL'].map((action) => ({ action, userId: registration.user.id })));
  }, 30_000);

  it('cannot be cancelled once something depends on them', async () => {
    const org = await correcting('Used Credit');
    const { caller, warehouse } = org;
    const productId = await org.stockedProduct(2, 4);
    const invoice = await org.shipAndInvoice([{ productId, quantity: 2, unitPrice: 20 }]);
    const payment = await org.pay(invoice, 40);
    const creditNote = await org.credit(invoice, [2], { warehouseId: warehouse.id });

    // The returned goods were sold again.
    const resold = await org.shipAndInvoice([{ productId, quantity: 1, unitPrice: 25 }]);
    await expect(org.cancel(creditNote.id)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Used Credit warehouse has only 1 Item at 4 free now, but 2 came back to it. The others were sold, reserved or moved since. ' +
        'If the customer owes the amount after all, invoice it with a new order.',
    });
    const back = await org.credit(resold, [1], { warehouseId: warehouse.id });

    // The money it released was refunded.
    await caller.finance.payments.refund({ id: payment.id, amount: 15, method: 'ACH' });
    await expect(org.cancel(creditNote.id)).rejects.toThrow(
      `This credit note put 40.00 of the payment of ${isoDay(org.today)} on the customer's account, and 15.00 of it has been refunded`
    );
    // Nothing happened meanwhile, and what nothing depends on can still be cancelled.
    expect(await org.state(invoice)).toEqual(['CREDITED', '0.00', '40.00', '0.00']);
    expect(await org.stock(productId)).toEqual({ onHand: 2, cost: 4 });
    await org.cancel(back.id);
    await org.expectReconciled();
  }, 30_000);

  it('are refused in a closed month, but can be dated after it', async () => {
    const org = await correcting('Closed Credit');
    const { caller, product, today } = org;
    const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 2, unitPrice: 20 }]);
    await org.backdate(invoice, addDays(today, -30));
    const lock = addDays(today, -10);
    const early = await org.credit(invoice, [1], { date: lock });
    await caller.finance.books.close({ through: lock });

    await expect(org.credit(invoice, [1], { date: lock })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: `The books are locked through ${isoDay(lock)}, so nothing can be posted on ${isoDay(lock)}. Use a later date, or ask an administrator to reopen the period.`,
    });
    await org.credit(invoice, [1], { date: addDays(lock, 1) });

    // One from the closed month is cancelled today.
    const { cancelledOn } = await org.cancel(early.id);
    expect(cancelledOn).toEqual(today);
    expect((await db.finJournal.findFirstOrThrow({ where: { orgId: org.orgId, reversalOf: { referenceId: early.id } } })).date).toEqual(today);
    await org.expectReconciled();
  });

  it('are numbered in their own series and only for people who may correct invoices', async () => {
    const org = await correcting('Credit Access');
    const { caller, orgId, product, runId } = org;
    await caller.admin.organization.update({ settings: { documentPrefixes: { creditNote: 'GS' } } });
    const invoice = await org.shipAndInvoice([{ productId: product.id, quantity: 3, unitPrice: 20 }]);
    const input = { invoiceId: invoice.id, reason: 'Broken', lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 1 }] };
    const as = async (role: 'ACCOUNTANT' | 'SALES_MANAGER' | 'SALES_REP' | 'VIEWER') => {
      const user = await caller.admin.users.create({
        email: `${role.toLowerCase().replace('_', '-')}-${runId}@integration.example`, name: role, password: 'Integration-Colleague-Password-2026!', role,
      });
      return createCaller(requestContext({ ...user, orgId, mustChangePassword: false }));
    };
    const [accountant, manager, salesRep, viewer] = [await as('ACCOUNTANT'), await as('SALES_MANAGER'), await as('SALES_REP'), await as('VIEWER')];

    const first = await accountant.sales.creditNotes.create(input);
    const second = await manager.sales.creditNotes.create(input);
    expect([first.creditNoteNumber, second.creditNoteNumber]).toEqual(['GS-000001', 'GS-000002']);
    // An accountant can't read stock, but can choose where the goods come back to.
    expect((await accountant.sales.creditNotes.creditable({ invoiceId: invoice.id })).warehouses.map((row) => row.id)).toEqual([org.warehouse.id]);
    for (const colleague of [salesRep, viewer]) {
      await expect(colleague.sales.creditNotes.create(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(colleague.sales.creditNotes.cancel({ id: first.id, reason: 'Mistake' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await viewer.sales.creditNotes.list({ status: 'ISSUED' })).total).toBe(2);
    await expect(salesRep.sales.creditNotes.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Manual journals may not pass for those of credit notes.
    await expect(caller.finance.journalEntries.create({
      date: org.today, description: 'Copy', referenceType: 'sales_credit_note', referenceId: first.id,
      lines: [{ accountId: 'a', debit: 1, credit: 0 }, { accountId: 'b', debit: 0, credit: 1 }],
    })).rejects.toThrow('reserved for an originating business workflow');
  });
});
