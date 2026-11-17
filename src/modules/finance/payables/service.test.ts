import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    organization: { findUnique: vi.fn(async () => ({ settings: { timezone: 'UTC' } })) },
    finApEntry: { findMany: vi.fn(), count: vi.fn() },
    purVendor: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

import { db } from '@/shared/db/client';
import { Prisma } from '@prisma/client';
import { PayablesService } from './service';

describe('PayablesService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists only positive balances belonging to the requested tenant and vendor', async () => {
    vi.mocked(db.finApEntry.findMany).mockResolvedValue([]);
    vi.mocked(db.finApEntry.count).mockResolvedValue(1);
    const service = new PayablesService();

    await service.list('org-a', { page: 1, pageSize: 20, vendorId: 'vendor-1' });

    expect(db.finApEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-a', balance: { gt: 0 }, vendorId: 'vendor-1' },
      })
    );
  });

  it('ages open payables both globally and by vendor', async () => {
    const asOf = new Date('2026-08-31T00:00:00.000Z');
    vi.mocked(db.$queryRaw).mockResolvedValue([
      { partnerId: 'vendor-1', dueDate: new Date('2026-08-15T00:00:00.000Z'), balance: new Prisma.Decimal(40) },
      { partnerId: 'vendor-1', dueDate: new Date('2026-09-15T00:00:00.000Z'), balance: new Prisma.Decimal(25) },
    ] as never);
    vi.mocked(db.purVendor.findMany).mockResolvedValue([{ id: 'vendor-1', name: 'Vendor' }] as never);

    const result = await new PayablesService().aging('org-a', asOf);

    const query = vi.mocked(db.$queryRaw).mock.calls[0][0] as unknown as { sql: string };
    expect(query.sql).toContain('"fin_ap_entries"');
    expect(query.sql).toContain('"pur_bills"');
    expect(result.buckets).toMatchObject({ current: 25, days1To30: 40, total: 65 });
    expect(result.vendors).toEqual([
      expect.objectContaining({ vendor: { id: 'vendor-1', name: 'Vendor' } }),
    ]);
  });
});
