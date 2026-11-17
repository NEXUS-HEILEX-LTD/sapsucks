import { Prisma } from '@prisma/client';
import { expect } from 'vitest';

/**
 * Money is carried as Prisma.Decimal. Let equality assertions compare a Decimal with a
 * number (or another Decimal) by exact decimal value, so `{ total: 107.25 }` matches
 * Decimal('107.25') but never Decimal('107.2500001'). Strings are not coerced.
 */
expect.addEqualityTesters([
  function decimalEquality(actual: unknown, expected: unknown) {
    const actualIsDecimal = Prisma.Decimal.isDecimal(actual);
    const expectedIsDecimal = Prisma.Decimal.isDecimal(expected);
    if (!actualIsDecimal && !expectedIsDecimal) return undefined;
    const comparable = (value: unknown) =>
      Prisma.Decimal.isDecimal(value) || (typeof value === 'number' && Number.isFinite(value));
    if (!comparable(actual) || !comparable(expected)) return undefined;
    return new Prisma.Decimal(actual as Prisma.Decimal.Value).equals(
      new Prisma.Decimal(expected as Prisma.Decimal.Value)
    );
  },
]);
