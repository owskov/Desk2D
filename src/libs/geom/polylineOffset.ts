import { Arc2D, EPS, Point2D, PolylineVertex, TWO_PI } from './types';
import {
  add,
  angleBetweenPoints,
  arcSweepCCW,
  dist,
  distPointToSegment,
  isAngleOnArc,
  normalizeAngle,
  normalizeAngleSigned,
  perp,
  polarPoint,
  projectPointOnLine,
  scale,
  signedDistPointToLine,
  sub,
} from './vec';
import { arcToBulge, bulgeToArc, closestPointOnArc } from './curves';
import {
  intersectArcArc,
  intersectCircleCircle,
  intersectInfiniteLineCircle,
  intersectInfiniteLines,
  intersectSegmentArc,
  intersectSegments,
} from './intersections';
import { polylineSignedArea } from './exactMeasure';
import { pointInBulgePolyline } from './boundaryTrace';

export interface OffsetPolylinePart {
  vertices: PolylineVertex[];
  closed: boolean;
}

export type OffsetPolylineStatus = 'ok' | 'self-intersecting' | 'no-room' | 'invalid';

export interface OffsetPolylineResult {
  status: OffsetPolylineStatus;
  polylines: OffsetPolylinePart[];
}

interface BBoxItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

type SrcPiece =
  | {
      kind: 'line';
      p1: Point2D;
      p2: Point2D;
      u: Point2D;
      len: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'arc';
      center: Point2D;
      radius: number;
      startAngle: number;
      endAngle: number;
      clockwise: boolean;
      dir: 1 | -1;
      sweep: number;
      p1: Point2D;
      p2: Point2D;
      uStart: Point2D;
      uEnd: Point2D;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    };

type RawEl =
  | {
      kind: 'line';
      p: Point2D;
      u: Point2D;
      s: number;
      e: number;
      origLen: number;
      cornerAfter: Point2D;
    }
  | {
      kind: 'arc';
      c: Point2D;
      r: number;
      a0: number;
      dir: 1 | -1;
      origSweep: number;
      s: number;
      e: number;
      cornerAfter: Point2D;
    };

type SubPiece =
  | {
      kind: 'line';
      p1: Point2D;
      p2: Point2D;
      u: Point2D;
      len: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'arc';
      c: Point2D;
      r: number;
      a0: number;
      dir: 1 | -1;
      sweep: number;
      startAngle: number;
      endAngle: number;
      p1: Point2D;
      p2: Point2D;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    };

class SpatialGrid {
  private readonly cols = new Map<number, Map<number, number[]>>();
  private readonly oversized: number[] = [];
  private readonly invCell: number;

  constructor(items: readonly BBoxItem[], cellSize: number, pad = 0) {
    this.invCell = 1 / Math.max(cellSize, 1e-12);
    const maxCells = 128;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const cx0 = Math.floor((it.minX - pad) * this.invCell);
      const cx1 = Math.floor((it.maxX + pad) * this.invCell);
      const cy0 = Math.floor((it.minY - pad) * this.invCell);
      const cy1 = Math.floor((it.maxY + pad) * this.invCell);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > maxCells) {
        this.oversized.push(i);
        continue;
      }
      for (let cx = cx0; cx <= cx1; cx++) {
        let col = this.cols.get(cx);
        if (!col) {
          col = new Map<number, number[]>();
          this.cols.set(cx, col);
        }
        for (let cy = cy0; cy <= cy1; cy++) {
          let cell = col.get(cy);
          if (!cell) {
            cell = [];
            col.set(cy, cell);
          }
          cell.push(i);
        }
      }
    }
  }

  query(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    stamp: Int32Array,
    stampVal: number,
    visitor: (idx: number) => boolean | void,
  ): boolean {
    const cx0 = Math.floor(minX * this.invCell);
    const cx1 = Math.floor(maxX * this.invCell);
    const cy0 = Math.floor(minY * this.invCell);
    const cy1 = Math.floor(maxY * this.invCell);
    for (let cx = cx0; cx <= cx1; cx++) {
      const col = this.cols.get(cx);
      if (!col) continue;
      for (let cy = cy0; cy <= cy1; cy++) {
        const cell = col.get(cy);
        if (!cell) continue;
        for (let k = 0; k < cell.length; k++) {
          const idx = cell[k];
          if (stamp[idx] === stampVal) continue;
          stamp[idx] = stampVal;
          if (visitor(idx) === true) return true;
        }
      }
    }
    for (let k = 0; k < this.oversized.length; k++) {
      const idx = this.oversized[k];
      if (stamp[idx] === stampVal) continue;
      stamp[idx] = stampVal;
      if (visitor(idx) === true) return true;
    }
    return false;
  }
}

class VertexPool {
  readonly pts: Point2D[] = [];
  private readonly cols = new Map<number, Map<number, number[]>>();
  private readonly tol: number;
  private readonly invCell: number;

  constructor(tol: number) {
    this.tol = Math.max(tol, 1e-12);
    this.invCell = 1 / this.tol;
  }

  id(p: Point2D): number {
    const cx = Math.floor(p.x * this.invCell);
    const cy = Math.floor(p.y * this.invCell);
    let best = -1;
    let bestD = this.tol;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      const col = this.cols.get(ix);
      if (!col) continue;
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        const cell = col.get(iy);
        if (!cell) continue;
        for (let k = 0; k < cell.length; k++) {
          const idx = cell[k];
          const d = Math.hypot(this.pts[idx].x - p.x, this.pts[idx].y - p.y);
          if (d <= bestD) {
            best = idx;
            bestD = d;
          }
        }
      }
    }
    if (best >= 0) return best;
    const id = this.pts.length;
    this.pts.push({ x: p.x, y: p.y });
    let col = this.cols.get(cx);
    if (!col) {
      col = new Map<number, number[]>();
      this.cols.set(cx, col);
    }
    let cell = col.get(cy);
    if (!cell) {
      cell = [];
      col.set(cy, cell);
    }
    cell.push(id);
    return id;
  }
}

function arcBBox(
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise: boolean,
  p1: Point2D,
  p2: Point2D,
): BBoxItem {
  let minX = Math.min(p1.x, p2.x);
  let maxX = Math.max(p1.x, p2.x);
  let minY = Math.min(p1.y, p2.y);
  let maxY = Math.max(p1.y, p2.y);
  for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
    if (isAngleOnArc(ang, startAngle, endAngle, clockwise, 1e-7)) {
      const px = center.x + radius * Math.cos(ang);
      const py = center.y + radius * Math.sin(ang);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  return { minX, minY, maxX, maxY };
}

function elAt(el: RawEl, t: number): Point2D {
  if (el.kind === 'line') {
    return { x: el.p.x + el.u.x * t, y: el.p.y + el.u.y * t };
  }
  const a = el.a0 + el.dir * t;
  return { x: el.c.x + el.r * Math.cos(a), y: el.c.y + el.r * Math.sin(a) };
}

function elParam(el: RawEl, q: Point2D): number {
  if (el.kind === 'line') {
    return (q.x - el.p.x) * el.u.x + (q.y - el.p.y) * el.u.y;
  }
  const mid = (el.s + el.e) * 0.5;
  let a = el.dir * (Math.atan2(q.y - el.c.y, q.x - el.c.x) - el.a0) - mid;
  a = Math.atan2(Math.sin(a), Math.cos(a));
  return a + mid;
}

function elExtent(el: RawEl): number {
  return el.kind === 'line' ? el.e - el.s : (el.e - el.s) * el.r;
}

function elParamTol(el: RawEl, worldTol: number): number {
  return el.kind === 'line' ? worldTol : worldTol / Math.max(el.r, 1e-12);
}

function elToSubPiece(el: RawEl): SubPiece | null {
  if (el.kind === 'line') {
    const len = el.e - el.s;
    if (!(len > 0)) return null;
    const p1 = elAt(el, el.s);
    const p2 = elAt(el, el.e);
    return {
      kind: 'line',
      p1,
      p2,
      u: el.u,
      len,
      minX: Math.min(p1.x, p2.x),
      minY: Math.min(p1.y, p2.y),
      maxX: Math.max(p1.x, p2.x),
      maxY: Math.max(p1.y, p2.y),
    };
  }
  const sweep = el.e - el.s;
  if (!(sweep > 0) || !(el.r > 0)) return null;
  const startAngle = normalizeAngle(el.a0 + el.dir * el.s);
  const endAngle = normalizeAngle(el.a0 + el.dir * el.e);
  const p1 = elAt(el, el.s);
  const p2 = elAt(el, el.e);
  const bb = arcBBox(el.c, el.r, startAngle, endAngle, el.dir < 0, p1, p2);
  return {
    kind: 'arc',
    c: el.c,
    r: el.r,
    a0: startAngle,
    dir: el.dir,
    sweep,
    startAngle,
    endAngle,
    p1,
    p2,
    ...bb,
  };
}

function subPieceToArc2D(pc: Extract<SubPiece, { kind: 'arc' }>): Arc2D {
  return {
    center: pc.c,
    radius: pc.r,
    startAngle: pc.startAngle,
    endAngle: pc.endAngle,
    clockwise: pc.dir < 0,
  };
}

function srcPieceToArc2D(pc: Extract<SrcPiece, { kind: 'arc' }>): Arc2D {
  return {
    center: pc.center,
    radius: pc.radius,
    startAngle: pc.startAngle,
    endAngle: pc.endAngle,
    clockwise: pc.clockwise,
  };
}

function subPieceMidpoint(pc: SubPiece): Point2D {
  if (pc.kind === 'line') {
    return { x: (pc.p1.x + pc.p2.x) * 0.5, y: (pc.p1.y + pc.p2.y) * 0.5 };
  }
  const midAng = pc.startAngle + pc.dir * pc.sweep * 0.5;
  return polarPoint(pc.c, pc.r, midAng);
}

function subPieceLength(pc: SubPiece): number {
  return pc.kind === 'line' ? pc.len : pc.r * pc.sweep;
}

function intersectRawInfinite(a: RawEl, b: RawEl, tol: number): Point2D[] {
  if (a.kind === 'line' && b.kind === 'line') {
    const a2 = { x: a.p.x + a.u.x, y: a.p.y + a.u.y };
    const b2 = { x: b.p.x + b.u.x, y: b.p.y + b.u.y };
    const hit = intersectInfiniteLines(a.p, a2, b.p, b2);
    return hit ? [hit.point] : [];
  }
  if (a.kind === 'arc' && b.kind === 'arc') {
    return intersectCircleCircle({ center: a.c, radius: a.r }, { center: b.c, radius: b.r }, tol);
  }
  const ln = (a.kind === 'line' ? a : b) as Extract<RawEl, { kind: 'line' }>;
  const ar = (a.kind === 'arc' ? a : b) as Extract<RawEl, { kind: 'arc' }>;
  const p2 = { x: ln.p.x + ln.u.x, y: ln.p.y + ln.u.y };
  return intersectInfiniteLineCircle(ln.p, p2, { center: ar.c, radius: ar.r }, tol).map((h) => h.point);
}

/** Allocation-free squared distance from point (px, py) to segment (ax, ay)-(bx, by). */
function distSqPtSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-24) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

/** Allocation-free test: true if segments (a1,a2) and (b1,b2) intersect or come strictly closer than `limit`. */
function segSegCloserThan(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, limit: number): boolean {
  const limitSq = limit * limit;
  if (distSqPtSeg(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y) < limitSq) return true;
  if (distSqPtSeg(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y) < limitSq) return true;
  if (distSqPtSeg(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y) < limitSq) return true;
  if (distSqPtSeg(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y) < limitSq) return true;
  // Proper crossing check (if segments cross, distance is 0 < limit)
  const abx = a2.x - a1.x;
  const aby = a2.y - a1.y;
  const o1 = abx * (b1.y - a1.y) - aby * (b1.x - a1.x);
  const o2 = abx * (b2.y - a1.y) - aby * (b2.x - a1.x);
  if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) {
    const cdx = b2.x - b1.x;
    const cdy = b2.y - b1.y;
    const o3 = cdx * (a1.y - b1.y) - cdy * (a1.x - b1.x);
    const o4 = cdx * (a2.y - b1.y) - cdy * (a2.x - b1.x);
    if ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) return true;
  }
  return false;
}

/** Exact analytic distance between two segments. */
function distSegmentSegment(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, tol: number): number {
  if (intersectSegments(a1, a2, b1, b2, tol)) return 0;
  return Math.sqrt(
    Math.min(
      distSqPtSeg(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y),
      distSqPtSeg(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y),
      distSqPtSeg(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y),
      distSqPtSeg(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y),
    ),
  );
}

/** Exact analytic distance between a straight segment and a circular arc. */
function distSegmentArc(a1: Point2D, a2: Point2D, arc: Arc2D, arcP1: Point2D, arcP2: Point2D, tol: number): number {
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const segLen = Math.hypot(dx, dy);
  if (segLen <= 1e-12) return closestPointOnArc(a1, arc).dist;
  const ux = dx / segLen;
  const uy = dy / segLen;
  const t0 = (arc.center.x - a1.x) * ux + (arc.center.y - a1.y) * uy;
  const foot = { x: a1.x + ux * t0, y: a1.y + uy * t0 };
  const off = dist(foot, arc.center);
  const angTol = Math.min(1e-5, Math.max(1e-11, tol / Math.max(arc.radius, 1e-9)));
  if (off <= arc.radius + tol) {
    const h = Math.sqrt(Math.max(0, arc.radius * arc.radius - off * off));
    for (const t of [t0 - h, t0 + h]) {
      if (t >= -tol && t <= segLen + tol) {
        const hit = { x: a1.x + ux * t, y: a1.y + uy * t };
        if (isAngleOnArc(angleBetweenPoints(arc.center, hit), arc.startAngle, arc.endAngle, !!arc.clockwise, angTol)) {
          return 0;
        }
      }
    }
  }
  let best = Math.min(
    closestPointOnArc(a1, arc).dist,
    closestPointOnArc(a2, arc).dist,
    distPointToSegment(arcP1, a1, a2),
    distPointToSegment(arcP2, a1, a2),
  );
  if (t0 >= 0 && t0 <= segLen && off > 1e-12) {
    const ang = angleBetweenPoints(arc.center, foot);
    if (isAngleOnArc(ang, arc.startAngle, arc.endAngle, !!arc.clockwise, angTol)) {
      best = Math.min(best, Math.abs(off - arc.radius));
    }
  }
  return best;
}

/** Exact analytic distance between two circular arcs. */
function distArcArc(
  a: Arc2D,
  ap1: Point2D,
  ap2: Point2D,
  b: Arc2D,
  bp1: Point2D,
  bp2: Point2D,
  tol: number,
): number {
  if (intersectArcArc(a, b, tol).length > 0) return 0;
  let best = Math.min(
    closestPointOnArc(ap1, b).dist,
    closestPointOnArc(ap2, b).dist,
    closestPointOnArc(bp1, a).dist,
    closestPointOnArc(bp2, a).dist,
  );
  const dx = b.center.x - a.center.x;
  const dy = b.center.y - a.center.y;
  const d = Math.hypot(dx, dy);
  const tolA = Math.min(1e-5, Math.max(1e-11, tol / Math.max(a.radius, 1e-9)));
  const tolB = Math.min(1e-5, Math.max(1e-11, tol / Math.max(b.radius, 1e-9)));
  if (d <= 1e-12) {
    // Concentric arcs: check if angular spans overlap
    const midA = normalizeAngle(
      a.startAngle +
        (a.clockwise ? -0.5 * arcSweepCCW(a.endAngle, a.startAngle) : 0.5 * arcSweepCCW(a.startAngle, a.endAngle)),
    );
    const midB = normalizeAngle(
      b.startAngle +
        (b.clockwise ? -0.5 * arcSweepCCW(b.endAngle, b.startAngle) : 0.5 * arcSweepCCW(b.startAngle, b.endAngle)),
    );
    if (
      isAngleOnArc(midA, b.startAngle, b.endAngle, !!b.clockwise, tolB) ||
      isAngleOnArc(midB, a.startAngle, a.endAngle, !!a.clockwise, tolA)
    ) {
      best = Math.min(best, Math.abs(a.radius - b.radius));
    }
    return best;
  }
  const angAB = normalizeAngle(Math.atan2(dy, dx));
  const angBA = normalizeAngle(angAB + Math.PI);
  // External closest pair: point on A toward B, point on B toward A
  if (
    isAngleOnArc(angAB, a.startAngle, a.endAngle, !!a.clockwise, tolA) &&
    isAngleOnArc(angBA, b.startAngle, b.endAngle, !!b.clockwise, tolB)
  ) {
    best = Math.min(best, Math.abs(d - a.radius - b.radius));
  }
  // Internal closest pairs: same ray from both centers
  for (const ang of [angAB, angBA]) {
    if (
      isAngleOnArc(ang, a.startAngle, a.endAngle, !!a.clockwise, tolA) &&
      isAngleOnArc(ang, b.startAngle, b.endAngle, !!b.clockwise, tolB)
    ) {
      const pa = polarPoint(a.center, a.radius, ang);
      const pb = polarPoint(b.center, b.radius, ang);
      best = Math.min(best, dist(pa, pb));
    }
  }
  return best;
}

function subPieceCloserThanSrc(subPc: SubPiece, srcPc: SrcPiece, limit: number, tol: number): boolean {
  if (subPc.kind === 'line' && srcPc.kind === 'line') {
    return segSegCloserThan(subPc.p1, subPc.p2, srcPc.p1, srcPc.p2, limit);
  }
  return distSubPieceToSrcPiece(subPc, srcPc, tol) < limit;
}

function distSubPieceToSrcPiece(subPc: SubPiece, srcPc: SrcPiece, tol: number): number {
  if (subPc.kind === 'line' && srcPc.kind === 'line') {
    return distSegmentSegment(subPc.p1, subPc.p2, srcPc.p1, srcPc.p2, tol);
  }
  if (subPc.kind === 'line' && srcPc.kind === 'arc') {
    return distSegmentArc(subPc.p1, subPc.p2, srcPieceToArc2D(srcPc), srcPc.p1, srcPc.p2, tol);
  }
  if (subPc.kind === 'arc' && srcPc.kind === 'line') {
    return distSegmentArc(srcPc.p1, srcPc.p2, subPieceToArc2D(subPc), subPc.p1, subPc.p2, tol);
  }
  const sa = subPc as Extract<SubPiece, { kind: 'arc' }>;
  const sb = srcPc as Extract<SrcPiece, { kind: 'arc' }>;
  return distArcArc(subPieceToArc2D(sa), sa.p1, sa.p2, srcPieceToArc2D(sb), sb.p1, sb.p2, tol);
}

/** Check if two non-adjacent source pieces intersect or touch (including collinear/concentric overlap). */
function srcPiecesIntersectNonAdjacent(a: SrcPiece, b: SrcPiece, tol: number): boolean {
  if (a.maxX + tol < b.minX || b.maxX + tol < a.minX || a.maxY + tol < b.minY || b.maxY + tol < a.minY) {
    return false;
  }
  if (a.kind === 'line' && b.kind === 'line') {
    if (intersectSegments(a.p1, a.p2, b.p1, b.p2, tol)) return true;
    // Also catch collinear/endpoint touch
    return (
      distPointToSegment(a.p1, b.p1, b.p2) <= tol ||
      distPointToSegment(a.p2, b.p1, b.p2) <= tol ||
      distPointToSegment(b.p1, a.p1, a.p2) <= tol ||
      distPointToSegment(b.p2, a.p1, a.p2) <= tol
    );
  }
  if (a.kind === 'line' && b.kind === 'arc') {
    return distSegmentArc(a.p1, a.p2, srcPieceToArc2D(b), b.p1, b.p2, tol) <= tol;
  }
  if (a.kind === 'arc' && b.kind === 'line') {
    return distSegmentArc(b.p1, b.p2, srcPieceToArc2D(a), a.p1, a.p2, tol) <= tol;
  }
  const aa = a as Extract<SrcPiece, { kind: 'arc' }>;
  const bb = b as Extract<SrcPiece, { kind: 'arc' }>;
  return distArcArc(srcPieceToArc2D(aa), aa.p1, aa.p2, srcPieceToArc2D(bb), bb.p1, bb.p2, tol) <= tol;
}

/** Check if two adjacent source pieces fold back onto each other or intersect away from shared vertex(es). */
function srcPiecesIntersectAdjacent(
  a: SrcPiece,
  b: SrcPiece,
  sharedPts: readonly Point2D[],
  tol: number,
): boolean {
  const nearShared = (p: Point2D) => sharedPts.some((s) => dist(p, s) <= tol * 20);
  if (a.kind === 'line' && b.kind === 'line') {
    const cross = a.u.x * b.u.y - a.u.y * b.u.x;
    const dot = a.u.x * b.u.x + a.u.y * b.u.y;
    // 180° fold-back overlap
    if (Math.abs(cross) <= 1e-8 && dot < -0.999999) return true;
    return false;
  }
  if (a.kind === 'arc' && b.kind === 'arc') {
    if (dist(a.center, b.center) <= tol * 10 && Math.abs(a.radius - b.radius) <= tol * 10) {
      // Concentric overlapping fold-back if reversed direction
      if (a.dir !== b.dir) return true;
      // Same direction: check if second arc overlaps interior of first
      const midB = polarPoint(b.center, b.radius, b.startAngle + b.dir * b.sweep * 0.5);
      const angMid = angleBetweenPoints(a.center, midB);
      if (isAngleOnArc(angMid, a.startAngle, a.endAngle, a.clockwise, 1e-7) && !nearShared(midB)) return true;
      return false;
    }
    const hits = intersectArcArc(srcPieceToArc2D(a), srcPieceToArc2D(b), tol);
    return hits.some((h) => !nearShared(h));
  }
  const ln = (a.kind === 'line' ? a : b) as Extract<SrcPiece, { kind: 'line' }>;
  const ar = (a.kind === 'arc' ? a : b) as Extract<SrcPiece, { kind: 'arc' }>;
  const hits = intersectSegmentArc(ln.p1, ln.p2, srcPieceToArc2D(ar), tol);
  return hits.some((h) => !nearShared(h.point));
}

function hasSourceSelfIntersection(srcPieces: readonly SrcPiece[], closed: boolean, grid: SpatialGrid, tol: number): boolean {
  const m = srcPieces.length;
  if (m < 2) return false;
  const stamp = new Int32Array(m).fill(-1);
  for (let i = 0; i < m; i++) {
    const a = srcPieces[i];
    const hit = grid.query(a.minX - tol, a.minY - tol, a.maxX + tol, a.maxY + tol, stamp, i, (j) => {
      if (j <= i) return false;
      const b = srcPieces[j];
      const adjFwd = j === i + 1;
      const adjWrap = closed && i === 0 && j === m - 1;
      if (!adjFwd && !adjWrap) {
        return srcPiecesIntersectNonAdjacent(a, b, tol);
      }
      const shared: Point2D[] = [];
      if (adjFwd) shared.push(a.p2);
      if (adjWrap) shared.push(a.p1);
      return srcPiecesIntersectAdjacent(a, b, shared, tol);
    });
    if (hit) return true;
  }
  return false;
}

/** Clean and decompose polyline vertices into exact line/arc pieces. */
function buildSourcePieces(
  vertices: readonly PolylineVertex[],
  closed: boolean,
): { cleanVerts: PolylineVertex[]; pieces: SrcPiece[]; diag: number; coordMag: number; avgSpan: number } | null {
  if (vertices.length < 2) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const coordMag = Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY));
  if (diag <= 1e-12) return null;
  const dedupeEps = Math.max(diag * 1e-9, coordMag * 1e-13, 1e-15);

  const cleanVerts: PolylineVertex[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    if (cleanVerts.length === 0 || dist(cleanVerts[cleanVerts.length - 1], v) > dedupeEps) {
      cleanVerts.push({ x: v.x, y: v.y, ...(v.bulge ? { bulge: v.bulge } : {}) });
    } else if (v.bulge && Math.abs(v.bulge) >= 1e-7) {
      cleanVerts[cleanVerts.length - 1].bulge = v.bulge;
    }
  }
  while (closed && cleanVerts.length > 2 && dist(cleanVerts[0], cleanVerts[cleanVerts.length - 1]) <= dedupeEps) {
    cleanVerts.pop();
  }
  const n = cleanVerts.length;
  if (n < 2) return null;
  const edgeCount = closed ? n : n - 1;
  const pieces: SrcPiece[] = [];
  let spanSum = 0;
  for (let i = 0; i < edgeCount; i++) {
    const a = cleanVerts[i];
    const b = cleanVerts[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen <= dedupeEps) continue;
    const bulge = a.bulge ?? 0;
    const arc = Math.abs(bulge) >= 1e-7 ? bulgeToArc(a, b, bulge) : null;
    if (arc && arc.radius > dedupeEps) {
      const cw = !!arc.clockwise;
      const dir: 1 | -1 = cw ? -1 : 1;
      const sweep = cw ? arcSweepCCW(arc.endAngle, arc.startAngle) : arcSweepCCW(arc.startAngle, arc.endAngle);
      if (sweep > 1e-9) {
        const uStart = { x: -dir * Math.sin(arc.startAngle), y: dir * Math.cos(arc.startAngle) };
        const uEnd = { x: -dir * Math.sin(arc.endAngle), y: dir * Math.cos(arc.endAngle) };
        const bb = arcBBox(arc.center, arc.radius, arc.startAngle, arc.endAngle, cw, a, b);
        spanSum += Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
        pieces.push({
          kind: 'arc',
          center: arc.center,
          radius: arc.radius,
          startAngle: arc.startAngle,
          endAngle: arc.endAngle,
          clockwise: cw,
          dir,
          sweep,
          p1: { x: a.x, y: a.y },
          p2: { x: b.x, y: b.y },
          uStart,
          uEnd,
          ...bb,
        });
        continue;
      }
    }
    const u = { x: (b.x - a.x) / segLen, y: (b.y - a.y) / segLen };
    spanSum += segLen;
    pieces.push({
      kind: 'line',
      p1: { x: a.x, y: a.y },
      p2: { x: b.x, y: b.y },
      u,
      len: segLen,
      minX: Math.min(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxX: Math.max(a.x, b.x),
      maxY: Math.max(a.y, b.y),
    });
  }
  if (pieces.length === 0 || (closed && pieces.length < 2)) return null;
  return { cleanVerts, pieces, diag, coordMag, avgSpan: spanSum / pieces.length };
}

/** Determine signed offset (+1 = left normal, -1 = right normal) from sidePoint relative to source pieces. */
function closestPieceSign(pieces: readonly SrcPiece[], sidePoint: Point2D, tol: number): { sign: 1 | -1; bestDist: number } {
  let bestDist = Infinity;
  let bestSign: 1 | -1 = 1;
  let bestIdx = -1;
  for (let i = 0; i < pieces.length; i++) {
    const pc = pieces[i];
    if (pc.kind === 'arc') {
      const cp = closestPointOnArc(sidePoint, srcPieceToArc2D(pc));
      if (cp.dist < bestDist - tol) {
        bestDist = cp.dist;
        bestIdx = i;
        const rSide = dist(sidePoint, pc.center);
        bestSign = pc.dir > 0 ? (rSide <= pc.radius ? 1 : -1) : rSide >= pc.radius ? 1 : -1;
      }
    } else {
      const proj = projectPointOnLine(sidePoint, pc.p1, pc.p2);
      const t = Math.max(0, Math.min(1, proj.t));
      const cp = { x: pc.p1.x + (pc.p2.x - pc.p1.x) * t, y: pc.p1.y + (pc.p2.y - pc.p1.y) * t };
      const d = dist(sidePoint, cp);
      if (d < bestDist - tol) {
        bestDist = d;
        bestIdx = i;
        const sd = signedDistPointToLine(sidePoint, pc.p1, pc.p2);
        bestSign = sd >= 0 ? 1 : -1;
      }
    }
  }
  // Reflex/convex vertex tie-break when sidePoint is equidistant to two adjacent pieces at their shared vertex
  if (bestIdx >= 0 && pieces.length >= 2) {
    const pc = pieces[bestIdx];
    const nextIdx = (bestIdx + 1) % pieces.length;
    if (dist(sidePoint, pc.p2) <= bestDist + tol * 10 && nextIdx !== bestIdx) {
      const u1 = pc.kind === 'line' ? pc.u : pc.uEnd;
      const nPc = pieces[nextIdx];
      const u2 = nPc.kind === 'line' ? nPc.u : nPc.uStart;
      const nSum = { x: -u1.y - u2.y, y: u1.x + u2.x };
      const nLen = Math.hypot(nSum.x, nSum.y);
      if (nLen > 1e-9) {
        const dp = (sidePoint.x - pc.p2.x) * nSum.x + (sidePoint.y - pc.p2.y) * nSum.y;
        if (Math.abs(dp) > tol * nLen) {
          bestSign = dp >= 0 ? 1 : -1;
        }
      }
    }
  }
  return { sign: bestSign, bestDist };
}

/** Add split parameter to `arr` if point `q` lies strictly inside `el`'s active range `(s, e)`. */
function pushSplitParam(el: RawEl, splits: number[], q: Point2D, tol: number): void {
  const t = elParam(el, q);
  const pTol = elParamTol(el, tol * 4);
  if (t > el.s + pTol && t < el.e - pTol) {
    splits.push(t);
  }
}

/** Check if point `q` lies on the bounded curve `pc` within `tol`. */
function pointOnSubPiece(q: Point2D, pc: SubPiece, tol: number): boolean {
  if (pc.kind === 'line') {
    return distPointToSegment(q, pc.p1, pc.p2) <= tol;
  }
  return closestPointOnArc(q, subPieceToArc2D(pc)).dist <= tol;
}

/** Intersect two bounded raw offset elements and record all interior split parameters on both. */
function splitPair(
  a: RawEl,
  sa: SubPiece,
  splitsA: number[],
  b: RawEl,
  sb: SubPiece,
  splitsB: number[],
  tol: number,
): void {
  if (sa.maxX + tol < sb.minX || sb.maxX + tol < sa.minX || sa.maxY + tol < sb.minY || sb.maxY + tol < sa.minY) {
    return;
  }
  const hitTol = Math.max(tol * 2, 1e-9);
  if (sa.kind === 'line' && sb.kind === 'line') {
    const hit = intersectSegments(sa.p1, sa.p2, sb.p1, sb.p2, hitTol);
    if (hit) {
      pushSplitParam(a, splitsA, hit.point, tol);
      pushSplitParam(b, splitsB, hit.point, tol);
    }
  } else if (sa.kind === 'line' && sb.kind === 'arc') {
    const hits = intersectSegmentArc(sa.p1, sa.p2, subPieceToArc2D(sb), hitTol);
    for (let k = 0; k < hits.length; k++) {
      pushSplitParam(a, splitsA, hits[k].point, tol);
      pushSplitParam(b, splitsB, hits[k].point, tol);
    }
  } else if (sa.kind === 'arc' && sb.kind === 'line') {
    const hits = intersectSegmentArc(sb.p1, sb.p2, subPieceToArc2D(sa), hitTol);
    for (let k = 0; k < hits.length; k++) {
      pushSplitParam(a, splitsA, hits[k].point, tol);
      pushSplitParam(b, splitsB, hits[k].point, tol);
    }
  } else {
    const hits = intersectArcArc(
      subPieceToArc2D(sa as Extract<SubPiece, { kind: 'arc' }>),
      subPieceToArc2D(sb as Extract<SubPiece, { kind: 'arc' }>),
      hitTol,
    );
    for (let k = 0; k < hits.length; k++) {
      pushSplitParam(a, splitsA, hits[k], tol);
      pushSplitParam(b, splitsB, hits[k], tol);
    }
  }
  // Endpoint touches (handles collinear overlapping lines, cocircular overlapping arcs, and T-junctions!)
  const touchTol = tol * 8;
  if (pointOnSubPiece(sa.p1, sb, touchTol)) pushSplitParam(b, splitsB, sa.p1, tol);
  if (pointOnSubPiece(sa.p2, sb, touchTol)) pushSplitParam(b, splitsB, sa.p2, tol);
  if (pointOnSubPiece(sb.p1, sa, touchTol)) pushSplitParam(a, splitsA, sb.p1, tol);
  if (pointOnSubPiece(sb.p2, sa, touchTol)) pushSplitParam(a, splitsA, sb.p2, tol);
}

interface GraphEdge {
  u: number;
  v: number;
  pc: SubPiece;
  startAngleTan: number;
  endAngleTan: number;
  mid: Point2D;
  used: boolean;
}

function subPieceStartTangentAngle(pc: SubPiece): number {
  if (pc.kind === 'line') return Math.atan2(pc.u.y, pc.u.x);
  return normalizeAngle(pc.startAngle + pc.dir * Math.PI * 0.5);
}

function subPieceEndTangentAngle(pc: SubPiece): number {
  if (pc.kind === 'line') return Math.atan2(pc.u.y, pc.u.x);
  return normalizeAngle(pc.endAngle + pc.dir * Math.PI * 0.5);
}

/** Simplify consecutive collinear straight segments and consecutive cocircular same-direction arcs, then convert to PolylineVertex[]. */
function chainToVertices(edges: readonly GraphEdge[], closed: boolean, snapTol: number): PolylineVertex[] {
  if (edges.length === 0) return [];
  const merged: SubPiece[] = [];

  const canMerge = (prev: SubPiece, next: SubPiece): SubPiece | null => {
    if (prev.kind === 'line' && next.kind === 'line') {
      const cross = prev.u.x * next.u.y - prev.u.y * next.u.x;
      const dot = prev.u.x * next.u.x + prev.u.y * next.u.y;
      if (Math.abs(cross) <= 1e-8 && dot > 0.999999) {
        const len = dist(prev.p1, next.p2);
        if (len <= snapTol) return null;
        return {
          kind: 'line',
          p1: prev.p1,
          p2: next.p2,
          u: { x: (next.p2.x - prev.p1.x) / len, y: (next.p2.y - prev.p1.y) / len },
          len,
          minX: Math.min(prev.p1.x, next.p2.x),
          minY: Math.min(prev.p1.y, next.p2.y),
          maxX: Math.max(prev.p1.x, next.p2.x),
          maxY: Math.max(prev.p1.y, next.p2.y),
        };
      }
      return null;
    }
    if (prev.kind === 'arc' && next.kind === 'arc') {
      if (
        prev.dir === next.dir &&
        dist(prev.c, next.c) <= snapTol * 4 &&
        Math.abs(prev.r - next.r) <= snapTol * 4 &&
        prev.sweep + next.sweep < Math.PI * 1.9
      ) {
        const totalSweep = prev.sweep + next.sweep;
        const bb = arcBBox(prev.c, prev.r, prev.startAngle, next.endAngle, prev.dir < 0, prev.p1, next.p2);
        return {
          kind: 'arc',
          c: prev.c,
          r: (prev.r + next.r) * 0.5,
          a0: prev.startAngle,
          dir: prev.dir,
          sweep: totalSweep,
          startAngle: prev.startAngle,
          endAngle: next.endAngle,
          p1: prev.p1,
          p2: next.p2,
          ...bb,
        };
      }
      return null;
    }
    return null;
  };

  for (let i = 0; i < edges.length; i++) {
    const cur = edges[i].pc;
    if (merged.length > 0) {
      const m = canMerge(merged[merged.length - 1], cur);
      if (m) {
        merged[merged.length - 1] = m;
        continue;
      }
    }
    merged.push(cur);
  }
  if (closed && merged.length > 2) {
    const wrap = canMerge(merged[merged.length - 1], merged[0]);
    if (wrap) {
      merged[0] = wrap;
      merged.pop();
    }
  }

  const out: PolylineVertex[] = [];
  for (let i = 0; i < merged.length; i++) {
    const pc = merged[i];
    if (pc.kind === 'line') {
      out.push({ x: pc.p1.x, y: pc.p1.y, bulge: 0 });
    } else if (pc.sweep > Math.PI * 1.95) {
      const half = pc.sweep * 0.5;
      const midAng = normalizeAngle(pc.startAngle + pc.dir * half);
      const midPt = polarPoint(pc.c, pc.r, midAng);
      const halfBulge = Math.tan((pc.dir * half) / 4);
      out.push({ x: pc.p1.x, y: pc.p1.y, bulge: halfBulge });
      out.push({ x: midPt.x, y: midPt.y, bulge: halfBulge });
    } else {
      const bulge = arcToBulge(pc.startAngle, pc.endAngle, pc.dir < 0);
      out.push({ x: pc.p1.x, y: pc.p1.y, bulge });
    }
  }
  if (!closed && merged.length > 0) {
    const last = merged[merged.length - 1];
    out.push({ x: last.p2.x, y: last.p2.y });
  }
  return out;
}

/**
 * Core exact signed-distance offset engine for simple open or closed polylines (straight segments + bulge arcs).
 * `signedOff > 0` offsets to the left normal of each edge; `signedOff < 0` offsets to the right normal.
 */
export function offsetPolylineSigned(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  signedOff: number,
): OffsetPolylineResult {
  const absDist = Math.abs(signedOff);
  if (!Number.isFinite(signedOff)) return { status: 'invalid', polylines: [] };
  if (absDist < EPS) {
    return {
      status: 'ok',
      polylines: [{ vertices: vertices.map((v) => ({ ...v })), closed }],
    };
  }
  const built = buildSourcePieces(vertices, closed);
  if (!built) return { status: 'invalid', polylines: [] };
  return offsetPolylineSignedFromBuilt(built, closed, signedOff);
}

function offsetPolylineSignedFromBuilt(
  built: NonNullable<ReturnType<typeof buildSourcePieces>>,
  closed: boolean,
  signedOff: number,
): OffsetPolylineResult {
  const absDist = Math.abs(signedOff);
  const { cleanVerts, pieces: srcPieces, diag, coordMag, avgSpan } = built;

  const tol = Math.min(absDist * 1e-6, Math.max(diag * 1e-10, coordMag * 1e-14, 1e-14));
  const srcGridCell = Math.max(avgSpan * 1.5, diag / 64, tol * 20, 1e-12);
  const srcGrid = new SpatialGrid(srcPieces, srcGridCell, tol * 4);

  if (hasSourceSelfIntersection(srcPieces, closed, srcGrid, tol * 10)) {
    return { status: 'self-intersecting', polylines: [] };
  }

  const origArea = closed ? polylineSignedArea(cleanVerts, true) : 0;
  if (closed && Math.abs(origArea) <= tol * tol) {
    return { status: 'invalid', polylines: [] };
  }
  // For closed CCW (origArea > 0): signedOff > 0 is inward; for closed CW (origArea < 0): signedOff < 0 is inward.
  const inward = closed ? origArea * signedOff > 0 : false;

  // Step 1: Emit raw offset elements (dropping interior collapsed fillet arcs)
  const rawEls: RawEl[] = [];
  const minArcR = Math.max(tol * 2, 1e-9);
  for (let i = 0; i < srcPieces.length; i++) {
    const pc = srcPieces[i];
    if (pc.kind === 'line') {
      const nrm = perp(pc.u);
      const delta = scale(nrm, signedOff);
      rawEls.push({
        kind: 'line',
        p: add(pc.p1, delta),
        u: pc.u,
        s: 0,
        e: pc.len,
        origLen: pc.len,
        cornerAfter: pc.p2,
      });
    } else {
      const rOff = pc.radius - pc.dir * signedOff;
      if (rOff > minArcR) {
        rawEls.push({
          kind: 'arc',
          c: pc.center,
          r: rOff,
          a0: pc.startAngle,
          dir: pc.dir,
          origSweep: pc.sweep,
          s: 0,
          e: pc.sweep,
          cornerAfter: pc.p2,
        });
      } else {
        if (!closed && (i === 0 || i === srcPieces.length - 1)) {
          return { status: 'no-room', polylines: [] };
        }
        // Collapsed interior fillet arc: drop it so adjacent edges miter cleanly
      }
    }
  }

  if (rawEls.length === 0 || (closed && rawEls.length < 2)) {
    return { status: 'no-room', polylines: [] };
  }

  // Step 2: Join adjacent raw elements analytically (inserting corner-swing arcs when line/arc corners are disjoint)
  const joinTol = Math.max(tol * 20, absDist * 1e-7);
  const joinedEls: RawEl[] = [];
  const rawCount = rawEls.length;
  const pairCount = closed ? rawCount : rawCount - 1;
  // First push all raw elements and track optional swing arcs inserted after index i
  const swingAfter: Array<RawEl | null> = new Array(rawCount).fill(null);

  const pickJoinPoint = (a: RawEl, b: RawEl, refPt: Point2D, preferInRange: boolean): Point2D | null => {
    const hits = intersectRawInfinite(a, b, tol * 4);
    if (hits.length === 0) return null;
    if (hits.length === 1) return hits[0];
    const epsA = elParamTol(a, tol * 10);
    const epsB = elParamTol(b, tol * 10);
    if (preferInRange) {
      let best: Point2D | null = null;
      let bestD = Infinity;
      for (const h of hits) {
        const ta = elParam(a, h);
        const tb = elParam(b, h);
        if (ta >= a.s - epsA && ta <= a.e + epsA && tb >= b.s - epsB && tb <= b.e + epsB) {
          const dd = dist(h, refPt);
          if (dd < bestD) {
            bestD = dd;
            best = h;
          }
        }
      }
      if (best) return best;
    }
    let bestFwd: Point2D | null = null;
    let bestFwdD = Infinity;
    for (const h of hits) {
      const ta = elParam(a, h);
      const tb = elParam(b, h);
      if (ta > a.s - epsA && tb < b.e + epsB) {
        const dd = dist(h, refPt);
        if (dd < bestFwdD) {
          bestFwdD = dd;
          bestFwd = h;
        }
      }
    }
    if (bestFwd) return bestFwd;
    return hits.reduce((p, q) => (dist(q, refPt) < dist(p, refPt) ? q : p));
  };

  for (let i = 0; i < pairCount; i++) {
    const a = rawEls[i];
    const b = rawEls[(i + 1) % rawCount];
    const endA = elAt(a, a.e);
    const startB = elAt(b, b.s);
    if (dist(endA, startB) <= joinTol) continue;
    const hint = { x: (endA.x + startB.x) * 0.5, y: (endA.y + startB.y) * 0.5 };
    if (a.kind === 'line' && b.kind === 'line') {
      const hit = pickJoinPoint(a, b, hint, true);
      if (hit) {
        a.e = elParam(a, hit);
        b.s = elParam(b, hit);
      }
      // Collinear same-direction or anti-parallel (after collapsed 180° arc): leave endpoints cleanly as-is
    } else {
      const hit = pickJoinPoint(a, b, hint, true);
      if (hit) {
        a.e = elParam(a, hit);
        b.s = elParam(b, hit);
      } else {
        // Disjoint diverging line-arc or arc-arc corner: insert exact radius-|d| corner-swing arc about cornerAfter
        const cornerV = a.cornerAfter;
        const rA = dist(cornerV, endA);
        const rB = dist(cornerV, startB);
        if (Math.abs(rA - absDist) <= Math.max(absDist * 1e-3, tol * 100) && Math.abs(rB - absDist) <= Math.max(absDist * 1e-3, tol * 100)) {
          const aStart = angleBetweenPoints(cornerV, endA);
          const aEnd = angleBetweenPoints(cornerV, startB);
          const delta = normalizeAngleSigned(aEnd - aStart);
          if (Math.abs(delta) > 1e-7) {
            const swingDir: 1 | -1 = delta >= 0 ? 1 : -1;
            const swingSweep = Math.abs(delta);
            swingAfter[i] = {
              kind: 'arc',
              c: cornerV,
              r: absDist,
              a0: aStart,
              dir: swingDir,
              origSweep: swingSweep,
              s: 0,
              e: swingSweep,
              cornerAfter: cornerV,
            };
          }
        }
      }
    }
  }

  for (let i = 0; i < rawCount; i++) {
    joinedEls.push(rawEls[i]);
    if (swingAfter[i]) joinedEls.push(swingAfter[i]!);
  }

  // Step 3: Local iterative collapse of inverted elements (e.g. small corner chamfers/fillets),
  // rejoining non-parallel neighbors when possible, without aborting on parallel opposite walls of a closing notch.
  const m = joinedEls.length;
  const prev = Array.from({ length: m }, (_, i) => (closed ? (i - 1 + m) % m : i - 1));
  const next = Array.from({ length: m }, (_, i) => (closed ? (i + 1) % m : i + 1 < m ? i + 1 : -1));
  const alive = new Array<boolean>(m).fill(true);
  let active = m;

  for (let guard = 0; guard < 2 * m + 4; guard++) {
    let worst = -1;
    let worstExt = -tol * 4;
    for (let i = 0; i < m; i++) {
      if (!alive[i]) continue;
      const ext = elExtent(joinedEls[i]);
      if (ext < worstExt) {
        worstExt = ext;
        worst = i;
      }
    }
    if (worst < 0) break;
    alive[worst] = false;
    active--;
    if (active === 0) return { status: 'no-room', polylines: [] };
    const p = prev[worst];
    const q = next[worst];
    if (p >= 0 && q >= 0 && p !== q && alive[p] && alive[q]) {
      next[p] = q;
      prev[q] = p;
      const elP = joinedEls[p];
      const elQ = joinedEls[q];
      const mid = elAt(joinedEls[worst], (joinedEls[worst].s + joinedEls[worst].e) * 0.5);
      // Only locally rejoin if the two neighbors are not parallel opposite lines
      const isAntiParallelLines =
        elP.kind === 'line' &&
        elQ.kind === 'line' &&
        Math.abs(elP.u.x * elQ.u.y - elP.u.y * elQ.u.x) <= 1e-9 &&
        elP.u.x * elQ.u.x + elP.u.y * elQ.u.y < 0;
      if (!isAntiParallelLines) {
        const hit = pickJoinPoint(elP, elQ, mid, false);
        if (hit) {
          elP.e = elParam(elP, hit);
          elQ.s = elParam(elQ, hit);
        }
      }
    } else {
      if (p >= 0) next[p] = -1;
      if (q >= 0) prev[q] = -1;
    }
  }

  // Collect surviving positive-extent raw elements (splitting >350° arcs so every arc stays well-conditioned)
  const validEls: RawEl[] = [];
  for (let i = 0; i < m; i++) {
    if (!alive[i]) continue;
    const el = joinedEls[i];
    if (elExtent(el) <= tol * 4) continue;
    if (el.kind === 'arc' && el.e - el.s > Math.PI * 1.9) {
      const half = (el.e - el.s) * 0.5;
      validEls.push({ ...el, e: el.s + half });
      validEls.push({ ...el, s: el.s + half });
    } else {
      validEls.push(el);
    }
  }
  if (validEls.length === 0) return { status: 'no-room', polylines: [] };

  // Step 4: Global planar arrangement — split all surviving raw elements at mutual intersections & touches
  const validSubs: SubPiece[] = [];
  const validElList: RawEl[] = [];
  let rawSpanSum = 0;
  let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
  for (let i = 0; i < validEls.length; i++) {
    const sp = elToSubPiece(validEls[i]);
    if (!sp) continue;
    validEls[i] = validEls[i];
    validElList.push(validEls[i]);
    validSubs.push(sp);
    rawSpanSum += Math.hypot(sp.maxX - sp.minX, sp.maxY - sp.minY);
    if (sp.minX < rMinX) rMinX = sp.minX;
    if (sp.maxX > rMaxX) rMaxX = sp.maxX;
    if (sp.minY < rMinY) rMinY = sp.minY;
    if (sp.maxY > rMaxY) rMaxY = sp.maxY;
  }
  const vn = validElList.length;
  if (vn === 0) return { status: 'no-room', polylines: [] };

  const rawDiag = Math.hypot(rMaxX - rMinX, rMaxY - rMinY);
  const rawCell = Math.max((rawSpanSum / vn) * 1.5, rawDiag / 64, tol * 20, 1e-12);
  const rawGrid = new SpatialGrid(validSubs, rawCell, tol * 10);
  const splits: number[][] = validElList.map((el) => [el.s, el.e]);
  const rawStamp = new Int32Array(vn).fill(-1);

  for (let i = 0; i < vn; i++) {
    const sa = validSubs[i];
    rawGrid.query(sa.minX - tol * 10, sa.minY - tol * 10, sa.maxX + tol * 10, sa.maxY + tol * 10, rawStamp, i, (j) => {
      if (j <= i) return;
      splitPair(validElList[i], sa, splits[i], validElList[j], validSubs[j], splits[j], tol);
    });
  }

  // Step 5: Filter atomic sub-pieces by exact analytic clearance >= absDist - clearanceTol from ALL source pieces
  const clearanceCell = Math.max(absDist * 1.05, avgSpan * 2, diag / 64, 1e-12);
  const srcClearGrid = new SpatialGrid(srcPieces, clearanceCell, 0);
  const clearanceTol = Math.max(absDist * 1e-5, tol * 20);
  const minClearance = absDist - clearanceTol;
  const clearStamp = new Int32Array(srcPieces.length).fill(-1);
  let clearStampSeq = 0;

  const keptSubs: SubPiece[] = [];
  for (let i = 0; i < vn; i++) {
    const el = validElList[i];
    const ptsT = splits[i];
    ptsT.sort((x, y) => x - y);
    const pTol = elParamTol(el, tol * 4);
    let prevT = ptsT[0];
    for (let k = 1; k < ptsT.length; k++) {
      const curT = ptsT[k];
      if (curT - prevT <= pTol) continue;
      const subEl: RawEl = el.kind === 'line' ? { ...el, s: prevT, e: curT } : { ...el, s: prevT, e: curT };
      prevT = curT;
      const sp = elToSubPiece(subEl);
      if (!sp || subPieceLength(sp) <= tol * 4) continue;
      clearStampSeq++;
      const violated = srcClearGrid.query(
        sp.minX - absDist,
        sp.minY - absDist,
        sp.maxX + absDist,
        sp.maxY + absDist,
        clearStamp,
        clearStampSeq,
        (srcIdx) => {
          const srcPc = srcPieces[srcIdx];
          if (
            srcPc.maxX + absDist < sp.minX ||
            srcPc.minX - absDist > sp.maxX ||
            srcPc.maxY + absDist < sp.minY ||
            srcPc.minY - absDist > sp.maxY
          ) {
            return false;
          }
          return subPieceCloserThanSrc(sp, srcPc, minClearance, tol * 2);
        },
      );
      if (!violated) {
        keptSubs.push(sp);
      }
    }
  }

  if (keptSubs.length === 0) return { status: 'no-room', polylines: [] };

  // Step 6: Pool vertices, deduplicate identical overlapping edges, cancel exact opposite edges (2*d exact pinch)
  const snapTol = Math.min(absDist * 1e-4, Math.max(tol * 40, diag * 1e-8, 1e-11));
  const pool = new VertexPool(snapTol);
  const rawEdges: GraphEdge[] = [];
  for (let i = 0; i < keptSubs.length; i++) {
    const sp = keptSubs[i];
    const u = pool.id(sp.p1);
    const v = pool.id(sp.p2);
    if (u === v && (sp.kind === 'line' || sp.sweep < Math.PI)) continue;
    rawEdges.push({
      u,
      v,
      pc: sp,
      startAngleTan: subPieceStartTangentAngle(sp),
      endAngleTan: subPieceEndTangentAngle(sp),
      mid: subPieceMidpoint(sp),
      used: false,
    });
  }

  // Deduplicate co-directed overlaps & cancel opposite overlapping slits (exact width == 2*d)
  const pairBuckets = new Map<string, GraphEdge[]>();
  for (let i = 0; i < rawEdges.length; i++) {
    const e = rawEdges[i];
    const lo = Math.min(e.u, e.v);
    const hi = Math.max(e.u, e.v);
    const key = `${lo},${hi}`;
    let arr = pairBuckets.get(key);
    if (!arr) {
      arr = [];
      pairBuckets.set(key, arr);
    }
    arr.push(e);
  }

  const edges: GraphEdge[] = [];
  const midTol = snapTol * 8;
  for (const bucket of pairBuckets.values()) {
    const aliveB = new Array<boolean>(bucket.length).fill(true);
    for (let i = 0; i < bucket.length; i++) {
      if (!aliveB[i]) continue;
      const ei = bucket[i];
      for (let j = i + 1; j < bucket.length; j++) {
        if (!aliveB[j]) continue;
        const ej = bucket[j];
        if (ei.pc.kind !== ej.pc.kind) continue;
        if (dist(ei.mid, ej.mid) > midTol) continue;
        if (ei.u === ej.u && ei.v === ej.v) {
          // Exact duplicate overlapping co-directed sub-edge -> keep only one
          aliveB[j] = false;
        } else if (ei.u === ej.v && ei.v === ej.u) {
          // Exact opposite overlapping slit (neck width == 2*d) -> cancel both
          aliveB[i] = false;
          aliveB[j] = false;
          break;
        }
      }
    }
    for (let i = 0; i < bucket.length; i++) {
      if (aliveB[i]) edges.push(bucket[i]);
    }
  }

  if (edges.length === 0) return { status: 'no-room', polylines: [] };

  // Build adjacency lists
  const numVerts = pool.pts.length;
  const outAdj: number[][] = Array.from({ length: numVerts }, () => []);
  const inDeg = new Int32Array(numVerts);
  const outDeg = new Int32Array(numVerts);
  const edgeAlive = new Array<boolean>(edges.length).fill(true);

  for (let i = 0; i < edges.length; i++) {
    outAdj[edges[i].u].push(i);
    outDeg[edges[i].u]++;
    inDeg[edges[i].v]++;
  }

  // For closed source polylines, keep only edges inside Strongly Connected Components (Tarjan's SCC, iterative O(V+E)).
  // This removes both dangling spurs AND one-way bridge edges between separated lobes (e.g. deep V-notch miter splits).
  if (closed) {
    const disc = new Int32Array(numVerts).fill(-1);
    const low = new Int32Array(numVerts);
    const onStack = new Uint8Array(numVerts);
    const sccId = new Int32Array(numVerts).fill(-1);
    const tarjanStack: number[] = [];
    let timer = 0;
    let sccCount = 0;

    // Iterative Tarjan DFS so 2000+ vertex shapes never risk call-stack overflow
    const dfsV: number[] = [];
    const dfsIdx: number[] = [];
    for (let root = 0; root < numVerts; root++) {
      if (disc[root] !== -1 || outAdj[root].length === 0) continue;
      disc[root] = low[root] = timer++;
      tarjanStack.push(root);
      onStack[root] = 1;
      dfsV.push(root);
      dfsIdx.push(0);

      while (dfsV.length > 0) {
        const top = dfsV.length - 1;
        const u = dfsV[top];
        const adj = outAdj[u];
        const k = dfsIdx[top];
        if (k < adj.length) {
          dfsIdx[top] = k + 1;
          const ei = adj[k];
          if (!edgeAlive[ei]) continue;
          const v = edges[ei].v;
          if (disc[v] === -1) {
            disc[v] = low[v] = timer++;
            tarjanStack.push(v);
            onStack[v] = 1;
            dfsV.push(v);
            dfsIdx.push(0);
          } else if (onStack[v]) {
            if (disc[v] < low[u]) low[u] = disc[v];
          }
        } else {
          dfsV.pop();
          dfsIdx.pop();
          if (low[u] === disc[u]) {
            while (tarjanStack.length > 0) {
              const w = tarjanStack.pop()!;
              onStack[w] = 0;
              sccId[w] = sccCount;
              if (w === u) break;
            }
            sccCount++;
          }
          if (dfsV.length > 0) {
            const parent = dfsV[dfsV.length - 1];
            if (low[u] < low[parent]) low[parent] = low[u];
          }
        }
      }
    }

    for (let i = 0; i < edges.length; i++) {
      if (!edgeAlive[i]) continue;
      const e = edges[i];
      if (sccId[e.u] < 0 || sccId[e.u] !== sccId[e.v]) {
        edgeAlive[i] = false;
        outDeg[e.u]--;
        inDeg[e.v]--;
      }
    }
  }

  // Pick next outgoing edge at vertex `v` arriving with tangent `inTan`:
  // When signedOff > 0 (valid region on LEFT of directed edges), pick LEFTMOST turn.
  // When signedOff < 0 (valid region on RIGHT of directed edges), pick RIGHTMOST turn.
  const pickNextEdge = (v: number, inTan: number): number => {
    const cands = outAdj[v];
    let best = -1;
    let bestScore = Infinity;
    const backAng = normalizeAngle(inTan + Math.PI);
    for (let k = 0; k < cands.length; k++) {
      const ei = cands[k];
      if (!edgeAlive[ei] || edges[ei].used) continue;
      const outTan = edges[ei].startAngleTan;
      // Angle swept from incoming reverse ray `backAng` to `outTan`:
      // CCW sweep in (0, 2π] -> smallest is RIGHTMOST turn; CW sweep in (0, 2π] -> smallest is LEFTMOST turn!
      let score = signedOff > 0 ? arcSweepCCW(outTan, backAng) : arcSweepCCW(backAng, outTan);
      if (score <= 1e-9) score = TWO_PI;
      if (score < bestScore) {
        bestScore = score;
        best = ei;
      }
    }
    return best;
  };

  const results: Array<{ part: OffsetPolylinePart; sortArea: number }> = [];
  const minArea = Math.max(tol * tol * 100, 1e-12);

  // Step 7a: For open sources, trace open chains first (starting from vertices with outDeg > inDeg)
  if (!closed) {
    for (let startV = 0; startV < numVerts; startV++) {
      while (outDeg[startV] > inDeg[startV]) {
        const firstEdge = outAdj[startV].find((ei) => edgeAlive[ei] && !edges[ei].used);
        if (firstEdge === undefined) break;
        const chain: GraphEdge[] = [];
        let curEi = firstEdge;
        while (curEi >= 0) {
          const e = edges[curEi];
          e.used = true;
          outDeg[e.u]--;
          inDeg[e.v]--;
          chain.push(e);
          curEi = pickNextEdge(e.v, e.endAngleTan);
        }
        if (chain.length > 0) {
          const isLoop = chain[0].u === chain[chain.length - 1].v;
          const verts = chainToVertices(chain, isLoop, snapTol);
          if (verts.length >= 2) {
            const area = isLoop ? Math.abs(polylineSignedArea(verts, true)) : 0;
            if (!isLoop || area > minArea) {
              results.push({ part: { vertices: verts, closed: isLoop }, sortArea: area });
            }
          }
        }
      }
    }
  }

  // Step 7b: Trace all remaining closed cycles
  for (let startEi = 0; startEi < edges.length; startEi++) {
    if (!edgeAlive[startEi] || edges[startEi].used) continue;
    const chain: GraphEdge[] = [];
    let curEi = startEi;
    const startV = edges[startEi].u;
    let closedCycle = false;
    while (curEi >= 0) {
      const e = edges[curEi];
      e.used = true;
      chain.push(e);
      if (e.v === startV) {
        closedCycle = true;
        break;
      }
      curEi = pickNextEdge(e.v, e.endAngleTan);
    }
    if (!closedCycle || chain.length === 0) continue;
    const verts = chainToVertices(chain, true, snapTol);
    const hasArc = verts.some((v) => Math.abs(v.bulge ?? 0) >= 1e-7);
    if (verts.length < (hasArc ? 2 : 3)) continue;
    const loopArea = polylineSignedArea(verts, true);
    if (Math.abs(loopArea) <= minArea) continue;

    if (closed) {
      // Pick midpoint of longest edge in this cycle for exact point-in-source-polygon check
      let bestEdge = chain[0];
      let bestLen = subPieceLength(bestEdge.pc);
      for (let k = 1; k < chain.length; k++) {
        const l = subPieceLength(chain[k].pc);
        if (l > bestLen) {
          bestLen = l;
          bestEdge = chain[k];
        }
      }
      if (pointInBulgePolyline(bestEdge.mid, cleanVerts) !== inward) continue;
      if (inward && origArea * loopArea <= 0) continue;
    }

    results.push({ part: { vertices: verts, closed: true }, sortArea: Math.abs(loopArea) });
  }

  if (results.length === 0) return { status: 'no-room', polylines: [] };

  // Deterministic ordering: open chains first (if any), then closed loops largest-area first
  results.sort((a, b) => {
    if (a.part.closed !== b.part.closed) return a.part.closed ? 1 : -1;
    return b.sortArea - a.sortArea;
  });

  return { status: 'ok', polylines: results.map((r) => r.part) };
}

/**
 * Exact parallel offset of an open or closed polyline (lines + bulge arcs), supporting narrow-neck
 * splitting, notch closure, self-intersection trimming, and source self-intersection rejection.
 */
export function offsetPolylineDetailed(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  distance: number,
  sidePoint: Point2D,
): OffsetPolylineResult {
  if (vertices.length < 2 || !Number.isFinite(distance)) {
    return { status: 'invalid', polylines: [] };
  }
  const absDist = Math.abs(distance);
  if (absDist < EPS) {
    return {
      status: 'ok',
      polylines: [{ vertices: vertices.map((v) => ({ ...v })), closed }],
    };
  }

  const built = buildSourcePieces(vertices, closed);
  if (!built) return { status: 'invalid', polylines: [] };
  const { cleanVerts, pieces, diag, coordMag } = built;
  const tol = Math.min(absDist * 1e-6, Math.max(diag * 1e-10, coordMag * 1e-14, 1e-14));

  let signedOff: number;
  if (closed) {
    const origArea = polylineSignedArea(cleanVerts, true);
    if (Math.abs(origArea) <= tol * tol) {
      // Check if it's self-intersecting (like a zero-area bowtie) before declaring invalid!
      const srcGrid = new SpatialGrid(pieces, Math.max(built.avgSpan * 1.5, diag / 64, tol * 20, 1e-12), tol * 4);
      if (hasSourceSelfIntersection(pieces, true, srcGrid, tol * 10)) {
        return { status: 'self-intersecting', polylines: [] };
      }
      return { status: 'invalid', polylines: [] };
    }
    const closest = closestPieceSign(pieces, sidePoint, tol);
    const inward = closest.bestDist > tol * 20 ? pointInBulgePolyline(sidePoint, cleanVerts) : origArea * closest.sign > 0;
    signedOff = (inward ? (origArea > 0 ? 1 : -1) : origArea > 0 ? -1 : 1) * absDist;
  } else {
    const closest = closestPieceSign(pieces, sidePoint, tol);
    signedOff = closest.sign * absDist;
  }

  return offsetPolylineSignedFromBuilt(built, closed, signedOff);
}
