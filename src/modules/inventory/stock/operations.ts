import { Prisma } from '@prisma/client';
import { DomainError } from '@/shared/domain';

export type InventoryTransaction = Prisma.TransactionClient;

export type StockMovementKind =
  | 'IN'
  | 'OUT'
  | 'ADJUSTMENT'
  | 'TRANSFER'
  | 'RESERVE'
  | 'UNRESERVE';

export interface StockMovementReference {
  referenceType?: string;
  referenceId?: string;
  reason?: string;
  notes?: string;
}

export function decimal(value: Prisma.Decimal.Value): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

export function assertPositiveQuantity(
  value: number,
  label = 'Quantity'
): Prisma.Decimal {
  if (!Number.isFinite(value) || value <= 0) {
    throw new DomainError(`${label} must be greater than zero`);
  }

  return decimal(value);
}

export async function assertInventoryOwnership(
  tx: InventoryTransaction,
  orgId: string,
  warehouseIds: string[],
  productIds: string[]
): Promise<void> {
  const uniqueWarehouseIds = [...new Set(warehouseIds)];
  const uniqueProductIds = [...new Set(productIds)];

  const [warehouses, products] = await Promise.all([
    tx.invWarehouse.findMany({
      where: {
        id: { in: uniqueWarehouseIds },
        orgId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true },
    }),
    tx.invProduct.findMany({
      where: {
        id: { in: uniqueProductIds },
        orgId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true },
    }),
  ]);

  if (warehouses.length !== uniqueWarehouseIds.length) {
    throw new DomainError('Warehouse not found or inactive', 'NOT_FOUND');
  }

  if (products.length !== uniqueProductIds.length) {
    throw new DomainError('Product not found or inactive', 'NOT_FOUND');
  }
}

/** Apply an on-hand delta and record its immutable movement in one transaction. */
export async function applyOnHandDelta(
  tx: InventoryTransaction,
  input: {
    orgId: string;
    warehouseId: string;
    productId: string;
    delta: Prisma.Decimal;
    type: Exclude<StockMovementKind, 'RESERVE' | 'UNRESERVE'>;
    reference?: StockMovementReference;
  }
) {
  const { orgId, warehouseId, productId, delta, type, reference = {} } = input;
  if (delta.isZero()) {
    throw new DomainError('Stock movement quantity cannot be zero');
  }

  const key = { orgId, productId, warehouseId };
  const existing = await tx.invStock.findUnique({
    where: { orgId_productId_warehouseId: key },
  });

  const quantityBefore = existing?.quantity ?? decimal(0);
  const reserved = existing?.reserved ?? decimal(0);
  const quantityAfter = quantityBefore.plus(delta);

  if (quantityAfter.isNegative()) {
    throw new DomainError('Insufficient stock', 'CONFLICT');
  }
  if (quantityAfter.lessThan(reserved)) {
    throw new DomainError('Insufficient available stock', 'CONFLICT');
  }

  const available = quantityAfter.minus(reserved);
  const stock = await tx.invStock.upsert({
    where: { orgId_productId_warehouseId: key },
    create: { ...key, quantity: quantityAfter, reserved, available },
    update: { quantity: quantityAfter, available },
  });

  await tx.invMovement.create({
    data: {
      orgId,
      warehouseId,
      productId,
      type,
      quantity: delta,
      referenceType: reference.referenceType,
      referenceId: reference.referenceId,
      reason: reference.reason,
      notes: reference.notes,
      quantityBefore,
      quantityAfter,
    },
  });

  return stock;
}
