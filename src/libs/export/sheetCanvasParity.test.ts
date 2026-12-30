import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type LayoutConfig, type PaperSizeName } from '@core/index';
import { darkenLightPlotColor } from '@core/colors';
import { boxOf, pdfStrokes, recordCanvas, type Stroke } from '../../test-support/sheetMeasure';
import { renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { buildBatchPdfExport } from './batchFileOps';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';

// pdf-alle-ark-01: the sheet on the canvas is the PDF (Desk2D's title block in the same place and size, within 0.5 mm),
// and the preview and every PDF way use the same default for "darken light colours" when a sheet has no choice.

const MARK = '#ff00ff';

function plate(color = MARK): CadDocument {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities = [{
    ...makeBaseProps(doc), color, type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 5000, y: 0, bulge: 0 }, { x: 5000, y: 2500, bulge: 0 }, { x: 0, y: 2500, bulge: 0 }],
  } as CadEntity];
  return doc;
}

function sheet(paperSize: PaperSizeName, orientation: LayoutConfig['orientation'], scale = 0, extra: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'S1', name: 'Plate sheet', paperSize, orientation, scale, monochrome: false, showTitleBlock: true, title: 'PLATE',
    author: '', drawingNumber: '', revision: '', autoDarkenLightColors: false, ...extra,
  };
}

/** Desk2D's title block frame: the lowest-reaching closed box drawn in the frame colour, in mm. */
const titleBlockBox = (strokes: Stroke[], frame: string) => {
  const boxes = strokes.filter((s) => s.rect && s.color === frame).map((s) => boxOf([s.pts]));
  // The border is the tallest box; the title block is the box that is not the border.
  boxes.sort((a, b) => (a.maxY - a.minY) - (b.maxY - b.minY));
  return boxes[0];
};

describe('the sheet on the canvas has Desk2D’s title block where the PDF has it (within 0.5 mm)', () => {
  const cases: Array<[PaperSizeName, LayoutConfig['orientation'], number, number, number]> = [
    ['A3', 'landscape', 0, 1200, 900], ['A4', 'portrait', 50, 1200, 900], ['A1', 'landscape', 0, 1200, 900],
    ['A0', 'landscape', 0, 800, 600], ['A4', 'portrait', 0, 360, 290], ['ArchD', 'landscape', 0, 900, 700],
  ];
  for (const [paper, orient, scale, W, H] of cases) {
    it(`${paper} ${orient} ${scale ? `1:${scale}` : 'Fit'} on a ${W}×${H} canvas`, () => {
      const doc = plate();
      const layout = sheet(paper, orient, scale);
      const pdf = pdfStrokes(exportDocumentToPdf(doc, layout));
      const shown = recordCanvas(W, H, layout, (ctx) => renderPaperSpaceLayout(ctx, W, H, doc, layout));
      const tbPdf = titleBlockBox(pdf, '#1f242e');
      const tbCanvas = titleBlockBox(shown.strokes, '#1e293b');
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
        expect(Math.abs(tbCanvas[k] - tbPdf[k]), `title block ${k}: canvas ${tbCanvas[k].toFixed(2)} mm, PDF ${tbPdf[k].toFixed(2)} mm`).toBeLessThan(0.5);
      }
      // The drawing lands in the same place too (the model window above the title block).
      const partPdf = boxOf(pdf.filter((s) => s.color === MARK).map((s) => s.pts));
      const partCanvas = boxOf(shown.strokes.filter((s) => s.color === MARK).map((s) => s.pts));
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
        expect(Math.abs(partCanvas[k] - partPdf[k]), `drawing ${k}: canvas ${partCanvas[k].toFixed(2)} mm, PDF ${partPdf[k].toFixed(2)} mm`).toBeLessThan(0.5);
      }
      expect(shown.texts).toContain('DRAWING TITLE');
    });
  }
});

describe('"darken light colours" without a choice: the same in the preview and every PDF', () => {
  // Pale enough to be darkened, not so pale that the paper rule prints it black anyway (#ffff00 always is).
  const PALE = '#e0c020';
  const DARK = darkenLightPlotColor(PALE);
  const colours = (strokes: Array<{ color: string }>) => new Set(strokes.map((s) => s.color));

  it('the preview, Plot, Publish and Export All agree', () => {
    const doc = plate(PALE);
    const { autoDarkenLightColors: _drop, ...rest } = sheet('A3', 'landscape');
    const layout = rest as LayoutConfig;
    expect('autoDarkenLightColors' in layout).toBe(false);
    const preview = colours(recordCanvas(1200, 900, layout, (ctx) => renderPlotPreview(ctx, 1200, 900, doc, layout)).strokes);
    const darkened = preview.has(DARK);
    expect(darkened !== preview.has(PALE), 'the preview uses one of the two').toBe(true);
    const withSheet: CadDocument = { ...doc, layouts: [layout], activeSpace: layout.id };
    const outputs = {
      plot: exportDocumentToPdf(doc, layout),
      publish: exportMultiLayoutPdf(withSheet, [layout.id]),
      exportAll: buildBatchPdfExport([{ doc: withSheet }], 'merged', {
        paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: true, includeLayers: false, pdfA: false,
        useDocLayoutSettings: true, includeAllLayouts: true,
      }).bytes,
    };
    for (const [way, bytes] of Object.entries(outputs)) {
      const inPdf = colours(pdfStrokes(bytes));
      expect(inPdf.has(DARK), `${way}: darkened like the preview`).toBe(darkened);
      expect(inPdf.has(PALE), `${way}: pale like the preview`).toBe(!darkened);
    }
  });

  it('an explicit choice is kept in every PDF', () => {
    const doc = plate(PALE);
    for (const on of [true, false]) {
      const layout = sheet('A3', 'landscape', 0, { autoDarkenLightColors: on });
      const withSheet: CadDocument = { ...doc, layouts: [layout], activeSpace: layout.id };
      for (const bytes of [exportDocumentToPdf(doc, layout), exportMultiLayoutPdf(withSheet, [layout.id])]) {
        expect(colours(pdfStrokes(bytes)).has(on ? DARK : PALE)).toBe(true);
      }
    }
  });
});
