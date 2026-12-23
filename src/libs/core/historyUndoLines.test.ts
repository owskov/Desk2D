import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';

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
    /orientation/.test(expr) ? 'landscape' : /paperSize/.test(expr) ? 'A4' : '2')];
};
const literalsOn = (line: string) => [...line.matchAll(LITERAL)].map((m) => m[1] ?? m[2]);

describe('Undo/Redo and plot history lines (#284)', () => {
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
      expect(commandHistoryLine('Plotted Vector PDF "Drawing1_A4.pdf" (A4 landscape).', lang)).toContain('"Drawing1_A4.pdf"');
    }
    // An unknown label keeps its own text; only the prefix changes.
    expect(commandHistoryLine('UNDO: My macro', 'da')).toBe('Fortrudt: My macro');
  });

  it('keeps the UNDO command name and its keywords in the UNDO command results', () => {
    expect(commandHistoryLine('UNDO: Reverted 3 operation(s).', 'da')).toBe('UNDO: Fortrød 3 handling(er).');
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
    expect(historyLines().map((h) => h.line)).toEqual(expect.arrayContaining(['UNDO', 'REDO', 'Plotted Vector PDF "2_A4.pdf" (A4 landscape).']));
    expect(historyLines().length).toBeGreaterThanOrEqual(20);
  });

  it('has a translation for every fixed Undo label in the source', () => {
    for (const lang of OTHER_LANGS) {
      for (const { file, label } of undoLabels()) {
        const shown = commandHistoryLine(`UNDO: ${label}`, lang);
        expect(shown.endsWith(label), `${lang}: ${file}: ${label} → ${shown}`).toBe(false);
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
    expect(commandHistoryLine('EXPLODE: Exploded 1 object(s) into 4 entities.', 'de')).toBe('EXPLODE: 1 Objekt in 4 Objekte zerlegt.');
    expect(commandHistoryLine('UNGROUP: Ungrouped 1 group(s).', 'da')).toBe('UNGROUP: Opløste 1 gruppe.');
    expect(commandHistoryLine('UNGROUP: Ungrouped 3 group(s).', 'de')).toBe('UNGROUP: 3 Gruppen aufgehoben.');
    expect(commandHistoryLine('HIDEOBJECTS: Hid 1 object(s). Run UNISOLATEOBJECTS to restore.', 'da'))
      .toBe('HIDEOBJECTS: Skjulte 1 objekt. Kør UNISOLATEOBJECTS for at vise det igen.');
  });

  const SAMPLES = [
    'JOIN: Merged 2 objects into 1 polyline(s).', 'JOIN: Merged 7 objects into 3 polyline(s).',
    'Merged 2 objects into 1 polyline(s).', 'Merged 6 objects into 2 polyline(s).',
    'Merged 3 objects into 1 polyline(s) (1 had a gap).', 'Merged 6 objects into 2 polyline(s) (2 had a gap).',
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
  const resultLines = () => sourceFiles.flatMap(({ file, text }) => text.split(/\blogs:\s*\[|appendLogs\(/).slice(1)
    .map((call: string) => call.slice(0, call.search(/\]\s*[,)}]|\)\s*;/) + 1 || undefined))
    .flatMap((call: string) => literalsOn(call).filter((s) => RESULT.test(s)))
    .flatMap(sample).map((line) => ({ file, line })));
  const joinSummaries = () => sourceFiles.filter(({ file }) => file === 'engine/commandRunner.ts')
    .flatMap(({ text }) => text.slice(text.indexOf("case 'JOIN': {"), text.indexOf("case 'PEDIT': {")).split('summary:').slice(1))
    .flatMap((s: string) => literalsOn(s.slice(0, s.search(/\n\s*tone:/) + 1 || undefined))).flatMap(sample);

  it('finds the JOIN and edit command results in the source', () => {
    const covered = resultLines().filter(({ line }) => COVERED.test(line)).map(({ line }) => line);
    expect(covered).toEqual(expect.arrayContaining([
      'JOIN: Merged 2 objects into 2 polyline(s).', 'ERASE: Deleted 2 object(s). (Type OOPS to restore.)',
      'UNGROUP: Ungrouped 2 group(s).', 'DRAWORDER: Select objects first.',
    ]));
    expect(covered.length).toBeGreaterThanOrEqual(11);
    expect(joinSummaries()).toEqual(expect.arrayContaining([
      'No touching endpoints found among selected objects.', 'Merged 2 objects into 2 polyline(s) (2 had a gap).',
    ]));
  });

  it('has a translation for every JOIN and edit command result in the source', () => {
    const lines = [...resultLines().filter(({ line }) => COVERED.test(line)),
      ...joinSummaries().map((line) => ({ file: 'engine/commandRunner.ts', line }))];
    for (const lang of OTHER_LANGS) {
      for (const { file, line } of lines) {
        expect(commandHistoryLine(line, lang), `${lang}: ${file}: ${line}`).not.toBe(line);
      }
    }
  });

  // Ratchet: the other "<CMD>: …" results in the command runner are still English (listed in the #290 report).
  // A new fixed English result line raises the count and fails; translating one lowers it, so lower the number.
  const UNTRANSLATED_RUNNER_RESULTS = 225;
  it('adds no new untranslated command result line to the command runner', () => {
    const english = resultLines().filter(({ file }) => file === 'engine/commandRunner.ts')
      .filter(({ line }) => commandHistoryLine(line, 'de') === line).map(({ line }) => line);
    expect(english.length, english.join('\n')).toBeLessThanOrEqual(UNTRANSLATED_RUNNER_RESULTS);
  });
});
