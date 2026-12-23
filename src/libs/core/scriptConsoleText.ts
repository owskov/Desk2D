import { trFmt, trUi, type AppLanguage } from './i18n';

/**
 * Texts of the Scripts & Macros console in the UI language. Every English source string is a catalog key.
 * The command history keeps the English line (like the other history fixes); `scriptHistoryLine` shows it
 * in the UI language.
 */

export interface DrawingDiffCounts {
  created: number;
  changed: number;
  deleted: number;
  layers?: number;
}

/** "one::" holds the singular where a language inflects the word (English keeps "1 changed" / "2 changed"). */
const count = (n: number, one: string, other: string, lang: AppLanguage): string =>
  n === 1 ? trFmt(one, { count: n }, lang, one === other ? 'one' : undefined) : trFmt(other, { count: n }, lang);

/** What a run did to the drawing, e.g. "7 new objects, 1 changed". */
export function drawingDiffText(d: DrawingDiffCounts, lang: AppLanguage = 'en'): string {
  const parts: string[] = [];
  if (d.created) parts.push(count(d.created, '{count} new object', '{count} new objects', lang));
  if (d.changed) parts.push(count(d.changed, '{count} changed', '{count} changed', lang));
  if (d.deleted) parts.push(count(d.deleted, '{count} deleted', '{count} deleted', lang));
  if (d.layers) parts.push(count(d.layers, '{count} new layer', '{count} new layers', lang));
  return parts.length ? parts.join(', ') : trUi('no drawing changes', lang);
}

/** "LISP finished: …", "JavaScript finished: …" or "<NEWCMD> finished: …". */
export function runFinishedText(label: string, d: DrawingDiffCounts, lang: AppLanguage = 'en'): string {
  return trFmt('{label} finished: {result}.', { label, result: drawingDiffText(d, lang) }, lang);
}

export function scriptFinishedText(commands: number, d: DrawingDiffCounts, lang: AppLanguage = 'en'): string {
  return trFmt('Script finished: {commands}, {result}.', {
    commands: count(commands, '{count} command', '{count} commands', lang),
    result: drawingDiffText(d, lang),
  }, lang);
}

export function newCommandsReadyText(names: readonly string[], lang: AppLanguage = 'en'): string {
  return trFmt(
    names.length === 1
      ? 'New command ready: {names} — type it in the command line or click Run below.'
      : 'New commands ready: {names} — type them in the command line or click Run below.',
    { names: names.join(', ') },
    lang,
  );
}

export function loadedFileText(name: string, lines: number, run: string, lang: AppLanguage = 'en'): string {
  return trFmt(
    lines === 1 ? 'Loaded "{name}" ({count} line). Press {run} to run it.' : 'Loaded "{name}" ({count} lines). Press {run} to run it.',
    { name, count: lines, run: trUi(run, lang) },
    lang,
  );
}

export function selectionText(selected: number, target: string, lang: AppLanguage = 'en'): string {
  if (!selected) return trUi('Nothing selected (select objects first if the code should work on them).', lang);
  return trFmt(selected === 1 ? '{count} selected object → {target}' : '{count} selected objects → {target}', { count: selected, target }, lang);
}

export function otherDrawingText(names: readonly string[], lang: AppLanguage = 'en'): string {
  return trFmt(
    names.length === 1
      ? '{names} is loaded in another drawing only — run the file again here to use it in this drawing.'
      : '{names} are loaded in another drawing only — run the file again here to use them in this drawing.',
    { names: names.join(', ') },
    lang,
  );
}

// The English phrases in the example code: comments and the messages the examples print. Each is a catalog key.
// The translations go into code (LISP strings, JS template literals), so they never contain " ` \ $ or a line break.
export const SCRIPT_EXAMPLE_PHRASES: readonly string[] = [
  'Row of 6 holes Ø12 with 50 mm spacing',
  'Each line is what you would type in the command line.',
  'Closed rectangle and a circle',
  'Bolt circle: 6 holes on a circle with radius 80',
  'Bolt circle done.',
  'Defines the command NUMBER. Select circles, then type NUMBER.',
  'Select some circles first, then run NUMBER.',
  'Holes numbered:',
  'Flange: 6 holes on a circle + outer ring',
  'Flange with 6 holes drawn.',
  'Select circles first, then Run.',
  'Select some circles first.',
];

// Longest first, so a phrase that contains another one is replaced whole.
const PHRASES_LONGEST_FIRST = [...SCRIPT_EXAMPLE_PHRASES].sort((a, b) => b.length - a.length);

/** Example code with its comments and messages in the UI language. Commands and code stay as they are. */
export function localizeExampleCode(code: string, lang: AppLanguage): string {
  if (lang === 'en') return code;
  let out = code;
  for (const phrase of PHRASES_LONGEST_FIRST) {
    const text = trUi(phrase, lang);
    if (text !== phrase && !/["`\\$\r\n]/.test(text)) out = out.split(phrase).join(text);
  }
  return out;
}

// Lines the panel adds to the command history (English), shown in the UI language.
const STATIC_HISTORY_LINES: ReadonlySet<string> = new Set([
  'APPLOAD: Opened the Script Console (LISP).',
  'SCRIPT: Opened the Script Console (.scr command script).',
]);

/** Parses the English text of `drawingDiffText` back into counts; null when it is not exactly such a text. */
function parseDrawingDiff(text: string): DrawingDiffCounts | null {
  if (text === 'no drawing changes') return { created: 0, changed: 0, deleted: 0, layers: 0 };
  const d = { created: 0, changed: 0, deleted: 0, layers: 0 };
  for (const part of text.split(', ')) {
    let m: RegExpExecArray | null;
    if ((m = /^(\d+) new objects?$/.exec(part)) && !d.created) d.created = Number(m[1]);
    else if ((m = /^(\d+) changed$/.exec(part)) && !d.changed) d.changed = Number(m[1]);
    else if ((m = /^(\d+) deleted$/.exec(part)) && !d.deleted) d.deleted = Number(m[1]);
    else if ((m = /^(\d+) new layers?$/.exec(part)) && !d.layers) d.layers = Number(m[1]);
    else return null;
  }
  return d;
}

/** A Scripts console history line in the UI language, or null when the line is not one of them. */
export function scriptHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (STATIC_HISTORY_LINES.has(line)) return trUi(line, lang);
  let m: RegExpExecArray | null;
  if ((m = /^Script finished: (\d+) commands?, (.+)\.$/.exec(line))) {
    const d = parseDrawingDiff(m[2]);
    return d ? scriptFinishedText(Number(m[1]), d, lang) : null;
  }
  if ((m = /^(\S+) finished: (.+)\.$/.exec(line))) {
    const d = parseDrawingDiff(m[2]);
    return d ? runFinishedText(m[1], d, lang) : null;
  }
  if ((m = /^New commands? ready: (.+) — type (?:it|them) in the command line or click Run below\.$/.exec(line))) {
    return newCommandsReadyText(m[1].split(', '), lang);
  }
  if ((m = /^Startup copy "(.+)" updated\.$/.exec(line))) return trFmt('Startup copy "{name}" updated.', { name: m[1] }, lang);
  return null;
}
