import type { Point2D } from '@geom/index';
import { MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM } from './types';

/**
 * How far the model view can zoom in (zoom-meget-smaa-dele-01).
 *
 * Coordinates are 64-bit numbers. Near the coordinate M the closest numbers lie `coordinateStep(M)` apart, and a point
 * is drawn at `(x - camera.x) · zoom` px, so on screen it can only move in steps of `coordinateStep(M) · zoom` px.
 * Up to a quarter pixel (the renderer's curve tolerance) that step cannot be seen, so the view does not shake.
 * That gives the one lower bound used by every zoom entry: it depends on where in the drawing the view is, never on
 * the zoom the view has now. Near 0,0 the existing camera ceiling (1e12 px per unit) is lower and applies instead.
 */
export const STEADY_STEP_PX = 0.25;

/** Distance between neighbouring 64-bit numbers around `magnitude` (the unit in the last place, at least that of 1). */
export function coordinateStep(magnitude: number): number {
  const m = Math.abs(magnitude);
  if (!Number.isFinite(m)) return Infinity;
  return 2 ** (Math.floor(Math.log2(Math.max(m, 1))) - 52);
}

/** The largest zoom (px per drawing unit) that stays steady around `magnitude`. */
export function maxSteadyZoom(magnitude: number): number {
  return Math.min(MAX_CAMERA_ZOOM, STEADY_STEP_PX / coordinateStep(magnitude));
}

/** The largest steady zoom for a view centred on `center`. */
export function maxSteadyZoomAt(center: Point2D): number {
  return maxSteadyZoom(Math.max(Math.abs(center.x), Math.abs(center.y)));
}

/** Clamp a model zoom to the camera range and to the steady limit at `center`. */
export function clampModelZoom(zoom: number, center: Point2D): number {
  return Math.max(MIN_CAMERA_ZOOM, Math.min(maxSteadyZoomAt(center), zoom));
}

/** True when the zoom sits on the steady limit set by the coordinates (not on the plain camera ceiling near 0,0). */
export function atCoordinateLimit(zoom: number, center: Point2D): boolean {
  const limit = maxSteadyZoomAt(center);
  return limit < MAX_CAMERA_ZOOM && zoom >= limit * (1 - 1e-9);
}

export type ViewBox = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * The zoom that shows `box` in a pane of `paneW` × `paneH` px with `fill` (e.g. 0.92 of the pane), and its centre.
 * A side without extent (a horizontal or vertical line) fits on the other side. A box without extent at all (one
 * point) returns null: there is nothing to fit, so the caller keeps its zoom.
 */
export type FittedView = { x: number; y: number; zoom: number; /** The coordinates stopped the zoom short. */ limited: boolean };

export function fitViewToBox(box: ViewBox, paneW: number, paneH: number, fill: number): FittedView | null {
  const w = box.maxX - box.minX, h = box.maxY - box.minY;
  if (![box.minX, box.minY, box.maxX, box.maxY].every(Number.isFinite) || !(w >= 0 && h >= 0)) return null;
  const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const step = coordinateStep(Math.max(Math.abs(box.minX), Math.abs(box.maxX), Math.abs(box.minY), Math.abs(box.maxY)));
  // Below a few number steps the box is one point: the two ends are the same number or its neighbours.
  const zw = w > 4 * step ? paneW / w : Infinity;
  const zh = h > 4 * step ? paneH / h : Infinity;
  const raw = Math.min(zw, zh);
  if (!Number.isFinite(raw)) return null;
  const zoom = clampModelZoom(raw * fill, center);
  return { ...center, zoom, limited: zoom < raw * fill };
}

/**
 * A zoom window whose corners are the same point (two clicks on one spot, or OSNAP pulling both corners onto one
 * point) has nothing to show and is refused. Any other window is shown, at most as close as the coordinates allow.
 */
export function isPointWindow(a: Point2D, b: Point2D): boolean {
  return fitViewToBox(
    { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }, 1, 1, 1,
  ) === null;
}

/**
 * ZOOM E / ZOOM A, the double click on the wheel and opening a file: the drawing's extents fill 85 % of the pane.
 * A drawing that is one point gets the 10-unit view around it that every drawing used to get as its minimum.
 */
export function extentsCamera(box: ViewBox, paneW: number, paneH: number): FittedView {
  const fit = fitViewToBox(box, paneW, paneH, 0.85);
  if (fit) return fit;
  const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const want = Math.min(paneW / 10, paneH / 10) * 0.85;
  const zoom = clampModelZoom(want, center);
  return { ...center, zoom, limited: zoom < want };
}
