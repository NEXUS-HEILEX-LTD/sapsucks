import { db } from '@/shared/db/client';

type MovementType = 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';

interface AdjustStockInput {
  warehouseId: string;
  productId: string;
  quantity: number;
  type: MovementType;
  reason?: string;
  referenceId?: string;
  referenceType?: string;
}

interface TransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  productId: string;
  quantity: number;
  reason?: string;
}

interface GetMovementsOptions {
  productId?: string;
  warehouseId?: string;
  type?: MovementType;
  limit?: number;
}

export class StockService {
  async getStock(orgId: string, warehouseId: string, productId: string) {
    return db.invStock.findUnique({
      where: {
        orgId_warehouseId_productId: { orgId, warehouseId, productId },
      },
    });
  }

  async getStockByProduct(orgId: string, productId: string) {
    return db.invStock.findMany({
      where: { orgId, productId },
      include: { warehouse: true },
    });
  }

  async getStockByWarehouse(orgId: string, warehouseId: string) {
    return db.invStock.findMany({
      where: { orgId, warehouseId },
      include: { product: true },
    });
  }

  async adjustStock(orgId: string, input: AdjustStockInput) {
    const { warehouseId, productId, quantity, type, reason, referenceId, referenceType } = input;

    return db.$transaction(async (tx) => {
      // Get or create stock record
      const existingStock = await tx.invStock.findUnique({
        where: {
          orgId_warehouseId_productId: { orgId, warehouseId, productId },
        },
      });

      const currentQuantity = existingStock?.quantity ?? 0;
      const currentReserved = existingStock?.reserved ?? 0;

      let newQuantity: number;
      if (type === 'IN') {
        newQuantity = currentQuantity + quantity;
      } else if (type === 'OUT') {
        newQuantity = currentQuantity - quantity;
        if (newQuantity < 0) {
          throw new Error('Insufficient stock');
        }
      } else {
        newQuantity = currentQuantity + quantity; // ADJUSTMENT can be positive or negative
      }

      const newAvailable = newQuantity - currentReserved;

      // Upsert stock record
      const stock = await tx.invStock.upsert({
        where: {
          orgId_warehouseId_productId: { orgId, warehouseId, productId },
        },
        create: {
          orgId,
          warehouseId,
          productId,
          quantity: newQuantity,
          reserved: 0,
          available: newQuantity,
        },
        update: {
          quantity: newQuantity,
          available: newAvailable,
        },
      });

      // Record movement
      await tx.invStockMovement.create({
        data: {
          orgId,
          warehouseId,
          productId,
          type,
          quantity,
          reason,
          referenceId,
          referenceType,
          quantityBefore: currentQuantity,
          quantityAfter: newQuantity,
        },
      });

      return stock;
    });
  }

  async reserve(orgId: string, warehouseId: string, productId: string, quantity: number) {
    const stock = await db.invStock.findUnique({
      where: {
        orgId_warehouseId_productId: { orgId, warehouseId, productId },
      },
    });

    if (!stock) {
      throw new Error('Stock record not found');
    }

    if (stock.available < quantity) {
      throw new Error('Insufficient available stock');
    }

    return db.invStock.update({
      where: { id: stock.id },
      data: {
        reserved: stock.reserved + quantity,
        available: stock.available - quantity,
      },
    });
  }

  async release(orgId: string, warehouseId: string, productId: string, quantity: number) {
    const stock = await db.invStock.findUnique({
      where: {
        orgId_warehouseId_productId: { orgId, warehouseId, productId },
      },
    });

    if (!stock) {
      throw new Error('Stock record not found');
    }

    if (stock.reserved < quantity) {
      throw new Error('Cannot release more than reserved');
    }

    return db.invStock.update({
      where: { id: stock.id },
      data: {
        reserved: stock.reserved - quantity,
        available: stock.available + quantity,
      },
    });
  }

  async transfer(orgId: string, input: TransferInput) {
    const { fromWarehouseId, toWarehouseId, productId, quantity, reason } = input;

    return db.$transaction(async (tx) => {
      // Decrease from source
      const fromStock = await tx.invStock.findUnique({
        where: {
          orgId_warehouseId_productId: { orgId, warehouseId: fromWarehouseId, productId },
        },
      });

      if (!fromStock || fromStock.available < quantity) {
        throw new Error('Insufficient available stock in source warehouse');
      }

      const updatedFromStock = await tx.invStock.update({
        where: { id: fromStock.id },
        data: {
          quantity: fromStock.quantity - quantity,
          available: fromStock.available - quantity,
        },
      });

      // Increase in destination
      const toStock = await tx.invStock.upsert({
        where: {
          orgId_warehouseId_productId: { orgId, warehouseId: toWarehouseId, productId },
        },
        create: {
          orgId,
          warehouseId: toWarehouseId,
          productId,
          quantity,
          reserved: 0,
          available: quantity,
        },
        update: {
          quantity: { increment: quantity },
          available: { increment: quantity },
        },
      });

      // Record movements
      await tx.invStockMovement.create({
        data: {
          orgId,
          warehouseId: fromWarehouseId,
          productId,
          type: 'TRANSFER',
          quantity: -quantity,
          reason: reason ?? `Transfer to ${toWarehouseId}`,
          quantityBefore: fromStock.quantity,
          quantityAfter: updatedFromStock.quantity,
        },
      });

      await tx.invStockMovement.create({
        data: {
          orgId,
          warehouseId: toWarehouseId,
          productId,
          type: 'TRANSFER',
          quantity,
          reason: reason ?? `Transfer from ${fromWarehouseId}`,
          quantityBefore: toStock.quantity - quantity,
          quantityAfter: toStock.quantity,
        },
      });

      return { fromStock: updatedFromStock, toStock };
    });
  }

  async getMovements(orgId: string, options: GetMovementsOptions = {}) {
    const { productId, warehouseId, type, limit = 50 } = options;

    const where: any = { orgId };
    if (productId) where.productId = productId;
    if (warehouseId) where.warehouseId = warehouseId;
    if (type) where.type = type;

    return db.invStockMovement.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { warehouse: true, product: true },
    });
  }
}
