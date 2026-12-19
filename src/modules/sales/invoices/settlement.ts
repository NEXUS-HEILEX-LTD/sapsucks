import { sumDecimals, type Decimal } from '@/shared/money';

/** An issued invoice's total and what has been settled of it. */
export interface InvoiceAmounts {
  total: Decimal;
  paidAmount: Decimal;
  creditedAmount: Decimal;
}

export type SettledAmounts = Partial<Omit<InvoiceAmounts, 'total'>>;

/** What the customer still has to pay. */
export function openBalance(invoice: InvoiceAmounts): Decimal {
  return invoice.total.minus(sumDecimals([invoice.paidAmount, invoice.creditedAmount]));
}

/**
 * The status that the amounts of an issued invoice give it. "Paid" means that the customer paid all
 * that was left after credit notes; if credit notes left nothing to pay, the invoice is credited.
 * An open invoice past its due date becomes overdue with the next refresh (see automatic-statuses).
 */
export function settlementStatus(invoice: InvoiceAmounts): 'SENT' | 'PARTIAL' | 'PAID' | 'CREDITED' {
  const paid = invoice.paidAmount.greaterThan(0);
  if (openBalance(invoice).greaterThan(0)) return paid ? 'PARTIAL' : 'SENT';
  return !paid && invoice.creditedAmount.greaterThan(0) ? 'CREDITED' : 'PAID';
}

/** What to store when something settles an issued invoice, or no longer does: the new amounts and their status. */
export function settlement(invoice: InvoiceAmounts & { paidAt: Date | null }, changes: SettledAmounts) {
  const status = settlementStatus({ ...invoice, ...changes });
  return { ...changes, status, paidAt: status === 'PAID' ? invoice.paidAt ?? new Date() : null };
}
