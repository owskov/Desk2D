import type { BBox, Point2D } from '@geom/index';
import { entityBBox, isEntityVisible, resolveInsertEntities, type CadDocument } from '@core/index';

const cache = new WeakMap<CadDocument, { bodies: BBox[]; withTags: BBox[] }>();

/** Try to clear tags too, but never let a label spanning a pin make the pin unreachable. */
export function wireObstacles(doc: CadDocument) {
  const cached = cache.get(doc);
  if (cached) return cached;
  const bodies: BBox[] = [], tags: BBox[] = [];
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !doc.blocks[e.blockName]?.connectionPins?.length || !isEntityVisible(e, doc)) continue;
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const part of resolveInsertEntities(e, doc)) {
      const r = entityBBox(part, doc);
      if (!Number.isFinite(r.minX + r.minY + r.maxX + r.maxY)) continue;
      if (part.type === 'text' || part.type === 'mtext') {
        tags.push(r);
        continue;
      }
      b.minX = Math.min(b.minX, r.minX);
      b.minY = Math.min(b.minY, r.minY);
      b.maxX = Math.max(b.maxX, r.maxX);
      b.maxY = Math.max(b.maxY, r.maxY);
    }
    if (Number.isFinite(b.minX + b.minY + b.maxX + b.maxY)) bodies.push(b);
  }
  const boxes = { bodies, withTags: tags.length ? bodies.concat(tags) : bodies };
  cache.set(doc, boxes);
  return boxes;
}

function clear(a: Point2D, b: Point2D, boxes: readonly BBox[]) {
  const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
  const low = Math.min(a.y, b.y), high = Math.max(a.y, b.y);
  return !boxes.some(r => left < r.maxX - 1e-9 && right > r.minX + 1e-9 &&
    low < r.maxY - 1e-9 && high > r.minY + 1e-9);
}

const length = (a: Point2D, b: Point2D) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const axis = (a: Point2D, b: Point2D) => a.x === b.x ? 1 : 0;
const turnBack = (a: Point2D, b: Point2D, c: Point2D) =>
  (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < -1e-10;

/** Search only coordinates at the two lead ends and just outside a symbol.
 * Direction in the state prevents an immediate U-turn over a lead.
 * No dense grid proportional to drawing size (or obstacle count squared). */
export function routeAround(a: Point2D, start: Point2D, end: Point2D, b: Point2D, boxes: readonly BBox[], gap: number): Point2D[] {
  if (!clear(a, start, boxes) || !clear(end, b, boxes)) return [];
  const xs = new Set([start.x, end.x]), ys = new Set([start.y, end.y]);
  for (const r of boxes) {
    xs.add(r.minX - gap); xs.add(r.maxX + gap);
    ys.add(r.minY - gap); ys.add(r.maxY + gap);
  }
  const x = [...xs].sort((a, b) => a - b), y = [...ys].sort((a, b) => a - b);
  interface Step { p: Point2D; i: number; j: number; prev?: Step; cost: number; estimate: number }
  const pending: Step[] = [{ p: start, i: x.indexOf(start.x), j: y.indexOf(start.y), cost: 0, estimate: 0 }];
  const best = new Map<number, number>();
  while (pending.length) {
    const s = pending.pop()!;
    const prev = s.prev?.p ?? a;
    if (s.p.x === end.x && s.p.y === end.y && !turnBack(prev, end, b)) {
      const result = [b];
      for (let k: Step | undefined = s; k; k = k.prev) {
        if (result.length > 1 && axis(k.p, result.at(-1)!) === axis(result.at(-1)!, result.at(-2)!)) result.pop();
        result.push(k.p);
      }
      if (result.length > 1 && axis(a, start) === axis(start, result.at(-2)!)) result.pop();
      result.push(a);
      return result.reverse();
    }
    for (let dir = 0; dir < 4; dir++) {
      const i = s.i + (dir === 0 ? 1 : dir === 1 ? -1 : 0);
      const j = s.j + (dir === 2 ? 1 : dir === 3 ? -1 : 0);
      if (i < 0 || j < 0 || i >= x.length || j >= y.length) continue;
      const p = { x: x[i], y: y[j] };
      if (turnBack(prev, s.p, p)) continue;
      const cost = s.cost + length(p, s.p) + (axis(prev, s.p) === axis(s.p, p) ? 0 : gap * 2);
      const id = (j * x.length + i) * 4 + dir;
      if (cost >= (best.get(id) ?? Infinity) || !clear(s.p, p, boxes)) continue;
      best.set(id, cost);
      const estimate = cost + length(p, end);
      let lo = 0, hi = pending.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pending[mid].estimate > estimate) lo = mid + 1;
        else hi = mid;
      }
      pending.splice(lo, 0, { p, i, j, prev: s, cost, estimate });
    }
  }
  return [];
}
