import { calendarDay, isoDay, laterDay } from '@/shared/business-date';
import { businessDateFor, type TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { openBalance, settlement, type InvoiceAmounts, type SettledAmounts } from './settlement';

/**
 * The day something corrects an invoice: today, unless another day since the invoice is chosen. An
 * opening invoice is only in the books from the cut-over date on, however old it is.
 */
export async function correctionDate(
  tx: TransactionClient,
  orgId: string,
  { issueDate, openingDate }: { issueDate: Date; openingDate: Date | null },
  chosen?: Date
): Promise<Date> {
  const first = calendarDay(openingDate ?? issueDate);
  const today = laterDay(await businessDateFor(tx, orgId), first);
  const date = chosen ? calendarDay(chosen) : today;
  if (date < first) {
    throw new DomainError(`The date cannot be before the ${openingDate ? 'cut-over date' : 'date of the invoice'}, ${isoDay(first)}`);
  }
  if (date > today) throw new DomainError('The date cannot be in the future');
  return date;
}

/** Stores what now settles an issued invoice, with its new status, and changes its receivable to match. */
export async function settleInvoice(
  tx: TransactionClient,
  invoice: InvoiceAmounts & { id: string; paidAt: Date | null },
  changes: SettledAmounts
): Promise<void> {
  await tx.salesInvoice.update({ where: { id: invoice.id }, data: settlement(invoice, changes) });
  const change = openBalance({ ...invoice, ...changes }).minus(openBalance(invoice));
  await tx.finArEntry.update({ where: { invoiceId: invoice.id }, data: { balance: { increment: change } } });
}
