import { describe, expect, it } from 'vitest';
import { createBlankDocument, entityBBox, makeBaseProps, type CadDocument } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '../dwg/index';
import { buildFingerBox, defaultFingerBoxParams, fingerBoxEntities } from '../laser/fingerBox';
import { analyzeCamContours, applyKerfToolpathPlan, exportDocumentToGcode, findKerfPathsFor,
  planKerfToolpaths } from './camOps';
import { sheetCutFile } from './kerfCutFile';
import { nestSheetsOnlyDoc } from './nestExport';
import { nestParts2D } from './nestingEngine';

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
  const paths = nc.gcode.split(/; Path \d+ /).slice(1);
  expect(paths.map(p => {
    const points = [...p.matchAll(/^G[123] X([-\d.]+) Y([-\d.]+)/gm)];
    const span = (k: number) => Math.max(...points.map(m => +m[k])) - Math.min(...points.map(m => +m[k]));
    return size(span(1), span(2));
  }).sort()).toEqual(want);
  const file = { ...d, entities: d.entities.filter(e => ids.includes(e.id)), layouts: [] };
  expect(sizes(parseDxf(writeDxf(file)))).toEqual(want);
}

describe('Box Maker cutting data in production files', () => {
  it.each(['DXF', 'DWG'])('keeps six plate kerfs and one separate toolpath in %s', async format => {
    const d = box();
    const cut = applyKerfToolpathPlan(d, planKerfToolpaths(d, undefined, 3));
    const back = format === 'DXF' ? parseDxf(writeDxf(cut), 'box.dxf') : (await parseDwg(writeDwgR2000(cut), 'box.dwg')).doc;
    const plan = planKerfToolpaths(back, undefined, 3);
    expect(plan.alreadyKerfIds).toHaveLength(6);
    expect(plan.alreadyKerf).toBe(3);
    expect(plan.result.createdEntities).toHaveLength(1);
    verify(back);
    verify(applyKerfToolpathPlan(back, plan));
  });
  it.each(['DXF', 'DWG'])('writes eight cut paths once across multiple sheets in %s', async format => {
    const d = box();
    d.entities.push({ ...makeBaseProps(d), type: 'polyline', id: 'rect2', closed: true,
      vertices: [{ x: 1200, y: 10 }, { x: 1380, y: 10 }, { x: 1380, y: 90 }, { x: 1200, y: 90 }] });
    const nested = nestParts2D(d, d.entities.map(e => e.id), {
      sheetWidth: 450, sheetHeight: 300, spacing: 10, sheetMargin: 10,
    }).doc;
    const packed = nested.entities.filter(e => e.nestCopy?.role === 'part');
    expect(new Set(packed.map(e => e.nestCopy?.sheet)).size).toBeGreaterThan(1);
    const cut = applyKerfToolpathPlan(nested, planKerfToolpaths(nested, packed.map(e => e.id), 3));
    const file = sheetCutFile(nestSheetsOnlyDoc(cut)).doc!;
    const want = [...expected, '183x83'].sort();
    expect(sizes(file)).toEqual(want);
    const back = format === 'DXF' ? parseDxf(writeDxf(file)) : (await parseDwg(writeDwgR2000(file), 'plates.dwg')).doc;
    expect(sizes(back)).toEqual(want);
  });
});
