/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOf, queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', role: 'OWNER', permissions: ['*'] } }),
}));

import { PaymentsPage } from './payments-page';

const onAccountPayment = {
  id: 'payment-9',
  type: 'CUSTOMER_PAYMENT',
  entityId: 'customer-1',
  partnerName: 'Northwind',
  date: '2026-11-10T00:00:00.000Z',
  method: 'ACH',
  amount: '100',
  appliedAmount: '80',
  unappliedAmount: '20',
  reversedAt: null,
};

const openInvoices = [
  { id: 'invoice-1', invoiceNumber: 'INV-000001', status: 'OVERDUE', dueDate: '2026-10-01T00:00:00.000Z', total: '30', paidAmount: '0' },
  { id: 'invoice-2', invoiceNumber: 'INV-000002', status: 'PARTIAL', dueDate: '2026-11-01T00:00:00.000Z', total: '60', paidAmount: '10' },
];

function respond(path: string, input: Record<string, any> | undefined, options?: { enabled?: boolean }) {
  if (options?.enabled === false) return queryResult(undefined);
  switch (path) {
    case 'auth.preferences':
      return queryResult({ currency: 'USD', locale: 'en-US', timezone: 'UTC' });
    case 'finance.payments.list':
      return queryResult(pageOf(input?.page === 2 ? [] : [onAccountPayment], input?.page ?? 1, 2));
    case 'sales.customers.list':
      return queryResult(pageOf([{ id: 'customer-1', name: 'Northwind', email: 'ap@northwind.test' }]));
    case 'sales.invoices.list':
      return queryResult(input?.customerId === 'customer-1' ? pageOf(openInvoices) : pageOf([]));
    default:
      return queryResult(pageOf([]));
  }
}

function setValue(element: Element, value: string) {
  fireEvent.change(element, { target: { value } });
}

describe('PaymentsPage', () => {
  beforeEach(() => {
    trpcCalls.query.mockReset().mockImplementation(respond);
    trpcCalls.mutate.mockReset().mockResolvedValue({});
  });

  it('pages through payments on the server', () => {
    render(<PaymentsPage />);

    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(trpcCalls.query).toHaveBeenCalledWith(
      'finance.payments.list',
      { page: 2, pageSize: 20, type: undefined },
      expect.anything()
    );
  });

  it('splits one receipt across invoices, oldest due first, and keeps the rest on account', async () => {
    const { container } = render(<PaymentsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Receive customer payment' }));

    setValue(container.querySelector('#payment-partner')!, 'customer-1');
    expect(trpcCalls.query).toHaveBeenCalledWith(
      'sales.invoices.list',
      expect.objectContaining({ customerId: 'customer-1', statuses: ['SENT', 'PARTIAL', 'OVERDUE'], sort: 'dueDate' }),
      expect.anything()
    );
    const dialog = screen.getByRole('dialog');
    setValue(within(dialog).getByLabelText('Payment amount *'), '100');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allocate oldest first' }));

    expect((within(dialog).getByLabelText('Amount to apply to INV-000001') as HTMLInputElement).value).toBe('30.00');
    expect((within(dialog).getByLabelText('Amount to apply to INV-000002') as HTMLInputElement).value).toBe('50.00');
    expect(within(dialog).getByText(/On account/).textContent).toMatch(/On account .*20\.00/);

    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.payments.createCustomer', expect.objectContaining({
      customerId: 'customer-1',
      amount: 100,
      applications: [
        { invoiceId: 'invoice-1', amount: 30 },
        { invoiceId: 'invoice-2', amount: 50 },
      ],
    }));
  });

  it('refuses to apply more than the payment amount', async () => {
    const { container } = render(<PaymentsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Receive customer payment' }));
    setValue(container.querySelector('#payment-partner')!, 'customer-1');
    const dialog = screen.getByRole('dialog');
    setValue(within(dialog).getByLabelText('Payment amount *'), '20');
    setValue(within(dialog).getByLabelText('Amount to apply to INV-000001'), '25');

    fireEvent.submit(container.querySelector('form')!);

    expect(await within(dialog).findByText('The amounts applied exceed the amount available.')).toBeTruthy();
    expect(trpcCalls.mutate).not.toHaveBeenCalled();
  });

  it('applies the on-account remainder of an earlier payment', async () => {
    const { container } = render(<PaymentsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toMatch(/^Apply .*20\.00 on account$/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allocate oldest first' }));
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.payments.applyToDocuments', {
      id: 'payment-9',
      applications: [{ invoiceId: 'invoice-1', amount: 20 }],
    });
  });

  it('offers no reversal of a payment that has been partly refunded', () => {
    const refunded = {
      ...onAccountPayment, id: 'payment-10', reference: 'REFUNDED', unappliedAmount: '5', refundedAmount: '15',
      refunds: [{ id: 'refund-1', amount: '15' }],
    };
    trpcCalls.query.mockImplementation((path: string, input: Record<string, any> | undefined, options?: { enabled?: boolean }) =>
      path === 'finance.payments.list'
        ? queryResult(pageOf([{ ...onAccountPayment, reference: 'OPEN', refundedAmount: '0', refunds: [] }, refunded]))
        : respond(path, input, options));
    render(<PaymentsPage />);

    const row = (reference: string) => screen.getAllByRole('row').find((candidate) => candidate.textContent?.includes(reference))!;
    expect(within(row('OPEN')).queryByRole('button', { name: 'Reverse' })).not.toBeNull();
    expect(within(row('REFUNDED')).queryByRole('button', { name: 'Reverse' })).toBeNull();
    // What is still on account can still be applied or refunded.
    expect(within(row('REFUNDED')).queryByRole('button', { name: 'Refund' })).not.toBeNull();
  });

  it('refunds what is left on account', async () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValueOnce('20.00').mockReturnValueOnce('Check');
    render(<PaymentsPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));

    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.payments.refund', {
      id: 'payment-9',
      amount: 20,
      method: 'Check',
    }));
    expect(prompt.mock.calls[0][1]).toBe('20.00');
    prompt.mockRestore();
  });
});
