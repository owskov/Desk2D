import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  documentBBox,
  entityBBox,
  entityDistanceToPoint,
  entityMatchesBox,
  makeBaseProps,
  pickBestEntity,
  type CadDocument,
  type LayoutConfig,
  type LineEntity,
  type MTextEntity,
  type TextEntity,
} from '@core/index';
import { ARIAL_CAP_EM, HELVETICA_CAP_EM } from '@core/textMetrics';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { parseDwg } from '@dwg/reader';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';

const PT_PER_MM = 72 / 25.4;

/** Parse PDF text runs (`/<font> <pt> Tf ... (<text>) Tj`) and return cap heights in mm. */
function pdfTextCapHeightsMm(bytes: Uint8Array): Array<{ text: string; capMm: number; fontPt: number }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out: Array<{ text: string; capMm: number; fontPt: number }> = [];
  for (const stream of streams) {
    if (!/\bTj\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fontPt = 0;
    let prevTok = '';
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === 'Tf' && i >= 1) {
        const pt = Number(toks[i - 1]);
        if (Number.isFinite(pt)) fontPt = pt;
      } else if (t === 'Tj' && prevTok.startsWith('(') && prevTok.endsWith(')')) {
        const text = prevTok.slice(1, -1).replace(/\\([()\\])/g, '$1');
        out.push({ text, fontPt, capMm: (fontPt * HELVETICA_CAP_EM) / PT_PER_MM });
      }
      prevTok = t;
    }
  }
  return out;
}

function makeAnnotativeDoc(units: CadDocument['settings']['units'] = 'mm', annotativeScale = 10): {
  doc: CadDocument;
  servant: TextEntity;
  note1: MTextEntity;
  richNote: MTextEntity;
  plain: TextEntity;
  paperText: TextEntity;
} {
  const doc = createBlankDocument('AnnoDoc', units);
  doc.settings.annotativeScale = annotativeScale;
  const base = makeBaseProps(doc);
  const refLine: LineEntity = {
    ...base,
    id: 'ref-line',
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: 1000, y: 0 },
  };
  const servant: TextEntity = {
    ...base,
    id: 'txt-servant',
    type: 'text',
    position: { x: 50, y: 100 },
    text: 'Servant',
    height: 25,
    rotation: 0,
    align: 'left',
    annotative: true,
  };
  const note1: MTextEntity = {
    ...base,
    id: 'mtxt-note1',
    type: 'mtext',
    position: { x: 50, y: 650 },
    text: 'Note1',
    height: 25,
    width: 60,
    rotation: 0,
    lineSpacing: 1.35,
    annotative: true,
  };
  const richNote: MTextEntity = {
    ...base,
    id: 'mtxt-rich',
    type: 'mtext',
    position: { x: 50, y: 1200 },
    text: 'Title {\\H50;Big}\\P\\H2x;Rel',
    height: 25,
    width: 80,
    rotation: 0,
    lineSpacing: 1.35,
    annotative: true,
  };
  const plain: TextEntity = {
    ...base,
    id: 'txt-plain',
    type: 'text',
    position: { x: 50, y: -100 },
    text: 'Plain',
    height: 25,
    rotation: 0,
    align: 'left',
    annotative: false,
  };
  const paperText: TextEntity = {
    ...base,
    id: 'txt-paper',
    type: 'text',
    position: { x: 20, y: 20 },
    text: 'SheetLabel',
    height: 5,
    rotation: 0,
    align: 'left',
    annotative: true,
  };
  doc.entities = [refLine, servant, note1, richNote, plain];
  doc.layouts = [
    {
      id: 'L1',
      name: 'A3 Sheet',
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 10,
      monochrome: false,
      showTitleBlock: false,
      title: 'ANNODOC',
      author: '',
      drawingNumber: '',
      revision: '',
      paperEntities: [paperText],
    },
  ];
  return { doc, servant, note1, richNote, plain, paperText };
}

describe('annotativ-pdf-stoerrelse: annotative text size parity across PDF, SVG, DXF, DWG and hit-testing', () => {
  it('uses the effective annotative size for entityBBox, documentBBox (Zoom Extents), hit-test and box selection', () => {
    const { doc, servant, note1, plain } = makeAnnotativeDoc('mm', 10);

    // TEXT height = 25 * 10 = 250 mm
    const bbText = entityBBox(servant, doc);
    expect(bbText.maxY - bbText.minY).toBeGreaterThan(240);
    expect(bbText.maxY - bbText.minY).toBeLessThan(380);

    // MTEXT height = 25 * 10 = 250 mm
    const bbMText = entityBBox(note1, doc);
    expect(bbMText.maxY - bbMText.minY).toBeGreaterThan(240);

    // Non-annotative TEXT stays 25 mm
    const bbPlain = entityBBox(plain, doc);
    expect(bbPlain.maxY - bbPlain.minY).toBeLessThan(45);

    // Document extents include full 250 mm height
    const docBb = documentBBox(doc);
    expect(docBb.maxY).toBeGreaterThan(1190);

    // Click right on the upper half of the enlarged "Servant" letters (y = 100 + 180 = 280)
    const hitPoint = { x: 250, y: 280 };
    expect(entityDistanceToPoint(servant, hitPoint, doc)).toBe(0);
    expect(pickBestEntity(doc, hitPoint, 5)?.id).toBe('txt-servant');

    // Crossing box touching only the upper half of the enlarged letters hits Servant
    expect(entityMatchesBox(servant, { minX: 180, minY: 250, maxX: 300, maxY: 310 }, true, doc)).toBe(true);
    // Crossing box touching lower part of enlarged MTEXT (y = 650 - 200 = 450) hits Note1
    expect(entityMatchesBox(note1, { minX: 100, minY: 430, maxX: 220, maxY: 490 }, true, doc)).toBe(true);
    // Paper-space text with annotative: true stays 5 mm (never 50 mm!)
    const paperText = doc.layouts[0].paperEntities![0] as TextEntity;
    const bbPaper = entityBBox(paperText, doc, 0, true, true);
    expect(bbPaper.maxY - bbPaper.minY).toBeLessThan(10);
  });

  it('exports annotative TEXT, MTEXT and rich MTEXT at their shown height in PDF while keeping paper-space text unscaled', () => {
    const { doc } = makeAnnotativeDoc('mm', 10);
    const layout: LayoutConfig = doc.layouts[0];
    const pdf = exportDocumentToPdf(doc, layout);
    const runs = pdfTextCapHeightsMm(pdf);

    const find = (needle: string) => runs.find((r) => r.text.includes(needle));
    // 25 * 10 / 10 = 25.0 mm on paper
    expect(find('Servant')?.capMm).toBeCloseTo(25.0, 1);
    expect(find('Note1')?.capMm).toBeCloseTo(25.0, 1);
    // Rich MTEXT: Title = 25 mm, \H50;Big = 50 mm, \H2x;Rel = 50 mm
    expect(find('Title')?.capMm).toBeCloseTo(25.0, 1);
    expect(find('Big')?.capMm).toBeCloseTo(50.0, 1);
    expect(find('Rel')?.capMm).toBeCloseTo(50.0, 1);
    // Non-annotative Plain: 25 / 10 = 2.5 mm on paper
    expect(find('Plain')?.capMm).toBeCloseTo(2.5, 1);
    // Paper-space text with annotative: true MUST NOT be enlarged by model annotativeScale -> stays 5.0 mm!
    expect(find('SheetLabel')?.capMm).toBeCloseTo(5.0, 1);
  });

  it('exports annotative TEXT, MTEXT and rich MTEXT at their shown height in SVG', () => {
    const { doc } = makeAnnotativeDoc('mm', 10);
    const svg = exportDocumentToSvg(doc, { theme: 'light' });

    const fontSizeFor = (word: string): number => {
      const m = new RegExp(`font-size="([\\d.]+)"[^>]*>(?:<tspan[^>]*>)*[^<]*${word}`).exec(svg);
      return m ? Number(m[1]) : NaN;
    };
    expect(fontSizeFor('Servant') * ARIAL_CAP_EM).toBeCloseTo(250, 0);
    expect(fontSizeFor('Note1') * ARIAL_CAP_EM).toBeCloseTo(250, 0);
    expect(fontSizeFor('Plain') * ARIAL_CAP_EM).toBeCloseTo(25, 0);
    expect(fontSizeFor('Big') * ARIAL_CAP_EM).toBeCloseTo(500, 0);
  });

  it('exports annotative TEXT/MTEXT at shown height in DXF, keeps paper text unscaled, and does not double-scale on reopen', () => {
    const { doc } = makeAnnotativeDoc('mm', 10);
    const dxf = writeDxf(doc);
    const reopened = parseDxf(dxf);

    const servant = reopened.entities.find((e) => e.type === 'text' && e.text === 'Servant') as TextEntity | undefined;
    const note1 = reopened.entities.find((e) => e.type === 'mtext' && e.text.includes('Note1')) as MTextEntity | undefined;
    const rich = reopened.entities.find((e) => e.type === 'mtext' && e.text.includes('Title')) as MTextEntity | undefined;
    const plain = reopened.entities.find((e) => e.type === 'text' && e.text === 'Plain') as TextEntity | undefined;
    const paper = reopened.layouts.flatMap((l) => l.paperEntities ?? []).find((e) => e.type === 'text' && e.text === 'SheetLabel') as TextEntity | undefined;

    expect(servant?.height).toBeCloseTo(250, 3);
    expect(servant?.annotative).toBeFalsy();
    expect(note1?.height).toBeCloseTo(250, 3);
    expect(note1?.width).toBeCloseTo(600, 3);
    expect(rich?.height).toBeCloseTo(250, 3);
    expect(rich?.text).toContain('\\H500;');
    expect(plain?.height).toBeCloseTo(25, 3);
    expect(paper?.height).toBeCloseTo(5, 3);

    // Re-exporting the reopened DXF to PDF keeps 25.0 mm (never 250 mm!)
    const pdfAfter = exportDocumentToPdf(reopened, { ...doc.layouts[0], paperEntities: [] });
    const runs = pdfTextCapHeightsMm(pdfAfter);
    expect(runs.find((r) => r.text.includes('Servant'))?.capMm).toBeCloseTo(25.0, 1);
  });

  it('exports annotative TEXT/MTEXT at shown height in R2000 DWG, keeps paper text unscaled, and does not double-scale on reopen', async () => {
    const { doc } = makeAnnotativeDoc('mm', 10);
    const dwgBytes = writeDwgR2000(doc);
    const { doc: reopened } = await parseDwg(dwgBytes, 'AnnoDoc.dwg');

    const servant = reopened.entities.find((e) => e.type === 'text' && e.text === 'Servant') as TextEntity | undefined;
    const note1 = reopened.entities.find((e) => e.type === 'mtext' && e.text.includes('Note1')) as MTextEntity | undefined;
    const rich = reopened.entities.find((e) => e.type === 'mtext' && e.text.includes('Title')) as MTextEntity | undefined;
    const plain = reopened.entities.find((e) => e.type === 'text' && e.text === 'Plain') as TextEntity | undefined;
    const paper = reopened.layouts.flatMap((l) => l.paperEntities ?? []).find((e) => e.type === 'text' && e.text === 'SheetLabel') as TextEntity | undefined;

    expect(servant?.height).toBeCloseTo(250, 2);
    expect(servant?.annotative).toBeFalsy();
    expect(note1?.height).toBeCloseTo(250, 2);
    expect(rich?.height).toBeCloseTo(250, 2);
    expect(rich?.text).toContain('\\H500;');
    expect(plain?.height).toBeCloseTo(25, 2);
    expect(paper?.height).toBeCloseTo(5, 2);
  });

  it('does not double-scale on .f2d save and reopen', () => {
    const { doc } = makeAnnotativeDoc('mm', 10);
    const reopened = deserializeProject(serializeProject(doc));
    const servant = reopened.entities.find((e) => e.type === 'text' && e.text === 'Servant') as TextEntity;
    expect(servant.height).toBe(25);
    expect(servant.annotative).toBe(true);
    expect(reopened.settings.annotativeScale).toBe(10);
    const runs = pdfTextCapHeightsMm(exportDocumentToPdf(reopened, reopened.layouts[0]));
    expect(runs.find((r) => r.text.includes('Servant'))?.capMm).toBeCloseTo(25.0, 1);
  });

  it.each([
    ['mm', 1, 10, 5, 50],
    ['mm', 10, 50, 2.5, 12.5],
    ['cm', 10, 10, 1, 10],
    ['m', 100, 10, 0.05, 5],
    ['in', 10, 10, 0.5, 12.7],
  ] as const)('scales annotative text accurately in PDF for units=%s, plot 1:%d, CANNOSCALE 1:%d', (units, plotScale, annoScale, height, expectedCapMm) => {
    const doc = createBlankDocument('UnitAnno', units);
    doc.settings.annotativeScale = annoScale;
    const base = makeBaseProps(doc);
    doc.entities = [
      { ...base, id: 't1', type: 'text', position: { x: 0, y: 0 }, text: 'UnitText', height, rotation: 0, align: 'left', annotative: true } as TextEntity,
    ];
    const layout: LayoutConfig = {
      id: 'L1', name: 'S1', paperSize: 'A3', orientation: 'landscape', scale: plotScale,
      monochrome: false, showTitleBlock: false, title: 'U', author: '', drawingNumber: '', revision: '',
    };
    const runs = pdfTextCapHeightsMm(exportDocumentToPdf(doc, layout));
    expect(runs.find((r) => r.text.includes('UnitText'))?.capMm).toBeCloseTo(expectedCapMm, 1);
  });

  it('produces identical PDF bytes for drawings without annotative text regardless of annotativeScale', () => {
    const doc1 = createBlankDocument('PlainOnly', 'mm');
    doc1.settings.annotativeScale = 1;
    const base = makeBaseProps(doc1);
    doc1.entities = [
      { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as LineEntity,
      { ...base, id: 't1', type: 'text', position: { x: 10, y: 10 }, text: 'Plain', height: 5, rotation: 0, align: 'left' } as TextEntity,
    ];
    const doc10: CadDocument = { ...doc1, settings: { ...doc1.settings, annotativeScale: 10 } };
    const layout: LayoutConfig = {
      id: 'L1', name: 'S1', paperSize: 'A4', orientation: 'landscape', scale: 1,
      monochrome: false, showTitleBlock: false, title: 'P', author: '', drawingNumber: '', revision: '',
    };
    const a = exportDocumentToPdf(doc1, layout);
    const b = exportDocumentToPdf(doc10, layout);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
