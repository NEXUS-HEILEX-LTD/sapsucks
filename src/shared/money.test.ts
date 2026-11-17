import { describe, expect, it } from 'vitest';
import { calculateDocumentTotals, retaxDocument } from './domain';
import {
  assertMoneyAmount,
  percentOf,
  roundMoney,
  roundUnit,
  incrementalValue,
  sumDecimals,
  taxOn,
  toDecimal,
} from './money';

describe('exact money rounding', () => {
  // Each of these half-cent values rounded the wrong way with the previous
  // Math.round((value + Number.EPSILON) * 100) / 100 implementation.
  it.each([
    ['2.135', '2.14'],
    ['2.175', '2.18'],
    ['4.015', '4.02'],
    ['4.395', '4.40'],
    ['10.075', '10.08'],
    ['1.005', '1.01'],
    ['2.675', '2.68'],
    ['1234567.125', '1234567.13'],
  ])('rounds %s half away from zero to %s', (input, expected) => {
    expect(roundMoney(input).toFixed(2)).toBe(expected);
    expect(roundMoney(Number(input)).toFixed(2)).toBe(expected);
  });

  it('rounds negative half cents away from zero like PostgreSQL numeric', () => {
    expect(roundMoney('-2.135').toFixed(2)).toBe('-2.14');
    expect(roundMoney('-0.005').toFixed(2)).toBe('-0.01');
  });

  it('does not round values that are already below the next half cent', () => {
    expect(roundMoney('1.0049999').toFixed(2)).toBe('1.00');
    expect(roundMoney('0.004').toFixed(2)).toBe('0.00');
  });

  it('converts JavaScript numbers through their shortest decimal form', () => {
    expect(toDecimal(0.1).toString()).toBe('0.1');
    expect(toDecimal(0.1).plus(0.2).toString()).toBe('0.3');
    expect(sumDecimals(Array.from({ length: 10 }, () => 0.1)).toString()).toBe('1');
  });

  it('keeps 4-place unit amounts at their column scale', () => {
    expect(roundUnit('1.33335').toString()).toBe('1.3334');
    expect(roundUnit(19.99).toString()).toBe('19.99');
  });

  it.each([
    ['198', '7.25', '14.36'],
    ['172', '8.875', '15.27'],
    ['854.5', '19', '162.36'],
    ['33.33', '8.25', '2.75'],
  ])('computes tax on %s at %s%% as %s', (amount, rate, expected) => {
    expect(taxOn(amount, rate).toFixed(2)).toBe(expected);
  });

  it('keeps percentages exact until they are rounded', () => {
    expect(percentOf('0.01', '50').toString()).toBe('0.005');
  });

  it('rejects non-finite input and over-precise monetary amounts', () => {
    expect(() => toDecimal(Number.NaN)).toThrow('finite');
    expect(() => toDecimal(Number.POSITIVE_INFINITY)).toThrow('finite');
    expect(() => assertMoneyAmount('10.005', 'Payment amount')).toThrow(
      'Payment amount cannot have more than 2 decimal places'
    );
    expect(() => assertMoneyAmount(0, 'Payment amount')).toThrow('greater than zero');
    expect(assertMoneyAmount(0, 'Balance', { allowZero: true }).isZero()).toBe(true);
    expect(assertMoneyAmount('10.5').toFixed(2)).toBe('10.50');
  });
});

describe('calculateDocumentTotals', () => {
  it.each([
    // [quantity, unitPrice, discount %, expected line total]; the float version got each wrong.
    [1, 6.1, 5, '5.80'],
    [1, 4.84, 12.5, '4.24'],
    [1, 11.7, 15, '9.95'],
    [1, 12.12, 12.5, '10.61'],
    [1, 17.3, 5, '16.44'],
  ])('prices %s x %s less %s%% at %s', (quantity, unitPrice, discount, expected) => {
    const totals = calculateDocumentTotals([{ quantity, unitPrice, discount }]);
    expect(totals.lineTotals[0].toFixed(2)).toBe(expected);
    expect(totals.subtotal.toFixed(2)).toBe(expected);
  });

  it('sums rounded line totals and rounds tax once on the subtotal', () => {
    const totals = calculateDocumentTotals(
      [
        { quantity: 3, unitPrice: 19.99, discount: 15 },
        { quantity: 1, unitPrice: '0.335' },
        { quantity: '2.5', unitPrice: '4.1' },
      ],
      '8.25'
    );

    expect(totals.lineTotals.map((value) => value.toFixed(2))).toEqual(['50.97', '0.34', '10.25']);
    expect(totals.subtotal.toFixed(2)).toBe('61.56');
    // 61.56 x 8.25% = 5.0787 -> 5.08
    expect(totals.taxAmount.toFixed(2)).toBe('5.08');
    expect(totals.total.toFixed(2)).toBe('66.64');
  });

  it('normalizes stored quantities, prices and discounts to their column scale', () => {
    const totals = calculateDocumentTotals(
      [{ quantity: '1.00005', unitPrice: '9.99995', discount: '10.005' }],
      '7.00005'
    );

    expect(totals.lines[0].quantity.toString()).toBe('1.0001');
    expect(totals.lines[0].unitPrice.toString()).toBe('10');
    expect(totals.lines[0].discount.toString()).toBe('10.01');
    expect(totals.taxRate.toString()).toBe('7.0001');
    // 1.0001 x 10 x 89.99% = 9.0000... -> 9.00
    expect(totals.lineTotals[0].toFixed(2)).toBe('9.00');
  });

  it.each([
    [[{ quantity: 0, unitPrice: 1 }], 0, 'Quantities must be positive'],
    [[{ quantity: 1, unitPrice: -1 }], 0, 'prices cannot be negative'],
    [[{ quantity: 1, unitPrice: 1, discount: 101 }], 0, 'Discount must be between 0 and 100'],
    [[{ quantity: 1, unitPrice: 1 }], 100.5, 'Tax rate must be between 0 and 100'],
    [[], 0, 'At least one line is required'],
  ])('rejects invalid input %#', (lines, taxRate, message) => {
    expect(() => calculateDocumentTotals(lines, taxRate)).toThrow(message);
  });

  it('retaxes a stored subtotal exactly', () => {
    const result = retaxDocument('198.00', 7.25);
    expect(result.taxAmount.toFixed(2)).toBe('14.36');
    expect(result.total.toFixed(2)).toBe('212.36');
  });

  it('values quantities in increments so any split adds up to the value of the total', () => {
    // Three units at 0.125: one at a time 0.13 + 0.12 + 0.13, all at once 0.38.
    const oneAtATime = [0, 1, 2].map((before) => incrementalValue(before, 1, '0.125'));
    expect(oneAtATime.map((value) => value.toFixed(2))).toEqual(['0.13', '0.12', '0.13']);
    expect(sumDecimals(oneAtATime).toFixed(2)).toBe(incrementalValue(0, 3, '0.125').toFixed(2));
    expect(incrementalValue(0, 3, '0.125').toFixed(2)).toBe('0.38');
  });
});
