import { createId, getActiveAnnotationScale, PAPER_SIZES_MM, plotExtents, resolvePlotArea, type CadDocument, type LayoutConfig, type PaperSizeName, type PaperViewport, type PlotAreaChoice } from '@core/index';
import { DRAWING_SCALES } from '@core/drawingScale';
import { layoutModelWindowPt, modelPlotExtents, PDF_PT_PER_MM, unitToMm, windowPlotExtents } from './multiPagePdf';

// Before a sheet is exported at a fixed scale: does the drawing fit inside the border and above the
// title block, exactly where the PDF writer puts it? If not, which one-click change makes it fit?
// Uses the PDF's own model window and extents, so the warning and the PDF can never disagree.

type Extents = NonNullable<ReturnType<typeof modelPlotExtents>>;
type SheetChoice = Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'scale' | 'pageMargin'>;

export interface SheetFitIssue {
  /** Size the drawing needs on paper at the chosen scale (mm). */
  needMm: { width: number; height: number };
  /** Free drawing area on the sheet (mm). */
  freeMm: { width: number; height: number };
  /** True when switching to Full page (0 mm margin) makes the drawing fit on the same paper at the chosen scale. */
  fullPage?: boolean;
  /** The other orientation of the same paper, when that fits. */
  turn?: 'portrait' | 'landscape';
  /** The smallest larger paper of the same family that fits (either orientation, the current one first). */
  larger?: { paperSize: PaperSizeName; orientation: 'portrait' | 'landscape' };
  /** The nearest smaller standard scale (1:N with a larger N) that fits. Always found. */
  scale: number;
  /** Nothing that prints falls inside the sheet's window: the page would be empty, not just cut off. */
  empty: boolean;
}

const ISO: PaperSizeName[] = ['A4', 'A3', 'A2', 'A1', 'A0'];
const IMPERIAL: PaperSizeName[] = ['Letter', 'ANSI B', 'ANSI C', 'ANSI D', 'ArchD'];
/** 1:N, ascending N: the shared list of every scale picker (below 1 are enlargements, 50:1 … 2:1). */
const STANDARD_SCALES = DRAWING_SCALES;
/** Half a millimetre of slack: what the eye cannot see at the sheet edge is not worth a warning. */
const SLACK_MM = 0.5;

/** Free model-window area of a sheet without viewports, in mm. */
export function sheetFreeAreaMm(layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin'>): { width: number; height: number } {
  const r = layoutModelWindowPt(layout);
  return { width: r.width / PDF_PT_PER_MM, height: r.height / PDF_PT_PER_MM };
}

function fits(ext: Extents, mmPerUnit: number, sheet: SheetChoice): boolean {
  const free = sheetFreeAreaMm(sheet);
  const k = mmPerUnit / sheet.scale;
  return (ext.maxX - ext.minX) * k <= free.width + SLACK_MM && (ext.maxY - ext.minY) * k <= free.height + SLACK_MM;
}

/**
 * pdf-vindue-ark: what a picked window needs on paper. The PDF centres the window on the sheet and cuts at both the window
 * and the sheet, so only printed objects inside the window can be cut off: measure them around the window's centre.
 * A window with nothing in it is measured as it is.
 */
function windowNeedBox(doc: CadDocument, windowBox: Extents): Extents {
  const inside = windowPlotExtents(doc, windowBox);
  if (!inside) return windowBox;
  const cx = (windowBox.minX + windowBox.maxX) / 2;
  const cy = (windowBox.minY + windowBox.maxY) / 2;
  const hw = Math.max(inside.maxX - cx, cx - inside.minX);
  const hh = Math.max(inside.maxY - cy, cy - inside.minY);
  return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
}

/**
 * pdf-vindue-ark: the viewport a sheet gets from a window picked for the PDF, so the sheet shows exactly that window.
 * It sits where the PDF puts the window (centred in the free area above the title block) at the chosen scale; a page
 * fitted to the paper takes the largest standard scale at which the whole window fits. A window that is larger than
 * the free area at a fixed scale is cut at its edge, as in the PDF, and the dialog's fit warning says so before.
 */
export function windowSheetViewport(
  doc: CadDocument,
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin' | 'scale'>,
  windowBox: Extents,
): PaperViewport {
  const r = layoutModelWindowPt(layout);
  const area = { x: r.x / PDF_PT_PER_MM, y: r.y / PDF_PT_PER_MM, width: r.width / PDF_PT_PER_MM, height: r.height / PDF_PT_PER_MM };
  const mmPerUnit = unitToMm(doc);
  const winW = windowBox.maxX - windowBox.minX;
  const winH = windowBox.maxY - windowBox.minY;
  let scale = layout.scale;
  if (!(scale > 0)) {
    const need = Math.max((winW * mmPerUnit) / area.width, (winH * mmPerUnit) / area.height);
    scale = STANDARD_SCALES.find((n) => n >= need * (1 - 1e-9)) ?? Math.ceil(need);
  }
  const k = mmPerUnit / scale;
  const width = Math.min(area.width, winW * k);
  const height = Math.min(area.height, winH * k);
  return {
    id: createId('vp'),
    x: area.x + (area.width - width) / 2,
    y: area.y + (area.height - height) / 2,
    width,
    height,
    camera: { x: (windowBox.minX + windowBox.maxX) / 2, y: (windowBox.minY + windowBox.maxY) / 2, zoom: doc.camera?.zoom ?? 1 },
    scale,
    locked: false,
    frozenLayers: [],
  };
}

/**
 * Null when the sheet fits, when it is scaled to fit (scale 0), tiled, or framed by viewports
 * (a viewport frame is the user's own crop). Pass `extents` when checking several choices for one drawing.
 */
export function checkSheetFit(
  doc: CadDocument,
  layout: SheetChoice & Pick<LayoutConfig, 'tiledPrint' | 'viewports'>,
  extents?: Extents | null,
  plotArea?: PlotAreaChoice,
): SheetFitIssue | null {
  if (!(layout.scale > 0) || layout.tiledPrint || (layout.viewports?.length ?? 0) > 0) return null;
  const { doc: areaDoc, windowBox } = resolvePlotArea(doc, plotArea);
  const resolvedExtents = extents !== undefined ? extents : windowBox ? windowNeedBox(areaDoc, windowBox) : modelPlotExtents(areaDoc);
  if (!resolvedExtents) return null;
  const mmPerUnit = unitToMm(areaDoc);
  if (fits(resolvedExtents, mmPerUnit, layout)) return null;
  const free = sheetFreeAreaMm(layout);
  const k = mmPerUnit / layout.scale;
  const fullPage =
    layout.pageMargin !== 'full' && fits(resolvedExtents, mmPerUnit, { ...layout, pageMargin: 'full' }) ? true : undefined;
  const other: 'portrait' | 'landscape' = layout.orientation === 'landscape' ? 'portrait' : 'landscape';
  const turn = fits(resolvedExtents, mmPerUnit, { ...layout, orientation: other }) ? other : undefined;
  const family = ISO.includes(layout.paperSize) ? ISO : IMPERIAL;
  const area = (p: PaperSizeName) => PAPER_SIZES_MM[p].width * PAPER_SIZES_MM[p].height;
  let larger: SheetFitIssue['larger'];
  for (const paperSize of family.filter((p) => area(p) > area(layout.paperSize))) {
    const orientation = ([layout.orientation, other] as const).find((o) => fits(resolvedExtents, mmPerUnit, { ...layout, paperSize, orientation: o }));
    if (orientation) {
      larger = { paperSize, orientation };
      break;
    }
  }
  const need = Math.max(
    ((resolvedExtents.maxX - resolvedExtents.minX) * mmPerUnit) / Math.max(1e-9, free.width + SLACK_MM),
    ((resolvedExtents.maxY - resolvedExtents.minY) * mmPerUnit) / Math.max(1e-9, free.height + SLACK_MM),
  );
  const scale = STANDARD_SCALES.find((n) => n > layout.scale && n >= need) ?? Math.ceil(need);
  // The PDF centres the window on the extents. Objects spread far apart (e.g. after 2D Nesting, the whole drawing)
  // can leave that window with nothing in it (User Test R3 N7).
  const halfW = free.width / k / 2;
  const halfH = free.height / k / 2;
  const cx = (resolvedExtents.minX + resolvedExtents.maxX) / 2;
  const cy = (resolvedExtents.minY + resolvedExtents.maxY) / 2;
  const empty = !areaDoc.entities.some((e) => {
    const b = plotExtents(areaDoc, [e]);
    return !!b && b.maxX >= cx - halfW && b.minX <= cx + halfW && b.maxY >= cy - halfH && b.minY <= cy + halfH;
  });
  return {
    empty,
    needMm: { width: (resolvedExtents.maxX - resolvedExtents.minX) * k, height: (resolvedExtents.maxY - resolvedExtents.minY) * k },
    freeMm: free,
    fullPage,
    turn,
    larger,
    scale,
  };
}

/**
 * pdf-tommer-papir: the first sheet the PDF dialog suggests for an inch drawing that has no paper of its own yet.
 * Letter when the drawing fits on it at its fixed scale (or the drawing's own scale, 1:1 in the inch template, when the page is fitted),
 * otherwise Tabloid (ANSI B); never the large ArchD of Desk2D's automatic first sheet. The current
 * orientation is tried first. A chosen or saved paper size is decided by the caller and always wins.
 */
export function suggestInchPaper(
  doc: CadDocument,
  layout: SheetChoice,
  extents?: Extents | null,
): { paperSize: PaperSizeName; orientation: 'portrait' | 'landscape' } {
  const ext = extents !== undefined ? extents : modelPlotExtents(doc);
  const other: 'portrait' | 'landscape' = layout.orientation === 'landscape' ? 'portrait' : 'landscape';
  const scale = layout.scale > 0 ? layout.scale : getActiveAnnotationScale(doc);
  if (ext) {
    for (const paperSize of ['Letter', 'ANSI B'] as const) {
      for (const orientation of [layout.orientation, other]) {
        if (fits(ext, unitToMm(doc), { ...layout, scale, paperSize, orientation })) return { paperSize, orientation };
      }
    }
    return { paperSize: 'ANSI B', orientation: layout.orientation };
  }
  return { paperSize: 'Letter', orientation: layout.orientation };
}
