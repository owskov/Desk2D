// PLINE arc choices (Radius, Center, Angle, Second point) and widths: the bulge of the next arc segment and the
// widths it is drawn with. The same functions feed the preview and the committed segment, so what the user sees
// under the cursor is what is drawn.
import type { Point2D, PolylineVertex } from '@geom/index';

/** The sub-step PLINE is waiting for after a choice. */
export type PlineAsk =
  | 'W0' | 'W1' | 'H0' | 'H1'
  | 'R' | 'R_END'
  | 'CE' | 'CE_END'
  | 'AN' | 'AN_END'
  | 'S2' | 'S_END';

export interface PlineArcData {
  radius?: number;
  center?: Point2D;
  angleDeg?: number;
  second?: Point2D;
}

const TAU = Math.PI * 2;
const wrap = (a: number) => {
  let d = a;
  while (d > Math.PI) d -= TAU;
  while (d < -Math.PI) d += TAU;
  return d;
};

/** Direction (radians) the polyline leaves its last vertex, or null when there is only one vertex. */
export function plineExitTangent(verts: readonly PolylineVertex[]): number | null {
  if (verts.length < 2) return null;
  const before = verts[verts.length - 2];
  const prev = verts[verts.length - 1];
  return Math.atan2(prev.y - before.y, prev.x - before.x) + 2 * Math.atan(before.bulge ?? 0);
}

/** The tangent arc PLINE draws to a clicked endpoint (unchanged arc-mode behaviour). */
export function plineTangentBulge(verts: readonly PolylineVertex[], end: Point2D): number {
  const prev = verts[verts.length - 1];
  const tan = plineExitTangent(verts);
  if (tan === null) return 0.41421356;
  const delta = wrap(Math.atan2(end.y - prev.y, end.x - prev.x) - tan);
  let bulge = Math.tan(delta * 0.5);
  if (!Number.isFinite(bulge) || Math.abs(bulge) > 10) bulge = 0.41421356;
  if (Math.abs(bulge) < 1e-6) bulge = 0;
  return bulge;
}

/**
 * Arc of radius `r` from `start` to `end`: the short arc, bending the way that best continues the polyline
 * (counter-clockwise when there is nothing to continue). Null when the endpoint is more than 2r away.
 */
export function plineRadiusBulge(start: Point2D, end: Point2D, r: number, tangent: number | null): number | null {
  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  if (chord < 1e-9 || r <= 0 || chord > 2 * r + 1e-9) return null;
  const sweep = 2 * Math.asin(Math.min(1, chord / (2 * r)));
  const b = Math.tan(sweep / 4);
  if (tangent === null) return b;
  const chordAngle = Math.atan2(end.y - start.y, end.x - start.x);
  // The start tangent of a bulge b is chordAngle - 2·atan(b); pick the sign closest to the incoming direction.
  const ccw = Math.abs(wrap(chordAngle - sweep / 2 - tangent));
  const cw = Math.abs(wrap(chordAngle + sweep / 2 - tangent));
  return ccw <= cw ? b : -b;
}

/**
 * Arc around `center` from `start`: either to the ray through `towards` (counter-clockwise) or through an
 * included angle in degrees (positive counter-clockwise). Returns the endpoint and bulge, or null.
 */
export function plineCenterArc(
  start: Point2D,
  center: Point2D,
  towards: Point2D | null,
  includedDeg?: number,
): { end: Point2D; bulge: number } | null {
  const r = Math.hypot(start.x - center.x, start.y - center.y);
  if (r < 1e-9) return null;
  const a0 = Math.atan2(start.y - center.y, start.x - center.x);
  let sweep: number;
  if (includedDeg !== undefined) {
    sweep = (includedDeg * Math.PI) / 180;
  } else {
    if (!towards || Math.hypot(towards.x - center.x, towards.y - center.y) < 1e-9) return null;
    sweep = Math.atan2(towards.y - center.y, towards.x - center.x) - a0;
    while (sweep <= 1e-9) sweep += TAU;
    while (sweep > TAU) sweep -= TAU;
  }
  if (Math.abs(sweep) < 1e-9 || Math.abs(sweep) >= TAU - 1e-9) return null;
  const a1 = a0 + sweep;
  return { end: { x: center.x + r * Math.cos(a1), y: center.y + r * Math.sin(a1) }, bulge: Math.tan(sweep / 4) };
}

/** Bulge of an arc with the given included angle (degrees, positive counter-clockwise). */
export function plineAngleBulge(includedDeg: number): number | null {
  const sweep = (includedDeg * Math.PI) / 180;
  if (Math.abs(sweep) < 1e-9 || Math.abs(sweep) >= TAU - 1e-9) return null;
  return Math.tan(sweep / 4);
}

/** Bulge of the arc through `start`, `mid` and `end`, or null when the three points are on one line. */
export function plineThreePointBulge(start: Point2D, mid: Point2D, end: Point2D): number | null {
  const cross = (mid.x - start.x) * (end.y - start.y) - (mid.y - start.y) * (end.x - start.x);
  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  if (chord < 1e-9 || Math.abs(cross) < 1e-9 * Math.max(1, chord * chord)) return null;
  // The inscribed angle at `mid` is half the arc that does not contain it; the drawn arc is the one through mid.
  const a = Math.atan2(start.y - mid.y, start.x - mid.x);
  const b = Math.atan2(end.y - mid.y, end.x - mid.x);
  const atMid = Math.abs(wrap(a - b));
  const sweep = TAU - 2 * atMid;
  // cross < 0: mid is to the left of start→end, so the arc runs clockwise (negative bulge).
  return (cross < 0 ? -1 : 1) * Math.tan(sweep / 4);
}

/**
 * The bulge and endpoint of the next arc segment for an arc choice that is waiting for its endpoint, given the
 * clicked or hovered point. Null when that point gives no arc (the caller says why).
 */
export function plinePendingArc(
  ask: PlineAsk | undefined,
  data: PlineArcData | undefined,
  verts: readonly PolylineVertex[],
  pt: Point2D,
): { end: Point2D; bulge: number } | null {
  const start = verts[verts.length - 1];
  if (!start) return null;
  switch (ask) {
    case 'R_END': {
      const b = data?.radius ? plineRadiusBulge(start, pt, data.radius, plineExitTangent(verts)) : null;
      return b === null ? null : { end: pt, bulge: b };
    }
    case 'CE_END':
      return data?.center ? plineCenterArc(start, data.center, pt) : null;
    case 'AN_END': {
      if (data?.angleDeg === undefined || Math.hypot(pt.x - start.x, pt.y - start.y) < 1e-9) return null;
      const b = plineAngleBulge(data.angleDeg);
      return b === null ? null : { end: pt, bulge: b };
    }
    case 'S_END': {
      const b = data?.second ? plineThreePointBulge(start, data.second, pt) : null;
      return b === null ? null : { end: pt, bulge: b };
    }
    default:
      return null;
  }
}
