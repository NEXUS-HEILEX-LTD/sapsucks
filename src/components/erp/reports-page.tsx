'use client';

import { useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { DataTable, EmptyState, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton } from './page-primitives';
import { describeCode } from './labels';
import { LookupSelect } from './lookup-select';
import type { ColumnConfig } from './types';
import { calendarDate, endOfCalendarDate, fiscalYearStartIso, formatDate, formatMoney, humanize, normalizeRows, resolvePath, todayIso } from './utils';

interface ReportDefinition {
  key: 'trialBalance' | 'generalLedger' | 'balanceSheet' | 'incomeStatement' | 'cashFlow' | 'salesSummary' | 'inventoryValuation' | 'taxSummary' | 'arAging' | 'apAging' | 'reconciliation';
  label: string;
  description: string;
  needsAccount?: boolean;
  asOf?: boolean;
  /** Current-position report without a date input. */
  current?: boolean;
}

const reports: ReportDefinition[] = [
  { key: 'trialBalance', label: 'Trial balance', description: 'Debit and credit balances for every account.' },
  { key: 'generalLedger', label: 'General ledger', description: 'Detailed activity for a selected account.', needsAccount: true },
  { key: 'balanceSheet', label: 'Balance sheet', description: 'Assets, liabilities, and equity at a point in time.', asOf: true },
  { key: 'incomeStatement', label: 'Profit & loss', description: 'Revenue and expenses across the selected period.' },
  { key: 'cashFlow', label: 'Cash flow', description: 'Cash movement grouped by operating, investing and financing activities.' },
  { key: 'salesSummary', label: 'Sales summary', description: 'Sales volume, customer activity, and document totals.' },
  { key: 'inventoryValuation', label: 'Inventory valuation', description: 'On-hand inventory value by product and warehouse. Rows are exact; only the total is rounded.', current: true },
  { key: 'taxSummary', label: 'Tax summary', description: 'Tax collected and incurred during the period, by rate.' },
  { key: 'arAging', label: 'AR aging', description: 'Customer balances grouped into aging buckets.', asOf: true },
  { key: 'apAging', label: 'AP aging', description: 'Vendor balances grouped into aging buckets.', asOf: true },
  { key: 'reconciliation', label: 'Ledger reconciliation', description: 'Receivables, inventory and payables control accounts against their sub-ledgers, now.', current: true },
];

// Report fields that carry money (served as exact decimal strings).
const MONEY_KEY = /amount|balance|debit|credit|revenue|expense|total|value|tax|paid|earnings|income|inflow|outflow|cash|cost|current|days|over90|difference|receivable|payable|unapplied/i;

// Spreadsheets run a cell that starts with one of these as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

function csvValue(value: unknown) {
  const raw = value === null || value === undefined ? '' : value instanceof Date ? formatDate(value) : String(value);
  // Such text is exported with a leading quote, so it stays text; numbers like -100.00 stay numbers.
  const text = FORMULA_START.test(raw) && !PLAIN_NUMBER.test(raw) ? `'${raw}` : raw;
  return `"${text.replaceAll('"', '""')}"`;
}

type ReportRow = Record<string, unknown>;

export function reportRows(key: ReportDefinition['key'], data: unknown): ReportRow[] {
  if (!data || typeof data !== 'object') return [];
  const value = data as Record<string, any>;
  const accountRows = (section: string | null, rows: unknown): ReportRow[] =>
    normalizeRows(rows).map((row) => ({
      ...(section ? { section } : {}),
      code: row.code,
      account: row.name,
      type: row.type,
      debit: row.debit,
      credit: row.credit,
      balance: row.balance,
    }));

  switch (key) {
    case 'trialBalance':
      return accountRows(null, value.rows);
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
        { section: 'Equity', code: '', account: 'Retained earnings (prior fiscal years)', balance: value.retainedEarnings },
        { section: 'Equity', code: '', account: 'Current fiscal year earnings', balance: value.currentYearEarnings },
      ];
    case 'incomeStatement':
      return [
        ...accountRows('Revenue', value.revenue),
        ...accountRows('Expenses', value.expenses),
      ];
    case 'cashFlow':
      return normalizeRows(value.sections).flatMap((section) =>
        normalizeRows(section.lines).map((line) => ({
          activity: section.label,
          code: line.code,
          account: line.name,
          amount: line.amount,
        })),
      );
    case 'reconciliation':
      return normalizeRows(value.rows).map((row) => ({
        code: row.code,
        account: row.name,
        subledger: row.subledger,
        ledgerBalance: row.ledgerBalance,
        subledgerBalance: row.subledgerBalance,
        difference: row.difference,
        result: row.status === 'BALANCED' ? 'Balanced' : 'Out of balance',
      }));
    case 'salesSummary': {
      // Credit notes take off what they credit, on their own date.
      const credited = (amount: unknown) => (Number(amount) === 0 ? amount : `-${String(amount)}`);
      return [
        ...normalizeRows(value.invoices).map((row) => ({
          document: row.invoiceNumber,
          customer: row.customer?.name,
          date: row.issueDate,
          status: describeCode(row.status),
          subtotal: row.subtotal,
          tax: row.taxAmount,
          total: row.total,
          paid: row.paidAmount,
        })),
        ...normalizeRows(value.creditNotes ?? []).map((row) => ({
          document: row.creditNoteNumber,
          customer: row.customer?.name,
          date: row.date,
          status: describeCode(row.status),
          subtotal: credited(row.subtotal),
          tax: credited(row.taxAmount),
          total: credited(row.total),
          paid: 0,
        })),
      ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    }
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
      return normalizeRows(value.rates).map((row) => ({
        direction: row.direction === 'OUTPUT' ? 'Sales (output tax)' : 'Purchases (input tax)',
        rate: row.taxRate === null || row.taxRate === undefined ? 'Other (manual journals)' : `${Number(row.taxRate)}%`,
        taxableAmount: row.taxableAmount,
        taxAmount: row.taxAmount,
        postings: row.postings,
      }));
  }
}

function reportSummary(data: unknown): Array<[string, unknown]> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const value = data as Record<string, unknown>;
  const primitives = Object.entries(value)
    .filter(([, item]) => ['string', 'number', 'bigint'].includes(typeof item) || item instanceof Date);
  const buckets = value.buckets && typeof value.buckets === 'object' && !Array.isArray(value.buckets)
    ? Object.entries(value.buckets as Record<string, unknown>)
    : [];
  return [...primitives, ...buckets].slice(0, 10);
}

function summaryText(report: ReportDefinition['key'], key: string, value: unknown, currency: string): string {
  // The reconciliation is as of the moment it ran; the dates of other reports are calendar days.
  if (value instanceof Date) return formatDate(value, report === 'reconciliation');
  return MONEY_KEY.test(key) && !key.endsWith('Count') ? formatMoney(value, currency) : String(value);
}

export function ReportsPage() {
  const { currency, fiscalYearStartMonth } = useOrganizationPreferences();
  // Period reports start at the beginning of the current fiscal year.
  const start = useMemo(() => fiscalYearStartIso(todayIso(), fiscalYearStartMonth), [fiscalYearStartMonth]);
  const [selected, setSelected] = useState<ReportDefinition['key']>('trialBalance');
  const [fromDate, setFromDate] = useState(start);
  const [toDate, setToDate] = useState(todayIso);
  const [accountId, setAccountId] = useState('');
  const selectedReport = reports.find((report) => report.key === selected)!;
  const procedure = resolvePath(trpc, `finance.reports.${selected}`) as any;
  // Report dates are calendar days; "to" and "as of" include the whole day.
  const range = {
    fromDate: fromDate ? calendarDate(fromDate) : undefined,
    toDate: toDate ? endOfCalendarDate(toDate) : undefined,
  };
  const input = selectedReport.current ? undefined : selectedReport.asOf
    ? { asOf: toDate ? endOfCalendarDate(toDate) : undefined }
    : selectedReport.needsAccount
      ? { accountId, ...range }
      : range;
  const report = procedure.useQuery(input, { enabled: !selectedReport.needsAccount || Boolean(accountId), retry: false });
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canRevalue = ['inventory.adjustments.create', 'finance.journals.create']
    .some((permission) => hasPermission(permissions, permission));
  const revalue = trpc.inventory.valuation.revalue.useMutation();
  const valuationDifference = selected === 'reconciliation'
    ? Number((report.data as { inventoryValuationDifference?: unknown } | undefined)?.inventoryValuationDifference ?? 0)
    : 0;
  const postValuationAdjustment = async () => {
    try {
      await revalue.mutateAsync();
      await report.refetch();
    } catch {
      // The mutation's error is shown below.
    }
  };
  const rows: ReportRow[] = reportRows(selected, report.data).map((row) => ({ ...row, currency }));
  const firstRow = rows[0] ?? {};
  // Rounded to cents, inventory values would not visibly add up to their total.
  const moneyFormat = selected === 'inventoryValuation' ? 'exactMoney' : 'money';
  const columns: ColumnConfig[] = Object.keys(firstRow)
    // Dates arrive as Date objects; other objects are not shown.
    .filter((key) => (typeof firstRow[key] !== 'object' || firstRow[key] instanceof Date) && !['id', 'orgId', 'currency'].includes(key))
    .slice(0, 8)
    .map((key) => ({
      key,
      label: humanize(key),
      format: MONEY_KEY.test(key) ? moneyFormat : /date|period/i.test(key) ? 'date' : 'text',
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
    link.download = `${selected}-${todayIso()}.csv`;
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
                  <div className="min-w-56"><label htmlFor="report-account" className="erp-label">Account</label><LookupSelect id="report-account" procedure="finance.accounts.list" label="Account" labelKey="code" secondaryKey="name" filters={{}} value={accountId} onChange={(value) => setAccountId(value)} /></div>
                ) : null}
                {!selectedReport.asOf && !selectedReport.current ? (
                  <label><span className="erp-label">From</span><input type="date" className="erp-input" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
                ) : null}
                {!selectedReport.current ? (
                  <label><span className="erp-label">{selectedReport.asOf ? 'As of' : 'To'}</span><input type="date" className="erp-input" value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
                ) : null}
              </div>
            </div>
          </div>

          {valuationDifference !== 0 && canRevalue ? (
            <div className="flex flex-col gap-3 border-b border-slate-200 bg-amber-50 p-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-amber-900">
                Posted inventory values differ from on-hand stock at moving-average cost by {formatMoney(valuationDifference, currency)} (cent rounding).
              </p>
              <SecondaryButton onClick={postValuationAdjustment} disabled={revalue.isPending}>
                Post valuation adjustment
              </SecondaryButton>
            </div>
          ) : null}
          {revalue.error ? <p role="alert" className="border-b border-slate-200 p-5 text-sm text-rose-700">{revalue.error.message}</p> : null}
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
                        <p className="mt-2 text-xl font-bold text-slate-950">{summaryText(selected, key, value, currency)}</p>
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
