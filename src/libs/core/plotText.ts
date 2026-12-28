import { bboxIntersects, type BBox } from '@geom/index';
import { effectiveTextHeight, entityBBox } from './entityOps';
import { validPaperHeight } from './paperHeight';
import { TABLE_TITLE_SCALE } from './textMetrics';
import { isEntityPlotted } from './plotExtents';
import { docUnitToMm } from './paperSheet';
import type { CadDocument, CadEntity } from './types';

type Note = Extract<CadEntity, { type: 'text' | 'mtext' | 'arctext' | 'leader' | 'table' }>;

function hasText(e: CadEntity): e is Note {
  switch (e.type) {
    case 'text': case 'mtext': case 'arctext': case 'leader': return !!e.text.trim();
    case 'table': return !!e.title || e.cells.some(row => row.some(Boolean));
    default: return false;
  }
}

function height(e: Note) {
  return e.type === 'leader' || e.type === 'table' ? e.textHeight : e.height;
}

export interface PlotNotes {
  small: number;
  large: number;
  custom: number;
  automatic: number;
  ids: Set<string>;
  scale: number;
  estimated: boolean;
}

export function inspectNotes(
  views: { doc: CadDocument; scale: number; estimated: boolean; frozen?: ReadonlySet<string>; windowBox?: BBox; paper?: boolean; visible?: (note: Note) => boolean }[],
  min: number, max: number,
): PlotNotes | undefined {
  const small = new Set<string>(), large = new Set<string>();
  const result: PlotNotes = { small: 0, large: 0, custom: 0, automatic: 0, ids: new Set(), scale: 0, estimated: false };
  for (const { doc, scale, estimated, frozen, windowBox, paper, visible } of views) {
    const mm = paper ? 1 : docUnitToMm(doc.settings.units) / scale;
    for (const e of doc.entities) {
      if (!hasText(e) || !isEntityPlotted(e, doc, frozen)) continue;
      if (visible && !visible(e)) continue;
      if (windowBox && !bboxIntersects(windowBox, entityBBox(e, doc))) continue;
      const h = validPaperHeight(e.paperHeightMm) ? e.paperHeightMm : (e.type === 'text' || e.type === 'mtext' ? effectiveTextHeight(doc, e, paper) : height(e)) * mm;
      const titleHeight = e.type === 'table' && e.title ? h * TABLE_TITLE_SCALE : h;
      if (h < min - 1e-6 && (e.type !== 'table' || titleHeight < min - 1e-6 || e.cells.some(row => row.some(Boolean)))) small.add(e.id);
      else if (titleHeight > max + 1e-6) large.add(e.id);
      else continue;
      if (!result.scale || (!paper && scale > result.scale)) {
        result.scale = scale;
        result.estimated = estimated;
      }
      // Paper annotations and annotative text have their own paper-height controls.
      if (paper || validPaperHeight(e.paperHeightMm) || e.annotative || result.ids.has(e.id)) continue;
      result.ids.add(e.id);
      if (e.standardHeight === height(e)) result.automatic++;
      else result.custom++;
    }
  }
  result.small = small.size;
  result.large = large.size;
  return result.small || result.large ? result : undefined;
}

/** Preserve the anchor and text layout. A larger table needs larger cells, too. */
export function resizeNote(e: CadEntity, mmPerUnit: number, scale: number, includeCustom: boolean): CadEntity {
  if (!hasText(e) || validPaperHeight(e.paperHeightMm) || e.annotative) return e;
  const old = height(e);
  const automatic = old === e.standardHeight;
  if ((!automatic && !includeCustom) || !(old > 0)) return e;
  const paper = e.type === 'leader' ? 2.5 : e.type === 'table' ? 2.8 : 3.5;
  const h = Number((paper * scale / mmPerUnit).toPrecision(12));
  const size = (n: number) => Number((n * h / old).toPrecision(12));
  const standardHeight = automatic ? h : undefined;
  switch (e.type) {
    case 'leader': return { ...e, standardHeight, textHeight: h, arrowSize: e.arrowSize && size(e.arrowSize) };
    case 'table': return { ...e, standardHeight, textHeight: h, colWidths: e.colWidths.map(size), rowHeights: e.rowHeights.map(size) };
    case 'mtext': return { ...e, standardHeight, height: h, width: size(e.width) };
    // The baseline is part of the placement. Scaling its offset can collapse an inside arc.
    case 'arctext':
    case 'text': return { ...e, standardHeight, height: h };
  }
}
