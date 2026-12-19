import { afterEach, describe, expect, it } from 'vitest';
import {
  addDaysIso,
  addMonthsIso,
  calendarDate,
  fiscalYearStartIso,
  configureFormatting,
  endOfCalendarDate,
  formatDate,
  formatInstantDate,
  formatMoney,
  formatNumber,
  formatPercent,
  formattingPreferences,
  todayIso,
} from './utils';

describe('organization formatting', () => {
  afterEach(() => configureFormatting({}));

  it('formats money and numbers in the organization locale', () => {
    configureFormatting({ locale: 'de-DE', timeZone: 'Europe/Berlin' });

    expect(formatMoney('1234.5', 'EUR').replace(/\s/g, ' ')).toBe('1.234,50 €');
    expect(formatNumber('1234.5678', 2)).toBe('1.234,57');
    expect(formatNumber(null)).toBe('—');
  });

  it('shows the decimals of unit prices only when asked, and only as many as they have', () => {
    configureFormatting({ locale: 'en-US' });

    expect(formatMoney('10.3333', 'USD')).toBe('$10.33');
    expect(formatMoney('10.3333', 'USD', 4)).toBe('$10.3333');
    expect(formatMoney('10.5000', 'USD', 4)).toBe('$10.50');
    expect(formatMoney('1000.0000', 'JPY', 4)).toBe('¥1,000');
  });

  it('formats percentages with their own decimals', () => {
    configureFormatting({ locale: 'en-US' });
    expect(['8.875', '7.2500', '0', '0.0001', '100'].map(formatPercent)).toEqual(['8.875%', '7.25%', '0%', '0.0001%', '100%']);

    configureFormatting({ locale: 'de-DE' });
    expect(formatPercent('7.5').replace(/\s/g, ' ')).toBe('7,5 %');
  });

  it('shows calendar dates as the chosen day in every time zone', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'America/Los_Angeles' });
    // UTC midnight of 17 Nov is still 16 Nov in Los Angeles; the due date must not move.
    expect(formatDate('2026-11-17T00:00:00.000Z')).toBe('Nov 17, 2026');

    configureFormatting({ locale: 'en-US', timeZone: 'Asia/Tokyo' });
    expect(formatDate('2026-11-17T00:00:00.000Z')).toBe('Nov 17, 2026');
  });

  it('shows instants in the organization time zone', () => {
    configureFormatting({ locale: 'en-US', timeZone: 'Asia/Tokyo' });

    expect(formatDate('2026-11-17T20:30:00.000Z', true)).toBe('Nov 18, 2026, 5:30 AM');
    expect(formatInstantDate('2026-11-17T20:30:00.000Z')).toBe('Nov 18, 2026');
  });

  it("uses the organization's calendar day for today", () => {
    configureFormatting({ timeZone: 'Pacific/Auckland' });
    expect(todayIso(new Date('2026-11-17T12:30:00.000Z'))).toBe('2026-11-18');

    configureFormatting({ timeZone: 'America/Los_Angeles' });
    expect(todayIso(new Date('2026-11-17T05:00:00.000Z'))).toBe('2026-11-16');
  });

  it('converts calendar dates to and from the API representation', () => {
    expect(calendarDate('2026-11-17').toISOString()).toBe('2026-11-17T00:00:00.000Z');
    expect(endOfCalendarDate('2026-11-17').toISOString()).toBe('2026-11-17T23:59:59.999Z');
    expect(addDaysIso('2026-12-15', 30)).toBe('2027-01-14');
    expect(addMonthsIso('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonthsIso('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsIso('2026-11-17', -12)).toBe('2025-11-17');
  });

  it('finds the start of the current fiscal year', () => {
    expect(fiscalYearStartIso('2026-11-17', 1)).toBe('2026-01-01');
    expect(fiscalYearStartIso('2026-11-17', 12)).toBe('2025-12-01');
    expect(fiscalYearStartIso('2026-12-01', 12)).toBe('2026-12-01');
  });

  it('ignores an unknown locale or time zone instead of failing', () => {
    configureFormatting({ locale: 'not a locale', timeZone: 'Mars/Olympus_Mons' });

    expect(formattingPreferences()).toEqual({ locale: undefined, timeZone: undefined });
    expect(formatDate('2026-11-17T00:00:00.000Z')).toMatch(/2026/);
  });
});
