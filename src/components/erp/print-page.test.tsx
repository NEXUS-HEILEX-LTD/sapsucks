/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
const auth = vi.hoisted(() => ({
  user: { id: 'user-1', role: 'OWNER', permissions: ['*'], mustChangePassword: false } as Record<string, unknown> | null,
  isAuthenticated: true,
  isLoading: false,
}));
const router = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

import { PrintCreditNotePage, PrintInvoicePage, PrintPurchaseOrderPage, PrintQuotePage } from './print-page';
import { PrintShell } from './print-shell';
import { configureFormatting } from './utils';

const preferences = { currency: 'USD', locale: 'en-US', timezone: 'America/Los_Angeles' };
const company = {
  name: 'Acme Industries',
  address: { street: '1 Main Street', city: 'Springfield', state: 'IL', zip: '62701', country: 'US' },
  taxId: 'US-123',
  email: 'billing@example.com',
  phone: '+1 555 0100',
  paymentInstructions: 'Example Bank\nAccount 42',
};
const noDetails = { address: null, taxId: null, email: null, phone: null, paymentInstructions: null };

// Every value starting with "secret" is internal and must never reach the paper.
const product = (sku: string, name: string, unit = 'EA') => ({
  id: 'secret-product-id', orgId: 'secret-org-id', sku, name, unit, cost: '4.4321', reorderLevel: '7.7777',
  category: 'secret category', description: 'secret description',
});
const customer = {
  id: 'secret-customer-id', orgId: 'secret-org-id', name: 'Northwind', email: 'ap@northwind.test', taxId: 'NW-9',
  billingAddress: { street: '2 Harbor Road', city: 'Portland', state: 'OR', zip: '97201', country: 'US' },
  shippingAddress: { street: 'secret dock' }, notes: 'secret customer notes', priceListId: 'secret-list-id',
};
const salesLines = [
  { id: 'secret-line-1', productId: 'secret-product-id', quantity: '2.5000', unitPrice: '10.3333', discount: '12.50', total: '22.6000', product: product('W-1', 'Widget') },
  { id: 'secret-line-2', productId: 'secret-product-id', quantity: '1000.0000', unitPrice: '1.0000', discount: '0.00', total: '1000.0000', product: product('S-2', 'Installation', 'HR') },
];
const quote = {
  id: 'secret-quote-id', orgId: 'secret-org-id', customerId: 'secret-customer-id', quoteNumber: 'QT-000003', status: 'SENT',
  // Still December 18 in Los Angeles.
  createdAt: new Date('2026-12-19T05:00:00.000Z'), validUntil: new Date('2027-01-15T00:00:00.000Z'),
  currency: 'USD', subtotal: '1022.6000', taxRate: '8.8750', taxAmount: '90.7600', total: '1113.3600',
  notes: 'Prices hold for 30 days.', customer, lines: salesLines,
};
const invoice = {
  id: 'secret-invoice-id', orgId: 'secret-org-id', customerId: 'secret-customer-id', orderId: 'secret-order-id',
  invoiceNumber: 'INV-000012', status: 'PARTIAL',
  issueDate: new Date('2026-12-19T00:00:00.000Z'), dueDate: new Date('2027-01-18T00:00:00.000Z'),
  currency: 'USD', subtotal: '1022.6000', taxRate: '8.8750', taxAmount: '90.7600', total: '1113.3600', paidAmount: '100.1000',
  notes: 'Thank you.\nSee you soon.', customer, lines: salesLines,
  order: { id: 'secret-order-id', notes: 'secret order notes' },
  arEntries: [{ id: 'secret-entry-id' }],
  paymentApplications: [{ id: 'secret-application-id', payment: { notes: 'secret payment notes' } }],
};
const creditNote = {
  id: 'secret-note-id', orgId: 'secret-org-id', customerId: 'secret-customer-id', invoiceId: 'secret-invoice-id',
  creditNoteNumber: 'CN-000004', status: 'ISSUED', date: new Date('2026-12-28T00:00:00.000Z'), reason: 'Damaged in transport',
  currency: 'USD', subtotal: '9.0400', taxRate: '8.8750', taxAmount: '0.8000', total: '9.8400', returnedCost: '4.4300',
  companyDetails: company, customerDetails: { name: 'Northwind', billingAddress: { street: '2 Harbor Road', city: 'Portland', state: 'OR', zip: '97201', country: 'US' }, taxId: 'NW-9' },
  customer: { ...customer, name: 'secret new name' }, creator: { name: 'secret colleague' },
  invoice: { id: 'secret-invoice-id', invoiceNumber: 'INV-000012', issueDate: new Date('2026-12-19T00:00:00.000Z') },
  lines: [{
    id: 'secret-line-1', sku: 'W-1', name: 'Widget', unit: 'EA', quantity: '1.0000', unitPrice: '10.3333', discount: '12.50', total: '9.0400',
    unitCost: '4.4321', productCostBefore: '7.7777', warehouse: { name: 'secret warehouse' }, product: product('secret-sku', 'secret product'),
  }],
};
const purchaseOrder = {
  id: 'secret-order-id', orgId: 'secret-org-id', vendorId: 'secret-vendor-id', warehouseId: 'secret-warehouse-id',
  orderNumber: 'PO-000007', status: 'SENT', createdAt: new Date('2026-12-19T05:00:00.000Z'), expectedDate: new Date('2026-12-31T00:00:00.000Z'),
  currency: 'USD', subtotal: '46.0000', taxRate: '0.0000', taxAmount: '0.0000', total: '46.0000', notes: 'Ring the bell.',
  vendor: {
    id: 'secret-vendor-id', code: 'secret-vendor-code', name: 'Supply Co.', taxId: 'V-55', notes: 'secret vendor notes',
    address: { street: '3 Mill Lane', city: 'Dayton', state: 'OH', zip: '45402', country: 'US' },
  },
  warehouse: { id: 'secret-warehouse-id', code: 'secret-warehouse-code', name: 'Main Warehouse', address: { street: '4 Depot Road', city: 'Reno', state: 'NV', zip: '89501' } },
  // The API does not sort these.
  lines: [
    { id: 'secret-line-2', lineNumber: 2, quantity: '4.0000', quantityReceived: '3.3333', quantityBilled: '2.2222', unitCost: '1.5000', total: '6.0000', product: product('B-2', 'Bracket') },
    { id: 'secret-line-1', lineNumber: 1, quantity: '5.0000', quantityReceived: '3.3333', quantityBilled: '2.2222', unitCost: '8.0000', total: '40.0000', product: product('W-1', 'Widget') },
  ],
};

const pages = {
  quote: { path: 'sales.quotes.getByNumber', page: () => <PrintQuotePage number="QT-000003" />, record: quote },
  invoice: { path: 'sales.invoices.getByNumber', page: () => <PrintInvoicePage number="INV-000012" />, record: invoice },
  'credit note': { path: 'sales.creditNotes.getByNumber', page: () => <PrintCreditNotePage number="CN-000004" />, record: creditNote },
  'purchase order': { path: 'purchasing.purchaseOrders.getByNumber', page: () => <PrintPurchaseOrderPage number="PO-000007" />, record: purchaseOrder },
};
type Kind = keyof typeof pages;
const kinds = Object.keys(pages) as Kind[];
const NUMBERS: Record<Kind, string> = { quote: 'QT-000003', invoice: 'INV-000012', 'credit note': 'CN-000004', 'purchase order': 'PO-000007' };

const failure = (code: string, message: string, refetch = vi.fn()) =>
  ({ data: undefined, error: { message, data: { code } }, isLoading: false, isFetching: false, refetch });
const loading = { data: undefined, error: null, isLoading: true, isFetching: true, refetch: vi.fn() };

/** Renders a print page with the given changes to its record, the company details or whole results. */
function show(kind: Kind, changes: { record?: Record<string, unknown>; company?: Record<string, unknown>; results?: Record<string, unknown> } = {}) {
  const { path, page, record } = pages[kind];
  trpcCalls.query.mockImplementation((called: string) => {
    if (changes.results && called in changes.results) return changes.results[called];
    if (called === 'auth.preferences') return queryResult(preferences);
    if (called === 'admin.organization.companyDetails') return queryResult({ ...company, ...changes.company });
    return called === path ? queryResult({ ...record, ...changes.record }) : failure('INTERNAL_SERVER_ERROR', `Unexpected call to ${called}`);
  });
  return render(page());
}

/** The document itself, as opposed to the buttons and hints shown on screen only. */
const sheet = () => screen.getByRole('article');
const printButton = () => screen.getByRole('button', { name: 'Print or save as PDF' }) as HTMLButtonElement;

/** The text of a block, one entry per line of the page. */
const textOf = (element: Element) => [...element.querySelectorAll('p')].map((line) => line.textContent);
const party = (label: string) => textOf(within(sheet()).getByText(label).parentElement!);
const pairs = (list: Element) => [...list.querySelectorAll('dt')].map((term) => [term.textContent, term.nextElementSibling?.textContent]);
const facts = () => pairs(sheet().querySelectorAll('dl')[0]);
const totals = () => pairs(within(sheet()).getByRole('region', { name: 'Totals' }));
const table = () => within(sheet()).getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent));

beforeEach(() => {
  auth.user = { id: 'user-1', role: 'OWNER', permissions: ['*'], mustChangePassword: false };
  auth.isAuthenticated = true;
  router.replace.mockReset();
  trpcCalls.query.mockReset();
  configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
});
afterEach(() => {
  configureFormatting({});
  vi.restoreAllMocks();
});

describe('printed documents', () => {
  it('prints an invoice with everything its reader needs to pay it', () => {
    show('invoice');

    expect(within(sheet()).getByRole('heading', { level: 1 }).textContent).toBe('Invoice INV-000012');
    expect(party('Acme Industries')).toEqual([
      'Acme Industries', '1 Main Street', 'Springfield, IL 62701', 'US', 'Tax ID: US-123', 'billing@example.com', '+1 555 0100',
    ]);
    expect(party('Bill to')).toEqual(['Northwind', '2 Harbor Road', 'Portland, OR 97201', 'US', 'Tax ID: NW-9']);
    expect(facts()).toEqual([
      ['Invoice date', 'Dec 19, 2026'],
      ['Due date', 'Jan 18, 2027'],
      ['Status', 'Partially paid'],
    ]);
    expect(table()).toEqual([
      ['SKU', 'Item', 'Quantity', 'Unit', 'Unit price', 'Discount', 'Total'],
      ['W-1', 'Widget', '2.5', 'EA', '$10.3333', '12.5%', '$22.60'],
      ['S-2', 'Installation', '1,000', 'HR', '$1.00', '—', '$1,000.00'],
    ]);
    expect(totals()).toEqual([
      ['Subtotal', '$1,022.60'],
      ['Tax (8.875%)', '$90.76'],
      ['Total (USD)', '$1,113.36'],
      ['Paid', '$100.10'],
      ['Balance due (USD)', '$1,013.26'],
    ]);
    expect(party('Payment instructions')).toEqual(['Example Bank\nAccount 42']);
    expect(party('Notes')).toEqual(['Thank you.\nSee you soon.']);
  });

  it('prints an issued invoice with the details it was issued with', () => {
    show('invoice', {
      record: {
        companyDetails: { ...noDetails, name: 'Acme Workshop', address: { street: '5 Old Street', city: 'Salem' }, taxId: 'US-9', paymentInstructions: 'Old Bank' },
        customerDetails: { name: 'Northwind Traders', billingAddress: { street: '6 Old Road', city: 'Eugene' }, taxId: null },
        lines: [{ ...salesLines[0], sku: 'OLD-1', name: 'Old widget', unit: 'PCS' }],
      },
    });

    expect(party('Acme Workshop')).toEqual(['Acme Workshop', '5 Old Street', 'Salem', 'Tax ID: US-9']);
    expect(party('Bill to')).toEqual(['Northwind Traders', '6 Old Road', 'Eugene']);
    expect(table()[1]).toEqual(['OLD-1', 'Old widget', '2.5', 'PCS', '$10.3333', '12.5%', '$22.60']);
    expect(party('Payment instructions')).toEqual(['Old Bank']);
    expect(sheet().textContent).not.toMatch(/Acme Industries|Harbor Road|NW-9|Example Bank/);
  });

  it('prints what was credited of an invoice and what is left to pay', () => {
    show('invoice', { record: { creditedAmount: '13.2600' } });

    expect(totals().slice(2)).toEqual([
      ['Total (USD)', '$1,113.36'], ['Paid', '$100.10'], ['Credited', '$13.26'], ['Balance due (USD)', '$1,000.00'],
    ]);
    expect(party('Payment instructions')).toEqual(['Example Bank\nAccount 42']);
  });

  it('asks for nothing on an invoice that was credited in full', () => {
    show('invoice', { record: { status: 'CREDITED', paidAmount: '0.0000', creditedAmount: '1113.3600' } });

    expect(facts().at(-1)).toEqual(['Status', 'Credited']);
    expect(totals().at(-1)).toEqual(['Balance due (USD)', '$0.00']);
    expect(within(sheet()).queryByText('Payment instructions')).toBeNull();
  });

  it('prints what was written off, so that the balance adds up', () => {
    show('invoice', { record: { status: 'WRITTEN_OFF', creditedAmount: '13.2600', writtenOffAmount: '1000.0000' } });

    expect(facts().at(-1)).toEqual(['Status', 'Written off']);
    expect(totals().slice(3)).toEqual([
      ['Paid', '$100.10'], ['Credited', '$13.26'], ['Written off', '$1,000.00'], ['Balance due (USD)', '$0.00'],
    ]);
  });

  it('prints a credit note that names the invoice it corrects', () => {
    show('credit note');

    expect(within(sheet()).getByRole('heading', { level: 1 }).textContent).toBe('Credit note CN-000004');
    expect(party('Acme Industries')).toContain('Tax ID: US-123');
    expect(party('Credit to')).toEqual(['Northwind', '2 Harbor Road', 'Portland, OR 97201', 'US', 'Tax ID: NW-9']);
    expect(facts()).toEqual([
      ['Credit note date', 'Dec 28, 2026'],
      ['Corrects invoice', 'INV-000012'],
      ['Invoice date', 'Dec 19, 2026'],
      ['Status', 'Issued'],
    ]);
    expect(table()).toEqual([
      ['SKU', 'Item', 'Quantity', 'Unit', 'Unit price', 'Discount', 'Total'],
      ['W-1', 'Widget', '1', 'EA', '$10.3333', '12.5%', '$9.04'],
    ]);
    expect(totals()).toEqual([['Subtotal', '$9.04'], ['Tax (8.875%)', '$0.80'], ['Total credited (USD)', '$9.84']]);
    expect(party('Reason')).toEqual(['Damaged in transport']);
    expect(within(sheet()).queryByText('Payment instructions')).toBeNull();
  });

  it('prints a quote with its validity, and nothing about paying it', () => {
    show('quote');

    expect(within(sheet()).getByRole('heading', { level: 1 }).textContent).toBe('Quote QT-000003');
    expect(party('Quote for')).toEqual(['Northwind', '2 Harbor Road', 'Portland, OR 97201', 'US', 'Tax ID: NW-9']);
    expect(facts()).toEqual([
      ['Quote date', 'Dec 18, 2026'],
      ['Valid until', 'Jan 15, 2027'],
      ['Status', 'Sent'],
    ]);
    expect(totals().map(([label]) => label)).toEqual(['Subtotal', 'Tax (8.875%)', 'Total (USD)']);
    expect(within(sheet()).queryByText('Payment instructions')).toBeNull();
    expect(party('Notes')).toEqual(['Prices hold for 30 days.']);
  });

  it('prints a purchase order with its lines in order and where to deliver them', () => {
    show('purchase order');

    expect(within(sheet()).getByRole('heading', { level: 1 }).textContent).toBe('Purchase order PO-000007');
    expect(party('Vendor')).toEqual(['Supply Co.', '3 Mill Lane', 'Dayton, OH 45402', 'US', 'Tax ID: V-55']);
    expect(party('Deliver to')).toEqual(['Main Warehouse', '4 Depot Road', 'Reno, NV 89501']);
    expect(facts()).toEqual([
      ['Order date', 'Dec 18, 2026'],
      ['Expected date', 'Dec 31, 2026'],
      ['Status', 'Sent'],
    ]);
    expect(table()).toEqual([
      ['SKU', 'Item', 'Quantity', 'Unit', 'Unit price', 'Total'],
      ['W-1', 'Widget', '5', 'EA', '$8.00', '$40.00'],
      ['B-2', 'Bracket', '4', 'EA', '$1.50', '$6.00'],
    ]);
    expect(totals()).toEqual([['Subtotal', '$46.00'], ['Tax (0%)', '$0.00'], ['Total (USD)', '$46.00']]);
    expect(within(sheet()).queryByText('Payment instructions')).toBeNull();
  });

  it.each(kinds)('never puts ids, costs, received quantities or internal notes of a %s in the page', (kind) => {
    const { container } = show(kind);

    expect(sheet()).toBeTruthy();
    for (const internal of ['secret', '4.43', '7.77', '3.33', '2.22']) expect(container.innerHTML).not.toContain(internal);
  });

  it('leaves out details, dates and notes that are not set', () => {
    show('quote', {
      company: noDetails,
      record: { validUntil: null, notes: ' ', customer: { ...customer, billingAddress: null, taxId: null } },
    });

    expect(party('Acme Industries')).toEqual(['Acme Industries']);
    expect(party('Quote for')).toEqual(['Northwind']);
    expect(facts().map(([label]) => label)).toEqual(['Quote date', 'Status']);
    expect(within(sheet()).queryByText('Notes')).toBeNull();
  });

  // The address forms start with the country filled in, so this is stored when no address is entered.
  it.each([
    ['quote', { customer: { ...customer, billingAddress: { country: 'US' } } }, 'Quote for', ['Northwind', 'Tax ID: NW-9']],
    ['purchase order', { vendor: { ...purchaseOrder.vendor, address: { country: 'US' } } }, 'Vendor', ['Supply Co.', 'Tax ID: V-55']],
    ['purchase order', { warehouse: { ...purchaseOrder.warehouse, address: { country: 'US' } } }, 'Deliver to', ['Main Warehouse']],
  ] as const)('does not print a preset country as the address on a %s', (kind, record, label, printed) => {
    show(kind, { record });

    expect(party(label)).toEqual(printed);
  });

  it('uses the locale, currency and time zone of the organization', () => {
    const results = { 'auth.preferences': queryResult({ currency: 'EUR', locale: 'de-DE', timezone: 'Asia/Tokyo' }) };
    trpcCalls.query.mockImplementation((path: string) =>
      path === 'auth.preferences' ? results[path]
        : queryResult(path === 'admin.organization.companyDetails' ? company : { ...quote, currency: 'EUR', createdAt: new Date('2026-12-19T16:00:00.000Z') }));
    render(<PrintShell><PrintQuotePage number="QT-000003" /></PrintShell>);

    const spaces = (value?: string | null) => value?.replace(/\s/g, ' ');
    // 16:00 UTC is already the next day in Tokyo; the calendar date stays as chosen.
    expect(facts().slice(0, 2)).toEqual([['Quote date', '20.12.2026'], ['Valid until', '15.01.2027']]);
    expect(table()[1].map(spaces)).toEqual(['W-1', 'Widget', '2,5', 'EA', '10,3333 €', '12,5 %', '22,60 €']);
    expect(totals().map(([label, value]) => [spaces(label), spaces(value)])).toEqual([
      ['Subtotal', '1.022,60 €'], ['Tax (8,875 %)', '90,76 €'], ['Total (EUR)', '1.113,36 €'],
    ]);
  });

  it('is built without the elements that the app hides when printing', () => {
    for (const kind of kinds) {
      const { unmount } = show(kind);
      expect(sheet().querySelectorAll('header, aside, button')).toHaveLength(0);
      unmount();
    }
  });

  it('can continue on further pages without splitting a line, the headings or the totals', () => {
    show('invoice');
    const list = within(sheet()).getByRole('table') as HTMLTableElement;

    // Browsers repeat a table head that they cannot split.
    expect(list.tHead!.querySelectorAll('th')).toHaveLength(7);
    const unsplit = [list.tHead!, ...list.tBodies[0].rows, within(sheet()).getByRole('region', { name: 'Totals' }).parentElement!];
    for (const block of unsplit) expect(block.className).toContain('break-inside-avoid');
    // A box that scrolls is cut off at the end of the page, so none may scroll on paper.
    for (const box of sheet().querySelectorAll('[class*="overflow-x-auto"]')) expect(box.className).toContain('print:overflow-visible');
  });
});

describe('marks on documents that are not valid', () => {
  afterEach(() => { document.title = ''; });

  it.each([
    ['quote', 'DRAFT', 'Draft'],
    ['quote', 'REJECTED', 'Rejected'],
    ['quote', 'EXPIRED', 'Expired'],
    ['invoice', 'DRAFT', 'Draft'],
    ['invoice', 'CANCELLED', 'Cancelled'],
    ['credit note', 'CANCELLED', 'Cancelled'],
    ['purchase order', 'DRAFT', 'Draft'],
    ['purchase order', 'PENDING', 'Not approved'],
    ['purchase order', 'CANCELLED', 'Cancelled'],
  ] as const)('marks a %s with status %s at the top, down every page and in the file name', (kind, status, label) => {
    show(kind, { record: { status, paidAmount: '0' } });

    const banner = within(sheet()).getAllByText(label)[0];
    expect(sheet().firstElementChild!.contains(banner)).toBe(true);
    expect(decodeURIComponent(sheet().style.backgroundImage)).toContain(`>${label.toUpperCase()}</text>`);
    expect(sheet().style.backgroundRepeat).toBe('repeat-y');
    expect(document.title).toBe(`${NUMBERS[kind]} ${label.toUpperCase()}`);
  });

  it.each([
    ['quote', ['SENT', 'ACCEPTED', 'CONVERTED']],
    ['invoice', ['SENT', 'PARTIAL', 'PAID', 'CREDITED', 'WRITTEN_OFF', 'OVERDUE']],
    ['credit note', ['ISSUED']],
    ['purchase order', ['APPROVED', 'SENT', 'PARTIAL', 'RECEIVED']],
  ] as const)('leaves a valid %s unmarked', (kind, statuses) => {
    for (const status of statuses) {
      const { unmount } = show(kind, { record: { status } });
      expect(sheet().style.backgroundImage).toBe('');
      expect(document.title).toBe(NUMBERS[kind]);
      unmount();
    }
  });

  it('asks for no money on a cancelled invoice', () => {
    show('invoice', { record: { status: 'CANCELLED', paidAmount: '0.0000' } });

    expect(totals().map(([label]) => label)).toEqual(['Subtotal', 'Tax (8.875%)', 'Total (USD)']);
    expect(within(sheet()).queryByText('Payment instructions')).toBeNull();
  });

  it('leaves payment instructions off an invoice that is paid', () => {
    show('invoice', { record: { status: 'PAID', paidAmount: '1113.3600' } });

    expect(totals().at(-1)).toEqual(['Balance due (USD)', '$0.00']);
    expect(within(sheet()).queryByText('Payment instructions')).toBeNull();
  });
});

describe('the print page around the document', () => {
  it('opens the print dialog of the browser', () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    show('invoice');

    fireEvent.click(printButton());

    expect(print).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('names the page after the document, for the file name of the PDF, until it is left', () => {
    document.title = 'SAPSucks';
    const { unmount } = show('invoice');
    expect(document.title).toBe('INV-000012');

    unmount();
    expect(document.title).toBe('SAPSucks');
  });

  it.each(kinds)('asks the API for the %s by its number, so its address holds no id', (kind) => {
    show(kind);

    const input = {
      quote: { quoteNumber: 'QT-000003' }, invoice: { invoiceNumber: 'INV-000012' }, 'credit note': { creditNoteNumber: 'CN-000004' },
      'purchase order': { orderNumber: 'PO-000007' },
    }[kind];
    expect(trpcCalls.query).toHaveBeenCalledWith(pages[kind].path, input, expect.anything());
  });

  it.each(['sales.invoices.getByNumber', 'admin.organization.companyDetails'])('cannot print before %s has loaded', (path) => {
    show('invoice', { results: { [path]: loading } });

    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByLabelText('Loading records')).toBeTruthy();
    expect(printButton().disabled).toBe(true);
  });

  it.each([
    ['quote', failure('NOT_FOUND', 'Quote not found'), 'Quote QT-000003 was not found'],
    ['invoice', failure('NOT_FOUND', 'Invoice not found'), 'Invoice INV-000012 was not found'],
    ['credit note', failure('NOT_FOUND', 'Credit note not found'), 'Credit note CN-000004 was not found'],
    // The purchase order API answers null instead of failing.
    ['purchase order', queryResult(null), 'Purchase order PO-000007 was not found'],
  ] as const)('says when the %s does not exist', (kind, result, title) => {
    show(kind, { results: { [pages[kind].path]: result } });

    expect(within(screen.getByRole('alert')).getByRole('heading').textContent).toBe(title);
    expect(screen.queryByRole('article')).toBeNull();
    expect(printButton().disabled).toBe(true);
  });

  // Its number is taken by the invoice that the previous system issued, with lines and tax that are not here.
  it('refuses to print an opening invoice, and says where its copy is', () => {
    show('invoice', { record: { openingDate: new Date('2026-11-30T00:00:00.000Z'), orderId: null, order: null, lines: [] } });

    expect(within(screen.getByRole('alert')).getByRole('heading').textContent).toBe('Invoice INV-000012 cannot be printed here');
    expect(screen.getByRole('alert').textContent).toContain('issued by your previous system');
    expect(screen.queryByRole('article')).toBeNull();
    expect(printButton().disabled).toBe(true);
    expect(document.title).not.toContain('INV-000012');
  });

  it.each(kinds)('says when the reader has no access to %ss', (kind) => {
    show(kind, { results: { [pages[kind].path]: failure('FORBIDDEN', 'Insufficient permissions') } });

    expect(screen.getByRole('alert').textContent).toContain(`You cannot open this ${kind}`);
    expect(screen.getByRole('alert').textContent).toContain(`no access to ${kind}s`);
    expect(printButton().disabled).toBe(true);
  });

  // Printed without these, a document would lack its sender or show dates of another time zone.
  it.each(['sales.invoices.getByNumber', 'admin.organization.companyDetails', 'auth.preferences'])('offers to try again when %s fails', (path) => {
    const failed = failure('INTERNAL_SERVER_ERROR', 'Internal server error');
    show('invoice', { results: { [path]: failed } });

    expect(screen.getByRole('alert').textContent).toContain('Internal server error');
    expect(screen.queryByRole('article')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(failed.refetch).toHaveBeenCalled();
  });

  it('tells people who can change settings, on screen only, where to enter missing company details', () => {
    show('invoice', { company: noDetails });

    const link = screen.getByRole('link', { name: 'Organization settings' });
    expect(link.getAttribute('href')).toBe('/administration/organization');
    expect(link.closest('p')!.className).toContain('print:hidden');
    expect(sheet().contains(link)).toBe(false);
  });

  it('says that entering company details does not change an invoice issued without them', () => {
    show('invoice', { record: { companyDetails: { ...noDetails, name: 'Acme Industries' } } });

    const hint = screen.getByRole('link', { name: 'Organization settings' }).closest('p')!;
    expect(hint.textContent).toContain('This invoice was issued without company details, and an issued invoice does not change.');
    expect(hint.className).toContain('print:hidden');
  });

  it('gives that hint neither to other people nor once a detail is set', () => {
    auth.user = { id: 'user-2', role: 'ACCOUNTANT', permissions: ['sales.invoices.read'] };
    const { unmount } = show('invoice', { company: noDetails });
    expect(sheet()).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Organization settings' })).toBeNull();
    unmount();

    auth.user = { id: 'user-1', role: 'OWNER', permissions: ['*'] };
    show('invoice', { company: { ...noDetails, phone: '+1 555 0100' } });
    expect(screen.queryByRole('link', { name: 'Organization settings' })).toBeNull();
  });
});

describe('PrintShell', () => {
  it('shows the page without the navigation of the app', () => {
    trpcCalls.query.mockReturnValue(queryResult(preferences));
    render(<PrintShell><p>Printable</p></PrintShell>);

    expect(screen.getByText('Printable')).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([
    ['sign in', null, false, '/login'],
    ['replace a temporary password', { id: 'user-1', permissions: [], mustChangePassword: true }, true, '/change-password'],
  ] as const)('sends people to %s first', (_step, user, isAuthenticated, destination) => {
    auth.user = user;
    auth.isAuthenticated = isAuthenticated;
    render(<PrintShell><p>Printable</p></PrintShell>);

    expect(screen.queryByText('Printable')).toBeNull();
    expect(router.replace).toHaveBeenCalledWith(destination);
    expect(trpcCalls.query).not.toHaveBeenCalled();
  });
});
