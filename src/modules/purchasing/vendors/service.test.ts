import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  update: vi.fn(),
}));
const audit = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('@/shared/db/client', () => {
  const db = { purVendor: mocks, auditLog: audit, $transaction: vi.fn() };
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
  return { db };
});

const retirement = vi.hoisted(() => ({ assertVendorCanBeRetired: vi.fn() }));
vi.mock('./retirement', () => retirement);
const automaticStatuses = vi.hoisted(() => ({ refreshAutomaticStatuses: vi.fn() }));
vi.mock('@/shared/db/automatic-statuses', () => automaticStatuses);

import { Prisma } from '@prisma/client';
import { db } from '@/shared/db/client';
import { DomainError } from '@/shared/domain';
import { VendorService } from './service';

describe('VendorService', () => {
  const orgId = 'org-1';
  let service: VendorService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new VendorService();
    mocks.findFirst.mockResolvedValue({ id: 'vendor-1', code: 'V-1', name: 'Vendor', isActive: true });
    retirement.assertVendorCanBeRetired.mockResolvedValue(undefined);
  });

  describe('open business', () => {
    const openDocuments = new DomainError(
      'This vendor has open documents: 1 bill. Close or cancel them before deactivating.',
      'CONFLICT'
    );

    it('refuses to deactivate a vendor with open documents', async () => {
      retirement.assertVendorCanBeRetired.mockRejectedValue(openDocuments);

      await expect(
        service.update(orgId, 'vendor-1', { isActive: false }, 'user-1')
      ).rejects.toBe(openDocuments);

      expect(retirement.assertVendorCanBeRetired).toHaveBeenCalledWith(
        db, orgId, 'vendor-1', 'deactivating'
      );
      expect(mocks.update).not.toHaveBeenCalled();
      // Serializable, so no document can be opened for the vendor between the check and the write.
      expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    });

    it('refuses to delete a vendor with open documents', async () => {
      retirement.assertVendorCanBeRetired.mockRejectedValue(openDocuments);

      await expect(service.delete(orgId, 'vendor-1', 'user-1')).rejects.toBe(openDocuments);

      expect(retirement.assertVendorCanBeRetired).toHaveBeenCalledWith(
        db, orgId, 'vendor-1', 'deleting'
      );
      expect(mocks.update).not.toHaveBeenCalled();
      expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    });

    it.each([
      ['deactivating', () => service.update(orgId, 'vendor-1', { isActive: false }, 'user-1')],
      ['deleting', () => service.delete(orgId, 'vendor-1', 'user-1')],
    ])('refreshes document statuses before %s, like products and customers', async (_action, retire) => {
      mocks.update.mockResolvedValue({ id: 'vendor-1', isActive: false });

      await retire();

      expect(automaticStatuses.refreshAutomaticStatuses).toHaveBeenCalledWith(orgId);
      expect(automaticStatuses.refreshAutomaticStatuses.mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(db.$transaction).mock.invocationCallOrder[0]);
    });

    it('checks only when the vendor is being deactivated', async () => {
      mocks.update.mockResolvedValue({ id: 'vendor-1', code: 'V-1', name: 'Renamed', isActive: true });

      await service.update(orgId, 'vendor-1', { name: 'Renamed', isActive: true });
      mocks.findFirst.mockResolvedValue({ id: 'vendor-1', code: 'V-1', name: 'Vendor', isActive: false });
      await service.update(orgId, 'vendor-1', { isActive: false });

      expect(retirement.assertVendorCanBeRetired).not.toHaveBeenCalled();
    });
  });

  it('creates through PurVendor and normalizes identity fields', async () => {
    mocks.create.mockResolvedValue({ id: 'vendor-1' });

    await service.create(orgId, {
      code: ' vend-1 ',
      name: ' Vendor One ',
      email: 'BUYER@EXAMPLE.COM',
      paymentTerms: 'Net 30',
    });

    expect(mocks.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId,
        code: 'VEND-1',
        name: 'Vendor One',
        email: 'buyer@example.com',
        paymentTerms: 'Net 30',
      }),
    });
  });

  it('looks up code with the tenant-scoped compound selector', async () => {
    mocks.findUnique.mockResolvedValue(null);

    await service.getByCode(orgId, 'vend-1');

    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: {
        orgId_code: { orgId, code: 'VEND-1' },
        deletedAt: null,
      },
    });
  });

  it('lists only non-deleted vendors in the tenant', async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);

    const result = await service.list(orgId, {
      page: 2,
      pageSize: 25,
      search: 'parts',
      isActive: true,
    });

    expect(result).toMatchObject({ total: 0, page: 2, pageSize: 25 });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId,
          deletedAt: null,
          isActive: true,
        }),
        skip: 25,
        take: 25,
      })
    );
  });

  it('soft-deletes and deactivates only a tenant-owned vendor', async () => {
    mocks.update.mockResolvedValue({ id: 'vendor-1', isActive: false });

    await service.delete(orgId, 'vendor-1');

    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'vendor-1', orgId, deletedAt: null },
      data: { deletedAt: expect.any(Date), isActive: false },
    });
  });

  it('audits vendor creation, updates and deletion with the acting user', async () => {
    mocks.create.mockResolvedValue({ id: 'vendor-1', code: 'V-1', name: 'Vendor', isActive: true });
    mocks.update.mockResolvedValue({ id: 'vendor-1', code: 'V-1', name: 'Renamed', isActive: true });

    await service.create(orgId, { code: 'v-1', name: 'Vendor' }, 'user-1');
    await service.update(orgId, 'vendor-1', { name: 'Renamed' }, 'user-1');
    await service.delete(orgId, 'vendor-1', 'user-1');

    expect(audit.create.mock.calls.map(([call]) => [call.data.entityType, call.data.action, call.data.userId]))
      .toEqual([
        ['PurVendor', 'CREATE', 'user-1'],
        ['PurVendor', 'UPDATE', 'user-1'],
        ['PurVendor', 'DELETE', 'user-1'],
      ]);
    expect(audit.create.mock.calls[1][0].data).toMatchObject({
      oldValues: { name: 'Vendor' },
      newValues: { name: 'Renamed' },
    });
  });

  it('clears optional fields set to null and leaves omitted ones unchanged', async () => {
    mocks.update.mockResolvedValue({ id: 'vendor-1', code: 'V-1', name: 'Vendor', isActive: true });

    await service.update(orgId, 'vendor-1', {
      email: null,
      phone: null,
      address: null,
      paymentTerms: null,
      taxId: null,
      notes: null,
    });
    await service.update(orgId, 'vendor-1', { name: 'Vendor' });

    expect(mocks.update.mock.calls[0][0].data).toEqual({
      name: undefined,
      email: null,
      phone: null,
      address: Prisma.JsonNull,
      paymentTerms: null,
      taxId: null,
      notes: null,
      isActive: undefined,
    });
    expect(mocks.update.mock.calls[1][0].data).toEqual({
      name: 'Vendor',
      email: undefined,
      phone: undefined,
      address: undefined,
      paymentTerms: undefined,
      taxId: undefined,
      notes: undefined,
      isActive: undefined,
    });
  });

  it('reports updating an unknown vendor as not found', async () => {
    mocks.findFirst.mockResolvedValue(null);

    await expect(service.update(orgId, 'missing', { name: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
