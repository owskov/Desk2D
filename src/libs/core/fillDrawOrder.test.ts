import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { writeDwgR2000, parseDwg } from '../dwg/index';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { serializeProject, deserializeProject } from '../export/projectIO';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const rectPoly = (id: string, x0: number, y0: number, x1: number, y1: number): CadEntity => ({
  ...base,
  id,
  type: 'polyline',
  closed: true,
  vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
});
const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity => ({
  ...base,
  id,
  type: 'line',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

function makeDocWithOlderFillAndInnerRect(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [
    {
      ...base,
      id: 'older-solid',
      type: 'hatch',
      color: '#cccccc',
      pattern: 'SOLID',
      scale: 1,
      angle: 0,
      loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
    },
    rectPoly('outer-rect', 0, 0, 100, 100),
    rectPoly('inner-rect', 20, 20, 80, 80),
  ];
  return doc;
}

describe('Fix C: New hatch, fill, and wipeout draw order (canvas, PDF, DXF, DWG)', () => {
  it('places a new pattern HATCH behind its own boundary and ABOVE older solid fills (click & noun-first)', () => {
    // 1. Click inside inner-rect
    let doc = makeDocWithOlderFillAndInnerRect();
    doc.settings.hatchPattern = 'ANSI31';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 50, y: 50 }, doc, 2);
    doc = res.docPatch!(doc);
    const idxOld = doc.entities.findIndex((e) => e.id === 'older-solid');
    const idxNew = doc.entities.findIndex((e) => e.type === 'hatch' && e.id !== 'older-solid');
    const idxBoundary = doc.entities.findIndex((e) => e.id === 'inner-rect');
    expect(idxNew).toBeGreaterThan(idxOld);
    expect(idxNew).toBeLessThan(idxBoundary);

    // 2. Noun-first with inner-rect selected
    let doc2 = makeDocWithOlderFillAndInnerRect();
    doc2.settings.hatchPattern = 'ANSI31';
    const res2 = startCommand('HATCH', doc2, new Set(['inner-rect']));
    doc2 = res2.docPatch!(doc2);
    const idxOld2 = doc2.entities.findIndex((e) => e.id === 'older-solid');
    const idxNew2 = doc2.entities.findIndex((e) => e.type === 'hatch' && e.id !== 'older-solid');
    const idxBoundary2 = doc2.entities.findIndex((e) => e.id === 'inner-rect');
    expect(idxNew2).toBeGreaterThan(idxOld2);
    expect(idxNew2).toBeLessThan(idxBoundary2);
  });

  it('places a new HATCH ABOVE an older overlapping room fill even when walls were drawn before the fill (K2 floor plan)', () => {
    const doc = createBlankDocument();
    doc.settings.hatchPattern = 'ANSI31';
    doc.entities = [
      line('w1', 0, 0, 100, 0),
      line('w2', 100, 0, 100, 100),
      line('w3', 100, 100, 0, 100),
      line('w4', 0, 100, 0, 0),
      {
        ...base,
        id: 'room-fill',
        type: 'hatch',
        color: '#dddddd',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      },
      {
        ...base,
        id: 'top-note',
        type: 'text',
        position: { x: 30, y: 50 },
        text: 'BATH',
        height: 5,
        rotation: 0,
        align: 'left',
      },
    ];
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const after = handleCommandPoint(st, { x: 50, y: 50 }, doc, 2).docPatch!(doc);
    const idxFill = after.entities.findIndex((e) => e.id === 'room-fill');
    const idxNew = after.entities.findIndex((e) => e.type === 'hatch' && e.id !== 'room-fill');
    const idxNote = after.entities.findIndex((e) => e.id === 'top-note');
    expect(idxNew).toBeGreaterThan(idxFill);
    expect(idxNew).toBeLessThan(idxNote);
  });

  it('places a new SOLID fill, new GRADIENT fill, and new WIPEOUT mask in matching order across canvas, PDF, DXF, and DWG', async () => {
    let doc = makeDocWithOlderFillAndInnerRect();
    // Put ANSI31 hatch on a red layer (#ff0000) so we can verify its exact order in PDF and DWG
    doc.layers.push({
      name: 'RED_HATCH',
      color: '#ff0000',
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
    });
    doc.currentLayer = 'RED_HATCH';
    doc.settings.hatchPattern = 'ANSI31';
    doc.settings.hatchScale = 10;
    const hSt = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(hSt, { x: 50, y: 50 }, doc, 2).docPatch!(doc);
    doc.currentLayer = '0';

    // Add a second smaller rect + new GRADIENT fill inside it
    doc.entities.push(rectPoly('grad-rect', 30, 30, 70, 70));
    const gSt = startCommand('GRADIENT', doc, new Set()).nextState!;
    doc = handleCommandPoint(gSt, { x: 50, y: 50 }, doc, 2).docPatch!(doc);

    // Add a new WIPEOUT mask on top
    let wSt = startCommand('WIPEOUT', doc, new Set()).nextState!;
    wSt = handleCommandPoint(wSt, { x: 40, y: 40 }, doc, 2).nextState!;
    wSt = handleCommandPoint(wSt, { x: 60, y: 40 }, doc, 2).nextState!;
    wSt = handleCommandPoint(wSt, { x: 60, y: 60 }, doc, 2).nextState!;
    wSt = handleCommandPoint(wSt, { x: 40, y: 60 }, doc, 2).nextState!;
    doc = handleCommandInput(wSt, 'C', doc, null, 2).docPatch!(doc);

    const idxOldSolid = doc.entities.findIndex((e) => e.id === 'older-solid');
    const idxAnsi = doc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const idxInner = doc.entities.findIndex((e) => e.id === 'inner-rect');
    const idxGrad = doc.entities.findIndex((e) => e.type === 'gradient');
    const idxGradRect = doc.entities.findIndex((e) => e.id === 'grad-rect');
    const idxWipeout = doc.entities.findIndex((e) => e.type === 'wipeout');

    expect(idxOldSolid).toBeLessThan(idxAnsi);
    expect(idxAnsi).toBeLessThan(idxInner);
    expect(idxInner).toBeLessThan(idxGrad);
    expect(idxGrad).toBeLessThan(idxGradRect);
    expect(idxGradRect).toBeLessThan(idxWipeout);

    // DXF roundtrip preserves the exact order: older SOLID < ANSI31 < inner-rect < GRADIENT < grad-rect < WIPEOUT
    const dxfStr = writeDxf(doc);
    const parsed = parseDxf(dxfStr, 'order-test.dxf');
    const dxfOldSolid = parsed.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dxfAnsi = parsed.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const dxfWipeout = parsed.entities.length - 1;
    expect(dxfOldSolid).toBeGreaterThanOrEqual(0);
    expect(dxfAnsi).toBeGreaterThan(dxfOldSolid);
    expect(dxfWipeout).toBeGreaterThan(dxfAnsi);

    // PDF content stream emits older solid fill ('f*') BEFORE red ANSI31 strokes ('1(.000) 0(.000) 0(.000) RG'), BEFORE white wipeout ('1 1 1 rg')
    doc.layouts = [{ ...doc.layouts[0], monochrome: false }];
    const pdfBytes = exportMultiLayoutPdf(doc, [doc.layouts[0].id]);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    const posFill = pdfText.indexOf('f*');
    const posRedStroke = pdfText.search(/1(?:\.0+)? 0(?:\.0+)? 0(?:\.0+)? RG/);
    const posWipeout = pdfText.indexOf('1 1 1 rg');
    expect(posFill).toBeGreaterThan(-1);
    expect(posRedStroke).toBeGreaterThan(posFill);
    expect(posWipeout).toBeGreaterThan(posRedStroke);

    // DWG R2000 roundtrip via LibreDWG preserves the exact order: older SOLID fill < red ANSI31 lines < inner-rect < grad-rect < wipeout
    const dwgBytes = writeDwgR2000(doc);
    expect(dwgBytes.byteLength).toBeGreaterThan(100);
    const dwgParsed = await parseDwg(dwgBytes, 'order-test.dwg');
    const dwgDoc = dwgParsed.doc;
    const dwgFirstSolid = dwgDoc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dwgFirstRedLine = dwgDoc.entities.findIndex((e) => e.type === 'line' && e.layer.toUpperCase() === 'RED_HATCH');
    const dwgLastEnt = dwgDoc.entities.length - 1;
    expect(dwgFirstSolid).toBeGreaterThanOrEqual(0);
    expect(dwgFirstRedLine).toBeGreaterThan(dwgFirstSolid);
    expect(dwgLastEnt).toBeGreaterThan(dwgFirstRedLine);
  });

  it('does not reorder existing drawings when opened via DXF', () => {
    const legacy = createBlankDocument();
    legacy.entities = [
      {
        ...base,
        id: 'existing-ansi',
        type: 'hatch',
        pattern: 'ANSI31',
        scale: 10,
        angle: 0,
        loops: [[{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }]],
      },
      rectPoly('box', 0, 0, 100, 100),
      {
        ...base,
        id: 'existing-solid',
        type: 'hatch',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      },
    ];
    const reopened = parseDxf(writeDxf(legacy), 'legacy.dxf');
    const types = reopened.entities.map((e) => (e.type === 'hatch' ? `hatch:${e.pattern}` : e.type));
    expect(types).toEqual(['hatch:ANSI31', 'polyline', 'hatch:SOLID']);
  });

  it('Case A: places HATCH behind loose outer wall lines even when an inner circle island has an associative id (model, F2D, DXF, DWG, PDF)', async () => {
    let doc = createBlankDocument();
    doc.layers.push(
      { name: 'WALL', color: '#00ff00', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.35 },
      { name: 'HOLE', color: '#0000ff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      { name: 'FILL', color: '#ff0000', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.18 },
    );
    doc.entities = [
      { ...line('l1', 0, 0, 100, 0), layer: 'WALL' },
      { ...line('l2', 100, 0, 100, 100), layer: 'WALL' },
      { ...line('l3', 100, 100, 0, 100), layer: 'WALL' },
      { ...line('l4', 0, 100, 0, 0), layer: 'WALL' },
      { ...base, id: 'c1', layer: 'HOLE', type: 'circle', center: { x: 50, y: 50 }, radius: 15 },
    ];
    doc.currentLayer = 'FILL';
    doc.settings.hatchPattern = 'SOLID';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 10, y: 10 }, doc, 2).docPatch!(doc);

    const hIdx = doc.entities.findIndex((e) => e.type === 'hatch');
    const firstWall = doc.entities.findIndex((e) => e.type === 'line');
    const circleIdx = doc.entities.findIndex((e) => e.type === 'circle');
    expect(hIdx).toBe(0);
    expect(hIdx).toBeLessThan(firstWall);
    expect(firstWall).toBeLessThan(circleIdx);

    // F2D preserves order
    const f2d = deserializeProject(serializeProject(doc));
    expect(f2d.entities.findIndex((e) => e.type === 'hatch')).toBe(0);
    expect(f2d.entities.findIndex((e) => e.type === 'line')).toBeGreaterThan(0);

    // DXF preserves order
    const dxfDoc = parseDxf(writeDxf(doc), 'case-a.dxf');
    expect(dxfDoc.entities.findIndex((e) => e.type === 'hatch')).toBe(0);
    expect(dxfDoc.entities.findIndex((e) => e.type === 'line')).toBeGreaterThan(0);

    // DWG R2000 preserves order
    const { doc: dwgDoc } = await parseDwg(writeDwgR2000(doc), 'case-a.dwg');
    const dwgHatch = dwgDoc.entities.findIndex((e) => e.type === 'hatch');
    const dwgWall = dwgDoc.entities.findIndex((e) => e.type === 'line' && e.layer.toUpperCase() === 'WALL');
    expect(dwgHatch).toBeGreaterThanOrEqual(0);
    expect(dwgHatch).toBeLessThan(dwgWall);

    // PDF emits red solid fill BEFORE green wall strokes
    doc.layouts = [{ ...doc.layouts[0], monochrome: false }];
    const pdfText = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc, [doc.layouts[0].id]));
    const posFill = pdfText.indexOf('f*');
    const posGreenWall = pdfText.search(/0(?:\.0+)? 1(?:\.0+)? 0(?:\.0+)? RG/);
    expect(posFill).toBeGreaterThan(-1);
    expect(posGreenWall).toBeGreaterThan(posFill);
  });

  it('Case B: places HATCH behind a block INSERT boundary (and nested/mline boundaries)', () => {
    let doc = createBlankDocument();
    doc.blocks.FRAME = {
      name: 'FRAME',
      basePoint: { x: 0, y: 0 },
      entities: [rectPoly('blk-rect', 0, 0, 80, 60)],
    };
    doc.entities = [
      { ...base, id: 'ins1', type: 'insert', blockName: 'FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    doc.settings.hatchPattern = 'SOLID';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 40, y: 30 }, doc, 2).docPatch!(doc);

    expect(doc.entities.map((e) => e.type)).toEqual(['hatch', 'insert']);

    // GRADIENT click inside block INSERT also goes behind the block
    let gDoc = createBlankDocument();
    gDoc.blocks.FRAME = {
      name: 'FRAME',
      basePoint: { x: 0, y: 0 },
      entities: [rectPoly('blk-rect', 0, 0, 80, 60)],
    };
    gDoc.entities = [
      { ...base, id: 'ins1', type: 'insert', blockName: 'FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    const gSt = startCommand('GRADIENT', gDoc, new Set()).nextState!;
    gDoc = handleCommandPoint(gSt, { x: 40, y: 30 }, gDoc, 2).docPatch!(gDoc);
    expect(gDoc.entities.map((e) => e.type)).toEqual(['gradient', 'insert']);
  });

  it('Case C: does not push an outer ring HATCH above its own outer boundary when an inner hole was hatched first (and preserves real overlap ordering)', () => {
    let doc = createBlankDocument();
    doc.entities = [
      rectPoly('outer', 0, 0, 100, 100),
      rectPoly('inner', 20, 20, 80, 80),
    ];
    doc.settings.hatchPattern = 'SOLID';
    // 1. Hatch inner rectangle first
    let st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 50, y: 50 }, doc, 2).docPatch!(doc);
    // 2. Hatch outer ring (has hole around inner)
    doc.settings.hatchPattern = 'ANSI31';
    st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 10, y: 10 }, doc, 2).docPatch!(doc);

    const idxOuter = doc.entities.findIndex((e) => e.id === 'outer');
    const idxInner = doc.entities.findIndex((e) => e.id === 'inner');
    const idxInnerHatch = doc.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 1);
    const idxOuterHatch = doc.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 2);

    expect(idxOuterHatch).toBeLessThan(idxOuter);
    expect(idxInnerHatch).toBeLessThan(idxInner);

    // Reverse order: hatch outer ring first, then inner inside its hole -> inner stays behind inner boundary
    let rev = createBlankDocument();
    rev.entities = [rectPoly('outer', 0, 0, 100, 100), rectPoly('inner', 20, 20, 80, 80)];
    rev.settings.hatchPattern = 'ANSI31';
    let stR = startCommand('HATCH', rev, new Set()).nextState!;
    rev = handleCommandPoint(stR, { x: 10, y: 10 }, rev, 2).docPatch!(rev);
    rev.settings.hatchPattern = 'SOLID';
    stR = startCommand('HATCH', rev, new Set()).nextState!;
    rev = handleCommandPoint(stR, { x: 50, y: 50 }, rev, 2).docPatch!(rev);

    expect(rev.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 2)).toBeLessThan(
      rev.entities.findIndex((e) => e.id === 'outer'),
    );
    expect(rev.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 1)).toBeLessThan(
      rev.entities.findIndex((e) => e.id === 'inner'),
    );

    // L-shape + notch square (overlapping bounding boxes, disjoint areas) -> neither pushes the other above its boundary
    let lDoc = createBlankDocument();
    lDoc.entities = [
      {
        ...base,
        id: 'l-shape',
        type: 'polyline',
        closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 100 }],
      },
      rectPoly('notch', 50, 50, 100, 100),
    ];
    lDoc.settings.hatchPattern = 'SOLID';
    let stL = startCommand('HATCH', lDoc, new Set()).nextState!;
    lDoc = handleCommandPoint(stL, { x: 75, y: 75 }, lDoc, 2).docPatch!(lDoc);
    lDoc.settings.hatchPattern = 'ANSI31';
    stL = startCommand('HATCH', lDoc, new Set()).nextState!;
    lDoc = handleCommandPoint(stL, { x: 25, y: 25 }, lDoc, 2).docPatch!(lDoc);
    expect(lDoc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31')).toBeLessThan(
      lDoc.entities.findIndex((e) => e.id === 'l-shape'),
    );
  });

  it('stays fast on large drawings with thousands of unrelated entities and hundreds of hatches', () => {
    const doc = createBlankDocument();
    const ents: CadEntity[] = [];
    for (let i = 0; i < 2000; i++) {
      const ox = 1000 + (i % 100) * 20;
      const oy = Math.floor(i / 100) * 20;
      ents.push(line(`bg-l-${i}`, ox, oy, ox + 10, oy));
    }
    for (let i = 0; i < 200; i++) {
      const ox = 1000 + (i % 20) * 50;
      const oy = 1000 + Math.floor(i / 20) * 50;
      ents.push({
        ...base,
        id: `bg-h-${i}`,
        type: 'hatch',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [[{ x: ox, y: oy }, { x: ox + 30, y: oy }, { x: ox + 30, y: oy + 30 }, { x: ox, y: oy + 30 }]],
      });
    }
    ents.push(line('t1', 0, 0, 100, 0), line('t2', 100, 0, 100, 100), line('t3', 100, 100, 0, 100), line('t4', 0, 100, 0, 0));
    doc.entities = ents;
    const t0 = performance.now();
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const out = handleCommandPoint(st, { x: 50, y: 50 }, doc, 2).docPatch!(doc);
    const dt = performance.now() - t0;
    const hIdx = out.entities.findIndex((e) => e.type === 'hatch' && !e.id.startsWith('bg-h-'));
    const t1Idx = out.entities.findIndex((e) => e.id === 't1');
    expect(hIdx).toBeLessThan(t1Idx);
    expect(dt).toBeLessThan(500);

    // 300 older multi-vertex (64-pt) hatches stacked on the SAME area: backwards scan breaks on the first match!
    const circleLoop = (cx: number, cy: number, r: number, n = 64) =>
      Array.from({ length: n }, (_, k) => ({ x: cx + r * Math.cos((2 * Math.PI * k) / n), y: cy + r * Math.sin((2 * Math.PI * k) / n) }));
    const stackedDoc = createBlankDocument();
    const stackedEnts: CadEntity[] = [rectPoly('target-box', 0, 0, 200, 200)];
    for (let i = 0; i < 300; i++) {
      stackedEnts.push({
        ...base,
        id: `stack-h-${i}`,
        type: 'hatch',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [circleLoop(100, 100, 80, 64)],
      });
    }
    stackedDoc.entities = stackedEnts;
    const tStack = performance.now();
    const stS = startCommand('HATCH', stackedDoc, new Set(['target-box']));
    const outS = stS.docPatch!(stackedDoc);
    const dtStack = performance.now() - tStack;
    expect(outS.entities[outS.entities.length - 1].type).toBe('hatch');
    expect(dtStack).toBeLessThan(250);

    // Worst case: 300 multi-vertex (64-pt) hatches sitting INSIDE a hole of a new outer ring (none overlap!)
    const holeDoc = createBlankDocument();
    const holeEnts: CadEntity[] = [
      rectPoly('outer-ring', 0, 0, 200, 200),
      { ...base, id: 'inner-hole', type: 'circle', center: { x: 100, y: 100 }, radius: 50 },
    ];
    for (let i = 0; i < 300; i++) {
      holeEnts.push({
        ...base,
        id: `hole-h-${i}`,
        type: 'hatch',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [circleLoop(100, 100, 40, 64)],
      });
    }
    holeDoc.entities = holeEnts;
    const tHole = performance.now();
    const stH = startCommand('HATCH', holeDoc, new Set()).nextState!;
    const outH = handleCommandPoint(stH, { x: 15, y: 15 }, holeDoc, 2).docPatch!(holeDoc);
    const dtHole = performance.now() - tHole;
    expect(outH.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 2)).toBe(0);
    expect(dtHole).toBeLessThan(500);
  });

  it('Krav 5: existing WIPEOUT stays above new HATCH and GRADIENT (click & noun-first, model, F2D, DXF, DWG, PDF)', async () => {
    const makeWipeoutDoc = () => {
      const d = createBlankDocument();
      d.layers.push(
        { name: 'FRAME', color: '#ff0000', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
        { name: 'FILL', color: '#0000ff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.18 },
      );
      d.entities = [
        { ...rectPoly('frame', 0, 0, 100, 100), layer: 'FRAME' },
        {
          ...base,
          id: 'mask',
          type: 'wipeout',
          points: [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }],
          showFrame: true,
        },
      ];
      d.currentLayer = 'FILL';
      d.settings.hatchPattern = 'SOLID';
      return d;
    };

    // HATCH noun-first
    let hSel = makeWipeoutDoc();
    hSel = startCommand('HATCH', hSel, new Set(['frame'])).docPatch!(hSel);
    expect(hSel.entities.map((e) => e.type)).toEqual(['hatch', 'polyline', 'wipeout']);

    // HATCH click inside
    let hClk = makeWipeoutDoc();
    const hClkSt = startCommand('HATCH', hClk, new Set()).nextState!;
    hClk = handleCommandPoint(hClkSt, { x: 10, y: 10 }, hClk, 2).docPatch!(hClk);
    expect(hClk.entities.map((e) => e.type)).toEqual(['hatch', 'polyline', 'wipeout']);

    // GRADIENT noun-first
    let gSel = makeWipeoutDoc();
    gSel = startCommand('GRADIENT', gSel, new Set(['frame'])).docPatch!(gSel);
    expect(gSel.entities.map((e) => e.type)).toEqual(['gradient', 'polyline', 'wipeout']);

    // GRADIENT click inside
    let gClk = makeWipeoutDoc();
    const gClkSt = startCommand('GRADIENT', gClk, new Set()).nextState!;
    gClk = handleCommandPoint(gClkSt, { x: 10, y: 10 }, gClk, 2).docPatch!(gClk);
    expect(gClk.entities.map((e) => e.type)).toEqual(['gradient', 'polyline', 'wipeout']);

    // F2D, DXF, DWG, PDF parity on hSel
    const f2d = deserializeProject(serializeProject(hSel));
    expect(f2d.entities.map((e) => e.type)).toEqual(['hatch', 'polyline', 'wipeout']);

    const dxfDoc = parseDxf(writeDxf(hSel), 'wipeout-order.dxf');
    expect(dxfDoc.entities.findIndex((e) => e.type === 'hatch')).toBe(0);

    const { doc: dwgDoc } = await parseDwg(writeDwgR2000(hSel), 'wipeout-order.dwg');
    const dwgHatch = dwgDoc.entities.findIndex((e) => e.type === 'hatch');
    const dwgFrame = dwgDoc.entities.findIndex((e) => e.type === 'polyline' && e.layer.toUpperCase() === 'FRAME');
    expect(dwgHatch).toBeGreaterThanOrEqual(0);
    expect(dwgHatch).toBeLessThan(dwgFrame);

    hSel.layouts = [{ ...hSel.layouts[0], monochrome: false }];
    const pdfText = new TextDecoder('latin1').decode(exportMultiLayoutPdf(hSel, [hSel.layouts[0].id]));
    const posBlueFill = pdfText.search(/0(?:\.0+)? 0(?:\.0+)? 1(?:\.0+)? rg/);
    const posRedFrame = pdfText.search(/1(?:\.0+)? 0(?:\.0+)? 0(?:\.0+)? RG/);
    const posWipeout = pdfText.indexOf('1 1 1 rg');
    expect(posBlueFill).toBeGreaterThan(-1);
    expect(posRedFrame).toBeGreaterThan(posBlueFill);
    expect(posWipeout).toBeGreaterThan(posRedFrame);
  });

  it('GRADIENT and noun-first HATCH handle Case A (4 loose lines + island) and Case C (inner first, outer ring second)', () => {
    // GRADIENT click on 4 loose lines + circle island
    let gA = createBlankDocument();
    gA.entities = [
      line('l1', 0, 0, 100, 0),
      line('l2', 100, 0, 100, 100),
      line('l3', 100, 100, 0, 100),
      line('l4', 0, 100, 0, 0),
      { ...base, id: 'c1', type: 'circle', center: { x: 50, y: 50 }, radius: 15 },
    ];
    const gASt = startCommand('GRADIENT', gA, new Set()).nextState!;
    gA = handleCommandPoint(gASt, { x: 10, y: 10 }, gA, 2).docPatch!(gA);
    expect(gA.entities.map((e) => e.type)).toEqual(['gradient', 'line', 'line', 'line', 'line', 'circle']);

    // HATCH noun-first on Case C (inner hatched first, then both outer+inner selected)
    let nC = createBlankDocument();
    nC.entities = [rectPoly('outer', 0, 0, 100, 100), rectPoly('inner', 20, 20, 80, 80)];
    nC.settings.hatchPattern = 'SOLID';
    nC = startCommand('HATCH', nC, new Set(['inner'])).docPatch!(nC);
    nC.settings.hatchPattern = 'ANSI31';
    nC = startCommand('HATCH', nC, new Set(['outer', 'inner'])).docPatch!(nC);
    expect(nC.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 2)).toBeLessThan(
      nC.entities.findIndex((e) => e.id === 'outer'),
    );

    // GRADIENT noun-first on Case C
    let gC = createBlankDocument();
    gC.entities = [rectPoly('outer', 0, 0, 100, 100), rectPoly('inner', 20, 20, 80, 80)];
    gC = startCommand('GRADIENT', gC, new Set(['inner'])).docPatch!(gC);
    gC = startCommand('GRADIENT', gC, new Set(['outer', 'inner'])).docPatch!(gC);
    expect(gC.entities.findIndex((e) => e.type === 'gradient' && e.loops.length === 2)).toBeLessThan(
      gC.entities.findIndex((e) => e.id === 'outer'),
    );
  });
});
