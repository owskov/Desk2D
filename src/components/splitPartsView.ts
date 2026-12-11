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
 * Classify a part's preview polylines for the close-up drawing (display only):
 * - a closed polyline that reaches the part bbox is outline; one strictly inside is a hole / cut-out;
 * - open pieces form a planar segment graph (segments split where a vertex lies on them, so T-junctions
 *   connect; identical segments merged, so lines drawn twice count once). For each connected group the
 *   outer boundary is walked from its lowest-left vertex: segments passed exactly once are its boundary;
 *   chords (bend lines), dangling and bridging lines are never passed or passed twice. A piece whose length
 *   lies mostly on a boundary takes that boundary's kind (outline if it reaches the part bbox, else hole);
 *   other pieces are inner lines;
 * - a group without any closed boundary that spans the whole part is a broken outline, unless a closed
 *   outline spanning the part exists (then e.g. X cross-breaks stay inner lines; an edge notch does not count);
 * - if nothing qualifies as outline, the largest piece is used.
 */
export function classifyCloseUpPolylines(polylines: ReadonlyArray<ReadonlyArray<PlainPoint>>, bbox: PlainBBox): CloseUpKind[] {
  const n = polylines.length;
  const kinds: CloseUpKind[] = new Array(n).fill('inner');
  if (n === 0) return kinds;
  const diag = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
  const tol = Math.max(1e-9, diag * 1e-4);
  const snap = Math.max(1e-9, diag * 1e-6);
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
    } else {
      open.push(i);
    }
  }

  // 2) Open pieces as a planar segment graph
  if (open.length > 0) {
    const keyOf = (p: PlainPoint) => `${Math.round(p.x / snap)}|${Math.round(p.y / snap)}`;
    type Seg = { ka: string; kb: string; a: PlainPoint; b: PlainPoint; pieces: number[]; len: number };
    const raw: Array<{ a: PlainPoint; b: PlainPoint; piece: number }> = [];
    const verts: PlainPoint[] = [];
    const ends: PlainPoint[] = [];
    for (const i of open) {
      const pl = polylines[i];
      for (const p of pl) verts.push(p);
      ends.push(pl[0], pl[pl.length - 1]);
      for (let j = 0; j + 1 < pl.length; j++) raw.push({ a: pl[j], b: pl[j + 1], piece: i });
    }
    // Split at every vertex lying on a segment (bounded work; very dense parts split at piece ends only)
    const splitAt = raw.length * verts.length <= 4e6 ? verts : ends;
    const segs: Seg[] = [];
    const segByKey = new Map<string, Seg>();
    const addSeg = (a: PlainPoint, b: PlainPoint, piece: number) => {
      const ka = keyOf(a);
      const kb = keyOf(b);
      if (ka === kb) return;
      const k = ka < kb ? `${ka}#${kb}` : `${kb}#${ka}`;
      const existing = segByKey.get(k);
      if (existing) {
        if (!existing.pieces.includes(piece)) existing.pieces.push(piece);
        return;
      }
      const seg: Seg = { ka, kb, a, b, pieces: [piece], len: Math.hypot(b.x - a.x, b.y - a.y) };
      segByKey.set(k, seg);
      segs.push(seg);
    };
    for (const { a, b, piece } of raw) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) continue;
      const cuts: Array<{ t: number; p: PlainPoint }> = [];
      for (const v of splitAt) {
        const t = ((v.x - a.x) * dx + (v.y - a.y) * dy) / len2;
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        if (Math.abs(a.x + t * dx - v.x) <= tol && Math.abs(a.y + t * dy - v.y) <= tol) cuts.push({ t, p: v });
      }
      cuts.sort((u, w) => u.t - w.t);
      let prev = a;
      for (const c of cuts) {
        addSeg(prev, c.p, piece);
        prev = c.p;
      }
      addSeg(prev, b, piece);
    }

    type Half = { seg: number; angle: number; to: string; backAngle: number };
    const adj = new Map<string, Half[]>();
    const pos = new Map<string, PlainPoint>();
    const link = (k: string, h: Half) => {
      const list = adj.get(k);
      if (list) list.push(h);
      else adj.set(k, [h]);
    };
    segs.forEach((s, idx) => {
      pos.set(s.ka, s.a);
      pos.set(s.kb, s.b);
      const fwd = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
      const back = Math.atan2(s.a.y - s.b.y, s.a.x - s.b.x);
      link(s.ka, { seg: idx, angle: fwd, to: s.kb, backAngle: back });
      link(s.kb, { seg: idx, angle: back, to: s.ka, backAngle: fwd });
    });

    // Connected groups, each with its lowest-left vertex and extent
    const groupOf = new Map<string, number>();
    const groupStart: string[] = [];
    const groupBox: PlainBBox[] = [];
    for (const k of adj.keys()) {
      if (groupOf.has(k)) continue;
      const g = groupStart.length;
      groupOf.set(k, g);
      groupStart.push(k);
      const box = emptyBox();
      groupBox.push(box);
      const stack = [k];
      while (stack.length > 0) {
        const u = stack.pop()!;
        const p = pos.get(u)!;
        grow(box, p);
        const sp = pos.get(groupStart[g])!;
        if (p.x < sp.x || (p.x === sp.x && p.y < sp.y)) groupStart[g] = u;
        for (const h of adj.get(u)!) {
          if (!groupOf.has(h.to)) {
            groupOf.set(h.to, g);
            stack.push(h.to);
          }
        }
      }
    }

    // Walk each group's outer boundary; count how often every segment is passed
    const TAU = Math.PI * 2;
    const ccw = (from: number, to: number) => {
      let d = (to - from) % TAU;
      if (d < 0) d += TAU;
      return d <= 1e-12 ? TAU : d;
    };
    const pick = (k: string, arrivedAngle: number, viaSeg: number): Half => {
      const list = adj.get(k)!;
      let best = list[0];
      let bestTurn = Infinity;
      for (const h of list) {
        if (h.seg === viaSeg && list.length > 1) continue;
        const turn = ccw(arrivedAngle, h.angle);
        if (turn < bestTurn) {
          bestTurn = turn;
          best = h;
        }
      }
      return best;
    };
    const passes = new Uint8Array(segs.length);
    const groupKind: Array<CloseUpKind | null> = new Array(groupStart.length).fill(null);
    for (let g = 0; g < groupStart.length; g++) {
      const start = groupStart[g];
      // Arrive at the lowest-left vertex "from the left", so the first step runs along the outside
      const first = pick(start, Math.PI, -1);
      let cur = first;
      for (let guard = 0; guard < segs.length * 2 + 2; guard++) {
        if (passes[cur.seg] < 255) passes[cur.seg]++;
        const next = pick(cur.to, cur.backAngle, cur.seg);
        if (cur.to === start && next.seg === first.seg) break;
        cur = next;
      }
    }
    // A group has a closed boundary when its walk passed some segment exactly once
    segs.forEach((s, idx) => {
      if (passes[idx] !== 1) return;
      const g = groupOf.get(s.ka)!;
      if (groupKind[g] !== null) return;
      groupKind[g] = touchesEdge(groupBox[g]) ? 'outer' : 'hole';
      if (spansPart(groupBox[g])) hasOutline = true;
    });

    // A piece takes its group's boundary kind when most of its length lies on that boundary
    const onBoundary = new Map<number, number>();
    const total = new Map<number, number>();
    const pieceGroup = new Map<number, number>();
    segs.forEach((s, idx) => {
      for (const pc of s.pieces) {
        total.set(pc, (total.get(pc) ?? 0) + s.len);
        if (passes[idx] === 1) onBoundary.set(pc, (onBoundary.get(pc) ?? 0) + s.len);
        pieceGroup.set(pc, groupOf.get(s.ka)!);
      }
    });
    for (const i of open) {
      const g = pieceGroup.get(i);
      const kind = g !== undefined ? groupKind[g] : null;
      const len = total.get(i) ?? 0;
      kinds[i] = kind && len > 0 && (onBoundary.get(i) ?? 0) >= len * 0.5 ? kind : 'inner';
    }
    // 3) A group with no closed boundary that spans the part is a broken outline, unless a real outline exists
    if (!hasOutline) {
      for (const i of open) {
        const g = pieceGroup.get(i);
        if (g !== undefined && groupKind[g] === null && spansPart(groupBox[g])) kinds[i] = 'outer';
      }
    }
  }

  // 4) Nothing reads as outline: use the largest piece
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
