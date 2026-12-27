import type { BBox } from '@geom/index';
import type { CadDocument, PlotAreaChoice } from './types';

export interface ResolvedPlotArea {
  /** Document scoped to the plot area (entities filtered to `selection` IDs when kind === 'selection'). */
  doc: CadDocument;
  /** World-space crop rectangle when kind === 'window'. */
  windowBox?: BBox;
}

/** Normalize a picked plot window box, returning null when degenerate or non-finite. */
export function normalizePlotWindowBox(box: { minX: number; minY: number; maxX: number; maxY: number } | null | undefined): BBox | null {
  if (!box) return null;
  const { minX, minY, maxX, maxY } = box;
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return null;
  const loX = Math.min(minX, maxX);
  const hiX = Math.max(minX, maxX);
  const loY = Math.min(minY, maxY);
  const hiY = Math.max(minY, maxY);
  if (hiX - loX <= 1e-6 || hiY - loY <= 1e-6) return null;
  return { minX: loX, minY: loY, maxX: hiX, maxY: hiY };
}

/**
 * Resolve a `PlotAreaChoice` into the document and optional world-space clip box used by
 * vector PDF export, Live Page Preview, Sheet Fit, Dimension Legibility, and Tiled Print.
 * Default (`undefined` or `{ kind: 'extents' }`) returns the exact original `doc` reference.
 */
export function resolvePlotArea(doc: CadDocument, area?: PlotAreaChoice): ResolvedPlotArea {
  if (!area || area.kind === 'extents') return { doc };
  if (area.kind === 'selection') {
    const idSet = new Set(area.ids);
    return { doc: { ...doc, entities: doc.entities.filter((e) => idSet.has(e.id)) } };
  }
  const windowBox = normalizePlotWindowBox(area.box);
  if (!windowBox) return { doc };
  return { doc, windowBox };
}
