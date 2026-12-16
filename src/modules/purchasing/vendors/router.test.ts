import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockGetByCode,
  mockList,
  mockUpdate,
  mockDelete,
  mockRestore,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockGetByCode: vi.fn(),
  mockList: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockRestore: vi.fn(),
}));

vi.mock('./service', () => ({
  VendorService: class {
    create = mockCreate;
    getById = mockGetById;
    getByCode = mockGetByCode;
    list = mockList;
    update = mockUpdate;
    delete = mockDelete;
    restore = mockRestore;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('vendorsRouter', () => {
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
    it('creates vendor with required fields', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockVendor = {
        id: 'vendor-1',
        orgId,
        name: 'Acme Supplies',
        code: 'VEND-001',
        isActive: true,
      };

      mockCreate.mockResolvedValue(mockVendor);

      const result = await caller.purchasing.vendors.create({
        name: 'Acme Supplies',
        code: 'VEND-001',
      });

      expect(result).toEqual(mockVendor);
      expect(mockCreate).toHaveBeenCalledWith(orgId, {
        name: 'Acme Supplies',
        code: 'VEND-001',
      }, 'user-123');
    });

    it('creates vendor with contact info', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockVendor = {
        id: 'vendor-2',
        orgId,
        name: 'Parts Plus',
        code: 'VEND-002',
        email: 'orders@partsplus.com',
        phone: '555-1234',
        paymentTerms: 'Net 45',
      };

      mockCreate.mockResolvedValue(mockVendor);

      const result = await caller.purchasing.vendors.create({
        name: 'Parts Plus',
        code: 'VEND-002',
        email: 'orders@partsplus.com',
        phone: '555-1234',
        paymentTerms: 'Net 45',
      });

      expect(result.email).toBe('orders@partsplus.com');
    });

    it('validates code format', async () => {
      const caller = createCaller({ user: authenticatedUser });

      await expect(
        caller.purchasing.vendors.create({
          name: 'Test',
          code: '', // Empty code
        })
      ).rejects.toThrow();
    });
  });

  describe('getById', () => {
    it('returns vendor by id', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockVendor = {
        id: 'vendor-1',
        name: 'Acme Supplies',
      };

      mockGetById.mockResolvedValue(mockVendor);

      const result = await caller.purchasing.vendors.getById({ id: 'vendor-1' });

      expect(result).toEqual(mockVendor);
      expect(mockGetById).toHaveBeenCalledWith(orgId, 'vendor-1');
    });
  });

  describe('getByCode', () => {
    it('returns vendor by code', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockVendor = {
        id: 'vendor-1',
        code: 'VEND-001',
      };

      mockGetByCode.mockResolvedValue(mockVendor);

      const result = await caller.purchasing.vendors.getByCode({ code: 'VEND-001' });

      expect(result?.code).toBe('VEND-001');
      expect(mockGetByCode).toHaveBeenCalledWith(orgId, 'VEND-001');
    });
  });

  describe('list', () => {
    it('returns paginated vendors', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockResult = {
        data: [
          { id: 'vendor-1', name: 'Vendor A' },
          { id: 'vendor-2', name: 'Vendor B' },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      };

      mockList.mockResolvedValue(mockResult);

      const result = await caller.purchasing.vendors.list({
        page: 1,
        pageSize: 20,
      });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('searches vendors by name', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockList.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });

      await caller.purchasing.vendors.list({
        page: 1,
        pageSize: 20,
        search: 'Acme',
      });

      expect(mockList).toHaveBeenCalledWith(orgId, {
        page: 1,
        pageSize: 20,
        search: 'Acme',
      });
    });
  });

  describe('update', () => {
    it('updates vendor fields', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockUpdated = {
        id: 'vendor-1',
        name: 'Updated Name',
        email: 'new@email.com',
      };

      mockUpdate.mockResolvedValue(mockUpdated);

      const result = await caller.purchasing.vendors.update({
        id: 'vendor-1',
        name: 'Updated Name',
        email: 'new@email.com',
      });

      expect(result.name).toBe('Updated Name');
      expect(mockUpdate).toHaveBeenCalledWith(orgId, 'vendor-1', {
        name: 'Updated Name',
        email: 'new@email.com',
      }, 'user-123');
    });

    it('accepts null to clear an emptied optional field', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockUpdate.mockResolvedValue({ id: 'vendor-1' });

      await caller.purchasing.vendors.update({
        id: 'vendor-1',
        email: null,
        phone: null,
        address: null,
        paymentTerms: null,
        taxId: null,
        notes: null,
      });

      expect(mockUpdate).toHaveBeenCalledWith(orgId, 'vendor-1', {
        email: null,
        phone: null,
        address: null,
        paymentTerms: null,
        taxId: null,
        notes: null,
      }, 'user-123');
    });

    it('deactivates vendor', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockUpdated = {
        id: 'vendor-1',
        isActive: false,
      };

      mockUpdate.mockResolvedValue(mockUpdated);

      const result = await caller.purchasing.vendors.update({
        id: 'vendor-1',
        isActive: false,
      });

      expect(result.isActive).toBe(false);
    });
  });

  describe('delete', () => {
    it('soft deletes vendor', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockDeleted = {
        id: 'vendor-1',
        deletedAt: new Date(),
      };

      mockDelete.mockResolvedValue(mockDeleted);

      const result = await caller.purchasing.vendors.delete({ id: 'vendor-1' });

      expect(result.deletedAt).toBeDefined();
      expect(mockDelete).toHaveBeenCalledWith(orgId, 'vendor-1', 'user-123');
    });
  });

  describe('restore', () => {
    it('restores soft-deleted vendor', async () => {
      const caller = createCaller({ user: authenticatedUser });
      const mockRestored = {
        id: 'vendor-1',
        deletedAt: null,
      };

      mockRestore.mockResolvedValue(mockRestored);

      const result = await caller.purchasing.vendors.restore({ id: 'vendor-1' });

      expect(result.deletedAt).toBeNull();
      expect(mockRestore).toHaveBeenCalledWith(orgId, 'vendor-1', 'user-123');
    });
  });
});
