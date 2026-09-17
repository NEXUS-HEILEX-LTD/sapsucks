import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetByNumber,
  mockList,
  mockUpdateStatus,
  mockReverseShipment,
  mockUpdateLines,
  mockUpdate,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetByNumber: vi.fn(),
  mockList: vi.fn(),
  mockUpdateStatus: vi.fn(),
  mockReverseShipment: vi.fn(),
  mockUpdateLines: vi.fn(),
  mockUpdate: vi.fn(),
}));

vi.mock('./service', () => ({
  OrderService: class {
    create = mockCreate;
    getById = mockGetById;
    getByNumber = mockGetByNumber;
    list = mockList;
    updateStatus = mockUpdateStatus;
    reverseShipment = mockReverseShipment;
    updateLines = mockUpdateLines;
    update = mockUpdate;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('orders router', () => {
  const createCaller = createCallerFactory(appRouter);
  const authenticatedUser = {
    id: 'user-123',
    email: 'test@example.com',
    orgId: 'org-456',
    role: 'ADMIN',
    permissions: ['sales.*'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.sales.orders.create({
          customerId: 'cust-1',
          warehouseId: 'warehouse-1',
          lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('creates an order', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockCreate.mockResolvedValue({
        id: 'order-789',
        orgId: 'org-456',
        customerId: 'cust-1',
        orderNumber: 'SO-000001',
        status: 'DRAFT',
        total: 10,
      });

      const result = await caller.sales.orders.create({
        customerId: 'cust-1',
        warehouseId: 'warehouse-1',
        lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
      });

      expect(result.id).toBe('order-789');
      expect(mockCreate).toHaveBeenCalledWith(
        'org-456',
        {
          customerId: 'cust-1',
          warehouseId: 'warehouse-1',
          lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
        },
        'user-123'
      );
    });

    it('reserves quote conversion for the createFromQuote endpoint', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(caller.sales.orders.create({
        customerId: 'cust-1',
        warehouseId: 'warehouse-1',
        quoteId: 'quote-1',
        lines: [{ productId: 'prod-1', quantity: 1, unitPrice: 10 }],
      } as never)).rejects.toThrow();
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('validates at least one line is required', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.orders.create({
          customerId: 'cust-1',
          warehouseId: 'warehouse-1',
          lines: [],
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('returns order by id', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetById.mockResolvedValue({
        id: 'order-123',
        orderNumber: 'SO-000001',
      });

      const result = await caller.sales.orders.getById({ id: 'order-123' });

      expect(result?.id).toBe('order-123');
      expect(mockGetById).toHaveBeenCalledWith('org-456', 'order-123');
    });
  });

  describe('getByNumber', () => {
    it('returns order by order number', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetByNumber.mockResolvedValue({
        id: 'order-123',
        orderNumber: 'SO-000001',
      });

      const result = await caller.sales.orders.getByNumber({
        orderNumber: 'SO-000001',
      });

      expect(result?.orderNumber).toBe('SO-000001');
      expect(mockGetByNumber).toHaveBeenCalledWith('org-456', 'SO-000001');
    });
  });

  describe('list', () => {
    it('returns paginated list', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [{ id: 'order-1' }, { id: 'order-2' }],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });

      const result = await caller.sales.orders.list({});

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('passes filter options', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [],
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 0,
      });

      await caller.sales.orders.list({
        page: 2,
        pageSize: 10,
        status: 'CONFIRMED',
        customerId: 'cust-1',
      });

      expect(mockList).toHaveBeenCalledWith('org-456', {
        page: 2,
        pageSize: 10,
        status: 'CONFIRMED',
        customerId: 'cust-1',
      });
    });
  });

  describe('updateStatus', () => {
    it('updates order status', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdateStatus.mockResolvedValue({
        id: 'order-123',
        status: 'CONFIRMED',
      });

      const result = await caller.sales.orders.updateStatus({
        id: 'order-123',
        status: 'CONFIRMED',
      });

      expect(result.status).toBe('CONFIRMED');
      expect(mockUpdateStatus).toHaveBeenCalledWith('org-456', 'order-123', 'CONFIRMED', 'user-123');
    });

    it('validates status is valid enum value', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.sales.orders.updateStatus({
          id: 'order-123',
          status: 'INVALID' as never,
        })
      ).rejects.toThrow();
    });
  });

  describe('reverseShipment', () => {
    it('passes the tenant, order, normalized reason, and actor to the guarded workflow', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockReverseShipment.mockResolvedValue({ id: 'order-123', status: 'CONFIRMED' });

      const result = await caller.sales.orders.reverseShipment({
        id: 'order-123',
        reason: '  Carrier pickup was recorded in error  ',
      });

      expect(result.status).toBe('CONFIRMED');
      expect(mockReverseShipment).toHaveBeenCalledWith(
        'org-456',
        'order-123',
        'Carrier pickup was recorded in error',
        'user-123'
      );
    });

    it('requires sales order update permission', async () => {
      const caller = createCaller({
        user: { ...authenticatedUser, role: 'VIEWER', permissions: [] },
      });

      await expect(caller.sales.orders.reverseShipment({
        id: 'order-123',
        reason: 'Carrier error',
      })).rejects.toThrow('Insufficient permissions');
      expect(mockReverseShipment).not.toHaveBeenCalled();
    });
  });

  describe('updateLines', () => {
    it('replaces order lines', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdateLines.mockResolvedValue({
        id: 'order-123',
        total: 95,
      });

      const result = await caller.sales.orders.updateLines({
        id: 'order-123',
        lines: [
          { productId: 'prod-1', quantity: 3, unitPrice: 15 },
          { productId: 'prod-2', quantity: 1, unitPrice: 50 },
        ],
      });

      expect(result.total).toBe(95);
      expect(mockUpdateLines).toHaveBeenCalledWith(
        'org-456',
        'order-123',
        [
          { productId: 'prod-1', quantity: 3, unitPrice: 15 },
          { productId: 'prod-2', quantity: 1, unitPrice: 50 },
        ],
        'user-123'
      );
    });
  });

  describe('update', () => {
    it('updates order metadata', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdate.mockResolvedValue({
        id: 'order-123',
        notes: 'Updated',
      });

      const result = await caller.sales.orders.update({
        id: 'order-123',
        notes: 'Updated',
      });

      expect(result.notes).toBe('Updated');
      expect(mockUpdate).toHaveBeenCalledWith(
        'org-456',
        'order-123',
        { notes: 'Updated' },
        'user-123'
      );
    });
  });
});
