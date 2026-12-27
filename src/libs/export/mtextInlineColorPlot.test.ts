import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  createBlankDocument,
  makeBaseProps,
  toGrayscaleHex,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PlotStyleEntry,
} from '@core/index';
import { renderPlotPreview, type PlotPreviewTileGrid } from '../renderer/canvasRenderer';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { createSheetSetProject, publishSheetSetToPdf } from './sheetSetOps';
import { BATCH_PDF_DEFAULTS, buildBatchPdfExport } from './batchFileOps';

/**
 * mtext-farver-udskrift-01: a coloured run inside MTEXT ({\C1;…}, {\c…;…}) prints through the same plot rules as an
 * ordinary object of that colour: the CTB pen's output colour, its grayscale flag and its screening, the sheet's
 * Grayscale and Monochrome. With named plot styles (STB) the run keeps its own colour unless the text's style says
 * otherwise. Every check reads the colours back out of the PDF itself, on every way a sheet is printed.
 */

const RUN_ACI = 1;
const RUN_ACI_HEX = aciToHex(RUN_ACI);
/** `\c255;` is BGR 0x0000ff = pure red. */
const RUN_TRUE_HEX = '#ff0000';
const BLUE = '#3b82f6';

interface Ink {
  strokes: string[];
  texts: string[];
}

function toHex(nums: number[]): string {
  return '#' + nums.slice(-3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

/** Stroke colour of every painted path and fill colour of every string, in all page streams. */
function pdfInk(bytes: Uint8Array): Ink {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).filter((s) => / (?:RG|rg|Tj|TJ|S|f)\b/.test(s));
  const out: Ink = { strokes: [], texts: [] };
  for (const stream of streams) {
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let stroke = '#000000';
    let fill = '#000000';
    let num: number[] = [];
    const stack: Array<[string, string]> = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
      if (t === 'RG') stroke = toHex(num);
      else if (t === 'rg') fill = toHex(num);
      else if (t === 'G') stroke = toHex([num[num.length - 1], num[num.length - 1], num[num.length - 1]]);
      else if (t === 'g') fill = toHex([num[num.length - 1], num[num.length - 1], num[num.length - 1]]);
      else if (t === 'q') stack.push([stroke, fill]);
      else if (t === 'Q') [stroke, fill] = stack.pop() ?? [stroke, fill];
      else if (t === 'S' || t === 's') out.strokes.push(stroke);
      else if (t === 'Tj' || t === 'TJ' || t === "'") out.texts.push(fill);
      num = [];
    }
  }
  return out;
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
    title: 'MTEXT colours',
    author: '',
    drawingNumber: '',
    revision: '',
    autoDarkenLightColors: true,
    ...extra,
  };
}

/** How the coloured run gets its colour, and what the MTEXT around it is. */
type Variant = 'aci' | 'trueColor' | 'onByLayerText' | 'inByBlockText';
const VARIANTS: Variant[] = ['aci', 'trueColor', 'onByLayerText', 'inByBlockText'];

const runHex = (v: Variant) => (v === 'trueColor' ? RUN_TRUE_HEX : RUN_ACI_HEX);

/**
 * A blue MTEXT with one coloured run, and a reference line of the run's colour: an ordinary object that shows how the
 * colour prints. Layer NOTES (blue) carries the text; layer REF the reference line.
 */
function drawing(variant: Variant): CadDocument {
  const doc = createBlankDocument('MtextColours', 'mm');
  doc.settings.showLineweights = false;
  const layer0 = doc.layers.find((l) => l.name === '0')!;
  doc.layers.push({ ...layer0, name: 'NOTES', color: BLUE, colorAci: 5, lineweight: 0.25 });
  doc.layers.push({ ...layer0, name: 'REF', color: '#123456', lineweight: 0.25 });
  const b = makeBaseProps(doc);
  const run = variant === 'trueColor' ? '{\\c255;RUN}' : `{\\C${RUN_ACI};RUN}`;
  const mtext = (extra: Partial<CadEntity>) =>
    ({ ...b, id: 'm', layer: 'NOTES', color: BLUE, colorAci: 5, type: 'mtext', position: { x: 0, y: 40 }, text: `${run} BASE`, height: 5, width: 120, rotation: 0, lineSpacing: 1, ...extra }) as CadEntity;
  const ref = {
    ...b,
    id: 'ref',
    layer: 'REF',
    color: runHex(variant),
    ...(variant === 'trueColor' ? { colorTrueColor: true } : { colorAci: RUN_ACI }),
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: 200, y: 0 },
  } as CadEntity;
  let text: CadEntity;
  switch (variant) {
    case 'aci':
    case 'trueColor':
      text = mtext({});
      break;
    case 'onByLayerText':
      text = mtext({ color: 'BYLAYER', colorAci: undefined });
      break;
    case 'inByBlockText':
      doc.blocks.NOTE = { name: 'NOTE', basePoint: { x: 0, y: 0 }, entities: [mtext({ layer: '0', color: 'BYBLOCK', colorAci: undefined, position: { x: 0, y: 0 } })] };
      text = { ...b, id: 'm', layer: 'NOTES', color: BLUE, colorAci: 5, type: 'insert', blockName: 'NOTE', position: { x: 0, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity;
      break;
  }
  doc.entities = [text!, ref];
  return doc;
}

function withCtb(doc: CadDocument, pen: Omit<PlotStyleEntry, 'sourceColor'>, source: string): CadDocument {
  return { ...doc, plotStyleMode: 'ctb', ctbTable: [{ sourceColor: source, ...pen }] };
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
      return publishSheetSetToPdf(createSheetSetProject('Set', [{ fileName: 'mtext.dxf', doc }]));
    case 'tiled':
      return exportDocumentToPdf(doc, { ...layout, tiledPrint: true, tileScale: 1, paperSize: 'A3' });
    case 'batch':
      return buildBatchPdfExport([{ doc }], 'merged', { ...BATCH_PDF_DEFAULTS, monochrome: Boolean(layout.monochrome), useDocLayoutSettings: true }).bytes;
  }
}

/** The colour the reference line (an ordinary object of the run's colour) prints in, on its own on the sheet. */
function refLineInk(path: Path, doc: CadDocument, layout: LayoutConfig): string {
  // What the line adds to an empty sheet (the sheet's own frame may print in the same colour).
  const line = pdfInk(printed(path, { ...doc, entities: doc.entities.filter((e) => e.id === 'ref') }, layout)).strokes;
  for (const c of pdfInk(printed(path, { ...doc, entities: [] }, layout)).strokes) {
    const i = line.indexOf(c);
    if (i >= 0) line.splice(i, 1);
  }
  expect(new Set(line).size, `reference line ${JSON.stringify(line)}`).toBe(1);
  return line[0];
}

interface Case {
  name: string;
  doc: (v: Variant) => CadDocument;
  layout: LayoutConfig;
}

const CASES: Case[] = [
  { name: 'CTB pen with its own output colour', doc: (v) => withCtb(drawing(v), { outputColor: '#00aa00', lineweightMm: 0.35, screening: 100 }, runHex(v)), layout: sheet() },
  { name: 'CTB pen marked grayscale', doc: (v) => withCtb(drawing(v), { outputColor: 'OBJECT', lineweightMm: 0.35, screening: 100, grayscale: true }, runHex(v)), layout: sheet() },
  { name: 'CTB pen with screening', doc: (v) => withCtb(drawing(v), { outputColor: 'OBJECT', lineweightMm: 0.35, screening: 40 }, runHex(v)), layout: sheet() },
  { name: 'Grayscale sheet', doc: (v) => drawing(v), layout: sheet({ plotStyleName: 'grayscale.ctb' }) },
  { name: 'Monochrome sheet', doc: (v) => drawing(v), layout: sheet({ monochrome: true }) },
];

describe('mtext-farver-udskrift-01 · 1) a coloured MTEXT run prints like an ordinary object of its colour', () => {
  for (const c of CASES) {
    for (const path of PATHS) {
      for (const v of VARIANTS) {
        it(`${c.name} · ${path} · ${v}`, () => {
          const ink = pdfInk(printed(path, c.doc(v), c.layout));
          // How an ordinary object of the run's colour prints on this sheet: the reference line alone.
          const lineColor = refLineInk(path, c.doc(v), c.layout);
          expect(ink.texts, `run should print ${lineColor}, got ${JSON.stringify(ink.texts)}`).toContain(lineColor);
          // Where the line no longer prints in the raw colour, neither does the run.
          if (lineColor !== runHex(v)) expect(ink.texts).not.toContain(runHex(v));
        });
      }
    }
  }

  it('a gray pen prints the run in the same gray as the line; a screened pen in the same screened colour', () => {
    const gray = pdfInk(exportDocumentToPdf({ ...CASES[1].doc('aci'), layouts: [sheet()] }, sheet()));
    expect(gray.texts).toContain(toGrayscaleHex(RUN_ACI_HEX));
    const own = pdfInk(exportDocumentToPdf({ ...CASES[0].doc('trueColor'), layouts: [sheet()] }, sheet()));
    expect(own.texts).toContain('#00aa00');
  });

  it('prints inline ACI 7 black on white paper while respecting an explicit CTB pen', () => {
    const doc = drawing('aci');
    const text = doc.entities[0];
    if (text.type !== 'mtext') throw new Error('Expected the MTEXT fixture');
    text.text = '{\\C7;RUN} BASE';
    const pen = withCtb(doc, { outputColor: '#111827', lineweightMm: 0.35, screening: 100 }, aciToHex(7));
    for (const autoDarkenLightColors of [true, false]) {
      const layout = sheet({ autoDarkenLightColors });
      expect(pdfInk(printed('plot', doc, layout)).texts).toContain('#000000');
      expect(pdfInk(printed('plot', pen, layout)).texts).toContain('#111827');
    }
  });

  it('with no plot style and no grayscale the run prints exactly as before: its own colour', () => {
    for (const path of PATHS) {
      for (const v of VARIANTS) {
        const ink = pdfInk(printed(path, drawing(v), sheet()));
        expect(ink.texts, `${path} ${v}`).toContain(runHex(v));
      }
    }
  });

  it('STB: the run keeps its own colour, unless the text\'s named style gives another colour', () => {
    for (const path of PATHS) {
      for (const v of VARIANTS) {
        const stb = (styled: boolean): CadDocument => {
          const doc = drawing(v);
          doc.plotStyleMode = 'stb';
          doc.stbTable = [{ name: 'Notes', outputColor: '#00aa00', lineweightMm: 0.5, screening: 100 }];
          // The colour table is switched off and must not be used.
          doc.ctbTable = [{ sourceColor: runHex(v), outputColor: '#ff00ff', lineweightMm: 0.7, screening: 100 }];
          if (styled) {
            doc.layers = doc.layers.map((l) => (l.name === 'NOTES' || l.name === '0' ? { ...l, plotStyleName: 'Notes' } : l));
          }
          return doc;
        };
        const own = pdfInk(printed(path, stb(false), sheet()));
        expect(own.texts, `${path} ${v} own`).toContain(runHex(v));
        expect(own.texts).not.toContain('#ff00ff');
        const styled = pdfInk(printed(path, stb(true), sheet()));
        expect(styled.texts, `${path} ${v} styled`).toContain('#00aa00');
        expect(styled.texts).not.toContain(runHex(v));
        expect(styled.texts).not.toContain('#ff00ff');
      }
    }
  });
});

/** Fill colours of every string the PDF dialog's preview draws (one sheet, or the tiled 1:1 grid). */
function previewTexts(doc: CadDocument, layout: LayoutConfig, tileGrid: PlotPreviewTileGrid | null = null): string[] {
  const W = 420;
  const H = 300;
  const texts: string[] = [];
  const state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<Record<string, unknown>> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ ...state }),
    restore: () => { const st = stack.pop(); if (st) Object.assign(state, st); },
    fillText: () => texts.push(typeof state.fillStyle === 'string' ? state.fillStyle.toLowerCase() : 'pattern'),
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
  const d: CadDocument = { ...doc, layouts: [layout] };
  renderPlotPreview(proxy as unknown as CanvasRenderingContext2D, W, H, d, layout, tileGrid);
  return [...new Set(texts)].sort();
}

const pdfTexts = (doc: CadDocument, layout: LayoutConfig) => [...new Set(pdfInk(exportDocumentToPdf({ ...doc, layouts: [layout] }, layout)).texts)].sort();

describe('mtext-farver-udskrift-01 · 2) the preview shows coloured MTEXT runs as the PDF prints them', () => {
  const PREVIEW_CASES: Case[] = [
    ...CASES,
    { name: 'no plot style', doc: (v) => drawing(v), layout: sheet() },
    { name: 'STB with the text\'s named style', doc: (v) => {
      const doc = drawing(v);
      doc.plotStyleMode = 'stb';
      doc.stbTable = [{ name: 'Notes', outputColor: '#00aa00', lineweightMm: 0.5, screening: 100 }];
      doc.layers = doc.layers.map((l) => (l.name === 'NOTES' || l.name === '0' ? { ...l, plotStyleName: 'Notes' } : l));
      return doc;
    }, layout: sheet() },
  ];
  for (const c of PREVIEW_CASES) {
    for (const v of VARIANTS) {
      it(`${c.name} · ${v}`, () => {
        const doc = { ...c.doc(v), entities: c.doc(v).entities.filter((e) => e.id !== 'ref') };
        const pdf = pdfTexts(doc, c.layout);
        expect(previewTexts(doc, c.layout), `PDF ${JSON.stringify(pdf)}`).toEqual(pdf);
        // The tiled 1:1 preview too.
        const tiled = { ...c.layout, tiledPrint: true, tileScale: 1 };
        const grid: PlotPreviewTileGrid = { cols: 1, rows: 1, totalSheets: 1, sheetW: 420, sheetH: 297, overlapMm: 10, scale: 1 };
        // (The grid's own sheet labels are drawn in a translucent rgba ink, not a drawing colour.)
        expect(previewTexts(doc, tiled, grid).filter((t) => t.startsWith('#')), 'tiled').toEqual(pdf);
      });
    }
  }

  it('Grayscale sheet: no coloured run in the preview', () => {
    const texts = previewTexts(drawing('aci'), sheet({ plotStyleName: 'grayscale.ctb' }));
    expect(texts).not.toContain(RUN_ACI_HEX);
    expect(texts).toContain(toGrayscaleHex(RUN_ACI_HEX));
  });
});
