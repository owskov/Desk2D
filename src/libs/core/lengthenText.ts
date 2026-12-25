import type { AppLanguage } from './i18n';

/**
 * LENGTHEN mode keywords and validation messages across all 13 UI languages.
 *
 * The engine keeps English prompts and history lines; the command bar and history translate
 * them from `src/locales/ui/*.json`. The keyword table lives here (like `pdfClipText.ts`) so
 * the parser always recognises English keywords, legacy `DE`, and every displayed UI language's
 * full word and initial letter even before a locale chunk is lazily loaded.
 */
export type LengthenMode = 'delta' | 'percent' | 'total';

export const LENGTHEN_OPTION_LABELS: Readonly<Record<AppLanguage, Readonly<Record<LengthenMode, string>>>> = {
  en: { delta: 'Delta', percent: 'Percent', total: 'Total' },
  da: { delta: 'Delta', percent: 'Procent', total: 'Total' },
  de: { delta: 'Delta', percent: 'Prozent', total: 'Gesamt' },
  es: { delta: 'Delta', percent: 'Porcentaje', total: 'Total' },
  fr: { delta: 'Delta', percent: 'Pourcentage', total: 'Total' },
  it: { delta: 'Delta', percent: 'Percentuale', total: 'Totale' },
  nl: { delta: 'Delta', percent: 'Procent', total: 'Totaal' },
  pl: { delta: 'Delta', percent: 'Procent', total: 'Całkowita' },
  pt: { delta: 'Delta', percent: 'Percentual', total: 'Total' },
  sv: { delta: 'Delta', percent: 'Procent', total: 'Total' },
  no: { delta: 'Delta', percent: 'Prosent', total: 'Total' },
  tr: { delta: 'Delta', percent: 'Yüzde', total: 'Toplam' },
  zh: { delta: '增量', percent: '百分比', total: '全部' },
};

/** Fold case, diacritics, Polish Ł/ł, Turkish İ/ı and whitespace so typed keywords always match. */
export function foldLengthenWord(word: string): string {
  return word
    .trim()
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .toUpperCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, '');
}

const MODE_BY_WORD: ReadonlyMap<string, LengthenMode> = (() => {
  const map = new Map<string, LengthenMode>([['DE', 'delta']]);
  for (const labels of Object.values(LENGTHEN_OPTION_LABELS)) {
    for (const mode of ['delta', 'percent', 'total'] as const) {
      const folded = foldLengthenWord(labels[mode]);
      if (!folded) continue;
      map.set(folded, mode);
      const initial = Array.from(folded)[0];
      if (initial) map.set(initial, mode);
    }
  }
  return map;
})();

/** Resolve any English, legacy (`DE`), or localized LENGTHEN mode keyword (initial or full word). */
export function lengthenModeKeyword(input: string): LengthenMode | null {
  const folded = foldLengthenWord(input);
  return folded ? MODE_BY_WORD.get(folded) ?? null : null;
}

export const LENGTHEN_MESSAGES = {
  zeroDelta: 'LENGTHEN: Delta length cannot be 0 — enter a positive number to lengthen or a negative number to shorten.',
  invalidPercent: 'LENGTHEN: Percentage must be greater than 0 (for example 150 to lengthen or 50 to shorten).',
  invalidTotal: 'LENGTHEN: Total length must be greater than 0.',
  invalidInput: {
    delta: 'LENGTHEN: Enter a delta length (positive to lengthen, negative to shorten), or choose Delta, Percent, or Total.',
    percent: 'LENGTHEN: Enter a percentage greater than 0 (for example 150 or 50), or choose Delta, Percent, or Total.',
    total: 'LENGTHEN: Enter a total length greater than 0, or choose Delta, Percent, or Total.',
  },
  enterFirst: {
    delta: 'LENGTHEN: Enter a delta length first (positive or negative), then click an object.',
    percent: 'LENGTHEN: Enter a percentage greater than 0 first, then click an object.',
    total: 'LENGTHEN: Enter a total length greater than 0 first, then click an object.',
  },
} as const;

export const LENGTHEN_EXACT_LOG_LINES: readonly string[] = [
  LENGTHEN_MESSAGES.zeroDelta,
  LENGTHEN_MESSAGES.invalidPercent,
  LENGTHEN_MESSAGES.invalidTotal,
  LENGTHEN_MESSAGES.invalidInput.delta,
  LENGTHEN_MESSAGES.invalidInput.percent,
  LENGTHEN_MESSAGES.invalidInput.total,
  LENGTHEN_MESSAGES.enterFirst.delta,
  LENGTHEN_MESSAGES.enterFirst.percent,
  LENGTHEN_MESSAGES.enterFirst.total,
];

/** Validate a numeric value for the given LENGTHEN mode; returns an English log message on rejection, else null. */
export function validateLengthenValue(mode: LengthenMode, value: number): string | null {
  if (!Number.isFinite(value)) {
    return LENGTHEN_MESSAGES.invalidInput[mode];
  }
  if (mode === 'delta') {
    return Math.abs(value) <= 1e-9 ? LENGTHEN_MESSAGES.zeroDelta : null;
  }
  if (mode === 'percent') {
    return value <= 0 ? LENGTHEN_MESSAGES.invalidPercent : null;
  }
  return value <= 0 ? LENGTHEN_MESSAGES.invalidTotal : null;
}
