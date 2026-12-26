import type { UxCanvasOverlay } from '../libs/renderer/canvasRenderer';

/**
 * The open-gap marks of a failed HATCH / GRADIENT click belong to the active command in the drawing it ran in;
 * when `whenIdle` is true (e.g. finished JOIN showing a gap repair offer), they stay while idle in that tab and
 * go away as soon as another command starts or another drawing is shown.
 */
export function gapMarksStale(
  gapFor: UxCanvasOverlay['gapFor'],
  activeCommandName: string | undefined,
  tabId: string,
): boolean {
  if (!gapFor) return false;
  if (gapFor.tabId !== tabId) return true;
  if (gapFor.whenIdle) return Boolean(activeCommandName);
  return gapFor.command !== activeCommandName;
}

/** The overlay without its open-gap marks (a running outcome flash stays). */
export function withoutGapMarks(prev: UxCanvasOverlay | null): UxCanvasOverlay | null {
  if (!prev?.gapFor) return prev;
  const { gapFor: _gap, markers: _markers, activeIndex: _active, ...rest } = prev;
  return Object.keys(rest).length > 0 ? rest : null;
}
