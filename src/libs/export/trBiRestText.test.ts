import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, trBi, trUi, type AppLanguage } from '@core/i18n';
import {
  hiddenDwgExportActions,
  hiddenDwgExportDetail,
  hiddenDwgExportMessage,
  hiddenDwgExportTitle,
  hiddenDwgOptions,
  hiddenDwgWarning,
} from './hiddenDwgSave';
import { compareCopyLabel } from './compareCopyText';
import hiddenDwgSource from './hiddenDwgSave.ts?raw';
import compareSource from '../../components/CompareResultsPanel.tsx?raw';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import dxfWriterSource from '../dxf/writer.ts?raw';

// oversaet-trbi-rest: the hidden-object DWG dialogs, DWG Compare, two Ribbon group titles and the DXF array
// notice passed English/Danish pairs to trBi() that were missing from the UI catalogs (or were template
// strings that could not be looked up), so every UI language except Danish showed English.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en' | 'da'> => l !== 'en' && l !== 'da');

/** English source and inline Danish wording, exactly as each file passes them to trBi(). */
const STATIC: ReadonlyArray<readonly [string, string, string]> = [
  [hiddenDwgSource, 'Use Show All in Model before saving the full drawing as DWG. A .f2d file keeps hidden objects and their visibility. Check the contents before sharing.', 'Brug Vis alle i Model før du gemmer hele tegningen som DWG. En .f2d-fil bevarer skjulte objekter og deres synlighed. Kontrollér indholdet før deling.'],
  [hiddenDwgSource, 'Hidden objects in DWG export', 'Skjulte objekter i DWG-eksport'],
  [hiddenDwgSource, 'Choose “Show All & Export” to reveal hidden objects (keeping off/frozen layers) and include every object in the package, or “Continue with visible only” to omit hidden objects and strip hidden-only block definitions from the DWG.', 'Vælg “Vis alle og eksportér” for at vise skjulte objekter (slukkede/frosne lag bevares) og medtage alle objekter i pakken, eller “Fortsæt med kun synlige” for at udelade skjulte objekter og fjerne blokdefinitioner, der kun bruges af dem, fra DWG-filen.'],
  [hiddenDwgSource, 'Choose “Show All & Export” to reveal hidden objects (keeping off/frozen layers) and export the full DWG, or “Continue with visible only” to omit hidden objects and strip hidden-only block definitions from the DWG. Use .f2d to keep hidden objects and their visibility.', 'Vælg “Vis alle og eksportér” for at vise skjulte objekter (slukkede/frosne lag bevares) og eksportere hele DWG-filen, eller “Fortsæt med kun synlige” for at udelade skjulte objekter og fjerne blokdefinitioner, der kun bruges af dem, fra DWG-filen. Brug .f2d for at bevare skjulte objekter og deres synlighed.'],
  [hiddenDwgSource, 'Continue with visible only', 'Fortsæt med kun synlige'],
  [hiddenDwgSource, 'Show All & Export', 'Vis alle og eksportér'],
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
    // The former template strings, as they read before.
    expect(hiddenDwgWarning('plan.dwg', 1, 'en')).toBe('“plan.dwg” has 1 hidden object. Saving as DWG would omit hidden objects, but block definitions can remain in the file. Nothing was saved.');
    expect(hiddenDwgWarning('plan.dwg', 3, 'en')).toBe('“plan.dwg” has 3 hidden objects. Saving as DWG would omit hidden objects, but block definitions can remain in the file. Nothing was saved.');
    expect(hiddenDwgWarning('plan.dwg', 1, 'da')).toBe('“plan.dwg” har 1 skjult objekt. DWG ville udelade de skjulte objekter, men blokdefinitioner kan blive i filen. Intet er gemt.');
    expect(hiddenDwgWarning('plan.dwg', 3, 'da')).toBe('“plan.dwg” har 3 skjulte objekter. DWG ville udelade de skjulte objekter, men blokdefinitioner kan blive i filen. Intet er gemt.');
    expect(hiddenDwgExportMessage([{ name: 'a.dwg', count: 1 }], 'en')).toBe('“a.dwg” has 1 hidden object. DWG cannot store per-object hidden state. Nothing has been exported yet.');
    expect(hiddenDwgExportMessage([{ name: 'a.dwg', count: 2 }], 'en')).toBe('“a.dwg” has 2 hidden objects. DWG cannot store per-object hidden state. Nothing has been exported yet.');
    expect(hiddenDwgExportMessage([{ name: 'a.dwg', count: 1 }], 'da')).toBe('“a.dwg” har 1 skjult objekt. DWG kan ikke gemme skjult tilstand pr. objekt. Intet er eksporteret endnu.');
    expect(hiddenDwgExportMessage([{ name: 'a.dwg', count: 2 }], 'da')).toBe('“a.dwg” har 2 skjulte objekter. DWG kan ikke gemme skjult tilstand pr. objekt. Intet er eksporteret endnu.');
    const two = [{ name: 'a.dwg', count: 1 }, { name: 'b.dwg', count: 4 }];
    expect(hiddenDwgExportMessage(two, 'en')).toBe('2 selected drawings have 5 hidden objects in total. DWG cannot store per-object hidden state. Nothing has been exported yet.');
    expect(hiddenDwgExportMessage(two, 'da')).toBe('2 valgte tegninger har i alt 5 skjulte objekter. DWG kan ikke gemme skjult tilstand pr. objekt. Intet er eksporteret endnu.');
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
    expect(hiddenDwgOptions('de')).toContain('„Alle anzeigen“');
    expect(hiddenDwgWarning('plan.dwg', 3, 'de')).toBe('„plan.dwg“ hat 3 ausgeblendete Objekte. Beim Speichern als DWG würden ausgeblendete Objekte weggelassen, aber Blockdefinitionen können in der Datei bleiben. Es wurde nichts gespeichert.');
    for (const lang of OTHER_LANGS) {
      for (const [, en, da] of STATIC) {
        const text = trBi(en, da, lang);
        expect(text, `[${lang}] ${en}`).not.toBe(en);
        expect(UI_TRANSLATIONS[lang][en], `[${lang}] ${en} is in the catalog`).toBe(text);
        for (const word of KEEP) if (en.includes(word)) expect(text, `[${lang}] ${en} keeps ${word}`).toContain(word);
      }
      for (const count of [1, 3]) {
        const warning = hiddenDwgWarning('plan.dwg', count, lang);
        expect(warning, `[${lang}] warning ${count}`).not.toBe(hiddenDwgWarning('plan.dwg', count, 'en'));
        expect(warning).toContain('plan.dwg');
        expect(warning).toContain(String(count));
        expect(warning).toContain('DWG');
        const message = hiddenDwgExportMessage([{ name: 'a.dwg', count }], lang);
        expect(message, `[${lang}] export message ${count}`).not.toBe(hiddenDwgExportMessage([{ name: 'a.dwg', count }], 'en'));
        expect(message).toContain('a.dwg');
        expect(message).toContain(String(count));
        for (const newer of [true, false]) {
          const label = compareCopyLabel(count, newer, lang);
          expect(label, `[${lang}] compare ${count} ${newer}`).not.toBe(compareCopyLabel(count, newer, 'en'));
          expect(label).toContain(String(count));
          expect(label).toMatch(/…$/);
        }
      }
      const many = hiddenDwgExportMessage([{ name: 'a.dwg', count: 1 }, { name: 'b.dwg', count: 4 }], lang);
      expect(many, `[${lang}] export message, two drawings`).not.toBe(hiddenDwgExportMessage([{ name: 'a.dwg', count: 1 }, { name: 'b.dwg', count: 4 }], 'en'));
      expect(many).toContain('2');
      expect(many).toContain('5');
      expect(hiddenDwgExportTitle(lang)).not.toBe('Hidden objects in DWG export');
      // The dialog text names its own buttons and the Show All command: use the translated labels.
      const actions = hiddenDwgExportActions(lang);
      for (const kind of ['dwg', 'etransmit'] as const) {
        const detail = hiddenDwgExportDetail(lang, kind);
        expect(detail, `[${lang}] ${kind} detail names Show All & Export`).toContain(actions.showAll);
        expect(detail, `[${lang}] ${kind} detail names Continue with visible only`).toContain(actions.visibleOnly);
      }
      expect(hiddenDwgOptions(lang), `[${lang}] options name Show All`).toContain(trUi('Show All', lang));
    }
  });
});
