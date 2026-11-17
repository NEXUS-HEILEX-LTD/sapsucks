import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const tx = {
    organization: { findUnique: vi.fn() },
    documentSequence: { upsert: vi.fn() },
    purVendor: { findFirst: vi.fn() },
    invWarehouse: { findMany: vi.fn() },
    invProduct: { findMany: vi.fn() },
    purOrder: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    auditLog: { create: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx)
    ),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
  };
});

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: mocks.transaction,
    purOrder: {
      findUnique: mocks.findUnique,
      findMany: mocks.findMany,
      count: mocks.count,
    },
  },
}));

import { PurchaseOrderService } from './service';

describe('PurchaseOrderService', () => {
  const orgId = 'org-1';
  let service: PurchaseOrderService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new PurchaseOrderService();
    mocks.tx.organization.findUnique.mockResolvedValue({
      settings: { currency: 'USD' },
    });
    mocks.tx.purVendor.findFirst.mockResolvedValue({ id: 'vendor-1' });
    mocks.tx.documentSequence.upsert.mockResolvedValue({ nextValue: 2 });
    mocks.tx.invWarehouse.findMany.mockResolvedValue([{ id: 'warehouse-1' }]);
    mocks.tx.invProduct.findMany.mockResolvedValue([
      { id: 'product-1' },
      { id: 'product-2' },
    ]);
    mocks.tx.purOrder.create.mockImplementation(async ({ data }) => ({
      id: 'po-1',
      status: 'DRAFT',
      ...data,
    }));
  });

  it('creates canonical PurOrder/PurOrderLine data with Decimal totals', async () => {
    const result = await service.create(orgId, {
      vendorId: 'vendor-1',
      warehouseId: 'warehouse-1',
      taxRate: 10,
      lines: [
        { productId: 'product-1', quantity: 2, unitCost: 12.5 },
        { productId: 'product-2', quantity: 1, unitCost: 5 },
      ],
    });

    expect((result.subtotal as Prisma.Decimal).toNumber()).toBe(30);
    expect((result.taxAmount as Prisma.Decimal).toNumber()).toBe(3);
    expect((result.total as Prisma.Decimal).toNumber()).toBe(33);
    expect(mocks.tx.purOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        vendorId: 'vendor-1',
        warehouseId: 'warehouse-1',
        orderNumber: 'PO-000001',
        lines: {
          create: [
            expect.objectContaining({
              lineNumber: 1,
              productId: 'product-1',
              unitCost: 12.5,
            }),
            expect.objectContaining({
              lineNumber: 2,
              productId: 'product-2',
              unitCost: 5,
            }),
          ],
        },
      }),
      include: expect.any(Object),
    });
    expect(mocks.tx.documentSequence.upsert).toHaveBeenCalledWith({
      where: { orgId_type: { orgId, type: 'PURCHASE_ORDER' } },
      create: { orgId, type: 'PURCHASE_ORDER', nextValue: 2 },
      update: { nextValue: { increment: 1 } },
      select: { nextValue: true },
    });
  });

  it('rejects a vendor outside the tenant before creating an order', async () => {
    mocks.tx.purVendor.findFirst.mockResolvedValue(null);

    await expect(
      service.create(orgId, {
        vendorId: 'other-vendor',
        warehouseId: 'warehouse-1',
        lines: [{ productId: 'product-1', quantity: 1, unitCost: 1 }],
      })
    ).rejects.toMatchObject({
      message: 'Vendor not found or inactive',
      code: 'NOT_FOUND',
    });
    expect(mocks.tx.purOrder.create).not.toHaveBeenCalled();
  });

  it('rejects a purchase order outside the organization base currency', async () => {
    await expect(
      service.create(orgId, {
        vendorId: 'vendor-1',
        warehouseId: 'warehouse-1',
        currency: 'EUR',
        lines: [{ productId: 'product-1', quantity: 1, unitCost: 1 }],
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(mocks.tx.purOrder.create).not.toHaveBeenCalled();
  });

  it('uses the canonical organization/order-number selector', async () => {
    mocks.findUnique.mockResolvedValue(null);

    await service.getByNumber(orgId, 'PO-100');

    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: { orgId_orderNumber: { orgId, orderNumber: 'PO-100' } },
      include: expect.any(Object),
    });
  });

  it('audits creation with the acting user and order total', async () => {
    await service.create(orgId, {
      vendorId: 'vendor-1',
      warehouseId: 'warehouse-1',
      lines: [
        { productId: 'product-1', quantity: 2, unitCost: 2.5 },
        { productId: 'product-2', quantity: 1, unitCost: 5 },
      ],
    }, 'user-1');

    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        userId: 'user-1',
        entityType: 'PurOrder',
        entityId: 'po-1',
        action: 'CREATE',
        newValues: expect.objectContaining({ total: 10 }),
      }),
    });
  });

  it.each([
    ['DRAFT', 'PENDING', 'SUBMIT'],
    ['PENDING', 'APPROVED', 'APPROVE'],
    ['APPROVED', 'SENT', 'SEND'],
    ['SENT', 'CANCELLED', 'CANCEL'],
  ] as const)('audits %s -> %s as %s with the approver', async (from, to, action) => {
    mocks.tx.purOrder.findUnique.mockResolvedValue({
      id: 'po-1',
      orgId,
      orderNumber: 'PO-000001',
      status: from,
      total: new Prisma.Decimal(10),
    });
    mocks.tx.purOrder.update.mockResolvedValue({ id: 'po-1', status: to });

    await service.updateStatus(orgId, 'po-1', to, 'approver-1');

    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'approver-1',
        entityType: 'PurOrder',
        entityId: 'po-1',
        action,
        oldValues: { status: from },
        newValues: expect.objectContaining({ status: to }),
      }),
    });
  });

  it('does not audit a rejected transition', async () => {
    mocks.tx.purOrder.findUnique.mockResolvedValue({
      id: 'po-1', orgId, orderNumber: 'PO-000001', status: 'DRAFT', total: new Prisma.Decimal(10),
    });

    await expect(service.updateStatus(orgId, 'po-1', 'APPROVED', 'user-1')).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(mocks.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it.each(['PARTIAL', 'RECEIVED'] as const)(
    'reserves the %s status for the receipt workflow',
    async (status) => {
      mocks.tx.purOrder.findUnique.mockResolvedValue({
        id: 'po-1',
        orgId,
        status: 'SENT',
      });

      await expect(
        service.updateStatus(orgId, 'po-1', status)
      ).rejects.toMatchObject({
        message: 'PARTIAL and RECEIVED statuses are managed by purchase receipts',
        code: 'CONFLICT',
      });
      expect(mocks.tx.purOrder.update).not.toHaveBeenCalled();
    }
  );
});
