'use client';

import { type FormEvent, useState } from 'react';
import { getClientAccessToken } from '@/core/auth/client-session';
import { trpc } from '@/lib/trpc/client';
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

function period(days: number): string {
  const years = Math.round(days / 365.25);
  return years >= 2 ? `${days.toLocaleString()} days (about ${years} years)` : `${days} days`;
}

const dangerButton = 'erp-button bg-rose-600 text-white shadow-sm hover:bg-rose-700 active:bg-rose-800';

function CloseCard() {
  const organization = trpc.admin.organization.get.useQuery(undefined, { retry: false });
  const retention = trpc.admin.organization.retention.useQuery(undefined, { retry: false });
  const name = organization.data?.name;
  const [confirming, setConfirming] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [password, setPassword] = useState('');
  const close = trpc.admin.organization.close.useMutation({
    // A full page load also clears what this tab still holds of the organization, and "replace"
    // keeps the back button from returning here.
    onSuccess: () => window.location.replace('/login?closed=1'),
  });

  const cancel = () => {
    setConfirming(false);
    setTypedName('');
    setPassword('');
    close.reset();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    close.mutate({ organizationName: typedName, currentPassword: password });
  };

  return (
    <section className="erp-card border-rose-200 p-5 sm:p-6">
      <h2 className="font-semibold text-slate-950">Close this organization</h2>
      <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">Everyone is signed out at once, and nobody can sign in any more. The data is kept, so whoever runs this site can reopen the organization.{retention.data ? ` They can delete it for good ${retention.data.days > 0 ? `after ${period(retention.data.days)}` : 'at any time'}.` : ''}</p>
      <p className="mt-2 max-w-3xl text-sm font-medium leading-6 text-slate-700">Download an export first if you need the data. You cannot do that while the organization is closed.</p>
      {!confirming ? (
        <button type="button" className={`${dangerButton} mt-5`} onClick={() => setConfirming(true)} disabled={!name}>Close organization…</button>
      ) : (
        <form onSubmit={submit} className="mt-5 grid max-w-xl gap-4">
          <label><span className="erp-label">Type “{name}” to confirm</span><input className="erp-input" autoComplete="off" required autoFocus value={typedName} onChange={(event) => setTypedName(event.target.value)} /></label>
          <label><span className="erp-label">Your password</span><input className="erp-input" type="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {close.error ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">{close.error.message}</p> : null}
          <div className="flex gap-2">
            <button type="submit" className={dangerButton} disabled={close.isPending || close.isSuccess}>{close.isPending ? 'Closing…' : 'Close it and sign everyone out'}</button>
            <SecondaryButton onClick={cancel} disabled={close.isPending}>Cancel</SecondaryButton>
          </div>
        </form>
      )}
    </section>
  );
}

/** What only an owner can do with the organization as a whole. */
export function OrganizationDataSection() {
  return (
    <div className="mt-5 space-y-5 xl:mr-[calc(22rem+1.25rem)]">
      <ExportCard />
      <CloseCard />
    </div>
  );
}
