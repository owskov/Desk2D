import { closestPointOnSegment, dist, type Point2D } from '@geom/index';
import { buildInspectionFrameLayout, computeDimensionGeometry, resolveDimStyle, type ComputedDimension } from './entityOps';
import type { CadDocument, DimensionEntity } from './types';
import { estimateTextWidth } from './textMetrics';

// What a dimension looks like, drawn once for every output: the canvas, the plot preview, the PDF
// (plot, print and tiled print) and the SVG all take their strokes from here, so a sheet shows
// exactly what the screen shows. Everything is in drawing units; each output only maps the points.

/**
 * The geometry a dimension is drawn with. A radius or diameter whose text sits outside the circle
 * also gets its leader from the arrow to the text (`ext1Start` → `ext1End`), as on screen.
 */
export function dimensionDisplayGeometry(dim: DimensionEntity, doc: CadDocument): ComputedDimension {
  return computeDimensionGeometry(dim, doc, true);
}

/** Height of dimension lettering in drawing units (text height × dimension scale). */
export function dimensionTextHeight(dim: DimensionEntity, doc: CadDocument): number {
  const ds = resolveDimStyle(dim, doc);
  return ds.textHeight * (dim.dimScale ?? ds.scale ?? 1);
}

export interface DimensionJogLine {
  /** The piece of the dimension line left open under the zig-zag. */
  gap: [Point2D, Point2D];
  /** The zig-zag across that gap. */
  zigzag: Point2D[];
}

/**
 * DIMJOGLINE: the zig-zag on a straight dimension line at the projected jog point, and the classic
 * zig-zag in the middle of a jogged radius that has no override centre. A jogged radius with an
 * override centre has its jog in its own path (`jogPath`); arcs get none.
 */
export function dimensionJogLine(dim: DimensionEntity, g: ComputedDimension, doc: CadDocument): DimensionJogLine | null {
  const jogged = dim.dimType === 'jogged';
  if ((jogged ? !!dim.jogPoint : !dim.jogPoint) || g.arc) return null;
  const a = g.dimLineStart;
  const b = g.dimLineEnd;
  const len = dist(a, b);
  const finite = (p: Point2D) => Number.isFinite(p.x) && Number.isFinite(p.y);
  if (!(len > 1e-9) || !finite(a) || !finite(b) || (dim.jogPoint && !finite(dim.jogPoint))) return null;
  const size = Math.min(len * 0.25, dimensionTextHeight(dim, doc) * 0.75);
  if (!(size > 1e-9)) return null;
  const at = dim.jogPoint ? closestPointOnSegment(dim.jogPoint, a, b).point : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const t = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  // The first zig goes to the right of the line's direction, as it always has on screen.
  const n = { x: t.y, y: -t.x };
  const local = (along: number, across: number): Point2D => ({
    x: at.x + (t.x * along + n.x * across) * size,
    y: at.y + (t.y * along + n.y * across) * size,
  });
  return {
    gap: [local(-0.5, 0), local(0.5, 0)],
    zigzag: [local(-0.5, 0), local(-0.18, -0.75), local(0.18, 0.75), local(0.5, 0)],
  };
}

/** Leave the jog's gap open in straight strokes of the dimension line (pieces shorter than 1e-9 drop out). */
export function openJogGap(segments: Array<[Point2D, Point2D]>, jog: DimensionJogLine | null): Array<[Point2D, Point2D]> {
  if (!jog) return segments;
  const [g0, g1] = jog.gap;
  const glen = dist(g0, g1);
  const dir = { x: (g1.x - g0.x) / glen, y: (g1.y - g0.y) / glen };
  const along = (p: Point2D) => (p.x - g0.x) * dir.x + (p.y - g0.y) * dir.y;
  const off = (p: Point2D) => Math.abs((p.x - g0.x) * dir.y - (p.y - g0.y) * dir.x);
  const out: Array<[Point2D, Point2D]> = [];
  for (const [p, q] of segments) {
    // Only pieces lying on the dimension line through the gap are cut.
    if (off(p) > glen * 1e-6 || off(q) > glen * 1e-6) {
      out.push([p, q]);
      continue;
    }
    const tp = along(p);
    const tq = along(q);
    const lo = Math.min(tp, tq);
    const hi = Math.max(tp, tq);
    const first = tp <= tq ? p : q;
    const last = tp <= tq ? q : p;
    const point = (t: number): Point2D => ({ x: g0.x + dir.x * t, y: g0.y + dir.y * t });
    if (hi <= 0 || lo >= glen) {
      out.push([p, q]);
      continue;
    }
    if (lo < 0 && -lo > 1e-9) out.push([first, point(0)]);
    if (hi > glen && hi - glen > 1e-9) out.push([point(glen), last]);
  }
  return out;
}

export interface DimensionInspectionFrame {
  /** Closed outline (rounded or pointed ends) and the dividers beside the value. */
  strokes: Point2D[][];
  /** The inspection label (left) and rate (right), centred on `pos` with their baseline there. */
  texts: Array<{ text: string; pos: Point2D }>;
  /** Lettering height used for the frame's label and rate, in drawing units. */
  fontHeight: number;
  /** Text direction (radians), the same as the dimension text. */
  angle: number;
}

/** Width of dimension lettering for layout, the same estimate as wrapDimLabel (TEXT_CHAR_WIDTH × height per character). */
function letteringWidth(text: string, fontHeight: number): number {
  return estimateTextWidth(text, fontHeight);
}

/**
 * DIMINSPECT: the inspection frame [ label | value | rate ] around the dimension value, in the
 * dimension text's own frame. One width estimate for every output, so the frame is the same on
 * screen and on paper; the padding (0.4 × height each side) absorbs the different fonts.
 */
export function dimensionInspectionFrame(
  dim: DimensionEntity,
  g: ComputedDimension,
  doc: CadDocument,
  measureWidth: (text: string, height: number) => number = letteringWidth,
): DimensionInspectionFrame | null {
  if (!dim.inspection) return null;
  // Capitals of the label and rate are the dimension text height, as the value's.
  const f = dimensionTextHeight(dim, doc);
  return buildInspectionFrameLayout(dim.inspection, g.label, g.textPoint, g.textAngle, f, measureWidth);
}
