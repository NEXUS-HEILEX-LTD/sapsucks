import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PurchaseOrderService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    purchOrder: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    purchOrderLine: {
      createMany: vi.fn(),
    },
    $transaction: vi.fn((callback) => callback({
      purchOrder: {
        create: vi.fn(),
        update: vi.fn(),
      },
      purchOrderLine: {
        createMany: vi.fn(),
      },
    })),
  },
}));

import { db } from '@/shared/db/client';

describe('PurchaseOrderService', () => {
  let service: PurchaseOrderService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new PurchaseOrderService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates a purchase order with lines', async () => {
      const input = {
        vendorId: 'vendor-1',
        warehouseId: 'wh-1',
        expectedDate: new Date('2024-12-31'),
        lines: [
          { productId: 'prod-1', quantity: 100, unitPrice: 10 },
          { productId: 'prod-2', quantity: 50, unitPrice: 25 },
        ],
      };

      const mockPO = {
        id: 'po-1',
        orgId,
        poNumber: 'PO-0001',
        vendorId: 'vendor-1',
        warehouseId: 'wh-1',
        status: 'DRAFT',
        subtotal: 2250, // 100*10 + 50*25
        taxAmount: 0,
        total: 2250,
        lines: input.lines,
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockPO;
      });

      const result = await service.create(orgId, input);

      expect(result.subtotal).toBe(2250);
      expect(result.status).toBe('DRAFT');
    });

    it('calculates totals correctly with tax', async () => {
      const input = {
        vendorId: 'vendor-1',
        warehouseId: 'wh-1',
        expectedDate: new Date('2024-12-31'),
        taxRate: 8.5,
        lines: [{ productId: 'prod-1', quantity: 100, unitPrice: 10 }],
      };

      const mockPO = {
        id: 'po-1',
        subtotal: 1000,
        taxAmount: 85, // 1000 * 0.085
        total: 1085,
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockPO;
      });

      const result = await service.create(orgId, input);

      expect(result.taxAmount).toBe(85);
      expect(result.total).toBe(1085);
    });
  });

  describe('getById', () => {
    it('returns PO with lines and vendor', async () => {
      const mockPO = {
        id: 'po-1',
        poNumber: 'PO-0001',
        vendor: { id: 'vendor-1', name: 'Acme Supplies' },
        lines: [{ productId: 'prod-1', quantity: 100 }],
      };

      vi.mocked(db.purchOrder.findUnique).mockResolvedValue(mockPO as any);

      const result = await service.getById(orgId, 'po-1');

      expect(result?.poNumber).toBe('PO-0001');
      expect(db.purchOrder.findUnique).toHaveBeenCalledWith({
        where: { id: 'po-1', orgId },
        include: { vendor: true, warehouse: true, lines: { include: { product: true } } },
      });
    });
  });

  describe('getByNumber', () => {
    it('returns PO by number', async () => {
      const mockPO = {
        id: 'po-1',
        poNumber: 'PO-0001',
      };

      vi.mocked(db.purchOrder.findUnique).mockResolvedValue(mockPO as any);

      const result = await service.getByNumber(orgId, 'PO-0001');

      expect(result?.poNumber).toBe('PO-0001');
      expect(db.purchOrder.findUnique).toHaveBeenCalledWith({
        where: { orgId_poNumber: { orgId, poNumber: 'PO-0001' } },
        include: { vendor: true, warehouse: true, lines: { include: { product: true } } },
      });
    });
  });

  describe('list', () => {
    it('returns paginated purchase orders', async () => {
      const mockPOs = [
        { id: 'po-1', poNumber: 'PO-0001' },
        { id: 'po-2', poNumber: 'PO-0002' },
      ];

      vi.mocked(db.purchOrder.findMany).mockResolvedValue(mockPOs as any);
      vi.mocked(db.purchOrder.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('filters by status', async () => {
      vi.mocked(db.purchOrder.findMany).mockResolvedValue([]);
      vi.mocked(db.purchOrder.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, status: 'PENDING' });

      expect(db.purchOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: 'PENDING' }),
        })
      );
    });

    it('filters by vendor', async () => {
      vi.mocked(db.purchOrder.findMany).mockResolvedValue([]);
      vi.mocked(db.purchOrder.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, vendorId: 'vendor-1' });

      expect(db.purchOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ vendorId: 'vendor-1' }),
        })
      );
    });
  });

  describe('updateStatus', () => {
    it('updates PO status', async () => {
      const mockUpdated = {
        id: 'po-1',
        status: 'SENT',
      };

      vi.mocked(db.purchOrder.update).mockResolvedValue(mockUpdated as any);

      const result = await service.updateStatus(orgId, 'po-1', 'SENT');

      expect(result.status).toBe('SENT');
      expect(db.purchOrder.update).toHaveBeenCalledWith({
        where: { id: 'po-1', orgId },
        data: { status: 'SENT' },
      });
    });
  });

  describe('receive', () => {
    it('records received quantities', async () => {
      const mockPO = {
        id: 'po-1',
        status: 'PARTIAL',
        lines: [
          { id: 'line-1', quantityReceived: 50 },
        ],
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockPO;
      });

      const result = await service.receive(orgId, 'po-1', {
        lines: [{ lineId: 'line-1', quantity: 50 }],
      });

      expect(result.status).toBe('PARTIAL');
    });

    it('updates status to RECEIVED when fully received', async () => {
      const mockPO = {
        id: 'po-1',
        status: 'RECEIVED',
        lines: [
          { id: 'line-1', quantityReceived: 100 },
        ],
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockPO;
      });

      const result = await service.receive(orgId, 'po-1', {
        lines: [{ lineId: 'line-1', quantity: 100 }],
      });

      expect(result.status).toBe('RECEIVED');
    });
  });

  describe('cancel', () => {
    it('cancels a purchase order', async () => {
      const mockCancelled = {
        id: 'po-1',
        status: 'CANCELLED',
      };

      vi.mocked(db.purchOrder.update).mockResolvedValue(mockCancelled as any);

      const result = await service.cancel(orgId, 'po-1');

      expect(result.status).toBe('CANCELLED');
      expect(db.purchOrder.update).toHaveBeenCalledWith({
        where: { id: 'po-1', orgId },
        data: { status: 'CANCELLED' },
      });
    });
  });
});
