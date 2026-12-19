'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import type { RegistrationMode } from '@/core/auth/registration-mode';

export function LoginForm({ registration }: { registration: RegistrationMode }) {
  const router = useRouter();
  const { setAuth } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const parameters = new URLSearchParams(window.location.search);
    const message = parameters.get('recovered') === '1'
      ? 'Owner password recovered. Sign in with your new password.'
      : parameters.get('passwordChanged') === '1'
        ? 'Password updated. Sign in again with your new password.'
        : parameters.get('closed') === '1'
          ? 'Your organization is closed and everyone is signed out. Whoever runs this site can reopen it.'
          : '';
    if (message) {
      const timeout = window.setTimeout(
        () => setNotice(message),
        0
      );
      return () => window.clearTimeout(timeout);
    }
  }, []);

  const loginMutation = trpc.auth.login.useMutation({
    onSuccess: (data) => {
      setAuth(data);
      router.replace(
        data.user.mustChangePassword ? '/change-password' : '/dashboard'
      );
    },
    onError: (failure) => setError(failure.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');
    loginMutation.mutate({ email: email.trim(), password });
  };

  return (
    <main className="grid min-h-screen bg-slate-950 lg:grid-cols-[1fr_1.05fr]">
      <section className="relative hidden overflow-hidden border-r border-white/10 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_15%,rgba(99,102,241,0.35),transparent_36%),radial-gradient(circle_at_70%_80%,rgba(14,165,233,0.2),transparent_35%)]" />
        <Link href="/" className="relative flex items-center gap-3 self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-400 to-violet-500 text-xs font-black">SS</span>
          <span className="font-bold">SAPSucks</span>
        </Link>
        <div className="relative max-w-xl">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-300">Your business, connected</p>
          <h1 className="mt-5 text-5xl font-black leading-tight tracking-[-0.04em]">Pick up exactly where the team left off.</h1>
          <p className="mt-6 max-w-lg text-lg leading-8 text-slate-300">Live orders, warehouse activity, payables, and financial reports are waiting in one accountable workspace.</p>
        </div>
        <p className="relative text-xs text-slate-500">Secure organization-isolated access</p>
      </section>

      <section className="flex items-center justify-center bg-slate-50 px-4 py-12 sm:px-8">
        <div className="w-full max-w-md">
          <Link href="/" className="mb-10 flex items-center gap-3 text-slate-950 lg:hidden"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-xs font-black text-white">SS</span><span className="font-bold">SAPSucks</span></Link>
          <p className="erp-eyebrow">Welcome back</p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">Sign in to your workspace</h2>
          <p className="mt-3 text-sm leading-6 text-slate-500">Use the email and password associated with your organization.</p>

          <form onSubmit={submit} className="mt-8 space-y-5" aria-describedby={error ? 'login-error' : undefined}>
            {notice ? <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div> : null}
            {error ? <div id="login-error" role="alert" aria-live="assertive" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
            <label className="block"><span className="erp-label">Email address</span><input id="email" type="email" autoComplete="email" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} className="erp-input" placeholder="you@company.com" /></label>
            <label className="block">
              <span className="flex items-center justify-between gap-4"><span className="erp-label">Password</span><Link href="/recover-account" className="mb-1.5 text-xs font-semibold text-indigo-700 hover:underline">Use owner recovery code</Link></span>
              <span className="relative block"><input id="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} className="erp-input pr-20" /><button type="button" onClick={() => setShowPassword((shown) => !shown)} className="absolute inset-y-0 right-2 my-auto h-8 rounded-lg px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{showPassword ? 'Hide' : 'Show'}</button></span>
            </label>
            <button type="submit" disabled={loginMutation.isPending} className="erp-button erp-button-primary w-full">{loginMutation.isPending ? 'Signing in…' : 'Sign in'}</button>
          </form>

          {registration === 'closed' ? null : (
            <p className="mt-7 text-center text-sm text-slate-500">{registration === 'invite' ? 'Have an invite code?' : 'New to SAPSucks?'} <Link href="/register" className="font-semibold text-indigo-700 hover:underline">Create an organization</Link></p>
          )}
        </div>
      </section>
    </main>
  );
}
