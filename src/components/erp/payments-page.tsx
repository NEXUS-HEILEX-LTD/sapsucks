'use client';

import { FormEvent, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { DataTable, EmptyState, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton } from './page-primitives';
import { normalizeRows, resolvePath } from './utils';

type PaymentKind = 'customer' | 'vendor';

export function PaymentsPage() {
  const { user } = useAuth();
  const { currency } = useOrganizationPreferences();
  const [type, setType] = useState('');
  const [dialog, setDialog] = useState<PaymentKind | null>(null);
  const [message, setMessage] = useState('');
  const [form, setForm] = useState({ partnerId: '', accountId: '', documentId: '', amount: '', method: 'BANK_TRANSFER', reference: '', date: new Date().toISOString().slice(0, 10) });
  const listProcedure = resolvePath(trpc, 'finance.payments.list') as any;
  const customerProcedure = resolvePath(trpc, 'finance.payments.createCustomer') as any;
  const vendorProcedure = resolvePath(trpc, 'finance.payments.createVendor') as any;
  const reverseProcedure = resolvePath(trpc, 'finance.payments.reverse') as any;
  const payments = listProcedure.useQuery({ page: 1, pageSize: 50, type: type || undefined }, { retry: false });
  const customerPayment = customerProcedure.useMutation({ retry: false });
  const vendorPayment = vendorProcedure.useMutation({ retry: false });
  const reversePayment = reverseProcedure.useMutation({ retry: false });
  const customers = trpc.sales.customers.list.useQuery({ page: 1, pageSize: 100, isActive: true }, { enabled: dialog === 'customer', retry: false });
  const vendors = trpc.purchasing.vendors.list.useQuery({ page: 1, pageSize: 100, isActive: true }, { enabled: dialog === 'vendor', retry: false });
  const invoices = trpc.sales.invoices.list.useQuery({ page: 1, pageSize: 100 }, { enabled: dialog === 'customer', retry: false });
  const billsProcedure = resolvePath(trpc, 'purchasing.bills.list') as any;
  const bills = billsProcedure.useQuery({ page: 1, pageSize: 100 }, { enabled: dialog === 'vendor', retry: false });
  const accounts = trpc.finance.accounts.list.useQuery({ isActive: true, type: 'ASSET' }, { enabled: Boolean(dialog), retry: false });
  const rows = normalizeRows(payments.data).map((row) => ({ ...row, currency }));
  const partnerRows = normalizeRows(dialog === 'customer' ? customers.data : vendors.data);
  const documentRows = normalizeRows(dialog === 'customer' ? invoices.data : bills.data)
    .filter((row) => dialog === 'customer'
      ? ['SENT', 'PARTIAL', 'OVERDUE'].includes(String(row.status))
      : ['RECEIVED', 'PARTIAL', 'OVERDUE'].includes(String(row.status)));
  const accountRows = normalizeRows(accounts.data)
    .filter((row) => /^10/.test(String(row.code ?? '')));
  const pending = customerPayment.isPending || vendorPayment.isPending;
  const canCreate = hasPermission(user?.permissions ?? [], 'finance.payments.create');
  const canReverse = hasPermission(user?.permissions ?? [], 'finance.payments.reverse');

  const open = (kind: PaymentKind) => {
    setMessage('');
    setForm({ partnerId: '', accountId: '', documentId: '', amount: '', method: 'BANK_TRANSFER', reference: '', date: new Date().toISOString().slice(0, 10) });
    setDialog(kind);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dialog) return;
    setMessage('');
    const amount = Number(form.amount);
    const base = {
      accountId: form.accountId || undefined,
      amount,
      method: form.method,
      reference: form.reference || undefined,
      date: new Date(`${form.date}T12:00:00`),
    };
    try {
      if (dialog === 'customer') {
        await customerPayment.mutateAsync({ ...base, customerId: form.partnerId, applications: [{ invoiceId: form.documentId, amount }] });
      } else {
        await vendorPayment.mutateAsync({ ...base, vendorId: form.partnerId, applications: [{ billId: form.documentId, amount }] });
      }
      setDialog(null);
      await payments.refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The payment could not be recorded.');
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Finance"
        title="Payments"
        description="Record customer receipts and vendor payments, then trace each amount to its source document."
        actions={canCreate ? (
          <>
            <SecondaryButton onClick={() => open('vendor')}>Pay vendor</SecondaryButton>
            <PrimaryButton onClick={() => open('customer')}>Receive customer payment</PrimaryButton>
          </>
        ) : undefined}
      />

      <section className="erp-card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <select className="erp-input max-w-56" value={type} onChange={(event) => setType(event.target.value)} aria-label="Filter payment type">
            <option value="">All payment types</option>
            <option value="CUSTOMER_PAYMENT">Customer receipts</option>
            <option value="VENDOR_PAYMENT">Vendor payments</option>
          </select>
          <button type="button" onClick={() => payments.refetch()} className="text-sm font-semibold text-indigo-700 hover:underline">Refresh</button>
        </div>
        {payments.isLoading ? <LoadingTable columns={5} />
          : payments.error ? <ErrorState message={payments.error.message} onRetry={() => payments.refetch()} />
            : rows.length === 0 ? <EmptyState title="No payments recorded" description="Receive a customer payment or pay a vendor to begin the cash register." action={canCreate ? <PrimaryButton onClick={() => open('customer')}>Receive payment</PrimaryButton> : undefined} />
              : <DataTable columns={[
                { key: 'date', label: 'Date', format: 'date' },
                { key: 'type', label: 'Type', format: 'status' },
                { key: 'method', label: 'Method' },
                { key: 'reference', label: 'Reference' },
                { key: 'amount', label: 'Amount', format: 'money', align: 'right' },
                { key: 'reversedAt', label: 'Status', format: 'date' },
              ]} rows={rows} rowActions={canReverse ? (row) => !row.reversedAt ? (
                <button
                  type="button"
                  className="erp-table-action text-rose-700"
                  disabled={reversePayment.isPending}
                  onClick={async () => {
                    const reason = window.prompt('Reason for reversing this payment?');
                    if (!reason?.trim()) return;
                    await reversePayment.mutateAsync({ id: String(row.id), reason: reason.trim() });
                    await payments.refetch();
                  }}
                >Reverse</button>
              ) : null : undefined} />}
      </section>

      {dialog ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="payment-title">
          <button type="button" className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" onClick={() => setDialog(null)} aria-label="Close payment form" />
          <form onSubmit={submit} className="relative max-h-[calc(100vh-2rem)] w-full max-w-2xl overflow-y-auto rounded-3xl bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-6 py-5">
              <p className="erp-eyebrow">Cash management</p>
              <h2 id="payment-title" className="mt-1 text-xl font-bold text-slate-950">{dialog === 'customer' ? 'Receive customer payment' : 'Pay vendor'}</h2>
            </div>
            <div className="grid gap-5 p-6 sm:grid-cols-2">
              {message ? <div className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</div> : null}
              <label className="sm:col-span-2"><span className="erp-label">{dialog === 'customer' ? 'Customer' : 'Vendor'} *</span><select className="erp-input" required value={form.partnerId} onChange={(event) => setForm({ ...form, partnerId: event.target.value })}><option value="">Select {dialog}</option>{partnerRows.map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.name)}{row.code ? ` · ${String(row.code)}` : ''}</option>)}</select></label>
              <label className="sm:col-span-2"><span className="erp-label">Apply to {dialog === 'customer' ? 'invoice' : 'bill'} *</span><select className="erp-input" required value={form.documentId} onChange={(event) => setForm({ ...form, documentId: event.target.value })}><option value="">Select document</option>{documentRows.filter((row) => !form.partnerId || String(dialog === 'customer' ? row.customerId : row.vendorId) === form.partnerId).map((row) => <option key={String(row.id)} value={String(row.id)}>{String(dialog === 'customer' ? row.invoiceNumber : row.billNumber)} · {String(row.currency ?? 'USD')} {String(row.total ?? row.balance ?? '')}</option>)}</select></label>
              <label><span className="erp-label">Payment amount *</span><input className="erp-input" required type="number" min="0.01" step="0.01" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
              <label><span className="erp-label">Payment date *</span><input className="erp-input" required type="date" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label>
              <label><span className="erp-label">Method *</span><select className="erp-input" required value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}><option value="BANK_TRANSFER">Bank transfer</option><option value="CARD">Card</option><option value="CHECK">Check</option><option value="CASH">Cash</option><option value="OTHER">Other</option></select></label>
              <label><span className="erp-label">Cash / bank account</span><select className="erp-input" value={form.accountId} onChange={(event) => setForm({ ...form, accountId: event.target.value })}><option value="">Use default account</option>{accountRows.map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.code)} · {String(row.name)}</option>)}</select></label>
              <label><span className="erp-label">Reference</span><input className="erp-input" value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} placeholder="Bank reference" /></label>
            </div>
            <div className="flex justify-end gap-2 rounded-b-3xl border-t border-slate-200 bg-slate-50 px-6 py-4">
              <SecondaryButton onClick={() => setDialog(null)}>Cancel</SecondaryButton>
              <PrimaryButton type="submit" disabled={pending}>{pending ? 'Recording…' : 'Record payment'}</PrimaryButton>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
