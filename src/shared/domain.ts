import { DomainError } from './errors';
import {
  DISCOUNT_PLACES,
  roundMoney,
  roundTo,
  roundUnit,
  sumDecimals,
  taxOn,
  toDecimal,
  type Decimal,
  type DecimalValue,
} from './money';

export { DomainError };

export interface DocumentLineInput {
  quantity: DecimalValue;
  unitPrice: DecimalValue;
  discount?: DecimalValue | null;
}

export interface NormalizedDocumentLine {
  quantity: Decimal;
  unitPrice: Decimal;
  discount: Decimal;
}

/**
 * Totals for a sales document, computed with exact decimals. Quantities and prices are
 * normalized to the scale of their columns first, so the values that are stored are the
 * values the totals were computed from. Each line total is rounded to cents, the subtotal is
 * the sum of the rounded lines, tax is rounded once on the subtotal, and total = subtotal + tax.
 */
export function calculateDocumentTotals(
  lines: DocumentLineInput[],
  taxRate: DecimalValue = 0
) {
  if (lines.length === 0) {
    throw new DomainError('At least one line is required');
  }

  const normalizedLines: NormalizedDocumentLine[] = lines.map((line) => ({
    quantity: roundUnit(line.quantity),
    unitPrice: roundUnit(line.unitPrice),
    discount: roundTo(line.discount ?? 0, DISCOUNT_PLACES),
  }));

  for (const line of normalizedLines) {
    if (line.quantity.lessThanOrEqualTo(0) || line.unitPrice.isNegative()) {
      throw new DomainError('Quantities must be positive and prices cannot be negative');
    }
    if (line.discount.isNegative() || line.discount.greaterThan(100)) {
      throw new DomainError('Discount must be between 0 and 100');
    }
  }

  const rate = roundUnit(taxRate);
  if (rate.isNegative() || rate.greaterThan(100)) {
    throw new DomainError('Tax rate must be between 0 and 100');
  }

  const lineTotals = normalizedLines.map((line) =>
    roundMoney(
      line.quantity
        .times(line.unitPrice)
        .times(toDecimal(100).minus(line.discount))
        .dividedBy(100)
    )
  );
  const subtotal = sumDecimals(lineTotals);
  const taxAmount = taxOn(subtotal, rate);
  return {
    lines: normalizedLines,
    lineTotals,
    subtotal,
    taxRate: rate,
    taxAmount,
    total: subtotal.plus(taxAmount),
  };
}

/**
 * Validates quantities, discounts, prices and the tax rate before any database work. Lines whose
 * price will come from a price list are checked with a zero placeholder price.
 */
export function assertDocumentLines(
  lines: Array<Omit<DocumentLineInput, 'unitPrice'> & { unitPrice?: DecimalValue | null }>,
  taxRate: DecimalValue = 0
): void {
  calculateDocumentTotals(
    lines.map((line) => ({ ...line, unitPrice: line.unitPrice ?? 0 })),
    taxRate
  );
}

/** Purchase documents follow the same policy: cent-rounded lines, tax once on the subtotal. */
export function calculatePurchaseTotals(
  lines: Array<{ quantity: DecimalValue; unitCost: DecimalValue }>,
  taxRate: DecimalValue = 0
) {
  return calculateDocumentTotals(
    lines.map((line) => ({ quantity: line.quantity, unitPrice: line.unitCost })),
    taxRate
  );
}

/** Re-prices a document header after its tax rate changes, keeping the stored subtotal. */
export function retaxDocument(subtotal: DecimalValue, taxRate: DecimalValue) {
  const rate = roundUnit(taxRate);
  if (rate.isNegative() || rate.greaterThan(100)) {
    throw new DomainError('Tax rate must be between 0 and 100');
  }
  const base = toDecimal(subtotal);
  const taxAmount = taxOn(base, rate);
  return { taxRate: rate, taxAmount, total: base.plus(taxAmount) };
}

/** Canonical, exactly comparable line snapshots (product, quantity, price, discount), sorted. */
export function documentLineSnapshots(
  lines: Array<{
    productId: string;
    quantity: DecimalValue;
    unitPrice: DecimalValue;
    discount?: DecimalValue | null;
  }>
): string[] {
  return lines
    .map((line) => [
      line.productId,
      toDecimal(line.quantity).toString(),
      toDecimal(line.unitPrice).toString(),
      toDecimal(line.discount ?? 0).toString(),
    ].join(':'))
    .sort();
}
