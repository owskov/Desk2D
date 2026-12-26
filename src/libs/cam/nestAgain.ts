// cam-tommer-afstand-01: CNC / CAM Studio found packed parts closer than the router needs. "Nest again with X" opens
// Nesting Studio on the same parts, quantities and sheet with the larger gap; applying it replaces the earlier nest.

import { polygonArea, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity } from '@core/index';
import { camClosedRing, getContourTree, isCamMarkingEntity } from './camOps';
import { withoutSourcesAndKerf } from './kerfSources';

export interface NestAgainRequest {
  /** Gap between parts and sheet margin to start with (document units). */
  gap: number;
  margin: number;
  /** The NEST run the new nest replaces (its packed parts, sheet frames, labels and kerf toolpaths). */
  run: string;
  /** The run's sheet size. */
  sheet: { w: number; h: number } | null;
  /** The run's lower-left corner, so the new nest lies where the old one did. */
  origin: Point2D | null;
  /** How many of each part the run packed (a part = its source objects, outer + holes). */
  quantities: { sourceIds: string[]; count: number }[];
}

/**
 * The run of the packed outlines in `ids`, read from the drawing. Null when they come from more than one run, from a
 * remnant (no sheet size) or when some original is no longer in the drawing: then Nesting Studio cannot repeat the job.
 */
export function nestAgainRequest(doc: CadDocument, ids: readonly string[], gap: number): NestAgainRequest | null {
  const inScope = new Set(ids);
  const runs = new Set<string>();
  for (const e of doc.entities) {
    if (!inScope.has(e.id) || e.nestCopy?.role !== 'part') continue;
    const r = e.nestCopy.run;
    if (typeof r !== 'string' || !r) return null;
    runs.add(r);
  }
  if (runs.size !== 1) return null;
  const run = [...runs][0];
  const live = new Set(doc.entities.map((e) => e.id));
  // A remnant nest packs onto an outline in the drawing, not onto a stock sheet: Nesting Studio picks that one itself.
  if (doc.entities.some((e) => e.nestCopy && e.nestCopy.run === run && e.nestCopy.role === 'sheet' && e.type === 'text' && /^REMNANT\b/.test(e.text))) return null;
  const placeInfo = new Map<string, { src: string[]; cutEntities: CadEntity[] }>();
  let sheet: { w: number; h: number } | null = null;
  let minX = Infinity, minY = Infinity;
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (tag?.run !== run || tag.role !== 'part') continue;
    const src = [...(tag.sourceIds ?? [])];
    if (src.length === 0 || src.some((id) => !live.has(id))) return null;
    if (!isCamMarkingEntity(e)) {
      const pKey = String(tag.place ?? e.id);
      const entry = placeInfo.get(pKey);
      if (entry) {
        entry.cutEntities.push(e);
      } else {
        placeInfo.set(pKey, { src, cutEntities: [e] });
      }
    }
    if (tag.sheetBox) {
      sheet ??= { w: tag.sheetBox.w, h: tag.sheetBox.h };
      minX = Math.min(minX, tag.sheetBox.x);
      minY = Math.min(minY, tag.sheetBox.y);
    }
  }
  if (!sheet || placeInfo.size === 0) return null;

  const counts = new Map<string, { sourceIds: string[]; count: number }>();
  for (const { src, cutEntities } of placeInfo.values()) {
    // Count real parts in this placement from its top-level outer contours (works identically for single polylines,
    // 4-line outlines, parts with engraving, parts with holes, and blocks with multiple holes). If duplicated
    // copies in the same placement disagree in hole count or outer area, refuse to replace so nothing is lost.
    const subDoc: CadDocument = { ...doc, entities: cutEntities };
    const tree = getContourTree(subDoc);
    if (tree.size === 0 || tree.size !== cutEntities.length) return null;
    const outers: string[] = [];
    for (const [id, node] of tree) {
      if (node.parent === null) outers.push(id);
    }
    if (outers.length === 0) return null;
    if (outers.length > 1) {
      const rootOf = (id: string): string => {
        let cur = id;
        let p = tree.get(cur)?.parent ?? null;
        while (p !== null) {
          cur = p;
          p = tree.get(cur)?.parent ?? null;
        }
        return cur;
      };
      const descCount = new Map<string, number>();
      for (const id of outers) descCount.set(id, 0);
      for (const id of tree.keys()) {
        const r = rootOf(id);
        if (r !== id) descCount.set(r, (descCount.get(r) ?? 0) + 1);
      }
      const byId = new Map(cutEntities.map((e) => [e.id, e]));
      const areaOf = (id: string) => {
        const ring = camClosedRing(byId.get(id)!, subDoc);
        return ring ? Math.abs(polygonArea(ring)) : 0;
      };
      const expectedDesc = descCount.get(outers[0]) ?? 0;
      const expectedArea = areaOf(outers[0]);
      if (!(expectedArea > 1e-9)) return null;
      for (let i = 1; i < outers.length; i++) {
        if ((descCount.get(outers[i]) ?? 0) !== expectedDesc) return null;
        const a = areaOf(outers[i]);
        if (Math.abs(a - expectedArea) > expectedArea * 0.01) return null;
      }
    }
    const key = [...src].sort().join(',');
    const c = counts.get(key) ?? { sourceIds: src, count: 0 };
    c.count += outers.length;
    counts.set(key, c);
  }
  return { gap, margin: gap, run, sheet, origin: { x: minX, y: minY }, quantities: [...counts.values()] };
}

/** The drawing without the run: its packed parts, sheet frames and labels, and kerf toolpaths made from them. */
export function withoutNestRun(doc: CadDocument, run: string): CadDocument {
  if (typeof run !== 'string' || !run) return doc;
  const gone = new Set(doc.entities.filter((e) => e.nestCopy?.run === run).map((e) => e.id));
  if (gone.size === 0) return doc;
  return { ...doc, entities: withoutSourcesAndKerf(doc.entities, gone) };
}
