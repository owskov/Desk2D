import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type LayoutConfig, type PaperSizeName } from '@core/index';
import { computePaperSheetTransform } from '@core/paperSheet';
import type { Point2D } from '@geom/index';
import { renderPlotPreview } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';

// pdf-dialog-skriftfelt-02: the PDF dialog's live preview is the PDF. Each case measures, in sheet millimetres from the
// lower left corner, where the drawing lands in the preview and in the PDF's own vector data, and whether Desk2D's title
// block is there, for Fit and a fixed scale, with and without the title block, on several papers.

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

/** Strokes in `color` from the page content stream, in mm (page origin lower left). */
function pdfStrokesMm(bytes: Uint8Array, color: string): Point2D[][] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const want = color.slice(1).match(/../g)!.map((h) => parseInt(h, 16)).join(',');
  const out: Point2D[][] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  let stroke = '';
  const P = (x: number, y: number): Point2D => ({ x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT, y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
    switch (t) {
      case 'q': st.push({ ctm: [...ctm], s: stroke }); break;
      case 'Q': { const s = st.pop(); if (s) { ctm = s.ctm; stroke = s.s; } break; }
      case 'cm': { const [a, b, c, d, e, f] = num.slice(-6); ctm = [a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3], c * ctm[0] + d * ctm[2], c * ctm[1] + d * ctm[3], e * ctm[0] + f * ctm[2] + ctm[4], e * ctm[1] + f * ctm[3] + ctm[5]]; break; }
      case 'RG': stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(','); break;
      case 'm': path.push([P(num[num.length - 2], num[num.length - 1])]); break;
      case 'l': case 'c': path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 're': { const [x, y, w, h] = num.slice(-4); path.push([P(x, y), P(x + w, y + h)]); break; }
      case 'S': case 's': case 'B': if (stroke === want) out.push(...path.filter((p) => p.length > 1)); path = []; break;
      case 'n': case 'f': case 'f*': path = []; break;
    }
    num = [];
  }
  return out;
}

/** The preview on a recording canvas: strokes in `color` and every fillText, both in sheet mm. */
function previewMm(doc: CadDocument, layout: LayoutConfig, W: number, H: number, color: string) {
  const { pxPerMm, sx, sy, ph } = computePaperSheetTransform(W, H, layout);
  const toMm = (x: number, y: number): Point2D => ({ x: (x - sx) / pxPerMm, y: ph - (y - sy) / pxPerMm });
  const strokes: Point2D[][] = [];
  const texts: string[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  let state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<{ m: number[]; s: Record<string, unknown> }> = [];
  let path: Point2D[][] = [];
  const apply = (x: number, y: number) => toMm(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
  const mul = (n: number[]) => {
    m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  };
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
    moveTo: (x: number, y: number) => path.push([apply(x, y)]),
    lineTo: (x: number, y: number) => { if (!path.length) path.push([]); path[path.length - 1].push(apply(x, y)); },
    closePath: () => {},
    arc: () => {},
    rect: (x: number, y: number, w: number, h: number) => path.push([apply(x, y), apply(x + w, y + h)]),
    stroke: () => { if (String(state.strokeStyle).toLowerCase() === color) strokes.push(...path.filter((p) => p.length > 1)); },
    fillText: (t: string) => texts.push(t),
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
  renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout);
  return { strokes, texts };
}

function plate(): CadDocument {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities = [{
    ...makeBaseProps(doc), color: MARK, type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 5000, y: 0, bulge: 0 }, { x: 5000, y: 2500, bulge: 0 }, { x: 0, y: 2500, bulge: 0 }],
  } as CadEntity];
  return doc;
}

function layoutFor(paperSize: PaperSizeName, orientation: LayoutConfig['orientation'], scale: number, showTitleBlock: boolean): LayoutConfig {
  return {
    id: 'layout-1', name: 'Plot', paperSize, orientation, scale, monochrome: false, showTitleBlock, title: 'PLATE',
    author: '', drawingNumber: '', revision: '', autoDarkenLightColors: false,
  };
}

describe('the PDF dialog preview is the PDF (measured in mm)', () => {
  const cases: [PaperSizeName, LayoutConfig['orientation'], number, boolean][] = [
    ['A3', 'landscape', 0, true], ['A3', 'landscape', 0, false], ['A4', 'portrait', 50, true], ['A4', 'portrait', 50, false],
    ['A4', 'portrait', 0, true], ['A1', 'landscape', 0, true], ['A2', 'portrait', 20, true],
  ];
  for (const [paper, orient, scale, tb] of cases) {
    it(`${paper} ${orient} ${scale ? `1:${scale}` : 'Fit'}, title block ${tb ? 'on' : 'off'}`, () => {
      const doc = plate();
      const layout = layoutFor(paper, orient, scale, tb);
      const pdf = exportDocumentToPdf(doc, layout);
      const inPdf = boxOf(pdfStrokesMm(pdf, MARK));
      // The size of the PDF dialog's preview canvas (Dialogs.tsx) and a large one.
      for (const [W, H] of [[360, 290], [1200, 900]]) {
        const shown = previewMm(doc, layout, W, H, MARK);
        const inPreview = boxOf(shown.strokes);
        for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
          expect(Math.abs(inPreview[k] - inPdf[k]), `${k} at ${W}×${H}: preview ${inPreview[k].toFixed(2)} mm, PDF ${inPdf[k].toFixed(2)} mm`).toBeLessThan(0.5);
        }
        const pdfHasTitle = new TextDecoder('latin1').decode(pdf).includes('(DRAWING TITLE)');
        expect(pdfHasTitle).toBe(tb);
        expect(shown.texts.includes('DRAWING TITLE'), `title block in the ${W}×${H} preview`).toBe(tb);
      }
      if (scale) {
        // At 1:50 the 5000 mm edge is 100 mm on paper in both.
        expect(Math.abs(inPdf.maxX - inPdf.minX - 5000 / scale)).toBeLessThan(0.05);
      }
    });
  }
});
