import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  createBlankDocument,
  createXrefWithLinetypes,
  hexToRgb,
  makeBaseProps,
  reloadXrefEntity,
  type CadDocument,
  type CadEntity,
  type Layer,
  type LayoutConfig,
  type PaperViewport,
  type XrefEntity,
} from '@core/index';
import * as core from '@core/index';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { parseDwg } from '../dwg/reader';
import { serializeDrawingDwg } from '../export/drawingDwg';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { expectGrowth } from '../../test-support/growth';

/**
 * xref-lag-i-laglisten-01. Facit from another CAD program's console on synthetic files (private report): the Xref `x`
 * adds `x|A`, `x|Wall`, `x|B`, which the host can turn off, freeze and recolour without changing the file and which
 * keep that on Reload (VISRETAIN 1) and lose it with VISRETAIN 0. The host's own `A` never touches `x|A`. The same
 * file attached twice is one Xref with two insertions; COPY/ARRAY add insertions, and Bind binds them all.
 */

const layer = (name: string, aci: number, extra: Partial<Layer> = {}): Layer => ({
  name, color: aciToHex(aci), colorAci: aci, linetype: 'CONTINUOUS', lineweight: 0.25, lineweightDefault: true,
  visible: true, frozen: false, locked: false, printable: true, ...extra,
});

const line = (doc: CadDocument, id: string, layerName: string, x: number): CadEntity =>
  ({ ...makeBaseProps(doc), id, layer: layerName, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, type: 'line', p1: { x, y: 0 }, p2: { x, y: 10 } }) as CadEntity;

function xrefDrawing(): CadDocument {
  const x = createBlankDocument('x', 'mm');
  x.layers = [...x.layers.filter((l) => l.name === '0'), layer('A', 3, { lineweight: 0.5, lineweightDefault: undefined }), layer('Wall', 2), layer('B', 4)];
  x.entities = [line(x, 'x-A', 'A', 0), line(x, 'x-Wall', 'Wall', 5), line(x, 'x-B', 'B', 8)];
  return x;
}

function vp(id: string, x: number): PaperViewport {
  return { id, x, y: 40, width: 100, height: 100, camera: { x: 20, y: 5, zoom: 1 }, scale: 1, locked: false, frozenLayers: [] };
}

/** Host with a red A (line at x=50) and two viewports on the first sheet. */
function hostDrawing(): CadDocument {
  const h = createBlankDocument('host', 'mm');
  h.layers = [...h.layers.filter((l) => l.name === '0'), layer('A', 1)];
  h.entities = [line(h, 'h-A', 'A', 30)];
  const layouts: LayoutConfig[] = h.layouts.map((l, i) => (i === 0 ? { ...l, name: 'S1', viewports: [vp('vp1', 10), vp('vp2', 150)] } : l));
  return { ...h, layouts };
}

function attach(host: CadDocument, ref: CadDocument, file = 'x.dxf', at = { x: 0, y: 0 }): CadDocument {
  const { xref, patterns } = createXrefWithLinetypes(host, ref, file, at);
  const settings = patterns ? { ...host.settings, linetypePatterns: { ...patterns, ...host.settings.linetypePatterns } } : host.settings;
  return { ...host, settings, entities: [...host.entities, xref] };
}

const xrefsOf = (d: CadDocument) => d.entities.filter((e): e is XrefEntity => e.type === 'xref');
const rgOps = (pdf: Uint8Array) => new Set(new TextDecoder('latin1').decode(pdf).match(/[\d.]+ [\d.]+ [\d.]+ RG/g) ?? []);
const inkCache = new Map<string, string>();
/** The stroke colour a PDF prints for `hex`: light colours are darkened on white paper, so it is read from a one-line PDF. */
function pdfStroke(hex: string): string {
  const hit = inkCache.get(hex);
  if (hit) return hit;
  const blank = createBlankDocument('ink', 'mm');
  const base = rgOps(exportMultiLayoutPdf({ ...blank, layouts: [] }));
  const one = { ...blank, layouts: [], entities: [{ ...line(blank, 'ink', '0', 0), color: hex } as CadEntity] };
  const ink = [...rgOps(exportMultiLayoutPdf(one))].filter((op) => !base.has(op));
  const exact = hexToRgb(hex).map((v) => Number((v / 255).toFixed(3)).toString()).join(' ') + ' RG';
  const out = ink.length === 1 ? ink[0] : exact;
  inkCache.set(hex, out);
  return out;
}
const strokes = (pdf: Uint8Array, aci: number) => new TextDecoder('latin1').decode(pdf).split(pdfStroke(aciToHex(aci))).length - 1;
const sheetPdf = (d: CadDocument) => exportMultiLayoutPdf(d, [d.layouts[0].id]);
const viewports = (d: CadDocument) => d.layouts[0].viewports!;
const apply = (d: CadDocument, r: { docPatch?: (x: CadDocument) => CadDocument }) => (r.docPatch ? r.docPatch(d) : d);

/** VPLAYER in viewport `n` (1-based) with one line of input, as typed. */
function vplayer(d: CadDocument, n: number, input: string): { doc: CadDocument; logs: string[] } {
  const sheet = { ...d, activeSpace: d.layouts[0].id };
  let state = startCommand('VPLAYER', sheet, new Set()).nextState!;
  if (state.step === 0) state = handleCommandInput(state, String(n), sheet, null, 1).nextState!;
  const res = handleCommandInput(state, input, sheet, null, 1);
  return { doc: { ...apply(sheet, res), activeSpace: d.activeSpace }, logs: (res.logs ?? []).map(String) };
}

describe('xref-lag-i-laglisten-01 · Xref layers in the layer list', () => {
  it('lists the Xref layers as x|A, one group per Xref, with the Xref values (facit F1)', () => {
    const d = attach(hostDrawing(), xrefDrawing());
    const groups = core.xrefLayerGroups(d);
    expect(groups.map((g) => g.name)).toEqual(['x']);
    expect(groups[0].layers.map((r) => r.qualified)).toEqual(['x|A', 'x|Wall', 'x|B']);
    expect(groups[0].layers[0].effective.colorAci).toBe(3);
  });

  it('the same file attached twice is one Xref with two insertions (facit F1)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = attach(d, xrefDrawing(), 'x.dxf', { x: 100, y: 0 });
    expect(xrefsOf(d).map((x) => x.name)).toEqual(['x', 'x']);
    const groups = core.xrefLayerGroups(d);
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toHaveLength(2);
  });

  it('another file with the same name still gets its own Xref', () => {
    let d = attach(hostDrawing(), xrefDrawing(), 'a/x.dxf');
    d = attach(d, xrefDrawing(), 'b/x.dxf');
    expect(xrefsOf(d).map((x) => x.name)).toEqual(['x', 'x_1']);
  });

  it('freezing, turning off and recolouring x|A in the host changes every insertion, never the host A or the file (F2, F4)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = attach(d, xrefDrawing(), 'x.dxf', { x: 100, y: 0 });
    const before = JSON.stringify(xrefsOf(d).map((x) => [x.entities, x.layers]));
    d = core.setXrefLayersByName(d, ['x|A'], { color: aciToHex(1) });
    d = core.setXrefLayersByName(d, ['x|Wall'], { frozen: true });
    d = core.setXrefLayersByName(d, ['x|B'], { visible: false });
    for (const x of xrefsOf(d)) expect(x.layerOverrides).toEqual({ A: { color: aciToHex(1) }, Wall: { frozen: true }, B: { visible: false } });
    expect(JSON.stringify(xrefsOf(d).map((x) => [x.entities, x.layers]))).toBe(before);
    expect(d.layers.find((l) => l.name === 'A')).toMatchObject({ colorAci: 1, visible: true, frozen: false });
    const rows = core.xrefLayerGroups(d)[0].layers;
    expect(rows.map((r) => [r.qualified, r.effective.visible, r.effective.frozen])).toEqual([['x|A', true, false], ['x|Wall', true, true], ['x|B', false, false]]);
    // Model PDF: no yellow (frozen Wall) or cyan (off B); the Xref A prints red as set in the host.
    const pdf = exportMultiLayoutPdf({ ...d, layouts: [] });
    expect(strokes(pdf, 2)).toBe(0);
    expect(strokes(pdf, 4)).toBe(0);
    expect(strokes(pdf, 3)).toBe(0);
  });

  it('the host A frozen in a viewport keeps the Xref A there, on the sheet PDF (K2, F2)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = vplayer(d, 2, 'A,,hide').doc;
    expect(viewports(d)[1].frozenLayers).toEqual(['A']);
    const pdf = sheetPdf(d);
    expect(strokes(pdf, 3)).toBe(2);
    expect(strokes(pdf, 1)).toBe(1);
  });

  it('VPLAYER freezes x|A and x|* in one viewport only, and the host A there stays (K2, F11)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    const one = vplayer(d, 2, 'x|A,,hide');
    expect(one.logs.join(' ')).not.toMatch(/No layer named/);
    d = one.doc;
    expect(viewports(d)[1].frozenLayers).toEqual(['x|A']);
    let pdf = sheetPdf(d);
    expect(strokes(pdf, 3)).toBe(1);
    expect(strokes(pdf, 1)).toBe(2);
    d = vplayer(d, 1, 'x|*,,hide').doc;
    expect(viewports(d)[0].frozenLayers).toEqual(['x|A', 'x|Wall', 'x|B']);
    pdf = sheetPdf(d);
    expect(strokes(pdf, 3)).toBe(0);
    expect(strokes(pdf, 2)).toBe(1);
    expect(strokes(pdf, 1)).toBe(2);
  });

  it('VPLAYER colours x|A in one viewport without touching the host A there', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = vplayer(d, 1, 'x|A,#00ff00').doc;
    expect(viewports(d)[0].layerOverrides).toEqual({ 'x|A': { color: '#00ff00' } });
    const pdf = new TextDecoder('latin1').decode(sheetPdf(d));
    expect(pdf.split(pdfStroke('#00ff00')).length - 1).toBe(1);
    expect(pdf.split(pdfStroke(aciToHex(1))).length - 1).toBe(2);
  });

  it('Reload keeps the host settings (VISRETAIN on) on every insertion, and VISRETAIN off resets them (F5, F6)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = attach(d, xrefDrawing(), 'x.dxf', { x: 100, y: 0 });
    d = core.setXrefLayersByName(d, ['x|A'], { frozen: true });
    const fresh = xrefDrawing();
    fresh.entities.push(line(fresh, 'x-A2', 'A', 9));
    const reloaded = reloadXrefEntity(d, xrefsOf(d)[0].id, fresh);
    for (const x of xrefsOf(reloaded)) {
      expect(x.entities).toHaveLength(4);
      expect(x.layerOverrides).toEqual({ A: { frozen: true } });
    }
    const off = { ...d, entities: d.entities.map((e) => (e.type === 'xref' ? { ...e, visRetain: false } : e)) };
    for (const x of xrefsOf(reloadXrefEntity(off, xrefsOf(off)[1].id, fresh))) {
      expect(x.entities).toHaveLength(4);
      expect(x.layerOverrides).toBeUndefined();
    }
  });

  it('the host settings and the viewport x|A freezes survive .f2d, DXF and DWG', async () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = core.setXrefLayersByName(d, ['x|A'], { color: aciToHex(6) });
    d = core.setXrefLayersByName(d, ['x|Wall'], { frozen: true });
    d = vplayer(d, 2, 'x|B,,hide').doc;
    d = vplayer(d, 1, 'A,,hide').doc;
    const reopened: Array<[string, CadDocument]> = [
      ['f2d', deserializeProject(serializeProject(d), 'h.f2d')],
      ['dxf', parseDxf(writeDxf(d, { xrefsAsBlocks: true }), 'h.dxf')],
      ['dwg', (await parseDwg(serializeDrawingDwg(d).bytes, 'h.dwg')).doc],
    ];
    for (const [kind, r] of reopened) {
      const rows = core.xrefLayerGroups(r)[0]?.layers ?? [];
      const row = (q: string) => rows.find((x) => x.qualified === q)?.effective;
      expect(row('x|A')?.color, kind).toBe(aciToHex(6));
      expect(row('x|Wall')?.frozen, kind).toBe(true);
      expect(row('x|B')?.frozen, kind).toBe(false);
      const vps = r.layouts.find((l) => (l.viewports?.length ?? 0) === 2)?.viewports ?? [];
      expect(vps.map((v) => v.frozenLayers.map((n) => n.toLowerCase())), kind).toEqual([['a'], ['x|b']]);
      // The PDF of the reopened drawing is the same as before saving.
      const lid = r.layouts.find((l) => (l.viewports?.length ?? 0) === 2)!.id;
      const pdf = exportMultiLayoutPdf(r, [lid]);
      expect([strokes(pdf, 6), strokes(pdf, 2), strokes(pdf, 4), strokes(pdf, 1)], kind).toEqual([2, 0, 1, 1]);
    }
  });

  it('DXF names the viewport freeze of x|A after the layer the Xref objects are on in the file', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = vplayer(d, 2, 'x|A,,hide').doc;
    const dxf = writeDxf(d, { xrefsAsBlocks: true });
    expect(dxf).toMatch(/\n\s*2\r?\nx\$0\$A\r?\n/);
    expect(dxf).not.toMatch(/\nx\|A\r?\n/i);
    // The VIEWPORT's frozen-layer handle (331) points to the LAYER record x$0$A.
    const lines = dxf.split(/\r?\n/).map((l) => l.trim());
    const pairs: Array<[string, string]> = [];
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i], lines[i + 1]]);
    const handleOf = new Map<string, string>();
    const frozenHandles: string[] = [];
    let kind = '';
    let handle = '';
    for (const [c, v] of pairs) {
      if (c === '0') { kind = v; handle = ''; continue; }
      if (kind === 'LAYER' && c === '5') handle = v;
      if (kind === 'LAYER' && c === '2' && handle) handleOf.set(v, handle);
      if (kind === 'VIEWPORT' && c === '331') frozenHandles.push(v);
    }
    expect(handleOf.get('x$0$A')).toBeTruthy();
    expect(frozenHandles).toContain(handleOf.get('x$0$A'));
    expect(frozenHandles).not.toContain(handleOf.get('A'));
  });

  it('LAYFRZ and LAYOFF on a click on an object inside the Xref freeze/turn off x|A, as the layer list does (F10)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    const frz = startCommand('LAYFRZ', d, new Set());
    expect(frz.nextState?.name).toBe('LAYFRZ');
    const r1 = handleCommandPoint(frz.nextState!, { x: 5, y: 5 }, d, 1);
    d = apply(d, r1);
    const row = (q: string) => core.xrefLayerGroups(d)[0].layers.find((x) => x.qualified === q)!.effective;
    expect(row('x|Wall').frozen).toBe(true);
    expect(d.layers.find((l) => l.name === 'A')?.frozen).toBe(false);
    const off = startCommand('LAYOFF', d, new Set());
    d = apply(d, handleCommandPoint(off.nextState!, { x: 0, y: 5 }, d, 1));
    expect(row('x|A').visible).toBe(false);
    expect(d.layers.find((l) => l.name === 'A')?.visible).toBe(true);
    // A click on a host object still freezes that host layer.
    const host = startCommand('LAYFRZ', d, new Set());
    d = apply(d, handleCommandPoint(host.nextState!, { x: 30, y: 5 }, d, 1));
    expect(d.layers.find((l) => l.name === 'A')?.frozen).toBe(true);
    expect(row('x|A').frozen).toBe(false);
  });

  it('LAYISO turns the Xref layers off too, and LAYON brings them back (F9)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = apply(d, startCommand('LAYISO', d, new Set(['h-A'])));
    const rows = () => core.xrefLayerGroups(d)[0].layers.map((r) => r.effective.visible);
    expect(rows()).toEqual([false, false, false]);
    expect(d.layers.find((l) => l.name === 'A')?.visible).toBe(true);
    d = apply(d, startCommand('LAYON', d, new Set()));
    expect(rows()).toEqual([true, true, true]);
  });

  it('COPY and ARRAY of an Xref add insertions of the same Xref: one group (F7)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    const id = xrefsOf(d)[0].id;
    const copy = startCommand('COPY', d, new Set([id]));
    let s = copy.nextState!;
    let r = handleCommandPoint(s, { x: 0, y: 0 }, d, 1);
    s = r.nextState!;
    r = handleCommandPoint(s, { x: 0, y: 40 }, d, 1);
    d = apply(d, r);
    expect(xrefsOf(d).length).toBe(2);
    expect(core.xrefLayerGroups(d)).toHaveLength(1);
  });

  it('filters 5 Xrefs with 200 layers each quickly (5 × 200, linear scaling)', () => {
    const build = (layersPerXref: number): CadDocument => {
      let d = hostDrawing();
      for (let k = 0; k < 5; k++) {
        const x = createBlankDocument(`ref${k}`, 'mm');
        x.layers = [
          ...x.layers.filter((l) => l.name === '0'),
          ...Array.from({ length: layersPerXref }, (_, i) => layer(`L${i}`, 1 + (i % 250))),
        ];
        x.entities = x.layers.slice(1).map((l, i) => line(x, `r${k}-${i}`, l.name, i));
        d = attach(d, x, `ref${k}.dxf`);
      }
      return d;
    };
    const small = build(50);
    const big = build(200);
    expectGrowth({
      label: 'xrefLayerGroups + filter (5 x 50 -> 5 x 200)',
      sizes: [50, 200],
      // Fresh document shell each run so the WeakMap groupCache never short-circuits.
      prepare: (n) => ({ ...(n === 50 ? small : big) }),
      measure: (d) => {
        const groups = core.xrefLayerGroups(d);
        const hits = groups.flatMap((g) => g.layers.filter((r) => r.qualified.toLowerCase().includes('l19')));
        return { groups, hits };
      },
      check: ({ groups, hits }, n) => {
        expect(groups.reduce((sum, g) => sum + g.layers.length, 0)).toBe(5 * n);
        if (n === 200) expect(hits.length).toBe(5 * 11);
      },
    });
  });
});

describe('xref-lag-i-laglisten-02 · with the extents, cleanup and rotated viewports of udvikling', () => {
  /** A host with `n` short lines on layer 0 near the origin, and the Xref x whose A has a line far away at x = 9000. */
  function farXref(n: number): CadDocument {
    const h = createBlankDocument('host', 'mm');
    h.layers = h.layers.filter((l) => l.name === '0');
    for (let i = 0; i < n; i++) h.entities.push({ ...line(h, `h${i}`, '0', (i % 100) * 3), p2: { x: (i % 100) * 3, y: 2 } } as CadEntity);
    const x = xrefDrawing();
    x.entities = [line(x, 'x-far', 'A', 9000), line(x, 'x-Wall', 'Wall', 5)];
    return attach(h, x);
  }

  for (const n of [10, 200]) {
    it(`Zoom Extents leaves out x|A frozen or off in the host and counts it again when shown (${n} objects)`, () => {
      const d = farXref(n);
      expect(core.isLargeDocumentForIndex(d)).toBe(n > 128);
      const maxX = (doc: CadDocument) => core.documentBBox(doc)!.maxX;
      expect(maxX(d)).toBeGreaterThanOrEqual(9000);
      const frozen = core.setXrefLayersByName(d, ['x|A'], { frozen: true });
      expect(maxX(frozen)).toBeLessThan(1000);
      expect(maxX(core.setXrefLayersByName(frozen, ['x|A'], { frozen: false }))).toBeGreaterThanOrEqual(9000);
      const off = core.setXrefLayersByName(d, ['x|A'], { visible: false });
      expect(maxX(off)).toBeLessThan(1000);
      expect(maxX(core.setXrefLayersByName(off, ['x|A'], { visible: true }))).toBeGreaterThanOrEqual(9000);
    });
  }

  it('PURGE never removes a layer that only exists in the Xref, nor its host settings', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = { ...d, layers: [...d.layers, layer('Wall', 5)] };
    d = core.setXrefLayersByName(d, ['x|Wall'], { frozen: true, color: aciToHex(6) });
    d = core.setXrefLayersByName(d, ['x|B'], { visible: false });
    d = vplayer(d, 2, 'x|A,,hide').doc;
    d = vplayer(d, 1, 'x|Wall,#ff00ff').doc;
    const vpBefore = JSON.stringify(viewports(d).map((v) => [v.frozenLayers, v.layerOverrides ?? null]));
    const before = core.xrefLayerGroups(d)[0].layers.map((r) => [r.qualified, r.effective.frozen, r.effective.visible, r.effective.color]);
    const purged = core.purgeDocument(d);
    expect(purged.removedLayers).toContain('Wall');
    expect(purged.removedLayers.some((n) => n.includes('|'))).toBe(false);
    const xr = xrefsOf(purged.doc)[0];
    expect(xr.layers?.map((l) => l.name)).toEqual(['A', 'Wall', 'B']);
    expect(xr.layerOverrides).toEqual({ Wall: { frozen: true, color: aciToHex(6) }, B: { visible: false } });
    expect(core.xrefLayerGroups(purged.doc)[0].layers.map((r) => [r.qualified, r.effective.frozen, r.effective.visible, r.effective.color])).toEqual(before);
    expect(JSON.stringify(viewports(purged.doc).map((v) => [v.frozenLayers, v.layerOverrides ?? null]))).toBe(vpBefore);
    expect(vpBefore).toContain('x|A');
    expect(vpBefore).toContain('x|Wall');
  });

  it('x|A frozen in a rotated viewport stays frozen there only, and the host A there stays (PDF)', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    d = { ...d, layouts: d.layouts.map((l, i) => (i === 0 ? { ...l, viewports: l.viewports!.map((v) => (v.id === 'vp2' ? { ...v, viewTwistAngle: Math.PI / 6 } : v)) } : l)) };
    expect([strokes(sheetPdf(d), 3), strokes(sheetPdf(d), 1)]).toEqual([2, 2]);
    d = vplayer(d, 2, 'x|A,,hide').doc;
    expect(viewports(d)[1].viewTwistAngle).toBeCloseTo(Math.PI / 6);
    expect([strokes(sheetPdf(d), 3), strokes(sheetPdf(d), 1)]).toEqual([1, 2]);
  });

  it('a PDF of several sheets follows the host x|A freeze on every sheet and a viewport freeze on its own sheet', () => {
    let d = attach(hostDrawing(), xrefDrawing());
    const s1 = d.layouts[0];
    const s2: LayoutConfig = { ...s1, id: 'sheet-2', name: 'S2', viewports: [vp('vp3', 10)] };
    d = { ...d, layouts: [s1, s2] };
    const pdf = (doc: CadDocument) => exportMultiLayoutPdf(doc, ['sheet-2', s1.id].reverse());
    expect(strokes(pdf(d), 3)).toBe(3);
    // A viewport freeze on sheet 2 only.
    const vpFrozen = { ...d, layouts: d.layouts.map((l) => (l.id === 'sheet-2' ? { ...l, viewports: [{ ...l.viewports![0], frozenLayers: ['x|A'] }] } : l)) };
    expect(strokes(pdf(vpFrozen), 3)).toBe(2);
    expect(strokes(pdf(vpFrozen), 1)).toBe(3);
    // The host freeze of x|A: on no sheet.
    const hostFrozen = core.setXrefLayersByName(d, ['x|A'], { frozen: true });
    expect(strokes(pdf(hostFrozen), 3)).toBe(0);
    expect(strokes(pdf(hostFrozen), 1)).toBe(3);
  });
});
