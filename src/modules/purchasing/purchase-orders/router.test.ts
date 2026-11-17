import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  getById: vi.fn(),
  getByNumber: vi.fn(),
  list: vi.fn(),
  updateStatus: vi.fn(),
  receive: vi.fn(),
  cancel: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('./service', () => ({
  PurchaseOrderService: class {
    create = mocks.create;
    getById = mocks.getById;
    getByNumber = mocks.getByNumber;
    list = mocks.list;
    updateStatus = mocks.updateStatus;
    receive = mocks.receive;
    cancel = mocks.cancel;
    update = mocks.update;
    delete = mocks.delete;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('purchaseOrdersRouter', () => {
  const createCaller = createCallerFactory(appRouter);
  const user = {
    id: 'user-1',
    email: 'buyer@example.com',
    orgId: 'org-1',
    role: 'ADMIN',
    permissions: ['purchasing.*'],
  };

  beforeEach(() => vi.clearAllMocks());

  it('edits a draft with the acting user', async () => {
    mocks.update.mockResolvedValue({ id: 'po-1', status: 'DRAFT' });
    const caller = createCaller({ user });

    await caller.purchasing.purchaseOrders.update({
      id: 'po-1',
      expectedDate: null,
      lines: [{ productId: 'product-1', quantity: 2, unitCost: 5 }],
    });

    expect(mocks.update).toHaveBeenCalledWith(user.orgId, 'po-1', {
      expectedDate: null,
      lines: [{ productId: 'product-1', quantity: 2, unitCost: 5 }],
    }, user.id);
  });

  it('deletes a draft only with the delete permission', async () => {
    mocks.delete.mockResolvedValue(undefined);

    await expect(createCaller({ user }).purchasing.purchaseOrders.delete({ id: 'po-1' }))
      .resolves.toEqual({ success: true });
    expect(mocks.delete).toHaveBeenCalledWith(user.orgId, 'po-1', user.id);

    const warehouseUser = { ...user, role: 'WAREHOUSE', permissions: ['purchasing.purchase-orders.read'] };
    await expect(createCaller({ user: warehouseUser }).purchasing.purchaseOrders.delete({ id: 'po-1' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createCaller({ user: warehouseUser }).purchasing.purchaseOrders.update({ id: 'po-1', notes: 'x' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('accepts canonical unitCost lines', async () => {
    mocks.create.mockResolvedValue({ id: 'po-1', status: 'DRAFT' });
    const caller = createCaller({ user });

    await caller.purchasing.purchaseOrders.create({
      vendorId: 'vendor-1',
      warehouseId: 'warehouse-1',
      lines: [{ productId: 'product-1', quantity: 2, unitCost: 5 }],
    });

    expect(mocks.create).toHaveBeenCalledWith(user.orgId, {
      vendorId: 'vendor-1',
      warehouseId: 'warehouse-1',
      lines: [{ productId: 'product-1', quantity: 2, unitCost: 5 }],
    }, user.id);
  });

  it('uses orderNumber rather than the stale poNumber contract', async () => {
    mocks.getByNumber.mockResolvedValue({ orderNumber: 'PO-100' });
    const caller = createCaller({ user });

    await caller.purchasing.purchaseOrders.getByNumber({ orderNumber: 'PO-100' });

    expect(mocks.getByNumber).toHaveBeenCalledWith(user.orgId, 'PO-100');
  });

  it('passes the authenticated receiver into compatibility receive', async () => {
    mocks.receive.mockResolvedValue({ receipt: { id: 'receipt-1' } });
    const caller = createCaller({ user });

    await caller.purchasing.purchaseOrders.receive({
      id: 'po-1',
      lines: [{ lineId: 'line-1', quantity: 2 }],
    });

    expect(mocks.receive).toHaveBeenCalledWith(user.orgId, user.id, 'po-1', {
      lines: [{ lineId: 'line-1', quantity: 2 }],
    });
  });

  it('accepts the APPROVED lifecycle status', async () => {
    mocks.updateStatus.mockResolvedValue({ id: 'po-1', status: 'APPROVED' });
    const caller = createCaller({ user });

    const result = await caller.purchasing.purchaseOrders.updateStatus({
      id: 'po-1',
      status: 'APPROVED',
    });

    expect(result.status).toBe('APPROVED');
  });

  it.each(['PARTIAL', 'RECEIVED'] as const)(
    'rejects direct %s status updates before calling the service',
    async (status) => {
      const caller = createCaller({ user });

      await expect(
        caller.purchasing.purchaseOrders.updateStatus({
          id: 'po-1',
          status: status as never,
        })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(mocks.updateStatus).not.toHaveBeenCalled();
    }
  );
});
