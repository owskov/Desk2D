import { PAPER_SIZES_MM, plotExtents, type CadDocument, type LayoutConfig, type PaperSizeName } from '@core/index';
import { DRAWING_SCALES } from '@core/drawingScale';
import { layoutModelWindowPt, modelPlotExtents, PDF_PT_PER_MM, unitToMm } from './multiPagePdf';

// Before a sheet is exported at a fixed scale: does the drawing fit inside the border and above the
// title block, exactly where the PDF writer puts it? If not, which one-click change makes it fit?
// Uses the PDF's own model window and extents, so the warning and the PDF can never disagree.

type Extents = NonNullable<ReturnType<typeof modelPlotExtents>>;
type SheetChoice = Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'scale'>;

export interface SheetFitIssue {
  /** Size the drawing needs on paper at the chosen scale (mm). */
  needMm: { width: number; height: number };
  /** Free drawing area on the sheet (mm). */
  freeMm: { width: number; height: number };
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
export function sheetFreeAreaMm(layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock'>): { width: number; height: number } {
  const r = layoutModelWindowPt(layout);
  return { width: r.width / PDF_PT_PER_MM, height: r.height / PDF_PT_PER_MM };
}

function fits(ext: Extents, mmPerUnit: number, sheet: SheetChoice): boolean {
  const free = sheetFreeAreaMm(sheet);
  const k = mmPerUnit / sheet.scale;
  return (ext.maxX - ext.minX) * k <= free.width + SLACK_MM && (ext.maxY - ext.minY) * k <= free.height + SLACK_MM;
}

/**
 * Null when the sheet fits, when it is scaled to fit (scale 0), tiled, or framed by viewports
 * (a viewport frame is the user's own crop). Pass `extents` when checking several choices for one drawing.
 */
export function checkSheetFit(
  doc: CadDocument,
  layout: SheetChoice & Pick<LayoutConfig, 'tiledPrint' | 'viewports'>,
  extents: Extents | null = modelPlotExtents(doc),
): SheetFitIssue | null {
  if (!extents || !(layout.scale > 0) || layout.tiledPrint || (layout.viewports?.length ?? 0) > 0) return null;
  const mmPerUnit = unitToMm(doc);
  if (fits(extents, mmPerUnit, layout)) return null;
  const free = sheetFreeAreaMm(layout);
  const k = mmPerUnit / layout.scale;
  const other: 'portrait' | 'landscape' = layout.orientation === 'landscape' ? 'portrait' : 'landscape';
  const turn = fits(extents, mmPerUnit, { ...layout, orientation: other }) ? other : undefined;
  const family = ISO.includes(layout.paperSize) ? ISO : IMPERIAL;
  const area = (p: PaperSizeName) => PAPER_SIZES_MM[p].width * PAPER_SIZES_MM[p].height;
  let larger: SheetFitIssue['larger'];
  for (const paperSize of family.filter((p) => area(p) > area(layout.paperSize))) {
    const orientation = ([layout.orientation, other] as const).find((o) => fits(extents, mmPerUnit, { ...layout, paperSize, orientation: o }));
    if (orientation) {
      larger = { paperSize, orientation };
      break;
    }
  }
  const need = Math.max(
    ((extents.maxX - extents.minX) * mmPerUnit) / Math.max(1e-9, free.width + SLACK_MM),
    ((extents.maxY - extents.minY) * mmPerUnit) / Math.max(1e-9, free.height + SLACK_MM),
  );
  const scale = STANDARD_SCALES.find((n) => n > layout.scale && n >= need) ?? Math.ceil(need);
  // The PDF centres the window on the extents. Objects spread far apart (e.g. after 2D Nesting, the whole drawing)
  // can leave that window with nothing in it (User Test R3 N7).
  const halfW = free.width / k / 2;
  const halfH = free.height / k / 2;
  const cx = (extents.minX + extents.maxX) / 2;
  const cy = (extents.minY + extents.maxY) / 2;
  const empty = !doc.entities.some((e) => {
    const b = plotExtents(doc, [e]);
    return !!b && b.maxX >= cx - halfW && b.minX <= cx + halfW && b.maxY >= cy - halfH && b.minY <= cy + halfH;
  });
  return {
    empty,
    needMm: { width: (extents.maxX - extents.minX) * k, height: (extents.maxY - extents.minY) * k },
    freeMm: free,
    turn,
    larger,
    scale,
  };
}
