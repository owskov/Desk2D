import { describe, expect, it } from 'vitest';
import {
  buildSheetPlotColorContext,
  createBlankDocument,
  makeBaseProps,
  resolvePlotEntityColorAndWeight,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from '@core/index';
import { PlotChoiceMemory } from '@core/plotChoices';
import { renderPlotPreview } from '../renderer/canvasRenderer';
import { computeTiledPdfGrid, exportTiledPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';

const PT = 72 / 25.4;

function recordPreviewStrokes(doc: CadDocument, layout: LayoutConfig, tileGrid?: Parameters<typeof renderPlotPreview>[5]) {
  const W = 360;
  const H = 290;
  const recorded: Array<{ color: string; lineWidth: number }> = [];
  const state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<Record<string, unknown>> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ ...state }),
    restore: () => { const s = stack.pop(); if (s) Object.assign(state, s); },
    stroke: () => recorded.push({ color: String(state.strokeStyle).toLowerCase(), lineWidth: Number(state.lineWidth) }),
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
  renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout, tileGrid ?? null);
  return recorded;
}

function pdfLineWeightsAndColors(bytes: Uint8Array): Array<{ color: string; widthMm: number }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  const out: Array<{ color: string; widthMm: number }> = [];
  let stroke = '0,0,0';
  let lwPt = 1;
  let num: number[] = [];
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    if (t === 'RG') stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(',');
    else if (t === 'w') lwPt = num[num.length - 1] ?? lwPt;
    else if (t === 'S' || t === 's') out.push({ color: hexOf(stroke), widthMm: lwPt / PT });
    num = [];
  }
  return out;
}

function makePenTableDoc(): CadDocument {
  const doc = createBlankDocument('WorkshopPanel', 'mm');
  // Default showLineweights is FALSE — preview must still reflect CTB/STB pen widths!
  doc.settings.showLineweights = false;
  const b = makeBaseProps(doc);
  doc.entities = [
    { ...b, id: 'heavy', color: '#ff3b30', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
    { ...b, id: 'med', color: '#007aff', type: 'line', p1: { x: 0, y: 50 }, p2: { x: 200, y: 50 } },
    { ...b, id: 'thin', color: '#34c759', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 200, y: 100 } },
  ] as CadEntity[];
  doc.ctbTable = [
    { sourceColor: '#ff3b30', outputColor: '#000000', lineweightMm: 0.7, screening: 100 },
    { sourceColor: '#007aff', outputColor: '#1e40af', lineweightMm: 0.25, screening: 100 },
    { sourceColor: '#34c759', outputColor: '#333333', lineweightMm: 0.13, screening: 50 },
  ];
  return doc;
}

function baseLayout(extra: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'l1',
    name: 'Sheet 1',
    paperSize: 'A3',
    orientation: 'landscape',
    scale: 1,
    monochrome: false,
    showTitleBlock: false,
    title: 'Workshop',
    author: '',
    drawingNumber: '',
    revision: '',
    autoDarkenLightColors: true,
    ...extra,
  };
}

describe('Commit C: Preview pen table parity (CTB/STB, monochrome, grayscale) & TILEDPLOT fixes', () => {
  it('Preview reflects CTB lineweights (0.70 > 0.25 > 0.13 mm) and colors even when showLineweights is false', () => {
    const doc = makePenTableDoc();
    const layout = baseLayout();
    const strokes = recordPreviewStrokes(doc, layout);

    const plotCtx = buildSheetPlotColorContext(doc, layout);
    const rHeavy = resolvePlotEntityColorAndWeight(doc.entities[0], doc, plotCtx, '#ff3b30', 0.25);
    const rMed = resolvePlotEntityColorAndWeight(doc.entities[1], doc, plotCtx, '#007aff', 0.25);
    const rThin = resolvePlotEntityColorAndWeight(doc.entities[2], doc, plotCtx, '#34c759', 0.25);

    const sHeavy = strokes.find((s) => s.color === rHeavy.color.toLowerCase());
    const sMed = strokes.find((s) => s.color === rMed.color.toLowerCase());
    const sThin = strokes.find((s) => s.color === rThin.color.toLowerCase());
    expect(sHeavy).toBeDefined();
    expect(sMed).toBeDefined();
    expect(sThin).toBeDefined();
    // Critical K6 regression: previously all 3 were flat 1.35 px when showLineweights === false!
    expect(sHeavy!.lineWidth).toBeGreaterThan(sMed!.lineWidth);
    expect(sMed!.lineWidth).toBeGreaterThan(sThin!.lineWidth);

    // PDF has matching colors and exact 0.70 / 0.25 / 0.13 mm lineweights
    const pdf = exportDocumentToPdf(doc, layout);
    const pdfLines = pdfLineWeightsAndColors(pdf);
    expect(pdfLines.some((l) => l.color === rHeavy.color.toLowerCase() && Math.abs(l.widthMm - 0.7) < 0.02)).toBe(true);
    expect(pdfLines.some((l) => l.color === rMed.color.toLowerCase() && Math.abs(l.widthMm - 0.25) < 0.02)).toBe(true);
    expect(pdfLines.some((l) => l.color === rThin.color.toLowerCase() && Math.abs(l.widthMm - 0.13) < 0.02)).toBe(true);
  });

  it('Preview follows Grayscale and Monochrome plot styles via the shared colors.ts resolver', () => {
    const doc = makePenTableDoc();
    const grayLayout = baseLayout({ plotStyleName: 'grayscale.ctb', monochrome: false });
    const grayCtx = buildSheetPlotColorContext(doc, grayLayout);
    const expectedMedGray = resolvePlotEntityColorAndWeight(doc.entities[1], doc, grayCtx, '#007aff', 0.25).color.toLowerCase();
    // Blue #1e40af becomes neutral gray R=G=B
    expect(expectedMedGray.slice(1, 3)).toBe(expectedMedGray.slice(3, 5));
    expect(expectedMedGray.slice(3, 5)).toBe(expectedMedGray.slice(5, 7));

    const grayStrokes = recordPreviewStrokes(doc, grayLayout);
    expect(grayStrokes.some((s) => s.color === expectedMedGray)).toBe(true);
    expect(grayStrokes.some((s) => s.color === '#1e40af')).toBe(false);

    // Monochrome also preserves CTB pen weights in preview
    const monoLayout = baseLayout({ monochrome: true });
    const monoStrokes = recordPreviewStrokes(doc, monoLayout).filter((s) => s.color === '#000000' || s.color === '#999999');
    const widths = new Set(monoStrokes.map((s) => Number(s.lineWidth.toFixed(2))));
    expect(widths.size).toBeGreaterThanOrEqual(2);

    // PlotChoiceMemory preserves plotStyleName (grayscale.ctb)
    const mem = new PlotChoiceMemory();
    const tab = { tabId: 't1' };
    mem.remember(tab, baseLayout(), { fields: { plotStyleName: 'grayscale.ctb' }, scaleText: '1:1' });
    expect(mem.recall(tab, baseLayout())?.choices.fields.plotStyleName).toBe('grayscale.ctb');
  });

  it('TILEDPLOT PDF footer reports cols×rows consistently and clears the bottom-left registration crosshair', () => {
    const doc = createBlankDocument('Workshop440x290', 'mm');
    const b = makeBaseProps(doc);
    // 440 × 290 mm panel at 1:1 on A4 landscape (277 × 190 mm printable, 10 mm overlap) -> 2 cols × 2 rows,
    // and 600 × 290 mm -> 3 cols × 2 rows!
    doc.entities = [
      { ...b, id: 'p1', color: '#0000cc', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 600, y: 0 } },
      { ...b, id: 'p2', color: '#0000cc', type: 'line', p1: { x: 600, y: 0 }, p2: { x: 600, y: 290 } },
      { ...b, id: 'p3', color: '#0000cc', type: 'line', p1: { x: 600, y: 290 }, p2: { x: 0, y: 290 } },
      { ...b, id: 'p4', color: '#0000cc', type: 'line', p1: { x: 0, y: 290 }, p2: { x: 0, y: 0 } },
    ] as CadEntity[];

    const grid = computeTiledPdfGrid(doc, { paperSize: 'A4', orientation: 'landscape', scale: 1, overlapMm: 10 });
    expect(grid.cols).toBe(3);
    expect(grid.rows).toBe(2);

    const pdf = exportTiledPdf(doc, { paperSize: 'A4', orientation: 'landscape', scale: 1, overlapMm: 10, cropMarks: true });
    const raw = new TextDecoder('latin1').decode(pdf);

    // Must say 3x2 (cols x rows), matching the Plot dialog's "3 × 2" (K6 fixed!)
    expect(raw).toContain('\\(3x2, Sheet 1/6\\)');
    expect(raw).not.toContain('\\(2x3, Sheet 1/6\\)');

    // Check footer position vs bottom-left registration crosshair at (28.346, 28.346) with arm = 3.5 mm = 9.921 pt
    const footerMatch = /1 0 0 1 ([\d.]+) ([\d.]+) Tm \(Desk2D Tiled Print/.exec(raw);
    expect(footerMatch).not.toBeNull();
    const fx = Number(footerMatch![1]);
    const fy = Number(footerMatch![2]);
    const marginPt = 10 * PT;
    const armPt = 3.5 * PT;
    // Footer must NOT intersect the crosshair box [marginPt - armPt .. marginPt + armPt] × [marginPt - armPt .. marginPt + armPt]
    const clearsHorizontally = fx >= marginPt + armPt + 2;
    const clearsVertically = fy + 6.5 <= marginPt - armPt - 0.5;
    expect(clearsHorizontally || clearsVertically).toBe(true);
    expect(clearsHorizontally).toBe(true);
    expect(clearsVertically).toBe(true);
  });
});
