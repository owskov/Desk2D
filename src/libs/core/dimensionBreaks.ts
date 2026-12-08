import { angleBetweenPoints, arcSweepCCW, closestPointOnArc, closestPointOnSegment, dist, intersectPrimitives, normalizeAngle, polarPoint, type CurvePrimitive, type Point2D } from '@geom/index';
import { computeDimensionGeometry, entityToPrimitives, resolveDimStyle } from './entityOps';
import { isEntityLocked, isEntityVisible } from './colors';
import type { CadDocument, DimensionEntity } from './types';

type Geometry = ReturnType<typeof computeDimensionGeometry>;
type Stroke = Extract<CurvePrimitive, { kind: 'segment' | 'arc' }>;

function mainStrokes(g: Geometry): Stroke[] {
  if (g.arc) return [{ kind: 'arc', ...g.arc }];
  const points = g.jogPath ?? [g.dimLineStart, g.dimLineEnd];
  return points.slice(1).map((p2, i) => ({ kind: 'segment', p1: points[i], p2 }));
}

function dimensionStrokes(g: Geometry): Stroke[] {
  return [
    ...mainStrokes(g),
    ...(g.ext1Start && g.ext1End ? [{ kind: 'segment' as const, p1: g.ext1Start, p2: g.ext1End }] : []),
    ...(g.ext2Start && g.ext2End ? [{ kind: 'segment' as const, p1: g.ext2Start, p2: g.ext2End }] : []),
  ];
}

const EPS = 1e-6;
const samePoint = (a: Point2D, b: Point2D) => dist(a, b) < EPS;

/** Segment boundaries inside a polyline or sampled curve are not free endpoints. */
function freeEndpoint(point: Point2D, curve: CurvePrimitive, siblings: CurvePrimitive[]): boolean {
  const atEnd = (c: CurvePrimitive) => c.kind === 'segment'
    ? samePoint(point, c.p1) || samePoint(point, c.p2)
    : c.kind === 'arc' && (samePoint(point, polarPoint(c.center, c.radius, c.startAngle)) || samePoint(point, polarPoint(c.center, c.radius, c.endAngle)));
  return atEnd(curve) && !siblings.some((other) => other !== curve && atEnd(other));
}

/** Find crossings of main and extension dimension strokes. Geometry and existing manual gaps are preserved. */
export function breakDimensionsAtCrossings(doc: CadDocument, onlyIds?: ReadonlySet<string>): { doc: CadDocument; addedCount: number; dimensionIds: string[] } {
  const visible = doc.entities.filter((e) => isEntityVisible(e, doc));
  const obstacles = visible.map((entity) => {
    const geometry = entity.type === 'dimension' ? computeDimensionGeometry(entity, doc) : undefined;
    return { entity, geometry, mainCount: geometry ? mainStrokes(geometry).length : 0,
      curves: geometry ? dimensionStrokes(geometry) : entityToPrimitives(entity, doc) };
  });
  const eligible = new Set(visible.filter((e) => e.type === 'dimension' && !isEntityLocked(e, doc) && (!onlyIds || onlyIds.has(e.id))).map((e) => e.id));
  const changes = new Map<string, DimensionEntity>();
  let addedCount = 0;
  for (const target of obstacles) {
    const { entity, geometry: g } = target;
    if (entity.type !== 'dimension' || !g || !eligible.has(entity.id)) continue;
    const breaks = [...(entity.breaks ?? [])];
    const before = breaks.length;
    for (const [index, stroke] of target.curves.entries()) {
      for (const obstacle of obstacles) {
        if (obstacle.entity.id === entity.id) continue;
        for (const [otherIndex, curve] of obstacle.curves.entries()) {
          for (const point of intersectPrimitives(stroke, curve)) {
            // Endpoints carry arrowheads or shared attachment points, not crossing gaps.
            if (samePoint(point, g.dimLineStart) || samePoint(point, g.dimLineEnd)) continue;
            if (freeEndpoint(point, stroke, target.curves) || freeEndpoint(point, curve, obstacle.curves)) continue;
            // Choose one owner across the actual strokes (including jog legs): main before
            // extension, then stable ID. A selected target takes precedence over unselected ones.
            if (obstacle.entity.type === 'dimension' && obstacle.entity.breaks?.some((p) => samePoint(p, point))) continue;
            if (obstacle.entity.type === 'dimension' && eligible.has(obstacle.entity.id)) {
              const isMain = index < target.mainCount, otherIsMain = otherIndex < obstacle.mainCount;
              if ((!isMain && otherIsMain) || (isMain === otherIsMain && entity.id > obstacle.entity.id)) continue;
            }
            if (!breaks.some((p) => samePoint(p, point))) breaks.push(point);
          }
        }
      }
    }
    if (breaks.length > before) {
      addedCount += breaks.length - before;
      changes.set(entity.id, { ...entity, breaks });
    }
  }
  return {
    doc: changes.size ? { ...doc, entities: doc.entities.map((e) => changes.get(e.id) ?? e) } : doc,
    addedCount,
    dimensionIds: [...changes.keys()],
  };
}

/** Visible stroke pieces for canvas, SVG and PDF. Gaps remove the target stroke without painting over crossing geometry. */
export function dimensionStrokeSegments(entity: DimensionEntity, g: Geometry, doc: CadDocument): Array<[Point2D, Point2D]> {
  const strokes = dimensionStrokes(g);
  const cuts = strokes.map(() => [] as number[]);
  for (const point of entity.breaks ?? []) {
    const hits = strokes.map((s, i) => ({ i, ...s.kind === 'segment' ? closestPointOnSegment(point, s.p1, s.p2) : closestPointOnArc(point, s) }));
    const best = hits.reduce((a, b) => b.dist < a.dist ? b : a);
    // At a jog vertex cut both adjoining legs, so an intact leg cannot fill the gap.
    for (const hit of hits) {
      if (hit.i !== best.i && !(best.dist < EPS && hit.dist < EPS)) continue;
      const s = strokes[hit.i];
      let t: number;
      if (s.kind === 'segment') t = closestPointOnSegment(hit.point, s.p1, s.p2).t;
      else {
        let delta = normalizeAngle(angleBetweenPoints(s.center, hit.point) - s.startAngle);
        if (Math.PI * 2 - delta < 1e-8) delta = 0;
        t = delta / arcSweepCCW(s.startAngle, s.endAngle);
      }
      cuts[hit.i].push(Math.max(0, Math.min(1, t)));
    }
  }
  const ds = resolveDimStyle(entity, doc);
  const gap = Math.max(1e-6, ds.arrowSize * (entity.dimScale ?? ds.scale ?? 1) * 0.75);
  const out: Array<[Point2D, Point2D]> = [];
  strokes.forEach((s, i) => {
    const sweep = s.kind === 'arc' ? arcSweepCCW(s.startAngle, s.endAngle) : 0;
    const length = s.kind === 'segment' ? dist(s.p1, s.p2) : s.radius * sweep;
    if (!(length > 1e-9) || !Number.isFinite(length)) return;
    const at = (t: number): Point2D => s.kind === 'segment'
      ? { x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t }
      : polarPoint(s.center, s.radius, s.startAngle + sweep * t);
    const emit = (start: number, end: number) => {
      start = Math.max(0, Math.min(1, start));
      end = Math.max(0, Math.min(1, end));
      if (end - start < 1e-9) return;
      const count = s.kind === 'segment' ? 1 : Math.max(2, Math.ceil(sweep * (end - start) * 24));
      for (let k = 0; k < count; k++) out.push([at(start + (end - start) * k / count), at(start + (end - start) * (k + 1) / count)]);
    };
    let start = 0;
    for (const t of cuts[i].sort((a, b) => a - b)) {
      emit(start, Math.max(start, t - gap / length / 2));
      start = Math.min(1, Math.max(start, t + gap / length / 2));
    }
    emit(start, 1);
  });
  return out;
}
