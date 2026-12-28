import { describe, expect, it } from 'vitest';
import { createBlankDocument, type LayoutConfig } from '../core/types';
import { defaultPublishLayouts, sheetPrintsBorder } from '../core/paperSheet';
import { pickPlotChoiceFields, sheetUpdateForPlot } from '../core/plotChoices';
import { parseDwg } from '../dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { BATCH_PDF_DEFAULTS, planBatchPdf } from './batchFileOps';

function drawing() {
  const doc = createBlankDocument('Plate');
  doc.entities = [{
    id: 'line', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    visible: true, p1: { x: 0, y: 0 }, p2: { x: 120, y: 60 },
  }];
  return doc;
}

const doc = drawing();
const stream = (l: LayoutConfig) => new TextDecoder('latin1').decode(exportDocumentToPdf(doc, l))
  .split('stream\n').find(s => s.includes(' l S'))!.split('endstream')[0];
const border = /^[^\n]*\[\] 0 d 1 w\n28\.3\d* 28\.3\d* [\d.]+ [\d.]+ re S\n/m;

describe('sheet border', () => {
  for (const showTitleBlock of [true, false]) {
    for (const scale of [0, 2]) {
      it('only removes the perimeter from the PDF, title ' + showTitleBlock + ', scale ' + scale, () => {
        const old = { ...doc.layouts[0], showTitleBlock, scale };
        const before = stream(old);
        expect(before).toMatch(border);
        expect(stream({ ...old, showSheetBorder: true })).toBe(before);
        expect(stream({ ...old, showSheetBorder: false })).toBe(before.replace(border, ''));
      });
    }
  }

  it('keeps the previous automatic rules for a custom title strip and full page', () => {
    const sheet = { ...doc.layouts[0], showTitleBlock: false, paperEntities: doc.entities };
    expect(sheetPrintsBorder(doc, sheet)).toBe(false);
    expect(sheetPrintsBorder(doc, { ...sheet, showSheetBorder: true })).toBe(true);
    expect(sheetPrintsBorder(doc, { ...sheet, showSheetBorder: true, pageMargin: 'full' })).toBe(false);
  });

  it('retains the choice per sheet in the PDF dialog and saved drawing', () => {
    const d = drawing();
    const sheet = { ...d.layouts[1], showSheetBorder: false };
    expect(sheetUpdateForPlot(sheet, d.layouts[1])).toBe(sheet);
    expect(pickPlotChoiceFields(sheet).showSheetBorder).toBe(false);
    d.layouts[1] = sheet;
    const back = deserializeProject(serializeProject(d));
    expect(back.layouts.map(l => l.showSheetBorder)).toEqual([undefined, false]);
    expect(defaultPublishLayouts(back.layouts).map(l => l.id)).toEqual([sheet.id]);
    const bad = JSON.parse(serializeProject(d));
    bad.document.layouts[1].showSheetBorder = 'false';
    expect(() => deserializeProject(JSON.stringify(bad))).toThrow(/layouts/);
  });

  it('restores a borderless sheet from DWG with the title block and scale intact', async () => {
    const d = drawing();
    Object.assign(d.layouts[0], { name: 'Plate', showSheetBorder: false, showTitleBlock: true, scale: 2 });
    const back = (await parseDwg(serializeDrawingDwg(d).bytes, 'Plate.dwg')).doc;
    expect(back.layouts[0]).toMatchObject({ showSheetBorder: false, showTitleBlock: true, scale: 2 });
  }, 30000);

  it('keeps the sheet number independent of the frame through save and PDF export', () => {
    const d = drawing();
    Object.assign(d.layouts[0], { showTitleBlock: true, showSheetBorder: false, sheetFraction: true });
    const saved = serializeProject(d);
    const sheet = deserializeProject(saved).layouts[0];
    expect(sheet).toMatchObject({ showSheetBorder: false, sheetFraction: true });
    const pdf = (layout: LayoutConfig) => new TextDecoder().decode(exportDocumentToPdf(d, layout));
    expect(pdf(sheet)).toContain('SHEET 1/2');
    expect(pdf({ ...sheet, showSheetBorder: true })).toContain('SHEET 1/2');
    expect(pdf({ ...sheet, showTitleBlock: false })).not.toContain('SHEET 1/2');
    expect(pdf({ ...sheet, sheetFraction: false })).not.toContain('SHEET 1/2');
    for (const key of ['showSheetBorder', 'sheetFraction']) {
      const bad = JSON.parse(saved);
      bad.document.layouts[0][key] = 'false';
      expect(() => deserializeProject(JSON.stringify(bad))).toThrow(/layouts/);
    }
  });

  it('does not suppress the independent viewport frame', () => {
    const vp = { id: 'v', x: 25, y: 30, width: 180, height: 100, camera: { x: 60, y: 30, zoom: 1 }, scale: 1, locked: false, frozenLayers: [], plotBorder: true };
    const sheet = { ...doc.layouts[0], showSheetBorder: false, viewports: [vp] };
    expect(stream(sheet)).toMatch(/0\.55 0\.58 0\.62 RG \[\] 0 d 0\.35 w/);
    expect(stream(sheet)).not.toMatch(border);
  });

  it('can omit borders across drawings without overriding a sheet that already omits it', () => {
    const d = drawing();
    const plan = (includeSheetBorder: boolean) => planBatchPdf([{ doc: d }], { ...BATCH_PDF_DEFAULTS, includeSheetBorder }).pages[0].layout;
    expect(plan(false).showSheetBorder).toBe(false);
    d.layouts[1].showSheetBorder = false;
    expect(plan(true).id).toBe(d.layouts[1].id);
    expect(plan(true).showSheetBorder).toBe(false);
  });
});
