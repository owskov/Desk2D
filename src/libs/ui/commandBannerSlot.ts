import type { Point2D } from '@geom/index';
import type { CadDocument } from '@core/types';
import { selectEntitiesByPolygon } from '@core/precisionOps';

/** Pane-relative screen rectangle in CSS pixels. */
export interface PaneRect { x: number; y: number; w: number; h: number }

export type BannerSlot = 'top' | 'bottom' | 'see-through';

/** Clearance between a picked line and the instruction. */
const CLEARANCE = 4;

/** True when one of the given entities runs through the screen rectangle (crossing test). */
export function entitiesUnder(
  doc: CadDocument,
  ids: readonly string[],
  rect: PaneRect,
  toWorld: (p: Point2D) => Point2D,
): boolean {
  const wanted = new Set(ids);
  const entities = doc.entities.filter((e) => wanted.has(e.id));
  if (!entities.length) return false;
  const x0 = rect.x - CLEARANCE, y0 = rect.y - CLEARANCE;
  const x1 = rect.x + rect.w + CLEARANCE, y1 = rect.y + rect.h + CLEARANCE;
  const polygon = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }].map(toWorld);
  return selectEntitiesByPolygon({ ...doc, entities }, polygon, true).size > 0;
}

/** True when two screen rectangles overlap (with the same clearance as a picked line). */
function rectsOverlap(a: PaneRect, b: PaneRect): boolean {
  return a.x < b.x + b.w + CLEARANCE && b.x < a.x + a.w + CLEARANCE &&
    a.y < b.y + b.h + CLEARANCE && b.y < a.y + a.h + CLEARANCE;
}

/**
 * The FILLET / CHAMFER instruction has two fixed places: the top of the drawing (default) and the
 * bottom. It moves to the bottom while a picked line or a constraint badge lies under the top place
 * and the bottom place is clear, and back when they no longer are. A picked line counts more than a
 * badge: it goes to the bottom when only a badge lies there. If neither place is clear it stays at the
 * top and turns see-through. The pointer never moves it, so a user aiming for a line never chases it.
 * `top` is the instruction's rectangle at the top place; the bottom place mirrors it. `badges` are
 * the constraint badges drawn on the canvas, in the same pane coordinates (bank-f-049 #6).
 */
export function filletBannerSlot(
  doc: CadDocument,
  pickedIds: readonly string[] | undefined,
  top: PaneRect,
  paneHeight: number,
  toWorld: (p: Point2D) => Point2D,
  badges: readonly PaneRect[] = [],
): BannerSlot {
  const picked = (rect: PaneRect) => !!pickedIds?.length && entitiesUnder(doc, pickedIds, rect, toWorld);
  const badge = (rect: PaneRect) => badges.some((b) => rectsOverlap(b, rect));
  const pickedTop = picked(top);
  if (!pickedTop && !badge(top)) return 'top';
  const bottom = { ...top, y: paneHeight - top.y - top.h };
  const pickedBottom = picked(bottom);
  if (!pickedBottom && !badge(bottom)) return 'bottom';
  return pickedTop && !pickedBottom ? 'bottom' : 'see-through';
}
