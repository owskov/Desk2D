import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from './commandDisplay';
import { buildModelPlotBaseLayout, createBlankDocument, makeBaseProps, sheetPrintsNothing } from './index';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { summarizePdfExportSimplifications } from '../export/multiPagePdf';
import { buildPdfExportFeedback, buildPlotPdfFileName } from '../export/exportFeedback';
import { SUPPORTED_APP_LANGUAGES, hasUiKey, loadAppLanguage, type AppLanguage } from './i18n';
import { paramMsg } from '../parametric/parametricText';

// #284: the Undo/Redo lines and the PDF plot line in the command history are shown in the UI language.
// The names users gave (sheets, blocks, layer states, styles, files) stay exactly as written.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
type NodeFs = {
  readdirSync: (dir: string, opts: { recursive: true }) => string[];
  readFileSync: (path: string, enc: 'utf8') => string;
};
type SourceFile = { file: string; text: string };
let sourceFiles: SourceFile[] = [];

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const fs = (await import(/* @vite-ignore */ fsModule)) as NodeFs;
  sourceFiles = fs.readdirSync('src', { recursive: true })
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|\.d\.ts$/.test(f))
    .map((f) => ({ file: f, text: fs.readFileSync(`src/${f}`, 'utf8') }));
});

// Literals in a source line, and samples of a template literal with each ${…} filled in.
const LITERAL = /'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const sample = (template: string): string[] => {
  const ternary = /\$\{[^{}]*\?\s*'([^']*)'\s*:\s*'([^']*)'\s*\}/.exec(template);
  if (ternary) {
    return [ternary[1], ternary[2]].flatMap((pick) => sample(template.replace(ternary[0], pick)));
  }
  return [template.replace(/\$\{([^{}]*)\}/g, (_, expr: string) =>
    expr === 'fileName' ? '2_5-1_A4.pdf' : /orientation/.test(expr) ? 'landscape' : /paperSize/.test(expr) ? 'A4' : '2')];
};
const literalsOn = (line: string) => [...line.matchAll(LITERAL)].map((m) => m[1] ?? m[2]);

describe('Undo/Redo and plot history lines (#284)', () => {
  it('names sheet creation separately from plotting in the app language', () => {
    const app = sourceFiles.find(({ file }) => file === 'App.tsx')!.text;
    const label = /case 'workingDrawing':\s*return '([^']+)'/.exec(app)?.[1];
    expect(commandHistoryLine(`UNDO: ${label}`, 'da')).toBe('Fortrudt: Arbejdstegning');
    expect(commandHistoryLine(`REDO: ${label}`, 'da')).toBe('Gentaget: Arbejdstegning');
    expect(commandHistoryLine(`UNDO: ${label}`, 'en')).toBe('UNDO: Working Drawing');
    expect(commandHistoryLine(`REDO: ${label}`, 'en')).toBe('REDO: Working Drawing');
    expect(app).toMatch(/case 'plot':\s*return 'Plot \/ PDF'/);
  });

  it('translates the UNDO prefix and the sheet label in German and Danish, keeping the sheet name', () => {
    const line = 'UNDO: Sheet "Layout 1 (A4)" (A4)';
    expect(commandHistoryLine(line, 'de')).toBe('Rückgängig: Blatt "Layout 1 (A4)" (A4)');
    expect(commandHistoryLine(line, 'da')).toBe('Fortrudt: Ark "Layout 1 (A4)" (A4)');
    expect(commandHistoryLine(line, 'en')).toBe(line);
  });

  it('translates the PDF plot line in German and Danish, keeping the file name', () => {
    const line = 'Plotted Vector PDF "Drawing1_A4.pdf" (A4 landscape).';
    expect(commandHistoryLine(line, 'de')).toBe('Vektor-PDF geplottet: "Drawing1_A4.pdf" (A4 Querformat).');
    expect(commandHistoryLine(line, 'da')).toBe('Vektor-PDF plottet: "Drawing1_A4.pdf" (A4 liggende).');
    expect(commandHistoryLine('Plotted Vector PDF "Plan (1)_A3.pdf" (A3 portrait).', 'da'))
      .toBe('Vektor-PDF plottet: "Plan (1)_A3.pdf" (A3 stående).');
  });

  it('translates plain UNDO/REDO, the prefix, labels and plot lines in every language', () => {
    const lines = [
      'UNDO', 'REDO', 'UNDO: Sheet "Layout 1 (A4)" (A4)', 'UNDO: Create Block "Door 90"',
      'UNDO: Spell: "teh" → "the"', 'UNDO: Burst (1 block)', 'UNDO: Join (3 → 1)',
      'Plotted Vector PDF "2_5-1_A4.pdf" (A4 landscape, 2).',
      'Plotted Vector PDF "Drawing1_A4.pdf" (A4 landscape).', 'Plotted Vector PDF "Drawing1_A4.pdf" (A4 portrait).',
    ];
    for (const lang of OTHER_LANGS) {
      for (const line of lines) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown, `${lang}: ${line}`).not.toMatch(/^(UNDO|REDO)\b|\b(Plotted|Sheet|Create Block|Spell|Burst|Join|landscape)\b/);
      }
      expect(commandHistoryLine('UNDO: Create Block "Door 90"', lang)).toContain('"Door 90"');
      expect(commandHistoryLine('UNDO: Spell: "teh" → "the"', lang)).toContain('"teh" → "the"');
      expect(commandHistoryLine('Plotted Vector PDF "2_5-1_A4.pdf" (A4 landscape, 2).', lang)).toContain('"2_5-1_A4.pdf"');
      expect(commandHistoryLine('Plotted Vector PDF "Drawing1_A4.pdf" (A4 landscape).', lang)).toContain('"Drawing1_A4.pdf"');
    }
    // An unknown label keeps its own text; only the prefix changes.
    expect(commandHistoryLine('UNDO: My macro', 'da')).toBe('Fortrudt: My macro');
  });

  it('shows the BOLTHOLES empty-selection line in the UI language, with the same Danish as before', () => {
    const line = 'BOLTHOLES: Select at least one circle.';
    expect(commandHistoryLine(line, 'da')).toBe('BOLTHOLES: Vælg mindst én cirkel.');
    expect(commandHistoryLine(line, 'de')).toBe('BOLTHOLES: Wählen Sie mindestens einen Kreis.');
    expect(commandHistoryLine(line, 'en')).toBe(line);
  });

  it('keeps the UNDO command name and its keywords in the UNDO command results', () => {
    expect(commandHistoryLine('UNDO: Reverted 3 operations.', 'da')).toBe('UNDO: Fortrød 3 handlinger.');
    expect(commandHistoryLine('UNDO: Reverted 1 operation.', 'da')).toBe('UNDO: Fortrød 1 handling.');
    // A line written before tekstfejl-samlekort-2 is shown with the right number too.
    expect(commandHistoryLine('UNDO: Reverted 1 operation(s).', 'da')).toBe('UNDO: Fortrød 1 handling.');
    expect(commandHistoryLine('UNDO Control set to NONE.', 'de')).toBe('UNDO Control auf NONE gesetzt.');
    expect(commandHistoryLine('UNDO: Unrecognized option "XYZ".', 'zh')).toBe('UNDO：未知选项 "XYZ"。');
  });

  // Guard: every fixed Undo label and every UNDO/REDO/plot history line written in the source must be translated,
  // so a new English one fails here instead of reaching DE/DA/ZH users.

  const undoLabels = () => sourceFiles.flatMap(({ file, text }) => text.split('\n')
    .filter((l: string) => /\bundoLabel:\s*[^,}\s]/.test(l) && !/undoLabel:\s*(string|res\.)/.test(l))
    .flatMap((l: string) => literalsOn(l.slice(l.indexOf('undoLabel:'))).flatMap(sample).map((label) => ({ file, label }))));
  // Each appendLogs([...]) call, also when its lines are spread over several source lines.
  const historyLines = () => sourceFiles.flatMap(({ file, text }) => text.split('appendLogs(').slice(1)
    .map((call: string) => call.slice(0, call.search(/\]\s*\)|\)\s*;/) + 1 || undefined))
    .flatMap((call: string) => literalsOn(call).filter((s) => /^(UNDO|REDO|Plotted )|Exit Trace to (undo|redo)/.test(s)))
    .flatMap(sample).map((line) => ({ file, line })));

  it('finds the known labels and lines in the source', () => {
    expect(undoLabels().map((u) => u.label)).toEqual(expect.arrayContaining(['Sheet "2" (A4)', 'Create Block "2"', 'Burst (2 block)']));
    expect(undoLabels().length).toBeGreaterThanOrEqual(25);
    expect(historyLines().map((h) => h.line)).toEqual(expect.arrayContaining(['UNDO', 'REDO']));
    expect(historyLines().length).toBeGreaterThanOrEqual(20);
  });

  it('writes the localized single-sheet summary last when the app exports a PDF', async () => {
    // Exercise the app callback itself. Only the download, tab and UI sinks are stand-ins.
    const app = sourceFiles.find(s => s.file === 'App.tsx')!.text;
    const callback = app.match(/const handleExportPdf = useCallback\(\s*([\s\S]*?\n    \}),\s*\[exportableDoc/);
    expect(callback).not.toBeNull();
    const compiler = 'typescript';
    const vm = 'node:vm';
    const { transpile, ScriptTarget } = await import(/* @vite-ignore */ compiler);
    const { runInNewContext } = await import(/* @vite-ignore */ vm);
    const code = transpile('(' + callback![1] + ')', { target: ScriptTarget.ES2022 });
    const doc = createBlankDocument('Panel', 'mm');
    doc.entities = [{ ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 220, y: 0 } }];
    const logs: string[] = [];
    const downloads: { blob: Blob; name: string }[] = [];
    const plot = runInNewContext(code, {
      Blob, exportableDoc: doc, isCadDoc: () => false, uiLang: 'da',
      sheetPrintsNothing, exportDocumentToPdf, summarizePdfExportSimplifications, buildPdfExportFeedback, buildPlotPdfFileName,
      currentTab: { tabId: 'one' }, usedPdfNamesRef: { current: new Map() }, publishOutcomeRef: {},
      plotMemoryHandle: { setModelOutput() {} },
      downloadBlobWithUsage: async (blob: Blob, name: string) => { downloads.push({ blob, name }); return { saved: true }; },
      appendLogs: (lines: string[]) => logs.push(...lines),
    });
    const fileName = plot({ ...buildModelPlotBaseLayout(doc), paperSize: 'A4', orientation: 'landscape', scale: 2 });
    expect(fileName).toBe('Panel_1-2_A4.pdf');
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toBe(fileName);
    expect(await downloads[0].blob.slice(0, 5).text()).toBe('%PDF-');
    expect(logs.at(-1)).toBe(`Eksporterede "${fileName}" (PDF 1.4) — A4 liggende, 1:2.`);
  });

  it('has a translation for every fixed Undo label in the source', () => {
    for (const lang of OTHER_LANGS) {
      for (const { file, label } of undoLabels()) {
        const shown = commandHistoryLine(`UNDO: ${label}`, lang);
        const translated = !shown.endsWith(label) || hasUiKey(`cmdLabel::${label}`, lang) || hasUiKey(label, lang);
        expect(translated, `${lang}: ${file}: ${label} → ${shown}`).toBe(true);
        expect(shown.startsWith('UNDO:'), `${lang}: ${file}: ${label} → ${shown}`).toBe(false);
      }
    }
  });

  it('has a translation for every UNDO/REDO and plot history line in the source', () => {
    for (const lang of OTHER_LANGS) {
      for (const { file, line } of historyLines()) {
        expect(commandHistoryLine(line, lang), `${lang}: ${file}: ${line}`).not.toBe(line);
      }
    }
  });
});

// #290: fixed English result lines of JOIN and the edit commands next to it (EXPLODE, ERASE, GROUP, UNGROUP,
// ISOLATEOBJECTS, HIDEOBJECTS, UNISOLATEOBJECTS, DRAWORDER) are shown in the UI language, with singular and
// plural. The command name stays, as in the other command results.
describe('JOIN and edit command results in the history and the outcome bar (#290)', () => {
  it('translates the JOIN result in Danish and German with singular and plural', () => {
    expect(commandHistoryLine('JOIN: Merged 2 objects into 1 polyline(s).', 'da')).toBe('JOIN: Samlede 2 objekter til 1 polylinje.');
    expect(commandHistoryLine('JOIN: Merged 5 objects into 2 polyline(s).', 'da')).toBe('JOIN: Samlede 5 objekter til 2 polylinjer.');
    expect(commandHistoryLine('JOIN: Merged 2 objects into 1 polyline(s).', 'de')).toBe('JOIN: 2 Objekte zu 1 Polylinie verbunden.');
    expect(commandHistoryLine('JOIN: Merged 5 objects into 2 polyline(s).', 'de')).toBe('JOIN: 5 Objekte zu 2 Polylinien verbunden.');
    expect(commandHistoryLine('Merged 3 objects into 1 polyline(s) (1 had a gap).', 'da'))
      .toBe('Samlede 3 objekter til 1 polylinje (1 med mellemrum blev ikke samlet).');
    expect(commandHistoryLine('Merged 2 objects into 1 polyline(s).', 'de')).toBe('2 Objekte zu 1 Polylinie verbunden.');
    expect(commandHistoryLine('JOIN: Merged 2 objects into 1 polyline(s).', 'en')).toBe('JOIN: Merged 2 objects into 1 polyline(s).');
  });

  it('picks singular or plural for the edit command results', () => {
    expect(commandHistoryLine('ERASE: Deleted 1 object(s). (Type OOPS to restore.)', 'da')).toBe('ERASE: Slettede 1 objekt. (Skriv OOPS for at gendanne det.)');
    expect(commandHistoryLine('ERASE: Deleted 4 object(s). (Type OOPS to restore.)', 'da')).toBe('ERASE: Slettede 4 objekter. (Skriv OOPS for at gendanne dem.)');
    expect(commandHistoryLine('EXPLODE: Exploded 1 object(s) into 4 entities.', 'de')).toBe('EXPLODE: 1 Objekt in 4 Objekte aufgelöst.');
    expect(commandHistoryLine('UNGROUP: Ungrouped 1 group(s).', 'da')).toBe('UNGROUP: Opløste 1 gruppe.');
    expect(commandHistoryLine('UNGROUP: Ungrouped 3 group(s).', 'de')).toBe('UNGROUP: 3 Gruppen aufgehoben.');
    expect(commandHistoryLine('HIDEOBJECTS: Hid 1 object(s). Run UNISOLATEOBJECTS to restore.', 'da'))
      .toBe('HIDEOBJECTS: Skjulte 1 objekt. Kør UNISOLATEOBJECTS for at vise det igen.');
  });

  const SAMPLES = [
    'JOIN: Merged 2 objects into 1 polyline(s).', 'JOIN: Merged 7 objects into 3 polyline(s).',
    'Merged 2 objects into 1 polyline(s).', 'Merged 6 objects into 2 polyline(s).',
    'Merged 3 objects into 1 polyline(s) (1 had a gap).', 'Merged 6 objects into 2 polyline(s) (2 had a gap).',
    // Since #297 the engine writes "1 polyline" / "2 polylines"; the older "polyline(s)" lines above still match.
    'JOIN: Merged 2 objects into 1 polyline.', 'JOIN: Merged 7 objects into 3 polylines.',
    'Merged 6 objects into 2 polylines.', 'Merged 6 objects into 2 polylines (2 had a gap).',
    'JOIN: No touching endpoints found among selected objects.', 'No touching endpoints found among selected objects.',
    'EXPLODE: Selected object(s) cannot be exploded further.',
    'EXPLODE: Exploded 1 object(s) into 4 entities.', 'EXPLODE: Exploded 3 object(s) into 12 entities.',
    'ERASE: Deleted 1 object(s). (Type OOPS to restore.)', 'ERASE: Deleted 9 object(s). (Type OOPS to restore.)',
    'GROUP: Grouped 3 objects.', 'UNGROUP: Selected objects are not in a group.',
    'UNGROUP: Ungrouped 1 group(s).', 'UNGROUP: Ungrouped 2 group(s).',
    'ISOLATEOBJECTS: Isolated 1 object(s). Run UNISOLATEOBJECTS to restore all.',
    'ISOLATEOBJECTS: Isolated 5 object(s). Run UNISOLATEOBJECTS to restore all.',
    'HIDEOBJECTS: Hid 1 object(s). Run UNISOLATEOBJECTS to restore.', 'HIDEOBJECTS: Hid 5 object(s). Run UNISOLATEOBJECTS to restore.',
    'UNISOLATEOBJECTS: All hidden objects restored.', 'DRAWORDER: Select objects first.',
    'DRAWORDER: Brought selected object(s) to front.', 'DRAWORDER: Sent selected object(s) to back.',
    'ERASE: Erasing objects on a layout sheet is not supported yet — edit the drawing in the Model tab.',
  ];

  it('translates every JOIN and edit command result in every language, keeping the numbers', () => {
    for (const lang of OTHER_LANGS) {
      for (const line of SAMPLES) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown, `${lang}: ${line}`).not.toMatch(/\b(Merged|Deleted|Exploded|Grouped|Ungrouped|Isolated|Hid|Select|restored|Brought|Sent|polylines?|objects|entities)\b|\(s\)/);
        for (const n of line.match(/\d+/g) ?? []) expect(shown, `${lang}: ${line}`).toContain(n);
        const cmd = /^([A-Z]+):/.exec(line)?.[1];
        if (cmd) expect(shown.startsWith(cmd), `${lang}: ${line} → ${shown}`).toBe(true);
      }
    }
  });

  // Guard: the result lines these commands write ("<CMD>: …") and the JOIN outcome summaries must be translated,
  // so a new fixed English line for them fails here.
  const COVERED = /^(JOIN|EXPLODE|ERASE|GROUP|UNGROUP|ISOLATEOBJECTS|HIDEOBJECTS|UNISOLATEOBJECTS|DRAWORDER): /;
  const RESULT = /^-?[A-Z][A-Z0-9_]*(?: \([^)]*\))?: \S/;
  // Each logs: [...] array and each appendLogs([...]) call, also when spread over several source lines.
  // A parametric message (paramMsg) is filled in with its English text, and the picked entity type with "line".
  // Since #308 the command's own name (`${state.name}`, and `${name}` before ": ") is filled in with "MOVE".
  const englishParts = (literal: string) => literal
    .replace(/\$\{paramMsg\('(\w+)'\)\}/g, (_, key: string) => paramMsg(key, undefined, 'en'))
    .replace(/\$\{hit\.type\}/g, 'line')
    .replace(/^\$\{name\}: /, 'MOVE: ').replace(/\$\{state\.name\}/g, 'MOVE');
  const resultLines = () => sourceFiles.flatMap(({ file, text }) => text.split(/\blogs:\s*\[|appendLogs\(/).slice(1)
    .map((call: string) => call.slice(0, call.search(/\]\s*[,)}]|\)\s*;/) + 1 || undefined))
    .flatMap((call: string) => literalsOn(call).filter((s) => RESULT.test(s)))
    .map(englishParts).flatMap(sample).map((line) => ({ file, line })));
  const joinSummaries = () => sourceFiles.filter(({ file }) => file === 'engine/commandRunner.ts')
    .flatMap(({ text }) => text.slice(text.indexOf("case 'JOIN': {"), text.indexOf("case 'PEDIT': {")).split('summary:').slice(1))
    .flatMap((s: string) => literalsOn(s.slice(0, s.search(/\n\s*tone:/) + 1 || undefined))).flatMap(sample);

  it('finds the JOIN and edit command results in the source', () => {
    const covered = resultLines().filter(({ line }) => COVERED.test(line)).map(({ line }) => line);
    expect(covered).toEqual(expect.arrayContaining([
      'JOIN: 2', 'ERASE: Deleted 2 objects. (Type OOPS to restore.)',
      'UNGROUP: Ungrouped 2 group(s).', 'DRAWORDER: Select objects first.',
    ]));
    expect(covered.length).toBeGreaterThanOrEqual(11);
  });

  it('has a translation for every JOIN and edit command result in the source', () => {
    const lines = [
      ...resultLines()
        .filter(({ line }) => COVERED.test(line))
        .flatMap(({ file, line }) => (DYNAMIC[line] ?? [line]).map((expanded) => ({ file, line: expanded }))),
      ...joinSummaries().map((line) => ({ file: 'engine/commandRunner.ts', line })),
    ];
    for (const lang of OTHER_LANGS) {
      for (const { file, line } of lines) {
        expect(commandHistoryLine(line, lang), `${lang}: ${file}: ${line}`).not.toBe(line);
      }
    }
  });

  // Guard (#297, was a ratchet of 225 in #290): every "<CMD>: …" result in the command runner is translated in
  // every language. A line built from parts the scan cannot fill in is checked with real examples (DYNAMIC); the
  // ID coordinates hold only numbers and stay as written (NEUTRAL).
  const DYNAMIC: Record<string, string[]> = {
    'OVERKILL (2): 2': ['OVERKILL (whole drawing): Removed 2 duplicates.',
      'OVERKILL (selection, 1 object): No duplicates or overlaps found (1 object checked).',
      'OVERKILL (selection, 4 objects): Removed 1 duplicate and merged 3 overlapping lines.'],
    'HATCH: 2': ['HATCH: Boundary is open — gap marked on canvas.', 'HATCH: Boundary is open (~0.5 mm) — gap marked on canvas.',
      'HATCH: Open gap (~12 mm) is too wide to bridge automatically — close the opening first.',
      'HATCH: No closed boundary found around click point.'],
    'ROTATE: 2 Esc cancels.': ['ROTATE: Pick the base point. Esc cancels.',
      'ROTATE: Click a direction or enter the new absolute angle. Esc cancels.', 'ROTATE: Click a direction or enter a relative angle. Esc cancels.'],
    'PLACEBLOCK: Placed "2"${designator ? ': ['PLACEBLOCK: Placed "Door" at (10.00, 20.00), rot 90°, scale 1.',
      'PLACEBLOCK: Placed "Socket" K1 at (1.50, -2.00), rot 0°, scale 2.'],
    'FILLET: Applied radius 2': ['FILLET: Applied radius 2.', 'FILLET: Applied radius 2 (removed 1 invalidated constraint(s)).',
      'FILLET: Applied radius 2. Use RESTORECORNER to restore the sharp corner.'],
    'FILLET: Sharp corner created': ['FILLET: Sharp corner created.', 'FILLET: Sharp corner created (removed 3 invalidated constraint(s)).'],
    // FILLET Polyline with R=0 (fillet-radius-nul-01, fillet-restfejl-01).
    'FILLET (Polyline): Made 2 rounded corner(s) sharp': ['FILLET (Polyline): Made 1 rounded corner(s) sharp.',
      'FILLET (Polyline): Made 4 rounded corner(s) sharp.', 'FILLET (Polyline): Made 4 rounded corner(s) sharp (removed 2 invalidated constraint(s)).'],
    '-LAYER: Applied 2 to 2.': ['-LAYER: Applied FREEZE to Walls.', '-LAYER: Applied LOCK to "0".'],
    // PURGE result built by purgeRemovedText (#298); integration beta.37 (oversaet-cam-s-rest-01 RAPPORT §5).
    'PURGE: 2': ['PURGE: Removed 1 unused layer and 1 unused block.', 'PURGE: Removed 1 unused layer and 3 unused blocks.',
      'PURGE: Removed 2 unused layers and 1 unused block.', 'PURGE: Removed 4 unused layers and 2 unused blocks.'],
    // JOIN results built modularly with open/closed status, real gaps, and separate non-joinable counts (smartdim-join-02).
    'JOIN: 2': [
      'JOIN: Merged 4 objects into 1 closed polyline.',
      'JOIN: Merged 4 objects into 1 closed polyline (2 circles cannot be joined).',
      'JOIN: Merged 4 objects into 1 open polyline (0.4 mm gap prevents closing; 1 circle cannot be joined).',
      'JOIN: Merged 6 objects into 2 polylines (1 closed, 1 open).',
      'JOIN: Merged 2 objects into 1 open polyline (1 not joined (0.4 mm gap); 1 circle cannot be joined).',
      'JOIN: Circles cannot be joined — select open lines, arcs, or open polylines.',
      'JOIN: Selected objects cannot be joined — select open lines, arcs, or open polylines.',
      'JOIN: Open contour has a 0.35 mm gap (1 circle cannot be joined).',
      'JOIN: Closed 1 polyline (0.4 mm gap).',
      'JOIN: Joined 2 objects into 1 closed polyline using 0.5 mm gap tolerance.',
      'JOIN: No touching endpoints found (nearest gap: 0.3 mm; 1 circle cannot be joined).',
    ],
  };
  const NEUTRAL = /^ID(?: \(UCS\))?: X = /;
  const runnerResults = () => resultLines().filter(({ file }) => file === 'engine/commandRunner.ts')
    .flatMap(({ line }) => DYNAMIC[line] ?? [line]).filter((line) => !NEUTRAL.test(line));

  it('finds the built command results the guard fills in with examples', () => {
    const lines = new Set(resultLines().map(({ line }) => line));
    for (const line of Object.keys(DYNAMIC)) expect(lines.has(line), line).toBe(true);
    expect(runnerResults().length).toBeGreaterThanOrEqual(240);
  });

  it('has a translation for every command result line in the command runner', () => {
    const english = OTHER_LANGS.flatMap((lang) => runnerResults()
      .filter((line) => commandHistoryLine(line, lang) === line).map((line) => `${lang}: ${line}`));
    expect(english, english.join('\n')).toEqual([]);
  });

  // Guard (#308): every fixed sentence the command runner writes to the history is translated in every language,
  // also the lines without a "<CMD>: " prefix and the select step every modify command shares.
  // bank-f-033-02: also the short lines with a single lowercase word ("LINE closed.", "CIRCLE created (R=2).",
  // "-LAYER finished."). A message key (one word, no space) is not a line. The lines the scan cannot fill in
  // (a nested template or the dimension's own name) are checked with real examples (SHORT_DYNAMIC).
  const SENTENCE = /[a-z]{3,} [a-z]{2,}/;
  const SHORT = / [a-z]{3,}\b/;
  const SHORT_DYNAMIC: Record<string, string[]> = {
    'MOVE created.': ['DIMLINEAR created.', 'DIMALIGNED created.'],
    'MOVE created (associative).': ['DIMLINEAR created (associative).', 'DIMALIGNED created (associative).'],
    'RECTANG created (2 x 2${fillet > 0 ? ': ['RECTANG created (100.00 x 50.00).', 'RECTANG created (100.00 x 50.00, F=5, Rot=30°).'],
    'TEXT created: "2"${styleName ? ': ['TEXT created: "Room 1".', 'TEXT created: "Room 1" [Standard].'],
  };
  const runnerSentences = () => sourceFiles.filter(({ file }) => file === 'engine/commandRunner.ts')
    .flatMap(({ text }) => text.split(/\blogs:\s*\[/).slice(1))
    .map((call: string) => call.slice(0, call.search(/\]\s*[,)}]|\)\s*;/) + 1 || undefined))
    .flatMap((call: string) => literalsOn(call)).map(englishParts).flatMap(sample)
    .filter((line) => (SENTENCE.test(line) || SHORT.test(line)) && !line.startsWith(' ') && !NEUTRAL.test(line))
    .flatMap((line) => DYNAMIC[line] ?? SHORT_DYNAMIC[line] ?? [line]);

  it('finds the select step and the lines without a command prefix in the command runner', () => {
    expect(runnerSentences()).toEqual(expect.arrayContaining([
      'MOVE: Selected all 2 unlocked visible object(s). Press Enter to continue.', 'MOVE: 2 object(s) in previous selection.',
      'MOVE: Placed 2 point node(s).', 'Regenerating model... done.', 'UCS reset to World (0, 0, 0°).',
      // SELECTALL's "Selected {count} objects." and LAYLCK/LAYULK are written with historyLine now (historyCommandFiles guard).
      'LINE closed.', '-LAYER finished.', 'CIRCLE created (R=2).', 'PLINE created (2 vertices).',
      'DIMLINEAR created.', 'TEXT created: "Room 1" [Standard].',
    ]));
    expect(runnerSentences().length).toBeGreaterThanOrEqual(290);
  });

  it('has a translation for every fixed sentence the command runner writes', () => {
    const english = OTHER_LANGS.flatMap((lang) => runnerSentences()
      .filter((line) => commandHistoryLine(line, lang) === line).map((line) => `${lang}: ${line}`));
    expect(english, english.join('\n')).toEqual([]);
  });

  // Ratchet (#308): the history lines the other source files write (App, v3/v4/v5 commands, blocks, sheets …) that
  // German still shows in English. Lines translated when they are written (trFmt/trBi) count as done. Lower the
  // number when you translate more; it must never grow.
  const REMAINING_ENGLISH = 63; // udvikling-opstart-01: 495 (oversaet-rest-app-01) and 186 (oversaet-rest-kommandoer-01) → 63 together
  it('does not add English history lines outside the command runner', () => {
    const lines = new Set(sourceFiles.filter(({ file }) => file !== 'engine/commandRunner.ts')
      .flatMap(({ text }) => text.split(/\blogs:\s*\[|appendLogs\(\[|writeLogs\(\[/).slice(1))
      .map((call: string) => call.slice(0, call.search(/\]\s*[,)}]|\)\s*;/) + 1 || undefined))
      .flatMap((call: string) => literalsOn(call)).map(englishParts).flatMap(sample)
      .filter((line) => SENTENCE.test(line) && !line.startsWith(' ') && !line.startsWith('> ') && !/\{\w+\}/.test(line)));
    const english = [...lines].filter((line) => commandHistoryLine(line, 'de') === line);
    expect(english.length, english.join('\n')).toBeLessThanOrEqual(REMAINING_ENGLISH);
  });
});
