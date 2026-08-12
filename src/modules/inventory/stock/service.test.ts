import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StockService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    invStock: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    invStockMovement: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn((callback) => callback({
      invStock: {
        findUnique: vi.fn(),
        update: vi.fn(),
        upsert: vi.fn(),
      },
      invStockMovement: {
        create: vi.fn(),
      },
    })),
  },
}));

import { db } from '@/shared/db/client';

describe('StockService', () => {
  let service: StockService;
  const orgId = 'org-123';
  const warehouseId = 'wh-1';
  const productId = 'prod-1';

  beforeEach(() => {
    service = new StockService();
    vi.clearAllMocks();
  });

  describe('getStock', () => {
    it('returns stock for product in warehouse', async () => {
      const mockStock = {
        id: 'stock-1',
        orgId,
        warehouseId,
        productId,
        quantity: 100,
        reserved: 10,
        available: 90,
      };

      vi.mocked(db.invStock.findUnique).mockResolvedValue(mockStock);

      const result = await service.getStock(orgId, warehouseId, productId);

      expect(result).toEqual(mockStock);
      expect(db.invStock.findUnique).toHaveBeenCalledWith({
        where: {
          orgId_warehouseId_productId: { orgId, warehouseId, productId },
        },
      });
    });

    it('returns null if no stock record exists', async () => {
      vi.mocked(db.invStock.findUnique).mockResolvedValue(null);

      const result = await service.getStock(orgId, warehouseId, productId);

      expect(result).toBeNull();
    });
  });

  describe('getStockByProduct', () => {
    it('returns stock across all warehouses for product', async () => {
      const mockStocks = [
        { id: 'stock-1', warehouseId: 'wh-1', quantity: 100 },
        { id: 'stock-2', warehouseId: 'wh-2', quantity: 50 },
      ];

      vi.mocked(db.invStock.findMany).mockResolvedValue(mockStocks as any);

      const result = await service.getStockByProduct(orgId, productId);

      expect(result).toHaveLength(2);
      expect(db.invStock.findMany).toHaveBeenCalledWith({
        where: { orgId, productId },
        include: { warehouse: true },
      });
    });
  });

  describe('getStockByWarehouse', () => {
    it('returns all stock in a warehouse', async () => {
      const mockStocks = [
        { id: 'stock-1', productId: 'prod-1', quantity: 100 },
        { id: 'stock-2', productId: 'prod-2', quantity: 200 },
      ];

      vi.mocked(db.invStock.findMany).mockResolvedValue(mockStocks as any);

      const result = await service.getStockByWarehouse(orgId, warehouseId);

      expect(result).toHaveLength(2);
      expect(db.invStock.findMany).toHaveBeenCalledWith({
        where: { orgId, warehouseId },
        include: { product: true },
      });
    });
  });

  describe('adjustStock', () => {
    it('increases stock quantity', async () => {
      const mockUpdated = {
        id: 'stock-1',
        quantity: 150,
        available: 140,
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockUpdated;
      });

      const result = await service.adjustStock(orgId, {
        warehouseId,
        productId,
        quantity: 50,
        type: 'IN',
        reason: 'Purchase Order PO-001',
      });

      expect(result.quantity).toBe(150);
    });

    it('decreases stock quantity', async () => {
      const mockUpdated = {
        id: 'stock-1',
        quantity: 50,
        available: 40,
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockUpdated;
      });

      const result = await service.adjustStock(orgId, {
        warehouseId,
        productId,
        quantity: 50,
        type: 'OUT',
        reason: 'Sales Order SO-001',
      });

      expect(result.quantity).toBe(50);
    });

    it('creates stock record if none exists', async () => {
      const mockCreated = {
        id: 'stock-new',
        quantity: 100,
        reserved: 0,
        available: 100,
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockCreated;
      });

      const result = await service.adjustStock(orgId, {
        warehouseId,
        productId,
        quantity: 100,
        type: 'IN',
        reason: 'Initial stock',
      });

      expect(result.quantity).toBe(100);
    });
  });

  describe('reserve', () => {
    it('reserves available stock', async () => {
      const mockStock = {
        id: 'stock-1',
        quantity: 100,
        reserved: 10,
        available: 90,
      };

      const mockUpdated = {
        id: 'stock-1',
        quantity: 100,
        reserved: 30,
        available: 70,
      };

      vi.mocked(db.invStock.findUnique).mockResolvedValue(mockStock);
      vi.mocked(db.invStock.update).mockResolvedValue(mockUpdated);

      const result = await service.reserve(orgId, warehouseId, productId, 20);

      expect(result.reserved).toBe(30);
      expect(result.available).toBe(70);
    });

    it('throws error if insufficient available stock', async () => {
      const mockStock = {
        id: 'stock-1',
        quantity: 100,
        reserved: 90,
        available: 10,
      };

      vi.mocked(db.invStock.findUnique).mockResolvedValue(mockStock);

      await expect(
        service.reserve(orgId, warehouseId, productId, 20)
      ).rejects.toThrow('Insufficient available stock');
    });

    it('throws error if no stock record exists', async () => {
      vi.mocked(db.invStock.findUnique).mockResolvedValue(null);

      await expect(
        service.reserve(orgId, warehouseId, productId, 20)
      ).rejects.toThrow('Stock record not found');
    });
  });

  describe('release', () => {
    it('releases reserved stock', async () => {
      const mockStock = {
        id: 'stock-1',
        quantity: 100,
        reserved: 30,
        available: 70,
      };

      const mockUpdated = {
        id: 'stock-1',
        quantity: 100,
        reserved: 10,
        available: 90,
      };

      vi.mocked(db.invStock.findUnique).mockResolvedValue(mockStock);
      vi.mocked(db.invStock.update).mockResolvedValue(mockUpdated);

      const result = await service.release(orgId, warehouseId, productId, 20);

      expect(result.reserved).toBe(10);
      expect(result.available).toBe(90);
    });

    it('throws error if releasing more than reserved', async () => {
      const mockStock = {
        id: 'stock-1',
        quantity: 100,
        reserved: 10,
        available: 90,
      };

      vi.mocked(db.invStock.findUnique).mockResolvedValue(mockStock);

      await expect(
        service.release(orgId, warehouseId, productId, 20)
      ).rejects.toThrow('Cannot release more than reserved');
    });
  });

  describe('transfer', () => {
    it('transfers stock between warehouses', async () => {
      const mockResult = {
        fromStock: { quantity: 50, available: 50 },
        toStock: { quantity: 150, available: 150 },
      };

      vi.mocked(db.$transaction).mockImplementation(async (callback: any) => {
        return mockResult;
      });

      const result = await service.transfer(orgId, {
        fromWarehouseId: 'wh-1',
        toWarehouseId: 'wh-2',
        productId,
        quantity: 50,
        reason: 'Rebalancing inventory',
      });

      expect(result.fromStock.quantity).toBe(50);
      expect(result.toStock.quantity).toBe(150);
    });
  });

  describe('getMovements', () => {
    it('returns stock movements for product', async () => {
      const mockMovements = [
        { id: 'mov-1', type: 'IN', quantity: 100 },
        { id: 'mov-2', type: 'OUT', quantity: 30 },
      ];

      vi.mocked(db.invStockMovement.findMany).mockResolvedValue(mockMovements as any);

      const result = await service.getMovements(orgId, {
        productId,
        warehouseId,
        limit: 50,
      });

      expect(result).toHaveLength(2);
      expect(db.invStockMovement.findMany).toHaveBeenCalledWith({
        where: { orgId, productId, warehouseId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { warehouse: true, product: true },
      });
    });
  });
});
