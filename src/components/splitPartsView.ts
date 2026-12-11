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
 * Classify a part's preview polylines for the close-up drawing:
 * - closed loops (a closed polyline, or open pieces chained end-to-end into a loop) that reach the part bbox
 *   are the outer contour; closed loops strictly inside are holes / cut-outs;
 * - open chains are inner lines (bend lines, engraving) — even when they run from edge to edge —
 *   unless they span the whole part in both directions (a broken outline), which stays outer.
 * If nothing qualifies as outer, the largest loop/chain is used as the outline.
 * Inside an outline drawn from separate pieces, pieces off the outer boundary (found by walking the
 * boundary from its lowest-left vertex, always turning as far clockwise as possible) are chords such as
 * bend lines, so they are drawn as inner lines.
 */
export function classifyCloseUpPolylines(polylines: ReadonlyArray<ReadonlyArray<PlainPoint>>, bbox: PlainBBox): CloseUpKind[] {
  const n = polylines.length;
  const kinds: CloseUpKind[] = new Array(n).fill('inner');
  if (n === 0) return kinds;
  const diag = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
  const tol = Math.max(1e-9, diag * 1e-4);
  const snap = Math.max(1e-9, diag * 1e-6);
  const near = (a: PlainPoint, b: PlainPoint) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;

  // Union-find over open polylines joined at matching endpoints
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const isClosed = new Uint8Array(n);
  const endpointOwners = new Map<string, number[]>();
  const keyOf = (p: PlainPoint) => `${Math.round(p.x / snap)}|${Math.round(p.y / snap)}`;
  for (let i = 0; i < n; i++) {
    const pl = polylines[i];
    if (pl.length < 2) continue;
    if (pl.length >= 3 && near(pl[0], pl[pl.length - 1])) {
      isClosed[i] = 1;
      continue;
    }
    for (const p of [pl[0], pl[pl.length - 1]]) {
      const k = keyOf(p);
      const owners = endpointOwners.get(k);
      if (owners) owners.push(i);
      else endpointOwners.set(k, [i]);
    }
  }
  // Node degree per endpoint key; a chain is a loop when every node it touches has degree >= 2
  const openNodeDeg = new Map<string, number>();
  for (const [k, owners] of endpointOwners) {
    openNodeDeg.set(k, owners.length);
    for (let j = 1; j < owners.length; j++) {
      const a = find(owners[0]);
      const b = find(owners[j]);
      if (a !== b) parent[b] = a;
    }
  }
  const compLoop = new Map<number, boolean>();
  const compBox = new Map<number, PlainBBox>();
  for (let i = 0; i < n; i++) {
    const pl = polylines[i];
    if (pl.length < 2) continue;
    const root = isClosed[i] ? -1 - i : find(i);
    let box = compBox.get(root);
    if (!box) {
      box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      compBox.set(root, box);
    }
    for (const p of pl) {
      if (p.x < box.minX) box.minX = p.x;
      if (p.y < box.minY) box.minY = p.y;
      if (p.x > box.maxX) box.maxX = p.x;
      if (p.y > box.maxY) box.maxY = p.y;
    }
    if (isClosed[i]) {
      compLoop.set(root, true);
    } else {
      const ends = (openNodeDeg.get(keyOf(pl[0])) ?? 0) >= 2 && (openNodeDeg.get(keyOf(pl[pl.length - 1])) ?? 0) >= 2;
      compLoop.set(root, (compLoop.get(root) ?? true) && ends);
    }
  }
  const touchesEdge = (b: PlainBBox) =>
    b.minX - bbox.minX <= tol || b.minY - bbox.minY <= tol || bbox.maxX - b.maxX <= tol || bbox.maxY - b.maxY <= tol;
  const spansPart = (b: PlainBBox) =>
    b.minX - bbox.minX <= tol && b.minY - bbox.minY <= tol && bbox.maxX - b.maxX <= tol && bbox.maxY - b.maxY <= tol;

  let anyOuter = false;
  let largestRoot: number | null = null;
  let largestArea = -1;
  const rootOf = (i: number) => (isClosed[i] ? -1 - i : find(i));
  const compKind = new Map<number, CloseUpKind>();
  for (const [root, box] of compBox) {
    const loop = compLoop.get(root) === true;
    const kind: CloseUpKind = loop ? (touchesEdge(box) ? 'outer' : 'hole') : spansPart(box) ? 'outer' : 'inner';
    if (kind === 'outer') anyOuter = true;
    compKind.set(root, kind);
    const area = (box.maxX - box.minX) * (box.maxY - box.minY);
    if (area > largestArea) {
      largestArea = area;
      largestRoot = root;
    }
  }
  if (!anyOuter && largestRoot !== null) compKind.set(largestRoot, 'outer');
  // Outlines drawn from separate pieces can carry chords (bend lines) between their junctions.
  // Walk the outer boundary of each such component; pieces the walk never visits are chords.
  const chordOf = new Uint8Array(n);
  const chainsByRoot = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (isClosed[i] || polylines[i].length < 2) continue;
    const root = find(i);
    if (compKind.get(root) !== 'outer' || compLoop.get(root) !== true) continue;
    const list = chainsByRoot.get(root);
    if (list) list.push(i);
    else chainsByRoot.set(root, [i]);
  }
  for (const members of chainsByRoot.values()) {
    if (members.length < 3) continue;
    const visited = walkOuterBoundary(polylines, members, keyOf);
    if (!visited) continue;
    for (const i of members) if (!visited.has(i)) chordOf[i] = 1;
  }
  for (let i = 0; i < n; i++) {
    if (polylines[i].length < 2) {
      kinds[i] = 'outer';
      continue;
    }
    kinds[i] = chordOf[i] ? 'inner' : compKind.get(rootOf(i)) ?? 'inner';
  }
  return kinds;
}

/**
 * Walks the outer boundary of a connected set of open pieces (a planar graph whose nodes are the piece
 * endpoints). Starts at the lowest-left node and, at every node, leaves along the edge with the smallest
 * counter-clockwise turn from the edge it arrived on — this keeps the outside of the drawing on one side.
 * Returns the indices of the pieces on that boundary, or null if the walk does not close.
 */
function walkOuterBoundary(
  polylines: ReadonlyArray<ReadonlyArray<PlainPoint>>,
  members: readonly number[],
  keyOf: (p: PlainPoint) => string,
): Set<number> | null {
  type Half = { piece: number; angle: number; to: string; backAngle: number };
  const adj = new Map<string, Half[]>();
  const pos = new Map<string, PlainPoint>();
  const add = (k: string, h: Half) => {
    const list = adj.get(k);
    if (list) list.push(h);
    else adj.set(k, [h]);
  };
  for (const i of members) {
    const pl = polylines[i];
    const m = pl.length;
    const a = pl[0];
    const b = pl[m - 1];
    const ka = keyOf(a);
    const kb = keyOf(b);
    pos.set(ka, a);
    pos.set(kb, b);
    const angA = Math.atan2(pl[1].y - a.y, pl[1].x - a.x);
    const angB = Math.atan2(pl[m - 2].y - b.y, pl[m - 2].x - b.x);
    add(ka, { piece: i, angle: angA, to: kb, backAngle: angB });
    add(kb, { piece: i, angle: angB, to: ka, backAngle: angA });
  }
  let start: string | null = null;
  let sp: PlainPoint | null = null;
  for (const [k, p] of pos) {
    if (!sp || p.x < sp.x || (p.x === sp.x && p.y < sp.y)) {
      start = k;
      sp = p;
    }
  }
  if (start === null) return null;
  const TAU = Math.PI * 2;
  const ccw = (from: number, to: number) => {
    let d = (to - from) % TAU;
    if (d < 0) d += TAU;
    return d <= 1e-12 ? TAU : d;
  };
  const pick = (k: string, arrivedAngle: number, viaPiece: number): Half | null => {
    const list = adj.get(k);
    if (!list) return null;
    let best: Half | null = null;
    let bestTurn = Infinity;
    for (const h of list) {
      if (h.piece === viaPiece && list.length > 1) continue;
      const turn = ccw(arrivedAngle, h.angle);
      if (turn < bestTurn) {
        bestTurn = turn;
        best = h;
      }
    }
    return best;
  };
  // Arrive at the lowest-left node "from the left", so the first step runs along the outside
  const first = pick(start, Math.PI, -1);
  if (!first) return null;
  const visited = new Set<number>();
  let cur: Half = first;
  for (let guard = 0; guard < members.length * 4 + 4; guard++) {
    visited.add(cur.piece);
    const node = cur.to;
    const next = pick(node, cur.backAngle, cur.piece);
    if (!next) return null;
    if (node === start && next.piece === first.piece) return visited;
    cur = next;
  }
  return null;
}
