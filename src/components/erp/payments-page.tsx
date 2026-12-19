'use client';

import { FormEvent, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { LookupSelect } from './lookup-select';
import { DataTable, EmptyState, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton } from './page-primitives';
import {
  allocationTotals,
  applicationsFrom,
  autoAllocate,
  centsToAmount,
  openBalanceCents,
  toCents,
} from './payment-allocation';
import { calendarDate, formatDate, formatMoney, humanize, normalizeRows, resolvePath, todayIso, totalPages, totalRows } from './utils';

type PaymentKind = 'customer' | 'vendor';
type Allocations = Record<string, string>;
type Dialog =
  | { mode: 'new'; kind: PaymentKind }
  | { mode: 'apply'; kind: PaymentKind; payment: Record<string, any> }
  | null;

const PAGE_SIZE = 20;
const DOCUMENT_PAGE_SIZE = 10;
const OPEN_STATUSES: Record<PaymentKind, string[]> = {
  customer: ['SENT', 'PARTIAL', 'OVERDUE'],
  vendor: ['RECEIVED', 'PARTIAL', 'OVERDUE'],
};

const PAYMENT_METHODS = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CARD', label: 'Card' },
  { value: 'CHECK', label: 'Check' },
  { value: 'CASH', label: 'Cash' },
  { value: 'OTHER', label: 'Other' },
];
// The server takes payments and refunds only through active cash and bank accounts.
const CASH_ACCOUNTS = { isActive: true, type: 'ASSET', codePrefix: '10' };

function emptyForm() {
  return {
    partnerId: '',
    accountId: '',
    amount: '',
    method: 'BANK_TRANSFER',
    reference: '',
    date: todayIso(),
  };
}

/** The open invoices or bills of one partner, oldest due first, with an amount to apply to each. */
function OpenDocumentAllocation({
  kind,
  partnerId,
  availableCents,
  allocations,
  onChange,
  currency,
}: {
  kind: PaymentKind;
  partnerId: string;
  availableCents: number;
  allocations: Allocations;
  onChange: (allocations: Allocations) => void;
  currency: string;
}) {
  const [page, setPage] = useState(1);
  const procedure = resolvePath(trpc, kind === 'customer' ? 'sales.invoices.list' : 'purchasing.bills.list') as any;
  const query = procedure.useQuery(
    {
      ...(kind === 'customer' ? { customerId: partnerId } : { vendorId: partnerId }),
      statuses: OPEN_STATUSES[kind],
      sort: 'dueDate',
      page,
      pageSize: DOCUMENT_PAGE_SIZE,
    },
    { enabled: Boolean(partnerId), retry: false },
  );
  const rows = normalizeRows(query.data);
  const pages = totalPages(query.data, 1);
  const documentCount = totalRows(query.data, rows.length);
  const totals = allocationTotals(availableCents, allocations);
  const noun = kind === 'customer' ? 'invoice' : 'bill';
  const overBalance = rows.filter((row) => toCents(allocations[String(row.id)]) > openBalanceCents(row));

  if (!partnerId) {
    return <p className="text-sm text-slate-500">Choose the {kind} to see their open {noun}s.</p>;
  }

  return (
    <div className="space-y-3">
      {query.isLoading ? <p className="text-sm text-slate-500">Loading open {noun}s…</p>
        : query.error ? <p className="text-sm text-rose-700">{query.error.message}</p>
          : rows.length === 0 ? <p className="text-sm text-slate-500">No open {noun}s. The whole amount will be held on account.</p>
            : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th scope="col">{kind === 'customer' ? 'Invoice' : 'Bill'}</th>
                      <th scope="col">Due</th>
                      <th scope="col" className="text-right">Open balance</th>
                      <th scope="col" className="text-right">Apply</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const id = String(row.id);
                      const balance = openBalanceCents(row);
                      return (
                        <tr key={id}>
                          <td>{String(kind === 'customer' ? row.invoiceNumber : row.billNumber)}{row.status === 'OVERDUE' ? <span className="ml-2 text-xs font-semibold text-rose-700">Overdue</span> : null}</td>
                          <td>{formatDate(row.dueDate)}</td>
                          <td className="text-right">{formatMoney(centsToAmount(balance), String(row.currency ?? currency))}</td>
                          <td className="text-right">
                            <input
                              aria-label={`Amount to apply to ${String(kind === 'customer' ? row.invoiceNumber : row.billNumber)}`}
                              className="erp-input ml-auto w-28 text-right"
                              type="number"
                              min="0"
                              step="0.01"
                              max={centsToAmount(balance)}
                              value={allocations[id] ?? ''}
                              onChange={(event) => onChange({ ...allocations, [id]: event.target.value })}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
      {pages > 1 ? (
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>{documentCount} open {noun}s · page {page} of {pages}</span>
          <span className="flex gap-2">
            <button type="button" className="font-semibold text-indigo-700 hover:underline disabled:text-slate-400" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button type="button" className="font-semibold text-indigo-700 hover:underline disabled:text-slate-400" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm">
        <span className="flex gap-3">
          <button
            type="button"
            className="font-semibold text-indigo-700 hover:underline disabled:text-slate-400"
            disabled={rows.length === 0 || availableCents <= 0}
            onClick={() => onChange(autoAllocate(availableCents, rows.map((row) => ({ id: String(row.id), balanceCents: openBalanceCents(row) }))))}
          >
            Allocate oldest first
          </button>
          <button type="button" className="font-semibold text-slate-600 hover:underline" onClick={() => onChange({})}>Clear</button>
        </span>
        <span className="text-slate-700">
          Applied <strong>{formatMoney(centsToAmount(totals.appliedCents), currency)}</strong>
          {' · '}On account <strong>{formatMoney(centsToAmount(Math.max(0, totals.unappliedCents)), currency)}</strong>
        </span>
      </div>
      {totals.overApplied ? <p className="text-sm text-rose-700" role="alert">The amounts applied exceed {formatMoney(centsToAmount(availableCents), currency)}.</p> : null}
      {overBalance.length ? <p className="text-sm text-rose-700" role="alert">An amount is larger than the open balance of its {noun}.</p> : null}
    </div>
  );
}

/** Pays back what is still on account: to the customer, or from a prepaid vendor. */
function RefundDialog({
  payment,
  currency,
  onClose,
  onRefunded,
}: {
  payment: Record<string, any>;
  currency: string;
  onClose: () => void;
  onRefunded: () => Promise<void>;
}) {
  const refundProcedure = resolvePath(trpc, 'finance.payments.refund') as any;
  const refundPayment = refundProcedure.useMutation({ retry: false });
  const available = centsToAmount(toCents(payment.unappliedAmount));
  const [form, setForm] = useState({ amount: available, method: String(payment.method), accountId: '' });
  const [message, setMessage] = useState('');
  // Payments recorded through the API can have a method of their own, such as ACH.
  const methods = PAYMENT_METHODS.some((method) => method.value === payment.method)
    ? PAYMENT_METHODS
    : [{ value: String(payment.method), label: humanize(String(payment.method)) }, ...PAYMENT_METHODS];
  const account = payment.account ? `${payment.account.code} · ${payment.account.name}` : null;
  // Without a choice the refund goes through the payment's own account, which may be closed by now.
  const accountClosed = payment.account?.isActive === false;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    try {
      await refundPayment.mutateAsync({
        id: String(payment.id),
        amount: Number(form.amount),
        method: form.method,
        accountId: form.accountId || undefined,
      });
      await onRefunded();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The refund could not be recorded.');
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="refund-title">
      <button type="button" className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" onClick={onClose} aria-label="Close refund form" />
      <form onSubmit={submit} className="relative max-h-[calc(100vh-2rem)] w-full max-w-xl overflow-y-auto rounded-3xl bg-white shadow-2xl">
        <div className="border-b border-slate-200 px-6 py-5">
          <p className="erp-eyebrow">Cash management</p>
          <h2 id="refund-title" className="mt-1 text-xl font-bold text-slate-950">Refund {formatMoney(available, currency)} on account</h2>
          <p className="mt-1 text-sm text-slate-500">{String(payment.partnerName ?? '')} · {formatDate(payment.date)} · {String(payment.reference ?? payment.method ?? '')}</p>
        </div>
        <div className="grid gap-5 p-6 sm:grid-cols-2">
          {message ? <div className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</div> : null}
          <label><span className="erp-label">Refund amount *</span><input className="erp-input" required type="number" min="0.01" step="0.01" max={available} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
          <label><span className="erp-label">Method *</span><select className="erp-input" required value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>{methods.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}</select></label>
          <div className="sm:col-span-2">
            <label htmlFor="refund-account" className="erp-label">Cash / bank account{accountClosed ? ' *' : ''}</label>
            <LookupSelect
              id="refund-account"
              procedure="finance.accounts.list"
              label="Cash account"
              labelKey="code"
              secondaryKey="name"
              filters={CASH_ACCOUNTS}
              required={accountClosed}
              emptyLabel={accountClosed ? 'Choose an active account' : account ? `Account of the payment (${account})` : 'Use default account'}
              value={form.accountId}
              onChange={(value) => setForm({ ...form, accountId: value })}
            />
            <p className="mt-1.5 text-xs text-slate-500">
              {accountClosed ? `The account of the payment (${account}) is inactive. Choose another one for the refund.`
                : payment.type === 'VENDOR_PAYMENT' ? 'The vendor pays the money into this account.'
                  : 'The money is paid out of this account.'}
            </p>
          </div>
        </div>
        <div className="flex justify-end gap-2 rounded-b-3xl border-t border-slate-200 bg-slate-50 px-6 py-4">
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton type="submit" disabled={refundPayment.isPending}>{refundPayment.isPending ? 'Saving…' : 'Record refund'}</PrimaryButton>
        </div>
      </form>
    </div>
  );
}

export function PaymentsPage() {
  const { user } = useAuth();
  const { currency } = useOrganizationPreferences();
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [refunding, setRefunding] = useState<Record<string, any> | null>(null);
  const [message, setMessage] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [allocations, setAllocations] = useState<Allocations>({});
  const listProcedure = resolvePath(trpc, 'finance.payments.list') as any;
  const customerProcedure = resolvePath(trpc, 'finance.payments.createCustomer') as any;
  const vendorProcedure = resolvePath(trpc, 'finance.payments.createVendor') as any;
  const applyProcedure = resolvePath(trpc, 'finance.payments.applyToDocuments') as any;
  const reverseProcedure = resolvePath(trpc, 'finance.payments.reverse') as any;
  const payments = listProcedure.useQuery({ page, pageSize: PAGE_SIZE, type: type || undefined }, { retry: false });
  const customerPayment = customerProcedure.useMutation({ retry: false });
  const vendorPayment = vendorProcedure.useMutation({ retry: false });
  const applyPayment = applyProcedure.useMutation({ retry: false });
  const reversePayment = reverseProcedure.useMutation({ retry: false });
  const rows = normalizeRows(payments.data).map((row) => ({ ...row, currency }));
  const pages = totalPages(payments.data, 1);
  const pending = customerPayment.isPending || vendorPayment.isPending || applyPayment.isPending;
  const canCreate = hasPermission(user?.permissions ?? [], 'finance.payments.create');
  const canApply = hasPermission(user?.permissions ?? [], 'finance.payments.apply');
  const canReverse = hasPermission(user?.permissions ?? [], 'finance.payments.reverse');

  const openNew = (kind: PaymentKind) => {
    setMessage('');
    setForm(emptyForm());
    setAllocations({});
    setDialog({ mode: 'new', kind });
  };

  const openApply = (payment: Record<string, any>) => {
    setMessage('');
    setAllocations({});
    setDialog({ mode: 'apply', kind: payment.type === 'VENDOR_PAYMENT' ? 'vendor' : 'customer', payment });
  };

  const availableCents = dialog?.mode === 'apply'
    ? toCents(dialog.payment.unappliedAmount)
    : toCents(form.amount);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dialog) return;
    setMessage('');
    const totals = allocationTotals(availableCents, allocations);
    if (totals.overApplied) {
      setMessage('The amounts applied exceed the amount available.');
      return;
    }
    const key = dialog.kind === 'customer' ? 'invoiceId' : 'billId';
    const applications = applicationsFrom(allocations, key);
    try {
      if (dialog.mode === 'apply') {
        if (applications.length === 0) {
          setMessage('Enter an amount for at least one document.');
          return;
        }
        await applyPayment.mutateAsync({ id: String(dialog.payment.id), applications });
      } else {
        const base = {
          accountId: form.accountId || undefined,
          amount: Number(form.amount),
          method: form.method,
          reference: form.reference || undefined,
          date: calendarDate(form.date),
        };
        if (dialog.kind === 'customer') {
          await customerPayment.mutateAsync({ ...base, customerId: form.partnerId, applications });
        } else {
          await vendorPayment.mutateAsync({ ...base, vendorId: form.partnerId, applications });
        }
      }
      setDialog(null);
      await payments.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The payment could not be recorded.');
    }
  };

  const reverse = async (row: Record<string, any>) => {
    const reason = window.prompt('Reason for reversing this payment?');
    if (!reason?.trim()) return;
    try {
      await reversePayment.mutateAsync({ id: String(row.id), reason: reason.trim() });
      await payments.refetch();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'The payment could not be reversed.');
    }
  };

  const partnerLabel = dialog?.kind === 'vendor' ? 'Vendor' : 'Customer';

  return (
    <>
      <PageHeader
        eyebrow="Finance"
        title="Payments"
        description="Record customer receipts and vendor payments, split them across documents, and hold any remainder on account."
        actions={canCreate ? (
          <>
            <SecondaryButton onClick={() => openNew('vendor')}>Pay vendor</SecondaryButton>
            <PrimaryButton onClick={() => openNew('customer')}>Receive customer payment</PrimaryButton>
          </>
        ) : undefined}
      />

      <section className="erp-card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <select className="erp-input max-w-56" value={type} onChange={(event) => { setType(event.target.value); setPage(1); }} aria-label="Filter payment type">
            <option value="">All payment types</option>
            <option value="CUSTOMER_PAYMENT">Customer receipts</option>
            <option value="VENDOR_PAYMENT">Vendor payments</option>
          </select>
          <span className="flex items-center gap-3 text-sm text-slate-500">
            {totalRows(payments.data, rows.length).toLocaleString()} payments
            <button type="button" onClick={() => payments.refetch()} className="font-semibold text-indigo-700 hover:underline">Refresh</button>
          </span>
        </div>
        {payments.isLoading ? <LoadingTable columns={7} />
          : payments.error ? <ErrorState message={payments.error.message} onRetry={() => payments.refetch()} />
            : rows.length === 0 ? <EmptyState title="No payments recorded" description="Receive a customer payment or pay a vendor to begin the cash register." action={canCreate ? <PrimaryButton onClick={() => openNew('customer')}>Receive payment</PrimaryButton> : undefined} />
              : <DataTable columns={[
                { key: 'date', label: 'Date', format: 'date' },
                { key: 'type', label: 'Type', format: 'status' },
                { key: 'partnerName', label: 'Customer / vendor', secondaryKey: 'reference' },
                { key: 'method', label: 'Method', format: 'code' },
                { key: 'amount', label: 'Amount', format: 'money', align: 'right' },
                { key: 'unappliedAmount', label: 'On account', format: 'money', align: 'right' },
                { key: 'reversedAt', label: 'Reversed', format: 'instantDate' },
              ]} rows={rows} rowActions={(row) => (
                <>
                  {canApply && !row.reversedAt && toCents(row.unappliedAmount) > 0 ? (
                    <button type="button" className="erp-table-action text-emerald-700" onClick={() => openApply(row)}>Apply</button>
                  ) : null}
                  {canCreate && !row.reversedAt && toCents(row.unappliedAmount) > 0 ? (
                    <button type="button" className="erp-table-action text-amber-700" onClick={() => setRefunding(row)}>Refund</button>
                  ) : null}
                  {/* A payment with refunds cannot be reversed. */}
                  {canReverse && !row.reversedAt && toCents(row.refundedAmount) === 0 ? (
                    <button type="button" className="erp-table-action text-rose-700" disabled={reversePayment.isPending} onClick={() => reverse(row)}>Reverse</button>
                  ) : null}
                </>
              )} />}
        {pages > 1 ? (
          <div className="flex items-center justify-between border-t border-slate-200 px-5 py-4">
            <p className="text-sm text-slate-500">Page {page} of {pages}</p>
            <div className="flex gap-2">
              <SecondaryButton disabled={page <= 1 || payments.isFetching} onClick={() => setPage(Math.max(1, page - 1))}>Previous</SecondaryButton>
              <SecondaryButton disabled={page >= pages || payments.isFetching} onClick={() => setPage(Math.min(pages, page + 1))}>Next</SecondaryButton>
            </div>
          </div>
        ) : null}
      </section>

      {refunding ? (
        <RefundDialog
          payment={refunding}
          currency={currency}
          onClose={() => setRefunding(null)}
          onRefunded={async () => { setRefunding(null); await payments.refetch(); }}
        />
      ) : null}

      {dialog ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="payment-title">
          <button type="button" className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" onClick={() => setDialog(null)} aria-label="Close payment form" />
          <form onSubmit={submit} className="relative max-h-[calc(100vh-2rem)] w-full max-w-3xl overflow-y-auto rounded-3xl bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-6 py-5">
              <p className="erp-eyebrow">Cash management</p>
              <h2 id="payment-title" className="mt-1 text-xl font-bold text-slate-950">
                {dialog.mode === 'apply'
                  ? `Apply ${formatMoney(dialog.payment.unappliedAmount, currency)} on account`
                  : dialog.kind === 'customer' ? 'Receive customer payment' : 'Pay vendor'}
              </h2>
              {dialog.mode === 'apply' ? <p className="mt-1 text-sm text-slate-500">{String(dialog.payment.partnerName ?? '')} · {formatDate(dialog.payment.date)} · {String(dialog.payment.reference ?? dialog.payment.method ?? '')}</p> : null}
            </div>
            <div className="grid gap-5 p-6 sm:grid-cols-2">
              {message ? <div className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</div> : null}
              {dialog.mode === 'new' ? (
                <>
                  <div className="sm:col-span-2"><label htmlFor="payment-partner" className="erp-label">{partnerLabel} *</label><LookupSelect key={dialog.kind} id="payment-partner" procedure={dialog.kind === 'customer' ? 'sales.customers.list' : 'purchasing.vendors.list'} label={partnerLabel} secondaryKey={dialog.kind === 'customer' ? 'email' : 'code'} filters={{ isActive: true }} required value={form.partnerId} onChange={(value) => { setForm({ ...form, partnerId: value }); setAllocations({}); }} /></div>
                  <label><span className="erp-label">Payment amount *</span><input className="erp-input" required type="number" min="0.01" step="0.01" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
                  <label><span className="erp-label">Payment date *</span><input className="erp-input" required type="date" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label>
                  <label><span className="erp-label">Method *</span><select className="erp-input" required value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>{PAYMENT_METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}</select></label>
                  <div><label htmlFor="payment-account" className="erp-label">Cash / bank account</label><LookupSelect id="payment-account" procedure="finance.accounts.list" label="Cash account" labelKey="code" secondaryKey="name" filters={CASH_ACCOUNTS} emptyLabel="Use default account" value={form.accountId} onChange={(value) => setForm({ ...form, accountId: value })} /></div>
                  <label className="sm:col-span-2"><span className="erp-label">Reference</span><input className="erp-input" value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} placeholder="Bank reference" /></label>
                </>
              ) : null}
              <fieldset className="sm:col-span-2">
                <legend className="mb-2 text-sm font-semibold text-slate-900">Apply to {dialog.kind === 'customer' ? 'invoices' : 'bills'}</legend>
                <OpenDocumentAllocation
                  key={dialog.mode === 'apply' ? String(dialog.payment.id) : form.partnerId}
                  kind={dialog.kind}
                  partnerId={dialog.mode === 'apply' ? String(dialog.payment.entityId) : form.partnerId}
                  availableCents={availableCents}
                  allocations={allocations}
                  onChange={setAllocations}
                  currency={currency}
                />
              </fieldset>
            </div>
            <div className="flex justify-end gap-2 rounded-b-3xl border-t border-slate-200 bg-slate-50 px-6 py-4">
              <SecondaryButton onClick={() => setDialog(null)}>Cancel</SecondaryButton>
              <PrimaryButton type="submit" disabled={pending}>{pending ? 'Saving…' : dialog.mode === 'apply' ? 'Apply payment' : 'Record payment'}</PrimaryButton>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
