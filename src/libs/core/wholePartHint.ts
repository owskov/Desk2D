/**
 * nybegynder-emne-01: a first-time user types RECTANG 600,200 at 200 % zoom and sees one corner of the part. The
 * result bar under the drawing then offers »Show whole object«. The view never jumps on its own while the user works,
 * and the offer comes only when it helps (the new part is larger than the view, or most of it lies outside) and only
 * the first few times, so a practised user does not get it again and again.
 */

export interface PartBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** How many times the offer is shown in all; after that Zoom Extents (ZE) on the View tab is the way. */
export const WHOLE_PART_HINT_MAX = 3;
const STORAGE_KEY = 'desk2d.wholePartHint.v1';

const finiteBox = (b: PartBox) => [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.maxX >= b.minX && b.maxY >= b.minY;

/** True when the user cannot see the new part: it is wider or taller than the view, or less than half of it is in view. */
export function partNeedsWholeView(part: PartBox, view: PartBox): boolean {
  if (!finiteBox(part) || !finiteBox(view)) return false;
  const w = part.maxX - part.minX;
  const h = part.maxY - part.minY;
  if (w > view.maxX - view.minX || h > view.maxY - view.minY) return true;
  const ix = Math.max(0, Math.min(part.maxX, view.maxX) - Math.max(part.minX, view.minX));
  const iy = Math.max(0, Math.min(part.maxY, view.maxY) - Math.max(part.minY, view.minY));
  // A point or a straight line has no area: judge it by its length in view instead.
  const visible = w > 0 && h > 0 ? (ix * iy) / (w * h) : w > 0 ? ix / w : h > 0 ? iy / h : ix >= 0 && iy >= 0 ? 1 : 0;
  return visible < 0.5;
}

/** The extents of the objects in `after` that were not in `before`, or null when the command added none. */
export function newPartBounds<E extends { id: string }>(
  before: readonly E[],
  after: readonly E[],
  bbox: (e: E) => PartBox,
): PartBox | null {
  if (after.length <= before.length) return null;
  const old = new Set(before.map((e) => e.id));
  let box: PartBox | null = null;
  for (const e of after) {
    if (old.has(e.id)) continue;
    const b = bbox(e);
    if (!finiteBox(b)) continue;
    box = box
      ? { minX: Math.min(box.minX, b.minX), minY: Math.min(box.minY, b.minY), maxX: Math.max(box.maxX, b.maxX), maxY: Math.max(box.maxY, b.maxY) }
      : { ...b };
  }
  return box;
}

/**
 * Fit the visible drawing unless the new detail would shrink below eight screen pixels.
 * Use the same 20% margin per side and 92% canvas fit as the zoom window, in any drawing unit.
 */
export function wholePartTarget(part: PartBox, drawing: PartBox, width: number, height: number) {
  const span = Math.max(part.maxX - part.minX, part.maxY - part.minY);
  if (finiteBox(drawing)) {
    const bounds = {
      minX: Math.min(part.minX, drawing.minX), minY: Math.min(part.minY, drawing.minY),
      maxX: Math.max(part.maxX, drawing.maxX), maxY: Math.max(part.maxY, drawing.maxY),
    };
    const scale = Math.min(width / (bounds.maxX - bounds.minX), height / (bounds.maxY - bounds.minY));
    if (span * scale * 0.92 / 1.4 >= 8) return { bounds, newOnly: false };
  }
  return { bounds: part, newOnly: true };
}

interface HintStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const sessionCount = new Map<string, number>();

/**
 * Counts one showing and says whether the offer may be shown. The count is kept in the browser's storage so it holds
 * across starts; when storage is blocked (private window) it is kept for this session only.
 */
export function takeWholePartHint(
  storage: HintStorage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage,
  session: Map<string, number> = sessionCount,
): boolean {
  let count = session.get(STORAGE_KEY) ?? 0;
  try {
    const stored = Number(storage?.getItem(STORAGE_KEY) ?? 0);
    if (Number.isFinite(stored)) count = Math.max(count, stored);
  } catch {
    /* blocked storage: the session count applies */
  }
  if (count >= WHOLE_PART_HINT_MAX) return false;
  session.set(STORAGE_KEY, count + 1);
  try {
    storage?.setItem(STORAGE_KEY, String(count + 1));
  } catch {
    /* blocked storage: the session count applies */
  }
  return true;
}
