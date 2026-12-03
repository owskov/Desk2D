import {
  angleBetweenPoints,
  BBox,
  buildArcSlotVertices,
  buildStraightSlotVertices,
  closestPointOnArc,
  CurvePrimitive,
  decomposePolyline,
  dist,
  distPointToSegment,
  filterHatchLoopsByIslandMode,
  findBoundaryLeakPoints,
  fitArcsToMicroSegments,
  intersectInfiniteLines,
  midpointLineEndpoints,
  offsetLineSymmetricGeom,
  offsetVertexChain,
  Point2D,
  pointInPolygon,
  polygonArea,
  PolylineVertex,
  pt,
  samplePolyline,
  simplifyPolylineDP,
  traceEnclosedCycleWithGapTolerance,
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
  PolylineEntity,
} from './types';
import {
  cloneEntity,
  createId,
  detectEnclosedLoops,
  entityToPrimitives,
  joinEntities,
  makeBaseProps,
  sampleSplineEntity,
  stretchEntity,
  translateEntity,
} from './entityOps';
import {
  chamferTwoLines,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  filletTwoLines,
  overkillDocument,
} from './modifyOps';
import { isEntityLocked, isEntityVisible } from './colors';
import { flattenDocument2D } from './expressTools';

/**
 * FR-001: Symmetric two-sided offset of a line or polyline with optional closed end caps ('none' | 'line' | 'arc').
 */
export function offsetEntitySymmetric(
  ent: CadEntity,
  distance: number,
  closeEnds: 'none' | 'line' | 'arc',
  doc: CadDocument,
): CadEntity[] {
  if (!(distance > 1e-9)) return [];
  const base = makeBaseProps(doc);

  if (ent.type === 'line') {
    const geom = offsetLineSymmetricGeom(ent.p1, ent.p2, distance, closeEnds);
    if (!geom) return [];
    if (closeEnds !== 'none' && geom.closedPolyline) {
      return [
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
      ];
    }
    return [
      { ...ent, id: createId(), p1: geom.sideA[0], p2: geom.sideA[1] },
      { ...ent, id: createId(), p1: geom.sideB[0], p2: geom.sideB[1] },
    ];
  }

  if (ent.type === 'polyline' && ent.vertices.length >= 2) {
    const rawPts = samplePolyline(ent.vertices, ent.closed);
    // Strip duplicated closing seam point so closed offset chains don't get a zero-length closing segment
    const pts =
      ent.closed && rawPts.length > 2 && dist(rawPts[0], rawPts[rawPts.length - 1]) < 1e-6
        ? rawPts.slice(0, -1)
        : rawPts;
    const leftPts = offsetVertexChain(pts, distance, ent.closed);
    const rightPts = offsetVertexChain(pts, -distance, ent.closed);

    if (!ent.closed && closeEnds !== 'none') {
      const capBulge = closeEnds === 'arc' ? -1 : 0;
      const verts: PolylineVertex[] = leftPts.map((p, i) => ({
        x: p.x,
        y: p.y,
        bulge: i === leftPts.length - 1 ? capBulge : 0,
      }));
      for (let i = rightPts.length - 1; i >= 0; i--) {
        verts.push({
          x: rightPts[i].x,
          y: rightPts[i].y,
          bulge: i === 0 ? capBulge : 0,
        });
      }
      return [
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
      ];
    }

    return [
      {
        ...ent,
        id: createId(),
        vertices: leftPts.map((p) => ({ x: p.x, y: p.y })),
      },
      {
        ...ent,
        id: createId(),
        vertices: rightPts.map((p) => ({ x: p.x, y: p.y })),
      },
    ];
  }

  if (ent.type === 'circle') {
    const out: CadEntity[] = [
      { ...ent, id: createId(), radius: ent.radius + distance },
    ];
    if (ent.radius - distance > 1e-6) {
      out.push({ ...ent, id: createId(), radius: ent.radius - distance });
    }
    return out;
  }

  return [];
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
  const flatDoc = flattenDocument2D(doc);
  flatDoc.settings = { ...flatDoc.settings, enforcePure2D: true };
  const report =
    zValuesFound > 0
      ? `Pure 2D (Z=0) enforced: flattened ${zValuesFound} non-zero Z coordinate(s).`
      : 'Pure 2D (Z=0) verified: zero 3D drift detected.';
  return { doc: flatDoc, zValuesFound, report };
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
): { doc: CadDocument; restored: boolean } {
  const target = doc.entities.find((e) => e.id === filletEntityId);
  if (!target || (target.type !== 'arc' && target.type !== 'line') || !target.filletMemory) {
    return { doc, restored: false };
  }
  const mem = target.filletMemory;
  const hasLine1 = doc.entities.some((e) => e.id === mem.line1Id && e.type === 'line');
  const hasLine2 = doc.entities.some((e) => e.id === mem.line2Id && e.type === 'line');
  if (!hasLine1 || !hasLine2) {
    return { doc, restored: false };
  }
  const entities = doc.entities
    .filter((e) => e.id !== filletEntityId)
    .map((e) => {
      if (e.type !== 'line') return e;
      if (e.id === mem.line1Id) {
        return mem.line1End === 0 ? { ...e, p1: { ...mem.corner } } : { ...e, p2: { ...mem.corner } };
      }
      if (e.id === mem.line2Id) {
        return mem.line2End === 0 ? { ...e, p1: { ...mem.corner } } : { ...e, p2: { ...mem.corner } };
      }
      return e;
    });
  return { doc: { ...doc, entities }, restored: true };
}

/**
 * FR-006: Dynamically update the radius of an existing remembered fillet arc in-place.
 */
export function updateSmartFilletRadius(
  doc: CadDocument,
  filletEntityId: string,
  newRadius: number,
): { doc: CadDocument; updated: boolean } {
  const target = doc.entities.find((e) => e.id === filletEntityId);
  if (!target || target.type !== 'arc' || !target.filletMemory || target.filletMemory.kind !== 'fillet') {
    return { doc, updated: false };
  }
  const mem = target.filletMemory;
  const restored = restoreFilletOrChamferCorner(doc, filletEntityId);
  if (!restored.restored) return { doc, updated: false };
  const l1 = restored.doc.entities.find((e): e is LineEntity => e.id === mem.line1Id && e.type === 'line');
  const l2 = restored.doc.entities.find((e): e is LineEntity => e.id === mem.line2Id && e.type === 'line');
  if (!l1 || !l2) return { doc, updated: false };
  const click1 = mem.line1End === 0 ? l1.p2 : l1.p1;
  const click2 = mem.line2End === 0 ? l2.p2 : l2.p1;
  const rebuilt = smartFilletTwoLines(l1, l2, newRadius, click1, click2, restored.doc);
  if (!rebuilt) return { doc, updated: false };
  const entities = restored.doc.entities.map((e) => {
    if (e.id === l1.id) return rebuilt.line1;
    if (e.id === l2.id) return rebuilt.line2;
    return e;
  });
  if (rebuilt.arc) {
    entities.push({ ...rebuilt.arc, id: filletEntityId });
  }
  return { doc: { ...restored.doc, entities }, updated: true };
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
  const inAny = (p: Point2D) =>
    windows.some((w) => p.x >= w.minX && p.x <= w.maxX && p.y >= w.minY && p.y <= w.maxY);
  let stretchedCount = 0;

  const entities = doc.entities.map((ent) => {
    if (!isEntityVisible(ent, doc) || isEntityLocked(ent, doc)) return ent;
    if (ent.type === 'line') {
      const m1 = inAny(ent.p1);
      const m2 = inAny(ent.p2);
      if (!m1 && !m2) return ent;
      stretchedCount++;
      return {
        ...ent,
        p1: m1 ? { x: ent.p1.x + delta.x, y: ent.p1.y + delta.y } : ent.p1,
        p2: m2 ? { x: ent.p2.x + delta.x, y: ent.p2.y + delta.y } : ent.p2,
      };
    }
    if (ent.type === 'polyline') {
      let hit = false;
      const vertices = ent.vertices.map((v) => {
        if (inAny(v)) {
          hit = true;
          return { ...v, x: v.x + delta.x, y: v.y + delta.y };
        }
        return v;
      });
      if (!hit) return ent;
      stretchedCount++;
      return { ...ent, vertices };
    }
    if (ent.type === 'spline') {
      let hit = false;
      const points = ent.points.map((p) => {
        if (inAny(p)) {
          hit = true;
          return { x: p.x + delta.x, y: p.y + delta.y };
        }
        return p;
      });
      if (!hit) return ent;
      stretchedCount++;
      return { ...ent, points };
    }
    if (ent.type === 'mline') {
      let hit = false;
      const points = ent.points.map((p) => {
        if (inAny(p)) {
          hit = true;
          return { x: p.x + delta.x, y: p.y + delta.y };
        }
        return p;
      });
      if (!hit) return ent;
      stretchedCount++;
      return { ...ent, points };
    }
    // Fallback for single-anchor entities: stretch once if inside any window
    for (const w of windows) {
      const candidate: CadEntity = stretchEntity(ent, w, delta);
      if (candidate !== ent) {
        stretchedCount++;
        return candidate;
      }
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

export function selectDuplicateEntities(doc: CadDocument, tol = 1e-4): string[] {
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
    if (e.type === 'polyline') {
      const verts = e.vertices;
      const fmtV = (v: PolylineVertex) => `${q(v.x)},${q(v.y)},${Math.round((v.bulge ?? 0) * 10000)}`;
      if (!e.closed || verts.length < 2) {
        // Open polyline: canonicalize forward vs reversed direction (flipping bulges accurately!)
        const fwd = verts.map(fmtV).join('|');
        const revVerts: PolylineVertex[] = verts.map((_, idx) => {
          const origIdx = verts.length - 1 - idx;
          const prevOrig = origIdx > 0 ? verts[origIdx - 1] : undefined;
          return { x: verts[origIdx].x, y: verts[origIdx].y, bulge: prevOrig ? -(prevOrig.bulge ?? 0) : 0 };
        });
        const rev = revVerts.map(fmtV).join('|');
        return `P:0:${fwd <= rev ? fwd : rev}`;
      }
      // Closed polyline: deduplicate closing vertex, then find lexicographically smallest across ALL cyclic shifts AND reversed winding!
      const ring: PolylineVertex[] =
        verts.length > 2 && dist(verts[0], verts[verts.length - 1]) <= tol
          ? verts.slice(0, -1)
          : verts;
      const m = ring.length;
      const revRing: PolylineVertex[] = ring.map((_, idx) => {
        const origIdx = (m - idx) % m;
        const prevOrigIdx = (origIdx - 1 + m) % m;
        return { x: ring[origIdx].x, y: ring[origIdx].y, bulge: -(ring[prevOrigIdx].bulge ?? 0) };
      });
      // Booth's O(n) lexicographically minimal cyclic rotation algorithm
      const boothMinRotation = (tokens: readonly string[]): number => {
        const n = tokens.length;
        if (n <= 1) return 0;
        const f = new Int32Array(2 * n);
        f.fill(-1);
        let k = 0;
        for (let j = 1; j < 2 * n; j++) {
          const sj = tokens[j % n];
          let i = f[j - k - 1];
          while (i !== -1 && sj !== tokens[(k + i + 1) % n]) {
            if (sj < tokens[(k + i + 1) % n]) k = j - i - 1;
            i = f[i];
          }
          if (sj !== tokens[(k + i + 1) % n]) {
            if (sj < tokens[k % n]) k = j;
            f[j - k] = -1;
          } else {
            f[j - k] = i + 1;
          }
        }
        return k % n;
      };
      const minCyclic = (arr: readonly PolylineVertex[]): string => {
        const tokens = arr.map(fmtV);
        const start = boothMinRotation(tokens);
        if (start === 0) return tokens.join('|');
        return [...tokens.slice(start), ...tokens.slice(0, start)].join('|');
      };
      const f = minCyclic(ring);
      const r = minCyclic(revRing);
      return `P:1:${f <= r ? f : r}`;
    }
    return null;
  };
  const seen = new Set<string>();
  const dups: string[] = [];
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    const s = sig(e);
    if (!s) continue;
    if (seen.has(s)) dups.push(e.id);
    else seen.add(s);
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
}

export interface GeometryDoctorReport {
  doc: CadDocument;
  zeroLengthRemoved: number;
  duplicatesRemoved: number;
  collinearMerged: number;
  microGapsHealed: number;
  loopsClosed: number;
  polylinesSimplified: number;
  remainingOpenLoops: Point2D[];
  summary: string;
}

export function runGeometryDoctor(doc: CadDocument, opts: GeometryDoctorOptions = {}): GeometryDoctorReport {
  const gapTol = opts.gapTolerance ?? 0.05;
  const autoFix = opts.autoFix ?? true;
  let working = structuredClone(doc);
  let zeroLengthRemoved = 0;
  let duplicatesRemoved = 0;
  let collinearMerged = 0;
  let microGapsHealed = 0;
  let loopsClosed = 0;
  let polylinesSimplified = 0;

  // 1. Remove zero-length / degenerate entities (never mutate locked entities!)
  const zeroIds = new Set(
    selectZeroLengthEntities(working, 1e-5).filter((id) => {
      const ent = working.entities.find((x) => x.id === id);
      return ent ? !isEntityLocked(ent, working) : false;
    }),
  );
  zeroLengthRemoved = zeroIds.size;
  if (autoFix && (opts.removeZeroLength ?? true) && zeroIds.size > 0) {
    working.entities = working.entities.filter((e) => !zeroIds.has(e.id));
  }

  // 2. Run OVERKILL + bulge/direction-aware duplicate detection on UNLOCKED entities only
  if (opts.removeDuplicates ?? true) {
    const lockedEntities = working.entities.filter((e) => isEntityLocked(e, working));
    const unlockedEntities = working.entities.filter((e) => !isEntityLocked(e, working));
    const unlockedDoc: CadDocument = { ...working, entities: unlockedEntities };
    const ov = overkillDocument(unlockedDoc, Math.min(gapTol, 1e-3));
    duplicatesRemoved = ov.removedCount;
    collinearMerged = ov.mergedCount;
    let nextUnlocked = ov.doc.entities;

    // Catch exact duplicate closed polylines / curves missed by segment-only overkill
    const dupIds = new Set(
      selectDuplicateEntities({ ...working, entities: nextUnlocked }, Math.min(gapTol, 1e-3)),
    );
    if (dupIds.size > 0) {
      duplicatesRemoved += dupIds.size;
      nextUnlocked = nextUnlocked.filter((e) => !dupIds.has(e.id));
    }
    if (autoFix) {
      working = { ...working, entities: [...lockedEntities, ...nextUnlocked] };
    }
  }

  // 3. Heal micro-gaps on open polylines and snap near-touching dangling line endpoints (skip locked!)
  if (opts.healMicroGaps ?? true) {
    // Close open polylines whose start/end are within gapTol
    working.entities = working.entities.map((e) => {
      if (!isEntityLocked(e, working) && e.type === 'polyline' && !e.closed && e.vertices.length >= 3) {
        const d = dist(e.vertices[0], e.vertices[e.vertices.length - 1]);
        if (d <= gapTol) {
          loopsClosed++;
          if (autoFix) {
            const verts = d < 1e-5 ? e.vertices.slice(0, -1) : [...e.vertices];
            return { ...e, vertices: verts, closed: true };
          }
        }
      }
      return e;
    });

    // Check exact point-to-curve distance against ALL other visible curves so endpoints resting on
    // the interior of an arc, circle, polyline edge, or spline are NEVER treated as dangling and pulled off!
    const visibleEntities = working.entities.filter((ent) => isEntityVisible(ent, working));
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

    // Snap only UNLOCKED dangling/open line endpoints within gapTol
    const lines = working.entities.filter((e): e is LineEntity => e.type === 'line' && !isEntityLocked(e, working));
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
          return ent ? !isEntityLocked(ent, working) : false;
        }),
      );
      if (postZero.size > 0) {
        zeroLengthRemoved += postZero.size;
        working.entities = working.entities.filter((e) => !postZero.has(e.id));
      }
    }
  }

  // 4. Optional Douglas-Peucker simplification & arc fitting on UNLOCKED noisy polylines
  if (opts.simplifyTolerance && opts.simplifyTolerance > 0) {
    working.entities = working.entities.map((e) => {
      if (!isEntityLocked(e, working) && e.type === 'polyline' && e.vertices.length >= 5 && e.vertices.every((v) => !v.bulge)) {
        const simp = simplifyPolylineDP(e.vertices, opts.simplifyTolerance!);
        const nextVerts = opts.fitArcs ? fitArcsToMicroSegments(simp, opts.simplifyTolerance!) : simp.map((p) => ({ x: p.x, y: p.y }));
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
    if (isEntityVisible(e, working)) prims.push(...entityToPrimitives(e, working));
  }
  const remainingOpenLoops = findBoundaryLeakPoints(prims, Math.min(gapTol * 0.25, 1e-3));

  const summary = `Geometry Doctor: ${zeroLengthRemoved} zero-len, ${duplicatesRemoved} duplicates, ${collinearMerged} collinear merged, ${microGapsHealed} micro-gaps healed, ${loopsClosed} loops closed, ${polylinesSimplified} simplified, ${remainingOpenLoops.length} open endpoint(s) remaining.`;
  return {
    doc: autoFix ? working : doc,
    zeroLengthRemoved,
    duplicatesRemoved,
    collinearMerged,
    microGapsHealed,
    loopsClosed,
    polylinesSimplified,
    remainingOpenLoops,
    summary,
  };
}

// ============================================================================
// FR-011: Associative Array Live Update, Block Divide/Measure & Advanced PEDIT
// ============================================================================

export function updateAssociativeArray(
  doc: CadDocument,
  arrayId: string,
  patch: Partial<AssociativeArrayMeta>,
): { doc: CadDocument; itemCount: number } {
  const members = doc.entities.filter((e) => e.arrayMeta?.arrayId === arrayId);
  if (members.length === 0) return { doc, itemCount: 0 };
  const seed = members[0];
  const meta: AssociativeArrayMeta = { ...seed.arrayMeta!, ...patch, arrayId };
  const remaining = doc.entities.filter((e) => e.arrayMeta?.arrayId !== arrayId);

  let created: CadEntity[] = [];
  const cleanSeed = { ...cloneEntity(seed), arrayMeta: undefined };

  if (meta.kind === 'rect') {
    const rows = Math.max(1, meta.rows ?? 2);
    const cols = Math.max(1, meta.cols ?? 2);
    const rowSp = meta.rowSpacing ?? 20;
    const colSp = meta.colSpacing ?? 20;
    const copies = createRectangularArray([cleanSeed], rows, cols, rowSp, colSp);
    created = [cleanSeed, ...copies].map((e) => ({ ...e, arrayMeta: meta }));
  } else if (meta.kind === 'polar' && meta.center) {
    const count = Math.max(2, meta.count ?? 6);
    const fill = meta.fillAngleDeg ?? 360;
    const copies = createPolarArray([cleanSeed], meta.center, count, fill, meta.rotateItems ?? true);
    created = [cleanSeed, ...copies].map((e) => ({ ...e, arrayMeta: meta }));
  } else if (meta.kind === 'path' && meta.pathEntityId) {
    const pathEnt = remaining.find((e) => e.id === meta.pathEntityId);
    if (pathEnt) {
      const copies = createPathArray(
        [cleanSeed],
        pathEnt,
        doc,
        'count',
        Math.max(2, meta.count ?? 5),
        meta.rotateItems ?? true,
      );
      created = [cleanSeed, ...copies].map((e) => ({ ...e, arrayMeta: meta }));
    } else {
      return { doc, itemCount: members.length };
    }
  }

  return {
    doc: { ...doc, entities: [...remaining, ...created] },
    itemCount: created.length,
  };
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
  const pts: Point2D[] = [];
  if (ent.type === 'line') pts.push(ent.p1, ent.p2);
  else if (ent.type === 'polyline') pts.push(...samplePolyline(ent.vertices, ent.closed));
  else if (ent.type === 'arc' || ent.type === 'circle') {
    const steps = 64;
    const a0 = ent.type === 'arc' ? ent.startAngle : 0;
    const sweep =
      ent.type === 'circle'
        ? Math.PI * 2
        : ent.clockwise
          ? -(((ent.startAngle - ent.endAngle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
          : (((ent.endAngle - ent.startAngle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (sweep * i) / steps;
      pts.push(pt(ent.center.x + ent.radius * Math.cos(a), ent.center.y + ent.radius * Math.sin(a)));
    }
  } else {
    return [];
  }

  if (pts.length < 2) return [];
  const cumLen = [0];
  for (let i = 1; i < pts.length; i++) cumLen.push(cumLen[i - 1] + dist(pts[i - 1], pts[i]));
  const totalLen = cumLen[cumLen.length - 1];
  if (totalLen < 1e-6) return [];

  const sampleDistances: number[] = [];
  if (mode === 'divide') {
    const n = Math.max(2, Math.floor(countOrSpacing));
    for (let i = 1; i < n; i++) sampleDistances.push((totalLen * i) / n);
  } else {
    for (let d = countOrSpacing; d < totalLen - 1e-6; d += countOrSpacing) sampleDistances.push(d);
  }

  const out: InsertEntity[] = [];
  const base = makeBaseProps(doc);
  for (const targetD of sampleDistances) {
    let segIdx = 0;
    while (segIdx < cumLen.length - 2 && cumLen[segIdx + 1] < targetD) segIdx++;
    const segLen = Math.max(1e-9, cumLen[segIdx + 1] - cumLen[segIdx]);
    const t = (targetD - cumLen[segIdx]) / segLen;
    const p0 = pts[segIdx];
    const p1 = pts[segIdx + 1];
    const pos = pt(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t);
    const rot = alignWithCurve ? angleBetweenPoints(p0, p1) : 0;
    out.push({
      ...base,
      id: createId(),
      type: 'insert',
      blockName,
      position: pos,
      scaleX: 1,
      scaleY: 1,
      rotation: rot,
    });
  }
  return out;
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
    | { kind: 'join'; candidateIds: string[] },
): { doc: CadDocument; entity: PolylineEntity | null } {
  if (op.kind === 'decurve') {
    const updated: PolylineEntity = {
      ...pl,
      vertices: pl.vertices.map((v) => ({ x: v.x, y: v.y, bulge: 0 })),
    };
    return { doc: { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) }, entity: updated };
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
    return { doc: { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) }, entity: updated };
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
    return { doc: { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) }, entity: updated };
  }

  if (op.kind === 'editVertex') {
    const verts = pl.vertices.map((v) => ({ ...v }));
    const idx = Math.max(0, Math.min(verts.length - 1, op.index));
    if (op.action === 'move' && op.point) {
      verts[idx] = { ...verts[idx], x: op.point.x, y: op.point.y };
    } else if (op.action === 'delete' && verts.length > 2) {
      verts.splice(idx, 1);
    } else if (op.action === 'insert' && op.point) {
      verts.splice(idx + 1, 0, { x: op.point.x, y: op.point.y });
    }
    const updated: PolylineEntity = { ...pl, vertices: verts };
    return { doc: { ...doc, entities: doc.entities.map((e) => (e.id === pl.id ? updated : e)) }, entity: updated };
  }

  // join
  const candidates = doc.entities.filter((e) => e.id === pl.id || op.candidateIds.includes(e.id));
  const joined = joinEntities(candidates, 1e-3);
  if (!joined || joined.joined.length === 0) return { doc, entity: pl };
  const removed = new Set(joined.consumedIds);
  const newPl = joined.joined[0];
  return {
    doc: { ...doc, entities: [...doc.entities.filter((e) => !removed.has(e.id)), ...joined.joined] },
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
    return {
      loops: filterHatchLoopsByIslandMode(stdLoops, islandMode),
      leakPoints: [],
      usedGapBridge: false,
    };
  }

  const prims: CurvePrimitive[] = [];
  for (const e of doc.entities) {
    if (isEntityVisible(e, doc)) prims.push(...entityToPrimitives(e, doc));
  }

  const outerLoop = traceEnclosedCycleWithGapTolerance(prims, seedPt, Math.max(0, gapTolerance));
  if (outerLoop && outerLoop.length >= 3) {
    // Also detect any closed entity islands inside the bridged outer loop
    const islands: Point2D[][] = [];
    for (const e of doc.entities) {
      if (!isEntityVisible(e, doc)) continue;
      let pts: Point2D[] | null = null;
      if (e.type === 'circle') {
        pts = Array.from({ length: 32 }, (_, i) => {
          const a = (i * Math.PI * 2) / 32;
          return pt(e.center.x + e.radius * Math.cos(a), e.center.y + e.radius * Math.sin(a));
        });
      } else if (e.type === 'polyline' && e.closed && e.vertices.length >= 3) {
        pts = samplePolyline(e.vertices, true);
      }
      if (pts && pts.length >= 3 && Math.abs(polygonArea(pts)) < Math.abs(polygonArea(outerLoop)) - 1e-4) {
        if (pointInPolygon(pts[0], outerLoop)) islands.push(pts);
      }
    }
    const allLoops = filterHatchLoopsByIslandMode([outerLoop, ...islands], islandMode);
    return { loops: allLoops, leakPoints: [], usedGapBridge: gapTolerance > 0 };
  }

  const leakPoints = findBoundaryLeakPoints(prims, Math.max(1e-3, gapTolerance * 0.1));
  return { loops: null, leakPoints, usedGapBridge: false };
}

export function diagnoseHatchBoundaryLeaks(doc: CadDocument, gapTolerance = 1e-3): Point2D[] {
  const prims: CurvePrimitive[] = [];
  for (const e of doc.entities) {
    if (isEntityVisible(e, doc)) prims.push(...entityToPrimitives(e, doc));
  }
  return findBoundaryLeakPoints(prims, gapTolerance);
}

// Re-export translateEntity for convenience
export { translateEntity };
