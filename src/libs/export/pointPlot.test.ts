import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  divideOrMeasureEntity,
  plotPointMarkSizeMm,
  pointMarkerShape,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from '@core/index';
import { computePaperSheetTransform } from '@core/paperSheet';
import type { Point2D } from '@geom/index';
import { renderCadScene, renderPlotPreview } from '../renderer/canvasRenderer';
import { screenInkColor } from '@core/colors';
import { layoutModelWindowPt } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';

// Points (POINT, also the ones DIVIDE and MEASURE place) must reach paper. The PDF is read in its own
// vector data (content stream operators), in page points, so the size of each mark on paper is measured.

const PT = 72 / 25.4;
const MARK = '#ff00ff';
const base = { layer: '0', linetype: 'CONTINUOUS' as const, lineweight: 0.25, ltscale: 1 };

interface Ink { strokes: Point2D[][]; fills: Point2D[][] }

/** Run the page content stream and keep the paths stroked or filled in `color` (page points). */
function pdfInk(bytes: Uint8Array, color: string, page = 0): Ink {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).filter((s) => / [ml]\b/.test(s));
  const toks = (streams[page] ?? '').match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const out: Ink = { strokes: [], fills: [] };
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string; f: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  let stroke = '';
  let fill = '';
  const P = (x: number, y: number): Point2D => ({ x: ctm[0] * x + ctm[2] * y + ctm[4], y: ctm[1] * x + ctm[3] * y + ctm[5] });
  const rgb = (a: number[]) => a.slice(-3).map((v) => Math.round(v * 255)).join(',');
  const want = color.slice(1).match(/../g)!.map((h) => parseInt(h, 16)).join(',');
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: stroke, f: fill }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.s; fill = s.f; } break; }
      case 'cm': { const [a, b, c, d, e, f] = num.slice(-6); ctm = [a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3], c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3], e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5]]; break; }
      case 'RG': stroke = rgb(num); break;
      case 'rg': fill = rgb(num); break;
      case 'm': path.push([P(num[num.length - 2], num[num.length - 1])]); break;
      case 'l': case 'c': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 'h': { const p = path[path.length - 1]; if (p?.length) p.push(p[0]); break; }
      case 're': { const [x, y, w, h] = num.slice(-4); path.push([P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h), P(x, y)]); break; }
      case 'S': case 's': if (stroke === want) out.strokes.push(...path.filter((p) => p.length > 1)); path = []; break;
      case 'f': case 'f*': case 'F': if (fill === want) out.fills.push(...path.filter((p) => p.length > 2)); path = []; break;
      case 'B': case 'B*': if (stroke === want) out.strokes.push(...path); if (fill === want) out.fills.push(...path); path = []; break;
      case 'n': path = []; break;
    }
    if (!/^-?[\d.]+$/.test(t)) num = [];
  }
  return out;
}

/** Group the ink into separate marks (paths whose boxes touch) and return each mark's box in mm. */
function marks(ink: Ink): Array<{ cx: number; cy: number; w: number; h: number; paths: number; filled: boolean }> {
  type Box = { minX: number; minY: number; maxX: number; maxY: number; paths: number; filled: boolean };
  const boxes: Box[] = [];
  const add = (p: Point2D[], filled: boolean) => {
    const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, paths: 1, filled };
    for (const q of p) { b.minX = Math.min(b.minX, q.x); b.minY = Math.min(b.minY, q.y); b.maxX = Math.max(b.maxX, q.x); b.maxY = Math.max(b.maxY, q.y); }
    const hit = boxes.find((o) => o.minX <= b.maxX + 0.01 && b.minX <= o.maxX + 0.01 && o.minY <= b.maxY + 0.01 && b.minY <= o.maxY + 0.01);
    if (!hit) { boxes.push(b); return; }
    hit.minX = Math.min(hit.minX, b.minX); hit.minY = Math.min(hit.minY, b.minY); hit.maxX = Math.max(hit.maxX, b.maxX); hit.maxY = Math.max(hit.maxY, b.maxY);
    hit.paths++; hit.filled ||= filled;
  };
  for (const p of ink.strokes) add(p, false);
  for (const p of ink.fills) add(p, true);
  return boxes.map((b) => ({ cx: (b.minX + b.maxX) / 2 / PT, cy: (b.minY + b.maxY) / 2 / PT, w: (b.maxX - b.minX) / PT, h: (b.maxY - b.minY) / PT, paths: b.paths, filled: b.filled }));
}

function sheet(doc: CadDocument, patch: Partial<LayoutConfig> = {}): LayoutConfig {
  return { ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 0, viewports: [], showTitleBlock: false, autoDarkenLightColors: false, monochrome: false, ...patch };
}

type Mark = ReturnType<typeof marks>[number];
const pt = (x: number, y: number, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id: `p${x}_${y}_${Math.random()}`, type: 'point', color: MARK, position: { x, y }, ...extra }) as unknown as CadEntity;
const line = (x1: number, y1: number, x2: number, y2: number, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id: `l${Math.random()}`, type: 'line', color: '#00aa00', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra }) as unknown as CadEntity;

function drawing(entities: CadEntity[], pdmode = 34, pdsize = 0): CadDocument {
  const doc = createBlankDocument('Points', 'mm');
  doc.settings = { ...doc.settings, pdmode, pdsize, gridVisible: false };
  doc.entities = entities;
  return doc;
}
const pdfMarks = (doc: CadDocument, patch: Partial<LayoutConfig> = {}, color = MARK, page = 0) =>
  marks(pdfInk(exportDocumentToPdf(doc, sheet(doc, patch)), color, page));
/** Model window of a sheet without viewports, in mm. */
const windowMm = (patch: Partial<LayoutConfig> = {}) => {
  const r = layoutModelWindowPt({ paperSize: 'A3', orientation: 'landscape', showTitleBlock: false, ...patch });
  return { x: r.x / PT, y: r.y / PT, width: r.width / PT, height: r.height / PT };
};
const near = (a: number, b: number, tol = 0.02) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

/** Canvas: record moveTo / lineTo / arc / rect and stroke / fill in `color`, in canvas pixels. */
function canvasInk(draw: (ctx: CanvasRenderingContext2D) => void, color: string): Ink {
  const out: Ink = { strokes: [], fills: [] };
  let m = [1, 0, 0, 1, 0, 0];
  let state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<{ m: number[]; s: Record<string, unknown> }> = [];
  let path: Point2D[][] = [];
  const apply = (x: number, y: number): Point2D => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
  const mul = (n: number[]) => {
    m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  };
  const same = (v: unknown) => String(v).toLowerCase() === color;
  const ctx: Record<string, unknown> = {
    canvas: { width: 1000, height: 800 },
    save: () => stack.push({ m: [...m], s: { ...state } }),
    restore: () => { const t = stack.pop(); if (t) { m = t.m; state = t.s; } },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => { m = [a, b, c, d, e, f]; },
    resetTransform: () => { m = [1, 0, 0, 1, 0, 0]; },
    getTransform: () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }),
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
    rotate: (a: number) => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => mul([a, b, c, d, e, f]),
    beginPath: () => { path = []; },
    moveTo: (x: number, y: number) => path.push([apply(x, y)]),
    lineTo: (x: number, y: number) => { if (!path.length) path.push([]); path[path.length - 1].push(apply(x, y)); },
    closePath: () => {},
    arc: (cx: number, cy: number, r: number) => {
      if (!path.length) path.push([]);
      const pts = Array.from({ length: 33 }, (_, i) => apply(cx + r * Math.cos((i / 32) * Math.PI * 2), cy + r * Math.sin((i / 32) * Math.PI * 2)));
      path[path.length - 1].push(...pts);
    },
    rect: (x: number, y: number, w: number, h: number) => path.push([apply(x, y), apply(x + w, y), apply(x + w, y + h), apply(x, y + h), apply(x, y)]),
    stroke: () => { if (same(state.strokeStyle)) out.strokes.push(...path.filter((p) => p.length > 1)); },
    fill: () => { if (same(state.fillStyle)) out.fills.push(...path.filter((p) => p.length > 2)); },
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 6 }),
    getLineDash: () => [],
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  draw(proxy as unknown as CanvasRenderingContext2D);
  return out;
}
/** Marks in pixels (the `marks` helper divides by the points-per-mm factor; undo that). */
const pxMarks = (ink: Ink) => marks(ink).map((k) => ({ ...k, cx: k.cx * PT, cy: k.cy * PT, w: k.w * PT, h: k.h * PT }));

function screenMarks(doc: CadDocument): Mark[] {
  doc.camera = { x: 0, y: 0, zoom: 2 };
  return pxMarks(canvasInk((ctx) => renderCadScene(ctx, 1000, 800, doc, {
    theme: 'light', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  // sort-paa-moerkt-01: magenta is just under 3 : 1 on the light canvas, so the screen shows it a little darker.
  } as unknown as Parameters<typeof renderCadScene>[4]), screenInkColor(MARK, 'light')));
}

describe('point marker shape (PDMODE), as plotted by the reference CAD', () => {
  it('figures and flags', () => {
    expect(pointMarkerShape(1)).toBeNull();
    expect(pointMarkerShape(0)).toMatchObject({ dot: true, lines: [] });
    expect(pointMarkerShape(2)!.lines).toHaveLength(2);
    expect(pointMarkerShape(33)).toMatchObject({ dot: false, lines: [], circle: 0.5 });
    expect(pointMarkerShape(34)).toMatchObject({ dot: false, circle: 0.5 });
    expect(pointMarkerShape(66)).toMatchObject({ square: 0.5 });
    expect(pointMarkerShape(98)).toMatchObject({ circle: 0.5, square: 0.5 });
    expect(pointMarkerShape(4)!.lines).toEqual([[{ x: 0, y: 0 }, { x: 0, y: 0.5 }]]);
  });

  it('print size: absolute in drawing units, relative to the printed window, never below 1 mm', () => {
    expect(plotPointMarkSizeMm(5, 1, 200)).toBe(5);
    expect(plotPointMarkSizeMm(5, 0.01, 200)).toBe(1);
    expect(plotPointMarkSizeMm(0, 1, 200)).toBe(5);
    expect(plotPointMarkSizeMm(-10, 123, 200)).toBe(10);
    expect(plotPointMarkSizeMm(Number.NaN, 1, 200)).toBe(5);
  });
});

describe('points on paper', () => {
  it('K2: the five DIVIDE points of a 14.7 m path are visible marks on an A3 fitted to the sheet', () => {
    // The landscape gardener's path, divided in 6 with the default point style of a new mm drawing.
    const doc = createBlankDocument('Path', 'mm');
    const path = {
      ...base, id: 'path', type: 'polyline', color: '#00aa00', closed: false,
      vertices: [{ x: 0, y: 0 }, { x: 6000, y: 1500 }, { x: 10000, y: 0 }, { x: 14000, y: 2500 }],
    } as unknown as CadEntity;
    const posts = divideOrMeasureEntity(path, 'divide', 6, '0').map((p) => ({ ...p, color: MARK }));
    expect(posts).toHaveLength(5);
    doc.entities = [path, ...posts];
    const found = marks(pdfInk(exportDocumentToPdf(doc, sheet(doc)), MARK));
    expect(found).toHaveLength(5);
    // Each post is a mark a reader can see: at least 2 mm across on the paper (the 1 mm smallest mark).
    for (const m of found) expect(Math.min(m.w, m.h)).toBeGreaterThanOrEqual(1.98);
  });

  it('MEASURE points reach the PDF as well', () => {
    const doc = drawing([], 34, 6);
    const path = line(0, 0, 10000, 0);
    doc.entities = [path, ...divideOrMeasureEntity(path, 'measure', 2500, '0').map((p) => ({ ...p, color: MARK }))];
    expect(pdfMarks(doc)).toHaveLength(3);
  });

  it('draws every PDMODE like the screen and the reference CAD (PDSIZE 10 at 1:1)', () => {
    // Width across, in mm: plus and cross reach S from the point, circle and square are S across.
    const across: Record<number, number> = { 2: 20, 3: 14.14, 32: 10, 33: 10, 34: 20, 35: 14.14, 64: 10, 66: 20, 98: 20 };
    for (const [mode, w] of Object.entries(across)) {
      const doc = drawing([pt(0, 0), line(-60, -60, 60, 60)], Number(mode), 10);
      const found = pdfMarks(doc, { scale: 1 });
      expect(found, `PDMODE ${mode}`).toHaveLength(1);
      near(found[0].w, w, 0.05);
      near(found[0].h, w, 0.05);
    }
    const tick = pdfMarks(drawing([pt(0, 0), line(-60, -60, 60, 60)], 4, 10), { scale: 1 })[0];
    near(tick.w, 0);
    near(tick.h, 5, 0.05);
  });

  it('PDMODE 0 is a visible dot and PDMODE 1 prints nothing', () => {
    const dot = pdfMarks(drawing([pt(0, 0), line(-60, -60, 60, 60)], 0, 0));
    expect(dot).toHaveLength(1);
    expect(dot[0].filled).toBe(true);
    expect(dot[0].w).toBeGreaterThanOrEqual(0.49);
    expect(pdfMarks(drawing([pt(0, 0), line(-60, -60, 60, 60)], 1, 0))).toHaveLength(0);
  });

  it('relative size: the plus is |PDSIZE| % (0 = 5 %) of the model window height, whatever the screen zoom', () => {
    const win = windowMm();
    for (const [pdsize, pct] of [[0, 5], [-10, 10]]) {
      const doc = drawing([pt(0, 0), line(-1000, -400, 1000, 400)], 2, pdsize);
      doc.camera = { x: 0, y: 0, zoom: 0.01 };
      const far = pdfMarks(doc);
      doc.camera = { x: 300, y: 50, zoom: 50 };
      const close = pdfMarks(doc);
      expect(far).toHaveLength(1);
      near(far[0].h, (win.height * pct) / 100, 0.05);
      expect(close).toEqual(far);
    }
  });

  it('absolute size prints at the sheet scale, and never below 1 mm', () => {
    const doc = drawing([pt(0, 0), line(-60, -60, 60, 60)], 2, 5);
    near(pdfMarks(doc, { scale: 1 })[0].w, 10, 0.05);
    near(pdfMarks(doc, { scale: 2 })[0].w, 5, 0.05);
    near(pdfMarks(doc, { scale: 100 })[0].w, 2, 0.05);
  });

  it('viewports on a sheet print points at the viewport scale; relative marks follow the viewport height', () => {
    const vp = (scale: number) => ({ id: 'vp', x: 30, y: 30, width: 200, height: 80, camera: { x: 0, y: 0, zoom: 1 }, scale, locked: false, frozenLayers: [] });
    const abs = drawing([pt(0, 0), line(-60, -60, 60, 60)], 2, 10);
    const a = pdfMarks(abs, { viewports: [vp(2)] });
    expect(a).toHaveLength(1);
    near(a[0].w, 10, 0.05);
    near(a[0].cx, 130, 0.05);
    near(a[0].cy, 70, 0.05);
    const rel = drawing([pt(0, 0), line(-60, -60, 60, 60)], 2, -10);
    near(pdfMarks(rel, { viewports: [vp(2)] })[0].h, 8, 0.05);
    // A layer frozen in the viewport hides its points too, as it hides its lines.
    const frozen = drawing([pt(0, 0, { layer: 'Posts' }), line(-60, -60, 60, 60, { layer: 'Posts', color: MARK }), line(-60, 60, 60, -60)], 2, 10);
    frozen.layers = [...frozen.layers, { ...frozen.layers[0], name: 'Posts' }];
    expect(pdfMarks(frozen, { viewports: [{ ...vp(2), frozenLayers: ['Posts'] }] })).toHaveLength(0);
  });

  it('points drawn on the sheet itself (paper space) print in sheet millimetres', () => {
    const doc = drawing([line(-60, -60, 60, 60)], 2, 3);
    const found = pdfMarks(doc, { scale: 1, paperEntities: [pt(50, 40)] });
    expect(found).toHaveLength(1);
    near(found[0].w, 6, 0.05);
    near(found[0].cx, 50, 0.05);
  });

  it('points inside blocks print: scaled, rotated and nested, with the same mark as in the model', () => {
    const doc = drawing([], 34, 10);
    doc.blocks = {
      POST: { name: 'POST', basePoint: { x: 0, y: 0 }, entities: [pt(10, 0), line(0, 0, 10, 0)] },
      ROW: {
        name: 'ROW', basePoint: { x: 0, y: 0 }, entities: [
          { ...base, id: 'r1', type: 'insert', color: 'BYBLOCK', blockName: 'POST', position: { x: 0, y: 40 }, scaleX: 2, scaleY: 2, rotation: 0 } as unknown as CadEntity,
        ],
      },
    };
    const insert = (id: string, blockName: string, x: number, y: number, s: number, rot: number) =>
      ({ ...base, id, type: 'insert', color: MARK, blockName, position: { x, y }, scaleX: s, scaleY: s, rotation: rot }) as unknown as CadEntity;
    doc.entities = [pt(0, 0), insert('a', 'POST', 100, 0, 3, Math.PI / 6), insert('b', 'ROW', -100, 0, 1, Math.PI / 2), line(-150, -100, 150, 100)];
    const found = pdfMarks(doc, { scale: 1 });
    expect(found).toHaveLength(3);
    // Model point first (centre of the window); the rotated, scaled copy sits at 100 + 30·(cos 30°, sin 30°).
    const model = found.find((m) => m.w > 19.9 && Math.abs(m.cx - found[0].cx) < 1e-6)!;
    expect(model).toBeTruthy();
    for (const m of found) near(m.w, 20, 0.05);
    expect(found.some((m) => Math.abs(m.cx - (model.cx + 100 + 30 * Math.cos(Math.PI / 6))) < 0.1 && Math.abs(m.cy - (model.cy + 30 * Math.sin(Math.PI / 6))) < 0.1)).toBe(true);
    // Nested: ROW turned 90° places POST at (−100 − 40, 0) and its point 2·10 further along y.
    expect(found.some((m) => Math.abs(m.cx - (model.cx - 140)) < 0.1 && Math.abs(m.cy - (model.cy + 20)) < 0.1)).toBe(true);
  });

  it('colour, hidden layers, layers that do not print and monochrome follow the other objects', () => {
    const doc = drawing([], 2, 10);
    doc.layers = [
      ...doc.layers,
      { ...doc.layers[0], name: 'Posts', color: '#cc3300' },
      { ...doc.layers[0], name: 'Off', color: '#cc3300', visible: false },
      { ...doc.layers[0], name: 'NoPlot', color: '#cc3300', printable: false },
    ];
    const both = (layer: string, x: number) => [pt(x, 0, { layer, color: 'BYLAYER' }), line(x - 5, 20, x + 5, 20, { layer, color: 'BYLAYER' })];
    doc.entities = [...both('Posts', 0), ...both('Off', 50), ...both('NoPlot', 100), line(-60, -60, 160, 60)];
    const color = pdfMarks(doc, { scale: 1 }, '#cc3300');
    // One point and one line, both on the visible, printing layer, in the layer colour.
    expect(color).toHaveLength(2);
    expect(color.filter((m) => m.w > 19.9)).toHaveLength(1);
    const mono = pdfMarks(doc, { scale: 1, monochrome: true }, '#000000');
    expect(mono.filter((m) => m.w > 19.9 && m.h > 19.9)).toHaveLength(1);
    expect(pdfMarks(doc, { scale: 1, monochrome: true }, '#cc3300')).toHaveLength(0);
  });

  it('Fit keeps whole marks inside the sheet, and a drawing of points only prints', () => {
    const win = windowMm();
    for (const pdsize of [-10, 0, 40]) {
      const doc = drawing([pt(0, 0), pt(1000, 0), pt(1000, 500), pt(0, 500)], 34, pdsize);
      const found = pdfMarks(doc);
      expect(found, `PDSIZE ${pdsize}`).toHaveLength(4);
      for (const m of found) {
        expect(m.cx - m.w / 2).toBeGreaterThanOrEqual(win.x);
        expect(m.cx + m.w / 2).toBeLessThanOrEqual(win.x + win.width);
        expect(m.cy - m.h / 2).toBeGreaterThanOrEqual(win.y);
        expect(m.cy + m.h / 2).toBeLessThanOrEqual(win.y + win.height);
      }
    }
    const single = pdfMarks(drawing([pt(1234, 567)], 34, 0));
    expect(single).toHaveLength(1);
    near(single[0].cx, win.x + win.width / 2, 0.05);
    near(single[0].h, (win.height * 5) / 100, 0.05);
    const row = pdfMarks(drawing([pt(0, 0), pt(100, 0), pt(200, 0)], 0, 0));
    expect(row).toHaveLength(3);
  });

  it('the tiled print carries the points, whole, at its scale', () => {
    const doc = drawing([pt(0, 0), pt(600, 0), line(0, 0, 600, 300)], 2, 5);
    const bytes = exportDocumentToPdf(doc, sheet(doc, { paperSize: 'A4', tiledPrint: true, tileScale: 1, tileOverlapMm: 10 }));
    const pages = [...new TextDecoder('latin1').decode(bytes).matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].filter((s) => / [ml]\b/.test(s[1])).length;
    let all: Mark[] = [];
    for (let i = 0; i < pages; i++) all = all.concat(marks(pdfInk(bytes, MARK, i)));
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const m of all) near(Math.max(m.w, m.h), 10, 0.05);
  });
});

describe('points in SVG', () => {
  const svgMarks = (doc: CadDocument) => {
    const svg = exportDocumentToSvg(doc, { background: false });
    const groups = svg.match(new RegExp(`<g stroke="${MARK}"[^>]*>.*?</g>`, 'g')) ?? [];
    return groups.map((g) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [, x1, y1, x2, y2] of g.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)) xs.push(+x1, +x2), ys.push(+y1, +y2);
      for (const [, cx, cy, r] of g.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)) xs.push(+cx - +r, +cx + +r), ys.push(+cy - +r, +cy + +r);
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), circle: /<circle/.test(g), dot: /fill="#ff00ff"/.test(g) };
    });
  };

  it('the same mark and size rule as the PDF, with the frame as the printed window', () => {
    const abs = svgMarks(drawing([pt(0, 0), line(-500, -200, 500, 200)], 34, 10));
    expect(abs).toHaveLength(1);
    near(abs[0].w, 20, 0.01);
    expect(abs[0].circle).toBe(true);
    // Relative: 5 % of the frame height across (drawing 400 high plus 5 % of the 1000 span on each side).
    const rel = svgMarks(drawing([pt(0, 0), line(-500, -200, 500, 200)], 2, 0));
    near(rel[0].h, 0.05 * 500, 0.01);
    // A tiny absolute size is kept visible like on screen (4 of the ~600 stroke units across).
    const tiny = svgMarks(drawing([pt(0, 0), line(-500, -200, 500, 200)], 2, 0.001));
    expect(tiny[0].w).toBeGreaterThan(1000 / 600 * 4 * 2 - 0.1);
    expect(svgMarks(drawing([pt(0, 0), line(-500, -200, 500, 200)], 0, 0))[0].dot).toBe(true);
    expect(svgMarks(drawing([pt(0, 0), line(-500, -200, 500, 200)], 1, 0))).toHaveLength(0);
  });
});

describe('points on screen and in PNG (the canvas)', () => {
  it('keeps neighbouring marks separate on Fit and measures the same paths in preview and PDF', () => {
    for (const pdsize of [6, -3, 0]) {
      const doc = drawing([pt(-6, 0), pt(6, 0), line(-60, -32, 60, 32)], 34, pdsize);
      for (const scale of [0, 1, 2]) {
        const vp = { id: 'v', x: 60, y: 50, width: 300, height: 180, camera: { x: 0, y: 0, zoom: 1 }, scale, locked: false, frozenLayers: [] };
        for (const viewports of [[], [vp]]) {
          const layout = sheet(doc, { scale, viewports });
          const printed = pdfInk(exportDocumentToPdf(doc, layout), MARK).strokes.filter(p => p.length === 2 && p[0].y === p[1].y);
          expect(printed).toHaveLength(2);
          const width = (printed[0][1].x - printed[0][0].x) / PT;
          const height = viewports.length ? vp.height : windowMm().height;
          near(width, pdsize > 0 ? (scale ? 12 / scale : 9.6 * 25.4 / 96) : (pdsize ? 0.03 : 0.05) * height);
          for (const W of [480, 1280]) {
            const preview = canvasInk(ctx => renderPlotPreview(ctx, W, 800, doc, layout), MARK);
            const bars = preview.strokes.filter(p => p.length === 2 && p[0].y === p[1].y);
            expect(bars).toHaveLength(2);
            const { pxPerMm, sx } = computePaperSheetTransform(W, 800, layout);
            for (const i of [0, 1]) for (const j of [0, 1]) near((bars[i][j].x - sx) / pxPerMm, printed[i][j].x / PT);
          }
        }
      }
    }
  });

  it('every PDMODE is drawn, PDMODE 1 is not, and the screen takes the PDSIZE size', () => {
    for (const mode of [0, 2, 3, 4, 32, 33, 34, 35, 64, 66, 98]) {
      expect(screenMarks(drawing([pt(0, 0)], mode, 6)), `PDMODE ${mode}`).toHaveLength(1);
    }
    expect(screenMarks(drawing([pt(0, 0)], 1, 6))).toHaveLength(0);
    // tastatur-valg-01: the screen follows PDSIZE as on paper. PDSIZE 6 units at zoom 2 → S = 12 px, the plus 24 px across.
    near(screenMarks(drawing([pt(0, 0)], 2, 6))[0].w, 24, 0.01);
    // PDSIZE -10 → 10 % of the 800 px view height across.
    near(screenMarks(drawing([pt(0, 0)], 2, -10))[0].h, 80, 0.01);
    near(screenMarks(drawing([pt(0, 0)], 2, 0))[0].w, 800 * 0.05);
    near(screenMarks(drawing([pt(0, 0)], 2, -3))[0].w, 800 * 0.03);
  });

  it('keeps dot diameter and paper-space marks independent of preview resolution', () => {
    for (const mode of [0, 3, 33, 66, 98]) {
      for (const size of [0, 3, -2]) {
        const doc = drawing([line(-60, -32, 60, 32)], mode, size);
        const layout = sheet(doc, { paperEntities: [pt(70, 50)] });
        const pdf = pdfMarks(doc, layout);
        expect(pdf).toHaveLength(1);
        const preview = pxMarks(canvasInk(ctx => renderPlotPreview(ctx, 420, 400, doc, layout), MARK));
        expect(preview).toHaveLength(1);
        const { pxPerMm } = computePaperSheetTransform(420, 400, layout);
        near(preview[0].w / pxPerMm, pdf[0].w);
        near(preview[0].h / pxPerMm, pdf[0].h);
      }
    }
  });

  it('the plot preview shows the printed size', () => {
    const doc = drawing([pt(0, 0), line(-1000, -400, 1000, 400)], 2, -10);
    const layout = sheet(doc);
    const W = 1000, H = 800;
    const found = pxMarks(canvasInk((ctx) => renderPlotPreview(ctx, W, H, doc, layout), MARK));
    expect(found).toHaveLength(1);
    const { pxPerMm } = computePaperSheetTransform(W, H, layout);
    // 10 % of the model window height on the sheet (the preview's window matches the PDF's within its title band).
    expect(found[0].h / pxPerMm).toBeGreaterThan(windowMm().height * 0.1 - 1);
    expect(found[0].h / pxPerMm).toBeLessThan(windowMm().height * 0.1 + 1);
  });
});
