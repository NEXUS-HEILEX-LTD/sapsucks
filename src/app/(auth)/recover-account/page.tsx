'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';

export default function RecoverAccountPage() {
  const router = useRouter();
  const { clearAuth } = useAuth();
  const [form, setForm] = useState({
    email: '',
    recoveryCode: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [replacementCode, setReplacementCode] = useState('');
  const [codeCopied, setCodeCopied] = useState(false);
  const [confirmedSaved, setConfirmedSaved] = useState(false);

  const recoveryMutation = trpc.auth.recoverOwner.useMutation({
    onSuccess: (data) => {
      clearAuth();
      setReplacementCode(data.recoveryCode);
    },
    onError: (failure) => setError(failure.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (form.newPassword !== form.confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    if (form.newPassword.length < 12) {
      setError('Password must be at least 12 characters.');
      return;
    }
    if (
      !/[a-z]/.test(form.newPassword) ||
      !/[A-Z]/.test(form.newPassword) ||
      !/[0-9]/.test(form.newPassword) ||
      !/[^A-Za-z0-9]/.test(form.newPassword)
    ) {
      setError('Include uppercase, lowercase, number, and symbol characters.');
      return;
    }
    recoveryMutation.mutate({
      email: form.email.trim(),
      recoveryCode: form.recoveryCode.trim(),
      newPassword: form.newPassword,
    });
  };

  const copyReplacementCode = async () => {
    try {
      await navigator.clipboard.writeText(replacementCode);
      setCodeCopied(true);
    } catch {
      setError('Copy failed. Select the recovery code and save it manually.');
    }
  };

  if (replacementCode) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12 sm:px-8">
        <section className="w-full max-w-2xl rounded-3xl border border-white/10 bg-white p-6 shadow-2xl sm:p-10">
          <p className="erp-eyebrow">Password recovered</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
            Save your replacement recovery code
          </h1>
          <p className="mt-4 text-sm leading-6 text-slate-600">
            Your old code is now invalid and every existing session has been
            signed out. This replacement is shown once and cannot be retrieved.
          </p>

          {error ? <div role="alert" className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
          <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-5">
            <p className="text-xs font-bold uppercase tracking-[0.12em] text-amber-800">New owner recovery code</p>
            <code className="mt-3 block select-all break-all rounded-xl border border-amber-200 bg-white px-4 py-4 font-mono text-sm font-semibold text-slate-950">
              {replacementCode}
            </code>
            <button type="button" onClick={() => void copyReplacementCode()} className="erp-button erp-button-secondary mt-4">
              {codeCopied ? 'Copied' : 'Copy recovery code'}
            </button>
          </div>

          <label className="mt-7 flex items-start gap-3 rounded-xl border border-slate-200 p-4 text-sm text-slate-700">
            <input type="checkbox" checked={confirmedSaved} onChange={(event) => setConfirmedSaved(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300" />
            <span>I saved the replacement code in a secure location.</span>
          </label>
          <button type="button" disabled={!confirmedSaved} onClick={() => router.replace('/login?recovered=1')} className="erp-button erp-button-primary mt-5 w-full">
            Return to sign in
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12 sm:px-8">
      <section className="w-full max-w-lg rounded-3xl border border-white/10 bg-white p-6 shadow-2xl sm:p-10">
        <Link href="/" className="flex items-center gap-3 text-slate-950">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-xs font-black text-white">SS</span>
          <span className="font-bold">SAPSucks</span>
        </Link>
        <p className="erp-eyebrow mt-9">Owner account recovery</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">Reset the sole owner password</h1>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          Enter the owner email and the recovery code saved when the organization
          was created or last recovered. This flow works without email access.
        </p>

        <form onSubmit={submit} className="mt-8 space-y-5" aria-describedby={error ? 'recovery-error' : undefined}>
          {error ? <div id="recovery-error" role="alert" aria-live="assertive" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
          <label className="block"><span className="erp-label">Owner email</span><input type="email" autoComplete="email" required autoFocus value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className="erp-input" placeholder="owner@company.com" /></label>
          <label className="block"><span className="erp-label">Recovery code</span><input type="text" autoComplete="off" minLength={32} maxLength={128} required value={form.recoveryCode} onChange={(event) => setForm({ ...form, recoveryCode: event.target.value })} className="erp-input font-mono" spellCheck={false} /></label>
          <label className="block">
            <span className="erp-label">New password</span>
            <span className="relative block"><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={128} required value={form.newPassword} onChange={(event) => setForm({ ...form, newPassword: event.target.value })} className="erp-input pr-20" aria-describedby="recovery-password-help" /><button type="button" onClick={() => setShowPassword((shown) => !shown)} className="absolute inset-y-0 right-2 my-auto h-8 rounded-lg px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{showPassword ? 'Hide' : 'Show'}</button></span>
            <span id="recovery-password-help" className="mt-1.5 block text-xs text-slate-500">12–128 characters with uppercase, lowercase, number, and symbol</span>
          </label>
          <label className="block"><span className="erp-label">Confirm new password</span><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={128} required value={form.confirmPassword} onChange={(event) => setForm({ ...form, confirmPassword: event.target.value })} className="erp-input" /></label>
          <button type="submit" disabled={recoveryMutation.isPending} className="erp-button erp-button-primary w-full">{recoveryMutation.isPending ? 'Recovering owner account…' : 'Reset owner password'}</button>
        </form>

        <p className="mt-7 text-center text-sm text-slate-500"><Link href="/login" className="font-semibold text-indigo-700 hover:underline">Return to sign in</Link></p>
      </section>
    </main>
  );
}
