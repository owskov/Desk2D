import type { Point2D } from '@geom/index';
import { findEndGaps } from './laserHealGeometry';

/**
 * Gaps in CUT outlines drawn as loose pieces (LINE/ARC from another CAD program): which gaps between the ends of
 * DIFFERENT paths "Close gaps" may bridge, and which open paths still look like a broken outline afterwards.
 * Pure geometry on end points and end directions; the caller adds the bridge segments before joining.
 */
export interface OutlineGapPath {
  start: Point2D;
  end: Point2D;
}

/** Direction pointing OUT of a path at its start (`atEnd` false) or end; null when it has no length there. */
export type OutlineGapOutDir = (path: number, atEnd: boolean) => Point2D | null;

export interface OutlineGapBridge {
  /** Path index and end (`false` = start) on each side of the gap. */
  a: { path: number; atEnd: boolean };
  b: { path: number; atEnd: boolean };
  from: Point2D;
  to: Point2D;
  mid: Point2D;
  d: number;
}

/** Above this angle between an end's outward direction and the gap, the gap does not continue that path. */
const MAX_CONTINUE_DEG = 60;

const angleDeg = (u: Point2D, v: Point2D): number => {
  const lu = Math.hypot(u.x, u.y);
  const lv = Math.hypot(v.x, v.y);
  if (lu < 1e-12 || lv < 1e-12) return 0;
  const c = Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (lu * lv)));
  return (Math.acos(c) * 180) / Math.PI;
};

/**
 * Gaps (more than `contactMm`, at most `maxGapMm`) between free ends of different paths that can be bridged with a
 * short straight piece. A gap is bridged only when
 * - each of its two ends has no other free end within `maxGapMm` (never guess between two candidates, so two
 *   neighbouring parts are not joined into one),
 * - the gap continues at least one of the two paths (within 60°), so two parallel walls are never stitched across,
 * - and the bridge closes a contour: its two ends are also connected the other way round, through the paths and the
 *   other bridges. A gap in an open line (a deliberate opening, a perforation) is left alone.
 */
export function findOutlineGapBridges(
  paths: readonly OutlineGapPath[],
  outDir: OutlineGapOutDir,
  contactMm: number,
  maxGapMm: number,
): OutlineGapBridge[] {
  if (paths.length < 2 || !(maxGapMm > contactMm)) return [];
  // A gap exactly at the limit counts (inch drawings land a hair above it after the mm conversion).
  const gaps = findEndGaps(paths, contactMm, maxGapMm * (1 + 1e-9) + 1e-7);
  if (gaps.length === 0) return [];
  const uses = new Map<number, number>();
  for (const g of gaps) {
    uses.set(g.ka, (uses.get(g.ka) ?? 0) + 1);
    uses.set(g.kb, (uses.get(g.kb) ?? 0) + 1);
  }
  const endOf = (k: number) => {
    const path = k >> 1;
    const atEnd = (k & 1) === 1;
    const q = paths[path];
    return { path, atEnd, p: atEnd ? q.end : q.start, out: outDir(path, atEnd) };
  };
  const cands: OutlineGapBridge[] = [];
  for (const g of gaps) {
    if (uses.get(g.ka) !== 1 || uses.get(g.kb) !== 1) continue;
    const ea = endOf(g.ka);
    const eb = endOf(g.kb);
    const ab = { x: eb.p.x - ea.p.x, y: eb.p.y - ea.p.y };
    const ba = { x: -ab.x, y: -ab.y };
    const angA = ea.out ? angleDeg(ea.out, ab) : 0;
    const angB = eb.out ? angleDeg(eb.out, ba) : 0;
    if (Math.min(angA, angB) > MAX_CONTINUE_DEG) continue;
    cands.push({
      a: { path: ea.path, atEnd: ea.atEnd },
      b: { path: eb.path, atEnd: eb.atEnd },
      from: ea.p,
      to: eb.p,
      mid: g.mid,
      d: g.d,
    });
  }
  if (cands.length === 0) return [];

  // Graph: nodes = end points in contact, edges = paths + candidate bridges. A bridge that is a graph bridge
  // (no other way between its ends) does not close anything.
  const pts: Point2D[] = [];
  for (const q of paths) pts.push(q.start, q.end);
  const node = clusterPoints(pts, contactMm);
  const edges: Array<[number, number]> = [];
  for (let o = 0; o < paths.length; o++) edges.push([node[2 * o], node[2 * o + 1]]);
  const firstBridge = edges.length;
  for (const c of cands) edges.push([node[2 * c.a.path + (c.a.atEnd ? 1 : 0)], node[2 * c.b.path + (c.b.atEnd ? 1 : 0)]]);
  const isBridge = graphBridges(edges);
  return cands.filter((_, i) => !isBridge[firstBridge + i]);
}

/**
 * Indexes of open paths that still form a broken closed outline: linked through shared end points and through gaps
 * of at most `reachMm`, a group where no free end dangles (each has another free end, or another path of the group,
 * within `reachMm`) and that spans more than `reachMm` in both directions. Such a group is the edge of a part that
 * "Close gaps" could not close. `pts` is the path sampled as a polyline (for its extent and distances).
 */
export function brokenOutlinePaths(
  paths: readonly { start: Point2D; end: Point2D; pts: readonly Point2D[] }[],
  contactMm: number,
  reachMm: number,
): Set<number> {
  const out = new Set<number>();
  if (paths.length === 0 || !(reachMm > 0)) return out;
  const boxes = paths.map((q) => {
    let minX = Math.min(q.start.x, q.end.x), minY = Math.min(q.start.y, q.end.y);
    let maxX = Math.max(q.start.x, q.end.x), maxY = Math.max(q.start.y, q.end.y);
    for (const p of q.pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
  });
  const pts: Point2D[] = [];
  for (const q of paths) pts.push(q.start, q.end);
  const node = clusterPoints(pts, contactMm);
  // Copies of one path (same two nodes) count once at a node.
  const kindsAt = new Map<number, Set<string>>();
  paths.forEach((_, o) => {
    const n0 = node[2 * o];
    const n1 = node[2 * o + 1];
    const kind = n0 < n1 ? `${n0}:${n1}` : `${n1}:${n0}`;
    for (const n of [n0, n1]) {
      const s = kindsAt.get(n);
      if (s) s.add(kind);
      else kindsAt.set(n, new Set([kind]));
    }
  });
  const firstPt = new Map<number, number>();
  node.forEach((n, i) => {
    if (!firstPt.has(n)) firstPt.set(n, i);
  });
  const free: number[] = [];
  const freeAt = new Map<number, Point2D>();
  for (const [n, kinds] of kindsAt) {
    if (kinds.size !== 1) continue;
    const [k] = kinds;
    const [a, b] = k.split(':').map(Number);
    if (a === b) continue; // a path closing on itself
    free.push(n);
    freeAt.set(n, pts[firstPt.get(n)!]);
  }
  const parent = paths.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const pathsAt = new Map<number, number[]>();
  paths.forEach((_, o) => {
    for (const n of [node[2 * o], node[2 * o + 1]]) {
      const l = pathsAt.get(n);
      if (l) l.push(o);
      else pathsAt.set(n, [o]);
    }
  });
  for (const list of pathsAt.values()) for (let i = 1; i < list.length; i++) union(list[0], list[i]);
  const matched = new Set<number>();
  const fgrid = new Map<string, number[]>();
  const fkey = (x: number, y: number) => `${Math.floor(x / reachMm)},${Math.floor(y / reachMm)}`;
  for (const n of free) {
    const p = freeAt.get(n)!;
    const k = fkey(p.x, p.y);
    const l = fgrid.get(k);
    if (l) l.push(n);
    else fgrid.set(k, [n]);
  }
  for (const n of free) {
    const pa = freeAt.get(n)!;
    const cx = Math.floor(pa.x / reachMm);
    const cy = Math.floor(pa.y / reachMm);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const m of fgrid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (m <= n) continue;
          const pb = freeAt.get(m)!;
          if (Math.hypot(pa.x - pb.x, pa.y - pb.y) > reachMm) continue;
          matched.add(n);
          matched.add(m);
          union(pathsAt.get(n)![0], pathsAt.get(m)![0]);
        }
  }
  // A free end without a partner end can still sit on (or next to) another path: a leftover copy of an edge, or a
  // line stopping just short of the wall it meets. It does not dangle.
  const lonely = free.filter((n) => !matched.has(n));
  if (lonely.length > 0) {
    // Segment grid (cell = reach), built only when needed.
    const segGrid = new Map<string, Array<[number, number]>>();
    paths.forEach((q, o) => {
      const v = q.pts.length >= 2 ? q.pts : [q.start, q.end];
      for (let k = 0; k + 1 < v.length; k++) {
        const x0 = Math.floor(Math.min(v[k].x, v[k + 1].x) / reachMm);
        const x1 = Math.floor(Math.max(v[k].x, v[k + 1].x) / reachMm);
        const y0 = Math.floor(Math.min(v[k].y, v[k + 1].y) / reachMm);
        const y1 = Math.floor(Math.max(v[k].y, v[k + 1].y) / reachMm);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) continue; // a diagonal across a huge sheet: never next to a gap
        for (let gx = x0; gx <= x1; gx++)
          for (let gy = y0; gy <= y1; gy++) {
            const key = `${gx},${gy}`;
            const l = segGrid.get(key);
            if (l) l.push([o, k]);
            else segGrid.set(key, [[o, k]]);
          }
      }
    });
    for (const n of lonely) {
      const p = freeAt.get(n)!;
      const own = new Set(pathsAt.get(n)!);
      const cx = Math.floor(p.x / reachMm);
      const cy = Math.floor(p.y / reachMm);
      let hit = -1;
      for (let dx = -1; dx <= 1 && hit < 0; dx++)
        for (let dy = -1; dy <= 1 && hit < 0; dy++)
          for (const [o, k] of segGrid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (own.has(o)) continue;
            const v = paths[o].pts.length >= 2 ? paths[o].pts : [paths[o].start, paths[o].end];
            if (distToSegment(p, v[k], v[k + 1]) > reachMm) continue;
            hit = o;
            break;
          }
      if (hit < 0) continue;
      matched.add(n);
      union(pathsAt.get(n)![0], hit);
    }
  }
  const groups = new Map<number, { ok: boolean; minX: number; minY: number; maxX: number; maxY: number; members: number[] }>();
  paths.forEach((_, o) => {
    const q = boxes[o];
    const r = find(o);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = { ok: true, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, members: [] }));
    g.members.push(o);
    g.minX = Math.min(g.minX, q.minX);
    g.minY = Math.min(g.minY, q.minY);
    g.maxX = Math.max(g.maxX, q.maxX);
    g.maxY = Math.max(g.maxY, q.maxY);
  });
  for (const n of free) if (!matched.has(n)) groups.get(find(pathsAt.get(n)![0]))!.ok = false;
  for (const g of groups.values()) {
    if (!g.ok) continue;
    if (g.maxX - g.minX <= reachMm || g.maxY - g.minY <= reachMm) continue;
    for (const o of g.members) out.add(o);
  }
  return out;
}

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-18 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Union points closer than `tolMm` (grid neighbourhood); returns a representative id per point. */
function clusterPoints(pts: readonly Point2D[], tolMm: number): number[] {
  const tol = Math.max(tolMm, 1e-9);
  const cell = tol;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  pts.forEach((p, i) => {
    const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  });
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  pts.forEach((p, i) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const j of grid.get(key(cx + dx, cy + dy)) ?? []) {
          if (j > i && Math.hypot(pts[j].x - p.x, pts[j].y - p.y) <= tol) {
            const ri = find(i);
            const rj = find(j);
            if (ri !== rj) parent[rj] = ri;
          }
        }
  });
  return pts.map((_, i) => find(i));
}

/** Bridges of an undirected multigraph (parallel edges are a cycle), iterative Tarjan. */
function graphBridges(edges: ReadonlyArray<[number, number]>): boolean[] {
  const adj = new Map<number, Array<[number, number]>>();
  edges.forEach(([u, v], e) => {
    if (u === v) return;
    (adj.get(u) ?? adj.set(u, []).get(u)!).push([v, e]);
    (adj.get(v) ?? adj.set(v, []).get(v)!).push([u, e]);
  });
  const isBridge = new Array<boolean>(edges.length).fill(false);
  const disc = new Map<number, number>();
  const low = new Map<number, number>();
  let time = 0;
  for (const root of adj.keys()) {
    if (disc.has(root)) continue;
    const stack: Array<{ v: number; viaEdge: number; i: number }> = [{ v: root, viaEdge: -1, i: 0 }];
    disc.set(root, time);
    low.set(root, time++);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const list = adj.get(top.v)!;
      if (top.i < list.length) {
        const [w, e] = list[top.i++];
        if (e === top.viaEdge) continue;
        if (!disc.has(w)) {
          disc.set(w, time);
          low.set(w, time++);
          stack.push({ v: w, viaEdge: e, i: 0 });
        } else {
          low.set(top.v, Math.min(low.get(top.v)!, disc.get(w)!));
        }
      } else {
        stack.pop();
        if (stack.length > 0) {
          const parent = stack[stack.length - 1];
          low.set(parent.v, Math.min(low.get(parent.v)!, low.get(top.v)!));
          if (low.get(top.v)! > disc.get(parent.v)!) isBridge[top.viaEdge] = true;
        }
      }
    }
  }
  return isBridge;
}
