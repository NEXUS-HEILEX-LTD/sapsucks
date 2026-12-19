/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));

import { configureFormatting } from './utils';
import { WriteOffDialog } from './write-off-dialog';

const invoice = {
  id: 'invoice-1', invoiceNumber: 'INV-000012', customer: { name: 'Northwind' }, issueDate: new Date('2026-12-01T00:00:00.000Z'),
  currency: 'USD', total: '121', paidAmount: '80', creditedAmount: '20',
};

describe('WriteOffDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-19T12:00:00.000Z'), toFake: ['Date'] });
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
    trpcCalls.mutate.mockReset().mockResolvedValue({});
    trpcCalls.query.mockReset().mockImplementation((path: string) => queryResult(
      path === 'sales.invoices.writeOffAccounts' ? [{ id: 'cogs', code: '5000', name: 'Cost of Goods Sold' }, { id: 'bad-debts', code: '6500', name: 'Bad debts' }]
        : { currency: 'USD' }
    ));
  });
  afterEach(() => {
    vi.useRealTimers();
    configureFormatting({});
  });

  function open(changes: Record<string, unknown> = {}) {
    const onSaved = vi.fn(async () => undefined);
    const { container } = render(<WriteOffDialog row={{ ...invoice, ...changes }} onClose={vi.fn()} onSaved={onSaved} />);
    const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;
    const enter = (label: RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
    return { onSaved, form: container.querySelector('form')!, field, enter };
  }

  it('offers to write off all that is left to pay, to a chosen expense account', async () => {
    const { onSaved, form, field, enter } = open();
    expect([field(/^Amount/).value, field(/^Date/).value]).toEqual(['21.00', '2026-12-19']);
    expect([field(/^Date/).min, field(/^Date/).max]).toEqual(['2026-12-01', '2026-12-19']);
    expect([...(field(/^Expense account/) as unknown as HTMLSelectElement).options].map((option) => option.textContent))
      .toEqual(['Choose', '5000 · Cost of Goods Sold', '6500 · Bad debts']);
    expect(form.checkValidity()).toBe(false);

    enter(/^Expense account/, 'bad-debts');
    enter(/^Reason/, 'Went out of business');
    expect(form.checkValidity()).toBe(true);
    fireEvent.submit(form);

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.invoices.writeOff', {
      invoiceId: 'invoice-1', amount: 21, accountId: 'bad-debts', date: new Date('2026-12-19T00:00:00.000Z'), reason: 'Went out of business',
    });
  });

  it('offers no date before an opening invoice was brought over', () => {
    const { field } = open({ openingDate: new Date('2026-12-10T00:00:00.000Z') });
    expect([field(/^Date/).min, field(/^Date/).max]).toEqual(['2026-12-10', '2026-12-19']);
  });

  it('accepts a part of it, but no more than is left', () => {
    const { field, enter } = open();
    for (const [amount, valid] of [['0.01', true], ['21', true], ['21.01', false], ['0', false]] as const) {
      enter(/^Amount/, amount);
      expect(field(/^Amount/).checkValidity(), amount).toBe(valid);
    }
  });

  it('keeps the form open and says why the server refused', async () => {
    trpcCalls.mutate.mockRejectedValue(new Error('Only 11.00 is left to pay on this invoice'));
    const { onSaved, form } = open();
    fireEvent.submit(form);

    expect((await screen.findByRole('alert')).textContent).toBe('Only 11.00 is left to pay on this invoice');
    expect(onSaved).not.toHaveBeenCalled();
  });
});
