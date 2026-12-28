import type { Point2D } from '@geom/index';

/**
 * billede-placering-01 (K5 of finde-ux-20261225-1015): the part of a clipped picture (IMAGECLIP) or PDF underlay
 * (PDFCLIP) that is visible. Grips, the selection frame, clicks, OSNAP and Zoom Extents follow this outline instead of
 * the corners of the whole picture, which hung in empty space after a clip. Without a clip it is the frame itself.
 *
 * The frame is a rectangle (convex), so the clip polygon is cut by it with Sutherland–Hodgman: four passes over the clip
 * polygon's points, cheap enough for hit tests. A clip that lies wholly outside the frame leaves no visible part; the
 * clip polygon is used then, so the object can still be found and picked where its boundary is.
 */
export function visibleUnderlayOutline(frame: readonly Point2D[], clip: readonly Point2D[] | undefined): Point2D[] {
  if (!clip || clip.length < 3) return frame.slice();
  const area = signedArea(frame);
  const sign = area < 0 ? -1 : 1;
  let out: Point2D[] = clip.slice();
  for (let i = 0; i < frame.length && out.length; i++) {
    const a = frame[i];
    const b = frame[(i + 1) % frame.length];
    // Inside = to the left of a→b for a counter-clockwise frame (right for a clockwise one).
    const side = (p: Point2D) => sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j];
      const q = input[(j + 1) % input.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
  }
  const cleaned = dropRepeats(out);
  return cleaned.length >= 3 ? cleaned : clip.slice();
}

function signedArea(poly: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function dropRepeats(poly: Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 1e-9 || Math.abs(last.y - p.y) > 1e-9) out.push(p);
  }
  while (out.length > 1 && Math.abs(out[0].x - out[out.length - 1].x) <= 1e-9 && Math.abs(out[0].y - out[out.length - 1].y) <= 1e-9) out.pop();
  return out;
}

/**
 * The two grip places on the visible outline, in the frame's own axes (`origin`, `u` along the width, `v` along the
 * height): `anchor` is the corner nearest the frame's lower-left, `far` the one opposite. For an unclipped frame these
 * are the frame's own lower-left and upper-right corners.
 */
export function outlineGripCorners(outline: readonly Point2D[], origin: Point2D, u: Point2D, v: Point2D): { anchor: Point2D; far: Point2D } {
  let anchor = outline[0];
  let far = outline[0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of outline) {
    const dx = p.x - origin.x;
    const dy = p.y - origin.y;
    const s = dx * u.x + dy * u.y + dx * v.x + dy * v.y;
    if (s < lo - 1e-12) { lo = s; anchor = p; }
    if (s > hi + 1e-12) { hi = s; far = p; }
  }
  return { anchor, far };
}

/** Distance from `p` to the outline: 0.5 inside (as a filled area is picked), else to the nearest edge. */
export function distanceToOutline(outline: readonly Point2D[], p: Point2D): number {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i];
    const b = outline[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2)) : 0;
    best = Math.min(best, Math.hypot(p.x - (a.x + ex * t), p.y - (a.y + ey * t)));
  }
  return inside ? 0.5 : best;
}
