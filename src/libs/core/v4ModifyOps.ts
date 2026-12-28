import {
  angleBetweenPoints,
  angleOf,
  arcEndpoints,
  arcLength,
  arcSweepCCW,
  BBox,
  bboxContainsBBox,
  bboxExpand,
  bboxFromPoints,
  type BoundaryGap,
  type BoundaryGapPrimitive,
  buildArcSlotVertices,
  buildStraightSlotVertices,
  bulgeToArc,
  closestPointOnArc,
  closestPointOnSegment,
  CurvePrimitive,
  decomposePolyline,
  dist,
  distPointToSegment,
  EPS,
  filterHatchLoopsByIslandMode,
  findBoundaryGaps,
  findBoundaryLeakPoints,
  fitArcsToMicroSegments,
  interiorPointOfPolygon,
  intersectInfiniteLines,
  intersectSegments,
  isAngleOnArc,
  midpointLineEndpoints,
  normalizeAngleSigned,
  offsetLineSymmetricGeom,
  offsetPolylineSigned,
  offsetVertexChain,
  Point2D,
  pointInPolygon,
  polarPoint,
  polygonArea,
  polylineSignedArea,
  PolylineVertex,
  pt,
  sampleArc,
  sampleBulgeLoopForFill,
  sampleEllipse,
  samplePolyline,
  simplifyPolylineDP,
  sub,
  traceEnclosedFacesWithGapTolerance,
  TWO_PI,
} from '@geom/index';
import {
  ArcEntity,
  AssociativeArrayMeta,
  CadDocument,
  CadEntity,
  EntityType,
  FilletMemoryMeta,
  InsertEntity,
  LineEntity,
  ParametricConstraint,
  PolylineEntity,
} from './types';
import {
  boundaryCandidateEntities,
  cloneEntity,
  collectBoundaryPrimitives,
  collectTracedIslandLoops,
  createId,
  detectEnclosedLoops,
  entityBBox,
  entityToPrimitives,
  extractClosedLoop,
  joinEntities,
  recordReplacementSources,
  makeBaseProps,
  sampleSplineEntity,
  sourceIdsForTracedFace,
  stretchEntityMulti,
  tagTracedLoopSourceIds,
  translateEntity,
} from './entityOps';
import {
  chamferTwoLines,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  filletTwoLines,
  overkillDocument,
  polylineGeometryKey,
} from './modifyOps';
import { isEntityLocked, isEntityVisible } from './colors';
import { isDrawingNoteLayer, tokenizeCadName } from './cutLayerNames';
import { layerWordsOf } from './layerNameWords';
import {
  filletMemoryLockedSplit,
  isArcTangentToCornerLines,
  resolveValidFilletMemory,
  stripFilletMemory,
} from './filletMemory';
import type { LockedSplit } from './lockedLayers';
import { flattenDocument2D } from './expressTools';
import { withLostDimensionValue } from './dimensionLostValue';

export type SymmetricOffsetStatus = 'ok' | 'partial' | 'self-intersecting' | 'no-room' | 'unsupported';

export interface SymmetricOffsetResult {
  status: SymmetricOffsetStatus;
  entities: CadEntity[];
  /** When `status === 'partial'`, indicates which side could not be offset at this distance. */
  omittedSide?: 'inward' | 'one';
  /** Count the pieces on the split side before combining the two results. */
  split?: { side: 'inward' | 'outward' | 'one' | 'both'; parts: number };
}

/**
 * FR-001: Detailed symmetric two-sided offset of a line, polyline, or circle with optional closed end caps
 * (`'none' | 'line' | 'arc'`). Never silently drops a side: reports `status: 'partial'` and `omittedSide`
 * whenever only one side has room.
 */
export function offsetEntitySymmetricDetailed(
  ent: CadEntity,
  distance: number,
  closeEnds: 'none' | 'line' | 'arc',
  doc: CadDocument,
): SymmetricOffsetResult {
  if (!(distance > 1e-9)) return { status: 'unsupported', entities: [] };
  const base = makeBaseProps(doc);

  if (ent.type === 'line') {
    const geom = offsetLineSymmetricGeom(ent.p1, ent.p2, distance, closeEnds);
    if (!geom) return { status: 'unsupported', entities: [] };
    if (closeEnds !== 'none' && geom.closedPolyline) {
      return {
        status: 'ok',
        entities: [
          {
            ...base,
            layer: ent.layer,
            color: ent.color,
            linetype: ent.linetype,
            lineweight: ent.lineweight,
            ltscale: ent.ltscale,
            id: createId(),
            type: 'polyline',
            vertices: geom.closedPolyline,
            closed: true,
          },
        ],
      };
    }
    const cleanLine = stripFilletMemory(ent);
    return {
      status: 'ok',
      entities: [
        { ...cleanLine, id: createId(), p1: geom.sideA[0], p2: geom.sideA[1] },
        { ...cleanLine, id: createId(), p1: geom.sideB[0], p2: geom.sideB[1] },
      ],
    };
  }

  if (ent.type === 'polyline' && ent.vertices.length >= 2) {
    const leftRes = offsetPolylineSigned(ent.vertices, ent.closed, distance);
    if (leftRes.status === 'self-intersecting') return { status: 'self-intersecting', entities: [] };
    const rightRes = offsetPolylineSigned(ent.vertices, ent.closed, -distance);
    if (rightRes.status === 'self-intersecting') return { status: 'self-intersecting', entities: [] };

    const leftOk = leftRes.status === 'ok' && leftRes.polylines.length > 0;
    const rightOk = rightRes.status === 'ok' && rightRes.polylines.length > 0;
    if (!leftOk && !rightOk) {
      const noRoom = leftRes.status === 'no-room' || rightRes.status === 'no-room';
      return { status: noRoom ? 'no-room' : 'unsupported', entities: [] };
    }

    if (!ent.closed && closeEnds !== 'none' && leftOk && rightOk) {
      const capBulge = closeEnds === 'arc' ? -1 : 0;
      const leftOpen = leftRes.polylines.length === 1 && !leftRes.polylines[0].closed ? leftRes.polylines[0].vertices : null;
      const rightOpen = rightRes.polylines.length === 1 && !rightRes.polylines[0].closed ? rightRes.polylines[0].vertices : null;
      if (leftOpen && rightOpen) {
        const verts: PolylineVertex[] = leftOpen.map((v, i) => ({
          x: v.x,
          y: v.y,
          bulge: i === leftOpen.length - 1 ? capBulge : (v.bulge ?? 0),
        }));
        for (let i = rightOpen.length - 1; i >= 0; i--) {
          verts.push({
            x: rightOpen[i].x,
            y: rightOpen[i].y,
            bulge: i === 0 ? capBulge : -(rightOpen[i - 1].bulge ?? 0),
          });
        }
        return {
          status: 'ok',
          entities: [
            {
              ...base,
              layer: ent.layer,
              color: ent.color,
              linetype: ent.linetype,
              lineweight: ent.lineweight,
              ltscale: ent.ltscale,
              id: createId(),
              type: 'polyline',
              vertices: verts,
              closed: true,
            },
          ],
        };
      }
    }

    const out: CadEntity[] = [];
    for (const part of [...leftRes.polylines, ...rightRes.polylines]) {
      out.push({
        ...ent,
        id: createId(),
        vertices: part.vertices,
        closed: part.closed,
      });
    }
    if (leftOk && rightOk) {
      const left = leftRes.polylines.length;
      const right = rightRes.polylines.length;
      if (left > 1 || right > 1) {
        if (left > 1 && right > 1) return { status: 'ok', entities: out, split: { side: 'both', parts: out.length } };
        const parts = Math.max(left, right);
        if (!ent.closed) return { status: 'ok', entities: out, split: { side: 'one', parts } };
        const inward = polylineSignedArea(ent.vertices, true) >= 0 ? left : right;
        return { status: 'ok', entities: out, split: { side: inward > 1 ? 'inward' : 'outward', parts } };
      }
      return { status: 'ok', entities: out };
    }
    let omittedSide: 'inward' | 'one' = 'one';
    if (ent.closed) {
      const origArea = polylineSignedArea(ent.vertices, true);
      const inwardOk = origArea >= 0 ? leftOk : rightOk;
      if (!inwardOk) omittedSide = 'inward';
    }
    return { status: 'partial', entities: out, omittedSide };
  }

  if (ent.type === 'circle') {
    const out: CadEntity[] = [
      { ...ent, id: createId(), radius: ent.radius + distance },
    ];
    if (ent.radius - distance > 1e-6) {
      out.push({ ...ent, id: createId(), radius: ent.radius - distance });
      return { status: 'ok', entities: out };
    }
    return { status: 'partial', entities: out, omittedSide: 'inward' };
  }

  return { status: 'unsupported', entities: [] };
}

/**
 * FR-001: Symmetric two-sided offset of a line or polyline with optional closed end caps ('none' | 'line' | 'arc').
 */
export function offsetEntitySymmetric(
  ent: CadEntity,
  distance: number,
  closeEnds: 'none' | 'line' | 'arc',
  doc: CadDocument,
): CadEntity[] {
  return offsetEntitySymmetricDetailed(ent, distance, closeEnds, doc).entities;
}

/**
 * FR-002: Create a line drawn symmetrically outward from its midpoint.
 */
export function createMidpointLineEntity(center: Point2D, halfEnd: Point2D, doc: CadDocument): LineEntity | null {
  if (dist(center, halfEnd) < 1e-9) return null;
  const { p1, p2 } = midpointLineEndpoints(center, halfEnd);
  return {
    ...makeBaseProps(doc),
    type: 'line',
    p1,
    p2,
  };
}

/**
 * FR-004: Create a parametric straight or arc slot polyline entity.
 */
export function createSlotEntity(
  params:
    | { kind: 'straight'; center1: Point2D; center2: Point2D; width: number }
    | { kind: 'arc'; arcCenter: Point2D; midRadius: number; startAngle: number; endAngle: number; width: number },
  doc: CadDocument,
): PolylineEntity | null {
  if (params.kind === 'straight') {
    const vertices = buildStraightSlotVertices(params.center1, params.center2, params.width);
    if (!vertices) return null;
    return {
      ...makeBaseProps(doc),
      type: 'polyline',
      vertices,
      closed: true,
      slotMeta: {
        kind: 'straight',
        center1: { ...params.center1 },
        center2: { ...params.center2 },
        width: params.width,
      },
    };
  }
  const vertices = buildArcSlotVertices(
    params.arcCenter,
    params.midRadius,
    params.startAngle,
    params.endAngle,
    params.width,
  );
  if (!vertices) return null;
  const c1 = pt(
    params.arcCenter.x + params.midRadius * Math.cos(params.startAngle),
    params.arcCenter.y + params.midRadius * Math.sin(params.startAngle),
  );
  const c2 = pt(
    params.arcCenter.x + params.midRadius * Math.cos(params.endAngle),
    params.arcCenter.y + params.midRadius * Math.sin(params.endAngle),
  );
  return {
    ...makeBaseProps(doc),
    type: 'polyline',
    vertices,
    closed: true,
    slotMeta: {
      kind: 'arc',
      center1: c1,
      center2: c2,
      width: params.width,
      arcCenter: { ...params.arcCenter },
    },
  };
}

/**
 * FR-004: Equalize width across multiple slot polylines in a document.
 */
export function equalizeSlotEntities(
  doc: CadDocument,
  slotIds: readonly string[],
  targetWidth: number,
): { doc: CadDocument; updatedCount: number } {
  if (!(targetWidth > 1e-6)) return { doc, updatedCount: 0 };
  const idSet = new Set(slotIds);
  let updatedCount = 0;
  const entities = doc.entities.map((e) => {
    if (e.type !== 'polyline' || !e.slotMeta || !idSet.has(e.id)) return e;
    const meta = e.slotMeta;
    let newVerts: PolylineVertex[] | null = null;
    if (meta.kind === 'straight') {
      newVerts = buildStraightSlotVertices(meta.center1, meta.center2, targetWidth);
    } else if (meta.arcCenter) {
      const midR = dist(meta.arcCenter, meta.center1);
      const a1 = angleBetweenPoints(meta.arcCenter, meta.center1);
      const a2 = angleBetweenPoints(meta.arcCenter, meta.center2);
      newVerts = buildArcSlotVertices(meta.arcCenter, midR, a1, a2, targetWidth);
    }
    if (!newVerts) return e;
    updatedCount++;
    return {
      ...e,
      vertices: newVerts,
      slotMeta: { ...meta, width: targetWidth },
    };
  });
  return { doc: { ...doc, entities }, updatedCount };
}

/**
 * FR-005: Strictly enforce pure 2D (Z=0) on a document and report any stray Z coordinates removed.
 */
export function enforcePure2DDocument(doc: CadDocument): { doc: CadDocument; zValuesFound: number; report: string } {
  let zValuesFound = 0;
  const scan = (obj: unknown): void => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) scan(item);
      return;
    }
    const rec = obj as Record<string, unknown>;
    if ('z' in rec && typeof rec.z === 'number' && Math.abs(rec.z) > 1e-9) {
      zValuesFound++;
    }
    for (const v of Object.values(rec)) {
      if (v && typeof v === 'object') scan(v);
    }
  };
  for (const e of doc.entities) scan(e);
  for (const b of Object.values(doc.blocks ?? {})) scan(b.entities);
  const flatDoc = flattenDocument2D(doc);
  const enforced = { ...flatDoc, settings: { ...flatDoc.settings, enforcePure2D: true } };
  const report =
    zValuesFound > 0
      ? `Pure 2D (Z=0) enforced: flattened ${zValuesFound} non-zero Z coordinate(s).`
      : 'Pure 2D (Z=0) verified: zero 3D drift detected.';
  return { doc: enforced, zValuesFound, report };
}

/**
 * FR-006: Smart FILLET between two lines that remembers the original intersection corner.
 */
export function smartFilletTwoLines(
  l1: LineEntity,
  l2: LineEntity,
  radius: number,
  click1: Point2D,
  click2: Point2D,
  _doc?: CadDocument,
): { line1: LineEntity; line2: LineEntity; arc?: ArcEntity } | null {
  const hit = intersectInfiniteLines(l1.p1, l1.p2, l2.p1, l2.p2);
  const corner = hit?.point ?? null;
  const res = filletTwoLines(l1, l2, radius, click1, click2);
  if (!res) return null;
  const line1: LineEntity = { ...res.updated1, id: l1.id };
  const line2: LineEntity = { ...res.updated2, id: l2.id };
  let arc: ArcEntity | undefined = res.arc ?? undefined;
  if (arc && corner) {
    const line1End: 0 | 1 = dist(line1.p1, corner) <= dist(line1.p2, corner) ? 0 : 1;
    const line2End: 0 | 1 = dist(line2.p1, corner) <= dist(line2.p2, corner) ? 0 : 1;
    const mem: FilletMemoryMeta = {
      kind: 'fillet',
      line1Id: line1.id,
      line2Id: line2.id,
      corner: { ...corner },
      line1End,
      line2End,
      value1: radius,
    };
    arc = { ...arc, filletMemory: mem };
  }
  return { line1, line2, arc };
}

/**
 * FILLET R=0 on a corner that is already rounded (AutoCAD convention): finds the old fillet arcs between two
 * loose lines so they can be removed when the lines are extended to their sharp corner.
 * - By geometry: an arc that starts at the end of one line and finishes at the end of the other — the ends
 *   nearest the corner — and is tangent to both. This also finds imported fillets without memory.
 * - By memory: an arc that FILLET made between exactly these two lines at this corner (filletMemory), also
 *   when a later FILLET with another radius left it behind.
 * A fillet whose lines were moved to another corner is left alone. `canRemove` lets the caller skip locked or
 * anchored arcs.
 */
export function findCornerFilletArcs(
  doc: CadDocument,
  l1: LineEntity,
  l2: LineEntity,
  canRemove: (arc: ArcEntity) => boolean = () => true,
): ArcEntity[] {
  const hit = intersectInfiniteLines(l1.p1, l1.p2, l2.p1, l2.p2);
  if (!hit) return [];
  const corner = hit.point;
  const nearEnd = (l: LineEntity) => (dist(l.p1, corner) <= dist(l.p2, corner) ? l.p1 : l.p2);
  const end1 = nearEnd(l1);
  const end2 = nearEnd(l2);
  const linesOpen = dist(end1, corner) > 1e-9 && dist(end2, corner) > 1e-9;
  const dir = (l: LineEntity) => {
    const len = dist(l.p1, l.p2);
    return len > 1e-12 ? { x: (l.p2.x - l.p1.x) / len, y: (l.p2.y - l.p1.y) / len } : null;
  };
  const d1 = dir(l1);
  const d2 = dir(l2);
  if (!d1 || !d2) return [];
  // Tangent at an arc end point = the radius there is perpendicular to the line.
  const tangentAt = (arc: { center: Point2D; radius: number }, p: Point2D, d: { x: number; y: number }) =>
    Math.abs(((p.x - arc.center.x) * d.x + (p.y - arc.center.y) * d.y) / arc.radius) <= 1e-4;
  const cornerTol = Math.max(1e-6, (dist(end1, corner) + dist(end2, corner)) * 1e-6);
  const found: ArcEntity[] = [];
  for (const e of doc.entities) {
    if (e.type !== 'arc' || e.id === l1.id || e.id === l2.id || !(e.radius > 0)) continue;
    const mem = e.filletMemory;
    const remembered =
      mem?.kind === 'fillet' &&
      ((mem.line1Id === l1.id && mem.line2Id === l2.id) || (mem.line1Id === l2.id && mem.line2Id === l1.id)) &&
      dist(mem.corner, corner) <= cornerTol &&
      isArcTangentToCornerLines(e, l1, l2, corner);
    let joins = false;
    if (!remembered && linesOpen) {
      const tol = Math.max(1e-6, e.radius * 1e-6);
      const { start, end } = arcEndpoints(e);
      const forward = dist(start, end1) <= tol && dist(end, end2) <= tol;
      const backward = dist(start, end2) <= tol && dist(end, end1) <= tol;
      joins = (forward || backward) && tangentAt(e, end1, d1) && tangentAt(e, end2, d2);
    }
    if ((remembered || joins) && canRemove(e)) found.push(e);
  }
  return found;
}

/**
 * FILLET R=0 with a line and an arc: when the arc is the fillet of a corner between `line` and another line
 * (found by memory or by geometry, as in findCornerFilletArcs), returns that other line, so the corner can be
 * made sharp. Only lines with an end point on one of the arc's end points are candidates.
 */
export function findFilletArcOtherLine(doc: CadDocument, line: LineEntity, arc: ArcEntity): LineEntity | null {
  const { start, end } = arcEndpoints(arc);
  const tol = Math.max(1e-6, arc.radius * 1e-6);
  const touches = (p: Point2D) => dist(p, start) <= tol || dist(p, end) <= tol;
  if (!touches(line.p1) && !touches(line.p2)) return null;
  const validMem = resolveValidFilletMemory(doc, arc);
  const mem = validMem?.mem.kind === 'fillet' ? validMem.mem : null;
  const remembered = mem ? (mem.line1Id === line.id ? mem.line2Id : mem.line2Id === line.id ? mem.line1Id : null) : null;
  const candidates = doc.entities.filter(
    (e): e is LineEntity =>
      e.type === 'line' && e.id !== line.id && (e.id === remembered || touches(e.p1) || touches(e.p2)),
  );
  for (const other of candidates) {
    if (!intersectInfiniteLines(line.p1, line.p2, other.p1, other.p2)) continue;
    if (findCornerFilletArcs(doc, line, other).some((a) => a.id === arc.id)) return other;
  }
  return null;
}

/**
 * FR-006: Smart CHAMFER between two lines that remembers the original intersection corner.
 */
export function smartChamferTwoLines(
  l1: LineEntity,
  l2: LineEntity,
  d1: number,
  d2: number,
  click1: Point2D,
  click2: Point2D,
  _doc?: CadDocument,
): { line1: LineEntity; line2: LineEntity; chamferLine?: LineEntity } | null {
  const hit = intersectInfiniteLines(l1.p1, l1.p2, l2.p1, l2.p2);
  const corner = hit?.point ?? null;
  const res = chamferTwoLines(l1, l2, d1, d2, click1, click2);
  if (!res) return null;
  const line1: LineEntity = { ...res.updated1, id: l1.id };
  const line2: LineEntity = { ...res.updated2, id: l2.id };
  let chamferLine: LineEntity | undefined = res.chamfer ?? undefined;
  if (chamferLine && corner) {
    const line1End: 0 | 1 = dist(line1.p1, corner) <= dist(line1.p2, corner) ? 0 : 1;
    const line2End: 0 | 1 = dist(line2.p1, corner) <= dist(line2.p2, corner) ? 0 : 1;
    const mem: FilletMemoryMeta = {
      kind: 'chamfer',
      line1Id: line1.id,
      line2Id: line2.id,
      corner: { ...corner },
      line1End,
      line2End,
      value1: d1,
      value2: d2,
    };
    chamferLine = { ...chamferLine, filletMemory: mem };
  }
  return { line1, line2, chamferLine };
}

/**
 * FR-006: When a remembered fillet arc or chamfer line is deleted/restored, automatically extend
 * both source lines back to their original pre-fillet corner!
 */
export function restoreFilletOrChamferCorner(
  doc: CadDocument,
  filletEntityId: string,
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): {
  doc: CadDocument;
  restored: boolean;
  blockedByFix?: boolean;
  blockedByLock?: boolean;
  lockedSplit?: LockedSplit;
  invalidMemory?: boolean;
} {
  const target = doc.entities.find((e) => e.id === filletEntityId);
  if (!target || (target.type !== 'arc' && target.type !== 'line') || !target.filletMemory) {
    return { doc, restored: false };
  }
  const valid = resolveValidFilletMemory(doc, target);
  if (!valid) {
    return { doc, restored: false, invalidMemory: true };
  }
  const { mem, line1: origL1, line2: origL2 } = valid;
  const lockedSplit = filletMemoryLockedSplit(doc, target, origL1, origL2);
  if (lockedSplit.locked.length > 0) {
    return { doc, restored: false, blockedByLock: true, lockedSplit };
  }
  if (
    (doc.constraints ?? []).some(
      (c) =>
        c.kind === 'fix' &&
        (c.entityIds.includes(filletEntityId) || c.entityIds.includes(mem.line1Id) || c.entityIds.includes(mem.line2Id)),
    )
  ) {
    return { doc, restored: false, blockedByFix: true };
  }
  const nextL1: LineEntity =
    mem.line1End === 0 ? { ...origL1, p1: { ...mem.corner } } : { ...origL1, p2: { ...mem.corner } };
  const nextL2: LineEntity =
    mem.line2End === 0 ? { ...origL2, p1: { ...mem.corner } } : { ...origL2, p2: { ...mem.corner } };
  let prunedDoc = doc;
  prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, origL1, nextL1, resolveUnindexedPair);
  prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, origL2, nextL2, resolveUnindexedPair);
  const nextConstraints = prunedDoc.constraints
    ? prunedDoc.constraints.filter((c) => !c.entityIds.includes(filletEntityId))
    : undefined;
  const entities = prunedDoc.entities
    .filter((e) => e.id !== filletEntityId)
    .map((e) => {
      if (e.id === mem.line1Id) return nextL1;
      if (e.id === mem.line2Id) return nextL2;
      return e;
    });
  return {
    doc: {
      ...prunedDoc,
      entities,
      ...(nextConstraints !== undefined ? { constraints: nextConstraints } : {}),
    },
    restored: true,
  };
}

/**
 * FR-006: Dynamically update the radius of an existing remembered fillet arc in-place.
 */
export function updateSmartFilletRadius(
  doc: CadDocument,
  filletEntityId: string,
  newRadius: number,
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): {
  doc: CadDocument;
  updated: boolean;
  unchanged?: boolean;
  blockedByFix?: boolean;
  blockedByLock?: boolean;
  lockedSplit?: LockedSplit;
  invalidMemory?: boolean;
} {
  const target = doc.entities.find((e) => e.id === filletEntityId);
  if (!target || target.type !== 'arc' || !target.filletMemory || target.filletMemory.kind !== 'fillet') {
    return { doc, updated: false };
  }
  const valid = resolveValidFilletMemory(doc, target);
  if (!valid) {
    return { doc, updated: false, invalidMemory: true };
  }
  const { mem, line1: origL1, line2: origL2 } = valid;
  const lockedSplit = filletMemoryLockedSplit(doc, target, origL1, origL2);
  if (lockedSplit.locked.length > 0) {
    return { doc, updated: false, blockedByLock: true, lockedSplit };
  }
  if (
    (doc.constraints ?? []).some(
      (c) =>
        c.kind === 'fix' &&
        (c.entityIds.includes(filletEntityId) || c.entityIds.includes(mem.line1Id) || c.entityIds.includes(mem.line2Id)),
    )
  ) {
    return { doc, updated: false, blockedByFix: true };
  }
  const restoredL1: LineEntity =
    mem.line1End === 0 ? { ...origL1, p1: { ...mem.corner } } : { ...origL1, p2: { ...mem.corner } };
  const restoredL2: LineEntity =
    mem.line2End === 0 ? { ...origL2, p1: { ...mem.corner } } : { ...origL2, p2: { ...mem.corner } };
  const click1 = mem.line1End === 0 ? restoredL1.p2 : restoredL1.p1;
  const click2 = mem.line2End === 0 ? restoredL2.p2 : restoredL2.p1;
  const rebuilt = smartFilletTwoLines(restoredL1, restoredL2, newRadius, click1, click2, doc);
  if (!rebuilt) return { doc, updated: false };
  // Keep the arc's own layer, style, group and metadata; never move the arc to line1's layer.
  const nextArc: ArcEntity | null = rebuilt.arc
    ? {
        ...target,
        center: rebuilt.arc.center,
        radius: rebuilt.arc.radius,
        startAngle: rebuilt.arc.startAngle,
        endAngle: rebuilt.arc.endAngle,
        clockwise: rebuilt.arc.clockwise,
        filletMemory: rebuilt.arc.filletMemory,
      }
    : null;
  if (
    nextArc &&
    Math.abs(newRadius - target.radius) <= 1e-9 &&
    dist(nextArc.center, target.center) <= 1e-6 &&
    Math.abs(normalizeAngleSigned(nextArc.startAngle - target.startAngle)) <= 1e-6 &&
    Math.abs(normalizeAngleSigned(nextArc.endAngle - target.endAngle)) <= 1e-6 &&
    Boolean(nextArc.clockwise) === Boolean(target.clockwise) &&
    dist(origL1.p1, rebuilt.line1.p1) <= 1e-9 &&
    dist(origL1.p2, rebuilt.line1.p2) <= 1e-9 &&
    dist(origL2.p1, rebuilt.line2.p1) <= 1e-9 &&
    dist(origL2.p2, rebuilt.line2.p2) <= 1e-9
  ) {
    return { doc, updated: true, unchanged: true };
  }

  const origCons = doc.constraints ?? [];
  const hadCoincL1 = origCons.some(
    (c) => c.kind === 'coincident' && c.entityIds.includes(filletEntityId) && c.entityIds.includes(origL1.id),
  );
  const hadCoincL2 = origCons.some(
    (c) => c.kind === 'coincident' && c.entityIds.includes(filletEntityId) && c.entityIds.includes(origL2.id),
  );
  const hadTanL1 = origCons.some(
    (c) => c.kind === 'tangent' && c.entityIds.includes(filletEntityId) && c.entityIds.includes(origL1.id),
  );
  const hadTanL2 = origCons.some(
    (c) => c.kind === 'tangent' && c.entityIds.includes(filletEntityId) && c.entityIds.includes(origL2.id),
  );
  let prunedDoc = doc;
  prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, origL1, rebuilt.line1, resolveUnindexedPair);
  prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, origL2, rebuilt.line2, resolveUnindexedPair);
  if (nextArc) {
    prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, target, nextArc, resolveUnindexedPair);
  } else if (prunedDoc.constraints) {
    prunedDoc = {
      ...prunedDoc,
      constraints: prunedDoc.constraints.filter((c) => !c.entityIds.includes(filletEntityId)),
    };
  }
  const nextCons = prunedDoc.constraints ? prunedDoc.constraints.slice() : [];
  const hasPairKind = (kind: ParametricConstraint['kind'], idA: string, idB: string): boolean =>
    nextCons.some((c) => c.kind === kind && c.entityIds.includes(idA) && c.entityIds.includes(idB));
  if (nextArc && (hadCoincL1 || hadCoincL2 || hadTanL1 || hadTanL2)) {
    const a0 = pt(
      nextArc.center.x + nextArc.radius * Math.cos(nextArc.startAngle),
      nextArc.center.y + nextArc.radius * Math.sin(nextArc.startAngle),
    );
    const a1 = pt(
      nextArc.center.x + nextArc.radius * Math.cos(nextArc.endAngle),
      nextArc.center.y + nextArc.radius * Math.sin(nextArc.endAngle),
    );
    const tol = Math.min(1e-2, Math.max(1e-6, dist(a0, a1) * 0.45));
    const endDist = (ln: LineEntity, p: Point2D): { idx: number; d: number } => {
      const d0 = dist(ln.p1, p);
      const d1 = dist(ln.p2, p);
      return d0 <= d1 ? { idx: 0, d: d0 } : { idx: 1, d: d1 };
    };
    const m0_1 = endDist(rebuilt.line1, a0);
    const m1_2 = endDist(rebuilt.line2, a1);
    const m1_1 = endDist(rebuilt.line1, a1);
    const m0_2 = endDist(rebuilt.line2, a0);
    const useA = m0_1.d + m1_2.d <= m1_1.d + m0_2.d;
    const p1: [number, number] | null = useA
      ? m0_1.d <= tol
        ? [0, m0_1.idx]
        : null
      : m1_1.d <= tol
        ? [1, m1_1.idx]
        : null;
    const p2: [number, number] | null = useA
      ? m1_2.d <= tol
        ? [1, m1_2.idx]
        : null
      : m0_2.d <= tol
        ? [0, m0_2.idx]
        : null;
    if (hadCoincL1 && p1 && !hasPairKind('coincident', filletEntityId, rebuilt.line1.id)) {
      nextCons.push({
        id: createId(),
        category: 'geometric',
        kind: 'coincident',
        entityIds: [filletEntityId, rebuilt.line1.id],
        pointIndices: p1,
      });
    }
    if (hadCoincL2 && p2 && !hasPairKind('coincident', filletEntityId, rebuilt.line2.id)) {
      nextCons.push({
        id: createId(),
        category: 'geometric',
        kind: 'coincident',
        entityIds: [filletEntityId, rebuilt.line2.id],
        pointIndices: p2,
      });
    }
    if (hadTanL1 && !hasPairKind('tangent', filletEntityId, rebuilt.line1.id)) {
      nextCons.push({
        id: createId(),
        category: 'geometric',
        kind: 'tangent',
        entityIds: [filletEntityId, rebuilt.line1.id],
      });
    }
    if (hadTanL2 && !hasPairKind('tangent', filletEntityId, rebuilt.line2.id)) {
      nextCons.push({
        id: createId(),
        category: 'geometric',
        kind: 'tangent',
        entityIds: [filletEntityId, rebuilt.line2.id],
      });
    }
  }
  const entities = nextArc
    ? prunedDoc.entities.map((e) => {
        if (e.id === filletEntityId) return nextArc;
        if (e.id === origL1.id) return rebuilt.line1;
        if (e.id === origL2.id) return rebuilt.line2;
        return e;
      })
    : prunedDoc.entities
        .filter((e) => e.id !== filletEntityId)
        .map((e) => {
          if (e.id === origL1.id) return rebuilt.line1;
          if (e.id === origL2.id) return rebuilt.line2;
          return e;
        });
  return {
    doc: {
      ...prunedDoc,
      entities,
      ...(prunedDoc.constraints !== undefined ? { constraints: nextCons } : {}),
    },
    updated: true,
  };
}

/**
 * FR-007: Multi-window stretch (MSTRETCH) — stretches vertices inside ANY of the given crossing windows
 * in a single atomic pass so entities spanning multiple windows never double-move.
 */
export function multiWindowStretch(
  doc: CadDocument,
  windows: readonly BBox[],
  delta: Point2D,
): { doc: CadDocument; stretchedCount: number } {
  if (windows.length === 0) return { doc, stretchedCount: 0 };
  let stretchedCount = 0;

  const entities = doc.entities.map((ent) => {
    if (!isEntityVisible(ent, doc) || isEntityLocked(ent, doc)) return ent;
    const candidate = stretchEntityMulti(ent, windows, delta, doc);
    if (candidate !== ent) {
      stretchedCount++;
      return candidate;
    }
    return ent;
  });

  return { doc: { ...doc, entities }, stretchedCount };
}

// ============================================================================
// FR-009: Fast One-Shot Selection Filters (Rhino-inspired)
// ============================================================================

export function selectByLayer(doc: CadDocument, layerName: string): string[] {
  return doc.entities
    .filter((e) => isEntityVisible(e, doc) && e.layer.toLowerCase() === layerName.toLowerCase())
    .map((e) => e.id);
}

export function selectOpenCurves(doc: CadDocument): string[] {
  return doc.entities
    .filter((e) => {
      if (!isEntityVisible(e, doc)) return false;
      if (e.type === 'line' || e.type === 'arc') return true;
      if (e.type === 'polyline') {
        if (e.closed) return false;
        if (e.vertices.length >= 3 && dist(e.vertices[0], e.vertices[e.vertices.length - 1]) < 1e-4) return false;
        return true;
      }
      if (e.type === 'spline') return !e.closed;
      if (e.type === 'ellipse') {
        return e.startAngle !== undefined && e.endAngle !== undefined && Math.abs(e.endAngle - e.startAngle) < Math.PI * 2 - 1e-4;
      }
      return false;
    })
    .map((e) => e.id);
}

export function selectClosedCurves(doc: CadDocument): string[] {
  return doc.entities
    .filter((e) => {
      if (!isEntityVisible(e, doc)) return false;
      if (e.type === 'circle' || e.type === 'donut' || e.type === 'region' || e.type === 'hatch') return true;
      if (e.type === 'polyline') {
        return e.closed || (e.vertices.length >= 3 && dist(e.vertices[0], e.vertices[e.vertices.length - 1]) < 1e-4);
      }
      if (e.type === 'spline') return e.closed;
      if (e.type === 'ellipse') {
        return e.startAngle === undefined || e.endAngle === undefined || Math.abs(e.endAngle - e.startAngle) >= Math.PI * 2 - 1e-4;
      }
      return false;
    })
    .map((e) => e.id);
}

export function selectZeroLengthEntities(doc: CadDocument, tol = 1e-5): string[] {
  return doc.entities
    .filter((e) => {
      if (e.type === 'line') return dist(e.p1, e.p2) <= tol;
      if (e.type === 'circle' || e.type === 'arc') return e.radius <= tol;
      if (e.type === 'polyline') {
        if (e.vertices.length < 2) return true;
        let total = 0;
        for (let i = 0; i < e.vertices.length - 1; i++) total += dist(e.vertices[i], e.vertices[i + 1]);
        return total <= tol;
      }
      return false;
    })
    .map((e) => e.id);
}

export function selectDuplicateEntities(doc: CadDocument, tol = 1e-4, replacements?: Map<string, string>): string[] {
  const sig = (e: CadEntity): string | null => {
    const q = (n: number) => Math.round(n / tol);
    if (e.type === 'line') {
      const a = `${q(e.p1.x)},${q(e.p1.y)}`;
      const b = `${q(e.p2.x)},${q(e.p2.y)}`;
      return a <= b ? `L:${a}:${b}` : `L:${b}:${a}`;
    }
    if (e.type === 'circle') return `C:${q(e.center.x)},${q(e.center.y)}:${q(e.radius)}`;
    if (e.type === 'arc') {
      return `A:${q(e.center.x)},${q(e.center.y)}:${q(e.radius)}:${q(e.startAngle * 1000)}:${q(e.endAngle * 1000)}:${e.clockwise ? 1 : 0}`;
    }
    if (e.type === 'polyline') return polylineGeometryKey(e, tol);
    return null;
  };
  const seen = new Map<string, string>();
  const dups: string[] = [];
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    const s = sig(e);
    if (!s) continue;
    const first = seen.get(s);
    if (first !== undefined) {
      dups.push(e.id);
      replacements?.set(e.id, first);
    } else seen.set(s, e.id);
  }
  return dups;
}

export function selectByEntityType(doc: CadDocument, entityType: EntityType): string[] {
  return doc.entities.filter((e) => isEntityVisible(e, doc) && e.type === entityType).map((e) => e.id);
}

// ============================================================================
// FR-010: Geometry Doctor / Vector Cleanup for CNC & Laser
// ============================================================================

export interface GeometryDoctorOptions {
  gapTolerance?: number;
  removeZeroLength?: boolean;
  removeDuplicates?: boolean;
  healMicroGaps?: boolean;
  simplifyTolerance?: number;
  fitArcs?: boolean;
  autoFix?: boolean;
  /** Limit every fix to these entity IDs (all other geometry is still used for connectivity checks but never edited). */
  entityIds?: readonly string[];
}

export interface GeometryDoctorReport {
  doc: CadDocument;
  zeroLengthRemoved: number;
  duplicatesRemoved: number;
  collinearMerged: number;
  microGapsHealed: number;
  loopsClosed: number;
  /** Closed outlines built by joining touching LINE / ARC / open-polyline chains (e.g. DXF rectangles drawn as 4 lines). */
  outlinesJoined: number;
  /** Closed loose-line loops left unjoined because they share an edge with another loop (branch junction). */
  outlinesBranched?: number;
  /** A view references only some edges. Replacing them by the whole outline would change the illustration. */
  outlinesPartlyLinked?: number;
  polylinesSimplified: number;
  /** Repeated / near-repeated polyline vertices removed (e.g. DXF rectangles whose last point repeats the first). */
  verticesCleaned: number;
  /**
   * Hidden lines, arcs, circles, points and polylines (HIDEOBJECTS, layer off or frozen) in scope that every step left
   * alone, as OVERKILL does. Objects on locked layers are left alone too but are not counted here (they are visible).
   */
  hiddenSkipped?: number;
  /** IDs of edited entities as they exist in `doc` after the fix (changed or newly created). */
  changedIds: string[];
  /** IDs of input entities that the fix deletes (zero-length, duplicates, merged originals). */
  removedIds: string[];
  remainingOpenLoops: Point2D[];
  summary: string;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * NEST_SHEET and NEST_LABELS: the sheet edge and labels 2D Nesting writes into a sheet DXF; REVISION_CLOUDS: the
 * revision clouds saved from DWG Compare (reference, never cut).
 */
const NON_PART_LAYER_NAMES_RE =
  /^(DEFPOINTS|DIMENSIONS?|DIMS?|CENTER|CENTERLINES?|HATCH|TEXT|ANNOT(ATION)?|NOTES?|TITLEBLOCK|VIEWPORTS?|CONSTRUCTION|GRID|NEST_SHEET|NEST_LABELS)$/i;

/** Dimension, text, centre-line and construction words of the shared 13-language list (COTAS, TEKST, HARTLIJN, 辅助线). */
const NON_PART_LAYER_WORDS: ReadonlySet<string> = new Set(
  (['dimension', 'text', 'centerline', 'construction'] as const).flatMap((role) => layerWordsOf(role)),
);

/**
 * Layers that never hold parts (title blocks, construction / centre lines, annotations…), shared by Geometry
 * Doctor, 2D Nesting and CNC / CAM: the names above, or a whole name that is one dimension, text, centre-line or
 * construction word of the shared list in any app language (laser-lagnavne-01). Deliberately NOT FRAME / STOCK /
 * SHEET / BORDER: woodworkers draw real parts on those.
 */
export const NON_PART_LAYER_RE: { test(name: string): boolean } = {
  test: (name) => {
    if (isDrawingNoteLayer(name) || NON_PART_LAYER_NAMES_RE.test(name)) return true;
    const tokens = tokenizeCadName(name);
    return tokens.length === 1 && NON_PART_LAYER_WORDS.has(tokens[0]);
  },
};

/** Why loose-line loops were left unjoined (another line touches or crosses them: a shared edge between parts, or a divider). */
export function GEOMETRY_DOCTOR_BRANCH_NOTE(n: number): string {
  return `Left ${plural(n, 'loop')} of loose lines unjoined because another line touches or crosses ${n === 1 ? 'it' : 'them'} (a shared edge between two parts, or a divider / score line) – draw each part as its own closed outline (RECTANG or PLINE), or delete the divider, then run Geometry Doctor again.`;
}

/** Human-readable Geometry Doctor summary that lists only what actually changed. */
export function formatGeometryDoctorSummary(r: Omit<GeometryDoctorReport, 'doc' | 'summary'>): string {
  const parts: string[] = [];
  if (r.zeroLengthRemoved > 0) parts.push(`removed ${plural(r.zeroLengthRemoved, 'zero-length object')}`);
  if (r.duplicatesRemoved > 0) parts.push(`removed ${plural(r.duplicatesRemoved, 'duplicate')}`);
  if (r.collinearMerged > 0) parts.push(`merged ${plural(r.collinearMerged, 'overlapping line')}`);
  if (r.verticesCleaned > 0) parts.push(`removed ${plural(r.verticesCleaned, 'repeated corner point')}`);
  if (r.microGapsHealed > 0) parts.push(`healed ${plural(r.microGapsHealed, 'micro-gap')}`);
  if (r.loopsClosed > 0) parts.push(`closed ${plural(r.loopsClosed, 'nearly-closed outline')}`);
  if (r.outlinesJoined > 0) parts.push(`joined loose lines into ${plural(r.outlinesJoined, 'closed outline')}`);
  if (r.polylinesSimplified > 0) parts.push(`simplified ${plural(r.polylinesSimplified, 'noisy polyline')}`);
  const fixes = parts.length > 0 ? parts.join(', ') : 'nothing to fix';
  const open = r.remainingOpenLoops.length;
  const branched = r.outlinesBranched ?? 0;
  const branchNote =
    branched > 0
      ? ` ${GEOMETRY_DOCTOR_BRANCH_NOTE(branched)}`
      : '';
  return `Geometry Doctor: ${fixes}. ${open === 0 ? 'No open endpoints remain.' : `${plural(open, 'open endpoint')} remain (join or close them before cutting).`}${branchNote}${geometryDoctorHiddenNote(r.hiddenSkipped ?? 0)}`;
}

/** " N hidden objects were skipped." (the OVERKILL sentence, overkillHiddenText) or '' when none were. */
export function geometryDoctorHiddenNote(hidden: number): string {
  if (hidden <= 0) return '';
  return hidden === 1 ? ' 1 hidden object was skipped.' : ` ${hidden} hidden objects were skipped.`;
}

/** The object types Geometry Doctor fixes (zero-length, duplicates, heal, join, simplify): the OVERKILL types. */
const GEOMETRY_DOCTOR_TYPES: ReadonlySet<CadEntity['type']> = new Set(['line', 'arc', 'circle', 'point', 'polyline']);

/** Remove consecutive repeated vertices and a closing vertex that repeats the first one (within `closeTol`). */
function cleanPolylineVertices(
  verts: readonly PolylineVertex[],
  closed: boolean,
  dupTol: number,
  closeTol: number,
): { vertices: PolylineVertex[]; removed: number } {
  const out: PolylineVertex[] = [];
  for (const v of verts) {
    const prev = out[out.length - 1];
    if (prev && dist(prev, v) <= dupTol) {
      // Zero-length segment prev→v: keep prev's position but continue with v's outgoing bulge
      out[out.length - 1] = { ...prev, bulge: v.bulge };
      continue;
    }
    out.push({ ...v });
  }
  if (closed) {
    while (out.length > 3 && dist(out[0], out[out.length - 1]) <= closeTol) {
      out.pop();
    }
  }
  return { vertices: out, removed: verts.length - out.length };
}

/**
 * IDs of `candidates` LINEs that lie completely on a straight edge of another visible polyline
 * (both endpoints within `tol` of the same straight segment) — redundant duplicates for cutting.
 */
function selectLinesCoveredByPolylineEdges(
  candidates: readonly CadEntity[],
  others: readonly CadEntity[],
  tol: number,
): Set<string> {
  const out = new Set<string>();
  const lines = candidates.filter((e): e is LineEntity => e.type === 'line');
  if (lines.length === 0) return out;
  const edges: Array<{ ownerId: string; p1: Point2D; p2: Point2D; minX: number; minY: number; maxX: number; maxY: number }> = [];
  for (const ent of others) {
    if (ent.type !== 'polyline' || ent.vertices.length < 2) continue;
    for (const pc of decomposePolyline(ent.vertices, ent.closed)) {
      if (pc.kind !== 'line') continue;
      edges.push({
        ownerId: ent.id,
        p1: pc.p1,
        p2: pc.p2,
        minX: Math.min(pc.p1.x, pc.p2.x) - tol,
        minY: Math.min(pc.p1.y, pc.p2.y) - tol,
        maxX: Math.max(pc.p1.x, pc.p2.x) + tol,
        maxY: Math.max(pc.p1.y, pc.p2.y) + tol,
      });
    }
  }
  if (edges.length === 0) return out;
  const inBox = (p: Point2D, e: (typeof edges)[number]) => p.x >= e.minX && p.x <= e.maxX && p.y >= e.minY && p.y <= e.maxY;
  for (const ln of lines) {
    if (dist(ln.p1, ln.p2) <= tol) continue;
    for (const ed of edges) {
      if (ed.ownerId === ln.id || !inBox(ln.p1, ed) || !inBox(ln.p2, ed)) continue;
      if (distPointToSegment(ln.p1, ed.p1, ed.p2) <= tol && distPointToSegment(ln.p2, ed.p1, ed.p2) <= tol) {
        out.add(ln.id);
        break;
      }
    }
  }
  return out;
}

export function runGeometryDoctor(doc: CadDocument, opts: GeometryDoctorOptions = {}): GeometryDoctorReport {
  const gapTol = opts.gapTolerance ?? 0.05;
  const autoFix = opts.autoFix ?? true;
  const scope = opts.entityIds ? new Set(opts.entityIds) : null;
  const originalIds = new Set(doc.entities.map((e) => e.id));
  let working = structuredClone(doc);
  // Editable = unlocked AND (no scope, inside the chosen scope, or created by an earlier fix step)
  const canEdit = (e: CadEntity): boolean =>
    !isEntityLocked(e, working) && (!scope || scope.has(e.id) || !originalIds.has(e.id));
  // Reference geometry (non-printing layers, DEFPOINTS, dimension / centre / construction layers…) is never merged
  // with, de-duplicated against, joined into or treated as a divider of part geometry.
  const noPrintLayers = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name));
  // (generated CAM kerf toolpaths count as reference too: they are never healed, simplified or de-duplicated)
  const isRef = (e: CadEntity): boolean => !!e.isoLinkId || noPrintLayers.has(e.layer) || NON_PART_LAYER_RE.test(e.layer) || Boolean(e.camKerf);
  // Only what the user can see and edit is fixed. Hidden objects (HIDEOBJECTS, layer off or frozen) are never changed,
  // deleted or used as the reason to change a visible object, in any step (the shared rule of OVERKILL).
  const canFix = (e: CadEntity): boolean => canEdit(e) && !isRef(e) && isEntityVisible(e, doc);
  const hiddenSkipped = doc.entities.filter(
    (e) => GEOMETRY_DOCTOR_TYPES.has(e.type) && (!scope || scope.has(e.id)) && !isEntityLocked(e, doc) && !isRef(e) && !isEntityVisible(e, doc),
  ).length;
  let zeroLengthRemoved = 0;
  let duplicatesRemoved = 0;
  let collinearMerged = 0;
  let microGapsHealed = 0;
  let loopsClosed = 0;
  let outlinesJoined = 0;
  let outlinesBranched = 0;
  let outlinesPartlyLinked = 0;
  let polylinesSimplified = 0;
  let verticesCleaned = 0;

  // 1. Remove zero-length / degenerate entities (never mutate locked, hidden or out-of-scope entities!)
  const zeroIds = new Set(
    selectZeroLengthEntities(working, 1e-5).filter((id) => {
      const ent = working.entities.find((x) => x.id === id);
      return ent ? canFix(ent) : false;
    }),
  );
  zeroLengthRemoved = zeroIds.size;
  if (autoFix && (opts.removeZeroLength ?? true) && zeroIds.size > 0) {
    working.entities = working.entities.filter((e) => !zeroIds.has(e.id));
  }

  // Keep the surviving equivalent geometry as the original, in both cleanup passes.
  const duplicates = (entities: CadEntity[]) => {
    const replacements = autoFix && working.isoLinks?.length ? new Map<string, string>() : undefined;
    const ids = selectDuplicateEntities({ ...working, entities }, Math.min(gapTol, 1e-3), replacements);
    if (replacements?.size) {
      for (const link of working.isoLinks!) {
        link.sourceIds = [...new Set(link.sourceIds.map(id => replacements.get(id) ?? id))];
      }
    }
    return new Set(ids);
  };

  // 2. Run OVERKILL + bulge/direction-aware duplicate detection on UNLOCKED entities only
  if (opts.removeDuplicates ?? true) {
    const lockedEntities = working.entities.filter((e) => !canEdit(e) || isRef(e));
    const unlockedEntities = working.entities.filter((e) => canEdit(e) && !isRef(e));
    const unlockedDoc: CadDocument = { ...working, entities: unlockedEntities };
    const ov = overkillDocument(unlockedDoc, Math.min(gapTol, 1e-3));
    if (autoFix && ov.doc.isoLinks !== working.isoLinks) working.isoLinks = ov.doc.isoLinks;
    duplicatesRemoved = ov.removedCount;
    collinearMerged = ov.mergedCount;
    let nextUnlocked = ov.doc.entities;

    // Catch exact duplicate closed polylines / curves missed by segment-only overkill
    const dupIds = duplicates(nextUnlocked);
    if (dupIds.size > 0) {
      duplicatesRemoved += dupIds.size;
      nextUnlocked = nextUnlocked.filter((e) => !dupIds.has(e.id));
    }
    // Catch editable LINEs drawn exactly on top of a straight polyline edge (e.g. a stray duplicate of a panel's top edge)
    // Only a visible line can be the redundant one: OVERKILL and selectDuplicateEntities leave hidden objects alone too.
    const coveredIds = selectLinesCoveredByPolylineEdges(
      nextUnlocked.filter((e) => isEntityVisible(e, working)),
      [...lockedEntities, ...nextUnlocked].filter((e) => isEntityVisible(e, working) && !isRef(e)),
      Math.min(gapTol, 1e-3),
    );
    // A single linked edge cannot be replaced by the entire polyline covering it.
    if (coveredIds.size && working.isoLinks) {
      for (const link of working.isoLinks) for (const id of link.sourceIds) coveredIds.delete(id);
    }
    if (coveredIds.size > 0) {
      duplicatesRemoved += coveredIds.size;
      nextUnlocked = nextUnlocked.filter((e) => !coveredIds.has(e.id));
    }
    if (autoFix) {
      working = { ...working, entities: [...lockedEntities, ...nextUnlocked] };
    }
  }

  // 3. Heal micro-gaps on open polylines and snap near-touching dangling line endpoints (skip locked and hidden!)
  if (opts.healMicroGaps ?? true) {
    // Clean repeated vertices, drop a closing vertex that repeats the start (DXF "closed rectangle with 5 points"),
    // and close open polylines whose start/end are within gapTol — the near-duplicate end point is dropped so the
    // closing segment lands exactly on the start corner instead of leaving a micro-edge.
    working.entities = working.entities.map((e) => {
      if (!canFix(e) || e.type !== 'polyline' || e.vertices.length < 2) return e;
      let closed = e.closed;
      let verts: PolylineVertex[] = e.vertices;
      let changed = false;
      let closedNow = false;
      if (!closed && verts.length >= 3 && dist(verts[0], verts[verts.length - 1]) <= gapTol) {
        loopsClosed++;
        closed = true;
        closedNow = true;
        changed = true;
      }
      // Only an outline closed right now loses its near-duplicate end point (gap tolerance); an outline that was already
      // closed only drops an exactly repeated closing vertex — a real short edge (e.g. a 0.03 mm sliver) is kept.
      const cleaned = cleanPolylineVertices(verts, closed, 1e-6, closedNow ? gapTol : closed ? 1e-6 : 0);
      // Never collapse a closed outline below a triangle
      if (cleaned.removed > 0 && (!closed || cleaned.vertices.length >= 3)) {
        // The near-duplicate end point dropped while closing an open outline is part of "closed", not a separate fix
        verticesCleaned += closedNow ? Math.max(0, cleaned.removed - 1) : cleaned.removed;
        verts = cleaned.vertices;
        changed = true;
      }
      if (changed && autoFix) return { ...e, vertices: verts, closed };
      return e;
    });

    // Check exact point-to-curve distance against ALL other visible curves so endpoints resting on
    // the interior of an arc, circle, polyline edge, or spline are NEVER treated as dangling and pulled off!
    const visibleEntities = working.entities.filter((ent) => isEntityVisible(ent, working) && !isRef(ent));
    const pointTouchesEntity = (p: Point2D, ent: CadEntity, tol = 1e-4): boolean => {
      if (ent.type === 'line') {
        return distPointToSegment(p, ent.p1, ent.p2) <= tol;
      }
      if (ent.type === 'circle') {
        return Math.abs(dist(p, ent.center) - ent.radius) <= tol;
      }
      if (ent.type === 'arc') {
        return closestPointOnArc(p, ent).dist <= tol;
      }
      if (ent.type === 'polyline' && ent.vertices.length >= 2) {
        const pieces = decomposePolyline(ent.vertices, ent.closed);
        for (const pc of pieces) {
          if (pc.kind === 'line') {
            if (distPointToSegment(p, pc.p1, pc.p2) <= tol) return true;
          } else {
            if (closestPointOnArc(p, pc.arc).dist <= tol) return true;
          }
        }
        return false;
      }
      if (ent.type === 'spline' && ent.points.length >= 2) {
        const pts = sampleSplineEntity(ent, 16);
        for (let k = 0; k + 1 < pts.length; k++) {
          if (distPointToSegment(p, pts[k], pts[k + 1]) <= tol) return true;
        }
        return false;
      }
      return false;
    };

    // Snap only editable dangling/open line endpoints within gapTol
    const lines = working.entities.filter((e): e is LineEntity => e.type === 'line' && canFix(e));
    const isConnected = (lineIdx: number, key: 'p1' | 'p2'): boolean => {
      const selfId = lines[lineIdx].id;
      const p = lines[lineIdx][key];
      for (const ent of visibleEntities) {
        if (ent.id === selfId) continue;
        if (pointTouchesEntity(p, ent, 1e-4)) return true;
      }
      return false;
    };
    const dangling: Array<{ idx: number; key: 'p1' | 'p2' }> = [];
    for (let i = 0; i < lines.length; i++) {
      if (!isConnected(i, 'p1')) dangling.push({ idx: i, key: 'p1' });
      if (!isConnected(i, 'p2')) dangling.push({ idx: i, key: 'p2' });
    }
    const snapped = new Set<number>();
    for (let i = 0; i < dangling.length; i++) {
      if (snapped.has(i)) continue;
      const da = dangling[i];
      let bestJ = -1;
      let bestD = gapTol;
      for (let j = i + 1; j < dangling.length; j++) {
        if (snapped.has(j)) continue;
        const db = dangling[j];
        if (da.idx === db.idx) continue;
        const d = dist(lines[da.idx][da.key], lines[db.idx][db.key]);
        if (d > 1e-6 && d <= bestD) {
          bestD = d;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        const db = dangling[bestJ];
        snapped.add(i);
        snapped.add(bestJ);
        microGapsHealed++;
        if (autoFix) {
          const pa = lines[da.idx][da.key];
          const pb = lines[db.idx][db.key];
          const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
          lines[da.idx][da.key] = { ...mid };
          lines[db.idx][db.key] = { ...mid };
        }
      }
    }

    // Re-check & prune any UNLOCKED lines collapsed to zero-length after snapping
    if (autoFix) {
      const postZero = new Set(
        selectZeroLengthEntities(working, 1e-5).filter((id) => {
          const ent = working.entities.find((x) => x.id === id);
          return ent ? canFix(ent) : false;
        }),
      );
      if (postZero.size > 0) {
        zeroLengthRemoved += postZero.size;
        working.entities = working.entities.filter((e) => !postZero.has(e.id));
      }
    }

    // 3b. Join touching LINE / ARC / open-polyline chains that form a closed loop into ONE closed polyline,
    // so outlines imported as loose segments become cuttable parts (CUTLIST / KERFCOMP / DOGBONE need closed outlines).
    const joinCandidates = working.entities.filter(
      (e) =>
        canEdit(e) &&
        isEntityVisible(e, working) &&
        !isRef(e) &&
        (e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed)),
    );
    if (joinCandidates.length >= 2) {
      const jr = joinEntities(joinCandidates, gapTol, true);
      // Endpoint nodes shared by more than two segment ends are branch junctions (e.g. two panels drawn with
      // one common cutting edge). Joining through such a node would merge separate parts into one outline,
      // so chains touching a junction are left as loose lines and reported instead. EVERY visible loose
      // segment counts here — also one on a locked layer or outside the selection (it still divides the loop).
      const endsOf = (e: CadEntity): Point2D[] => {
        if (e.type === 'line') return [e.p1, e.p2];
        if (e.type === 'arc') {
          const ae = arcEndpoints(e);
          return [ae.start, ae.end];
        }
        if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) return [e.vertices[0], e.vertices[e.vertices.length - 1]];
        return [];
      };
      // Reference geometry (non-printing layers, DEFPOINTS, dimension / centre / construction layers…) never blocks a join
      const probes = working.entities.filter(
        (e) =>
          isEntityVisible(e, working) &&
          !isRef(e) &&
          (e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed)),
      );
      const endsById = new Map<string, Point2D[]>();
      const allEnds: Array<{ p: Point2D; id: string }> = [];
      // Each probe as a polyline (for dividers that cross an outline instead of ending on it)
      const probePaths = probes.map((e) => {
        const path: Point2D[] =
          e.type === 'line' ? [e.p1, e.p2] : e.type === 'arc' ? sampleArc(e, undefined, 8) : e.type === 'polyline' ? samplePolyline(e.vertices, false) : [];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const q of path) {
          minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
          minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
        }
        return { id: e.id, path, minX, minY, maxX, maxY };
      });
      // Spatial hash on a gapTol grid: degree lookups stay O(1) on large imports
      const cell = Math.max(gapTol, 1e-9);
      const grid = new Map<string, Point2D[]>();
      const key = (ix: number, iy: number) => `${ix},${iy}`;
      for (const e of probes) {
        const pts = endsOf(e);
        endsById.set(e.id, pts);
        for (const p of pts) {
          allEnds.push({ p, id: e.id });
          const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
          const bucket = grid.get(k);
          if (bucket) bucket.push(p);
          else grid.set(k, [p]);
        }
      }
      const degreeAt = (p: Point2D) => {
        const ix = Math.floor(p.x / cell);
        const iy = Math.floor(p.y / cell);
        let n = 0;
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++) for (const q of grid.get(key(ix + dx, iy + dy)) ?? []) if (dist(p, q) <= gapTol) n++;
        return n;
      };
      const touchesJunction = (ids: Set<string>) =>
        [...ids].some((id) => (endsById.get(id) ?? []).some((p) => degreeAt(p) > 2));
      const closedChains = jr.joined
        .map((pl, k) => ({ pl, ids: jr.consumedIdsByChain[k] ?? new Set<string>() }))
        .filter((c) => c.pl.closed && c.ids.size >= 2);
      // A divider whose end lands mid-edge (T-junction, e.g. after collinear edges were merged) splits the loop too
      const dividedBy = (c: { pl: PolylineEntity; ids: Set<string> }) => {
        const ring = samplePolyline(c.pl.vertices, true);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const q of ring) {
          minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
          minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
        }
        const endsOnRing = allEnds.some(
          ({ p, id }) =>
            !c.ids.has(id) &&
            p.x >= minX - gapTol && p.x <= maxX + gapTol && p.y >= minY - gapTol && p.y <= maxY + gapTol &&
            ring.some((a, k) => distPointToSegment(p, a, ring[(k + 1) % ring.length]) <= gapTol),
        );
        if (endsOnRing) return true;
        // A line that runs ACROSS the outline (e.g. a divider drawn slightly too long) splits it as well
        return probePaths.some(
          (pr) =>
            !c.ids.has(pr.id) &&
            pr.maxX >= minX && pr.minX <= maxX && pr.maxY >= minY && pr.minY <= maxY &&
            pr.path.some((q, j) => j > 0 && ring.some((a, k) => intersectSegments(pr.path[j - 1], q, a, ring[(k + 1) % ring.length]) !== null)),
        );
      };
      const simple = closedChains.filter((c) => !touchesJunction(c.ids) && !dividedBy(c));
      outlinesBranched = closedChains.length - simple.length;
      // Preserve the exact choice of originals in every view, even when two views share a plate.
      const views = working.isoLinks?.map(link => ({ link, sources: new Set(link.sourceIds) }));
      const chains = views?.length ? simple.filter(c => views.every(({ sources }) => {
        let count = 0;
        for (const id of c.ids) if (sources.has(id)) count++;
        return count === 0 || count === c.ids.size;
      })) : simple;
      outlinesPartlyLinked = simple.length - chains.length;
      if (chains.length > 0) {
        outlinesJoined = chains.length;
        if (autoFix) {
          const consumed = new Set<string>();
          for (const c of chains) for (const id of c.ids) consumed.add(id);
          const firstIdx = working.entities.findIndex((e) => consumed.has(e.id));
          const kept = working.entities.filter((e) => !consumed.has(e.id));
          const insertAt = Math.max(0, Math.min(firstIdx, kept.length));
          working.entities = [...kept.slice(0, insertAt), ...chains.map((c) => c.pl), ...kept.slice(insertAt)];
          // A joined outline replaces several originals. Only follow the entire outline
          // when every edge it consumed belonged to the view.
          for (const { link, sources } of views ?? []) {
            const joined = chains.filter(c => [...c.ids].every(id => sources.has(id)));
            if (joined.length) link.sourceIds = [
              ...link.sourceIds.filter(id => !consumed.has(id)), ...joined.map(c => c.pl.id),
            ];
          }
        }
      }
    }

    // 3c. Healing can turn a near-duplicate into an exact duplicate (e.g. an open copy of a closed panel):
    // remove those too, otherwise the part is cut twice.
    if ((opts.removeDuplicates ?? true) && (loopsClosed > 0 || microGapsHealed > 0 || outlinesJoined > 0 || verticesCleaned > 0)) {
      const editable = working.entities.filter(canFix);
      const lateDupIds = duplicates(editable);
      if (lateDupIds.size > 0) {
        duplicatesRemoved += lateDupIds.size;
        if (autoFix) working.entities = working.entities.filter((e) => !lateDupIds.has(e.id));
      }
    }
  }

  // 4. Optional Douglas-Peucker simplification & arc fitting on UNLOCKED, VISIBLE noisy polylines
  if (opts.simplifyTolerance && opts.simplifyTolerance > 0) {
    working.entities = working.entities.map((e) => {
      if (canFix(e) && e.type === 'polyline' && e.vertices.length >= 5 && e.vertices.every((v) => !v.bulge)) {
        const simp = simplifyPolylineDP(e.vertices, opts.simplifyTolerance!);
        const nextVerts = opts.fitArcs ? fitArcsToMicroSegments(simp, opts.simplifyTolerance!) : simp.map((p) => ({ x: p.x, y: p.y }));
        // Never collapse a closed outline into a 2-point "lens"
        if (e.closed && nextVerts.length < 3) return e;
        if (nextVerts.length < e.vertices.length) {
          polylinesSimplified++;
          if (autoFix) return { ...e, vertices: nextVerts };
        }
      }
      return e;
    });
  }

  // 5. Report remaining open leak points
  const prims: CurvePrimitive[] = [];
  for (const e of working.entities) {
    // With a selection scope, only report open ends of the geometry the user asked to check
    if (scope && originalIds.has(e.id) && !scope.has(e.id)) continue;
    if (isEntityVisible(e, working) && !isRef(e)) prims.push(...entityToPrimitives(e, working));
  }
  const remainingOpenLoops = findBoundaryLeakPoints(prims, Math.min(gapTol * 0.25, 1e-3));

  // Diff against the input so callers can preview exactly what will change before committing
  const beforeById = new Map(doc.entities.map((e) => [e.id, e]));
  const afterIds = new Set(working.entities.map((e) => e.id));
  const removedIds = doc.entities.filter((e) => !afterIds.has(e.id)).map((e) => e.id);
  const changedIds = working.entities
    .filter((e) => {
      const before = beforeById.get(e.id);
      return !before || JSON.stringify(before) !== JSON.stringify(e);
    })
    .map((e) => e.id);

  const counts = {
    zeroLengthRemoved,
    duplicatesRemoved,
    collinearMerged,
    microGapsHealed,
    loopsClosed,
    outlinesJoined,
    outlinesBranched,
    outlinesPartlyLinked,
    polylinesSimplified,
    verticesCleaned,
    hiddenSkipped,
    changedIds: autoFix ? changedIds : [],
    removedIds: autoFix ? removedIds : [],
    remainingOpenLoops,
  };
  return { doc: autoFix ? working : doc, ...counts, summary: formatGeometryDoctorSummary(counts) };
}

// ============================================================================
// FR-011: Associative Array Live Update, Block Divide/Measure & Advanced PEDIT
// ============================================================================

/** What ARRAYEDIT unlinked because the copies it pointed at are no longer in the array. */
export interface ArrayEditDetached {
  dimensions: number;
  hatches: number;
  constraints: number;
}

export function updateAssociativeArray(
  doc: CadDocument,
  arrayId: string,
  patch: Partial<AssociativeArrayMeta>,
): { doc: CadDocument; itemCount: number; error?: string; detached?: ArrayEditDetached; movedCenter?: Point2D } {
  const members = doc.entities.filter((e) => e.arrayMeta?.arrayId === arrayId);
  if (members.length === 0) return { doc, itemCount: 0 };
  if (members.some((e) => isEntityLocked(e, doc))) {
    return { doc, itemCount: members.length, error: 'This array is on a locked layer. Nothing was changed — unlock the layer first (Layers panel), then edit the array.' };
  }
  const oldMeta = members[0].arrayMeta!;
  let meta: AssociativeArrayMeta = { ...oldMeta, ...patch, arrayId };
  const remaining = doc.entities.filter((e) => e.arrayMeta?.arrayId !== arrayId);
  const strip = (e: CadEntity): CadEntity => ({ ...cloneEntity(e), arrayMeta: undefined });

  /**
   * Copies (without the sources) for a source set — the same generators the Array dialog used. `older` places a path
   * array as earlier releases did, only to recognise saved arrays: `start` counted from the path's start with the
   * reference point on each place (before arraypath-kilde-paa-sti), `legacy` also before the closed-path fix.
   */
  type OlderPlaces = 'start' | 'legacy' | undefined;
  const generate = (srcs: CadEntity[], m: AssociativeArrayMeta, older?: OlderPlaces): CadEntity[] | null => {
    if (m.kind === 'rect') {
      return createRectangularArray(srcs, Math.max(1, m.rows ?? 2), Math.max(1, m.cols ?? 2), m.rowSpacing ?? 20, m.colSpacing ?? 20, m.angle ?? 0);
    }
    if (m.kind === 'polar' && m.center) {
      return createPolarArray(srcs, m.center, Math.max(2, m.count ?? 6), m.fillAngleDeg ?? 360, m.rotateItems ?? true, doc);
    }
    if (m.kind === 'path' && m.pathEntityId) {
      const pathEnt = remaining.find((e) => e.id === m.pathEntityId);
      if (!pathEnt) return null;
      const options = older ? { fromPathStart: true, legacy: older === 'legacy' } : {};
      return m.pathMode === 'distance' && (m.pathSpacing ?? 0) > 0
        ? createPathArray(srcs, pathEnt, doc, 'distance', m.pathSpacing!, m.rotateItems ?? true, options)
        : createPathArray(srcs, pathEnt, doc, 'count', Math.max(2, m.count ?? 5), m.rotateItems ?? true, options);
    }
    return null;
  };

  if (oldMeta.kind === 'path' && !oldMeta.pathMode) {
    // Older path arrays did not record whether they were made by count (Divide) or spacing (Measure).
    return {
      doc,
      itemCount: members.length,
      error: 'This path array was made by an older version that did not record its spacing, so it cannot be rebuilt without moving items. Nothing was changed — use Array again on the objects to make a new path array.',
    };
  }
  if (oldMeta.kind === 'path' && !remaining.some((e) => e.id === oldMeta.pathEntityId)) {
    return { doc, itemCount: members.length, error: 'The path curve of this array was erased, so it cannot be rebuilt. Nothing was changed — undo the erase, or use Array again on the objects to make a new array.' };
  }
  // Member matching: full geometry and properties, tolerance from the array's own size plus a small allowance
  // for coordinate precision far from the origin (a 5-unit edit at X = 10,000,000 still counts as an edit).
  const boxes = members.map((e) => entityBBox(e, doc, 0, true));
  const span = boxes.reduce(
    (b, x) => ({ minX: Math.min(b.minX, x.minX), minY: Math.min(b.minY, x.minY), maxX: Math.max(b.maxX, x.maxX), maxY: Math.max(b.maxY, x.maxY) }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
  const size = Number.isFinite(span.minX) ? Math.hypot(span.maxX - span.minX, span.maxY - span.minY) : 1;
  const far = Number.isFinite(span.minX) ? Math.max(Math.abs(span.minX), Math.abs(span.minY), Math.abs(span.maxX), Math.abs(span.maxY)) : 0;
  // Per value: copies come from the same generators, so only float noise is forgiven — relative to the array
  // size, plus a few ulps of the value itself (far from the origin a 0.5-unit move is still an edit).
  const numTol = (a: number, b: number) => 1e-9 * size + 64 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) + 1e-12;
  const tol = 1e-6 * Math.max(size, 1e-3) + 1e-12 * far; // grid cell sizing only
  // Files may add DXF handles; everything else (ids, group ids, associative references) is compared through a
  // one-to-one map from regenerated ids to member ids, because the generator gives copies fresh ids each run.
  const SKIP = new Set(['arrayMeta', 'handle', 'dxfHandle']);
  let refs = new Set<string>();
  let genGroups = new Set<string>();
  let refMap = new Map<string, string>();
  let refBack = new Map<string, string>();
  let pend = new Map<string, string>();
  // Groups owned by the originals or by objects outside the array can never be "the copy's own group".
  const foreignGroups = new Set(
    [...remaining, ...members.filter((e) => (oldMeta.sourceIds ?? []).includes(e.id))].flatMap((e) => (e.groupId ? [e.groupId] : [])),
  );
  const resetRefs = (gen: readonly CadEntity[]) => {
    genGroups = new Set(gen.flatMap((e) => (e.groupId ? [e.groupId] : [])));
    const genOpeningIds = gen.flatMap((e) => (e.type === 'mline' && e.openings ? e.openings.map((o) => o.id) : []));
    refs = new Set([...gen.map((e) => e.id), ...genGroups, ...genOpeningIds]);
    refMap = new Map();
    refBack = new Map();
  };
  const refOk = (mem: string, gen: string): boolean => {
    if (genGroups.has(gen) && foreignGroups.has(mem)) return false;
    const known = refMap.get(gen) ?? pend.get(gen);
    if (known !== undefined) return known === mem;
    const back = refBack.get(mem);
    if (back !== undefined && back !== gen) return false;
    for (const [g, m] of pend) if (m === mem && g !== gen) return false;
    pend.set(gen, mem);
    return true;
  };
  const same = (a: unknown, b: unknown, depth = 0): boolean => {
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= numTol(a, b) || (Number.isNaN(a) && Number.isNaN(b));
    if (typeof a === 'string' && typeof b === 'string' && refs.has(b)) return refOk(a, b);
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
    if (depth > 6 || Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a).filter((k) => !(depth === 0 && SKIP.has(k)) && (a as Record<string, unknown>)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => !(depth === 0 && SKIP.has(k)) && (b as Record<string, unknown>)[k] !== undefined);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth + 1));
  };
  // Spatial hash on bbox centres so matching stays near-linear.
  const cell = Math.max(size * 1e-3, tol * 8, 1e-9);
  const keyOf = (b: BBox) => [Math.floor((b.minX + b.maxX) / 2 / cell), Math.floor((b.minY + b.maxY) / 2 / cell)];
  const grid = new Map<string, number[]>();
  boxes.forEach((b, i) => {
    const [gx, gy] = keyOf(b);
    const k = `${gx},${gy}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  /** Index of an unused member identical to `g`, or -1. */
  const findMember = (g: CadEntity, used: Set<number> | null): number => {
    const [gx, gy] = keyOf(entityBBox(g, doc, 0, true));
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const i of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if ((!used || !used.has(i)) && members[i].type === g.type) {
            pend = new Map();
            if (same(members[i], g)) {
              for (const [gg, mm] of pend) {
                refMap.set(gg, mm);
                refBack.set(mm, gg);
              }
              return i;
            }
          }
        }
      }
    }
    return -1;
  };

  // Sources are identified by the ids stored when the array was made (draw order can change). Older arrays
  // without stored ids: the sources are the members whose own copies all exist; the full layout is verified below.
  const legacy = oldMeta.sourceIds ? undefined : inferLegacyArraySources();
  const ids = oldMeta.sourceIds ?? legacy?.ids;
  const byId = new Map(members.map((e) => [e.id, e]));
  if (!ids || ids.length === 0 || !ids.every((id) => byId.has(id))) {
    return {
      doc,
      itemCount: members.length,
      error: oldMeta.sourceIds
        ? 'The original object(s) of this array were erased, so it cannot be rebuilt safely. Nothing was changed — undo the erase, or use Array again on the objects to make a new array.'
        : legacy?.ambiguous
          ? 'This array was made by an older version and its layout fits more than one of its objects, so its original cannot be identified. Nothing was changed — use Array again on the objects to make a new array.'
          : 'This array was made by an older version and its original object(s) can no longer be identified (objects were erased, moved, edited or added), so it cannot be rebuilt safely. Nothing was changed — use Array again on the objects to make a new array.',
    };
  }
  const sources = ids.map((id) => byId.get(id)!).map(strip);
  const nSrc = sources.length;
  for (const s of sources) if (s.groupId) foreignGroups.add(s.groupId); // also for inferred (older) originals
  /**
   * The place of generated copy `g` in the array: its item and which original it copies. Copy k of the old array is
   * copy k of the new one (rectangular: the same row and column), so whatever points at it follows it to its new
   * place. The generators write each item's copies together, in the order of the originals.
   */
  const slotOf = (m: AssociativeArrayMeta, g: number): string => {
    const item = Math.floor(g / nSrc) + 1;
    const s = g % nSrc;
    if (m.kind !== 'rect') return `${item},${s}`;
    const cols = Math.max(1, Math.min(100, Math.round(Math.max(1, m.cols ?? 2))));
    return `${Math.floor(item / cols)},${item % cols},${s}`;
  };
  /** Member index of each place of the current array, found while the stored layout is verified. */
  let oldSlots = new Map<string, number>();
  // The stored layout must still regenerate EXACTLY the existing copies — an erased, added, moved or edited copy
  // (or a moved path) would otherwise be silently restored, deleted or overwritten by Update.
  // (An older array reduced to one object is rebuilt from it, as before: nothing is overwritten.)
  let movedCenter: Point2D | undefined;
  if (oldMeta.sourceIds || members.length > 1) {
    const verify = (m: AssociativeArrayMeta, older?: OlderPlaces): 'added' | 'erased' | 'changed' | null => {
      const regenerated = generate(sources, m, older);
      const expected = nSrc + (regenerated?.length ?? -1);
      if (!regenerated) return 'changed';
      resetRefs(regenerated);
      if (members.length > expected) return 'added';
      if (members.length < expected) return 'erased';
      const used = new Set<number>(ids.map((id) => members.findIndex((e) => e.id === id)));
      const slots = new Map<string, number>();
      for (const [j, g] of regenerated.entries()) {
        const i = findMember(g, used);
        if (i < 0) return 'changed';
        used.add(i);
        slots.set(slotOf(m, j), i);
      }
      oldSlots = slots;
      return null;
    };
    let problem = verify(oldMeta);
    // A path array saved by an earlier release: counted from the path's start, so a source elsewhere on the path had
    // uneven places or a copy on top of it; before the closed-path fix also one place on top of the original (and a
    // vertex took the incoming direction). Opening the drawing keeps it as saved; when it is edited and it matches
    // exactly what that release made, it is rebuilt below with the places counted from the source.
    if (problem && oldMeta.kind === 'path' && verify(oldMeta, 'start') === null) problem = null;
    if (problem && oldMeta.kind === 'path' && verify(oldMeta, 'legacy') === null) problem = null;
    // A polar array moved as a whole (MOVE does not update the stored center): find the moved center by
    // matching the extents of the regenerated set to the members, and accept it only if EVERY copy then matches.
    if (problem === 'changed' && oldMeta.kind === 'polar' && oldMeta.center) {
      // A rotated copy is R·S + (I − R)·c: its position is LINEAR in the center c. Measure that 2×2 map on the
      // first copy, then for each existing member of the same type solve for the center that puts the copy
      // there, and keep the first center for which EVERY copy matches exactly (works for full circles and arcs).
      const c0 = oldMeta.center;
      const mid = (e: CadEntity) => {
        const b = entityBBox(e, doc, 0, true);
        return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
      };
      const h = Math.max(size, 1);
      const first = (c: Point2D) => generate(sources, { ...oldMeta, center: c })?.[0];
      const g0 = first(c0);
      const gx = first({ x: c0.x + h, y: c0.y });
      const gy = first({ x: c0.x, y: c0.y + h });
      if (g0 && gx && gy) {
        const m0 = mid(g0);
        const ax = mid(gx);
        const ay = mid(gy);
        const a11 = (ax.x - m0.x) / h, a12 = (ay.x - m0.x) / h, a21 = (ax.y - m0.y) / h, a22 = (ay.y - m0.y) / h;
        const det = a11 * a22 - a12 * a21;
        if (Math.abs(det) > 1e-12) {
          const srcIds = new Set(ids);
          // Try the members nearest to where the first copy is expected first (usually the first try wins),
          // so large moved arrays do not run one full check per member.
          const all0 = [...sources, ...(generate(sources, oldMeta) ?? [])].map((e) => entityBBox(e, doc, 0, true));
          const sx = (span.minX + span.maxX) / 2 - (Math.min(...all0.map((b) => b.minX)) + Math.max(...all0.map((b) => b.maxX))) / 2;
          const sy = (span.minY + span.maxY) / 2 - (Math.min(...all0.map((b) => b.minY)) + Math.max(...all0.map((b) => b.maxY))) / 2;
          const want = { x: m0.x + sx, y: m0.y + sy };
          const candidates = members
            .filter((m) => !srcIds.has(m.id) && m.type === g0.type)
            .map((m) => ({ m, d: Math.hypot(mid(m).x - want.x, mid(m).y - want.y) }))
            .sort((p, q) => p.d - q.d)
            .map((p) => p.m);
          for (const m of candidates) {
            const t = mid(m);
            const rx = t.x - m0.x;
            const ry = t.y - m0.y;
            const c = { x: c0.x + (a22 * rx - a12 * ry) / det, y: c0.y + (-a21 * rx + a11 * ry) / det };
            if (verify({ ...oldMeta, center: c }) === null) {
              problem = null;
              movedCenter = c;
              break;
            }
          }
        }
      }
      if (movedCenter) {
        // The dialog always sends the center the user sees (it starts from the re-fitted one, so typing the old
        // center back is honoured); callers without a center (CLI) keep the re-fitted one.
        meta = { ...meta, center: patch.center ?? movedCenter };
      }
    }
    if (problem) {
      return {
        doc,
        itemCount: members.length,
        error:
          problem === 'added'
            ? 'Copies of objects in this array were added (copied or pasted), so it cannot be rebuilt safely. Nothing was changed — erase the extra copies, or use Array again on the objects to make a new array.'
            : oldMeta.kind === 'path'
              ? 'This array no longer matches its path (objects were erased, moved or edited, or the path curve was changed), so it cannot be rebuilt safely. Nothing was changed — undo that change, or use Array again on the objects to make a new array.'
              : problem === 'erased'
                ? 'Some objects of this array were erased, so it cannot be rebuilt safely. Nothing was changed — undo the erase, or use Array again on the objects to make a new array.'
                : 'Some copies in this array were moved or edited — or the whole array was moved or rotated after it was made — and rebuilding would undo that. Nothing was changed — undo those edits, or use Array again on the objects to make a new array.',
      };
    }
  }
  const fresh = generate(sources, meta);
  if (!fresh) return { doc, itemCount: members.length, error: 'This array cannot be rebuilt. Nothing was changed.' };
  // A copy whose place (item, or row and column) is still in the array keeps its id and group id, also when it
  // moves, so dimensions, hatches and constraints on it follow it; only copies in new places get new ids
  // (arrayedit-vinkelmaal-01: copy 1 of 8 holes is copy 1 of 6 holes, and the angle to it becomes 60°).
  const kept = new Set<number>(ids.map((id) => members.findIndex((e) => e.id === id)));
  const keptIds = new Map<string, string>();
  for (const [j, g] of fresh.entries()) {
    const i = oldSlots.get(slotOf(meta, j));
    const old = i === undefined ? undefined : members[i];
    if (!old || old.type !== g.type || kept.has(i!)) continue;
    kept.add(i!);
    keptIds.set(g.id, old.id);
    if (g.groupId && old.groupId && !keptIds.has(g.groupId)) keptIds.set(g.groupId, old.groupId);
  }
  const rename = (s: string) => keptIds.get(s) ?? s;
  const copies = fresh.map((e): CadEntity => {
    const c = { ...e, id: rename(e.id), ...(e.groupId ? { groupId: rename(e.groupId) } : {}) } as CadEntity;
    if (c.type === 'mline' && (c.openings?.length || c.joints?.length)) {
      return {
        ...c,
        ...(c.openings?.length ? { openings: c.openings.map((o) => ({ ...o, insertId: rename(o.insertId) })) } : {}),
        ...(c.joints?.length ? { joints: c.joints.map((j) => ({ ...j, host: rename(j.host), branch: rename(j.branch) })) } : {}),
      };
    }
    if (c.type === 'dimension') {
      const r = (ref: typeof c.assocRef1) => (ref ? { ...ref, entityId: rename(ref.entityId) } : ref);
      return { ...c, assocRef1: r(c.assocRef1), assocRef2: r(c.assocRef2), assocRef3: r(c.assocRef3) };
    }
    if ((c.type === 'hatch' || c.type === 'gradient') && (c.associativeIds || c.associativeLoopGroups)) {
      return {
        ...c,
        ...(c.associativeIds ? { associativeIds: c.associativeIds.map((id) => (id ? rename(id) : id)) } : {}),
        ...(c.associativeLoopGroups
          ? { associativeLoopGroups: c.associativeLoopGroups.map((g) => (g ? g.map(rename) : null)) }
          : {}),
      };
    }
    return c;
  });
  const removed = new Set(members.filter((_, i) => !kept.has(i)).map((e) => e.id));
  // Anything attached to a copy that no longer exists loses that link. A dimension shows `?` instead of its value,
  // so the old value never looks like a measurement of the new array; hatches keep their shape. All are counted.
  const detached: ArrayEditDetached = { dimensions: 0, hatches: 0, constraints: 0 };
  const unlink = (e: CadEntity): CadEntity => {
    if (e.type === 'dimension' && [e.assocRef1, e.assocRef2, e.assocRef3].some((r) => r && removed.has(r.entityId))) {
      detached.dimensions++;
      const r = (ref: typeof e.assocRef1) => (ref && removed.has(ref.entityId) ? undefined : ref);
      return withLostDimensionValue({ ...e, assocRef1: r(e.assocRef1), assocRef2: r(e.assocRef2), assocRef3: r(e.assocRef3) });
    }
    if (
      (e.type === 'hatch' || e.type === 'gradient') &&
      ((e.associativeIds ?? []).some((id) => id && removed.has(id)) ||
        (e.associativeLoopGroups ?? []).some((g) => g?.some((id) => removed.has(id))))
    ) {
      detached.hatches++;
      const ids2 = (e.associativeIds ?? []).map((id) => (id && removed.has(id) ? null : id));
      const groups2 = e.associativeLoopGroups?.map((g) => (g && g.some((id) => removed.has(id)) ? null : g));
      return {
        ...e,
        associativeIds: ids2.some(Boolean) ? ids2 : undefined,
        associativeLoopGroups: groups2?.some(Boolean) ? groups2 : undefined,
      };
    }
    return e;
  };
  const constraints = removed.size && doc.constraints?.length
    ? doc.constraints.filter((c) => {
        const gone = c.entityIds.some((id) => removed.has(id)) || (c.dimensionId !== undefined && removed.has(c.dimensionId));
        if (gone) detached.constraints++;
        return !gone;
      })
    : doc.constraints;
  const wireNets = removed.size && doc.wireNets?.length
    ? doc.wireNets.flatMap((n) => {
        if (removed.has(n.entityId) || (n.from.kind !== 'rail' && removed.has(n.from.insertId)) || removed.has(n.to.insertId)) return [];
        if (n.labelEntityId && removed.has(n.labelEntityId)) return [{ ...n, labelEntityId: undefined }];
        return [n];
      })
    : doc.wireNets;
  const keptRemaining = removed.size ? remaining.map(unlink) : remaining;
  // Paper-space (layout) dimensions can point at model objects too — same rule there.
  const layouts = removed.size
    ? (doc.layouts ?? []).map((l) => {
        if (!l.paperEntities?.length) return l;
        const next = l.paperEntities.map(unlink);
        return next.some((e, i) => e !== l.paperEntities![i]) ? { ...l, paperEntities: next } : l;
      })
    : doc.layouts;
  const finalMeta: AssociativeArrayMeta = { ...meta, sourceIds: ids };
  const created: CadEntity[] = [...sources, ...copies].map((e) => ({ ...e, arrayMeta: finalMeta }));

  // Keep the draw order: kept members are replaced where they were, removed ones drop out, and only new copies
  // are inserted right after the array's last object (so a WIPEOUT above or below the array keeps its effect).
  const createdById = new Map(created.map((e) => [e.id, e]));
  const remainingById = new Map(keptRemaining.map((e) => [e.id, e]));
  const memberIds = new Set(members.map((e) => e.id));
  let lastMember = -1;
  doc.entities.forEach((e, i) => {
    if (memberIds.has(e.id)) lastMember = i;
  });
  const placed = new Set<string>();
  const ordered: CadEntity[] = [];
  doc.entities.forEach((e, i) => {
    if (memberIds.has(e.id)) {
      const next = createdById.get(e.id);
      if (next) {
        ordered.push(next);
        placed.add(e.id);
      }
    } else {
      ordered.push(remainingById.get(e.id) ?? e);
    }
    if (i === lastMember) for (const c of created) if (!placed.has(c.id) && !memberIds.has(c.id)) ordered.push(c);
  });

  return {
    doc: {
      ...doc,
      entities: ordered,
      ...(layouts !== doc.layouts && layouts.some((l, i) => l !== doc.layouts[i]) ? { layouts } : {}),
      ...(constraints !== doc.constraints && detached.constraints ? { constraints } : {}),
      ...(wireNets !== doc.wireNets ? { wireNets } : {}),
    },
    itemCount: created.length,
    ...(detached.dimensions || detached.hatches || detached.constraints ? { detached } : {}),
    ...(movedCenter ? { movedCenter } : {}),
  };

  /**
   * Arrays made before source ids were stored (also multi-object ones): a source is a member whose own
   * regenerated copies all exist among the members — a copy always has a missing copy past the end of the
   * layout. The caller then verifies the whole layout one-to-one. A full-circle polar array regenerates itself
   * from ANY member, so there the first member in draw order is used (nothing is overwritten) when there is
   * exactly one source per ring; otherwise it is ambiguous. Bounded for big arrays.
   */
  function inferLegacyArraySources(): { ids?: string[]; ambiguous?: boolean } {
    if (members.length === 1) return { ids: [members[0].id] };
    if (members.length > 400) return {};
    const fullCircle = oldMeta.kind === 'polar' && Math.abs(oldMeta.fillAngleDeg ?? 360) >= 359.99;
    const found: string[] = [];
    let perSource = 0;
    for (let s = 0; s < members.length; s++) {
      const gen = generate([strip(members[s])], oldMeta);
      if (!gen || gen.length === 0) continue;
      perSource = gen.length + 1;
      resetRefs(gen);
      if (gen.every((g) => findMember(g, null) >= 0)) {
        if (fullCircle && perSource === members.length) return { ids: [members[s].id] };
        found.push(members[s].id);
      }
    }
    if (found.length === 0 || perSource === 0) return {};
    if (found.length * perSource !== members.length) return fullCircle ? { ambiguous: true } : {};
    return { ids: found };
  }
}

/**
 * FR-011: DIVIDE / MEASURE placing named BLOCK inserts along any curve with optional curve tangent alignment.
 */
export function divideOrMeasureWithBlock(
  doc: CadDocument,
  ent: CadEntity,
  mode: 'divide' | 'measure',
  countOrSpacing: number,
  blockName: string,
  alignWithCurve = true,
): InsertEntity[] {
  if (!doc.blocks[blockName] || !(countOrSpacing > 0)) return [];

  const collectTargets = (total: number, isClosed: boolean): number[] => {
    const out: number[] = [];
    if (mode === 'divide') {
      const n = Math.max(2, Math.round(countOrSpacing));
      for (let i = isClosed ? 0 : 1; i < n; i++) out.push((total * i) / n);
    } else {
      for (let k = 1; ; k++) {
        const d = k * countOrSpacing;
        if (d < total - 1e-5) {
          out.push(d);
        } else {
          if (isClosed && Math.abs(d - total) <= 1e-5) out.push(0);
          break;
        }
      }
    }
    return out;
  };

  const placements: Array<{ pos: Point2D; rot: number }> = [];

  if (ent.type === 'line') {
    const total = dist(ent.p1, ent.p2);
    if (total < EPS) return [];
    const rot = alignWithCurve ? angleBetweenPoints(ent.p1, ent.p2) : 0;
    for (const d of collectTargets(total, false)) {
      const t = d / total;
      placements.push({
        pos: pt(ent.p1.x + (ent.p2.x - ent.p1.x) * t, ent.p1.y + (ent.p2.y - ent.p1.y) * t),
        rot,
      });
    }
  } else if (ent.type === 'circle') {
    const total = TWO_PI * ent.radius;
    if (total < EPS) return [];
    for (const d of collectTargets(total, true)) {
      const a = d / ent.radius;
      placements.push({
        pos: polarPoint(ent.center, ent.radius, a),
        rot: alignWithCurve ? a + Math.PI / 2 : 0,
      });
    }
  } else if (ent.type === 'arc') {
    const total = arcLength(ent);
    if (total < EPS) return [];
    const sweep = ent.clockwise
      ? -arcSweepCCW(ent.endAngle, ent.startAngle)
      : arcSweepCCW(ent.startAngle, ent.endAngle);
    const tangentOffset = ent.clockwise ? -Math.PI / 2 : Math.PI / 2;
    for (const d of collectTargets(total, false)) {
      const a = ent.startAngle + sweep * (d / total);
      placements.push({
        pos: polarPoint(ent.center, ent.radius, a),
        rot: alignWithCurve ? a + tangentOffset : 0,
      });
    }
  } else if (ent.type === 'polyline') {
    const pieces = decomposePolyline(ent.vertices, ent.closed);
    const segLens = pieces.map((pc) => (pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc)));
    const total = segLens.reduce((a, b) => a + b, 0);
    if (total < EPS) return [];
    for (const targetD of collectTargets(total, ent.closed)) {
      let acc = 0;
      for (let i = 0; i < pieces.length; i++) {
        const sl = segLens[i];
        if (sl < EPS && targetD <= 1e-7 && i < pieces.length - 1) continue;
        if (acc + sl >= targetD - 1e-6) {
          const localT = sl > EPS ? Math.max(0, Math.min(1, (targetD - acc) / sl)) : 0;
          const pc = pieces[i];
          if (pc.kind === 'line') {
            const pos =
              targetD <= 1e-7 && ent.vertices.length > 0
                ? pt(ent.vertices[0].x, ent.vertices[0].y)
                : pt(pc.p1.x + (pc.p2.x - pc.p1.x) * localT, pc.p1.y + (pc.p2.y - pc.p1.y) * localT);
            placements.push({ pos, rot: alignWithCurve ? angleBetweenPoints(pc.p1, pc.p2) : 0 });
          } else {
            const sweep = pc.arc.clockwise
              ? -arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
              : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
            const a = pc.arc.startAngle + sweep * localT;
            const pos =
              targetD <= 1e-7 && ent.vertices.length > 0
                ? pt(ent.vertices[0].x, ent.vertices[0].y)
                : polarPoint(pc.arc.center, pc.arc.radius, a);
            const rot = alignWithCurve ? a + (pc.arc.clockwise ? -Math.PI / 2 : Math.PI / 2) : 0;
            placements.push({ pos, rot });
          }
          break;
        }
        acc += sl;
      }
    }
  } else if (ent.type === 'ellipse' || ent.type === 'spline') {
    const isClosed =
      ent.type === 'spline'
        ? ent.closed
        : ent.startAngle === undefined ||
          ent.endAngle === undefined ||
          Math.abs(ent.endAngle - ent.startAngle) >= TWO_PI - 1e-4;
    const pts = ent.type === 'ellipse' ? sampleEllipse(ent, 128) : sampleSplineEntity(ent, 24);
    if (pts.length < 2) return [];
    const cumLen = [0];
    for (let i = 1; i < pts.length; i++) cumLen.push(cumLen[i - 1] + dist(pts[i - 1], pts[i]));
    const totalLen = cumLen[cumLen.length - 1];
    if (totalLen < EPS) return [];
    for (const targetD of collectTargets(totalLen, isClosed)) {
      let segIdx = 0;
      while (segIdx < cumLen.length - 2 && cumLen[segIdx + 1] < targetD) segIdx++;
      const segLen = Math.max(1e-9, cumLen[segIdx + 1] - cumLen[segIdx]);
      const t = Math.max(0, Math.min(1, (targetD - cumLen[segIdx]) / segLen));
      const p0 = pts[segIdx];
      const p1 = pts[segIdx + 1];
      placements.push({
        pos: pt(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t),
        rot: alignWithCurve ? angleBetweenPoints(p0, p1) : 0,
      });
    }
  } else {
    return [];
  }

  const base = makeBaseProps(doc);
  return placements.map(({ pos, rot }) => ({
    ...base,
    id: createId(),
    type: 'insert',
    blockName,
    position: pos,
    scaleX: 1,
    scaleY: 1,
    rotation: rot,
  }));
}

const PEDIT_POINT_INDEXED_KINDS = new Set<ParametricConstraint['kind']>([
  'coincident',
  'smooth',
  'fix',
  'distance',
  'horizontalDist',
  'verticalDist',
]);

const PEDIT_EDGE_ONLY_KINDS = new Set<ParametricConstraint['kind']>([
  'parallel',
  'perpendicular',
  'equal',
  'collinear',
  'tangent',
  'angle',
]);

/**
 * Remap or prune parametric constraints referencing a polyline whose vertices/edges were
 * added, deleted, subdivided, or opened by `PEDIT` so stale indices never silently rebind
 * to replacement vertices or non-existent edges.
 */
function hasSolverAnchorPoints(ent: CadEntity, includeCenter: boolean): boolean {
  switch (ent.type) {
    case 'point':
    case 'line':
    case 'arc':
      return true;
    case 'circle':
      return includeCenter;
    case 'polyline':
      return ent.vertices.length > 0;
    case 'spline':
      return ent.points.length > 0;
    default:
      return false;
  }
}

export function remapPolylineConstraintsAfterTopologyChange(
  doc: CadDocument,
  beforePl: PolylineEntity,
  afterPl: PolylineEntity,
  vertexMap: ReadonlyMap<number, number>,
  edgeMap: ReadonlyMap<number, number>,
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
  lengthChangedEdges?: ReadonlySet<number>,
): CadDocument {
  const constraints = doc.constraints;
  if (!constraints || constraints.length === 0) return doc;
  const polyId = beforePl.id;
  let entByIdCache: Map<string, CadEntity> | null = null;
  const getEntityById = (id: string): CadEntity | undefined => {
    if (!entByIdCache) {
      entByIdCache = new Map(doc.entities.map((e) => [e.id, e]));
    }
    return entByIdCache.get(id);
  };
  const oldVertCount = beforePl.vertices.length;
  const newVertCount = afterPl.vertices.length;
  let isIdentityVertexMap = oldVertCount === newVertCount && vertexMap.size === oldVertCount;
  if (isIdentityVertexMap) {
    for (let i = 0; i < oldVertCount; i++) {
      if (vertexMap.get(i) !== i) {
        isIdentityVertexMap = false;
        break;
      }
    }
  }
  const isLengthSensitiveKind = (k: ParametricConstraint['kind']): boolean =>
    k === 'distance' || k === 'horizontalDist' || k === 'verticalDist' || k === 'equal';
  const isBulgedChordBroken = (k: ParametricConstraint['kind'], oldEdgeIdx: number, newEdgeIdx: number): boolean => {
    if (k !== 'horizontal' && k !== 'vertical') return false;
    if (!lengthChangedEdges?.has(oldEdgeIdx)) return false;
    const oldBulge = beforePl.vertices[oldEdgeIdx]?.bulge ?? 0;
    if (Math.abs(oldBulge) <= 1e-6) return false;
    const np0 = afterPl.vertices[newEdgeIdx];
    const np1 = afterPl.vertices[(newEdgeIdx + 1) % newVertCount];
    if (!np0 || !np1) return true;
    return k === 'horizontal' ? Math.abs(np1.y - np0.y) > 1e-6 : Math.abs(np1.x - np0.x) > 1e-6;
  };
  const tangentStillValidAfter = (c: ParametricConstraint, oldPolyEdge: number, newPolyEdge: number): boolean => {
    if (c.kind !== 'tangent' || c.entityIds.length !== 2) return true;
    const polySlot = c.entityIds[0] === polyId ? 0 : 1;
    const otherId = c.entityIds[1 - polySlot];
    const otherEnt = otherId === polyId ? afterPl : doc.entities.find((e) => e.id === otherId);
    const otherBefore = otherId === polyId ? beforePl : otherEnt;
    if (!otherEnt || !otherBefore) return true;
    const otherEdge = c.pointIndices?.[1 - polySlot] ?? 0;
    const beforeErr = maxFiniteTangentError(
      polySlot === 0 ? beforePl : otherBefore,
      polySlot === 0 ? otherBefore : beforePl,
      polySlot === 0 ? oldPolyEdge : otherEdge,
      polySlot === 0 ? otherEdge : oldPolyEdge,
    );
    const afterErr = maxFiniteTangentError(
      polySlot === 0 ? afterPl : otherEnt,
      polySlot === 0 ? otherEnt : afterPl,
      polySlot === 0 ? newPolyEdge : otherEdge,
      polySlot === 0 ? otherEdge : newPolyEdge,
    );
    return !(afterErr > 1e-3 && afterErr > beforeErr + 1e-4);
  };
  let changed = false;
  const nextConstraints: ParametricConstraint[] = [];

  for (const c of constraints) {
    if (!c.entityIds.includes(polyId)) {
      nextConstraints.push(c);
      continue;
    }

    const pts = c.pointIndices;
    if (c.kind === 'fix' && (!pts || pts.length === 0)) {
      nextConstraints.push(c);
      continue;
    }

    if (c.entityIds.length === 1) {
      if (c.kind === 'fix') {
        const mapped = vertexMap.get(pts![0]);
        if (mapped === undefined) {
          changed = true;
          continue;
        }
        if (mapped !== pts![0]) {
          changed = true;
          nextConstraints.push({ ...c, pointIndices: [mapped] });
        } else {
          nextConstraints.push(c);
        }
        continue;
      }

      if (!pts || pts.length === 0) {
        const mappedEdge = edgeMap.get(0);
        if (
          mappedEdge === undefined ||
          (isLengthSensitiveKind(c.kind) && lengthChangedEdges?.has(0)) ||
          isBulgedChordBroken(c.kind, 0, mappedEdge)
        ) {
          changed = true;
          continue;
        }
        if (mappedEdge !== 0 && newVertCount > 0) {
          changed = true;
          nextConstraints.push({
            ...c,
            pointIndices: c.kind === 'angle' ? [mappedEdge] : [mappedEdge, (mappedEdge + 1) % newVertCount],
          });
        } else {
          nextConstraints.push(c);
        }
        continue;
      }
      if (pts.length >= 2) {
        const i0 = pts[0];
        const i1 = pts[1];
        let oldEdgeIdx = -1;
        let reversedEdge = false;
        if (oldVertCount >= 2) {
          if ((i0 + 1) % oldVertCount === i1 && (beforePl.closed || i0 < oldVertCount - 1)) {
            oldEdgeIdx = i0;
          } else if ((i1 + 1) % oldVertCount === i0 && (beforePl.closed || i1 < oldVertCount - 1)) {
            oldEdgeIdx = i1;
            reversedEdge = true;
          }
        }
        if (oldEdgeIdx !== -1) {
          const mappedEdge = edgeMap.get(oldEdgeIdx);
          if (
            mappedEdge === undefined ||
            newVertCount < 2 ||
            (isLengthSensitiveKind(c.kind) && lengthChangedEdges?.has(oldEdgeIdx)) ||
            isBulgedChordBroken(c.kind, oldEdgeIdx, mappedEdge)
          ) {
            changed = true;
            continue;
          }
          const newEnd = (mappedEdge + 1) % newVertCount;
          const nextPair = reversedEdge ? [newEnd, mappedEdge] : [mappedEdge, newEnd];
          if (nextPair[0] !== i0 || nextPair[1] !== i1) {
            changed = true;
            nextConstraints.push({ ...c, pointIndices: nextPair });
          } else {
            nextConstraints.push(c);
          }
          continue;
        }
        const m0 = vertexMap.get(i0);
        const m1 = vertexMap.get(i1);
        if (m0 === undefined || m1 === undefined || m0 === m1) {
          changed = true;
          continue;
        }
        if (m0 !== i0 || m1 !== i1) {
          changed = true;
          nextConstraints.push({ ...c, pointIndices: [m0, m1] });
        } else {
          nextConstraints.push(c);
        }
        continue;
      }
      const mappedEdge = edgeMap.get(pts[0]);
      if (mappedEdge === undefined || (isLengthSensitiveKind(c.kind) && lengthChangedEdges?.has(pts[0]))) {
        changed = true;
        continue;
      }
      if (mappedEdge !== pts[0]) {
        changed = true;
        nextConstraints.push({ ...c, pointIndices: [mappedEdge] });
      } else {
        nextConstraints.push(c);
      }
      continue;
    }

    if (c.kind === 'symmetric') {
      const mirroredTopologyChanged =
        (c.entityIds[0] === polyId || c.entityIds[1] === polyId) &&
        (oldVertCount !== newVertCount || beforePl.closed !== afterPl.closed || !isIdentityVertexMap);
      const axisEdgeChanged = c.entityIds[2] === polyId && edgeMap.get(0) !== 0;
      if (mirroredTopologyChanged || axisEdgeChanged) {
        changed = true;
        continue;
      }
      nextConstraints.push(c);
      continue;
    }

    const isPointIndexed =
      PEDIT_POINT_INDEXED_KINDS.has(c.kind) ||
      ((c.kind === 'horizontal' || c.kind === 'vertical') && c.entityIds.length >= 2);
    const isEdgeIndexed = PEDIT_EDGE_ONLY_KINDS.has(c.kind);

    if (!pts || pts.length === 0) {
      if (isEdgeIndexed) {
        const mappedEdge = edgeMap.get(0);
        if (
          mappedEdge === undefined ||
          (isLengthSensitiveKind(c.kind) && lengthChangedEdges?.has(0)) ||
          !tangentStillValidAfter(c, 0, mappedEdge)
        ) {
          changed = true;
          continue;
        }
        if (mappedEdge !== 0) {
          changed = true;
          nextConstraints.push({
            ...c,
            pointIndices: c.entityIds.map((eid) => (eid === polyId ? mappedEdge : 0)),
          });
        } else {
          nextConstraints.push(c);
        }
        continue;
      }
      if (vertexMap.size === 0) {
        changed = true;
        continue;
      }
      // Solver only performs closest-point lookup for `coincident` and `smooth`; all other point-indexed
      // multi-entity constraints (`distance`, `horizontalDist`, `verticalDist`, `horizontal`, `vertical`) default to index 0!
      if (c.kind !== 'coincident' && c.kind !== 'smooth') {
        const mapped0 = vertexMap.get(0);
        if (mapped0 === undefined) {
          changed = true;
          continue;
        }
        if (mapped0 === 0) {
          nextConstraints.push(c);
        } else {
          changed = true;
          nextConstraints.push({
            ...c,
            pointIndices: c.entityIds.map((eid) => {
              if (eid === polyId) return mapped0;
              const other = doc.entities.find((e) => e.id === eid);
              return other && (other.type === 'circle' || other.type === 'arc') ? 2 : 0;
            }),
          });
        }
        continue;
      }
      if (c.entityIds.length === 2 && isPointIndexed) {
        const polySlot = c.entityIds[0] === polyId ? 0 : 1;
        const otherId = c.entityIds[1 - polySlot];
        const otherEnt = otherId === polyId ? beforePl : getEntityById(otherId);
        const includeCenter = c.kind === 'coincident';
        if (!otherEnt || !hasSolverAnchorPoints(otherEnt, includeCenter)) {
          changed = true;
          continue;
        }
        // `coincident` / `smooth`: if every vertex kept its exact index (e.g. PEDIT Open), keep valid constraints unchanged in O(1)!
        if (isIdentityVertexMap) {
          nextConstraints.push(c);
          continue;
        }
        let bestPolyIdx = -1;
        let bestOtherIdx = 0;
        if (resolveUnindexedPair) {
          const [iA, iB] = resolveUnindexedPair(
            polySlot === 0 ? beforePl : otherEnt,
            polySlot === 0 ? otherEnt : beforePl,
            includeCenter,
          );
          bestPolyIdx = polySlot === 0 ? iA : iB;
          bestOtherIdx = polySlot === 0 ? iB : iA;
        } else {
          const otherPts: Array<{ idx: number; p: Point2D }> =
            otherEnt.type === 'point'
              ? [{ idx: 0, p: otherEnt.position }]
              : otherEnt.type === 'line'
                ? [{ idx: 0, p: otherEnt.p1 }, { idx: 1, p: otherEnt.p2 }]
                : otherEnt.type === 'circle'
                  ? includeCenter ? [{ idx: 2, p: otherEnt.center }] : []
                  : otherEnt.type === 'arc'
                    ? [
                        {
                          idx: 0,
                          p: pt(
                            otherEnt.center.x + otherEnt.radius * Math.cos(otherEnt.startAngle),
                            otherEnt.center.y + otherEnt.radius * Math.sin(otherEnt.startAngle),
                          ),
                        },
                        {
                          idx: 1,
                          p: pt(
                            otherEnt.center.x + otherEnt.radius * Math.cos(otherEnt.endAngle),
                            otherEnt.center.y + otherEnt.radius * Math.sin(otherEnt.endAngle),
                          ),
                        },
                        ...(includeCenter ? [{ idx: 2, p: otherEnt.center }] : []),
                      ]
                    : otherEnt.type === 'polyline'
                      ? otherEnt.vertices.map((v, i) => ({ idx: i, p: v }))
                      : otherEnt.type === 'spline' && otherEnt.points.length > 0
                        ? [
                            { idx: 0, p: otherEnt.points[0] },
                            { idx: 1, p: otherEnt.points[otherEnt.points.length - 1] },
                          ]
                        : [];
          let bestD = Infinity;
          for (let i = 0; i < beforePl.vertices.length; i++) {
            const vp = beforePl.vertices[i];
            for (const op of otherPts) {
              if (otherId === polyId && op.idx === i) continue;
              const d = dist(vp, op.p);
              if (d < bestD) {
                bestD = d;
                bestPolyIdx = i;
                bestOtherIdx = op.idx;
              }
            }
          }
        }
        const mappedPoly = vertexMap.get(bestPolyIdx);
        const mappedOther = otherId === polyId ? vertexMap.get(bestOtherIdx) : bestOtherIdx;
        if (mappedPoly === undefined || mappedOther === undefined) {
          changed = true;
          continue;
        }
        const nextIdx = polySlot === 0 ? [mappedPoly, mappedOther] : [mappedOther, mappedPoly];
        changed = true;
        nextConstraints.push({ ...c, pointIndices: nextIdx });
        continue;
      }
      changed = true;
      continue;
    }

    let valid = true;
    let slotChanged = false;
    const nextIdx = c.entityIds.map((eid, slot) => {
      const oldIdx = pts[slot] ?? 0;
      if (eid !== polyId) return oldIdx;
      if (!isPointIndexed && isLengthSensitiveKind(c.kind) && lengthChangedEdges?.has(oldIdx)) {
        valid = false;
        return oldIdx;
      }
      const mapped = isPointIndexed ? vertexMap.get(oldIdx) : edgeMap.get(oldIdx);
      if (mapped === undefined) {
        valid = false;
        return oldIdx;
      }
      if (!isPointIndexed && c.kind === 'tangent' && !tangentStillValidAfter(c, oldIdx, mapped)) {
        valid = false;
        return oldIdx;
      }
      if (mapped !== oldIdx) slotChanged = true;
      return mapped;
    });
    if (!valid) {
      changed = true;
      continue;
    }
    if (slotChanged) {
      changed = true;
      nextConstraints.push({ ...c, pointIndices: nextIdx });
    } else {
      nextConstraints.push(c);
    }
  }

  return changed ? { ...doc, constraints: nextConstraints } : doc;
}

/**
 * Build a 2D KD-tree over `targetVerts` and return a map of every vertex index `i` in `sourceVerts`
 * that has a UNIQUE match `j` in `targetVerts` within `tol` in guaranteed O((V1 + V2) log V2) worst-case time
 * (immune to same-X bands, microscopic clusters, and collinear adversarial distributions!).
 */
let lastVertexMatchWorkSteps = 0;

/** Reset/read deterministic KD-tree build + query work count for `findUniqueVertexMatchMap`. */
export function resetVertexMatchWorkSteps(): void {
  lastVertexMatchWorkSteps = 0;
}

export function getLastVertexMatchWorkSteps(): number {
  return lastVertexMatchWorkSteps;
}

export function findUniqueVertexMatchMap(
  sourceVerts: readonly Point2D[],
  targetVerts: readonly Point2D[],
  tol = 1e-6,
): Map<number, number> {
  let workSteps = 0;
  const vertexMap = new Map<number, number>();
  const newN = targetVerts.length;
  const oldN = sourceVerts.length;
  if (oldN === 0 || newN === 0) {
    return vertexMap;
  }

  const px = new Float64Array(newN);
  const py = new Float64Array(newN);
  const order = new Int32Array(newN);
  for (let j = 0; j < newN; j++) {
    px[j] = targetVerts[j].x;
    py[j] = targetVerts[j].y;
    order[j] = j;
  }

  const maxNodes = Math.max(1, 2 * Math.ceil(newN / 8) + 4);
  const nodeMinX = new Float64Array(maxNodes);
  const nodeMaxX = new Float64Array(maxNodes);
  const nodeMinY = new Float64Array(maxNodes);
  const nodeMaxY = new Float64Array(maxNodes);
  const nodeStart = new Int32Array(maxNodes);
  const nodeEnd = new Int32Array(maxNodes);
  const nodeLeft = new Int32Array(maxNodes);
  const nodeRight = new Int32Array(maxNodes);
  let nodeCount = 0;

  const nthSelect = (lo: number, hi: number, target: number, coords: Float64Array) => {
    let left = lo;
    let right = hi - 1;
    while (left < right) {
      const mid = (left + right) >>> 1;
      const pivotVal = coords[order[mid]];
      let i = left;
      let j = right;
      while (i <= j) {
        while (coords[order[i]] < pivotVal) i++;
        while (coords[order[j]] > pivotVal) j--;
        if (i <= j) {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          i++;
          j--;
        }
      }
      if (target <= j) right = j;
      else if (target >= i) left = i;
      else break;
    }
  };

  const buildNode = (lo: number, hi: number): number => {
    const id = nodeCount++;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = lo; k < hi; k++) {
      workSteps++;
      const idx = order[k];
      const x = px[idx];
      const y = py[idx];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    nodeMinX[id] = minX;
    nodeMaxX[id] = maxX;
    nodeMinY[id] = minY;
    nodeMaxY[id] = maxY;
    nodeStart[id] = lo;
    nodeEnd[id] = hi;
    if (hi - lo <= 16 || (maxX - minX === 0 && maxY - minY === 0)) {
      nodeLeft[id] = -1;
      nodeRight[id] = -1;
      return id;
    }
    const mid = (lo + hi) >>> 1;
    const coords = maxX - minX >= maxY - minY ? px : py;
    nthSelect(lo, hi, mid, coords);
    nodeLeft[id] = buildNode(lo, mid);
    nodeRight[id] = buildNode(mid, hi);
    return id;
  };

  const root = buildNode(0, newN);
  const stack = new Int32Array(128);
  const tolSq = tol * tol;

  for (let i = 0; i < oldN; i++) {
    const vx = sourceVerts[i].x;
    const vy = sourceVerts[i].y;
    let match = -1;
    let ambiguous = false;
    let sp = 0;
    stack[sp++] = root;
    while (sp > 0 && !ambiguous) {
      workSteps++;
      const u = stack[--sp];
      // Exact squared Euclidean distance from (vx, vy) to node AABB (prunes diagonal non-matching clusters in O(1)!)
      const dxBox = vx < nodeMinX[u] ? nodeMinX[u] - vx : vx > nodeMaxX[u] ? vx - nodeMaxX[u] : 0;
      const dyBox = vy < nodeMinY[u] ? nodeMinY[u] - vy : vy > nodeMaxY[u] ? vy - nodeMaxY[u] : 0;
      if (dxBox * dxBox + dyBox * dyBox > tolSq) {
        continue;
      }
      const l = nodeLeft[u];
      if (l === -1) {
        const end = nodeEnd[u];
        for (let k = nodeStart[u]; k < end; k++) {
          workSteps++;
          const j = order[k];
          const dx = vx - px[j];
          const dy = vy - py[j];
          if (dx * dx + dy * dy <= tolSq) {
            if (match !== -1) {
              ambiguous = true;
              break;
            }
            match = j;
          }
        }
      } else {
        stack[sp++] = nodeRight[u];
        stack[sp++] = l;
      }
    }
    if (match !== -1 && !ambiguous) vertexMap.set(i, match);
  }
  lastVertexMatchWorkSteps += workSteps;
  return vertexMap;
}

function buildPolyGeometryMaps(
  beforePl: PolylineEntity,
  afterPl: PolylineEntity,
): {
  vertexMap: Map<number, number>;
  edgeMap: Map<number, number>;
  lengthChangedEdges: Set<number>;
  isIdentityVertexMap: boolean;
} {
  const tol = 1e-6;
  const oldN = beforePl.vertices.length;
  const newN = afterPl.vertices.length;
  const vertexMap = findUniqueVertexMatchMap(beforePl.vertices, afterPl.vertices, tol);
  let isIdentityVertexMap = oldN === newN && vertexMap.size === oldN;
  if (isIdentityVertexMap) {
    for (let i = 0; i < oldN; i++) {
      if (vertexMap.get(i) !== i) {
        isIdentityVertexMap = false;
        break;
      }
    }
  }
  const edgeMap = new Map<number, number>();
  const lengthChangedEdges = new Set<number>();
  const oldEdgeCount = beforePl.closed ? oldN : Math.max(0, oldN - 1);
  const newEdgeCount = afterPl.closed ? newN : Math.max(0, newN - 1);
  for (let e = 0; e < oldEdgeCount; e++) {
    const mStart = vertexMap.get(e);
    const mEnd = vertexMap.get((e + 1) % oldN);
    if (mStart !== undefined && mEnd !== undefined && mStart < newEdgeCount && (mStart + 1) % newN === mEnd) {
      const oldBulge = beforePl.vertices[e]?.bulge ?? 0;
      const newBulge = afterPl.vertices[mStart]?.bulge ?? 0;
      if (Math.abs(oldBulge - newBulge) <= 1e-6) {
        edgeMap.set(e, mStart);
      }
      continue;
    }
    // Preserve collinear, same-direction straight edges AND same-circle shortened/extended bulged arc edges
    // when only one endpoint slid along the curve (e.g. EXTEND / TRIM), while flagging `lengthChangedEdges`
    // so length-sensitive constraints (`distance`/`equal`) are still dropped!
    if ((mStart !== undefined) !== (mEnd !== undefined) && newEdgeCount > 0) {
      const candNewEdge =
        mStart !== undefined
          ? mStart < newEdgeCount
            ? mStart
            : -1
          : mEnd! > 0
            ? mEnd! - 1
            : afterPl.closed
              ? newN - 1
              : -1;
      if (candNewEdge < 0 || candNewEdge >= newEdgeCount) continue;
      const oldBulge = beforePl.vertices[e]?.bulge ?? 0;
      const newBulge = afterPl.vertices[candNewEdge]?.bulge ?? 0;
      const op1 = beforePl.vertices[e];
      const op2 = beforePl.vertices[(e + 1) % oldN];
      const np1 = afterPl.vertices[candNewEdge];
      const np2 = afterPl.vertices[(candNewEdge + 1) % newN];
      if (Math.abs(oldBulge) <= 1e-6 && Math.abs(newBulge) <= 1e-6) {
        const odx = op2.x - op1.x;
        const ody = op2.y - op1.y;
        const ndx = np2.x - np1.x;
        const ndy = np2.y - np1.y;
        const olen = Math.hypot(odx, ody);
        const nlen = Math.hypot(ndx, ndy);
        if (olen > 1e-9 && nlen > 1e-9) {
          const dot = (odx * ndx + ody * ndy) / (olen * nlen);
          const cross = Math.abs(odx * ndy - ody * ndx) / (olen * nlen);
          if (dot > 1 - 1e-6 && cross < 1e-6) {
            edgeMap.set(e, candNewEdge);
            lengthChangedEdges.add(e);
          }
        }
      } else if (Math.abs(oldBulge) > 1e-6 && Math.abs(newBulge) > 1e-6) {
        const oldArc = bulgeToArc(op1, op2, oldBulge);
        const newArc = bulgeToArc(np1, np2, newBulge);
        if (
          oldArc &&
          newArc &&
          oldArc.clockwise === newArc.clockwise &&
          dist(oldArc.center, newArc.center) <= 1e-4 &&
          Math.abs(oldArc.radius - newArc.radius) <= 1e-4
        ) {
          edgeMap.set(e, candNewEdge);
          lengthChangedEdges.add(e);
        }
      }
    }
  }
  return { vertexMap, edgeMap, lengthChangedEdges, isIdentityVertexMap };
}

/**
 * Derive exact surviving `vertexMap` and `edgeMap` in O(V log V) via a 2D KD-tree whenever a polyline
 * retains its ID across a topology-changing edit (TRIM, FILLET Polyline, BREAK, LISP entmod, etc.),
 * then remap surviving constraints and prune any referencing cut/replaced vertices or edges.
 */
export function remapPolylineConstraintsByGeometryMatch(
  doc: CadDocument,
  beforePl: PolylineEntity,
  afterPl: PolylineEntity,
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): CadDocument {
  if (!doc.constraints || doc.constraints.length === 0) return doc;
  if (!doc.constraints.some((c) => c.entityIds.includes(beforePl.id))) return doc;
  const { vertexMap, edgeMap, lengthChangedEdges } = buildPolyGeometryMaps(beforePl, afterPl);
  return remapPolylineConstraintsAfterTopologyChange(
    doc,
    beforePl,
    afterPl,
    vertexMap,
    edgeMap,
    resolveUnindexedPair,
    lengthChangedEdges,
  );
}

/**
 * Remap constraints when a middle `TRIM` splits an open or closed polyline into multiple surviving pieces
 * (`pieces[0]` keeps `beforePl.id`, `pieces[1..n]` have new IDs): transfers surviving vertex/edge constraints
 * and matching `tangent` constraints onto whichever surviving piece contains them!
 */
export function remapPolylineConstraintsAfterSplitTrim(
  doc: CadDocument,
  beforePl: PolylineEntity,
  pieces: readonly PolylineEntity[],
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): CadDocument {
  if (pieces.length < 2) {
    return pieces.length === 1
      ? remapPolylineConstraintsByGeometryMatch(doc, beforePl, pieces[0], resolveUnindexedPair)
      : doc;
  }
  const constraints = doc.constraints;
  if (!constraints || constraints.length === 0) return doc;
  const polyId = beforePl.id;
  if (!constraints.some((c) => c.entityIds.includes(polyId))) return doc;

  const pieceInfos = pieces.map((pc) => ({
    pl: pc,
    ...buildPolyGeometryMaps(beforePl, pc),
  }));
  // O(E) single lookup table so per-constraint probing only touches the 1-3 entities referenced by `c` (never copying 50k entities!).
  const entById = new Map<string, CadEntity>();
  for (const e of doc.entities) entById.set(e.id, e);
  const crossPieceEdgeKinds = new Set<ParametricConstraint['kind']>([
    'perpendicular',
    'parallel',
    'collinear',
    'angle',
    'equal',
  ]);

  // Lazy 2D KD-tree over `beforePl.vertices` so legacy unindexed coincidences resolve in O(log V) ONCE per constraint
  // (never rescanning all vertices of `beforePl` per piece or linearly per constraint!).
  let nearestBeforeVertex: ((qx: number, qy: number) => { idx: number; d: number }) | null = null;
  const getNearestBeforeVertex = (): ((qx: number, qy: number) => { idx: number; d: number }) => {
    if (nearestBeforeVertex) return nearestBeforeVertex;
    const verts = beforePl.vertices;
    const n = verts.length;
    if (n === 0) {
      nearestBeforeVertex = () => ({ idx: -1, d: Infinity });
      return nearestBeforeVertex;
    }
    const px = new Float64Array(n);
    const py = new Float64Array(n);
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      px[i] = verts[i].x;
      py[i] = verts[i].y;
      order[i] = i;
    }
    const maxNodes = Math.max(1, 2 * n);
    const nodeMinX = new Float64Array(maxNodes);
    const nodeMaxX = new Float64Array(maxNodes);
    const nodeMinY = new Float64Array(maxNodes);
    const nodeMaxY = new Float64Array(maxNodes);
    const nodeLeft = new Int32Array(maxNodes);
    const nodeRight = new Int32Array(maxNodes);
    const nodeStart = new Int32Array(maxNodes);
    const nodeEnd = new Int32Array(maxNodes);
    let nodeCount = 0;
    const nthSelect = (lo: number, hi: number, k: number, coords: Float64Array) => {
      let l = lo;
      let r = hi - 1;
      while (l < r) {
        const pivot = coords[order[(l + r) >>> 1]];
        let i = l;
        let j = r;
        while (i <= j) {
          while (coords[order[i]] < pivot) i++;
          while (coords[order[j]] > pivot) j--;
          if (i <= j) {
            const tmp = order[i];
            order[i] = order[j];
            order[j] = tmp;
            i++;
            j--;
          }
        }
        if (j < k) l = i;
        if (k < i) r = j;
      }
    };
    const build = (lo: number, hi: number): number => {
      const id = nodeCount++;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = lo; i < hi; i++) {
        const idx = order[i];
        const x = px[idx];
        const y = py[idx];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      nodeMinX[id] = minX; nodeMaxX[id] = maxX; nodeMinY[id] = minY; nodeMaxY[id] = maxY;
      nodeStart[id] = lo; nodeEnd[id] = hi;
      if (hi - lo <= 16 || (maxX - minX === 0 && maxY - minY === 0)) {
        nodeLeft[id] = -1; nodeRight[id] = -1;
        return id;
      }
      const mid = (lo + hi) >>> 1;
      nthSelect(lo, hi, mid, maxX - minX >= maxY - minY ? px : py);
      nodeLeft[id] = build(lo, mid);
      nodeRight[id] = build(mid, hi);
      return id;
    };
    const root = build(0, n);
    const stack = new Int32Array(128);
    const boxDist = (u: number, qx: number, qy: number): number => {
      const dx = qx < nodeMinX[u] ? nodeMinX[u] - qx : qx > nodeMaxX[u] ? qx - nodeMaxX[u] : 0;
      const dy = qy < nodeMinY[u] ? nodeMinY[u] - qy : qy > nodeMaxY[u] ? qy - nodeMaxY[u] : 0;
      // Apply the same floating-point lower-bound margin as `solver.ts:358` so non-monotonic 1-ULP
      // `Math.hypot` rounding on V8/Node can never falsely prune a subtree containing a closer vertex!
      const raw = dx === 0 ? dy : dy === 0 ? dx : Math.hypot(dx, dy);
      return Math.max(0, raw * (1 - 2e-15) - 2 * Number.MIN_VALUE);
    };
    nearestBeforeVertex = (qx: number, qy: number) => {
      let bestIdx = -1;
      let bestD = Infinity;
      let sp = 0;
      stack[sp++] = root;
      while (sp > 0) {
        const u = stack[--sp];
        if (boxDist(u, qx, qy) > bestD) continue;
        const l = nodeLeft[u];
        if (l === -1) {
          const end = nodeEnd[u];
          for (let k = nodeStart[u]; k < end; k++) {
            const j = order[k];
            const dx = Math.abs(qx - px[j]);
            if (dx > bestD && dx * (1 - 2e-15) - 2 * Number.MIN_VALUE > bestD) continue;
            const dy = Math.abs(qy - py[j]);
            if (dy > bestD && dy * (1 - 2e-15) - 2 * Number.MIN_VALUE > bestD) continue;
            // Match `solver.ts` `closestIndices` (`Math.hypot` Euclidean distance + exact lowest-index tie-breaking) 1:1.
            const d = Math.hypot(dx, dy);
            if (d < bestD || (d === bestD && (bestIdx === -1 || j < bestIdx))) {
              bestD = d;
              bestIdx = j;
            }
          }
        } else {
          const r = nodeRight[u];
          const dl = boxDist(l, qx, qy);
          const dr = boxDist(r, qx, qy);
          if (dl <= dr) {
            if (dr <= bestD) stack[sp++] = r;
            if (dl <= bestD) stack[sp++] = l;
          } else {
            if (dl <= bestD) stack[sp++] = l;
            if (dr <= bestD) stack[sp++] = r;
          }
        }
      }
      return { idx: bestIdx, d: bestD };
    };
    return nearestBeforeVertex;
  };
  const extractOtherPoints = (ent: CadEntity, includeCenter: boolean): Array<{ idx: number; p: Point2D }> => {
    if (ent.type === 'point') return [{ idx: 0, p: ent.position }];
    if (ent.type === 'line') return [{ idx: 0, p: ent.p1 }, { idx: 1, p: ent.p2 }];
    if (ent.type === 'circle') return includeCenter ? [{ idx: 2, p: ent.center }] : [];
    if (ent.type === 'arc') {
      const pts: Array<{ idx: number; p: Point2D }> = [
        { idx: 0, p: pt(ent.center.x + ent.radius * Math.cos(ent.startAngle), ent.center.y + ent.radius * Math.sin(ent.startAngle)) },
        { idx: 1, p: pt(ent.center.x + ent.radius * Math.cos(ent.endAngle), ent.center.y + ent.radius * Math.sin(ent.endAngle)) },
      ];
      if (includeCenter) pts.push({ idx: 2, p: ent.center });
      return pts;
    }
    if (ent.type === 'polyline') return ent.vertices.map((v, i) => ({ idx: i, p: v }));
    if (ent.type === 'spline' && ent.points.length >= 1) {
      return [
        { idx: 0, p: ent.points[0] },
        { idx: 1, p: ent.points[ent.points.length - 1] },
      ];
    }
    return [];
  };

  let changed = false;
  const outCons: ParametricConstraint[] = [];
  for (const c of constraints) {
    if (!c.entityIds.includes(polyId)) {
      outCons.push(c);
      continue;
    }
    if (c.kind === 'symmetric' && (c.entityIds[0] === polyId || c.entityIds[1] === polyId)) {
      changed = true;
      continue;
    }
    // Fast O(log V) single-pass resolution for legacy unindexed `coincident` / `smooth` (resolved ONCE against `beforePl`,
    // then mapped to surviving piece in O(1) instead of rescanning `beforePl` for every candidate piece!).
    if (
      (!c.pointIndices || c.pointIndices.length === 0) &&
      c.entityIds.length === 2 &&
      (c.kind === 'coincident' || c.kind === 'smooth') &&
      c.entityIds[0] !== c.entityIds[1]
    ) {
      const polySlot = c.entityIds[0] === polyId ? 0 : 1;
      const otherEnt = entById.get(c.entityIds[1 - polySlot]);
      if (!otherEnt) {
        changed = true;
        continue;
      }
      const includeCenter = c.kind === 'coincident';
      // Drop degenerate unindexed constraints against partners with zero solver points (e.g. circle+smooth, ellipse)
      // identically across both small (<32) and large (>=32) polylines — while keeping 1-point splines (`points.length >= 1`)!
      if (!hasSolverAnchorPoints(otherEnt, includeCenter)) {
        changed = true;
        continue;
      }
      let bestPolyIdx = -1;
      let bestOtherIdx = 0;
      // Use the O(log V) KD-tree directly for large polylines against non-polyline entities AND small polylines (<16 verts)
      // even when `resolveUnindexedPair` is provided, because `solver.ts` `closestIndices` uses a linear scan when either side has <16 points!
      const useFastKdTree =
        !resolveUnindexedPair ||
        (beforePl.vertices.length >= 32 && (otherEnt.type !== 'polyline' || otherEnt.vertices.length < 16));
      if (!useFastKdTree && resolveUnindexedPair) {
        const [iA, iB] = resolveUnindexedPair(
          polySlot === 0 ? beforePl : otherEnt,
          polySlot === 0 ? otherEnt : beforePl,
          includeCenter,
        );
        bestPolyIdx = polySlot === 0 ? iA : iB;
        bestOtherIdx = polySlot === 0 ? iB : iA;
      } else {
        const query = getNearestBeforeVertex();
        let bestD = Infinity;
        for (const op of extractOtherPoints(otherEnt, includeCenter)) {
          const hit = query(op.p.x, op.p.y);
          if (
            hit.idx !== -1 &&
            (hit.d < bestD || (hit.d === bestD && polySlot === 0 && hit.idx < bestPolyIdx))
          ) {
            bestD = hit.d;
            bestPolyIdx = hit.idx;
            bestOtherIdx = op.idx;
          }
        }
      }
      let mappedRes: ParametricConstraint | null = null;
      if (bestPolyIdx >= 0) {
        for (let pi = 0; pi < pieceInfos.length; pi++) {
          const m = pieceInfos[pi].vertexMap.get(bestPolyIdx);
          if (m !== undefined) {
            mappedRes = {
              ...c,
              entityIds: polySlot === 0 ? [pieceInfos[pi].pl.id, otherEnt.id] : [otherEnt.id, pieceInfos[pi].pl.id],
              pointIndices: polySlot === 0 ? [m, bestOtherIdx] : [bestOtherIdx, m],
            };
            break;
          }
        }
      }
      changed = true;
      if (mappedRes) outCons.push(mappedRes);
      continue;
    }

    const otherEnts: CadEntity[] = [];
    const seenOther = new Set<string>();
    for (const eid of c.entityIds) {
      if (eid === polyId || seenOther.has(eid)) continue;
      seenOther.add(eid);
      const oe = entById.get(eid);
      if (oe) otherEnts.push(oe);
    }
    // Try remapping this constraint onto each surviving piece (preferring piece 0, then piece 1..n)
    let remappedC: ParametricConstraint | null = null;
    for (let pi = 0; pi < pieceInfos.length; pi++) {
      const info = pieceInfos[pi];
      const probePl: PolylineEntity = pi === 0 ? info.pl : { ...info.pl, id: polyId };
      const probeDoc: CadDocument = {
        ...doc,
        entities: otherEnts.length > 0 ? [probePl, ...otherEnts] : [probePl],
        constraints: [c],
      };
      const res = remapPolylineConstraintsAfterTopologyChange(
        probeDoc,
        beforePl,
        probePl,
        info.vertexMap,
        info.edgeMap,
        resolveUnindexedPair,
        info.lengthChangedEdges,
      );
      const nextList = res.constraints ?? [];
      if (nextList.length > 0) {
        const mapped = nextList[0];
        remappedC =
          pi === 0
            ? mapped
            : {
                ...mapped,
                entityIds: mapped.entityIds.map((eid) => (eid === polyId ? info.pl.id : eid)),
              };
        break;
      }
    }
    // Cross-piece self-constraint transfer (e.g. `perpendicular`/`parallel`/`collinear`/`angle`/`equal`
    // between two edges of the same polyline that ended up on different surviving pieces!).
    if (
      !remappedC &&
      c.entityIds.length === 2 &&
      c.entityIds[0] === polyId &&
      c.entityIds[1] === polyId &&
      crossPieceEdgeKinds.has(c.kind)
    ) {
      const oldE0 = c.pointIndices?.[0] ?? 0;
      const oldE1 = c.pointIndices?.[1] ?? 0;
      let hit0: { pi: number; mapped: number } | null = null;
      let hit1: { pi: number; mapped: number } | null = null;
      for (let pi = 0; pi < pieceInfos.length; pi++) {
        const info = pieceInfos[pi];
        if (!hit0) {
          const m0 = info.edgeMap.get(oldE0);
          if (m0 !== undefined && (c.kind !== 'equal' || !info.lengthChangedEdges.has(oldE0))) {
            hit0 = { pi, mapped: m0 };
          }
        }
        if (!hit1) {
          const m1 = info.edgeMap.get(oldE1);
          if (m1 !== undefined && (c.kind !== 'equal' || !info.lengthChangedEdges.has(oldE1))) {
            hit1 = { pi, mapped: m1 };
          }
        }
      }
      if (hit0 && hit1) {
        remappedC = {
          ...c,
          entityIds: [pieceInfos[hit0.pi].pl.id, pieceInfos[hit1.pi].pl.id],
          pointIndices: [hit0.mapped, hit1.mapped],
        };
      }
    }
    if (remappedC) {
      if (remappedC !== c) changed = true;
      outCons.push(remappedC);
    } else {
      changed = true;
    }
  }
  return changed ? { ...doc, constraints: outCons } : doc;
}

function constraintsEqualByValue(a: ParametricConstraint | undefined, b: ParametricConstraint): boolean {
  if (!a) return false;
  if (a === b) return true;
  if (a.id !== b.id || a.kind !== b.kind || a.entityIds.length !== b.entityIds.length) return false;
  for (let k = 0; k < a.entityIds.length; k++) {
    if (a.entityIds[k] !== b.entityIds[k]) return false;
  }
  const ap = a.pointIndices;
  const bp = b.pointIndices;
  const al = ap?.length ?? 0;
  const bl = bp?.length ?? 0;
  if (al !== bl) return false;
  for (let k = 0; k < al; k++) {
    if (ap![k] !== bp![k]) return false;
  }
  return true;
}

/**
 * Central commit safety net: if any command, `GEOMETRYDOCTOR`, JS plugin, or LISP script changes one or
 * more constrained polylines' vertex count or `closed` flag while preserving their IDs, simultaneously
 * resolve legacy unindexed pairs against pre-edit geometry and remap/prune every still-unremapped
 * constraint (checked per-constraint by value so `structuredClone` and partial deletions never bypass it!).
 */
export function pruneStalePolylineTopologyConstraints(
  prevDoc: CadDocument,
  nextDoc: CadDocument,
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): CadDocument {
  const prevCons = prevDoc.constraints;
  const nextCons = nextDoc.constraints;
  if (
    nextDoc.entities === prevDoc.entities ||
    !prevCons ||
    prevCons.length === 0 ||
    !nextCons ||
    nextCons.length === 0
  ) {
    return nextDoc;
  }
  const constrainedIds = new Set<string>();
  for (const c of nextCons) {
    for (const eid of c.entityIds) constrainedIds.add(eid);
  }
  const prevById = new Map<string, CadEntity>();
  for (const e of prevDoc.entities) prevById.set(e.id, e);

  interface ChangedPolyInfo {
    beforePl: PolylineEntity;
    afterPl: PolylineEntity;
    vertexMap: Map<number, number>;
    edgeMap: Map<number, number>;
    lengthChangedEdges: Set<number>;
    isIdentityVertexMap: boolean;
  }
  const changedPolys = new Map<string, ChangedPolyInfo>();
  for (const e of nextDoc.entities) {
    if (e.type !== 'polyline' || !constrainedIds.has(e.id)) continue;
    const prevE = prevById.get(e.id);
    if (!prevE || prevE.type !== 'polyline' || prevE === e) continue;
    if (prevE.vertices.length !== e.vertices.length || prevE.closed !== e.closed) {
      const maps = buildPolyGeometryMaps(prevE, e);
      changedPolys.set(e.id, { beforePl: prevE, afterPl: e, ...maps });
    }
  }
  if (changedPolys.size === 0) return nextDoc;

  const prevConById = new Map<string, ParametricConstraint>();
  for (const c of prevCons) prevConById.set(c.id, c);

  let changed = false;
  const outCons: ParametricConstraint[] = [];
  for (const c of nextCons) {
    const touchedPolys = c.entityIds.filter((eid) => changedPolys.has(eid));
    if (touchedPolys.length === 0) {
      outCons.push(c);
      continue;
    }
    // Check per-constraint by value: if the command already remapped this specific constraint, keep it as-is!
    if (!constraintsEqualByValue(prevConById.get(c.id), c)) {
      outCons.push(c);
      continue;
    }

    // For multi-entity constraints where multiple changed polylines participate (e.g. GEOMETRYDOCTOR
    // simplifying TWO polylines sharing an unindexed `coincident`!), resolve unindexed pairs ONCE against
    // `prevDoc.entities` BEFORE mapping any slot, then remap all changed polyline slots simultaneously!
    let curC: ParametricConstraint | null = c;
    if (
      c.entityIds.length === 2 &&
      (!c.pointIndices || c.pointIndices.length === 0) &&
      (c.kind === 'coincident' || c.kind === 'smooth') &&
      touchedPolys.length >= 2 &&
      c.entityIds[0] !== c.entityIds[1]
    ) {
      const pre0 = prevById.get(c.entityIds[0]);
      const pre1 = prevById.get(c.entityIds[1]);
      const info0 = changedPolys.get(c.entityIds[0])!;
      const info1 = changedPolys.get(c.entityIds[1])!;
      if (!pre0 || !pre1) {
        changed = true;
        continue;
      }
      if (info0.vertexMap.size === 0 || info1.vertexMap.size === 0) {
        changed = true;
        continue;
      }
      if (info0.isIdentityVertexMap && info1.isIdentityVertexMap) {
        outCons.push(c);
        continue;
      }
      const includeCenter = c.kind === 'coincident';
      let i0 = 0;
      let i1 = 0;
      if (resolveUnindexedPair) {
        [i0, i1] = resolveUnindexedPair(pre0, pre1, includeCenter);
      } else if (pre0.type === 'polyline' && pre1.type === 'polyline') {
        // Fallback: match closest surviving endpoints using KD-tree on pre1
        const match01 = findUniqueVertexMatchMap(pre0.vertices, pre1.vertices, 1e-3);
        const firstEntry = match01.entries().next();
        if (!firstEntry.done) {
          [i0, i1] = firstEntry.value;
        } else {
          i0 = -1;
          i1 = -1;
        }
      }
      const m0 = info0.vertexMap.get(i0);
      const m1 = info1.vertexMap.get(i1);
      if (m0 === undefined || m1 === undefined) {
        changed = true;
        continue;
      }
      changed = true;
      outCons.push({ ...c, pointIndices: [m0, m1] });
      continue;
    }

    // Remap this single constraint across each distinct changed polyline it touches (using pre-edit entities for unindexed lookups!)
    const seenIds = new Set<string>();
    for (const pid of touchedPolys) {
      if (seenIds.has(pid) || !curC) continue;
      seenIds.add(pid);
      const info = changedPolys.get(pid)!;
      const singleDoc: CadDocument = { ...prevDoc, constraints: [curC] };
      const remapped = remapPolylineConstraintsAfterTopologyChange(
        singleDoc,
        info.beforePl,
        info.afterPl,
        info.vertexMap,
        info.edgeMap,
        resolveUnindexedPair,
        info.lengthChangedEdges,
      );
      const nextList = remapped.constraints ?? [];
      if (nextList.length === 0) {
        curC = null;
        changed = true;
        break;
      }
      if (nextList[0] !== curC) {
        curC = nextList[0];
        changed = true;
      }
    }
    if (curC) outCons.push(curC);
  }
  return changed ? { ...nextDoc, constraints: outCons } : nextDoc;
}

/**
 * Exact finite-segment and arc-sweep tangency residual matching `solver.ts` (`tangent()` in BOTH follower
 * orders: round-as-follower and segment-as-follower), so curve-shortening commands (`TRIM`, `FILLET`,
 * `CHAMFER`, `LENGTHEN`, `PEDIT`) agree 1:1 with the solver!
 */
export function finiteTangentError(
  a: CadEntity,
  b: CadEntity,
  edgeIdxA = 0,
  edgeIdxB = 0,
): number {
  const isRound = (e: CadEntity): e is Extract<CadEntity, { type: 'circle' | 'arc' }> =>
    e.type === 'circle' || e.type === 'arc';
  const angleToArc = (e: Extract<CadEntity, { type: 'circle' | 'arc' }>, radial: number): number => {
    if (e.type === 'circle' || isAngleOnArc(radial, e.startAngle, e.endAngle, e.clockwise, 1e-12)) return 0;
    const da = normalizeAngleSigned(radial - e.startAngle);
    const db = normalizeAngleSigned(radial - e.endAngle);
    return Math.abs(da) < Math.abs(db) ? da : db;
  };
  if (isRound(a) && isRound(b)) {
    if (!(a.radius > 0 && b.radius > 0)) return Infinity;
    const ang = angleOf(sub(b.center, a.center));
    let best = Infinity;
    for (const sign of [1, -1]) {
      const signedDistance = a.radius + sign * b.radius;
      if (signedDistance === 0) continue;
      const radial = ang + (signedDistance < 0 ? Math.PI : 0);
      const contact = radial - angleToArc(a, radial);
      const goal = polarPoint(a.center, signedDistance, contact);
      const turn = angleToArc(b, contact + (sign > 0 ? Math.PI : 0));
      const cost = dist(goal, b.center) + Math.abs(turn) * b.radius;
      if (cost < best) best = cost;
    }
    return best;
  }
  const curve = isRound(a) ? a : isRound(b) ? b : null;
  const segEnt = isRound(a) ? b : a;
  const segIdx = isRound(a) ? edgeIdxB : edgeIdxA;
  const curveIsFollower = curve !== null && curve.id === b.id;
  if (!curve || !(curve.radius > 0)) return Infinity;
  let p: Point2D;
  let q: Point2D;
  let bulge = 0;
  if (segEnt.type === 'line') {
    p = segEnt.p1;
    q = segEnt.p2;
  } else if (segEnt.type === 'polyline') {
    const n = segEnt.vertices.length;
    const edgeCount = segEnt.closed ? n : Math.max(0, n - 1);
    if (edgeCount === 0) return Infinity;
    if (!segEnt.closed && (segIdx < 0 || segIdx >= edgeCount)) return Infinity;
    const ei = segEnt.closed ? ((segIdx % edgeCount) + edgeCount) % edgeCount : segIdx;
    p = segEnt.vertices[ei];
    q = segEnt.vertices[(ei + 1) % n];
    bulge = segEnt.vertices[ei]?.bulge ?? 0;
  } else {
    return Infinity;
  }
  const segLen = dist(p, q);
  if (!(segLen > 1e-12)) return Infinity;
  if (Math.abs(bulge) > 1e-7) {
    const segArc = bulgeToArc(p, q, bulge);
    if (!segArc || !(segArc.radius > 0)) return Infinity;
    const arcWrapper: ArcEntity = {
      id: segEnt.id,
      type: 'arc',
      layer: segEnt.layer,
      color: segEnt.color,
      linetype: segEnt.linetype,
      lineweight: segEnt.lineweight,
      ltscale: segEnt.ltscale,
      center: segArc.center,
      radius: segArc.radius,
      startAngle: segArc.startAngle,
      endAngle: segArc.endAngle,
      clockwise: segArc.clockwise,
    };
    return curveIsFollower
      ? finiteTangentError(arcWrapper, curve, 0, 0)
      : finiteTangentError(curve, arcWrapper, 0, 0);
  }
  const foot = closestPointOnSegment(curve.center, p, q);
  const segAngle = angleOf(sub(q, p));
  let best = Infinity;
  for (const side of [-1, 1]) {
    const radial = segAngle + (side * Math.PI) / 2;
    const turn = angleToArc(curve, radial);
    if (curveIsFollower) {
      const centerGoal = polarPoint(foot.point, -curve.radius, radial);
      const cost = dist(curve.center, centerGoal) + Math.abs(turn) * curve.radius;
      if (cost < best) best = cost;
    } else {
      const contact = polarPoint(curve.center, curve.radius, radial - turn);
      const dirX = Math.cos(segAngle - turn);
      const dirY = Math.sin(segAngle - turn);
      const pNew = pt(contact.x - foot.t * segLen * dirX, contact.y - foot.t * segLen * dirY);
      const qNew = pt(pNew.x + segLen * dirX, pNew.y + segLen * dirY);
      const cost = Math.max(dist(p, pNew), dist(q, qNew));
      if (cost < best) best = cost;
    }
  }
  return best;
}

/**
 * Worst-case finite tangent error across BOTH follower orders so pruning agrees with `solver.ts`
 * even when `priorityEntityIds` reverses entity order during preflight/commit solving.
 */
export function maxFiniteTangentError(
  a: CadEntity,
  b: CadEntity,
  edgeIdxA = 0,
  edgeIdxB = 0,
): number {
  return Math.max(finiteTangentError(a, b, edgeIdxA, edgeIdxB), finiteTangentError(b, a, edgeIdxB, edgeIdxA));
}

export function isFiniteTangentSatisfied(
  a: CadEntity,
  b: CadEntity,
  edgeIdxA = 0,
  edgeIdxB = 0,
  tol = 1e-3,
): boolean {
  return finiteTangentError(a, b, edgeIdxA, edgeIdxB) <= tol;
}

/**
 * Prune stale endpoint-bound, chord H/V, tangent, and length/radius constraints on a `line` or `arc` after explicit
 * endpoint-modifying commands (`TRIM`, `FILLET`, `CHAMFER`, `EXTEND`, `LENGTHEN`, `RESTORECORNER`, `FILLETRAD`) so
 * stale constraints never undo the edit or drag/collapse neighboring geometry!
 */
export function pruneInvalidatedCurveEndpointConstraints(
  doc: CadDocument,
  beforeEnt: LineEntity | ArcEntity,
  afterEnt: LineEntity | ArcEntity,
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): CadDocument {
  const constraints = doc.constraints;
  if (!constraints || constraints.length === 0) return doc;
  const id = beforeEnt.id;
  if (!constraints.some((c) => c.entityIds.includes(id))) return doc;

  const arcPt = (a: ArcEntity, ang: number): Point2D =>
    pt(a.center.x + a.radius * Math.cos(ang), a.center.y + a.radius * Math.sin(ang));
  const ptAt = (e: LineEntity | ArcEntity, idx: number): Point2D | null => {
    if (e.type === 'line') return idx === 0 ? e.p1 : idx === 1 ? e.p2 : null;
    if (idx === 0) return arcPt(e, e.startAngle);
    if (idx === 1) return arcPt(e, e.endAngle);
    if (idx === 2) return e.center;
    return null;
  };
  const oldP0 = beforeEnt.type === 'line' ? beforeEnt.p1 : arcPt(beforeEnt, beforeEnt.startAngle);
  const oldP1 = beforeEnt.type === 'line' ? beforeEnt.p2 : arcPt(beforeEnt, beforeEnt.endAngle);
  const newP0 = afterEnt.type === 'line' ? afterEnt.p1 : arcPt(afterEnt, afterEnt.startAngle);
  const newP1 = afterEnt.type === 'line' ? afterEnt.p2 : arcPt(afterEnt, afterEnt.endAngle);
  const map0 = dist(oldP0, newP0) <= 1e-6 ? 0 : dist(oldP0, newP1) <= 1e-6 ? 1 : -1;
  const map1 = dist(oldP1, newP1) <= 1e-6 ? 1 : dist(oldP1, newP0) <= 1e-6 ? 0 : -1;
  const moved0 = map0 !== 0;
  const moved1 = map1 !== 1;
  const movedCenter =
    beforeEnt.type === 'arc' && afterEnt.type === 'arc' && dist(beforeEnt.center, afterEnt.center) > 1e-6;
  const radiusChanged =
    beforeEnt.type === 'arc' && afterEnt.type === 'arc' && Math.abs(beforeEnt.radius - afterEnt.radius) > 1e-6;
  if (!moved0 && !moved1 && !movedCenter && !radiusChanged) return doc;

  const mapPointIdx = (idx: number): number => {
    if (idx === 0) return map0;
    if (idx === 1) return map1;
    if (idx === 2) return movedCenter ? -1 : 2;
    return -1;
  };
  const lineFlipped =
    beforeEnt.type === 'line' &&
    afterEnt.type === 'line' &&
    (beforeEnt.p2.x - beforeEnt.p1.x) * (afterEnt.p2.x - afterEnt.p1.x) +
      (beforeEnt.p2.y - beforeEnt.p1.y) * (afterEnt.p2.y - afterEnt.p1.y) <
      -1e-12;

  const oldLen = dist(oldP0, oldP1);
  const newLen = dist(newP0, newP1);
  const lengthChanged = Math.abs(oldLen - newLen) > 1e-6;

  let changed = false;
  const nextConstraints: ParametricConstraint[] = [];
  for (const c of constraints) {
    if (!c.entityIds.includes(id)) {
      nextConstraints.push(c);
      continue;
    }
    if (c.kind === 'symmetric') {
      // Cutting/filleting/extending one mirrored member breaks symmetry!
      if (c.entityIds[0] === id || c.entityIds[1] === id) {
        changed = true;
        continue;
      }
      nextConstraints.push(c);
      continue;
    }
    if (c.kind === 'angle' && lineFlipped) {
      changed = true;
      continue;
    }
    if (c.entityIds.length === 1) {
      if (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist') {
        const i0 = c.pointIndices && c.pointIndices.length >= 2 ? c.pointIndices[0] : 0;
        const i1 = c.pointIndices && c.pointIndices.length >= 2 ? c.pointIndices[1] : 1;
        const m0 = mapPointIdx(i0);
        const m1 = mapPointIdx(i1);
        const oA = ptAt(beforeEnt, i0);
        const oB = ptAt(beforeEnt, i1);
        const nA = ptAt(afterEnt, m0 >= 0 ? m0 : i0);
        const nB = ptAt(afterEnt, m1 >= 0 ? m1 : i1);
        if (!oA || !oB || !nA || !nB) {
          changed = true;
          continue;
        }
        const metricChanged =
          c.kind === 'distance'
            ? Math.abs(dist(oA, oB) - dist(nA, nB)) > 1e-6
            : c.kind === 'horizontalDist'
              ? Math.abs(Math.abs(oB.x - oA.x) - Math.abs(nB.x - nA.x)) > 1e-6
              : Math.abs(Math.abs(oB.y - oA.y) - Math.abs(nB.y - nA.y)) > 1e-6;
        if (metricChanged) {
          changed = true;
          continue;
        }
        if (c.pointIndices && c.pointIndices.length >= 2 && m0 >= 0 && m1 >= 0 && (m0 !== i0 || m1 !== i1)) {
          changed = true;
          nextConstraints.push({ ...c, pointIndices: [m0, m1] });
          continue;
        }
        nextConstraints.push(c);
        continue;
      }
      if (beforeEnt.type === 'arc' && (c.kind === 'horizontal' || c.kind === 'vertical')) {
        // 1-entity H/V on an Arc constrains the arc's chord `start -> end` (or explicit point pair).
        // Shortening/extending an arc along its circle breaks chord H/V and would silently shrink/rotate the arc!
        const i0 = c.pointIndices && c.pointIndices.length >= 2 ? c.pointIndices[0] : 0;
        const i1 = c.pointIndices && c.pointIndices.length >= 2 ? c.pointIndices[1] : 1;
        const m0 = mapPointIdx(i0);
        const m1 = mapPointIdx(i1);
        const nA = ptAt(afterEnt, m0 >= 0 ? m0 : i0);
        const nB = ptAt(afterEnt, m1 >= 0 ? m1 : i1);
        const broken =
          !nA ||
          !nB ||
          (c.kind === 'horizontal' ? Math.abs(nB.y - nA.y) > 1e-6 : Math.abs(nB.x - nA.x) > 1e-6);
        if (broken) {
          changed = true;
          continue;
        }
        if (c.pointIndices && c.pointIndices.length >= 2 && m0 >= 0 && m1 >= 0 && (m0 !== i0 || m1 !== i1)) {
          changed = true;
          nextConstraints.push({ ...c, pointIndices: [m0, m1] });
          continue;
        }
        nextConstraints.push(c);
        continue;
      }
      if ((c.kind === 'radius' || c.kind === 'diameter') && radiusChanged) {
        changed = true;
        continue;
      }
      if (c.kind === 'fix' && c.pointIndices && c.pointIndices.length > 0) {
        const mapped = mapPointIdx(c.pointIndices[0]);
        if (mapped < 0) {
          changed = true;
          continue;
        }
        if (mapped !== c.pointIndices[0]) {
          changed = true;
          nextConstraints.push({ ...c, pointIndices: [mapped, ...c.pointIndices.slice(1)] });
          continue;
        }
      }
      nextConstraints.push(c);
      continue;
    }

    // Multi-entity constraints
    if (c.kind === 'equal') {
      if ((beforeEnt.type === 'line' && lengthChanged) || (beforeEnt.type === 'arc' && radiusChanged)) {
        changed = true;
        continue;
      }
      nextConstraints.push(c);
      continue;
    }
    if (c.kind === 'concentric' && movedCenter) {
      changed = true;
      continue;
    }
    if (c.kind === 'tangent' && c.entityIds.length === 2) {
      const slot = c.entityIds[0] === id ? 0 : 1;
      const otherId = c.entityIds[1 - slot];
      const otherEnt = otherId === id ? beforeEnt : doc.entities.find((e) => e.id === otherId);
      if (otherEnt) {
        const idx0 = c.pointIndices?.[0] ?? 0;
        const idx1 = c.pointIndices?.[1] ?? 0;
        const beforeErr = maxFiniteTangentError(
          slot === 0 ? beforeEnt : otherEnt,
          slot === 0 ? otherEnt : beforeEnt,
          idx0,
          idx1,
        );
        const afterErr = maxFiniteTangentError(
          slot === 0 ? afterEnt : otherEnt,
          slot === 0 ? otherEnt : afterEnt,
          idx0,
          idx1,
        );
        if (afterErr > 1e-3 && afterErr > beforeErr + 1e-4) {
          changed = true;
          continue;
        }
      }
      nextConstraints.push(c);
      continue;
    }
    const isPointIndexed =
      PEDIT_POINT_INDEXED_KINDS.has(c.kind) ||
      ((c.kind === 'horizontal' || c.kind === 'vertical') && c.entityIds.length >= 2);
    if (isPointIndexed) {
      const pts = c.pointIndices;
      let drop = false;
      let remappedPts: number[] | null = null;
      if (pts && pts.length > 0) {
        const nextPts = pts.slice();
        let anyDiff = false;
        for (let slot = 0; slot < c.entityIds.length; slot++) {
          if (c.entityIds[slot] === id) {
            const oldIdx = pts[slot] ?? 0;
            const mapped = mapPointIdx(oldIdx);
            if (mapped < 0) {
              drop = true;
              break;
            }
            if (mapped !== oldIdx) {
              nextPts[slot] = mapped;
              anyDiff = true;
            }
          }
        }
        if (!drop && anyDiff) remappedPts = nextPts;
      } else if (c.kind === 'coincident' || c.kind === 'smooth') {
        if (c.entityIds.length === 2) {
          const slot = c.entityIds[0] === id ? 0 : 1;
          const otherId = c.entityIds[1 - slot];
          const otherEnt = otherId === id ? beforeEnt : doc.entities.find((e) => e.id === otherId);
          if (otherEnt && resolveUnindexedPair) {
            const [iA, iB] = resolveUnindexedPair(
              slot === 0 ? beforeEnt : otherEnt,
              slot === 0 ? otherEnt : beforeEnt,
              c.kind === 'coincident',
            );
            const myIdx = slot === 0 ? iA : iB;
            const mapped = mapPointIdx(myIdx);
            if (mapped < 0) {
              drop = true;
            } else if (mapped !== myIdx) {
              remappedPts = slot === 0 ? [mapped, iB] : [iA, mapped];
            }
          } else {
            drop = true;
          }
        }
      } else {
        const defaultIdx = beforeEnt.type === 'arc' ? 2 : 0;
        const mapped = mapPointIdx(defaultIdx);
        if (mapped < 0) {
          drop = true;
        } else if (mapped !== defaultIdx) {
          const otherSlot = c.entityIds[0] === id ? 1 : 0;
          const otherEnt = doc.entities.find((e) => e.id === c.entityIds[otherSlot]);
          const otherDefault = otherEnt && (otherEnt.type === 'arc' || otherEnt.type === 'circle') ? 2 : 0;
          remappedPts = c.entityIds[0] === id ? [mapped, otherDefault] : [otherDefault, mapped];
        }
      }
      if (drop) {
        changed = true;
        continue;
      }
      if (remappedPts) {
        changed = true;
        nextConstraints.push({ ...c, pointIndices: remappedPts });
        continue;
      }
    }
    nextConstraints.push(c);
  }
  return changed ? { ...doc, constraints: nextConstraints } : doc;
}

/**
 * Remap constraints when a middle `TRIM` splits a `line` or `arc` into two surviving pieces
 * (`pieces[0]` keeps `beforeEnt.id`, `pieces[1]` has a new ID): transfers far-end endpoint constraints
 * and matching `tangent` constraints onto `pieces[1]`, and preserves orientation/radius intent on both pieces!
 */
export function remapConstraintsAfterCurveSplitTrim(
  doc: CadDocument,
  beforeEnt: LineEntity | ArcEntity,
  pieces: readonly (LineEntity | ArcEntity)[],
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): CadDocument {
  if (pieces.length < 2) {
    return pieces.length === 1
      ? pruneInvalidatedCurveEndpointConstraints(doc, beforeEnt, pieces[0], resolveUnindexedPair)
      : doc;
  }
  const constraints = doc.constraints;
  if (!constraints || constraints.length === 0) return doc;
  const id = beforeEnt.id;
  if (!constraints.some((c) => c.entityIds.includes(id))) return doc;

  const arcPt = (a: ArcEntity, ang: number): Point2D =>
    pt(a.center.x + a.radius * Math.cos(ang), a.center.y + a.radius * Math.sin(ang));
  const ptAt = (e: LineEntity | ArcEntity, idx: number): Point2D | null => {
    if (e.type === 'line') return idx === 0 ? e.p1 : idx === 1 ? e.p2 : null;
    if (idx === 0) return arcPt(e, e.startAngle);
    if (idx === 1) return arcPt(e, e.endAngle);
    if (idx === 2) return e.center;
    return null;
  };
  const findPointOnPieces = (target: Point2D, preferCenter: boolean): { piece: LineEntity | ArcEntity; idx: number } | null => {
    for (const pc of pieces) {
      if (preferCenter && pc.type === 'arc' && dist(pc.center, target) <= 1e-6) {
        return { piece: pc, idx: 2 };
      }
      const p0 = ptAt(pc, 0);
      if (p0 && dist(p0, target) <= 1e-6) return { piece: pc, idx: 0 };
      const p1 = ptAt(pc, 1);
      if (p1 && dist(p1, target) <= 1e-6) return { piece: pc, idx: 1 };
    }
    return null;
  };

  let changed = false;
  const nextConstraints: ParametricConstraint[] = [];
  for (const c of constraints) {
    if (!c.entityIds.includes(id)) {
      nextConstraints.push(c);
      continue;
    }
    if (c.kind === 'symmetric') {
      if (c.entityIds[0] === id || c.entityIds[1] === id) {
        changed = true;
        continue;
      }
      nextConstraints.push(c);
      continue;
    }
    if (c.entityIds.length === 1) {
      if (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist') {
        if (beforeEnt.type === 'arc' && c.pointIndices && c.pointIndices.length >= 2) {
          const i0 = c.pointIndices[0];
          const i1 = c.pointIndices[1];
          const oldA = ptAt(beforeEnt, i0);
          const oldB = ptAt(beforeEnt, i1);
          if (oldA && oldB) {
            // Keep explicit endpoint-to-center (e.g. [1, 2]) distance constraints if BOTH points survive on the same piece!
            const findIdxOnPiece = (pc: LineEntity | ArcEntity, target: Point2D, preferCenter: boolean): number => {
              if (preferCenter && pc.type === 'arc' && dist(pc.center, target) <= 1e-6) return 2;
              const p0 = ptAt(pc, 0);
              if (p0 && dist(p0, target) <= 1e-6) return 0;
              const p1 = ptAt(pc, 1);
              if (p1 && dist(p1, target) <= 1e-6) return 1;
              if (pc.type === 'arc' && dist(pc.center, target) <= 1e-6) return 2;
              return -1;
            };
            let transferred = false;
            for (let pi = 0; pi < pieces.length; pi++) {
              const pc = pieces[pi];
              const m0 = findIdxOnPiece(pc, oldA, i0 === 2);
              const m1 = findIdxOnPiece(pc, oldB, i1 === 2);
              if (m0 >= 0 && m1 >= 0 && m0 !== m1) {
                transferred = true;
                if (pc.id !== id || m0 !== i0 || m1 !== i1) changed = true;
                nextConstraints.push({ ...c, entityIds: [pc.id], pointIndices: [m0, m1] });
                break;
              }
            }
            if (transferred) continue;
          }
        }
        changed = true;
        continue;
      }
      if (c.kind === 'horizontal' || c.kind === 'vertical') {
        if (beforeEnt.type === 'line') {
          nextConstraints.push(c);
          for (let pi = 1; pi < pieces.length; pi++) {
            changed = true;
            nextConstraints.push({ ...c, id: createId(), entityIds: [pieces[pi].id] });
          }
        } else {
          // 1-entity H/V on an Arc: check the ACTUAL referenced pointIndices pair [i0, i1] (default [0, 1])
          // and transfer only to a piece where BOTH original points survived and still satisfy H/V!
          const i0 = c.pointIndices && c.pointIndices.length >= 2 ? c.pointIndices[0] : 0;
          const i1 = c.pointIndices && c.pointIndices.length >= 2 ? c.pointIndices[1] : 1;
          const oldA = ptAt(beforeEnt, i0);
          const oldB = ptAt(beforeEnt, i1);
          const findIdxOnPiece = (pc: LineEntity | ArcEntity, target: Point2D, preferCenter: boolean): number => {
            if (preferCenter && pc.type === 'arc' && dist(pc.center, target) <= 1e-6) return 2;
            const p0 = ptAt(pc, 0);
            if (p0 && dist(p0, target) <= 1e-6) return 0;
            const p1 = ptAt(pc, 1);
            if (p1 && dist(p1, target) <= 1e-6) return 1;
            if (pc.type === 'arc' && dist(pc.center, target) <= 1e-6) return 2;
            return -1;
          };
          let kept = false;
          if (oldA && oldB) {
            for (let pi = 0; pi < pieces.length; pi++) {
              const pc = pieces[pi];
              const m0 = findIdxOnPiece(pc, oldA, i0 === 2);
              const m1 = findIdxOnPiece(pc, oldB, i1 === 2);
              if (m0 >= 0 && m1 >= 0 && m0 !== m1) {
                const nA = ptAt(pc, m0);
                const nB = ptAt(pc, m1);
                const ok =
                  nA &&
                  nB &&
                  (c.kind === 'horizontal' ? Math.abs(nB.y - nA.y) <= 1e-6 : Math.abs(nB.x - nA.x) <= 1e-6);
                if (ok) {
                  kept = true;
                  const nextPts = c.pointIndices && c.pointIndices.length >= 2 ? [m0, m1] : undefined;
                  if (pc.id !== id || (nextPts && (nextPts[0] !== i0 || nextPts[1] !== i1))) changed = true;
                  nextConstraints.push({
                    ...c,
                    entityIds: [pc.id],
                    ...(nextPts ? { pointIndices: nextPts } : {}),
                  });
                  break;
                }
              }
            }
          }
          if (!kept) changed = true;
        }
        continue;
      }
      if (c.kind === 'radius' || c.kind === 'diameter') {
        nextConstraints.push(c);
        for (let pi = 1; pi < pieces.length; pi++) {
          changed = true;
          nextConstraints.push({ ...c, id: createId(), entityIds: [pieces[pi].id] });
        }
        continue;
      }
      if (c.kind === 'fix' && c.pointIndices && c.pointIndices.length > 0) {
        const oldPt = ptAt(beforeEnt, c.pointIndices[0]);
        const hit = oldPt ? findPointOnPieces(oldPt, c.pointIndices[0] === 2) : null;
        if (!hit) {
          changed = true;
          continue;
        }
        if (hit.piece.id !== id || hit.idx !== c.pointIndices[0]) {
          changed = true;
          nextConstraints.push({ ...c, entityIds: [hit.piece.id], pointIndices: [hit.idx] });
        } else {
          nextConstraints.push(c);
        }
        continue;
      }
      nextConstraints.push(c);
      continue;
    }

    if (c.kind === 'equal') {
      if (beforeEnt.type === 'line') {
        changed = true;
        continue;
      }
      nextConstraints.push(c);
      continue;
    }
    if (c.kind === 'concentric') {
      nextConstraints.push(c);
      for (let pi = 1; pi < pieces.length; pi++) {
        changed = true;
        nextConstraints.push({
          ...c,
          id: createId(),
          entityIds: c.entityIds.map((eid) => (eid === id ? pieces[pi].id : eid)),
        });
      }
      continue;
    }
    if (c.kind === 'tangent' && c.entityIds.length === 2) {
      const slot = c.entityIds[0] === id ? 0 : 1;
      const otherId = c.entityIds[1 - slot];
      const otherEnt = otherId === id ? beforeEnt : doc.entities.find((e) => e.id === otherId);
      if (otherEnt) {
        const idx0 = c.pointIndices?.[0] ?? 0;
        const idx1 = c.pointIndices?.[1] ?? 0;
        const beforeErr = maxFiniteTangentError(
          slot === 0 ? beforeEnt : otherEnt,
          slot === 0 ? otherEnt : beforeEnt,
          idx0,
          idx1,
        );
        let bestPiece: LineEntity | ArcEntity = pieces[0];
        let bestErr = Infinity;
        for (const pc of pieces) {
          const err = maxFiniteTangentError(
            slot === 0 ? pc : otherEnt,
            slot === 0 ? otherEnt : pc,
            idx0,
            idx1,
          );
          if (err < bestErr) {
            bestErr = err;
            bestPiece = pc;
          }
        }
        if (bestErr > 1e-3 && bestErr > beforeErr + 1e-4) {
          changed = true;
          continue;
        }
        if (bestPiece.id !== id) {
          changed = true;
          nextConstraints.push({
            ...c,
            entityIds: c.entityIds.map((eid) => (eid === id ? bestPiece.id : eid)),
          });
          continue;
        }
      }
      nextConstraints.push(c);
      continue;
    }

    const isPointIndexed =
      PEDIT_POINT_INDEXED_KINDS.has(c.kind) ||
      ((c.kind === 'horizontal' || c.kind === 'vertical') && c.entityIds.length >= 2);
    if (isPointIndexed) {
      const pts = c.pointIndices;
      let drop = false;
      let resolvedPts: number[] | null = pts ? pts.slice() : null;
      const nextEntityIds = c.entityIds.slice();
      if (pts && pts.length > 0) {
        for (let slot = 0; slot < c.entityIds.length; slot++) {
          if (c.entityIds[slot] !== id) continue;
          const oldIdx = pts[slot] ?? 0;
          const oldPt = ptAt(beforeEnt, oldIdx);
          const hit = oldPt ? findPointOnPieces(oldPt, oldIdx === 2) : null;
          if (!hit) {
            drop = true;
            break;
          }
          nextEntityIds[slot] = hit.piece.id;
          resolvedPts![slot] = hit.idx;
        }
      } else if ((c.kind === 'coincident' || c.kind === 'smooth') && c.entityIds.length === 2) {
        const slot = c.entityIds[0] === id ? 0 : 1;
        const otherId = c.entityIds[1 - slot];
        const otherEnt = otherId === id ? beforeEnt : doc.entities.find((e) => e.id === otherId);
        if (otherEnt && resolveUnindexedPair) {
          const [iA, iB] = resolveUnindexedPair(
            slot === 0 ? beforeEnt : otherEnt,
            slot === 0 ? otherEnt : beforeEnt,
            c.kind === 'coincident',
          );
          const myIdx = slot === 0 ? iA : iB;
          const oldPt = ptAt(beforeEnt, myIdx);
          const hit = oldPt ? findPointOnPieces(oldPt, myIdx === 2) : null;
          if (!hit) {
            drop = true;
          } else {
            nextEntityIds[slot] = hit.piece.id;
            if (hit.piece.id !== id || hit.idx !== myIdx) {
              resolvedPts = slot === 0 ? [hit.idx, iB] : [iA, hit.idx];
            }
          }
        } else {
          drop = true;
        }
      } else {
        const defaultIdx = beforeEnt.type === 'arc' ? 2 : 0;
        const oldPt = ptAt(beforeEnt, defaultIdx);
        const hit = oldPt ? findPointOnPieces(oldPt, defaultIdx === 2) : null;
        if (!hit) {
          drop = true;
        } else {
          for (let slot = 0; slot < c.entityIds.length; slot++) {
            if (c.entityIds[slot] === id) nextEntityIds[slot] = hit.piece.id;
          }
          if (hit.idx !== defaultIdx) {
            resolvedPts = c.entityIds.map((eid) => {
              if (eid === id) return hit.idx;
              const oe = doc.entities.find((e) => e.id === eid);
              return oe && (oe.type === 'arc' || oe.type === 'circle') ? 2 : 0;
            });
          }
        }
      }
      if (drop) {
        changed = true;
        continue;
      }
      const idChanged = nextEntityIds.some((eid, idx) => eid !== c.entityIds[idx]);
      const ptsChanged = resolvedPts !== null && (!pts || resolvedPts.some((v, idx) => v !== pts[idx]));
      if (idChanged || ptsChanged) {
        changed = true;
        nextConstraints.push({
          ...c,
          entityIds: nextEntityIds,
          ...(resolvedPts ? { pointIndices: resolvedPts } : {}),
        });
        continue;
      }
    }
    nextConstraints.push(c);
  }
  return changed ? { ...doc, constraints: nextConstraints } : doc;
}

/**
 * FR-011: Advanced PEDIT operations (Fit, Spline, Decurve, Edit Vertex, Join).
 */
export function peditAdvanced(
  doc: CadDocument,
  pl: PolylineEntity,
  op:
    | { kind: 'decurve' }
    | { kind: 'fit' }
    | { kind: 'spline'; subdivisions?: number }
    | { kind: 'editVertex'; index: number; action: 'move' | 'delete' | 'insert'; point?: Point2D }
    | { kind: 'join'; candidateIds: string[]; paths?: import('./entityOps').JoinPaths },
  resolveUnindexedPair?: (a: CadEntity, b: CadEntity, includeCenter: boolean) => [number, number],
): { doc: CadDocument; entity: PolylineEntity | null } {
  const pruneWorsenedPolyBulgeConstraints = (baseDoc: CadDocument, beforePoly: PolylineEntity, afterPoly: PolylineEntity): CadDocument => {
    const cons = baseDoc.constraints;
    if (!cons || cons.length === 0) return baseDoc;
    const n = beforePoly.vertices.length;
    const edgeCount = beforePoly.closed ? n : Math.max(0, n - 1);
    const vertexBulgeChanged = (vIdx: number): boolean => {
      if (n < 2) return false;
      const vi = ((vIdx % n) + n) % n;
      if (vi < edgeCount) {
        const ob = beforePoly.vertices[vi]?.bulge ?? 0;
        const nb = afterPoly.vertices[vi]?.bulge ?? 0;
        if (Math.abs(ob - nb) > 1e-6) return true;
      }
      if (beforePoly.closed || vi > 0) {
        const prevEdge = (vi - 1 + n) % n;
        if (prevEdge < edgeCount) {
          const ob = beforePoly.vertices[prevEdge]?.bulge ?? 0;
          const nb = afterPoly.vertices[prevEdge]?.bulge ?? 0;
          if (Math.abs(ob - nb) > 1e-6) return true;
        }
      }
      return false;
    };
    let changed = false;
    const kept = cons.filter((c) => {
      if (!c.entityIds.includes(beforePoly.id) || c.entityIds.length !== 2) return true;
      if (c.kind === 'tangent') {
        const slot = c.entityIds[0] === beforePoly.id ? 0 : 1;
        const otherId = c.entityIds[1 - slot];
        const otherEnt = otherId === beforePoly.id ? afterPoly : baseDoc.entities.find((e) => e.id === otherId);
        const otherBefore = otherId === beforePoly.id ? beforePoly : otherEnt;
        if (!otherEnt || !otherBefore) return true;
        const idx0 = c.pointIndices?.[0] ?? 0;
        const idx1 = c.pointIndices?.[1] ?? 0;
        const beforeErr = maxFiniteTangentError(
          slot === 0 ? beforePoly : otherBefore,
          slot === 0 ? otherBefore : beforePoly,
          idx0,
          idx1,
        );
        const afterErr = maxFiniteTangentError(
          slot === 0 ? afterPoly : otherEnt,
          slot === 0 ? otherEnt : afterPoly,
          idx0,
          idx1,
        );
        if (afterErr > 1e-3 && afterErr > beforeErr + 1e-4) {
          changed = true;
          return false;
        }
      } else if (c.kind === 'smooth') {
        // Check EVERY slot referencing `beforePoly.id` (including self-smooth where both slots reference it!).
        for (let slot = 0; slot < c.entityIds.length; slot++) {
          if (c.entityIds[slot] !== beforePoly.id) continue;
          let polyIdx = c.pointIndices?.[slot];
          if (polyIdx === undefined && resolveUnindexedPair) {
            const otherId = c.entityIds[1 - slot];
            const otherBefore = otherId === beforePoly.id ? beforePoly : baseDoc.entities.find((e) => e.id === otherId);
            if (otherBefore) {
              const [iA, iB] = resolveUnindexedPair(
                slot === 0 ? beforePoly : otherBefore,
                slot === 0 ? otherBefore : beforePoly,
                false,
              );
              polyIdx = slot === 0 ? iA : iB;
            }
          }
          if (polyIdx === undefined || vertexBulgeChanged(polyIdx)) {
            changed = true;
            return false;
          }
        }
      }
      return true;
    });
    return changed ? { ...baseDoc, constraints: kept } : baseDoc;
  };

  if (op.kind === 'decurve') {
    const updated: PolylineEntity = {
      ...pl,
      vertices: pl.vertices.map((v) => ({ x: v.x, y: v.y, bulge: 0 })),
    };
    const nextDoc: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) };
    return { doc: pruneWorsenedPolyBulgeConstraints(nextDoc, pl, updated), entity: updated };
  }

  if (op.kind === 'fit') {
    // Fit smooth circular arc bulges between consecutive vertices
    const n = pl.vertices.length;
    const verts: PolylineVertex[] = pl.vertices.map((v, i) => {
      const next = pl.vertices[(i + 1) % n];
      const prev = pl.vertices[(i - 1 + n) % n];
      if (!pl.closed && (i === 0 || i === n - 1)) return { ...v, bulge: 0 };
      const a1 = angleBetweenPoints(prev, v);
      const a2 = angleBetweenPoints(v, next);
      let da = a2 - a1;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      return { x: v.x, y: v.y, bulge: Math.tan(Math.max(-Math.PI / 2, Math.min(Math.PI / 2, da * 0.25))) };
    });
    const updated: PolylineEntity = { ...pl, vertices: verts };
    const nextDoc: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) };
    return { doc: pruneWorsenedPolyBulgeConstraints(nextDoc, pl, updated), entity: updated };
  }

  if (op.kind === 'spline') {
    // Chaikin corner-cutting smoothing into a polyline spline approximation
    const passes = Math.max(1, Math.min(4, op.subdivisions ?? 2));
    let pts: Point2D[] = pl.vertices.map((v) => ({ x: v.x, y: v.y }));
    for (let pass = 0; pass < passes; pass++) {
      const next: Point2D[] = [];
      const m = pts.length;
      if (!pl.closed) next.push(pts[0]);
      const limit = pl.closed ? m : m - 1;
      for (let i = 0; i < limit; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % m];
        next.push(pt(0.75 * a.x + 0.25 * b.x, 0.75 * a.y + 0.25 * b.y));
        next.push(pt(0.25 * a.x + 0.75 * b.x, 0.25 * a.y + 0.75 * b.y));
      }
      if (!pl.closed) next.push(pts[m - 1]);
      pts = next;
    }
    const updated: PolylineEntity = { ...pl, vertices: pts.map((p) => ({ x: p.x, y: p.y })) };
    const nextDoc: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) };
    // Chaikin cuts off all corners of a closed polyline and all interior corners of an open polyline,
    // retaining only endpoints `0 -> 0` and `(n-1) -> (newLen-1)` on open polylines (no original edges survive).
    const vertexMap = new Map<number, number>();
    if (!pl.closed && pl.vertices.length >= 2 && updated.vertices.length >= 2) {
      vertexMap.set(0, 0);
      vertexMap.set(pl.vertices.length - 1, updated.vertices.length - 1);
    }
    const remappedDoc = remapPolylineConstraintsAfterTopologyChange(
      nextDoc,
      pl,
      updated,
      vertexMap,
      new Map<number, number>(),
      resolveUnindexedPair,
    );
    // Chaikin smoothing strips bulges on open endpoints 0 and (n-1); prune `smooth` if those endpoint tangents changed!
    let finalSplineDoc = remappedDoc;
    if (!pl.closed && pl.vertices.length >= 2 && (remappedDoc.constraints?.length ?? 0) > 0) {
      const startBulged = Math.abs(pl.vertices[0]?.bulge ?? 0) > 1e-6;
      const endBulged = Math.abs(pl.vertices[pl.vertices.length - 2]?.bulge ?? 0) > 1e-6;
      const lastNewIdx = updated.vertices.length - 1;
      if (startBulged || endBulged) {
        const filtered = (remappedDoc.constraints ?? []).filter((c) => {
          if (c.kind !== 'smooth' || !c.entityIds.includes(pl.id)) return true;
          for (let slot = 0; slot < c.entityIds.length; slot++) {
            if (c.entityIds[slot] !== pl.id) continue;
            const idx = c.pointIndices?.[slot];
            if (idx === undefined) return false;
            if ((startBulged && idx === 0) || (endBulged && idx === lastNewIdx)) return false;
          }
          return true;
        });
        if (filtered.length !== (remappedDoc.constraints?.length ?? 0)) {
          finalSplineDoc = { ...remappedDoc, constraints: filtered };
        }
      }
    }
    return { doc: finalSplineDoc, entity: updated };
  }

  if (op.kind === 'editVertex') {
    const verts = pl.vertices.map((v) => ({ ...v }));
    const n = verts.length;
    const idx = Math.max(0, Math.min(n - 1, op.index));
    const vertexMap = new Map<number, number>();
    const edgeMap = new Map<number, number>();
    let topologyChanged = false;
    if (op.action === 'move' && op.point) {
      verts[idx] = { ...verts[idx], x: op.point.x, y: op.point.y };
    } else if (op.action === 'delete' && n > 2) {
      verts.splice(idx, 1);
      topologyChanged = true;
      for (let i = 0; i < n; i++) {
        if (i < idx) vertexMap.set(i, i);
        else if (i > idx) vertexMap.set(i, i - 1);
      }
      const oldEdgeCount = pl.closed ? n : n - 1;
      for (let e = 0; e < oldEdgeCount; e++) {
        const eNext = (e + 1) % n;
        if (e !== idx && eNext !== idx) {
          const mappedStart = vertexMap.get(e);
          if (mappedStart !== undefined) edgeMap.set(e, mappedStart);
        }
      }
    } else if (op.action === 'insert' && op.point) {
      verts.splice(idx + 1, 0, { x: op.point.x, y: op.point.y });
      topologyChanged = true;
      for (let i = 0; i < n; i++) {
        vertexMap.set(i, i <= idx ? i : i + 1);
      }
      const oldEdgeCount = pl.closed ? n : n - 1;
      for (let e = 0; e < oldEdgeCount; e++) {
        if (e !== idx) {
          const mappedStart = vertexMap.get(e);
          if (mappedStart !== undefined) edgeMap.set(e, mappedStart);
        }
      }
    }
    const updated: PolylineEntity = { ...pl, vertices: verts };
    const nextDoc: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) };
    const remappedDoc = topologyChanged
      ? remapPolylineConstraintsAfterTopologyChange(nextDoc, pl, updated, vertexMap, edgeMap, resolveUnindexedPair)
      : nextDoc;
    return { doc: remappedDoc, entity: updated };
  }

  // join: strictly join ONLY the connected chain containing `pl.id` in O(N) via endpoint spatial buckets!
  if (pl.closed || pl.vertices.length < 2) return { doc, entity: pl };
  const joinTol = 1e-3;
  const cellSize = 1e-2;
  const candSet = new Set(op.candidateIds);
  const endpointsOf = (e: CadEntity): [Point2D, Point2D] | null => {
    if (e.type === 'line') return [e.p1, e.p2];
    if (e.type === 'arc') {
      return [
        pt(e.center.x + e.radius * Math.cos(e.startAngle), e.center.y + e.radius * Math.sin(e.startAngle)),
        pt(e.center.x + e.radius * Math.cos(e.endAngle), e.center.y + e.radius * Math.sin(e.endAngle)),
      ];
    }
    if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
      return [e.vertices[0], e.vertices[e.vertices.length - 1]];
    }
    return null;
  };
  const cellKey = (cx: number, cy: number) => `${cx},${cy}`;
  const buckets = new Map<string, Array<{ ent: CadEntity; ep: [Point2D, Point2D] }>>();
  for (const e of doc.entities) {
    if (e.id === pl.id || !candSet.has(e.id)) continue;
    const ep = endpointsOf(e);
    if (!ep) continue;
    const item = { ent: e, ep };
    for (const p of ep) {
      const k = cellKey(Math.floor(p.x / cellSize), Math.floor(p.y / cellSize));
      let arr = buckets.get(k);
      if (!arr) {
        arr = [];
        buckets.set(k, arr);
      }
      arr.push(item);
    }
  }
  const visitedIds = new Set<string>([pl.id]);
  const reachable: CadEntity[] = [pl];
  const queuePts: Point2D[] = [pl.vertices[0], pl.vertices[pl.vertices.length - 1]];
  let qHead = 0;
  while (qHead < queuePts.length) {
    const curPt = queuePts[qHead++];
    const cx = Math.floor(curPt.x / cellSize);
    const cy = Math.floor(curPt.y / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(cellKey(cx + dx, cy + dy));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const item = list[k];
          if (visitedIds.has(item.ent.id)) {
            list[k] = list[list.length - 1];
            list.pop();
            k--;
            continue;
          }
          const hit0 = dist(curPt, item.ep[0]) <= joinTol;
          const hit1 = !hit0 && dist(curPt, item.ep[1]) <= joinTol;
          if (hit0 || hit1) {
            visitedIds.add(item.ent.id);
            reachable.push(item.ent);
            queuePts.push(hit0 ? item.ep[1] : item.ep[0]);
            list[k] = list[list.length - 1];
            list.pop();
            k--;
          }
        }
      }
    }
  }
  if (reachable.length < 2) return { doc, entity: pl };
  const joined = joinEntities(reachable, joinTol, false, op.paths);
  const plChainIdx = joined.consumedIdsByChain.findIndex((ids) => ids.has(pl.id));
  if (plChainIdx === -1) return { doc, entity: pl };
  const removed = joined.consumedIdsByChain[plChainIdx];
  const newPl = joined.joined[plChainIdx];
  if (doc.isoLinks?.length) recordReplacementSources(newPl, [...removed]);
  const nextConstraints =
    doc.constraints && doc.constraints.length > 0
      ? doc.constraints.filter((c) => c.entityIds.every((eid) => !removed.has(eid)))
      : doc.constraints;
  return {
    doc: {
      ...doc,
      entities: [...doc.entities.filter((e) => !removed.has(e.id)), newPl],
      ...(nextConstraints !== doc.constraints ? { constraints: nextConstraints } : {}),
    },
    entity: newPl,
  };
}

// ============================================================================
// FR-014: Gap-Tolerant Hatch Boundary Detection & Leak Diagnostics
// ============================================================================

export function detectEnclosedLoopsWithGapTol(
  doc: CadDocument,
  seedPt: Point2D,
  gapTolerance = doc.settings.hatchGapTolerance ?? 0,
  islandMode: 'normal' | 'outer' | 'ignore' = doc.settings.hatchIslandMode ?? 'normal',
): { loops: Point2D[][] | null; leakPoints: Point2D[]; usedGapBridge: boolean } {
  const stdLoops = detectEnclosedLoops(doc, seedPt);
  if (stdLoops && stdLoops.length > 0) {
    let combined = stdLoops;
    let usedIslandBridge = false;
    if (gapTolerance > 1e-6 && islandMode !== 'ignore') {
      const outerLoop = stdLoops[0];
      const outerArea = Math.abs(polygonArea(outerLoop));
      const outerBB = bboxFromPoints(outerLoop);
      const outerSpan = Math.max(outerBB.maxX - outerBB.minX, outerBB.maxY - outerBB.minY, 1);
      const outerPadded = bboxExpand(outerBB, Math.max(1e-3, outerSpan * 1e-4) + gapTolerance);
      // Collect only open boundary entities whose bbox falls inside the outer contour so closed drawings stay O(1).
      const innerOpen: CadEntity[] = [];
      for (const e of doc.entities) {
        if (!isEntityVisible(e, doc)) continue;
        if (e.type !== 'line' && e.type !== 'arc' && e.type !== 'polyline' && e.type !== 'spline' && e.type !== 'ellipse') continue;
        if (extractClosedLoop(e)) continue;
        const eb = entityBBox(e, doc);
        if (eb.maxX >= outerPadded.minX && eb.minX <= outerPadded.maxX && eb.maxY >= outerPadded.minY && eb.minY <= outerPadded.maxY) {
          innerOpen.push(e);
        }
      }
      if (innerOpen.length >= 2) {
        const { prims, primEntityIds } = collectBoundaryPrimitives(innerOpen, doc);
        const bridged = traceEnclosedFacesWithGapTolerance(prims, null, gapTolerance);
        const existingIslands = stdLoops.slice(1).map((loop) => ({
          entityId: '',
          loop,
          area: Math.abs(polygonArea(loop)),
          bbox: bboxFromPoints(loop),
        }));
        const extraIslands = collectTracedIslandLoops(
          outerLoop,
          outerArea,
          outerBB,
          existingIslands,
          bridged.faces,
          primEntityIds,
        ).filter((loop) => {
          const probe = interiorPointOfPolygon(loop) ?? loop[0];
          // Do not bridge an island that swallows the user's pick point.
          return !pointInPolygon(seedPt, loop) && probe && pointInPolygon(probe, outerLoop);
        });
        if (extraIslands.length > 0) {
          combined = [...stdLoops, ...extraIslands];
          usedIslandBridge = true;
        }
      }
    }
    return {
      loops: filterHatchLoopsByIslandMode(combined, islandMode),
      leakPoints: [],
      usedGapBridge: usedIslandBridge,
    };
  }

  const { prims, primEntityIds } = collectBoundaryPrimitives(doc.entities, doc);
  const bridged = traceEnclosedFacesWithGapTolerance(prims, seedPt, Math.max(0, gapTolerance));
  const outerLoop = bridged.outer ? sampleBulgeLoopForFill(bridged.outer.vertices) : null;
  if (outerLoop && outerLoop.length >= 3) {
    if (bridged.outer) tagTracedLoopSourceIds(outerLoop, sourceIdsForTracedFace(bridged.outer, primEntityIds));
    const outerArea = Math.abs(polygonArea(outerLoop));
    const outerBB = bboxFromPoints(outerLoop);
    const outerSpan = Math.max(outerBB.maxX - outerBB.minX, outerBB.maxY - outerBB.minY, 1);
    const outerPadded = bboxExpand(outerBB, Math.max(1e-3, outerSpan * 1e-4));

    // Also detect any closed entity islands AND loose-piece islands inside the bridged outer loop.
    const islands: Point2D[][] = [];
    const singleIslands: Array<{ entityId: string; loop: Point2D[]; area: number; bbox: BBox }> = [];
    for (const e of boundaryCandidateEntities(doc)) {
      if (!isEntityVisible(e, doc)) continue;
      const pts = extractClosedLoop(e);
      if (!pts || pts.length < 3) continue;
      const area = Math.abs(polygonArea(pts));
      if (area >= outerArea - 1e-4) continue;
      const lb = bboxFromPoints(pts);
      if (!bboxContainsBBox(outerPadded, lb)) continue;
      const probe = interiorPointOfPolygon(pts) ?? pts[0];
      if (probe && pointInPolygon(probe, outerLoop)) {
        islands.push(pts);
        singleIslands.push({ entityId: e.id, loop: pts, area, bbox: lb });
      }
    }
    const tracedIslands = collectTracedIslandLoops(
      outerLoop,
      outerArea,
      outerBB,
      singleIslands,
      bridged.faces,
      primEntityIds,
    );
    for (const loop of tracedIslands) islands.push(loop);

    const allLoops = filterHatchLoopsByIslandMode([outerLoop, ...islands], islandMode);
    return { loops: allLoops, leakPoints: [], usedGapBridge: gapTolerance > 0 };
  }

  const leakPoints = findBoundaryLeakPoints(prims, Math.max(1e-3, gapTolerance * 0.1));
  return { loops: null, leakPoints, usedGapBridge: false };
}

export function maxLeakGapForUnits(units: CadDocument['settings']['units']): number {
  switch (units) {
    case 'cm':
      return 2.5;
    case 'm':
      return 0.025;
    case 'in':
      return 1.0;
    case 'ft':
      return 0.1;
    default:
      return 25;
  }
}

export function unitConnectEps(units: CadDocument['settings']['units']): number {
  switch (units) {
    case 'cm':
      return 1e-5;
    case 'm':
      return 1e-7;
    case 'in':
      return 4e-6;
    case 'ft':
      return 3e-7;
    default:
      return 1e-4;
  }
}

/** Format a positive gap distance in drawing units without collapsing small meter/inch values to 0. */
export function formatGapNumber(value: number, units: CadDocument['settings']['units'] = 'mm'): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  let decimals: number;
  if (units === 'm' || units === 'ft') {
    decimals = value < 0.0001 ? 6 : value < 0.01 ? 4 : 3;
  } else if (units === 'in') {
    decimals = value < 0.001 ? 5 : value < 0.1 ? 3 : 2;
  } else {
    decimals = value < 0.01 ? 4 : value < 10 ? 2 : 1;
  }
  const fixed = value.toFixed(decimals);
  const trimmed = fixed.replace(/\.?0+$/, '');
  if (trimmed === '0' || trimmed === '') {
    return Number(value.toPrecision(2)).toString();
  }
  return trimmed;
}

export function formatGapDistance(value: number, units: CadDocument['settings']['units'] = 'mm'): string {
  return `${formatGapNumber(value, units)} ${units || 'mm'}`;
}

/** Tight one-shot gap tolerance slightly above `maxGap` (~5% safety margin rounded cleanly) capped at `cap`. */
export function suggestTightGapTolerance(maxGap: number, cap: number): number {
  if (!(maxGap > 0) || !Number.isFinite(maxGap)) return Math.min(cap, 0.1);
  const raw = maxGap * 1.05;
  const exp = Math.floor(Math.log10(raw));
  const step = Math.pow(10, exp - 1);
  const nice = Math.ceil(raw / step - 1e-9) * step;
  const rounded = Number(nice.toPrecision(6));
  return Math.min(cap, Math.max(maxGap, rounded));
}

const NON_BOUNDARY_GAP_TYPES: ReadonlySet<CadEntity['type']> = new Set([
  'hatch',
  'gradient',
  'region',
  'text',
  'mtext',
  'dimension',
  'image',
  'table',
  'tolerance',
  'leader',
  'arctext',
  'point',
  'xline',
  'ray',
]);

function isSuperHatchInsertForGap(e: CadEntity, doc: CadDocument): boolean {
  if (e.type !== 'insert' || !e.groupId) return false;
  const g = doc.groups?.[e.groupId];
  return Boolean(g && typeof g.name === 'string' && g.name.startsWith('SUPERHATCH_'));
}

export function collectBoundaryGapPrimitives(
  doc: CadDocument,
  selectedIds?: ReadonlySet<string>,
): BoundaryGapPrimitive[] {
  const filterSelection = Boolean(selectedIds && selectedIds.size > 0);
  const out: BoundaryGapPrimitive[] = [];
  for (const e of doc.entities) {
    if (filterSelection && !selectedIds!.has(e.id)) continue;
    if (!isEntityVisible(e, doc)) continue;
    if (NON_BOUNDARY_GAP_TYPES.has(e.type)) continue;
    if (isSuperHatchInsertForGap(e, doc)) continue;
    const editable =
      !isEntityLocked(e, doc) && e.type !== 'insert' && e.type !== 'xref' && e.type !== 'pdfunderlay';
    const prims = entityToPrimitives(e, doc);
    for (let i = 0; i < prims.length; i++) {
      const pr = prims[i];
      if (pr.kind === 'xline' || pr.kind === 'ray') continue;
      out.push({ prim: pr, entityId: e.id, layer: e.layer, editable });
    }
  }
  return out;
}

export interface DiagnoseHatchGapsOptions {
  selectedIds?: ReadonlySet<string>;
  /** Ignore gaps `<= gapTolerance` (defaults to `doc.settings.hatchGapTolerance ?? 0`). */
  gapTolerance?: number;
  /** Maximum gap width to pair (defaults to unit-aware cap). */
  maxGap?: number;
}

export function diagnoseHatchBoundaryGaps(
  doc: CadDocument,
  opts: DiagnoseHatchGapsOptions = {},
): BoundaryGap[] {
  const items = collectBoundaryGapPrimitives(doc, opts.selectedIds);
  if (items.length === 0) return [];
  const units = doc.settings.units || 'mm';
  const connectEps = unitConnectEps(units);
  const gapTol = Math.max(0, opts.gapTolerance ?? doc.settings.hatchGapTolerance ?? 0);
  const maxGap = opts.maxGap ?? Math.max(maxLeakGapForUnits(units), gapTol * 1.5);
  return findBoundaryGaps(items, { connectEps, minGap: gapTol, maxGap });
}

export function diagnoseHatchBoundaryLeaks(doc: CadDocument, gapTolerance?: number): Point2D[] {
  const gaps = diagnoseHatchBoundaryGaps(doc, gapTolerance !== undefined ? { gapTolerance } : {});
  return gaps.map((g) => g.point);
}

// Re-export translateEntity for convenience
export { translateEntity };
