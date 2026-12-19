import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { getEffectivePermissions } from '@/core/permissions';
import { importKinds, MAX_IMPORT_ROWS, type ImportKindName } from '@/modules/imports/kinds';
import { db } from '@/shared/db/client';
import {
  createCaller,
  databaseAvailable,
  interleaveBeforeQuery,
  registerOrganization,
  removeCreatedOrganizations,
  requestContext,
} from './support';

afterAll(removeCreatedOrganizations);

type Caller = Awaited<ReturnType<typeof registerOrganization>>['caller'];
const lines = (...rows: string[]) => rows.join('\n');
const kindNames = Object.keys(importKinds) as ImportKindName[];

/** Sends a file as the browser does. */
const pack = (csv: string) => ({ packed: gzipSync(csv).toString('base64') });

/** Checks a file, which must have no problems, and imports it. */
async function importFile(caller: Caller, kind: ImportKindName, csv: string) {
  const { problems, idempotencyKey } = await caller.imports[kind].check(pack(csv));
  expect(problems).toEqual([]);
  return caller.imports[kind].run({ ...pack(csv), idempotencyKey });
}

const importEvents = (orgId: string) => db.auditLog.findMany({
  where: { orgId, action: 'IMPORT' }, select: { userId: true, entityType: true, entityId: true, newValues: true }, orderBy: { timestamp: 'asc' },
});

describe.skipIf(!databaseAvailable)('Importing from a spreadsheet on PostgreSQL', () => {
  it('creates the same records as the forms, with one audit event for the whole file', async () => {
    const { caller, orgId, registration } = await registerOrganization('Import Records');
    const userId = registration.user.id;
    const standard = await caller.sales.pricing.priceLists.create({ name: 'Standard', isDefault: true });
    const form = {
      customer: await caller.sales.customers.create({ name: 'By hand', email: 'Hand@Form.example', billingAddress: { city: 'Dayton' }, notes: 'Two\nlines' }),
      vendor: await caller.purchasing.vendors.create({ code: 'v-1', name: 'By hand', paymentTerms: 'Net 15', address: { city: 'Dayton' } }),
      product: await caller.inventory.products.create({ sku: 'P-1', name: 'By hand', cost: 1.2345, reorderLevel: 5 }),
    };

    expect(await importFile(caller, 'customers', lines('Name;Email;Billing city;Notes', 'By file;File@Form.example;Dayton;"Two\r\nlines"')))
      .toEqual({ imported: 1, report: null });
    await importFile(caller, 'vendors', lines('City\tCode\tName\tPayment terms', 'Dayton\tv-2\tBy file\tNet 15'));
    await importFile(caller, 'products', lines('SKU,Name,Cost,Reorder level,Price', 'P-2,By file,1.2345,5,9.95'));

    const alike = { id: expect.any(String), name: expect.any(String), createdAt: expect.any(Date), updatedAt: expect.any(Date) };
    const { id } = await db.salesCustomer.findFirstOrThrow({ where: { orgId, name: 'By file' } });
    expect(await db.salesCustomer.findUnique({ where: { id } })).toEqual({ ...form.customer, ...alike, email: 'file@form.example' });
    expect(await caller.purchasing.vendors.getByCode({ code: 'V-2' })).toEqual({ ...form.vendor, ...alike, code: 'V-2' });
    const product = (await caller.inventory.products.getBySku({ sku: 'P-2' }))!;
    expect(product).toEqual({ ...form.product, ...alike, sku: 'P-2' });
    expect(await caller.sales.pricing.prices.resolve({ productId: product.id })).toMatchObject({ priceListId: standard.id, source: 'DEFAULT' });
    expect((await caller.sales.pricing.prices.forProduct({ productId: product.id })).map((price) => price.unitPrice.toNumber())).toEqual([9.95]);

    expect((await importEvents(orgId)).map((event) => event.newValues)).toEqual([
      { records: 'Customers', rows: 1 }, { records: 'Vendors', rows: 1 }, { records: 'Products', rows: 1 },
    ]);
    expect((await importEvents(orgId)).every((event) => event.userId === userId && event.entityType === 'DataImport')).toBe(true);
    const created = await db.auditLog.findMany({ where: { orgId, action: 'CREATE', entityId: { in: [id, form.customer.id] } }, orderBy: { timestamp: 'asc' } });
    expect(created.map(({ userId: by, entityType, newValues }) => ({ by, entityType, newValues }))).toEqual([
      { by: userId, entityType: 'SalesCustomer', newValues: { name: 'By hand', email: 'hand@form.example', priceListId: null } },
      { by: userId, entityType: 'SalesCustomer', newValues: { name: 'By file', email: 'file@form.example', priceListId: null } },
    ]);
  });

  it('moves a company in: its customers, vendors and products, then what was open and in stock', async () => {
    const { caller, orgId } = await registerOrganization('Import Moving In');
    const cutOver = new Date('2026-10-31T00:00:00.000Z');
    await caller.inventory.warehouses.create({ code: 'MAIN', name: 'Main warehouse' });
    await importFile(caller, 'customers', lines('Name,Email', 'Harbor Hotel,ap@harbor.example', 'Pier Cafe,'));
    await importFile(caller, 'vendors', lines('Code,Name', 'V-1,Lumen Works'));
    await importFile(caller, 'products', lines('SKU,Name,Cost', 'LAMP-01,Desk lamp,9', 'BULB-01,Bulb,'));
    const files = {
      openingInvoices: lines('Customer,Invoice number,Invoice date,Due date,Open amount',
        'ap@harbor.example,2041,2026-09-20,2026-10-20,1200.50', 'pier cafe,2042,2026-10-31,2099-01-31,99.5'),
      openingBills: lines('Vendor;Bill number;Bill date;Due date;Open amount', 'Lumen Works;5001;2026-10-01;2026-10-31;800'),
      openingStock: lines('SKU\tWarehouse\tQuantity\tUnit cost', 'LAMP-01\tmain\t40\t12.5', 'BULB-01\tMAIN\t100\t0.3333'),
    };
    const before = await caller.imports.openingInvoices.check(pack(files.openingInvoices));
    expect(before.problems).toEqual([{ row: null, column: null, message: 'Choose the cut-over date under Finance → Opening balances first' }]);
    await caller.finance.openingBalances.setCutOverDate({ date: cutOver });

    const totals = [];
    for (const [kind, csv] of Object.entries(files) as Array<[keyof typeof files, string]>) {
      const { problems, total, idempotencyKey } = await caller.imports[kind].check(pack(csv));
      expect(problems).toEqual([]);
      totals.push(total!.toString());
      await caller.imports[kind].run({ ...pack(csv), idempotencyKey });
    }
    expect(totals).toEqual(['1300', '800', '533.33']);

    const checklist = await caller.finance.openingBalances.checklist();
    expect(checklist).toMatchObject({ date: cutOver, invoices: { count: 2 }, bills: { count: 1 }, stock: { count: 2 } });
    expect(checklist.trialBalance.map(({ code, debit, credit }) => [code, debit.toFixed(2), credit.toFixed(2)])).toEqual([
      ['1100', '1300.00', '0.00'], ['1200', '533.33', '0.00'], ['2000', '0.00', '800.00'], ['3900', '0.00', '1033.33'],
    ]);
    expect(checklist.remaining.toFixed(2)).toBe('1033.33');
    expect((await caller.sales.invoices.list({ sort: 'dueDate' })).data.map(({ invoiceNumber, status, customer }) => [invoiceNumber, status, customer.name]))
      .toEqual([['2041', 'OVERDUE', 'Harbor Hotel'], ['2042', 'SENT', 'Pier Cafe']]);
    expect((await caller.inventory.products.getBySku({ sku: 'LAMP-01' }))!.cost.toString()).toBe('12.5');
    expect((await caller.finance.reports.reconciliation()).mismatches).toBe(0);
    expect((await importEvents(orgId)).map((event) => event.newValues).slice(3)).toEqual([
      { records: 'Open customer invoices', rows: 2 }, { records: 'Open vendor bills', rows: 1 }, { records: 'Stock on hand', rows: 2 },
    ]);

    // Nothing of it can be brought over twice.
    for (const [kind, csv] of Object.entries(files) as Array<[keyof typeof files, string]>) {
      const { problemCount, rowCount } = await caller.imports[kind].check(pack(csv));
      expect([kind, problemCount]).toEqual([kind, rowCount]);
    }
  });

  it('saves everything or nothing', async () => {
    const { caller, orgId } = await registerOrganization('Import Nothing');
    const csv = lines('SKU,Name,Cost', 'A-1,Good,1', 'A-2,Bad,"1,5"', 'A-3,Good,3');
    const { problems, problemCount, idempotencyKey } = await caller.imports.products.check(pack(csv));
    expect({ problems, problemCount }).toEqual({
      problems: [{ row: 3, column: 'Cost', message: expect.stringContaining('“1,5” has a comma') }], problemCount: 1,
    });

    // Even for someone who goes ahead regardless.
    expect(await caller.imports.products.run({ ...pack(csv), idempotencyKey })).toMatchObject({ imported: null, report: { problemCount: 1 } });
    expect(await db.invProduct.count({ where: { orgId } })).toBe(0);
    expect(await importEvents(orgId)).toEqual([]);
  });

  it('imports once, however often and however fast someone clicks', async () => {
    const { caller, orgId } = await registerOrganization('Import Twice');
    const csv = lines('Name', 'Harbor Hotel', 'Pier Cafe');
    const { idempotencyKey } = await caller.imports.customers.check(pack(csv));
    const run = () => caller.imports.customers.run({ ...pack(csv), idempotencyKey });

    const answers = await Promise.all([run(), run(), run()]);
    expect(answers).toEqual(Array(3).fill({ imported: 2, report: null }));
    expect(await run()).toEqual({ imported: 2, report: null });
    expect(await db.salesCustomer.count({ where: { orgId } })).toBe(2);
    expect(await importEvents(orgId)).toHaveLength(1);

    // The same file once more is another import, and every row of it is there already.
    const again = await caller.imports.customers.check(pack(csv));
    expect(again.problems.map(({ row, message }) => [row, message])).toEqual([
      [2, expect.stringContaining('There is a customer named “Harbor Hotel” already')],
      [3, expect.stringContaining('There is a customer named “Pier Cafe” already')],
    ]);
  });

  it('notices a record that someone adds between the check and the import', async () => {
    const { caller, orgId } = await registerOrganization('Import Late');
    const csv = lines('Code,Name', 'V-1,Lumen Works', 'V-2,Old Mill');
    const { problems, idempotencyKey } = await caller.imports.vendors.check(pack(csv));
    expect(problems).toEqual([]);

    // It is saved after the import has checked the codes, right before it saves its own vendors.
    const spy = interleaveBeforeQuery('purVendor', 'createManyAndReturn', () => caller.purchasing.vendors.create({ code: 'V-2', name: 'Newcomer' }));
    try {
      expect(await caller.imports.vendors.run({ ...pack(csv), idempotencyKey })).toMatchObject({
        imported: null,
        report: { problems: [{ row: 3, column: 'Code', message: 'The code “V-2” belongs to another vendor already, Newcomer' }] },
      });
    } finally {
      spy.mockRestore();
    }
    expect((await db.purVendor.findMany({ where: { orgId } })).map((vendor) => vendor.name)).toEqual(['Newcomer']);
  });

  it('never compares with the records of another organization', async () => {
    const mine = await registerOrganization('Import Mine');
    const theirs = await registerOrganization('Import Theirs');
    await theirs.caller.sales.pricing.priceLists.create({ name: 'Standard', isDefault: true });
    const files = {
      customers: lines('Name,Email', 'Harbor Hotel,a@harbor.example'),
      vendors: lines('Code,Name', 'V-1,Lumen Works'),
      products: lines('SKU,Name', 'LAMP-01,Desk lamp'),
    };
    for (const [kind, csv] of Object.entries(files) as Array<[keyof typeof files, string]>) {
      await importFile(theirs.caller, kind, csv);
      const { problems, notices } = await mine.caller.imports[kind].check(pack(csv));
      expect({ kind, problems, notices }).toEqual({ kind, problems: [], notices: [] });
    }
    // Their price list is no use either, and the key of their import means nothing here.
    expect((await mine.caller.imports.products.check(pack(lines('SKU,Name,Price', 'LAMP-01,Desk lamp,5')))).problems)
      .toEqual([{ row: null, column: null, message: expect.stringContaining('need a default price list') }]);
    const [{ entityId }] = await importEvents(theirs.orgId);
    expect(await mine.caller.imports.customers.run({ ...pack(files.customers), idempotencyKey: entityId })).toEqual({ imported: 1, report: null });
    expect(await db.salesCustomer.count({ where: { orgId: mine.orgId } })).toBe(1);
  });

  it('finds no customer, vendor, product or warehouse of another organization', async () => {
    const mine = await registerOrganization('Import Own');
    const theirs = await registerOrganization('Import Foreign');
    for (const { caller } of [mine, theirs]) await caller.finance.openingBalances.setCutOverDate({ date: new Date('2026-10-31T00:00:00.000Z') });
    await theirs.caller.sales.customers.create({ name: 'Harbor Hotel', email: 'ap@harbor.example' });
    await theirs.caller.purchasing.vendors.create({ code: 'V-1', name: 'Lumen Works' });
    await theirs.caller.inventory.products.create({ sku: 'LAMP-01', name: 'Desk lamp' });
    await theirs.caller.inventory.warehouses.create({ code: 'MAIN', name: 'Main warehouse' });
    const files = {
      openingInvoices: lines('Customer,Invoice number,Invoice date,Due date,Open amount', 'Harbor Hotel,1,2026-10-01,2026-10-31,5', 'ap@harbor.example,2,2026-10-01,2026-10-31,5'),
      openingBills: lines('Vendor,Bill number,Bill date,Due date,Open amount', 'V-1,1,2026-10-01,2026-10-31,5', 'Lumen Works,2,2026-10-01,2026-10-31,5'),
      openingStock: lines('SKU,Warehouse,Quantity,Unit cost', 'LAMP-01,MAIN,1,1'),
    };
    for (const [kind, csv] of Object.entries(files) as Array<[keyof typeof files, string]>) {
      expect((await theirs.caller.imports[kind].check(pack(csv))).problems, kind).toEqual([]);
      const { problems } = await mine.caller.imports[kind].check(pack(csv));
      expect(problems.map(({ message }) => message), kind).toEqual(Array(2).fill(expect.stringMatching(/^There is no (customer|vendor|product|warehouse) with the /)));
    }
  });

  it('needs the permission for creating one of the records', async () => {
    const { registration } = await registerOrganization('Import Roles');
    const allowed = async (role: string) => {
      const caller = createCaller(requestContext({ ...registration.user, role, permissions: getEffectivePermissions(role) }));
      const kinds: string[] = [];
      for (const kind of kindNames) {
        const attempts = [caller.imports[kind].check(pack('')), caller.imports[kind].run({ ...pack(''), idempotencyKey: randomUUID() })];
        const outcomes = await Promise.allSettled(attempts);
        if (outcomes.every(({ status }) => status === 'fulfilled')) kinds.push(kind);
        else for (const outcome of outcomes) expect(outcome).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } });
      }
      return kinds;
    };

    expect(await allowed('ADMIN')).toEqual(kindNames);
    expect(await allowed('SALES_REP')).toEqual(['customers']);
    expect(await allowed('WAREHOUSE')).toEqual(['products']);
    expect(await allowed('ACCOUNTANT')).toEqual(['openingInvoices', 'openingBills', 'openingStock']);
    expect(await allowed('VIEWER')).toEqual([]);
  });

  it('imports as many rows as are allowed in one go', async () => {
    const { caller, orgId } = await registerOrganization('Import Many');
    await caller.sales.pricing.priceLists.create({ name: 'Standard', isDefault: true });
    const rows = Array.from({ length: MAX_IMPORT_ROWS }, (_, index) => index + 1);

    const products = ['SKU,Name,Unit,Cost,Price,Category,Description', ...rows.map((row) => `SKU-${row},Product ${row},EA,${row}.25,${row}.95,Lamps,"Black, ${row} cm"`)];
    expect(await importFile(caller, 'products', lines(...products))).toEqual({ imported: MAX_IMPORT_ROWS, report: null });
    const customers = ['Name,Email,Phone,Billing street,Billing city,Notes', ...rows.map((row) => `Customer ${row},c${row}@many.example,+1 555 ${row},${row} Pier Road,Dayton,Note ${row}`)];
    expect(await importFile(caller, 'customers', lines(...customers))).toEqual({ imported: MAX_IMPORT_ROWS, report: null });

    expect(await db.invProduct.count({ where: { orgId } })).toBe(MAX_IMPORT_ROWS);
    expect(await db.salesPrice.count({ where: { priceList: { orgId } } })).toBe(MAX_IMPORT_ROWS);
    expect((await caller.inventory.products.getBySku({ sku: 'SKU-4321' }))!.cost.toNumber()).toBe(4321.25);
    expect(await db.auditLog.count({ where: { orgId, action: 'CREATE', entityType: 'SalesCustomer' } })).toBe(MAX_IMPORT_ROWS);

    await caller.finance.openingBalances.setCutOverDate({ date: new Date('2026-10-31T00:00:00.000Z') });
    await caller.inventory.warehouses.create({ code: 'MAIN', name: 'Main warehouse' });
    const invoices = ['Customer,Invoice number,Invoice date,Due date,Open amount', ...rows.map((row) => `c${row}@many.example,OLD-${row},2026-10-01,2026-10-31,${row}.01`)];
    expect(await importFile(caller, 'openingInvoices', lines(...invoices))).toEqual({ imported: MAX_IMPORT_ROWS, report: null });
    const stock = ['SKU,Warehouse,Quantity,Unit cost', ...rows.map((row) => `SKU-${row},MAIN,${row},1.5`)];
    expect(await importFile(caller, 'openingStock', lines(...stock))).toEqual({ imported: MAX_IMPORT_ROWS, report: null });

    const sum = (MAX_IMPORT_ROWS * (MAX_IMPORT_ROWS + 1)) / 2;
    expect(await caller.finance.openingBalances.checklist()).toMatchObject({
      invoices: { count: MAX_IMPORT_ROWS, total: expect.toSatisfy((total) => Number(total) === sum + 50) },
      stock: { count: MAX_IMPORT_ROWS, total: expect.toSatisfy((total) => Number(total) === sum * 1.5) },
    });
    expect((await caller.finance.reports.reconciliation()).mismatches).toBe(0);
    expect((await caller.finance.journalEntries.list({ pageSize: 100 })).total).toBe(2 * MAX_IMPORT_ROWS);

    // A whole file that was wrong can be taken back just as well.
    expect(await caller.finance.openingBalances.invoices.undoAll()).toEqual({ undone: MAX_IMPORT_ROWS });
    expect(await caller.finance.openingBalances.stock.undoAll()).toEqual({ undone: MAX_IMPORT_ROWS });
    expect((await caller.finance.openingBalances.checklist()).trialBalance).toEqual([]);
  }, 120_000);
});
