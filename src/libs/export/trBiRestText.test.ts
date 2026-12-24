import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, trBi, type AppLanguage } from '@core/i18n';
import { compareCopyLabel } from './compareCopyText';
import compareSource from '../../components/CompareResultsPanel.tsx?raw';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import dxfWriterSource from '../dxf/writer.ts?raw';

// oversaet-trbi-rest: DWG Compare, two Ribbon group titles and the DXF array
// notice passed English/Danish pairs to trBi() that were missing from the UI catalogs (or were template
// strings that could not be looked up), so every UI language except Danish showed English.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en' | 'da'> => l !== 'en' && l !== 'da');

/** English source and inline Danish wording, exactly as each file passes them to trBi(). */
const STATIC: ReadonlyArray<readonly [string, string, string]> = [
  [compareSource, '(this drawing)', '(denne tegning)'],
  [compareSource, 'Ignored on hidden layers:', 'Ignoreret på skjulte lag:'],
  [compareSource, 'for this filter', 'for dette filter'],
  [compareSource, 'drawing position', 'placering i tegningen'],
  [compareSource, 'DXF handle', 'DXF-handle'],
  [ribbonSource, 'Align objects using two pairs of points', 'Juster objekter med to punktpar'],
  [ribbonSource, 'Navigate, UCS & Split View', 'Navigation, UCS og delt visning'],
  [ribbonSource, 'Navigate & UCS', 'Navigation og UCS'],
  [ribbonSource, 'Palettes, Trace & Visibility', 'Paletter, sporing og synlighed'],
  [ribbonSource, 'Palettes & Visibility', 'Paletter og synlighed'],
  [dxfWriterSource, 'DXF saves array members as separate objects. After reopening, you can only edit them individually. Save as .f2d to keep the array editable.', 'DXF gemmer mønstre som separate objekter. Når du åbner filen igen, kan du kun redigere objekterne enkeltvis. Gem som .f2d for at kunne redigere mønstret samlet.'],
];
/** Names, file types and commands that must stay as they are in every translation. */
const KEEP = ['DWG', 'DXF', '.f2d', 'UCS'];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => loadAppLanguage(l)));
});

describe('remaining trBi texts outside App.tsx in every UI language', () => {
  it('lists the wording the source files actually show', () => {
    for (const [source, en, da] of STATIC) {
      const call = new RegExp(`(["'])${esc(en)}\\1,\\s*(["'])${esc(da)}\\2`);
      expect(call.test(source), `trBi(${JSON.stringify(en)}, ${JSON.stringify(da)})`).toBe(true);
    }
  });

  it('keeps the English and Danish wording byte for byte', () => {
    for (const [, en, da] of STATIC) {
      expect(trBi(en, da, 'en')).toBe(en);
      expect(trBi(en, da, 'da')).toBe(da);
      expect(UI_TRANSLATIONS.da[en], `[da] ${en}`).toBe(da);
    }
    expect(compareCopyLabel(1, true, 'en')).toBe('Copy 1 removed object back into this drawing…');
    expect(compareCopyLabel(4, true, 'en')).toBe('Copy 4 removed objects back into this drawing…');
    expect(compareCopyLabel(1, false, 'en')).toBe('Copy 1 added object into this drawing…');
    expect(compareCopyLabel(4, false, 'en')).toBe('Copy 4 added objects into this drawing…');
    expect(compareCopyLabel(1, true, 'da')).toBe('Kopiér 1 objekt, der er fjernet, tilbage til denne tegning…');
    expect(compareCopyLabel(4, true, 'da')).toBe('Kopiér 4 objekter, der er fjernet, tilbage til denne tegning…');
    expect(compareCopyLabel(1, false, 'da')).toBe('Kopiér 1 objekt, der er tilføjet, ind i denne tegning…');
    expect(compareCopyLabel(4, false, 'da')).toBe('Kopiér 4 objekter, der er tilføjet, ind i denne tegning…');
  });

  it('translates every text in the other UI languages', () => {
    for (const lang of OTHER_LANGS) {
      for (const [, en, da] of STATIC) {
        const text = trBi(en, da, lang);
        expect(text, `[${lang}] ${en}`).not.toBe(en);
        expect(UI_TRANSLATIONS[lang][en], `[${lang}] ${en} is in the catalog`).toBe(text);
        for (const word of KEEP) if (en.includes(word)) expect(text, `[${lang}] ${en} keeps ${word}`).toContain(word);
      }
      for (const count of [1, 3]) {
        for (const newer of [true, false]) {
          const label = compareCopyLabel(count, newer, lang);
          expect(label, `[${lang}] compare ${count} ${newer}`).not.toBe(compareCopyLabel(count, newer, 'en'));
          expect(label).toContain(String(count));
          expect(label).toMatch(/…$/);
        }
      }
    }
  });
});
