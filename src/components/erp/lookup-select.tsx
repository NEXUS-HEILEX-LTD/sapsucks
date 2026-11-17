'use client';

/* eslint-disable @typescript-eslint/no-explicit-any -- procedures are resolved from configured tRPC paths */

import { useEffect, useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { normalizeRows, resolvePath, totalPages, totalRows, valueAt } from './utils';

export const LOOKUP_PAGE_SIZE = 20;

export type LookupRow = Record<string, any>;

export interface LookupSelectProps {
  id: string;
  /** tRPC list procedure path, e.g. 'inventory.products.list'. It must accept page, pageSize, search and ids. */
  procedure: string;
  value: string;
  onChange: (value: string, row: LookupRow | null) => void;
  /** Human label of the field, used in placeholders and accessible names. */
  label: string;
  labelKey?: string;
  secondaryKey?: string;
  /** Extra server-side filters, for example { isActive: true } or { statuses: ['SENT'] }. */
  filters?: Record<string, unknown>;
  required?: boolean;
  disabled?: boolean;
  pageSize?: number;
  className?: string;
  /** Text of the empty option; defaults to "Select <label>". */
  emptyLabel?: string;
  /** Custom option text; overrides labelKey/secondaryKey. */
  optionLabel?: (row: LookupRow) => string;
}

export function lookupOptionLabel(row: LookupRow, labelKey = 'name', secondaryKey?: string): string {
  const primary = valueAt(row, labelKey) ?? row.id;
  const secondary = secondaryKey ? valueAt(row, secondaryKey) : undefined;
  return `${String(primary)}${secondary ? ` · ${String(secondary)}` : ''}`;
}

function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/**
 * A searchable, server-paged picker. The search box queries the list procedure on the server;
 * the select shows one page of matches, and the currently selected record is always shown,
 * even when it is not on the current page (it is resolved by id).
 */
export function LookupSelect({
  id,
  procedure: procedurePath,
  value,
  onChange,
  label,
  labelKey = 'name',
  secondaryKey,
  filters,
  required,
  disabled,
  pageSize = LOOKUP_PAGE_SIZE,
  className = '',
  emptyLabel,
  optionLabel,
}: LookupSelectProps) {
  const procedure = resolvePath(trpc, procedurePath) as any;
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const filterKey = JSON.stringify(filters ?? {});
  // The page resets whenever the search or the filters change.
  const pagingKey = `${term}|${filterKey}`;
  const [paging, setPaging] = useState({ key: pagingKey, page: 1 });
  const page = paging.key === pagingKey ? paging.page : 1;

  const input = useMemo(() => ({
    ...(JSON.parse(filterKey) as Record<string, unknown>),
    page,
    pageSize,
    ...(term ? { search: term } : {}),
  }), [filterKey, page, pageSize, term]);
  const query = procedure.useQuery(input, { retry: false, staleTime: 30_000, enabled: !disabled });
  const rows = normalizeRows(query.data);
  const pages = totalPages(query.data, 1);
  const total = totalRows(query.data, rows.length);
  const selectedOnPage = rows.find((row) => String(row.id) === value);
  const selectedQuery = procedure.useQuery(
    { ids: [value], page: 1, pageSize: 1 },
    { retry: false, staleTime: 60_000, enabled: Boolean(value) && !selectedOnPage && !disabled },
  );
  const selectedRow: LookupRow | undefined = selectedOnPage ?? normalizeRows(selectedQuery.data)[0];
  const options = selectedRow && !selectedOnPage ? [selectedRow, ...rows] : rows;
  const noun = label.toLowerCase();

  if (query.error) {
    return (
      <input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value, null)}
        required={required}
        disabled={disabled}
        placeholder={`${label} ID`}
        className={`erp-input ${className}`}
      />
    );
  }

  const goTo = (nextPage: number) => setPaging({ key: pagingKey, page: nextPage });

  return (
    <div className={`space-y-1.5 ${className}`}>
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={`Search ${noun}…`}
        aria-label={`Search ${noun}`}
        className="erp-input"
        disabled={disabled}
      />
      <select
        id={id}
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next, options.find((row) => String(row.id) === next) ?? null);
        }}
        required={required}
        className="erp-input"
        disabled={disabled || (query.isLoading && options.length === 0)}
      >
        <option value="">
          {query.isLoading
            ? 'Loading options…'
            : rows.length === 0 && term
              ? `No ${noun} matches “${term}”`
              : emptyLabel ?? `Select ${noun}`}
        </option>
        {options.map((row) => (
          <option key={String(row.id)} value={String(row.id)}>
            {optionLabel ? optionLabel(row) : lookupOptionLabel(row, labelKey, secondaryKey)}
          </option>
        ))}
      </select>
      {pages > 1 ? (
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>
            {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total.toLocaleString()}
          </span>
          <span className="flex gap-2">
            <button
              type="button"
              className="font-semibold text-indigo-700 hover:underline disabled:text-slate-400 disabled:no-underline"
              onClick={() => goTo(Math.max(1, page - 1))}
              disabled={page <= 1 || query.isFetching}
            >
              Previous
            </button>
            <button
              type="button"
              className="font-semibold text-indigo-700 hover:underline disabled:text-slate-400 disabled:no-underline"
              onClick={() => goTo(Math.min(pages, page + 1))}
              disabled={page >= pages || query.isFetching}
            >
              Next
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
