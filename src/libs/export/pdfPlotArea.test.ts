import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  sheetPrintsNothing,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PlotAreaChoice,
} from '@core/index';
import { computePaperSheetTransform, viewportScalesSummary } from '@core/paperSheet';
import { PlotChoiceMemory } from '@core/plotChoices';
import type { Point2D } from '@geom/index';
import { renderPlotPreview } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { checkSheetFit } from './sheetFit';

const PT = 72 / 25.4;

function pdfStrokesMm(bytes: Uint8Array): Array<{ color: string; pts: Point2D[] }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  const out: Array<{ color: string; pts: Point2D[] }> = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  let stroke = '0,0,0';
  const P = (x: number, y: number): Point2D => ({
    x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT,
    y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT,
  });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: stroke }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.s; } break; }
      case 'cm': {
        const [a, b, c, d, e, f] = num.slice(-6);
        ctm = [
          a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3],
          c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3],
          e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5],
        ];
        break;
      }
      case 'RG': stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(','); break;
      case 'm': path.push([P(num[num.length - 2], num[num.length - 1])]); break;
      case 'l': case 'c': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 're': { const [x, y, w, h] = num.slice(-4); path.push([P(x, y), P(x + w, y + h)]); break; }
      case 'S': case 's': case 'B':
        out.push(...path.filter((p) => p.length > 1).map((pts) => ({ color: hexOf(stroke), pts })));
        path = [];
        break;
      case 'n': case 'f': case 'f*': path = []; break;
    }
    num = [];
  }
  return out;
}

function pdfClipRectsMm(bytes: Uint8Array): Array<{ x: number; y: number; w: number; h: number }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  return [...stream.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re W n/g)].map((m) => ({
    x: Number(m[1]) / PT,
    y: Number(m[2]) / PT,
    w: Number(m[3]) / PT,
    h: Number(m[4]) / PT,
  }));
}

function previewColors(doc: CadDocument, layout: LayoutConfig, plotArea?: PlotAreaChoice): Set<string> {
  const W = 400;
  const H = 300;
  const seen = new Set<string>();
  const state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<Record<string, unknown>> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ ...state }),
    restore: () => { const s = stack.pop(); if (s) Object.assign(state, s); },
    stroke: () => seen.add(String(state.strokeStyle).toLowerCase()),
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 6 }),
    getLineDash: () => [],
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  computePaperSheetTransform(W, H, layout);
  renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout, null, plotArea);
  return seen;
}

function makeHouseAndScratchDoc(): { doc: CadDocument; houseIds: string[] } {
  const doc = createBlankDocument('HousePlan', 'mm');
  const b = makeBaseProps(doc);
  // House at (0,0)-(6000,4000) in blue (#0000cc)
  const h1: CadEntity = { ...b, id: 'h1', color: '#0000cc', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 6000, y: 0 } };
  const h2: CadEntity = { ...b, id: 'h2', color: '#0000cc', type: 'line', p1: { x: 6000, y: 0 }, p2: { x: 6000, y: 4000 } };
  const h3: CadEntity = { ...b, id: 'h3', color: '#0000cc', type: 'line', p1: { x: 6000, y: 4000 }, p2: { x: 0, y: 4000 } };
  const h4: CadEntity = { ...b, id: 'h4', color: '#0000cc', type: 'line', p1: { x: 0, y: 4000 }, p2: { x: 0, y: 0 } };
  // Extra scratch shapes far above at (0,8000)-(6000,15000) in red (#cc0000)
  const s1: CadEntity = { ...b, id: 's1', color: '#cc0000', type: 'line', p1: { x: 0, y: 8000 }, p2: { x: 6000, y: 8000 } };
  const s2: CadEntity = { ...b, id: 's2', color: '#cc0000', type: 'line', p1: { x: 6000, y: 8000 }, p2: { x: 6000, y: 15000 } };
  // Neighbor right next to house at y=4500 (inside A3 sheet height if unclipped!) in green (#008800)
  const n1: CadEntity = { ...b, id: 'n1', color: '#008800', type: 'line', p1: { x: 0, y: 4500 }, p2: { x: 6000, y: 4500 } };
  doc.entities = [h1, h2, h3, h4, s1, s2, n1];
  return { doc, houseIds: ['h1', 'h2', 'h3', 'h4'] };
}

function a3Layout(scale: number, extra: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'layout-1',
    name: 'Sheet 1',
    paperSize: 'A3',
    orientation: 'landscape',
    scale,
    monochrome: false,
    showTitleBlock: false,
    title: 'House',
    author: '',
    drawingNumber: '',
    revision: '',
    autoDarkenLightColors: false,
    ...extra,
  };
}

describe('Commit A: Plot area (Whole drawing / Window / Selection) & viewport scales', () => {
  it('Window plot area fits A3 at 1:50, measures exact 120 × 80 mm, and clips outside geometry', () => {
    const { doc } = makeHouseAndScratchDoc();
    const layout = a3Layout(50);
    // Whole drawing (6000 × 15000 mm) at 1:50 needs 120 × 300 mm -> does NOT fit A3 landscape (274.2 mm tall)
    expect(checkSheetFit(doc, layout)).not.toBeNull();

    const plotArea: PlotAreaChoice = { kind: 'window', box: { minX: 0, minY: 0, maxX: 6000, maxY: 4000 } };
    // Window (6000 × 4000 mm -> 120 × 80 mm) DOES fit cleanly
    expect(checkSheetFit(doc, layout, undefined, plotArea)).toBeNull();

    const pdf = exportDocumentToPdf(doc, layout, { plotArea });
    const strokes = pdfStrokesMm(pdf);
    const blue = strokes.filter((s) => s.color === '#0000cc');
    const red = strokes.filter((s) => s.color === '#cc0000');
    const green = strokes.filter((s) => s.color === '#008800');
    expect(blue.length).toBe(4);
    expect(red.length).toBe(0);
    expect(green.length).toBe(0);

    // Measure house width & height on paper: 6000/50 = 120 mm, 4000/50 = 80 mm
    const xs = blue.flatMap((s) => s.pts.map((p) => p.x));
    const ys = blue.flatMap((s) => s.pts.map((p) => p.y));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(120, 1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(80, 1);

    // Clip rect matches the 120 × 80 mm window on paper so a line crossing the border is clipped
    const clips = pdfClipRectsMm(pdf);
    expect(clips.some((r) => Math.abs(r.w - 120) < 0.3 && Math.abs(r.h - 80) < 0.3)).toBe(true);

    // Preview also excludes the scratch red line
    const shown = previewColors(doc, layout, plotArea);
    expect(shown.has('#0000cc')).toBe(true);
    expect(shown.has('#cc0000')).toBe(false);
  });

  it('Selection plot area outputs only selected entities including blocks and dimensions', () => {
    const doc = createBlankDocument('SelBlockDim', 'mm');
    const b = makeBaseProps(doc);
    doc.blocks.PART = {
      name: 'PART',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...b, id: 'blk-l1', color: '#0000cc', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...b, id: 'blk-l2', color: '#0000cc', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 50 } },
      ],
    };
    const ins: CadEntity = {
      ...b,
      id: 'ins1',
      color: '#0000cc',
      type: 'insert',
      blockName: 'PART',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const dim: CadEntity = {
      ...b,
      id: 'dim1',
      color: '#0000cc',
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
      textPos: { x: 50, y: -20 },
    };
    // Unselected entity INSIDE the same bounding box!
    const noise: CadEntity = { ...b, id: 'noise1', color: '#cc0000', type: 'line', p1: { x: 20, y: 10 }, p2: { x: 80, y: 40 } };
    doc.entities = [ins, dim, noise];

    const layout = a3Layout(1);
    const plotArea: PlotAreaChoice = { kind: 'selection', ids: ['ins1', 'dim1'] };
    const pdf = exportDocumentToPdf(doc, layout, { plotArea });
    const strokes = pdfStrokesMm(pdf);
    expect(strokes.filter((s) => s.color === '#cc0000').length).toBe(0);
    expect(strokes.filter((s) => s.color === '#0000cc').length).toBeGreaterThan(2);
    const raw = new TextDecoder('latin1').decode(pdf);
    expect(raw).toContain('(100');
  });

  it('Preserves exact physical scale in mm, cm, m, in and far from origin', () => {
    const cases: Array<{ unit: CadDocument['settings']['units']; len: number; scale: number; expectMm: number; offset: number }> = [
      { unit: 'mm', len: 100, scale: 1, expectMm: 100, offset: 0 },
      { unit: 'cm', len: 10, scale: 1, expectMm: 100, offset: 0 },
      { unit: 'm', len: 2, scale: 20, expectMm: 100, offset: 0 },
      { unit: 'in', len: 4, scale: 1, expectMm: 101.6, offset: 0 },
      { unit: 'mm', len: 150, scale: 1, expectMm: 150, offset: 1_000_000 },
    ];
    for (const c of cases) {
      const doc = createBlankDocument(`U_${c.unit}`, c.unit);
      const b = makeBaseProps(doc);
      doc.entities = [
        { ...b, id: 'e1', color: '#0000cc', type: 'line', p1: { x: c.offset, y: c.offset }, p2: { x: c.offset + c.len, y: c.offset } },
        { ...b, id: 'e2', color: '#cc0000', type: 'line', p1: { x: c.offset + c.len * 3, y: c.offset }, p2: { x: c.offset + c.len * 4, y: c.offset } },
      ];
      const plotArea: PlotAreaChoice = {
        kind: 'window',
        box: { minX: c.offset, minY: c.offset - c.len * 0.2, maxX: c.offset + c.len, maxY: c.offset + c.len * 0.2 },
      };
      const pdf = exportDocumentToPdf(doc, a3Layout(c.scale), { plotArea });
      const blue = pdfStrokesMm(pdf).filter((s) => s.color === '#0000cc');
      const red = pdfStrokesMm(pdf).filter((s) => s.color === '#cc0000');
      expect(red.length).toBe(0);
      expect(blue.length).toBe(1);
      const dx = Math.abs(blue[0].pts[1].x - blue[0].pts[0].x);
      expect(Math.abs(dx - c.expectMm), `${c.unit} offset=${c.offset}`).toBeLessThan(0.15);
    }
  });

  it('Detects empty window via sheetPrintsNothing', () => {
    const { doc } = makeHouseAndScratchDoc();
    const layout = a3Layout(50);
    expect(sheetPrintsNothing(doc, layout, { kind: 'window', box: { minX: 20000, minY: 20000, maxX: 25000, maxY: 25000 } })).toBe(true);
    expect(sheetPrintsNothing(doc, layout, { kind: 'window', box: { minX: 0, minY: 0, maxX: 6000, maxY: 4000 } })).toBe(false);
  });

  it('Formats viewport scales accurately instead of 0 or Fit when layout has viewports', () => {
    const single = a3Layout(0, {
      viewports: [{ id: 'vp1', x: 20, y: 20, width: 200, height: 150, scale: 50, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [], locked: false }],
    });
    expect(viewportScalesSummary(single, 'en')).toBe('1:50');
    const multi = a3Layout(0, {
      viewports: [
        { id: 'vp1', x: 20, y: 20, width: 150, height: 150, scale: 20, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [], locked: false },
        { id: 'vp2', x: 180, y: 20, width: 150, height: 150, scale: 50, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [], locked: false },
      ],
    });
    expect(viewportScalesSummary(multi, 'en')).toBe('1:20, 1:50');
  });

  it('PlotChoiceMemory keeps plotArea within a tab and clears it on forget', () => {
    const mem = new PlotChoiceMemory();
    const tab = { tabId: 't1', fileName: 'House.dxf' };
    const sheet = a3Layout(50);
    const area: PlotAreaChoice = { kind: 'window', box: { minX: 0, minY: 0, maxX: 100, maxY: 50 } };
    mem.remember(tab, sheet, { fields: { paperSize: 'A3', scale: 50 }, scaleText: '1:50', plotArea: area });
    expect(mem.recall(tab, sheet)?.choices.plotArea).toEqual(area);
    mem.forget(tab, sheet);
    expect(mem.recall(tab, sheet)).toBeNull();
  });
});
