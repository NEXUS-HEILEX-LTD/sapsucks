import { afterAll, describe, expect, it, vi } from 'vitest';
import { postJournal } from '@/modules/finance/posting';
import { addDays, businessDate, isoDay } from '@/shared/business-date';
import { db } from '@/shared/db/client';
import {
  databaseAvailable,
  interleaveAfterFirstRead,
  registerOrganization,
  removeCreatedOrganizations,
} from './support';

afterAll(removeCreatedOrganizations);

const RETRY = 'The data changed while this was being saved; nothing was saved. Please try again.';
const farAway = new Date('2099-01-01T00:00:00.000Z');

/** An organization (in UTC) with the records its documents need, and shortcuts to create them. */
async function openForBusiness(label: string) {
  const { runId, orgId, registration, caller } = await registerOrganization(label);
  const today = businessDate(new Date(), 'UTC');
  const warehouse = await caller.inventory.warehouses.create({ code: `W-${runId.slice(0, 8)}`, name: 'Main' });
  const customer = await caller.sales.customers.create({ name: 'Example Customer' });
  const vendor = await caller.purchasing.vendors.create({ code: `V-${runId.slice(0, 8)}`, name: 'Example Vendor' });
  const accounts = new Map(
    (await db.finAccount.findMany({ where: { orgId } })).map((account) => [account.code, account.id])
  );
  let count = 0;
  const unique = () => `${(count += 1)}-${runId}`;

  const product = async (stock = 0) => {
    const created = await caller.inventory.products.create({ sku: unique(), name: 'Widget', cost: 5 });
    if (stock > 0) {
      await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: created.id, quantity: stock, type: 'IN' });
    }
    return created;
  };
  const confirmedOrder = async () => {
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: (await product(1)).id, quantity: 1, unitPrice: 20 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    return order;
  };
  const shippedOrder = async () => {
    const order = await confirmedOrder();
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    return order;
  };
  const draftInvoice = async () =>
    caller.sales.invoices.createFromOrder({ orderId: (await shippedOrder()).id, dueDate: farAway });
  const sentInvoice = async () => {
    const invoice = await draftInvoice();
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    return invoice;
  };
  const approvedPurchase = async () => {
    const order = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: (await product()).id, quantity: 2, unitCost: 3 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'APPROVED' });
    return order;
  };
  type Purchase = Awaited<ReturnType<typeof approvedPurchase>>;
  const receive = (order: Purchase, receivedAt?: Date) => caller.purchasing.receipts.create({
    orderId: order.id,
    receivedAt,
    lines: [{ orderLineId: order.lines[0].id, quantity: 2 }],
  });
  const bill = (order: Purchase, issueDate?: Date) => caller.purchasing.bills.create({
    vendorId: vendor.id,
    orderId: order.id,
    billNumber: unique(),
    issueDate,
    dueDate: farAway,
    lines: [{ orderLineId: order.lines[0].id, quantity: 2, unitCost: 3 }],
  });
  const customerPayment = (date: Date) => caller.finance.payments.createCustomer({
    customerId: customer.id, amount: 50, method: 'ACH', date,
  });
  const draftJournal = (date: Date) => caller.finance.journalEntries.create({
    date,
    description: 'Owner contribution',
    lines: [
      { accountId: accounts.get('1000')!, debit: 100, credit: 0 },
      { accountId: accounts.get('3000')!, debit: 0, credit: 100 },
    ],
  });
  const postedJournal = async (date: Date) => {
    const journal = await draftJournal(date);
    return caller.finance.journalEntries.post({ id: journal.id });
  };
  const postings = () => db.finJournal.count({ where: { orgId, status: { not: 'DRAFT' } } });

  return {
    orgId, registration, caller, today, warehouse, customer, vendor, accounts,
    product, confirmedOrder, shippedOrder, draftInvoice, sentInvoice, approvedPurchase, receive, bill,
    customerPayment, draftJournal, postedJournal, postings,
  };
}

describe.skipIf(!databaseAvailable)('Closing the books on PostgreSQL', () => {
  it('refuses every kind of posting dated in the locked period and saves nothing', async () => {
    const org = await openForBusiness('Locked Postings');
    const { caller, today, warehouse, customer, vendor } = org;
    const toShip = await org.confirmedOrder();
    const shipped = await org.shippedOrder();
    const toIssue = await org.draftInvoice();
    const toCancel = await org.sentInvoice();
    const toPay = await org.sentInvoice();
    const creditAll = (invoice: typeof toPay) => caller.sales.creditNotes.create({
      invoiceId: invoice.id, reason: 'Broken', lines: [{ invoiceLineId: invoice.lines[0].id, quantity: 1 }],
    });
    const toCredit = await org.sentInvoice();
    const creditNote = await creditAll(await org.sentInvoice());
    const writeOff = (amount: number) => caller.sales.invoices.writeOff({
      invoiceId: toPay.id, amount, accountId: org.accounts.get('5100')!, reason: 'Never paid',
    });
    const writtenOff = await writeOff(2);
    const toReceive = await org.approvedPurchase();
    const toBill = await org.approvedPurchase();
    await org.receive(toBill);
    const toReverse = await org.approvedPurchase();
    const { receipt } = await org.receive(toReverse);
    const billed = await org.approvedPurchase();
    await org.receive(billed);
    const bill = await org.bill(billed);
    const onAccount = await org.customerPayment(today);
    const payment = await org.customerPayment(today);
    const draft = await org.draftJournal(today);
    const journal = await org.postedJournal(today);
    const stocked = await org.product(4);
    // A cost that posted stock values have not followed, so that there is something to revalue.
    await db.invProduct.update({ where: { id: stocked.id }, data: { cost: 6 } });

    const workflows: Record<string, () => Promise<unknown>> = {
      'ship an order': () => caller.sales.orders.updateStatus({ id: toShip.id, status: 'SHIPPED' }),
      'reverse a shipment': () => caller.sales.orders.reverseShipment({ id: shipped.id, reason: 'Wrong address' }),
      'issue an invoice': () => caller.sales.invoices.updateStatus({ id: toIssue.id, status: 'SENT' }),
      'cancel an invoice': () => caller.sales.invoices.updateStatus({ id: toCancel.id, status: 'CANCELLED' }),
      'record a payment on an invoice': () => caller.sales.invoices.recordPayment({ id: toPay.id, amount: 1 }),
      'credit an invoice': () => creditAll(toCredit),
      'cancel a credit note': () => caller.sales.creditNotes.cancel({ id: creditNote.id, reason: 'Wrong invoice' }),
      'write off an invoice': () => writeOff(3),
      'undo a write-off': () => caller.sales.invoices.undoWriteOff({ id: writtenOff.id, reason: 'Paid after all' }),
      'receive a customer payment': () => org.customerPayment(today),
      'pay a vendor': () => caller.finance.payments.createVendor({ vendorId: vendor.id, amount: 5, method: 'ACH', date: today }),
      'refund a payment': () => caller.finance.payments.refund({ id: onAccount.id, amount: 5, method: 'ACH' }),
      'reverse a payment': () => caller.finance.payments.reverse({ id: payment.id, reason: 'Returned' }),
      'receive goods': () => org.receive(toReceive),
      'reverse a receipt': () => caller.purchasing.receipts.reverse({ id: receipt.id, reason: 'Damaged' }),
      'record a bill': () => org.bill(toBill),
      'cancel a bill': () => caller.purchasing.bills.updateStatus({ id: bill.id, status: 'CANCELLED' }),
      'adjust stock': () => caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: stocked.id, quantity: 1, type: 'OUT' }),
      'count stock': () => caller.inventory.adjustments.create({
        warehouseId: warehouse.id, reason: 'CYCLE_COUNT', lines: [{ productId: stocked.id, newQuantity: 2 }],
      }),
      'revalue inventory': () => caller.inventory.valuation.revalue(),
      'post a saved draft': () => caller.finance.journalEntries.post({ id: draft.id }),
      'reverse a journal': () => caller.finance.journalEntries.reverse({ id: journal.id, reason: 'Duplicate' }),
    };
    await caller.finance.books.close({ through: today });
    const before = await org.postings();

    for (const [workflow, run] of Object.entries(workflows)) {
      await expect(run(), workflow).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining(`The books are locked through ${isoDay(today)}`),
      });
    }

    // Each workflow was refused as a whole: no journals, and no documents without them.
    expect(await org.postings()).toBe(before);
    expect((await caller.sales.orders.getById({ id: toShip.id })).status).toBe('CONFIRMED');
    expect(await db.finPayment.count({ where: { orgId: org.orgId, entityId: customer.id } })).toBe(2);
    expect(await db.purBill.count({ where: { orgId: org.orgId } })).toBe(1);
    expect((await db.invStock.findFirstOrThrow({ where: { productId: stocked.id } })).quantity.toFixed(0)).toBe('4');

    // With only the days before today locked, the same work goes through.
    await caller.finance.books.reopen({ through: addDays(today, -1) });
    for (const workflow of Object.keys(workflows)) await expect(workflows[workflow](), workflow).resolves.toBeDefined();
  }, 60_000);

  it('refuses documents dated in a locked month, but reverses and cancels them today', async () => {
    const org = await openForBusiness('Locked Month');
    const { caller, today } = org;
    const lastMonth = addDays(today, -40);
    const order = await org.approvedPurchase();
    const { receipt } = await org.receive(order, lastMonth);
    const billed = await org.approvedPurchase();
    await org.receive(billed, lastMonth);
    const bill = await org.bill(billed, lastMonth);
    const payment = await org.customerPayment(lastMonth);
    const journal = await org.postedJournal(lastMonth);
    const draft = await org.draftJournal(lastMonth);
    const lock = addDays(today, -10);
    await caller.finance.books.close({ through: lock });

    await expect(org.customerPayment(lock)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: `The books are locked through ${isoDay(lock)}, so nothing can be posted on ${isoDay(lock)}. ` +
        'Use a later date, or ask an administrator to reopen the period.',
    });
    await expect(org.customerPayment(addDays(lock, 1))).resolves.toBeDefined();
    await expect(org.receive(await org.approvedPurchase(), lastMonth)).rejects.toThrow('Use a later date');
    await expect(caller.finance.journalEntries.post({ id: draft.id })).rejects.toThrow('Change the date of the draft');
    await caller.finance.journalEntries.update({ id: draft.id, date: today });
    await expect(caller.finance.journalEntries.post({ id: draft.id })).resolves.toMatchObject({ status: 'POSTED' });
    // An invoice is posted on the day it was created, which cannot be edited.
    const invoice = await org.draftInvoice();
    await db.salesInvoice.update({ where: { id: invoice.id }, data: { issueDate: lastMonth } });
    await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' })).rejects.toThrow('Cancel this draft');
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'CANCELLED' });
    const replacement = await caller.sales.invoices.createFromOrder({ orderId: invoice.orderId!, dueDate: farAway });
    await caller.sales.invoices.updateStatus({ id: replacement.id, status: 'SENT' });

    await caller.purchasing.receipts.reverse({ id: receipt.id, reason: 'Damaged' });
    await caller.purchasing.bills.updateStatus({ id: bill.id, status: 'CANCELLED' });
    await caller.finance.payments.reverse({ id: payment.id, reason: 'Returned' });
    await caller.finance.journalEntries.reverse({ id: journal.id, reason: 'Duplicate' });
    const reversals = await db.finJournal.findMany({
      where: { orgId: org.orgId, reversalOfId: { not: null } },
      include: { reversalOf: true },
    });
    expect(reversals.map((reversal) => [isoDay(reversal.reversalOf!.date), isoDay(reversal.date)]))
      .toEqual(Array(4).fill([isoDay(lastMonth), isoDay(today)]));
  }, 60_000);

  it('records who moved the lock and between which days, for its own organization only', async () => {
    const org = await openForBusiness('Lock History');
    const other = await registerOrganization('Lock Bystander');
    const { caller, today, registration } = org;
    const [first, second] = [addDays(today, -20), addDays(today, -5)];
    await org.draftJournal(first);
    const inside = await org.draftJournal(addDays(first, 1));
    await org.draftJournal(addDays(second, 1));

    await caller.finance.books.close({ through: first });
    // Only the draft between the current lock and the new one is in the period being closed.
    const drafts = await caller.finance.books.draftsInPeriod({ through: second });
    expect(drafts.journals).toMatchObject({ total: 1, data: [{ id: inside.id }] });
    expect(drafts.invoices.total).toBe(0);
    await caller.finance.books.close({ through: second });
    await expect(caller.finance.books.close({ through: first })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(caller.finance.books.close({ through: addDays(today, 1) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await caller.finance.books.reopen({ through: first });
    await caller.finance.books.reopen({ through: null });

    expect(await caller.finance.books.status()).toEqual({ lockedThrough: null });
    const history = await caller.finance.books.history({ pageSize: 3 });
    expect(history).toMatchObject({ total: 4, totalPages: 2 });
    expect(history.data.map((change) => [change.from, change.to, change.changedBy])).toEqual([
      [isoDay(first), null, registration.user.name],
      [isoDay(second), isoDay(first), registration.user.name],
      [isoDay(first), isoDay(second), registration.user.name],
    ]);
    expect(await other.caller.finance.books.status()).toEqual({ lockedThrough: null });
    expect((await other.caller.finance.books.history({})).total).toBe(0);
  });

  it('never posts into the locked period from a transaction that began before it was locked', async () => {
    const org = await openForBusiness('Lock Race');
    const { caller, today } = org;
    const issue = (id: string) => caller.sales.invoices.updateStatus({ id, status: 'SENT' });
    const changes = [
      () => caller.finance.books.close({ through: today }),
      // The organization row may have changed for other reasons first.
      async () => {
        await caller.admin.organization.update({ name: 'Renamed Lock Race Tenant' });
        await caller.finance.books.close({ through: today });
      },
    ];

    for (const lock of changes) {
      const invoice = await org.draftInvoice();
      const before = await org.postings();
      // Issuing is serializable: it has read the invoice, and cannot see the lock set after that.
      const spy = interleaveAfterFirstRead('salesInvoice', lock);
      try {
        await expect(issue(invoice.id)).rejects.toMatchObject({ code: 'CONFLICT', message: RETRY });
      } finally {
        spy.mockRestore();
      }
      expect(await org.postings()).toBe(before);
      // Trying again says why.
      await expect(issue(invoice.id)).rejects.toThrow(`The books are locked through ${isoDay(today)}`);
      await caller.finance.books.reopen({ through: null });
      await issue(invoice.id);
    }

    // Posting a saved draft is not serializable: it sees the new lock at once.
    const draft = await org.draftJournal(today);
    const spy = interleaveAfterFirstRead('finJournal', () => caller.finance.books.close({ through: today }));
    try {
      await expect(caller.finance.journalEntries.post({ id: draft.id })).rejects.toThrow('The books are locked through');
    } finally {
      spy.mockRestore();
    }
    expect((await db.finJournal.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe('DRAFT');
  }, 30_000);

  it('never posts a draft that was given a locked date after it was checked', async () => {
    const org = await openForBusiness('Draft Race');
    const { caller, today } = org;
    await caller.finance.books.close({ through: addDays(today, -1) });
    const draft = await org.draftJournal(today);

    const spy = interleaveAfterFirstRead('finJournal', () =>
      caller.finance.journalEntries.update({ id: draft.id, date: addDays(today, -1) }));
    try {
      await expect(caller.finance.journalEntries.post({ id: draft.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      spy.mockRestore();
    }
    expect((await db.finJournal.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe('DRAFT');
  });

  it('holds postings that arrive while the books are being locked until they can see the new day', async () => {
    const org = await openForBusiness('Lock Arrival');
    const { caller, today, orgId } = org;
    const draft = await org.draftJournal(today);
    const invoice = await org.draftInvoice();
    let locked = () => {};
    let commit = () => {};
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const mayCommit = new Promise<void>((resolve) => { commit = resolve; });
    // Closing the books, stopped right before it commits.
    const closing = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "organizations" WHERE "id" = ${orgId} FOR UPDATE`;
      await tx.organization.update({ where: { id: orgId }, data: { booksLockedThrough: today } });
      locked();
      await mayCommit;
    }, { timeout: 20_000 });
    await isLocked;

    const postings = Promise.allSettled([
      caller.finance.journalEntries.post({ id: draft.id }),
      caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' }),
    ]);
    await vi.waitFor(async () => {
      const [waiting] = await db.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS "count" FROM pg_stat_activity
        WHERE "wait_event_type" = 'Lock' AND "query" LIKE '%books_locked_through%FOR KEY SHARE%'`;
      expect(waiting.count).toBe(2);
    }, { timeout: 4_000, interval: 50 });
    commit();
    await closing;

    const [draftPosting, invoicePosting] = await postings;
    expect(draftPosting).toMatchObject({
      status: 'rejected',
      reason: { code: 'CONFLICT', message: expect.stringContaining(`The books are locked through ${isoDay(today)}`) },
    });
    // Serializable: it still sees the database from before the lock, so it has to start again.
    expect(invoicePosting).toMatchObject({ status: 'rejected', reason: { code: 'CONFLICT', message: RETRY } });
    expect(await db.finJournal.count({
      where: { orgId, OR: [{ id: draft.id, status: 'POSTED' }, { referenceType: 'SALES_INVOICE' }] },
    })).toBe(0);
  }, 30_000);

  it('lets postings, settings changes and lock changes run side by side', async () => {
    const org = await openForBusiness('Side By Side');
    const { caller, today, warehouse } = org;
    const stocked = await org.product(50);
    /** Tries again, as the message asks, while the only problem is that data changed meanwhile. */
    const persistently = async (work: () => Promise<unknown>, attempts = 20): Promise<unknown> => {
      try {
        return await work();
      } catch (error) {
        if (attempts > 1 && (error as Error).message === RETRY) return persistently(work, attempts - 1);
        throw error;
      }
    };

    for (let round = 0; round < 8; round += 1) {
      const invoice = await org.draftInvoice();
      const outcomes = await Promise.allSettled([
        () => caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: stocked.id, quantity: 1, type: 'OUT' }),
        () => caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' }),
        () => org.customerPayment(today),
        () => org.postedJournal(today),
        () => caller.admin.organization.update({ name: `Side By Side Tenant ${round}` }),
        () => (round % 2 === 0
          ? caller.finance.books.close({ through: addDays(today, -1) })
          : caller.finance.books.reopen({ through: null })),
      ].map((work) => persistently(work)));
      // All of it gets saved: nothing is refused for good, and nothing gets stuck.
      expect(outcomes.filter((outcome) => outcome.status === 'rejected'), `round ${round}`).toEqual([]);
    }
    expect((await caller.finance.books.history({})).total).toBe(8);
    expect((await caller.finance.reports.reconciliation()).mismatches).toBe(0);
  }, 60_000);

  it('locks only once the postings in progress are committed, and holds up nothing else', async () => {
    const org = await openForBusiness('Lock Queue');
    const { caller, today, accounts, orgId, registration } = org;
    const invoice = await org.draftInvoice();
    const yesterday = addDays(today, -1);
    let posted = () => {};
    let commit = () => {};
    const hasPosted = new Promise<void>((resolve) => { posted = resolve; });
    const mayCommit = new Promise<void>((resolve) => { commit = resolve; });
    const posting = db.$transaction(async (tx) => {
      const journal = await postJournal(tx, {
        orgId,
        createdBy: registration.user.id,
        date: yesterday,
        description: 'Slow posting',
        lines: [
          { accountId: accounts.get('1000')!, debit: 1 },
          { accountId: accounts.get('3000')!, credit: 1 },
        ],
      });
      posted();
      await mayCommit;
      return journal;
    }, { timeout: 20_000 });
    await hasPosted;

    // Settings can be saved meanwhile.
    await caller.admin.organization.update({ name: 'Renamed Lock Queue Tenant' });
    let closed = false;
    const closing = caller.finance.books.close({ through: yesterday }).then(() => { closed = true; });
    await vi.waitFor(async () => {
      const [waiting] = await db.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS "count" FROM pg_stat_activity
        WHERE "wait_event_type" = 'Lock' AND "query" LIKE '%books_locked_through%FOR UPDATE%'`;
      expect(waiting.count).toBe(1);
    }, { timeout: 4_000, interval: 50 });
    expect(closed).toBe(false);

    commit();
    const journal = await posting;
    await closing;
    expect((await db.finJournal.findUniqueOrThrow({ where: { id: journal.id } })).status).toBe('POSTED');
    expect(await caller.finance.books.status()).toEqual({ lockedThrough: yesterday });

    // A settings change during a serializable posting does not make that posting fail.
    const spy = interleaveAfterFirstRead('salesInvoice', () => caller.admin.organization.update({ name: 'Renamed again' }));
    try {
      await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' })).resolves.toMatchObject({ status: 'SENT' });
    } finally {
      spy.mockRestore();
    }
  }, 30_000);
});
