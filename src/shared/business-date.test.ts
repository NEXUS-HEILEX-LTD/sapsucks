import { describe, expect, it } from 'vitest';
import {
  businessDate,
  calendarDay,
  endOfDay,
  endOfDayInTimeZone,
  startOfDayInTimeZone,
  fiscalYearStart,
  isValidTimeZone,
  organizationFiscalYearStartMonth,
  organizationTimeZone,
} from './business-date';

describe('business dates', () => {
  it("uses the organization's calendar day", () => {
    const instant = new Date('2026-11-17T20:00:00.000Z');

    expect(businessDate(instant, 'UTC').toISOString()).toBe('2026-11-17T00:00:00.000Z');
    expect(businessDate(instant, 'Asia/Tokyo').toISOString()).toBe('2026-11-18T00:00:00.000Z');
    expect(businessDate(new Date('2026-11-17T05:00:00.000Z'), 'America/Los_Angeles').toISOString())
      .toBe('2026-11-16T00:00:00.000Z');
  });

  it('falls back to UTC for a missing or invalid time zone', () => {
    expect(organizationTimeZone({ timezone: 'Europe/Paris' })).toBe('Europe/Paris');
    expect(organizationTimeZone({ timezone: 'Mars/Base' })).toBe('UTC');
    expect(organizationTimeZone(null)).toBe('UTC');
    expect(isValidTimeZone('')).toBe(false);
  });

  it('drops the time of a date-only value', () => {
    expect(calendarDay(new Date('2026-11-17T23:59:59.999Z')).toISOString()).toBe('2026-11-17T00:00:00.000Z');
  });

  it.each([
    ['2026-11-17', 1, '2026-01-01'],
    ['2026-11-17', 4, '2026-04-01'],
    ['2026-03-31', 4, '2025-04-01'],
    ['2026-04-01', 4, '2026-04-01'],
    ['2026-01-15', 13, '2026-01-01'],
  ])('starts the fiscal year containing %s (start month %s) on %s', (day, month, expected) => {
    expect(fiscalYearStart(new Date(`${day}T00:00:00.000Z`), month).toISOString().slice(0, 10)).toBe(expected);
  });

  it('reads the configured start month, January by default', () => {
    expect(organizationFiscalYearStartMonth({ fiscalYearStartMonth: 7 })).toBe(7);
    expect(organizationFiscalYearStartMonth({ fiscalYearStartMonth: 0 })).toBe(1);
    expect(organizationFiscalYearStartMonth({})).toBe(1);
  });

  it('ends a calendar day at its last millisecond, whatever the time part', () => {
    expect(endOfDay(new Date('2026-11-18T00:00:00.000Z')).toISOString()).toBe('2026-11-18T23:59:59.999Z');
    expect(endOfDay(new Date('2026-11-18T15:30:00.000Z')).toISOString()).toBe('2026-11-18T23:59:59.999Z');
  });

  it('finds where a calendar day begins and ends in a time zone, across daylight saving', () => {
    const day = new Date('2026-11-17T00:00:00.000Z');
    expect(startOfDayInTimeZone(day, 'America/Los_Angeles').toISOString()).toBe('2026-11-17T08:00:00.000Z');
    expect(endOfDayInTimeZone(day, 'America/Los_Angeles').toISOString()).toBe('2026-11-18T07:59:59.999Z');
    expect(endOfDayInTimeZone(day, 'Pacific/Kiritimati').toISOString()).toBe('2026-11-17T09:59:59.999Z');
    expect(endOfDayInTimeZone(day, 'UTC').toISOString()).toBe('2026-11-17T23:59:59.999Z');
    // 1 November 2026 is the day US daylight saving ends: 25 hours long in Los Angeles.
    const fallBack = new Date('2026-11-01T00:00:00.000Z');
    expect(startOfDayInTimeZone(fallBack, 'America/Los_Angeles').toISOString()).toBe('2026-11-01T07:00:00.000Z');
    expect(endOfDayInTimeZone(fallBack, 'America/Los_Angeles').toISOString()).toBe('2026-11-02T07:59:59.999Z');
    // 8 March 2026 is the day it starts: 23 hours long.
    const springForward = new Date('2026-03-08T00:00:00.000Z');
    expect(startOfDayInTimeZone(springForward, 'America/Los_Angeles').toISOString()).toBe('2026-03-08T08:00:00.000Z');
    expect(endOfDayInTimeZone(springForward, 'America/Los_Angeles').toISOString()).toBe('2026-03-09T06:59:59.999Z');
  });
});
