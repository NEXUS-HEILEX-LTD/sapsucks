import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  reverse: vi.fn(),
  getById: vi.fn(),
  list: vi.fn(),
}));

vi.mock('./service', () => ({
  ReceiptService: class {
    create = mocks.create;
    reverse = mocks.reverse;
    getById = mocks.getById;
    list = mocks.list;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('receiptsRouter', () => {
  const user = {
    id: 'user-1',
    email: 'receiver@example.com',
    orgId: 'org-1',
    role: 'WAREHOUSE',
    permissions: ['purchasing.receipts.*'],
  };
  const createCaller = createCallerFactory(appRouter);

  beforeEach(() => vi.clearAllMocks());

  it('passes the authenticated receiver to receipt creation', async () => {
    mocks.create.mockResolvedValue({ receipt: { id: 'receipt-1' } });
    const input = {
      orderId: 'po-1',
      lines: [{ orderLineId: 'line-1', quantity: 2 }],
    };

    await createCaller({ user }).purchasing.receipts.create(input);

    expect(mocks.create).toHaveBeenCalledWith(user.orgId, user.id, input);
  });

  it('rejects zero receipt quantity', async () => {
    await expect(
      createCaller({ user }).purchasing.receipts.create({
        orderId: 'po-1',
        lines: [{ orderLineId: 'line-1', quantity: 0 }],
      })
    ).rejects.toThrow();
  });

  it('passes tenant, actor, receipt, and reason to the guarded reversal workflow', async () => {
    mocks.reverse.mockResolvedValue({ receipt: { id: 'receipt-1' } });

    await createCaller({ user }).purchasing.receipts.reverse({
      id: 'receipt-1',
      reason: 'Damaged shipment',
    });

    expect(mocks.reverse).toHaveBeenCalledWith(
      user.orgId,
      user.id,
      'receipt-1',
      'Damaged shipment'
    );
  });
});
