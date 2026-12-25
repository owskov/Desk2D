import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LOCALES_DIR = path.resolve(process.cwd(), 'src/locales/ui');
const ALL_LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const;

describe('SPELL Fix button translations across all 13 UI locales (A)', () => {
  const expectedFix: Record<(typeof ALL_LANGS)[number], string> = {
    en: 'Fix',
    da: 'Ret',
    de: 'Korrigieren',
    es: 'Corregir',
    fr: 'Corriger',
    it: 'Correggi',
    nl: 'Corrigeren',
    no: 'Rett',
    pl: 'Popraw',
    pt: 'Corrigir',
    sv: 'Rätta',
    tr: 'Düzelt',
    zh: '更正',
  };

  const lockTranslations = new Set([
    'Lås',
    'Lås fast',
    'Vastzetten',
    'Fixieren',
    'Fijar',
    'Fissa',
    'Ustal',
    'Sabitle',
    '固定',
  ]);

  it('translates "Fix" as "correct/repair" rather than "lock/pin" in every locale', () => {
    for (const lang of ALL_LANGS) {
      const dict = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`), 'utf8')) as Record<string, string>;
      expect(dict['Fix'], `${lang}.json "Fix" must not mean lock/pin`).not.toBeUndefined();
      expect(lockTranslations.has(dict['Fix']), `${lang}.json "Fix" = "${dict['Fix']}" means lock/pin`).toBe(false);
      expect(dict['Fix'], `${lang}.json "Fix"`).toBe(expectedFix[lang]);
    }
  });
});
