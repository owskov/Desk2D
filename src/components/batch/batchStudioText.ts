/**
 * File studio texts (Save, Overwrite, Close) in the UI language. Pure, so they can be tested without the studio.
 *
 * Every text is a `batch::` catalog key with its own wording for 1 and for more than one, so no language
 * shows "file(s)". File, folder and action names are filled in as written.
 */
import { trFmt, type AppLanguage } from '../../libs/core/i18n';

export const BATCH_CTX = 'batch';

/** What the studio does to a file, used in "1 cleaned file is not saved yet." and the Save tooltip. */
export type BatchItemVerb = 'cleaned' | 'prepared' | 'processed';

const KEYS = new Set<string>();
const key = (k: string): string => {
  KEYS.add(k);
  return k;
};
const pair = (one: string, many: string) => [key(one), key(many)] as const;
type Pair = readonly [string, string];

/** A file studio catalog text with `{placeholders}` filled in. */
export function batchText(k: string, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return trFmt(k, vars, lang, BATCH_CTX);
}

/** The singular text for 1, the plural text for every other count. */
function counted(n: number, [one, many]: Pair, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return batchText(n === 1 ? one : many, lang, { ...vars, count: n });
}

// ---- Save ----

const ZIP_SAVED = pair(
  'Saved 1 file to {zip}. Extract to a folder separate from the source files.',
  'Saved {count} files to {zip}. Extract to a folder separate from the source files.',
);
const ZIP_SAVED_REPORT = pair(
  'Saved 1 file to {zip} (incl. report CSV/JSON). Extract to a folder separate from the source files.',
  'Saved {count} files to {zip} (incl. report CSV/JSON). Extract to a folder separate from the source files.',
);

/** Banner after a ZIP download. */
export function zipSavedText(count: number, zip: string, withReport: boolean, lang: AppLanguage): string {
  return counted(count, withReport ? ZIP_SAVED_REPORT : ZIP_SAVED, lang, { zip });
}

const FOLDER_SAVED = pair('Saved 1 file to folder "{folder}".', 'Saved {count} files to folder "{folder}".');
const FOLDER_SAVED_REPORT = pair(
  'Saved 1 file to folder "{folder}" + report (CSV/JSON).',
  'Saved {count} files to folder "{folder}" + report (CSV/JSON).',
);
const SELECTED_FOLDER = key('selected folder');
const NOTHING_CHANGED = key('No existing file was changed (each name was checked right before it was written).');
const OVERWROTE = key('Overwrote {files} as confirmed.');
const OVERWROTE_WITH_REPORTS = key('Overwrote {files} and {reports} as confirmed.');
const EXISTING_FILES = pair('1 existing file', '{count} existing files');
const REPORT_FILES = pair('1 report file', '{count} report files');

/** Banner after writing to a folder: what was saved, then whether existing files were overwritten. */
export function folderSavedText(
  s: { count: number; folder: string | undefined; withReport: boolean; overwrote: number; overwroteReports: number },
  lang: AppLanguage,
): string {
  const folder = s.folder ?? batchText(SELECTED_FOLDER, lang);
  const saved = counted(s.count, s.withReport ? FOLDER_SAVED_REPORT : FOLDER_SAVED, lang, { folder });
  const files = counted(s.overwrote, EXISTING_FILES, lang);
  const tail =
    s.overwrote + s.overwroteReports === 0
      ? batchText(NOTHING_CHANGED, lang)
      : s.overwroteReports > 0
        ? batchText(OVERWROTE_WITH_REPORTS, lang, { files, reports: counted(s.overwroteReports, REPORT_FILES, lang) })
        : batchText(OVERWROTE, lang, { files });
  // Chinese sentences are not separated by a space.
  return lang === 'zh' ? `${saved}${tail}` : `${saved} ${tail}`;
}

const SAVE_STOPPED_WRITTEN = pair(
  'Save stopped: {error}. Written before the stop: 1 file ({names}). Save again to write the rest.',
  'Save stopped: {error}. Written before the stop: {count} files ({names}). Save again to write the rest.',
);
const SAVE_STOPPED_NOTHING = key('Save stopped: {error}. Nothing was written. Save again to write the rest.');

/** Banner when writing to a folder stopped part-way. `names` is the shortened list of written files. */
export function saveStoppedText(error: string, written: number, names: string, lang: AppLanguage): string {
  return written > 0
    ? counted(written, SAVE_STOPPED_WRITTEN, lang, { error, names })
    : batchText(SAVE_STOPPED_NOTHING, lang, { error });
}

const CLOSED_WRITTEN = pair(
  'save stopped because the studio was closed — 1 file was written before the stop ({names}).',
  'save stopped because the studio was closed — {count} files were written before the stop ({names}).',
);
const CLOSED_NOTHING = key('save stopped because the studio was closed — nothing was written.');

/** History line (after the studio title) when the studio was closed during a folder save. */
export function saveClosedText(written: string[], lang: AppLanguage): string {
  return written.length > 0
    ? counted(written.length, CLOSED_WRITTEN, lang, { names: written.join(', ') })
    : batchText(CLOSED_NOTHING, lang);
}

const SAVE_FAILED = key('Save failed: {error}.');
const SAVE_FAILED_TRY_ZIP = key('Save failed: {error}. Try “ZIP download” instead.');

/** Banner when Save threw. `suggestZip` adds the hint to use ZIP download instead. */
export function saveFailedText(error: string, suggestZip: boolean, lang: AppLanguage): string {
  return batchText(suggestZip ? SAVE_FAILED_TRY_ZIP : SAVE_FAILED, lang, { error });
}

// ---- Overwrite ----

const ALREADY_EXIST = pair(
  '1 file already exists in “{folder}” (e.g. {names}). Overwrite it?',
  '{count} files already exist in “{folder}” (e.g. {names}). Overwrite them?',
);
const THE_FOLDER = key('folder');

/** The overwrite question. `names` holds the first few existing file names. */
export function overwritePromptText(count: number, folder: string | undefined, names: string, lang: AppLanguage): string {
  return counted(count, ALREADY_EXIST, lang, { folder: folder ?? batchText(THE_FOLDER, lang), names });
}

export const BATCH_SAVE_TEXT = {
  changedSincePressed: key('Something changed since Save was pressed — nothing was written. Press Save again.'),
  moreFilesAppeared: key('More files appeared in the folder since the check — nothing was written. Confirm again.'),
  /** Why a folder save stopped (shown inside "Save stopped: …"). */
  stale: key('settings, names or files changed during the save'),
  appeared: key('“{name}” appeared in the folder after the check and was NOT overwritten'),
  report: key('Report'),
  noOutput: key('no output to save'),
  showFirstSkipped: key('Show first'),
} as const;

// ---- The open drawing (changed in place, never part of the batch Save) ----

const IN_PLACE_ADDED = key('The open drawing is changed in place with “{action}”, not saved with the batch.');
const IN_PLACE_NOTHING = key('The open drawing is changed in place with “{action}” (one Undo step). Add {ext} files for a batch Save.');
const IN_PLACE_TOOLTIP = key('The open drawing is changed in place with “{action}” — add files for a batch Save');

/** "added" = banner after adding, "nothing" = banner when Save has only the open drawing, "tooltip" = Save button. */
export function inPlaceText(kind: 'added' | 'nothing' | 'tooltip', action: string, ext: string, lang: AppLanguage): string {
  const k = kind === 'added' ? IN_PLACE_ADDED : kind === 'nothing' ? IN_PLACE_NOTHING : IN_PLACE_TOOLTIP;
  return batchText(k, lang, { action, ext });
}

const NOTHING_BLOCKED = key('Nothing to save — {reasons}. Fix those rows (filter “To check”) first.');
const NOTHING_BLOCKED_MORE = key('Nothing to save — {reasons} (+{count} more). Fix those rows (filter “To check”) first.');

/** Banner when every row is held back: the first three reasons, then "+N more". */
export function nothingToSaveBlockedText(blocked: readonly string[], lang: AppLanguage): string {
  const reasons = blocked.slice(0, 3).join('; ');
  return blocked.length > 3
    ? batchText(NOTHING_BLOCKED_MORE, lang, { reasons, count: blocked.length - 3 })
    : batchText(NOTHING_BLOCKED, lang, { reasons });
}

const SKIPPED_BEFORE_ONE = key('1 ticked file will not be saved: {reasons}.');
const SKIPPED_BEFORE_MANY = key('{count} ticked files will not be saved: {reasons}.');
const SKIPPED_BEFORE_MORE = key('{count} ticked files will not be saved: {reasons} (+{more} more).');

/** Visible notice BEFORE Save listing ticked files that will be left out and why (up to 3 named + "+N more"). */
export function skippedBeforeSaveText(
  skipped: readonly { fileName: string; reason: string }[],
  lang: AppLanguage,
): string {
  const reasons = skipped
    .slice(0, 3)
    .map((s) => `${s.fileName} (${s.reason.replace(/[.。]$/u, '')})`)
    .join('; ');
  if (skipped.length === 1) return batchText(SKIPPED_BEFORE_ONE, lang, { reasons });
  if (skipped.length > 3) {
    return batchText(SKIPPED_BEFORE_MORE, lang, { count: skipped.length, reasons, more: skipped.length - 3 });
  }
  return batchText(SKIPPED_BEFORE_MANY, lang, { count: skipped.length, reasons });
}

// ---- Close with unsaved work, Save tooltip ----

const UNSAVED: Record<BatchItemVerb, Pair> = {
  cleaned: pair('1 cleaned file is not saved yet.', '{count} cleaned files are not saved yet.'),
  prepared: pair('1 prepared file is not saved yet.', '{count} prepared files are not saved yet.'),
  processed: pair('1 processed file is not saved yet.', '{count} processed files are not saved yet.'),
};
const NOTES_UNSAVED = pair(
  'Your notes on 1 file are not in a saved report yet (Save with “Report”, or CSV/JSON).',
  'Your notes on {count} files are not in a saved report yet (Save with “Report”, or CSV/JSON).',
);

/** The warning before closing: unsaved output files, or else notes that are not in a saved report. */
export function unsavedCloseText(kind: 'output' | 'notes', count: number, verb: BatchItemVerb, lang: AppLanguage): string {
  return counted(count, kind === 'output' ? UNSAVED[verb] : NOTES_UNSAVED, lang);
}

const WRITE_FILES: Record<BatchItemVerb, Pair> = {
  cleaned: pair('Write the cleaned file', 'Write the {count} cleaned files'),
  prepared: pair('Write the prepared file', 'Write the {count} prepared files'),
  processed: pair('Write the processed file', 'Write the {count} processed files'),
};

/** Tooltip of the enabled Save button. */
export function writeFilesTitle(count: number, verb: BatchItemVerb, lang: AppLanguage): string {
  return counted(count, WRITE_FILES[verb], lang);
}

/** Every catalog key of this module, without the `batch::` prefix. */
export function batchStudioTextKeys(): string[] {
  return [...KEYS];
}
