// Polyline width (PLINE Width / Halfwidth). One width for the whole polyline stays in the entity's `width`
// (DXF 43). Only a polyline whose segments differ stores a start and end width on each segment's start vertex
// (DXF 40/41), so files and scripts without tapered segments are written exactly as before.
import type { Point2D, PolylineVertex } from './types';
import { bulgeToArc, sampleArc } from './curves';

const W_EPS = 1e-9;

interface WidthCarrier {
  readonly vertices: readonly PolylineVertex[];
  readonly closed: boolean;
  readonly width?: number;
}

/** True when any segment of the polyline is drawn wider than a hairline. */
export function polylineHasWidth(e: WidthCarrier): boolean {
  if ((e.width ?? 0) > W_EPS) return true;
  return e.vertices.some((v) => (v.startWidth ?? 0) > W_EPS || (v.endWidth ?? 0) > W_EPS);
}

/** The widest segment end of the polyline (0 for a hairline), so its extents can include the drawn band. */
export function polylineMaxWidth(e: WidthCarrier): number {
  let m = e.width ?? 0;
  for (const v of e.vertices) {
    if (v.startWidth !== undefined && v.startWidth > m) m = v.startWidth;
    if (v.endWidth !== undefined && v.endWidth > m) m = v.endWidth;
  }
  return m;
}

/** True when the segments do not all share the entity width (so they need DXF 40/41 per vertex). */
export function polylineHasVertexWidths(e: WidthCarrier): boolean {
  return e.vertices.some((v) => v.startWidth !== undefined || v.endWidth !== undefined);
}

/** Start and end width of segment `i` (from vertex i to vertex i+1, or the closing segment). */
export function polylineSegmentWidths(e: WidthCarrier, i: number): [number, number] {
  const v = e.vertices[i];
  const w = e.width ?? 0;
  return [v?.startWidth ?? w, v?.endWidth ?? w];
}

/**
 * Store per-segment widths the way the model expects: one shared width moves to `width` and the vertices lose
 * their own, so a uniform polyline is saved and drawn exactly like one drawn with a single width.
 */
export function normalizePolylineWidths(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  constWidth: number | undefined,
): { vertices: PolylineVertex[]; width: number | undefined } {
  const segCount = closed ? vertices.length : vertices.length - 1;
  const base = constWidth && constWidth > W_EPS ? constWidth : 0;
  const widths: Array<[number, number]> = [];
  for (let i = 0; i < segCount; i++) {
    const v = vertices[i];
    widths.push([Math.max(0, v.startWidth ?? base), Math.max(0, v.endWidth ?? base)]);
  }
  const strip = (v: PolylineVertex): PolylineVertex => {
    const { startWidth: _s, endWidth: _e, ...rest } = v;
    return rest;
  };
  const first = widths[0]?.[0] ?? base;
  const uniform = widths.every(([a, b]) => Math.abs(a - first) < W_EPS && Math.abs(b - first) < W_EPS);
  if (uniform) {
    return { vertices: vertices.map(strip), width: first > W_EPS ? first : undefined };
  }
  return {
    vertices: vertices.map((v, i) => {
      const rest = strip(v);
      if (i >= segCount) return rest;
      return { ...rest, startWidth: widths[i][0], endWidth: widths[i][1] };
    }),
    width: undefined,
  };
}

/**
 * The filled outline of every wide segment, plus a bevel at each corner between two wide segments, for screen,
 * PDF and SVG. A segment with no width is left out (it is stroked as a hairline by the caller).
 */
export function polylineWidthBands(e: WidthCarrier): { bands: Point2D[][]; hairlines: Array<[Point2D, Point2D, number]> } {
  const verts = e.vertices;
  const n = verts.length;
  const segCount = e.closed ? n : n - 1;
  const bands: Point2D[][] = [];
  const hairlines: Array<[Point2D, Point2D, number]> = [];
  // Unit direction at the start and end of each segment, to bevel corners.
  const dirs: Array<{ start: Point2D; end: Point2D; w0: number; w1: number } | null> = [];
  for (let i = 0; i < segCount; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const [w0, w1] = polylineSegmentWidths(e, i);
    const bulge = a.bulge ?? 0;
    const arc = Math.abs(bulge) > 1e-9 ? bulgeToArc(a, b, bulge) : null;
    if (w0 <= W_EPS && w1 <= W_EPS) {
      hairlines.push([a, b, bulge]);
      dirs.push(null);
      continue;
    }
    if (!arc) {
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1e-12) {
        dirs.push(null);
        continue;
      }
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const nx = -uy;
      const ny = ux;
      bands.push([
        { x: a.x + (nx * w0) / 2, y: a.y + (ny * w0) / 2 },
        { x: b.x + (nx * w1) / 2, y: b.y + (ny * w1) / 2 },
        { x: b.x - (nx * w1) / 2, y: b.y - (ny * w1) / 2 },
        { x: a.x - (nx * w0) / 2, y: a.y - (ny * w0) / 2 },
      ]);
      dirs.push({ start: { x: ux, y: uy }, end: { x: ux, y: uy }, w0, w1 });
      continue;
    }
    const pts = sampleArc(arc, undefined, 16);
    const outer: Point2D[] = [];
    const inner: Point2D[] = [];
    const last = pts.length - 1;
    for (let k = 0; k <= last; k++) {
      const p = pts[k];
      const w = w0 + ((w1 - w0) * k) / last;
      const rx = p.x - arc.center.x;
      const ry = p.y - arc.center.y;
      const r = Math.hypot(rx, ry) || 1;
      const ox = rx / r;
      const oy = ry / r;
      outer.push({ x: p.x + (ox * w) / 2, y: p.y + (oy * w) / 2 });
      const ir = Math.max(0, r - w / 2);
      inner.push({ x: arc.center.x + ox * ir, y: arc.center.y + oy * ir });
    }
    bands.push([...outer, ...inner.reverse()]);
    const tangent = (p: Point2D): Point2D => {
      const rx = p.x - arc.center.x;
      const ry = p.y - arc.center.y;
      const r = Math.hypot(rx, ry) || 1;
      return arc.clockwise ? { x: ry / r, y: -rx / r } : { x: -ry / r, y: rx / r };
    };
    dirs.push({ start: tangent(a), end: tangent(b), w0, w1 });
  }
  // Bevel joins: fill the wedge on the outer side of each corner between two wide segments.
  const joins = e.closed ? segCount : segCount - 1;
  for (let i = 0; i < joins; i++) {
    const prev = dirs[i];
    const next = dirs[(i + 1) % segCount];
    if (!prev || !next) continue;
    const cross = prev.end.x * next.start.y - prev.end.y * next.start.x;
    if (Math.abs(cross) < 1e-9) continue;
    const v = verts[(i + 1) % n];
    const side = cross > 0 ? -1 : 1;
    const pa = { x: v.x + side * -prev.end.y * (prev.w1 / 2), y: v.y + side * prev.end.x * (prev.w1 / 2) };
    const pb = { x: v.x + side * -next.start.y * (next.w0 / 2), y: v.y + side * next.start.x * (next.w0 / 2) };
    bands.push([{ x: v.x, y: v.y }, pa, pb]);
  }
  return { bands, hairlines };
}

/** Width at `p` on segment `i` of `src`, read off the nearest point of that segment (clamped to its ends). */
function widthOnSegment(src: WidthCarrier, i: number, p: Point2D): { width: number; dist: number } {
  const n = src.vertices.length;
  const a = src.vertices[i];
  const b = src.vertices[(i + 1) % n];
  const [w0, w1] = polylineSegmentWidths(src, i);
  const bulge = a.bulge ?? 0;
  const arc = Math.abs(bulge) > 1e-9 ? bulgeToArc(a, b, bulge) : null;
  let t: number;
  let d: number;
  if (arc) {
    const ang = (q: Point2D) => Math.atan2(q.y - arc.center.y, q.x - arc.center.x);
    const sweep = 4 * Math.atan(bulge);
    let rel = ang(p) - ang(a);
    // Angle travelled from the start in the arc's own direction, folded into the nearer end when outside.
    if (sweep > 0) { while (rel < 0) rel += Math.PI * 2; while (rel > Math.PI * 2) rel -= Math.PI * 2; }
    else { while (rel > 0) rel -= Math.PI * 2; while (rel < -Math.PI * 2) rel += Math.PI * 2; }
    t = rel / sweep;
    if (t > 1) t = t - 1 < (Math.PI * 2 / Math.abs(sweep)) - t ? 1 : 0;
    d = Math.abs(Math.hypot(p.x - arc.center.x, p.y - arc.center.y) - arc.radius);
  } else {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    t = len2 > 1e-18 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    const tc = Math.max(0, Math.min(1, t));
    d = Math.hypot(p.x - (a.x + dx * tc), p.y - (a.y + dy * tc));
  }
  const tc = Math.max(0, Math.min(1, t));
  return { width: w0 + (w1 - w0) * tc, dist: d };
}

/**
 * TRIM, EXTEND, OFFSET, FILLET and JOIN rebuild a polyline's vertices. This gives each new segment the width the
 * source has where the segment lies (the nearest source segment, read at both ends), so a wide or tapered
 * polyline keeps its look. Sources without any width leave the result untouched (byte-identical for old files).
 */
export function transferPolylineWidths<T extends WidthCarrier>(sources: readonly WidthCarrier[], target: T): T {
  const wide = sources.filter((s) => s.vertices.length >= 2 && polylineHasWidth(s));
  if (wide.length === 0 || target.vertices.length < 2) return target;
  const tv = target.vertices;
  const n = tv.length;
  const segCount = target.closed ? n : n - 1;
  const out: PolylineVertex[] = tv.map((v) => ({ ...v }));
  for (let i = 0; i < segCount; i++) {
    const a = tv[i];
    const b = tv[(i + 1) % n];
    const bulge = a.bulge ?? 0;
    const arc = Math.abs(bulge) > 1e-9 ? bulgeToArc(a, b, bulge) : null;
    let mid: Point2D = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (arc) {
      const sweep = 4 * Math.atan(bulge);
      const am = Math.atan2(a.y - arc.center.y, a.x - arc.center.x) + sweep / 2;
      mid = { x: arc.center.x + arc.radius * Math.cos(am), y: arc.center.y + arc.radius * Math.sin(am) };
    }
    let best: { src: WidthCarrier; seg: number; dist: number } | null = null;
    for (const src of sources) {
      const sc = src.closed ? src.vertices.length : src.vertices.length - 1;
      for (let k = 0; k < sc; k++) {
        const hit = widthOnSegment(src, k, mid);
        if (!best || hit.dist < best.dist - 1e-9) best = { src, seg: k, dist: hit.dist };
      }
    }
    if (!best) continue;
    out[i].startWidth = widthOnSegment(best.src, best.seg, a).width;
    out[i].endWidth = widthOnSegment(best.src, best.seg, b).width;
  }
  const norm = normalizePolylineWidths(out, target.closed, undefined);
  return { ...target, vertices: norm.vertices, width: norm.width };
}
