import type { CadEntity } from '../libs/core/types';
import type { UxCanvasOverlay } from '../libs/renderer/canvasRenderer';

/**
 * Open-gap marks belong to the command and drawing tab that made them:
 * - For interactive HATCH / GRADIENT clicks: stay while that command runs in that tab, cleared on Esc, another command or tab switch.
 * - For instant HATCHLEAKS checks (`persistWhileIdle: true`): stay while idle on the same drawing until the user edits
 *   anything (`currentEntities !== entitiesRef`), starts a new command, presses Esc, or switches tabs.
 * - For a completed JOIN, keep the offer while idle on the same tab.
 */
export function gapMarksStale(
  gapFor: UxCanvasOverlay['gapFor'],
  activeCommandName: string | undefined,
  tabId: string,
  currentEntities?: readonly CadEntity[],
): boolean {
  if (!gapFor) return false;
  if (gapFor.tabId !== tabId) return true;
  if (gapFor.whenIdle) return Boolean(activeCommandName);
  if (gapFor.persistWhileIdle) {
    if (activeCommandName !== undefined) return true;
    if (gapFor.entitiesRef && currentEntities && gapFor.entitiesRef !== currentEntities) return true;
    return false;
  }
  return gapFor.command !== activeCommandName;
}

/** The overlay without its open-gap marks (a running outcome flash stays). */
export function withoutGapMarks(prev: UxCanvasOverlay | null): UxCanvasOverlay | null {
  if (!prev?.gapFor) return prev;
  const { gapFor: _gap, markers: _markers, activeIndex: _active, ...rest } = prev;
  return Object.keys(rest).length > 0 ? rest : null;
}
