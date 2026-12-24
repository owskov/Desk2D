import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type LayoutConfig } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { applyOwnTitleBlockDefault, sheetHasOwnTitleArea, titleBlockLabels, titleBlockZoneMm } from '@core/paperSheet';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildBatchPdfExport, exportDocumentToPdf, exportMultiLayoutPdf, type BatchPdfConfig } from './index';

// pdf-titelblok-dobbelt: Desk2D's own title block must never be printed on top of the customer's.

const pdfText = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

function sheet(doc: CadDocument, over: Partial<LayoutConfig>): LayoutConfig {
  return { ...doc.layouts[0], id: 'S1', name: 'FOLHA 1', viewports: [], paperEntities: [], showTitleBlock: true, ...over };
}

function text(doc: CadDocument, x: number, y: number, value: string): CadEntity {
  return { ...makeBaseProps(doc), type: 'text', position: { x, y }, text: value, height: 3, rotation: 0, align: 'left' } as CadEntity;
}

function rect(doc: CadDocument, x: number, y: number, w: number, h: number): CadEntity {
  return {
    ...makeBaseProps(doc), type: 'polyline', closed: true,
    vertices: [{ x, y, bulge: 0 }, { x: x + w, y, bulge: 0 }, { x: x + w, y: y + h, bulge: 0 }, { x, y: y + h, bulge: 0 }],
  } as CadEntity;
}

/** A customer sheet: their own title block (CARIMBO) in the lower right corner. */
function customerDoc(paperSize: LayoutConfig['paperSize'] = 'A4', orientation: LayoutConfig['orientation'] = 'portrait'): CadDocument {
  const doc = createBlankDocument('SF-2041_revA', 'mm');
  doc.entities = [rect(doc, 0, 0, 50, 30)];
  const w = orientation === 'portrait' ? 210 : 297;
  doc.layouts = [sheet(doc, {
    paperSize, orientation,
    paperEntities: [rect(doc, w - 110, 12, 100, 18), text(doc, w - 105, 20, 'CARIMBO REV B')],
  })];
  doc.activeSpace = 'S1';
  return doc;
}

describe('own title block on the sheet', () => {
  it('finds content in the title strip for A4 and A1, portrait and landscape', () => {
    for (const [paperSize, orientation, w] of [['A4', 'portrait', 210], ['A4', 'landscape', 297], ['A1', 'landscape', 841], ['A1', 'portrait', 594]] as const) {
      const doc = createBlankDocument('T', 'mm');
      expect(titleBlockZoneMm({ paperSize, orientation }).width).toBe(w - 20);
      const own = sheet(doc, { paperSize, orientation, paperEntities: [rect(doc, w - 110, 12, 100, 18)] });
      const top = sheet(doc, { paperSize, orientation, paperEntities: [text(doc, 20, 150, 'NOTE')] });
      const empty = sheet(doc, { paperSize, orientation });
      expect(sheetHasOwnTitleArea(doc, own)).toBe(true);
      expect(sheetHasOwnTitleArea(doc, top)).toBe(false);
      expect(sheetHasOwnTitleArea(doc, empty)).toBe(false);
      const layouts = [own, top, empty].map((l) => ({ ...l }));
      applyOwnTitleBlockDefault(doc, layouts);
      expect(layouts.map((l) => l.showTitleBlock)).toEqual([false, true, true]);
    }
  });

  it('an imported DXF sheet with its own title block starts without Desk2D’s; an empty sheet keeps it', () => {
    const dxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'LINE', 8, '0', 10, 300, 20, 12, 30, 0, 11, 410, 21, 12, 31, 0,
      0, 'TEXT', 8, '0', 10, 305, 20, 20, 40, 3, 1, 'CARIMBO',
      0, 'ENDBLK',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space0', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TEXT', 8, '0', 10, 20, 20, 250, 40, 3, 1, 'NOTE AT THE TOP',
      0, 'ENDBLK',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 50, 21, 0, 31, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const doc = parseDxf(dxf, 'customer.dxf');
    expect(doc.layouts).toHaveLength(2);
    expect(doc.layouts[0].showTitleBlock).toBe(false);
    expect(doc.layouts[1].showTitleBlock).toBe(true);
    // A blank drawing (model space and Desk2D's own default sheets) keeps today's default.
    expect(createBlankDocument('Blank', 'mm').layouts.every((l) => l.showTitleBlock)).toBe(true);
  });

  it('a choice saved by Desk2D is kept when the DXF is opened again', () => {
    const doc = customerDoc('A3', 'landscape');
    doc.layouts[0].showTitleBlock = true; // the user ticked it on purpose
    const reopened = parseDxf(writeDxf(doc), 'saved.dxf');
    expect(reopened.layouts.find((l) => l.name === 'FOLHA 1')?.showTitleBlock).toBe(true);
  });
});

describe('title block labels in the app language', () => {
  it('prints the labels on the PDF in Danish, German and Chinese, and in English by default', async () => {
    await Promise.all([loadAppLanguage('de'), loadAppLanguage('zh')]);
    const doc = createBlankDocument('Bracket', 'mm');
    const layout = { ...doc.layouts[0], showTitleBlock: true };
    const da = pdfText(exportDocumentToPdf(doc, layout, { lang: 'da' }));
    expect(da).toContain('(TEGNINGSTITEL)');
    expect(da).toContain('(DATO)');
    expect(da).not.toContain('(DRAWING TITLE)');
    expect(pdfText(exportDocumentToPdf(doc, layout, { lang: 'de' }))).toContain('(ZEICHNUNGSTITEL)');
    const en = pdfText(exportDocumentToPdf(doc, layout));
    expect(en).toContain('(DRAWING TITLE)');
    expect(titleBlockLabels('zh').title).toBe('图纸名称');
    expect(titleBlockLabels('da').footer('Ark 1', 1, 2)).toBe('Lavet med Desk2D - Ark 1 - Side 1/2');
  });
});

describe('PDF of a sheet with its own title block', () => {
  it('Plot, Publish and batch print no Desk2D title block on the customer sheet', () => {
    const src = customerDoc();
    // Plot and Publish use the sheet's choice; the customer's own text is there once.
    const layout = { ...src.layouts[0], showTitleBlock: false };
    const plot = pdfText(exportDocumentToPdf(src, layout, { lang: 'pt' }));
    expect(plot).not.toMatch(/T\\315TULO DO DESENHO|DRAWING TITLE|Gerado pelo Desk2D/);
    expect(plot.split('CARIMBO REV B').length - 1).toBe(1);
    // Not even Desk2D's 10 mm frame crosses the customer's title block; a sheet without one keeps it.
    const frame = '28.346 28.346 538.583 785.197 re S';
    expect(plot).not.toContain(frame);
    const own = pdfText(exportDocumentToPdf(src, { ...layout, showTitleBlock: true }));
    expect(own).toContain(frame);
    const bare = pdfText(exportDocumentToPdf(src, { ...layout, paperEntities: [] }));
    expect(bare).toContain(frame);
    const pub = pdfText(exportMultiLayoutPdf({ ...src, layouts: [layout] }, ['S1'], { lang: 'pt' }));
    expect(pub).not.toMatch(/DRAWING TITLE|Gerado pelo Desk2D/);
  });

  it('batch "Include Title Block" off leaves Desk2D’s title block out; on keeps each sheet’s choice', () => {
    const plain = createBlankDocument('Plain', 'mm');
    plain.entities = [rect(plain, 0, 0, 40, 20)];
    const customer = customerDoc();
    customer.layouts[0].showTitleBlock = false;
    const cfg: BatchPdfConfig = {
      paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: true,
      includeLayers: false, pdfA: false, useDocLayoutSettings: false, includeAllLayouts: false,
    };
    const run = (c: BatchPdfConfig, docs: CadDocument[]) =>
      pdfText(buildBatchPdfExport(docs.map((d) => ({ doc: d })), 'merged', c).bytes);
    expect(run({ ...cfg, includeTitleBlock: false }, [plain])).not.toContain('(DRAWING TITLE)');
    expect(run(cfg, [plain])).toContain('(DRAWING TITLE)');
    expect(run(cfg, [customer])).not.toContain('(DRAWING TITLE)');
    expect(run({ ...cfg, lang: 'da' }, [plain])).toContain('(TEGNINGSTITEL)');
  });

  it('batch with shared settings keeps a sheet drawn on its own paper (no content cut off)', () => {
    const doc = createBlankDocument('Plate-P100', 'mm');
    doc.entities = [rect(doc, 0, 0, 120, 60)];
    doc.layouts = [sheet(doc, { name: 'Sheet A1', paperSize: 'A1', orientation: 'landscape', paperEntities: [text(doc, 20, 564, 'NOTA Sheet A1')] })];
    doc.activeSpace = 'S1';
    const cfg: BatchPdfConfig = {
      paperSize: 'A3', orientation: 'portrait', monochrome: false, includeTitleBlock: true,
      includeLayers: false, pdfA: false, useDocLayoutSettings: false, includeAllLayouts: false,
    };
    const pdf = pdfText(buildBatchPdfExport([{ doc }], 'merged', cfg).bytes);
    expect(pdf).toContain('(NOTA Sheet A1)');
    expect(pdf).toMatch(/\/MediaBox \[0 0 2383\.\d+ 1683\.\d+\]/); // A1 landscape, not A3 portrait
    // Model space and empty sheets still get the chosen paper.
    const blank = createBlankDocument('Washer', 'mm');
    blank.entities = [rect(blank, 0, 0, 40, 40)];
    expect(pdfText(buildBatchPdfExport([{ doc: blank }], 'merged', cfg).bytes)).toMatch(/\/MediaBox \[0 0 841\.\d+ 1190\.\d+\]/);
  });
});
