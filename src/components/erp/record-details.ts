import { describeAction, describeCode } from './labels';
import { addressLines } from './printable-document';
import type { ColumnConfig } from './types';
import { formatDate, formatMoney, formatNumber, formatPercent, humanize } from './utils';

/* eslint-disable @typescript-eslint/no-explicit-any -- records of every kind are shown the same way */
type AnyRecord = Record<string, any>;

export interface Detail {
  label: string;
  text: string;
  /** Shown as a colored status label. */
  status?: boolean;
}

/** Fields, and related records, whose name is not what people would call them. */
const LABELS: Record<string, string> = {
  creator: 'Created by',
  canceller: 'Cancelled by',
  receiver: 'Received by',
  reversalOf: 'Reverses',
  invoice: 'Invoice',
  openingDate: 'Opening balance on',
};
// What an issued document prints about the company and the customer is for its print page.
const HIDDEN = ['id', 'orgId', 'passwordHash', 'lines', 'companyDetails', 'customerDetails'];
/** Left out when empty, because most records have none. */
const ONLY_IF_SET = ['openingDate', 'order'];
/** An opening invoice or bill is one amount: its tax was recorded in the company's previous system. */
const NOT_ON_OPENING_BALANCES = ['subtotal', 'taxAmount', 'taxRate'];
const CODES = ['type', 'method', 'reason', 'referenceType', 'entityType'];
const AMOUNTS = ['total', 'subtotal', 'cost', 'returnedCost', 'balance', 'totalDebits', 'totalCredits'];
// Most invoices are never corrected.
const HIDDEN_IF_ZERO = ['creditedAmount', 'writtenOffAmount'];

/** Database ids mean nothing to people. What they point to is shown by its name or number instead. */
const isInternalId = (value: unknown) => typeof value === 'string' && /^c[a-z0-9]{24}$/.test(value);

/** What a related record goes by, or null for anything else. */
function relatedName(value: AnyRecord): string | null {
  const name = value.name ?? value.orderNumber ?? value.quoteNumber ?? value.invoiceNumber ??
    value.billNumber ?? value.journalNumber;
  if (!name) return null;
  // Accounts are known by their code as much as by their name.
  return value.code && value.type ? `${value.code} ${name}` : String(name);
}

/**
 * Calendar dates (shown in a 'date' column, or named like dueDate or cancelledOn) are shown as their
 * day; other dates are instants, shown with their time in the organization's time zone.
 */
function dateText(key: string, value: unknown, columns: ColumnConfig[]): string {
  const calendar = columns.some((column) => column.key === key && column.format === 'date') ||
    (key.toLowerCase().includes('date') && !key.endsWith('At')) || key.endsWith('On');
  return formatDate(value, !calendar);
}

function fieldText(key: string, value: unknown, currency: string, columns: ColumnConfig[]): string {
  if (value === null || value === undefined || value === '') return '—';
  if (value instanceof Date || key.toLowerCase().includes('date') || key.endsWith('At')) return dateText(key, value, columns);
  if (key.toLowerCase().includes('amount') || AMOUNTS.includes(key)) return formatMoney(value, currency);
  if (key === 'taxRate') return formatPercent(value);
  if (key === 'action') return describeAction(value);
  if (CODES.includes(key)) return describeCode(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

/** The values an audit event recorded, one per line. */
function auditedValues(values: unknown): string {
  if (!values || typeof values !== 'object') return '';
  return Object.entries(values)
    .filter(([, value]) => !isInternalId(value))
    .map(([key, value]) => `${humanize(key)}: ${value !== null && typeof value === 'object' ? JSON.stringify(value) : value ?? '—'}`)
    .join('\n');
}

/** What the detail panel lists about a record: first the records it belongs to, then its own fields. */
export function recordDetails(record: AnyRecord, currency: string, columns: ColumnConfig[]): Detail[] {
  const related: Detail[] = [];
  const own: Detail[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (HIDDEN.includes(key) || isInternalId(value) || Array.isArray(value)) continue;
    if (!value && ONLY_IF_SET.includes(key)) continue;
    if (record.openingDate && NOT_ON_OPENING_BALANCES.includes(key)) continue;
    const label = LABELS[key] ?? humanize(key);
    if (key === 'oldValues' || key === 'newValues') {
      const text = auditedValues(value);
      if (text) own.push({ label: key === 'oldValues' ? 'Before' : 'After', text });
      continue;
    }
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const name = relatedName(value);
      if (name) related.push({ label, text: name });
      else if (key.toLowerCase().endsWith('address')) {
        const address = addressLines(value).join(', ');
        if (address) own.push({ label, text: address });
      }
      continue;
    }
    // A link to a record that isn't there, such as the quote of an order entered directly.
    if (!value && key.endsWith('Id') && key !== 'taxId') continue;
    if (HIDDEN_IF_ZERO.includes(key) && Number(value) === 0) continue;
    own.push({ label, text: fieldText(key, value, currency, columns), status: key === 'status' });
  }
  return [...related, ...own];
}

/** The figures of one line of a document: what was ordered, received, counted or posted. */
export function lineFigures(line: AnyRecord, currency: string): string {
  const price = line.unitPrice ?? line.unitCost;
  if (Number(line.debit) > 0) return `Debit ${formatMoney(line.debit, currency)}`;
  if (Number(line.credit) > 0) return `Credit ${formatMoney(line.credit, currency)}`;
  if (line.newQty !== undefined) return `${formatNumber(line.oldQty, 4)} counted as ${formatNumber(line.newQty, 4)}`;
  const quantity = line.quantity ?? line.quantityReceived;
  if (quantity === undefined) return '';
  return [
    price === undefined ? formatNumber(quantity, 4) : `${formatNumber(quantity, 4)} × ${formatMoney(price, currency, 4)}`,
    Number(line.creditedQuantity) > 0 && `${formatNumber(line.creditedQuantity, 4)} credited`,
    line.warehouse?.name && `back into ${line.warehouse.name}`,
  ].filter(Boolean).join(' · ');
}
