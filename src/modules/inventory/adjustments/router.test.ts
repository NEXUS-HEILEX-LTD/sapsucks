import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  getById: vi.fn(),
  list: vi.fn(),
}));

vi.mock('./service', () => ({
  AdjustmentService: class {
    create = mocks.create;
    getById = mocks.getById;
    list = mocks.list;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('adjustmentsRouter', () => {
  const user = {
    id: 'user-1',
    email: 'warehouse@example.com',
    orgId: 'org-1',
    role: 'WAREHOUSE',
    permissions: ['inventory.*'],
  };
  const createCaller = createCallerFactory(appRouter);

  beforeEach(() => vi.clearAllMocks());

  it('passes tenant and actor identity to adjustment creation', async () => {
    mocks.create.mockResolvedValue({ id: 'adjustment-1' });
    const input = {
      warehouseId: 'warehouse-1',
      reason: 'CYCLE_COUNT' as const,
      lines: [{ productId: 'product-1', newQuantity: 8 }],
    };

    await createCaller({ user }).inventory.adjustments.create(input);

    expect(mocks.create).toHaveBeenCalledWith(user.orgId, user.id, input);
  });

  it('applies safe pagination defaults', async () => {
    mocks.list.mockResolvedValue({ data: [], total: 0 });

    await createCaller({ user }).inventory.adjustments.list({});

    expect(mocks.list).toHaveBeenCalledWith(user.orgId, {
      page: 1,
      pageSize: 20,
    });
  });
});
