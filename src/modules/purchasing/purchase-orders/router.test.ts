import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetByNumber,
  mockList,
  mockUpdateStatus,
  mockReceive,
  mockCancel,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetByNumber: vi.fn(),
  mockList: vi.fn(),
  mockUpdateStatus: vi.fn(),
  mockReceive: vi.fn(),
  mockCancel: vi.fn(),
}));

vi.mock('./service', () => ({
  PurchaseOrderService: class {
    create = mockCreate;
    getById = mockGetById;
    getByNumber = mockGetByNumber;
    list = mockList;
    updateStatus = mockUpdateStatus;
    receive = mockReceive;
    cancel = mockCancel;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('purchaseOrdersRouter', () => {
  const createCaller = createCallerFactory(appRouter);
  const orgId = 'org-123';
  const authenticatedUser = {
    id: 'user-123',
    email: 'test@example.com',
    orgId,
    role: 'ADMIN',
    permissions: ['purchasing.*'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates purchase order with lines', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const expectedDate = new Date('2024-12-31');

      const mockPO = {
        id: 'po-1',
        poNumber: 'PO-0001',
        vendorId: 'vendor-1',
        status: 'DRAFT',
        subtotal: 1000,
        total: 1000,
      };

      mockCreate.mockResolvedValue(mockPO);

      const result = await caller.purchasing.purchaseOrders.create({
        vendorId: 'vendor-1',
        warehouseId: 'wh-1',
        expectedDate,
        lines: [{ productId: 'prod-1', quantity: 100, unitPrice: 10 }],
      });

      expect(result.status).toBe('DRAFT');
      expect(mockCreate).toHaveBeenCalledWith(orgId, {
        vendorId: 'vendor-1',
        warehouseId: 'wh-1',
        expectedDate,
        lines: [{ productId: 'prod-1', quantity: 100, unitPrice: 10 }],
      });
    });

    it('validates at least one line required', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.purchasing.purchaseOrders.create({
          vendorId: 'vendor-1',
          warehouseId: 'wh-1',
          lines: [],
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('returns PO by id', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockPO = { id: 'po-1', poNumber: 'PO-0001' };

      mockGetById.mockResolvedValue(mockPO);

      const result = await caller.purchasing.purchaseOrders.getById({ id: 'po-1' });

      expect(result?.poNumber).toBe('PO-0001');
      expect(mockGetById).toHaveBeenCalledWith(orgId, 'po-1');
    });
  });

  describe('getByNumber', () => {
    it('returns PO by number', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockPO = { id: 'po-1', poNumber: 'PO-0001' };

      mockGetByNumber.mockResolvedValue(mockPO);

      const result = await caller.purchasing.purchaseOrders.getByNumber({
        poNumber: 'PO-0001',
      });

      expect(result?.poNumber).toBe('PO-0001');
    });
  });

  describe('list', () => {
    it('returns paginated purchase orders', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        data: [{ id: 'po-1' }, { id: 'po-2' }],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      };

      mockList.mockResolvedValue(mockResult);

      const result = await caller.purchasing.purchaseOrders.list({
        page: 1,
        pageSize: 20,
      });

      expect(result.data).toHaveLength(2);
    });

    it('filters by status', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockList.mockResolvedValue({ data: [], total: 0 });

      await caller.purchasing.purchaseOrders.list({
        page: 1,
        pageSize: 20,
        status: 'PENDING',
      });

      expect(mockList).toHaveBeenCalledWith(orgId, {
        page: 1,
        pageSize: 20,
        status: 'PENDING',
      });
    });
  });

  describe('updateStatus', () => {
    it('updates PO status', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockUpdated = { id: 'po-1', status: 'SENT' };

      mockUpdateStatus.mockResolvedValue(mockUpdated);

      const result = await caller.purchasing.purchaseOrders.updateStatus({
        id: 'po-1',
        status: 'SENT',
      });

      expect(result.status).toBe('SENT');
    });
  });

  describe('receive', () => {
    it('records received quantities', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockPO = { id: 'po-1', status: 'PARTIAL' };

      mockReceive.mockResolvedValue(mockPO);

      const result = await caller.purchasing.purchaseOrders.receive({
        id: 'po-1',
        lines: [{ lineId: 'line-1', quantity: 50 }],
      });

      expect(result.status).toBe('PARTIAL');
      expect(mockReceive).toHaveBeenCalledWith(orgId, 'po-1', {
        lines: [{ lineId: 'line-1', quantity: 50 }],
      });
    });
  });

  describe('cancel', () => {
    it('cancels purchase order', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockCancelled = { id: 'po-1', status: 'CANCELLED' };

      mockCancel.mockResolvedValue(mockCancelled);

      const result = await caller.purchasing.purchaseOrders.cancel({ id: 'po-1' });

      expect(result.status).toBe('CANCELLED');
    });
  });
});
