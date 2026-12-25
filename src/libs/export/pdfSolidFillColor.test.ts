import { describe, expect, it } from 'vitest';
import {
  countPalePlotColors,
  createBlankDocument,
  darkenLightPlotColor,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type GradientEntity,
  type HatchEntity,
  type InsertEntity,
  type LayoutConfig,
  type LineEntity,
  type TextEntity,
  type XrefEntity,
} from '@core/index';
import { renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { buildBatchPdfExport } from './batchFileOps';
import { exportMultiLayoutPdf, exportTiledPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';

const rectLoop = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

type Rgb = [number, number, number];

interface PdfPaintOp {
  kind: 'fill' | 'stroke' | 'text';
  rgb: Rgb;
  text?: string;
}

/** Parse actual fill (`rg` + `f`/`f*`), stroke (`RG` + `S`), and text (`rg` + `Tj`/`TJ`) colors from a PDF stream. */
function parsePdfPaintOps(bytes: Uint8Array): PdfPaintOp[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out: PdfPaintOp[] = [];
  for (const stream of streams) {
    if (!/\b(?:f\*?|S|Tj|TJ)\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fillRgb: Rgb = [0, 0, 0];
    let strokeRgb: Rgb = [0, 0, 0];
    const stack: Array<{ f: Rgb; s: Rgb }> = [];
    let nums: number[] = [];
    let lastStr = '';
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) {
        nums.push(Number(t));
        continue;
      }
      if (t.startsWith('(') && t.endsWith(')')) {
        lastStr = t.slice(1, -1);
        continue;
      }
      switch (t) {
        case 'q':
          stack.push({ f: [...fillRgb] as Rgb, s: [...strokeRgb] as Rgb });
          break;
        case 'Q': {
          const prev = stack.pop();
          if (prev) {
            fillRgb = prev.f;
            strokeRgb = prev.s;
          }
          break;
        }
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
          out.push({ kind: 'fill', rgb: [...fillRgb] as Rgb });
          break;
        case 'S':
        case 's':
          out.push({ kind: 'stroke', rgb: [...strokeRgb] as Rgb });
          break;
        case 'B':
        case 'B*':
          out.push({ kind: 'fill', rgb: [...fillRgb] as Rgb });
          out.push({ kind: 'stroke', rgb: [...strokeRgb] as Rgb });
          break;
        case 'Tj':
        case 'TJ':
          out.push({ kind: 'text', rgb: [...fillRgb] as Rgb, text: lastStr });
          break;
      }
      nums = [];
    }
  }
  return out;
}

const nearRgb = (actual: Rgb, expected: Rgb, tol = 0.025) =>
  Math.abs(actual[0] - expected[0]) <= tol &&
  Math.abs(actual[1] - expected[1]) <= tol &&
  Math.abs(actual[2] - expected[2]) <= tol;

const hexToUnitRgb = (hex: string): Rgb => {
  const c = hex.replace('#', '');
  return [parseInt(c.slice(0, 2), 16) / 255, parseInt(c.slice(2, 4), 16) / 255, parseInt(c.slice(4, 6), 16) / 255];
};

function recordCanvasColors(draw: (ctx: CanvasRenderingContext2D) => void): {
  fills: string[];
  strokes: string[];
  gradientStops: string[];
} {
  const fills: string[] = [];
  const strokes: string[] = [];
  const gradientStops: string[] = [];
  let state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', globalAlpha: 1, lineWidth: 1, font: '10px sans-serif' };
  const stack: Array<Record<string, unknown>> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: 900, height: 700 },
    save: () => stack.push({ ...state }),
    restore: () => {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    fill: () => {
      if (typeof state.fillStyle === 'string') fills.push(state.fillStyle.toLowerCase());
    },
    stroke: () => {
      if (typeof state.strokeStyle === 'string') strokes.push(state.strokeStyle.toLowerCase());
    },
    createLinearGradient: () => ({
      addColorStop: (_o: number, c: string) => gradientStops.push(String(c).toLowerCase()),
    }),
    createRadialGradient: () => ({
      addColorStop: (_o: number, c: string) => gradientStops.push(String(c).toLowerCase()),
    }),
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
  return { fills, strokes, gradientStops };
}

function makeRoomPlanDoc(units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument('RoomPlan', units);
  doc.layers.push({
    name: 'ROOMS',
    color: '#bebebe',
    colorAci: 254,
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
  });
  const base = makeBaseProps(doc);
  const roomAci254: HatchEntity = {
    ...base,
    id: 'h-aci254',
    type: 'hatch',
    layer: 'ROOMS',
    color: 'BYLAYER',
    pattern: 'SOLID',
    angle: 0,
    scale: 1,
    loops: [rectLoop(0, 0, 50, 30)],
  };
  const roomPastel: HatchEntity = {
    ...base,
    id: 'h-pastel',
    type: 'hatch',
    layer: '0',
    color: '#d4edda',
    colorTrueColor: true,
    pattern: 'SOLID',
    angle: 0,
    scale: 1,
    loops: [rectLoop(60, 0, 50, 30)],
  };
  const roomDark: HatchEntity = {
    ...base,
    id: 'h-dark',
    type: 'hatch',
    layer: '0',
    color: '#334155',
    pattern: 'SOLID',
    angle: 0,
    scale: 1,
    loops: [rectLoop(120, 0, 40, 30)],
  };
  const logoColor7: HatchEntity = {
    ...base,
    id: 'h-color7',
    type: 'hatch',
    layer: '0',
    color: 'BYLAYER',
    pattern: 'SOLID',
    angle: 0,
    scale: 1,
    loops: [rectLoop(170, 0, 20, 20)],
  };
  const patternHatch: HatchEntity = {
    ...base,
    id: 'h-ansi31',
    type: 'hatch',
    layer: 'ROOMS',
    color: '#ffff00',
    pattern: 'ANSI31',
    angle: 45,
    scale: 5,
    loops: [rectLoop(0, 40, 40, 25)],
  };
  const yellowWall: LineEntity = {
    ...base,
    id: 'wall-yellow',
    type: 'line',
    layer: '0',
    color: '#ffcc00',
    colorAci: 2,
    p1: { x: 0, y: 0 },
    p2: { x: 110, y: 0 },
  };
  const roomLabel: TextEntity = {
    ...base,
    id: 'room-label',
    type: 'text',
    layer: '0',
    color: 'BYLAYER',
    position: { x: 10, y: 12 },
    text: 'OFFICE 254',
    height: 4,
    rotation: 0,
    align: 'left',
  };
  const lightGrad: GradientEntity = {
    ...base,
    id: 'grad-light',
    type: 'gradient',
    layer: '0',
    color: 'BYLAYER',
    gradientStyle: 'linear',
    color1: '#d4edda',
    color2: '#fff3cd',
    angle: 0,
    loops: [rectLoop(60, 40, 40, 25)],
  };
  doc.entities = [roomAci254, roomPastel, roomDark, logoColor7, patternHatch, yellowWall, roomLabel, lightGrad];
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
    title: 'RoomPlan',
    author: '',
    drawingNumber: '',
    revision: '',
    ...over,
  };
}

describe('pdf-lyse-fyld: light area fills & gradients stay legible in PDF and previews', () => {
  it('keeps light SOLID fills and gradients light in color PDF while darkening lines, text, ANSI31 and Color 7 fills', () => {
    const doc = makeRoomPlanDoc('mm');
    const ops = parsePdfPaintOps(exportDocumentToPdf(doc, makeLayout({ monochrome: false, autoDarkenLightColors: true })));
    const fills = ops.filter((o) => o.kind === 'fill');
    const strokes = ops.filter((o) => o.kind === 'stroke');
    const texts = ops.filter((o) => o.kind === 'text');

    // ACI 254 (#bebebe -> 0.745, 0.745, 0.745) stays light
    expect(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745]))).toBe(true);
    // TrueColor pastel (#d4edda -> 0.831, 0.929, 0.855) stays light
    expect(fills.some((f) => nearRgb(f.rgb, [0.831, 0.929, 0.855]))).toBe(true);
    // Dark fill (#334155 -> 0.2, 0.255, 0.333) does not change color
    expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#334155')))).toBe(true);
    // Color 7 fill on layer 0 (#e6edf3) means black on paper -> dark (#111827 -> 0.067, 0.094, 0.153)
    expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#111827')))).toBe(true);
    // Light gradient midpoint (#d4edda + #fff3cd -> #eaf0d4 -> 0.918, 0.941, 0.831) stays light!
    expect(fills.some((f) => nearRgb(f.rgb, [0.918, 0.941, 0.831]))).toBe(true);
    // Yellow wall line (#ffcc00 -> ochre #927500) and ANSI31 pattern hatch are still darkened (luma <= 0.55)
    const darkYellow = hexToUnitRgb(darkenLightPlotColor('#ffcc00'));
    expect(strokes.some((s) => nearRgb(s.rgb, darkYellow))).toBe(true);
    // Room label text is dark on white paper
    expect(texts.some((t) => t.rgb[0] <= 0.16 && t.rgb[1] <= 0.16 && t.rgb[2] <= 0.16)).toBe(true);
  });

  it('converts non-Color-7 SOLID fills and gradients to luminance grayscale in monochrome PDF while keeping text, strokes, ANSI31 and Color 7 fills black', () => {
    const doc = makeRoomPlanDoc('mm');
    const ops = parsePdfPaintOps(exportDocumentToPdf(doc, makeLayout({ monochrome: true })));
    const fills = ops.filter((o) => o.kind === 'fill');
    const strokes = ops.filter((o) => o.kind === 'stroke');
    const texts = ops.filter((o) => o.kind === 'text');

    // ACI 254 (#bebebe) -> 0.745 gray
    expect(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745]))).toBe(true);
    // TrueColor pastel (#d4edda, luma 228.5/255 = 0.896) -> ~0.896 gray
    expect(fills.some((f) => nearRgb(f.rgb, [0.896, 0.896, 0.896]))).toBe(true);
    // Gradient midpoint (#eaf0d4, luma ~0.922) -> ~0.922 gray
    expect(fills.some((f) => nearRgb(f.rgb, [0.922, 0.922, 0.922]))).toBe(true);
    // Color 7 fill on layer 0 -> pure black [0, 0, 0]
    expect(fills.some((f) => nearRgb(f.rgb, [0, 0, 0], 0.01))).toBe(true);
    // Text and wall/ANSI31 strokes are pure black [0, 0, 0]
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every((t) => nearRgb(t.rgb, [0, 0, 0], 0.01))).toBe(true);
    expect(strokes.some((s) => nearRgb(s.rgb, [0, 0, 0], 0.01))).toBe(true);
  });

  it('respects user CTB and STB rules on SOLID fills over the default rule', () => {
    // CTB rule explicitly overriding #bebebe -> #0000ff with 50% screening (#8080ff)
    const ctbDoc = makeRoomPlanDoc('mm');
    ctbDoc.ctbTable = [{ sourceColor: '#bebebe', outputColor: '#0000ff', lineweightMm: 0.25, screening: 50 }];
    const ctbFills = parsePdfPaintOps(exportDocumentToPdf(ctbDoc, makeLayout({ monochrome: false }))).filter((o) => o.kind === 'fill');
    expect(ctbFills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#8080ff')))).toBe(true);

    // STB rule explicitly overriding a named plot style on a SOLID fill
    const stbDoc = makeRoomPlanDoc('mm');
    stbDoc.plotStyleMode = 'stb';
    stbDoc.stbTable = [{ name: 'CustomFill', outputColor: '#0055aa', lineweightMm: 0.25, screening: 100, grayscale: false }];
    stbDoc.entities[0] = { ...stbDoc.entities[0], plotStyleName: 'CustomFill' };
    const stbFills = parsePdfPaintOps(exportDocumentToPdf(stbDoc, makeLayout({ monochrome: false }))).filter((o) => o.kind === 'fill');
    expect(stbFills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#0055aa')))).toBe(true);
  });

  it('keeps light fills inside blocks (BYBLOCK + BYLAYER) and Xrefs, and across Publish, Export All, and Tiled Plot', () => {
    const doc = createBlankDocument('BlockXrefPlan', 'mm');
    doc.layers.push({
      name: 'ROOMS',
      color: '#bebebe',
      colorAci: 254,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    const base = makeBaseProps(doc);
    doc.blocks.ROOM_BLK = {
      name: 'ROOM_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'b-fill', type: 'hatch', layer: '0', color: 'BYBLOCK', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 30, 20)] } as HatchEntity,
        { ...base, id: 'b-line', type: 'line', layer: '0', color: 'BYBLOCK', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } } as LineEntity,
      ],
    };
    const ins: InsertEntity = {
      ...base,
      id: 'ins-1',
      type: 'insert',
      layer: 'ROOMS',
      color: 'BYLAYER',
      blockName: 'ROOM_BLK',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const xref: XrefEntity = {
      ...base,
      id: 'xr-1',
      type: 'xref',
      layer: '0',
      color: 'BYLAYER',
      name: 'PLAN_XR',
      fileName: 'plan_xr.dxf',
      position: { x: 50, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      layers: [
        {
          name: 'XR_FILL',
          color: '#d4edda',
          sourceTrueColor: '#d4edda',
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
        },
      ],
      entities: [
        { ...base, id: 'xr-h', type: 'hatch', layer: 'XR_FILL', color: 'BYLAYER', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 30, 20)] } as HatchEntity,
        { ...base, id: 'xr-l', type: 'line', layer: 'XR_FILL', color: 'BYLAYER', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } } as LineEntity,
      ],
    };
    doc.entities = [ins, xref];
    const layout = makeLayout({ scale: 1, autoDarkenLightColors: true });
    doc.layouts = [layout];

    const outputs = [
      ['plot', exportDocumentToPdf(doc, layout)],
      ['publish', exportMultiLayoutPdf(doc, [layout.id])],
      ['exportAll', buildBatchPdfExport([{ doc }], 'merged', {
        paperSize: 'A4', orientation: 'landscape', monochrome: false, includeTitleBlock: false,
        includeLayers: false, pdfA: false, useDocLayoutSettings: true, includeAllLayouts: true,
      }).bytes],
      ['tiled', exportDocumentToPdf(doc, { ...layout, tiledPrint: true, tileScale: 1 })],
      ['tiledDirect', exportTiledPdf(doc, { paperSize: 'A4', orientation: 'landscape', scale: 1 })],
    ] as const;

    const darkBe = hexToUnitRgb(darkenLightPlotColor('#bebebe'));
    for (const [label, bytes] of outputs) {
      const ops = parsePdfPaintOps(bytes);
      const fills = ops.filter((o) => o.kind === 'fill');
      const strokes = ops.filter((o) => o.kind === 'stroke');
      expect(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745])), `${label}: BYBLOCK fill stays #bebebe`).toBe(true);
      expect(fills.some((f) => nearRgb(f.rgb, [0.831, 0.929, 0.855])), `${label}: Xref fill stays #d4edda`).toBe(true);
      expect(strokes.some((s) => nearRgb(s.rgb, darkBe)), `${label}: BYBLOCK line is darkened`).toBe(true);
    }
  });

  it('matches Paper Space on screen and Plot Preview (color + monochrome + gradient)', () => {
    const doc = makeRoomPlanDoc('mm');
    const colorLayout = makeLayout({ monochrome: false, autoDarkenLightColors: true });
    const monoLayout = makeLayout({ monochrome: true });

    for (const draw of [
      (ctx: CanvasRenderingContext2D) => renderPaperSpaceLayout(ctx, 900, 700, doc, colorLayout),
      (ctx: CanvasRenderingContext2D) => renderPlotPreview(ctx, 900, 700, doc, colorLayout),
    ]) {
      const c = recordCanvasColors(draw);
      expect(c.fills).toContain('#bebebe');
      expect(c.fills).toContain('#d4edda');
      expect(c.fills).toContain('#334155');
      expect(c.fills).toContain('#111827'); // Color 7 fill
      expect(c.gradientStops).toContain('#d4edda');
      expect(c.gradientStops).toContain('#fff3cd');
    }

    for (const draw of [
      (ctx: CanvasRenderingContext2D) => renderPaperSpaceLayout(ctx, 900, 700, doc, monoLayout),
      (ctx: CanvasRenderingContext2D) => renderPlotPreview(ctx, 900, 700, doc, monoLayout),
    ]) {
      const c = recordCanvasColors(draw);
      expect(c.fills).toContain('#bebebe');
      expect(c.fills).toContain('#e3e3e3'); // luma(#d4edda) = 227.4 -> #e3e3e3
      expect(c.fills.some((col) => col === '#000000' || col === '#111827')).toBe(true); // Color 7 fill dark
      expect(c.gradientStops).not.toContain('#d4edda');
      expect(c.gradientStops.every((col) => col.slice(1, 3) === col.slice(3, 5) && col.slice(3, 5) === col.slice(5, 7))).toBe(true);
    }
  });

  it.each([
    ['mm', 1],
    ['cm', 10],
    ['m', 1000],
    ['in', 20],
  ] as const)('preserves light fills across units=%s and scale=1:%d', (units, scale) => {
    const doc = makeRoomPlanDoc(units);
    const ops = parsePdfPaintOps(exportDocumentToPdf(doc, makeLayout({ scale, monochrome: false, autoDarkenLightColors: true })));
    const fills = ops.filter((o) => o.kind === 'fill');
    expect(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745]))).toBe(true);
    expect(fills.some((f) => nearRgb(f.rgb, [0.831, 0.929, 0.855]))).toBe(true);
  });

  it('does not count fill-only layers in countPalePlotColors and keeps Color 7 BYBLOCK fills dark', () => {
    const doc = createBlankDocument('FillCount', 'mm');
    const baselinePale = countPalePlotColors(doc);
    doc.layers.push({
      name: 'ROOMS',
      color: '#bebebe',
      colorAci: 254,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    const base = makeBaseProps(doc);
    doc.blocks.LOGO = {
      name: 'LOGO',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'logo-fill', type: 'hatch', layer: '0', color: 'BYBLOCK', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 20, 20)] } as HatchEntity,
      ],
    };
    doc.entities = [
      { ...base, id: 'r1', type: 'hatch', layer: 'ROOMS', color: 'BYLAYER', pattern: 'SOLID', angle: 0, scale: 1, loops: [rectLoop(0, 0, 50, 30)] } as HatchEntity,
      { ...base, id: 'logo-ins', type: 'insert', layer: '0', color: 'BYLAYER', blockName: 'LOGO', position: { x: 60, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity,
    ];
    expect(countPalePlotColors(doc)).toBe(baselinePale);
    const ops = parsePdfPaintOps(exportDocumentToPdf(doc, makeLayout({ monochrome: false, autoDarkenLightColors: true })));
    const fills = ops.filter((o) => o.kind === 'fill');
    expect(fills.some((f) => nearRgb(f.rgb, [0.745, 0.745, 0.745]))).toBe(true);
    expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#111827')))).toBe(true);
  });

  it('never emits chromatic color in monochrome or grayscale PDF, preview, or SVG across none/CTB/STB (with and without explicit outputColor)', () => {
    const isGrayRgb = (rgb: Rgb, tol = 0.008) =>
      Math.abs(rgb[0] - rgb[1]) <= tol && Math.abs(rgb[1] - rgb[2]) <= tol && Math.abs(rgb[0] - rgb[2]) <= tol;
    const isGrayHex = (hex: string): boolean => {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
      if (!m) return true; // skip non-hex values like 'none'
      const [r, g, b] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
      return Math.abs(r - g) <= 2 && Math.abs(g - b) <= 2 && Math.abs(r - b) <= 2;
    };

    const buildPlotDoc = (styleKind: 'none' | 'ctb-object' | 'ctb-color' | 'stb-object' | 'stb-color'): CadDocument => {
      const doc = createBlankDocument(`PlotMatrix_${styleKind}`, 'mm');
      doc.layers.push({
        name: 'ROOMS',
        color: '#fff59d',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
        ...(styleKind.startsWith('stb') ? { plotStyleName: 'RoomStyle' } : {}),
      });
      const base = makeBaseProps(doc);
      const fill: HatchEntity = {
        ...base,
        id: 'h-solid',
        type: 'hatch',
        layer: 'ROOMS',
        color: 'BYLAYER',
        pattern: 'SOLID',
        angle: 0,
        scale: 1,
        loops: [rectLoop(0, 0, 60, 40)],
      };
      const grad: GradientEntity = {
        ...base,
        id: 'g-fill',
        type: 'gradient',
        layer: 'ROOMS',
        color: 'BYLAYER',
        gradientStyle: 'linear',
        color1: '#d4edda',
        color2: '#fff59d',
        angle: 0,
        loops: [rectLoop(70, 0, 50, 40)],
      };
      const line: LineEntity = {
        ...base,
        id: 'l-red',
        type: 'line',
        layer: '0',
        color: '#ff0000',
        p1: { x: 0, y: 0 },
        p2: { x: 120, y: 0 },
        ...(styleKind.startsWith('stb') ? { plotStyleName: 'LineStyle' } : {}),
      };
      const label: TextEntity = {
        ...base,
        id: 't-lbl',
        type: 'text',
        layer: '0',
        color: 'BYLAYER',
        position: { x: 10, y: 15 },
        text: 'ROOM A',
        height: 4,
        rotation: 0,
        align: 'left',
      };
      doc.entities = [fill, grad, line, label];
      if (styleKind === 'ctb-object') {
        doc.ctbTable = [
          { sourceColor: '#fff59d', outputColor: 'OBJECT', lineweightMm: 0.25, screening: 80 },
          { sourceColor: '#d4edda', outputColor: 'OBJECT', lineweightMm: 0.25, screening: 100 },
          { sourceColor: '#ff0000', outputColor: 'OBJECT', lineweightMm: 0.35, screening: 100 },
        ];
      } else if (styleKind === 'ctb-color') {
        doc.ctbTable = [
          { sourceColor: '#fff59d', outputColor: '#008000', lineweightMm: 0.25, screening: 100 },
          { sourceColor: '#d4edda', outputColor: '#0055cc', lineweightMm: 0.25, screening: 100 },
          { sourceColor: '#ff0000', outputColor: '#cc0000', lineweightMm: 0.35, screening: 100 },
        ];
      } else if (styleKind === 'stb-object') {
        doc.plotStyleMode = 'stb';
        doc.stbTable = [
          { name: 'RoomStyle', outputColor: 'OBJECT', lineweightMm: 0.25, screening: 80, grayscale: false },
          { name: 'LineStyle', outputColor: 'OBJECT', lineweightMm: 0.35, screening: 100, grayscale: false },
        ];
      } else if (styleKind === 'stb-color') {
        doc.plotStyleMode = 'stb';
        doc.stbTable = [
          { name: 'RoomStyle', outputColor: '#0000cc', lineweightMm: 0.25, screening: 100, grayscale: false },
          { name: 'LineStyle', outputColor: '#008800', lineweightMm: 0.35, screening: 100, grayscale: false },
        ];
      }
      return doc;
    };

    const styleKinds = ['none', 'ctb-object', 'ctb-color', 'stb-object', 'stb-color'] as const;
    const colorModes = [
      { label: 'monochrome', layout: { monochrome: true, plotStyleName: 'custom.ctb' } },
      { label: 'grayscale', layout: { monochrome: false, plotStyleName: 'grayscale.ctb' } },
      { label: 'color', layout: { monochrome: false, plotStyleName: 'custom.ctb' } },
    ] as const;

    for (const styleKind of styleKinds) {
      const doc = buildPlotDoc(styleKind);
      for (const mode of colorModes) {
        const layout = makeLayout({
          ...mode.layout,
          plotStyleName: styleKind === 'none' && mode.label !== 'grayscale' ? 'none' : mode.layout.plotStyleName,
        });
        const ops = parsePdfPaintOps(exportDocumentToPdf(doc, layout));
        const fills = ops.filter((o) => o.kind === 'fill');
        const strokes = ops.filter((o) => o.kind === 'stroke');
        const texts = ops.filter((o) => o.kind === 'text');
        const preview = recordCanvasColors((ctx) => renderPlotPreview(ctx, 900, 700, doc, layout));
        const paper = recordCanvasColors((ctx) => renderPaperSpaceLayout(ctx, 900, 700, doc, layout));

        if (mode.label === 'monochrome' || mode.label === 'grayscale') {
          for (const op of ops) {
            expect(isGrayRgb(op.rgb), `${styleKind}/${mode.label} PDF ${op.kind} must be achromatic, got ${JSON.stringify(op.rgb)}`).toBe(true);
          }
          if (mode.label === 'monochrome') {
            expect(texts.every((t) => nearRgb(t.rgb, [0, 0, 0], 0.02)), `${styleKind}/mono PDF text black`).toBe(true);
            expect(strokes.every((s) => nearRgb(s.rgb, [0, 0, 0], 0.02)), `${styleKind}/mono PDF strokes black`).toBe(true);
            if (styleKind === 'none' || styleKind === 'ctb-object' || styleKind === 'stb-object') {
              // Light yellow fill (#fff59d, luma ~0.93) stays light gray so dark room labels remain legible.
              expect(fills.some((f) => f.rgb[0] > 0.7 && isGrayRgb(f.rgb)), `${styleKind}/mono light fill stays light gray`).toBe(true);
            }
          }
          for (const [viewName, rec] of [['preview', preview], ['paper', paper]] as const) {
            for (const c of [...rec.fills, ...rec.strokes, ...rec.gradientStops]) {
              expect(isGrayHex(c), `${styleKind}/${mode.label} ${viewName} color must be achromatic, got ${c}`).toBe(true);
            }
          }
        } else {
          // Color mode: explicit CTB/STB output colors still apply in color mode!
          if (styleKind === 'ctb-color') {
            expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#008000'))), 'ctb-color PDF fill uses #008000').toBe(true);
          } else if (styleKind === 'stb-color') {
            expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#0000cc'))), 'stb-color PDF fill uses #0000cc').toBe(true);
          }
        }
      }

      // SVG monochrome must also never emit chromatic colors (including SOLID fills and gradients).
      const monoSvg = exportDocumentToSvg(doc, { theme: 'light', monochrome: true });
      const hexMatches = [...monoSvg.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0]);
      expect(hexMatches.length).toBeGreaterThan(0);
      for (const h of hexMatches) {
        expect(isGrayHex(h), `${styleKind}/mono SVG must have no chromatic hex, got ${h}`).toBe(true);
      }
    }
  });
});
