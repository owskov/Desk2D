/**
 * LASERCLEAN: parts of lines and arcs drawn on top of each other, and loose short stubs (laserclean-rester-01).
 *
 * Pure geometry on the cut objects only (the caller never passes engraving, bend or note objects, so those are never
 * merged with a cut). Two steps:
 *
 * 1. Partial overlaps. Straight spans on one carrier line, and arc spans on one carrier circle, are compared as
 *    intervals. Closed contours (circles, closed polylines, full arcs) are never changed: they only cover. Open lines,
 *    arcs and open polylines are cut back so every stretch is cut once. Every endpoint of every original object stays
 *    a node, so the shape of a contour never changes and a closed contour stays closed; a piece only gets a new end
 *    where another object already had one. Objects that are not on top of anything are returned unchanged.
 * 2. Loose stubs. An open line, arc or polyline no longer than the join tolerance is removed when one of its ends is
 *    free (no other object ends there). A short piece that links two other objects is part of the contour and stays;
 *    closed shapes (small holes) are never stubs.
 */
import { createId, type ArcEntity, type CadEntity, type LineEntity, type PolylineEntity } from '@core/index';
import type { Point2D, PolylineVertex } from '@geom/index';

const TWO_PI = Math.PI * 2;
const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
const norm = (a: number) => ((a % TWO_PI) + TWO_PI) % TWO_PI;

export type LaserLeftoverReason = 'duplicates' | 'tiny';

export interface LaserLeftoverOptions {
  /** Two spans closer than this (drawing units) lie on top of each other. */
  overlapTol: number;
  /** Cut back partial overlaps (the Duplicates rule). */
  trimOverlaps: boolean;
  /** Loose open pieces up to this length (drawing units) with a free end are removed (the Zero-length debris rule). */
  stubLength: number;
  removeStubs: boolean;
  /** Where an object starts and ends (open objects only). */
  endpointsOf: (e: CadEntity) => Point2D[];
  /** A closed shape: never cut back, never a stub. */
  isClosed: (e: CadEntity) => boolean;
}

export interface LaserLeftoverResult {
  /** The cut objects after both steps, in the input order (pieces where their object was). */
  entities: CadEntity[];
  /** Input objects that are gone completely: wholly on top of others, or a loose stub. */
  removed: Map<CadEntity, LaserLeftoverReason>;
  /** Input objects replaced by the pieces that are not on top of anything else. */
  replaced: Map<CadEntity, CadEntity[]>;
  /** Pieces created here (also in `entities`): piece → the input object it came from. */
  pieceSource: Map<CadEntity, CadEntity>;
}

// ---------------------------------------------------------------------------------------------
// Spans
// ---------------------------------------------------------------------------------------------

interface Span {
  id: number;
  owner: number;
  seg: number;
  ref: boolean;
  /** Start and end in the object's own direction (for a full circle both are unused). */
  a: Point2D;
  b: Point2D;
  arc: { c: Point2D; r: number; s: number; sweep: number; ccw: boolean } | null;
  full: boolean;
  len: number;
}

interface Owner {
  e: CadEntity;
  ref: boolean;
  len: number;
  spans: Span[];
}

function bulgeArc(p1: Point2D, p2: Point2D, bulge: number): { c: Point2D; r: number; s: number; sweep: number } | null {
  const chord = dist(p1, p2);
  if (!bulge || chord < 1e-12) return null;
  const theta = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const dx = (p2.x - p1.x) / chord;
  const dy = (p2.y - p1.y) / chord;
  const apothem = (chord / 2) * ((1 - bulge * bulge) / (2 * bulge));
  const c = { x: mid.x - dy * apothem, y: mid.y + dx * apothem };
  const a0 = Math.atan2(p1.y - c.y, p1.x - c.x);
  return theta > 0 ? { c, r, s: a0, sweep: theta } : { c, r, s: a0 + theta, sweep: -theta };
}

function arcCcw(e: ArcEntity): { s: number; sweep: number } {
  const s0 = e.clockwise ? e.endAngle : e.startAngle;
  const e0 = e.clockwise ? e.startAngle : e.endAngle;
  let sweep = (e0 - s0) % TWO_PI;
  if (sweep <= 1e-12) sweep += TWO_PI;
  return { s: s0, sweep };
}

const onCircle = (c: Point2D, r: number, ang: number): Point2D => ({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });

function buildOwner(e: CadEntity, closed: boolean, nextId: () => number, index: number): Owner | null {
  const spans: Span[] = [];
  const straight = (seg: number, a: Point2D, b: Point2D) => {
    const len = dist(a, b);
    if (len > 0) spans.push({ id: nextId(), owner: index, seg, ref: closed, a, b, arc: null, full: false, len });
  };
  const curved = (seg: number, c: Point2D, r: number, s: number, sweep: number, ccw: boolean, a: Point2D, b: Point2D, full: boolean) => {
    if (r > 0 && sweep > 0) spans.push({ id: nextId(), owner: index, seg, ref: closed, a, b, arc: { c, r, s: norm(s), sweep: Math.min(sweep, TWO_PI), ccw }, full, len: r * Math.min(sweep, TWO_PI) });
  };
  if (e.type === 'line') straight(0, e.p1, e.p2);
  else if (e.type === 'circle') curved(0, e.center, e.radius, 0, TWO_PI, true, e.center, e.center, true);
  else if (e.type === 'arc') {
    const { s, sweep } = arcCcw(e);
    curved(0, e.center, e.radius, s, sweep, true, onCircle(e.center, e.radius, s), onCircle(e.center, e.radius, s + sweep), closed);
  } else if (e.type === 'polyline') {
    const v = e.vertices;
    const n = e.closed ? v.length : v.length - 1;
    for (let i = 0; i < n; i++) {
      const p = v[i];
      const q = v[(i + 1) % v.length];
      const g = p.bulge ? bulgeArc(p, q, p.bulge) : null;
      if (g) curved(i, g.c, g.r, g.s, g.sweep, (p.bulge ?? 0) > 0, p, q, false);
      else straight(i, p, q);
    }
  } else return null;
  if (spans.length === 0) return null;
  return { e, ref: closed, len: spans.reduce((s, x) => s + x.len, 0), spans };
}

// ---------------------------------------------------------------------------------------------
// Pair search (a coarse grid along each span)
// ---------------------------------------------------------------------------------------------

function overlapStraight(a: Span, b: Span, tol: number): boolean {
  const ux = (a.b.x - a.a.x) / a.len;
  const uy = (a.b.y - a.a.y) / a.len;
  const tb1 = (b.a.x - a.a.x) * ux + (b.a.y - a.a.y) * uy;
  const tb2 = (b.b.x - a.a.x) * ux + (b.b.y - a.a.y) * uy;
  const lo = Math.max(0, Math.min(tb1, tb2));
  const hi = Math.min(a.len, Math.max(tb1, tb2));
  if (hi - lo <= tol) return false;
  const span = tb2 - tb1;
  const perp = (t: number) => {
    const u = Math.abs(span) > 1e-12 ? Math.max(0, Math.min(1, (t - tb1) / span)) : 0.5;
    const px = b.a.x + (b.b.x - b.a.x) * u - a.a.x;
    const py = b.a.y + (b.b.y - b.a.y) * u - a.a.y;
    return Math.abs(-uy * px + ux * py);
  };
  return perp(lo) <= tol && perp(hi) <= tol;
}

function angularOverlap(a: { s: number; sweep: number }, b: { s: number; sweep: number }): number {
  const d = norm(b.s - a.s);
  const part = (lo: number, hi: number) => Math.max(0, Math.min(a.sweep, hi) - Math.max(0, lo));
  return part(d, d + b.sweep) + part(d - TWO_PI, d - TWO_PI + b.sweep);
}

function overlapArc(a: Span, b: Span, tol: number): boolean {
  const A = a.arc!;
  const B = b.arc!;
  if (dist(A.c, B.c) + Math.abs(A.r - B.r) > tol) return false;
  return angularOverlap(A, B) * Math.min(A.r, B.r) > tol;
}

function spanSamples(s: Span, step: number): Point2D[] {
  const n = Math.min(4096, Math.max(1, Math.ceil(s.len / step)));
  const out: Point2D[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    if (s.arc) out.push(onCircle(s.arc.c, s.arc.r, s.arc.s + s.arc.sweep * f));
    else out.push({ x: s.a.x + (s.b.x - s.a.x) * f, y: s.a.y + (s.b.y - s.a.y) * f });
  }
  return out;
}

/** Groups of spans that lie on top of each other (connected through pairwise overlaps). */
function overlapGroups(spans: Span[], tol: number): Span[][] {
  if (spans.length < 2) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of spans) {
    for (const p of s.arc ? [{ x: s.arc.c.x - s.arc.r, y: s.arc.c.y - s.arc.r }, { x: s.arc.c.x + s.arc.r, y: s.arc.c.y + s.arc.r }] : [s.a, s.b]) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  const cell = Math.max(Math.max(maxX - minX, maxY - minY) / 256, tol * 16, 1e-9);
  const grid = new Map<string, Span[]>();
  const cellsOf = (s: Span): Set<string> => {
    const keys = new Set<string>();
    const pad = cell / 2 + tol;
    for (const p of spanSamples(s, cell / 2)) {
      for (let x = Math.floor((p.x - pad) / cell); x <= Math.floor((p.x + pad) / cell); x++) {
        for (let y = Math.floor((p.y - pad) / cell); y <= Math.floor((p.y + pad) / cell); y++) keys.add(`${x},${y}`);
      }
    }
    return keys;
  };
  const parent = spans.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const index = new Map(spans.map((s, i) => [s, i]));
  const tested = new Set<number>();
  for (const s of spans) {
    tested.clear();
    for (const k of cellsOf(s)) {
      const bucket = grid.get(k);
      if (bucket) {
        for (const o of bucket) {
          if (tested.has(o.id) || o.owner === s.owner || Boolean(o.arc) !== Boolean(s.arc) || (o.ref && s.ref)) continue;
          tested.add(o.id);
          if (s.arc ? overlapArc(s, o, tol) : overlapStraight(s, o, tol) || overlapStraight(o, s, tol)) {
            const ra = find(index.get(s)!);
            const rb = find(index.get(o)!);
            if (ra !== rb) parent[ra] = rb;
          }
        }
        bucket.push(s);
      } else grid.set(k, [s]);
    }
  }
  const groups = new Map<number, Span[]>();
  spans.forEach((s, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(s);
    else groups.set(r, [s]);
  });
  return [...groups.values()].filter((g) => g.length > 1 && g.some((s) => !s.ref));
}

// ---------------------------------------------------------------------------------------------
// Cutting back one group
// ---------------------------------------------------------------------------------------------

/** A kept stretch in the object's own direction; `bulge` 0 = straight. */
interface SubPiece {
  a: Point2D;
  b: Point2D;
  bulge: number;
}

interface Cluster {
  pos: number;
  pt: Point2D;
}

interface NodeIndex {
  /** Is there, near `p`, a vertex of an object that does not belong to these spans? */
  isNode(p: Point2D, spanKeys: ReadonlySet<string>, tol: number): boolean;
  /** A vertex near `p` of an object outside these spans (so a piece meets it exactly), else null. */
  outside(p: Point2D, spanKeys: ReadonlySet<string>, tol: number): Point2D | null;
}

/**
 * Every vertex of every cut object, with what it joins: a line or arc end belongs to its one span; a polyline vertex
 * belongs to the segments before and after it. A vertex is "inside" a group when every segment it joins is in it.
 */
function buildNodeIndex(owners: (Owner | null)[], entities: CadEntity[], endpointsOf: (e: CadEntity) => Point2D[], cell: number): NodeIndex {
  interface Rec { p: Point2D; keys: string[] }
  const grid = new Map<string, Rec[]>();
  const add = (p: Point2D, keys: string[]) => {
    const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
    const arr = grid.get(k);
    if (arr) arr.push({ p, keys });
    else grid.set(k, [{ p, keys }]);
  };
  entities.forEach((e, i) => {
    const o = owners[i];
    if (e.type === 'polyline') {
      const v = e.vertices;
      const n = v.length;
      for (let j = 0; j < n; j++) {
        const keys: string[] = [];
        if (j > 0 || e.closed) keys.push(`${i}:${(j - 1 + n) % n}`);
        if (j < n - 1 || e.closed) keys.push(`${i}:${j}`);
        add(v[j], keys);
      }
      return;
    }
    if (o) {
      for (const s of o.spans) if (!s.full) {
        add(s.a, [`${i}:${s.seg}`]);
        add(s.b, [`${i}:${s.seg}`]);
      }
      return;
    }
    for (const p of endpointsOf(e)) add(p, [`${i}:x`]);
  });
  /** The nearest vertex within `tol` that `fn` accepts. */
  const near = (p: Point2D, tol: number, fn: (r: Rec) => boolean): Rec | null => {
    const r = Math.max(1, Math.ceil(tol / cell));
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    let best: Rec | null = null;
    let bestD = Infinity;
    for (let x = cx - r; x <= cx + r; x++) {
      for (let y = cy - r; y <= cy + r; y++) {
        for (const rec of grid.get(`${x},${y}`) ?? []) {
          const d = dist(rec.p, p);
          if (d <= tol && d < bestD && fn(rec)) {
            best = rec;
            bestD = d;
          }
        }
      }
    }
    return best;
  };
  const foreign = (keys: ReadonlySet<string>) => (rec: Rec) => rec.keys.some((k) => !keys.has(k));
  return {
    isNode: (p, keys, tol) => near(p, tol, foreign(keys)) !== null,
    outside: (p, keys, tol) => near(p, tol, foreign(keys))?.p ?? null,
  };
}

const spanKey = (s: Span) => `${s.owner}:${s.seg}`;

/**
 * Pieces of each trimmable span of the group: span id → kept stretches (in the span's own direction), for the spans
 * that change. A span that keeps its whole length is not in the map.
 */
function cutBackGroup(group: Span[], owners: (Owner | null)[], nodes: NodeIndex, tol: number): Map<number, SubPiece[]> {
  const keys = new Set(group.map(spanKey));
  const out = new Map<number, SubPiece[]>();
  const priority = (s: Span) => owners[s.owner]!.len;
  const better = (x: Span, y: Span) => priority(x) > priority(y) + 1e-12 || (Math.abs(priority(x) - priority(y)) <= 1e-12 && x.owner < y.owner);
  const curved = Boolean(group[0].arc);
  const carrier = group.find((s) => s.ref && s.full) ?? group.reduce((m, s) => (s.len > m.len ? s : m), group[0]);

  // Breakpoints along the carrier: every span end.
  const ends: { pos: number; pt: Point2D; span: Span; which: 'a' | 'b' }[] = [];
  const posOf = (p: Point2D): number => {
    if (curved) return norm(Math.atan2(p.y - carrier.arc!.c.y, p.x - carrier.arc!.c.x));
    const ux = (carrier.b.x - carrier.a.x) / carrier.len;
    const uy = (carrier.b.y - carrier.a.y) / carrier.len;
    return (p.x - carrier.a.x) * ux + (p.y - carrier.a.y) * uy;
  };
  for (const s of group) {
    if (s.full) continue;
    ends.push({ pos: posOf(s.a), pt: s.a, span: s, which: 'a' }, { pos: posOf(s.b), pt: s.b, span: s, which: 'b' });
  }
  ends.sort((x, y) => x.pos - y.pos);
  const step = curved ? tol / carrier.arc!.r : tol;
  const clusters: Cluster[] = [];
  const clusterOf = new Map<string, number>();
  const members: Point2D[][] = [];
  let prev = -Infinity;
  for (const e of ends) {
    if (clusters.length === 0 || e.pos - prev > step) {
      clusters.push({ pos: e.pos, pt: e.pt });
      members.push([e.pt]);
    } else members[members.length - 1].push(e.pt);
    prev = e.pos;
    clusterOf.set(`${e.span.id}${e.which}`, clusters.length - 1);
  }
  if (curved && clusters.length > 1 && clusters[0].pos + TWO_PI - clusters[clusters.length - 1].pos <= step) {
    // The last breakpoint is the same place as the first one, across angle 0.
    const lastIdx = clusters.length - 1;
    members[0].push(...members[lastIdx]);
    for (const [k, v] of clusterOf) if (v === lastIdx) clusterOf.set(k, 0);
    clusters.pop();
    members.pop();
  }
  const n = clusters.length;
  if (n < 2) return out;
  // Each place takes the exact point of an object outside the group when there is one, so the piece meets it.
  clusters.forEach((c, i) => {
    let best = Infinity;
    for (const p of members[i]) {
      const o = nodes.outside(p, keys, tol);
      if (o && dist(o, p) < best) {
        best = dist(o, p);
        c.pt = o;
      }
    }
  });
  const intervals = curved ? n : n - 1;
  /** The place after interval i (intervals run from place i to place i + 1). */
  const after = (i: number) => (curved ? (i + 1) % n : i + 1);
  const sweepOf = (i: number) => (curved ? norm(clusters[(i + 1) % n].pos - clusters[i].pos) || TWO_PI : 0);

  /** The intervals a span covers, in its own direction. */
  const order = (s: Span): number[] => {
    if (s.full) return Array.from({ length: intervals }, (_, i) => i);
    const k0 = clusterOf.get(`${s.id}a`)!;
    const k1 = clusterOf.get(`${s.id}b`)!;
    if (!curved) {
      const lo = Math.min(k0, k1);
      const hi = Math.max(k0, k1);
      const list = Array.from({ length: hi - lo }, (_, i) => lo + i);
      return k0 <= k1 ? list : list.reverse();
    }
    // Arc spans go counter-clockwise from their CCW start; a, b are in the object's own direction.
    const ccwStart = s.arc!.ccw ? k0 : k1;
    const ccwEnd = s.arc!.ccw ? k1 : k0;
    const steps = (ccwEnd - ccwStart + n) % n || n;
    const list = Array.from({ length: steps }, (_, j) => (ccwStart + j) % n);
    return s.arc!.ccw ? list : list.reverse();
  };
  const orders = new Map(group.map((s) => [s.id, order(s)]));
  const cutBy = new Array<Span | null>(intervals).fill(null);
  const covered = new Array<boolean>(intervals).fill(false);
  for (const s of group) {
    for (const i of orders.get(s.id)!) {
      if (s.ref) covered[i] = true;
      else if (!cutBy[i] || better(s, cutBy[i]!)) cutBy[i] = s;
    }
  }
  for (const s of group) {
    if (s.ref) continue;
    const list = orders.get(s.id)!;
    const forward = curved ? s.arc!.ccw : clusterOf.get(`${s.id}a`)! <= clusterOf.get(`${s.id}b`)!;
    const pieces: SubPiece[] = [];
    let run: number[] = [];
    const flush = () => {
      if (run.length === 0) return;
      const first = run[0];
      const last = run[run.length - 1];
      // Boundaries of an interval i: clusters i and i+1, in the span's direction.
      const startCl = forward ? first : after(first);
      const endCl = forward ? after(last) : last;
      const sweep = curved ? run.reduce((sum, i) => sum + sweepOf(i), 0) : 0;
      pieces.push({ a: clusters[startCl].pt, b: clusters[endCl].pt, bulge: curved ? Math.tan(((forward ? 1 : -1) * sweep) / 4) : 0 });
      run = [];
    };
    for (let j = 0; j < list.length; j++) {
      const i = list[j];
      const mine = !covered[i] && cutBy[i] === s;
      if (!mine) {
        flush();
        continue;
      }
      if (run.length > 0) {
        // The place between the previous interval and this one: split there when another object ends there.
        const between = forward ? i : after(i);
        if (nodes.isNode(clusters[between].pt, keys, tol)) flush();
      }
      run.push(i);
    }
    flush();
    // Nothing of it lies on top of another object: it stays exactly as drawn.
    if (pieces.length === 1 && list.length > 0 && list.every((i) => !covered[i] && cutBy[i] === s)) continue;
    out.set(s.id, pieces);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pieces back to objects
// ---------------------------------------------------------------------------------------------

function strip<T extends CadEntity>(e: T): T {
  const copy = { ...e } as T & Record<string, unknown>;
  delete copy.filletMemory;
  delete copy.wallJamb;
  delete copy.slotMeta;
  delete copy.nestedOutput;
  return copy;
}

function piecesToEntities(o: Owner, subs: SubPiece[][], eps: number): CadEntity[] {
  const e = o.e;
  const all = subs.flat();
  if (e.type === 'line') return all.map((p) => ({ ...strip(e), id: createId(), p1: p.a, p2: p.b }) as LineEntity);
  if (e.type === 'arc') {
    return all.map((p) => {
      const sa = Math.atan2(p.a.y - e.center.y, p.a.x - e.center.x);
      const sb = Math.atan2(p.b.y - e.center.y, p.b.x - e.center.x);
      return { ...strip(e), id: createId(), clockwise: false, startAngle: p.bulge >= 0 ? sa : sb, endAngle: p.bulge >= 0 ? sb : sa } as ArcEntity;
    });
  }
  if (e.type !== 'polyline') return [];
  // Consecutive stretches that meet become one polyline again.
  const chains: SubPiece[][] = [];
  for (const p of all) {
    const last = chains[chains.length - 1];
    if (last && dist(last[last.length - 1].b, p.a) <= eps) last.push(p);
    else chains.push([p]);
  }
  return chains.map((c) => {
    const vertices: PolylineVertex[] = c.map((p) => ({ x: p.a.x, y: p.a.y, bulge: p.bulge }));
    const end = c[c.length - 1].b;
    vertices.push({ x: end.x, y: end.y, bulge: 0 });
    return { ...strip(e), id: createId(), closed: false, vertices } as PolylineEntity;
  });
}

// ---------------------------------------------------------------------------------------------
// Loose stubs
// ---------------------------------------------------------------------------------------------

function openLength(e: CadEntity): number {
  if (e.type === 'line') return dist(e.p1, e.p2);
  if (e.type === 'arc') return e.radius * arcCcw(e).sweep;
  if (e.type === 'polyline') {
    let sum = 0;
    for (let i = 0; i < e.vertices.length - 1; i++) {
      const p = e.vertices[i];
      const q = e.vertices[i + 1];
      const g = p.bulge ? bulgeArc(p, q, p.bulge) : null;
      sum += g ? g.r * g.sweep : dist(p, q);
    }
    return sum;
  }
  return Infinity;
}

function removeStubs(list: CadEntity[], opts: LaserLeftoverOptions): Set<CadEntity> {
  const gone = new Set<CadEntity>();
  const max = opts.stubLength;
  if (!(max > 0)) return gone;
  const cell = Math.max(max * 2, 1e-9);
  for (let round = 0; round < 8; round++) {
    const live = list.filter((e) => !gone.has(e));
    const grid = new Map<string, { p: Point2D; e: CadEntity }[]>();
    for (const e of live) {
      if (opts.isClosed(e)) continue;
      for (const p of opts.endpointsOf(e)) {
        const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
        const arr = grid.get(k);
        if (arr) arr.push({ p, e });
        else grid.set(k, [{ p, e }]);
      }
    }
    /** Another object ends at `p` (closer to `p` than to the stub's other end `q`). */
    const attached = (self: CadEntity, p: Point2D, q: Point2D): boolean => {
      const cx = Math.floor(p.x / cell);
      const cy = Math.floor(p.y / cell);
      for (let x = cx - 1; x <= cx + 1; x++) {
        for (let y = cy - 1; y <= cy + 1; y++) {
          for (const r of grid.get(`${x},${y}`) ?? []) {
            if (r.e === self) continue;
            const d = dist(r.p, p);
            if (d <= max && d < dist(r.p, q)) return true;
          }
        }
      }
      return false;
    };
    let changed = false;
    for (const e of live) {
      if ((e.type !== 'line' && e.type !== 'arc' && e.type !== 'polyline') || opts.isClosed(e)) continue;
      if (openLength(e) > max) continue;
      const ends = opts.endpointsOf(e);
      if (ends.length !== 2) continue;
      if (attached(e, ends[0], ends[1]) && attached(e, ends[1], ends[0])) continue;
      gone.add(e);
      changed = true;
    }
    if (!changed) break;
  }
  return gone;
}

// ---------------------------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------------------------

export function resolveLaserLeftovers(entities: CadEntity[], opts: LaserLeftoverOptions): LaserLeftoverResult {
  const removed = new Map<CadEntity, LaserLeftoverReason>();
  const replaced = new Map<CadEntity, CadEntity[]>();
  const pieceSource = new Map<CadEntity, CadEntity>();
  const tol = Math.max(opts.overlapTol, 1e-12);
  let list: CadEntity[] = entities;

  if (opts.trimOverlaps && entities.length > 1) {
    let next = 0;
    const nextId = () => next++;
    const owners = entities.map((e, i) => buildOwner(e, opts.isClosed(e), nextId, i));
    const spans = owners.flatMap((o) => o?.spans ?? []);
    const groups = [...overlapGroups(spans.filter((s) => !s.arc), tol), ...overlapGroups(spans.filter((s) => s.arc), tol)];
    if (groups.length > 0) {
      const nodes = buildNodeIndex(owners, entities, opts.endpointsOf, Math.max(tol * 4, 1e-9));
      const changedSpans = new Map<number, SubPiece[]>();
      for (const g of groups) for (const [id, pieces] of cutBackGroup(g, owners, nodes, tol)) changedSpans.set(id, pieces);
      list = [];
      entities.forEach((e, i) => {
        const o = owners[i];
        if (!o || o.ref || !o.spans.some((s) => changedSpans.has(s.id))) {
          list.push(e);
          return;
        }
        // Only a polyline has more than one span: its other segments stay as drawn.
        const subs = o.spans.map((s) => changedSpans.get(s.id) ?? [{ a: s.a, b: s.b, bulge: e.type === 'polyline' ? e.vertices[s.seg].bulge ?? 0 : 0 }]);
        const pieces = piecesToEntities(o, subs, tol * 1e-3);
        if (pieces.length === 0) {
          removed.set(e, 'duplicates');
          return;
        }
        replaced.set(e, pieces);
        for (const p of pieces) {
          pieceSource.set(p, e);
          list.push(p);
        }
      });
    }
  }

  if (opts.removeStubs) {
    const stubs = removeStubs(list, opts);
    if (stubs.size > 0) {
      list = list.filter((e) => !stubs.has(e));
      for (const s of stubs) {
        const src = pieceSource.get(s);
        if (!src) {
          removed.set(s, 'tiny');
          continue;
        }
        pieceSource.delete(s);
        const left = (replaced.get(src) ?? []).filter((p) => p !== s);
        if (left.length > 0) replaced.set(src, left);
        else {
          replaced.delete(src);
          removed.set(src, 'tiny');
        }
      }
    }
  }
  return { entities: list, removed, replaced, pieceSource };
}
