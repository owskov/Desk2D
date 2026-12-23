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
