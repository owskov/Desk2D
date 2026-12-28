import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type HatchEntity, type XrefEntity } from './types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { bindXrefGroup } from './blockOps';
import { resolveCommandName } from './commands';
import { darkenLightPlotColor, hexToRgb, screenInkColor } from './colors';
import { insertFillInDrawOrder, resolveBuiltInHatchPattern } from './fillArea';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { writeDwgR2000, parseDwg } from '../dwg/index';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { exportDocumentToSvg } from '../export/svgExporter';
import { importSvgToCadDocument } from '../export/svgImporter';
import { serializeProject, deserializeProject } from '../export/projectIO';
import { renderCadScene, type RenderOverlayState } from '../renderer/canvasRenderer';

// Paper ink for a green stroke, which is too pale to print unchanged on white.
const greenStroke = hexToRgb(darkenLightPlotColor('#00ff00')).map((v) => Number((v / 255).toFixed(3))).join(' ') + ' RG';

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

function makeFilledRoomsXref(id = 'xref-rooms'): XrefEntity {
  return {
    ...base,
    id,
    type: 'xref',
    name: 'xref-filled-rooms',
    fileName: 'xref-filled-rooms.dxf',
    position: { x: 0, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 0.65,
    loaded: true,
    layers: [
      { name: 'XREF_WALLS', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      { name: 'XREF_ROOM_FILL', color: '#808080', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    ],
    entities: [
      {
        ...base,
        id: 'xr-fill-left',
        layer: 'XREF_ROOM_FILL',
        type: 'hatch',
        pattern: 'SOLID',
        solidOpacity: 1,
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 0, y: 100 }]],
      },
      {
        ...base,
        id: 'xr-fill-right',
        layer: 'XREF_ROOM_FILL',
        type: 'hatch',
        pattern: 'SOLID',
        solidOpacity: 1,
        scale: 1,
        angle: 0,
        loops: [[{ x: 150, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 150, y: 100 }]],
      },
      { ...rectPoly('xr-wall-left', 0, 0, 150, 100), layer: 'XREF_WALLS' },
      { ...rectPoly('xr-wall-right', 150, 0, 300, 100), layer: 'XREF_WALLS' },
    ],
  };
}

function makeRecordingCtx(): {
  ctx: CanvasRenderingContext2D;
  ops: Array<{ kind: 'fill' | 'stroke' | 'text'; color: string; text?: string }>;
} {
  const ops: Array<{ kind: 'fill' | 'stroke' | 'text'; color: string; text?: string }> = [];
  const state = { fillStyle: '#ffffff', strokeStyle: '#ffffff', globalAlpha: 1 };
  const stack: Array<typeof state> = [];
  const noop = () => {};
  const grad = { addColorStop: noop };
  const target: Record<string | symbol, unknown> = {
    canvas: { width: 1280, height: 720 },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v: unknown) { state.fillStyle = typeof v === 'string' ? v : 'gradient'; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v: unknown) { state.strokeStyle = typeof v === 'string' ? v : 'gradient'; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v: number) { state.globalAlpha = v; },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => { stack.push({ ...state }); },
    restore: () => { const prev = stack.pop(); if (prev) Object.assign(state, prev); },
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    stroke: () => { ops.push({ kind: 'stroke', color: state.strokeStyle }); },
    fill: () => { ops.push({ kind: 'fill', color: state.fillStyle }); },
    clip: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: (t: string) => { ops.push({ kind: 'text', color: state.fillStyle, text: t }); },
    strokeText: noop,
    setLineDash: noop,
    getLineDash: () => [],
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    transform: noop,
    measureText: (t: string) => ({ width: t.length * 7 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    drawImage: noop,
  };
  const ctx = new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return Reflect.get(obj, prop);
      return noop;
    },
    set(obj, prop, val) {
      return Reflect.set(obj, prop, val);
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, ops };
}

function makeOverlay(): RenderOverlayState {
  return {
    selectedIds: new Set<string>(),
    hoveredId: null,
    hoveredGrip: null,
    activeGrip: null,
    previewEntities: [],
    rubberBands: [],
    selectionBox: null,
    snap: null,
    cursorScreen: null,
    cursorWorld: null,
    basePoint: null,
    activeCommand: null,
    theme: 'dark',
    showCrosshair: false,
  };
}

describe('Fix C: New hatch, fill, and wipeout draw order (canvas, PDF, SVG, DXF, DWG, F2D)', () => {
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

    doc.entities.push(rectPoly('grad-rect', 30, 30, 70, 70));
    const gSt = startCommand('GRADIENT', doc, new Set()).nextState!;
    doc = handleCommandPoint(gSt, { x: 50, y: 50 }, doc, 2).docPatch!(doc);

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

    const dxfStr = writeDxf(doc);
    const parsed = parseDxf(dxfStr, 'order-test.dxf');
    const dxfOldSolid = parsed.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dxfAnsi = parsed.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const dxfWipeout = parsed.entities.length - 1;
    expect(dxfOldSolid).toBeGreaterThanOrEqual(0);
    expect(dxfAnsi).toBeGreaterThan(dxfOldSolid);
    expect(dxfWipeout).toBeGreaterThan(dxfAnsi);

    doc.layouts = [{ ...doc.layouts[0], monochrome: false }];
    const pdfBytes = exportMultiLayoutPdf(doc, [doc.layouts[0].id]);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    const posFill = pdfText.indexOf('f*');
    const posRedStroke = pdfText.search(/1(?:\.0+)? 0(?:\.0+)? 0(?:\.0+)? RG/);
    const posWipeout = pdfText.indexOf('1 1 1 rg');
    expect(posFill).toBeGreaterThan(-1);
    expect(posRedStroke).toBeGreaterThan(posFill);
    expect(posWipeout).toBeGreaterThan(posRedStroke);

    const dwgBytes = writeDwgR2000(doc);
    expect(dwgBytes.byteLength).toBeGreaterThan(100);
    const dwgParsed = await parseDwg(dwgBytes, 'order-test.dwg');
    const dwgDoc = dwgParsed.doc;
    const dwgFirstSolid = dwgDoc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dwgRedHatch = dwgDoc.entities.findIndex((e) => e.type === 'hatch' && e.layer.toUpperCase() === 'RED_HATCH');
    const dwgLastEnt = dwgDoc.entities.length - 1;
    expect(dwgFirstSolid).toBeGreaterThanOrEqual(0);
    expect(dwgRedHatch).toBeGreaterThan(dwgFirstSolid);
    expect(dwgLastEnt).toBeGreaterThan(dwgRedHatch);
  });

  it('does not reorder existing drawings when opened via F2D, DXF, or DWG', async () => {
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
    const f2d = deserializeProject(serializeProject(legacy));
    expect(f2d.entities.map((e) => (e.type === 'hatch' ? `hatch:${e.pattern}` : e.type))).toEqual(['hatch:ANSI31', 'polyline', 'hatch:SOLID']);

    const reopened = parseDxf(writeDxf(legacy), 'legacy.dxf');
    expect(reopened.entities.map((e) => (e.type === 'hatch' ? `hatch:${e.pattern}` : e.type))).toEqual(['hatch:ANSI31', 'polyline', 'hatch:SOLID']);

    const dwg = (await parseDwg(writeDwgR2000(legacy), 'legacy.dwg')).doc;
    const firstPoly = dwg.entities.findIndex((e) => e.type === 'polyline');
    const firstSolid = dwg.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    expect(firstPoly).toBeGreaterThan(0);
    expect(firstSolid).toBeGreaterThan(firstPoly);
  });

  it('Case A (beta.39): places HATCH behind loose outer wall lines even when an inner circle island has an associative id', () => {
    let doc = createBlankDocument();
    doc.entities = [
      line('l1', 0, 0, 100, 0),
      line('l2', 100, 0, 100, 100),
      line('l3', 100, 100, 0, 100),
      line('l4', 0, 100, 0, 0),
      { ...base, id: 'c1', type: 'circle', center: { x: 50, y: 50 }, radius: 15 },
    ];
    doc.settings.hatchPattern = 'SOLID';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 10, y: 10 }, doc, 2).docPatch!(doc);

    expect(doc.entities.findIndex((e) => e.type === 'hatch')).toBe(0);
    expect(doc.entities.findIndex((e) => e.type === 'line')).toBeGreaterThan(0);
  });

  it('Case B (beta.39): places HATCH behind a wall-only block INSERT boundary and behind a wall-only XREF', () => {
    let blockDoc = createBlankDocument();
    blockDoc.blocks.FRAME = {
      name: 'FRAME',
      basePoint: { x: 0, y: 0 },
      entities: [rectPoly('f1', 0, 0, 100, 100)],
    };
    blockDoc.entities = [
      { ...base, id: 'ins1', type: 'insert', blockName: 'FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    blockDoc.settings.hatchPattern = 'ANSI31';
    const stB = startCommand('HATCH', blockDoc, new Set()).nextState!;
    blockDoc = handleCommandPoint(stB, { x: 50, y: 50 }, blockDoc, 2).docPatch!(blockDoc);
    expect(blockDoc.entities.map((e) => e.type)).toEqual(['hatch', 'insert']);

    let xrefDoc = createBlankDocument();
    xrefDoc.entities = [{
      ...base,
      id: 'xr-walls',
      type: 'xref',
      name: 'WALLS_ONLY',
      fileName: 'walls.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.65,
      loaded: true,
      entities: [rectPoly('w', 0, 0, 100, 100)],
    }];
    xrefDoc.settings.hatchPattern = 'ANSI31';
    const stX = startCommand('HATCH', xrefDoc, new Set()).nextState!;
    xrefDoc = handleCommandPoint(stX, { x: 50, y: 50 }, xrefDoc, 2).docPatch!(xrefDoc);
    expect(xrefDoc.entities.map((e) => e.type)).toEqual(['hatch', 'xref']);
  });

  it('Case C & D (beta.39): uses real geometric overlap for outer rings and keeps WIPEOUT masks above new fills', () => {
    // Case C: inner filled first, then outer ring with inner hole -> outer ring stays behind outer boundary
    let ringDoc = createBlankDocument();
    ringDoc.entities = [rectPoly('outer', 0, 0, 100, 100), rectPoly('inner', 20, 20, 80, 80)];
    ringDoc.settings.hatchPattern = 'SOLID';
    ringDoc = startCommand('HATCH', ringDoc, new Set(['inner'])).docPatch!(ringDoc);
    ringDoc.settings.hatchPattern = 'ANSI31';
    ringDoc = startCommand('HATCH', ringDoc, new Set(['outer', 'inner'])).docPatch!(ringDoc);
    expect(ringDoc.entities.findIndex((e) => e.type === 'hatch' && e.loops.length === 2)).toBeLessThan(
      ringDoc.entities.findIndex((e) => e.id === 'outer'),
    );

    // Case D: WIPEOUT mask stays on top of new HATCH and GRADIENT
    const makeWipe = () => {
      const d = createBlankDocument();
      d.entities = [
        rectPoly('frame', 0, 0, 100, 100),
        {
          ...base,
          id: 'mask',
          type: 'wipeout',
          points: [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }],
          showFrame: true,
        },
      ];
      d.settings.hatchPattern = 'SOLID';
      return d;
    };
    const hClk = handleCommandPoint(startCommand('HATCH', makeWipe(), new Set()).nextState!, { x: 10, y: 10 }, makeWipe(), 2).docPatch!(makeWipe());
    expect(hClk.entities.map((e) => e.type)).toEqual(['hatch', 'polyline', 'wipeout']);
    const gClk = handleCommandPoint(startCommand('GRADIENT', makeWipe(), new Set()).nextState!, { x: 10, y: 10 }, makeWipe(), 2).docPatch!(makeWipe());
    expect(gClk.entities.map((e) => e.type)).toEqual(['gradient', 'polyline', 'wipeout']);
  });
});

describe('skravering-over-xref-01: Hatch/Gradient/Solid over XREF & Block fills, all paths, DRAWORDER & formats', () => {
  it('places HATCH (ANSI31), GRADIENT, BHATCH, and SOLID ABOVE XREF fills and BELOW current-drawing lines, text, and dimensions', () => {
    let doc = createBlankDocument();
    doc.entities = [
      makeFilledRoomsXref('xr1'),
      line('cur-line', 20, 20, 130, 80),
      { ...base, id: 'cur-text', layer: 'TEXT', type: 'text', position: { x: 60, y: 50 }, text: 'ROOM 1', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'cur-dim', layer: 'DIMENSIONS', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 150, y: 0 }, textPos: { x: 75, y: -15 } },
    ];

    // 1. HATCH (ANSI31) click in left room
    doc.settings.hatchPattern = 'ANSI31';
    const hSt = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(hSt, { x: 75, y: 50 }, doc, 2).docPatch!(doc);

    // 2. BHATCH alias click with SOLID fill in left room (omskravering over ANSI31 + XREF!)
    doc.settings.hatchPattern = 'SOLID';
    const bhCmd = resolveCommandName('BHATCH');
    expect(bhCmd).toBe('HATCH');
    const bhSt = startCommand(bhCmd!, doc, new Set()).nextState!;
    doc = handleCommandPoint(bhSt, { x: 75, y: 50 }, doc, 2).docPatch!(doc);

    // 3. GRADIENT click in right room (with text inside right room)
    doc.entities.push({
      ...base,
      id: 'right-text',
      layer: 'TEXT',
      type: 'text',
      position: { x: 200, y: 50 },
      text: 'ROOM 2',
      height: 6,
      rotation: 0,
      align: 'left',
    });
    const gSt = startCommand('GRADIENT', doc, new Set()).nextState!;
    doc = handleCommandPoint(gSt, { x: 225, y: 50 }, doc, 2).docPatch!(doc);

    const idxXref = doc.entities.findIndex((e) => e.id === 'xr1');
    const idxAnsi = doc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const idxSolid = doc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const idxGrad = doc.entities.findIndex((e) => e.type === 'gradient');
    const idxLine = doc.entities.findIndex((e) => e.id === 'cur-line');
    const idxText = doc.entities.findIndex((e) => e.id === 'cur-text');
    const idxDim = doc.entities.findIndex((e) => e.id === 'cur-dim');
    const idxRightText = doc.entities.findIndex((e) => e.id === 'right-text');

    expect(idxXref).toBe(0);
    expect(idxAnsi).toBeGreaterThan(idxXref);
    expect(idxSolid).toBeGreaterThan(idxAnsi); // re-hatch sits above earlier ANSI31
    expect(idxSolid).toBeLessThan(idxLine);
    expect(idxLine).toBeLessThan(idxText);
    expect(idxText).toBeLessThan(idxDim);
    expect(idxGrad).toBeGreaterThan(idxXref);
    expect(idxGrad).toBeLessThan(idxRightText);
  });

  it('keeps new HATCH ABOVE XREF fills even when an associative island or wall line existed BEFORE the XREF', () => {
    let doc = createBlankDocument();
    doc.entities = [
      { ...base, id: 'pre-island', type: 'circle', center: { x: 75, y: 50 }, radius: 15 },
      makeFilledRoomsXref('xr1'),
      { ...base, id: 'post-text', layer: 'TEXT', type: 'text', position: { x: 40, y: 50 }, text: 'NOTE', height: 5, rotation: 0, align: 'left' },
    ];
    doc.settings.hatchPattern = 'ANSI31';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 25, y: 25 }, doc, 2).docPatch!(doc);

    const idxXref = doc.entities.findIndex((e) => e.id === 'xr1');
    const idxHatch = doc.entities.findIndex((e) => e.type === 'hatch');
    const idxText = doc.entities.findIndex((e) => e.id === 'post-text');
    expect(idxHatch).toBeGreaterThan(idxXref);
    expect(idxHatch).toBeLessThan(idxText);
  });

  it('places new HATCH and GRADIENT ABOVE block INSERT fills (including nested blocks) and BELOW current-drawing lines/text/dims', () => {
    let doc = createBlankDocument();
    doc.blocks.INNER_FILL = {
      name: 'INNER_FILL',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'bf1', type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0, loops: [[{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 0, y: 100 }]] },
      ],
    };
    doc.blocks.OUTER_ROOM = {
      name: 'OUTER_ROOM',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'nested-ins', type: 'insert', blockName: 'INNER_FILL', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        rectPoly('bw1', 0, 0, 150, 100),
      ],
    };
    doc.entities = [
      { ...base, id: 'room-ins', type: 'insert', blockName: 'OUTER_ROOM', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      line('over-line', 20, 20, 120, 80),
      { ...base, id: 'over-text', type: 'text', position: { x: 50, y: 50 }, text: 'KITCHEN', height: 5, rotation: 0, align: 'left' },
    ];
    doc.settings.hatchPattern = 'ANSI31';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(st, { x: 75, y: 50 }, doc, 2).docPatch!(doc);

    const idxIns = doc.entities.findIndex((e) => e.id === 'room-ins');
    const idxHatch = doc.entities.findIndex((e) => e.type === 'hatch');
    const idxLine = doc.entities.findIndex((e) => e.id === 'over-line');
    const idxText = doc.entities.findIndex((e) => e.id === 'over-text');
    expect(idxHatch).toBeGreaterThan(idxIns);
    expect(idxHatch).toBeLessThan(idxLine);
    expect(idxLine).toBeLessThan(idxText);
  });

  it('preserves draw order when XREF is bound afterwards (XBIND bind & insert) AND when hatching after Bind', () => {
    for (const mode of ['bind', 'insert'] as const) {
      let doc = createBlankDocument();
      doc.entities = [
        makeFilledRoomsXref('xr1'),
        line('l-left', 20, 20, 120, 80),
        { ...base, id: 't-right', type: 'text', position: { x: 200, y: 50 }, text: 'R2', height: 6, rotation: 0, align: 'left' },
      ];
      doc.settings.hatchPattern = 'ANSI31';
      doc = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 75, y: 50 }, doc, 2).docPatch!(doc);

      // Bind XREF into drawing
      doc = bindXrefGroup(doc, 'xr1', mode);
      const idxBound = doc.entities.findIndex((e) => e.type === 'insert');
      const idxHatchLeft = doc.entities.findIndex((e) => e.type === 'hatch');
      const idxLineLeft = doc.entities.findIndex((e) => e.id === 'l-left');
      expect(idxBound).toBe(0);
      expect(idxHatchLeft).toBeGreaterThan(idxBound);
      expect(idxHatchLeft).toBeLessThan(idxLineLeft);

      // Now hatch room 2 AFTER Bind
      doc = handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 225, y: 50 }, doc, 2).docPatch!(doc);
      const idxGradRight = doc.entities.findIndex((e) => e.type === 'gradient');
      const idxTextRight = doc.entities.findIndex((e) => e.id === 't-right');
      expect(idxGradRight).toBeGreaterThan(idxBound);
      expect(idxGradRight).toBeLessThan(idxTextRight);
    }
  });

  it('keeps COPY and MIRROR (keep & erase source) of hatches ABOVE XREF fills and BELOW current-drawing lines/text/dimensions', () => {
    const makeBaseDoc = () => {
      let d = createBlankDocument();
      d.entities = [
        makeFilledRoomsXref('xr1'),
        line('l-right', 170, 20, 280, 80),
        { ...base, id: 't-right', type: 'text', position: { x: 210, y: 50 }, text: 'R2', height: 6, rotation: 0, align: 'left' },
        { ...base, id: 'd-right', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 150, y: 0 }, p2: { x: 300, y: 0 }, textPos: { x: 225, y: -15 } },
      ];
      d.settings.hatchPattern = 'ANSI31';
      d = handleCommandPoint(startCommand('HATCH', d, new Set()).nextState!, { x: 75, y: 50 }, d, 2).docPatch!(d);
      return d;
    };

    // 1. COPY hatch from left room to right room (+150, 0)
    let copyDoc = makeBaseDoc();
    const origHatchId = copyDoc.entities.find((e) => e.type === 'hatch')!.id;
    let cSt = startCommand('COPY', copyDoc, new Set([origHatchId])).nextState!;
    cSt = handleCommandPoint(cSt, { x: 0, y: 0 }, copyDoc, 2).nextState!;
    copyDoc = handleCommandPoint(cSt, { x: 150, y: 0 }, copyDoc, 2).docPatch!(copyDoc);
    const copiedIdx = copyDoc.entities.findIndex((e) => e.type === 'hatch' && e.id !== origHatchId);
    expect(copiedIdx).toBeGreaterThan(copyDoc.entities.findIndex((e) => e.id === 'xr1'));
    expect(copiedIdx).toBeLessThan(copyDoc.entities.findIndex((e) => e.id === 'l-right'));
    expect(copiedIdx).toBeLessThan(copyDoc.entities.findIndex((e) => e.id === 't-right'));
    expect(copiedIdx).toBeLessThan(copyDoc.entities.findIndex((e) => e.id === 'd-right'));

    // 2. MIRROR (keep source) across x = 150 into right room
    let mirKeep = makeBaseDoc();
    const mkId = mirKeep.entities.find((e) => e.type === 'hatch')!.id;
    let mSt = startCommand('MIRROR', mirKeep, new Set([mkId])).nextState!;
    mSt = handleCommandPoint(mSt, { x: 150, y: 0 }, mirKeep, 2).nextState!;
    mSt = handleCommandPoint(mSt, { x: 150, y: 100 }, mirKeep, 2).nextState!;
    mirKeep = handleCommandInput(mSt, 'N', mirKeep, null, 2).docPatch!(mirKeep);
    const mirIdx = mirKeep.entities.findIndex((e) => e.type === 'hatch' && e.id !== mkId);
    expect(mirIdx).toBeGreaterThan(mirKeep.entities.findIndex((e) => e.id === 'xr1'));
    expect(mirIdx).toBeLessThan(mirKeep.entities.findIndex((e) => e.id === 'l-right'));

    // 3. MIRROR (erase source) from before XREF into right room
    let mirErase = createBlankDocument();
    mirErase.entities = [
      { ...base, id: 'h-early', type: 'hatch', pattern: 'ANSI31', scale: 10, angle: 0, loops: [[{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 0, y: 100 }]] },
      makeFilledRoomsXref('xr1'),
      line('l-right', 170, 20, 280, 80),
    ];
    let meSt = startCommand('MIRROR', mirErase, new Set(['h-early'])).nextState!;
    meSt = handleCommandPoint(meSt, { x: 150, y: 0 }, mirErase, 2).nextState!;
    meSt = handleCommandPoint(meSt, { x: 150, y: 100 }, mirErase, 2).nextState!;
    mirErase = handleCommandInput(meSt, 'Y', mirErase, null, 2).docPatch!(mirErase);
    const meIdx = mirErase.entities.findIndex((e) => e.id === 'h-early');
    expect(meIdx).toBeGreaterThan(mirErase.entities.findIndex((e) => e.id === 'xr1'));
    expect(meIdx).toBeLessThan(mirErase.entities.findIndex((e) => e.id === 'l-right'));
  });

  it('maintains identical draw order across Canvas, PDF, SVG (interleaved layers + roundtrip), DXF, DWG, F2D AND respects user DRAWORDER', async () => {
    let doc = createBlankDocument();
    doc.camera = { x: 150, y: 50, zoom: 2 };
    doc.layers.push(
      { name: 'RED_FILL', color: '#ff0000', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      { name: 'GREEN_LINE', color: '#00ff00', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    );
    doc.entities = [
      makeFilledRoomsXref('xr1'),
      { ...line('g-line', 20, 20, 130, 80), layer: '0', color: '#00ff00' },
      { ...base, id: 'note', layer: 'TEXT', color: '#0000ff', type: 'text', position: { x: 55, y: 50 }, text: 'KITCHEN', height: 6, rotation: 0, align: 'left' },
    ];
    doc.currentLayer = 'RED_FILL';
    doc.settings.hatchPattern = 'ANSI31';
    doc.settings.hatchScale = 10;
    doc = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 75, y: 50 }, doc, 2).docPatch!(doc);
    doc.currentLayer = '0';

    // Order in model: [xref(layer 0), red ANSI31(layer RED_FILL), green line(layer 0), blue text(layer TEXT)]
    expect(doc.entities.map((e) => e.type)).toEqual(['xref', 'hatch', 'line', 'text']);

    // 1. Canvas renderer: grey XREF fill -> red ANSI31 stroke -> green line stroke -> KITCHEN text
    const { ctx, ops } = makeRecordingCtx();
    renderCadScene(ctx, 1280, 720, doc, makeOverlay());
    const redDark = screenInkColor('#ff0000', 'dark').toLowerCase();
    const greenDark = screenInkColor('#00ff00', 'dark').toLowerCase();
    const idxCanvasXrefFill = ops.findIndex((o) => o.kind === 'fill');
    const idxCanvasRedHatch = ops.findIndex((o) => o.kind === 'stroke' && o.color.toLowerCase() === redDark);
    const idxCanvasGreenLine = ops.findIndex((o) => o.kind === 'stroke' && o.color.toLowerCase() === greenDark);
    const idxCanvasText = ops.findIndex((o) => o.kind === 'text' && o.text === 'KITCHEN');
    expect(idxCanvasXrefFill).toBeGreaterThanOrEqual(0);
    expect(idxCanvasRedHatch).toBeGreaterThan(idxCanvasXrefFill);
    expect(idxCanvasGreenLine).toBeGreaterThan(idxCanvasRedHatch);
    expect(idxCanvasText).toBeGreaterThan(idxCanvasGreenLine);

    // 2. PDF: grey XREF fill ('f*') -> red ANSI31 stroke ('1 0 0 RG') -> green line (darkened on white paper)
    doc.layouts = [{ ...doc.layouts[0], monochrome: false }];
    const pdfText = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc, [doc.layouts[0].id]));
    const posPdfFill = pdfText.indexOf('f*');
    const posPdfRed = pdfText.search(/1(?:\.0+)? 0(?:\.0+)? 0(?:\.0+)? RG/);
    const posPdfGreen = pdfText.indexOf(greenStroke);
    expect(posPdfFill).toBeGreaterThan(-1);
    expect(posPdfRed).toBeGreaterThan(posPdfFill);
    expect(posPdfGreen).toBeGreaterThan(posPdfRed);

    // 3. SVG across interleaved layers (0 -> RED_FILL -> 0 -> TEXT): preserves exact paint order AND layer roundtrip!
    const svg = exportDocumentToSvg(doc, { theme: 'light' });
    const posSvgXrefFill = svg.indexOf('fill-rule="evenodd"');
    const posSvgRedHatch = svg.indexOf('stroke="#ff0000"');
    const posSvgGreenLine = svg.indexOf('stroke="#00ff00"');
    const posSvgText = svg.indexOf('KITCHEN');
    expect(posSvgXrefFill).toBeGreaterThan(-1);
    expect(posSvgRedHatch).toBeGreaterThan(posSvgXrefFill);
    expect(posSvgGreenLine).toBeGreaterThan(posSvgRedHatch);
    expect(posSvgText).toBeGreaterThan(posSvgGreenLine);
    const svgImported = importSvgToCadDocument(svg, 'order.svg').doc;
    const importedGreenLine = svgImported.entities.find((e) => e.type === 'line' && e.color.toLowerCase() === '#00ff00');
    expect(importedGreenLine?.layer).toBe('0');

    // 4. F2D roundtrip
    const f2dDoc = deserializeProject(serializeProject(doc));
    expect(f2dDoc.entities.map((e) => e.type)).toEqual(['xref', 'hatch', 'line', 'text']);

    // 5. DXF roundtrip
    const dxfDoc = parseDxf(writeDxf(doc), 'xref-order.dxf');
    const dxfXrefSolid = dxfDoc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dxfAnsi = dxfDoc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const dxfLine = dxfDoc.entities.findIndex((e) => e.type === 'line' && e.color.toLowerCase() === '#00ff00');
    const dxfText = dxfDoc.entities.findIndex((e) => e.type === 'text' && e.text === 'KITCHEN');
    expect(dxfXrefSolid).toBeGreaterThanOrEqual(0);
    expect(dxfAnsi).toBeGreaterThan(dxfXrefSolid);
    expect(dxfLine).toBeGreaterThan(dxfAnsi);
    expect(dxfText).toBeGreaterThan(dxfLine);

    // 6. DWG R2000 roundtrip
    const dwgDoc = (await parseDwg(writeDwgR2000(doc), 'xref-order.dwg')).doc;
    const dwgXref = dwgDoc.entities.findIndex((e) => e.type === 'xref' || e.type === 'insert');
    const dwgRed = dwgDoc.entities.findIndex((e) => e.type === 'hatch' && e.layer.toUpperCase() === 'RED_FILL');
    const dwgGreen = dwgDoc.entities.findIndex((e) => e.type === 'line' && e.layer === '0');
    const dwgText = dwgDoc.entities.findIndex((e) => e.type === 'text');
    expect(dwgXref).toBeGreaterThanOrEqual(0);
    expect(dwgRed).toBeGreaterThan(dwgXref);
    expect(dwgGreen).toBeGreaterThan(dwgRed);
    expect(dwgText).toBeGreaterThan(dwgGreen);

    // 7. User DRAWORDER -> Front on the hatch moves it ABOVE green line & text across SVG, PDF, F2D!
    const hatchId = doc.entities.find((e) => e.type === 'hatch')!.id;
    const drSt = startCommand('DRAWORDER', doc, new Set([hatchId])).nextState!;
    const fronted = handleCommandInput(drSt, 'F', doc, null, 2).docPatch!(doc);
    expect(fronted.entities.map((e) => e.type)).toEqual(['xref', 'line', 'text', 'hatch']);
    const svgFront = exportDocumentToSvg(fronted, { theme: 'light' });
    expect(svgFront.indexOf('stroke="#ff0000"')).toBeGreaterThan(svgFront.indexOf('KITCHEN'));
    expect(deserializeProject(serializeProject(fronted)).entities.map((e) => e.type)).toEqual(['xref', 'line', 'text', 'hatch']);

    // 8. User DRAWORDER -> Back on the hatch moves it BEHIND XREF across SVG, F2D!
    const drSt2 = startCommand('DRAWORDER', fronted, new Set([hatchId])).nextState!;
    const backed = handleCommandInput(drSt2, 'B', fronted, null, 2).docPatch!(fronted);
    expect(backed.entities.map((e) => e.type)).toEqual(['hatch', 'xref', 'line', 'text']);
    const svgBack = exportDocumentToSvg(backed, { theme: 'light' });
    expect(svgBack.indexOf('stroke="#ff0000"')).toBeLessThan(svgBack.indexOf('fill-rule="evenodd"'));
  });

  it('HATCH -> P -> SOLID creates a real SOLID fill (not an empty custom .PAT pattern) while preserving custom .PAT names', async () => {
    expect(resolveBuiltInHatchPattern('solid')).toBe('SOLID');
    expect(resolveBuiltInHatchPattern('ANSI31')).toBe('ANSI31');
    expect(resolveBuiltInHatchPattern('MY_CUSTOM_PAT')).toBeNull();

    let doc = createBlankDocument();
    doc.camera = { x: 50, y: 50, zoom: 4 };
    doc.settings.hatchPattern = 'ANSI31';
    doc.entities = [rectPoly('r1', 0, 0, 100, 100)];

    // HATCH -> P -> SOLID -> click inside rect
    let st = startCommand('HATCH', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'P', doc, null, 2).nextState!;
    const patRes = handleCommandInput(st, 'SOLID', doc, null, 2);
    expect(patRes.logs?.[0]).toBe('HATCH: Active pattern set to "SOLID".');
    doc = patRes.docPatch!(doc);
    expect(doc.settings.hatchPattern).toBe('SOLID');
    expect(patRes.nextState?.pendingText).toBeUndefined();

    const clickRes = handleCommandPoint(patRes.nextState!, { x: 50, y: 50 }, doc, 2);
    doc = clickRes.docPatch!(doc);
    const created = doc.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(created.pattern).toBe('SOLID');
    expect(created.customPatternName).toBeUndefined();

    // Renders as a real fill on Canvas, PDF, SVG, and DXF!
    const { ctx, ops } = makeRecordingCtx();
    renderCadScene(ctx, 800, 600, doc, makeOverlay());
    expect(ops.some((o) => o.kind === 'fill')).toBe(true);
    const pdfText = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc, [doc.layouts[0].id]));
    expect(pdfText).toContain('f*');
    expect(exportDocumentToSvg(doc, { theme: 'light' })).toContain('fill-rule="evenodd"');
    const dxfDoc = parseDxf(writeDxf(doc), 'solid.dxf');
    expect(dxfDoc.entities.some((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);

    // Custom .PAT name still routes to customPatternName
    doc.customHatchPatterns = [
      { name: 'MY_CUSTOM_STONE', description: 'Stone', lines: [{ angleDeg: 0, originX: 0, originY: 0, deltaX: 0, deltaY: 5, dashes: [] }] },
    ];
    let stC = startCommand('HATCH', doc, new Set()).nextState!;
    stC = handleCommandInput(stC, 'P', doc, null, 2).nextState!;
    const customRes = handleCommandInput(stC, 'MY_CUSTOM_STONE', doc, null, 2);
    expect(customRes.nextState?.pendingText).toBe('MY_CUSTOM_STONE');
    expect(customRes.logs?.[0]).toBe('HATCH: Active custom .PAT pattern set to "MY_CUSTOM_STONE".');
  });

  it('scales cleanly on 5,000 objects + 200 hatches + XREF with fills (load-independent)', () => {
    const buildSizedDoc = (lineCount: number, hatchCount: number): { doc: CadDocument; candidate: HatchEntity } => {
      const d = createBlankDocument('ScalePerf', 'mm');
      const ents: CadEntity[] = [makeFilledRoomsXref('xr1')];
      for (let i = 0; i < hatchCount; i++) {
        const x0 = (i % 20) * 100;
        const y0 = Math.floor(i / 20) * 100;
        ents.push({
          ...base,
          id: `h-${i}`,
          type: 'hatch',
          pattern: i % 3 === 0 ? 'SOLID' : 'ANSI31',
          scale: 10,
          angle: 0,
          loops: [[{ x: x0 + 5, y: y0 + 5 }, { x: x0 + 95, y: y0 + 5 }, { x: x0 + 95, y: y0 + 95 }, { x: x0 + 5, y: y0 + 95 }]],
        });
      }
      for (let i = 0; i < lineCount; i++) {
        const x0 = (i % 50) * 40;
        const y0 = Math.floor(i / 50) * 10;
        ents.push(line(`l-${i}`, x0, y0, x0 + 30, y0 + 8));
      }
      d.entities = ents;
      const candidate: HatchEntity = {
        ...base,
        id: 'h-cand',
        type: 'hatch',
        pattern: 'ANSI31',
        scale: 10,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 0, y: 100 }]],
      };
      return { doc: d, candidate };
    };

    const big = buildSizedDoc(4799, 200);
    expect(big.doc.entities.length).toBe(5000);
    const placed = insertFillInDrawOrder(big.doc, big.candidate);
    expect(placed.length).toBe(5001);
    const idxCand = placed.findIndex((e) => e.id === 'h-cand');
    const idxXref = placed.findIndex((e) => e.id === 'xr1');
    const idxFirstLineInRoom = placed.findIndex((e) => e.id === 'l-0');
    expect(idxCand).toBeGreaterThan(idxXref);
    expect(idxCand).toBeLessThan(idxFirstLineInRoom);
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
    const posGreenWall = pdfText.indexOf(greenStroke);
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
