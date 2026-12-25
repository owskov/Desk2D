import type { Point2D } from '@geom/index';
import { MIN_CAMERA_ZOOM, type CameraState } from '@core/types';

/** Reframe an extents fit in the space between overlapping side docks. Pinned docks already
 * reduce the canvas size. Only their actual overlap with the drawing surface counts. */
export function fitDockedCamera(camera: CameraState, canvas: HTMLCanvasElement | null): CameraState {
  const workspace = canvas?.closest('.cad-workspace');
  if (!canvas || !workspace) return camera;
  const view = canvas.getBoundingClientRect();
  let left = view.left, right = view.right;
  for (const dock of workspace.querySelectorAll(':scope > .cad-dock-panel')) {
    const r = dock.getBoundingClientRect();
    if (r.bottom <= view.top || r.top >= view.bottom || !r.width) continue;
    if (dock.classList.contains('left-dock')) left = Math.max(left, r.right);
    if (dock.classList.contains('right-dock')) right = Math.min(right, r.left);
  }
  const width = right - left;
  if (width <= 40 || width >= view.width) return camera;
  const zoom = Math.max(MIN_CAMERA_ZOOM, camera.zoom * width / view.width);
  return { x: camera.x + (view.left + view.right - left - right) / (2 * zoom), y: camera.y, zoom };
}

type Size = { width: number; height: number };
type Box = { minX: number; minY: number; maxX: number; maxY: number };

function shows(bb: Box, cam: CameraState, size: Size) {
  const halfW = size.width / (2 * cam.zoom), halfH = size.height / (2 * cam.zoom);
  return bb.minX >= cam.x - halfW && bb.maxX <= cam.x + halfW && bb.minY >= cam.y - halfH && bb.maxY <= cam.y + halfH;
}

/** The canvas got lower at the same width and keeps its top edge (`anchored`). A drawing that was shown whole
 * before would now lose its lower part: move it up just enough at the same zoom, or zoom out only as far as needed.
 * Returns null when the anchored view is right as it is (the drawing was not whole before, or still is). */
export function keepWholeOnShrink(bb: Box, cur: CameraState, anchored: CameraState, prev: Size, next: Size): CameraState | null {
  if (!(cur.zoom > 0) || next.height >= prev.height || !shows(bb, cur, prev) || shows(bb, anchored, next)) return null;
  const height = bb.maxY - bb.minY;
  const margin = 12 / cur.zoom;
  if ((height + 2 * margin) * cur.zoom <= next.height) {
    // Same zoom: the smallest move that brings the bottom back above the edge.
    const halfH = next.height / (2 * cur.zoom);
    const y = Math.max(Math.min(anchored.y, bb.minY + halfH - margin), bb.maxY - halfH + margin);
    return { ...anchored, y };
  }
  const zoom = Math.max(MIN_CAMERA_ZOOM, Math.min(cur.zoom, (next.height * 0.92) / Math.max(height, 1e-9)));
  return { x: cur.x, y: (bb.minY + bb.maxY) / 2, zoom };
}

export type ScreenRect =Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;

/** Side flyouts cover the drawing without resizing it. Docked panels already consume layout space. */
export function visiblePaneSpan(left: number, width: number, panels: readonly Pick<ScreenRect, 'left' | 'right'>[]) {
  let start = left;
  let end = left + width;
  for (const rect of panels) {
    if (rect.left <= left) start = Math.max(start, rect.right);
    if (rect.right >= left + width) end = Math.min(end, rect.left);
  }
  if (end - start < 40) return { width, offset: 0 };
  return { width: end - start, offset: (start + end - 2 * left - width) / 2 };
}

export interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Fit the world window into the largest usable view of its aspect ratio between
 * the visible overlay panels (Compare card, docked overlays, outcome strip, etc.).
 * Extracted from CompareResultsPanel so all modeless panels and toasts share one helper.
 */
export function fitWindowAroundPanels(
  win: [Point2D, Point2D],
  pane: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  panels: readonly ScreenRect[],
): [Point2D, Point2D] {
  const worldWidth = win[1].x - win[0].x;
  const worldHeight = win[1].y - win[0].y;
  if (!(worldWidth > 1e-9) || !(worldHeight > 1e-9) || !(pane.width > 10) || !(pane.height > 10)) {
    return win;
  }

  const gap = 8;
  let free: ScreenRect[] = [{ left: pane.left, top: pane.top, right: pane.right, bottom: pane.bottom }];
  for (const panel of panels) {
    free = free.flatMap((area) => {
      const left = panel.left - gap;
      const right = panel.right + gap;
      const top = panel.top - gap;
      const bottom = panel.bottom + gap;
      if (right <= area.left || left >= area.right || bottom <= area.top || top >= area.bottom) return [area];
      return [
        { ...area, right: left },
        { ...area, left: right },
        { ...area, bottom: top },
        { ...area, top: bottom },
      ].filter((piece) => piece.right > piece.left + 40 && piece.bottom > piece.top + 40);
    });
  }

  let best: ScreenRect | undefined;
  let scale = 0;
  for (const area of free) {
    const fit = Math.min((area.right - area.left) / worldWidth, (area.bottom - area.top) / worldHeight);
    if (fit > scale) {
      scale = fit;
      best = area;
    }
  }
  if (!best || !(scale > 0)) return win;
  const x = (win[0].x + win[1].x) / 2 + (pane.left + pane.right - best.left - best.right) / (2 * scale);
  const y = (win[0].y + win[1].y) / 2 + (best.top + best.bottom - pane.top - pane.bottom) / (2 * scale);
  // CadCanvas fits a zoom window at 92% of the pane. Compensate so the computed scale is applied cleanly.
  const halfWidth = (pane.width * 0.92) / (2 * scale);
  const halfHeight = (pane.height * 0.92) / (2 * scale);
  return [
    { x: x - halfWidth, y: y - halfHeight },
    { x: x + halfWidth, y: y + halfHeight },
  ];
}

/**
 * Convert world bounds (including zero-size single points) into a nicely padded zoom window.
 */
export function boundsToPaddedWindow(bounds: WorldBounds, minSpan = 20): [Point2D, Point2D] {
  const dx = Math.max(0, bounds.maxX - bounds.minX);
  const dy = Math.max(0, bounds.maxY - bounds.minY);
  const padX = Math.max(dx * 0.2, (minSpan - dx) * 0.5, minSpan * 0.25);
  const padY = Math.max(dy * 0.2, (minSpan - dy) * 0.5, minSpan * 0.25);
  return [
    { x: bounds.minX - padX, y: bounds.minY - padY },
    { x: bounds.maxX + padX, y: bounds.maxY + padY },
  ];
}

/**
 * Collect screen rectangles of floating/overlay panels currently obstructing `.cad-canvas-pane`.
 */
export function collectCanvasOverlayObstacles(canvasPane: Element | null): ScreenRect[] {
  if (!canvasPane) return [];
  const selectors = [
    '.compare-results-panel',
    '.modal-docked',
    '[data-testid="command-outcome-bar"]',
    '.cad-dock-panel.dock-overlay-drawer',
  ];
  const rects: ScreenRect[] = [];
  const root = canvasPane.closest('.cad-workspace') ?? document;
  for (const sel of selectors) {
    root.querySelectorAll(sel).forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
    });
  }
  return rects;
}

/**
 * Adjust a world zoom window so it centers cleanly in the unobstructed portion of `.cad-canvas-pane`.
 */
export function fitWindowInCurrentCanvas(win: [Point2D, Point2D]): [Point2D, Point2D] {
  if (typeof document === 'undefined') return win;
  const pane = document.querySelector('[data-testid="cad-viewport"], .cad-viewport');
  if (!pane) return win;
  const paneRect = pane.getBoundingClientRect();
  const obstacles = collectCanvasOverlayObstacles(pane);
  if (obstacles.length === 0) return win;
  return fitWindowAroundPanels(win, paneRect, obstacles);
}
