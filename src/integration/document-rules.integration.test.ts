import { afterAll, describe, expect, it } from 'vitest';
import { db } from '@/shared/db/client';
import { createBusiness, DUE_DATE } from './business';
import {
  databaseAvailable,
  interleaveAfterFirstRead,
  interleaveBeforeCommit,
  removeCreatedOrganizations,
} from './support';

afterAll(removeCreatedOrganizations);

/** The refusal of a request that lost a race: nothing was saved, and trying again is safe. */
const RETRYABLE = { code: 'CONFLICT', message: expect.stringContaining('Please try again') };

describe.skipIf(!databaseAvailable)('Document rules on PostgreSQL', () => {
  it('keeps a vendor active while goods it delivered are unbilled, even on a cancelled order', async () => {
    const business = await createBusiness('Vendor Guard');
    const { caller, vendor } = business;
    const setActive = (isActive: boolean) => caller.purchasing.vendors.update({ id: vendor.id, isActive });
    const billAndPay = async (quantity: number) => {
      const bill = await business.bill(order, quantity);
      const amount = bill.total.toNumber();
      await caller.finance.payments.createVendor({
        vendorId: vendor.id,
        amount,
        method: 'ACH',
        date: new Date(),
        applications: [{ billId: bill.id, amount }],
      });
    };
    // Goods another vendor delivered never hold this one back.
    const other = await caller.purchasing.vendors.create({ code: 'OTHER', name: 'Other vendor' });
    await business.receive(await business.approvedPurchaseOrder({ vendorId: other.id }));

    // Four of ten units arrive, then the rest is cancelled: the order is closed, and only the
    // comparison of its lines' billed and received quantities still shows the four units.
    const order = await business.approvedPurchaseOrder({ quantity: 10 });
    await business.receive(order, 4);
    await caller.purchasing.purchaseOrders.cancel({ id: order.id });
    await expect(setActive(false)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This vendor has open documents: 1 purchase order. Close or cancel them before deactivating.',
    });
    await expect(caller.purchasing.vendors.delete({ id: vendor.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This vendor has open documents: 1 purchase order. Close or cancel them before deleting.',
    });

    await billAndPay(3);
    await expect(setActive(false)).rejects.toMatchObject({ message: expect.stringContaining('1 purchase order.') });
    await billAndPay(1);
    expect((await setActive(false)).isActive).toBe(false);

    // Reversing the receipt of unbilled goods settles them as well.
    await setActive(true);
    const returned = await business.approvedPurchaseOrder();
    const receipt = await business.receive(returned);
    await expect(caller.purchasing.vendors.delete({ id: vendor.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await caller.purchasing.receipts.reverse({ id: receipt.id, reason: 'Sent back' });
    await caller.purchasing.purchaseOrders.cancel({ id: returned.id });
    expect((await caller.purchasing.vendors.delete({ id: vendor.id })).deletedAt).not.toBeNull();
  });

  it('counts only the active invoices of each listed order', async () => {
    const business = await createBusiness('Invoice Count');
    const { caller } = business;
    const order = await business.shippedOrder();
    const neverInvoiced = await business.shippedOrder();
    const activeInvoices = async (id: string) =>
      (await caller.sales.orders.list({})).data.find((row) => row.id === id)!._count.invoices;
    const cancelled = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: DUE_DATE });
    await caller.sales.invoices.updateStatus({ id: cancelled.id, status: 'SENT' });
    expect(await activeInvoices(order.id)).toBe(1);
    await caller.sales.invoices.updateStatus({ id: cancelled.id, status: 'CANCELLED' });
    expect(await activeInvoices(order.id)).toBe(0);

    await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: DUE_DATE });

    expect(await db.salesInvoice.count({ where: { orderId: order.id } })).toBe(2);
    expect(await activeInvoices(order.id)).toBe(1);
    expect(await activeInvoices(neverInvoiced.id)).toBe(0);
  });

  it('reverses an earlier receipt once the later receipt of its product is reversed, not before', async () => {
    const business = await createBusiness('Receipt Order');
    const { caller, orgId } = business;
    const product = await caller.inventory.products.create({ sku: 'LAYERED', name: 'Layered widget' });
    const firstOrder = await business.approvedPurchaseOrder({ productId: product.id, quantity: 3, unitCost: 10 });
    const secondOrder = await business.approvedPurchaseOrder({ productId: product.id, quantity: 2, unitCost: 20 });
    const first = await business.receive(firstOrder, 3);
    const second = await business.receive(secondOrder, 2);
    const reverse = (id: string) => caller.purchasing.receipts.reverse({ id, reason: 'Wrong supplier' });
    const layers = async () => {
      const { cost } = await db.invProduct.findUniqueOrThrow({ where: { id: product.id } });
      const stock = await db.invStock.findFirstOrThrow({ where: { orgId, productId: product.id } });
      return { onHand: stock.quantity.toNumber(), cost: cost.toNumber(), unbilled: await business.balance('2200') };
    };
    expect(await layers()).toEqual({ onHand: 5, cost: 14, unbilled: '70.00' });

    await expect(reverse(first.id)).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('later receipt') });
    expect(await layers()).toEqual({ onHand: 5, cost: 14, unbilled: '70.00' });

    await reverse(second.id);
    expect(await layers()).toEqual({ onHand: 3, cost: 10, unbilled: '30.00' });
    const { order } = await reverse(first.id);
    expect(await layers()).toEqual({ onHand: 0, cost: 0, unbilled: '0.00' });
    expect(order.lines[0].quantityReceived.toNumber()).toBe(0);
    expect((await caller.finance.reports.reconciliation()).mismatches).toBe(0);
  });

  it('reverses a receipt once the later shipment of its product is reversed, not before', async () => {
    const business = await createBusiness('Shipped Receipt');
    const { caller, customer, orgId, warehouse } = business;
    const product = await caller.inventory.products.create({ sku: 'SHIPPED', name: 'Shipped widget' });
    const receipt = await business.receive(await business.approvedPurchaseOrder({ productId: product.id, quantity: 3, unitCost: 10 }), 3);
    const reverse = () => caller.purchasing.receipts.reverse({ id: receipt.id, reason: 'Wrong goods' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 15 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });

    await expect(reverse()).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('must be reversed first') });
    await caller.sales.orders.reverseShipment({ id: order.id, reason: 'Never left' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CANCELLED' });
    await reverse();

    const stock = await db.invStock.findFirstOrThrow({ where: { orgId, productId: product.id } });
    expect([stock.quantity.toNumber(), stock.reserved.toNumber()]).toEqual([0, 0]);
    expect((await caller.finance.reports.reconciliation()).mismatches).toBe(0);
  });

  it.each(['APPROVED', 'SENT'] as const)('returns a purchase order to %s once all its receipts are reversed', async (status) => {
    const business = await createBusiness('Reversed Order');
    const { caller, product, vendor, warehouse } = business;
    const bolts = await caller.inventory.products.create({ sku: 'BOLT', name: 'Bolts' });
    const order = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitCost: 4 }, { productId: bolts.id, quantity: 1, unitCost: 2 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'APPROVED' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status });
    const receiveLine = (productId: string) => caller.purchasing.receipts.create({
      orderId: order.id,
      lines: [{ orderLineId: order.lines.find((line) => line.productId === productId)!.id, quantity: 1 }],
    });
    const first = await receiveLine(product.id);
    const second = await receiveLine(bolts.id);
    expect([first.order.status, second.order.status]).toEqual(['PARTIAL', 'RECEIVED']);

    // The receipt that found the order in its earlier status is reversed first.
    const reverse = async (id: string) =>
      (await caller.purchasing.receipts.reverse({ id, reason: 'Wrong supplier' })).order.status;
    expect(await reverse(first.receipt.id)).toBe('PARTIAL');
    expect(await reverse(second.receipt.id)).toBe(status);
  });

  it.each([
    ['a zero price', { unitPrice: 0, taxRate: 10 }],
    ['a full discount', { unitPrice: 25, discount: 100, taxRate: 10 }],
  ])('issues an invoice that totals zero through %s as paid, and can cancel it', async (_reason, terms) => {
    const business = await createBusiness('Free Invoice');
    const { caller, customer, orgId } = business;
    const order = await business.shippedOrder(terms);
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: DUE_DATE });

    const issued = await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });

    expect(issued).toMatchObject({ status: 'PAID', sentAt: expect.any(Date), paidAt: expect.any(Date) });
    expect(issued.arEntries.map((entry) => [entry.amount.toNumber(), entry.balance.toNumber()])).toEqual([[0, 0]]);
    expect(await db.finJournal.count({ where: { orgId, referenceId: invoice.id } })).toBe(0);
    // Nothing is owed, so it never turns overdue and doesn't keep the customer active.
    await db.salesInvoice.update({
      where: { id: invoice.id },
      data: { issueDate: new Date('2026-01-01T00:00:00.000Z'), dueDate: new Date('2026-01-31T00:00:00.000Z') },
    });
    expect((await caller.sales.invoices.getById({ id: invoice.id })).status).toBe('PAID');
    await caller.sales.customers.update({ id: customer.id, isActive: false });
    await caller.sales.customers.update({ id: customer.id, isActive: true });

    // Cancelling it frees the order for a correction.
    expect((await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'CANCELLED' })).status).toBe('CANCELLED');
    expect((await caller.sales.orders.reverseShipment({ id: order.id, reason: 'Sent by mistake' })).status).toBe('CONFIRMED');
    expect(await db.finJournal.count({ where: { orgId, referenceId: invoice.id } })).toBe(0);
  });

  it('clears goods received not invoiced with bills that each total zero', async () => {
    const business = await createBusiness('Sub-cent Bill');
    const { caller, orgId } = business;
    const product = await caller.inventory.products.create({ sku: 'SCREW', name: 'Screw' });
    // Three units at 0.003 are received as one cent, but each is billed as 0.00.
    const order = await business.approvedPurchaseOrder({ productId: product.id, quantity: 3, unitCost: 0.003 });
    await business.receive(order, 3);
    expect(await business.balance('2200')).toBe('0.01');

    const bills = [await business.bill(order), await business.bill(order), await business.bill(order)];

    expect(bills.map((bill) => bill.total.toFixed(2))).toEqual(['0.00', '0.00', '0.00']);
    expect(await business.balance('2200')).toBe('0.00');
    expect(await business.balance('2000')).toBe('0.00');
    // Only the bill that takes the line's running value from 0.00 to 0.01 has a journal.
    const journals = await db.finJournal.findMany({
      where: { orgId, referenceType: 'PURCHASE_BILL' },
      select: { referenceId: true, totalDebits: true },
    });
    expect(journals.map((journal) => [journal.referenceId, journal.totalDebits.toFixed(2)])).toEqual([[bills[1].id, '0.01']]);
  });

  it('settles a bill that totals zero, so that its vendor can be retired', async () => {
    const business = await createBusiness('Free Bill');
    const { caller, orgId, vendor } = business;
    const product = await caller.inventory.products.create({ sku: 'SAMPLE', name: 'Free sample' });
    const order = await business.approvedPurchaseOrder({ productId: product.id, quantity: 2, unitCost: 0 });
    await business.receive(order, 2);

    const bill = await business.bill(order, 2);

    expect(bill.total.isZero()).toBe(true);
    expect(bill.apEntries.map((entry) => [entry.amount.toNumber(), entry.balance.toNumber()])).toEqual([[0, 0]]);
    expect(await db.finJournal.count({ where: { orgId, referenceId: bill.id } })).toBe(0);
    // Nothing is owed and no payment can be applied, so the bill is paid from the start.
    expect(bill).toMatchObject({ status: 'PAID', paidAt: expect.any(Date) });
    await db.purBill.update({
      where: { id: bill.id },
      data: { issueDate: new Date('2026-01-01T00:00:00.000Z'), dueDate: new Date('2026-01-31T00:00:00.000Z') },
    });
    expect((await caller.purchasing.bills.getById({ id: bill.id })).status).toBe('PAID');
    await caller.purchasing.vendors.update({ id: vendor.id, isActive: false });
    await caller.purchasing.vendors.update({ id: vendor.id, isActive: true });

    // It can still be cancelled, which leaves its goods to be billed again.
    expect((await caller.purchasing.bills.updateStatus({ id: bill.id, status: 'CANCELLED' })).status).toBe('CANCELLED');
    expect((await db.purOrderLine.findUniqueOrThrow({ where: { id: order.lines[0].id } })).quantityBilled.toNumber()).toBe(0);
  });

  it('never mixes two concurrent edits of a draft order or quote', async () => {
    const business = await createBusiness('Draft Race');
    const { caller, customer, product } = business;
    const line = (quantity: number) => ({ productId: product.id, quantity, unitPrice: 100 });
    const documents = [
      {
        model: 'salesOrder',
        create: () => business.draftOrder({ unitPrice: 100, taxRate: 10 }),
        editLines: (id: string) => caller.sales.orders.updateLines({ id, lines: [line(2)] }),
        editRate: (id: string) => caller.sales.orders.update({ id, taxRate: 20 }),
        read: (id: string) => caller.sales.orders.getById({ id }),
      },
      {
        model: 'salesQuote',
        create: () => caller.sales.quotes.create({ customerId: customer.id, taxRate: 10, lines: [line(1)] }),
        editLines: (id: string) => caller.sales.quotes.updateLines({ id, lines: [line(2)] }),
        editRate: (id: string) => caller.sales.quotes.update({ id, taxRate: 20 }),
        read: (id: string) => caller.sales.quotes.getById({ id }),
      },
    ] as const;

    for (const { model, create, editLines, editRate, read } of documents) {
      // Each edit computes the total from the draft it read: 100.00 at 10%. One doubles the
      // quantity, the other raises the tax rate to 20% in the meantime, and the other way round.
      for (const [edit, meanwhile, saved] of [
        [editLines, editRate, ['100.00', '20', '120.00']],
        [editRate, editLines, ['200.00', '10', '220.00']],
      ] as const) {
        const { id } = await create();
        const totals = async () => {
          const document = await read(id);
          const lines = document.lines.reduce((sum, row) => sum + row.total.toNumber(), 0);
          expect(lines.toFixed(2), 'the subtotal of the lines').toBe(document.subtotal.toFixed(2));
          return [document.subtotal.toFixed(2), document.taxRate.toString(), document.total.toFixed(2)];
        };
        const spy = interleaveAfterFirstRead(model, () => meanwhile(id));
        try {
          await expect(edit(id)).rejects.toMatchObject(RETRYABLE);
        } finally {
          spy.mockRestore();
        }
        expect(await totals()).toEqual(saved);

        // Trying again applies it to what the other user saved.
        await edit(id);
        expect(await totals()).toEqual(['200.00', '20', '240.00']);
      }
    }
  });

  it('never overwrites the answer to a quote that someone else recorded meanwhile', async () => {
    const business = await createBusiness('Quote Answer');
    const { caller, customer, product } = business;
    const { id } = await caller.sales.quotes.create({
      customerId: customer.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });
    await caller.sales.quotes.updateStatus({ id, status: 'SENT' });

    const spy = interleaveAfterFirstRead('salesQuote', () => caller.sales.quotes.updateStatus({ id, status: 'ACCEPTED' }));
    try {
      await expect(caller.sales.quotes.updateStatus({ id, status: 'REJECTED' })).rejects.toMatchObject(RETRYABLE);
    } finally {
      spy.mockRestore();
    }

    expect((await caller.sales.quotes.getById({ id })).status).toBe('ACCEPTED');
    await expect(caller.sales.quotes.updateStatus({ id, status: 'REJECTED' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Cannot change quote from ACCEPTED to REJECTED',
    });
  });

  it('never saves a quote for a customer deactivated meanwhile, even when only the commit can tell', async () => {
    const business = await createBusiness('Quote Commit');
    const { caller, customer, orgId, product } = business;
    const createQuote = () => caller.sales.quotes.create({
      customerId: customer.id,
      taxRate: 0,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });

    // Neither request sees the other's change, so each is fine on its own: the customer is active
    // for the quote, and has no open quote for the deactivation.
    const spy = interleaveBeforeCommit(() => caller.sales.customers.update({ id: customer.id, isActive: false }));
    try {
      await expect(createQuote()).rejects.toMatchObject(RETRYABLE);
    } finally {
      spy.mockRestore();
    }

    expect(await db.salesQuote.count({ where: { orgId } })).toBe(0);
    await expect(createQuote()).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Customer not found' });
  });

  it('lets a vendor bill be entered again with its number once the wrong one is cancelled', async () => {
    const business = await createBusiness('Rebill');
    const { caller, vendor } = business;
    const order = await business.approvedPurchaseOrder({ quantity: 2 });
    await business.receive(order, 2);
    const enter = (quantity: number) => caller.purchasing.bills.create({
      vendorId: vendor.id, orderId: order.id, billNumber: 'V-77', dueDate: DUE_DATE,
      lines: [{ orderLineId: order.lines[0].id, quantity, unitCost: 4 }],
    });

    const wrong = await enter(1);
    await expect(enter(1)).rejects.toMatchObject({ code: 'CONFLICT', message: 'This vendor already has a bill numbered V-77' });
    await caller.purchasing.bills.updateStatus({ id: wrong.id, status: 'CANCELLED' });
    const right = await enter(2);

    const found = await caller.purchasing.bills.getByNumber({ vendorId: vendor.id, billNumber: 'V-77' });
    expect(found.id).toBe(right.id);
    // The database holds the rule as well, for two people entering the same bill at once.
    await expect(db.purBill.update({ where: { id: wrong.id }, data: { status: 'RECEIVED' } })).rejects.toMatchObject({ code: 'P2002' });
  });
});
