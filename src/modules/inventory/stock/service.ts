import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { roundUnit } from '@/shared/money';
import {
  applyOnHandDelta,
  assertInventoryOwnership,
  assertPositiveQuantity,
  type StockMovementKind,
} from './operations';
import { postInventoryAdjustmentJournal } from '../accounting';
import { writeAudit } from '@/shared/db/erp';

type AdjustmentMovementType = 'IN' | 'OUT' | 'ADJUSTMENT';

interface AdjustStockInput {
  warehouseId: string;
  productId: string;
  quantity: number;
  type: AdjustmentMovementType;
  reason?: string;
  notes?: string;
  referenceId?: string;
  referenceType?: string;
}

interface TransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  productId: string;
  quantity: number;
  reason?: string;
  notes?: string;
  referenceId?: string;
  referenceType?: string;
}

interface ReservationReference {
  reason?: string;
  notes?: string;
  referenceId?: string;
  referenceType?: string;
}

interface GetMovementsOptions {
  productId?: string;
  warehouseId?: string;
  type?: StockMovementKind;
  limit?: number;
}

const transactionOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
} as const;

export class StockService {
  async getStock(orgId: string, warehouseId: string, productId: string) {
    return db.invStock.findUnique({
      where: {
        orgId_productId_warehouseId: { orgId, productId, warehouseId },
      },
    });
  }

  async getStockByProduct(orgId: string, productId: string) {
    return db.invStock.findMany({
      where: { orgId, productId },
      include: { warehouse: true },
      orderBy: { warehouse: { name: 'asc' } },
    });
  }

  async getStockByWarehouse(orgId: string, warehouseId: string) {
    return db.invStock.findMany({
      where: { orgId, warehouseId },
      include: { product: true },
      orderBy: { product: { name: 'asc' } },
    });
  }

  async adjustStock(orgId: string, actorId: string, input: AdjustStockInput) {
    if (!Number.isFinite(input.quantity) || input.quantity === 0) {
      throw new DomainError('Quantity must be non-zero');
    }
    if (input.type !== 'ADJUSTMENT' && input.quantity < 0) {
      throw new DomainError(`${input.type} quantity must be greater than zero`);
    }

    // Stock is kept to four decimals: move and value exactly what is stored, never zero.
    const requested = roundUnit(input.quantity);
    if (requested.isZero()) {
      throw new DomainError('Quantity must be non-zero at four decimal places');
    }
    const delta = input.type === 'OUT' ? requested.negated() : requested;
    const referenceId = input.referenceId ?? crypto.randomUUID();
    const referenceType = 'STOCK_ADJUSTMENT';

    return db.$transaction(async (tx) => {
      const actor = await tx.user.findFirst({
        where: { id: actorId, orgId, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (!actor) throw new DomainError('User not found or inactive', 'NOT_FOUND');

      await assertInventoryOwnership(
        tx,
        orgId,
        [input.warehouseId],
        [input.productId]
      );
      const product = await tx.invProduct.findFirst({
        where: {
          id: input.productId,
          orgId,
          isActive: true,
          deletedAt: null,
        },
        select: { cost: true },
      });
      if (!product) throw new DomainError('Product not found or inactive', 'NOT_FOUND');

      const stock = await applyOnHandDelta(tx, {
        orgId,
        warehouseId: input.warehouseId,
        productId: input.productId,
        delta,
        type: input.type,
        reference: {
          reason: input.reason,
          notes: input.notes,
          referenceId,
          referenceType,
        },
      });

      await postInventoryAdjustmentJournal(tx, {
        orgId,
        actorId,
        referenceId,
        referenceType,
        description: input.reason ?? `${input.type} inventory adjustment`,
        values: [{ delta, unitCost: product.cost }],
      });
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvStock',
        entityId: stock.id,
        action: 'ADJUST',
        newValues: {
          warehouseId: input.warehouseId,
          productId: input.productId,
          type: input.type,
          delta: delta.toNumber(),
          unitCost: product.cost.toNumber(),
          referenceType,
          referenceId,
        },
      });

      return stock;
    }, transactionOptions);
  }

  async reserve(
    orgId: string,
    warehouseId: string,
    productId: string,
    quantity: number,
    reference: ReservationReference = {}
  ) {
    const amount = assertPositiveQuantity(quantity);

    return db.$transaction(async (tx) => {
      const key = { orgId, productId, warehouseId };
      const stock = await tx.invStock.findUnique({
        where: { orgId_productId_warehouseId: key },
      });

      if (!stock) throw new DomainError('Stock record not found', 'NOT_FOUND');
      if (stock.available.lessThan(amount)) {
        throw new DomainError('Insufficient available stock', 'CONFLICT');
      }

      const reserved = stock.reserved.plus(amount);
      const available = stock.quantity.minus(reserved);
      const updated = await tx.invStock.update({
        where: { orgId_productId_warehouseId: key },
        data: { reserved, available },
      });

      await tx.invMovement.create({
        data: {
          orgId,
          warehouseId,
          productId,
          type: 'RESERVE',
          quantity: amount,
          referenceType: reference.referenceType,
          referenceId: reference.referenceId,
          reason: reference.reason,
          notes: reference.notes,
          quantityBefore: stock.reserved,
          quantityAfter: reserved,
        },
      });

      return updated;
    }, transactionOptions);
  }

  async release(
    orgId: string,
    warehouseId: string,
    productId: string,
    quantity: number,
    reference: ReservationReference = {}
  ) {
    const amount = assertPositiveQuantity(quantity);

    return db.$transaction(async (tx) => {
      const key = { orgId, productId, warehouseId };
      const stock = await tx.invStock.findUnique({
        where: { orgId_productId_warehouseId: key },
      });

      if (!stock) throw new DomainError('Stock record not found', 'NOT_FOUND');
      if (stock.reserved.lessThan(amount)) {
        throw new DomainError('Cannot release more than reserved', 'CONFLICT');
      }

      const reserved = stock.reserved.minus(amount);
      const available = stock.quantity.minus(reserved);
      const updated = await tx.invStock.update({
        where: { orgId_productId_warehouseId: key },
        data: { reserved, available },
      });

      await tx.invMovement.create({
        data: {
          orgId,
          warehouseId,
          productId,
          type: 'UNRESERVE',
          quantity: amount,
          referenceType: reference.referenceType,
          referenceId: reference.referenceId,
          reason: reference.reason,
          notes: reference.notes,
          quantityBefore: stock.reserved,
          quantityAfter: reserved,
        },
      });

      return updated;
    }, transactionOptions);
  }

  async transfer(orgId: string, actorId: string, input: TransferInput) {
    // Stock is kept to four decimals: move exactly what is stored, never zero.
    const amount = roundUnit(assertPositiveQuantity(input.quantity));
    if (amount.isZero()) throw new DomainError('Quantity must be at least 0.0001');
    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new DomainError('Cannot transfer to the same warehouse');
    }

    return db.$transaction(async (tx) => {
      await assertInventoryOwnership(
        tx,
        orgId,
        [input.fromWarehouseId, input.toWarehouseId],
        [input.productId]
      );

      const referenceId = input.referenceId ?? crypto.randomUUID();
      const referenceType = input.referenceType ?? 'STOCK_TRANSFER';
      const fromStock = await applyOnHandDelta(tx, {
        orgId,
        warehouseId: input.fromWarehouseId,
        productId: input.productId,
        delta: amount.negated(),
        type: 'TRANSFER',
        reference: {
          referenceId,
          referenceType,
          reason: input.reason ?? `Transfer to ${input.toWarehouseId}`,
          notes: input.notes,
        },
      });

      const toStock = await applyOnHandDelta(tx, {
        orgId,
        warehouseId: input.toWarehouseId,
        productId: input.productId,
        delta: amount,
        type: 'TRANSFER',
        reference: {
          referenceId,
          referenceType,
          reason: input.reason ?? `Transfer from ${input.fromWarehouseId}`,
          notes: input.notes,
        },
      });

      // Movements don't record who made them.
      await writeAudit(tx, {
        orgId,
        userId: actorId,
        entityType: 'InvStock',
        entityId: fromStock.id,
        action: 'TRANSFER',
        newValues: {
          fromWarehouseId: input.fromWarehouseId,
          toWarehouseId: input.toWarehouseId,
          productId: input.productId,
          quantity: amount.toNumber(),
          referenceType,
          referenceId,
        },
      });

      return { fromStock, toStock, transferId: referenceId };
    }, transactionOptions);
  }

  async getMovements(orgId: string, options: GetMovementsOptions = {}) {
    const { productId, warehouseId, type, limit = 50 } = options;
    return db.invMovement.findMany({
      where: {
        orgId,
        ...(productId ? { productId } : {}),
        ...(warehouseId ? { warehouseId } : {}),
        ...(type ? { type } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { warehouse: true, product: true },
    });
  }
}
