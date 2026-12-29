import type { CadEntity } from '../libs/core/types';
import { arcEndpoints } from '@geom/index';
import { trUi, type AppLanguage } from '@core/i18n';
import type { UxCanvasOverlay, UxInspectMarker } from '../libs/renderer/canvasRenderer';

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

/** A wide opening can be deliberate. Identify both ends without offering to bridge it. */
export function joinOpenEndMarkers(
  entities: readonly CadEntity[],
  changedIds: readonly string[],
  lang: AppLanguage,
): UxInspectMarker[] {
  const joined = new Set(changedIds);
  const markers: UxInspectMarker[] = [];
  const label = trUi('Open end', lang);
  for (const entity of entities) {
    if (!joined.has(entity.id)) continue;
    if (entity.type === 'polyline' && !entity.closed && entity.vertices.length >= 2) {
      const v = entity.vertices;
      markers.push({ kind: 'gap', point: v[0], label }, { kind: 'gap', point: v[v.length - 1], label });
    } else if (entity.type === 'line') {
      markers.push({ kind: 'gap', point: entity.p1, label }, { kind: 'gap', point: entity.p2, label });
    } else if (entity.type === 'arc') {
      const { start, end } = arcEndpoints(entity);
      markers.push({ kind: 'gap', point: start, label }, { kind: 'gap', point: end, label });
    }
    // Keep dense selections readable and cheap to redraw.
    if (markers.length >= 12) break;
  }
  return markers;
}
