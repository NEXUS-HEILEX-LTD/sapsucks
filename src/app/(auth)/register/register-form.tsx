'use client';

import { FormEvent, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';

/** The code in an invite link, which is the address of this page with "#invite=<code>" added. */
function codeFromLink(): string {
  return new URLSearchParams(window.location.hash.slice(1)).get('invite') ?? '';
}

function onLinkChange(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

export function RegisterForm({ inviteRequired }: { inviteRequired: boolean }) {
  const router = useRouter();
  const { setAuth } = useAuth();
  const linkedCode = useSyncExternalStore(onLinkChange, codeFromLink, () => '');
  const [typedCode, setTypedCode] = useState<string | null>(null);
  const inviteCode = typedCode ?? linkedCode;
  const [form, setForm] = useState({ name: '', email: '', orgName: '', password: '', confirmPassword: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryCodeCopied, setRecoveryCodeCopied] = useState(false);
  const [confirmedSaved, setConfirmedSaved] = useState(false);

  const registerMutation = trpc.auth.register.useMutation({
    onSuccess: (data) => {
      setAuth(data);
      setRecoveryCode(data.recoveryCode);
    },
    onError: (failure) => setError(failure.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (form.password !== form.confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    if (form.password.length < 12) {
      setError('Password must be at least 12 characters.');
      return;
    }
    if (
      !/[a-z]/.test(form.password) ||
      !/[A-Z]/.test(form.password) ||
      !/[0-9]/.test(form.password) ||
      !/[^A-Za-z0-9]/.test(form.password)
    ) {
      setError('Include uppercase, lowercase, number, and symbol characters.');
      return;
    }
    registerMutation.mutate({
      name: form.name.trim(),
      email: form.email.trim(),
      password: form.password,
      orgName: form.orgName.trim(),
      ...(inviteRequired ? { inviteCode: inviteCode.trim() } : {}),
      // Decides which day is "today" for invoices, due dates and journals, until settings change it.
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  };

  const copyRecoveryCode = async () => {
    try {
      await navigator.clipboard.writeText(recoveryCode);
      setRecoveryCodeCopied(true);
    } catch {
      setError('Copy failed. Select the recovery code and save it manually.');
    }
  };

  if (recoveryCode) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12 sm:px-8">
        <section className="w-full max-w-2xl rounded-3xl border border-white/10 bg-white p-6 shadow-2xl sm:p-10">
          <p className="erp-eyebrow">Workspace created</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
            Save your owner recovery code
          </h1>
          <p className="mt-4 text-sm leading-6 text-slate-600">
            This is the only way to reset the sole owner&apos;s password without
            an email provider. It is shown once and cannot be retrieved by the
            application or support.
          </p>

          {error ? <div role="alert" className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
          <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-5">
            <p className="text-xs font-bold uppercase tracking-[0.12em] text-amber-800">
              Treat this like a password
            </p>
            <code className="mt-3 block select-all break-all rounded-xl border border-amber-200 bg-white px-4 py-4 font-mono text-sm font-semibold text-slate-950">
              {recoveryCode}
            </code>
            <button type="button" onClick={() => void copyRecoveryCode()} className="erp-button erp-button-secondary mt-4">
              {recoveryCodeCopied ? 'Copied' : 'Copy recovery code'}
            </button>
          </div>

          <ul className="mt-6 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-600">
            <li>Store it in a password manager or another secure offline location.</li>
            <li>Keep it separate from your account password.</li>
            <li>Anyone with this code and the owner email can replace the owner password.</li>
            <li>Using it once invalidates it and produces a replacement code.</li>
          </ul>

          <label className="mt-7 flex items-start gap-3 rounded-xl border border-slate-200 p-4 text-sm text-slate-700">
            <input type="checkbox" checked={confirmedSaved} onChange={(event) => setConfirmedSaved(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300" />
            <span>I saved this code somewhere secure and understand it will not be shown again.</span>
          </label>
          <button type="button" disabled={!confirmedSaved} onClick={() => router.replace('/dashboard')} className="erp-button erp-button-primary mt-5 w-full">
            Continue to dashboard
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="grid min-h-screen bg-slate-950 lg:grid-cols-[0.85fr_1.15fr]">
      <section className="relative hidden overflow-hidden border-r border-white/10 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_15%_15%,rgba(99,102,241,0.36),transparent_35%),radial-gradient(circle_at_70%_85%,rgba(16,185,129,0.18),transparent_35%)]" />
        <Link href="/" className="relative flex items-center gap-3 self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-400 to-violet-500 text-xs font-black">SS</span><span className="font-bold">SAPSucks</span></Link>
        <div className="relative max-w-lg">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-300">Set up once, operate together</p>
          <h1 className="mt-5 text-5xl font-black leading-tight tracking-[-0.04em]">A reliable home for every core workflow.</h1>
          <ul className="mt-8 space-y-4 text-sm text-slate-300">
            {['Shared sales, inventory, purchasing, and finance data', 'Organization-isolated access with role-based permissions', 'Clear audit history for important business changes'].map((item) => <li key={item} className="flex gap-3"><span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-400/15 text-xs font-black text-emerald-300">✓</span><span>{item}</span></li>)}
          </ul>
        </div>
        <p className="relative text-xs text-slate-500">Open source · Built for growing businesses</p>
      </section>

      <section className="flex items-center justify-center bg-slate-50 px-4 py-10 sm:px-8">
        <div className="w-full max-w-xl">
          <Link href="/" className="mb-8 flex items-center gap-3 text-slate-950 lg:hidden"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-xs font-black text-white">SS</span><span className="font-bold">SAPSucks</span></Link>
          <p className="erp-eyebrow">Create your workspace</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">Start with your organization</h2>
          <p className="mt-3 text-sm leading-6 text-slate-500">You&apos;ll become the workspace owner and can invite teammates after setup.</p>

          <form onSubmit={submit} className="mt-8 grid gap-5 sm:grid-cols-2" aria-describedby={error ? 'register-error' : undefined}>
            {error ? <div id="register-error" role="alert" aria-live="assertive" className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
            {inviteRequired ? (
              <label className="block sm:col-span-2">
                <span className="erp-label">Invite code *</span>
                <input type="text" autoComplete="off" spellCheck={false} maxLength={128} required autoFocus value={inviteCode} onChange={(event) => setTypedCode(event.target.value)} className="erp-input font-mono" aria-describedby="invite-help" />
                <span id="invite-help" className="mt-1.5 block text-xs text-slate-500">You need a code from whoever runs this site. If it was made for your email address, register with that address.</span>
              </label>
            ) : null}
            <label className="block"><span className="erp-label">Your name *</span><input type="text" autoComplete="name" required autoFocus={!inviteRequired} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="erp-input" placeholder="Jordan Lee" /></label>
            <label className="block"><span className="erp-label">Work email *</span><input type="email" autoComplete="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className="erp-input" placeholder="jordan@company.com" /></label>
            <label className="block sm:col-span-2"><span className="erp-label">Organization name *</span><input type="text" autoComplete="organization" required value={form.orgName} onChange={(event) => setForm({ ...form, orgName: event.target.value })} className="erp-input" placeholder="Acme Corporation" /></label>
            <label className="block">
              <span className="erp-label">Password *</span>
              <span className="relative block"><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={128} required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} className="erp-input pr-20" aria-describedby="password-help" /><button type="button" onClick={() => setShowPassword((shown) => !shown)} className="absolute inset-y-0 right-2 my-auto h-8 rounded-lg px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{showPassword ? 'Hide' : 'Show'}</button></span>
              <span id="password-help" className="mt-1.5 block text-xs text-slate-500">12–128 characters with uppercase, lowercase, number, and symbol</span>
            </label>
            <label className="block"><span className="erp-label">Confirm password *</span><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={128} required value={form.confirmPassword} onChange={(event) => setForm({ ...form, confirmPassword: event.target.value })} className="erp-input" /></label>
            <div className="sm:col-span-2"><button type="submit" disabled={registerMutation.isPending} className="erp-button erp-button-primary w-full">{registerMutation.isPending ? 'Creating workspace…' : 'Create workspace'}</button><p className="mt-3 text-center text-xs leading-5 text-slate-500">By creating a workspace, you agree to operate it in accordance with the AGPL license.</p></div>
          </form>

          <p className="mt-6 text-center text-sm text-slate-500">Already have a workspace? <Link href="/login" className="font-semibold text-indigo-700 hover:underline">Sign in</Link></p>
        </div>
      </section>
    </main>
  );
}
