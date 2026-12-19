import Link from 'next/link';

export function SignUpClosed() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12 sm:px-8">
      <section className="w-full max-w-lg rounded-3xl border border-white/10 bg-white p-6 shadow-2xl sm:p-10">
        <Link href="/" className="flex items-center gap-3 text-slate-950">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-xs font-black text-white">SS</span>
          <span className="font-bold">SAPSucks</span>
        </Link>
        <p className="erp-eyebrow mt-9">New organizations</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">Sign-up is closed</h1>
        <p className="mt-4 text-sm leading-6 text-slate-600">
          New organizations cannot be created on this site right now.
        </p>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-600">
          <li>If your organization already uses this site, ask its administrator to add you as a user.</li>
          <li>To start a new organization, ask whoever runs this site to open sign-up.</li>
        </ul>
        <Link href="/login" className="erp-button erp-button-primary mt-7 w-full">Sign in</Link>
      </section>
    </main>
  );
}
