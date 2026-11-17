import { Prisma } from '@prisma/client';
import { DomainError } from './errors';

/**
 * Exact decimal arithmetic for money, quantities and rates.
 *
 * Every amount is a Prisma.Decimal (decimal.js), never a binary float. JavaScript numbers
 * that arrive from API input are converted through their shortest decimal representation,
 * so 0.1 becomes exactly 0.1 rather than 0.1000000000000000055511151231257827.
 *
 * Rounding policy (ROUND_HALF_UP, i.e. half away from zero, the same rule PostgreSQL uses
 * when it stores numeric values):
 * - monetary document amounts (line totals, subtotals, tax, totals, payments, journal lines)
 *   are rounded to 2 decimal places, the currency's minor unit;
 * - quantities, unit prices, unit costs and tax rates keep 4 decimal places, the scale of
 *   their Decimal(19,4) / Decimal(7,4) columns;
 * - discounts keep 2 decimal places, the scale of their Decimal(5,2) columns.
 */
export type Decimal = Prisma.Decimal;
export type DecimalValue = Prisma.Decimal.Value;

const DecimalClass = Prisma.Decimal;
const ROUND_HALF_UP = Prisma.Decimal.ROUND_HALF_UP;

export const MONEY_PLACES = 2;
export const QUANTITY_PLACES = 4;
export const UNIT_AMOUNT_PLACES = 4;
export const RATE_PLACES = 4;
export const DISCOUNT_PLACES = 2;

export function isDecimal(value: unknown): value is Decimal {
  return DecimalClass.isDecimal(value);
}

/** Converts a number, numeric string or Decimal to an exact Decimal; null/undefined become 0. */
export function toDecimal(value: DecimalValue | null | undefined): Decimal {
  if (value === null || value === undefined) return new DecimalClass(0);
  let result: Decimal;
  try {
    result = new DecimalClass(value);
  } catch {
    throw new DomainError(`Invalid decimal value: ${String(value)}`);
  }
  if (!result.isFinite()) {
    throw new DomainError('Amounts must be finite numbers');
  }
  return result;
}

export function roundTo(value: DecimalValue | null | undefined, places: number): Decimal {
  return toDecimal(value).toDecimalPlaces(places, ROUND_HALF_UP);
}

/** Rounds to the currency minor unit (2 places), half away from zero. */
export function roundMoney(value: DecimalValue | null | undefined): Decimal {
  return roundTo(value, MONEY_PLACES);
}

/** Rounds a quantity, unit price, unit cost or rate to its 4-place column scale. */
export function roundUnit(value: DecimalValue | null | undefined): Decimal {
  return roundTo(value, UNIT_AMOUNT_PLACES);
}

export function sumDecimals(values: Iterable<DecimalValue | null | undefined>): Decimal {
  let total = new DecimalClass(0);
  for (const value of values) total = total.plus(toDecimal(value));
  return total;
}

/** amount × ratePercent / 100, exact (not rounded). */
export function percentOf(amount: DecimalValue, ratePercent: DecimalValue): Decimal {
  return toDecimal(amount).times(toDecimal(ratePercent)).dividedBy(100);
}

/** Tax on an amount at a percentage rate, rounded to the currency minor unit. */
export function taxOn(amount: DecimalValue, ratePercent: DecimalValue): Decimal {
  return roundMoney(percentOf(amount, ratePercent));
}

export function hasAtMostPlaces(value: DecimalValue, places: number): boolean {
  return toDecimal(value).decimalPlaces() <= places;
}

/** Validates a monetary amount that must already be expressed in currency minor units. */
export function assertMoneyAmount(
  value: DecimalValue,
  label = 'Amount',
  options: { allowZero?: boolean } = {}
): Decimal {
  const amount = toDecimal(value);
  if (amount.isNegative() || (!options.allowZero && amount.isZero())) {
    throw new DomainError(
      `${label} must be ${options.allowZero ? 'zero or greater' : 'greater than zero'}`
    );
  }
  if (amount.decimalPlaces() > MONEY_PLACES) {
    throw new DomainError(`${label} cannot have more than ${MONEY_PLACES} decimal places`);
  }
  return amount;
}

export function minDecimal(left: DecimalValue, right: DecimalValue): Decimal {
  const a = toDecimal(left);
  const b = toDecimal(right);
  return a.lessThan(b) ? a : b;
}

export const ZERO: Decimal = new DecimalClass(0);

/**
 * The cents value of `quantity` more units at `unitCost` after `before` units were already valued:
 * value(before + quantity) - value(before). Valued in these increments, any split of the same total
 * quantity adds up to the value of the total, so the receipts and the bills of one purchase-order
 * line clear goods received not invoiced exactly.
 */
export function incrementalValue(before: DecimalValue, quantity: DecimalValue, unitCost: DecimalValue): Decimal {
  const start = toDecimal(before);
  return roundMoney(start.plus(toDecimal(quantity)).times(toDecimal(unitCost)))
    .minus(roundMoney(start.times(toDecimal(unitCost))));
}
