/**
 * Lets Undo and Redo clear a tab's unsaved mark when they bring the drawing back to the content of its file,
 * without ever hiding a real change.
 *
 * While a tab is clean (nothing unsaved, no block editor open) its drawing is remembered as the saved copy.
 * Every edit keeps marking the tab as unsaved exactly as before; only Undo and Redo may clear the mark again, and
 * only when the drawing then has the same content as the saved copy. A saved copy is no longer trusted once any
 * file with the tab's file name has been written after it was taken (for example a save that did not settle the
 * tab, a lossy copy or an export over the original), because the file on disk may then hold something else.
 */
import type { CadDocument } from './types';

export interface SavedDrawingCopy {
  doc: CadDocument;
  /** The tab's file name when the copy was taken. */
  fileName?: string;
  /** Value of the file-write counter when the copy was taken. */
  writeSeq: number;
}

interface SavedCopyTab {
  doc: CadDocument;
  dirty: boolean;
  sourceFileName?: string;
  beditSession?: unknown;
  savedCopy?: SavedDrawingCopy | null;
}

let writeSeq = 0;
const lastWriteByName = new Map<string, number>();

const fileKey = (name: string): string => (name.split(/[\\/]/).pop() ?? name).trim().toLowerCase();

/** Records that files with these names (or paths) may have been written. Call after every write attempt. */
export function noteFileWrite(...names: ReadonlyArray<string | null | undefined>): void {
  writeSeq += 1;
  for (const name of names) if (name) lastWriteByName.set(fileKey(name), writeSeq);
}

/**
 * Settings saved with the drawing that change what it means, how it is drawn and printed, or its grid and snap
 * spacing. Switching drafting aids on and off (grid, snap, ortho, object snaps, dynamic input) and defaults for new
 * objects or tools are working preferences, not drawing content.
 */
const CONTENT_SETTINGS = [
  'units', 'precision', 'ltscale', 'pdmode', 'pdsize', 'wipeoutFrame', 'annotativeScale',
  'gridSpacing', 'gridMajorEvery', 'snapSpacing',
] as const;

/**
 * True when a change made without undo history (a setting, a named view) alters what is saved: the tab must then
 * be marked as unsaved, because Undo cannot bring it back. View state (camera, layout shown, current layer) does not count.
 */
export function changesSavedContentWithoutUndo(before: CadDocument, after: CadDocument): boolean {
  if (before.namedViews !== after.namedViews && !sameValue(before.namedViews, after.namedViews, 0)) return true;
  if (before.settings === after.settings) return false;
  return CONTENT_SETTINGS.some((key) => !sameValue(before.settings[key], after.settings[key], 0));
}

/** The file-write counter now: a later write to the same file name makes a copy taken now untrusted. */
export function fileWriteSeq(): number {
  return writeSeq;
}

function writtenSince(name: string | undefined, seq: number): boolean {
  return Boolean(name) && (lastWriteByName.get(fileKey(name!)) ?? 0) > seq;
}

/** The camera is a view setting: panning and zooming never mark a drawing as unsaved. */
const VIEW_ONLY_KEYS = new Set<string>(['camera']);
const MAX_DEPTH = 64;

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Same JSON content. Anything other than plain data (Map, Set, typed arrays, class instances) must be identical. */
function sameValue(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > MAX_DEPTH) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i], depth + 1)) return false;
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  return sameFields(a as Record<string, unknown>, b as Record<string, unknown>, depth, null);
}

function sameFields(a: Record<string, unknown>, b: Record<string, unknown>, depth: number, skip: Set<string> | null): boolean {
  // A field set to undefined is the same as a missing field: neither is written to a file.
  for (const key of Object.keys(a)) {
    if (skip?.has(key)) continue;
    if (!sameValue(a[key], b[key], depth + 1)) return false;
  }
  for (const key of Object.keys(b)) {
    if (skip?.has(key) || Object.prototype.hasOwnProperty.call(a, key)) continue;
    if (b[key] !== undefined) return false;
  }
  return true;
}

/** True when the two drawings have the same content, apart from the view (camera). */
export function sameDrawingContent(a: CadDocument, b: CadDocument): boolean {
  if (a === b) return true;
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  // Undo and Redo always set "no active trace" to null; a drawing without the field means the same.
  if ((ra.activeTraceId ?? null) !== (rb.activeTraceId ?? null)) return false;
  return sameFields(ra, rb, 0, new Set([...VIEW_ONLY_KEYS, 'activeTraceId']));
}

/** Cheap check used while a tab stays clean: every field except the view is the same object. */
function sameFieldObjects(a: CadDocument, b: CadDocument): boolean {
  if (a === b) return true;
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const key of keys) if (!VIEW_ONLY_KEYS.has(key) && ra[key] !== rb[key]) return false;
  return true;
}

function refreshSavedCopy<T extends SavedCopyTab>(tab: T): T {
  if (tab.dirty || tab.beditSession) return tab;
  const copy = tab.savedCopy;
  if (copy && copy.fileName === tab.sourceFileName && !writtenSince(tab.sourceFileName, copy.writeSeq) &&
      sameFieldObjects(copy.doc, tab.doc)) {
    // Same content: follow the current object, so an older one (and what is cached for it) can be released.
    return copy.doc === tab.doc ? tab : { ...tab, savedCopy: { ...copy, doc: tab.doc } };
  }
  return { ...tab, savedCopy: { doc: tab.doc, fileName: tab.sourceFileName, writeSeq } };
}

/** Takes a saved copy of every clean tab. Returns the same array when nothing changed. */
export function withSavedCopies<T extends SavedCopyTab>(tabs: T[]): T[] {
  let out: T[] | null = null;
  for (let i = 0; i < tabs.length; i++) {
    const next = refreshSavedCopy(tabs[i]);
    if (next !== tabs[i]) (out ??= tabs.slice())[i] = next;
  }
  return out ?? tabs;
}

/** True only when the tab's drawing has the same content as its file: then Undo or Redo may clear its unsaved mark. */
export function matchesSavedCopy(tab: SavedCopyTab): boolean {
  const copy = tab.savedCopy;
  if (!copy || tab.beditSession || copy.fileName !== tab.sourceFileName) return false;
  if (writtenSince(copy.fileName, copy.writeSeq)) return false;
  return sameDrawingContent(copy.doc, tab.doc);
}

/**
 * The user confirmed that the file `fileName` holds `doc` (a download they checked after editing on). That file
 * becomes the tab's saved copy, so Undo or Redo back to `doc` clears the mark. `seq` is the write counter right
 * after that file was written; any later write to the same name makes the copy untrusted again.
 */
export function withConfirmedCopy<T extends SavedCopyTab>(tab: T, doc: CadDocument, fileName: string, seq: number): T {
  if (tab.beditSession || tab.sourceFileName !== fileName) return tab;
  const next: T = { ...tab, savedCopy: { doc, fileName, writeSeq: seq } };
  return tab.dirty && matchesSavedCopy(next) ? { ...next, dirty: false } : next;
}
