import type {
  ArcEntity,
  CadDocument,
  CadEntity,
  CircleEntity,
  DimensionalConstraintKind,
  GeometricConstraintKind,
  LineEntity,
  ParametricConstraint,
  PolylineEntity,
} from '../core/types';
import type { GuideRay, SnapResult } from '../core/snap';
import { isEntityLocked, isEntityVisible } from '../core/colors';
import { createId } from '../core/entityOps';
import {
  angleOf,
  arcEndpoints,
  arcFrom3Points,
  arcFromStartCenterEnd,
  buildRectangFromCorners,
  bulgeToArc,
  closestPointOnArc,
  DEG2RAD,
  dist,
  distPointToSegment,
  midpoint,
  normalizeAngleSigned,
  polarPoint,
  RAD2DEG,
  signedDistPointToLine,
  sub,
  type Point2D,
} from '../geom/index';
import {
  analyzeParametricDof,
  compactPolylinesForSolve,
  hasCompactedClosingEdgeCollapse,
  hasExceededMaxDisplacement,
  solveConstraintsSafe,
} from './dofAnalyzer';
import {
  extractConstraintComponent,
  hasCollapsedConstrainedEntity,
  resolveCoincidentPointIndices,
  solveConstraints,
} from './solver';

export type ConstraintKind = GeometricConstraintKind | DimensionalConstraintKind;

export interface InferredConstraintPreview {
  kind: ConstraintKind;
  glyph: string;
  label: string;
  anchorWorld: Point2D;
  targetEntityId?: string;
  targetPointIndex?: number;
  sourcePointIndex?: number;
  /** Optional second point index on the source entity (e.g. polyline segment end vertex) */
  sourceEndPointIndex?: number;
  guideRay?: GuideRay;
}

export interface LiveInferenceInput {
  commandName: string;
  commandStep: number;
  commandMode?: string;
  /** Optional numeric command options (e.g. RECTANG [chamfer, fillet, rotationDeg]) */
  commandNumbers?: readonly number[];
  commandPoints: readonly Point2D[];
  polyVerts?: readonly { x: number; y: number; bulge?: number }[];
  basePoint: Point2D | null;
  cursorWorld: Point2D;
  snap: SnapResult | null;
  /** Snap captured at command start (step 0) so step-1 start badges match commit 1:1 */
  startSnap?: SnapResult | null;
  /** Snap captured at explicit ARC center pick (CSE/SCE) so step-2 concentric checks match commit 1:1 */
  centerSnap?: SnapResult | null;
  /** True when the command's start point was entered via explicit typed coordinates (tightens ambient preview tolerance to 1e-6). */
  startWasTyped?: boolean;
  /** True when an ARC command's center point was entered via explicit typed coordinates (tightens ambient concentric preview tolerance to 1e-6). */
  centerWasTyped?: boolean;
  doc: CadDocument;
  zoom: number;
  suppressed?: boolean;
  /** True when the start point (step 0 or current PLINE vertex) was placed with Ctrl held so start-point coincidence is omitted in preview */
  suppressStartCoincident?: boolean;
  /** Earlier PLINE segment indices placed with Ctrl held (omitted at commit) */
  suppressedSegmentIndices?: readonly number[];
  /** Earlier PLINE vertex indices placed with Ctrl held (omitted at commit) */
  suppressedVertexIndices?: readonly number[];
  /** Accumulated previews from earlier vertices of multi-step commands (e.g. PLINE intermediate circle-center snaps) */
  accumulatedPreviews?: readonly InferredConstraintPreview[];
  hoveredLine?: LineEntity | null;
}

export interface LiveInferenceResult {
  point: Point2D;
  inferred: InferredConstraintPreview[];
  guides: GuideRay[];
  suppressed: boolean;
}

export interface AutoDimHint {
  length?: number;
  angleDeg?: number;
  radius?: number;
  diameter?: number;
  rectWidth?: number;
  rectHeight?: number;
  plineSegmentDims?: Array<{ segIndex: number; length?: number; angleDeg?: number }>;
}

export const MAX_INFERRED_PLINE_SEGMENTS = 12;

export interface CreateInferredOptions {
  startSnap?: SnapResult | null;
  endSnap?: SnapResult | null;
  centerSnap?: SnapResult | null;
  /** Live preview constraints captured at click time so commit matches preview 1:1 */
  inferredPreviews?: readonly InferredConstraintPreview[];
  /** Polyline segment indices where the user held Ctrl to suppress constraint inference */
  suppressedSegmentIndices?: ReadonlySet<number>;
  /** Vertex indices (0=start, 1=end, 2=arc center, or polyline vertex index) where user held Ctrl to suppress coincidences */
  suppressedVertexIndices?: ReadonlySet<number>;
  autoDim?: AutoDimHint | null;
  tol?: number;
  /** Explicit RECTANG classification so closed 4-vertex PLINE never triggers opposite-corner fallback and cut corners are skipped. */
  rectangMode?: 'sharp' | 'cut';
  /** Skip center coincidence/tangent fallbacks for circles/arcs whose center is derived from rim picks (2P/3P/TTR, ARC 3P/CONT/SER/SEA/SED). */
  skipCenterCoincident?: boolean;
  /** Restrict LINE/RECTANG H/V inference to exact 0°/90° edges (1e-9) so explicit typed coordinates or non-cardinal rotations are never flattened. */
  exactAxisHVOnly?: boolean;
  /** Polyline segment indices entered via explicit typed coordinates (restricted to exact 0°/90° H/V at 1e-9). */
  exactAxisSegIndices?: ReadonlySet<number>;
  /** Start/center point was entered as an explicit typed coordinate -> tighten ambient coincidence tolerance to 1e-6. */
  startExactTol?: boolean;
  /** End/opposite-corner point was entered as an explicit typed coordinate -> tighten ambient coincidence tolerance to 1e-6. */
  endExactTol?: boolean;
  /** Explicit ARC center point was entered as a typed coordinate -> tighten ambient concentric tolerance to 1e-6. */
  centerExactTol?: boolean;
  /** True when ARC endpoint normalization swapped clicked start (0) and clicked end (1). */
  swappedEndpoints?: boolean;
}

export interface QuickConstraintOption {
  category: 'geometric' | 'dimensional';
  kind: ConstraintKind;
  glyph: string;
  label: string;
  shortLabel: string;
}

const INFER_GLYPHS: Record<ConstraintKind, string> = {
  coincident: '●',
  collinear: '╱',
  concentric: '◎',
  fix: '🔒',
  parallel: '∥',
  perpendicular: '⊥',
  horizontal: 'H',
  vertical: 'V',
  tangent: 'T',
  smooth: '≈',
  symmetric: '⋈',
  equal: '=',
  distance: 'd',
  horizontalDist: 'dx',
  verticalDist: 'dy',
  radius: 'R',
  diameter: 'Ø',
  angle: '∠',
};

const INFER_ANGLE_TOL_DEG = 3.5;
const INFER_ANGLE_TOL_SIN = Math.sin(INFER_ANGLE_TOL_DEG * DEG2RAD);
const COMMIT_ANGLE_TOL_SIN = 1e-3;
const MAX_TOTAL_SCAN = 400;

const HARD_POINT_SNAP_KINDS = new Set([
  'endpoint',
  'midpoint',
  'center',
  'geometricCenter',
  'quadrant',
  'intersection',
  'perpendicular',
  'tangent',
  'node',
  'insertion',
]);

const TRACKING_SNAP_KINDS = new Set(['polar', 'otrack']);

function isRound(e: CadEntity): e is CircleEntity | ArcEntity {
  return e.type === 'circle' || e.type === 'arc';
}

function isLinear(e: CadEntity): e is LineEntity | PolylineEntity {
  return e.type === 'line' || e.type === 'polyline';
}

export function isConstrainableEntity(e: CadEntity): boolean {
  return (
    e.type === 'line' ||
    e.type === 'polyline' ||
    e.type === 'circle' ||
    e.type === 'arc' ||
    e.type === 'spline' ||
    e.type === 'point'
  );
}

/** Shared entity-type & arity compatibility validator used by `GC*`, `DC*`, and Quick-Constrain. */
export function isEntityCompatibleForConstraint(
  kind: ConstraintKind,
  entity: CadEntity,
  slotIndex = 0,
  prevEntities: readonly CadEntity[] = [],
): boolean {
  if (!isConstrainableEntity(entity)) return false;
  switch (kind) {
    case 'fix':
      return true;
    case 'horizontal':
    case 'vertical':
      if (slotIndex === 0 && prevEntities.length === 0) {
        return entity.type === 'line' || (entity.type === 'polyline' && entity.vertices.length >= 2) || entity.type === 'arc' || entity.type === 'spline';
      }
      return true;
    case 'parallel':
    case 'perpendicular':
    case 'collinear':
      return entity.type === 'line' || (entity.type === 'polyline' && entity.vertices.length >= 2);
    case 'concentric':
    case 'radius':
    case 'diameter':
      return isRound(entity);
    case 'equal': {
      const valid = isLinear(entity) || isRound(entity);
      if (!valid) return false;
      if (slotIndex > 0 && prevEntities[0]) {
        return isRound(prevEntities[0]) ? isRound(entity) : isLinear(entity);
      }
      return true;
    }
    case 'tangent': {
      if (!(isLinear(entity) || isRound(entity))) return false;
      if (slotIndex > 0 && prevEntities[0]) {
        // At least one of the pair must be a circle or arc
        return isRound(prevEntities[0]) || isRound(entity);
      }
      return true;
    }
    case 'smooth':
      return entity.type === 'line' || entity.type === 'arc' || entity.type === 'spline' || (entity.type === 'polyline' && entity.vertices.length >= 2);
    case 'symmetric': {
      if (slotIndex === 1 && prevEntities[0]) {
        return entity.type === prevEntities[0].type;
      }
      if (slotIndex === 2) {
        return isLinear(entity);
      }
      return true;
    }
    case 'angle':
      return isLinear(entity);
    case 'coincident':
    case 'distance':
    case 'horizontalDist':
    case 'verticalDist':
      return true;
    default:
      return false;
  }
}

/** Return solver-compatible endpoint/anchor points for an entity. */
export function entityConstraintPoints(
  e: CadEntity,
  includeCenter = true,
): Array<{ index: number; point: Point2D }> {
  switch (e.type) {
    case 'line':
      return [
        { index: 0, point: e.p1 },
        { index: 1, point: e.p2 },
      ];
    case 'polyline':
      return e.vertices.map((v, i) => ({ index: i, point: { x: v.x, y: v.y } }));
    case 'circle':
      return includeCenter ? [{ index: 2, point: e.center }] : [];
    case 'arc': {
      const ends = arcEndpoints(e);
      return includeCenter
        ? [
            { index: 0, point: ends.start },
            { index: 1, point: ends.end },
            { index: 2, point: e.center },
          ]
        : [
            { index: 0, point: ends.start },
            { index: 1, point: ends.end },
          ];
    }
    case 'spline':
      if (e.points.length < 2) return [];
      return [
        { index: 0, point: e.points[0] },
        { index: 1, point: e.points[e.points.length - 1] },
      ];
    case 'point':
      return [{ index: 0, point: e.position }];
    default:
      return [];
  }
}

/** Pick the closest solver point index on `entity` to a world click coordinate. */
export function closestEndpointIndex(entity: CadEntity, clickPt: Point2D, includeCenter = true): number | undefined {
  const pts = entityConstraintPoints(entity, includeCenter);
  let bestIdx: number | undefined;
  let bestDist = Infinity;
  for (const item of pts) {
    const d = dist(clickPt, item.point);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = item.index;
    }
  }
  return bestIdx;
}

/** Pick the closest segment (straight or bulged arc) start/end vertex indices on a polyline to a click coordinate. */
export function closestPolylineEdgeIndices(poly: PolylineEntity, clickPt: Point2D): [number, number] | undefined {
  const n = poly.vertices.length;
  if (n < 2) return undefined;
  const segCount = poly.closed ? n : n - 1;
  let bestPair: [number, number] | undefined;
  let bestDist = Infinity;
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    const p = poly.vertices[i];
    const q = poly.vertices[j];
    const b = p.bulge ?? 0;
    const arc = Math.abs(b) > 1e-7 ? bulgeToArc(p, q, b) : null;
    const d = arc ? closestPointOnArc(clickPt, arc).dist : distPointToSegment(clickPt, p, q);
    if (d < bestDist) {
      bestDist = d;
      bestPair = [i, j];
    }
  }
  return bestPair;
}

interface PolylineVertexIndex {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  px: Float64Array;
  py: Float64Array;
  order: Int32Array;
  nodeMinX: Float64Array;
  nodeMaxX: Float64Array;
  nodeMinY: Float64Array;
  nodeMaxY: Float64Array;
  nodeLeft: Int32Array;
  nodeRight: Int32Array;
  nodeStart: Int32Array;
  nodeEnd: Int32Array;
  root: number;
}

const POLYLINE_VERTEX_INDEX_CACHE = new WeakMap<PolylineEntity['vertices'], PolylineVertexIndex>();

function nthVertexIndex(order: Int32Array, coords: Float64Array, lo: number, hi: number, target: number): void {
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

function getPolylineVertexIndex(vertices: PolylineEntity['vertices']): PolylineVertexIndex {
  const cached = POLYLINE_VERTEX_INDEX_CACHE.get(vertices);
  if (cached) return cached;

  const n = vertices.length;
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  const order = new Int32Array(n);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = vertices[i];
    px[i] = v.x;
    py[i] = v.y;
    order[i] = i;
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }

  const LEAF = 16;
  const maxNodes = Math.ceil(n / 2) + 8;
  const nodeMinX = new Float64Array(maxNodes);
  const nodeMaxX = new Float64Array(maxNodes);
  const nodeMinY = new Float64Array(maxNodes);
  const nodeMaxY = new Float64Array(maxNodes);
  const nodeLeft = new Int32Array(maxNodes);
  const nodeRight = new Int32Array(maxNodes);
  const nodeStart = new Int32Array(maxNodes);
  const nodeEnd = new Int32Array(maxNodes);
  let nodeCount = 0;

  const build = (lo: number, hi: number): number => {
    const u = nodeCount++;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let k = lo; k < hi; k++) {
      const idx = order[k];
      const x = px[idx];
      const y = py[idx];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    nodeMinX[u] = x0;
    nodeMaxX[u] = x1;
    nodeMinY[u] = y0;
    nodeMaxY[u] = y1;
    if (hi - lo <= LEAF || (x1 === x0 && y1 === y0)) {
      nodeLeft[u] = -1;
      nodeRight[u] = -1;
      nodeStart[u] = lo;
      nodeEnd[u] = hi;
      return u;
    }
    const mid = (lo + hi) >>> 1;
    nthVertexIndex(order, x1 - x0 >= y1 - y0 ? px : py, lo, hi, mid);
    nodeLeft[u] = build(lo, mid);
    nodeRight[u] = build(mid, hi);
    return u;
  };

  const root = build(0, n);
  const idxObj: PolylineVertexIndex = {
    minX,
    maxX,
    minY,
    maxY,
    px,
    py,
    order,
    nodeMinX,
    nodeMaxX,
    nodeMinY,
    nodeMaxY,
    nodeLeft,
    nodeRight,
    nodeStart,
    nodeEnd,
    root,
  };
  POLYLINE_VERTEX_INDEX_CACHE.set(vertices, idxObj);
  return idxObj;
}

const POLY_QUERY_STACK = new Int32Array(64);

function findNearestPolyVertexWithin(
  vertices: PolylineEntity['vertices'],
  targetPt: Point2D,
  tol: number,
  currentBestDist: number,
): { index: number; dist: number } | null {
  const n = vertices.length;
  if (n === 0) return null;
  const tx = targetPt.x;
  const ty = targetPt.y;
  let bestDist = Math.min(tol, currentBestDist);
  let bestIdx = -1;

  if (n < 128) {
    for (let i = 0; i < n; i++) {
      const v = vertices[i];
      const dx = tx - v.x;
      if (dx > bestDist || dx < -bestDist) continue;
      const dy = ty - v.y;
      if (dy > bestDist || dy < -bestDist) continue;
      const d = Math.hypot(dx, dy);
      if (d <= tol && (bestIdx === -1 ? d <= bestDist : d < bestDist)) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx >= 0 ? { index: bestIdx, dist: bestDist } : null;
  }

  const idx = getPolylineVertexIndex(vertices);
  if (idx.minX - tx > bestDist || tx - idx.maxX > bestDist || idx.minY - ty > bestDist || ty - idx.maxY > bestDist) {
    return null;
  }

  let sp = 0;
  POLY_QUERY_STACK[sp++] = idx.root;
  while (sp > 0) {
    const u = POLY_QUERY_STACK[--sp];
    if (
      idx.nodeMinX[u] - tx > bestDist ||
      tx - idx.nodeMaxX[u] > bestDist ||
      idx.nodeMinY[u] - ty > bestDist ||
      ty - idx.nodeMaxY[u] > bestDist
    ) {
      continue;
    }
    const left = idx.nodeLeft[u];
    if (left === -1) {
      const end = idx.nodeEnd[u];
      for (let k = idx.nodeStart[u]; k < end; k++) {
        const vi = idx.order[k];
        const dx = tx - idx.px[vi];
        const dy = ty - idx.py[vi];
        const d = Math.hypot(dx, dy);
        if (d <= tol && (bestIdx === -1 ? d <= bestDist : d < bestDist || (d === bestDist && vi < bestIdx))) {
          bestDist = d;
          bestIdx = vi;
        }
      }
    } else {
      POLY_QUERY_STACK[sp++] = idx.nodeRight[u];
      POLY_QUERY_STACK[sp++] = left;
    }
  }
  return bestIdx >= 0 ? { index: bestIdx, dist: bestDist } : null;
}

/** Zero-allocation lookup of a single constraint point on `ent` near `targetPt` (with optional preferred index). */
function resolveEntityPointNear(
  ent: CadEntity,
  hintPointIndex: number | undefined,
  targetPt: Point2D,
  tol: number,
  includeCenter = false,
): { index: number; point: Point2D } | null {
  const tx = targetPt.x;
  const ty = targetPt.y;
  const within = (x: number, y: number): boolean => {
    const dx = tx - x;
    if (dx > tol || dx < -tol) return false;
    const dy = ty - y;
    if (dy > tol || dy < -tol) return false;
    return Math.hypot(dx, dy) <= tol;
  };
  switch (ent.type) {
    case 'polyline': {
      if (hintPointIndex !== undefined) {
        const v = ent.vertices[hintPointIndex];
        if (v && within(v.x, v.y)) return { index: hintPointIndex, point: { x: v.x, y: v.y } };
      }
      const hit = findNearestPolyVertexWithin(ent.vertices, targetPt, tol, tol);
      if (hit) {
        const v = ent.vertices[hit.index];
        return { index: hit.index, point: { x: v.x, y: v.y } };
      }
      return null;
    }
    case 'line': {
      if (hintPointIndex === 0 && within(ent.p1.x, ent.p1.y)) return { index: 0, point: ent.p1 };
      if (hintPointIndex === 1 && within(ent.p2.x, ent.p2.y)) return { index: 1, point: ent.p2 };
      if (within(ent.p1.x, ent.p1.y)) return { index: 0, point: ent.p1 };
      if (within(ent.p2.x, ent.p2.y)) return { index: 1, point: ent.p2 };
      return null;
    }
    case 'point':
      return within(ent.position.x, ent.position.y) ? { index: 0, point: ent.position } : null;
    case 'circle':
      return includeCenter && within(ent.center.x, ent.center.y) ? { index: 2, point: ent.center } : null;
    case 'arc': {
      if (includeCenter && hintPointIndex === 2 && within(ent.center.x, ent.center.y)) {
        return { index: 2, point: ent.center };
      }
      const ends = arcEndpoints(ent);
      if (hintPointIndex === 0 && within(ends.start.x, ends.start.y)) return { index: 0, point: ends.start };
      if (hintPointIndex === 1 && within(ends.end.x, ends.end.y)) return { index: 1, point: ends.end };
      if (within(ends.start.x, ends.start.y)) return { index: 0, point: ends.start };
      if (within(ends.end.x, ends.end.y)) return { index: 1, point: ends.end };
      if (includeCenter && within(ent.center.x, ent.center.y)) return { index: 2, point: ent.center };
      return null;
    }
    case 'spline': {
      if (ent.points.length < 2) return null;
      const p0 = ent.points[0];
      const p1 = ent.points[ent.points.length - 1];
      if (hintPointIndex === 0 && within(p0.x, p0.y)) return { index: 0, point: p0 };
      if (hintPointIndex === 1 && within(p1.x, p1.y)) return { index: 1, point: p1 };
      if (within(p0.x, p0.y)) return { index: 0, point: p0 };
      if (within(p1.x, p1.y)) return { index: 1, point: p1 };
      return null;
    }
    default:
      return null;
  }
}

const ENTITY_BY_ID_CACHE = new WeakMap<readonly CadEntity[], Map<string, CadEntity>>();

function getEntityByIdMap(entities: readonly CadEntity[]): Map<string, CadEntity> {
  let map = ENTITY_BY_ID_CACHE.get(entities);
  if (!map) {
    map = new Map<string, CadEntity>();
    for (const e of entities) map.set(e.id, e);
    ENTITY_BY_ID_CACHE.set(entities, map);
  }
  return map;
}

/** Resolve a direct snap hit to a coincident target in O(1) without scanning doc.entities or allocating vertex arrays. */
function resolveSnapCoincidentTarget(
  doc: CadDocument,
  snap: SnapResult | null | undefined,
  targetPt: Point2D,
  tol: number,
  excludeId?: string,
): { entity: CadEntity; pointIndex: number; point: Point2D } | null {
  if (!snap?.entityId || snap.entityId === excludeId) return null;
  if (snap.kind !== 'endpoint' && snap.kind !== 'node' && snap.kind !== 'center') return null;
  const ent = getEntityByIdMap(doc.entities).get(snap.entityId);
  if (!ent || !isEntityVisible(ent, doc) || !isConstrainableEntity(ent)) return null;
  const match = resolveEntityPointNear(ent, snap.pointIndex, targetPt, tol, snap.kind === 'center');
  return match ? { entity: ent, pointIndex: match.index, point: match.point } : null;
}

/** Find the closest existing entity endpoint/vertex/point within `tol` of `targetPt` (zero per-vertex allocation). */
export function findCoincidentTarget(
  doc: CadDocument,
  targetPt: Point2D,
  tol: number,
  excludeId?: string,
  includeCircleCenters = false,
): { entity: CadEntity; pointIndex: number; point: Point2D; dist: number } | null {
  let best: { entity: CadEntity; pointIndex: number; point: Point2D; dist: number } | null = null;
  const tx = targetPt.x;
  const ty = targetPt.y;
  const start = Math.max(0, doc.entities.length - MAX_TOTAL_SCAN);
  const consider = (e: CadEntity, index: number, px: number, py: number) => {
    const dx = tx - px;
    if (dx > tol || dx < -tol) return;
    const dy = ty - py;
    if (dy > tol || dy < -tol) return;
    const d = Math.hypot(dx, dy);
    if (d <= tol && (!best || d < best.dist)) {
      best = { entity: e, pointIndex: index, point: { x: px, y: py }, dist: d };
    }
  };
  for (let i = doc.entities.length - 1; i >= start; i--) {
    const e = doc.entities[i];
    if (e.id === excludeId || !isEntityVisible(e, doc) || !isConstrainableEntity(e)) continue;
    switch (e.type) {
      case 'line':
        consider(e, 0, e.p1.x, e.p1.y);
        consider(e, 1, e.p2.x, e.p2.y);
        break;
      case 'point':
        consider(e, 0, e.position.x, e.position.y);
        break;
      case 'circle':
        if (includeCircleCenters) consider(e, 2, e.center.x, e.center.y);
        break;
      case 'arc': {
        const ends = arcEndpoints(e);
        consider(e, 0, ends.start.x, ends.start.y);
        consider(e, 1, ends.end.x, ends.end.y);
        if (includeCircleCenters) consider(e, 2, e.center.x, e.center.y);
        break;
      }
      case 'spline':
        if (e.points.length >= 2) {
          consider(e, 0, e.points[0].x, e.points[0].y);
          const last = e.points[e.points.length - 1];
          consider(e, 1, last.x, last.y);
        }
        break;
      case 'polyline': {
        const hit = findNearestPolyVertexWithin(e.vertices, targetPt, tol, best ? best.dist : tol);
        if (hit && (!best || hit.dist < best.dist)) {
          const v = e.vertices[hit.index];
          best = { entity: e, pointIndex: hit.index, point: { x: v.x, y: v.y }, dist: hit.dist };
        }
        break;
      }
    }
  }
  return best;
}

/** Find the closest existing circle/arc center within `tol` of `targetPt`. */
function findConcentricTarget(
  doc: CadDocument,
  targetPt: Point2D,
  tol: number,
  excludeId?: string,
  hintSnap?: SnapResult | null,
): { entity: CircleEntity | ArcEntity; dist: number } | null {
  if (hintSnap?.kind === 'center' && hintSnap.entityId && hintSnap.entityId !== excludeId) {
    const ent = getEntityByIdMap(doc.entities).get(hintSnap.entityId);
    if (ent && isEntityVisible(ent, doc) && isRound(ent)) {
      const d = dist(targetPt, ent.center);
      if (d <= tol) return { entity: ent, dist: d };
    }
  }
  let best: { entity: CircleEntity | ArcEntity; dist: number } | null = null;
  const start = Math.max(0, doc.entities.length - MAX_TOTAL_SCAN);
  for (let i = doc.entities.length - 1; i >= start; i--) {
    const e = doc.entities[i];
    if (e.id === excludeId || !isEntityVisible(e, doc) || !isRound(e)) continue;
    const d = dist(targetPt, e.center);
    if (d <= tol && (!best || d < best.dist)) {
      best = { entity: e, dist: d };
    }
  }
  return best;
}

/** Find an existing line segment touching `anchorPt` that is angled (not purely H or V). */
function findConnectedAngledEdge(
  doc: CadDocument,
  anchorPt: Point2D,
  tol: number,
  excludeId?: string,
): { entityId: string; edgeIndex?: number; angle: number } | null {
  const start = Math.max(0, doc.entities.length - MAX_TOTAL_SCAN);
  for (let i = doc.entities.length - 1; i >= start; i--) {
    const e = doc.entities[i];
    if (e.id === excludeId || !isEntityVisible(e, doc)) continue;
    if (e.type === 'line') {
      if (dist(e.p1, anchorPt) <= tol || dist(e.p2, anchorPt) <= tol) {
        const lenSeg = dist(e.p1, e.p2);
        if (lenSeg <= 1e-6) continue;
        const ang = angleOf(sub(e.p2, e.p1));
        if (Math.abs(Math.sin(ang)) > 0.02 && Math.abs(Math.cos(ang)) > 0.02) {
          return { entityId: e.id, angle: ang };
        }
      }
    } else if (e.type === 'polyline' && e.vertices.length >= 2) {
      const n = e.vertices.length;
      const segCount = e.closed ? n : n - 1;
      const checkSeg = (s: number): { entityId: string; edgeIndex: number; angle: number } | null => {
        if (s < 0 || s >= segCount || e.vertices[s].bulge) return null;
        const p = e.vertices[s];
        const q = e.vertices[(s + 1) % n];
        if (dist(p, q) <= 1e-6) return null;
        const ang = angleOf(sub(q, p));
        if (Math.abs(Math.sin(ang)) > 0.02 && Math.abs(Math.cos(ang)) > 0.02) {
          return { entityId: e.id, edgeIndex: s, angle: ang };
        }
        return null;
      };
      if (n >= 128) {
        const idx = getPolylineVertexIndex(e.vertices);
        const ax = anchorPt.x;
        const ay = anchorPt.y;
        if (idx.minX - ax > tol || ax - idx.maxX > tol || idx.minY - ay > tol || ay - idx.maxY > tol) continue;
        // Visit EVERY vertex within `tol` and keep the lowest qualifying edge index so 128+ matches <128 identically!
        let bestSeg = Infinity;
        let bestMatch: { entityId: string; edgeIndex: number; angle: number } | null = null;
        let sp = 0;
        POLY_QUERY_STACK[sp++] = idx.root;
        while (sp > 0) {
          const u = POLY_QUERY_STACK[--sp];
          if (
            idx.nodeMinX[u] - ax > tol ||
            ax - idx.nodeMaxX[u] > tol ||
            idx.nodeMinY[u] - ay > tol ||
            ay - idx.nodeMaxY[u] > tol
          ) {
            continue;
          }
          const left = idx.nodeLeft[u];
          if (left === -1) {
            const end = idx.nodeEnd[u];
            for (let k = idx.nodeStart[u]; k < end; k++) {
              const vi = idx.order[k];
              if (Math.hypot(ax - idx.px[vi], ay - idx.py[vi]) > tol) continue;
              const prevSeg = vi > 0 ? vi - 1 : e.closed ? n - 1 : -1;
              if (prevSeg >= 0 && prevSeg < bestSeg) {
                const rPrev = checkSeg(prevSeg);
                if (rPrev) {
                  bestSeg = prevSeg;
                  bestMatch = rPrev;
                }
              }
              if (vi < segCount && vi < bestSeg) {
                const rNext = checkSeg(vi);
                if (rNext) {
                  bestSeg = vi;
                  bestMatch = rNext;
                }
              }
            }
          } else {
            POLY_QUERY_STACK[sp++] = idx.nodeRight[u];
            POLY_QUERY_STACK[sp++] = left;
          }
        }
        if (bestMatch) return bestMatch;
      } else {
        for (let s = 0; s < segCount; s++) {
          if (e.vertices[s].bulge) continue;
          const p = e.vertices[s];
          const q = e.vertices[(s + 1) % n];
          if (dist(p, anchorPt) <= tol || dist(q, anchorPt) <= tol) {
            const found = checkSeg(s);
            if (found) return found;
          }
        }
      }
    }
  }
  return null;
}

function isAxisAlignedAngle(angle: number, sinTol = INFER_ANGLE_TOL_SIN): 'horizontal' | 'vertical' | null {
  if (Math.abs(Math.sin(angle)) <= sinTol) return 'horizontal';
  if (Math.abs(Math.cos(angle)) <= sinTol) return 'vertical';
  return null;
}

interface FixedAnchorGraph {
  entitiesRef: readonly CadEntity[];
  layersRef: CadDocument['layers'];
  parametersRef: CadDocument['parameters'];
  currentLayer: string;
  entById: Map<string, CadEntity>;
  fixedEntityIds: Set<string>;
  /** All constraints incident to each entity ID for O(neighborhood) local boundary probe extraction */
  consByEnt: Map<string, ParametricConstraint[]>;
  /** Original document index per constraint ID to preserve exact Gauss-Seidel solve order */
  conOrder: Map<string, number>;
  /** Both-axis (X & Y) point-key adjacency (`entityId#ptIdx` -> neighbors) for indexed coincident & concentric links */
  pointAdj: Map<string, Array<{ id: string; ptIdx: number }>>;
  /** Single-axis Y links from `horizontal` constraints (`entityId#ptIdx` -> neighbors) */
  yAdj: Map<string, Array<{ id: string; ptIdx: number }>>;
  /** Single-axis X links from `vertical` constraints (`entityId#ptIdx` -> neighbors) */
  xAdj: Map<string, Array<{ id: string; ptIdx: number }>>;
  /** Unindexed coincident constraints resolved lazily at most once per document revision */
  unindexedByEnt: Map<string, ParametricConstraint[]>;
  resolvedUnindexed: Set<string>;
  /** Memoized reachability results per `axis:entityId#ptIdx` */
  axisFixedHopsMemo: Map<string, number>;
  hvProbeMemo: Map<string, boolean>;
}

const FIXED_ANCHOR_GRAPH_CACHE = new WeakMap<readonly ParametricConstraint[], FixedAnchorGraph>();

function getFixedAnchorGraph(doc: CadDocument): FixedAnchorGraph {
  const cons = doc.constraints ?? [];
  const cached = FIXED_ANCHOR_GRAPH_CACHE.get(cons);
  if (
    cached &&
    cached.entitiesRef === doc.entities &&
    cached.layersRef === doc.layers &&
    cached.parametersRef === doc.parameters &&
    cached.currentLayer === doc.currentLayer
  ) {
    return cached;
  }
  const entById = getEntityByIdMap(doc.entities);
  const lockedLayerNames = new Set<string>();
  for (const l of doc.layers) {
    if (l.locked) lockedLayerNames.add(l.name.toLowerCase());
  }
  const fixedEntityIds = new Set<string>();
  if (lockedLayerNames.size > 0) {
    for (const e of doc.entities) {
      if (lockedLayerNames.has(e.layer.toLowerCase())) {
        fixedEntityIds.add(e.id);
      }
    }
  }
  const consByEnt = new Map<string, ParametricConstraint[]>();
  const conOrder = new Map<string, number>();
  const pointAdj = new Map<string, Array<{ id: string; ptIdx: number }>>();
  const xAdj = new Map<string, Array<{ id: string; ptIdx: number }>>();
  const yAdj = new Map<string, Array<{ id: string; ptIdx: number }>>();
  const unindexedByEnt = new Map<string, ParametricConstraint[]>();
  const addBi = (
    map: Map<string, Array<{ id: string; ptIdx: number }>>,
    id0: string,
    p0: number,
    id1: string,
    p1: number,
  ) => {
    const k0 = `${id0}#${p0}`;
    const k1 = `${id1}#${p1}`;
    let a0 = map.get(k0);
    if (!a0) {
      a0 = [];
      map.set(k0, a0);
    }
    a0.push({ id: id1, ptIdx: p1 });
    if (k0 !== k1) {
      let a1 = map.get(k1);
      if (!a1) {
        a1 = [];
        map.set(k1, a1);
      }
      a1.push({ id: id0, ptIdx: p0 });
    }
  };
  const linkUnindexed = (eid: string, c: ParametricConstraint) => {
    let arr = unindexedByEnt.get(eid);
    if (!arr) {
      arr = [];
      unindexedByEnt.set(eid, arr);
    }
    arr.push(c);
  };

  for (let ci = 0; ci < cons.length; ci++) {
    const c = cons[ci];
    conOrder.set(c.id, ci);
    for (const eid of c.entityIds) {
      let bucket = consByEnt.get(eid);
      if (!bucket) {
        bucket = [];
        consByEnt.set(eid, bucket);
      }
      if (bucket[bucket.length - 1] !== c) bucket.push(c);
    }
    if (c.kind === 'fix') {
      for (const id of c.entityIds) fixedEntityIds.add(id);
    } else if (c.kind === 'coincident' && c.entityIds.length === 2) {
      if (c.pointIndices && c.pointIndices.length >= 2) {
        addBi(pointAdj, c.entityIds[0], c.pointIndices[0], c.entityIds[1], c.pointIndices[1]);
      } else {
        linkUnindexed(c.entityIds[0], c);
        if (c.entityIds[1] !== c.entityIds[0]) linkUnindexed(c.entityIds[1], c);
      }
    } else if (c.kind === 'concentric' && c.entityIds.length === 2) {
      addBi(pointAdj, c.entityIds[0], 2, c.entityIds[1], 2);
    } else if (
      c.kind === 'horizontal' ||
      c.kind === 'vertical' ||
      c.kind === 'horizontalDist' ||
      c.kind === 'verticalDist'
    ) {
      // horizontal & verticalDist couple Y coordinates; vertical & horizontalDist couple X coordinates.
      const axisMap = c.kind === 'horizontal' || c.kind === 'verticalDist' ? yAdj : xAdj;
      if (c.entityIds.length === 1) {
        const eid = c.entityIds[0];
        const ent = entById.get(eid);
        if (ent && ent.type === 'line') {
          addBi(axisMap, eid, 0, eid, 1);
        } else if (ent && ent.type === 'polyline' && ent.vertices.length >= 2) {
          const i0 = c.pointIndices?.[0] ?? 0;
          let i1 = c.pointIndices?.[1] ?? i0 + 1;
          if (ent.closed && i1 === ent.vertices.length) i1 = 0;
          if (i0 >= 0 && i0 < ent.vertices.length && i1 >= 0 && i1 < ent.vertices.length && i0 !== i1) {
            addBi(axisMap, eid, i0, eid, i1);
          }
        } else if (ent && ent.type === 'spline' && ent.points.length >= 2) {
          const i0 = c.pointIndices?.[0] ?? 0;
          const i1 = c.pointIndices?.[1] ?? 1;
          if ((i0 === 0 || i0 === 1) && (i1 === 0 || i1 === 1) && i0 !== i1) {
            addBi(axisMap, eid, i0, eid, i1);
          }
        } else if (ent && ent.type === 'arc') {
          const i0 = c.pointIndices?.[0] ?? 0;
          const i1 = c.pointIndices?.[1] ?? 1;
          if (i0 >= 0 && i0 <= 2 && i1 >= 0 && i1 <= 2 && i0 !== i1) {
            addBi(axisMap, eid, i0, eid, i1);
          }
        }
      } else if (c.entityIds.length === 2) {
        const e0 = entById.get(c.entityIds[0]);
        const e1 = entById.get(c.entityIds[1]);
        if (e0 && e1) {
          const p0 = c.pointIndices?.[0] ?? (e0.type === 'circle' || e0.type === 'arc' ? 2 : 0);
          const p1 = c.pointIndices?.[1] ?? (e1.type === 'circle' || e1.type === 'arc' ? 2 : 0);
          addBi(axisMap, e0.id, p0, e1.id, p1);
        }
      }
    }
  }

  const graph: FixedAnchorGraph = {
    entitiesRef: doc.entities,
    layersRef: doc.layers,
    parametersRef: doc.parameters,
    currentLayer: doc.currentLayer,
    entById,
    fixedEntityIds,
    consByEnt,
    conOrder,
    pointAdj,
    yAdj,
    xAdj,
    unindexedByEnt,
    resolvedUnindexed: new Set<string>(),
    axisFixedHopsMemo: new Map<string, number>(),
    hvProbeMemo: new Map<string, boolean>(),
  };
  FIXED_ANCHOR_GRAPH_CACHE.set(cons, graph);
  return graph;
}

/**
 * Live 120 FPS constraint inference during active drawing commands (`LINE`, `PLINE`, `RECTANG`, `CIRCLE`, `ARC`).
 * Computes real-time magnetic alignment (when not overridden by a hard OSNAP / UCS-rotated tracking) and preview badges/guides.
 */
export function inferLiveDrawingConstraints(input: LiveInferenceInput): LiveInferenceResult {
  const {
    commandName,
    commandStep,
    commandMode,
    commandNumbers,
    commandPoints,
    polyVerts,
    basePoint,
    cursorWorld,
    snap,
    startSnap,
    centerSnap,
    startWasTyped = false,
    centerWasTyped = false,
    doc,
    zoom,
    suppressed = false,
    suppressStartCoincident = false,
    suppressedSegmentIndices,
    suppressedVertexIndices,
    accumulatedPreviews,
    hoveredLine,
  } = input;

  const basePt = snap ? snap.point : cursorWorld;
  // Never infer main-model constraints while drawing markup inside TRACE mode or when disabled/suppressed
  if (!doc.settings.inferConstraints || suppressed || doc.activeTraceId) {
    return { point: basePt, inferred: [], guides: [], suppressed };
  }

  const cmd = commandName.toUpperCase();
  const inferred: InferredConstraintPreview[] = [];
  const guides: GuideRay[] = [];
  let point: Point2D = { ...basePt };
  const worldTol = Math.max(1e-3, 6 / Math.max(zoom, 1e-4));
  const tightTol = Math.max(1e-4, 2 / Math.max(zoom, 1e-4));
  const startAmbientTol = startWasTyped && !startSnap ? 1e-6 : 1e-3;
  const hasHardPointSnap = Boolean(snap?.kind && HARD_POINT_SNAP_KINDS.has(snap.kind));
  const hasTrackingSnap = Boolean(snap?.kind && TRACKING_SNAP_KINDS.has(snap.kind));
  const ucsRotated = Math.abs(doc.ucs?.rotation ?? 0) > 1e-4;
  // Don't magnetically yank points already locked by hard OSNAP, Ortho/Polar/OTrack, or rotated UCS world mismatch
  const canMagnetizeHV = !hasHardPointSnap && !hasTrackingSnap && !ucsRotated;
  const canMagnetizeDir = !hasHardPointSnap && !hasTrackingSnap;

  const pushUnique = (item: InferredConstraintPreview) => {
    if (
      inferred.some(
        (x) =>
          x.kind === item.kind &&
          x.targetEntityId === item.targetEntityId &&
          x.sourcePointIndex === item.sourcePointIndex,
      )
    ) {
      return;
    }
    inferred.push(item);
    if (item.guideRay) guides.push(item.guideRay);
  };

  // Document-cached, point-indexed, axis-aware fixed-anchor BFS returning hop upper bound (-1 if free, 0 if fixed):
  // - O(1) memoized lookups across mouse moves while doc.entities/constraints/layers/parameters are unchanged
  // - O(|component|) on first visit with O(1) indexed point adjacency (zero per-vertex full-entity scans!)
  // - Lazily resolves unindexed coincidences at most once via dual-tree `resolveCoincidentPointIndices`
  // - Propagates single-axis locking across `horizontal`/`verticalDist` (Y) and `vertical`/`horizontalDist` (X) + rigid `arc` (0/1/2)
  const getPointAxisFixedHops = (entity: CadEntity, pointIndex: number, axis: 'x' | 'y'): number => {
    if (isEntityLocked(entity, doc)) return 0;
    const cons = doc.constraints ?? [];
    if (cons.length === 0) return -1;
    const g = getFixedAnchorGraph(doc);
    if (g.fixedEntityIds.has(entity.id)) return 0;
    const memoKey = `${axis}:${entity.id}#${pointIndex}`;
    const memoHit = g.axisFixedHopsMemo.get(memoKey);
    if (memoHit !== undefined) return memoHit;

    const axisAdj = axis === 'y' ? g.yAdj : g.xAdj;
    const startKey = `${entity.id}#${pointIndex}`;
    const visited = new Set<string>([startKey]);
    const queue: Array<{ id: string; ptIdx: number; depth: number }> = [{ id: entity.id, ptIdx: pointIndex, depth: 0 }];
    const enqueue = (id: string, ptIdx: number, depth: number) => {
      const key = `${id}#${ptIdx}`;
      if (!visited.has(key)) {
        visited.add(key);
        queue.push({ id, ptIdx, depth });
      }
    };
    const materializeUnindexedFor = (eid: string) => {
      const pending = g.unindexedByEnt.get(eid);
      if (!pending || pending.length === 0) return;
      g.unindexedByEnt.delete(eid);
      for (const c of pending) {
        if (g.resolvedUnindexed.has(c.id)) continue;
        g.resolvedUnindexed.add(c.id);
        const e0 = g.entById.get(c.entityIds[0]);
        const e1 = g.entById.get(c.entityIds[1]);
        if (!e0 || !e1) continue;
        const [p0, p1] = resolveCoincidentPointIndices(e0, e1, c.pointIndices);
        const k0 = `${e0.id}#${p0}`;
        const k1 = `${e1.id}#${p1}`;
        let a0 = g.pointAdj.get(k0);
        if (!a0) {
          a0 = [];
          g.pointAdj.set(k0, a0);
        }
        a0.push({ id: e1.id, ptIdx: p1 });
        if (k0 !== k1) {
          let a1 = g.pointAdj.get(k1);
          if (!a1) {
            a1 = [];
            g.pointAdj.set(k1, a1);
          }
          a1.push({ id: e0.id, ptIdx: p0 });
        }
      }
    };

    let head = 0;
    let foundHops = -1;
    while (head < queue.length) {
      const cur = queue[head++];
      const curEnt = g.entById.get(cur.id);
      if (!curEnt) continue;
      if (g.fixedEntityIds.has(cur.id)) {
        foundHops = cur.depth;
        break;
      }
      // In solver.ts (`withPoint`), an arc translates rigidly whenever any endpoint (0, 1) or center (2) is pinned.
      if (curEnt.type === 'arc') {
        if (cur.ptIdx !== 0) enqueue(cur.id, 0, cur.depth);
        if (cur.ptIdx !== 1) enqueue(cur.id, 1, cur.depth);
        if (cur.ptIdx !== 2) enqueue(cur.id, 2, cur.depth);
      }
      materializeUnindexedFor(cur.id);
      const curKey = `${cur.id}#${cur.ptIdx}`;
      const pNeighbors = g.pointAdj.get(curKey);
      if (pNeighbors) {
        for (const nb of pNeighbors) {
          if (g.fixedEntityIds.has(nb.id)) {
            foundHops = cur.depth + 1;
            break;
          }
          enqueue(nb.id, nb.ptIdx, cur.depth + 1);
        }
      }
      if (foundHops >= 0) break;
      const aNeighbors = axisAdj.get(curKey);
      if (aNeighbors) {
        for (const nb of aNeighbors) {
          if (g.fixedEntityIds.has(nb.id)) {
            foundHops = cur.depth + 1;
            break;
          }
          enqueue(nb.id, nb.ptIdx, cur.depth + 1);
        }
      }
      if (foundHops >= 0) break;
    }

    // Memoize every visited node on negative result (connected component has no fixed anchor on this axis),
    // and memoize the queried start node's shortest hop count on positive result!
    if (foundHops < 0) {
      for (const vKey of visited) g.axisFixedHopsMemo.set(`${axis}:${vKey}`, -1);
    } else {
      g.axisFixedHopsMemo.set(memoKey, foundHops);
    }
    return foundHops;
  };

  const resolveAccumulatedCoincidentAt = (
    vertexIdx: number,
    vertexPt: Point2D,
  ): { entity: CadEntity; pointIndex: number; point: Point2D } | null => {
    if (!accumulatedPreviews || accumulatedPreviews.length === 0) return null;
    const entById = getEntityByIdMap(doc.entities);
    // Iterate forward to match commit's first-binding order identically.
    for (let i = 0; i < accumulatedPreviews.length; i++) {
      const pv = accumulatedPreviews[i];
      if (pv.kind !== 'coincident' || pv.sourcePointIndex !== vertexIdx || !pv.targetEntityId) continue;
      const ref = entById.get(pv.targetEntityId);
      if (!ref) continue;
      const match = resolveEntityPointNear(ref, pv.targetPointIndex, vertexPt, 1e-3, pv.targetPointIndex === 2);
      if (match) return { entity: ref, pointIndex: match.index, point: match.point };
    }
    return null;
  };

  const suppressedSegSet =
    suppressedSegmentIndices && suppressedSegmentIndices.length > 0 ? new Set(suppressedSegmentIndices) : null;
  const suppressedVertSet =
    suppressedVertexIndices && suppressedVertexIndices.length > 0 ? new Set(suppressedVertexIndices) : null;

  const resolvePlineAxisAnchor = (
    hv: 'horizontal' | 'vertical',
    startVertIdx: number,
    directStartCoinc: { entity: CadEntity; pointIndex: number; point: Point2D } | null,
  ): { entity: CadEntity; pointIndex: number; point: Point2D; extraHops: number } | null => {
    const axis: 'x' | 'y' = hv === 'horizontal' ? 'y' : 'x';
    if (directStartCoinc && getPointAxisFixedHops(directStartCoinc.entity, directStartCoinc.pointIndex, axis) >= 0) {
      return { ...directStartCoinc, extraHops: 0 };
    }
    if (cmd === 'PLINE' && polyVerts && polyVerts.length >= 2) {
      // Walk backward across non-suppressed straight pending PLINE segments aligned with `hv` so fixed anchors
      // at earlier non-suppressed vertices (matching commit's exact vertex coincidence rules) propagate live.
      for (let m = startVertIdx - 1; m >= 0; m--) {
        if (m >= MAX_INFERRED_PLINE_SEGMENTS) break;
        if (suppressedSegSet?.has(m)) break;
        const va = polyVerts[m];
        const vb = polyVerts[m + 1];
        if (!va || !vb || va.bulge || dist(va, vb) <= 1e-6) break;
        if (isAxisAlignedAngle(angleOf(sub(vb, va)), COMMIT_ANGLE_TOL_SIN) !== hv) break;
        if (suppressedVertSet?.has(m)) continue;
        // Commit only infers coincidences for vertex 0 (via startSnap/coord) or intermediate vertices recorded in accumulatedPreviews.
        const prevCoinc =
          m === 0
            ? resolveAccumulatedCoincidentAt(0, va) ??
              resolveSnapCoincidentTarget(doc, startSnap, va, 1e-3) ??
              findCoincidentTarget(doc, va, startAmbientTol)
            : resolveAccumulatedCoincidentAt(m, va);
        if (prevCoinc && getPointAxisFixedHops(prevCoinc.entity, prevCoinc.pointIndex, axis) >= 0) {
          return { ...prevCoinc, extraHops: startVertIdx - m };
        }
      }
    }
    return directStartCoinc ? { ...directStartCoinc, extraHops: 0 } : null;
  };

  const isHVBlockedByFixedAnchors = (
    hv: 'horizontal' | 'vertical',
    startTarget: { entity: CadEntity; pointIndex: number; point: Point2D; extraHops?: number } | null,
    endTarget: { entity: CadEntity; pointIndex: number; point: Point2D } | null,
  ): boolean => {
    if (!startTarget || !endTarget) return false;
    const axis: 'x' | 'y' = hv === 'horizontal' ? 'y' : 'x';
    const delta =
      hv === 'horizontal'
        ? Math.abs(startTarget.point.y - endTarget.point.y)
        : Math.abs(startTarget.point.x - endTarget.point.x);
    if (delta <= 1e-6) return false;
    const hStart = getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, axis);
    const hEnd = getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, axis);
    if (hStart < 0 || hEnd < 0) return false;

    // Gauss-Seidel projects the final H/V constraint to zero error (`p1.axis === p2.axis`), leaving the remaining
    // (hStart + hEnd + extraHops + 2) constraints to absorb `delta` at <= 1e-6 each. Reject larger deltas in O(1)!
    const extraHops = startTarget.extraHops ?? 0;
    const totalHops = hStart + hEnd + extraHops;
    const maxSlack = (totalHops + 2) * 1e-6;
    if (delta > maxSlack) return true;

    const g = getFixedAnchorGraph(doc);
    const probeKey = `${hv}:${startTarget.entity.id}#${startTarget.pointIndex}:${endTarget.entity.id}#${endTarget.pointIndex}:${extraHops}`;
    const cachedProbe = g.hvProbeMemo.get(probeKey);
    if (cachedProbe !== undefined) return cachedProbe;

    // Within the solver-tolerance band (1e-6 < delta <= maxSlack), extract ONLY the local R-hop neighborhood
    // via cached `g.consByEnt` (O(neighborhood), zero full-document scan!), compact large indexed polylines to
    // only their referenced vertices (avoiding O(V) per-step array copies and eliminating any 8,192-vertex cliff),
    // and pin truncated frontier entities so the local solve matches commit across all constraint orderings.
    const maxDepth = Math.min(128, Math.ceil(delta / 1e-6) + 24);
    const maxLocalCons = 256;
    const localEntityIds = new Set<string>([startTarget.entity.id, endTarget.entity.id]);
    const depthQueue: Array<{ id: string; depth: number }> = [{ id: startTarget.entity.id, depth: 0 }];
    if (endTarget.entity.id !== startTarget.entity.id) {
      depthQueue.push({ id: endTarget.entity.id, depth: 0 });
    }
    const pickedCons = new Set<ParametricConstraint>();
    const frontierEntityIds = new Set<string>();
    let hitConsCap = false;

    let qHead = 0;
    while (qHead < depthQueue.length && !hitConsCap) {
      const { id: eid, depth } = depthQueue[qHead++];
      const incident = g.consByEnt.get(eid);
      if (!incident) continue;
      for (const c of incident) {
        if (pickedCons.has(c)) continue;
        // Include unary constraints (like `fix`) even on frontier entities, but do not expand past `maxDepth`.
        const addsNewEntity = c.entityIds.some((oid) => !localEntityIds.has(oid));
        if (addsNewEntity && depth >= maxDepth) {
          frontierEntityIds.add(eid);
          continue;
        }
        if (pickedCons.size >= maxLocalCons) {
          hitConsCap = true;
          break;
        }
        pickedCons.add(c);
        for (const oid of c.entityIds) {
          if (!localEntityIds.has(oid)) {
            localEntityIds.add(oid);
            depthQueue.push({ id: oid, depth: depth + 1 });
          }
        }
      }
    }

    const localCons = Array.from(pickedCons).sort(
      (a, b) => (g.conOrder.get(a.id) ?? 0) - (g.conOrder.get(b.id) ?? 0),
    );

    // Compact large polylines (>64 vertices) using the shared helper so preview, commit validation, and solve match 1:1.
    const rawLocalEntities: CadEntity[] = [];
    for (const eid of localEntityIds) {
      const ent = g.entById.get(eid);
      if (ent) rawLocalEntities.push(ent);
    }
    const compacted = compactPolylinesForSolve(rawLocalEntities, localCons, {
      extraPolyRefs: [
        { entityId: startTarget.entity.id, pointIndex: startTarget.pointIndex },
        { entityId: endTarget.entity.id, pointIndex: endTarget.pointIndex },
      ],
      maxVerts: 8192,
    });

    if (compacted.exceededVerts || hitConsCap) {
      // Beyond local budget (e.g. unindexed giant polyline or dense hub), 160-iteration Gauss-Seidel diffuses up to ~2.2e-5.
      const blocked = delta > Math.min(maxSlack, 2.2e-5);
      g.hvProbeMemo.set(probeKey, blocked);
      return blocked;
    }

    const compEntities = compacted.entities;
    const probeStartIdx =
      compacted.polyIndexMaps.get(startTarget.entity.id)?.get(startTarget.pointIndex) ?? startTarget.pointIndex;
    const probeEndIdx =
      compacted.polyIndexMaps.get(endTarget.entity.id)?.get(endTarget.pointIndex) ?? endTarget.pointIndex;
    const probeConstraints: ParametricConstraint[] = [...compacted.constraints];
    // Pin truncated frontier entities so the stationary outside tail behaves identically to the full component.
    let fIdx = 0;
    for (const fid of frontierEntityIds) {
      if (!g.fixedEntityIds.has(fid)) {
        probeConstraints.push({
          id: `__infer_hv_frontier_${fIdx++}__`,
          category: 'geometric',
          kind: 'fix',
          entityIds: [fid],
        });
      }
    }

    const tempId = '__infer_hv_probe__';
    let tempEntity: CadEntity;
    if (extraHops > 0) {
      const verts: Array<{ x: number; y: number }> = [];
      const segs = extraHops + 1;
      const freeSpan =
        hv === 'horizontal'
          ? Math.abs(endTarget.point.x - startTarget.point.x)
          : Math.abs(endTarget.point.y - startTarget.point.y);
      // Avoid synthetic zero-length segments on 180° hairpin PLINEs by giving intermediate vertices a non-zero offset
      // along the unconstrained axis (which does not affect the constrained axis residual).
      const padFreeAxis = freeSpan < segs;
      for (let k = 0; k <= segs; k++) {
        const t = k / segs;
        let vx = startTarget.point.x + (endTarget.point.x - startTarget.point.x) * t;
        let vy = startTarget.point.y + (endTarget.point.y - startTarget.point.y) * t;
        if (padFreeAxis && k > 0 && k < segs) {
          if (hv === 'horizontal') vx = startTarget.point.x + k * 10;
          else vy = startTarget.point.y + k * 10;
        }
        verts.push({ x: vx, y: vy });
      }
      tempEntity = {
        id: tempId,
        type: 'polyline',
        layer: doc.currentLayer,
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        vertices: verts,
        closed: false,
      };
      probeConstraints.push(
        {
          id: '__infer_hv_c0__',
          category: 'geometric',
          kind: 'coincident',
          entityIds: [startTarget.entity.id, tempId],
          pointIndices: [probeStartIdx, 0],
        },
        {
          id: '__infer_hv_c1__',
          category: 'geometric',
          kind: 'coincident',
          entityIds: [endTarget.entity.id, tempId],
          pointIndices: [probeEndIdx, segs],
        },
      );
      for (let k = 0; k < segs; k++) {
        probeConstraints.push({
          id: `__infer_hv_s${k}__`,
          category: 'geometric',
          kind: hv,
          entityIds: [tempId],
          pointIndices: [k, k + 1],
        });
      }
    } else {
      tempEntity = {
        id: tempId,
        type: 'line',
        layer: doc.currentLayer,
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        p1: startTarget.point,
        p2: endTarget.point,
      };
      probeConstraints.push(
        {
          id: '__infer_hv_c0__',
          category: 'geometric',
          kind: 'coincident',
          entityIds: [startTarget.entity.id, tempId],
          pointIndices: [probeStartIdx, 0],
        },
        {
          id: '__infer_hv_c1__',
          category: 'geometric',
          kind: 'coincident',
          entityIds: [endTarget.entity.id, tempId],
          pointIndices: [probeEndIdx, 1],
        },
        {
          id: '__infer_hv_hv__',
          category: 'geometric',
          kind: hv,
          entityIds: [tempId],
        },
      );
    }
    const trialDoc: CadDocument = {
      ...doc,
      entities: [...compEntities, tempEntity],
      constraints: probeConstraints,
    };
    const quick = solveConstraints(trialDoc, 2, 1e-6, { skipAssociativeSync: true });
    let blocked: boolean;
    if (
      quick.converged &&
      Number.isFinite(quick.maxError) &&
      !hasCollapsedConstrainedEntity(trialDoc, quick.doc, false) &&
      !hasCompactedClosingEdgeCollapse(compacted, quick.doc.entities, false) &&
      !hasExceededMaxDisplacement(trialDoc.entities, quick.doc.entities)
    ) {
      blocked = false;
    } else {
      const safe = solveConstraintsSafe(trialDoc, { maxIterations: 160 });
      blocked =
        safe.rolledBack ||
        hasCollapsedConstrainedEntity(trialDoc, safe.doc, false) ||
        hasCompactedClosingEdgeCollapse(compacted, safe.doc.entities, false);
    }
    g.hvProbeMemo.set(probeKey, blocked);
    return blocked;
  };

  const isDirBlockedByFixedAnchors = (
    kind: 'parallel' | 'perpendicular',
    refAngle: number,
    refEntityId: string | undefined,
    refEdgeIndex: number | undefined,
    startTarget: { entity: CadEntity; pointIndex: number; point: Point2D } | null,
    endTarget: { entity: CadEntity; pointIndex: number; point: Point2D } | null,
  ): boolean => {
    if (!startTarget || !endTarget) return false;
    const hStartX = getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, 'x');
    const hStartY = getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, 'y');
    const hEndX = getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, 'x');
    const hEndY = getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, 'y');
    if (hStartX < 0 || hStartY < 0 || hEndX < 0 || hEndY < 0) return false;
    if (refEntityId) {
      const g = getFixedAnchorGraph(doc);
      const refEnt = g.entById.get(refEntityId);
      if (!refEnt) return false;
      let refFixed = g.fixedEntityIds.has(refEnt.id);
      if (!refFixed) {
        let i0 = 0;
        let i1 = 1;
        if (refEnt.type === 'polyline' && refEnt.vertices.length >= 2) {
          i0 = refEdgeIndex ?? 0;
          i1 = refEnt.closed && i0 + 1 === refEnt.vertices.length ? 0 : i0 + 1;
        }
        refFixed =
          getPointAxisFixedHops(refEnt, i0, 'x') >= 0 &&
          getPointAxisFixedHops(refEnt, i0, 'y') >= 0 &&
          getPointAxisFixedHops(refEnt, i1, 'x') >= 0 &&
          getPointAxisFixedHops(refEnt, i1, 'y') >= 0;
      }
      if (!refFixed) return false;
    } else if (cmd === 'PLINE' && polyVerts && polyVerts.length >= 2) {
      // PLINE self-perpendicular against prevA -> prevB: only fixed if prevA is ALSO anchored on both axes!
      const prevIdx = polyVerts.length - 2;
      if (suppressedVertSet?.has(prevIdx)) return false;
      const prevA = polyVerts[prevIdx];
      const prevACoinc =
        prevIdx === 0
          ? resolveAccumulatedCoincidentAt(0, prevA) ??
            resolveSnapCoincidentTarget(doc, startSnap, prevA, 1e-3) ??
            findCoincidentTarget(doc, prevA, startAmbientTol)
          : resolveAccumulatedCoincidentAt(prevIdx, prevA);
      if (
        !prevACoinc ||
        getPointAxisFixedHops(prevACoinc.entity, prevACoinc.pointIndex, 'x') < 0 ||
        getPointAxisFixedHops(prevACoinc.entity, prevACoinc.pointIndex, 'y') < 0
      ) {
        return false;
      }
    }
    const segLen = dist(startTarget.point, endTarget.point);
    if (segLen <= 1e-9) return false;
    const segAng = angleOf(sub(endTarget.point, startTarget.point));
    const diff = refAngle + (kind === 'perpendicular' ? Math.PI * 0.5 : 0) - segAng;
    const turn = 0.5 * Math.atan2(Math.sin(2 * diff), Math.cos(2 * diff));
    const degErr = Math.abs(turn) * RAD2DEG;
    if (degErr <= 1e-6) return false;
    const maxSlack = (Math.max(hStartX, hStartY) + Math.max(hEndX, hEndY) + 2) * 1e-6;
    const latErr = segLen * Math.abs(Math.sin(turn));
    return latErr > maxSlack;
  };

  if (cmd === 'PLINE' && commandMode === 'arc') {
    const plineEndVertIdx = polyVerts?.length ?? 0;
    const snapCoinc =
      resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ??
      findCoincidentTarget(doc, point, 1e-3);
    // Collinear continuation produces bulge === 0 (a straight segment), so preview H/V identically to commit!
    if (polyVerts && polyVerts.length >= 2 && plineEndVertIdx - 1 < MAX_INFERRED_PLINE_SEGMENTS) {
      const before = polyVerts[polyVerts.length - 2];
      const prev = polyVerts[polyVerts.length - 1];
      if (dist(before, prev) > 1e-6 && dist(prev, point) > 1e-6) {
        const tanAngle = angleOf(sub(prev, before)) + 2 * Math.atan(before.bulge ?? 0);
        const chordAngle = angleOf(sub(point, prev));
        const delta = normalizeAngleSigned(chordAngle - tanAngle);
        const bulge = Math.tan(delta * 0.5);
        if (Number.isFinite(bulge) && Math.abs(bulge) < 1e-6) {
          let hv = isAxisAlignedAngle(chordAngle, COMMIT_ANGLE_TOL_SIN);
          if (hv) {
            const arcStartIdx = plineEndVertIdx - 1;
            const directArcStart = !suppressStartCoincident
              ? resolveAccumulatedCoincidentAt(arcStartIdx, prev) ??
                (arcStartIdx === 0
                  ? resolveSnapCoincidentTarget(doc, startSnap, prev, 1e-3) ?? findCoincidentTarget(doc, prev, startAmbientTol)
                  : null)
              : null;
            const arcStartAnchor = resolvePlineAxisAnchor(hv, arcStartIdx, directArcStart);
            if (isHVBlockedByFixedAnchors(hv, arcStartAnchor, snapCoinc)) {
              hv = null;
            }
          }
          if (hv) {
            pushUnique({
              kind: hv,
              glyph: INFER_GLYPHS[hv],
              label: hv === 'horizontal' ? 'Horizontal' : 'Vertical',
              anchorWorld: midpoint(prev, point),
              sourcePointIndex: plineEndVertIdx - 1,
              sourceEndPointIndex: plineEndVertIdx,
            });
          }
        }
      }
    }
    if (snapCoinc) {
      pushUnique({
        kind: 'coincident',
        glyph: INFER_GLYPHS.coincident,
        label: 'Coincident',
        anchorWorld: point,
        targetEntityId: snapCoinc.entity.id,
        targetPointIndex: snapCoinc.pointIndex,
        sourcePointIndex: plineEndVertIdx,
      });
    }
    return { point, inferred, guides, suppressed: false };
  }

  if (cmd === 'LINE' || (cmd === 'PLINE' && commandMode !== 'arc')) {
    const startPt =
      cmd === 'PLINE'
        ? polyVerts && polyVerts.length > 0
          ? polyVerts[polyVerts.length - 1]
          : null
        : basePoint;
    const plineEndVertIdx = cmd === 'PLINE' ? (polyVerts?.length ?? 0) : 1;

    if (!startPt) {
      const snapCoinc =
        resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ??
        findCoincidentTarget(doc, point, 1e-3);
      if (snapCoinc) {
        pushUnique({
          kind: 'coincident',
          glyph: INFER_GLYPHS.coincident,
          label: 'Coincident',
          anchorWorld: point,
          targetEntityId: snapCoinc.entity.id,
          targetPointIndex: snapCoinc.pointIndex,
          sourcePointIndex: 0,
        });
      }
      return { point, inferred, guides, suppressed: false };
    }

    // Check coincident at start point: for PLINE intermediate vertices (m > 0), commit ONLY binds coincidences
    // recorded in accumulatedPreviews (typed coordinates / point modifiers leave intermediate vertices free!).
    const plineStartVertIdx = cmd === 'PLINE' ? plineEndVertIdx - 1 : 0;
    const isPlineIntermediate = cmd === 'PLINE' && plineStartVertIdx > 0;
    const startCoinc =
      !suppressStartCoincident && (cmd === 'LINE' || cmd === 'PLINE')
        ? isPlineIntermediate
          ? resolveAccumulatedCoincidentAt(plineStartVertIdx, startPt)
          : (cmd === 'PLINE' ? resolveAccumulatedCoincidentAt(0, startPt) : null) ??
            resolveSnapCoincidentTarget(doc, startSnap, startPt, 1e-3) ??
            findCoincidentTarget(doc, startPt, startAmbientTol)
        : null;
    if (cmd === 'LINE' && startCoinc) {
      pushUnique({
        kind: 'coincident',
        glyph: INFER_GLYPHS.coincident,
        label: 'Coincident',
        anchorWorld: startPt,
        targetEntityId: startCoinc.entity.id,
        targetPointIndex: startCoinc.pointIndex,
        sourcePointIndex: 0,
      });
    }

    const segLen = dist(startPt, point);
    const plineSegIdx = cmd === 'PLINE' ? plineEndVertIdx - 1 : 0;
    const withinSegBudget = cmd !== 'PLINE' || plineSegIdx < MAX_INFERRED_PLINE_SEGMENTS;
    if (segLen > 1e-6 && withinSegBudget) {
      const canMagnetizeHVHere = canMagnetizeHV && segLen > worldTol * 0.5;
      const canMagnetizeDirHere = canMagnetizeDir && segLen > worldTol * 0.5;
      const rawAngle = angleOf(sub(point, startPt));
      const hvTol = canMagnetizeHVHere ? INFER_ANGLE_TOL_SIN : COMMIT_ANGLE_TOL_SIN;
      let hv = isAxisAlignedAngle(rawAngle, hvTol);

      // If both endpoints are coincident to fixed/locked anchors (including anchors transmitted across pending
      // H/V PLINE segments) whose coordinates cannot satisfy H/V at commit (before or after magnetization),
      // suppress H/V or magnetization so preview and commit agree 1:1.
      let magnetizeHV = canMagnetizeHVHere;
      const hvStartAnchor = hv ? resolvePlineAxisAnchor(hv, plineEndVertIdx - 1, startCoinc) : null;
      if (hv && hvStartAnchor) {
        const endCoincPre =
          resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ?? findCoincidentTarget(doc, point, 1e-3);
        if (isHVBlockedByFixedAnchors(hv, hvStartAnchor, endCoincPre)) {
          hv = null;
        } else if (magnetizeHV) {
          const candPt = hv === 'horizontal' ? { x: point.x, y: startPt.y } : { x: startPt.x, y: point.y };
          const endCoincPost = findCoincidentTarget(doc, candPt, 1e-3);
          if (isHVBlockedByFixedAnchors(hv, hvStartAnchor, endCoincPost)) {
            magnetizeHV = false;
            hv = isAxisAlignedAngle(rawAngle, COMMIT_ANGLE_TOL_SIN);
          }
        }
      }

      if (hv === 'horizontal') {
        if (magnetizeHV) {
          point = { x: point.x, y: startPt.y };
        }
        const mid = midpoint(startPt, point);
        pushUnique({
          kind: 'horizontal',
          glyph: INFER_GLYPHS.horizontal,
          label: 'Horizontal',
          anchorWorld: mid,
          sourcePointIndex: cmd === 'PLINE' ? plineEndVertIdx - 1 : 0,
          sourceEndPointIndex: plineEndVertIdx,
          guideRay: { origin: startPt, angleRad: 0, label: 'H' },
        });
      } else if (hv === 'vertical') {
        if (magnetizeHV) {
          point = { x: startPt.x, y: point.y };
        }
        const mid = midpoint(startPt, point);
        pushUnique({
          kind: 'vertical',
          glyph: INFER_GLYPHS.vertical,
          label: 'Vertical',
          anchorWorld: mid,
          sourcePointIndex: cmd === 'PLINE' ? plineEndVertIdx - 1 : 0,
          sourceEndPointIndex: plineEndVertIdx,
          guideRay: { origin: startPt, angleRad: Math.PI * 0.5, label: 'V' },
        });
      } else {
        const dirTol = canMagnetizeDirHere ? INFER_ANGLE_TOL_SIN : COMMIT_ANGLE_TOL_SIN;
        // Check perpendicular to an angled previous segment (in PLINE) or connected angled line
        let refAng: number | null = null;
        let refEntityId: string | undefined;
        let refEdgeIdx: number | undefined;
        if (cmd === 'PLINE' && polyVerts && polyVerts.length >= 2) {
          const prevA = polyVerts[polyVerts.length - 2];
          const prevB = polyVerts[polyVerts.length - 1];
          if (dist(prevA, prevB) > 1e-6 && !prevA.bulge) {
            const pa = angleOf(sub(prevB, prevA));
            if (!isAxisAlignedAngle(pa, 0.02)) {
              refAng = pa;
              refEdgeIdx = polyVerts.length - 2;
            }
          }
        }
        if (refAng === null && cmd === 'LINE') {
          const conn = findConnectedAngledEdge(doc, startPt, tightTol);
          if (conn) {
            refAng = conn.angle;
            refEntityId = conn.entityId;
            refEdgeIdx = conn.edgeIndex;
          }
        }
        if (refAng !== null && Math.abs(Math.cos(rawAngle - refAng)) <= dirTol) {
          const perpDir = refAng + Math.PI * 0.5;
          let emitPerp = true;
          let magnetizePerp = canMagnetizeDirHere;
          if (startCoinc) {
            const endCoincPre =
              resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ?? findCoincidentTarget(doc, point, 1e-3);
            if (isDirBlockedByFixedAnchors('perpendicular', refAng, refEntityId, refEdgeIdx, startCoinc, endCoincPre)) {
              emitPerp = false;
            } else if (magnetizePerp) {
              const proj = (point.x - startPt.x) * Math.cos(perpDir) + (point.y - startPt.y) * Math.sin(perpDir);
              const candPt = polarPoint(startPt, proj, perpDir);
              const endCoincPost = findCoincidentTarget(doc, candPt, 1e-3);
              if (
                isDirBlockedByFixedAnchors('perpendicular', refAng, refEntityId, refEdgeIdx, startCoinc, endCoincPost)
              ) {
                magnetizePerp = false;
                emitPerp = Math.abs(Math.cos(rawAngle - refAng)) <= COMMIT_ANGLE_TOL_SIN;
              }
            }
          }
          if (emitPerp) {
            if (magnetizePerp) {
              const proj = (point.x - startPt.x) * Math.cos(perpDir) + (point.y - startPt.y) * Math.sin(perpDir);
              point = polarPoint(startPt, proj, perpDir);
            }
            pushUnique({
              kind: 'perpendicular',
              glyph: INFER_GLYPHS.perpendicular,
              label: 'Perpendicular',
              anchorWorld: midpoint(startPt, point),
              targetEntityId: refEntityId,
              targetPointIndex: refEdgeIdx,
              sourcePointIndex: cmd === 'PLINE' ? plineEndVertIdx - 1 : 0,
              guideRay: { origin: startPt, angleRad: perpDir, label: '⊥' },
            });
          }
        } else if (
          hoveredLine &&
          hoveredLine.type === 'line' &&
          dist(hoveredLine.p1, hoveredLine.p2) > 1e-6 &&
          getEntityByIdMap(doc.entities).has(hoveredLine.id)
        ) {
          const refHovAng = angleOf(sub(hoveredLine.p2, hoveredLine.p1));
          if (!isAxisAlignedAngle(refHovAng, 0.02) && Math.abs(Math.sin(rawAngle - refHovAng)) <= dirTol) {
            let emitPar = true;
            let magnetizePar = canMagnetizeDirHere;
            if (startCoinc) {
              const endCoincPre =
                resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ?? findCoincidentTarget(doc, point, 1e-3);
              if (isDirBlockedByFixedAnchors('parallel', refHovAng, hoveredLine.id, undefined, startCoinc, endCoincPre)) {
                emitPar = false;
              } else if (magnetizePar) {
                const proj = (point.x - startPt.x) * Math.cos(refHovAng) + (point.y - startPt.y) * Math.sin(refHovAng);
                const candPt = polarPoint(startPt, proj, refHovAng);
                const endCoincPost = findCoincidentTarget(doc, candPt, 1e-3);
                if (
                  isDirBlockedByFixedAnchors('parallel', refHovAng, hoveredLine.id, undefined, startCoinc, endCoincPost)
                ) {
                  magnetizePar = false;
                  emitPar = Math.abs(Math.sin(rawAngle - refHovAng)) <= COMMIT_ANGLE_TOL_SIN;
                }
              }
            }
            if (emitPar) {
              if (magnetizePar) {
                const proj = (point.x - startPt.x) * Math.cos(refHovAng) + (point.y - startPt.y) * Math.sin(refHovAng);
                point = polarPoint(startPt, proj, refHovAng);
              }
              pushUnique({
                kind: 'parallel',
                glyph: INFER_GLYPHS.parallel,
                label: 'Parallel',
                anchorWorld: midpoint(startPt, point),
                targetEntityId: hoveredLine.id,
                sourcePointIndex: cmd === 'PLINE' ? plineEndVertIdx - 1 : 0,
                guideRay: { origin: startPt, angleRad: refHovAng, label: '∥' },
              });
            }
          }
        }
      }
    }

    // Explicit OSNAP-driven relations at endpoint
    if (snap?.kind === 'perpendicular' && snap.entityId && withinSegBudget) {
      const ref = getEntityByIdMap(doc.entities).get(snap.entityId);
      const hasHV = inferred.some((x) => x.kind === 'horizontal' || x.kind === 'vertical');
      const refAxis =
        ref && ref.type === 'line' && dist(ref.p1, ref.p2) > 1e-6
          ? isAxisAlignedAngle(angleOf(sub(ref.p2, ref.p1)), COMMIT_ANGLE_TOL_SIN)
          : null;
      if (ref && isLinear(ref) && !(hasHV && refAxis)) {
        pushUnique({
          kind: 'perpendicular',
          glyph: INFER_GLYPHS.perpendicular,
          label: 'Perpendicular',
          anchorWorld: point,
          targetEntityId: snap.entityId,
          targetPointIndex: snap.pointIndex,
          sourcePointIndex: cmd === 'PLINE' ? plineEndVertIdx - 1 : 0,
        });
      }
    } else if (snap?.kind === 'tangent' && snap.entityId && cmd === 'LINE') {
      pushUnique({
        kind: 'tangent',
        glyph: INFER_GLYPHS.tangent,
        label: 'Tangent',
        anchorWorld: point,
        targetEntityId: snap.entityId,
        sourcePointIndex: 0,
      });
    } else if (snap?.kind === 'parallel' && snap.entityId && withinSegBudget) {
      if (!inferred.some((x) => x.kind === 'horizontal' || x.kind === 'vertical')) {
        pushUnique({
          kind: 'parallel',
          glyph: INFER_GLYPHS.parallel,
          label: 'Parallel',
          anchorWorld: midpoint(startPt, point),
          targetEntityId: snap.entityId,
          sourcePointIndex: cmd === 'PLINE' ? plineEndVertIdx - 1 : 0,
        });
      }
    } else {
      const snapCoinc =
        resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ??
        findCoincidentTarget(doc, point, 1e-3);
      if (snapCoinc) {
        pushUnique({
          kind: 'coincident',
          glyph: INFER_GLYPHS.coincident,
          label: 'Coincident',
          anchorWorld: point,
          targetEntityId: snapCoinc.entity.id,
          targetPointIndex: snapCoinc.pointIndex,
          sourcePointIndex: plineEndVertIdx,
        });
      }
    }

    return { point, inferred, guides, suppressed: false };
  }

  if (cmd === 'RECTANG') {
    const chamfer = Math.max(0, commandNumbers?.[0] ?? 0);
    const fillet = Math.max(0, commandNumbers?.[1] ?? 0);
    const requestedCut = fillet > 1e-9 ? fillet : chamfer;
    if (commandStep === 0 || commandPoints.length === 0) {
      // Chamfered/filleted RECTANG usually replaces corner 0 with tangent/chamfer vertices at commit; skip step-0 badge
      // (step 1 will still show corner-0 coincidence if the cut turns out too large for the rectangle and falls back to sharp).
      if (requestedCut <= 1e-9) {
        const snapCoinc =
          resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ??
          findCoincidentTarget(doc, point, 1e-3);
        if (snapCoinc) {
          pushUnique({
            kind: 'coincident',
            glyph: INFER_GLYPHS.coincident,
            label: 'Coincident',
            anchorWorld: point,
            targetEntityId: snapCoinc.entity.id,
            targetPointIndex: snapCoinc.pointIndex,
            sourcePointIndex: 0,
          });
        }
      }
      return { point, inferred, guides, suppressed: false };
    }
    const p1 = commandPoints[0];
    const rotDeg = commandNumbers?.[2] ?? 0;
    const built = buildRectangFromCorners(p1, point, { chamfer, fillet, rotationDeg: rotDeg });
    if (!built) {
      return { point, inferred, guides, suppressed: false };
    }
    const { vertices: verts, hasCornerCut, hasExplicitNonCardinalRot } = built;
    const rectHvTol = hasExplicitNonCardinalRot ? 1e-9 : COMMIT_ANGLE_TOL_SIN;
    let showedH = false;
    let showedV = false;
    for (let i = 0; i < verts.length; i++) {
      if (verts[i].bulge) continue;
      const p = verts[i];
      const q = verts[(i + 1) % verts.length];
      if (dist(p, q) <= 1e-6) continue;
      const hv = isAxisAlignedAngle(angleOf(sub(q, p)), rectHvTol);
      if (hv === 'horizontal' && !showedH) {
        showedH = true;
        pushUnique({
          kind: 'horizontal',
          glyph: INFER_GLYPHS.horizontal,
          label: 'Horizontal edges',
          anchorWorld: midpoint(p, q),
          sourcePointIndex: i,
        });
      } else if (hv === 'vertical' && !showedV) {
        showedV = true;
        pushUnique({
          kind: 'vertical',
          glyph: INFER_GLYPHS.vertical,
          label: 'Vertical edges',
          anchorWorld: midpoint(p, q),
          sourcePointIndex: i,
        });
      }
      if (showedH && showedV) break;
    }
    // Only a sharp 4-corner RECTANG retains vertices at p1 (0) and point (2).
    if (!hasCornerCut) {
      if (!suppressStartCoincident) {
        const cStart =
          resolveSnapCoincidentTarget(doc, startSnap, p1, 1e-3) ??
          findCoincidentTarget(doc, p1, startAmbientTol);
        if (cStart) {
          pushUnique({
            kind: 'coincident',
            glyph: INFER_GLYPHS.coincident,
            label: 'Coincident',
            anchorWorld: p1,
            targetEntityId: cStart.entity.id,
            targetPointIndex: cStart.pointIndex,
            sourcePointIndex: 0,
          });
        }
      }
      const snapCoinc =
        resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ??
        findCoincidentTarget(doc, point, 1e-3);
      if (snapCoinc) {
        pushUnique({
          kind: 'coincident',
          glyph: INFER_GLYPHS.coincident,
          label: 'Coincident',
          anchorWorld: point,
          targetEntityId: snapCoinc.entity.id,
          targetPointIndex: snapCoinc.pointIndex,
          sourcePointIndex: 2,
        });
      }
    }
    return { point, inferred, guides, suppressed: false };
  }

  if (cmd === 'CIRCLE') {
    const mode = commandMode ?? 'CR';
    if ((mode === 'CR' || mode === 'CD') && commandPoints.length === 0) {
      // Match step-1 and commit priority: concentric takes precedence over coincident when a point sits on a circle center!
      const conc = findConcentricTarget(doc, point, 1e-3, undefined, snap);
      if (conc) {
        pushUnique({
          kind: 'concentric',
          glyph: INFER_GLYPHS.concentric,
          label: 'Concentric',
          anchorWorld: point,
          targetEntityId: conc.entity.id,
        });
      } else {
        const snapCoinc =
          resolveSnapCoincidentTarget(doc, snap, point, 1e-3) ??
          findCoincidentTarget(doc, point, 1e-3);
        if (snapCoinc) {
          pushUnique({
            kind: 'coincident',
            glyph: INFER_GLYPHS.coincident,
            label: 'Coincident center',
            anchorWorld: point,
            targetEntityId: snapCoinc.entity.id,
            targetPointIndex: snapCoinc.pointIndex,
            sourcePointIndex: 2,
          });
        }
      }
      return { point, inferred, guides, suppressed: false };
    }
    if ((mode === 'CR' || mode === 'CD') && commandPoints.length === 1) {
      const center = commandPoints[0];
      if (!suppressStartCoincident) {
        const conc = findConcentricTarget(doc, center, startAmbientTol, undefined, startSnap);
        if (conc) {
          pushUnique({
            kind: 'concentric',
            glyph: INFER_GLYPHS.concentric,
            label: 'Concentric',
            anchorWorld: center,
            targetEntityId: conc.entity.id,
          });
        } else {
          const coinc =
            resolveSnapCoincidentTarget(doc, startSnap, center, 1e-3) ??
            findCoincidentTarget(doc, center, startAmbientTol);
          if (coinc) {
            pushUnique({
              kind: 'coincident',
              glyph: INFER_GLYPHS.coincident,
              label: 'Coincident center',
              anchorWorld: center,
              targetEntityId: coinc.entity.id,
              targetPointIndex: coinc.pointIndex,
              sourcePointIndex: 2,
            });
          }
        }
      }
      if (snap?.kind === 'tangent' && snap.entityId) {
        const ref = getEntityByIdMap(doc.entities).get(snap.entityId);
        const r = mode === 'CD' ? dist(center, point) * 0.5 : dist(center, point);
        if (ref && r > 1e-6 && isCircleGeometricallyTangent(center, r, ref, Math.max(2e-3, r * 1e-3))) {
          pushUnique({
            kind: 'tangent',
            glyph: INFER_GLYPHS.tangent,
            label: 'Tangent',
            anchorWorld: point,
            targetEntityId: snap.entityId,
          });
        }
      }
    }
    return { point, inferred, guides, suppressed: false };
  }

  if (cmd === 'ARC') {
    const mode = commandMode ?? '3P';
    const isCenterStep =
      ((mode === 'CSE' || mode === 'CSA' || mode === 'CSL') && commandStep === 0) ||
      ((mode === 'SCE' || mode === 'SCA' || mode === 'SCL') && commandStep === 1);
    const isEndpointStep =
      (mode === '3P' && (commandStep === 0 || commandStep === 2)) ||
      (mode === 'CONT' && commandStep === 0) ||
      ((mode === 'SER' || mode === 'SEA' || mode === 'SED') && (commandStep === 0 || commandStep === 1)) ||
      ((mode === 'SCE' || mode === 'SCA' || mode === 'SCL') && (commandStep === 0 || (mode === 'SCE' && commandStep === 2))) ||
      ((mode === 'CSE' || mode === 'CSA' || mode === 'CSL') && (commandStep === 1 || (mode === 'CSE' && commandStep === 2)));
    if (isCenterStep) {
      const conc = findConcentricTarget(doc, point, 1e-3, undefined, snap);
      if (conc) {
        pushUnique({
          kind: 'concentric',
          glyph: INFER_GLYPHS.concentric,
          label: 'Concentric',
          anchorWorld: point,
          targetEntityId: conc.entity.id,
        });
      }
    } else if (isEndpointStep) {
      // On CSE/SCE step 2, the committed arc endpoint is projected onto the fixed circle `(center, radius)`.
      // Reuse `resolveSnapCoincidentTarget` + `findCoincidentTarget` so preview filters & tolerances match commit 1:1!
      if ((mode === 'CSE' || mode === 'SCE') && commandStep === 2 && commandPoints.length >= 2) {
        const arcCenter = mode === 'CSE' ? commandPoints[0] : commandPoints[1];
        const arcStart = mode === 'CSE' ? commandPoints[1] : commandPoints[0];
        const arcRadius = dist(arcCenter, arcStart);
        const minArcRadius = mode === 'CSE' ? 1e-4 : 1e-6;
        if (arcRadius >= minArcRadius && arcFromStartCenterEnd(arcStart, arcCenter, point)) {
          const actualEnd = polarPoint(arcCenter, arcRadius, angleOf(sub(point, arcCenter)));
          const endSnapTarget = resolveSnapCoincidentTarget(doc, snap, actualEnd, 1e-3);
          const endTarget = endSnapTarget ?? findCoincidentTarget(doc, actualEnd, 1e-3);
          let allowEnd = Boolean(endTarget);
          if (endTarget) {
            const centerSuppressed = Boolean(suppressedVertexIndices?.includes(2));
            const startSuppressed = Boolean(suppressedVertexIndices?.includes(0));
            const dxE = endTarget.point.x - actualEnd.x;
            const dyE = endTarget.point.y - actualEnd.y;
            const endFixedX = getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, 'x') >= 0;
            const endFixedY = getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, 'y') >= 0;
            if (!centerSuppressed) {
              const centerTol = centerWasTyped && !centerSnap ? 1e-6 : 1e-3;
              const concCenter = findConcentricTarget(doc, arcCenter, centerTol, undefined, centerSnap);
              if (concCenter) {
                const dxC = concCenter.entity.center.x - arcCenter.x;
                const dyC = concCenter.entity.center.y - arcCenter.y;
                const xBad =
                  Math.abs(dxE - dxC) > 2e-6 &&
                  endFixedX &&
                  getPointAxisFixedHops(concCenter.entity, 2, 'x') >= 0;
                const yBad =
                  Math.abs(dyE - dyC) > 2e-6 &&
                  endFixedY &&
                  getPointAxisFixedHops(concCenter.entity, 2, 'y') >= 0;
                if (xBad || yBad) allowEnd = false;
              }
            }
            if (allowEnd && !startSuppressed) {
              const startSnapTarget = resolveSnapCoincidentTarget(doc, startSnap, arcStart, 1e-3);
              const startTol = startWasTyped && !startSnap ? 1e-6 : 1e-3;
              const startTarget = startSnapTarget ?? findCoincidentTarget(doc, arcStart, startTol);
              // Explicit end OSNAP takes precedence over an ambient start match (matching commit's explicit-first sort!).
              if (startTarget && (!endSnapTarget || Boolean(startSnapTarget))) {
                const dxS = startTarget.point.x - arcStart.x;
                const dyS = startTarget.point.y - arcStart.y;
                const xBadS =
                  Math.abs(dxE - dxS) > 2e-6 &&
                  endFixedX &&
                  getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, 'x') >= 0;
                const yBadS =
                  Math.abs(dyE - dyS) > 2e-6 &&
                  endFixedY &&
                  getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, 'y') >= 0;
                if (xBadS || yBadS) allowEnd = false;
              }
            }
          }
          if (allowEnd && endTarget) {
            pushUnique({
              kind: 'coincident',
              glyph: INFER_GLYPHS.coincident,
              label: 'Coincident',
              anchorWorld: actualEnd,
              targetEntityId: endTarget.entity.id,
              targetPointIndex: endTarget.pointIndex,
            });
          }
        }
      } else {
        if (
          mode === '3P' &&
          commandStep === 2 &&
          commandPoints.length >= 2 &&
          !arcFrom3Points(commandPoints[0], commandPoints[1], point)
        ) {
          return { point, inferred, guides, suppressed: false };
        }
        const endSnapTarget = resolveSnapCoincidentTarget(doc, snap, point, 1e-3);
        const endTarget = endSnapTarget ?? findCoincidentTarget(doc, point, 1e-3);
        let allowEndTarget = Boolean(endTarget);
        if (endTarget && mode === '3P' && commandStep === 2 && commandPoints.length >= 2 && !suppressStartCoincident) {
          const startTol = startWasTyped && !startSnap ? 1e-6 : 1e-3;
          const startTarget =
            resolveSnapCoincidentTarget(doc, startSnap, commandPoints[0], 1e-3) ??
            findCoincidentTarget(doc, commandPoints[0], startTol);
          if (startTarget && !endSnapTarget) {
            const dxStart = startTarget.point.x - commandPoints[0].x;
            const dyStart = startTarget.point.y - commandPoints[0].y;
            const dxEnd = endTarget.point.x - point.x;
            const dyEnd = endTarget.point.y - point.y;
            const xConflict =
              Math.abs(dxEnd - dxStart) > 2e-6 &&
              getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, 'x') >= 0 &&
              getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, 'x') >= 0;
            const yConflict =
              Math.abs(dyEnd - dyStart) > 2e-6 &&
              getPointAxisFixedHops(startTarget.entity, startTarget.pointIndex, 'y') >= 0 &&
              getPointAxisFixedHops(endTarget.entity, endTarget.pointIndex, 'y') >= 0;
            if (xConflict || yConflict) allowEndTarget = false;
          }
        }
        if (allowEndTarget && endTarget) {
          pushUnique({
            kind: 'coincident',
            glyph: INFER_GLYPHS.coincident,
            label: 'Coincident',
            anchorWorld: point,
            targetEntityId: endTarget.entity.id,
            targetPointIndex: endTarget.pointIndex,
          });
        }
      }
    }
    return { point, inferred, guides, suppressed: false };
  }

  return { point, inferred, guides, suppressed: false };
}

function isCircleGeometricallyTangent(center: Point2D, radius: number, ref: CadEntity, tol: number): boolean {
  if (ref.type === 'line') {
    if (dist(ref.p1, ref.p2) <= 1e-6) return false;
    const dLine = Math.abs(signedDistPointToLine(center, ref.p1, ref.p2));
    return Math.abs(dLine - radius) <= tol;
  }
  if (isRound(ref)) {
    const dCenters = dist(center, ref.center);
    return Math.abs(dCenters - (radius + ref.radius)) <= tol || Math.abs(dCenters - Math.abs(radius - ref.radius)) <= tol;
  }
  return false;
}

/**
 * Create validated, deduplicated, conflict-free inferred constraints for a newly drawn entity.
 * Consumes live `inferredPreviews` + `startSnap`/`endSnap` so committed constraints match preview 1:1.
 */
export function createInferredConstraintsForNewEntity(
  docWithNewEntity: CadDocument,
  newEntity: CadEntity,
  options?: CreateInferredOptions,
): ParametricConstraint[] {
  if (!docWithNewEntity.settings.inferConstraints || docWithNewEntity.activeTraceId) return [];
  const tol = options?.tol ?? 1e-3;
  const candidates: ParametricConstraint[] = [];
  const baseDocWithoutNew: CadDocument = {
    ...docWithNewEntity,
    entities: docWithNewEntity.entities.filter((e) => e.id !== newEntity.id),
  };
  const baseEntityById = new Map(baseDocWithoutNew.entities.map((e) => [e.id, e]));

  const addGeo = (kind: GeometricConstraintKind, entityIds: string[], pointIndices?: number[]) => {
    candidates.push({
      id: createId('con'),
      category: 'geometric',
      kind,
      entityIds,
      ...(pointIndices ? { pointIndices } : {}),
    });
  };

  const addDim = (kind: DimensionalConstraintKind, entityIds: string[], targetValue: number, pointIndices?: number[]) => {
    if (!Number.isFinite(targetValue) || (kind !== 'angle' && targetValue <= 0)) return;
    const rounded = Number(targetValue.toFixed(6));
    if (kind !== 'angle' && rounded <= 0) return;
    candidates.push({
      id: createId('con'),
      category: 'dimensional',
      kind,
      entityIds,
      targetValue: rounded,
      expression: String(rounded),
      ...(pointIndices ? { pointIndices } : {}),
    });
  };

  const rawAutoDim = options?.autoDim ?? null;
  const autoDim = docWithNewEntity.settings.autoDimConstraints !== false ? rawAutoDim : null;
  const previews = options?.inferredPreviews ?? [];
  const suppressedVerts = options?.suppressedVertexIndices;
  const ucsRotated = Math.abs(docWithNewEntity.ucs?.rotation ?? 0) > 1e-6;

  if (newEntity.type === 'line') {
    const segLen = dist(newEntity.p1, newEntity.p2);
    if (segLen > 1e-6) {
      const ang = angleOf(sub(newEntity.p2, newEntity.p1));
      const hasExplicitTypedLen = rawAutoDim?.length !== undefined && rawAutoDim.length > 0 && !options?.endSnap;
      // Never flatten an explicitly typed non-cardinal polar angle (e.g. `@1000<0.05`) to World H/V!
      const hasNonCardinalExplicitAngle =
        rawAutoDim?.angleDeg !== undefined && !isAxisAlignedAngle(ang, 1e-9);

      // Start-point coincidence at p1 (0) always has top priority; tighten ambient match to 1e-6 if start was typed.
      const startAmbientTol = options?.startExactTol && !options?.startSnap ? 1e-6 : tol;
      const c1 = suppressedVerts?.has(0)
        ? null
        : resolveSnapCoincidentTarget(baseDocWithoutNew, options?.startSnap, newEntity.p1, tol, newEntity.id) ??
          findCoincidentTarget(baseDocWithoutNew, newEntity.p1, startAmbientTol, newEntity.id);
      if (c1) addGeo('coincident', [c1.entity.id, newEntity.id], [c1.pointIndex, 0]);

      // When user explicitly typed a distance/polar input (without an explicit endSnap), honor the typed length
      // BEFORE ambient endpoint proximity and tighten ambient coincidence tolerance to exact 1e-6 so a nearby
      // fixed point (e.g. 0.0005 away) cannot silently stretch the typed length.
      let addedAutoLen = false;
      if (hasExplicitTypedLen && autoDim?.length !== undefined && autoDim.length > 0) {
        addDim('distance', [newEntity.id], autoDim.length);
        addedAutoLen = true;
      }

      const endAmbientTol =
        hasExplicitTypedLen || ((options?.endExactTol || options?.exactAxisHVOnly) && !options?.endSnap) ? 1e-6 : tol;
      const c2 = suppressedVerts?.has(1)
        ? null
        : resolveSnapCoincidentTarget(baseDocWithoutNew, options?.endSnap, newEntity.p2, tol, newEntity.id) ??
          findCoincidentTarget(baseDocWithoutNew, newEntity.p2, endAmbientTol, newEntity.id);
      if (c2 && !(c1 && c1.entity.id === c2.entity.id && c1.pointIndex === c2.pointIndex)) {
        addGeo('coincident', [c2.entity.id, newEntity.id], [c2.pointIndex, 1]);
      }

      const preferExplicitAngle = hasNonCardinalExplicitAngle || (autoDim?.angleDeg !== undefined && ucsRotated);
      const lineHvTol = options?.exactAxisHVOnly ? 1e-9 : COMMIT_ANGLE_TOL_SIN;
      const hv = preferExplicitAngle ? null : isAxisAlignedAngle(ang, lineHvTol);
      if (hv) {
        addGeo(hv, [newEntity.id]);
      }

      // Consume explicit live-inferred parallel / perpendicular / tangent previews so preview === commit!
      let addedPerp = false;
      let addedPar = false;
      let addedTan = false;
      for (const pv of previews) {
        if (!pv.targetEntityId) continue;
        const ref = baseEntityById.get(pv.targetEntityId);
        if (!ref) continue;
        if (pv.kind === 'parallel' && !hv && !addedPar && ref.type === 'line' && dist(ref.p1, ref.p2) > 1e-6) {
          const refAng = angleOf(sub(ref.p2, ref.p1));
          if (Math.abs(Math.sin(ang - refAng)) <= COMMIT_ANGLE_TOL_SIN) {
            addGeo('parallel', [ref.id, newEntity.id]);
            addedPar = true;
          }
        } else if (pv.kind === 'perpendicular' && !addedPerp && isLinear(ref)) {
          const refAxis =
            ref.type === 'line' && dist(ref.p1, ref.p2) > 1e-6
              ? isAxisAlignedAngle(angleOf(sub(ref.p2, ref.p1)), COMMIT_ANGLE_TOL_SIN)
              : null;
          if (!(hv && refAxis)) {
            addGeo(
              'perpendicular',
              [ref.id, newEntity.id],
              ref.type === 'polyline' && pv.targetPointIndex !== undefined ? [pv.targetPointIndex, 0] : undefined,
            );
            addedPerp = true;
          }
        } else if (pv.kind === 'tangent' && !addedTan && isRound(ref)) {
          const dCenter = Math.abs(signedDistPointToLine(ref.center, newEntity.p1, newEntity.p2));
          if (Math.abs(dCenter - ref.radius) <= Math.max(tol * 2, ref.radius * 1e-3)) {
            addGeo('tangent', [ref.id, newEntity.id]);
            addedTan = true;
          }
        }
      }

      // Fallback headless checks (ONLY when live previews were not supplied, e.g. CLI/scripted LINE)
      if (!hv && !addedPerp && options?.inferredPreviews === undefined) {
        // When user explicitly typed a coordinate or angle (e.g. `@1000<135.05`), only infer perpendicular on exact 90° (1e-9)!
        const perpTol =
          options?.exactAxisHVOnly || rawAutoDim?.angleDeg !== undefined ? 1e-9 : COMMIT_ANGLE_TOL_SIN;
        const conn = findConnectedAngledEdge(baseDocWithoutNew, newEntity.p1, tol, newEntity.id);
        if (conn && Math.abs(Math.cos(ang - conn.angle)) <= perpTol) {
          addGeo('perpendicular', [conn.entityId, newEntity.id], conn.edgeIndex !== undefined ? [conn.edgeIndex, 0] : undefined);
          addedPerp = true;
        }
      }
      if (!addedPerp && options?.endSnap?.kind === 'perpendicular' && options.endSnap.entityId) {
        const ref = baseEntityById.get(options.endSnap.entityId);
        if (ref && isLinear(ref)) {
          const refAxis =
            ref.type === 'line' && dist(ref.p1, ref.p2) > 1e-6
              ? isAxisAlignedAngle(angleOf(sub(ref.p2, ref.p1)), COMMIT_ANGLE_TOL_SIN)
              : null;
          if (!(hv && refAxis)) {
            addGeo(
              'perpendicular',
              [ref.id, newEntity.id],
              ref.type === 'polyline' && options.endSnap.pointIndex !== undefined ? [options.endSnap.pointIndex, 0] : undefined,
            );
          }
        }
      }
      if (!hv && !addedPar && options?.endSnap?.kind === 'parallel' && options.endSnap.entityId) {
        const ref = baseEntityById.get(options.endSnap.entityId);
        if (ref && ref.type === 'line') {
          addGeo('parallel', [ref.id, newEntity.id]);
        }
      }
      if (!addedTan && options?.endSnap?.kind === 'tangent' && options.endSnap.entityId) {
        const ref = baseEntityById.get(options.endSnap.entityId);
        if (ref && isRound(ref)) {
          const dCenter = Math.abs(signedDistPointToLine(ref.center, newEntity.p1, newEntity.p2));
          if (Math.abs(dCenter - ref.radius) <= Math.max(tol * 2, ref.radius * 1e-3)) {
            addGeo('tangent', [ref.id, newEntity.id]);
          }
        }
      }

      // Optional Auto-Dimensional constraints on typed length/angle
      if (!addedAutoLen && autoDim?.length !== undefined && autoDim.length > 0) {
        addDim('distance', [newEntity.id], autoDim.length);
      }
      if (autoDim?.angleDeg !== undefined && !hv) {
        addDim('angle', [newEntity.id], autoDim.angleDeg);
      }
    }
  } else if (newEntity.type === 'polyline' && newEntity.vertices.length >= 2) {
    const verts = newEntity.vertices;
    const segCount = newEntity.closed ? verts.length : verts.length - 1;
    const suppressedSegs = options?.suppressedSegmentIndices;
    const maxSegs = Math.min(segCount, MAX_INFERRED_PLINE_SEGMENTS);

    const rawSegDimByIdx = new Map<number, { length?: number; angleDeg?: number }>();
    if (rawAutoDim?.plineSegmentDims) {
      for (const sd of rawAutoDim.plineSegmentDims) rawSegDimByIdx.set(sd.segIndex, sd);
    }

    // Queue vertex coincidences FIRST so explicit picked fixed anchors take priority over H/V (matching LINE 1:1)!
    const attachedVertexIndices = new Set<number>();
    for (const pv of previews) {
      if (pv.kind === 'coincident' && pv.targetEntityId && pv.sourcePointIndex !== undefined) {
        const vIdx = pv.sourcePointIndex;
        if (vIdx < 0 || vIdx >= verts.length || attachedVertexIndices.has(vIdx)) continue;
        const ref = baseEntityById.get(pv.targetEntityId);
        if (!ref) continue;
        const typedIntoVertex = Boolean(
          !options?.endSnap && (rawSegDimByIdx.has(vIdx - 1) || options?.exactAxisSegIndices?.has(vIdx - 1)),
        );
        const pvTol = typedIntoVertex ? 1e-6 : tol;
        const match = resolveEntityPointNear(ref, pv.targetPointIndex, verts[vIdx], pvTol, pv.targetPointIndex === 2);
        if (match) {
          addGeo('coincident', [ref.id, newEntity.id], [match.index, vIdx]);
          attachedVertexIndices.add(vIdx);
        }
      }
    }
    // Fallback start/end/opposite-corner coincidences (honoring Ctrl-suppressed vertex clicks and RECTANG mode!)
    const isCutRectang = options?.rectangMode === 'cut';
    if (!isCutRectang && !attachedVertexIndices.has(0) && !suppressedVerts?.has(0)) {
      const startAmbientTol = options?.startExactTol && !options?.startSnap ? 1e-6 : tol;
      const cStart =
        resolveSnapCoincidentTarget(baseDocWithoutNew, options?.startSnap, verts[0], tol, newEntity.id) ??
        findCoincidentTarget(baseDocWithoutNew, verts[0], startAmbientTol, newEntity.id);
      if (cStart) {
        addGeo('coincident', [cStart.entity.id, newEntity.id], [cStart.pointIndex, 0]);
        attachedVertexIndices.add(0);
      }
    }
    const addedAutoPlineDistSegs = new Set<number>();
    if (!newEntity.closed) {
      const lastIdx = verts.length - 1;
      const lastSegIdx = lastIdx - 1;
      const lastSegTyped = Boolean(
        !options?.endSnap &&
          (options?.endExactTol || rawSegDimByIdx.has(lastSegIdx) || options?.exactAxisSegIndices?.has(lastSegIdx)),
      );
      // Match LINE priority: queue typed final-segment distance BEFORE ambient endpoint coincidence!
      const lastAutoDim =
        !options?.endSnap && !suppressedSegs?.has(lastSegIdx)
          ? autoDim?.plineSegmentDims?.find((d) => d.segIndex === lastSegIdx && d.length !== undefined && d.length > 0)
          : undefined;
      if (lastAutoDim && lastAutoDim.length !== undefined && lastSegIdx >= 0 && lastSegIdx < segCount) {
        addDim('distance', [newEntity.id], lastAutoDim.length, [lastSegIdx, lastIdx]);
        addedAutoPlineDistSegs.add(lastSegIdx);
      }
      if (!attachedVertexIndices.has(lastIdx) && !suppressedVerts?.has(lastIdx)) {
        const endAmbientTol = lastSegTyped ? 1e-6 : tol;
        const cEnd =
          resolveSnapCoincidentTarget(baseDocWithoutNew, options?.endSnap, verts[lastIdx], tol, newEntity.id) ??
          findCoincidentTarget(baseDocWithoutNew, verts[lastIdx], endAmbientTol, newEntity.id);
        if (cEnd) {
          addGeo('coincident', [cEnd.entity.id, newEntity.id], [cEnd.pointIndex, lastIdx]);
          attachedVertexIndices.add(lastIdx);
        }
      }
    } else if (options?.rectangMode === 'sharp' && verts.length === 4 && !attachedVertexIndices.has(2) && !suppressedVerts?.has(2)) {
      // Sharp 4-vertex RECTANG: check opposite corner (vertex 2) coincidence (never applied to closed 4-vertex PLINE!).
      // Tighten ambient tolerance to 1e-6 when the opposite corner was entered as an explicit typed coordinate.
      const oppAmbientTol = options?.endExactTol && !options?.endSnap ? 1e-6 : tol;
      const cOpp =
        resolveSnapCoincidentTarget(baseDocWithoutNew, options?.endSnap, verts[2], tol, newEntity.id) ??
        findCoincidentTarget(baseDocWithoutNew, verts[2], oppAmbientTol, newEntity.id);
      if (cOpp) {
        addGeo('coincident', [cOpp.entity.id, newEntity.id], [cOpp.pointIndex, 2]);
        attachedVertexIndices.add(2);
      }
    }

    const hvSegIndices = new Set<number>();
    for (let i = 0; i < maxSegs; i++) {
      if (verts[i].bulge || suppressedSegs?.has(i)) continue;
      const nextIdx = (i + 1) % verts.length;
      const p = verts[i];
      const q = verts[nextIdx];
      if (dist(p, q) <= 1e-6) continue;
      const segAng = angleOf(sub(q, p));
      const typedSeg = rawSegDimByIdx.get(i);
      const hasNonCardinalTypedAngle =
        typedSeg?.angleDeg !== undefined && !isAxisAlignedAngle(segAng, 1e-9);
      const segHvTol =
        options?.exactAxisHVOnly || options?.exactAxisSegIndices?.has(i) ? 1e-9 : COMMIT_ANGLE_TOL_SIN;
      const hv = hasNonCardinalTypedAngle ? null : isAxisAlignedAngle(segAng, segHvTol);
      if (hv) {
        addGeo(hv, [newEntity.id], [i, nextIdx]);
        hvSegIndices.add(i);
      }
    }

    // Consume previewed parallel and perpendicular relations on polylines & rectangles!
    for (const pv of previews) {
      if (pv.kind === 'parallel' && pv.targetEntityId && pv.sourcePointIndex !== undefined) {
        const segIdx = pv.sourcePointIndex;
        if (suppressedSegs?.has(segIdx) || segIdx < 0 || segIdx >= segCount || verts[segIdx].bulge) continue;
        const ref = baseEntityById.get(pv.targetEntityId);
        if (ref && ref.type === 'line' && dist(ref.p1, ref.p2) > 1e-6) {
          const p = verts[segIdx];
          const q = verts[(segIdx + 1) % verts.length];
          if (dist(p, q) > 1e-6 && !isAxisAlignedAngle(angleOf(sub(q, p)), COMMIT_ANGLE_TOL_SIN)) {
            const diff = angleOf(sub(q, p)) - angleOf(sub(ref.p2, ref.p1));
            if (Math.abs(Math.sin(diff)) <= COMMIT_ANGLE_TOL_SIN) {
              addGeo('parallel', [ref.id, newEntity.id], [0, segIdx]);
            }
          }
        }
      } else if (pv.kind === 'perpendicular' && pv.sourcePointIndex !== undefined) {
        const segIdx = pv.sourcePointIndex;
        if (suppressedSegs?.has(segIdx) || segIdx < 0 || segIdx >= segCount || verts[segIdx].bulge) continue;
        const p = verts[segIdx];
        const q = verts[(segIdx + 1) % verts.length];
        if (dist(p, q) <= 1e-6) continue;
        const segAng = angleOf(sub(q, p));
        if (pv.targetEntityId) {
          const ref = baseEntityById.get(pv.targetEntityId);
          if (ref && isLinear(ref)) {
            addGeo(
              'perpendicular',
              [ref.id, newEntity.id],
              [ref.type === 'polyline' ? (pv.targetPointIndex ?? 0) : 0, segIdx],
            );
          }
        } else if (pv.targetPointIndex !== undefined && pv.targetPointIndex >= 0 && pv.targetPointIndex < segCount) {
          // Self-perpendicular between consecutive angled segments of the same polyline
          const prevIdx = pv.targetPointIndex;
          const pa = verts[prevIdx];
          const pb = verts[(prevIdx + 1) % verts.length];
          if (dist(pa, pb) > 1e-6 && Math.abs(Math.cos(segAng - angleOf(sub(pb, pa)))) <= COMMIT_ANGLE_TOL_SIN) {
            addGeo('perpendicular', [newEntity.id, newEntity.id], [prevIdx, segIdx]);
          }
        }
      }
    }

    if (autoDim?.rectWidth !== undefined && autoDim?.rectHeight !== undefined && newEntity.closed && verts.length === 4) {
      addDim('horizontalDist', [newEntity.id], Math.abs(autoDim.rectWidth), [0, 1]);
      addDim('verticalDist', [newEntity.id], Math.abs(autoDim.rectHeight), [1, 2]);
    }
    if (autoDim?.plineSegmentDims) {
      for (const sd of autoDim.plineSegmentDims) {
        if (suppressedSegs?.has(sd.segIndex) || sd.segIndex < 0 || sd.segIndex >= segCount) continue;
        const nextIdx = (sd.segIndex + 1) % verts.length;
        if (sd.length !== undefined && sd.length > 0 && !addedAutoPlineDistSegs.has(sd.segIndex)) {
          addDim('distance', [newEntity.id], sd.length, [sd.segIndex, nextIdx]);
        }
        if (sd.angleDeg !== undefined && !hvSegIndices.has(sd.segIndex)) {
          addDim('angle', [newEntity.id], sd.angleDeg, [sd.segIndex, nextIdx]);
        }
      }
    }
  } else if (newEntity.type === 'circle') {
    if (!options?.skipCenterCoincident && !suppressedVerts?.has(0)) {
      const centerAmbientTol = options?.startExactTol && !options?.startSnap ? 1e-6 : tol;
      const conc = findConcentricTarget(baseDocWithoutNew, newEntity.center, centerAmbientTol, newEntity.id, options?.startSnap);
      if (conc) {
        addGeo('concentric', [conc.entity.id, newEntity.id]);
      } else {
        const cCenter =
          resolveSnapCoincidentTarget(baseDocWithoutNew, options?.startSnap, newEntity.center, tol, newEntity.id) ??
          findCoincidentTarget(baseDocWithoutNew, newEntity.center, centerAmbientTol, newEntity.id);
        if (cCenter) {
          addGeo('coincident', [cCenter.entity.id, newEntity.id], [cCenter.pointIndex, 2]);
        }
      }
    }
    if (!options?.skipCenterCoincident && options?.endSnap?.kind === 'tangent' && options.endSnap.entityId) {
      const ref = baseEntityById.get(options.endSnap.entityId);
      if (
        ref &&
        isCircleGeometricallyTangent(newEntity.center, newEntity.radius, ref, Math.max(tol * 2, newEntity.radius * 1e-3))
      ) {
        addGeo('tangent', [ref.id, newEntity.id]);
      }
    }
    if (autoDim?.diameter !== undefined && autoDim.diameter > 0) {
      addDim('diameter', [newEntity.id], autoDim.diameter);
    } else if (autoDim?.radius !== undefined && autoDim.radius > 0) {
      addDim('radius', [newEntity.id], autoDim.radius);
    }
  } else if (newEntity.type === 'arc') {
    if (!options?.skipCenterCoincident && !suppressedVerts?.has(2)) {
      const centerAmbientTol = options?.centerExactTol && !options?.centerSnap ? 1e-6 : tol;
      const conc = findConcentricTarget(baseDocWithoutNew, newEntity.center, centerAmbientTol, newEntity.id, options?.centerSnap);
      if (conc) addGeo('concentric', [conc.entity.id, newEntity.id]);
    }
    const ends = arcEndpoints(newEntity);
    const swapped = Boolean(options?.swappedEndpoints);
    const startAmbientTol = options?.startExactTol && !options?.startSnap ? 1e-6 : tol;
    const endAmbientTol = options?.endExactTol && !options?.endSnap ? 1e-6 : tol;
    const arcEndChecks: Array<{
      idx: 0 | 1;
      explicit: boolean;
      isClickedStart: boolean;
      target: { entity: CadEntity; pointIndex: number };
    }> = [];
    if (!suppressedVerts?.has(0)) {
      const exp = resolveSnapCoincidentTarget(baseDocWithoutNew, options?.startSnap, ends.start, tol, newEntity.id);
      const target = exp ?? findCoincidentTarget(baseDocWithoutNew, ends.start, startAmbientTol, newEntity.id);
      if (target) arcEndChecks.push({ idx: 0, explicit: Boolean(exp), isClickedStart: !swapped, target });
    }
    if (!suppressedVerts?.has(1)) {
      const exp = resolveSnapCoincidentTarget(baseDocWithoutNew, options?.endSnap, ends.end, tol, newEntity.id);
      const target = exp ?? findCoincidentTarget(baseDocWithoutNew, ends.end, endAmbientTol, newEntity.id);
      if (target) arcEndChecks.push({ idx: 1, explicit: Boolean(exp), isClickedStart: swapped, target });
    }
    // Explicit OSNAP endpoints always take priority over ambient proximity matches, and clicked start beats clicked end
    // when both have equal priority (even when CW/CCW arc normalization swaps 0 & 1).
    arcEndChecks.sort(
      (a, b) => Number(b.explicit) - Number(a.explicit) || Number(b.isClickedStart) - Number(a.isClickedStart),
    );
    for (const item of arcEndChecks) {
      addGeo('coincident', [item.target.entity.id, newEntity.id], [item.target.pointIndex, item.idx]);
    }
    if (autoDim?.radius !== undefined && autoDim.radius > 0) {
      addDim('radius', [newEntity.id], autoDim.radius);
    }
  }

  if (candidates.length === 0) return [];

  // Component-scoped validation with O(C) batch + divide-and-conquer fast-path:
  // Eliminates O(C^2) repeated component extractions, DOF analyses, and solves on long Auto-Dim PLINEs (2,048+ segs)
  // while preserving exact priority order and conflict/redundancy/collapse/displacement semantics!
  const allEntityMap = new Map(docWithNewEntity.entities.map((e) => [e.id, e]));

  const tryValidateBatch = (
    baseDoc: CadDocument,
    batch: readonly ParametricConstraint[],
  ): { ok: boolean; trialDoc: CadDocument } => {
    const trialDoc: CadDocument = {
      ...baseDoc,
      constraints: [...(baseDoc.constraints ?? []), ...batch],
    };
    const batchEntIds = new Set<string>();
    const batchIdSet = new Set<string>();
    for (const c of batch) {
      batchIdSet.add(c.id);
      for (const eid of c.entityIds) batchEntIds.add(eid);
    }
    const comp = extractConstraintComponent(trialDoc, Array.from(batchEntIds));
    const compEntities: CadEntity[] = [];
    for (const eid of comp.entityIds) {
      const ent = allEntityMap.get(eid);
      if (ent) compEntities.push(ent);
    }
    const baseCompDoc: CadDocument = {
      ...baseDoc,
      entities: compEntities,
      constraints: comp.constraints.filter((x) => !batchIdSet.has(x.id)),
    };
    const trialCompDoc: CadDocument = {
      ...baseDoc,
      entities: compEntities,
      constraints: comp.constraints,
    };
    const baselineConflicts = new Set(analyzeParametricDof(baseCompDoc, { skipJacobianRedundancy: true }).conflictingConstraintIds);
    const dof = analyzeParametricDof(trialCompDoc, { skipJacobianRedundancy: true });
    const hasNewConflict = dof.conflictingConstraintIds.some((id) => !baselineConflicts.has(id));
    const hasBatchRedundant = dof.redundantConstraintIds.some((id) => batchIdSet.has(id));
    if (hasNewConflict || hasBatchRedundant) return { ok: false, trialDoc };

    // Compact large polylines (>64 vertices) before solver checks so 100k-vertex commits validate in ~1–2 ms!
    const compacted = compactPolylinesForSolve(compEntities, comp.constraints);
    const solveTrialDoc: CadDocument =
      compacted.originalPolys.size > 0
        ? { ...baseDoc, entities: compacted.entities, constraints: compacted.constraints }
        : trialCompDoc;

    // Fast check at exact commit tolerance (1e-6) + full (strict + relative) collapse & displacement guards
    // matching `solveWithPriorityFallback` 1:1 so inference never accepts a constraint set commit would reject.
    const quick = solveConstraints(solveTrialDoc, 2, 1e-6, { skipAssociativeSync: true });
    if (
      !quick.converged ||
      !Number.isFinite(quick.maxError) ||
      hasCollapsedConstrainedEntity(solveTrialDoc, quick.doc, false) ||
      hasCompactedClosingEdgeCollapse(compacted, quick.doc.entities, false) ||
      hasExceededMaxDisplacement(solveTrialDoc.entities, quick.doc.entities)
    ) {
      const safe = solveConstraintsSafe(solveTrialDoc, { maxIterations: 160 });
      if (
        safe.rolledBack ||
        hasCollapsedConstrainedEntity(solveTrialDoc, safe.doc, false) ||
        hasCompactedClosingEdgeCollapse(compacted, safe.doc.entities, false)
      ) {
        return { ok: false, trialDoc };
      }
    }
    return { ok: true, trialDoc };
  };

  // Fast-path 1: If the full candidate set is conflict-free, non-redundant, and converges cleanly together,
  // accept the whole batch in ONE O(C) pass!
  if (candidates.length > 1) {
    const whole = tryValidateBatch(docWithNewEntity, candidates);
    if (whole.ok) return candidates;
  }

  const accepted: ParametricConstraint[] = [];
  let runningDoc = docWithNewEntity;

  const acceptSequential = (list: readonly ParametricConstraint[]) => {
    for (const c of list) {
      const res = tryValidateBatch(runningDoc, [c]);
      if (res.ok) {
        accepted.push(c);
        runningDoc = res.trialDoc;
      }
    }
  };

  const acceptDivideAndConquer = (list: readonly ParametricConstraint[], skipWholeCheck = false) => {
    if (list.length === 0) return;
    if (list.length <= 2) {
      acceptSequential(list);
      return;
    }
    if (!skipWholeCheck) {
      const batchRes = tryValidateBatch(runningDoc, list);
      if (batchRes.ok) {
        accepted.push(...list);
        runningDoc = batchRes.trialDoc;
        return;
      }
    }
    const mid = list.length >> 1;
    acceptDivideAndConquer(list.slice(0, mid));
    acceptDivideAndConquer(list.slice(mid));
  };

  // Preserve exact candidate priority order (e.g. typed final-segment distance queued BEFORE ambient coincidence)
  // via order-preserving divide-and-conquer batching (O(C) when clean, O(k log N) when a subset conflicts).
  if (candidates.length > 4) {
    acceptDivideAndConquer(candidates, true);
  } else {
    acceptSequential(candidates);
  }

  return accepted;
}

/** Measure a sensible default numeric value for a dimensional constraint on 1 or 2 entities (signed for angles to match solver). */
export function measureConstraintDefaultValue(
  kind: DimensionalConstraintKind,
  entities: readonly CadEntity[],
  pointIndices?: readonly number[],
): number | null {
  const a = entities[0];
  const b = entities[1];
  if (!a) return null;

  if (kind === 'radius' || kind === 'diameter') {
    if (!isRound(a)) return null;
    return kind === 'diameter' ? a.radius * 2 : a.radius;
  }

  if (kind === 'angle') {
    const edgeAngle = (e: CadEntity, idx?: number): number | null => {
      if (e.type === 'line' && dist(e.p1, e.p2) > 1e-9) return angleOf(sub(e.p2, e.p1));
      if (e.type === 'polyline' && e.vertices.length >= 2) {
        const i0 = idx ?? 0;
        const i1 = (i0 + 1) % e.vertices.length;
        const p = e.vertices[i0];
        const q = e.vertices[i1];
        if (p && q && dist(p, q) > 1e-9) return angleOf(sub(q, p));
      }
      return null;
    };
    const angA = edgeAngle(a, pointIndices?.[0]);
    if (angA === null) return null;
    if (!b) {
      return (angA * RAD2DEG + 360) % 360;
    }
    const angB = edgeAngle(b, pointIndices?.[1]);
    if (angB === null) return null;
    // Signed relative angle matching solver.ts: base + offset = follower -> offset = follower - base
    return normalizeAngleSigned(angB - angA) * RAD2DEG;
  }

  // distance / horizontalDist / verticalDist
  const getPt = (e: CadEntity, idx?: number): Point2D | null => {
    const pts = entityConstraintPoints(e, true);
    if (idx !== undefined) {
      const found = pts.find((p) => p.index === idx);
      if (found) return found.point;
    }
    return pts[0]?.point ?? null;
  };

  let p: Point2D | null = null;
  let q: Point2D | null = null;
  if (!b) {
    if (a.type === 'line') {
      p = a.p1;
      q = a.p2;
    } else if (a.type === 'polyline' && a.vertices.length >= 2) {
      const i0 = pointIndices?.[0] ?? 0;
      const i1 = pointIndices?.[1] ?? (i0 + 1) % a.vertices.length;
      p = a.vertices[i0] ?? a.vertices[0];
      q = a.vertices[i1] ?? a.vertices[1];
    } else if (a.type === 'arc') {
      const ends = arcEndpoints(a);
      p = ends.start;
      q = ends.end;
    }
  } else {
    p = getPt(a, pointIndices?.[0] ?? (isRound(a) ? 2 : 0));
    q = getPt(b, pointIndices?.[1] ?? (isRound(b) ? 2 : 0));
  }

  if (!p || !q) return null;
  if (kind === 'horizontalDist') return Math.abs(q.x - p.x);
  if (kind === 'verticalDist') return Math.abs(q.y - p.y);
  return dist(p, q);
}

/**
 * The ends of the straight edge an angle rule measures: a line, or (only when the clicked segment is known) the
 * straight polyline segment starting at vertex `index`.
 */
function angleEdgeEnds(e: CadEntity | undefined, index: number | undefined): [Point2D, Point2D] | undefined {
  if (e?.type === 'line') return [e.p1, e.p2];
  if (e?.type !== 'polyline' || index === undefined) return undefined;
  const n = e.vertices.length;
  const p = e.vertices[index];
  const q = e.vertices[(index + 1) % n];
  if (!p || !q || (!e.closed && index >= n - 1) || Math.abs(p.bulge ?? 0) > 1e-7) return undefined;
  return [p, q];
}

/**
 * The rays of a joined corner start at the shared endpoint, regardless of drawing direction. Two lines, or (with
 * `pointIndices`, the clicked segments) a line and a polyline edge or two edges of one polyline that meet.
 */
export function measureJoinedLineAngle(entities: readonly CadEntity[], pointIndices?: readonly number[]): {
  value: number;
  reference: NonNullable<ParametricConstraint['angleReference']>;
} | undefined {
  const [a, b] = entities;
  const edgeA = angleEdgeEnds(a, pointIndices?.[0]);
  const edgeB = angleEdgeEnds(b, pointIndices?.[1]);
  if (!edgeA || !edgeB || (a.id === b.id && pointIndices?.[0] === pointIndices?.[1])) return undefined;
  const endsA = edgeA;
  const endsB = edgeB;
  const tolerance = 1e-6 * Math.max(1, dist(endsA[0], endsA[1]), dist(endsB[0], endsB[1]));
  const cornerA = endsA.findIndex((p) => endsB.some((q) => dist(p, q) <= tolerance));
  if (cornerA < 0) return undefined;
  const cornerB = endsB.findIndex((q) => dist(endsA[cornerA], q) <= tolerance);
  const signed = measureConstraintDefaultValue('angle', entities, a.type === 'line' && b.type === 'line' ? undefined : pointIndices);
  if (signed === null) return undefined;
  const offset = cornerA === cornerB ? 0 : 180;
  const included = normalizeAngleSigned((signed - offset) * DEG2RAD) * RAD2DEG;
  return { value: Math.abs(included), reference: { direction: included < 0 ? -1 : 1, offset } };
}

/** Value shown before a user enters or locks a dimension. Existing stored angles stay directed. */
export function measureDimensionInputValue(
  kind: DimensionalConstraintKind,
  entities: readonly CadEntity[],
  pointIndices?: readonly number[],
): number | null {
  return (kind === 'angle' ? measureJoinedLineAngle(entities, pointIndices)?.value : undefined) ??
    measureConstraintDefaultValue(kind, entities, pointIndices);
}

export function joinedAngleReference(
  kind: ParametricConstraint['kind'],
  entities: readonly CadEntity[],
  value: number | undefined,
  pointIndices?: readonly number[],
): ParametricConstraint['angleReference'] {
  return kind === 'angle' && value !== undefined && value >= 0 && value <= 180
    ? measureJoinedLineAngle(entities, pointIndices)?.reference
    : undefined;
}

/** Return the applicable 1-click constraints for the currently selected entities (used by Quick-Constrain HUD). */
export function computeApplicableConstraints(entities: readonly CadEntity[]): QuickConstraintOption[] {
  const valid = entities.filter(isConstrainableEntity);
  if (valid.length === 0 || valid.length > 3) return [];

  const opt = (
    category: 'geometric' | 'dimensional',
    kind: ConstraintKind,
    label: string,
    shortLabel: string,
  ): QuickConstraintOption => ({
    category,
    kind,
    glyph: INFER_GLYPHS[kind],
    label,
    shortLabel,
  });

  if (valid.length === 1) {
    const e = valid[0];
    if (e.type === 'line') {
      return [
        opt('geometric', 'horizontal', 'Horizontal', 'H'),
        opt('geometric', 'vertical', 'Vertical', 'V'),
        opt('geometric', 'fix', 'Fix (Lock)', 'Fix'),
        opt('dimensional', 'distance', 'Length', 'Len'),
        opt('dimensional', 'angle', 'Angle', 'Ang'),
      ];
    }
    if (isRound(e)) {
      return [
        opt('dimensional', 'radius', 'Radius', 'R'),
        opt('dimensional', 'diameter', 'Diameter', 'Ø'),
        opt('geometric', 'fix', 'Fix (Lock)', 'Fix'),
      ];
    }
    if (e.type === 'polyline') {
      return [
        opt('geometric', 'horizontal', 'Horizontal (Seg 1)', 'H'),
        opt('geometric', 'vertical', 'Vertical (Seg 1)', 'V'),
        opt('geometric', 'fix', 'Fix (Lock)', 'Fix'),
        opt('dimensional', 'distance', 'Seg Length', 'Len'),
      ];
    }
    if (e.type === 'point') {
      return [opt('geometric', 'fix', 'Fix (Lock)', 'Fix')];
    }
    return [opt('geometric', 'fix', 'Fix (Lock)', 'Fix')];
  }

  if (valid.length === 2) {
    const [a, b] = valid;
    const out: QuickConstraintOption[] = [];
    if (isLinear(a) && isLinear(b)) {
      out.push(
        opt('geometric', 'perpendicular', 'Perpendicular', 'Perp'),
        opt('geometric', 'parallel', 'Parallel', 'Par'),
        opt('geometric', 'equal', 'Equal Length', 'Eq'),
        opt('geometric', 'coincident', 'Coincident', 'Coinc'),
        opt('geometric', 'collinear', 'Collinear', 'Col'),
        opt('dimensional', 'angle', 'Angle', 'Ang'),
        opt('dimensional', 'distance', 'Distance', 'Dist'),
      );
      return out;
    }
    if (isRound(a) && isRound(b)) {
      out.push(
        opt('geometric', 'concentric', 'Concentric', 'Conc'),
        opt('geometric', 'equal', 'Equal Radius', 'Eq'),
        opt('geometric', 'tangent', 'Tangent', 'Tan'),
        opt('dimensional', 'distance', 'Center Dist', 'Dist'),
      );
      return out;
    }
    if ((isLinear(a) && isRound(b)) || (isRound(a) && isLinear(b))) {
      out.push(
        opt('geometric', 'tangent', 'Tangent', 'Tan'),
        opt('geometric', 'coincident', 'Coincident', 'Coinc'),
        opt('dimensional', 'distance', 'Distance', 'Dist'),
      );
      return out;
    }
    out.push(
      opt('geometric', 'coincident', 'Coincident', 'Coinc'),
      opt('geometric', 'horizontal', 'Align Horiz', 'H'),
      opt('geometric', 'vertical', 'Align Vert', 'V'),
      opt('dimensional', 'distance', 'Distance', 'Dist'),
      opt('dimensional', 'horizontalDist', 'Horiz Dist', 'dX'),
      opt('dimensional', 'verticalDist', 'Vert Dist', 'dY'),
    );
    return out;
  }

  // 3 entities (in selection order!): Symmetric (entity1, entity2, axis line)
  const [a, b, c] = valid;
  if (a.type === b.type && isLinear(c)) {
    return [opt('geometric', 'symmetric', 'Symmetric (3rd = axis)', 'Sym')];
  }
  return [];
}
