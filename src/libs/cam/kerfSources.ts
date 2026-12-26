import type { CadDocument, CadEntity } from '@core/index';

/** Only a complete outline with one positive, finite kerf is itself a compensated cut path. */
export function includedKerf(entities: readonly (CadEntity | undefined)[]): number | undefined {
  const width = entities[0]?.cutListMeta?.kerf;
  return width !== undefined && Number.isFinite(width) && width > 0 &&
    entities.every(e => e?.cutListMeta?.kerf === width) ? width : undefined;
}

/** Generated geometry keeps its identity across layer moves. A layer name alone is not evidence of an offset. */
export function isKerfToolpath(entity: CadEntity): boolean {
  return Boolean(entity.camKerf);
}

/** For a toolpath-only selection, recover the original contours (including all members of loose chains).
 * Mixed selections use the explicit geometry. Never broaden a missing source to the whole drawing. */
export function nestSourceIds(doc: CadDocument, ids: readonly string[], stock?: ReadonlySet<string>): readonly string[] {
  if (!ids.length || !doc.entities.some(isKerfToolpath)) return stock ? ids.filter(id => !stock.has(id)) : ids;
  const byId = new Map(doc.entities.map(e => [e.id, e]));
  const originals = ids.filter(id => {
    const entity = byId.get(id);
    return entity && !stock?.has(id) && !isKerfToolpath(entity);
  });
  if (originals.length) return originals;
  const sources = new Set<string>();
  for (const id of ids) {
    const path = byId.get(id)?.camKerf;
    if (!path) continue;
    for (const source of path.sourceIds?.length ? path.sourceIds : [path.sourceId]) {
      const entity = byId.get(source);
      if (entity && !stock?.has(source) && !isKerfToolpath(entity)) sources.add(source);
    }
  }
  return [...sources];
}

/** Replacing a contour invalidates its offset, even when only one member of a chain was removed. */
export function withoutSourcesAndKerf(entities: CadEntity[], removed: ReadonlySet<string>): CadEntity[] {
  if (!removed.size) return entities;
  return entities.filter(e => !removed.has(e.id) && !(e.camKerf &&
    (removed.has(e.camKerf.sourceId) || e.camKerf.sourceIds?.some(id => removed.has(id)))));
}
