import { arcSweepCCW, polarPoint, type BBox, type CurvePrimitive, type Point2D } from '@geom/index';
import { entityToPrimitives, makeBaseProps } from './entityOps';
import { getLayer, isEntityVisible } from './colors';
import { segmentCoverage } from './partReferences';
import type { CadDocument, CadEntity, CircleEntity, LineEntity } from './types';

type Axis = 'horizontal' | 'vertical';
type Span = [number, number];

/** Combine touching fragments before subtracting existing centre marks. */
export function mergeSpans(spans: Span[], tolerance: number): Span[] {
  const merged: Span[] = [];
  for (const [a,b] of spans.sort((x,y) => x[0]-y[0])) {
    const last = merged[merged.length-1];
    if (last && a <= last[1]+tolerance) last[1] = Math.max(last[1],b);
    else merged.push([a,b]);
  }
  return merged;
}

function centerLinetype(e: CadEntity, doc: CadDocument): boolean {
  const lt = e.linetype === 'BYLAYER' ? getLayer(doc, e.layer)?.linetype : e.linetype;
  return /^CENTER(2|X2)?$/i.test(lt ?? '');
}

export function hasCenterPattern(e: CadEntity, doc: CadDocument): boolean {
  return e.type === 'line' && centerLinetype(e,doc);
}

/** Construction lines are annotations, including after a DXF round trip. */
export function isCenterGeometry(e: CadEntity, doc: CadDocument): boolean {
  return e.type !== 'insert' && (centerLinetype(e, doc) || /^(CENTER|CENTRE|CENTERLINES?|AKSER?)$/i.test(e.layer));
}

export function isCenterLine(e: CadEntity, doc: CadDocument): e is LineEntity {
  return e.type === 'line' && isCenterGeometry(e, doc);
}

/** Compare physical geometry under reflection. Arc midpoints distinguish
 * the two paths between the same endpoints. Do not infer symmetry from a box alone. */
function symmetry(doc: CadDocument, geometry: CadEntity[], box: BBox, tol: number): Axis[] {
  if (!geometry.length || geometry.some(e => !['line', 'circle', 'arc', 'polyline'].includes(e.type))) return [];
  const curves: CurvePrimitive[] = [];
  const segments: Extract<CurvePrimitive, {kind:'segment'}>[] = [];
  for (const e of geometry) {
    const pieces = entityToPrimitives(e, doc);
    if (!pieces.length || curves.length + segments.length + pieces.length > 10000) return [];
    for (const c of pieces) {
      if (c.kind === 'segment') segments.push(c);
      else if (c.kind === 'circle' || c.kind === 'arc') curves.push(c);
      else return [];
    }
  }
  curves.push(...segmentCoverage(segments,box,tol,true).spans);
  const point = (p: Point2D, axis?: Axis) => {
    const x = axis === 'vertical' ? box.maxX - p.x : p.x - box.minX;
    const y = axis === 'horizontal' ? box.maxY - p.y : p.y - box.minY;
    return Math.round(x / tol) + ',' + Math.round(y / tol);
  };
  const odds = new Set<string>();
  const endpoint = (p: Point2D) => {
    const key = point(p);
    if (!odds.delete(key)) odds.add(key);
  };
  function signature(axis?: Axis) {
    const keys = new Set<string>();
    for (const c of curves) {
      if (c.kind === 'circle') {
        keys.add('c' + point(c.center, axis) + '/' + Math.round(c.radius / tol));
      } else if (c.kind === 'segment' || c.kind === 'arc') {
        const a = c.kind === 'segment' ? c.p1 : polarPoint(c.center, c.radius, c.startAngle);
        const b = c.kind === 'segment' ? c.p2 : polarPoint(c.center, c.radius, c.endAngle);
        let key = [point(a, axis), point(b, axis)].sort().join('/');
        if (c.kind === 'arc') {
          const sweep = c.clockwise ? -arcSweepCCW(c.endAngle, c.startAngle) : arcSweepCCW(c.startAngle, c.endAngle);
          key += '/' + point(polarPoint(c.center, c.radius, c.startAngle + sweep / 2), axis);
        }
        if (!axis && !keys.has(key)) { endpoint(a); endpoint(b); }
        keys.add(key);
      }
    }
    return [...keys].sort().join('|');
  }
  const original = signature();
  if (!original || odds.size) return [];
  return (['horizontal', 'vertical'] as const).filter(axis => original === signature(axis));
}

export function planCenters(doc: CadDocument, geometry: CadEntity[], box: BBox, circles: CircleEntity[],
  height: number, marks: boolean, axes: boolean, warn: (s: string) => void, blockCenters: LineEntity[] = []) {
  const tolerance = Math.max(1e-8, Math.max(box.maxX - box.minX, box.maxY - box.minY) * 1e-8);
  const lines: LineEntity[] = [];
  const verified = axes ? symmetry(doc, geometry, box, tolerance) : [];
  const layer = doc.layers.find(l => l.name.toUpperCase() === 'CENTER');
  if ((verified.length || (marks && circles.length)) && layer &&
      (!layer.visible || layer.frozen || layer.locked || layer.printable === false)) {
    warn('Enable printing, show and unlock the CENTER layer to add centre marks and symmetry axes.');
    return { lines, verified, layer, marked: 0 };
  }
  const existing = [...doc.entities, ...blockCenters].filter((e): e is LineEntity => isCenterLine(e, doc) && isEntityVisible(e, doc) &&
    getLayer(doc,e.layer)?.printable !== false);
  const coverage = new Map<string, {axis: Axis; at: number; existing: Span[]; requested: Span[]}>();
  function interval(axis: Axis, at: number, from: number, to: number, draw: boolean) {
    const key = axis + Math.round(at / tolerance);
    const row = coverage.get(key) ?? {axis, at, existing: [] as Span[], requested: [] as Span[]};
    (draw ? row.requested : row.existing).push([from,to]);
    coverage.set(key,row);
  }
  for (const { p1: a, p2: b } of existing) {
    if (Math.abs(a.x - b.x) < tolerance) interval('vertical', a.x, Math.min(a.y,b.y), Math.max(a.y,b.y), false);
    if (Math.abs(a.y - b.y) < tolerance) interval('horizontal', a.y, Math.min(a.x,b.x), Math.max(a.x,b.x), false);
  }
  const margin = 1.4 * height;
  if (verified.includes('horizontal')) interval('horizontal', (box.minY + box.maxY) / 2, box.minX - margin, box.maxX + margin, true);
  if (verified.includes('vertical')) interval('vertical', (box.minX + box.maxX) / 2, box.minY - margin, box.maxY + margin, true);
  if (marks) for (const { center: p, radius } of circles) {
    const r = radius + Math.min(height * 0.6, radius * 0.3);
    interval('horizontal', p.y, p.x - r, p.x + r, true);
    interval('vertical', p.x, p.y - r, p.y + r, true);
  }
  for (const {axis,at,existing,requested} of coverage.values()) {
    if (!requested.length) continue;
    const spans = mergeSpans(existing,tolerance);
    const xy = (v: number) => axis === 'horizontal' ? { x: v, y: at } : { x: at, y: v };
    const add = (a: number, b: number) => {
      if (b-a <= tolerance) return;
      lines.push({ ...makeBaseProps(doc), type: 'line', layer: layer?.name ?? 'CENTER', linetype: 'CENTER',
        lineweight: -1, p1: xy(a), p2: xy(b) });
    };
    let i = 0;
    for (const [from,to] of mergeSpans(requested,tolerance)) {
      let cursor = from;
      while (i < spans.length && spans[i][0] < to) {
        const [a,b] = spans[i];
        add(cursor,a);
        cursor = Math.max(cursor,b);
        if (b >= to) break;
        i++;
      }
      add(cursor,to);
    }
  }
  return { lines, verified, layer, marked: marks ? circles.length : 0 };
}
