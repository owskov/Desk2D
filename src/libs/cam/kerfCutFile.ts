import { isEntityVisible, type CadDocument, type CadEntity } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { historyCount, historyLine } from '@core/historyMessage';
import {
  CAM_KERF_LAYER,
  analyzeCamContours,
  applyKerfToolpathPlan,
  getKerfPaths,
  planKerfToolpaths,
} from './camOps';

/**
 * One shared rule for every file that carries kerf toolpaths (CNC / CAM DXF, SVG and ZIP, sheet files after NEST,
 * Laser Studio): a toolpath is only used while it is up to date for its outline (the same freshness check as the
 * G-code, {@link getKerfPaths}). An out-of-date toolpath blocks the file; one click makes it again.
 */
export interface StaleKerfToolpath {
  kerfId: string;
  /** The outline (contour id) the toolpath was made for, or null when that outline no longer exists. */
  sourceId: string | null;
  /** The cutter width the toolpath was made for (drawing units). */
  width: number;
}

const isLiveKerf = (e: CadEntity, doc: CadDocument) =>
  Boolean(e.camKerf) && e.layer.toUpperCase() === CAM_KERF_LAYER && isEntityVisible(e, doc);

/** The source entity ids a toolpath was made from. */
export const kerfSourceEntityIds = (e: CadEntity): string[] =>
  e.camKerf ? (e.camKerf.sourceIds?.length ? e.camKerf.sourceIds : [e.camKerf.sourceId]) : [];

/**
 * Visible kerf toolpaths that are out of date: the outline changed (geometry, part/hole side, a copied path) since
 * they were made, or the outline is gone. `include` narrows the check to the toolpaths a file would use.
 */
export function staleKerfToolpaths(doc: CadDocument, include?: (kerf: CadEntity) => boolean): StaleKerfToolpath[] {
  if (!doc.entities.some((e) => e.camKerf)) return [];
  const info = getKerfPaths(doc);
  const fresh = new Set<string>();
  const keyOf = new Map<string, string>();
  for (const [key, k] of info) {
    keyOf.set(k.kerfId, key);
    if (k.fresh) fresh.add(k.kerfId);
  }
  const out: StaleKerfToolpath[] = [];
  for (const e of doc.entities) {
    if (!isLiveKerf(e, doc) || fresh.has(e.id) || (include && !include(e))) continue;
    const k = e.camKerf!;
    const sourceId = keyOf.get(e.id) ?? (info.has(k.sourceId) ? k.sourceId : null);
    out.push({ kerfId: e.id, sourceId, width: k.width });
  }
  return out;
}

/** What {@link refreshStaleKerfToolpaths} changed. */
export interface KerfRefreshResult {
  doc: CadDocument;
  /** New toolpaths made for the current outlines. */
  updated: number;
  /** Out-of-date toolpaths removed without a new one (the outline is gone, or now too narrow for the cutter). */
  removed: number;
}

/**
 * Make the out-of-date toolpaths again for the outlines as they are now, each with the cutter width it was made for
 * (the same KERFCOMP rule as step 3 of CNC / CAM). A toolpath whose outline is gone or can no longer be offset is
 * removed, so an old path can never be cut by mistake. One document change, so one Undo step.
 */
export function refreshStaleKerfToolpaths(doc: CadDocument, stale: readonly StaleKerfToolpath[]): KerfRefreshResult {
  let next = doc;
  const remade = new Set<string>();
  const byWidth = new Map<number, Set<string>>();
  for (const s of stale) {
    if (!s.sourceId || !(s.width > 0)) continue;
    const ids = byWidth.get(s.width) ?? new Set<string>();
    ids.add(s.sourceId);
    byWidth.set(s.width, ids);
  }
  for (const [width, ids] of byWidth) {
    const contourIds = [...ids].filter((id) => analyzeCamContours(next).contourById.has(id));
    if (contourIds.length === 0) continue;
    const plan = planKerfToolpaths(next, contourIds, width);
    for (const id of plan.result.sourceIdsOfCreated) remade.add(id);
    next = applyKerfToolpathPlan(next, plan);
  }
  // Whatever was not replaced above goes: an out-of-date toolpath is never left in the drawing to be cut.
  const leftover = new Set(stale.map((s) => s.kerfId));
  if (next.entities.some((e) => leftover.has(e.id))) next = { ...next, entities: next.entities.filter((e) => !leftover.has(e.id)) };
  const removed = new Set(stale.filter((s) => !s.sourceId || !remade.has(s.sourceId)).map((s) => s.sourceId ?? s.kerfId)).size;
  return { doc: next, updated: remade.size, removed };
}

/** Out-of-date toolpaths that a sheet file after NEST would carry (both its outlines are packed parts). */
export function nestSheetsStaleKerf(doc: CadDocument): StaleKerfToolpath[] {
  const packed = new Set(doc.entities.filter((e) => !e.camKerf && e.nestCopy?.role === 'part').map((e) => e.id));
  if (packed.size === 0) return [];
  return staleKerfToolpaths(doc, (k) => kerfSourceEntityIds(k).every((id) => packed.has(id)));
}

/** Said when a file is not written because of out-of-date toolpaths: what is old, and that one click makes them again. */
export function staleKerfFileText(n: number, lang: AppLanguage): string {
  return n === 1
    ? trUi('Not saved: 1 kerf toolpath is out of date. Its outline changed after the toolpath was made, so the file would cut the old path. Make the toolpaths again, then save the file.', lang)
    : trFmt('Not saved: {v0} kerf toolpaths are out of date. Their outlines changed after the toolpaths were made, so the file would cut the old paths. Make the toolpaths again, then save the file.', { v0: n }, lang);
}

/** The one click next to {@link staleKerfFileText}. */
export const staleKerfRefreshLabel = (lang: AppLanguage): string => trUi('Make the toolpaths again', lang);

/** History line after the one click (English, shown in the UI language by the history). */
export function staleKerfRefreshedLog(r: Pick<KerfRefreshResult, 'updated' | 'removed'>): string {
  const made = historyCount(r.updated, 'Made 1 out-of-date kerf toolpath again for its outline as it is now.', 'Made {count} out-of-date kerf toolpaths again for their outlines as they are now.');
  const removed = historyCount(r.removed, 'Removed 1 toolpath whose outline is gone or too narrow for the cutter.', 'Removed {count} toolpaths whose outlines are gone or too narrow for the cutter.');
  if (r.updated > 0 && r.removed > 0) return historyLine('KERFCOMP: {made} {removed}', { made, removed });
  return historyLine('KERFCOMP: {made}', { made: r.updated > 0 ? made : removed });
}
