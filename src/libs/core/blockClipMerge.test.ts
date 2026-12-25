import { describe, expect, it } from 'vitest';
import { createBlankDocument, documentBBox, makeBaseProps, type CadDocument, type CadEntity, type InsertEntity, type LayoutConfig, type PaperViewport, type PlotAreaChoice } from './index';
import { withInsertClip } from './blockClip';
import { plotExtents, sheetPrintsNothing } from './plotExtents';
import { purgeDocument } from './modifyOps';
import { syncBlockAttributes } from './blockOps';
import { computePaperSheetTransform, computeViewportModelTransform, viewportModelToPaperMm } from './paperSheet';
import { parseDxf, writeDxf } from '@dxf/index';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { renderCadScene, renderPaperSpaceLayout, viewportFitBox } from '../renderer/canvasRenderer';
import type { Point2D } from '@geom/index';
import { aciToHex, createXrefWithLinetypes, darkenLightPlotColor, setXrefLayersByName, type Layer, type XrefEntity } from './index';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';

/**
 * blok-beskaering-03: a clipped block after `udvikling` brought rotated paper viewports, the PURGE/ATTSYNC changes and
 * the faster Zoom Extents (scene index in drawings with many objects).
 *
 * Block PLATE: an outline 0..100 × 0..20. The copy at (0,0) is clipped to x −1..50.
 */
const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];

function plateDoc(): { doc: CadDocument; a: InsertEntity } {
  const doc = createBlankDocument('Clip', 'mm');
  const p = () => makeBaseProps(doc);
  doc.blocks.PLATE = {
    name: 'PLATE', basePoint: { x: 0, y: 0 },
    entities: [{ ...p(), type: 'polyline', closed: true, vertices: rect(0, 0, 100, 20) } as CadEntity],
  };
  const a = withInsertClip({ ...p(), type: 'insert', blockName: 'PLATE', position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as InsertEntity, rect(-1, -1, 50, 21));
  doc.entities = [a];
  return { doc, a };
}

const PT = 72 / 25.4;
type M = number[];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];

/** Clip paths set on a canvas while drawing a sheet, in sheet mm (+Y up). */
function screenClipPaths(layout: LayoutConfig, doc: CadDocument): Point2D[][] {
  const W = 1200, H = 800;
  const { pxPerMm, sx, sy, ph } = computePaperSheetTransform(W, H, layout);
  let m: M = [1, 0, 0, 1, 0, 0];
  const stack: M[] = [];
  let path: Point2D[] = [];
  const clips: Point2D[][] = [];
  const at = (x: number, y: number): Point2D => {
    const X = m[0] * x + m[2] * y + m[4], Y = m[1] * x + m[3] * y + m[5];
    return { x: (X - sx) / pxPerMm, y: ph - (Y - sy) / pxPerMm };
  };
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push([...m]), restore: () => { m = stack.pop() ?? m; },
    setTransform: (...v: number[]) => { m = v.length === 6 ? v : [1, 0, 0, 1, 0, 0]; }, resetTransform: () => { m = [1, 0, 0, 1, 0, 0]; },
    getTransform: () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }),
    translate: (x: number, y: number) => { m = mul(m, [1, 0, 0, 1, x, y]); },
    rotate: (r: number) => { m = mul(m, [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]); },
    scale: (x: number, y: number) => { m = mul(m, [x, 0, 0, y, 0, 0]); },
    transform: (...v: number[]) => { m = mul(m, v); },
    beginPath: () => { path = []; }, moveTo: (x: number, y: number) => path.push(at(x, y)), lineTo: (x: number, y: number) => path.push(at(x, y)),
    clip: () => clips.push([...path]),
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 6 }),
    getLineDash: () => [], createLinearGradient: () => ({ addColorStop: () => {} }), createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const state: Record<string, unknown> = {};
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  renderPaperSpaceLayout(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout);
  return clips;
}

/** Clip paths (`… W n`) on the first PDF page, in sheet mm. */
function pdfClipPaths(bytes: Uint8Array): Point2D[][] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const st: M[] = [];
  let num: number[] = [];
  let path: Point2D[] = [];
  const clips: Point2D[][] = [];
  const P = (x: number, y: number): Point2D => ({ x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT, y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    if (t === 'q') st.push([...ctm]);
    else if (t === 'Q') ctm = st.pop() ?? ctm;
    else if (t === 'cm') ctm = mul(ctm, num.slice(-6));
    else if (t === 'm') path = [P(num[num.length - 2], num[num.length - 1])];
    else if (t === 'l') path.push(P(num[num.length - 2], num[num.length - 1]));
    else if (t === 're') { const [x, y, w, h] = num.slice(-4); path = [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)]; }
    else if (t === 'W' || t === 'W*') clips.push([...path]);
    else if (['S', 's', 'f', 'f*', 'B', 'n'].includes(t)) path = [];
    num = [];
  }
  return clips;
}

const sameCorners = (got: Point2D[], want: Point2D[], tol = 0.1) =>
  got.length >= want.length && want.every((w) => got.some((g) => Math.hypot(g.x - w.x, g.y - w.y) < tol));

describe('a clipped block after the merge with rotated viewports, PURGE and the faster Zoom Extents', () => {
  it.each([0, 30, -90])('a viewport turned %d° clips the block on screen and in PDF at the same place', (deg) => {
    const { doc } = plateDoc();
    const vp: PaperViewport = {
      id: 'vp', x: 100, y: 60, width: 180, height: 140, camera: { x: 40, y: 10, zoom: 1 }, scale: 1,
      ...(deg ? { viewTwistAngle: (deg * Math.PI) / 180 } : {}), locked: false, frozenLayers: [],
    };
    const layout: LayoutConfig = {
      id: 'lay', name: 'Sheet', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: false,
      title: 'Sheet', author: '', drawingNumber: '', revision: '', viewports: [vp],
    };
    doc.layouts = [layout];
    const t = computeViewportModelTransform(vp, 'mm');
    const want = rect(-1, -1, 50, 21).map((q) => viewportModelToPaperMm(q, t));
    const screen = screenClipPaths(layout, doc);
    expect(screen.some((c) => sameCorners(c, want)), `screen clips: ${JSON.stringify(screen)}`).toBe(true);
    const pdf = pdfClipPaths(exportDocumentToPdf(doc, layout));
    expect(pdf.some((c) => sameCorners(c, want)), `PDF clips: ${JSON.stringify(pdf)}`).toBe(true);
  });

  it('PURGE keeps a clipped block that is only used inside another block, and its clip; ATTSYNC keeps the clip too', () => {
    const { doc, a } = plateDoc();
    const p = () => makeBaseProps(doc);
    doc.blocks.RACK = { name: 'RACK', basePoint: { x: 0, y: 0 }, entities: [{ ...a, id: 'nested' }] };
    doc.blocks.UNUSED = { name: 'UNUSED', basePoint: { x: 0, y: 0 }, entities: [{ ...p(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as CadEntity] };
    doc.entities = [{ ...p(), type: 'insert', blockName: 'RACK', position: { x: 200, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as InsertEntity];
    const { doc: purged, removedBlocks } = purgeDocument(doc);
    expect(removedBlocks).toEqual(['UNUSED']);
    expect(Object.keys(purged.blocks).sort()).toEqual(['PLATE', 'RACK']);
    const nested = purged.blocks.RACK.entities[0] as InsertEntity;
    expect(nested.clipPolygon).toEqual(a.clipPolygon);
    expect(nested.clipFilter).toEqual(a.clipFilter);
    // The nested copy is drawn clipped: the drawing ends at 200 + 50.
    expect(documentBBox(purged).maxX).toBeCloseTo(250, 6);
    // ATTSYNC on PLATE (a field added) rewrites the nested copy and keeps its clip.
    purged.blocks.PLATE = { ...purged.blocks.PLATE, attDefs: [{ tag: 'NO', prompt: 'No', defaultValue: '1', position: { x: 0, y: 0 }, height: 2.5 }] };
    const synced = syncBlockAttributes(purged, 'PLATE').blocks.RACK.entities[0] as InsertEntity;
    expect(synced.attributes).toEqual({ NO: '1' });
    expect(synced.clipPolygon).toEqual(a.clipPolygon);
    expect(synced.clipFilter).toEqual(a.clipFilter);
  });

  it.each([['a small drawing', 0], ['a drawing with many objects (scene index)', 400]])('Zoom Extents uses the clipped outline in %s', (_n, count) => {
    const { doc } = plateDoc();
    const p = () => makeBaseProps(doc);
    for (let i = 0; i < count; i++) doc.entities.push({ ...p(), type: 'line', p1: { x: (i % 40), y: 0 }, p2: { x: (i % 40) + 1, y: 1 } } as CadEntity);
    const bb = documentBBox(doc);
    expect([bb.minX, bb.maxX, bb.minY, bb.maxY].map((v) => +v.toFixed(6))).toEqual([0, 50, 0, 20]);
    expect(plotExtents(doc)!.maxX).toBeLessThanOrEqual(50 + 1e-6);
    // Same after a DXF round trip (the clip is read back from SPATIAL_FILTER).
    const back = parseDxf(writeDxf(doc, { xrefsAsBlocks: true } as never), 'x.dxf');
    expect(+documentBBox(back).maxX.toFixed(6)).toBe(50);
  });
});

describe('a clipped block in a chosen PDF area and on a full page (blok-beskaering-04)', () => {
  const sheet = (extra: Partial<LayoutConfig> = {}): LayoutConfig => ({
    id: 'lay', name: 'Sheet', paperSize: 'A4', orientation: 'landscape', scale: 2, monochrome: false, showTitleBlock: false,
    title: 'Sheet', author: '', drawingNumber: '', revision: '', ...extra,
  });

  it('a window area keeps the block clip where the block is, at the sheet scale', () => {
    const { doc } = plateDoc();
    const box = { minX: 20, minY: -10, maxX: 80, maxY: 30 };
    const clips = pdfClipPaths(exportDocumentToPdf(doc, sheet(), { plotArea: { kind: 'window', box } }));
    // The window (60 × 40 at 1:2) is the 30 × 20 mm clip; the block clip sits relative to its lower-left corner.
    const win = clips.find((c) => c.length === 4 && Math.abs(Math.max(...c.map((q) => q.x)) - Math.min(...c.map((q) => q.x)) - 30) < 0.1
      && Math.abs(Math.max(...c.map((q) => q.y)) - Math.min(...c.map((q) => q.y)) - 20) < 0.1);
    expect(win, `PDF clips: ${JSON.stringify(clips)}`).toBeDefined();
    const o = { x: Math.min(...win!.map((q) => q.x)), y: Math.min(...win!.map((q) => q.y)) };
    const want = rect(-1, -1, 50, 21).map((q) => ({ x: o.x + (q.x - box.minX) / 2, y: o.y + (q.y - box.minY) / 2 }));
    expect(clips.some((c) => sameCorners(c, want)), `PDF clips: ${JSON.stringify(clips)}`).toBe(true);
  });

  it('a selection area with only the clipped block keeps its clip', () => {
    const { doc, a } = plateDoc();
    const p = () => makeBaseProps(doc);
    doc.entities.push({ ...p(), type: 'line', p1: { x: 0, y: 500 }, p2: { x: 900, y: 500 } } as CadEntity);
    const plotArea: PlotAreaChoice = { kind: 'selection', ids: [a.id] };
    const clips = pdfClipPaths(exportDocumentToPdf(doc, sheet({ scale: 1 }), { plotArea }));
    const fit = clips.filter((c) => c.length === 4 && Math.abs(Math.max(...c.map((q) => q.x)) - Math.min(...c.map((q) => q.x)) - 51) < 0.1
      && Math.abs(Math.max(...c.map((q) => q.y)) - Math.min(...c.map((q) => q.y)) - 22) < 0.1);
    expect(fit.length, `PDF clips: ${JSON.stringify(clips)}`).toBeGreaterThan(0);
  });

  it('on a full page (0 mm margin) at 1:1 the block clip lands on the exact sheet millimetres', () => {
    const { doc } = plateDoc();
    const p = () => makeBaseProps(doc);
    doc.entities = [
      { ...withInsertClip({ ...doc.entities[0], position: { x: 100, y: 100 }, clipPolygon: undefined, clipFilter: undefined } as InsertEntity, rect(99, 99, 150, 121)) },
      { ...p(), type: 'polyline', closed: true, vertices: rect(0, 0, 297, 210) } as CadEntity,
    ];
    const clips = pdfClipPaths(exportDocumentToPdf(doc, sheet({ scale: 1, pageMargin: 'full' })));
    expect(clips.some((c) => sameCorners(c, rect(99, 99, 150, 121))), `PDF clips: ${JSON.stringify(clips)}`).toBe(true);
  });
});

describe('MIRROR keeps a block clip (blok-beskaering-05)', () => {
  it.each([['Yes', true], ['No', false]])('Erase source = %s: the mirrored copy is clipped to the mirrored boundary', (_n, erase) => {
    const { doc, a } = plateDoc();
    const s0 = startCommand('MIRROR', doc, new Set([a.id]));
    const s1 = handleCommandPoint(s0.nextState!, { x: 0, y: 0 }, doc, 2);
    const s2 = handleCommandPoint(s1.nextState!, { x: 0, y: 10 }, doc, 2);
    const out = handleCommandInput(s2.nextState!, erase ? 'Y' : 'N', doc, null, 2).docPatch!(doc);
    const inserts = out.entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(inserts.length).toBe(erase ? 1 : 2);
    const m = erase ? inserts[0] : inserts.find((e) => e.id !== a.id)!;
    if (erase) expect(m.id).toBe(a.id);
    const xs = (m.clipPolygon ?? []).map((q) => q.x);
    expect(m.clipPolygon?.length).toBe(4);
    expect([Math.min(...xs), Math.max(...xs)].map((v) => +v.toFixed(6))).toEqual([-50, 1]);
    // The drawing shows the mirrored, clipped part only: x −50..0.
    const bb = documentBBox({ ...out, entities: [m] });
    expect([bb.minX, bb.maxX].map((v) => +v.toFixed(6))).toEqual([-50, 0]);
  });
});

describe('a clipped Xref with a layer frozen in the layer list (blok-beskaering-06)', () => {
  const layer = (name: string, aci: number): Layer => ({
    name, color: aciToHex(aci), colorAci: aci, linetype: 'CONTINUOUS', lineweight: 0.25, lineweightDefault: true,
    visible: true, frozen: false, locked: false, printable: true,
  });
  /** Xref x: red A (an L, 100 × 20) and blue Wall (a line at y = 30, inside the clip); clipped to x −1..50, y −1..40. */
  function clippedXref(freezeWall: boolean): CadDocument {
    const x = createBlankDocument('x', 'mm');
    const ln = (id: string, l: string, x1: number, y1: number, x2: number, y2: number) =>
      ({ ...makeBaseProps(x), id, layer: l, color: 'BYLAYER', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
    x.layers = [...x.layers.filter((l) => l.name === '0'), layer('A', 1), layer('Wall', 5)];
    x.entities = [ln('a1', 'A', 0, 0, 100, 0), ln('a2', 'A', 0, 0, 0, 20), ln('w1', 'Wall', 0, 30, 40, 30)];
    const host = createBlankDocument('host', 'mm');
    const { xref } = createXrefWithLinetypes(host, x, 'x.dxf', { x: 0, y: 0 });
    let d: CadDocument = { ...host, entities: [{ ...xref, clipPolygon: rect(-1, -1, 50, 40) } as XrefEntity] };
    if (freezeWall) d = setXrefLayersByName(d, ['x|Wall'], { frozen: true });
    return d;
  }
  /** Stroke colours and 4-corner clip sizes (in px) drawn on the model canvas. */
  function screen(doc: CadDocument): { colors: Set<string>; clips: Array<[number, number]> } {
    const colors = new Set<string>();
    const clips: Array<[number, number]> = [];
    let path: Point2D[] = [];
    const state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', lineWidth: 1, globalAlpha: 1, font: '10px sans-serif' };
    const stack: Array<Record<string, unknown>> = [];
    const ctx: Record<string, unknown> = {
      canvas: { width: 800, height: 600 },
      save: () => stack.push({ ...state }), restore: () => { const v = stack.pop(); if (v) Object.assign(state, v); },
      beginPath: () => { path = []; }, moveTo: (x: number, y: number) => path.push({ x, y }), lineTo: (x: number, y: number) => path.push({ x, y }),
      stroke: () => colors.add(String(state.strokeStyle).toLowerCase()),
      clip: () => { if (path.length === 4) { const xs = path.map((q) => q.x), ys = path.map((q) => q.y); clips.push([Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]); } },
      measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
      getLineDash: () => [], getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      createLinearGradient: () => ({ addColorStop: () => {} }), createRadialGradient: () => ({ addColorStop: () => {} }), createPattern: () => null,
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    };
    const proxy = new Proxy(ctx, {
      get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
      set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
    });
    renderCadScene(proxy as unknown as CanvasRenderingContext2D, 800, 600, doc, {
      theme: 'light', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
      rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null, basePoint: null, activeCommand: null, showCrosshair: false,
    } as never);
    return { colors, clips };
  }
  const RED = aciToHex(1).toLowerCase(), BLUE = aciToHex(5).toLowerCase();
  const RED_PLOT = darkenLightPlotColor(RED), BLUE_PLOT = darkenLightPlotColor(BLUE);
  const rg = (hex: string) => [1, 3, 5].map((i) => Number((parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).toString()).join(' ') + ' RG';
  const pdfText = (doc: CadDocument) => new TextDecoder('latin1').decode(exportDocumentToPdf(doc, {
    id: 'lay', name: 'Sheet', paperSize: 'A3', orientation: 'landscape', scale: 1, monochrome: false, showTitleBlock: false,
    title: 'Sheet', author: '', drawingNumber: '', revision: '',
  }));

  it.each([[true], [false]])('frozen Wall = %s: screen, Zoom Extents and PDF agree', (frozen) => {
    const doc = clippedXref(frozen);
    // Zoom Extents and the PDF extents: a clipped Xref is framed by its clip boundary (as before), frozen layer or not.
    const bb = documentBBox(doc);
    expect([bb.minX, bb.maxX, bb.minY, bb.maxY].map((v) => +v.toFixed(6))).toEqual([-1, 50, -1, 40]);
    const pe = plotExtents(doc)!;
    expect([pe.minX, pe.maxX, pe.minY, pe.maxY].map((v) => +v.toFixed(6))).toEqual([-1, 50, -1, 40]);
    // Screen: red is drawn, blue only when not frozen, and the clip has the boundary's 51 × 41 proportions.
    const s = screen(doc);
    expect(s.colors.has(RED)).toBe(true);
    expect(s.colors.has(BLUE)).toBe(!frozen);
    expect(s.clips.some(([w, h]) => h > 0 && Math.abs(w / h - 51 / 41) < 0.01), `screen clips: ${JSON.stringify(s.clips)}`).toBe(true);
    // PDF at 1:1: the same clip (51 × 41 mm), red printed, blue only when not frozen.
    const pdf = pdfText(doc);
    const clips = pdfClipPaths(new TextEncoder().encode(pdf));
    expect(clips.some((c) => c.length === 4 && Math.abs(Math.max(...c.map((q) => q.x)) - Math.min(...c.map((q) => q.x)) - 51) < 0.1
      && Math.abs(Math.max(...c.map((q) => q.y)) - Math.min(...c.map((q) => q.y)) - 41) < 0.1), `PDF clips: ${JSON.stringify(clips)}`).toBe(true);
    expect(pdf.includes(rg(RED_PLOT))).toBe(true);
    expect(pdf.includes(rg(BLUE_PLOT))).toBe(!frozen);
  });

  it('a clipped Xref with a non-plotting layer extending past the clip boundary agrees on screen, Zoom Extents, FIT viewport and PDF', () => {
    const x = createBlankDocument('x', 'mm');
    const ln = (id: string, l: string, x1: number, y1: number, x2: number, y2: number) =>
      ({ ...makeBaseProps(x), id, layer: l, color: 'BYLAYER', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
    x.layers = [
      ...x.layers.filter((l) => l.name === '0'),
      layer('A', 1),
      { ...layer('NoPlot', 5), printable: false },
    ];
    // Red A extends to x=100; blue NoPlot extends far past the clip to x=9000.
    x.entities = [ln('a1', 'A', 0, 0, 100, 0), ln('a2', 'A', 0, 0, 0, 20), ln('np1', 'NoPlot', 0, 30, 9000, 30)];
    const host = createBlankDocument('host', 'mm');
    // Host has no Plot-off layer of its own (only printable layer 0).
    host.layers = [{ ...host.layers[0], name: '0', printable: true }];
    const { xref } = createXrefWithLinetypes(host, x, 'x.dxf', { x: 0, y: 0 });
    const clipped: XrefEntity = { ...xref, clipPolygon: rect(-1, -1, 50, 40) };
    const doc: CadDocument = { ...host, entities: [clipped] };

    // Zoom Extents, plotExtents and FIT viewport all frame the clip boundary [-1..50, -1..40] (never pushed out to 9000).
    const bb = documentBBox(doc);
    expect([bb.minX, bb.maxX, bb.minY, bb.maxY].map((v) => +v.toFixed(6))).toEqual([-1, 50, -1, 40]);
    const pe = plotExtents(doc)!;
    expect([pe.minX, pe.maxX, pe.minY, pe.maxY].map((v) => +v.toFixed(6))).toEqual([-1, 50, -1, 40]);
    const fit = viewportFitBox(doc, []);
    expect(fit.size.width).toBeCloseTo(51, 5);
    expect(fit.size.height).toBeCloseTo(41, 5);
    expect(sheetPrintsNothing(doc)).toBe(false);

    // Screen (Model Space): clip has 51 × 41 proportions; both red A and blue NoPlot render on screen.
    const s = screen(doc);
    expect(s.colors.has(RED)).toBe(true);
    expect(s.colors.has(BLUE)).toBe(true);
    expect(s.clips.some(([w, h]) => h > 0 && Math.abs(w / h - 51 / 41) < 0.01), `screen clips: ${JSON.stringify(s.clips)}`).toBe(true);

    // PDF at 1:1: same 51 × 41 mm clip, red A prints, blue NoPlot does NOT print.
    const pdf = pdfText(doc);
    const clips = pdfClipPaths(new TextEncoder().encode(pdf));
    expect(clips.some((c) => c.length === 4 && Math.abs(Math.max(...c.map((q) => q.x)) - Math.min(...c.map((q) => q.x)) - 51) < 0.1
      && Math.abs(Math.max(...c.map((q) => q.y)) - Math.min(...c.map((q) => q.y)) - 41) < 0.1), `PDF clips: ${JSON.stringify(clips)}`).toBe(true);
    expect(pdf.includes(rg(RED_PLOT))).toBe(true);
    expect(pdf.includes(rg(BLUE_PLOT))).toBe(false);

    // PDF Fit (scale 0): fills the window with the clipped 51 × 41 area rather than shrinking for the 9000 NoPlot line.
    const fitPdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, {
      id: 'lay', name: 'Sheet', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: false,
      title: 'Sheet', author: '', drawingNumber: '', revision: '',
    }));
    expect(fitPdf.includes(rg(RED_PLOT))).toBe(true);
    expect(fitPdf.includes(rg(BLUE_PLOT))).toBe(false);

    // When nothing printable remains (only NoPlot in clipped Xref, or clipped Xref unloaded), plotExtents is null and sheetPrintsNothing warns.
    const onlyNoPlot: CadDocument = {
      ...host,
      entities: [{ ...clipped, entities: clipped.entities.filter((e) => e.layer === 'NoPlot') } as XrefEntity],
    };
    expect(plotExtents(onlyNoPlot)).toBeNull();
    expect(sheetPrintsNothing(onlyNoPlot)).toBe(true);
    const unloaded: CadDocument = { ...host, entities: [{ ...clipped, loaded: false } as XrefEntity] };
    expect(plotExtents(unloaded)).toBeNull();
    expect(sheetPrintsNothing(unloaded)).toBe(true);
  });
});
