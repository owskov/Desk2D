import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type GradientEntity,
  type HatchEntity,
  type InsertEntity,
  type LayoutConfig,
  type XrefEntity,
} from '@core/index';
import { renderCadScene, renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';
import { deserializeProject, serializeProject } from './projectIO';

// pdf-fyld-visning-01 (Point A): Plot Preview and Paper Space must match the exported vector PDF
// in both colour and opacity for SOLID hatches, gradients, pattern hatches (built-in and custom .PAT),
// fills with custom transparency / locked layers, across colour, grayscale and monochrome,
// with no plot style, CTB and STB, on model, paper sheet, viewports, tiled plot, blocks and Xrefs,
// while the working Model Space canvas keeps its soft translucent fills and PDF output stays unchanged.

type Rgb = [number, number, number];

interface RecordedFill {
  color: string;
  alpha: number;
}

interface RecordedStroke {
  color: string;
  alpha: number;
}

interface PdfFillOp {
  rgb: Rgb;
  alpha: number;
}

interface PdfStrokeOp {
  rgb: Rgb;
  alpha: number;
}

const rectLoop = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const hexToRgb255 = (hex: string): Rgb => {
  const c = hex.replace('#', '');
  return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
};

const unitRgbTo255 = (rgb: Rgb): Rgb => [
  Math.round(rgb[0] * 255),
  Math.round(rgb[1] * 255),
  Math.round(rgb[2] * 255),
];

const nearRgb255 = (a: Rgb, b: Rgb, tol = 3) =>
  Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

/** Parse fill and stroke ops from a PDF with their effective ExtGState alpha (`/ca` / `/CA`). */
function parsePdfPaintWithAlpha(bytes: Uint8Array): { fills: PdfFillOp[]; strokes: PdfStrokeOp[] } {
  const raw = new TextDecoder('latin1').decode(bytes);
  // Extract ExtGState alpha map: `/GS1 12 0 R` -> obj `12 0 obj << /Type /ExtGState /ca 0.5 /CA 0.5 >>`
  const objAlpha = new Map<string, number>();
  for (const m of raw.matchAll(/(\d+)\s+0\s+obj\s*<<[^>]*\/Type\s*\/ExtGState[^>]*\/ca\s+([\d.]+)/g)) {
    objAlpha.set(m[1], Number(m[2]));
  }
  const gsAlpha = new Map<string, number>();
  for (const m of raw.matchAll(/\/(GS\d+)\s+(\d+)\s+0\s+R/g)) {
    const a = objAlpha.get(m[2]);
    if (a !== undefined) gsAlpha.set(m[1], a);
  }

  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const fills: PdfFillOp[] = [];
  const strokes: PdfStrokeOp[] = [];
  for (const stream of streams) {
    if (!/\b(?:f\*?|S|s|B|B\*)\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fillRgb: Rgb = [0, 0, 0];
    let strokeRgb: Rgb = [0, 0, 0];
    let alpha = 1;
    const stack: Array<{ f: Rgb; s: Rgb; a: number }> = [];
    let nums: number[] = [];
    let lastName = '';
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) {
        nums.push(Number(t));
        continue;
      }
      if (t.startsWith('/')) {
        lastName = t.slice(1);
        continue;
      }
      if (t.startsWith('(') && t.endsWith(')')) continue;
      switch (t) {
        case 'q':
          stack.push({ f: [...fillRgb] as Rgb, s: [...strokeRgb] as Rgb, a: alpha });
          break;
        case 'Q': {
          const prev = stack.pop();
          if (prev) {
            fillRgb = prev.f;
            strokeRgb = prev.s;
            alpha = prev.a;
          }
          break;
        }
        case 'gs':
          if (gsAlpha.has(lastName)) alpha = gsAlpha.get(lastName)!;
          break;
        case 'rg':
          if (nums.length >= 3) fillRgb = [nums[nums.length - 3], nums[nums.length - 2], nums[nums.length - 1]];
          break;
        case 'RG':
          if (nums.length >= 3) strokeRgb = [nums[nums.length - 3], nums[nums.length - 2], nums[nums.length - 1]];
          break;
        case 'g':
          if (nums.length >= 1) {
            const v = nums[nums.length - 1];
            fillRgb = [v, v, v];
          }
          break;
        case 'G':
          if (nums.length >= 1) {
            const v = nums[nums.length - 1];
            strokeRgb = [v, v, v];
          }
          break;
        case 'f':
        case 'f*':
          fills.push({ rgb: unitRgbTo255(fillRgb), alpha });
          break;
        case 'S':
        case 's':
          strokes.push({ rgb: unitRgbTo255(strokeRgb), alpha });
          break;
        case 'B':
        case 'B*':
          fills.push({ rgb: unitRgbTo255(fillRgb), alpha });
          strokes.push({ rgb: unitRgbTo255(strokeRgb), alpha });
          break;
      }
      nums = [];
    }
  }
  return { fills, strokes };
}

/** Recording canvas capturing fillStyle/strokeStyle AND exact globalAlpha on every fill() / stroke() / fillRect(). */
function recordCanvasPaint(draw: (ctx: CanvasRenderingContext2D) => void, width = 360, height = 290) {
  const fills: RecordedFill[] = [];
  const strokes: RecordedStroke[] = [];
  const gradientFills: Array<{ stops: string[]; alpha: number }> = [];
  const texts: string[] = [];
  let state: Record<string, unknown> = {
    strokeStyle: '#000000',
    fillStyle: '#000000',
    globalAlpha: 1,
    lineWidth: 1,
    font: '10px sans-serif',
  };
  const stack: Array<Record<string, unknown>> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width, height },
    save: () => stack.push({ ...state }),
    restore: () => {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    fill: () => {
      const a = Number(state.globalAlpha ?? 1);
      if (typeof state.fillStyle === 'string') {
        fills.push({ color: state.fillStyle.toLowerCase(), alpha: a });
      } else if (state.fillStyle && typeof state.fillStyle === 'object' && '__stops' in (state.fillStyle as Record<string, unknown>)) {
        gradientFills.push({ stops: [...((state.fillStyle as { __stops: string[] }).__stops)], alpha: a });
      }
    },
    fillRect: () => {
      const a = Number(state.globalAlpha ?? 1);
      if (state.fillStyle && typeof state.fillStyle === 'object' && '__stops' in (state.fillStyle as Record<string, unknown>)) {
        gradientFills.push({ stops: [...((state.fillStyle as { __stops: string[] }).__stops)], alpha: a });
      }
    },
    stroke: () => {
      const a = Number(state.globalAlpha ?? 1);
      if (typeof state.strokeStyle === 'string') {
        strokes.push({ color: state.strokeStyle.toLowerCase(), alpha: a });
      }
    },
    fillText: (t: string) => texts.push(String(t)),
    createLinearGradient: () => {
      const g = { __stops: [] as string[], addColorStop: (_o: number, c: string) => g.__stops.push(String(c).toLowerCase()) };
      return g;
    },
    createRadialGradient: () => {
      const g = { __stops: [] as string[], addColorStop: (_o: number, c: string) => g.__stops.push(String(c).toLowerCase()) };
      return g;
    },
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
    getLineDash: () => [],
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => {
      if (k in t) t[k] = v;
      else state[k] = v;
      return true;
    },
  });
  draw(proxy as unknown as CanvasRenderingContext2D);
  return { fills, strokes, gradientFills, texts };
}

function makeRichFillsDoc(): CadDocument {
  const doc = createBlankDocument('FillParity', 'mm');
  doc.layers.push(
    { name: 'YELLOW', color: '#facc15', sourceTrueColor: '#facc15', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    { name: 'TRANS_LAYER', color: '#22c55e', sourceTrueColor: '#22c55e', transparency: 0.6, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    { name: 'LOCKED_FILL', color: '#06b6d4', sourceTrueColor: '#06b6d4', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true },
    { name: 'PAT_LAYER', color: '#2563eb', sourceTrueColor: '#2563eb', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
  );
  doc.customHatchPatterns = [
    { name: 'MYDIAG', description: '45 deg custom', lines: [{ angleDeg: 45, originX: 0, originY: 0, deltaX: 0, deltaY: 5, dashes: [] }] },
  ];
  const base = makeBaseProps(doc);
  doc.blocks.FILL_BLK = {
    name: 'FILL_BLK',
    basePoint: { x: 0, y: 0 },
    entities: [
      { ...base, id: 'blk-solid', type: 'hatch', layer: '0', color: 'BYBLOCK', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 30, 20)] } as HatchEntity,
      { ...base, id: 'blk-pat', type: 'hatch', layer: 'PAT_LAYER', color: 'BYLAYER', pattern: 'ANSI31', angle: 0, scale: 1, loops: [rectLoop(35, 0, 30, 20)] } as HatchEntity,
    ],
  };

  const c7Solid: HatchEntity = { ...base, id: 'h-c7', type: 'hatch', layer: '0', color: 'BYLAYER', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 60, 30, 20)] };
  const yellowSolid: HatchEntity = { ...base, id: 'h-yel', type: 'hatch', layer: 'YELLOW', color: 'BYLAYER', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(40, 60, 30, 20)] };
  const customTransSolid: HatchEntity = {
    ...base, id: 'h-trans', type: 'hatch', layer: 'TRANS_LAYER', color: 'BYLAYER', pattern: 'SOLID',
    angle: 0, scale: 1, solidOpacity: 0.25, transparency: 0.5, loops: [rectLoop(80, 60, 30, 20)],
  };
  const lockedSolid: HatchEntity = { ...base, id: 'h-lock', type: 'hatch', layer: 'LOCKED_FILL', color: 'BYLAYER', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(120, 60, 30, 20)] };
  const grad: GradientEntity = {
    ...base, id: 'g-1', type: 'gradient', layer: '0', color: 'BYLAYER', gradientStyle: 'linear',
    color1: '#ef4444', color2: '#3b82f6', opacity: 0.5, transparency: 0.4, angle: 0, loops: [rectLoop(160, 60, 30, 20)],
  };
  // Dense built-in pattern (scale=0.3 -> triggers densePatternFallback in small 360x290 preview unless suppressed in plotCtx!)
  const densePat: HatchEntity = {
    ...base, id: 'h-dense', type: 'hatch', layer: 'PAT_LAYER', color: 'BYLAYER', pattern: 'ANSI31',
    angle: 0, scale: 0.3, transparency: 0.5, loops: [rectLoop(0, 30, 30, 20)],
  };
  const customPat: HatchEntity = {
    ...base, id: 'h-custom', type: 'hatch', layer: 'PAT_LAYER', color: '#7c3aed', colorTrueColor: true,
    pattern: 'ANSI31', customPatternName: 'MYDIAG', angle: 0, scale: 1, loops: [rectLoop(40, 30, 30, 20)],
  };
  const blockIns: InsertEntity = {
    ...base, id: 'ins-1', type: 'insert', layer: '0', color: '#ec4899', colorTrueColor: true,
    blockName: 'FILL_BLK', position: { x: 80, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0,
  };
  const xref: XrefEntity = {
    ...base, id: 'xr-1', type: 'xref', layer: '0', color: 'BYLAYER', name: 'PLAN_XR', fileName: 'plan.dxf',
    position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.45, loaded: true,
    layers: [{ name: 'XR_ORANGE', color: '#f97316', sourceTrueColor: '#f97316', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true }],
    entities: [
      { ...base, id: 'xr-solid', type: 'hatch', layer: 'XR_ORANGE', color: 'BYLAYER', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 30, 20)] } as HatchEntity,
    ],
  };

  doc.entities = [c7Solid, yellowSolid, customTransSolid, lockedSolid, grad, densePat, customPat, blockIns, xref];
  return doc;
}

function makeLayout(over: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'L1',
    name: 'Sheet 1',
    paperSize: 'A4',
    orientation: 'landscape',
    scale: 1,
    monochrome: false,
    autoDarkenLightColors: true,
    showTitleBlock: false,
    title: 'FillParity',
    author: '',
    drawingNumber: '',
    revision: '',
    ...over,
  };
}

describe('SVG plot fills', () => {
  it.each([false, true])('matches vector PDF even inside blocks and clipped Xrefs (monochrome %s)', (monochrome) => {
    const doc = makeRichFillsDoc();
    const xr = doc.entities.find((e): e is XrefEntity => e.type === 'xref')!;
    xr.clipPolygon = rectLoop(0, 0, 25, 20);
    xr.opacity = 0.5;
    const grad = doc.entities.find((e): e is GradientEntity => e.type === 'gradient')!;
    grad.opacity = 0.55;
    delete grad.transparency;
    grad.loops.push(rectLoop(165, 65, 10, 10));
    doc.ctbTable = [{ sourceColor: '#facc15', outputColor: '#0055aa', lineweightMm: 0.25, screening: 60 }];
    const pdf = parsePdfPaintWithAlpha(exportDocumentToPdf(doc, makeLayout({ monochrome })));
    const svg = exportDocumentToSvg(doc, { monochrome });
    const fills = [...svg.matchAll(/fill="(#[\da-f]+)" fill-opacity="([\d.]+)"/gi)]
      .map(([, hex, alpha]) => ({ rgb: hexToRgb255(hex), alpha: Number(alpha) }));
    expect(fills).toEqual(pdf.fills);
    expect(svg).toContain('<g clip-path="url(#clip-1)">');
    expect(svg).not.toMatch(/<g [^>]*opacity=/);
    expect(svg).toMatch(/<path d="M 160 [^"]+ Z M 165 [^"]+ Z"[^>]+fill-rule="evenodd" stroke="none"/);
  });

  it('keeps region holes, intentional transparency and section overrides separate from drafting fades', () => {
    const doc = createBlankDocument('Regions', 'mm');
    doc.layers[0].transparency = 0.5;
    doc.sectionStyles = [{ id: 's', name: 'S', strokeColor: '#123456', lineweight: 0.3, fillColor: '#208060', fillOpacity: 0.6 }];
    const base = makeBaseProps(doc);
    doc.entities = [
      { ...base, id: 'r', type: 'region', sectionStyleId: 's', fillOpacity: 1, loops: [rectLoop(0, 0, 40, 40), rectLoop(10, 10, 20, 20)] },
      { ...base, id: 'c', type: 'circle', center: { x: 60, y: 20 }, radius: 10, sectionStyleId: 's' },
    ];
    const svg = exportDocumentToSvg(doc);
    expect(svg).toMatch(/<path d="M [^"]+ Z M [^"]+ Z" fill="#208060" fill-opacity="0.3" fill-rule="evenodd"[^>]+stroke-opacity="0.5"/);
    expect(svg).toMatch(/<circle [^>]+fill="#208060" fill-opacity="0.6"/);
    expect(exportDocumentToSvg(doc, { monochrome: true })).not.toContain('fill-opacity=');
    expect(exportDocumentToSvg(doc, { cutFile: true, background: false })).not.toContain('fill-opacity=');
  });

  it('leaves soft fills in screen snapshots and the linework of cutting files alone', () => {
    const doc = makeRichFillsDoc();
    const preview = exportDocumentToSvg(doc, { underlays: true, theme: 'dark' });
    expect(preview).toContain('fill-opacity="0.35"');
    expect(preview).toContain('<g opacity="0.45">');
    const cut = exportDocumentToSvg(doc, { constructionLines: false, background: false });
    expect(cut).not.toContain('fill-opacity=');
    expect(cut).toContain('fill="none"');
  });
});

describe('pdf-fyld-visning-01 (Point A): Plot Preview & Paper Space match PDF opacity & colour', () => {
  it('fills one even-odd region after reopening, preserving holes, islands and independent outline opacity', () => {
    const source = createBlankDocument('Island', 'mm');
    const loops = [rectLoop(0, 0, 120, 64), rectLoop(26, 12, 68, 40), rectLoop(46, 22, 28, 20)];
    source.layers[0].transparency = 0.5;
    source.entities = [{ ...makeBaseProps(source), type: 'region', id: 'area', loops, color: '#c02050', fillOpacity: 0.4, transparency: 0.25 }];
    const doc = deserializeProject(serializeProject(source));
    expect(doc.entities[0]).toMatchObject({ loops, fillOpacity: 0.4, transparency: 0.25 });
    for (const layout of [makeLayout(), makeLayout({ monochrome: true }), makeLayout({ plotStyleName: 'grayscale.ctb' }), makeLayout({ pdfA: true })]) {
      const bytes = exportDocumentToPdf(doc, layout);
      const pdf = parsePdfPaintWithAlpha(bytes);
      expect(pdf.fills).toHaveLength(1);
      expect(new TextDecoder('latin1').decode(bytes)).toMatch(/(?:[\d. -]+m\s+(?:[\d. -]+l\s+){3}h\s+){3}f\*/);
      expect(pdf.fills[0].alpha).toBeCloseTo(layout.pdfA ? 1 : 0.3);
      expect(pdf.strokes.filter(s => s.alpha === (layout.pdfA ? 1 : 0.75)).length).toBeGreaterThanOrEqual(3);
      for (const draw of [renderPlotPreview, renderPaperSpaceLayout]) {
        const rec = recordCanvasPaint(ctx => draw(ctx, 900, 700, doc, layout), 900, 700);
        expect(rec.fills.some(f => Math.abs(f.alpha - pdf.fills[0].alpha) < 0.001 && nearRgb255(hexToRgb255(f.color), pdf.fills[0].rgb))).toBe(true);
      }
    }
    const region = doc.entities[0];
    if (region.type !== 'region') throw new Error('Region lost');
    delete region.transparency;
    delete region.fillOpacity;
    const paint = () => parsePdfPaintWithAlpha(exportDocumentToPdf(doc, makeLayout()));
    expect(paint().fills[0].alpha).toBeCloseTo(0.08);
    region.fillOpacity = 0.006;
    expect(paint().fills[0].alpha).toBeCloseTo(0.003, 4);
    region.fillOpacity = 0;
    expect(paint().fills).toHaveLength(0);
    expect(paint().strokes.filter(s => s.alpha === 0.5)).toHaveLength(3);
    doc.sectionStyles = [{ id: 's', name: 'S', strokeColor: '#123456', lineweight: 0.3, fillColor: '#208060', fillOpacity: 0.6 }];
    region.sectionStyleId = 's';
    expect(paint().fills).toEqual([{ rgb: [32, 128, 96], alpha: 0.3 }]);
  });

  it.each([
    ['color (no plot style)', makeLayout({ monochrome: false, plotStyleName: 'none' }), (d: CadDocument) => d],
    ['grayscale', makeLayout({ monochrome: false, plotStyleName: 'grayscale.ctb' }), (d: CadDocument) => d],
    ['monochrome', makeLayout({ monochrome: true }), (d: CadDocument) => d],
    ['CTB override + screening', makeLayout({ monochrome: false, plotStyleName: 'custom.ctb' }), (d: CadDocument) => ({
      ...d,
      ctbTable: [{ sourceColor: '#facc15', outputColor: '#0055aa', lineweightMm: 0.25, screening: 60 }],
    })],
    ['STB named style + grayscale + screening', makeLayout({ monochrome: false, plotStyleName: 'custom.stb' }), (d: CadDocument) => ({
      ...d,
      plotStyleMode: 'stb' as const,
      stbTable: [{ name: 'RoomTone', outputColor: '#16a34a', lineweightMm: 0.25, screening: 70, grayscale: true }],
      entities: d.entities.map((e) => (e.id === 'h-yel' ? { ...e, plotStyleName: 'RoomTone' } : e)),
    })],
  ])('matches every PDF fill colour and opacity in Plot Preview and Paper Space: %s', (_label, layout, mutateDoc) => {
    const doc = mutateDoc(makeRichFillsDoc());
    const pdfBytes = exportDocumentToPdf(doc, layout);
    const pdf = parsePdfPaintWithAlpha(pdfBytes);

    // The exported document honours entity transparency, but ignores drafting fades.
    expect(pdf.fills.length).toBeGreaterThanOrEqual(7);
    const alphas = pdf.fills.map((f) => f.alpha).sort();
    expect(alphas).toEqual([0.5, 0.6, 1, 1, 1, 1, 1]);
    expect(pdf.strokes.some((s) => s.alpha === 0.5)).toBe(true);

    for (const [W, H, draw] of [
      [360, 290, (ctx: CanvasRenderingContext2D) => renderPlotPreview(ctx, 360, 290, doc, layout)],
      [900, 700, (ctx: CanvasRenderingContext2D) => renderPaperSpaceLayout(ctx, 900, 700, doc, layout)],
    ] as const) {
      const rec = recordCanvasPaint(draw, W, H);
      const nonWhiteFills = rec.fills.filter((f) => f.color !== '#ffffff' && f.color !== '#242933');
      expect(nonWhiteFills.map((f) => f.alpha).sort()).toEqual(alphas);
      const remaining = nonWhiteFills.slice();
      for (const pf of pdf.fills) {
        const index = remaining.findIndex((cf) => Math.abs(cf.alpha - pf.alpha) < 1e-3 && nearRgb255(hexToRgb255(cf.color), pf.rgb));
        expect(index, `${W}×${H}: missing ${JSON.stringify(pf)} in ${JSON.stringify(remaining)}`).toBeGreaterThanOrEqual(0);
        remaining.splice(index, 1);
      }
      // The dense pattern still uses actual strokes at its specified transparency.
      expect(rec.strokes.some((s) => s.alpha === 0.5)).toBe(true);
      expect(rec.strokes.some((s) => s.alpha === 1)).toBe(true);
      expect(rec.strokes.every((s) => s.alpha === 0.5 || s.alpha === 1)).toBe(true);
      // No XREF screen badge painted onto paper preview
      expect(rec.texts.some((t) => t.startsWith('XREF:'))).toBe(false);
    }
  });

  it('matches PDF fills on paperEntities, MVIEW viewports (with layer overrides), and Tiled Plot preview', () => {
    const doc = makeRichFillsDoc();
    const base = makeBaseProps(doc);
    const paperFill: HatchEntity = {
      ...base, id: 'paper-h', type: 'hatch', layer: '0', color: '#dc2626', colorTrueColor: true,
      pattern: 'SOLID', angle: 0, scale: 1, solidOpacity: 0.2, transparency: 0.6,
      loops: [rectLoop(20, 20, 40, 25)],
    };
    const vpLayout = makeLayout({
      viewports: [
        {
          id: 'vp-1', x: 15, y: 15, width: 200, height: 150, scale: 1,
          camera: { x: 95, y: 40, zoom: 1 }, frozenLayers: [], locked: false,
          layerOverrides: { YELLOW: { color: '#9333ea' } },
        },
      ],
      paperEntities: [paperFill],
    });
    const pdf = parsePdfPaintWithAlpha(exportDocumentToPdf(doc, vpLayout));
    const preview = recordCanvasPaint((ctx) => renderPlotPreview(ctx, 360, 290, doc, vpLayout), 360, 290);
    const nonWhiteFills = preview.fills.filter((f) => f.color !== '#ffffff' && f.color !== '#242933');

    // Viewport override colour (#9333ea) AND paperEntities fill (#dc2626) retain their respective plot opacity in PDF and preview
    expect(pdf.fills.some((f) => nearRgb255(f.rgb, hexToRgb255('#9333ea')) && f.alpha === 1)).toBe(true);
    expect(pdf.fills.some((f) => nearRgb255(f.rgb, hexToRgb255('#dc2626')) && f.alpha === 0.4)).toBe(true);
    expect(nonWhiteFills.some((f) => f.color === '#9333ea' && Math.abs(f.alpha - 1) < 1e-3)).toBe(true);
    expect(nonWhiteFills.some((f) => f.color === '#dc2626' && Math.abs(f.alpha - 0.4) < 1e-3)).toBe(true);
    expect(nonWhiteFills.map((f) => f.alpha).sort()).toEqual(pdf.fills.map((f) => f.alpha).sort());

    // Tiled plot keeps the same model opacities.
    const tiledLayout = makeLayout({ tiledPrint: true, tileScale: 1 });
    const tiledPreview = recordCanvasPaint(
      (ctx) => renderPlotPreview(ctx, 360, 290, doc, tiledLayout, { cols: 2, rows: 1, totalSheets: 2, sheetW: 297, sheetH: 210, overlapMm: 10, scale: 1 }),
      360,
      290,
    );
    const tiledFills = tiledPreview.fills.filter((f) => f.color !== '#ffffff' && f.color !== '#1e2430');
    expect(tiledFills.map((f) => f.alpha).sort()).toEqual([0.5, 0.6, 1, 1, 1, 1, 1]);
  });

  it.each([
    [undefined, false, 0.4],
    [0, false, 1],
    [0.5, false, 0.5],
    [0.99, false, 0.08],
    [0.5, true, 1],
  ] as const)('prints layer and object transparency consistently (%s, PDF/A %s)', (transparency, pdfA, expected) => {
    const doc = makeRichFillsDoc();
    const hatch = doc.entities.find((e): e is HatchEntity => e.id === 'h-trans' && e.type === 'hatch')!;
    doc.entities = [{ ...hatch, transparency }];
    const layout = makeLayout({ pdfA });
    const pdf = parsePdfPaintWithAlpha(exportDocumentToPdf(doc, layout));
    const rec = recordCanvasPaint((ctx) => renderPlotPreview(ctx, 360, 290, doc, layout));
    expect(pdf.fills.map((f) => f.alpha)).toEqual([expected]);
    expect(rec.fills.filter((f) => f.color === '#22c55e').map((f) => f.alpha)).toEqual([expected]);
  });

  it('keeps soft translucent fills, gradients and Xref dimming on the working Model Space canvas', () => {
    const doc = makeRichFillsDoc();
    const modelDoc: CadDocument = { ...doc, camera: { x: 95, y: 40, zoom: 3 } };
    const rec = recordCanvasPaint(
      (ctx) =>
        renderCadScene(
          ctx,
          900,
          700,
          modelDoc,
          {
            selectedIds: new Set(),
            hoveredId: null,
            hoveredGrip: null,
            activeGrip: null,
            previewEntities: [],
            rubberBands: [],
            selectionBox: null,
            snap: null,
            cursorScreen: null,
            cursorWorld: null,
            basePoint: null,
            activeCommand: null,
            theme: 'dark',
            showCrosshair: false,
          },
        ),
      900,
      700,
    );
    // Standard SOLID hatch keeps soft 0.3 alpha on Model Space canvas
    expect(rec.fills.some((f) => f.color === '#facc15' && Math.abs(f.alpha - 0.3) < 0.02)).toBe(true);
    // Custom solidOpacity (0.25) keeps its soft alpha on Model Space canvas
    expect(rec.fills.some((f) => f.color === '#22c55e' && Math.abs(f.alpha - 0.25) < 0.02)).toBe(true);
    // Gradient still draws as a smooth CanvasGradient (not flattened to midpoint) in Model Space
    expect(rec.gradientFills.length).toBeGreaterThanOrEqual(1);
    expect(rec.gradientFills[0].stops).toContain('#ef4444');
    expect(rec.gradientFills[0].stops).toContain('#3b82f6');
  });
});
