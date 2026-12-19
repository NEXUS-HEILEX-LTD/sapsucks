import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { appRouter } from '@/server/trpc/root';
import { db } from '@/shared/db/client';
import { createBusiness, DUE_DATE } from './business';
import { databaseAvailable, removeCreatedOrganizations } from './support';

/*
 * No organization can read, list, search, change, delete or refer to another's records.
 *
 * The procedures come from the router, so a new one is covered as follows:
 * - One whose input names records (see `identifiers`) needs an entry in `cases`, which gives a
 *   valid input for an organization, made of its own records. The test replaces each identifier in
 *   it with another organization's and expects the answer that a record that doesn't exist gets:
 *   not even its existence may show.
 * - A query that can be called without naming a record needs nothing: its answer may not change
 *   when another organization gets the same kinds of records.
 */

afterAll(removeCreatedOrganizations);

type Input = Record<string, unknown>;
type Tenant = Awaited<ReturnType<typeof createTenant>>;
type BuildInput = (tenant: Tenant) => Input | Promise<Input>;

interface JsonSchema {
  type?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
}

interface Procedure {
  _def: { type: 'query' | 'mutation' | 'subscription'; inputs: z.ZodType[] };
}

const procedures = (appRouter as any)._def.procedures as Record<string, Procedure>;

/** Fields that only look like identifiers and hold the user's own text: a tax number, a free reference. */
const OWN_TEXT = ['taxId', 'referenceId'];

function inputSchemas(name: string): JsonSchema[] {
  return procedures[name]._def.inputs.map(
    (input) => z.toJSONSchema(input, { io: 'input', unrepresentable: 'any' }) as JsonSchema
  );
}

/**
 * The fields of a procedure's input that name records, such as `customerId` or
 * `lines[].productId`: ids, searches, and the numbers and codes that queries look records up by.
 */
function identifiers(name: string): string[] {
  const isQuery = procedures[name]._def.type === 'query';
  const paths = new Set<string>();
  const visit = (schema: JsonSchema, path: string) => {
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      const isLookup = isQuery && field.type === 'string' && !field.enum && schema.required?.includes(key);
      if (OWN_TEXT.includes(key)) continue;
      if (/^ids?$|Ids?$/.test(key) || isLookup || key === 'search') paths.add(`${path}${key}`);
      else visit(field, `${path}${key}.`);
    }
    if (schema.items) visit(schema.items, `${path.slice(0, -1)}[].`);
    for (const option of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) visit(option, path);
  };
  for (const schema of inputSchemas(name)) visit(schema, '');
  return [...paths].sort();
}

function hasField(name: string, field: string): boolean {
  return inputSchemas(name).some((schema) => field in (schema.properties ?? {}));
}

/** The input that asks a query for everything, in as few pages as it allows. */
function everything(name: string): Input {
  return { ...(hasField(name, 'pageSize') ? { pageSize: 100 } : {}), ...(hasField(name, 'limit') ? { limit: 100 } : {}) };
}

function accepts(name: string, input: Input): boolean {
  return procedures[name]._def.inputs.every((schema) => schema.safeParse(input).success);
}

/** The object that holds the last field of a path such as `lines[].productId`, in the last line. */
function parentOf(input: Input, path: string): Input | undefined {
  return path.replaceAll('[]', '.[]').split('.').slice(0, -1)
    .reduce<any>((value, step) => (step === '[]' ? value?.at(-1) : value?.[step]), input);
}

const fieldOf = (path: string) => path.slice(path.lastIndexOf('.') + 1);

function valueAt(input: Input, path: string): unknown {
  return parentOf(input, path)?.[fieldOf(path)];
}

/** A copy of the input with other values at the paths. */
function replace(input: Input, paths: string[], value: (path: string) => unknown): Input {
  const copy = structuredClone(input);
  for (const path of paths) parentOf(copy, path)![fieldOf(path)] = value(path);
  return copy;
}

function call(tenant: Tenant, name: string, input: Input): Promise<unknown> {
  return name.split('.').reduce<any>((router, key) => router[key], tenant.caller)(input);
}

/** A result as plain data, without the moment it was made or the order of rows that sort alike. */
function plain(result: unknown): unknown {
  const simplify = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(simplify).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    }
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'asOf').map(([key, item]) => [key, simplify(item)]));
  };
  return simplify(JSON.parse(JSON.stringify(result ?? null)));
}

/** What a call answers: its result, or the error it is refused with. */
async function answer(tenant: Tenant, name: string, input: Input) {
  try {
    return { result: plain(await call(tenant, name, input)) };
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    // Some messages name the record that was asked for.
    const asked = identifiers(name).flatMap((path) => valueAt(input, path) ?? []) as string[];
    return { code, message: asked.reduce((text, id) => text.replaceAll(id, '(asked for)'), message) };
  }
}

/** Every row an organization has in any table, to show that nothing of it changed. */
async function rowsOf(tenant: Tenant): Promise<string[]> {
  const { models } = Prisma.dmmf.datamodel;
  const name = (text: string | null | undefined) => Prisma.raw(`"${text}"`);
  const selects = models.map((model) => {
    const column = (field: string) => name(model.fields.find((candidate) => candidate.name === field)!.dbName ?? field);
    let owned: Prisma.Sql;
    if (model.name === 'Organization') {
      owned = Prisma.sql`"id" = ${tenant.orgId}`;
    } else if (model.fields.some((field) => field.name === 'orgId')) {
      owned = Prisma.sql`${column('orgId')} = ${tenant.orgId}`;
    } else {
      // Lines belong to the document they are deleted with, sessions to their user.
      const owner = model.fields.find((field) => field.relationOnDelete === 'Cascade')!;
      const table = models.find((candidate) => candidate.name === owner.type)!.dbName;
      owned = Prisma.sql`${column(owner.relationFromFields![0])} IN (SELECT "id" FROM ${name(table)} WHERE "org_id" = ${tenant.orgId})`;
    }
    return Prisma.sql`SELECT ${Prisma.raw(`'${model.name} '`)} || to_jsonb(entry)::text AS "row" FROM ${name(model.dbName)} AS entry WHERE ${owned}`;
  });
  const rows = await db.$queryRaw<Array<{ row: string }>>(Prisma.sql`${Prisma.join(selects, ' UNION ALL ')} ORDER BY 1`);
  return rows.map(({ row }) => row);
}

/**
 * An organization with every kind of record, named after the label and priced at `price`, and
 * shortcuts to make more of them. Its documents are numbered from `firstNumber`.
 */
async function createTenant(label: string, { price, firstNumber }: { price: number; firstNumber: number }) {
  const business = await createBusiness(label);
  const { caller, customer, orgId, product, runId, vendor, warehouse } = business;
  const secondProduct = await caller.inventory.products.create({ sku: `${label}-GADGET`, name: `${label} gadget`, cost: 1 });
  await caller.inventory.stock.adjust({ warehouseId: warehouse.id, productId: secondProduct.id, quantity: 100, type: 'IN' });
  for (const type of ['SALES_QUOTE', 'SALES_ORDER', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_ORDER', 'FIN_JOURNAL']) {
    await db.documentSequence.upsert({
      where: { orgId_type: { orgId, type } },
      create: { orgId, type, nextValue: firstNumber },
      update: { nextValue: firstNumber },
    });
  }
  const account = Object.fromEntries(
    (await db.finAccount.findMany({ where: { orgId } })).map((row) => [row.code, row.id])
  );
  let serial = 0;
  /** A code, number or email that nothing else in the test uses. */
  const unique = () => `${label}-${(serial += 1)}-${runId}`;
  const date = new Date('2026-11-02T00:00:00.000Z');
  const lines = [product, secondProduct].map(({ id }) => ({ productId: id, quantity: 1, unitPrice: price }));
  const purchaseLines = [product, secondProduct].map(({ id }) => ({ productId: id, quantity: 1, unitCost: 4 }));
  const terms = { unitPrice: price, taxRate: 10 };

  const newCustomer = () => caller.sales.customers.create({ name: `${label} visitor` });
  const newVendor = () => caller.purchasing.vendors.create({ code: unique(), name: `${label} trader` });
  const newProduct = () => caller.inventory.products.create({ sku: unique(), name: `${label} gizmo`, cost: 1 });
  const newWarehouse = () => caller.inventory.warehouses.create({ code: unique(), name: `${label} depot` });
  const newPriceList = () => caller.sales.pricing.priceLists.create({ name: `${label} offers` });
  const newUser = () => caller.admin.users.create({
    email: `${unique()}@integration.example`.toLowerCase(),
    name: `${label} colleague`,
    password: 'Integration-Colleague-Password-2026!',
    role: 'VIEWER',
  });
  const draftQuote = () => caller.sales.quotes.create({ customerId: customer.id, taxRate: 10, lines });
  const acceptedQuote = async () => {
    const { id } = await draftQuote();
    await caller.sales.quotes.updateStatus({ id, status: 'SENT' });
    return caller.sales.quotes.updateStatus({ id, status: 'ACCEPTED' });
  };
  const receivedOrder = async () => {
    const order = await business.approvedPurchaseOrder();
    return { order, receipt: await business.receive(order) };
  };
  const twoLinePurchaseOrder = async () => {
    const order = await caller.purchasing.purchaseOrders.create({ vendorId: vendor.id, warehouseId: warehouse.id, lines: purchaseLines });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'PENDING' });
    await caller.purchasing.purchaseOrders.updateStatus({ id: order.id, status: 'APPROVED' });
    return order;
  };
  const newBill = async () => business.bill((await receivedOrder()).order);
  const newCreditNote = async () => {
    const { id, lines: [line] } = await business.issuedInvoice(terms);
    return caller.sales.creditNotes.create({
      invoiceId: id, reason: 'Returned', lines: [{ invoiceLineId: line.id, quantity: 1, warehouseId: warehouse.id }],
    });
  };
  const cutOver = new Date('2026-10-31T00:00:00.000Z');
  const openBefore = { issueDate: cutOver, dueDate: DUE_DATE, amount: price };
  const newOpeningInvoice = () =>
    caller.finance.openingBalances.invoices.enter({ customerId: customer.id, invoiceNumber: unique(), ...openBefore });
  const newOpeningBill = () =>
    caller.finance.openingBalances.bills.enter({ vendorId: vendor.id, billNumber: unique(), ...openBefore });
  const newOpeningStock = async () => caller.finance.openingBalances.stock.enter({
    productId: (await newProduct()).id, warehouseId: warehouse.id, quantity: 2, unitCost: price,
  });
  const customerPayment = (applications: Array<{ invoiceId: string; amount: number }> = []) =>
    caller.finance.payments.createCustomer({ customerId: customer.id, amount: price, method: 'ACH', date, applications });
  const vendorPayment = (applications: Array<{ billId: string; amount: number }> = []) =>
    caller.finance.payments.createVendor({ vendorId: vendor.id, amount: price, method: 'ACH', date, applications });

  // The customer buys from its own price list; other customers would get the standard prices.
  const standardPrices = await caller.sales.pricing.priceLists.create({ name: `${label} standard`, isDefault: true });
  const priceList = await newPriceList();
  await caller.sales.pricing.prices.set({ priceListId: standardPrices.id, productId: product.id, unitPrice: price + 5 });
  await caller.sales.pricing.prices.set({ priceListId: priceList.id, productId: product.id, unitPrice: price });
  await caller.sales.customers.update({ id: customer.id, priceListId: priceList.id });
  await caller.inventory.products.update({ id: product.id, category: `Goods at ${price}`, reorderLevel: 5000 });
  const otherWarehouse = await caller.inventory.warehouses.create({ code: `${label}-WH2`, name: `${label} annex`, isDefault: true });
  await caller.inventory.stock.transfer({
    fromWarehouseId: warehouse.id, toWarehouseId: otherWarehouse.id, productId: product.id, quantity: price,
  });
  const adjustment = await caller.inventory.adjustments.create({
    warehouseId: warehouse.id, reason: 'CYCLE_COUNT', lines: [{ productId: product.id, newQuantity: 900 + price }],
  });
  const colleague = await newUser();

  const quote = await draftQuote();
  const order = await business.draftOrder(terms);
  const invoice = await business.issuedInvoice(terms);
  const payment = await customerPayment([{ invoiceId: invoice.id, amount: 1 }]);
  await caller.finance.payments.refund({ id: payment.id, amount: 1, method: 'ACH' });
  const creditNote = await newCreditNote();
  const { order: purchaseOrder, receipt } = await receivedOrder();
  const bill = await business.bill(purchaseOrder);
  await vendorPayment([{ billId: bill.id, amount: 1 }]);

  await caller.finance.openingBalances.setCutOverDate({ date: cutOver });
  await newOpeningInvoice();
  await newOpeningBill();
  await newOpeningStock();

  const expenses = await caller.finance.accounts.create({
    code: `${label}-6000`, name: `${label} rent`, type: 'EXPENSE', parentId: account['5100'],
  });
  const journalLines = [
    { accountId: expenses.id, debit: price, credit: 0 },
    { accountId: account['1000'], debit: 0, credit: price },
  ];
  const draftJournal = () => caller.finance.journalEntries.create({ date, description: `${label} rent`, lines: journalLines });
  const postedJournal = async () => caller.finance.journalEntries.post({ id: (await draftJournal()).id });
  const journal = await postedJournal();
  await draftJournal();
  await caller.finance.books.close({ through: new Date(Date.UTC(2020, 0, price)) });

  return {
    ...business,
    account, adjustment, bill, colleague, creditNote, date, expenses, invoice, journal, journalLines, lines, openBefore, order,
    otherWarehouse, payment, priceList, purchaseLines, purchaseOrder, quote, receipt, secondProduct, terms, unique,
    acceptedQuote, customerPayment, draftJournal, draftQuote, newBill, newCreditNote, newCustomer, newOpeningBill,
    newOpeningInvoice, newOpeningStock, newPriceList, newProduct, newUser, newVendor, newWarehouse, postedJournal, receivedOrder,
    twoLinePurchaseOrder, vendorPayment,
  };
}

/**
 * Valid input for each procedure that names records (and for those that create them), made of the
 * given organization's records. Every identifier must have a value; a procedure with alternative
 * identifiers has several inputs. Calls that change or use up a record get one of their own.
 */
const cases: Record<string, BuildInput | BuildInput[]> = {
  'sales.customers.create': (t) => ({ name: 'New customer', priceListId: t.priceList.id }),
  'sales.customers.getById': (t) => ({ id: t.customer.id }),
  'sales.customers.list': (t) => ({ ids: [t.customer.id], search: t.label }),
  'sales.customers.update': (t) => ({ id: t.customer.id, priceListId: t.priceList.id }),
  'sales.customers.delete': async (t) => ({ id: (await t.newCustomer()).id }),
  'sales.customers.restore': async (t) => {
    const { id } = await t.newCustomer();
    await t.caller.sales.customers.delete({ id });
    return { id };
  },

  'sales.pricing.priceLists.create': () => ({ name: 'New list', isDefault: true }),
  'sales.pricing.priceLists.getById': (t) => ({ id: t.priceList.id }),
  'sales.pricing.priceLists.list': (t) => ({ ids: [t.priceList.id], search: t.label }),
  'sales.pricing.priceLists.update': async (t) => ({ id: (await t.newPriceList()).id, isDefault: true }),
  'sales.pricing.priceLists.delete': async (t) => ({ id: (await t.newPriceList()).id }),
  'sales.pricing.prices.set': (t) => ({ priceListId: t.priceList.id, productId: t.product.id, unitPrice: 9, minQuantity: 10 }),
  'sales.pricing.prices.get': (t) => ({ priceListId: t.priceList.id, productId: t.product.id }),
  'sales.pricing.prices.resolve': (t) => ({ customerId: t.customer.id, productId: t.product.id }),
  'sales.pricing.prices.forProduct': (t) => ({ productId: t.product.id }),
  'sales.pricing.prices.remove': async (t) => ({
    id: (await t.caller.sales.pricing.prices.set({
      priceListId: t.priceList.id, productId: (await t.newProduct()).id, unitPrice: 3,
    })).id,
  }),
  'sales.pricing.prices.bulkSet': (t) => ({
    priceListId: t.priceList.id,
    prices: [t.product, t.secondProduct].map(({ id }) => ({ productId: id, unitPrice: 8, minQuantity: 20 })),
  }),

  'sales.quotes.create': (t) => ({ customerId: t.customer.id, lines: t.lines }),
  'sales.quotes.getById': (t) => ({ id: t.quote.id }),
  'sales.quotes.getByNumber': (t) => ({ quoteNumber: t.quote.quoteNumber }),
  'sales.quotes.list': (t) => ({ customerId: t.customer.id, search: t.label }),
  'sales.quotes.updateStatus': async (t) => ({ id: (await t.draftQuote()).id, status: 'SENT' }),
  'sales.quotes.updateLines': async (t) => ({ id: (await t.draftQuote()).id, lines: t.lines }),
  'sales.quotes.update': async (t) => ({ id: (await t.draftQuote()).id, customerId: t.customer.id, lines: t.lines }),

  'sales.orders.create': (t) => ({ customerId: t.customer.id, warehouseId: t.warehouse.id, lines: t.lines }),
  'sales.orders.createFromQuote': async (t) => ({ quoteId: (await t.acceptedQuote()).id, warehouseId: t.warehouse.id }),
  'sales.orders.getById': (t) => ({ id: t.order.id }),
  'sales.orders.getByNumber': (t) => ({ orderNumber: t.order.orderNumber }),
  'sales.orders.list': (t) => ({ customerId: t.customer.id, ids: [t.order.id], search: t.label }),
  'sales.orders.updateStatus': async (t) => ({ id: (await t.draftOrder(t.terms)).id, status: 'CONFIRMED' }),
  'sales.orders.reverseShipment': async (t) => ({ id: (await t.shippedOrder(t.terms)).id, reason: 'Mistake' }),
  'sales.orders.updateLines': async (t) => ({ id: (await t.draftOrder(t.terms)).id, lines: t.lines }),
  'sales.orders.update': async (t) => ({
    id: (await t.draftOrder(t.terms)).id, customerId: t.customer.id, warehouseId: t.otherWarehouse.id, lines: t.lines,
  }),

  'sales.invoices.create': async (t) => {
    const { id } = await t.caller.sales.orders.create({ customerId: t.customer.id, warehouseId: t.warehouse.id, lines: t.lines });
    await t.caller.sales.orders.updateStatus({ id, status: 'CONFIRMED' });
    await t.caller.sales.orders.updateStatus({ id, status: 'SHIPPED' });
    return { customerId: t.customer.id, orderId: id, dueDate: DUE_DATE, lines: t.lines };
  },
  'sales.invoices.createFromOrder': async (t) => ({ orderId: (await t.shippedOrder(t.terms)).id, dueDate: DUE_DATE }),
  'sales.invoices.getById': (t) => ({ id: t.invoice.id }),
  'sales.invoices.getByNumber': (t) => ({ invoiceNumber: t.invoice.invoiceNumber }),
  'sales.invoices.list': (t) => ({ customerId: t.customer.id, ids: [t.invoice.id], search: t.label }),
  'sales.invoices.updateStatus': async (t) => ({ id: (await t.draftInvoice(t.terms)).id, status: 'SENT' }),
  'sales.invoices.recordPayment': async (t) => ({ id: (await t.issuedInvoice(t.terms)).id, amount: 1 }),
  'sales.invoices.update': async (t) => ({ id: (await t.draftInvoice(t.terms)).id, taxRate: 5 }),

  'sales.invoices.writeOff': async (t) => ({
    invoiceId: (await t.issuedInvoice(t.terms)).id, amount: 1, accountId: t.expenses.id, reason: 'Never paid',
  }),
  'sales.invoices.undoWriteOff': async (t) => {
    const { id } = await t.issuedInvoice(t.terms);
    const writeOff = await t.caller.sales.invoices.writeOff({ invoiceId: id, amount: 1, accountId: t.expenses.id, reason: 'Never paid' });
    return { id: writeOff.id, reason: 'Paid after all' };
  },

  'sales.creditNotes.creditable': (t) => ({ invoiceId: t.invoice.id }),
  'sales.creditNotes.preview': (t) => ({
    invoiceId: t.invoice.id, lines: [{ invoiceLineId: t.invoice.lines[0].id, quantity: 1 }],
  }),
  'sales.creditNotes.create': async (t) => {
    const { id, lines: [line] } = await t.issuedInvoice(t.terms);
    return { invoiceId: id, reason: 'Returned', lines: [{ invoiceLineId: line.id, quantity: 1, warehouseId: t.otherWarehouse.id }] };
  },
  'sales.creditNotes.cancel': async (t) => ({ id: (await t.newCreditNote()).id, reason: 'Mistake' }),
  'sales.creditNotes.getById': (t) => ({ id: t.creditNote.id }),
  'sales.creditNotes.getByNumber': (t) => ({ creditNoteNumber: t.creditNote.creditNoteNumber }),
  'sales.creditNotes.list': (t) => ({
    customerId: t.customer.id, invoiceId: t.creditNote.invoiceId, ids: [t.creditNote.id], search: t.label,
  }),

  'inventory.products.create': (t) => ({ sku: t.unique(), name: 'New product' }),
  'inventory.products.getById': (t) => ({ id: t.product.id }),
  'inventory.products.getBySku': (t) => ({ sku: t.product.sku }),
  'inventory.products.list': (t) => ({ ids: [t.product.id], search: t.label }),
  'inventory.products.update': (t) => ({ id: t.product.id, description: 'Updated' }),
  'inventory.products.delete': async (t) => ({ id: (await t.newProduct()).id }),
  'inventory.products.restore': async (t) => {
    const { id } = await t.newProduct();
    await t.caller.inventory.products.delete({ id });
    return { id };
  },

  'inventory.warehouses.create': (t) => ({ code: t.unique(), name: 'New warehouse', isDefault: true }),
  'inventory.warehouses.getById': (t) => ({ id: t.warehouse.id }),
  'inventory.warehouses.getByCode': (t) => ({ code: t.warehouse.code }),
  'inventory.warehouses.list': (t) => ({ ids: [t.warehouse.id], search: t.label }),
  'inventory.warehouses.update': async (t) => ({ id: (await t.newWarehouse()).id, isDefault: true }),
  'inventory.warehouses.delete': async (t) => ({ id: (await t.newWarehouse()).id }),
  'inventory.warehouses.restore': async (t) => {
    const { id } = await t.newWarehouse();
    await t.caller.inventory.warehouses.delete({ id });
    return { id };
  },

  'inventory.stock.getStock': (t) => ({ warehouseId: t.warehouse.id, productId: t.product.id }),
  'inventory.stock.getStockByProduct': (t) => ({ productId: t.product.id }),
  'inventory.stock.getStockByWarehouse': (t) => ({ warehouseId: t.warehouse.id }),
  'inventory.stock.adjust': (t) => ({ warehouseId: t.warehouse.id, productId: t.product.id, quantity: 1, type: 'IN' }),
  'inventory.stock.transfer': (t) => ({
    fromWarehouseId: t.warehouse.id, toWarehouseId: t.otherWarehouse.id, productId: t.product.id, quantity: 1,
  }),
  'inventory.stock.getMovements': (t) => ({ warehouseId: t.warehouse.id, productId: t.product.id }),
  'inventory.adjustments.create': (t) => ({
    warehouseId: t.warehouse.id, reason: 'DAMAGE',
    lines: [{ productId: t.product.id, newQuantity: 800 }, { productId: t.secondProduct.id, newQuantity: 80 }],
  }),
  'inventory.adjustments.getById': (t) => ({ id: t.adjustment.id }),
  'inventory.adjustments.list': (t) => ({ warehouseId: t.warehouse.id }),
  'inventory.valuation.revalue': async (t) => {
    // Values drift from costs by rounding; change a cost directly to have a difference to post.
    const { id } = await t.newProduct();
    await t.caller.inventory.stock.adjust({ warehouseId: t.warehouse.id, productId: id, quantity: 1, type: 'IN' });
    await db.invProduct.update({ where: { id }, data: { cost: 3 } });
    return {};
  },

  'purchasing.vendors.create': (t) => ({ code: t.unique(), name: 'New vendor' }),
  'purchasing.vendors.getById': (t) => ({ id: t.vendor.id }),
  'purchasing.vendors.getByCode': (t) => ({ code: t.vendor.code }),
  'purchasing.vendors.list': (t) => ({ ids: [t.vendor.id], search: t.label }),
  'purchasing.vendors.update': (t) => ({ id: t.vendor.id, paymentTerms: 'Net 15' }),
  'purchasing.vendors.delete': async (t) => ({ id: (await t.newVendor()).id }),
  'purchasing.vendors.restore': async (t) => {
    const { id } = await t.newVendor();
    await t.caller.purchasing.vendors.delete({ id });
    return { id };
  },

  'purchasing.purchaseOrders.create': (t) => ({ vendorId: t.vendor.id, warehouseId: t.warehouse.id, lines: t.purchaseLines }),
  'purchasing.purchaseOrders.getById': (t) => ({ id: t.purchaseOrder.id }),
  'purchasing.purchaseOrders.getByNumber': (t) => ({ orderNumber: t.purchaseOrder.orderNumber }),
  'purchasing.purchaseOrders.list': (t) => ({
    vendorId: t.vendor.id, warehouseId: t.warehouse.id, ids: [t.purchaseOrder.id], search: t.label,
  }),
  'purchasing.purchaseOrders.updateStatus': async (t) => ({ id: (await t.draftPurchaseOrder()).id, status: 'PENDING' }),
  'purchasing.purchaseOrders.receive': async (t) => {
    const order = await t.twoLinePurchaseOrder();
    return { id: order.id, warehouseId: t.warehouse.id, lines: order.lines.map(({ id }) => ({ lineId: id, quantity: 1 })) };
  },
  'purchasing.purchaseOrders.update': async (t) => ({
    id: (await t.draftPurchaseOrder()).id, vendorId: t.vendor.id, warehouseId: t.otherWarehouse.id, lines: t.purchaseLines,
  }),
  'purchasing.purchaseOrders.delete': async (t) => ({ id: (await t.draftPurchaseOrder()).id }),
  'purchasing.purchaseOrders.cancel': async (t) => ({ id: (await t.draftPurchaseOrder()).id }),

  'purchasing.receipts.create': async (t) => {
    const order = await t.twoLinePurchaseOrder();
    return { orderId: order.id, warehouseId: t.warehouse.id, lines: order.lines.map(({ id }) => ({ orderLineId: id, quantity: 1 })) };
  },
  'purchasing.receipts.reverse': async (t) => ({ id: (await t.receivedOrder()).receipt.id, reason: 'Mistake' }),
  'purchasing.receipts.getById': (t) => ({ id: t.receipt.id }),
  'purchasing.receipts.list': (t) => ({ orderId: t.purchaseOrder.id, warehouseId: t.warehouse.id }),

  'purchasing.bills.create': async (t) => {
    const order = await t.twoLinePurchaseOrder();
    const lines = order.lines.map(({ id }) => ({ orderLineId: id, quantity: 1 }));
    await t.caller.purchasing.receipts.create({ orderId: order.id, lines });
    return {
      vendorId: t.vendor.id, orderId: order.id, billNumber: t.unique(), dueDate: DUE_DATE,
      lines: lines.map((line) => ({ ...line, unitCost: 4 })),
    };
  },
  'purchasing.bills.getById': (t) => ({ id: t.bill.id }),
  'purchasing.bills.getByNumber': (t) => ({ vendorId: t.vendor.id, billNumber: t.bill.billNumber }),
  'purchasing.bills.list': (t) => ({ vendorId: t.vendor.id, ids: [t.bill.id], search: t.label }),
  'purchasing.bills.updateStatus': async (t) => ({ id: (await t.newBill()).id, status: 'CANCELLED' }),

  'finance.accounts.create': (t) => ({ code: t.unique(), name: 'New account', type: 'EXPENSE', parentId: t.account['5100'] }),
  'finance.accounts.getById': (t) => ({ id: t.expenses.id }),
  'finance.accounts.getByCode': (t) => ({ code: t.expenses.code }),
  'finance.accounts.list': (t) => ({ ids: [t.expenses.id], search: t.label }),
  'finance.accounts.update': (t) => ({ id: t.expenses.id, parentId: t.account['5000'] }),

  'finance.journalEntries.create': (t) => ({ date: t.date, description: 'New journal', lines: t.journalLines }),
  'finance.journalEntries.getById': (t) => ({ id: t.journal.id }),
  'finance.journalEntries.getByNumber': (t) => ({ journalNumber: t.journal.journalNumber }),
  'finance.journalEntries.list': (t) => ({ accountId: t.expenses.id, search: t.label }),
  'finance.journalEntries.update': async (t) => ({ id: (await t.draftJournal()).id, lines: t.journalLines }),
  'finance.journalEntries.delete': async (t) => ({ id: (await t.draftJournal()).id }),
  'finance.journalEntries.post': async (t) => ({ id: (await t.draftJournal()).id }),
  'finance.journalEntries.reverse': async (t) => ({ id: (await t.postedJournal()).id, reason: 'Mistake' }),

  'finance.receivables.list': (t) => ({ customerId: t.customer.id }),
  'finance.payables.list': (t) => ({ vendorId: t.vendor.id }),

  'finance.payments.list': (t) => ({ entityId: t.customer.id }),
  'finance.payments.getById': (t) => ({ id: t.payment.id }),
  'finance.payments.createCustomer': async (t) => ({
    customerId: t.customer.id, accountId: t.account['1000'], amount: 2, method: 'ACH', date: t.date,
    applications: [
      { invoiceId: (await t.issuedInvoice(t.terms)).id, amount: 1 }, { invoiceId: (await t.issuedInvoice(t.terms)).id, amount: 1 },
    ],
  }),
  'finance.payments.createVendor': async (t) => ({
    vendorId: t.vendor.id, accountId: t.account['1000'], amount: 2, method: 'ACH', date: t.date,
    applications: [{ billId: (await t.newBill()).id, amount: 1 }, { billId: (await t.newBill()).id, amount: 1 }],
  }),
  'finance.payments.applyToDocuments': [
    async (t) => ({
      id: (await t.customerPayment()).id,
      applications: [
        { invoiceId: (await t.issuedInvoice(t.terms)).id, amount: 1 }, { invoiceId: (await t.issuedInvoice(t.terms)).id, amount: 1 },
      ],
    }),
    async (t) => ({
      id: (await t.vendorPayment()).id,
      applications: [{ billId: (await t.newBill()).id, amount: 1 }, { billId: (await t.newBill()).id, amount: 1 }],
    }),
  ],
  'finance.payments.refund': async (t) => ({
    id: (await t.customerPayment()).id, amount: 1, method: 'ACH', accountId: t.account['1000'],
  }),
  'finance.payments.reverse': async (t) => ({
    id: (await t.customerPayment([{ invoiceId: (await t.issuedInvoice(t.terms)).id, amount: 1 }])).id, reason: 'Mistake',
  }),

  'finance.openingBalances.invoices.enter': (t) => ({ customerId: t.customer.id, invoiceNumber: t.unique(), ...t.openBefore }),
  'finance.openingBalances.invoices.list': (t) => ({ search: t.label }),
  'finance.openingBalances.invoices.undo': async (t) => ({ id: (await t.newOpeningInvoice()).id }),
  'finance.openingBalances.bills.enter': (t) => ({ vendorId: t.vendor.id, billNumber: t.unique(), ...t.openBefore }),
  'finance.openingBalances.bills.list': (t) => ({ search: t.label }),
  'finance.openingBalances.bills.undo': async (t) => ({ id: (await t.newOpeningBill()).id }),
  'finance.openingBalances.stock.enter': async (t) => ({
    productId: (await t.newProduct()).id, warehouseId: t.warehouse.id, quantity: 3, unitCost: 1.5,
  }),
  'finance.openingBalances.stock.list': (t) => ({ search: t.label }),
  'finance.openingBalances.stock.undo': async (t) => ({ id: (await t.newOpeningStock()).id }),

  'finance.reports.generalLedger': (t) => ({ accountId: t.expenses.id }),
  // Names no record, but can't be called without a date: one that takes in every draft.
  'finance.books.draftsInPeriod': () => ({ through: new Date('2099-12-31') }),

  'admin.organization.update': (t) => ({
    settings: { defaultWarehouseId: t.warehouse.id, defaultPriceListId: t.priceList.id },
  }),
  'admin.users.list': (t) => ({ ids: [t.colleague.id], search: t.label }),
  'admin.users.create': (t) => ({
    email: `${t.unique()}@integration.example`, name: 'New user', password: 'Integration-New-User-Password-2026!',
  }),
  'admin.users.update': (t) => ({ id: t.colleague.id, permissions: ['sales.reports.read'] }),
  'admin.users.deactivate': async (t) => ({ id: (await t.newUser()).id }),
  'admin.users.resetPassword': (t) => ({ id: t.colleague.id }),
  'admin.audit.list': (t) => ({ userId: t.registration.user.id }),
};

const inputsFor = (name: string): BuildInput[] => [cases[name] ?? []].flat();

describe('Tenant isolation cases', () => {
  it('exist for every procedure whose input names records', () => {
    const missing = Object.entries(procedures).filter(([name, procedure]) => {
      const callable = procedure._def.type !== 'query' || accepts(name, everything(name));
      return !cases[name] && (identifiers(name).length > 0 || !callable);
    });
    expect(missing.map(([name]) => name), 'Add a case for each of these procedures to `cases`').toEqual([]);
    expect(Object.keys(cases).filter((name) => !procedures[name]), 'These procedures no longer exist').toEqual([]);
  });

  it('are found in nested input, and in the numbers and codes that queries look up', () => {
    expect(identifiers('finance.payments.createCustomer')).toEqual(['accountId', 'applications[].invoiceId', 'customerId']);
    expect(identifiers('admin.organization.update')).toEqual(['settings.defaultPriceListId', 'settings.defaultWarehouseId']);
    expect(identifiers('sales.orders.update')).toEqual(['customerId', 'id', 'lines[].productId', 'warehouseId']);
    expect(identifiers('purchasing.bills.getByNumber')).toEqual(['billNumber', 'vendorId']);
    expect(identifiers('inventory.warehouses.list')).toEqual(['ids', 'search']);
    // A tax number, a reference to anything and a new record's own code are not identifiers.
    expect(identifiers('purchasing.vendors.create')).toEqual([]);
    expect(identifiers('inventory.stock.adjust')).toEqual(['productId', 'warehouseId']);
  });
});

describe.skipIf(!databaseAvailable)('Tenant isolation', () => {
  it('answers every query the same whatever other organizations hold', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const queries = Object.keys(procedures).filter((name) => procedures[name]._def.type === 'query');
    const everyAnswer = async (tenant: Tenant) => {
      const answers: Record<string, Array<Awaited<ReturnType<typeof answer>>>> = {};
      for (const name of queries) {
        const inputs = await Promise.all(inputsFor(name).map((build) => build(tenant)));
        if (accepts(name, everything(name))) inputs.push(everything(name));
        // Reports that start at a date bring the balances before it forward.
        if (hasField(name, 'fromDate')) inputs.push({ ...inputs[0], fromDate: tomorrow });
        answers[name] = [];
        for (const input of inputs) answers[name].push(await answer(tenant, name, input));
      }
      return answers;
    };

    // Both organizations use the same names, codes and document numbers, at different prices.
    const reader = await createTenant('Twin', { price: 20, firstNumber: 101 });
    const before = await everyAnswer(reader);
    const twin = await createTenant('Twin', { price: 30, firstNumber: 101 });
    const after = await everyAnswer(reader);
    const theirs = await everyAnswer(twin);

    const changed = queries.filter((name) => !isDeepStrictEqual(after[name], before[name]));
    expect(changed, 'These answers changed when another organization got records').toEqual([]);
    // That means something only if the queries work and have something of the twin's to leave out.
    const refused = queries.filter((name) => before[name].some((result) => 'code' in result));
    expect(refused, 'These queries refused valid input').toEqual([]);
    // One query is about the whole site: how long it keeps closed organizations.
    const alike = queries.filter((name) =>
      name !== 'admin.organization.retention' && isDeepStrictEqual(theirs[name], before[name]));
    expect(alike, 'These queries answer both organizations the same').toEqual([]);
  }, 120_000);

  describe('treats another organization\'s records like records that don\'t exist', () => {
    let own: Tenant;
    let other: Tenant;
    const ownEvents = () => db.auditLog.count({ where: { orgId: own.orgId, userId: own.registration.user.id } });

    beforeAll(async () => {
      // The numbers and codes of the other organization's records don't exist in this one.
      own = await createTenant('Alder', { price: 20, firstNumber: 101 });
      other = await createTenant('Birch', { price: 30, firstNumber: 500_001 });
    }, 120_000);

    it.each(Object.keys(cases))('%s', async (name) => {
      const isQuery = procedures[name]._def.type === 'query';
      const covered = new Set<string>();

      for (const build of inputsFor(name)) {
        const theirs = await build(other);
        const ours = await build(own);
        const theirRows = await rowsOf(other);
        const paths = identifiers(name).filter((path) => valueAt(ours, path) !== undefined);
        paths.forEach((path) => covered.add(path));
        const ownAnswer = isQuery ? await answer(own, name, ours) : undefined;

        // Each of the other organization's identifiers on its own, then its whole input.
        const attempts = paths.map((path) => ({ replaced: [path], input: replace(ours, [path], () => valueAt(theirs, path)) }));
        if (paths.length > 1) attempts.push({ replaced: paths, input: theirs });
        for (const { replaced, input } of attempts) {
          const what = `${name} with the other organization's ${replaced.join(', ')}`;
          const foreign = await answer(own, name, input);
          const missing = await answer(own, name, replace(ours, replaced, (path) =>
            Array.isArray(valueAt(ours, path)) ? [`no-such-${path}`] : `no-such-${path}`));

          expect(foreign, what).toEqual(missing);
          if (isQuery) expect(missing, `${name} ignores ${replaced.join(', ')}`).not.toEqual(ownAnswer);
          else expect(['NOT_FOUND', 'CONFLICT', 'BAD_REQUEST'], what).toContain(missing.code);
          expect(await rowsOf(other), what).toEqual(theirRows);
        }

        // With only its own records the same call works, so the refusals were about the records.
        // What it changes is on record in the organization's own audit log, with who made it.
        const eventsBefore = await ownEvents();
        await call(own, name, ours);
        expect(await rowsOf(other), `${name} with the organization's own records`).toEqual(theirRows);
        if (!isQuery) expect(await ownEvents(), `${name} leaves no audit event`).toBeGreaterThan(eventsBefore);
      }

      expect([...covered].sort(), `The case for ${name} must give each identifier a value`).toEqual(identifiers(name));
    }, 30_000);
  });
});
