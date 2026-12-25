import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from './commandDisplay';
import { HISTORY_CTX } from './historyMessage';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, type AppLanguage } from './i18n';

// oversaet-rest-kommandoer-01: guard for the history lines the command files write. Every line in a `logs: [...]`
// array or an `appendLogs(...)` call of these files is shown in the UI language: a fixed line has a `cmd.history::`
// key (or an older translation), and a line with values is written with historyLine / historyLineCount, whose keys
// are in the catalog of every language. A new English line in these files fails here.
const FILES = [
  'engine/v3Commands.ts', 'engine/v4Commands.ts', 'engine/v5Commands.ts', 'engine/powerEditCommands.ts',
  'engine/blockXrefCommands.ts', 'engine/symbolDomainCommands.ts', 'engine/sheetCommands.ts', 'engine/camCommands.ts',
  'engine/layerPickCommands.ts',
];
// The dialogs that write history lines through onLog / onApplyDoc. In the command runner only the lines of this task
// (HATCH on picked loops, BOUNDARY, the PLACEBLOCK prompt, SELECTALL and the AUDIT / BLOCK selection lines) are
// checked: the rest has other owners.
const UI_FILES: Record<string, ((text: string) => boolean) | null> = {
  'components/SheetsDialog.tsx': null, 'components/V5Dialogs.tsx': null, 'components/PackageExportDialog.tsx': null,
  'components/batch/BatchFileStudio.tsx': null, 'components/LaserCleanupDialog.tsx': null,
  // UT R2: the xref, style and plot-style dialog, the placement step of TABLE / FIELD / TOLERANCE / DATALINK and
  // the DATALINK dialog.
  'components/V3Dialogs.tsx': null, 'engine/annotatePlacement.ts': null, 'components/DataLinkDialog.tsx': null,
  // UT final check: the read warnings of the shared file loader of the studios.
  'components/nestingFileLoader.ts': null,
  'engine/commandRunner.ts': (text) =>
    /^(HATCH: Filled|BOUNDARY: |PLACEBLOCK: Click on the canvas or type|Selected \$\{|AUDIT: Selected|BLOCK: Selected)/.test(text),
};
const ALL_FILES = [...FILES, ...Object.keys(UI_FILES)];
// The files whose `warnings.push(...)` / `notes.push(...)` texts the batch studio shows.
const STUDIO_TEXT_FILES = new Set(['components/LaserCleanupDialog.tsx', 'components/nestingFileLoader.ts']);
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
type NodeFs = { readFileSync: (path: string, enc: 'utf8') => string };
const sources: Record<string, string> = {};

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const fs = (await import(/* @vite-ignore */ fsModule)) as NodeFs;
  for (const file of [...ALL_FILES, ...Object.keys(EXTRA_SOURCES)]) sources[file] = fs.readFileSync(`src/${file}`, 'utf8');
});

// Texts other modules hand to these files, shown as parts with historyPart(text): wall-opening reasons, array
// errors, SuperHatch errors, hyperlink errors, the noun phrases of the Power Edit picks and the point import modes.
const LITERAL = "'((?:[^'\\\\\\n]|\\\\.)*)'";
const EXTRA_SOURCES: Record<string, (src: string) => string[]> = {
  'libs/niche/nicheOps.ts': (src) => [...src.matchAll(new RegExp(`reason(?::| =) ${LITERAL}`, 'g'))].map((m) => m[1]),
  'libs/core/v4ModifyOps.ts': (src) => {
    const start = src.indexOf('export function updateAssociativeArray');
    const body = src.slice(start, src.indexOf('\nexport function', start + 10));
    return [...body.matchAll(new RegExp(LITERAL, 'g'))].map((m) => m[1]).filter((t) => t.length > 25 && /^[A-Z]/.test(t) && t.includes(' '));
  },
  'libs/core/superHatch.ts': (src) => [...src.matchAll(new RegExp(`error: ${LITERAL}`, 'g'))].map((m) => m[1]),
  'libs/core/powerEditOps.ts': (src) => [...src.matchAll(new RegExp(`error: ${LITERAL}`, 'g'))].map((m) => m[1]),
  'engine/powerEditCommands.ts': (src) => {
    const start = src.indexOf('export const POWER_EDIT_PICK_SPECS');
    const specs = src.slice(start, src.indexOf('};', start));
    return [...specs.matchAll(new RegExp(`(?:noun|one|skipWhy): ${LITERAL}`, 'g'))].map((m) => m[1])
      .concat(['The link cannot be opened.', 'Invalid address.']);
  },
  'engine/v3Commands.ts': (src) => [new RegExp(`const REGION_EXPLAINER = ${LITERAL}`).exec(src)?.[1] ?? 'REGION_EXPLAINER',
    'union', 'subtract', 'intersect', 'linear', 'radial', 'cylindrical', 'Linear', 'Radial', 'Cylindrical'],
  // IMPORTPOINTS: the import modes; the batch studio shows the laser cleanup title as the line's start.
  'components/V5Dialogs.tsx': (src) => {
    const start = src.indexOf('const POINT_MODE_TEXT');
    return [...src.slice(start, src.indexOf('};', start)).matchAll(new RegExp(`: ${LITERAL}`, 'g'))].map((m) => m[1]);
  },
  // UT final check: the unit names of the unsupported-units reason.
  'libs/dxf/declaredUnits.ts': (src) => {
    const start = src.indexOf('const UNIT_NAMES');
    return [...src.slice(start, src.indexOf('};', start)).matchAll(new RegExp(`: ${LITERAL}`, 'g'))].map((m) => m[1]);
  },
};
const extraKeys = () => [...new Set(Object.entries(EXTRA_SOURCES).flatMap(([file, find]) => find(sources[file]).map((t) => t.replace(/\\'/g, "'"))))];

type Literal = { text: string; dynamic: boolean; line: number };
const HELPERS = /\b(historyLine|historyLineCount|historyPart|historyCount)\s*\($/;
// udvikling-opstart-01: texts with a translator of their own, which reads the English line back (ROOMTAG sentences,
// roomTagMessages) or writes it in the UI language already (the batch studio's save texts, the nest export lines of
// nest-eksport-rest-01). Their arguments are keys
// of that translator, not lines; OWN_LINES below checks that the lines they make are translated (nothingToPrintLine of
// pdf-lag-uden-udskrift-01: plotExtents.test.ts).
const OWN_HELPERS = /\b(roomTagLine|roomTagSentence|saveClosedText|nestSheetsExportedLog|nothingToPrintLine)\s*\($/;
/**
 * Lines written as before #331 because a translator of their own shows them in the UI language: LASERCLEAN
 * (laserCleanText), ROOMTAG (roomTagMessages), the Box Maker placement steps (commandDisplay templates) and the batch
 * studio's "title: text" lines, whose text batchText built in the UI language, and the nest export warning (nestExport).
 * Each with a line as written, which must be translated in every language (the batch and nest export lines are written in
 * the UI language, so they have none).
 */
const OWN_LINES: { file: string; text: RegExp; samples: string[] }[] = [
  { file: 'engine/v4Commands.ts', text: /^LASERCLEAN: Cleaning \$\{selectedIds\.size\} selected object\(s\)/,
    samples: ['LASERCLEAN: Cleaning 1 selected object(s) — review before/after, then Apply or Save.', 'LASERCLEAN: Cleaning 3 selected object(s) — review before/after, then Apply or Save.'] },
  { file: 'components/LaserCleanupDialog.tsx', text: /^LASERCLEAN: (Saved|Deleted) profile "\$\{(name|target\.name)\}"\.$/,
    samples: ['LASERCLEAN: Saved profile "Plade 3 mm".', 'LASERCLEAN: Deleted profile "Plade 3 mm".'] },
  { file: 'engine/symbolDomainCommands.ts', text: /^ROOMTAG: \$\{roomTagSentence\(/,
    samples: ['ROOMTAG: Nothing tagged. The selected outline is not a closed room.', 'ROOMTAG: Done (1 room tag).', 'ROOMTAG: 1 room outline selected — type the room name and press Enter.'] },
  { file: 'engine/annotatePlacement.ts', text: /^\$\{label\}: (Placed \$\{nounOf\(state\)\} at|Rotation \$\{rotation\}°\.$|Done — copies placed: \$\{stamp\.placed\}\.$)/,
    samples: ['FINGERBOX: Placed box plates (6) at (10.00, 20.00).', 'FINGERBOX: Placed box plates (6) at (10.00, 20.00), rotated 90°.', 'FINGERBOX: Rotation 90°.', 'FINGERBOX: Done — copies placed: 2.'] },
  { file: 'components/PackageExportDialog.tsx', text: /^DWG \+ DXF: \$\{nestExportWarning\(uiLang\)\}$/, samples: [] },
  { file: 'components/batch/BatchFileStudio.tsx', text: /^\$\{(opRef\.current|operation)\.title\}: \$\{(saveClosedText\(written, lang\)|text|msg)\}$/, samples: [] },
];
// Swedish says "Rotation" too (sv.json: "{cmd}: Rotation {angle}°.").
const SAME_WORDS = new Set(['sv: FINGERBOX: Rotation 90°.']);
const ownLine = (file: string, text: string) => OWN_LINES.some((o) => o.file === file && o.text.test(text));

/** The end of the literal that starts at `i` (a quote or a backtick), skipping nested `${…}`. */
function literalEnd(src: string, i: number): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== quote) {
    if (src[j] === '\\') j += 2;
    else if (quote === '`' && src[j] === '$' && src[j + 1] === '{') j = groupEnd(src, j + 1) + 1;
    else j++;
  }
  return j;
}

/** The index of the bracket that closes the one at `i`, skipping literals and comments. */
function groupEnd(src: string, i: number): number {
  const open = src[i];
  const close = open === '[' ? ']' : open === '(' ? ')' : '}';
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '/' && src[j + 1] === '/') j = src.indexOf('\n', j);
    else if (c === '/' && src[j + 1] === '*') j = src.indexOf('*/', j) + 1;
    else if (c === "'" || c === '"' || c === '`') j = literalEnd(src, j);
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return j;
  }
  return src.length;
}

/**
 * Literals written as history lines in [start, end) ('line'), the keys given directly to the history helpers ('key'),
 * and nothing in other calls and in the values object ('skip'), where only nested helper calls count.
 */
type Mode = 'line' | 'key' | 'skip';
function scan(src: string, start: number, end: number, lines: Literal[], keys: Literal[], mode: Mode = 'line') {
  for (let j = start; j < end; j++) {
    const c = src[j];
    if (c === '/' && src[j + 1] === '/') j = src.indexOf('\n', j);
    else if (c === '/' && src[j + 1] === '*') j = src.indexOf('*/', j) + 1;
    else if (c === '(' && OWN_HELPERS.test(src.slice(Math.max(0, j - 30), j + 1))) j = groupEnd(src, j);
    else if (c === '(' && HELPERS.test(src.slice(Math.max(0, j - 30), j + 1))) {
      const close = groupEnd(src, j);
      scan(src, j + 1, close, lines, keys, 'key');
      j = close;
    } else if (mode !== 'line' && (c === '(' || c === '{' || c === '[')) {
      const close = groupEnd(src, j);
      scan(src, j + 1, close, lines, keys, 'skip');
      j = close;
    } else if (c === "'" || c === '"' || c === '`') {
      const close = literalEnd(src, j);
      const text = src.slice(j + 1, close);
      const line = src.slice(0, j).split('\n').length;
      const literal = { text, dynamic: c === '`' && text.includes('${'), line };
      // A literal in a comparison (`axis === 'y' ? … : …`) only picks the key.
      if (/[!=]==\s*$/.test(src.slice(Math.max(0, j - 6), j))) { j = close; continue; }
      if (mode === 'key') keys.push(literal);
      else if (mode === 'line' && /[A-Za-z]{2,}/.test(text) && !/^[a-z][A-Za-z]*$/.test(text)) lines.push(literal);
      j = close;
    }
  }
}

/** The end of the property value that starts at `i`: the next `,`, `}`, `)` or `]` outside brackets and literals. */
function valueEnd(src: string, i: number): number {
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '/' && src[j + 1] === '/') j = src.indexOf('\n', j);
    else if (c === "'" || c === '"' || c === '`') j = literalEnd(src, j);
    else if (c === '(' || c === '[' || c === '{') j = groupEnd(src, j);
    else if (c === ',' || c === '}' || c === ')' || c === ']' || c === ';') return j;
  }
  return src.length;
}

/** The literal text without its `${…}` values (nested braces included). */
function withoutValues(text: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (depth === 0 && text.startsWith('${', i)) { depth = 1; i++; continue; }
    if (depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      continue;
    }
    out += text[i];
  }
  return out;
}

function historyLiterals(file: string, withOwnLines = false) {
  const src = sources[file];
  const lines: Literal[] = [];
  const keys: Literal[] = [];
  // `logs: [...]`, `logs: cond ? [...] : [...]`, a cancel `log:` and an outcome `summary:`.
  for (const m of src.matchAll(/\b(?:logs|log|summary):\s*/g)) {
    const start = (m.index ?? 0) + m[0].length;
    scan(src, start, valueEnd(src, start), lines, keys);
  }
  // A log list built first: `const logs = [...]` and `logs.push(...)`.
  // In the engine files also a `const summary = …` that becomes the line (in a dialog it is a result card).
  for (const m of src.matchAll(file.startsWith('engine/') ? /\b(?:const|let) (?:logs|summary) = /g : /\b(?:const|let) logs = /g)) {
    const start = (m.index ?? 0) + m[0].length;
    scan(src, start, valueEnd(src, start), lines, keys);
  }
  const pushes = STUDIO_TEXT_FILES.has(file) ? /\b(?:appendLogs|logs\.push|onLog\??\.?|onApplyDoc|(?:warnings|notes)\)?\.push)\(/g
    : /\b(?:appendLogs|logs\.push|onLog\??\.?|onApplyDoc)\(/g;
  for (const m of src.matchAll(pushes)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    scan(src, open + 1, groupEnd(src, open), lines, keys);
  }
  // The helper calls outside the log arrays (notes and parts built before the line).
  for (const m of src.matchAll(/\b(historyLine|historyLineCount|historyPart|historyCount)\s*\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    scan(src, open + 1, groupEnd(src, open), [], keys, 'key');
  }
  // A line of only "CMD: " and paramMsg(...) is in the UI language already: parametricText translates it when written.
  const paramOnly = (l: Literal) => l.text.includes('paramMsg(') && /^[A-Z][A-Z0-9]*: $/.test(withoutValues(l.text));
  const words = (l: Literal) => /[A-Za-z]{2,}/.test(withoutValues(l.text)) && !paramOnly(l);
  // In a dialog a line of only values (`${title}: ${msg}`) writes a text built elsewhere: it must use a key too.
  const ui = file in UI_FILES;
  const only = UI_FILES[file] ?? (() => true);
  return {
    lines: [...new Map(lines.filter((l) => (words(l) || (ui && l.dynamic)) && only(l.text) && (withOwnLines || !ownLine(file, l.text))).map((l) => [`${l.line}:${l.text}`, l])).values()],
    // A key is looked up as the program sees it: `\'` in the source is a plain `'` at run time.
    keys: [...new Map(keys.filter((k) => k.text.trim()).map((k) => ({ ...k, text: k.text.replace(/\\(['"\\])/g, '$1') })).map((k) => [k.text, k])).values()],
  };
}

const inCatalog = (key: string) => Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS.en, `${HISTORY_CTX}::${key}`);

describe('history lines of the command files (oversaet-rest-kommandoer-01)', () => {
  it('finds the lines and the keys in the command files', () => {
    const all = FILES.map((f) => historyLiterals(f));
    expect(all.flatMap((a) => a.lines).length + all.flatMap((a) => a.keys).length).toBeGreaterThanOrEqual(400);
  });

  it('writes no English line with values without a key', () => {
    const raw = ALL_FILES.flatMap((file) => historyLiterals(file).lines.filter((l) => l.dynamic).map((l) => `${file}:${l.line}: ${l.text}`));
    expect(raw, raw.join('\n')).toEqual([]);
  });

  it('has a translation for every fixed line in every language', () => {
    const english = ALL_FILES.flatMap((file) => historyLiterals(file).lines.filter((l) => !l.dynamic)
      .flatMap((l) => OTHER_LANGS.filter((lang) => commandHistoryLine(l.text, lang) === l.text).map((lang) => `${lang}: ${file}:${l.line}: ${l.text}`)));
    expect(english, english.join('\n')).toEqual([]);
  });

  it('has every key of the history helpers in the catalog, translated in every language', () => {
    const missing = ALL_FILES.flatMap((file) => historyLiterals(file).keys.flatMap((k) => {
      if (k.dynamic) return [`${file}:${k.line}: key with \${…}: ${k.text}`];
      if (!inCatalog(k.text)) return [`${file}:${k.line}: not in en.json: ${k.text}`];
      return OTHER_LANGS.filter((lang) => !UI_TRANSLATIONS[lang][`${HISTORY_CTX}::${k.text}`]).map((lang) => `${lang}: ${file}:${k.line}: ${k.text}`);
    }));
    expect(missing, missing.join('\n')).toEqual([]);
  });

  it('has the texts of other modules that these files show as parts, translated in every language', () => {
    const keys = extraKeys();
    expect(keys.length).toBeGreaterThanOrEqual(50);
    const missing = keys.flatMap((key) => !inCatalog(key) ? [`not in en.json: ${key}`]
      : OTHER_LANGS.filter((lang) => !UI_TRANSLATIONS[lang][`${HISTORY_CTX}::${key}`]).map((lang) => `${lang}: ${key}`));
    expect(missing, missing.join('\n')).toEqual([]);
  });

  it('has the lines of the translators of their own translated in every language (udvikling-opstart-01)', () => {
    const english = OWN_LINES.flatMap((o) => o.samples.flatMap((line) =>
      OTHER_LANGS.filter((lang) => commandHistoryLine(line, lang) === line && !SAME_WORDS.has(`${lang}: ${line}`)).map((lang) => `${lang}: ${o.file}: ${line}`)));
    expect(english, english.join('\n')).toEqual([]);
    // Each pattern still finds its line in the file: a changed line falls back to the checks above.
    const unused = OWN_LINES.filter((o) => !historyLiterals(o.file, true).lines.some((l) => o.text.test(l.text))).map((o) => `${o.file}: ${o.text}`);
    expect(unused, unused.join('\n')).toEqual([]);
  });

  it('keeps every placeholder of a key in its translations', () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    const wrong = Object.keys(UI_TRANSLATIONS.en).filter((k) => k.startsWith(`${HISTORY_CTX}::`)).flatMap((k) =>
      OTHER_LANGS.filter((lang) => UI_TRANSLATIONS[lang][k] !== undefined && names(UI_TRANSLATIONS[lang][k]) !== names(k.slice(HISTORY_CTX.length + 2)))
        .map((lang) => `${lang}: ${k} → ${UI_TRANSLATIONS[lang][k]}`));
    expect(wrong, wrong.join('\n')).toEqual([]);
  });
});
