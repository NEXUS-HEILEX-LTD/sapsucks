'use client';

import { useState } from 'react';
import { getClientAccessToken } from '@/core/auth/client-session';
import { SecondaryButton } from './page-primitives';

async function downloadExport(): Promise<void> {
  const response = await fetch('/api/organization/export', {
    method: 'POST',
    headers: { authorization: `Bearer ${getClientAccessToken() ?? ''}` },
    credentials: 'same-origin',
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(failure?.error ?? 'The export could not be created. Try again.');
  }

  // The server breaks the response off when an export fails halfway, and then this rejects.
  const file = await response.blob().catch(() => {
    throw new Error('The download broke off before it was complete. Try again.');
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'sapsucks-export.json';
  link.click();
  URL.revokeObjectURL(url);
}

function ExportCard() {
  const [status, setStatus] = useState<'idle' | 'running' | 'done'>('idle');
  const [error, setError] = useState('');

  const start = async () => {
    setStatus('running');
    setError('');
    try {
      await downloadExport();
      setStatus('done');
    } catch (failure) {
      setStatus('idle');
      setError((failure as Error).message);
    }
  };

  return (
    <section className="erp-card p-5 sm:p-6">
      <h2 className="font-semibold text-slate-950">Export all data</h2>
      <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">One JSON file with everything the organization has stored: every record, document, journal and audit event. It contains personal and financial data, so keep it safe. Passwords, sign-in sessions and recovery codes are left out.</p>
      {error ? <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">{error}</p> : null}
      {status === 'done' ? <p className="mt-4 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800" role="status">The export is complete and was saved to your downloads.</p> : null}
      <SecondaryButton className="mt-5" onClick={() => void start()} disabled={status === 'running'}>
        {status === 'running' ? 'Exporting… keep this page open' : 'Download export'}
      </SecondaryButton>
    </section>
  );
}

/** What only an owner can do with the organization as a whole. */
export function OrganizationDataSection() {
  return (
    <div className="mt-5 space-y-5 xl:mr-[calc(22rem+1.25rem)]">
      <ExportCard />
    </div>
  );
}
