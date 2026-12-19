'use client';

import { useRequireSession } from '@/hooks/useRequireSession';
import { OrganizationFormatting } from './app-shell';

/** Printable pages: the sign-in and formatting of the app, without its navigation. */
export function PrintShell({ children }: { children: React.ReactNode }) {
  const hasSession = useRequireSession();
  return (
    <main className="min-h-screen bg-slate-200 px-4 py-6 print:min-h-0">
      {hasSession
        ? <OrganizationFormatting>{children}</OrganizationFormatting>
        : <p role="status" className="text-center text-sm text-slate-600">Loading…</p>}
    </main>
  );
}
