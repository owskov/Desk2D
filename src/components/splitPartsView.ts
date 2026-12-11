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


/**
 * Close-up drawing kinds (display only — the export always uses the drawn geometry):
 * - `outer`: a closed loop that lies inside an even number of other loops (an outline, or an island inside a hole);
 * - `hole`: a closed loop inside an odd number of other loops;
 * - `inner`: a line that belongs to no closed loop, inside the traced outline (bend lines, marks, cross-breaks);
 * - `line`: outline and holes could not be recognised, so every piece is drawn as drawn and the close-up says so.
 */
export type CloseUpKind = 'outer' | 'hole' | 'inner' | 'line';

/**
 * Classify a part's preview polylines for the close-up. Deliberately simple and predictable:
 * 1) a polyline whose ends meet is a closed loop;
 * 2) open pieces whose ends meet (within a tiny join tolerance) share a node; lines hanging off by a free end are
 *    peeled away, and every connected group in which each node joins exactly two pieces is a closed loop;
 * 3) loops nest: a loop inside an odd number of other loops is a hole, otherwise an outline;
 * 4) all remaining pieces must lie within the outlines' bounding box and inside an outline.
 * When this cannot be decided honestly — a corner gap, lines crossing at a corner, overlapping contours, a stray
 * line outside, or a part too large to check — every piece is returned as `line` (drawn as drawn, no guessing).
 */
export function classifyCloseUpPolylines(polylines: ReadonlyArray<ReadonlyArray<PlainPoint>>, bbox: PlainBBox): CloseUpKind[] {
  const n = polylines.length;
  const kinds: CloseUpKind[] = new Array(n).fill('line');
  if (n === 0) return kinds;
  const diag = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
  if (!Number.isFinite(diag)) return kinds;
  const tol = Math.max(1e-9, diag * 1e-4);
  const edgeTol = Math.max(tol, diag * 0.005);
  const ox = bbox.minX; // local origin: keeps area and orientation sums precise at huge absolute coordinates
  const oy = bbox.minY;

  // 1) Join piece ends closer than `tol` into shared nodes. Grid of tol-sized cells, only the 3×3 neighbourhood is
  //    searched; nodes in one cell are more than `tol` apart, so each cell holds at most a handful of them.
  const STRIDE = 65536;
  const cellOf = (v: number, min: number) => Math.min(STRIDE - 8, Math.max(1, Math.floor((v - min) / tol) + 2));
  const cellHead = new Map<number, number>();
  const nodeX: number[] = [];
  const nodeY: number[] = [];
  const nextInCell: number[] = [];
  const nodeOf = (p: PlainPoint): number => {
    const cx = cellOf(p.x, bbox.minX);
    const cy = cellOf(p.y, bbox.minY);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let k = cellHead.get((cx + dx) * STRIDE + cy + dy) ?? -1; k >= 0; k = nextInCell[k]) {
          if (Math.abs(nodeX[k] - p.x) <= tol && Math.abs(nodeY[k] - p.y) <= tol) return k;
        }
      }
    }
    const id = nodeX.length;
    const key = cx * STRIDE + cy;
    nodeX.push(p.x);
    nodeY.push(p.y);
    nextInCell.push(cellHead.get(key) ?? -1);
    cellHead.set(key, id);
    return id;
  };

  const endA = new Int32Array(n).fill(-1);
  const endB = new Int32Array(n).fill(-1);
  const isClosed = new Uint8Array(n); // a closed polyline (ends meet)
  for (let i = 0; i < n; i++) {
    const pl = polylines[i];
    if (pl.length < 2) continue;
    const f = pl[0];
    const l = pl[pl.length - 1];
    if (!Number.isFinite(f.x + f.y + l.x + l.y)) continue; // broken coordinates join nothing
    const a = nodeOf(pl[0]);
    const b = nodeOf(pl[pl.length - 1]);
    if (a === b) {
      if (pl.length >= 3) isClosed[i] = 1;
      continue; // a zero-length line joins nothing
    }
    endA[i] = a;
    endB[i] = b;
  }

  // 2) Node → incident open pieces (CSR), then peel pieces hanging off a free end until none is left
  const nodeCount = nodeX.length;
  const deg = new Int32Array(nodeCount);
  for (let i = 0; i < n; i++) {
    if (endA[i] < 0) continue;
    deg[endA[i]]++;
    deg[endB[i]]++;
  }
  const start = new Int32Array(nodeCount + 1);
  for (let v = 0; v < nodeCount; v++) start[v + 1] = start[v] + deg[v];
  const fill = start.slice(0, nodeCount);
  const incident = new Int32Array(start[nodeCount]);
  for (let i = 0; i < n; i++) {
    if (endA[i] < 0) continue;
    incident[fill[endA[i]]++] = i;
    incident[fill[endB[i]]++] = i;
  }
  const alive = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (endA[i] >= 0) alive[i] = 1;
  const queue: number[] = [];
  for (let v = 0; v < nodeCount; v++) if (deg[v] === 1) queue.push(v);
  while (queue.length > 0) {
    const v = queue.pop() as number;
    if (deg[v] !== 1) continue;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const i = incident[k];
      if (!alive[i]) continue;
      alive[i] = 0;
      deg[endA[i]]--;
      deg[endB[i]]--;
      const other = endA[i] === v ? endB[i] : endA[i];
      if (deg[other] === 1) queue.push(other);
      break;
    }
  }

  // Walk each remaining group; it is a closed loop when every node on it joins exactly two pieces
  interface Loop { pieces: number[]; minX: number; minY: number; maxX: number; maxY: number; area: number }
  const loops: Loop[] = [];
  const newLoop = (pieces: number[]): Loop => {
    const loop: Loop = { pieces, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, area: 0 };
    for (const i of pieces) {
      for (const p of polylines[i]) {
        if (p.x < loop.minX) loop.minX = p.x;
        if (p.y < loop.minY) loop.minY = p.y;
        if (p.x > loop.maxX) loop.maxX = p.x;
        if (p.y > loop.maxY) loop.maxY = p.y;
      }
    }
    return loop;
  };
  // Signed shoelace sum (relative to the part corner, so huge absolute coordinates keep their precision) of a piece walked forwards (sign +1) or backwards (-1); also adds its length to `len[0]`
  const len = [0];
  const pieceArea = (i: number, sign: number): number => {
    const pl = polylines[i];
    let s = 0;
    for (let k = 0; k + 1 < pl.length; k++) {
      s += (pl[k].x - ox) * (pl[k + 1].y - oy) - (pl[k + 1].x - ox) * (pl[k].y - oy);
      len[0] += Math.hypot(pl[k + 1].x - pl[k].x, pl[k + 1].y - pl[k].y);
    }
    return s * sign;
  };
  // A loop that encloses (almost) no area — e.g. a line drawn twice — is not a loop
  const keepIfArea = (loop: Loop, twiceArea: number) => {
    loop.area = Math.abs(twiceArea) / 2;
    if (loop.area > len[0] * tol * 0.5) loops.push(loop);
  };
  for (let i = 0; i < n; i++) {
    if (!isClosed[i]) continue;
    const pl = polylines[i];
    len[0] = 0;
    const s = pieceArea(i, 1) + (pl[pl.length - 1].x - ox) * (pl[0].y - oy) - (pl[0].x - ox) * (pl[pl.length - 1].y - oy);
    keepIfArea(newLoop([i]), s);
  }
  const visited = new Uint8Array(n);
  for (let i0 = 0; i0 < n; i0++) {
    if (!alive[i0] || visited[i0]) continue;
    const pieces: number[] = [];
    let clean = true;
    let twiceArea = 0;
    len[0] = 0;
    let i = i0;
    let at = endA[i0];
    // Follow the group from piece to piece (each node on a simple loop joins exactly two pieces)
    while (true) {
      visited[i] = 1;
      pieces.push(i);
      const forward = endA[i] === at;
      twiceArea += pieceArea(i, forward ? 1 : -1);
      at = forward ? endB[i] : endA[i];
      if (deg[at] !== 2) {
        // A branching node: not a simple loop. Stop here, so hub nodes are never rescanned
        clean = false;
        break;
      }
      let next = -1;
      for (let k = start[at]; k < start[at + 1]; k++) {
        const j = incident[k];
        if (alive[j] && j !== i && !visited[j]) {
          next = j;
          break;
        }
      }
      if (next < 0) break;
      i = next;
    }
    if (!clean || at !== endA[i0]) {
      // Not a simple closed loop: leave every piece reachable from it as a plain line
      for (const j of pieces) alive[j] = 0;
      continue;
    }
    keepIfArea(newLoop(pieces), twiceArea);
  }

  // 3) Nesting depth, largest loop first: a parent must be strictly larger, hold the loop's box and enclose its first
  //    point. Identical copies (a contour drawn twice) share one depth and never enclose each other. Loops whose
  //    boundaries cross or touch a parent (overlapping contours) are ambiguous, and so is a part too large to check
  //    within the work cap (e.g. thousands of nested rings) — then the close-up draws the lines as drawn.
  loops.sort((a, b) => b.area - a.area || a.minX - b.minX || a.minY - b.minY);
  const WORK_CAP = 6e7;
  let work = 0;
  const inside = (px: number, py: number, loop: Loop): boolean => {
    let odd = false;
    for (const i of loop.pieces) {
      const pl = polylines[i];
      const m = pl.length;
      const last = loop.pieces.length === 1 ? m : m - 1; // a closed polyline also closes back to its first point
      work += last;
      for (let k = 0; k < last; k++) {
        const p = pl[k];
        const q = pl[(k + 1) % m];
        if ((p.y > py) !== (q.y > py) && px < p.x + ((py - p.y) * (q.x - p.x)) / (q.y - p.y)) odd = !odd;
      }
    }
    return odd;
  };
  // Orientation of c relative to a→b
  const orient = (a: PlainPoint, b: PlainPoint, c: PlainPoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const segsMeet = (a: PlainPoint, b: PlainPoint, c: PlainPoint, d: PlainPoint) =>
    Math.max(a.x, b.x) >= Math.min(c.x, d.x) && Math.max(c.x, d.x) >= Math.min(a.x, b.x) &&
    Math.max(a.y, b.y) >= Math.min(c.y, d.y) && Math.max(c.y, d.y) >= Math.min(a.y, b.y) &&
    orient(a, b, c) * orient(a, b, d) <= 0 && orient(c, d, a) * orient(c, d, b) <= 0;
  // Does any segment of `inner` cross or touch a segment of `outer`? Only outer segments near the inner box are tested
  const boundariesMeet = (innerLoop: Loop, outerLoop: Loop): boolean => {
    for (const oi of outerLoop.pieces) {
      const op = polylines[oi];
      const om = op.length;
      const oLast = outerLoop.pieces.length === 1 ? om : om - 1;
      for (let k = 0; k < oLast; k++) {
        const a = op[k];
        const b = op[(k + 1) % om];
        work++;
        if (Math.max(a.x, b.x) < innerLoop.minX || Math.min(a.x, b.x) > innerLoop.maxX ||
          Math.max(a.y, b.y) < innerLoop.minY || Math.min(a.y, b.y) > innerLoop.maxY) continue;
        for (const ii of innerLoop.pieces) {
          const ip = polylines[ii];
          const im = ip.length;
          const iLast = innerLoop.pieces.length === 1 ? im : im - 1;
          work += iLast;
          for (let j = 0; j < iLast; j++) if (segsMeet(a, b, ip[j], ip[(j + 1) % im])) return true;
        }
      }
    }
    return false;
  };
  const sameLoop = (A: Loop, B: Loop) =>
    Math.abs(A.area - B.area) <= B.area * 1e-6 && Math.abs(A.minX - B.minX) <= tol && Math.abs(A.minY - B.minY) <= tol &&
    Math.abs(A.maxX - B.maxX) <= tol && Math.abs(A.maxY - B.maxY) <= tol;
  // Possible parents are found through a coarse grid over the part: each loop is listed in every cell its box
  // covers, so a small hole only meets the loops around its own first point.
  const G = 64;
  const gx = (v: number) => Math.min(G - 1, Math.max(0, Math.floor(((v - bbox.minX) / Math.max(1e-300, bbox.maxX - bbox.minX)) * G))) || 0;
  const gy = (v: number) => Math.min(G - 1, Math.max(0, Math.floor(((v - bbox.minY) / Math.max(1e-300, bbox.maxY - bbox.minY)) * G))) || 0;
  const cells: number[][] = [];
  const isHole = new Uint8Array(loops.length);
  const twinOf = new Int32Array(loops.length).fill(-1);
  for (let a = 0; a < loops.length; a++) {
    const A = loops[a];
    if (a > 0 && sameLoop(A, loops[a - 1])) {
      twinOf[a] = twinOf[a - 1] >= 0 ? twinOf[a - 1] : a - 1;
      isHole[a] = isHole[twinOf[a]];
      continue;
    }
    const p = polylines[A.pieces[0]][0];
    let depth = 0;
    for (const b of cells[gy(p.y) * G + gx(p.x)] ?? []) {
      const B = loops[b];
      work++;
      if (B.area <= A.area * (1 + 1e-6) || B.minX - tol > A.minX || B.minY - tol > A.minY || A.maxX > B.maxX + tol || A.maxY > B.maxY + tol) continue;
      if (!inside(p.x, p.y, B)) continue;
      if (boundariesMeet(A, B)) return kinds;
      depth++;
    }
    isHole[a] = depth % 2;
    for (let cy = gy(A.minY); cy <= gy(A.maxY); cy++) {
      for (let cx = gx(A.minX); cx <= gx(A.maxX); cx++) (cells[cy * G + cx] ??= []).push(a);
    }
    work += (gy(A.maxY) - gy(A.minY) + 1) * (gx(A.maxX) - gx(A.minX) + 1);
    if (work > WORK_CAP) return kinds;
  }

  // 4) Everything outside the loops must sit within the outlines' box and inside an outline, or the outline was not traced
  let oMinX = Infinity;
  let oMinY = Infinity;
  let oMaxX = -Infinity;
  let oMaxY = -Infinity;
  for (let a = 0; a < loops.length; a++) {
    if (isHole[a]) continue;
    const L = loops[a];
    oMinX = Math.min(oMinX, L.minX);
    oMinY = Math.min(oMinY, L.minY);
    oMaxX = Math.max(oMaxX, L.maxX);
    oMaxY = Math.max(oMaxY, L.maxY);
  }
  const inLoop = new Uint8Array(n);
  for (const L of loops) for (const i of L.pieces) inLoop[i] = 1;
  for (let i = 0; i < n; i++) {
    if (inLoop[i]) continue;
    const pl = polylines[i];
    for (const p of pl) {
      if (p.x < oMinX - edgeTol || p.y < oMinY - edgeTol || p.x > oMaxX + edgeTol || p.y > oMaxY + edgeTol) return kinds;
    }
    // ...and lie inside an outline: in a thin-walled part with a broken outline, the inner loop's box would hold it
    if (pl.length < 2) continue;
    const mx = (pl[0].x + pl[1].x) / 2;
    const my = (pl[0].y + pl[1].y) / 2;
    if (!Number.isFinite(mx + my)) continue;
    let enclosed = false;
    for (const b of cells[gy(my) * G + gx(mx)] ?? []) {
      const B = loops[b];
      work++;
      if (isHole[b] || mx < B.minX || my < B.minY || mx > B.maxX || my > B.maxY) continue;
      if (inside(mx, my, B)) {
        enclosed = true;
        break;
      }
    }
    if (!enclosed || work > WORK_CAP) return kinds;
  }
  for (let i = 0; i < n; i++) kinds[i] = 'inner';
  for (let a = 0; a < loops.length; a++) {
    for (const i of loops[a].pieces) kinds[i] = isHole[a] ? 'hole' : 'outer';
  }
  return kinds;
}
