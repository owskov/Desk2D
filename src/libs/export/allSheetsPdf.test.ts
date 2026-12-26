import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createDefaultLayouts,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PaperSizeName,
  mixedMonochromeText,
  sheetsPrintNothingText,
  untouchedSheetsLeftOutText,
} from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { isPristineDefaultLayout, paperLayoutsForPublishing } from '@core/paperSheet';
import { PlotChoiceMemory } from '@core/plotChoices';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { BATCH_PDF_DEFAULTS, batchPdfPageCount, batchPdfSheetCount, buildBatchPdfExport, planBatchPdf, type BatchPdfConfig, type BatchTabSource } from './batchFileOps';

// pdf-alle-ark-01: Export All as PDF, with the dialog's defaults (nothing ticked), prints every sheet the user set up,
// each on its own paper and orientation. Untouched default sheets are left out, and the dialog's page count is the
// PDF's. The facit is written first; the pages are measured in the PDF in millimetres.

const PT_PER_MM = 72 / 25.4;
type Sheet = [PaperSizeName, LayoutConfig['orientation']];

/** Every page of a PDF as [width, height] in mm, in page order. */
function pagesMm(bytes: Uint8Array): Array<[number, number]> {
  const raw = new TextDecoder('latin1').decode(bytes);
  return [...raw.matchAll(/\/Type\s*\/Page\b[^s][\s\S]*?\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)]
    .map((m) => [Math.round((Number(m[1]) / PT_PER_MM) * 10) / 10, Math.round((Number(m[2]) / PT_PER_MM) * 10) / 10]);
}

function rect(doc: CadDocument, x: number, y: number, w: number, h: number): CadEntity {
  return {
    ...makeBaseProps(doc), type: 'polyline', closed: true,
    vertices: [{ x, y, bulge: 0 }, { x: x + w, y, bulge: 0 }, { x: x + w, y: y + h, bulge: 0 }, { x, y: y + h, bulge: 0 }],
  } as CadEntity;
}

/** A drawing with a part and the given sheets, set up by the user (own names, no paper content). */
function drawing(name: string, sheets: Sheet[], opts: { viewportOnFirst?: boolean; untouchedLayout2?: boolean } = {}): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.entities = [rect(doc, 0, 0, 120, 60)];
  const base = createDefaultLayouts('mm')[0];
  doc.layouts = sheets.map(([paperSize, orientation], i) => ({
    ...base,
    id: `S${i + 1}`,
    name: `${name} sheet ${i + 1}`,
    paperSize,
    orientation,
    viewports: i === 0 && opts.viewportOnFirst
      ? [{ id: 'vp1', x: 20, y: 40, width: 200, height: 150, camera: { x: 60, y: 30, zoom: 1 }, scale: 0, locked: false, frozenLayers: [] }]
      : [],
    paperEntities: [],
  }));
  if (opts.untouchedLayout2) doc.layouts.push(createDefaultLayouts('mm')[1]);
  doc.activeSpace = doc.layouts[0]?.id ?? 'model';
  return doc;
}

function modelOnly(name: string): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.entities = [rect(doc, 0, 0, 80, 40)];
  doc.layouts = [];
  doc.activeSpace = 'model';
  return doc;
}

function newDrawing(name: string): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.entities = [rect(doc, 0, 0, 80, 40)];
  return doc;
}

const CFG: BatchPdfConfig = { ...BATCH_PDF_DEFAULTS };
const exportPages = (docs: CadDocument[], cfg: BatchPdfConfig = CFG) =>
  pagesMm(buildBatchPdfExport(docs.map((doc) => ({ doc })), 'merged', cfg).bytes);
const dialogCount = (docs: CadDocument[], cfg: BatchPdfConfig = CFG) =>
  batchPdfPageCount(docs.map((doc) => ({ doc })) as BatchTabSource[], cfg);

const T5: Sheet[] = [['A4', 'portrait'], ['A3', 'landscape'], ['Letter', 'portrait'], ['ANSI B', 'landscape'], ['ArchD', 'landscape']];
const T5_MM: Array<[number, number]> = [[210, 297], [420, 297], [215.9, 279.4], [431.8, 279.4], [914.4, 609.6]];

describe('Export All as PDF with the defaults (facit, measured in mm)', () => {
  const cases: Array<{ id: string; doc: () => CadDocument; pages: Array<[number, number]> }> = [
    { id: 'T0 model only (no sheets)', doc: () => modelOnly('T0'), pages: [[420, 297]] },
    { id: 'T0n new drawing, 2 untouched default sheets', doc: () => newDrawing('T0n'), pages: [[420, 297]] },
    { id: 'T1 one sheet A4 portrait', doc: () => drawing('T1', [['A4', 'portrait']]), pages: [[210, 297]] },
    { id: 'T2 two sheets A3 landscape + A4 portrait (K4)', doc: () => drawing('T2', [['A3', 'landscape'], ['A4', 'portrait']], { viewportOnFirst: true }), pages: [[420, 297], [210, 297]] },
    { id: 'T2u two own sheets + untouched Layout 2', doc: () => drawing('T2u', [['A3', 'landscape'], ['A4', 'portrait']], { untouchedLayout2: true }), pages: [[420, 297], [210, 297]] },
    { id: 'T5 five sheets, A4/A3/inch, portrait and landscape', doc: () => drawing('T5', T5), pages: T5_MM },
  ];
  for (const c of cases) {
    it(c.id, () => {
      const doc = c.doc();
      expect(exportPages([doc])).toEqual(c.pages);
      expect(dialogCount([doc]), 'page count in the dialog').toBe(c.pages.length);
    });
  }

  it('DXF with its own sheets, saved and opened again', () => {
    const doc = parseDxf(writeDxf(drawing('T2', [['A3', 'landscape'], ['A4', 'portrait']], { viewportOnFirst: true })), 'T2.dxf');
    expect(exportPages([doc])).toEqual([[420, 297], [210, 297]]);
    expect(dialogCount([doc])).toBe(2);
  });

  it('DWG with its own sheets, saved and opened again', async () => {
    const doc = (await parseDwg(serializeDrawingDwg(drawing('T5', T5)).bytes, 'T5.dwg')).doc;
    expect(exportPages([doc])).toEqual(T5_MM);
    expect(dialogCount([doc])).toBe(5);
  });

  it('all of them in one PDF: 9 pages in order, and the dialog says 9', () => {
    const docs = [modelOnly('T0'), drawing('T1', [['A4', 'portrait']]), drawing('T2', [['A3', 'landscape'], ['A4', 'portrait']]), drawing('T5', T5)];
    const pages = exportPages(docs);
    expect(pages).toEqual([[420, 297], [210, 297], [420, 297], [210, 297], ...T5_MM]);
    expect(dialogCount(docs)).toBe(9);
  });
});

describe('a new drawing: Layout 1 and Layout 2 print the same way (ark-sorthvid-standard)', () => {
  it('both default sheets are in colour, and both are still untouched', () => {
    const [l1, l2] = createDefaultLayouts('mm');
    expect([l1.monochrome, l2.monochrome]).toEqual([false, false]);
    expect([isPristineDefaultLayout(l1), isPristineDefaultLayout(l2)]).toEqual([true, true]);
    const [i1, i2] = createDefaultLayouts('in');
    expect([i1.monochrome, i2.monochrome]).toEqual([false, false]);
  });

  it('a saved drawing keeps its Layout 2 in black and white, and that sheet is still Desk2D’s untouched default', () => {
    const doc = newDrawing('Old');
    doc.layouts[1] = { ...doc.layouts[1], monochrome: true };
    const back = parseDxf(writeDxf(doc), 'Old.dxf');
    expect(back.layouts.map((l) => l.monochrome)).toEqual([false, true]);
    expect(isPristineDefaultLayout(back.layouts[1])).toBe(true);
  });
});

describe('what the dialog says before the export is what the PDF gets', () => {
  it('keeps the existing multi-sheet titles while file names and bookmarks follow renames', () => {
    const doc = drawing('Plan', [['A3', 'landscape'], ['A4', 'portrait']]);
    Object.assign(doc.layouts[0], { name: 'North', title: '' });
    Object.assign(doc.layouts[1], { name: 'South', title: 'Elevation' });
    for (const name of ['Detail', 'North', 'Detail']) {
      doc.layouts[0].name = name;
      expect(planBatchPdf([{ doc }], CFG).pages.map((p) => [p.baseName, p.layout.title]))
        .toEqual([['Plan_' + name, 'Plan — ' + name], ['Plan_South', 'Elevation']]);
      const pdf = new TextDecoder('latin1').decode(buildBatchPdfExport([{ doc }], 'merged', CFG).bytes);
      const pages = [...pdf.matchAll(/(\d+) 0 obj\n<< \/Type \/Page /g)].map((m) => m[1]);
      expect(pdf).toContain('/Outlines ');
      expect([...pdf.matchAll(/\/Title \(([^)]+)\).*?\/Dest \[(\d+) 0 R \/Fit\]/g)].map((m) => [m[1], m[2]]))
        .toEqual([[name, pages[0]], ['South', pages[1]]]);
      const zip = new TextDecoder('latin1').decode(buildBatchPdfExport([{ doc }], 'zip', CFG).bytes);
      expect(zip).toContain('Plan_' + name + '.pdf');
    }
  });

  it('uses the drawing name for a single sheet without its own title in Export All', () => {
    const doc = drawing('Montage', [['A3', 'landscape']]);
    Object.assign(doc.layouts[0], { name: 'Plan', title: '' });
    expect(planBatchPdf([{ doc }], CFG).pages[0].layout.title).toBe('Montage');
  });

  it('escapes bookmark names and follows the selected page order', () => {
    const doc = drawing('Plan', [['A3', 'landscape'], ['A4', 'portrait']]);
    doc.layouts[0].name = 'Øst';
    doc.layouts[1].name = 'Detail (B)';
    const pdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc, ['S2', 'S1']));
    const names = [...pdf.matchAll(/\/Title (.*?) \/Parent/g)].map((m) => m[1]);
    expect(names).toEqual(['(Detail \\(B\\))', '<FEFF00D800730074>']);
  });

  it('counts the untouched default sheets that are left out, per drawing and in total', () => {
    const docs = [newDrawing('A'), drawing('B', [['A3', 'landscape'], ['A4', 'portrait']], { untouchedLayout2: true }), modelOnly('C')];
    const plan = planBatchPdf(docs.map((doc) => ({ doc })), CFG);
    expect(plan.pages.map((p) => p.baseName)).toEqual(['A', 'B_B sheet 1', 'B_B sheet 2', 'C']);
    expect(plan.untouchedLeftOut).toBe(2);
    expect(plan.emptyLeftOut).toEqual([]);
    // Only the sheet the user is on: nothing is "left out" by the rule then.
    expect(planBatchPdf(docs.map((doc) => ({ doc })), { ...CFG, includeAllLayouts: false }).untouchedLeftOut).toBe(0);
  });

  it('the line of each drawing counts the sheets it prints, not its untouched default sheets', () => {
    expect(batchPdfSheetCount(newDrawing('A'), true)).toBe(1);
    expect(batchPdfSheetCount(drawing('B', [['A3', 'landscape'], ['A4', 'portrait']], { untouchedLayout2: true }), true)).toBe(2);
    expect(batchPdfSheetCount(drawing('T5', T5), true)).toBe(5);
    expect(batchPdfSheetCount(drawing('T5', T5), false)).toBe(1);
    expect(batchPdfSheetCount(modelOnly('C'), true)).toBe(1);
  });

  it('a sheet that prints nothing is left out and named, and the count follows', () => {
    const doc = drawing('D', [['A3', 'landscape'], ['A4', 'portrait']]);
    doc.layers = doc.layers.map((l) => (l.name === '0' ? { ...l, printable: false } : l));
    doc.layouts[1].paperEntities = [rect(doc, 20, 20, 50, 30)];
    doc.layouts[1].paperEntities[0].layer = 'TEXT';
    const plan = planBatchPdf([{ doc }], CFG);
    expect(plan.emptyLeftOut).toEqual(['D_D sheet 1']);
    expect(plan.pages).toHaveLength(1);
    expect(dialogCount([doc])).toBe(1);
    expect(exportPages([doc])).toEqual([[210, 297]]);
  });

  it('says when some pages print in black and white and others in colour', () => {
    const doc = drawing('M', [['A3', 'landscape'], ['A4', 'portrait']]);
    doc.layouts[1].monochrome = true;
    expect(planBatchPdf([{ doc }], { ...CFG, useDocLayoutSettings: true }).mixedMonochromePages).toBe(1);
    // One setting for all pages (the default): nothing to say.
    expect(planBatchPdf([{ doc }], CFG).mixedMonochromePages).toBe(0);
    expect(planBatchPdf([{ doc }], { ...CFG, monochrome: true }).mixedMonochromePages).toBe(0);
    // A new drawing's two sheets print the same way.
    const fresh = newDrawing('N');
    fresh.layouts[0].paperEntities = [rect(fresh, 20, 40, 50, 30)];
    fresh.layouts[1].paperEntities = [rect(fresh, 20, 40, 50, 30)];
    expect(planBatchPdf([{ doc: fresh }], { ...CFG, useDocLayoutSettings: true }).mixedMonochromePages).toBe(0);
  });

  it('a sheet wins over PDF memory after Undo, Cancel and sheet name reuse', () => {
    const doc = drawing('Plan', [['A3', 'landscape']]);
    doc.layouts[0].scale = 1;
    const source: BatchTabSource = { doc, modelOutput: { paperSize: 'A4', scale: 2 } };
    const config = { ...CFG, useDocLayoutSettings: true };
    expect(planBatchPdf([source], config).pages[0].layout.scale).toBe(1);
    expect(pagesMm(buildBatchPdfExport([source], 'merged', config).bytes)).toEqual([[420, 297]]);
  });

  it('a drawing without sheets keeps only the last completed PDF for batch output', () => {
    const memory = new PlotChoiceMemory();
    const doc = modelOnly('Plate K3');
    const tab = { tabId: 't1', fileName: 'Plate K3.dxf' };
    const sheet = paperLayoutsForPublishing(doc)[0];
    memory.setModelOutput(tab, { ...sheet, paperSize: 'A4', orientation: 'portrait', scale: 50 });
    memory.remember(tab, sheet, { fields: { paperSize: 'A3', scale: 2 }, scaleText: '1:2' });
    const source: BatchTabSource = { doc, modelOutput: memory.modelOutput(tab) };
    expect(pagesMm(buildBatchPdfExport([source], 'merged', CFG).bytes)).toEqual([[210, 297]]);
    // Another drawing without that memory gets the chosen paper.
    expect(exportPages([modelOnly('Other')])).toEqual([[420, 297]]);
  });
});

describe('the dialog lines in every UI language', () => {
  it('are translated, with the numbers and names filled in', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) await loadAppLanguage(lang);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const lines = [
        untouchedSheetsLeftOutText(1, lang), untouchedSheetsLeftOutText(3, lang), sheetsPrintNothingText(['A_Sheet 1'], lang),
        mixedMonochromeText(1, 2, 'batch', lang), mixedMonochromeText(1, 2, 'publish', lang),
      ];
      for (const line of lines) expect(line, `${lang}: ${line}`).not.toMatch(/\{\w+\}/);
      if (lang !== 'en') {
        expect(lines[0], lang).not.toBe(untouchedSheetsLeftOutText(1, 'en'));
        expect(lines[3], lang).not.toBe(mixedMonochromeText(1, 2, 'batch', 'en'));
      }
      expect(lines[1]).toContain('3');
      expect(lines[2]).toContain('A_Sheet 1');
    }
    expect(untouchedSheetsLeftOutText(2, 'da')).toBe('2 urørte standardark udelades: der er intet tegnet eller sat op på dem, så de ville kun udskrive modellen igen.');
  });
});
