'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { useRequireSession } from '@/hooks/useRequireSession';
import { hasPermission } from '@/core/permissions';
import { importKinds } from '@/modules/imports/kinds';
import { SOURCE_CODE_URL } from '@/shared/source-code';
import { configureFormatting, initials } from './utils';

interface NavItem {
  label: string;
  href: string;
  /** Needed to see the item; of several, any one. */
  permission: string | string[];
  badge?: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const navigation: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ label: 'Dashboard', href: '/dashboard', permission: 'dashboard.read' }],
  },
  {
    label: 'Sales',
    items: [
      { label: 'Customers', href: '/sales/customers', permission: 'sales.customers.read' },
      { label: 'Quotes', href: '/sales/quotes', permission: 'sales.quotes.read' },
      { label: 'Orders', href: '/sales/orders', permission: 'sales.orders.read' },
      { label: 'Invoices', href: '/sales/invoices', permission: 'sales.invoices.read' },
      { label: 'Credit notes', href: '/sales/credit-notes', permission: 'sales.invoices.read' },
      { label: 'Pricing', href: '/sales/pricing', permission: 'sales.pricing.read' },
    ],
  },
  {
    label: 'Inventory',
    items: [
      { label: 'Products', href: '/inventory/products', permission: 'inventory.products.read' },
      { label: 'Warehouses', href: '/inventory/warehouses', permission: 'inventory.warehouses.read' },
      { label: 'Stock overview', href: '/inventory/stock', permission: 'inventory.stock.read' },
      { label: 'Adjustments', href: '/inventory/adjustments', permission: 'inventory.adjustments.read' },
    ],
  },
  {
    label: 'Purchasing',
    items: [
      { label: 'Vendors', href: '/purchasing/vendors', permission: 'purchasing.vendors.read' },
      { label: 'Purchase orders', href: '/purchasing/purchase-orders', permission: 'purchasing.purchase-orders.read' },
      { label: 'Receipts', href: '/purchasing/receipts', permission: 'purchasing.receipts.read' },
      { label: 'Bills', href: '/purchasing/bills', permission: 'purchasing.bills.read' },
    ],
  },
  {
    label: 'Finance',
    items: [
      { label: 'Chart of accounts', href: '/finance/accounts', permission: 'finance.accounts.read' },
      { label: 'Journal entries', href: '/finance/journals', permission: 'finance.journals.read' },
      { label: 'Receivables', href: '/finance/receivables', permission: 'finance.receivables.read' },
      { label: 'Payables', href: '/finance/payables', permission: 'finance.payables.read' },
      { label: 'Payments', href: '/finance/payments', permission: 'finance.payments.read' },
      { label: 'Reports', href: '/finance/reports', permission: 'finance.reports.read' },
      { label: 'Opening balances', href: '/finance/opening-balances', permission: 'finance.opening-balances.read' },
      { label: 'Close the books', href: '/finance/close-books', permission: 'finance.books.read' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { label: 'Users', href: '/administration/users', permission: 'users.read' },
      { label: 'Organization', href: '/administration/organization', permission: 'settings.read' },
      { label: 'Import', href: '/administration/import', permission: Object.values(importKinds).map((kind) => kind.permission) },
      { label: 'Audit log', href: '/administration/audit', permission: 'audit.read' },
    ],
  },
];

function ShellSkeleton() {
  return (
    <div className="flex min-h-screen bg-slate-50" aria-label="Loading workspace">
      <div className="hidden w-64 bg-slate-950 lg:block" />
      <div className="flex-1 p-8">
        <div className="h-8 w-48 animate-pulse rounded bg-slate-200" />
        <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="h-32 animate-pulse rounded-2xl bg-white shadow-sm" />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Renders pages only once the organization's locale and time zone are known, so every number and
 * date is formatted with them; pages remount if the settings change.
 */
export function OrganizationFormatting({ children }: { children: React.ReactNode }) {
  const { locale, timezone, isLoading } = useOrganizationPreferences();
  if (isLoading) {
    return <div className="h-8 w-48 animate-pulse rounded bg-slate-200" aria-label="Loading workspace settings" />;
  }
  configureFormatting({ locale, timeZone: timezone });
  return <Fragment key={`${locale}|${timezone}`}>{children}</Fragment>;
}

/** The menu is longer than most screens: show where the user is in it. */
function scrollIntoMenu(link: HTMLAnchorElement | null) {
  link?.scrollIntoView?.({ block: 'nearest' });
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, clearAuth } = useAuth();
  const hasSession = useRequireSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  const logoutMutation = trpc.auth.logout.useMutation({
    onSettled: () => {
      clearAuth();
      router.replace('/login');
    },
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- route changes close transient navigation state
    setMobileOpen(false);
    setAccountOpen(false);
  }, [pathname]);

  const visibleNavigation = useMemo(() => {
    const permissions = user?.permissions ?? [];
    return navigation
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => [item.permission].flat().some((permission) => hasPermission(permissions, permission))),
      }))
      .filter((group) => group.items.length > 0);
  }, [user?.permissions]);

  if (!hasSession) return <ShellSkeleton />;

  const sidebar = (
    <>
      <div className="flex h-16 items-center border-b border-white/10 px-5">
        <Link href="/dashboard" className="flex items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-400 to-violet-500 text-sm font-black text-white shadow-lg shadow-indigo-950/30">
            SS
          </span>
          <span>
            <span className="block text-sm font-bold tracking-tight text-white">SAPSucks</span>
            <span className="block text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">Business OS</span>
          </span>
        </Link>
      </div>

      <nav className="erp-sidebar-nav" aria-label="Main navigation">
        {visibleNavigation.map((group) => (
          <div key={group.label} className="mb-5">
            <p className="px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">{group.label}</p>
            <div className="mt-2 space-y-0.5">
              {group.items.map((item) => {
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    ref={active ? scrollIntoMenu : undefined}
                    className={`erp-sidebar-link ${active ? 'erp-sidebar-link-active' : ''}`}
                  >
                    <span>{item.label}</span>
                    {item.badge ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px]">{item.badge}</span> : null}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/10 p-4">
        <div className="rounded-xl bg-white/5 px-3 py-3">
          <p className="truncate text-xs font-semibold text-slate-200">{user?.email}</p>
          <p className="mt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
            {(user?.role ?? 'Viewer').replaceAll('_', ' ')}
          </p>
        </div>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col bg-slate-950 lg:flex">{sidebar}</aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative flex h-full w-[min(86vw,20rem)] flex-col bg-slate-950 shadow-2xl">{sidebar}</aside>
        </div>
      ) : null}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="erp-icon-button lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              Menu
            </button>
            <div className="hidden items-center gap-2 text-sm text-slate-500 sm:flex">
              <span className="font-medium">Workspace</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-800">
                {pathname.split('/').filter(Boolean).map((part) => part.replaceAll('-', ' ')).at(-1) ?? 'Dashboard'}
              </span>
            </div>
          </div>

          <div className="relative flex items-center gap-2">
            <button
              type="button"
              className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-left transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              onClick={() => setAccountOpen((open) => !open)}
              aria-expanded={accountOpen}
              aria-haspopup="menu"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-100 text-xs font-bold text-indigo-800">
                {initials(user?.name ?? user?.email)}
              </span>
              <span className="hidden max-w-36 sm:block">
                <span className="block truncate text-xs font-semibold text-slate-900">{user?.name ?? 'Account'}</span>
                <span className="block truncate text-[10px] text-slate-500">{user?.email}</span>
              </span>
            </button>

            {accountOpen ? (
              <div className="absolute right-0 top-12 w-60 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl" role="menu">
                <div className="border-b border-slate-100 px-3 py-2 sm:hidden">
                  <p className="truncate text-sm font-semibold">{user?.email}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{user?.role.replaceAll('_', ' ')}</p>
                </div>
                {hasPermission(user?.permissions ?? [], 'settings.read') ? (
                  <Link href="/administration/organization" className="erp-account-link" role="menuitem">
                    Organization settings
                  </Link>
                ) : null}
                <Link href="/change-password" className="erp-account-link" role="menuitem">
                  Change password
                </Link>
                <a href={SOURCE_CODE_URL} className="erp-account-link" role="menuitem" target="_blank" rel="noreferrer">
                  Source code
                </a>
                <button
                  type="button"
                  role="menuitem"
                  className="erp-account-link w-full text-left text-rose-700"
                  disabled={logoutMutation.isPending}
                  onClick={() => logoutMutation.mutate()}
                >
                  {logoutMutation.isPending ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            ) : null}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <OrganizationFormatting>{children}</OrganizationFormatting>
        </main>
      </div>
    </div>
  );
}
