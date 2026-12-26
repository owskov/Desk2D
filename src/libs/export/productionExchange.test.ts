import { expect, it } from 'vitest';
import { bindXrefIntoDocument, createBlankDocument, createXrefFromDocument, makeBaseProps, translateEntity, type CadDocument } from '@core/index';
import { applyKerfToolpathPlan, getKerfPaths, isCamPartCandidate, resolveNestRemnant, inspectNestExport, nestParts2D, nestSheetsOnlyDoc, planKerfToolpaths, splitCutByNestSheet } from '@cam/index';
import { parseDwg } from '@dwg/reader';
import { inspectDxfExport, parseDxf, writeDxf } from '@dxf/index';
import { generateWoodworkingCutList } from '../niche/nicheOps';
import { productionDataDropped } from '@cam/productionExchange';
import { dwgLossQuestion, productionLossNote } from './saveNotice';
import { serializeDrawingDwg } from './drawingDwg';

function blank() {
  const d = createBlankDocument('Test', 'mm');
  d.entities = [{ ...makeBaseProps(d), type: 'polyline', closed: true, id: 'part',
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
    cutListMeta: { material: 'Stål', thickness: 4 } }];
  return d;
}

function twoSheets() {
  return nestParts2D(blank(), ['part'], { sheetWidth: 250, sheetHeight: 200, spacing: 5, sheetMargin: 5,
    quality: 'fast', allowedRotationsDeg: [0, 90, 180, 270], origin: { x: 150, y: 0 },
    drawSheetLabels: true, quantities: { part: 10 } }).doc;
}

for (const [format, reopen] of Object.entries({
  DXF: async (d: CadDocument) => parseDxf(writeDxf(d)),
  DWG: async (d: CadDocument) => (await parseDwg(serializeDrawingDwg(d).bytes, 'test.dwg')).doc,
})) {
  it.each([true, false])(`${format} keeps two sheets through two saves (sheets only %s)`, async only => {
    const original = twoSheets();
    let d = only ? nestSheetsOnlyDoc(original) : original;
    for (let i = 0; i < 2; i++) {
      d = await reopen(d);
      expect(inspectNestExport(d)).toMatchObject({ packedParts: 10, originals: only ? 0 : 1, sheetMarks: only ? 0 : 4 });
      const parts = d.entities.filter(e => e.nestCopy?.role === 'part');
      const split = splitCutByNestSheet(d, parts.map(e => e.id));
      expect(split.sheets.map(s => [s.ids.length, s.origin])).toEqual([
        [6, { x: only ? 0 : 150, y: 0 }], [4, { x: only ? 270 : 420, y: 0 }],
      ]);
      for (const e of parts) expect(e.nestCopy?.sourceIds ?? []).toEqual(only ? [] : [d.entities[0].id]);
    }
  });

  it(`${format} restores compensation from sheets only without extra curves for other programs`, async () => {
    const d = twoSheets();
    const ids = d.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
    const job = applyKerfToolpathPlan(d, planKerfToolpaths(d, ids, 1.5));
    const filtered = nestSheetsOnlyDoc(job);
    expect(filtered.entities.filter(e => !e.camKerf)).toHaveLength(10);
    expect(filtered.entities.filter(e => e.camKerf)).toHaveLength(10);
    expect(writeDxf(filtered).match(/\nLWPOLYLINE\r?\n/g)).toHaveLength(10);
    const first = await reopen(filtered);
    expect(first.entities).toHaveLength(20);
    expect(writeDxf(first).match(/\nLWPOLYLINE\r?\n/g)).toHaveLength(10);
    const back = await reopen(first);
    expect(back.entities.filter(e => e.camKerf)).toHaveLength(10);
    const paths = [...getKerfPaths(back).values()];
    expect(paths.filter(k => k.fresh && k.width === 1.5)).toHaveLength(10);
    expect(splitCutByNestSheet(back, paths.map(k => k.kerfId)).sheets.map(s => s.origin))
      .toEqual([{ x: 0, y: 0 }, { x: 270, y: 0 }]);
  });

  it(`${format} keeps stock on outlines and on single uncut lines`, async () => {
    const d = blank();
    d.entities.push({ ...makeBaseProps(d), id: 'loose', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 215, y: 0 },
      cutListMeta: { partName: 'Ben', thickness: 3, material: 'Alu', quantity: 2, grainAngleDeg: 90 } });
    const back = await reopen(await reopen(d));
    expect(back.entities.map(e => e.cutListMeta)).toEqual(d.entities.map(e => e.cutListMeta));
    expect(generateWoodworkingCutList(back).csv).toEqual(generateWoodworkingCutList(d).csv);
  });

  it(`${format} keeps a fresh 6 mm path linked to the reopened contour`, async () => {
    const d = blank();
    let withPath = applyKerfToolpathPlan(d, planKerfToolpaths(d, ['part'], 6));
    for (let i = 0; i < 2; i++) {
      withPath = await reopen(withPath);
      expect(getKerfPaths(withPath).get(withPath.entities[0].id)).toEqual({ fresh: true, width: 6, kerfId: withPath.entities[1].id });
    }
  });

  it(`${format} keeps inch stock, holes, engraving and bend lines on the right sheet`, async () => {
    const d = blank();
    d.settings.units = 'in';
    const base = makeBaseProps(d);
    d.layers.push(...['ENGRAVE', 'BEND'].map(name => ({ ...d.layers[0], name })));
    d.entities.push(
      { ...base, id: 'hole', type: 'circle', center: { x: 20, y: 20 }, radius: 5 },
      { ...base, id: 'letter', type: 'polyline', layer: 'ENGRAVE', engravingStroke: true, closed: false,
        vertices: [{ x: 40, y: 10 }, { x: 45, y: 15 }, { x: 50, y: 10 }] },
      { ...base, id: 'fold', type: 'line', layer: 'BEND', p1: { x: 55, y: 1 }, p2: { x: 55, y: 49 } },
      { ...base, id: 'rem', type: 'polyline', closed: true,
        vertices: [{ x: 300, y: 10 }, { x: 500, y: 10 }, { x: 500, y: 110 }, { x: 300, y: 110 }] },
      { ...base, id: 'used', type: 'circle', center: { x: 480, y: 90 }, radius: 6 },
    );
    const rem = resolveNestRemnant(d, 'rem');
    if (!rem.ok) throw Error(rem.problem);
    const nested = nestParts2D(d, ['part', 'hole', 'letter', 'fold'], { sheetWidth: 200, sheetHeight: 100,
      spacing: 1, sheetMargin: 2, sheetContour: rem.contour, attachMarkings: true, groupHoles: true, quality: 'fast' }).doc;
    const back = await reopen(await reopen(nested));
    expect(back.settings.units).toBe('in');
    const parts = back.entities.filter(e => e.nestCopy?.role === 'part');
    expect(parts).toHaveLength(4);
    expect(parts.filter(e => e.nestCopy?.mark).map(e => e.layer).sort()).toEqual(['BEND', 'ENGRAVE']);
    expect(parts.some(e => e.type === 'polyline' && e.engravingStroke)).toBe(true);
    for (const e of parts) {
      expect(e.nestCopy!.remnantIds).toEqual(back.entities.slice(4, 6).map(s => s.id));
      if (e.nestCopy?.mark) expect(isCamPartCandidate(back, e)).toBe(false);
    }
    const ids = parts.map(e => e.id);
    expect(generateWoodworkingCutList(back, ids).holeCount).toBe(1);
    expect(planKerfToolpaths(back, ids, 0.125).result).toMatchObject({ outerCompensated: 1, innerCompensated: 1 });
  });

  it(`${format} remaps chains and never refreshes an edited path`, async () => {
    const d = blank(), e = d.entities[0];
    if (e.type !== 'polyline') throw Error();
    d.entities = e.vertices.map((p1, i) => ({ ...makeBaseProps(d), type: 'line', p1, p2: e.vertices[(i + 1) % 4], id: String(4 - i) }));
    const doc = applyKerfToolpathPlan(d, planKerfToolpaths(d, undefined, 6));
    const back = await reopen(doc);
    const link = back.entities.find(p => p.camKerf)!.camKerf!;
    expect(new Set(link.sourceIds)).toEqual(new Set(back.entities.slice(0, 4).map(s => s.id)));
    expect(getKerfPaths(back).get(link.sourceId)?.fresh).toBe(true);
    const moved = { ...back, entities: back.entities.map(p => p.camKerf ? translateEntity(p, 1, 0) : p) };
    expect([...getKerfPaths(await reopen(moved)).values()].map(p => p.fresh)).toEqual([false]);
  });

  it(`${format} does not activate a scaled XREF or its inserted block as host sheets`, async () => {
    const ref = await reopen(twoSheets());
    const host = createBlankDocument('Host', 'mm');
    const xr = createXrefFromDocument(host, ref, 'parts.' + format, { x: 75, y: 100 }, 2, 0.5);
    host.entities = [xr];
    expect(xr.entities.some(e => e.nestCopy || e.camKerf)).toBe(false);
    const inserted = bindXrefIntoDocument(host, xr.id, 'insert');
    expect(inserted.entities[0].type).toBe('insert');
    const out = await reopen(inserted);
    expect(inspectNestExport(out).packedParts).toBe(0);
    expect(Object.values(out.blocks).flatMap(b => b.entities).some(e => e.nestCopy || e.camKerf)).toBe(false);
    expect(inspectNestExport(ref).packedParts).toBe(10);
  });
}

it('only warns about actual losses, before saving and on open', () => {
  const d = twoSheets();
  expect(inspectDxfExport(d).arrayNotice).toBeUndefined();
  expect(serializeDrawingDwg(d).notices).not.toContain(productionLossNote);
  expect(productionDataDropped(parseDxf(writeDxf(d)))).toBe(false);
  const old = blank();
  delete old.entities[0].cutListMeta;
  expect(productionDataDropped(parseDxf(writeDxf(old)))).toBe(false);
  const large = blank();
  large.entities[0].cutListMeta!.material = 'x'.repeat(16000);
  expect(inspectDxfExport(large).arrayNotice).toContain('.f2d');
  expect(dwgLossQuestion(serializeDrawingDwg(large).notices, 'en')?.message).toContain('.f2d');
});

it('warns if the sheets-only source changed after filtering and never writes an extra cutting curve', () => {
  const d = twoSheets();
  const ids = d.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
  const filtered = nestSheetsOnlyDoc(applyKerfToolpathPlan(d, planKerfToolpaths(d, ids, 1.5)));
  const edited = { ...filtered, entities: filtered.entities.map(e => e.id === ids[0] ? translateEntity(e, 0.01, 0) : e) };
  expect(inspectDxfExport(edited).arrayNotice).toContain('.f2d');
  expect(serializeDrawingDwg(edited).notices).toContain(productionLossNote);
  expect(parseDxf(writeDxf(edited)).entities).toHaveLength(10);
  expect(inspectDxfExport(filtered).arrayNotice).toBeUndefined();
  expect(serializeDrawingDwg(filtered).notices).not.toContain(productionLossNote);
});

it('drops the entire set when a layer change breaks a source link after the geometry check', () => {
  const d = twoSheets();
  const ids = d.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
  const job = applyKerfToolpathPlan(d, planKerfToolpaths(d, ids, 1.5));
  for (const drawing of [job, nestSheetsOnlyDoc(job)]) {
    // Layer 0 is now non-printing. All XDATA, handles and vertices are still intact.
    const file = writeDxf(drawing);
    const changed = file.replace(/(\nAcDbLayerTableRecord\r?\n2\r?\n0\r?\n[\s\S]*?\n290\r?\n)1\b/, (_, prefix) => prefix + '0');
    expect(changed).not.toBe(file);
    const reopened = parseDxf(changed);
    expect(reopened.layers.find(l => l.name === '0')?.printable).toBe(false);
    expect(productionDataDropped(reopened)).toBe(true);
    expect(reopened.entities.some(e => e.nestCopy || e.cutListMeta || e.camKerf)).toBe(false);
  }
  const off = { ...job, layers: job.layers.map(l => l.name === '0' ? { ...l, printable: false } : l) };
  expect(inspectDxfExport(off).arrayNotice).toContain('.f2d');
  expect(serializeDrawingDwg(off).notices).toContain(productionLossNote);
});

it('rejects copied, missing, edited and corrupt records without moving the other objects', () => {
  const file = writeDxf(nestSheetsOnlyDoc(twoSheets()));
  const record = /0\r?\nLWPOLYLINE\r?\n[\s\S]+?(?=\r?\n\s*0\r?\nLWPOLYLINE)/;
  const first = file.match(record)![0];
  for (const change of [first + '\n' + first, '', first.replace(/(\n10\r?\n)5\b/, '$1' + '99'),
    first.replace('"x":0', '"x":7'), first.replace('{"v":1', '{!')]) {
    expect(change).not.toBe(first);
    const back = parseDxf(file.replace(first, change));
    expect(productionDataDropped(back)).toBe(true);
    expect(back.entities.some(e => e.nestCopy)).toBe(false);
  }
});
