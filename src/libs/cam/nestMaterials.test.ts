import { describe, expect, it, beforeEach } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadDocument,
  type CircleEntity,
  type LineEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { generateWoodworkingCutList } from '@niche/nicheOps';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import {
  buildSheetLocalExportDocument,
  extractNestableParts,
  nestParts2D,
} from './nestingEngine';
import { inspectNestExport, nestSheetsOnlyDoc } from './nestExport';
import { buildNestOverviewPdf } from './nestOverviewPdf';
import { resolveNestRemnant } from './nestRemnant';
import {
  applyKerfToolpathPlan,
  exportDocumentToGcode,
  getContourDepths,
  isCamPartCandidate,
  planKerfToolpaths,
  simulateGcodeToolpath,
} from './camOps';
import { buildCompositeNestDocument } from './nestingBatch';
import { isKerfToolpath, withoutSourcesAndKerf } from './kerfSources';
import { cutExtent, extentOnSheet, sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';
import {
  allocateUniqueNestFileName,
  buildNestExportFileName,
  detectNestMaterialGroups,
  looksLikeMaterialOrThicknessLayer,
  parsePartTextNameAndQty,
  resetExportedNestFileNames,
  sanitizeExportFileSegment,
  scaleDoubtfulLayersByQty,
} from './nestMaterials';

function addRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0'): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer,
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
  doc.entities.push(ent);
  return ent;
}

function addCircle(doc: CadDocument, cx: number, cy: number, r: number, layer = '0'): CircleEntity {
  const ent: CircleEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'circle',
    layer,
    center: pt(cx, cy),
    radius: r,
  };
  doc.entities.push(ent);
  return ent;
}

function addLine(
  doc: CadDocument,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  layer = '0',
  linetype: LineEntity['linetype'] = 'BYLAYER',
): LineEntity {
  const ent: LineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'line',
    layer,
    linetype,
    p1: pt(x1, y1),
    p2: pt(x2, y2),
  };
  doc.entities.push(ent);
  return ent;
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer = 'NOTES', height = 10): TextEntity {
  const ent: TextEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'text',
    layer,
    position: pt(x, y),
    text,
    height,
    rotation: 0,
    align: 'left',
  };
  doc.entities.push(ent);
  return ent;
}

describe('nesting-materialer-01 · Red-first test suite (items 1-5)', () => {
  beforeEach(() => resetExportedNestFileNames());

  it('Item 1: Detects material/thickness layers, ignores hole/bend/engrave and generic cut layers', () => {
    expect(looksLikeMaterialOrThicknessLayer('STEEL_3MM')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('ALU_5MM')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('ACERO_2MM')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('INOX_4MM')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('Stål 3 mm')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('Aluminium 5 mm')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('3MM')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('PLYWOOD_12MM')).toBe(true);
    expect(looksLikeMaterialOrThicknessLayer('钢板_3mm')).toBe(true);

    // Non-material layers must NOT trigger
    expect(looksLikeMaterialOrThicknessLayer('0')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('CUT')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('SKAR')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('HOLES')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('HAL')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('BEND')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('GRAVERING')).toBe(false);
    expect(looksLikeMaterialOrThicknessLayer('ENGRAVE')).toBe(false);

    // Drawing with 2 materials + holes + engraving -> exactly 2 material groups (HOLES/SKYLT are NOT materials!)
    const doc = createBlankDocument('two_materials', 'mm');
    doc.layers.push(
      { name: 'STEEL_3MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'ALU_5MM', color: '#3b82f6', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'HOLES', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'SKYLT', color: '#eab308', visible: true, frozen: false, locked: false, linetype: 'DASHED', lineweight: 0.25, printable: true },
    );
    addRect(doc, 0, 0, 200, 120, 'STEEL_3MM');
    addCircle(doc, 50, 60, 12, 'HOLES');
    addLine(doc, 100, 10, 100, 110, 'SKYLT');
    addRect(doc, 300, 0, 180, 100, 'ALU_5MM');
    addCircle(doc, 390, 50, 10, 'HOLES');

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      excludeNonCuttingLayers: true,
    });
    const det = detectNestMaterialGroups(ext.parts);
    expect(det.hasMultipleMaterials).toBe(true);
    expect(det.groups.map((g) => g.name)).toEqual(['STEEL_3MM', 'ALU_5MM']);

    // Single-material drawing with holes and bend lines -> hasMultipleMaterials MUST be false
    const singleDoc = createBlankDocument('single_mat', 'mm');
    singleDoc.layers.push(
      { name: 'STEEL_3MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'HOLES', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'BEND', color: '#eab308', visible: true, frozen: false, locked: false, linetype: 'DASHED', lineweight: 0.25, printable: true },
    );
    addRect(singleDoc, 0, 0, 200, 120, 'STEEL_3MM');
    addCircle(singleDoc, 50, 60, 12, 'HOLES');
    addLine(singleDoc, 100, 10, 100, 110, 'BEND');
    const extSingle = extractNestableParts(singleDoc, singleDoc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      excludeNonCuttingLayers: true,
    });
    expect(detectNestMaterialGroups(extSingle.parts).hasMultipleMaterials).toBe(false);

    // Generic CUT + SKAR drawing (fokus-nesting-01) -> hasMultipleMaterials MUST be false
    const cutSkarDoc = createBlankDocument('cut_skar', 'mm');
    cutSkarDoc.layers.push(
      { name: 'CUT', color: '#ff0000', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'SKAR', color: '#0000ff', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    addRect(cutSkarDoc, 0, 0, 200, 120, 'CUT');
    addRect(cutSkarDoc, 300, 0, 160, 100, 'SKAR');
    const extCutSkar = extractNestableParts(cutSkarDoc, cutSkarDoc.entities.map((e) => e.id), { groupHoles: true, attachMarkings: true });
    expect(detectNestMaterialGroups(extCutSkar.parts).hasMultipleMaterials).toBe(false);
  });

  it('Item 2: Parses quantities from part texts, rejects dimensions like 40x20 and hole callouts, and names round discs', () => {
    expect(parsePartTextNameAndQty('ST-01 x2')).toEqual({ name: 'ST-01', qty: 2 });
    expect(parsePartTextNameAndQty('2 x ST-01')).toEqual({ name: 'ST-01', qty: 2 });
    expect(parsePartTextNameAndQty('ST-03 ×3')).toEqual({ name: 'ST-03', qty: 3 });
    expect(parsePartTextNameAndQty('2 stk.')).toEqual({ qty: 2 });
    expect(parsePartTextNameAndQty('AL-02 (4 pcs)')).toEqual({ name: 'AL-02', qty: 4 });
    expect(parsePartTextNameAndQty('IN-05 3 uds.')).toEqual({ name: 'IN-05', qty: 3 });

    // Dimensions and hole callouts must NOT become quantities
    expect(parsePartTextNameAndQty('40x20')).toEqual({});
    expect(parsePartTextNameAndQty('40×20')).toEqual({});
    expect(parsePartTextNameAndQty('40 x 20 mm')).toEqual({});
    expect(parsePartTextNameAndQty('Bracket 40x20')).toEqual({ name: 'Bracket 40x20' });
    expect(parsePartTextNameAndQty('4x Ø10')).toEqual({});
    expect(parsePartTextNameAndQty('2x M6')).toEqual({});
    expect(parsePartTextNameAndQty('Bracket 40x20 x3')).toEqual({ name: 'Bracket 40x20', qty: 3 });

    // End-to-end extraction with rectangles + round discs + paired name/qty texts
    const doc = createBlankDocument('qty_and_discs', 'mm');
    doc.layers.push({ name: 'NOTES', color: '#94a3b8', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    // Rect 1: "ST-01 x2" inside
    addRect(doc, 0, 0, 160, 100, '0');
    addText(doc, 20, 45, 'ST-01 x2', 'NOTES', 10);
    // Rect 2: "2 x ST-02" below
    addRect(doc, 240, 0, 140, 90, '0');
    addText(doc, 260, -18, '2 x ST-02', 'NOTES', 10);
    // Rect 3: "ST-03 ×3" + dimension "40x20" inside (dimension ignored)
    addRect(doc, 460, 0, 150, 90, '0');
    addText(doc, 480, 50, 'ST-03 ×3', 'NOTES', 10);
    addText(doc, 480, 20, '40x20', 'NOTES', 8);
    // Round disc 1: small washer Ø60 with left-aligned text starting near rim (anchor outside circle, center inside!)
    addCircle(doc, 80, 240, 30, '0');
    addCircle(doc, 80, 240, 10, '0');
    addText(doc, 52, 224, 'ST-04 x4', 'NOTES', 10);
    // Round disc 2: Ø50 with text "AL-03" AND "Ø50 mm" dimension near it + separate "2 stk."
    addCircle(doc, 260, 240, 25, '0');
    addText(doc, 242, 200, 'AL-03', 'NOTES', 9);
    addText(doc, 242, 186, '2 stk.', 'NOTES', 8);
    addText(doc, 242, 272, 'Ø50 mm', 'NOTES', 8);

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      excludeNonCuttingLayers: true,
    });
    expect(ext.parts).toHaveLength(5);
    expect(ext.parts[0].partName).toBe('ST-01');
    expect(ext.parts[0].suggestedQty).toBe(2);
    expect(ext.parts[1].partName).toBe('ST-02');
    expect(ext.parts[1].suggestedQty).toBe(2);
    expect(ext.parts[2].partName).toBe('ST-03');
    expect(ext.parts[2].suggestedQty).toBe(3);
    expect(ext.parts[3].partName).toBe('ST-04');
    expect(ext.parts[3].suggestedQty).toBe(4);
    expect(ext.parts[4].partName).toBe('AL-03');
    expect(ext.parts[4].suggestedQty).toBe(2);
  });

  it('Item 3: Filenames include material when multiple exist, avoid consecutive overwrite, and are Windows/Unicode safe', () => {
    // Windows-illegal characters & reserved device names
    expect(sanitizeExportFileSegment('Stål 3 mm', 'mat')).toBe('Stål_3_mm');
    expect(sanitizeExportFileSegment('钢板 3mm', 'mat')).toBe('钢板_3mm');
    expect(sanitizeExportFileSegment('Acero: 2/5 *?<>|"', 'mat')).not.toMatch(/[<>:"/\\|?*]/);
    expect(sanitizeExportFileSegment('CON', 'mat')).not.toMatch(/^CON$/i);
    expect(sanitizeExportFileSegment('PRN.', 'mat')).not.toMatch(/^PRN$/i);
    expect(sanitizeExportFileSegment('LPT1', 'mat')).not.toMatch(/^LPT1$/i);

    const f1 = buildNestExportFileName({ docName: 'workshop-batch', material: 'STEEL_3MM', suffix: 'sheet_1', ext: 'dxf' });
    const f2 = buildNestExportFileName({ docName: 'workshop-batch', material: 'ALU_5MM', suffix: 'sheet_1', ext: 'dxf' });
    expect(f1).toContain('STEEL_3MM');
    expect(f2).toContain('ALU_5MM');
    expect(f1).not.toBe(f2);

    // Consecutive exports never collide
    const used = new Set<string>();
    const a = allocateUniqueNestFileName(f1, used);
    const b = allocateUniqueNestFileName(f1, used);
    const c = allocateUniqueNestFileName(f1.toLowerCase(), used);
    expect(a).toBe(f1);
    expect(b).not.toBe(a);
    expect(c).not.toBe(b);
    expect(c).not.toBe(a);

    // Single material keeps exact existing naming pattern
    const single = buildNestExportFileName({ docName: 'plate', suffix: 'sheet_1', ext: 'dxf' });
    expect(single).toBe('plate_nested_sheet_1.dxf');
  });

  it('Item 4: Doubtful layer counters scale live with part quantities, and dashed bend/engrave lines stay dashed in exported DXF', () => {
    const doc = createBlankDocument('skylt_dashed', 'mm');
    // SKYLT (a sign) says neither cut nor engrave, so Nesting asks about it; GRABADO is engraving in the shared word list.
    doc.settings.ltscale = 2.5;
    doc.settings.linetypeUnits = 'drawing';
    doc.settings.linetypePatterns = { DASHEDX2: [24, -12] };
    doc.layers.push(
      { name: 'ACERO_2MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'SKYLT', color: '#eab308', visible: true, frozen: false, locked: false, linetype: 'DASHED', linetypeName: 'DASHEDX2', lineweight: 0.25, printable: true },
      { name: 'BEND', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    addRect(doc, 0, 0, 200, 120, 'ACERO_2MM');
    addLine(doc, 80, 10, 80, 110, 'SKYLT', 'BYLAYER');
    addLine(doc, 120, 10, 120, 110, 'SKYLT', 'BYLAYER');
    addLine(doc, 20, 60, 180, 60, 'BEND', 'DASHED');

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      excludeNonCuttingLayers: true,
    });
    expect(ext.parts).toHaveLength(1);
    const grabLayer = ext.doubtfulLayers?.find((d) => d.layer === 'SKYLT');
    expect(grabLayer).toBeDefined();
    expect(grabLayer!.open).toBe(2);

    // Scaling by qty = 3 must scale SKYLT open lines from 2 -> 6!
    const scaled = scaleDoubtfulLayersByQty(ext.doubtfulLayers ?? [], new Map([[ext.parts[0].id, 3]]));
    expect(scaled.find((d) => d.layer === 'SKYLT')?.open).toBe(6);

    // Nest with SKYLT kept as marking, export Sheet DXF, and re-parse with parseDxf
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 800,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      attachMarkings: true,
      layerChoices: { SKYLT: 'mark' },
      quantities: { [ext.parts[0].id]: 3 },
      quality: 'fast',
    });
    const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: false });
    expect(built).not.toBeNull();
    const dxfStr = writeDxf(built!.exportDoc);
    const reparsed = parseDxf(dxfStr);

    const grabLayerOut = reparsed.layers.find((l) => l.name === 'SKYLT');
    expect(grabLayerOut?.linetype).toBe('DASHED');
    expect(grabLayerOut?.linetypeName).toBe('DASHEDX2');
    expect(reparsed.settings.ltscale).toBeCloseTo(2.5, 4);

    const grabLines = reparsed.entities.filter((e) => e.type === 'line' && e.layer === 'SKYLT');
    expect(grabLines).toHaveLength(6);
    const bendLines = reparsed.entities.filter((e) => e.type === 'line' && e.layer === 'BEND');
    expect(bendLines).toHaveLength(3);
    expect(bendLines.every((e) => e.linetype === 'DASHED')).toBe(true);
  });

  it('Item 5: Separate sheets per material keeps sheets, PDF, DXF, Apply, and remnant strictly per material with zero double-counting', () => {
    const doc = createBlankDocument('multi_mat_job', 'mm');
    doc.layers.push(
      { name: 'STEEL_3MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'ALU_5MM', color: '#3b82f6', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    const st1 = addRect(doc, 0, 0, 180, 100, 'STEEL_3MM');
    const st2 = addRect(doc, 220, 0, 140, 90, 'STEEL_3MM');
    const al1 = addRect(doc, 0, 200, 160, 110, 'ALU_5MM');
    const al2 = addRect(doc, 220, 200, 120, 80, 'ALU_5MM');

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), { groupHoles: true, attachMarkings: true });
    const det = detectNestMaterialGroups(ext.parts);
    expect(det.hasMultipleMaterials).toBe(true);

    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [st1.id]: 2, [st2.id]: 1, [al1.id]: 3, [al2.id]: 1 },
      materialGroups: det.groups.map((g) => ({ name: g.name, partIds: g.partIds })),
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
    });

    // Total placed = 2 + 1 + 3 + 1 = 7 (zero double counting!)
    expect(res.placedCount).toBe(7);
    expect(res.sheets).toHaveLength(2);
    expect(res.sheets[0].material).toBe('STEEL_3MM');
    expect(res.sheets[0].placedCount).toBe(3);
    expect(res.sheets[1].material).toBe('ALU_5MM');
    expect(res.sheets[1].placedCount).toBe(4);

    // Sheet 0 DXF has ONLY STEEL_3MM parts; Sheet 1 DXF has ONLY ALU_5MM parts
    const dxf0 = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: false })!;
    const dxf1 = buildSheetLocalExportDocument(doc, res, 1, { includeFrames: false, includeLabels: false })!;
    expect(dxf0.exportDoc.entities.every((e) => e.layer === 'STEEL_3MM')).toBe(true);
    expect(dxf0.exportDoc.entities).toHaveLength(3);
    expect(dxf1.exportDoc.entities.every((e) => e.layer === 'ALU_5MM')).toBe(true);
    expect(dxf1.exportDoc.entities).toHaveLength(4);

    // Overview PDF names both materials on their respective pages
    const pdfRaw = new TextDecoder('latin1').decode(
      buildNestOverviewPdf(res, { docName: 'multi_mat_job.dxf', units: 'mm', lang: 'en' }),
    );
    expect(pdfRaw).toContain('STEEL_3MM');
    expect(pdfRaw).toContain('ALU_5MM');

    // Post-Apply shortcut nestSheetsOnlyDoc keeps all 7 parts with zero double-counting
    const shortcutDoc = nestSheetsOnlyDoc(res.doc, '_sheets', { stripLayouts: true });
    expect(shortcutDoc.entities).toHaveLength(7);
    expect(shortcutDoc.entities.filter((e) => e.layer === 'STEEL_3MM')).toHaveLength(3);
    expect(shortcutDoc.entities.filter((e) => e.layer === 'ALU_5MM')).toHaveLength(4);
  });

  it('i18n: All new material & marking strings are translated across all 13 languages with Sie (DE) and usted (ES)', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, trFmt } = await import('@core/i18n');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      expect(trUi('Separate sheets', lang, 'nestMat'), lang).not.toBe('Separate sheets');
      expect(trUi('All on same sheet', lang, 'nestMat'), lang).not.toBe('All on same sheet');
      expect(trUi('Filter parts or layers…', lang, 'nestMat'), lang).not.toBe('Filter parts or layers…');
      expect(trFmt('Qty {n} from text', { n: 3 }, lang, 'nestMat'), lang).toContain('3');
      expect(trFmt('Layer {layer}: left out of cutting files (not cut).', { layer: 'SKYLT' }, lang, 'nestLayers'), lang).toContain('SKYLT');
    }
    const deQuestion = trFmt(
      'Parts are on {count} material layers ({layers}). Nest each material on its own sheet, or all on the same sheet?',
      { count: 2, layers: 'STEEL_3MM, ALU_5MM' },
      'de',
      'nestMat',
    );
    expect(deQuestion).toContain('Sie');
    const esQuestion = trFmt(
      'Parts are on {count} material layers ({layers}). Nest each material on its own sheet, or all on the same sheet?',
      { count: 2, layers: 'STEEL_3MM, ALU_5MM' },
      'es',
      'nestMat',
    );
    expect(esQuestion).toMatch(/desea/i);
  });

  it('UT R1 regressions: NOTAS is not doubtful, multi-sheet titles fit within sheet width, inspectNestExport.left matches totalLeftOut, and skipped/tab strings translate in all 13 langs', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, trFmt } = await import('@core/i18n');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));

    const doc = createBlankDocument('es_reg', 'mm');
    doc.layers.push(
      { name: 'ACERO_3MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'ALUMINIO_5MM', color: '#3b82f6', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'NOTAS', color: '#e2e8f0', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    const p1 = addRect(doc, 0, 0, 200, 120, 'ACERO_3MM');
    addText(doc, 20, 50, 'ST-01 x2', 'NOTAS', 10);
    const p2 = addRect(doc, 300, 0, 180, 110, 'ALUMINIO_5MM');
    addText(doc, 320, 45, 'AL-01 x3', 'NOTAS', 10);

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      excludeNonCuttingLayers: true,
    });
    // Spanish NOTAS layer must NOT appear as a doubtful layer
    expect(ext.doubtfulLayers?.some((d) => d.layer === 'NOTAS')).toBe(false);

    const det = detectNestMaterialGroups(ext.parts);
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [p1.id]: 2, [p2.id]: 3 },
      materialGroups: det.groups.map((g) => ({ name: g.name, partIds: g.partIds })),
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'es',
    });

    // Sheet titles must fit cleanly within their own 600mm sheet width (estimated max glyph width ~0.92 * height)
    const titles = res.addedEntities.filter((e) => res.labelEntityIds.includes(e.id) && e.type === 'text') as TextEntity[];
    expect(titles).toHaveLength(2);
    for (const t of titles) {
      expect(t.text.length * t.height * 0.92).toBeLessThanOrEqual(600);
    }

    // inspectNestExport.left must equal combined res.leftOut across BOTH materials (2 + 3 = 5, not just 2!)
    const info = inspectNestExport(res.doc);
    expect(info.left.texts).toBe(res.leftOut.texts);
    expect(info.left.texts).toBe(5);

    // Skipped reasons, preview aria-label, compact qty tag, Change button, and toolbar tooltips translated in all 13 languages
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      expect(trUi('Annotation text', lang, 'nestSkip'), lang).not.toBe('Annotation text');
      expect(trUi('from text', lang, 'nestMat'), lang).not.toBe('from text');
      expect(trUi('from text', lang, 'nestMat').length, lang).toBeLessThanOrEqual(14);
      expect(trUi('Change', lang, 'nestMat'), lang).not.toBe('Change');
      expect(trUi('Change', lang, 'nestLayers'), lang).not.toBe('Change');
      expect(trFmt('New blank {format} tab', { format: 'F2D' }, lang), lang).not.toContain('New blank');
      expect(trFmt('2D Nesting Preview: {placed} parts on {sheets} sheets', { placed: 5, sheets: 2 }, lang), lang).not.toContain('2D Nesting Preview:');
      expect(trFmt('Save .{format} drawing (Ctrl+S)', { format: 'f2d' }, lang), lang).not.toContain('Save .f2d');
      expect(trUi('More curves: Freehand, CV Spline, Ellip Arc, Blend, Spiral', lang), lang).not.toContain('More curves:');
      expect(trUi('Placed 1 copy', lang), lang).not.toBe('Placed 1 copy');
    }
    // Spanish sheet terminology standardized on "chapa"
    expect(trUi('Sheet Preset', 'es').toLowerCase()).toContain('chapa');
    expect(trUi('Sheet frames', 'es').toLowerCase()).toContain('chapa');
    expect(trUi('Sheet title labels', 'es').toLowerCase()).toContain('chapa');
    expect(trUi('Swap sheet width and height (Landscape / Portrait)', 'es').toLowerCase()).toContain('chapa');
  });

  it('nesting-materialer-03: 2 materials & multiple sheets preserve material & sheet across remnant, Sheets-only, MOVE/COPY of a whole sheet, .f2d save/reopen, CNC single-sheet, PDF, CutList, and 1250x2500 titles', () => {
    const doc = createBlankDocument('multi_mat_n3', 'mm');
    doc.layers.push(
      { name: 'STEEL_3MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'ALU_5MM', color: '#3b82f6', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'HOLES', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    // Steel part 180x110 with hole -> qty 5 on 400x260 = 2 sheets of STEEL_3MM (4 + 1)
    const st = addRect(doc, 0, 0, 180, 110, 'STEEL_3MM');
    addCircle(doc, 40, 55, 10, 'HOLES');
    addText(doc, 20, 120, 'ST-01 x5', '0', 10);
    // Alu part 160x100 with hole -> qty 2 on 400x260 = 1 sheet of ALU_5MM
    const al = addRect(doc, 240, 0, 160, 100, 'ALU_5MM');
    addCircle(doc, 280, 50, 10, 'HOLES');
    addText(doc, 250, 110, 'AL-01 x2', '0', 10);

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), { groupHoles: true, attachMarkings: true });
    const det = detectNestMaterialGroups(ext.parts);
    expect(det.hasMultipleMaterials).toBe(true);

    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 400,
      sheetHeight: 260,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [st.id]: 5, [al.id]: 2 },
      materialGroups: det.groups.map((g) => ({ name: g.name, partIds: g.partIds })),
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });
    expect(res.sheets).toHaveLength(3);
    expect(res.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'STEEL_3MM', 'ALU_5MM']);

    // 1) Sheets-only ("Kun plader") without frames: origin at (0,0), zero frames/labels, materials & sheetBoxes intact
    const sheetsOnly = nestSheetsOnlyDoc(res.doc);
    expect(sheetsOnly.entities.some((e) => e.nestCopy?.role === 'sheet')).toBe(false);
    const splitOnly = splitCutByNestSheet(sheetsOnly, sheetsOnly.entities.map((e) => e.id));
    expect(splitOnly.sheets).toHaveLength(3);
    expect(splitOnly.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'STEEL_3MM', 'ALU_5MM']);
    expect(splitOnly.sheets[0].origin).toEqual({ x: 0, y: 0 });
    expect(splitOnly.rest).toHaveLength(0);

    // 2) MOVE whole ALU_5MM sheet (sheet index 2) via real MOVE command -> origin shifts, material & other sheets untouched
    const aluSheetIds = new Set(
      res.doc.entities.filter((e) => e.nestCopy?.sheet === 2).map((e) => e.id),
    );
    const mvStart = startCommand('MOVE', res.doc, aluSheetIds);
    const mvP1 = handleCommandPoint(mvStart.nextState!, pt(0, 0), res.doc, 1);
    const mvP2 = handleCommandPoint(mvP1.nextState!, pt(150, 90), res.doc, 1);
    const movedDoc = mvP2.docPatch!(res.doc);
    const depthsMoved = getContourDepths(movedDoc);
    const movedCutIds = movedDoc.entities.filter((e) => e.nestCopy?.role === 'part' && depthsMoved.has(e.id)).map((e) => e.id);
    const splitMoved = splitCutByNestSheet(movedDoc, movedCutIds);
    expect(splitMoved.sheets).toHaveLength(3);
    expect(splitMoved.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'STEEL_3MM', 'ALU_5MM']);
    expect(splitMoved.sheets[2].origin).toEqual({
      x: res.sheets[2].originX + 150,
      y: res.sheets[2].originY + 90,
    });

    // 3) COPY whole ALU_5MM sheet via real COPY command -> becomes distinct 4th sheet, keeps ALU_5MM, no part swaps material or sheet
    const aluMovedIds = new Set(movedDoc.entities.filter((e) => e.nestCopy?.sheet === 2).map((e) => e.id));
    const cpStart = startCommand('COPY', movedDoc, aluMovedIds);
    const cpP1 = handleCommandPoint(cpStart.nextState!, pt(0, 0), movedDoc, 1);
    const cpP2 = handleCommandPoint(cpP1.nextState!, pt(0, 340), movedDoc, 1);
    const copiedDoc = cpP2.docPatch!(movedDoc);
    const depthsCopied = getContourDepths(copiedDoc);
    const copiedCutIds = copiedDoc.entities.filter((e) => e.nestCopy?.role === 'part' && depthsCopied.has(e.id)).map((e) => e.id);
    const splitCopied = splitCutByNestSheet(copiedDoc, copiedCutIds);
    expect(splitCopied.sheets).toHaveLength(4);
    expect(splitCopied.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'STEEL_3MM', 'ALU_5MM', 'ALU_5MM']);
    expect(splitCopied.sheets[3].origin).toEqual({
      x: res.sheets[2].originX + 150,
      y: res.sheets[2].originY + 90 + 340,
    });

    // 4) Save & Reopen (.f2d) -> preserves all 4 sheets, origins, and exact materials
    const reopened = deserializeProject(serializeProject(copiedDoc));
    const depthsReopen = getContourDepths(reopened);
    const reopenCutIds = reopened.entities.filter((e) => e.nestCopy?.role === 'part' && depthsReopen.has(e.id)).map((e) => e.id);
    const splitReopen = splitCutByNestSheet(reopened, reopenCutIds);
    expect(splitReopen.sheets).toHaveLength(4);
    expect(splitReopen.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'STEEL_3MM', 'ALU_5MM', 'ALU_5MM']);
    expect(splitReopen.sheets[3].origin).toEqual(splitCopied.sheets[3].origin);

    // 5) CNC G-code for ONE sheet (copied ALU_5MM sheet #4) -> zeroes cleanly inside 400x260 with exact 2 parts + 2 holes
    const targetSheet = splitReopen.sheets[3];
    const localCut = sheetLocalCutDoc(reopened, targetSheet.ids, targetSheet.origin);
    const gcodeRes = exportDocumentToGcode(localCut, targetSheet.ids, {
      cutDepth: 5,
      stepDown: 5,
      feedRate: 800,
      spindleRpm: 12000,
      units: 'mm',
      postProcessor: 'grbl',
      toolDiameter: 3,
      toolNumber: 1,
    });
    expect(gcodeRes.error).toBeUndefined();
    expect(gcodeRes.pathCount).toBe(4); // 2 ALU_5MM outlines + 2 holes
    const sim = simulateGcodeToolpath(gcodeRes.gcode);
    expect(extentOnSheet(cutExtent(sim.segments), 400, 260, 2)).toBe(true);

    // 6) Plot PDF & Stykliste (Cut List) carry material per sheet/part
    const pdfBytes = exportDocumentToPdf(
      reopened,
      { ...reopened.layouts[0], paperSize: 'A4', orientation: 'landscape', showTitleBlock: true },
      { lang: 'en' },
    );
    const pdfStr = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfStr).toContain('STEEL_3MM');
    expect(pdfStr).toContain('ALU_5MM');

    const sheetsOnlyReopen = nestSheetsOnlyDoc(reopened);
    const cutList = generateWoodworkingCutList(sheetsOnlyReopen);
    const matsInCutList = new Set(cutList.rows.map((r) => r.material));
    expect(matsInCutList.has('STEEL_3MM')).toBe(true);
    expect(matsInCutList.has('ALU_5MM')).toBe(true);

    // 7) Remnant + material (a7ae22c51): remnantIds preserved, stock excluded from CAM, material kept on packed parts
    const remDoc = createBlankDocument('remnant_mat_n3', 'mm');
    remDoc.layers.push(
      { name: 'STEEL_3MM', color: '#ef4444', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'REMNANT', color: '#94a3b8', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    const remOutline = addRect(remDoc, 500, 100, 450, 300, 'REMNANT');
    const remPart = addRect(remDoc, 0, 0, 120, 80, 'STEEL_3MM');
    const resolvedRem = resolveNestRemnant(remDoc, remOutline.id);
    expect(resolvedRem.ok).toBe(true);
    if (!resolvedRem.ok) throw new Error('remnant failed');
    const remRes = nestParts2D(remDoc, [remPart.id], {
      sheetWidth: 0,
      sheetHeight: 0,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [remPart.id]: 3 },
      sheetContour: resolvedRem.contour,
      materialLabel: 'STEEL_3MM',
      quality: 'fast',
    });
    expect(remRes.placedCount).toBe(3);
    expect(isCamPartCandidate(remRes.doc, remOutline)).toBe(false);
    const remPacked = remRes.doc.entities.filter((e) => e.nestCopy?.role === 'part');
    expect(remPacked.every((e) => e.nestCopy?.material === 'STEEL_3MM' && e.nestCopy?.remnantIds?.includes(remOutline.id))).toBe(true);
    const remReopened = deserializeProject(serializeProject(remRes.doc));
    const remSplit = splitCutByNestSheet(remReopened, remReopened.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id));
    expect(remSplit.sheets).toHaveLength(1);
    expect(remSplit.sheets[0].material).toBe('STEEL_3MM');
    expect(remSplit.sheets[0].origin).toEqual({ x: 500, y: 100 });

    // 8) Item 3: 1250x2500 mm portrait sheet title stays strictly inside 1250 mm width (no neighbor overlap)
    const bigRes = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 2500,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [st.id]: 2, [al.id]: 2 },
      materialGroups: det.groups.map((g) => ({ name: g.name, partIds: g.partIds })),
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });
    const bigTitles = bigRes.addedEntities.filter((e) => bigRes.labelEntityIds.includes(e.id) && e.type === 'text') as TextEntity[];
    expect(bigTitles).toHaveLength(2);
    for (const t of bigTitles) {
      expect(t.text.length * t.height * 0.92).toBeLessThanOrEqual(1250);
    }
  });

  it('excludes old KERFCOMP toolpaths on a ring while separating two materials onto their own sheets', () => {
    const doc = createBlankDocument('ring-and-plate', 'mm');
    doc.layers.push(
      { name: 'STEEL_3MM', color: '#3b82f6', visible: true, locked: false, frozen: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'ALU_5MM', color: '#10b981', visible: true, locked: false, frozen: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );

    // Ring on STEEL_3MM (outer circle r=42 + concentric hole r=14)
    const ringOuter: CircleEntity = {
      ...makeBaseProps(doc),
      layer: 'STEEL_3MM',
      type: 'circle',
      center: pt(80, 80),
      radius: 42,
    };
    const ringHole: CircleEntity = {
      ...makeBaseProps(doc),
      layer: 'STEEL_3MM',
      type: 'circle',
      center: pt(80, 80),
      radius: 14,
    };
    doc.entities.push(ringOuter, ringHole);

    // Run KERFCOMP on the ring before nesting
    const withKerf = applyKerfToolpathPlan(doc, planKerfToolpaths(doc, [ringOuter.id, ringHole.id], 6));
    const oldKerf = withKerf.entities.filter(isKerfToolpath);
    expect(oldKerf).toHaveLength(2);

    // Add a second part in another material (ALU_5MM)
    const aluPart: PolylineEntity = {
      ...makeBaseProps(withKerf),
      layer: 'ALU_5MM',
      type: 'polyline',
      closed: true,
      vertices: [pt(240, 20), pt(340, 20), pt(340, 100), pt(240, 100)],
    };
    withKerf.entities.push(aluPart);

    const allIds = withKerf.entities.map((e) => e.id);

    // Both direct extraction and composite batch document keep exactly 2 parts and 0 kerf toolpaths
    const extracted = extractNestableParts(withKerf, allIds, { groupHoles: true });
    expect(extracted.parts).toHaveLength(2);
    expect(extracted.parts.some((p) => p.sourceEntityIds.some((id) => oldKerf.some((k) => k.id === id)))).toBe(false);

    const batch = buildCompositeNestDocument(withKerf, allIds, true, [], { groupHoles: true });
    expect(batch.parts).toHaveLength(2);
    expect(batch.parts.find((p) => p.layer === 'STEEL_3MM')?.holes).toHaveLength(1);
    expect(batch.parts.find((p) => p.layer === 'ALU_5MM')?.holes).toHaveLength(0);

    // Material detection sees only STEEL_3MM and ALU_5MM (never CAM_KERF)
    const det = detectNestMaterialGroups(batch.parts);
    expect(det.hasMultipleMaterials).toBe(true);
    expect(det.groups.map((g) => g.name)).toEqual(['STEEL_3MM', 'ALU_5MM']);
    expect(det.groups.map((g) => g.partIds.length)).toEqual([1, 1]);

    // Separate-sheet nesting places 1 part per material sheet and zero kerf toolpaths
    const res = nestParts2D(withKerf, allIds, {
      sheetWidth: 300,
      sheetHeight: 200,
      spacing: 8,
      sheetMargin: 10,
      materialGroups: det.groups.map((g) => ({ name: g.name, partIds: g.partIds })),
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      timeBudgetMs: 300,
    });

    expect(res.placedCount).toBe(2);
    expect(res.sheetsUsed).toBe(2);
    expect(res.leftOut.lines).toBe(0);
    expect(res.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'ALU_5MM']);
    expect(res.sheets.map((s) => s.placedCount)).toEqual([1, 1]);
    expect(res.addedEntities.some(isKerfToolpath)).toBe(false);

    // Each sheet-local DXF contains only its own material and zero kerf toolpaths
    const steelSheet = buildSheetLocalExportDocument(res.doc, res, 0, {
      includeFrames: false,
      includeLabels: false,
    })!;
    const aluSheet = buildSheetLocalExportDocument(res.doc, res, 1, {
      includeFrames: false,
      includeLabels: false,
    })!;
    expect(steelSheet.exportDoc.entities.filter((e) => e.type === 'circle')).toHaveLength(2);
    expect(steelSheet.exportDoc.entities.every((e) => e.layer === 'STEEL_3MM' && !isKerfToolpath(e))).toBe(true);
    expect(aluSheet.exportDoc.entities).toHaveLength(1);
    expect(aluSheet.exportDoc.entities.every((e) => e.layer === 'ALU_5MM' && !isKerfToolpath(e))).toBe(true);

    // Removing originals cleans up the old ring kerf toolpaths too
    const sourceIds = new Set(res.addedEntities.flatMap((e) => e.nestCopy?.sourceIds ?? []));
    const cleaned = withoutSourcesAndKerf(res.doc.entities, sourceIds);
    expect(cleaned.some(isKerfToolpath)).toBe(false);

    // Running KERFCOMP on the packed parts afterwards splits cleanly per material sheet
    const packedIds = res.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const postKerf = applyKerfToolpathPlan(res.doc, planKerfToolpaths(res.doc, packedIds, 6));
    const newKerfIds = postKerf.entities.filter((e) => e.camKerf && !oldKerf.some((k) => k.id === e.id)).map((e) => e.id);
    expect(newKerfIds).toHaveLength(3); // 2 for ring (outer + hole) + 1 for ALU_5MM rectangle
    const split = splitCutByNestSheet(postKerf, newKerfIds);
    expect(split.sheets).toHaveLength(2);
    expect(split.sheets.map((s) => s.material)).toEqual(['STEEL_3MM', 'ALU_5MM']);
    expect(split.sheets.map((s) => s.ids.length)).toEqual([2, 1]);
  });
});

describe('Quantity in a workshop note', () => {
  function sheet(note: string, y = 30) {
    const doc = createBlankDocument('parts', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addRect(doc, 180, 0, 60, 40);
    addText(doc, 5, y, note, '0', 4);
    addText(doc, 182, 20, 'B-02 plade, 3 stk.', '0', 4);
    return doc;
  }
  function parts(doc: CadDocument) {
    return extractNestableParts(doc, doc.entities.map(e => e.id), { attachMarkings: true, groupHoles: true }).parts;
  }
  it.each([30, 86, -10])('reads both labels in one DXF, A at y=%i', y => {
    const doc = parseDxf(writeDxf(sheet('A-01 beslag, 5 stk., buk 90 grader', y)));
    expect(parts(doc).map(p => [p.partName, p.suggestedQty])).toEqual([['A-01 beslag', 5], ['B-02 plade', 3]]);
  });
  it.each(['5 stk.', '5 pcs', '5 Stück', '5 uds.', '5 pièces', '5 pz.', '5 stuks', '5 stk', '5 szt.', '5 peças', '5 st.', '5 adet', '5件'])('reads %s in a note', token => {
    expect(parsePartTextNameAndQty('A-01, ' + token + ', 2 mm')).toEqual({ name: 'A-01', qty: 5 });
  });
  it.each(['A-01, 120 × 80 mm, 3 mm', 'Pos. 5', 'A-01, t=5 mm', 'A-01, 1,5 stk., 2 mm', 'A-01, 1,5 stk.', 'A-01, 2 pcs, 5 pcs', '4x Ø10'])('does not assume a count for %s', text => {
    expect(parsePartTextNameAndQty(text).qty).toBeUndefined();
  });
  it('flags both rows for a shared note, irrespective of drawing order', () => {
    const doc = createBlankDocument('close', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addRect(doc, 0, 100, 120, 80);
    addText(doc, 30, 88, '5 stk.', '0', 4);
    for (const order of [doc.entities, [...doc.entities].reverse()]) {
      expect(parts({ ...doc, entities: order }).map(p => [p.suggestedQty, p.ambiguousQty])).toEqual([[undefined, true], [undefined, true]]);
    }
  });
  it('never gives a note spanning two parts to the one under its centre', () => {
    const doc = createBlankDocument('marks', 'mm');
    addRect(doc, 0, 0, 80, 60);
    addRect(doc, 85, 0, 80, 60);
    addText(doc, 70, 30, 'A-01 bracket, 5 pcs', 'ENGRAVE', 5);
    expect(parts(doc).map(p => [p.suggestedQty, p.ambiguousQty])).toEqual([[undefined, true], [undefined, true]]);
  });
  it('does not pick the first of conflicting marks', () => {
    const doc = sheet('A-01, 5 pcs');
    addText(doc, 20, 50, 'A-01, 7 pcs', '0', 4);
    expect(parts(doc)[0].suggestedQty).toBeUndefined();
    expect(parts(doc)[0].ambiguousQty).toBe(true);
  });
});
