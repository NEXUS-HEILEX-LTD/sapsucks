import { describe, it, expect, vi, beforeEach } from 'vitest';
import { VendorService } from './service';

vi.mock('@/shared/db/client', () => ({
  db: {
    purchVendor: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
  },
}));

import { db } from '@/shared/db/client';

describe('VendorService', () => {
  let service: VendorService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new VendorService();
    vi.clearAllMocks();
  });

  describe('create', () => {
    it('creates a vendor with required fields', async () => {
      const input = {
        name: 'Acme Supplies',
        code: 'VEND-001',
      };

      const mockVendor = {
        id: 'vendor-1',
        orgId,
        ...input,
        email: null,
        phone: null,
        address: null,
        taxId: null,
        paymentTerms: 30,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.purchVendor.create).mockResolvedValue(mockVendor);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockVendor);
      expect(db.purchVendor.create).toHaveBeenCalledWith({
        data: {
          orgId,
          name: 'Acme Supplies',
          code: 'VEND-001',
          email: undefined,
          phone: undefined,
          address: undefined,
          taxId: undefined,
          paymentTerms: undefined,
        },
      });
    });

    it('creates a vendor with contact info', async () => {
      const input = {
        name: 'Parts Plus',
        code: 'VEND-002',
        email: 'orders@partsplus.com',
        phone: '555-1234',
        taxId: 'TAX-123456',
        paymentTerms: 45,
      };

      const mockVendor = {
        id: 'vendor-2',
        orgId,
        ...input,
        address: null,
        isActive: true,
      };

      vi.mocked(db.purchVendor.create).mockResolvedValue(mockVendor as any);

      const result = await service.create(orgId, input);

      expect(result.email).toBe('orders@partsplus.com');
      expect(result.paymentTerms).toBe(45);
    });

    it('creates a vendor with address', async () => {
      const address = {
        street: '100 Industrial Blvd',
        city: 'Detroit',
        state: 'MI',
        zip: '48201',
        country: 'USA',
      };

      const input = {
        name: 'Motor Parts Inc',
        code: 'VEND-003',
        address,
      };

      const mockVendor = {
        id: 'vendor-3',
        orgId,
        ...input,
        isActive: true,
      };

      vi.mocked(db.purchVendor.create).mockResolvedValue(mockVendor as any);

      const result = await service.create(orgId, input);

      expect(result.address).toEqual(address);
    });
  });

  describe('getById', () => {
    it('returns vendor by id excluding soft deleted', async () => {
      const mockVendor = {
        id: 'vendor-1',
        orgId,
        name: 'Acme Supplies',
        code: 'VEND-001',
      };

      vi.mocked(db.purchVendor.findUnique).mockResolvedValue(mockVendor as any);

      const result = await service.getById(orgId, 'vendor-1');

      expect(result).toEqual(mockVendor);
      expect(db.purchVendor.findUnique).toHaveBeenCalledWith({
        where: { id: 'vendor-1', orgId, deletedAt: null },
      });
    });
  });

  describe('getByCode', () => {
    it('returns vendor by code', async () => {
      const mockVendor = {
        id: 'vendor-1',
        code: 'VEND-001',
      };

      vi.mocked(db.purchVendor.findUnique).mockResolvedValue(mockVendor as any);

      const result = await service.getByCode(orgId, 'VEND-001');

      expect(result?.code).toBe('VEND-001');
      expect(db.purchVendor.findUnique).toHaveBeenCalledWith({
        where: { orgId_code: { orgId, code: 'VEND-001' }, deletedAt: null },
      });
    });
  });

  describe('list', () => {
    it('returns paginated vendors', async () => {
      const mockVendors = [
        { id: 'vendor-1', name: 'Vendor A' },
        { id: 'vendor-2', name: 'Vendor B' },
      ];

      vi.mocked(db.purchVendor.findMany).mockResolvedValue(mockVendors as any);
      vi.mocked(db.purchVendor.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
      expect(db.purchVendor.findMany).toHaveBeenCalledWith({
        where: { orgId, deletedAt: null },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('filters by isActive', async () => {
      vi.mocked(db.purchVendor.findMany).mockResolvedValue([]);
      vi.mocked(db.purchVendor.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, isActive: true });

      expect(db.purchVendor.findMany).toHaveBeenCalledWith({
        where: { orgId, deletedAt: null, isActive: true },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('searches by name', async () => {
      vi.mocked(db.purchVendor.findMany).mockResolvedValue([]);
      vi.mocked(db.purchVendor.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, search: 'Acme' });

      expect(db.purchVendor.findMany).toHaveBeenCalledWith({
        where: {
          orgId,
          deletedAt: null,
          OR: [
            { name: { contains: 'Acme', mode: 'insensitive' } },
            { code: { contains: 'Acme', mode: 'insensitive' } },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });
  });

  describe('update', () => {
    it('updates vendor fields', async () => {
      const mockUpdated = {
        id: 'vendor-1',
        name: 'Updated Name',
        email: 'new@email.com',
      };

      vi.mocked(db.purchVendor.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'vendor-1', {
        name: 'Updated Name',
        email: 'new@email.com',
      });

      expect(result.name).toBe('Updated Name');
      expect(db.purchVendor.update).toHaveBeenCalledWith({
        where: { id: 'vendor-1', orgId },
        data: { name: 'Updated Name', email: 'new@email.com' },
      });
    });

    it('deactivates vendor', async () => {
      const mockUpdated = {
        id: 'vendor-1',
        isActive: false,
      };

      vi.mocked(db.purchVendor.update).mockResolvedValue(mockUpdated as any);

      const result = await service.update(orgId, 'vendor-1', { isActive: false });

      expect(result.isActive).toBe(false);
    });
  });

  describe('delete', () => {
    it('soft deletes by setting deletedAt', async () => {
      vi.mocked(db.purchVendor.update).mockResolvedValue({
        id: 'vendor-1',
        deletedAt: new Date(),
      } as any);

      await service.delete(orgId, 'vendor-1');

      expect(db.purchVendor.update).toHaveBeenCalledWith({
        where: { id: 'vendor-1', orgId },
        data: { deletedAt: expect.any(Date) },
      });
    });
  });

  describe('restore', () => {
    it('restores by clearing deletedAt', async () => {
      vi.mocked(db.purchVendor.update).mockResolvedValue({
        id: 'vendor-1',
        deletedAt: null,
      } as any);

      await service.restore(orgId, 'vendor-1');

      expect(db.purchVendor.update).toHaveBeenCalledWith({
        where: { id: 'vendor-1', orgId },
        data: { deletedAt: null },
      });
    });
  });
});
