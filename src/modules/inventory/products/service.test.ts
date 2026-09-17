import { Prisma } from '@prisma/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProductService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    $transaction: vi.fn(),
    invProduct: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    invStock: { aggregate: vi.fn() },
  },
}));

import { db } from '@/shared/db/client';

describe('ProductService', () => {
  let service: ProductService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new ProductService();
    vi.clearAllMocks();
    vi.mocked(db.$transaction).mockImplementation(
      (async (callback: (tx: typeof db) => unknown) => callback(db)) as never
    );
    vi.mocked(db.invProduct.findUnique).mockResolvedValue({
      id: 'prod-1',
      orgId,
      cost: new Prisma.Decimal(0),
      deletedAt: null,
    } as never);
    vi.mocked(db.invStock.aggregate).mockResolvedValue({
      _sum: { quantity: new Prisma.Decimal(0) },
    } as never);
  });

  describe('create', () => {
    it('creates a product with required fields', async () => {
      const input = {
        sku: 'PROD-001',
        name: 'Widget A',
      };

      const mockProduct = {
        id: 'prod-1',
        orgId,
        ...input,
        description: null,
        unit: 'EA',
        cost: new Prisma.Decimal(0),
        category: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.invProduct.create).mockResolvedValue(mockProduct);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockProduct);
      expect(db.invProduct.create).toHaveBeenCalledWith({
        data: {
          orgId,
          sku: 'PROD-001',
          name: 'Widget A',
          description: undefined,
          unit: undefined,
          cost: undefined,
          category: undefined,
        },
      });
    });

    it('creates a product with all optional fields', async () => {
      const input = {
        sku: 'PROD-002',
        name: 'Gadget B',
        description: 'A cool gadget',
        unit: 'BOX',
        cost: 25.5,
        category: 'Electronics',
      };

      const mockProduct = {
        id: 'prod-2',
        orgId,
        ...input,
        cost: new Prisma.Decimal(25.5),
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.invProduct.create).mockResolvedValue(mockProduct);

      const result = await service.create(orgId, input);

      expect(result.description).toBe('A cool gadget');
      expect(result.unit).toBe('BOX');
      expect(result.cost.toNumber()).toBe(25.5);
      expect(result.category).toBe('Electronics');
    });
  });

  describe('getById', () => {
    it('returns product by id excluding soft deleted', async () => {
      const mockProduct = {
        id: 'prod-1',
        orgId,
        sku: 'PROD-001',
        name: 'Widget A',
        description: null,
        unit: 'EA',
        cost: new Prisma.Decimal(0),
        category: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.invProduct.findUnique).mockResolvedValue(mockProduct);

      const result = await service.getById(orgId, 'prod-1');

      expect(result).toEqual(mockProduct);
      expect(db.invProduct.findUnique).toHaveBeenCalledWith({
        where: { id: 'prod-1', orgId, deletedAt: null },
      });
    });

    it('returns null for non-existent product', async () => {
      vi.mocked(db.invProduct.findUnique).mockResolvedValue(null);

      const result = await service.getById(orgId, 'non-existent');

      expect(result).toBeNull();
    });
  });

  describe('getBySku', () => {
    it('returns product by SKU', async () => {
      const mockProduct = {
        id: 'prod-1',
        orgId,
        sku: 'PROD-001',
        name: 'Widget A',
        description: null,
        unit: 'EA',
        cost: new Prisma.Decimal(0),
        category: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.invProduct.findUnique).mockResolvedValue(mockProduct);

      const result = await service.getBySku(orgId, 'PROD-001');

      expect(result).toEqual(mockProduct);
      expect(db.invProduct.findUnique).toHaveBeenCalledWith({
        where: { orgId_sku: { orgId, sku: 'PROD-001' }, deletedAt: null },
      });
    });
  });

  describe('list', () => {
    it('returns paginated products', async () => {
      const mockProducts = [
        { id: 'prod-1', name: 'Product A', sku: 'SKU-001' },
        { id: 'prod-2', name: 'Product B', sku: 'SKU-002' },
      ];

      vi.mocked(db.invProduct.findMany).mockResolvedValue(mockProducts as never);
      vi.mocked(db.invProduct.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
      expect(result.page).toBe(1);
      expect(result.pageSize).toBe(20);
      expect(result.totalPages).toBe(1);
    });

    it('calculates correct pagination offset', async () => {
      vi.mocked(db.invProduct.findMany).mockResolvedValue([]);
      vi.mocked(db.invProduct.count).mockResolvedValue(50);

      await service.list(orgId, { page: 3, pageSize: 10 });

      expect(db.invProduct.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 20,
          take: 10,
        })
      );
    });

    it('filters by search term on name, sku, and description', async () => {
      vi.mocked(db.invProduct.findMany).mockResolvedValue([]);
      vi.mocked(db.invProduct.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, search: 'widget' });

      expect(db.invProduct.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { name: { contains: 'widget', mode: 'insensitive' } },
              { sku: { contains: 'widget', mode: 'insensitive' } },
              { description: { contains: 'widget', mode: 'insensitive' } },
            ],
          }),
        })
      );
    });

    it('filters by category', async () => {
      vi.mocked(db.invProduct.findMany).mockResolvedValue([]);
      vi.mocked(db.invProduct.count).mockResolvedValue(0);

      await service.list(orgId, {
        page: 1,
        pageSize: 20,
        category: 'Electronics',
      });

      expect(db.invProduct.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            category: 'Electronics',
          }),
        })
      );
    });

    it('filters by isActive status', async () => {
      vi.mocked(db.invProduct.findMany).mockResolvedValue([]);
      vi.mocked(db.invProduct.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, isActive: true });

      expect(db.invProduct.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            isActive: true,
          }),
        })
      );
    });

    it('orders by name ascending by default', async () => {
      vi.mocked(db.invProduct.findMany).mockResolvedValue([]);
      vi.mocked(db.invProduct.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20 });

      expect(db.invProduct.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { name: 'asc' },
        })
      );
    });
  });

  describe('update', () => {
    it('updates product fields', async () => {
      const mockUpdated = {
        id: 'prod-1',
        orgId,
        sku: 'PROD-001',
        name: 'Updated Widget',
        description: 'New description',
        unit: 'EA',
        cost: new Prisma.Decimal(15.99),
        category: 'Hardware',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.invProduct.update).mockResolvedValue(mockUpdated);

      const result = await service.update(orgId, 'prod-1', {
        name: 'Updated Widget',
        description: 'New description',
        cost: 15.99,
        category: 'Hardware',
      });

      expect(result.name).toBe('Updated Widget');
      expect(db.invProduct.update).toHaveBeenCalledWith({
        where: { id: 'prod-1', orgId },
        data: {
          name: 'Updated Widget',
          description: 'New description',
          cost: 15.99,
          category: 'Hardware',
        },
      });
    });

    it('can deactivate a product', async () => {
      const mockUpdated = {
        id: 'prod-1',
        orgId,
        sku: 'PROD-001',
        name: 'Widget',
        isActive: false,
      };

      vi.mocked(db.invProduct.update).mockResolvedValue(mockUpdated as never);

      const result = await service.update(orgId, 'prod-1', { isActive: false });

      expect(result.isActive).toBe(false);
    });

    it('rejects a manual cost change while inventory is on hand', async () => {
      vi.mocked(db.invProduct.findUnique).mockResolvedValue({
        id: 'prod-1',
        orgId,
        cost: new Prisma.Decimal(10),
        deletedAt: null,
      } as never);
      vi.mocked(db.invStock.aggregate).mockResolvedValue({
        _sum: { quantity: new Prisma.Decimal(5) },
      } as never);

      await expect(
        service.update(orgId, 'prod-1', { cost: 12 })
      ).rejects.toMatchObject({ code: 'CONFLICT' });

      expect(db.invProduct.update).not.toHaveBeenCalled();
      expect(db.invStock.aggregate).toHaveBeenCalledWith({
        where: { orgId, productId: 'prod-1' },
        _sum: { quantity: true },
      });
    });
  });

  describe('delete', () => {
    it('soft deletes by setting deletedAt', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const mockDeleted = {
        id: 'prod-1',
        deletedAt: now,
      };

      vi.mocked(db.invProduct.update).mockResolvedValue(mockDeleted as never);

      await service.delete(orgId, 'prod-1');

      expect(db.invProduct.update).toHaveBeenCalledWith({
        where: { id: 'prod-1', orgId },
        data: { deletedAt: expect.any(Date) },
      });

      vi.useRealTimers();
    });
  });

  describe('restore', () => {
    it('restores by clearing deletedAt', async () => {
      const mockRestored = {
        id: 'prod-1',
        deletedAt: null,
      };

      vi.mocked(db.invProduct.update).mockResolvedValue(mockRestored as never);

      await service.restore(orgId, 'prod-1');

      expect(db.invProduct.update).toHaveBeenCalledWith({
        where: { id: 'prod-1', orgId },
        data: { deletedAt: null },
      });
    });
  });

  describe('listCategories', () => {
    it('returns distinct categories for org', async () => {
      const mockProducts = [
        { category: 'Electronics' },
        { category: 'Hardware' },
        { category: 'Electronics' },
        { category: null },
      ];

      vi.mocked(db.invProduct.findMany).mockResolvedValue(mockProducts as never);

      await service.listCategories(orgId);

      expect(db.invProduct.findMany).toHaveBeenCalledWith({
        where: { orgId, deletedAt: null, category: { not: null } },
        select: { category: true },
        distinct: ['category'],
        orderBy: { category: 'asc' },
      });
    });
  });
});
