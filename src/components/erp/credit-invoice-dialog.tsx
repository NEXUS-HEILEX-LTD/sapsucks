'use client';

import { FormEvent, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { trpc } from '@/lib/trpc/client';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import type { AppRouter } from '@/server/trpc/root';
import { ErrorState, LoadingTable, PrimaryButton, SecondaryButton } from './page-primitives';
import type { RowDialogProps } from './types';
import { calendarDate, formatMoney, formatNumber, formatPercent, todayIso } from './utils';

type Creditable = inferRouterOutputs<AppRouter>['sales']['creditNotes']['creditable'];
type CreditableLine = Creditable['lines'][number];

/** What is entered for a line. `goods` is the warehouse they came back to, or STAYED. */
interface Entry {
  quantity: string;
  unitPrice: string;
  goods: string;
}

const STAYED = 'stayed';

function LineFields({ line, entry, prefix, currency, warehouses, onChange }: {
  line: CreditableLine;
  entry: Entry;
  prefix: string;
  currency: string;
  warehouses: Creditable['warehouses'];
  onChange: (change: Partial<Entry>) => void;
}) {
  const left = Number(line.quantityLeft);
  const discount = Number(line.discount);
  const credited = Number(entry.quantity) > 0;
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
      <p className="text-sm font-semibold text-slate-950">{line.name}</p>
      <p className="mt-0.5 text-xs leading-5 text-slate-500">
        {line.sku} · {formatNumber(line.quantity, 4)} {line.unit} invoiced at {formatMoney(line.unitPrice, currency, 4)}
        {discount > 0 ? ` less ${formatPercent(discount)}` : ''} · {left > 0 ? `${formatNumber(left, 4)} left to credit` : 'credited already'}
      </p>
      {left > 0 ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1.6fr]">
          <div>
            <label htmlFor={`${prefix}-quantity`} className="erp-label">Quantity to credit</label>
            <input
              id={`${prefix}-quantity`} className="erp-input" type="number" min="0" max={left} step="0.0001"
              value={entry.quantity} onChange={(event) => onChange({ quantity: event.target.value })}
            />
          </div>
          <div>
            <label htmlFor={`${prefix}-price`} className="erp-label">Credited price</label>
            <input
              id={`${prefix}-price`} className="erp-input" type="number" min="0" max={String(line.unitPrice)} step="0.0001" required={credited}
              value={entry.unitPrice} onChange={(event) => onChange({ unitPrice: event.target.value })}
            />
            <p className="mt-1.5 text-xs leading-5 text-slate-500">
              Enter less to only reduce the price.{discount > 0 ? ' The discount applies to it.' : ''}
            </p>
          </div>
          <div>
            <label htmlFor={`${prefix}-goods`} className="erp-label">Goods back in stock?{credited ? <span className="text-rose-600"> *</span> : null}</label>
            <select
              id={`${prefix}-goods`} className="erp-input" required={credited}
              value={entry.goods} onChange={(event) => onChange({ goods: event.target.value })}
            >
              <option value="">Choose</option>
              <option value={STAYED}>No</option>
              {line.canComeBack ? warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>Into {warehouse.name}</option>) : null}
            </select>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The totals of the credit note as the server works them out, and what it settles. */
function CreditSummary({ invoice, lines }: {
  invoice: Creditable;
  lines: Array<{ invoiceLineId: string; quantity: number; unitPrice: number }>;
}) {
  // Compared as text: equal entries are the same request.
  const requested = useDebouncedValue(JSON.stringify(lines));
  const request = JSON.parse(requested) as typeof lines;
  const preview = trpc.sales.creditNotes.preview.useQuery(
    { invoiceId: invoice.id, lines: request },
    { enabled: request.length > 0, retry: false, placeholderData: keepPreviousData },
  );
  if (lines.length === 0) return <p className="text-sm text-slate-500">Enter a quantity to see what would be credited.</p>;
  if (preview.error) return <p className="text-sm text-rose-700" role="alert">{preview.error.message}</p>;
  if (!preview.data) return <p className="text-sm text-slate-500">Working out the totals…</p>;
  const { subtotal, taxRate, taxAmount, total, balanceAfter, toAccount } = preview.data;
  const money = (amount: unknown) => formatMoney(amount, invoice.currency);
  return (
    <div className="space-y-3 text-sm text-slate-700">
      <dl className="space-y-1">
        {[['Subtotal', money(subtotal)], [`Tax (${formatPercent(taxRate)})`, money(taxAmount)], ['Total credited', money(total)]].map(([label, value], index) => (
          <div key={label} className={`flex justify-between gap-4 ${index === 2 ? 'font-bold text-slate-950' : ''}`}>
            <dt>{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="leading-6">
        {Number(balanceAfter) > 0 ? `The customer still has to pay ${money(balanceAfter)} of this invoice.` : 'Nothing is left to pay on this invoice.'}
        {Number(toAccount) > 0
          ? ` ${money(toAccount)} of the credit was already paid. It goes on the customer's account, where you can refund it or apply it to another invoice (Finance, Payments).`
          : ''}
      </p>
    </div>
  );
}

/** Credits some or all lines of an issued invoice. */
export function CreditInvoiceDialog({ row, onClose, onSaved }: RowDialogProps) {
  const creditable = trpc.sales.creditNotes.creditable.useQuery({ invoiceId: String(row.id) }, { retry: false });
  const create = trpc.sales.creditNotes.create.useMutation({ retry: false });
  const [entries, setEntries] = useState<Record<string, Partial<Entry>>>({});
  const [chosenDate, setChosenDate] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');

  const invoice = creditable.data;
  const issuedOn = invoice ? new Date(invoice.issueDate).toISOString().slice(0, 10) : '';
  const today = todayIso();
  // An invoice can be dated ahead of today after the organization's time zone changed.
  const latest = issuedOn > today ? issuedOn : today;
  const date = chosenDate ?? latest;
  const open = invoice?.lines.filter((line) => Number(line.quantityLeft) > 0) ?? [];
  const entryOf = (line: CreditableLine): Entry => ({ quantity: '', unitPrice: String(line.unitPrice), goods: '', ...entries[line.id] });
  const change = (id: string, values: Partial<Entry>) => setEntries((current) => ({ ...current, [id]: { ...current[id], ...values } }));
  const credited = open
    .map((line) => ({ line, entry: entryOf(line) }))
    .filter(({ entry }) => Number(entry.quantity) > 0)
    .map(({ line, entry }) => ({ invoiceLineId: line.id, quantity: Number(entry.quantity), unitPrice: Number(entry.unitPrice) }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!invoice) return;
    setMessage('');
    if (credited.length === 0) {
      setMessage('Enter the quantity to credit for at least one line.');
      return;
    }
    try {
      await create.mutateAsync({
        invoiceId: invoice.id,
        date: calendarDate(date),
        reason,
        lines: credited.map((line) => {
          const goods = entries[line.invoiceLineId]?.goods;
          return goods && goods !== STAYED ? { ...line, warehouseId: goods } : line;
        }),
      });
      await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The credit note could not be created.');
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex justify-end" role="dialog" aria-modal="true" aria-labelledby="credit-title">
      <button type="button" className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm" onClick={onClose} aria-label="Close credit form" />
      <section className="relative flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-5 sm:px-7">
          <div>
            <p className="erp-eyebrow">New credit note</p>
            <h2 id="credit-title" className="mt-1 text-xl font-bold text-slate-950">Credit {String(row.invoiceNumber)}</h2>
            {invoice ? (
              <p className="mt-1 text-sm text-slate-500">
                {invoice.customerName} · {formatMoney(invoice.total, invoice.currency)} invoiced · {formatMoney(invoice.balance, invoice.currency)} to pay
              </p>
            ) : null}
          </div>
          <button type="button" className="erp-icon-button" onClick={onClose}>Close</button>
        </div>
        {creditable.error ? <ErrorState message={creditable.error.message} onRetry={() => creditable.refetch()} />
          : !invoice ? <LoadingTable columns={3} /> : (
            <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-6 sm:px-7">
                <div className="grid gap-5 sm:grid-cols-3">
                  <label>
                    <span className="erp-label">Date<span className="text-rose-600"> *</span></span>
                    <input className="erp-input" type="date" required min={issuedOn} max={latest} value={date} onChange={(event) => setChosenDate(event.target.value)} />
                  </label>
                  <label className="sm:col-span-2">
                    <span className="erp-label">Reason<span className="text-rose-600"> *</span></span>
                    <input className="erp-input" required maxLength={2000} placeholder="Damaged in transport" value={reason} onChange={(event) => setReason(event.target.value)} />
                    <span className="mt-1.5 block text-xs text-slate-500">Printed on the credit note.</span>
                  </label>
                </div>
                <fieldset>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <legend className="text-sm font-semibold text-slate-900">What to credit</legend>
                    {open.length > 0 ? (
                      <button
                        type="button"
                        className="text-sm font-semibold text-indigo-700 hover:underline"
                        onClick={() => open.forEach((line) => change(line.id, { quantity: String(line.quantityLeft), unitPrice: String(line.unitPrice) }))}
                      >
                        Credit all that is left
                      </button>
                    ) : null}
                  </div>
                  {invoice.lines.length === 0 ? (
                    <p className="mt-1 text-sm text-slate-500">This invoice has no lines that could be credited. You can write off what the customer will not pay.</p>
                  ) : (
                    <p className="mb-3 mt-1 text-xs text-slate-500">Each unit can be credited once, even if only its price is reduced.</p>
                  )}
                  <div className="space-y-3">
                    {invoice.lines.map((line, index) => (
                      <LineFields
                        key={line.id}
                        line={line}
                        entry={entryOf(line)}
                        prefix={`credit-${index}`}
                        currency={invoice.currency}
                        warehouses={invoice.warehouses}
                        onChange={(values) => change(line.id, values)}
                      />
                    ))}
                  </div>
                </fieldset>
                <section className="rounded-2xl border border-slate-200 p-4" aria-label="Credit note totals">
                  <CreditSummary invoice={invoice} lines={credited} />
                </section>
              </div>
              <div className="border-t border-slate-200 bg-slate-50 px-5 py-4 sm:px-7">
                {message ? <p className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</p> : null}
                <div className="flex items-center justify-end gap-2">
                  <SecondaryButton onClick={onClose} disabled={create.isPending}>Cancel</SecondaryButton>
                  <PrimaryButton type="submit" disabled={create.isPending || open.length === 0}>{create.isPending ? 'Saving…' : 'Create credit note'}</PrimaryButton>
                </div>
              </div>
            </form>
          )}
      </section>
    </div>
  );
}
