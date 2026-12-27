import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { deserializeProject } from '../../src/libs/export/projectIO';
import { serializeDrawingDwg } from '../../src/libs/export/drawingDwg';
import { measureDwgLossCategories, readDwgRawDatabase, verifyDwgRoundTripBidirectional } from './dwgOracle.mjs';

const fixture = fs.readFileSync(new URL('../fixtures/packs/pack-01-golden-lossless/lossless-ac1004.f2d', import.meta.url), 'utf8');
const source = JSON.parse(fixture).document;
const measure = (raw, doc = source) => measureDwgLossCategories(doc, raw);
const view = (raw) => raw.rawEntities.find(e => e.type === 'VIEWPORT');
const sheet = (raw) => raw.layouts.find(l => l.layoutName === 'Layout1');
const paper = (raw) => raw.blocks.find(b => b.handle === sheet(raw).paperSpaceTableId);
const model = (raw) => raw.blocks.find(b => b.name === '*Model_Space');
const roundTrip = (doc) => readDwgRawDatabase(serializeDrawingDwg(doc).bytes);

describe.each(['model', 'paper'])('closed polylines in %s space', space => {
  function drawing(vertices, closed = true) {
    const doc = deserializeProject(fixture);
    const poly = doc.entities.find(e => e.type === 'polyline');
    poly.vertices = vertices;
    poly.closed = closed;
    doc.entities = space === 'model' ? [poly] : [];
    doc.layouts[0].paperEntities = space === 'paper' ? [poly] : [];
    return doc;
  }

  async function compare(left, right, valid, closed = true) {
    const a = drawing(left, closed), b = drawing(right, closed);
    const ra = await roundTrip(a), rb = await roundTrip(b);
    expect(measure(ra, a).undeclaredLosses).toEqual([]);
    expect(measure(rb, b).undeclaredLosses).toEqual([]);
    for (const errors of [measure(ra, b).undeclaredLosses, measure(rb, a).undeclaredLosses]) {
      if (valid) expect(errors).toEqual([]);
      else expect(errors).toContainEqual(expect.stringContaining('Primitive "polyline"'));
    }
  }

  const box = y => [{ x: 1, y }, { x: 101, y }, { x: 101, y: y + 50 }, { x: 1, y: y + 50 }];
  const rotate = v => [...v.slice(1), v[0]];
  const repeat = v => [...v, { ...v[0], bulge: 0 }];

  it.each([0, 1, -10000, 1e9])('preserves short closing segments at y = %s', async y => {
    const corners = box(y);
    for (const nm of [1, 9999, 10000, 10001]) {
      const end = { x: 1, y: (y * 1e6 + nm) / 1e6 };
      const straight = [...corners, end];
      const arc = [...corners, { ...end, bulge: 5 }];
      await compare(arc, straight, false);
      await compare(arc, corners, false);
      await compare(straight, corners, false);
      await compare(arc, rotate(arc), true);
      await compare(straight, rotate(straight), true);
      await compare(arc, repeat(arc), true);
    }
  });

  it('moves and negates each outgoing bulge when reversed', async () => {
    const [a, b, c, d] = box(1);
    const e = { x: 1, y: 1.01 };
    const forward = [a, { ...b, bulge: -0.5 }, c, d, { ...e, bulge: 5 }];
    const reversed = [{ ...a, bulge: -5 }, e, d, { ...c, bulge: 0.5 }, b];
    await compare(forward, reversed, true);
    await compare(repeat(forward), repeat(rotate(reversed)), true);
    await compare(repeat(forward), rotate(repeat(forward)), true);
    await compare(repeat(forward), rotate(repeat(reversed)), true);
    await compare(forward, [{ ...a, bulge: 5 }, ...reversed.slice(1)], false);
    await compare(forward, [a, { ...e, bulge: -5 }, ...reversed.slice(2)], false);
  });

  it('only treats an exact closing repeat without an outgoing arc as redundant', async () => {
    const corners = box(1);
    await compare(corners, repeat(corners), true);
    await compare(corners, repeat(corners), false, false);
    await compare(corners, [...corners, { ...corners[0], bulge: 5 }], false);
    await compare(repeat(corners), [...corners, { ...corners[0], bulge: 0.0005 }], false);
    await compare(repeat(corners), [...corners, { x: 1, y: 1.000001 }], false);
    await compare(corners, rotate(repeat(corners)), false);
    const edge = y => [...corners, { x: 1, y, bulge: 5 }];
    await compare(edge(1), edge(1.01), false);
    await compare(edge(1.01), edge(1.010001), true);
    await compare(edge(1.01), edge(1.02), true);
    await compare(edge(1.01), edge(1.020001), false);
  });
});

describe('inclusive 0.01 mm DWG tolerance', () => {
  const types = ['line', 'circle', 'arc', 'polyline', 'point', 'text'];

  function drawing(x, y) {
    const doc = deserializeProject(fixture);
    const primitives = space => types.map(type => {
      const e = structuredClone(doc.entities.find(entity => entity.type === type));
      e.id = `${space}-${type}`;
      Object.assign(e.p1 ?? e.center ?? e.vertices?.[0] ?? e.position, { x, y });
      return e;
    });
    doc.layouts[0].paperEntities = primitives('paper');
    doc.entities = primitives('model');
    return doc;
  }

  async function check(expected, actual, valid) {
    const raw = await roundTrip(actual);
    expect(measure(raw, actual).undeclaredLosses).toEqual([]);
    const errors = measure(raw, expected).undeclaredLosses;
    if (valid) expect(errors).toEqual([]);
    else {
      for (const space of ['model', 'paper']) {
        for (const type of types) {
          expect(errors).toContainEqual(expect.stringContaining(`(${space}-${type})`));
        }
      }
      expect(errors.filter(e => e.startsWith('Unexpected extra'))).toHaveLength(12);
    }
  }

  // Form the coordinates from integer nanometres, without accumulating binary offsets.
  it.each([0, 1, -1, 100, 10000, 123456789.125, 1e9, -1e9])('checks all six types in both spaces at %s mm', async origin => {
    const at = nm => (origin * 1e6 + nm) / 1e6;
    const base = drawing(origin, origin);
    for (const sign of [-1, 1]) {
      for (const nm of [9999, 10000, 10001]) {
        await check(base, drawing(origin, at(sign * nm)), nm <= 10000);
      }
      await check(base, drawing(at(sign * 6000), at(8000)), true);
      await check(base, drawing(at(sign * 6000), at(8001)), false);
    }
  });

  it('distinguishes adjacent stored coordinates at a large offset', async () => {
    const base = drawing(1e9, 1e9);
    await check(base, drawing(1000000000.0099999, 1e9), true);
    await check(base, drawing(1000000000.01, 1e9), true);
    await check(base, drawing(1000000000.0100001, 1e9), false);
  });

  it.each([
    [0, 0.010000000000000002], [1e-10, 0.01], [1e-200, 0.01],
  ])('rejects an outside distance even if rounding hides it (%s, %s)', async (x, y) => {
    await check(drawing(0, 0), drawing(x, y), false);
  });

  it.each([1.009999, 1.01, 1.010001])('checks radii and text heights of %s mm', async value => {
    const dimensions = size => {
      const doc = drawing(1, 1);
      for (const e of [...doc.entities, ...doc.layouts[0].paperEntities]) {
        if (e.type === 'circle' || e.type === 'arc') e.radius = size;
        if (e.type === 'text') e.height = size;
      }
      return doc;
    };
    const errors = measure(await roundTrip(dimensions(value)), dimensions(1)).undeclaredLosses;
    expect(errors.filter(e => e.includes('geometry missing'))).toHaveLength(value <= 1.01 ? 0 : 6);
  });
});

describe.each(['model', 'paper'])('one-to-one primitive matching in %s space', space => {
  function drawing(ys) {
    const doc = deserializeProject(fixture);
    const lines = ys.map((y, i) => ({
      ...doc.entities[0], id: `line-${i}`, p1: { x: 1, y }, p2: { x: 101, y },
    }));
    doc.entities = space === 'model' ? lines : [];
    doc.layouts[0].paperEntities = space === 'paper' ? lines : [];
    return doc;
  }

  const orders = ['abc', 'acb', 'bac', 'bca', 'cab', 'cba'];
  const heights = { a: 1, b: 1.008, c: 1.016 };
  const ordered = order => drawing([...order].map(k => heights[k]));
  const files = new Map();
  beforeAll(async () => {
    for (const order of orders) files.set(order, await roundTrip(ordered(order)));
  });

  it.each(orders.flatMap(a => orders.map(b => [a, b])))('matches %s against %s', (a, b) => {
    expect(measure(files.get(b), ordered(a)).undeclaredLosses).toEqual([]);
  });

  it('can reassign a chain of occupied candidates without any exact match for the last line', async () => {
    const raw = await roundTrip(drawing([1.008, 1.016, 1.024, 1.032, 1.040]));
    expect(measure(raw, drawing([1.008, 1.016, 1.024, 1.032, 1])).undeclaredLosses).toEqual([]);
  });

  it.each([
    ['equal duplicates', [1, 1, 1], [1, 1, 1], true],
    ['missing duplicate', [1, 1, 1], [1, 1], false],
    ['extra duplicate', [1, 1], [1, 1, 1], false],
    ['one shared candidate for two lines', [1, 1, 1.024], [1.005, 1.020, 1.024], false],
    ['displaced line', [1, 1.008, 1.016], [1.1, 1.008, 1], false],
    ['at tolerance', [0], [0.01], true],
    ['outside tolerance', [0], [0.010001], false],
  ])('checks %s', async (_, expected, actual, valid) => {
    const raw = await roundTrip(drawing(actual));
    const failures = measure(raw, drawing(expected)).undeclaredLosses;
    expect(failures.length === 0).toBe(valid);
  });
});

describe('AC1015 lossless drawing versus native paper space', () => {
  let baseline;
  beforeAll(async () => {
    baseline = await readDwgRawDatabase(serializeDrawingDwg(deserializeProject(fixture)).bytes);
  });

  it('keeps the raw inventory and both directions of the notice check', async () => {
    const { bytes, notices } = serializeDrawingDwg(deserializeProject(fixture));
    const check = await verifyDwgRoundTripBidirectional({ sourceDoc: source, dwgBytes: bytes, uiNoticeLines: notices });
    expect(check.rawReadback).toMatchObject({ header: 'AC1015', entityCount: 11, countsByType: { VIEWPORT: 1, CIRCLE: 1 } });
    expect(check).toMatchObject({ ok: true, measuredCategories: [], reportedCategories: [], undeclaredLosses: [] });
  });

  it('uses each layout’s own link even with reordered raw entities and different sheet sizes', async () => {
    const doc = deserializeProject(fixture);
    doc.layouts.push({ ...doc.layouts[0], id: 'b', name: 'Second', orientation: 'portrait' });
    const raw = await readDwgRawDatabase(serializeDrawingDwg(doc).bytes);
    expect(raw.countsByType.VIEWPORT).toBe(2);
    raw.rawEntities.reverse();
    expect(measure(raw, doc).undeclaredLosses).toEqual([]);
    const inverted = structuredClone(doc);
    inverted.layouts.reverse();
    expect(measure(raw, inverted).undeclaredLosses).toEqual([]);
    for (const l of inverted.layouts) l.orientation = l.orientation === 'portrait' ? 'landscape' : 'portrait';
    expect(measure(await roundTrip(inverted), doc).undeclaredLosses.length).toBeGreaterThan(0);
    expect(measure(raw).undeclaredLosses.length).toBeGreaterThan(0);
    sheet(raw).viewportId = raw.layouts.find(l => l.layoutName === 'Second').viewportId;
    expect(measure(raw, doc).undeclaredLosses.length).toBeGreaterThan(0);
  });

  it('cannot substitute a line in paper space for a missing model line or vice versa', async () => {
    const doc = deserializeProject(fixture);
    const [line] = doc.entities.splice(doc.entities.findIndex(e => e.id === 'e_line1'), 1);
    doc.layouts[0].paperEntities = [line];
    const moved = await roundTrip(doc);
    expect(measure(moved).undeclaredLosses).toContainEqual(expect.stringContaining('e_line1'));
    expect(measure(baseline, doc).undeclaredLosses).toContainEqual(expect.stringContaining('e_line1'));
    expect(measure(moved, doc).undeclaredLosses).toEqual([]);
    doc.entities.push({ ...line, id: 'copy' });
    expect(measure(await roundTrip(doc), doc).undeclaredLosses).toEqual([]);
    expect(measure(baseline, doc).undeclaredLosses).toContainEqual(expect.stringContaining('e_line1'));
  });

  it('checks paper geometry and multiplicity in the named sheet even with expanding model content', async () => {
    const doc = deserializeProject(fixture);
    const line = { ...doc.entities[0], id: 'onPaper', p1: { x: 10, y: 15 }, p2: { x: 77, y: 25 } };
    doc.layouts[0].paperEntities = [line];
    expect(measure(baseline, doc).undeclaredLosses).toContainEqual(expect.stringContaining('onPaper'));
    doc.layouts.push({ ...doc.layouts[0], id: 'b', name: 'Second', paperEntities: [] });
    const raw = await roundTrip(doc);
    expect(measure(raw, doc).undeclaredLosses).toEqual([]);
    doc.layouts[0].paperEntities.push({ ...line, id: 'duplicate' });
    expect(measure(raw, doc).undeclaredLosses).toContainEqual(expect.stringContaining('duplicate'));
    doc.layouts[0].paperEntities.pop();
    line.p1.x++;
    expect(measure(raw, doc).undeclaredLosses).toContainEqual(expect.stringContaining('onPaper'));
    line.p1.x--;
    doc.layouts[0].paperEntities = [];
    doc.entities.push({ type: 'spline' });
    expect(measure(raw, doc).undeclaredLosses).toContainEqual(expect.stringContaining('Unexpected extra entity "LINE"'));
    doc.layouts[1].paperEntities = [line];
    expect(measure(raw, doc).undeclaredLosses).toContainEqual(expect.stringContaining('onPaper'));
  });

  it.each(['A3', 'A2', 'A1', 'A0', 'ArchD', 'Letter', 'A4'])('checks %s against source size and orientation', async size => {
    const doc = deserializeProject(fixture);
    doc.layouts[0].paperSize = size;
    doc.layouts[0].orientation = size === 'A4' ? 'portrait' : 'landscape';
    const raw = await roundTrip(doc);
    expect(measure(raw, doc).undeclaredLosses).toEqual([]);
    expect(measure(raw).undeclaredLosses.length).toBeGreaterThan(0);
    expect(measure(baseline, doc).undeclaredLosses.length).toBeGreaterThan(0);
  });

  it.each([
    { paperSize: 'custom' }, { orientation: 'sideways' }, { paperEntities: [{ type: 'insert' }] },
    { paperEntities: {} }, { viewports: {} },
  ])('explicitly rejects unsupported paper settings or content %j', change => {
    const doc = structuredClone(source);
    Object.assign(doc.layouts[0], change);
    expect(measure(baseline, doc).undeclaredLosses).toContainEqual(expect.stringMatching(/unsupported/i));
  });

  it('does not silently ignore unsupported model content', () => {
    const doc = structuredClone(source);
    doc.entities.push({ type: 'unknown' });
    expect(measure(baseline, doc).undeclaredLosses).toContainEqual(expect.stringContaining('Unsupported model'));
  });

  it('distinguishes an actual user viewport with identical paper geometry', async () => {
    const doc = deserializeProject(fixture);
    doc.layouts[0].viewports = [{ id: 'same', x: 0, y: 0, width: 297, height: 210, scale: 1,
      camera: { x: 148.5, y: 105, zoom: 1 } }];
    const raw = await readDwgRawDatabase(serializeDrawingDwg(doc).bytes);
    const [overall, user] = raw.rawEntities.filter(e => e.type === 'VIEWPORT');
    expect(user).toMatchObject({ width: overall.width, height: overall.height, viewportCenter: overall.viewportCenter });
    expect(measure(raw).undeclaredLosses).toEqual([expect.stringContaining('Unexpected extra entity "VIEWPORT"')]);
    expect(measure(raw, { ...source, entities: [...source.entities, { type: 'spline' }] }).undeclaredLosses)
      .toEqual([expect.stringContaining('Unexpected extra entity "VIEWPORT"')]);
    expect(measure(baseline, doc).measuredCategories).toContain('mview_omitted');
    expect(measure(raw, doc).undeclaredLosses).toEqual([]);
    user.viewportCenter.x += 1;
    expect(measure(raw, doc).undeclaredLosses.length).toBeGreaterThan(0);
    user.viewportCenter.x -= 1;
    sheet(raw).viewportId = user.handle;
    expect(measure(raw, doc).undeclaredLosses).toContainEqual(expect.stringContaining('ambiguous'));
    paper(raw).entities.reverse();
    expect(measure(raw, doc).undeclaredLosses).toContainEqual(expect.stringContaining('ambiguous'));
  });

  it.each([
    ['duplicate raw handle', r => r.rawEntities.push({ ...view(r) })],
    ['duplicate block entry', r => paper(r).entities.push(view(r))],
    ['duplicate layout', r => r.layouts.push({ ...sheet(r) })],
    ['wrong paper minimum', r => { sheet(r).minLimit.x = 10; }],
    ['model layout referencing paper view', r => { r.layouts.find(l => l.layoutName === 'Model').viewportId = view(r).handle; }],
    ['missing zero coordinate', r => { delete model(r).entities[0].startPoint.x; }],
    ['invalid arc radius', r => { r.rawEntities.find(e => e.type === 'ARC').radius = NaN; }],
    ['orphan layout', r => r.layouts.push({ ...sheet(r), handle: 'EA', layoutName: 'Third', paperSpaceTableId: 'EB', viewportId: 'EC' })],
    ['model-only viewport', r => model(r).entities.push({ ...view(r), handle: 'FF', ownerBlockRecordSoftId: model(r).handle })],
    ['model-only line', r => model(r).entities.push({ ...model(r).entities[0], handle: 'FF' })],
    ['wrong model owner', r => { model(r).entities[0].ownerBlockRecordSoftId = paper(r).handle; }],
    ['missing model membership', r => model(r).entities.shift()],
    ['broken model backlink', r => { model(r).layout = 'FFFF'; }],
    ['duplicate membership across spaces', r => paper(r).entities.push(model(r).entities[0])],
    ['cloned model line', r => { model(r).entities[0] = { ...model(r).entities[0] }; }],
    ['duplicate paper block', r => r.blocks.push({ ...paper(r) })],
    ['unproven paper role', r => { r.layouts = []; }],
    ['wrong file version', r => { r.header = 'AC1018'; }],
    ['missing view handle', r => { delete view(r).handle; delete sheet(r).viewportId; }],
    ['missing role', r => { delete sheet(r).viewportId; }],
    ['missing member', r => { paper(r).entities = []; }],
    ['missing overall viewport', r => { r.rawEntities = r.rawEntities.filter(e => e.type !== 'VIEWPORT'); }],
    ['wrong owner', r => { view(r).ownerBlockRecordSoftId = 'FFFF'; }],
    ['wrong layout backlink', r => { paper(r).layout = 'FFFF'; }],
    ['model block', r => { paper(r).name = '*Model_Space'; }],
    ['altered paper height', r => { view(r).height += 1; }],
    ['invalid center', r => { view(r).viewportCenter.x = NaN; }],
    ['extra primitive', r => r.rawEntities.push({ ...r.rawEntities[0], handle: 'FFFF' })],
    ['missing primitive', r => r.rawEntities.shift()],
    ['changed radius', r => { r.rawEntities.find(e => e.type === 'CIRCLE').radius += 1; }],
  ])('rejects %s', (_, mutate) => {
    const raw = structuredClone(baseline);
    mutate(raw);
    expect(measure(raw).undeclaredLosses.length).toBeGreaterThan(0);
  });
});
