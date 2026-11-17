export function resolvePath(source: unknown, path: string): any {
  return path.split('.').reduce((value: any, segment) => value?.[segment], source as any);
}

export function valueAt(source: unknown, path: string): unknown {
  if (!source || !path) return undefined;
  return path.split('.').reduce((value: any, segment) => value?.[segment], source as any);
}

export function normalizeRows(value: unknown): Record<string, any>[] {
  if (Array.isArray(value)) return value as Record<string, any>[];
  if (!value || typeof value !== 'object') return [];

  const record = value as Record<string, unknown>;
  if (Array.isArray(record.data)) return record.data as Record<string, any>[];
  if (Array.isArray(record.items)) return record.items as Record<string, any>[];
  if (Array.isArray(record.results)) return record.results as Record<string, any>[];

  const firstArray = Object.values(record).find(Array.isArray);
  return Array.isArray(firstArray) ? (firstArray as Record<string, any>[]) : [];
}

export function totalRows(value: unknown, fallback: number): number {
  if (!value || typeof value !== 'object') return fallback;
  const record = value as Record<string, unknown>;
  const total = record.total ?? record.count;
  return typeof total === 'number' ? total : fallback;
}

export function totalPages(value: unknown, fallback = 1): number {
  if (!value || typeof value !== 'object') return fallback;
  const pages = (value as Record<string, unknown>).totalPages;
  return typeof pages === 'number' ? Math.max(1, pages) : fallback;
}

export function formatMoney(value: unknown, currency = 'USD'): string {
  const numeric = Number(value ?? 0);
  if (!Number.isFinite(numeric)) return '—';
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(numeric);
  } catch {
    return `${currency} ${numeric.toFixed(2)}`;
  }
}

export function formatNumber(value: unknown, maximumFractionDigits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits }).format(numeric);
}

export function formatDate(value: unknown, includeTime = false): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, includeTime
    ? { dateStyle: 'medium', timeStyle: 'short' }
    : { dateStyle: 'medium' }).format(date);
}

export function humanize(value: string): string {
  return value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function initials(name?: string | null): string {
  if (!name) return 'U';
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');
}

