import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OrderService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    salesOrder: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    salesOrderLine: {
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    salesQuote: {
      update: vi.fn(),
    },
  },
}));

import { db } from '@/shared/db/client';

describe('OrderService', () => {
  let service: OrderService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new OrderService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates an order with required fields', async () => {
      const input = {
        customerId: 'cust-1',
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 10 },
        ],
      };

      const mockOrder = {
        id: 'order-1',
        orgId,
        customerId: 'cust-1',
        orderNumber: 'SO-000001',
        status: 'DRAFT',
        subtotal: 20,
        taxAmount: 0,
        total: 20,
        currency: 'USD',
        notes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        lines: [
          { id: 'line-1', productId: 'prod-1', quantity: 2, unitPrice: 10, discount: 0, total: 20 },
        ],
      };

      vi.mocked(db.salesOrder.create).mockResolvedValue(mockOrder);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockOrder);
      expect(db.salesOrder.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orgId,
          customerId: 'cust-1',
          orderNumber: expect.stringMatching(/^SO-/),
          subtotal: 20,
          total: 20,
        }),
        include: { lines: { include: { product: true } }, customer: true, quote: true },
      });
    });

    it('creates order from quote', async () => {
      const input = {
        customerId: 'cust-1',
        quoteId: 'quote-1',
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 10 },
        ],
      };

      const mockOrder = {
        id: 'order-1',
        quoteId: 'quote-1',
      };

      vi.mocked(db.salesOrder.create).mockResolvedValue(mockOrder as any);
      vi.mocked(db.salesQuote.update).mockResolvedValue({} as any);

      const result = await service.create(orgId, input);

      expect(db.salesOrder.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quoteId: 'quote-1',
        }),
        include: expect.any(Object),
      });
      expect(db.salesQuote.update).toHaveBeenCalledWith({
        where: { id: 'quote-1' },
        data: { status: 'CONVERTED' },
      });
    });

    it('calculates totals with discount', async () => {
      const input = {
        customerId: 'cust-1',
        lines: [
          { productId: 'prod-1', quantity: 2, unitPrice: 100, discount: 10 },
        ],
      };

      const mockOrder = {
        id: 'order-1',
        subtotal: 180,
        total: 180,
      };

      vi.mocked(db.salesOrder.create).mockResolvedValue(mockOrder as any);

      await service.create(orgId, input);

      expect(db.salesOrder.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subtotal: 180,
          total: 180,
        }),
        include: expect.any(Object),
      });
    });
  });

  describe('getById', () => {
    it('returns order with lines and customer', async () => {
      const mockOrder = {
        id: 'order-1',
        orgId,
        orderNumber: 'SO-000001',
        customer: { id: 'cust-1', name: 'Acme Corp' },
        lines: [
          { id: 'line-1', product: { id: 'prod-1', name: 'Widget' } },
        ],
      };

      vi.mocked(db.salesOrder.findUnique).mockResolvedValue(mockOrder as any);

      const result = await service.getById(orgId, 'order-1');

      expect(result).toEqual(mockOrder);
      expect(db.salesOrder.findUnique).toHaveBeenCalledWith({
        where: { id: 'order-1', orgId },
        include: { lines: { include: { product: true } }, customer: true, quote: true },
      });
    });
  });

  describe('getByNumber', () => {
    it('returns order by order number', async () => {
      const mockOrder = {
        id: 'order-1',
        orderNumber: 'SO-000001',
      };

      vi.mocked(db.salesOrder.findUnique).mockResolvedValue(mockOrder as any);

      const result = await service.getByNumber(orgId, 'SO-000001');

      expect(result?.orderNumber).toBe('SO-000001');
      expect(db.salesOrder.findUnique).toHaveBeenCalledWith({
        where: { orgId_orderNumber: { orgId, orderNumber: 'SO-000001' } },
        include: { lines: { include: { product: true } }, customer: true, quote: true },
      });
    });
  });

  describe('list', () => {
    it('returns paginated orders', async () => {
      const mockOrders = [
        { id: 'order-1', orderNumber: 'SO-000001' },
        { id: 'order-2', orderNumber: 'SO-000002' },
      ];

      vi.mocked(db.salesOrder.findMany).mockResolvedValue(mockOrders as any);
      vi.mocked(db.salesOrder.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('filters by status', async () => {
      vi.mocked(db.salesOrder.findMany).mockResolvedValue([]);
      vi.mocked(db.salesOrder.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, status: 'CONFIRMED' });

      expect(db.salesOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'CONFIRMED',
          }),
        })
      );
    });

    it('filters by customerId', async () => {
      vi.mocked(db.salesOrder.findMany).mockResolvedValue([]);
      vi.mocked(db.salesOrder.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, customerId: 'cust-1' });

      expect(db.salesOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            customerId: 'cust-1',
          }),
        })
      );
    });
  });

  describe('updateStatus', () => {
    it('updates order status', async () => {
      const mockUpdated = {
        id: 'order-1',
        status: 'CONFIRMED',
      };

      vi.mocked(db.salesOrder.update).mockResolvedValue(mockUpdated as any);

      const result = await service.updateStatus(orgId, 'order-1', 'CONFIRMED');

      expect(result.status).toBe('CONFIRMED');
      expect(db.salesOrder.update).toHaveBeenCalledWith({
        where: { id: 'order-1', orgId },
        data: { status: 'CONFIRMED' },
        include: { lines: { include: { product: true } }, customer: true, quote: true },
      });
    });
  });

  describe('updateLines', () => {
    it('replaces all lines with new ones', async () => {
      const newLines = [
        { productId: 'prod-1', quantity: 3, unitPrice: 15 },
        { productId: 'prod-2', quantity: 1, unitPrice: 50 },
      ];

      vi.mocked(db.salesOrderLine.deleteMany).mockResolvedValue({ count: 1 });
      vi.mocked(db.salesOrderLine.createMany).mockResolvedValue({ count: 2 });
      vi.mocked(db.salesOrder.update).mockResolvedValue({
        id: 'order-1',
        subtotal: 95,
        total: 95,
        lines: newLines,
      } as any);

      const result = await service.updateLines(orgId, 'order-1', newLines);

      expect(db.salesOrderLine.deleteMany).toHaveBeenCalledWith({
        where: { orderId: 'order-1' },
      });
      expect(db.salesOrderLine.createMany).toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('updates order metadata', async () => {
      const mockUpdated = {
        id: 'order-1',
        notes: 'Updated notes',
      };

      vi.mocked(db.salesOrder.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'order-1', {
        notes: 'Updated notes',
      });

      expect(result.notes).toBe('Updated notes');
    });
  });
});
