// CNC / CAM files of a nest: one file per sheet, zeroed at the sheet's lower-left corner (cam-plader-nulpunkt-01).
// Nesting Studio's own sheet export already writes one file per sheet at (0, 0); these helpers give CNC / CAM Studio
// the same split (by the sheet each packed part was nested on) and the same sheet numbers and file names.

import type { Point2D } from '@geom/index';
import { createId, entityBBox, translateEntity, type CadDocument, type CadEntity, type NestCopyTag } from '@core/index';
import { analyzeCamContours } from './camOps';

/** One sheet of the cut job. */
export interface NestCutSheet {
  /** 0-based sheet number, counted over every NEST run in drawing order (as Nesting Studio and inspectNestExport count). */
  sheet: number;
  /** Lower-left corner of the sheet in the drawing; null when an older nest did not record it and it has no frame. */
  origin: Point2D | null;
  /** Sheet width and height in drawing units (null when unknown). */
  size: { w: number; h: number } | null;
  /** Material / thickness layer name when the nest separated sheets by material. */
  material?: string;
  /** Cut ids on this sheet, in the order given. */
  ids: string[];
}

export interface NestCutSplit {
  sheets: NestCutSheet[];
  /** Cut ids that lie on no sheet (not packed by NEST): they keep the drawing's coordinates. */
  rest: string[];
}

const sheetKey = (tag: NestCopyTag) => `${tag.run}:${tag.sheet}`;

/** MOVE/COPY of a complete sheet also moves its corner. Editing individual parts leaves the stock in place. */
export function sheetTranslation(doc: CadDocument, ids: ReadonlySet<string>, dx: number, dy: number, copy: boolean) {
  const incomplete = new Set<string>();
  const runs = new Map<string, string>();
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (!tag || tag.sheet === undefined || ids.has(e.id)) continue;
    if (tag.role === 'part' || e.type === 'polyline') incomplete.add(sheetKey(tag));
  }
  return (e: CadEntity): CadEntity => {
    const moved = translateEntity(e, dx, dy);
    const tag = e.nestCopy;
    if (!tag || tag.sheet === undefined || incomplete.has(sheetKey(tag))) return moved;
    if (copy && !runs.has(tag.run)) runs.set(tag.run, createId());
    const b = tag.sheetBox;
    return { ...moved, nestCopy: {
      ...tag, run: runs.get(tag.run) ?? tag.run,
      ...(b && { sheetBox: { ...b, x: b.x + dx, y: b.y + dy } }),
    } };
  };
}

/** "run:sheet" → sheet number over all runs, in the order the sheets first appear in the drawing. */
export function nestSheetNumbers(doc: Pick<CadDocument, 'entities'>): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (tag?.role !== 'part' || typeof tag.sheet !== 'number') continue;
    const key = sheetKey(tag);
    if (!out.has(key)) out.set(key, out.size);
  }
  return out;
}

/** The packed-part tag of a cut entity: its own, or for a kerf toolpath the tag of the outline it was made from. */
function partTagOf(e: CadEntity, byId: ReadonlyMap<string, CadEntity>): NestCopyTag | undefined {
  const own = e.nestCopy;
  if (own?.role === 'part') return own;
  if (!e.camKerf) return undefined;
  const srcId = e.camKerf.sourceIds?.[0] ?? e.camKerf.sourceId;
  const src = byId.get(srcId)?.nestCopy;
  return src?.role === 'part' ? src : undefined;
}

function polylineBox(e: CadEntity) {
  if (e.type !== 'polyline' || e.vertices.length < 3) return null;
  const xs = e.vertices.map((v) => v.x);
  const ys = e.vertices.map((v) => v.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * Splits the cut ids by the nest sheet they lie on. The sheet corner is the current position of its dashed frame
 * (so a sheet moved with its frame still zeroes right), else the corner NEST recorded, else (older nests) the frame of
 * that run around the parts. The drawing is only read.
 */
export function splitCutByNestSheet(doc: CadDocument, cutIds: readonly string[]): NestCutSplit {
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const numbers = nestSheetNumbers(doc);
  const groups = new Map<number, { tag: NestCopyTag; ids: string[] }>();
  const rest: string[] = [];
  for (const id of cutIds) {
    const c = analysis.contourById.get(id);
    const e = byId.get(id) ?? (c ? byId.get(c.sourceEntityIds[0]) : undefined);
    const tag = e ? partTagOf(e, byId) : undefined;
    const n = tag && typeof tag.sheet === 'number' ? numbers.get(sheetKey(tag)) : undefined;
    if (n === undefined || !tag) {
      rest.push(id);
      continue;
    }
    const g = groups.get(n) ?? { tag, ids: [] };
    g.ids.push(id);
    groups.set(n, g);
  }
  if (groups.size === 0) return { sheets: [], rest };

  const frames = doc.entities.filter((e) => e.nestCopy?.role === 'sheet' && e.type === 'polyline' && e.closed);
  const sheets: NestCutSheet[] = [];
  for (const [sheet, g] of [...groups].sort((a, b) => a[0] - b[0])) {
    const { tag } = g;
    let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    const own = frames.find((f) => f.nestCopy!.run === tag.run && f.nestCopy!.sheet === tag.sheet);
    if (own) box = polylineBox(own);
    if (!box && tag.sheetBox) {
      const b = tag.sheetBox;
      box = { minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h };
    }
    if (!box) {
      // A nest made before the sheet corner was recorded: the frame of this run that holds the parts.
      let pMinX = Infinity, pMinY = Infinity, pMaxX = -Infinity, pMaxY = -Infinity;
      for (const id of g.ids) {
        const bb = entityBBox(byId.get(id)!, doc);
        pMinX = Math.min(pMinX, bb.minX);
        pMinY = Math.min(pMinY, bb.minY);
        pMaxX = Math.max(pMaxX, bb.maxX);
        pMaxY = Math.max(pMaxY, bb.maxY);
      }
      for (const f of frames) {
        if (f.nestCopy!.run !== tag.run || typeof f.nestCopy!.sheet === 'number') continue;
        const fb = polylineBox(f);
        if (fb && fb.minX <= pMinX + 1e-6 && fb.minY <= pMinY + 1e-6 && fb.maxX >= pMaxX - 1e-6 && fb.maxY >= pMaxY - 1e-6) {
          box = fb;
          break;
        }
      }
    }
    sheets.push({
      sheet,
      origin: box ? { x: box.minX, y: box.minY } : null,
      size: box ? { w: box.maxX - box.minX, h: box.maxY - box.minY } : null,
      ...(tag.material ? { material: tag.material } : {}),
      ids: g.ids,
    });
  }
  return { sheets, rest };
}

/**
 * A copy of the drawing in which only `ids` are kept, moved so that `origin` becomes (0, 0). Ids stay the same, so a
 * part / hole classification keyed by id still applies. Layers and settings are kept; the drawing itself is unchanged.
 */
export function sheetLocalCutDoc(doc: CadDocument, ids: readonly string[], origin: Point2D | null): CadDocument {
  const analysis = analyzeCamContours(doc);
  const keep = new Set<string>();
  for (const id of ids) {
    const c = analysis.contourById.get(id);
    if (c) {
      for (const sid of c.sourceEntityIds) keep.add(sid);
    } else {
      keep.add(id);
    }
  }
  const dx = origin ? -origin.x : 0;
  const dy = origin ? -origin.y : 0;
  const moved = (e: CadEntity) => (dx === 0 && dy === 0 ? e : { ...translateEntity(e, dx, dy), id: e.id });
  return { ...doc, entities: doc.entities.filter((e) => keep.has(e.id)).map(moved) };
}

/** The cut moves of a simulated program (rapids at safe height are not cuts) — for the "inside the sheet" check. */
export function cutExtent(segments: readonly { kind: string; from: Point2D; to: Point2D }[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of segments) {
    if (s.kind === 'rapid') continue;
    for (const p of [s.from, s.to]) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** True when the extent lies on a sheet of `w` × `h` placed at (0, 0) (`tol` absorbs output rounding). */
export function extentOnSheet(
  ext: { minX: number; minY: number; maxX: number; maxY: number } | null,
  w: number,
  h: number,
  tol: number,
): boolean {
  if (!ext) return true;
  return ext.minX >= -tol && ext.minY >= -tol && ext.maxX <= w + tol && ext.maxY <= h + tol;
}
