import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ apply: vi.fn(), createCustomer: vi.fn() }));

vi.mock('./service', () => ({
  PaymentService: class {
    apply = mocks.apply;
    createCustomer = mocks.createCustomer;
  },
}));

import { appRouter } from '@/server/trpc/root';
import { createCallerFactory } from '@/server/trpc/trpc';

describe('paymentsRouter', () => {
  const createCaller = createCallerFactory(appRouter);
  const accountant = {
    id: 'user-1',
    email: 'accountant@example.com',
    orgId: 'org-1',
    role: 'ACCOUNTANT',
    permissions: [],
  };

  beforeEach(() => vi.clearAllMocks());

  it('records a payment without applications, to be held on account', async () => {
    mocks.createCustomer.mockResolvedValue({ id: 'payment-1' });

    await createCaller({ user: accountant }).finance.payments.createCustomer({
      customerId: 'customer-1',
      amount: 50,
      method: 'ACH',
      date: new Date('2026-11-17T12:00:00Z'),
    });

    expect(mocks.createCustomer).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({ amount: 50, applications: [] }),
      'user-1'
    );
  });

  it('applies an on-account payment to documents', async () => {
    mocks.apply.mockResolvedValue({ id: 'payment-1' });

    await createCaller({ user: accountant }).finance.payments.applyToDocuments({
      id: 'payment-1',
      applications: [{ invoiceId: 'invoice-1', amount: 10 }],
    });

    expect(mocks.apply).toHaveBeenCalledWith('org-1', 'payment-1', [{ invoiceId: 'invoice-1', amount: 10 }], 'user-1');
  });

  it('requires exactly one document per application', async () => {
    await expect(createCaller({ user: accountant }).finance.payments.applyToDocuments({
      id: 'payment-1',
      applications: [{ invoiceId: 'invoice-1', billId: 'bill-1', amount: 10 }],
    })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('keeps applying payments away from read-only users', async () => {
    const viewer = { ...accountant, role: 'VIEWER', permissions: ['*.read'] };

    await expect(createCaller({ user: viewer }).finance.payments.applyToDocuments({
      id: 'payment-1',
      applications: [{ invoiceId: 'invoice-1', amount: 10 }],
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
