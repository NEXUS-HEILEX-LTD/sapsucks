'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { hasPermission } from '@/core/permissions';
import { ErrorState, MetricCard, PageHeader, StatusBadge } from './page-primitives';
import { formatDate, formatMoney, formatNumber, normalizeRows, resolvePath, valueAt } from './utils';

function firstValue(source: unknown, paths: string[], fallback: unknown = 0): unknown {
  for (const path of paths) {
    const value = valueAt(source, path);
    if (value !== undefined && value !== null) return value;
  }
  return fallback;
}

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function DashboardPage() {
  const { user } = useAuth();
  const { currency } = useOrganizationPreferences();
  const can = (permission: string) => hasPermission(user?.permissions ?? [], permission);
  const defaultFrom = useMemo(() => {
    const date = new Date();
    date.setDate(date.getDate() - 30);
    return isoDate(date);
  }, []);
  const [fromDate, setFromDate] = useState(defaultFrom);
  const [toDate, setToDate] = useState(isoDate(new Date()));
  const summaryProcedure = resolvePath(trpc, 'dashboard.summary') as any;
  const activityProcedure = resolvePath(trpc, 'dashboard.activity') as any;
  const summary = summaryProcedure.useQuery(
    { fromDate: fromDate ? new Date(`${fromDate}T00:00:00`) : undefined, toDate: toDate ? new Date(`${toDate}T23:59:59`) : undefined },
    { retry: false },
  );
  const canReadAudit = can('audit.read');
  const activity = activityProcedure.useQuery({ limit: 8 }, { retry: false, enabled: canReadAudit });
  const activities = normalizeRows(activity.data);

  const metrics = [
    {
      label: 'Net sales',
      value: formatMoney(firstValue(summary.data, ['netSales', 'totalSales', 'sales.total', 'revenue']), currency),
      detail: 'Recognized in the selected period',
      tone: 'indigo' as const,
      permission: 'sales.invoices.read',
    },
    {
      label: 'Sales orders',
      value: formatNumber(firstValue(summary.data, ['orderCount', 'orders', 'sales.orders'])),
      detail: `${formatNumber(firstValue(summary.data, ['openOrderCount', 'openOrders'], 0))} currently open`,
      tone: 'sky' as const,
      permission: 'sales.orders.read',
    },
    {
      label: 'Receivables',
      value: formatMoney(firstValue(summary.data, ['openReceivables', 'receivables', 'accountsReceivable', 'ar.balance']), currency),
      detail: `${formatMoney(firstValue(summary.data, ['overdueReceivables', 'ar.overdue'], 0), currency)} overdue`,
      tone: 'amber' as const,
      permission: 'finance.receivables.read',
    },
    {
      label: 'Inventory value',
      value: formatMoney(firstValue(summary.data, ['inventoryValue', 'inventory.value']), currency),
      detail: `${formatNumber(firstValue(summary.data, ['lowStockCount', 'inventory.lowStock'], 0))} products at or below reorder level`,
      tone: 'emerald' as const,
      permission: 'inventory.stock.read',
    },
  ].filter((metric) => can(metric.permission));

  const workQueues = [
    { label: 'Quotes awaiting response', value: firstValue(summary.data, ['quotesAwaitingResponse', 'openQuotes'], 0), href: '/sales/quotes', permission: 'sales.quotes.read' },
    { label: 'Orders to fulfill', value: firstValue(summary.data, ['ordersToFulfill', 'openOrderCount'], 0), href: '/sales/orders', permission: 'sales.orders.read' },
    { label: 'Purchase orders due', value: firstValue(summary.data, ['pendingPurchaseOrders', 'purchaseOrdersDue', 'openPurchaseOrders'], 0), href: '/purchasing/purchase-orders', permission: 'purchasing.purchase-orders.read' },
    { label: 'Bills due soon', value: firstValue(summary.data, ['billsDueSoon'], 0), href: '/finance/payables', permission: 'finance.payables.read' },
  ].filter((item) => can(item.permission));
  const quickCreate = [
    ['New customer', '/sales/customers?new=1', 'sales.customers.create'],
    ['New sales order', '/sales/orders?new=1', 'sales.orders.create'],
    ['New product', '/inventory/products?new=1', 'inventory.products.create'],
    ['New purchase order', '/purchasing/purchase-orders?new=1', 'purchasing.purchase-orders.create'],
    ['Receive goods', '/purchasing/receipts?new=1', 'purchasing.receipts.create'],
    ['New journal', '/finance/journals?new=1', 'finance.journals.create'],
  ].filter(([, , permission]) => can(permission));

  return (
    <>
      <PageHeader
        eyebrow="Business overview"
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${user?.name?.split(' ')[0] ?? 'there'}`}
        description="A live view of sales, cash, purchasing, and inventory activity across your organization."
        actions={(
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
            <label className="sr-only" htmlFor="dashboard-from">From date</label>
            <input id="dashboard-from" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} className="rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            <span className="text-xs text-slate-400">to</span>
            <label className="sr-only" htmlFor="dashboard-to">To date</label>
            <input id="dashboard-to" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} className="rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
        )}
      />

      {summary.error ? (
        <div className="mb-5 rounded-2xl border border-amber-200 bg-white">
          <ErrorState message="Live dashboard metrics are temporarily unavailable. The operational shortcuts below remain available." onRetry={() => summary.refetch()} />
        </div>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Key business metrics">
        {metrics.map((metric) => (
          <MetricCard
            key={metric.label}
            label={metric.label}
            value={summary.isLoading ? <span className="inline-block h-7 w-28 animate-pulse rounded bg-slate-100" /> : metric.value}
            detail={metric.detail}
            tone={metric.tone}
          />
        ))}
      </section>

      <section className="mt-5 grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <article className="erp-card overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-semibold text-slate-950">Today&apos;s work queue</h2>
              <p className="mt-0.5 text-xs text-slate-500">Items that may need attention next</p>
            </div>
            <StatusBadge value="Live" />
          </div>
          <div className="grid sm:grid-cols-2">
            {workQueues.map((item, index) => (
              <Link
                key={item.label}
                href={item.href}
                className={`group flex items-center justify-between gap-4 p-5 transition hover:bg-indigo-50/60 ${index < 2 ? 'border-b border-slate-100' : ''} ${index % 2 === 0 ? 'sm:border-r sm:border-slate-100' : ''}`}
              >
                <div>
                  <p className="text-sm font-semibold text-slate-900 group-hover:text-indigo-900">{item.label}</p>
                  <p className="mt-1 text-xs text-slate-500">Open workspace</p>
                </div>
                <span className="text-2xl font-bold tabular-nums text-slate-950">{summary.isLoading ? '—' : formatNumber(item.value, 0)}</span>
              </Link>
            ))}
          </div>
        </article>

        <article className="erp-card overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-semibold text-slate-950">Quick create</h2>
            <p className="mt-0.5 text-xs text-slate-500">Start a common workflow</p>
          </div>
          <div className="grid grid-cols-2 gap-2 p-3">
            {quickCreate.map(([label, href], index) => (
              <Link
                key={href}
                href={href}
                className={`rounded-xl border px-3 py-3 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${index === 0 ? 'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'}`}
              >
                {label}
              </Link>
            ))}
          </div>
        </article>
      </section>

      <section className="mt-5 erp-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-semibold text-slate-950">Recent activity</h2>
            <p className="mt-0.5 text-xs text-slate-500">Latest changes across the workspace</p>
          </div>
          {canReadAudit ? <Link href="/administration/audit" className="text-sm font-semibold text-indigo-700 hover:underline">View audit log</Link> : null}
        </div>
        {!canReadAudit ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">Audit activity is available to authorized administrators.</div>
        ) : activity.isLoading ? (
          <div className="space-y-3 p-5">{Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-12 animate-pulse rounded-xl bg-slate-100" />)}</div>
        ) : activity.error ? (
          <ErrorState message="Recent activity is temporarily unavailable." onRetry={() => activity.refetch()} />
        ) : activities.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">Activity will appear here as your team works.</div>
        ) : (
          <ol className="divide-y divide-slate-100">
            {activities.map((item, index) => (
              <li key={String(item.id ?? index)} className="flex items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{String(item.description ?? item.action ?? 'Record updated')}</p>
                  <p className="mt-1 truncate text-xs text-slate-500">{String(item.user?.name ?? item.actorName ?? 'System')} · {String(item.entityType ?? item.module ?? 'Workspace')}</p>
                </div>
                <time className="shrink-0 text-xs text-slate-500">{formatDate(item.timestamp ?? item.createdAt, true)}</time>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
