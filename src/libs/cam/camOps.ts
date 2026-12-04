import {
  add,
  angleBetweenPoints,
  bboxFromPoints,
  bboxSize,
  dist,
  distPointToSegment,
  len,
  normalizeAngle,
  offsetVertexChain,
  perp,
  Point2D,
  pointInPolygon,
  polygonArea,
  PolylineVertex,
  pt,
  rotatePoint,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
  samplePolyline,
  scale,
  sub,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  createId,
  isEntityVisible,
  makeBaseProps,
  PolylineEntity,
  sampleSplineEntity,
  translateEntity,
} from '@core/index';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

/** Signed polygon area (>0 CCW, <0 CW) */
function signedPolygonArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function dedupeRing(pts: Point2D[], tol = 1e-6): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || dist(out[out.length - 1], p) > tol) out.push(p);
  }
  while (out.length > 2 && dist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

function entityToClosedPoints(ent: CadEntity): Point2D[] | null {
  if (ent.type === 'circle') {
    return sampleArc(
      { center: ent.center, radius: ent.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
      48,
    ).slice(0, -1);
  }
  if (ent.type === 'ellipse' && (ent.startAngle === undefined || ent.endAngle === undefined)) {
    return dedupeRing(sampleEllipse(ent, 48));
  }
  if (
    ent.type === 'polyline' &&
    ent.vertices.length >= 3 &&
    (ent.closed || dist(ent.vertices[0], ent.vertices[ent.vertices.length - 1]) < 1e-3)
  ) {
    const pts = dedupeRing(samplePolyline(ent.vertices, true));
    return pts.length >= 3 ? pts : null;
  }
  if (ent.type === 'spline' && ent.closed && ent.points.length >= 3) {
    const pts = dedupeRing(sampleSplineEntity(ent, 48));
    return pts.length >= 3 ? pts : null;
  }
  return null;
}

function polygonCentroid(pts: readonly Point2D[]): Point2D {
  let sx = 0, sy = 0;
  for (const p of pts) { sx += p.x; sy += p.y; }
  const n = Math.max(1, pts.length);
  return pt(sx / n, sy / n);
}

function segmentsIntersectInclusive(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, eps = 1e-9): boolean {
  const orient = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const onSeg = (p: Point2D, q: Point2D, r: Point2D) =>
    q.x <= Math.max(p.x, r.x) + eps &&
    q.x >= Math.min(p.x, r.x) - eps &&
    q.y <= Math.max(p.y, r.y) + eps &&
    q.y >= Math.min(p.y, r.y) - eps;

  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);

  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) {
    return true;
  }
  if (Math.abs(o1) <= eps && onSeg(a1, b1, a2)) return true;
  if (Math.abs(o2) <= eps && onSeg(a1, b2, a2)) return true;
  if (Math.abs(o3) <= eps && onSeg(b1, a1, b2)) return true;
  if (Math.abs(o4) <= eps && onSeg(b1, a2, b2)) return true;
  return false;
}

function hasSelfIntersection(pts: readonly Point2D[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i], a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j], b2 = pts[(j + 1) % n];
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

function ringEdgesIntersect(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  const na = a.length;
  const nb = b.length;
  for (let i = 0; i < na; i++) {
    const a1 = a[i], a2 = a[(i + 1) % na];
    for (let j = 0; j < nb; j++) {
      const b1 = b[j], b2 = b[(j + 1) % nb];
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

function ringStrictlyInside(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  if (inner.length < 3 || outer.length < 3) return false;
  // A contour that crosses or touches the outer boundary is NOT a strict interior hole!
  if (ringEdgesIntersect(inner, outer)) return false;
  // By the Jordan Curve Theorem, for simple non-crossing rings, ALL vertices inside `outer`
  // (plus an edge midpoint to reject degenerate collinear overlap) guarantees strict containment
  // even for concave/U-shaped rings whose vertex average falls outside the ring!
  for (const p of inner) {
    if (!pointInPolygon(p, outer)) return false;
  }
  const mid0 = pt((inner[0].x + inner[1].x) * 0.5, (inner[0].y + inner[1].y) * 0.5);
  return pointInPolygon(mid0, outer);
}

// ============================================================================
// FR-037: Kerf & Tool Diameter Compensation (KERFCOMP)
// ============================================================================

export interface KerfCompOptions {
  kerfWidth: number;
  targetLayer?: string;
  keepOriginal?: boolean;
}

export interface KerfCompResult {
  doc: CadDocument;
  outerCompensated: number;
  innerCompensated: number;
  createdIds: string[];
  createdEntities: CadEntity[];
  replacedIds: string[];
  collapsedIds: string[];
}

export function applyKerfCompensation(
  doc: CadDocument,
  entityIds: readonly string[],
  options: KerfCompOptions,
): KerfCompResult {
  const halfKerf = options.kerfWidth / 2;
  if (!(halfKerf > 1e-6)) {
    return { doc, outerCompensated: 0, innerCompensated: 0, createdIds: [], createdEntities: [], replacedIds: [], collapsedIds: [] };
  }

  const idSet = new Set(entityIds);
  const items: Array<{ ent: CadEntity; pts: Point2D[]; area: number }> = [];
  for (const ent of doc.entities) {
    if (!idSet.has(ent.id)) continue;
    const pts = entityToClosedPoints(ent);
    if (pts) items.push({ ent, pts, area: Math.abs(signedPolygonArea(pts)) });
  }
  if (items.length === 0) {
    return { doc, outerCompensated: 0, innerCompensated: 0, createdIds: [], createdEntities: [], replacedIds: [], collapsedIds: [] };
  }

  const created: CadEntity[] = [];
  const createdIds: string[] = [];
  const collapsedIds: string[] = [];
  const replacedIds = new Set<string>();
  let outerCompensated = 0;
  let innerCompensated = 0;
  const base = makeBaseProps(doc);
  const unitScale = 1 / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const minValidArea = 1e-4 * unitScale * unitScale;
  const areaEps = 1e-6 * unitScale * unitScale;

  for (let i = 0; i < items.length; i++) {
    const { ent, pts, area } = items[i];
    let depth = 0;
    for (let j = 0; j < items.length; j++) {
      if (i === j || items[j].area <= area + areaEps) continue;
      if (ringStrictlyInside(pts, items[j].pts)) depth++;
    }
    const isOuter = depth % 2 === 0;
    const layer = options.targetLayer ?? ent.layer;

    if (ent.type === 'circle') {
      const nextR = isOuter ? ent.radius + halfKerf : ent.radius - halfKerf;
      if (nextR > 1e-5 * unitScale) {
        const id = createId();
        createdIds.push(id);
        replacedIds.add(ent.id);
        created.push({ ...ent, id, layer, radius: nextR });
        if (isOuter) outerCompensated++;
        else innerCompensated++;
      } else {
        collapsedIds.push(ent.id);
      }
      continue;
    }

    const origSignedArea = signedPolygonArea(pts);
    const isCCW = origSignedArea >= 0;
    const outwardSign = isCCW ? -1 : 1;
    const signedOffset = (isOuter ? outwardSign : -outwardSign) * halfKerf;
    const offsetPts = dedupeRing(offsetVertexChain(pts, signedOffset, true));
    const nextSignedArea = offsetPts.length >= 3 ? signedPolygonArea(offsetPts) : 0;

    // Reject collapsed, inverted-winding, double-inverted (flipped past center), or self-intersecting offsets!
    const sameSign =
      (origSignedArea >= 0 && nextSignedArea > minValidArea) ||
      (origSignedArea < 0 && nextSignedArea < -minValidArea);
    const nextAbsArea = Math.abs(nextSignedArea);
    let edgesAligned = true;
    if (offsetPts.length === pts.length) {
      for (let k = 0; k < pts.length; k++) {
        const oa = pts[k], ob = pts[(k + 1) % pts.length];
        const na = offsetPts[k], nb = offsetPts[(k + 1) % offsetPts.length];
        const dot = (ob.x - oa.x) * (nb.x - na.x) + (ob.y - oa.y) * (nb.y - na.y);
        if (dot <= 1e-12 * unitScale * unitScale) {
          edgesAligned = false;
          break;
        }
      }
    }
    const containmentOk = isOuter
      ? nextAbsArea > area + areaEps
      : nextAbsArea < area - areaEps && offsetPts.every((p) => pointInPolygon(p, pts));
    const valid = offsetPts.length >= 3 && sameSign && edgesAligned && containmentOk && !hasSelfIntersection(offsetPts);
    if (!valid) {
      collapsedIds.push(ent.id);
      continue;
    }

    const id = createId();
    createdIds.push(id);
    replacedIds.add(ent.id);
    created.push({
      ...base,
      id,
      layer,
      color: ent.color,
      type: 'polyline',
      closed: true,
      vertices: offsetPts.map((p) => ({ x: p.x, y: p.y })),
    });
    if (isOuter) outerCompensated++;
    else innerCompensated++;
  }

  const kept = options.keepOriginal ?? true ? doc.entities : doc.entities.filter((e) => !replacedIds.has(e.id));
  return {
    doc: { ...doc, entities: [...kept, ...created] },
    outerCompensated,
    innerCompensated,
    createdIds,
    createdEntities: created,
    replacedIds: [...replacedIds],
    collapsedIds,
  };
}

// ============================================================================
// FR-038: True-Shape 2D Nesting (Bounded Multi-Sheet Packing with True Clearance)
// ============================================================================

export interface NestOptions {
  sheetWidth: number;
  sheetHeight: number;
  spacing?: number;
  allowedRotationsDeg?: number[];
  quantities?: Record<string, number>;
  drawSheetFrames?: boolean;
  sheetGap?: number;
}

export interface NestedPartPlacement {
  sourceId: string;
  placedEntityId: string;
  sheetIndex: number;
  x: number;
  y: number;
  rotationDeg: number;
}

export interface NestResult {
  doc: CadDocument;
  sheetsUsed: number;
  utilizationPct: number;
  placedCount: number;
  unplacedIds: string[];
  placements: NestedPartPlacement[];
  addedEntities: CadEntity[];
}

function polygonsOverlapOrTooClose(a: readonly Point2D[], b: readonly Point2D[], minClearance: number): boolean {
  const ba = bboxFromPoints(a);
  const bb = bboxFromPoints(b);
  const pad = Math.max(0, minClearance) - 1e-6;
  if (ba.maxX + pad < bb.minX || bb.maxX + pad < ba.minX || ba.maxY + pad < bb.minY || bb.maxY + pad < ba.minY) {
    return false;
  }
  // Centroid containment catches identical overlapping polygons immediately
  if (pointInPolygon(polygonCentroid(a), b) || pointInPolygon(polygonCentroid(b), a)) return true;
  for (const p of a) if (pointInPolygon(p, b)) return true;
  for (const p of b) if (pointInPolygon(p, a)) return true;
  // Edge midpoints + inclusive edge intersections
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i], a2 = a[(i + 1) % a.length];
    if (pointInPolygon(pt((a1.x + a2.x) * 0.5, (a1.y + a2.y) * 0.5), b)) return true;
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j], b2 = b[(j + 1) % b.length];
      if (segmentsIntersectInclusive(a1, a2, b1, b2)) return true;
      if (pad > 1e-6) {
        if (
          distPointToSegment(a1, b1, b2) < pad ||
          distPointToSegment(b1, a1, a2) < pad
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function nestParts2D(
  doc: CadDocument,
  entityIds: readonly string[],
  options: NestOptions,
): NestResult {
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const minSheet = mmToDoc(1);
  const sheetW = Number.isFinite(options.sheetWidth) ? Math.max(minSheet, options.sheetWidth) : mmToDoc(600);
  const sheetH = Number.isFinite(options.sheetHeight) ? Math.max(minSheet, options.sheetHeight) : mmToDoc(400);
  const defaultSpacing = mmToDoc(5);
  const spacing = Number.isFinite(options.spacing ?? defaultSpacing) ? Math.max(0, options.spacing ?? defaultSpacing) : defaultSpacing;
  const rotations = options.allowedRotationsDeg?.length ? options.allowedRotationsDeg : [0, 90];
  const sheetGap = options.sheetGap ?? Math.max(mmToDoc(20), sheetW * 0.08);

  const idSet = new Set(entityIds);
  const jobs: Array<{ ent: CadEntity; pts: Point2D[]; area: number }> = [];
  for (const e of doc.entities) {
    if (!idSet.has(e.id)) continue;
    const pts = entityToClosedPoints(e);
    if (!pts) continue;
    const rawQty = options.quantities?.[e.id] ?? 1;
    const qty = Math.min(500, Math.max(1, Math.floor(Number.isFinite(rawQty) ? rawQty : 1)));
    const area = Math.abs(polygonArea(pts));
    for (let q = 0; q < qty; q++) jobs.push({ ent: e, pts, area });
  }
  jobs.sort((a, b) => b.area - a.area);

  interface SheetState {
    placedPolys: Point2D[][];
    placedBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }>;
    candidateXs: number[];
    candidateYs: number[];
  }
  const sheets: SheetState[] = [];
  const makeSheet = (): SheetState => ({
    placedPolys: [],
    placedBoxes: [],
    candidateXs: [spacing],
    candidateYs: [spacing],
  });

  const placements: NestedPartPlacement[] = [];
  const unplacedIds: string[] = [];
  const placedEntities: CadEntity[] = [];
  let totalPartArea = 0;
  const base = makeBaseProps(doc);

  for (const job of jobs) {
    const origBox = bboxFromPoints(job.pts);
    const center = pt((origBox.minX + origBox.maxX) / 2, (origBox.minY + origBox.maxY) / 2);

    const rotVariants = rotations
      .map((deg) => {
        const rad = (deg * Math.PI) / 180;
        const rPts = job.pts.map((p) => rotatePoint(p, center, rad));
        const rBox = bboxFromPoints(rPts);
        const normPts = rPts.map((p) => pt(p.x - rBox.minX, p.y - rBox.minY));
        const sz = bboxSize(rBox);
        return { deg, rad, normPts, w: sz.width, h: sz.height };
      })
      .filter((v) => v.w + spacing * 2 <= sheetW + 1e-6 && v.h + spacing * 2 <= sheetH + 1e-6);

    // Pre-check: if no rotation can physically fit on a blank sheet, mark unplaced immediately (no infinite loop!)
    if (rotVariants.length === 0) {
      unplacedIds.push(job.ent.id);
      continue;
    }

    let placed = false;
    // Bounded loop: try existing sheets plus AT MOST ONE new sheet for this part!
    const maxSheetIdx = sheets.length;
    for (let sIdx = 0; sIdx <= maxSheetIdx && !placed; sIdx++) {
      const isNewSheet = sIdx === sheets.length;
      const sheet = isNewSheet ? makeSheet() : sheets[sIdx];
      let best: { x: number; y: number; v: (typeof rotVariants)[number]; score: number; poly: Point2D[] } | null = null;

      for (const v of rotVariants) {
        for (const cy of sheet.candidateYs) {
          if (cy + v.h + spacing > sheetH + 1e-6) continue;
          for (const cx of sheet.candidateXs) {
            if (cx + v.w + spacing > sheetW + 1e-6) continue;
            const candPoly = v.normPts.map((p) => pt(p.x + cx, p.y + cy));
            let collides = false;
            for (let k = 0; k < sheet.placedPolys.length; k++) {
              if (polygonsOverlapOrTooClose(candPoly, sheet.placedPolys[k], spacing)) {
                collides = true;
                break;
              }
            }
            if (!collides) {
              const score = cy * 10000 + cx;
              if (!best || score < best.score) {
                best = { x: cx, y: cy, v, score, poly: candPoly };
              }
            }
          }
        }
      }

      if (best) {
        if (isNewSheet) sheets.push(sheet);
        sheet.placedPolys.push(best.poly);
        sheet.placedBoxes.push({ minX: best.x, minY: best.y, maxX: best.x + best.v.w, maxY: best.y + best.v.h });
        // Retain full floating-point precision so tight exact-fit parts pack onto the same sheet
        const nextX = best.x + best.v.w + spacing;
        const nextY = best.y + best.v.h + spacing;
        if (!sheet.candidateXs.some((cx) => Math.abs(cx - nextX) < 1e-9)) {
          sheet.candidateXs.push(nextX);
          sheet.candidateXs.sort((a, b) => a - b);
        }
        if (!sheet.candidateYs.some((cy) => Math.abs(cy - nextY) < 1e-9)) {
          sheet.candidateYs.push(nextY);
          sheet.candidateYs.sort((a, b) => a - b);
        }

        const sheetOffsetX = sIdx * (sheetW + sheetGap);
        const placedId = createId();
        const worldPts = best.poly.map((p) => pt(p.x + sheetOffsetX, p.y));
        placedEntities.push({
          ...base,
          id: placedId,
          layer: job.ent.layer,
          color: job.ent.color,
          type: 'polyline',
          closed: true,
          vertices: worldPts.map((p) => ({ x: p.x, y: p.y })),
        });
        placements.push({
          sourceId: job.ent.id,
          placedEntityId: placedId,
          sheetIndex: sIdx,
          x: best.x + sheetOffsetX,
          y: best.y,
          rotationDeg: best.v.deg,
        });
        totalPartArea += job.area;
        placed = true;
      }
    }

    if (!placed) unplacedIds.push(job.ent.id);
  }

  const frames: CadEntity[] = [];
  if (options.drawSheetFrames ?? true) {
    for (let s = 0; s < sheets.length; s++) {
      const ox = s * (sheetW + sheetGap);
      frames.push({
        ...base,
        id: createId(),
        layer: 'DEFPOINTS',
        color: '#64748b',
        linetype: 'DASHED',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: ox, y: 0 },
          { x: ox + sheetW, y: 0 },
          { x: ox + sheetW, y: sheetH },
          { x: ox, y: sheetH },
        ],
      });
    }
  }

  const sheetsUsed = sheets.length;
  const totalSheetArea = Math.max(1e-12, sheetsUsed * sheetW * sheetH);
  const utilizationPct = sheetsUsed === 0 ? 0 : Number(((totalPartArea / totalSheetArea) * 100).toFixed(2));
  const addedEntities = [...frames, ...placedEntities];

  return {
    doc: { ...doc, entities: [...doc.entities, ...addedEntities] },
    sheetsUsed,
    utilizationPct,
    placedCount: placements.length,
    unplacedIds,
    placements,
    addedEntities,
  };
}

// ============================================================================
// FR-039: True Circular-Arc Dog-Bone / T-Bone Fillets, Finger-Joints & Tab-and-Slot
// ============================================================================

function computeArcBulgeThroughMid(center: Point2D, pStart: Point2D, pThrough: Point2D, pEnd: Point2D): number {
  const a0 = angleBetweenPoints(center, pStart);
  const aMid = angleBetweenPoints(center, pThrough);
  const a1 = angleBetweenPoints(center, pEnd);
  const ccwSweep = normalizeAngle(a1 - a0);
  const midOff = normalizeAngle(aMid - a0);
  const isCCW = midOff <= ccwSweep + 1e-6;
  const sweep = isCCW ? ccwSweep : -(Math.PI * 2 - ccwSweep);
  return Math.tan(sweep / 4);
}

/**
 * FR-039: Insert mathematically exact circular-arc Dog-Bone or T-Bone reliefs (using polyline `bulge`)
 * so a round CNC cutter of `toolDiameter` physically clears square/arbitrary corners!
 * `cornerMode`: `'concave'` (outer profiles with reflex corners), `'convex'` (interior rectangular pockets), or `'all'`.
 */
export function applyDogBoneFillets(
  pl: PolylineEntity,
  toolDiameter: number,
  style: 'dogbone' | 'tbone' = 'dogbone',
  cornerMode: 'concave' | 'convex' | 'all' = 'concave',
  clearanceTolerance = 0.01,
): { entity: PolylineEntity; cornersModified: number } {
  const r = toolDiameter / 2;
  const rEff = r * (1 + Math.max(0, clearanceTolerance));
  if (!(rEff > 1e-6) || !pl.closed || pl.vertices.length < 3) {
    return { entity: pl, cornersModified: 0 };
  }
  // Deduplicate consecutive coincident vertices while preserving original bulges
  const verts: PolylineVertex[] = [];
  for (const v of pl.vertices) {
    if (verts.length === 0 || dist(verts[verts.length - 1], v) > 1e-6) {
      verts.push({ x: v.x, y: v.y, ...(v.bulge ? { bulge: v.bulge } : {}) });
    }
  }
  while (verts.length > 2 && dist(verts[0], verts[verts.length - 1]) <= 1e-6) verts.pop();
  if (verts.length < 3) return { entity: pl, cornersModified: 0 };

  const ccw = signedPolygonArea(verts) >= 0;
  const n = verts.length;
  const edgeLens: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    edgeLens[i] = dist(verts[i], verts[(i + 1) % n]);
  }

  // Pass 1: evaluate candidate corner reliefs and per-edge leg consumption budgets
  interface CornerPlan {
    active: boolean;
    inNeed: number;
    outNeed: number;
    pStart: Point2D;
    pEnd: Point2D;
    bulge: number;
  }
  const plans: CornerPlan[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const prevIdx = (i - 1 + n) % n;
    const nextIdx = (i + 1) % n;
    const prev = verts[prevIdx];
    const curr = verts[i];
    const next = verts[nextIdx];
    // Preserve any existing arc segments adjacent to this corner
    if (Math.abs(prev.bulge ?? 0) > 1e-6 || Math.abs(curr.bulge ?? 0) > 1e-6) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }
    const vIn = sub(curr, prev);
    const vOut = sub(next, curr);
    const lIn = edgeLens[prevIdx];
    const lOut = edgeLens[i];
    if (lIn < 1e-6 || lOut < 1e-6) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }
    const cross = vIn.x * vOut.y - vIn.y * vOut.x;
    const isConcave = ccw ? cross < -1e-6 : cross > 1e-6;
    const isConvex = ccw ? cross > 1e-6 : cross < -1e-6;
    const shouldModify =
      (cornerMode === 'concave' && isConcave) ||
      (cornerMode === 'convex' && isConvex) ||
      (cornerMode === 'all' && (isConcave || isConvex));

    if (!shouldModify) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }

    const uIn = scale(vIn, 1 / lIn);
    const uOut = scale(vOut, 1 / lOut);
    const airBisectorRaw = sub(uOut, uIn);
    const bl = len(airBisectorRaw);
    if (bl < 1e-6) {
      plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
      continue;
    }
    const airDir = scale(airBisectorRaw, 1 / bl);
    const cosPhi = Math.max(0.15, Math.min(0.999, airDir.x * -uIn.x + airDir.y * -uIn.y));

    if (style === 'tbone') {
      const need = 2 * rEff;
      if (lOut < need + 1e-4) {
        plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
        continue;
      }
      const center = add(curr, scale(uOut, rEff));
      const pStart = curr;
      const pEnd = add(curr, scale(uOut, need));
      const nOut = perp(uOut);
      const matNormal = nOut.x * uIn.x + nOut.y * uIn.y >= 0 ? nOut : scale(nOut, -1);
      const pMid = add(center, scale(matNormal, rEff));
      const bulge = computeArcBulgeThroughMid(center, pStart, pMid, pEnd);
      plans[i] = { active: true, inNeed: 0, outNeed: need, pStart, pEnd, bulge };
    } else {
      const dLeg = 2 * rEff * cosPhi;
      if (lIn < dLeg + 1e-4 || lOut < dLeg + 1e-4) {
        plans[i] = { active: false, inNeed: 0, outNeed: 0, pStart: curr, pEnd: curr, bulge: 0 };
        continue;
      }
      const center = add(curr, scale(airDir, rEff));
      const pBefore = sub(curr, scale(uIn, dLeg));
      const pAfter = add(curr, scale(uOut, dLeg));
      const bulge = computeArcBulgeThroughMid(center, pBefore, curr, pAfter);
      plans[i] = { active: true, inNeed: dLeg, outNeed: dLeg, pStart: pBefore, pEnd: pAfter, bulge };
    }
  }

  // Pass 2: enforce shared-edge budget so adjacent corner reliefs NEVER overlap or reverse an edge!
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (plans[i].active && plans[j].active) {
      if (plans[i].outNeed + plans[j].inNeed > edgeLens[i] - 1e-4) {
        plans[j].active = false;
        plans[j].inNeed = 0;
        plans[j].outNeed = 0;
      }
    }
  }

  // Pass 3: assemble final polyline preserving unmodified bulges
  const outVerts: PolylineVertex[] = [];
  let cornersModified = 0;
  for (let i = 0; i < n; i++) {
    const p = plans[i];
    if (p.active) {
      cornersModified++;
      outVerts.push({ x: p.pStart.x, y: p.pStart.y, bulge: p.bulge }, { x: p.pEnd.x, y: p.pEnd.y, bulge: 0 });
    } else {
      outVerts.push({ x: verts[i].x, y: verts[i].y, ...(verts[i].bulge ? { bulge: verts[i].bulge } : {}) });
    }
  }

  // Final self-intersection safety check on sampled outline
  const sampledOut = dedupeRing(samplePolyline(outVerts, true));
  if (cornersModified > 0 && hasSelfIntersection(sampledOut)) {
    return { entity: pl, cornersModified: 0 };
  }

  return { entity: { ...pl, vertices: outVerts }, cornersModified };
}

export type FingerEdgePolarity = 'tabs' | 'slots' | 'flat';

/**
 * FR-039: Generate a manifold laser/CNC finger-joint panel with crisp 90° corners,
 * zero duplicate vertices, monotonic edge progression, and configurable per-edge polarity.
 */
export function generateFingerJointPanel(
  width: number,
  height: number,
  materialThickness: number,
  fingerCount: number,
  kerfClearance: number,
  doc: CadDocument,
  origin: Point2D = pt(0, 0),
  edgePolarity?: { bottom?: FingerEdgePolarity; right?: FingerEdgePolarity; top?: FingerEdgePolarity; left?: FingerEdgePolarity },
): PolylineEntity {
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const w = Math.max(mmToDoc(1), width);
  const h = Math.max(mmToDoc(1), height);
  const n = Math.max(3, fingerCount % 2 === 0 ? fingerCount + 1 : fingerCount);
  const t = Math.max(mmToDoc(0.5), materialThickness);
  const k = Math.max(0, kerfClearance);
  const rawVerts: Point2D[] = [];

  const pushPt = (p: Point2D) => {
    if (rawVerts.length === 0 || dist(rawVerts[rawVerts.length - 1], p) > 1e-6) {
      rawVerts.push(p);
    }
  };

  const addNotchedEdge = (p0: Point2D, p1: Point2D, outNormal: Point2D, mode: FingerEdgePolarity) => {
    pushPt(p0);
    if (mode === 'flat') {
      pushPt(p1);
      return;
    }
    const d = sub(p1, p0);
    const L = len(d);
    const u = scale(d, 1 / L);
    const step = L / n;
    // Clamp kerf so adjacent tabs/slots can never collide or reverse monotonicity
    const effK = Math.min(k, step * 0.4);
    const protrudeTabs = mode === 'tabs';
    const dirSign = protrudeTabs ? 1 : -1;
    // Emit ONLY notch transitions for odd indices; baseline spans connect monotonically between notches!
    for (let i = 1; i < n; i += 2) {
      const s0 = Math.max(1e-4, Math.min(L - 1e-4, i * step + (protrudeTabs ? -effK / 2 : effK / 2)));
      const s1 = Math.max(s0 + 1e-4, Math.min(L - 1e-4, (i + 1) * step + (protrudeTabs ? effK / 2 : -effK / 2)));
      const a = add(p0, scale(u, s0));
      const b = add(p0, scale(u, s1));
      pushPt(a);
      pushPt(add(a, scale(outNormal, t * dirSign)));
      pushPt(add(b, scale(outNormal, t * dirSign)));
      pushPt(b);
    }
    pushPt(p1);
  };

  const c0 = origin;
  const c1 = pt(origin.x + w, origin.y);
  const c2 = pt(origin.x + w, origin.y + h);
  const c3 = pt(origin.x, origin.y + h);

  addNotchedEdge(c0, c1, pt(0, -1), edgePolarity?.bottom ?? 'tabs');
  addNotchedEdge(c1, c2, pt(1, 0), edgePolarity?.right ?? 'tabs');
  addNotchedEdge(c2, c3, pt(0, 1), edgePolarity?.top ?? 'tabs');
  addNotchedEdge(c3, c0, pt(-1, 0), edgePolarity?.left ?? 'tabs');

  const clean = dedupeRing(rawVerts, 1e-6);
  return {
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: clean.map((p) => ({ x: p.x, y: p.y })),
  };
}

/**
 * FR-039: Generate an interlocking Tab-and-Slot pair with automatic geometry overlap validation.
 */
export function generateTabAndSlotPair(
  length: number,
  materialThickness: number,
  tabWidth: number,
  tabCount: number,
  clearance: number,
  doc: CadDocument,
  origin: Point2D = pt(0, 0),
): { tabEdge: PolylineEntity; slots: PolylineEntity[]; feasible: boolean; error?: string } {
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const L = Math.max(0, length);
  const th = Math.max(mmToDoc(0.5), materialThickness);
  const cl = Math.max(0, clearance);
  const minGap = mmToDoc(0.5);
  const minTab = mmToDoc(0.5);
  const base = makeBaseProps(doc);

  // Explicit feasibility check: find the highest feasible tab count <= tabCount so every slot
  // [cx - (tw+cl)/2, cx + (tw+cl)/2] stays strictly inside (0, L) AND separated from neighbors by >= minGap.
  const requestedCount = Math.max(1, Math.floor(tabCount));
  let count = 0;
  let spacing = 0;
  let maxSafeTabW = 0;
  if (L > 0) {
    for (let c = requestedCount; c >= 1; c--) {
      const sp = L / (c + 1);
      // For a single centered slot (c === 1), only panel end-margins apply; for c >= 2, also enforce inter-slot gap!
      const safeW =
        c === 1
          ? 2 * (sp - minGap) - cl
          : Math.min(sp - cl - minGap, 2 * (sp - minGap) - cl);
      if (safeW >= minTab - 1e-6) {
        count = c;
        spacing = sp;
        maxSafeTabW = safeW;
        break;
      }
    }
  }
  if (count < 1) {
    const emptyEdge: PolylineEntity = {
      ...base,
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(origin.x, origin.y), pt(origin.x + Math.max(mmToDoc(1), L), origin.y)],
    };
    return {
      tabEdge: emptyEdge,
      slots: [],
      feasible: false,
      error: `Infeasible tab-and-slot geometry: panel length ${L} with clearance ${cl} cannot fit a minimum slot (${minTab + cl} + ${2 * minGap} margins).`,
    };
  }
  const tw = Math.min(Math.max(minTab, tabWidth), maxSafeTabW);

  const verts: PolylineVertex[] = [pt(origin.x, origin.y)];
  const slots: PolylineEntity[] = [];

  for (let i = 1; i <= count; i++) {
    const cx = origin.x + spacing * i;
    const x0 = cx - tw / 2;
    const x1 = cx + tw / 2;
    verts.push(pt(x0, origin.y), pt(x0, origin.y - th), pt(x1, origin.y - th), pt(x1, origin.y));

    const sx0 = x0 - cl / 2;
    const sx1 = x1 + cl / 2;
    const sy0 = origin.y + th * 3 - (th + cl) / 2;
    const sy1 = origin.y + th * 3 + (th + cl) / 2;
    slots.push({
      ...base,
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(sx0, sy0), pt(sx1, sy0), pt(sx1, sy1), pt(sx0, sy1)],
    });
  }
  verts.push(pt(origin.x + L, origin.y));

  const tabEdge: PolylineEntity = {
    ...base,
    id: createId(),
    type: 'polyline',
    closed: false,
    vertices: verts,
  };
  return { tabEdge, slots, feasible: true };
}

// ============================================================================
// FR-040: Unit-Safe 2D CAM / G-Code Exporter (GRBL / ISO)
// ============================================================================

export interface CamUnitDefaults {
  sheetW: number;
  sheetH: number;
  partSpacing: number;
  kerfW: number;
  fingerW: number;
  fingerH: number;
  matThk: number;
  cutDepth: number;
  stepDown: number;
  feedRate: number;
  gcodeUnits: 'mm' | 'in';
}

/**
 * Unit-aware safe CAM defaults so opening CNC/Laser/Nesting/G-Code Studio on an inch, cm, m, or ft
 * drawing NEVER pre-fills 25.4× oversized millimeter plunges or feeds!
 */
export function getDefaultCamParamsForUnits(units: CadUnit): CamUnitDefaults {
  switch (units) {
    case 'in':
      return {
        sheetW: 24,
        sheetH: 16,
        partSpacing: 0.2,
        kerfW: 0.006,
        fingerW: 5,
        fingerH: 3,
        matThk: 0.125,
        cutDepth: 0.25,
        stepDown: 0.08,
        feedRate: 30,
        gcodeUnits: 'in',
      };
    case 'ft':
      return {
        sheetW: 2,
        sheetH: 1.333,
        partSpacing: 0.02,
        kerfW: 0.0005,
        fingerW: 0.4,
        fingerH: 0.25,
        matThk: 0.01,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
    case 'cm':
      return {
        sheetW: 60,
        sheetH: 40,
        partSpacing: 0.5,
        kerfW: 0.015,
        fingerW: 12,
        fingerH: 8,
        matThk: 0.3,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
    case 'm':
      return {
        sheetW: 0.6,
        sheetH: 0.4,
        partSpacing: 0.005,
        kerfW: 0.00015,
        fingerW: 0.12,
        fingerH: 0.08,
        matThk: 0.003,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
    case 'mm':
    default:
      return {
        sheetW: 600,
        sheetH: 400,
        partSpacing: 5,
        kerfW: 0.15,
        fingerW: 120,
        fingerH: 80,
        matThk: 3,
        cutDepth: 6,
        stepDown: 2,
        feedRate: 800,
        gcodeUnits: 'mm',
      };
  }
}

export type CamPostProcessor = 'grbl' | 'linuxcnc' | 'mach3' | 'fanuc' | 'marlin';
export type CamCutterComp = 'none' | 'G41' | 'G42';
export type CamDrillCycle = 'none' | 'G81' | 'G83';

export interface CamToolPreset {
  id: string;
  toolNumber: number;
  name: string;
  kind: 'endmill' | 'vbit' | 'drill' | 'laser';
  diameterMm: number;
  flutes: number;
  spindleRpm: number;
  feedRateMmMin: number;
  plungeRateMmMin: number;
  stepDownMm: number;
}

export const CAM_TOOL_LIBRARY: readonly CamToolPreset[] = [
  { id: 'em-3mm', toolNumber: 1, name: '3.0mm 2F Flat Endmill (Wood/Alu)', kind: 'endmill', diameterMm: 3.0, flutes: 2, spindleRpm: 16000, feedRateMmMin: 900, plungeRateMmMin: 300, stepDownMm: 1.5 },
  { id: 'em-6mm', toolNumber: 2, name: '6.0mm 2F Flat Endmill (Plywood/MDF)', kind: 'endmill', diameterMm: 6.0, flutes: 2, spindleRpm: 14000, feedRateMmMin: 1400, plungeRateMmMin: 400, stepDownMm: 3.0 },
  { id: 'em-1.5mm', toolNumber: 3, name: '1.5mm 2F Detail Endmill (PCB/Acrylic)', kind: 'endmill', diameterMm: 1.5, flutes: 2, spindleRpm: 20000, feedRateMmMin: 450, plungeRateMmMin: 150, stepDownMm: 0.6 },
  { id: 'dr-5mm', toolNumber: 4, name: '5.0mm Twist Drill (HSS)', kind: 'drill', diameterMm: 5.0, flutes: 2, spindleRpm: 3000, feedRateMmMin: 200, plungeRateMmMin: 180, stepDownMm: 2.0 },
  { id: 'vb-60', toolNumber: 5, name: '60° V-Bit Engraving Cutter', kind: 'vbit', diameterMm: 6.0, flutes: 2, spindleRpm: 18000, feedRateMmMin: 600, plungeRateMmMin: 200, stepDownMm: 1.0 },
  { id: 'laser-10w', toolNumber: 6, name: '10W Diode / CO2 Laser (0.2mm Kerf)', kind: 'laser', diameterMm: 0.2, flutes: 0, spindleRpm: 1000, feedRateMmMin: 1200, plungeRateMmMin: 1200, stepDownMm: 1.0 },
];

export interface GcodeExportOptions {
  cutDepth: number;
  stepDown?: number;
  safeZ?: number;
  feedRate?: number;
  plungeRate?: number;
  spindleRpm?: number;
  leadInLength?: number;
  holdingTabs?: number;
  tabWidth?: number;
  tabHeight?: number;
  units?: 'mm' | 'in';
  includeNonPrintableLayers?: boolean;
  /** Target CNC controller post-processor (default 'grbl') (GAP-13) */
  postProcessor?: CamPostProcessor;
  /** Tool number for T<n> M6 tool-change header (default 1) (GAP-13) */
  toolNumber?: number;
  /** Tool diameter in output units (used for drill recognition & header comment) (GAP-13) */
  toolDiameter?: number;
  /** Controller-side cutter radius compensation G41 (left) / G42 (right) with G40 cancel (GAP-13) */
  cutterComp?: CamCutterComp;
  /** Canned drilling cycle for POINT entities & small drill circles (G81 standard / G83 peck) (GAP-13) */
  drillCycle?: CamDrillCycle;
  /** Peck increment Q for G83 peck drilling (default = stepDown) (GAP-13) */
  peckDepth?: number;
  /** Retract plane R for G81/G83 canned cycles (default = safeZ * 0.5) (GAP-13) */
  retractZ?: number;
  /** Enable flood coolant M8 / M9 (default false) (GAP-13) */
  coolant?: boolean;
  /** Program number O<n> for Fanuc post-processor (default 1001) */
  programNumber?: number;
}

function subdivideLoopWithTabs(
  pts: readonly Point2D[],
  tabCount: number,
  tabWidth: number,
): Array<{ p: Point2D; isTab: boolean }> {
  const closedRing = [...pts, pts[0]];
  const nSegs = closedRing.length - 1;
  const cumLen = new Float64Array(nSegs + 1);
  cumLen[0] = 0;
  for (let i = 1; i <= nSegs; i++) {
    cumLen[i] = cumLen[i - 1] + dist(closedRing[i - 1], closedRing[i]);
  }
  const perim = cumLen[nSegs];
  if (tabCount <= 0 || perim < 1e-3) {
    return closedRing.slice(1).map((p) => ({ p, isTab: false }));
  }

  // Cap nominal tab span to <= 50% of perimeter; caller verifies exact emitted 0.001-rounded travel <= 50%!
  const maxSafeTabW = (perim / tabCount) * 0.5;
  const effTabWidth = Math.min(tabWidth, maxSafeTabW);
  if (effTabWidth < 1e-3) {
    return closedRing.slice(1).map((p) => ({ p, isTab: false }));
  }

  // Place tabs evenly along perimeter (strictly inside (0, perim) and strictly separated!)
  const tabRanges: Array<[number, number]> = [];
  const tabBreaks: number[] = [];
  for (let k = 0; k < tabCount; k++) {
    const c = ((k + 0.5) * perim) / tabCount;
    const s0 = Math.max(0, c - effTabWidth / 2);
    const s1 = Math.min(perim, c + effTabWidth / 2);
    tabRanges.push([s0, s1]);
    tabBreaks.push(s0, s1);
  }

  // O(N + T) two-pointer merge of already-sorted `cumLen` and `tabBreaks` (zero O(N^2) scans!)
  const sorted: number[] = [];
  let ci = 0;
  let ti = 0;
  const pushSorted = (v: number) => {
    if (sorted.length === 0 || v - sorted[sorted.length - 1] > 1e-9) {
      sorted.push(v);
    }
  };
  while (ci <= nSegs && ti < tabBreaks.length) {
    if (cumLen[ci] <= tabBreaks[ti]) pushSorted(cumLen[ci++]);
    else pushSorted(tabBreaks[ti++]);
  }
  while (ci <= nSegs) pushSorted(cumLen[ci++]);
  while (ti < tabBreaks.length) pushSorted(tabBreaks[ti++]);

  const moves: Array<{ p: Point2D; isTab: boolean }> = [];
  let segIdx = 0;
  let tabIdx = 0;
  for (let i = 1; i < sorted.length; i++) {
    const s0 = sorted[i - 1], s1 = sorted[i];
    if (s1 - s0 < 1e-6) continue;
    while (segIdx < nSegs - 1 && cumLen[segIdx + 1] < s1) segIdx++;
    const segLen = Math.max(1e-9, cumLen[segIdx + 1] - cumLen[segIdx]);
    const t = Math.max(0, Math.min(1, (s1 - cumLen[segIdx]) / segLen));
    const a = closedRing[segIdx], b = closedRing[segIdx + 1];
    const p = pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);

    const mid = (s0 + s1) * 0.5;
    while (tabIdx < tabRanges.length && tabRanges[tabIdx][1] < mid - 1e-6) tabIdx++;
    const isTab =
      tabIdx < tabRanges.length &&
      mid >= tabRanges[tabIdx][0] - 1e-6 &&
      mid <= tabRanges[tabIdx][1] + 1e-6;
    moves.push({ p, isTab });
  }
  return moves;
}

export function exportDocumentToGcode(
  doc: CadDocument,
  entityIds?: readonly string[],
  options: GcodeExportOptions = { cutDepth: 3 },
): { gcode: string; pathCount: number; passCount: number; skippedCount: number; error?: string } {
  const outUnits: 'mm' | 'in' = options.units ?? (doc.settings.units === 'in' ? 'in' : 'mm');
  // Physical coordinate conversion from document units -> output G-code units (G21 mm / G20 in)
  const docToOut = UNIT_TO_MM[doc.settings.units] / UNIT_TO_MM[outUnits];
  const scalePt = (p: Point2D): Point2D => pt(p.x * docToOut, p.y * docToOut);

  const minUnitClamp = outUnits === 'in' ? 0.05 : 0.5;
  if (!Number.isFinite(options.cutDepth) || options.cutDepth <= 0) {
    return { gcode: '', pathCount: 0, passCount: 0, skippedCount: 0, error: 'cutDepth must be a positive finite number.' };
  }
  const cutDepth = options.cutDepth;
  const rawStepDown = options.stepDown ?? cutDepth;
  if (!Number.isFinite(rawStepDown) || rawStepDown <= 0) {
    return { gcode: '', pathCount: 0, passCount: 0, skippedCount: 0, error: 'stepDown must be a positive finite number.' };
  }

  // Plan passes at exact 3-decimal output precision (integer thousandths) so NO emitted rounded Z delta EVER exceeds rawStepDown!
  const maxPasses = 200;
  const cutDepthMils = Math.round(cutDepth * 1000);
  let maxStepMils = Math.floor(rawStepDown * 1000);
  if ((maxStepMils + 1) / 1000 <= rawStepDown) maxStepMils++;
  if (cutDepthMils < 1 || maxStepMils < 1 || maxStepMils / 1000 > rawStepDown) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: 0,
      skippedCount: 0,
      error: `Requested stepDown (${rawStepDown}) or cutDepth (${cutDepth}) is finer than 0.001 ${outUnits} output precision.`,
    };
  }
  const requiredPasses = Math.max(1, Math.ceil(cutDepthMils / maxStepMils));
  if (requiredPasses > maxPasses) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: requiredPasses,
      skippedCount: 0,
      error: `Requested cutDepth (${cutDepth}) / stepDown (${rawStepDown}) requires ${requiredPasses} passes at 0.001 ${outUnits} precision, exceeding safe maximum of ${maxPasses}. Increase stepDown or reduce cutDepth.`,
    };
  }

  const safeZ = Math.max(minUnitClamp, options.safeZ ?? (outUnits === 'in' ? 0.25 : 5));
  const feed = Math.max(1, options.feedRate ?? (outUnits === 'in' ? 30 : 800));
  const plunge = Math.max(1, options.plungeRate ?? (outUnits === 'in' ? 10 : 250));
  const rpm = Math.max(0, options.spindleRpm ?? 12000);
  const leadIn = Math.max(0, options.leadInLength ?? 0);
  const tabCount = Math.max(0, Math.floor(options.holdingTabs ?? 0));
  const tabWidth = Math.max(minUnitClamp, options.tabWidth ?? (outUnits === 'in' ? 0.16 : 4));
  const tabHeight = Math.min(cutDepth * 0.9, Math.max(0, options.tabHeight ?? (outUnits === 'in' ? 0.06 : 1.5)));

  const idSet = entityIds ? new Set(entityIds) : null;
  const noPrintLayers = new Set(doc.layers.filter((l) => !l.printable).map((l) => l.name.toUpperCase()));
  noPrintLayers.add('DEFPOINTS');

  const paths: Array<{ pts: Point2D[]; closed: boolean; area: number; isOuter: boolean }> = [];
  const drillHoles: Point2D[] = [];
  let skippedCount = 0;

  const postProcessor: CamPostProcessor = options.postProcessor ?? 'grbl';
  const postCaps: Record<
    CamPostProcessor,
    { supportsCutterComp: boolean; supportsCannedDrill: boolean; requireDecimal: boolean; parenComments: boolean }
  > = {
    grbl: { supportsCutterComp: false, supportsCannedDrill: false, requireDecimal: false, parenComments: false },
    marlin: { supportsCutterComp: false, supportsCannedDrill: false, requireDecimal: false, parenComments: false },
    linuxcnc: { supportsCutterComp: true, supportsCannedDrill: true, requireDecimal: false, parenComments: true },
    mach3: { supportsCutterComp: true, supportsCannedDrill: true, requireDecimal: true, parenComments: true },
    fanuc: { supportsCutterComp: true, supportsCannedDrill: true, requireDecimal: true, parenComments: true },
  };
  const caps = postCaps[postProcessor];
  const toolNumber = Math.max(1, Math.floor(options.toolNumber ?? 1));
  const requestedCutterComp: CamCutterComp = options.cutterComp ?? 'none';
  const effectiveCutterComp: CamCutterComp = caps.supportsCutterComp ? requestedCutterComp : 'none';
  const drillCycle: CamDrillCycle = options.drillCycle ?? 'none';
  const toolDia = options.toolDiameter && options.toolDiameter > 0 ? options.toolDiameter : undefined;
  const compMargin = outUnits === 'in' ? 0.01 : 0.25;
  const minCompLead =
    effectiveCutterComp !== 'none' && toolDia
      ? Math.max(minUnitClamp, toolDia * 0.5 + compMargin)
      : 0;
  const effectiveLeadIn =
    effectiveCutterComp !== 'none'
      ? Math.max(leadIn, minCompLead)
      : leadIn;

  for (const e of doc.entities) {
    if (idSet && !idSet.has(e.id)) continue;
    if (!isEntityVisible(e, doc)) continue;
    if (!options.includeNonPrintableLayers && noPrintLayers.has(e.layer.toUpperCase())) continue;

    if (drillCycle !== 'none' && e.type === 'point') {
      drillHoles.push(scalePt(e.position));
      continue;
    }
    if (
      drillCycle !== 'none' &&
      e.type === 'circle' &&
      toolDia !== undefined &&
      e.radius * 2 * docToOut <= toolDia * 1.15
    ) {
      drillHoles.push(scalePt(e.center));
      continue;
    }

    const closedPts = entityToClosedPoints(e);
    if (closedPts) {
      const sp = closedPts.map(scalePt);
      paths.push({ pts: sp, closed: true, area: Math.abs(polygonArea(sp)), isOuter: true });
    } else if (e.type === 'line') {
      paths.push({ pts: [scalePt(e.p1), scalePt(e.p2)], closed: false, area: 0, isOuter: false });
    } else if (e.type === 'arc') {
      const sp = sampleArc(e, 32).map(scalePt);
      paths.push({ pts: sp, closed: false, area: 0, isOuter: false });
    } else if (e.type === 'ellipse') {
      const sp = sampleEllipticalArc(e, 32).map(scalePt);
      paths.push({ pts: sp, closed: false, area: 0, isOuter: false });
    } else if (e.type === 'spline' && e.points.length >= 2) {
      const sp = sampleSplineEntity(e, 32).map(scalePt);
      paths.push({ pts: sp, closed: false, area: 0, isOuter: false });
    } else if (e.type === 'polyline' && e.vertices.length >= 2) {
      const sp = samplePolyline(e.vertices, false).map(scalePt);
      paths.push({ pts: sp, closed: false, area: 0, isOuter: false });
    } else {
      skippedCount++;
    }
  }

  if (paths.length === 0 && drillHoles.length === 0) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: 0,
      skippedCount,
      error: 'No cuttable paths found in selection/drawing.',
    };
  }

  // Classify closed contours into outer vs inner cutouts so lead-ins stay on the waste side and tabs only go on outer profiles
  const closedPaths = paths.filter((p) => p.closed);
  for (let i = 0; i < closedPaths.length; i++) {
    let depth = 0;
    for (let j = 0; j < closedPaths.length; j++) {
      if (i === j || closedPaths[j].area <= closedPaths[i].area + 1e-6) continue;
      if (ringStrictlyInside(closedPaths[i].pts, closedPaths[j].pts)) depth++;
    }
    closedPaths[i].isOuter = depth % 2 === 0;
  }

  // Cut inner cutouts BEFORE outer profiles
  paths.sort((a, b) => Number(a.isOuter) - Number(b.isOuter) || a.area - b.area);

  // Normalize closed loop winding when cutter radius compensation (G41/G42) is active so the
  // compensated tool center ALWAYS offsets onto the waste side (never gouging the part!):
  // - G41 (tool LEFT of motion): Outer profile -> CW (waste on left/outside), Inner cutout -> CCW (waste on left/inside)
  // - G42 (tool RIGHT of motion): Outer profile -> CCW (waste on right/outside), Inner cutout -> CW (waste on right/inside)
  if (effectiveCutterComp !== 'none') {
    for (const p of paths) {
      if (!p.closed || p.pts.length < 3) continue;
      const isCCW = signedPolygonArea(p.pts) >= 0;
      const wantCCW = effectiveCutterComp === 'G41' ? !p.isOuter : p.isOuter;
      if (isCCW !== wantCCW) {
        p.pts = [p.pts[0], ...p.pts.slice(1).reverse()];
      }
    }
  }

  // Nearest-neighbor sort on drill holes to minimize rapid travel
  if (drillHoles.length > 2) {
    const remaining = drillHoles.slice();
    const sorted: Point2D[] = [];
    let cur = pt(0, 0);
    while (remaining.length > 0) {
      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d = dist(cur, remaining[i]);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      const next = remaining.splice(bestIdx, 1)[0];
      sorted.push(next);
      cur = next;
    }
    drillHoles.splice(0, drillHoles.length, ...sorted);
  }

  // Euclidean integer-thousandths distribution: EVERY emitted Z increment <= maxStepMils / 1000 <= rawStepDown!
  const passes: number[] = [];
  const baseStepMils = Math.floor(cutDepthMils / requiredPasses);
  const remMils = cutDepthMils % requiredPasses;
  let accumMils = 0;
  for (let p = 0; p < requiredPasses; p++) {
    const incMils = baseStepMils + (p < remMils ? 1 : 0);
    if (incMils > maxStepMils) {
      return {
        gcode: '',
        pathCount: 0,
        passCount: requiredPasses,
        skippedCount,
        error: `Cannot satisfy stepDown (${rawStepDown}) at 0.001 ${outUnits} precision.`,
      };
    }
    accumMils += incMils;
    passes.push(accumMils / 1000);
  }
  const finalPassZMils = -Math.round(passes[passes.length - 1] * 1000);
  const tabZMils = -Math.max(0, Math.round((cutDepthMils / 1000 - tabHeight) * 1000));
  const hasOuterClosed = paths.some((p) => p.closed && p.isOuter);
  if (
    tabCount > 0 &&
    hasOuterClosed &&
    (!Number.isFinite(tabHeight) || !(tabHeight > 0) || !Number.isFinite(tabZMils) || tabZMils <= finalPassZMils)
  ) {
    return {
      gcode: '',
      pathCount: 0,
      passCount: 0,
      skippedCount,
      error: `Requested holding tabs produce zero emitted Z lift at 0.001 ${outUnits} precision (final Z=${(finalPassZMils / 1000).toFixed(3)}, tab Z=${Number.isFinite(tabZMils) ? (tabZMils / 1000).toFixed(3) : 'NaN'}). Increase cutDepth/tabHeight or set Holding Tabs to 0.`,
    };
  }

  const fmt = (n: number) => {
    const s = Number(n.toFixed(3)).toString();
    if (caps.requireDecimal && !s.includes('.')) return `${s}.`;
    return s;
  };
  const qPt = (p: Point2D): Point2D => pt(Number(p.x.toFixed(3)), Number(p.y.toFixed(3)));
  const qAllPaths = paths.map((p) => ({ ref: p, pts: p.pts.map(qPt) }));
  const comment = (txt: string) => (caps.parenComments ? `(${txt.replace(/[()]/g, '')})` : `; ${txt}`);
  const withComment = (code: string, txt: string) =>
    caps.parenComments ? `${code} (${txt.replace(/[()]/g, '')})` : `${code} ; ${txt}`;
  const lines: string[] = [];
  if (postProcessor === 'fanuc') {
    lines.push('%');
    lines.push(`O${String(Math.max(1, Math.min(9999, Math.floor(options.programNumber ?? 1001)))).padStart(4, '0')}`);
  } else if (postProcessor === 'linuxcnc') {
    lines.push('%');
  }
  lines.push(
    comment(
      `Desk2D 2D CAM G-Code [${postProcessor.toUpperCase()}] (${paths.length} paths, ${drillHoles.length} drill(s), ${passes.length} pass(es), skipped=${skippedCount})`,
    ),
  );
  if (requestedCutterComp !== 'none' && !caps.supportsCutterComp) {
    lines.push(
      comment(`WARNING: ${postProcessor.toUpperCase()} does not support ${requestedCutterComp} cutter compensation; omitted for controller safety`),
    );
  }
  if (drillCycle !== 'none' && drillHoles.length > 0 && !caps.supportsCannedDrill) {
    lines.push(
      comment(`NOTE: ${postProcessor.toUpperCase()} does not support canned ${drillCycle}; expanded to portable G0/G1 moves`),
    );
  }
  if (postProcessor === 'fanuc' || postProcessor === 'linuxcnc' || postProcessor === 'mach3') {
    lines.push('G17 G40 G80 G94');
  } else if (postProcessor === 'marlin') {
    lines.push(withComment('G17', 'XY plane'));
  } else {
    lines.push(withComment('G17 G94', 'XY plane, units/min feed'));
  }
  lines.push(outUnits === 'in' ? withComment('G20', 'Inches') : withComment('G21', 'Millimeters'));
  lines.push(withComment('G90', 'Absolute positioning'));
  if (postProcessor === 'fanuc' || postProcessor === 'linuxcnc' || postProcessor === 'mach3') {
    lines.push(`T${toolNumber} M6`);
    lines.push(`G43 H${toolNumber}`);
  }
  lines.push(`G0 Z${fmt(safeZ)}`);
  lines.push(`M3 S${Math.round(rpm)}`);
  if (options.coolant) lines.push('M8');

  const planned: Array<{
    pIdx: number;
    path: (typeof paths)[number];
    startPt: Point2D;
    leadPt: Point2D;
    hasLeadMove: boolean;
    moves: Array<{ p: Point2D; isTab: boolean }>;
  }> = [];

  for (let pIdx = 0; pIdx < paths.length; pIdx++) {
    const path = paths[pIdx];
    const startPt = path.pts[0];
    const qStart = qPt(startPt);
    const qSelf = qAllPaths.find((q) => q.ref === path)?.pts ?? path.pts.map(qPt);
    // Waste-side perpendicular lead-in verified at BOTH exact and 3-decimal output precision against ALL contours in the job!
    let leadPt = startPt;
    let hasLeadMove = false;
    const pathLeadIn = path.closed ? effectiveLeadIn : leadIn;
    if (pathLeadIn > 0 && path.pts.length >= 2) {
      const segDir = sub(path.pts[1], startPt);
      const sl = len(segDir);
      if (sl > 1e-6) {
        const leftN = scale(perp(segDir), 1 / sl);
        const isCCW = path.closed ? signedPolygonArea(path.pts) >= 0 : true;
        const outwardN = isCCW ? scale(leftN, -1) : leftN;
        const wasteN = path.isOuter ? outwardN : scale(outwardN, -1);
        let effLead = pathLeadIn;
        const pathMinCompLead = path.closed ? minCompLead : 0;
        for (let attempt = 0; attempt < 8; attempt++) {
          if (pathMinCompLead > 0 && effLead < pathMinCompLead) break;
          const cand = add(startPt, scale(wasteN, effLead));
          const midPt = pt((cand.x + startPt.x) * 0.5, (cand.y + startPt.y) * 0.5);
          const qCand = qPt(cand);
          const qMid = pt((qCand.x + qStart.x) * 0.5, (qCand.y + qStart.y) * 0.5);
          let safe = dist(qCand, qStart) > 1e-6;
          // 1. Check own contour waste-side & non-crossing across ALL edges (including edges incident to startPt!)
          if (safe) {
            const checkSelfEdges = (c: Point2D, s: Point2D, m: Point2D, ring: readonly Point2D[], isClosed: boolean) => {
              if (isClosed) {
                const candInWaste = path.isOuter
                  ? !pointInPolygon(c, ring) && !pointInPolygon(m, ring)
                  : pointInPolygon(c, ring) && pointInPolygon(m, ring);
                if (!candInWaste) return false;
              }
              const pn = ring.length;
              const edgeCount = isClosed ? pn : pn - 1;
              for (let ei = 0; ei < edgeCount; ei++) {
                const a = ring[ei];
                const b = ring[(ei + 1) % pn];
                const aAtStart = dist(a, s) <= 1e-6;
                const bAtStart = dist(b, s) <= 1e-6;
                if (!aAtStart && !bAtStart) {
                  if (segmentsIntersectInclusive(c, s, a, b)) return false;
                } else {
                  // Incident edge touching `s`: allow contact ONLY at `s`; reject any overlap along the edge!
                  const otherEnd = aAtStart ? b : a;
                  if (dist(otherEnd, s) > 1e-6) {
                    if (
                      distPointToSegment(c, s, otherEnd) <= 1e-6 ||
                      distPointToSegment(m, s, otherEnd) <= 1e-6 ||
                      distPointToSegment(otherEnd, c, s) <= 1e-6
                    ) {
                      return false;
                    }
                  }
                }
              }
              return true;
            };
            const qPathPts = qSelf ?? path.pts.map(qPt);
            if (!checkSelfEdges(cand, startPt, midPt, path.pts, path.closed) || !checkSelfEdges(qCand, qStart, qMid, qPathPts, path.closed)) {
              safe = false;
            }
          }
          // 2. Verify lead-in does NOT cross, touch, or enter ANY OTHER toolpath (closed OR open, exact + quantized)!
          if (safe) {
            for (const qOther of qAllPaths) {
              const other = qOther.ref;
              if (other === path) continue;
              const checkOther = (c: Point2D, s: Point2D, m: Point2D, ring: readonly Point2D[]) => {
                const on = ring.length;
                const edgeCount = other.closed ? on : on - 1;
                for (let ei = 0; ei < edgeCount; ei++) {
                  if (segmentsIntersectInclusive(c, s, ring[ei], ring[(ei + 1) % on])) {
                    return false;
                  }
                }
                if (other.closed && path.isOuter && other.isOuter && (pointInPolygon(c, ring) || pointInPolygon(m, ring))) {
                  return false;
                }
                return true;
              };
              if (!checkOther(cand, startPt, midPt, other.pts) || !checkOther(qCand, qStart, qMid, qOther.pts)) {
                safe = false;
                break;
              }
            }
          }
          if (safe) {
            leadPt = cand;
            hasLeadMove = true;
            break;
          }
          effLead *= 0.5;
        }
      }
    }

    const buildRoundedSafeTabMoves = (): { moves: Array<{ p: Point2D; isTab: boolean }>; ok: boolean; error?: string } => {
      let perim = 0;
      for (let i = 0; i < path.pts.length; i++) {
        perim += dist(path.pts[i], path.pts[(i + 1) % path.pts.length]);
      }
      if (perim < 1e-3) {
        return {
          moves: [],
          ok: false,
          error: `Cannot place ${tabCount} holding tab(s) on outer profile #${pIdx + 1}: perimeter (${fmt(perim)} ${outUnits}) is too small at 0.001 ${outUnits} precision. Set Holding Tabs to 0 or enlarge geometry.`,
        };
      }
      let effW = Math.min(tabWidth, (perim / tabCount) * 0.5);
      for (let attempt = 0; attempt < 8; attempt++) {
        if (effW < 1e-3) break;
        const candMoves = subdivideLoopWithTabs(path.pts, tabCount, effW);
        // Verify ACTUAL emitted 3-decimal quantized XY travel AND count distinct raised tab spans
        // separated by cumulative non-zero full-depth XY runs (allows sub-0.0005 vertex stubs right after a tab end!).
        let prevQ = qPt(path.pts[0]);
        let qTab = 0;
        let qFull = 0;
        let distinctNonZeroTabs = 0;
        let inTab = false;
        let curTabSpanLen = 0;
        let inFullAfterTab = false;
        let curFullGapLen = 0;
        let sawFullBeforeFirstTab = false;
        let firstTabStartsAtZero = false;
        let hasZeroLengthFullBetweenTabs = false;
        for (const mv of candMoves) {
          const nextQ = qPt(mv.p);
          const segD = dist(prevQ, nextQ);
          if (mv.isTab) {
            qTab += segD;
            if (inFullAfterTab) {
              if (curFullGapLen <= 1e-6) hasZeroLengthFullBetweenTabs = true;
              inFullAfterTab = false;
            }
            if (!inTab) {
              inTab = true;
              curTabSpanLen = segD;
              if (distinctNonZeroTabs === 0 && !sawFullBeforeFirstTab) {
                firstTabStartsAtZero = true;
              }
            } else {
              curTabSpanLen += segD;
            }
          } else {
            qFull += segD;
            if (inTab) {
              if (curTabSpanLen > 1e-6) distinctNonZeroTabs++;
              inTab = false;
              curTabSpanLen = 0;
              inFullAfterTab = true;
              curFullGapLen = segD;
            } else if (inFullAfterTab) {
              curFullGapLen += segD;
            } else if (segD > 1e-6 && distinctNonZeroTabs === 0) {
              sawFullBeforeFirstTab = true;
            }
          }
          prevQ = nextQ;
        }
        if (inTab && curTabSpanLen > 1e-6 && !firstTabStartsAtZero) {
          distinctNonZeroTabs++;
        }
        if (inFullAfterTab && curFullGapLen <= 1e-6 && firstTabStartsAtZero) {
          hasZeroLengthFullBetweenTabs = true;
        }

        if (
          !hasZeroLengthFullBetweenTabs &&
          qTab > 1e-6 &&
          distinctNonZeroTabs >= tabCount &&
          qTab <= qFull + 1e-9
        ) {
          return { moves: candMoves, ok: true };
        }
        if (qTab > qFull + 1e-9) {
          const excess = qTab - qFull;
          effW = Math.min(effW * 0.85, effW - excess / Math.max(1, tabCount) - 0.002);
        } else {
          break;
        }
      }
      return {
        moves: [],
        ok: false,
        error: `Cannot place ${tabCount} holding tab(s) on outer profile #${pIdx + 1} (perimeter ${fmt(perim)} ${outUnits} cannot hold ${tabCount} distinct tabs separated by full-depth cuts at 0.001 ${outUnits} precision without exceeding 50% tab coverage). Reduce Holding Tabs or set Holding Tabs to 0.`,
      };
    };

    let moves: Array<{ p: Point2D; isTab: boolean }>;
    if (path.closed && path.isOuter && tabCount > 0) {
      const tabRes = buildRoundedSafeTabMoves();
      if (!tabRes.ok) {
        return {
          gcode: '',
          pathCount: 0,
          passCount: 0,
          skippedCount,
          error: tabRes.error,
        };
      }
      moves = tabRes.moves;
    } else {
      moves = (path.closed ? [...path.pts.slice(1), path.pts[0]] : path.pts.slice(1)).map((p) => ({ p, isTab: false }));
    }

    planned.push({ pIdx, path, startPt, leadPt, hasLeadMove, moves });
  }

  // Cross-path holding-tab integrity check: refuse export if another toolpath's full-depth cut
  // passes directly over a raised holding tab span (e.g. coincident/duplicate contours cutting away each other's tabs!)
  if (tabCount > 0 && planned.length > 1) {
    const pathBoxes = planned.map((pl) => bboxFromPoints(pl.path.pts));
    const pathSegs = planned.map((pl) => {
      const tabSegs: Array<[Point2D, Point2D]> = [];
      const fullSegs: Array<[Point2D, Point2D]> = [];
      let prev = qPt(pl.startPt);
      for (const mv of pl.moves) {
        const next = qPt(mv.p);
        if (dist(prev, next) > 1e-6) {
          if (mv.isTab) tabSegs.push([prev, next]);
          else fullSegs.push([prev, next]);
        }
        prev = next;
      }
      return { tabSegs, fullSegs };
    });
    for (let i = 0; i < planned.length; i++) {
      const tabsI = pathSegs[i].tabSegs;
      if (tabsI.length === 0) continue;
      const bi = pathBoxes[i];
      for (let j = 0; j < planned.length; j++) {
        if (i === j) continue;
        const bj = pathBoxes[j];
        if (bi.maxX + 1e-3 < bj.minX || bj.maxX + 1e-3 < bi.minX || bi.maxY + 1e-3 < bj.minY || bj.maxY + 1e-3 < bi.minY) {
          continue;
        }
        const fullJ = pathSegs[j].fullSegs;
        for (const [ta, tb] of tabsI) {
          const tMid = pt((ta.x + tb.x) * 0.5, (ta.y + tb.y) * 0.5);
          for (const [fa, fb] of fullJ) {
            if (distPointToSegment(tMid, fa, fb) <= 1e-4 && (distPointToSegment(ta, fa, fb) <= 1e-4 || distPointToSegment(tb, fa, fb) <= 1e-4)) {
              return {
                gcode: '',
                pathCount: 0,
                passCount: 0,
                skippedCount,
                error: `Holding tabs on outer profile #${i + 1} would be cut away at full depth by overlapping toolpath #${j + 1}. Remove duplicate/coincident contours (OVERKILL / GEOMDOCTOR) or set Holding Tabs to 0.`,
              };
            }
          }
        }
      }
    }
  }

  // Optional drilling cycle (native G81/G83 on Fanuc/LinuxCNC/Mach3; expanded portable G0/G1 on Grbl/Marlin)
  if (drillHoles.length > 0 && drillCycle !== 'none') {
    const retractZ = Math.max(0.5, Math.min(safeZ, options.retractZ ?? safeZ * 0.5));
    const peckQ = Math.max(0.1, options.peckDepth ?? rawStepDown);
    const drillZ = -cutDepth;
    lines.push(comment(`Drilling Cycle ${drillCycle} (${drillHoles.length} hole(s))`));
    lines.push(`G0 Z${fmt(safeZ)}`);
    if (caps.supportsCannedDrill) {
      const first = drillHoles[0];
      if (drillCycle === 'G83') {
        lines.push(`G98 G83 X${fmt(first.x)} Y${fmt(first.y)} Z${fmt(drillZ)} R${fmt(retractZ)} Q${fmt(peckQ)} F${fmt(plunge)}`);
      } else {
        lines.push(`G98 G81 X${fmt(first.x)} Y${fmt(first.y)} Z${fmt(drillZ)} R${fmt(retractZ)} F${fmt(plunge)}`);
      }
      for (let hi = 1; hi < drillHoles.length; hi++) {
        lines.push(`X${fmt(drillHoles[hi].x)} Y${fmt(drillHoles[hi].y)}`);
      }
      lines.push('G80');
      lines.push(`G0 Z${fmt(safeZ)}`);
    } else {
      // Expand G81/G83 into portable G0/G1 moves for controllers without canned cycles (Grbl/Marlin)
      for (const hole of drillHoles) {
        lines.push(`G0 X${fmt(hole.x)} Y${fmt(hole.y)}`);
        lines.push(`G0 Z${fmt(retractZ)}`);
        if (drillCycle === 'G83') {
          let curDepth = 0;
          while (curDepth < cutDepth - 1e-6) {
            curDepth = Math.min(cutDepth, curDepth + peckQ);
            lines.push(`G1 Z${fmt(-curDepth)} F${fmt(plunge)}`);
            lines.push(`G0 Z${fmt(retractZ)}`);
          }
        } else {
          lines.push(`G1 Z${fmt(drillZ)} F${fmt(plunge)}`);
          lines.push(`G0 Z${fmt(retractZ)}`);
        }
        lines.push(`G0 Z${fmt(safeZ)}`);
      }
    }
  }

  for (const { pIdx, path, startPt, leadPt, hasLeadMove, moves } of planned) {
    lines.push(comment(`Path ${pIdx + 1} (${path.closed ? (path.isOuter ? 'Outer Profile' : 'Inner Cutout') : 'Open'})`));
    const canApplyComp = effectiveCutterComp !== 'none' && path.closed && hasLeadMove && Boolean(toolDia && toolDia > 0);
    if (effectiveCutterComp !== 'none' && !canApplyComp) {
      const reason = !path.closed
        ? 'open path has no closed side orientation'
        : !(toolDia && toolDia > 0)
          ? 'tool diameter is unknown'
          : 'could not place safe lead-in >= tool radius';
      lines.push(comment(`WARNING: ${effectiveCutterComp} skipped for Path ${pIdx + 1} (${reason}) to prevent controller alarm`));
    }
    for (let passIdx = 0; passIdx < passes.length; passIdx++) {
      const zMils = -Math.round(passes[passIdx] * 1000);
      const z = zMils / 1000;
      lines.push(`G0 Z${fmt(safeZ)}`);
      lines.push(`G0 X${fmt(leadPt.x)} Y${fmt(leadPt.y)}`);
      lines.push(`G1 Z${fmt(z)} F${fmt(plunge)}`);
      if (canApplyComp) {
        lines.push(`${effectiveCutterComp} D${toolNumber} G1 X${fmt(startPt.x)} Y${fmt(startPt.y)} F${fmt(feed)}`);
      } else if (hasLeadMove) {
        lines.push(`G1 X${fmt(startPt.x)} Y${fmt(startPt.y)} F${fmt(feed)}`);
      }

      let curMils = zMils;
      for (const mv of moves) {
        // Lift to tabZ on EVERY pass that cuts deeper than the tab top, and step down in <= maxStepMils increments when exiting tabs!
        const targetMils = mv.isTab && zMils < tabZMils ? tabZMils : zMils;
        if (targetMils !== curMils) {
          if (targetMils < curMils && curMils - targetMils > maxStepMils) {
            let stepMils = curMils;
            while (stepMils - targetMils > maxStepMils) {
              stepMils -= maxStepMils;
              lines.push(`G1 Z${fmt(stepMils / 1000)} F${fmt(plunge)}`);
            }
          }
          const zMove = `G1 Z${fmt(targetMils / 1000)} F${fmt(plunge)}`;
          lines.push(mv.isTab ? withComment(zMove, 'Holding tab') : zMove);
          curMils = targetMils;
        }
        lines.push(`G1 X${fmt(mv.p.x)} Y${fmt(mv.p.y)} F${fmt(feed)}`);
      }
      if (canApplyComp) {
        lines.push(`G40 G1 X${fmt(leadPt.x)} Y${fmt(leadPt.y)} F${fmt(feed)}`);
      }
    }
    lines.push(`G0 Z${fmt(safeZ)}`);
  }

  if (options.coolant) lines.push('M9');
  lines.push(withComment('M5', 'Spindle stop'), `G0 X${fmt(0)} Y${fmt(0)}`);
  if (postProcessor === 'fanuc' || postProcessor === 'mach3') {
    lines.push('M30');
    if (postProcessor === 'fanuc') lines.push('%');
  } else if (postProcessor === 'linuxcnc') {
    lines.push('M2');
    lines.push('%');
  } else {
    lines.push(withComment('M2', 'End program'));
  }
  return {
    gcode: lines.join('\n') + '\n',
    pathCount: paths.length + drillHoles.length,
    passCount: passes.length,
    skippedCount,
  };
}

// ============================================================================
// GAP-13: 2D G-Code Toolpath Simulator
// ============================================================================

export interface GcodeSimSegment {
  kind: 'rapid' | 'cut' | 'plunge' | 'drill';
  from: Point2D;
  to: Point2D;
  zFrom: number;
  zTo: number;
  feedRate: number;
  lineIndex: number;
}

export interface GcodeSimulationResult {
  segments: GcodeSimSegment[];
  units: 'mm' | 'in';
  totalCutDistance: number;
  totalRapidDistance: number;
  drillCount: number;
  estimatedTimeSec: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

/**
 * GAP-13: Parse standard 2D CNC G-Code (`G0`, `G1`, `G81`, `G83`, `G80`, `G20`/`G21`, `G90`/`G91`, `F`)
 * into ordered 2D simulation segments with accurate travel metrics & cycle-time estimate.
 */
export function simulateGcodeToolpath(gcode: string, rapidRate?: number): GcodeSimulationResult {
  const segments: GcodeSimSegment[] = [];
  let units: 'mm' | 'in' = 'mm';
  let absolute = true;
  let modalMotion: 'G0' | 'G1' | 'G2' | 'G3' | 'G81' | 'G83' = 'G0';
  let retractMode: 'G98' | 'G99' = 'G98';
  let x = 0;
  let y = 0;
  let z = 0;
  let initialZ = 0;
  let feed = 800;
  let drillZ = -3;
  let drillR = 2;
  let drillQ = 1;
  let totalCutDistance = 0;
  let totalRapidDistance = 0;
  let drillCount = 0;
  let estimatedTimeSec = 0;

  const effRapidRate = () => {
    if (rapidRate !== undefined && rapidRate > 0) return rapidRate;
    return units === 'in' ? 120 : 3000;
  };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (px: number, py: number) => {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  };

  const rawLines = gcode.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const stripped = rawLines[lineIndex]
      .replace(/;.*$/, '')
      .replace(/\([^)]*\)/g, '')
      .trim()
      .toUpperCase();
    if (!stripped || stripped === '%') continue;

    const tokens = stripped.match(/[A-Z][+-]?(?:\d+\.?\d*|\.\d+)/g);
    if (!tokens) continue;

    let nextX: number | null = null;
    let nextY: number | null = null;
    let nextZ: number | null = null;
    let arcI: number | null = null;
    let arcJ: number | null = null;
    let wordR: number | null = null;
    let wordQ: number | null = null;
    let enteredCannedCycle = false;

    for (const tok of tokens) {
      const code = tok[0];
      const val = parseFloat(tok.slice(1));
      if (!Number.isFinite(val)) continue;
      if (code === 'G') {
        const g = Math.round(val);
        if (g === 0) modalMotion = 'G0';
        else if (g === 1) modalMotion = 'G1';
        else if (g === 2) modalMotion = 'G2';
        else if (g === 3) modalMotion = 'G3';
        else if (g === 20) units = 'in';
        else if (g === 21) units = 'mm';
        else if (g === 90) absolute = true;
        else if (g === 91) absolute = false;
        else if (g === 98) retractMode = 'G98';
        else if (g === 99) retractMode = 'G99';
        else if (g === 81) {
          modalMotion = 'G81';
          enteredCannedCycle = true;
        } else if (g === 83) {
          modalMotion = 'G83';
          enteredCannedCycle = true;
        } else if (g === 80) modalMotion = 'G0';
      } else if (code === 'X') nextX = absolute ? val : x + val;
      else if (code === 'Y') nextY = absolute ? val : y + val;
      else if (code === 'Z') nextZ = absolute ? val : z + val;
      else if (code === 'I') arcI = val;
      else if (code === 'J') arcJ = val;
      else if (code === 'R') wordR = val;
      else if (code === 'Q' && val > 0) wordQ = val;
      else if (code === 'F' && val > 0) feed = val;
    }

    const rRate = effRapidRate();

    if (modalMotion === 'G81' || modalMotion === 'G83') {
      if (enteredCannedCycle) initialZ = z;
      if (wordR !== null) drillR = wordR;
      if (wordQ !== null) drillQ = wordQ;
      if (nextZ !== null) drillZ = nextZ;
      if (nextX !== null || nextY !== null) {
        const tx = nextX ?? x;
        const ty = nextY ?? y;
        const rapidD = Math.hypot(tx - x, ty - y);
        if (rapidD > 1e-6) {
          segments.push({ kind: 'rapid', from: pt(x, y), to: pt(tx, ty), zFrom: z, zTo: z, feedRate: rRate, lineIndex });
          totalRapidDistance += rapidD;
          estimatedTimeSec += (rapidD / Math.max(1, rRate)) * 60;
        }
        const holeDepth = Math.max(0, drillR - drillZ);
        let cutTravel = holeDepth;
        let rapidVertical = Math.abs(z - drillR) + holeDepth;
        if (modalMotion === 'G83' && drillQ > 1e-6 && holeDepth > drillQ) {
          const pecks = Math.ceil(holeDepth / drillQ);
          // Each peck plunges to new depth and retracts to R-plane
          cutTravel = 0;
          rapidVertical = Math.abs(z - drillR);
          for (let pk = 1; pk <= pecks; pk++) {
            const dPk = Math.min(holeDepth, pk * drillQ);
            cutTravel += pk === 1 ? dPk : drillQ + Math.min(0.5, drillQ * 0.25);
            rapidVertical += dPk * 2;
          }
        }
        const finalZ = retractMode === 'G98' ? Math.max(initialZ, drillR) : drillR;
        rapidVertical += Math.abs(finalZ - drillR);
        segments.push({ kind: 'drill', from: pt(tx, ty), to: pt(tx, ty), zFrom: drillR, zTo: drillZ, feedRate: feed, lineIndex });
        drillCount++;
        totalCutDistance += cutTravel;
        totalRapidDistance += rapidVertical;
        estimatedTimeSec += (cutTravel / Math.max(1, feed)) * 60 + (rapidVertical / Math.max(1, rRate)) * 60;
        expand(x, y);
        expand(tx, ty);
        x = tx;
        y = ty;
        z = finalZ;
      }
      continue;
    }

    if ((modalMotion === 'G2' || modalMotion === 'G3') && (nextX !== null || nextY !== null || arcI !== null || arcJ !== null)) {
      const tx = nextX ?? x;
      const ty = nextY ?? y;
      const tz = nextZ ?? z;
      const cw = modalMotion === 'G2';
      let cx = x;
      let cy = y;
      let radius = 0;
      let validArc = false;

      if (arcI !== null || arcJ !== null) {
        cx = x + (arcI ?? 0);
        cy = y + (arcJ ?? 0);
        radius = Math.hypot(x - cx, y - cy);
        validArc = radius > 1e-6;
      } else if (wordR !== null && Math.abs(wordR) > 1e-6) {
        const dx = tx - x;
        const dy = ty - y;
        const chord = Math.hypot(dx, dy);
        const absR = Math.abs(wordR);
        if (chord > 1e-6 && absR >= chord * 0.5 - 1e-6) {
          const h = Math.sqrt(Math.max(0, absR * absR - (chord * 0.5) * (chord * 0.5)));
          const mx = (x + tx) * 0.5;
          const my = (y + ty) * 0.5;
          const nx = -dy / chord;
          const ny = dx / chord;
          // Choose center side matching CW/CCW and sign of R (R > 0 => minor arc <= 180°, R < 0 => major arc > 180°)
          const leftSide = (cw ? -1 : 1) * (wordR > 0 ? 1 : -1);
          cx = mx + nx * h * leftSide;
          cy = my + ny * h * leftSide;
          radius = absR;
          validArc = true;
        }
      }

      if (validArc) {
        const startAng = Math.atan2(y - cy, x - cx);
        const endAng = Math.atan2(ty - cy, tx - cx);
        const isFullCircle = Math.hypot(tx - x, ty - y) < 1e-5;
        let sweep: number;
        if (isFullCircle) {
          sweep = cw ? -Math.PI * 2 : Math.PI * 2;
        } else if (cw) {
          sweep = endAng - startAng;
          if (sweep >= 0) sweep -= Math.PI * 2;
        } else {
          sweep = endAng - startAng;
          if (sweep <= 0) sweep += Math.PI * 2;
        }
        const steps = Math.max(4, Math.min(72, Math.ceil(Math.abs(sweep) / (Math.PI / 18))));
        let px = x;
        let py = y;
        let pz = z;
        for (let s = 1; s <= steps; s++) {
          const frac = s / steps;
          const ang = startAng + sweep * frac;
          const nx = s === steps ? tx : cx + radius * Math.cos(ang);
          const ny = s === steps ? ty : cy + radius * Math.sin(ang);
          const nz = z + (tz - z) * frac;
          segments.push({ kind: 'cut', from: pt(px, py), to: pt(nx, ny), zFrom: pz, zTo: nz, feedRate: feed, lineIndex });
          expand(px, py);
          expand(nx, ny);
          px = nx;
          py = ny;
          pz = nz;
        }
        const arcLen = Math.hypot(Math.abs(sweep) * radius, tz - z);
        totalCutDistance += arcLen;
        estimatedTimeSec += (arcLen / Math.max(1, feed)) * 60;
        x = tx;
        y = ty;
        z = tz;
        continue;
      }
    }

    if (nextX === null && nextY === null && nextZ === null) continue;
    const tx = nextX ?? x;
    const ty = nextY ?? y;
    const tz = nextZ ?? z;
    const d3 = Math.hypot(tx - x, ty - y, tz - z);
    if (d3 > 1e-6) {
      const xyD = Math.hypot(tx - x, ty - y);
      const isRapid = modalMotion === 'G0';
      const kind: GcodeSimSegment['kind'] = isRapid ? 'rapid' : xyD <= 1e-6 && tz < z ? 'plunge' : 'cut';
      const rate = isRapid ? rRate : feed;
      segments.push({ kind, from: pt(x, y), to: pt(tx, ty), zFrom: z, zTo: tz, feedRate: rate, lineIndex });
      if (isRapid) totalRapidDistance += d3;
      else totalCutDistance += d3;
      estimatedTimeSec += (d3 / Math.max(1, rate)) * 60;
      expand(x, y);
      expand(tx, ty);
    }
    x = tx;
    y = ty;
    z = tz;
  }

  return {
    segments,
    units,
    totalCutDistance,
    totalRapidDistance,
    drillCount,
    estimatedTimeSec,
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  };
}

export { translateEntity };
