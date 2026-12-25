/**
 * gendan-besked-01: the start card lists every unsaved drawing kept in the recovery copies, one line per drawing
 * (name, time, objects), newest first. A copy holds one drawing or a bundle of all unsaved tabs of one window.
 * Restore and Discard work per drawing: the rest of a bundle stays recoverable.
 */
import { isUntitledDrawingName, nextUntitledDrawingName } from './untitledDrawing';
import type { AppLanguage } from './i18n';
import { sanitizeDrawingInfos, type AutosaveDrawingInfo } from './instanceAutosave';

export const MULTI_TAB_AUTOSAVE_FORMAT = 'Free2dCadAutosaveMultiTab';

/** A recovery copy as listed from localStorage or IndexedDB. */
export interface RecoverySlotLike {
  id: string;
  name: string;
  updatedAt: number;
  raw: string | Blob;
  isIdb?: boolean;
  isLegacy?: boolean;
  drawings?: AutosaveDrawingInfo[];
}

/** One line on the start card. */
export interface RecoveryRow<S extends RecoverySlotLike = RecoverySlotLike> {
  /** Stable for this content of the slot: slot id, time and member index. */
  key: string;
  slot: S;
  /** Position of the drawing inside the copy (0 for a single drawing). */
  index: number;
  name: string;
  /** Null when the copy does not say (an old large copy); never guessed. */
  objects: number | null;
  updatedAt: number;
  /** The copy cannot be read; it is kept until the user discards it. */
  damaged: boolean;
}

/** Name, file name and objects of a drawing, as stored with a recovery copy. */
export function drawingInfo(doc: { name: string; entities: readonly unknown[] }, fileName?: string): AutosaveDrawingInfo {
  return { name: doc.name, objects: doc.entities.length, ...(fileName ? { fileName } : {}) };
}

function memberInfo(member: unknown): AutosaveDrawingInfo | null {
  let parsed: unknown = member;
  if (typeof member === 'string') {
    try {
      parsed = JSON.parse(member);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as Record<string, unknown>;
  const doc = (p.document ?? p) as Record<string, unknown>;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.entities)) return null;
  const name = typeof doc.name === 'string' && doc.name ? doc.name : 'Drawing';
  const fileName = typeof p.sourceFileName === 'string' && p.sourceFileName ? p.sourceFileName : undefined;
  return { name, objects: doc.entities.length, ...(fileName ? { fileName } : {}) };
}

/**
 * The drawings inside a recovery copy's text, for copies stored without that list. Null when the text is not a
 * readable copy at all; a damaged member of a bundle is listed as null.
 */
export function drawingsOfRaw(raw: string): Array<AutosaveDrawingInfo | null> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed && typeof parsed === 'object' && (parsed as { format?: unknown }).format === MULTI_TAB_AUTOSAVE_FORMAT) {
    const docs = (parsed as { docs?: unknown }).docs;
    if (!Array.isArray(docs) || docs.length === 0) return null;
    const out = docs.map(memberInfo);
    return out.some(Boolean) ? out : null;
  }
  const one = memberInfo(parsed);
  return one ? [one] : null;
}

/** Copies whose text was already read for the list, so the 10 s refresh never parses a copy twice. */
export type RecoveryRowCache = Map<string, Array<AutosaveDrawingInfo | null> | null>;

/** Start-card lines: newest copy first, the drawings of one copy in tab order. */
function sizeOf(slot: RecoverySlotLike): number {
  return typeof slot.raw === 'string' ? slot.raw.length : slot.raw.size;
}

/**
 * What a kept copy holds right now. A copy that lost one drawing keeps its id and time, so the list compares this
 * to see that it changed.
 */
export function recoverySlotVersion(slot: RecoverySlotLike): string {
  const size = sizeOf(slot);
  const drawings = slot.drawings ? slot.drawings.map((d) => `${d.fileName ?? d.name}:${d.objects}`).join('/') : '';
  return `${slot.id}|${slot.updatedAt}|${size}|${slot.name}|${drawings}`;
}

export function recoveryRows<S extends RecoverySlotLike>(slots: readonly S[], cache: RecoveryRowCache = new Map()): RecoveryRow<S>[] {
  const out: RecoveryRow<S>[] = [];
  const sorted = [...slots].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const slot of sorted) {
    let infos: Array<AutosaveDrawingInfo | null> | null;
    const stored = sanitizeDrawingInfos(slot.drawings);
    if (stored) infos = stored;
    else if (typeof slot.raw === 'string') {
      const cacheKey = `${slot.id}|${slot.updatedAt}|${slot.raw.length}`;
      if (!cache.has(cacheKey)) cache.set(cacheKey, drawingsOfRaw(slot.raw));
      infos = cache.get(cacheKey) ?? null;
    } else {
      // A large copy without a list: show it as one line, its content is read only when restored.
      out.push({ key: `${slot.id}|${slot.updatedAt}|${sizeOf(slot)}|0`, slot, index: 0, name: slot.name, objects: null, updatedAt: slot.updatedAt, damaged: false });
      continue;
    }
    if (!infos) {
      out.push({ key: `${slot.id}|${slot.updatedAt}|${sizeOf(slot)}|0`, slot, index: 0, name: slot.name, objects: null, updatedAt: slot.updatedAt, damaged: true });
      continue;
    }
    infos.forEach((info, index) => {
      out.push({
        key: `${slot.id}|${slot.updatedAt}|${sizeOf(slot)}|${index}`,
        slot,
        index,
        name: info ? info.fileName || info.name : slot.name,
        objects: info ? info.objects : null,
        updatedAt: slot.updatedAt,
        damaged: !info,
      });
    });
  }
  return out;
}

/**
 * The copy's text without the drawings at `remove` (indices), or null when nothing would be left. A bundle left
 * with one drawing becomes a plain single-drawing copy. Throws when the text cannot be read.
 */
export function bundleWithout(raw: string, remove: ReadonlySet<number>): string | null {
  const parsed = JSON.parse(raw) as { format?: unknown; docs?: unknown };
  if (!parsed || typeof parsed !== 'object' || parsed.format !== MULTI_TAB_AUTOSAVE_FORMAT || !Array.isArray(parsed.docs)) {
    return remove.has(0) ? null : raw;
  }
  const docs = parsed.docs.filter((_, i) => !remove.has(i));
  if (docs.length === 0) return null;
  if (docs.length === 1 && typeof docs[0] === 'string') return docs[0];
  return JSON.stringify({ ...parsed, docs });
}

/** The stored drawing list without the drawings at `remove`. */
export function drawingsWithout(drawings: readonly (AutosaveDrawingInfo | null)[], remove: ReadonlySet<number>): AutosaveDrawingInfo[] {
  return drawings.filter((d, i): d is AutosaveDrawingInfo => !remove.has(i) && d !== null);
}

/** The copy's label after removing drawings: the first remaining name plus how many more. */
export function labelFor(drawings: readonly AutosaveDrawingInfo[]): { name: string; drawings: AutosaveDrawingInfo[] } {
  const name = drawings.length === 0 ? 'Autosave_Restored'
    : drawings.length === 1 ? drawings[0].name : `${drawings[0].name} (+${drawings.length - 1})`;
  return { name, drawings: [...drawings] };
}

/**
 * New names for restored drawings that Desk2D named itself (Drawing1, Tegning2 …) and that would share a tab name
 * with an open tab or another restored drawing. Files the user named keep their name. Returns null to keep it.
 */
export function restoredDrawingNames(
  openTabNames: readonly string[],
  restored: ReadonlyArray<{ docName: string; fileName?: string }>,
  lang: AppLanguage,
): Array<string | null> {
  const stem = (n: string) => n.replace(/\.(dxf|dwg|f2d|json|dwt|f2dt)$/i, '');
  const used = openTabNames.map((n) => stem(n).toLowerCase());
  const out: Array<string | null> = [];
  for (const r of restored) {
    const shown = stem(r.fileName || r.docName);
    const clash = used.includes(shown.toLowerCase());
    if (clash && isUntitledDrawingName(shown)) {
      const next = nextUntitledDrawingName(used, lang);
      used.push(next.toLowerCase());
      out.push(next);
    } else {
      used.push(shown.toLowerCase());
      out.push(null);
    }
  }
  return out;
}
