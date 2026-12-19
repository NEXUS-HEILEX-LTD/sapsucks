import { afterAll, describe, expect, it } from 'vitest';
import { getEffectivePermissions } from '@/core/permissions';
import { addDays, businessDate, isoDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import { createBusiness, DUE_DATE } from './business';
import {
  createCaller,
  databaseAvailable,
  interleaveBeforeCommit,
  interleaveBeforeQuery,
  registerOrganization,
  removeCreatedOrganizations,
  requestContext,
} from './support';

afterAll(removeCreatedOrganizations);

const RETRYABLE = { code: 'CONFLICT', message: expect.stringContaining('Please try again') };

/** An organization that moves in as of 30 days ago, with shortcuts for its opening balances. */
async function movingIn(label: string) {
  const business = await createBusiness(label);
  const { caller, customer, orgId, registration, vendor } = business;
  const today = businessDate(new Date(), 'UTC');
  const cutOver = addDays(today, -30);
  await caller.finance.openingBalances.setCutOverDate({ date: cutOver });

  const enterInvoice = (invoiceNumber: string, amount: number, changes: { issueDate?: Date; dueDate?: Date } = {}) =>
    caller.finance.openingBalances.invoices.enter({
      customerId: customer.id, invoiceNumber, amount, issueDate: addDays(cutOver, -20), dueDate: DUE_DATE, ...changes,
    });
  const enterBill = (billNumber: string, amount: number, changes: { issueDate?: Date; dueDate?: Date } = {}) =>
    caller.finance.openingBalances.bills.enter({
      vendorId: vendor.id, billNumber, amount, issueDate: addDays(cutOver, -20), dueDate: DUE_DATE, ...changes,
    });
  const collect = (amount: number, applications: Array<{ invoiceId: string; amount: number }> = [], date = today) =>
    caller.finance.payments.createCustomer({ customerId: customer.id, amount, method: 'ACH', date, applications });
  const payVendor = (amount: number, applications: Array<{ billId: string; amount: number }> = [], date = today) =>
    caller.finance.payments.createVendor({ vendorId: vendor.id, amount, method: 'ACH', date, applications });

  /** The balance of an account at the end of a day, as a debit, such as '-120.50' for a credit. */
  const debitBalance = async (code: string, toDate = DUE_DATE) => {
    const row = (await caller.finance.reports.trialBalance({ toDate })).rows.find((candidate) => candidate.code === code)!;
    return row.debit.minus(row.credit).toFixed(2);
  };
  const journalsOf = (referenceId: string) => db.finJournal.findMany({
    where: { orgId, OR: [{ referenceId }, { reversalOf: { referenceId } }] },
    include: { lines: { include: { account: true }, orderBy: { lineNumber: 'asc' } } },
    orderBy: { journalNumber: 'asc' },
  });
  const as = (role: string) => createCaller(requestContext({ ...registration.user, role, permissions: getEffectivePermissions(role) }));
  const agedReceivables = async (asOf: Date) => (await caller.finance.reports.arAging({ asOf })).buckets.total.toFixed(2);
  const agedPayables = async (asOf: Date) => (await caller.finance.reports.apAging({ asOf })).buckets.total.toFixed(2);
  const outOfBalance = async () => (await caller.finance.reports.reconciliation()).mismatches;

  return {
    ...business, today, cutOver, enterInvoice, enterBill, collect, payVendor, debitBalance, journalsOf, as, agedReceivables, agedPayables, outOfBalance,
  };
}

/** An organization with products to enter opening stock for, and what becomes of them. */
async function movingStock(label: string) {
  const business = await movingIn(label);
  const { caller, warehouse } = business;
  const second = await caller.inventory.warehouses.create({ code: `${label}-Z`, name: 'Second warehouse' });
  let products = 0;
  const newProduct = (cost = 3) => caller.inventory.products.create({ sku: `LAMP-${(products += 1)}`, name: 'Desk lamp', cost });
  const enter = (productId: string, quantity: number, unitCost: number, warehouseId = warehouse.id) =>
    caller.finance.openingBalances.stock.enter({ productId, warehouseId, quantity, unitCost });
  const undo = (id: string) => caller.finance.openingBalances.stock.undo({ id });
  const cost = async (id: string) => (await db.invProduct.findUniqueOrThrow({ where: { id } })).cost.toString();
  const onHand = async (productId: string) =>
    (await db.invStock.findMany({ where: { productId }, include: { warehouse: true }, orderBy: { warehouse: { code: 'asc' } } }))
      .map((row) => [row.warehouse.code, row.quantity.toNumber(), row.available.toNumber()]);
  const order = (productId: string, quantity: number) => caller.sales.orders.create({
    customerId: business.customer.id, warehouseId: warehouse.id, lines: [{ productId, quantity, unitPrice: 20 }],
  });
  const setStatus = (id: string, ...statuses: Array<'CONFIRMED' | 'SHIPPED' | 'CANCELLED'>) =>
    statuses.reduce<Promise<unknown>>((done, status) => done.then(() => caller.sales.orders.updateStatus({ id, status })), Promise.resolve());
  const reconciled = async () => {
    const report = await caller.finance.reports.reconciliation();
    return { mismatches: report.mismatches, difference: report.inventoryValuationDifference.toFixed(2) };
  };
  return { ...business, second, newProduct, enter, undo, cost, onHand, order, setStatus, reconciled };
}

describe.skipIf(!databaseAvailable)('Opening stock on PostgreSQL', () => {
  it('puts stock on hand at its cost, against opening balances and not as profit', async () => {
    const { caller, cost, cutOver, debitBalance, enter, journalsOf, newProduct, onHand, orgId, reconciled, registration, warehouse } =
      await movingStock('Stock Entry');
    const inventoryBefore = Number(await debitBalance('1200'));
    const product = await newProduct(3);

    const { id } = await enter(product.id, 12.5, 4.1234);

    expect(await cost(product.id)).toBe('4.1234');
    expect(await onHand(product.id)).toEqual([[warehouse.code, 12.5, 12.5]]);
    expect((await journalsOf(id)).map((journal) => [
      journal.referenceType, isoDay(journal.date), journal.description,
      ...journal.lines.map((line) => [line.account.code, line.debit.toFixed(2), line.credit.toFixed(2)]),
    ])).toEqual([[
      'OPENING_INVENTORY', isoDay(cutOver), `Opening balance: 12.5 ${product.sku} in ${warehouse.code}`,
      ['1200', '51.54', '0.00'], ['3900', '0.00', '51.54'],
    ]]);
    expect(Number(await debitBalance('1200')) - inventoryBefore).toBeCloseTo(51.54, 2);
    expect((await caller.finance.reports.incomeStatement({ toDate: cutOver })).netIncome.toFixed(2)).toBe('0.00');
    expect(await reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
    expect(await caller.inventory.stock.getMovements({ productId: product.id })).toMatchObject([
      { type: 'IN', referenceType: 'OPENING_INVENTORY', referenceId: id },
    ]);
    expect((await caller.finance.openingBalances.stock.list({ search: product.sku })).data).toMatchObject([
      { id, sku: product.sku, warehouse: warehouse.name },
    ]);
    expect(await db.auditLog.findFirst({ where: { orgId, entityType: 'InvOpeningStock', entityId: id } })).toMatchObject({
      action: 'ENTER_OPENING_BALANCE', userId: registration.user.id,
      newValues: { sku: product.sku, warehouse: warehouse.code, quantity: 12.5, unitCost: 4.1234, value: 51.54 },
    });
  });

  it('averages the cost of a product over its warehouses, and takes each entry out again', async () => {
    const { cost, debitBalance, enter, newProduct, onHand, reconciled, second, undo, warehouse } = await movingStock('Stock Average');
    const before = await debitBalance('1200');
    const product = await newProduct(3);
    const first = await enter(product.id, 10, 5);
    const other = await enter(product.id, 20, 8, second.id);
    expect(await cost(product.id)).toBe('7');
    await expect(enter(product.id, 1, 5)).rejects.toMatchObject({
      code: 'CONFLICT', message: `Opening stock of ${product.sku} has already been entered for this warehouse`,
    });

    await undo(first.id);
    expect(await cost(product.id)).toBe('8');
    expect(await onHand(product.id)).toEqual([[warehouse.code, 0, 0], [second.code, 20, 20]]);
    await undo(other.id);
    expect(await cost(product.id)).toBe('3');
    expect(await debitBalance('1200')).toBe(before);
    await expect(undo(other.id)).rejects.toMatchObject({ message: `The opening stock of ${product.sku} has already been undone` });

    // Entered again, corrected, it starts from scratch.
    await enter(product.id, 4, 6);
    expect([await cost(product.id), await onHand(product.id)]).toEqual(['6', [[warehouse.code, 4, 4], [second.code, 0, 0]]]);
    expect(await reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
  });

  it('is refused for a product that has stock movements, with the reason', async () => {
    const { caller, enter, newProduct, warehouse, ...business } = await movingStock('Stock Refused');
    const moved = (sku: string) => ({
      code: 'CONFLICT',
      message: `${sku} already has stock movements here, and its quantity and cost come from them. ` +
        'Opening stock has to be the first thing entered for a product; use a stock adjustment to correct its quantity instead',
    });
    const received = await newProduct();
    const purchase = await business.approvedPurchaseOrder({ productId: received.id, quantity: 5, unitCost: 2 });
    const receipt = await business.receive(purchase, 5);
    await expect(enter(received.id, 1, 5)).rejects.toMatchObject(moved(received.sku));
    const adjusted = await newProduct();
    const adjust = (quantity: number) => caller.inventory.stock.adjust({
      warehouseId: warehouse.id, productId: adjusted.id, quantity, type: quantity > 0 ? 'IN' : 'OUT',
    });
    await adjust(6);
    await expect(enter(adjusted.id, 1, 5)).rejects.toMatchObject(moved(adjusted.sku));

    // Movements that were taken back no longer count: the product is as new.
    await caller.purchasing.receipts.reverse({ id: receipt.id, reason: 'Mistake' });
    await enter(received.id, 1, 5);
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: adjusted.id, quantity: 6, type: 'OUT' });
    await enter(adjusted.id, 1, 5);
    expect(await business.reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
  });

  it('can be undone until something depends on it, and says what does', async () => {
    const { caller, cost, enter, newProduct, onHand, order, reconciled, second, setStatus, undo, warehouse, ...business } =
      await movingStock('Stock Undo');
    const product = await newProduct();
    const { id } = await enter(product.id, 10, 5);
    const refusal = (message: string) => ({ code: 'CONFLICT', message });
    const used = (what: string) => refusal(`The opening stock of ${product.sku} has been used since: ${what}. Take that back first.`);

    const sale = await order(product.id, 2);
    await setStatus(sale.id, 'CONFIRMED');
    await expect(undo(id)).rejects.toMatchObject(refusal(`${product.sku} in ${warehouse.code} is reserved for ${sale.orderNumber}. Cancel that first.`));
    await setStatus(sale.id, 'SHIPPED');
    await expect(undo(id)).rejects.toMatchObject(used(`the shipment of ${sale.orderNumber}`));
    await caller.sales.orders.reverseShipment({ id: sale.id, reason: 'Mistake' });
    await setStatus(sale.id, 'CANCELLED');

    const purchase = await business.approvedPurchaseOrder({ productId: product.id, quantity: 5, unitCost: 8 });
    const receipt = await business.receive(purchase, 5);
    await expect(undo(id)).rejects.toMatchObject(used(`the goods receipt for ${purchase.orderNumber}`));
    await caller.purchasing.receipts.reverse({ id: receipt.id, reason: 'Mistake' });

    const transfer = (fromWarehouseId: string, toWarehouseId: string) =>
      caller.inventory.stock.transfer({ fromWarehouseId, toWarehouseId, productId: product.id, quantity: 4 });
    await transfer(warehouse.id, second.id);
    await expect(undo(id)).rejects.toMatchObject(
      refusal(`The opening stock of ${product.sku} has been transferred out of ${warehouse.code} since. Transfer it back first.`)
    );
    await transfer(second.id, warehouse.id);

    const count = (newQuantity: number) => caller.inventory.adjustments.create({
      warehouseId: warehouse.id, reason: 'CYCLE_COUNT', lines: [{ productId: product.id, newQuantity }],
    });
    await count(9);
    await expect(undo(id)).rejects.toMatchObject(used(`a stock adjustment on ${isoDay(business.today)}`));
    await expect(caller.finance.openingBalances.stock.undoAll()).rejects.toThrow(`Nothing was undone. The opening stock of ${product.sku} has been used since`);
    await count(10);

    // Everything has been taken back, so nothing depends on it any more.
    await undo(id);
    expect([await cost(product.id), await onHand(product.id)]).toEqual(['3', [[warehouse.code, 0, 0], [second.code, 0, 0]]]);
    await enter(product.id, 11, 5.5);
    expect(await cost(product.id)).toBe('5.5');
    expect(await reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
  });

  it('is valued at its cost when it is sold and comes back, which is named as a use too', async () => {
    const { caller, cost, enter, newProduct, onHand, order, reconciled, setStatus, undo, warehouse } = await movingStock('Stock Returned');
    const product = await newProduct();
    const { id } = await enter(product.id, 10, 5);
    const sale = await order(product.id, 2);
    await setStatus(sale.id, 'CONFIRMED', 'SHIPPED');
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: sale.id, dueDate: DUE_DATE });
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    const creditNote = await caller.sales.creditNotes.create({
      invoiceId: invoice.id, reason: 'Returned', lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 2, warehouseId: warehouse.id }],
    });

    expect([creditNote.returnedCost.toFixed(2), await cost(product.id), await onHand(product.id)]).toEqual(['10.00', '5', [[warehouse.code, 10, 10]]]);
    await expect(undo(id)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: `The opening stock of ${product.sku} has been used since: the shipment of ${sale.orderNumber}, ` +
        `the return with ${creditNote.creditNoteNumber}. Take that back first.`,
    });
    expect(await reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
  });

  it('is undone all at once, also when it cost nothing, but not in a closed period', async () => {
    const { caller, cutOver, debitBalance, enter, journalsOf, newProduct, orgId, reconciled, undo } = await movingStock('Stock Undo All');
    const before = await debitBalance('1200');
    const entries = [];
    for (const [quantity, unitCost] of [[3, 0.3333], [5, 0], [7, 2]]) entries.push(await enter((await newProduct()).id, quantity, unitCost));
    expect(await Promise.all(entries.map(async ({ id }) => (await journalsOf(id)).length))).toEqual([1, 0, 1]);

    await caller.finance.books.close({ through: cutOver });
    await expect(undo(entries[0].id)).rejects.toThrow('Correct the quantity with a stock adjustment instead, or ask an administrator');
    await expect(enter((await newProduct()).id, 1, 1)).rejects.toThrow('Ask an administrator to reopen the period first');
    await caller.finance.books.reopen({ through: null });

    expect(await caller.finance.openingBalances.stock.undoAll()).toEqual({ undone: 3 });
    expect(await debitBalance('1200', cutOver)).toBe('0.00');
    expect(await debitBalance('1200')).toBe(before);
    expect((await caller.finance.openingBalances.checklist()).stock).toMatchObject({ count: 0 });
    expect(await db.invMovement.count({ where: { orgId, referenceType: 'OPENING_INVENTORY_REVERSAL' } })).toBe(3);
    expect(await reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
    await expect(caller.finance.openingBalances.stock.undoAll()).rejects.toMatchObject({ message: 'There is no opening stock to undo' });
  });

  it('never sets the cost of a product that is being received at the same time', async () => {
    const { enter, newProduct, reconciled, ...business } = await movingStock('Stock Race');
    const product = await newProduct();
    const purchase = await business.approvedPurchaseOrder({ productId: product.id, quantity: 5, unitCost: 2 });

    const spy = interleaveBeforeQuery('invOpeningStock', 'createManyAndReturn', () => business.receive(purchase, 5));
    try {
      await expect(enter(product.id, 10, 5)).rejects.toMatchObject(RETRYABLE);
    } finally {
      spy.mockRestore();
    }
    expect(await reconciled()).toEqual({ mismatches: 0, difference: '0.00' });
  });
});

describe.skipIf(!databaseAvailable)('Opening invoices and bills on PostgreSQL', () => {
  it('posts them on the cut-over date against opening balances, and lists them like any other', async () => {
    const { caller, customer, cutOver, debitBalance, enterBill, enterInvoice, journalsOf, orgId, outOfBalance, registration, vendor } =
      await movingIn('Opening Documents');

    const invoice = await enterInvoice('2041', 120.5);
    const bill = await enterBill('LW-77', 80, { dueDate: addDays(cutOver, 5) });

    const posted = async (id: string) => (await journalsOf(id)).map((journal) => ({
      type: journal.referenceType,
      date: isoDay(journal.date),
      status: journal.status,
      description: journal.description,
      lines: journal.lines.map((line) => [line.account.code, line.debit.toFixed(2), line.credit.toFixed(2)]),
    }));
    expect(await posted(invoice.id)).toEqual([{
      type: 'OPENING_INVOICE', date: isoDay(cutOver), status: 'POSTED', description: `Opening balance: invoice 2041, ${customer.name}`,
      lines: [['1100', '120.50', '0.00'], ['3900', '0.00', '120.50']],
    }]);
    expect(await posted(bill.id)).toEqual([{
      type: 'OPENING_BILL', date: isoDay(cutOver), status: 'POSTED', description: `Opening balance: bill LW-77, ${vendor.name}`,
      lines: [['3900', '80.00', '0.00'], ['2000', '0.00', '80.00']],
    }]);
    expect(await debitBalance('3900')).toBe('-40.50');
    expect(await debitBalance('1100', addDays(cutOver, -1))).toBe('0.00');
    expect(await outOfBalance()).toBe(0);

    // The bill fell due since, and it arrives overdue instead of becoming so at the first look.
    expect(await caller.sales.invoices.getById({ id: invoice.id })).toMatchObject({
      invoiceNumber: '2041', status: 'SENT', orderId: null, order: null, lines: [], issueDate: addDays(cutOver, -20), openingDate: cutOver,
    });
    expect(await caller.purchasing.bills.getById({ id: bill.id })).toMatchObject({ status: 'OVERDUE', order: null, lines: [] });
    expect((await caller.sales.invoices.list({ search: '2041' })).data.map((row) => row.id)).toEqual([invoice.id]);
    expect((await caller.purchasing.bills.list({})).data.map((row) => row.id)).toEqual([bill.id]);
    expect((await caller.finance.receivables.list({})).data).toMatchObject([{ invoice: { invoiceNumber: '2041' } }]);
    expect((await caller.finance.payables.list({ overdue: true })).data).toMatchObject([{ bill: { billNumber: 'LW-77' } }]);
    expect(await db.auditLog.findMany({ where: { orgId, action: { in: ['ENTER_OPENING_BALANCE', 'MARK_OVERDUE'] } }, orderBy: { timestamp: 'asc' } }))
      .toMatchObject([
        { userId: registration.user.id, entityType: 'SalesInvoice', entityId: invoice.id, newValues: { number: '2041', openAmount: 120.5 } },
        { userId: registration.user.id, entityType: 'PurBill', entityId: bill.id, newValues: { number: 'LW-77', openAmount: 80 } },
      ]);
  });

  it('keeps them out of revenue, tax reports, the sales summary and the sales and invoice counts', async () => {
    const business = await movingIn('Opening Not Sales');
    const { caller, collect, cutOver, enterBill, enterInvoice } = business;
    const figures = async () => {
      const { netSales, invoiceCount, revenueTrend, cashCollected } = await caller.dashboard.summary({});
      const { invoiceCount: summarized, revenue, tax, paid, invoices } = await caller.finance.reports.salesSummary({});
      const { outputTax, inputTax, rates } = await caller.finance.reports.taxSummary({});
      const { netIncome } = await caller.finance.reports.incomeStatement({});
      return JSON.parse(JSON.stringify({
        netSales, invoiceCount, revenueTrend, cashCollected, summarized, revenue, tax, paid, outputTax, inputTax, rates, netIncome,
        invoices: invoices.map((row) => row.invoiceNumber),
      }));
    };
    await business.issuedInvoice({ unitPrice: 100, taxRate: 10 });
    const before = await figures();
    expect(before).toMatchObject({ invoiceCount: 1, summarized: 1, outputTax: '10', invoices: ['INV-000001'] });

    const invoice = await enterInvoice('2041', 500, { issueDate: cutOver });
    await enterBill('LW-77', 300);
    const cancelled = await enterInvoice('2042', 50);
    await caller.sales.invoices.updateStatus({ id: cancelled.id, status: 'CANCELLED' });
    expect(await figures()).toEqual(before);

    // The money that comes in for it is collected here, so it does count.
    await collect(500, [{ invoiceId: invoice.id, amount: 500 }]);
    expect(await figures()).toEqual({ ...before, cashCollected: '500' });
    expect(await caller.dashboard.summary({})).toMatchObject({ openReceivables: expect.anything() });
    expect((await caller.dashboard.summary({})).openReceivables!.toFixed(2)).toBe('110.00');
  });

  it('counts money that was in the bank as cash at the start, not as a cash flow', async () => {
    const { caller, collect, cutOver, orgId, today } = await movingIn('Opening Cash');
    const accounts = new Map((await db.finAccount.findMany({ where: { orgId } })).map((account) => [account.code, account.id]));
    const loan = await caller.finance.accounts.create({ code: '2500', name: 'Bank loan', type: 'LIABILITY' });
    const journal = await caller.finance.journalEntries.create({
      date: cutOver,
      description: 'Bank and loan brought over',
      lines: [
        { accountId: accounts.get('1000')!, debit: 900 }, { accountId: loan.id, credit: 600 }, { accountId: accounts.get('3900')!, credit: 300 },
      ],
    });
    await caller.finance.journalEntries.post({ id: journal.id });
    await collect(50);

    for (const fromDate of [addDays(cutOver, -5), cutOver, addDays(cutOver, 1)]) {
      const { openingCash, netCashFlow, closingCash, sections } = await caller.finance.reports.cashFlow({ fromDate, toDate: today });
      expect([openingCash, netCashFlow, closingCash].map(Number), isoDay(fromDate)).toEqual([900, 50, 950]);
      expect(sections.flatMap((section) => section.lines.map((line) => [section.activity, line.code, Number(line.amount)]))).toEqual([['OPERATING', '1100', 50]]);
    }
  });

  it('lets an opening invoice and an invoice made here have the same number', async () => {
    const business = await movingIn('Opening Numbers');
    const { caller, enterInvoice } = business;
    const first = await enterInvoice('INV-000001', 10);
    const second = await enterInvoice('INV-000002', 20);

    // The numbers made here begin with the first and leave none out.
    const own = [await business.issuedInvoice(), await business.issuedInvoice()];
    expect(own.map((invoice) => invoice.invoiceNumber)).toEqual(['INV-000001', 'INV-000002']);
    await expect(enterInvoice('INV-000001', 10)).rejects.toMatchObject({
      code: 'CONFLICT', message: 'Invoice INV-000001 has already been entered as an opening balance',
    });
    // One that comes later may have a number that was already given out here.
    await caller.finance.openingBalances.invoices.undo({ id: first.id });
    const again = await enterInvoice('INV-000001', 15);

    // By its number, people mean the invoice made here; the others are found if there is none.
    expect((await caller.sales.invoices.getByNumber({ invoiceNumber: 'INV-000001' })).id).toBe(own[0].id);
    expect((await caller.sales.invoices.list({ search: 'INV-000001' })).data.map((row) => row.id).sort())
      .toEqual([first.id, own[0].id, again.id].sort());
    // The checklist suggests another prefix for new invoices as long as the two look alike.
    expect((await caller.finance.openingBalances.checklist()).lookalikeNumber).toBe('INV-000001');
    await caller.admin.organization.update({ settings: { documentPrefixes: { invoice: 'RE' } } });
    expect((await caller.finance.openingBalances.checklist()).lookalikeNumber).toBeNull();
    const old = await enterInvoice('OLD-9', 5);
    expect((await caller.sales.invoices.getByNumber({ invoiceNumber: 'OLD-9' })).id).toBe(old.id);
    expect((await caller.sales.invoices.getById({ id: second.id })).invoiceNumber).toBe('INV-000002');
  });

  it('refuses a bill number that the vendor has used, here or before', async () => {
    const business = await movingIn('Opening Bill Numbers');
    const { caller, enterBill, vendor } = business;
    const order = await business.approvedPurchaseOrder();
    await business.receive(order);
    const bill = await business.bill(order);
    const taken = { code: 'CONFLICT', message: `This vendor already has a bill numbered ${bill.billNumber}` };
    await expect(enterBill(bill.billNumber, 5)).rejects.toMatchObject(taken);

    await enterBill('LW-1', 5);
    const next = await business.approvedPurchaseOrder();
    await business.receive(next);
    await expect(caller.purchasing.bills.create({
      vendorId: vendor.id, orderId: next.id, billNumber: 'LW-1', dueDate: DUE_DATE, lines: [{ orderLineId: next.lines[0].id, quantity: 1, unitCost: 4 }],
    })).rejects.toMatchObject({ code: 'CONFLICT', message: 'This vendor already has a bill numbered LW-1' });
  });

  it('ages them by their own due dates, from the cut-over date on', async () => {
    const { agedPayables, agedReceivables, caller, collect, cutOver, debitBalance, enterBill, enterInvoice, today } = await movingIn('Opening Aging');
    const old = await enterInvoice('2041', 100, { issueDate: addDays(cutOver, -80), dueDate: addDays(cutOver, -50) });
    await enterInvoice('2042', 20, { issueDate: cutOver, dueDate: addDays(cutOver, 5) });
    await enterBill('LW-77', 30, { issueDate: addDays(cutOver, -40), dueDate: addDays(cutOver, -10) });
    await collect(60, [{ invoiceId: old.id, amount: 60 }], addDays(cutOver, 10));

    const buckets = async (asOf: Date) => {
      const { buckets: aged } = await caller.finance.reports.arAging({ asOf });
      return Object.fromEntries(Object.entries(aged).filter(([, amount]) => !amount.isZero()).map(([name, amount]) => [name, amount.toNumber()]));
    };
    expect(await buckets(addDays(cutOver, -1))).toEqual({});
    expect(await buckets(cutOver)).toEqual({ days31To60: 100, current: 20, total: 120 });
    expect(await buckets(today)).toEqual({ days61To90: 40, days1To30: 20, total: 60 });
    // Each of these days, the ledger says the same.
    for (const asOf of [addDays(cutOver, -1), cutOver, addDays(cutOver, 9), addDays(cutOver, 10), today]) {
      expect(await agedReceivables(asOf), isoDay(asOf)).toBe(await debitBalance('1100', asOf));
      expect(`-${await agedPayables(asOf)}`.replace('-0.00', '0.00'), isoDay(asOf)).toBe(await debitBalance('2000', asOf));
    }
  });

  it('can be paid in parts, from a payment on account, and refunded', async () => {
    const { caller, collect, cutOver, debitBalance, enterBill, enterInvoice, outOfBalance, payVendor } = await movingIn('Opening Payments');
    const invoice = await enterInvoice('2041', 100);
    const bill = await enterBill('LW-77', 70);

    const onAccount = await collect(150, [{ invoiceId: invoice.id, amount: 30 }]);
    expect(await caller.sales.invoices.getById({ id: invoice.id })).toMatchObject({ status: 'PARTIAL' });
    await caller.finance.payments.applyToDocuments({ id: onAccount.id, applications: [{ invoiceId: invoice.id, amount: 70 }] });
    expect(await caller.sales.invoices.getById({ id: invoice.id })).toMatchObject({ status: 'PAID' });
    await caller.finance.payments.refund({ id: onAccount.id, amount: 50, method: 'ACH' });
    await payVendor(70, [{ billId: bill.id, amount: 70 }]);
    expect(await caller.purchasing.bills.getById({ id: bill.id })).toMatchObject({ status: 'PAID' });

    expect([await debitBalance('1100'), await debitBalance('2000'), await debitBalance('1000')]).toEqual(['0.00', '0.00', '30.00']);
    expect(await outOfBalance()).toBe(0);
    await expect(collect(1, [{ invoiceId: (await enterInvoice('2042', 5)).id, amount: 1 }], addDays(cutOver, -1)))
      .rejects.toThrow('earlier payments are already taken off it');
  });

  it('undoes a mistake as if it had never been entered, unless something was paid on it', async () => {
    const { agedReceivables, caller, collect, cutOver, debitBalance, enterInvoice, journalsOf, outOfBalance, today } = await movingIn('Opening Undo');
    const { invoices } = caller.finance.openingBalances;
    const wrong = await enterInvoice('2041', 1200);
    const payment = await collect(100, [{ invoiceId: wrong.id, amount: 100 }]);
    await expect(invoices.undo({ id: wrong.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: `2041 has been paid since (100.00 on ${isoDay(today)}). Reverse that under Finance → Payments first, then undo the invoice.`,
    });

    await caller.finance.payments.reverse({ id: payment.id, reason: 'Wrong invoice' });
    expect(await invoices.undo({ id: wrong.id })).toEqual({ undone: 1 });
    expect((await journalsOf(wrong.id)).map((journal) => [journal.status, isoDay(journal.date)]))
      .toEqual([['REVERSED', isoDay(cutOver)], ['POSTED', isoDay(cutOver)]]);
    for (const asOf of [cutOver, addDays(today, -1), today]) {
      expect([await debitBalance('1100', asOf), await agedReceivables(asOf)], isoDay(asOf)).toEqual(['0.00', '0.00']);
    }
    expect((await caller.sales.invoices.getById({ id: wrong.id })).status).toBe('CANCELLED');
    await expect(invoices.undo({ id: wrong.id })).rejects.toMatchObject({ message: '2041 has already been undone or cancelled' });

    // Entering it again corrects the balance of the cut-over date itself.
    await enterInvoice('2041', 120);
    expect(await debitBalance('1100', cutOver)).toBe('120.00');
    expect(await outOfBalance()).toBe(0);

    const second = await enterInvoice('2042', 80);
    await collect(80, [{ invoiceId: second.id, amount: 80 }]);
    await expect(invoices.undoAll()).rejects.toThrow('Nothing was undone, because some invoices are no longer open in full: 2042.');
    expect((await invoices.list({})).total).toBe(2);
  });

  it('brings over money on account with a payment and a journal', async () => {
    const { caller, collect, cutOver, debitBalance, enterInvoice, orgId, outOfBalance, today } = await movingIn('Opening On Account');
    const accounts = new Map((await db.finAccount.findMany({ where: { orgId } })).map((account) => [account.code, account.id]));
    const payment = await collect(40, [], cutOver);
    const { id } = await caller.finance.journalEntries.create({
      date: cutOver,
      description: 'Received before the cut-over date',
      lines: [{ accountId: accounts.get('3900')!, debit: 40 }, { accountId: accounts.get('1000')!, credit: 40 }],
    });
    await caller.finance.journalEntries.post({ id });

    expect([await debitBalance('1000'), await debitBalance('1100'), await debitBalance('3900')]).toEqual(['0.00', '-40.00', '40.00']);
    const invoice = await enterInvoice('2041', 100);
    await caller.finance.payments.applyToDocuments({ id: payment.id, applications: [{ invoiceId: invoice.id, amount: 40 }] });
    expect(await caller.sales.invoices.getById({ id: invoice.id })).toMatchObject({ status: 'PARTIAL' });
    expect([await debitBalance('1100', today), await outOfBalance()]).toEqual(['60.00', 0]);
  });

  it('can be written off from the cut-over date on, but not credited', async () => {
    const { agedReceivables, caller, cutOver, debitBalance, enterInvoice, outOfBalance } = await movingIn('Opening Write-off');
    const { id } = await enterInvoice('2041', 120);
    const [{ id: accountId }] = await caller.sales.invoices.writeOffAccounts();
    const writeOff = (date: Date) => caller.sales.invoices.writeOff({ invoiceId: id, amount: 20, accountId, date, reason: 'Never paid' });

    // The invoice is older, but there was no receivable in these books yet.
    await expect(writeOff(addDays(cutOver, -1))).rejects.toMatchObject({
      code: 'BAD_REQUEST', message: `The date cannot be before the cut-over date, ${isoDay(cutOver)}`,
    });
    await writeOff(addDays(cutOver, 2));
    for (const [asOf, open] of [[addDays(cutOver, -1), '0.00'], [cutOver, '120.00'], [addDays(cutOver, 2), '100.00']] as const) {
      expect([await debitBalance('1100', asOf), await agedReceivables(asOf)], isoDay(asOf)).toEqual([open, open]);
    }
    expect(await outOfBalance()).toBe(0);
    expect(await caller.sales.creditNotes.creditable({ invoiceId: id })).toMatchObject({ lines: [] });

    // What was written off has to be taken back before the opening balance.
    const { invoices } = caller.finance.openingBalances;
    await expect(invoices.undo({ id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: `2041 has been written off since (20.00 on ${isoDay(addDays(cutOver, 2))}). ` +
        'Undo that in its details under Sales → Invoices first, then undo the invoice.',
    });
    await expect(invoices.undoAll()).rejects.toThrow('2041. Take back their payments and write-offs first');
    const { writeOffs } = await caller.sales.invoices.getById({ id });
    await caller.sales.invoices.undoWriteOff({ id: writeOffs[0].id, reason: 'Wrong invoice' });
    expect(await invoices.undo({ id })).toEqual({ undone: 1 });
    expect([await debitBalance('1100'), await debitBalance('3900'), await outOfBalance()]).toEqual(['0.00', '0.00', 0]);
  });

  it('undoes all of them at once', async () => {
    const { caller, cutOver, debitBalance, enterBill, orgId } = await movingIn('Opening Undo All');
    const { bills } = caller.finance.openingBalances;
    for (const number of ['1', '2', '3']) await enterBill(number, 10);
    expect((await bills.list({ pageSize: 2 })).data.map((bill) => [bill.number, bill.balance.toNumber()])).toEqual([['1', 10], ['2', 10]]);
    expect((await bills.list({ search: '3' })).total).toBe(1);

    expect(await bills.undoAll()).toEqual({ undone: 3 });
    expect(await debitBalance('2000', cutOver)).toBe('0.00');
    expect(await db.auditLog.count({ where: { orgId, action: 'UNDO_OPENING_BALANCE', entityType: 'PurBill' } })).toBe(3);
    await expect(bills.undoAll()).rejects.toMatchObject({ code: 'CONFLICT', message: 'There are no opening bills to undo' });
  });

  it('corrects the cut-over date when one is cancelled, until that day is closed', async () => {
    const { agedPayables, agedReceivables, caller, cutOver, debitBalance, enterBill, enterInvoice, journalsOf, outOfBalance, today } =
      await movingIn('Opening Closed Books');
    const [early, late] = [await enterInvoice('1', 10), await enterInvoice('2', 20)];
    const bill = await enterBill('LW-77', 30);
    await caller.sales.invoices.updateStatus({ id: early.id, status: 'CANCELLED' });
    expect(await debitBalance('1100', cutOver)).toBe('20.00');

    await caller.finance.books.close({ through: cutOver });
    const closed = `The books are locked through ${isoDay(cutOver)}`;
    await expect(enterInvoice('3', 5)).rejects.toThrow(
      `${closed}, and opening balances are posted on the cut-over date, ${isoDay(cutOver)}. Ask an administrator to reopen the period first.`
    );
    await expect(caller.finance.openingBalances.invoices.undo({ id: late.id })).rejects.toThrow(
      `${closed}, so nothing can be posted on ${isoDay(cutOver)}. Cancel the invoice under Sales → Invoices instead, ` +
        'which is dated today, or ask an administrator to reopen the period.'
    );
    await expect(caller.finance.openingBalances.bills.undo({ id: bill.id })).rejects.toThrow('Cancel the bill under Purchasing → Bills instead');

    // Cancelled like any other: the closed day keeps its balances, and the aging agrees with them.
    await caller.sales.invoices.updateStatus({ id: late.id, status: 'CANCELLED' });
    await caller.purchasing.bills.updateStatus({ id: bill.id, status: 'CANCELLED' });
    expect((await journalsOf(late.id)).map((journal) => isoDay(journal.date))).toEqual([isoDay(cutOver), isoDay(today)]);
    expect([await debitBalance('1100', cutOver), await agedReceivables(cutOver)]).toEqual(['20.00', '20.00']);
    expect([await debitBalance('2000', cutOver), await agedPayables(cutOver)]).toEqual(['-30.00', '30.00']);
    expect([await debitBalance('1100'), await agedReceivables(today), await debitBalance('2000'), await agedPayables(today)])
      .toEqual(['0.00', '0.00', '0.00', '0.00']);
    expect(await outOfBalance()).toBe(0);
  });

  it('chooses a cut-over date that is past, open and the same for everything entered', async () => {
    const { caller, orgId } = await registerOrganization('Cut-over Date');
    const today = businessDate(new Date(), 'UTC');
    const { setCutOverDate, checklist, invoices } = caller.finance.openingBalances;
    const customer = await caller.sales.customers.create({ name: 'Harbor Hotel' });
    const enter = () => invoices.enter({ customerId: customer.id, invoiceNumber: '1', amount: 5, issueDate: addDays(today, -60), dueDate: today });
    expect(await checklist()).toMatchObject({ date: null, locked: false, trialBalance: [], account: { code: '3900' } });
    await expect(enter()).rejects.toMatchObject({ code: 'CONFLICT', message: 'Choose the cut-over date under Finance → Opening balances first' });

    await expect(setCutOverDate({ date: addDays(today, 1) })).rejects.toThrow(`cannot be in the future; today is ${isoDay(today)}`);
    await caller.finance.books.close({ through: addDays(today, -40) });
    await expect(setCutOverDate({ date: addDays(today, -40) })).rejects.toThrow('Choose a later date, or ask an administrator');
    await setCutOverDate({ date: addDays(today, -39) });
    await setCutOverDate({ date: addDays(today, -30) });
    const { id } = await enter();
    await setCutOverDate({ date: addDays(today, -30) });
    await expect(setCutOverDate({ date: addDays(today, -20) })).rejects.toThrow(
      `Opening balances have been entered on ${isoDay(addDays(today, -30))}. Undo them before you choose another cut-over date.`
    );

    expect(await checklist()).toMatchObject({
      date: addDays(today, -30), invoices: { count: 1 }, bills: { count: 0 }, stock: { count: 0 },
      trialBalance: [{ code: '1100' }, { code: '3900' }],
    });
    await invoices.undo({ id });
    await setCutOverDate({ date: addDays(today, -20) });
    expect(await checklist()).toMatchObject({ invoices: { count: 0 }, trialBalance: [] });
    expect(await db.auditLog.findMany({ where: { orgId, action: 'SET_CUT_OVER_DATE' }, orderBy: { timestamp: 'asc' }, select: { newValues: true } }))
      .toEqual([-39, -30, -20].map((days) => ({ newValues: { cutOverDate: isoDay(addDays(today, days)) } })));
  });

  it('never leaves an entry behind on another cut-over date', async () => {
    const { caller, cutOver, enterInvoice, orgId } = await movingIn('Cut-over Race');
    const spy = interleaveBeforeCommit(() => enterInvoice('1', 10));
    try {
      await expect(caller.finance.openingBalances.setCutOverDate({ date: addDays(cutOver, 1) })).rejects.toMatchObject(RETRYABLE);
    } finally {
      spy.mockRestore();
    }
    expect((await caller.finance.openingBalances.checklist()).date).toEqual(cutOver);

    // Two people who enter the same invoice at once get one.
    const twice = interleaveBeforeQuery('salesInvoice', 'createManyAndReturn', () => enterInvoice('2', 20));
    try {
      await expect(enterInvoice('2', 20)).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      twice.mockRestore();
    }
    expect(await db.salesInvoice.count({ where: { orgId, invoiceNumber: '2' } })).toBe(1);
  });

  it('adds the account to an organization that signed up through the previous version', async () => {
    const { caller, orgId } = await registerOrganization('Late Account');
    await db.finAccount.delete({ where: { orgId_code: { orgId, code: '3900' } } });
    await caller.finance.accounts.create({ code: '3900', name: 'Our own', type: 'EQUITY' });
    expect((await caller.finance.openingBalances.checklist()).account).toBeNull();

    await caller.finance.openingBalances.setCutOverDate({ date: new Date('2026-01-31T00:00:00.000Z') });

    expect((await caller.finance.openingBalances.checklist()).account).toMatchObject({ code: '3901', name: 'Opening Balances' });
    expect(await db.finAccount.count({ where: { orgId, isSystem: true, code: { startsWith: '39' } } })).toBe(1);
  });

  it('is for owners, administrators and accountants', async () => {
    const { as, customer, cutOver, enterInvoice } = await movingIn('Opening Roles');
    const invoice = { customerId: customer.id, amount: 5, issueDate: cutOver, dueDate: DUE_DATE };
    const refused = { code: 'FORBIDDEN' };
    for (const role of ['ADMIN', 'ACCOUNTANT']) {
      const { id } = await as(role).finance.openingBalances.invoices.enter({ ...invoice, invoiceNumber: role });
      await as(role).finance.openingBalances.invoices.undo({ id });
    }
    const { id } = await enterInvoice('1', 5);
    for (const role of ['VIEWER', 'SALES_MANAGER', 'SALES_REP', 'WAREHOUSE']) {
      const { openingBalances } = as(role).finance;
      await expect(openingBalances.invoices.enter({ ...invoice, invoiceNumber: role }), role).rejects.toMatchObject(refused);
      await expect(openingBalances.invoices.undo({ id }), role).rejects.toMatchObject(refused);
      await expect(openingBalances.invoices.undoAll(), role).rejects.toMatchObject(refused);
      await expect(openingBalances.setCutOverDate({ date: cutOver }), role).rejects.toMatchObject(refused);
      if (role === 'VIEWER') await expect(openingBalances.checklist()).resolves.toBeDefined();
      else await expect(openingBalances.checklist(), role).rejects.toMatchObject(refused);
    }
  });
});
