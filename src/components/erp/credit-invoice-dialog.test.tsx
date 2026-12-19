/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryResult } from '@/test/trpc-mock';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));

vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));

import { CreditInvoiceDialog } from './credit-invoice-dialog';
import { configureFormatting } from './utils';

const invoice = {
  id: 'invoice-1', invoiceNumber: 'INV-000012', customerName: 'Northwind', issueDate: new Date('2026-12-01T00:00:00.000Z'),
  currency: 'USD', total: '121', balance: '21',
  lines: [
    { id: 'line-1', sku: 'W-1', name: 'Widget', unit: 'EA', quantity: '3', unitPrice: '20', discount: '0', quantityLeft: '2', canComeBack: true },
    { id: 'line-2', sku: 'H-1', name: 'Work', unit: 'HR', quantity: '1.5', unitPrice: '50', discount: '10', quantityLeft: '1.5', canComeBack: false },
    { id: 'line-3', sku: 'B-1', name: 'Bracket', unit: 'EA', quantity: '4', unitPrice: '1', discount: '0', quantityLeft: '0', canComeBack: true },
  ],
  warehouses: [{ id: 'wh-2', name: 'Main' }, { id: 'wh-1', name: 'Annex' }],
};
const preview = { currency: 'USD', subtotal: '40', taxRate: '10', taxAmount: '4', total: '44', balanceAfter: '0', toAccount: '23' };
const failure = (message: string) => ({ ...queryResult(undefined), error: { message } });

/** Opens the form; `results` replaces the answers of procedures. */
function open(results: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    'sales.creditNotes.creditable': queryResult(invoice), 'sales.creditNotes.preview': queryResult(preview), ...results,
  };
  trpcCalls.query.mockImplementation((path: string, _input: unknown, options?: { enabled?: boolean }) =>
    options?.enabled === false ? queryResult(undefined) : answers[path]);
  const [onClose, onSaved] = [vi.fn(), vi.fn(async () => undefined)];
  const { container } = render(<CreditInvoiceDialog row={{ id: 'invoice-1', invoiceNumber: 'INV-000012' }} onClose={onClose} onSaved={onSaved} />);
  const field = (id: string) => container.querySelector<HTMLInputElement>(`#credit-${id}`)!;
  return {
    onClose, onSaved, field,
    enter: (id: string, value: string) => fireEvent.change(field(id), { target: { value } }),
    form: () => container.querySelector('form')!,
    reason: () => screen.getByLabelText(/^Reason/) as HTMLInputElement,
    date: () => screen.getByLabelText(/^Date/) as HTMLInputElement,
    totals: () => screen.getByRole('region', { name: 'Credit note totals' }),
  };
}

describe('CreditInvoiceDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-19T12:00:00.000Z'), toFake: ['Date'] });
    trpcCalls.query.mockReset();
    trpcCalls.mutate.mockReset().mockResolvedValue({});
    configureFormatting({ locale: 'en-US', timeZone: 'UTC' });
  });
  afterEach(() => {
    vi.useRealTimers();
    configureFormatting({});
  });

  it('credits the chosen quantities at the chosen prices, and says where goods came back to', async () => {
    const dialog = open();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Credit INV-000012');
    expect(screen.getByText('Northwind · $121.00 invoiced · $21.00 to pay')).toBeTruthy();

    dialog.enter('0-quantity', '2');
    dialog.enter('0-goods', 'wh-1');
    dialog.enter('1-quantity', '1');
    dialog.enter('1-price', '12.5');
    dialog.enter('1-goods', 'stayed');
    fireEvent.change(dialog.reason(), { target: { value: 'Damaged' } });
    fireEvent.change(dialog.date(), { target: { value: '2026-12-10' } });
    expect(dialog.form().checkValidity()).toBe(true);
    fireEvent.submit(dialog.form());

    await waitFor(() => expect(dialog.onSaved).toHaveBeenCalled());
    expect(trpcCalls.mutate).toHaveBeenCalledWith('sales.creditNotes.create', {
      invoiceId: 'invoice-1',
      date: new Date('2026-12-10T00:00:00.000Z'),
      reason: 'Damaged',
      lines: [
        { invoiceLineId: 'line-1', quantity: 2, unitPrice: 20, warehouseId: 'wh-1' },
        { invoiceLineId: 'line-2', quantity: 1, unitPrice: 12.5 },
      ],
    });
  });

  it('asks whether the goods came back before it can be saved', () => {
    const dialog = open();
    fireEvent.change(dialog.reason(), { target: { value: 'Damaged' } });
    dialog.enter('0-quantity', '1');
    expect(dialog.form().checkValidity()).toBe(false);

    const options = [...(dialog.field('0-goods') as unknown as HTMLSelectElement).options].map((option) => option.textContent);
    expect(options).toEqual(['Choose', 'No', 'Yes, into Main', 'Yes, into Annex']);
    dialog.enter('0-goods', 'stayed');
    expect(dialog.form().checkValidity()).toBe(true);
    // A product without stock of its own can't come back.
    expect([...(dialog.field('1-goods') as unknown as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(['Choose', 'No']);
  });

  it('accepts no more than is left, no higher price, and no date outside the life of the invoice', () => {
    const dialog = open();
    for (const [id, good, bad] of [['0-quantity', '2', '2.0001'], ['0-price', '20', '20.0001'], ['1-quantity', '1.5', '1.6']]) {
      dialog.enter(id, bad);
      expect(dialog.field(id).checkValidity(), `${id} ${bad}`).toBe(false);
      dialog.enter(id, good);
      expect(dialog.field(id).checkValidity(), `${id} ${good}`).toBe(true);
    }
    expect([dialog.date().value, dialog.date().min, dialog.date().max]).toEqual(['2026-12-19', '2026-12-01', '2026-12-19']);
    // Nothing is left of the third line.
    expect(dialog.field('2-quantity')).toBeNull();
    expect(screen.getByText(/B-1 · 4 EA invoiced at \$1.00 · credited already/)).toBeTruthy();
  });

  it('shows the totals of the server and what they settle', async () => {
    const dialog = open();
    expect(dialog.totals().textContent).toBe('Enter a quantity to see what would be credited.');

    dialog.enter('0-quantity', '2');

    await waitFor(() => expect(trpcCalls.query).toHaveBeenCalledWith(
      'sales.creditNotes.preview',
      { invoiceId: 'invoice-1', lines: [{ invoiceLineId: 'line-1', quantity: 2, unitPrice: 20 }] },
      expect.objectContaining({ enabled: true })
    ));
    await waitFor(() => expect(dialog.totals().textContent).toContain('Total credited$44.00'));
    expect(dialog.totals().textContent).toContain('Subtotal$40.00Tax (10%)$4.00');
    expect(dialog.totals().textContent).toContain(
      'Nothing is left to pay on this invoice. $23.00 of the credit was already paid. It goes on the customer\'s account'
    );
  });

  it('fills in everything that is left', () => {
    const dialog = open();
    dialog.enter('0-price', '5');

    fireEvent.click(screen.getByRole('button', { name: 'Credit all that is left' }));

    expect(['0-quantity', '0-price', '1-quantity', '1-price'].map((id) => dialog.field(id).value)).toEqual(['2', '20', '1.5', '50']);
  });

  it('keeps the form open and says why the server refused', async () => {
    trpcCalls.mutate.mockRejectedValue(new Error('The books are locked through 2026-12-10'));
    const dialog = open({ 'sales.creditNotes.preview': failure('Only 1 of the 3 Widget on INV-000012 can still be credited') });
    fireEvent.submit(dialog.form());
    expect((await screen.findByRole('alert')).textContent).toBe('Enter the quantity to credit for at least one line.');
    expect(trpcCalls.mutate).not.toHaveBeenCalled();

    dialog.enter('0-quantity', '2');
    expect(await within(dialog.totals()).findByText('Only 1 of the 3 Widget on INV-000012 can still be credited')).toBeTruthy();
    fireEvent.submit(dialog.form());
    expect(await screen.findByText('The books are locked through 2026-12-10')).toBeTruthy();
    expect(dialog.onSaved).not.toHaveBeenCalled();
  });

  it('says that an invoice without lines cannot be credited', () => {
    open({ 'sales.creditNotes.creditable': queryResult({ ...invoice, lines: [] }) });

    expect(screen.getByText('This invoice has no lines that could be credited.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create credit note' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
