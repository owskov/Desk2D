/**
 * Pure view helpers for the Split Parts studio map and close-up (no React, no DOM).
 * Display-only: they never influence which geometry the part detection exports.
 */

/** Map viewport: world-space centre + world units per screen pixel (uniform, matches the canvas aspect ratio). */
export interface MapView {
  cx: number;
  cy: number;
  upp: number;
}

export interface PlainBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PlainPoint {
  x: number;
  y: number;
}

/** Fit a world bbox into a `w`×`h` px canvas leaving `marginPx` free on every side. */
export function fitViewToBBox(b: PlainBBox, w: number, h: number, marginPx: number): MapView {
  const bw = Math.max(1e-6, b.maxX - b.minX);
  const bh = Math.max(1e-6, b.maxY - b.minY);
  const aw = Math.max(16, w - marginPx * 2);
  const ah = Math.max(16, h - marginPx * 2);
  return {
    cx: (b.minX + b.maxX) / 2,
    cy: (b.minY + b.maxY) / 2,
    upp: Math.max(bw / aw, bh / ah, 1e-9),
  };
}

/** SVG `points` attribute for one preview polyline (world Y flipped to SVG Y). Built once per analysis, never per frame. */
export function polylinePointsAttr(pl: ReadonlyArray<PlainPoint>): string {
  let out = '';
  for (let i = 0; i < pl.length; i++) {
    if (i > 0) out += ' ';
    out += `${pl[i].x.toFixed(3)},${(-pl[i].y).toFixed(3)}`;
  }
  return out;
}

export type CloseUpKind = 'outer' | 'hole' | 'inner';

/**
 * Classify a part's preview polylines for the close-up drawing (display only — never affects export):
 * - a closed polyline is outline when it reaches the part bbox, otherwise a hole / cut-out;
 * - open pieces form a planar segment graph: points closer than the join tolerance share a node, segments
 *   are split where a vertex lies on them (T-junctions connect), identical segments are merged (a line drawn
 *   twice counts once) and loose ends within a small gap of another piece are bridged (sloppy corners close);
 * - each connected group's outer boundary is walked from its lowest-left node, always turning as far right as
 *   possible: segments passed exactly once are boundary; chords (bend lines) are never passed, dangling and
 *   bridging lines are passed twice. A boundary reaching the part bbox is outline, otherwise a hole. Segments
 *   the outer walk never touched are walked again; boundaries found there are holes (a hole tied to the
 *   outline by a line);
 * - a piece takes the kind covering most of its length, otherwise it is an inner line;
 * - an open group without any boundary that spans the part is a broken outline, unless a closed outline
 *   spanning the part exists (then e.g. X cross-breaks stay inner lines);
 * - if nothing qualifies as outline, the largest piece is used.
 */
export function classifyCloseUpPolylines(polylines: ReadonlyArray<ReadonlyArray<PlainPoint>>, bbox: PlainBBox): CloseUpKind[] {
  const n = polylines.length;
  const kinds: CloseUpKind[] = new Array(n).fill('inner');
  if (n === 0) return kinds;
  const diag = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
  const tol = Math.max(1e-9, diag * 1e-4);
  const snap = Math.max(1e-9, diag * 1e-6);
  const gapTol = Math.max(tol, diag * 0.005);
  const near = (a: PlainPoint, b: PlainPoint) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
  const touchesEdge = (b: PlainBBox) =>
    b.minX - bbox.minX <= tol || b.minY - bbox.minY <= tol || bbox.maxX - b.maxX <= tol || bbox.maxY - b.maxY <= tol;
  const spansPart = (b: PlainBBox) =>
    b.minX - bbox.minX <= tol && b.minY - bbox.minY <= tol && bbox.maxX - b.maxX <= tol && bbox.maxY - b.maxY <= tol;
  const emptyBox = (): PlainBBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
  const grow = (box: PlainBBox, p: PlainPoint) => {
    if (p.x < box.minX) box.minX = p.x;
    if (p.y < box.minY) box.minY = p.y;
    if (p.x > box.maxX) box.maxX = p.x;
    if (p.y > box.maxY) box.maxY = p.y;
  };

  // 1) Closed polylines
  const open: number[] = [];
  const closed: number[] = [];
  let hasOutline = false;
  for (let i = 0; i < n; i++) {
    const pl = polylines[i];
    if (pl.length < 2) {
      kinds[i] = 'outer';
      continue;
    }
    if (pl.length >= 3 && near(pl[0], pl[pl.length - 1])) {
      const box = emptyBox();
      for (const p of pl) grow(box, p);
      kinds[i] = touchesEdge(box) ? 'outer' : 'hole';
      if (spansPart(box)) hasOutline = true;
      closed.push(i);
    } else {
      open.push(i);
    }
  }
  if (open.length > 0) hasOutline = classifyOpenPieces(polylines, open, closed, kinds, { tol, snap, gapTol, touchesEdge, spansPart, emptyBox, grow }, hasOutline);

  // Nothing reads as outline: use the largest piece
  if (!kinds.includes('outer')) {
    let best = -1;
    let bestArea = -1;
    for (let i = 0; i < n; i++) {
      const box = emptyBox();
      for (const p of polylines[i]) grow(box, p);
      const area = (box.maxX - box.minX) * (box.maxY - box.minY);
      if (area > bestArea) {
        bestArea = area;
        best = i;
      }
    }
    if (best >= 0) kinds[best] = 'outer';
  }
  return kinds;
}

interface ClassifyCtx {
  tol: number;
  snap: number;
  gapTol: number;
  touchesEdge: (b: PlainBBox) => boolean;
  spansPart: (b: PlainBBox) => boolean;
  emptyBox: () => PlainBBox;
  grow: (box: PlainBBox, p: PlainPoint) => void;
}

/** Planar-graph classification of the open pieces (see classifyCloseUpPolylines). Returns the updated hasOutline. */
function classifyOpenPieces(
  polylines: ReadonlyArray<ReadonlyArray<PlainPoint>>,
  open: readonly number[],
  closed: readonly number[],
  kinds: CloseUpKind[],
  ctx: ClassifyCtx,
  hasOutlineIn: boolean,
): boolean {
  const { tol, snap, gapTol, touchesEdge, spansPart, emptyBox, grow } = ctx;
  let hasOutline = hasOutlineIn;
  let diagLen = 0;
  // Grid cells are counted from a local origin: absolute cell indices beyond 2^53 would stop incrementing
  let ox = 0;
  let oy = 0;
  {
    const box = emptyBox();
    for (const i of open) for (const p of polylines[i]) grow(box, p);
    diagLen = Math.hypot(box.maxX - box.minX, box.maxY - box.minY);
    ox = box.minX;
    oy = box.minY;
  }

  // Join tolerance: tol, but never more than a quarter of the shortest segment (dense sampled outlines)
  let minSeg = Infinity;
  type Raw = { a: PlainPoint; b: PlainPoint; piece: number };
  const raw: Raw[] = [];
  for (const i of open) {
    const pl = polylines[i];
    for (let j = 0; j + 1 < pl.length; j++) {
      const l = Math.hypot(pl[j + 1].x - pl[j].x, pl[j + 1].y - pl[j].y);
      if (l > snap && l < minSeg) minSeg = l;
      raw.push({ a: pl[j], b: pl[j + 1], piece: i });
    }
  }
  const jt = Math.max(snap, Math.min(tol, minSeg * 0.25));

  // Canonical nodes: points closer than jt share one node, also across grid-cell borders
  const canonCells = new Map<string, Array<{ p: PlainPoint; id: string }>>();
  const canonCache = new Map<PlainPoint, string>();
  let nextId = 0;
  const keyOf = (p: PlainPoint): string => {
    const cached = canonCache.get(p);
    if (cached !== undefined) return cached;
    const cx = Math.floor((p.x - ox) / jt);
    const cy = Math.floor((p.y - oy) / jt);
    let found: { p: PlainPoint; id: string } | null = null;
    for (let dx = -1; dx <= 1 && !found; dx++) {
      for (let dy = -1; dy <= 1 && !found; dy++) {
        const list = canonCells.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (const c of list) {
          if (Math.abs(c.p.x - p.x) <= jt && Math.abs(c.p.y - p.y) <= jt) {
            found = c;
            break;
          }
        }
      }
    }
    if (!found) {
      found = { p, id: `v${nextId++}` };
      const k = `${cx},${cy}`;
      const list = canonCells.get(k);
      if (list) list.push(found);
      else canonCells.set(k, [found]);
    }
    canonCache.set(p, found.id);
    return found.id;
  };

  // Vertex grid for near-linear splitting
  const cell = Math.max(gapTol * 2, diagLen / 256, 1e-9);
  const grid = new Map<string, PlainPoint[]>();
  for (const i of open) {
    for (const p of polylines[i]) {
      const k = `${Math.floor((p.x - ox) / cell)},${Math.floor((p.y - oy) / cell)}`;
      const list = grid.get(k);
      if (list) list.push(p);
      else grid.set(k, [p]);
    }
  }
  // Work budget for the vertex search: pathological input (e.g. tens of thousands of lines all crossing
  // the part) degrades to fewer T-junction splits instead of freezing the dialog
  let work = 0;
  const WORK_BUDGET = 4e6;
  /** Visit every vertex in the cells within one cell of segment a–b (cell ≥ 2·jt, so nothing near it is missed). */
  const visitNear = (a: PlainPoint, b: PlainPoint, fn: (v: PlainPoint) => void) => {
    if (work > WORK_BUDGET) return;
    const x0 = Math.floor((Math.min(a.x, b.x) - ox) / cell) - 1;
    const x1 = Math.floor((Math.max(a.x, b.x) - ox) / cell) + 1;
    const y0 = Math.floor((Math.min(a.y, b.y) - oy) / cell) - 1;
    const y1 = Math.floor((Math.max(a.y, b.y) - oy) / cell) + 1;
    if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 64) {
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const list = grid.get(`${cx},${cy}`);
          work++;
          if (list) {
            work += list.length;
            for (const v of list) fn(v);
          }
        }
      }
      return;
    }
    // Long diagonal: walk the cells along the segment only (half-cell steps, 3×3 around each)
    const seen = new Set<string>();
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (cell * 0.5));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const cx = Math.floor((a.x + t * (b.x - a.x) - ox) / cell);
      const cy = Math.floor((a.y + t * (b.y - a.y) - oy) / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const k = `${cx + dx},${cy + dy}`;
          if (seen.has(k)) continue;
          seen.add(k);
          const list = grid.get(k);
          work++;
          if (list) {
            work += list.length;
            for (const v of list) fn(v);
          }
        }
      }
    }
  };

  type Seg = { ka: string; kb: string; a: PlainPoint; b: PlainPoint; pieces: number[]; len: number };
  const segs: Seg[] = [];
  const segByKey = new Map<string, Seg>();
  const addSeg = (a: PlainPoint, b: PlainPoint, pieces: readonly number[]) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka === kb) return;
    const k = ka < kb ? `${ka}#${kb}` : `${kb}#${ka}`;
    const existing = segByKey.get(k);
    if (existing) {
      for (const pc of pieces) if (!existing.pieces.includes(pc)) existing.pieces.push(pc);
      return;
    }
    const seg: Seg = { ka, kb, a, b, pieces: [...pieces], len: Math.hypot(b.x - a.x, b.y - a.y) };
    segByKey.set(k, seg);
    segs.push(seg);
  };

  // Loose ends (degree 1) within gapTol of another piece, roughly straight ahead of the end, get a connector
  // owned by no piece. Sideways neighbours (parallel bend lines, "=" strokes) and ends that already sit on a
  // closed outline are never joined.
  const endDeg = new Map<string, number>();
  const endPos = new Map<string, PlainPoint>();
  const endFrom = new Map<string, PlainPoint>();
  for (const r of raw) {
    for (const [p, o] of [[r.a, r.b], [r.b, r.a]] as const) {
      const k = keyOf(p);
      endDeg.set(k, (endDeg.get(k) ?? 0) + 1);
      endPos.set(k, p);
      endFrom.set(k, o);
    }
  }
  const looseEnds: Array<{ p: PlainPoint; from: PlainPoint }> = [];
  for (const [k, d] of endDeg) if (d === 1) looseEnds.push({ p: endPos.get(k)!, from: endFrom.get(k)! });
  const connectors: Array<[PlainPoint, PlainPoint]> = [];
  const extraCuts: PlainPoint[] = [];
  const closestOn = (p: PlainPoint, a: PlainPoint, b: PlainPoint): PlainPoint | null => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return null;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return { x: a.x + t * dx, y: a.y + t * dy };
  };
  if (looseEnds.length <= 64) {
    for (const { p, from } of looseEnds) {
      const kp = keyOf(p);
      const ul = Math.hypot(p.x - from.x, p.y - from.y);
      if (ul === 0) continue;
      const ux = (p.x - from.x) / ul;
      const uy = (p.y - from.y) / ul;
      let best: PlainPoint | null = null;
      let bestD = Infinity;
      for (const r of raw) {
        if (keyOf(r.a) === kp || keyOf(r.b) === kp) continue;
        const q = closestOn(p, r.a, r.b);
        if (!q) continue;
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d >= bestD || d > gapTol) continue;
        // Only along the end's own line (|cos| ≥ 0.5): closes gaps and overshoots, not side-by-side lines
        if (d > jt && Math.abs(((q.x - p.x) * ux + (q.y - p.y) * uy) / d) < 0.5) continue;
        bestD = d;
        best = q;
      }
      if (!best || bestD <= jt) continue;
      // An end that is at least as close to a closed outline stays as drawn
      let blocked = false;
      for (const ci of closed) {
        const pl = polylines[ci];
        for (let j = 0; j + 1 < pl.length && !blocked; j++) {
          const q = closestOn(p, pl[j], pl[j + 1]);
          if (q && Math.hypot(q.x - p.x, q.y - p.y) <= bestD) blocked = true;
        }
        if (blocked) break;
      }
      if (blocked) continue;
      connectors.push([p, best]);
      extraCuts.push(best);
    }
  }

  // Split each segment where a vertex lies on it (T-junctions, duplicates with different subdivision)
  for (const r of raw) {
    const { a, b } = r;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const cuts: Array<{ t: number; p: PlainPoint }> = [];
    const test = (v: PlainPoint) => {
      const t = ((v.x - a.x) * dx + (v.y - a.y) * dy) / len2;
      if (t <= 1e-9 || t >= 1 - 1e-9) return;
      if (Math.abs(a.x + t * dx - v.x) <= jt && Math.abs(a.y + t * dy - v.y) <= jt) cuts.push({ t, p: v });
    };
    visitNear(a, b, test);
    for (const v of extraCuts) test(v);
    cuts.sort((u, w) => u.t - w.t);
    let prev = a;
    for (const c of cuts) {
      addSeg(prev, c.p, [r.piece]);
      prev = c.p;
    }
    addSeg(prev, b, [r.piece]);
  }
  for (const [p, q] of connectors) addSeg(p, q, []);

  // Half-edge adjacency
  type Half = { seg: number; angle: number; to: string; backAngle: number };
  const adj = new Map<string, Half[]>();
  const pos = new Map<string, PlainPoint>();
  const link = (k: string, h: Half) => {
    const list = adj.get(k);
    if (list) list.push(h);
    else adj.set(k, [h]);
  };
  segs.forEach((s, idx) => {
    if (!pos.has(s.ka)) pos.set(s.ka, s.a);
    if (!pos.has(s.kb)) pos.set(s.kb, s.b);
    const fwd = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
    const back = Math.atan2(s.a.y - s.b.y, s.a.x - s.b.x);
    link(s.ka, { seg: idx, angle: fwd, to: s.kb, backAngle: back });
    link(s.kb, { seg: idx, angle: back, to: s.ka, backAngle: fwd });
  });

  const TAU = Math.PI * 2;
  const ccw = (from: number, to: number) => {
    let d = (to - from) % TAU;
    if (d < 0) d += TAU;
    return d <= 1e-12 ? TAU : d;
  };
  type Group = { members: number[]; box: PlainBBox; passes: Map<number, number> };
  /** Walk the outer boundary of every connected group of allowed segments. */
  const walkGroups = (allowed: (seg: number) => boolean): Group[] => {
    const seen = new Set<string>();
    const groups: Group[] = [];
    for (let s0 = 0; s0 < segs.length; s0++) {
      if (!allowed(s0) || seen.has(segs[s0].ka)) continue;
      const members: number[] = [];
      const box = emptyBox();
      let start = segs[s0].ka;
      const stack = [start];
      seen.add(start);
      while (stack.length > 0) {
        const u = stack.pop()!;
        const p = pos.get(u)!;
        grow(box, p);
        const sp = pos.get(start)!;
        if (p.x < sp.x || (p.x === sp.x && p.y < sp.y)) start = u;
        for (const h of adj.get(u)!) {
          if (!allowed(h.seg)) continue;
          if (u === segs[h.seg].ka) members.push(h.seg);
          if (!seen.has(h.to)) {
            seen.add(h.to);
            stack.push(h.to);
          }
        }
      }
      const pick = (k: string, arrivedAngle: number, viaSeg: number): Half | null => {
        const list = adj.get(k)!;
        let usable = 0;
        for (const h of list) if (allowed(h.seg)) usable++;
        let best: Half | null = null;
        let bestTurn = Infinity;
        for (const h of list) {
          if (!allowed(h.seg) || (h.seg === viaSeg && usable > 1)) continue;
          const turn = ccw(arrivedAngle, h.angle);
          if (turn < bestTurn) {
            bestTurn = turn;
            best = h;
          }
        }
        return best;
      };
      const passes = new Map<number, number>();
      // Arrive at the lowest-left node "from the left", so the first step runs along the outside
      const first = pick(start, Math.PI, -1);
      if (first) {
        let cur: Half = first;
        for (let guard = 0; guard < members.length * 2 + 2; guard++) {
          passes.set(cur.seg, (passes.get(cur.seg) ?? 0) + 1);
          const next = pick(cur.to, cur.backAngle, cur.seg);
          if (!next || (cur.to === start && next.seg === first.seg)) break;
          cur = next;
        }
      }
      groups.push({ members, box, passes });
    }
    return groups;
  };

  const touched = new Uint8Array(segs.length);
  const segKind: Array<CloseUpKind | null> = new Array(segs.length).fill(null);
  const outerGroups = walkGroups(() => true);
  const noBoundary: Group[] = [];
  for (const g of outerGroups) {
    const boundary: number[] = [];
    for (const [s, c] of g.passes) {
      touched[s] = 1;
      if (c === 1) boundary.push(s);
    }
    if (boundary.length === 0) {
      noBoundary.push(g);
      continue;
    }
    // The boundary's own extent decides (a hole tied to the edge by a bridge line stays a hole)
    const bb = emptyBox();
    for (const s of boundary) {
      grow(bb, segs[s].a);
      grow(bb, segs[s].b);
    }
    const kind: CloseUpKind = touchesEdge(bb) ? 'outer' : 'hole';
    if (spansPart(bb)) hasOutline = true;
    for (const s of boundary) segKind[s] = kind;
  }
  // Segments the outer walk never touched (a hole tied to the outline by a line): their boundaries are holes
  for (const g of walkGroups((s) => touched[s] === 0)) {
    for (const [s, c] of g.passes) if (c === 1) segKind[s] = 'hole';
  }

  // A piece takes the kind covering most of its length, otherwise it is an inner line
  const total = new Map<number, number>();
  const byKind = new Map<number, Map<CloseUpKind, number>>();
  segs.forEach((s, idx) => {
    for (const pc of s.pieces) {
      total.set(pc, (total.get(pc) ?? 0) + s.len);
      const k = segKind[idx];
      if (!k) continue;
      let m = byKind.get(pc);
      if (!m) {
        m = new Map();
        byKind.set(pc, m);
      }
      m.set(k, (m.get(k) ?? 0) + s.len);
    }
  });
  for (const i of open) {
    const len = total.get(i) ?? 0;
    let kind: CloseUpKind = 'inner';
    const m = byKind.get(i);
    if (m && len > 0) for (const [k, l] of m) if (l >= len * 0.5) kind = k;
    kinds[i] = kind;
  }
  // An open group with no boundary that spans the part is a broken outline, unless a real outline exists
  if (!hasOutline) {
    for (const g of noBoundary) {
      if (!spansPart(g.box)) continue;
      for (const s of g.members) for (const pc of segs[s].pieces) kinds[pc] = 'outer';
    }
  }
  return hasOutline;
}
