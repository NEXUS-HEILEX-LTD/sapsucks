import { csvRow } from '@/shared/csv';

/*
 * What can be imported from a spreadsheet, and with which columns. The page explains the columns and
 * makes the templates from this, and the server reads files with it.
 */

export interface ImportColumn {
  /** The field of the record, such as `billingAddress.street`. */
  field: string;
  /** The column name in the file. Capitals, spaces and punctuation don't matter. */
  label: string;
  required?: boolean;
  help?: string;
  /** The value in the example row of the template. */
  example: string;
}

export interface ImportKind {
  title: string;
  /** What one row is, and what several are. */
  noun: [one: string, many: string];
  description: string;
  /** Needed to create one of these records by hand, and so also to import them. */
  permission: string;
  /** Where the records are listed afterwards. */
  href: string;
  /** Introduces the sum of the amounts in the file, if it has any. */
  total?: string;
  /** The first one tells records apart, and its example gives away the row from the template. */
  columns: ImportColumn[];
}

const DATE = 'Like 2026-12-31.';
const AMOUNT = 'Like 1234.56: a point for decimals, nothing between thousands.';

const address = (field: string, prefix: string, example: [string, string, string, string, string]): ImportColumn[] =>
  ['Street', 'City', 'State', 'Postal code', 'Country'].map((part, index) => ({
    field: `${field}.${['street', 'city', 'state', 'zip', 'country'][index]}`,
    label: prefix ? `${prefix} ${part.toLowerCase()}` : part,
    example: example[index],
  }));

export const IMPORT_KINDS = {
  customers: {
    title: 'Customers',
    noun: ['customer', 'customers'],
    description: 'New customers with their contact details and addresses.',
    permission: 'sales.customers.create',
    href: '/sales/customers',
    columns: [
      { field: 'name', label: 'Name', required: true, example: 'Example Hotel' },
      { field: 'email', label: 'Email', example: 'accounts@hotel.example' },
      { field: 'phone', label: 'Phone', example: '+1 555 0100' },
      { field: 'taxId', label: 'Tax ID', example: 'US-123' },
      ...address('billingAddress', 'Billing', ['1 Pier Road', 'Portsmouth', 'NH', '03801', 'US']),
      ...address('shippingAddress', 'Shipping', ['2 Pier Road', 'Portsmouth', 'NH', '03801', 'US']),
      { field: 'notes', label: 'Notes', help: 'Internal, never printed.', example: 'Closed in January' },
    ],
  },
  vendors: {
    title: 'Vendors',
    noun: ['vendor', 'vendors'],
    description: 'New vendors with their codes, payment terms and contact details.',
    permission: 'purchasing.vendors.create',
    href: '/purchasing/vendors',
    columns: [
      { field: 'code', label: 'Code', required: true, help: 'A short code of your own, different for each vendor.', example: 'EXAMPLE' },
      { field: 'name', label: 'Name', required: true, example: 'Example Lighting' },
      { field: 'email', label: 'Email', example: 'sales@lighting.example' },
      { field: 'phone', label: 'Phone', example: '+1 555 0101' },
      { field: 'taxId', label: 'Tax ID', example: 'US-456' },
      { field: 'paymentTerms', label: 'Payment terms', example: 'Net 30' },
      ...address('address', '', ['3 Mill Lane', 'Dayton', 'OH', '45402', 'US']),
      { field: 'notes', label: 'Notes', help: 'Internal, never printed.', example: 'Orders by email' },
    ],
  },
  products: {
    title: 'Products',
    noun: ['product', 'products'],
    description: 'New products with their costs, and their prices in the default price list.',
    permission: 'inventory.products.create',
    href: '/inventory/products',
    columns: [
      { field: 'sku', label: 'SKU', required: true, help: 'The product’s own code, different for each product.', example: 'EXAMPLE-01' },
      { field: 'name', label: 'Name', required: true, example: 'Example lamp' },
      { field: 'unit', label: 'Unit', help: 'EA if empty.', example: 'EA' },
      { field: 'cost', label: 'Cost', help: `What one unit costs you. ${AMOUNT}`, example: '12.50' },
      { field: 'price', label: 'Price', help: 'What you sell one unit for. It goes into the default price list.', example: '29.90' },
      { field: 'reorderLevel', label: 'Reorder level', help: 'Low stock at this quantity or below.', example: '5' },
      { field: 'category', label: 'Category', example: 'Lamps' },
      { field: 'description', label: 'Description', example: 'Black, 40 cm' },
    ],
  },
  openingInvoices: {
    title: 'Open customer invoices',
    noun: ['open invoice', 'open invoices'],
    description: 'What your customers still owed you on the cut-over date, for moving here from another system. Choose that date under Finance → Opening balances first, and import or create the customers.',
    permission: 'finance.opening-balances.create',
    href: '/finance/opening-balances',
    total: 'with an open amount of',
    columns: [
      { field: 'customer', label: 'Customer', required: true, help: 'The name or the email address the customer has here.', example: 'Example Hotel' },
      { field: 'invoiceNumber', label: 'Invoice number', required: true, help: 'The number it had in your previous system.', example: '2041' },
      { field: 'issueDate', label: 'Invoice date', required: true, help: DATE, example: '2026-11-20' },
      { field: 'dueDate', label: 'Due date', required: true, help: DATE, example: '2026-12-20' },
      { field: 'amount', label: 'Open amount', required: true, help: `What was still to be paid, including tax. ${AMOUNT}`, example: '1200.50' },
    ],
  },
  openingBills: {
    title: 'Open vendor bills',
    noun: ['open bill', 'open bills'],
    description: 'What you still owed your vendors on the cut-over date, for moving here from another system. Choose that date under Finance → Opening balances first, and import or create the vendors.',
    permission: 'finance.opening-balances.create',
    href: '/finance/opening-balances',
    total: 'with an open amount of',
    columns: [
      { field: 'vendor', label: 'Vendor', required: true, help: 'The code or the name the vendor has here.', example: 'EXAMPLE' },
      { field: 'billNumber', label: 'Bill number', required: true, help: 'The number the vendor gave it.', example: 'EL-5001' },
      { field: 'issueDate', label: 'Bill date', required: true, help: DATE, example: '2026-12-01' },
      { field: 'dueDate', label: 'Due date', required: true, help: DATE, example: '2026-12-31' },
      { field: 'amount', label: 'Open amount', required: true, help: `What was still to be paid, including tax. ${AMOUNT}`, example: '800' },
    ],
  },
  openingStock: {
    title: 'Stock on hand',
    noun: ['stock entry', 'stock entries'],
    description: 'What you had in stock on the cut-over date and what it had cost, for moving here from another system. Choose that date under Finance → Opening balances first, and import or create the products.',
    permission: 'finance.opening-balances.create',
    href: '/finance/opening-balances',
    total: 'worth',
    columns: [
      { field: 'sku', label: 'SKU', required: true, help: 'The SKU the product has here.', example: 'EXAMPLE-01' },
      { field: 'warehouse', label: 'Warehouse', required: true, help: 'The code the warehouse has here.', example: 'MAIN' },
      { field: 'quantity', label: 'Quantity', required: true, example: '40' },
      { field: 'unitCost', label: 'Unit cost', required: true, help: `What one unit had cost you on average. ${AMOUNT}`, example: '12.50' },
    ],
  },
} as const satisfies Record<string, ImportKind>;

export type ImportKindName = keyof typeof IMPORT_KINDS;
export const importKinds: Record<ImportKindName, ImportKind> = IMPORT_KINDS;

export const MAX_IMPORT_ROWS = 5_000;
export const MAX_IMPORT_BYTES = 5_000_000;

/**
 * The browser sends a file in one request, and the proxy in front of the app accepts no more than
 * 1 MiB. So it packs the file first: this many characters may be left of it.
 */
export const MAX_PACKED_LENGTH = 1_000_000;
export const IMPORT_TOO_LARGE = 'This is too large to import at once. Split it into several files.';

/** An empty file with the column names and the example row, which spreadsheets open as a table. */
export function importTemplate(kind: ImportKind, separator: string): string {
  const rows = [kind.columns.map(({ label }) => label), kind.columns.map(({ example }) => example)];
  // Without the byte-order mark, Excel misreads accented letters.
  return `\uFEFF${rows.map((row) => csvRow(row, separator)).join('\r\n')}\r\n`;
}
