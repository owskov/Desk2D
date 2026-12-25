import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  PAPER_SIZES_MM,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PaperSizeName,
} from '@core/index';
import { PlotChoiceMemory } from '@core/plotChoices';
import { applySheetFieldsFromFile, sheetFieldsForFile } from '@core/titleBlockFile';
import { computePaperSheetTransform, fitPlotViewport } from '@core/paperSheet';
import { plotScalesForLayout } from '@core/dimLegibility';
import type { Point2D } from '@geom/index';
import { renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { buildBatchPdfExport } from './batchFileOps';
import { exportMultiLayoutPdf, layoutModelWindowPt } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { checkSheetFit } from './sheetFit';

const PT = 72 / 25.4;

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

function pdfStrokesMm(bytes: Uint8Array): Array<{ color: string; rect: boolean; pts: Point2D[] }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  const out: Array<{ color: string; rect: boolean; pts: Point2D[] }> = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Array<{ rect: boolean; pts: Point2D[] }> = [];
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
      case 'm': path.push({ rect: false, pts: [P(num[num.length - 2], num[num.length - 1])] }); break;
      case 'l': case 'c': path[path.length - 1]?.pts.push(P(num[num.length - 2], num[num.length - 1])); break;
      case 're': { const [x, y, w, h] = num.slice(-4); path.push({ rect: true, pts: [P(x, y), P(x + w, y + h)] }); break; }
      case 'S': case 's': case 'B':
        out.push(...path.filter((p) => p.pts.length > 1).map((p) => ({ ...p, color: hexOf(stroke) })));
        path = [];
        break;
      case 'n': case 'f': case 'f*': path = []; break;
    }
    num = [];
  }
  return out;
}

function makeFrameDoc(wMm: number, hMm: number, color = '#0055aa'): CadDocument {
  const doc = createBlankDocument(`Frame_${wMm}x${hMm}`, 'mm');
  const b = makeBaseProps(doc);
  doc.entities = [
    { ...b, id: 'f1', color, type: 'line', p1: { x: 0, y: 0 }, p2: { x: wMm, y: 0 } },
    { ...b, id: 'f2', color, type: 'line', p1: { x: wMm, y: 0 }, p2: { x: wMm, y: hMm } },
    { ...b, id: 'f3', color, type: 'line', p1: { x: wMm, y: hMm }, p2: { x: 0, y: hMm } },
    { ...b, id: 'f4', color, type: 'line', p1: { x: 0, y: hMm }, p2: { x: 0, y: 0 } },
  ] as CadEntity[];
  return doc;
}

function makeLayout(
  paperSize: PaperSizeName,
  orientation: 'landscape' | 'portrait',
  pageMargin?: 'standard' | 'full',
  extra: Partial<LayoutConfig> = {},
): LayoutConfig {
  return {
    id: 'sheet-1',
    name: `Sheet 1 (${paperSize})`,
    paperSize,
    orientation,
    scale: 1,
    monochrome: false,
    showTitleBlock: false,
    title: 'Customer Frame',
    author: '',
    drawingNumber: '',
    revision: '',
    autoDarkenLightColors: false,
    ...(pageMargin ? { pageMargin } : {}),
    ...extra,
  };
}

describe('Commit B: Full page (0 mm margin) for true 1:1 edge-to-edge sheets', () => {
  const isoCases: Array<{ paper: PaperSizeName; orient: 'landscape' | 'portrait'; frameW: number; frameH: number }> = [
    { paper: 'A4', orient: 'portrait', frameW: 190, frameH: 277 },
    { paper: 'A3', orient: 'landscape', frameW: 400, frameH: 277 },
    { paper: 'A2', orient: 'landscape', frameW: 574, frameH: 400 },
    { paper: 'A1', orient: 'landscape', frameW: 821, frameH: 574 },
    { paper: 'A0', orient: 'landscape', frameW: 1169, frameH: 821 },
  ];

  for (const tc of isoCases) {
    it(`${tc.paper} ${tc.orient}: standard suggests fullPage=true; full page fits unclipped at exact 1:1 with no Desk2D outer border`, () => {
      const doc = makeFrameDoc(tc.frameW, tc.frameH);
      const stdLayout = makeLayout(tc.paper, tc.orient, 'standard');
      const issue = checkSheetFit(doc, stdLayout);
      expect(issue).not.toBeNull();
      expect(issue!.fullPage).toBe(true);

      const fullLayout = makeLayout(tc.paper, tc.orient, 'full');
      expect(checkSheetFit(doc, fullLayout)).toBeNull();

      const paper = PAPER_SIZES_MM[tc.paper];
      const pageW = tc.orient === 'landscape' ? Math.max(paper.width, paper.height) : Math.min(paper.width, paper.height);
      const pageH = tc.orient === 'landscape' ? Math.min(paper.width, paper.height) : Math.max(paper.width, paper.height);

      const win = layoutModelWindowPt(fullLayout);
      expect(win.x).toBeCloseTo(0, 4);
      expect(win.y).toBeCloseTo(0, 4);
      expect(win.width / PT).toBeCloseTo(pageW, 2);
      expect(win.height / PT).toBeCloseTo(pageH, 2);

      for (const pdf of [
        exportDocumentToPdf(doc, fullLayout),
        exportMultiLayoutPdf({ ...doc, layouts: [fullLayout], activeSpace: fullLayout.id }, [fullLayout.id]),
      ]) {
        const clips = pdfClipRectsMm(pdf);
        expect(clips[0].x).toBeCloseTo(0, 2);
        expect(clips[0].y).toBeCloseTo(0, 2);
        expect(clips[0].w).toBeCloseTo(pageW, 2);
        expect(clips[0].h).toBeCloseTo(pageH, 2);

        const strokes = pdfStrokesMm(pdf);
        // No Desk2D outer border at #1f242e
        expect(strokes.filter((s) => s.rect && s.color === '#1f242e').length).toBe(0);

        const frame = strokes.filter((s) => s.color === '#0055aa');
        expect(frame.length).toBe(4);
        const xs = frame.flatMap((s) => s.pts.map((p) => p.x));
        const ys = frame.flatMap((s) => s.pts.map((p) => p.y));
        const expectedInsetX = (pageW - tc.frameW) / 2;
        const expectedInsetY = (pageH - tc.frameH) / 2;
        expect(Math.min(...xs)).toBeCloseTo(expectedInsetX, 1);
        expect(Math.max(...xs)).toBeCloseTo(pageW - expectedInsetX, 1);
        expect(Math.min(...ys)).toBeCloseTo(expectedInsetY, 1);
        expect(Math.max(...ys)).toBeCloseTo(pageH - expectedInsetY, 1);
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(tc.frameW, 1);
        expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(tc.frameH, 1);
      }
    });
  }

  it('Edge-to-edge 420 × 297 mm frame on A3 1:1 fits with 0 mm margin', () => {
    const doc = makeFrameDoc(420, 297);
    const fullLayout = makeLayout('A3', 'landscape', 'full');
    expect(checkSheetFit(doc, fullLayout)).toBeNull();
    const pdf = exportDocumentToPdf(doc, fullLayout);
    const frame = pdfStrokesMm(pdf).filter((s) => s.color === '#0055aa');
    const xs = frame.flatMap((s) => s.pts.map((p) => p.x));
    const ys = frame.flatMap((s) => s.pts.map((p) => p.y));
    expect(Math.min(...xs)).toBeCloseTo(0, 1);
    expect(Math.max(...xs)).toBeCloseTo(420, 1);
    expect(Math.min(...ys)).toBeCloseTo(0, 1);
    expect(Math.max(...ys)).toBeCloseTo(297, 1);
  });

  it('Persists pageMargin="full" across .f2d, DWG sheetFieldsForFile, PlotChoiceMemory, Export All PDF, and preview parity', () => {
    const doc = makeFrameDoc(400, 277);
    const fullLayout = makeLayout('A3', 'landscape', 'full');
    doc.layouts = [fullLayout];
    doc.activeSpace = fullLayout.id;

    // .f2d round-trip
    const rt = deserializeProject(serializeProject(doc));
    expect(rt.layouts[0].pageMargin).toBe('full');

    // DWG sheetFields round-trip
    const saved = sheetFieldsForFile(fullLayout, doc.name);
    expect(saved?.pageMargin).toBe('full');
    const restored = makeLayout('A3', 'landscape');
    applySheetFieldsFromFile(restored, saved);
    expect(restored.pageMargin).toBe('full');

    // PlotChoiceMemory round-trip
    const mem = new PlotChoiceMemory();
    const tab = { tabId: 't1', fileName: 'Frame.f2d' };
    mem.remember(tab, makeLayout('A3', 'landscape'), { fields: { pageMargin: 'full', scale: 1 }, scaleText: '1:1' });
    expect(mem.recall(tab, makeLayout('A3', 'landscape'))?.choices.fields.pageMargin).toBe('full');

    // Export All as PDF honors pageMargin='full'
    const batch = buildBatchPdfExport([{ doc }], 'merged', {
      paperSize: 'A3',
      orientation: 'landscape',
      monochrome: false,
      includeTitleBlock: false,
      includeLayers: false,
      pdfA: false,
      useDocLayoutSettings: true,
      includeAllLayouts: true,
    });
    const batchClips = pdfClipRectsMm(batch.bytes);
    expect(batchClips[0].w).toBeCloseTo(420, 2);
    expect(batchClips[0].h).toBeCloseTo(297, 2);

    // Preview & Paper Space draw no 10 mm outer border (#1e293b) when pageMargin === 'full'
    const W = 400;
    const H = 300;
    let borderRects = 0;
    const state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
    const ctx: Record<string, unknown> = {
      canvas: { width: W, height: H },
      strokeRect: () => { if (String(state.strokeStyle).toLowerCase() === '#1e293b') borderRects++; },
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
    computePaperSheetTransform(W, H, fullLayout);
    renderPaperSpaceLayout(proxy as unknown as CanvasRenderingContext2D, W, H, doc, fullLayout);
    renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, doc, fullLayout);
    expect(borderRects).toBe(0);
  });

  it('preserves rotated Paper Space viewport geometry with Full page (0 mm), PlotArea, CTB preview, and dimLegibility', () => {
    const doc = createBlankDocument('RotatedVpFullPage', 'mm');
    const b = makeBaseProps(doc);
    doc.ctbTable = [{ sourceColor: '#ff0000', outputColor: '#112233', lineweightMm: 0.7, screening: 100 }];
    doc.entities = [
      { ...b, id: 'l1', color: '#ff0000', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    ] as CadEntity[];
    const layout: LayoutConfig = {
      ...makeLayout('A3', 'landscape', 'full', { scale: 0, showTitleBlock: true }),
      viewports: [
        {
          id: 'vp-rot',
          x: 20,
          y: 30,
          width: 200,
          height: 150,
          camera: { x: 50, y: 0, zoom: 1 },
          scale: 1,
          locked: true,
          frozenLayers: [],
          viewTwistAngle: Math.PI / 2,
        },
      ],
    };

    // 1) PDF export preserves the 90° CCW rotation (horizontal model line becomes vertical on paper) and no Desk2D border
    const bytes = exportDocumentToPdf(doc, layout, {
      plotArea: { kind: 'window', box: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
    });
    const strokes = pdfStrokesMm(bytes).filter((s) => s.color === '#112233');
    expect(strokes.length).toBeGreaterThan(0);
    const pts = strokes[0].pts;
    expect(Math.abs(pts[1].x - pts[0].x)).toBeLessThan(0.05);
    expect(Math.abs(pts[1].y - pts[0].y)).toBeCloseTo(100, 1);

    // 2) fitPlotViewport honors 0 mm margin on Fit rotated viewports while keeping viewTwistAngle
    const fitVp = { ...layout.viewports![0], y: 0, height: 200, scale: 0 };
    const fitted = fitPlotViewport(layout, fitVp, 22);
    expect(fitted.y).toBe(24); // 0 mm margin + 22 mm title block + 2 mm pad
    expect(fitted.viewTwistAngle).toBeCloseTo(Math.PI / 2, 6);

    // 3) plotScalesForLayout accounts for viewTwistAngle on a Fit rotated viewport
    const fitRotLayout: LayoutConfig = { ...layout, viewports: [{ ...layout.viewports![0], scale: 0 }] };
    const scales = plotScalesForLayout(doc, fitRotLayout, { kind: 'extents' });
    expect(scales.length).toBe(1);
    expect(scales[0].estimated).toBe(true);
    expect(scales[0].scale).toBeGreaterThan(0);

    // 4) Live Page Preview applies both canvas rotation and CTB stroke color/width on the rotated viewport
    const W = 400;
    const H = 300;
    let rotated = 0;
    let sawCtbColor = false;
    const state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
    const ctx: Record<string, unknown> = {
      canvas: { width: W, height: H },
      rotate: (rad: number) => { if (Math.abs(rad + Math.PI / 2) < 1e-4) rotated++; },
      stroke: () => { if (String(state.strokeStyle).toLowerCase() === '#112233') sawCtbColor = true; },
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
    renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout, null, { kind: 'extents' });
    expect(rotated).toBeGreaterThan(0);
    expect(sawCtbColor).toBe(true);
  });
});
