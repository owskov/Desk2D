import type { CadDocument, PolylineEntity } from '@core/types';
import { isEntityLocked } from '@core/colors';
import { closePolylineGap, measureSelfCloseGap, suggestJoinGapTolerance } from '@core/entityOps';
import { mapSpaceEntities, spaceEntities } from '@core/spaceEntities';
import { mmPerUnit } from '@core/v4SymbolLibrary';
import { rebindAssociativeRefsAfterClosePolyline } from '@parametric/associative';

type ClosePlan =
  | { kind: 'locked' | 'segment' }
  | { kind: 'merge'; tolerance: number }
  | { kind: 'ask'; gap: number; tolerance: number | null };

// Only fill a missing straight continuation automatically. A tiny bevel or arc can be intentional.
const AUTO_CLOSE_MM = 0.5;

export function planPolylineClose(doc: CadDocument, poly: PolylineEntity): ClosePlan {
  if (isEntityLocked(poly, doc) || doc.constraints?.some(c => c.kind === 'fix' && c.entityIds.includes(poly.id))) {
    return { kind: 'locked' };
  }
  const v = poly.vertices;
  if (v.length < 3) return { kind: 'segment' };
  const first = v[0], end = v[v.length - 1], prev = v[v.length - 2];
  const dx = first.x - end.x, dy = first.y - end.y;
  const gap = Math.hypot(dx, dy);
  if (!gap) return { kind: 'merge', tolerance: 0 };
  if (!measureSelfCloseGap([poly], 0)) return { kind: 'segment' };

  const unit = doc.settings.units;
  const tolerance = suggestJoinGapTolerance(gap, unit);
  const ax = end.x - prev.x, ay = end.y - prev.y;
  const tail = Math.hypot(ax, ay);
  // Dropping the last point would reshape a terminal arc, collapse a short edge or reverse it.
  if (prev.bulge || end.bulge || tail <= gap || ax * (first.x - prev.x) + ay * (first.y - prev.y) <= 0) {
    return { kind: 'ask', gap, tolerance: null };
  }
  if (tolerance != null && gap * mmPerUnit(unit) <= AUTO_CLOSE_MM + 1e-9 &&
      ax * dx + ay * dy > 0 && Math.abs(ax * dy - ay * dx) <= 1e-9 * tail * gap) {
    return { kind: 'merge', tolerance };
  }
  return { kind: 'ask', gap, tolerance };
}

export function closeFromProperties(
  doc: CadDocument, poly: PolylineEntity, choice?: 'merge' | 'segment',
): CadDocument {
  if (poly.closed || !spaceEntities(doc).includes(poly)) return doc;
  const plan = planPolylineClose(doc, poly);
  if (plan.kind === 'locked' || (plan.kind === 'ask' && !choice)) return doc;
  let closed: PolylineEntity | null;
  if (plan.kind === 'merge' || (plan.kind === 'ask' && choice === 'merge')) {
    if (plan.tolerance == null) return doc;
    closed = closePolylineGap(poly, plan.tolerance);
  } else {
    closed = { ...poly, closed: true };
  }
  if (!closed) return doc;
  const next = mapSpaceEntities(doc, e => e === poly ? closed : e);
  return rebindAssociativeRefsAfterClosePolyline(next, poly, closed);
}
