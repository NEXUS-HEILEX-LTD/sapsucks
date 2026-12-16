import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/shared/db/client';
import { businessDate } from '@/shared/business-date';
import { appRouter } from '@/server/trpc/root';
import { createCallerFactory, type Context } from '@/server/trpc/trpc';

const createCaller = createCallerFactory(appRouter);
const createdOrganizationIds = new Set<string>();

async function databaseIsAvailable(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;

  const probe = new PrismaClient({ log: [] });

  try {
    await probe.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await probe.$disconnect();
  }
}

const databaseAvailable = await databaseIsAvailable();

function requestContext(user: Context['user'] = null): Context {
  return {
    user,
    clientIp: '127.0.0.1',
    refreshToken: null,
    requestId: `integration-${randomUUID()}`,
    responseHeaders: new Headers(),
    userAgent: 'vitest-postgresql-integration',
  };
}

function numeric(value: unknown): number {
  return Number(String(value));
}

type TransactionRunner = (arg: unknown, options?: unknown) => Promise<unknown>;

/**
 * Runs `interleave` (another user's request, in its own transaction) right after the first
 * `findFirst` on `model` inside the next interactive transaction, before that transaction writes:
 * a deterministic version of a concurrent change landing between a read and the writes based on
 * it. Restore the returned spy when done.
 */
function interleaveAfterFirstRead(model: 'finJournal' | 'salesOrder' | 'salesQuote', interleave: () => Promise<unknown>) {
  const original = db.$transaction.bind(db) as unknown as TransactionRunner;
  const spy = vi.spyOn(db, '$transaction');
  spy.mockImplementationOnce(((callback: (tx: unknown) => Promise<unknown>, options?: unknown) =>
    original(async (tx: unknown) => {
      let pending = true;
      const client = tx as Record<string | symbol, unknown>;
      const wrapped = new Proxy(client, {
        get(target, property) {
          const value = Reflect.get(target, property);
          if (property !== model) return typeof value === 'function' ? value.bind(target) : value;
          const delegate = value as Record<string | symbol, unknown>;
          return new Proxy(delegate, {
            get(modelTarget, method) {
              const member = Reflect.get(modelTarget, method);
              if (typeof member !== 'function') return member;
              if (method !== 'findFirst' || !pending) return member.bind(modelTarget);
              return async (args: unknown) => {
                const result = await member.call(modelTarget, args);
                pending = false;
                await interleave();
                return result;
              };
            },
          });
        },
      });
      return callback(wrapped);
    }, options)) as never);
  return spy;
}

function expectBalancedJournals(
  journals: Array<{
    totalDebits: unknown;
    totalCredits: unknown;
    lines: Array<{ debit: unknown; credit: unknown }>;
  }>
): void {
  expect(journals.length).toBeGreaterThan(0);

  for (const journal of journals) {
    const lineDebits = journal.lines.reduce(
      (total, line) => total + numeric(line.debit),
      0
    );
    const lineCredits = journal.lines.reduce(
      (total, line) => total + numeric(line.credit),
      0
    );

    expect(journal.lines.length).toBeGreaterThanOrEqual(2);
    expect(lineDebits).toBeCloseTo(lineCredits, 4);
    expect(numeric(journal.totalDebits)).toBeCloseTo(lineDebits, 4);
    expect(numeric(journal.totalCredits)).toBeCloseTo(lineCredits, 4);
  }
}

// Deleting an organization can't cascade through its data in one statement: tenant tables
// reference each other with RESTRICT foreign keys (Prisma's default for required relations),
// and PostgreSQL checks those while it is still cascading. So empty each tenant-scoped table
// first, retrying a table on the next pass while rows that reference it still exist.
async function deleteOrganizations(orgIds: string[]): Promise<void> {
  const tables = db as unknown as Record<
    string,
    { deleteMany(args: { where: { orgId: { in: string[] } } }): Promise<unknown> }
  >;
  let pending = Prisma.dmmf.datamodel.models
    .filter((model) => model.fields.some((field) => field.name === 'orgId'))
    .map((model) => model.name.charAt(0).toLowerCase() + model.name.slice(1));

  while (pending.length > 0) {
    const blocked: string[] = [];
    for (const table of pending) {
      try {
        await tables[table].deleteMany({ where: { orgId: { in: orgIds } } });
      } catch (error) {
        const restricted =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
        if (!restricted) throw error;
        blocked.push(table);
      }
    }
    if (blocked.length === pending.length) {
      throw new Error(`Integration cleanup is stuck on: ${blocked.join(', ')}`);
    }
    pending = blocked;
  }

  await db.organization.deleteMany({ where: { id: { in: orgIds } } });
}

afterAll(async () => {
  try {
    if (databaseAvailable && createdOrganizationIds.size > 0) {
      await deleteOrganizations([...createdOrganizationIds]);
    }
  } finally {
    await db.$disconnect();
  }
});

describe.skipIf(!databaseAvailable)('PostgreSQL ERP integration', () => {
  it('never exposes owner recovery fields through organization settings', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-settings-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Settings Owner',
      orgName: `Settings Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const stored = await db.organization.findUniqueOrThrow({
      where: { id: registration.user.orgId },
    });
    expect(stored.ownerRecoveryCodeHash).toBeTruthy();

    const owner = createCaller(requestContext(registration.user));
    const viewerUser = await owner.admin.users.create({
      email: `viewer-settings-${runId}@integration.example`,
      name: 'Settings Viewer',
      password: 'Integration-Viewer-Password-2026!',
      role: 'VIEWER',
      permissions: [],
    });
    const viewer = createCaller(requestContext({
      id: viewerUser.id,
      email: viewerUser.email,
      name: viewerUser.name,
      orgId: registration.user.orgId,
      role: 'VIEWER',
      permissions: ['*.read'],
      mustChangePassword: false,
    }));

    const visible = await viewer.admin.organization.get();
    expect(Object.keys(visible).sort()).toEqual(
      ['createdAt', 'id', 'name', 'settings', 'slug', 'updatedAt']
    );
    expect(JSON.stringify(visible)).not.toContain(stored.ownerRecoveryCodeHash!);
    await expect(
      viewer.admin.organization.update({ name: 'Viewer rename attempt' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const updated = await owner.admin.organization.update({ name: 'Renamed Settings Tenant' });
    expect(Object.keys(updated).filter((key) => /recovery/i.test(key))).toEqual([]);
  });

  it('audits master data and purchase orders and guards deleting stocked records', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-audit-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Audit Owner',
      orgName: `Audit Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));

    const warehouse = await caller.inventory.warehouses.create({
      code: `A-${runId.slice(0, 8)}`,
      name: 'Audit Warehouse',
    });
    const spareWarehouse = await caller.inventory.warehouses.create({
      code: `B-${runId.slice(0, 8)}`,
      name: 'Spare Warehouse',
    });
    const product = await caller.inventory.products.create({ sku: `AUD-${runId}`, name: 'Audited' });
    await expect(caller.inventory.products.create({ sku: `AUD-${runId}`, name: 'Duplicate' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'A record with this SKU already exists',
    });
    await expect(caller.inventory.warehouses.create({ code: warehouse.code, name: 'Duplicate' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'A record with this code already exists',
    });
    const spareProduct = await caller.inventory.products.create({ sku: `SPARE-${runId}`, name: 'Spare' });
    const vendor = await caller.purchasing.vendors.create({ code: `VA-${runId.slice(0, 10)}`, name: 'Audit Vendor' });
    await caller.purchasing.vendors.update({ id: vendor.id, paymentTerms: 'Net 15' });
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 2, unitCost: 3 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });

    const events = await db.auditLog.findMany({
      where: { orgId, entityType: { in: ['InvWarehouse', 'InvProduct', 'PurVendor', 'PurOrder'] } },
      orderBy: { timestamp: 'asc' },
    });
    const summary = events.map((event) => `${event.entityType}:${event.action}`);
    expect(summary).toEqual(expect.arrayContaining([
      'InvWarehouse:CREATE',
      'InvProduct:CREATE',
      'PurVendor:CREATE',
      'PurVendor:UPDATE',
      'PurOrder:CREATE',
      'PurOrder:SUBMIT',
      'PurOrder:APPROVE',
    ]));
    expect(events.every((event) => event.userId === registration.user.id)).toBe(true);

    // An approved purchase order keeps both the warehouse and the product in use.
    await expect(caller.inventory.warehouses.delete({ id: warehouse.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining(purchaseOrder.orderNumber),
    });
    await expect(caller.inventory.products.delete({ id: product.id })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    // Stock on hand also blocks deletion and deactivation.
    await caller.purchasing.purchaseOrders.cancel({ id: purchaseOrder.id });
    await caller.inventory.stock.adjust({
      warehouseId: warehouse.id,
      productId: product.id,
      quantity: 1,
      type: 'IN',
      reason: 'Opening stock',
    });
    await expect(caller.inventory.products.delete({ id: product.id })).rejects.toThrow('stock on hand');
    await expect(
      caller.inventory.warehouses.update({ id: warehouse.id, isActive: false })
    ).rejects.toThrow('cannot be deactivated while it has stock on hand');

    // Unused records can still be deleted, and the deletion is audited.
    await caller.inventory.warehouses.delete({ id: spareWarehouse.id });
    await caller.inventory.products.delete({ id: spareProduct.id });
    const deletions = await db.auditLog.findMany({
      where: { orgId, action: 'DELETE', entityId: { in: [spareWarehouse.id, spareProduct.id] } },
    });
    expect(deletions).toHaveLength(2);
    expect(await db.invProduct.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({
      deletedAt: null,
      isActive: true,
    });
  });

  it('searches, pages and resolves ids in every picker list on PostgreSQL', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-pickers-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Picker Owner',
      orgName: `Picker Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));

    const warehouses = [];
    for (let index = 0; index < 3; index += 1) {
      warehouses.push(await caller.inventory.warehouses.create({
        code: `PK${index}-${runId.slice(0, 6)}`,
        name: `Picker Depot ${index}`,
      }));
    }
    const vendor = await caller.purchasing.vendors.create({ code: `PV-${runId.slice(0, 8)}`, name: 'Zephyr Supplies' });
    const product = await caller.inventory.products.create({ sku: `PK-${runId}`, name: 'Picker Part' });
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouses[0].id,
      lines: [{ productId: product.id, quantity: 1, unitCost: 1 }],
    });

    const secondPage = await caller.inventory.warehouses.list({ search: 'picker depot', page: 2, pageSize: 2 });
    expect(secondPage).toMatchObject({ total: 3, page: 2, totalPages: 2 });
    expect(secondPage.data).toHaveLength(1);
    const byId = await caller.inventory.warehouses.list({ ids: [warehouses[2].id] });
    expect(byId.data.map((row) => row.id)).toEqual([warehouses[2].id]);

    const byVendorName = await caller.purchasing.purchaseOrders.list({
      search: 'zephyr',
      statuses: ['DRAFT', 'PENDING'],
    });
    expect(byVendorName.data.map((row) => row.id)).toEqual([purchaseOrder.id]);
    expect((await caller.purchasing.purchaseOrders.list({ statuses: ['APPROVED'] })).total).toBe(0);

    const cashAccounts = await caller.finance.accounts.list({ codePrefix: '10', isActive: true });
    expect(cashAccounts.data.map((row) => row.code)).toEqual(['1000']);
    expect((await caller.finance.accounts.list({ search: 'receivable' })).data.map((row) => row.code))
      .toEqual(['1100']);

    await caller.sales.pricing.priceLists.create({ name: 'Wholesale', isDefault: true });
    expect((await caller.sales.pricing.priceLists.list({ search: 'whole' })).total).toBe(1);
    expect((await caller.purchasing.bills.list({ search: 'zephyr', statuses: ['RECEIVED'] })).total).toBe(0);
    expect((await caller.sales.invoices.list({ statuses: ['SENT'], ids: ['missing'] })).total).toBe(0);
    expect((await caller.sales.orders.list({ statuses: ['SHIPPED', 'DELIVERED'] })).total).toBe(0);
    expect((await caller.inventory.products.list({ ids: [product.id] })).data[0].id).toBe(product.id);
    expect((await caller.purchasing.vendors.list({ ids: [vendor.id] })).total).toBe(1);
    expect((await caller.sales.customers.list({ ids: ['missing'] })).total).toBe(0);
  });

  it('edits and deletes only draft quotes, orders, purchase orders and journals', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-drafts-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Draft Owner',
      orgName: `Draft Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `D-${runId.slice(0, 8)}`, name: 'Draft WH' });
    const [widget, gadget] = [
      await caller.inventory.products.create({ sku: `DW-${runId}`, name: 'Draft Widget' }),
      await caller.inventory.products.create({ sku: `DG-${runId}`, name: 'Draft Gadget' }),
    ];
    const [customer, otherCustomer] = [
      await caller.sales.customers.create({ name: 'Draft Customer' }),
      await caller.sales.customers.create({ name: 'Other Customer' }),
    ];
    const vendor = await caller.purchasing.vendors.create({ code: `DV-${runId.slice(0, 8)}`, name: 'Draft Vendor' });

    const quote = await caller.sales.quotes.create({
      customerId: customer.id,
      taxRate: 10,
      lines: [{ productId: widget.id, quantity: 1, unitPrice: 10 }],
    });
    const editedQuote = await caller.sales.quotes.update({
      id: quote.id,
      customerId: otherCustomer.id,
      lines: [
        { productId: widget.id, quantity: 2, unitPrice: 10 },
        { productId: gadget.id, quantity: 1, unitPrice: 5.5, discount: 10 },
      ],
    });
    expect(editedQuote.customerId).toBe(otherCustomer.id);
    expect(editedQuote.lines).toHaveLength(2);
    expect(editedQuote.subtotal.toFixed(2)).toBe('24.95');
    expect(editedQuote.total.toFixed(2)).toBe('27.45');
    await caller.sales.quotes.updateStatus({ id: quote.id, status: 'SENT' });
    await expect(caller.sales.quotes.update({ id: quote.id, notes: 'late edit' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: widget.id, quantity: 1, unitPrice: 10 }],
    });
    const editedOrder = await caller.sales.orders.update({
      id: order.id,
      taxRate: 5,
      lines: [{ productId: gadget.id, quantity: 3, unitPrice: 4 }],
    });
    expect(editedOrder.lines.map((line) => line.productId)).toEqual([gadget.id]);
    expect(editedOrder.total.toFixed(2)).toBe('12.60');

    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: widget.id, quantity: 1, unitCost: 3 }],
    });
    const editedPurchaseOrder = await caller.purchasing.purchaseOrders.update({
      id: purchaseOrder.id,
      taxRate: 10,
      expectedDate: new Date('2026-12-01T00:00:00Z'),
      lines: [
        { productId: gadget.id, quantity: 4, unitCost: 2.5 },
        { productId: widget.id, quantity: 1, unitCost: 3 },
      ],
    });
    expect(editedPurchaseOrder.lines.map((line) => line.lineNumber).sort()).toEqual([1, 2]);
    expect(editedPurchaseOrder.total.toFixed(2)).toBe('14.30');
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await expect(caller.purchasing.purchaseOrders.update({ id: purchaseOrder.id, notes: 'x' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(caller.purchasing.purchaseOrders.delete({ id: purchaseOrder.id })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const disposable = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: widget.id, quantity: 1, unitCost: 1 }],
    });
    await caller.purchasing.purchaseOrders.delete({ id: disposable.id });
    expect(await db.purOrder.findUnique({ where: { id: disposable.id } })).toBeNull();

    const accounts = await db.finAccount.findMany({ where: { orgId, code: { in: ['1000', '3000', '5100'] } } });
    const account = (code: string) => accounts.find((row) => row.code === code)!.id;
    const journal = await caller.finance.journalEntries.create({
      date: new Date('2026-11-01T00:00:00Z'),
      description: 'Owner contribution',
      lines: [
        { accountId: account('1000'), debit: 100, credit: 0 },
        { accountId: account('3000'), debit: 0, credit: 100 },
      ],
    });
    const editedJournal = await caller.finance.journalEntries.update({
      id: journal.id,
      description: 'Owner contribution and expense',
      lines: [
        { accountId: account('1000'), debit: 150, credit: 0 },
        { accountId: account('5100'), debit: 25.5, credit: 0 },
        { accountId: account('3000'), debit: 0, credit: 175.5 },
      ],
    });
    expect(editedJournal.totalDebits.toFixed(2)).toBe('175.50');
    expect(editedJournal.lines.map((line) => line.lineNumber)).toEqual([1, 2, 3]);
    await expect(caller.finance.journalEntries.update({
      id: journal.id,
      lines: [
        { accountId: account('1000'), debit: 1, credit: 0 },
        { accountId: account('3000'), debit: 0, credit: 2 },
      ],
    })).rejects.toThrow('must balance');
    await caller.finance.journalEntries.post({ id: journal.id });
    await expect(caller.finance.journalEntries.delete({ id: journal.id })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const draft = await caller.finance.journalEntries.create({
      date: new Date('2026-11-02T00:00:00Z'),
      description: 'Scratch',
      lines: [
        { accountId: account('5100'), debit: 1, credit: 0 },
        { accountId: account('1000'), debit: 0, credit: 1 },
      ],
    });
    // A draft cannot be posted to an account that was deactivated after it was saved.
    const misc = await caller.finance.accounts.create({ code: '6100', name: 'Misc', type: 'EXPENSE' });
    const stale = await caller.finance.journalEntries.create({
      date: new Date('2026-11-03T00:00:00Z'),
      description: 'Stale',
      lines: [
        { accountId: misc.id, debit: 1, credit: 0 },
        { accountId: account('1000'), debit: 0, credit: 1 },
      ],
    });
    await caller.finance.accounts.update({ id: misc.id, isActive: false });
    await expect(caller.finance.journalEntries.post({ id: stale.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('6100 Misc is inactive'),
    });
    await caller.finance.journalEntries.delete({ id: stale.id });
    await caller.finance.journalEntries.delete({ id: draft.id });
    expect(await db.finJournal.findUnique({ where: { id: draft.id } })).toBeNull();
    expect(await db.finJournalLine.count({ where: { journalId: draft.id } })).toBe(0);

    const deletions = await db.auditLog.findMany({ where: { orgId, action: 'DELETE' } });
    expect(deletions.map((event) => event.entityType).sort()).toEqual(['FinJournal', 'FinJournal', 'PurOrder']);
  });

  it('prices quote and order lines from the customer list, then the default list', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-pricing-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Pricing Owner',
      orgName: `Pricing Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `PR-${runId.slice(0, 8)}`, name: 'Pricing WH' });
    const widget = await caller.inventory.products.create({ sku: `PW-${runId}`, name: 'Priced Widget' });
    const gadget = await caller.inventory.products.create({ sku: `PG-${runId}`, name: 'Priced Gadget' });
    const unpriced = await caller.inventory.products.create({ sku: `PU-${runId}`, name: 'Unpriced' });
    const retail = await caller.sales.pricing.priceLists.create({ name: 'Retail', isDefault: true });
    const wholesale = await caller.sales.pricing.priceLists.create({ name: 'Wholesale' });
    for (const [priceListId, productId, unitPrice, minQuantity] of [
      [retail.id, widget.id, 10, 1],
      [retail.id, widget.id, 9, 10],
      [retail.id, gadget.id, 5, 1],
      [wholesale.id, widget.id, 8, 1],
    ] as const) {
      await caller.sales.pricing.prices.set({ priceListId, productId, unitPrice, minQuantity });
    }
    const trade = await caller.sales.customers.create({ name: 'Trade Customer', priceListId: wholesale.id });
    const walkIn = await caller.sales.customers.create({ name: 'Walk-in Customer' });
    expect(trade.priceListId).toBe(wholesale.id);

    expect(await caller.sales.pricing.prices.resolve({ customerId: trade.id, productId: widget.id, quantity: 1 }))
      .toMatchObject({ source: 'CUSTOMER', priceListName: 'Wholesale' });
    expect(await caller.sales.pricing.prices.resolve({ customerId: trade.id, productId: gadget.id, quantity: 1 }))
      .toMatchObject({ source: 'DEFAULT', priceListName: 'Retail' });
    const quantityBreak = await caller.sales.pricing.prices.resolve({
      customerId: walkIn.id,
      productId: widget.id,
      quantity: 12,
    });
    expect(quantityBreak?.unitPrice.toFixed(2)).toBe('9.00');

    const quote = await caller.sales.quotes.create({
      customerId: trade.id,
      lines: [
        { productId: widget.id, quantity: 2 },
        { productId: gadget.id, quantity: 1 },
        { productId: widget.id, quantity: 1, unitPrice: 7.25 },
      ],
    });
    expect(quote.lines.map((line) => line.unitPrice.toFixed(2)).sort()).toEqual(['5.00', '7.25', '8.00']);
    expect(quote.subtotal.toFixed(2)).toBe('28.25');

    const order = await caller.sales.orders.create({
      customerId: walkIn.id,
      warehouseId: warehouse.id,
      lines: [{ productId: widget.id, quantity: 1 }],
    });
    expect(order.lines[0].unitPrice.toFixed(2)).toBe('10.00');
    await expect(caller.sales.orders.create({
      customerId: walkIn.id,
      warehouseId: warehouse.id,
      lines: [{ productId: unpriced.id, quantity: 1 }],
    })).rejects.toThrow('enter a unit price');

    // An expired customer list no longer applies; the default list does.
    await caller.sales.pricing.priceLists.update({
      id: wholesale.id,
      validTo: new Date(Date.now() - 3 * 86_400_000),
    });
    expect(await caller.sales.pricing.prices.resolve({ customerId: trade.id, productId: widget.id, quantity: 1 }))
      .toMatchObject({ source: 'DEFAULT', priceListName: 'Retail' });

    // A fraction of a unit takes the one-unit price (breaks start at one unit).
    expect(await caller.sales.pricing.prices.resolve({ customerId: walkIn.id, productId: widget.id, quantity: 0.5 }))
      .toMatchObject({ source: 'DEFAULT', priceListName: 'Retail' });
    const fractional = await caller.sales.quotes.create({
      customerId: walkIn.id,
      lines: [{ productId: widget.id, quantity: 0.5 }],
    });
    expect(fractional.lines[0].unitPrice.toFixed(2)).toBe(
      (await caller.sales.pricing.prices.resolve({ customerId: walkIn.id, productId: widget.id, quantity: 1 }))!.unitPrice.toFixed(2)
    );

    // The organisation's configured default list takes precedence over the default flag.
    const promo = await caller.sales.pricing.priceLists.create({ name: 'Promo' });
    await caller.sales.pricing.prices.set({ priceListId: promo.id, productId: widget.id, unitPrice: 7, minQuantity: 1 });
    await caller.admin.organization.update({ settings: { defaultPriceListId: promo.id } });
    expect(await caller.sales.pricing.prices.resolve({ customerId: walkIn.id, productId: widget.id, quantity: 1 }))
      .toMatchObject({ source: 'DEFAULT', priceListName: 'Promo' });
    expect(await caller.sales.pricing.priceLists.getDefault()).toMatchObject({ id: promo.id });
    // Settings saved before the default flag was kept in step: getDefault still names the list
    // that pricing applies.
    await db.salesPriceList.update({ where: { id: promo.id }, data: { isDefault: false } });
    await db.salesPriceList.update({ where: { id: retail.id }, data: { isDefault: true } });
    expect(await caller.sales.pricing.priceLists.getDefault()).toMatchObject({ id: promo.id, name: 'Promo' });

    const other = await createCaller(requestContext()).auth.register({
      email: `owner-pricing-b-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Other Owner',
      orgName: `Other Pricing Tenant ${runId}`,
    });
    createdOrganizationIds.add(other.user.orgId);
    await expect(
      createCaller(requestContext(other.user)).sales.customers.create({ name: 'Intruder', priceListId: retail.id })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('expires quotes and marks invoices and bills overdue when they are listed or read', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-status-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Status Owner',
      orgName: `Status Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const day = 86_400_000;
    const todayUtc = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const pastDate = new Date(todayUtc.getTime() - 3 * day);
    const futureDate = new Date(todayUtc.getTime() + 10 * day);

    const warehouse = await caller.inventory.warehouses.create({ code: `S-${runId.slice(0, 8)}`, name: 'Status WH' });
    const product = await caller.inventory.products.create({ sku: `ST-${runId}`, name: 'Status Widget' });
    const customer = await caller.sales.customers.create({ name: 'Status Customer' });
    const vendor = await caller.purchasing.vendors.create({ code: `SV-${runId.slice(0, 8)}`, name: 'Status Vendor' });
    const line = { productId: product.id, quantity: 1, unitPrice: 10 };

    const stale = await caller.sales.quotes.create({ customerId: customer.id, validUntil: pastDate, lines: [line] });
    const dueToday = await caller.sales.quotes.create({ customerId: customer.id, validUntil: todayUtc, lines: [line] });
    const accepted = await caller.sales.quotes.create({ customerId: customer.id, validUntil: futureDate, lines: [line] });
    await caller.sales.quotes.updateStatus({ id: accepted.id, status: 'SENT' });
    await caller.sales.quotes.updateStatus({ id: accepted.id, status: 'ACCEPTED' });
    const sent = await caller.sales.quotes.create({ customerId: customer.id, validUntil: futureDate, lines: [line] });
    await caller.sales.quotes.updateStatus({ id: sent.id, status: 'SENT' });
    await db.salesQuote.updateMany({ where: { id: { in: [accepted.id, sent.id] } }, data: { validUntil: pastDate } });

    // Accepting a quote whose validity has passed is refused: it expires first.
    await expect(caller.sales.quotes.updateStatus({ id: sent.id, status: 'ACCEPTED' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const quotes = await caller.sales.quotes.list({ page: 1, pageSize: 20 });
    const statusOf = (id: string) => quotes.data.find((quote) => quote.id === id)?.status;
    expect(statusOf(stale.id)).toBe('EXPIRED');
    expect(statusOf(sent.id)).toBe('EXPIRED');
    expect(statusOf(dueToday.id)).toBe('DRAFT');
    expect(statusOf(accepted.id)).toBe('ACCEPTED');

    // An issued invoice, one partly paid, and a received bill, all past due.
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 5, type: 'IN' });
    const invoiceIds: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const order = await caller.sales.orders.create({ customerId: customer.id, warehouseId: warehouse.id, lines: [line] });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
      const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: futureDate });
      await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
      invoiceIds.push(invoice.id);
    }
    await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 4,
      method: 'ACH',
      date: new Date(),
      applications: [{ invoiceId: invoiceIds[1], amount: 4 }],
    });
    await db.salesInvoice.updateMany({
      where: { id: { in: invoiceIds } },
      data: { issueDate: new Date(pastDate.getTime() - day), dueDate: pastDate },
    });
    await db.finArEntry.updateMany({ where: { invoiceId: { in: invoiceIds } }, data: { dueDate: pastDate } });
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitCost: 4 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 1 }],
    });
    const bill = await caller.purchasing.bills.create({
      vendorId: vendor.id,
      orderId: purchaseOrder.id,
      billNumber: `ST-${runId}`,
      issueDate: new Date(pastDate.getTime() - day),
      dueDate: pastDate,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 1, unitCost: 4 }],
    });
    expect(bill.status).toBe('RECEIVED');

    const invoices = await caller.sales.invoices.list({ page: 1, pageSize: 20 });
    expect(invoices.data.filter((invoice) => invoiceIds.includes(invoice.id)).map((invoice) => invoice.status))
      .toEqual(['OVERDUE', 'OVERDUE']);
    expect((await caller.purchasing.bills.getById({ id: bill.id })).status).toBe('OVERDUE');
    await caller.dashboard.summary({});
    await caller.sales.quotes.list({ page: 1, pageSize: 20 });

    const automatic = await db.auditLog.findMany({
      where: { orgId, action: { in: ['EXPIRE', 'MARK_OVERDUE'] } },
      orderBy: { timestamp: 'asc' },
    });
    expect(automatic.map((event) => [event.entityType, event.action, event.userId]).sort()).toEqual([
      ['PurBill', 'MARK_OVERDUE', null],
      ['SalesInvoice', 'MARK_OVERDUE', null],
      ['SalesInvoice', 'MARK_OVERDUE', null],
      ['SalesQuote', 'EXPIRE', null],
      ['SalesQuote', 'EXPIRE', null],
    ]);
    expect(automatic.find((event) => event.entityId === invoiceIds[1])?.oldValues).toEqual({ status: 'PARTIAL' });

    // Paying an overdue invoice in full still marks it paid, and nothing re-opens it.
    await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 6,
      method: 'ACH',
      date: new Date(),
      applications: [{ invoiceId: invoiceIds[1], amount: 6 }],
    });
    expect((await caller.sales.invoices.getById({ id: invoiceIds[1] })).status).toBe('PAID');
  });

  it('splits payments across documents, holds the rest on account and applies it later', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-payments-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Payments Owner',
      orgName: `Payments Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `PY-${runId.slice(0, 8)}`, name: 'Payments WH' });
    const product = await caller.inventory.products.create({ sku: `PY-${runId}`, name: 'Payable Widget' });
    const customer = await caller.sales.customers.create({ name: 'Paying Customer' });
    const vendor = await caller.purchasing.vendors.create({ code: `PYV-${runId.slice(0, 8)}`, name: 'Paid Vendor' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 10, type: 'IN' });
    const dueDate = new Date(Date.now() + 20 * 86_400_000);
    const issueInvoice = async (unitPrice: number) => {
      const order = await caller.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, quantity: 1, unitPrice }],
      });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
      const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate });
      await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
      return invoice;
    };
    const first = await issueInvoice(30);
    const second = await issueInvoice(50);
    const balanceOf = async (code: string) =>
      (await caller.finance.reports.trialBalance({})).rows.find((row) => row.code === code)!.balance.toFixed(2);

    const receipt = await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 100,
      method: 'ACH',
      date: new Date(),
      applications: [
        { invoiceId: first.id, amount: 30 },
        { invoiceId: second.id, amount: 40 },
      ],
    });
    expect(receipt.appliedAmount.toFixed(2)).toBe('70.00');
    expect(receipt.unappliedAmount.toFixed(2)).toBe('30.00');
    expect((await caller.sales.invoices.getById({ id: first.id })).status).toBe('PAID');
    expect((await caller.sales.invoices.getById({ id: second.id })).status).toBe('PARTIAL');
    // Receivables (1100) hold 80 invoiced less 100 received: a 20 credit, which is the
    // 10 still open on the second invoice less the 30 held on account.
    expect(await balanceOf('1100')).toBe('-20.00');

    const applied = await caller.finance.payments.applyToDocuments({
      id: receipt.id,
      applications: [{ invoiceId: second.id, amount: 10 }],
    });
    expect(applied.unappliedAmount.toFixed(2)).toBe('20.00');
    expect((await caller.sales.invoices.getById({ id: second.id })).status).toBe('PAID');
    expect(await balanceOf('1100')).toBe('-20.00');
    await expect(caller.finance.payments.applyToDocuments({
      id: receipt.id,
      applications: [{ invoiceId: second.id, amount: 0.01 }],
    })).rejects.toThrow('Application exceeds balance');

    // A vendor prepayment held fully on account, later applied to a bill.
    const prepayment = await caller.finance.payments.createVendor({
      vendorId: vendor.id,
      amount: 25,
      method: 'WIRE',
      date: new Date(),
    });
    expect(prepayment.unappliedAmount.toFixed(2)).toBe('25.00');
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 2, unitCost: 5 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 2 }],
    });
    const bill = await caller.purchasing.bills.create({
      vendorId: vendor.id,
      orderId: purchaseOrder.id,
      billNumber: `PY-${runId}`,
      dueDate,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 2, unitCost: 5 }],
    });
    await expect(caller.finance.payments.applyToDocuments({
      id: prepayment.id,
      applications: [{ invoiceId: first.id, amount: 1 }],
    })).rejects.toThrow('can only be applied to bills');
    const appliedPrepayment = await caller.finance.payments.applyToDocuments({
      id: prepayment.id,
      applications: [{ billId: bill.id, amount: 10 }],
    });
    expect(appliedPrepayment.unappliedAmount.toFixed(2)).toBe('15.00');
    expect((await caller.purchasing.bills.getById({ id: bill.id })).status).toBe('PAID');
    expect(await balanceOf('2000')).toBe('-15.00');

    // Paging, and reversing the split customer payment re-opens every invoice it paid.
    const secondPage = await caller.finance.payments.list({ page: 2, pageSize: 1 });
    expect(secondPage).toMatchObject({ total: 2, totalPages: 2 });
    expect(secondPage.data).toHaveLength(1);
    await caller.finance.payments.reverse({ id: receipt.id, reason: 'Bank return' });
    expect((await caller.sales.invoices.getById({ id: first.id })).status).toBe('SENT');
    expect((await caller.sales.invoices.getById({ id: second.id })).status).toBe('SENT');
    expect(await balanceOf('1100')).toBe('80.00');
    expect((await caller.finance.payments.getById({ id: receipt.id })).unappliedAmount.toFixed(2)).toBe('0.00');
  });

  it('reconciles control accounts, groups cash flow by activity and details tax by rate', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-finance-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Finance Owner',
      orgName: `Finance Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const dueDate = new Date(today.getTime() + 30 * 86_400_000);
    const warehouse = await caller.inventory.warehouses.create({ code: `F-${runId.slice(0, 8)}`, name: 'Finance WH' });
    const product = await caller.inventory.products.create({ sku: `F-${runId}`, name: 'Ledger Widget', cost: 10 });
    const customer = await caller.sales.customers.create({ name: 'Ledger Customer' });
    const vendor = await caller.purchasing.vendors.create({ code: `FV-${runId.slice(0, 8)}`, name: 'Ledger Vendor' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 10, type: 'IN' });

    const invoiceFor = async (quantity: number, unitPrice: number, taxRate: number) => {
      const order = await caller.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        taxRate,
        lines: [{ productId: product.id, quantity, unitPrice }],
      });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
      const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate });
      await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
      return invoice;
    };
    const invoiceA = await invoiceFor(2, 50, 10);
    const invoiceB = await invoiceFor(1, 40, 5);
    await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 100,
      method: 'ACH',
      date: new Date(),
      applications: [{ invoiceId: invoiceA.id, amount: 60 }],
    });
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      taxRate: 8,
      lines: [{ productId: product.id, quantity: 2, unitCost: 10 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 2 }],
    });
    const bill = await caller.purchasing.bills.create({
      vendorId: vendor.id,
      orderId: purchaseOrder.id,
      billNumber: `F-${runId}`,
      dueDate,
      taxRate: 8,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 2, unitCost: 10 }],
    });
    await caller.finance.payments.createVendor({
      vendorId: vendor.id,
      amount: 30,
      method: 'WIRE',
      date: new Date(),
      applications: [{ billId: bill.id, amount: 21.6 }],
    });

    // Manual journals: owner funding and a loan (financing), equipment (investing), a tax correction.
    const equipment = await caller.finance.accounts.create({ code: '1500', name: 'Equipment', type: 'ASSET' });
    const loan = await caller.finance.accounts.create({ code: '2500', name: 'Bank Loan', type: 'LIABILITY' });
    const accounts = await db.finAccount.findMany({ where: { orgId } });
    const account = (code: string) => accounts.find((row) => row.code === code)!.id;
    const manual = async (description: string, debitAccount: string, creditAccount: string, amount: number) => {
      const journal = await caller.finance.journalEntries.create({
        date: today,
        description,
        lines: [
          { accountId: debitAccount, debit: amount, credit: 0 },
          { accountId: creditAccount, debit: 0, credit: amount },
        ],
      });
      await caller.finance.journalEntries.post({ id: journal.id });
    };
    await manual('Owner funding', account('1000'), account('3000'), 1000);
    await manual('Bank loan', account('1000'), loan.id, 500);
    await manual('Buy equipment', equipment.id, account('1000'), 300);
    await manual('Tax correction', account('2100'), account('5100'), 0.4);
    await expect(caller.finance.journalEntries.create({
      date: today,
      description: 'Direct receivable write-down',
      lines: [
        { accountId: account('5100'), debit: 5, credit: 0 },
        { accountId: account('1100'), debit: 0, credit: 5 },
      ],
    })).rejects.toThrow('1100 Accounts Receivable is a control account');

    // A cancellation in the same period reverses invoice B's revenue and tax.
    await caller.sales.invoices.updateStatus({ id: invoiceB.id, status: 'CANCELLED' });

    const reconciliation = await caller.finance.reports.reconciliation();
    expect(reconciliation.rows.map((row) => [
      row.code, row.ledgerBalance.toFixed(2), row.subledgerBalance.toFixed(2), row.status,
    ])).toEqual([
      // 110 + 42 invoiced - 100 received - 42 cancelled; 50 open on A less 40 on account.
      ['1100', '10.00', '10.00', 'BALANCED'],
      // 10 units at 10, 3 shipped, 2 received at 10.
      ['1200', '90.00', '90.00', 'BALANCED'],
      // 21.60 billed - 30 paid; 8.40 prepaid on account.
      ['2000', '-8.40', '-8.40', 'BALANCED'],
    ]);
    expect(reconciliation.mismatches).toBe(0);

    const cashFlow = await caller.finance.reports.cashFlow({ fromDate: today });
    expect(cashFlow.sections.map((section) => [section.activity, section.total.toFixed(2)])).toEqual([
      ['OPERATING', '70.00'],
      ['INVESTING', '-300.00'],
      ['FINANCING', '1500.00'],
    ]);
    expect(cashFlow.netCashFlow.toFixed(2)).toBe('1270.00');
    expect(cashFlow.closingCash.minus(cashFlow.openingCash).toFixed(2)).toBe('1270.00');

    const dashboard = await caller.dashboard.summary({
      fromDate: today,
      toDate: new Date(today.getTime() + 86_400_000 - 1),
    });
    // Invoice B was cancelled; only invoice A (100 net) counts.
    expect(dashboard.netSales?.toFixed(2)).toBe('100.00');
    expect(dashboard.invoiceCount).toBe(1);
    expect(dashboard.revenueTrend?.map((row) => [row.month, row.value.toFixed(2)]))
      .toEqual([[today.toISOString().slice(0, 7), '100.00']]);
    expect(dashboard.inventoryValue?.toFixed(2)).toBe('90.00');
    const outsideRange = await caller.dashboard.summary({ toDate: new Date(today.getTime() - 1) });
    expect(outsideRange.invoiceCount).toBe(0);
    expect(outsideRange.revenueTrend).toEqual([]);

    const tax = await caller.finance.reports.taxSummary({ fromDate: today });
    expect(tax.outputTax.toFixed(2)).toBe('9.60');
    expect(tax.inputTax.toFixed(2)).toBe('1.60');
    expect(tax.rates.map((rate) => [
      rate.direction,
      rate.taxRate === null ? null : rate.taxRate.toString(),
      rate.taxableAmount.toFixed(2),
      rate.taxAmount.toFixed(2),
      rate.postings,
    ])).toEqual([
      ['OUTPUT', '5', '0.00', '0.00', 2],
      ['OUTPUT', '10', '100.00', '10.00', 1],
      ['INPUT', '8', '20.00', '1.60', 1],
      ['OUTPUT', null, '0.00', '-0.40', 0],
    ]);
  });

  it('counts low stock against product reorder levels across warehouses', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-reorder-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Reorder Owner',
      orgName: `Reorder Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const north = await caller.inventory.warehouses.create({ code: `N-${runId.slice(0, 8)}`, name: 'North' });
    const south = await caller.inventory.warehouses.create({ code: `S-${runId.slice(0, 8)}`, name: 'South' });
    const customer = await caller.sales.customers.create({ name: 'Reorder Customer' });
    const product = (sku: string, reorderLevel?: number) =>
      caller.inventory.products.create({ sku: `${sku}-${runId}`, name: sku, reorderLevel });
    const spread = await product('SPREAD', 5);
    const reserved = await product('RESERVED', 5);
    const untracked = await product('UNTRACKED');
    const neverStocked = await product('NEVER', 1);
    const plenty = await product('PLENTY', 2);
    const stockIn = (warehouseId: string, productId: string, quantity: number) =>
      caller.inventory.stock.adjust({ warehouseId, productId, quantity, type: 'IN' });

    // 3 + 3 available across two warehouses is above a level of 5.
    await stockIn(north.id, spread.id, 3);
    await stockIn(south.id, spread.id, 3);
    // 8 on hand but 4 reserved leaves 4 available, below 5.
    await stockIn(north.id, reserved.id, 8);
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: north.id,
      lines: [{ productId: reserved.id, quantity: 4, unitPrice: 1 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await stockIn(north.id, plenty.id, 10);
    expect(untracked.reorderLevel).toBeNull();

    const summary = await caller.dashboard.summary({});
    // RESERVED (4 <= 5) and NEVER (0 <= 1); SPREAD, PLENTY and UNTRACKED are not low.
    expect(summary.lowStockCount).toBe(2);

    await caller.inventory.products.update({ id: neverStocked.id, reorderLevel: null });
    await caller.inventory.products.update({ id: spread.id, reorderLevel: 6 });
    expect((await caller.dashboard.summary({})).lowStockCount).toBe(2);
    await expect(caller.inventory.products.update({ id: plenty.id, reorderLevel: -1 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('dates invoices, receipts, bills and journals on the organization calendar day', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-dates-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Dates Owner',
      orgName: `Dates Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    // UTC+14: for most of every UTC day the organization's date is already tomorrow.
    const timeZone = 'Pacific/Kiritimati';
    await caller.admin.organization.update({ settings: { timezone: timeZone } });
    expect(await caller.auth.preferences()).toMatchObject({ timezone: timeZone });
    const today = businessDate(new Date(), timeZone);

    const warehouse = await caller.inventory.warehouses.create({ code: `DT-${runId.slice(0, 8)}`, name: 'Dates WH' });
    const product = await caller.inventory.products.create({ sku: `DT-${runId}`, name: 'Dated Widget', cost: 2 });
    const customer = await caller.sales.customers.create({ name: 'Dated Customer' });
    const vendor = await caller.purchasing.vendors.create({ code: `DTV-${runId.slice(0, 8)}`, name: 'Dated Vendor' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 3, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 9 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    // A due date of the organization's today is accepted (not "in the past").
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: today });
    expect(invoice.issueDate.toISOString()).toBe(today.toISOString());
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });

    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitCost: 2 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    const { receipt } = await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 1 }],
    });
    expect(receipt.receivedAt.toISOString()).toBe(today.toISOString());
    const bill = await caller.purchasing.bills.create({
      vendorId: vendor.id,
      orderId: purchaseOrder.id,
      billNumber: `DT-${runId}`,
      dueDate: today,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 1, unitCost: 2 }],
    });
    expect(bill.issueDate.toISOString()).toBe(today.toISOString());

    // Every journal the workflows posted (stock, shipment, invoice, receipt, bill) is dated today.
    const journals = await db.finJournal.findMany({ where: { orgId }, select: { date: true, referenceType: true } });
    expect(journals.length).toBeGreaterThanOrEqual(5);
    expect(new Set(journals.map((journal) => journal.date.toISOString()))).toEqual(new Set([today.toISOString()]));

    // Due today is not overdue yet, in lists and in the automatic statuses.
    expect((await caller.finance.receivables.list({ overdue: true })).total).toBe(0);
    expect((await caller.sales.invoices.getById({ id: invoice.id })).status).toBe('SENT');
    expect((await caller.purchasing.bills.getById({ id: bill.id })).status).toBe('RECEIVED');
    expect((await caller.sales.invoices.list({ overdue: true })).total).toBe(0);
    await expect(caller.sales.invoices.updateStatus({ id: invoice.id, status: 'OVERDUE' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Invoice is not overdue',
    });

    // A payment recorded on the invoice is dated, like its journal, on the organization's day.
    await caller.sales.invoices.recordPayment({ id: invoice.id, amount: 1 });
    const payment = await db.finPayment.findFirstOrThrow({ where: { orgId } });
    expect(payment.date.toISOString()).toBe(today.toISOString());
    const paymentJournal = await db.finJournal.findFirstOrThrow({
      where: { orgId, referenceType: 'FIN_PAYMENT', referenceId: payment.id },
    });
    expect(paymentJournal.date.toISOString()).toBe(today.toISOString());

    // Reports "as of now" include all of the organization's day: today's invoice (less the
    // payment) is open and current, and today's journals are on the balance sheet.
    const aging = await caller.finance.receivables.aging({});
    expect(aging.asOf.toISOString()).toBe(new Date(today.getTime() + 86_400_000 - 1).toISOString());
    expect(aging.buckets.current.toFixed(2)).toBe(invoice.total.minus(1).toFixed(2));
    expect((await caller.finance.payables.aging({})).buckets.current.toFixed(2)).toBe('2.00');
    const balanceSheet = await caller.finance.reports.balanceSheet({});
    const cash = balanceSheet.assets.find((row) => row.code === '1000');
    expect(cash?.balance.toFixed(2)).toBe('1.00');
  });

  it('splits balance-sheet earnings at the configured fiscal-year start', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-fiscal-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Fiscal Owner',
      orgName: `Fiscal Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    // The fiscal year starts this month, so 40 days ago is in the previous fiscal year.
    await caller.admin.organization.update({ settings: { fiscalYearStartMonth: today.getUTCMonth() + 1 } });
    expect((await caller.auth.preferences()).fiscalYearStartMonth).toBe(today.getUTCMonth() + 1);
    const accounts = await db.finAccount.findMany({ where: { orgId } });
    const account = (code: string) => accounts.find((row) => row.code === code)!.id;
    const sale = async (date: Date, amount: number) => {
      const journal = await caller.finance.journalEntries.create({
        date,
        description: 'Cash sale',
        lines: [
          { accountId: account('1000'), debit: amount, credit: 0 },
          { accountId: account('4000'), debit: 0, credit: amount },
        ],
      });
      await caller.finance.journalEntries.post({ id: journal.id });
    };
    await sale(new Date(today.getTime() - 40 * 86_400_000), 100);
    await sale(today, 50);

    const ledger = await caller.finance.reports.generalLedger({ accountId: account('1000'), fromDate: today });
    // 100 from the earlier sale is the opening balance of today's cash ledger.
    expect(ledger?.openingBalance.toFixed(2)).toBe('100.00');
    expect(ledger?.rows.at(-1)?.runningBalance.toFixed(2)).toBe('150.00');

    const balanceSheet = await caller.finance.reports.balanceSheet({
      asOf: new Date(today.getTime() + 86_400_000 - 1),
    });
    expect(balanceSheet.fiscalYearStart.toISOString().slice(0, 7)).toBe(today.toISOString().slice(0, 7));
    expect(balanceSheet.retainedEarnings.toFixed(2)).toBe('100.00');
    expect(balanceSheet.currentYearEarnings.toFixed(2)).toBe('50.00');
    expect(balanceSheet.totalAssets.equals(balanceSheet.totalLiabilities.plus(balanceSheet.totalEquity))).toBe(true);
  });

  it('applies the default tax rate, warehouse and price list settings', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-defaults-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Defaults Owner',
      orgName: `Defaults Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const flagged = await caller.inventory.warehouses.create({ code: `DF-${runId.slice(0, 8)}`, name: 'Flagged', isDefault: true });
    const configured = await caller.inventory.warehouses.create({ code: `DC-${runId.slice(0, 8)}`, name: 'Configured' });
    expect((await caller.auth.preferences()).defaultWarehouseId).toBe(flagged.id);
    const product = await caller.inventory.products.create({ sku: `DF-${runId}`, name: 'Defaulted' });
    const customer = await caller.sales.customers.create({ name: 'Defaults Customer' });
    const vendor = await caller.purchasing.vendors.create({ code: `DFV-${runId.slice(0, 8)}`, name: 'Defaults Vendor' });
    const list = await caller.sales.pricing.priceLists.create({ name: 'Configured list' });
    await caller.sales.pricing.prices.set({ priceListId: list.id, productId: product.id, unitPrice: 12, minQuantity: 1 });

    await caller.admin.organization.update({
      settings: { taxRate: 8, defaultWarehouseId: configured.id, defaultPriceListId: list.id },
    });
    expect(await caller.auth.preferences()).toMatchObject({
      taxRate: 8,
      defaultWarehouseId: configured.id,
      defaultPriceListId: list.id,
    });
    // The flags follow the settings.
    expect((await caller.inventory.warehouses.getById({ id: flagged.id }))?.isDefault).toBe(false);
    expect((await caller.inventory.warehouses.getDefault())?.id).toBe(configured.id);
    expect((await caller.sales.pricing.priceLists.getById({ id: list.id })).isDefault).toBe(true);

    const order = await caller.sales.orders.create({
      customerId: customer.id,
      lines: [{ productId: product.id, quantity: 2 }],
    });
    expect(order.warehouseId).toBe(configured.id);
    expect(order.taxRate.toString()).toBe('8');
    expect(order.total.toFixed(2)).toBe('25.92');
    const quote = await caller.sales.quotes.create({
      customerId: customer.id,
      lines: [{ productId: product.id, quantity: 1 }],
    });
    expect(quote.taxRate.toString()).toBe('8');
    const explicit = await caller.sales.quotes.create({
      customerId: customer.id,
      taxRate: 0,
      lines: [{ productId: product.id, quantity: 1 }],
    });
    expect(explicit.taxRate.toString()).toBe('0');

    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      taxRate: 5,
      lines: [{ productId: product.id, quantity: 1, unitCost: 4 }],
    });
    expect(purchaseOrder.warehouseId).toBe(configured.id);
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 1 }],
    });
    const bill = await caller.purchasing.bills.create({
      vendorId: vendor.id,
      orderId: purchaseOrder.id,
      billNumber: `DF-${runId}`,
      dueDate: new Date(Date.now() + 10 * 86_400_000),
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 1, unitCost: 4 }],
    });
    expect(bill.taxRate.toString()).toBe('5');

    // Making a warehouse default on the warehouses page updates the setting too.
    await caller.inventory.warehouses.update({ id: flagged.id, isDefault: true });
    expect((await caller.auth.preferences()).defaultWarehouseId).toBe(flagged.id);
    const settings = (await db.organization.findUniqueOrThrow({ where: { id: orgId } })).settings as Record<string, unknown>;
    expect(settings.defaultWarehouseId).toBe(flagged.id);
  });

  it('lets owners grant permissions and owner status, but not administrators', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-users-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Users Owner',
      orgName: `Users Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const owner = createCaller(requestContext(registration.user));
    const accountant = await owner.admin.users.create({
      email: `accountant-${runId}@integration.example`,
      name: 'Accountant',
      password: 'Integration-Accountant-Password-2026!',
      role: 'ACCOUNTANT',
      permissions: [],
    });
    const admin = await owner.admin.users.create({
      email: `admin-${runId}@integration.example`,
      name: 'Admin',
      password: 'Integration-Admin-Password-2026!',
      role: 'ADMIN',
      permissions: [],
    });

    const updated = await owner.admin.users.update({
      id: accountant.id,
      permissions: ['inventory.stock.read', 'sales.reports.read'],
    });
    expect(updated.permissions).toEqual(['inventory.stock.read', 'sales.reports.read']);

    const adminCaller = createCaller(requestContext({
      id: admin.id,
      email: admin.email,
      name: admin.name,
      orgId: registration.user.orgId,
      role: 'ADMIN',
      permissions: ['users.*'],
      mustChangePassword: false,
    }));
    await expect(adminCaller.admin.users.update({ id: accountant.id, role: 'OWNER' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    const promoted = await owner.admin.users.update({ id: accountant.id, role: 'OWNER' });
    expect(promoted.role).toBe('OWNER');
    expect((await owner.admin.users.list({})).data.filter((user) => user.role === 'OWNER')).toHaveLength(2);
  });

  it('ages receivables at a past cutoff from payment dates, reversals and cancellations', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-aging-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Aging Owner',
      orgName: `Aging Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const day = 86_400_000;
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const cutoff = new Date(today.getTime() - 1); // end of yesterday
    const warehouse = await caller.inventory.warehouses.create({ code: `AG-${runId.slice(0, 8)}`, name: 'Aging WH' });
    const product = await caller.inventory.products.create({ sku: `AG-${runId}`, name: 'Aged' });
    const customer = await caller.sales.customers.create({ name: 'Aging Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 3, type: 'IN' });
    const issue = async (unitPrice: number) => {
      const order = await caller.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, quantity: 1, unitPrice }],
      });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
      const invoice = await caller.sales.invoices.createFromOrder({
        orderId: order.id,
        dueDate: new Date(today.getTime() + 30 * day),
      });
      await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
      return invoice;
    };
    const backdate = async (invoiceId: string, issuedDaysAgo: number, dueInDays: number) => {
      const dueDate = new Date(today.getTime() + dueInDays * day);
      await db.salesInvoice.update({
        where: { id: invoiceId },
        data: { issueDate: new Date(today.getTime() - issuedDaysAgo * day), dueDate },
      });
      await db.finArEntry.update({ where: { invoiceId }, data: { dueDate } });
    };
    const pay = (invoiceId: string, amount: number, date: Date) => caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount,
      method: 'ACH',
      date,
      applications: [{ invoiceId, amount }],
    });

    const aged = await issue(100);
    await backdate(aged.id, 20, -6);
    await pay(aged.id, 30, new Date(today.getTime() - 10 * day));
    await pay(aged.id, 20, new Date(today.getTime() + 5 * day)); // dated after the cutoff
    const reversedLater = await pay(aged.id, 10, new Date(today.getTime() - 2 * day));
    await caller.finance.payments.reverse({ id: reversedLater.id, reason: 'Returned after the cutoff' });
    const cancelledLater = await issue(50);
    await backdate(cancelledLater.id, 3, 10);
    await caller.sales.invoices.updateStatus({ id: cancelledLater.id, status: 'CANCELLED' });
    await issue(7); // issued today, after the cutoff

    const atCutoff = await caller.finance.receivables.aging({ asOf: cutoff });
    // 100 - 30 - 10 (the reversal happened after the cutoff) = 60, overdue 6 days; 50 still current.
    expect(atCutoff.buckets.days1To30.toFixed(2)).toBe('60.00');
    expect(atCutoff.buckets.current.toFixed(2)).toBe('50.00');
    expect(atCutoff.buckets.total.toFixed(2)).toBe('110.00');
    expect(atCutoff.customers).toHaveLength(1);

    const now = await caller.finance.receivables.aging({});
    // Now: 100 - 30 = 70 (the future-dated payment is not effective yet), the cancelled invoice is
    // gone, and today's invoice of 7 is current.
    expect(now.buckets.total.toFixed(2)).toBe('77.00');
    expect((await caller.finance.reports.arAging({ asOf: cutoff })).buckets.total.toFixed(2)).toBe('110.00');
    expect((await caller.finance.payables.aging({})).buckets.total.isZero()).toBe(true);
  });

  it('taxes an invoice created through the API at its order\'s rate', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-invoice-tax-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Invoice Tax Owner',
      orgName: `Invoice Tax Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `IT-${runId.slice(0, 8)}`, name: 'Tax WH' });
    const product = await caller.inventory.products.create({ sku: `IT-${runId}`, name: 'Taxed Widget' });
    const customer = await caller.sales.customers.create({ name: 'Taxed Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      taxRate: 10,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });

    const invoice = await caller.sales.invoices.create({
      orderId: order.id,
      customerId: customer.id,
      dueDate: new Date('2099-01-01T00:00:00.000Z'),
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });
    expect([invoice.taxRate.toFixed(2), invoice.taxAmount.toFixed(2), invoice.total.toFixed(2)]).toEqual(['10.00', '10.00', '110.00']);
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    const taxLine = await db.finJournalLine.findFirst({
      where: { journal: { orgId, referenceType: 'SALES_INVOICE', referenceId: invoice.id }, account: { code: '2100' } },
    });
    expect(taxLine?.credit.toFixed(2)).toBe('10.00');
  });

  it('counts dashboard orders by the organization\'s calendar days', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-order-days-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Order Days Owner',
      orgName: `Order Days Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    await caller.admin.organization.update({ settings: { timezone: 'America/New_York' } });
    const warehouse = await caller.inventory.warehouses.create({ code: `OD-${runId.slice(0, 8)}`, name: 'Days WH' });
    const product = await caller.inventory.products.create({ sku: `OD-${runId}`, name: 'Daily Widget' });
    const customer = await caller.sales.customers.create({ name: 'Days Customer' });
    const placeOrderAt = async (instant: string) => {
      const order = await caller.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, quantity: 1, unitPrice: 1 }],
      });
      await db.$executeRaw`UPDATE "sales_orders" SET "created_at" = CAST(${instant} AS timestamptz) AT TIME ZONE 'UTC' WHERE "id" = ${order.id}`;
    };
    // 21:00 on 20 October and 22:00 on 19 October in New York (EDT, UTC-4).
    await placeOrderAt('2026-10-21T01:00:00.000Z');
    await placeOrderAt('2026-10-20T02:00:00.000Z');
    // The dashboard sends calendar days as the reports page does.
    const ordersOn = async (day: string) => (await caller.dashboard.summary({
      fromDate: new Date(`${day}T00:00:00.000Z`),
      toDate: new Date(`${day}T23:59:59.999Z`),
    })).orderCount;

    expect(await ordersOn('2026-10-19')).toBe(1);
    expect(await ordersOn('2026-10-20')).toBe(1);
    expect(await ordersOn('2026-10-21')).toBe(0);
  });

  it('pages through records that sort alike without repeating or skipping any', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-paging-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Paging Owner',
      orgName: `Paging Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const product = await caller.inventory.products.create({ sku: `PG-${runId}`, name: 'Paged Widget' });
    const vendor = await caller.purchasing.vendors.create({ code: `PGV-${runId.slice(0, 8)}`, name: 'Paging Vendor' });
    const count = 23;
    const warehouses = [];
    for (let index = 0; index < count; index += 1) {
      warehouses.push(await caller.inventory.warehouses.create({ code: `PG${index}-${runId.slice(0, 6)}`, name: 'Same name' }));
    }
    for (let index = 0; index < count; index += 1) {
      await caller.sales.pricing.priceLists.create({ name: 'Same list' });
      await caller.purchasing.vendors.create({ code: `PGV${index}-${runId.slice(0, 6)}`, name: 'Same vendor' });
      await caller.sales.customers.create({ name: 'Same customer' });
      await caller.inventory.products.create({ sku: `PGP${index}-${runId}`, name: 'Same product' });
    }
    const order = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouses[0].id,
      lines: [{ productId: product.id, quantity: count, unitCost: 1 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'APPROVED' });
    // Receipts made today share their received date.
    for (let index = 0; index < count; index += 1) {
      await caller.purchasing.receipts.create({ orderId: order.id, lines: [{ orderLineId: order.lines[0].id, quantity: 1 }] });
    }

    const everyPage = async (list: (page: number) => Promise<{ data: Array<{ id: string }>; totalPages: number }>) => {
      const ids: string[] = [];
      for (let page = 1, totalPages = 1; page <= totalPages; page += 1) {
        const result = await list(page);
        totalPages = result.totalPages;
        ids.push(...result.data.map((row) => row.id));
      }
      return ids;
    };
    for (const ids of [
      await everyPage((page) => caller.inventory.warehouses.list({ page, pageSize: 5 })),
      await everyPage((page) => caller.sales.pricing.priceLists.list({ page, pageSize: 5 })),
      await everyPage((page) => caller.purchasing.receipts.list({ page, pageSize: 5 })),
      await everyPage((page) => caller.purchasing.vendors.list({ page, pageSize: 5, search: 'Same vendor' })),
      await everyPage((page) => caller.sales.customers.list({ page, pageSize: 5, search: 'Same customer' })),
      await everyPage((page) => caller.inventory.products.list({ page, pageSize: 5, search: 'Same product' })),
    ]) {
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(count);
    }
  });

  it('clears optional fields of drafts when they are emptied', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-clear-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Clearing Owner',
      orgName: `Clearing Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const product = await caller.inventory.products.create({ sku: `CL-${runId}`, name: 'Cleared Widget' });
    const customer = await caller.sales.customers.create({ name: 'Clearing Customer' });
    const quote = await caller.sales.quotes.create({
      customerId: customer.id,
      validUntil: new Date('2099-01-01T00:00:00.000Z'),
      notes: 'Call first',
      lines: [{ productId: product.id, quantity: 1, unitPrice: 4 }],
    });

    const cleared = await caller.sales.quotes.update({ id: quote.id, notes: null, validUntil: null });

    expect(cleared).toMatchObject({ notes: null, validUntil: null });
  });

  it('keeps a product active until its delivered goods are invoiced', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-uninvoiced-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Uninvoiced Owner',
      orgName: `Uninvoiced Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `UI-${runId.slice(0, 8)}`, name: 'Uninvoiced WH' });
    const product = await caller.inventory.products.create({ sku: `UI-${runId}`, name: 'Delivered Widget' });
    const customer = await caller.sales.customers.create({ name: 'Uninvoiced Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 20 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'DELIVERED' });

    // No stock or reservations remain, but the delivered goods are not invoiced yet.
    await expect(caller.inventory.products.update({ id: product.id, isActive: false }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(order.orderNumber) });
    await expect(caller.inventory.products.delete({ id: product.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: new Date('2099-01-01T00:00:00.000Z') });
    expect(invoice.total.toFixed(2)).toBe('20.00');
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    // Once invoiced, the product can be retired.
    await caller.inventory.products.update({ id: product.id, isActive: false });
  });

  it('keeps configured defaults when other settings are saved, even while one is inactive', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-defaults-kept-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Defaults Owner',
      orgName: `Defaults Kept Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `DK-${runId.slice(0, 8)}`, name: 'Kept WH' });
    const list = await caller.sales.pricing.priceLists.create({ name: 'Promo' });
    await caller.admin.organization.update({ settings: { defaultWarehouseId: warehouse.id, defaultPriceListId: list.id } });
    // The list is inactive for a while (as data saved earlier can be).
    await db.salesPriceList.update({ where: { id: list.id }, data: { isActive: false } });

    // The settings page resends the configured defaults along with an unrelated change.
    await caller.admin.organization.update({
      settings: { taxRate: 5, defaultWarehouseId: warehouse.id, defaultPriceListId: list.id },
    });
    expect((await caller.admin.organization.get()).settings).toMatchObject({
      taxRate: 5,
      defaultWarehouseId: warehouse.id,
      defaultPriceListId: list.id,
    });
    expect((await db.salesPriceList.findUniqueOrThrow({ where: { id: list.id } })).isDefault).toBe(true);
    await db.salesPriceList.update({ where: { id: list.id }, data: { isActive: true } });
    expect(await caller.auth.preferences()).toMatchObject({ defaultPriceListId: list.id, defaultWarehouseId: warehouse.id });

    // A changed default is still validated, and an explicit clear still clears.
    await expect(caller.admin.organization.update({ settings: { defaultPriceListId: randomUUID() } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    await caller.admin.organization.update({ settings: { defaultPriceListId: null } });
    expect((await caller.auth.preferences()).defaultPriceListId).toBeNull();
    expect((await db.salesPriceList.findUniqueOrThrow({ where: { id: list.id } })).isDefault).toBe(false);
  });

  it('never moves or clears the configured default through another record\'s checkbox', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-defaults-stale-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Stale Defaults Owner',
      orgName: `Stale Defaults Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const defaults = async () => {
      const preferences = await caller.auth.preferences();
      return [preferences.defaultWarehouseId, preferences.defaultPriceListId];
    };
    const configured = await caller.inventory.warehouses.create({ code: `SC-${runId.slice(0, 8)}`, name: 'Configured', isDefault: true });
    const stale = await caller.inventory.warehouses.create({ code: `SS-${runId.slice(0, 8)}`, name: 'Stale' });
    const list = await caller.sales.pricing.priceLists.create({ name: 'Configured list', isDefault: true });
    const otherList = await caller.sales.pricing.priceLists.create({ name: 'Other list' });
    // Flags out of step with settings, as data from before settings owned the defaults can be.
    await db.invWarehouse.update({ where: { id: stale.id }, data: { isDefault: true } });
    await db.salesPriceList.update({ where: { id: otherList.id }, data: { isDefault: true } });

    // Renaming the stale record sends its checkbox as shown (ticked): nothing moves.
    await caller.inventory.warehouses.update({ id: stale.id, name: 'Stale renamed', isDefault: true });
    await caller.sales.pricing.priceLists.update({ id: otherList.id, name: 'Other renamed', isDefault: true });
    expect(await defaults()).toEqual([configured.id, list.id]);
    // Unticking it realigns the flags with settings and keeps the configured defaults.
    await caller.inventory.warehouses.update({ id: stale.id, isDefault: false });
    await caller.sales.pricing.priceLists.update({ id: otherList.id, isDefault: false });
    expect(await defaults()).toEqual([configured.id, list.id]);
    expect((await db.invWarehouse.findMany({ where: { orgId, isDefault: true } })).map((row) => row.id)).toEqual([configured.id]);
    expect((await db.salesPriceList.findMany({ where: { orgId, isDefault: true } })).map((row) => row.id)).toEqual([list.id]);

    // Deleting a flagged record that is not configured leaves the defaults alone.
    await db.invWarehouse.update({ where: { id: stale.id }, data: { isDefault: true } });
    await caller.inventory.warehouses.delete({ id: stale.id });
    expect(await defaults()).toEqual([configured.id, list.id]);
    // The configured records cannot be deleted, whatever their flags say.
    await db.salesPriceList.update({ where: { id: list.id }, data: { isDefault: false } });
    await expect(caller.inventory.warehouses.delete({ id: configured.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(caller.sales.pricing.priceLists.delete({ id: list.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('keeps the default warehouse and price list active', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-defaults-active-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Active Defaults Owner',
      orgName: `Active Defaults Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const defaults = async () => {
      const preferences = await caller.auth.preferences();
      return [preferences.defaultWarehouseId, preferences.defaultPriceListId];
    };
    const main = await caller.inventory.warehouses.create({ code: `AM-${runId.slice(0, 8)}`, name: 'Main', isDefault: true });
    const spare = await caller.inventory.warehouses.create({ code: `AS-${runId.slice(0, 8)}`, name: 'Spare' });
    const list = await caller.sales.pricing.priceLists.create({ name: 'Standard', isDefault: true });
    const old = await caller.sales.pricing.priceLists.create({ name: 'Old' });
    await caller.inventory.warehouses.update({ id: spare.id, isActive: false });
    await caller.sales.pricing.priceLists.update({ id: old.id, isActive: false });

    // An inactive record cannot be made the default (which would leave no default in effect).
    await expect(caller.inventory.warehouses.update({ id: spare.id, isDefault: true })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Activate the warehouse before making it the default',
    });
    await expect(caller.sales.pricing.priceLists.update({ id: old.id, isDefault: true })).rejects.toMatchObject({ code: 'CONFLICT' });
    // Nor can the default be deactivated while it is the default.
    await expect(caller.inventory.warehouses.update({ id: main.id, isActive: false })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(caller.sales.pricing.priceLists.update({ id: list.id, isActive: false })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await defaults()).toEqual([main.id, list.id]);
    // Activating and making default in one change works.
    await caller.inventory.warehouses.update({ id: spare.id, isActive: true, isDefault: true });
    expect(await defaults()).toEqual([spare.id, list.id]);
  });

  it('aligns default flags with settings once, adopting flag-only defaults', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-defaults-aligned-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Aligned Owner',
      orgName: `Defaults Aligned Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const deleted = await caller.inventory.warehouses.create({ code: `AD-${runId.slice(0, 8)}`, name: 'Deleted WH' });
    const flagged = await caller.inventory.warehouses.create({ code: `AF-${runId.slice(0, 8)}`, name: 'Flagged WH' });
    const configuredList = await caller.sales.pricing.priceLists.create({ name: 'Configured' });
    const flaggedList = await caller.sales.pricing.priceLists.create({ name: 'Flagged' });
    // Data from before settings owned the defaults: settings name a deleted warehouse while
    // another is flagged; settings name one list while another carries the flag.
    await db.organization.update({
      where: { id: orgId },
      data: { settings: { currency: 'USD', defaultWarehouseId: deleted.id, defaultPriceListId: configuredList.id } },
    });
    await db.invWarehouse.update({ where: { id: deleted.id }, data: { deletedAt: new Date(), isDefault: false } });
    await db.invWarehouse.update({ where: { id: flagged.id }, data: { isDefault: true } });
    await db.salesPriceList.update({ where: { id: flaggedList.id }, data: { isDefault: true } });

    const migration = readFileSync(
      join(process.cwd(), 'prisma/migrations/20261118090000_settings_own_default_flags/migration.sql'),
      'utf8'
    );
    const statements = migration
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await db.$executeRawUnsafe(statement);

    const settings = (await db.organization.findUniqueOrThrow({ where: { id: orgId } })).settings as Record<string, unknown>;
    // The deleted warehouse gives way to the flagged one; the configured list keeps precedence.
    expect(settings).toMatchObject({ defaultWarehouseId: flagged.id, defaultPriceListId: configuredList.id });
    const flags = async () => ({
      warehouses: (await db.invWarehouse.findMany({ where: { orgId, isDefault: true } })).map((row) => row.id),
      lists: (await db.salesPriceList.findMany({ where: { orgId, isDefault: true } })).map((row) => row.id),
    });
    expect(await flags()).toEqual({ warehouses: [flagged.id], lists: [configuredList.id] });
  });

  it('reconciles inventory with the posted stock values and revalues cent drift', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-drift-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Drift Owner',
      orgName: `Drift Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `DR-${runId.slice(0, 8)}`, name: 'Drift WH' });
    const product = await caller.inventory.products.create({ sku: `DR-${runId}`, name: 'Drifting Widget' });
    const vendor = await caller.purchasing.vendors.create({ code: `DRV-${runId.slice(0, 8)}`, name: 'Drift Vendor' });
    const customer = await caller.sales.customers.create({ name: 'Drift Customer' });
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 3, unitCost: 3.3333 }],
    });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    // 3 x 3.3333 is posted as 10.00; the moving-average cost becomes 3.3333.
    await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 3 }],
    });
    // Each shipment of one unit relieves 3.33.
    for (let shipment = 0; shipment < 2; shipment += 1) {
      const order = await caller.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, quantity: 1, unitPrice: 5 }],
      });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    }

    const reconciliation = await caller.finance.reports.reconciliation();
    const inventory = reconciliation.rows.find((row) => row.code === '1200')!;
    // The ledger agrees with what receipts and shipments posted: 10.00 - 3.33 - 3.33.
    expect(inventory.ledgerBalance.toFixed(2)).toBe('3.34');
    expect(inventory.subledgerBalance.toFixed(2)).toBe('3.34');
    expect(inventory.status).toBe('BALANCED');
    // The unit left is worth 3.33 at moving-average cost: a cent of drift, reported separately.
    expect(reconciliation.stockValue.toFixed(2)).toBe('3.33');
    expect(reconciliation.inventoryValuationDifference.toFixed(2)).toBe('-0.01');

    // Manual journals still cannot touch 1200; the valuation adjustment clears the drift.
    const accounts = await db.finAccount.findMany({ where: { orgId } });
    const account = (code: string) => accounts.find((candidate) => candidate.code === code)!.id;
    await expect(caller.finance.journalEntries.create({
      date: new Date('2026-11-02T00:00:00.000Z'),
      description: 'Manual inventory correction',
      lines: [
        { accountId: account('5100'), debit: 0.01, credit: 0 },
        { accountId: account('1200'), debit: 0, credit: 0.01 },
      ],
    })).rejects.toThrow('is a control account');
    const adjustment = await caller.inventory.valuation.revalue();
    expect(adjustment.adjustment.toFixed(2)).toBe('-0.01');
    const after = await caller.finance.reports.reconciliation();
    const revalued = after.rows.find((row) => row.code === '1200')!;
    expect(revalued.ledgerBalance.toFixed(2)).toBe('3.33');
    expect(revalued.status).toBe('BALANCED');
    expect(after.inventoryValuationDifference.isZero()).toBe(true);
    expect(after.mismatches).toBe(0);
    const lines = await db.finJournalLine.findMany({ where: { journalId: adjustment.journalId }, include: { account: true } });
    expect(lines.map((line) => [line.account.code, line.debit.toFixed(2), line.credit.toFixed(2)]).sort())
      .toEqual([['1200', '0.00', '0.01'], ['5100', '0.01', '0.00']]);
    await expect(caller.inventory.valuation.revalue()).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('never replaces the lines of an order confirmed after it was read', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-order-race-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Order Race Owner',
      orgName: `Order Race Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `OR-${runId.slice(0, 8)}`, name: 'Race WH' });
    const product = await caller.inventory.products.create({ sku: `OR-${runId}`, name: 'Raced Widget' });
    const customer = await caller.sales.customers.create({ name: 'Race Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 10, type: 'IN' });
    const draftOrder = () => caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 2, unitPrice: 5 }],
    });
    const newLines = [{ productId: product.id, quantity: 7, unitPrice: 5 }];
    const edits = [
      (id: string) => caller.sales.orders.update({ id, notes: 'Edited', lines: newLines }),
      (id: string) => caller.sales.orders.updateLines({ id, lines: newLines }),
    ];

    for (const edit of edits) {
      const order = await draftOrder();
      // Another user confirms the order (reserving its lines) between this edit's read and writes.
      const spy = interleaveAfterFirstRead('salesOrder', () =>
        caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' }));
      try {
        await expect(edit(order.id)).rejects.toMatchObject({ code: 'CONFLICT' });
      } finally {
        spy.mockRestore();
      }
      const confirmed = await db.salesOrder.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
      expect(confirmed.status).toBe('CONFIRMED');
      expect(confirmed.lines.map((line) => [line.quantity.toFixed(0), line.quantityReserved.toFixed(0)])).toEqual([['2', '2']]);
    }
    const stock = await db.invStock.findFirstOrThrow({ where: { productId: product.id, warehouseId: warehouse.id } });
    // Both confirmed orders' reservations are owned by their lines.
    expect(stock.reserved.toFixed(0)).toBe('4');
  });

  it('keeps manual journals off the reference types that business workflows use', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-reserved-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Reserved Owner',
      orgName: `Reserved Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `RS-${runId.slice(0, 8)}`, name: 'Reserved WH' });
    const product = await caller.inventory.products.create({ sku: `RS-${runId}`, name: 'Reserved Widget' });
    const customer = await caller.sales.customers.create({ name: 'Reserved Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 30 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: new Date('2099-01-01T00:00:00.000Z') });
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    const invoiceJournal = await db.finJournal.findFirstOrThrow({ where: { orgId, referenceType: 'SALES_INVOICE', referenceId: invoice.id } });
    const accounts = await db.finAccount.findMany({ where: { orgId } });
    const account = (code: string) => accounts.find((candidate) => candidate.code === code)!.id;

    // A manual journal claiming the invoice journal's reversal key would block cancelling it.
    await expect(caller.finance.journalEntries.create({
      date: new Date('2026-11-02T00:00:00.000Z'),
      description: 'Squatter',
      referenceType: 'journal_reversal',
      referenceId: invoiceJournal.id,
      lines: [
        { accountId: account('1000'), debit: 1, credit: 0 },
        { accountId: account('3000'), debit: 0, credit: 1 },
      ],
    })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('reserved') });
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'CANCELLED' });
    expect(await db.finJournal.count({ where: { orgId, referenceType: 'JOURNAL_REVERSAL', referenceId: invoiceJournal.id } })).toBe(1);
  });

  it('reports a lost serializable race as a conflict to retry, not a server error', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-serializable-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Serializable Owner',
      orgName: `Serializable Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `SR-${runId.slice(0, 8)}`, name: 'Race WH' });
    const product = await caller.inventory.products.create({ sku: `SR-${runId}`, name: 'Serial Widget' });
    const customer = await caller.sales.customers.create({ name: 'Serial Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 5, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 5 }],
    });
    // Another user edits the draft between the confirmation's (serializable) read and its writes.
    const spy = interleaveAfterFirstRead('salesOrder', () => caller.sales.orders.update({ id: order.id, notes: 'Edited meanwhile' }));
    try {
      await expect(caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining('Please try again'),
      });
    } finally {
      spy.mockRestore();
    }
    // Retrying succeeds.
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
  });

  it('never replaces the lines of a quote sent after it was read', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-quote-race-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Quote Race Owner',
      orgName: `Quote Race Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const product = await caller.inventory.products.create({ sku: `QR-${runId}`, name: 'Quoted Widget' });
    const customer = await caller.sales.customers.create({ name: 'Quote Race Customer' });
    const newLines = [{ productId: product.id, quantity: 9, unitPrice: 3 }];
    const edits = [
      (id: string) => caller.sales.quotes.update({ id, notes: 'Edited', lines: newLines }),
      (id: string) => caller.sales.quotes.updateLines({ id, lines: newLines }),
    ];
    for (const edit of edits) {
      const quote = await caller.sales.quotes.create({
        customerId: customer.id,
        lines: [{ productId: product.id, quantity: 2, unitPrice: 3 }],
      });
      // The quote is sent to the customer between this edit's read and its writes.
      const spy = interleaveAfterFirstRead('salesQuote', () => caller.sales.quotes.updateStatus({ id: quote.id, status: 'SENT' }));
      try {
        await expect(edit(quote.id)).rejects.toMatchObject({ code: 'CONFLICT' });
      } finally {
        spy.mockRestore();
      }
      const sent = await db.salesQuote.findUniqueOrThrow({ where: { id: quote.id }, include: { lines: true } });
      expect(sent.status).toBe('SENT');
      expect(sent.lines.map((line) => line.quantity.toFixed(0))).toEqual(['2']);
      expect(sent.total.toFixed(2)).toBe('6.00');
    }
  });

  it('never edits or deletes a draft journal that was posted after it was read', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-journal-race-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Journal Race Owner',
      orgName: `Journal Race Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const accounts = await db.finAccount.findMany({ where: { orgId } });
    const account = (code: string) => accounts.find((candidate) => candidate.code === code)!.id;
    const createDraft = () => caller.finance.journalEntries.create({
      date: new Date('2026-11-02T00:00:00.000Z'),
      description: 'Owner contribution',
      lines: [
        { accountId: account('1000'), debit: 100, credit: 0 },
        { accountId: account('3000'), debit: 0, credit: 100 },
      ],
    });

    // Another user posts the draft between this delete's read and its write.
    const deleted = await createDraft();
    const deleteSpy = interleaveAfterFirstRead('finJournal', () => caller.finance.journalEntries.post({ id: deleted.id }));
    try {
      await expect(caller.finance.journalEntries.delete({ id: deleted.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      deleteSpy.mockRestore();
    }
    const kept = await db.finJournal.findUnique({ where: { id: deleted.id }, include: { lines: true } });
    expect(kept?.status).toBe('POSTED');
    expect(kept?.lines).toHaveLength(2);

    // The same for an edit: the posted journal keeps its lines and totals.
    const edited = await createDraft();
    const editSpy = interleaveAfterFirstRead('finJournal', () => caller.finance.journalEntries.post({ id: edited.id }));
    try {
      await expect(caller.finance.journalEntries.update({
        id: edited.id,
        description: 'Rewritten',
        lines: [
          { accountId: account('1000'), debit: 999, credit: 0 },
          { accountId: account('3000'), debit: 0, credit: 999 },
        ],
      })).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      editSpy.mockRestore();
    }
    const posted = await db.finJournal.findUnique({ where: { id: edited.id }, include: { lines: true } });
    expect(posted).toMatchObject({ status: 'POSTED', description: 'Owner contribution' });
    expect(posted?.totalDebits.toFixed(2)).toBe('100.00');
    expect(posted?.lines.map((line) => line.debit.plus(line.credit).toFixed(2))).toEqual(['100.00', '100.00']);
  });

  it('ages reversals and cancellations by the end of the organization\'s local day', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-local-aging-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Local Aging Owner',
      orgName: `Local Aging Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    await caller.admin.organization.update({ settings: { timezone: 'America/Los_Angeles' } });
    const warehouse = await caller.inventory.warehouses.create({ code: `LA-${runId.slice(0, 8)}`, name: 'LA WH' });
    const product = await caller.inventory.products.create({ sku: `LA-${runId}`, name: 'Pacific' });
    const customer = await caller.sales.customers.create({ name: 'Pacific Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 2, type: 'IN' });
    const issue = async (unitPrice: number) => {
      const order = await caller.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, quantity: 1, unitPrice }],
      });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
      await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
      const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: new Date('2099-01-01T00:00:00.000Z') });
      await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
      const dueDate = new Date('2026-10-31T00:00:00.000Z');
      await db.salesInvoice.update({ where: { id: invoice.id }, data: { issueDate: new Date('2026-10-01T00:00:00.000Z'), dueDate } });
      await db.finArEntry.update({ where: { invoiceId: invoice.id }, data: { dueDate } });
      return invoice;
    };
    const paid = await issue(100);
    const cancelled = await issue(40);
    const payment = await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 100,
      method: 'ACH',
      date: new Date('2026-10-10T00:00:00.000Z'),
      applications: [{ invoiceId: paid.id, amount: 100 }],
    });
    await caller.finance.payments.reverse({ id: payment.id, reason: 'Returned' });
    await caller.sales.invoices.updateStatus({ id: cancelled.id, status: 'CANCELLED' });
    // Both happened at 18:00 on 15 October in Los Angeles (PDT), which is 01:00 UTC on 16 October.
    const lateOnTheDay = '2026-10-16T01:00:00.000Z';
    await db.$executeRaw`UPDATE "fin_payments" SET "reversed_at" = CAST(${lateOnTheDay} AS timestamptz) AT TIME ZONE 'UTC' WHERE "id" = ${payment.id}`;
    await db.$executeRaw`UPDATE "sales_invoices" SET "updated_at" = CAST(${lateOnTheDay} AS timestamptz) AT TIME ZONE 'UTC' WHERE "id" = ${cancelled.id}`;

    // As of 15 October (as the reports page sends it) the payment was reversed and the second
    // invoice cancelled, so only the first invoice is open.
    const onTheDay = await caller.finance.receivables.aging({ asOf: new Date('2026-10-15T23:59:59.999Z') });
    expect(onTheDay.buckets.total.toFixed(2)).toBe('100.00');
    // The day before, the payment still settled the first invoice and the second was open.
    const dayBefore = await caller.finance.receivables.aging({ asOf: new Date('2026-10-14T23:59:59.999Z') });
    expect(dayBefore.buckets.total.toFixed(2)).toBe('40.00');
  });

  it('keeps past aging unchanged when an on-account payment is applied later', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-late-apply-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Late Apply Owner',
      orgName: `Late Apply Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `LP-${runId.slice(0, 8)}`, name: 'Late WH' });
    const product = await caller.inventory.products.create({ sku: `LP-${runId}`, name: 'Late Widget' });
    const customer = await caller.sales.customers.create({ name: 'Late Customer' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: new Date('2099-01-01T00:00:00.000Z') });
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    const dueDate = new Date('2026-10-31T00:00:00.000Z');
    await db.salesInvoice.update({ where: { id: invoice.id }, data: { issueDate: new Date('2026-10-01T00:00:00.000Z'), dueDate } });
    await db.finArEntry.update({ where: { invoiceId: invoice.id }, data: { dueDate } });
    // 1 November: the customer pays 100 entirely on account.
    const payment = await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 100,
      method: 'ACH',
      date: new Date('2026-11-01T00:00:00.000Z'),
      applications: [],
    });
    const asOf15November = { asOf: new Date('2026-11-15T23:59:59.999Z') };
    const before = await caller.finance.receivables.aging(asOf15November);
    expect(before.buckets.total.toFixed(2)).toBe('100.00');

    // Today the payment is applied to the invoice.
    await caller.finance.payments.applyToDocuments({ id: payment.id, applications: [{ invoiceId: invoice.id, amount: 100 }] });

    // The report for 15 November is unchanged; today the invoice is settled.
    const rerun = await caller.finance.receivables.aging(asOf15November);
    expect(rerun.buckets.total.toFixed(2)).toBe('100.00');
    expect((await caller.finance.receivables.aging({})).buckets.total.isZero()).toBe(true);
    const application = await db.finPaymentApplication.findFirstOrThrow({ where: { paymentId: payment.id } });
    expect(application.appliedOn.getTime()).toBeGreaterThan(new Date('2026-11-15T00:00:00.000Z').getTime());
  });

  it('refunds on-account balances through payments, never manual journals', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-refund-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Refund Owner',
      orgName: `Refund Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `RF-${runId.slice(0, 8)}`, name: 'Refund WH' });
    const product = await caller.inventory.products.create({ sku: `RF-${runId}`, name: 'Refund Widget' });
    const customer = await caller.sales.customers.create({ name: 'Overpaying Customer' });
    const vendor = await caller.purchasing.vendors.create({ code: `RFV-${runId.slice(0, 8)}`, name: 'Prepaid Vendor' });
    await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: product.id, quantity: 1, type: 'IN' });
    const order = await caller.sales.orders.create({
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 1, unitPrice: 100 }],
    });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'CONFIRMED' });
    await caller.sales.orders.updateStatus({ id: order.id, status: 'SHIPPED' });
    const invoice = await caller.sales.invoices.createFromOrder({ orderId: order.id, dueDate: new Date('2099-01-01T00:00:00.000Z') });
    await caller.sales.invoices.updateStatus({ id: invoice.id, status: 'SENT' });
    const accounts = await db.finAccount.findMany({ where: { orgId } });
    const account = (code: string) => accounts.find((candidate) => candidate.code === code)!.id;

    // The customer pays 150 for a 100 invoice: 50 stays on account.
    const overpayment = await caller.finance.payments.createCustomer({
      customerId: customer.id,
      amount: 150,
      method: 'ACH',
      date: new Date('2026-11-02T00:00:00.000Z'),
      applications: [{ invoiceId: invoice.id, amount: 100 }],
    });
    // A vendor is prepaid 30 with nothing to apply it to.
    const prepayment = await caller.finance.payments.createVendor({
      vendorId: vendor.id,
      amount: 30,
      method: 'ACH',
      date: new Date('2026-11-02T00:00:00.000Z'),
      applications: [],
    });
    // Manual journals still may not touch receivables or payables.
    await expect(caller.finance.journalEntries.create({
      date: new Date('2026-11-03T00:00:00.000Z'),
      description: 'Refund by hand',
      lines: [
        { accountId: account('1100'), debit: 50, credit: 0 },
        { accountId: account('1000'), debit: 0, credit: 50 },
      ],
    })).rejects.toThrow('is a control account');

    const refunded = await caller.finance.payments.refund({ id: overpayment.id, amount: 50, method: 'Check' });
    expect(refunded.unappliedAmount.isZero()).toBe(true);
    expect(refunded.refundedAmount.toFixed(2)).toBe('50.00');
    await expect(caller.finance.payments.refund({ id: overpayment.id, amount: 0.01, method: 'Check' }))
      .rejects.toThrow('exceeds the unapplied amount');
    await caller.finance.payments.refund({ id: prepayment.id, amount: 30, method: 'ACH' });
    await expect(caller.finance.payments.reverse({ id: overpayment.id, reason: 'Mistake' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });

    const refundLines = await db.finJournalLine.findMany({
      where: { journal: { orgId, referenceType: 'FIN_PAYMENT_REFUND' } },
      include: { account: true },
    });
    expect(refundLines.map((line) => [line.account.code, line.debit.toFixed(2), line.credit.toFixed(2)]).sort()).toEqual([
      ['1000', '0.00', '50.00'],
      ['1000', '30.00', '0.00'],
      ['1100', '50.00', '0.00'],
      ['2000', '0.00', '30.00'],
    ]);
    const reconciliation = await caller.finance.reports.reconciliation();
    expect(reconciliation.rows.filter((row) => row.code !== '1200').map((row) => [row.code, row.ledgerBalance.toFixed(2), row.status]))
      .toEqual([['1100', '0.00', 'BALANCED'], ['2000', '0.00', 'BALANCED']]);
  });

  it('clears goods received not invoiced exactly however receipts and bills split a line', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-grni-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'GRNI Owner',
      orgName: `GRNI Tenant ${runId}`,
    });
    const orgId = registration.user.orgId;
    createdOrganizationIds.add(orgId);
    const caller = createCaller(requestContext(registration.user));
    const warehouse = await caller.inventory.warehouses.create({ code: `GR-${runId.slice(0, 8)}`, name: 'GRNI WH' });
    const product = await caller.inventory.products.create({ sku: `GR-${runId}`, name: 'Eighth Widget' });
    const vendor = await caller.purchasing.vendors.create({ code: `GRV-${runId.slice(0, 8)}`, name: 'GRNI Vendor' });
    const balance = async (code: string) => {
      const sums = await db.finJournalLine.aggregate({
        where: { account: { orgId, code }, journal: { orgId, status: { in: ['POSTED', 'REVERSED'] } } },
        _sum: { debit: true, credit: true },
      });
      return (sums._sum.debit ?? new Prisma.Decimal(0)).minus(sums._sum.credit ?? new Prisma.Decimal(0)).toFixed(2);
    };
    const approvedOrder = async (quantity: number, unitCost: number) => {
      const order = await caller.purchasing.purchaseOrders.create({
        vendorId: vendor.id,
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, quantity, unitCost }],
      });
      await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'PENDING' });
      await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'APPROVED' });
      return order;
    };
    const receive = (order: { id: string; lines: Array<{ id: string }> }, quantity: number) =>
      caller.purchasing.receipts.create({ orderId: order.id, lines: [{ orderLineId: order.lines[0].id, quantity }] });
    let billNumber = 0;
    const bill = (order: { id: string; lines: Array<{ id: string }> }, quantity: number, unitCost: number) =>
      caller.purchasing.bills.create({
        vendorId: vendor.id,
        orderId: order.id,
        billNumber: `GR-${runId}-${(billNumber += 1)}`,
        dueDate: new Date('2099-01-01T00:00:00.000Z'),
        lines: [{ orderLineId: order.lines[0].id, quantity, unitCost }],
      });

    // Three receipts of one unit at 0.125, then one bill for all three.
    const received = await approvedOrder(3, 0.125);
    for (let unit = 0; unit < 3; unit += 1) await receive(received, 1);
    await bill(received, 3, 0.125);
    expect(await balance('2200')).toBe('0.00');

    // One receipt of three, then three bills of one: the vendor's amounts (0.13 each) stand,
    // and the cent between them and the received value goes to inventory adjustments.
    const billed = await approvedOrder(3, 0.125);
    await receive(billed, 3);
    for (let unit = 0; unit < 3; unit += 1) await bill(billed, 1, 0.125);
    expect(await balance('2200')).toBe('0.00');
    expect(await balance('2000')).toBe('-0.77');

    // A quantity finer than four decimals is valued as it is stored (10.0001).
    const fine = await approvedOrder(10.0001, 99.99);
    await receive(fine, 10.00005);
    await bill(fine, 10.0001, 99.99);
    expect(await balance('2200')).toBe('0.00');
    const reconciliation = await caller.finance.reports.reconciliation();
    expect(reconciliation.rows.find((row) => row.code === '1200')?.status).toBe('BALANCED');
  });

  it('bills and fully pays sub-cent purchase costs with matching ledger totals', async () => {
    const runId = randomUUID();
    const registration = await createCaller(requestContext()).auth.register({
      email: `owner-cents-${runId}@integration.example`,
      password: 'Integration-Test-Password-2026!',
      name: 'Cents Owner',
      orgName: `Cents Tenant ${runId}`,
    });
    createdOrganizationIds.add(registration.user.orgId);
    const caller = createCaller(requestContext(registration.user));

    const warehouse = await caller.inventory.warehouses.create({
      code: `C-${runId.slice(0, 8)}`,
      name: 'Cents Warehouse',
    });
    const product = await caller.inventory.products.create({
      sku: `CENTS-${runId}`,
      name: 'Sub-cent widget',
    });
    const vendor = await caller.purchasing.vendors.create({
      code: `VC-${runId.slice(0, 10)}`,
      name: 'Cents Vendor',
    });
    const purchaseOrder = await caller.purchasing.purchaseOrders.create({
      vendorId: vendor.id,
      warehouseId: warehouse.id,
      taxRate: 10,
      lines: [{ productId: product.id, quantity: 3, unitCost: 1.3333 }],
    });
    expect(purchaseOrder.total.toFixed(2)).toBe('4.40');
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: purchaseOrder.id, status: 'APPROVED' });
    await caller.purchasing.receipts.create({
      orderId: purchaseOrder.id,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 3 }],
    });
    const bill = await caller.purchasing.bills.create({
      vendorId: vendor.id,
      orderId: purchaseOrder.id,
      billNumber: `CENTS-${runId}`,
      dueDate: new Date(Date.now() + 14 * 86_400_000),
      taxRate: 10,
      lines: [{ orderLineId: purchaseOrder.lines[0].id, quantity: 3, unitCost: 1.3333 }],
    });
    expect(bill.total.toFixed(4)).toBe('4.4000');

    await caller.finance.payments.createVendor({
      vendorId: vendor.id,
      amount: 4.4,
      method: 'ACH',
      date: new Date(),
      applications: [{ billId: bill.id, amount: 4.4 }],
    });

    const paidBill = await caller.purchasing.bills.getById({ id: bill.id });
    expect(paidBill.status).toBe('PAID');
    expect(paidBill.apEntries[0].balance.isZero()).toBe(true);
    const trialBalance = await caller.finance.reports.trialBalance({});
    expect(trialBalance.totalDebit.equals(trialBalance.totalCredit)).toBe(true);
    const balanceOf = (code: string) =>
      trialBalance.rows.find((row) => row.code === code)?.balance.toFixed(2);
    expect(balanceOf('2000')).toBe('0.00');
    expect(balanceOf('2200')).toBe('0.00');
    expect(balanceOf('1200')).toBe('4.00');
  });

  it(
    'preserves tenant, inventory, receivable, payable, journal, and payment invariants',
    async () => {
      const runId = randomUUID();
      const registrationCaller = createCaller(requestContext());
      const tenantARegistration = await registrationCaller.auth.register({
        email: `owner-a-${runId}@integration.example`,
        password: 'Integration-Test-Password-2026!',
        name: 'Integration Owner A',
        orgName: `Integration Tenant A ${runId}`,
      });
      createdOrganizationIds.add(tenantARegistration.user.orgId);

      const tenantBRegistration = await createCaller(
        requestContext()
      ).auth.register({
        email: `owner-b-${runId}@integration.example`,
        password: 'Integration-Test-Password-2026!',
        name: 'Integration Owner B',
        orgName: `Integration Tenant B ${runId}`,
      });
      createdOrganizationIds.add(tenantBRegistration.user.orgId);

      const tenantA = createCaller(requestContext(tenantARegistration.user));
      const tenantB = createCaller(requestContext(tenantBRegistration.user));
      const orgId = tenantARegistration.user.orgId;

      const systemAccountCodes = await db.finAccount.findMany({
        where: { orgId, isSystem: true },
        select: { id: true, code: true },
      });
      expect(systemAccountCodes.map(({ code }) => code)).toEqual(
        expect.arrayContaining([
          '1000',
          '1100',
          '1200',
          '1300',
          '2000',
          '2100',
          '2200',
          '4000',
          '5000',
          '5100',
        ])
      );

      const warehouse = await tenantA.inventory.warehouses.create({
        code: `MAIN-${runId.slice(0, 8)}`,
        name: 'Integration Main Warehouse',
        isDefault: true,
      });
      const product = await tenantA.inventory.products.create({
        sku: `SKU-${runId}`,
        name: 'Integration Widget',
        unit: 'EA',
        cost: 10,
      });
      const customer = await tenantA.sales.customers.create({
        name: 'Integration Customer',
        email: `customer-${runId}@integration.example`,
      });
      const vendor = await tenantA.purchasing.vendors.create({
        code: `V-${runId.slice(0, 12)}`,
        name: 'Integration Vendor',
        email: `vendor-${runId}@integration.example`,
      });

      await tenantA.inventory.stock.adjust({
        warehouseId: warehouse.id,
        productId: product.id,
        quantity: 20,
        type: 'IN',
        reason: 'Integration opening stock',
      });

      const order = await tenantA.sales.orders.create({
        customerId: customer.id,
        warehouseId: warehouse.id,
        taxRate: 10,
        lines: [{ productId: product.id, quantity: 4, unitPrice: 25 }],
      });
      expect(numeric(order.total)).toBe(110);

      await tenantA.sales.orders.updateStatus({
        id: order.id,
        status: 'CONFIRMED',
      });
      const reservedStock = await tenantA.inventory.stock.getStock({
        warehouseId: warehouse.id,
        productId: product.id,
      });
      expect(numeric(reservedStock?.quantity)).toBe(20);
      expect(numeric(reservedStock?.reserved)).toBe(4);
      expect(numeric(reservedStock?.available)).toBe(16);

      await tenantA.sales.orders.updateStatus({
        id: order.id,
        status: 'SHIPPED',
      });
      const shippedStock = await tenantA.inventory.stock.getStock({
        warehouseId: warehouse.id,
        productId: product.id,
      });
      expect(numeric(shippedStock?.quantity)).toBe(16);
      expect(numeric(shippedStock?.reserved)).toBe(0);
      expect(numeric(shippedStock?.available)).toBe(16);

      const correctedOrder = await tenantA.sales.orders.reverseShipment({
        id: order.id,
        reason: 'Integration shipment correction',
      });
      expect(correctedOrder.status).toBe('CONFIRMED');
      const correctedStock = await tenantA.inventory.stock.getStock({
        warehouseId: warehouse.id,
        productId: product.id,
      });
      expect(numeric(correctedStock?.quantity)).toBe(20);
      expect(numeric(correctedStock?.reserved)).toBe(4);
      expect(numeric(correctedStock?.available)).toBe(16);

      await tenantA.sales.orders.updateStatus({
        id: order.id,
        status: 'SHIPPED',
      });
      const reshippedStock = await tenantA.inventory.stock.getStock({
        warehouseId: warehouse.id,
        productId: product.id,
      });
      expect(numeric(reshippedStock?.quantity)).toBe(16);
      expect(numeric(reshippedStock?.reserved)).toBe(0);
      expect(numeric(reshippedStock?.available)).toBe(16);

      const dueDate = new Date(Date.now() + 30 * 86_400_000);
      const invoice = await tenantA.sales.invoices.createFromOrder({
        orderId: order.id,
        dueDate,
      });
      expect(numeric(invoice.total)).toBe(110);
      await tenantA.sales.invoices.updateStatus({
        id: invoice.id,
        status: 'SENT',
      });

      const openReceivables = await tenantA.finance.receivables.list({
        page: 1,
        pageSize: 20,
        customerId: customer.id,
      });
      expect(openReceivables.total).toBe(1);
      expect(numeric(openReceivables.data[0]?.balance)).toBe(110);
      expect(
        (
          await tenantB.finance.receivables.list({
            page: 1,
            pageSize: 20,
          })
        ).total
      ).toBe(0);

      const customerPayment = await tenantA.finance.payments.createCustomer({
        customerId: customer.id,
        amount: 110,
        method: 'ACH',
        reference: `AR-${runId}`,
        date: new Date(),
        applications: [{ invoiceId: invoice.id, amount: 110 }],
      });
      expect(customerPayment.type).toBe('CUSTOMER_PAYMENT');
      expect(numeric(customerPayment.amount)).toBe(110);

      const paidInvoice = await tenantA.sales.invoices.getById({
        id: invoice.id,
      });
      expect(paidInvoice.status).toBe('PAID');
      expect(numeric(paidInvoice.paidAmount)).toBe(110);
      expect(
        (
          await tenantA.finance.receivables.list({
            page: 1,
            pageSize: 20,
            customerId: customer.id,
          })
        ).total
      ).toBe(0);

      const purchaseOrder = await tenantA.purchasing.purchaseOrders.create({
        vendorId: vendor.id,
        warehouseId: warehouse.id,
        taxRate: 10,
        lines: [{ productId: product.id, quantity: 5, unitCost: 8 }],
      });
      expect(numeric(purchaseOrder.total)).toBe(44);
      await tenantA.purchasing.purchaseOrders.updateStatus({
        id: purchaseOrder.id,
        status: 'PENDING',
      });
      await tenantA.purchasing.purchaseOrders.updateStatus({
        id: purchaseOrder.id,
        status: 'APPROVED',
      });
      await tenantA.purchasing.purchaseOrders.updateStatus({
        id: purchaseOrder.id,
        status: 'SENT',
      });

      const receiptResult = await tenantA.purchasing.purchaseOrders.receive({
        id: purchaseOrder.id,
        warehouseId: warehouse.id,
        lines: [
          { lineId: purchaseOrder.lines[0].id, quantity: 5 },
        ],
        notes: 'Integration receipt',
      });
      expect(receiptResult.order.status).toBe('RECEIVED');
      expect(numeric(receiptResult.receipt.lines[0].quantityReceived)).toBe(5);

      const receivedStock = await tenantA.inventory.stock.getStock({
        warehouseId: warehouse.id,
        productId: product.id,
      });
      expect(numeric(receivedStock?.quantity)).toBe(21);
      expect(numeric(receivedStock?.available)).toBe(21);
      const receivedProduct = await tenantA.inventory.products.getById({
        id: product.id,
      });
      expect(numeric(receivedProduct?.cost)).toBeCloseTo(9.5238, 4);

      const bill = await tenantA.purchasing.bills.create({
        vendorId: vendor.id,
        orderId: purchaseOrder.id,
        billNumber: `BILL-${runId}`,
        issueDate: new Date(),
        dueDate,
        taxRate: 10,
        lines: [
          {
            orderLineId: purchaseOrder.lines[0].id,
            quantity: 5,
            unitCost: 8,
          },
        ],
      });
      expect(bill.status).toBe('RECEIVED');
      expect(numeric(bill.total)).toBe(44);
      const matchedOrderLine = await db.purOrderLine.findUniqueOrThrow({
        where: { id: purchaseOrder.lines[0].id },
      });
      expect(numeric(matchedOrderLine.quantityReceived)).toBe(5);
      expect(numeric(matchedOrderLine.quantityBilled)).toBe(5);

      const openPayables = await tenantA.finance.payables.list({
        page: 1,
        pageSize: 20,
        vendorId: vendor.id,
      });
      expect(openPayables.total).toBe(1);
      expect(numeric(openPayables.data[0]?.balance)).toBe(44);
      expect(
        (
          await tenantB.finance.payables.list({
            page: 1,
            pageSize: 20,
          })
        ).total
      ).toBe(0);

      const vendorPayment = await tenantA.finance.payments.createVendor({
        vendorId: vendor.id,
        amount: 44,
        method: 'ACH',
        reference: `AP-${runId}`,
        date: new Date(),
        applications: [{ billId: bill.id, amount: 44 }],
      });
      expect(vendorPayment.type).toBe('VENDOR_PAYMENT');
      expect(numeric(vendorPayment.amount)).toBe(44);

      const paidBill = await tenantA.purchasing.bills.getById({ id: bill.id });
      expect(paidBill.status).toBe('PAID');
      expect(numeric(paidBill.paidAmount)).toBe(44);
      expect(
        (
          await tenantA.finance.payables.list({
            page: 1,
            pageSize: 20,
            vendorId: vendor.id,
          })
        ).total
      ).toBe(0);

      const journals = await db.finJournal.findMany({
        where: { orgId, status: 'POSTED' },
        include: { lines: true },
        orderBy: { createdAt: 'asc' },
      });
      expect(journals).toHaveLength(8);
      expectBalancedJournals(journals);

      const inventoryAccount = systemAccountCodes.find(({ code }) => code === '1200');
      const equityAccount = systemAccountCodes.find(({ code }) => code === '3000');
      expect(inventoryAccount).toBeDefined();
      expect(equityAccount).toBeDefined();
      await expect(
        db.$transaction((tx) => tx.finJournal.create({
          data: {
            orgId,
            journalNumber: `INVALID-${runId}`,
            date: new Date(),
            status: 'POSTED',
            description: 'Intentional integration constraint probe',
            referenceType: 'INTEGRATION_CONSTRAINT_PROBE',
            referenceId: runId,
            totalDebits: 1,
            totalCredits: 1,
            createdBy: tenantARegistration.user.id,
            postedAt: new Date(),
            lines: {
              create: [
                { lineNumber: 1, accountId: inventoryAccount!.id, debit: 2, credit: 0 },
                { lineNumber: 2, accountId: equityAccount!.id, debit: 0, credit: 2 },
              ],
            },
          },
        }))
      ).rejects.toThrow(/header\/line totals are inconsistent/);

      const trialBalance = await tenantA.finance.reports.trialBalance({});
      expect(trialBalance.totalDebit.equals(trialBalance.totalCredit)).toBe(true);
      expect(trialBalance.totalDebit.toFixed(2)).toBe('668.00');
      expect(
        trialBalance.rows.find(({ code }) => code === '1200')?.balance.toFixed(2)
      ).toBe('200.00');
      expect(
        trialBalance.rows.find(({ code }) => code === '2200')?.balance.toFixed(2)
      ).toBe('0.00');

      const inventoryValuation = await tenantA.finance.reports.inventoryValuation();
      expect(inventoryValuation.totalValue.toFixed(2)).toBe('200.00');

      const movements = await tenantA.inventory.stock.getMovements({
        productId: product.id,
        warehouseId: warehouse.id,
        limit: 100,
      });
      expect(movements.map(({ type }) => type)).toEqual(
        expect.arrayContaining(['IN', 'RESERVE', 'OUT'])
      );
      expect(
        movements.some(
          ({ referenceType }) => referenceType === 'PURCHASE_RECEIPT'
        )
      ).toBe(true);

      expect(
        await tenantB.inventory.products.getById({ id: product.id })
      ).toBeNull();
      expect(
        await tenantB.inventory.stock.getStock({
          warehouseId: warehouse.id,
          productId: product.id,
        })
      ).toBeNull();
      await expect(
        tenantB.sales.customers.getById({ id: customer.id })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        tenantB.sales.orders.getById({ id: order.id })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        tenantB.sales.invoices.getById({ id: invoice.id })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(
        await tenantB.purchasing.vendors.getById({ id: vendor.id })
      ).toBeNull();
      expect(
        await tenantB.purchasing.purchaseOrders.getById({
          id: purchaseOrder.id,
        })
      ).toBeNull();
      await expect(
        tenantB.purchasing.bills.getById({ id: bill.id })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        tenantB.finance.payments.getById({ id: customerPayment.id })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      await expect(
        tenantB.sales.orders.create({
          customerId: customer.id,
          warehouseId: warehouse.id,
          lines: [{ productId: product.id, quantity: 1, unitPrice: 25 }],
        })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        tenantB.purchasing.purchaseOrders.create({
          vendorId: vendor.id,
          warehouseId: warehouse.id,
          lines: [{ productId: product.id, quantity: 1, unitCost: 8 }],
        })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        tenantB.finance.payments.createCustomer({
          customerId: customer.id,
          amount: 1,
          method: 'ACH',
          date: new Date(),
          applications: [{ invoiceId: invoice.id, amount: 1 }],
        })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      const tenantBTrialBalance = await tenantB.finance.reports.trialBalance(
        {}
      );
      expect(tenantBTrialBalance.totalDebit.isZero()).toBe(true);
      expect(tenantBTrialBalance.totalCredit.isZero()).toBe(true);
    },
    60_000
  );
});
