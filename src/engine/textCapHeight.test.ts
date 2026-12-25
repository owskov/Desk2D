import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  entityBBox,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from '@core/index';
import { renderCadScene } from '../libs/renderer/canvasRenderer';
import { exportDocumentToPdf } from '../libs/export/pdfExporter';
import { exportDocumentToSvg } from '../libs/export/svgExporter';
import { importPdfToCadDocument } from '../libs/export/pdfImporter';
import { writeDxf } from '../libs/dxf/writer';
import { parseDxf } from '../libs/dxf/parser';
import { writeDwgR2000 } from '../libs/dwg/r2000Writer';
import { dwgDatabaseToCadDocument, parseDwg } from '../libs/dwg/reader';
import { DESK2D_TEXT_CAP_APPID } from '@core/textMetrics';

/*
 * FACIT · tekst-hoejde-versal-01. The text height is the height of capital letters (ISO 3098, and what DWG/DXF
 * from other CAD programs store: measured in the AutoCAD LT 2027 console, a 10 mm TEXT in Arial, Segoe UI,
 * txt.shx and simplex.shx has its capital H exactly 10.000 mm tall). It must be the same, within 1 %, on the
 * screen, in PDF and in SVG, for TEXT and MTEXT, in Latin, Greek and Cyrillic. Chinese has no capitals; there
 * the character height (the ink of 中国测试图) is the text height, as in the CAD Chinese big font gbcbig.shx
 * (0.99 h) and GB/T 14691. Text drawn as strokes has the same rule. The height stored in the file never changes.
 *
 * The screen is measured with a recording canvas whose fonts have the real metrics of three systems: Windows
 * (Segoe UI cap 0.7002 em, Microsoft YaHei for Chinese), macOS-like (Arial 0.7163 em) and Linux (no Inter,
 * Segoe UI or Arial; the fallback sans has cap 0.688 em, Noto Sans CJK for Chinese). The shown height must
 * not depend on the system.
 */

const H = 2.5;
const TOL = 0.01;
const within = (got: number, want: number, tol = TOL) => Math.abs(got / want - 1) <= tol;

type Profile = { name: string; fonts: Record<string, number>; fallback: string; cjk: [number, number] };
const PROFILES: Profile[] = [
  { name: 'Windows', fonts: { 'Segoe UI': 0.7002, Arial: 0.7163, Georgia: 0.6924, Consolas: 0.6387 }, fallback: 'Arial', cjk: [0.836, 0.141] },
  { name: 'macOS-like', fonts: { Arial: 0.7163, Georgia: 0.6924, Helvetica: 0.718 }, fallback: 'Helvetica', cjk: [0.88, 0.12] },
  { name: 'Linux', fonts: { 'Liberation Sans': 0.688 }, fallback: 'Liberation Sans', cjk: [0.84, 0.08] },
];
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u;
const isCjkOnly = (s: string) => s.length > 0 && [...s.trim()].every((ch) => CJK.test(ch));

function fontOf(profile: Profile, font: string): { px: number; cap: number } {
  const px = parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? '10');
  const families = font.replace(/^.*?[\d.]+px\s*/, '').split(',').map((f) => f.trim().replace(/^["']|["']$/g, ''));
  const name = families.find((f) => profile.fonts[f] !== undefined) ?? profile.fallback;
  return { px, cap: profile.fonts[name] ?? 0.7 };
}

interface Shown { text: string; capMm: number; baselineY: number; x: number; px: number }

/** Draw `entities` with the canvas renderer into a recording context and return each fillText with its cap height in mm. */
function screen(entities: CadEntity[], profile: Profile, edit?: (doc: CadDocument) => void): Shown[] {
  const doc = createBlankDocument('Facit', 'mm');
  doc.entities = entities;
  edit?.(doc);
  const W = 1600, Hpx = 1200, zoom = 40;
  doc.camera = { x: 0, y: 0, zoom };
  let m = [1, 0, 0, 1, 0, 0];
  const stack: Array<{ m: number[]; s: Record<string, unknown> }> = [];
  let state: Record<string, unknown> = { font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1, textBaseline: 'alphabetic', textAlign: 'left' };
  const mul = (n: number[]) => {
    m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  };
  const out: Shown[] = [];
  const metrics = (t: string) => {
    const f = fontOf(profile, String(state.font));
    const cjk = CJK.test(t);
    const asc = cjk ? profile.cjk[0] : t.trim() ? f.cap : 0;
    const desc = cjk ? profile.cjk[1] : 0;
    const width = [...t].reduce((w, ch) => w + (CJK.test(ch) ? 1 : 0.55), 0) * f.px;
    return { width, actualBoundingBoxAscent: asc * f.px, actualBoundingBoxDescent: desc * f.px, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, fontBoundingBoxAscent: 1.08 * f.px, fontBoundingBoxDescent: 0.25 * f.px };
  };
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: Hpx },
    save: () => stack.push({ m: [...m], s: { ...state } }),
    restore: () => { const t = stack.pop(); if (t) { m = t.m; state = t.s; } },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => { m = [a, b, c, d, e, f]; },
    resetTransform: () => { m = [1, 0, 0, 1, 0, 0]; },
    getTransform: () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }),
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
    rotate: (a: number) => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => mul([a, b, c, d, e, f]),
    fillText: (t: string, x: number, y: number) => {
      const f = fontOf(profile, String(state.font));
      const asc = metrics(t).actualBoundingBoxAscent + (CJK.test(t) ? metrics(t).actualBoundingBoxDescent : 0);
      const sy = Math.hypot(m[2], m[3]);
      const base = state.textBaseline === 'alphabetic' ? 0 : NaN;
      out.push({ text: t, capMm: (asc * sy) / zoom, baselineY: m[1] * x + m[3] * (y + base) + m[5], x: m[0] * x + m[2] * y + m[4], px: f.px * sy });
    },
    measureText: metrics,
  };
  for (const k of ['beginPath', 'moveTo', 'lineTo', 'closePath', 'arc', 'arcTo', 'ellipse', 'rect', 'stroke', 'fill', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'drawImage', 'strokeText', 'setLineDash', 'quadraticCurveTo', 'bezierCurveTo']) {
    ctx[k] ??= () => {};
  }
  ctx.getLineDash = () => [];
  ctx.createLinearGradient = () => ({ addColorStop: () => {} });
  ctx.createRadialGradient = () => ({ addColorStop: () => {} });
  ctx.createPattern = () => null;
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : state[k]),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  renderCadScene(proxy as unknown as CanvasRenderingContext2D, W, Hpx, doc, {
    theme: 'light', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  });
  // Only the drawing's own lettering (not the UCS icon or other screen labels).
  const UI = new Set(['X', 'Y', 'Z', 'W']);
  return out.filter((s) => s.text.trim() && !UI.has(s.text.trim()));
}

const base = { layer: '0', color: '#000000', linetype: 'CONTINUOUS' as const, lineweight: 0.25, ltscale: 1 };
const text = (id: string, value: string, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id, type: 'text', position: { x: 0, y: 0 }, text: value, height: H, rotation: 0, align: 'left', ...extra }) as CadEntity;
const mtext = (id: string, value: string, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id, type: 'mtext', position: { x: 0, y: 0 }, text: value, height: H, width: 80, rotation: 0, lineSpacing: 1.35, ...extra }) as CadEntity;

const SCRIPTS: Array<[string, string]> = [
  ['Latin', 'HEIZ'],
  ['Greek', 'ΓΠΗ'],
  ['Cyrillic', 'ПНШ'],
  ['Chinese', '中国测试图'],
];

describe('FACIT 1 · screen: capitals (Chinese: characters) are the text height on every system', () => {
  for (const profile of PROFILES) {
    for (const [script, value] of SCRIPTS) {
      it(`${profile.name} · TEXT · ${script}`, () => {
        const shown = screen([text('t', value)], profile);
        expect(shown.length).toBeGreaterThan(0);
        for (const s of shown) expect(s.capMm, `${s.text} shown ${s.capMm.toFixed(3)} mm`).toBeCloseTo(H, 1), expect(within(s.capMm, H)).toBe(true);
      });
      it(`${profile.name} · MTEXT · ${script}`, () => {
        const shown = screen([mtext('m', value)], profile);
        expect(shown.length).toBeGreaterThan(0);
        for (const s of shown) expect(within(s.capMm, H), `${s.text} shown ${s.capMm.toFixed(3)} mm`).toBe(true);
      });
    }
    it(`${profile.name} · a mixed Chinese and Latin TEXT keeps both at the text height`, () => {
      const shown = screen([text('t', '比例 SCALE 1:50')], profile);
      expect(shown.length).toBeGreaterThanOrEqual(2);
      for (const s of shown) expect(within(s.capMm, H), `${s.text} shown ${s.capMm.toFixed(3)} mm`).toBe(true);
    });
  }

  it('the shown height differs by under 1 % between the systems (no system-specific size)', () => {
    const caps = PROFILES.map((p) => screen([text('t', 'HEIZ')], p)[0].capMm);
    expect(Math.max(...caps) / Math.min(...caps) - 1).toBeLessThan(TOL);
  });

  it('MTEXT lines step 5/3 × height for the default spacing, as AutoCAD (factor 1.0)', () => {
    const shown = screen([mtext('m', 'HHH\nHHH\nHHH')], PROFILES[0]);
    expect(shown.length).toBe(3);
    const stepMm = (shown[1].baselineY - shown[0].baselineY) / 40;
    expect(within(stepMm, (H * 5) / 3)).toBe(true);
    // The first line's capitals start at the insertion corner (MTEXT top-left), like the PDF and SVG.
    expect(within(shown[0].baselineY, 600 + H * 40, 0.002)).toBe(true);
  });

  it('dimension text, leader text, table cells and the table title use the same rule', () => {
    const dimDoc = (doc: CadDocument) => { doc.dimStyle.textHeight = H; };
    const dimension = { ...base, id: 'd', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: -20, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 0, y: 8 } } as unknown as CadEntity;
    const dim = screen([dimension], PROFILES[0], dimDoc).filter((s) => /\d/.test(s.text));
    expect(dim.length).toBeGreaterThan(0);
    for (const s of dim) expect(within(s.capMm, H), `dimension ${s.text} ${s.capMm.toFixed(3)}`).toBe(true);

    const leader = { ...base, id: 'l', type: 'leader', points: [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 15, y: 5 }], text: 'HOLE', textHeight: H } as unknown as CadEntity;
    for (const s of screen([leader], PROFILES[0])) expect(within(s.capMm, H), `leader ${s.capMm.toFixed(3)}`).toBe(true);

    const table = { ...base, id: 'tb', type: 'table', position: { x: 0, y: 0 }, rows: 2, cols: 2, colWidths: [30, 30], rowHeights: [H * 2, H * 2], cells: [['POS', 'NAME'], ['1', 'PLATE']], textHeight: H, title: 'PARTS' } as unknown as CadEntity;
    const cells = screen([table], PROFILES[0]);
    for (const s of cells.filter((c) => c.text !== 'PARTS')) expect(within(s.capMm, H), `cell ${s.text} ${s.capMm.toFixed(3)}`).toBe(true);
    const title = cells.find((c) => c.text === 'PARTS');
    expect(title && within(title.capMm, H * 1.1)).toBe(true);
  });

  it('GD&T values and arc text use the same rule', () => {
    const tol = { ...base, id: 'g', type: 'tolerance', position: { x: 0, y: 0 }, height: H, symbol: 'position', diameterSymbol: false, toleranceValue: '0.05', materialCondition: '', datum1: 'A' } as unknown as CadEntity;
    const shownTol = screen([tol], PROFILES[0]).filter((s) => /[0-9A]/.test(s.text));
    expect(shownTol.length).toBeGreaterThan(0);
    for (const s of shownTol) expect(within(s.capMm, H), `tolerance ${s.text} ${s.capMm.toFixed(3)}`).toBe(true);
    const arc = { ...base, id: 'a', type: 'arctext', center: { x: 0, y: 0 }, radius: 20, startAngle: 0.5, endAngle: 2.5, text: 'HEIZ', height: H, side: 'convex' } as unknown as CadEntity;
    const shownArc = screen([arc], PROFILES[0]);
    expect(shownArc.length).toBeGreaterThan(0);
    for (const s of shownArc) expect(within(s.capMm, H), `arctext ${s.text} ${s.capMm.toFixed(3)}`).toBe(true);
  });
});

// ---------- PDF: run the content stream and measure each shown glyph run ----------

/** Cap height in em of the fonts Desk2D writes: Helvetica (AFM 718), Symbol Greek capitals (673), and the CJK fonts (ink of 中国测试图 in the bundled font: −0.080…0.840 em). */
const PDF_CAP: Record<string, number> = { F1: 0.718, F2: 0.718, F3: 0.673, F4: 0.92, F5: 0.92, F6: 0.92, F7: 0.92 };

interface PdfRun { font: string; size: number; capPt: number; baseline: number; x: number; visible: boolean }

function pdfRuns(doc: CadDocument): { runs: PdfRun[]; strokesTop: number[]; ptPerMm: number; zeroY: number } {
  const layout: LayoutConfig = { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3', orientation: 'landscape', scale: 1 } as LayoutConfig;
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).filter((s) => /\bBT\b| l\b/.test(s));
  const toks = streams.join('\n').match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|<<|>>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: number[][] = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let font = '', size = 0, mode = 0;
  const runs: PdfRun[] = [];
  const lines: Array<[number, number, number, number]> = [];
  const pathYs: number[] = [];
  let cur: [number, number] | null = null;
  const mulM = (a: number[], b: number[]) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
  const ap = (x: number, y: number) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const ops: string[] = [];
  for (const t of toks) {
    if (/^[A-Za-z'"*]+$/.test(t)) {
      const nums = ops.map(Number);
      switch (t) {
        case 'q': st.push([...ctm]); break;
        case 'Q': ctm = st.pop() ?? ctm; break;
        case 'cm': ctm = mulM(nums.slice(-6), ctm); break;
        case 'BT': tm = [1, 0, 0, 1, 0, 0]; break;
        case 'Tf': font = ops[ops.length - 2].slice(1); size = nums[nums.length - 1]; break;
        case 'Tr': mode = nums[nums.length - 1]; break;
        case 'Tm': tm = nums.slice(-6); break;
        case 'Tj': case 'TJ': {
          const m = mulM(tm, ctm);
          runs.push({ font, size, capPt: size * (PDF_CAP[font] ?? 0.718) * Math.hypot(m[2], m[3]), baseline: m[5], x: m[4], visible: mode !== 3 });
          break;
        }
        case 'm': cur = [nums[nums.length - 2], nums[nums.length - 1]]; { const p = ap(cur[0], cur[1]); pathYs.push(p[1]); } break;
        case 'l': { const p = ap(nums[nums.length - 2], nums[nums.length - 1]); pathYs.push(p[1]); if (cur) { const q = ap(cur[0], cur[1]); lines.push([q[0], q[1], p[0], p[1]]); } cur = [nums[nums.length - 2], nums[nums.length - 1]]; break; }
        case 'S': break;
      }
      ops.length = 0;
      if (t === 'ET') mode = 0;
    } else ops.push(t);
  }
  // The reference bar is a 100 mm vertical line at x = -40 from y = 0 to 100.
  const bar = lines.filter(([x1, , x2]) => Math.abs(x1 - x2) < 1e-3).sort((a, b) => Math.abs(b[3] - b[1]) - Math.abs(a[3] - a[1]))[0];
  const ptPerMm = Math.abs(bar[3] - bar[1]) / 100;
  const zeroY = Math.min(bar[1], bar[3]);
  return { runs, strokesTop: pathYs, ptPerMm, zeroY };
}

const refBar: CadEntity = { ...base, id: 'bar', type: 'line', p1: { x: -40, y: 0 }, p2: { x: -40, y: 100 } } as CadEntity;
const pdfDoc = (...entities: CadEntity[]) => {
  const doc = createBlankDocument('Facit', 'mm');
  doc.entities = [refBar, ...entities];
  return doc;
};

describe('FACIT 1 · PDF: capitals are the text height', () => {
  for (const [script, value] of SCRIPTS) {
    for (const kind of ['TEXT', 'MTEXT'] as const) {
      it(`${kind} · ${script}`, () => {
        const e = kind === 'TEXT' ? text('t', value, { position: { x: 0, y: 50 } }) : mtext('m', value, { position: { x: 0, y: 50 + H } });
        const { runs, strokesTop, ptPerMm, zeroY } = pdfRuns(pdfDoc(e));
        const shown = runs.filter((r) => r.visible);
        if (script === 'Cyrillic') {
          // Drawn as strokes: the highest stroke above the baseline (y = 50 mm) is the capital height.
          const top = Math.max(...strokesTop.filter((y) => y < zeroY + 60 * ptPerMm));
          expect(within((top - zeroY) / ptPerMm - 50, H), `Cyrillic strokes ${((top - zeroY) / ptPerMm - 50).toFixed(3)} mm`).toBe(true);
        } else {
          expect(shown.length).toBeGreaterThan(0);
          for (const r of shown) expect(within(r.capPt / ptPerMm, H), `${r.font} ${(r.capPt / ptPerMm).toFixed(3)} mm`).toBe(true);
        }
      });
    }
  }

  it('a mixed Chinese and Latin TEXT keeps both at the text height', () => {
    const { runs, ptPerMm } = pdfRuns(pdfDoc(text('t', '比例 SCALE 1:50', { position: { x: 0, y: 50 } })));
    const shown = runs.filter((r) => r.visible);
    expect(new Set(shown.map((r) => r.font)).size).toBeGreaterThanOrEqual(2);
    for (const r of shown) expect(within(r.capPt / ptPerMm, H), `${r.font} ${(r.capPt / ptPerMm).toFixed(3)} mm`).toBe(true);
  });

  it('MTEXT lines step 5/3 × height, the first capitals start at the insertion corner', () => {
    const { runs, ptPerMm, zeroY } = pdfRuns(pdfDoc(mtext('m', 'HHH\nHHH', { position: { x: 0, y: 50 } })));
    const shown = runs.filter((r) => r.visible).sort((a, b) => b.baseline - a.baseline);
    expect(shown.length).toBe(2);
    expect(within((shown[0].baseline - shown[1].baseline) / ptPerMm, (H * 5) / 3)).toBe(true);
    expect(within((shown[0].baseline - zeroY) / ptPerMm, 50 - H, 0.002)).toBe(true);
  });

  it('dimension text, leader, table cells and GD&T in the PDF follow the same rule', () => {
    const doc = pdfDoc(
      { ...base, id: 'd', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: -20, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 0, y: 8 } } as unknown as CadEntity,
      { ...base, id: 'l', type: 'leader', points: [{ x: 0, y: 20 }, { x: 10, y: 25 }, { x: 15, y: 25 }], text: 'HOLE', textHeight: H } as unknown as CadEntity,
      { ...base, id: 'tb', type: 'table', position: { x: 40, y: 40 }, rows: 1, cols: 1, colWidths: [30], rowHeights: [H * 2], cells: [['PLATE']], textHeight: H } as unknown as CadEntity,
      { ...base, id: 'g', type: 'tolerance', position: { x: 0, y: 70 }, height: H, symbol: 'position', diameterSymbol: false, toleranceValue: '0.05', materialCondition: '', datum1: 'A' } as unknown as CadEntity,
    );
    doc.dimStyle.textHeight = H;
    const { runs, ptPerMm } = pdfRuns(doc);
    const shown = runs.filter((r) => r.visible && (r.font === 'F1' || r.font === 'F2'));
    expect(shown.length).toBeGreaterThanOrEqual(4);
    for (const r of shown) expect(within(r.capPt / ptPerMm, H), `${r.font} ${(r.capPt / ptPerMm).toFixed(3)} mm`).toBe(true);
  });
});

// ---------- SVG ----------

/** Cap height in em of the first font an SVG viewer finds in the written font-family list. */
const SVG_CAP: Record<string, number> = { Arial: 0.7163, Helvetica: 0.718, Inter: 0.727, 'Segoe UI': 0.7002, Georgia: 0.6924, Consolas: 0.6387, 'Microsoft YaHei': 0.977 };

describe('FACIT 1 · SVG: capitals are the text height', () => {
  const svgSizes = (e: CadEntity) => {
    const doc = createBlankDocument('Facit', 'mm');
    doc.entities = [e];
    const svg = exportDocumentToSvg(doc, { theme: 'light' } as never);
    const outs: Array<{ cap: number; content: string }> = [];
    for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
      const attrs = m[1];
      const size = Number(/font-size="([\d.]+)"/.exec(attrs)?.[1]);
      const fam = (/font-family="([^"]+)"/.exec(attrs)?.[1] ?? '').split(',')[0].trim().replace(/['"]/g, '');
      const body = m[2];
      const spans = [...body.matchAll(/<tspan\b([^>]*)>([^<]*)<\/tspan>/g)];
      if (spans.length === 0) outs.push({ cap: size * (SVG_CAP[fam] ?? 0.72), content: body });
      for (const s of spans) {
        const sSize = Number(/font-size="([\d.]+)"/.exec(s[1])?.[1] ?? size);
        const sFam = (/font-family="([^"]+)"/.exec(s[1])?.[1] ?? fam).split(',')[0].trim().replace(/['"]/g, '');
        if (s[2].trim()) outs.push({ cap: sSize * (SVG_CAP[sFam] ?? 0.72), content: s[2] });
      }
    }
    return outs;
  };
  for (const [script, value] of SCRIPTS.filter(([s]) => s !== 'Chinese')) {
    it(`TEXT and MTEXT · ${script}`, () => {
      for (const e of [text('t', value), mtext('m', value)]) {
        const got = svgSizes(e);
        expect(got.length).toBeGreaterThan(0);
        for (const g of got) expect(within(g.cap, H), `${g.content} ${g.cap.toFixed(3)} mm`).toBe(true);
      }
    });
  }
  it('TEXT · Chinese characters are the text height', () => {
    const got = svgSizes(text('t', '中国测试图'));
    expect(got.length).toBeGreaterThan(0);
    for (const g of got) expect(within(g.cap, H), `${g.content} ${g.cap.toFixed(3)} mm`).toBe(true);
  });
});

// ---------- Text drawn as strokes ----------

describe('FACIT 1 · text drawn as strokes (single-stroke text styles) has capitals of the text height', () => {
  for (const font of ['simplex', 'romans', 'iso'] as const) {
    it(font, () => {
      const doc = pdfDoc(text('t', 'HEIZ', { position: { x: 0, y: 50 }, styleName: 'ENGRAVE_X' }));
      doc.textStyles = [...(doc.textStyles ?? []), { name: 'ENGRAVE_X', fontFamily: 'sans', strokeFont: font } as never];
      const { strokesTop, ptPerMm, zeroY } = pdfRuns(doc);
      const top = Math.max(...strokesTop.filter((y) => y < zeroY + 60 * ptPerMm && y > zeroY + 40 * ptPerMm));
      expect(within((top - zeroY) / ptPerMm - 50, H, 0.02)).toBe(true);
    });
  }
});

// ---------- Geometry follows the shown text ----------

describe('FACIT 3 · what computes with the text size follows the shown text', () => {
  it('the TEXT bounding box is as wide as the shown text (Segoe UI: 9.159 em for "Desk2D 0123456789")', () => {
    const doc = createBlankDocument('Facit', 'mm');
    const e = text('t', 'Desk2D 0123456789', { height: 10 }) as CadEntity;
    const b = entityBBox(e, doc);
    const shownWidth = (9.1587 / 0.7002) * 10;
    expect(Math.abs((b.maxX - b.minX) / shownWidth - 1)).toBeLessThan(0.08);
    // The box covers the capitals and the descenders.
    expect(b.maxY - 0).toBeGreaterThanOrEqual(10);
    expect(b.minY).toBeLessThan(-1);
  });

  it('the MTEXT bounding box is as tall as its lines at 5/3 × height', () => {
    const doc = createBlankDocument('Facit', 'mm');
    const b = entityBBox(mtext('m', 'A\nB\nC', { height: 10 }), doc);
    expect(within(b.maxY - b.minY, 10 + 2 * (50 / 3) + 3, 0.05)).toBe(true);
  });
});

describe('FACIT 3 · DXF and PDF keep the stored height and give the same height back', () => {
  it('DXF keeps group 40 = text height, and MTEXT line spacing is written and read as the AutoCAD factor', () => {
    const doc = createBlankDocument('Facit', 'mm');
    doc.entities = [text('t', 'HEIZ'), mtext('m', 'A\\PB')];
    const dxf = writeDxf(doc);
    const textBlock = dxf.split(/\r?\n0\r?\nTEXT\r?\n/)[1] ?? '';
    expect(/\r?\n\s*40\r?\n\s*2\.5\b/.test(textBlock)).toBe(true);
    const mBlock = dxf.split(/\r?\n0\r?\nMTEXT\r?\n/)[1] ?? '';
    const g44 = Number(/\r?\n\s*44\r?\n\s*([\d.]+)/.exec(mBlock)?.[1]);
    expect(g44).toBeCloseTo(1, 3);
    const back = parseDxf(dxf).entities.find((e) => e.type === 'mtext') as { lineSpacing: number; height: number };
    expect(back.lineSpacing).toBeCloseTo(1.35, 3);
    expect(back.height).toBeCloseTo(H, 6);
  });

  it('an AutoCAD MTEXT with spacing factor 1.0 is shown with 5/3 × height between baselines', () => {
    const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'MTEXT', '8', '0', '10', '0', '20', '0', '30', '0', '40', '2.5', '41', '50', '71', '1', '44', '1.0', '1', 'ONE\\PTWO', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const m = parseDxf(dxf).entities.find((e) => e.type === 'mtext') as { lineSpacing: number };
    const shown = screen([mtext('m', 'ONE\nTWO', { lineSpacing: m.lineSpacing })], PROFILES[0]);
    expect(within((shown[1].baselineY - shown[0].baselineY) / 40, (H * 5) / 3)).toBe(true);
  });

  for (const [script, value] of [...SCRIPTS, ['Mixed', '比例 1:50'] as [string, string]]) {
    it(`PDF export then PDF import gives the height back · ${script}`, async () => {
      const doc = pdfDoc(text('t', value, { position: { x: 0, y: 50 } }));
      const layout = { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3' as const, orientation: 'landscape' as const, scale: 1 };
      const back = (await importPdfToCadDocument(exportDocumentToPdf(doc, layout), 'facit.pdf')).doc;
      const texts = back.entities.filter((e) => e.type === 'text') as Array<{ height: number; text: string }>;
      expect(texts.length).toBeGreaterThan(0);
      for (const t of texts) expect(within(t.height, H), `${t.text} ${t.height.toFixed(3)}`).toBe(true);
    });
  }
});

describe('A5 · legacy Desk2D MTEXT line spacing on paper-space sheets (DXF & DWG)', () => {
  const makeLegacyDesk2dDxf = () => {
    const doc = createBlankDocument('LegacyB38', 'mm');
    doc.entities = [mtext('m-model', 'AAA\nBBB\nCCC', { height: 5, lineSpacing: 1.35 })];
    doc.blocks = {
      TITLE_NOTE: {
        name: 'TITLE_NOTE',
        basePoint: { x: 0, y: 0 },
        entities: [mtext('m-blk', 'AAA\nBBB\nCCC', { height: 5, lineSpacing: 1.35 })],
      },
    };
    doc.layouts[0].paperEntities = [mtext('m-sheet1', 'AAA\nBBB\nCCC', { height: 5, lineSpacing: 1.35 })];
    doc.layouts[1].paperEntities = [mtext('m-sheet2', 'AAA\nBBB\nCCC', { height: 5, lineSpacing: 1.8 })];
    // Simulate a beta.38 DXF: has DESK2D APPID, no DESK2D_TEXTCAP, and raw group 44 = Desk2D lineSpacing.
    let dxf = writeDxf(doc);
    // Remove only the DESK2D_TEXTCAP APPID record from TABLES (keep DESK2D!)
    dxf = dxf.replace(
      new RegExp(`0\\r?\\nAPPID\\r?\\n(?:(?!0\\r?\\nAPPID)[\\s\\S])*?2\\r?\\n${DESK2D_TEXT_CAP_APPID}\\r?\\n(?:70\\r?\\n0\\r?\\n)?`, 'g'),
      '',
    );
    // Replace every MTEXT group 44 factor (lineSpacing / 1.35) with legacy Desk2D lineSpacing (factor * 1.35)
    dxf = dxf.replace(/(0\r?\nMTEXT\r?\n[\s\S]*?\r?\n44\r?\n)([\d.]+)/g, (_m, pre: string, val: string) => {
      const legacy = Number(val) * 1.35;
      return `${pre}${legacy.toFixed(6)}`;
    });
    return dxf;
  };

  it('legacy Desk2D DXF restores MTEXT line spacing on sheets as well as model and blocks, and save+reopen keeps it', () => {
    const legacyDxf = makeLegacyDesk2dDxf();
    expect(legacyDxf).toContain('DESK2D');
    expect(legacyDxf).not.toContain(DESK2D_TEXT_CAP_APPID);

    const opened = parseDxf(legacyDxf);
    const modelM = opened.entities.find((e) => e.type === 'mtext') as { lineSpacing: number };
    const blkM = opened.blocks.TITLE_NOTE.entities.find((e) => e.type === 'mtext') as { lineSpacing: number };
    const s1M = opened.layouts[0].paperEntities?.find((e) => e.type === 'mtext') as { lineSpacing: number };
    const s2M = opened.layouts[1].paperEntities?.find((e) => e.type === 'mtext') as { lineSpacing: number };
    expect(modelM.lineSpacing).toBeCloseTo(1.35, 3);
    expect(blkM.lineSpacing).toBeCloseTo(1.35, 3);
    expect(s1M.lineSpacing).toBeCloseTo(1.35, 3);
    expect(s2M.lineSpacing).toBeCloseTo(1.8, 3);

    // Save in the new version (registers DESK2D_TEXTCAP) and reopen: must NOT be adjusted a second time.
    const resaved = writeDxf(opened);
    expect(resaved).toContain(DESK2D_TEXT_CAP_APPID);
    const reopened = parseDxf(resaved);
    expect((reopened.entities.find((e) => e.type === 'mtext') as { lineSpacing: number }).lineSpacing).toBeCloseTo(1.35, 3);
    expect((reopened.blocks.TITLE_NOTE.entities.find((e) => e.type === 'mtext') as { lineSpacing: number }).lineSpacing).toBeCloseTo(1.35, 3);
    expect((reopened.layouts[0].paperEntities?.find((e) => e.type === 'mtext') as { lineSpacing: number }).lineSpacing).toBeCloseTo(1.35, 3);
    expect((reopened.layouts[1].paperEntities?.find((e) => e.type === 'mtext') as { lineSpacing: number }).lineSpacing).toBeCloseTo(1.8, 3);
  });

  it('legacy Desk2D DWG restores MTEXT line spacing on sheets as well as model and blocks, and save+reopen keeps it', async () => {
    const legacyDb = {
      header: { INSUNITS: 4 },
      tables: {
        APPID: { entries: [{ name: 'ACAD' }, { name: 'DESK2D' }] },
        LAYER: { entries: [{ name: '0', colorIndex: 7 }] },
        BLOCK_RECORD: {
          entries: [
            {
              name: '*Model_Space',
              entities: [
                {
                  type: 'MTEXT',
                  layer: '0',
                  insertionPoint: { x: 0, y: 0, z: 0 },
                  text: 'AAA\\PBBB\\PCCC',
                  textHeight: 5,
                  rectWidth: 80,
                  attachmentPoint: 1,
                  lineSpacing: 1.35,
                },
              ],
            },
            {
              name: '*Paper_Space',
              entities: [
                {
                  type: 'MTEXT',
                  layer: '0',
                  insertionPoint: { x: 20, y: 80, z: 0 },
                  text: 'AAA\\PBBB\\PCCC',
                  textHeight: 5,
                  rectWidth: 80,
                  attachmentPoint: 1,
                  lineSpacing: 1.35,
                },
              ],
            },
            {
              name: 'TITLE_NOTE',
              basePoint: { x: 0, y: 0, z: 0 },
              entities: [
                {
                  type: 'MTEXT',
                  layer: '0',
                  insertionPoint: { x: 0, y: 0, z: 0 },
                  text: 'AAA\\PBBB\\PCCC',
                  textHeight: 5,
                  rectWidth: 80,
                  attachmentPoint: 1,
                  lineSpacing: 1.35,
                },
              ],
            },
          ],
        },
      },
      entities: [
        {
          type: 'MTEXT',
          layer: '0',
          insertionPoint: { x: 0, y: 0, z: 0 },
          text: 'AAA\\PBBB\\PCCC',
          textHeight: 5,
          rectWidth: 80,
          attachmentPoint: 1,
          lineSpacing: 1.35,
        },
      ],
    } as unknown as Parameters<typeof dwgDatabaseToCadDocument>[0];

    const opened = dwgDatabaseToCadDocument(legacyDb, 'legacy-b38.dwg').doc;
    const modelM = opened.entities.find((e) => e.type === 'mtext') as { lineSpacing: number };
    const blkM = opened.blocks.TITLE_NOTE.entities.find((e) => e.type === 'mtext') as { lineSpacing: number };
    const sheetM = opened.layouts.flatMap((l) => l.paperEntities ?? []).find((e) => e.type === 'mtext') as { lineSpacing: number };
    expect(modelM.lineSpacing).toBeCloseTo(1.35, 3);
    expect(blkM.lineSpacing).toBeCloseTo(1.35, 3);
    expect(sheetM).toBeDefined();
    expect(sheetM.lineSpacing).toBeCloseTo(1.35, 3);

    // Save as new DWG (registers DESK2D_TEXTCAP) and reopen: must NOT be adjusted a second time.
    const savedBytes = writeDwgR2000(opened);
    const reopened = (await parseDwg(savedBytes)).doc;
    expect((reopened.entities.find((e) => e.type === 'mtext') as { lineSpacing: number }).lineSpacing).toBeCloseTo(1.35, 3);
    expect((reopened.blocks.TITLE_NOTE.entities.find((e) => e.type === 'mtext') as { lineSpacing: number }).lineSpacing).toBeCloseTo(1.35, 3);
    const reopenedSheetM = reopened.layouts.flatMap((l) => l.paperEntities ?? []).find((e) => e.type === 'mtext') as { lineSpacing: number };
    expect(reopenedSheetM.lineSpacing).toBeCloseTo(1.35, 3);
  });
});
