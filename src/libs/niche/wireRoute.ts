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

/**
 * A wire piece is clear of a symbol when it stays outside the symbol's outline. Running along an edge of the outline
 * counts as inside: a symbol's legs often lie on that edge (push button, contact), and a wire
 * drawn over them bridges the symbol. Touching the outline in one point (a pin, a crossing) is fine.
 */
function clear(a: Point2D, b: Point2D, boxes: readonly BBox[]) {
  const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
  const low = Math.min(a.y, b.y), high = Math.max(a.y, b.y);
  if (low === high) return !boxes.some(r => left < r.maxX - 1e-9 && right > r.minX + 1e-9 &&
    low <= r.maxY + 1e-9 && low >= r.minY - 1e-9);
  if (left === right) return !boxes.some(r => low < r.maxY - 1e-9 && high > r.minY + 1e-9 &&
    left <= r.maxX + 1e-9 && left >= r.minX - 1e-9);
  return !boxes.some(r => left < r.maxX - 1e-9 && right > r.minX + 1e-9 &&
    low < r.maxY - 1e-9 && high > r.minY + 1e-9);
}

/** A straight piece of an existing wire (horizontal or vertical) that a new route keeps its distance from. */
export interface WireLane { a: Point2D; b: Point2D }

export interface RouteOptions {
  /** Other wires: running alongside one closer than `spacing` costs extra, so the route keeps clear or detours. */
  lanes?: readonly WireLane[];
  spacing?: number;
  /** Only symbols and wires near this box add search lines (one try); far away ones still block. */
  near?: BBox;
}

/** Cost per unit of length run alongside another wire: a detour of up to this many times the length is preferred. */
const ALONGSIDE_COST = 10;

const length = (a: Point2D, b: Point2D) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const axis = (a: Point2D, b: Point2D) => a.x === b.x ? 1 : 0;
const turnBack = (a: Point2D, b: Point2D, c: Point2D) =>
  (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < -1e-10;
const overlaps = (r: BBox, n: BBox) => r.minX <= n.maxX && r.maxX >= n.minX && r.minY <= n.maxY && r.maxY >= n.minY;

/** Search only coordinates at the two lead ends and just outside a symbol.
 * Direction in the state prevents an immediate U-turn over a lead.
 * No dense grid proportional to drawing size (or obstacle count squared). */
export function routeAround(a: Point2D, start: Point2D, end: Point2D, b: Point2D, boxes: readonly BBox[], gap: number, options?: RouteOptions): Point2D[] {
  if (!clear(a, start, boxes) || !clear(end, b, boxes)) return [];
  const spacing = options?.spacing ?? 0;
  const across: Run[] = [], down: Run[] = [];
  if (spacing > 0) {
    for (const { a: p, b: q } of options?.lanes ?? []) {
      if (p.y === q.y && p.x !== q.x) across.push({ at: p.y, from: Math.min(p.x, q.x), to: Math.max(p.x, q.x) });
      else if (p.x === q.x && p.y !== q.y) down.push({ at: p.x, from: Math.min(p.y, q.y), to: Math.max(p.y, q.y) });
    }
  }
  const near = options?.near;
  if (near) {
    const route = search(a, start, end, b, boxes, gap, spacing, across, down, near);
    if (route.length) return route;
  }
  return search(a, start, end, b, boxes, gap, spacing, across, down);
}

type Run = { at: number; from: number; to: number };

function search(a: Point2D, start: Point2D, end: Point2D, b: Point2D, boxes: readonly BBox[], gap: number,
  spacing: number, across: readonly Run[], down: readonly Run[], near?: BBox): Point2D[] {
  const xs = new Set([start.x, end.x]), ys = new Set([start.y, end.y]);
  for (const r of boxes) {
    if (near && !overlaps(r, near)) continue;
    xs.add(r.minX - gap); xs.add(r.maxX + gap);
    ys.add(r.minY - gap); ys.add(r.maxY + gap);
  }
  // Lines just far enough from the other wires, so a route can pass them side by side.
  for (const w of across) {
    if (near && (w.at < near.minY || w.at > near.maxY || w.to < near.minX || w.from > near.maxX)) continue;
    ys.add(w.at - spacing); ys.add(w.at + spacing);
  }
  for (const w of down) {
    if (near && (w.at < near.minX || w.at > near.maxX || w.to < near.minY || w.from > near.maxY)) continue;
    xs.add(w.at - spacing); xs.add(w.at + spacing);
  }
  // Many steps visit the same row or column. Limit collision checks to objects near that line.
  const rowBoxes = new Map<number, BBox[]>(), columnBoxes = new Map<number, BBox[]>();
  const rowRuns = new Map<number, Run[]>(), columnRuns = new Map<number, Run[]>();
  function obstacles(flat: boolean, at: number) {
    if (boxes.length < 32) return boxes;
    const cache = flat ? rowBoxes : columnBoxes;
    let list = cache.get(at);
    if (!list) {
      list = boxes.filter(r => flat ? r.minY <= at + 1e-9 && r.maxY >= at - 1e-9 : r.minX <= at + 1e-9 && r.maxX >= at - 1e-9);
      cache.set(at, list);
    }
    return list;
  }
  function runs(flat: boolean, at: number) {
    const all = flat ? across : down;
    if (all.length < 32) return all;
    const cache = flat ? rowRuns : columnRuns;
    let list = cache.get(at);
    if (!list) {
      list = all.filter(w => Math.abs(w.at - at) <= spacing);
      cache.set(at, list);
    }
    return list;
  }
  // Extra cost of a step that runs alongside another wire.
  const alongside = (p: Point2D, q: Point2D) => {
    if (spacing <= 0) return 0;
    let run = 0;
    const flat = p.y === q.y;
    const lo = flat ? Math.min(p.x, q.x) : Math.min(p.y, q.y), hi = flat ? Math.max(p.x, q.x) : Math.max(p.y, q.y);
    for (const w of runs(flat, flat ? p.y : p.x)) {
      if (Math.abs(w.at - (flat ? p.y : p.x)) >= spacing - 1e-9) continue;
      const shared = Math.min(hi, w.to) - Math.max(lo, w.from);
      if (shared > 1e-9) run += shared;
    }
    return run * ALONGSIDE_COST;
  };
  // A bend on another wire would read as a junction with it. Crossing straight over a wire is fine.
  const onWire = (p: Point2D) => spacing > 0 &&
    (runs(true, p.y).some(w => Math.abs(w.at - p.y) < 1e-9 && p.x >= w.from - 1e-9 && p.x <= w.to + 1e-9) ||
      runs(false, p.x).some(w => Math.abs(w.at - p.x) < 1e-9 && p.y >= w.from - 1e-9 && p.y <= w.to + 1e-9));
  const x = [...xs].sort((a, b) => a - b), y = [...ys].sort((a, b) => a - b);
  // Weighted A* on large grids favours progress over exploring thousands of nearly tied alternatives.
  const weight = x.length * y.length > 10000 ? 1.15 : 1;
  interface Step { id: number; p: Point2D; i: number; j: number; prev?: Step; cost: number; estimate: number }
  const pending: Step[] = [{ id: -1, p: start, i: x.indexOf(start.x), j: y.indexOf(start.y), cost: 0, estimate: 0 }];
  const best = new Map<number, number>();
  while (pending.length) {
    const s = pending.pop()!;
    if (s.id >= 0 && s.cost > best.get(s.id)!) continue;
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
      const turn = axis(prev, s.p) !== axis(s.p, p);
      const cost = s.cost + length(p, s.p) + (turn ? gap * 2 + (onWire(s.p) ? spacing * ALONGSIDE_COST : 0) : 0) + alongside(s.p, p);
      const id = (j * x.length + i) * 4 + dir;
      if (cost >= (best.get(id) ?? Infinity) || !clear(s.p, p, obstacles(dir < 2, dir < 2 ? p.y : p.x))) continue;
      best.set(id, cost);
      const estimate = cost + weight * length(p, end);
      let lo = 0, hi = pending.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pending[mid].estimate > estimate) lo = mid + 1;
        else hi = mid;
      }
      pending.splice(lo, 0, { id, p, i, j, prev: s, cost, estimate });
    }
  }
  return [];
}
