'use client';

import { FormEvent, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { PrimaryButton, SecondaryButton } from './page-primitives';
import { centsToAmount, openBalanceCents } from './payment-allocation';
import type { RowDialogProps } from './types';
import { calendarDate, formatMoney, todayIso, valueAt } from './utils';

/** Writes off what a customer will never pay of an invoice. */
export function WriteOffDialog({ row, onClose, onSaved }: RowDialogProps) {
  const { currency: organizationCurrency } = useOrganizationPreferences();
  const accounts = trpc.sales.invoices.writeOffAccounts.useQuery(undefined, { retry: false });
  const writeOff = trpc.sales.invoices.writeOff.useMutation({ retry: false });
  const open = centsToAmount(openBalanceCents(row));
  // An opening invoice is only in the books from the cut-over date on.
  const earliest = new Date((row.openingDate ?? row.issueDate) as string | Date).toISOString().slice(0, 10);
  const today = todayIso();
  const latest = earliest > today ? earliest : today;
  const [form, setForm] = useState({ amount: open, date: latest, accountId: '', reason: '' });
  const [message, setMessage] = useState('');
  const currency = String(row.currency ?? organizationCurrency);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    try {
      await writeOff.mutateAsync({
        invoiceId: String(row.id),
        amount: Number(form.amount),
        accountId: form.accountId,
        date: calendarDate(form.date),
        reason: form.reason,
      });
      await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The amount could not be written off.');
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="write-off-title">
      <button type="button" className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" onClick={onClose} aria-label="Close write-off form" />
      <form onSubmit={submit} className="relative max-h-[calc(100vh-2rem)] w-full max-w-xl overflow-y-auto rounded-3xl bg-white shadow-2xl">
        <div className="border-b border-slate-200 px-6 py-5">
          <p className="erp-eyebrow">Write-off</p>
          <h2 id="write-off-title" className="mt-1 text-xl font-bold text-slate-950">Write off {String(row.invoiceNumber)}</h2>
          <p className="mt-1 text-sm leading-6 text-slate-500">
            {String(valueAt(row, 'customer.name') ?? '')} · {formatMoney(open, currency)} to pay. Write off what you will never
            receive. It becomes an expense; sales and cash stay as they are.
          </p>
        </div>
        <div className="grid gap-5 p-6 sm:grid-cols-2">
          {message || accounts.error ? (
            <p className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message || accounts.error?.message}</p>
          ) : null}
          <label>
            <span className="erp-label">Amount *</span>
            <input className="erp-input" required type="number" min="0.01" step="0.01" max={open} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} />
          </label>
          <label>
            <span className="erp-label">Date *</span>
            <input className="erp-input" required type="date" min={earliest} max={latest} value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} />
          </label>
          <label className="sm:col-span-2">
            <span className="erp-label">Expense account *</span>
            <select className="erp-input" required value={form.accountId} onChange={(event) => setForm({ ...form, accountId: event.target.value })}>
              <option value="">{accounts.isLoading ? 'Loading accounts…' : 'Choose'}</option>
              {accounts.data?.map((account) => <option key={account.id} value={account.id}>{account.code} · {account.name}</option>)}
            </select>
            <span className="mt-1.5 block text-xs text-slate-500">An account of its own, such as “Bad debts”, shows the losses separately. Add it under Finance, Chart of accounts.</span>
          </label>
          <label className="sm:col-span-2">
            <span className="erp-label">Reason *</span>
            <input className="erp-input" required maxLength={2000} placeholder="The customer went out of business" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} />
          </label>
        </div>
        <div className="flex justify-end gap-2 rounded-b-3xl border-t border-slate-200 bg-slate-50 px-6 py-4">
          <SecondaryButton onClick={onClose} disabled={writeOff.isPending}>Cancel</SecondaryButton>
          <PrimaryButton type="submit" disabled={writeOff.isPending}>{writeOff.isPending ? 'Saving…' : 'Write off'}</PrimaryButton>
        </div>
      </form>
    </div>
  );
}
