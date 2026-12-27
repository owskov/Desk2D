/**
 * Shared inquiry & MEASUREGEOM engine helpers.
 * Single source of truth used by MEASUREGEOM, DIST, and AREA so distance, radius,
 * angle, and area calculations behave identically across Model Space, rotated UCS,
 * blocks (inserts), and Paper Space viewports.
 */
import {
  RAD2DEG,
  dist,
  normalizeAngle,
  polygonArea,
  intersectInfiniteLines,
  bulgeToArc,
  type Point2D,
} from '@geom/index';
import {
  closedEntityMeasure,
  detectEnclosedLoops,
  exactLoopMeasure,
  exactLoopsNetArea,
  fillLoopsPerimeter,
  getEntityMetrics,
  isEntityVisible,
  pickBestEntity,
  resolveInsertEntities,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
} from '@core/index';
import { pickCurveTarget } from '@parametric/index';
import { closestPolylineEdgeIndices } from '../libs/parametric/inference';
import { polylineSegmentBulge, polylineSegmentEnd } from '../libs/parametric/bulgeSegment';
import type { ActiveCommandState, CommandActionResult, CommandOptionChip } from './commandRunner';

export function safeMeasurePrecision(doc: CadDocument): number {
  const p = doc.settings.precision;
  return Number.isFinite(p) ? Math.max(0, Math.min(10, Math.round(p))) : 2;
}

export function fmtMeasureNum(value: number, prec: number): string {
  const clean = Math.abs(value) < 0.5 * Math.pow(10, -prec) ? 0 : value;
  return clean.toFixed(prec);
}

export interface DistanceMeasurement {
  distance: number;
  dx: number;
  dy: number;
  angleDeg: number;
  inUcs: boolean;
}

/**
 * Compute distance, UCS-aware dX/dY, and UCS-aware angle between two world points.
 * Shared by DIST and MEASUREGEOM (Distance).
 */
export function computeDistanceMeasurement(
  p1: Point2D,
  p2: Point2D,
  doc: CadDocument,
): DistanceMeasurement {
  const wdx = p2.x - p1.x;
  const wdy = p2.y - p1.y;
  const distance = Math.hypot(wdx, wdy);
  const rot = doc.ucs?.rotation ?? 0;
  const inUcs = Math.abs(rot) > 1e-9;
  let dx = wdx;
  let dy = wdy;
  if (inUcs) {
    const c = Math.cos(-rot);
    const s = Math.sin(-rot);
    dx = wdx * c - wdy * s;
    dy = wdx * s + wdy * c;
  }
  let angleDeg = normalizeAngle(Math.atan2(dy, dx)) * RAD2DEG;
  if (Math.abs(angleDeg - 360) < 1e-7) angleDeg = 0;
  return { distance, dx, dy, angleDeg, inUcs };
}

export function formatDistanceLog(prefix: 'DIST' | 'MEASUREGEOM (Distance)', p1: Point2D, p2: Point2D, doc: CadDocument): string {
  const prec = safeMeasurePrecision(doc);
  const m = computeDistanceMeasurement(p1, p2, doc);
  const unit = doc.settings.units;
  return `${prefix}: Distance = ${fmtMeasureNum(m.distance, prec)} ${unit} | Angle = ${fmtMeasureNum(m.angleDeg, prec)}° | dX = ${fmtMeasureNum(m.dx, prec)} | dY = ${fmtMeasureNum(m.dy, prec)}`;
}

export interface ClosedObjectAreaResult {
  kind: 'ok';
  area: number;
  perimeter: number;
  isRegion: boolean;
  loopCount: number;
}

export type ObjectAreaPick = ClosedObjectAreaResult | { kind: 'notClosed' } | { kind: 'none' };

function measureSingleClosedEntity(hit: CadEntity, doc: CadDocument): ClosedObjectAreaResult | null {
  if ((hit.type === 'region' || hit.type === 'hatch' || hit.type === 'gradient') && hit.loops.length > 0) {
    const area = getEntityMetrics(hit, doc).area ?? 0;
    const perimeter = fillLoopsPerimeter(hit);
    return { kind: 'ok', area, perimeter, isRegion: hit.type === 'region', loopCount: hit.loops.length };
  }
  const exact = closedEntityMeasure(hit);
  if (!exact) return null;
  return { kind: 'ok', area: Math.abs(exact.signedArea), perimeter: exact.length, isRegion: false, loopCount: 1 };
}

/**
 * Pick a closed object (circle, closed polyline, ellipse, spline, region, hatch, gradient, wipeout),
 * including closed geometry inside block inserts. Shared by AREA (Object) and MEASUREGEOM (Area -> Object).
 */
export function measureClosedObjectAt(doc: CadDocument, worldPt: Point2D, pickTol: number): ObjectAreaPick {
  const hit = pickBestEntity(doc, worldPt, pickTol);
  if (!hit) return { kind: 'none' };
  if (hit.type === 'insert') {
    const children = resolveInsertEntities(hit as InsertEntity, doc).filter((c) => c.visible !== false);
    const subDoc = { ...doc, entities: children };
    const closedChild = pickBestEntity(subDoc, worldPt, pickTol, (c) => measureSingleClosedEntity(c, doc) !== null);
    if (closedChild) {
      const m = measureSingleClosedEntity(closedChild, doc);
      if (m) return m;
    }
    const anyChild = pickBestEntity(subDoc, worldPt, pickTol);
    return anyChild ? { kind: 'notClosed' } : { kind: 'none' };
  }
  const direct = measureSingleClosedEntity(hit, doc);
  return direct ?? { kind: 'notClosed' };
}

export function measurePolygonPoints(points: readonly Point2D[]): { area: number; perimeter: number } {
  const area = polygonArea(points as Point2D[]);
  let perimeter = 0;
  for (let i = 0; i < points.length; i++) {
    perimeter += dist(points[i], points[(i + 1) % points.length]);
  }
  return { area, perimeter };
}

export function formatAreaLog(
  prefix: 'AREA' | 'AREA (Object)' | 'MEASUREGEOM (Area)' | 'MEASUREGEOM (Quick)',
  area: number,
  perimeter: number,
  doc: CadDocument,
  regionLoops?: number,
): string {
  const prec = safeMeasurePrecision(doc);
  const unit = doc.settings.units;
  if (prefix === 'AREA (Object)' && regionLoops !== undefined) {
    return `AREA (Region, ${regionLoops} boundary loop(s)): Area = ${fmtMeasureNum(area, prec)} ${unit}² | Perimeter = ${fmtMeasureNum(perimeter, prec)} ${unit}`;
  }
  return `${prefix}: Area = ${fmtMeasureNum(area, prec)} ${unit}² | Perimeter = ${fmtMeasureNum(perimeter, prec)} ${unit}`;
}

export type AnglePickTarget =
  | { kind: 'arc'; angleDeg: number }
  | { kind: 'line'; p1: Point2D; p2: Point2D; click: Point2D }
  | { kind: 'none' };

const isLineLike = (e: CadEntity): boolean =>
  e.type === 'line' || e.type === 'polyline' || e.type === 'xline' || e.type === 'ray';

function extractLineFromEntity(e: CadEntity, worldPt: Point2D): { p1: Point2D; p2: Point2D } | null {
  if (e.type === 'line') {
    if (dist(e.p1, e.p2) < 1e-9) return null;
    return { p1: e.p1, p2: e.p2 };
  }
  if (e.type === 'xline' || e.type === 'ray') {
    const len = Math.hypot(e.dir.x, e.dir.y);
    if (len < 1e-9) return null;
    return { p1: e.origin, p2: { x: e.origin.x + e.dir.x / len, y: e.origin.y + e.dir.y / len } };
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = closestPolylineEdgeIndices(e, worldPt);
    if (!pair) return null;
    const s = pair[0];
    const bulge = polylineSegmentBulge(e, s);
    if (Math.abs(bulge) > 1e-9) return null;
    const p1 = e.vertices[s];
    const p2 = e.vertices[polylineSegmentEnd(e, s)];
    if (dist(p1, p2) < 1e-9) return null;
    return { p1: { x: p1.x, y: p1.y }, p2: { x: p2.x, y: p2.y } };
  }
  return null;
}

function arcSweepDeg(e: CadEntity, worldPt: Point2D): number | null {
  if (e.type === 'arc') {
    const sweep = e.clockwise
      ? normalizeAngle(e.startAngle - e.endAngle)
      : normalizeAngle(e.endAngle - e.startAngle);
    return (sweep < 1e-9 ? Math.PI * 2 : sweep) * RAD2DEG;
  }
  if (e.type === 'polyline' && e.vertices.length >= 2) {
    const pair = closestPolylineEdgeIndices(e, worldPt);
    if (!pair) return null;
    const s = pair[0];
    const bulge = polylineSegmentBulge(e, s);
    if (Math.abs(bulge) <= 1e-9) return null;
    const p = e.vertices[s];
    const q = e.vertices[polylineSegmentEnd(e, s)];
    const arc = bulgeToArc(p, q, bulge);
    if (!arc) return null;
    const sweep = arc.clockwise
      ? normalizeAngle(arc.startAngle - arc.endAngle)
      : normalizeAngle(arc.endAngle - arc.startAngle);
    return sweep * RAD2DEG;
  }
  return null;
}

/** Pick a line, straight polyline edge, or arc (including inside block inserts) for MEASUREGEOM Angle. */
export function pickAngleTarget(doc: CadDocument, worldPt: Point2D, pickTol: number): AnglePickTarget {
  const hit = pickBestEntity(
    doc,
    worldPt,
    pickTol,
    (e) => (isLineLike(e) || e.type === 'arc' || e.type === 'insert') && isEntityVisible(e, doc),
  );
  if (!hit) return { kind: 'none' };
  const target: CadEntity | null =
    hit.type === 'insert'
      ? pickBestEntity(
          { ...doc, entities: resolveInsertEntities(hit as InsertEntity, doc).filter((c) => c.visible !== false) },
          worldPt,
          pickTol,
          (e) => isLineLike(e) || e.type === 'arc',
        )
      : hit;
  if (!target) return { kind: 'none' };
  const sweep = arcSweepDeg(target, worldPt);
  if (sweep !== null) return { kind: 'arc', angleDeg: sweep };
  const seg = extractLineFromEntity(target, worldPt);
  if (seg) return { kind: 'line', p1: seg.p1, p2: seg.p2, click: worldPt };
  return { kind: 'none' };
}

export function measureRayAngleDeg(vertex: Point2D, p1: Point2D, p2: Point2D): number | null {
  const d1 = dist(vertex, p1);
  const d2 = dist(vertex, p2);
  if (d1 < 1e-9 || d2 < 1e-9) return null;
  const u1x = (p1.x - vertex.x) / d1;
  const u1y = (p1.y - vertex.y) / d1;
  const u2x = (p2.x - vertex.x) / d2;
  const u2y = (p2.y - vertex.y) / d2;
  const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
  return Math.acos(dot) * RAD2DEG;
}

function rayDirFromIntersection(inter: Point2D, p1: Point2D, p2: Point2D, click: Point2D): Point2D {
  const lx = p2.x - p1.x;
  const ly = p2.y - p1.y;
  const lLen = Math.hypot(lx, ly) || 1;
  const ux = lx / lLen;
  const uy = ly / lLen;
  // Project click onto the infinite line and take the ray away from the intersection toward the clicked side.
  const proj = (click.x - inter.x) * ux + (click.y - inter.y) * uy;
  if (Math.abs(proj) > 1e-6) {
    return proj >= 0 ? { x: ux, y: uy } : { x: -ux, y: -uy };
  }
  // Fallback when click lands right on the intersection: point toward the further segment endpoint.
  const d1 = dist(inter, p1);
  const d2 = dist(inter, p2);
  const far = d2 >= d1 ? p2 : p1;
  const fLen = Math.hypot(far.x - inter.x, far.y - inter.y) || 1;
  return { x: (far.x - inter.x) / fLen, y: (far.y - inter.y) / fLen };
}

export function measureLinePairAngleDeg(
  l1: { p1: Point2D; p2: Point2D; click: Point2D },
  l2: { p1: Point2D; p2: Point2D; click: Point2D },
): { parallel: boolean; angleDeg: number } {
  const inter = intersectInfiniteLines(l1.p1, l1.p2, l2.p1, l2.p2);
  if (!inter) return { parallel: true, angleDeg: 0 };
  const u1 = rayDirFromIntersection(inter.point, l1.p1, l1.p2, l1.click);
  const u2 = rayDirFromIntersection(inter.point, l2.p1, l2.p2, l2.click);
  const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
  return { parallel: false, angleDeg: Math.acos(dot) * RAD2DEG };
}

// ---------- MEASUREGEOM STATE MACHINE ----------

export type MeasureGeomMode = 'QUICK' | 'DIST' | 'RADIUS' | 'ANGLE' | 'ANGLE_VERTEX' | 'AREA' | 'AREA_OBJ';

export function isMeasureGeomObjectPick(state: ActiveCommandState): boolean {
  if (state.name !== 'MEASUREGEOM') return false;
  return state.mode === 'RADIUS' || state.mode === 'ANGLE' || state.mode === 'AREA_OBJ';
}

function baseModeChips(mode: MeasureGeomMode): CommandOptionChip[] {
  return [
    { label: 'Distance', labelDa: 'Afstand', keyword: 'D', pressed: mode === 'DIST' },
    { label: 'Radius', labelDa: 'Radius', keyword: 'R', pressed: mode === 'RADIUS' },
    { label: 'Angle', labelDa: 'Vinkel', keyword: 'A', pressed: mode === 'ANGLE' || mode === 'ANGLE_VERTEX' },
    { label: 'Area', labelDa: 'Areal', keyword: 'AR', pressed: mode === 'AREA' || mode === 'AREA_OBJ' },
    { label: 'Quick', labelDa: 'Hurtig', keyword: 'Q', pressed: mode === 'QUICK' },
    { label: 'Exit', labelDa: 'Afslut', keyword: 'X' },
  ];
}

export function createMeasureGeomState(mode: MeasureGeomMode = 'QUICK'): ActiveCommandState {
  switch (mode) {
    case 'QUICK':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'QUICK',
        prompt: 'MEASUREGEOM (Quick) Hover over geometry or click inside area [Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: baseModeChips('QUICK'),
        points: [],
        basePoint: null,
      };
    case 'DIST':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'DIST',
        prompt: 'MEASUREGEOM (Distance) Specify first point or [Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: baseModeChips('DIST'),
        points: [],
        basePoint: null,
      };
    case 'RADIUS':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'RADIUS',
        prompt: 'MEASUREGEOM (Radius) Select circle, arc or curved segment or [Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: baseModeChips('RADIUS'),
        points: [],
        basePoint: null,
      };
    case 'ANGLE':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'ANGLE',
        prompt: 'MEASUREGEOM (Angle) Select line or arc or [Vertex/Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: [{ label: 'Vertex', labelDa: 'Hjørne', keyword: 'V' }, ...baseModeChips('ANGLE')],
        points: [],
        clickPoints: [],
        basePoint: null,
      };
    case 'ANGLE_VERTEX':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'ANGLE_VERTEX',
        prompt: 'MEASUREGEOM (Angle) Specify angle vertex or [Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: [{ label: 'Vertex', labelDa: 'Hjørne', keyword: 'V', pressed: true }, ...baseModeChips('ANGLE_VERTEX')],
        points: [],
        basePoint: null,
      };
    case 'AREA':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'AREA',
        prompt: 'MEASUREGEOM (Area) Specify first corner point or [Object/Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: [{ label: 'Object', labelDa: 'Objekt', keyword: 'O' }, ...baseModeChips('AREA')],
        points: [],
        basePoint: null,
      };
    case 'AREA_OBJ':
      return {
        name: 'MEASUREGEOM',
        step: 0,
        mode: 'AREA_OBJ',
        prompt: 'MEASUREGEOM (Area) Select closed object or [Points/Distance/Radius/Angle/ARea/Quick/eXit]:',
        options: [
          { label: 'Object', labelDa: 'Objekt', keyword: 'O', pressed: true },
          { label: 'Points', labelDa: 'Punkter', keyword: 'P' },
          ...baseModeChips('AREA_OBJ'),
        ],
        points: [],
        basePoint: null,
      };
  }
}

function areaCornerOptions(count: number): CommandOptionChip[] {
  const extra: CommandOptionChip[] = [];
  if (count >= 3) extra.push({ label: 'Calculate', labelDa: 'Beregn', keyword: 'CALC' });
  if (count >= 1) extra.push({ label: 'Undo', labelDa: 'Fortryd', keyword: 'U' });
  extra.push({ label: 'Object', labelDa: 'Objekt', keyword: 'O' });
  return [...extra, ...baseModeChips('AREA')];
}

function parseModeSwitch(upper: string): MeasureGeomMode | 'EXIT' | null {
  if (upper === 'D' || upper === 'DI' || upper === 'DIST' || upper === 'DISTANCE') return 'DIST';
  if (upper === 'R' || upper === 'RAD' || upper === 'RADIUS') return 'RADIUS';
  if (upper === 'A' || upper === 'AN' || upper === 'ANG' || upper === 'ANGLE') return 'ANGLE';
  if (upper === 'AR' || upper === 'AREA') return 'AREA';
  if (upper === 'Q' || upper === 'QU' || upper === 'QUI' || upper === 'QUICK') return 'QUICK';
  if (upper === 'X' || upper === 'EX' || upper === 'EXIT' || upper === 'E') return 'EXIT';
  return null;
}

export function handleMeasureGeomPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult {
  const prec = safeMeasurePrecision(doc);
  const unit = doc.settings.units;
  const mode = (state.mode as MeasureGeomMode) || 'QUICK';

  if (mode === 'QUICK') {
    const sources: (CadEntity | null)[] = [];
    const loops = detectEnclosedLoops(doc, worldPt, sources);
    if (loops && loops.length > 0) {
      const area = exactLoopsNetArea(doc, loops, sources);
      let perim = 0;
      for (let i = 0; i < loops.length; i++) {
        perim += exactLoopMeasure(doc, loops[i], sources[i] ?? null, Boolean(sources[i])).length;
      }
      if (area > 1e-9) {
        return {
          nextState: state,
          logs: [formatAreaLog('MEASUREGEOM (Quick)', area, perim, doc)],
        };
      }
    }
    return { nextState: state };
  }

  if (mode === 'DIST') {
    if (state.points.length === 0) {
      return {
        nextState: {
          ...state,
          step: 1,
          points: [worldPt],
          basePoint: worldPt,
          prompt: 'MEASUREGEOM (Distance) Specify second point:',
          options: [{ label: 'Undo', labelDa: 'Fortryd', keyword: 'U' }, ...baseModeChips('DIST')],
        },
      };
    }
    const log = formatDistanceLog('MEASUREGEOM (Distance)', state.points[0], worldPt, doc);
    return {
      nextState: createMeasureGeomState('DIST'),
      logs: [log],
    };
  }

  if (mode === 'RADIUS') {
    const pick = pickCurveTarget(doc, worldPt, pickTol, { circle: true });
    if (pick.kind !== 'curve') {
      return {
        nextState: state,
        logs: [
          pick.kind === 'straight'
            ? 'MEASUREGEOM (Radius): That polyline segment is straight. Click a circle, arc or curved segment.'
            : 'MEASUREGEOM (Radius): Click a circle, arc or curved segment.',
        ],
      };
    }
    const r = pick.target.radius;
    const diam = r * 2;
    return {
      nextState: createMeasureGeomState('RADIUS'),
      logs: [`MEASUREGEOM (Radius): Radius = ${fmtMeasureNum(r, prec)} ${unit} | Diameter = ${fmtMeasureNum(diam, prec)} ${unit}`],
    };
  }

  if (mode === 'ANGLE') {
    const target = pickAngleTarget(doc, worldPt, pickTol);
    if (target.kind === 'none') {
      return {
        nextState: state,
        logs: ['MEASUREGEOM (Angle): Click a line, polyline segment or arc, or choose Vertex (V).'],
      };
    }
    if (target.kind === 'arc') {
      return {
        nextState: createMeasureGeomState('ANGLE'),
        logs: [`MEASUREGEOM (Angle): Angle = ${fmtMeasureNum(target.angleDeg, prec)}°`],
      };
    }
    if (state.points.length < 2) {
      return {
        nextState: {
          ...state,
          step: 1,
          points: [target.p1, target.p2],
          clickPoints: [target.click],
          basePoint: null,
          prompt: 'MEASUREGEOM (Angle) Select second line:',
          options: [{ label: 'Vertex', labelDa: 'Hjørne', keyword: 'V' }, ...baseModeChips('ANGLE')],
        },
      };
    }
    const res = measureLinePairAngleDeg(
      { p1: state.points[0], p2: state.points[1], click: state.clickPoints?.[0] ?? state.points[1] },
      { p1: target.p1, p2: target.p2, click: target.click },
    );
    return {
      nextState: createMeasureGeomState('ANGLE'),
      logs: [
        res.parallel
          ? `MEASUREGEOM (Angle): Lines are parallel (Angle = ${fmtMeasureNum(0, prec)}°).`
          : `MEASUREGEOM (Angle): Angle = ${fmtMeasureNum(res.angleDeg, prec)}°`,
      ],
    };
  }

  if (mode === 'ANGLE_VERTEX') {
    const pts = [...state.points, worldPt];
    if (pts.length === 1) {
      return {
        nextState: {
          ...state,
          step: 1,
          points: pts,
          basePoint: worldPt,
          prompt: 'MEASUREGEOM (Angle) Specify first angle endpoint:',
          options: [{ label: 'Undo', labelDa: 'Fortryd', keyword: 'U' }, ...baseModeChips('ANGLE_VERTEX')],
        },
      };
    }
    if (pts.length === 2) {
      return {
        nextState: {
          ...state,
          step: 2,
          points: pts,
          basePoint: pts[0],
          prompt: 'MEASUREGEOM (Angle) Specify second angle endpoint:',
          options: [{ label: 'Undo', labelDa: 'Fortryd', keyword: 'U' }, ...baseModeChips('ANGLE_VERTEX')],
        },
      };
    }
    const deg = measureRayAngleDeg(pts[0], pts[1], pts[2]);
    if (deg === null) {
      return {
        nextState: createMeasureGeomState('ANGLE_VERTEX'),
        logs: ['MEASUREGEOM (Angle): Pick two points distinct from the vertex.'],
      };
    }
    return {
      nextState: createMeasureGeomState('ANGLE_VERTEX'),
      logs: [`MEASUREGEOM (Angle): Angle = ${fmtMeasureNum(deg, prec)}°`],
    };
  }

  if (mode === 'AREA_OBJ') {
    const picked = measureClosedObjectAt(doc, worldPt, pickTol);
    if (picked.kind === 'none') {
      return { nextState: state, logs: ['AREA: Click a closed circle, polyline, ellipse, region or hatch.'] };
    }
    if (picked.kind === 'notClosed') {
      return { nextState: state, logs: ['AREA: Object is not a closed boundary.'] };
    }
    return {
      nextState: createMeasureGeomState('AREA_OBJ'),
      logs: [formatAreaLog('MEASUREGEOM (Area)', picked.area, picked.perimeter, doc)],
    };
  }

  // mode === 'AREA' (corner points)
  const pts = [...state.points, worldPt];
  return {
    nextState: {
      ...state,
      step: pts.length,
      points: pts,
      basePoint: worldPt,
      prompt:
        pts.length < 3
          ? `MEASUREGEOM (Area ${pts.length}/3) Pick at least three corners:`
          : `MEASUREGEOM (Area ${pts.length} pts) Specify next corner point (Enter to calculate):`,
      options: areaCornerOptions(pts.length),
    },
  };
}

export function handleMeasureGeomInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  parsedPoint: Point2D | null,
  pickTol: number,
): CommandActionResult {
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  const mode = (state.mode as MeasureGeomMode) || 'QUICK';

  // Empty Enter
  if (!trimmed) {
    if (mode === 'AREA' && state.points.length >= 3) {
      const { area, perimeter } = measurePolygonPoints(state.points);
      return {
        nextState: createMeasureGeomState('AREA'),
        logs: [formatAreaLog('MEASUREGEOM (Area)', area, perimeter, doc)],
      };
    }
    if (mode === 'AREA' && state.points.length > 0) {
      return { nextState: state, logs: ['AREA: Pick at least three corners before pressing Enter, or Esc to cancel.'] };
    }
    if (mode === 'ANGLE' && state.points.length === 0) {
      return { nextState: createMeasureGeomState('ANGLE_VERTEX') };
    }
    return { nextState: null, logs: ['MEASUREGEOM: Done.'] };
  }

  // Mode switches (AutoCAD LT letters: D, R, A, AR, Q, X) — always handled inside MEASUREGEOM!
  const sw = parseModeSwitch(upper);
  if (sw === 'EXIT') {
    return { nextState: null, logs: ['MEASUREGEOM: Done.'] };
  }
  if (sw !== null) {
    return { nextState: createMeasureGeomState(sw) };
  }

  // Submode-specific keywords
  if ((mode === 'ANGLE' || mode === 'ANGLE_VERTEX') && (upper === 'V' || upper === 'VERTEX')) {
    return { nextState: createMeasureGeomState('ANGLE_VERTEX') };
  }
  if ((mode === 'AREA' || mode === 'AREA_OBJ') && (upper === 'O' || upper === 'OBJECT')) {
    return { nextState: createMeasureGeomState('AREA_OBJ') };
  }
  if (mode === 'AREA_OBJ' && (upper === 'P' || upper === 'POINTS')) {
    return { nextState: createMeasureGeomState('AREA') };
  }
  if (mode === 'AREA' && upper === 'CALC' && state.points.length >= 3) {
    const { area, perimeter } = measurePolygonPoints(state.points);
    return {
      nextState: createMeasureGeomState('AREA'),
      logs: [formatAreaLog('MEASUREGEOM (Area)', area, perimeter, doc)],
    };
  }
  if (upper === 'U' || upper === 'UNDO') {
    if (mode === 'DIST' && state.points.length > 0) {
      return { nextState: createMeasureGeomState('DIST') };
    }
    if (mode === 'ANGLE_VERTEX' && state.points.length > 0) {
      const pts = state.points.slice(0, -1);
      if (pts.length === 0) return { nextState: createMeasureGeomState('ANGLE_VERTEX') };
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: pts[0],
          prompt: 'MEASUREGEOM (Angle) Specify first angle endpoint:',
        },
      };
    }
    if (mode === 'AREA' && state.points.length > 0) {
      const pts = state.points.slice(0, -1);
      if (pts.length === 0) return { nextState: createMeasureGeomState('AREA') };
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: pts[pts.length - 1],
          prompt:
            pts.length < 3
              ? `MEASUREGEOM (Area ${pts.length}/3) Pick at least three corners:`
              : `MEASUREGEOM (Area ${pts.length} pts) Specify next corner point (Enter to calculate):`,
          options: areaCornerOptions(pts.length),
        },
      };
    }
  }

  // Typed coordinate input (e.g. "100,0" or "@50,0")
  if (parsedPoint) {
    return handleMeasureGeomPoint(state, parsedPoint, doc, pickTol);
  }

  // Never let an unknown letter fall through to another command!
  return {
    nextState: state,
    logs: [`Invalid input "${trimmed}" for MEASUREGEOM.`],
  };
}

export function computeMeasureGeomPreview(
  state: ActiveCommandState,
  cursor: Point2D | null,
  base: () => Omit<CadEntity, 'type'>,
): { entities: CadEntity[]; rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[] } {
  const entities: CadEntity[] = [];
  const rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[] = [];
  const mode = (state.mode as MeasureGeomMode) || 'QUICK';

  if (mode === 'DIST' && state.points.length === 1 && cursor) {
    rubberBands.push({ p1: state.points[0], p2: cursor, color: '#facc15' });
  } else if (mode === 'ANGLE' && state.points.length === 2) {
    rubberBands.push({ p1: state.points[0], p2: state.points[1], color: '#38bdf8' });
  } else if (mode === 'ANGLE_VERTEX' && state.points.length >= 1) {
    if (state.points.length === 1 && cursor) {
      rubberBands.push({ p1: state.points[0], p2: cursor, color: '#38bdf8' });
    } else if (state.points.length === 2) {
      rubberBands.push({ p1: state.points[0], p2: state.points[1], color: '#38bdf8' });
      if (cursor) rubberBands.push({ p1: state.points[0], p2: cursor, color: '#38bdf8' });
    }
  } else if (mode === 'AREA' && state.points.length >= 1) {
    const pts = cursor ? [...state.points, cursor] : [...state.points];
    for (let i = 0; i < pts.length - 1; i++) {
      rubberBands.push({ p1: pts[i], p2: pts[i + 1], color: '#4ade80' });
    }
    if (pts.length >= 3) {
      rubberBands.push({ p1: pts[pts.length - 1], p2: pts[0], color: '#4ade80' });
      entities.push({
        ...base(),
        type: 'hatch',
        loops: [pts],
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        solidOpacity: 0.16,
      });
    }
  }

  return { entities, rubberBands };
}
