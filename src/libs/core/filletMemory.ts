import { arcEndpoints, dist, intersectInfiniteLines, type Point2D } from '@geom/index';
import type { ArcEntity, CadDocument, CadEntity, FilletMemoryMeta, LineEntity } from './types';
import { splitLocked, type LockedSplit } from './lockedLayers';

export const FILLETRAD_STALE_MEMORY_MSG =
  'FILLETRAD: The remembered lines no longer meet this arc at that corner — nothing changed. Delete the arc and use FILLET to round the corner again.';

export const RESTORECORNER_STALE_MEMORY_MSG =
  'RESTORECORNER: The remembered lines no longer meet this corner — nothing changed. Delete the arc or chamfer and use FILLET with radius 0.';

/** Drop filletMemory from a single copied/offset arc or line so it can never reference another corner's lines. */
export function stripFilletMemory<T extends CadEntity>(entity: T): T {
  if ((entity.type === 'arc' || entity.type === 'line') && entity.filletMemory) {
    const { filletMemory: _drop, ...rest } = entity;
    return rest as T;
  }
  return entity;
}

/**
 * Remap `filletMemory.line1Id` and `line2Id` within a cloned entity set.
 * Keeps memory only when both referenced lines are present (and unambiguous) in `idMap`; otherwise drops it.
 */
export function remapFilletMemoryIds<T extends CadEntity>(
  entity: T,
  idMap: ReadonlyMap<string, string>,
  ambiguousIds?: ReadonlySet<string>,
): T {
  if ((entity.type !== 'arc' && entity.type !== 'line') || !entity.filletMemory) return entity;
  const { line1Id, line2Id } = entity.filletMemory;
  const mapped1 = ambiguousIds?.has(line1Id) ? undefined : idMap.get(line1Id);
  const mapped2 = ambiguousIds?.has(line2Id) ? undefined : idMap.get(line2Id);
  if (mapped1 && mapped2 && mapped1 !== mapped2) {
    return {
      ...entity,
      filletMemory: {
        ...entity.filletMemory,
        line1Id: mapped1,
        line2Id: mapped2,
      },
    };
  }
  return stripFilletMemory(entity);
}

/**
 * Verify that `arc` sits geometrically tangent to the infinite lines `l1` and `l2` at their intersection `corner`,
 * with its endpoints on the rays from `l1`/`l2` into `corner`. Used by `findCornerFilletArcs` so stale memory
 * pointing to another corner can never match unrelated lines while leftover older arcs at the same corner still match.
 */
export function isArcTangentToCornerLines(
  arc: ArcEntity,
  l1: LineEntity,
  l2: LineEntity,
  corner: Point2D,
): boolean {
  if (!(arc.radius > 1e-9)) return false;
  const len1 = dist(l1.p1, l1.p2);
  const len2 = dist(l2.p1, l2.p2);
  if (!(len1 > 1e-9) || !(len2 > 1e-9)) return false;
  const d1 = { x: (l1.p2.x - l1.p1.x) / len1, y: (l1.p2.y - l1.p1.y) / len1 };
  const d2 = { x: (l2.p2.x - l2.p1.x) / len2, y: (l2.p2.y - l2.p1.y) / len2 };
  const onLine = (p: Point2D, l: LineEntity, d: Point2D, tol: number) =>
    Math.abs((p.x - l.p1.x) * d.y - (p.y - l.p1.y) * d.x) <= tol;
  const tangentAt = (p: Point2D, d: Point2D) =>
    Math.abs(((p.x - arc.center.x) * d.x + (p.y - arc.center.y) * d.y) / arc.radius) <= 1e-3;
  const { start, end } = arcEndpoints(arc);
  const scale = Math.max(1, arc.radius, dist(start, corner), dist(end, corner), Math.hypot(corner.x, corner.y));
  const tol = Math.max(1e-3, arc.radius * 1e-4, scale * 1e-5);
  const forward = onLine(start, l1, d1, tol) && onLine(end, l2, d2, tol) && tangentAt(start, d1) && tangentAt(end, d2);
  const backward = onLine(start, l2, d2, tol) && onLine(end, l1, d1, tol) && tangentAt(start, d2) && tangentAt(end, d1);
  if (!forward && !backward) return false;
  // Center must lie within reasonable corner geometry (same tangent distance on both sides of the corner).
  const pOn1 = forward ? start : end;
  const pOn2 = forward ? end : start;
  return Math.abs(dist(pOn1, corner) - dist(pOn2, corner)) <= Math.max(tol * 2, dist(pOn1, corner) * 1e-3);
}

/**
 * Validate that a fillet arc or chamfer line's `filletMemory` actually matches `line1` and `line2`
 * geometrically at `mem.corner` (lines intersect at `mem.corner`, the remembered endpoints meet the
 * arc/chamfer endpoints, and for a fillet arc the arc is tangent to both lines).
 */
export function validateFilletMemory(
  target: ArcEntity | LineEntity,
  line1: LineEntity,
  line2: LineEntity,
): boolean {
  const mem = target.filletMemory;
  if (!mem) return false;
  if (mem.kind === 'fillet' && target.type !== 'arc') return false;
  if (mem.kind === 'chamfer' && target.type !== 'line') return false;
  if (line1.id === line2.id || line1.id === target.id || line2.id === target.id) return false;

  const len1 = dist(line1.p1, line1.p2);
  const len2 = dist(line2.p1, line2.p2);
  if (!(len1 > 1e-9) || !(len2 > 1e-9)) return false;

  const hit = intersectInfiniteLines(line1.p1, line1.p2, line2.p1, line2.p2);
  if (!hit) return false;

  const end1 = mem.line1End === 0 ? line1.p1 : line1.p2;
  const far1 = mem.line1End === 0 ? line1.p2 : line1.p1;
  const end2 = mem.line2End === 0 ? line2.p1 : line2.p2;
  const far2 = mem.line2End === 0 ? line2.p2 : line2.p1;

  const cornerScale = Math.max(1, dist(end1, mem.corner), dist(end2, mem.corner), Math.hypot(mem.corner.x, mem.corner.y));
  const cornerTol = Math.max(1e-3, cornerScale * 1e-5);
  if (dist(hit.point, mem.corner) > cornerTol) return false;

  const u1x = (end1.x - far1.x) / len1;
  const u1y = (end1.y - far1.y) / len1;
  const u2x = (end2.x - far2.x) / len2;
  const u2y = (end2.y - far2.y) / len2;
  const ext1 = (mem.corner.x - end1.x) * u1x + (mem.corner.y - end1.y) * u1y;
  const ext2 = (mem.corner.x - end2.x) * u2x + (mem.corner.y - end2.y) * u2y;
  if (ext1 < -cornerTol || ext2 < -cornerTol) return false;

  if (target.type === 'arc') {
    if (!(target.radius > 1e-9)) return false;
    const { start, end } = arcEndpoints(target);
    const endTol = Math.max(1e-3, target.radius * 1e-4, cornerScale * 1e-5);
    const touches =
      (dist(start, end1) <= endTol && dist(end, end2) <= endTol) ||
      (dist(start, end2) <= endTol && dist(end, end1) <= endTol);
    if (!touches) return false;
    const t1 = Math.abs(((end1.x - target.center.x) * u1x + (end1.y - target.center.y) * u1y) / target.radius);
    const t2 = Math.abs(((end2.x - target.center.x) * u2x + (end2.y - target.center.y) * u2y) / target.radius);
    return t1 <= 1e-3 && t2 <= 1e-3;
  }

  const chamLen = dist(target.p1, target.p2);
  const endTol = Math.max(1e-3, chamLen * 1e-4, cornerScale * 1e-5);
  return (
    (dist(target.p1, end1) <= endTol && dist(target.p2, end2) <= endTol) ||
    (dist(target.p1, end2) <= endTol && dist(target.p2, end1) <= endTol)
  );
}

export interface ValidFilletMemory {
  mem: FilletMemoryMeta;
  line1: LineEntity;
  line2: LineEntity;
}

/** Resolve and geometrically validate `target.filletMemory` against `doc.entities`. Returns `null` if missing or stale. */
export function resolveValidFilletMemory(doc: CadDocument, target: CadEntity | undefined): ValidFilletMemory | null {
  if (!target || (target.type !== 'arc' && target.type !== 'line') || !target.filletMemory) return null;
  const mem = target.filletMemory;
  const line1 = doc.entities.find((e): e is LineEntity => e.id === mem.line1Id && e.type === 'line');
  const line2 = doc.entities.find((e): e is LineEntity => e.id === mem.line2Id && e.type === 'line');
  if (!line1 || !line2) return null;
  return validateFilletMemory(target, line1, line2) ? { mem, line1, line2 } : null;
}

/** Split the arc/chamfer and its two remembered corner lines into editable vs locked-layer entities. */
export function filletMemoryLockedSplit(
  doc: CadDocument,
  target: CadEntity,
  line1: LineEntity,
  line2: LineEntity,
): LockedSplit {
  return splitLocked(doc, [target, line1, line2]);
}
