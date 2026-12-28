import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  bindXrefIntoDocument,
  createBlankDocument,
  createXrefWithLinetypes,
  darkenLightPlotColor,
  hexToRgb,
  makeBaseProps,
  reloadXrefEntity,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type Layer,
  type XrefEntity,
} from '@core/index';
import { exportDocumentToSvg } from '../export/svgExporter';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { parseDwg } from '../dwg/reader';
import { serializeDrawingDwg } from '../export/drawingDwg';

/**
 * xbind-lagfarver-01: an Xref keeps its own layers. Facit measured in the AutoCAD LT 2027 console on synthetic files
 * (private report): before binding the Xref's layers are its own (`x|A` green, dashed 10/-5, 0.50 mm), independent of
 * the host's red `A`. Bind makes `x$0$A` with all of the Xref's values and states and `x$0$MYDASH` with the Xref's
 * pattern; Insert merges into the host's layer of the same name (also `Wall` → host `WALL`) and gives new layers the
 * Xref's values; the host's `MYDASH` wins. A nested Xref's layers bind as `nested$0$LAYER`.
 */

const layer = (name: string, aci: number, extra: Partial<Layer> = {}): Layer => ({
  name, color: aciToHex(aci), colorAci: aci, linetype: 'CONTINUOUS', lineweight: 0.25, lineweightDefault: true,
  visible: true, frozen: false, locked: false, printable: true, ...extra,
});

const line = (doc: CadDocument, id: string, layerName: string, x: number): CadEntity =>
  ({ ...makeBaseProps(doc), id, layer: layerName, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, type: 'line', p1: { x, y: 0 }, p2: { x, y: 10 } }) as CadEntity;

function xrefDrawing(): CadDocument {
  const x = createBlankDocument('x', 'mm');
  x.settings = { ...x.settings, linetypeUnits: 'drawing', linetypePatterns: { MYDASH: [10, -5] } };
  x.layers = [
    ...x.layers.filter((l) => l.name === '0'),
    layer('A', 3, { linetype: 'DASHED', linetypeName: 'MYDASH', lineweight: 0.5, lineweightDefault: undefined }),
    layer('OFFL', 4, { visible: false }),
    layer('FRZ', 5, { frozen: true }),
    layer('LCK', 6, { locked: true }),
    layer('NP', 1, { printable: false }),
    layer('Wall', 2),
    layer('B', 30, { linetype: 'DASHED', linetypeName: 'MYDASH', lineweight: 0.35, lineweightDefault: undefined }),
  ];
  x.entities = ['A', 'OFFL', 'FRZ', 'LCK', 'NP', 'Wall', 'B'].map((n, i) => line(x, `x-${n}`, n, i));
  return x;
}

function hostDrawing(): CadDocument {
  const h = createBlankDocument('host', 'mm');
  h.settings = { ...h.settings, linetypeUnits: 'drawing', linetypePatterns: { MYDASH: [20, -10] } };
  h.layers = [...h.layers.filter((l) => l.name === '0'), layer('A', 1), layer('WALL', 5)];
  h.entities = [line(h, 'h-A', 'A', -1), line(h, 'h-WALL', 'WALL', -2)];
  return h;
}

/** XATTACH as the app does it: the Xref, and its linetype patterns added where the host has none (placeXref). */
function attach(host: CadDocument, ref: CadDocument, file = 'x.dxf'): CadDocument {
  const { xref, patterns } = createXrefWithLinetypes(host, ref, file, { x: 0, y: 0 });
  const settings = patterns ? { ...host.settings, linetypePatterns: { ...patterns, ...host.settings.linetypePatterns } } : host.settings;
  return { ...host, settings, entities: [...host.entities, xref] };
}

const pdfStroke = (hex: string) => hexToRgb(hex).map((v) => Number((v / 255).toFixed(3)).toString()).join(' ') + ' RG';

const xrefOf = (d: CadDocument) => d.entities.find((e): e is XrefEntity => e.type === 'xref')!;
const layerOf = (d: CadDocument, name: string) => d.layers.find((l) => l.name === name);

describe('xbind-lagfarver-01 · an Xref keeps its own layers', () => {
  it('XATTACH keeps an Xref linetype the host names another length as X$0$NAME', () => {
    const d = attach(hostDrawing(), xrefDrawing());
    const a = xrefOf(d).layers?.find((l) => l.name === 'A');
    expect(a?.linetypeName).toBe('X$0$MYDASH');
    expect(d.settings.linetypePatterns?.['X$0$MYDASH']).toEqual([10, -5]);
    expect(d.settings.linetypePatterns?.MYDASH).toEqual([20, -10]);
  });

  it('XATTACH keeps the layer table of the objects, also on layers that are off or frozen', () => {
    const d = attach(hostDrawing(), xrefDrawing());
    const xr = xrefOf(d);
    expect(xr.entities.map((e) => e.layer)).toEqual(['A', 'OFFL', 'FRZ', 'LCK', 'NP', 'Wall', 'B']);
    const own = new Map((xr.layers ?? []).map((l) => [l.name, l]));
    expect(own.get('A')?.colorAci).toBe(3);
    expect(own.get('OFFL')?.visible).toBe(false);
    expect(own.get('FRZ')?.frozen).toBe(true);
    expect(own.has('0')).toBe(false);
  });

  it('before binding the Xref is drawn and plotted with its own layers, not the host layer of the same name', () => {
    const d = attach(hostDrawing(), xrefDrawing());
    const svg = exportDocumentToSvg(d);
    // Green (Xref A) is drawn; the host's own red A line too, but the Xref A line is not red.
    expect(svg.toLowerCase()).toContain(aciToHex(3).toLowerCase());
    // Off and frozen Xref layers are not drawn: the cyan and blue lines stay out.
    expect(svg.toLowerCase()).not.toContain(aciToHex(4).toLowerCase());
    const pdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(d));
    const plotAciStroke = (aci: number) => pdfStroke(darkenLightPlotColor(aciToHex(aci)));
    expect(pdf).toContain(plotAciStroke(3));
    // Off, frozen and non-plotting Xref layers print nothing (cyan, blue; NP is red like the host's own A).
    expect(pdf).not.toContain(plotAciStroke(4));
    const hostOnly = new TextDecoder('latin1').decode(exportMultiLayoutPdf({ ...d, entities: d.entities.filter((e) => e.type !== 'xref') }));
    const count = (text: string, aci: number) => text.split(plotAciStroke(aci)).length - 1;
    // Blue and red are also the host's own WALL and A: the Xref adds none of them.
    expect(count(pdf, 5)).toBe(count(hostOnly, 5));
    expect(count(pdf, 1)).toBe(count(hostOnly, 1));
  });

  it('XBIND Bind makes x$0$LAYER with the Xref values, states and linetype pattern', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = bindXrefIntoDocument(d, xrefOf(d).id, 'bind');
    const a = layerOf(d, 'x$0$A')!;
    expect(a.colorAci).toBe(3);
    expect(a.color).toBe(aciToHex(3));
    expect(a.lineweight).toBe(0.5);
    expect(a.linetype).toBe('DASHED');
    expect(a.linetypeName).toBe('X$0$MYDASH');
    expect(d.settings.linetypePatterns?.['X$0$MYDASH']).toEqual([10, -5]);
    expect(d.settings.linetypePatterns?.MYDASH).toEqual([20, -10]);
    expect(layerOf(d, 'x$0$OFFL')?.visible).toBe(false);
    expect(layerOf(d, 'x$0$FRZ')?.frozen).toBe(true);
    expect(layerOf(d, 'x$0$LCK')?.locked).toBe(true);
    expect(layerOf(d, 'x$0$NP')?.printable).toBe(false);
    expect(layerOf(d, 'x$0$Wall')?.colorAci).toBe(2);
    expect(layerOf(d, 'A')?.colorAci).toBe(1);
    const ins = d.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(d.blocks[ins.blockName].entities.map((e) => e.layer)).toEqual(
      ['x$0$A', 'x$0$OFFL', 'x$0$FRZ', 'x$0$LCK', 'x$0$NP', 'x$0$Wall', 'x$0$B'],
    );
  });

  it('XBIND Insert merges into host layers of the same name (any letter case) and gives new layers the Xref values', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = bindXrefIntoDocument(d, xrefOf(d).id, 'insert');
    expect(layerOf(d, 'A')?.colorAci).toBe(1);
    expect(layerOf(d, 'WALL')?.colorAci).toBe(5);
    expect(layerOf(d, 'Wall')).toBeUndefined();
    expect(layerOf(d, 'OFFL')?.visible).toBe(false);
    expect(layerOf(d, 'FRZ')?.frozen).toBe(true);
    expect(layerOf(d, 'LCK')?.locked).toBe(true);
    expect(layerOf(d, 'NP')?.printable).toBe(false);
    const b = layerOf(d, 'B')!;
    expect(b.colorAci).toBe(30);
    expect(b.lineweight).toBe(0.35);
    expect(b.linetypeName).toBe('MYDASH');
    expect(d.settings.linetypePatterns?.MYDASH).toEqual([20, -10]);
    const ins = d.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(d.blocks[ins.blockName].entities.map((e) => e.layer)).toEqual(['A', 'OFFL', 'FRZ', 'LCK', 'NP', 'WALL', 'B']);
  });

  it('a nested Xref keeps its own layers apart and binds them as nested$0$LAYER', () => {
    const y = createBlankDocument('y', 'mm');
    y.layers = [...y.layers, layer('C', 40), layer('A', 7)];
    y.entities = [line(y, 'y-C', 'C', 20)];
    const yWithX = attach(y, xrefDrawing());
    let d = attach(hostDrawing(), yWithX, 'y.f2d');
    const outer = xrefOf(d);
    expect(outer.entities.map((e) => e.layer)).toContain('x|A');
    expect(outer.layers?.find((l) => l.name === 'x|A')?.colorAci).toBe(3);
    d = bindXrefIntoDocument(d, outer.id, 'bind');
    expect(layerOf(d, 'y$0$C')?.colorAci).toBe(40);
    expect(layerOf(d, 'x$0$A')?.colorAci).toBe(3);
    expect(layerOf(d, 'x$0$FRZ')?.frozen).toBe(true);
  });

  it('the Xref layers survive Save and reopen as .f2d, DXF and DWG, and Bind afterwards gives the same layers', async () => {
    const d = attach(hostDrawing(), xrefDrawing());
    const reopened: Array<[string, CadDocument]> = [
      ['f2d', deserializeProject(serializeProject(d), 'h.f2d')],
      ['dxf', parseDxf(writeDxf(d, { xrefsAsBlocks: true }), 'h.dxf')],
      ['dwg', (await parseDwg(serializeDrawingDwg(d).bytes, 'h.dwg')).doc],
    ];
    for (const [kind, r] of reopened) {
      const xr = xrefOf(r);
      expect(xr, kind).toBeDefined();
      const own = new Map((xr.layers ?? []).map((l) => [l.name, l]));
      expect(own.get('A')?.colorAci, kind).toBe(3);
      expect(own.get('FRZ')?.frozen, kind).toBe(true);
      expect(own.get('NP')?.printable, kind).toBe(false);
      expect(layerOf(r, 'A')?.colorAci, kind).toBe(1);
      const b = bindXrefIntoDocument(r, xr.id, 'bind');
      expect(layerOf(b, 'x$0$A')?.colorAci, kind).toBe(3);
      expect(layerOf(b, 'x$0$A')?.lineweight, kind).toBe(0.5);
      expect(layerOf(b, 'x$0$OFFL')?.visible, kind).toBe(false);
    }
  });

  it('XBIND Insert of a nested Xref puts its layers on the host layer of the same name (facit: x|A lands on A)', () => {
    const y = createBlankDocument('y', 'mm');
    y.layers = [...y.layers, layer('C', 40)];
    y.entities = [line(y, 'y-C', 'C', 20)];
    let d = attach(hostDrawing(), attach(y, xrefDrawing()), 'y.f2d');
    d = bindXrefIntoDocument(d, xrefOf(d).id, 'insert');
    expect(layerOf(d, 'A')?.colorAci).toBe(1);
    expect(layerOf(d, 'C')?.colorAci).toBe(40);
    expect(layerOf(d, 'FRZ')?.frozen).toBe(true);
    expect(d.layers.some((l) => l.name.includes('|') || l.name.includes('$0$'))).toBe(false);
  });

  it('XBIND of an Xref saved without a layer table keeps the old layers and says how to keep its colours', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    const old = { ...xrefOf(d) };
    delete old.layers;
    d = { ...d, entities: d.entities.map((e) => (e.type === 'xref' ? old : e)) };
    const run = (doc: CadDocument, id: string) => {
      // Noun-first: the selected Xref goes straight to the Insert/Bind choice.
      const state = startCommand('XBIND', doc, new Set([id])).nextState!;
      expect(state.blockXref?.kind).toBe('xbind');
      return handleCommandInput(state, 'B', doc, null, 5);
    };
    const legacy = run(d, old.id);
    expect(legacy.logs?.join(' ')).toContain('without its own layer settings');
    const bound = legacy.docPatch!(d);
    expect(layerOf(bound, 'x$0$A')?.color).toBe('#94a3b8');
    const fresh = attach(hostDrawing(), xrefDrawing());
    expect(run(fresh, xrefOf(fresh).id).logs?.join(' ')).not.toContain('without its own layer settings');
  });

  it('RELOAD gives an Xref from an older drawing its layer table', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    const old = { ...xrefOf(d) };
    delete old.layers;
    d = { ...d, entities: d.entities.map((e) => (e.type === 'xref' ? old : e)) };
    d = reloadXrefEntity(d, old.id, xrefDrawing());
    expect(xrefOf(d).layers?.find((l) => l.name === 'A')?.colorAci).toBe(3);
  });
});
