'use client';

import { FormEvent, useState } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import type { AppRouter } from '@/server/trpc/root';
import { DataTable, EmptyState, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton, TextLink } from './page-primitives';
import { addDaysIso, calendarDate, formatDate, todayIso, totalPages } from './utils';

type DraftsInPeriod = inferRouterOutputs<AppRouter>['finance']['books']['draftsInPeriod'];

const PAGE_SIZE = 20;

/** The last day of the month before: the period that is usually closed. */
function previousMonthEnd(today: string): string {
  return addDaysIso(`${today.slice(0, 8)}01`, -1);
}

const lockText = (day: string | null) => (day ? formatDate(day) : 'Not locked');

function DraftList({ title, advice, href, linkText, total, drafts }: {
  title: string;
  advice: string;
  href: string;
  linkText: string;
  total: number;
  drafts: Array<{ id: string; number: string; date: Date; detail: string | null }>;
}) {
  if (total === 0) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
      <p className="font-semibold">{title}</p>
      <p>{advice}</p>
      <ul className="mt-2 list-disc pl-5">
        {drafts.map((draft) => (
          <li key={draft.id}>{[draft.number, formatDate(draft.date), draft.detail].filter(Boolean).join(' · ')}</li>
        ))}
        {total > drafts.length ? <li>and {total - drafts.length} more</li> : null}
      </ul>
      <p className="mt-2"><TextLink href={href}>{linkText}</TextLink></p>
    </div>
  );
}

/** Drafts that closing the chosen period would leave behind, with what to do about them. */
function DraftWarning({ journals, invoices }: DraftsInPeriod) {
  return (
    <div className="space-y-3" role="status">
      {journals.total + invoices.total === 0 ? <p className="text-sm text-slate-500">No drafts are dated in this period.</p> : null}
      <DraftList
        title={journals.total === 1 ? '1 draft journal is dated in this period' : `${journals.total} draft journals are dated in this period`}
        advice="Post or delete drafts before locking the period, or give them a later date. Afterwards they cannot be posted on these dates."
        href="/finance/journals"
        linkText="Open journal entries"
        total={journals.total}
        drafts={journals.data.map((row) => ({ id: row.id, number: row.journalNumber, date: row.date, detail: row.description }))}
      />
      <DraftList
        title={invoices.total === 1 ? '1 draft invoice is dated in this period' : `${invoices.total} draft invoices are dated in this period`}
        advice="Send drafts before locking the period. An invoice keeps the date it was created on, so afterwards a draft has to be cancelled and its order invoiced again."
        href="/sales/invoices"
        linkText="Open invoices"
        total={invoices.total}
        drafts={invoices.data.map((row) => ({ id: row.id, number: row.invoiceNumber, date: row.issueDate, detail: row.customer.name }))}
      />
    </div>
  );
}

export function CloseBooksPage() {
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canClose = hasPermission(permissions, 'finance.books.close');
  const canReopen = hasPermission(permissions, 'settings.books.reopen');
  const [page, setPage] = useState(1);
  // The chosen dates; until one is chosen, closing suggests the end of last month.
  const [chosen, setChosen] = useState<string | null>(null);
  const [reopenThrough, setReopenThrough] = useState('');
  const [saved, setSaved] = useState('');

  const status = trpc.finance.books.status.useQuery(undefined, { retry: false });
  const history = trpc.finance.books.history.useQuery({ page, pageSize: PAGE_SIZE }, { retry: false });
  const close = trpc.finance.books.close.useMutation({ retry: false });
  const reopen = trpc.finance.books.reopen.useMutation({ retry: false });

  const today = todayIso();
  const lockedThrough = status.data?.lockedThrough ? status.data.lockedThrough.toISOString().slice(0, 10) : null;
  const firstOpenDay = lockedThrough ? addDaysIso(lockedThrough, 1) : undefined;
  const suggested = previousMonthEnd(today);
  const through = chosen ?? (firstOpenDay && suggested < firstOpenDay ? '' : suggested);
  const canLockThrough = Boolean(through) && through <= today && (!firstOpenDay || through >= firstOpenDay);

  const drafts = trpc.finance.books.draftsInPeriod.useQuery(
    { through: calendarDate(canLockThrough ? through : today) },
    { enabled: canClose && Boolean(status.data) && canLockThrough, retry: false },
  );

  const save = async (change: () => Promise<{ lockedThrough: Date | null }>) => {
    setSaved('');
    close.reset();
    reopen.reset();
    try {
      const result = await change();
      setSaved(result.lockedThrough ? `The books are now locked through ${formatDate(result.lockedThrough)}.` : 'The books are no longer locked.');
      setChosen(null);
      setReopenThrough('');
      setPage(1);
      await Promise.all([status.refetch(), history.refetch()]);
    } catch {
      // The mutation's error is shown next to its form.
    }
  };

  const submitClose = async (event: FormEvent) => {
    event.preventDefault();
    if (!canLockThrough || !window.confirm(`Lock the books through ${formatDate(through)}? Nothing can be posted on or before that day afterwards.`)) return;
    await save(() => close.mutateAsync({ through: calendarDate(through) }));
  };

  const submitReopen = async (event: FormEvent) => {
    event.preventDefault();
    const question = reopenThrough
      ? `Move the lock back to ${formatDate(reopenThrough)}? Later days can be posted to again.`
      : 'Remove the lock? Every period can be posted to again.';
    if (!window.confirm(question)) return;
    await save(() => reopen.mutateAsync({ through: reopenThrough ? calendarDate(reopenThrough) : null }));
  };

  const pages = totalPages(history.data, 1);
  const changes = (history.data?.data ?? []).map((change) => ({
    ...change,
    changedBy: change.changedBy ?? 'Unknown user',
    from: lockText(change.from),
    to: lockText(change.to),
  }));

  return (
    <>
      <PageHeader
        eyebrow="Finance"
        title="Close the books"
        description="Lock a finished period so that nothing can be posted to it. This covers invoices, bills, payments, stock and journals, and their reversals."
      />

      {status.error ? <div className="erp-card"><ErrorState message={status.error.message} onRetry={() => status.refetch()} /></div>
        : status.isLoading ? <div className="erp-card"><LoadingTable columns={2} /></div> : (
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <section className="erp-card p-5 sm:p-6 lg:col-span-2">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Current lock</p>
              <p className="mt-2 text-xl font-bold text-slate-950">{lockedThrough ? `Locked through ${formatDate(lockedThrough)}` : 'Not locked'}</p>
              <p className="mt-2 text-sm leading-6 text-slate-500">
                {lockedThrough
                  ? `Postings must be dated ${formatDate(firstOpenDay)} or later. Something posted in a locked period can still be reversed or cancelled; the reversal is dated today.`
                  : 'Postings can carry any date.'}
              </p>
              {saved ? <p className="mt-4 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800" role="status">{saved}</p> : null}
            </section>

            {canClose ? (
              <section className="erp-card p-5 sm:p-6">
                <h2 className="font-semibold text-slate-950">Lock a period</h2>
                {lockedThrough && lockedThrough >= today ? (
                  <p className="mt-2 text-sm leading-6 text-slate-500">Every day up to today is locked.</p>
                ) : (
                  <form onSubmit={submitClose} className="mt-4 space-y-4">
                    <label className="block">
                      <span className="erp-label">Lock the books through *</span>
                      <input className="erp-input" type="date" required min={firstOpenDay} max={today} value={through} onChange={(event) => setChosen(event.target.value)} />
                    </label>
                    {through && !canLockThrough ? (
                      <p className="text-sm text-rose-700" role="alert">
                        {firstOpenDay ? `Choose a day from ${formatDate(firstOpenDay)} to today.` : 'Choose a day no later than today.'}
                      </p>
                    ) : null}
                    {canLockThrough && drafts.data ? <DraftWarning {...drafts.data} /> : null}
                    {canLockThrough && drafts.error ? <p className="text-sm text-rose-700" role="alert">The drafts in this period could not be checked: {drafts.error.message}</p> : null}
                    {close.error ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">{close.error.message}</p> : null}
                    <PrimaryButton type="submit" disabled={close.isPending || !canLockThrough}>{close.isPending ? 'Saving…' : 'Lock the books'}</PrimaryButton>
                  </form>
                )}
              </section>
            ) : null}

            {canReopen && lockedThrough ? (
              <section className="erp-card p-5 sm:p-6">
                <h2 className="font-semibold text-slate-950">Reopen a period</h2>
                <p className="mt-2 text-sm leading-6 text-slate-500">Figures already reported for the reopened days can change. Lock them again when you are done.</p>
                <form onSubmit={submitReopen} className="mt-4 space-y-4">
                  <label className="block">
                    <span className="erp-label">Keep the books locked through</span>
                    <input className="erp-input" type="date" max={addDaysIso(lockedThrough, -1)} value={reopenThrough} onChange={(event) => setReopenThrough(event.target.value)} />
                    <span className="mt-1.5 block text-xs text-slate-500">Leave this empty to remove the lock.</span>
                  </label>
                  {reopen.error ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">{reopen.error.message}</p> : null}
                  <SecondaryButton type="submit" disabled={reopen.isPending}>{reopen.isPending ? 'Saving…' : reopenThrough ? 'Move the lock back' : 'Remove the lock'}</SecondaryButton>
                </form>
              </section>
            ) : null}
          </div>
        )}

      <section className="erp-card mt-5 overflow-hidden">
        <h2 className="border-b border-slate-200 px-5 py-4 font-semibold text-slate-950">History</h2>
        {history.isLoading ? <LoadingTable columns={4} />
          : history.error ? <ErrorState message={history.error.message} onRetry={() => history.refetch()} />
            : changes.length === 0 ? <EmptyState title="No changes yet" description="Every change of the lock is listed here, with who made it." />
              : <DataTable
                columns={[
                  { key: 'changedAt', label: 'When', format: 'datetime' },
                  { key: 'changedBy', label: 'Changed by' },
                  { key: 'from', label: 'Old lock date' },
                  { key: 'to', label: 'New lock date' },
                ]}
                rows={changes}
              />}
        {pages > 1 ? (
          <div className="flex items-center justify-between border-t border-slate-200 px-5 py-4">
            <p className="text-sm text-slate-500">Page {page} of {pages}</p>
            <div className="flex gap-2">
              <SecondaryButton disabled={page <= 1 || history.isFetching} onClick={() => setPage(page - 1)}>Previous</SecondaryButton>
              <SecondaryButton disabled={page >= pages || history.isFetching} onClick={() => setPage(page + 1)}>Next</SecondaryButton>
            </div>
          </div>
        ) : null}
      </section>
    </>
  );
}
