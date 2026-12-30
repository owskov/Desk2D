import { placedHatch } from './hatchSize';
import {
  booleanLoops2D,
  type BoundaryGap,
  bulgeToArc,
  closestPointOnArc,
  dist,
  distPointToSegment,
  filterHatchLoopsByIslandMode,
  isBBoxValid,
  Point2D,
  pointInPolygon,
  polarPoint,
  polygonArea,
  polygonBooleanArea,
  type PolylineVertex,
  sampleBulgeLoopForFill,
  traceEnclosedPolyline,
  HATCH_DEFINITIONS,
  matBlockTransform,
  type HatchPatternName,
  type ExactLoopArea,
} from '@geom/index';
import type { AssociativeFillBoundary, BlockDefinition, CadDocument, CadEntity, CircleEntity, GradientStyle, InsertEntity, Layer, RegionEntity, XrefEntity } from './types';
import { boundaryCandidateEntities, createId, detectEnclosedLoops, entityBBox, entityDistanceToPoint, entityToPrimitives, exactFillLoopTags, extractClosedLoop, extractLooseClosedLoops, getTracedLoopSourceIds, makeBaseProps, transformEntityByMatrix } from './entityOps';
import { isEntityVisible } from './colors';
import { ucsRotationDeg } from './coords';
import { resolveDynamicInsertEntities } from './blockOps';
import { xrefChildDoc } from './xrefLayers';
import {
  collectBoundaryGapPrimitives,
  detectEnclosedLoopsWithGapTol,
  diagnoseHatchBoundaryGaps,
  suggestTightGapTolerance,
  unitConnectEps,
} from './v4ModifyOps';

/**
 * Shared click-inside area detection for HATCH, GRADIENT and SUPERHATCH.
 *
 * All three fill commands use the same boundary + island (hole) detection and the same
 * associativity matching, so a click inside a terrace with a tree circle always yields the
 * same outer loop + island loops, whatever is being filled.
 */
export interface FillAreaResult {
  /** Outer loop followed by island (hole) loops — even-odd fill. */
  loops: Point2D[][];
  /** Closed source entity per loop (null when the loop was traced from loose segments). */
  associativeIds: (string | null)[];
  /** Composite boundary source entity ID groups per loop (when a loop was traced from loose entities). */
  associativeLoopGroups?: (string[] | null)[];
  usedGapBridge: boolean;
  /** The area is (a piece of) a region, which is never a live boundary source. */
  fromRegion?: boolean;
  /** Exact area of each loop that samples a curve (area-polylinjebuer-01); store it on the new fill. */
  exactLoops?: (ExactLoopArea | null)[];
}

export interface FillAreaMiss {
  loops: null;
  leakPoints: Point2D[];
  /** Boundary gap(s) belonging specifically to the clicked room (sorted largest first). */
  roomGaps?: readonly BoundaryGap[];
  /** Largest measured gap distance (drawing units) on the clicked room's boundary, when detectable. */
  measuredGap?: number | null;
  /** Verified tight one-shot gap tolerance that closes the clicked room around `pt` without mutating HPGAPTOL. */
  suggestedTol?: number | null;
  /** True only when `suggestedTol` stays within the unit safety cap AND produces a closed area around `pt`. */
  canAutoBridge?: boolean;
}

/**
 * Conservative unit-aware cap so small CAD drafting gaps (e.g. 0.5–10 mm) can be bridged in 1 click,
 * while real architectural openings (doors, corridors) are never auto-closed.
 */
export function maxSafeAutoHatchGap(units: CadDocument['settings']['units']): number {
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

let fillAreaWorkSteps = 0;

/** Reset/read deterministic inner-loop work counter for fill-area geometry algorithms. */
export function resetFillAreaWorkSteps(): void {
  fillAreaWorkSteps = 0;
}

export function getFillAreaWorkSteps(): number {
  return fillAreaWorkSteps;
}

const refinedFillBoundaries = new WeakSet<Point2D[]>();

/** Even-odd point-in-region test over outer + hole loops. */
export function pointInLoops(p: Point2D, loops: readonly (readonly Point2D[])[]): boolean {
  let inside = false;
  for (const loop of loops) {
    if (loop.length >= 3 && pointInPolygon(p, loop)) inside = !inside;
  }
  return inside;
}

/** Match each detected loop back to the closed source entity it came from (associativity). */
export function matchLoopsToSources(doc: CadDocument, loops: readonly Point2D[][]): (string | null)[] {
  // Area and box once per source (not once per loop × source): a plate with 900 holes matched in
  // ~0.7 s before, now in a few ms.
  const closedSources: { id: string; loop: Point2D[]; area: number; box: ReturnType<typeof loopBox> }[] = [];
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc) || e.type === 'hatch' || e.type === 'gradient') continue;
    const loop = extractClosedLoop(e);
    if (loop && loop.length >= 3) closedSources.push({ id: e.id, loop, area: Math.abs(polygonArea(loop)), box: loopBox(loop) });
  }
  // Each loop takes the closest-area source whose every vertex coincides with one of the loop's vertices
  // (tolerance relative to the loop size, capped at 0.25 drawing units, so concentric outlines a few
  // millimetres apart — or 9 mm apart in a drawing in metres — are never confused). A source links to
  // at most one loop; ambiguous loops stay unlinked rather than being snapped to the wrong outline.
  const used = new Set<string>();
  return loops.map((l) => {
    // Associative sync would replace the added samples with the source's coarse chords.
    if (refinedFillBoundaries.has(l)) return null;
    const lArea = Math.abs(polygonArea(l));
    const lb = loopBox(l);
    const tol = Math.min(0.25, Math.max(1e-9, Math.hypot(lb.x1 - lb.x0, lb.y1 - lb.y0) * 1e-4));
    let best: { id: string; diff: number } | null = null;
    for (const src of closedSources) {
      fillAreaWorkSteps++;
      if (used.has(src.id)) continue;
      const circleMatch = matchSampledCircles(l, src.loop);
      if (circleMatch !== null) {
        // Distinct circles can have nearly the same polygon area and bounds at different resolutions.
        if (circleMatch && (!best || best.diff > 0)) best = { id: src.id, diff: 0 };
        continue;
      }
      const diff = Math.abs(src.area - lArea);
      if (diff > Math.max(1e-2 * tol, lArea * 0.02)) continue;
      const b = src.box;
      if (Math.abs(b.x0 - lb.x0) > tol || Math.abs(b.y0 - lb.y0) > tol || Math.abs(b.x1 - lb.x1) > tol || Math.abs(b.y1 - lb.y1) > tol) continue;
      // All source vertices must lie on this loop (never confuse an outer boundary with an island).
      if (!src.loop.every((p) => l.some((q) => dist(p, q) < tol))) continue;
      if (!best || diff < best.diff) best = { id: src.id, diff };
    }
    if (best) used.add(best.id);
    return best ? best.id : null;
  });
}

/** True for the inserts of a SuperHatch fill (they are items, not boundaries). */
function isSuperHatchItem(e: CadEntity, doc: CadDocument): boolean {
  if (e.type !== 'insert' || !e.groupId) return false;
  const g = doc.groups?.[e.groupId];
  // A renamed or copied SuperHatch keeps its description (gruppe-navn-01).
  return Boolean(g && ((typeof g.name === 'string' && g.name.startsWith('SUPERHATCH_')) || g.description?.startsWith('SuperHatch:')));
}

const boundaryViewCache = new WeakMap<CadDocument, CadDocument>();
/** SuperHatch-free entity list per entity list (pan/zoom makes a new doc but keeps its entities). */
const boundaryEntitiesCache = new WeakMap<readonly CadEntity[], { groups: CadDocument['groups']; entities: CadEntity[] }>();
/**
 * The drawing as seen by boundary detection: SuperHatch items are left out, so hundreds of tiles never
 * act as boundaries (or slow the trace down). Cached per document version.
 */
function boundaryView(doc: CadDocument): CadDocument {
  const hit = boundaryViewCache.get(doc);
  if (hit) return hit;
  let view = doc;
  if (doc.groups) {
    let ents = boundaryEntitiesCache.get(doc.entities);
    if (!ents || ents.groups !== doc.groups) {
      const has = doc.entities.some((e) => isSuperHatchItem(e, doc));
      ents = { groups: doc.groups, entities: has ? doc.entities.filter((e) => !isSuperHatchItem(e, doc)) : (doc.entities as CadEntity[]) };
      boundaryEntitiesCache.set(doc.entities, ents);
    }
    if (ents.entities !== doc.entities) view = { ...doc, entities: ents.entities };
  }
  boundaryViewCache.set(doc, view);
  return view;
}

/** Smallest visible region containing `pt` (regions are filled areas, not traced edges). */
function regionAt(doc: CadDocument, pt: Point2D): { shape: RegionEntity; piece: FillComponent } | null {
  let best: { shape: RegionEntity; piece: FillComponent } | null = null;
  for (const e of doc.entities) {
    if (e.type !== 'region' || e.loops.length === 0 || !isEntityVisible(e, doc)) continue;
    for (const piece of cachedComponents(e.loops)) {
      const insideOuter = pointInPolygon(pt, piece.outer)
        || (piece.holes.length > 0 && retainedCircle(doc.entities, piece.outer, doc, pt) !== undefined);
      if (insideOuter && !piece.holes.some((hole) => pointInPolygon(pt, hole))
        && preferRegionPiece(piece, best?.piece)) best = { shape: e, piece };
    }
  }
  return best;
}

/** Match the same region on both sides of a coincident circle edge. */
function preferRegionPiece(candidate: FillComponent, current?: FillComponent): boolean {
  if (!current) return true;
  if (!matchSampledCircles(candidate.outer, current.outer)) return candidate.area < current.area;
  return preferCoincidentCirclePiece(candidate, current);
}

function preferCoincidentCirclePiece(candidate: FillComponent, current: FillComponent): boolean {
  // The actual outer circle cancels: compare the cutouts, not the sampled chord areas.
  const candidateCutouts = candidate.holes.reduce((area, hole) => area + Math.abs(polygonArea(hole)), 0);
  const currentCutouts = current.holes.reduce((area, hole) => area + Math.abs(polygonArea(hole)), 0);
  const tolerance = 1e-9 * Math.max(candidateCutouts, currentCutouts, 1);
  if (Math.abs(candidateCutouts - currentCutouts) > tolerance) return candidateCutouts > currentCutouts;
  if (candidate.holes.length !== current.holes.length) return candidate.holes.length > current.holes.length;
  if (candidate.outer.length !== current.outer.length) return candidate.outer.length > current.outer.length;
  if (!candidate.holes.length) return false;
  // Equal-area cutouts can be in different places. Compare geometry to break ties regardless of input order.
  const comparePoint = (a: Point2D, b: Point2D) => a.x - b.x || a.y - b.y;
  const a = candidate.holes.flat().sort(comparePoint);
  const b = current.holes.flat().sort(comparePoint);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const difference = comparePoint(a[i], b[i]);
    if (difference) return difference < 0;
  }
  return a.length > b.length;
}

const componentCache = new WeakMap<readonly Point2D[][], FillComponent[]>();
function cachedComponents(loops: Point2D[][]): FillComponent[] {
  let c = componentCache.get(loops);
  if (!c) {
    c = componentsOf(loops);
    componentCache.set(loops, c);
  }
  return c;
}

/** The piece (outer + its holes) of a multi-loop shape that contains `pt`, else the one nearest to it. */
function regionComponentAt(loops: Point2D[][], pt: Point2D): FillComponent | null {
  const comps = cachedComponents(loops);
  let inside: FillComponent | null = null;
  for (const c of comps) {
    if (pointInLoops(pt, [c.outer, ...c.holes]) && (!inside || c.area < inside.area)) inside = c;
  }
  if (inside) return inside;
  let nearest: FillComponent | null = null;
  let nd = Infinity;
  for (const c of comps) {
    const d = distToLoop(pt, c.outer);
    if (d < nd) {
      nd = d;
      nearest = c;
    }
  }
  return nearest;
}

/**
 * Prefer the tighter of a traced area and a region around the point. Ties go to the traced area (it keeps
 * islands and associativity, e.g. a kept original outline under its own region); a region with a hole
 * has the smaller net area and wins over the plain outline around it.
 */
function withRegion(doc: CadDocument, pt: Point2D, traced: Point2D[][] | null): Point2D[][] | null {
  const region = regionAt(doc, pt);
  if (!region) return traced;
  // The region piece plus the closed shapes drawn inside it as islands (same island rules as an edge
  // click; the region's own cutouts stay holes).
  const boundary = fillAreaOfPiece(doc, region.shape, region.piece) ?? [region.piece.outer, ...region.piece.holes];
  // The click is inside an island of the region (a large circle drawn on it): the traced island wins.
  const regionLoops = coverRetainedCirclePick(doc, pt, boundary);
  if (!regionLoops) return traced;
  if (!traced) return regionLoops;
  // The region is only the tighter boundary when it lies inside the traced outline; a region that
  // merely overlaps the clicked shape (and reaches far outside it) never replaces it.
  const rOuter = outerOf(regionLoops);
  const tOuter = outerOf(traced);
  if (matchSampledCircles(rOuter, tOuter)) {
    // A region owns its cutouts, even if tracing around the original circle found other islands.
    if (region.piece.holes.length > 0) return regionLoops;
  } else {
    if (!loopNearlyInside(rOuter, tOuter)) return traced;
    // Vertices inside are not enough for a concave outline (a frame laid across the notch of a U).
    const rArea = Math.abs(polygonArea(rOuter));
    if (polygonBooleanArea(booleanLoops2D([rOuter], [tOuter], 'subtract')) > rArea * 1e-3) return traced;
  }
  const tracedNet = polygonBooleanArea(traced);
  const regionNet = polygonBooleanArea(regionLoops);
  return tracedNet <= regionNet * (1 + 1e-6) + 1e-9 ? traced : regionLoops;
}

/** Use the closed-shape grouping when a region forms a boundary of a native circle's fill. */
function withCircularShape(doc: CadDocument, point: Point2D, current: Point2D[][] | null, currentFromRegion: boolean): Point2D[][] | null {
  if (!doc.entities.some((e) => e.type === 'region' && isEntityVisible(e, doc))) return current;
  let best = current;
  let bestArea: number | undefined;
  for (const entity of doc.entities) {
    if (entity.type !== 'circle' || !isEntityVisible(entity, doc) || dist(point, entity.center) >= entity.radius) continue;
    const boundary = fillAreaOfShape(doc, entity);
    const loops = boundary && coverRetainedCirclePick(doc, point, boundary);
    if (!loops) continue;
    if (best) {
      const currentOuter = outerOf(best);
      if (matchSampledCircles(loops[0], currentOuter)) {
        // A coincident native circle does not override the cutouts of the chosen region.
        if (currentFromRegion && best === current && best.length > 1) continue;
        if (loops.length === 1 && best.length > 1) continue;
        if (best.length === 1 && loops.length > 1) {
          best = loops;
          bestArea = undefined;
          continue;
        }
      } else if (!sameLoop(loops[0], currentOuter) && !loopNearlyInside(loops[0], currentOuter)) continue;
    }
    const previous = best;
    const equivalent = previous?.length === loops.length && loops.every((l) => previous.some((b) => sameLoop(l, b)));
    if (equivalent) {
      if (loops.reduce((n, l) => n + l.length, 0) > previous.reduce((n, l) => n + l.length, 0)) {
        best = loops;
        bestArea = undefined;
      }
      continue;
    }
    const area = polygonBooleanArea(loops);
    if (!previous || area <= (bestArea ??= polygonBooleanArea(previous))) {
      bestArea = area;
      best = loops;
    }
  }
  return best;
}

/** A regular polygon's equal radii alone cannot establish that its edges came from a circle. */
function retainedCircle(entities: readonly CadEntity[], loop: Point2D[], doc?: CadDocument, pt?: Point2D): CircleEntity | undefined {
  if (!readSampledCircle(loop)) return undefined;
  return entities.find((e): e is CircleEntity => e.type === 'circle' && (!doc || isEntityVisible(e, doc))
    && (!pt || dist(pt, e.center) < e.radius)
    && matchSampledCircles(loop, entityFillLoops(e)![0]) === true);
}

/** Include a point in the gap between a retained circle and a chord of its sampled fill boundary. */
function coverRetainedCirclePick(doc: CadDocument, point: Point2D, loops: Point2D[][]): Point2D[][] | null {
  if (pointInLoops(point, loops)) return loops;
  if (!loops.length || loops.some((loop) => pointInPolygon(point, loop))) return null;
  const outer = outerOf(loops);
  const source = retainedCircle(doc.entities, outer, doc, point);
  const sampled = source && readSampledCircle(outer);
  if (!source || !sampled) return null;
  const angleOf = (p: Point2D) => Math.atan2(p.y - source.center.y, p.x - source.center.x);
  const direction = polygonArea(outer) < 0 ? -1 : 1;
  const sample = polarPoint(source.center, source.radius, angleOf(point));
  const detailed = [...outer, sample].sort((a, b) => direction * (angleOf(a) - angleOf(b)));
  const covered = loops.map((loop) => loop === outer ? detailed : loop);
  if (!pointInLoops(point, covered)) return null;
  sampledCircles.set(detailed, sampled);
  return covered;
}

/** The largest loop of an even-odd loop set (its outer boundary). */
function outerOf(loops: readonly Point2D[][]): Point2D[] {
  let best = loops[0];
  let ba = -1;
  for (const l of loops) {
    const a = Math.abs(polygonArea(l));
    if (a > ba) {
      ba = a;
      best = l;
    }
  }
  return best;
}

/** `inner` inside `outer`, allowing points on (or a tessellation step off) the outline. */
function loopNearlyInside(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  const b = loopBox(outer);
  const tol = Math.max(1e-9, Math.hypot(b.x1 - b.x0, b.y1 - b.y0) * 1e-3);
  return inner.every((p) => pointInPolygon(p, outer) || distToLoop(p, outer) <= tol);
}

/**
 * Detect the closed area around `pt` using the drawing's HATCH gap tolerance (or a one-shot local override)
 * and island mode. Regions (with their holes) count as areas; SuperHatch items never count as boundaries.
 */
export function detectFillArea(
  doc: CadDocument,
  pt: Point2D,
  gapToleranceOverride?: number,
): FillAreaResult | FillAreaMiss {
  const view = boundaryView(doc);
  const gapTol = gapToleranceOverride !== undefined ? gapToleranceOverride : (doc.settings.hatchGapTolerance ?? 0);
  const islandMode = doc.settings.hatchIslandMode ?? 'normal';
  const detected = detectEnclosedLoopsWithGapTol(view, pt, gapTol, islandMode);
  const region = withRegion(view, pt, detected.loops);
  const picked = withCircularShape(view, pt, region, region !== detected.loops);
  if (!picked) {
    if (gapToleranceOverride !== undefined) {
      const sortedLeaks = detected.leakPoints.slice().sort((a, b) => dist(a, pt) - dist(b, pt));
      return {
        loops: null,
        leakPoints: sortedLeaks,
        roomGaps: [],
        measuredGap: null,
        suggestedTol: null,
        canAutoBridge: false,
      };
    }

    const units = doc.settings.units || 'mm';
    const cap = maxSafeAutoHatchGap(units);
    const connectEps = unitConnectEps(units);
    const baseItems = collectBoundaryGapPrimitives(view);
    const basePrims = baseItems.map((it) => it.prim);
    const traceTol = Math.max(connectEps, 1e-4);

    const distPointToBulgeLoop = (p: Point2D, verts: readonly PolylineVertex[]): number => {
      let best = Infinity;
      const n = verts.length;
      for (let i = 0; i < n; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % n];
        const bulge = a.bulge ?? 0;
        let d: number;
        if (Math.abs(bulge) < 1e-9) {
          d = distPointToSegment(p, a, b);
        } else {
          const arc = bulgeToArc(a, b, bulge);
          d = arc ? closestPointOnArc(p, arc).dist : distPointToSegment(p, a, b);
        }
        if (d < best) best = d;
      }
      return best;
    };

    const findRoomGapsForLimit = (gaps: readonly BoundaryGap[], limit: number): BoundaryGap[] | null => {
      const eligible = gaps.filter((g) => g.size <= limit + connectEps);
      if (eligible.length === 0) return null;
      const bridged = [
        ...basePrims,
        ...eligible.map((g) => ({ kind: 'segment' as const, p1: g.p1, p2: g.p2 })),
      ];
      const traced = traceEnclosedPolyline(bridged, pt, traceTol);
      if (!traced || traced.length < 2) return null;
      const onRoom: BoundaryGap[] = [];
      for (const g of eligible) {
        const matchTol = Math.max(connectEps * 25, traceTol * 5, g.size * 0.02);
        if (
          distPointToBulgeLoop(g.point, traced) <= matchTol &&
          distPointToBulgeLoop(g.p1, traced) <= matchTol &&
          distPointToBulgeLoop(g.p2, traced) <= matchTol
        ) {
          onRoom.push(g);
        }
      }
      if (onRoom.length === 0) return null;
      onRoom.sort((a, b) => b.size - a.size || a.point.x - b.point.x || a.point.y - b.point.y);
      return onRoom;
    };

    // 1. Try gaps within the safe auto-bridge cap first — scoped strictly to the clicked room's traced boundary!
    const autoGaps = diagnoseHatchBoundaryGaps(view, { gapTolerance: gapTol, maxGap: cap });
    const roomAutoGaps = findRoomGapsForLimit(autoGaps, cap);
    if (roomAutoGaps && roomAutoGaps.length > 0) {
      const measuredGap = roomAutoGaps[0].size;
      const suggestedTol = suggestTightGapTolerance(measuredGap, cap);
      // Confirm that bridging ONLY this room's gaps closes an area around `pt`
      const verifyBridged = [
        ...basePrims,
        ...roomAutoGaps.map((g) => ({ kind: 'segment' as const, p1: g.p1, p2: g.p2 })),
      ];
      const verified = traceEnclosedPolyline(verifyBridged, pt, traceTol);
      if (verified && verified.length >= 2) {
        return {
          loops: null,
          leakPoints: roomAutoGaps.flatMap((g) => [g.p1, g.p2]),
          roomGaps: roomAutoGaps,
          measuredGap,
          suggestedTol,
          canAutoBridge: true,
        };
      }
    }

    // 2. Wider openings (> safety cap, e.g. doorways): still identify the clicked room's opening so we report
    //    its true width and refuse auto-bridging cleanly.
    const wideLimit = cap * 20;
    const wideGaps = diagnoseHatchBoundaryGaps(view, { gapTolerance: gapTol, maxGap: wideLimit });
    const roomWideGaps = findRoomGapsForLimit(wideGaps, wideLimit);
    if (roomWideGaps && roomWideGaps.length > 0) {
      const measuredGap = roomWideGaps[0].size;
      return {
        loops: null,
        leakPoints: roomWideGaps.flatMap((g) => [g.p1, g.p2]),
        roomGaps: roomWideGaps,
        measuredGap,
        suggestedTol: null,
        canAutoBridge: false,
      };
    }

    return {
      loops: null,
      leakPoints: [],
      roomGaps: [],
      measuredGap: null,
      suggestedTol: null,
      canAutoBridge: false,
    };
  }
  const loops = normalizeFillLoops(picked);
  const traced = picked === detected.loops;
  const fromCircle = picked !== region;
  const associativeIds = traced || fromCircle ? matchLoopsToSources(view, loops) : loops.map(() => null);
  const rawGroups = traced || fromCircle
    ? loops.map((l, i) => (associativeIds[i] ? null : (getTracedLoopSourceIds(l) ?? null)))
    : loops.map(() => null);
  const associativeLoopGroups = rawGroups.some((g) => g !== null && g.length > 0) ? rawGroups : undefined;
  const byId = new Map(view.entities.map((e) => [e.id, e] as const));
  const exactLoops = exactFillLoopTags(view, loops, associativeIds.map((id) => (id ? byId.get(id) ?? null : null)));
  return {
    loops,
    associativeIds,
    ...(associativeLoopGroups ? { associativeLoopGroups } : {}),
    usedGapBridge: traced && detected.usedGapBridge,
    fromRegion: !traced && !fromCircle,
    ...(exactLoops ? { exactLoops } : {}),
  };
}

const BUILT_IN_HATCH_PATTERNS = new Set<string>(['SOLID', ...Object.keys(HATCH_DEFINITIONS)]);

/** Resolve a typed pattern name to a built-in CAD hatch pattern (`SOLID`, `ANSI31`, …), or null for a custom `.PAT` name. */
export function resolveBuiltInHatchPattern(name: string | undefined | null): HatchPatternName | null {
  if (!name) return null;
  const upper = name.trim().toUpperCase();
  return BUILT_IN_HATCH_PATTERNS.has(upper) ? (upper as HatchPatternName) : null;
}

const FILL_BOUNDARY_TYPES = new Set<CadEntity['type']>([
  'line',
  'polyline',
  'arc',
  'circle',
  'ellipse',
  'spline',
  'xline',
  'ray',
  'mline',
  'region',
  'insert',
  'xref',
]);

const FOREGROUND_ANNOTATION_TYPES = new Set<CadEntity['type']>([
  'text',
  'mtext',
  'dimension',
  'leader',
  'table',
  'tolerance',
  'arctext',
  'point',
]);

const FOREGROUND_CURVE_TYPES = new Set<CadEntity['type']>([
  'line',
  'polyline',
  'arc',
  'circle',
  'ellipse',
  'spline',
  'xline',
  'ray',
  'mline',
  'region',
  'donut',
]);

function fillEntityLoops(e: CadEntity): readonly Point2D[][] | null {
  if (e.type === 'hatch' || e.type === 'gradient') return e.loops;
  return null;
}

function signedLoopAreaLocal(loop: readonly Point2D[]): number {
  if (loop.length < 3) return 0;
  const ox = loop[0].x;
  const oy = loop[0].y;
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    sum += (a.x - ox) * (b.y - oy) - (b.x - ox) * (a.y - oy);
  }
  return sum * 0.5;
}

function loopsActuallyOverlap(
  aLoops: readonly Point2D[][],
  aBox: { minX: number; minY: number; maxX: number; maxY: number },
  bLoops: readonly Point2D[][],
  bBox: { minX: number; minY: number; maxX: number; maxY: number },
  eps: number,
): boolean {
  const aRel: Point2D[][] = [];
  for (const l of aLoops) {
    if (l.length < 3) continue;
    const lb = loopBox(l);
    if (lb.x1 >= bBox.minX - eps && lb.x0 <= bBox.maxX + eps && lb.y1 >= bBox.minY - eps && lb.y0 <= bBox.maxY + eps) {
      aRel.push(l);
    }
  }
  if (aRel.length === 0) return false;
  const bRel: Point2D[][] = [];
  for (const l of bLoops) {
    if (l.length < 3) continue;
    const lb = loopBox(l);
    if (lb.x1 >= aBox.minX - eps && lb.x0 <= aBox.maxX + eps && lb.y1 >= aBox.minY - eps && lb.y0 <= aBox.maxY + eps) {
      bRel.push(l);
    }
  }
  if (bRel.length === 0) return false;
  const inter = booleanLoops2D(aRel, bRel, 'intersect');
  if (inter.length === 0) return false;
  let interArea = 0;
  for (const l of inter) interArea += signedLoopAreaLocal(l);
  const aArea = aRel.reduce((s, l) => s + Math.abs(signedLoopAreaLocal(l)), 0);
  const bArea = bRel.reduce((s, l) => s + Math.abs(signedLoopAreaLocal(l)), 0);
  const minArea = Math.min(aArea, bArea);
  return Math.abs(interArea) > Math.max(eps * eps, minArea * 1e-6);
}

function boxesStrictOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
  eps: number,
): boolean {
  return a.maxX > b.minX + eps && a.minX < b.maxX - eps && a.maxY > b.minY + eps && a.minY < b.maxY - eps;
}

const blockHasFillCache = new WeakMap<Record<string, BlockDefinition>, Map<string, boolean>>();
const entityListHasFillCache = new WeakMap<readonly CadEntity[], WeakMap<Record<string, BlockDefinition>, boolean>>();

function blockContainsFill(
  blockName: string,
  blocks: Record<string, BlockDefinition>,
  visiting?: Set<string>,
): boolean {
  let map = blockHasFillCache.get(blocks);
  if (!map) {
    map = new Map<string, boolean>();
    blockHasFillCache.set(blocks, map);
  }
  const cached = map.get(blockName);
  if (cached !== undefined) return cached;
  const def = Object.prototype.hasOwnProperty.call(blocks, blockName) ? blocks[blockName] : undefined;
  if (!def || def.entities.length === 0) {
    map.set(blockName, false);
    return false;
  }
  const seen = visiting ?? new Set<string>();
  if (seen.has(blockName)) return false;
  seen.add(blockName);
  let found = false;
  for (const ch of def.entities) {
    if (ch.type === 'hatch' || ch.type === 'gradient') {
      found = true;
      break;
    }
    if (ch.type === 'insert' && blockContainsFill(ch.blockName, blocks, seen)) {
      found = true;
      break;
    }
    if (ch.type === 'xref' && ch.loaded && entityListContainsFill(ch.entities, blocks, seen)) {
      found = true;
      break;
    }
  }
  seen.delete(blockName);
  if (!visiting) map.set(blockName, found);
  return found;
}

function entityListContainsFill(
  entities: readonly CadEntity[],
  blocks: Record<string, BlockDefinition>,
  visiting?: Set<string>,
): boolean {
  let byBlocks = entityListHasFillCache.get(entities);
  const cached = byBlocks?.get(blocks);
  if (cached !== undefined) return cached;
  let found = false;
  for (const ch of entities) {
    if (ch.type === 'hatch' || ch.type === 'gradient') {
      found = true;
      break;
    }
    if (ch.type === 'insert' && blockContainsFill(ch.blockName, blocks, visiting)) {
      found = true;
      break;
    }
    if (ch.type === 'xref' && ch.loaded && entityListContainsFill(ch.entities, blocks, visiting)) {
      found = true;
      break;
    }
  }
  if (!visiting) {
    if (!byBlocks) {
      byBlocks = new WeakMap();
      entityListHasFillCache.set(entities, byBlocks);
    }
    byBlocks.set(blocks, found);
  }
  return found;
}

function loopsBBox(loops: readonly Point2D[][]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const l of loops) {
    for (const p of l) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * True when an `insert` or `xref` contains at least one visible `hatch` or `gradient` (including inside nested
 * blocks or XREFs) whose rendered area overlaps `fillBox` / `fillLoops`. Respects XREF visibility/layers and XCLIP.
 */
function containerHasOverlappingFill(
  container: InsertEntity | XrefEntity,
  doc: CadDocument,
  fillLoops: readonly Point2D[][] | null,
  fillBox: { minX: number; minY: number; maxX: number; maxY: number },
  eps: number,
  depth = 0,
): boolean {
  if (depth > 12) return false;
  if (container.type === 'xref') {
    if (!container.loaded) return false;
    if (!entityListContainsFill(container.entities, doc.blocks)) return false;
  } else {
    if (isSuperHatchItem(container, doc)) return false;
    if (!blockContainsFill(container.blockName, doc.blocks)) return false;
  }

  // If clipped, narrow the target region to the intersection with the container's clip polygon.
  let targetLoops = fillLoops;
  let targetBox = fillBox;
  if (container.clipPolygon && container.clipPolygon.length >= 3) {
    const cb = loopsBBox([container.clipPolygon]);
    if (!cb || !boxesStrictOverlap(cb, fillBox, eps)) return false;
    if (fillLoops) {
      const clipped = booleanLoops2D(fillLoops as Point2D[][], [container.clipPolygon], 'intersect');
      if (clipped.length === 0) return false;
      const clippedBox = loopsBBox(clipped);
      if (!clippedBox) return false;
      targetLoops = clipped;
      targetBox = clippedBox;
    }
  }

  let childDoc = doc;
  let children: CadEntity[];
  if (container.type === 'xref') {
    childDoc = xrefChildDoc(doc, container);
    const m = matBlockTransform(container.position, container.rotation, container.scaleX, container.scaleY, { x: 0, y: 0 });
    children = [];
    for (const raw of container.entities) {
      if (raw.type !== 'hatch' && raw.type !== 'gradient' && raw.type !== 'insert' && raw.type !== 'xref') continue;
      if (!isEntityVisible(raw, childDoc)) continue;
      children.push(transformEntityByMatrix(raw, m, childDoc));
    }
  } else {
    children = resolveDynamicInsertEntities(container, doc);
  }

  for (const ch of children) {
    if (ch.type !== 'hatch' && ch.type !== 'gradient' && ch.type !== 'insert' && ch.type !== 'xref') continue;
    if (!isEntityVisible(ch, childDoc)) continue;
    const eb = entityBBox(ch, childDoc);
    if (!isBBoxValid(eb) || !boxesStrictOverlap(eb, targetBox, eps)) continue;
    if (ch.type === 'hatch' || ch.type === 'gradient') {
      if (!targetLoops || loopsActuallyOverlap(targetLoops, targetBox, ch.loops, eb, eps)) return true;
    } else if (containerHasOverlappingFill(ch, childDoc, targetLoops, targetBox, eps, depth + 1)) {
      return true;
    }
  }
  return false;
}

function segmentIntersectsBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  if (Math.max(x0, x1) < minX || Math.min(x0, x1) > maxX || Math.max(y0, y1) < minY || Math.min(y0, y1) > maxY) {
    return false;
  }
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, x0 - minX) && clip(dx, maxX - x0) && clip(-dy, y0 - minY) && clip(dy, maxY - y0);
}

/**
 * True when a foreground drafting entity's actual geometry (not merely its hollow outer bounding box)
 * enters or touches `fillBox`, so a new fill should sit underneath it rather than covering it.
 */
function foregroundOverlapsFillBox(
  e: CadEntity,
  fillBox: { minX: number; minY: number; maxX: number; maxY: number },
  tol: number,
  doc: CadDocument,
): boolean {
  const minX = fillBox.minX - tol;
  const minY = fillBox.minY - tol;
  const maxX = fillBox.maxX + tol;
  const maxY = fillBox.maxY + tol;
  switch (e.type) {
    case 'text':
    case 'mtext':
    case 'dimension':
    case 'leader':
    case 'table':
    case 'tolerance':
    case 'arctext':
    case 'point':
      return true;
    case 'line':
      return segmentIntersectsBox(e.p1.x, e.p1.y, e.p2.x, e.p2.y, minX, minY, maxX, maxY);
    case 'polyline': {
      const verts = e.vertices;
      if (verts.length === 0) return false;
      if (verts.length === 1) {
        return verts[0].x >= minX && verts[0].x <= maxX && verts[0].y >= minY && verts[0].y <= maxY;
      }
      const hasBulge = verts.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6);
      if (!hasBulge) {
        const count = e.closed ? verts.length : verts.length - 1;
        for (let k = 0; k < count; k++) {
          const a = verts[k];
          const b = verts[(k + 1) % verts.length];
          if (segmentIntersectsBox(a.x, a.y, b.x, b.y, minX, minY, maxX, maxY)) return true;
        }
        return false;
      }
      break;
    }
    case 'circle': {
      const cx = Math.max(minX, Math.min(maxX, e.center.x));
      const cy = Math.max(minY, Math.min(maxY, e.center.y));
      const dMin = Math.hypot(cx - e.center.x, cy - e.center.y);
      const dxMax = Math.max(Math.abs(minX - e.center.x), Math.abs(maxX - e.center.x));
      const dyMax = Math.max(Math.abs(minY - e.center.y), Math.abs(maxY - e.center.y));
      const dMax = Math.hypot(dxMax, dyMax);
      return dMin <= e.radius + tol && dMax >= e.radius - tol;
    }
    case 'donut': {
      const outerR = Math.max(e.outerRadius, e.innerRadius);
      const innerR = Math.min(e.outerRadius, e.innerRadius);
      const cx = Math.max(minX, Math.min(maxX, e.center.x));
      const cy = Math.max(minY, Math.min(maxY, e.center.y));
      const dMin = Math.hypot(cx - e.center.x, cy - e.center.y);
      const dxMax = Math.max(Math.abs(minX - e.center.x), Math.abs(maxX - e.center.x));
      const dyMax = Math.max(Math.abs(minY - e.center.y), Math.abs(maxY - e.center.y));
      const dMax = Math.hypot(dxMax, dyMax);
      return dMin <= outerR + tol && dMax >= innerR - tol;
    }
    case 'region': {
      for (const loop of e.loops) {
        for (let k = 0; k < loop.length; k++) {
          const a = loop[k];
          const b = loop[(k + 1) % loop.length];
          if (segmentIntersectsBox(a.x, a.y, b.x, b.y, minX, minY, maxX, maxY)) return true;
        }
      }
      return false;
    }
    case 'xline':
    case 'ray': {
      const mid = { x: (fillBox.minX + fillBox.maxX) * 0.5, y: (fillBox.minY + fillBox.maxY) * 0.5 };
      const halfDiag = Math.hypot(fillBox.maxX - fillBox.minX, fillBox.maxY - fillBox.minY) * 0.5 + tol;
      if (entityDistanceToPoint(e, mid, doc) > halfDiag) return false;
      const corners = [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ];
      const dx = e.dir.x;
      const dy = e.dir.y;
      let hasPos = false;
      let hasNeg = false;
      for (const c of corners) {
        const cross = (c.x - e.origin.x) * dy - (c.y - e.origin.y) * dx;
        if (cross >= -tol) hasPos = true;
        if (cross <= tol) hasNeg = true;
      }
      if (!hasPos || !hasNeg) return false;
      if (e.type === 'ray') {
        return corners.some((c) => (c.x - e.origin.x) * dx + (c.y - e.origin.y) * dy >= -tol);
      }
      return true;
    }
    default:
      break;
  }

  // Fallback for bulged polylines, arcs, ellipses, splines, and mlines (only reached when BBox already overlaps).
  const prims = entityToPrimitives(e, doc);
  for (const prim of prims) {
    if (prim.kind === 'segment') {
      if (segmentIntersectsBox(prim.p1.x, prim.p1.y, prim.p2.x, prim.p2.y, minX, minY, maxX, maxY)) return true;
    } else if (prim.kind === 'arc' || prim.kind === 'circle') {
      const cx = Math.max(minX, Math.min(maxX, prim.center.x));
      const cy = Math.max(minY, Math.min(maxY, prim.center.y));
      const dMin = Math.hypot(cx - prim.center.x, cy - prim.center.y);
      const dxMax = Math.max(Math.abs(minX - prim.center.x), Math.abs(maxX - prim.center.x));
      const dyMax = Math.max(Math.abs(minY - prim.center.y), Math.abs(maxY - prim.center.y));
      const dMax = Math.hypot(dxMax, dyMax);
      if (dMin <= prim.radius + tol && dMax >= prim.radius - tol) return true;
    }
  }
  return false;
}

/**
 * True when `fill` overlaps any existing visible fill (`hatch` or `gradient`) inside a visible `xref` or block
 * `insert` in `doc`.
 */
export function hasOverlappingContainerFillInDocument(doc: CadDocument, fill: CadEntity): boolean {
  const entities = doc.entities;
  if (entities.length === 0) return false;
  const fillBox = entityBBox(fill, doc);
  if (!isBBoxValid(fillBox)) return false;
  const diag = Math.hypot(fillBox.maxX - fillBox.minX, fillBox.maxY - fillBox.minY);
  const eps = Math.max(1e-6, diag * 1e-6);
  const fillLoops = fillEntityLoops(fill);
  for (let i = entities.length - 1; i >= 0; i--) {
    const e = entities[i];
    if (e.type !== 'xref' && e.type !== 'insert') continue;
    if (!isEntityVisible(e, doc)) continue;
    if (e.type === 'xref' && !e.loaded) continue;
    if (e.type === 'insert' && isSuperHatchItem(e, doc)) continue;
    const eb = entityBBox(e, doc);
    if (!isBBoxValid(eb) || !boxesStrictOverlap(eb, fillBox, eps)) continue;
    if (containerHasOverlappingFill(e, doc, fillLoops, fillBox, eps)) return true;
  }
  return false;
}

/**
 * Insert a newly created hatch or gradient fill into `doc.entities` in CAD draw order:
 * - Above any older overlapping fill (`hatch` or `gradient`), including fills inside visible `xref`s and block
 *   `insert`s, so a new hatch over an XREF/block floor plan with filled rooms is always immediately visible.
 * - Behind its own boundary (matching AutoCAD LT `HPDRAWORDER=3`) and behind current-drawing lines, text,
 *   dimensions, and other foreground entities that overlap the fill, so annotations and linework stay crisp on top.
 * - Existing `wipeout` masks are NOT treated as older fills: they remain above new hatches/gradients as masks.
 * Existing drawings are never reordered when opened; this only chooses the insertion index of a new fill.
 */
export function insertFillInDrawOrder(
  doc: CadDocument,
  fill: CadEntity,
  boundaryIds?: readonly (string | null)[],
): CadEntity[] {
  const entities = doc.entities;
  if (entities.length === 0) return [fill];

  const fillBox = entityBBox(fill, doc);
  const hasBox = isBBoxValid(fillBox);
  const diag = hasBox ? Math.hypot(fillBox.maxX - fillBox.minX, fillBox.maxY - fillBox.minY) : 0;
  const eps = Math.max(1e-6, diag * 1e-6);
  const fillLoops = fillEntityLoops(fill);

  // 1. Highest index among existing visible overlapping fills (top-level hatch/gradient, or fills inside an XREF/block).
  // Scanning backwards breaks on the first hit and establishes the hard floor `minInsertIdx`.
  let lastOverlappingFillIdx = -1;
  if (hasBox) {
    for (let i = entities.length - 1; i >= 0; i--) {
      const e = entities[i];
      if (e.type !== 'hatch' && e.type !== 'gradient' && e.type !== 'xref' && e.type !== 'insert') continue;
      if (!isEntityVisible(e, doc)) continue;
      if (e.type === 'xref' && !e.loaded) continue;
      if (e.type === 'insert' && isSuperHatchItem(e, doc)) continue;
      const eb = entityBBox(e, doc);
      if (!isBBoxValid(eb) || !boxesStrictOverlap(eb, fillBox, eps)) continue;
      if (e.type === 'hatch' || e.type === 'gradient') {
        const existingLoops = fillEntityLoops(e);
        if (!fillLoops || !existingLoops || loopsActuallyOverlap(fillLoops, fillBox, existingLoops, eb, eps)) {
          lastOverlappingFillIdx = i;
          break;
        }
      } else if (containerHasOverlappingFill(e, doc, fillLoops, fillBox, eps)) {
        lastOverlappingFillIdx = i;
        break;
      }
    }
  }
  const minInsertIdx = lastOverlappingFillIdx + 1;

  // 2. Lowest index >= minInsertIdx among the fill's own boundaries and overlapping foreground entities
  // (lines, curves, text, dimensions, fill-free blocks/XREFs).
  const assocList = boundaryIds ?? ((fill.type === 'hatch' || fill.type === 'gradient') ? fill.associativeIds : undefined);
  const explicitIds = new Set<string>();
  for (const id of boundaryIds ?? []) if (id) explicitIds.add(id);
  if ((fill.type === 'hatch' || fill.type === 'gradient') && fill.associativeIds) {
    for (const id of fill.associativeIds) if (id) explicitIds.add(id);
  }
  if ((fill.type === 'hatch' || fill.type === 'gradient') && fill.associativeLoopGroups) {
    for (const group of fill.associativeLoopGroups) {
      if (group) for (const id of group) if (id) explicitIds.add(id);
    }
  }

  let upperIdx = entities.length;
  if (explicitIds.size > 0) {
    for (let i = 0; i < entities.length; i++) {
      if (explicitIds.has(entities[i].id)) {
        upperIdx = i;
        break;
      }
    }
  }

  if (upperIdx > minInsertIdx && hasBox) {
    const touchTol = Math.min(0.25, Math.max(1e-6, diag * 1e-4));
    let samplePts: Point2D[] | null = null;
    if (fillLoops && fillLoops.length > 0) {
      const outer = outerOf(fillLoops);
      const pts: Point2D[] = [];
      const pushSamples = (loop: readonly Point2D[], cap: number) => {
        const step = loop.length <= cap ? 1 : Math.ceil(loop.length / cap);
        for (let k = 0; k < loop.length && pts.length < 64; k += step) pts.push(loop[k]);
      };
      pushSamples(outer, 16);
      for (let li = 0; li < fillLoops.length && pts.length < 64; li++) {
        const loop = fillLoops[li];
        if (loop === outer) continue;
        if (!assocList || !assocList[li]) pushSamples(loop, 8);
      }
      samplePts = pts;
    }

    for (let i = minInsertIdx; i < upperIdx; i++) {
      const e = entities[i];
      if (!isEntityVisible(e, doc)) continue;
      const isBoundaryType = FILL_BOUNDARY_TYPES.has(e.type);
      const isAnnot = FOREGROUND_ANNOTATION_TYPES.has(e.type);
      const isCurve = FOREGROUND_CURVE_TYPES.has(e.type);
      if (!isBoundaryType && !isAnnot && !isCurve) continue;
      if (e.type === 'insert' && isSuperHatchItem(e, doc)) continue;
      if (e.type === 'xref' && !e.loaded) continue;

      const eb = entityBBox(e, doc);
      if (!isBBoxValid(eb)) continue;
      if (
        eb.maxX < fillBox.minX - touchTol ||
        eb.minX > fillBox.maxX + touchTol ||
        eb.maxY < fillBox.minY - touchTol ||
        eb.minY > fillBox.maxY + touchTol
      ) {
        continue;
      }

      if (isAnnot) {
        upperIdx = i;
        break;
      }
      if (isCurve && foregroundOverlapsFillBox(e, fillBox, touchTol, doc)) {
        upperIdx = i;
        break;
      }
      if (isBoundaryType && samplePts) {
        const touches =
          e.type === 'region'
            ? samplePts.some((p) => e.loops.some((l) => distToLoop(p, l) <= touchTol))
            : samplePts.some((p) => entityDistanceToPoint(e, p, doc) <= touchTol);
        if (touches) {
          upperIdx = i;
          break;
        }
      }
    }
  }

  const insertIdx = Math.max(0, Math.min(entities.length, Math.max(upperIdx, minInsertIdx)));
  return [...entities.slice(0, insertIdx), fill, ...entities.slice(insertIdx)];
}

/**
 * Wave 1B / skraver-gab-01: One-shot room-scoped gap close + Hatch / Gradient builder.
 * Closes ONLY the clicked room's gap(s) (with straight LINE segments on the boundary's layer when unlocked and
 * top-level editable, or virtual bridge when on a locked layer / inside a block or Xref), never touches other
 * rooms' gaps, and leaves permanent `doc.settings.hatchGapTolerance` (HPGAPTOL) unchanged.
 */
export function buildOneShotGapFill(
  doc: CadDocument,
  opts: {
    command: 'HATCH' | 'GRADIENT';
    point: Point2D;
    gapTolerance: number;
    gaps?: readonly BoundaryGap[];
    customPatternName?: string;
    gradientStyle?: GradientStyle;
  },
): { entity: CadEntity; closingEntities: CadEntity[]; loopCount: number } | null {
  const units = doc.settings.units || 'mm';
  const connectEps = unitConnectEps(units);
  const islandMode = doc.settings.hatchIslandMode ?? 'normal';

  let targetGaps: readonly BoundaryGap[] = opts.gaps ?? [];
  if (targetGaps.length === 0) {
    const miss = detectFillArea(doc, opts.point);
    if (miss.loops === null && miss.roomGaps && miss.roomGaps.length > 0) {
      targetGaps = miss.roomGaps.filter((g) => g.size <= opts.gapTolerance + connectEps);
    }
  }

  const base = makeBaseProps(doc);
  const layerMap = new Map(doc.layers.map((l) => [l.name.toLowerCase(), l]));
  const isLayerEditable = (name: string | undefined): boolean => {
    if (!name) return false;
    const layer = layerMap.get(name.toLowerCase());
    return Boolean(layer && layer.visible && !layer.frozen && !layer.locked);
  };

  const closingEntities: CadEntity[] = [];
  const virtualGaps: BoundaryGap[] = [];
  for (const g of targetGaps) {
    if (g.editable && dist(g.p1, g.p2) > connectEps) {
      const targetLayer = isLayerEditable(g.layer)
        ? g.layer!
        : isLayerEditable(doc.currentLayer)
          ? doc.currentLayer
          : null;
      if (targetLayer) {
        closingEntities.push({
          ...base,
          id: createId('l'),
          layer: targetLayer,
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          type: 'line',
          p1: { x: g.p1.x, y: g.p1.y },
          p2: { x: g.p2.x, y: g.p2.y },
        });
        continue;
      }
    }
    virtualGaps.push(g);
  }

  const workingDoc: CadDocument =
    closingEntities.length > 0 ? { ...doc, entities: [...doc.entities, ...closingEntities] } : doc;
  const view = boundaryView(workingDoc);

  let loops: Point2D[][] | null = null;
  let associativeIds: (string | null)[] = [];
  let assocGroups: (string[] | null)[] | undefined;
  let exactLoops: (ExactLoopArea | null)[] | undefined;

  if (closingEntities.length > 0 && virtualGaps.length === 0) {
    // All gaps of the clicked room were physically closed: trace strictly at tolerance 0 so no other gap is bridged.
    const strict = detectFillArea(workingDoc, opts.point, 0);
    if (strict.loops && strict.loops.length > 0) {
      loops = strict.loops;
      associativeIds = strict.associativeIds;
      assocGroups = strict.associativeLoopGroups;
      exactLoops = strict.exactLoops;
    }
  }

  if (!loops && virtualGaps.length > 0) {
    // Locked layer / block / Xref gap: bridge ONLY this room's virtual gaps (never any other room's gaps).
    const prims = collectBoundaryGapPrimitives(view).map((it) => it.prim);
    const bridged = [
      ...prims,
      ...virtualGaps.map((g) => ({ kind: 'segment' as const, p1: g.p1, p2: g.p2 })),
    ];
    const tracedVerts = traceEnclosedPolyline(bridged, opts.point, Math.max(connectEps, 1e-4));
    const outerLoop = tracedVerts && tracedVerts.length >= 2 ? sampleBulgeLoopForFill(tracedVerts) : null;
    if (outerLoop && outerLoop.length >= 3) {
      const islands: Point2D[][] = [];
      for (const e of boundaryCandidateEntities(view)) {
        if (!isEntityVisible(e, view)) continue;
        const pts = extractClosedLoop(e);
        if (pts && pts.length >= 3 && Math.abs(polygonArea(pts)) < Math.abs(polygonArea(outerLoop)) - 1e-4) {
          if (pointInPolygon(pts[0], outerLoop)) islands.push(pts);
        }
      }
      loops = normalizeFillLoops(filterHatchLoopsByIslandMode([outerLoop, ...islands], islandMode));
      associativeIds = matchLoopsToSources(view, loops);
      const byId = new Map(view.entities.map((e) => [e.id, e] as const));
      exactLoops = exactFillLoopTags(view, loops, associativeIds.map((id) => (id ? byId.get(id) ?? null : null)));
    }
  }

  if (!loops) {
    const fallback = detectFillArea(workingDoc, opts.point, opts.gapTolerance);
    if (!fallback.loops || fallback.loops.length === 0) return null;
    loops = fallback.loops;
    associativeIds = fallback.associativeIds;
    assocGroups = fallback.associativeLoopGroups;
    exactLoops = fallback.exactLoops;
  }

  const hasAnyAssoc = associativeIds.some((id) => id !== null);
  if (opts.command === 'GRADIENT') {
    const entity: CadEntity = {
      ...base,
      id: createId(),
      type: 'gradient',
      loops,
      color1: doc.settings.gradientColor1 ?? '#38bdf8',
      color2: doc.settings.gradientColor2 ?? '#1e3a8a',
      gradientStyle: opts.gradientStyle ?? doc.settings.gradientStyle ?? 'linear',
      angle: doc.settings.gradientAngle ?? 0,
      opacity: doc.settings.gradientOpacity ?? 0.85,
      ...(hasAnyAssoc ? { associativeIds } : {}),
      ...(assocGroups ? { associativeLoopGroups: assocGroups } : {}),
      ...(exactLoops ? { exactLoops } : {}),
    };
    return { entity, closingEntities, loopCount: loops.length };
  }
  const builtInPat = resolveBuiltInHatchPattern(opts.customPatternName);
  const customPatName = builtInPat ? undefined : opts.customPatternName;
  const entity: CadEntity = {
    ...base,
    id: createId(),
    type: 'hatch',
    loops,
    pattern: customPatName && doc.settings.hatchPattern === 'SOLID' ? 'ANSI31' : builtInPat ?? doc.settings.hatchPattern,
    // The pattern angle is from the UCS X axis, as in AutoCAD LT (tekst-i-drejet-ucs-01).
    ...placedHatch(customPatName ? 'ANSI31' : builtInPat ?? doc.settings.hatchPattern, loops, doc.settings.units,
      doc.settings.hatchScale, doc.settings.hatchAngle + ucsRotationDeg(doc.ucs)),
    islandMode: doc.settings.hatchIslandMode ?? 'normal',
    ...(customPatName ? { customPatternName: customPatName } : {}),
    ...(hasAnyAssoc ? { associativeIds } : {}),
    ...(assocGroups ? { associativeLoopGroups: assocGroups } : {}),
    ...(exactLoops ? { exactLoops } : {}),
  };
  return { entity, closingEntities, loopCount: loops.length };
}

const nativeCircleLoops = new WeakMap<CircleEntity, Point2D[][]>();

/**
 * Closed loops of a selected entity (closed polyline, circle, ellipse, region, hatch, gradient, …),
 * keeping region holes. Returns null for open geometry.
 */
export function entityFillLoops(ent: CadEntity): Point2D[][] | null {
  if (ent.type === 'circle') {
    let loops = nativeCircleLoops.get(ent);
    if (!loops) nativeCircleLoops.set(ent, loops = [extractClosedLoop(ent)!]);
    return loops;
  }
  if (ent.type === 'region' || ent.type === 'hatch' || ent.type === 'gradient') {
    return ent.loops.length > 0 ? ent.loops : null;
  }
  const loop = extractClosedLoop(ent);
  return loop && loop.length >= 3 ? [loop] : null;
}

interface FillComponent {
  outer: Point2D[];
  holes: Point2D[][];
  area: number;
  box: { x0: number; y0: number; x1: number; y1: number };
}

/** Use the geometry of a confirmed circular outline, keeping the region's explicit cutouts. */
function detailRetainedOuter(piece: FillComponent, source?: CircleEntity): FillComponent {
  if (!source || !piece.holes.length || piece.outer.length > REGION_CIRCLE_SEGMENTS) return piece;
  const direction = polygonArea(piece.outer) < 0 ? -1 : 1;
  const outer = Array.from({ length: REGION_CIRCLE_SEGMENTS }, (_, i) =>
    polarPoint(source.center, source.radius, direction * 2 * Math.PI * i / REGION_CIRCLE_SEGMENTS));
  if (piece.holes.some((hole) => !loopInside(hole, outer))) return piece;
  return { ...piece, outer, area: Math.abs(polygonArea(outer)), box: loopBox(outer) };
}

const LEGACY_CIRCLE_MIN_SEGMENTS = 64;
const MAX_SAMPLED_CIRCLE_SEGMENTS = 2048;
export const REGION_CIRCLE_SEGMENTS = 256;

function fillBoundaryTolerance(magnitude: number): number {
  // DXF rounds vertices, circle centres and radii independently to nine decimals. Allow their combined
  // distance error, plus coordinate resolution when a drawing is far from the origin.
  const twoCoordinateUlps = 2 ** (Math.floor(Math.log2(magnitude)) - 51);
  return Math.max(5e-9, twoCoordinateUlps);
}

function sampledCircleTolerance(x: number, y: number, radius: number): number {
  return Math.max(radius * 1e-8, fillBoundaryTolerance(Math.max(Math.abs(x), Math.abs(y))));
}

function isUniformCircleSample(loop: readonly Point2D[], x: number, y: number, radius: number, tol: number): boolean {
  const chord = 2 * radius * Math.sin(Math.PI / loop.length);
  const turn = (p: Point2D, q: Point2D) => Math.sign((p.x - x) * (q.y - y) - (p.y - y) * (q.x - x));
  const sign = turn(loop[0], loop[1]);
  return sign !== 0 && loop.every((p, i) => {
    const next = loop[(i + 1) % loop.length];
    return Math.abs(Math.hypot(p.x - x, p.y - y) - radius) <= tol
      && Math.abs(dist(p, next) - chord) <= tol
      && turn(p, next) === sign;
  });
}

interface SampledCircle {
  center: Point2D;
  radius: number;
  tolerance: number;
}

const sampledCircles = new WeakMap<readonly Point2D[], SampledCircle | null>();

function readSampledCircle(loop: readonly Point2D[]): SampledCircle | null {
  const cached = sampledCircles.get(loop);
  if (cached !== undefined) return cached;
  if (loop.length < LEGACY_CIRCLE_MIN_SEGMENTS || loop.length > MAX_SAMPLED_CIRCLE_SEGMENTS) return null;
  const circle = fitSampledCircle(loop);
  sampledCircles.set(loop, circle);
  return circle;
}

function fitSampledCircle(loop: readonly Point2D[], uniform = true): SampledCircle | null {
  if (loop.length < 3) return null;
  // Solve the circle fit in local coordinates so large drawing coordinates and a single rounded
  // vertex do not distort the measured centre. The same fit works on nonuniform refined boundaries.
  const a = loop[0];
  let x = 0, y = 0, xx = 0, yy = 0, xy = 0, xz = 0, yz = 0;
  for (const p of loop) {
    const u = p.x - a.x, v = p.y - a.y;
    const squareRadius = u * u + v * v;
    x += u; y += v;
    xx += u * u; yy += v * v; xy += u * v;
    xz += u * squareRadius; yz += v * squareRadius;
  }
  const n = loop.length;
  const z = xx + yy;
  const uu = xx - x * x / n, vv = yy - y * y / n, uv = xy - x * y / n;
  const uz = xz - x * z / n, vz = yz - y * z / n;
  const determinant = uu * vv - uv * uv;
  if (!(determinant > 0)) return null;
  const cx = (uz * vv - vz * uv) / (2 * determinant);
  const cy = (vz * uu - uz * uv) / (2 * determinant);
  const center = { x: a.x + cx, y: a.y + cy };
  const radius = Math.sqrt(z / n - 2 * (cx * x + cy * y) / n + cx * cx + cy * cy);
  const tolerance = sampledCircleTolerance(center.x, center.y, radius);
  const valid = uniform
    ? isUniformCircleSample(loop, center.x, center.y, radius, tolerance)
    : loop.every((p) => Math.abs(dist(p, center) - radius) <= tolerance);
  return radius > tolerance && valid ? { center, radius, tolerance } : null;
}

function sameCircleGeometry(a: SampledCircle, b: SampledCircle): boolean {
  return dist(a.center, b.center) + Math.abs(a.radius - b.radius) <= Math.max(a.tolerance, b.tolerance);
}

/** Full circles can have different starting angles, directions and sampling resolutions. */
function matchSampledCircles(a: readonly Point2D[], b: readonly Point2D[]): boolean | null {
  const ca = readSampledCircle(a);
  const cb = ca && readSampledCircle(b);
  return ca && cb ? sameCircleGeometry(ca, cb) : null;
}

/** Follow a circular source without replacing the fill's existing samples with coarser chords. */
export function updateCircleFillBoundary(source: CircleEntity, previous: Point2D[]): Point2D[] {
  const sampled = readSampledCircle(previous) ?? fitSampledCircle(previous, false);
  if (!sampled) return extractClosedLoop(source)!;
  const tolerance = sampledCircleTolerance(source.center.x, source.center.y, source.radius);
  if (sameCircleGeometry(sampled, { center: source.center, radius: source.radius, tolerance })) return previous;
  // Project the existing bearings onto the new circle so repeated edits do not amplify DXF rounding.
  return previous.map((p) => polarPoint(source.center, source.radius, Math.atan2(p.y - sampled.center.y, p.x - sampled.center.x)));
}

function circleContains(outer: SampledCircle, inner: SampledCircle): boolean {
  return dist(inner.center, outer.center) + inner.radius < outer.radius - Math.max(outer.tolerance, inner.tolerance);
}

/** Limit chord error relative to the clearance between nested circles, even if their chords never cross. */
function nestedCircleDetail(circle: SampledCircle, other: SampledCircle): number {
  const tolerance = Math.max(circle.tolerance, other.tolerance);
  const gap = Math.abs(circle.radius - other.radius) - dist(circle.center, other.center);
  if (gap <= tolerance) return 0;
  const radius = Math.max(circle.radius, other.radius);
  // Sagitta = 2 R sin²(π / 2N). Keep it below 1/32 of the gap on both boundaries.
  const required = Math.PI / (2 * Math.asin(Math.sqrt(gap / (64 * radius))));
  return Math.min(MAX_SAMPLED_CIRCLE_SEGMENTS, 2 ** Math.ceil(Math.log2(required)));
}

/** Recover nesting between legacy rings only when their offset is within the sampling error. */
function legacyRingNest(outer: SampledCircle, outerLoop: Point2D[], inner: SampledCircle, innerLoop: Point2D[]): boolean {
  const outerError = 2 * outer.radius * Math.sin(Math.PI / (2 * outerLoop.length)) ** 2;
  const innerError = 2 * inner.radius * Math.sin(Math.PI / (2 * innerLoop.length)) ** 2;
  return dist(outer.center, inner.center) <= Math.max(outerError, innerError, outer.tolerance, inner.tolerance)
    && innerLoop.some((point) => pointInPolygon(point, outerLoop));
}

/** Refine circular fill boundaries when their chords affect coverage or whether contours cross. */
function refineSampledFillBoundaries(comps: FillComponent[], circles: readonly CircleEntity[]): FillComponent[] {
  if (comps.length < 2) return comps;
  const boundaries: { loop: Point2D[]; circle: SampledCircle; owner: FillComponent; native: boolean; parent?: Point2D[] }[] = [];
  const nativeLoops = new Set(circles.map((source) => entityFillLoops(source)![0]));
  const addBoundary = (loop: Point2D[], owner: FillComponent, parent?: Point2D[]) => {
    const circle = readSampledCircle(loop);
    if (!circle) return;
    const native = nativeLoops.has(loop) || retainedCircle(circles, loop) !== undefined;
    boundaries.push({ loop, circle, owner, native, parent });
  };
  for (const owner of comps) {
    const { outer, holes } = owner;
    addBoundary(outer, owner);
    for (const hole of holes) addBoundary(hole, owner, outer);
  }
  // Process inner loops first so a refined inner boundary is used if its container also needs samples.
  boundaries.sort((a, b) => a.circle.radius - b.circle.radius);
  const replacements = new Map<Point2D[], Point2D[]>();
  for (const { loop, circle, owner, native } of boundaries) {
    if (replacements.has(loop)) continue;
    // The outer and its own cutouts are already a complete area with explicit edges.
    const neighbours = boundaries.filter((b) => b.owner !== owner);
    const contained = neighbours.filter((b) => circleContains(circle, b.circle) && (native || legacyRingNest(circle, loop, b.circle, b.loop)))
      .map((b) => replacements.get(b.loop) ?? b.loop);
    const hiddenCrossings = neighbours.filter(({ circle: outer, loop: outerLoop }) => {
      if (outer.radius <= circle.radius) return false;
      const separation = dist(outer.center, circle.center);
      const tolerance = Math.max(outer.tolerance, circle.tolerance);
      return separation + circle.radius > outer.radius + tolerance
        && separation < outer.radius + circle.radius - tolerance
        && loopInside(loop, outerLoop);
    });
    let detail = 0;
    for (const b of neighbours) {
      // Filling a separate island inside an existing cutout must not round the cutout or its host.
      if (owner.holes.length || b.owner.holes.length) continue;
      const desired = nestedCircleDetail(circle, b.circle);
      if (desired > detail && (circle.radius > b.circle.radius ? native : b.native)) detail = desired;
    }
    if (detail <= loop.length && !hiddenCrossings.length && !contained.some((l) => !loopInside(l, loop))) continue;
    const aliases = boundaries.filter((b) => sameCircleGeometry(circle, b.circle));
    const primary = aliases.reduce((a, b) => b.loop.length > a.loop.length ? b : a);
    let refined = primary.loop;
    const bound = primary.circle;
    const reverse = polygonArea(primary.loop) < 0;
    if (detail > refined.length) {
      const direction = reverse ? -1 : 1;
      refined = Array.from({ length: detail }, (_, i) => polarPoint(bound.center, bound.radius, direction * (2 * Math.PI * i / detail)));
    }
    const crossing = contained.filter((l) => !loopInside(l, refined));
    if (crossing.length > 0 || hiddenCrossings.length > 0) {
      // Sample the hole at the bearings of the island's vertices as well as its own. Each ray puts
      // the new boundary outside the island while staying on the recovered circle.
      const angle = (p: Point2D) => Math.atan2(p.y - bound.center.y, p.x - bound.center.x);
      const samples = refined.map((point) => ({ point, angle: angle(point) }));
      for (const inner of crossing) {
        for (const p of inner) {
          const theta = angle(p);
          const point = polarPoint(bound.center, bound.radius, theta);
          samples.push({ angle: theta, point });
        }
      }
      // When the smaller polygon's chords hide a real crossing, include the point that protrudes
      // farthest through the larger circle. Both modified boundaries still lie on their own circles.
      for (const { circle: containing } of hiddenCrossings) {
        const theta = Math.atan2(bound.center.y - containing.center.y, bound.center.x - containing.center.x);
        samples.push({ angle: theta, point: polarPoint(bound.center, bound.radius, theta) });
      }
      samples.sort((a, b) => a.angle - b.angle);
      refined = [];
      for (const { point } of samples) {
        const last = refined[refined.length - 1];
        if (!last || dist(last, point) > bound.tolerance) refined.push(point);
      }
      if (dist(refined[0], refined[refined.length - 1]) <= bound.tolerance) refined.pop();
      if (reverse) refined.reverse();
    }
    if (refined !== primary.loop) {
      // A synthesized cutout from a region must not become linked to its retained cutter. A
      // separately selected circle remains a live source even when its boundary has extra samples.
      if (aliases.some((b) => b.parent)
        && (hiddenCrossings.length > 0 || contained.some((l) => !loopInside(l, primary.loop)))) {
        refinedFillBoundaries.add(refined);
      }
      sampledCircles.set(refined, bound);
    }
    // A cutout must stay inside the actual outer polygon, even if a fitted circle is larger.
    if (aliases.some(({ parent }) => parent && !loopInside(refined, parent))) continue;
    // Refining the outer polygon must also preserve the containment of the cutouts already accepted.
    if (aliases.some((alias) => !alias.parent && alias.owner.holes.some((h) => !loopInside(replacements.get(h) ?? h, refined)))) continue;
    for (const b of aliases) replacements.set(b.loop, refined);
  }
  if (!replacements.size) return comps;
  return comps.map((c) => {
    const outer = replacements.get(c.outer);
    const holes = c.holes.map((h) => replacements.get(h) ?? h);
    return outer ? { outer, holes, area: Math.abs(polygonArea(outer)), box: loopBox(outer) } : { ...c, holes };
  });
}

function loopBox(l: readonly Point2D[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of l) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

/** Same outline (within drawing tolerance): equal area and bounding box. */
export function sameLoop(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  // Fast paths: the same outline object, or the same vertices (any start, either direction) — the
  // vertex-on-edge comparison below is O(n·m) and a 6000-vertex region compared with itself took ~1 s.
  if (a === b) return true;
  if (sameVertices(a, b)) return true;
  const circleMatch = matchSampledCircles(a, b);
  if (circleMatch !== null) return circleMatch;
  const aa = Math.abs(polygonArea(a));
  const ab = Math.abs(polygonArea(b));
  if (Math.abs(aa - ab) > Math.max(1e-6, aa * 0.005)) return false;
  const ba = loopBox(a);
  const bb = loopBox(b);
  // Only coincident outlines (copies of one shape, e.g. a region over its kept original) count as the
  // same; any real offset — a ring 0.5 mm wide in a 1 m circle — keeps both contours.
  const tol = Math.max(1e-9, Math.hypot(ba.x1 - ba.x0, ba.y1 - ba.y0) * 1e-6);
  if (!(Math.abs(ba.x0 - bb.x0) <= tol && Math.abs(ba.y0 - bb.y0) <= tol && Math.abs(ba.x1 - bb.x1) <= tol && Math.abs(ba.y1 - bb.y1) <= tol)) {
    return false;
  }
  // Equal area + box is not enough (two mirrored triangles share both): every vertex of each outline
  // must lie on the other one.
  return verticesOnLoop(a, b, tol) && verticesOnLoop(b, a, tol);
}

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToLoop(p: Point2D, loop: readonly Point2D[]): number {
  let best = Infinity;
  fillAreaWorkSteps += loop.length;
  for (let i = 0; i < loop.length; i++) {
    const d = distToSegment(p, loop[i], loop[(i + 1) % loop.length]);
    if (d < best) best = d;
  }
  return best;
}

function sameVertices(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  const n = a.length;
  if (n === 0 || n !== b.length) return false;
  let k = -1;
  for (let i = 0; i < n; i++) if (b[i].x === a[0].x && b[i].y === a[0].y) { k = i; break; }
  if (k < 0) return false;
  let fwd = true;
  for (let i = 1; i < n && fwd; i++) { const q = b[(k + i) % n]; fwd = q.x === a[i].x && q.y === a[i].y; }
  if (fwd) return true;
  for (let i = 1; i < n; i++) { const q = b[(k - i + n) % n]; if (q.x !== a[i].x || q.y !== a[i].y) return false; }
  return true;
}

function verticesOnLoop(a: readonly Point2D[], b: readonly Point2D[], tol: number): boolean {
  for (const p of a) if (distToLoop(p, b) > tol) return false;
  return true;
}

function loopBoundaryTolerance(a: readonly Point2D[], b: readonly Point2D[]): number {
  let magnitude = 0;
  for (const p of a) magnitude = Math.max(magnitude, Math.abs(p.x), Math.abs(p.y));
  for (const p of b) magnitude = Math.max(magnitude, Math.abs(p.x), Math.abs(p.y));
  return fillBoundaryTolerance(magnitude);
}

function loopInside(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  fillAreaWorkSteps += inner.length + outer.length;
  const tolerance = loopBoundaryTolerance(inner, outer);
  if (!inner.every((p) => pointInPolygon(p, outer) || distToLoop(p, outer) <= tolerance)) return false;
  // Vertices inside are not enough for a concave outer (a rectangle laid across the opening of a U has
  // all four corners in the arms): no edge of the inner loop may properly cross an edge of the outer.
  const c = loopsCross(inner, outer, tolerance);
  if (c === 'cross') return false;
  if (c === 'none') return true;
  // Edges touch (shared edges, or a crossing exactly through a vertex): decide by area — nothing of the
  // inner loop may lie outside the outer one.
  const ia = Math.abs(polygonArea(inner));
  return polygonBooleanArea(booleanLoops2D([inner as Point2D[]], [outer as Point2D[]], 'subtract')) <= Math.max(1e-9, ia * 1e-6);
}

/**
 * 'cross' when an edge of `a` properly crosses an edge of `b`, 'touch' when edges only meet (shared
 * edges, a vertex on an edge — where a crossing through a vertex would hide), else 'none'.
 */
function loopsCross(a: readonly Point2D[], b: readonly Point2D[], tolerance = loopBoundaryTolerance(a, b)): 'cross' | 'touch' | 'none' {
  let touch = false;
  const na = a.length;
  const nb = b.length;
  for (let i = 0; i < na; i++) {
    const p = a[i];
    const q = a[(i + 1) % na];
    const ax0 = Math.min(p.x, q.x), ax1 = Math.max(p.x, q.x), ay0 = Math.min(p.y, q.y), ay1 = Math.max(p.y, q.y);
    for (let j = 0; j < nb; j++) {
      fillAreaWorkSteps++;
      const r = b[j];
      const t = b[(j + 1) % nb];
      if (Math.max(r.x, t.x) < ax0 || Math.min(r.x, t.x) > ax1 || Math.max(r.y, t.y) < ay0 || Math.min(r.y, t.y) > ay1) continue;
      const d1 = cross3(r, t, p);
      const d2 = cross3(r, t, q);
      const d3 = cross3(p, q, r);
      const d4 = cross3(p, q, t);
      // Each cross product measures distance from its own segment. Keep the same distance tolerance
      // as loopInside, including when a short circle chord meets a long polygon edge after DXF rounding.
      const e1 = tolerance * Math.hypot(t.x - r.x, t.y - r.y);
      const e2 = tolerance * Math.hypot(q.x - p.x, q.y - p.y);
      const s1 = d1 > e1 ? 1 : d1 < -e1 ? -1 : 0;
      const s2 = d2 > e1 ? 1 : d2 < -e1 ? -1 : 0;
      const s3 = d3 > e2 ? 1 : d3 < -e2 ? -1 : 0;
      const s4 = d4 > e2 ? 1 : d4 < -e2 ? -1 : 0;
      if (s1 * s2 < 0 && s3 * s4 < 0) return 'cross';
      if (s1 * s2 <= 0 && s3 * s4 <= 0) touch = true; // they meet at an end point or along a shared line
    }
  }
  return touch ? 'touch' : 'none';
}

function cross3(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Split one shape's loops into filled pieces (outer + its own holes), by nesting depth. */
function componentsOf(loops: readonly Point2D[][]): FillComponent[] {
  const items = loops
    .filter((l) => l.length >= 3)
    .map((l) => ({ l, area: Math.abs(polygonArea(l)), box: loopBox(l) }))
    .filter((x) => x.area > 0)
    .sort((a, b) => b.area - a.area);
  const comps: FillComponent[] = [];
  // Box prefilter before every point-in-polygon walk (a region with hundreds of holes stays fast).
  const depthOf = (i: number) => items.slice(0, i).filter((o) => {
    fillAreaWorkSteps++;
    return boxContains(o.box, items[i].box) && loopInside(items[i].l, o.l);
  }).length;
  items.forEach((it, i) => {
    if (depthOf(i) % 2 === 0) {
      comps.push({ outer: it.l, holes: [], area: it.area, box: it.box });
    } else {
      // Hole of the smallest piece that contains it.
      let best: FillComponent | null = null;
      for (const c of comps) if (boxContains(c.box, it.box) && loopInside(it.l, c.outer) && (!best || c.area < best.area)) best = c;
      best?.holes.push(it.l);
    }
  });
  return comps;
}

/**
 * Group selected closed shapes into fill areas by containment: a shape inside another selected shape
 * becomes its hole (a tree circle inside the terrace), a shape inside a hole is filled again, and
 * shapes side by side are separate areas. A region with several pieces is split per piece; duplicate
 * outlines (a region and the kept original under it) count once, and a selected shape that is already a
 * hole of the region around it is not added twice. Existing hatches/gradients are ignored. The dialog's
 * live count and the commit both use this, so they always agree.
 */
export function groupSelectedFillAreas(ents: readonly CadEntity[]): Point2D[][][] {
  // 1. Pieces (outer + own holes) of every selected shape; duplicate outlines count once.
  let comps: FillComponent[] = [];
  const openEntities: CadEntity[] = [];
  const addLoops = (loops: Point2D[][]) => {
    for (const c of componentsOf(loops)) {
      const dup = comps.findIndex((o) => matchSampledCircles(o.outer, c.outer) ?? (sameBoxAndArea(o, c) && sameLoop(o.outer, c.outer)));
      const prior = comps[dup];
      if (!prior) comps.push(c);
      else if (matchSampledCircles(c.outer, prior.outer)
        ? preferCoincidentCirclePiece(c, prior)
        : c.holes.length > prior.holes.length) comps[dup] = c;
    }
  };
  for (const e of ents) {
    if (e.type === 'hatch' || e.type === 'gradient') continue;
    const loops = entityFillLoops(e);
    if (!loops) {
      if (e.type === 'line' || e.type === 'arc' || e.type === 'polyline' || e.type === 'spline' || e.type === 'ellipse') {
        openEntities.push(e);
      }
      continue;
    }
    addLoops(loops);
  }
  if (openEntities.length >= 2) {
    const { loops: looseLoops } = extractLooseClosedLoops(openEntities);
    for (const loop of looseLoops) addLoops([loop]);
  }
  const circles = ents.filter((e) => e.type === 'circle');
  comps = refineSampledFillBoundaries(comps.map((c) => c.holes.length > 0
    ? detailRetainedOuter(c, retainedCircle(circles, c.outer)) : c), circles);
  // 2. Pieces that overlap each other without nesting are one piece: the Boolean union of their complete
  //    areas (a hole covered by another selected shape is filled). This happens BEFORE nesting is worked
  //    out, so a cutout inside the overlap of two slabs is a hole of the joined slab.
  //    Only pieces with the same containers are joined: a cutout lying inside one slab and crossing the
  //    seam of the other stays a cutout (it is attached as a hole after the join).
  const parent = comps.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const pairs = overlapPairs(comps.map((c) => c.box));
  const inside = (i: number, o: number) =>
    comps[o].area > comps[i].area && boxContains(comps[o].box, comps[i].box) && loopInside(comps[i].outer, comps[o].outer);
  const containers = comps.map(() => [] as number[]);
  for (const [i, j] of pairs) {
    if (inside(i, j)) containers[i].push(j);
    else if (inside(j, i)) containers[j].push(i);
  }
  const context = containers.map((c) => c.sort((a, b) => a - b).join(','));
  let joined = false;
  for (const [i, j] of pairs) {
    if (containers[i].includes(j) || containers[j].includes(i) || context[i] !== context[j]) continue;
    if (polygonBooleanArea(booleanLoops2D([comps[i].outer], [comps[j].outer], 'intersect')) > 1e-9) {
      parent[find(j)] = find(i);
      joined = true;
    }
  }
  if (joined) {
    const clusters = new Map<number, FillComponent[]>();
    comps.forEach((c, i) => clusters.set(find(i), [...(clusters.get(find(i)) ?? []), c]));
    const next: FillComponent[] = [];
    for (const cl of clusters.values()) {
      if (cl.length === 1) {
        next.push(cl[0]);
        continue;
      }
      let acc: Point2D[][] = [cl[0].outer, ...cl[0].holes];
      for (let k = 1; k < cl.length; k++) acc = booleanLoops2D(acc, [cl[k].outer, ...cl[k].holes], 'union');
      next.push(...componentsOf(acc));
    }
    comps = next;
  }
  // 3. Nesting depth among pieces: even = filled area, odd = hole of the nearest even container.
  //    Every containment test is box-prefiltered (a plate with 900 selected holes stays fast).
  const containsPiece = (o: FillComponent, c: FillComponent) => o !== c && o.area > c.area && boxContains(o.box, c.box) && loopInside(c.outer, o.outer);
  // The pieces' own holes count too: a shape inside a region's cutout is an island (filled again), not a
  // second hole. A hole with the same outline as the shape is that shape (a kept cutter), not around it.
  // A cutout that is also a selected piece of its own (the kept cutter of a Keep-originals SUBTRACT)
  // is counted once, through that piece — otherwise an island inside it would sit one level too deep.
  const samePieceAs = (h: Point2D[], hb: LoopBox, o: FillComponent) => {
    const tol = Math.max(1e-9, Math.hypot(hb.x1 - hb.x0, hb.y1 - hb.y0) * 1e-6);
    return comps.some((m) => m !== o && (matchSampledCircles(h, m.outer)
      || (boxContains(m.box, hb, tol) && boxContains(hb, m.box, tol) && sameLoop(h, m.outer))));
  };
  const pieceHoles = comps
    .flatMap((o) => o.holes.map((h) => ({ o, h, box: loopBox(h) })))
    .filter((x) => !samePieceAs(x.h, x.box, x.o));
  const depth = comps.map(
    (c) =>
      comps.filter((o) => containsPiece(o, c)).length +
      pieceHoles.filter((x) => x.o !== c && boxContains(x.box, c.box) && !sameLoop(x.h, c.outer) && loopInside(c.outer, x.h)).length,
  );
  const areas = new Map<FillComponent, Point2D[][]>();
  comps.forEach((c, i) => {
    if (depth[i] % 2 === 0) areas.set(c, [c.outer, ...c.holes]);
  });
  comps.forEach((c, i) => {
    if (depth[i] % 2 === 0) return;
    let best: FillComponent | null = null;
    comps.forEach((o, j) => {
      // The innermost filled piece around it. Usually one level up; a shape inside a selected ring's
      // hole has the ring's hole (an island, not a piece) in between, so any shallower level counts.
      if (depth[j] % 2 === 0 && depth[j] < depth[i] && containsPiece(o, c) && (!best || o.area < best.area)) best = o;
    });
    if (!best) return;
    const host: FillComponent = best;
    // The cutter's own holes are islands inside the cutout (a selected ring cuts a ring, not a disk).
    // Already a hole of that piece (e.g. the kept cutter circle of a SUBTRACT): only its islands are new.
    if (!host.holes.some((h) => sameLoop(h, c.outer))) areas.get(host)!.push(c.outer);
    // (An island that is also its own selected piece is already filled once: not added twice.)
    for (const h of c.holes) {
      const hb = loopBox(h);
      const tol = Math.max(1e-9, Math.hypot(hb.x1 - hb.x0, hb.y1 - hb.y0) * 1e-6);
      if (!comps.some((o) => matchSampledCircles(h, o.outer)
        || (boxContains(o.box, hb, tol) && boxContains(hb, o.box, tol) && sameLoop(o.outer, h)))) areas.get(host)!.push(h);
    }
  });
  return [...areas.values()].map(normalizeFillLoops);
}

/** Keep edited cutouts inside their original pieces and retain their full source loops for later edits. */
export function clipEditedFill(
  previous: Point2D[][], updated: Point2D[][], boundary?: AssociativeFillBoundary,
): { loops: Point2D[][]; associativeBoundary: AssociativeFillBoundary | undefined } {
  if (previous.length < 2) return { loops: updated, associativeBoundary: undefined };
  const pieces = boundary?.pieces ?? componentsOf(previous).map((p) => ({
    outer: previous.indexOf(p.outer), holes: p.holes.map((h) => previous.indexOf(h)),
  }));
  if (pieces.every((p) => p.holes.every((h) => loopInside(updated[h], updated[p.outer])))) {
    return { loops: updated, associativeBoundary: undefined };
  }
  let fill: Point2D[][] = [];
  for (const piece of pieces) {
    let area = [updated[piece.outer]];
    for (const hole of piece.holes) area = booleanLoops2D(area, [updated[hole]], 'subtract');
    fill = fill.length ? booleanLoops2D(fill, area, 'union') : area;
  }
  return { loops: fill, associativeBoundary: { loops: updated, pieces } };
}

/** Filled pieces and holes of an even-odd loop set (for messages). */
export function describeFillLoops(loops: readonly Point2D[][]): { pieces: number; holes: number } {
  const comps = componentsOf(loops);
  return { pieces: comps.length, holes: comps.reduce((n, c) => n + c.holes.length, 0) };
}

type LoopBox = { x0: number; y0: number; x1: number; y1: number };

function boxContains(o: LoopBox, i: LoopBox, tol = fillBoundaryTolerance(Math.max(
  Math.abs(o.x0), Math.abs(o.y0), Math.abs(o.x1), Math.abs(o.y1),
  Math.abs(i.x0), Math.abs(i.y0), Math.abs(i.x1), Math.abs(i.y1),
))): boolean {
  return o.x0 <= i.x0 + tol && o.y0 <= i.y0 + tol && o.x1 >= i.x1 - tol && o.y1 >= i.y1 - tol;
}

function sameBoxAndArea(a: FillComponent, b: FillComponent): boolean {
  if (Math.abs(a.area - b.area) > Math.max(1e-6, a.area * 0.005)) return false;
  const tol = Math.max(1e-9, Math.hypot(a.box.x1 - a.box.x0, a.box.y1 - a.box.y0) * 1e-6);
  return Math.abs(a.box.x0 - b.box.x0) <= tol && Math.abs(a.box.y0 - b.box.y0) <= tol && Math.abs(a.box.x1 - b.box.x1) <= tol && Math.abs(a.box.y1 - b.box.y1) <= tol;
}

/** Index pairs whose boxes overlap (sweep along x: near-linear when few boxes overlap). */
function overlapPairs(boxes: readonly LoopBox[]): [number, number][] {
  const order = boxes.map((_, i) => i).sort((i, j) => boxes[i].x0 - boxes[j].x0);
  const pairs: [number, number][] = [];
  const active: number[] = [];
  for (const i of order) {
    let w = 0;
    for (let k = 0; k < active.length; k++) {
      const j = active[k];
      if (boxes[j].x1 < boxes[i].x0) continue;
      active[w++] = j;
      if (boxes[j].y0 <= boxes[i].y1 && boxes[i].y0 <= boxes[j].y1) pairs.push([Math.min(i, j), Math.max(i, j)]);
    }
    active.length = w;
    active.push(i);
  }
  return pairs;
}

/**
 * The area of a closed shape clicked on its edge, with the closed shapes inside it as holes (the same
 * islands a click inside would find). `near` (the click) picks the piece of a multi-piece region.
 */
export function fillAreaOfShape(doc: CadDocument, shape: CadEntity, near?: Point2D): Point2D[][] | null {
  const own = entityFillLoops(shape);
  if (!own) return null;
  // The piece that was clicked (nearest edge), not simply the largest piece of a multi-piece region.
  const piece = near ? regionComponentAt(own, near) : cachedComponents(own)[0];
  if (!piece) return null;
  let best = { shape, piece };
  if (near && readSampledCircle(piece.outer)) {
    // Both an original circle and a region edge can be the pick target for the same outline.
    for (const entity of doc.entities) {
      if (entity.type !== 'region' || entity.id === shape.id || !isEntityVisible(entity, doc)) continue;
      for (const regionPiece of cachedComponents(entity.loops)) {
        if (matchSampledCircles(regionPiece.outer, piece.outer) && preferCoincidentCirclePiece(regionPiece, best.piece)) {
          best = { shape: entity, piece: regionPiece };
        }
      }
    }
  }
  return fillAreaOfPiece(doc, best.shape, best.piece);
}

function fillAreaOfPiece(doc: CadDocument, shape: CadEntity, piece: FillComponent): Point2D[][] | null {
  // Same drawing, layers, island mode and piece → same answer (hover inside a region repeats this on
  // every move; the island scan below walks the whole drawing).
  const mode = doc.settings.hatchIslandMode ?? 'normal';
  let memo = shapeAreaCache.get(doc.entities);
  if (!memo || memo.layers !== doc.layers || memo.mode !== mode) {
    memo = { layers: doc.layers, mode, byPiece: new WeakMap() };
    shapeAreaCache.set(doc.entities, memo);
  }
  if (memo.byPiece.has(piece)) return memo.byPiece.get(piece)!;
  const result = shapeArea(doc, shape, piece);
  memo.byPiece.set(piece, result);
  return result;
}

const shapeAreaCache = new WeakMap<
  readonly CadEntity[],
  { layers: CadDocument['layers']; mode: string; byPiece: WeakMap<FillComponent, Point2D[][] | null> }
>();

function shapeArea(doc: CadDocument, shape: CadEntity, piece: FillComponent): Point2D[][] | null {
  const outer = piece.outer;
  const source = shape.type === 'circle' ? shape : retainedCircle(doc.entities, outer, doc);
  // Island mode "Ignore": other shapes inside are filled over, but a region's own holes stay (they are
  // part of the shape, not islands) — same as a click inside.
  if ((doc.settings.hatchIslandMode ?? 'normal') === 'ignore') {
    const detailed = detailRetainedOuter(piece, source);
    return [detailed.outer, ...detailed.holes];
  }
  const outerBox = piece.box;
  const outerArea = Math.abs(polygonArea(outer));
  const outerCircle = readSampledCircle(outer);
  const cutouts = piece.holes.flatMap((loop) => {
    const circle = readSampledCircle(loop);
    return circle && !retainedCircle(doc.entities, loop, doc) ? [{ loop, circle, box: loopBox(loop) }] : [];
  });
  // Only the pieces (outline + own holes) that lie inside count as islands: piece 2 of a multi-piece
  // region can lie inside while piece 1 straddles the outline, and a region's hole is never an island.
  const inner: CadEntity[] = [];
  for (const e of doc.entities) {
    if (e.id === shape.id || e.type === 'insert' || e.type === 'hatch' || e.type === 'gradient') continue;
    if (!isEntityVisible(e, doc)) continue;
    const l = entityFillLoops(e);
    if (!l) continue;
    const comps = cachedComponents(l);
    const ok = comps.filter((c) => {
      const circle = outerCircle || cutouts.length ? readSampledCircle(c.outer) : null;
      const circleEnclosed = outerCircle && circle && circleContains(outerCircle, circle)
        && (source !== undefined || legacyRingNest(outerCircle, outer, circle, c.outer));
      const enclosed = circleEnclosed || boxContains(outerBox, c.box) && c.area < outerArea && loopInside(c.outer, outer);
      if (!enclosed || !circle) return enclosed;
      // An outline crossing an explicit cutout is not an island of that region in a point pick.
      return !cutouts.some((h) => h.box.x0 <= c.box.x1 && c.box.x0 <= h.box.x1
        && h.box.y0 <= c.box.y1 && c.box.y0 <= h.box.y1 && loopsCross(h.loop, c.outer) === 'cross'
        && !legacyRingNest(h.circle, h.loop, circle, c.outer));
    });
    if (ok.length === 0) continue;
    if (ok.length === comps.length) inner.push(e);
    else ok.forEach((c, k) => inner.push({ ...e, id: `${e.id}#${k}`, type: 'region', loops: [c.outer, ...c.holes] } as CadEntity));
  }
  // The clicked area plus everything nested in it (islands inside holes are filled again), exactly as a
  // click inside would fill it.
  const all = groupSelectedFillAreas(source && source !== shape ? [shape, source, ...inner] : [shape, ...inner]);
  const own2 = all.find((a) => sameLoop(a[0], outer));
  if (!own2) return null;
  // Island mode "Outer" fills only the outer band (like a click inside); "Normal" refills islands in holes.
  if ((doc.settings.hatchIslandMode ?? 'normal') === 'outer') return own2;
  const nested = all.filter((a) => a !== own2 && loopInside(a[0], own2[0]));
  return nested.length ? normalizeFillLoops([...own2, ...nested.flat()]) : own2;
}

/** How many of the selected shapes became holes of the fill areas (for the dialog's note). */
export function countSelectedHoles(ents: readonly CadEntity[], areas: readonly Point2D[][][]): number {
  // Boxes once; a selected piece is compared only with holes whose box holds its box, and the Boolean
  // check runs only when no hole has the same outline (i.e. for cutouts merged into one hole).
  const holes = areas.flatMap((a) => a.slice(1)).map((h) => ({ h, box: loopBox(h) }));
  const outers = areas.map((a) => ({ l: a[0], box: loopBox(a[0]) }));
  let n = 0;
  for (const e of ents) {
    const loops = entityFillLoops(e);
    if (!loops) continue;
    const hit = componentsOf(loops).some((c) => {
      const tol = Math.max(1e-9, Math.hypot(c.box.x1 - c.box.x0, c.box.y1 - c.box.y0) * 1e-6);
      // An island inside a hole is its own filled area, not a hole.
      if (outers.some((o) => matchSampledCircles(o.l, c.outer)
        || (boxContains(o.box, c.box, tol) && boxContains(c.box, o.box, tol) && sameLoop(o.l, c.outer)))) return false;
      if (holes.some((x) => matchSampledCircles(x.h, c.outer))) return true;
      const around = holes.filter((x) => {
        fillAreaWorkSteps++;
        return boxContains(x.box, c.box, tol);
      });
      if (around.some((x) => sameLoop(x.h, c.outer))) return true;
      return around.some((x) => {
        fillAreaWorkSteps += c.outer.length + x.h.length;
        return polygonBooleanArea(booleanLoops2D([c.outer], [x.h], 'intersect')) >= 0.99 * c.area;
      });
    });
    if (hit) n++;
  }
  return n;
}

/**
 * Clean up fill loops before an even-odd fill: identical outlines count once (two copies of a cutout
 * would otherwise cancel each other), and loops at the same nesting depth that overlap are merged —
 * overlapping cutouts into one hole, overlapping filled pieces into one piece (otherwise their overlap
 * would flip to empty or be filled again). Nested islands stay as they are.
 * Returns the same array when nothing needed changing (callers cache by identity).
 */
export function normalizeFillLoops(loops: Point2D[][]): Point2D[][] {
  const n = loops.length;
  if (n < 2) return loops;
  // Area and box once per loop; every pair test below is box-prefiltered, so a plate with hundreds of
  // separate holes stays near-linear (no pair of hole boxes overlaps → nothing else is computed).
  const area = loops.map((l) => Math.abs(polygonArea(l)));
  const box = loops.map(loopBox);
  const order = loops.map((_, i) => i).sort((i, j) => box[i].x0 - box[j].x0);
  const pairs: [number, number][] = [];
  const active: number[] = [];
  for (const i of order) {
    let w = 0;
    for (let k = 0; k < active.length; k++) {
      const j = active[k];
      if (box[j].x1 < box[i].x0) continue;
      active[w++] = j;
      if (box[j].y0 <= box[i].y1 && box[i].y0 <= box[j].y1) pairs.push([Math.min(i, j), Math.max(i, j)]);
    }
    active.length = w;
    active.push(i);
  }
  const contains = (o: number, i: number) => boxContains(box[o], box[i]);
  // 1. Identical outlines count once.
  const dropped = new Set<number>();
  for (const [i, j] of pairs) {
    if (dropped.has(i) || dropped.has(j)) continue;
    if (Math.abs(area[i] - area[j]) <= Math.max(1e-6, area[i] * 0.01) && sameLoop(loops[i], loops[j])) dropped.add(j);
  }
  // 2. Partly overlapping cutouts at the same nesting depth merge into one hole.
  const depthCache = new Map<number, number>();
  const depth = (i: number): number => {
    let d = depthCache.get(i);
    if (d === undefined) {
      d = 0;
      for (let o = 0; o < n; o++) {
        if (o !== i && !dropped.has(o) && area[o] > area[i] && contains(o, i) && loopInside(loops[i], loops[o])) d++;
      }
      depthCache.set(i, d);
    }
    return d;
  };
  const parent = loops.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  let merged = false;
  for (const [i, j] of pairs) {
    if (dropped.has(i) || dropped.has(j)) continue;
    // A loop whose box holds the other's box may simply contain it (outer ↔ hole, hole ↔ island).
    const big = area[i] >= area[j] ? i : j;
    const small = big === i ? j : i;
    if (contains(big, small) && loopInside(loops[small], loops[big])) continue;
    // Same nesting depth: overlapping holes merge into one hole, overlapping filled pieces into one piece.
    if (depth(i) !== depth(j)) continue;
    const overlap = polygonBooleanArea(booleanLoops2D([loops[i]], [loops[j]], 'intersect'));
    if (overlap > 1e-9 * Math.max(1, Math.min(area[i], area[j]))) {
      parent[find(j)] = find(i);
      merged = true;
    }
  }
  if (!merged) return dropped.size === 0 ? loops : loops.filter((_, i) => !dropped.has(i));
  const groups = new Map<number, Point2D[][]>();
  loops.forEach((l, i) => {
    if (dropped.has(i)) return;
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), l]);
  });
  const out: Point2D[][] = [];
  for (const g of groups.values()) {
    if (g.length === 1) {
      out.push(g[0]);
      continue;
    }
    let acc: Point2D[][] = [g[0]];
    for (let k = 1; k < g.length; k++) acc = booleanLoops2D(acc, [g[k]], 'union');
    out.push(...acc);
  }
  // Keep the outer outline first.
  out.sort((x, y) => Math.abs(polygonArea(y)) - Math.abs(polygonArea(x)));
  return out;
}

// ---------------------------------------------------------------------------
// Hover preview cache: the outline of the area a click would fill.
// Re-detecting on every mouse move is expensive on large drawings, so the last hit is
// reused while the cursor stays inside it, and misses are throttled.
// ---------------------------------------------------------------------------

interface HoverCache {
  doc: CadDocument | null;
  loops: Point2D[][] | null;
  at: number;
  /** Duration of the last detection (ms): fast drawings are never throttled. */
  cost: number;
  /** Entity list on which one detection exceeded HOVER_GIVE_UP_MS (hover off until it changes). */
  slowEntities: readonly CadEntity[] | null;
  /** Entity list whose last detection was slow (the second slow one in a row switches hover off). */
  slowOnce: readonly CadEntity[] | null;
  slowLayers: CadDocument['layers'] | null;
}
const hoverCache: HoverCache = { doc: null, loops: null, at: -Infinity, cost: 0, slowEntities: null, slowOnce: null, slowLayers: null };
/** Above this many entities the hover outline is skipped (a click still detects the area). */
export const FILL_HOVER_MAX_ENTITIES = 4000;
const HOVER_THROTTLE_MS = 90;
const HOVER_SLOW_MS = 6;
const HOVER_GIVE_UP_MS = 100;
/** Above this many overlapping boundary pairs the hover outline is skipped before tracing (dense grids). */
export const HOVER_MAX_CROSSINGS = 12000; // ≈ 60 ms of tracing (measured ~5 ms per 1000 pairs)

/**
 * Loops of the area under the cursor for the live hover outline, or null — the same area a click fills
 * (same island mode, regions, SuperHatch items ignored). Detection runs on every move while it is cheap;
 * when it gets slow (big drawings) the last result is reused for at most 90 ms, and above 4000 entities
 * the outline is skipped.
 */
export function hoverFillArea(doc: CadDocument, cursor: Point2D): Point2D[][] | null {
  if (doc.entities.length > FILL_HOVER_MAX_ENTITIES) return null;
  // One detection took too long on this geometry (dense crossing lines): hover is switched off until the
  // drawing changes, so the mouse never freezes; a click still detects the area.
  if (hoverCache.slowEntities === doc.entities && hoverCache.slowLayers === doc.layers) return null;
  // Dense crossing geometry: skip before tracing (cheap sweep, cached per drawing version).
  if (boundaryCrossingEstimate(boundaryView(doc)) > HOVER_MAX_CROSSINGS) return null;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (hoverCache.doc === doc && hoverCache.cost > HOVER_SLOW_MS && now - hoverCache.at < HOVER_THROTTLE_MS) {
    return hoverCache.loops && pointInLoops(cursor, hoverCache.loops) ? hoverCache.loops : null;
  }
  const view = boundaryView(doc);
  const islandMode = doc.settings.hatchIslandMode ?? 'normal';
  const gapTol = doc.settings.hatchGapTolerance ?? 0;
  let filtered: Point2D[][] | null;
  if (gapTol > 0) {
    // Same gap bridging as the click (it traces normally first and only bridges on a miss).
    filtered = detectEnclosedLoopsWithGapTol(view, cursor, gapTol, islandMode).loops;
  } else {
    const traced = detectEnclosedLoops(view, cursor);
    filtered = traced && traced.length > 0 ? filterHatchLoopsByIslandMode(traced, islandMode) : null;
  }
  const region = withRegion(view, cursor, filtered);
  const picked = withCircularShape(view, cursor, region, region !== filtered);
  let loops = picked ? normalizeFillLoops(picked) : null;
  // Same area as last time → same array, so per-area caches (SuperHatch layout, outline) keep hitting
  // while the cursor moves inside it, also across edits that do not touch it.
  if (loops && hoverCache.loops && sameLoops(loops, hoverCache.loops)) loops = hoverCache.loops;
  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  hoverCache.doc = doc;
  hoverCache.loops = loops && loops.length > 0 ? loops : null;
  hoverCache.at = end;
  hoverCache.cost = end - now;
  // Two slow detections in a row on the same geometry (one GC pause or a cold first call is not enough).
  if (hoverCache.cost > HOVER_GIVE_UP_MS) {
    if (hoverCache.slowOnce === doc.entities) {
      hoverCache.slowEntities = doc.entities;
      hoverCache.slowLayers = doc.layers;
      hoverCache.loops = null;
    } else {
      hoverCache.slowOnce = doc.entities;
    }
  } else {
    hoverCache.slowOnce = null;
  }
  return hoverCache.loops;
}

function sameLoops(a: readonly Point2D[][], b: readonly Point2D[][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const la = a[i];
    const lb = b[i];
    if (la.length !== lb.length) return false;
    for (let j = 0; j < la.length; j++) if (la[j].x !== lb[j].x || la[j].y !== lb[j].y) return false;
  }
  return true;
}

const crossingCache = new WeakMap<readonly CadEntity[], { layers: CadDocument['layers']; pairs: number }>();
/**
 * Rough cost of tracing: how many pairs of boundary candidates have overlapping bounding boxes (each pair
 * is a possible intersection the trace must resolve). Counting stops at `limit`; cached per entity list.
 */
export function boundaryCrossingEstimate(doc: CadDocument, limit = HOVER_MAX_CROSSINGS + 1): number {
  // Keyed by entity list AND layer table: hiding or thawing a dense layer changes the estimate.
  const hit = crossingCache.get(doc.entities);
  if (hit && hit.layers === doc.layers) return hit.pairs;
  const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const e of doc.entities) {
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'hatch' || e.type === 'gradient' || e.type === 'insert') continue;
    if (!isEntityVisible(e, doc)) continue;
    if (e.type === 'polyline' && e.vertices.length > 2) {
      // One box per segment: a single polyline zig-zagging across the drawing is many boundaries.
      const vs = e.vertices;
      const segs = e.closed ? vs.length : vs.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = vs[i];
        const c = vs[(i + 1) % vs.length];
        boxes.push({ x0: Math.min(a.x, c.x), y0: Math.min(a.y, c.y), x1: Math.max(a.x, c.x), y1: Math.max(a.y, c.y) });
      }
      continue;
    }
    const b = entityBBox(e, doc);
    if (!Number.isFinite(b.minX)) continue;
    boxes.push({ x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY });
  }
  boxes.sort((a, b) => a.x0 - b.x0);
  let pairs = 0;
  const active: typeof boxes = [];
  outer: for (const b of boxes) {
    let w = 0;
    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      if (a.x1 < b.x0) continue; // left behind the sweep line
      active[w++] = a;
      if (a.y0 <= b.y1 && b.y0 <= a.y1 && ++pairs >= limit) break outer;
    }
    active.length = w;
    active.push(b);
  }
  crossingCache.set(doc.entities, { layers: doc.layers, pairs });
  return pairs;
}

/** Test helper: forget the cached hover area. */
export function resetFillAreaHoverCache(): void {
  hoverCache.doc = null;
  hoverCache.loops = null;
  hoverCache.at = -Infinity;
  hoverCache.cost = 0;
  hoverCache.slowEntities = null;
  hoverCache.slowOnce = null;
  hoverCache.slowLayers = null;
}

/** Layer for new fills: the current layer, but never layer 0 (fills then go to "HATCH"). */
export function fillTargetLayer(doc: CadDocument): { layer: string; createLayer: boolean } {
  const cur = doc.currentLayer || '0';
  if (cur !== '0') return { layer: cur, createLayer: false };
  const existing = doc.layers.find((l) => l.name.toUpperCase() === 'HATCH');
  return existing ? { layer: existing.name, createLayer: false } : { layer: 'HATCH', createLayer: true };
}

/** Add `name` as a new layer cloned from layer 0 when it does not exist yet. */
export function ensureLayer(doc: CadDocument, name: string, color = '#22c55e'): CadDocument {
  if (doc.layers.some((l) => l.name.toUpperCase() === name.toUpperCase())) return doc;
  const base = doc.layers.find((l) => l.name === '0') ?? doc.layers[0];
  const layer: Layer = base
    ? { ...base, name, color, locked: false, frozen: false, visible: true, handle: undefined, description: undefined }
    : { name, color, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true };
  return { ...doc, layers: [...doc.layers, layer] };
}
