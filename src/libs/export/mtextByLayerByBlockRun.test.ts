import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  createBlankDocument,
  makeBaseProps,
  parseRichMText,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from '@core/index';
import { renderCadScene, renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { parseDwg } from '../dwg/reader';
import { deserializeProject, serializeProject } from './projectIO';

/**
 * mtext-lagfarve-01 · 1) `\C256;` (ByLayer) and `\C0;` (ByBlock) inside MTEXT. A run with one of them shows and prints
 * exactly like the same text with the colour ByLayer or ByBlock: on screen (dark and light), on a sheet (also with a
 * viewport's own layer colour), in the PDF dialog's preview, in PDF (also through a CTB pen) and in SVG, at top level,
 * in a block and in a nested block. Before, both codes were ignored and the run kept the colour before it.
 */

const LAYER_HEX = aciToHex(5); // NOTES: blue
const TEXT_HEX = aciToHex(6); // the text's own colour: magenta
const INSERT_HEX = aciToHex(1); // the block copy: red
const INNER_HEX = aciToHex(4); // a nested block copy: cyan
const VP_HEX = '#00aa00'; // NOTES in the viewport

type Where = 'model' | 'block' | 'nested';
const WHERE: Where[] = ['model', 'block', 'nested'];

/** One MTEXT on layer NOTES with `text` and `color`, at top level, in a red block copy, or in a cyan copy in it. */
function drawing(text: string, color: string, where: Where): CadDocument {
  const doc = createBlankDocument('ByLayerRuns', 'mm');
  doc.settings.showLineweights = false;
  const layer0 = doc.layers.find((l) => l.name === '0')!;
  doc.layers.push({ ...layer0, name: 'NOTES', color: LAYER_HEX, colorAci: 5, lineweight: 0.25 });
  const b = makeBaseProps(doc);
  const own = color === TEXT_HEX ? { colorAci: 6 } : {};
  const mtext = { ...b, id: 'm', layer: 'NOTES', color, ...own, type: 'mtext', position: { x: 0, y: 0 }, text, height: 5, width: 120, rotation: 0, lineSpacing: 1 } as CadEntity;
  const insert = (id: string, blockName: string, hex: string, aci: number) =>
    ({ ...b, id, layer: '0', color: hex, colorAci: aci, type: 'insert', blockName, position: { x: 0, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;
  if (where === 'model') {
    doc.entities = [{ ...mtext, position: { x: 0, y: 40 } } as CadEntity];
  } else if (where === 'block') {
    doc.blocks.NOTE = { name: 'NOTE', basePoint: { x: 0, y: 0 }, entities: [mtext] };
    doc.entities = [insert('i', 'NOTE', INSERT_HEX, 1)];
  } else {
    doc.blocks.INNER = { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [mtext] };
    doc.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [{ ...insert('n', 'INNER', INNER_HEX, 4), position: { x: 0, y: 0 } } as CadEntity] };
    doc.entities = [insert('i', 'OUTER', INSERT_HEX, 1)];
  }
  return doc;
}

function recorder(W: number, H: number) {
  const texts: string[] = [];
  const state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<Record<string, unknown>> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ ...state }),
    restore: () => { const st = stack.pop(); if (st) Object.assign(state, st); },
    fillText: (t: string) => { if (/RUN/.test(t)) texts.push(typeof state.fillStyle === 'string' ? state.fillStyle.toLowerCase() : 'pattern'); },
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
  }) as unknown as CanvasRenderingContext2D;
  return { proxy, texts: () => [...new Set(texts)].sort() };
}

function screen(doc: CadDocument, theme: 'dark' | 'light'): string[] {
  const r = recorder(1200, 800);
  renderCadScene(r.proxy, 1200, 800, { ...doc, camera: { x: 30, y: 40, zoom: 6 } }, {
    theme, selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  } as never);
  return r.texts();
}

function sheet(extra: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    id: 'l1', name: 'Sheet 1', paperSize: 'A3', orientation: 'landscape', scale: 1, monochrome: false, showTitleBlock: false,
    title: 'Runs', author: '', drawingNumber: '', revision: '', autoDarkenLightColors: true, ...extra,
  };
}

/** A sheet with one viewport on the text, where layer NOTES has its own colour. */
const vpSheet = (): LayoutConfig => sheet({
  viewports: [{ id: 'vp', x: 20, y: 20, width: 300, height: 200, camera: { x: 30, y: 40, zoom: 1 }, scale: 1, locked: false, frozenLayers: [], layerOverrides: { NOTES: { color: VP_HEX } } }],
});

function paper(doc: CadDocument): string[] {
  const r = recorder(1200, 800);
  const layout = vpSheet();
  renderPaperSpaceLayout(r.proxy, 1200, 800, { ...doc, layouts: [layout] }, layout);
  return r.texts();
}

function preview(doc: CadDocument, layout: LayoutConfig): string[] {
  const r = recorder(420, 300);
  renderPlotPreview(r.proxy, 420, 300, { ...doc, layouts: [layout] }, layout, null);
  return r.texts();
}

function toHex(nums: number[]): string {
  return '#' + nums.slice(-3).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

/** Fill colour of every string in the PDF's page streams. */
function pdf(doc: CadDocument, layout: LayoutConfig): string[] {
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf({ ...doc, layouts: [layout] }, layout));
  const fills: string[] = [];
  for (const [, stream] of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fill = '#000000';
    let num: number[] = [];
    const stack: string[] = [];
    for (const t of toks) {
      if (/^-?[\d.]+$/.test(t)) { num.push(Number(t)); continue; }
      if (t === 'rg') fill = toHex(num);
      else if (t === 'g') fill = toHex([num[num.length - 1], num[num.length - 1], num[num.length - 1]]);
      else if (t === 'q') stack.push(fill);
      else if (t === 'Q') fill = stack.pop() ?? fill;
      else if (t === 'Tj' || t === 'TJ' || t === "'") fills.push(fill);
      num = [];
    }
  }
  return [...new Set(fills)].sort();
}

function svg(doc: CadDocument, theme: 'dark' | 'light'): string[] {
  const out = exportDocumentToSvg(doc, { theme });
  const fills = new Set<string>();
  // The run's own fill (a tspan), else the fill of its <text>.
  for (const [, textAttrs, body] of out.matchAll(/<text([^>]*)>([\s\S]*?)<\/text>/g)) {
    const textFill = /fill="([^"]+)"/.exec(textAttrs)?.[1];
    if (!/<tspan/.test(body)) {
      if (/RUN/.test(body) && textFill) fills.add(textFill.toLowerCase());
      continue;
    }
    for (const [, spanAttrs, spanBody] of body.matchAll(/<tspan([^>]*)>([\s\S]*?)<\/tspan>/g)) {
      if (!/RUN/.test(spanBody)) continue;
      fills.add((/fill="([^"]+)"/.exec(spanAttrs)?.[1] ?? textFill ?? '').toLowerCase());
    }
  }
  return [...fills].sort();
}

const ctb = (doc: CadDocument): CadDocument => ({
  ...doc,
  plotStyleMode: 'ctb',
  // A pen for each colour the run could take: only the right one may print.
  ctbTable: [
    { sourceColor: LAYER_HEX, outputColor: '#00aa00', lineweightMm: 0.35, screening: 100 },
    { sourceColor: INSERT_HEX, outputColor: '#aa5500', lineweightMm: 0.35, screening: 100 },
    { sourceColor: INNER_HEX, outputColor: '#5500aa', lineweightMm: 0.35, screening: 100 },
    { sourceColor: TEXT_HEX, outputColor: '#ff00ff', lineweightMm: 0.35, screening: 100 },
    { sourceColor: aciToHex(2), outputColor: '#999900', lineweightMm: 0.35, screening: 100 },
  ],
});

const OUTPUTS: Array<[string, (doc: CadDocument) => string[]]> = [
  ['screen dark', (d) => screen(d, 'dark')],
  ['screen light', (d) => screen(d, 'light')],
  ['sheet with a viewport layer colour', paper],
  ['PDF preview', (d) => preview(d, sheet())],
  ['PDF preview · CTB pen', (d) => preview(ctb(d), sheet())],
  ['PDF', (d) => pdf(d, sheet())],
  ['PDF · CTB pen', (d) => pdf(ctb(d), sheet())],
  ['PDF · viewport layer colour', (d) => pdf(d, vpSheet())],
  ['PDF · monochrome', (d) => pdf(d, sheet({ monochrome: true }))],
  ['SVG light', (d) => svg(d, 'light')],
  ['SVG dark', (d) => svg(d, 'dark')],
];

/** Each code, written alone or inside a group that first sets another colour, and the plain colour it means. */
const CODES: Array<[string, string]> = [
  ['\\C256;RUN', 'BYLAYER'],
  ['{\\C2;{\\C256;RUN}}', 'BYLAYER'],
  ['\\C0;RUN', 'BYBLOCK'],
  ['{\\C2;{\\C0;RUN}}', 'BYBLOCK'],
];

describe('mtext-lagfarve-01 · 1) a \\C256; or \\C0; run shows and prints like a ByLayer or ByBlock text', () => {
  for (const [code, plain] of CODES) {
    for (const where of WHERE) {
      for (const [name, out] of OUTPUTS) {
        it(`${code} · ${where} · ${name}`, () => {
          const want = out(drawing('RUN', plain, where));
          expect(want.length, 'the reference text is drawn').toBeGreaterThan(0);
          expect(out(drawing(code, TEXT_HEX, where))).toEqual(want);
        });
      }
    }
  }

  it('the expected colours: layer, viewport layer, block copy and nested block copy', () => {
    expect(screen(drawing('\\C256;RUN', TEXT_HEX, 'block'), 'dark')).toEqual([LAYER_HEX]);
    expect(paper(drawing('\\C256;RUN', TEXT_HEX, 'model'))).toEqual([VP_HEX]);
    expect(pdf(drawing('\\C0;RUN', TEXT_HEX, 'block'), sheet())).toEqual([INSERT_HEX]);
    // (Light colours print darker unless the sheet says not to.)
    expect(pdf(drawing('\\C0;RUN', TEXT_HEX, 'nested'), sheet({ autoDarkenLightColors: false }))).toEqual([INNER_HEX]);
    expect(pdf(ctb(drawing('\\C256;RUN', TEXT_HEX, 'model')), sheet())).toEqual(['#00aa00']);
  });

  it('the parser marks the run and the colour after it comes back', () => {
    const [line] = parseRichMText('{\\C1;A{\\C256;B}C{\\C0;D}}E');
    const by = Object.fromEntries(line.spans.map((s) => [s.text, s]));
    expect(by.B.colorBy).toBe('layer');
    expect(by.B.color).toBeUndefined();
    expect(by.D.colorBy).toBe('block');
    expect(by.C.color).toBe(aciToHex(1));
    expect(by.C.colorBy).toBeUndefined();
    expect(by.E.color).toBeUndefined();
    expect(by.E.colorBy).toBeUndefined();
    // A later colour code ends the ByLayer run.
    const [l2] = parseRichMText('\\C256;A\\C3;B');
    expect(l2.spans[1].colorBy).toBeUndefined();
    expect(l2.spans[1].color).toBe(aciToHex(3));
  });
});

describe('mtext-lagfarve-01 · 1) saving and opening keeps the codes', () => {
  const TEXT = '{\\C1;A{\\C256;B}C{\\C0;D}}\\PE\\C256;F\\C0;G';
  it('F2D, DXF and DWG', async () => {
    const doc = drawing(TEXT, TEXT_HEX, 'model');
    const textOf = (d: CadDocument) => (d.entities.find((e) => e.type === 'mtext') as { text: string } | undefined)?.text;
    expect(textOf(deserializeProject(serializeProject(doc)))).toBe(TEXT);
    expect(textOf(parseDxf(writeDxf(doc)))).toBe(TEXT);
    expect(textOf((await parseDwg(writeDwgR2000(doc))).doc)).toBe(TEXT);
  });
});
