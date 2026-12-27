import { describe, expect, it, beforeEach } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadDocument,
  type CircleEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { pointInPolygon, pt } from '@geom/index';
import { writeDxf } from '@dxf/index';
import {
  buildSheetLocalExportDocument,
  computePartLabelPoint,
  extractNestableParts,
  nestParts2D,
} from './nestingEngine';
import { nestSheetsOnlyDoc } from './nestExport';
import { buildNestOverviewPdf } from './nestOverviewPdf';
import {
  clearNestDialogSettings,
  DEFAULT_NEST_USE_DEDICATED_LAYER,
  nestPartGeomSig,
  nestPartStableKey,
  recallNestDialogSettings,
  reconcileRememberedParts,
  rememberNestDialogSettings,
} from './nestDialogMemory';

function addRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0', color?: string): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer,
    ...(color ? { color } : {}),
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
  doc.entities.push(ent);
  return ent;
}

function addCircle(doc: CadDocument, cx: number, cy: number, r: number, layer = '0', color?: string): CircleEntity {
  const ent: CircleEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'circle',
    layer,
    ...(color ? { color } : {}),
    center: pt(cx, cy),
    radius: r,
  };
  doc.entities.push(ent);
  return ent;
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer = 'NOTES', height = 12): TextEntity {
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

/** Independent DXF group-code reader (layers + entity bboxes & layers). */
function parseDxfIndependently(dxf: string) {
  const lines = dxf.split(/\r?\n/);
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const layers = new Map<string, { color?: number; trueColor?: number; linetype?: string }>();
  const entities: Array<{
    type: string;
    layer: string;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    text?: string;
  }> = [];
  let section: string | null = null;
  let inLayerTable = false;
  let cur: {
    kind: 'layer' | 'entity';
    type?: string;
    name?: string;
    layer?: string;
    color?: number;
    trueColor?: number;
    linetype?: string;
    xs: number[];
    ys: number[];
    r?: number;
    text?: string;
  } | null = null;
  const flush = () => {
    if (!cur) return;
    if (cur.kind === 'layer' && cur.name) {
      layers.set(cur.name, { color: cur.color, trueColor: cur.trueColor, linetype: cur.linetype });
    } else if (cur.kind === 'entity' && cur.type) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      if (cur.type === 'CIRCLE' && cur.xs.length > 0 && cur.r !== undefined) {
        minX = cur.xs[0] - cur.r;
        maxX = cur.xs[0] + cur.r;
        minY = cur.ys[0] - cur.r;
        maxY = cur.ys[0] + cur.r;
      } else if (cur.xs.length > 0) {
        minX = Math.min(...cur.xs);
        maxX = Math.max(...cur.xs);
        minY = Math.min(...cur.ys);
        maxY = Math.max(...cur.ys);
      }
      entities.push({
        type: cur.type,
        layer: cur.layer ?? '0',
        minX,
        minY,
        maxX,
        maxY,
        text: cur.text,
      });
    }
    cur = null;
  };
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'SECTION') {
        section = pairs[i + 1]?.[0] === '2' ? pairs[i + 1][1] : null;
        continue;
      }
      if (v === 'ENDSEC') {
        section = null;
        continue;
      }
      if (section === 'TABLES') {
        if (v === 'TABLE') inLayerTable = pairs[i + 1]?.[1] === 'LAYER';
        else if (v === 'ENDTAB') inLayerTable = false;
        else if (v === 'LAYER' && inLayerTable) cur = { kind: 'layer', xs: [], ys: [] };
      } else if (section === 'ENTITIES') {
        cur = { kind: 'entity', type: v, xs: [], ys: [] };
      }
      continue;
    }
    if (!cur) continue;
    if (cur.kind === 'layer') {
      if (c === '2') cur.name = v;
      else if (c === '62') cur.color = Math.abs(Number(v));
      else if (c === '420') cur.trueColor = Number(v);
      else if (c === '6') cur.linetype = v;
    } else {
      if (c === '8') cur.layer = v;
      else if (c === '10' || c === '11') cur.xs.push(Number(v));
      else if (c === '20' || c === '21') cur.ys.push(Number(v));
      else if (c === '40' && cur.type === 'CIRCLE') cur.r = Number(v);
      else if (c === '1') cur.text = v;
    }
  }
  flush();
  return { layers, entities };
}

describe('fokus-nesting-01 · Red-first regression suite for items 1-6', () => {
  beforeEach(() => clearNestDialogSettings());

  it('Item 1: Sheet DXF keeps part layers and colors (CUT/HOLES, SKAR/HAL), puts sheet frame and labels on separate toggleable layers, and allows optional single-layer NESTED', () => {
    const doc = createBlankDocument('layers_test', 'mm');
    doc.layers.push(
      { name: 'CUT', color: '#ff0000', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'HOLES', color: '#00ff00', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'SKAR', color: '#0000ff', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
      { name: 'HAL', color: '#ffff00', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    );
    addRect(doc, 0, 0, 200, 120, 'CUT');
    addCircle(doc, 100, 60, 15, 'HOLES');
    addRect(doc, 300, 0, 160, 100, 'SKAR');
    addCircle(doc, 380, 50, 12, 'HAL');

    // Default nesting (no outputLayer) preserves CUT, HOLES, SKAR, HAL and their colors
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 800,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      attachMarkings: true,
      layerChoices: { HOLES: 'cut', HAL: 'cut' },
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
    });
    expect(res.placedCount).toBe(2);

    // Export with both frames and labels ON -> each on its own separate layer (NOT both DEFPOINTS!)
    const builtBoth = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: true, includeLabels: true });
    expect(builtBoth).not.toBeNull();
    const parsedBoth = parseDxfIndependently(writeDxf(builtBoth!.exportDoc));
    const partLayers = new Set(parsedBoth.entities.filter((e) => e.type === 'LWPOLYLINE' || e.type === 'CIRCLE').map((e) => e.layer));
    expect(partLayers.has('CUT')).toBe(true);
    expect(partLayers.has('HOLES')).toBe(true);
    expect(partLayers.has('SKAR')).toBe(true);
    expect(partLayers.has('HAL')).toBe(true);

    // Frame and labels must live on distinct non-cutting layers; part layer RGB colors preserved
    const frameEnts = parsedBoth.entities.filter((e) => e.layer === 'NEST_SHEET');
    const labelEnts = parsedBoth.entities.filter((e) => e.layer === 'NEST_LABELS');
    expect(frameEnts.length).toBe(1);
    expect(labelEnts.length).toBeGreaterThanOrEqual(1);
    expect(parsedBoth.layers.get('CUT')?.trueColor).toBe(0xff0000);
    expect(parsedBoth.layers.get('HOLES')?.trueColor).toBe(0x00ff00);
    expect(parsedBoth.layers.get('SKAR')?.trueColor).toBe(0x0000ff);
    expect(parsedBoth.layers.get('HAL')?.trueColor).toBe(0xffff00);
    expect(DEFAULT_NEST_USE_DEDICATED_LAYER).toBe(false);

    // Optional single-layer NESTED mode still works when chosen
    const resNested = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 800,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      attachMarkings: true,
      layerChoices: { HOLES: 'cut', HAL: 'cut' },
      outputLayer: 'NESTED',
      quality: 'fast',
    });
    const builtNested = buildSheetLocalExportDocument(doc, resNested, 0, { includeFrames: false, includeLabels: false })!;
    const parsedNested = parseDxfIndependently(writeDxf(builtNested.exportDoc));
    expect(parsedNested.entities.every((e) => e.layer === 'NESTED')).toBe(true);

    // Toggle frames OFF, labels ON
    const builtLabelsOnly = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: true });
    const parsedLabelsOnly = parseDxfIndependently(writeDxf(builtLabelsOnly!.exportDoc));
    expect(parsedLabelsOnly.entities.filter((e) => e.layer === 'NEST_SHEET')).toHaveLength(0);
    expect(parsedLabelsOnly.entities.filter((e) => e.layer === 'NEST_LABELS').length).toBeGreaterThanOrEqual(1);

    // Toggle frames ON, labels OFF
    const builtFramesOnly = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: true, includeLabels: false });
    const parsedFramesOnly = parseDxfIndependently(writeDxf(builtFramesOnly!.exportDoc));
    expect(parsedFramesOnly.entities.filter((e) => e.layer === 'NEST_SHEET')).toHaveLength(1);
    expect(parsedFramesOnly.entities.filter((e) => e.layer === 'NEST_LABELS')).toHaveLength(0);
  });

  it('Item 2: nestSheetsOnlyDoc matches Sheet DXF coordinates starting at (0,0) and never overlaps multiple sheets', () => {
    const doc = createBlankDocument('zero_origin', 'mm');
    const a = addRect(doc, 0, 0, 200, 120, '0');
    const b = addRect(doc, 0, 200, 180, 100, '0');

    // Single sheet placed far away next to drawing (x=520, y=140)
    const res1 = nestParts2D(doc, [a.id, b.id], {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      origin: { x: 520, y: 140 },
      quality: 'fast',
    });
    const dialogExport = buildSheetLocalExportDocument(doc, res1, 0, { includeFrames: false, includeLabels: false })!;
    const dialogParsed = parseDxfIndependently(writeDxf(dialogExport.exportDoc));
    const shortcutDoc = nestSheetsOnlyDoc(res1.doc, '_sheets', { stripLayouts: true });
    const shortcutParsed = parseDxfIndependently(writeDxf(shortcutDoc));

    const boxOf = (ents: typeof dialogParsed.entities) => ({
      minX: Math.min(...ents.map((e) => e.minX)),
      minY: Math.min(...ents.map((e) => e.minY)),
      maxX: Math.max(...ents.map((e) => e.maxX)),
      maxY: Math.max(...ents.map((e) => e.maxY)),
    });
    const dBox = boxOf(dialogParsed.entities);
    const sBox = boxOf(shortcutParsed.entities);
    expect(sBox.minX).toBeCloseTo(dBox.minX, 3);
    expect(sBox.minY).toBeCloseTo(dBox.minY, 3);
    expect(sBox.maxX).toBeCloseTo(dBox.maxX, 3);
    expect(sBox.maxY).toBeCloseTo(dBox.maxY, 3);
    expect(sBox.minX).toBeCloseTo(5, 3);
    expect(sBox.minY).toBeCloseTo(5, 3);

    // Multi-sheet: Sheet 1 starts at (0,0), Sheet 2 sits to the right, ZERO overlap
    const resMulti = nestParts2D(doc, [a.id], {
      sheetWidth: 250,
      sheetHeight: 160,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [a.id]: 3 },
      origin: { x: 520, y: 140 },
      quality: 'fast',
    });
    expect(resMulti.sheetsUsed).toBe(3);
    const multiDialog = buildSheetLocalExportDocument(doc, resMulti, 'all', { includeFrames: false, includeLabels: false })!;
    const multiShortcut = nestSheetsOnlyDoc(resMulti.doc, '_sheets', { stripLayouts: true });
    const mdParsed = parseDxfIndependently(writeDxf(multiDialog.exportDoc));
    const msParsed = parseDxfIndependently(writeDxf(multiShortcut));
    expect(msParsed.entities).toHaveLength(3);
    const mdBox = boxOf(mdParsed.entities);
    const msBox = boxOf(msParsed.entities);
    expect(msBox.minX).toBeCloseTo(mdBox.minX, 3);
    expect(msBox.minY).toBeCloseTo(mdBox.minY, 3);
    expect(msBox.maxX).toBeCloseTo(mdBox.maxX, 3);
    expect(msBox.maxY).toBeCloseTo(mdBox.maxY, 3);
    // Check pairwise non-overlap of all 3 parts
    for (let i = 0; i < msParsed.entities.length; i++) {
      for (let j = i + 1; j < msParsed.entities.length; j++) {
        const u = msParsed.entities[i];
        const v = msParsed.entities[j];
        const overlaps = u.minX < v.maxX - 1e-3 && u.maxX > v.minX + 1e-3 && u.minY < v.maxY - 1e-3 && u.maxY > v.minY + 1e-3;
        expect(overlaps, `sheet parts ${i} and ${j} must not overlap`).toBe(false);
      }
    }

    // Two separate NEST runs both placed at (0,0) must still be separated cleanly without overlapping!
    const runA = nestParts2D(doc, [a.id], { sheetWidth: 300, sheetHeight: 200, spacing: 5, sheetMargin: 5, origin: { x: 0, y: 0 }, quality: 'fast' });
    const runB = nestParts2D(runA.doc, [b.id], { sheetWidth: 300, sheetHeight: 200, spacing: 5, sheetMargin: 5, origin: { x: 0, y: 0 }, quality: 'fast' });
    const sepParsed = parseDxfIndependently(writeDxf(nestSheetsOnlyDoc(runB.doc, '_sheets', { stripLayouts: true })));
    expect(sepParsed.entities).toHaveLength(2);
    const [e0, e1] = sepParsed.entities;
    const overlapTwoRuns = e0.minX < e1.maxX - 1e-3 && e0.maxX > e1.minX + 1e-3 && e0.minY < e1.maxY - 1e-3 && e0.maxY > e1.minY + 1e-3;
    expect(overlapTwoRuns).toBe(false);
  });

  it('Item 3: Nearby drawing text suggests part name, ambiguous text keeps number, and PDF honors edited names', () => {
    const doc = createBlankDocument('nearby_names', 'mm');
    doc.layers.push({ name: 'NOTES', color: '#94a3b8', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    // Part 1 with unambiguous nearby text below it
    addRect(doc, 0, 0, 200, 120, '0');
    addText(doc, 20, -22, 'Grundplatte A', 'NOTES', 10);

    // Part 2 with unambiguous nearby text above it
    addRect(doc, 320, 0, 160, 100, '0');
    addText(doc, 340, 112, 'Winkel B', 'NOTES', 10);

    // Parts 3 & 4 close together with ONE text sitting right between them -> ambiguous, both keep fallback numbers
    addRect(doc, 0, 300, 120, 80, '0');
    addRect(doc, 160, 300, 120, 80, '0');
    addText(doc, 128, 335, 'Shared Note', 'NOTES', 10);

    // Part 5 with TWO different nearby texts -> ambiguous, keeps fallback number
    addRect(doc, 400, 300, 150, 90, '0');
    addText(doc, 420, 280, 'Name One', 'NOTES', 10);
    addText(doc, 420, 400, 'Name Two', 'NOTES', 10);

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      autoChainOpenContours: true,
      excludeNonCuttingLayers: true,
    });
    expect(ext.parts).toHaveLength(5);
    expect(ext.parts[0].partName).toBe('Grundplatte A');
    expect(ext.parts[1].partName).toBe('Winkel B');
    expect(ext.parts[2].partName).toBeUndefined();
    expect(ext.parts[3].partName).toBeUndefined();
    expect(ext.parts[4].partName).toBeUndefined();

    // PDF uses user-edited override name both on the sheet diagram and in the table
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1000,
      sheetHeight: 600,
      spacing: 5,
      sheetMargin: 5,
      quality: 'fast',
    });
    const customLabels = new Map<string, string>([[ext.parts[2].id, 'CustomBracket']]);
    const pdfRaw = new TextDecoder('latin1').decode(
      buildNestOverviewPdf(res, { docName: 'nearby_names.dxf', units: 'mm', lang: 'en', displayLabelByPartId: customLabels }),
    );
    expect(pdfRaw).toContain('CustomBracket');
    expect(pdfRaw).toContain('Grundplatte A');
    expect(pdfRaw).toContain('Winkel B');
  });

  it('Item 3b: computePartLabelPoint stays inside concave L-shapes and outside ring holes', () => {
    // L-shape whose bbox center (50, 50) lies OUTSIDE the polygon (in the top-right notch)
    const lShape = [pt(0, 0), pt(100, 0), pt(100, 25), pt(25, 25), pt(25, 100), pt(0, 100)];
    expect(pointInPolygon(pt(50, 50), lShape)).toBe(false);
    const lAnchor = computePartLabelPoint(lShape, []);
    expect(pointInPolygon(lAnchor, lShape)).toBe(true);

    // Square ring with large central hole covering the bbox center (50, 50)
    const outer = [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)];
    const hole = [pt(20, 20), pt(80, 20), pt(80, 80), pt(20, 80)];
    const rAnchor = computePartLabelPoint(outer, [hole]);
    expect(pointInPolygon(rAnchor, outer)).toBe(true);
    expect(pointInPolygon(rAnchor, hole)).toBe(false);
  });

  it('Item 4: nestDialogMemory remembers label visibility, per-part quantities/names, and detects changed parts', () => {
    const doc = createBlankDocument('mem_reconcile', 'mm');
    const r1 = addRect(doc, 0, 0, 200, 120, '0');
    const r2 = addRect(doc, 300, 0, 150, 90, '0');
    const ext1 = extractNestableParts(doc, [r1.id, r2.id]);
    const k1 = nestPartStableKey(ext1.parts[0]);
    const k2 = nestPartStableKey(ext1.parts[1]);

    rememberNestDialogSettings('doc-mem', {
      units: 'mm',
      presetId: 'custom',
      sheetWStr: '800',
      sheetHStr: '500',
      sheetTouched: true,
      spacingStr: '5',
      marginStr: '5',
      kerfStr: '0',
      fillSheetMode: false,
      rotationPreset: '90',
      quality: 'balanced',
      gravity: 'bottom-left',
      allowPartInHole: true,
      showPartLabels: false,
      useDedicatedLayer: false,
      includeFramesInDxf: true,
      includeLabelsInDxf: false,
      partStates: {
        [k1]: { qty: 4, enabled: true, rot: '0', customName: 'Bracket A', geomSig: nestPartGeomSig(ext1.parts[0]) },
        [k2]: { qty: 7, enabled: false, rot: '90', geomSig: nestPartGeomSig(ext1.parts[1]) },
      },
      partOrderKeys: [k1, k2],
    });
    const got = recallNestDialogSettings('doc-mem', 'mm');
    expect(got).not.toBeNull();
    expect(got!.showPartLabels).toBe(false);

    // Same parts -> exact restore, changed=false
    const same = reconcileRememberedParts(ext1.parts, got);
    expect(same.changed).toBe(false);
    expect(same.partQty[ext1.parts[0].id]).toBe(4);
    expect(same.partCustomNames[ext1.parts[0].id]).toBe('Bracket A');
    expect(same.partEnabled[ext1.parts[1].id]).toBe(false);
    expect(same.partQty[ext1.parts[1].id]).toBe(7);

    // Resize r2 -> r1 stays qty=4, r2 resets, changed=true
    r2.vertices = [pt(300, 0), pt(500, 0), pt(500, 90), pt(300, 90)];
    const ext2 = extractNestableParts(doc, [r1.id, r2.id]);
    const diff = reconcileRememberedParts(ext2.parts, got);
    expect(diff.changed).toBe(true);
    expect(diff.keptCount).toBe(1);
    expect(diff.modifiedCount).toBe(1);
    expect(diff.partQty[ext2.parts[0].id]).toBe(4);
    expect(diff.partQty[ext2.parts[1].id]).toBeUndefined();
  });

  it('Item 6a: Sheet canvas header, Apply history log, and new UI strings are localized across all 13 languages', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, trFmt } = await import('@core/i18n');
    const { historyLine } = await import('@core/historyMessage');
    const { commandHistoryLine } = await import('@core/commandDisplay');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    const doc = createBlankDocument('i18n_sheet', 'mm');
    addRect(doc, 0, 0, 120, 80, '0');
    const enRes = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 500,
      sheetHeight: 300,
      spacing: 5,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });
    const enLabel = enRes.addedEntities.find((e) => enRes.labelEntityIds.includes(e.id) && e.type === 'text') as TextEntity;
    expect(enLabel.text).toContain('SHEET 1');
    const applyLog = historyLine('NEST: Packed {count} part(s) on {sheets} sheet(s) ({pct}% used).', { count: 4, sheets: 1, pct: '62.5' });
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
        sheetWidth: 500,
        sheetHeight: 300,
        spacing: 5,
        drawSheetLabels: true,
        quality: 'fast',
        lang,
      });
      const label = res.addedEntities.find((e) => res.labelEntityIds.includes(e.id) && e.type === 'text') as TextEntity;
      expect(label.text, `${lang} sheet header should be translated`).not.toContain('SHEET 1');
      expect(label.text, `${lang} sheet header should not contain English 'parts'`).not.toMatch(/\bparts\b/);
      const shownLog = commandHistoryLine(applyLog, lang);
      expect(shownLog, `${lang} apply log should be translated`).not.toBe(applyLog);
      expect(shownLog, `${lang} apply log should not mention Worker`).not.toContain('(Worker)');
      expect(trFmt('Layer {layer}: cut as holes or keep as marking?', { layer: 'HAL' }, lang, 'nestLayers'), lang).toContain('HAL');
      expect(trUi('Answer ↑', lang, 'nestLayers'), lang).not.toBe('Answer ↑');
      expect(trUi('All cuts on one layer (NESTED)', lang), lang).not.toBe('All cuts on one layer (NESTED)');
    }
  });

  it('Item 7-E1: Sheet DXF title regenerates in active language with live renamed part names and singular/plural even when worker produced English title', async () => {
    const { loadAppLanguage } = await import('@core/i18n');
    await Promise.all([loadAppLanguage('fr'), loadAppLanguage('de'), loadAppLanguage('da')]);
    const doc = createBlankDocument('worker_lang', 'mm');
    addRect(doc, 0, 0, 190, 110, 'DECOUPE');
    addText(doc, 20, -24, 'Equerre 1', 'TEXTE', 10);

    // Simulate Web Worker running without loaded non-English locale (produces English SHEET 1 + old name Equerre 1)
    const workerRes = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });
    const partId = workerRes.extractedParts[0].id;
    const partLabelById = new Map([[partId, 'Equerre A']]);

    // Main thread exports DXF in French with live renamed part name
    const builtFr = buildSheetLocalExportDocument(doc, workerRes, 0, {
      includeFrames: true,
      includeLabels: true,
      lang: 'fr',
      partLabelById,
    })!;
    const frDxf = parseDxfIndependently(writeDxf(builtFr.exportDoc));
    const frLabels = frDxf.entities.filter((e) => e.layer === 'NEST_LABELS' && e.type === 'TEXT');
    // French writes the sheet size with a decimal comma, like the rest of the Studio (User Test core-pladerest-01 R1).
    const titleEnt = frLabels.find((e) => (e.text ?? '').includes('600,0'))!;
    expect(titleEnt).toBeDefined();
    expect(titleEnt.text ?? '').not.toContain('SHEET 1');
    expect(titleEnt.text ?? '').not.toMatch(/\bparts\b/);
    expect(titleEnt.text ?? '').toContain('Equerre A');
    expect(titleEnt.text ?? '').not.toContain('Equerre 1');
    // Singular check for 1 part
    expect(titleEnt.text ?? '').toMatch(/1 pi(?:è|\\U\+00E8)ce\b/);

    // Singular check in English too (never "1 parts")
    const builtEn = buildSheetLocalExportDocument(doc, workerRes, 0, {
      includeFrames: false,
      includeLabels: true,
      lang: 'en',
      partLabelById,
    })!;
    const enDxf = parseDxfIndependently(writeDxf(builtEn.exportDoc));
    const enTitle = enDxf.entities.find((e) => e.layer === 'NEST_LABELS' && e.type === 'TEXT' && (e.text ?? '').includes('600.0'))!;
    expect(enTitle.text ?? '').toMatch(/1 part\b/);
    expect(enTitle.text ?? '').not.toMatch(/1 parts\b/);
    expect(enTitle.text ?? '').toContain('Equerre A');

    // Every language uses the same sheet noun in singular and plural SHEET {n} titles, and localizes Nesting tooltips
    const { SUPPORTED_APP_LANGUAGES, trUi } = await import('@core/i18n');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const s1 = trUi('SHEET {n} — {w}×{h} {units} · 1 part · {pct}% used', lang, 'nest');
      const sN = trUi('SHEET {n} — {w}×{h} {units} · {count} parts · {pct}% used', lang, 'nest');
      expect(s1.split(' ')[0], `${lang} singular/plural sheet noun mismatch: "${s1}" vs "${sN}"`).toBe(sN.split(' ')[0]);
      if (lang !== 'en') {
        expect(trUi('Select one or more {ext} part files', lang), lang).not.toBe('Select one or more {ext} part files');
        expect(trUi('Set quantity of all parts to {qty}', lang), lang).not.toBe('Set quantity of all parts to {qty}');
        expect(trUi('SHEET {n} · 1 part · {pct}% used', lang), lang).not.toBe('SHEET {n} · 1 part · {pct}% used');
        expect(trUi('Cleared 1 added file.', lang), lang).not.toBe('Cleared 1 added file.');
      }
    }
  });
});
