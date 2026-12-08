import { angleBetweenPoints, arcSweepCCW, closestPointOnArc, closestPointOnSegment, dist, intersectPrimitives, polarPoint, type CurvePrimitive, type Point2D } from '@geom/index';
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

/** Find crossings of dimension lines in one operation. Geometry and existing manual gaps are preserved. */
export function breakDimensionsAtCrossings(doc: CadDocument, onlyIds?: ReadonlySet<string>): { doc: CadDocument; addedCount: number; dimensionIds: string[] } {
  const visible = doc.entities.filter((e) => isEntityVisible(e, doc));
  const obstacles = visible.map((entity) => ({
    entity,
    curves: entity.type === 'dimension' ? dimensionStrokes(computeDimensionGeometry(entity, doc)) : entityToPrimitives(entity, doc),
  }));
  const changes = new Map<string, DimensionEntity>();
  let addedCount = 0;
  for (const entity of visible) {
    if (entity.type !== 'dimension' || isEntityLocked(entity, doc) || (onlyIds && !onlyIds.has(entity.id))) continue;
    const g = computeDimensionGeometry(entity, doc);
    const breaks = [...(entity.breaks ?? [])];
    const before = breaks.length;
    for (const stroke of mainStrokes(g)) {
      for (const obstacle of obstacles) {
        if (obstacle.entity.id === entity.id) continue;
        for (const curve of obstacle.curves) {
          for (const point of intersectPrimitives(stroke, curve)) {
            // Endpoints carry arrowheads or shared attachment points, not crossing gaps.
            if (dist(point, g.dimLineStart) < 1e-6 || dist(point, g.dimLineEnd) < 1e-6) continue;
            if (curve.kind === 'segment' && (dist(point, curve.p1) < 1e-6 || dist(point, curve.p2) < 1e-6)) continue;
            // If two dimension lines cross, break just one. A selected target takes precedence.
            if (obstacle.entity.type === 'dimension' && !isEntityLocked(obstacle.entity, doc) && (!onlyIds || onlyIds.has(obstacle.entity.id)) && entity.id > obstacle.entity.id) {
              const other = computeDimensionGeometry(obstacle.entity, doc);
              const onMain = other.arc ? closestPointOnArc(point, other.arc).dist : closestPointOnSegment(point, other.dimLineStart, other.dimLineEnd).dist;
              if (onMain < 1e-6) continue;
            }
            if (!breaks.some((p) => dist(p, point) < 1e-6)) breaks.push(point);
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
    const s = strokes[best.i];
    const t = s.kind === 'segment'
      ? closestPointOnSegment(best.point, s.p1, s.p2).t
      : arcSweepCCW(s.startAngle, angleBetweenPoints(s.center, best.point)) / arcSweepCCW(s.startAngle, s.endAngle);
    cuts[best.i].push(t);
  }
  const ds = resolveDimStyle(entity, doc);
  const gap = Math.max(1e-6, ds.arrowSize * (entity.dimScale ?? ds.scale ?? 1) * 0.75);
  const out: Array<[Point2D, Point2D]> = [];
  strokes.forEach((s, i) => {
    const sweep = s.kind === 'arc' ? arcSweepCCW(s.startAngle, s.endAngle) : 0;
    const length = s.kind === 'segment' ? dist(s.p1, s.p2) : s.radius * sweep;
    if (length < 1e-9) return;
    const at = (t: number): Point2D => s.kind === 'segment'
      ? { x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t }
      : polarPoint(s.center, s.radius, s.startAngle + sweep * t);
    const emit = (start: number, end: number) => {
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
