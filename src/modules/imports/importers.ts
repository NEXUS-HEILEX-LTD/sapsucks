import { dateForOpeningEntries } from '@/modules/finance/opening-balances/cut-over';
import {
  documentKey,
  enterOpeningDocuments,
  openingDocumentProblems,
  type OpeningDocument,
  type OpeningDocumentKind,
} from '@/modules/finance/opening-balances/documents';
import { enterOpeningStock, openingStockProblems, type OpeningStock } from '@/modules/finance/opening-balances/stock';
import { newProductSchema } from '@/modules/inventory/products/router';
import { ProductService } from '@/modules/inventory/products/service';
import { newVendorSchema } from '@/modules/purchasing/vendors/router';
import { VendorService } from '@/modules/purchasing/vendors/service';
import { newCustomerSchema } from '@/modules/sales/customers/router';
import { CustomerService } from '@/modules/sales/customers/service';
import { PricingService } from '@/modules/sales/pricing/service';
import type { TransactionClient } from '@/shared/db/erp';
import { defaultPriceListIdFor, organizationSettings } from '@/shared/db/organization-defaults';
import { DomainError } from '@/shared/domain';
import { MONEY_PLACES, roundMoney, sumDecimals, UNIT_AMOUNT_PLACES, type Decimal } from '@/shared/money';
import type { ImportKindName } from './kinds';
import { quoted, sameText, type Sheet, type SheetRow } from './sheet';

export interface ImportUser {
  id: string;
  orgId: string;
  can: (permission: string) => boolean;
}

/** What a file would save. Nothing is saved until `save` is called. */
interface Prepared {
  total?: Decimal;
  save: (tx: TransactionClient) => Promise<unknown>;
}

/**
 * Reads the rows of a file, reports everything that is wrong with them to the sheet, and returns how
 * to save them. Each kind is checked with the rules of the form for the same records.
 */
type Importer = (client: TransactionClient, sheet: Sheet, user: ImportUser) => Promise<Prepared>;

const customerService = new CustomerService();
const vendorService = new VendorService();
const productService = new ProductService();
const pricingService = new PricingService();

/** Says once, for all rows together, what may be fine but is worth a look. */
function notice(sheet: Sheet, rows: number[], message: string): void {
  if (rows.length === 0) return;
  const listed = rows.slice(0, 20).join(', ') + (rows.length > 20 ? ` and ${rows.length - 20} more` : '');
  sheet.notices.push(`${message}: ${rows.length === 1 ? 'row' : 'rows'} ${listed}`);
}

/** Records by their names, each with the row it is in if it comes from the file. */
class Names<T extends object> {
  private readonly records = new Map<string, Array<T & { row?: number }>>();

  add(name: string | null | undefined, record: T & { row?: number }): void {
    if (!name) return;
    const key = sameText(name);
    this.records.set(key, [...(this.records.get(key) ?? []), record]);
  }

  get(name: string | null | undefined): Array<T & { row?: number }> {
    return (name && this.records.get(sameText(name))) || [];
  }
}

/**
 * Customers have no code of their own, so opening invoices and people tell them apart by name or
 * email. A second customer with the same name therefore needs another email address.
 */
const customers: Importer = async (client, sheet, { id, orgId }) => {
  const byName = new Names<{ email: string | null }>();
  const byEmail = new Names<object>();
  const existing = await client.salesCustomer.findMany({ where: { orgId, deletedAt: null }, select: { name: true, email: true } });
  for (const { name, email } of existing) {
    byName.add(name, { email });
    byEmail.add(email, {});
  }

  const sharedEmails: number[] = [];
  const inputs = sheet.rows.flatMap((row) => {
    const name = row.text('name');
    const email = row.text('email') ?? null;
    const twin = byName.get(name).find((other) => !email || !other.email || sameText(email) === sameText(other.email));
    if (twin) {
      row.report('name', `${twin.row ? `${quoted(name!)} is in row ${twin.row} already` : `There is a customer named ${quoted(name!)} already`}. ` +
        'Two customers with the same name need different email addresses');
    } else if (byEmail.get(email).length > 0) sharedEmails.push(row.row);
    byName.add(name, { email, row: row.row });
    byEmail.add(email, {});
    return row.record(newCustomerSchema, { name, email: email ?? undefined }) ?? [];
  });
  notice(sheet, sharedEmails, 'These customers have the email address of another one, which is fine if they share it');
  return { save: (tx) => customerService.createMany(tx, orgId, inputs, id) };
};

/** Codes are unique, also among vendors that were deleted, as these can be restored. */
const vendors: Importer = async (client, sheet, { id, orgId }) => {
  const byCode = new Names<{ name: string; deleted?: boolean }>();
  const byName = new Names<object>();
  const existing = await client.purVendor.findMany({ where: { orgId }, select: { code: true, name: true, deletedAt: true } });
  for (const { code, name, deletedAt } of existing) {
    byCode.add(code, { name, deleted: Boolean(deletedAt) });
    if (!deletedAt) byName.add(name, {});
  }

  const sameNames: number[] = [];
  const inputs = sheet.rows.flatMap((row) => {
    const code = row.code('code');
    const name = row.text('name');
    const [twin] = byCode.get(code);
    if (twin?.row) row.report('code', `The code ${quoted(code!)} is in row ${twin.row} already`);
    else if (twin) row.report('code', `The code ${quoted(code!)} belongs to ${twin.deleted ? 'a deleted vendor' : 'another vendor'} already, ${twin.name}`);
    else if (byName.get(name).length > 0) sameNames.push(row.row);
    byCode.add(code, { name: name ?? '', row: row.row });
    byName.add(name, {});
    return row.record(newVendorSchema, { code, name }) ?? [];
  });
  notice(sheet, sameNames, 'These vendors have the name of another one; check that none of them is entered twice');
  return { save: (tx) => vendorService.createMany(tx, orgId, inputs, id) };
};

/** The price list for the prices in the file, or undefined if there are none or they can't be saved. */
async function priceListFor(client: TransactionClient, sheet: Sheet, user: ImportUser, hasPrices: boolean): Promise<string | undefined> {
  if (!hasPrices) return undefined;
  if (!user.can('sales.pricing.update')) {
    sheet.reject('Your account cannot set prices. Leave out the column “Price”, or ask someone who manages price lists');
    return undefined;
  }
  const id = await defaultPriceListIdFor(client, user.orgId, await organizationSettings(client, user.orgId));
  if (!id) sheet.reject('The prices need a default price list. Create one under Sales → Pricing, or leave out the column “Price”');
  return id ?? undefined;
}

/** SKUs are unique as they are written, also among deleted products, as these can be restored. */
const products: Importer = async (client, sheet, user) => {
  const { id, orgId } = user;
  const existing = await client.invProduct.findMany({ where: { orgId }, select: { sku: true, deletedAt: true } });
  const bySku = new Map<string, { deleted?: boolean; row?: number }>(existing.map(({ sku, deletedAt }) => [sku, { deleted: Boolean(deletedAt) }]));
  const similar = new Set(existing.map(({ sku }) => sameText(sku)));

  const similarRows: number[] = [];
  const rows = sheet.rows.map((row) => {
    const sku = row.code('sku');
    const twin = sku === undefined ? undefined : bySku.get(sku);
    if (twin?.row) row.report('sku', `The SKU ${quoted(sku!)} is in row ${twin.row} already`);
    else if (twin) row.report('sku', `The SKU ${quoted(sku!)} belongs to ${twin.deleted ? 'a deleted product' : 'another product'} already`);
    else if (sku && similar.has(sameText(sku))) similarRows.push(row.row);
    if (sku) {
      bySku.set(sku, { row: row.row, ...twin });
      similar.add(sameText(sku));
    }
    const cost = row.number('cost', UNIT_AMOUNT_PLACES);
    const reorderLevel = row.number('reorderLevel', UNIT_AMOUNT_PLACES);
    const price = row.number('price', UNIT_AMOUNT_PLACES);
    if (price?.isNegative()) row.report('price', 'This cannot be less than 0');
    const product = row.record(newProductSchema, {
      sku, cost: cost?.toNumber(), reorderLevel: reorderLevel?.toNumber(), price: undefined,
    });
    return { price, product: product && { ...product, cost, reorderLevel } };
  });
  notice(sheet, similarRows, 'These SKUs differ from another one only in capitals or spaces; check that no product is entered twice');

  const priced = rows.flatMap(({ price, product }) => price && product ? [{ sku: product.sku, unitPrice: price }] : []);
  const priceListId = await priceListFor(client, sheet, user, rows.some(({ price }) => price));
  return {
    save: async (tx) => {
      const created = await productService.createMany(tx, orgId, rows.flatMap(({ product }) => product ?? []), id);
      if (!priceListId) return;
      const ids = new Map(created.map((product) => [product.sku, product.id]));
      const prices = priced.map(({ sku, unitPrice }) => ({ productId: ids.get(sku)!, unitPrice }));
      await pricingService.addPrices(tx, orgId, priceListId, prices, id);
    },
  };
};

/** Finds the one record that a cell names, and reports a name that fits none or several. */
class Directory<T extends { id: string; isActive: boolean }> {
  private readonly names = new Names<T>();

  constructor(
    private readonly words: { noun: string; namedBy: string },
    records: T[],
    private readonly namesOf: (record: T) => Array<string | null>,
    private readonly describe: (record: T) => string
  ) {
    for (const record of records) for (const name of namesOf(record)) this.names.add(name, record);
  }

  find(row: SheetRow, field: string): T | undefined {
    const value = row.text(field);
    if (!value) return undefined;
    const { noun, namedBy } = this.words;
    const fitting = [...new Map(this.names.get(value).map((record) => [record.id, record])).values()];
    const exact = fitting.filter((record) => this.namesOf(record).includes(value));
    const found = exact.length === 1 ? exact : fitting;
    if (found.length === 0) {
      row.report(field, `There is no ${noun} with the ${namedBy} ${quoted(value)}`);
    } else if (found.length > 1) {
      const named = found.slice(0, 3).map(this.describe).join(', ') + (found.length > 3 ? '…' : '');
      row.report(field, `${quoted(value)} fits several ${noun}s: ${named}. Use the ${namedBy} that only one of them has`);
    } else if (!found[0].isActive) {
      row.report(field, `The ${noun} ${quoted(value)} is inactive. Activate it first`);
    } else return found[0];
    return undefined;
  }
}

/** Reports every row that stands for the same thing as an earlier one. */
function reportRepeats<T>(
  entries: Array<{ row: SheetRow; value: T }>,
  key: (value: T) => string | undefined,
  field: string,
  message: (earlierRow: number) => string
): void {
  const firstRows = new Map<string, number>();
  for (const { row, value } of entries) {
    const name = key(value);
    const earlier = name === undefined ? undefined : firstRows.get(name);
    if (earlier !== undefined) row.report(field, message(earlier));
    else if (name !== undefined) firstRows.set(name, row.row);
  }
}

/** The cut-over date, or undefined with the reason reported if nothing can be entered on one now. */
async function cutOverDate(client: TransactionClient, sheet: Sheet, orgId: string): Promise<Date | undefined> {
  try {
    return await dateForOpeningEntries(client, orgId);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    sheet.reject(error.message);
    return undefined;
  }
}

const inOrganization = (orgId: string) => ({ where: { orgId, deletedAt: null } });

async function customerDirectory(client: TransactionClient, orgId: string) {
  const records = await client.salesCustomer.findMany({ ...inOrganization(orgId), select: { id: true, name: true, email: true, isActive: true } });
  const words = { noun: 'customer', namedBy: 'name or email address' };
  return new Directory(words, records, ({ name, email }) => [name, email], ({ name, email }) => email ? `${name} (${email})` : name);
}

async function vendorDirectory(client: TransactionClient, orgId: string) {
  const records = await client.purVendor.findMany({ ...inOrganization(orgId), select: { id: true, code: true, name: true, isActive: true } });
  return new Directory({ noun: 'vendor', namedBy: 'code or name' }, records, ({ code, name }) => [code, name], ({ code, name }) => `${code} ${name}`);
}

/** Opening invoices or bills, checked with the rules of their form on the checklist page. */
const openingDocuments = (kind: OpeningDocumentKind): Importer => async (client, sheet, user) => {
  const { orgId } = user;
  const [partnerField, numberField] = kind === 'invoices' ? ['customer', 'invoiceNumber'] : ['vendor', 'billNumber'];
  const openingDate = await cutOverDate(client, sheet, orgId);
  const partners = kind === 'invoices' ? await customerDirectory(client, orgId) : await vendorDirectory(client, orgId);
  const entries = sheet.rows.map((row) => ({
    row,
    value: {
      partnerId: partners.find(row, partnerField)?.id,
      number: row.code(numberField),
      issueDate: row.date('issueDate'),
      dueDate: row.date('dueDate'),
      amount: row.number('amount', MONEY_PLACES),
    },
  }));
  if (openingDate) {
    const fields = { partnerId: partnerField, number: numberField, issueDate: 'issueDate', dueDate: 'dueDate', amount: 'amount' };
    const problems = await openingDocumentProblems(client, orgId, kind, openingDate, entries.map(({ value }) => value));
    for (const { index, field, message } of problems) entries[index].row.report(fields[field], message);
  }
  reportRepeats(
    entries,
    (value) => value.number && value.partnerId ? documentKey(kind, value) : undefined,
    numberField,
    (earlierRow) => kind === 'invoices' ? `This invoice is in row ${earlierRow} already` : `This bill of the same vendor is in row ${earlierRow} already`
  );
  return {
    total: sumDecimals(entries.map(({ value }) => value.amount)),
    save: (tx) => enterOpeningDocuments(tx, user, kind, entries.map(({ value }) => value as OpeningDocument)),
  };
};

/** Opening stock, checked with the rules of its form on the checklist page. */
const openingStock: Importer = async (client, sheet, user) => {
  const { orgId } = user;
  await cutOverDate(client, sheet, orgId);
  const products = new Directory(
    { noun: 'product', namedBy: 'SKU' },
    await client.invProduct.findMany({ ...inOrganization(orgId), select: { id: true, sku: true, isActive: true } }),
    ({ sku }) => [sku],
    ({ sku }) => sku
  );
  const warehouses = new Directory(
    { noun: 'warehouse', namedBy: 'code' },
    await client.invWarehouse.findMany({ ...inOrganization(orgId), select: { id: true, code: true, isActive: true } }),
    ({ code }) => [code],
    ({ code }) => code
  );
  const entries = sheet.rows.map((row) => ({
    row,
    value: {
      productId: products.find(row, 'sku')?.id,
      warehouseId: warehouses.find(row, 'warehouse')?.id,
      quantity: row.number('quantity', UNIT_AMOUNT_PLACES),
      unitCost: row.number('unitCost', UNIT_AMOUNT_PLACES),
    },
  }));
  const fields = { productId: 'sku', warehouseId: 'warehouse', quantity: 'quantity', unitCost: 'unitCost' };
  for (const { index, field, message } of await openingStockProblems(client, orgId, entries.map(({ value }) => value))) {
    entries[index].row.report(fields[field], message);
  }
  reportRepeats(
    entries,
    ({ productId, warehouseId }) => productId && warehouseId ? `${productId}:${warehouseId}` : undefined,
    'sku',
    (earlierRow) => `This product is in row ${earlierRow} already, for the same warehouse`
  );
  return {
    total: sumDecimals(entries.map(({ value: { quantity, unitCost } }) => quantity && unitCost ? roundMoney(quantity.times(unitCost)) : 0)),
    save: (tx) => enterOpeningStock(tx, user, entries.map(({ value }) => value as OpeningStock)),
  };
};

export const importers: Record<ImportKindName, Importer> = {
  customers,
  vendors,
  products,
  openingInvoices: openingDocuments('invoices'),
  openingBills: openingDocuments('bills'),
  openingStock,
};
