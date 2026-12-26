// cam-tommer-afstand-01: CNC / CAM Studio found packed parts closer than the router needs. "Nest again with X" opens
// Nesting Studio on the same parts, quantities and sheet with the larger gap; applying it replaces the earlier nest.

import type { Point2D } from '@geom/index';
import type { CadDocument } from '@core/index';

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
  const placeInfo = new Map<string, { src: string[]; cutCount: number }>();
  let sheet: { w: number; h: number } | null = null;
  let minX = Infinity, minY = Infinity;
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (tag?.run !== run || tag.role !== 'part') continue;
    const src = [...(tag.sourceIds ?? [])];
    if (src.length === 0 || src.some((id) => !live.has(id))) return null;
    if (!tag.mark) {
      const pKey = String(tag.place ?? e.id);
      const entry = placeInfo.get(pKey);
      if (entry) {
        entry.cutCount++;
      } else {
        placeInfo.set(pKey, { src, cutCount: 1 });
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
  for (const { src, cutCount } of placeInfo.values()) {
    // A real placement has `src.length` cut outlines; duplicated copies of a placement produce an exact multiple
    // (`k * src.length`). Count every real copy so Nest Again never loses parts; if a partial edit broke the
    // multiplicity, refuse to replace the run so copies stay untouched.
    if (cutCount % src.length !== 0) return null;
    const copies = cutCount / src.length;
    const key = [...src].sort().join(',');
    const c = counts.get(key) ?? { sourceIds: src, count: 0 };
    c.count += copies;
    counts.set(key, c);
  }
  return { gap, margin: gap, run, sheet, origin: { x: minX, y: minY }, quantities: [...counts.values()] };
}

/** The drawing without the run: its packed parts, sheet frames and labels, and kerf toolpaths made from them. */
export function withoutNestRun(doc: CadDocument, run: string): CadDocument {
  if (typeof run !== 'string' || !run) return doc;
  const gone = new Set(doc.entities.filter((e) => e.nestCopy?.run === run).map((e) => e.id));
  if (gone.size === 0) return doc;
  return { ...doc, entities: doc.entities.filter((e) => !gone.has(e.id) && !(e.camKerf && gone.has(e.camKerf.sourceId))) };
}
