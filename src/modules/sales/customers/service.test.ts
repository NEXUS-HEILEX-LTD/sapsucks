import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CustomerService } from './service';
import { db } from '@/shared/db/client';

// Mock the database
vi.mock('@/shared/db/client', () => ({
  db: {
    salesCustomer: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
  },
}));

describe('CustomerService', () => {
  let service: CustomerService;
  const mockOrgId = 'org-123';

  beforeEach(() => {
    service = new CustomerService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates a new customer', async () => {
      const input = {
        name: 'Acme Corp',
        email: 'contact@acme.com',
        phone: '555-1234',
      };

      const mockCustomer = {
        id: 'cust-456',
        orgId: mockOrgId,
        ...input,
        billingAddress: null,
        shippingAddress: null,
        taxId: null,
        notes: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.salesCustomer.create).mockResolvedValue(mockCustomer);

      const result = await service.create(mockOrgId, input);

      expect(result.id).toBe('cust-456');
      expect(result.name).toBe('Acme Corp');
      expect(result.email).toBe('contact@acme.com');
      expect(db.salesCustomer.create).toHaveBeenCalledWith({
        data: {
          orgId: mockOrgId,
          name: input.name,
          email: input.email,
          phone: input.phone,
          billingAddress: undefined,
          shippingAddress: undefined,
          taxId: undefined,
          notes: undefined,
        },
      });
    });

    it('creates customer with full address details', async () => {
      const input = {
        name: 'Acme Corp',
        email: 'contact@acme.com',
        billingAddress: {
          street: '123 Main St',
          city: 'New York',
          state: 'NY',
          zip: '10001',
          country: 'USA',
        },
        shippingAddress: {
          street: '456 Ship St',
          city: 'Boston',
          state: 'MA',
          zip: '02101',
          country: 'USA',
        },
        taxId: 'TAX-12345',
        notes: 'Important customer',
      };

      const mockCustomer = {
        id: 'cust-789',
        orgId: mockOrgId,
        name: input.name,
        email: input.email,
        phone: null,
        billingAddress: input.billingAddress,
        shippingAddress: input.shippingAddress,
        taxId: input.taxId,
        notes: input.notes,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.salesCustomer.create).mockResolvedValue(mockCustomer);

      const result = await service.create(mockOrgId, input);

      expect(result.billingAddress).toEqual(input.billingAddress);
      expect(result.shippingAddress).toEqual(input.shippingAddress);
      expect(result.taxId).toBe('TAX-12345');
    });
  });

  describe('getById', () => {
    it('returns customer by id', async () => {
      const mockCustomer = {
        id: 'cust-456',
        orgId: mockOrgId,
        name: 'Acme Corp',
        email: 'contact@acme.com',
        phone: '555-1234',
        billingAddress: null,
        shippingAddress: null,
        taxId: null,
        notes: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.salesCustomer.findUnique).mockResolvedValue(mockCustomer);

      const result = await service.getById(mockOrgId, 'cust-456');

      expect(result).not.toBeNull();
      expect(result?.id).toBe('cust-456');
      expect(db.salesCustomer.findUnique).toHaveBeenCalledWith({
        where: { id: 'cust-456', orgId: mockOrgId, deletedAt: null },
      });
    });

    it('returns null for non-existent customer', async () => {
      vi.mocked(db.salesCustomer.findUnique).mockResolvedValue(null);

      const result = await service.getById(mockOrgId, 'non-existent');

      expect(result).toBeNull();
    });

    it('enforces org isolation', async () => {
      vi.mocked(db.salesCustomer.findUnique).mockResolvedValue(null);

      await service.getById('different-org', 'cust-456');

      expect(db.salesCustomer.findUnique).toHaveBeenCalledWith({
        where: { id: 'cust-456', orgId: 'different-org', deletedAt: null },
      });
    });
  });

  describe('list', () => {
    it('returns paginated list of customers', async () => {
      const mockCustomers = [
        { id: 'cust-1', orgId: mockOrgId, name: 'Customer 1', isActive: true },
        { id: 'cust-2', orgId: mockOrgId, name: 'Customer 2', isActive: true },
      ];

      vi.mocked(db.salesCustomer.findMany).mockResolvedValue(mockCustomers as any);
      vi.mocked(db.salesCustomer.count).mockResolvedValue(2);

      const result = await service.list(mockOrgId, { page: 1, pageSize: 10 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
      expect(result.page).toBe(1);
      expect(result.pageSize).toBe(10);
    });

    it('filters by search term', async () => {
      vi.mocked(db.salesCustomer.findMany).mockResolvedValue([]);
      vi.mocked(db.salesCustomer.count).mockResolvedValue(0);

      await service.list(mockOrgId, { page: 1, pageSize: 10, search: 'acme' });

      expect(db.salesCustomer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { name: { contains: 'acme', mode: 'insensitive' } },
              { email: { contains: 'acme', mode: 'insensitive' } },
            ],
          }),
        })
      );
    });

    it('filters by active status', async () => {
      vi.mocked(db.salesCustomer.findMany).mockResolvedValue([]);
      vi.mocked(db.salesCustomer.count).mockResolvedValue(0);

      await service.list(mockOrgId, { page: 1, pageSize: 10, isActive: true });

      expect(db.salesCustomer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            isActive: true,
          }),
        })
      );
    });

    it('applies pagination correctly', async () => {
      vi.mocked(db.salesCustomer.findMany).mockResolvedValue([]);
      vi.mocked(db.salesCustomer.count).mockResolvedValue(100);

      await service.list(mockOrgId, { page: 3, pageSize: 20 });

      expect(db.salesCustomer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 40, // (page - 1) * pageSize = (3 - 1) * 20 = 40
          take: 20,
        })
      );
    });
  });

  describe('update', () => {
    it('updates customer fields', async () => {
      const mockCustomer = {
        id: 'cust-456',
        orgId: mockOrgId,
        name: 'Updated Name',
        email: 'new@email.com',
        phone: '555-9999',
        billingAddress: null,
        shippingAddress: null,
        taxId: null,
        notes: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.salesCustomer.update).mockResolvedValue(mockCustomer);

      const result = await service.update(mockOrgId, 'cust-456', {
        name: 'Updated Name',
        email: 'new@email.com',
      });

      expect(result.name).toBe('Updated Name');
      expect(db.salesCustomer.update).toHaveBeenCalledWith({
        where: { id: 'cust-456', orgId: mockOrgId },
        data: { name: 'Updated Name', email: 'new@email.com' },
      });
    });

    it('allows partial updates', async () => {
      const mockCustomer = {
        id: 'cust-456',
        orgId: mockOrgId,
        name: 'Same Name',
        email: 'new@email.com',
        phone: '555-1234',
        billingAddress: null,
        shippingAddress: null,
        taxId: null,
        notes: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.salesCustomer.update).mockResolvedValue(mockCustomer);

      await service.update(mockOrgId, 'cust-456', { email: 'new@email.com' });

      expect(db.salesCustomer.update).toHaveBeenCalledWith({
        where: { id: 'cust-456', orgId: mockOrgId },
        data: { email: 'new@email.com' },
      });
    });
  });

  describe('delete (soft delete)', () => {
    it('soft deletes a customer', async () => {
      const mockCustomer = {
        id: 'cust-456',
        orgId: mockOrgId,
        name: 'Acme Corp',
        deletedAt: new Date(),
      };

      vi.mocked(db.salesCustomer.update).mockResolvedValue(mockCustomer as any);

      await service.delete(mockOrgId, 'cust-456');

      expect(db.salesCustomer.update).toHaveBeenCalledWith({
        where: { id: 'cust-456', orgId: mockOrgId },
        data: { deletedAt: expect.any(Date) },
      });
    });
  });

  describe('restore', () => {
    it('restores a soft-deleted customer', async () => {
      const mockCustomer = {
        id: 'cust-456',
        orgId: mockOrgId,
        name: 'Acme Corp',
        deletedAt: null,
      };

      vi.mocked(db.salesCustomer.update).mockResolvedValue(mockCustomer as any);

      await service.restore(mockOrgId, 'cust-456');

      expect(db.salesCustomer.update).toHaveBeenCalledWith({
        where: { id: 'cust-456', orgId: mockOrgId },
        data: { deletedAt: null },
      });
    });
  });
});
