import { applyAutoDarkenDocForPlot, CadDocument, LayoutConfig } from '@core/index';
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
  const plotDoc =
    !layout.monochrome && layout.autoDarkenLightColors === true
      ? applyAutoDarkenDocForPlot(doc)
      : doc;
  if (layout.tiledPrint) {
    return exportTiledPdf(plotDoc, {
      paperSize: layout.paperSize,
      orientation: layout.orientation,
      scale: layout.tileScale && layout.tileScale > 0 ? layout.tileScale : layout.scale > 0 ? layout.scale : 1,
      overlapMm: layout.tileOverlapMm ?? 10,
      cropMarks: layout.tileCropMarks ?? true,
      monochrome: layout.monochrome,
      plotStyleName: layout.plotStyleName,
      includeLayers,
      pdfA,
      title: options?.title ?? layout.title ?? doc.name,
    });
  }
  const singleDoc: CadDocument = {
    ...plotDoc,
    layouts: [layout],
  };
  return exportMultiLayoutPdf(singleDoc, [layout.id], {
    includeLayers,
    pdfA,
    title: options?.title ?? layout.title ?? doc.name,
    lang: options?.lang,
  });
}
