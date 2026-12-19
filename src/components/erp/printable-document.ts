import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@/server/trpc/root';
import { centsToAmount, openBalanceCents } from './payment-allocation';
import { formatDate, formatInstantDate, formatMoney, formatNumber, formatPercent, valueAt } from './utils';

type Outputs = inferRouterOutputs<AppRouter>;
export type CompanyDetails = Outputs['admin']['organization']['companyDetails'];
type Quote = Outputs['sales']['quotes']['getByNumber'];
type Invoice = Outputs['sales']['invoices']['getByNumber'];
type CreditNote = Outputs['sales']['creditNotes']['getByNumber'];
type PurchaseOrder = NonNullable<Outputs['purchasing']['purchaseOrders']['getByNumber']>;

/** Tells readers why a document must not be taken for a valid one. */
interface Mark {
  label: string;
  text: string;
}

interface Party {
  label: string;
  name: string;
  address: string[];
  taxId?: string | null;
}

interface Line {
  sku: string;
  name: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  discount?: string;
  total: string;
}

/**
 * Everything a printed document shows, as text. The API records also hold ids, product costs and
 * the internal notes about customers and vendors; only what is picked here can be printed.
 */
export interface PrintableDocument {
  title: string;
  number: string;
  /** The sender as stored when the document was issued; without it, today's company details are printed. */
  company?: CompanyDetails;
  mark?: Mark;
  facts: Array<{ label: string; value: string }>;
  parties: Party[];
  lines: Line[];
  /** Purchase order lines have no discount. */
  hasDiscounts: boolean;
  totals: Array<{ label: string; value: string; strong?: boolean }>;
  /** The reader still has something to pay, so the company's payment instructions are printed. */
  payable: boolean;
  notes: string | null;
  /** The heading of the notes, if they are not just notes. */
  notesLabel?: string;
}

const quoteMarks: Partial<Record<Quote['status'], Mark>> = {
  DRAFT: { label: 'Draft', text: 'This quote has not been sent and may still change.' },
  REJECTED: { label: 'Rejected', text: 'This quote was rejected and is no longer valid.' },
  EXPIRED: { label: 'Expired', text: 'This quote is no longer valid.' },
};
const invoiceMarks: Partial<Record<Invoice['status'], Mark>> = {
  DRAFT: { label: 'Draft', text: 'This invoice has not been issued. Do not pay it.' },
  CANCELLED: { label: 'Cancelled', text: 'This invoice is not valid. Do not pay it.' },
};
const creditNoteMarks: Partial<Record<CreditNote['status'], Mark>> = {
  CANCELLED: { label: 'Cancelled', text: 'This credit note is not valid. It credits nothing.' },
};
const purchaseOrderMarks: Partial<Record<PurchaseOrder['status'], Mark>> = {
  DRAFT: { label: 'Draft', text: 'This order has not been placed. Do not deliver it.' },
  PENDING: { label: 'Not approved', text: 'This order is waiting for approval. Do not deliver it.' },
  CANCELLED: { label: 'Cancelled', text: 'This order is not valid. Do not deliver it.' },
};

function statusFact(status: string, labels: Record<string, string> = {}) {
  return { label: 'Status', value: labels[status] ?? status.charAt(0) + status.slice(1).toLowerCase() };
}

/** A stored address as printed lines: street; city, region and postal code; country. */
export function addressLines(address: unknown): string[] {
  const part = (name: string) => String(valueAt(address, name) ?? '').trim();
  const regionAndCode = [part('state'), part('zip')].filter(Boolean).join(' ');
  return [
    part('street'),
    [part('city'), regionAndCode].filter(Boolean).join(', '),
    part('country'),
  ].filter(Boolean);
}

/** The address forms preset the country, so a country alone means that no address was entered. */
function partyAddress(address: unknown): string[] {
  return ['street', 'city', 'state', 'zip'].some((name) => valueAt(address, name)) ? addressLines(address) : [];
}

interface ProductDetails {
  sku: string;
  name: string;
  unit: string;
}

/** A line of an issued document has its own product details; the others print the product as it is. */
function printableLine(
  line: {
    quantity: unknown;
    total: unknown;
    discount?: unknown;
    product: ProductDetails;
  } & { [Detail in keyof ProductDetails]?: string | null },
  unitPrice: unknown,
  currency: string
): Line {
  return {
    sku: line.sku ?? line.product.sku,
    name: line.name ?? line.product.name,
    quantity: formatNumber(line.quantity, 4),
    unit: line.unit ?? line.product.unit,
    unitPrice: formatMoney(unitPrice, currency, 4),
    discount: Number(line.discount ?? 0) > 0 ? formatPercent(line.discount) : undefined,
    total: formatMoney(line.total, currency),
  };
}

/** Who a sales document is for: as stored when it was issued, or else the customer as it is now. */
function customerParty(label: string, document: Pick<Quote, 'customer'> & { customerDetails?: unknown }): Party {
  const customer = (document.customerDetails ?? document.customer) as Pick<Quote['customer'], 'name' | 'billingAddress' | 'taxId'>;
  return { label, name: customer.name, address: partyAddress(customer.billingAddress), taxId: customer.taxId };
}

function documentTotals(
  document: { subtotal: unknown; taxRate: unknown; taxAmount: unknown; total: unknown; currency: string },
  totalLabel = 'Total'
) {
  const { currency } = document;
  return [
    { label: 'Subtotal', value: formatMoney(document.subtotal, currency) },
    { label: `Tax (${formatPercent(document.taxRate)})`, value: formatMoney(document.taxAmount, currency) },
    { label: `${totalLabel} (${currency})`, value: formatMoney(document.total, currency), strong: true },
  ];
}

export function printableQuote(quote: Quote): PrintableDocument {
  return {
    title: 'Quote',
    number: quote.quoteNumber,
    mark: quoteMarks[quote.status],
    facts: [
      { label: 'Quote date', value: formatInstantDate(quote.createdAt) },
      ...(quote.validUntil ? [{ label: 'Valid until', value: formatDate(quote.validUntil) }] : []),
      statusFact(quote.status, { CONVERTED: 'Ordered' }),
    ],
    parties: [customerParty('Quote for', quote)],
    lines: quote.lines.map((line) => printableLine(line, line.unitPrice, quote.currency)),
    hasDiscounts: true,
    totals: documentTotals(quote),
    payable: false,
    notes: quote.notes,
  };
}

export function printableInvoice(invoice: Invoice): PrintableDocument {
  const balanceCents = openBalanceCents(invoice);
  // A cancelled invoice asks for no money, whatever its total was.
  const cancelled = invoice.status === 'CANCELLED';
  return {
    title: 'Invoice',
    number: invoice.invoiceNumber,
    company: (invoice.companyDetails as CompanyDetails | null) ?? undefined,
    mark: invoiceMarks[invoice.status],
    facts: [
      { label: 'Invoice date', value: formatDate(invoice.issueDate) },
      { label: 'Due date', value: formatDate(invoice.dueDate) },
      statusFact(invoice.status, { PARTIAL: 'Partially paid', WRITTEN_OFF: 'Written off' }),
    ],
    parties: [customerParty('Bill to', invoice)],
    lines: invoice.lines.map((line) => printableLine(line, line.unitPrice, invoice.currency)),
    hasDiscounts: true,
    totals: [
      ...documentTotals(invoice),
      ...(cancelled ? [] : [
        { label: 'Paid', value: formatMoney(invoice.paidAmount, invoice.currency) },
        ...(Number(invoice.creditedAmount) > 0 ? [{ label: 'Credited', value: formatMoney(invoice.creditedAmount, invoice.currency) }] : []),
        ...(Number(invoice.writtenOffAmount) > 0 ? [{ label: 'Written off', value: formatMoney(invoice.writtenOffAmount, invoice.currency) }] : []),
        { label: `Balance due (${invoice.currency})`, value: formatMoney(centsToAmount(balanceCents), invoice.currency), strong: true },
      ]),
    ],
    payable: !cancelled && balanceCents > 0,
    notes: invoice.notes,
  };
}

export function printableCreditNote(creditNote: CreditNote): PrintableDocument {
  return {
    title: 'Credit note',
    number: creditNote.creditNoteNumber,
    company: creditNote.companyDetails as unknown as CompanyDetails,
    mark: creditNoteMarks[creditNote.status],
    facts: [
      { label: 'Credit note date', value: formatDate(creditNote.date) },
      { label: 'Corrects invoice', value: creditNote.invoice.invoiceNumber },
      { label: 'Invoice date', value: formatDate(creditNote.invoice.issueDate) },
      statusFact(creditNote.status),
    ],
    parties: [customerParty('Credit to', creditNote)],
    lines: creditNote.lines.map((line) => printableLine(line, line.unitPrice, creditNote.currency)),
    hasDiscounts: true,
    totals: documentTotals(creditNote, 'Total credited'),
    payable: false,
    notes: creditNote.reason,
    notesLabel: 'Reason',
  };
}

export function printablePurchaseOrder(order: PurchaseOrder): PrintableDocument {
  return {
    title: 'Purchase order',
    number: order.orderNumber,
    mark: purchaseOrderMarks[order.status],
    facts: [
      { label: 'Order date', value: formatInstantDate(order.createdAt) },
      ...(order.expectedDate ? [{ label: 'Expected date', value: formatDate(order.expectedDate) }] : []),
      statusFact(order.status, { PENDING: 'Waiting for approval', PARTIAL: 'Partially received' }),
    ],
    parties: [
      { label: 'Vendor', name: order.vendor.name, address: partyAddress(order.vendor.address), taxId: order.vendor.taxId },
      { label: 'Deliver to', name: order.warehouse.name, address: partyAddress(order.warehouse.address) },
    ],
    lines: [...order.lines]
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map((line) => printableLine(line, line.unitCost, order.currency)),
    hasDiscounts: false,
    totals: documentTotals(order),
    payable: false,
    notes: order.notes,
  };
}
