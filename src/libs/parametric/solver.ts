import type {
  ArcEntity, CadDocument, CadEntity, CircleEntity, GeometricConstraintKind, ParametricConstraint, SplineEntity,
} from '../core/types';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { createId, mirrorEntity, rotateEntity, translateEntity } from '../core/entityOps';
import {
  add, angleOf, arcEndpoints, arcSweepCCW, bulgeToArc, closestPointOnSegment, DEG2RAD, dist, dot, isAngleOnArc, len,
  midpoint, normalizeAngleSigned, polarPoint, pt, RAD2DEG, scale, sub, type Point2D,
} from '../geom/index';
import { evalParamExpr, resolveParameters } from './expressions';
import { paramMsg } from './parametricText';
import { syncAssociativeDimensions, syncAssociativeHatches } from './associative';
import { bulgeRadiusPerChord, polylineSegmentBulge, polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';

export interface SolveResult {
  doc: CadDocument;
  converged: boolean;
  iterations: number;
  maxError: number;
  satisfiedCount: number;
  totalCount: number;
}

type Round = CircleEntity | ArcEntity;
const round = (e: CadEntity): e is Round => e.type === 'circle' || e.type === 'arc';
const unit = (v: Point2D) => len(v) ? scale(v, 1 / len(v)) : pt(1, 0);
const origin = pt(0, 0);
const direction = (angle: number) => pt(Math.cos(angle), Math.sin(angle));
const parallelTurn = (angle: number) => 0.5 * Math.atan2(Math.sin(2 * angle), Math.cos(2 * angle));

// A polyline index addresses a vertex. On arcs 0/1/2 address start/end/center.
// Spline endpoint indices follow the same 0=start, 1=end convention as lines.
function point(e: CadEntity, index: number): Point2D | undefined {
  switch (e.type) {
    case 'line': return [e.p1, e.p2][index];
    case 'polyline': return e.vertices[index];
    case 'spline': return [e.points[0], e.points.at(-1)][index];
    case 'circle':
    case 'ellipse': return index === 2 ? e.center : undefined;
    case 'arc':
      if (index === 2) return e.center;
      return [arcEndpoints(e).start, arcEndpoints(e).end][index];
    case 'point': return index === 0 ? e.position : undefined;
  }
}

function indices(e: CadEntity, includeCenter = true): number[] {
  switch (e.type) {
    case 'circle':
    case 'ellipse': return includeCenter ? [2] : [];
    case 'arc': return includeCenter ? [0, 1, 2] : [0, 1];
    case 'polyline': return e.vertices.map((_, i) => i);
    case 'line': case 'spline': return [0, 1];
    case 'point': return [0];
    default: return [];
  }
}

function withPoint(e: CadEntity, index: number, p: Point2D): CadEntity {
  switch (e.type) {
    case 'line': return index === 0 ? { ...e, p1: p } : { ...e, p2: p };
    case 'polyline': return { ...e, vertices: e.vertices.map((v, i) => i === index ? { ...v, ...p } : v) };
    case 'spline': return { ...e, points: e.points.map((v, i) => i === (index === 0 ? 0 : e.points.length - 1) ? p : v) };
    case 'point': return { ...e, position: p };
    case 'circle':
    case 'ellipse': return { ...e, center: p };
    case 'arc': {
      if (index === 2) return { ...e, center: p };
      // Translate the whole arc when attaching an endpoint so its radius and sweep survive.
      const delta = sub(p, point(e, index)!);
      return { ...e, center: add(e.center, delta) };
    }
    default: return e;
  }
}

interface Edge { i: number; j: number; p: Point2D; q: Point2D; angle: number; length: number }
function edge(e: CadEntity, start = 0, end?: number): Edge | undefined {
  if (e.type !== 'line' && e.type !== 'polyline') return;
  const i = e.type === 'line' ? 0 : start;
  let j = end ?? i + 1;
  if (e.type === 'polyline' && e.closed && j === e.vertices.length) j = 0;
  const p = point(e, i), q = point(e, j);
  if (p && q && i !== j) return { i, j, p, q, angle: angleOf(sub(q, p)), length: dist(p, q) };
}

/** Resolve the ordered points of a single-entity distance or alignment rule. */
export function resolveSingleConstraintPointPair(
  entity: CadEntity,
  start?: number,
  end?: number,
  segment: Pick<Edge, 'i' | 'j'> | null = edge(entity, start, end) ?? null,
): [number, number] | undefined {
  if (segment) return [segment.i, segment.j];
  const i = start ?? 0;
  const j = end ?? 1;
  if (i !== j && point(entity, i) && point(entity, j)) return [i, j];
}

function withEdge(e: CadEntity, s: Edge, p: Point2D, q: Point2D) {
  return withPoint(withPoint(e, s.i, p), s.j, q);
}

type Centered = CircleEntity | ArcEntity | Extract<CadEntity, { type: 'ellipse' }>;
const centered = (e: CadEntity): e is Centered => e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse';

function centroid(e: CadEntity): Point2D | undefined {
  if (centered(e)) return e.center;
  const pts = indices(e).map(i => point(e, i)).filter((p): p is Point2D => !!p);
  if (pts.length) return scale(pts.reduce(add, origin), 1 / pts.length);
}

function nthElement(
  order: Int32Array,
  coords: Float64Array,
  lo: number,
  hi: number,
  target: number,
): void {
  // Iterative 3-way quickselect so duplicate coordinates never degrade to O(n^2).
  let left = lo;
  let right = hi - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    const a = coords[order[left]];
    const b = coords[order[mid]];
    const c = coords[order[right]];
    const pivot = a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b;
    let lt = left;
    let i = left;
    let gt = right;
    while (i <= gt) {
      const v = coords[order[i]];
      if (v < pivot) {
        const tmp = order[lt];
        order[lt] = order[i];
        order[i] = tmp;
        lt++;
        i++;
      } else if (v > pivot) {
        const tmp = order[i];
        order[i] = order[gt];
        order[gt] = tmp;
        gt--;
      } else {
        i++;
      }
    }
    if (target < lt) right = lt - 1;
    else if (target > gt) left = gt + 1;
    else return;
  }
}

interface PointTree2D {
  px: Float64Array;
  py: Float64Array;
  pIdx: Int32Array;
  order: Int32Array;
  minX: Float64Array;
  maxX: Float64Array;
  minY: Float64Array;
  maxY: Float64Array;
  cx: Float64Array;
  cy: Float64Array;
  rad: Float64Array;
  minIdx: Int32Array;
  left: Int32Array;
  right: Int32Array;
  start: Int32Array;
  end: Int32Array;
  root: number;
}

function buildPointTree2D(px: Float64Array, py: Float64Array, pIdx: Int32Array, count: number): PointTree2D {
  const order = new Int32Array(count);
  for (let k = 0; k < count; k++) order[k] = k;

  const LEAF = 16;
  const maxNodes = Math.ceil(count / 2) + 8;
  const minX = new Float64Array(maxNodes);
  const maxX = new Float64Array(maxNodes);
  const minY = new Float64Array(maxNodes);
  const maxY = new Float64Array(maxNodes);
  const cx = new Float64Array(maxNodes);
  const cy = new Float64Array(maxNodes);
  const rad = new Float64Array(maxNodes);
  const minIdx = new Int32Array(maxNodes);
  const left = new Int32Array(maxNodes);
  const right = new Int32Array(maxNodes);
  const start = new Int32Array(maxNodes);
  const end = new Int32Array(maxNodes);
  let nodeCount = 0;

  const buildNode = (lo: number, hi: number): number => {
    const u = nodeCount++;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    let mIdx = 0x7fffffff;
    for (let k = lo; k < hi; k++) {
      const idx = order[k];
      const x = px[idx];
      const y = py[idx];
      const orig = pIdx[idx];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (orig < mIdx) mIdx = orig;
    }
    const midX = (x0 + x1) * 0.5;
    const midY = (y0 + y1) * 0.5;
    let maxR = 0;
    for (let k = lo; k < hi; k++) {
      const idx = order[k];
      const r = Math.hypot(px[idx] - midX, py[idx] - midY);
      if (r > maxR) maxR = r;
    }
    minX[u] = x0;
    maxX[u] = x1;
    minY[u] = y0;
    maxY[u] = y1;
    cx[u] = midX;
    cy[u] = midY;
    // Relative + subnormal safety pad ensures dist(p, center) <= rad[u] even at Number.MIN_VALUE scale.
    rad[u] = maxR === 0 ? 0 : maxR * (1 + 1e-14) + 4 * Number.MIN_VALUE;
    minIdx[u] = mIdx;

    const span = hi - lo;
    if (x1 === x0 && y1 === y0) {
      // Identical coordinates: at most the 2 smallest original indices can ever win (even when sameId skips 1).
      let firstPos = lo;
      for (let k = lo + 1; k < hi; k++) {
        if (pIdx[order[k]] < pIdx[order[firstPos]]) firstPos = k;
      }
      const t0 = order[lo];
      order[lo] = order[firstPos];
      order[firstPos] = t0;
      if (span > 1) {
        let secondPos = lo + 1;
        for (let k = lo + 2; k < hi; k++) {
          if (pIdx[order[k]] < pIdx[order[secondPos]]) secondPos = k;
        }
        const t1 = order[lo + 1];
        order[lo + 1] = order[secondPos];
        order[secondPos] = t1;
      }
      left[u] = -1;
      right[u] = -1;
      start[u] = lo;
      end[u] = Math.min(hi, lo + 2);
      return u;
    }
    if (span <= LEAF) {
      left[u] = -1;
      right[u] = -1;
      start[u] = lo;
      end[u] = hi;
      return u;
    }
    const mid = (lo + hi) >>> 1;
    nthElement(order, x1 - x0 >= y1 - y0 ? px : py, lo, hi, mid);
    left[u] = buildNode(lo, mid);
    right[u] = buildNode(mid, hi);
    return u;
  };

  const root = buildNode(0, count);
  return { px, py, pIdx, order, minX, maxX, minY, maxY, cx, cy, rad, minIdx, left, right, start, end, root };
}

function closestIndices(
  a: CadEntity,
  b: CadEntity,
  selected: number[],
  centers: boolean,
  excludeA?: number,
  excludeB?: number,
) {
  const rawIList = selected[0] === undefined ? indices(a, centers) : [selected[0]];
  const rawJList = selected[1] === undefined ? indices(b, centers) : [selected[1]];
  const iList = excludeA !== undefined ? rawIList.filter((i) => i !== excludeA) : rawIList;
  const jList = excludeB !== undefined ? rawJList.filter((j) => j !== excludeB) : rawJList;
  const sameId = a.id === b.id;

  // Dual-tree 2D KD-tree + bounding-ball nearest-pair search for large unindexed entities.
  // Handles all 2D layouts (horizontal, vertical, parallel, concentric rings r=1e-8 vs r=1, random)
  // with exact lower-bound pruning and exact (i, j) index-order tie-breaking.
  if (iList.length * jList.length > 4096 && iList.length >= 16 && jList.length >= 16) {
    const pxB = new Float64Array(jList.length);
    const pyB = new Float64Array(jList.length);
    const idxB = new Int32Array(jList.length);
    let m = 0;
    let maxAbs = 0;
    let hasNonFinite = false;
    for (let k = 0; k < jList.length; k++) {
      const j = jList[k];
      const q = point(b, j);
      if (!q) continue;
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) {
        hasNonFinite = true;
        break;
      }
      pxB[m] = q.x;
      pyB[m] = q.y;
      idxB[m] = j;
      const ax = Math.abs(q.x);
      const ay = Math.abs(q.y);
      if (ax > maxAbs) maxAbs = ax;
      if (ay > maxAbs) maxAbs = ay;
      m++;
    }

    const pxA = new Float64Array(iList.length);
    const pyA = new Float64Array(iList.length);
    const idxA = new Int32Array(iList.length);
    let n = 0;
    if (!hasNonFinite) {
      for (let k = 0; k < iList.length; k++) {
        const i = iList[k];
        const p = point(a, i);
        if (!p) continue;
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          hasNonFinite = true;
          break;
        }
        pxA[n] = p.x;
        pyA[n] = p.y;
        idxA[n] = i;
        const ax = Math.abs(p.x);
        const ay = Math.abs(p.y);
        if (ax > maxAbs) maxAbs = ax;
        if (ay > maxAbs) maxAbs = ay;
        n++;
      }
    }

    if (!hasNonFinite && m >= 16 && n >= 16 && maxAbs < 1e300) {
      const treeA = buildPointTree2D(pxA, pyA, idxA, n);
      const treeB = buildPointTree2D(pxB, pyB, idxB, m);

      let bestDist = Infinity;
      let bestD2Guard = Infinity;
      let useD2Filter = false;
      let bestI = 0x7fffffff;
      let bestJ = 0x7fffffff;

      const updateBest = (d: number, ci: number, cj: number): void => {
        if (d < bestDist || (d === bestDist && (ci < bestI || (ci === bestI && cj < bestJ)))) {
          bestDist = d;
          bestI = ci;
          bestJ = cj;
          if (d >= 1e-140 && d <= 1e140) {
            bestD2Guard = d * d * (1 + 1e-13);
            useD2Filter = true;
          } else {
            bestD2Guard = Infinity;
            useD2Filter = false;
          }
        }
      };

      const pairLowerDist = (uA: number, uB: number): number => {
        const ddx =
          treeA.maxX[uA] < treeB.minX[uB]
            ? treeB.minX[uB] - treeA.maxX[uA]
            : treeB.maxX[uB] < treeA.minX[uA]
              ? treeA.minX[uA] - treeB.maxX[uB]
              : 0;
        const ddy =
          treeA.maxY[uA] < treeB.minY[uB]
            ? treeB.minY[uB] - treeA.maxY[uA]
            : treeB.maxY[uB] < treeA.minY[uA]
              ? treeA.minY[uA] - treeB.maxY[uB]
              : 0;
        const boxD =
          ddx === 0 ? ddy : ddy === 0 ? ddx : Math.max(0, Math.hypot(ddx, ddy) * (1 - 2e-15) - 2 * Number.MIN_VALUE);
        const cd = Math.hypot(treeA.cx[uA] - treeB.cx[uB], treeA.cy[uA] - treeB.cy[uB]);
        const ballGap = cd - treeA.rad[uA] - treeB.rad[uB] - 2e-15 * cd - 4 * Number.MIN_VALUE;
        return ballGap > boxD ? ballGap : boxD;
      };

      const pointNodeLowerDist = (t: PointTree2D, u: number, qx: number, qy: number): number => {
        const ddx = qx < t.minX[u] ? t.minX[u] - qx : qx > t.maxX[u] ? qx - t.maxX[u] : 0;
        const ddy = qy < t.minY[u] ? t.minY[u] - qy : qy > t.maxY[u] ? qy - t.maxY[u] : 0;
        const boxD =
          ddx === 0 ? ddy : ddy === 0 ? ddx : Math.max(0, Math.hypot(ddx, ddy) * (1 - 2e-15) - 2 * Number.MIN_VALUE);
        const cd = Math.hypot(qx - t.cx[u], qy - t.cy[u]);
        const ballGap = cd - t.rad[u] - 2e-15 * cd - 4 * Number.MIN_VALUE;
        return ballGap > boxD ? ballGap : boxD;
      };

      const canBeatNodePair = (lbD: number, minI: number, minJ: number): boolean =>
        lbD < bestDist || (lbD === bestDist && (minI < bestI || (minI === bestI && minJ < bestJ)));

      const ptStack = new Int32Array(64);
      const queryPointAgainstTree = (
        qx: number,
        qy: number,
        qOrig: number,
        qIsA: boolean,
        t: PointTree2D,
        rootU: number,
      ): void => {
        const lbRoot = pointNodeLowerDist(t, rootU, qx, qy);
        if (!canBeatNodePair(lbRoot, qIsA ? qOrig : t.minIdx[rootU], qIsA ? t.minIdx[rootU] : qOrig)) return;
        let sp = 0;
        ptStack[sp++] = rootU;
        while (sp > 0) {
          const u = ptStack[--sp];
          const lb = pointNodeLowerDist(t, u, qx, qy);
          if (!canBeatNodePair(lb, qIsA ? qOrig : t.minIdx[u], qIsA ? t.minIdx[u] : qOrig)) continue;
          const l = t.left[u];
          if (l === -1) {
            const e = t.end[u];
            for (let k = t.start[u]; k < e; k++) {
              const idx = t.order[k];
              const orig = t.pIdx[idx];
              const ci = qIsA ? qOrig : orig;
              const cj = qIsA ? orig : qOrig;
              if (sameId && ci === cj) continue;
              const dx = qx - t.px[idx];
              const dy = qy - t.py[idx];
              if (useD2Filter && dx * dx + dy * dy > bestD2Guard) continue;
              updateBest(Math.hypot(dx, dy), ci, cj);
            }
          } else {
            const r = t.right[u];
            const dL = pointNodeLowerDist(t, l, qx, qy);
            const dR = pointNodeLowerDist(t, r, qx, qy);
            const okL = canBeatNodePair(dL, qIsA ? qOrig : t.minIdx[l], qIsA ? t.minIdx[l] : qOrig);
            const okR = canBeatNodePair(dR, qIsA ? qOrig : t.minIdx[r], qIsA ? t.minIdx[r] : qOrig);
            if (okL && okR) {
              if (dL < dR || (dL === dR && t.minIdx[l] < t.minIdx[r])) {
                ptStack[sp++] = r;
                ptStack[sp++] = l;
              } else {
                ptStack[sp++] = l;
                ptStack[sp++] = r;
              }
            } else if (okL) {
              ptStack[sp++] = l;
            } else if (okR) {
              ptStack[sp++] = r;
            }
          }
        }
      };

      const stackA = new Int32Array(128);
      const stackB = new Int32Array(128);
      let sp = 0;
      stackA[sp] = treeA.root;
      stackB[sp] = treeB.root;
      sp++;

      while (sp > 0) {
        sp--;
        const uA = stackA[sp];
        const uB = stackB[sp];
        if (!canBeatNodePair(pairLowerDist(uA, uB), treeA.minIdx[uA], treeB.minIdx[uB])) continue;

        const leafA = treeA.left[uA] === -1;
        const leafB = treeB.left[uB] === -1;

        if (leafA && leafB) {
          const endA = treeA.end[uA];
          const endB = treeB.end[uB];
          for (let ka = treeA.start[uA]; ka < endA; ka++) {
            const ia = treeA.order[ka];
            const ci = treeA.pIdx[ia];
            const ax = treeA.px[ia];
            const ay = treeA.py[ia];
            for (let kb = treeB.start[uB]; kb < endB; kb++) {
              const ib = treeB.order[kb];
              const cj = treeB.pIdx[ib];
              if (sameId && ci === cj) continue;
              const dx = ax - treeB.px[ib];
              const dy = ay - treeB.py[ib];
              if (useD2Filter && dx * dx + dy * dy > bestD2Guard) continue;
              updateBest(Math.hypot(dx, dy), ci, cj);
            }
          }
        } else if (leafA) {
          // Query each individual point in leafA (rad = 0) against subtree uB for tight ball pruning.
          const endA = treeA.end[uA];
          for (let ka = treeA.start[uA]; ka < endA; ka++) {
            const ia = treeA.order[ka];
            queryPointAgainstTree(treeA.px[ia], treeA.py[ia], treeA.pIdx[ia], true, treeB, uB);
          }
        } else if (leafB) {
          // Query each individual point in leafB (rad = 0) against subtree uA for tight ball pruning.
          const endB = treeB.end[uB];
          for (let kb = treeB.start[uB]; kb < endB; kb++) {
            const ib = treeB.order[kb];
            queryPointAgainstTree(treeB.px[ib], treeB.py[ib], treeB.pIdx[ib], false, treeA, uA);
          }
        } else if (treeA.rad[uA] >= treeB.rad[uB]) {
          const lA = treeA.left[uA];
          const rA = treeA.right[uA];
          const dL = pairLowerDist(lA, uB);
          const dR = pairLowerDist(rA, uB);
          const okL = canBeatNodePair(dL, treeA.minIdx[lA], treeB.minIdx[uB]);
          const okR = canBeatNodePair(dR, treeA.minIdx[rA], treeB.minIdx[uB]);
          if (okL && okR) {
            if (dL < dR || (dL === dR && treeA.minIdx[lA] < treeA.minIdx[rA])) {
              stackA[sp] = rA; stackB[sp] = uB; sp++;
              stackA[sp] = lA; stackB[sp] = uB; sp++;
            } else {
              stackA[sp] = lA; stackB[sp] = uB; sp++;
              stackA[sp] = rA; stackB[sp] = uB; sp++;
            }
          } else if (okL) {
            stackA[sp] = lA; stackB[sp] = uB; sp++;
          } else if (okR) {
            stackA[sp] = rA; stackB[sp] = uB; sp++;
          }
        } else {
          const lB = treeB.left[uB];
          const rB = treeB.right[uB];
          const dL = pairLowerDist(uA, lB);
          const dR = pairLowerDist(uA, rB);
          const okL = canBeatNodePair(dL, treeA.minIdx[uA], treeB.minIdx[lB]);
          const okR = canBeatNodePair(dR, treeA.minIdx[uA], treeB.minIdx[rB]);
          if (okL && okR) {
            if (dL < dR || (dL === dR && treeB.minIdx[lB] < treeB.minIdx[rB])) {
              stackA[sp] = uA; stackB[sp] = rB; sp++;
              stackA[sp] = uA; stackB[sp] = lB; sp++;
            } else {
              stackA[sp] = uA; stackB[sp] = lB; sp++;
              stackA[sp] = uA; stackB[sp] = rB; sp++;
            }
          } else if (okL) {
            stackA[sp] = uA; stackB[sp] = lB; sp++;
          } else if (okR) {
            stackA[sp] = uA; stackB[sp] = rB; sp++;
          }
        }
      }

      return bestI < 0x7fffffff ? [bestI, bestJ] : selected;
    }
  }

  let bestDist = Infinity;
  let pair = selected;
  for (const i of iList) {
    const p = point(a, i);
    if (!p) continue;
    for (const j of jList) {
      const q = point(b, j);
      if (!q || (sameId && i === j)) continue;
      const error = dist(p, q);
      if (error < bestDist) { bestDist = error; pair = [i, j]; }
    }
  }
  return pair;
}

/** Resolve exact coincident/smooth point indices using the solver's `closestIndices` + round-center (`2`) fallback. */
export function resolveCoincidentPointIndices(
  a: CadEntity,
  b: CadEntity,
  pointIndices?: readonly number[],
  excludeIndexA?: number,
  excludeIndexB?: number,
  includeCenter = true,
): [number, number] {
  const pair = closestIndices(a, b, pointIndices ? [...pointIndices] : [], includeCenter, excludeIndexA, excludeIndexB);
  return [
    pair[0] ?? (includeCenter && round(a) ? 2 : 0),
    pair[1] ?? (includeCenter && round(b) ? 2 : 0),
  ];
}

type Put = (e: CadEntity) => void;
type Rule = (put: Put, balanced: boolean, relaxPriority?: boolean) => number;
const invalid: Rule = () => Infinity;
const measure: Put = () => {};

function tangentAngles(e: CadEntity, index: number): number[] {
  if (e.type === 'arc' && (index === 0 || index === 1) && e.radius > 0) {
    const sweep = e.clockwise ? -1 : 1;
    return [index === 0 ? e.startAngle + sweep * Math.PI / 2 : e.endAngle - sweep * Math.PI / 2];
  }
  const p = point(e, index);
  if (!p) return [];
  const angles: number[] = [];
  const pushAngle = (raw: number) => {
    let a = normalizeAngleSigned(raw);
    if (a <= -Math.PI + 1e-12) a = Math.PI;
    angles.push(a);
  };
  switch (e.type) {
    case 'line': {
      const nb = point(e, 1 - index);
      if (nb && dist(p, nb) > 0) pushAngle(angleOf(sub(nb, p)));
      break;
    }
    case 'spline': {
      const n = e.points.length;
      const start = index === 0 ? 0 : n - 1;
      const step = index === 0 ? 1 : -1;
      for (let k = start + step; k >= 0 && k < n; k += step) {
        const nb = e.points[k];
        if (nb && dist(p, nb) > 1e-12) {
          pushAngle(angleOf(sub(nb, p)));
          break;
        }
      }
      break;
    }
    case 'polyline': {
      const n = e.vertices.length;
      if (n < 2) break;
      // Honor exact bulge arc tangent angles (`chordAngle - 2*atan(b)` outgoing, `revChordAngle + 2*atan(b)` incoming)!
      if (e.closed || index + 1 < n) {
        const nextIdx = (index + 1) % n;
        const nb = e.vertices[nextIdx];
        if (nb && dist(p, nb) > 0) {
          const b = e.vertices[index]?.bulge ?? 0;
          pushAngle(angleOf(sub(nb, p)) - (b ? 2 * Math.atan(b) : 0));
        }
      }
      if (e.closed || index - 1 >= 0) {
        const prevIdx = (index - 1 + n) % n;
        const nb = e.vertices[prevIdx];
        if (nb && dist(p, nb) > 0) {
          const b = nb.bulge ?? 0;
          pushAngle(angleOf(sub(nb, p)) + (b ? 2 * Math.atan(b) : 0));
        }
      }
      break;
    }
  }
  if (angles.length > 1) angles.sort((x, y) => x - y);
  return angles;
}

function angleToArc(e: Round, radial: number) {
  if (e.type === 'circle' || isAngleOnArc(radial, e.startAngle, e.endAngle, e.clockwise, 1e-12)) return 0;
  const a = normalizeAngleSigned(radial - e.startAngle);
  const b = normalizeAngleSigned(radial - e.endAngle);
  return Math.abs(a) < Math.abs(b) ? a : b;
}

// Tangency uses finite segments and the actual arc sweep. The shorter translation
// selects the external/internal branch, preserving an existing tangency of either kind.
function tangent(a: CadEntity, b: CadEntity, ia: number, ib: number, put: Put): number {
  if (round(a) && round(b)) {
    if (!(a.radius > 0 && b.radius > 0)) return Infinity;
    const angle = angleOf(sub(b.center, a.center));
    let error = Infinity;
    let destination = b.center, rotation = 0;
    for (const sign of [1, -1]) {
      const signedDistance = a.radius + sign * b.radius;
      if (signedDistance === 0) continue;
      const radial = angle + (signedDistance < 0 ? Math.PI : 0);
      const contact = radial - angleToArc(a, radial);
      const goal = polarPoint(a.center, signedDistance, contact);
      const turn = angleToArc(b, contact + (sign > 0 ? Math.PI : 0));
      const cost = dist(goal, b.center) + Math.abs(turn) * b.radius;
      if (cost < error) { error = cost; destination = goal; rotation = turn; }
    }
    if (put !== measure && Number.isFinite(error)) {
      const rotated = rotation ? rotateEntity(b, b.center, rotation) : b;
      put({ ...rotated, center: destination });
    }
    return error;
  }
  const curve = round(a) ? a : round(b) ? b : undefined;
  const segment = round(a) ? b : a;
  const s = edge(segment, round(a) ? ib : ia);
  if (!curve || !s?.length || curve.radius <= 0) return Infinity;
  // Exact tangency against a bulged polyline arc segment (never fall back to the chord!)
  const segBulge = segment.type === 'polyline' ? (segment.vertices[s.i]?.bulge ?? 0) : 0;
  if (Math.abs(segBulge) > 1e-7) {
    const segArc = bulgeToArc(s.p, s.q, segBulge);
    if (!segArc || !(segArc.radius > 0)) return Infinity;
    const arcWrapper: ArcEntity = {
      id: segment.id,
      type: 'arc',
      layer: segment.layer,
      color: segment.color,
      linetype: segment.linetype,
      lineweight: segment.lineweight,
      ltscale: segment.ltscale,
      center: segArc.center,
      radius: segArc.radius,
      startAngle: segArc.startAngle,
      endAngle: segArc.endAngle,
      clockwise: segArc.clockwise,
    };
    if (curve.id === b.id) {
      return tangent(arcWrapper, curve, 0, 0, put);
    }
    // `segment` is the follower (`b`): apply BOTH translation and rotation computed on `arcWrapper`
    // (`arcEndpoints(movedArc)` preserves exact chord length and `bulge` in one rigid step!).
    let movedArc: ArcEntity | null = null;
    const err = tangent(
      curve,
      arcWrapper,
      0,
      0,
      put === measure
        ? measure
        : (moved) => {
            if (moved.type === 'arc') movedArc = moved;
          },
    );
    if (put !== measure && Number.isFinite(err) && movedArc) {
      const eps = arcEndpoints(movedArc);
      put(withEdge(segment, s, eps.start, eps.end));
    }
    return err;
  }
  const foot = closestPointOnSegment(curve.center, s.p, s.q);
  let best = Infinity;
  let apply = () => {};
  for (const side of [-1, 1]) {
    const radial = s.angle + side * Math.PI / 2;
    const turn = angleToArc(curve, radial);
    if (curve.id === b.id) {
      const center = polarPoint(foot.point, -curve.radius, radial);
      const cost = dist(curve.center, center) + Math.abs(turn) * curve.radius;
      if (cost < best) {
        best = cost;
        apply = () => put({ ...rotateEntity(curve, curve.center, turn), center });
      }
    } else {
      const contact = polarPoint(curve.center, curve.radius, radial - turn);
      const dir = direction(s.angle - turn);
      const p = add(contact, scale(dir, -foot.t * s.length));
      const q = add(p, scale(dir, s.length));
      const cost = Math.max(dist(s.p, p), dist(s.q, q));
      if (cost < best) { best = cost; apply = () => put(withEdge(segment, s, p, q)); }
    }
  }
  if (put !== measure) apply();
  return best;
}

function symmetry(a: CadEntity, b: CadEntity, axis: Edge, put: Put): number {
  if (a.type !== b.type || !axis.length) return Infinity;
  const mirrored = mirrorEntity(a, axis.p, axis.q);
  let error = 0;
  const compare = (p: Point2D, q: Point2D) => { error = Math.max(error, dist(p, q)); };
  switch (b.type) {
    case 'line':
      if (mirrored.type !== 'line') return Infinity;
      compare(mirrored.p1, b.p1); compare(mirrored.p2, b.p2);
      if (put !== measure) put({ ...b, p1: mirrored.p1, p2: mirrored.p2 });
      break;
    case 'point':
      if (mirrored.type !== 'point') return Infinity;
      compare(mirrored.position, b.position);
      if (put !== measure) put({ ...b, position: mirrored.position });
      break;
    case 'polyline': case 'spline': {
      const src = mirrored.type === 'polyline' ? mirrored.vertices : mirrored.type === 'spline' ? mirrored.points : [];
      const dst = b.type === 'polyline' ? b.vertices : b.points;
      if (src.length !== dst.length || !src.length) return Infinity;
      src.forEach((p, i) => compare(p, dst[i]));
      if (b.type === 'polyline' && mirrored.type === 'polyline') {
        if (b.closed !== mirrored.closed) return Infinity;
        b.vertices.forEach((v, i) => { error = Math.max(error, Math.abs((v.bulge ?? 0) - (mirrored.vertices[i].bulge ?? 0))); });
        if (put !== measure) put({ ...b, vertices: mirrored.vertices, closed: mirrored.closed });
      } else if (b.type === 'spline' && mirrored.type === 'spline' && put !== measure) put({ ...b, points: src });
      break;
    }
    case 'arc': case 'circle':
      if (!round(mirrored)) return Infinity;
      compare(mirrored.center, b.center);
      error = Math.max(error, Math.abs(b.radius - mirrored.radius));
      if (b.type === 'arc' && mirrored.type === 'arc') {
        compare(arcEndpoints(b).start, arcEndpoints(mirrored).start);
        compare(arcEndpoints(b).end, arcEndpoints(mirrored).end);
        if (!!b.clockwise !== !!mirrored.clockwise) error = Math.max(error, b.radius);
        if (put !== measure) put({ ...b, center: mirrored.center, radius: mirrored.radius,
          startAngle: mirrored.startAngle, endAngle: mirrored.endAngle, clockwise: mirrored.clockwise });
      } else if (put !== measure) put({ ...b, center: mirrored.center, radius: mirrored.radius });
      break;
    default: return Infinity;
  }
  return error;
}

/** A `fix` that pins only some points (GCFIX clicked near an end) instead of the whole entity. */
export function isPointFix(c: ParametricConstraint): boolean {
  return c.kind === 'fix' && !!c.pointIndices?.length && c.anchorPoints?.length === c.pointIndices.length;
}

/** A `fix` that locks the whole entity (no anchored points; also legacy indexed fixes). */
export function isWholeEntityFix(c: ParametricConstraint): boolean {
  return c.kind === 'fix' && !isPointFix(c);
}

/** Preserve non-geometric edits (layer/color/visibility) while restoring geometry of a `fix`-constrained entity. */
export function restoreFixedEntityGeometry(prev: CadEntity, next: CadEntity): CadEntity {
  if (prev.type !== next.type) return prev;
  return {
    ...prev,
    layer: next.layer,
    color: next.color,
    linetype: next.linetype,
    linetypeName: next.linetypeName,
    lineweight: next.lineweight,
    ltscale: next.ltscale,
    visible: next.visible,
    transparency: next.transparency,
    annotative: next.annotative,
    url: next.url,
    groupId: next.groupId,
    arrayMeta: next.arrayMeta,
  };
}

/** True when an edit moved a point that a point-level Fix pins (the edit must then be rejected). */
export function movesPinnedPoint(
  constraints: readonly ParametricConstraint[],
  e: CadEntity,
  tol = 1e-7,
  previous?: { entity: CadEntity; constraints: readonly ParametricConstraint[] },
): boolean {
  for (const c of constraints) {
    if (!isPointFix(c) || c.entityIds[0] !== e.id) continue;
    const pins = c.pointIndices!;
    for (let k = 0; k < pins.length; k++) {
      const p = point(e, pins[k]);
      if (!p) return true;
      const anchor = c.anchorPoints![k];
      if (dist(p, anchor) <= tol) continue;
      // A solved sketch can already have a small residual. Remapping a pin to another index
      // during REVERSE is valid if the physical point itself stays at its previous coordinate.
      const old = previous?.constraints.find((rule) => rule.id === c.id && isPointFix(rule));
      const oldIndex = old?.pointIndices?.[k];
      const oldAnchor = old?.anchorPoints?.[k];
      const oldPoint = previous && oldIndex !== undefined ? point(previous.entity, oldIndex) : undefined;
      if (!oldPoint || !oldAnchor || dist(oldAnchor, anchor) > tol || dist(oldPoint, p) > tol) return true;
    }
  }
  return false;
}

/** Convert a corner angle to the directed angle used in the solver equations. */
export function directedConstraintAngle(c: ParametricConstraint, value: number): number {
  const ref = c.angleReference;
  return ref ? ref.direction * value + ref.offset : value;
}

/** Knot-span and weight curvature coefficient `cK` at start (index=0) or end (index=1) of a CV spline. */
function cvSplineCurvatureFactor(
  sp: SplineEntity,
  index: number,
): { p: number; cK: number; clamped: boolean } {
  const n = sp.points.length;
  const p = Math.max(1, Math.min(Math.round(sp.degree ?? 3), n - 1));
  if (p < 2 || n < 3) return { p, cK: 0, clamped: false };
  const wAt = (k: number) => {
    const w = sp.weights && k < sp.weights.length ? sp.weights[k] : 1;
    return Number.isFinite(w) && w > 1e-12 ? w : 1;
  };
  let clamped = true;
  let h1 = 1;
  let h2 = Math.max(1, n - p) > 1 ? 2 : 1;
  if (sp.knots && sp.knots.length >= n + p + 1) {
    const K = sp.knots;
    if (index === 0) {
      for (let i = 0; i <= p; i++) if (Math.abs(K[i] - K[0]) > 1e-12) clamped = false;
      h1 = K[p + 1] - K[0];
      h2 = K[p + 2] - K[0];
    } else {
      const end = K[n + p];
      for (let i = n; i <= n + p; i++) if (Math.abs(K[i] - end) > 1e-12) clamped = false;
      h1 = end - K[n - 1];
      h2 = end - K[n - 2];
    }
  }
  if (!clamped || !(h1 > 1e-12) || !(h2 > 1e-12)) return { p, cK: 0, clamped: false };
  const w0 = index === 0 ? wAt(0) : wAt(n - 1);
  const w1 = index === 0 ? wAt(1) : wAt(n - 2);
  const w2 = index === 0 ? wAt(2) : wAt(n - 3);
  const cK = ((p - 1) / p) * (h1 / h2) * ((w0 * w2) / (w1 * w1));
  return { p, cK, clamped: Number.isFinite(cK) && cK > 0 };
}

/** Signed curvature of `e` at endpoint `index` in the frame moving OUT of `e` along unit vector `outDir`. */
function endCurvatureInOutFrame(e: CadEntity, index: number, outDir: Point2D): number | null {
  const p = point(e, index);
  if (!p) return null;
  if (e.type === 'line') return 0;
  if (e.type === 'arc') {
    if (!(e.radius > 0)) return null;
    return (outDir.x * (e.center.y - p.y) - outDir.y * (e.center.x - p.x)) / (e.radius * e.radius);
  }
  if (e.type === 'polyline') {
    const n = e.vertices.length;
    if (n < 2) return 0;
    // Match the incident segment whose inward ray equals `-outDir`.
    const inDir = pt(-outDir.x, -outDir.y);
    let bestDot = -Infinity;
    let bestKappa = 0;
    const checkSeg = (segStart: number, segEnd: number, atStart: boolean) => {
      const a = e.vertices[segStart];
      const b = e.vertices[segEnd];
      if (!a || !b || dist(a, b) <= 1e-12) return;
      const bulge = a.bulge ?? 0;
      const segRayAngle = atStart
        ? angleOf(sub(b, a)) - (bulge ? 2 * Math.atan(bulge) : 0)
        : angleOf(sub(a, b)) + (bulge ? 2 * Math.atan(bulge) : 0);
      const d = dot(direction(segRayAngle), inDir);
      if (d > bestDot) {
        bestDot = d;
        if (Math.abs(bulge) > 1e-7) {
          const arc = bulgeToArc(a, b, bulge);
          bestKappa = arc && arc.radius > 0
            ? (outDir.x * (arc.center.y - p.y) - outDir.y * (arc.center.x - p.x)) / (arc.radius * arc.radius)
            : 0;
        } else {
          bestKappa = 0;
        }
      }
    };
    if (e.closed || index + 1 < n) checkSeg(index, (index + 1) % n, true);
    if (e.closed || index - 1 >= 0) checkSeg((index - 1 + n) % n, index, false);
    return bestDot > -Infinity ? bestKappa : 0;
  }
  if (e.type === 'spline' && !e.closed && e.points.length >= 3) {
    const n = e.points.length;
    const q0 = index === 0 ? e.points[0] : e.points[n - 1];
    const q1 = index === 0 ? e.points[1] : e.points[n - 2];
    const q2 = index === 0 ? e.points[2] : e.points[n - 3];
    const s = dist(q0, q1);
    if (s <= 1e-12) return 0;
    const yPerp = outDir.x * (q2.y - q0.y) - outDir.y * (q2.x - q0.x);
    if (e.mode === 'cv') {
      const info = cvSplineCurvatureFactor(e, index);
      return info.clamped ? (info.cK * yPerp) / (s * s) : null;
    }
    const d12 = Math.max(s, 1e-4);
    const d23 = Math.max(dist(q1, q2), 1e-4);
    const dt1 = Math.sqrt(d12);
    const dt2 = Math.sqrt(d23);
    return (-2 * yPerp) / (d12 * dt2 * (dt1 + dt2));
  }
  return null;
}

/** Solve `-2 * y / (d12 * dt2(y) * (dt1 + dt2(y))) = kappa` for a centripetal Catmull-Rom fit spline. */
function fitSplineTargetYPerp(kappa: number, d12: number, x12: number): number {
  if (Math.abs(kappa) < 1e-15) return 0;
  const dt1 = Math.sqrt(Math.max(d12, 1e-4));
  const targetMag = Math.abs(kappa);
  const evalMag = (yAbs: number): number => {
    const dt2 = Math.sqrt(Math.max(Math.hypot(x12, yAbs), 1e-4));
    return (2 * yAbs) / (d12 * dt2 * (dt1 + dt2));
  };
  let lo = 0;
  let hi = Math.max(d12 * 0.25, Math.abs(x12) * 0.25, 1e-3);
  const maxHi = d12 * 1e5;
  while (evalMag(hi) < targetMag && hi < maxHi) hi *= 2;
  for (let iter = 0; iter < 52; iter++) {
    const mid = 0.5 * (lo + hi);
    if (evalMag(mid) < targetMag) lo = mid;
    else hi = mid;
  }
  const yAbs = 0.5 * (lo + hi);
  return kappa > 0 ? -yAbs : yAbs;
}

/**
 * Locally shape an open spline at endpoint `ib` to match position `pTarget`, inward tangent `outDir`,
 * and (when `canEnforceG2` and `targetKappa !== null`) curvature `targetKappa` without moving, mirroring,
 * or rotating the rest of the spline.
 */
function solveSplineSmoothLocal(
  sp: SplineEntity,
  ib: number,
  pTarget: Point2D,
  outDir: Point2D,
  targetKappa: number | null,
  canEnforceG2: boolean,
  put: Put,
): number {
  const m = sp.points.length;
  if (m < 2) return Infinity;
  const at = (k: number) => (ib === 0 ? k : m - 1 - k);
  const q0 = sp.points[at(0)];
  const q1 = sp.points[at(1)];
  const posErr = dist(pTarget, q0);
  const v1 = sub(q1, q0);
  const origS = len(v1);
  const outAngle = angleOf(outDir);
  let angErr = 0;
  if (origS > 1e-12) {
    angErr = Math.abs(normalizeAngleSigned(outAngle - angleOf(v1))) * RAD2DEG;
  } else {
    const betas = tangentAngles(sp, ib);
    angErr = betas.length > 0 ? Math.abs(normalizeAngleSigned(outAngle - betas[0])) * RAD2DEG : 180;
  }
  const nHat = pt(-outDir.y, outDir.x);
  const fallbackS = m >= 3 ? Math.max(dist(q0, sp.points[at(2)]) * 0.5, 1e-3) : 1;
  let s = origS > 1e-9 ? origS : fallbackS;

  let curvErr = 0;
  let newQ2: Point2D | undefined;
  const g2 = canEnforceG2 && targetKappa !== null && m >= 4;
  if (g2) {
    if (sp.mode === 'cv') {
      const info = cvSplineCurvatureFactor(sp, ib);
      if (info.clamped && info.p >= 2 && info.cK > 0) {
        if (Math.abs(targetKappa) > 1e-12) {
          const maxS = (1.5 * info.cK) / Math.abs(targetKappa);
          if (s > maxS) s = maxS;
        }
        const yTarget = (targetKappa * s * s) / info.cK;
        const q2 = sp.points[at(2)];
        const v2 = sub(q2, pTarget);
        const xAlong = dot(v2, outDir);
        const yCur = dot(v2, nHat);
        curvErr = Math.abs(yCur - yTarget);
        newQ2 = add(add(pTarget, scale(outDir, xAlong)), scale(nHat, yTarget));
      }
    } else {
      if (Math.abs(targetKappa) > 1e-12) {
        const maxS = 1.0 / Math.abs(targetKappa);
        if (s > maxS) s = maxS;
      }
      const q2 = sp.points[at(2)];
      const v2 = sub(q2, pTarget);
      const xAlong = dot(v2, outDir);
      const yCur = dot(v2, nHat);
      const yTarget = fitSplineTargetYPerp(targetKappa, Math.max(s, 1e-4), xAlong - s);
      curvErr = Math.abs(yCur - yTarget);
      newQ2 = add(add(pTarget, scale(outDir, xAlong)), scale(nHat, yTarget));
    }
  }

  const err = Math.max(posErr, angErr, curvErr);
  if (put !== measure) {
    const pts = sp.points.slice();
    pts[at(0)] = { x: pTarget.x, y: pTarget.y };
    pts[at(1)] = add(pTarget, scale(outDir, s));
    if (newQ2) pts[at(2)] = newQ2;
    put({ ...sp, points: pts });
  }
  return err;
}

function compile(c: ParametricConstraint, entities: Map<string, CadEntity>, fixed: Set<string>,
  values: Record<string, number>, priority?: ReadonlySet<string>, pinned?: ReadonlyMap<string, ReadonlySet<number>>,
  smoothEnds?: ReadonlyMap<string, ReadonlySet<number>>): Rule {
  const ids = c.entityIds;
  if (!ids.length || ids.some(id => !entities.has(id))) return invalid;
  const first = entities.get(ids[0])!;
  const second = entities.get(ids[1]);
  if (c.kind === 'fix') {
    if (!isPointFix(c)) return () => 0;
    const pins = c.pointIndices!;
    const at = c.anchorPoints!;
    return (write) => {
      const cur = entities.get(ids[0])!;
      const put = fixed.has(cur.id) ? measure : write;
      let next = cur;
      let error = 0;
      for (let k = 0; k < pins.length; k++) {
        const p = point(next, pins[k]);
        if (!p) return Infinity;
        const d = dist(p, at[k]);
        if (d > error) error = d;
        if (d > 0 && put !== measure) next = withPoint(next, pins[k], { x: at[k].x, y: at[k].y });
      }
      if (next !== cur) put(next);
      return error;
    };
  }
  let selected = c.pointIndices ?? [];
  if (second && (c.kind === 'coincident' || c.kind === 'smooth')) {
    selected = closestIndices(first, second, selected, c.kind === 'coincident');
  }
  const target = c.expression?.trim() ? evalParamExpr(c.expression, values)
    : c.parameterName && Object.hasOwn(values, c.parameterName) ? values[c.parameterName] : c.targetValue;
  if (c.category === 'dimensional' && (target == null || !Number.isFinite(target))) return invalid;
  const n = target ?? 0;
  let inferredAxis: Edge | undefined;
  if (c.kind === 'symmetric' && second && !ids[2]) {
    const p = centroid(first), q = centroid(second);
    if (p && q) {
      const center = midpoint(p, q);
      const dir = Math.abs(p.x - q.x) >= Math.abs(p.y - q.y) ? pt(0, 1) : pt(1, 0);
      inferredAxis = { i: 0, j: 1, p: center, q: add(center, dir), angle: angleOf(dir), length: 1 };
    }
  }
  return (write, balanced, relaxPriority = false) => {
    const preferSplineFollower =
      c.kind === 'smooth' &&
      !!second &&
      first.type === 'spline' &&
      !first.closed &&
      second.type !== 'spline' &&
      !fixed.has(first.id) &&
      !fixed.has(second.id) &&
      !(!relaxPriority && !!priority && priority.has(first.id) && !priority.has(second.id));
    const reverse = !!second && (
      (fixed.has(second.id) && !fixed.has(first.id)) ||
      (!relaxPriority && !!priority && !fixed.has(first.id) && !fixed.has(second.id) && priority.has(second.id) && !priority.has(first.id)) ||
      preferSplineFollower
    );
    const a = entities.get(reverse ? ids[1] : ids[0])!;
    const b = entities.get(reverse ? ids[0] : ids[1]);
    const ia = selected[reverse ? 1 : 0], ib = selected[reverse ? 0 : 1];
    const priorityAnchoredA =
      !relaxPriority && !!b && !!priority && !fixed.has(b.id) && priority.has(a.id) && !priority.has(b.id);
    const lockA = fixed.has(a.id) || priorityAnchoredA;
    const put = fixed.has((b ?? a).id) ? measure : write;
    const s = edge(a, ia, b ? undefined : ib);
    const t = b && edge(b, ib);

    // On the first pass use the first entity as the reference. In a coupled
    // sketch distribute corrections across free endpoints to close constraint loops.
    const share = balanced && !lockA ? 0.5 : 0;
    const isPinned = (e: CadEntity, k: number | undefined) => k !== undefined && !!pinned?.get(e.id)?.has(k);
    function adjustPoints(i: number, j: number, delta: Point2D) {
      const dest = b ?? a;
      const p = point(a, i)!, q = point(dest, j)!;
      if (put === measure) return;
      // Pinned solve (an edit's held points): move the end that is not held, so the rule and the pin do not fight.
      let k = share;
      if (pinned && a.type !== 'arc') {
        const pi = isPinned(a, i), pj = isPinned(dest, j);
        if (pj && !pi && !fixed.has(a.id)) k = 1;
        else if (pi && !pj) k = 0;
      }
      if (a.id === dest.id && a.type === 'arc' && dist(p, q) > 0) {
        const chord = sub(q, p);
        const goal = add(chord, delta);
        const factor = len(goal) / len(chord);
        const turn = angleOf(goal) - angleOf(chord);
        const anchor = sub(p, scale(delta, share));
        const center = polarPoint(anchor, dist(a.center, p) * factor, angleOf(sub(a.center, p)) + turn);
        put({ ...a, center, radius: a.radius * factor, startAngle: a.startAngle + turn, endAngle: a.endAngle + turn });
        return;
      }
      const moved = withPoint(a, i, sub(p, scale(delta, k)));
      if (dest.id === a.id) put(k === 1 ? moved : withPoint(moved, j, add(q, scale(delta, 1 - k))));
      else {
        if (k) put(moved);
        if (k !== 1) put(withPoint(dest, j, add(q, scale(delta, 1 - k))));
      }
    }
    function orient(entity: CadEntity, seg: Edge, angle: number, length = seg.length) {
      const v = scale(direction(angle), length);
      // A held end stays where the edit put it; the edge turns about it.
      const p = pinned && isPinned(entity, seg.j) && !isPinned(entity, seg.i) ? sub(seg.q, v)
        : pinned && isPinned(entity, seg.i) ? seg.p
          : balanced ? sub(midpoint(seg.p, seg.q), scale(v, 0.5)) : seg.p;
      put(withEdge(entity, seg, p, add(p, v)));
    }
    switch (c.kind) {
      case 'horizontal': case 'vertical':
      case 'horizontalDist': case 'verticalDist': case 'distance': case 'coincident': {
        if (c.kind === 'distance' && c.parallelDistance) {
          if (!s || !t || !b || !(s.length > 1e-9 && t.length > 1e-9 && n > 0)) return Infinity;
          const normal = pt((s.p.y - s.q.y) / s.length, (s.q.x - s.p.x) / s.length);
          const hp = dot(sub(t.p, s.p), normal), hq = dot(sub(t.q, s.p), normal);
          const goal = hp + hq < 0 ? -n : n;
          const dp = goal - hp, dq = goal - hq;
          if (put !== measure) put(withEdge(b, t, add(t.p, scale(normal, dp)), add(t.q, scale(normal, dq))));
          return Math.max(Math.abs(dp), Math.abs(dq));
        }
        const singlePair = b ? undefined : resolveSingleConstraintPointPair(a, ia, ib, s ?? null);
        const i = b ? ia ?? (centered(a) ? 2 : 0) : singlePair?.[0];
        const j = b ? ib ?? (centered(b) ? 2 : 0) : singlePair?.[1];
        if (i === undefined || j === undefined) return Infinity;
        const p = point(a, i), q = point(b ?? a, j);
        if (!p || !q || ((b ?? a).id === a.id && i === j)) return Infinity;
        const v = sub(q, p);
        let goal: Point2D;
        switch (c.kind) {
          case 'horizontal': {
            const curLen = len(v);
            // Prevent a near-vertical rotated segment from collapsing to zero length on Y projection
            goal = !b && curLen > 1e-9 && Math.abs(v.x) < curLen * 0.25
              ? pt((v.x < 0 ? -1 : 1) * curLen, 0)
              : pt(v.x, 0);
            break;
          }
          case 'vertical': {
            const curLen = len(v);
            goal = !b && curLen > 1e-9 && Math.abs(v.y) < curLen * 0.25
              ? pt(0, (v.y < 0 ? -1 : 1) * curLen)
              : pt(0, v.y);
            break;
          }
          case 'coincident': goal = origin; break;
          case 'horizontalDist': case 'verticalDist': {
            const k = c.kind === 'horizontalDist' ? 'x' : 'y';
            // A positive offset preserves ordering. Negative offsets explicitly
            // request a signed separation in the caller's entity order.
            goal = { ...v, [k]: n < 0 ? (reverse ? -n : n) : (Math.sign(v[k]) || 1) * n };
            break;
          }
          case 'distance':
            if (n < 0) return Infinity;
            goal = scale(unit(v), n);
        }
        const correction = sub(goal, v);
        adjustPoints(i, j, correction);
        return len(correction);
      }
      case 'radius': case 'diameter': {
        if (a.type === 'polyline' && !b) {
          // A curved polyline segment keeps its included angle: the radius follows the chord (bulgeSegment.ts).
          const start = polylineSegmentStart(a, ia, ib);
          const bulge = polylineSegmentBulge(a, ia, ib);
          if (start < 0 || !bulge || n <= 0) return Infinity;
          const end = polylineSegmentEnd(a, start);
          const p = point(a, start), q = point(a, end);
          if (!p || !q) return Infinity;
          const v = sub(q, p);
          const chord = len(v);
          if (chord <= 1e-12) return Infinity;
          const perChord = bulgeRadiusPerChord(bulge) * (c.kind === 'diameter' ? 2 : 1);
          adjustPoints(start, end, scale(unit(v), n / perChord - chord));
          return Math.abs(chord * perChord - n);
        }
        if (!round(a) || n < 0) return Infinity;
        const factor = c.kind === 'diameter' ? 2 : 1;
        if (put !== measure && !lockA) put({ ...a, radius: n / factor });
        return Math.abs(a.radius * factor - n);
      }
      case 'concentric': {
        if (!b || !centered(a) || !centered(b)) return Infinity;
        const delta = sub(a.center, b.center);
        if (put !== measure) {
          if (share) put({ ...a, center: sub(a.center, scale(delta, share)) });
          put({ ...b, center: add(b.center, scale(delta, 1 - share)) });
        }
        return len(delta);
      }
      case 'equal': {
        if (!b) return Infinity;
        if (round(a) && round(b)) {
          const delta = a.radius - b.radius;
          if (put !== measure) {
            if (share) put({ ...a, radius: a.radius - share * delta });
            put({ ...b, radius: b.radius + (1 - share) * delta });
          }
          return Math.abs(delta);
        }
        if (!s || !t) return Infinity;
        const delta = s.length - t.length;
        if (put !== measure) {
          if (share) orient(a, s, s.angle, s.length - share * delta);
          if (b.id === a.id) {
            const freshSelf = entities.get(a.id) ?? b;
            const freshT = edge(freshSelf, ib) ?? t;
            orient(freshSelf, freshT, freshT.angle, freshT.length + (1 - share) * delta);
          } else {
            orient(b, t, t.angle, t.length + (1 - share) * delta);
          }
        }
        return Math.abs(delta);
      }
      case 'parallel': case 'perpendicular': case 'angle': {
        if (!s?.length || (b && !t?.length) || (!b && c.kind !== 'angle')) return Infinity;
        const base = b ? s.angle : 0;
        const follower = t ?? s;
        const offset = c.kind === 'angle' ? directedConstraintAngle(c, n) * DEG2RAD * (reverse ? -1 : 1) :
          c.kind === 'perpendicular' ? Math.PI / 2 : 0;
        const difference = base + offset - follower.angle;
        const turn = c.kind === 'angle' ? normalizeAngleSigned(difference) : parallelTurn(difference);
        if (put !== measure) {
          const part = b ? share * turn : 0;
          if (part) orient(a, s, s.angle - part);
          if (b && b.id === a.id && part) {
            const freshSelf = entities.get(a.id) ?? b;
            const freshFollower = edge(freshSelf, ib) ?? follower;
            orient(freshSelf, freshFollower, freshFollower.angle + turn - part);
          } else {
            orient(b ?? a, follower, follower.angle + turn - part);
          }
        }
        return Math.abs(turn) * RAD2DEG;
      }
      case 'collinear': {
        if (!s?.length || !b || !t) return Infinity;
        const dir = direction(s.angle);
        const project = (p: Point2D) => add(s.p, scale(dir, dot(sub(p, s.p), dir)));
        const p = project(t.p), q = project(t.q);
        const error = Math.max(dist(t.p, p), dist(t.q, q));
        if (put !== measure) {
          // A perpendicular projection would collapse the target to a point.
          put(withEdge(b, t, p, dist(p, q) < 1e-12 * t.length ? add(p, scale(dir, t.length)) : q));
        }
        return error;
      }
      case 'tangent': return b ? tangent(a, b, ia, ib, put) : Infinity;
      case 'symmetric': {
        const axisEntity = entities.get(ids[2]);
        const axis = axisEntity ? edge(axisEntity) : inferredAxis;
        if (!b || !axis?.length) return Infinity;
        return symmetry(a, b, axis, put);
      }
      case 'smooth': {
        if (!b) return Infinity;
        const p = point(a, ia), q = point(b, ib);
        const alphas = tangentAngles(a, ia), betas = tangentAngles(b, ib);
        if (!p || !q || alphas.length === 0 || betas.length === 0) return Infinity;
        // The rays from the common endpoint into the two curves must point in
        // opposite directions. At an interior polyline vertex (two incident segments),
        // choose the ray pair requiring the smallest turn so reversing vertex order stays invariant.
        let bestAlpha = alphas[0];
        let turn = normalizeAngleSigned(alphas[0] + Math.PI - betas[0]);
        for (const alpha of alphas) {
          for (const beta of betas) {
            const candidate = normalizeAngleSigned(alpha + Math.PI - beta);
            if (Math.abs(candidate) < Math.abs(turn)) {
              turn = candidate;
              bestAlpha = alpha;
            }
          }
        }
        // When the follower is an open spline, reshape ONLY its junction endpoint and near tangent/curvature
        // points so the rest of the spline is never mirrored, translated, or rotated.
        if (b.type === 'spline' && !b.closed && (ib === 0 || ib === 1)) {
          const outDir = direction(bestAlpha + Math.PI);
          const targetKappa = endCurvatureInOutFrame(a, ia, outDir);
          const otherEndSmooth = smoothEnds?.get(b.id)?.has(1 - ib) ?? false;
          const canEnforceG2 = b.points.length >= 4 && !(b.points.length === 4 && otherEndSmooth);
          return solveSplineSmoothLocal(b, ib, p, outDir, targetKappa, canEnforceG2, put);
        }
        const delta = sub(p, q);
        if (put !== measure) put(translateEntity(rotateEntity(b, q, turn), delta.x, delta.y));
        return Math.max(len(delta), Math.abs(turn) * RAD2DEG);
      }
    }
    return Infinity;
  };
}

export const DEFAULT_PRIORITY_RELAX_ITER = 48;

export interface SolveOptions {
  /** Free entities currently being dragged/driven so connected free neighbors follow them. */
  priorityEntityIds?: ReadonlySet<string>;
  /** Iteration threshold after which priority anchoring relaxes to balanced mode (default 48). */
  priorityRelaxIter?: number;
  /** Skip associative dimension/hatch rebuilds during high-frequency live drag preview frames. */
  skipAssociativeSync?: boolean;
  /**
   * Where the edit put the points (and radii) the user moved (`editPins`). `solveWithPriorityFallback` first holds
   * them there until the rules are met, so an edit lands exactly when the rules allow it (parametrik-rest-01).
   */
  pins?: readonly SolvePin[];
  /**
   * Pinned solves: when the largest error has not dropped by a tenth over this many passes, relax the priority at
   * once; when it stalls again, stop early (the rules do not allow the edit).
   */
  stallWindow?: number;
  /** With `pins`: polish an exact result below the tolerance (default true; live previews skip it). */
  polish?: boolean;
}

/** A point the user moved (`index` as in the rules' point indices) or a radius the user changed. */
export type SolvePin =
  | { entityId: string; index: number; at: Point2D; from?: Point2D }
  | { entityId: string; radius: number };

const PIN_EPS = 1e-12;
/**
 * A pinned solve whose largest error has not dropped by a tenth over `stallWindow` passes has stalled. Converging that
 * slowly (≥ 0.987 per pass) could not reach the tolerance within the budget anyway.
 */
const STALL_RATIO = 0.9;

/**
 * The points (and the radius of a circle or arc) that an edit `prev → next` of one object moved, at their new place.
 * Points the edit left where they were are not pinned, so a grip drag of a line end lets the other end follow.
 */
export function editPins(prev: CadEntity, next: CadEntity): SolvePin[] {
  if (prev === next || prev.type !== next.type) return [];
  if (prev.type === 'polyline' && next.type === 'polyline' && prev.vertices.length !== next.vertices.length) return [];
  if (prev.type === 'spline' && next.type === 'spline' && prev.points.length !== next.points.length) return [];
  const pins: SolvePin[] = [];
  for (const i of indices(next)) {
    const p = point(prev, i), q = point(next, i);
    if (p && q && (Math.abs(p.x - q.x) > PIN_EPS || Math.abs(p.y - q.y) > PIN_EPS)) {
      pins.push({ entityId: next.id, index: i, at: { x: q.x, y: q.y }, from: { x: p.x, y: p.y } });
    }
  }
  if ((prev.type === 'circle' || prev.type === 'arc') && (next.type === 'circle' || next.type === 'arc')
    && Math.abs(prev.radius - next.radius) > PIN_EPS) pins.push({ entityId: next.id, radius: next.radius });
  return pins;
}

/** The temporary rules that hold `pins` (a point Fix per moved point, a radius per changed radius). */
export function pinRules(pins: readonly SolvePin[]): ParametricConstraint[] {
  return pins.map((p, k) => 'radius' in p
    ? { id: `__pin${k}`, category: 'dimensional' as const, kind: 'radius' as const, entityIds: [p.entityId], targetValue: p.radius }
    : { id: `__pin${k}`, category: 'geometric' as const, kind: 'fix' as const, entityIds: [p.entityId], pointIndices: [p.index], anchorPoints: [p.at] });
}

/**
 * When every pin moved by the same vector and no object of `doc` is fixed or curved beyond lines, polylines, circles and
 * points: `doc` (the edit) with every object moved along by that vector — the whole figure shifted exactly as the
 * user moved the held points. Null otherwise.
 */
export function shiftedAlongPins(doc: CadDocument, pins: readonly SolvePin[]): CadDocument | null {
  let d: Point2D | undefined;
  for (const p of pins) {
    if ('radius' in p || !p.from) return null;
    const v = sub(p.at, p.from);
    if (!d) d = v;
    else if (Math.abs(v.x - d.x) > PIN_EPS || Math.abs(v.y - d.y) > PIN_EPS) return null;
  }
  if (!d) return null;
  for (const c of doc.constraints ?? []) if (c.kind === 'fix' && !isPointFix(c)) return null;
  const held = new Map<string, Array<{ index: number; at: Point2D }>>();
  for (const p of pins) if (!('radius' in p)) {
    let list = held.get(p.entityId);
    if (!list) held.set(p.entityId, list = []);
    list.push(p);
  }
  const entities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (!['line', 'polyline', 'circle', 'point'].includes(e.type) || isEntityLocked(e, doc)) return null;
    // The edit already moved the held points: move the rest by the same vector and keep those where they are.
    let next = translateEntity(e, d.x, d.y);
    for (const p of held.get(e.id) ?? []) next = withPoint(next, p.index, p.at);
    entities.push(next);
  }
  return { ...doc, entities };
}

/** The largest distance between the points (and radii) of the objects of `a` and `b` with the same id. */
export function largestShift(a: CadDocument, b: CadDocument): number {
  const byId = new Map(b.entities.map((e) => [e.id, e]));
  let most = 0;
  for (const e of a.entities) {
    const f = byId.get(e.id);
    if (!f || f.type !== e.type) return Infinity;
    for (const i of indices(e)) {
      const p = point(e, i), q = point(f, i);
      if (!p || !q) return Infinity;
      most = Math.max(most, dist(p, q));
    }
    if ((e.type === 'circle' || e.type === 'arc') && (f.type === 'circle' || f.type === 'arc')) most = Math.max(most, Math.abs(e.radius - f.radius));
  }
  return most;
}

/** How far the result `doc` is from the pinned points and radii (0 when every pin was met). */
export function pinMiss(doc: CadDocument, pins: readonly SolvePin[]): number {
  if (!pins.length) return 0;
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  let miss = 0;
  for (const p of pins) {
    const e = byId.get(p.entityId);
    if (!e) continue;
    if ('radius' in p) {
      if (e.type === 'circle' || e.type === 'arc') miss = Math.max(miss, Math.abs(e.radius - p.radius));
      continue;
    }
    const q = point(e, p.index);
    if (q) miss = Math.max(miss, dist(q, p.at));
  }
  return miss;
}

/**
 * Extract the minimal constraint-connected component containing `seedEntityIds` in linear O(V + E) time
 * with an optional `maxConstraints` early-abort cap to protect interactive 60 FPS drag previews.
 */
export function extractConstraintComponent(
  doc: CadDocument,
  seedEntityIds: readonly string[],
  maxConstraints?: number,
): { entityIds: Set<string>; constraints: ParametricConstraint[]; exceededCap: boolean } {
  const allConstraints = doc.constraints ?? [];
  const entityIds = new Set<string>(seedEntityIds);
  if (allConstraints.length === 0 || entityIds.size === 0) {
    return { entityIds, constraints: [], exceededCap: false };
  }
  const adj = new Map<string, ParametricConstraint[]>();
  for (const c of allConstraints) {
    for (const eid of c.entityIds) {
      let bucket = adj.get(eid);
      if (!bucket) {
        bucket = [];
        adj.set(eid, bucket);
      }
      bucket.push(c);
    }
  }
  const picked = new Set<string>();
  const queue = Array.from(entityIds);
  let head = 0;
  while (head < queue.length) {
    const eid = queue[head++];
    const list = adj.get(eid);
    if (!list) continue;
    for (const c of list) {
      if (picked.has(c.id)) continue;
      picked.add(c.id);
      if (maxConstraints !== undefined && picked.size > maxConstraints) {
        return { entityIds, constraints: [], exceededCap: true };
      }
      for (const otherId of c.entityIds) {
        if (!entityIds.has(otherId)) {
          entityIds.add(otherId);
          queue.push(otherId);
        }
      }
    }
  }
  // Return component constraints in exact document order so Gauss-Seidel preview matches commit identically!
  const constraints = allConstraints.filter((c) => picked.has(c.id));
  return { entityIds, constraints, exceededCap: false };
}

const POINT_INDEXED_KINDS = new Set<ParametricConstraint['kind']>([
  'coincident',
  'smooth',
  'fix',
  'distance',
  'horizontalDist',
  'verticalDist',
]);

const IMPLICIT_POLY_EDGE_KINDS = new Set<ParametricConstraint['kind']>([
  'horizontal',
  'vertical',
  'distance',
  'horizontalDist',
  'verticalDist',
  'parallel',
  'perpendicular',
  'equal',
  'collinear',
  'tangent',
  'angle',
]);

function shiftAngleBy180(deg: number): number {
  let shifted = ((deg + 180) % 360 + 360) % 360;
  if (shifted > 180) shifted -= 360;
  return Number(shifted.toFixed(6));
}

/**
 * Remap constraint `pointIndices` and directed `angle` targets after reversing one or more entities
 * (`REVERSE`, `PEDIT Reverse`, or `SPLINEDIT Reverse`) so coincident neighbors, polyline edges, and
 * angle-constrained lines keep their exact physical geometry!
 */
export function remapConstraintsAfterReverse(
  doc: CadDocument,
  reversedBeforeEntities: readonly CadEntity[],
): CadDocument {
  const constraints = doc.constraints;
  if (!constraints || constraints.length === 0 || reversedBeforeEntities.length === 0) return doc;
  const revById = new Map(reversedBeforeEntities.map((e) => [e.id, e]));
  let entitiesById: Map<string, CadEntity> | undefined;
  const before = (id: string) => {
    entitiesById ??= new Map(doc.entities.map((e) => [e.id, e]));
    return revById.get(id) ?? entitiesById.get(id);
  };
  const resolvedParamValues = doc.parameters?.length ? resolveParameters(doc.parameters).values : {};
  let changed = false;

  const mapPointIndex = (ent: CadEntity, idx: number, isPointIndexed: boolean): number => {
    if (ent.type === 'line' || ent.type === 'spline') {
      if (idx === 0) return 1;
      if (idx === 1) return 0;
      return idx;
    }
    if (ent.type === 'arc') {
      if (idx === 0) return 1;
      if (idx === 1) return 0;
      return idx;
    }
    if (ent.type === 'polyline') {
      const n = ent.vertices.length;
      if (n < 2) return idx;
      if (isPointIndexed) {
        return idx >= 0 && idx < n ? n - 1 - idx : idx;
      }
      // Edge index `e` connected vertex `e -> (e+1)%n`; after reversal it connects `(n-1-e) <- (n-1-((e+1)%n))`
      if (ent.closed) {
        return ((n - 2 - idx) % n + n) % n;
      }
      return idx >= 0 && idx < n - 1 ? n - 2 - idx : idx;
    }
    return idx;
  };

  const nextConstraints: ParametricConstraint[] = [];
  for (const c of constraints) {
    if (!c.entityIds.some((id) => revById.has(id))) {
      nextConstraints.push(c);
      continue;
    }
    // Reversing a multi-segment polyline axis changes edge 0 to a different leg, AND reversing exactly ONE
    // mirrored member (slot 0 or slot 1) mismatches vertex/endpoint order with its partner -> drop cleanly!
    if (c.kind === 'symmetric') {
      if (c.entityIds[2]) {
        const axisRev = revById.get(c.entityIds[2]);
        if (axisRev?.type === 'polyline' && axisRev.vertices.length >= 3) {
          changed = true;
          continue;
        }
      }
      const rev0 = revById.has(c.entityIds[0]);
      const rev1 = Boolean(c.entityIds[1] && revById.has(c.entityIds[1]));
      if (rev0 !== rev1) {
        changed = true;
        continue;
      }
    }
    const isPointIndexed =
      (!c.parallelDistance && POINT_INDEXED_KINDS.has(c.kind)) ||
      ((c.kind === 'horizontal' || c.kind === 'vertical') && c.entityIds.length >= 2);
    let nextIdx = c.pointIndices ? [...c.pointIndices] : [];
    let localChanged = false;

    const single = c.entityIds.length === 1 ? revById.get(c.entityIds[0]) : undefined;
    const distanceRule = c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist';
    const pointPairRule = distanceRule || c.kind === 'horizontal' || c.kind === 'vertical' || c.kind === 'coincident';
    // Even an unsigned dimension keeps its physical reference end for the next edit.
    if (single && pointPairRule && (single.type === 'polyline' || nextIdx.length > 0 || distanceRule)) {
      const pair = resolveSingleConstraintPointPair(single, nextIdx[0], nextIdx[1]);
      if (pair) {
        nextIdx[0] = mapPointIndex(single, pair[0], true);
        nextIdx[1] = mapPointIndex(single, pair[1], true);
        localChanged = true;
      }
    } else if (single?.type === 'polyline' && c.kind === 'angle') {
      const segment = edge(single, nextIdx[0], nextIdx[1]);
      if (segment) {
        if (nextIdx.length < 2) {
          nextIdx = [mapPointIndex(single, segment.i, false)];
        } else {
          nextIdx[0] = mapPointIndex(single, segment.i, true);
          nextIdx[1] = mapPointIndex(single, segment.j, true);
        }
        localChanged = true;
      }
    } else if (c.entityIds.length >= 2 && nextIdx.length < 2 && (isPointIndexed || IMPLICIT_POLY_EDGE_KINDS.has(c.kind))) {
      const [aId, bId] = c.entityIds;
      const a = before(aId);
      const b = before(bId);
      if (a && b) {
        const useClosest = c.kind === 'coincident' || c.kind === 'smooth';
        const selected = useClosest
          ? closestIndices(a, b, nextIdx, c.kind === 'coincident')
          : [nextIdx[0] ?? (isPointIndexed && centered(a) ? 2 : 0), nextIdx[1] ?? (isPointIndexed && centered(b) ? 2 : 0)];
        const mapped = selected.map((index, i) => {
          const entity = i === 0 ? a : b;
          if (!revById.has(entity.id) || (!isPointIndexed && entity.type !== 'polyline')) return index;
          return mapPointIndex(entity, index, isPointIndexed);
        });
        if (useClosest || mapped.some((idx, i) => idx !== selected[i])) {
          nextIdx = mapped;
          localChanged = true;
        }
      }
    } else if (nextIdx.length > 0) {
      if (isPointFix(c)) {
        // A Fix can pin multiple points on the same entity. Keep each anchor paired with its index.
        const ent = revById.get(c.entityIds[0]);
        if (ent) {
          nextIdx = nextIdx.map((idx) => mapPointIndex(ent, idx, true));
          localChanged = nextIdx.some((idx, i) => idx !== c.pointIndices![i]);
        }
      } else if (c.entityIds.length === 1 && nextIdx.length >= 2) {
        const ent = revById.get(c.entityIds[0]);
        // `edge()` hardcodes line start index to 0, so a line `angle` constraint with `[0, 1]` must keep `[0, 1]` and shift by +180°.
        if (ent && !(ent.type === 'line' && c.kind === 'angle')) {
          const m0 = mapPointIndex(ent, nextIdx[0], true);
          const m1 = mapPointIndex(ent, nextIdx[1], true);
          if (m0 !== nextIdx[0] || m1 !== nextIdx[1]) {
            nextIdx[0] = m0;
            nextIdx[1] = m1;
            localChanged = true;
          }
        }
      } else {
        for (let i = 0; i < nextIdx.length && i < c.entityIds.length; i++) {
          const ent = revById.get(c.entityIds[i]);
          if (!ent) continue;
          const mapped = mapPointIndex(ent, nextIdx[i], isPointIndexed);
          if (mapped !== nextIdx[i]) {
            nextIdx[i] = mapped;
            localChanged = true;
          }
        }
      }
    }

    // Directed `angle` constraints flip by 180° when exactly ONE participating edge flipped direction.
    // Note: a 1-entity polyline constraint with an explicit 2-vertex pair `[i, j]` already preserved its exact vector direction via vertex remapping!
    let nextTarget = c.targetValue;
    let nextExpr = c.expression;
    let nextParamName = c.parameterName;
    let angleReference = c.angleReference;
    const preservedDirViaVertexPair =
      c.entityIds.length === 1 &&
      revById.get(c.entityIds[0])?.type === 'polyline' &&
      (c.pointIndices?.length ?? 0) >= 2;
    if (c.kind === 'angle' && !preservedDirViaVertexPair) {
      const reversedCount = c.entityIds.slice(0, 2).filter((id) => revById.has(id)).length;
      if (reversedCount === 1 && angleReference) {
        angleReference = { ...angleReference, offset: angleReference.offset === 0 ? 180 : 0 };
        localChanged = true;
      } else if (reversedCount === 1) {
        const exprTrim = c.expression?.trim();
        const paramTrim = c.parameterName?.trim();
        const hasValidParam = Boolean(
          paramTrim &&
            Object.hasOwn(resolvedParamValues, paramTrim) &&
            Number.isFinite(resolvedParamValues[paramTrim]),
        );
        const exprNum = exprTrim !== undefined && exprTrim !== '' ? Number(exprTrim) : NaN;
        if (exprTrim && !Number.isFinite(exprNum)) {
          nextExpr = `(${exprTrim}) + 180`;
          if (nextTarget !== undefined && Number.isFinite(nextTarget)) {
            nextTarget = shiftAngleBy180(nextTarget);
          }
          localChanged = true;
        } else if (!exprTrim && paramTrim && hasValidParam) {
          nextExpr = `(${paramTrim}) + 180`;
          nextParamName = undefined;
          if (nextTarget !== undefined && Number.isFinite(nextTarget)) {
            nextTarget = shiftAngleBy180(nextTarget);
          }
          localChanged = true;
        } else {
          const baseVal = Number.isFinite(exprNum) ? exprNum : c.targetValue;
          if (baseVal !== undefined && Number.isFinite(baseVal)) {
            const shifted = shiftAngleBy180(baseVal);
            nextTarget = shifted;
            if (exprTrim !== undefined) nextExpr = String(shifted);
            localChanged = true;
          }
        }
      }
    }

    if (!localChanged) {
      nextConstraints.push(c);
      continue;
    }
    changed = true;
    const updated: ParametricConstraint = {
      ...c,
      ...(nextIdx.length > 0 ? { pointIndices: nextIdx } : {}),
      ...(nextTarget !== c.targetValue ? { targetValue: nextTarget } : {}),
      ...(nextExpr !== c.expression ? { expression: nextExpr } : {}),
      ...(angleReference !== c.angleReference ? { angleReference } : {}),
    };
    if (nextParamName !== c.parameterName) {
      if (nextParamName) updated.parameterName = nextParamName;
      else delete updated.parameterName;
    }
    nextConstraints.push(updated);
  }

  return changed ? { ...doc, constraints: nextConstraints } : doc;
}

export const CONSTRAINT_SOLVE_TOLERANCE = 1e-6;

/** Project in Gauss-Seidel order. The reported residuals are always measured
 * on the returned geometry (drawing units for lengths and degrees for angles). */
export function solveConstraints(doc: CadDocument, maxIter = 160, tol = CONSTRAINT_SOLVE_TOLERANCE, options?: SolveOptions): SolveResult {
  const { resolved, values } = resolveParameters(doc.parameters ?? []);
  const constraints = doc.constraints ?? [];
  const fixed = new Set(constraints.filter(c => c.kind === 'fix' && !isPointFix(c)).flatMap(c => c.entityIds));
  for (const e of doc.entities) {
    if (isEntityLocked(e, doc)) fixed.add(e.id);
  }
  const entities = new Map(doc.entities.map(e => [e.id, e]));
  // An edit's held points (`options.pins`): the rules move the other ends, and one temporary rule per pin holds it.
  const pins = options?.pins?.filter(p => entities.has(p.entityId)) ?? [];
  let pinned: Map<string, Set<number>> | undefined;
  for (const p of pins) {
    if ('radius' in p) continue;
    pinned ??= new Map();
    let set = pinned.get(p.entityId);
    if (!set) pinned.set(p.entityId, set = new Set());
    set.add(p.index);
  }
  let smoothEnds: Map<string, Set<number>> | undefined;
  for (const c of constraints) {
    if (c.kind !== 'smooth' || c.entityIds.length < 2) continue;
    const e0 = entities.get(c.entityIds[0]);
    const e1 = entities.get(c.entityIds[1]);
    if (!e0 || !e1) continue;
    const sel = closestIndices(e0, e1, c.pointIndices ?? [], false);
    const mark = (e: CadEntity, idx: number | undefined) => {
      if (e.type !== 'spline' || (idx !== 0 && idx !== 1)) return;
      smoothEnds ??= new Map();
      let set = smoothEnds.get(e.id);
      if (!set) smoothEnds.set(e.id, set = new Set());
      set.add(idx);
    };
    mark(e0, sel[0]);
    mark(e1, sel[1]);
  }
  const rules = constraints.map(c => compile(c, entities, fixed, values, options?.priorityEntityIds, pinned, smoothEnds));
  const ruleCount = rules.length;
  // The pins' own rules are only needed once a rule has moved something (until then the geometry is the edit).
  let pinsCompiled = pins.length === 0;
  const tolerance = Number.isFinite(tol) ? Math.max(0, tol) : CONSTRAINT_SOLVE_TOLERANCE;
  const limit = Number.isFinite(maxIter) ? Math.max(0, Math.floor(maxIter)) : 160;
  const residual = (r: Rule) => {
    const error = r(measure, false);
    return Number.isFinite(error) ? error : Infinity;
  };
  let canAdvance = false;
  const put: Put = e => { entities.set(e.id, e); canAdvance = true; };
  const relaxAt = options?.priorityRelaxIter ?? DEFAULT_PRIORITY_RELAX_ITER;
  const stallWindow = options?.stallWindow && options.stallWindow > 0 ? Math.floor(options.stallWindow) : 0;
  const passErrors: number[] = [];
  let iterations = 0, satisfiedCount = 0, maxError = 0;
  // One pass both measures and corrects each rule in Gauss-Seidel order (the same corrections as a separate check
  // pass followed by a correction pass, with half the residual evaluations). A pass that writes nothing measured the
  // final geometry, so its counts are exact; when the budget is used up, one last pass only measures.
  let measureOnly = limit === 0;
  let relaxFrom = relaxAt;
  let pinsMet = true;
  for (;;) {
    satisfiedCount = 0; maxError = 0; pinsMet = true;
    canAdvance = false;
    const relaxPriority = iterations >= relaxFrom;
    for (let r = 0; r < rules.length; r++) {
      const rule = rules[r];
      const error = residual(rule);
      if (error <= tolerance) {
        if (r < ruleCount) satisfiedCount++;
      } else {
        if (r >= ruleCount) pinsMet = false;
        if (!measureOnly && Number.isFinite(error)) rule(put, iterations > 0, relaxPriority);
      }
      maxError = Math.max(maxError, error);
    }
    if (measureOnly || !canAdvance) break;
    if (!pinsCompiled) {
      pinsCompiled = true;
      for (const c of pinRules(pins)) rules.push(compile(c, entities, fixed, values));
    }
    iterations++;
    if (stallWindow) {
      // A pinned solve that stops improving while the edited objects lead lets them follow at once; when it stalls
      // again the rules do not allow the edit, so it gives up instead of using the whole budget.
      passErrors.push(maxError);
      const k = passErrors.length - 1 - stallWindow;
      if (k >= 0 && maxError > STALL_RATIO * passErrors[k]) {
        if (iterations < relaxFrom) {
          relaxFrom = iterations;
          passErrors.length = 0;
        } else measureOnly = true;
      }
    }
    if (iterations === limit) measureOnly = true;
  }
  const updated = { ...doc, entities: doc.entities.map(e => entities.get(e.id)!), parameters: resolved };
  const finalDoc = options?.skipAssociativeSync ? updated : syncAssociativeDimensions(syncAssociativeHatches(updated));
  return { doc: finalDoc, iterations, maxError,
    converged: satisfiedCount === ruleCount && pinsMet, satisfiedCount, totalCount: ruleCount };
}

/** Share of the shorter edge that an open corner of a rough sketch may gap and still be joined by Auto constrain. */
export const AUTO_CORNER_GAP_SHARE = 0.05;

/** Return newly inferred constraints for the selected entities. Re-running on
 * a document that already contains the suggestions is idempotent. */
export function autoConstrainEntities(doc: CadDocument, entityIds: readonly string[], tol = 1e-5): ParametricConstraint[] {
  const requested = new Set(entityIds);
  const entities = doc.entities.filter(e => requested.has(e.id) && isEntityVisible(e, doc) && !isEntityLocked(e, doc));
  const lookup = new Map(entities.map(e => [e.id, e]));
  const result: ParametricConstraint[] = [];
  function key(c: Pick<ParametricConstraint, 'kind' | 'entityIds' | 'pointIndices'>) {
    if (c.entityIds.length === 1) {
      return JSON.stringify([c.kind, c.entityIds, lookup.get(c.entityIds[0])?.type === 'line' ? [] : c.pointIndices ?? []]);
    }
    const references = c.entityIds.map((id, k) => {
      const isEdge = ['parallel', 'perpendicular', 'equal'].includes(c.kind);
      const i = isEdge && lookup.get(id)?.type !== 'polyline' ? null : c.pointIndices?.[k] ?? null;
      return JSON.stringify([id, i]);
    }).sort();
    return JSON.stringify([c.kind, references]);
  }
  const seen = new Set(doc.constraints?.map(key));
  function suggest(kind: GeometricConstraintKind, ids: string[], pointIndices?: number[]) {
    const spec = { category: 'geometric' as const, kind, entityIds: ids, ...(pointIndices && { pointIndices }) };
    const k = key(spec);
    if (seen.has(k)) return;
    seen.add(k);
    result.push({ id: createId('constraint'), ...spec });
  }
  const features = entities.map(e => {
    const pts = indices(e).map(i => ({ i, p: point(e, i) })).filter((f): f is { i: number; p: Point2D } => !!f.p);
    const edges: Edge[] = [];
    const count = e.type === 'polyline' ? e.vertices.length - (e.closed ? 0 : 1) : 1;
    for (let i = 0; i < count; i++) {
      const seg = edge(e, i);
      if (!seg || seg.length <= tol || (e.type === 'polyline' && e.vertices[i].bulge)) continue;
      edges.push(seg);
      const endpoints = e.type === 'polyline' ? [seg.i, seg.j] : undefined;
      if (Math.abs(seg.p.y - seg.q.y) <= tol) suggest('horizontal', [e.id], endpoints);
      if (Math.abs(seg.p.x - seg.q.x) <= tol) suggest('vertical', [e.id], endpoints);
    }
    return { e, pts, edges };
  });
  for (let i = 0; i < features.length; i++) {
    const a = features[i];
    for (const b of features.slice(i + 1)) {
      const ids = [a.e.id, b.e.id];
      const circles = round(a.e) && round(b.e);
      if (round(a.e) && round(b.e)) {
        if (dist(a.e.center, b.e.center) <= tol) suggest('concentric', ids);
        if (Math.abs(a.e.radius - b.e.radius) <= tol) suggest('equal', ids);
      }
      for (const p of a.pts) for (const q of b.pts) {
        if (circles && p.i === 2 && q.i === 2) continue;
        if (dist(p.p, q.p) <= tol) suggest('coincident', ids, [p.i, q.i]);
      }
      for (const s of a.edges) for (const t of b.edges) {
        const segments = a.e.type === 'polyline' || b.e.type === 'polyline' ? [s.i, t.i] : undefined;
        const turn = s.angle - t.angle;
        if (Math.abs(Math.sin(turn)) <= tol) suggest('parallel', ids, segments);
        if (Math.abs(Math.cos(turn)) <= tol) suggest('perpendicular', ids, segments);
        if (Math.abs(s.length - t.length) <= tol) suggest('equal', ids, segments);
      }
    }
  }
  joinNearCorners(doc, entities, tol, suggest);
  return result;
}

/**
 * Corners of a rough sketch: two free ends that almost meet are joined too, not only ends that meet exactly
 * (bindinger-valg-01). An end is free when no other end touches it and no rule joins it yet. Two free ends are joined
 * when each is the other's nearest free end and the gap is at most AUTO_CORNER_GAP_SHARE of the shorter of the two
 * edges, so separate parts and ends far apart stay as they are.
 */
function joinNearCorners(
  doc: CadDocument,
  entities: readonly CadEntity[],
  tol: number,
  suggest: (kind: GeometricConstraintKind, ids: string[], pointIndices?: number[]) => void,
): void {
  type End = { id: string; i: number; p: Point2D; reach: number };
  const ends: End[] = [];
  for (const e of entities) {
    if (e.type === 'line') {
      const l = dist(e.p1, e.p2);
      ends.push({ id: e.id, i: 0, p: e.p1, reach: l }, { id: e.id, i: 1, p: e.p2, reach: l });
    } else if (e.type === 'arc') {
      const { start, end } = arcEndpoints(e);
      const l = e.radius * arcSweepCCW(e.startAngle, e.endAngle);
      ends.push({ id: e.id, i: 0, p: start, reach: l }, { id: e.id, i: 1, p: end, reach: l });
    } else if (e.type === 'polyline' && !e.closed && e.vertices.length > 1) {
      const n = e.vertices.length - 1;
      ends.push({ id: e.id, i: 0, p: e.vertices[0], reach: dist(e.vertices[0], e.vertices[1]) });
      ends.push({ id: e.id, i: n, p: e.vertices[n], reach: dist(e.vertices[n], e.vertices[n - 1]) });
    }
  }
  if (ends.length < 2) return;
  const joined = new Set<string>();
  for (const c of doc.constraints ?? []) {
    if (c.kind !== 'coincident') continue;
    c.entityIds.forEach((id, k) => {
      const i = c.pointIndices?.[k];
      if (i !== undefined) joined.add(`${id}#${i}`);
    });
  }
  const free = ends.filter((a) => !joined.has(`${a.id}#${a.i}`) && !ends.some((b) => b !== a && dist(a.p, b.p) <= tol));
  const nearest = (a: End): End | null => {
    let best: End | null = null;
    let bestD = Infinity;
    for (const b of free) {
      if (b.id === a.id) continue;
      const d = dist(a.p, b.p);
      if (d < bestD) {
        best = b;
        bestD = d;
      }
    }
    return best && bestD <= AUTO_CORNER_GAP_SHARE * Math.min(a.reach, best.reach) ? best : null;
  };
  const done = new Set<End>();
  for (const a of free) {
    if (done.has(a)) continue;
    const b = nearest(a);
    if (!b || done.has(b) || nearest(b) !== a) continue;
    done.add(a);
    done.add(b);
    suggest('coincident', [a.id, b.id], [a.i, b.i]);
  }
}

export function deleteConstraintsForEntities(doc: CadDocument, entityIds?: readonly string[]): CadDocument {
  const selected = new Set(entityIds);
  const previous = doc.constraints ?? [];
  const constraints = entityIds ? previous.filter(c => !c.entityIds.some(id => selected.has(id))) : [];
  return constraints.length === previous.length ? doc : { ...doc, constraints };
}

/**
 * Remove constraints whose referenced entities no longer exist in `doc.entities` — and sketch-dimension rules whose
 * dimension was deleted (the dimension and its driving rule are one object for the user).
 */
export function pruneOrphanedConstraints(doc: CadDocument): CadDocument {
  const previous = doc.constraints ?? [];
  if (previous.length === 0) return doc;
  const liveIds = new Set(doc.entities.map(e => e.id));
  const constraints = previous.filter(c =>
    c.entityIds.length > 0 && c.entityIds.every(id => liveIds.has(id)) && (!c.dimensionId || liveIds.has(c.dimensionId)));
  return constraints.length === previous.length ? doc : { ...doc, constraints };
}

/** How many rules a delete of these objects takes away: the same rules `pruneOrphanedConstraints` drops. */
export function countRulesUsing(doc: CadDocument, ids: ReadonlySet<string>): number {
  let n = 0;
  for (const c of doc.constraints ?? []) {
    if (c.entityIds.some((id) => ids.has(id)) || (c.dimensionId !== undefined && ids.has(c.dimensionId))) n++;
  }
  return n;
}

/** One history line naming how many rules went with the removed objects, or nothing when none did. */
export function rulesRemovedLogs(cmd: string, n: number): string[] {
  return n > 0 ? [paramMsg('rulesRemovedWith', { cmd, n })] : [];
}

/**
 * Returns true if an edit collapsed a previously non-degenerate line, polyline edge, circle, or arc
 * to zero (or near-zero when `strictOnly = false`) length/radius.
 */
export function hasCollapsedEntityGeometry(prevE: CadEntity, nextE: CadEntity, strictOnly = false): boolean {
  if (prevE.type === 'line' && nextE.type === 'line') {
    const pLen = Math.hypot(prevE.p2.x - prevE.p1.x, prevE.p2.y - prevE.p1.y);
    const nLen = Math.hypot(nextE.p2.x - nextE.p1.x, nextE.p2.y - nextE.p1.y);
    if (pLen > 1e-6 && nLen < 1e-6) return true;
    return !strictOnly && pLen > 1e-4 && nLen < Math.min(1e-4, pLen * 1e-3);
  }
  if ((prevE.type === 'circle' || prevE.type === 'arc') && nextE.type === prevE.type) {
    if (prevE.radius > 1e-6 && nextE.radius < 1e-6) return true;
    return !strictOnly && prevE.radius > 1e-4 && nextE.radius < Math.min(1e-4, prevE.radius * 1e-3);
  }
  if (prevE.type === 'polyline' && nextE.type === 'polyline' && prevE.vertices.length === nextE.vertices.length) {
    const n = prevE.vertices.length;
    if (n < 2) return false;
    // Pure vertex reversal (`REVERSE` / `PEDIT Reverse`) never creates a new collapse, even if a pre-existing zero-length edge moves index.
    let exactReverse = true;
    for (let i = 0; i < n; i++) {
      const a = prevE.vertices[i];
      const b = nextE.vertices[n - 1 - i];
      if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) {
        exactReverse = false;
        break;
      }
    }
    if (exactReverse) return false;
    const segCount = prevE.closed ? n : n - 1;
    for (let i = 0; i < segCount; i++) {
      const j = (i + 1) % n;
      const pLen = Math.hypot(
        prevE.vertices[j].x - prevE.vertices[i].x,
        prevE.vertices[j].y - prevE.vertices[i].y,
      );
      const nLen = Math.hypot(
        nextE.vertices[j].x - nextE.vertices[i].x,
        nextE.vertices[j].y - nextE.vertices[i].y,
      );
      if (pLen > 1e-6 && nLen < 1e-6) return true;
      if (!strictOnly && pLen > 1e-4 && nLen < Math.min(1e-4, pLen * 1e-3)) return true;
    }
  }
  return false;
}

/**
 * Returns true if any entity participating in an active constraint in `nextDoc` was collapsed
 * from non-degenerate geometry in `prevDoc` to zero/near-zero length or radius.
 */
export function hasCollapsedConstrainedEntity(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  strictOnly = true,
): boolean {
  const constraints = nextDoc.constraints;
  if (!constraints || constraints.length === 0 || nextDoc.entities === prevDoc.entities) return false;
  const constrainedIds = new Set<string>();
  for (const c of constraints) {
    for (const id of c.entityIds) constrainedIds.add(id);
  }
  const prevById = new Map(prevDoc.entities.map((e) => [e.id, e]));
  for (const e of nextDoc.entities) {
    if (!constrainedIds.has(e.id)) continue;
    const prevE = prevById.get(e.id);
    if (prevE && prevE !== e && hasCollapsedEntityGeometry(prevE, e, strictOnly)) return true;
  }
  return false;
}
