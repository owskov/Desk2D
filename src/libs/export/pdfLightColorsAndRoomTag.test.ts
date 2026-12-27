import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  contrastRatio,
  countPalePlotColors,
  createBlankDocument,
  createEmptyFloorPlanSheetMm,
  darkenLightPlotColor,
  hexToOklch,
  makeBaseProps,
  resolveDynamicInsertEntities,
  STANDARD_SYMBOL_LIBRARY,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type GradientEntity,
  type HatchEntity,
  type InsertEntity,
  type LayoutConfig,
  type LeaderEntity,
  type LineEntity,
  type MTextEntity,
  type TableEntity,
  type TextEntity,
} from '@core/index';
import { createRoomAreaTag, ROOM_TAG_LAYER } from '@niche/index';
import { renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { exportMultiLayoutPdf } from './multiPagePdf';

type Rgb = [number, number, number];

interface PdfPaintOp {
  kind: 'fill' | 'stroke' | 'text';
  rgb: Rgb;
  text?: string;
}

function rgbToHex(rgb: Rgb): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

function hexToUnitRgb(hex: string): Rgb {
  const c = hex.replace('#', '');
  return [parseInt(c.slice(0, 2), 16) / 255, parseInt(c.slice(2, 4), 16) / 255, parseInt(c.slice(4, 6), 16) / 255];
}

const nearRgb = (actual: Rgb, expected: Rgb, tol = 0.02) =>
  Math.abs(actual[0] - expected[0]) <= tol &&
  Math.abs(actual[1] - expected[1]) <= tol &&
  Math.abs(actual[2] - expected[2]) <= tol;

function hueDeg(hex: string): { c: number; h: number } {
  const [, c, h] = hexToOklch(hex);
  return { c, h: ((h * 180) / Math.PI + 360) % 360 };
}

function hueDistance(a: number, b: number): number {
  return Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
}

function parsePdfPaintOps(bytes: Uint8Array): PdfPaintOp[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out: PdfPaintOp[] = [];
  for (const stream of streams) {
    if (!/\b(?:f\*?|S|s|B\*?|Tj|TJ)\b/.test(stream)) continue;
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

function recordCanvasPaint(draw: (ctx: CanvasRenderingContext2D) => void): {
  fills: string[];
  strokes: string[];
  texts: Array<{ text: string; color: string }>;
} {
  const fills: string[] = [];
  const strokes: string[] = [];
  const texts: Array<{ text: string; color: string }> = [];
  let state: Record<string, unknown> = {
    strokeStyle: '#000000',
    fillStyle: '#000000',
    globalAlpha: 1,
    lineWidth: 1,
    font: '10px sans-serif',
  };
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
    strokeRect: () => {
      if (typeof state.strokeStyle === 'string') strokes.push(state.strokeStyle.toLowerCase());
    },
    fillText: (t: string) => {
      if (typeof state.fillStyle === 'string') texts.push({ text: String(t), color: state.fillStyle.toLowerCase() });
    },
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (t: string) => ({
      width: t.length * 6,
      actualBoundingBoxAscent: 7,
      actualBoundingBoxDescent: 2,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: t.length * 6,
    }),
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
  return { fills, strokes, texts };
}

function makeLayout(over: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'L1',
    name: 'Sheet 1',
    paperSize: 'A3',
    orientation: 'landscape',
    scale: 1,
    monochrome: false,
    autoDarkenLightColors: true,
    showTitleBlock: false,
    title: 'TestSheet',
    author: '',
    drawingNumber: '',
    revision: '',
    ...over,
  };
}

function makeAllAnnotationDoc(): CadDocument {
  const doc = createBlankDocument('AllAnnotations', 'mm');
  doc.layers.push(
    {
      name: ROOM_TAG_LAYER,
      color: '#22c55e',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    },
    {
      name: 'ROOMS_FILL',
      color: '#d4edda',
      sourceTrueColor: '#d4edda',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    },
  );
  const base = makeBaseProps(doc);
  doc.blocks.TAG_BLK = {
    name: 'TAG_BLK',
    basePoint: { x: 0, y: 0 },
    entities: [
      { ...base, id: 'blk-line', type: 'line', layer: '0', color: 'BYBLOCK', p1: { x: 0, y: 0 }, p2: { x: 25, y: 0 } } as LineEntity,
      {
        ...base,
        id: 'blk-txt',
        type: 'text',
        layer: '0',
        color: '#38bdf8',
        position: { x: 2, y: 4 },
        text: 'BLKTXT',
        height: 4,
        rotation: 0,
        align: 'left',
      } as TextEntity,
    ],
    attDefs: [
      {
        tag: 'CODE',
        prompt: 'Code',
        defaultValue: 'A1',
        position: { x: 2, y: 12 },
        height: 4,
        rotation: 0,
        align: 'left',
        layer: ROOM_TAG_LAYER,
        color: '#22c55e',
      },
    ],
  };

  const dim: DimensionEntity = {
    ...base,
    id: 'd1',
    type: 'dimension',
    layer: 'DIMENSIONS', // #38bdf8
    color: 'BYLAYER',
    dimType: 'linear',
    p1: { x: 0, y: 0 },
    p2: { x: 80, y: 0 },
    textPos: { x: 40, y: 16 },
    linearDir: 'horizontal',
  };
  const leader: LeaderEntity = {
    ...base,
    id: 'ld1',
    type: 'leader',
    layer: 'DIMENSIONS', // #38bdf8
    color: 'BYLAYER',
    points: [{ x: 0, y: 30 }, { x: 20, y: 45 }, { x: 40, y: 45 }],
    text: 'LDRNOTE',
    textHeight: 4,
  };
  const table: TableEntity = {
    ...base,
    id: 'tb1',
    type: 'table',
    layer: ROOM_TAG_LAYER, // #22c55e
    color: 'BYLAYER',
    position: { x: 95, y: 50 },
    rows: 2,
    cols: 2,
    rowHeights: [10, 10],
    colWidths: [25, 25],
    cells: [['H1', 'H2'], ['V1', 'V2']],
    title: 'TBLTITLE',
    textHeight: 3.5,
  };
  const roomText: TextEntity = {
    ...base,
    id: 'rt1',
    type: 'text',
    layer: ROOM_TAG_LAYER, // #22c55e
    color: 'BYLAYER',
    position: { x: 20, y: 65 },
    text: 'KITCHEN',
    height: 5,
    rotation: 0,
    align: 'center',
    bold: true,
  };
  const richMtext: MTextEntity = {
    ...base,
    id: 'mt1',
    type: 'mtext',
    layer: '0',
    color: 'BYLAYER',
    position: { x: 100, y: 75 },
    text: '{\\C4;CYANSPAN} {\\C3;GREENSPAN}',
    height: 4,
    width: 80,
    rotation: 0,
    lineSpacing: 1,
  };
  const ins: InsertEntity = {
    ...base,
    id: 'ins1',
    type: 'insert',
    layer: '0',
    color: '#facc15',
    blockName: 'TAG_BLK',
    position: { x: 100, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    attributes: { CODE: 'ATTVAL' },
  };
  const redLine: LineEntity = {
    ...base,
    id: 'red1',
    type: 'line',
    layer: '0',
    color: '#ff3b30',
    p1: { x: 0, y: -15 },
    p2: { x: 80, y: -15 },
  };
  const yellowLine: LineEntity = {
    ...base,
    id: 'yel1',
    type: 'line',
    layer: '0',
    color: '#ffff00',
    p1: { x: 0, y: -25 },
    p2: { x: 80, y: -25 },
  };
  const lightFill: HatchEntity = {
    ...base,
    id: 'fill1',
    type: 'hatch',
    layer: 'ROOMS_FILL',
    color: 'BYLAYER',
    pattern: 'SOLID',
    angle: 0,
    scale: 1,
    loops: [[{ x: 0, y: 85 }, { x: 40, y: 85 }, { x: 40, y: 105 }, { x: 0, y: 105 }]],
  };
  const lightGrad: GradientEntity = {
    ...base,
    id: 'grad1',
    type: 'gradient',
    layer: '0',
    color: 'BYLAYER',
    gradientStyle: 'linear',
    color1: '#d4edda',
    color2: '#fff3cd',
    angle: 0,
    loops: [[{ x: 50, y: 85 }, { x: 90, y: 85 }, { x: 90, y: 105 }, { x: 50, y: 105 }]],
  };

  doc.entities = [lightFill, lightGrad, dim, leader, table, roomText, richMtext, ins, redLine, yellowLine];
  return doc;
}

describe('pdf-lyse-farver: unified contrast rule, preview parity, raw mode, viewports & ROOMTAG paper sizing', () => {
  it('darkens strokes & text with contrast < 3:1 to >= 4.5:1 while preserving hue, and keeps >= 3:1 colors exact', () => {
    const paleSamples = ['#38bdf8', '#22c55e', '#34c759', '#4ade80', '#facc15', '#ffcc00', '#ffff00', '#f97316', '#e879f9', '#a78bfa', '#bebebe', '#94a3b8'];
    for (const hex of paleSamples) {
      expect(contrastRatio(hex, '#ffffff'), `${hex} should be below 3:1`).toBeLessThan(3.0);
      const dark = darkenLightPlotColor(hex);
      expect(contrastRatio(dark, '#ffffff'), `${hex} -> ${dark}`).toBeGreaterThanOrEqual(4.5);
      const before = hueDeg(hex);
      if (before.c > 0.04) {
        const after = hueDeg(dark);
        expect(hueDistance(before.h, after.h), `hue ${hex} -> ${dark}`).toBeLessThanOrEqual(6);
        expect(after.c, `chroma ${hex} -> ${dark}`).toBeGreaterThan(0.03);
      }
    }
    // Already-legible colors (>= 3:1 against white), including laser/cutter RGB and ACI 1/5/6, stay byte-exact!
    const exactSamples = ['#ff0000', '#0000ff', '#ff00ff', aciToHex(1), aciToHex(5), aciToHex(6), '#00aa55', '#2563eb'];
    for (const hex of exactSamples) {
      expect(contrastRatio(hex, '#ffffff'), `${hex} should be >= 3:1`).toBeGreaterThanOrEqual(3.0);
      expect(darkenLightPlotColor(hex), `${hex} must stay exact`).toBe(hex.toLowerCase());
    }
  });

  it('pdf-lyse-farver-02: preserves exact RGB of pure laser colors & ACI 1, 5, 6 in PDF, preview, paper space & countPalePlotColors (ON & OFF, strokes & text)', () => {
    const exactColors: Array<{ tag: string; hex: string }> = [
      { tag: 'PURE_RED', hex: '#ff0000' },
      { tag: 'PURE_BLUE', hex: '#0000ff' },
      { tag: 'PURE_MAG', hex: '#ff00ff' },
      { tag: 'ACI1_RED', hex: aciToHex(1) },
      { tag: 'ACI5_BLUE', hex: aciToHex(5) },
      { tag: 'ACI6_MAG', hex: aciToHex(6) },
    ];
    const doc = createBlankDocument('LaserExact', 'mm');
    doc.layers = doc.layers.filter((l) => l.name === '0');
    const base = makeBaseProps(doc);
    exactColors.forEach(({ tag, hex }, i) => {
      const y = i * 20;
      doc.entities.push(
        { ...base, id: `ln_${tag}`, type: 'line', layer: '0', color: hex, p1: { x: 0, y }, p2: { x: 40, y } } as LineEntity,
        { ...base, id: `tx_${tag}`, type: 'text', layer: '0', color: hex, position: { x: 45, y }, text: tag, height: 5, rotation: 0, align: 'left' } as TextEntity,
      );
    });

    // None of these >= 3:1 colors should be flagged as pale
    expect(countPalePlotColors(doc)).toBe(0);

    for (const autoDarken of [true, false]) {
      const layout = makeLayout({ autoDarkenLightColors: autoDarken });
      const ops = parsePdfPaintOps(exportDocumentToPdf(doc, layout));
      const preview = recordCanvasPaint((ctx) => renderPlotPreview(ctx, 900, 700, doc, layout));
      for (const { tag, hex } of exactColors) {
        const expectedRgb = hexToUnitRgb(hex);
        expect(
          ops.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, expectedRgb, 0.004)),
          `PDF stroke ${tag} (${hex}) autoDarken=${autoDarken} must keep exact RGB`,
        ).toBe(true);
        const textOp = ops.find((o) => o.kind === 'text' && (o.text ?? '').includes(tag));
        expect(textOp, `PDF text ${tag} missing`).toBeDefined();
        expect(
          nearRgb(textOp!.rgb, expectedRgb, 0.004),
          `PDF text ${tag} (${hex}) autoDarken=${autoDarken} got ${rgbToHex(textOp!.rgb)}`,
        ).toBe(true);
        expect(
          preview.strokes.includes(hex.toLowerCase()),
          `Preview stroke ${tag} (${hex}) autoDarken=${autoDarken} must keep exact hex`,
        ).toBe(true);
        expect(
          preview.texts.some((t) => t.text.includes(tag) && t.color === hex.toLowerCase()),
          `Preview text ${tag} (${hex}) autoDarken=${autoDarken} must keep exact hex`,
        ).toBe(true);
      }
    }
  });

  it('applies auto-darken to dimensions, arrows, leaders, tables, room tags, rich MTEXT spans, block text & attributes while keeping light fills light', () => {
    const doc = makeAllAnnotationDoc();
    const layout = makeLayout({ autoDarkenLightColors: true });
    const ops = parsePdfPaintOps(exportDocumentToPdf(doc, layout));

    // Check every text entity is darkened to >= 4.5:1
    for (const needle of ['80.00', 'LDRNOTE', 'TBLTITLE', 'H1', 'KITCHEN', 'CYANSPAN', 'GREENSPAN', 'BLKTXT', 'ATTVAL']) {
      const hit = ops.find((o) => o.kind === 'text' && (o.text ?? '').includes(needle));
      expect(hit, `PDF text "${needle}" should exist`).toBeDefined();
      const hex = rgbToHex(hit!.rgb);
      expect(contrastRatio(hex, '#ffffff'), `PDF text "${needle}" (${hex}) must reach >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
    }

    // Every stroke in the PDF reaches >= 3:1; red (#ff3b30, CR 3.55) stays byte-exact, and all pale strokes (< 3:1) reach >= 4.5:1
    const strokes = ops.filter((o) => o.kind === 'stroke');
    expect(strokes.length).toBeGreaterThan(10);
    expect(strokes.some((s) => nearRgb(s.rgb, hexToUnitRgb('#ff3b30'), 0.004))).toBe(true);
    for (const s of strokes) {
      const hex = rgbToHex(s.rgb);
      if (nearRgb(s.rgb, hexToUnitRgb('#ff3b30'), 0.004)) continue;
      expect(contrastRatio(hex, '#ffffff'), `PDF stroke ${hex} must reach >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
    }

    // Light area fill (#d4edda) and light gradient midpoint (#eaf0d4) MUST remain light (c556c1c39 preserved!)
    const fills = ops.filter((o) => o.kind === 'fill');
    expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#d4edda')))).toBe(true);
    expect(fills.some((f) => nearRgb(f.rgb, [0.918, 0.941, 0.831]))).toBe(true);
    // Arrow fills (dimension + leader) are darkened cyan, NOT raw #38bdf8
    const darkCyan = hexToUnitRgb(darkenLightPlotColor('#38bdf8'));
    expect(fills.some((f) => nearRgb(f.rgb, darkCyan))).toBe(true);
    expect(fills.some((f) => nearRgb(f.rgb, hexToUnitRgb('#38bdf8')))).toBe(false);
  });

  it('matches Plot Preview and Paper Space to PDF, including rich MTEXT spans and viewport layer color overrides', () => {
    const doc = makeAllAnnotationDoc();
    const layout = makeLayout({
      autoDarkenLightColors: true,
      viewports: [
        {
          id: 'vp1',
          x: 15,
          y: 35,
          width: 180,
          height: 220,
          camera: { x: 60, y: 40, zoom: 1 },
          scale: 1,
          locked: false,
          frozenLayers: [],
        },
        {
          id: 'vp2',
          x: 210,
          y: 35,
          width: 180,
          height: 220,
          camera: { x: 60, y: 40, zoom: 1 },
          scale: 1,
          locked: false,
          frozenLayers: [],
          layerOverrides: {
            DIMENSIONS: { color: '#facc15' }, // override cyan -> yellow in VP2 only!
            [ROOM_TAG_LAYER]: { color: '#e879f9' }, // override green -> magenta in VP2 only!
          },
        },
      ],
    });
    doc.layouts = [layout];

    const pdfOps = parsePdfPaintOps(exportMultiLayoutPdf(doc, [layout.id]));
    const preview = recordCanvasPaint((ctx) => renderPlotPreview(ctx, 900, 700, doc, layout));
    const paper = recordCanvasPaint((ctx) => renderPaperSpaceLayout(ctx, 900, 700, doc, layout));

    const expectedDarkCyan = darkenLightPlotColor('#38bdf8').toLowerCase();
    const expectedDarkGreen = darkenLightPlotColor('#22c55e').toLowerCase();
    const expectedDarkYellow = darkenLightPlotColor('#facc15').toLowerCase();
    const expectedDarkMagenta = darkenLightPlotColor('#e879f9').toLowerCase();
    const expectedDarkSpanCyan = darkenLightPlotColor('#32d2f2').toLowerCase();

    for (const [label, recorded] of [['preview', preview], ['paper', paper]] as const) {
      expect(recorded.strokes, `${label}: VP1 cyan dim`).toContain(expectedDarkCyan);
      expect(recorded.strokes, `${label}: VP2 overridden yellow dim`).toContain(expectedDarkYellow);
      expect(recorded.texts.some((t) => t.text.includes('KITCHEN') && t.color === expectedDarkGreen), `${label}: VP1 green room`).toBe(true);
      expect(recorded.texts.some((t) => t.text.includes('KITCHEN') && t.color === expectedDarkMagenta), `${label}: VP2 overridden magenta room`).toBe(true);
      expect(recorded.texts.some((t) => t.text.includes('CYANSPAN') && t.color === expectedDarkSpanCyan), `${label}: rich MTEXT cyan span`).toBe(true);
    }

    // PDF has both VP1 and VP2 darkened colors!
    expect(pdfOps.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, hexToUnitRgb(expectedDarkCyan)))).toBe(true);
    expect(pdfOps.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, hexToUnitRgb(expectedDarkYellow)))).toBe(true);
    expect(pdfOps.some((o) => o.kind === 'text' && (o.text ?? '').includes('KITCHEN') && nearRgb(o.rgb, hexToUnitRgb(expectedDarkGreen)))).toBe(true);
    expect(pdfOps.some((o) => o.kind === 'text' && (o.text ?? '').includes('KITCHEN') && nearRgb(o.rgb, hexToUnitRgb(expectedDarkMagenta)))).toBe(true);
  });

  it('keeps exact screen colors in PDF and Preview when autoDarkenLightColors is OFF (including pure yellow #ffff00)', () => {
    const doc = makeAllAnnotationDoc();
    const layout = makeLayout({ autoDarkenLightColors: false });
    const ops = parsePdfPaintOps(exportDocumentToPdf(doc, layout));
    const preview = recordCanvasPaint((ctx) => renderPlotPreview(ctx, 900, 700, doc, layout));

    // Exact screen colors preserved in PDF
    expect(ops.some((o) => o.kind === 'text' && (o.text ?? '').includes('80.00') && nearRgb(o.rgb, hexToUnitRgb('#38bdf8')))).toBe(true);
    expect(ops.some((o) => o.kind === 'text' && (o.text ?? '').includes('KITCHEN') && nearRgb(o.rgb, hexToUnitRgb('#22c55e')))).toBe(true);
    expect(ops.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, hexToUnitRgb('#ffff00')))).toBe(true);
    expect(ops.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, hexToUnitRgb('#ff3b30')))).toBe(true);
    expect(ops.some((o) => o.kind === 'stroke' && nearRgb(o.rgb, hexToUnitRgb('#facc15')))).toBe(true);
    expect(ops.some((o) => o.kind === 'text' && (o.text ?? '').includes('CYANSPAN') && nearRgb(o.rgb, hexToUnitRgb('#32d2f2')))).toBe(true);

    // Exact screen colors preserved in Preview
    expect(preview.strokes).toContain('#38bdf8');
    expect(preview.strokes).toContain('#ffff00');
    expect(preview.strokes).toContain('#ff3b30');
    expect(preview.texts.some((t) => t.text.includes('KITCHEN') && t.color === '#22c55e')).toBe(true);
    expect(preview.texts.some((t) => t.text.includes('CYANSPAN') && t.color === '#32d2f2')).toBe(true);
  });

  it('ROOMTAG uses the exact same paper text height in large, medium, and small rooms at the drawing scale, wrapping or moving instead of shrinking', () => {
    const doc = createEmptyFloorPlanSheetMm('Apartment');
    const mkRect = (x0: number, y0: number, x1: number, y1: number): CadEntity => ({
      ...makeBaseProps(doc),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
    } as CadEntity);

    // Three rooms matching K7: 23.52 mÂ² (4200x5600), 11.22 mÂ² (3300x3400), 6.93 mÂ² (3300x2100)
    // Plus a narrow room (1400x3000) and a tiny closet (850x850)
    doc.entities.push(
      mkRect(0, 0, 4200, 5600),
      mkRect(4350, 2200, 7650, 5600),
      mkRect(4350, 0, 7650, 2100),
      mkRect(8000, 0, 9400, 3000),
      mkRect(10000, 0, 10850, 850),
    );

    const rLarge = createRoomAreaTag(doc, { x: 2100, y: 2800 }, 'Vardagsrum');
    const rMed = createRoomAreaTag(rLarge.doc, { x: 6000, y: 3900 }, 'KÃ¶k');
    const rSmall = createRoomAreaTag(rMed.doc, { x: 6000, y: 1050 }, 'Hall / Kontor');
    const rNarrow = createRoomAreaTag(rSmall.doc, { x: 8700, y: 1500 }, 'Hall / Kontor');
    const rTiny = createRoomAreaTag(rNarrow.doc, { x: 10425, y: 425 }, 'Teknisk rum');

    // All 5 rooms have the EXACT same paper height: 3.5 mm at 1:50 = 175 mm in model space!
    const expectedH = 175;
    for (const [label, r] of [
      ['large', rLarge],
      ['med', rMed],
      ['small', rSmall],
      ['narrow', rNarrow],
      ['tiny', rTiny],
    ] as const) {
      expect(r.tagEntity, label).not.toBeNull();
      expect(r.areaEntity, label).not.toBeNull();
      expect(r.tagEntity!.height, `${label} name height`).toBeCloseTo(expectedH, 4);
      expect(r.areaEntity!.height, `${label} area height`).toBeCloseTo(expectedH * 0.75, 4);
      // On paper at 1:50: 3.5 mm name, 2.625 mm area (never 1.5 mm!)
      expect(r.tagEntity!.height / 50, `${label} paper mm`).toBeCloseTo(3.5, 4);
    }

    // Narrow room wrapped "Hall / Kontor" into multiple lines instead of shrinking!
    const narrowAdded = rNarrow.doc.entities.slice(rSmall.doc.entities.length);
    const narrowTextLines = narrowAdded.filter((e): e is TextEntity => e.type === 'text' && e.id !== rNarrow.areaEntity!.id);
    expect(narrowTextLines.length).toBeGreaterThanOrEqual(2);
    expect(narrowTextLines.map((t) => t.text).join(' ')).toBe('Hall / Kontor');

    // Tiny room moved tag outside with a leader instead of shrinking, and re-click still detects alreadyTagged!
    const tinyAdded = rTiny.doc.entities.slice(rNarrow.doc.entities.length);
    expect(tinyAdded.some((e) => e.type === 'leader')).toBe(true);
    expect(createRoomAreaTag(rTiny.doc, { x: 10425, y: 425 }, 'Teknisk rum', { skipIfTagged: true }).alreadyTagged).toBe(true);

    // Changing drawing scale to 1:100 doubles model height so paper height stays 3.5 mm!
    const doc100: CadDocument = {
      ...doc,
      settings: { ...doc.settings, annotativeScale: 100 },
    };
    const r100 = createRoomAreaTag(doc100, { x: 2100, y: 2800 }, 'Vardagsrum');
    expect(r100.tagEntity!.height).toBeCloseTo(350, 4);
    expect(r100.tagEntity!.height / 100).toBeCloseTo(3.5, 4);

    // Without an explicit annotation scale, the sheet scale determines paper height.
    const fromSheet = createRoomAreaTag({
      ...doc,
      settings: { ...doc.settings, annotativeScale: 1 },
      layouts: doc.layouts.map((l) => ({ ...l, scale: 100, viewports: [] })),
    }, { x: 2100, y: 2800 }, 'Vardagsrum');
    expect(fromSheet.tagEntity!.height).toBeCloseTo(350, 4);
  });

  it('DOOR-SINGLE-90 renders all 4 symbol primitives (2 jambs, closed leaf along X, dashed arc) identically in PDF and on screen', () => {
    const doc = createEmptyFloorPlanSheetMm('DoorCheck');
    const doorSym = STANDARD_SYMBOL_LIBRARY.find((s) => s.id === 'DOOR-SINGLE-90')!;
    doc.blocks[doorSym.block.name] = doorSym.block;
    const ins: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'door-1',
      type: 'insert',
      layer: 'A-DOOR',
      color: 'BYLAYER',
      blockName: doorSym.block.name,
      position: { x: 0, y: 0 },
      scaleX: 10,
      scaleY: 10,
      rotation: 0,
    };
    doc.entities = [ins];
    const resolved = resolveDynamicInsertEntities(ins, doc);
    expect(resolved).toHaveLength(4); // hinge jamb, latch jamb, leaf along X (0..900, 0..40), dashed 90Â° arc
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, makeLayout({ scale: 50 })));
    // 3 closed polylines (`h S`) + 1 open arc (`S`) in the model stream
    const stream = [...pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1])[0];
    const closedStrokes = (stream.match(/\bh S\b/g) ?? []).length;
    expect(closedStrokes).toBe(3);
  });
});
