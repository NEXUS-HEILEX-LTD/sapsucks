import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetByCode,
  mockGetDefault,
  mockList,
  mockUpdate,
  mockDelete,
  mockRestore,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetByCode: vi.fn(),
  mockGetDefault: vi.fn(),
  mockList: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockRestore: vi.fn(),
}));

vi.mock('./service', () => ({
  WarehouseService: class {
    create = mockCreate;
    getById = mockGetById;
    getByCode = mockGetByCode;
    getDefault = mockGetDefault;
    list = mockList;
    update = mockUpdate;
    delete = mockDelete;
    restore = mockRestore;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('warehousesRouter', () => {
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

  describe('create', () => {
    it('creates warehouse with required fields', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockWarehouse = {
        id: 'wh-1',
        orgId,
        name: 'Main Warehouse',
        code: 'WH-MAIN',
        isDefault: false,
        isActive: true,
      };

      mockCreate.mockResolvedValue(mockWarehouse);

      const result = await caller.inventory.warehouses.create({
        name: 'Main Warehouse',
        code: 'WH-MAIN',
      });

      expect(result).toEqual(mockWarehouse);
      expect(mockCreate).toHaveBeenCalledWith(orgId, {
        name: 'Main Warehouse',
        code: 'WH-MAIN',
      }, 'user-123');
    });

    it('creates warehouse with address and default flag', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const address = {
        street: '123 Industrial Ave',
        city: 'Chicago',
        state: 'IL',
        zip: '60601',
        country: 'USA',
      };

      const mockWarehouse = {
        id: 'wh-2',
        orgId,
        name: 'Chicago Warehouse',
        code: 'WH-CHI',
        address,
        isDefault: true,
        isActive: true,
      };

      mockCreate.mockResolvedValue(mockWarehouse);

      const result = await caller.inventory.warehouses.create({
        name: 'Chicago Warehouse',
        code: 'WH-CHI',
        address,
        isDefault: true,
      });

      expect(result.address).toEqual(address);
      expect(result.isDefault).toBe(true);
    });

    it('validates code format', async () => {
      const caller = createCaller({ user: authenticatedUser });
      await expect(
        caller.inventory.warehouses.create({
          name: 'Test',
          code: '', // Empty code
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('returns warehouse by id', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockWarehouse = {
        id: 'wh-1',
        name: 'Main Warehouse',
      };

      mockGetById.mockResolvedValue(mockWarehouse);

      const result = await caller.inventory.warehouses.getById({ id: 'wh-1' });

      expect(result).toEqual(mockWarehouse);
      expect(mockGetById).toHaveBeenCalledWith(orgId, 'wh-1');
    });
  });

  describe('getByCode', () => {
    it('returns warehouse by code', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockWarehouse = {
        id: 'wh-1',
        code: 'WH-MAIN',
      };

      mockGetByCode.mockResolvedValue(mockWarehouse);

      const result = await caller.inventory.warehouses.getByCode({ code: 'WH-MAIN' });

      expect(result?.code).toBe('WH-MAIN');
      expect(mockGetByCode).toHaveBeenCalledWith(orgId, 'WH-MAIN');
    });
  });

  describe('getDefault', () => {
    it('returns default warehouse', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockWarehouse = {
        id: 'wh-1',
        name: 'Default Warehouse',
        isDefault: true,
      };

      mockGetDefault.mockResolvedValue(mockWarehouse);

      const result = await caller.inventory.warehouses.getDefault();

      expect(result?.isDefault).toBe(true);
      expect(mockGetDefault).toHaveBeenCalledWith(orgId);
    });

    it('returns null if no default warehouse', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockGetDefault.mockResolvedValue(null);

      const result = await caller.inventory.warehouses.getDefault();

      expect(result).toBeNull();
    });
  });

  describe('list', () => {
    it('returns all warehouses', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockWarehouses = [
        { id: 'wh-1', name: 'Warehouse A' },
        { id: 'wh-2', name: 'Warehouse B' },
      ];

      mockList.mockResolvedValue({ data: mockWarehouses, total: 2, page: 1, pageSize: 20, totalPages: 1 });

      const result = await caller.inventory.warehouses.list({});

      expect(result.data).toHaveLength(2);
      expect(mockList).toHaveBeenCalledWith(orgId, { page: 1, pageSize: 20 });
    });

    it('passes search, paging and selected ids to the service', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockList.mockResolvedValue({ data: [], total: 0, page: 2, pageSize: 10, totalPages: 0 });

      await caller.inventory.warehouses.list({ search: '  east ', page: 2, pageSize: 10, ids: ['wh-1'] });

      expect(mockList).toHaveBeenCalledWith(orgId, {
        search: 'east',
        page: 2,
        pageSize: 10,
        ids: ['wh-1'],
      });
    });

    it('filters by isActive', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockList.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });

      await caller.inventory.warehouses.list({ isActive: true });

      expect(mockList).toHaveBeenCalledWith(orgId, {
        isActive: true,
        page: 1,
        pageSize: 20,
      });
    });
  });

  describe('update', () => {
    it('updates warehouse fields', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockUpdated = {
        id: 'wh-1',
        name: 'Updated Name',
      };

      mockUpdate.mockResolvedValue(mockUpdated);

      const result = await caller.inventory.warehouses.update({
        id: 'wh-1',
        name: 'Updated Name',
      });

      expect(result.name).toBe('Updated Name');
      expect(mockUpdate).toHaveBeenCalledWith(orgId, 'wh-1', {
        name: 'Updated Name',
      }, 'user-123');
    });

    it('updates default flag', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockUpdated = {
        id: 'wh-1',
        isDefault: true,
      };

      mockUpdate.mockResolvedValue(mockUpdated);

      const result = await caller.inventory.warehouses.update({
        id: 'wh-1',
        isDefault: true,
      });

      expect(result.isDefault).toBe(true);
    });

    it('updates address', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const newAddress = {
        street: '456 New Street',
        city: 'New York',
        state: 'NY',
        zip: '10001',
        country: 'USA',
      };

      const mockUpdated = {
        id: 'wh-1',
        address: newAddress,
      };

      mockUpdate.mockResolvedValue(mockUpdated);

      const result = await caller.inventory.warehouses.update({
        id: 'wh-1',
        address: newAddress,
      });

      expect(result.address).toEqual(newAddress);
    });

    it('clears address by setting to null', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockUpdated = {
        id: 'wh-1',
        address: null,
      };

      mockUpdate.mockResolvedValue(mockUpdated);

      const result = await caller.inventory.warehouses.update({
        id: 'wh-1',
        address: null,
      });

      expect(result.address).toBeNull();
    });
  });

  describe('delete', () => {
    it('soft deletes warehouse', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockDeleted = {
        id: 'wh-1',
        deletedAt: new Date(),
      };

      mockDelete.mockResolvedValue(mockDeleted);

      const result = await caller.inventory.warehouses.delete({ id: 'wh-1' });

      expect(result.deletedAt).toBeDefined();
      expect(mockDelete).toHaveBeenCalledWith(orgId, 'wh-1', 'user-123');
    });
  });

  describe('restore', () => {
    it('restores soft-deleted warehouse', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockRestored = {
        id: 'wh-1',
        deletedAt: null,
      };

      mockRestore.mockResolvedValue(mockRestored);

      const result = await caller.inventory.warehouses.restore({ id: 'wh-1' });

      expect(result.deletedAt).toBeNull();
      expect(mockRestore).toHaveBeenCalledWith(orgId, 'wh-1', 'user-123');
    });
  });
});
