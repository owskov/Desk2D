/**
 * Door/wall openings for ROOMTAG: where a wall stops and starts again across a gap, the room is closed by a
 * straight line along the wall face, so a room with a door opening is still one room.
 *
 * A wall end is recognised only where the drawing clearly shows one:
 * - a capped end: the wall face turns into a short end line (jamb, MLINE cap ≤ 700 mm) that meets the other face
 *   running back the same way (a "U"); a closed short piece counts only when it is at least 2.5 times as long as it is
 *   thick (a wall pier between two doors), so a column or a box standing in the room is never a wall end;
 * - an open double end: two parallel faces stop side by side, ≤ 700 mm apart (wall trimmed without a jamb);
 * - (`singleLineWalls`) a single line that just stops (a wall drawn with one line).
 * From each end the wall face is continued straight on. The first line it meets — the matching face across the
 * opening, or a wall standing across its path (door next to a corner) — closes the opening when it is no wider
 * than `maxWidth`. Lines that stop in the middle of a room never turn back on themselves, so they are no wall
 * ends and nothing inside a room is ever closed off.
 */
import { type CurvePrimitive, type Point2D, pt, sampleArc } from '@geom/index';
import { type CadDocument, entityToPrimitives, isEntityVisible, mmPerUnit } from '@core/index';

/**
 * Narrow door-opening limit (mm) that ROOMTAG closes automatically with an imaginary bridge line
 * in the area calculation: 1200 mm covers standard interior single doors including frame (700–1200 mm,
 * 7M–12M and accessible doors). Openings wider than 1200 mm (such as a kitchen-living passage) are
 * ambiguous and are not silently split unless the user explicitly raises Opening width (W).
 * Always converted to the active drawing unit via `roomOpeningLimitInUnits`.
 */
export const DEFAULT_ROOM_OPENING_MM = 1200;

/** Convert a room opening limit in millimetres into the drawing's active unit. */
export function roomOpeningLimitInUnits(
  units: CadDocument['settings']['units'],
  limitMm = DEFAULT_ROOM_OPENING_MM,
): number {
  return Math.max(0, limitMm) / mmPerUnit(units);
}

export interface RoomOpeningBridge {
  /** The wall end the face was continued from */
  a: Point2D;
  /** Where the continued face meets the wall across the opening */
  b: Point2D;
  /** Opening width in drawing units */
  width: number;
  /** True when the bridge was projected from a single-line wall end (not a double-line wall). */
  single?: boolean;
  /** True when the continued wall face met a collinear opposing wall face/end across the opening. */
  collinear?: boolean;
}

interface Seg {
  a: Point2D;
  b: Point2D;
  /** Arcs and circles are sampled for hit tests but never give a wall end */
  curve: boolean;
}

interface WallEnd {
  p: Point2D;
  /** Unit direction of the wall face, continued past the end */
  d: Point2D;
  seg: number;
  single: boolean;
  /** End of a closed short piece (wall pier): its face continues only to the same face across the opening */
  piece?: boolean;
}

/** Annotation never bounds a room (same set as `detectEnclosedLoops`). */
const SKIP = new Set(['hatch', 'text', 'mtext', 'dimension', 'image']);

function collectSegments(doc: CadDocument): Seg[] {
  const segs: Seg[] = [];
  const addPrim = (pr: CurvePrimitive) => {
    if (pr.kind === 'segment') segs.push({ a: pr.p1, b: pr.p2, curve: false });
    else if (pr.kind === 'arc' || pr.kind === 'circle') {
      const pts =
        pr.kind === 'arc'
          ? sampleArc({ center: pr.center, radius: pr.radius, startAngle: pr.startAngle, endAngle: pr.endAngle, clockwise: pr.clockwise }, undefined, 16)
          : Array.from({ length: 37 }, (_, i) => pt(pr.center.x + pr.radius * Math.cos((i / 36) * 2 * Math.PI), pr.center.y + pr.radius * Math.sin((i / 36) * 2 * Math.PI)));
      for (let i = 0; i + 1 < pts.length; i++) segs.push({ a: pts[i], b: pts[i + 1], curve: true });
    }
  };
  for (const e of doc.entities) {
    if (SKIP.has(e.type) || !isEntityVisible(e, doc)) continue;
    for (const pr of entityToPrimitives(e, doc)) addPrim(pr);
  }
  return segs;
}

/** Uniform grid over the segments; very long segments are kept in a list that every query checks. */
class SegGrid {
  private readonly cells = new Map<string, number[]>();
  private readonly long: number[] = [];
  private stamp: Int32Array;
  private tick = 0;
  constructor(private readonly segs: readonly Seg[], private readonly cell: number) {
    this.stamp = new Int32Array(segs.length);
    segs.forEach((s, i) => {
      const x0 = Math.floor(Math.min(s.a.x, s.b.x) / cell), x1 = Math.floor(Math.max(s.a.x, s.b.x) / cell);
      const y0 = Math.floor(Math.min(s.a.y, s.b.y) / cell), y1 = Math.floor(Math.max(s.a.y, s.b.y) / cell);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) {
        this.long.push(i);
        return;
      }
      for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) {
        const k = `${ix},${iy}`;
        const list = this.cells.get(k);
        if (list) list.push(i);
        else this.cells.set(k, [i]);
      }
    });
  }
  /** Each segment whose cell overlaps the box, once. */
  query(minX: number, minY: number, maxX: number, maxY: number, visit: (i: number) => void): void {
    this.tick++;
    const c = this.cell;
    const x0 = Math.floor(minX / c), x1 = Math.floor(maxX / c), y0 = Math.floor(minY / c), y1 = Math.floor(maxY / c);
    for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) {
      for (const i of this.cells.get(`${ix},${iy}`) ?? []) {
        if (this.stamp[i] === this.tick) continue;
        this.stamp[i] = this.tick;
        visit(i);
      }
    }
    for (const i of this.long) {
      if (this.stamp[i] === this.tick) continue;
      this.stamp[i] = this.tick;
      visit(i);
    }
  }
}

function distToSeg(q: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y);
}

const near = (p: Point2D, q: Point2D, tol: number) => Math.abs(p.x - q.x) <= tol && Math.abs(p.y - q.y) <= tol;

function unit(from: Point2D, to: Point2D): Point2D | null {
  const l = Math.hypot(to.x - from.x, to.y - from.y);
  return l > 0 ? pt((to.x - from.x) / l, (to.y - from.y) / l) : null;
}

export interface OpeningSearch {
  /** Openings up to this width (drawing units) are closed */
  maxWidth: number;
  /** Also continue single lines that just stop (walls drawn with one line) */
  singleLineWalls?: boolean;
  /** Accept a continued face that meets the wall at any angle above 15° (diagnosis of an open room) */
  anyAngle?: boolean;
}

export interface OpeningScan {
  bridges: RoomOpeningBridge[];
  /** Every wall end found (also those whose opening is too wide or that meet nothing) */
  ends: Point2D[];
}

/**
 * The openings of the room-detection drawing `doc` (inserts already removed, see `roomDetectionDoc`).
 * Pure and deterministic: the same drawing always gives the same openings.
 */
export function findWallOpenings(doc: CadDocument, search: OpeningSearch): OpeningScan {
  const perMm = 1 / mmPerUnit(doc.settings.units);
  const tol = 0.5 * perMm;
  const maxThick = 700 * perMm;
  const maxWidth = Math.max(0, search.maxWidth);
  const segs = collectSegments(doc);
  if (segs.length === 0) return { bridges: [], ends: [] };
  const grid = new SegGrid(segs, Math.max(maxWidth, maxThick, 50 * perMm));

  /** Segments touching `p` (endpoint or interior), except `self` */
  const touching = (p: Point2D, self: number): number[] => {
    const out: number[] = [];
    grid.query(p.x - tol, p.y - tol, p.x + tol, p.y + tol, (i) => {
      if (i !== self && distToSeg(p, segs[i].a, segs[i].b) <= tol) out.push(i);
    });
    return out;
  };
  /** The other end of segment i when `p` is one of its ends */
  const otherEnd = (i: number, p: Point2D): Point2D | null => (near(segs[i].a, p, tol) ? segs[i].b : near(segs[i].b, p, tol) ? segs[i].a : null);

  // 1. Wall ends
  const capped: WallEnd[] = [];
  const free: WallEnd[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.curve) continue;
    for (const [p, q] of [[s.a, s.b], [s.b, s.a]] as const) {
      const d = unit(q, p);
      if (!d) continue;
      const touch = touching(p, i);
      if (touch.length === 0) {
        free.push({ p, d, seg: i, single: true });
        continue;
      }
      // capped end: exactly one short end line from p, across the face, to a face running back the same way
      if (touch.length !== 1) continue;
      const j = touch[0];
      if (segs[j].curve) continue;
      const qEnd = otherEnd(j, p);
      if (!qEnd) continue; // T-junction: the face runs into another line
      const capLen = Math.hypot(qEnd.x - p.x, qEnd.y - p.y);
      const dj = unit(p, qEnd);
      // both faces are at least as long as the wall is thick (a short piece between a corner and a door is no cap)
      if (!dj || capLen > maxThick || Math.hypot(q.x - p.x, q.y - p.y) < capLen || Math.abs(d.x * dj.y - d.y * dj.x) < 0.5) continue;
      const faceLen = Math.hypot(q.x - p.x, q.y - p.y);
      let piece = false;
      const back = touching(qEnd, j).some((k) => {
        if (segs[k].curve) return false;
        const far = otherEnd(k, qEnd);
        const e = far && unit(qEnd, far);
        if (!e || e.x * -d.x + e.y * -d.y < 0.9 || Math.hypot(far.x - qEnd.x, far.y - qEnd.y) < capLen) return false;
        // a closed short piece (both far ends joined too) is a wall pier only when it is clearly longer than thick;
        // a squat one is a column or other object standing in the room and never closes an opening
        const closedPiece = touching(q, i).some((m) => {
          const o = otherEnd(m, q);
          return Boolean(o && near(o, far, tol));
        });
        piece = closedPiece;
        return !closedPiece || Math.min(faceLen, Math.hypot(far.x - qEnd.x, far.y - qEnd.y)) >= 2.5 * capLen;
      });
      if (back) capped.push({ p, d, seg: i, single: false, ...(piece ? { piece: true } : {}) });
    }
  }
  // open double end: two free face ends side by side (a wall trimmed without a jamb), indexed on a grid so large plans stay O(F)
  const walls: WallEnd[] = [...capped];
  const singles: WallEnd[] = [];
  const freeCell = Math.max(maxThick, 10 * perMm);
  const freeGrid = new Map<string, number[]>();
  for (let i = 0; i < free.length; i++) {
    const cx = Math.floor(free[i].p.x / freeCell);
    const cy = Math.floor(free[i].p.y / freeCell);
    const key = `${cx},${cy}`;
    const bucket = freeGrid.get(key);
    if (bucket) bucket.push(i);
    else freeGrid.set(key, [i]);
  }
  for (let i = 0; i < free.length; i++) {
    const f = free[i];
    const cx = Math.floor(f.p.x / freeCell);
    const cy = Math.floor(f.p.y / freeCell);
    let paired = false;
    for (let dx = -1; dx <= 1 && !paired; dx++) {
      for (let dy = -1; dy <= 1 && !paired; dy++) {
        const bucket = freeGrid.get(`${cx + dx},${cy + dy}`);
        if (!bucket) continue;
        for (const j of bucket) {
          if (j === i) continue;
          const g = free[j];
          if (g.d.x * f.d.x + g.d.y * f.d.y < 0.98) continue;
          const vx = g.p.x - f.p.x, vy = g.p.y - f.p.y;
          const gap = Math.hypot(vx, vy);
          if (gap < 10 * perMm || gap > maxThick) continue;
          if (Math.abs(vx * f.d.x + vy * f.d.y) <= 0.25 * gap + tol) {
            paired = true;
            break;
          }
        }
      }
    }
    if (paired) walls.push({ ...f, single: false });
    else singles.push(f);
  }

  // 2. Continue each wall face from its end: the first line it meets closes the opening
  const ends = [...walls, ...singles];
  const used = search.singleLineWalls ? ends : walls;
  const bridges: RoomOpeningBridge[] = [];
  const reach = maxWidth + tol;
  for (const w of used) {
    if (maxWidth <= 0) break;
    const { p, d } = w;
    const ex = p.x + d.x * reach, ey = p.y + d.y * reach;
    let bestT = Infinity;
    let bestSin = 0;
    let lineT = Infinity; // nearest point of a face on the same line (the matching face across the opening)
    grid.query(Math.min(p.x, ex), Math.min(p.y, ey), Math.max(p.x, ex), Math.max(p.y, ey), (k) => {
      if (k === w.seg) return;
      const s = segs[k];
      const ux = s.b.x - s.a.x, uy = s.b.y - s.a.y;
      const len = Math.hypot(ux, uy);
      if (!(len > 0)) return;
      const den = d.x * uy - d.y * ux; // cross(d, u)
      const ax = s.a.x - p.x, ay = s.a.y - p.y;
      if (Math.abs(den) <= 1e-9 * len) {
        // parallel: only a face on the same line counts (the matching face across the opening)
        if (Math.abs(ax * d.y - ay * d.x) > tol) return;
        for (const q of [s.a, s.b]) {
          const t = (q.x - p.x) * d.x + (q.y - p.y) * d.y;
          if (t > tol && t < lineT) lineT = t;
          if (t > tol && t < bestT) {
            bestT = t;
            bestSin = 1;
          }
        }
        return;
      }
      const t = (ax * uy - ay * ux) / den;
      const u = (ax * d.y - ay * d.x) / den;
      if (t <= tol || u < -tol / len || u > 1 + tol / len) return;
      if (t < bestT) {
        bestT = t;
        bestSin = Math.abs(den) / len;
      }
    });
    if (bestT > maxWidth + tol) continue;
    // a wall pier standing free (e.g. between two doors) only continues to the same face across the opening; a box or
    // kitchen island next to a wall meets that wall across its path and must not close anything off
    if (w.piece && lineT > bestT + tol) continue;
    // a single line must meet the wall across its path squarely; a real wall end at any clear angle
    const minSin = search.anyAngle || !w.single ? 0.26 : 0.7;
    if (bestSin < minSin) continue;
    const b = pt(p.x + d.x * bestT, p.y + d.y * bestT);
    const collinear = Math.abs(lineT - bestT) <= tol;
    const dup = bridges.find((x) => (near(x.a, p, tol) && near(x.b, b, tol)) || (near(x.a, b, tol) && near(x.b, p, tol)));
    if (dup) {
      if (!w.single) dup.single = false;
      if (collinear) dup.collinear = true;
      continue;
    }
    bridges.push({ a: p, b, width: bestT, single: w.single, collinear });
  }
  return { bridges, ends: ends.map((e) => e.p) };
}
