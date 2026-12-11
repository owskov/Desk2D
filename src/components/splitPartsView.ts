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


