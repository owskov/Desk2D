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

/**
 * The FILLET instruction has two fixed places: the top of the drawing (default) and the
 * bottom. It moves to the bottom only while a picked line runs under the top place, and back
 * when the pair is done. If a picked line runs under both places it stays at the top and
 * turns see-through. The pointer never moves it, so a user aiming for a line never chases it.
 * `top` is the instruction's rectangle at the top place; the bottom place mirrors it.
 */
export function filletBannerSlot(
  doc: CadDocument,
  pickedIds: readonly string[] | undefined,
  top: PaneRect,
  paneHeight: number,
  toWorld: (p: Point2D) => Point2D,
): BannerSlot {
  if (!pickedIds?.length || !entitiesUnder(doc, pickedIds, top, toWorld)) return 'top';
  const bottom = { ...top, y: paneHeight - top.y - top.h };
  return entitiesUnder(doc, pickedIds, bottom, toWorld) ? 'see-through' : 'bottom';
}
