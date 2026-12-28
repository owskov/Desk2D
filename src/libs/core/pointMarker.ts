import type { Point2D } from '@geom/index';

/**
 * How a POINT is drawn (PDMODE / PDSIZE). One shape for the screen, the plot preview, PDF, print and SVG.
 *
 * PDMODE = figure + flags. Figure (PDMODE & 31): 0 dot, 1 nothing, 2 plus, 3 cross, 4 short tick upwards.
 * Flags: 32 adds a circle, 64 adds a square. Measured on plots of synthetic files with the reference CAD:
 * for a mark size S (the PDSIZE size), the plus and the cross reach S from the point (2·S across), and the
 * circle and the square are S across. The tick runs from the point S/2 upwards.
 */
export interface PointMarkerShape {
  /** A filled dot on the point (figure 0). */
  dot: boolean;
  /** Line segments for a mark of size 1, centred on the point; y points up. */
  lines: Array<[Point2D, Point2D]>;
  /** Circle radius for a mark of size 1. */
  circle?: number;
  /** Half the side of the square for a mark of size 1. */
  square?: number;
}

const D = Math.SQRT1_2;
const FIGURES: Record<number, Array<[Point2D, Point2D]>> = {
  2: [[{ x: -1, y: 0 }, { x: 1, y: 0 }], [{ x: 0, y: -1 }, { x: 0, y: 1 }]],
  3: [[{ x: -D, y: -D }, { x: D, y: D }], [{ x: -D, y: D }, { x: D, y: -D }]],
  4: [[{ x: 0, y: 0 }, { x: 0, y: 0.5 }]],
};

const SHAPES = new Map<number, Readonly<PointMarkerShape> | null>();

/**
 * The mark for a PDMODE, or null when nothing is drawn (PDMODE 1). An unknown figure draws a dot.
 * Shared and cached per PDMODE (the screen asks for every point in every frame): do not change it.
 */
export function pointMarkerShape(pdmode: number): Readonly<PointMarkerShape> | null {
  const mode = Number.isFinite(pdmode) ? Math.max(0, Math.round(pdmode)) : 0;
  const hit = SHAPES.get(mode);
  if (hit !== undefined) return hit;
  const figure = mode & 31;
  const shape: PointMarkerShape = {
    dot: figure === 0 || figure > 4,
    lines: FIGURES[figure] ?? [],
    ...(mode & 32 ? { circle: 0.5 } : {}),
    ...(mode & 64 ? { square: 0.5 } : {}),
  };
  const out = shape.dot || shape.lines.length || shape.circle || shape.square ? shape : null;
  if (SHAPES.size < 256) SHAPES.set(mode, out);
  return out;
}

/** Half the width of the mark for a size of 1, as drawn by `pointMarkerShape` (the dot excluded). */
export function pointMarkerReach(shape: Readonly<PointMarkerShape>): number {
  let r = Math.max(shape.circle ?? 0, shape.square ?? 0);
  for (const [a, b] of shape.lines) r = Math.max(r, Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y));
  return r;
}

/** PDSIZE 0 means 5 percent, as in DXF and DWG files. */
export const POINT_RELATIVE_DEFAULT_PERCENT = 5;
/** On paper a mark is never smaller than this (mm): the screen likewise never draws one below 4 px. */
export const POINT_MARK_MIN_MM = 1;
/** On screen a mark is never smaller than this (px), whatever PDSIZE says. */
export const POINT_SCREEN_MIN_PX = 4;
/** Diameter of the PDMODE 0 dot on paper (mm). */
export const POINT_DOT_MM = 0.5;

/** Drafting symbol in CSS pixels. Fit has no requested drawing scale, so use the same
 * physical limit (96 CSS px/in) on the sheet, independent of preview zoom and device DPI. */
const CSS_PX_PER_MM = 96 / 25.4;

export function draftingPointSizePx(pdsize: number, heightPx?: number): number {
  if (pdsize > 0) return Math.max(4, Math.min(14, pdsize * 0.8));
  return plotPointMarkSizeMm(pdsize, 0, heightPx ?? 0, CSS_PX_PER_MM * POINT_MARK_MIN_MM);
}

export function paperPointSizeMm(pdsize: number, mmPerUnit: number, windowHeightMm: number, fit = false): number {
  const size = plotPointMarkSizeMm(pdsize, mmPerUnit, windowHeightMm);
  return fit && pdsize > 0 ? Math.min(size, draftingPointSizePx(pdsize) / CSS_PX_PER_MM) : size;
}

/** Reserve the maximum reach in paper space before the automatic scale is known. */
export function pointFitPadMm(pdmode: number, pdsize: number, heightMm: number): number {
  const shape = pointMarkerShape(pdmode);
  if (!shape) return 0;
  const size = draftingPointSizePx(pdsize, heightMm * CSS_PX_PER_MM) / CSS_PX_PER_MM;
  return Math.max(size * pointMarkerReach(shape), shape.dot ? POINT_DOT_MM / 2 : 0);
}

/**
 * Size S of a point mark on paper, in mm (see `pointMarkerShape` for what S measures).
 *
 * - PDSIZE > 0 is an absolute size in drawing units: it is printed at the scale of the sheet or viewport.
 * - PDSIZE 0 and negative are relative: the plus is |PDSIZE| percent (0 = 5 %) of the height of the printed
 *   window across, so S = |PDSIZE| / 200 × that height. The window is the model area of the sheet, the
 *   viewport or the tile, never the screen, so the print does not depend on the zoom on screen.
 * - Never smaller than `POINT_MARK_MIN_MM`, so a point stays visible at any scale.
 *
 * @param mmPerUnit paper millimetres per drawing unit in this window
 * @param windowHeightMm height of the printed window on paper (mm)
 * @param minSize the smallest mark, in the same unit as the result (an SVG passes its own)
 */
export function plotPointMarkSizeMm(pdsize: number, mmPerUnit: number, windowHeightMm: number, minSize = POINT_MARK_MIN_MM): number {
  const size = Number.isFinite(pdsize) ? pdsize : 0;
  const mm = size > 0
    ? size * mmPerUnit
    : ((size === 0 ? POINT_RELATIVE_DEFAULT_PERCENT : -size) / 200) * windowHeightMm;
  return Math.max(minSize, Number.isFinite(mm) ? mm : 0);
}
