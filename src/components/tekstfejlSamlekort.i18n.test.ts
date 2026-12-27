import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/types';
import {
  SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, formatUi, loadAppLanguage, loadHelpLocale, trFmt, trUi, type AppLanguage,
} from '@core/i18n';
import { commandHistoryLine, commandPrompt, languageSwitchedLine } from '@core/commandDisplay';
import { getVisibleHelpVideos, searchHelpContent } from '@core/helpContent';
import { getRibbonTabLabel, getVisibleRibbonTabs } from '@core/featureRegistry';
import { scriptErrorText, staleNoteText } from '@core/scriptConsoleText';
import { createVerbFirstPickState } from '../engine/annotatePlacement';
import {
  ENGRAVE_KEYS, ENGRAVE_TITLE, engraveFitLabel, engraveHistoryLine, engraveWarning,
} from '../libs/cam/engraveStudioText';
import { SPLIT_KEYS, splitFolderSavedLog, splitFolderSavedNotice, splitPartsHistoryLine, splitTextActionSummary } from './splitPartsSaveText';
import { EngraveDialog } from './EngraveDialog';
import { SymbolLibraryBrowser } from './SymbolLibraryPanel';
import { UiLanguageProvider } from './UiLanguageContext';
import nestingSource from './NestingDialog.tsx?raw';
import appSource from '../App.tsx?raw';
import partDimensionsSource from '../libs/core/partDimensions.ts?raw';

// Tekstfejl-samlekort (#327): the 17 collected text bugs from the translation and bank cards. Each block below is one
// numbered item of the card, and fails on the code before the fix.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const noop = () => {};
/** The same escaping React uses for text nodes and attribute values. */
const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.flatMap((l) => [loadAppLanguage(l), loadHelpLocale(l)]));
});

/** Translations that are rightly the same word as the English (checked by a native-language translator). */
const SAME_AS_ENGLISH = new Set([
  'de:Text: {error}', 'sv:Text: {error}', 'sv:Extra text: {error}', 'nl:Recent', 'fr:Annotation',
  ...['es', 'it', 'pt', 'nl', 'pl', 'tr'].map((l) => `${l}:HVAC`),
]);

/** Every key under `ctx::` holds a translation in each language, with the same placeholders. */
function expectCatalog(keys: Iterable<string>, ctx: string, sameOk: readonly string[] = []) {
  for (const k of keys) {
    const key = `${ctx}::${k}`;
    expect(UI_TRANSLATIONS.en[key], `en.json: ${key}`).toBe(k);
    for (const lang of OTHER_LANGS) {
      const value = UI_TRANSLATIONS[lang][key];
      expect(value?.trim(), `${lang}.json: ${key}`).toBeTruthy();
      if (!sameOk.includes(k) && !SAME_AS_ENGLISH.has(`${lang}:${k}`)) expect(value, `${lang}.json still English: ${key}`).not.toBe(k);
      for (const name of k.match(/\{\w+\}/g) ?? []) expect(value, `${lang}.json lost ${name}: ${key}`).toContain(name);
    }
  }
}

describe('tekstfejl-samlekort (#327)', () => {
  it('(1) the engraving studio shows its own title, columns, fit labels and warnings in the UI language', () => {
    expectCatalog(ENGRAVE_KEYS, 'engrave', ['Center', '{token}: {error}']);
    const doc = createBlankDocument('Plate', 'mm');
    for (const lang of ['da', 'de'] as const) {
      const markup = renderToStaticMarkup(createElement(UiLanguageProvider, {
        lang,
        children: createElement(EngraveDialog, {
          doc, drawingFileName: 'Plate.dxf', onApplyDoc: noop, onStartCanvasPlace: noop, onDownload: noop, onLog: noop, onClose: noop,
        }),
      }));
      expect(markup, lang).not.toContain(html(ENGRAVE_TITLE));
      expect(markup, lang).toContain(html(trUi(ENGRAVE_TITLE, lang, 'engrave')));
      expect(markup, lang).not.toContain('>Engrave text<');
    }
    for (const lang of OTHER_LANGS) {
      expect(engraveFitLabel('scaled', lang), lang).not.toBe('Shrunk');
      const shrunk = 'Text shrunk from 6 mm to 4.5 mm to keep the 2 mm margin at this spot.';
      expect(engraveWarning(shrunk, lang), lang).not.toBe(shrunk);
      expect(engraveWarning(shrunk, lang), lang).toContain('4.5 mm');
    }
    expect(engraveFitLabel('scaled', 'en')).toBe('Shrunk');
    expect(engraveHistoryLine('ENGRAVETEXT: Studio opened (1 file).', 'en')).toBeNull();
  });

  it('describes the ZIP text action in the same language as the split dialog', () => {
    const profile = { textAction: 'move-to-property', freeFieldName: ' PartInfo ', targetTextLayer: 'ETCH' } as const;
    expect(splitTextActionSummary(profile, 'da')).toBe('Tekst → PartInfo');
    for (const lang of ['en', ...OTHER_LANGS] as const) {
      expect(splitTextActionSummary(profile, lang)).toBe(trUi('Text → ', lang) + 'PartInfo');
      expect(splitTextActionSummary({ ...profile, textAction: 'move-to-layer' }, lang)).toContain('ETCH');
      expect(splitTextActionSummary({ ...profile, textAction: 'keep' }, lang)).toBe(trUi('Keep text', lang));
      expect(splitTextActionSummary({ ...profile, textAction: 'delete-only' }, lang)).toBe(trUi('Delete text', lang));
    }
  });

  it('(2) Split Parts names 1 file and N files instead of "file(s)", in every language and in the history', () => {
    expectCatalog(SPLIT_KEYS, 'split');
    expect(splitFolderSavedLog(1, 1, 'parts', 0)).toBe('SPLITPARTS: Saved 1/1 file to folder "parts".');
    expect(splitFolderSavedLog(3, 3, 'parts', 1)).toBe('SPLITPARTS: Saved 3/3 files to folder "parts" (1 auto-renamed to preserve existing files).');
    for (const lang of ['en', ...OTHER_LANGS] as const) {
      expect(splitFolderSavedNotice({ written: 1, total: 1, failed: 0, renamed: 0, folder: 'parts' }, lang), lang).not.toContain('(s)');
      expect(splitFolderSavedNotice({ written: 2, total: 2, failed: 0, renamed: 0, folder: 'parts' }, lang), lang).not.toContain('(s)');
    }
    for (const lang of OTHER_LANGS) {
      const line = splitFolderSavedLog(2, 2, 'parts', 0);
      expect(splitPartsHistoryLine(line, lang), lang).not.toBe(line);
      expect(commandHistoryLine(line, lang), lang).toContain('"parts"');
      expect(commandHistoryLine(line, lang), lang).not.toContain('Saved');
    }
  });

  it('(3) the remaining feedback keys are translated in all 12 languages', () => {
    const keys = ['feedback.back.tool', 'feedback.back.drawing', 'feedback.copySummary', 'feedback.copySummary.done',
      'feedback.error.bugEmpty', 'feedback.error.featureEmpty'];
    for (const key of keys) {
      for (const lang of OTHER_LANGS) {
        expect(UI_TRANSLATIONS[lang][key], `${lang}: ${key}`).not.toBe(UI_TRANSLATIONS.en[key]);
        for (const name of UI_TRANSLATIONS.en[key].match(/\{\w+\}/g) ?? []) expect(UI_TRANSLATIONS[lang][key]).toContain(name);
      }
    }
  });

  it('(4) Paper Space and other Desk2D run errors in the Scripts panel follow the UI language', () => {
    const js = 'Paper Space is active ("Layout1"): JavaScript macros change Model Space geometry. Switch to Model Space (click "Model") and run again.';
    const lisp = 'Line 3: Paper Space is active ("Layout1"): (command "LINE") targets Model Space geometry. Switch to Model Space (MSPACE) first.';
    const ranBefore = 'Macro failed. (2 command(s) ran before the error)';
    for (const lang of OTHER_LANGS) {
      for (const text of [js, lisp, ranBefore, 'entdel: Paper Space is active. Switch to Model Space first.']) {
        expect(scriptErrorText(text, lang), `${lang}: ${text}`).not.toBe(text);
      }
      expect(scriptErrorText(js, lang)).toContain('"Layout1"');
      expect(scriptErrorText(lisp, lang)).toContain('(command "LINE")');
      expect(commandHistoryLine(`Run LISP: ${lisp}`, lang), lang).not.toContain('targets Model Space');
      expect(staleNoteText('layer "Holes" was frozen while the macro ran', lang), lang).toContain('"Holes"');
      expect(staleNoteText('layer "Holes" was frozen while the macro ran', lang), lang).not.toMatch(/may be out of date/);
    }
    expect(scriptErrorText(js, 'en')).toBe(js);
    // Errors from the LISP/JS engines themselves stay as written.
    expect(scriptErrorText('Unbalanced parentheses', 'da')).toBe('Unbalanced parentheses');
  });

  it('(5) the language-switch line in the history follows a later language change', () => {
    const line = languageSwitchedLine('de');
    expect(line).toBe('UI language switched to German (international CAD commands remain active).');
    expect(commandHistoryLine(line, 'en')).toBe(line);
    const da = commandHistoryLine(line, 'da');
    expect(da).not.toContain('UI language');
    expect(da).toContain(trUi('German', 'da', 'tekstfejl'));
    for (const lang of OTHER_LANGS) expect(commandHistoryLine(line, lang), lang).not.toBe(line);
    expect(appSource).toContain('appendLogs([languageSwitchedLine(language)])');
  });

  it('(6) the nesting result box uses the catalog for "Running…" and its other labels', () => {
    for (const label of ['Running…', 'Failed', 'Cancelled', 'Updating…', 'Scrap / Waste', 'Total Utilization']) {
      // No bare JSX text or string literal outside __tr(…) in the dialog.
      expect(nestingSource, label).not.toMatch(new RegExp(`(?<!__tr\\()['>]${label.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}['<]`));
    }
    expect(nestingSource).not.toContain('`Sheet ${');
    expectCatalog(['Failed', 'Cancelled', 'Updating…', 'Scrap / Waste', 'Total Utilization', 'Sheet {n} Yield'], 'tekstfejl');
    expect(formatUi(trUi('Sheet {n} Yield', 'de', 'tekstfejl'), { n: 2 })).toContain('2');
  });

  it('(7) F1/Academy film summaries are translated in all 12 languages', () => {
    const english = getVisibleHelpVideos(true, 'en');
    expect(english.length).toBeGreaterThanOrEqual(98);
    for (const lang of OTHER_LANGS) {
      const videos = getVisibleHelpVideos(true, lang);
      const stillEnglish = videos.filter((v, i) => v.summary === english[i].summary).map((v) => v.slug);
      expect(stillEnglish, lang).toEqual([]);
    }
  });

  it('(8) the ERASE history line is singular for 1 object and follows the UI language', () => {
    expect(appSource).not.toContain('ERASE: Deleted ${rm.size} object(s).');
    const one = 'ERASE: Deleted 1 object. (Type OOPS to restore.)';
    const many = 'ERASE: Deleted 3 objects. (Type OOPS to restore.)';
    const legacy = 'ERASE: Deleted 3 object(s). (Type OOPS to restore.)';
    for (const lang of OTHER_LANGS) {
      for (const line of [one, many, legacy]) {
        expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
        expect(commandHistoryLine(line, lang)).toContain('OOPS');
      }
      expect(commandHistoryLine(many, lang)).toContain('3');
    }
  });

  it('(9) "1 dimension labels" becomes singular', () => {
    expect(partDimensionsSource).toContain("'1 dimension label needs review. Inspect the preview before export.'");
    const one = '1 dimension label needs review. Inspect the preview before export.';
    for (const lang of OTHER_LANGS) {
      expect(commandHistoryLine(one, lang), lang).not.toBe(one);
      expect(commandHistoryLine(one, lang), lang).toBe(trFmt('{count} dimension label needs review. Inspect the preview before export.', { count: 1 }, lang, 'smartdim'));
    }
  });

  it('(10) the PLINE start prompt and the created/closed lines are translated', () => {
    for (const lang of OTHER_LANGS) {
      expect(commandPrompt({ prompt: 'PLINE Specify start point:' }, lang), lang).not.toContain('Specify start point');
      expect(commandPrompt({ prompt: 'PLINE Specify start point:' }, lang), lang).toMatch(/^PLINE /);
      for (const line of ['PLINE created (4 vertices).', 'PLINE closed (5 vertices).']) {
        expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
        expect(commandHistoryLine(line, lang)).toMatch(/[45]/);
      }
    }
  });

  it('(11) LINE [Close/Undo] uses the option words and names the key to type', () => {
    const options = [{ label: 'Close', keyword: 'C' }, { label: 'Undo', keyword: 'U' }];
    for (const lang of OTHER_LANGS) {
      const prompt = commandPrompt({ prompt: 'LINE Specify next point or [Close/Undo]:', name: 'LINE', options }, lang);
      expect(prompt, lang).not.toMatch(/\[Close\/Undo\]|Specify next point/);
      expect(prompt, lang).toContain('(C)');
      expect(prompt, lang).toContain('(U)');
    }
  });

  it('(12) the F1 tab list uses the tab names the Ribbon shows, also on de, fr, it, pl, pt and sv', () => {
    const tabs = getVisibleRibbonTabs(false).filter((t) => t !== 'poweredit');
    for (const lang of ['da', 'de', 'fr', 'it', 'pl', 'pt', 'sv'] as const) {
      const article = searchHelpContent('ribbon', [], false, lang).articles.find((a) => a.id === 'getting-started-overview');
      expect(article, lang).toBeTruthy();
      const step = article!.steps[1];
      for (const t of tabs) expect(step, `${lang}: ${t}`).toContain(getRibbonTabLabel(t, lang));
    }
    expect(getRibbonTabLabel('output', 'da')).toBe('Eksport');
  });

  it('(13) the Symbol Library category tabs and empty texts follow the UI language', () => {
    const labels = ['Recent', '★ Favorites', 'Doors & Windows', 'Furniture', 'Plumbing', 'Mechanical', 'ISO Bolts & Gears', 'Annotation', 'My Blocks'];
    expectCatalog(labels, 'tekstfejl');
    for (const lang of ['da', 'de'] as const) {
      const markup = renderToStaticMarkup(createElement(UiLanguageProvider, {
        lang, children: createElement(SymbolLibraryBrowser, { doc: createBlankDocument(), onPlaceSymbol: noop }),
      }));
      // "My Blocks" only shows once the drawing has blocks of its own; its catalog entry is checked above.
      for (const label of labels.filter((l) => l !== 'My Blocks')) {
        expect(markup, `${lang}: ${label}`).toContain(html(trUi(label, lang, 'tekstfejl')));
      }
      expect(markup, lang).not.toContain('>Doors &amp; Windows<');
    }
  });

  it('(14) the shared verb-first pick step and its count are translated, with 1 and N', () => {
    const state = createVerbFirstPickState('QDIM', 'the objects to dimension (holes, lines, edges)').nextState!;
    for (const lang of OTHER_LANGS) {
      const prompt = commandPrompt(state, lang);
      expect(prompt, lang).toMatch(/^QDIM: /);
      expect(prompt, lang).not.toMatch(/\bSelect\b|on the canvas|holes, lines, edges/);
      for (const line of ['QDIM: 1 object(s) selected.', 'QDIM: 3 object(s) selected.']) {
        expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
        expect(commandHistoryLine(line, lang)).not.toContain('(s)');
      }
      const picked = commandPrompt({ prompt: 'QDIM 2 object(s) selected — click more or press Enter:' }, lang);
      expect(picked, lang).not.toMatch(/selected|click more/);
    }
  });

  it('(15) the REDO history line says what happened in the UI language', () => {
    expect(commandHistoryLine('REDO', 'en')).toBe('REDO');
    // Director's decision (udvikling-opstart-01): the translated sentence from #284, without REDO or UNDO in front.
    for (const lang of OTHER_LANGS) {
      for (const [line, english] of [['REDO', 'Redid'], ['UNDO', 'Undid']] as const) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).toBe(trUi(line, lang, 'history'));
        expect(shown, `${lang}: ${line}`).toMatch(/\S/);
        expect(shown, `${lang}: ${line}`).not.toMatch(/^(UNDO|REDO)\b/);
        expect(shown, `${lang}: ${line}`).not.toContain(english);
      }
    }
  });

  it('(16) ZOOM WINDOW no longer shows the English word WINDOW', () => {
    for (const lang of OTHER_LANGS) {
      expect(commandPrompt({ prompt: 'ZOOM WINDOW Specify first corner:' }, lang), lang).not.toContain('WINDOW');
      expect(commandPrompt({ prompt: 'ZOOM WINDOW Specify first corner:' }, lang), lang).toMatch(/^ZOOM /);
      expect(commandHistoryLine('ZOOM WINDOW: Specify first corner of window.', lang), lang).not.toContain('WINDOW');
    }
  });

  it('(17) the close dialog names the block and drawing in the UI language', () => {
    expect(appSource).not.toContain('? `block "${targetTab.beditSession.blockName}" in ');
    for (const lang of OTHER_LANGS) {
      const label = trFmt('block "{block}" in "{drawing}"', { block: 'Bolt', drawing: 'Plate.dwg' }, lang, 'tekstfejl');
      expect(label, lang).not.toMatch(/^block "Bolt" in /);
      expect(label).toContain('"Bolt"');
      expect(label).toContain('"Plate.dwg"');
    }
  });

  it('keeps English unchanged', () => {
    expect(commandPrompt({ prompt: 'PLINE Specify start point:' }, 'en')).toBe('PLINE Specify start point:');
    expect(commandHistoryLine('QDIM: 3 object(s) selected.', 'en')).toBe('QDIM: 3 object(s) selected.');
    expect(commandHistoryLine('UNDO', 'en')).toBe('UNDO');
  });
});
