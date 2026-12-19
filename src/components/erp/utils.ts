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

/*
 * Formatting follows the organization's locale and time zone (Organization settings). The app
 * shell calls configureFormatting() with them before any page renders.
 *
 * Two kinds of dates are shown differently:
 * - calendar dates (due, valid-until, issue, journal and payment dates) are stored as UTC midnight
 *   of the chosen day and shown as that day everywhere;
 * - instants (created, posted, login and audit times) are shown in the organization's time zone.
 */
let formatPreferences: { locale?: string; timeZone?: string } = {};

function supportedLocale(locale?: string): string | undefined {
  if (!locale) return undefined;
  try {
    return Intl.NumberFormat.supportedLocalesOf([locale]).length ? locale : undefined;
  } catch {
    return undefined;
  }
}

function supportedTimeZone(timeZone?: string): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

export function configureFormatting(preferences: { locale?: string; timeZone?: string }): void {
  formatPreferences = {
    locale: supportedLocale(preferences.locale),
    timeZone: supportedTimeZone(preferences.timeZone),
  };
}

export function formattingPreferences(): { locale?: string; timeZone?: string } {
  return formatPreferences;
}

/** Amounts show cents; unit prices pass 4 decimals, so quantity x price visibly gives the total. */
export function formatMoney(value: unknown, currency = 'USD', maximumFractionDigits = 2): string {
  const numeric = Number(value ?? 0);
  if (!Number.isFinite(numeric)) return '—';
  try {
    return new Intl.NumberFormat(formatPreferences.locale, {
      style: 'currency',
      currency,
      maximumFractionDigits,
    }).format(numeric);
  } catch {
    return `${currency} ${numeric.toFixed(2)}`;
  }
}

export function formatNumber(value: unknown, maximumFractionDigits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return new Intl.NumberFormat(formatPreferences.locale, { maximumFractionDigits }).format(numeric);
}

/** A rate stored in percent (8.875 for 8.875%), with up to its 4 decimals. */
export function formatPercent(value: unknown): string {
  const numeric = Number(value ?? 0);
  if (!Number.isFinite(numeric)) return '—';
  return new Intl.NumberFormat(formatPreferences.locale, { style: 'percent', maximumFractionDigits: 4 }).format(numeric / 100);
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Without a time: a calendar date, shown as its UTC day. With a time: an instant, shown in the
 * organization's time zone.
 */
export function formatDate(value: unknown, includeTime = false): string {
  const date = toDate(value);
  if (!date) return '—';
  return new Intl.DateTimeFormat(formatPreferences.locale, includeTime
    ? { dateStyle: 'medium', timeStyle: 'short', timeZone: formatPreferences.timeZone }
    : { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

/** The day of an instant (such as createdAt) in the organization's time zone. */
export function formatInstantDate(value: unknown): string {
  const date = toDate(value);
  if (!date) return '—';
  return new Intl.DateTimeFormat(formatPreferences.locale, {
    dateStyle: 'medium',
    timeZone: formatPreferences.timeZone,
  }).format(date);
}

/** Today's calendar date (YYYY-MM-DD) in the organization's time zone. */
export function todayIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: formatPreferences.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const date = calendarDate(isoDate);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Adds calendar months, keeping the day within the target month (31 Mar - 1 month = 28/29 Feb). */
export function addMonthsIso(isoDate: string, months: number): string {
  const date = calendarDate(isoDate);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return target.toISOString().slice(0, 10);
}

/** The first day (YYYY-MM-DD) of the fiscal year containing a calendar date. */
export function fiscalYearStartIso(isoDate: string, startMonth: number): string {
  const date = calendarDate(isoDate);
  const month = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  const year = date.getUTCMonth() + 1 >= month ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/** A YYYY-MM-DD calendar date as the UTC-midnight Date the API stores. */
export function calendarDate(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

/** The last instant of a YYYY-MM-DD calendar date, for inclusive "as of" cut-offs. */
export function endOfCalendarDate(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999Z`);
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

