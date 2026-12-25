import type { UxCanvasOverlay } from '../libs/renderer/canvasRenderer';

/**
 * The open-gap marks of a failed HATCH / GRADIENT click belong to the command that made them, in the drawing it ran
 * in. They no longer apply once that command has ended (Esc, Enter or another command) or another drawing is shown.
 */
export function gapMarksStale(
  gapFor: UxCanvasOverlay['gapFor'],
  activeCommandName: string | undefined,
  tabId: string,
): boolean {
  if (!gapFor) return false;
  return gapFor.tabId !== tabId || gapFor.command !== activeCommandName;
}

/** The overlay without its open-gap marks (a running outcome flash stays). */
export function withoutGapMarks(prev: UxCanvasOverlay | null): UxCanvasOverlay | null {
  if (!prev?.gapFor) return prev;
  const { gapFor: _gap, markers: _markers, activeIndex: _active, ...rest } = prev;
  return Object.keys(rest).length > 0 ? rest : null;
}
