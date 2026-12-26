import { closestPointOnArc, closestPointOnSegment, polylineSignedArea, type Point2D } from '@geom/index';
import { boxSelectionCandidates, entityToPrimitives } from '@core/entityOps';
import type { CadDocument } from '@core/types';

/** The local +Y axis points out of the material. Use the same pick box for the ghost and the click. */
export function surfacePlacement(doc: CadDocument, cursor: Point2D, tol: number, pointer = cursor) {
  let best = tol;
  let hit: { position: Point2D; rotation: number } | undefined;
  const { x, y } = cursor;
  boxSelectionCandidates(doc, { minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol }, e => {
    if (e.type !== 'line' && e.type !== 'arc' && e.type !== 'circle' && e.type !== 'polyline') return;
    const winding = e.type === 'polyline' && e.closed ? Math.sign(polylineSignedArea(e.vertices)) : 0;
    for (const curve of entityToPrimitives(e, doc)) {
      let position: Point2D;
      let normal: number;
      if (curve.kind === 'segment') {
        const { p1, p2 } = curve;
        if (p1.x === p2.x && p1.y === p2.y) continue;
        const foot = closestPointOnSegment(cursor, p1, p2);
        if (foot.dist > best) continue;
        position = foot.point;
        normal = Math.atan2(p2.x - p1.x, p1.y - p2.y);
        if (winding > 0) normal += Math.PI;
        if (!winding) {
          // A single line has no inside. Use the pointer before OSNAP, defaulting to up/right exactly on it.
          const side = (pointer.x - position.x) * Math.cos(normal) + (pointer.y - position.y) * Math.sin(normal);
          if (side < -1e-10 || (Math.abs(side) <= 1e-10 && (Math.sin(normal) < -1e-10
            || (Math.abs(Math.sin(normal)) <= 1e-10 && Math.cos(normal) < 0)))) normal += Math.PI;
        }
        best = foot.dist;
      } else if (curve.kind === 'arc' || curve.kind === 'circle') {
        const { center, radius } = curve;
        if (Math.abs(Math.hypot(x - center.x, y - center.y) - radius) > best) continue;
        normal = Math.atan2(y - center.y, x - center.x);
        if (curve.kind === 'arc') {
          const foot = closestPointOnArc(cursor, curve);
          if (foot.dist > best) continue;
          position = foot.point;
          normal = foot.angle;
          if (winding && (winding < 0) !== !!curve.clockwise) normal += Math.PI;
        } else {
          position = { x: center.x + radius * Math.cos(normal), y: center.y + radius * Math.sin(normal) };
        }
        best = Math.hypot(position.x - x, position.y - y);
      } else continue;
      const rotation = normal - Math.PI / 2;
      hit = { position, rotation: Math.atan2(Math.sin(rotation), Math.cos(rotation)) };
    }
  });
  return hit;
}
