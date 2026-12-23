import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, trBi, type AppLanguage } from './i18n';
import { duplicatePendingBlockText, dwgOmittedText } from './saveExportText';
import appSource from '../../App.tsx?raw';

// oversaet-gem-eksport: save and export messages in App.tsx fell back to English in every UI language but Danish,
// because their trBi() phrases were missing from the UI catalogs.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en' | 'da'> => l !== 'en' && l !== 'da');

/** English source and inline Danish wording, exactly as App.tsx passes them to trBi(). */
const SAVE_EXPORT: ReadonlyArray<readonly [string, string]> = [
  ['The drawing changed after this download. Save again.', 'Tegningen er ændret efter denne download. Gem igen.'],
  ['Save All stopped', 'Gem alle stoppet'],
  ['Hidden objects in DWG', 'Skjulte objekter i DWG'],
  ['Save .f2d copy', 'Gem .f2d-kopi'],
  ['Review drawing', 'Gennemgå tegning'],
  ['Drawing changed. Check it before saving.', 'Tegningen er ændret. Kontrollér den før gemning.'],
  ['Check the downloaded .f2d copy. DWG unchanged.', 'Kontrollér den hentede .f2d-kopi. DWG er uændret.'],
  ['Saved a .f2d copy. DWG unchanged.', 'En .f2d-kopi er gemt. DWG er uændret.'],
  ['Create a static DXF copy?', 'Opret en statisk DXF-kopi?'],
  ['Create DXF copy', 'Opret DXF-kopi'],
  ['Saved DWG', 'Gemt DWG'],
  ['DXF not saved', 'DXF blev ikke gemt'],
  ['Saved DXF', 'Gemt DXF'],
  ['Saved project', 'Gemt projekt'],
  ['Exported DWG copy · ', 'DWG-kopi gemt · '],
  ['DWG export failed · ', 'DWG-eksport mislykkedes · '],
  ['Copy saved · ', 'Kopi gemt · '],
  ['Folder selection cancelled. Retry or use Save All to download instead.', 'Mappevalg afbrudt. Prøv igen, eller hent filerne med Gem alle.'],
  ['Batch export notice', 'Bemærkning ved batch-eksport'],
  ['BEDIT: Finish block editing with BSAVE or BCLOSE before switching to a layout.', 'BEDIT: Afslut blokredigeringen med BSAVE eller BCLOSE, før du skifter til et layout.'],
  ['Opened Connect AI Agent. Check connection options for this edition.', 'Forbind AI-agent er åbnet. Se mulighederne for denne udgave.'],
  ['From template', 'Fra skabelon'],
  ['Grip edit applied.', 'Grebsændring udført.'],
];
/** Names and file types that must stay as they are in every translation. */
const KEEP = ['DWG', 'DXF', '.f2d', 'BEDIT', 'BSAVE', 'BCLOSE'];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => loadAppLanguage(l)));
});

describe('save and export messages in every UI language', () => {
  it('lists the wording App.tsx actually shows', () => {
    for (const [en, da] of SAVE_EXPORT) {
      const call = new RegExp(`trBi\\(\\s*(["'])${esc(en)}\\1,\\s*(["'])${esc(da)}\\2`);
      expect(call.test(appSource), `App.tsx calls trBi(${JSON.stringify(en)}, ${JSON.stringify(da)})`).toBe(true);
    }
  });

  it('keeps the English and Danish wording byte for byte', () => {
    for (const [en, da] of SAVE_EXPORT) {
      expect(trBi(en, da, 'en')).toBe(en);
      expect(trBi(en, da, 'da')).toBe(da);
      expect(UI_TRANSLATIONS.da[en], `[da] ${en}`).toBe(da);
    }
    expect(dwgOmittedText(3, 'en')).toBe('DWG omits 3 hidden object(s).');
    expect(dwgOmittedText(3, 'da')).toBe('DWG-kopien udelader 3 skjulte objekter.');
    expect(duplicatePendingBlockText('Door', 'en')).toBe('The copy does not include the unsaved edit of block "Door". Save the block (BSAVE), then duplicate again.');
    expect(duplicatePendingBlockText('Door', 'da')).toBe('Kopien er uden den ugemte ændring af blokken "Door". Gem blokken (BSAVE), og kopiér igen.');
  });

  it('translates every message in the other UI languages', () => {
    expect(trBi('Save All stopped', 'Gem alle stoppet', 'de')).toBe('Alle speichern angehalten');
    expect(trBi('DWG export failed · ', 'DWG-eksport mislykkedes · ', 'de')).toBe('DWG-Export fehlgeschlagen · ');
    for (const lang of OTHER_LANGS) {
      for (const [en, da] of SAVE_EXPORT) {
        const text = trBi(en, da, lang);
        expect(text, `[${lang}] ${en}`).not.toBe(en);
        expect(UI_TRANSLATIONS[lang][en], `[${lang}] ${en} is in the catalog`).toBe(text);
        for (const word of KEEP) if (en.includes(word)) expect(text, `[${lang}] ${en} keeps ${word}`).toContain(word);
        if (en.endsWith(' · ')) expect(text, `[${lang}] ${en} is still a prefix`).toMatch(/ · $/);
      }
      const omitted = dwgOmittedText(3, lang);
      expect(omitted, `[${lang}] DWG omits`).not.toBe(dwgOmittedText(3, 'en'));
      expect(omitted, `[${lang}] DWG omits`).toContain('3');
      const pending = duplicatePendingBlockText('Door', lang);
      expect(pending, `[${lang}] pending block`).not.toBe(duplicatePendingBlockText('Door', 'en'));
      expect(pending, `[${lang}] pending block`).toContain('Door');
      expect(pending, `[${lang}] pending block`).toContain('BSAVE');
    }
  });
});
