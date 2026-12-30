import type { ScreenRect } from './fitAroundPanels';

export interface FieldSize {
  w: number;
  h: number;
}

const GAP = 8;

const overlaps = (l: number, t: number, s: FieldSize, r: ScreenRect) =>
  l < r.right + GAP && l + s.w > r.left - GAP && t < r.bottom + GAP && t + s.h > r.top - GAP;

/**
 * Where a small edit field next to a point on the drawing goes, in screen pixels: beside the point, inside the
 * drawing area, and never under an open panel such as Parameters & constraints (bindinger-valg-01). When the place
 * beside the point is under a panel, the field moves just left of it, then right of it, then above or below it.
 */
export function fieldClearOfPanels(
  anchor: { x: number; y: number },
  size: FieldSize,
  area: ScreenRect,
  panels: readonly ScreenRect[],
): { left: number; top: number } {
  const clampL = (l: number) => Math.min(Math.max(area.left + GAP, l), Math.max(area.left + GAP, area.right - size.w - GAP));
  const clampT = (t: number) => Math.min(Math.max(area.top + GAP, t), Math.max(area.top + GAP, area.bottom - size.h - GAP));
  const left = clampL(anchor.x + GAP);
  const top = clampT(anchor.y + 4);
  const blocker = panels.find((p) => overlaps(left, top, size, p));
  if (!blocker) return { left, top };
  const tries: Array<[number, number]> = [
    [blocker.left - GAP - size.w, top],
    [blocker.right + GAP, top],
    [left, blocker.top - GAP - size.h],
    [left, blocker.bottom + GAP],
  ];
  for (const [l, t] of tries) {
    const cl = clampL(l), ct = clampT(t);
    if (Math.abs(cl - l) < 0.5 && Math.abs(ct - t) < 0.5 && !panels.some((p) => overlaps(cl, ct, size, p))) return { left: cl, top: ct };
  }
  // No free place: stay beside the point; the field is drawn in front of the panel.
  return { left, top };
}
