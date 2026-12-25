import { describe, expect, it } from 'vitest';
import {
  aciToHex,
  bindXrefGroup,
  createBlankDocument,
  createXrefWithLinetypes,
  hexToClosestAci,
  makeBaseProps,
  reloadXrefEntity,
  setXrefGroupLoaded,
  setXrefLayerProps,
  setXrefLayersByName,
  xrefLayerGroups,
  type CadDocument,
  type CadEntity,
  type Layer,
  type LayoutConfig,
  type PaperViewport,
  type XrefEntity,
} from '@core/index';
import { getLibreDwg, parseDwg } from '@dwg/reader';
import { parseDxf, writeDxf } from '@dxf/index';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';

/**
 * xref-lag-rundtur-01: saving a host drawing with overridden Xref layers as DXF or DWG must keep the
 * Xref's own base layers intact (all 7 layer properties, empty layers, multiple Xrefs with identical
 * layer names, nested Xrefs, and per-viewport overrides/freezes) across repeated round-trips, while
 * the helper layers in the file continue to display the host's overrides for other CAD programs.
 */

const makeLayer = (name: string, aci: number | undefined, color: string, extra: Partial<Layer> = {}): Layer => ({
  name,
  color,
  ...(aci !== undefined ? { colorAci: aci } : {}),
  linetype: 'CONTINUOUS',
  lineweight: 0.25,
  visible: true,
  frozen: false,
  locked: false,
  printable: true,
  ...extra,
});

const makeLine = (doc: CadDocument, id: string, layerName: string, x: number): CadEntity =>
  ({
    ...makeBaseProps(doc),
    id,
    layer: layerName,
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    type: 'line',
    p1: { x, y: 0 },
    p2: { x, y: 20 },
  }) as CadEntity;

function attach(host: CadDocument, ref: CadDocument, file: string, at = { x: 0, y: 0 }): CadDocument {
  const { xref, patterns } = createXrefWithLinetypes(host, ref, file, at);
  const settings = patterns
    ? { ...host.settings, linetypePatterns: { ...patterns, ...host.settings.linetypePatterns } }
    : host.settings;
  return { ...host, settings, entities: [...host.entities, xref] };
}

function makePlanXrefDoc(): CadDocument {
  const ref = createBlankDocument('plan', 'mm');
  ref.settings = { ...ref.settings, linetypeUnits: 'drawing', linetypePatterns: { MYDASH: [10, -5] } };
  ref.layers = [
    ...ref.layers.filter((l) => l.name === '0'),
    makeLayer('WALL', 1, aciToHex(1), {
      linetype: 'DASHED',
      linetypeName: 'MYDASH',
      lineweight: 0.5,
      visible: true,
      frozen: false,
      locked: true,
      printable: false,
    }),
    makeLayer('DOOR', 2, aciToHex(2), {
      linetype: 'CENTER',
      lineweight: 0.35,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    }),
    makeLayer('BASE_OFF', 4, aciToHex(4), {
      linetype: 'HIDDEN',
      lineweight: 0.25,
      lineweightDefault: true,
      visible: false,
      frozen: true,
      locked: true,
      printable: false,
    }),
    makeLayer('CUSTOM_RGB', undefined, '#2a7f62', {
      linetype: 'PHANTOM',
      lineweight: 0.7,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    }),
  ];
  ref.entities = [
    makeLine(ref, 'p-wall', 'WALL', 0),
    makeLine(ref, 'p-door', 'DOOR', 10),
    makeLine(ref, 'p-off', 'BASE_OFF', 20),
    makeLine(ref, 'p-rgb', 'CUSTOM_RGB', 30),
  ];
  return ref;
}

const EMPTY_LAYER: Layer = makeLayer('EMPTY_NOTES', 3, aciToHex(3), {
  linetype: 'DASHDOT',
  lineweight: 0.18,
  visible: true,
  frozen: false,
  locked: true,
  printable: false,
});

function makeHostWithOverriddenPlan(): CadDocument {
  let host = createBlankDocument('host', 'mm');
  host.settings = { ...host.settings, linetypeUnits: 'drawing', linetypePatterns: { MYDASH: [20, -10] } };
  host.layers = [
    ...host.layers.filter((l) => l.name === '0'),
    makeLayer('WALL', 4, aciToHex(4)), // Host's own WALL (cyan), independent of plan|WALL
  ];
  host.entities = [makeLine(host, 'h-wall', 'WALL', -30)];
  const vp1: PaperViewport = {
    id: 'vp1',
    x: 10,
    y: 40,
    width: 100,
    height: 100,
    camera: { x: 10, y: 10, zoom: 1 },
    scale: 1,
    locked: false,
    frozenLayers: ['plan|WALL', 'plan|EMPTY_NOTES'],
    layerOverrides: {
      'plan|DOOR': { color: '#00ff00', linetype: 'DASHED2', lineweight: 0.7 },
    },
  };
  const layouts: LayoutConfig[] = host.layouts.map((l, i) => (i === 0 ? { ...l, name: 'S1', viewports: [vp1] } : l));
  host = { ...host, layouts };

  host = attach(host, makePlanXrefDoc(), 'plan.dxf');
  // Add an empty layer (0 objects) to the attached Xref's own layer table
  host = {
    ...host,
    entities: host.entities.map((e) =>
      e.type === 'xref' && e.name === 'plan'
        ? { ...e, layers: [...(e.layers ?? []), { ...EMPTY_LAYER }] }
        : e,
    ),
  };

  // Host overrides on Xref layers (including the empty layer)
  host = setXrefLayersByName(host, ['plan|WALL'], { color: '#0000ff', linetype: 'DOT', lineweight: 0.18 });
  host = setXrefLayersByName(host, ['plan|DOOR'], { visible: false, frozen: true });
  host = setXrefLayersByName(host, ['plan|BASE_OFF'], { visible: true, frozen: false });
  host = setXrefLayersByName(host, ['plan|CUSTOM_RGB'], { color: '#9b59b6' });
  host = setXrefLayersByName(host, ['plan|EMPTY_NOTES'], { color: '#ff00ff', visible: false });
  return host;
}

const dxfRoundTrip = (doc: CadDocument): CadDocument =>
  parseDxf(writeDxf(doc, { xrefsAsBlocks: true }), 'roundtrip.dxf');

const dwgRoundTrip = async (doc: CadDocument): Promise<CadDocument> =>
  (await parseDwg(serializeDrawingDwg(doc).bytes, 'roundtrip.dwg')).doc;

const xrefByName = (doc: CadDocument, name: string): XrefEntity =>
  doc.entities.find((e): e is XrefEntity => e.type === 'xref' && e.name === name)!;

const baseLayer = (xr: XrefEntity, name: string): Layer | undefined =>
  xr.layers?.find((l) => l.name === name);

function dxfLayerRecords(dxf: string) {
  const lines = dxf.split(/\r?\n/).map((l) => l.trim());
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]]);
  const out: Array<Record<number, string>> = [];
  let inLayer = false;
  let cur: Record<number, string> = {};
  for (const [c, v] of pairs) {
    if (c === 0) {
      if (inLayer) out.push(cur);
      inLayer = v === 'LAYER';
      cur = {};
    } else if (inLayer && cur[c] === undefined) {
      cur[c] = v;
    }
  }
  if (inLayer) out.push(cur);
  return out;
}

async function dwgLayerRecords(bytes: Uint8Array) {
  const libredwg = await getLibreDwg();
  const ptr = libredwg.dwg_read_data(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    0,
  );
  const { database } = libredwg.convertEx(ptr!);
  libredwg.dwg_free(ptr!);
  return database.tables.LAYER.entries as unknown as Array<{
    name: string;
    colorIndex?: number;
    off?: boolean;
    frozen?: boolean;
    locked?: boolean;
    plotFlag?: number;
    lineType?: string;
    lineweight?: number;
  }>;
}

describe('xref-lag-rundtur-01 · Xref base layers survive DXF and DWG round-trips', () => {
  it('preserves all 7 base layer properties, host overrides, empty layers, and reset across 2 DXF and 2 DWG round-trips', async () => {
    const start = makeHostWithOverriddenPlan();

    const after2Dxf = dxfRoundTrip(dxfRoundTrip(start));
    const after2Dwg = await dwgRoundTrip(await dwgRoundTrip(start));
    const afterCross = await dwgRoundTrip(dxfRoundTrip(start));

    for (const [label, reopened] of [
      ['dxf×2', after2Dxf],
      ['dwg×2', after2Dwg],
      ['dxf→dwg', afterCross],
    ] as const) {
      const xr = xrefByName(reopened, 'plan');
      expect(xr, label).toBeDefined();
      // No helper layers left behind in host doc
      expect(reopened.layers.some((l) => l.name.includes('$0$')), label).toBe(false);
      // Host's own WALL layer untouched
      expect(reopened.layers.find((l) => l.name === 'WALL')?.color.toLowerCase(), label).toBe(aciToHex(4).toLowerCase());

      // 1) Base layers match the Xref file on all 7 properties
      const wall = baseLayer(xr, 'WALL');
      expect(wall, `${label} WALL base`).toMatchObject({
        name: 'WALL',
        color: aciToHex(1),
        colorAci: 1,
        visible: true,
        frozen: false,
        locked: true,
        linetype: 'DASHED',
        linetypeName: 'PLAN$0$MYDASH',
        lineweight: 0.5,
        printable: false,
      });

      const door = baseLayer(xr, 'DOOR');
      expect(door, `${label} DOOR base`).toMatchObject({
        name: 'DOOR',
        color: aciToHex(2),
        colorAci: 2,
        visible: true,
        frozen: false,
        locked: false,
        linetype: 'CENTER',
        lineweight: 0.35,
        printable: true,
      });

      const baseOff = baseLayer(xr, 'BASE_OFF');
      expect(baseOff, `${label} BASE_OFF base`).toMatchObject({
        name: 'BASE_OFF',
        color: aciToHex(4),
        colorAci: 4,
        visible: false,
        frozen: true,
        locked: true,
        linetype: 'HIDDEN',
        lineweight: 0.25,
        lineweightDefault: true,
        printable: false,
      });

      const customRgb = baseLayer(xr, 'CUSTOM_RGB');
      expect(customRgb, `${label} CUSTOM_RGB base`).toMatchObject({
        name: 'CUSTOM_RGB',
        color: '#2a7f62',
        linetype: 'PHANTOM',
        lineweight: 0.7,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });

      // 2) Empty layer (0 objects) preserved with all properties
      const empty = baseLayer(xr, 'EMPTY_NOTES');
      expect(empty, `${label} EMPTY_NOTES base`).toMatchObject({
        name: 'EMPTY_NOTES',
        color: aciToHex(3),
        colorAci: 3,
        linetype: 'DASHDOT',
        lineweight: 0.18,
        visible: true,
        frozen: false,
        locked: true,
        printable: false,
      });

      // Host overrides preserved
      expect(xr.layerOverrides, `${label} overrides`).toEqual({
        WALL: { color: '#0000ff', linetype: 'DOT', lineweight: 0.18 },
        DOOR: { visible: false, frozen: true },
        BASE_OFF: { visible: true, frozen: false },
        CUSTOM_RGB: { color: '#9b59b6' },
        EMPTY_NOTES: { color: '#ff00ff', visible: false },
      });

      // Viewport freezes & overrides preserved (including empty layer!)
      const vp = reopened.layouts.find((l) => (l.viewports?.length ?? 0) > 0)?.viewports?.[0];
      expect(vp?.frozenLayers, `${label} vp frozen`).toEqual(['plan|WALL', 'plan|EMPTY_NOTES']);
      expect(vp?.layerOverrides, `${label} vp overrides`).toEqual({
        'plan|DOOR': { color: '#00ff00', linetype: 'DASHED2', lineweight: 0.7 },
      });

      // Effective values reflect host overrides
      const rowsBeforeReset = xrefLayerGroups(reopened)[0].layers;
      const effBefore = (q: string) => rowsBeforeReset.find((r) => r.qualified === q)!.effective;
      expect(effBefore('plan|WALL').color.toLowerCase(), label).toBe('#0000ff');
      expect(effBefore('plan|WALL').linetype, label).toBe('DOT');
      expect(effBefore('plan|WALL').linetypeName, label).toBeUndefined();
      expect(effBefore('plan|WALL').lineweight, label).toBe(0.18);
      expect(effBefore('plan|DOOR').visible, label).toBe(false);
      expect(effBefore('plan|DOOR').frozen, label).toBe(true);
      expect(effBefore('plan|EMPTY_NOTES').color.toLowerCase(), label).toBe('#ff00ff');
      expect(effBefore('plan|EMPTY_NOTES').visible, label).toBe(false);

      // Reset ("nulstil") restores every layer's exact base values from the Xref file
      const resetDoc = setXrefLayerProps(
        reopened,
        'plan',
        ['WALL', 'DOOR', 'BASE_OFF', 'CUSTOM_RGB', 'EMPTY_NOTES'],
        { color: undefined, visible: undefined, frozen: undefined, linetype: undefined, lineweight: undefined },
      );
      expect(xrefByName(resetDoc, 'plan').layerOverrides, `${label} reset clears overrides`).toBeUndefined();
      const rowsAfterReset = xrefLayerGroups(resetDoc)[0].layers;
      const effAfter = (q: string) => rowsAfterReset.find((r) => r.qualified === q)!.effective;
      expect(effAfter('plan|WALL').color.toLowerCase(), label).toBe(aciToHex(1).toLowerCase());
      expect(effAfter('plan|WALL').linetype, label).toBe('DASHED');
      expect(effAfter('plan|WALL').linetypeName, label).toBe('PLAN$0$MYDASH');
      expect(effAfter('plan|WALL').lineweight, label).toBe(0.5);
      expect(effAfter('plan|DOOR').visible, label).toBe(true);
      expect(effAfter('plan|DOOR').frozen, label).toBe(false);
      expect(effAfter('plan|BASE_OFF').visible, label).toBe(false);
      expect(effAfter('plan|BASE_OFF').frozen, label).toBe(true);
      expect(effAfter('plan|CUSTOM_RGB').color.toLowerCase(), label).toBe('#2a7f62');
      expect(effAfter('plan|EMPTY_NOTES').color.toLowerCase(), label).toBe(aciToHex(3).toLowerCase());
      expect(effAfter('plan|EMPTY_NOTES').visible, label).toBe(true);
    }
  });

  it('helper layers in written DXF and DWG still show host overrides for other CAD programs, with no pipe names', async () => {
    const doc = makeHostWithOverriddenPlan();

    // DXF check
    const dxf = writeDxf(doc, { xrefsAsBlocks: true });
    const dxfLayers = dxfLayerRecords(dxf);
    expect(dxfLayers.some((l) => (l[2] ?? '').includes('|'))).toBe(false);
    const dxfWall = dxfLayers.find((l) => l[2] === 'plan$0$WALL')!;
    expect(dxfWall).toBeDefined();
    expect(Number(dxfWall[62])).toBe(hexToClosestAci('#0000ff')); // overridden blue (ACI 5), not base red (ACI 1)
    expect(dxfWall[6]?.toUpperCase()).toBe('DOT'); // overridden linetype
    expect(Number(dxfWall[290])).toBe(0); // non-printable kept
    expect(Number(dxfWall[70]) & 4).toBe(4); // locked kept
    const dxfDoor = dxfLayers.find((l) => l[2] === 'plan$0$DOOR')!;
    expect(dxfDoor).toBeDefined();
    expect(Number(dxfDoor[62])).toBeLessThan(0); // turned off
    expect(Number(dxfDoor[70]) & 1).toBe(1); // frozen
    const dxfEmpty = dxfLayers.find((l) => l[2] === 'plan$0$EMPTY_NOTES')!;
    expect(dxfEmpty).toBeDefined();
    expect(Number(dxfEmpty[62])).toBe(-hexToClosestAci('#ff00ff')); // overridden magenta & off

    // DWG check
    const { bytes } = serializeDrawingDwg(doc);
    const dwgLayers = await dwgLayerRecords(bytes);
    expect(dwgLayers.some((l) => l.name.includes('|'))).toBe(false);
    const dwgWall = dwgLayers.find((l) => l.name === 'plan$0$WALL')!;
    expect(dwgWall).toBeDefined();
    expect(Math.abs(dwgWall.colorIndex ?? 0)).toBe(hexToClosestAci('#0000ff'));
    expect(dwgWall.locked).toBe(true);
    const dwgDoor = dwgLayers.find((l) => l.name === 'plan$0$DOOR')!;
    expect(dwgDoor).toBeDefined();
    expect(dwgDoor.off).toBe(true);
    expect(dwgDoor.frozen).toBe(true);
    const dwgEmpty = dwgLayers.find((l) => l.name === 'plan$0$EMPTY_NOTES')!;
    expect(dwgEmpty).toBeDefined();
    expect(dwgEmpty.off).toBe(true);
  });

  it('handles multiple Xrefs with identical layer names, nested Xref (Xref in Xref), and per-viewport overrides across 2 round-trips', async () => {
    const inner = createBlankDocument('inner', 'mm');
    inner.layers = [
      ...inner.layers.filter((l) => l.name === '0'),
      makeLayer('WALL', 3, aciToHex(3), { linetype: 'DASHED', lineweight: 0.5 }),
      makeLayer('DETAIL', 6, aciToHex(6), { printable: false }),
    ];
    inner.entities = [makeLine(inner, 'i-w', 'WALL', 0), makeLine(inner, 'i-d', 'DETAIL', 5)];

    let outer = createBlankDocument('outer', 'mm');
    outer.layers = [
      ...outer.layers.filter((l) => l.name === '0'),
      makeLayer('WALL', 1, aciToHex(1), { locked: true }),
    ];
    outer.entities = [makeLine(outer, 'o-w', 'WALL', 15)];
    outer = attach(outer, inner, 'inner.dxf');

    const second = createBlankDocument('second', 'mm');
    second.layers = [
      ...second.layers.filter((l) => l.name === '0'),
      makeLayer('WALL', 2, aciToHex(2), { linetype: 'CENTER', lineweight: 0.7 }),
    ];
    second.entities = [makeLine(second, 's-w', 'WALL', 25)];

    let host = createBlankDocument('multi', 'mm');
    host.layers = [...host.layers.filter((l) => l.name === '0'), makeLayer('WALL', 4, aciToHex(4))];
    host.entities = [makeLine(host, 'h-w', 'WALL', -10)];
    const vp: PaperViewport = {
      id: 'vp1',
      x: 10,
      y: 10,
      width: 100,
      height: 100,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      locked: false,
      frozenLayers: ['outer|WALL', 'inner|WALL', 'second|WALL'],
      layerOverrides: {
        'inner|DETAIL': { color: '#ff8800' },
        'second|WALL': { color: '#00ff00' },
      },
    };
    host = { ...host, layouts: host.layouts.map((l, i) => (i === 0 ? { ...l, viewports: [vp] } : l)) };
    host = attach(host, outer, 'outer.f2d');
    host = attach(host, second, 'second.dxf', { x: 100, y: 0 });
    // Add an empty nested layer on outer too
    host = {
      ...host,
      entities: host.entities.map((e) =>
        e.type === 'xref' && e.name === 'outer'
          ? { ...e, layers: [...(e.layers ?? []), makeLayer('inner|EMPTY_SUB', 5, aciToHex(5), { locked: true })] }
          : e,
      ),
    };

    host = setXrefLayersByName(host, ['outer|WALL'], { color: '#0000ff' });
    host = setXrefLayersByName(host, ['inner|WALL'], { color: '#ff00ff', visible: false });
    host = setXrefLayersByName(host, ['second|WALL'], { color: '#ffffff', frozen: true });

    for (const [label, reopened] of [
      ['dxf×2', dxfRoundTrip(dxfRoundTrip(host))],
      ['dwg×2', await dwgRoundTrip(await dwgRoundTrip(host))],
    ] as const) {
      const xrOuter = xrefByName(reopened, 'outer');
      const xrSecond = xrefByName(reopened, 'second');

      expect(baseLayer(xrOuter, 'WALL')?.color.toLowerCase(), label).toBe(aciToHex(1).toLowerCase());
      expect(baseLayer(xrOuter, 'WALL')?.locked, label).toBe(true);
      expect(baseLayer(xrOuter, 'inner|WALL')?.color.toLowerCase(), label).toBe(aciToHex(3).toLowerCase());
      expect(baseLayer(xrOuter, 'inner|WALL')?.visible, label).toBe(true);
      expect(baseLayer(xrOuter, 'inner|DETAIL')?.printable, label).toBe(false);
      expect(baseLayer(xrOuter, 'inner|EMPTY_SUB'), label).toMatchObject({ name: 'inner|EMPTY_SUB', colorAci: 5, locked: true });
      expect(baseLayer(xrSecond, 'WALL')?.color.toLowerCase(), label).toBe(aciToHex(2).toLowerCase());
      expect(baseLayer(xrSecond, 'WALL')?.linetype, label).toBe('CENTER');
      expect(baseLayer(xrSecond, 'WALL')?.lineweight, label).toBe(0.7);
      expect(baseLayer(xrSecond, 'WALL')?.frozen, label).toBe(false);

      expect(xrOuter.layerOverrides, label).toEqual({
        WALL: { color: '#0000ff' },
        'inner|WALL': { color: '#ff00ff', visible: false },
      });
      expect(xrSecond.layerOverrides, label).toEqual({
        WALL: { color: '#ffffff', frozen: true },
      });

      const outVp = reopened.layouts.find((l) => (l.viewports?.length ?? 0) > 0)?.viewports?.[0];
      expect(outVp?.frozenLayers, label).toEqual(['outer|WALL', 'inner|WALL', 'second|WALL']);
      expect(outVp?.layerOverrides, label).toEqual({
        'inner|DETAIL': { color: '#ff8800' },
        'second|WALL': { color: '#00ff00' },
      });

      // Resetting each Xref gives back its own original base color
      let reset = setXrefLayerProps(reopened, 'outer', ['WALL', 'inner|WALL'], { color: undefined, visible: undefined });
      reset = setXrefLayerProps(reset, 'second', ['WALL'], { color: undefined, frozen: undefined });
      const groups = xrefLayerGroups(reset);
      const findEff = (q: string) => groups.flatMap((g) => g.layers).find((r) => r.qualified === q)!.effective;
      expect(findEff('outer|WALL').color.toLowerCase(), label).toBe(aciToHex(1).toLowerCase());
      expect(findEff('inner|WALL').color.toLowerCase(), label).toBe(aciToHex(3).toLowerCase());
      expect(findEff('inner|WALL').visible, label).toBe(true);
      expect(findEff('second|WALL').color.toLowerCase(), label).toBe(aciToHex(2).toLowerCase());
      expect(findEff('second|WALL').frozen, label).toBe(false);
    }
  });

  it('opens legacy files saved by beta.38 (loose lines) and beta.39/udvikling (v1 XDATA without baseLayers) without silent wrong guesses', async () => {
    const doc = makeHostWithOverriddenPlan();

    // 1) Beta.38 style DXF (no xrefsAsBlocks — loose geometry)
    const beta38Dxf = writeDxf(doc, { xrefsAsBlocks: false });
    const open38 = parseDxf(beta38Dxf, 'beta38.dxf');
    expect(open38.entities.length).toBeGreaterThan(0);

    // 2) Beta.39 / pre-fix udvikling style DXF: strip baseLayers from DESK2D XDATA
    const newDxf = writeDxf(doc, { xrefsAsBlocks: true });
    const legacyDxf = newDxf.replace(
      /(1001\r?\nDESK2D\r?\n)((?:1000\r?\n[^\r\n]+\r?\n)+)/g,
      (_m, hdr: string, body: string) => {
        const chunks = [...body.matchAll(/1000\r?\n([^\r\n]+)\r?\n/g)].map((r) => r[1]);
        const joined = chunks.join('');
        if (!joined.startsWith('{')) return hdr + body;
        const parsed = JSON.parse(joined);
        if (parsed?.v === 1 && parsed.xref) {
          delete parsed.xref.baseLayers;
          delete parsed.xref.basePartial;
          const json = JSON.stringify(parsed).replace(/[\u0020\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
          const out: string[] = [];
          for (let i = 0; i < json.length; i += 255) out.push(`1000\n${json.slice(i, i + 255)}\n`);
          return hdr + out.join('');
        }
        return hdr + body;
      },
    );
    expect(legacyDxf).not.toContain('baseLayers');
    const openLegacy = parseDxf(legacyDxf, 'beta39.dxf');
    const xr = xrefByName(openLegacy, 'plan');
    expect(xr).toBeDefined();
    expect(xr.layerOverrides?.WALL?.color).toBe('#0000ff');
    // Without baseLayers in the file, it uses the best data present (the helper layer), never fabricates a random guess
    expect(baseLayer(xr, 'WALL')?.color.toLowerCase()).toBe('#0000ff');
    expect(baseLayer(xr, 'WALL')?.locked).toBe(true);
    expect(baseLayer(xr, 'WALL')?.printable).toBe(false);
    expect(openLegacy.layers.some((l) => l.name.includes('$0$'))).toBe(false);
  });

  it('keeps an Xref with 600 layers under the 16 KB XDATA cap while still preserving overridden base layers', async () => {
    const bigRef = createBlankDocument('big', 'mm');
    const layers: Layer[] = [
      ...bigRef.layers.filter((l) => l.name === '0'),
      ...Array.from({ length: 600 }, (_, i) =>
        makeLayer(`LAYER_${String(i).padStart(3, '0')}`, 1 + (i % 7), aciToHex(1 + (i % 7)), {
          lineweight: i % 2 === 0 ? 0.35 : 0.5,
          locked: i === 5,
          printable: i !== 7,
        }),
      ),
    ];
    bigRef.layers = layers;
    bigRef.entities = layers.slice(1, 20).map((l, i) => makeLine(bigRef, `b-${i}`, l.name, i * 5));

    let host = createBlankDocument('bighost', 'mm');
    host = attach(host, bigRef, 'big.dxf');
    // Put all 600 layers on the Xref (most empty) and override two of them
    host = {
      ...host,
      entities: host.entities.map((e) =>
        e.type === 'xref' ? { ...e, layers: layers.slice(1) } : e,
      ),
    };
    host = setXrefLayersByName(host, ['big|LAYER_000'], { color: '#0000ff' });
    host = setXrefLayersByName(host, ['big|LAYER_005'], { visible: false });

    const backDxf = dxfRoundTrip(host);
    const xrDxf = xrefByName(backDxf, 'big');
    expect(xrDxf).toBeDefined();
    expect(xrDxf.layers?.length).toBe(600);
    expect(baseLayer(xrDxf, 'LAYER_000')?.color.toLowerCase()).toBe(aciToHex(1).toLowerCase());
    expect(baseLayer(xrDxf, 'LAYER_005')?.visible).toBe(true);
    expect(baseLayer(xrDxf, 'LAYER_005')?.locked).toBe(true);
    expect(baseLayer(xrDxf, 'LAYER_599')).toBeDefined();
    expect(xrDxf.layerOverrides).toEqual({
      LAYER_000: { color: '#0000ff' },
      LAYER_005: { visible: false },
    });

    const backDwg = await dwgRoundTrip(host);
    const xrDwg = xrefByName(backDwg, 'big');
    expect(xrDwg).toBeDefined();
    expect(xrDwg.layers?.length).toBe(600);
    expect(baseLayer(xrDwg, 'LAYER_000')?.color.toLowerCase()).toBe(aciToHex(1).toLowerCase());
    expect(baseLayer(xrDwg, 'LAYER_005')?.visible).toBe(true);
    expect(baseLayer(xrDwg, 'LAYER_599')).toBeDefined();
  });

  it('keeps .f2d, XBIND (bind & insert), unload/load and reload working as before', async () => {
    const start = makeHostWithOverriddenPlan();

    // .f2d unchanged
    const f2d = deserializeProject(serializeProject(start), 'host.f2d');
    expect(baseLayer(xrefByName(f2d, 'plan'), 'WALL')?.color.toLowerCase()).toBe(aciToHex(1).toLowerCase());
    expect(baseLayer(xrefByName(f2d, 'plan'), 'EMPTY_NOTES')).toBeDefined();

    // After DWG round-trip: unload/load, reload (VISRETAIN 1 & 0), XBIND bind & insert all work
    const reopened = await dwgRoundTrip(start);
    const xrId = xrefByName(reopened, 'plan').id;

    const unloaded = setXrefGroupLoaded(reopened, xrId, false);
    expect(xrefByName(unloaded, 'plan').loaded).toBe(false);
    const reloaded = reloadXrefEntity(unloaded, xrId, makePlanXrefDoc());
    expect(xrefByName(reloaded, 'plan').loaded).toBe(true);
    expect(xrefByName(reloaded, 'plan').layerOverrides?.WALL?.color).toBe('#0000ff');

    const visRetainOff = {
      ...reopened,
      entities: reopened.entities.map((e) => (e.type === 'xref' ? { ...e, visRetain: false } : e)),
    };
    const resetByReload = reloadXrefEntity(visRetainOff, xrId, makePlanXrefDoc());
    expect(xrefByName(resetByReload, 'plan').layerOverrides).toBeUndefined();
    expect(baseLayer(xrefByName(resetByReload, 'plan'), 'WALL')?.color.toLowerCase()).toBe(aciToHex(1).toLowerCase());

    // XBIND Bind applies effective host override to bound layer plan$0$WALL
    const bound = bindXrefGroup(reopened, xrId, 'bind');
    expect(bound.layers.find((l) => l.name === 'plan$0$WALL')?.color.toLowerCase()).toBe('#0000ff');
    expect(bound.layers.find((l) => l.name === 'plan$0$DOOR')?.visible).toBe(false);
    // XBIND Insert merges WALL into host's cyan WALL and keeps DOOR with effective state
    const inserted = bindXrefGroup(reopened, xrId, 'insert');
    expect(inserted.layers.find((l) => l.name === 'WALL')?.color.toLowerCase()).toBe(aciToHex(4).toLowerCase());
    expect(inserted.layers.find((l) => l.name === 'DOOR')?.visible).toBe(false);
  });

  it('preserves base layers on clipped, unloaded, 0-entity, multi-insertion, non-ASCII, and name-colliding Xrefs across 2 DXF and 2 DWG round-trips', async () => {
    let host = createBlankDocument('edge', 'mm');
    // Pre-existing bound host layer colliding with `plan$0$Væg`
    host.layers = [
      ...host.layers.filter((l) => l.name === '0'),
      makeLayer('plan$0$Væg', 6, aciToHex(6)),
    ];
    host.entities = [makeLine(host, 'h-bound', 'plan$0$Væg', -50)];

    const ref = createBlankDocument('plan', 'mm');
    ref.layers = [
      ...ref.layers.filter((l) => l.name === '0'),
      makeLayer('Væg', 1, aciToHex(1), { linetype: 'DASHED', lineweight: 0.5, locked: true, printable: false }),
      makeLayer('Plan Dør', 2, aciToHex(2), { linetype: 'CENTER', lineweight: 0.35 }),
    ];
    ref.entities = [makeLine(ref, 'r-v', 'Væg', 0), makeLine(ref, 'r-d', 'Plan Dør', 10)];

    host = attach(host, ref, 'plan.dxf', { x: 0, y: 0 });
    // Second insertion of same Xref, clipped
    host = attach(host, ref, 'plan.dxf', { x: 100, y: 0 });
    // Third Xref: unloaded + 0 entities + only empty layers in its own table
    const emptyXref: XrefEntity = {
      ...makeBaseProps(host),
      id: 'xr-empty',
      type: 'xref',
      name: 'tom',
      fileName: 'tom.dxf',
      position: { x: 200, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.75,
      loaded: false,
      entities: [],
      layers: [
        makeLayer('TOM_LAG', 3, aciToHex(3), { linetype: 'HIDDEN', lineweight: 0.7, locked: true, printable: false }),
      ],
      layerOverrides: { TOM_LAG: { color: '#0000ff', visible: false } },
    };
    host = {
      ...host,
      entities: [
        ...host.entities.map((e, idx) =>
          e.type === 'xref' && idx === 2
            ? { ...e, clipPolygon: [{ x: 95, y: -5 }, { x: 115, y: -5 }, { x: 115, y: 25 }, { x: 95, y: 25 }] }
            : e,
        ),
        emptyXref,
      ],
    };
    host = setXrefLayersByName(host, ['plan|Væg'], { color: '#0000ff' });
    host = setXrefLayersByName(host, ['plan|Plan Dør'], { visible: false });

    for (const [label, reopened] of [
      ['dxf×2', dxfRoundTrip(dxfRoundTrip(host))],
      ['dwg×2', await dwgRoundTrip(await dwgRoundTrip(host))],
    ] as const) {
      // Pre-existing bound host layer kept untouched; no extra helper layer left behind
      expect(reopened.layers.find((l) => l.name === 'plan$0$Væg')?.colorAci, label).toBe(6);
      expect(reopened.layers.filter((l) => l.name.includes('$0$')).map((l) => l.name), label).toEqual(['plan$0$Væg']);

      const plans = reopened.entities.filter((e): e is XrefEntity => e.type === 'xref' && e.name === 'plan');
      expect(plans, label).toHaveLength(2);
      for (const p of plans) {
        expect(baseLayer(p, 'Væg'), label).toMatchObject({ color: aciToHex(1), colorAci: 1, locked: true, printable: false });
        expect(baseLayer(p, 'Plan Dør'), label).toMatchObject({ color: aciToHex(2), colorAci: 2, visible: true });
        expect(p.layerOverrides, label).toEqual({ 'Væg': { color: '#0000ff' }, 'Plan Dør': { visible: false } });
      }
      expect(plans.some((p) => (p.clipPolygon?.length ?? 0) === 4), label).toBe(true);

      const tom = xrefByName(reopened, 'tom');
      expect(tom, label).toBeDefined();
      expect(tom.loaded, label).toBe(false);
      expect(tom.entities, label).toHaveLength(0);
      expect(baseLayer(tom, 'TOM_LAG'), label).toMatchObject({
        color: aciToHex(3),
        colorAci: 3,
        linetype: 'HIDDEN',
        lineweight: 0.7,
        visible: true,
        locked: true,
        printable: false,
      });
      expect(tom.layerOverrides, label).toEqual({ TOM_LAG: { color: '#0000ff', visible: false } });
    }
  });
});
