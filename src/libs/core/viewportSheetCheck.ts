/**
 * Sheet viewport usability checks & 1-click fitting for Plot PDF and Pre-Export Check.
 *
 * Detects imported or misconfigured viewports that are tiny, off the paper, or show nothing,
 * lets Plot from Model Space preview the drawing without mutating any sheet, and fixes
 * broken viewports in a single immutable update (one Ctrl+Z step) when the user clicks.
 *
 * Pure functions only (no DOM, no React).
 */
import { bboxUnion, emptyBBox, isBBoxValid, type BBox } from '@geom/index';
import { isEntityVisible } from './colors';
import { entityBBox } from './entityOps';
import {
  arrangeViewports,
  isLayerHiddenInViewport,
  paperDrawingArea,
  paperSheetSizeMm,
} from './paperSheet';
import type { CadDocument, LayoutConfig, PaperSizeName, PaperViewport } from './types';

/** Quick-select plot scale denominators in the Plot dialog (`0` = Fit to paper). */
export const PLOT_SCALE_PRESETS = [0, 1, 10, 20, 50, 100] as const;

export type ViewportIssueReason = 'tiny' | 'outside' | 'empty';

export interface LayoutViewportCheck {
  readonly hasIssue: boolean;
  /** True when the layout has viewports and every one of them is tiny, outside or empty. */
  readonly allBad: boolean;
  readonly reasons: readonly ViewportIssueReason[];
  readonly badViewportIds: readonly string[];
  readonly badCount: number;
}

const MIN_USABLE_VP_SIDE_MM = 15;
const MIN_USABLE_VP_AREA_RATIO = 0.05;
const MIN_ON_PAPER_OVERLAP_RATIO = 0.05;

function mmPerDocUnit(doc: Pick<CadDocument, 'settings'>): number {
  switch (doc.settings.units) {
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    default:
      return 1;
  }
}

function printableModelBBoxForViewport(doc: CadDocument, vp: PaperViewport): BBox {
  const nonPrinting = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name.toLowerCase()));
  let bb = emptyBBox();
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    if (nonPrinting.has(e.layer.toLowerCase())) continue;
    if (isLayerHiddenInViewport(vp, e.layer)) continue;
    if (e.type === 'xline' || e.type === 'ray') continue;
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

function docHasPrintableModelGeometry(doc: CadDocument): boolean {
  const nonPrinting = new Set(doc.layers.filter((l) => l.printable === false).map((l) => l.name.toLowerCase()));
  return doc.entities.some(
    (e) => isEntityVisible(e, doc) && !nonPrinting.has(e.layer.toLowerCase()) && e.type !== 'xline' && e.type !== 'ray',
  );
}

/** Classify a single viewport against the sheet paper and printable model geometry. */
export function inspectSingleViewport(
  doc: CadDocument,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock'>,
  vp: PaperViewport,
  docHasModel?: boolean,
): ViewportIssueReason[] {
  const reasons: ViewportIssueReason[] = [];
  const { pw, ph } = paperSheetSizeMm(layout);
  const area = paperDrawingArea(layout);
  const vpW = Number.isFinite(vp.width) ? vp.width : 0;
  const vpH = Number.isFinite(vp.height) ? vp.height : 0;
  const vpArea = Math.max(0, vpW) * Math.max(0, vpH);

  // 1. Outside paper: little or no overlap with [0, pw] × [0, ph].
  const ix0 = Math.max(0, vp.x);
  const iy0 = Math.max(0, vp.y);
  const ix1 = Math.min(pw, vp.x + vpW);
  const iy1 = Math.min(ph, vp.y + vpH);
  const overlapArea = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  if (vpArea <= 0 || overlapArea <= 0 || overlapArea / vpArea < MIN_ON_PAPER_OVERLAP_RATIO) {
    reasons.push('outside');
  }

  // 2. Tiny: smaller than 15 mm on a side or under 5% of the sheet's drawing area.
  const drawingAreaMm2 = Math.max(1, area.width * area.height);
  if (vpW < MIN_USABLE_VP_SIDE_MM || vpH < MIN_USABLE_VP_SIDE_MM || vpArea / drawingAreaMm2 < MIN_USABLE_VP_AREA_RATIO) {
    reasons.push('tiny');
  }

  // 3. Empty: drawing has printable model geometry, yet this viewport shows none of it.
  const hasModel = docHasModel ?? docHasPrintableModelGeometry(doc);
  if (hasModel) {
    const bb = printableModelBBoxForViewport(doc, vp);
    if (!isBBoxValid(bb)) {
      reasons.push('empty');
    } else if (vp.scale > 0 && vpW > 0 && vpH > 0) {
      const mmPerUnit = mmPerDocUnit(doc);
      const halfModelW = (vpW * vp.scale) / (2 * mmPerUnit);
      const halfModelH = (vpH * vp.scale) / (2 * mmPerUnit);
      const cx = vp.camera?.x ?? 0;
      const cy = vp.camera?.y ?? 0;
      const disjoint =
        bb.maxX < cx - halfModelW ||
        bb.minX > cx + halfModelW ||
        bb.maxY < cy - halfModelH ||
        bb.minY > cy + halfModelH;
      if (disjoint) reasons.push('empty');
    }
  }

  return reasons;
}

/** True when a viewport is tiny, outside the paper or empty, so dimension scale must never be derived from it. */
export function isViewportUnusableForDimScale(
  doc: CadDocument,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock'>,
  vp: PaperViewport,
): boolean {
  return inspectSingleViewport(doc, layout, vp).length > 0;
}

/** Inspect all viewports of a layout for tiny, off-paper, or empty frames. */
export function inspectLayoutViewports(doc: CadDocument, layout: LayoutConfig): LayoutViewportCheck {
  const vps = layout.viewports;
  if (!vps?.length || layout.tiledPrint) {
    return { hasIssue: false, allBad: false, reasons: [], badViewportIds: [], badCount: 0 };
  }
  const hasModel = docHasPrintableModelGeometry(doc);
  const reasonSet = new Set<ViewportIssueReason>();
  const badViewportIds: string[] = [];
  for (const vp of vps) {
    const r = inspectSingleViewport(doc, layout, vp, hasModel);
    if (r.length > 0) {
      badViewportIds.push(vp.id);
      for (const reason of r) reasonSet.add(reason);
    }
  }
  return {
    hasIssue: badViewportIds.length > 0,
    allBad: badViewportIds.length === vps.length,
    reasons: [...reasonSet],
    badViewportIds,
    badCount: badViewportIds.length,
  };
}

/**
 * When opening Plot from Model Space, if the inherited sheet's viewports are all unusable
 * (tiny, empty or off-paper), preview/plot Model Space directly without mutating the sheet.
 */
export function resolveModelPlotLayout(
  doc: CadDocument,
  layout: LayoutConfig,
  fromModelSpace: boolean,
): LayoutConfig {
  if (!fromModelSpace || layout.tiledPrint || !layout.viewports?.length) return layout;
  const check = inspectLayoutViewports(doc, layout);
  if (!check.allBad) return layout;
  return { ...layout, viewports: undefined };
}

/**
 * One-click fix: arrange and fit broken (tiny, off-paper or empty) viewports to the sheet's
 * drawing area in a single immutable update (restored by one Ctrl+Z). Returns the same layout
 * reference when nothing needs fixing.
 */
export function fitSheetViewportsToPaper(doc: CadDocument, layout: LayoutConfig): LayoutConfig {
  const vps = layout.viewports;
  if (!vps?.length) return layout;
  const check = inspectLayoutViewports(doc, layout);
  if (!check.hasIssue) return layout;
  const badIds = new Set(check.badViewportIds);
  const hasModel = docHasPrintableModelGeometry(doc);

  // Unlock only the broken viewports so `arrangeViewports` can move them onto the sheet.
  const prepared: LayoutConfig = {
    ...layout,
    viewports: vps.map((vp) => (badIds.has(vp.id) ? { ...vp, locked: false } : vp)),
  };
  const arranged = arrangeViewports(prepared);
  const area = paperDrawingArea(layout);

  const nextVps: PaperViewport[] = (arranged ?? prepared.viewports!).map((vp) => {
    if (!badIds.has(vp.id)) return vp;
    const reasons = inspectSingleViewport(doc, layout, vps.find((orig) => orig.id === vp.id) ?? vp, hasModel);
    const placed = arranged
      ? vp
      : { ...vp, x: area.x, y: area.y, width: area.width, height: area.height };
    // Clear clipPolygon on tiny/off-paper viewports so it never clips the newly fitted frame.
    const { clipPolygon: _dropClip, ...withoutClip } = placed;
    const baseVp: PaperViewport =
      reasons.includes('tiny') || reasons.includes('outside')
        ? { ...withoutClip, scale: 0 }
        : { ...placed, scale: 0 };

    // If all printable layers were VP-frozen, clear the VP freeze/hide overrides so the drawing shows.
    if (reasons.includes('empty') && !isBBoxValid(printableModelBBoxForViewport(doc, baseVp))) {
      let layerOverrides = baseVp.layerOverrides;
      if (layerOverrides) {
        const cleaned: NonNullable<PaperViewport['layerOverrides']> = Object.assign(Object.create(null), layerOverrides);
        for (const k of Object.keys(cleaned)) {
          const { visible: _vis, ...rest } = cleaned[k];
          if (Object.keys(rest).length === 0) delete cleaned[k];
          else cleaned[k] = rest;
        }
        layerOverrides = Object.keys(cleaned).length > 0 ? cleaned : undefined;
      }
      return {
        ...baseVp,
        frozenLayers: [],
        ...(layerOverrides ? { layerOverrides } : { layerOverrides: undefined }),
      };
    }
    return baseVp;
  });

  return { ...layout, viewports: nextVps };
}

/**
 * Format a sheet checkbox label with its paper size, without duplicating `(A3)` when the
 * sheet name already ends with `(A3)` (e.g. `Layout 1 (A3)` → `Layout 1 (A3)`).
 */
export function formatSheetLabelWithPaper(name: string, paperSize: PaperSizeName | string): string {
  const trimmed = name.trim();
  const suffix = `(${paperSize})`;
  if (trimmed.toLowerCase().endsWith(suffix.toLowerCase())) return trimmed;
  return `${trimmed} ${suffix}`;
}

/** Default output filename (without extension) for Export All as PDF / Batch Export. */
export function defaultBatchExportFileName(
  format: 'pdf-merged' | 'pdf-zip' | 'dwg-zip' | 'dxf-zip' | 'f2d-zip' | 'svg-zip',
  selectedDrawingNames: readonly string[],
): string {
  const fallback = (() => {
    switch (format) {
      case 'pdf-merged':
        return 'Desk2D_All_Drawings';
      case 'pdf-zip':
        return 'Desk2D_All_PDFs';
      case 'dwg-zip':
        return 'Desk2D_All_DWG';
      case 'dxf-zip':
        return 'Desk2D_All_DXF';
      case 'f2d-zip':
        return 'Desk2D_All_F2D';
      case 'svg-zip':
        return 'Desk2D_All_SVG';
    }
  })();
  if (selectedDrawingNames.length !== 1) return fallback;
  const cleaned = (selectedDrawingNames[0] || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\.(dwg|dxf|f2d|dwt|svg|pdf|json|zip)$/i, '')
    .trim();
  return cleaned || fallback;
}

/**
 * Anonymous workflow completion key for a dialog file download.
 * When a user opens Publish PDF from inside the Plot dialog ("All sheets in one PDF ->") and saves
 * the PDF, it completes the already-opened 'plot' workflow instead of looking like an abandoned Plot.
 */
export function resolveDialogDownloadWorkflow(
  dialog: string | null,
  filename: string,
  publishOpenedFromPlot: boolean,
): string | null {
  if (dialog === 'layouts' && publishOpenedFromPlot && /\.pdf$/i.test(filename)) {
    return 'plot';
  }
  return dialog;
}
