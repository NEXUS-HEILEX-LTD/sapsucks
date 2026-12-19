'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { StatusBadge } from './page-primitives';
import type { DetailSectionProps } from './types';
import { formatDate, formatMoney } from './utils';

interface CreditNoteSummary {
  id: string;
  creditNoteNumber: string;
  date: unknown;
  status: string;
  total: unknown;
  reason: string;
}

interface WriteOffSummary {
  id: string;
  date: unknown;
  amount: unknown;
  reason: string;
  cancelledOn: unknown;
  account: { code: string; name: string };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-slate-200 px-5 py-5 sm:px-7">
      <h3 className="text-sm font-semibold text-slate-950">{title}</h3>
      <ul className="mt-3 space-y-2" aria-label={title}>{children}</ul>
    </div>
  );
}

function Correction({ heading, amount, undone, text, action }: {
  heading: ReactNode;
  amount: string;
  /** What to call it if it no longer counts. */
  undone?: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <li className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
      <span className="flex items-center justify-between gap-3">
        <span className="font-semibold text-slate-950">{heading}</span>
        <span className="flex shrink-0 items-center gap-2 font-semibold">
          {undone ? <StatusBadge value={undone} /> : null}
          {amount}
        </span>
      </span>
      <span className="mt-0.5 block wrap-anywhere">{text}</span>
      {action}
    </li>
  );
}

/** What corrects an issued invoice, in its detail panel: its credit notes, and what was written off. */
export function InvoiceCorrections({ record, currency, onChanged }: DetailSectionProps) {
  const { user } = useAuth();
  const undo = trpc.sales.invoices.undoWriteOff.useMutation({ retry: false, onSuccess: onChanged });
  const canUndo = hasPermission(user?.permissions ?? [], 'sales.invoices.credit');
  const creditNotes = (record.creditNotes ?? []) as CreditNoteSummary[];
  const writeOffs = (record.writeOffs ?? []) as WriteOffSummary[];

  const askToUndo = (id: string) => {
    const reason = window.prompt('The customer will owe this amount again. Reason for undoing the write-off:')?.trim();
    if (reason) undo.mutate({ id, reason });
  };

  return (
    <>
      {creditNotes.length > 0 ? (
        <Section title="Credit notes">
          {creditNotes.map((note) => (
            <Correction
              key={note.id}
              heading={(
                <Link href={`/sales/credit-notes/${note.creditNoteNumber}/print`} target="_blank" prefetch={false} className="text-indigo-700 hover:underline">
                  {note.creditNoteNumber}
                </Link>
              )}
              amount={formatMoney(note.total, currency)}
              undone={note.status === 'CANCELLED' ? note.status : undefined}
              text={`${formatDate(note.date)} · ${note.reason}`}
            />
          ))}
        </Section>
      ) : null}
      {writeOffs.length > 0 ? (
        <Section title="Written off">
          {writeOffs.map((writeOff) => (
            <Correction
              key={writeOff.id}
              heading={`${writeOff.account.code} ${writeOff.account.name}`}
              amount={formatMoney(writeOff.amount, currency)}
              undone={writeOff.cancelledOn ? 'Undone' : undefined}
              text={`${formatDate(writeOff.date)} · ${writeOff.reason}`}
              action={canUndo && !writeOff.cancelledOn ? (
                <button type="button" className="mt-2 text-xs font-semibold text-rose-700 hover:underline disabled:opacity-50" disabled={undo.isPending} onClick={() => askToUndo(writeOff.id)}>
                  Undo write-off
                </button>
              ) : null}
            />
          ))}
          {undo.error ? <li className="text-sm text-rose-700" role="alert">{undo.error.message}</li> : null}
        </Section>
      ) : null}
    </>
  );
}
