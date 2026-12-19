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

/** The organization's fiscal-year start month (1-12), January when unset. */
export function organizationFiscalYearStartMonth(settings: Prisma.JsonValue | null | undefined): number {
  const configured = settingsObject(settings).fiscalYearStartMonth;
  return typeof configured === 'number' && Number.isInteger(configured) && configured >= 1 && configured <= 12
    ? configured
    : 1;
}

/** The first day (UTC midnight) of the fiscal year that contains the calendar day `day`. */
export function fiscalYearStart(day: Date, startMonth: number): Date {
  const month = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  const year = day.getUTCMonth() + 1 >= month ? day.getUTCFullYear() : day.getUTCFullYear() - 1;
  return new Date(Date.UTC(year, month - 1, 1));
}

/** The calendar date (UTC midnight) of a date-only value, whatever its time part. */
export function calendarDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

/** A calendar day as YYYY-MM-DD, for messages and audit values. */
export function isoDay(day: Date): string {
  return day.toISOString().slice(0, 10);
}

export function laterDay(a: Date, b: Date): Date {
  return a > b ? a : b;
}

/** Offset of a time zone from UTC at an instant, in milliseconds (positive east of UTC). */
function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((candidate) => candidate.type === type)?.value);
  const wallClock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return wallClock - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The instant a calendar day (UTC midnight) begins in a time zone. */
export function startOfDayInTimeZone(day: Date, timeZone: string): Date {
  const midnight = calendarDay(day).getTime();
  const guess = midnight - timeZoneOffsetMs(new Date(midnight), timeZone);
  // Correct once for an offset change (daylight saving) between the guess and local midnight.
  return new Date(midnight - timeZoneOffsetMs(new Date(guess), timeZone));
}

/**
 * The last millisecond of a calendar day in a time zone: the cutoff for instants (reversals,
 * cancellations, creation times) "as of" that day in the organization.
 */
export function endOfDayInTimeZone(day: Date, timeZone: string): Date {
  return new Date(startOfDayInTimeZone(addDays(calendarDay(day), 1), timeZone).getTime() - 1);
}

/** The last millisecond of a calendar day: "as of" that day includes all of it. */
export function endOfDay(day: Date): Date {
  return new Date(calendarDay(day).getTime() + DAY_MS - 1);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}
