// What a nest leaves out of its cutting files: parts that did not fit, and the text (engraving) and open lines
// (bend lines) that lie on a part but are not cut with it. The counts follow every copy, so 4 plates with one
// engraving text each leave 4 texts out (nesting-alle-plader-01).

import { bboxFromPoints, pointInPolygon, type Point2D } from '@geom/index';
import { entityBBox, isEntityVisible, type CadDocument, type CadEntity } from '@core/index';
import type { ExtractedNestPart } from './nestingEngine';

export interface NestLeftOut {
  /** Copies that did not fit on any sheet. */
  unplaced: number;
  /** Text objects on placed parts (engraving): a laser file holds the outlines only. */
  texts: number;
  /** Open lines and arcs on placed parts, such as bend lines. */
  lines: number;
}

export const NO_LEFT_OUT: NestLeftOut = { unplaced: 0, texts: 0, lines: 0 };

export interface PartMarks {
  texts: number;
  lines: number;
}

const TEXT_TYPES = new Set<CadEntity['type']>(['text', 'mtext', 'arctext']);

function isOpenCurve(e: CadEntity): boolean {
  if (e.type === 'line' || e.type === 'arc') return true;
  if (e.type === 'polyline' || e.type === 'spline') return !e.closed;
  return false;
}

/**
 * Text and open lines lying on each part (by their centre, inside the outline and not in a hole). Objects that are
 * part of an outline, objects on hidden layers and earlier nest copies are not counted. Reads the drawing only.
 */
export function marksOnParts(doc: CadDocument, parts: readonly ExtractedNestPart[]): Map<string, PartMarks> {
  const out = new Map<string, PartMarks>();
  if (parts.length === 0) return out;
  const used = new Set<string>();
  for (const p of parts) {
    for (const id of p.sourceEntityIds) used.add(id);
    for (const h of p.holes) for (const id of h.sourceEntityIds) used.add(id);
  }
  const boxes = parts.map((p) => ({ part: p, box: bboxFromPoints(p.outerPolygon), area: Math.abs(p.grossArea) }));
  for (const e of doc.entities) {
    const isText = TEXT_TYPES.has(e.type);
    if (!isText && !isOpenCurve(e)) continue;
    if (used.has(e.id) || e.nestCopy || (e.type === 'polyline' && e.nestedOutput)) continue;
    if (!isEntityVisible(e, doc)) continue;
    let c: Point2D;
    try {
      const b = entityBBox(e, doc);
      c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    } catch {
      continue;
    }
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
    let best: ExtractedNestPart | null = null;
    let bestArea = Infinity;
    for (const { part, box, area } of boxes) {
      if (c.x < box.minX || c.x > box.maxX || c.y < box.minY || c.y > box.maxY || area >= bestArea) continue;
      if (!pointInPolygon(c, part.outerPolygon)) continue;
      if (part.holes.some((h) => pointInPolygon(c, h.polygon))) continue;
      best = part;
      bestArea = area;
    }
    if (!best) continue;
    const m = out.get(best.id) ?? { texts: 0, lines: 0 };
    if (isText) m.texts++;
    else m.lines++;
    out.set(best.id, m);
  }
  return out;
}

/** Sum of two counts (several runs or sheets). */
export function addLeftOut(a: NestLeftOut, b: Partial<NestLeftOut> | undefined): NestLeftOut {
  return {
    unplaced: a.unplaced + (b?.unplaced ?? 0),
    texts: a.texts + (b?.texts ?? 0),
    lines: a.lines + (b?.lines ?? 0),
  };
}
