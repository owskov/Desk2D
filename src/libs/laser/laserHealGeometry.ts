/**
 * Laser-Heal (F-002) geometry rules — pure TypeScript, ZERO runtime dependencies, deterministic.
 *
 * Used by the Illustrator → Laser Studio engine (`prepareAiForLaser`) for the clean-up rules that the engine did not
 * already have:
 *
 * - {@link findDustItems}: isolated micro-strokes and dust specks (a connected group of paths smaller than X mm).
 * - {@link healPolygonNotchesAndCorners}: micro-notches (small in-and-out excursions on a straight edge) and
 *   ultra-sharp corners (blunted to a flat of the kerf width) on straight-edged closed contours.
 * - {@link detectStraightSlit}: a closed contour that is a straight slit narrower than X mm (→ SCORE centre line).
 *
 * All inputs are in mm. Nothing here allocates inside a per-point hot loop beyond the output arrays.
 */
import type { Point2D } from '@geom/index';

export interface HealBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Corners sharper than this (interior angle, degrees) are "ultra-sharp" and get a flat of the kerf width. */
export const LASER_HEAL_SHARP_CORNER_DEG = 20;
/** A slit must be at least this many times longer than it is wide. */
export const LASER_HEAL_SLIT_MIN_ASPECT = 3;
/** Max in/out direction change (degrees) for an excursion to count as a notch on a straight edge. */
const NOTCH_STRAIGHT_DEG = 15;
/** Max number of edges that one micro-notch may span. */
const NOTCH_MAX_EDGES = 5;

const bboxDiag = (b: HealBBox): number => Math.hypot(b.maxX - b.minX, b.maxY - b.minY);

// ---------------------------------------------------------------------------------------------
// Rule: micro-strokes and dust
// ---------------------------------------------------------------------------------------------

export interface HealDustItem {
  /** Exact bounds of the path (null = unknown → never dust). */
  bbox: HealBBox | null;
  /** Endpoints of an open path; null for a closed contour. */
  ends: { start: Point2D; end: Point2D } | null;
}

/**
 * Returns the indexes of all items that are dust: every item of a connected group (open paths whose endpoints
 * touch within `joinTolMm`) whose combined bounds have a diagonal below `maxMm`. A short segment that is part of
 * a longer chain (e.g. an outline exploded into tiny LINEs) is therefore never dust. Closed contours are their
 * own group. Result is sorted ascending (deterministic).
 */
export function findDustItems(items: readonly HealDustItem[], maxMm: number, joinTolMm: number): number[] {
  const n = items.length;
  if (!(maxMm > 0) || n === 0) return [];
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) {
      const next = parent[i];
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    // Smaller index wins: deterministic roots regardless of visiting order.
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  // Endpoint grid: only open paths connect. Cell = tolerance, so a 3×3 neighbourhood covers every match.
  const tol = Math.max(joinTolMm, 1e-6);
  const cell = tol;
  const grid = new Map<string, number[]>();
  const keyOf = (ix: number, iy: number) => `${ix},${iy}`;
  for (let i = 0; i < n; i++) {
    const ends = items[i].ends;
    if (!ends) continue;
    for (let k = 0; k < 2; k++) {
      const p = k === 0 ? ends.start : ends.end;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const ix = Math.floor(p.x / cell);
      const iy = Math.floor(p.y / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(keyOf(ix + dx, iy + dy));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const j = bucket[b];
            if (j === i) continue;
            const e = items[j].ends!;
            if (Math.hypot(e.start.x - p.x, e.start.y - p.y) <= tol || Math.hypot(e.end.x - p.x, e.end.y - p.y) <= tol) union(i, j);
          }
        }
      }
      const own = keyOf(ix, iy);
      const bucket = grid.get(own);
      if (bucket) {
        if (bucket[bucket.length - 1] !== i) bucket.push(i);
      } else grid.set(own, [i]);
    }
  }

  // Group bounds; any member without bounds (or bigger than the limit) keeps its whole group.
  const groupBox = new Map<number, HealBBox | null>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const b = items[i].bbox;
    const prev = groupBox.get(r);
    if (prev === null) continue;
    if (!b || bboxDiag(b) >= maxMm) {
      groupBox.set(r, null);
      continue;
    }
    groupBox.set(
      r,
      prev
        ? { minX: Math.min(prev.minX, b.minX), minY: Math.min(prev.minY, b.minY), maxX: Math.max(prev.maxX, b.maxX), maxY: Math.max(prev.maxY, b.maxY) }
        : { ...b },
    );
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const g = groupBox.get(find(i));
    if (g && bboxDiag(g) < maxMm) out.push(i);
  }
  return out;
}

/**
 * Splits dust items (indexes into `items`) into connected groups and returns only the groups that form a closed
 * ring: a closed contour, or open pieces where every endpoint meets another endpoint of the group within
 * `joinTolMm` (e.g. a tiny circle drawn as two ARCs). Such a ring may be a hole in a part, not a speck.
 * Groups and members are sorted ascending (deterministic).
 */
export function closedDustRings(items: readonly HealDustItem[], dustIdx: readonly number[], joinTolMm: number): number[][] {
  const tol = Math.max(joinTolMm, 1e-6);
  const m = dustIdx.length;
  const parent = new Int32Array(m);
  for (let i = 0; i < m; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const near = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y) <= tol;
  // matched[k*2 + 0/1]: start/end of open member k meets another endpoint. Endpoints go into a grid (cell = tolerance),
  // so matching is linear in the number of specks, not quadratic (council R3: noisy traced files).
  const matched = new Uint8Array(m * 2);
  const grid = new Map<string, number[]>();
  const endAt = (k: number, side: number): Point2D => {
    const e = items[dustIdx[k]].ends!;
    return side === 0 ? e.start : e.end;
  };
  for (let a = 0; a < m; a++) {
    const ea = items[dustIdx[a]].ends;
    if (!ea) continue;
    // Closes on itself (a nearly full circle): the gap must be small next to the piece — a micro-stroke whose two
    // ends are within the join tolerance only because it is tiny is a speck, not a ring.
    const bb = items[dustIdx[a]].bbox;
    const gap = Math.hypot(ea.start.x - ea.end.x, ea.start.y - ea.end.y);
    if (bb && gap <= tol && gap < 0.25 * bboxDiag(bb)) matched[a * 2] = matched[a * 2 + 1] = 1;
    for (let i = 0; i < 2; i++) {
      const p = i === 0 ? ea.start : ea.end;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const ix = Math.floor(p.x / tol);
      const iy = Math.floor(p.y / tol);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(`${ix + dx},${iy + dy}`);
          if (!bucket) continue;
          for (const code of bucket) {
            const b = code >> 1;
            const j = code & 1;
            if (b === a || !near(p, endAt(b, j))) continue;
            matched[a * 2 + i] = 1;
            matched[b * 2 + j] = 1;
            const ra = find(a);
            const rb = find(b);
            if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
          }
        }
      }
      const key = `${ix},${iy}`;
      const own = grid.get(key);
      if (own) own.push(a * 2 + i);
      else grid.set(key, [a * 2 + i]);
    }
  }
  const groups = new Map<number, number[]>();
  const open = new Set<number>();
  for (let k = 0; k < m; k++) {
    const r = find(k);
    const g = groups.get(r);
    if (g) g.push(dustIdx[k]);
    else groups.set(r, [dustIdx[k]]);
    if (items[dustIdx[k]].ends && !(matched[k * 2] && matched[k * 2 + 1])) open.add(r);
  }
  const out: number[][] = [];
  for (const [r, g] of groups) if (!open.has(r)) out.push(g.sort((x, y) => x - y));
  return out.sort((x, y) => x[0] - y[0]);
}

/**
 * Even-odd test: is `pt` enclosed by `paths` (closed or open polylines; open ones are not closed up)? Rays in all
 * four axis directions must cross an odd number of edges, so a point inside a plate drawn as four separate LINEs
 * is inside, while a point beside one loose line is not (one ray crosses it, the opposite one does not).
 */
export function insideByParity(pt: Point2D, paths: readonly (readonly Point2D[])[]): boolean {
  let right = 0, left = 0, up = 0, down = 0;
  for (const path of paths) {
    for (let k = 0; k + 1 < path.length; k++) {
      const a = path[k];
      const b = path[k + 1];
      if (a.y > pt.y !== b.y > pt.y) {
        const x = a.x + ((pt.y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (x > pt.x) right++;
        else left++;
      }
      if (a.x > pt.x !== b.x > pt.x) {
        const y = a.y + ((pt.x - a.x) * (b.y - a.y)) / (b.x - a.x);
        if (y > pt.y) up++;
        else down++;
      }
    }
  }
  return (right & 1) === 1 && (left & 1) === 1 && (up & 1) === 1 && (down & 1) === 1;
}

/**
 * {@link insideByParity} for many points against the same edges: edges are bucketed into horizontal and vertical
 * bands once, so each query only walks the edges its four rays can cross.
 */
export function createParityIndex(edges: readonly (readonly [Point2D, Point2D])[]): (pt: Point2D) => boolean {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [a, b] of edges) {
    minX = Math.min(minX, a.x, b.x); maxX = Math.max(maxX, a.x, b.x);
    minY = Math.min(minY, a.y, b.y); maxY = Math.max(maxY, a.y, b.y);
  }
  if (!Number.isFinite(minX)) return () => false;
  const bands = Math.max(1, Math.min(4096, Math.ceil(Math.sqrt(edges.length)) * 4));
  const hStep = Math.max((maxY - minY) / bands, 1e-9);
  const vStep = Math.max((maxX - minX) / bands, 1e-9);
  const rows: number[][] = Array.from({ length: bands }, () => []);
  const cols: number[][] = Array.from({ length: bands }, () => []);
  const band = (v: number, lo: number, step: number) => Math.min(bands - 1, Math.max(0, Math.floor((v - lo) / step)));
  edges.forEach(([a, b], i) => {
    for (let r = band(Math.min(a.y, b.y), minY, hStep), r1 = band(Math.max(a.y, b.y), minY, hStep); r <= r1; r++) rows[r].push(i);
    for (let c = band(Math.min(a.x, b.x), minX, vStep), c1 = band(Math.max(a.x, b.x), minX, vStep); c <= c1; c++) cols[c].push(i);
  });
  return (pt: Point2D) => {
    if (pt.x < minX || pt.x > maxX || pt.y < minY || pt.y > maxY) return false;
    let right = 0, left = 0, up = 0, down = 0;
    for (const i of rows[band(pt.y, minY, hStep)]) {
      const [a, b] = edges[i];
      if (a.y > pt.y === b.y > pt.y) continue;
      const x = a.x + ((pt.y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (x > pt.x) right++;
      else left++;
    }
    if (((right & 1) === 0) || ((left & 1) === 0)) return false;
    for (const i of cols[band(pt.x, minX, vStep)]) {
      const [a, b] = edges[i];
      if (a.x > pt.x === b.x > pt.x) continue;
      const y = a.y + ((pt.x - a.x) * (b.y - a.y)) / (b.x - a.x);
      if (y > pt.y) up++;
      else down++;
    }
    return (up & 1) === 1 && (down & 1) === 1;
  };
}

// ---------------------------------------------------------------------------------------------
// Rule: micro-notches and ultra-sharp corners (straight-edged closed contours)
// ---------------------------------------------------------------------------------------------

export interface HealPolygonResult {
  pts: Point2D[];
  /** Where a micro-notch was removed (one point per notch). */
  notchSpots: Point2D[];
  /** Where a sharp corner was blunted (the original corner point). */
  cornerSpots: Point2D[];
}

function angleBetween(ax: number, ay: number, bx: number, by: number): number {
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-12 || lb < 1e-12) return 0;
  const c = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
  return Math.acos(c);
}

function segDist(p: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  if (l2 < 1e-24) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function signedArea(pts: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x * pts[i].y - pts[i].x * pts[j].y);
  return a / 2;
}

/** Drop repeated consecutive points (and a closing duplicate of the first point). */
function dedupeRing(pts: readonly Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-9) out.pop();
  return out;
}

/**
 * Removes micro-notches and blunts ultra-sharp corners on one closed straight-edged polygon.
 *
 * - A **micro-notch** is a short excursion (2–5 short edges, every edge ≤ 2 × `notchMm`, deviation ≤ `notchMm`)
 *   that leaves and rejoins a straight run: the edges before and after it point the same way (≤ 15°). The
 *   excursion is replaced by the straight chord. A curve never matches (its in/out directions differ).
 * - An **ultra-sharp corner** (interior angle < {@link LASER_HEAL_SHARP_CORNER_DEG}°) is cut back so its tip
 *   becomes a flat of `flatMm` (normally the kerf), only where both edges are long enough for it.
 *
 * `notchMm` or `flatMm` ≤ 0 switches that part off. Deterministic: one scan from the start of the longest edge.
 */
export function healPolygonNotchesAndCorners(
  input: readonly Point2D[],
  notchMm: number,
  flatMm: number,
  /**
   * true = the part's material is inside this ring (outer contour), false = outside (a hole). Only a sharp tip of
   * MATERIAL burns away; a sharp pocket of void (an inward V-slot) is reached by the beam and is left as drawn
   * (council R1: a 4° V-slot was shortened by 2 mm).
   */
  materialInside = true,
): HealPolygonResult {
  const ring = dedupeRing(input);
  const result: HealPolygonResult = { pts: ring, notchSpots: [], cornerSpots: [] };
  if (ring.length < 4 && !(flatMm > 0 && ring.length === 3)) return result;
  const area0 = Math.abs(signedArea(ring));
  if (area0 < 1e-9) return result;

  let pts = ring;
  if (notchMm > 0 && pts.length >= 5) {
    const n = pts.length;
    // Start the scan at the start of the longest edge: notch edges are short, so a notch is never split by the seam.
    let start = 0;
    let bestLen = -1;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len > bestLen + 1e-12) {
        bestLen = len;
        start = i;
      }
    }
    const P = (k: number) => pts[(start + k) % n];
    const maxEdge = notchMm * 2;
    const straight = (NOTCH_STRAIGHT_DEG * Math.PI) / 180;
    const keep: Point2D[] = [];
    let i = 0;
    while (i < n) {
      let matched = 0;
      for (let k = Math.min(NOTCH_MAX_EDGES, n - i); k >= 2; k--) {
        const a = P(i);
        const b = P(i + k);
        const chord = Math.hypot(b.x - a.x, b.y - a.y);
        if (chord > maxEdge) continue;
        let ok = true;
        let maxDev = 0;
        for (let m = 0; m < k && ok; m++) {
          const p = P(i + m);
          const q = P(i + m + 1);
          if (Math.hypot(q.x - p.x, q.y - p.y) > maxEdge) ok = false;
          if (m > 0) {
            const d = segDist(p, a, b);
            if (d > notchMm) ok = false;
            if (d > maxDev) maxDev = d;
          }
        }
        if (!ok || maxDev < 1e-4) continue;
        const prev = P(i - 1 + n);
        const next = P(i + k + 1);
        const inX = a.x - prev.x;
        const inY = a.y - prev.y;
        const outX = next.x - b.x;
        const outY = next.y - b.y;
        // The edges around the notch must be real edges, longer than the notch itself.
        if (Math.hypot(inX, inY) <= chord || Math.hypot(outX, outY) <= chord) continue;
        if (angleBetween(inX, inY, outX, outY) > straight) continue;
        if (chord > 1e-9 && angleBetween(inX, inY, b.x - a.x, b.y - a.y) > straight) continue;
        matched = k;
        break;
      }
      keep.push(P(i));
      if (matched > 0) {
        const a = P(i);
        const b = P(i + matched);
        result.notchSpots.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        i += matched;
      } else i++;
    }
    const cleaned = dedupeRing(keep);
    if (cleaned.length >= 3 && Math.abs(signedArea(cleaned)) > area0 * 0.5) pts = cleaned;
    else result.notchSpots.length = 0;
  }

  if (flatMm > 0 && pts.length >= 3) {
    const n = pts.length;
    const sharp = (LASER_HEAL_SHARP_CORNER_DEG * Math.PI) / 180;
    const ringSign = signedArea(pts) >= 0 ? 1 : -1;
    const out: Point2D[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[(i - 1 + n) % n];
      const v = pts[i];
      const b = pts[(i + 1) % n];
      const ux = a.x - v.x;
      const uy = a.y - v.y;
      const wx = b.x - v.x;
      const wy = b.y - v.y;
      const lu = Math.hypot(ux, uy);
      const lw = Math.hypot(wx, wy);
      const theta = angleBetween(ux, uy, wx, wy);
      // Convex vertex of the ring (turns the same way as the ring) = a tip pointing out of the ring's inside.
      const convex = ((v.x - a.x) * (b.y - v.y) - (v.y - a.y) * (b.x - v.x)) * ringSign > 0;
      if (convex === materialInside && theta > 1e-6 && theta < sharp && lu > 1e-9 && lw > 1e-9) {
        const s = flatMm / (2 * Math.sin(theta / 2));
        if (s < 0.45 * Math.min(lu, lw)) {
          out.push({ x: v.x + (ux / lu) * s, y: v.y + (uy / lu) * s });
          out.push({ x: v.x + (wx / lw) * s, y: v.y + (wy / lw) * s });
          result.cornerSpots.push(v);
          continue;
        }
      }
      out.push(v);
    }
    pts = out;
  }
  result.pts = pts;
  return result;
}

// ---------------------------------------------------------------------------------------------
// Rule: thin straight slits → SCORE centre line
// ---------------------------------------------------------------------------------------------

export interface HealSlit {
  /** Centre-line end points (shortened by half the slit width at each end, so the kerf restores the length). */
  a: Point2D;
  b: Point2D;
  widthMm: number;
  lengthMm: number;
}

/**
 * Detects a straight slit: a closed contour whose width across its principal axis is ≤ `maxWidthMm`, whose
 * length is at least {@link LASER_HEAL_SLIT_MIN_ASPECT} × the width and that fills ≥ 60 % of its oriented
 * bounding box (a bar or a slot with round ends — not a crescent, ring or zig-zag). The principal axis comes
 * from the area moments, so it does not depend on how densely the outline is sampled.
 */
export function detectStraightSlit(input: readonly Point2D[], maxWidthMm: number, toleranceMm = 0.01): HealSlit | null {
  if (!(maxWidthMm > 0)) return null;
  const pts = dedupeRing(input);
  const n = pts.length;
  if (n < 3) return null;
  // Area moments relative to the first point (precision on large coordinates).
  const ox = pts[0].x;
  const oy = pts[0].y;
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    const x0 = p.x - ox;
    const y0 = p.y - oy;
    const x1 = q.x - ox;
    const y1 = q.y - oy;
    const cr = x0 * y1 - x1 * y0;
    a2 += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
    sxx += (x0 * x0 + x0 * x1 + x1 * x1) * cr;
    syy += (y0 * y0 + y0 * y1 + y1 * y1) * cr;
    sxy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * cr;
  }
  if (Math.abs(a2) < 1e-12) return null;
  const area = a2 / 2;
  const mx = cx / (3 * a2);
  const my = cy / (3 * a2);
  // Central second moments (divide by area so the sign of the winding cancels out).
  const ixx = sxx / 12 / area - mx * mx;
  const iyy = syy / 12 / area - my * my;
  const ixy = sxy / 24 / area - mx * my;
  const phi = 0.5 * Math.atan2(2 * ixy, ixx - iyy);
  const ux = Math.cos(phi);
  const uy = Math.sin(phi);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i].x - ox;
    const y = pts[i].y - oy;
    const u = x * ux + y * uy;
    const v = -x * uy + y * ux;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const length = maxU - minU;
  const width = maxV - minV;
  if (!(width > 1e-6) || width > maxWidthMm || length < LASER_HEAL_SLIT_MIN_ASPECT * width) return null;
  if (Math.abs(area) < 0.6 * length * width) return null;
  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  const half = (length - width) / 2;
  // Check the whole SCORE span, excluding only the two half-width end caps. Clip each
  // edge to the span: its transverse extrema are at the clipped ends, even for a
  // notch much narrower than the sampling tolerance. No edge may touch the centre.
  const start = midU - half;
  const end = midU + half;
  let above = 0;
  let below = 0;
  let u0 = 0; // the first point is the local origin
  let v0 = 0;
  for (let i = 1; i <= n; i++) {
    const p = pts[i % n];
    const x = p.x - ox;
    const y = p.y - oy;
    const u1 = x * ux + y * uy;
    const v1 = -x * uy + y * ux;
    if (Math.max(u0, u1) >= start && Math.min(u0, u1) <= end) {
      const du = u1 - u0;
      const dv = v1 - v0;
      const a = du === 0 ? v0 : v0 + dv * ((Math.max(start, Math.min(end, u0)) - u0) / du);
      const b = du === 0 ? v1 : v0 + dv * ((Math.max(start, Math.min(end, u1)) - u0) / du);
      const upper = Math.min(a, b) > midV && maxV - Math.min(a, b) <= toleranceMm;
      const lower = Math.max(a, b) < midV && Math.max(a, b) - minV <= toleranceMm;
      if (!upper && !lower) return null;
      // One crossing on either side places the midpoint inside. With no boundary
      // intersection along the span, the entire segment is then inside.
      if ((u0 > midU) !== (u1 > midU)) {
        if (upper) above++;
        else below++;
      }
    }
    u0 = u1;
    v0 = v1;
  }
  if (above !== 1 || below !== 1) return null;
  const at = (u: number): Point2D => ({ x: ox + u * ux - midV * uy, y: oy + u * uy + midV * ux });
  return { a: at(start), b: at(end), widthMm: width, lengthMm: length };
}

/**
 * Ends closer than this (mm) touch: rounding drift of an import, not a gap. Laser-Heal's gap rule turned off still
 * joins ends this close, and only ends farther apart count as a gap the rule closed (council R4, bank-f-002-05).
 */
export const LASER_JOIN_CONTACT_MM = 0.01;

/** A gap between the free ends of different paths: the paths that end on either side, and where it is. */
export interface HealEndGap {
  mid: Point2D;
  /** Distance between the two ends (mm). */
  d: number;
  /** Indexes (into the input) of the paths ending at side A / side B; more than one only for exact twin copies. */
  a: number[];
  b: number[];
  /** Ids of the two end points (an end takes part in at most one counted gap). */
  ka: number;
  kb: number;
}

/**
 * Gaps between the free ends of different open paths, before joining, nearest first. Ends closer than `contactMm`
 * are one point. A point is a free end when every path ending there is a copy of the same path (same two end
 * points) — a junction of different paths is not free. A gap is two free ends of different paths, more than
 * `contactMm` and at most `maxGapMm` apart. Whether a gap was really closed is decided by the caller from what the
 * joiner built (provenance), never from position alone (council R5).
 */
export function findEndGaps(paths: readonly { start: Point2D; end: Point2D }[], contactMm: number, maxGapMm: number): HealEndGap[] {
  if (paths.length < 2 || !(maxGapMm > contactMm)) return [];
  const pts: Point2D[] = [];
  for (const q of paths) pts.push(q.start, q.end);
  const cell = maxGapMm;
  const cellKey = (x: number, y: number) => `${x},${y}`;
  const grid = new Map<string, number[]>();
  pts.forEach((p, i) => {
    const k = cellKey(Math.floor(p.x / cell), Math.floor(p.y / cell));
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  });
  const near = (p: Point2D, fn: (j: number) => void) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of grid.get(cellKey(cx + dx, cy + dy)) ?? []) fn(j);
  };
  // Ends in contact are one point.
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  pts.forEach((p, i) =>
    near(p, (j) => {
      if (j > i && Math.hypot(pts[j].x - p.x, pts[j].y - p.y) <= contactMm) parent[find(j)] = find(i);
    }),
  );
  // Copies of one path share both end points: one "kind" each.
  const kindOf = new Map<string, number>();
  const kind = paths.map((_, o) => {
    const r0 = find(2 * o);
    const r1 = find(2 * o + 1);
    const k = r0 < r1 ? `${r0}:${r1}` : `${r1}:${r0}`;
    let id = kindOf.get(k);
    if (id === undefined) kindOf.set(k, (id = kindOf.size));
    return id;
  });
  const members = new Map<number, number[]>();
  pts.forEach((_, i) => {
    const r = find(i);
    const list = members.get(r);
    if (list) list.push(i);
    else members.set(r, [i]);
  });
  // A free end: one kind only, and not a path closing on itself.
  const free = new Map<number, { p: Point2D; kind: number; owners: number[] }>();
  for (const [r, list] of members) {
    const owners = [...new Set(list.map((i) => i >> 1))];
    if (owners.length !== list.length) continue;
    const k = kind[owners[0]];
    if (owners.some((o) => kind[o] !== k)) continue;
    const p = { x: list.reduce((acc, i) => acc + pts[i].x, 0) / list.length, y: list.reduce((acc, i) => acc + pts[i].y, 0) / list.length };
    free.set(r, { p, kind: k, owners });
  }
  const out: HealEndGap[] = [];
  for (const [r, fa] of free) {
    const seen = new Set<number>();
    near(fa.p, (j) => {
      const rb = find(j);
      if (rb <= r || seen.has(rb)) return;
      seen.add(rb);
      const fb = free.get(rb);
      if (!fb || fb.kind === fa.kind) return;
      const d = Math.hypot(fb.p.x - fa.p.x, fb.p.y - fa.p.y);
      if (d <= contactMm || d > maxGapMm) return;
      out.push({ mid: { x: (fa.p.x + fb.p.x) / 2, y: (fa.p.y + fb.p.y) / 2 }, d, a: fa.owners, b: fb.owners, ka: r, kb: rb });
    });
  }
  return out.sort((x, y) => x.d - y.d);
}
