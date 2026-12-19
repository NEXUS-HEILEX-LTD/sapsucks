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

  describe('refunds', () => {
    const cash = { id: 'account-1', code: '1000', name: 'Cash', isActive: true };
    const bank = { id: 'account-2', code: '1010', name: 'Bank', isActive: true };

    /** Opens the refund form of the on-account payment, with changes to that payment. */
    function openRefund(changes: Record<string, unknown> = {}) {
      trpcCalls.query.mockImplementation((path: string, input: Record<string, any> | undefined, options?: { enabled?: boolean }) =>
        path === 'finance.payments.list' ? queryResult(pageOf([{ ...onAccountPayment, account: cash, ...changes }]))
          : path === 'finance.accounts.list' && options?.enabled !== false ? queryResult(pageOf([cash, bank]))
            : respond(path, input, options));
      const { container } = render(<PaymentsPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
      const account = container.querySelector('#refund-account') as HTMLSelectElement;
      return { dialog: within(screen.getByRole('dialog')), form: container.querySelector('form')!, account };
    }

    it('offers everything on account, through the method and account of the payment', async () => {
      const { dialog, form, account } = openRefund();
      expect((dialog.getByLabelText('Refund amount *') as HTMLInputElement).value).toBe('20.00');
      expect((dialog.getByLabelText('Method *') as HTMLSelectElement).value).toBe('ACH');
      expect(account.selectedOptions[0].textContent).toBe('Account of the payment (1000 · Cash)');

      fireEvent.submit(form);

      await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.payments.refund', {
        id: 'payment-9', amount: 20, method: 'ACH', accountId: undefined,
      }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('refunds a chosen amount from a chosen cash or bank account', async () => {
      const { dialog, form, account } = openRefund();
      setValue(dialog.getByLabelText('Refund amount *'), '12.50');
      setValue(dialog.getByLabelText('Method *'), 'CHECK');
      setValue(account, 'account-2');
      fireEvent.submit(form);

      await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('finance.payments.refund', {
        id: 'payment-9', amount: 12.5, method: 'CHECK', accountId: 'account-2',
      }));
      expect(trpcCalls.query).toHaveBeenCalledWith(
        'finance.accounts.list',
        expect.objectContaining({ isActive: true, type: 'ASSET', codePrefix: '10' }),
        expect.anything()
      );
    });

    it('asks for another account when the one of the payment is inactive', () => {
      const { dialog, form, account } = openRefund({ account: { ...cash, code: '1020', name: 'Old bank', isActive: false } });
      expect(dialog.getByText('The account of the payment (1020 · Old bank) is inactive. Choose another one for the refund.')).toBeTruthy();
      expect(form.checkValidity()).toBe(false);

      setValue(account, 'account-2');
      expect(form.checkValidity()).toBe(true);
    });

    it('accepts only amounts that are on account', () => {
      const { dialog } = openRefund();
      const amount = dialog.getByLabelText('Refund amount *') as HTMLInputElement;

      for (const [value, valid] of [['20', true], ['0.01', true], ['20.01', false], ['0', false], ['', false]] as const) {
        setValue(amount, value);
        expect(amount.checkValidity(), value).toBe(valid);
      }
    });

    it('keeps the form open and shows why the server refused a refund', async () => {
      trpcCalls.mutate.mockRejectedValue(new Error('The refund exceeds the unapplied amount of 5.00'));
      const { dialog, form } = openRefund();
      fireEvent.submit(form);

      expect((await dialog.findByRole('alert')).textContent).toBe('The refund exceeds the unapplied amount of 5.00');
    });
  });
});
