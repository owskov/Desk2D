/**
 * File studio texts and reader unit messages: every catalog key in all 13 languages, with its own wording
 * for 1 and for more than one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, type AppLanguage } from '../../libs/core/i18n';
import { UNITS_CTX, readerUnitsMessage, readerUnitsTextKeys } from '../../libs/dxf/unitsText';
import {
  BATCH_CTX,
  batchStudioTextKeys,
  folderSavedText,
  inPlaceText,
  nothingToSaveBlockedText,
  overwritePromptText,
  saveClosedText,
  saveFailedText,
  saveStoppedText,
  unsavedCloseText,
  writeFilesTitle,
  zipSavedText,
  type BatchItemVerb,
} from './batchStudioText';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER.map((l) => loadAppLanguage(l))));

const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
// The same word in English and that language.
const SAME_AS_ENGLISH = new Set(['pl:folder', 'it:ångström', 'nl:ångström', 'sv:ångström', 'da:Rapport', 'it:parsec']);

describe('File studio and unit catalogs', () => {
  it('has every key in all 12 other languages with the same placeholders', () => {
    expect(OTHER).toHaveLength(12);
    const groups: Array<[string, string[]]> = [
      [BATCH_CTX, batchStudioTextKeys()],
      [UNITS_CTX, readerUnitsTextKeys()],
    ];
    expect(groups[0][1].length).toBeGreaterThanOrEqual(50);
    expect(groups[1][1].length).toBeGreaterThanOrEqual(20);
    for (const lang of OTHER) {
      for (const [ctx, keys] of groups) {
        for (const key of keys) {
          const value = trUi(key, lang, ctx);
          expect(placeholders(value), `${lang}: ${ctx}::${key}`).toEqual(placeholders(key));
          if (!SAME_AS_ENGLISH.has(`${lang}:${key}`)) expect(value, `${lang} still English: ${ctx}::${key}`).not.toBe(key);
        }
      }
      const tooltip = trUi('Feedback on {tool} — your work here stays open', lang);
      expect(tooltip, lang).not.toBe('Feedback on {tool} — your work here stays open');
      expect(placeholders(tooltip)).toEqual(['{tool}']);
    }
  });
});

const VERBS: BatchItemVerb[] = ['cleaned', 'prepared', 'processed'];
// Every count-dependent text for n files.
const countTexts = (n: number, lang: AppLanguage) => [
  zipSavedText(n, 'laser-clean-x.zip', false, lang),
  zipSavedText(n, 'laser-clean-x.zip', true, lang),
  folderSavedText({ count: n, folder: 'Ud', withReport: false, overwrote: 0, overwroteReports: 0 }, lang),
  folderSavedText({ count: n, folder: 'Ud', withReport: true, overwrote: n, overwroteReports: n }, lang),
  saveStoppedText('disk full', n, 'a.dxf', lang),
  saveClosedText(Array.from({ length: n }, (_, i) => `p${i}.dxf`), lang),
  overwritePromptText(n, 'Ud', 'a.dxf', lang),
  unsavedCloseText('notes', n, 'cleaned', lang),
  ...VERBS.flatMap((v) => [unsavedCloseText('output', n, v, lang), writeFilesTitle(n, v, lang)]),
];

describe('Singular and plural', () => {
  it('uses its own wording for 1 and for more, never "(s)", in every language', () => {
    for (const lang of ['en', ...OTHER] as AppLanguage[]) {
      const one = countTexts(1, lang);
      const many = countTexts(3, lang);
      for (let i = 0; i < one.length; i++) {
        expect(one[i], `${lang} #${i}`).not.toBe(many[i]);
        for (const t of [one[i], many[i]]) expect(t, `${lang} #${i}`).not.toMatch(/\((s|er|e|en)\)|\{\w+\}/);
      }
    }
  });

  it('reads naturally in en, da and de', () => {
    expect(zipSavedText(1, 'x.zip', false, 'en')).toBe('Saved 1 file to x.zip. Extract to a folder separate from the source files.');
    expect(zipSavedText(3, 'x.zip', true, 'da')).toBe('Gemte 3 filer i x.zip (inkl. rapport CSV/JSON). Udpak til en separat mappe væk fra kildefilerne.');
    expect(zipSavedText(3, 'x.zip', false, 'de')).toBe('3 Dateien in x.zip gespeichert. In einen von den Quelldateien getrennten Ordner entpacken.');
    expect(folderSavedText({ count: 2, folder: undefined, withReport: false, overwrote: 0, overwroteReports: 0 }, 'en')).toBe(
      'Saved 2 files to folder "selected folder". No existing file was changed (each name was checked right before it was written).',
    );
    expect(folderSavedText({ count: 2, folder: 'Ud', withReport: true, overwrote: 1, overwroteReports: 2 }, 'da')).toBe(
      'Gemte 2 filer i mappen "Ud" + rapport (CSV/JSON). Overskrev 1 eksisterende fil og 2 rapportfiler som bekræftet.',
    );
    expect(folderSavedText({ count: 1, folder: 'Out', withReport: false, overwrote: 1, overwroteReports: 0 }, 'de')).toBe(
      '1 Datei im Ordner "Out" gespeichert. 1 vorhandene Datei wie bestätigt überschrieben.',
    );
    expect(unsavedCloseText('output', 1, 'cleaned', 'en')).toBe('1 cleaned file is not saved yet.');
    expect(unsavedCloseText('output', 4, 'cleaned', 'da')).toBe('4 rensede filer er ikke gemt endnu.');
    expect(unsavedCloseText('output', 1, 'prepared', 'de')).toBe('1 vorbereitete Datei ist noch nicht gespeichert.');
    expect(writeFilesTitle(1, 'cleaned', 'en')).toBe('Write the cleaned file');
    expect(writeFilesTitle(5, 'cleaned', 'en')).toBe('Write the 5 cleaned files');
    expect(writeFilesTitle(5, 'cleaned', 'da')).toBe('Gem de 5 rensede filer');
    expect(writeFilesTitle(5, 'cleaned', 'de')).toBe('Die 5 bereinigten Dateien schreiben');
    expect(overwritePromptText(1, undefined, 'a.dxf', 'da')).toBe('1 fil findes allerede i “mappen” (fx a.dxf). Overskriv den?');
    expect(saveFailedText('quota', true, 'de')).toBe('Speichern fehlgeschlagen: quota. Versuchen Sie stattdessen „ZIP-Download“.');
    expect(saveClosedText([], 'en')).toBe('save stopped because the studio was closed — nothing was written.');
    expect(inPlaceText('tooltip', 'Anwenden', '.dxf', 'de')).toBe('Die geöffnete Zeichnung wird direkt mit „Anwenden“ geändert — Dateien für die Stapelspeicherung hinzufügen');
    expect(nothingToSaveBlockedText(['a', 'b', 'c', 'd', 'e'], 'en')).toBe('Nothing to save — a; b; c (+2 more). Fix those rows (filter “To check”) first.');
  });
});

describe('readerUnitsMessage', () => {
  it('leaves English and unrelated text unchanged', () => {
    expect(readerUnitsMessage('The DWG does not declare units — read as millimetres; check the size before cutting.', 'en')).toBe(
      'The DWG does not declare units — read as millimetres; check the size before cutting.',
    );
    expect(readerUnitsMessage('Something else.', 'de')).toBe('Something else.');
  });
});
