import { beforeAll, describe, expect, it } from 'vitest';
import { svgImportSummary } from '../../components/SvgImportDialog';
import { importSvgToCadDocument } from '../export/svgImporter';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trBi, trFmt, type AppLanguage } from './i18n';
import { batchNotice, copyWarning, interruptedSave, saveAllError, saveDetail } from '../export/saveNotice';

// oversaet-rest-app-01: the history lines the app writes itself (App.tsx), the save notices (saveNotice.ts,
// drawingDwg.ts) and the lines UT R1 of bank-f-033-02 found (F4 save/export, F5 SHAREVIEWER/IMPORTREDLINES/
// PREEXPORTAUDIT dialog, F6 MEASUREGEOM/SMARTDIM, F8 PURGE) are shown in every UI language. Names, numbers and
// command names stay as written.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
type NodeFs = { readFileSync: (path: string, enc: 'utf8') => string };
let appSource = '';

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const fs = (await import(/* @vite-ignore */ fsModule)) as NodeFs;
  appSource = fs.readFileSync('src/App.tsx', 'utf8');
});

const translatedEverywhere = (lines: readonly string[]) => OTHER_LANGS.flatMap((lang) => lines
  .filter((line) => commandHistoryLine(line, lang) === line).map((line) => `${lang}: ${line}`));

describe('app history lines in the UI language (oversaet-rest-app-01)', () => {
  it('translates the SHAREVIEWER privacy line first, keeping the file name (F5)', () => {
    const line = 'SHAREVIEWER: Saved "Plan 2_review.html" on this computer (nothing is uploaded).';
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toBe(line);
      expect(shown, lang).toContain('"Plan 2_review.html"');
      expect(shown, lang).toMatch(/^SHAREVIEWER/);
    }
    expect(commandHistoryLine(line, 'de')).toContain('hochgeladen');
    expect(commandHistoryLine(line, 'da')).toContain('upload');
    expect(commandHistoryLine(line, 'en')).toBe(line);
  });

  // F4: what the Output tab writes when a drawing is saved or exported (also as a browser download).
  const SAVE_LINES = [
    'Download started for “Drawing1.dwg”.',
    'Download started for “Drawing1.f2d”.',
    'Saved DWG "Plan.dwg" (AC1015, 20480 bytes).',
    'Saved DXF "Plan.dxf".',
    'Saved project "Plan.f2d".',
    'Exported ASCII DXF "Drawing1.dxf" (3 entities, 7 layers).',
    'Exported ASCII DXF "Drawing1.dxf" (1 entity, 1 layer).',
    'Exported Vector SVG "Drawing1.svg".',
    'Exported viewport snapshot "Drawing1.png".',
    'Exported "Part A.dxf".',
    'Exported "Part A.dxf" (1200 bytes).',
    'Exported DWG copy · Plan.dwg',
    'DWG omits 1 hidden object(s).',
    'DWG omits 4 hidden object(s).',
    'SAVEAS: Saved "Plan.dwg" (20480 bytes).',
    'SAVEAS: Download started for "Plan.dwg" (20480 bytes).',
    'SAVEALL: Saved Desk2D drawings.zip',
    'SAVEALL: Download started for Desk2D drawings.zip',
    'SAVEAS cancelled. The drawing was closed.',
    'SAVEAS cancelled. No drawing was chosen, so nothing was saved.',
    'Save error (Plan.dwg): Could not write file.',
    'DWGOUT: Cancelled — "Plan" has 2 hidden object(s).',
    'WBLOCK: Cancelled — "Plan" has 1 hidden object(s).',
    'BATCHEXPORT: Exported 3 drawing(s) to "batch.zip" (5000 bytes).',
    'EXPORTALLPDF: Exported 1 sheet(s) to "sheets.pdf" (5000 bytes).',
    'Batch export error: Out of memory',
    'SAVEGIT: Saved deterministic Git-friendly "Plan.f2d".',
  ];
  it('translates the save and export lines on every language, keeping file names and sizes (F4)', () => {
    expect(translatedEverywhere(SAVE_LINES)).toEqual([]);
    for (const lang of ['de', 'fr', 'pl'] as const) {
      expect(commandHistoryLine('Download started for “Drawing1.dwg”.', lang), lang).toContain('“Drawing1.dwg”');
      expect(commandHistoryLine('Exported ASCII DXF "Drawing1.dxf" (3 entities, 7 layers).', lang), lang).toMatch(/"Drawing1\.dxf".*3.*7/);
      expect(commandHistoryLine('SAVEAS: Saved "Plan.dwg" (20480 bytes).', lang), lang).toContain('20480');
    }
    // Danish keeps the wording it already had.
    expect(commandHistoryLine('Download started for “Drawing1.dwg”.', 'da')).toBe('Overførsel startet for “Drawing1.dwg”.');
    expect(commandHistoryLine('Exported ASCII DXF "D.dxf" (3 entities, 7 layers).', 'da')).toBe('DXF eksporteret: "D.dxf" (3 objekter, 7 lag).');
  });

  it('picks singular or plural in the save lines', () => {
    expect(commandHistoryLine('Exported ASCII DXF "D.dxf" (1 entity, 1 layer).', 'de'))
      .not.toBe(commandHistoryLine('Exported ASCII DXF "D.dxf" (2 entities, 2 layers).', 'de').replace(/2/g, '1'));
    expect(commandHistoryLine('DWG omits 1 hidden object(s).', 'de')).not.toMatch(/\(e\)|\(s\)/);
  });

  // F5, F6 and F8 lines the app (or the PREEXPORTAUDIT dialog and SMARTDIM) writes.
  const UT_LINES = [
    'SHAREVIEWER: Send the file to your client. They open it in any browser, draw or add notes, click "Save my comments" and send the .json file back — then use Import Markups (IMPORTREDLINES).',
    'IMPORTREDLINES: Open the drawing outside Block Editor, then try again.',
    'IMPORTREDLINES: Could not import "notes.json": unknown problem',
    'IMPORTREDLINES: The drawing changed before import. Open the intended drawing and try again.',
    'IMPORTREDLINES: Imported 1 comment from Anna into "Review 1". Find it in View › Review Trace.',
    'IMPORTREDLINES: Imported 5 comments from Anna into "Review 1". Find it in View › Review Trace.',
    'IMPORTREDLINES: Skipped 1 empty or damaged comment.',
    'IMPORTREDLINES: Skipped 3 empty or damaged comments.',
    'IMPORTREDLINES: Not imported — "notes.json" belongs to another drawing.',
    'IMPORTREDLINES: Not imported — "notes.json" belongs to "Office".',
    'IMPORTREDLINES: Could not read "notes.json". Choose the .json file saved from the review page.',
    'PREEXPORTAUDIT: A review trace is active. Exit it first to change the drawing.',
    'PREEXPORTAUDIT: Loose line ends: selected 2 object(s).',
    'PREEXPORTAUDIT: Loose line ends: zoomed to 1 place(s).',
    'Drawing changed. Check the cleanup preview again.',
    'MEASUREGEOM (Quick Measure): ON — hover cursor inside geometry for live distances.',
    'MEASUREGEOM (Quick Measure): ON.',
    'MEASUREGEOM (Quick Measure): OFF.',
    'Incomplete outline or circle outside the part. Select one closed outline and its holes.',
    'Select the part outline and its holes.',
    'Separate outlines or gaps. Select one part or extend the edges to meet at the corners.',
    'Smart Dimension cancelled.',
    'Choose Apply, Pick part, Auto, From datum (Baseline), Chain or Cancel.',
    'Smart Dimension: 6 dimensions, 2 centre lines. Check references and other features. Ctrl+Z undoes.',
    'Smart Dimension: 1 dimension, 0 centre lines. Check references and other features. Ctrl+Z undoes.',
    'PURGE: Found 6 unused layer(s) and 0 unused block(s) — review in panel.',
    'PURGE: Found 1 unused layer(s) and 1 unused block(s) — review in panel.',
    'PURGE: No unused layers or block definitions found.',
    'PURGE is not available inside Block Editor (BEDIT). Save or close the block first.',
    'TRACE mode active: click Exit Trace in the blue bar, then run PURGE on the base drawing.',
  ];
  it('translates the share, import, Quick Measure, Smart Dimension and Purge lines (F5, F6, F8)', () => {
    expect(translatedEverywhere(UT_LINES)).toEqual([]);
    const purge = commandHistoryLine('PURGE: Found 6 unused layer(s) and 0 unused block(s) — review in panel.', 'pl');
    expect(purge).toMatch(/^PURGE/);
    expect(purge).toMatch(/6/);
    expect(purge).not.toContain('review in panel');
  });

  // Every history line App.tsx writes (appendLogs([...])), filled in like the other history guards. The lines
  // of the other open cards stay listed here, with their owner, and are not checked.
  const OTHER_CARDS = new Set([
    // tekstfejl-samlekort-01 (TEAM 04): Scripts panel, ERASE history, select step, engraving studio, SplitParts.
    'Script console closed to show the result — your code is kept (Tools → LISP / Run Script / JS Macro).',
    'TRACE mode active: base drawing is protected (read-only). Exit Trace to erase base geometry.',
    '2: Select objects on the canvas and press Enter.',
    'ENGRAVE: Switch to Model Space before placing engraving text.',
    'ENGRAVE: Click inside the part to place "2" (R = rotate +90°, Esc = cancel) — the studio comes back afterwards.',
    'ENGRAVE: Click inside the part to place "2" (R = rotate +90°, Esc = cancel).',
    'SPLITPARTS: Active drawing cleanup requires Model Space with no active Trace overlay.',
    // Lines of features that came into the shared version alongside this card (integration udvikling-opstart-01):
    // Academy Mode and AI script help (team/380). Sketch Dim and the nesting remnant are checked (tekstfejl-samlekort-2).
    'Academy Mode ON: start a command (for example LINE) to see its short video on the right. Turn it off in View → Academy.',
    // academy-visning (333): the OFF line names the way back.
    'Academy Mode OFF. Turn it on again in View → Academy.',
    'ACADEMY: Academy Mode is a Preview feature. Turn on Settings → Show Preview / Experimental Features first.',
    'ACADEMY: Panel closed. It opens again at your next command. Turn Academy off in View → Academy.',
    'Opened AI script help in Scripts & Macros. Describe the task; nothing runs until you click Run.',
  ]);
  // Lines the scan cannot fill in (a nested template or a value that must be a command or a noun), with real examples.
  const DYNAMIC: Record<string, string[]> = {
    // pdf-import-side-01: the page and scale the import used.
    'PDFIMPORT: Used 2 at 2 (2). Check a known length with DIST; Calibrate Scale (CALIBRATE) corrects it.': [
      'PDFIMPORT: Used page 1 of 2 at 1:50 (mm). Check a known length with DIST; Calibrate Scale (CALIBRATE) corrects it.',
      'PDFIMPORT: Used 2 pages side by side at 1:20 (m). Check a known length with DIST; Calibrate Scale (CALIBRATE) corrects it.'],
    // tekstfejl-samlekort-2: the singular/plural choices give each combination; all are the one AIIMPORT summary line.
    ...Object.fromEntries(['artboard', 'artboards'].flatMap((a) => ['vector2', 'vectors2'].flatMap((v) => ['text2', 'texts2'].map((t) => [
      `AIIMPORT: Imported "2" [2] (2 ${a}, 2 ${v}, 2 ${t}).`, [
        'AIIMPORT: Imported "logo.ai" [PDF-compatible .ai] (1 artboard, 40 vectors, 3 texts).',
        'AIIMPORT: Imported "logo.ai" [Legacy PostScript .ai] (2 artboards, 40 vectors (2 circles, 1 arc), 1 text — 2 layers: Cut, Engrave).'],
    ])))),
    'Download started for ': ['Download started for “Plan.dwg”.'],
    'IMPORTREDLINES: Not imported — "2" belongs to 2.': ['IMPORTREDLINES: Not imported — "notes.json" belongs to another drawing.',
      'IMPORTREDLINES: Not imported — "notes.json" belongs to "Office".'],
    'OOPS: Restored 2 erased object(s)${': ['OOPS: Restored 2 erased object(s).', 'OOPS: Restored 1 erased object(s) and 2 constraint(s).'],
    'TRACE: Exited active review trace. New objects now draw on the base model.${': [
      'TRACE: Exited active review trace. New objects now draw on the base model.',
      'TRACE: Exited active review trace. New objects now draw on the base model. (The unfinished LINE was cancelled.)'],
    'BSAVE: Saved 2 to "2". All inserts updated.': ['BSAVE: Saved 3 objects to "Door". All inserts updated.',
      'BSAVE: Saved 1 object and 2 fields to "Tag". All inserts updated.'],
    'TRACE mode active: exit Trace before placing 2.': ['TRACE mode active: exit Trace before placing table (3×4).',
      'TRACE mode active: exit Trace before placing GD&T frame.', 'TRACE mode active: exit Trace before placing objects.'],
    '2: Switch to the Model tab to place the 2, then open the dialog again (your values are kept).': [
      'TABLE: Switch to the Model tab to place the table (3×4), then open the dialog again (your values are kept).',
      'FIELD: Switch to the Model tab to place the field "Part no.", then open the dialog again (your values are kept).',
      'DATALINK: Switch to the Model tab to place the linked table (2×5), then open the dialog again (your values are kept).'],
    '2: Could not bridge gap — close the outline manually.': ['HATCH: Could not bridge gap — close the outline manually.'],
    '2: Filled area using one-shot 2 2 gap tolerance (permanent HPGAPTOL unchanged).': [
      'HATCH: Filled area using one-shot 0.5 mm gap tolerance (permanent HPGAPTOL unchanged).'],
    '2 runs 2, a LISP command that is not loaded in this drawing. Load it in Tools → LISP (or tick "Load in every drawing" there).': [
      'DD runs DRAWDOOR, a LISP command that is not loaded in this drawing. Load it in Tools → LISP (or tick "Load in every drawing" there).'],
    '2 is not available inside Block Editor (BEDIT) — save or close the block first.': [
      'LAYOUT is not available inside Block Editor (BEDIT) — save or close the block first.'],
    'Paper Space is active ("2"): "2" targets Model Space geometry. Switch to Model Space (click "Model" or type MSPACE) first.': [
      'Paper Space is active ("Layout 1"): "MOVE" targets Model Space geometry. Switch to Model Space (click "Model" or type MSPACE) first.'],
    'ARRAYPATH: Selected 2 on layer 2 as path curve.': ['ARRAYPATH: Selected LINE on layer Walls as path curve.'],
    'ARRAYPATH: Created 2 associative copies along 2.': ['ARRAYPATH: Created 4 associative copies along SPLINE.'],
    '*Cancel* 2 — the review trace changed, so the unfinished command was ended.': [
      '*Cancel* LINE — the review trace changed, so the unfinished command was ended.'],
    '*Cancel transparent 2* — Resuming 2: 2': ['*Cancel transparent ZOOM* — Resuming LINE: Specify next point or [Undo]:'],
    'Warning: "2" — 2 Laser Cleanup asks you to resolve the unit declaration.': [
      'Warning: "plate.dxf" — The DXF declares its units as microns ($INSUNITS 13), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Laser Cleanup asks you to resolve the unit declaration.'],
    '2: Click on the drawing to place (OSNAP active, Esc to cancel).': ['TOLERANCE: Click on the drawing to place (OSNAP active, Esc to cancel).'],
    'Settings: Default new drawing file type set to .2 (2).': ['Settings: Default new drawing file type set to .dwg (DWG).'],
    'Dynamic Block grip updated on 2.': ['Dynamic Block grip updated on e42.'],
    // UT r1: the short lines whose middle the scan fills with a number.
    'SAVEAS: 2 "2" (2 bytes).': ['SAVEAS: Saved "Plan.dwg" (20480 bytes).', 'SAVEAS: Download started for "Plan.dwg" (20480 bytes).'],
    'EXPORTALLPDF: Exported 2 2 to "2" (2 bytes).': ['EXPORTALLPDF: Exported 3 sheet(s) to "sheets.pdf" (5000 bytes).'],
    'BATCHEXPORT: Exported 2 2 to "2" (2 bytes).': ['BATCHEXPORT: Exported 1 drawing(s) to "batch.zip" (5000 bytes).'],
    'XATTACH: Loaded "2" (2 objects). 2': ['XATTACH: Loaded "site.dxf" (12 objects). Specify insertion point:'],
    'PLACEBLOCK: Done (2 placed)2.': ['PLACEBLOCK: Done (3 placed).', 'PLACEBLOCK: Done (1 placed) — starting LINE.'],
    '2: Finished — starting 2.': ['ROOMTAG: Finished — starting LINE.'],
    // The message is already in the UI language (trBi).
    'CONSTRAINT: ${': [],
  };
  const LITERAL = /'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
  const sample = (template: string): string[] => {
    const ternary = /\$\{[^{}]*\?\s*'([^']*)'\s*:\s*'([^']*)'\s*\}/.exec(template);
    if (ternary) return [ternary[1], ternary[2]].flatMap((pick) => sample(template.replace(ternary[0], pick)));
    return [template.replace(/\$\{([^{}]*)\}/g, '2')];
  };
  const SENTENCE = /[a-z]{3,} [a-z]{2,}/;
  // UT r1: also the short lines with a single lowercase word ('BLOCK "Door" defined (12 entities).'). A message key
  // (one word, no space) is not a line.
  const SHORT = / [a-z]{3,}\b/;
  const appLines = () => [...new Set(appSource.split(/\bappendLogs\(\[/).slice(1)
    .map((call: string) => call.slice(0, call.search(/\]\s*[,)}]|\)\s*;/) + 1 || undefined))
    .flatMap((call: string) => [...call.matchAll(LITERAL)].map((m) => m[1] ?? m[2])).flatMap(sample)
    .filter((line) => (SENTENCE.test(line) || SHORT.test(line)) && !line.startsWith(' ') && !line.startsWith('> ') && !/\{\w+\}/.test(line))
    // Lines already written in the UI language (the Danish side of a trBi/uiLang choice).
    .filter((line) => !/[æøå]/.test(line))
    .filter((line) => !OTHER_CARDS.has(line))
    // A nested template the scan cannot fill in is cut after its "${" and looked up in DYNAMIC.
    .map((line) => (line.includes('${') ? line.slice(0, line.indexOf('${') + 2) : line)))]
    .flatMap((line) => DYNAMIC[line] ?? [line]);

  it('finds the app history lines in App.tsx', () => {
    expect(appLines()).toEqual(expect.arrayContaining([
      // The PURGE "Found …" line is built by purgeFoundText since it got singular and plural; purgeHistoryLine shows it.
      'SHAREVIEWER: Saved "2_review.html" on this computer (nothing is uploaded).',
      'Exported viewport snapshot "2.png".', 'BEDIT: Deleted block "2" and 2 model insertions.',
    ]));
    expect(appLines().length).toBeGreaterThanOrEqual(130);
  });

  it('has a translation for every history line App.tsx writes', () => {
    const english = translatedEverywhere(appLines());
    expect(english, english.join('\n')).toEqual([]);
  });
});

describe('Smart Dimension notes, imports and the download check (UT r1)', () => {
  it('translates the Smart Dimension notes and the tip after them (F6)', () => {
    const lines = [
      'Smart Dimension: Missing horizontal or vertical reference edges. Overall and position dimensions omitted. Align straight edges with the axes or dimension curved ends manually.',
      'Smart Dimension: The other dimensions are already in the drawing. Nothing added. To change method, undo Smart Dimension first (Ctrl+Z if it was your last edit).',
      'Smart Dimension: Block "Plate" has no definition in this drawing (or refers to itself): what it contains could not be measured. Nothing to add.',
      'Round part. Locate holes from the centre manually. Position dimensions were omitted.',
      'Partly selected. Up to 1 hole omitted. Check which circles belong to the part.',
      '3 internal or disconnected contours were not dimensioned. Check the outline.',
      'Missing X hole positions. Use a hole table or dimension a smaller selection.',
      'Overlapping hole counts possible for ⌀8. No new diameter label added. Select the complete part and check existing counts.',
    ];
    expect(translatedEverywhere(lines)).toEqual([]);
    const de = commandHistoryLine(lines[1], 'de');
    expect(de).toMatch(/^Intelligente Bemaßung: /);
    expect(de).not.toMatch(/Nothing|already/);
    expect(commandHistoryLine(lines[2], 'pl')).toContain('"Plate"');
    expect(commandHistoryLine(lines[7], 'fr')).toContain('⌀8');
    // A note this card did not translate is now translated by its own card (#327), so the whole line follows the
    // UI language rather than mixing languages.
    const mixed = commandHistoryLine('Smart Dimension: 2 dimension labels need review. Inspect the preview before export.', 'de');
    expect(mixed).toMatch(/^Intelligente Bemaßung: /);
    expect(mixed).not.toMatch(/need review|Inspect the preview/);
  });

  it('translates the SVG import summary with its counts and the decimal mark (svg-import-kurver-01)', () => {
    const lines = [
      'SVG imported: 3 objects, 44.98 × 25.93 mm.',
      'Not imported: Fills (outline kept): 1, Images: 2, Links to other files (not loaded): 3.',
      'Texts as single-line text (font not kept): 4.',
    ];
    expect(translatedEverywhere(lines)).toEqual([]);
    expect(commandHistoryLine(lines[0], 'da')).toBe('SVG importeret: 3 objekter, 44,98 × 25,93 mm.');
    const de = commandHistoryLine(lines[1], 'de');
    expect(de).toMatch(/: 1, .*: 2, .*: 3\.$/);
    expect(de).not.toMatch(/Fills|Images|Links/);
    expect(commandHistoryLine('Not imported: Something else: 1.', 'de')).toBe('Not imported: Something else: 1.');
    expect(commandHistoryLine(lines[0], 'en')).toBe(lines[0]);
  });

  it('translates the import summaries with their counts', () => {
    const pdf = commandHistoryLine('PDFIMPORT: Imported "plan.pdf" (1 page(s), 40 vectors, 3 texts).', 'de');
    expect(pdf).toContain('"plan.pdf"');
    expect(pdf).not.toMatch(/page\(s\)|vectors|texts/);
    const ai = commandHistoryLine('AIIMPORT: Imported "logo.ai" [Legacy PostScript .ai] (2 artboard(s), 40 vectors (2 circles, 1 arc), 1 texts — 2 layer(s): Cut, Engrave).', 'pl');
    expect(ai).toContain('Cut, Engrave');
    expect(ai).not.toMatch(/artboard|circles|layer\(s\)/);
    // pdf-import-bogstaver-01: how many pieces the import joined into how many texts, in every language.
    for (const lang of OTHER_LANGS) {
      for (const [line, texts] of [['PDFIMPORT: Joined 248 text pieces into 47 texts.', '47'], ['PDFIMPORT: Joined 3 text pieces into 1 text.', '1']] as const) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown, lang).toContain(line.includes('248') ? '248' : '3');
        expect(shown, lang).toContain(texts);
        expect(shown, lang).not.toMatch(/Joined|pieces/);
      }
    }
    expect(commandHistoryLine('PDFIMPORT: Joined 248 text pieces into 47 texts.', 'da')).toBe('PDFIMPORT: Samlede 248 tekststykker til 47 tekster.');
    expect(commandHistoryLine('BLOCK "Door" defined (12 entities).', 'de')).toContain('"Door"');
    expect(commandHistoryLine('BLOCK "Door" defined (12 entities).', 'de')).not.toContain('defined');
  });

  it('asks in the UI language whether a download finished (F4 banner)', async () => {
    // As App.tsx's downloadText: the app.history key, with the English text as fallback.
    const { formatUi, tUi } = await import('./i18n');
    const trFmt = (english: string, vars: { name: string }, lang: AppLanguage) => formatUi(tUi('app.history::' + english, lang, english), vars);
    const keys = ['Has “{name}” finished downloading? Click Download verified to remove the * from the tab.',
      'Check that “{name}” finished downloading and is in your folder before closing.'];
    for (const lang of OTHER_LANGS) {
      for (const key of keys) {
        const shown = trFmt(key, { name: 'Plan.dwg' }, lang);
        expect(shown, `${lang}: ${key}`).toContain('Plan.dwg');
        expect(shown, `${lang}: ${key}`).not.toBe(trFmt(key, { name: 'Plan.dwg' }, 'en'));
      }
    }
    expect(trFmt(keys[0], { name: 'Plan.dwg' }, 'da')).toBe('Er “Plan.dwg” hentet? Klik på Filen er hentet for at fjerne * fra fanen.');
    expect(trFmt(keys[1], { name: 'Plan.dwg' }, 'en')).toBe('Check that “Plan.dwg” finished downloading and is in your folder before closing.');
  });
});

describe('UT r2 findings in this card (oversaet-rest-app-01)', () => {
  it('shows the cancelled and failed Save All to folder in the UI language (bugs 1, 2)', () => {
    const cancelled = 'Folder selection cancelled. Retry or use Save All to download instead.';
    for (const lang of OTHER_LANGS) expect(trBi(cancelled, 'Mappevalg afbrudt. Prøv igen, eller hent filerne med Gem alle.', lang), lang).not.toBe(cancelled);
    expect(trBi(cancelled, 'x', 'da')).toBe('Mappevalg afbrudt. Prøv igen, eller hent filerne med Gem alle.');
    const err = new Error('Plan.dwg already exists. Choose an empty folder.');
    expect(saveAllError(err, 'en')).toBe('SAVEALL: Plan.dwg already exists. Choose an empty folder.');
    for (const lang of OTHER_LANGS) {
      expect(saveAllError(err, lang), lang).toContain('Plan.dwg');
      expect(saveAllError(err, lang), lang).not.toContain('already exists');
    }
    expect(saveAllError(new Error('Disk full'), 'de')).toBe('SAVEALL: Error: Disk full');
  });

  it('translates the single FIND replace, the redline import reason and the audit check name (bugs 3, 4, 5)', () => {
    const lines = [
      'FIND: Replaced 1 occurrence of "Hej" with "Tak".',
      'IMPORTREDLINES: Could not import "x.json": This is not a Desk2D markup file (Desk2D-Redlines version 1). Use the file saved from the review page.',
      'IMPORTREDLINES: Could not import "x.json": The file is larger than 5 MB.',
      'IMPORTREDLINES: Could not import "x.json": unknown problem',
    ];
    expect(translatedEverywhere(lines)).toEqual([]);
    for (const lang of OTHER_LANGS) {
      expect(commandHistoryLine(lines[1], lang), lang).not.toContain('This is not');
      expect(commandHistoryLine('PREEXPORTAUDIT: Loose line ends: selected 3 object(s).', lang), lang).not.toContain('Loose line ends');
      expect(commandHistoryLine('PREEXPORTAUDIT: Stacked block copies: zoomed to 1 place(s).', lang), lang).not.toContain('Stacked block');
    }
  });

  it('writes the Batch export DXF notes in the UI language (bug 7)', () => {
    const notice = 'Plan.dxf: leaders exported as polyline + solid arrowhead + text; tables exported as grid lines + text';
    expect(batchNotice(notice, 'en')).toBe(notice);
    expect(batchNotice(notice, 'da')).toBe('Plan.dxf: henvisningslinjer gemt som polylinje + udfyldt pilespids + tekst; tabeller gemt som gitterlinjer + tekst');
    for (const lang of OTHER_LANGS) {
      expect(batchNotice(notice, lang), lang).toMatch(/^Plan\.dxf: /);
      expect(batchNotice(notice, lang), lang).not.toMatch(/leaders exported|grid lines/);
    }
  });

  it('reads the English singular in the import and export lines (bug 12)', () => {
    const lines = ['SVGIMPORT: Imported "a.svg" (1 entity, 1 layer).', 'SVGIMPORT: Imported "a.svg" (3 entities, 1 layer).',
      'Exported ASCII DXF "D.dxf" (1 entity, 7 layers).'];
    expect(translatedEverywhere(lines)).toEqual([]);
    expect(commandHistoryLine(lines[2], 'da')).toBe('DXF eksporteret: "D.dxf" (1 objekt, 7 lag).');
    expect(commandHistoryLine('Exported ASCII DXF "D.dxf" (1 entity, 1 layer).', 'da')).toBe('DXF eksporteret: "D.dxf" (1 objekt, 1 lag).');
  });
});

describe('save notices in the UI language (saveNotice.ts, drawingDwg.ts)', () => {
  const plate = { fileName: 'Plate.dwg', notices: ['Parametric data omitted'], pendingBlock: false };
  it('writes the copy warning and the interrupted save in every language', () => {
    const en = copyWarning([plate], 'en', { log: true, snapshot: true, closing: true });
    expect(en).toBe('Content was changed or omitted. See the command history. This is an earlier snapshot. Save again. ' +
      'Also save as .f2d to retain Desk2D data. Tabs remain open because some changes are unsaved.');
    for (const lang of OTHER_LANGS) {
      expect(copyWarning([plate], lang, { log: true }), lang).not.toContain('Content was changed');
      expect(copyWarning([plate], lang, { log: true }), lang).toContain('.f2d');
      expect(copyWarning([{ ...plate, pendingBlock: true }], lang), lang).toContain('BSAVE');
      expect(interruptedSave(lang, true), lang).not.toContain('Nothing was saved');
      expect(interruptedSave(lang, true), lang).toContain('.f2d');
    }
    // Danish keeps its wording.
    expect(copyWarning([plate], 'da', { log: true })).toBe('Indhold er ændret eller udeladt. Se kommandologgen. Gem også som .f2d for at bevare Desk2D-data.');
    expect(interruptedSave('da', true)).toBe('Filvalget blev afbrudt. Der blev ikke gemt. Prøv igen, eller hent en kopi med DWG-knappen eller Eksport → Gem .f2d.');
  });

  it('shows the DWG writer notes in every language, keeping type names and counts', () => {
    const notes = ['Parametric data omitted', 'Custom properties omitted', 'Drawing metadata omitted', 'Multi-line attribute values saved on one line',
      'Omitted 1 hidden object (hidden-only block definitions removed)', 'Omitted 3 hidden objects (hidden-only block definitions removed)',
      'Objects omitted (MESH, 3DSOLID)', 'Converted to plain geometry (ARCTEXT, TABLE)', 'TrueColor mapped to indexed colors',
      'The grips and other Desk2D block data of "Door", "Tag", "Logo" and 2 more were too large to store and are not in the file (geometry and fields are).',
      '2 layout viewport(s) are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them (1 without their frozen-layer lists / layer overrides, which were too large to store); 1 layout viewport(s) were too large to store and are not in the file.'];
    for (const lang of OTHER_LANGS) {
      for (const note of notes) expect(saveDetail(note, lang), `${lang}: ${note}`).not.toBe(note);
      expect(saveDetail('Objects omitted (MESH, 3DSOLID)', lang), lang).toContain('MESH, 3DSOLID');
      expect(saveDetail(notes[9], lang), lang).toContain('"Door", "Tag", "Logo"');
    }
    expect(saveDetail('Parametric data omitted', 'de')).toBe('Parametrische Daten weggelassen');
    expect(saveDetail('Parametric data omitted', 'da')).toBe('Parametriske data er udeladt');
    expect(saveDetail('Objects omitted (MESH)', 'da')).toBe('Udeladte objekter (MESH)');
    expect(saveDetail('Parametric data omitted', 'en')).toBe('Parametric data omitted');
  });
});

describe('paste and attach between drawings with other units (kopi-enheder-01)', () => {
  const LINES = [
    'PASTE: Scaled 1/25.4: millimeters to inches.',
    'PASTE: Scaled 25.4: inches to millimeters.',
    'PASTE: Scaled 1000: meters to millimeters.',
    'PASTE: Scaled 12: feet to inches.',
    'PASTE: Scaled 0.3048: feet to meters.',
    'PASTE: Scaled 1/10: millimeters to centimeters.',
    'XATTACH: Scaled 1/25.4: millimeters to inches.',
    'PASTE: Not scaled: the copied drawing does not declare its units.',
    'PASTE: Not scaled: this drawing does not declare its units.',
    'XATTACH: Not scaled: the attached drawing does not declare its units.',
    'XATTACH: Not scaled: this drawing does not declare its units.',
  ];
  it('shows the conversion and the no-units note in every UI language, keeping the command and the numbers', () => {
    expect(translatedEverywhere(LINES)).toEqual([]);
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine('PASTE: Scaled 1/25.4: millimeters to inches.', lang);
      expect(shown, lang).toMatch(/^PASTE/);
      expect(shown, lang).toMatch(/1\/25[.,]4/);
      expect(shown, lang).not.toMatch(/millimeters|inches/);
    }
    expect(commandHistoryLine('PASTE: Scaled 1/25.4: millimeters to inches.', 'da')).toBe('PASTE: Skaleret 1/25,4: millimeter til tommer.');
    expect(commandHistoryLine('PASTE: Scaled 0.3048: feet to meters.', 'de')).toBe('PASTE: Skaliert 0,3048: Fuß in Meter.');
    expect(commandHistoryLine('PASTE: Scaled 1/25.4: millimeters to inches.', 'zh')).toBe('PASTE：已缩放 1/25.4：毫米 转为 英寸。');
    expect(commandHistoryLine('PASTE: Not scaled: the copied drawing does not declare its units.', 'da'))
      .toBe('PASTE: Ikke skaleret: den kopierede tegning angiver ingen enhed.');
    expect(commandHistoryLine('PASTE: Scaled 1/25.4: millimeters to inches.', 'en')).toBe('PASTE: Scaled 1/25.4: millimeters to inches.');
  });
});

it('uses the right object count in both SVG summary surfaces in every language', () => {
  const words: Record<AppLanguage, string[]> = {
    en: ['1 object,', '2 objects,'], da: ['1 objekt,', '2 objekter,'], de: ['1 Objekt,', '2 Objekte,'],
    es: ['1 objeto,', '2 objetos,'], fr: ['1 objet,', '2 objets,'], it: ['1 oggetto,', '2 oggetti,'],
    nl: ['1 object,', '2 objecten,'], no: ['1 objekt,', '2 objekter,'], pl: ['1 obiekt,', 'obiekty: 2,'],
    pt: ['1 objeto,', '2 objetos,'], sv: ['1 objekt,', '2 objekt,'], tr: ['1 nesne,', '2 nesne,'],
    zh: ['1 个对象', '2 个对象'],
  };
  for (const count of [1, 2]) {
    const result = importSvgToCadDocument('<svg>' + '<circle r="5"/>'.repeat(count) + '</svg>');
    const summary = (lang: AppLanguage) => svgImportSummary(result, s => s, (key, vars) => trFmt(key, vars, lang), 'en-US')[0];
    const raw = summary('en');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      expect.soft(summary(lang), lang).toContain(words[lang][count - 1]);
      expect.soft(commandHistoryLine(raw, lang), lang).toContain(words[lang][count - 1]);
    }
  }
});
