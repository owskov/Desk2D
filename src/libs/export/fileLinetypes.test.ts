import { describe, expect, it } from 'vitest';
import {
  clipboardLinetypesOf,
  collectLinetypeKeys,
  entityLinetypeDashes,
  getLayer,
  planPasteLinetypes,
  resolveEntityLinetype,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from '@core/index';
import { applyLinetypeToSelection, linetypeOwnName } from '@core/linetypeChoice';
import { openReplacementsLine } from '@core/openReplacements';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxfWithStats } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { renderCadScene } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';

// linjetyper-bevares-01 (2): a DXF's simple linetypes (dashes and gaps only) keep their name, description and pattern
// on layers, objects and blocks. A name that says nothing (FENCE) is drawn with its own pattern on screen and in PDF,
// and a save writes the record back as it was, as long as the user has not chosen another linetype.

const PT_PER_MM = 72 / 25.4;
const BLUE = '#3b82f6'; // ACI 5 as Desk2D shows it

interface Lt { name: string; desc: string; p: number[] }
const LTYPES: Lt[] = [
  { name: 'FENCE', desc: 'Fence ____ . ____ .', p: [10, -2, 0, -2] },
  { name: 'Grenze', desc: 'Grenze __  __', p: [5, -5] },
  { name: 'Dashed', desc: 'Dashed __ __ (own)', p: [8, -4] },
  { name: 'ACAD_ISO02W100', desc: 'ISO dash __ __ __', p: [12, -3] },
  { name: 'DOTS3', desc: 'Dots . . .', p: [0, -2] },
];

/** A synthetic DXF: the linetypes above, layer FENCE_L in FENCE, lines in each, block B with a FENCE child. */
function dxfText(ltypes: Lt[] = LTYPES): string {
  const out = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LTYPE', '70', String(ltypes.length + 1),
    '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0'];
  for (const lt of ltypes) {
    out.push('0', 'LTYPE', '2', lt.name, '70', '0', '3', lt.desc, '72', '65', '73', String(lt.p.length), '40', String(lt.p.reduce((a, v) => a + Math.abs(v), 0)));
    for (const v of lt.p) out.push('49', String(v), '74', '0');
  }
  out.push('0', 'ENDTAB', '0', 'TABLE', '2', 'LAYER', '70', '2',
    '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'FENCE_L', '70', '0', '62', '5', '6', 'FENCE', '0', 'ENDTAB', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '8', '0', '2', 'B', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'B',
    '0', 'LINE', '8', '0', '6', 'FENCE', '62', '5', '10', '0', '20', '0', '30', '0', '11', '50', '21', '0', '31', '0',
    '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');
  ltypes.forEach((lt, i) => out.push('0', 'LINE', '8', '0', '6', lt.name, '62', '5',
    '10', '0', '20', String(i * 10), '30', '0', '11', '200', '21', String(i * 10), '31', '0'));
  out.push('0', 'LINE', '8', 'FENCE_L', '62', '5', '10', '0', '20', '-20', '30', '0', '11', '200', '21', '-20', '31', '0');
  out.push('0', 'INSERT', '8', '0', '2', 'B', '10', '0', '20', '-40', '30', '0', '0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

const read = (text: string) => parseDxfWithStats(text, 'received.dxf');
const lineAt = (doc: CadDocument, y: number) => doc.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - y) < 1e-9)!;

/** The LTYPE records of a DXF text: name → [description, elements]. */
function ltypeRecords(text: string): Map<string, { desc: string; elements: number[]; flags: number[] }> {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out = new Map<string, { desc: string; elements: number[]; flags: number[] }>();
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i] !== '0' || lines[i + 1] !== 'LTYPE') continue;
    const rec = { name: '', desc: '', elements: [] as number[], flags: [] as number[] };
    for (let k = i + 2; k + 1 < lines.length && lines[k] !== '0'; k += 2) {
      const code = Number(lines[k]);
      const v = lines[k + 1];
      if (code === 2) rec.name = v;
      else if (code === 3) rec.desc = v;
      else if (code === 49) rec.elements.push(Number(v));
      else if (code === 74) rec.flags.push(Number(v));
    }
    out.set(rec.name, rec);
  }
  return out;
}

/** The group-6 linetype names a DXF gives its LINE records, in order. */
function lineLinetypes(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i] !== '0' || lines[i + 1] !== 'LINE') continue;
    let lt = '';
    for (let k = i + 2; k + 1 < lines.length && lines[k] !== '0'; k += 2) if (lines[k] === '6') lt = lines[k + 1];
    out.push(lt);
  }
  return out;
}

function pdfDashesMm(doc: CadDocument): number[][] {
  const layout: LayoutConfig = {
    ...doc.layouts[0], paperSize: 'A1', orientation: 'landscape', scale: 1, viewports: [], paperEntities: [],
    showTitleBlock: false, monochrome: false, autoDarkenLightColors: false,
  } as LayoutConfig;
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf({ ...doc, layouts: [layout] }, layout));
  return [...raw.matchAll(/\[([^\]]+)\] 0 d/g)].map((m) => m[1].trim().split(/\s+/).map((v) => Number(v) / PT_PER_MM));
}
const hasDash = (all: number[][], want: number[]) => all.some((d) => d.length === want.length && d.every((v, i) => Math.abs(v - want[i]) < 0.006));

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

describe('simple file linetypes (DXF)', () => {
  it('keeps the name on objects, layers and blocks, and draws a name that says nothing with its own pattern', () => {
    const { doc, replaced } = read(dxfText());
    const fence = lineAt(doc, 0);
    expect(fence.linetype).toBe('DASHDOT');
    expect(fence.linetypeName).toBe('FENCE');
    expect(lineAt(doc, 10)).toMatchObject({ linetype: 'DASHED', linetypeName: 'GRENZE' });
    expect(lineAt(doc, 40)).toMatchObject({ linetype: 'DOT', linetypeName: 'DOTS3' });
    expect(getLayer(doc, 'FENCE_L')).toMatchObject({ linetype: 'DASHDOT', linetypeName: 'FENCE' });
    expect(doc.blocks.B.entities[0]).toMatchObject({ linetype: 'DASHDOT', linetypeName: 'FENCE' });
    // Drawn with the file's own pattern (dash, gap, dot, gap), also through ByLayer.
    const layerLine = lineAt(doc, -20);
    expect(entityLinetypeDashes(fence, doc, 'DASHDOT')).toEqual([10, 2, 0, 2]);
    expect(entityLinetypeDashes(layerLine, doc, resolveEntityLinetype(layerLine, doc) as 'DASHDOT')).toEqual([10, 2, 0, 2]);
    expect(entityLinetypeDashes(lineAt(doc, 10), doc, 'DASHED')).toEqual([5, 5]);
    // Nothing of it is replaced, so opening says nothing about linetypes.
    expect(Object.keys(replaced.linetypes)).toEqual([]);
    expect(openReplacementsLine('received.dxf', replaced)).toBeNull();
  });

  it('identifies custom names by this drawing’s patterns, including on layers', () => {
    const { doc } = read(dxfText());
    for (const item of [lineAt(doc, 0), lineAt(doc, 10), getLayer(doc, 'FENCE_L')]) {
      expect(linetypeOwnName(item.linetype, item.linetypeName, doc.settings)).toBe(item.linetypeName);
    }
    expect(linetypeOwnName('CONTINUOUS', 'FENCE', doc.settings)).toBeUndefined();
  });

  it.each(['F2D', 'DXF', 'DWG'])('a built-in choice replaces even a similar file pattern after reopening %s', async (format) => {
    const { doc } = read(dxfText());
    const selected = [0, 10, 30].map((y) => lineAt(doc, y).id);
    const { doc: changed, changedIds } = applyLinetypeToSelection(doc, new Set(selected), 'DASHED');
    expect(changedIds).toEqual(selected);
    expect(applyLinetypeToSelection(changed, new Set(selected), 'DASHED').changedIds).toEqual([]);
    const reopened = format === 'F2D' ? deserializeProject(serializeProject(changed))
      : format === 'DXF' ? read(writeDxf(changed)).doc : (await parseDwg(writeDwgR2000(changed), 'chosen.dwg')).doc;
    for (const y of [0, 10, 30]) {
      const e = lineAt(reopened, y);
      expect(e.linetype).toBe('DASHED');
      expect(e.linetypeName).toBeUndefined();
      expect(entityLinetypeDashes(e, reopened, 'DASHED')).toEqual([8, 4]);
    }
    expect(lineAt(reopened, 40).linetypeName).toBe('DOTS3');
    expect(getLayer(reopened, 'FENCE_L').linetypeName).toBe('FENCE');
    expect(reopened.blocks.B.entities[0].linetypeName).toBe('FENCE');
    expect(lineAt(doc, 10).linetypeName).toBe('GRENZE');
    expect(entityLinetypeDashes(lineAt(doc, 10), doc, 'DASHED')).toEqual([5, 5]);
  });

  it('shows the own pattern on screen, also through ByLayer and in a block', () => {
    const { doc } = read(dxfText());
    // A dot (0) is drawn as a short dash of half a pixel, which round caps make a dot.
    const dot = (d: number[]) => d.map((v) => (v > 0 && v < 0.2 ? 0 : v));
    const only = (keep: (e: CadEntity) => boolean) => screenDashes({ ...doc, entities: doc.entities.filter(keep) }, 4).map(dot);
    const shown = only(() => true);
    expect(hasDash(shown, [10, 2, 0, 2]), JSON.stringify(shown)).toBe(true);
    expect(hasDash(shown, [5, 5]), JSON.stringify(shown)).toBe(true);
    expect(hasDash(shown, [0, 2]), JSON.stringify(shown)).toBe(true);
    // FENCE also through layer FENCE_L (ByLayer) and as the child of block B.
    expect(only((e) => e.layer === 'FENCE_L'), 'ByLayer').toEqual([[10, 2, 0, 2]]);
    expect(only((e) => e.type === 'insert'), 'block child').toEqual([[10, 2, 0, 2]]);
  });

  it('prints the own pattern in the PDF', () => {
    const { doc } = read(dxfText());
    const dashes = pdfDashesMm(doc);
    expect(hasDash(dashes, [10, 2, 0, 2]), JSON.stringify(dashes)).toBe(true);
    expect(hasDash(dashes, [5, 5]), JSON.stringify(dashes)).toBe(true);
    expect(hasDash(dashes, [8, 4]), JSON.stringify(dashes)).toBe(true);
  });

  it('writes each record back as the file had it, three times over', () => {
    const want = ltypeRecords(dxfText());
    let text = dxfText();
    for (let round = 1; round <= 3; round++) {
      const { doc, replaced } = read(text);
      expect(Object.keys(replaced.linetypes), `round ${round}`).toEqual([]);
      text = writeDxf(doc);
      const got = ltypeRecords(text);
      for (const lt of LTYPES) {
        expect(got.get(lt.name), `${lt.name} round ${round}`).toEqual({ ...want.get(lt.name)!, flags: lt.p.map(() => 0) });
      }
      // The objects name their own linetype (upper case: DXF names do not depend on case).
      expect(lineLinetypes(text).filter((n) => n !== 'BYLAYER' && n !== '')).toEqual(
        expect.arrayContaining(['FENCE', 'GRENZE', 'DASHED', 'ACAD_ISO02W100', 'DOTS3']),
      );
    }
  });

  it('the user\'s own choice wins: an object set to another linetype is saved with it', () => {
    const { doc } = read(dxfText());
    const fence = lineAt(doc, 0);
    // What Properties does: the chosen built-in, without the file's name.
    const { linetypeName: _n, ...chosen } = { ...fence, linetype: 'HIDDEN' } as CadEntity;
    // A stale name that does not fit the chosen built-in is not written either.
    const stale = { ...lineAt(doc, 10), linetype: 'CONTINUOUS' } as CadEntity;
    const text = writeDxf({ ...doc, entities: doc.entities.map((e) => (e.id === fence.id ? chosen as CadEntity : e.id === stale.id ? stale : e)) });
    const names = lineLinetypes(text);
    expect(names).toContain('HIDDEN');
    expect(names.filter((n) => n === 'FENCE')).toHaveLength(1); // only the block child
    expect(names).not.toContain('GRENZE');
    expect(names).toContain('CONTINUOUS');
  });

  it('DWG keeps name, description and pattern three times over', async () => {
    let doc = read(dxfText()).doc;
    for (let round = 0; round < 3; round++) doc = (await parseDwg(writeDwgR2000(doc), 'again.dwg')).doc;
    expect(lineAt(doc, 0)).toMatchObject({ linetype: 'DASHDOT', linetypeName: 'FENCE' });
    expect(getLayer(doc, 'FENCE_L')).toMatchObject({ linetype: 'DASHDOT', linetypeName: 'FENCE' });
    expect(lineAt(doc, 10)).toMatchObject({ linetype: 'DASHED', linetypeName: 'GRENZE' });
    expect(doc.settings.linetypePatterns?.FENCE).toEqual([10, -2, 0, -2]);
    expect(doc.settings.linetypeDefinitions?.FENCE?.description).toBe('Fence ____ . ____ .');
    expect(doc.settings.linetypeDefinitions?.GRENZE?.name).toBe('Grenze');
    expect(doc.settings.linetypeDefinitions?.DASHED).toMatchObject({ name: 'Dashed', description: 'Dashed __ __ (own)' });
    expect(entityLinetypeDashes(lineAt(doc, 0), doc, 'DASHDOT')).toEqual([10, 2, 0, 2]);
  });

  it('.f2d keeps them, and a reopened DXF still writes them', () => {
    const doc = deserializeProject(serializeProject(read(dxfText()).doc));
    expect(doc.settings.linetypeDefinitions?.FENCE?.description).toBe('Fence ____ . ____ .');
    expect(lineAt(doc, 0)).toMatchObject({ linetype: 'DASHDOT', linetypeName: 'FENCE' });
    expect(ltypeRecords(writeDxf(doc)).get('Grenze')?.elements).toEqual([5, -5]);
  });

  it('copying to a drawing that has another FENCE says so and keeps that drawing\'s own', () => {
    const source = read(dxfText()).doc;
    const other = read(dxfText([{ name: 'FENCE', desc: 'Other fence', p: [3, -3] }])).doc;
    const names = collectLinetypeKeys([lineAt(source, 0)], source.layers, {});
    const plan = planPasteLinetypes(clipboardLinetypesOf(source.settings), other.settings, 1, names);
    expect(plan.note).toBe('conflict');
    expect(plan.patterns?.FENCE).toBeUndefined();
    // Into a drawing without it, the pattern and description come along.
    const blank = read(dxfText([])).doc;
    const into = planPasteLinetypes(clipboardLinetypesOf(source.settings), blank.settings, 1, names);
    expect(into.note).toBeUndefined();
    expect(into.patterns?.FENCE).toEqual([10, -2, 0, -2]);
    expect(into.definitions?.FENCE?.description).toBe('Fence ____ . ____ .');
  });
});
