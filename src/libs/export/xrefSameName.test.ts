import { describe, expect, it } from 'vitest';
import {
  bindXrefGroup, createBlankDocument, createXrefWithLinetypes, makeBaseProps,
  reloadXrefEntity, xrefLayerGroups, type CadDocument, type XrefEntity,
} from '@core/index';
import { clipboardUnitsOf, planPasteUnits } from '@core/pasteUnits';
import { parseDwg } from '@dwg/reader';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { serializeDrawingDwg } from './drawingDwg';
import { planXrefReloads } from '@core/xrefLayerTable';
import { deserializeProject, serializeProject } from './projectIO';

function plan(unit: 'in' | 'mm', length = unit === 'in' ? 12 : 304.8) {
  const d = createBlankDocument('Plan', unit);
  d.entities = [{ ...makeBaseProps(d), type: 'line', p1: { x: 0, y: 0 }, p2: { x: length, y: 0 } }];
  return d;
}

function attach(host: CadDocument, src: CadDocument): CadDocument {
  const { factor } = planPasteUnits(clipboardUnitsOf(src.settings), host.settings, undefined, 'XATTACH');
  const { xref } = createXrefWithLinetypes(host, src, 'Plan.dxf', { x: 0, y: 40 * host.entities.length }, factor);
  return { ...host, entities: [...host.entities, xref] };
}

function widths(doc: CadDocument) {
  return doc.entities.map((e) => {
    if (e.type !== 'xref' && e.type !== 'insert') throw Error(e.type);
    const line = (e.type === 'xref' ? e.entities : doc.blocks[e.blockName].entities)[0];
    if (line.type !== 'line') throw Error(line.type);
    return Number(((line.p2.x - line.p1.x) * e.scaleX).toFixed(6));
  });
}

it('skips ambiguous groups and duplicate input names without blocking other reloads', () => {
  const host = attach(attach(createBlankDocument(), plan('in')), plan('mm'));
  const groups = xrefLayerGroups(host);
  const other = { ...groups[0], name: 'Section', fileName: 'sub/Section.dxf' };
  const files = [{ name: 'PLAN.dxf' }, { name: 'section.dxf' }];
  const result = planXrefReloads([...groups, other], files);
  expect(result.matches).toEqual([{ group: other, file: files[1] }]);
  expect(result.ambiguous).toEqual(['Plan', 'Plan_mm']);
  expect(planXrefReloads([other], [files[1], { name: 'Section.DXF' }]).ambiguous).toEqual(['Section']);
  expect(planXrefReloads([other], [files[0]]).unknown).toEqual(['PLAN.dxf']);
});

describe.each([['in', 'mm'], ['mm', 'in']] as const)('same file name: %s then %s', (one, two) => {
  it('keeps content and units separate across reload, exchange and both bind modes', async () => {
    const host = attach(attach(createBlankDocument(), plan(one)), plan(two));
    expect(widths(host)).toEqual([304.8, 304.8]);
    expect(xrefLayerGroups(host).map(g => g.name)).toEqual(['Plan', 'Plan_' + two]);
    const f2d = deserializeProject(serializeProject(host));
    const repeated = attach(attach(f2d, plan(two)), plan(one));
    expect(xrefLayerGroups(repeated).map(g => g.ids.length)).toEqual([2, 2]);
    for (const doc of [host, f2d, parseDxf(writeDxf(host, { xrefsAsBlocks: true })), (await parseDwg(serializeDrawingDwg(host).bytes, 'test.dwg')).doc]) {
      expect(widths(doc)).toEqual([304.8, 304.8]);
      expect(xrefLayerGroups(doc)).toHaveLength(2);
      const [a, b] = doc.entities as XrefEntity[];
      expect(widths(reloadXrefEntity(doc, b.id, plan(one)))).toEqual([304.8, 304.8]);
      const reload = reloadXrefEntity(doc, b.id, plan(two, two === 'mm' ? 152.4 : 6));
      expect(widths(reload)).toEqual([304.8, 152.4]);
      for (const mode of ['bind', 'insert'] as const) {
        const first = bindXrefGroup(reload, a.id, mode);
        expect(first.entities[1].type).toBe('xref');
        expect(widths(bindXrefGroup(first, b.id, mode))).toEqual([304.8, 152.4]);
      }
    }
  });
});

it('does not silently substitute an older revision, even with equal units or equal raw coordinates', () => {
  let d = attach(createBlankDocument(), plan('in'));
  d = attach(d, plan('in', 6));
  d = attach(d, plan('mm', 12));
  expect(widths(d)).toEqual([304.8, 152.4, 12]);
  expect(xrefLayerGroups(d)).toHaveLength(3);
});
