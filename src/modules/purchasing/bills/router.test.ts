import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  getById: vi.fn(),
  getByNumber: vi.fn(),
  list: vi.fn(),
  updateStatus: vi.fn(),
}));

vi.mock('./service', () => ({
  BillService: class {
    create = mocks.create;
    getById = mocks.getById;
    getByNumber = mocks.getByNumber;
    list = mocks.list;
    updateStatus = mocks.updateStatus;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('billsRouter', () => {
  const user = {
    id: 'user-1',
    email: 'accountant@example.com',
    orgId: 'org-1',
    role: 'ACCOUNTANT',
    permissions: ['purchasing.bills.*'],
  };
  const createCaller = createCallerFactory(appRouter);

  beforeEach(() => vi.clearAllMocks());

  it('exposes canonical unitCost bill lines', async () => {
    mocks.create.mockResolvedValue({ id: 'bill-1', status: 'RECEIVED' });
    const input = {
      vendorId: 'vendor-1',
      orderId: 'po-1',
      billNumber: 'B-100',
      dueDate: new Date('2099-01-31'),
      lines: [{ orderLineId: 'order-line-1', quantity: 2, unitCost: 5 }],
    };

    await createCaller({ user }).purchasing.bills.create(input);

    expect(mocks.create).toHaveBeenCalledWith(user.orgId, input, user.id);
  });

  it('looks a bill number up within its vendor', async () => {
    mocks.getByNumber.mockResolvedValue({ id: 'bill-1' });

    await createCaller({ user }).purchasing.bills.getByNumber({
      vendorId: 'vendor-1',
      billNumber: 'INV-1001',
    });

    expect(mocks.getByNumber).toHaveBeenCalledWith(user.orgId, 'vendor-1', 'INV-1001');
  });

  it('passes status changes through the tenant boundary', async () => {
    mocks.updateStatus.mockResolvedValue({ id: 'bill-1', status: 'OVERDUE' });

    await createCaller({ user }).purchasing.bills.updateStatus({
      id: 'bill-1',
      status: 'OVERDUE',
    });

    expect(mocks.updateStatus).toHaveBeenCalledWith(
      user.orgId,
      'bill-1',
      'OVERDUE',
      user.id
    );
  });
});
