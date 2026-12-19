'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { formatDate, formatInstantDate, formatMoney, formatNumber, humanize, valueAt } from './utils';
import { describeAction, describeCode } from './labels';
import type { ColumnConfig } from './types';

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="erp-page-header">
      <div className="min-w-0">
        <p className="erp-eyebrow">{eyebrow}</p>
        <h1 className="erp-page-title">{title}</h1>
        <p className="erp-page-description">{description}</p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

export function PrimaryButton({
  children,
  onClick,
  type = 'button',
  disabled,
  className = '',
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: 'button' | 'submit';
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`erp-button erp-button-primary ${className}`}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  onClick,
  type = 'button',
  disabled,
  className = '',
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: 'button' | 'submit';
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`erp-button erp-button-secondary ${className}`}
    >
      {children}
    </button>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="font-semibold text-indigo-700 hover:text-indigo-900 hover:underline">
      {children}
    </Link>
  );
}

export function StatusBadge({ value }: { value: unknown }) {
  const raw = String(value ?? 'UNKNOWN');
  const normalized = raw.toUpperCase();
  const positive = ['ACTIVE', 'PAID', 'POSTED', 'RECEIVED', 'DELIVERED', 'APPROVED', 'ACCEPTED', 'ISSUED'];
  const warning = ['DRAFT', 'PENDING', 'PARTIAL', 'PROCESSING', 'SENT', 'OPEN'];
  const danger = ['INACTIVE', 'CANCELLED', 'VOIDED', 'REVERSED', 'OVERDUE', 'REJECTED'];
  const className = positive.includes(normalized)
    ? 'erp-status-positive'
    : warning.includes(normalized)
      ? 'erp-status-warning'
      : danger.includes(normalized)
        ? 'erp-status-danger'
        : 'erp-status-neutral';

  return <span className={`erp-status ${className}`}>{humanize(raw)}</span>;
}

function CellValue({ row, column }: { row: Record<string, any>; column: ColumnConfig }) {
  const value = valueAt(row, column.key);
  const secondary = column.note?.(row) ?? (column.secondaryKey ? valueAt(row, column.secondaryKey) : undefined);
  let display: ReactNode;

  switch (column.format) {
    case 'money':
      display = formatMoney(value, String(row.currency ?? 'USD'));
      break;
    case 'exactMoney':
      // A quantity times a cost, with 4 decimals each, has up to 8.
      display = formatMoney(value, String(row.currency ?? 'USD'), 8);
      break;
    case 'quantity':
      display = formatNumber(value, 4);
      break;
    case 'code':
      display = value ? describeCode(value) : '—';
      break;
    case 'action':
      display = value ? describeAction(value) : '—';
      break;
    case 'date':
      display = formatDate(value);
      break;
    case 'instantDate':
      display = formatInstantDate(value);
      break;
    case 'list':
      display = Array.isArray(value) && value.length ? value.join(', ') : '—';
      break;
    case 'datetime':
      display = formatDate(value, true);
      break;
    case 'status':
      display = <StatusBadge value={value} />;
      break;
    case 'boolean':
      display = <StatusBadge value={value ? 'Active' : 'Inactive'} />;
      break;
    default:
      display = value === null || value === undefined || value === '' ? '—' : String(value);
  }

  return (
    <div className={column.align === 'right' ? 'text-right' : ''}>
      <div className="font-medium text-slate-900">{display}</div>
      {secondary !== undefined && secondary !== null && secondary !== '' ? (
        <div className="mt-0.5 text-xs text-slate-500">{String(secondary)}</div>
      ) : null}
    </div>
  );
}

export function DataTable({
  columns,
  rows,
  onSelect,
  rowActions,
}: {
  columns: ColumnConfig[];
  rows: Record<string, any>[];
  onSelect?: (row: Record<string, any>) => void;
  rowActions?: (row: Record<string, any>) => ReactNode;
}) {
  return (
    // Positioned, so the screen-reader-only heading scrolls inside it instead of widening the page.
    <div className="relative overflow-x-auto">
      <table className="erp-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} className={column.align === 'right' ? 'text-right' : ''} scope="col">
                {column.label}
              </th>
            ))}
            {rowActions || onSelect ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={String(row.id ?? index)}>
              {columns.map((column) => (
                <td key={column.key}>
                  <CellValue row={row} column={column} />
                </td>
              ))}
              {rowActions || onSelect ? (
                <td className="w-px whitespace-nowrap text-right">
                  <div className="flex items-center justify-end gap-1">
                    {rowActions?.(row)}
                    {onSelect ? (
                      <button type="button" className="erp-table-action" onClick={() => onSelect(row)}>
                        View
                      </button>
                    ) : null}
                  </div>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LoadingTable({ columns = 5 }: { columns?: number }) {
  return (
    <div className="animate-pulse space-y-3 p-5" aria-label="Loading records">
      {Array.from({ length: 6 }).map((_, row) => (
        <div key={row} className="grid gap-4" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }).map((__, column) => (
            <div key={column} className="h-5 rounded bg-slate-100" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="px-6 py-16 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-lg font-bold text-indigo-700">
        +
      </div>
      <h2 className="text-base font-semibold text-slate-950">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-500">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="m-5 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4" role="alert">
      <p className="font-semibold text-amber-950">This workspace could not load</p>
      <p className="mt-1 text-sm leading-6 text-amber-800">{message}</p>
      {onRetry ? (
        <button type="button" className="mt-3 text-sm font-semibold text-amber-950 underline" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function MetricCard({
  label,
  value,
  detail,
  tone = 'indigo',
}: {
  label: string;
  value: ReactNode;
  detail?: string;
  tone?: 'indigo' | 'emerald' | 'amber' | 'sky';
}) {
  const tones = {
    indigo: 'from-indigo-500 to-violet-600',
    emerald: 'from-emerald-500 to-teal-600',
    amber: 'from-amber-500 to-orange-600',
    sky: 'from-sky-500 to-blue-600',
  };

  return (
    <article className="erp-card relative overflow-hidden p-5">
      <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${tones[tone]}`} />
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{label}</p>
      <p className="mt-3 text-2xl font-bold tracking-tight text-slate-950">{value}</p>
      {detail ? <p className="mt-2 text-xs text-slate-500">{detail}</p> : null}
    </article>
  );
}

