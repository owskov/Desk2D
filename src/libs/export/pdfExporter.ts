import { resolveSheetTitle } from '@core/paperSheet';
import { CadDocument, LayoutConfig } from '@core/index';
import { exportMultiLayoutPdf, exportTiledPdf, PdfExportOptions } from './multiPagePdf';

/**
 * Pure TypeScript Vector PDF Generator (Single-Sheet PLOT or 1:1 Multi-Sheet Tiled PLOT) — unified with PUBLISH!
 * Supports all 26 entity types (incl. GD&T Tolerance, Regions, Gradients, ArcText, XREFs, PDF Underlays),
 * MVIEW Paper Space viewports, paperEntities, live FIELD evaluation, .ctb/.stb Plot Style Tables,
 * PDF OCG CAD layers, PDF/A archival profile, and 1:1 Tiled Poster printing.
 */
export function exportDocumentToPdf(
  doc: CadDocument,
  layout: LayoutConfig,
  options?: PdfExportOptions,
): Uint8Array {
  const includeLayers = options?.includeLayers ?? Boolean(layout.includeLayers);
  const pdfA = options?.pdfA ?? Boolean(layout.pdfA);
  if (layout.tiledPrint) {
    return exportTiledPdf(doc, {
      paperSize: layout.paperSize,
      orientation: layout.orientation,
      scale: layout.tileScale && layout.tileScale > 0 ? layout.tileScale : layout.scale > 0 ? layout.scale : 1,
      overlapMm: layout.tileOverlapMm ?? 10,
      cropMarks: layout.tileCropMarks ?? true,
      monochrome: layout.monochrome,
      autoDarkenLightColors: layout.autoDarkenLightColors,
      plotStyleName: layout.plotStyleName,
      includeLayers,
      pdfA,
      title: options?.title ?? resolveSheetTitle(layout, doc.name),
      plotArea: options?.plotArea,
    });
  }
  // The page itself darkens light colours like every other PDF of a sheet (exportMultiLayoutPdf).
  const singleDoc: CadDocument = {
    ...doc,
    // Select one page below, but keep the drawing order for sheet fields. Model has no sheet number.
    layouts: !options?.sheetName && doc.layouts.some(l => l.id === layout.id)
      ? doc.layouts.map(l => l.id === layout.id ? layout : l)
      : [layout],
  };
  return exportMultiLayoutPdf(singleDoc, [layout.id], {
    includeLayers,
    pdfA,
    title: options?.title,
    lang: options?.lang,
    plotArea: options?.plotArea,
    sheetName: options?.sheetName,
  });
}
