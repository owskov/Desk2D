// Decimal mark and CSV delimiter for the UI language in 2D Nesting (overview, PDF, CSV, sheet titles and preview).
// Kept apart from nestSheetOverview so the sheet title rule can use it without an import cycle.

import type { AppLanguage } from '@core/i18n';

const DECIMAL_COMMA_LANGS = new Set<AppLanguage>([
  'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr',
]);

/** Decimal mark for the active UI language (',' for EU/Nordic/TR/PL locales, '.' for EN/ZH). */
export function decimalMarkForLang(lang: AppLanguage): ',' | '.' {
  return DECIMAL_COMMA_LANGS.has(lang) ? ',' : '.';
}

/** Excel-native CSV field delimiter matching the UI language (';' for decimal-comma locales, ',' for EN/ZH). */
export function csvDelimiterForLang(lang: AppLanguage): ';' | ',' {
  return DECIMAL_COMMA_LANGS.has(lang) ? ';' : ',';
}

/** Format a finite number with fixed decimals and the language's decimal mark. */
export function formatOverviewNumber(value: number, decimals: number, lang: AppLanguage): string {
  const safe = Number.isFinite(value) ? value : 0;
  const fixed = safe.toFixed(decimals);
  return decimalMarkForLang(lang) === ',' ? fixed.replace('.', ',') : fixed;
}
