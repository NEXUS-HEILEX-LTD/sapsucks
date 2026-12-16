import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockCreate,
  mockGetById,
  mockList,
  mockUpdate,
  mockDelete,
  mockRestore,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetById: vi.fn(),
  mockList: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockRestore: vi.fn(),
}));

vi.mock('./service', () => ({
  CustomerService: class {
    create = mockCreate;
    getById = mockGetById;
    list = mockList;
    update = mockUpdate;
    delete = mockDelete;
    restore = mockRestore;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('customers router', () => {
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
        caller.sales.customers.create({
          name: 'Acme Corp',
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('creates a customer', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockCreate.mockResolvedValue({
        id: 'cust-789',
        orgId: 'org-456',
        name: 'Acme Corp',
        email: 'contact@acme.com',
        isActive: true,
      });

      const result = await caller.sales.customers.create({
        name: 'Acme Corp',
        email: 'contact@acme.com',
      });

      expect(result.id).toBe('cust-789');
      expect(mockCreate).toHaveBeenCalledWith(
        'org-456',
        { name: 'Acme Corp', email: 'contact@acme.com' },
        'user-123'
      );
    });
  });

  describe('getById', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.sales.customers.getById({ id: 'cust-123' })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('returns customer by id', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockGetById.mockResolvedValue({
        id: 'cust-123',
        name: 'Acme Corp',
      });

      const result = await caller.sales.customers.getById({ id: 'cust-123' });

      expect(result?.id).toBe('cust-123');
      expect(mockGetById).toHaveBeenCalledWith('org-456', 'cust-123');
    });
  });

  describe('list', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(caller.sales.customers.list({})).rejects.toThrow(
        'UNAUTHORIZED'
      );
    });

    it('returns paginated list', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockList.mockResolvedValue({
        data: [{ id: 'cust-1' }, { id: 'cust-2' }],
        total: 2,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });

      const result = await caller.sales.customers.list({});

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

      await caller.sales.customers.list({
        page: 2,
        pageSize: 10,
        search: 'acme',
        isActive: true,
      });

      expect(mockList).toHaveBeenCalledWith('org-456', {
        page: 2,
        pageSize: 10,
        search: 'acme',
        isActive: true,
      });
    });
  });

  describe('update', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.sales.customers.update({
          id: 'cust-123',
          name: 'Updated',
        })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('updates customer', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockUpdate.mockResolvedValue({
        id: 'cust-123',
        name: 'Updated Name',
      });

      const result = await caller.sales.customers.update({
        id: 'cust-123',
        name: 'Updated Name',
      });

      expect(result.name).toBe('Updated Name');
      expect(mockUpdate).toHaveBeenCalledWith(
        'org-456',
        'cust-123',
        { name: 'Updated Name' },
        'user-123'
      );
    });

    it('accepts null for emptied optional fields so they can be cleared', async () => {
      const caller = createCaller({ user: authenticatedUser });
      mockUpdate.mockResolvedValue({ id: 'cust-123' });
      const cleared = {
        email: null,
        phone: null,
        billingAddress: null,
        shippingAddress: null,
        taxId: null,
        notes: null,
        priceListId: null,
      };

      await caller.sales.customers.update({ id: 'cust-123', ...cleared });

      expect(mockUpdate).toHaveBeenCalledWith('org-456', 'cust-123', cleared, 'user-123');
    });
  });

  describe('delete', () => {
    it('requires authentication', async () => {
      const caller = createCaller({ user: null });

      await expect(
        caller.sales.customers.delete({ id: 'cust-123' })
      ).rejects.toThrow('UNAUTHORIZED');
    });

    it('soft deletes customer', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockDelete.mockResolvedValue({ id: 'cust-123' });

      const result = await caller.sales.customers.delete({ id: 'cust-123' });

      expect(result.success).toBe(true);
      expect(mockDelete).toHaveBeenCalledWith('org-456', 'cust-123', 'user-123');
    });
  });

  describe('restore', () => {
    it('restores soft-deleted customer', async () => {
      const caller = createCaller({ user: authenticatedUser });

      mockRestore.mockResolvedValue({ id: 'cust-123' });

      const result = await caller.sales.customers.restore({ id: 'cust-123' });

      expect(result.success).toBe(true);
      expect(mockRestore).toHaveBeenCalledWith('org-456', 'cust-123', 'user-123');
    });
  });
});
