/**
 * Which of two drawings is the older and which the newer revision (sammenlign-retning-01).
 *
 * DWG Compare only suggests an order from what the drawings and files actually say, strongest first:
 *  1. the revision in the drawings: title text such as "REV B", a REV/REVISION attribute or drawing property;
 *  2. the revision in the file names ("…_revA", "rev 3", "v12") or words such as old/new/final;
 *  3. the date saved in the file (DXF/DWG $TDUPDATE, the save time of a .f2d);
 *  4. the file's own modification date;
 *  5. which drawing was opened last.
 * The first that tells the two apart decides. When the drawings' revisions and the names' revisions disagree, or
 * nothing tells them apart, the answer is `null`: the dialog asks instead of guessing.
 */
import type { CadDocument } from './types';
import { insertAttributeSlots } from './entityOps';

export interface CompareSideFacts {
  /** Drawing / tab name. */
  name: string;
  /** File name with extension, when the drawing came from a file. */
  fileName?: string;
  doc: CadDocument;
  /** Date saved inside the file (ms). */
  savedAtMs?: number;
  /** The file's modification date on disk (ms). */
  fileModifiedMs?: number;
  /** When the drawing was opened from its file in this session (ms). */
  openedAtMs?: number;
}

/** What a tab knows about the file its drawing came from (no file: all empty). */
export type CompareFileFacts = Pick<CompareSideFacts, 'fileName' | 'savedAtMs' | 'fileModifiedMs' | 'openedAtMs'>;

export type CompareOrderBasis = 'revision' | 'file-name' | 'saved' | 'file-date' | 'opened';

export interface CompareOrderSuggestion {
  /** True: the current drawing is the newer one. Null: unknown, ask the user. */
  currentIsNewer: boolean | null;
  /** What decided it. */
  basis?: CompareOrderBasis;
  /** The values that decided it (revision codes), for the explanation in the dialog. */
  current?: string;
  other?: string;
  /** The drawings' revisions and the file names' revisions point in opposite directions. */
  conflict?: boolean;
}

/** Dates closer than this say nothing about the order (one copy, one multi-file open, clock rounding). */
const DATE_GAP_MS = 2000;

const REV_AFTER_WORD = String.raw`(?:\s*(?:nr|no)\.?)?(?:\s*[:#._-]\s*|\s+)([a-z]{1,2}|\d{1,3})(?![a-z0-9])`;
/** "REV B", "Rev. 3", "Revision: C", "rev_c", "rev-2" (separator required, any case). */
const REV_SEPARATED = new RegExp(String.raw`(?:^|[^a-z0-9])rev(?:ision|\.)?${REV_AFTER_WORD}`, 'gi');
/** "revA", "REVB", "rev2": glued on, so only an uppercase letter or digits (never "revne", "reverse"). */
const REV_GLUED = /(?:^|[^a-zA-Z0-9])[Rr][Ee][Vv]([A-Z]|\d{1,3})(?![a-zA-Z0-9])/g;
/** "v2", "_v12": a version number in a file name. */
const VERSION = /(?:^|[^a-z0-9])v(\d{1,3})(?![a-z0-9])/gi;
/** Short words after "Rev" that are not revision codes. */
const NOT_A_CODE = new Set(['NO', 'NR', 'OF', 'ON', 'IN', 'TO', 'AT', 'BY', 'IS', 'DE', 'ER', 'AF']);

function codesIn(text: string, withVersion: boolean): string[] {
  const out: string[] = [];
  for (const re of withVersion ? [REV_SEPARATED, REV_GLUED, VERSION] : [REV_SEPARATED, REV_GLUED]) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const code = m[1].toUpperCase();
      if (!NOT_A_CODE.has(code)) out.push(code);
    }
  }
  return out;
}

/** Order of two revision codes: A < B < … < Z < AA, 1 < 2 < 10. Null when they cannot be compared (letter vs number). */
export function compareRevisionCodes(a: string, b: string): number | null {
  const numA = /^\d+$/.test(a), numB = /^\d+$/.test(b);
  if (numA !== numB) return null;
  if (numA) return Math.sign(Number(a) - Number(b));
  return a.length !== b.length ? Math.sign(a.length - b.length) : Math.sign(a.localeCompare(b));
}

/** The latest of several codes (a revision table lists all earlier revisions too). Null when none or mixed. */
function latest(codes: readonly string[]): string | null {
  let best: string | null = null;
  for (const code of codes) {
    if (best === null) { best = code; continue; }
    const order = compareRevisionCodes(code, best);
    if (order === null) return null;
    if (order > 0) best = code;
  }
  return best;
}

const REV_TAG = /^(rev|revision|rev\.?no|revno|rev_no)$/i;

/** The revision the drawing itself states (texts, REV attributes of blocks, drawing properties), or null. */
export function drawingRevision(doc: CadDocument): string | null {
  const codes: string[] = [];
  for (const [key, value] of Object.entries(doc.customProperties ?? {})) {
    if (REV_TAG.test(key.trim()) && /^([a-z]{1,2}|\d{1,3})$/i.test(value.trim())) codes.push(value.trim().toUpperCase());
  }
  // The revision field of a sheet's title block.
  for (const layout of doc.layouts ?? []) {
    const value = String(layout.revision ?? '').trim();
    if (/^([a-z]{1,2}|\d{1,3})$/i.test(value)) codes.push(value.toUpperCase());
    else if (/rev/i.test(value)) codes.push(...codesIn(value, false));
  }
  for (const e of doc.entities) {
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'arctext') {
      const text = (e as { text?: unknown }).text;
      if (typeof text === 'string' && /rev/i.test(text)) codes.push(...codesIn(text, false));
    } else if (e.type === 'insert') {
      const block = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
      for (const slot of insertAttributeSlots(e, block)) {
        const value = String(slot.value ?? '').trim();
        if (REV_TAG.test(slot.key) && /^([a-z]{1,2}|\d{1,3})$/i.test(value)) codes.push(value.toUpperCase());
        else if (/rev/i.test(value)) codes.push(...codesIn(value, false));
      }
    }
  }
  return latest(codes);
}

/** The revision a file or tab name states ("bracket_revA", "Plan Rev. 3", "Plan_v12"), or null. */
export function nameRevision(name: string): string | null {
  const base = name.replace(/\.(dwg|dxf|f2d|dwt|f2dt)$/i, '');
  return latest(codesIn(base, true));
}

/** -1 older word (old, draft, previous …), +1 newer word (new, final, latest …), 0 none. */
function nameWordRank(name: string): number {
  const word = (words: string) => new RegExp(`(^|[^a-zæøå])(${words})([^a-zæøå]|$)`, 'i').test(name);
  if (word('old|older|gammel|previous|forrige|draft|udkast|superseded')) return -1;
  if (word('new|newer|ny|final|latest|updated|revised')) return 1;
  return 0;
}

function byDate(current?: number, other?: number): boolean | null {
  if (current === undefined || other === undefined || !Number.isFinite(current) || !Number.isFinite(other)) return null;
  if (Math.abs(current - other) <= DATE_GAP_MS) return null;
  return current > other;
}

export function suggestCompareOrder(current: CompareSideFacts, other: CompareSideFacts): CompareOrderSuggestion {
  const revC = drawingRevision(current.doc), revO = drawingRevision(other.doc);
  const inDrawings = revC && revO ? compareRevisionCodes(revC, revO) : null;
  const nameC = nameRevision(current.fileName ?? current.name) ?? nameRevision(current.name);
  const nameO = nameRevision(other.fileName ?? other.name) ?? nameRevision(other.name);
  let inNames = nameC && nameO ? compareRevisionCodes(nameC, nameO) : null;
  let namesUseWords = false;
  if (!inNames) {
    const words = nameWordRank(current.fileName ?? current.name) - nameWordRank(other.fileName ?? other.name);
    if (words !== 0) { inNames = Math.sign(words); namesUseWords = true; }
  }
  if (inDrawings && inNames && inDrawings !== inNames) {
    return { currentIsNewer: null, conflict: true, current: revC!, other: revO! };
  }
  if (inDrawings) return { currentIsNewer: inDrawings > 0, basis: 'revision', current: revC!, other: revO! };
  if (inNames) {
    return namesUseWords
      ? { currentIsNewer: inNames > 0, basis: 'file-name' }
      : { currentIsNewer: inNames > 0, basis: 'file-name', current: nameC!, other: nameO! };
  }
  const saved = byDate(current.savedAtMs, other.savedAtMs);
  if (saved !== null) return { currentIsNewer: saved, basis: 'saved' };
  const fileDate = byDate(current.fileModifiedMs, other.fileModifiedMs);
  if (fileDate !== null) return { currentIsNewer: fileDate, basis: 'file-date' };
  const opened = byDate(current.openedAtMs, other.openedAtMs);
  if (opened !== null) return { currentIsNewer: opened, basis: 'opened' };
  return { currentIsNewer: null };
}

/** DXF/DWG Julian date ($TDUPDATE) → ms since 1970, rounded to the second. Null when not a plausible date. */
export function julianDateToMs(julian: number): number | null {
  if (!Number.isFinite(julian) || julian < 2415021 || julian > 2488070) return null; // 1900 … 2100
  return Math.round(((julian - 2440587.5) * 86400000) / 1000) * 1000;
}
