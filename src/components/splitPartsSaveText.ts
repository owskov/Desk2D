/**
 * Split Parts save, export and load texts in the UI language. Pure, so they can be tested without the studio.
 *
 * Every text is a `split::` catalog key with its own wording for 1 and for more than one, so no language shows
 * "file(s)". History lines are written in English (stored with the drawing session) and translated for display
 * by `splitPartsHistoryLine`. Folder, file and ZIP names are copied unchanged.
 */
import { trFmt, trUi, type AppLanguage } from '../libs/core/i18n';
import type { SplitCustomerProfile } from '../libs/export/partSplitter';

export const SPLIT_CTX = 'split';

export const SPLIT_KEYS = new Set<string>();
const key = (k: string): string => {
  SPLIT_KEYS.add(k);
  return k;
};
const pair = (one: string, many: string) => [key(one), key(many)] as const;
type Pair = readonly [string, string];

function splitText(k: string, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return trFmt(k, vars, lang, SPLIT_CTX);
}
function counted(n: number, [one, many]: Pair, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return splitText(n === 1 ? one : many, lang, { ...vars, count: n });
}
const plainCount = (n: number, one: string, many: string) => (n === 1 ? one : many);
const joinSentences = (a: string, b: string, lang: AppLanguage) => (lang === 'zh' ? `${a}${b}` : `${a} ${b}`);

const SELECTED_FOLDER = key('selected folder');

// ---- Folder save ----

const SAVED_DIRECT = pair('Saved 1 file directly to folder "{folder}".', 'Saved {count} files directly to folder "{folder}".');
const RENAMED = pair('1 file was renamed to keep the existing files.', '{count} files were renamed to keep the existing files.');
const SAVED_FAILED = pair('Saved {written} of 1 file ({failed} failed).', 'Saved {written} of {count} files ({failed} failed).');
const ALREADY_EXIST = pair(
  '1 file already exists in "{folder}" ({names}). Auto-rename the new file or overwrite the existing one?',
  '{count} files already exist in "{folder}" ({names}). Auto-rename new files or overwrite existing?',
);

/** Status notice after a folder save. */
export function splitFolderSavedNotice(
  s: { written: number; total: number; failed: number; renamed: number; folder: string },
  lang: AppLanguage,
): string {
  if (s.failed > 0) return counted(s.total, SAVED_FAILED, lang, { written: s.written, failed: s.failed });
  const saved = counted(s.written, SAVED_DIRECT, lang, { folder: s.folder || splitText(SELECTED_FOLDER, lang) });
  return s.renamed > 0 ? joinSentences(saved, counted(s.renamed, RENAMED, lang), lang) : saved;
}

/** The overwrite question before a folder save. `names` holds the first few existing names. */
export function splitAlreadyExistText(count: number, folder: string, names: string, lang: AppLanguage): string {
  return counted(count, ALREADY_EXIST, lang, { folder: folder || splitText(SELECTED_FOLDER, lang), names });
}

/** English history line after a folder save (translated for display by splitPartsHistoryLine). */
export function splitFolderSavedLog(written: number, total: number, folder: string, renamed: number): string {
  const head = `SPLITPARTS: Saved ${written}/${total} ${plainCount(total, 'file', 'files')} to folder "${folder || 'selected folder'}"`;
  const tail = renamed > 0 ? ` (${renamed} auto-renamed to preserve existing files)` : '';
  return `${head}${tail}.`;
}

// ---- Load and export ----

const LOADED = pair('Loaded 1 file.', 'Loaded {count} files.');
const LOADED_FAILED = pair('Loaded 1 file ({failed} failed).', 'Loaded {count} files ({failed} failed).');
const EXPORTED = pair('Exported 1 part to "{zip}".', 'Exported {count} parts to "{zip}".');

export function splitLoadedNotice(loaded: number, failed: number, lang: AppLanguage): string {
  return failed > 0 ? counted(loaded, LOADED_FAILED, lang, { failed }) : counted(loaded, LOADED, lang);
}
export function splitExportedNotice(parts: number, zip: string, lang: AppLanguage): string {
  return counted(parts, EXPORTED, lang, { zip });
}

/** Keep the ZIP feedback and the footer consistent, including default field and layer names. */
export function splitTextActionSummary(
  profile: Pick<SplitCustomerProfile, 'textAction' | 'freeFieldName' | 'targetTextLayer'>,
  lang: AppLanguage,
): string {
  switch (profile.textAction) {
    case 'move-to-property': return trUi('Text → ', lang) + (profile.freeFieldName.trim() || 'PartInfo');
    case 'move-to-layer': return trUi('Layer: ', lang) + (profile.targetTextLayer.trim() || 'ETCH');
    case 'delete-only': return trUi('Delete text', lang);
    case 'keep': return trUi('Keep text', lang);
  }
}

/** English history line after a ZIP export. */
export function splitExportedLog(parts: number, format: string, zip: string, bytes: number): string {
  return `SPLITPARTS: Exported ${parts} part ${plainCount(parts, 'file', 'files')} (.${format}) to "${zip}" (${bytes} bytes).`;
}

// ---- History ----

const H_SAVED = pair('SPLITPARTS: Saved {written}/1 file to folder "{folder}".', 'SPLITPARTS: Saved {written}/{count} files to folder "{folder}".');
const H_SAVED_RENAMED = pair(
  'SPLITPARTS: Saved {written}/1 file to folder "{folder}" ({renamed} auto-renamed to preserve existing files).',
  'SPLITPARTS: Saved {written}/{count} files to folder "{folder}" ({renamed} auto-renamed to preserve existing files).',
);
const H_SAVE_ERROR = key('Folder save error: {error}');
const H_EXPORTED = pair(
  'SPLITPARTS: Exported 1 part file (.{format}) to "{zip}" ({bytes} bytes).',
  'SPLITPARTS: Exported {count} part files (.{format}) to "{zip}" ({bytes} bytes).',
);

/** A Split Parts save/export history line in `lang`, or null for any other line. */
export function splitPartsHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  let m = /^SPLITPARTS: Saved (\d+)\/(\d+) files? to folder "(.*)"(?: \((\d+) auto-renamed to preserve existing files\))?\.$/s.exec(line);
  if (m) {
    const folder = m[3] === 'selected folder' ? splitText(SELECTED_FOLDER, lang) : m[3];
    return counted(Number(m[2]), m[4] ? H_SAVED_RENAMED : H_SAVED, lang, { written: m[1], folder, renamed: m[4] ?? '' });
  }
  m = /^SPLITPARTS: Exported (\d+) part files? \(\.(\w+)\) to "(.*)" \((\d+) bytes\)\.$/s.exec(line);
  if (m) return counted(Number(m[1]), H_EXPORTED, lang, { format: m[2], zip: m[3], bytes: m[4] });
  m = /^Folder save error: (.+)$/s.exec(line);
  if (m) return splitText(H_SAVE_ERROR, lang, { error: m[1] });
  return null;
}
