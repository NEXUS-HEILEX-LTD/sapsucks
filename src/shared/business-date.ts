import type { Prisma } from '@prisma/client';

export const DEFAULT_TIME_ZONE = 'UTC';
const DAY_MS = 86_400_000;

export function settingsObject(settings: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  return settings && typeof settings === 'object' && !Array.isArray(settings)
    ? (settings as Record<string, unknown>)
    : {};
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The organisation's configured IANA time zone, or UTC when unset or invalid. */
export function organizationTimeZone(settings: Prisma.JsonValue | null | undefined): string {
  const configured = settingsObject(settings).timezone;
  return isValidTimeZone(configured) ? configured : DEFAULT_TIME_ZONE;
}

/**
 * Today's calendar date in the given time zone, as a UTC-midnight Date. Business dates (due
 * dates, validity dates, journal dates) are calendar dates, so comparisons use this value.
 */
export function businessDate(now: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((candidate) => candidate.type === type)?.value);
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
}

/** The calendar date (UTC midnight) of a date-only value, whatever its time part. */
export function calendarDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}
