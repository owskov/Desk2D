import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { isEntityVisible, type CadDocument, type CadEntity } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { historyCount, historyLine } from '@core/historyMessage';
import {
  CAM_KERF_LAYER,
  analyzeCamContours,
  applyKerfToolpathPlan,
  getKerfPaths,
  kerfScope,
  kerfWidthMatches,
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

/** How a file uses the kerf toolpaths of the drawing (Laser Studio and other cut files that take the drawing as is). */
export interface KerfCutSubstitution {
  /** The drawing with every outline that has an up-to-date toolpath left out (the toolpath is cut instead). */
  doc: CadDocument;
  /** The scope with each outline replaced by its toolpath (null = the whole drawing). */
  scopeIds: readonly string[] | null;
  /** Outlines left out and toolpaths used: Apply removes both, as both went into the file. */
  consumedIds: string[];
  /** Up-to-date toolpaths cut instead of their outline. */
  used: number;
  /** Distinct cutter widths of those toolpaths (drawing units). */
  widths: number[];
  /** Out-of-date toolpaths in the scope: the file must not be made until they are made again. */
  stale: StaleKerfToolpath[];
}

/**
 * The shared map from outline to its current kerf toolpath ({@link getKerfPaths}), applied to a cut file: where an
 * outline (part or hole) has an up-to-date toolpath the toolpath is cut and the outline is left out, never both.
 * Selecting only the outline or only the toolpath gives the same file. Without kerf toolpaths the drawing and the
 * scope are returned as they are (same objects), so the file is byte for byte as before.
 */
export function substituteKerfToolpaths(doc: CadDocument, scopeIds: readonly string[] | null): KerfCutSubstitution {
  const scope = scopeIds && scopeIds.length > 0 ? new Set(scopeIds) : null;
  const none: KerfCutSubstitution = { doc, scopeIds, consumedIds: [], used: 0, widths: [], stale: [] };
  if (!doc.entities.some((e) => isLiveKerf(e, doc))) return none;
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  /** A toolpath belongs to the scope when it, or any piece of its outline, is selected. */
  const inScope = (kerf: CadEntity) => !scope || scope.has(kerf.id) || kerfSourceEntityIds(kerf).some((id) => scope.has(id));
  const stale = staleKerfToolpaths(doc, inScope);
  const info = getKerfPaths(doc);
  const dropOutline = new Set<string>();
  const useKerf = new Set<string>();
  const widths = new Set<number>();
  for (const [key, k] of info) {
    if (!k.fresh || k.embedded) continue;
    const kerf = byId.get(k.kerfId);
    if (!kerf || !inScope(kerf)) continue;
    useKerf.add(k.kerfId);
    widths.add(k.width);
    for (const id of analysis.contourById.get(key)?.sourceEntityIds ?? kerfSourceEntityIds(kerf)) dropOutline.add(id);
  }
  // A toolpath without a current outline in the scope (out of date, or its outline was deleted) is never cut as
  // a shape of its own: it is left out, and the stale list blocks the file.
  const dropKerf = new Set(doc.entities.filter((e) => isLiveKerf(e, doc) && !useKerf.has(e.id)).map((e) => e.id));
  if (useKerf.size === 0 && stale.length === 0) return none;
  const entities = doc.entities.filter((e) => !dropOutline.has(e.id) && !dropKerf.has(e.id));
  const nextScope = scope
    ? [...new Set([...[...scope].filter((id) => !dropOutline.has(id) && !dropKerf.has(id)), ...useKerf])]
    : null;
  return {
    doc: { ...doc, entities },
    scopeIds: nextScope,
    consumedIds: [...dropOutline, ...useKerf],
    used: useKerf.size,
    widths: [...widths],
    stale,
  };
}

/**
 * Check the source before splitting or moving sheets. A partial set of paths,
 * including a hidden one, can disappear during that conversion. Only paths
 * positively linked to unplaced geometry are outside the sheet job.
 */
export function unsafeNestSheetKerf(doc: CadDocument): boolean {
  if (!doc.entities.some(e => e.nestCopy?.role === 'part')) return false;
  const paths = doc.entities.filter(e => e.camKerf || e.layer.toUpperCase() === CAM_KERF_LAYER);
  if (!paths.length) return false;
  const originals = new Set(doc.entities.filter(e => !e.nestCopy && !e.camKerf && e.layer.toUpperCase() !== CAM_KERF_LAYER).map(e => e.id));
  return paths.some(e => !e.camKerf || e.nestCopy?.role === 'part' || e.camKerf.sheetOffset ||
    kerfSourceEntityIds(e).some(id => !originals.has(id)));
}

/**
 * Laser Studio, Laser Clean and split part files can lose the
 * source or carry both paths even when every offset is fresh. Check the input
 * before filtering layers or replacing outlines. As in the sheet guard, a
 * legacy CAM_KERF path may have lost its source metadata in transit.
 */
export function laserCamOutputBlocker(doc: CadDocument, lang: AppLanguage): string | null {
  const pending = [doc.entities];
  const visited = new Set<string>();
  while (pending.length) {
    for (const e of pending.pop()!) {
      if (e.camKerf || e.layer.toUpperCase() === CAM_KERF_LAYER) {
        return trUi('CAM toolpaths in this drawing could cause missing cuts or cut an edge twice. This operation is blocked. No file was written and the drawing is unchanged.', lang);
      }
      if (e.type !== 'insert' || visited.has(e.blockName)) continue;
      visited.add(e.blockName);
      if (Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName)) {
        pending.push(doc.blocks[e.blockName].entities);
      }
    }
  }
  return null;
}

// Only a deliberate partial selection keeps its own Laser Clean rules.
// The automatic sheet filter can hide CAM paths outside the packed parts.
export function laserCleanCamBlocker(doc: CadDocument, lang: AppLanguage, selected?: ReadonlySet<string>): string | null {
  if (selected?.size && selected.size < doc.entities.length && doc.entities.some((e) => selected.has(e.id))) return null;
  return laserCamOutputBlocker(doc, lang);
}

export const nestSheetKerfWarning = (lang: AppLanguage): string =>
  trUi('Sheet export blocked. CAM paths can cut an edge twice or miss a cut. Recalculating does not unlock export. Before cutting older files, check each layer for missing or duplicate paths and markings.', lang);

/** Out-of-date toolpaths that a sheet file after NEST would carry (both its outlines are packed parts). */
export function nestSheetsStaleKerf(doc: CadDocument): StaleKerfToolpath[] {
  const packed = new Set(doc.entities.filter((e) => !e.camKerf && e.nestCopy?.role === 'part').map((e) => e.id));
  if (packed.size === 0) return [];
  return staleKerfToolpaths(doc, (k) => kerfSourceEntityIds(k).every((id) => packed.has(id)));
}

/**
 * Check the final, sheet-local geometry as well as the pre-translation stale check. In a mixed cut file
 * the plates already ARE paths, so keep only the path of every other part. Ordinary drawing copies
 * without pre-offset plates retain their editable source/path pairs.
 */
export function sheetCutFile(sheets: CadDocument, cutOnly = false) {
  sheets = withoutSurfaceMarks(sheets);
  const info = getKerfPaths(sheets);
  const scope = kerfScope(info, analyzeCamContours(sheets).contours.map(c => c.id));
  const stale = staleKerfToolpaths(sheets);
  if (stale.length) return { error: 'stale' as const, count: stale.length };
  if (scope.missing.length) return { error: 'missing' as const, count: scope.missing.length };
  const plate = scope.embedded[0];
  if (plate && scope.fresh.some(id => !kerfWidthMatches(info.get(id)!.width, info.get(plate)!.width, sheets.settings.units))) {
    return { error: 'width' as const };
  }
  if (!plate && !cutOnly) return { doc: sheets };
  const file = substituteKerfToolpaths(sheets, null).doc;
  // A cut file carries the actual path instead of its outline. It must not be encoded
  // as an offset on a source that is no longer in the file. Leave the drawing intact.
  return { doc: { ...file, entities: file.entities.map(e => e.camKerf ? { ...e, camKerf: undefined } : e) } };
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

/** Laser Studio: what it cuts instead of the outlines, and that its own kerf is not added to these toolpaths. */
export function laserKerfUsedText(n: number, widths: readonly number[], units: string, lang: AppLanguage): string {
  const w = [...new Set(widths.map((x) => Number(x.toPrecision(6))))].join(' / ');
  return n === 1
    ? trFmt('Cuts 1 kerf toolpath from CNC / CAM ({v0} {v1} kerf) instead of its outline. The kerf set here is not added to it again.', { v0: w, v1: units }, lang)
    : trFmt('Cuts {v2} kerf toolpaths from CNC / CAM ({v0} {v1} kerf) instead of their outlines. The kerf set here is not added to them again.', { v0: w, v1: units, v2: n }, lang);
}
