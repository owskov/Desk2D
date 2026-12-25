import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type LayoutConfig, type PaperSizeName } from '@core/index';
import { darkenLightPlotColor } from '@core/colors';
import { computePaperSheetTransform } from '@core/paperSheet';
import type { Point2D } from '@geom/index';
import { renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { buildBatchPdfExport } from './batchFileOps';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';

// pdf-alle-ark-01: the sheet on the canvas is the PDF (Desk2D's title block in the same place and size, within 0.5 mm),
// and the preview and every PDF way use the same default for "darken light colours" when a sheet has no choice.

const PT = 72 / 25.4;
const MARK = '#ff00ff';
type Box = { minX: number; minY: number; maxX: number; maxY: number };

const boxOf = (paths: Point2D[][]): Box => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of paths) for (const q of p) {
    b.minX = Math.min(b.minX, q.x); b.minY = Math.min(b.minY, q.y); b.maxX = Math.max(b.maxX, q.x); b.maxY = Math.max(b.maxY, q.y);
  }
  return b;
};

const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');

/** Stroked paths from the first page's content, in mm, with their stroke colour (#rrggbb). */
function pdfStrokes(bytes: Uint8Array): Array<{ color: string; rect: boolean; pts: Point2D[] }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const out: Array<{ color: string; rect: boolean; pts: Point2D[] }> = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Array<{ rect: boolean; pts: Point2D[] }> = [];
  let num: number[] = [];
  let stroke = '0,0,0';
  const P = (x: number, y: number): Point2D => ({ x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT, y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: stroke }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.s; } break; }
      case 'cm': { const [a, b, c, d, e, f] = num.slice(-6); ctm = [a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3], c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3], e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5]]; break; }
      case 'RG': stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(','); break;
      case 'm': path.push({ rect: false, pts: [P(num[num.length - 2], num[num.length - 1])] }); break;
      case 'l': case 'c': path[path.length - 1]?.pts.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 're': { const [x, y, w, h] = num.slice(-4); path.push({ rect: true, pts: [P(x, y), P(x + w, y + h)] }); break; }
      case 'S': case 's': case 'B': out.push(...path.filter((p) => p.pts.length > 1).map((p) => ({ ...p, color: hexOf(stroke) }))); path = []; break;
      case 'n': case 'f': case 'f*': path = []; break;
    }
    num = [];
  }
  return out;
}

/** A recording canvas: stroked paths (also strokeRect) in sheet mm with their colour, and every fillText. */
function recordCanvas(W: number, H: number, layout: LayoutConfig, draw: (ctx: CanvasRenderingContext2D) => void) {
  const { pxPerMm, sx, sy, ph } = computePaperSheetTransform(W, H, layout);
  const toMm = (x: number, y: number): Point2D => ({ x: (x - sx) / pxPerMm, y: ph - (y - sy) / pxPerMm });
  const strokes: Array<{ color: string; rect: boolean; pts: Point2D[] }> = [];
  const texts: string[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  let state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<{ m: number[]; s: Record<string, unknown> }> = [];
  let path: Array<{ rect: boolean; pts: Point2D[] }> = [];
  const apply = (x: number, y: number) => toMm(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
  const mul = (n: number[]) => {
    m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  };
  const color = () => String(state.strokeStyle).toLowerCase();
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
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
    moveTo: (x: number, y: number) => path.push({ rect: false, pts: [apply(x, y)] }),
    lineTo: (x: number, y: number) => { if (!path.length) path.push({ rect: false, pts: [] }); path[path.length - 1].pts.push(apply(x, y)); },
    closePath: () => {},
    arc: () => {},
    rect: (x: number, y: number, w: number, h: number) => path.push({ rect: true, pts: [apply(x, y), apply(x + w, y + h)] }),
    strokeRect: (x: number, y: number, w: number, h: number) => strokes.push({ color: color(), rect: true, pts: [apply(x, y), apply(x + w, y + h)] }),
    stroke: () => { strokes.push(...path.filter((p) => p.pts.length > 1).map((p) => ({ ...p, color: color() }))); },
    fillText: (t: string) => texts.push(t),
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 6 }),
    getLineDash: () => [],
    setLineDash: () => {},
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
  return { strokes, texts };
}

function plate(color = MARK): CadDocument {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities = [{
    ...makeBaseProps(doc), color, type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 5000, y: 0, bulge: 0 }, { x: 5000, y: 2500, bulge: 0 }, { x: 0, y: 2500, bulge: 0 }],
  } as CadEntity];
  return doc;
}

function sheet(paperSize: PaperSizeName, orientation: LayoutConfig['orientation'], scale = 0, extra: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'S1', name: 'Plate sheet', paperSize, orientation, scale, monochrome: false, showTitleBlock: true, title: 'PLATE',
    author: '', drawingNumber: '', revision: '', autoDarkenLightColors: false, ...extra,
  };
}

/** Desk2D's title block frame: the lowest-reaching closed box drawn in the frame colour, in mm. */
const titleBlockBox = (strokes: Array<{ color: string; rect: boolean; pts: Point2D[] }>, frame: string) => {
  const boxes = strokes.filter((s) => s.rect && s.color === frame).map((s) => boxOf([s.pts]));
  // The border is the tallest box; the title block is the box that is not the border.
  boxes.sort((a, b) => (a.maxY - a.minY) - (b.maxY - b.minY));
  return boxes[0];
};

describe('the sheet on the canvas has Desk2D’s title block where the PDF has it (within 0.5 mm)', () => {
  const cases: Array<[PaperSizeName, LayoutConfig['orientation'], number, number, number]> = [
    ['A3', 'landscape', 0, 1200, 900], ['A4', 'portrait', 50, 1200, 900], ['A1', 'landscape', 0, 1200, 900],
    ['A0', 'landscape', 0, 800, 600], ['A4', 'portrait', 0, 360, 290], ['ArchD', 'landscape', 0, 900, 700],
  ];
  for (const [paper, orient, scale, W, H] of cases) {
    it(`${paper} ${orient} ${scale ? `1:${scale}` : 'Fit'} on a ${W}×${H} canvas`, () => {
      const doc = plate();
      const layout = sheet(paper, orient, scale);
      const pdf = pdfStrokes(exportDocumentToPdf(doc, layout));
      const shown = recordCanvas(W, H, layout, (ctx) => renderPaperSpaceLayout(ctx, W, H, doc, layout));
      const tbPdf = titleBlockBox(pdf, '#1f242e');
      const tbCanvas = titleBlockBox(shown.strokes, '#1e293b');
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
        expect(Math.abs(tbCanvas[k] - tbPdf[k]), `title block ${k}: canvas ${tbCanvas[k].toFixed(2)} mm, PDF ${tbPdf[k].toFixed(2)} mm`).toBeLessThan(0.5);
      }
      // The drawing lands in the same place too (the model window above the title block).
      const partPdf = boxOf(pdf.filter((s) => s.color === MARK).map((s) => s.pts));
      const partCanvas = boxOf(shown.strokes.filter((s) => s.color === MARK).map((s) => s.pts));
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
        expect(Math.abs(partCanvas[k] - partPdf[k]), `drawing ${k}: canvas ${partCanvas[k].toFixed(2)} mm, PDF ${partPdf[k].toFixed(2)} mm`).toBeLessThan(0.5);
      }
      expect(shown.texts).toContain('DRAWING TITLE');
    });
  }
});

describe('"darken light colours" without a choice: the same in the preview and every PDF', () => {
  // Pale enough to be darkened, not so pale that the paper rule prints it black anyway (#ffff00 always is).
  const PALE = '#e0c020';
  const DARK = darkenLightPlotColor(PALE);
  const colours = (strokes: Array<{ color: string }>) => new Set(strokes.map((s) => s.color));

  it('the preview, Plot, Publish and Export All agree', () => {
    const doc = plate(PALE);
    const { autoDarkenLightColors: _drop, ...rest } = sheet('A3', 'landscape');
    const layout = rest as LayoutConfig;
    expect('autoDarkenLightColors' in layout).toBe(false);
    const preview = colours(recordCanvas(1200, 900, layout, (ctx) => renderPlotPreview(ctx, 1200, 900, doc, layout)).strokes);
    const darkened = preview.has(DARK);
    expect(darkened !== preview.has(PALE), 'the preview uses one of the two').toBe(true);
    const withSheet: CadDocument = { ...doc, layouts: [layout], activeSpace: layout.id };
    const outputs = {
      plot: exportDocumentToPdf(doc, layout),
      publish: exportMultiLayoutPdf(withSheet, [layout.id]),
      exportAll: buildBatchPdfExport([{ doc: withSheet }], 'merged', {
        paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: true, includeLayers: false, pdfA: false,
        useDocLayoutSettings: true, includeAllLayouts: true,
      }).bytes,
    };
    for (const [way, bytes] of Object.entries(outputs)) {
      const inPdf = colours(pdfStrokes(bytes));
      expect(inPdf.has(DARK), `${way}: darkened like the preview`).toBe(darkened);
      expect(inPdf.has(PALE), `${way}: pale like the preview`).toBe(!darkened);
    }
  });

  it('an explicit choice is kept in every PDF', () => {
    const doc = plate(PALE);
    for (const on of [true, false]) {
      const layout = sheet('A3', 'landscape', 0, { autoDarkenLightColors: on });
      const withSheet: CadDocument = { ...doc, layouts: [layout], activeSpace: layout.id };
      for (const bytes of [exportDocumentToPdf(doc, layout), exportMultiLayoutPdf(withSheet, [layout.id])]) {
        expect(colours(pdfStrokes(bytes)).has(on ? DARK : PALE)).toBe(true);
      }
    }
  });
});
