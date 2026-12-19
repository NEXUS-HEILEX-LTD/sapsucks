import type { Prisma } from '@prisma/client';
import { roundMoney, sumDecimals, ZERO, type Decimal } from '@/shared/money';

/*
 * Goods received not invoiced (2200), followed for each purchase-order line.
 *
 * A receipt puts the value of the goods into 2200 and a vendor bill takes it out again. Amounts
 * are cents while unit costs have four decimals, and receipts and bills can be undone in any
 * order, so amounts worked out from quantities alone leave cents behind. Receipt and bill lines
 * therefore keep the amount they posted, and what 2200 holds for a line is the sum of what its
 * documents posted. Cent differences go to 5100.
 */

interface ReceiptLine {
  quantityReceived: Decimal;
  unitCost: Decimal;
  accruedValue: Decimal | null;
}

interface AccrualLine {
  unitCost: Decimal;
  quantityReceived: Decimal;
  quantityBilled: Decimal;
  accrualRounding: Decimal;
  receiptLines: ReceiptLine[];
  billLines: Array<{ total: Decimal; clearedValue: Decimal | null }>;
}

/** The documents of a purchase-order line that count: receipts not reversed, bills not cancelled. */
export const accrualDocuments = {
  receiptLines: {
    where: { receipt: { reversedAt: null } },
    select: { quantityReceived: true, unitCost: true, accruedValue: true },
  },
  billLines: {
    where: { bill: { status: { not: 'CANCELLED' } } },
    select: { total: true, clearedValue: true },
  },
} satisfies Prisma.PurOrderLineInclude;

// A line without a recorded amount was saved by an older version during an upgrade. Its rounded
// value is what that version posted, to within a cent.
const accruedBy = (line: ReceiptLine) => line.accruedValue ?? roundMoney(line.quantityReceived.times(line.unitCost));
const clearedBy = (line: AccrualLine['billLines'][number]) => line.clearedValue ?? line.total;

/** What 2200 holds for a purchase-order line. */
export function accruedBalance(line: AccrualLine): Decimal {
  return sumDecimals(line.receiptLines.map(accruedBy))
    .minus(sumDecimals(line.billLines.map(clearedBy)))
    .minus(line.accrualRounding);
}

/**
 * What receiving `quantity` more units adds to inventory (1200) and to 2200: it brings the receipts
 * in effect to the value of everything received.
 */
export function valueToAccrue(
  line: Pick<AccrualLine, 'unitCost' | 'quantityReceived' | 'receiptLines'>,
  quantity: Decimal
): Decimal {
  const value = roundMoney(line.quantityReceived.plus(quantity).times(line.unitCost))
    .minus(sumDecimals(line.receiptLines.map(accruedBy)));
  // Receipts undone out of order can have left a cent more than tiny quantities are worth.
  return value.isNegative() ? ZERO : value;
}

/**
 * What a bill for `quantity` units takes out of 2200: everything but the value of the goods that
 * stay unbilled, so nothing once all are billed. Can be a negative cent when earlier bills took
 * out more than their share.
 */
export function valueToClear(line: AccrualLine, quantity: Decimal): Decimal {
  const unbilled = line.quantityReceived.minus(line.quantityBilled).minus(quantity);
  return accruedBalance(line).minus(roundMoney(unbilled.times(line.unitCost)));
}

/**
 * The cents that reversing a receipt line would leave in 2200 although nothing received is left
 * to bill, because the bills in effect took out more or less than the receipts that remain put in.
 */
export function leftoverAfterReversal(line: AccrualLine, reversed: ReceiptLine): Decimal {
  const received = line.quantityReceived.minus(reversed.quantityReceived);
  if (received.greaterThan(line.quantityBilled)) return ZERO;
  return accruedBalance(line).minus(accruedBy(reversed));
}
