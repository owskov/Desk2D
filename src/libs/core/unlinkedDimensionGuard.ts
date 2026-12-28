import { angleBetweenPoints, arcEndpoints, bulgeToArc, dist, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity, DimensionAssocRef, DimensionEntity, DimensionKind, RegionEntity } from './types';
import { jambVisitor, resolveJamb } from './jambDimensions';
import { getLayerMap, isEntityLocked, isEntityVisible } from './colors';
import { getCachedRegionSnapData } from './regionSnap';
import { trFmt, trUi, type AppLanguage } from './i18n';
import { historyLine, historyLineCount } from './historyMessage';

// maal-modtaget-kobling-01: when geometry is moved, stretched, rotated or scaled in a received drawing whose
// dimensions have no file link (DIMASSOC), an unlinked dimension whose measurement point lay precisely on that
// geometry is left behind. Never link automatically — notify once via the existing result bar with "Show" and
// "Link dimensions", refuse ambiguous targets with an explanation, and warn in Pre-Export / PDF Check while the
// measurement point still misses geometry (zero false warnings on untouched received drawings).

export type UnlinkedDimEditCmd = 'MOVE' | 'STRETCH' | 'ROTATE' | 'SCALE';
export type UnlinkedDimSlot = 'assocRef1' | 'assocRef2' | 'assocRef3';

export interface UnlinkedDimSlotBinding {
  slot: UnlinkedDimSlot;
  ref: DimensionAssocRef;
  /** For radius / diameter / jogged dimensions, also bind assocRef2 as rim. */
  rimRef?: DimensionAssocRef;
}

export interface UnlinkedDimMatch {
  dimId: string;
  dimType: DimensionKind;
  spaceId: string;
  /** Pre-edit measurement point(s) that lay on moved geometry. */
  missedPoints: Point2D[];
  /** Unlinked slot(s) affected by this edit. */
  slots: UnlinkedDimSlot[];
  /** Unambiguous assocRef bindings to apply when the user clicks "Link dimensions", or null if ambiguous. */
  bindings: UnlinkedDimSlotBinding[] | null;
  /** True when two or more equally good objects matched a moved measurement point. */
  ambiguous: boolean;
}

export interface UnlinkedDimEditAnalysis {
  cmd: UnlinkedDimEditCmd;
  entries: UnlinkedDimMatch[];
  dimIds: string[];
  unambiguousCount: number;
  ambiguousCount: number;
}

export interface ApplyUnlinkedLinksResult {
  doc: CadDocument;
  linkedIds: string[];
  ambiguousIds: string[];
  skippedIds: string[];
}

interface LeftBehindRecord {
  spaceId: string;
  dimType: DimensionKind;
  slots: UnlinkedDimSlot[];
}

type TrackedDoc = CadDocument & {
  [LEFT_BEHIND_DIMS_SYM]?: ReadonlyMap<string, LeftBehindRecord>;
  [LAST_UNLINKED_EDIT_SYM]?: UnlinkedDimEditAnalysis;
};

/** Runtime-only per-document map of unlinked dimensions left behind by edits (ignored by JSON/F2D, preserved by Undo/Redo). */
const LEFT_BEHIND_DIMS_SYM = Symbol('desk2d.leftBehindDims');
/** Runtime-only analysis of the most recent MOVE/STRETCH/ROTATE/SCALE patch (cleared on unrelated commits). */
const LAST_UNLINKED_EDIT_SYM = Symbol('desk2d.lastUnlinkedDimEdit');

const POINT_TOL = 1e-3;
const TIE_TOL = 1e-4;
const CELL_SIZE = 1;

const radTol = (radius: number): number => Math.min(1e-2, Math.max(1e-3, 1e-3 * Math.abs(radius)));

/** True when a dimension has hand-written text without the live `<>` measurement token. */
export function isManualNonMeasurementOverride(textOverride: string | undefined): boolean {
  const own = textOverride?.trim();
  return Boolean(own && !own.includes('<>'));
}

interface AnchorEntry {
  entityId: string;
  point: Point2D;
  ref: DimensionAssocRef;
  moved: boolean;
  afterPoint?: Point2D;
}

interface RadialEntry {
  entityId: string;
  center: Point2D;
  radius: number;
  vertexIndex?: number;
  moved: boolean;
  afterCenter?: Point2D;
  afterRadius?: number;
  /** Rotation delta for an arc so a rotated arc keeps its rim direction on the arc. */
  angleDelta: number;
}

interface ArcSpanEntry {
  entityId: string;
  center: Point2D;
  start: Point2D;
  end: Point2D;
  vertexIndex?: number;
  moved: boolean;
  afterCenter?: Point2D;
  afterStart?: Point2D;
  afterEnd?: Point2D;
}

function polylineCurveArc(
  e: Extract<CadEntity, { type: 'polyline' }>,
  segIdx: number,
): { center: Point2D; radius: number; start: Point2D; end: Point2D } | null {
  const n = e.vertices.length;
  const segs = e.closed ? n : n - 1;
  if (segIdx < 0 || segIdx >= segs || n < 2) return null;
  const b = e.vertices[segIdx].bulge ?? 0;
  if (!b || !Number.isFinite(b)) return null;
  const p = e.vertices[segIdx];
  const q = e.vertices[(segIdx + 1) % n];
  const arc = bulgeToArc(p, q, b);
  if (!arc) return null;
  const [a, c] = b > 0 ? [p, q] : [q, p];
  return { center: arc.center, radius: arc.radius, start: a, end: c };
}

function resolveAnchorOnEntity(entity: CadEntity, ref: DimensionAssocRef): Point2D | undefined {
  switch (entity.type) {
    case 'line':
      if (ref.pointRole === 'p1') return entity.p1;
      if (ref.pointRole === 'p2') return entity.p2;
      return undefined;
    case 'circle':
    case 'ellipse':
      return ref.pointRole === 'center' ? entity.center : undefined;
    case 'arc': {
      if (ref.pointRole === 'center') return entity.center;
      const ends = arcEndpoints(entity);
      if (ref.pointRole === 'start') return ends.start;
      if (ref.pointRole === 'end') return ends.end;
      return undefined;
    }
    case 'polyline': {
      const idx = ref.vertexIndex;
      if (idx === undefined || idx < 0 || idx >= entity.vertices.length) return undefined;
      if (ref.pointRole === 'vertex') return entity.vertices[idx];
      if (ref.pointRole === 'center' || ref.pointRole === 'start' || ref.pointRole === 'end') {
        const arc = polylineCurveArc(entity, idx);
        if (!arc) return undefined;
        return ref.pointRole === 'center' ? arc.center : ref.pointRole === 'start' ? arc.start : arc.end;
      }
      return undefined;
    }
    case 'spline': {
      const idx = ref.vertexIndex;
      return ref.pointRole === 'vertex' && idx !== undefined && idx >= 0 && idx < entity.points.length
        ? entity.points[idx]
        : undefined;
    }
    case 'point':
      return ref.pointRole === 'vertex' && (ref.vertexIndex ?? 0) === 0 ? entity.position : undefined;
    case 'region': {
      const snap = getCachedRegionSnapData(entity);
      if (ref.pointRole === 'vertex' && ref.loopIndex !== undefined && ref.vertexIndex !== undefined) {
        const c = snap.corners.find((k) => k.loopIndex === ref.loopIndex && k.vertexIndex === ref.vertexIndex);
        return c ? { x: c.x, y: c.y } : undefined;
      }
      if (ref.pointRole === 'center' && ref.vertexIndex !== undefined) {
        return snap.curves.find((k) => k.curveIndex === ref.vertexIndex)?.center;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function visitEntityAnchors(
  entity: CadEntity,
  fn: (point: Point2D, ref: DimensionAssocRef) => void,
): void {
  const id = entity.id;
  switch (entity.type) {
    case 'line':
      fn(entity.p1, { entityId: id, pointRole: 'p1' });
      fn(entity.p2, { entityId: id, pointRole: 'p2' });
      break;
    case 'circle':
    case 'ellipse':
      fn(entity.center, { entityId: id, pointRole: 'center' });
      break;
    case 'arc': {
      const ends = arcEndpoints(entity);
      fn(entity.center, { entityId: id, pointRole: 'center' });
      fn(ends.start, { entityId: id, pointRole: 'start' });
      fn(ends.end, { entityId: id, pointRole: 'end' });
      break;
    }
    case 'polyline': {
      const verts = entity.vertices;
      for (let i = 0; i < verts.length; i++) {
        fn(verts[i], { entityId: id, pointRole: 'vertex', vertexIndex: i });
      }
      const segs = entity.closed ? verts.length : verts.length - 1;
      for (let i = 0; i < segs; i++) {
        const b = verts[i].bulge ?? 0;
        if (b && Number.isFinite(b)) {
          const arc = polylineCurveArc(entity, i);
          if (arc) fn(arc.center, { entityId: id, pointRole: 'center', vertexIndex: i });
        }
      }
      break;
    }
    case 'spline':
      for (let i = 0; i < entity.points.length; i++) {
        fn(entity.points[i], { entityId: id, pointRole: 'vertex', vertexIndex: i });
      }
      break;
    case 'point':
      fn(entity.position, { entityId: id, pointRole: 'vertex', vertexIndex: 0 });
      break;
    case 'region': {
      const snap = getCachedRegionSnapData(entity);
      for (const c of snap.corners) {
        fn({ x: c.x, y: c.y }, { entityId: id, pointRole: 'vertex', loopIndex: c.loopIndex, vertexIndex: c.vertexIndex });
      }
      for (const curve of snap.curves) {
        fn(curve.center, { entityId: id, pointRole: 'center', vertexIndex: curve.curveIndex });
      }
      break;
    }
    default:
      break;
  }
}

function visitEntityRadials(
  before: CadEntity,
  after: CadEntity | undefined,
  moved: boolean,
  fn: (entry: RadialEntry) => void,
): void {
  if (before.type === 'circle') {
    const a = after?.type === 'circle' ? after : undefined;
    fn({
      entityId: before.id,
      center: before.center,
      radius: before.radius,
      moved,
      afterCenter: a?.center,
      afterRadius: a?.radius,
      angleDelta: 0,
    });
    return;
  }
  if (before.type === 'arc') {
    const a = after?.type === 'arc' ? after : undefined;
    fn({
      entityId: before.id,
      center: before.center,
      radius: before.radius,
      moved,
      afterCenter: a?.center,
      afterRadius: a?.radius,
      angleDelta: a ? a.startAngle - before.startAngle : 0,
    });
    return;
  }
  if (before.type === 'polyline') {
    const segs = before.closed ? before.vertices.length : before.vertices.length - 1;
    for (let i = 0; i < segs; i++) {
      const b = before.vertices[i].bulge ?? 0;
      if (!b || !Number.isFinite(b)) continue;
      const arc = polylineCurveArc(before, i);
      if (!arc) continue;
      const afterArc = after?.type === 'polyline' ? polylineCurveArc(after, i) : null;
      fn({
        entityId: before.id,
        center: arc.center,
        radius: arc.radius,
        vertexIndex: i,
        moved,
        afterCenter: afterArc?.center,
        afterRadius: afterArc?.radius,
        angleDelta: 0,
      });
    }
    return;
  }
  if (before.type === 'region') {
    const snap = getCachedRegionSnapData(before);
    const afterSnap = after?.type === 'region' ? getCachedRegionSnapData(after as RegionEntity) : null;
    for (const c of snap.curves) {
      if (c.kind === 'ellipse') continue;
      const ac = afterSnap?.curves.find((k) => k.curveIndex === c.curveIndex);
      fn({
        entityId: before.id,
        center: c.center,
        radius: c.radius,
        vertexIndex: c.curveIndex,
        moved,
        afterCenter: ac?.center,
        afterRadius: ac && ac.kind !== 'ellipse' ? ac.radius : undefined,
        angleDelta: 0,
      });
    }
  }
}

function visitEntityArcSpans(
  before: CadEntity,
  after: CadEntity | undefined,
  moved: boolean,
  fn: (entry: ArcSpanEntry) => void,
): void {
  if (before.type === 'arc') {
    const ends = arcEndpoints(before);
    const a = after?.type === 'arc' ? after : undefined;
    const afterEnds = a ? arcEndpoints(a) : undefined;
    fn({
      entityId: before.id,
      center: before.center,
      start: ends.start,
      end: ends.end,
      moved,
      afterCenter: a?.center,
      afterStart: afterEnds?.start,
      afterEnd: afterEnds?.end,
    });
    return;
  }
  if (before.type === 'polyline') {
    const segs = before.closed ? before.vertices.length : before.vertices.length - 1;
    for (let i = 0; i < segs; i++) {
      const b = before.vertices[i].bulge ?? 0;
      if (!b || !Number.isFinite(b)) continue;
      const arc = polylineCurveArc(before, i);
      if (!arc) continue;
      const afterArc = after?.type === 'polyline' ? polylineCurveArc(after, i) : null;
      fn({
        entityId: before.id,
        center: arc.center,
        start: arc.start,
        end: arc.end,
        vertexIndex: i,
        moved,
        afterCenter: afterArc?.center,
        afterStart: afterArc?.start,
        afterEnd: afterArc?.end,
      });
    }
  }
}

interface DimSlotPoint {
  slot: UnlinkedDimSlot;
  point: Point2D;
}

function unlinkedDimSlots(dim: DimensionEntity): DimSlotPoint[] {
  switch (dim.dimType) {
    case 'linear':
    case 'aligned': {
      const out: DimSlotPoint[] = [];
      if (!dim.assocRef1) out.push({ slot: 'assocRef1', point: dim.p1 });
      if (!dim.assocRef2) out.push({ slot: 'assocRef2', point: dim.p2 });
      return out;
    }
    case 'angular': {
      if (!dim.p3) return [];
      const out: DimSlotPoint[] = [];
      if (!dim.assocRef1) out.push({ slot: 'assocRef1', point: dim.p1 });
      if (!dim.assocRef2) out.push({ slot: 'assocRef2', point: dim.p2 });
      if (!dim.assocRef3) out.push({ slot: 'assocRef3', point: dim.p3 });
      return out;
    }
    case 'radius':
    case 'diameter':
    case 'jogged':
      return !dim.assocRef1 ? [{ slot: 'assocRef1', point: dim.p1 }] : [];
    case 'ordinate':
      return !dim.assocRef1 ? [{ slot: 'assocRef1', point: dim.p1 }] : [];
    case 'arcLength':
      return dim.p3 && (!dim.assocRef1 || !dim.assocRef2 || !dim.assocRef3)
        ? [{ slot: 'assocRef1', point: dim.p1 }]
        : [];
    default:
      return [];
  }
}

function dimPointForSlot(dim: DimensionEntity, slot: UnlinkedDimSlot): Point2D | undefined {
  if (slot === 'assocRef1') return dim.p1;
  if (slot === 'assocRef2') return dim.p2;
  return dim.p3;
}

/** Numeric nested-Map spatial hash (zero string key allocations). */
class PointGrid<T> {
  private readonly cols = new Map<number, Map<number, T[]>>();

  add(x: number, y: number, item: T): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cx = Math.floor(x / CELL_SIZE);
    const cy = Math.floor(y / CELL_SIZE);
    let col = this.cols.get(cx);
    if (!col) {
      col = new Map();
      this.cols.set(cx, col);
    }
    let bucket = col.get(cy);
    if (!bucket) {
      bucket = [];
      col.set(cy, bucket);
    }
    bucket.push(item);
  }

  hasNear(x: number, y: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const cx = Math.floor(x / CELL_SIZE);
    const cy = Math.floor(y / CELL_SIZE);
    for (let dx = -1; dx <= 1; dx++) {
      const col = this.cols.get(cx + dx);
      if (!col) continue;
      for (let dy = -1; dy <= 1; dy++) {
        if (col.has(cy + dy)) return true;
      }
    }
    return false;
  }

  forEachNear(x: number, y: number, fn: (item: T) => void): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cx = Math.floor(x / CELL_SIZE);
    const cy = Math.floor(y / CELL_SIZE);
    for (let dx = -1; dx <= 1; dx++) {
      const col = this.cols.get(cx + dx);
      if (!col) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = col.get(cy + dy);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) fn(bucket[i]);
      }
    }
  }
}

function addPointToBounds(b: { minX: number; minY: number; maxX: number; maxY: number }, p: Point2D): void {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
}

function detectInSpace(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  prevList: readonly CadEntity[],
  nextList: readonly CadEntity[],
  spaceId: string,
  cmd: UnlinkedDimEditCmd,
): UnlinkedDimMatch[] {
  const movedGeom: Array<{ before: CadEntity; after: CadEntity }> = [];
  const candidateDims: Array<{ before: DimensionEntity; after: DimensionEntity; slots: DimSlotPoint[] }> = [];

  const aligned = prevList.length === nextList.length;
  let nextById: Map<string, CadEntity> | null = null;
  if (!aligned) {
    nextById = new Map(nextList.map((e) => [e.id, e]));
  }

  const prevLayerMap = getLayerMap(prevDoc);
  const nextLayerMap = getLayerMap(nextDoc);
  const prevVisible = (e: CadEntity): boolean => {
    if (e.visible === false) return false;
    const l = prevLayerMap.get(e.layer.toLowerCase());
    return !l || (l.visible && !l.frozen);
  };
  const nextEditableDim = (e: DimensionEntity): boolean => {
    if (e.visible === false) return false;
    const l = nextLayerMap.get(e.layer.toLowerCase());
    return !l || (l.visible && !l.frozen && !l.locked);
  };

  for (let i = 0; i < prevList.length; i++) {
    const prev = prevList[i];
    const next = aligned && nextList[i].id === prev.id
      ? nextList[i]
      : (nextById ?? (nextById = new Map(nextList.map((e) => [e.id, e])))).get(prev.id);
    if (!next) continue;

    if (prev.type === 'dimension' && next.type === 'dimension') {
      if (cmd !== 'STRETCH' && prev !== next) continue;
      if (!nextEditableDim(next)) continue;
      if (isManualNonMeasurementOverride(next.textOverride)) continue;
      const slots = unlinkedDimSlots(prev);
      if (slots.length > 0) candidateDims.push({ before: prev, after: next, slots });
    } else if (prev !== next && prev.type !== 'dimension' && prevVisible(prev)) {
      movedGeom.push({ before: prev, after: next });
    }
  }

  if (movedGeom.length === 0 || candidateDims.length === 0) return [];

  const visitJamb = movedGeom.some(pair => pair.before.type === 'insert')
    ? jambVisitor(prevDoc, prevList, true) : undefined;
  const visit = (e: CadEntity, fn: Parameters<typeof visitEntityAnchors>[1]) => {
    if (e.type === 'insert') visitJamb?.(e, fn);
    else visitEntityAnchors(e, fn);
  };
  const resolve = (e: CadEntity, ref: DimensionAssocRef) => ref.pointRole === 'jamb'
    ? resolveJamb(nextDoc, e, ref) : resolveAnchorOnEntity(e, ref);

  // 1. Tight bounding box of all moved geometry anchors (before edit).
  const movedBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < movedGeom.length; i++) {
    visit(movedGeom[i].before, (pt) => addPointToBounds(movedBounds, pt));
  }
  if (!Number.isFinite(movedBounds.minX)) return [];
  const pad = POINT_TOL + 1e-2;
  const minX = movedBounds.minX - pad;
  const minY = movedBounds.minY - pad;
  const maxX = movedBounds.maxX + pad;
  const maxY = movedBounds.maxY + pad;

  // 2. Filter candidate dimensions to only those with an unlinked measurement point inside movedBounds.
  interface NearSlot {
    dimIdx: number;
    slot: UnlinkedDimSlot;
    point: Point2D;
  }
  const nearDims: typeof candidateDims = [];
  const nearDimGrid = new PointGrid<NearSlot>();
  for (let i = 0; i < candidateDims.length; i++) {
    const cd = candidateDims[i];
    let anyNear = false;
    for (let s = 0; s < cd.slots.length; s++) {
      const pt = cd.slots[s].point;
      if (pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY) {
        anyNear = true;
        break;
      }
    }
    if (!anyNear) continue;
    const idx = nearDims.length;
    nearDims.push(cd);
    for (let s = 0; s < cd.slots.length; s++) {
      const sl = cd.slots[s];
      if (sl.point.x >= minX && sl.point.x <= maxX && sl.point.y >= minY && sl.point.y <= maxY) {
        nearDimGrid.add(sl.point.x, sl.point.y, { dimIdx: idx, slot: sl.slot, point: sl.point });
      }
    }
  }
  if (nearDims.length === 0) return [];

  // 3. Probe moved geometry anchors against nearDimGrid to find which dimensions actually touched moved geometry.
  const hitDimIndices = new Set<number>();
  for (let i = 0; i < movedGeom.length; i++) {
    const { before, after } = movedGeom[i];
    visit(before, (pt, ref) => {
      nearDimGrid.forEachNear(pt.x, pt.y, (ns) => {
        if (hitDimIndices.has(ns.dimIdx)) return;
        if (dist(pt, ns.point) > POINT_TOL) return;
        const cd = nearDims[ns.dimIdx];
        const kind = cd.before.dimType;
        if (kind === 'radius' || kind === 'diameter' || kind === 'jogged') {
          // Verified by exact center+radius match in step 4.
          hitDimIndices.add(ns.dimIdx);
          return;
        }
        const afterPt = resolve(after, ref);
        if (!afterPt) return;
        if (dist(pt, afterPt) <= POINT_TOL) return;
        const afterDimPt = dimPointForSlot(cd.after, ns.slot);
        if (afterDimPt && dist(afterDimPt, afterPt) <= POINT_TOL) return;
        hitDimIndices.add(ns.dimIdx);
      });
    });
  }
  if (hitDimIndices.size === 0) return [];

  // 4. Build a small local index of ALL visible non-dimension entities in prevList ONLY at the cells occupied by
  //    hit dims' points, so ambiguity (moved + moved, or moved + unmoved) and whole-entity ownership stay O(N).
  const hitCellGrid = new PointGrid<true>();
  let needRadials = false;
  let needArcSpans = false;
  for (const idx of hitDimIndices) {
    const d = nearDims[idx].before;
    hitCellGrid.add(d.p1.x, d.p1.y, true);
    hitCellGrid.add(d.p2.x, d.p2.y, true);
    if (d.p3) hitCellGrid.add(d.p3.x, d.p3.y, true);
    if (d.dimType === 'radius' || d.dimType === 'diameter' || d.dimType === 'jogged') needRadials = true;
    if (d.dimType === 'arcLength') needArcSpans = true;
  }

  const movedAfterById = new Map<string, CadEntity>();
  for (let i = 0; i < movedGeom.length; i++) {
    movedAfterById.set(movedGeom[i].before.id, movedGeom[i].after);
  }

  const anchorGrid = new PointGrid<AnchorEntry>();
  const radialGrid = needRadials ? new PointGrid<RadialEntry>() : null;
  const arcSpanGrid = needArcSpans ? new PointGrid<ArcSpanEntry>() : null;

  for (let i = 0; i < prevList.length; i++) {
    const e = prevList[i];
    if (e.type === 'dimension' || !prevVisible(e)) continue;
    const afterE = movedAfterById.get(e.id);
    const isMoved = afterE !== undefined;
    visit(e, (pt, ref) => {
      if (!hitCellGrid.hasNear(pt.x, pt.y)) return;
      anchorGrid.add(pt.x, pt.y, {
        entityId: e.id,
        point: pt,
        ref,
        moved: isMoved,
        afterPoint: isMoved ? resolve(afterE, ref) : pt,
      });
    });
    if (radialGrid) {
      visitEntityRadials(e, afterE ?? e, isMoved, (entry) => {
        if (hitCellGrid.hasNear(entry.center.x, entry.center.y)) {
          radialGrid.add(entry.center.x, entry.center.y, entry);
        }
      });
    }
    if (arcSpanGrid) {
      visitEntityArcSpans(e, afterE ?? e, isMoved, (entry) => {
        if (hitCellGrid.hasNear(entry.center.x, entry.center.y)) {
          arcSpanGrid.add(entry.center.x, entry.center.y, entry);
        }
      });
    }
  }

  // 5. Evaluate each hit dimension for exact bindings or ambiguity.
  const matches: UnlinkedDimMatch[] = [];

  for (const idx of hitDimIndices) {
    const { before: dim, after: afterDim, slots } = nearDims[idx];

    if (dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged') {
      const dimRad = dist(dim.p1, dim.p2);
      const rTol = radTol(dimRad);
      const cands: Array<{ entry: RadialEntry; score: number }> = [];
      radialGrid?.forEachNear(dim.p1.x, dim.p1.y, (entry) => {
        const cErr = dist(dim.p1, entry.center);
        const rErr = Math.abs(dimRad - entry.radius);
        if (cErr <= POINT_TOL && rErr <= rTol) {
          cands.push({ entry, score: cErr + rErr });
        }
      });
      if (cands.length === 0) continue;
      let minScore = Infinity;
      for (const c of cands) if (c.score < minScore) minScore = c.score;
      const best = cands.filter((c) => c.score <= minScore + TIE_TOL);
      const movedBest = best.filter((c) => {
        if (!c.entry.moved || !c.entry.afterCenter || c.entry.afterRadius === undefined) return false;
        const centerChanged = dist(c.entry.center, c.entry.afterCenter) > POINT_TOL;
        const radiusChanged = Math.abs(c.entry.radius - c.entry.afterRadius) > POINT_TOL;
        if (!centerChanged && !radiusChanged) return false;
        // Skip if STRETCH already moved the dimension to match the new center & radius.
        const afterDimRad = dist(afterDim.p1, afterDim.p2);
        const alreadyFollowed =
          dist(afterDim.p1, c.entry.afterCenter) <= POINT_TOL &&
          Math.abs(afterDimRad - c.entry.afterRadius) <= radTol(c.entry.afterRadius);
        return !alreadyFollowed;
      });
      if (movedBest.length === 0) continue;
      if (best.length > 1) {
        matches.push({
          dimId: dim.id,
          dimType: dim.dimType,
          spaceId,
          missedPoints: [{ ...dim.p1 }],
          slots: ['assocRef1'],
          bindings: null,
          ambiguous: true,
        });
      } else {
        const win = movedBest[0].entry;
        const rimAngle = angleBetweenPoints(win.center, dim.p2) + win.angleDelta;
        const baseRef: DimensionAssocRef =
          win.vertexIndex !== undefined
            ? { entityId: win.entityId, pointRole: 'center', vertexIndex: win.vertexIndex }
            : { entityId: win.entityId, pointRole: 'center' };
        const rimRef: DimensionAssocRef =
          win.vertexIndex !== undefined
            ? { entityId: win.entityId, pointRole: 'rim', vertexIndex: win.vertexIndex, angle: rimAngle }
            : { entityId: win.entityId, pointRole: 'rim', angle: rimAngle };
        matches.push({
          dimId: dim.id,
          dimType: dim.dimType,
          spaceId,
          missedPoints: [{ ...dim.p1 }],
          slots: ['assocRef1'],
          bindings: [{ slot: 'assocRef1', ref: baseRef, rimRef }],
          ambiguous: false,
        });
      }
      continue;
    }

    if (dim.dimType === 'arcLength' && dim.p3) {
      const cands: Array<{ entry: ArcSpanEntry; score: number }> = [];
      arcSpanGrid?.forEachNear(dim.p1.x, dim.p1.y, (entry) => {
        const d1 = dist(dim.p1, entry.center);
        const d2 = dist(dim.p2, entry.start);
        const d3 = dist(dim.p3!, entry.end);
        const d2Swap = dist(dim.p2, entry.end);
        const d3Swap = dist(dim.p3!, entry.start);
        if (d1 <= POINT_TOL && ((d2 <= POINT_TOL && d3 <= POINT_TOL) || (d2Swap <= POINT_TOL && d3Swap <= POINT_TOL))) {
          cands.push({ entry, score: d1 + Math.min(d2 + d3, d2Swap + d3Swap) });
        }
      });
      if (cands.length === 0) continue;
      let minScore = Infinity;
      for (const c of cands) if (c.score < minScore) minScore = c.score;
      const best = cands.filter((c) => c.score <= minScore + TIE_TOL);
      const movedBest = best.filter((c) => {
        if (!c.entry.moved || !c.entry.afterCenter || !c.entry.afterStart || !c.entry.afterEnd) return false;
        const changed =
          dist(c.entry.center, c.entry.afterCenter) > POINT_TOL ||
          dist(c.entry.start, c.entry.afterStart) > POINT_TOL ||
          dist(c.entry.end, c.entry.afterEnd) > POINT_TOL;
        if (!changed) return false;
        const alreadyFollowed =
          dist(afterDim.p1, c.entry.afterCenter) <= POINT_TOL &&
          ((dist(afterDim.p2, c.entry.afterStart) <= POINT_TOL && dist(afterDim.p3!, c.entry.afterEnd) <= POINT_TOL) ||
            (dist(afterDim.p2, c.entry.afterEnd) <= POINT_TOL && dist(afterDim.p3!, c.entry.afterStart) <= POINT_TOL));
        return !alreadyFollowed;
      });
      if (movedBest.length === 0) continue;
      if (best.length > 1) {
        matches.push({
          dimId: dim.id,
          dimType: dim.dimType,
          spaceId,
          missedPoints: [{ ...dim.p1 }],
          slots: ['assocRef1', 'assocRef2', 'assocRef3'],
          bindings: null,
          ambiguous: true,
        });
      } else {
        const win = movedBest[0].entry;
        const v = win.vertexIndex !== undefined ? { vertexIndex: win.vertexIndex } : {};
        matches.push({
          dimId: dim.id,
          dimType: dim.dimType,
          spaceId,
          missedPoints: [{ ...dim.p1 }],
          slots: ['assocRef1', 'assocRef2', 'assocRef3'],
          bindings: [
            { slot: 'assocRef1', ref: { entityId: win.entityId, pointRole: 'center', ...v } },
            { slot: 'assocRef2', ref: { entityId: win.entityId, pointRole: 'start', ...v } },
            { slot: 'assocRef3', ref: { entityId: win.entityId, pointRole: 'end', ...v } },
          ],
          ambiguous: false,
        });
      }
      continue;
    }

    // Linear / aligned / angular / ordinate
    const collectAt = (pt: Point2D): Array<{ entry: AnchorEntry; d: number }> => {
      const list: Array<{ entry: AnchorEntry; d: number }> = [];
      anchorGrid.forEachNear(pt.x, pt.y, (entry) => {
        if (entry.ref.pointRole === 'jamb' && dim.dimType !== 'linear' && dim.dimType !== 'aligned') return;
        const d = dist(pt, entry.point);
        if (d <= POINT_TOL) list.push({ entry, d });
      });
      return list;
    };

    // Whole-entity ownership check for linear/aligned dims (e.g. a dimension measuring one edge of a multi-line outline).
    let wholeMovedOwner: { entityId: string; ref1: DimensionAssocRef; ref2: DimensionAssocRef } | null = null;
    if (dim.dimType === 'linear' || dim.dimType === 'aligned') {
      const c1 = collectAt(dim.p1);
      const c2 = collectAt(dim.p2);
      const byId1 = new Map<string, AnchorEntry>();
      for (const c of c1) if (!byId1.has(c.entry.entityId)) byId1.set(c.entry.entityId, c.entry);
      const commonUnmoved: string[] = [];
      const commonMoved: Array<{ entityId: string; a1: AnchorEntry; a2: AnchorEntry }> = [];
      const seenCommon = new Set<string>();
      for (const c of c2) {
        const a1 = byId1.get(c.entry.entityId);
        if (!a1 || seenCommon.has(c.entry.entityId)) continue;
        seenCommon.add(c.entry.entityId);
        if (!a1.moved) commonUnmoved.push(c.entry.entityId);
        else commonMoved.push({ entityId: c.entry.entityId, a1, a2: c.entry });
      }
      // If a single unmoved entity owns both endpoints of the dimension, this dim measures that unmoved object.
      if (commonUnmoved.length > 0 && commonMoved.length === 0) continue;
      if (commonMoved.length === 1 && commonUnmoved.length === 0) {
        const cm = commonMoved[0];
        wholeMovedOwner = { entityId: cm.entityId, ref1: cm.a1.ref, ref2: cm.a2.ref };
      }
    }

    const slotBindings: UnlinkedDimSlotBinding[] = [];
    const missedPoints: Point2D[] = [];
    const affectedSlots: UnlinkedDimSlot[] = [];
    let isAmbiguous = false;

    for (const sl of slots) {
      const cands = collectAt(sl.point);
      if (cands.length === 0) continue;
      let minD = Infinity;
      for (const c of cands) if (c.d < minD) minD = c.d;
      const best = cands.filter((c) => c.d <= minD + TIE_TOL);
      const movedBest = best.filter((c) => {
        if (!c.entry.moved || !c.entry.afterPoint) return false;
        if (dist(c.entry.point, c.entry.afterPoint) <= POINT_TOL) return false;
        const afterDimPt = dimPointForSlot(afterDim, sl.slot);
        return !afterDimPt || dist(afterDimPt, c.entry.afterPoint) > POINT_TOL;
      });
      if (movedBest.length === 0) continue;

      missedPoints.push({ ...sl.point });
      affectedSlots.push(sl.slot);

      if (wholeMovedOwner) {
        const ownerHit = movedBest.find((c) => c.entry.entityId === wholeMovedOwner!.entityId);
        if (ownerHit) {
          slotBindings.push({
            slot: sl.slot,
            ref: sl.slot === 'assocRef1' ? wholeMovedOwner.ref1 : wholeMovedOwner.ref2,
          });
          continue;
        }
      }

      if (best.length > 1) {
        isAmbiguous = true;
      } else {
        slotBindings.push({ slot: sl.slot, ref: movedBest[0].entry.ref });
      }
    }

    if (affectedSlots.length === 0) continue;
    matches.push({
      dimId: dim.id,
      dimType: dim.dimType,
      spaceId,
      missedPoints,
      slots: affectedSlots,
      bindings: isAmbiguous ? null : slotBindings,
      ambiguous: isAmbiguous,
    });
  }

  return matches;
}

/**
 * Inspect `prevDoc` → `nextDoc` after MOVE / STRETCH / ROTATE / SCALE and report any unlinked, unlocked, visible
 * measured dimensions whose measurement point lay precisely on moved geometry and did not follow.
 */
export function detectUnlinkedDimensionsAfterEdit(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  cmd: UnlinkedDimEditCmd,
): UnlinkedDimEditAnalysis | null {
  if (prevDoc === nextDoc) return null;
  const entries: UnlinkedDimMatch[] = [];

  if (prevDoc.entities !== nextDoc.entities) {
    entries.push(...detectInSpace(prevDoc, nextDoc, prevDoc.entities, nextDoc.entities, 'model', cmd));
  }

  if (prevDoc.layouts !== nextDoc.layouts && prevDoc.layouts.length > 0) {
    for (let i = 0; i < nextDoc.layouts.length; i++) {
      const nextL = nextDoc.layouts[i];
      const prevL = prevDoc.layouts[i]?.id === nextL.id
        ? prevDoc.layouts[i]
        : prevDoc.layouts.find((l) => l.id === nextL.id);
      if (!prevL || !prevL.paperEntities || !nextL.paperEntities) continue;
      if (prevL.paperEntities === nextL.paperEntities) continue;
      entries.push(...detectInSpace(prevDoc, nextDoc, prevL.paperEntities, nextL.paperEntities, nextL.id, cmd));
    }
  }

  if (entries.length === 0) return null;
  let ambiguousCount = 0;
  const dimIds: string[] = [];
  for (const e of entries) {
    dimIds.push(e.dimId);
    if (e.ambiguous) ambiguousCount++;
  }
  return {
    cmd,
    entries,
    dimIds,
    unambiguousCount: entries.length - ambiguousCount,
    ambiguousCount,
  };
}

function pointHitsSpaceGeometry(
  doc: CadDocument,
  entities: readonly CadEntity[],
  dim: DimensionEntity,
  slot: UnlinkedDimSlot,
): boolean {
  if (dim.dimType === 'radius' || dim.dimType === 'diameter' || dim.dimType === 'jogged') {
    const dimRad = dist(dim.p1, dim.p2);
    const rTol = radTol(dimRad);
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (e.type === 'dimension' || !isEntityVisible(e, doc)) continue;
      let hit = false;
      visitEntityRadials(e, e, false, (r) => {
        if (!hit && dist(dim.p1, r.center) <= POINT_TOL && Math.abs(dimRad - r.radius) <= rTol) hit = true;
      });
      if (hit) return true;
    }
    return false;
  }

  const pt = dimPointForSlot(dim, slot);
  if (!pt) return true;
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type === 'dimension' || !isEntityVisible(e, doc)) continue;
    if (e.type === 'insert') {
      if (dist(pt, e.position) <= POINT_TOL) return true;
      continue;
    }
    let hit = false;
    visitEntityAnchors(e, (anchorPt) => {
      if (!hit && dist(pt, anchorPt) <= POINT_TOL) hit = true;
    });
    if (hit) return true;
  }
  return false;
}

/**
 * Called at the end of a MOVE / STRETCH / ROTATE / SCALE `docPatch`: records left-behind unlinked dimensions for
 * the Pre-Export / PDF check and attaches this edit's analysis for the result banner. Zero allocations when no
 * unlinked dimensions were affected and none were previously tracked.
 */
export function trackUnlinkedDimensionsInPatch(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  cmd: UnlinkedDimEditCmd,
): CadDocument {
  const prevTracked = (prevDoc as TrackedDoc)[LEFT_BEHIND_DIMS_SYM];
  const analysis = detectUnlinkedDimensionsAfterEdit(prevDoc, nextDoc, cmd);
  if (!analysis && (!prevTracked || prevTracked.size === 0)) {
    return (nextDoc as TrackedDoc)[LAST_UNLINKED_EDIT_SYM]
      ? clearLastUnlinkedDimEdit(nextDoc)
      : nextDoc;
  }

  const nextMap = new Map<string, LeftBehindRecord>(prevTracked ?? []);
  if (analysis) {
    for (const entry of analysis.entries) {
      const existing = nextMap.get(entry.dimId);
      const mergedSlots = existing
        ? Array.from(new Set([...existing.slots, ...entry.slots]))
        : entry.slots;
      nextMap.set(entry.dimId, { spaceId: entry.spaceId, dimType: entry.dimType, slots: mergedSlots });
    }
  }

  const out: TrackedDoc = { ...nextDoc };
  if (nextMap.size > 0) out[LEFT_BEHIND_DIMS_SYM] = nextMap;
  else delete out[LEFT_BEHIND_DIMS_SYM];
  if (analysis) out[LAST_UNLINKED_EDIT_SYM] = analysis;
  else delete out[LAST_UNLINKED_EDIT_SYM];
  return out;
}

export function getLastUnlinkedDimEdit(doc: CadDocument): UnlinkedDimEditAnalysis | undefined {
  return (doc as TrackedDoc)[LAST_UNLINKED_EDIT_SYM];
}

export function clearLastUnlinkedDimEdit(doc: CadDocument): CadDocument {
  if (!(doc as TrackedDoc)[LAST_UNLINKED_EDIT_SYM]) return doc;
  const out: TrackedDoc = { ...doc };
  delete out[LAST_UNLINKED_EDIT_SYM];
  return out;
}

/**
 * Apply the user-requested "Link dimensions" action using Desk2D's existing `assocRef1/2/3` fields,
 * then sync associative dimensions so values immediately reflect the moved geometry.
 */
export function applyUnlinkedDimensionLinks(
  doc: CadDocument,
  analysis: UnlinkedDimEditAnalysis,
  syncDims?: (d: CadDocument) => CadDocument,
): ApplyUnlinkedLinksResult {
  const linkedIds: string[] = [];
  const ambiguousIds: string[] = [];
  const skippedIds: string[] = [];

  const bySpace = new Map<string, UnlinkedDimMatch[]>();
  for (const entry of analysis.entries) {
    if (entry.ambiguous || !entry.bindings || entry.bindings.length === 0) {
      ambiguousIds.push(entry.dimId);
      continue;
    }
    const list = bySpace.get(entry.spaceId) ?? [];
    list.push(entry);
    bySpace.set(entry.spaceId, list);
  }

  const linkInList = (list: CadEntity[], matches: readonly UnlinkedDimMatch[]): CadEntity[] => {
    const entityIds = new Set(list.map((e) => e.id));
    const matchByDimId = new Map(matches.map((m) => [m.dimId, m]));
    let next: CadEntity[] | null = null;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.type !== 'dimension') continue;
      const m = matchByDimId.get(e.id);
      if (!m || !m.bindings) continue;
      if (isEntityLocked(e, doc) || !isEntityVisible(e, doc) || isManualNonMeasurementOverride(e.textOverride)) {
        skippedIds.push(e.id);
        continue;
      }
      // Verify all target geometry still exists in this space and slots are still unlinked.
      const valid = m.bindings.every((b) => entityIds.has(b.ref.entityId) && !e[b.slot]);
      if (!valid) {
        skippedIds.push(e.id);
        continue;
      }
      const patched: DimensionEntity = { ...e };
      for (const b of m.bindings) {
        patched[b.slot] = { ...b.ref };
        if (b.rimRef) patched.assocRef2 = { ...b.rimRef };
      }
      next ??= list.slice();
      next[i] = patched;
      linkedIds.push(e.id);
    }
    return next ?? list;
  };

  let entities = doc.entities;
  const modelMatches = bySpace.get('model');
  if (modelMatches?.length) entities = linkInList(entities, modelMatches);

  let layouts = doc.layouts;
  for (let i = 0; i < layouts.length; i++) {
    const l = layouts[i];
    const lm = bySpace.get(l.id);
    if (!lm?.length || !l.paperEntities?.length) continue;
    const nextPaper = linkInList(l.paperEntities, lm);
    if (nextPaper !== l.paperEntities) {
      if (layouts === doc.layouts) layouts = layouts.slice();
      layouts[i] = { ...l, paperEntities: nextPaper };
    }
  }

  if (linkedIds.length === 0) {
    return { doc, linkedIds, ambiguousIds, skippedIds };
  }

  let out: TrackedDoc = { ...doc, entities, layouts };
  // Remove linked dimensions from left-behind tracking.
  const prevTracked = (doc as TrackedDoc)[LEFT_BEHIND_DIMS_SYM];
  if (prevTracked?.size) {
    const linkedSet = new Set(linkedIds);
    const remaining = new Map<string, LeftBehindRecord>();
    for (const [k, v] of prevTracked) {
      if (!linkedSet.has(k)) remaining.set(k, v);
    }
    if (remaining.size > 0) out[LEFT_BEHIND_DIMS_SYM] = remaining;
    else delete out[LEFT_BEHIND_DIMS_SYM];
  }
  delete out[LAST_UNLINKED_EDIT_SYM];

  if (syncDims) {
    const synced = syncDims(out) as TrackedDoc;
    if (out[LEFT_BEHIND_DIMS_SYM] && !synced[LEFT_BEHIND_DIMS_SYM]) {
      synced[LEFT_BEHIND_DIMS_SYM] = out[LEFT_BEHIND_DIMS_SYM];
    }
    out = synced;
  }

  return { doc: out, linkedIds, ambiguousIds, skippedIds };
}

/**
 * For Pre-Export / PDF Check: returns unlinked dimensions left behind by an edit in this session whose tracked
 * measurement point(s) STILL do not hit any visible geometry. Untouched received drawings always return empty.
 */
export function findLeftBehindDimensions(doc: CadDocument): { entityIds: string[]; points: Point2D[] } {
  const tracked = (doc as TrackedDoc)[LEFT_BEHIND_DIMS_SYM];
  if (!tracked || tracked.size === 0) return { entityIds: [], points: [] };

  const entityIds: string[] = [];
  const points: Point2D[] = [];

  for (const [dimId, rec] of tracked) {
    const spaceEntities = rec.spaceId === 'model'
      ? doc.entities
      : doc.layouts.find((l) => l.id === rec.spaceId)?.paperEntities;
    if (!spaceEntities) continue;
    const dim = spaceEntities.find((e): e is DimensionEntity => e.type === 'dimension' && e.id === dimId);
    if (!dim || !isEntityVisible(dim, doc) || isManualNonMeasurementOverride(dim.textOverride)) continue;

    let anyStillMissing = false;
    for (const slot of rec.slots) {
      if (dim[slot]) continue; // already linked now
      if (!pointHitsSpaceGeometry(doc, spaceEntities, dim, slot)) {
        anyStillMissing = true;
        const pt = dimPointForSlot(dim, slot);
        if (pt) points.push({ ...pt });
      }
    }
    if (anyStillMissing) entityIds.push(dim.id);
  }

  return { entityIds, points };
}

// ---------- Per-tab banner suppression so consecutive moves do not spam the same notice ----------

export function shouldShowUnlinkedDimBanner(suppressedTabs: ReadonlySet<string>, tabId: string): boolean {
  return !suppressedTabs.has(tabId);
}

export function markUnlinkedDimBannerSuppressed(suppressedTabs: Set<string>, tabId: string): void {
  suppressedTabs.add(tabId);
}

export function clearUnlinkedDimBannerSuppression(suppressedTabs: Set<string>, tabId: string): void {
  suppressedTabs.delete(tabId);
}

// ---------- Localized short messages (all 13 languages via UI catalog) ----------

export function unlinkedDimsBannerText(count: number, lang: AppLanguage): string {
  return count === 1
    ? trUi('1 dimension did not follow.', lang)
    : trFmt('{count} dimensions did not follow.', { count }, lang);
}

export function linkDimensionsActionLabel(lang: AppLanguage): string {
  return trUi('Link dimensions', lang);
}

export function unlinkedDimsLinkedText(linked: number, ambiguous: number, lang: AppLanguage): string {
  if (linked > 0 && ambiguous === 0) {
    return linked === 1
      ? trUi('Linked 1 dimension.', lang)
      : trFmt('Linked {count} dimensions.', { count: linked }, lang);
  }
  if (linked > 0 && ambiguous > 0) {
    return trFmt('Linked {linked}, skipped {ambiguous} (more than one object matched).', { linked, ambiguous }, lang);
  }
  if (ambiguous > 0) {
    return ambiguous === 1
      ? trUi('Could not link 1 dimension: more than one object matched the same point.', lang)
      : trFmt('Could not link {count} dimensions: more than one object matched the same point.', { count: ambiguous }, lang);
  }
  return trUi('No dimensions needed linking.', lang);
}

export function unlinkedDimsLinkedHistoryLine(cmd: UnlinkedDimEditCmd, linked: number, ambiguous: number): string {
  if (linked > 0 && ambiguous === 0) {
    return historyLineCount(linked, '{cmd}: Linked 1 dimension.', '{cmd}: Linked {count} dimensions.', { cmd });
  }
  if (linked > 0 && ambiguous > 0) {
    return historyLine('{cmd}: Linked {linked}, skipped {ambiguous} (more than one object matched).', { cmd, linked, ambiguous });
  }
  if (ambiguous > 0) {
    return historyLineCount(
      ambiguous,
      '{cmd}: Could not link 1 dimension: more than one object matched the same point.',
      '{cmd}: Could not link {count} dimensions: more than one object matched the same point.',
      { cmd },
    );
  }
  return historyLine('{cmd}: No dimensions needed linking.', { cmd });
}
