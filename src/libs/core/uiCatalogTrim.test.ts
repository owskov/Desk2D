/**
 * sprogfiler-efter-behov-01: the production build leaves out the English UI entries that only repeat their key.
 * No text may change because of that: every key of the full catalog, in all 13 languages, gives the same text with
 * the trimmed catalog — key lookups, phrase lookups, bilingual helpers and the command history lines.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import enUi from '../../locales/ui/en.json';
import { identityUiText, isIdentityUiEntry, trimIdentityUiEntries } from './uiCatalogTrim';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, isAppLanguageLoaded, loadAppLanguage, type AppLanguage } from './i18n';
import { probeShippedUiCatalog, renderUiCatalog } from './uiCatalogProbe';

const FULL = enUi as Record<string, string>;
const KEYS = Object.keys(FULL);
const OTHER: AppLanguage[] = SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en');
const renderAll = (lang: AppLanguage): string[] => renderUiCatalog(KEYS, lang);

describe('trimmed English UI catalog (sprogfiler-efter-behov-01)', () => {
  it('leaves out exactly the entries that repeat their key, plain or after a context', () => {
    expect(identityUiText('Save')).toBe('Save');
    expect(identityUiText('log::Done.')).toBe('Done.');
    expect(identityUiText('a::b::c')).toBe('b::c');
    expect(isIdentityUiEntry('Save', 'Save')).toBe(true);
    expect(isIdentityUiEntry('log::Done.', 'Done.')).toBe(true);
    expect(isIdentityUiEntry('log::Done.', 'log::Done.')).toBe(false);
    expect(isIdentityUiEntry('newDrawing.baseName', 'Drawing')).toBe(false);

    const trimmed = trimIdentityUiEntries(FULL);
    const dropped = KEYS.filter((k) => !(k in trimmed));
    expect(dropped.length).toBeGreaterThan(KEYS.length * 0.85);
    for (const k of dropped) expect(FULL[k]).toBe(identityUiText(k));
    for (const [k, v] of Object.entries(trimmed)) expect(v).toBe(FULL[k]);
  });

  it('the built-app probe finds a text that the shipped catalog lost, and puts the catalog back', async () => {
    const size = Object.keys(UI_TRANSLATIONS.en).length;
    expect(await probeShippedUiCatalog('de', FULL)).toMatchObject({ loaded: true, differences: 0, keys: KEYS.length });
    const kept = UI_TRANSLATIONS.en['newDrawing.baseName'];
    delete UI_TRANSLATIONS.en['newDrawing.baseName'];
    try {
      const broken = await probeShippedUiCatalog('en', FULL);
      expect(broken.differences).toBeGreaterThan(0);
      expect(broken.examples.join()).toContain('Drawing');
    } finally {
      UI_TRANSLATIONS.en['newDrawing.baseName'] = kept;
    }
    expect(Object.keys(UI_TRANSLATIONS.en).length).toBe(size);
  });

  describe('gives the same text for every key in all 13 languages', () => {
    const before = new Map<AppLanguage, string[]>();
    beforeAll(async () => {
      await Promise.all(OTHER.map((l) => loadAppLanguage(l)));
      expect(OTHER.filter((l) => !isAppLanguageLoaded(l))).toEqual([]);
      for (const lang of SUPPORTED_APP_LANGUAGES) before.set(lang, renderAll(lang));
      // Now the catalog the production bundle carries.
      for (const k of KEYS) if (!(k in trimIdentityUiEntries({ [k]: FULL[k] }))) delete UI_TRANSLATIONS.en[k];
    });
    afterAll(() => {
      Object.assign(UI_TRANSLATIONS.en, FULL);
    });
    it.each(SUPPORTED_APP_LANGUAGES.map((l) => [l]))('%s', (lang) => {
      expect(Object.keys(UI_TRANSLATIONS.en).length).toBeLessThan(KEYS.length * 0.15);
      const after = renderAll(lang);
      const was = before.get(lang)!;
      const diff = after.flatMap((t, i) => (t === was[i] ? [] : [`${JSON.stringify(was[i])} → ${JSON.stringify(t)}`]));
      expect(diff.slice(0, 5)).toEqual([]);
      expect(after.length).toBe(was.length);
    });
  });
});
