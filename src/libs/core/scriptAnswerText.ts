import { trFmt, type AppLanguage } from './i18n';

/**
 * script-svar-01: the messages of a .scr run whose answers stand on their own lines. The engine writes English (the
 * command history keeps it); scriptAnswerErrorText and scriptNoticeText show them in the UI language. The question a
 * command asks stays as the command line writes it.
 */

const TF = 'tekstfejl';

export const SCRIPT_WAITING = '{command} is still waiting for an answer to "{question}". "{input}" starts a new command, so the answer is missing. Write the answer on the line before it.';
export const SCRIPT_WAITING_END = '{command} is still waiting for an answer to "{question}", but the script ended. Write the answer on a new line at the end.';
export const SCRIPT_INVALID_ANSWER = 'Invalid input "{input}" for {command}: {question}';
export const SCRIPT_FILE_PICKER = '{command} was skipped: it opens a file picker, which a script cannot fill in. Attach the file afterwards with {command} on the command line.';

/** Host actions that only open a file picker: a script cannot answer them. */
export const SCRIPT_FILE_PICKER_ACTIONS: ReadonlySet<string> = new Set(['imageAttach', 'pdfAttach', 'pdfImport', 'xrefAttach', 'svgImport', 'aiImport']);

export function scriptWaitingText(command: string, question: string, input: string): string {
  return SCRIPT_WAITING.replace('{command}', command).replace('{question}', question).replace('{input}', input);
}

export function scriptWaitingEndText(command: string, question: string): string {
  return SCRIPT_WAITING_END.replace('{command}', command).replace('{question}', question);
}

export function scriptFilePickerNotice(command: string): string {
  return SCRIPT_FILE_PICKER.replace(/\{command\}/g, command);
}

/** The reasons an answer is refused, after "Invalid input "x" for -CMD: ". {name} and {input} are filled in. */
const REASONS: readonly string[] = [
  'Block "{name}" is not in this drawing.',
  'View "{name}" is not in this drawing.',
  'Text style "{name}" is not in this drawing.',
  'Dimension style "{name}" is not in this drawing.',
  'Group "{name}" is not in this drawing.',
  'Desk2D has no "{name}" option here.',
  'a script plots Model to PDF. Plot the layout "{name}" with the Plot dialog.',
  'Desk2D plots to PDF only. Write DWG To PDF.pc3 (or another PDF device) here.',
  'Desk2D has the paper sizes A0, A1, A2, A3, A4, Letter, ANSI B, ANSI C, ANSI D and Arch D.',
  'in a script, -GROUP takes Create (C), Unnamed (U) or Explode (E). To group objects, write -GROUP C, the name, the description and the objects.',
  'A group named "{name}" already exists.',
  'Select objects (no objects were selected).',
  'the selected objects already use "{name}" (circular block reference).',
  'the scale must be greater than 0.',
];

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const REASON_RES = REASONS.map((r) => ({ key: r, re: new RegExp(`^${escapeRe(r).replace('\\{name\\}', '(.*)')}$`, 's') }));

/** One English reason in the UI language; the text itself when it is a question (a prompt) or unknown. */
export function scriptReasonText(reason: string, lang: AppLanguage): string {
  for (const { key, re } of REASON_RES) {
    const m = re.exec(reason);
    if (m) return trFmt(key, { name: m[1] ?? '' }, lang, TF);
  }
  return reason;
}

const isKnownReason = (reason: string): boolean => REASON_RES.some(({ re }) => re.test(reason));

const WAITING_RE = /^(\S+) is still waiting for an answer to "(.*)"\. "(.*)" starts a new command, so the answer is missing\. Write the answer on the line before it\.$/s;
const WAITING_END_RE = /^(\S+) is still waiting for an answer to "(.*)", but the script ended\. Write the answer on a new line at the end\.$/s;
const INVALID_RE = /^Invalid input "(.*)" for (-?[A-Z]+): (.+)$/s;
const PICKER_RE = /^(\S+) was skipped: it opens a file picker, which a script cannot fill in\. Attach the file afterwards with \1 on the command line\.$/s;

/** A script-svar-01 run error in the UI language, or null when the text is not one of them. */
export function scriptAnswerErrorText(text: string, lang: AppLanguage): string | null {
  let m: RegExpExecArray | null;
  if ((m = WAITING_RE.exec(text))) return trFmt(SCRIPT_WAITING, { command: m[1], question: m[2], input: m[3] }, lang, TF);
  if ((m = WAITING_END_RE.exec(text))) return trFmt(SCRIPT_WAITING_END, { command: m[1], question: m[2] }, lang, TF);
  // A dash command's prompt or refusal; a command without a dash only with one of these reasons (HATCH's scale).
  if ((m = INVALID_RE.exec(text)) && (m[2].startsWith('-') || isKnownReason(m[3]))) return trFmt(SCRIPT_INVALID_ANSWER, { input: m[1], command: m[2], question: scriptReasonText(m[3], lang) }, lang, TF);
  return null;
}

/** A notice of the run ("Line 3: IMAGEATTACH was skipped …") in the UI language. */
export function scriptNoticeText(text: string, lang: AppLanguage): string {
  if (lang === 'en') return text;
  const line = /^Line (\d+): (.+)$/s.exec(text);
  const body = line ? line[2] : text;
  const m = PICKER_RE.exec(body);
  if (!m) return text;
  const shown = trFmt(SCRIPT_FILE_PICKER, { command: m[1] }, lang, TF);
  return line ? trFmt('Line {line}: {error}', { line: line[1], error: shown }, lang, TF) : shown;
}

/** The fixed English texts of this file, for the catalog check. */
export const SCRIPT_ANSWER_TEXTS: readonly string[] = [SCRIPT_WAITING, SCRIPT_WAITING_END, SCRIPT_INVALID_ANSWER, SCRIPT_FILE_PICKER, ...REASONS];
