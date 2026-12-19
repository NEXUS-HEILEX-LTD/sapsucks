import { calculateDocumentTotals, DomainError } from '@/shared/domain';
import { minDecimal, roundMoney, sumDecimals, taxOn, ZERO, type Decimal, type DecimalValue } from '@/shared/money';

export interface CreditRequest {
  invoiceLineId: string;
  quantity: DecimalValue;
  /** The invoiced price unless it is lower, as for a price reduction. The line's discount applies to it. */
  unitPrice?: DecimalValue;
}

interface InvoiceLine {
  id: string;
  name: string | null;
  product: { name: string };
  quantity: Decimal;
  unitPrice: Decimal;
  discount: Decimal;
  total: Decimal;
  creditedQuantity: Decimal;
  creditedTotal: Decimal;
}

interface CreditedInvoice<Line extends InvoiceLine> {
  invoiceNumber: string;
  subtotal: Decimal;
  taxRate: Decimal;
  taxAmount: Decimal;
  lines: Line[];
  /** Those in effect. */
  creditNotes: Array<{
    subtotal: Decimal;
    taxAmount: Decimal;
    lines: Array<{ invoiceLineId: string; unitPrice: Decimal }>;
  }>;
}

/**
 * The lines and totals of a credit note. Each unit invoiced can be credited once, for at most its
 * price.
 *
 * Every credit note is rounded like an invoice, so several of them can differ by cents from the
 * invoice they credit. The one that credits the last unit of a line therefore takes what is left of
 * the line, and the one that credits the last of the subtotal takes what is left of the tax: an
 * invoice credited completely is credited to the cent, however it was split up.
 */
export function creditAmounts<Line extends InvoiceLine>(invoice: CreditedInvoice<Line>, requests: CreditRequest[]) {
  if (new Set(requests.map((request) => request.invoiceLineId)).size !== requests.length) {
    throw new DomainError('Each invoice line can appear only once on a credit note');
  }
  const lines = requests.map((request) => {
    const invoiceLine = invoice.lines.find((line) => line.id === request.invoiceLineId);
    if (!invoiceLine) throw new DomainError('Invoice line not found', 'NOT_FOUND');
    const { lines: [{ quantity, unitPrice, discount }], lineTotals: [value] } = calculateDocumentTotals([{
      quantity: request.quantity,
      unitPrice: request.unitPrice ?? invoiceLine.unitPrice,
      discount: invoiceLine.discount,
    }]);
    const name = invoiceLine.name ?? invoiceLine.product.name;
    const unitsLeft = invoiceLine.quantity.minus(invoiceLine.creditedQuantity);
    if (quantity.greaterThan(unitsLeft)) {
      throw new DomainError(
        unitsLeft.isZero()
          ? `${name} on ${invoice.invoiceNumber} has already been credited`
          : `Only ${unitsLeft} of the ${invoiceLine.quantity} ${name} on ${invoice.invoiceNumber} can still be credited`,
        'CONFLICT'
      );
    }
    if (unitPrice.greaterThan(invoiceLine.unitPrice)) {
      throw new DomainError(`${name} was invoiced at ${invoiceLine.unitPrice}, so it cannot be credited at ${unitPrice}`);
    }
    const valueLeft = invoiceLine.total.minus(invoiceLine.creditedTotal);
    const earlier = invoice.creditNotes.flatMap((note) => note.lines).filter((line) => line.invoiceLineId === invoiceLine.id);
    const allAtInvoicedPrice = [{ unitPrice }, ...earlier].every((line) => line.unitPrice.equals(invoiceLine.unitPrice));
    const total = allAtInvoicedPrice && quantity.equals(unitsLeft) ? valueLeft : minDecimal(value, valueLeft);
    return { invoiceLine, quantity, unitPrice, discount, total };
  });

  const subtotal = sumDecimals(lines.map((line) => line.total));
  const creditedSubtotal = sumDecimals(invoice.creditNotes.map((note) => note.subtotal)).plus(subtotal);
  const taxLeft = invoice.taxAmount.minus(sumDecimals(invoice.creditNotes.map((note) => note.taxAmount)));
  const taxAmount = creditedSubtotal.equals(invoice.subtotal)
    ? taxLeft
    : minDecimal(taxOn(subtotal, invoice.taxRate), taxLeft);
  return { lines, subtotal, taxAmount, total: subtotal.plus(taxAmount) };
}

interface ReturnedLine {
  quantity: Decimal;
  /** Null if the goods didn't come back. */
  unitCost: Decimal | null;
}

const costOf = (lines: ReturnedLine[]) =>
  sumDecimals(lines.map((line) => line.quantity.times(line.unitCost ?? ZERO)));

/**
 * The cost of returned goods in cents. A shipment posts the cost of all its goods rounded once, so
 * the returns of an invoice together post theirs rounded once: if everything comes back, nothing
 * stays in cost of goods sold.
 */
export function returnedCost(
  lines: ReturnedLine[],
  earlier: Array<{ returnedCost: Decimal; lines: ReturnedLine[] }>
): Decimal {
  const cost = roundMoney(costOf([...earlier.flatMap((note) => note.lines), ...lines]))
    .minus(sumDecimals(earlier.map((note) => note.returnedCost)));
  return cost.isNegative() ? ZERO : cost;
}
