import { formatDrawingScale } from './drawingScale';
/**
 * Plot target resolution (Model vs Paper Space sheets), honest scale labels for logs/notices,
 * selection area recall guards, and 1:1 tiled sheet-count warnings.
 *
 * Pure functions only (no DOM, no React, no export-layer dependencies).
 */
import { type AppLanguage, trUi } from './i18n';
import { docUnitToMm, isPristineDefaultLayout, paperLayoutsForPublishing, paperSheetSizeMm, viewportScalesSummary } from './paperSheet';
import type { CadDocument, LayoutConfig, PlotAreaChoice } from './types';

export const MODEL_PLOT_SOURCE_ID = 'model' as const;
export const MODEL_PLOT_LAYOUT_ID = '__model__' as const;
export type PlotSourceId = typeof MODEL_PLOT_SOURCE_ID | string;

/**
 * Practical upper bound for a hand-assembled 1:1 workshop/template poster (4 × 4 sheets).
 * Beyond 16 sheets a user has almost certainly checked 1:1 Tiled Print on a floor plan or large
 * drawing by mistake, so the dialog warns and offers a 1-click standard scale that fits on 1 sheet.
 */
export const TILED_SHEET_WARN_LIMIT = 16;

/** Matches `MAX_TILED_SHEETS` in `multiPagePdf.ts` so the dialog blocks oversized exports before crashing. */
export const TILED_SHEET_MAX_LIMIT = 200;

const STANDARD_SCALES = [
  0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000,
] as const;

const MM_TO_PT = 72 / 25.4;
const SHEET_MARGIN_MM = 10;
const TITLE_BLOCK_MM = 22;
const WINDOW_PAD_MM = 4 / MM_TO_PT;
const SLACK_MM = 0.5;

export interface TiledGridSummary {
  cols: number;
  rows: number;
  totalSheets: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface TiledSheetWarning {
  cols: number;
  rows: number;
  totalSheets: number;
  exceedsHardLimit: boolean;
  warnLimit: number;
  hardLimit: number;
  singleSheetScale: number;
}

export function isViewportSheet(layout: Pick<LayoutConfig, 'viewports'> | undefined | null): boolean {
  return Boolean(layout && (layout.viewports?.length ?? 0) > 0);
}

export function isPureModelLayout(layout: Pick<LayoutConfig, 'id'> | undefined | null): boolean {
  return layout?.id === MODEL_PLOT_LAYOUT_ID;
}

/**
 * Choose which source opens in the Plot dialog:
 * - An explicit return target (e.g. returning from Window Pick or Plot Styles) wins.
 * - Standing on a layout sheet opens on that sheet.
 * - Standing in Model Space always opens on Model (even when a layout sheet has viewports).
 */
export function resolveInitialPlotSource(
  doc: Pick<CadDocument, 'activeSpace' | 'layouts'>,
  preferredSource?: string | null,
): PlotSourceId {
  if (preferredSource === MODEL_PLOT_SOURCE_ID) return MODEL_PLOT_SOURCE_ID;
  if (preferredSource && doc.layouts.some((l) => l.id === preferredSource)) return preferredSource;
  if (doc.activeSpace !== 'model' && doc.layouts.some((l) => l.id === doc.activeSpace)) {
    return doc.activeSpace;
  }
  return MODEL_PLOT_SOURCE_ID;
}

/**
 * Base layout configuration for printing Model Space directly.
 *
 * When any layout in the drawing carries Paper Space viewports, Model gets its own clean
 * synthetic layout (`id: '__model__'`, no `viewports`, no `paperEntities`) so printing Model
 * always exposes Plot area (Whole / Selection / Window) + Plot Scale without ever mutating
 * or overwriting the drawing's viewport sheets.
 *
 * When no layout has viewports (plain model drawings or sheets with only paper-space title blocks),
 * Model reuses the first layout as its backing sheet so existing sheet preferences and title-block
 * detection stay completely aligned.
 */
export function buildModelPlotBaseLayout(doc: CadDocument): LayoutConfig {
  const backing = paperLayoutsForPublishing(doc)[0];
  if (doc.layouts.some(isViewportSheet)) {
    return {
      ...backing,
      id: MODEL_PLOT_LAYOUT_ID,
      name: 'Model',
      scale: isViewportSheet(backing) ? 0 : backing.scale,
      tiledPrint: false,
      viewports: undefined,
      paperEntities: undefined,
    };
  }
  return backing;
}

/**
 * Resolve the initial `PlotAreaChoice` for Model Space:
 * - A remembered window crop stays active within the tab.
 * - Selection is NEVER silently recalled when nothing is currently selected on canvas;
 *   when recalled while objects are selected, it tracks the live canvas selection so the
 *   active selection badge always matches what is on screen.
 * - Without prior recall, defaults to Whole drawing so Selection is easy to click but never
 *   chosen silently.
 */
export function resolveModelSelectionArea(
  doc: Pick<CadDocument, 'entities'>,
  validSelectedIds: readonly string[],
  recalledArea?: PlotAreaChoice,
): PlotAreaChoice {
  if (recalledArea?.kind === 'window') return recalledArea;
  if (recalledArea?.kind === 'selection' && validSelectedIds.length > 0) {
    const entityIds = new Set(doc.entities.map((e) => e.id));
    const live = validSelectedIds.filter((id) => entityIds.has(id));
    if (live.length > 0) return { kind: 'selection', ids: live };
  }
  return { kind: 'extents' };
}

/**
 * Honest scale text for logs, notices and headers:
 * - Tiled print -> `1:N` using the tile scale (default 1:1)
 * - Viewport sheet -> the viewport(s)' actual scale(s), e.g. `1:50` or `1:20, 1:50` (never `Fit`)
 * - Fixed model scale -> `1:N`
 * - Fit to paper -> localized `Fit`
 */
export function formatPlotScaleLabel(
  layout: Pick<LayoutConfig, 'scale' | 'viewports' | 'tiledPrint' | 'tileScale'>,
  lang: AppLanguage = 'en',
): string {
  if (layout.tiledPrint) {
    const s = layout.tileScale && layout.tileScale > 0 ? layout.tileScale : layout.scale > 0 ? layout.scale : 1;
    return formatDrawingScale(s);
  }
  if ((layout.viewports?.length ?? 0) > 0) {
    return viewportScalesSummary(layout, lang);
  }
  if (layout.scale > 0) {
    return formatDrawingScale(layout.scale);
  }
  return trUi('Fit', lang);
}

/**
 * Warn before exporting an excessive 1:1 tiled poster (> 16 sheets) and compute the nearest
 * standard scale (1:N) that fits the same drawing/area on a single sheet of the chosen paper.
 */
export function assessTiledSheetGrid(
  doc: Pick<CadDocument, 'settings'>,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin' | 'tiledPrint'>,
  grid: TiledGridSummary | null | undefined,
): TiledSheetWarning | null {
  if (!layout.tiledPrint || !grid || grid.totalSheets <= TILED_SHEET_WARN_LIMIT) return null;
  const { pw, ph } = paperSheetSizeMm(layout);
  const titleH = layout.showTitleBlock ? TITLE_BLOCK_MM : 0;
  const freeW =
    layout.pageMargin === 'full' ? Math.max(10, pw) : Math.max(10, pw - 2 * SHEET_MARGIN_MM - 2 * WINDOW_PAD_MM);
  const freeH =
    layout.pageMargin === 'full'
      ? Math.max(10, ph - titleH)
      : Math.max(10, ph - 2 * SHEET_MARGIN_MM - titleH - 2 * WINDOW_PAD_MM);
  const uMm = docUnitToMm(doc.settings.units);
  const extW = Math.max(1e-3, (grid.maxX - grid.minX) * uMm);
  const extH = Math.max(1e-3, (grid.maxY - grid.minY) * uMm);
  const need = Math.max(extW / Math.max(1e-9, freeW + SLACK_MM), extH / Math.max(1e-9, freeH + SLACK_MM));
  const singleSheetScale = STANDARD_SCALES.find((s) => s >= need) ?? Math.max(1, Math.ceil(need));
  return {
    cols: grid.cols,
    rows: grid.rows,
    totalSheets: grid.totalSheets,
    exceedsHardLimit: grid.totalSheets > TILED_SHEET_MAX_LIMIT,
    warnLimit: TILED_SHEET_WARN_LIMIT,
    hardLimit: TILED_SHEET_MAX_LIMIT,
    singleSheetScale,
  };
}

/** Paper and print sizes in the PDF dialog: inches for inch and feet drawings, otherwise millimetres (pdf-tommer-papir). */
export function plotPaperUnit(doc: Pick<CadDocument, 'settings'>): 'in' | 'mm' {
  return doc.settings.units === 'in' || doc.settings.units === 'ft' ? 'in' : 'mm';
}

/**
 * True when the PDF dialog may suggest Letter or Tabloid instead of the sheet's paper: an inch or feet drawing
 * whose sheet is still Desk2D's untouched automatic first sheet on ArchD (also behind Model). A sheet the user
 * set up keeps its paper; a remembered choice is applied over the suggestion by the dialog.
 */
export function takesInchPaperSuggestion(doc: CadDocument, base: LayoutConfig): boolean {
  if (plotPaperUnit(doc) !== 'in' || base.paperSize !== 'ArchD') return false;
  const sheet = isPureModelLayout(base) ? paperLayoutsForPublishing(doc)[0] : base;
  return Boolean(sheet) && sheet.paperSize === 'ArchD' && isPristineDefaultLayout(sheet);
}
