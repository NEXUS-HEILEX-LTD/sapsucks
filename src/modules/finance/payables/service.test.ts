import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/db/client', () => ({
  db: {
    organization: { findUnique: vi.fn(async () => ({ settings: { timezone: 'UTC' } })) },
    finApEntry: { findMany: vi.fn(), count: vi.fn() },
  },
}));

import { db } from '@/shared/db/client';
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

  it('aggregates AP aging both globally and by vendor', async () => {
    const asOf = new Date('2026-08-31T00:00:00.000Z');
    vi.mocked(db.finApEntry.findMany).mockResolvedValue([
      {
        id: 'ap-1', vendorId: 'vendor-1', amount: 50, balance: 50,
        dueDate: new Date('2026-08-15T00:00:00.000Z'), vendor: { id: 'vendor-1' },
        bill: { status: 'RECEIVED', updatedAt: asOf, paymentApplications: [] },
      },
      {
        id: 'ap-2', vendorId: 'vendor-2', amount: 75, balance: 0,
        dueDate: new Date('2026-05-01T00:00:00.000Z'), vendor: { id: 'vendor-2' },
        bill: { status: 'PAID', updatedAt: asOf, paymentApplications: [] },
      },
    ] as never);
    const service = new PayablesService();

    const result = await service.aging('org-a', asOf);

    expect(db.finApEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-a', bill: { issueDate: { lte: asOf } } },
      })
    );

    expect(result.buckets).toEqual({
      current: 0,
      days1To30: 50,
      days31To60: 0,
      days61To90: 0,
      over90: 75,
      total: 125,
    });
    expect(result.vendors).toHaveLength(2);
  });

  it('uses the payment date rather than application insertion time at the cutoff', async () => {
    const asOf = new Date('2026-08-31T00:00:00.000Z');
    vi.mocked(db.finApEntry.findMany).mockResolvedValue([{
      id: 'ap-1', vendorId: 'vendor-1', amount: 100, balance: 0,
      dueDate: new Date('2026-08-15T00:00:00.000Z'), vendor: { id: 'vendor-1' },
      bill: {
        status: 'PAID', updatedAt: asOf,
        paymentApplications: [{
          amount: 35,
          createdAt: new Date('2026-09-10T00:00:00.000Z'),
          payment: { date: new Date('2026-08-20T00:00:00.000Z'), reversedAt: null },
        }],
      },
    }] as never);

    const result = await new PayablesService().aging('org-a', asOf);

    expect(result.buckets.total).toEqual(65);
  });
});
