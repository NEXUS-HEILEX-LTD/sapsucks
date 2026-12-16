import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetBySku,
  mockList,
  mockUpdate,
  mockDelete,
  mockRestore,
  mockListCategories,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetBySku: vi.fn(),
  mockList: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockRestore: vi.fn(),
  mockListCategories: vi.fn(),
}));

vi.mock('./service', () => ({
  ProductService: class {
    create = mockCreate;
    getById = mockGetById;
    getBySku = mockGetBySku;
    list = mockList;
    update = mockUpdate;
    delete = mockDelete;
    restore = mockRestore;
    listCategories = mockListCategories;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('products router', () => {
  const createCaller = createCallerFactory(appRouter);
  const authenticatedUser = {
    id: 'user-123',
    email: 'test@example.com',
    orgId: 'org-456',
    role: 'ADMIN',
    permissions: ['inventory.*'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.inventory.products.create({
          sku: 'SKU-001',
          name: 'Widget',
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('creates a product', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockCreate.mockResolvedValue({
        id: 'prod-789',
        orgId: 'org-456',
        sku: 'SKU-001',
        name: 'Widget',
        isActive: true,
      });

      const result = await caller.inventory.products.create({
        sku: 'SKU-001',
        name: 'Widget',
      });

      expect(result.id).toBe('prod-789');
      expect(mockCreate).toHaveBeenCalledWith('org-456', {
        sku: 'SKU-001',
        name: 'Widget',
      }, 'user-123');
    });

    it('validates SKU is required', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.inventory.products.create({
          sku: '',
          name: 'Widget',
        })
      ).rejects.toThrow();
    });

    it('validates name is required', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.inventory.products.create({
          sku: 'SKU-001',
          name: '',
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.inventory.products.getById({ id: 'prod-123' })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('returns product by id', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetById.mockResolvedValue({
        id: 'prod-123',
        sku: 'SKU-001',
        name: 'Widget',
      });

      const result = await caller.inventory.products.getById({ id: 'prod-123' });

      expect(result?.id).toBe('prod-123');
      expect(mockGetById).toHaveBeenCalledWith('org-456', 'prod-123');
    });
  });

  describe('getBySku', () => {
    it('returns product by SKU', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetBySku.mockResolvedValue({
        id: 'prod-123',
        sku: 'SKU-001',
        name: 'Widget',
      });

      const result = await caller.inventory.products.getBySku({ sku: 'SKU-001' });

      expect(result?.sku).toBe('SKU-001');
      expect(mockGetBySku).toHaveBeenCalledWith('org-456', 'SKU-001');
    });
  });

  describe('list', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(caller.inventory.products.list({})).rejects.toThrow(
        'UNAUTHORIZED'
      );
    });

    it('returns paginated list', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [{ id: 'prod-1' }, { id: 'prod-2' }],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });

      const result = await caller.inventory.products.list({});

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('passes search and filter options', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [],
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 0,
      });

      await caller.inventory.products.list({
        page: 2,
        pageSize: 10,
        search: 'widget',
        category: 'Electronics',
        isActive: true,
      });

      expect(mockList).toHaveBeenCalledWith('org-456', {
        page: 2,
        pageSize: 10,
        search: 'widget',
        category: 'Electronics',
        isActive: true,
      });
    });
  });

  describe('update', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.inventory.products.update({
          id: 'prod-123',
          name: 'Updated',
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('updates product', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdate.mockResolvedValue({
        id: 'prod-123',
        name: 'Updated Name',
      });

      const result = await caller.inventory.products.update({
        id: 'prod-123',
        name: 'Updated Name',
        cost: 29.99,
      });

      expect(result.name).toBe('Updated Name');
      expect(mockUpdate).toHaveBeenCalledWith('org-456', 'prod-123', {
        name: 'Updated Name',
        cost: 29.99,
      }, 'user-123');
    });

    it('accepts null to clear an emptied optional field', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockUpdate.mockResolvedValue({ id: 'prod-123' });

      await caller.inventory.products.update({
        id: 'prod-123',
        description: null,
        category: null,
        reorderLevel: null,
      });

      expect(mockUpdate).toHaveBeenCalledWith('org-456', 'prod-123', {
        description: null,
        category: null,
        reorderLevel: null,
      }, 'user-123');
    });
  });

  describe('delete', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.inventory.products.delete({ id: 'prod-123' })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('soft deletes product', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockDelete.mockResolvedValue({ id: 'prod-123' });

      const result = await caller.inventory.products.delete({ id: 'prod-123' });

      expect(result.success).toBe(true);
      expect(mockDelete).toHaveBeenCalledWith('org-456', 'prod-123', 'user-123');
    });
  });

  describe('restore', () => {
    it('restores soft-deleted product', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockRestore.mockResolvedValue({ id: 'prod-123' });

      const result = await caller.inventory.products.restore({ id: 'prod-123' });

      expect(result.success).toBe(true);
      expect(mockRestore).toHaveBeenCalledWith('org-456', 'prod-123', 'user-123');
    });
  });

  describe('categories', () => {
    it('returns list of categories', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockListCategories.mockResolvedValue([
        { category: 'Electronics' },
        { category: 'Hardware' },
      ]);

      const result = await caller.inventory.products.categories();

      expect(result).toHaveLength(2);
      expect(mockListCategories).toHaveBeenCalledWith('org-456');
    });
  });
});
