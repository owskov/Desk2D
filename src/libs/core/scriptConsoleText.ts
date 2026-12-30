import { historyRestLine } from './historyRestText';
import { trFmt, trUi, type AppLanguage } from './i18n';
import {
  parseScriptDashNoOptions,
  parseScriptDialogStop,
  SCRIPT_DASH_HINT,
  SCRIPT_DASH_NO_OPTIONS,
  SCRIPT_DIALOG_HINTS,
  SCRIPT_DIALOG_STOP,
  SCRIPT_DIALOG_STOP_NAMELESS,
} from './scriptDialogStop';
import { scriptAnswerErrorText } from './scriptAnswerText';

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

/** Lines in a loaded file as an editor counts them: the line break at the end does not start another line. */
export function fileLineCount(text: string): number {
  const body = text.replace(/\r?\n$/, '');
  return body ? body.split(/\r?\n/).length : 0;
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
  'Row of 6 holes Ø12, spaced 50 apart',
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
  'Script console closed to show the result — your code is kept (Tools → LISP / Run Script / JS Macro).',
]);

const TF = 'tekstfejl';

// ---- Errors and notes Desk2D writes in the panel (the engines' own LISP/JS parser errors stay as written) ----

/** Fixed Desk2D messages shown as a run error, also in the command history. Each is a catalog key. */
const FIXED_ERRORS: ReadonlySet<string> = new Set([
  'Macro failed.',
  'Macro failed',
  'Macro result discarded because the drawing changed.',
  'TRACE is active: the base drawing is protected, so the macro could not move, delete or restyle it. Nothing was changed. Click "Exit Trace" (or run a macro that only adds new objects) and run it again.',
  'Macro result was not applied: the drawing is protected or changed while it ran. Nothing was changed. Run it again.',
  'Macro result discarded: Paper Space is active. Switch to Model Space (click "Model") and run it again.',
  'Macro result discarded: the drawing view changed (layout or TRACE) while the macro was running. Run it again.',
  'Macro result discarded: drawing or units changed while the macro was running.',
  'Macro result discarded: the drawing was edited while the macro was running, so its result may be out of date. Run it again.',
  'Macro result discarded: block definitions changed while the macro was running. Run it again.',
  'Macro result discarded: a layer was deleted or renamed (or a new one added) while the macro ran, so the layer list it read is out of date. Run it again.',
  'Macro result discarded: an object it changed was edited while the macro was running.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to undo base-model edits.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to redo base-model edits.',
  // script-lang-koersel-01: a long .scr stopped with Esc / Stop, or overtaken by a change from outside.
  'Stopped by the user before this line.',
  'Script result discarded: the drawing changed while the script ran. Nothing was changed. Run it again.',
]);

const LAYER_STATES = ['frozen', 'thawed', 'turned off', 'turned on'] as const;
type LayerState = (typeof LAYER_STATES)[number];

const RAN_BEFORE = / \((\d+) command\(s\) ran before the error\)$/;
const KEPT_AFTER_STOP = / \((\d+) command\(s\) ran and are kept as one undo step\)$/;
/** The engine's Stop error (scriptRunner SCRIPT_STOPPED_MESSAGE), after "Line N: ". */
const STOPPED = 'Stopped by the user before this line.';

/** The English error the panel shows when a script stopped part-way (kept English for the history). */
export function ranBeforeErrorText(error: string, commands: number): string {
  if (!commands) return error;
  // Stop is not an error: say that what ran is kept, as F1 does.
  return error.endsWith(STOPPED)
    ? `${error} (${commands} command(s) ran and are kept as one undo step)`
    : `${error} (${commands} command(s) ran before the error)`;
}

/** A run error in the UI language: Desk2D's own messages are translated, engine errors stay as written. */
export function scriptErrorText(text: string, lang: AppLanguage = 'en'): string {
  if (lang === 'en' || !text) return text;
  let m: RegExpExecArray | null;
  if ((m = KEPT_AFTER_STOP.exec(text))) {
    const n = Number(m[1]);
    return trFmt(n === 1 ? '{error} (1 command ran and is kept as one undo step)' : '{error} ({count} commands ran and are kept as one undo step)',
      { error: scriptErrorText(text.slice(0, m.index), lang), count: n }, lang, TF);
  }
  if ((m = RAN_BEFORE.exec(text))) {
    const n = Number(m[1]);
    return trFmt(n === 1 ? '{error} (1 command ran before the error)' : '{error} ({count} commands ran before the error)',
      { error: scriptErrorText(text.slice(0, m.index), lang), count: n }, lang, TF);
  }
  if (FIXED_ERRORS.has(text)) return trUi(text, lang, TF);
  // LISP errors carry the line of the failing form: "Line 3: Paper Space is active (…)".
  if ((m = /^Line (\d+): (.+)$/s.exec(text))) {
    // The engine's own error (e.g. a JS TypeError) stays as written, but "Line N" is always in the UI language.
    return trFmt('Line {line}: {error}', { line: m[1], error: scriptErrorText(m[2], lang) }, lang, TF);
  }
  // broek-indtastning-01: "6 3/4" in a script, split by the space.
  if ((m = /^Invalid input "(.*)" after "(.*)": a space ends the input like Enter\. Type (.*) without a space\.$/s.exec(text)))
    return trFmt('Invalid input "{input}" after "{whole}": a space ends the input like Enter. Type {suggestion} without a space.', { input: m[1], whole: m[2], suggestion: m[3] }, lang, TF);
  // vinkel-broek-og-valg-01: "<45" in a script (no angle lock), the same line as in the history.
  if (/^Invalid input ".*": there is no angle lock with </s.test(text)) return historyRestLine(text, lang) ?? text;
  // broek-mellemrum-01: feet/inch marks and invalid spaced fractions, the same lines as in the history.
  if (/^Invalid input ".*"(?:\. Check the length|: a space only joins|: for a fraction type 14-1\/2)/s.test(text)) {
    return historyRestLine(text, lang) ?? text;
  }
  if ((m = /^Paper Space is active \("(.*)"\): JavaScript macros change Model Space geometry\. Switch to Model Space \(click "Model"\) and run again\.$/s.exec(text)))
    return trFmt('Paper Space is active ("{layout}"): JavaScript macros change Model Space geometry. Switch to Model Space (click "Model") and run again.', { layout: m[1] }, lang, TF);
  if ((m = /^Paper Space is active \("(.*)"\): \(command "(.*)"\) targets Model Space geometry\. Switch to Model Space \(MSPACE\) first\.$/s.exec(text)))
    return trFmt('Paper Space is active ("{layout}"): (command "{command}") targets Model Space geometry. Switch to Model Space (MSPACE) first.', { layout: m[1], command: m[2] }, lang, TF);
  if ((m = /^Paper Space is active \("(.*)"\): "(.*)" targets Model Space geometry\. Switch to Model Space \(MSPACE\) first\.$/s.exec(text)))
    return trFmt('Paper Space is active ("{layout}"): "{command}" targets Model Space geometry. Switch to Model Space (MSPACE) first.', { layout: m[1], command: m[2] }, lang, TF);
  if ((m = /^Macro result discarded: the current layer changed to "(.*)" while the macro ran, so its new objects would land on the old one\. Run it again\.$/s.exec(text)))
    return trFmt('Macro result discarded: the current layer changed to "{layer}" while the macro ran, so its new objects would land on the old one. Run it again.', { layer: m[1] }, lang, TF);
  if ((m = /^Macro result discarded: layer "(.*)" was (frozen|thawed|turned off|turned on) while the macro ran, which changes the objects it could see\. Run it again\.$/s.exec(text)))
    return trFmt(`Macro result discarded: layer "{layer}" was ${m[2]} while the macro ran, which changes the objects it could see. Run it again.`, { layer: m[1] }, lang, TF);
  if ((m = /^(.*): (Paper Space is active\. Switch to Model Space(?: \(MSPACE\))? first\.)$/s.exec(text)) && /^(entdel|entmod|entmake|entmakex)$/.test(m[1]))
    return `${m[1]}: ${trUi(m[2], lang, TF)}`;
  // array-fra-script-01: a dialog or a dash word without options stopped the run.
  const answer = scriptAnswerErrorText(text, lang);
  if (answer) return answer;
  const stop = parseScriptDialogStop(text);
  if (stop) {
    const parts = [stop.command === 'This command' ? trUi(SCRIPT_DIALOG_STOP_NAMELESS, lang, TF) : trFmt(SCRIPT_DIALOG_STOP, { command: stop.command }, lang, TF)];
    const dash = stop.hint ? /^Desk2D has no typed prompts for (.+) yet\.$/.exec(stop.hint) : null;
    if (dash) parts.push(trFmt(SCRIPT_DASH_HINT, { command: dash[1] }, lang, TF));
    else if (stop.hint) parts.push(Object.values(SCRIPT_DIALOG_HINTS).includes(stop.hint) ? trUi(stop.hint, lang, TF) : stop.hint);
    return parts.join(' ');
  }
  const noOptions = parseScriptDashNoOptions(text);
  if (noOptions) return trFmt(SCRIPT_DASH_NO_OPTIONS, { command: noOptions.command, rest: noOptions.rest }, lang, TF);
  return beginnerErrorText(text, lang) ?? text;
}

/** "A", "A or B", "A, B or C" in the UI language. */
const orList = (names: readonly string[], lang: AppLanguage): string =>
  names.length === 1 ? names[0]
    : names.length === 2 ? trFmt('{a} or {b}', { a: names[0], b: names[1] }, lang, TF)
      : trFmt('{a}, {b} or {c}', { a: names.slice(0, -2).join(', '), b: names[names.length - 2], c: names[names.length - 1] }, lang, TF);

/**
 * The engine errors a first-time user meets most (core-find-scripts-01 user test): an endless loop, a misspelt
 * command or function, and a command that still waits for input. Other engine errors stay as written.
 */
function beginnerErrorText(text: string, lang: AppLanguage): string | null {
  let m: RegExpExecArray | null;
  if ((m = /^Execution step limit \((\d+)\) exceeded \(possible infinite loop\)\.$/.exec(text)))
    return trFmt('Execution step limit ({max}) exceeded (possible infinite loop).', { max: m[1] }, lang, TF);
  if ((m = /^command: unknown command "(.*)"\.$/s.exec(text)))
    return trFmt('command: unknown command "{name}".', { name: m[1] }, lang, TF);
  if ((m = /^no function definition: (\S+)$/.exec(text)))
    return trFmt('no function definition: {name}', { name: m[1] }, lang, TF);
  if ((m = /^Unknown command "(.*)"\. Did you mean (.+)\?$/s.exec(text)))
    return trFmt('Unknown command "{name}". Did you mean {names}?', { name: m[1], names: orList(m[2].split(/, | or /), lang) }, lang, TF);
  if ((m = /^Unknown command "(.*)"\.(?: (.+))?$/s.exec(text))) {
    const head = trFmt('Unknown command "{name}".', { name: m[1] }, lang, TF);
    return m[2] ? `${head} ${trUi(m[2], lang)}` : head;
  }
  if ((m = /^(\S+) ended without drawing anything because it was still waiting for input\. Add the missing value to this line\.$/.exec(text)))
    return trFmt('{cmd} ended without drawing anything because it was still waiting for input. Add the missing value to this line.', { cmd: m[1] }, lang, TF);
  if ((m = /^Invalid input (".*") for (-?[A-Z][A-Z0-9_]*)\.$/s.exec(text)))
    return trFmt('Invalid input {input} for {cmd}.', { input: m[1], cmd: m[2] }, lang);
  if ((m = /^Macro stopped after (\d+) s\. Is there an endless loop \(while\/for without an end\), or does it build up too much data\? Your drawing is unchanged\.$/.exec(text)))
    return trFmt('Macro stopped after {seconds} s. Is there an endless loop (while/for without an end), or does it build up too much data? Your drawing is unchanged.', { seconds: m[1] }, lang, TF);
  if ((m = /^(\S+) is still waiting for input, so "(.*)" was read as part of it\. Put an empty line before "\2" to end \1\.$/s.exec(text)))
    return trFmt('{cmd} is still waiting for input, so "{word}" was read as part of it. Put an empty line before "{word}" to end {cmd}.', { cmd: m[1], word: m[2] }, lang, TF);
  return null;
}

/** The note under a JavaScript or LISP error: the drawing is unchanged, and which line to fix when the error has one. */
export function jsErrorNoteText(error: string, lang: AppLanguage = 'en', run = 'Run JavaScript'): string {
  // The error itself already says so (the JS macro time-out): no second note.
  if (/Your drawing is unchanged\.$/.test(error)) return '';
  const line = /^(?:[^:\n]*: )?Line (\d+):/.exec(error)?.[1];
  return line
    ? trFmt('Nothing in the drawing was changed. Fix line {line} and click {run} again.', { line, run: trUi(run, lang) }, lang, 'script')
    : trUi('Nothing in the drawing was changed.', lang, 'script');
}

/** Why a read-only macro's output may be stale, from the English discard reason. */
export function staleNoteText(why: string, lang: AppLanguage = 'en'): string {
  let note: string;
  if (/Paper Space|view changed/.test(why)) note = trUi('the view changed to a layout while the macro ran', lang, TF);
  else if (/current layer/.test(why)) note = trUi('the current layer changed while the macro ran', lang, TF);
  else {
    const layer = /layer "([^"]+)" was (frozen|thawed|turned off|turned on)/.exec(why);
    if (layer && (LAYER_STATES as readonly string[]).includes(layer[2]))
      note = trFmt(`layer "{layer}" was ${layer[2] as LayerState} while the macro ran`, { layer: layer[1] }, lang, TF);
    else if (/layer/.test(why)) note = trUi('the layers changed while the macro ran', lang, TF);
    else note = trUi('the drawing changed while the macro ran', lang, TF);
  }
  return trFmt('Note: {note} — these values may be out of date. Run it again to refresh them.', { note }, lang, TF);
}

const RUN_LABELS = ['Run Script', 'Run LISP', 'Run JavaScript'] as const;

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
  if (STATIC_HISTORY_LINES.has(line)) return trUi(line, lang, TF);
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
  // "Run LISP: <error>" (the panel's run button) and "Script stopped: <error>".
  if ((m = /^(Run Script|Run LISP|Run JavaScript): (.+)$/s.exec(line)) && (RUN_LABELS as readonly string[]).includes(m[1]))
    return `${trUi(m[1], lang)}: ${scriptErrorText(m[2], lang)}`;
  if ((m = /^Script stopped: (.+)$/s.exec(line))) return trFmt('Script stopped: {error}', { error: scriptErrorText(m[1], lang) }, lang, TF);
  if (FIXED_ERRORS.has(line) && line.startsWith('TRACE mode active')) return trUi(line, lang, TF);
  return null;
}
