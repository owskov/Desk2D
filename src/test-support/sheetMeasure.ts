// Test-only helper (never imported by app code): measures a sheet in millimetres, in a PDF's own vector data
// and on a recording canvas, so a test can compare what is printed with what is shown (pdf-alle-ark-01).
import { computePaperSheetTransform } from '@core/paperSheet';
import type { LayoutConfig } from '@core/types';
import type { Point2D } from '@geom/index';

export const PT_PER_MM = 72 / 25.4;
export type Stroke = { color: string; rect: boolean; pts: Point2D[] };
export type Box = { minX: number; minY: number; maxX: number; maxY: number };

export const boxOf = (paths: Point2D[][]): Box => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of paths) for (const q of p) {
    b.minX = Math.min(b.minX, q.x); b.minY = Math.min(b.minY, q.y); b.maxX = Math.max(b.maxX, q.x); b.maxY = Math.max(b.maxY, q.y);
  }
  return b;
};

const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');

/** Stroked paths from the first page's content, in mm, with their stroke colour (#rrggbb). */
export function pdfStrokes(bytes: Uint8Array): Stroke[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const out: Stroke[] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Array<{ rect: boolean; pts: Point2D[] }> = [];
  let num: number[] = [];
  let stroke = '0,0,0';
  const P = (x: number, y: number): Point2D => ({ x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT_PER_MM, y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT_PER_MM });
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

/** Every literal string a PDF shows with Tj, in order (all pages). */
export function pdfTexts(bytes: Uint8Array): string[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
}

/** A recording canvas: stroked paths (also strokeRect) in sheet mm with their colour, and every fillText. */
export function recordCanvas(W: number, H: number, layout: LayoutConfig, draw: (ctx: CanvasRenderingContext2D) => void) {
  const { pxPerMm, sx, sy, ph } = computePaperSheetTransform(W, H, layout);
  const toMm = (x: number, y: number): Point2D => ({ x: (x - sx) / pxPerMm, y: ph - (y - sy) / pxPerMm });
  const strokes: Stroke[] = [];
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
