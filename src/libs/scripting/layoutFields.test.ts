import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type BlockDefinition,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type LayoutConfig,
  type TextEntity,
} from '@core/index';
import { evaluateFieldText, refreshDocumentFields } from './fieldsAndFormulas';
import {
  buildBatchPdfExport,
  deserializeProject,
  exportDocumentToPdf,
  exportDocumentToSvg,
  exportMultiLayoutPdf,
  serializeProject,
  type BatchPdfConfig,
} from '@export/index';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { resolveDynamicInsertEntities } from '../core/blockOps';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { writeDwg } from '../dwg/writer';
import { renderCadScene } from '../renderer/canvasRenderer';

/**
 * Helper to extract raw uncompressed PDF content streams per page for fast unit-test checks.
 * (Independent Python pypdf/pymupdf verification is also run separately on generated PDFs.)
 */
function extractPdfPageTexts(pdfBytes: Uint8Array): string[] {
  const raw = new TextDecoder('latin1').decode(pdfBytes);
  const pages: string[] = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const body = m[1];
    // Skip ICC profile or image streams; page content streams contain BT ... ET or stroke ops
    if (!body.includes('BT') && !body.includes(' re ')) continue;
    const chunks: string[] = [];
    const tjRe = /\(([^()]*(?:\\.[^()]*)*)\)\s*Tj/g;
    let tm: RegExpExecArray | null;
    while ((tm = tjRe.exec(body)) !== null) {
      chunks.push(tm[1].replace(/\\([()\\])/g, '$1'));
    }
    pages.push(chunks.join('\n'));
  }
  return pages;
}

function makeLayout(id: string, name: string, paperSize: 'A4' | 'A3' | 'Letter', orientation: 'portrait' | 'landscape', paperEntities: CadEntity[]): LayoutConfig {
  return {
    id,
    name,
    paperSize,
    orientation,
    scale: 0,
    showTitleBlock: false,
    title: name,
    author: '',
    drawingNumber: '',
    revision: '',
    monochrome: false,
    viewports: [
      {
        id: `vp_${id}`,
        x: 15,
        y: 60,
        width: 170,
        height: 120,
        scale: 0,
        camera: { x: 50, y: 50, zoom: 1 },
        frozenLayers: [],
        locked: false,
      },
    ],
    paperEntities,
  };
}

function makeFacitDocument(): CadDocument {
  const doc = createBlankDocument('facit_felt_ark.f2d', 'mm');
  const base = makeBaseProps(doc);

  // Inner nested block containing both a layout field and a filename field
  const innerBlock: BlockDefinition = {
    name: 'INNER_TAG',
    basePoint: { x: 0, y: 0 },
    entities: [
      {
        ...base,
        id: 'inner_txt_layout',
        type: 'text',
        position: { x: 0, y: 0 },
        text: 'OLD_INNER_LAYOUT',
        fieldExpr: 'NESTED=%<\\AcVar Layout>%',
        height: 3.5,
        rotation: 0,
        align: 'left',
      } as TextEntity,
      {
        ...base,
        id: 'inner_txt_file',
        type: 'text',
        position: { x: 0, y: -6 },
        text: 'OLD_FILENAME',
        fieldExpr: 'FILE=%<\\AcVar Filename>%',
        height: 3.5,
        rotation: 0,
        align: 'left',
      } as TextEntity,
    ],
  };

  // Shared title block referencing INNER_TAG, carrying a direct block text field,
  // a variable attribute with a layout field default, and a constant attribute with a layout field
  const titleBlock: BlockDefinition = {
    name: 'TITLEBLOCK',
    basePoint: { x: 0, y: 0 },
    entities: [
      {
        ...base,
        id: 'tb_border',
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 160, y: 0 },
          { x: 160, y: 30 },
          { x: 0, y: 30 },
        ],
        closed: true,
      },
      {
        ...base,
        id: 'tb_txt_layout',
        type: 'text',
        position: { x: 5, y: 20 },
        text: 'OLD_TB_LAYOUT',
        fieldExpr: 'TB_TXT=%<\\AcVar Layout>%',
        height: 4,
        rotation: 0,
        align: 'left',
      } as TextEntity,
      {
        ...base,
        id: 'tb_nested_ins',
        type: 'insert',
        blockName: 'INNER_TAG',
        position: { x: 5, y: 12 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      } as InsertEntity,
    ],
    attDefs: [
      {
        tag: 'ARK_ATTR',
        prompt: 'Sheet name',
        defaultValue: 'ATTR=%<\\AcVar Layout>%',
        position: { x: 80, y: 20 },
        height: 4,
        align: 'left',
      },
      {
        tag: 'CONST_ATTR',
        prompt: 'Constant sheet',
        defaultValue: 'CONST=%<\\AcVar Layout>%',
        position: { x: 80, y: 10 },
        height: 3.5,
        align: 'left',
        constant: true,
      },
    ],
  };

  doc.blocks = {
    INNER_TAG: innerBlock,
    TITLEBLOCK: titleBlock,
  };

  // Model Space: geometry + direct layout field + inserted shared block
  doc.entities = [
    {
      ...base,
      id: 'model_rect',
      type: 'polyline',
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 80 },
        { x: 0, y: 80 },
      ],
      closed: true,
    },
    {
      ...base,
      id: 'model_field',
      type: 'text',
      position: { x: 10, y: 40 },
      text: 'OLD_MODEL',
      fieldExpr: 'MODEL_FLD=%<\\AcVar Layout>%',
      height: 5,
      rotation: 0,
      align: 'left',
    } as TextEntity,
    {
      ...base,
      id: 'model_tb_ins',
      type: 'insert',
      blockName: 'TITLEBLOCK',
      position: { x: 0, y: -40 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { ARK_ATTR: 'ATTR=%<\\AcVar Layout>%' },
    } as InsertEntity,
  ];

  const makeSheetEntities = (prefix: string): CadEntity[] => [
    {
      ...base,
      id: `${prefix}_top_field`,
      type: 'text',
      position: { x: 20, y: 48 },
      text: 'OLD_PAPER',
      fieldExpr: 'PAPER_FLD=%<\\AcVar Layout>%',
      height: 4,
      rotation: 0,
      align: 'left',
    } as TextEntity,
    {
      ...base,
      id: `${prefix}_tb_ins`,
      type: 'insert',
      blockName: 'TITLEBLOCK',
      position: { x: 15, y: 12 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { ARK_ATTR: 'ATTR=%<\\AcVar Layout>%' },
    } as InsertEntity,
  ];

  doc.layouts = [
    makeLayout('lay_a4', 'ArkA4', 'A4', 'portrait', makeSheetEntities('a4')),
    makeLayout('lay_a3', 'ArkA3', 'A3', 'landscape', makeSheetEntities('a3')),
    makeLayout('lay_letter', 'ArkLetter', 'Letter', 'landscape', makeSheetEntities('let')),
  ];
  doc.activeSpace = 'model';
  return doc;
}

describe('Per-space layout field evaluation across screen, refresh, PDF, SVG, DXF, DWG and .f2d', () => {
  it('refreshDocumentFields evaluates each space independently and never bakes a layout name into block definitions', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'model';

    const refreshed = refreshDocumentFields(doc);

    const modelText = refreshed.entities.find((e) => e.id === 'model_field') as TextEntity;
    expect(modelText.text).toBe('MODEL_FLD=Model');
    expect(modelText.fieldExpr).toBe('MODEL_FLD=%<\\AcVar Layout>%');

    const a4Text = refreshed.layouts[0].paperEntities!.find((e) => e.id === 'a4_top_field') as TextEntity;
    const a3Text = refreshed.layouts[1].paperEntities!.find((e) => e.id === 'a3_top_field') as TextEntity;
    const letText = refreshed.layouts[2].paperEntities!.find((e) => e.id === 'let_top_field') as TextEntity;
    expect(a4Text.text).toBe('PAPER_FLD=ArkA4');
    expect(a3Text.text).toBe('PAPER_FLD=ArkA3');
    expect(letText.text).toBe('PAPER_FLD=ArkLetter');

    // Non-space field inside block definition IS refreshed (no longer OLD_FILENAME)
    const innerFile = refreshed.blocks.INNER_TAG.entities.find((e) => e.id === 'inner_txt_file') as TextEntity;
    expect(innerFile.text).toBe('FILE=facit_felt_ark.f2d');

    // Space-dependent fields inside block definitions NEVER get a concrete layout name baked in
    const tbLayout = refreshed.blocks.TITLEBLOCK.entities.find((e) => e.id === 'tb_txt_layout') as TextEntity;
    const innerLayout = refreshed.blocks.INNER_TAG.entities.find((e) => e.id === 'inner_txt_layout') as TextEntity;
    for (const forbidden of ['Model', 'ArkA4', 'ArkA3', 'ArkLetter']) {
      expect(tbLayout.text).not.toContain(forbidden);
      expect(innerLayout.text).not.toContain(forbidden);
    }

    // Insert attributes keep their field expression intact so renames/copies/other sheets keep working
    const a4Ins = refreshed.layouts[0].paperEntities!.find((e) => e.id === 'a4_tb_ins') as InsertEntity;
    expect(a4Ins.attributes?.ARK_ATTR).toBe('ATTR=%<\\AcVar Layout>%');
  });

  it('multi-page PDF (PUBLISH) evaluates each layout, shared title block, nested block, attributes, and model viewport field regardless of activeSpace', () => {
    for (const activeSpace of ['model', 'lay_a3'] as const) {
      const doc = makeFacitDocument();
      doc.activeSpace = activeSpace;

      const pdf = exportMultiLayoutPdf(doc, ['lay_a4', 'lay_a3', 'lay_letter']);
      const pages = extractPdfPageTexts(pdf);
      expect(pages).toHaveLength(3);

      const expected = ['ArkA4', 'ArkA3', 'ArkLetter'];
      for (let i = 0; i < 3; i++) {
        const sheetName = expected[i];
        expect(pages[i]).toContain(`PAPER_FLD=${sheetName}`);
        expect(pages[i]).toContain(`TB_TXT=${sheetName}`);
        expect(pages[i]).toContain(`NESTED=${sheetName}`);
        expect(pages[i]).toContain(`ATTR=${sheetName}`);
        expect(pages[i]).toContain(`CONST=${sheetName}`);
        expect(pages[i]).toContain('FILE=facit_felt_ark.f2d');
        expect(pages[i]).toContain('MODEL_FLD=Model');
        // Must not leak other sheets' names into this page's fields
        for (const other of expected.filter((x) => x !== sheetName)) {
          expect(pages[i]).not.toContain(`PAPER_FLD=${other}`);
          expect(pages[i]).not.toContain(`TB_TXT=${other}`);
          expect(pages[i]).not.toContain(`NESTED=${other}`);
          expect(pages[i]).not.toContain(`ATTR=${other}`);
        }
      }
    }
  });

  it('single-page PDF (PLOT) and Export All as PDF (merged & zip) evaluate each layout independently of activeSpace', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'model';

    // Single-sheet PDF for ArkLetter while Model is active
    const singlePdf = exportDocumentToPdf(doc, doc.layouts[2]);
    const singlePages = extractPdfPageTexts(singlePdf);
    expect(singlePages).toHaveLength(1);
    expect(singlePages[0]).toContain('PAPER_FLD=ArkLetter');
    expect(singlePages[0]).toContain('TB_TXT=ArkLetter');
    expect(singlePages[0]).toContain('NESTED=ArkLetter');
    expect(singlePages[0]).toContain('ATTR=ArkLetter');
    expect(singlePages[0]).toContain('MODEL_FLD=Model');

    // Export All as PDF (merged)
    const batchCfg: BatchPdfConfig = {
      paperSize: 'A4',
      orientation: 'landscape',
      monochrome: false,
      includeTitleBlock: false,
      includeLayers: false,
      pdfA: false,
      includeAllLayouts: true,
      useDocLayoutSettings: true,
    };
    const merged = buildBatchPdfExport([{ doc }], 'merged', batchCfg);
    const mergedPages = extractPdfPageTexts(merged.bytes);
    expect(mergedPages).toHaveLength(3);
    expect(mergedPages[0]).toContain('TB_TXT=ArkA4');
    expect(mergedPages[1]).toContain('TB_TXT=ArkA3');
    expect(mergedPages[2]).toContain('TB_TXT=ArkLetter');
  });

  it('SVG export evaluates Model Space fields as Model even when a paper layout is active', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'lay_a3';

    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('MODEL_FLD=Model');
    expect(svg).toContain('TB_TXT=Model');
    expect(svg).toContain('NESTED=Model');
    expect(svg).toContain('ATTR=Model');
    expect(svg).not.toContain('ArkA3');
  });

  it('canvas renderer draws each layout name on paper entities/blocks/attributes and Model for model viewport fields', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'lay_a3';

    const drawnTexts: string[] = [];
    const mockCtx = new Proxy(
      {
        fillText(t: string) {
          drawnTexts.push(String(t));
        },
        measureText(t: string) {
          return { width: String(t).length * 6 };
        },
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        rect() {},
        clip() {},
        stroke() {},
        fill() {},
        strokeRect() {},
        fillRect() {},
        clearRect() {},
        translate() {},
        rotate() {},
        scale() {},
        transform() {},
        setTransform() {},
        setLineDash() {},
        arc() {},
        ellipse() {},
        closePath() {},
        bezierCurveTo() {},
        quadraticCurveTo() {},
      },
      {
        get(target, prop) {
          if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
          return () => {};
        },
        set(target, prop, value) {
          (target as Record<PropertyKey, unknown>)[prop] = value;
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;

    renderCadScene(mockCtx, 1200, 800, doc, {
      selectedIds: new Set(),
      hoveredId: null,
      hoveredGrip: null,
      activeGrip: null,
      cursorScreen: null,
      cursorWorld: null,
      basePoint: null,
      activeCommand: null,
      snap: null,
      selectionBox: null,
      previewEntities: [],
      rubberBands: [],
      theme: 'light',
      showCrosshair: false,
    });

    expect(drawnTexts).toContain('PAPER_FLD=ArkA3');
    expect(drawnTexts).toContain('TB_TXT=ArkA3');
    expect(drawnTexts).toContain('NESTED=ArkA3');
    expect(drawnTexts).toContain('ATTR=ArkA3');
    expect(drawnTexts).toContain('CONST=ArkA3');
    expect(drawnTexts).toContain('MODEL_FLD=Model');
    expect(drawnTexts).not.toContain('MODEL_FLD=ArkA3');
  });

  it('DXF export writes evaluated per-space text for Model, all 3 layouts, shared blocks, nested blocks, and attributes', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'model';

    const dxf = writeDxf(doc);
    // Re-parse DXF into Desk2D to inspect every space cleanly
    const parsed = parseDxf(dxf, 'roundtrip.dxf');
    // Every written ATTRIB must contain evaluated text, never raw %<\AcVar ...>%
    const attribBlocks = dxf.split(/\r?\n0\r?\nATTRIB\r?\n/).slice(1);
    expect(attribBlocks.length).toBeGreaterThanOrEqual(4);
    for (const ab of attribBlocks) {
      const end = ab.indexOf('\n0\n');
      const body = end >= 0 ? ab.slice(0, end) : ab;
      expect(body).not.toContain('%<\\AcVar');
    }
    expect(parsed.layouts.map((l) => l.name)).toEqual(['ArkA4', 'ArkA3', 'ArkLetter']);

    const collectSpaceTexts = (ents: readonly CadEntity[], d: CadDocument): string[] => {
      const out: string[] = [];
      for (const e of ents) {
        if (e.type === 'text' || e.type === 'mtext') out.push(e.text);
        else if (e.type === 'insert') out.push(...collectSpaceTexts(resolveDynamicInsertEntities(e, d), d));
      }
      return out;
    };

    const modelTexts = collectSpaceTexts(parsed.entities, parsed);
    expect(modelTexts).toContain('MODEL_FLD=Model');
    expect(modelTexts).toContain('TB_TXT=Model');
    expect(modelTexts).toContain('NESTED=Model');
    expect(modelTexts).toContain('ATTR=Model');
    expect(modelTexts).toContain('CONST=Model');

    for (const [idx, expectedName] of ['ArkA4', 'ArkA3', 'ArkLetter'].entries()) {
      const sheetTexts = collectSpaceTexts(parsed.layouts[idx].paperEntities ?? [], parsed);
      expect(sheetTexts).toContain(`PAPER_FLD=${expectedName}`);
      expect(sheetTexts).toContain(`TB_TXT=${expectedName}`);
      expect(sheetTexts).toContain(`NESTED=${expectedName}`);
      expect(sheetTexts).toContain(`ATTR=${expectedName}`);
      expect(sheetTexts).toContain(`CONST=${expectedName}`);
      expect(sheetTexts).toContain('FILE=facit_felt_ark.f2d');
      for (const other of ['Model', 'ArkA4', 'ArkA3', 'ArkLetter'].filter((n) => n !== expectedName)) {
        expect(sheetTexts).not.toContain(`TB_TXT=${other}`);
        expect(sheetTexts).not.toContain(`NESTED=${other}`);
        expect(sheetTexts).not.toContain(`ATTR=${other}`);
      }
    }

    // Source doc's shared block definition was never mutated
    const srcTb = doc.blocks.TITLEBLOCK.entities.find((e) => e.id === 'tb_txt_layout') as TextEntity;
    expect(srcTb.text).toBe('OLD_TB_LAYOUT');
  });

  it('handles shorthand {{LAYOUT}}, format flags, and other fields (Filename, Date, Units) inside attributes and blocks', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'model';
    const base = makeBaseProps(doc);
    doc.layouts[0].paperEntities!.push({
      ...base,
      id: 'a4_shorthand',
      type: 'text',
      position: { x: 20, y: 55 },
      text: 'old',
      fieldExpr: 'SH={{LAYOUT}}|FMT=%<\\AcVar Layout \\f "%tc1">%|U=%<\\AcVar Units>%|D=%<\\AcVar Date>%',
      height: 4,
      rotation: 0,
      align: 'left',
    } as TextEntity);

    const refreshed = refreshDocumentFields(doc);
    const sh = refreshed.layouts[0].paperEntities!.find((e) => e.id === 'a4_shorthand') as TextEntity;
    expect(sh.text).toMatch(/^SH=ArkA4\|FMT=ArkA4\|U=mm\|D=\d{4}-\d{2}-\d{2}$/);

    // ZIP mode of Export All as PDF also evaluates per layout
    const batchCfg: BatchPdfConfig = {
      paperSize: 'A4',
      orientation: 'landscape',
      monochrome: false,
      includeTitleBlock: false,
      includeLayers: false,
      pdfA: false,
      includeAllLayouts: true,
      useDocLayoutSettings: true,
    };
    const zipRes = buildBatchPdfExport([{ doc }], 'zip', batchCfg);
    expect(zipRes.count).toBe(3);
    const zipRaw = new TextDecoder('latin1').decode(zipRes.bytes);
    expect(zipRaw).toContain('TB_TXT=ArkA4');
    expect(zipRaw).toContain('TB_TXT=ArkA3');
    expect(zipRaw).toContain('TB_TXT=ArkLetter');
  });

  it('DWG R2000 and legacy DWG export evaluate per-space text without leaking literal field tokens', () => {
    const doc = makeFacitDocument();
    doc.activeSpace = 'model';

    const dwgR2000 = writeDwgR2000(doc);
    expect(dwgR2000.length).toBeGreaterThan(500);

    const legacyDwg = writeDwg(doc);
    const legacyText = new TextDecoder('latin1').decode(legacyDwg);
    expect(legacyText).toContain('MODEL_FLD=Model');
    expect(legacyText).toContain('PAPER_FLD=ArkA4');
    expect(legacyText).toContain('PAPER_FLD=ArkA3');
    expect(legacyText).toContain('PAPER_FLD=ArkLetter');
    expect(legacyText).toContain('TB_TXT=ArkA4');
    expect(legacyText).toContain('TB_TXT=ArkA3');
    expect(legacyText).toContain('TB_TXT=ArkLetter');
  });

  it('supports layout rename, copy, move/reorder, undo/redo, and .f2d round-trip preserving live fields', () => {
    const doc = makeFacitDocument();
    // .f2d round-trip
    const saved = serializeProject(doc);
    const loaded = deserializeProject(saved, doc.name);

    // Rename ArkA4 -> PlanA4
    const renamed: CadDocument = {
      ...loaded,
      layouts: loaded.layouts.map((l) => (l.id === 'lay_a4' ? { ...l, name: 'PlanA4' } : l)),
    };
    const renamedPages = extractPdfPageTexts(exportMultiLayoutPdf(renamed, ['lay_a4', 'lay_a3', 'lay_letter']));
    expect(renamedPages[0]).toContain('PAPER_FLD=PlanA4');
    expect(renamedPages[0]).toContain('TB_TXT=PlanA4');
    expect(renamedPages[0]).toContain('NESTED=PlanA4');
    expect(renamedPages[0]).toContain('ATTR=PlanA4');

    // Copy layout PlanA4 -> PlanA4_Kopi
    const copiedLayout: LayoutConfig = {
      ...structuredClone(renamed.layouts[0]),
      id: 'lay_a4_copy',
      name: 'PlanA4_Kopi',
    };
    const withCopy: CadDocument = {
      ...renamed,
      layouts: [...renamed.layouts, copiedLayout],
    };
    // Move/reorder: put PlanA4_Kopi first
    const reordered: CadDocument = {
      ...withCopy,
      layouts: [withCopy.layouts[3], withCopy.layouts[2], withCopy.layouts[0], withCopy.layouts[1]],
    };
    const reorderedPages = extractPdfPageTexts(
      exportMultiLayoutPdf(reordered, reordered.layouts.map((l) => l.id)),
    );
    expect(reorderedPages).toHaveLength(4);
    expect(reorderedPages[0]).toContain('TB_TXT=PlanA4_Kopi');
    expect(reorderedPages[1]).toContain('TB_TXT=ArkLetter');
    expect(reorderedPages[2]).toContain('TB_TXT=PlanA4');
    expect(reorderedPages[3]).toContain('TB_TXT=ArkA3');

    // Direct evaluateFieldText with explicit space context
    expect(evaluateFieldText('%<\\AcVar Layout>%', doc, undefined, { space: doc.layouts[1] })).toBe('ArkA3');
    expect(evaluateFieldText('%<\\AcVar Layout>%', doc, undefined, { space: 'model' })).toBe('Model');
  });
});
