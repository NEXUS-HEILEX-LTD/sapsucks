import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({ db: {} }));

import { importers, type ImportUser } from './importers';
import { importKinds, importTemplate, type ImportKindName } from './kinds';
import { Sheet } from './sheet';

/** Saves nothing, and remembers what it was asked to save. */
function makeClient() {
  const saves = () => vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => data.map((row, index) => ({ id: `new-${index + 1}`, ...row })));
  const table = () => ({ findMany: vi.fn(async (): Promise<unknown[]> => []), createManyAndReturn: saves() });
  return {
    salesCustomer: table(),
    purVendor: table(),
    invProduct: table(),
    invWarehouse: table(),
    salesInvoice: table(),
    purBill: table(),
    invOpeningStock: table(),
    $queryRaw: vi.fn(async (query: { sql: string }): Promise<unknown[]> => query.sql.includes('books_locked_through') ? [{ lockedThrough: null }] : []),
    salesPrice: { createMany: vi.fn() },
    salesPriceList: { findFirst: vi.fn(async (): Promise<{ id: string } | null> => ({ id: 'standard' })) },
    organization: {
      findUnique: vi.fn(async () => ({ settings: {} })),
      findUniqueOrThrow: vi.fn(async (): Promise<{ openingDate: Date | null }> => ({ openingDate: new Date('2026-12-31T00:00:00.000Z') })),
    },
    auditLog: { create: vi.fn(), createMany: vi.fn() },
  };
}

let client: ReturnType<typeof makeClient>;
const owner: ImportUser = { id: 'user-1', orgId: 'org-1', can: () => true };
beforeEach(() => { client = makeClient(); });

async function prepare(name: ImportKindName, rows: string[], user = owner) {
  const sheet = Sheet.read(importKinds[name], rows.join('\n'));
  const prepared = await importers[name](client as never, sheet, user);
  return {
    problems: sheet.problems.map(({ row, column, message }) => [row, column, message]),
    notices: sheet.notices,
    total: prepared.total?.toString(),
    save: () => prepared.save(client as never),
  };
}

describe.each(Object.keys(importKinds) as ImportKindName[])('the template for %s', (name) => {
  const kind = importKinds[name];

  it.each([',', ';'])('can be filled in and read back, separated by "%s"', (separator) => {
    const template = importTemplate(kind, separator);
    expect(template.startsWith('\uFEFF')).toBe(true);
    expect(Sheet.read(kind, template).problems).toEqual([
      { row: 2, column: null, message: 'This is the example from the template. Delete it or write over it' },
    ]);

    const filled = Sheet.read(kind, template.replace(kind.columns[0].example, 'Mine'));
    expect(filled.problems).toEqual([]);
    expect(filled.notices).toEqual([]);
    expect(filled.preview.columns).toEqual(kind.columns.map(({ label }) => label));
  });
});

describe('importing customers', () => {
  it('saves them like the form does, with one audit event each', async () => {
    const { problems, notices, save } = await prepare('customers', [
      'Name,Email,Billing city,Notes', '"  Harbor  Hotel",Accounts@Harbor.Example,Portsmouth,"Pays late,\nbut pays"', 'Pier Cafe,,,',
    ]);
    expect({ problems, notices }).toEqual({ problems: [], notices: [] });

    await save();

    expect(client.salesCustomer.createManyAndReturn.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ orgId: 'org-1', name: 'Harbor  Hotel', email: 'accounts@harbor.example', billingAddress: { city: 'Portsmouth' }, notes: 'Pays late,\nbut pays' }),
      expect.objectContaining({ orgId: 'org-1', name: 'Pier Cafe', email: undefined, billingAddress: undefined, shippingAddress: undefined }),
    ]);
    expect(client.auditLog.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ userId: 'user-1', entityType: 'SalesCustomer', entityId: 'new-1', action: 'CREATE' }),
      expect.objectContaining({ entityId: 'new-2' }),
    ]);
  });

  it('finds customers who could not be told apart, here and in the file', async () => {
    client.salesCustomer.findMany.mockResolvedValue([
      { name: 'Harbor Hotel', email: 'accounts@harbor.example' }, { name: 'Pier Cafe', email: null },
      { name: 'Quay Bar', email: 'bar@quay.example' },
    ]);
    const different = 'Two customers with the same name need different email addresses';

    const { problems, notices } = await prepare('customers', [
      'Name,Email',
      'HARBOR  hotel,ACCOUNTS@harbor.example',
      'Harbor Hotel,',
      'Quay Bar,other@quay.example',
      'Pier Cafe,cafe@pier.example',
      'John Smith,john@smith.example',
      'John Smith,john@other.example',
      'john smith,john@smith.example',
      'Harbor Spa,accounts@harbor.example',
    ]);

    expect(problems).toEqual([
      [2, 'Name', `There is a customer named “HARBOR  hotel” already. ${different}`],
      [3, 'Name', `There is a customer named “Harbor Hotel” already. ${different}`],
      [5, 'Name', `There is a customer named “Pier Cafe” already. ${different}`],
      [8, 'Name', `“john smith” is in row 6 already. ${different}`],
    ]);
    // A mailbox may be shared, so that is only worth a look.
    expect(notices).toEqual(['These customers have the email address of another one, which is fine if they share it: row 9']);
  });

  it('reports every problem of a row at once', async () => {
    const { problems } = await prepare('customers', ['Name,Email,Billing city', `,not an address,${'x'.repeat(101)}`]);
    expect(problems).toEqual([
      [2, 'Name', 'This cell is empty, but it needs a value'],
      [2, 'Email', '“not an address” is not an email address'],
      [2, 'Billing city', 'This is longer than 100 characters'],
    ]);
  });
});

describe('importing vendors', () => {
  it('refuses codes that are taken, also by deleted vendors, whatever their capitals', async () => {
    client.purVendor.findMany.mockResolvedValue([
      { code: 'V-1', name: 'Lumen Works', deletedAt: null }, { code: 'V-2', name: 'Old Mill', deletedAt: new Date() },
    ]);

    const { problems, notices } = await prepare('vendors', ['Code,Name', 'v-1,Acme', 'V-2,Bolt', 'V-3,Cog', 'v-3,Dynamo', 'V-4,lumen works']);

    expect(problems).toEqual([
      [2, 'Code', 'The code “v-1” belongs to another vendor already, Lumen Works'],
      [3, 'Code', 'The code “V-2” belongs to a deleted vendor already, Old Mill'],
      [5, 'Code', 'The code “v-3” is in row 4 already'],
    ]);
    expect(notices).toEqual(['These vendors have the name of another one; check that none of them is entered twice: row 6']);
  });

  it('saves them like the form does', async () => {
    const { problems, save } = await prepare('vendors', ['Code,Name,Payment terms,City', 'v-9,Lumen Works,Net 15,Dayton']);
    expect(problems).toEqual([]);
    await save();
    expect(client.purVendor.createManyAndReturn.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ orgId: 'org-1', code: 'V-9', name: 'Lumen Works', paymentTerms: 'Net 15', address: { city: 'Dayton' } }),
    ]);
  });
});

describe('importing products', () => {
  it('saves them with exact costs, and their prices in the default price list', async () => {
    const { problems, save } = await prepare('products', ['SKU,Name,Cost,Price,Reorder level', 'A-1,Lamp,0.1001,29.90,5', 'A-2,Shade,,,', 'A-3,Bulb,1,0,']);
    expect(problems).toEqual([]);

    await save();

    const saved = client.invProduct.createManyAndReturn.mock.calls[0][0].data;
    expect(saved.map(({ sku, cost, reorderLevel, unit }) => [sku, cost?.toString(), reorderLevel?.toString(), unit])).toEqual([
      ['A-1', '0.1001', '5', undefined], ['A-2', undefined, undefined, undefined], ['A-3', '1', undefined, undefined],
    ]);
    expect(client.salesPrice.createMany.mock.calls[0][0].data).toEqual([
      { priceListId: 'standard', productId: 'new-1', unitPrice: 29.9, minQuantity: 1 },
      { priceListId: 'standard', productId: 'new-3', unitPrice: 0, minQuantity: 1 },
    ]);
    expect(client.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ entityType: 'SalesPriceList', entityId: 'standard', action: 'BULK_SET_PRICES', newValues: { count: 2 } }),
    });
  });

  it('refuses SKUs that are taken, and points out those that differ in capitals only', async () => {
    client.invProduct.findMany.mockResolvedValue([{ sku: 'LAMP-01', deletedAt: null }, { sku: 'OLD-01', deletedAt: new Date() }]);

    const { problems, notices } = await prepare('products', ['SKU,Name', 'LAMP-01,a', 'OLD-01,b', 'lamp-01,c', 'NEW-1,d', 'NEW-1,e', '4.00638E+12,f']);

    expect(problems).toEqual([
      [2, 'SKU', 'The SKU “LAMP-01” belongs to another product already'],
      [3, 'SKU', 'The SKU “OLD-01” belongs to a deleted product already'],
      [6, 'SKU', 'The SKU “NEW-1” is in row 5 already'],
      [7, 'SKU', '“4.00638E+12” is a long number that the spreadsheet has shortened. Format the column as text and enter it again'],
    ]);
    expect(notices).toEqual(['These SKUs differ from another one only in capitals or spaces; check that no product is entered twice: row 4']);
  });

  it('refuses negative amounts and more decimals than are kept', async () => {
    const { problems } = await prepare('products', ['SKU,Name,Cost,Price,Reorder level', 'A-1,Lamp,-1,-0.5,-2', 'A-2,Shade,0.00001,1.23456,']);
    expect(problems).toEqual([
      [2, 'Price', 'This cannot be less than 0'],
      [2, 'Cost', 'This cannot be less than 0'],
      [2, 'Reorder level', 'This cannot be less than 0'],
      [3, 'Cost', '“0.00001” has more than 4 decimals'],
      [3, 'Price', '“1.23456” has more than 4 decimals'],
    ]);
  });

  it('needs a default price list and the right to set prices only if the file has prices', async () => {
    client.salesPriceList.findFirst.mockResolvedValue(null);
    const warehouse: ImportUser = { ...owner, can: (permission) => permission !== 'sales.pricing.update' };

    expect((await prepare('products', ['SKU,Name,Price', 'A-1,Lamp,'], warehouse)).problems).toEqual([]);
    expect((await prepare('products', ['SKU,Name,Price', 'A-1,Lamp,5'], warehouse)).problems).toEqual([
      [null, null, 'Your account cannot set prices. Leave out the column “Price”, or ask someone who manages price lists'],
    ]);
    expect((await prepare('products', ['SKU,Name,Price', 'A-1,Lamp,5'])).problems).toEqual([
      [null, null, 'The prices need a default price list. Create one under Sales → Pricing, or leave out the column “Price”'],
    ]);
  });
});

describe('importing open invoices and bills', () => {
  const header = 'Customer,Invoice number,Invoice date,Due date,Open amount';
  const valid = '2026-11-20,2026-12-20,10';

  beforeEach(() => {
    client.salesCustomer.findMany.mockResolvedValue([
      { id: 'harbor', name: 'Harbor Hotel', email: 'ap@harbor.example', isActive: true },
      { id: 'smith-1', name: 'John Smith', email: 'john@a.example', isActive: true },
      { id: 'smith-2', name: 'John Smith', email: 'john@b.example', isActive: true },
      { id: 'asleep', name: 'Sleepy Inn', email: null, isActive: false },
    ]);
    client.purVendor.findMany.mockResolvedValue([
      { id: 'lumen', code: 'V-1', name: 'Lumen Works', isActive: true },
      { id: 'mill-1', code: 'V-2', name: 'Old Mill', isActive: true },
      { id: 'mill-2', code: 'V-3', name: 'Old Mill', isActive: true },
    ]);
  });

  it('finds customers by name or email, and refuses a name that fits none, several or an inactive one', async () => {
    const { problems, total } = await prepare('openingInvoices', [header,
      `harbor  HOTEL,1,${valid}`, `AP@harbor.example,2,${valid}`, `john@b.example,3,${valid}`,
      `John Smith,4,${valid}`, `Nobody,5,${valid}`, `Sleepy Inn,6,${valid}`,
    ]);

    const named = 'name or email address';
    expect(problems).toEqual([
      [5, 'Customer', `“John Smith” fits several customers: John Smith (john@a.example), John Smith (john@b.example). Use the ${named} that only one of them has`],
      [6, 'Customer', `There is no customer with the ${named} “Nobody”`],
      [7, 'Customer', 'The customer “Sleepy Inn” is inactive. Activate it first'],
    ]);
    expect(total).toBe('60');
  });

  it('finds vendors by code or name', async () => {
    const { problems } = await prepare('openingBills', ['Vendor,Bill number,Bill date,Due date,Open amount',
      `v-1,1,${valid}`, `lumen works,2,${valid}`, `V-3,3,${valid}`, `Old Mill,4,${valid}`,
    ]);

    expect(problems).toEqual([
      [5, 'Vendor', '“Old Mill” fits several vendors: V-2 Old Mill, V-3 Old Mill. Use the code or name that only one of them has'],
    ]);
  });

  it('reports every problem of a row, also those the form finds', async () => {
    client.salesInvoice.findMany.mockResolvedValue([{ customerId: 'harbor', invoiceNumber: 'OLD-1' }]);

    const { problems } = await prepare('openingInvoices', [header,
      'Nobody,OLD-1,2027-01-05,2027-01-01,0', `Harbor Hotel,7,${valid}`, `john@a.example,7,${valid}`, 'Harbor Hotel,,20.11.2026,,"1.200,50"',
    ]);

    expect(problems).toEqual([
      [2, 'Customer', 'There is no customer with the name or email address “Nobody”'],
      [5, 'Invoice number', 'This cell is empty, but it needs a value'],
      [5, 'Invoice date', '“20.11.2026” is not written as YYYY-MM-DD, like 2026-12-31'],
      [5, 'Due date', 'This cell is empty, but it needs a value'],
      [5, 'Open amount', expect.stringContaining('“1.200,50” has a comma')],
      [2, 'Invoice number', 'Invoice OLD-1 has already been entered as an opening balance'],
      [2, 'Invoice date', expect.stringContaining('is after the cut-over date 2026-12-31')],
      [2, 'Due date', 'The due date 2027-01-01 is before the invoice date 2027-01-05'],
      [2, 'Open amount', 'The open amount must be greater than zero'],
      [4, 'Invoice number', 'This invoice is in row 3 already'],
    ]);
  });

  it('lets different vendors use the same number, but not one vendor twice', async () => {
    const { problems } = await prepare('openingBills', ['Vendor,Bill number,Bill date,Due date,Open amount',
      `V-1,77,${valid}`, `V-2,77,${valid}`, `Lumen Works,77,${valid}`,
    ]);
    expect(problems).toEqual([[4, 'Bill number', 'This bill of the same vendor is in row 2 already']]);
  });

  it('needs a cut-over date, and still checks the rows without one', async () => {
    client.organization.findUniqueOrThrow.mockResolvedValue({ openingDate: null });

    const { problems } = await prepare('openingInvoices', [header, `Nobody,1,${valid}`]);

    expect(problems).toEqual([
      [null, null, 'Choose the cut-over date under Finance → Opening balances first'],
      [2, 'Customer', 'There is no customer with the name or email address “Nobody”'],
    ]);
  });
});

describe('importing stock on hand', () => {
  it('finds products by SKU and warehouses by code, the exact one if several differ in capitals only', async () => {
    client.invProduct.findMany.mockResolvedValue([
      { id: 'lamp', sku: 'LAMP-01', isActive: true }, { id: 'a', sku: 'M4x10', isActive: true }, { id: 'b', sku: 'M4X10', isActive: true },
    ]);
    client.invWarehouse.findMany.mockResolvedValue([{ id: 'main', code: 'MAIN', isActive: true }]);

    const { problems, total } = await prepare('openingStock', ['SKU,Warehouse,Quantity,Unit cost',
      'lamp-01,main,3,0.3333', 'M4x10,MAIN,10,0', 'm4x10,MAIN,1,1', 'LAMP-01,MAIN,1,1', 'LAMP-01,SHOP,1.23456,-1',
    ]);

    expect(problems).toEqual([
      [4, 'SKU', '“m4x10” fits several products: M4x10, M4X10. Use the SKU that only one of them has'],
      [6, 'Warehouse', 'There is no warehouse with the code “SHOP”'],
      [6, 'Quantity', '“1.23456” has more than 4 decimals'],
      [6, 'Unit cost', 'The unit cost cannot be negative'],
      [5, 'SKU', 'This product is in row 2 already, for the same warehouse'],
    ]);
    // 1.00 and 0.00, then 1.00 and 1.00; the last row has no quantity.
    expect(total).toBe('3');
  });
});
