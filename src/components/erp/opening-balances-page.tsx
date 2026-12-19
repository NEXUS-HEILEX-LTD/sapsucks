'use client';

import { FormEvent, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { inferRouterOutputs } from '@trpc/server';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { hasPermission } from '@/core/permissions';
import type { AppRouter } from '@/server/trpc/root';
import { resourceConfigs } from './configs';
import { DataTable, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton, TextLink } from './page-primitives';
import { EditorPanel, RowAction } from './resource-page';
import type { ResourceConfig } from './types';
import { calendarDate, formatDate, formatMoney, normalizeRows, todayIso } from './utils';

type Checklist = inferRouterOutputs<AppRouter>['finance']['openingBalances']['checklist'];
type Kind = 'invoices' | 'bills' | 'stock';

const PAGE_SIZE = 10;
const configs: Record<Kind, ResourceConfig> = {
  invoices: resourceConfigs.openingInvoices,
  bills: resourceConfigs.openingBills,
  stock: resourceConfigs.openingStock,
};
const counted: Record<Kind, [one: string, many: string]> = {
  invoices: ['invoice', 'invoices'],
  bills: ['bill', 'bills'],
  stock: ['entry', 'entries'],
};

function Step({ number, title, done, figure, children }: {
  number: number;
  title: string;
  /** Shown as finished. Steps that a company may not need are never shown as missing. */
  done?: boolean;
  /** What has come of the step so far. */
  figure?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="erp-card p-5 sm:p-6">
      <div className="flex gap-4">
        <span
          aria-hidden="true"
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${done ? 'bg-emerald-100 text-emerald-800' : 'bg-indigo-50 text-indigo-700'}`}
        >
          {done ? '✓' : number}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <h2 className="font-semibold text-slate-950">{title}</h2>
            {figure ? <p className="text-sm font-semibold text-slate-900">{figure}</p> : null}
          </div>
          {children}
        </div>
      </div>
    </li>
  );
}

const explanation = 'mt-1 max-w-3xl text-sm leading-6 text-slate-500';

function CutOverStep({ checklist, canChange, onSaved }: { checklist: Checklist; canChange: boolean; onSaved: () => Promise<void> }) {
  const saved = checklist.date ? checklist.date.toISOString().slice(0, 10) : '';
  const [date, setDate] = useState(saved);
  const save = trpc.finance.openingBalances.setCutOverDate.useMutation({ retry: false });
  const entered = checklist.invoices.count + checklist.bills.count + checklist.stock.count > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await save.mutateAsync({ date: calendarDate(date) });
      await onSaved();
    } catch {
      // The mutation's error is shown below.
    }
  };

  return (
    <Step number={1} title="Cut-over date" done={Boolean(saved)} figure={saved ? formatDate(saved) : undefined}>
      <p className={explanation}>
        The last day you kept your books in the previous system, often the end of a month or year. Everything below is what it
        was at the end of that day. What happens after it is entered here as usual.
      </p>
      {canChange && !entered ? (
        <form onSubmit={submit} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="erp-label">Cut-over date *</span>
            <input className="erp-input" type="date" required max={todayIso()} value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <PrimaryButton type="submit" disabled={save.isPending || !date || date === saved}>{save.isPending ? 'Saving…' : 'Save date'}</PrimaryButton>
        </form>
      ) : null}
      {canChange && entered ? <p className="mt-2 text-xs text-slate-500">To change it, undo what has been entered below first.</p> : null}
      {save.error ? <p className="mt-3 text-sm text-rose-700" role="alert">{save.error.message}</p> : null}
    </Step>
  );
}

/** What has been entered of one kind, a few rows at a time, with a way to undo it. */
function Entries({ kind, count, canUndo, onChanged }: { kind: Kind; count: number; canUndo: boolean; onChanged: () => Promise<void> }) {
  const config = configs[kind];
  const { currency } = useOrganizationPreferences();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  // The lists differ in their columns only, which the config knows.
  const { list: procedure } = trpc.finance.openingBalances[kind] as typeof trpc.finance.openingBalances.invoices;
  const list = procedure.useQuery({ page, pageSize: PAGE_SIZE, ...(search.trim() ? { search: search.trim() } : {}) }, { retry: false });
  const undoAll = trpc.finance.openingBalances[kind].undoAll.useMutation({ retry: false });
  const pages = list.data?.totalPages ?? 1;

  const undoEverything = async () => {
    if (!window.confirm(`Undo all ${count} ${counted[kind][1]}, as if they had never been entered?`)) return;
    try {
      await undoAll.mutateAsync();
      await onChanged();
    } catch {
      // The mutation's error is shown below.
    }
  };

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
        <input
          type="search"
          className="erp-input max-w-64"
          aria-label={`Search ${config.title.toLowerCase()}`}
          placeholder="Search…"
          value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }}
        />
        {canUndo && count > 1 ? (
          <button type="button" className="text-sm font-semibold text-rose-700 hover:underline disabled:opacity-50" disabled={undoAll.isPending} onClick={undoEverything}>
            {undoAll.isPending ? 'Undoing…' : `Undo all ${count}`}
          </button>
        ) : null}
      </div>
      {undoAll.error ? <p className="border-b border-slate-200 px-4 py-3 text-sm text-rose-700" role="alert">{undoAll.error.message}</p> : null}
      {list.isLoading ? <LoadingTable columns={config.columns.length} />
        : list.error ? <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          : list.data?.data.length ? (
            <DataTable
              columns={config.columns}
              rows={normalizeRows(list.data).map((row) => ({ ...row, currency }))}
              rowActions={canUndo ? (row) => config.rowActions!.map((action) => (
                <RowAction key={action.label} action={action} row={row} allowed onDone={onChanged} />
              )) : undefined}
            />
          ) : <p className="px-4 py-6 text-sm text-slate-500">Nothing matches the search.</p>}
      {pages > 1 ? (
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3">
          <p className="text-sm text-slate-500">Page {page} of {pages}</p>
          <div className="flex gap-2">
            <SecondaryButton disabled={page <= 1 || list.isFetching} onClick={() => setPage(page - 1)}>Previous</SecondaryButton>
            <SecondaryButton disabled={page >= pages || list.isFetching} onClick={() => setPage(page + 1)}>Next</SecondaryButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function EntryStep({ number, kind, checklist, canEnter, canUndo, onChanged }: {
  number: number;
  kind: Kind;
  checklist: Checklist;
  canEnter: boolean;
  canUndo: boolean;
  onChanged: () => Promise<void>;
}) {
  const config = configs[kind];
  const { currency } = useOrganizationPreferences();
  const { count, total } = checklist[kind];
  const [one, many] = counted[kind];
  const [adding, setAdding] = useState(false);
  const [listed, setListed] = useState(false);

  return (
    <Step
      number={number}
      title={config.title}
      done={count > 0}
      figure={count > 0 ? `${count.toLocaleString()} ${count === 1 ? one : many}, ${formatMoney(total, currency)}` : 'None entered'}
    >
      <p className={explanation}>{config.description}</p>
      {checklist.date ? null : <p className="mt-2 text-xs text-slate-500">Choose the cut-over date first.</p>}
      {kind === 'invoices' && checklist.lookalikeNumber ? (
        <p className="mt-3 max-w-3xl rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
          {checklist.lookalikeNumber} looks like the numbers that your new invoices get here. So that no two invoices of your
          company have the same number, choose another invoice prefix in{' '}
          <TextLink href="/administration/organization">Organization settings</TextLink> before you write new invoices.
        </p>
      ) : null}
      {canEnter || count > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {canEnter ? (
            <>
              <Link href={`/administration/import?kind=${config.importKind}`} className="erp-button erp-button-secondary">Import from a spreadsheet</Link>
              <SecondaryButton onClick={() => setAdding(true)}>New {config.noun}</SecondaryButton>
            </>
          ) : null}
          {count > 0 ? (
            <button type="button" className="px-2 text-sm font-semibold text-indigo-700 hover:underline" aria-expanded={listed} onClick={() => setListed(!listed)}>
              {listed ? 'Hide what was entered' : 'Show what was entered'}
            </button>
          ) : null}
        </div>
      ) : null}
      {listed && count > 0 ? <Entries kind={kind} count={count} canUndo={canUndo} onChanged={onChanged} /> : null}
      {adding ? (
        <EditorPanel
          config={config}
          editing={null}
          onClose={() => setAdding(false)}
          onSaved={async () => { setAdding(false); await onChanged(); }}
        />
      ) : null}
    </Step>
  );
}

function TrialBalance({ rows, currency }: { rows: Checklist['trialBalance']; currency: string }) {
  const sum = (side: 'debit' | 'credit') => rows.reduce((total, row) => total + Number(row[side]), 0);
  const amount = (value: unknown) => Number(value) === 0 ? '' : formatMoney(value, currency);
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full text-left text-sm" aria-label="Trial balance">
        <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-500">
          <tr>
            <th scope="col" className="px-2 py-2.5 sm:px-4">Account</th>
            <th scope="col" className="px-2 py-2.5 sm:px-4 text-right">Debit</th>
            <th scope="col" className="px-2 py-2.5 sm:px-4 text-right">Credit</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-slate-100">
              <td className="px-2 py-2.5 sm:px-4 text-slate-900">{row.code} {row.name}</td>
              <td className="whitespace-nowrap px-2 py-2.5 sm:px-4 text-right tabular-nums">{amount(row.debit)}</td>
              <td className="whitespace-nowrap px-2 py-2.5 sm:px-4 text-right tabular-nums">{amount(row.credit)}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-slate-300 font-semibold text-slate-950">
            <td className="px-2 py-2.5 sm:px-4">Total</td>
            <td className="whitespace-nowrap px-2 py-2.5 sm:px-4 text-right tabular-nums">{formatMoney(sum('debit'), currency)}</td>
            <td className="whitespace-nowrap px-2 py-2.5 sm:px-4 text-right tabular-nums">{formatMoney(sum('credit'), currency)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Steps({ checklist, onChanged }: { checklist: Checklist; onChanged: () => Promise<void> }) {
  const { user } = useAuth();
  const { currency } = useOrganizationPreferences();
  const permissions = user?.permissions ?? [];
  const { date, locked, trialBalance } = checklist;
  const canCreate = hasPermission(permissions, 'finance.opening-balances.create');
  const entry = {
    checklist,
    canEnter: canCreate && Boolean(date) && !locked,
    canUndo: hasPermission(permissions, 'finance.opening-balances.reverse') && !locked,
    onChanged,
  };
  const account = checklist.account ? `${checklist.account.code} ${checklist.account.name}` : 'the account for opening balances';
  const day = date ? formatDate(date) : 'the cut-over date';
  const remaining = Number(checklist.remaining);
  const [debit, credit] = remaining > 0 ? ['debit', 'credit'] : ['credit', 'debit'];
  const journals = <TextLink href="/finance/journals?new=1">journal entry</TextLink>;

  return (
    <>
      {locked ? (
        <p className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900" role="status">
          The books are locked through a day on or after {day}, so nothing can be entered or undone here. An administrator can
          reopen the period under <TextLink href="/finance/close-books">Close the books</TextLink>.
        </p>
      ) : null}
      <ol className="space-y-4">
        <CutOverStep checklist={checklist} canChange={canCreate} onSaved={onChanged} />
        <EntryStep number={2} kind="invoices" {...entry} />
        <EntryStep number={3} kind="bills" {...entry} />
        <EntryStep number={4} kind="stock" {...entry} />
        <Step number={5} title="Everything else">
          <p className={explanation}>
            Money in the bank, equipment, loans, taxes owed and so on. Enter these balances with a {journals} dated {day}, use{' '}
            {account} for the other side, and post it: drafts do not count yet. Leave out receivables, payables and inventory,
            which the steps above cover.
          </p>
        </Step>
        <Step number={6} title="Compare with your previous system">
          <p className={explanation}>
            These are the balances of all accounts at the end of {day}. Apart from equity, each one should be what it was in your
            previous system. If one differs, something is missing or was entered twice.
          </p>
          {trialBalance.length > 0
            ? <TrialBalance rows={trialBalance} currency={currency} />
            : <p className="mt-3 text-sm font-medium text-slate-700">No account has a balance yet.</p>}
        </Step>
        <Step
          number={7}
          title="Move what is left to equity"
          done={remaining === 0 && trialBalance.length > 0}
          figure={`${formatMoney(Math.abs(remaining), currency)} left`}
        >
          <p className={explanation}>
            Each step above put the other side of its amounts on {account}. What is left there once everything is entered is what
            the company was worth that day: its equity.{' '}
            {remaining !== 0 ? (
              <>
                Move it to the accounts where it belongs, such as owner equity or retained earnings, with a {journals} dated{' '}
                {day}: {debit} {account} with {formatMoney(Math.abs(remaining), currency)}, and {credit} those accounts. Then
                nothing is left here.
              </>
            ) : trialBalance.length > 0 ? 'Nothing is left, so this is done.' : 'Nothing has been entered yet.'}
          </p>
        </Step>
      </ol>
    </>
  );
}

/** The checklist for a company that moves in from another system. */
export function OpeningBalancesPage() {
  const checklist = trpc.finance.openingBalances.checklist.useQuery(undefined, { retry: false });
  const utils = trpc.useUtils();
  const refresh = async () => { await utils.finance.openingBalances.invalidate(); };

  return (
    <>
      <PageHeader
        eyebrow="Finance"
        title="Opening balances"
        description="Moving here from another system? Bring over what your company owned and owed on the day you switched, step by step. Skip the steps you don't need."
      />
      {checklist.error ? <div className="erp-card"><ErrorState message={checklist.error.message} onRetry={() => checklist.refetch()} /></div>
        : checklist.data ? <Steps checklist={checklist.data} onChanged={refresh} />
          : <div className="erp-card"><LoadingTable columns={3} /></div>}
    </>
  );
}
