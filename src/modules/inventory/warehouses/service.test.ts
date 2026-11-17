import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DomainError } from '@/shared/domain';
import { WarehouseService } from './service';

vi.mock('@/shared/db/client', () => {
  const db = {
    $transaction: vi.fn(),
    invWarehouse: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    auditLog: { create: vi.fn() },
    organization: { findUnique: vi.fn(async () => ({ settings: {} })), update: vi.fn() },
  };
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
  return { db };
});

const retirement = vi.hoisted(() => ({ assertWarehouseCanBeRetired: vi.fn() }));
vi.mock('../retirement', () => retirement);

import { db } from '@/shared/db/client';

const existingWarehouse = {
  id: 'wh-1',
  orgId: 'org-123',
  code: 'MAIN',
  name: 'Main',
  isDefault: false,
  isActive: true,
  deletedAt: null,
};

describe('WarehouseService', () => {
  let service: WarehouseService;
  const orgId = 'org-123';

  beforeEach(() => {
    service = new WarehouseService();
    vi.clearAllMocks();
    vi.mocked(db.invWarehouse.findFirst).mockResolvedValue(existingWarehouse as never);
    vi.mocked(db.organization.findUnique).mockResolvedValue({ settings: {} } as never);
    retirement.assertWarehouseCanBeRetired.mockResolvedValue(undefined);
    // The service reads the record back after writing it (its default flag follows settings).
    vi.mocked(db.invWarehouse.findUniqueOrThrow).mockImplementation((async () => {
      const updated = vi.mocked(db.invWarehouse.update).mock.results.at(-1)?.value;
      const created = vi.mocked(db.invWarehouse.create).mock.results.at(-1)?.value;
      return updated ?? created;
    }) as never);
  });

  describe('create', () => {
    it('creates a warehouse with required fields', async () => {
      const input = {
        name: 'Main Warehouse',
        code: 'WH-MAIN',
      };

      const mockWarehouse = {
        id: 'wh-1',
        orgId,
        name: 'Main Warehouse',
        code: 'WH-MAIN',
        address: null,
        isDefault: false,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      };

      vi.mocked(db.invWarehouse.create).mockResolvedValue(mockWarehouse);

      const result = await service.create(orgId, input);

      expect(result).toEqual(mockWarehouse);
      expect(db.invWarehouse.create).toHaveBeenCalledWith({
        data: {
          orgId,
          name: 'Main Warehouse',
          code: 'WH-MAIN',
          address: undefined,
        },
      });
    });

    it('creates a warehouse with address', async () => {
      const address = {
        street: '123 Industrial Ave',
        city: 'Chicago',
        state: 'IL',
        zip: '60601',
        country: 'USA',
      };
      const input = {
        name: 'Chicago Warehouse',
        code: 'WH-CHI',
        address,
      };

      const mockWarehouse = {
        id: 'wh-2',
        orgId,
        ...input,
        isDefault: false,
        isActive: true,
      };

      vi.mocked(db.invWarehouse.create).mockResolvedValue(mockWarehouse as never);

      const result = await service.create(orgId, input);

      expect(result.address).toEqual(address);
    });

    it('makes a warehouse created as the default the configured default', async () => {
      const input = {
        name: 'New Default',
        code: 'WH-DEF',
        isDefault: true,
      };

      vi.mocked(db.invWarehouse.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(db.invWarehouse.create).mockResolvedValue({
        id: 'wh-3',
        orgId,
        ...input,
        isActive: true,
      } as never);

      await service.create(orgId, input);

      expect(db.organization.update).toHaveBeenCalledWith({
        where: { id: orgId },
        data: { settings: { defaultWarehouseId: 'wh-3' } },
      });
      expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
        where: { orgId, isDefault: true, id: { not: 'wh-3' } },
        data: { isDefault: false },
      });
      expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
        where: { orgId, id: 'wh-3', isDefault: false },
        data: { isDefault: true },
      });
    });
  });

  describe('getById', () => {
    it('returns warehouse by id excluding soft deleted', async () => {
      const mockWarehouse = {
        id: 'wh-1',
        orgId,
        name: 'Main Warehouse',
        code: 'WH-MAIN',
      };

      vi.mocked(db.invWarehouse.findUnique).mockResolvedValue(mockWarehouse as never);

      const result = await service.getById(orgId, 'wh-1');

      expect(result).toEqual(mockWarehouse);
      expect(db.invWarehouse.findUnique).toHaveBeenCalledWith({
        where: { id: 'wh-1', orgId, deletedAt: null },
      });
    });
  });

  describe('getByCode', () => {
    it('returns warehouse by code', async () => {
      const mockWarehouse = {
        id: 'wh-1',
        code: 'WH-MAIN',
      };

      vi.mocked(db.invWarehouse.findUnique).mockResolvedValue(mockWarehouse as never);

      const result = await service.getByCode(orgId, 'WH-MAIN');

      expect(result?.code).toBe('WH-MAIN');
      expect(db.invWarehouse.findUnique).toHaveBeenCalledWith({
        where: { orgId_code: { orgId, code: 'WH-MAIN' }, deletedAt: null },
      });
    });
  });

  describe('getDefault', () => {
    it('returns default warehouse', async () => {
      const mockWarehouse = {
        id: 'wh-1',
        name: 'Default Warehouse',
        isDefault: true,
      };

      vi.mocked(db.invWarehouse.findFirst).mockResolvedValue(mockWarehouse as never);

      const result = await service.getDefault(orgId);

      expect(result?.isDefault).toBe(true);
      expect(db.invWarehouse.findFirst).toHaveBeenCalledWith({
        where: { orgId, isDefault: true, isActive: true, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
    });

    it('prefers the default warehouse configured in organization settings', async () => {
      vi.mocked(db.organization.findUnique).mockResolvedValueOnce({ settings: { defaultWarehouseId: 'wh-9' } } as never);
      vi.mocked(db.invWarehouse.findFirst)
        .mockResolvedValueOnce({ id: 'wh-9' } as never)
        .mockResolvedValueOnce({ id: 'wh-9', name: 'Configured' } as never);

      const result = await service.getDefault(orgId);

      expect(result).toMatchObject({ id: 'wh-9' });
      expect(db.invWarehouse.findFirst).toHaveBeenNthCalledWith(1, {
        where: { id: 'wh-9', orgId, isActive: true, deletedAt: null },
        select: { id: true },
      });
    });

    it('records a warehouse made default as the organization default', async () => {
      vi.mocked(db.invWarehouse.update).mockResolvedValue({ ...existingWarehouse, isDefault: true } as never);

      await service.update(orgId, 'wh-1', { isDefault: true });

      expect(db.organization.update).toHaveBeenCalledWith({
        where: { id: orgId },
        data: { settings: { defaultWarehouseId: 'wh-1' } },
      });
    });
  });

  describe('list', () => {
    it('returns all warehouses for org', async () => {
      const mockWarehouses = [
        { id: 'wh-1', name: 'Warehouse A' },
        { id: 'wh-2', name: 'Warehouse B' },
      ];

      vi.mocked(db.invWarehouse.findMany).mockResolvedValue(mockWarehouses as never);
      vi.mocked(db.invWarehouse.count).mockResolvedValue(2);

      const result = await service.list(orgId, { page: 1, pageSize: 20 });

      expect(result).toEqual({ data: mockWarehouses, total: 2, page: 1, pageSize: 20, totalPages: 1 });
      expect(db.invWarehouse.findMany).toHaveBeenCalledWith({
        where: { orgId, deletedAt: null },
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        skip: 0,
        take: 20,
      });
    });

    it('filters by isActive', async () => {
      vi.mocked(db.invWarehouse.findMany).mockResolvedValue([]);
      vi.mocked(db.invWarehouse.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, isActive: true });

      expect(db.invWarehouse.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { orgId, deletedAt: null, isActive: true },
      }));
    });

    it('searches name and code and pages on the server', async () => {
      vi.mocked(db.invWarehouse.findMany).mockResolvedValue([]);
      vi.mocked(db.invWarehouse.count).mockResolvedValue(45);

      const result = await service.list(orgId, { page: 3, pageSize: 20, search: 'east' });

      expect(db.invWarehouse.findMany).toHaveBeenCalledWith({
        where: {
          orgId,
          deletedAt: null,
          OR: [
            { name: { contains: 'east', mode: 'insensitive' } },
            { code: { contains: 'east', mode: 'insensitive' } },
          ],
        },
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        skip: 40,
        take: 20,
      });
      expect(result.totalPages).toBe(3);
    });

    it('resolves explicitly selected ids', async () => {
      vi.mocked(db.invWarehouse.findMany).mockResolvedValue([]);
      vi.mocked(db.invWarehouse.count).mockResolvedValue(0);

      await service.list(orgId, { page: 1, pageSize: 20, ids: ['wh-9'] });

      expect(db.invWarehouse.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { orgId, deletedAt: null, id: { in: ['wh-9'] } },
      }));
    });
  });

  describe('update', () => {
    it('updates warehouse fields', async () => {
      const mockUpdated = {
        id: 'wh-1',
        name: 'Updated Name',
      };

      vi.mocked(db.invWarehouse.update).mockResolvedValue(mockUpdated as never);

      const result = await service.update(orgId, 'wh-1', {
        name: 'Updated Name',
      });

      expect(result.name).toBe('Updated Name');
      expect(db.invWarehouse.update).toHaveBeenCalledWith({
        where: { id: 'wh-1', orgId },
        data: { name: 'Updated Name' },
      });
    });

    it('clears other defaults when setting as default', async () => {
      vi.mocked(db.invWarehouse.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(db.invWarehouse.update).mockResolvedValue({
        id: 'wh-1',
        isDefault: true,
      } as never);

      await service.update(orgId, 'wh-1', { isDefault: true });

      expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
        where: { orgId, isDefault: true, id: { not: 'wh-1' } },
        data: { isDefault: false },
      });
      // The flag itself is not written from the form; it follows settings.
      expect(db.invWarehouse.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.not.objectContaining({ isDefault: expect.anything() }),
      }));
    });

    it('never moves or clears the configured default for an unchanged or stale checkbox', async () => {
      vi.mocked(db.organization.findUnique).mockResolvedValue({ settings: { defaultWarehouseId: 'wh-9' } } as never);
      vi.mocked(db.invWarehouse.findFirst).mockResolvedValue({ ...existingWarehouse, isDefault: true } as never);
      vi.mocked(db.invWarehouse.update).mockResolvedValue({ ...existingWarehouse, isDefault: true } as never);

      // Renaming a record whose flag was out of step sends the checkbox as it was.
      await service.update(orgId, 'wh-1', { name: 'Renamed', isDefault: true });
      expect(db.organization.update).not.toHaveBeenCalled();

      // Unticking it realigns the flags with settings without clearing the configured default.
      await service.update(orgId, 'wh-1', { isDefault: false });
      expect(db.organization.update).not.toHaveBeenCalled();
      expect(db.invWarehouse.updateMany).toHaveBeenCalledWith({
        where: { orgId, id: 'wh-9', isDefault: false },
        data: { isDefault: true },
      });
    });

    it('clears the default when its own checkbox is unticked', async () => {
      vi.mocked(db.organization.findUnique).mockResolvedValue({ settings: { defaultWarehouseId: 'wh-1' } } as never);
      vi.mocked(db.invWarehouse.findFirst).mockResolvedValue({ ...existingWarehouse, isDefault: true } as never);
      vi.mocked(db.invWarehouse.update).mockResolvedValue({ ...existingWarehouse } as never);

      await service.update(orgId, 'wh-1', { isDefault: false });

      expect(db.organization.update).toHaveBeenCalledWith({
        where: { id: orgId },
        data: { settings: { defaultWarehouseId: null } },
      });
    });
  });

  describe('delete', () => {
    it('soft deletes by setting deletedAt', async () => {
      vi.mocked(db.invWarehouse.update).mockResolvedValue({
        id: 'wh-1',
        deletedAt: new Date(),
      } as never);

      await service.delete(orgId, 'wh-1');

      expect(db.invWarehouse.update).toHaveBeenCalledWith({
        where: { id: 'wh-1', orgId },
        data: { deletedAt: expect.any(Date), isDefault: false },
      });
      expect(retirement.assertWarehouseCanBeRetired).toHaveBeenCalledWith(db, orgId, 'wh-1', 'deleted');
      expect(db.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orgId,
          entityType: 'InvWarehouse',
          entityId: 'wh-1',
          action: 'DELETE',
        }),
      });
    });

    it('does not delete a warehouse that still holds stock or open documents', async () => {
      retirement.assertWarehouseCanBeRetired.mockRejectedValue(
        new DomainError('This warehouse cannot be deleted while it has stock on hand.', 'CONFLICT')
      );

      await expect(service.delete(orgId, 'wh-1')).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(db.invWarehouse.update).not.toHaveBeenCalled();
      expect(db.auditLog.create).not.toHaveBeenCalled();
    });

    it('reports a missing or already deleted warehouse as not found', async () => {
      vi.mocked(db.invWarehouse.findFirst).mockResolvedValue(null);

      await expect(service.delete(orgId, 'wh-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(db.invWarehouse.update).not.toHaveBeenCalled();
    });
  });

  describe('audit trail', () => {
    it('records who created a warehouse', async () => {
      vi.mocked(db.invWarehouse.create).mockResolvedValue(existingWarehouse as never);

      await service.create(orgId, { code: 'MAIN', name: 'Main' }, 'user-1');

      expect(db.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-1',
          entityType: 'InvWarehouse',
          entityId: 'wh-1',
          action: 'CREATE',
          newValues: expect.objectContaining({ code: 'MAIN' }),
        }),
      });
    });

    it('records old and new values of an update', async () => {
      vi.mocked(db.invWarehouse.update).mockResolvedValue({
        ...existingWarehouse,
        name: 'Renamed',
      } as never);

      await service.update(orgId, 'wh-1', { name: 'Renamed' }, 'user-1');

      expect(db.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'UPDATE',
          oldValues: expect.objectContaining({ name: 'Main' }),
          newValues: expect.objectContaining({ name: 'Renamed' }),
        }),
      });
    });

    it('checks stock and open documents before deactivating', async () => {
      retirement.assertWarehouseCanBeRetired.mockRejectedValue(
        new DomainError('This warehouse cannot be deactivated while it has reserved stock.', 'CONFLICT')
      );

      await expect(
        service.update(orgId, 'wh-1', { isActive: false }, 'user-1')
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(retirement.assertWarehouseCanBeRetired).toHaveBeenCalledWith(db, orgId, 'wh-1', 'deactivated');
      expect(db.invWarehouse.update).not.toHaveBeenCalled();
    });
  });

  describe('restore', () => {
    it('restores by clearing deletedAt', async () => {
      vi.mocked(db.invWarehouse.update).mockResolvedValue({
        id: 'wh-1',
        deletedAt: null,
      } as never);

      await service.restore(orgId, 'wh-1');

      expect(db.invWarehouse.update).toHaveBeenCalledWith({
        where: { id: 'wh-1', orgId },
        data: { deletedAt: null },
      });
    });
  });

  it('refuses to delete the configured default warehouse', async () => {
    vi.mocked(db.organization.findUnique).mockResolvedValue({ settings: { defaultWarehouseId: 'wh-1' } } as never);

    await expect(service.delete(orgId, 'wh-1')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.invWarehouse.update).not.toHaveBeenCalled();
  });
});
