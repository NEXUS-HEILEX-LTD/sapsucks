import { Prisma } from '@prisma/client';

// Column names that Prisma returns as Prisma.Decimal in this schema (plus report totals).
const DECIMAL_FIELDS = new Set([
  'amount',
  'available',
  'balance',
  'cost',
  'credit',
  'creditedAmount',
  'creditedQuantity',
  'creditedTotal',
  'debit',
  'discount',
  'fulfillmentUnitCost',
  'minQuantity',
  'newQty',
  'oldQty',
  'paidAmount',
  'productCostAfter',
  'productCostBefore',
  'quantity',
  'quantityAfter',
  'quantityBefore',
  'quantityBilled',
  'quantityFulfilled',
  'quantityReceived',
  'quantityReserved',
  'reorderLevel',
  'reserved',
  'returnedCost',
  'subtotal',
  'taxAmount',
  'taxRate',
  'total',
  'totalCredit',
  'totalCredits',
  'totalDebit',
  'totalDebits',
  'unitCost',
  'unitPrice',
  'writtenOffAmount',
]);

/**
 * Returns a deep copy of a mocked database row (or rows) in which numeric Decimal columns
 * are Prisma.Decimal instances, matching what the Prisma client returns at runtime.
 */
export function prismaDecimals<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => prismaDecimals(item)) as T;
  if (value === null || typeof value !== 'object') return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      DECIMAL_FIELDS.has(key) && typeof item === 'number'
        ? new Prisma.Decimal(item)
        : prismaDecimals(item),
    ])
  ) as T;
}
