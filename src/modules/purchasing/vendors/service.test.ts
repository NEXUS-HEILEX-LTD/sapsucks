import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/shared/db/client', () => ({
  db: { purVendor: mocks },
}));

import { VendorService } from './service';

describe('VendorService', () => {
  const orgId = 'org-1';
  let service: VendorService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new VendorService();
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
});
