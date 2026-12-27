// What a nest leaves out of its cutting files: parts that did not fit, and the objects that lie on a part but neither
// are cut with it nor travel with it as marking (notes, centre lines, dimensions, a line or text on a cutting layer).
// Counted per layer, so Nesting Studio can name them before export. The counts follow every copy, so 4 plates with
// one note each leave 4 texts out (nesting-alle-plader-01, nesting-bukkelinjer-02).

import { bboxFromPoints, pointInPolygon, type Point2D } from '@geom/index';
import { entityBBox, isEntityVisible, type CadDocument, type CadEntity, type NestLeftOutLayer } from '@core/index';
import type { ExtractedNestPart } from './nestingEngine';
import { isKerfToolpath } from './kerfSources';

export type { NestLeftOutLayer };

export interface NestLeftOut {
  /** Copies that did not fit on any sheet. */
  unplaced: number;
  /** Text objects on placed parts that the cutting files do not hold. */
  texts: number;
  /** Lines, arcs and other curves on placed parts that are neither cut nor marking. */
  lines: number;
  /** Dimensions, leaders, hatches and other annotation on placed parts (absent in nests made before it was counted). */
  other?: number;
  /** The same, per layer (layers in drawing order of their first object; absent in older nests). */
  byLayer?: NestLeftOutLayer[];
}

export const NO_LEFT_OUT: NestLeftOut = { unplaced: 0, texts: 0, lines: 0, other: 0, byLayer: [] };

export interface PartMarks {
  texts: number;
  lines: number;
  other: number;
  byLayer: NestLeftOutLayer[];
}

const TEXT_TYPES = new Set<CadEntity['type']>(['text', 'mtext', 'arctext']);
const CURVE_TYPES = new Set<CadEntity['type']>(['line', 'arc', 'circle', 'polyline', 'spline', 'ellipse']);
/** Objects that are neither cut nor counted: points, construction lines, images, sheet labels of a nest. */
const NOT_COUNTED = new Set<CadEntity['type']>(['point', 'xline', 'ray', 'image', 'wipeout', 'insert']);

/** Kind of a left-out object, or null when it is not counted at all. */
export function leftOutKind(e: CadEntity): 'texts' | 'lines' | 'other' | null {
  if (TEXT_TYPES.has(e.type)) return 'texts';
  if (CURVE_TYPES.has(e.type)) return 'lines';
  if (NOT_COUNTED.has(e.type)) return null;
  return 'other';
}

/** Centre of an object's box, or null when it has none. */
export function entityCentre(e: CadEntity, doc: CadDocument): Point2D | null {
  try {
    const b = entityBBox(e, doc);
    const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    return Number.isFinite(c.x) && Number.isFinite(c.y) ? c : null;
  } catch {
    return null;
  }
}

/**
 * The part a point lies on: inside its outline. A point in a hole still belongs to the part (a text or a centre line
 * in a hole falls away with the cut-out and must be named too); a part packed inside that hole is smaller and wins.
 */
export function partLocator(parts: readonly ExtractedNestPart[]): (c: Point2D) => ExtractedNestPart | null {
  const boxes = parts.map((p) => ({ part: p, box: bboxFromPoints(p.outerPolygon), area: Math.abs(p.grossArea) }));
  return (c) => {
    let best: ExtractedNestPart | null = null;
    let bestArea = Infinity;
    for (const { part, box, area } of boxes) {
      if (c.x < box.minX || c.x > box.maxX || c.y < box.minY || c.y > box.maxY || area >= bestArea) continue;
      if (!pointInPolygon(c, part.outerPolygon)) continue;
      best = part;
      bestArea = area;
    }
    return best;
  };
}

/**
 * Objects lying on each part (by their centre, inside the outline, also in a hole) that the part's cutting file
 * does not hold: not part of an outline or hole, and not a marking that travels with the part (all of these are in
 * the part's `sourceEntityIds`). Objects on hidden layers and earlier nest copies are not counted. Reads the drawing only.
 */
export function marksOnParts(doc: CadDocument, parts: readonly ExtractedNestPart[], omittedKerfIds?: ReadonlySet<string>): Map<string, PartMarks> {
  const out = new Map<string, PartMarks>();
  if (parts.length === 0) return out;
  const used = new Set(omittedKerfIds);
  for (const p of parts) {
    for (const id of p.sourceEntityIds) used.add(id);
    for (const h of p.holes) for (const id of h.sourceEntityIds) used.add(id);
  }
  const locate = partLocator(parts);
  for (const e of doc.entities) {
    const kind = leftOutKind(e);
    if (!kind) continue;
    if (used.has(e.id) || isKerfToolpath(e) || e.nestCopy || (e.type === 'polyline' && e.nestedOutput)) continue;
    if (!isEntityVisible(e, doc)) continue;
    const c = entityCentre(e, doc);
    const best = c && locate(c);
    if (!best) continue;
    const m = out.get(best.id) ?? { texts: 0, lines: 0, other: 0, byLayer: [] };
    m[kind]++;
    let row = m.byLayer.find((l) => l.layer === e.layer);
    if (!row) {
      row = { layer: e.layer, texts: 0, lines: 0, other: 0 };
      m.byLayer.push(row);
    }
    row[kind]++;
    if (e.type === 'circle') row.circles = (row.circles ?? 0) + 1;
    out.set(best.id, m);
  }
  return out;
}

/** Adds `times` copies of per-layer counts into `into` (kept in first-seen order). */
export function addLeftOutLayers(into: NestLeftOutLayer[], rows: readonly NestLeftOutLayer[] | undefined, times = 1): NestLeftOutLayer[] {
  for (const r of rows ?? []) {
    let row = into.find((l) => l.layer === r.layer);
    if (!row) {
      row = { layer: r.layer, texts: 0, lines: 0, other: 0 };
      into.push(row);
    }
    row.texts += r.texts * times;
    row.lines += r.lines * times;
    if (r.circles) row.circles = (row.circles ?? 0) + r.circles * times;
    row.other += (r.other ?? 0) * times;
  }
  return into;
}

/** Sum of two counts (several runs or sheets). */
export function addLeftOut(a: NestLeftOut, b: Partial<NestLeftOut> | undefined): NestLeftOut {
  return {
    unplaced: a.unplaced + (b?.unplaced ?? 0),
    texts: a.texts + (b?.texts ?? 0),
    lines: a.lines + (b?.lines ?? 0),
    other: (a.other ?? 0) + (b?.other ?? 0),
    byLayer: addLeftOutLayers(addLeftOutLayers([], a.byLayer), b?.byLayer),
  };
}

/** A layer's own name in a composite nest drawing (`__nfl:<source>:NAME` → `NAME`). */
export function nestLayerName(raw: string): string {
  return raw.replace(/^__nfl:(?:hid:)?[^:]+:/, '');
}

/**
 * A Desk2D sheet frame as a DXF or DWG file keeps it after the nest tags are gone: a dashed, closed rectangle on
 * DEFPOINTS (nest-genaabn-antal-01). Reopened nests are recognised by it, never by guessing from the parts.
 */
export function isNestSheetFrameTrace(ent: CadEntity): boolean {
  if (ent.type !== 'polyline' || !ent.closed || ent.vertices.length !== 4) return false;
  if (nestLayerName(ent.layer).toUpperCase() !== 'DEFPOINTS' || String(ent.linetype ?? '').toUpperCase() !== 'DASHED') return false;
  return !ent.vertices.some((v) => v.bulge);
}
