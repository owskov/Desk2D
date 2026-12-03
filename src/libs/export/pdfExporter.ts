import { CadDocument, LayoutConfig } from '@core/index';
import { exportMultiLayoutPdf } from './multiPagePdf';

/**
 * Pure TypeScript Vector PDF 1.4 Generator (Single-Sheet PLOT) — unified with PUBLISH!
 * Supports all 25 entity types (incl. GD&T Tolerance, Regions, Gradients, ArcText, XREFs),
 * MVIEW Paper Space viewports, paperEntities, live FIELD evaluation, and .ctb Plot Style Tables.
 */
export function exportDocumentToPdf(doc: CadDocument, layout: LayoutConfig): Uint8Array {
  const singleDoc: CadDocument = {
    ...doc,
    layouts: [layout],
  };
  return exportMultiLayoutPdf(singleDoc, [layout.id]);
}
