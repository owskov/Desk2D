import { describe, expect, it } from 'vitest';
import {
  buildSheetPlotColorContext,
  createBlankDocument,
  makeBaseProps,
  resolvePlotEntityColorAndWeight,
  resolvePlotGradientColor,
  toGrayscaleHex,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from '@core/index';
import { renderPlotPreview } from '../renderer/canvasRenderer';
import { exportMultiLayoutPdf, resolveCtbStyle } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { createSheetSetProject, publishSheetSetToPdf } from './sheetSetOps';
import { BATCH_PDF_DEFAULTS, buildBatchPdfExport } from './batchFileOps';

/**
 * plotstil-stb-graatone-01: the sheet prints with the plot style the drawing is set to.
 * 1) Named plot styles (STB): a layer or object without a chosen style prints with its own colour and lineweight,
 *    never through the colour table (CTB) that is switched off.
 * 2) A CTB pen marked grayscale prints gray, also when the pen keeps the object's colour.
 * Every check reads the colours and widths back out of the PDF itself, on every way a sheet is printed.
 */

const PT = 72 / 25.4;
const RED = '#ff0000';
const RED_GRAY = toGrayscaleHex(RED);

interface Ink {
  strokes: Array<{ color: string; widthMm: number }>;
  fills: string[];
  texts: string[];
}

function toHex(nums: number[]): string {
  return '#' + nums.slice(-3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

/** Stroke colour + width, fill colour and text colour of every painted path / string in all page streams. */
function pdfInk(bytes: Uint8Array): Ink {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).filter((s) => / (?:RG|rg|Tj|TJ|S|f)\b/.test(s));
  const out: Ink = { strokes: [], fills: [], texts: [] };
  for (const stream of streams) {
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let stroke = '#000000';
    let fill = '#000000';
    let lw = 1;
    let num: number[] = [];
    const stack: Array<[string, string, number]> = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
      if (t === 'RG') stroke = toHex(num);
      else if (t === 'rg') fill = toHex(num);
      else if (t === 'G') stroke = toHex([num[num.length - 1], num[num.length - 1], num[num.length - 1]]);
      else if (t === 'g') fill = toHex([num[num.length - 1], num[num.length - 1], num[num.length - 1]]);
      else if (t === 'w') lw = num[num.length - 1] ?? lw;
      else if (t === 'q') stack.push([stroke, fill, lw]);
      else if (t === 'Q') [stroke, fill, lw] = stack.pop() ?? [stroke, fill, lw];
      else if (t === 'S' || t === 's') out.strokes.push({ color: stroke, widthMm: lw / PT });
      else if (t === 'f' || t === 'f*' || t === 'F') out.fills.push(fill);
      else if (t === 'B' || t === 'B*' || t === 'b' || t === 'b*') {
        out.fills.push(fill);
        out.strokes.push({ color: stroke, widthMm: lw / PT });
      } else if (t === 'Tj' || t === 'TJ' || t === "'") out.texts.push(fill);
      num = [];
    }
  }
  return out;
}

/** Canvas calls of the PDF dialog's preview; a gradient counts as filled with a stop colour or its flat colour. */
function recordPreview(doc: CadDocument, layout: LayoutConfig): Ink & { strokePx: Array<{ color: string; width: number }> } {
  const W = 420;
  const H = 300;
  const rec = { strokes: [] as Ink['strokes'], fills: [] as string[], texts: [] as string[], strokePx: [] as Array<{ color: string; width: number }> };
  const state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<Record<string, unknown>> = [];
  const colorOf = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : 'pattern');
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ ...state }),
    restore: () => { const s = stack.pop(); if (s) Object.assign(state, s); },
    stroke: () => rec.strokePx.push({ color: colorOf(state.strokeStyle), width: Number(state.lineWidth) }),
    fill: () => rec.fills.push(colorOf(state.fillStyle)),
    fillText: () => rec.texts.push(colorOf(state.fillStyle)),
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 6 }),
    getLineDash: () => [],
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    createLinearGradient: () => ({ addColorStop: (_o: number, c: string) => rec.fills.push(`stop:${c.toLowerCase()}`) }),
    createRadialGradient: () => ({ addColorStop: (_o: number, c: string) => rec.fills.push(`stop:${c.toLowerCase()}`) }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout, null);
  return rec;
}

function sheet(extra: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'l1',
    name: 'Sheet 1',
    paperSize: 'A3',
    orientation: 'landscape',
    scale: 1,
    monochrome: false,
    showTitleBlock: false,
    title: 'Plot styles',
    author: '',
    drawingNumber: '',
    revision: '',
    autoDarkenLightColors: true,
    ...extra,
  };
}

type Kind = 'line' | 'hatch' | 'gradient' | 'text' | 'dimension' | 'blockByBlock' | 'blockByLayer' | 'xref';
const KINDS: Kind[] = ['line', 'hatch', 'gradient', 'text', 'dimension', 'blockByBlock', 'blockByLayer', 'xref'];

/** One red object (0.25 mm) of the given kind on layer 0 + a blue 0.25 mm reference line on its own layer. */
function drawing(kind: Kind): CadDocument {
  const doc = createBlankDocument('PlotStyles', 'mm');
  doc.settings.showLineweights = false;
  const layer0 = doc.layers.find((l) => l.name === '0')!;
  doc.layers.push({ ...layer0, name: 'RED', color: RED, lineweight: 0.25 });
  doc.layers.push({ ...layer0, name: 'REF', color: '#123456', lineweight: 0.25 });
  const b = makeBaseProps(doc);
  const red = { ...b, layer: '0', color: RED, lineweight: 0.25 };
  const sq = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 0, y: 40 }];
  const ref = { ...b, id: 'ref', layer: 'REF', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 200, y: 80 } } as CadEntity;
  const child: CadEntity[] = [
    kind === 'blockByBlock'
      ? ({ ...b, id: 'c1', layer: '0', color: 'BYBLOCK', lineweight: -2, type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity)
      : ({ ...b, id: 'c1', layer: 'RED', color: 'BYLAYER', lineweight: -1, type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity),
  ];
  let ent: CadEntity;
  switch (kind) {
    case 'line':
      ent = { ...red, id: 'e', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } } as CadEntity;
      break;
    case 'hatch':
      ent = { ...red, id: 'e', type: 'hatch', loops: [sq], pattern: 'SOLID', scale: 1, angle: 0 } as CadEntity;
      break;
    case 'gradient':
      ent = { ...red, id: 'e', type: 'gradient', gradientStyle: 'linear', color1: RED, color2: RED, angle: 0, loops: [sq] } as CadEntity;
      break;
    case 'text':
      ent = { ...red, id: 'e', type: 'text', position: { x: 0, y: 0 }, text: 'PUMP', height: 10, rotation: 0, align: 'left' } as CadEntity;
      break;
    case 'dimension':
      ent = { ...red, id: 'e', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 160, y: 0 }, textPos: { x: 80, y: -12 } } as CadEntity;
      break;
    case 'blockByBlock':
    case 'blockByLayer':
      doc.blocks.PART = { name: 'PART', basePoint: { x: 0, y: 0 }, entities: child };
      ent = { ...red, id: 'e', type: 'insert', blockName: 'PART', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity;
      break;
    case 'xref':
      ent = { ...red, id: 'e', type: 'xref', name: 'PART', path: 'part.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, loaded: true, entities: child } as unknown as CadEntity;
      break;
  }
  doc.entities = [ent!, ref];
  return doc;
}

/** STB on: layer WALLS has the named style; layer 0 has none. The CTB pens are off and must not be used. */
function stbDrawing(kind: Kind): CadDocument {
  const doc = drawing(kind);
  const layer0 = doc.layers.find((l) => l.name === '0')!;
  doc.layers.push({ ...layer0, name: 'WALLS', color: '#00aa00', lineweight: 0.25, plotStyleName: 'Heavy' });
  doc.entities.push({ ...makeBaseProps(doc), id: 'wall', layer: 'WALLS', type: 'line', p1: { x: 0, y: 120 }, p2: { x: 200, y: 120 } } as CadEntity);
  doc.plotStyleMode = 'stb';
  doc.stbTable = [{ name: 'Heavy', outputColor: '#0000ff', lineweightMm: 0.5, screening: 100 }];
  doc.ctbTable = [
    { sourceColor: RED, outputColor: '#ff00ff', lineweightMm: 0.7, screening: 100 },
    { sourceColor: '#123456', outputColor: '#ff00ff', lineweightMm: 0.7, screening: 100 },
  ];
  return doc;
}

/** CTB on, one pen for red that keeps the object's colour, sets 0.35 mm and is marked grayscale. */
function grayPenDrawing(kind: Kind, penOut = 'OBJECT'): CadDocument {
  const doc = drawing(kind);
  doc.plotStyleMode = 'ctb';
  doc.ctbTable = [{ sourceColor: RED, outputColor: penOut, lineweightMm: 0.35, screening: 100, grayscale: true }];
  return doc;
}

type Path = 'plot' | 'publish' | 'sheetSet' | 'tiled' | 'batch';
const PATHS: Path[] = ['plot', 'publish', 'sheetSet', 'tiled', 'batch'];

function printed(path: Path, source: CadDocument, layout: LayoutConfig): Uint8Array {
  const doc: CadDocument = { ...source, layouts: [layout] };
  switch (path) {
    case 'plot':
      return exportDocumentToPdf(doc, layout);
    case 'publish':
      return exportMultiLayoutPdf(doc, [layout.id]);
    case 'sheetSet':
      return publishSheetSetToPdf(createSheetSetProject('Set', [{ fileName: 'plotstyles.dxf', doc }]));
    case 'tiled':
      return exportDocumentToPdf(doc, { ...layout, tiledPrint: true, tileScale: 1, paperSize: 'A3' });
    case 'batch':
      return buildBatchPdfExport([{ doc }], 'merged', { ...BATCH_PDF_DEFAULTS, monochrome: Boolean(layout.monochrome), useDocLayoutSettings: true }).bytes;
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
const isGray = (hex: string) => hex.slice(1, 3) === hex.slice(3, 5) && hex.slice(3, 5) === hex.slice(5, 7);

/** What the red object paints, in the PDF: strokes at the object's width, fills and text. */
function redInk(ink: Ink, kind: Kind, color: string, widthMm: number): void {
  if (kind === 'hatch' || kind === 'gradient') {
    expect(ink.fills, `${kind} fill`).toContain(color);
  } else if (kind === 'text') {
    expect(ink.texts, 'text colour').toContain(color);
  } else {
    expect(ink.strokes.some((s) => s.color === color && near(s.widthMm, widthMm)), `${kind} stroke ${color} @ ${widthMm} mm in ${JSON.stringify(ink.strokes.slice(0, 12))}`).toBe(true);
  }
}

describe('plotstil-stb-graatone-01 · 1) STB: no named style prints with the object\'s own colour and lineweight', () => {
  for (const path of PATHS) {
    for (const kind of KINDS) {
      it(`${path} · ${kind}`, () => {
        const ink = pdfInk(printed(path, stbDrawing(kind), sheet()));
        // The inactive CTB (magenta, 0.70 mm) is never used.
        expect(ink.strokes.filter((s) => s.color === '#ff00ff' || near(s.widthMm, 0.7))).toEqual([]);
        expect(ink.fills).not.toContain('#ff00ff');
        expect(ink.texts).not.toContain('#ff00ff');
        redInk(ink, kind, RED, 0.25);
        // Exactly what the same drawing prints without any plot style.
        const plain = pdfInk(printed(path, drawing(kind), sheet()));
        const redOf = (i: Ink) => [i.strokes.filter((s) => s.color === RED), i.fills.filter((c) => c === RED), i.texts.filter((c) => c === RED)];
        expect(redOf(ink)).toEqual(redOf(plain));
        // The reference line (no style) keeps its colour and 0.25 mm; the layer with the named style still prints by it.
        expect(ink.strokes.some((s) => s.color === '#123456' && near(s.widthMm, 0.25))).toBe(true);
        expect(ink.strokes.some((s) => s.color === '#0000ff' && near(s.widthMm, 0.5))).toBe(true);
      });
    }
  }

  it('STB on with an empty style table does not fall back to the CTB either', () => {
    const doc = stbDrawing('line');
    doc.stbTable = [];
    const ink = pdfInk(exportDocumentToPdf({ ...doc, layouts: [sheet()] }, sheet()));
    expect(ink.strokes.some((s) => s.color === RED && near(s.widthMm, 0.25))).toBe(true);
    expect(ink.strokes.filter((s) => s.color === '#ff00ff' || near(s.widthMm, 0.7))).toEqual([]);
  });

  it('Monochrome and Grayscale sheets with STB: unstyled objects print by the sheet rule, not by the CTB', () => {
    for (const kind of KINDS) {
      const mono = pdfInk(exportDocumentToPdf({ ...stbDrawing(kind), layouts: [sheet({ monochrome: true })] }, sheet({ monochrome: true })));
      expect(mono.strokes.filter((s) => near(s.widthMm, 0.7))).toEqual([]);
      if (kind === 'hatch' || kind === 'gradient') redInk(mono, kind, RED_GRAY, 0.25);
      else redInk(mono, kind, '#000000', 0.25);
      const grayLayout = sheet({ plotStyleName: 'grayscale.ctb' });
      const gray = pdfInk(exportDocumentToPdf({ ...stbDrawing(kind), layouts: [grayLayout] }, grayLayout));
      expect(gray.strokes.filter((s) => near(s.widthMm, 0.7))).toEqual([]);
      redInk(gray, kind, RED_GRAY, 0.25);
    }
  });

  it('Preview shows the same as the PDF: own colour, same width as the unstyled reference line', () => {
    for (const kind of KINDS) {
      const doc = stbDrawing(kind);
      const pv = recordPreview({ ...doc, layouts: [sheet()] }, sheet());
      expect(pv.strokePx.filter((s) => s.color === '#ff00ff')).toEqual([]);
      expect(pv.fills.filter((c) => c.includes('#ff00ff'))).toEqual([]);
      expect(pv.texts).not.toContain('#ff00ff');
      const refW = pv.strokePx.find((s) => s.color === '#123456')?.width;
      expect(refW, `${kind} reference`).toBeDefined();
      if (kind === 'hatch') expect(pv.fills).toContain(RED);
      else if (kind === 'gradient') expect(pv.fills.some((f) => f === RED || f === `stop:${RED}`), `${kind} ${JSON.stringify(pv.fills)}`).toBe(true);
      else if (kind === 'text') expect(pv.texts).toContain(RED);
      else expect(pv.strokePx.some((s) => s.color === RED), `${kind} preview ${JSON.stringify(pv.strokePx)}`).toBe(true);
      // Exactly as the same drawing without any plot style: same red strokes at the same widths.
      const plain = recordPreview({ ...drawing(kind), layouts: [sheet()] }, sheet());
      const redOf = (r: typeof pv) => [r.strokePx.filter((s) => s.color === RED), r.fills.filter((c) => c.endsWith(RED)), r.texts.filter((c) => c === RED)];
      expect(redOf(pv), kind).toEqual(redOf(plain));
      expect(pv.strokePx.find((s) => s.color === '#123456')?.width).toBe(plain.strokePx.find((s) => s.color === '#123456')?.width);
    }
  });

  it('the shared resolver gives the object colour for unstyled objects and gradients under STB', () => {
    const doc = stbDrawing('gradient');
    const ctx = buildSheetPlotColorContext(doc, sheet());
    expect(ctx.ctb).toBeUndefined();
    expect(resolvePlotEntityColorAndWeight(doc.entities[0], doc, ctx, RED, 0.25)).toEqual({ color: RED, lineweight: 0.25 });
    expect(resolvePlotGradientColor(doc.entities[0], doc, ctx, RED)).toBe(RED);
  });
});

describe('plotstil-stb-graatone-01 · 2) a CTB pen marked grayscale prints gray', () => {
  for (const path of PATHS) {
    for (const kind of KINDS) {
      it(`${path} · ${kind}`, () => {
        const ink = pdfInk(printed(path, grayPenDrawing(kind), sheet()));
        expect(ink.strokes.filter((s) => s.color === RED)).toEqual([]);
        expect(ink.fills).not.toContain(RED);
        expect(ink.texts).not.toContain(RED);
        redInk(ink, kind, RED_GRAY, kind === 'hatch' || kind === 'gradient' || kind === 'text' ? 0 : 0.35);
        // Colours without the pen are left alone.
        expect(ink.strokes.some((s) => s.color === '#123456' && near(s.widthMm, 0.25))).toBe(true);
      });
    }
  }

  it('a grayscale pen with its own output colour prints that colour in gray', () => {
    const doc = grayPenDrawing('line', '#0000ff');
    const ink = pdfInk(exportDocumentToPdf({ ...doc, layouts: [sheet()] }, sheet()));
    expect(ink.strokes.some((s) => s.color === toGrayscaleHex('#0000ff') && near(s.widthMm, 0.35))).toBe(true);
    expect(ink.strokes.filter((s) => s.color === '#0000ff')).toEqual([]);
  });

  it('with Monochrome or Grayscale for the whole sheet the gray pen stays black / gray', () => {
    for (const kind of KINDS) {
      const monoLayout = sheet({ monochrome: true });
      const mono = pdfInk(exportDocumentToPdf({ ...grayPenDrawing(kind), layouts: [monoLayout] }, monoLayout));
      if (kind === 'hatch' || kind === 'gradient') redInk(mono, kind, RED_GRAY, 0);
      else redInk(mono, kind, '#000000', 0.35);
      const grayLayout = sheet({ plotStyleName: 'grayscale.ctb' });
      const gray = pdfInk(exportDocumentToPdf({ ...grayPenDrawing(kind), layouts: [grayLayout] }, grayLayout));
      redInk(gray, kind, RED_GRAY, 0.35);
    }
  });

  it('Preview shows the gray pen like the PDF', () => {
    for (const kind of KINDS) {
      const pv = recordPreview({ ...grayPenDrawing(kind), layouts: [sheet()] }, sheet());
      expect(pv.strokePx.filter((s) => s.color === RED), kind).toEqual([]);
      expect(pv.fills.filter((c) => c.endsWith(RED)), kind).toEqual([]);
      expect(pv.texts, kind).not.toContain(RED);
      if (kind === 'hatch') expect(pv.fills).toContain(RED_GRAY);
      else if (kind === 'gradient') expect(pv.fills.some((f) => f === RED_GRAY || f === `stop:${RED_GRAY}`), `${kind} ${JSON.stringify(pv.fills)}`).toBe(true);
      else if (kind === 'text') expect(pv.texts).toContain(RED_GRAY);
      else expect(pv.strokePx.some((s) => s.color === RED_GRAY), `${kind} ${JSON.stringify(pv.strokePx)}`).toBe(true);
    }
  });

  it('resolveCtbStyle follows the pen grayscale flag (and monochrome still wins)', () => {
    const table = [{ sourceColor: RED, outputColor: 'OBJECT', lineweightMm: 0.35, screening: 100, grayscale: true }];
    expect(resolveCtbStyle(RED, 0.25, table)).toEqual({ color: RED_GRAY, lineweight: 0.35 });
    expect(resolveCtbStyle(RED, 0.25, table, true)).toEqual({ color: '#000000', lineweight: 0.35 });
    expect(resolveCtbStyle(RED, 0.25, [{ ...table[0], grayscale: false }])).toEqual({ color: RED, lineweight: 0.35 });
  });

  it('isGray sanity', () => {
    expect(isGray(RED_GRAY)).toBe(true);
  });
});
