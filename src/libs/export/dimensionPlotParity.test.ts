import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  computeDimensionTextPos,
  createBlankDocument,
  dimensionDisplayGeometry,
  resolveDimStyle,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type LayoutConfig,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { HELVETICA_CAP_EM } from '@core/textMetrics';
import { renderCadScene, screenToWorld } from '../renderer/canvasRenderer';
import { screenInkColor } from '@core/colors';
import { exportDocumentToPdf } from './pdfExporter';
import { helveticaAdvanceEm } from './pdfUnicodeAndImages';
import { exportDocumentToSvg } from './svgExporter';

// The screen is the reference. For every dimension type, with the text inside and outside,
// the PDF (plot, print and tiled print use the same writer) and the SVG must ink the same lines,
// arrows and text as the canvas. The PDF is measured in its own vector data (content stream
// operators), not re-imported through Desk2D.

const DIM = '#ff00ff';
const REF = '#00ff00';
type Seg = [Point2D, Point2D];

const base = { layer: '0', linetype: 'CONTINUOUS' as const, lineweight: 0.25, ltscale: 1 };
const dim = (id: string, fields: Partial<DimensionEntity> & Pick<DimensionEntity, 'dimType' | 'p1' | 'p2' | 'textPos'>): DimensionEntity =>
  ({ ...base, color: DIM, id, type: 'dimension', ...fields }) as DimensionEntity;

const C = { x: 0, y: 0 };

/**
 * The answer key. `ink` lists straight strokes that must be visible in every output, with a short
 * name. The radial leader runs from the arrow on the rim towards the label, so `leader` stops short
 * of the text: only its first 80 % is required.
 */
interface Case {
  name: string;
  dim: DimensionEntity;
  label: string;
  ink: Array<{ what: string; seg: Seg }>;
  /** Further lettering that must be shown (the DIMINSPECT label and rate). */
  texts?: string[];
}

const toward = (a: Point2D, b: Point2D, t: number): Point2D => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export const FACIT: Case[] = [
  {
    name: 'linear, text between the extension lines',
    dim: dim('lin-in', { dimType: 'linear', linearDir: 'horizontal', p1: { x: -30, y: 0 }, p2: { x: 30, y: 0 }, textPos: { x: 0, y: 20 } }),
    label: '60.00',
    ink: [{ what: 'dimension line', seg: [{ x: -30, y: 20 }, { x: 30, y: 20 }] }],
  },
  {
    name: 'linear, text placed outside the extension lines',
    dim: dim('lin-out', { dimType: 'linear', linearDir: 'horizontal', p1: { x: -10, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 45, y: 20 } }),
    label: '20.00',
    ink: [{ what: 'dimension line', seg: [{ x: -10, y: 20 }, { x: 10, y: 20 }] }],
  },
  {
    name: 'aligned, text inside',
    dim: dim('ali-in', { dimType: 'aligned', p1: { x: -30, y: -30 }, p2: { x: 30, y: 30 }, textPos: { x: -10, y: 10 } }),
    label: '84.85',
    ink: [],
  },
  {
    name: 'aligned, text outside',
    dim: dim('ali-out', { dimType: 'aligned', p1: { x: -10, y: -10 }, p2: { x: 10, y: 10 }, textPos: { x: 30, y: 50 } }),
    label: '28.28',
    ink: [],
  },
  {
    name: 'angular, text inside the angle',
    dim: dim('ang-in', { dimType: 'angular', p1: C, p2: { x: 60, y: 0 }, p3: { x: 0, y: 60 }, textPos: { x: 28, y: 28 } }),
    label: '90.00°',
    ink: [],
  },
  {
    name: 'angular, text outside the angle',
    dim: dim('ang-out', { dimType: 'angular', p1: C, p2: { x: 60, y: 0 }, p3: { x: 0, y: 60 }, textPos: { x: 70, y: 70 } }),
    label: '90.00°',
    ink: [],
  },
  {
    name: 'radius, text inside the circle',
    dim: dim('rad-in', { dimType: 'radius', p1: C, p2: { x: 40, y: 0 }, textPos: { x: 15, y: 15 } }),
    label: 'R40.00',
    // The line breaks around the value with DIMGAP (maal-hjaelpebue-02 F1): letters 11.55 × 2.5 from y 15.875, gap 0.625.
    ink: [
      { what: 'radius line up to the value', seg: [C, { x: 15.25, y: 15.25 }] },
      { what: 'radius line after the value', seg: [{ x: 19.125, y: 19.125 }, { x: 28.28, y: 28.28 }] },
    ],
  },
  {
    name: 'radius, text outside the circle',
    dim: dim('rad-out', { dimType: 'radius', p1: C, p2: { x: 40, y: 0 }, textPos: { x: 60, y: 45 } }),
    label: 'R40.00',
    ink: [
      { what: 'radius line', seg: [C, { x: 32, y: 24 }] },
      { what: 'leader from the arrow to the text', seg: [{ x: 32, y: 24 }, toward({ x: 32, y: 24 }, { x: 60, y: 45 }, 0.8)] },
    ],
  },
  {
    name: 'radius on arc, text outside the arc span (extension arc)',
    dim: dim('rad-arc-ext', {
      dimType: 'radius', p1: C, p2: { x: -28.284271, y: -28.284271 }, textPos: { x: 60, y: 45 },
      arcExtent: { start: Math.PI, end: Math.PI * 1.5 },
    }),
    label: 'R40.00',
    ink: [
      { what: 'radius line', seg: [C, { x: 32, y: 24 }] },
      { what: 'leader from the arrow to the text', seg: [{ x: 32, y: 24 }, toward({ x: 32, y: 24 }, { x: 60, y: 45 }, 0.8)] },
    ],
  },
  {
    name: 'diameter, text inside the circle',
    dim: dim('dia-in', { dimType: 'diameter', p1: C, p2: { x: 40, y: 0 }, textPos: { x: 15, y: 15 } }),
    label: 'Ø80.00',
    ink: [
      { what: 'diameter line up to the value', seg: [{ x: -28.28, y: -28.28 }, { x: 15.25, y: 15.25 }] },
      { what: 'diameter line after the value', seg: [{ x: 19.125, y: 19.125 }, { x: 28.28, y: 28.28 }] },
    ],
  },
  {
    name: 'diameter, text outside the circle (Ø160 flange in K2)',
    dim: dim('dia-out', { dimType: 'diameter', p1: C, p2: { x: 40, y: 0 }, textPos: { x: 60, y: 45 } }),
    label: 'Ø80',
    ink: [
      { what: 'diameter line', seg: [{ x: -32, y: -24 }, { x: 32, y: 24 }] },
      { what: 'leader from the arrow to the text', seg: [{ x: 32, y: 24 }, toward({ x: 32, y: 24 }, { x: 60, y: 45 }, 0.8)] },
    ],
  },
  {
    name: 'diameter, text outside below the circle',
    dim: dim('dia-low', { dimType: 'diameter', p1: C, p2: { x: 40, y: 0 }, textPos: { x: -45, y: -60 } }),
    label: 'Ø80',
    ink: [
      { what: 'diameter line', seg: [{ x: 24, y: 32 }, { x: -24, y: -32 }] },
      { what: 'leader from the arrow to the text', seg: [{ x: -24, y: -32 }, toward({ x: -24, y: -32 }, { x: -45, y: -60 }, 0.3)] },
    ],
  },
  {
    name: 'ordinate, text near the feature',
    dim: dim('ord-in', { dimType: 'ordinate', ordinateAxis: 'x', p1: { x: 20, y: 0 }, p2: { x: 0, y: 0 }, textPos: { x: 20, y: 25 } }),
    label: '20.00',
    ink: [],
  },
  {
    name: 'ordinate, text far from the feature',
    dim: dim('ord-out', { dimType: 'ordinate', ordinateAxis: 'x', p1: { x: 20, y: 0 }, p2: { x: 0, y: 0 }, textPos: { x: 35, y: 70 } }),
    label: '20.00',
    ink: [],
  },
  {
    name: 'arc length, text on the arc',
    dim: dim('arcl-in', { dimType: 'arcLength', p1: C, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 42, y: 42 } }),
    label: '⌒78.54',
    ink: [],
  },
  {
    name: 'arc length, text outside the arc',
    dim: dim('arcl-out', { dimType: 'arcLength', p1: C, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 70, y: 70 } }),
    label: '⌒78.54',
    ink: [],
  },
  {
    name: 'jogged radius, text inside',
    dim: dim('jog-in', { dimType: 'jogged', p1: C, p2: { x: 28.284271, y: 28.284271 }, jogPoint: { x: 70, y: -10 }, textPos: { x: 20, y: 20 } }),
    label: 'R40.00',
    ink: [],
  },
  {
    name: 'jogged radius, text outside',
    dim: dim('jog-out', { dimType: 'jogged', p1: C, p2: { x: 28.284271, y: 28.284271 }, jogPoint: { x: 70, y: -10 }, textPos: { x: 55, y: 55 } }),
    label: 'R40.00',
    ink: [],
  },
  {
    name: 'jogged radius without an override centre (zig-zag on the radius)',
    dim: dim('jog-plain', { dimType: 'jogged', p1: C, p2: { x: 40, y: 0 }, textPos: { x: 30, y: 30 } }),
    label: 'R40.00',
    ink: [],
  },
  {
    name: 'linear with a jog line (DIMJOGLINE), text inside',
    dim: dim('jogline', { dimType: 'linear', linearDir: 'horizontal', p1: { x: -40, y: 0 }, p2: { x: 40, y: 0 }, textPos: { x: 0, y: 20 }, jogPoint: { x: 22, y: 20 } }),
    label: '80.00',
    ink: [
      { what: 'dimension line left of the jog', seg: [{ x: -40, y: 20 }, { x: 10, y: 20 }] },
    ],
  },
  {
    name: 'inspection dimension (DIMINSPECT), round frame',
    dim: dim('inspect-round', { dimType: 'linear', linearDir: 'horizontal', p1: { x: -40, y: 0 }, p2: { x: 40, y: 0 }, textPos: { x: 0, y: 20 }, inspection: { shape: 'round', label: 'A', rate: '100%' } }),
    label: '80.00',
    texts: ['A', '100%'],
    ink: [{ what: 'dimension line', seg: [{ x: -40, y: 20 }, { x: 40, y: 20 }] }],
  },
  {
    name: 'inspection dimension (DIMINSPECT), angular frame, diameter with text outside',
    dim: dim('inspect-angular', { dimType: 'diameter', p1: C, p2: { x: 40, y: 0 }, textPos: { x: 60, y: 45 }, inspection: { shape: 'angular', label: 'B', rate: '25%' } }),
    label: 'Ø80.00',
    texts: ['B', '25%'],
    ink: [{ what: 'diameter line', seg: [{ x: -32, y: -24 }, { x: 32, y: 24 }] }],
  },
];

function drawing(c: Case): CadDocument {
  const doc = createBlankDocument('Dimension parity', 'mm');
  doc.settings = { ...doc.settings, gridVisible: false };
  // The green frame fixes the scale and centre of every output (PDF fits, centres and scales on it).
  const frame: CadEntity = {
    ...base, color: REF, id: 'frame', type: 'polyline', closed: true,
    vertices: [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }],
  } as unknown as CadEntity;
  doc.entities = [frame, c.dim];
  return doc;
}

// ---------- the outputs, as world-space strokes and filled outlines of one colour ----------

interface Ink { strokes: Point2D[][]; fills: Point2D[][]; texts: string[] }

const sameColor = (style: unknown, hex: string) => String(style).toLowerCase() === hex;

/** Canvas: record moveTo / lineTo / arc under the current transform and map them back to the world. */
function canvasInk(doc: CadDocument, drawn: string): Ink {
  // sort-paa-moerkt-01: the light Model Space canvas shows a colour below 3 : 1 (pure magenta, pure green) a little
  // darker; the lines are the same, so the answer key looks for the colour as the screen shows it.
  const color = screenInkColor(drawn, 'light');
  const W = 1000, H = 1000;
  const toWorld = (p: Point2D) => screenToWorld(p, doc.camera, W, H);
  const out: Ink = { strokes: [], fills: [], texts: [] };
  let m = [1, 0, 0, 1, 0, 0];
  const stack: Array<{ m: number[]; s: Record<string, unknown>; clips: Point2D[][][] }> = [];
  // Active clip regions in screen space (each an even-odd set of loops), as the canvas would apply them.
  let clips: Point2D[][][] = [];
  const evenOdd = (p: Point2D, loops: Point2D[][]) => {
    let inside = false;
    for (const loop of loops) {
      for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i], b = loop[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      }
    }
    return inside;
  };
  const visible = (p: Point2D) => clips.every((c) => evenOdd(p, c));
  /** Keep only the parts of a screen polyline the clip lets through (resampled at 0.5 px). */
  const clipped = (pl: Point2D[]): Point2D[][] => {
    if (!clips.length) return [pl];
    const runs: Point2D[][] = [];
    let cur: Point2D[] = [];
    for (let i = 1; i < pl.length; i++) {
      const a = pl[i - 1], b = pl[i];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
      for (let k = i === 1 ? 0 : 1; k <= n; k++) {
        const q = toward(a, b, k / n);
        if (visible(q)) cur.push(q);
        else if (cur.length) { if (cur.length > 1) runs.push(cur); cur = []; }
      }
    }
    if (cur.length > 1) runs.push(cur);
    return runs;
  };
  let state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  let path: Point2D[][] = [];
  // Curves only occur in lettering (the arc-length symbol); they are text, not dimension lines.
  let glyph = false;
  const apply = (x: number, y: number): Point2D => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
  const mul = (n: number[]) => {
    m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  };
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ m: [...m], s: { ...state }, clips: [...clips] }),
    restore: () => { const t = stack.pop(); if (t) { m = t.m; state = t.s; clips = t.clips; } },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => { m = [a, b, c, d, e, f]; },
    resetTransform: () => { m = [1, 0, 0, 1, 0, 0]; },
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
    rotate: (a: number) => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => mul([a, b, c, d, e, f]),
    beginPath: () => { path = []; glyph = false; },
    quadraticCurveTo: () => { glyph = true; },
    bezierCurveTo: () => { glyph = true; },
    moveTo: (x: number, y: number) => path.push([apply(x, y)]),
    lineTo: (x: number, y: number) => { if (!path.length) path.push([]); path[path.length - 1].push(apply(x, y)); },
    closePath: () => { const p = path[path.length - 1]; if (p?.length) p.push(p[0]); },
    arc: (cx: number, cy: number, r: number, a0: number, a1: number, ccw = false) => {
      let sweep = a1 - a0;
      if (ccw && sweep > 0) sweep -= Math.PI * 2;
      if (!ccw && sweep < 0) sweep += Math.PI * 2;
      if (Math.abs(a1 - a0) >= Math.PI * 2) sweep = ccw ? -Math.PI * 2 : Math.PI * 2;
      const steps = Math.max(8, Math.ceil(Math.abs(sweep) / 0.02));
      const pts: Point2D[] = [];
      for (let i = 0; i <= steps; i++) {
        const a = a0 + (sweep * i) / steps;
        pts.push(apply(cx + r * Math.cos(a), cy + r * Math.sin(a)));
      }
      if (!path.length) path.push([]);
      path[path.length - 1].push(...pts);
    },
    rect: (x: number, y: number, w: number, h: number) => path.push([apply(x, y), apply(x + w, y), apply(x + w, y + h), apply(x, y + h), apply(x, y)]),
    stroke: () => {
      if (!glyph && sameColor(state.strokeStyle, color)) out.strokes.push(...path.filter((p) => p.length > 1).flatMap(clipped).map((p) => p.map(toWorld)));
    },
    fill: () => { if (sameColor(state.fillStyle, color)) out.fills.push(...path.filter((p) => p.length > 2).map((p) => p.map(toWorld))); },
    fillText: (t: string) => { if (sameColor(state.fillStyle, color)) out.texts.push(t); },
    strokeText: () => {},
    // Helvetica advances (what the PDF lays out with) at the current font size; ascent/descent like a sans font.
    measureText: (t: string) => {
      const px = parseFloat(/([\d.]+)px/.exec(String(state.font))?.[1] ?? '10');
      const width = helveticaAdvanceEm(t, /\b(600|700|bold)\b/.test(String(state.font))) * px;
      return { width, actualBoundingBoxLeft: width / 2, actualBoundingBoxRight: width / 2, actualBoundingBoxAscent: px * 0.72, actualBoundingBoxDescent: px * 0.21 };
    },
    setLineDash: () => {},
    getLineDash: () => [],
    clip: () => { clips = [...clips, path.map((p) => [...p])]; },
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    drawImage: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : undefined),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  doc.camera = { x: 0, y: 0, zoom: 4 };
  renderCadScene(proxy as unknown as CanvasRenderingContext2D, W, H, doc, {
    theme: 'light', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  });
  return out;
}

/** PDF: run the page content stream (m l c h re S s f f* B q Q cm RG rg Tj) and map points through the green frame. */
function pdfInk(doc: CadDocument, color: string): Ink {
  const layout: LayoutConfig = { ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: doc.settings.units === 'ft' ? 0 : 1, viewports: [], showTitleBlock: false, autoDarkenLightColors: false, monochrome: false };
  doc.layouts = [layout];
  const bytes = exportDocumentToPdf(doc, layout);
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).filter((s) => / [ml]\b/.test(s));
  const toks = streams.join('\n').match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const page = { strokes: [] as Point2D[][], fills: [] as Point2D[][], texts: [] as string[], strokeRgb: '', fillRgb: '' };
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string; f: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  const P = (x: number, y: number): Point2D => ({ x: ctm[0] * x + ctm[2] * y + ctm[4], y: ctm[1] * x + ctm[3] * y + ctm[5] });
  const rgb = (a: number[]) => a.slice(-3).map((v) => Math.round(v * 255)).join(',');
  const want = color.slice(1).match(/../g)!.map((h) => parseInt(h, 16)).join(',');
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: page.strokeRgb, f: page.fillRgb }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; page.strokeRgb = s.s; page.fillRgb = s.f; } break; }
      case 'cm': { const [a, b, c, d, e, f] = num.slice(-6); ctm = [a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3], c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3], e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5]]; break; }
      case 'RG': page.strokeRgb = rgb(num); break;
      case 'rg': page.fillRgb = rgb(num); break;
      case 'm': path.push([P(num[num.length - 2], num[num.length - 1])]); break;
      case 'l': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 'c': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 'h': { const p = path[path.length - 1]; if (p?.length) p.push(p[0]); break; }
      case 're': { const [x, y, w, h] = num.slice(-4); path.push([P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h), P(x, y)]); break; }
      case 'S': case 's': if (page.strokeRgb === want) page.strokes.push(...path.filter((p) => p.length > 1)); path = []; break;
      case 'f': case 'f*': case 'F': if (page.fillRgb === want) page.fills.push(...path.filter((p) => p.length > 2)); path = []; break;
      case 'B': case 'B*': if (page.strokeRgb === want) page.strokes.push(...path); if (page.fillRgb === want) page.fills.push(...path); path = []; break;
      case 'n': path = []; break;
      default:
        if (t.startsWith('(') && page.fillRgb === want) page.texts.push(t.slice(1, -1).replace(/\\([0-7]{1,3}|.)/g, (_, e: string) => (/^[0-7]+$/.test(e) ? String.fromCharCode(parseInt(e, 8)) : e)));
    }
    if (!/^-?[\d.]+$/.test(t)) num = [];
  }
  return { strokes: page.strokes, fills: page.fills, texts: page.texts };
}

/** SVG: <line>, <path d="M L">, <polygon>, <circle>, <text>, with world Y = -SVG y. */
function svgInk(doc: CadDocument, color: string): Ink {
  const svg = exportDocumentToSvg(doc, { background: false });
  const W = (x: string, y: string): Point2D => ({ x: Number(x), y: -Number(y) });
  const out: Ink = { strokes: [], fills: [], texts: [] };
  for (const tag of svg.match(/<(line|path|polygon|circle|text)\b[^>]*>(?:[^<]*<\/text>)?/g) ?? []) {
    const attr = (k: string) => new RegExp(`\\s${k}="([^"]*)"`).exec(tag)?.[1];
    const stroked = attr('stroke')?.toLowerCase() === color;
    const filled = attr('fill')?.toLowerCase() === color;
    if (tag.startsWith('<line') && stroked) out.strokes.push([W(attr('x1')!, attr('y1')!), W(attr('x2')!, attr('y2')!)]);
    else if (tag.startsWith('<path') && (stroked || filled)) {
      const parts: Point2D[][] = [];
      let cur = { x: 0, y: 0 };
      for (const [, cmd, args] of attr('d')!.matchAll(/([MLZA])([^MLZA]*)/gi)) {
        const n = (args.match(/-?[\d.]+(?:e-?\d+)?/gi) ?? []).map(Number);
        if (/m/i.test(cmd)) { cur = { x: n[0], y: n[1] }; parts.push([W(`${n[0]}`, `${n[1]}`)]); }
        else if (/l/i.test(cmd)) { cur = { x: n[0], y: n[1] }; parts[parts.length - 1].push(W(`${n[0]}`, `${n[1]}`)); }
        else if (/z/i.test(cmd)) parts[parts.length - 1].push(parts[parts.length - 1][0]);
        else {
          // A circular arc (rx = ry, no rotation), sampled as the SVG spec's endpoint-to-centre conversion.
          const [r, , , large, sweep, x2, y2] = n;
          const hx = (cur.x - x2) / 2, hy = (cur.y - y2) / 2;
          const k = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, (r * r - hx * hx - hy * hy) / (hx * hx + hy * hy)));
          const cx = k * hy + (cur.x + x2) / 2, cy = -k * hx + (cur.y + y2) / 2;
          const t1 = Math.atan2(cur.y - cy, cur.x - cx);
          let dt = Math.atan2(y2 - cy, x2 - cx) - t1;
          if (sweep && dt < 0) dt += 2 * Math.PI;
          if (!sweep && dt > 0) dt -= 2 * Math.PI;
          for (let i = 1; i <= 32; i++) {
            const t = t1 + (dt * i) / 32;
            parts[parts.length - 1].push(W(`${cx + r * Math.cos(t)}`, `${cy + r * Math.sin(t)}`));
          }
          cur = { x: x2, y: y2 };
        }
      }
      (stroked ? out.strokes : out.fills).push(...parts);
    } else if (tag.startsWith('<polygon') && filled) {
      const pts = attr('points')!.trim().split(/\s+/).map((pair) => { const [x, y] = pair.split(','); return W(x, y); });
      out.fills.push([...pts, pts[0]]);
    } else if (tag.startsWith('<circle') && filled) {
      const c = W(attr('cx')!, attr('cy')!), r = Number(attr('r'));
      out.fills.push(Array.from({ length: 33 }, (_, i) => ({ x: c.x + r * Math.cos((i / 32) * Math.PI * 2), y: c.y + r * Math.sin((i / 32) * Math.PI * 2) })));
    } else if (tag.startsWith('<text') && filled) {
      out.texts.push(tag.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    }
  }
  return out;
}

// ---------- geometry checks ----------

/** Fit "world = a * output + b" per axis from the green frame (its extreme points). */
function frameTransform(frame: Ink): (p: Point2D) => Point2D {
  const pts = [...frame.strokes, ...frame.fills].flat();
  const minX = Math.min(...pts.map((p) => p.x)), maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y)), maxY = Math.max(...pts.map((p) => p.y));
  const sx = 200 / (maxX - minX), sy = 200 / (maxY - minY);
  return (p) => ({ x: -100 + (p.x - minX) * sx, y: -100 + (p.y - minY) * sy });
}

function sample(paths: Point2D[][], step = 0.25): Point2D[] {
  const out: Point2D[] = [];
  for (const p of paths) {
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
      for (let k = 0; k <= n; k++) out.push(toward(a, b, k / n));
    }
  }
  return out;
}

function distToPaths(p: Point2D, paths: Point2D[][]): number {
  let best = Infinity;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const L = dx * dx + dy * dy;
      const t = L > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0;
      best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
    }
  }
  return best;
}

/**
 * The label's own box (a circle around the lettering). Lines may stop a little earlier or later at the
 * edge of the text, because the screen measures Inter and the PDF Helvetica; the text is checked by itself.
 */
function labelZone(c: Case): { centre: Point2D; radius: number } {
  const doc = drawing(c);
  const ds = resolveDimStyle(c.dim, doc);
  const th = ds.textHeight * (c.dim.dimScale ?? ds.scale ?? 1);
  const g = computeDimensionGeometry(c.dim, doc, true);
  const p = computeDimensionTextPos(g, th);
  const up = { x: -Math.sin(g.textAngle), y: Math.cos(g.textAngle) };
  // Font size whose capitals are the text height; the capitals' middle is half a height above the baseline.
  const width = (helveticaAdvanceEm(g.label.replace(/⌒/g, 'MM'), true) * th) / HELVETICA_CAP_EM;
  return { centre: { x: p.x + up.x * th * 0.5, y: p.y + up.y * th * 0.5 }, radius: width / 2 + th * 0.6 };
}

/** Longest run of A's ink (in mm) that B does not cover within `tol`. 0 means B covers A. */
function uncovered(a: Point2D[][], b: Point2D[][], tol: number, skip?: { centre: Point2D; radius: number }): { mm: number; at?: Point2D } {
  let worst = 0, run = 0, at: Point2D | undefined, start: Point2D | undefined;
  for (const path of a) {
    run = 0;
    for (const p of sample([path])) {
      if (skip && Math.hypot(p.x - skip.centre.x, p.y - skip.centre.y) < skip.radius) { run = 0; start = undefined; continue; }
      if (distToPaths(p, b) > tol) {
        start ??= p;
        run += 0.25;
        if (run > worst) { worst = run; at = start; }
      } else {
        run = 0;
        start = undefined;
      }
    }
  }
  return { mm: worst, at };
}

function inWorld(ink: Ink, map: (p: Point2D) => Point2D): Ink {
  return { strokes: ink.strokes.map((p) => p.map(map)), fills: ink.fills.map((p) => p.map(map)), texts: ink.texts };
}

const OUTPUTS = {
  canvas: canvasInk,
  pdf: pdfInk,
  svg: svgInk,
} as const;

function render(c: Case, out: keyof typeof OUTPUTS): Ink {
  const doc = drawing(c);
  const fn = OUTPUTS[out];
  const dimInk = fn(structuredClone(doc), DIM);
  const map = out === 'canvas' ? (p: Point2D) => p : frameTransform(fn(structuredClone(doc), REF));
  return inWorld(dimInk, map);
}


describe('dimension answer key: screen, PDF and SVG ink the same', () => {
  it.each([3, 4])('shows both inch limits at tolerance precision in format %i', unitFormat => {
    const doc = drawing(FACIT[0]);
    doc.settings.units = 'ft';
    const e = doc.entities[1] as DimensionEntity;
    doc.entities[1] = { ...e, p1: { x: -8, y: 0 }, p2: { x: 8, y: 0 },
      styleOverrides: { unitFormat, linearFactor: 12, toleranceMode: 'limits',
        tolerancePrecision: 3, toleranceUpper: 0.005, toleranceLower: 0.005 } };
    for (const [output, ink] of Object.entries(OUTPUTS)) {
      const text = ink(structuredClone(doc), DIM).texts.join('').replace(/&quot;/g, '"');
      expect.soft(text, output).toContain('192.005"/191.995"');
    }
  });

  it('the answer key covers every dimension type with text inside and outside', () => {
    const types = new Set(FACIT.map((c) => c.dim.dimType));
    expect([...types].sort()).toEqual(['aligned', 'angular', 'arcLength', 'diameter', 'jogged', 'linear', 'ordinate', 'radius']);
    for (const t of types) expect(FACIT.filter((c) => c.dim.dimType === t).length).toBeGreaterThanOrEqual(2);
  });

  describe.each(FACIT)('$name', (c) => {
    const ink = Object.fromEntries((Object.keys(OUTPUTS) as Array<keyof typeof OUTPUTS>).map((o) => [o, render(c, o)])) as Record<keyof typeof OUTPUTS, Ink>;

    it.each(Object.keys(OUTPUTS))('%s inks every line of the answer key and shows the label', (o) => {
      const got = ink[o as keyof typeof OUTPUTS];
      for (const { what, seg } of c.ink) {
        expect(uncovered([seg], got.strokes, 0.4).mm, `${o}: ${what}`).toBe(0);
      }
      const shown = got.texts.join(' ').replace(/\s+/g, '');
      for (const t of [c.label, ...(c.texts ?? [])]) expect(shown, `${o}: text ${t}`).toContain(t.replace(/^⌒/, ''));
    });

    it.each(['pdf', 'svg'] as const)('%s draws what the screen draws, and nothing else', (o) => {
      const tol = 0.4;
      const screen = ink.canvas, plot = ink[o];
      expect(screen.strokes.length).toBeGreaterThan(0);
      const zone = labelZone(c);
      const missing = uncovered(screen.strokes, plot.strokes, tol, zone);
      expect(missing.mm, `${o} misses ${missing.mm} mm of the screen's lines near ${JSON.stringify(missing.at)}`).toBeLessThanOrEqual(0.5);
      const extra = uncovered(plot.strokes, screen.strokes, tol, zone);
      expect(extra.mm, `${o} has ${extra.mm} mm of lines the screen does not show near ${JSON.stringify(extra.at)}`).toBeLessThanOrEqual(0.5);
      const arrows = uncovered(screen.fills, plot.fills, tol);
      expect(arrows.mm, `${o} misses arrow ink near ${JSON.stringify(arrows.at)}`).toBeLessThanOrEqual(0.5);
    });
  });

  it('screen, PDF and SVG take radius and diameter leaders from one shared geometry', () => {
    for (const id of ['rad-out', 'dia-out', 'dia-low']) {
      const c = FACIT.find((f) => f.dim.id === id)!;
      const g = dimensionDisplayGeometry(c.dim, drawing(c));
      expect(g.ext1Start && g.ext1End, id).toBeTruthy();
      expect(g, id).toEqual(computeDimensionGeometry(c.dim, drawing(c), true));
    }
    // Text inside the circle: no leader anywhere.
    const inside = FACIT.find((f) => f.dim.id === 'dia-in')!;
    expect(dimensionDisplayGeometry(inside.dim, drawing(inside)).ext1Start).toBeUndefined();
  });
});
