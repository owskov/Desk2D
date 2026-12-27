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
    expect(measure(raw).undeclaredLosses.length).toBeGreaterThan(0);
    sheet(raw).viewportId = raw.layouts.find(l => l.layoutName === 'Second').viewportId;
    expect(measure(raw, doc).undeclaredLosses.length).toBeGreaterThan(0);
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
