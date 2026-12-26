import { getActiveAnnotationScale, isPureModelLayout, type CadDocument, type LayoutConfig, type PaperSizeName } from '@core/index';
import { isPristineDefaultLayout, paperLayoutsForPublishing } from '@core/paperSheet';
import { modelPlotExtents, unitToMm } from './multiPagePdf';
import { sheetFreeAreaMm } from './sheetFit';

// nybegynder-emne-01: a new mm drawing's PDF dialog used to start on Desk2D's automatic A3 sheet at Fit, so a
// 600 × 200 mm shelf came out on A3 with FIT in the title block. Now it starts on the smallest A sheet the part fits on
// at a common scale (ISO 5455), and the title block says that scale. Inch drawings get Letter or Tabloid elsewhere
// (pdf-tommer-papir). A sheet or scale the user chose always wins.

type Extents = NonNullable<ReturnType<typeof modelPlotExtents>>;
type Sheet = Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin'>;
type Orientation = 'portrait' | 'landscape';

const A_SHEETS: PaperSizeName[] = ['A4', 'A3', 'A2', 'A1', 'A0'];
/** ISO 5455 reductions, 1:N. Enlargements are left out: a small part is shown at 1:1. */
export const COMMON_METRIC_SCALES = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
/** Half a millimetre of slack, as in the sheet fit check, so the suggestion and the fit warning agree. */
const SLACK_MM = 0.5;

/**
 * True when the PDF dialog may suggest a sheet and scale: a metric drawing whose sheet is still Desk2D's untouched
 * automatic first sheet (A3 at Fit, also behind Model). A sheet the user set up keeps its paper and scale; a choice
 * made in the dialog is applied over the suggestion by the dialog.
 * nybegynder-emne-02 (C): the untouched A3 sheet of the Parts and workshop template (1:1) gets the same suggestion
 * when the part does not fit it at 1:1. A part that fits keeps the template's A3 at 1:1.
 */
export function takesMetricSheetSuggestion(doc: CadDocument, base: LayoutConfig): boolean {
  const units = doc.settings.units;
  if (units === 'in' || units === 'ft' || base.paperSize !== 'A3') return false;
  const sheet = isPureModelLayout(base) ? paperLayoutsForPublishing(doc)[0] : base;
  if (!sheet || sheet.paperSize !== 'A3') return false;
  const scale = base.scale ?? 0;
  if (scale === 0) return isPristineDefaultLayout(sheet);
  if (scale !== 1 || sheet.templateScale !== 1 || sheet.scale !== 1 || !isPristineDefaultLayout({ ...sheet, scale: 0 })) return false;
  const ext = modelPlotExtents(doc);
  return Boolean(ext) && largestScaleThatFits(ext!, unitToMm(doc), sheet, [1]) === null;
}

function largestScaleThatFits(ext: Extents, mmPerUnit: number, sheet: Sheet, scales: readonly number[]): number | null {
  const free = sheetFreeAreaMm(sheet);
  const w = (ext.maxX - ext.minX) * mmPerUnit;
  const h = (ext.maxY - ext.minY) * mmPerUnit;
  return scales.find((n) => w / n <= free.width + SLACK_MM && h / n <= free.height + SLACK_MM) ?? null;
}

/**
 * The smallest A sheet and the largest common scale at which the whole drawing fits above the title block. When the
 * drawing has a scale of its own (annotation or dimension scale, e.g. 1:50) and fits a sheet at it, that scale is kept,
 * so its dimensions and texts print at the size they were made for. Null for an empty drawing.
 */
export function suggestMetricSheet(
  doc: CadDocument,
  layout: Sheet,
  extents?: Extents | null,
): { paperSize: PaperSizeName; orientation: Orientation; scale: number } | null {
  const ext = extents !== undefined ? extents : modelPlotExtents(doc);
  if (!ext) return null;
  const k = unitToMm(doc);
  const first: Orientation = layout.orientation === 'portrait' ? 'portrait' : 'landscape';
  const orientations: Orientation[] = [first, first === 'landscape' ? 'portrait' : 'landscape'];
  const own = getActiveAnnotationScale(doc);
  if (own > 1 && COMMON_METRIC_SCALES.includes(own)) {
    for (const paperSize of A_SHEETS) {
      for (const orientation of orientations) {
        if (largestScaleThatFits(ext, k, { ...layout, paperSize, orientation }, [own]) !== null) return { paperSize, orientation, scale: own };
      }
    }
  }
  for (const paperSize of A_SHEETS) {
    let best: { orientation: Orientation; scale: number } | null = null;
    for (const orientation of orientations) {
      const scale = largestScaleThatFits(ext, k, { ...layout, paperSize, orientation }, COMMON_METRIC_SCALES);
      if (scale !== null && (!best || scale < best.scale)) best = { orientation, scale };
    }
    if (best) return { paperSize, ...best };
  }
  return null;
}
