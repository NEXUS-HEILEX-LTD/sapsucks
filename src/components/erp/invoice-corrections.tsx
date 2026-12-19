'use client';

import Link from 'next/link';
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

/** What corrects an issued invoice, in its detail panel. */
export function InvoiceCorrections({ record, currency }: DetailSectionProps) {
  const creditNotes = (record.creditNotes ?? []) as CreditNoteSummary[];
  if (creditNotes.length === 0) return null;
  return (
    <div className="border-t border-slate-200 px-5 py-5 sm:px-7">
      <h3 className="text-sm font-semibold text-slate-950">Credit notes</h3>
      <ul className="mt-3 space-y-2">
        {creditNotes.map((note) => (
          <li key={note.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
            <span className="flex items-center justify-between gap-3">
              <Link href={`/sales/credit-notes/${note.creditNoteNumber}/print`} target="_blank" prefetch={false} className="font-semibold text-indigo-700 hover:underline">
                {note.creditNoteNumber}
              </Link>
              {note.status === 'CANCELLED' ? <StatusBadge value={note.status} /> : <span className="font-semibold">{formatMoney(note.total, currency)}</span>}
            </span>
            <span className="mt-0.5 block wrap-anywhere">{formatDate(note.date)} · {note.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
