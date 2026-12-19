import type { SelectOption } from './types';

// The settings API accepts every locale the server supports; these are the ones worth offering.
const LOCALES = [
  'ar-AE', 'ar-EG', 'ar-SA', 'bg-BG', 'bn-BD', 'ca-ES', 'cs-CZ', 'da-DK', 'de-AT', 'de-CH', 'de-DE',
  'el-GR', 'en-AU', 'en-CA', 'en-GB', 'en-HK', 'en-IE', 'en-IN', 'en-NZ', 'en-PH', 'en-SG', 'en-US',
  'en-ZA', 'es-AR', 'es-CL', 'es-CO', 'es-ES', 'es-MX', 'es-PE', 'es-US', 'et-EE', 'fa-IR', 'fi-FI',
  'fil-PH', 'fr-BE', 'fr-CA', 'fr-CH', 'fr-FR', 'he-IL', 'hi-IN', 'hr-HR', 'hu-HU', 'id-ID', 'is-IS',
  'it-CH', 'it-IT', 'ja-JP', 'ko-KR', 'lt-LT', 'lv-LV', 'ms-MY', 'nb-NO', 'nl-BE', 'nl-NL', 'pl-PL',
  'pt-BR', 'pt-PT', 'ro-RO', 'ru-RU', 'sk-SK', 'sl-SI', 'sr-RS', 'sv-SE', 'sw-KE', 'th-TH', 'tr-TR',
  'uk-UA', 'ur-PK', 'vi-VN', 'zh-CN', 'zh-HK', 'zh-TW',
];

/**
 * Every time zone the browser knows, UTC first. The current values are always offered too:
 * browsers leave out valid names such as Asia/Kolkata, and a select without its value shows
 * another one.
 */
export function timeZoneOptions(...current: string[]): SelectOption[] {
  const zones = new Set([...Intl.supportedValuesOf('timeZone'), ...current]);
  zones.delete('UTC');
  return ['UTC', ...[...zones].sort()].map((value) => ({ value, label: value.replaceAll('_', ' ') }));
}

/** Common locales this browser can format, and the current values, by their English names. */
export function localeOptions(...current: string[]): SelectOption[] {
  const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
  const label = (locale: string) => {
    try {
      return names.of(locale) ?? locale;
    } catch {
      // Valid locales with extensions (de-DE-u-co-phonebk) have no display name.
      return locale;
    }
  };
  return [...new Set([...Intl.NumberFormat.supportedLocalesOf(LOCALES), ...current])]
    .map((value) => ({ value, label: label(value) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en'));
}
