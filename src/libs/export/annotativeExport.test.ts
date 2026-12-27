import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createWBlockDocument,
  documentBBox,
  entityBBox,
  entityDistanceToPoint,
  entityMatchesBox,
  makeBaseProps,
  pickBestEntity,
  type CadDocument,
  type InsertEntity,
  type LayoutConfig,
  type LineEntity,
  type MTextEntity,
  type TextEntity,
} from '@core/index';
import { ARIAL_CAP_EM, HELVETICA_CAP_EM } from '@core/textMetrics';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { writeDwg } from '@dwg/writer';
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
    expect(a).toEqual(b);
  });
});

function makeAnnotativeBlocksDoc(): {
  doc: CadDocument;
  sheetOnlyInsert: InsertEntity;
  sheetNestedOuterInsert: InsertEntity;
} {
  const doc = createBlankDocument('AnnoBlocksDoc', 'mm');
  doc.settings.annotativeScale = 50;
  const base = makeBaseProps(doc);

  const mkText = (id: string, text: string, x: number, y: number, height = 3.5): TextEntity => ({
    ...base,
    id,
    type: 'text',
    position: { x, y },
    text,
    height,
    rotation: 0,
    align: 'left',
    annotative: true,
  });

  const mkMText = (id: string, text: string, x: number, y: number, height = 3.5, width = 40): MTextEntity => ({
    ...base,
    id,
    type: 'mtext',
    position: { x, y },
    text,
    height,
    width,
    rotation: 0,
    lineSpacing: 1.35,
    annotative: true,
  });

  const mkInsert = (
    id: string,
    blockName: string,
    x: number,
    y: number,
    attributes?: Record<string, string>,
  ): InsertEntity => ({
    ...base,
    id,
    type: 'insert',
    blockName,
    position: { x, y },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    ...(attributes ? { attributes } : {}),
  });

  doc.blocks = {
    SheetOnlyBlk: {
      name: 'SheetOnlyBlk',
      basePoint: { x: 0, y: 0 },
      entities: [
        mkText('s-txt', 'SheetTitleTxt', 5, 10, 3.5),
        mkMText('s-mtxt', 'SheetNoteMText {\\H7;SheetBig}', 5, 25, 3.5, 50),
      ],
      attDefs: [
        {
          tag: 'DWGNO',
          prompt: 'Drawing Number',
          defaultValue: 'A-101',
          position: { x: 5, y: 2 },
          height: 3.5,
          rotation: 0,
        },
      ],
    },
    ModelOnlyBlk: {
      name: 'ModelOnlyBlk',
      basePoint: { x: 0, y: 0 },
      entities: [
        mkText('m-txt', 'ModelBlkTxt', 0, 0, 3.5),
        mkMText('m-mtxt', 'ModelBlkMText {\\H7;ModelBig}', 0, 600, 3.5, 40),
      ],
      attDefs: [
        {
          tag: 'MTAG',
          prompt: 'Model Tag',
          defaultValue: 'MVAL',
          position: { x: 0, y: -300 },
          height: 3.5,
          rotation: 0,
        },
      ],
    },
    SharedBlk: {
      name: 'SharedBlk',
      basePoint: { x: 0, y: 0 },
      entities: [
        mkText('sh-txt', 'SharedBlkTxt', 0, 0, 3.5),
        mkMText('sh-mtxt', 'SharedBlkMText {\\H7;SharedBig}', 0, 15, 3.5, 40),
      ],
    },
    SheetNestedInner: {
      name: 'SheetNestedInner',
      basePoint: { x: 0, y: 0 },
      entities: [
        mkText('si-txt', 'SheetInnerTxt', 0, 0, 3.5),
        mkMText('si-mtxt', 'SheetInnerMText', 0, 12, 3.5, 30),
      ],
    },
    SheetNestedOuter: {
      name: 'SheetNestedOuter',
      basePoint: { x: 0, y: 0 },
      entities: [mkInsert('so-ins', 'SheetNestedInner', 10, 5)],
    },
    CrossNestedInner: {
      name: 'CrossNestedInner',
      basePoint: { x: 0, y: 0 },
      entities: [mkText('ci-txt', 'CrossInnerTxt', 0, 0, 3.5)],
    },
    CrossNestedSheetOuter: {
      name: 'CrossNestedSheetOuter',
      basePoint: { x: 0, y: 0 },
      entities: [mkInsert('cs-ins', 'CrossNestedInner', 10, 5)],
    },
    ModelNestedInner: {
      name: 'ModelNestedInner',
      basePoint: { x: 0, y: 0 },
      entities: [mkText('mi-txt', 'ModelInnerTxt', 0, 0, 3.5)],
    },
    ModelNestedOuter: {
      name: 'ModelNestedOuter',
      basePoint: { x: 0, y: 0 },
      entities: [mkInsert('mo-ins', 'ModelNestedInner', 0, 0)],
    },
    CrossNestedModelOuter: {
      name: 'CrossNestedModelOuter',
      basePoint: { x: 0, y: 0 },
      entities: [mkInsert('cn-ins', 'CrossNestedInner', 0, 0)],
    },
    UnusedTitleBlk: {
      name: 'UnusedTitleBlk',
      basePoint: { x: 0, y: 0 },
      entities: [mkText('u-txt', 'UnusedTitleTxt', 0, 0, 3.5)],
    },
  };

  doc.entities = [
    { ...base, id: 'ref', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10000, y: 0 } } as LineEntity,
    mkInsert('ins-model-only', 'ModelOnlyBlk', 1000, 1000, { MTAG: 'MVAL' }),
    mkInsert('ins-shared-model', 'SharedBlk', 3000, 1000),
    mkInsert('ins-model-nested', 'ModelNestedOuter', 5000, 1000),
    mkInsert('ins-cross-nested', 'CrossNestedModelOuter', 7000, 1000),
  ];

  const sheetOnlyInsert = mkInsert('ins-sheet-only', 'SheetOnlyBlk', 20, 20, { DWGNO: 'A-101' });
  const sheetSharedInsert = mkInsert('ins-shared-sheet', 'SharedBlk', 220, 40);
  const sheetNestedOuterInsert = mkInsert('ins-sheet-nested', 'SheetNestedOuter', 20, 120);
  const sheetCrossNestedInsert = mkInsert('ins-sheet-cross-nested', 'CrossNestedSheetOuter', 150, 120);

  doc.layouts = [
    {
      id: 'L1',
      name: 'A3 Sheet',
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 50,
      monochrome: false,
      showTitleBlock: false,
      title: 'ANNOBLOCKS',
      author: '',
      drawingNumber: '',
      revision: '',
      paperEntities: [sheetOnlyInsert, sheetSharedInsert, sheetNestedOuterInsert, sheetCrossNestedInsert],
    },
  ];

  return { doc, sheetOnlyInsert, sheetNestedOuterInsert };
}

describe('annotative blocks in paper space, model space, shared, nested, attributes and WBLOCK (1:50)', () => {
  it('DXF: keeps paper-only, shared, nested-on-sheet and unused blocks at 3.5 mm (never 175 mm) and omits group 67 in BLOCKS', () => {
    const { doc } = makeAnnotativeBlocksDoc();
    const dxf = writeDxf(doc);

    // Entities inside user BLOCK definitions (after *Paper_Space) must never emit paper-space flag 67=1
    const firstUserBlk = dxf.indexOf('\nSheetOnlyBlk\n');
    const blocksEnd = dxf.indexOf('\nENDSEC\n', firstUserBlk);
    expect(firstUserBlk).toBeGreaterThan(-1);
    const userBlocksSection = dxf.slice(firstUserBlk, blocksEnd);
    expect(userBlocksSection).not.toMatch(/\n\s*67\s*\n\s*1\s*\n/);

    const reopened = parseDxf(dxf);

    // Paper-only title block stays 3.5 mm (TEXT, MTEXT, rich \H7;, ATTDEF)
    const sheetBlk = reopened.blocks['SheetOnlyBlk'];
    expect(sheetBlk).toBeDefined();
    const sheetTxt = sheetBlk.entities.find((e) => e.type === 'text' && e.text === 'SheetTitleTxt') as TextEntity | undefined;
    const sheetMtxt = sheetBlk.entities.find((e) => e.type === 'mtext' && e.text.includes('SheetNoteMText')) as MTextEntity | undefined;
    expect(sheetTxt?.height).toBeCloseTo(3.5, 2);
    expect(sheetMtxt?.height).toBeCloseTo(3.5, 2);
    expect(sheetMtxt?.width).toBeCloseTo(50, 2);
    expect(sheetMtxt?.text).toContain('\\H7;');
    expect(sheetMtxt?.text).not.toContain('\\H350;');
    expect(sheetBlk.attDefs?.[0]?.height).toBeCloseTo(3.5, 2);

    // Shared block (used on both sheet and model): sheet stays exact 3.5 mm (never 175 mm)
    const sharedBlk = reopened.blocks['SharedBlk'];
    const sharedTxt = sharedBlk.entities.find((e) => e.type === 'text' && e.text === 'SharedBlkTxt') as TextEntity | undefined;
    const sharedMtxt = sharedBlk.entities.find((e) => e.type === 'mtext' && e.text.includes('SharedBlkMText')) as MTextEntity | undefined;
    expect(sharedTxt?.height).toBeCloseTo(3.5, 2);
    expect(sharedMtxt?.height).toBeCloseTo(3.5, 2);
    expect(sharedMtxt?.text).toContain('\\H7;');

    // Nested block used on sheet stays 3.5 mm (both paper-only and cross-nested with model)
    const sheetInner = reopened.blocks['SheetNestedInner'];
    expect((sheetInner.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);
    expect((sheetInner.entities.find((e) => e.type === 'mtext') as MTextEntity | undefined)?.height).toBeCloseTo(3.5, 2);
    const crossInner = reopened.blocks['CrossNestedInner'];
    expect((crossInner.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);

    // Unused block definition stays 3.5 mm
    const unusedBlk = reopened.blocks['UnusedTitleBlk'];
    expect((unusedBlk.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);

    // Model-only blocks scale to 175 mm in file so 1:50 PDF renders at 3.5 mm after reopen
    const modelBlk = reopened.blocks['ModelOnlyBlk'];
    const modelTxt = modelBlk.entities.find((e) => e.type === 'text' && e.text === 'ModelBlkTxt') as TextEntity | undefined;
    const modelMtxt = modelBlk.entities.find((e) => e.type === 'mtext' && e.text.includes('ModelBlkMText')) as MTextEntity | undefined;
    expect(modelTxt?.height).toBeCloseTo(175, 1);
    expect(modelMtxt?.height).toBeCloseTo(175, 1);
    expect(modelMtxt?.width).toBeCloseTo(2000, 1);
    expect(modelMtxt?.text).toContain('\\H350;');
    expect(modelBlk.attDefs?.[0]?.height).toBeCloseTo(3.5, 2);

    const modelInner = reopened.blocks['ModelNestedInner'];
    expect((modelInner.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(175, 1);

    // PDF after reopening DXF: paper-space texts are 3.5 mm (never 175 mm!), model-only block is 3.5 mm
    const pdf = exportDocumentToPdf(reopened, reopened.layouts[0]);
    const runs = pdfTextCapHeightsMm(pdf);
    const find = (needle: string) => runs.find((r) => r.text.includes(needle));
    expect(find('SheetTitleTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetNoteMText')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetBig')?.capMm).toBeCloseTo(7.0, 1);
    expect(find('A-101')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetInnerTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetInnerMText')?.capMm).toBeCloseTo(3.5, 1);
    const sharedRuns = runs.filter((r) => r.text.includes('SharedBlkTxt'));
    expect(sharedRuns.some((r) => Math.abs(r.capMm - 3.5) < 0.3)).toBe(true);
    expect(Math.max(...sharedRuns.map((r) => r.capMm))).toBeLessThan(5);
    const crossRuns = runs.filter((r) => r.text.includes('CrossInnerTxt'));
    expect(crossRuns.some((r) => Math.abs(r.capMm - 3.5) < 0.3)).toBe(true);
    expect(Math.max(...crossRuns.map((r) => r.capMm))).toBeLessThan(5);
    expect(find('ModelBlkTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('ModelBig')?.capMm).toBeCloseTo(7.0, 1);
    expect(find('ModelInnerTxt')?.capMm).toBeCloseTo(3.5, 1);
  });

  it('DWG R2000: keeps paper-only, shared, nested-on-sheet and unused blocks at 3.5 mm (never 175 mm) and matches PDF after reopen', async () => {
    const { doc } = makeAnnotativeBlocksDoc();
    const bytes = writeDwgR2000(doc);
    const { doc: reopened } = await parseDwg(bytes, 'AnnoBlocksR2000.dwg');

    const sheetBlk = reopened.blocks['SheetOnlyBlk'];
    expect(sheetBlk).toBeDefined();
    const sheetTxt = sheetBlk.entities.find((e) => e.type === 'text' && e.text === 'SheetTitleTxt') as TextEntity | undefined;
    const sheetMtxt = sheetBlk.entities.find((e) => e.type === 'mtext' && e.text.includes('SheetNoteMText')) as MTextEntity | undefined;
    expect(sheetTxt?.height).toBeCloseTo(3.5, 2);
    expect(sheetMtxt?.height).toBeCloseTo(3.5, 2);
    expect(sheetMtxt?.text).toContain('\\H7;');
    expect(sheetMtxt?.text).not.toContain('\\H350;');
    expect(sheetBlk.attDefs?.[0]?.height).toBeCloseTo(3.5, 2);

    const sharedBlk = reopened.blocks['SharedBlk'];
    expect((sharedBlk.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);
    expect((sharedBlk.entities.find((e) => e.type === 'mtext') as MTextEntity | undefined)?.height).toBeCloseTo(3.5, 2);

    const sheetInner = reopened.blocks['SheetNestedInner'];
    expect((sheetInner.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);
    expect((sheetInner.entities.find((e) => e.type === 'mtext') as MTextEntity | undefined)?.height).toBeCloseTo(3.5, 2);

    const unusedBlk = reopened.blocks['UnusedTitleBlk'];
    expect((unusedBlk.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);

    const modelBlk = reopened.blocks['ModelOnlyBlk'];
    expect((modelBlk.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(175, 1);
    expect((modelBlk.entities.find((e) => e.type === 'mtext') as MTextEntity | undefined)?.height).toBeCloseTo(175, 1);
    expect((modelBlk.entities.find((e) => e.type === 'mtext') as MTextEntity | undefined)?.text).toContain('\\H350;');

    const modelInner = reopened.blocks['ModelNestedInner'];
    expect((modelInner.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(175, 1);

    // PDF after reopening R2000 DWG
    const pdf = exportDocumentToPdf(reopened, reopened.layouts[0]);
    const runs = pdfTextCapHeightsMm(pdf);
    const find = (needle: string) => runs.find((r) => r.text.includes(needle));
    expect(find('SheetTitleTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetNoteMText')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetBig')?.capMm).toBeCloseTo(7.0, 1);
    expect(find('A-101')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetInnerTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetInnerMText')?.capMm).toBeCloseTo(3.5, 1);
    const sharedRuns = runs.filter((r) => r.text.includes('SharedBlkTxt'));
    expect(sharedRuns.some((r) => Math.abs(r.capMm - 3.5) < 0.3)).toBe(true);
    expect(Math.max(...sharedRuns.map((r) => r.capMm))).toBeLessThan(5);
    const crossRuns = runs.filter((r) => r.text.includes('CrossInnerTxt'));
    expect(crossRuns.some((r) => Math.abs(r.capMm - 3.5) < 0.3)).toBe(true);
    expect(Math.max(...crossRuns.map((r) => r.capMm))).toBeLessThan(5);
    expect(find('ModelBlkTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('ModelBig')?.capMm).toBeCloseTo(7.0, 1);
    expect(find('ModelInnerTxt')?.capMm).toBeCloseTo(3.5, 1);
  });

  it('DWG R14 (AC1004): keeps paper-space block texts at 3.5 mm and model-space block texts at 175 mm on reopen and PDF', async () => {
    const { doc } = makeAnnotativeBlocksDoc();
    const bytes = writeDwg(doc);
    const { doc: reopened } = await parseDwg(bytes, 'AnnoBlocksR14.dwg');

    const paperTexts = (reopened.layouts[0]?.paperEntities ?? []).filter((e): e is TextEntity => e.type === 'text');
    const findPaper = (needle: string) => paperTexts.find((t) => t.text.includes(needle));
    expect(findPaper('SheetTitleTxt')?.height).toBeCloseTo(3.5, 2);
    expect(findPaper('SheetNoteMText')?.height).toBeCloseTo(3.5, 2);
    expect(findPaper('A-101')?.height).toBeCloseTo(3.5, 2);
    expect(findPaper('SheetInnerTxt')?.height).toBeCloseTo(3.5, 2);
    expect(findPaper('SheetInnerMText')?.height).toBeCloseTo(3.5, 2);
    expect(findPaper('SharedBlkTxt')?.height).toBeCloseTo(3.5, 2);

    const modelTexts = reopened.entities.filter((e): e is TextEntity => e.type === 'text');
    const findModel = (needle: string) => modelTexts.find((t) => t.text.includes(needle));
    expect(findModel('ModelBlkTxt')?.height).toBeCloseTo(175, 1);
    expect(findModel('ModelInnerTxt')?.height).toBeCloseTo(175, 1);

    // PDF after reopening R14 DWG
    const pdf = exportDocumentToPdf(reopened, reopened.layouts[0]);
    const runs = pdfTextCapHeightsMm(pdf);
    const find = (needle: string) => runs.find((r) => r.text.includes(needle));
    expect(find('SheetTitleTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('A-101')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('SheetInnerTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('ModelBlkTxt')?.capMm).toBeCloseTo(3.5, 1);
    expect(find('ModelInnerTxt')?.capMm).toBeCloseTo(3.5, 1);
  });

  it('paper-space entityBBox and WBLOCK keep paper-space annotative blocks at 3.5 mm (never 175 mm)', async () => {
    const { doc, sheetOnlyInsert, sheetNestedOuterInsert } = makeAnnotativeBlocksDoc();

    // Paper-space bbox of title block and nested paper block must reflect 3.5 mm, not 175 mm
    const bbTitle = entityBBox(sheetOnlyInsert, doc, 0, true, true);
    expect(bbTitle.maxY - bbTitle.minY).toBeLessThan(60);
    const bbNested = entityBBox(sheetNestedOuterInsert, doc, 0, true, true);
    expect(bbNested.maxY - bbNested.minY).toBeLessThan(40);

    // WBLOCK of a paper-only block exports unscaled 3.5 mm in DXF and R2000 DWG
    const wdoc = createWBlockDocument(doc, { kind: 'block', blockName: 'SheetOnlyBlk' });
    const wDxf = parseDxf(writeDxf(wdoc));
    const wTxt = wDxf.entities.find((e) => e.type === 'text' && e.text === 'SheetTitleTxt') as TextEntity | undefined;
    const wMtxt = wDxf.entities.find((e) => e.type === 'mtext' && e.text.includes('SheetNoteMText')) as MTextEntity | undefined;
    expect(wTxt?.height).toBeCloseTo(3.5, 2);
    expect(wMtxt?.height).toBeCloseTo(3.5, 2);

    const { doc: wDwg } = await parseDwg(writeDwgR2000(wdoc), 'SheetOnlyBlk.dwg');
    const wDwgTxt = wDwg.entities.find((e) => e.type === 'text' && e.text === 'SheetTitleTxt') as TextEntity | undefined;
    expect(wDwgTxt?.height).toBeCloseTo(3.5, 2);

    const { doc: wR14 } = await parseDwg(writeDwg(wdoc), 'SheetOnlyBlkR14.dwg');
    const wR14Txt = wR14.entities.find((e) => e.type === 'text' && e.text === 'SheetTitleTxt') as TextEntity | undefined;
    expect(wR14Txt?.height).toBeCloseTo(3.5, 2);

    // WBLOCK of a shared block also stays unscaled 3.5 mm
    const wShared = createWBlockDocument(doc, { kind: 'block', blockName: 'SharedBlk' });
    const wSharedDxf = parseDxf(writeDxf(wShared));
    expect((wSharedDxf.entities.find((e) => e.type === 'text') as TextEntity | undefined)?.height).toBeCloseTo(3.5, 2);
  });
});
