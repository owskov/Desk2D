import { bboxUnion, isBBoxValid, normalizeAngle, polarPoint, type BBox, type CurvePrimitive, type Point2D } from '@geom/index';
import { entityBBox, entityToPrimitives } from './entityOps';
import type { CadDocument, CadEntity, CircleEntity } from './types';

type Arc = Extract<CurvePrimitive, {kind: 'arc'}>;
const turn = 2 * Math.PI;

/** Require coverage of the entire circumference, not just a sum of sweeps.
 * A pair of overlapping arcs can have a total sweep of 360° and still be open. */
function complete(arcs: Arc[]) {
  const spans: [number, number][] = [];
  for (const a of arcs) {
    const raw = Math.abs(a.endAngle - a.startAngle);
    if (raw < 1e-12 || raw > turn + 1e-9) return false;
    if (Math.abs(raw - turn) < 1e-9) return arcs.length === 1;
    const from = normalizeAngle(a.clockwise ? a.endAngle : a.startAngle);
    const to = normalizeAngle(a.clockwise ? a.startAngle : a.endAngle);
    if (from > to) spans.push([from, turn], [0, to]);
    else spans.push([from, to]);
  }
  let end = 0;
  for (const [a,b] of spans.sort((a,b) => a[0]-b[0] || a[1]-b[1])) {
    if (Math.abs(a - end) > 1e-8) return false;
    end = b;
  }
  return Math.abs(end - turn) <= 1e-8;
}

/** Virtual geometry for measurement only. Retain the imported entities and their
 * identities in the drawing, including individual arcs in a split circle. */
export function recogniseRoundFeatures(doc: CadDocument, geometry: CadEntity[], tol: number): CadEntity[] {
  const groups = new Map<string, { sources: CadEntity[]; arcs: Arc[] }>();
  const key = (a: Arc) => [a.center.x,a.center.y,a.radius].map(n => Math.round(n / tol)).join(',');
  for (const e of geometry) {
    if (e.type !== 'arc' && !(e.type === 'polyline' && e.vertices.some(p => p.bulge))) continue;
    const parts = entityToPrimitives(e,doc);
    if (!parts.length || !parts.every((p): p is Arc => p.kind === 'arc')) continue;
    const groupKey = key(parts[0]);
    if (!parts.every(a => key(a) === groupKey)) continue;
    const group = groups.get(groupKey) ?? {sources: [], arcs: []};
    group.sources.push(e);
    for (const a of parts) group.arcs.push(a);
    groups.set(groupKey,group);
  }
  const replaced = new Set<CadEntity>();
  const circles: CircleEntity[] = [];
  for (const {sources,arcs} of groups.values()) {
    if (!complete(arcs)) continue;
    for (const e of sources) replaced.add(e);
    const {center,radius} = arcs[0];
    circles.push({...sources[0], type:'circle', center, radius});
  }
  return replaced.size ? [...geometry.filter(e => !replaced.has(e)), ...circles] : geometry;
}

/** Separate disconnected profiles before interpreting overall dimensions.
 * Endpoint connectivity handles both closed polylines and exploded DXF outlines. */
export function inspectProfile(doc: CadDocument, geometry: CadEntity[], box: BBox, tol: number) {
  const parents: number[] = [];
  const nodes = new Map<string, number>();
  const openEnds = new Set<string>();
  const boxes: BBox[] = [];
  const edges: number[] = [];
  const root = (i: number) => {
    while (i !== parents[i]) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  };
  const touch = (p: Point2D, i: number) => {
    const key = Math.round(p.x/tol) + ',' + Math.round(p.y/tol);
    if (!openEnds.delete(key)) openEnds.add(key);
    const other = nodes.get(key);
    if (other === undefined) nodes.set(key, i);
    else parents[root(i)] = root(other);
  };
  for (const e of geometry) {
    if (e.type === 'circle') continue;
    const b = entityBBox(e,doc);
    if (!isBBoxValid(b)) continue;
    const i = boxes.length;
    boxes.push(b);
    parents.push(i);
    edges.push(0);
    if (e.type !== 'line' && e.type !== 'polyline' && e.type !== 'arc') continue;
    for (const curve of entityToPrimitives(e,doc)) {
      if (curve.kind === 'arc') {
        touch(polarPoint(curve.center,curve.radius,curve.startAngle),i);
        touch(polarPoint(curve.center,curve.radius,curve.endAngle),i);
      } else if (curve.kind === 'segment') {
        const {p1,p2} = curve;
        touch(p1,i);
        touch(p2,i);
        if (Math.abs(p1.x-p2.x) < tol && Math.abs(p1.y-p2.y) > tol) {
          if (Math.abs(p1.x-box.minX) <= tol) edges[i] |= 1;
          if (Math.abs(p1.x-box.maxX) <= tol) edges[i] |= 2;
        }
        if (Math.abs(p1.y-p2.y) < tol && Math.abs(p1.x-p2.x) > tol) {
          if (Math.abs(p1.y-box.minY) <= tol) edges[i] |= 4;
          if (Math.abs(p1.y-box.maxY) <= tol) edges[i] |= 8;
        }
      }
    }
  }
  const components = new Set<number>();
  for (let i=0; i<boxes.length; i++) {
    const j = root(i);
    components.add(j);
    if (j === i) continue;
    boxes[j] = bboxUnion(boxes[j],boxes[i]);
    edges[j] |= edges[i];
  }
  const outer = [...components].find(i => {
    const b = boxes[i];
    return b.minX <= box.minX+tol && b.maxX >= box.maxX-tol &&
      b.minY <= box.minY+tol && b.maxY >= box.maxY-tol;
  });
  return { disconnected: components.size > 1 && outer === undefined, open: openEnds.size > 0,
    inner: Math.max(0,components.size-1), supported: outer !== undefined && edges[outer] === 15 };
}
