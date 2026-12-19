import Link from 'next/link';
import { registrationMode, type RegistrationMode } from '@/core/auth/registration-mode';
import { SOURCE_CODE_URL } from '@/shared/source-code';

// REGISTRATION_MODE is read for every request; the build does not know it.
export const dynamic = 'force-dynamic';

const capabilities = [
  ['Sales', 'Move from customer and quote to order, invoice, and payment without losing context.'],
  ['Inventory', 'See live stock by warehouse, trace movements, and keep fulfillment promises realistic.'],
  ['Purchasing', 'Coordinate vendors, purchase orders, receipts, and bills in one operational flow.'],
  ['Finance', 'Run the ledger, receivables, payables, cash activity, and financial reporting together.'],
];

/** The closing section only asks visitors to do what the site lets them do. */
const closing: Record<RegistrationMode, { title: string; text: string; href: string; action: string }> = {
  open: {
    title: 'Ready for a calmer way to run operations?',
    text: 'Create an organization, invite the team, and bring every core workflow into one accountable workspace.',
    href: '/register',
    action: 'Start your workspace',
  },
  invite: {
    title: 'Have an invite code?',
    text: 'Create your organization with it, add the team, and bring every core workflow into one accountable workspace.',
    href: '/register',
    action: 'Use your invite code',
  },
  closed: {
    title: 'Already part of the team?',
    text: 'New organizations cannot be created here right now. If yours uses this site, ask its administrator to add you.',
    href: '/login',
    action: 'Sign in',
  },
};

const heroPrimary = 'rounded-xl bg-indigo-500 px-6 py-3.5 text-sm font-bold text-white shadow-xl shadow-indigo-950/40 transition hover:bg-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300';
const heroSecondary = 'rounded-xl border border-white/15 bg-white/5 px-6 py-3.5 text-sm font-bold text-white transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300';

export default function HomePage() {
  const mode = registrationMode();
  return (
    <div className="min-h-screen overflow-hidden bg-slate-950 text-white">
      <a href="#main" className="sr-only z-50 rounded bg-white px-4 py-2 text-slate-950 focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to content</a>
      <header className="relative z-10 border-b border-white/10">
        <nav className="mx-auto flex h-18 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8" aria-label="Primary navigation">
          <Link href="/" className="flex items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-400 to-violet-500 text-xs font-black shadow-lg shadow-indigo-950">SS</span>
            <span className="font-bold tracking-tight">SAPSucks</span>
          </Link>
          <div className="flex items-center gap-2">
            <Link href="/login" className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-300 transition hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">Sign in</Link>
            {mode === 'closed' ? null : (
              <Link href="/register" className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-slate-950 shadow-sm transition hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">{mode === 'invite' ? 'Use an invite' : 'Start free'}</Link>
            )}
          </div>
        </nav>
      </header>

      <main id="main">
        <section className="relative">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_20%,rgba(99,102,241,0.26),transparent_34%),radial-gradient(circle_at_80%_10%,rgba(14,165,233,0.18),transparent_30%)]" />
          <div className="relative mx-auto grid max-w-7xl gap-14 px-4 py-20 sm:px-6 sm:py-28 lg:grid-cols-[1.15fr_0.85fr] lg:items-center lg:px-8 lg:py-32">
            <div>
              <p className="inline-flex rounded-full border border-indigo-300/20 bg-indigo-400/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em] text-indigo-200">Open-source business operating system</p>
              <h1 className="mt-6 max-w-4xl text-5xl font-black leading-[1.03] tracking-[-0.045em] sm:text-6xl lg:text-7xl">
                Run the whole business.<br /><span className="bg-gradient-to-r from-indigo-300 via-sky-300 to-emerald-300 bg-clip-text text-transparent">Skip the ERP misery.</span>
              </h1>
              <p className="mt-7 max-w-2xl text-lg leading-8 text-slate-300 sm:text-xl">Sales, inventory, purchasing, and finance share one reliable source of truth—without an enterprise price tag or a year-long rollout.</p>
              <div className="mt-9 flex flex-wrap gap-3">
                {mode === 'open' ? <Link href="/register" className={heroPrimary}>Create your workspace</Link> : null}
                <Link href="/login" className={mode === 'open' ? heroSecondary : heroPrimary}>Open dashboard</Link>
                {mode === 'invite' ? <Link href="/register" className={heroSecondary}>Use an invite code</Link> : null}
              </div>
              <p className="mt-5 text-xs font-medium text-slate-500">AGPL licensed · PostgreSQL backed · Built for growing teams</p>
            </div>

            <div className="relative mx-auto w-full max-w-xl">
              <div className="absolute -inset-4 rounded-[2rem] bg-gradient-to-br from-indigo-500/20 to-sky-500/5 blur-2xl" />
              <div className="relative rounded-[1.75rem] border border-white/10 bg-white/[0.07] p-3 shadow-2xl backdrop-blur-xl">
                <div className="rounded-2xl border border-white/10 bg-slate-900/90 p-5">
                  <div className="flex items-center justify-between">
                    <div><p className="text-xs font-semibold text-slate-400">Business overview</p><p className="mt-1 text-lg font-bold">Everything that needs attention</p></div>
                    <span className="rounded-full bg-emerald-400/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-300">Example</span>
                  </div>
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    {[['Net sales', '$248,420'], ['Open orders', '38'], ['Receivables', '$42,810'], ['Stock health', '96%']].map(([label, value], index) => (
                      <div key={label} className="rounded-xl border border-white/8 bg-white/[0.04] p-4"><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p><p className={`mt-2 text-xl font-bold ${index === 3 ? 'text-emerald-300' : 'text-white'}`}>{value}</p></div>
                    ))}
                  </div>
                  <div className="mt-3 rounded-xl border border-white/8 bg-white/[0.04] p-4">
                    <div className="flex justify-between text-xs"><span className="font-semibold">Order fulfillment</span><span className="text-slate-400">This week</span></div>
                    <div className="mt-4 flex h-20 items-end gap-2" aria-hidden="true">{[32, 54, 42, 68, 58, 78, 86, 72, 92, 82].map((height, index) => <span key={index} className="flex-1 rounded-t bg-gradient-to-t from-indigo-600 to-sky-400" style={{ height: `${height}%` }} />)}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="border-y border-white/10 bg-white/[0.025]">
          <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
            <div className="max-w-2xl"><p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-300">One connected system</p><h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">No more reconciling disconnected tools.</h2><p className="mt-4 leading-7 text-slate-400">Each workflow updates the next, so teams can make decisions from the same operating picture.</p></div>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {capabilities.map(([title, description], index) => (
                <article key={title} className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 transition hover:border-indigo-300/30 hover:bg-white/[0.06]">
                  <span className="text-xs font-black text-indigo-300">0{index + 1}</span>
                  <h3 className="mt-4 text-lg font-bold">{title}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-400">{description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-4 py-20 text-center sm:px-6 lg:px-8">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">{closing[mode].title}</h2>
          <p className="mx-auto mt-4 max-w-xl leading-7 text-slate-400">{closing[mode].text}</p>
          <Link href={closing[mode].href} className="mt-8 inline-flex rounded-xl bg-white px-6 py-3.5 text-sm font-bold text-slate-950 transition hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">{closing[mode].action}</Link>
        </section>
      </main>

      <footer className="border-t border-white/10 px-4 py-8 text-center text-xs text-slate-500">SAPSucks · Open source under the AGPL-3.0 license · <a href={SOURCE_CODE_URL} className="underline hover:text-slate-300">Source code</a></footer>
    </div>
  );
}
