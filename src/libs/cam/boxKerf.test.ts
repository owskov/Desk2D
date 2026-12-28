import { describe, expect, it } from 'vitest';
import { createBlankDocument, entityBBox, makeBaseProps, translateEntity, type CadDocument } from '@core/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildFingerBox, defaultFingerBoxParams, fingerBoxEntities } from '../laser/fingerBox';
import { analyzeCamContours, applyKerfToolpathPlan, exportDocumentToGcode, findKerfPathsFor,
  getKerfPaths, planKerfToolpaths } from './camOps';
import { sheetCutFile } from './kerfCutFile';
import { nestSheetsOnlyDoc } from './nestExport';
import { nestParts2D } from './nestingEngine';
import { sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';

function box(kerf = 3, mixed = true) {
  const d = createBlankDocument('Box', 'mm');
  const b = buildFingerBox({ ...defaultFingerBoxParams('mm'), width: 240, depth: 160, height: 100,
    thickness: 6, kerf, fingerWidth: 12 }, 'mm');
  d.entities.push(...fingerBoxEntities(b, d, { x: 0, y: 0 }, { names: { bottom: 'Bottom', top: 'Lid', front: 'Front', back: 'Back', left: 'Left', right: 'Right' } }));
  if (mixed) d.entities.push({ ...makeBaseProps(d), type: 'polyline', id: 'rect', closed: true,
    vertices: [{ x: 900, y: 10 }, { x: 1000, y: 10 }, { x: 1000, y: 60 }, { x: 900, y: 60 }] });
  return d;
}

const expected = ['103x53', '175x115', '175x115', '255x115', '255x115', '255x175', '255x175'];
const size = (w: number, h: number) => [Math.max(w, h), Math.min(w, h)].map(n => +n.toFixed(3)).join('x');
function sizes(d: CadDocument) {
  return d.entities.map(e => {
    const b = entityBBox(e, d);
    return size(b.maxX - b.minX, b.maxY - b.minY);
  }).sort();
}
function verify(d: CadDocument, want = expected) {
  const source = analyzeCamContours(d).contours.map(c => c.id);
  const ids = [...findKerfPathsFor(d, source).values()];
  expect(ids).toHaveLength(want.length);
  const nc = exportDocumentToGcode(d, ids, { units: 'mm', cutDepth: 6, toolDiameter: 3, holdingTabs: 0 });
  expect(nc.error).toBeUndefined();
  const deeper = exportDocumentToGcode(d, ids, { units: 'mm', cutDepth: 7.5, stockThickness: 6, toolDiameter: 3, stepDown: 1.5, holdingTabs: 2 });
  expect(deeper.error).toBeUndefined();
  expect(deeper.gcode.match(/G1 Z-4.5 F\d+ ; Holding tab/g)).toHaveLength(4 * want.length);
  const paths = nc.gcode.split(/; Path \d+ /).slice(1);
  expect(paths.map(p => {
    const points = [...p.matchAll(/^G[123] X([-\d.]+) Y([-\d.]+)/gm)];
    const span = (k: number) => Math.max(...points.map(m => +m[k])) - Math.min(...points.map(m => +m[k]));
    return size(span(1), span(2));
  }).sort()).toEqual(want);
  const file = { ...d, entities: d.entities.filter(e => ids.includes(e.id)), layouts: [] };
  expect(sizes(parseDxf(writeDxf(file)))).toEqual(want);
}

describe('Box Maker with other cut paths', () => {
  it('uses the six plates as paths and offsets only the plain rectangle, even on repeat', () => {
    verify(box(3, false), expected.slice(1));
    for (const width of [0, 3]) {
      let d = box(width);
      for (let run = 0; run < 2; run++) {
        const plan = planKerfToolpaths(d, undefined, 3);
        expect(plan.result.createdEntities).toHaveLength(width ? 1 : 7);
        d = applyKerfToolpathPlan(d, plan);
        verify(d);
      }
    }
  });
  it('keeps the same seven paths after F2D exchange', () => {
    const d = box();
    const cut = applyKerfToolpathPlan(d, planKerfToolpaths(d, undefined, 3));
    const back = deserializeProject(serializeProject(cut));
    expect(planKerfToolpaths(back, undefined, 3).alreadyKerfIds).toHaveLength(6);
    verify(back);
  });
  it('keeps plate sizes and assigns every path to one local sheet', () => {
    const d = box();
    const nested = nestParts2D(d, d.entities.map(e => e.id), { sheetWidth: 450, sheetHeight: 300, spacing: 10, sheetMargin: 10 }).doc;
    const packed = nested.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
    const cut = applyKerfToolpathPlan(nested, planKerfToolpaths(nested, packed, 3));
    expect(sheetCutFile(nestSheetsOnlyDoc(nested)).error).toBe('missing');
    const wrong = applyKerfToolpathPlan(nested, planKerfToolpaths(nested, packed, 3.01));
    expect(sheetCutFile(nestSheetsOnlyDoc(wrong)).error).toBe('width');
    const sheets = nestSheetsOnlyDoc(cut);
    expect(sizes(parseDxf(writeDxf(sheetCutFile(sheets).doc!)))).toEqual(expected);
    const moved = { ...cut, entities: cut.entities.map(e => e.camKerf ? { ...translateEntity(e, 0.01, 0), id: e.id } : e) };
    expect(sheetCutFile(nestSheetsOnlyDoc(moved)).error).toBe('stale');
    const ids = [...findKerfPathsFor(sheets, packed).values()];
    const split = splitCutByNestSheet(sheets, ids);
    expect(split.rest).toEqual([]);
    expect(split.sheets.length).toBeGreaterThan(1);
    expect(split.sheets.flatMap(sh => {
      const local = sheetLocalCutDoc(sheets, sh.ids, sh.origin);
      const file = { ...local, entities: local.entities.filter(e => sh.ids.includes(e.id)) };
      const want = sizes(file);
      expect(exportDocumentToGcode(local, sh.ids, { cutDepth: 6, toolDiameter: 3 }).pathCount).toBe(want.length);
      return want;
    }).sort()).toEqual(expected);
  });
  it('writes the actual toolpath once for a cut-only sheet without Box Maker parts', () => {
    const d = box();
    d.entities = d.entities.filter(e => e.id === 'rect');
    const nested = nestParts2D(d, ['rect'], { sheetWidth: 450, sheetHeight: 300, spacing: 10, sheetMargin: 10 }).doc;
    const packed = nested.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
    const sheets = nestSheetsOnlyDoc(applyKerfToolpathPlan(nested, planKerfToolpaths(nested, packed, 3)));
    expect(sizes(parseDxf(writeDxf(sheetCutFile(sheets, true).doc!)))).toEqual(['103x53']);
    expect(sheets.entities.some(e => e.camKerf?.sheetOffset)).toBe(true);
    expect(sheetCutFile(sheets).doc).toBe(sheets);
  });
  it('does not exempt a missing, moved or stale rectangle', () => {
    const d = box();
    expect(getKerfPaths(d).has('rect')).toBe(false);
    const cut = applyKerfToolpathPlan(d, planKerfToolpaths(d, undefined, 3));
    for (const id of ['rect', getKerfPaths(cut).get('rect')!.kerfId]) {
      const moved = { ...cut, entities: cut.entities.map(e => e.id === id ? { ...translateEntity(e, 0.01, 0), id } : e) };
      expect(getKerfPaths(moved).get('rect')?.fresh).toBe(false);
    }
  });
});
