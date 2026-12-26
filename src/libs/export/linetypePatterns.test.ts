import { describe, expect, it } from 'vitest';
import {
  collectLinetypeKeys,
  createXrefFromDocument,
  explodeEntity,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PaperViewport,
} from '@core/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { createXrefPlaceState, tryHandleBlockXrefInput } from '../../engine/blockXrefCommands';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { renderCadScene } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';

// linjetype-skala-03 (facit in the task report): a DXF/DWG drawing uses the file's own LTYPE pattern lengths (group 49,
// drawing units) × LTSCALE × the object's scale. Missing or invalid: the built-in pattern as the standard
// file of the drawing's measurement system would give it (metric: as drawing units; inch and foot: ÷ 25.4).

const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string, enc: 'latin1') => string };

const PT_PER_MM = 72 / 25.4;
const BLUE = '#3b82f6'; // ACI 5 as Desk2D shows it

type Ltypes = Record<string, number[]>;
interface Ent { lt?: string; layer?: string; x1?: number; x2?: number; y?: number; ltscale?: number }

/** A synthetic DXF: LTYPE table, layers, an optional block B and lines (colour 5 = blue). */
function dxfText(o: {
  insunits: number; ltscale: number; ltypes?: Ltypes; layers?: Record<string, string>; lines?: Ent[];
  block?: { childLt: string; insertLt: string; scale: number }; extraHeader?: string[];
}): string {
  const out: string[] = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', String(o.insunits),
    '9', '$LTSCALE', '40', String(o.ltscale), ...(o.extraHeader ?? []), '0', 'ENDSEC', '0', 'SECTION', '2', 'TABLES'];
  const lts = Object.entries(o.ltypes ?? {});
  out.push('0', 'TABLE', '2', 'LTYPE', '70', String(lts.length + 1));
  out.push('0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0');
  for (const [name, p] of lts) {
    out.push('0', 'LTYPE', '2', name, '70', '0', '3', name, '72', '65', '73', String(p.length), '40', String(p.reduce((a, v) => a + Math.abs(v), 0)));
    for (const v of p) out.push('49', String(v), '74', '0');
  }
  out.push('0', 'ENDTAB');
  const layers = Object.entries({ '0': 'CONTINUOUS', ...(o.layers ?? {}) });
  out.push('0', 'TABLE', '2', 'LAYER', '70', String(layers.length));
  for (const [name, lt] of layers) out.push('0', 'LAYER', '2', name, '70', '0', '62', '5', '6', lt);
  out.push('0', 'ENDTAB', '0', 'ENDSEC');
  if (o.block) {
    out.push('0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '8', '0', '2', 'B', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'B',
      '0', 'LINE', '8', '0', '6', o.block.childLt, '62', '0', '10', '0', '20', '0', '30', '0', '11', '50', '21', '0', '31', '0',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC');
  }
  out.push('0', 'SECTION', '2', 'ENTITIES');
  for (const e of o.lines ?? []) {
    out.push('0', 'LINE', '8', e.layer ?? '0', ...(e.lt ? ['6', e.lt] : []), '62', '5', ...(e.ltscale ? ['48', String(e.ltscale)] : []),
      '10', String(e.x1 ?? 0), '20', String(e.y ?? 0), '30', '0', '11', String(e.x2 ?? 100), '21', String(e.y ?? 0), '31', '0');
  }
  if (o.block) {
    out.push('0', 'INSERT', '8', '0', '6', o.block.insertLt, '62', '5', '2', 'B', '10', '0', '20', '0', '30', '0',
      '41', String(o.block.scale), '42', String(o.block.scale), '43', '1');
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

const open = (o: Parameters<typeof dxfText>[0]): CadDocument => parseDxf(dxfText(o), 'linetypes.dxf');

function sheet(doc: CadDocument, scale: number, extra: Partial<LayoutConfig> = {}): LayoutConfig {
  const layout: LayoutConfig = {
    ...doc.layouts[0], paperSize: 'A1', orientation: 'landscape', scale, viewports: [], paperEntities: [],
    showTitleBlock: false, monochrome: false, autoDarkenLightColors: false, ...extra,
  };
  doc.layouts = [layout];
  return layout;
}

const viewport = (id: string, x: number, scale: number): PaperViewport => ({
  id, x, y: 40, width: 200, height: 200, camera: { x: 0, y: 0, zoom: 1 }, scale, locked: false, frozenLayers: [],
});

/** Dash patterns (mm) of each object's pen (ACI 5), in drawing order; empty (solid) ones left out. */
function pdfDashesMm(doc: CadDocument, layout: LayoutConfig): number[][] {
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
  const out: number[][] = [];
  for (const m of raw.matchAll(/0\.231 0\.51 0\.965 rg\n[\d.]+ w\n\[([^\]]*)\] 0 d/g)) {
    if (m[1].trim()) out.push(m[1].trim().split(/\s+/).map((v) => Number(v) / PT_PER_MM));
  }
  return out;
}

/** Every non-empty dash pattern (mm) in the PDF, whatever the pen. */
function allPdfDashesMm(doc: CadDocument, layout: LayoutConfig): number[][] {
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
  return [...raw.matchAll(/\[([^\]]+)\] 0 d/g)].map((m) => m[1].trim().split(/\s+/).map((v) => Number(v) / PT_PER_MM));
}

function expectDash(actual: number[] | undefined, want: number[]): void {
  expect(actual, 'a dash array').toBeDefined();
  expect(actual!.length, `${actual} vs ${want}`).toBe(want.length);
  actual!.forEach((v, i) => expect(Math.abs(v - want[i]), `${actual} vs ${want}`).toBeLessThan(0.006));
}

const hasDash = (all: number[][], want: number[]): boolean =>
  all.some((d) => d.length === want.length && d.every((v, i) => Math.abs(v - want[i]) < 0.006));

function screenDashes(doc: CadDocument, zoom: number): number[][] {
  const state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '10px sans-serif' };
  let dash: number[] = [];
  const saved: number[][] = [];
  const out: number[][] = [];
  const noop = () => {};
  const ctx: Record<string, unknown> = {
    save: () => saved.push(dash), restore: () => { dash = saved.pop() ?? []; },
    setTransform: noop, resetTransform: noop, translate: noop, scale: noop, rotate: noop, transform: noop,
    beginPath: noop, moveTo: noop, lineTo: noop, bezierCurveTo: noop, quadraticCurveTo: noop, closePath: noop, arc: noop, ellipse: noop, rect: noop,
    stroke: () => { if (String(state.strokeStyle).toLowerCase() === BLUE && dash.length) out.push(dash.map((d) => d / zoom)); },
    fill: noop, fillText: noop, strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 5, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 5 }),
    setLineDash: (d: number[]) => { dash = [...d]; }, getLineDash: () => dash,
    clip: noop, fillRect: noop, strokeRect: noop, clearRect: noop, drawImage: noop,
    createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => null,
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : state[k]),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  doc.camera = { x: 0, y: 0, zoom };
  doc.settings.gridVisible = false;
  renderCadScene(proxy as unknown as CanvasRenderingContext2D, 1600, 1000, doc, {
    theme: 'light', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  });
  return out;
}

const HIDDEN_IN = { HIDDEN: [0.25, -0.125] };
const F6_TYPES: Ltypes = {
  DASHED: [12.7, -6.35], DASHED2: [6.35, -3.175], DASHEDX2: [25.4, -12.7], HIDDEN2: [3.175, -1.5875], CENTER2: [19.05, -3.175, 3.175, -3.175],
};
const F6_WANT: Record<string, number[]> = {
  DASHED: [12.7, 6.35], DASHED2: [6.35, 3.175], DASHEDX2: [25.4, 12.7], HIDDEN2: [3.175, 1.5875], CENTER2: [19.05, 3.175, 3.175, 3.175],
};
const f6Doc = () => open({ insunits: 4, ltscale: 1, ltypes: F6_TYPES, lines: Object.keys(F6_TYPES).map((lt, i) => ({ lt, y: i * 10, x2: 300 })) });

describe('linjetype-skala-03 · the file\'s own pattern lengths in PDF', () => {
  it('F1: inches, HIDDEN 0.25/-0.125, LTSCALE 1, 1:1 → 6.35 / 3.175 mm', () => {
    const doc = open({ insunits: 1, ltscale: 1, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x2: 10 }] });
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [6.35, 3.175]);
  });

  it('F2: inches, HIDDEN 0.25, LTSCALE 48, 1:48 → 6.35 / 3.175 mm', () => {
    const doc = open({ insunits: 1, ltscale: 48, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x2: 480 }] });
    expectDash(pdfDashesMm(doc, sheet(doc, 48))[0], [6.35, 3.175]);
  });

  it('F3: mm with the small inch-file patterns, HIDDEN 0.25/-0.125, LTSCALE 25, 1:1 → 6.25 / 3.125 mm', () => {
    const doc = open({ insunits: 4, ltscale: 25, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x2: 300 }] });
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [6.25, 3.125]);
  });

  it('F4: mm with large patterns, HIDDEN 12.7/-6.35, LTSCALE 1, 1:1 → 12.7 / 6.35 mm', () => {
    const doc = open({ insunits: 4, ltscale: 1, ltypes: { HIDDEN: [12.7, -6.35] }, lines: [{ lt: 'HIDDEN', x2: 300 }] });
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [12.7, 6.35]);
  });

  it('F5: inches, viewports at 1:48 and 1:96 (PSLTSCALE 1) → 6.35 / 3.175 mm in both', () => {
    const doc = open({ insunits: 1, ltscale: 1, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x1: -2000, x2: 2000 }] });
    const dashes = pdfDashesMm(doc, sheet(doc, 0, { viewports: [viewport('v48', 20, 48), viewport('v96', 300, 96)] }));
    expect(dashes.length).toBe(2);
    for (const d of dashes) expectDash(d, [6.35, 3.175]);
  });

  it('F6: DASHED, DASHED2, DASHEDX2, HIDDEN2 and CENTER2 each keep their own length', () => {
    const doc = f6Doc();
    const dashes = pdfDashesMm(doc, sheet(doc, 1));
    expect(dashes.length).toBe(5);
    Object.values(F6_WANT).forEach((want, i) => expectDash(dashes[i], want));
  });

  it('F7: ByLayer (layer in HIDDEN2) and ByBlock in a block inserted in DASHEDX2 at scale 2', () => {
    const doc = open({
      insunits: 4, ltscale: 1, ltypes: F6_TYPES, layers: { HID: 'HIDDEN2' }, lines: [{ layer: 'HID', x2: 300 }],
      block: { childLt: 'BYBLOCK', insertLt: 'DASHEDX2', scale: 2 },
    });
    const dashes = pdfDashesMm(doc, sheet(doc, 1));
    expect(hasDash(dashes, [3.175, 1.5875])).toBe(true);
    // dxf-doerbue-stiplet-01: the block's scale 2 does not double the dash (AutoCAD LT plots this file with 25.4 mm).
    expect(hasDash(dashes, [25.4, 12.7])).toBe(true);
  });

  it('F8: the order of dash, gap and dot is the file\'s; a pattern that starts with a gap still prints', () => {
    const doc = open({ insunits: 4, ltscale: 1, ltypes: { DASHDOT: [12.7, -6.35, 0, -6.35], HIDDEN: [-2, 10] }, lines: [{ lt: 'DASHDOT', x2: 300 }, { lt: 'HIDDEN', y: 10, x2: 300 }] });
    const dashes = pdfDashesMm(doc, sheet(doc, 1));
    expectDash(dashes[0], [12.7, 6.35, 0, 6.35]);
    expectDash(dashes[1], [10, 2]);
  });

  it('F9: an invalid or missing pattern in an inch drawing falls back to the built-in pattern ÷ 25.4 (as the imperial file)', () => {
    const invalid = open({ insunits: 1, ltscale: 1, ltypes: { HIDDEN: [0, 0] }, lines: [{ lt: 'HIDDEN', x2: 20 }] });
    expectDash(pdfDashesMm(invalid, sheet(invalid, 1))[0], [6, 4]);
    const missing = open({ insunits: 1, ltscale: 1, lines: [{ lt: 'HIDDEN', x2: 20 }] });
    expectDash(pdfDashesMm(missing, sheet(missing, 1))[0], [6, 4]);
  });

  it('F10: public mm file (flange): DASHED 12/6 and DASHDOT 12/5.95/0.1/5.95 mm at 1:1', () => {
    const doc = parseDxf(readFileSync('test-lab/corpus/public/dxf/r2013-ac1027-flange.dxf', 'latin1'), 'flange.dxf');
    const all = allPdfDashesMm(doc, sheet(doc, 1, { paperSize: 'A0' }));
    expect(hasDash(all, [12, 6])).toBe(true);
    expect(hasDash(all, [12, 5.95, 0.1, 5.95])).toBe(true);
    expect(hasDash(all, [12, 4, 1.5, 4])).toBe(false);
  });

  it('F11: public inch file (wipeout door): "1mm DASH" 1/-1/1/-1 is 25.4 mm per element at 1:1', () => {
    const doc = parseDxf(readFileSync('test-lab/corpus/public/dxf/r2018-ac1032-wipeout-door.dxf', 'latin1'), 'door.dxf');
    const all = allPdfDashesMm(doc, sheet(doc, 1, { paperSize: 'A0' }));
    expect(hasDash(all, [25.4, 25.4, 25.4, 25.4])).toBe(true);
    expect(all.some((d) => d.some((v) => v > 100))).toBe(false);
  });
});

describe('linjetype-skala-03 · screen, SVG, saving and copying', () => {
  it('F12: screen shows HIDDEN 0.25 / 0.125 in relative to the geometry', () => {
    const doc = open({ insunits: 1, ltscale: 1, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x2: 10 }] });
    const d = screenDashes(doc, 40)[0];
    expect(d).toBeDefined();
    expect(Math.abs(d[0] / 0.25 - 1)).toBeLessThan(5e-4);
    expect(Math.abs(d[1] / 0.125 - 1)).toBeLessThan(5e-4);
  });

  it('F13: SVG dasharray is the file pattern in drawing units', () => {
    const doc = open({ insunits: 1, ltscale: 1, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x2: 10 }] });
    const svg = exportDocumentToSvg(doc, { theme: 'light', background: false });
    const arr = [...svg.matchAll(/stroke-dasharray="([^"]*)"/g)].map((m) => m[1].split(/[\s,]+/).map(Number));
    expect(arr[0]).toEqual([0.25, 0.125]);
  });

  it('F14: DXF save writes the file\'s own lengths and names back, and reopens the same', () => {
    const inch = open({ insunits: 1, ltscale: 1, ltypes: HIDDEN_IN, lines: [{ lt: 'HIDDEN', x2: 10 }] });
    const inchOut = writeDxf(inch);
    const rec = /AcDbLinetypeTableRecord\s*\n\s*2\s*\n\s*HIDDEN\s*\n[\s\S]*?\n\s*49\s*\n\s*([-\d.eE]+)\s*\n[\s\S]*?\n\s*49\s*\n\s*([-\d.eE]+)/.exec(inchOut.replace(/\r/g, ''));
    expect(rec?.slice(1).map(Number)).toEqual([0.25, -0.125]);
    const again = parseDxf(inchOut, 'again.dxf');
    expectDash(pdfDashesMm(again, sheet(again, 1))[0], [6.35, 3.175]);

    const doc = f6Doc();
    const out = writeDxf(doc);
    for (const name of ['DASHEDX2', 'HIDDEN2', 'CENTER2']) expect(out).toMatch(new RegExp(`\\n\\s*6\\r?\\n${name}\\r?\\n`));
    const reopened = parseDxf(out, 'reopened.dxf');
    const dashes = pdfDashesMm(reopened, sheet(reopened, 1));
    Object.values(F6_WANT).forEach((want, i) => expectDash(dashes[i], want));
  });

  it('F15: DWG (R2000) save keeps each pattern after reopening', async () => {
    const doc = f6Doc();
    const reopened = (await parseDwg(writeDwgR2000(doc), 'f6.dwg')).doc;
    const dashes = pdfDashesMm(reopened, sheet(reopened, 1));
    expect(dashes.length).toBe(5);
    for (const want of Object.values(F6_WANT)) expect(hasDash(dashes, want)).toBe(true);
  });

  it('F16: .f2d save and reopen keeps the patterns', () => {
    const doc = deserializeProject(serializeProject(f6Doc()), 'f6.f2d');
    const dashes = pdfDashesMm(doc, sheet(doc, 1));
    Object.values(F6_WANT).forEach((want, i) => expectDash(dashes[i], want));
  });

  it('F17: copying between drawings adds missing patterns, converts units and says when lengths cannot be kept', async () => {
    const core = (await import('@core/index')) as unknown as Record<string, (...a: unknown[]) => { patterns?: Record<string, number[]>; note?: string; ltscaleFactor: number }>;
    const { planPasteLinetypes, clipboardLinetypesOf } = core;
    expect(typeof planPasteLinetypes).toBe('function');
    const src = f6Doc();
    const target = open({ insunits: 1, ltscale: 1, ltypes: { HIDDEN2: [0.5, -0.5] } });
    const plan = planPasteLinetypes(clipboardLinetypesOf(src.settings), target.settings, 1 / 25.4, ['DASHEDX2', 'HIDDEN2']);
    expect(plan.patterns?.DASHEDX2?.map((v) => Number(v.toFixed(4)))).toEqual([1, -0.5]);
    expect(plan.patterns?.HIDDEN2).toBeUndefined();
    expect(plan.note).toBe('conflict');
    expect(plan.ltscaleFactor).toBe(1);
    const lts = planPasteLinetypes(clipboardLinetypesOf({ ...src.settings, ltscale: 4 }), { ...target.settings, ltscale: 2 }, 1, ['DASHEDX2']);
    expect(lts.ltscaleFactor).toBe(2);
    const desk2d = planPasteLinetypes(clipboardLinetypesOf(src.settings), { ...target.settings, linetypeUnits: undefined }, 1, ['DASHEDX2']);
    expect(desk2d.note).toBe('rule');
    expect(planPasteLinetypes(clipboardLinetypesOf(src.settings), target.settings, 1, []).note).toBeUndefined();
  });

  it('F17b: Attach Xref adds the attached drawing\'s missing patterns when it is placed', async () => {
    const { planPasteLinetypes, clipboardLinetypesOf } = await import('@core/index');
    const host = open({ insunits: 4, ltscale: 1, ltypes: { HIDDEN: [12.7, -6.35] } });
    const ref = f6Doc();
    const xr = createXrefFromDocument(host, ref, 'f6.dxf', { x: 0, y: 0 });
    const plan = planPasteLinetypes(clipboardLinetypesOf(ref.settings), host.settings, 1, collectLinetypeKeys(xr.entities, ref.layers));
    const res = tryHandleBlockXrefInput(createXrefPlaceState(xr, 'f6.dxf', plan.patterns), '', host);
    const placed = res?.docPatch?.(host);
    expect(placed?.settings.linetypePatterns?.DASHEDX2).toEqual([25.4, -12.7]);
    expect(placed?.settings.linetypePatterns?.HIDDEN).toEqual([12.7, -6.35]);
    const dashes = pdfDashesMm(placed!, sheet(placed!, 1));
    expect(hasDash(dashes, [25.4, 12.7])).toBe(true);
  });

  it('F18: EXPLODE keeps the child\'s DASHEDX2 pattern (block scale dropped, as other CAD programs do)', () => {
    const doc = open({ insunits: 4, ltscale: 1, ltypes: F6_TYPES, block: { childLt: 'BYBLOCK', insertLt: 'DASHEDX2', scale: 2 } });
    const insert = doc.entities.find((e) => e.type === 'insert')!;
    doc.entities = (explodeEntity(insert, doc) ?? []) as CadEntity[];
    expect(doc.entities.length).toBe(1);
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [25.4, 12.7]);
  });
});
