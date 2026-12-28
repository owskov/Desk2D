import {
  angleBetweenPoints,
  arcEndpoints,
  arcMidpoint,
  BBox,
  bboxExpand,
  bboxFromArc,
  bboxFromCircle,
  bboxFromPoints,
  bboxIntersects,
  closestPointOnArc,
  closestPointOnCircle,
  closestPointOnSegment,
  computeMLineOutlines,
  CurvePrimitive,
  decomposePolyline,
  DEG2RAD,
  dist,
  EPS,
  intersectInfiniteLineCircle,
  intersectPrimitives,
  isAngleOnArc,
  matApply,
  matBlockTransform,
  matMultiply,
  Matrix2D,
  midpoint,
  Point2D,
  polarPoint,
  polygonCentroid,
  projectPointOnLine,
  RAD2DEG,
  rotatePoint,
  samplePolyline,
  tangentPointsFromPointToCircle,
} from '@geom/index';
import { CadDocument, CadEntity, EllipseEntity, LineEntity, MIN_CAMERA_ZOOM } from './types';
import { isEntityVisible } from './colors';
import { xrefChildDoc } from './xrefLayers';
import {
  wallSegments,
  clipEntitiesToPolygon,
  constructionLineDistance,
  entityBBox,
  entityDistanceToPoint,
  entityToPrimitives,
  getCachedSplinePoints,
  getDocumentSceneIndex,
  getPdfUnderlayFrameCorners,
  getPdfUnderlayWorldEntities,
  isLargeDocumentForIndex,
  mayContainConstructionLine,
  nearUnboundedEntry,
  transformEntityByMatrix,
} from './entityOps';
import { resolveDynamicInsertEntities } from './blockOps';
import { CompiledInsert, getCachedPolylinePieces } from './spatialIndex';
import { getCachedPolylineTessellatedCurves, getCachedRegionSnapData, isAngleOnRegionEllipse, regionToPrimitives } from './regionSnap';
import { applyIsometricConstraint, resolveExtendedSnap } from './precisionOps';

export type SnapKind =
  | 'endpoint'
  | 'midpoint'
  | 'center'
  | 'geometricCenter'
  | 'quadrant'
  | 'intersection'
  | 'perpendicular'
  | 'tangent'
  | 'nearest'
  | 'node'
  | 'extension'
  | 'parallel'
  | 'insertion'
  | 'grid'
  | 'polar'
  | 'otrack';

export interface GuideRay {
  origin: Point2D;
  angleRad: number;
  label?: string;
}

export interface SnapResult {
  point: Point2D;
  kind: SnapKind | null;
  label: string;
  guides: GuideRay[];
  /** Optional top-level entity ID that produced this OSNAP (used for live constraint inference) */
  entityId?: string;
  /** Optional solver-compatible point/edge index on `entityId` (0=p1/start, 1=p2/end, 2=center, or polyline vertex index) */
  pointIndex?: number;
}

export interface TrackingGuideAnchor {
  origin: Point2D;
  /** Unit direction vector along the active guide ray pointing from origin toward the cursor. */
  dir: Point2D;
  kind: 'otrack' | 'polar';
}

/**
 * Extract the active single tracking ray (OTRACK or POLAR/ORTHO) so Direct Distance Entry can
 * place a point at an exact distance along the displayed guide line — including before a basePoint
 * exists (e.g. CIRCLE center or first point of draw commands).
 */
export function extractTrackingGuideAnchor(
  snap: SnapResult | null | undefined,
  cursorPoint?: Point2D | null,
): TrackingGuideAnchor | null {
  if (!snap || (snap.kind !== 'otrack' && snap.kind !== 'polar') || !snap.guides.length) return null;
  // Two crossing OTrack guides define an intersection point rather than a single distance ray.
  if (snap.kind === 'otrack' && snap.guides.length > 1) return null;
  const guide = snap.guides[0];
  const pt = cursorPoint ?? snap.point;
  const rawUx = Math.cos(guide.angleRad);
  const rawUy = Math.sin(guide.angleRad);
  const ux = Math.abs(rawUx) < 1e-12 ? 0 : rawUx;
  const uy = Math.abs(rawUy) < 1e-12 ? 0 : rawUy;
  const proj = (pt.x - guide.origin.x) * ux + (pt.y - guide.origin.y) * uy;
  if (!Number.isFinite(proj) || Math.abs(proj) <= 1e-6) return null;
  const sign = proj >= 0 ? 1 : -1;
  return {
    origin: guide.origin,
    dir: { x: sign * ux || 0, y: sign * uy || 0 },
    kind: snap.kind,
  };
}

interface SnapCandidate {
  point: Point2D;
  kind: SnapKind;
  priority: number; // lower is higher priority
  dist: number;
  guides?: GuideRay[];
  entityId?: string;
  pointIndex?: number;
}

const SNAP_LABELS: Record<SnapKind, string> = {
  endpoint: 'Endpoint',
  midpoint: 'Midpoint',
  center: 'Center',
  geometricCenter: 'Geo Center',
  quadrant: 'Quadrant',
  intersection: 'Intersection',
  perpendicular: 'Perpendicular',
  tangent: 'Tangent',
  nearest: 'Nearest',
  node: 'Node',
  extension: 'Extension',
  parallel: 'Parallel',
  insertion: 'Insertion',
  grid: 'Grid',
  polar: 'Polar',
  otrack: 'OTrack',
};

const INTERSECTABLE_SNAP_TYPES = new Set<CadEntity['type']>([
  'line',
  'circle',
  'donut',
  'arc',
  'polyline',
  'xline',
  'ray',
  'ellipse',
  'spline',
  'mline',
  'region',
  'insert',
  'xref',
]);

function polylineHasArc(e: Extract<CadEntity, { type: 'polyline' }>): boolean {
  return e.vertices.some((v) => v.bulge !== undefined && Math.abs(v.bulge) > 1e-6) || getCachedPolylineTessellatedCurves(e).length > 0;
}

function regionHasCurvedCenter(e: Extract<CadEntity, { type: 'region' }>): boolean {
  return getCachedRegionSnapData(e).hasCurvedCenter;
}

function blockHasCurvedCenter(
  blockName: string,
  doc: CadDocument,
  visited = new Set<string>(),
): boolean {
  if (visited.has(blockName)) return false;
  visited.add(blockName);
  if (!Object.prototype.hasOwnProperty.call(doc.blocks, blockName)) return false;
  const blk = doc.blocks[blockName];
  if (!blk || !Array.isArray(blk.entities)) return false;
  for (const ch of blk.entities) {
    if (ch.type === 'circle' || ch.type === 'arc' || ch.type === 'ellipse') return true;
    if (ch.type === 'polyline' && polylineHasArc(ch)) return true;
    if (ch.type === 'region' && regionHasCurvedCenter(ch)) return true;
    if (ch.type === 'insert' && blockHasCurvedCenter(ch.blockName, doc, visited)) return true;
    if (ch.type === 'xref' && ch.loaded && xrefHasCurvedCenter(ch, doc, visited)) return true;
  }
  return false;
}

function xrefHasCurvedCenter(
  xref: Extract<CadEntity, { type: 'xref' }>,
  doc: CadDocument,
  visited = new Set<string>(),
  depth = 0,
): boolean {
  if (!xref.loaded || depth > 8) return false;
  for (const ch of xref.entities) {
    if (ch.type === 'circle' || ch.type === 'arc' || ch.type === 'ellipse') return true;
    if (ch.type === 'polyline' && polylineHasArc(ch)) return true;
    if (ch.type === 'region' && regionHasCurvedCenter(ch)) return true;
    if (ch.type === 'insert' && blockHasCurvedCenter(ch.blockName, doc, visited)) return true;
    if (ch.type === 'xref' && xrefHasCurvedCenter(ch, doc, visited, depth + 1)) return true;
  }
  return false;
}

/** Fast zero-clone Center OSNAP for regions whose exact curve center lies outside cursorBox. */
function collectRegionCentersOnly(
  entity: Extract<CadEntity, { type: 'region' }>,
  cursor: Point2D,
  modes: CadDocument['settings']['osnapModes'],
  aperture: number,
  out: SnapCandidate[],
  entityId?: string,
): void {
  const data = getCachedRegionSnapData(entity);
  const curves = data.curves;
  if (curves.length === 0) return;
  const cx = cursor.x;
  const cy = cursor.y;
  const ap2 = aperture * aperture;
  const allowRim = centerOnly(modes);
  for (let i = 0; i < curves.length; i++) {
    const c = curves[i];
    const ccx = c.center.x;
    const ccy = c.center.y;
    const dx = cx - ccx;
    const dy = cy - ccy;
    const d2 = dx * dx + dy * dy;
    if (c.kind === 'ellipse') {
      if (d2 <= ap2) {
        out.push({ point: { x: ccx, y: ccy }, kind: 'center', priority: 3, dist: Math.sqrt(d2), entityId });
      }
      continue;
    }
    if (d2 > ap2 && !allowRim) continue;
    const dCenter = Math.sqrt(d2);
    const dRim = c.kind === 'arc' ? closestPointOnArc(cursor, c).dist : Math.abs(dCenter - c.radius);
    const direct = dCenter <= aperture && (dCenter <= dRim || allowRim);
    const indirect = allowRim && dRim <= aperture * 0.8;
    if (direct || indirect) {
      out.push({
        point: { x: ccx, y: ccy },
        kind: 'center',
        priority: 3,
        dist: indirect ? Math.min(dCenter, dRim) : dCenter,
        entityId,
      });
    }
  }
}

/** Fast zero-clone Center OSNAP for bulged polylines whose tight BBox lies outside cursorBox. */
function collectPolylineCentersOnly(
  entity: Extract<CadEntity, { type: 'polyline' }>,
  cursor: Point2D,
  aperture: number,
  out: SnapCandidate[],
): void {
  const pieces = decomposePolyline(entity.vertices, entity.closed);
  for (const pc of pieces) {
    if (pc.kind !== 'arc') continue;
    const d = dist(cursor, pc.arc.center);
    if (d <= aperture) out.push({ point: pc.arc.center, kind: 'center', priority: 3, dist: d });
  }
  const tess = getCachedPolylineTessellatedCurves(entity);
  for (let i = 0; i < tess.length; i++) {
    const c = tess[i];
    const d = dist(cursor, c.center);
    if (d <= aperture) out.push({ point: c.center, kind: 'center', priority: 3, dist: d });
  }
}

/**
 * Fast zero-clone Center OSNAP for distant unclipped INSERT/XREF entities outside cursorBox.
 * Falls back to full candidate resolution when clipping, dynamic parameters, or non-uniform scaling applies.
 */
function collectCompositeCentersFast(
  entity: Extract<CadEntity, { type: 'insert' | 'xref' }>,
  doc: CadDocument,
  cursor: Point2D,
  basePoint: Point2D | null,
  aperture: number,
  out: SnapCandidate[],
  parentMat?: Matrix2D,
  depth = 0,
): void {
  if (depth > 8) return;
  const hasClip = Boolean(entity.clipPolygon && entity.clipPolygon.length >= 3);
  const nonUniform = Math.abs(Math.abs(entity.scaleX) - Math.abs(entity.scaleY)) > 1e-6;
  const hasDyn =
    entity.type === 'insert' &&
    Boolean(
      entity.dynamicValues &&
        (entity.dynamicValues.visibilityState !== undefined ||
          Math.abs(entity.dynamicValues.stretchX ?? 0) > 1e-6 ||
          Math.abs(entity.dynamicValues.stretchY ?? 0) > 1e-6 ||
          entity.dynamicValues.flipX ||
          entity.dynamicValues.flipY ||
          Math.abs(entity.dynamicValues.extraRotation ?? 0) > 1e-6),
    );
  if (hasClip || nonUniform || hasDyn) {
    const resolved = parentMat ? transformEntityByMatrix(entity, parentMat) : entity;
    collectEntitySnapCandidates(resolved, cursor, basePoint, doc, aperture, out, depth);
    return;
  }

  let localMat: Matrix2D;
  let children: readonly CadEntity[];
  if (entity.type === 'insert') {
    if (!Object.prototype.hasOwnProperty.call(doc.blocks, entity.blockName)) return;
    const blk = doc.blocks[entity.blockName];
    if (!blk || !Array.isArray(blk.entities)) return;
    localMat = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, blk.basePoint);
    children = blk.entities;
  } else {
    if (!entity.loaded) return;
    localMat = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
    children = entity.entities;
  }
  const m = parentMat ? matMultiply(parentMat, localMat) : localMat;
  const childDoc = entity.type === 'xref' ? xrefChildDoc(doc, entity) : doc;

  for (const ch of children) {
    if (ch.visible === false) continue;
    if ((entity.type === 'xref' || ch.layer !== '0') && !isEntityVisible(ch, childDoc)) continue;
    if (ch.type === 'circle' || ch.type === 'arc' || ch.type === 'ellipse' || ch.type === 'donut') {
      const c = matApply(m, ch.center);
      const d = dist(cursor, c);
      if (d <= aperture) out.push({ point: c, kind: 'center', priority: 3, dist: d });
    } else if (ch.type === 'polyline' && polylineHasArc(ch)) {
      const pieces = decomposePolyline(ch.vertices, ch.closed);
      for (const pc of pieces) {
        if (pc.kind !== 'arc') continue;
        const c = matApply(m, pc.arc.center);
        const d = dist(cursor, c);
        if (d <= aperture) out.push({ point: c, kind: 'center', priority: 3, dist: d });
      }
      const tess = getCachedPolylineTessellatedCurves(ch);
      for (let ti = 0; ti < tess.length; ti++) {
        const c = matApply(m, tess[ti].center);
        const d = dist(cursor, c);
        if (d <= aperture) out.push({ point: c, kind: 'center', priority: 3, dist: d });
      }
    } else if (ch.type === 'region') {
      const curves = getCachedRegionSnapData(ch).curves;
      for (let ci = 0; ci < curves.length; ci++) {
        const c = matApply(m, curves[ci].center);
        const d = dist(cursor, c);
        if (d <= aperture) out.push({ point: c, kind: 'center', priority: 3, dist: d });
      }
    } else if (ch.type === 'insert' || ch.type === 'xref') {
      collectCompositeCentersFast(ch, childDoc, cursor, basePoint, aperture, out, m, depth + 1);
    }
  }
}

/** Collect Center OSNAP candidates from pre-compiled, clipped, depth-32 block leaves with zero cloning. */
function collectCompiledInsertCenters(
  compiled: CompiledInsert,
  doc: CadDocument,
  cursor: Point2D,
  aperture: number,
  out: SnapCandidate[],
): void {
  const modes = doc.settings.osnapModes;
  for (let i = 0; i < compiled.leaves.length; i++) {
    const lf = compiled.leaves[i];
    if (!isEntityVisible(lf, doc)) continue;
    if (lf.type === 'circle' || lf.type === 'arc' || lf.type === 'donut') {
      collectCurveCenter(lf, cursor, modes, aperture, out);
    } else if (lf.type === 'ellipse') {
      const d = dist(cursor, lf.center);
      if (d <= aperture) out.push({ point: lf.center, kind: 'center', priority: 3, dist: d });
    } else if (lf.type === 'polyline') {
      const pcs = getCachedPolylinePieces(lf);
      for (let pi = 0; pi < pcs.length; pi++) {
        const pc = pcs[pi];
        if (pc.kind !== 'arc') continue;
        const d = dist(cursor, pc.arc.center);
        if (d <= aperture) out.push({ point: pc.arc.center, kind: 'center', priority: 3, dist: d });
      }
      const tess = getCachedPolylineTessellatedCurves(lf);
      for (let ti = 0; ti < tess.length; ti++) {
        const d = dist(cursor, tess[ti].center);
        if (d <= aperture) out.push({ point: tess[ti].center, kind: 'center', priority: 3, dist: d });
      }
    } else if (lf.type === 'region') {
      collectRegionCentersOnly(lf, cursor, modes, aperture, out);
    }
  }
}

/** Exact analytical intersection of a linear primitive with a full or partial ellipse (zero chord error at any zoom!). */
function intersectLinearWithEllipse(
  prim: Extract<CurvePrimitive, { kind: 'segment' | 'ray' | 'xline' }>,
  el: EllipseEntity,
): Point2D[] {
  const rx = Math.abs(el.rx);
  const ry = Math.abs(el.ry);
  if (rx < EPS || ry < EPS) return [];
  const a1 = prim.kind === 'segment' ? prim.p1 : prim.origin;
  const a2 =
    prim.kind === 'segment' ? prim.p2 : { x: prim.origin.x + prim.dir.x, y: prim.origin.y + prim.dir.y };
  const segLen = dist(a1, a2);
  if (segLen < EPS) return [];

  const cosR = Math.cos(el.rotation);
  const sinR = Math.sin(el.rotation);
  const toUnit = (p: Point2D): Point2D => {
    const dx = p.x - el.center.x;
    const dy = p.y - el.center.y;
    return {
      x: (dx * cosR + dy * sinR) / rx,
      y: (-dx * sinR + dy * cosR) / ry,
    };
  };
  const la1 = toUnit(a1);
  const la2 = toUnit(a2);
  const hits = intersectInfiniteLineCircle(la1, la2, { center: { x: 0, y: 0 }, radius: 1 }, 1e-6);
  if (hits.length === 0) return [];

  const coordMag = Math.max(1, Math.abs(a1.x), Math.abs(a1.y), Math.abs(a2.x), Math.abs(a2.y));
  const effWorldTol = Math.max(1e-6, 32 * Number.EPSILON * coordMag);
  const tTol = Math.min(1e-2, effWorldTol / segLen);
  const isPartial = el.startAngle !== undefined && el.endAngle !== undefined;
  const angTol = Math.min(1e-5, Math.max(1e-11, 1e-5 / Math.max(1, rx, ry)));

  const out: Point2D[] = [];
  for (const h of hits) {
    if (prim.kind === 'segment' && (h.t < -tTol || h.t > 1 + tTol)) continue;
    if (prim.kind === 'ray' && h.t < -tTol) continue;
    if (isPartial) {
      const ang = Math.atan2(h.point.y, h.point.x);
      if (!isAngleOnArc(ang, el.startAngle!, el.endAngle!, false, angTol)) continue;
    }
    out.push({
      x: a1.x + h.t * (a2.x - a1.x),
      y: a1.y + h.t * (a2.y - a1.y),
    });
  }
  return out;
}

function primBBox(p: CurvePrimitive): BBox | null {
  switch (p.kind) {
    case 'xline':
    case 'ray':
      return null; // unbounded
    case 'segment':
      return {
        minX: Math.min(p.p1.x, p.p2.x),
        maxX: Math.max(p.p1.x, p.p2.x),
        minY: Math.min(p.p1.y, p.p2.y),
        maxY: Math.max(p.p1.y, p.p2.y),
      };
    case 'circle':
      return bboxFromCircle(p);
    case 'arc':
      return bboxFromArc(p);
  }
}

function primIntersectsBox(p: CurvePrimitive, box: BBox): boolean {
  const bb = primBBox(p);
  return bb === null || bboxIntersects(bb, box);
}

/** Quantized orientation bucket (0..179 deg) for linear entities so dense parallel bands never starve crossings. */
function linearOrientationBucket(e: CadEntity): number | null {
  let dx = 0;
  let dy = 0;
  if (e.type === 'line') {
    dx = e.p2.x - e.p1.x;
    dy = e.p2.y - e.p1.y;
  } else if (e.type === 'xline' || e.type === 'ray') {
    dx = e.dir.x;
    dy = e.dir.y;
  } else {
    return null;
  }
  if (Math.hypot(dx, dy) < EPS) return null;
  let deg = ((Math.atan2(dy, dx) * RAD2DEG) % 180 + 180) % 180;
  if (deg >= 179.5) deg = 0;
  return Math.round(deg);
}

/** Geometric deduplication key so stacked duplicate entities only occupy 1 slot while transformed block copies stay distinct. */
function flatEntityGeomKey(e: CadEntity): string {
  const q = (n: number) => Math.round(n * 1e6);
  switch (e.type) {
    case 'line': {
      const swap = e.p1.x > e.p2.x || (e.p1.x === e.p2.x && e.p1.y > e.p2.y);
      const a = swap ? e.p2 : e.p1;
      const b = swap ? e.p1 : e.p2;
      return `L:${q(a.x)},${q(a.y)}:${q(b.x)},${q(b.y)}`;
    }
    case 'circle':
      return `C:${q(e.center.x)},${q(e.center.y)}:${q(e.radius)}`;
    case 'arc':
      return `A:${q(e.center.x)},${q(e.center.y)}:${q(e.radius)}:${q(e.startAngle)}:${q(e.endAngle)}:${e.clockwise ? 1 : 0}`;
    case 'ellipse':
      return `E:${q(e.center.x)},${q(e.center.y)}:${q(e.rx)},${q(e.ry)}:${q(e.rotation)}:${e.startAngle !== undefined ? q(e.startAngle) : 'F'}:${e.endAngle !== undefined ? q(e.endAngle) : 'F'}`;
    case 'polyline': {
      if (e.vertices.length <= 8) {
        return `P:${e.closed ? 1 : 0}:${e.vertices.map((v) => `${q(v.x)},${q(v.y)},${q(v.bulge ?? 0)}`).join(';')}`;
      }
      const first = e.vertices[0];
      const mid = e.vertices[e.vertices.length >> 1];
      const last = e.vertices[e.vertices.length - 1];
      return `P:${e.closed ? 1 : 0}:${e.vertices.length}:${q(first.x)},${q(first.y)}:${q(mid.x)},${q(mid.y)}:${q(last.x)},${q(last.y)}`;
    }
    case 'xline':
    case 'ray': {
      const l = Math.hypot(e.dir.x, e.dir.y) || 1;
      let ux = e.dir.x / l;
      let uy = e.dir.y / l;
      if (e.type === 'xline' && (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0))) {
        ux = -ux;
        uy = -uy;
      }
      return `${e.type === 'xline' ? 'X' : 'R'}:${q(e.origin.x)},${q(e.origin.y)}:${q(ux)},${q(uy)}`;
    }
    default:
      return `ID:${e.id}:${e.type}`;
  }
}

function collectCompositeChildEntities(
  comp: Extract<CadEntity, { type: 'insert' | 'xref' }>,
  doc: CadDocument,
  depth = 0,
): CadEntity[] {
  if (depth > 8) return [];
  let children: CadEntity[];
  if (comp.type === 'insert') {
    children = resolveDynamicInsertEntities(comp, doc);
  } else {
    if (!comp.loaded) return [];
    const xm = matBlockTransform(comp.position, comp.rotation, comp.scaleX, comp.scaleY, { x: 0, y: 0 });
    children = comp.entities.map((ch) => transformEntityByMatrix(ch, xm));
  }
  if (comp.clipPolygon && comp.clipPolygon.length >= 3) {
    children = clipEntitiesToPolygon(children, comp.clipPolygon, doc);
  }
  const out: CadEntity[] = [];
  for (const ch of children) {
    if (!isEntityVisible(ch, doc)) continue;
    if (ch.type === 'insert' || ch.type === 'xref') {
      out.push(...collectCompositeChildEntities(ch, doc, depth + 1));
    } else if (INTERSECTABLE_SNAP_TYPES.has(ch.type)) {
      out.push(ch);
    }
  }
  return out;
}

// Shift + right-click > Center isolates this mode for one pick. With running
// snaps, moving over a curve should never acquire a distant point instead.
function centerOnly(modes: CadDocument['settings']['osnapModes']): boolean {
  for (const key in modes) {
    if (key !== 'center' && modes[key as keyof typeof modes]) return false;
  }
  return modes.center;
}

function collectCurveCenter(
  entity: Extract<CadEntity, { type: 'circle' | 'donut' | 'arc' }>,
  cursor: Point2D,
  modes: CadDocument['settings']['osnapModes'],
  aperture: number,
  out: SnapCandidate[],
  entityId?: string,
): void {
  const dCenter = dist(cursor, entity.center);
  const allowRim = centerOnly(modes);
  if (dCenter > aperture && !allowRim) return;
  const dRim = entity.type === 'arc'
    ? closestPointOnArc(cursor, entity).dist
    : Math.abs(dCenter - (entity.type === 'circle' ? entity.radius : entity.outerRadius));
  // On small holes both targets can fit in the aperture. Respect the closer one.
  const direct = dCenter <= aperture && (dCenter <= dRim || allowRim);
  const indirect = allowRim && dRim <= aperture * 0.8;
  if (!direct && !indirect) return;
  out.push({
    point: entity.center, kind: 'center', priority: 3, entityId, pointIndex: 2,
    dist: indirect ? Math.min(dCenter, dRim) : dCenter,
  });
}

function collectRegionSnapCandidates(
  entity: Extract<CadEntity, { type: 'region' }>,
  cursor: Point2D,
  basePoint: Point2D | null,
  m: CadDocument['settings']['osnapModes'],
  aperture: number,
  out: SnapCandidate[],
  topId?: string,
): void {
  const data = getCachedRegionSnapData(entity);
  const cx = cursor.x;
  const cy = cursor.y;
  const ap2 = aperture * aperture;

  // 1. True corners (Endpoint) — zero allocation for non-matching corners
  if (m.endpoint) {
    const corners = data.corners;
    for (let i = 0; i < corners.length; i++) {
      const c = corners[i];
      const dx = cx - c.x;
      const dy = cy - c.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= ap2) {
        out.push({ point: { x: c.x, y: c.y }, kind: 'endpoint', priority: 1, dist: Math.sqrt(d2), entityId: topId });
      }
    }
  }

  // 2. Straight edges (Midpoint, Perpendicular, Nearest) and smooth edges (Perpendicular, Nearest)
  const needMid = m.midpoint;
  const needPerp = m.perpendicular && basePoint !== null;
  const needNear = m.nearest;
  if (needMid || needPerp || needNear) {
    const se = data.straightEdges;
    const bx0 = basePoint ? basePoint.x : 0;
    const by0 = basePoint ? basePoint.y : 0;
    for (let i = 0; i < se.length; i += 8) {
      if (cx < se[i + 4] - aperture || cx > se[i + 6] + aperture || cy < se[i + 5] - aperture || cy > se[i + 7] + aperture) {
        continue;
      }
      const ax = se[i];
      const ay = se[i + 1];
      const bx = se[i + 2];
      const by = se[i + 3];
      if (needMid) {
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        const dx = cx - mx;
        const dy = cy - my;
        const d2 = dx * dx + dy * dy;
        if (d2 <= ap2) {
          out.push({ point: { x: mx, y: my }, kind: 'midpoint', priority: 2, dist: Math.sqrt(d2), entityId: topId });
        }
      }
      const ex = bx - ax;
      const ey = by - ay;
      const l2 = ex * ex + ey * ey;
      if (l2 > 1e-18) {
        if (needPerp) {
          const t = ((bx0 - ax) * ex + (by0 - ay) * ey) / l2;
          if (t >= 0 && t <= 1) {
            const px = ax + t * ex;
            const py = ay + t * ey;
            const dx = cx - px;
            const dy = cy - py;
            const d2 = dx * dx + dy * dy;
            if (d2 <= ap2) {
              out.push({ point: { x: px, y: py }, kind: 'perpendicular', priority: 4, dist: Math.sqrt(d2), entityId: topId });
            }
          }
        }
        if (needNear) {
          let t = ((cx - ax) * ex + (cy - ay) * ey) / l2;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = ax + t * ex;
          const py = ay + t * ey;
          const dx = cx - px;
          const dy = cy - py;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: { x: px, y: py }, kind: 'nearest', priority: 9, dist: Math.sqrt(d2), entityId: topId });
          }
        }
      }
    }

    if (needPerp || needNear) {
      const sm = data.smoothEdges;
      for (let i = 0; i < sm.length; i += 8) {
        if (cx < sm[i + 4] - aperture || cx > sm[i + 6] + aperture || cy < sm[i + 5] - aperture || cy > sm[i + 7] + aperture) {
          continue;
        }
        const ax = sm[i];
        const ay = sm[i + 1];
        const bx = sm[i + 2];
        const by = sm[i + 3];
        const ex = bx - ax;
        const ey = by - ay;
        const l2 = ex * ex + ey * ey;
        if (l2 <= 1e-18) continue;
        if (needPerp) {
          const t = ((bx0 - ax) * ex + (by0 - ay) * ey) / l2;
          if (t >= 0 && t <= 1) {
            const px = ax + t * ex;
            const py = ay + t * ey;
            const dx = cx - px;
            const dy = cy - py;
            const d2 = dx * dx + dy * dy;
            if (d2 <= ap2) {
              out.push({ point: { x: px, y: py }, kind: 'perpendicular', priority: 4, dist: Math.sqrt(d2), entityId: topId });
            }
          }
        }
        if (needNear) {
          let t = ((cx - ax) * ex + (cy - ay) * ey) / l2;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = ax + t * ex;
          const py = ay + t * ey;
          const dx = cx - px;
          const dy = cy - py;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: { x: px, y: py }, kind: 'nearest', priority: 9, dist: Math.sqrt(d2), entityId: topId });
          }
        }
      }
    }
  }

  // 3. Exact source curves (circle, arc, ellipse) — never guessed
  const curves = data.curves;
  if (curves.length === 0) return;
  const allowRim = m.center && centerOnly(m);
  for (let i = 0; i < curves.length; i++) {
    const c = curves[i];
    const ccx = c.center.x;
    const ccy = c.center.y;
    if (c.kind === 'circle') {
      const r = c.radius;
      if (m.center) {
        const dx = cx - ccx;
        const dy = cy - ccy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= ap2 || allowRim) {
          const dCenter = Math.sqrt(d2);
          const dRim = Math.abs(dCenter - r);
          const direct = dCenter <= aperture && (dCenter <= dRim || allowRim);
          const indirect = allowRim && dRim <= aperture * 0.8;
          if (direct || indirect) {
            out.push({
              point: { x: ccx, y: ccy },
              kind: 'center',
              priority: 3,
              dist: indirect ? Math.min(dCenter, dRim) : dCenter,
              entityId: topId,
            });
          }
        }
      }
      if (cx < c.minX - aperture || cx > c.maxX + aperture || cy < c.minY - aperture || cy > c.maxY + aperture) {
        continue;
      }
      if (m.quadrant) {
        let dx = cx - (ccx + r), dy = cy - ccy, d2 = dx * dx + dy * dy;
        if (d2 <= ap2) out.push({ point: { x: ccx + r, y: ccy }, kind: 'quadrant', priority: 3, dist: Math.sqrt(d2), entityId: topId });
        dx = cx - (ccx - r); d2 = dx * dx + dy * dy;
        if (d2 <= ap2) out.push({ point: { x: ccx - r, y: ccy }, kind: 'quadrant', priority: 3, dist: Math.sqrt(d2), entityId: topId });
        dx = cx - ccx; dy = cy - (ccy + r); d2 = dx * dx + dy * dy;
        if (d2 <= ap2) out.push({ point: { x: ccx, y: ccy + r }, kind: 'quadrant', priority: 3, dist: Math.sqrt(d2), entityId: topId });
        dy = cy - (ccy - r); d2 = dx * dx + dy * dy;
        if (d2 <= ap2) out.push({ point: { x: ccx, y: ccy - r }, kind: 'quadrant', priority: 3, dist: Math.sqrt(d2), entityId: topId });
      }
      if (m.tangent && basePoint) {
        const tPts = tangentPointsFromPointToCircle(basePoint, c);
        for (let t = 0; t < tPts.length; t++) {
          const tp = tPts[t];
          const dx = cx - tp.x;
          const dy = cy - tp.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: tp, kind: 'tangent', priority: 4, dist: Math.sqrt(d2), entityId: topId });
          }
        }
      }
      if (m.perpendicular && basePoint) {
        const ang = angleBetweenPoints(c.center, basePoint);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        let px = ccx + r * ca, py = ccy + r * sa, dx = cx - px, dy = cy - py, d2 = dx * dx + dy * dy;
        if (d2 <= ap2) out.push({ point: { x: px, y: py }, kind: 'perpendicular', priority: 4, dist: Math.sqrt(d2), entityId: topId });
        px = ccx - r * ca; py = ccy - r * sa; dx = cx - px; dy = cy - py; d2 = dx * dx + dy * dy;
        if (d2 <= ap2) out.push({ point: { x: px, y: py }, kind: 'perpendicular', priority: 4, dist: Math.sqrt(d2), entityId: topId });
      }
      if (m.nearest) {
        const dCenter = Math.hypot(cx - ccx, cy - ccy);
        if (Math.abs(dCenter - r) <= aperture) {
          const cp = closestPointOnCircle(cursor, c);
          if (cp.dist <= aperture) {
            out.push({ point: cp.point, kind: 'nearest', priority: 9, dist: cp.dist, entityId: topId });
          }
        }
      }
    } else if (c.kind === 'arc') {
      const r = c.radius;
      if (m.center) {
        const dx = cx - ccx;
        const dy = cy - ccy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= ap2 || allowRim) {
          const dCenter = Math.sqrt(d2);
          const dRim = closestPointOnArc(cursor, c).dist;
          const direct = dCenter <= aperture && (dCenter <= dRim || allowRim);
          const indirect = allowRim && dRim <= aperture * 0.8;
          if (direct || indirect) {
            out.push({
              point: { x: ccx, y: ccy },
              kind: 'center',
              priority: 3,
              dist: indirect ? Math.min(dCenter, dRim) : dCenter,
              entityId: topId,
            });
          }
        }
      }
      if (cx < c.minX - aperture || cx > c.maxX + aperture || cy < c.minY - aperture || cy > c.maxY + aperture) {
        continue;
      }
      if (m.midpoint) {
        const dx = cx - c.mid.x;
        const dy = cy - c.mid.y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= ap2) {
          out.push({ point: { x: c.mid.x, y: c.mid.y }, kind: 'midpoint', priority: 2, dist: Math.sqrt(d2), entityId: topId });
        }
      }
      if (m.quadrant) {
        for (let q = 0; q < 4; q++) {
          const ang = q * (Math.PI * 0.5);
          if (!isAngleOnArc(ang, c.startAngle, c.endAngle, c.clockwise)) continue;
          const qx = ccx + r * Math.cos(ang);
          const qy = ccy + r * Math.sin(ang);
          const dx = cx - qx;
          const dy = cy - qy;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: { x: qx, y: qy }, kind: 'quadrant', priority: 3, dist: Math.sqrt(d2), entityId: topId });
          }
        }
      }
      if (m.tangent && basePoint) {
        const tPts = tangentPointsFromPointToCircle(basePoint, c);
        for (let t = 0; t < tPts.length; t++) {
          const tp = tPts[t];
          const ang = angleBetweenPoints(c.center, tp);
          if (!isAngleOnArc(ang, c.startAngle, c.endAngle, c.clockwise)) continue;
          const dx = cx - tp.x;
          const dy = cy - tp.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: tp, kind: 'tangent', priority: 4, dist: Math.sqrt(d2), entityId: topId });
          }
        }
      }
      if (m.perpendicular && basePoint && Math.hypot(basePoint.x - ccx, basePoint.y - ccy) > 0) {
        const ang = angleBetweenPoints(c.center, basePoint);
        for (let s = 0; s < 2; s++) {
          const a = s === 0 ? ang : ang + Math.PI;
          if (!isAngleOnArc(a, c.startAngle, c.endAngle, c.clockwise)) continue;
          const px = ccx + r * Math.cos(a);
          const py = ccy + r * Math.sin(a);
          const dx = cx - px;
          const dy = cy - py;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: { x: px, y: py }, kind: 'perpendicular', priority: 4, dist: Math.sqrt(d2), entityId: topId });
          }
        }
      }
      if (m.nearest) {
        const cp = closestPointOnArc(cursor, c);
        if (cp.dist <= aperture) {
          out.push({ point: cp.point, kind: 'nearest', priority: 9, dist: cp.dist, entityId: topId });
        }
      }
    } else if (c.kind === 'ellipse') {
      if (m.center) {
        const dx = cx - ccx;
        const dy = cy - ccy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= ap2) {
          out.push({ point: { x: ccx, y: ccy }, kind: 'center', priority: 3, dist: Math.sqrt(d2), entityId: topId });
        }
      }
      if (m.quadrant && !(cx < c.minX - aperture || cx > c.maxX + aperture || cy < c.minY - aperture || cy > c.maxY + aperture)) {
        const cosR = Math.cos(c.rotation);
        const sinR = Math.sin(c.rotation);
        const rx = c.rx;
        const ry = c.ry;
        const checkElQ = (t: number, qx: number, qy: number) => {
          if (!isAngleOnRegionEllipse(c, t)) return;
          const dx = cx - qx;
          const dy = cy - qy;
          const d2 = dx * dx + dy * dy;
          if (d2 <= ap2) {
            out.push({ point: { x: qx, y: qy }, kind: 'quadrant', priority: 3, dist: Math.sqrt(d2), entityId: topId });
          }
        };
        checkElQ(0, ccx + rx * cosR, ccy + rx * sinR);
        checkElQ(Math.PI, ccx - rx * cosR, ccy - rx * sinR);
        checkElQ(Math.PI * 0.5, ccx - ry * sinR, ccy + ry * cosR);
        checkElQ(Math.PI * 1.5, ccx + ry * sinR, ccy - ry * cosR);
      }
    }
  }
}

function collectEntitySnapCandidates(
  entity: CadEntity,
  cursor: Point2D,
  basePoint: Point2D | null,
  doc: CadDocument,
  aperture: number,
  out: SnapCandidate[],
  depth = 0,
): void {
  if (depth > 8) return;
  const m = doc.settings.osnapModes;
  const topId = depth === 0 ? entity.id : undefined;
  const push = (point: Point2D, kind: SnapKind, priority: number, pointIndex?: number) => {
    const d = dist(cursor, point);
    if (d <= aperture) out.push({ point, kind, priority, dist: d, entityId: topId, pointIndex });
  };

  switch (entity.type) {
    case 'line': {
      if (m.endpoint) {
        push(entity.p1, 'endpoint', 1, 0);
        push(entity.p2, 'endpoint', 1, 1);
      }
      if (m.midpoint) {
        push(midpoint(entity.p1, entity.p2), 'midpoint', 2);
      }
      if (m.perpendicular && basePoint) {
        const proj = projectPointOnLine(basePoint, entity.p1, entity.p2);
        if (proj.t >= -0.05 && proj.t <= 1.05) {
          push(proj.point, 'perpendicular', 4, 0);
        }
      }
      if (m.nearest) {
        const cp = closestPointOnSegment(cursor, entity.p1, entity.p2);
        push(cp.point, 'nearest', 9);
      }
      break;
    }
    case 'polyline': {
      const pieces = decomposePolyline(entity.vertices, entity.closed);
      const vLen = entity.vertices.length;
      for (const pc of pieces) {
        const vIdx = pc.index;
        const nextIdx = (vIdx + 1) % Math.max(1, vLen);
        if (m.endpoint) {
          push(pc.p1, 'endpoint', 1, vIdx);
          push(pc.p2, 'endpoint', 1, nextIdx);
        }
        if (m.midpoint) {
          if (pc.kind === 'line') push(midpoint(pc.p1, pc.p2), 'midpoint', 2, vIdx);
          else push(arcMidpoint(pc.arc), 'midpoint', 2, vIdx);
        }
        if (pc.kind === 'arc' && m.center) {
          push(pc.arc.center, 'center', 3, vIdx);
        }
        if (pc.kind === 'line' && m.perpendicular && basePoint) {
          const proj = projectPointOnLine(basePoint, pc.p1, pc.p2);
          if (proj.t >= 0 && proj.t <= 1) push(proj.point, 'perpendicular', 4, vIdx);
        }
        if (m.nearest) {
          const cp =
            pc.kind === 'line'
              ? closestPointOnSegment(cursor, pc.p1, pc.p2).point
              : closestPointOnArc(cursor, pc.arc).point;
          push(cp, 'nearest', 9, vIdx);
        }
      }
      if (m.center || m.quadrant) {
        const tess = getCachedPolylineTessellatedCurves(entity);
        const allowRim = m.center && centerOnly(m);
        for (let i = 0; i < tess.length; i++) {
          const c = tess[i];
          if (m.center) {
            const dCenter = dist(cursor, c.center);
            const dRim = c.kind === 'arc' ? closestPointOnArc(cursor, c).dist : Math.abs(dCenter - c.radius);
            const direct = dCenter <= aperture && (dCenter <= dRim || allowRim);
            const indirect = allowRim && dRim <= aperture * 0.8;
            if (direct || indirect) {
              out.push({
                point: { x: c.center.x, y: c.center.y },
                kind: 'center',
                priority: 3,
                dist: indirect ? Math.min(dCenter, dRim) : dCenter,
                entityId: topId,
              });
            }
          }
          if (m.quadrant) {
            for (let q = 0; q < 4; q++) {
              const ang = q * (Math.PI * 0.5);
              if (c.kind === 'arc' && !isAngleOnArc(ang, c.startAngle, c.endAngle, c.clockwise)) continue;
              const qp = { x: c.center.x + c.radius * Math.cos(ang), y: c.center.y + c.radius * Math.sin(ang) };
              const dq = dist(cursor, qp);
              if (dq <= aperture) out.push({ point: qp, kind: 'quadrant', priority: 3, dist: dq, entityId: topId });
            }
          }
        }
      }
      if (m.geometricCenter && entity.closed && entity.vertices.length >= 3) {
        push(polygonCentroid(samplePolyline(entity.vertices, true)), 'geometricCenter', 5);
      }
      break;
    }
    case 'circle':
    case 'donut': {
      const r = entity.type === 'circle' ? entity.radius : entity.outerRadius;
      if (m.center) collectCurveCenter(entity, cursor, m, aperture, out, topId);
      if (m.quadrant) {
        push({ x: entity.center.x + r, y: entity.center.y }, 'quadrant', 3);
        push({ x: entity.center.x - r, y: entity.center.y }, 'quadrant', 3);
        push({ x: entity.center.x, y: entity.center.y + r }, 'quadrant', 3);
        push({ x: entity.center.x, y: entity.center.y - r }, 'quadrant', 3);
      }
      if (m.tangent && basePoint) {
        const tPts = tangentPointsFromPointToCircle(basePoint, { center: entity.center, radius: r });
        for (const tp of tPts) push(tp, 'tangent', 4);
      }
      if (m.perpendicular && basePoint) {
        const ang = angleBetweenPoints(entity.center, basePoint);
        push(polarPoint(entity.center, r, ang), 'perpendicular', 4);
        push(polarPoint(entity.center, r, ang + Math.PI), 'perpendicular', 4);
      }
      if (m.nearest) {
        push(closestPointOnCircle(cursor, { center: entity.center, radius: r }).point, 'nearest', 9);
      }
      break;
    }
    case 'arc': {
      const { start, end } = arcEndpoints(entity);
      if (m.endpoint) {
        push(start, 'endpoint', 1, 0);
        push(end, 'endpoint', 1, 1);
      }
      if (m.midpoint) {
        push(arcMidpoint(entity), 'midpoint', 2);
      }
      if (m.center) collectCurveCenter(entity, cursor, m, aperture, out, topId);
      if (m.quadrant) {
        for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
          if (isAngleOnArc(ang, entity.startAngle, entity.endAngle, !!entity.clockwise)) {
            push(polarPoint(entity.center, entity.radius, ang), 'quadrant', 3);
          }
        }
      }
      if (m.tangent && basePoint) {
        const tPts = tangentPointsFromPointToCircle(basePoint, entity);
        for (const tp of tPts) {
          const ang = angleBetweenPoints(entity.center, tp);
          if (isAngleOnArc(ang, entity.startAngle, entity.endAngle, !!entity.clockwise)) {
            push(tp, 'tangent', 4);
          }
        }
      }
      if (m.perpendicular && basePoint && dist(basePoint, entity.center) > 0) {
        const angle = angleBetweenPoints(entity.center, basePoint);
        for (const a of [angle, angle + Math.PI]) {
          if (isAngleOnArc(a, entity.startAngle, entity.endAngle, !!entity.clockwise)) {
            push(polarPoint(entity.center, entity.radius, a), 'perpendicular', 4);
          }
        }
      }
      if (m.nearest) {
        push(closestPointOnArc(cursor, entity).point, 'nearest', 9);
      }
      break;
    }
    case 'ellipse': {
      if (m.center) push(entity.center, 'center', 3);
      if (m.quadrant) {
        push(polarPoint(entity.center, entity.rx, entity.rotation), 'quadrant', 3);
        push(polarPoint(entity.center, entity.rx, entity.rotation + Math.PI), 'quadrant', 3);
        push(polarPoint(entity.center, entity.ry, entity.rotation + Math.PI * 0.5), 'quadrant', 3);
        push(polarPoint(entity.center, entity.ry, entity.rotation - Math.PI * 0.5), 'quadrant', 3);
      }
      break;
    }
    case 'spline': {
      const sampled = getCachedSplinePoints(entity, 12);
      if (m.endpoint && !entity.closed && sampled.length >= 2) {
        push(sampled[0], 'endpoint', 1);
        push(sampled[sampled.length - 1], 'endpoint', 1);
      }
      if (m.midpoint && sampled.length >= 2) {
        let totalLen = 0;
        for (let i = 0; i < sampled.length - 1; i++) totalLen += dist(sampled[i], sampled[i + 1]);
        if (totalLen > 1e-6) {
          let acc = 0;
          const half = totalLen * 0.5;
          for (let i = 0; i < sampled.length - 1; i++) {
            const segLen = dist(sampled[i], sampled[i + 1]);
            if (acc + segLen >= half && segLen > 1e-9) {
              const t = (half - acc) / segLen;
              push(
                {
                  x: sampled[i].x + (sampled[i + 1].x - sampled[i].x) * t,
                  y: sampled[i].y + (sampled[i + 1].y - sampled[i].y) * t,
                },
                'midpoint',
                2,
              );
              break;
            }
            acc += segLen;
          }
        }
      }
      if (m.nearest && sampled.length >= 2) {
        let bestPt = sampled[0];
        let bestD = Infinity;
        for (let i = 0; i < sampled.length - 1; i++) {
          const cp = closestPointOnSegment(cursor, sampled[i], sampled[i + 1]);
          if (cp.dist < bestD) {
            bestD = cp.dist;
            bestPt = cp.point;
          }
        }
        push(bestPt, 'nearest', 9);
      }
      if (m.node) {
        for (const pt of entity.points) push(pt, 'node', 5);
      }
      break;
    }
    case 'point': {
      if (m.node || m.endpoint) push(entity.position, 'node', 1, 0);
      break;
    }
    case 'text':
    case 'mtext': {
      if (m.endpoint || m.node) push(entity.position, 'node', 5);
      break;
    }
    case 'leader': {
      if (m.endpoint && entity.points.length > 0) {
        push(entity.points[0], 'endpoint', 2);
        push(entity.points[entity.points.length - 1], 'endpoint', 2);
      }
      break;
    }
    case 'xline':
    case 'ray': {
      if (m.endpoint) push(entity.origin, 'endpoint', 2);
      if (m.perpendicular && basePoint) {
        const p2 = { x: entity.origin.x + entity.dir.x, y: entity.origin.y + entity.dir.y };
        const proj = projectPointOnLine(basePoint, entity.origin, p2);
        if (entity.type === 'xline' || proj.t >= 0) {
          push(proj.point, 'perpendicular', 4);
        }
      }
      break;
    }
    case 'insert': {
      if (m.node) push(entity.position, 'node', 2);
      if (depth === 0 && isLargeDocumentForIndex(doc)) {
        const compiled = getDocumentSceneIndex(doc).compiledInserts.get(entity.id);
        if (compiled) {
          if (compiled.bvh) {
            const pad = aperture * 1.5;
            compiled.bvh.forEachIntersecting(
              cursor.x - pad,
              cursor.y - pad,
              cursor.x + pad,
              cursor.y + pad,
              (leafIdx) => {
                const lf = compiled.leaves[leafIdx];
                if (!isEntityVisible(lf, doc)) return;
                collectEntitySnapCandidates(lf, cursor, basePoint, doc, aperture, out, depth + 1);
              },
            );
            for (let k = 0; k < compiled.infiniteLeafIndices.length; k++) {
              const lf = compiled.leaves[compiled.infiniteLeafIndices[k]];
              if (!isEntityVisible(lf, doc)) continue;
              collectEntitySnapCandidates(
                lf,
                cursor,
                basePoint,
                doc,
                aperture,
                out,
                depth + 1,
              );
            }
          } else {
            for (let k = 0; k < compiled.leaves.length; k++) {
              const lf = compiled.leaves[k];
              if (!isEntityVisible(lf, doc)) continue;
              collectEntitySnapCandidates(lf, cursor, basePoint, doc, aperture, out, depth + 1);
            }
          }
          break;
        }
      }
      let children = resolveDynamicInsertEntities(entity, doc);
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      for (const ch of children) {
        if (!isEntityVisible(ch, doc)) continue;
        collectEntitySnapCandidates(ch, cursor, basePoint, doc, aperture, out, depth + 1);
      }
      break;
    }
    case 'xref': {
      if (!entity.loaded) break;
      if (m.node) push(entity.position, 'node', 2);
      const xm = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
      let children = entity.entities.map((ch) => transformEntityByMatrix(ch, xm));
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon, doc);
      }
      const xdoc = xrefChildDoc(doc, entity);
      for (const ch of children) {
        if (!isEntityVisible(ch, xdoc)) continue;
        collectEntitySnapCandidates(ch, cursor, basePoint, xdoc, aperture, out, depth + 1);
      }
      break;
    }
    case 'mline': {
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      const split = entity.joints?.length || entity.openings?.length;
      if (split) {
        for (const [a,b] of wallSegments(entity,doc)) {
          if (m.endpoint) { push(a, 'endpoint', 1); push(b, 'endpoint', 1); }
          if (m.midpoint) push(midpoint(a,b), 'midpoint', 2);
        }
      }
      for (const arr of split ? [entity.points] : [entity.points, left, right]) {
        const count = entity.closed ? arr.length : arr.length - 1;
        for (let i = 0; i < count; i++) {
          const a = arr[i];
          const b = arr[(i + 1) % arr.length];
          if (m.endpoint) { push(a, 'endpoint', 1); push(b, 'endpoint', 1); }
          if (m.midpoint) push(midpoint(a, b), 'midpoint', 2);
        }
      }
      break;
    }
    case 'wipeout': {
      for (let i = 0; i < entity.points.length; i++) {
        const a = entity.points[i];
        const b = entity.points[(i + 1) % entity.points.length];
        if (m.endpoint) push(a, 'endpoint', 1);
        if (m.midpoint) push(midpoint(a, b), 'midpoint', 2);
      }
      break;
    }
    case 'region': {
      collectRegionSnapCandidates(entity, cursor, basePoint, m, aperture, out, topId);
      break;
    }
    case 'table': {
      const totalW = entity.colWidths.reduce((a, b) => a + b, 0);
      const totalH = entity.rowHeights.reduce((a, b) => a + b, 0) + (entity.title ? entity.textHeight * 2.2 : 0);
      if (m.endpoint) {
        push(entity.position, 'endpoint', 2);
        push({ x: entity.position.x + totalW, y: entity.position.y }, 'endpoint', 2);
        push({ x: entity.position.x + totalW, y: entity.position.y - totalH }, 'endpoint', 2);
        push({ x: entity.position.x, y: entity.position.y - totalH }, 'endpoint', 2);
      }
      break;
    }
    case 'image': {
      if (m.endpoint) {
        const corners = [
          entity.position,
          { x: entity.position.x + entity.width, y: entity.position.y },
          { x: entity.position.x + entity.width, y: entity.position.y + entity.height },
          { x: entity.position.x, y: entity.position.y + entity.height },
        ].map((p) => rotatePoint(p, entity.position, entity.rotation));
        for (const c of corners) push(c, 'endpoint', 2);
      }
      break;
    }
    case 'pdfunderlay': {
      if (!entity.snapEnabled) break;
      if (m.endpoint) {
        const corners = getPdfUnderlayFrameCorners(entity);
        for (const c of corners) push(c, 'endpoint', 1);
      }
      if (m.node) push(entity.position, 'node', 2);
      if (depth < 3) {
        const cachedChildren = getPdfUnderlayWorldEntities(entity, true, doc);
        const pad = aperture * 1.5;
        const cMinX = cursor.x - pad;
        const cMaxX = cursor.x + pad;
        const cMinY = cursor.y - pad;
        const cMaxY = cursor.y + pad;
        for (const item of cachedChildren) {
          const bb = item.bbox;
          if (bb.maxX < cMinX || bb.minX > cMaxX || bb.maxY < cMinY || bb.minY > cMaxY) continue;
          collectEntitySnapCandidates(item.entity, cursor, basePoint, doc, aperture, out, depth + 1);
        }
      }
      break;
    }
  }
}

export function snapApertureWorld(zoom: number): number {
  return 14 / Math.max(zoom, MIN_CAMERA_ZOOM);
}

/**
 * Full AutoCAD Snap Resolver:
 * 1. OSNAP (Endpoint, Midpoint, Center, Quadrant, Intersection, Perpendicular, Tangent, Node, GeoCenter, Nearest)
 * 2. OTRACK (Object Snap Tracking horizontal/vertical alignment to acquired tracking points)
 * 3. ORTHO (F8) or POLAR Tracking (F10) relative to basePoint
 * 4. GRID SNAP (F9)
 */
export function resolveSnap(
  rawCursor: Point2D,
  doc: CadDocument,
  zoom: number,
  basePoint: Point2D | null = null,
  trackedPoints: readonly Point2D[] = [],
  excludeEntityIds?: ReadonlySet<string>,
  hoveredLine?: LineEntity | null,
): SnapResult {
  const s = doc.settings;
  const apertureWorld = snapApertureWorld(zoom);
  const guides: GuideRay[] = [];

  // 1. OSNAP (standard + extended EXT / PAR / INS)
  if (s.osnapEnabled) {
    const candidates: SnapCandidate[] = [];
    const nearbyRadius = apertureWorld * 1.5;
    const cursorBox = bboxExpand(bboxFromPoints([rawCursor]), nearbyRadius);
    const nearbyScored: Array<{ entity: CadEntity; dist: number; nearChildren?: CadEntity[] }> = [];

    const scoreNearbyEntity = (e: CadEntity, compiledIns?: { leaves: CadEntity[]; bvh: { forEachIntersecting: (minX: number, minY: number, maxX: number, maxY: number, cb: (i: number) => void) => void } | null; infiniteLeafIndices: number[] }) => {
      collectEntitySnapCandidates(e, rawCursor, basePoint, doc, apertureWorld, candidates);
      if (s.osnapModes.intersection && INTERSECTABLE_SNAP_TYPES.has(e.type)) {
        if (e.type === 'insert' || e.type === 'xref') {
          const nearChildren: Array<{ ch: CadEntity; dist: number }> = [];
          let minChildDist = Infinity;
          const considerChild = (ch: CadEntity) => {
            if (!INTERSECTABLE_SNAP_TYPES.has(ch.type)) return;
            const dCh = entityDistanceToPoint(ch, rawCursor, doc);
            if (dCh <= nearbyRadius) {
              nearChildren.push({ ch, dist: dCh });
              if (dCh < minChildDist) minChildDist = dCh;
            }
          };
          if (e.type === 'insert' && compiledIns) {
            if (compiledIns.bvh) {
              compiledIns.bvh.forEachIntersecting(cursorBox.minX, cursorBox.minY, cursorBox.maxX, cursorBox.maxY, (li) => {
                const ch = compiledIns.leaves[li];
                if (isEntityVisible(ch, doc)) considerChild(ch);
              });
              for (let k = 0; k < compiledIns.infiniteLeafIndices.length; k++) {
                const ch = compiledIns.leaves[compiledIns.infiniteLeafIndices[k]];
                if (isEntityVisible(ch, doc)) considerChild(ch);
              }
            } else {
              for (let k = 0; k < compiledIns.leaves.length; k++) {
                const ch = compiledIns.leaves[k];
                if (!isEntityVisible(ch, doc)) continue;
                const chInf = ch.type === 'xline' || ch.type === 'ray';
                if (!chInf && !bboxIntersects(cursorBox, entityBBox(ch, doc))) continue;
                considerChild(ch);
              }
            }
          } else {
            const curveChildren = collectCompositeChildEntities(e, doc);
            for (const ch of curveChildren) {
              const chInf = ch.type === 'xline' || ch.type === 'ray';
              if (!chInf && !bboxIntersects(cursorBox, entityBBox(ch, doc))) continue;
              considerChild(ch);
            }
          }
          if (nearChildren.length > 0) {
            nearChildren.sort((a, b) => a.dist - b.dist);
            const dedupedChildren: CadEntity[] = [];
            const seenChKeys = new Set<string>();
            for (const item of nearChildren) {
              const key = flatEntityGeomKey(item.ch);
              if (seenChKeys.has(key)) continue;
              seenChKeys.add(key);
              dedupedChildren.push(item.ch);
              if (dedupedChildren.length >= 96) break;
            }
            nearbyScored.push({ entity: e, dist: minChildDist, nearChildren: dedupedChildren });
          }
        } else {
          const dEnt = entityDistanceToPoint(e, rawCursor, doc);
          if (dEnt <= nearbyRadius) {
            nearbyScored.push({ entity: e, dist: dEnt });
          }
        }
      }
    };

    if (isLargeDocumentForIndex(doc)) {
      const sceneIdx = getDocumentSceneIndex(doc);
      const visitedNearby = new Set<number>();
      sceneIdx.topBvh.forEachIntersecting(cursorBox.minX, cursorBox.minY, cursorBox.maxX, cursorBox.maxY, (entIdx) => {
        visitedNearby.add(entIdx);
        const e = doc.entities[entIdx];
        if (excludeEntityIds?.has(e.id) || !isEntityVisible(e, doc)) return;
        scoreNearbyEntity(e, e.type === 'insert' ? sceneIdx.compiledInserts.get(e.id) : undefined);
      });
      for (let k = 0; k < sceneIdx.infiniteIndices.length; k++) {
        const entIdx = sceneIdx.infiniteIndices[k];
        const e = doc.entities[entIdx];
        if (excludeEntityIds?.has(e.id) || !isEntityVisible(e, doc)) continue;
        // XLINE/RAY, or a block or XREF that draws one: near its finite part or one of its construction lines.
        if (nearUnboundedEntry(sceneIdx, entIdx, doc, rawCursor, nearbyRadius)) {
          visitedNearby.add(entIdx);
          scoreNearbyEntity(e, e.type === 'insert' ? sceneIdx.compiledInserts.get(e.id) : undefined);
        }
      }
      if (s.osnapModes.center) {
        if (sceneIdx.centerBvh) {
          const seenCenterOwners = new Set<number>();
          sceneIdx.centerBvh.forEachIntersecting(
            rawCursor.x - apertureWorld,
            rawCursor.y - apertureWorld,
            rawCursor.x + apertureWorld,
            rawCursor.y + apertureWorld,
            (entIdx) => {
              if (seenCenterOwners.has(entIdx)) return;
              seenCenterOwners.add(entIdx);
              const e = doc.entities[entIdx];
              if (excludeEntityIds?.has(e.id) || !isEntityVisible(e, doc)) return;
              if (e.type === 'insert') {
                const compiled = sceneIdx.compiledInserts.get(e.id);
                if (compiled) {
                  collectCompiledInsertCenters(compiled, doc, rawCursor, apertureWorld, candidates);
                } else {
                  collectCompositeCentersFast(e, doc, rawCursor, basePoint, apertureWorld, candidates);
                }
              } else if (e.type === 'xref') {
                collectCompositeCentersFast(e, doc, rawCursor, basePoint, apertureWorld, candidates);
              } else if (!visitedNearby.has(entIdx)) {
                if (e.type === 'arc') {
                  collectEntitySnapCandidates(e, rawCursor, basePoint, doc, apertureWorld, candidates);
                } else if (e.type === 'polyline') {
                  collectPolylineCentersOnly(e, rawCursor, apertureWorld, candidates);
                } else if (e.type === 'region') {
                  collectRegionCentersOnly(e, rawCursor, s.osnapModes, apertureWorld, candidates, e.id);
                }
              }
            },
          );
        }
        for (let k = 0; k < sceneIdx.curvedCompositeIndices.length; k++) {
          const entIdx = sceneIdx.curvedCompositeIndices[k];
          if (visitedNearby.has(entIdx)) continue;
          const e = doc.entities[entIdx];
          if (excludeEntityIds?.has(e.id) || !isEntityVisible(e, doc)) continue;
          if (e.type === 'insert' || e.type === 'xref') {
            collectCompositeCentersFast(e, doc, rawCursor, basePoint, apertureWorld, candidates);
          }
        }
      }
    } else {
      for (const e of doc.entities) {
        if (excludeEntityIds?.has(e.id)) continue;
        if (!isEntityVisible(e, doc)) continue;
        const isInfinite = e.type === 'xline' || e.type === 'ray';
        // A block or XREF box leaves its XLINE/RAY out: look for those separately (cached, only references with one).
        const inCursorBox = isInfinite
          ? entityDistanceToPoint(e, rawCursor, doc) <= nearbyRadius
          : bboxIntersects(cursorBox, entityBBox(e, doc)) ||
            (mayContainConstructionLine(e, doc) && constructionLineDistance(e, rawCursor, doc) <= nearbyRadius);
        if (inCursorBox) {
          scoreNearbyEntity(e);
        } else if (s.osnapModes.center) {
          if (e.type === 'arc') {
            collectEntitySnapCandidates(e, rawCursor, basePoint, doc, apertureWorld, candidates);
          } else if (e.type === 'polyline' && polylineHasArc(e)) {
            collectPolylineCentersOnly(e, rawCursor, apertureWorld, candidates);
          } else if (e.type === 'region' && regionHasCurvedCenter(e)) {
            collectRegionCentersOnly(e, rawCursor, s.osnapModes, apertureWorld, candidates, e.id);
          } else if (e.type === 'insert' && blockHasCurvedCenter(e.blockName, doc)) {
            collectCompositeCentersFast(e, doc, rawCursor, basePoint, apertureWorld, candidates);
          } else if (e.type === 'xref' && xrefHasCurvedCenter(e, doc)) {
            collectCompositeCentersFast(e, doc, rawCursor, basePoint, apertureWorld, candidates);
          }
        }
      }
    }

    // Extended OSNAP: Insertion (INS), Extension (EXT), Parallel (PAR)
    const extSnap = resolveExtendedSnap(rawCursor, doc, zoom, basePoint, hoveredLine);
    if (extSnap) {
      const prio = extSnap.kind === 'insertion' ? 2 : 4;
      candidates.push({
        point: extSnap.point,
        kind: extSnap.kind,
        priority: prio,
        dist: dist(rawCursor, extSnap.point),
        guides: extSnap.guides,
        entityId: extSnap.kind === 'parallel' ? hoveredLine?.id : undefined,
      });
    }

    // True curve-curve INTERSECTION OSNAP among closest unique entities within aperture (cross-entity + intra-INSERT/XREF)
    if (s.osnapModes.intersection && nearbyScored.length >= 1) {
      nearbyScored.sort((a, b) => a.dist - b.dist);
      // Deduplicate stacked coincident entities AND cap identical-angle parallel linear bands to 24 slots
      // per 1-deg orientation bucket so even 200 dense parallel lines NEVER starve a perpendicular crossing!
      const limited: Array<{ entity: CadEntity; dist: number; nearChildren?: CadEntity[] }> = [];
      const seenKeys = new Set<string>();
      const angleBucketCounts = new Map<number, number>();
      for (const item of nearbyScored) {
        const key = item.nearChildren ? `COMP:${item.entity.id}` : flatEntityGeomKey(item.entity);
        if (seenKeys.has(key)) continue;
        if (!item.nearChildren) {
          const bucket = linearOrientationBucket(item.entity);
          if (bucket !== null) {
            const cnt = angleBucketCounts.get(bucket) ?? 0;
            if (cnt >= 24) continue;
            angleBucketCounts.set(bucket, cnt + 1);
          }
        }
        seenKeys.add(key);
        limited.push(item);
        if (limited.length >= 96) break;
      }

      type BoundPrim = { prim: CurvePrimitive; bb: BBox | null };
      type EntryPrims = {
        nonEllipsePrims: BoundPrim[];
        ellipseChordPrims: BoundPrim[];
        ellipses: EllipseEntity[];
      };

      const MAX_PRIMS_PER_ENTITY = 96;
      const MAX_PAIR_EVALS = 12_000;
      let pairEvals = 0;
      const boxTol = Math.max(1e-6, apertureWorld * 1e-4);

      const bbsOverlap = (a: BBox | null, b: BBox | null): boolean => {
        if (a === null || b === null) return true;
        return !(
          a.maxX < b.minX - boxTol ||
          a.minX > b.maxX + boxTol ||
          a.maxY < b.minY - boxTol ||
          a.minY > b.maxY + boxTol
        );
      };

      const runPrimPair = (pa: BoundPrim, pb: BoundPrim): void => {
        if (!bbsOverlap(pa.bb, pb.bb)) return;
        pairEvals++;
        const hits = intersectPrimitives(pa.prim, pb.prim, false);
        for (const h of hits) {
          const d = dist(rawCursor, h);
          if (d <= apertureWorld) {
            candidates.push({ point: h, kind: 'intersection', priority: 1, dist: d });
          }
        }
      };

      const intersectCurvePair = (a: EntryPrims, b: EntryPrims): void => {
        if (pairEvals >= MAX_PAIR_EVALS) return;
        // 1. Non-ellipse × non-ellipse primitives
        for (const pa of a.nonEllipsePrims) {
          if (pairEvals >= MAX_PAIR_EVALS) return;
          for (const pb of b.nonEllipsePrims) {
            if (pairEvals >= MAX_PAIR_EVALS) return;
            runPrimPair(pa, pb);
          }
        }
        // 2. Exact analytical linear × ellipse intersections ONLY (never mix chord hits with linear×ellipse!)
        if (b.ellipses.length > 0) {
          for (const pa of a.nonEllipsePrims) {
            if (pairEvals >= MAX_PAIR_EVALS) return;
            if (pa.prim.kind === 'segment' || pa.prim.kind === 'ray' || pa.prim.kind === 'xline') {
              for (const el of b.ellipses) {
                pairEvals++;
                for (const h of intersectLinearWithEllipse(pa.prim, el)) {
                  const d = dist(rawCursor, h);
                  if (d <= apertureWorld) {
                    candidates.push({ point: h, kind: 'intersection', priority: 1, dist: d });
                  }
                }
              }
            } else {
              // Curved (circle/arc) × ellipse chords
              for (const pb of b.ellipseChordPrims) {
                if (pairEvals >= MAX_PAIR_EVALS) return;
                runPrimPair(pa, pb);
              }
            }
          }
        }
        if (a.ellipses.length > 0) {
          for (const pb of b.nonEllipsePrims) {
            if (pairEvals >= MAX_PAIR_EVALS) return;
            if (pb.prim.kind === 'segment' || pb.prim.kind === 'ray' || pb.prim.kind === 'xline') {
              for (const el of a.ellipses) {
                pairEvals++;
                for (const h of intersectLinearWithEllipse(pb.prim, el)) {
                  const d = dist(rawCursor, h);
                  if (d <= apertureWorld) {
                    candidates.push({ point: h, kind: 'intersection', priority: 1, dist: d });
                  }
                }
              }
            } else {
              for (const pa of a.ellipseChordPrims) {
                if (pairEvals >= MAX_PAIR_EVALS) return;
                runPrimPair(pa, pb);
              }
            }
          }
        }
        // 3. Ellipse × ellipse chords
        if (a.ellipseChordPrims.length > 0 && b.ellipseChordPrims.length > 0) {
          for (const pa of a.ellipseChordPrims) {
            if (pairEvals >= MAX_PAIR_EVALS) return;
            for (const pb of b.ellipseChordPrims) {
              if (pairEvals >= MAX_PAIR_EVALS) return;
              runPrimPair(pa, pb);
            }
          }
        }
      };

      const extractNearPrims = (ent: CadEntity): EntryPrims => {
        const raw: CurvePrimitive[] = ent.type === 'donut'
          ? [{ kind: 'circle', center: ent.center, radius: ent.outerRadius }]
          : ent.type === 'region'
            ? regionToPrimitives(ent, cursorBox, MAX_PRIMS_PER_ENTITY)
            : entityToPrimitives(ent, doc);
        const bound: BoundPrim[] = [];
        for (const p of raw) {
          const bb = primBBox(p);
          if (bb !== null && !bboxIntersects(bb, cursorBox)) continue;
          bound.push({ prim: p, bb });
          if (bound.length >= MAX_PRIMS_PER_ENTITY) break;
        }
        if (ent.type === 'ellipse') {
          return { nonEllipsePrims: [], ellipseChordPrims: bound, ellipses: [ent] };
        }
        return { nonEllipsePrims: bound, ellipseChordPrims: [], ellipses: [] };
      };

      const entryData = limited.map((item) => {
        if (item.nearChildren) {
          const childData = item.nearChildren.map((ch) => extractNearPrims(ch));
          return {
            nonEllipsePrims: childData.flatMap((d) => d.nonEllipsePrims).slice(0, MAX_PRIMS_PER_ENTITY),
            ellipseChordPrims: childData.flatMap((d) => d.ellipseChordPrims).slice(0, MAX_PRIMS_PER_ENTITY),
            ellipses: childData.flatMap((d) => d.ellipses),
            childData,
          };
        }
        const flat = extractNearPrims(item.entity);
        return { ...flat, childData: null };
      });

      for (let i = 0; i < entryData.length && pairEvals < MAX_PAIR_EVALS; i++) {
        const ea = entryData[i];
        for (let j = i + 1; j < entryData.length && pairEvals < MAX_PAIR_EVALS; j++) {
          intersectCurvePair(ea, entryData[j]);
        }
        // Also detect crossings between distinct child entities inside a single INSERT or XREF!
        if (ea.childData && ea.childData.length >= 2) {
          for (let a = 0; a < ea.childData.length && pairEvals < MAX_PAIR_EVALS; a++) {
            for (let b = a + 1; b < ea.childData.length && pairEvals < MAX_PAIR_EVALS; b++) {
              intersectCurvePair(ea.childData[a], ea.childData[b]);
            }
          }
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        // Prioritize geometric snaps over 'nearest', then pick closest
        if (a.kind === 'nearest' && b.kind !== 'nearest') return 1;
        if (b.kind === 'nearest' && a.kind !== 'nearest') return -1;
        if (Math.abs(a.dist - b.dist) > apertureWorld * 0.25) return a.dist - b.dist;
        return a.priority - b.priority;
      });
      const best = candidates[0];
      return {
        point: best.point,
        kind: best.kind,
        label: SNAP_LABELS[best.kind],
        guides: best.guides && best.guides.length > 0 ? best.guides : guides,
        ...(best.entityId !== undefined ? { entityId: best.entityId } : {}),
        ...(best.pointIndex !== undefined ? { pointIndex: best.pointIndex } : {}),
      };
    }
  }

  let working = { ...rawCursor };
  let kind: SnapKind | null = null;
  let label = '';

  // 2. OTRACK (Object Snap Tracking from hovered/acquired snap points, honoring UCS and Polar angles)
  const ucsRot = doc.ucs?.rotation ?? 0;
  if (s.otrack && trackedPoints.length > 0) {
    const tol = 8 / Math.max(zoom, MIN_CAMERA_ZOOM);
    const cosU = Math.cos(ucsRot);
    const sinU = Math.sin(ucsRot);
    let alignedU: { tp: Point2D; localX: number } | null = null;
    let alignedV: { tp: Point2D; localY: number } | null = null;
    // Check most recently acquired tracking points first
    for (let i = trackedPoints.length - 1; i >= 0; i--) {
      const tp = trackedPoints[i];
      const dx = working.x - tp.x;
      const dy = working.y - tp.y;
      const localX = dx * cosU + dy * sinU;
      const localY = -dx * sinU + dy * cosU;
      if (alignedU === null && Math.abs(localX) <= tol) {
        alignedU = { tp, localX };
        guides.push({ origin: tp, angleRad: Math.PI * 0.5 + ucsRot, label: 'OTrack 90°' });
      }
      if (alignedV === null && Math.abs(localY) <= tol) {
        alignedV = { tp, localY };
        guides.push({ origin: tp, angleRad: ucsRot, label: 'OTrack 0°' });
      }
    }
    if (alignedU !== null || alignedV !== null) {
      if (alignedU !== null && alignedV !== null) {
        // Intersection of the two orthogonal OTrack lines in UCS coordinates
        const rx = alignedU.tp.x * cosU + alignedU.tp.y * sinU;
        const ry = -alignedV.tp.x * sinU + alignedV.tp.y * cosU;
        working = {
          x: rx * cosU - ry * sinU,
          y: rx * sinU + ry * cosU,
        };
      } else if (alignedU !== null) {
        working = {
          x: working.x - alignedU.localX * cosU,
          y: working.y - alignedU.localX * sinU,
        };
      } else if (alignedV !== null) {
        working = {
          x: working.x + alignedV.localY * sinU,
          y: working.y - alignedV.localY * cosU,
        };
      }
      kind = 'otrack';
      label = 'OTrack';
    } else if (s.polar) {
      // Track along Polar angle increments from acquired OTrack points too
      const stepDeg = Math.max(5, s.polarAngleDeg || 45);
      const snapThreshDeg = 4.5;
      for (let i = trackedPoints.length - 1; i >= 0; i--) {
        const tp = trackedPoints[i];
        const dx = working.x - tp.x;
        const dy = working.y - tp.y;
        const r = Math.hypot(dx, dy);
        if (r <= tol) continue;
        const localAng = Math.atan2(dy, dx) - ucsRot;
        const curDeg = (localAng * RAD2DEG + 720) % 360;
        const nearestDeg = Math.round(curDeg / stepDeg) * stepDeg;
        if (Math.abs(curDeg - nearestDeg) <= snapThreshDeg) {
          const rad = (nearestDeg % 360) * DEG2RAD + ucsRot;
          working = polarPoint(tp, r, rad);
          guides.push({ origin: tp, angleRad: rad, label: `OTrack ${Math.round(nearestDeg % 360)}°` });
          kind = 'otrack';
          label = `OTrack ${Math.round(nearestDeg % 360)}°`;
          break;
        }
      }
    }
  }

  // 3. Isometric Snap (ISOPLANE) / ORTHO (F8) / POLAR Tracking (F10) — honors active 2D UCS rotation!
  if (basePoint && kind !== 'otrack') {
    const dx = working.x - basePoint.x;
    const dy = working.y - basePoint.y;
    const r = Math.hypot(dx, dy);

    if (r > 1e-5) {
      const worldAng = Math.atan2(dy, dx);
      const localAng = worldAng - ucsRot;

      if (s.isometricSnap) {
        const plane = s.isoplane ?? 'top';
        if (s.ortho) {
          // Strict isometric ortho along the active isoplane axes (30°/150°/90°)
          working = applyIsometricConstraint(basePoint, working, plane);
          const isoRad = angleBetweenPoints(basePoint, working);
          const degDisp = ((Math.round(isoRad * RAD2DEG) % 360) + 360) % 360;
          guides.push({ origin: basePoint, angleRad: isoRad, label: `Iso ${plane.toUpperCase()} ${degDisp}°` });
          kind = 'polar';
          label = `Iso ${degDisp}°`;
        } else {
          // Isometric polar tracking along the active isoplane rays (always active when ISO is ON)
          const isoAnglesDeg =
            plane === 'top'
              ? [30, 150, 210, 330]
              : plane === 'left'
                ? [90, 150, 270, 330]
                : [30, 90, 210, 270];
          const curDeg = (worldAng * RAD2DEG + 720) % 360;
          let bestDeg: number | null = null;
          let bestDiff = s.polar ? 14 : 10;
          for (const deg of isoAnglesDeg) {
            const diff = Math.min(Math.abs(curDeg - deg), 360 - Math.abs(curDeg - deg));
            if (diff <= bestDiff) {
              bestDiff = diff;
              bestDeg = deg;
            }
          }
          if (bestDeg !== null) {
            const rad = bestDeg * DEG2RAD;
            working = polarPoint(basePoint, r, rad);
            guides.push({ origin: basePoint, angleRad: rad, label: `Iso ${plane.toUpperCase()} ${bestDeg}°` });
            kind = 'polar';
            label = `Iso ${bestDeg}°`;
          } else {
            // Also lock if cursor is close enough to isoplane projection when ISO drafting is explicitly enabled
            const isoPt = applyIsometricConstraint(basePoint, working, plane);
            const isoRad = angleBetweenPoints(basePoint, isoPt);
            const degDisp = ((Math.round(isoRad * RAD2DEG) % 360) + 360) % 360;
            working = isoPt;
            guides.push({ origin: basePoint, angleRad: isoRad, label: `Iso ${plane.toUpperCase()} ${degDisp}°` });
            kind = 'polar';
            label = `Iso ${degDisp}°`;
          }
        }
      } else if (s.ortho) {
        const snappedLocal = Math.round(localAng / (Math.PI * 0.5)) * (Math.PI * 0.5);
        const rad = snappedLocal + ucsRot;
        const projDist = Math.abs(dx * Math.cos(rad) + dy * Math.sin(rad));
        working = polarPoint(basePoint, projDist, rad);
        const degDisp = ((Math.round(snappedLocal * RAD2DEG) % 360) + 360) % 360;
        guides.push({ origin: basePoint, angleRad: rad, label: `Ortho ${degDisp}°` });
        kind = 'polar';
        label = `Ortho ${degDisp}°`;
      } else if (s.polar) {
        const stepDeg = Math.max(5, s.polarAngleDeg || 45);
        const curDeg = (localAng * RAD2DEG + 720) % 360;
        const nearestDeg = Math.round(curDeg / stepDeg) * stepDeg;
        const diffDeg = Math.abs(curDeg - nearestDeg);
        const snapThreshDeg = 4.5;
        if (diffDeg <= snapThreshDeg) {
          const rad = (nearestDeg % 360) * DEG2RAD + ucsRot;
          working = polarPoint(basePoint, r, rad);
          guides.push({
            origin: basePoint,
            angleRad: rad,
            label: `Polar: ${r.toFixed(s.precision)} < ${Math.round(nearestDeg % 360)}°`,
          });
          kind = 'polar';
          label = `Polar ${Math.round(nearestDeg % 360)}°`;
        }
      }
    }
  }

  // 4. GRID SNAP (F9)
  if (s.snapEnabled && s.snapSpacing > 0 && kind === null) {
    const sp = s.snapSpacing;
    working = {
      x: Math.round(working.x / sp) * sp,
      y: Math.round(working.y / sp) * sp,
    };
    kind = 'grid';
    label = 'Grid';
  }

  return { point: working, kind, label, guides };
}
