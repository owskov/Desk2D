import { describe, expect, it } from 'vitest';
import {
  BlockAttributeDef,
  CadDocument,
  CadEntity,
  createBlankDocument,
  createFloorPlanSample,
  createMechanicalFlangeSample,
  documentBBox,
  InsertEntity,
  Layer,
  makeBaseProps,
} from '@core/index';
import { getLibreDwg } from './reader';
import { parseDwg, writeDwgR2000, writeDwgR2000WithReport } from './index';

/**
 * Optional: set `DESK2D_DWG_TEST_OUT=<dir>` to keep every generated `.dwg` for external black-box
 * validation (e.g. `dwgread -v3` / `dwg2dxf`, AutoCAD, BricsCAD).
 */
const OUT_DIR = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  ?.DESK2D_DWG_TEST_OUT;
async function keep(name: string, bytes: Uint8Array): Promise<void> {
  if (!OUT_DIR) return;
  const fsModName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModName)) as {
    mkdirSync: (p: string, o: { recursive: boolean }) => void;
    writeFileSync: (p: string, d: Uint8Array) => void;
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(`${OUT_DIR.replace(/[\\/]+$/, '')}/${name}`, bytes);
}

const EPS = 1e-6;
const close = (a: number, b: number, eps = EPS) => expect(Math.abs(a - b)).toBeLessThanOrEqual(eps);

function ofType<T extends CadEntity['type']>(doc: CadDocument, type: T): Extract<CadEntity, { type: T }>[] {
  return doc.entities.filter((e) => e.type === type) as Extract<CadEntity, { type: T }>[];
}

async function roundTrip(doc: CadDocument, name: string, opts?: Parameters<typeof writeDwgR2000>[1]) {
  const bytes = writeDwgR2000(doc, opts);
  await keep(name, bytes);
  const res = await parseDwg(bytes, name);
  return { bytes, res };
}

function layer(name: string, color: string, extra: Partial<Layer> = {}): Layer {
  return {
    name,
    color,
    linetype: 'CONTINUOUS' as Layer['linetype'],
    lineweight: 0.35,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
    ...extra,
  };
}

function buildDeskDocument(): CadDocument {
  const doc = createBlankDocument('Kontor', 'mm');
  doc.layers.push(layer('MOEBLER', '#ff0000'));
  const base = { ...makeBaseProps(doc), layer: 'MOEBLER' };
  const plads: BlockAttributeDef = {
    tag: 'PLADS',
    prompt: 'Pladsnummer',
    defaultValue: '?',
    position: { x: 800, y: 400 },
    height: 120,
    rotation: 0,
    align: 'center',
  };
  doc.blocks['SKRIVEBORD'] = {
    name: 'SKRIVEBORD',
    basePoint: { x: 0, y: 0 },
    description: 'Skrivebord 1600x800',
    entities: [
      {
        ...base,
        layer: '0',
        id: 'b-rect',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 1600, y: 0 },
          { x: 1600, y: 800 },
          { x: 0, y: 800 },
        ],
      },
      {
        ...base,
        layer: '0',
        id: 'b-monitor',
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 500, y: 650 },
          { x: 1100, y: 650 },
          { x: 1100, y: 700 },
          { x: 500, y: 700 },
        ],
      },
      { ...base, layer: '0', id: 'b-chair', type: 'circle', center: { x: 800, y: -250 }, radius: 220 },
    ],
    attDefs: [plads],
    dynamicParams: [{ id: 'p1', kind: 'stretch', name: 'Bredde', position: { x: 1600, y: 400 }, axis: 'x' }],
    attrParamLinks: [{ tag: 'PLADS', paramId: 'p1', prop: 'stretchX', baseValue: 1600 }],
    autoWipeout: true,
    wipeoutPadding: 25,
  };
  const ins = (id: string, x: number, y: number, rotation: number, value: string): InsertEntity => ({
    ...base,
    id,
    type: 'insert',
    blockName: 'SKRIVEBORD',
    position: { x, y },
    scaleX: 1,
    scaleY: 1,
    rotation,
    attributes: { PLADS: value },
  });
  doc.entities.push(ins('i1', 0, 0, 0, 'A1'), ins('i2', 3000, 0, Math.PI / 2, 'A2'));
  return doc;
}

describe('writeDwgR2000 — native AutoCAD 2000 (AC1015) binary DWG writer', () => {
  it('writes an AC1015 file header with the 6-record section locator', async () => {
    const bytes = writeDwgR2000(createBlankDocument('Empty', 'mm'));
    await keep('r2000-empty.dwg', bytes);
    expect(new TextDecoder().decode(bytes.slice(0, 6))).toBe('AC1015');
    expect(bytes[0x15]).toBe(6); // section locator record count (RL at 0x15)
    expect(Array.from(bytes.slice(0x61 - 16, 0x61))).toEqual([
      0x95, 0xa0, 0x4e, 0x28, 0x99, 0x82, 0x1a, 0xe5, 0x5e, 0x41, 0xe0, 0x5f, 0x9d, 0x3a, 0x4d, 0x00,
    ]);
  });

  it.each([[20000, false], [20001, false], [40001, true]] as const)(
    'keeps every segment on DWG readback with %i vertices and closed=%s',
    async (count, closed) => {
      const doc = createBlankDocument('Long curve', 'mm');
      const vertices = Array.from({ length: count }, (_, x) => ({
        x, y: x % 23, bulge: x === 19999 || x === count - 1 ? 0.25 : 0,
      }));
      doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', vertices, closed, width: 0.5 });
      const report = writeDwgR2000WithReport(doc);
      await keep('r2000-curve-' + count + '.dwg', report.bytes);
      const res = await parseDwg(report.bytes, 'curve.dwg');
      expect(res.unknownEntityCount).toBe(0);
      const parts = ofType(res.doc, 'polyline');
      expect(parts.length).toBe(Math.ceil((count - 1 + Number(closed)) / 19999));
      expect(report.simplified.polyline ?? 0).toBe(count > 20000 ? 1 : 0);
      let index = 0;
      for (const part of parts) {
        expect(part.closed).toBe(false);
        expect(part.width).toBe(0.5);
        const points = part.vertices;
        const first = index;
        expect(points.every((p, i) => {
          const v = vertices[(first + i) % count];
          return p.x === v.x && p.y === v.y && (i === points.length - 1 || (p.bulge ?? 0) === v.bulge);
        })).toBe(true);
        index += points.length - 1;
      }
      expect(index).toBe(count - 1 + Number(closed));
    },
  );

  it.each([255, 256, 257])('writes R2000 control counts for %i layers and preserves anonymous inserts', async (count) => {
    const doc = createBlankDocument('Tables', 'mm');
    doc.layers = Array.from({ length: count }, (_, i) => layer(i ? 'L' + i : '0', '#0000ff', { visible: i !== 1 }));
    const base = makeBaseProps(doc);
    for (let i = 0; i < count; i++) {
      const name = i < 2 ? '*X' + (i + 1) : 'Part' + i;
      doc.blocks[name] = {
        name, basePoint: { x: 0, y: 0 },
        entities: [{ ...base, id: 'line' + i, type: 'line', p1: { x: i, y: 0 }, p2: { x: i + 1, y: 5 } }],
      };
      doc.entities.push({ ...base, id: 'ref' + i, type: 'insert', blockName: name,
        position: { x: i * 3, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    }
    const { bytes, res } = await roundTrip(doc, 'r2000-tables-' + count + '.dwg');
    // LibreDWG accepts an invalid bit-short here. Check the actual bit-long before the handle stream.
    // The first two objects after CLASSES are BLOCK_CONTROL and LAYER_CONTROL, each with a
    // two-byte size prefix, a one-byte handle, no EED/reactors and a byte-aligned count payload.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const classes = 0x19 + 9;
    const blocks = view.getUint32(classes + 1, true) + view.getUint32(classes + 5, true);
    const layers = blocks + 2 + view.getUint16(blocks, true) + 2;
    for (const [offset, n] of [[blocks, count + doc.layouts.length - 1], [layers, count]]) {
      const encoding = bytes[offset + 9] & 3;
      expect(encoding).toBe(n < 256 ? 1 : 0);
      expect(encoding === 1 ? bytes[offset + 10] : view.getUint32(offset + 10, true)).toBe(n);
    }
    expect(res.recoveredWithError).toBeFalsy();
    expect(res.doc.layers.find(l => l.name === 'L1')).toMatchObject({ visible: false, color: '#0000ff' });
    const inserts = ofType(res.doc, 'insert');
    expect(inserts).toHaveLength(count);
    for (const [i, insert] of inserts.entries()) {
      expect(res.doc.blocks[insert.blockName]?.entities[0]).toMatchObject({ type: 'line', p1: { x: i, y: 0 } });
    }
  });

  it('round-trips every native entity type through GNU LibreDWG', async () => {
    const doc = createBlankDocument('Native', 'mm');
    doc.layers.push(layer('WALLS', '#ff0000'), layer('TXT', '#00ff00', { lineweight: 0.18 }));
    const w = { ...makeBaseProps(doc), layer: 'WALLS' };
    const t = { ...makeBaseProps(doc), layer: 'TXT' };
    doc.entities.push(
      { ...w, id: 'line', type: 'line', p1: { x: 10.125, y: 20.5 }, p2: { x: 210.75, y: -20.25 } },
      { ...w, id: 'circle', type: 'circle', center: { x: 100, y: 120 }, radius: 45.5 },
      {
        ...w,
        id: 'arc',
        type: 'arc',
        center: { x: 200, y: 120 },
        radius: 30,
        startAngle: 0.25,
        endAngle: 2,
        clockwise: false,
      },
      { ...t, id: 'pt', type: 'point', position: { x: 55.5, y: 65.25 } },
      {
        ...w,
        id: 'pl',
        type: 'polyline',
        closed: true,
        width: 2,
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: 100, y: 0, bulge: 0.5 },
          { x: 100, y: 80, bulge: 0 },
          { x: 0, y: 80, bulge: -0.25 },
        ],
      },
      {
        ...t,
        id: 'txt',
        type: 'text',
        position: { x: 25, y: 95 },
        text: 'HALLWAY 2D',
        height: 12,
        rotation: Math.PI / 6,
        align: 'left',
      },
      {
        ...t,
        id: 'txtc',
        type: 'text',
        position: { x: 300, y: 300 },
        text: 'CENTERED',
        height: 5,
        rotation: 0,
        align: 'center',
      },
      {
        ...t,
        id: 'mt',
        type: 'mtext',
        position: { x: 400, y: 200 },
        text: 'Line one\nLine two',
        height: 4,
        width: 80,
        rotation: 0,
        lineSpacing: 1.35,
      },
      {
        ...w,
        id: 'el',
        type: 'ellipse',
        center: { x: 500, y: 500 },
        rx: 60,
        ry: 30,
        rotation: Math.PI / 8,
      },
      {
        ...w,
        id: 'sol',
        type: 'hatch',
        pattern: 'SOLID',
        angle: 0,
        scale: 1,
        loops: [
          [
            { x: 700, y: 0 },
            { x: 750, y: 0 },
            { x: 750, y: 40 },
            { x: 700, y: 40 },
          ],
        ],
      } as CadEntity,
    );

    const { bytes, res } = await roundTrip(doc, 'r2000-native.dwg');
    expect(new TextDecoder().decode(bytes.slice(0, 6))).toBe('AC1015');
    expect(res.version).toBe('AC1015');
    expect(res.recoveredWithError).toBeFalsy();
    const out = res.doc;

    const [line] = ofType(out, 'line');
    close(line.p1.x, 10.125);
    close(line.p1.y, 20.5);
    close(line.p2.x, 210.75);
    close(line.p2.y, -20.25);
    expect(line.layer).toBe('WALLS');

    const [circle] = ofType(out, 'circle');
    close(circle.center.x, 100);
    close(circle.center.y, 120);
    close(circle.radius, 45.5);

    const [arc] = ofType(out, 'arc');
    close(arc.radius, 30);
    close(arc.startAngle, 0.25);
    close(arc.endAngle, 2);

    const [pt] = ofType(out, 'point');
    close(pt.position.x, 55.5);
    close(pt.position.y, 65.25);
    expect(pt.layer).toBe('TXT');

    const [pl] = ofType(out, 'polyline');
    expect(pl.closed).toBe(true);
    expect(pl.vertices).toHaveLength(4);
    close(pl.vertices[1].x, 100);
    close(pl.vertices[1].bulge ?? 0, 0.5);
    close(pl.vertices[3].bulge ?? 0, -0.25);
    close(pl.width ?? 0, 2);

    const texts = ofType(out, 'text');
    const hall = texts.find((x) => x.text === 'HALLWAY 2D')!;
    expect(hall).toBeTruthy();
    close(hall.position.x, 25);
    close(hall.position.y, 95);
    close(hall.height, 12);
    close(hall.rotation, Math.PI / 6);
    const cen = texts.find((x) => x.text === 'CENTERED')!;
    expect(cen.align).toBe('center');
    close(cen.position.x, 300);
    close(cen.position.y, 300);

    const [mt] = ofType(out, 'mtext');
    expect(mt.text).toBe('Line one\nLine two');
    close(mt.position.x, 400);
    close(mt.position.y, 200);
    close(mt.height, 4);
    close(mt.width, 80);

    const [el] = ofType(out, 'ellipse');
    close(el.center.x, 500);
    close(el.center.y, 500);
    close(el.rx, 60);
    close(el.ry, 30);
    close(el.rotation, Math.PI / 8);

    const solids = ofType(out, 'hatch').filter((h) => h.pattern === 'SOLID');
    expect(solids).toHaveLength(1);
    const xs = solids[0].loops[0].map((p) => p.x).sort((a, b) => a - b);
    close(xs[0], 700);
    close(xs[xs.length - 1], 750);
  }, 20000);

  it('keeps layers with color, linetype, lineweight and state; entity color/linetype overrides', async () => {
    const doc = createBlankDocument('Layers', 'mm');
    doc.layers.push(
      layer('RED', '#ff0000', { lineweight: 0.5, linetype: 'DASHED' }),
      layer('HIDDEN_OFF', '#0000ff', { visible: false }),
      layer('FROZEN', '#00ff00', { frozen: true }),
      layer('LOCKED', '#ffff00', { locked: true }),
    );
    const b = makeBaseProps(doc);
    doc.entities.push(
      { ...b, layer: 'RED', id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...b, layer: 'RED', id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 2, y: 2 }, color: '#00ffff', linetype: 'CENTER' },
    );
    const { res } = await roundTrip(doc, 'r2000-layers.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    const byName = new Map(res.doc.layers.map((l) => [l.name, l]));
    expect(byName.get('RED')?.color.toLowerCase()).toBe('#ff0000');
    expect(byName.get('RED')?.linetype.toUpperCase()).toBe('DASHED');
    close(byName.get('RED')!.lineweight, 0.5);
    expect(byName.get('HIDDEN_OFF')?.visible).toBe(false);
    expect(byName.get('FROZEN')?.frozen).toBe(true);
    expect(byName.get('LOCKED')?.locked).toBe(true);
    const lines = ofType(res.doc, 'line');
    const override = lines.find((l) => Math.abs(l.p2.x - 2) < 1e-9)!;
    expect(override.color.toLowerCase()).toBe('#00ffff');
    expect(override.linetype.toUpperCase()).toBe('CENTER');
    const plain = lines.find((l) => Math.abs(l.p2.x - 1) < 1e-9)!;
    expect(plain.color).toBe('BYLAYER');
    expect(res.doc.settings.units).toBe('mm');
  }, 20000);

  it('writes user blocks with ATTDEFs, ATTRIB-carrying INSERTs and Desk2D metadata (SKRIVEBORD)', async () => {
    const doc = buildDeskDocument();
    const { res } = await roundTrip(doc, 'r2000-skrivebord.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    const blk = res.doc.blocks['SKRIVEBORD'];
    expect(blk).toBeTruthy();
    expect(blk.entities.filter((e) => e.type === 'polyline')).toHaveLength(2);
    expect(blk.entities.filter((e) => e.type === 'circle')).toHaveLength(1);

    expect(blk.attDefs).toHaveLength(1);
    const ad = blk.attDefs![0];
    expect(ad.tag).toBe('PLADS');
    expect(ad.prompt).toBe('Pladsnummer');
    expect(ad.defaultValue).toBe('?');
    close(ad.position.x, 800);
    close(ad.position.y, 400);
    close(ad.height, 120);
    close(ad.rotation ?? 0, 0);
    expect(ad.align).toBe('center');
    expect(ad.invisible ?? false).toBe(false);

    const src = doc.blocks['SKRIVEBORD'];
    expect(blk.dynamicParams).toEqual(src.dynamicParams);
    expect(blk.attrParamLinks).toEqual(src.attrParamLinks);
    expect(blk.autoWipeout).toBe(true);
    expect(blk.wipeoutPadding).toBe(25);
    expect(blk.description).toBe('Skrivebord 1600x800');

    const inserts = ofType(res.doc, 'insert').filter((i) => i.blockName === 'SKRIVEBORD');
    expect(inserts).toHaveLength(2);
    const values = inserts.map((i) => i.attributes?.PLADS).sort();
    expect(values).toEqual(['A1', 'A2']);
    const rotated = inserts.find((i) => i.attributes?.PLADS === 'A2')!;
    close(rotated.position.x, 3000);
    close(rotated.rotation, Math.PI / 2);
  }, 20000);

  it('round-trips non-ASCII names and metadata (Danish block names, attribute values)', async () => {
    const doc = buildDeskDocument();
    const blk = doc.blocks['SKRIVEBORD'];
    blk.description = 'Hæve-sænkebord';
    blk.dynamicParams = [{ id: 'p1', kind: 'stretch', name: 'Længde ø', position: { x: 1600, y: 400 }, axis: 'x' }];
    (doc.entities[0] as InsertEntity).attributes = { PLADS: 'Æble' };
    const { res } = await roundTrip(doc, 'r2000-unicode.dwg');
    const back = res.doc.blocks['SKRIVEBORD'];
    expect(back.description).toBe('Hæve-sænkebord');
    expect(back.dynamicParams?.[0].name).toBe('Længde ø');
    const vals = ofType(res.doc, 'insert').map((i) => i.attributes?.PLADS);
    expect(vals).toContain('Æble');
  }, 20000);

  it('writes WBLOCK-style model-space ATTDEFs from opts.modelSpaceAttDefs', async () => {
    const src = buildDeskDocument();
    const wdoc = createBlankDocument('SKRIVEBORD', 'mm');
    wdoc.entities = src.blocks['SKRIVEBORD'].entities.map((e) => ({ ...e }));
    const defs = src.blocks['SKRIVEBORD'].attDefs!;
    const bytes = writeDwgR2000(wdoc, { modelSpaceAttDefs: defs });
    await keep('r2000-wblock.dwg', bytes);
    const res = await parseDwg(bytes, 'wblock.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    expect(ofType(res.doc, 'polyline')).toHaveLength(2);

    // Model-space ATTDEFs are not drawing geometry in Desk2D; inspect the raw LibreDWG database instead.
    const libredwg = await getLibreDwg();
    const ptr = libredwg.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
    expect(ptr).toBeTruthy();
    const { database } = libredwg.convertEx(ptr!);
    libredwg.dwg_free(ptr!);
    const ms = (database.tables.BLOCK_RECORD.entries as unknown as Array<{ name: string; entities?: Array<Record<string, unknown>> }>).find(
      (b) => b.name.toUpperCase() === '*MODEL_SPACE',
    );
    const attdefs = (ms?.entities ?? []).filter((e) => e.type === 'ATTDEF');
    expect(attdefs).toHaveLength(1);
    const a = attdefs[0] as { tag?: string; prompt?: string; text?: { text?: string; textHeight?: number } | string };
    expect(a.tag).toBe('PLADS');
    expect(a.prompt).toBe('Pladsnummer');
  }, 20000);

  it.each([
    ['floor plan', createFloorPlanSample],
    ['mechanical flange', createMechanicalFlangeSample],
  ])('exports the %s sample and reads it back with matching extents', async (label, factory) => {
    const doc = factory();
    const { res } = await roundTrip(doc, `r2000-sample-${label.replace(/\s+/g, '-')}.dwg`);
    expect(res.recoveredWithError).toBeFalsy();
    expect(res.doc.entities.length).toBeGreaterThan(0);
    const a = documentBBox(doc);
    const b = documentBBox(res.doc);
    const span = Math.max(a.maxX - a.minX, a.maxY - a.minY);
    for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
      expect(Math.abs(a[k] - b[k])).toBeLessThanOrEqual(span * 0.05 + 1e-6);
    }
  }, 30000);

  it('handles multi-page object maps and objects larger than 32 KB', async () => {
    const doc = createBlankDocument('Stress', 'mm');
    const b = makeBaseProps(doc);
    for (let i = 0; i < 3000; i++) {
      doc.entities.push({ ...b, id: `l${i}`, type: 'line', p1: { x: i, y: 0 }, p2: { x: i, y: 10 + (i % 7) } });
    }
    const longText = Array.from({ length: 1400 }, (_, i) => `Row ${i} of a very long note`).join('\n');
    doc.entities.push({
      ...b,
      id: 'big',
      type: 'mtext',
      position: { x: 0, y: -50 },
      text: longText,
      height: 2.5,
      width: 200,
      rotation: 0,
      lineSpacing: 1,
    });
    const { res } = await roundTrip(doc, 'r2000-stress.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    expect(ofType(res.doc, 'line')).toHaveLength(3000);
    const [mt] = ofType(res.doc, 'mtext');
    expect(mt.text).toBe(longText);
  }, 30000);

  it('lowers complex entities (dimension, spline, pattern hatch, table) to primitives without crashing', async () => {
    const doc = createFloorPlanSample();
    const b = makeBaseProps(doc);
    doc.entities.push(
      {
        ...b,
        id: 'sp',
        type: 'spline',
        closed: false,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 20 },
          { x: 30, y: -5 },
          { x: 50, y: 10 },
        ],
      } as CadEntity,
      { ...b, id: 'xl', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } as CadEntity,
    );
    const { res } = await roundTrip(doc, 'r2000-lowered.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    expect(ofType(res.doc, 'polyline').length).toBeGreaterThan(0);
  }, 30000);

  it('writes every layout as its own paper-space layout (*Paper_Space, *Paper_Space0, …) and reads them back', async () => {
    const doc = createBlankDocument('Sheets', 'mm');
    const b = makeBaseProps(doc);
    doc.layouts[0].paperEntities = [{ ...b, id: 'p1', type: 'line', p1: { x: 10, y: 10 }, p2: { x: 400, y: 10 } }];
    doc.layouts[1].paperEntities = [
      { ...b, id: 'p2', type: 'circle', center: { x: 100, y: 100 }, radius: 25 },
      { ...b, id: 'p3', type: 'text', position: { x: 20, y: 180 }, text: 'SHEET 2', height: 5, rotation: 0, align: 'left' },
    ];
    doc.layouts.push({
      ...doc.layouts[1],
      id: 'layout-3',
      name: 'Detail A',
      paperSize: 'A4',
      orientation: 'portrait',
      paperEntities: [
        {
          ...b,
          id: 'p4',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 10, y: 10 },
            { x: 200, y: 10 },
            { x: 200, y: 287 },
          ],
        },
      ],
    });
    doc.entities.push({ ...b, id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } });
    const { bytes, res } = await roundTrip(doc, 'r2000-layouts.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    expect(res.doc.layouts.map((l) => l.name)).toEqual(['Layout 1 (A3)', 'Layout 2 (A4)', 'Detail A']);
    expect(res.doc.layouts.map((l) => (l.paperEntities ?? []).map((e) => e.type).sort())).toEqual([
      ['line'],
      ['circle', 'text'],
      ['polyline'],
    ]);
    expect(res.doc.layouts.map((l) => [l.paperSize, l.orientation])).toEqual([
      ['A3', 'landscape'],
      ['A4', 'landscape'],
      ['A4', 'portrait'],
    ]);
    // Paper-space geometry never leaks into model space.
    expect(res.doc.entities.map((e) => e.type)).toEqual(['line']);

    const libredwg = await getLibreDwg();
    const ptr = libredwg.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
    const { database } = libredwg.convertEx(ptr!);
    libredwg.dwg_free(ptr!);
    const names = (database.tables.BLOCK_RECORD.entries as unknown as Array<{ name: string }>).map((r) => r.name.toUpperCase());
    expect(names).toEqual(expect.arrayContaining(['*PAPER_SPACE', '*PAPER_SPACE0', '*PAPER_SPACE1']));
  }, 20000);

  it('writeDwgR2000WithReport counts skipped and simplified objects by type', async () => {
    const doc = createBlankDocument('Report', 'mm');
    const b = makeBaseProps(doc);
    doc.entities.push(
      { ...b, id: 'ok', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
      {
        ...b,
        id: 'sp',
        type: 'spline',
        closed: false,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 20 },
          { x: 30, y: -5 },
        ],
      } as CadEntity,
      {
        ...b,
        id: 'h',
        type: 'hatch',
        pattern: 'SOLID',
        angle: 0,
        scale: 1,
        loops: [
          [
            { x: 0, y: 0 },
            { x: 5, y: 0 },
            { x: 5, y: 5 },
          ],
        ],
      } as CadEntity,
      { ...b, id: 'xl', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } as CadEntity,
      // Malformed: no vertex list -> cannot be converted
      { ...b, id: 'bad', type: 'polyline', closed: false } as unknown as CadEntity,
    );
    const report = writeDwgR2000WithReport(doc);
    expect(report.skipped).toBe(1);
    expect(report.skippedByType).toEqual({ polyline: 1 });
    expect(report.simplified).toEqual({ spline: 1, hatch: 1, xline: 1 });
    await keep('r2000-report.dwg', report.bytes);
    const res = await parseDwg(report.bytes, 'report.dwg');
    expect(res.recoveredWithError).toBeFalsy();
    expect(ofType(res.doc, 'line').length).toBeGreaterThanOrEqual(2);
    // writeDwgR2000 is the same writer without the report.
    expect(writeDwgR2000(doc).length).toBe(report.bytes.length);
  });
});
