import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const accountingMocks = vi.hoisted(() => ({
  postInventoryAdjustmentJournal: vi.fn(),
  writeAudit: vi.fn(),
}));

const mocks = vi.hoisted(() => {
  const tx = {
    user: { findFirst: vi.fn() },
    invWarehouse: { findMany: vi.fn() },
    invProduct: { findMany: vi.fn(), findFirst: vi.fn() },
    invStock: {
      findUnique: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    invMovement: { create: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx)
    ),
    findStock: vi.fn(),
    listStock: vi.fn(),
    listMovements: vi.fn(),
  };
});

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: mocks.transaction,
    invStock: {
      findUnique: mocks.findStock,
      findMany: mocks.listStock,
    },
    invMovement: { findMany: mocks.listMovements },
  },
}));

vi.mock('../accounting', () => ({
  postInventoryAdjustmentJournal:
    accountingMocks.postInventoryAdjustmentJournal,
}));

vi.mock('@/shared/db/erp', () => ({
  writeAudit: accountingMocks.writeAudit,
}));

import { DomainError } from '@/shared/domain';
import { StockService } from './service';

const d = (value: number) => new Prisma.Decimal(value);

describe('StockService', () => {
  const orgId = 'org-1';
  const warehouseId = 'warehouse-1';
  const productId = 'product-1';
  let service: StockService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new StockService();
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    mocks.tx.invWarehouse.findMany.mockResolvedValue([{ id: warehouseId }]);
    mocks.tx.invProduct.findMany.mockResolvedValue([{ id: productId }]);
    mocks.tx.invProduct.findFirst.mockResolvedValue({ cost: d(4) });
  });

  it('uses the canonical tenant/product/warehouse compound key', async () => {
    mocks.findStock.mockResolvedValue(null);

    await service.getStock(orgId, warehouseId, productId);

    expect(mocks.findStock).toHaveBeenCalledWith({
      where: {
        orgId_productId_warehouseId: { orgId, productId, warehouseId },
      },
    });
  });

  it('atomically applies an inbound Decimal delta and writes InvMovement', async () => {
    mocks.tx.invStock.findUnique.mockResolvedValue({
      quantity: d(10),
      reserved: d(2),
      available: d(8),
    });
    mocks.tx.invStock.upsert.mockResolvedValue({
      id: 'stock-1',
      quantity: d(15),
      reserved: d(2),
      available: d(13),
    });

    const result = await service.adjustStock(orgId, 'user-1', {
      warehouseId,
      productId,
      quantity: 5,
      type: 'IN',
      referenceType: 'TEST',
      referenceId: 'test-1',
    });

    expect(result.available.toNumber()).toBe(13);
    expect(mocks.tx.invStock.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId_productId_warehouseId: { orgId, productId, warehouseId },
        },
        update: expect.objectContaining({
          quantity: expect.objectContaining({}),
          available: expect.objectContaining({}),
        }),
      })
    );
    expect(mocks.tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        productId,
        warehouseId,
        type: 'IN',
        referenceType: 'STOCK_ADJUSTMENT',
        referenceId: 'test-1',
      }),
    });
    expect(accountingMocks.postInventoryAdjustmentJournal).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        orgId,
        actorId: 'user-1',
        referenceId: 'test-1',
        referenceType: 'STOCK_ADJUSTMENT',
        values: [{ delta: expect.any(Prisma.Decimal), unitCost: expect.any(Prisma.Decimal) }],
      })
    );
    expect(accountingMocks.writeAudit).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        userId: 'user-1',
        entityType: 'InvStock',
        entityId: 'stock-1',
        action: 'ADJUST',
      })
    );
  });

  it('adjusts by the quantity rounded to the four decimals stock is kept in', async () => {
    mocks.tx.invStock.findUnique.mockResolvedValue({
      quantity: d(10),
      reserved: d(0),
      available: d(10),
    });
    mocks.tx.invStock.upsert.mockResolvedValue({ id: 'stock-1', quantity: d(11.0001) });

    await service.adjustStock(orgId, 'user-1', {
      warehouseId,
      productId,
      quantity: 1.00005,
      type: 'IN',
    });

    // Unrounded, PostgreSQL rounded the stock and the movement columns independently.
    const movement = mocks.tx.invMovement.create.mock.calls[0][0].data;
    expect(movement.quantity.toString()).toBe('1.0001');
    expect(movement.quantityAfter.toString()).toBe('11.0001');
    expect(mocks.tx.invStock.upsert.mock.calls[0][0].update.quantity.toString()).toBe('11.0001');
    const valued = accountingMocks.postInventoryAdjustmentJournal.mock.calls[0][1].values[0];
    expect(valued.delta.toString()).toBe('1.0001');
  });

  it('refuses an adjustment that rounds to zero', async () => {
    await expect(
      service.adjustStock(orgId, 'user-1', {
        warehouseId,
        productId,
        quantity: -0.00004,
        type: 'ADJUSTMENT',
      })
    ).rejects.toThrow(new DomainError('Quantity must be non-zero at four decimal places'));

    expect(mocks.tx.invStock.upsert).not.toHaveBeenCalled();
    expect(mocks.tx.invMovement.create).not.toHaveBeenCalled();
  });

  it('transfers the quantity rounded to four decimals, and refuses one that rounds to zero', async () => {
    mocks.tx.invWarehouse.findMany.mockResolvedValue([
      { id: 'warehouse-1' },
      { id: 'warehouse-2' },
    ]);
    mocks.tx.invStock.findUnique
      .mockResolvedValueOnce({ quantity: d(10), reserved: d(0), available: d(10) })
      .mockResolvedValueOnce(null);
    mocks.tx.invStock.upsert.mockResolvedValue({});

    await service.transfer(orgId, 'user-1', {
      fromWarehouseId: 'warehouse-1',
      toWarehouseId: 'warehouse-2',
      productId,
      quantity: 2.00005,
    });

    expect(
      mocks.tx.invMovement.create.mock.calls.map(([call]) => call.data.quantity.toString())
    ).toEqual(['-2.0001', '2.0001']);

    vi.clearAllMocks();
    await expect(
      service.transfer(orgId, 'user-1', {
        fromWarehouseId: 'warehouse-1',
        toWarehouseId: 'warehouse-2',
        productId,
        quantity: 0.00004,
      })
    ).rejects.toThrow('Quantity must be at least 0.0001');
    expect(mocks.tx.invMovement.create).not.toHaveBeenCalled();
  });

  it('rejects a cross-tenant or inactive product before changing stock', async () => {
    mocks.tx.invProduct.findMany.mockResolvedValue([]);

    await expect(
      service.adjustStock(orgId, 'user-1', {
        warehouseId,
        productId,
        quantity: 5,
        type: 'IN',
      })
    ).rejects.toMatchObject({
      message: 'Product not found or inactive',
      code: 'NOT_FOUND',
    });

    expect(mocks.tx.invStock.upsert).not.toHaveBeenCalled();
    expect(mocks.tx.invMovement.create).not.toHaveBeenCalled();
  });

  it('reserves stock and records the reservation in one transaction', async () => {
    mocks.tx.invStock.findUnique.mockResolvedValue({
      quantity: d(20),
      reserved: d(4),
      available: d(16),
    });
    mocks.tx.invStock.update.mockResolvedValue({
      quantity: d(20),
      reserved: d(10),
      available: d(10),
    });

    const result = await service.reserve(
      orgId,
      warehouseId,
      productId,
      6,
      { referenceType: 'SALES_ORDER', referenceId: 'so-1' }
    );

    expect(result.reserved.toNumber()).toBe(10);
    expect(mocks.tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'RESERVE',
        referenceType: 'SALES_ORDER',
        referenceId: 'so-1',
      }),
    });
  });

  it('does not reserve more than available stock', async () => {
    mocks.tx.invStock.findUnique.mockResolvedValue({
      quantity: d(20),
      reserved: d(18),
      available: d(2),
    });

    await expect(
      service.reserve(orgId, warehouseId, productId, 3)
    ).rejects.toMatchObject({
      message: 'Insufficient available stock',
      code: 'CONFLICT',
    });
    expect(mocks.tx.invStock.update).not.toHaveBeenCalled();
  });

  it('writes paired transfer movements and an audit event under one transfer reference', async () => {
    mocks.tx.invWarehouse.findMany.mockResolvedValue([
      { id: 'warehouse-1' },
      { id: 'warehouse-2' },
    ]);
    mocks.tx.invStock.findUnique
      .mockResolvedValueOnce({
        quantity: d(10),
        reserved: d(0),
        available: d(10),
      })
      .mockResolvedValueOnce(null);
    mocks.tx.invStock.upsert
      .mockResolvedValueOnce({ id: 'stock-1', quantity: d(6), available: d(6) })
      .mockResolvedValueOnce({ id: 'stock-2', quantity: d(4), available: d(4) });

    const result = await service.transfer(orgId, 'user-1', {
      fromWarehouseId: 'warehouse-1',
      toWarehouseId: 'warehouse-2',
      productId,
      quantity: 4,
    });

    expect(result.transferId).toBeTruthy();
    expect(mocks.tx.invMovement.create).toHaveBeenCalledTimes(2);
    const references = mocks.tx.invMovement.create.mock.calls.map(
      ([call]) => call.data.referenceId
    );
    expect(new Set(references).size).toBe(1);
    expect(accountingMocks.postInventoryAdjustmentJournal).not.toHaveBeenCalled();
    expect(accountingMocks.writeAudit).toHaveBeenCalledWith(mocks.tx, {
      orgId,
      userId: 'user-1',
      entityType: 'InvStock',
      entityId: 'stock-1',
      action: 'TRANSFER',
      newValues: {
        fromWarehouseId: 'warehouse-1',
        toWarehouseId: 'warehouse-2',
        productId,
        quantity: 4,
        referenceType: 'STOCK_TRANSFER',
        referenceId: result.transferId,
      },
    });
  });

  it('reads movement history from the canonical InvMovement delegate', async () => {
    mocks.listMovements.mockResolvedValue([]);

    await service.getMovements(orgId, { type: 'UNRESERVE', limit: 10 });

    expect(mocks.listMovements).toHaveBeenCalledWith({
      where: { orgId, type: 'UNRESERVE' },
      orderBy: { createdAt: 'desc' },
      take: 10,
      include: { warehouse: true, product: true },
    });
  });
});
