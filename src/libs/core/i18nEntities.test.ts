import { beforeAll, describe, expect, it } from 'vitest';
import enUi from '../../locales/ui/en.json';
import { APP_LANGUAGES, decodeUiText, loadAppLanguage, trBi, trFmt, trUi, tUi, type AppLanguage } from './i18n';

const RAW_ENTITY = /&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);/;

describe('UI text never shows raw HTML entities (B4, app-i18n-sidefund-217-01)', () => {
  beforeAll(async () => {
    for (const { code } of APP_LANGUAGES) await loadAppLanguage(code);
  });

  it('Help "no results" quotes render as real quotation marks in en, es, tr, zh, it and da', () => {
    const expected: Partial<Record<AppLanguage, [string, string]>> = {
      en: ['\u201c', '\u201d'],
      es: ['\u201c', '\u201d'],
      tr: ['\u201c', '\u201d'],
      zh: ['\u201c', '\u201d'],
      it: ['\u201c', '\u201d'],
      da: ['\u201c', '\u201d'],
      de: ['\u201e', '\u201c'],
    };
    for (const [lang, [open, close]] of Object.entries(expected) as [AppLanguage, [string, string]][]) {
      const line = `${trUi('&ldquo;', lang)}zzz${trUi('&rdquo;', lang)}`;
      expect(line, lang).toBe(`${open}zzz${close}`);
      expect(line, lang).not.toMatch(RAW_ENTITY);
    }
  });

  it('decodes apostrophes and ampersands in translations, not only in the English fallback', () => {
    expect(trUi('Don&apos;t ask again on startup (you can always change this in Settings)', 'en')).toBe(
      "Don't ask again on startup (you can always change this in Settings)",
    );
    expect(trUi('Don&apos;t ask again on startup (you can always change this in Settings)', 'tr')).toContain(
      "Ayarlar'dan",
    );
    expect(trUi('Scripts &amp; Macros', 'it')).toBe('Script & macro');
    expect(trFmt('Desk2D&apos;s {x}', { x: 'own' }, 'en')).toBe("Desk2D's own");
    expect(trBi('Discard &amp; Close', 'Kassér og luk', 'en')).toBe('Discard & Close');
  });

  it('every UI phrase in every app language is free of raw entities', () => {
    const offenders: string[] = [];
    for (const { code } of APP_LANGUAGES) {
      for (const key of Object.keys(enUi)) {
        const shown = trUi(key, code);
        if (RAW_ENTITY.test(shown)) offenders.push(`${code}: ${key} => ${shown}`);
        const keyed = tUi(key, code);
        if (RAW_ENTITY.test(keyed)) offenders.push(`${code} (tUi): ${key} => ${keyed}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('decodes in a single pass and leaves unknown entities and plain text untouched', () => {
    expect(decodeUiText('A &amp;lt; B')).toBe('A &lt; B');
    expect(decodeUiText('R&D; &unknown; plain')).toBe('R&D; &unknown; plain');
    expect(decodeUiText('Tom & Jerry')).toBe('Tom & Jerry');
    expect(decodeUiText('')).toBe('');
  });
});
