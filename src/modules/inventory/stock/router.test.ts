import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockGetStock,
  mockGetStockByProduct,
  mockGetStockByWarehouse,
  mockAdjustStock,
  mockReserve,
  mockRelease,
  mockTransfer,
  mockGetMovements,
} = vi.hoisted(() => ({
  mockGetStock: vi.fn(),
  mockGetStockByProduct: vi.fn(),
  mockGetStockByWarehouse: vi.fn(),
  mockAdjustStock: vi.fn(),
  mockReserve: vi.fn(),
  mockRelease: vi.fn(),
  mockTransfer: vi.fn(),
  mockGetMovements: vi.fn(),
}));

vi.mock('./service', () => ({
  StockService: class {
    getStock = mockGetStock;
    getStockByProduct = mockGetStockByProduct;
    getStockByWarehouse = mockGetStockByWarehouse;
    adjustStock = mockAdjustStock;
    reserve = mockReserve;
    release = mockRelease;
    transfer = mockTransfer;
    getMovements = mockGetMovements;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('stockRouter', () => {
  const createCaller = createCallerFactory(appRouter);
  const orgId = 'org-123';
  const authenticatedUser = {
    id: 'user-123',
    email: 'test@example.com',
    orgId,
    role: 'ADMIN',
    permissions: ['inventory.*'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getStock', () => {
    it('returns stock for product in warehouse', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockStock = {
        id: 'stock-1',
        warehouseId: 'wh-1',
        productId: 'prod-1',
        quantity: 100,
        reserved: 10,
        available: 90,
      };

      mockGetStock.mockResolvedValue(mockStock);

      const result = await caller.inventory.stock.getStock({
        warehouseId: 'wh-1',
        productId: 'prod-1',
      });

      expect(result).toEqual(mockStock);
      expect(mockGetStock).toHaveBeenCalledWith(orgId, 'wh-1', 'prod-1');
    });
  });

  describe('getStockByProduct', () => {
    it('returns stock across warehouses', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockStocks = [
        { warehouseId: 'wh-1', quantity: 100 },
        { warehouseId: 'wh-2', quantity: 50 },
      ];

      mockGetStockByProduct.mockResolvedValue(mockStocks);

      const result = await caller.inventory.stock.getStockByProduct({
        productId: 'prod-1',
      });

      expect(result).toHaveLength(2);
      expect(mockGetStockByProduct).toHaveBeenCalledWith(orgId, 'prod-1');
    });
  });

  describe('getStockByWarehouse', () => {
    it('returns all stock in warehouse', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockStocks = [
        { productId: 'prod-1', quantity: 100 },
        { productId: 'prod-2', quantity: 200 },
      ];

      mockGetStockByWarehouse.mockResolvedValue(mockStocks);

      const result = await caller.inventory.stock.getStockByWarehouse({
        warehouseId: 'wh-1',
      });

      expect(result).toHaveLength(2);
      expect(mockGetStockByWarehouse).toHaveBeenCalledWith(orgId, 'wh-1');
    });
  });

  describe('adjust', () => {
    it('increases stock (IN)', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        id: 'stock-1',
        quantity: 150,
        available: 150,
      };

      mockAdjustStock.mockResolvedValue(mockResult);

      const result = await caller.inventory.stock.adjust({
        warehouseId: 'wh-1',
        productId: 'prod-1',
        quantity: 50,
        type: 'IN',
        reason: 'Purchase receipt',
      });

      expect(result.quantity).toBe(150);
      expect(mockAdjustStock).toHaveBeenCalledWith(orgId, {
        warehouseId: 'wh-1',
        productId: 'prod-1',
        quantity: 50,
        type: 'IN',
        reason: 'Purchase receipt',
      });
    });

    it('decreases stock (OUT)', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        id: 'stock-1',
        quantity: 50,
        available: 50,
      };

      mockAdjustStock.mockResolvedValue(mockResult);

      const result = await caller.inventory.stock.adjust({
        warehouseId: 'wh-1',
        productId: 'prod-1',
        quantity: 50,
        type: 'OUT',
        reason: 'Sales shipment',
      });

      expect(result.quantity).toBe(50);
    });

    it('validates positive quantity', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.inventory.stock.adjust({
          warehouseId: 'wh-1',
          productId: 'prod-1',
          quantity: -10,
          type: 'IN',
        })
      ).rejects.toThrow();
    });
  });

  describe('reserve', () => {
    it('reserves available stock', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        id: 'stock-1',
        reserved: 30,
        available: 70,
      };

      mockReserve.mockResolvedValue(mockResult);

      const result = await caller.inventory.stock.reserve({
        warehouseId: 'wh-1',
        productId: 'prod-1',
        quantity: 20,
      });

      expect(result.reserved).toBe(30);
      expect(mockReserve).toHaveBeenCalledWith(orgId, 'wh-1', 'prod-1', 20);
    });
  });

  describe('release', () => {
    it('releases reserved stock', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        id: 'stock-1',
        reserved: 10,
        available: 90,
      };

      mockRelease.mockResolvedValue(mockResult);

      const result = await caller.inventory.stock.release({
        warehouseId: 'wh-1',
        productId: 'prod-1',
        quantity: 20,
      });

      expect(result.reserved).toBe(10);
      expect(mockRelease).toHaveBeenCalledWith(orgId, 'wh-1', 'prod-1', 20);
    });
  });

  describe('transfer', () => {
    it('transfers stock between warehouses', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        fromStock: { quantity: 50 },
        toStock: { quantity: 150 },
      };

      mockTransfer.mockResolvedValue(mockResult);

      const result = await caller.inventory.stock.transfer({
        fromWarehouseId: 'wh-1',
        toWarehouseId: 'wh-2',
        productId: 'prod-1',
        quantity: 50,
        reason: 'Rebalancing',
      });

      expect(result.fromStock.quantity).toBe(50);
      expect(result.toStock.quantity).toBe(150);
      expect(mockTransfer).toHaveBeenCalledWith(orgId, {
        fromWarehouseId: 'wh-1',
        toWarehouseId: 'wh-2',
        productId: 'prod-1',
        quantity: 50,
        reason: 'Rebalancing',
      });
    });

    it('validates different warehouses', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.inventory.stock.transfer({
          fromWarehouseId: 'wh-1',
          toWarehouseId: 'wh-1', // Same warehouse
          productId: 'prod-1',
          quantity: 50,
        })
      ).rejects.toThrow();
    });
  });

  describe('getMovements', () => {
    it('returns stock movements', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockMovements = [
        { id: 'mov-1', type: 'IN', quantity: 100 },
        { id: 'mov-2', type: 'OUT', quantity: 30 },
      ];

      mockGetMovements.mockResolvedValue(mockMovements);

      const result = await caller.inventory.stock.getMovements({
        productId: 'prod-1',
        warehouseId: 'wh-1',
      });

      expect(result).toHaveLength(2);
      expect(mockGetMovements).toHaveBeenCalledWith(orgId, {
        productId: 'prod-1',
        warehouseId: 'wh-1',
        limit: 50,
      });
    });

    it('filters by movement type', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockGetMovements.mockResolvedValue([]);

      await caller.inventory.stock.getMovements({
        type: 'IN',
        limit: 20,
      });

      expect(mockGetMovements).toHaveBeenCalledWith(orgId, {
        type: 'IN',
        limit: 20,
      });
    });
  });
});
