import { describe, expect, it } from 'vitest';
import { isValidTimeZone } from '@/shared/business-date';
import { localeOptions, timeZoneOptions } from './regional-options';

const values = (options: Array<{ value: string }>) => options.map((option) => option.value);

describe('timeZoneOptions', () => {
  it('offers UTC first and every zone the browser knows, without repeating any', () => {
    const zones = values(timeZoneOptions('UTC', 'Europe/Paris'));

    expect(zones[0]).toBe('UTC');
    expect(zones).toEqual(expect.arrayContaining(Intl.supportedValuesOf('timeZone')));
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones.slice(1)).toEqual([...zones.slice(1)].sort());
  });

  it('offers only zones the server accepts', () => {
    expect(values(timeZoneOptions()).filter((zone) => !isValidTimeZone(zone))).toEqual([]);
  });

  it('adds current values the browser leaves out, and shows readable names', () => {
    const options = timeZoneOptions('Asia/Kolkata', 'US/Eastern');

    expect(values(options)).toEqual(expect.arrayContaining(['Asia/Kolkata', 'US/Eastern']));
    expect(options).toContainEqual({ value: 'America/New_York', label: 'America/New York' });
  });
});

describe('localeOptions', () => {
  it('names locales in English, in alphabetical order, without repeating any', () => {
    const options = localeOptions('en-US', 'de-AT');
    const labels = options.map((option) => option.label);

    expect(options).toContainEqual({ value: 'de-AT', label: 'German (Austria)' });
    expect(options).toContainEqual({ value: 'en-US', label: 'English (United States)' });
    expect(options.length).toBeGreaterThan(50);
    expect(new Set(values(options)).size).toBe(options.length);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'en')));
  });

  it('adds a current value that is not listed, even one without a display name', () => {
    expect(localeOptions('pt')).toContainEqual({ value: 'pt', label: 'Portuguese' });
    expect(localeOptions('de-DE-u-co-phonebk')).toContainEqual({ value: 'de-DE-u-co-phonebk', label: 'de-DE-u-co-phonebk' });
  });
});
