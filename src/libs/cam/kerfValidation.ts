import {
  bboxFromArc,
  closestPointOnArc,
  decomposePolyline,
  dist,
  distPointToSegment,
  pt,
  sampleArc,
  type Point2D,
} from '@geom/index';
import type { CadEntity, CadUnit } from '@core/index';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

/**
 * Shared physical tolerance (1 µm = 0.001 mm) for kerf toolpath freshness and cutter-width checks.
 *
 * Rationale:
 * - Orders of magnitude larger than IEEE-754 translation/rotation drift (~1e-12 mm), DXF 9-decimal
 *   rounding (5e-10 doc units ≈ 1.3e-8 mm in inches), and DWG double round-trip noise.
 * - 5×–10× tighter than any real edit: Ø3 → Ø3.01 mm is a 0.01 mm width (0.005 mm radius) change,
 *   and a 0.01 mm contour shift is 10× above this limit, so genuinely stale toolpaths are always blocked.
 */
export const KERF_MATCH_TOL_MM = 0.001;

/** {@link KERF_MATCH_TOL_MM} converted into the drawing's native units. */
export function kerfMatchTolerance(units: CadUnit): number {
  return KERF_MATCH_TOL_MM / (UNIT_TO_MM[units] ?? 1);
}

/**
 * Single shared rule for whether a kerf toolpath's recorded cutter width matches the target tool / kerf width.
 * Used by CNC / CAM G-code validation and reusable by DXF/SVG cut-file validation.
 */
export function kerfWidthMatches(pathWidth: number, targetWidth: number, units: CadUnit): boolean {
  return (
    Number.isFinite(pathWidth) &&
    Number.isFinite(targetWidth) &&
    pathWidth > 0 &&
    targetWidth > 0 &&
    Math.abs(pathWidth - targetWidth) <= kerfMatchTolerance(units)
  );
}

type CurvePiece =
  | { kind: 'line'; p1: Point2D; p2: Point2D; minX: number; minY: number; maxX: number; maxY: number }
  | {
      kind: 'arc';
      center: Point2D;
      radius: number;
      startAngle: number;
      endAngle: number;
      clockwise: boolean;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    };

function entityToClosedCurvePieces(ent: CadEntity, tol: number): CurvePiece[] | null {
  if (ent.type === 'circle') {
    if (!(ent.radius > 0)) return null;
    const { center, radius } = ent;
    const mkHalf = (startAngle: number, endAngle: number): CurvePiece => {
      const bb = bboxFromArc({ center, radius, startAngle, endAngle, clockwise: false });
      return {
        kind: 'arc',
        center,
        radius,
        startAngle,
        endAngle,
        clockwise: false,
        minX: bb.minX,
        minY: bb.minY,
        maxX: bb.maxX,
        maxY: bb.maxY,
      };
    };
    return [mkHalf(0, Math.PI), mkHalf(Math.PI, Math.PI * 2)];
  }
  if (ent.type === 'polyline') {
    if (ent.vertices.length < 2) return null;
    const first = ent.vertices[0];
    const last = ent.vertices[ent.vertices.length - 1];
    if (!ent.closed && dist(first, last) > tol) return null;
    const raw = decomposePolyline(ent.vertices, true);
    if (raw.length === 0) return null;
    const out: CurvePiece[] = [];
    for (const pc of raw) {
      if (pc.kind === 'line') {
        if (dist(pc.p1, pc.p2) <= 1e-12) continue;
        out.push({
          kind: 'line',
          p1: pc.p1,
          p2: pc.p2,
          minX: Math.min(pc.p1.x, pc.p2.x),
          minY: Math.min(pc.p1.y, pc.p2.y),
          maxX: Math.max(pc.p1.x, pc.p2.x),
          maxY: Math.max(pc.p1.y, pc.p2.y),
        });
      } else {
        const bb = bboxFromArc(pc.arc);
        out.push({
          kind: 'arc',
          center: pc.arc.center,
          radius: pc.arc.radius,
          startAngle: pc.arc.startAngle,
          endAngle: pc.arc.endAngle,
          clockwise: Boolean(pc.arc.clockwise),
          minX: bb.minX,
          minY: bb.minY,
          maxX: bb.maxX,
          maxY: bb.maxY,
        });
      }
    }
    return out.length > 0 ? out : null;
  }
  return null;
}

function piecesBBox(pieces: readonly CurvePiece[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pc of pieces) {
    if (pc.minX < minX) minX = pc.minX;
    if (pc.minY < minY) minY = pc.minY;
    if (pc.maxX > maxX) maxX = pc.maxX;
    if (pc.maxY > maxY) maxY = pc.maxY;
  }
  return { minX, minY, maxX, maxY };
}

function chordForSagitta(r: number, tol: number): number {
  if (tol >= r) return Math.max(1e-9, 2 * r);
  return Math.max(1e-9, 2 * Math.sqrt(Math.max(0, 2 * r * tol - tol * tol)));
}

function distPointToPiece(p: Point2D, pc: CurvePiece): number {
  return pc.kind === 'line'
    ? distPointToSegment(p, pc.p1, pc.p2)
    : closestPointOnArc(p, pc).dist;
}

function pointWithinTolOfPieces(
  p: Point2D,
  pieces: readonly CurvePiece[],
  tol: number,
  hintIdx: number,
): number {
  const n = pieces.length;
  // Fast local probe around the previous matched piece: O(1) for matching closed curves in any start/direction.
  for (let delta = 0; delta <= 2; delta++) {
    const offsets = delta === 0 ? [0] : [delta, -delta];
    for (const off of offsets) {
      const idx = ((hintIdx + off) % n + n) % n;
      const pc = pieces[idx];
      if (p.x >= pc.minX - tol && p.x <= pc.maxX + tol && p.y >= pc.minY - tol && p.y <= pc.maxY + tol) {
        if (distPointToPiece(p, pc) <= tol) return idx;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const pc = pieces[i];
    if (p.x < pc.minX - tol || p.x > pc.maxX + tol || p.y < pc.minY - tol || p.y > pc.maxY + tol) continue;
    if (distPointToPiece(p, pc) <= tol) return i;
  }
  return -1;
}

function directedWithinTol(from: readonly CurvePiece[], to: readonly CurvePiece[], tol: number): boolean {
  const sagTol = Math.max(tol * 0.2, 1e-7);
  let hintIdx = 0;
  for (const pc of from) {
    if (pc.kind === 'line') {
      const q1 = pt(pc.p1.x + (pc.p2.x - pc.p1.x) * 0.25, pc.p1.y + (pc.p2.y - pc.p1.y) * 0.25);
      const mid = pt((pc.p1.x + pc.p2.x) * 0.5, (pc.p1.y + pc.p2.y) * 0.5);
      const q3 = pt(pc.p1.x + (pc.p2.x - pc.p1.x) * 0.75, pc.p1.y + (pc.p2.y - pc.p1.y) * 0.75);
      for (const sample of [pc.p1, q1, mid, q3, pc.p2]) {
        const hit = pointWithinTolOfPieces(sample, to, tol, hintIdx);
        if (hit < 0) return false;
        hintIdx = hit;
      }
    } else {
      const pts = sampleArc(pc, chordForSagitta(pc.radius, sagTol), 4);
      for (const sample of pts) {
        const hit = pointWithinTolOfPieces(sample, to, tol, hintIdx);
        if (hit < 0) return false;
        hintIdx = hit;
      }
    }
  }
  return true;
}

/**
 * Geometric freshness check: returns true iff `actual` is a closed kerf toolpath whose geometry
 * coincides with the freshly computed `expected` toolpath within `tol` (symmetric Hausdorff distance
 * measured analytically against exact lines and circular arcs).
 */
export function kerfPathGeometryMatches(actual: CadEntity, expected: CadEntity, tol: number): boolean {
  if (!(tol >= 0)) return false;
  if (actual.type === 'circle' && expected.type === 'circle') {
    return (
      dist(actual.center, expected.center) <= tol &&
      Math.abs(actual.radius - expected.radius) <= tol
    );
  }
  const actualPieces = entityToClosedCurvePieces(actual, tol);
  const expectedPieces = entityToClosedCurvePieces(expected, tol);
  if (!actualPieces || !expectedPieces) return false;

  const bbA = piecesBBox(actualPieces);
  const bbE = piecesBBox(expectedPieces);
  if (
    Math.abs(bbA.minX - bbE.minX) > tol ||
    Math.abs(bbA.maxX - bbE.maxX) > tol ||
    Math.abs(bbA.minY - bbE.minY) > tol ||
    Math.abs(bbA.maxY - bbE.maxY) > tol
  ) {
    return false;
  }

  return directedWithinTol(actualPieces, expectedPieces, tol) && directedWithinTol(expectedPieces, actualPieces, tol);
}
