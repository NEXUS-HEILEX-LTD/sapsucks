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
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    purOrderLine: { deleteMany: vi.fn(), createMany: vi.fn() },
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

  it('pages newest first, breaking creation-time ties by id', async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);

    await service.list(orgId, { page: 3, pageSize: 10 });

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 20,
      take: 10,
    }));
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

  describe('draft editing', () => {
    const draft = {
      id: 'po-1',
      orgId,
      orderNumber: 'PO-000001',
      status: 'DRAFT',
      vendorId: 'vendor-1',
      warehouseId: 'warehouse-1',
      taxRate: new Prisma.Decimal(0),
      total: new Prisma.Decimal(3),
      lines: [
        { lineNumber: 1, productId: 'product-1', quantity: new Prisma.Decimal(1), unitCost: new Prisma.Decimal(3) },
      ],
    };

    it('replaces the lines of a draft and recomputes its totals', async () => {
      mocks.tx.purOrder.findFirst.mockResolvedValue(draft);
      mocks.tx.purOrder.update.mockResolvedValue({ id: 'po-1' });

      await service.update(orgId, 'po-1', {
        taxRate: 10,
        lines: [
          { productId: 'product-1', quantity: 4, unitCost: 2.5 },
          { productId: 'product-2', quantity: 1, unitCost: 3 },
        ],
      }, 'user-1');

      expect(mocks.tx.purOrderLine.deleteMany).toHaveBeenCalledWith({ where: { orderId: 'po-1' } });
      expect(mocks.tx.purOrderLine.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ orderId: 'po-1', lineNumber: 1, productId: 'product-1', total: 10 }),
          expect.objectContaining({ lineNumber: 2, productId: 'product-2', total: 3 }),
        ],
      });
      expect(mocks.tx.purOrder.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ subtotal: 13, taxAmount: 1.3, total: 14.3, taxRate: 10 }),
      }));
      expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ entityType: 'PurOrder', action: 'UPDATE', userId: 'user-1' }),
      });
    });

    it('retaxes the existing lines when only the tax rate changes', async () => {
      mocks.tx.purOrder.findFirst.mockResolvedValue(draft);
      mocks.tx.invProduct.findMany.mockResolvedValue([{ id: 'product-1' }]);
      mocks.tx.purOrder.update.mockResolvedValue({ id: 'po-1' });

      await service.update(orgId, 'po-1', { taxRate: 20 }, 'user-1');

      expect(mocks.tx.purOrderLine.deleteMany).not.toHaveBeenCalled();
      expect(mocks.tx.purOrder.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ subtotal: 3, taxAmount: 0.6, total: 3.6 }),
      }));
    });

    it.each(['PENDING', 'APPROVED', 'RECEIVED'])('neither edits nor deletes a %s order', async (status) => {
      mocks.tx.purOrder.findFirst.mockResolvedValue({ ...draft, status });

      await expect(service.update(orgId, 'po-1', { notes: 'x' })).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(service.delete(orgId, 'po-1')).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(mocks.tx.purOrder.update).not.toHaveBeenCalled();
      expect(mocks.tx.purOrder.delete).not.toHaveBeenCalled();
    });

    it('deletes a draft and audits it', async () => {
      mocks.tx.purOrder.findFirst.mockResolvedValue(draft);

      await service.delete(orgId, 'po-1', 'user-1');

      expect(mocks.tx.purOrder.delete).toHaveBeenCalledWith({ where: { id: 'po-1' } });
      expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'DELETE',
          oldValues: expect.objectContaining({ orderNumber: 'PO-000001' }),
        }),
      });
    });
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
