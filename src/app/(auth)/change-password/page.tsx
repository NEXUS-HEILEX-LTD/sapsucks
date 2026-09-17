'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';

export default function ChangePasswordPage() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading, clearAuth } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [error, setError] = useState('');
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [recoveryError, setRecoveryError] = useState('');
  const [rotatedRecoveryCode, setRotatedRecoveryCode] = useState('');
  const [recoveryCodeCopied, setRecoveryCodeCopied] = useState(false);
  const [confirmedRecoverySaved, setConfirmedRecoverySaved] = useState(false);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.replace('/login');
  }, [isAuthenticated, isLoading, router]);

  const changePassword = trpc.auth.changePassword.useMutation({
    onSuccess: () => {
      clearAuth();
      router.replace('/login?passwordChanged=1');
    },
    onError: (failure) => setError(failure.message),
  });
  const logout = trpc.auth.logout.useMutation({
    onSettled: () => {
      clearAuth();
      router.replace('/login');
    },
  });
  const rotateRecoveryCode = trpc.auth.rotateOwnerRecoveryCode.useMutation({
    onSuccess: (data) => {
      setRecoveryPassword('');
      setRotatedRecoveryCode(data.recoveryCode);
      setRecoveryCodeCopied(false);
      setConfirmedRecoverySaved(false);
    },
    onError: (failure) => setRecoveryError(failure.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }
    if (
      newPassword.length < 12 ||
      !/[a-z]/.test(newPassword) ||
      !/[A-Z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword) ||
      !/[^A-Za-z0-9]/.test(newPassword)
    ) {
      setError(
        'Use at least 12 characters with uppercase, lowercase, number, and symbol.'
      );
      return;
    }
    changePassword.mutate({ currentPassword, newPassword });
  };

  const submitRecoveryRotation = (event: FormEvent) => {
    event.preventDefault();
    setRecoveryError('');
    rotateRecoveryCode.mutate({ currentPassword: recoveryPassword });
  };

  const copyRecoveryCode = async () => {
    try {
      await navigator.clipboard.writeText(rotatedRecoveryCode);
      setRecoveryCodeCopied(true);
    } catch {
      setRecoveryError(
        'Copy failed. Select the recovery code and save it manually.'
      );
    }
  };

  if (isLoading || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-300">
        Securing your account…
      </main>
    );
  }

  return (
    <main className="grid min-h-screen bg-slate-950 lg:grid-cols-[0.9fr_1.1fr]">
      <section className="relative hidden overflow-hidden border-r border-white/10 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_18%,rgba(99,102,241,0.4),transparent_38%),radial-gradient(circle_at_78%_78%,rgba(14,165,233,0.2),transparent_38%)]" />
        <Link href="/" className="relative flex items-center gap-3 self-start">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-400 to-violet-500 text-xs font-black">SS</span>
          <span className="font-bold">SAPSucks</span>
        </Link>
        <div className="relative max-w-lg">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-300">
            Account protection
          </p>
          <h1 className="mt-5 text-5xl font-black leading-tight tracking-[-0.04em]">
            Start with a password only you know.
          </h1>
          <p className="mt-6 text-lg leading-8 text-slate-300">
            Temporary credentials unlock only this security step. Your workspace
            becomes available after you choose a private password and sign in again.
          </p>
        </div>
        <p className="relative text-xs text-slate-500">
          All existing sessions are closed after the change
        </p>
      </section>

      <section className="flex items-center justify-center bg-slate-50 px-4 py-12 sm:px-8">
        <div className="w-full max-w-lg">
          <p className="erp-eyebrow">
            {user.mustChangePassword ? 'First sign-in' : 'Account security'}
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
            {user.mustChangePassword
              ? 'Replace your temporary password'
              : 'Change your password'}
          </h2>
          <p className="mt-3 text-sm leading-6 text-slate-500">
            Signed in as <span className="font-semibold text-slate-700">{user.email}</span>.
            You&apos;ll sign in again after this change.
          </p>

          <form
            onSubmit={submit}
            className="mt-8 space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
            aria-describedby={error ? 'password-error' : 'password-requirements'}
          >
            {error ? (
              <div
                id="password-error"
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
              >
                {error}
              </div>
            ) : null}
            <label className="block">
              <span className="erp-label">Current password</span>
              <input
                type={showPasswords ? 'text' : 'password'}
                autoComplete="current-password"
                required
                maxLength={128}
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                className="erp-input"
                autoFocus
              />
            </label>
            <label className="block">
              <span className="erp-label">New password</span>
              <input
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="erp-input"
              />
            </label>
            <label className="block">
              <span className="erp-label">Confirm new password</span>
              <input
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                className="erp-input"
              />
            </label>
            <div
              id="password-requirements"
              className="rounded-xl bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600"
            >
              Use 12 or more characters with uppercase, lowercase, number, and
              symbol characters. The new password cannot match the current one.
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={showPasswords}
                onChange={(event) => setShowPasswords(event.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
              />
              Show passwords
            </label>
            <button
              type="submit"
              disabled={changePassword.isPending}
              className="erp-button erp-button-primary w-full"
            >
              {changePassword.isPending ? 'Updating password…' : 'Update password'}
            </button>
          </form>

          {user.role === 'OWNER' && !user.mustChangePassword ? (
            <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
              <p className="erp-eyebrow">Owner recovery</p>
              <h3 className="mt-2 text-xl font-bold tracking-tight text-slate-950">
                {rotatedRecoveryCode
                  ? 'Save the new recovery code'
                  : 'Replace or establish a recovery code'}
              </h3>
              {rotatedRecoveryCode ? (
                <>
                  <p className="mt-3 text-sm leading-6 text-slate-600">
                    Any previous code is invalid. This code is shown once; your
                    current signed-in sessions remain active.
                  </p>
                  {recoveryError ? <div role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{recoveryError}</div> : null}
                  <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-5">
                    <code className="block select-all break-all rounded-xl border border-amber-200 bg-white px-4 py-4 font-mono text-sm font-semibold text-slate-950">
                      {rotatedRecoveryCode}
                    </code>
                    <button type="button" onClick={() => void copyRecoveryCode()} className="erp-button erp-button-secondary mt-4">
                      {recoveryCodeCopied ? 'Copied' : 'Copy recovery code'}
                    </button>
                  </div>
                  <label className="mt-5 flex items-start gap-3 rounded-xl border border-slate-200 p-4 text-sm text-slate-700">
                    <input type="checkbox" checked={confirmedRecoverySaved} onChange={(event) => setConfirmedRecoverySaved(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300" />
                    <span>I saved this code securely and understand it cannot be retrieved.</span>
                  </label>
                  <button type="button" disabled={!confirmedRecoverySaved} onClick={() => setRotatedRecoveryCode('')} className="erp-button erp-button-primary mt-5 w-full">
                    Done
                  </button>
                </>
              ) : (
                <>
                  <p className="mt-3 text-sm leading-6 text-slate-600">
                    Use this if a recovery code was lost or this organization
                    came from demo or legacy data. Your current password is
                    required, and any previous recovery code becomes invalid.
                  </p>
                  <form onSubmit={submitRecoveryRotation} className="mt-5 space-y-4">
                    {recoveryError ? <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{recoveryError}</div> : null}
                    <label className="block">
                      <span className="erp-label">Current password</span>
                      <input type="password" autoComplete="current-password" required maxLength={128} value={recoveryPassword} onChange={(event) => setRecoveryPassword(event.target.value)} className="erp-input" />
                    </label>
                    <button type="submit" disabled={rotateRecoveryCode.isPending} className="erp-button erp-button-secondary w-full">
                      {rotateRecoveryCode.isPending ? 'Generating code…' : 'Generate new recovery code'}
                    </button>
                  </form>
                </>
              )}
            </section>
          ) : null}

          <button
            type="button"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="mt-5 w-full text-center text-sm font-semibold text-slate-500 hover:text-slate-900"
          >
            {logout.isPending ? 'Signing out…' : 'Sign out instead'}
          </button>
        </div>
      </section>
    </main>
  );
}
