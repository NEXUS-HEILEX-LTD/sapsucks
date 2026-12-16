import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const inventoryMocks = vi.hoisted(() => ({
  assertInventoryOwnership: vi.fn(),
  applyOnHandDelta: vi.fn(),
}));

const accountingMocks = vi.hoisted(() => ({
  postInventoryAdjustmentJournal: vi.fn(),
  writeAudit: vi.fn(),
}));

vi.mock('../stock/operations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stock/operations')>();
  return {
    ...actual,
    assertInventoryOwnership: inventoryMocks.assertInventoryOwnership,
    applyOnHandDelta: inventoryMocks.applyOnHandDelta,
  };
});

vi.mock('../accounting', () => ({
  postInventoryAdjustmentJournal:
    accountingMocks.postInventoryAdjustmentJournal,
}));

vi.mock('@/shared/db/erp', () => ({
  writeAudit: accountingMocks.writeAudit,
}));

const mocks = vi.hoisted(() => {
  const tx = {
    user: { findFirst: vi.fn() },
    invStock: { findMany: vi.fn() },
    invProduct: { findMany: vi.fn() },
    invAdjustment: { create: vi.fn(), findUniqueOrThrow: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx)
    ),
    findMany: vi.fn(),
    count: vi.fn(),
  };
});

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: mocks.transaction,
    invAdjustment: { findMany: mocks.findMany, count: mocks.count },
  },
}));

import { AdjustmentService } from './service';

const d = (value: number) => new Prisma.Decimal(value);

describe('AdjustmentService', () => {
  let service: AdjustmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AdjustmentService();
    mocks.tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    mocks.tx.invStock.findMany.mockResolvedValue([
      {
        productId: 'product-1',
        quantity: d(10),
        reserved: d(2),
      },
    ]);
    mocks.tx.invAdjustment.create.mockResolvedValue({ id: 'adjustment-1' });
    mocks.tx.invAdjustment.findUniqueOrThrow.mockResolvedValue({
      id: 'adjustment-1',
    });
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1', cost: d(4) },
    ]);
  });

  it('records old/new quantities and applies the exact delta', async () => {
    await service.create('org-1', 'user-1', {
      warehouseId: 'warehouse-1',
      reason: 'CYCLE_COUNT',
      lines: [{ productId: 'product-1', newQuantity: 7 }],
    });

    expect(mocks.tx.invAdjustment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        createdBy: 'user-1',
        lines: {
          create: [
            expect.objectContaining({
              productId: 'product-1',
              oldQty: expect.any(Prisma.Decimal),
              newQty: expect.any(Prisma.Decimal),
            }),
          ],
        },
      }),
    });
    expect(inventoryMocks.applyOnHandDelta).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        productId: 'product-1',
        type: 'ADJUSTMENT',
        delta: expect.any(Prisma.Decimal),
      })
    );
    const delta = inventoryMocks.applyOnHandDelta.mock.calls[0][1].delta;
    expect(delta.toNumber()).toBe(-3);
    expect(accountingMocks.postInventoryAdjustmentJournal).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        orgId: 'org-1',
        actorId: 'user-1',
        referenceId: 'adjustment-1',
        referenceType: 'INVENTORY_ADJUSTMENT',
        values: [
          expect.objectContaining({
            productId: 'product-1',
            delta: expect.any(Prisma.Decimal),
            unitCost: expect.any(Prisma.Decimal),
          }),
        ],
      })
    );
    expect(accountingMocks.writeAudit).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        entityType: 'InvAdjustment',
        entityId: 'adjustment-1',
        action: 'CREATE',
      })
    );
  });

  it('counts the new quantity to the four decimals stock is kept in', async () => {
    await service.create('org-1', 'user-1', {
      warehouseId: 'warehouse-1',
      reason: 'CYCLE_COUNT',
      lines: [{ productId: 'product-1', newQuantity: 7.00005 }],
    });

    const line = mocks.tx.invAdjustment.create.mock.calls[0][0].data.lines.create[0];
    expect(line.newQty.toString()).toBe('7.0001');
    const delta = inventoryMocks.applyOnHandDelta.mock.calls[0][1].delta;
    expect(delta.toString()).toBe('-2.9999');
  });

  it('moves no stock for a count that differs by less than 0.0001', async () => {
    // Unrounded, the 0.00004 movement was stored as 0 and broke inv_movements_nonzero (a 500).
    await service.create('org-1', 'user-1', {
      warehouseId: 'warehouse-1',
      reason: 'CYCLE_COUNT',
      lines: [{ productId: 'product-1', newQuantity: 10.00004 }],
    });

    expect(inventoryMocks.applyOnHandDelta).not.toHaveBeenCalled();
    const line = mocks.tx.invAdjustment.create.mock.calls[0][0].data.lines.create[0];
    expect(line.newQty.toString()).toBe('10');
  });

  it('pages newest first, breaking creation-time ties by id', async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);

    await service.list('org-1', { page: 2, pageSize: 25 });

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 25,
      take: 25,
    }));
  });

  it('does not allow an adjustment below reserved quantity', async () => {
    await expect(
      service.create('org-1', 'user-1', {
        warehouseId: 'warehouse-1',
        reason: 'CORRECTION',
        lines: [{ productId: 'product-1', newQuantity: 1 }],
      })
    ).rejects.toMatchObject({
      message: expect.stringContaining('below its reserved quantity'),
      code: 'CONFLICT',
    });

    expect(mocks.tx.invAdjustment.create).not.toHaveBeenCalled();
  });
});
