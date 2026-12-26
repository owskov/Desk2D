/**
 * array-fra-script-01: a command that opens a dialog cannot be answered from a .scr or LISP. Before, the dialog was
 * dropped and the script went on, so the answers on the next lines ran as commands ("-ARRAY L  R 2 6 …" gave
 * Unknown command "R", "-PURGE A * N" started ARC). Now the run stops at that command and says why. The English text
 * is the engine's error; scriptErrorText shows it in the UI language.
 */

export const SCRIPT_DIALOG_STOP = '{command} opens a dialog, which a script cannot fill in. The script stopped here, so the next lines are not run as commands.';

/** The same stop when the command has no name to show (script-svar-01: the reserve text was the English "This command"). */
export const SCRIPT_DIALOG_STOP_NAMELESS = 'This command opens a dialog, which a script cannot fill in. The script stopped here, so the next lines are not run as commands.';

/** One extra sentence for the commands people write in scripts, keyed by the dialog the command opens. */
export const SCRIPT_DIALOG_HINTS: Readonly<Record<string, string>> = {
  array: 'For a new array, use -ARRAY: it asks for its values one by one.',
  plot: 'A script can write a file with SAVE, DXFOUT, DWGOUT or SVGOUT. Print or make the PDF in the Plot dialog afterwards.',
  hatch: 'In HATCH, S opens the settings. In a script, give a point inside the closed area (x,y) instead.',
  filePicker: 'Attach the file afterwards with the same command on the command line.',
};

/** For a word with a dash (-INSERT, -PLOT …) that Desk2D only has as a dialog. */
export const SCRIPT_DASH_HINT = 'Desk2D has no typed prompts for {command} yet.';

/** The words a script writes for the dialog of each array command, so every one of them points to -ARRAY. */
const ARRAY_DIALOGS = new Set(['array']);

/** The run error for `word` (as written in the script) when its command opened `dialog`. */
export function scriptDialogStopText(word: string, dialog: string): string {
  const command = word.trim();
  const parts = [command ? SCRIPT_DIALOG_STOP.replace('{command}', command) : SCRIPT_DIALOG_STOP_NAMELESS];
  const hint = SCRIPT_DIALOG_HINTS[dialog];
  if (hint) parts.push(hint);
  else if (/^'?[_.]*-/.test(command) && !ARRAY_DIALOGS.has(dialog)) parts.push(SCRIPT_DASH_HINT.replace('{command}', command.replace(/^'?[_.]*/, '')));
  return parts.join(' ');
}

const STOP_RE = /^(.+?) opens a dialog, which a script cannot fill in\. The script stopped here, so the next lines are not run as commands\.(?: (.+))?$/s;

/** Splits a stop error back into its command and the English hint, or null when the text is not one. */
export function parseScriptDialogStop(text: string): { command: string; hint?: string } | null {
  const m = STOP_RE.exec(text);
  return m ? { command: m[1], ...(m[2] ? { hint: m[2] } : {}) } : null;
}

/**
 * A dash word Desk2D runs at once, without the options other programs ask for (-PURGE, -OSNAP …): the answers
 * after it would start other commands ("A" is ARC), so the run stops before the command does anything.
 */
export const SCRIPT_DASH_NO_OPTIONS = '{command} takes no options in Desk2D, so "{rest}" after it would run as commands. The script stopped here, before {command} ran.';

export function scriptDashNoOptionsText(word: string, rest: string): string {
  const command = word.trim();
  return SCRIPT_DASH_NO_OPTIONS.replace(/\{command\}/g, command).replace('{rest}', rest.trim());
}

const NO_OPTIONS_RE = /^(.+?) takes no options in Desk2D, so "(.*)" after it would run as commands\. The script stopped here, before \1 ran\.$/s;

export function parseScriptDashNoOptions(text: string): { command: string; rest: string } | null {
  const m = NO_OPTIONS_RE.exec(text);
  return m ? { command: m[1], rest: m[2] } : null;
}

/** A word written with a command-line dash: -PURGE, _-INSERT, '-PAN … (not a negative number). */
export function isDashWord(word: string): boolean {
  return /^'?[_.]*-[A-Z]/i.test(word.trim());
}
