'use client';

import { useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { DataTable, EmptyState, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton } from './page-primitives';
import type { ColumnConfig } from './types';
import { formatMoney, humanize, normalizeRows, resolvePath } from './utils';

interface ReportDefinition {
  key: 'trialBalance' | 'generalLedger' | 'balanceSheet' | 'incomeStatement' | 'cashFlow' | 'salesSummary' | 'inventoryValuation' | 'taxSummary' | 'arAging' | 'apAging';
  label: string;
  description: string;
  needsAccount?: boolean;
  asOf?: boolean;
}

const reports: ReportDefinition[] = [
  { key: 'trialBalance', label: 'Trial balance', description: 'Debit and credit balances for every account.' },
  { key: 'generalLedger', label: 'General ledger', description: 'Detailed activity for a selected account.', needsAccount: true },
  { key: 'balanceSheet', label: 'Balance sheet', description: 'Assets, liabilities, and equity at a point in time.', asOf: true },
  { key: 'incomeStatement', label: 'Profit & loss', description: 'Revenue and expenses across the selected period.' },
  { key: 'cashFlow', label: 'Cash flow', description: 'Cash movement grouped by operating category.' },
  { key: 'salesSummary', label: 'Sales summary', description: 'Sales volume, customer activity, and document totals.' },
  { key: 'inventoryValuation', label: 'Inventory valuation', description: 'On-hand inventory value by product and warehouse.' },
  { key: 'taxSummary', label: 'Tax summary', description: 'Tax collected and incurred during the period.' },
  { key: 'arAging', label: 'AR aging', description: 'Customer balances grouped into aging buckets.', asOf: true },
  { key: 'apAging', label: 'AP aging', description: 'Vendor balances grouped into aging buckets.', asOf: true },
];

// Report fields that carry money (served as exact decimal strings).
const MONEY_KEY = /amount|balance|debit|credit|revenue|expense|total|value|tax|paid|earnings|income|inflow|outflow|cash|cost|current|days|over90|difference/i;

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function csvValue(value: unknown) {
  const raw = value === null || value === undefined ? '' : String(value);
  return `"${raw.replaceAll('"', '""')}"`;
}

type ReportRow = Record<string, unknown>;

function reportRows(key: ReportDefinition['key'], data: unknown): ReportRow[] {
  if (!data || typeof data !== 'object') return [];
  const value = data as Record<string, any>;
  const accountRows = (section: string, rows: unknown): ReportRow[] =>
    normalizeRows(rows).map((row) => ({
      section,
      code: row.code,
      account: row.name,
      type: row.type,
      debit: row.debit,
      credit: row.credit,
      balance: row.balance,
    }));

  switch (key) {
    case 'trialBalance':
      return accountRows('Trial balance', value.rows);
    case 'generalLedger':
      return normalizeRows(value.rows).map((row) => ({
        date: row.journal?.date,
        journal: row.journal?.journalNumber,
        description: row.description ?? row.journal?.description,
        debit: row.debit,
        credit: row.credit,
        runningBalance: row.runningBalance,
      }));
    case 'balanceSheet':
      return [
        ...accountRows('Assets', value.assets),
        ...accountRows('Liabilities', value.liabilities),
        ...accountRows('Equity', value.equity),
        { section: 'Equity', code: '', account: 'Retained earnings', balance: value.retainedEarnings },
      ];
    case 'incomeStatement':
      return [
        ...accountRows('Revenue', value.revenue),
        ...accountRows('Expenses', value.expenses),
      ];
    case 'cashFlow':
      return normalizeRows(value.accounts).flatMap((ledger) =>
        normalizeRows(ledger.rows).map((row) => ({
          accountCode: ledger.account?.code,
          account: ledger.account?.name,
          date: row.journal?.date,
          journal: row.journal?.journalNumber,
          description: row.description ?? row.journal?.description,
          inflow: row.debit,
          outflow: row.credit,
          runningBalance: row.runningBalance,
        })),
      );
    case 'salesSummary':
      return normalizeRows(value.invoices).map((row) => ({
        invoice: row.invoiceNumber,
        customer: row.customer?.name,
        issueDate: row.issueDate,
        status: row.status,
        subtotal: row.subtotal,
        tax: row.taxAmount,
        total: row.total,
        paid: row.paidAmount,
      }));
    case 'inventoryValuation':
      return normalizeRows(value.rows).map((row) => ({
        sku: row.product?.sku,
        product: row.product?.name,
        warehouse: row.warehouse?.name,
        quantity: row.quantity,
        unitCost: row.product?.cost,
        value: row.value,
      }));
    case 'arAging':
      return normalizeRows(value.customers).map((row) => ({
        customer: row.customer?.name,
        current: row.buckets?.current,
        days1To30: row.buckets?.days1To30,
        days31To60: row.buckets?.days31To60,
        days61To90: row.buckets?.days61To90,
        over90: row.buckets?.over90,
        total: row.buckets?.total,
      }));
    case 'apAging':
      return normalizeRows(value.vendors).map((row) => ({
        vendor: row.vendor?.name,
        current: row.buckets?.current,
        days1To30: row.buckets?.days1To30,
        days31To60: row.buckets?.days31To60,
        days61To90: row.buckets?.days61To90,
        over90: row.buckets?.over90,
        total: row.buckets?.total,
      }));
    case 'taxSummary':
      return [];
  }
}

function reportSummary(data: unknown): Array<[string, unknown]> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const value = data as Record<string, unknown>;
  const primitives = Object.entries(value)
    .filter(([, item]) => ['string', 'number', 'bigint'].includes(typeof item));
  const buckets = value.buckets && typeof value.buckets === 'object' && !Array.isArray(value.buckets)
    ? Object.entries(value.buckets as Record<string, unknown>)
    : [];
  return [...primitives, ...buckets].slice(0, 10);
}

export function ReportsPage() {
  const { currency } = useOrganizationPreferences();
  const start = useMemo(() => {
    const date = new Date();
    date.setMonth(date.getMonth() - 1);
    return isoDate(date);
  }, []);
  const [selected, setSelected] = useState<ReportDefinition['key']>('trialBalance');
  const [fromDate, setFromDate] = useState(start);
  const [toDate, setToDate] = useState(isoDate(new Date()));
  const [accountId, setAccountId] = useState('');
  const selectedReport = reports.find((report) => report.key === selected)!;
  const procedure = resolvePath(trpc, `finance.reports.${selected}`) as any;
  const accounts = trpc.finance.accounts.list.useQuery({ isActive: true }, { retry: false });
  const input = selected === 'inventoryValuation' ? undefined : selectedReport.asOf
    ? { asOf: toDate ? new Date(`${toDate}T23:59:59`) : undefined }
    : selectedReport.needsAccount
      ? { accountId, fromDate: fromDate ? new Date(`${fromDate}T00:00:00`) : undefined, toDate: toDate ? new Date(`${toDate}T23:59:59`) : undefined }
      : { fromDate: fromDate ? new Date(`${fromDate}T00:00:00`) : undefined, toDate: toDate ? new Date(`${toDate}T23:59:59`) : undefined };
  const report = procedure.useQuery(input, { enabled: !selectedReport.needsAccount || Boolean(accountId), retry: false });
  const accountRows = normalizeRows(accounts.data);
  const rows: ReportRow[] = reportRows(selected, report.data).map((row) => ({ ...row, currency }));
  const firstRow = rows[0] ?? {};
  const columns: ColumnConfig[] = Object.keys(firstRow)
    .filter((key) => typeof firstRow[key] !== 'object' && !['id', 'orgId', 'currency'].includes(key))
    .slice(0, 8)
    .map((key) => ({
      key,
      label: humanize(key),
      format: MONEY_KEY.test(key) ? 'money' : /date|period/i.test(key) ? 'date' : 'text',
      align: MONEY_KEY.test(key) || /quantity/i.test(key) ? 'right' : 'left',
    }));
  const summaryEntries = reportSummary(report.data);

  const exportCsv = () => {
    if (!rows.length || !columns.length) return;
    const csv = [
      columns.map((column) => csvValue(column.label)).join(','),
      ...rows.map((row) => columns.map((column) => csvValue(row[column.key])).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selected}-${isoDate(new Date())}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <PageHeader
        eyebrow="Finance"
        title="Reports"
        description="Turn live operational data into financial statements and decision-ready summaries."
        actions={(
          <>
            <SecondaryButton onClick={() => window.print()}>Print</SecondaryButton>
            <PrimaryButton onClick={exportCsv} disabled={!rows.length}>Export CSV</PrimaryButton>
          </>
        )}
      />

      <div className="grid gap-5 xl:grid-cols-[18rem_1fr]">
        <aside className="erp-card h-fit p-2" aria-label="Report selection">
          {reports.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setSelected(item.key)}
              className={`w-full rounded-xl px-3 py-3 text-left transition ${selected === item.key ? 'bg-indigo-50 text-indigo-950' : 'text-slate-700 hover:bg-slate-50'}`}
              aria-current={selected === item.key ? 'page' : undefined}
            >
              <span className="block text-sm font-semibold">{item.label}</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">{item.description}</span>
            </button>
          ))}
        </aside>

        <section className="erp-card min-w-0 overflow-hidden">
          <div className="border-b border-slate-200 p-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="erp-eyebrow">Financial report</p>
                <h2 className="mt-1 text-xl font-bold text-slate-950">{selectedReport.label}</h2>
                <p className="mt-1 text-sm text-slate-500">{selectedReport.description}</p>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                {selectedReport.needsAccount ? (
                  <label className="min-w-56"><span className="erp-label">Account</span><select className="erp-input" value={accountId} onChange={(event) => setAccountId(event.target.value)}><option value="">Select account</option>{accountRows.map((account) => <option key={String(account.id)} value={String(account.id)}>{String(account.code)} · {String(account.name)}</option>)}</select></label>
                ) : null}
                {!selectedReport.asOf ? (
                  <label><span className="erp-label">From</span><input type="date" className="erp-input" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
                ) : null}
                <label><span className="erp-label">{selectedReport.asOf ? 'As of' : 'To'}</span><input type="date" className="erp-input" value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
              </div>
            </div>
          </div>

          {selectedReport.needsAccount && !accountId ? (
            <EmptyState title="Select an account" description="Choose an account to generate its general ledger activity." />
          ) : report.isLoading ? <LoadingTable columns={5} />
            : report.error ? <ErrorState message={report.error.message} onRetry={() => report.refetch()} />
              : rows.length || summaryEntries.length ? (
                <div>
                  {summaryEntries.length ? <div className="grid gap-3 border-b border-slate-200 p-5 sm:grid-cols-2 lg:grid-cols-3">
                    {summaryEntries.map(([key, value]) => (
                      <article key={key} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{humanize(key)}</p>
                        <p className="mt-2 text-xl font-bold text-slate-950">{MONEY_KEY.test(key) ? formatMoney(value, currency) : String(value)}</p>
                      </article>
                    ))}
                  </div> : null}
                  {rows.length ? <DataTable columns={columns} rows={rows} /> : null}
                </div>
                ) : <EmptyState title="No report data" description="No transactions matched the selected period and filters." />}
        </section>
      </div>
    </>
  );
}
