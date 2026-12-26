import { describe, expect, it } from 'vitest';
import { measureWork, workOrigin } from './camWorkZero';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { applyKerfToolpathPlan, planKerfToolpaths, exportDocumentToGcode, simulateGcodeToolpath } from './camOps';
import { nestParts2D } from './nestingEngine';
import { cutExtent, sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';

function plate() {
  const doc = createBlankDocument('Offset plate');
  doc.settings.units = 'mm';
  for (const [i, x, y, w, h] of [[1, 508, 254, 254, 127], [2, 540, 280, 50.8, 50.8]]) {
    doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', id: String(i), closed: true,
      vertices: [{ x, y }, { x: x+w, y }, { x: x+w, y: y+h }, { x, y: y+h }] });
  }
  doc.entities.push({ ...makeBaseProps(doc), type: 'circle', id: '3', center: { x: 660, y: 310 }, radius: 4 });
  return doc;
}

describe.each(['mm', 'in'] as const)('Work zero and cutout bridges in %s', (units) => {
  const k = units === 'mm' ? 1 : 1 / 25.4;
  const settings = { units, cutDepth: 12.7*k, toolDiameter: 3.175*k, holdingTabs: 2 };
  it('preserves every byte of the old program without new choices', async () => {
    const { gcode } = exportDocumentToGcode(plate(), undefined, settings);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(gcode));
    expect(Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('')).toBe(units === 'mm' ? 'ae084f2d522a946d18db494568554782bc8f3426c6874f161a5c733cc56940d3' : '10dc3ce1f1124b07e6939e09bcddfdf594a306cf1cc3c9ba3d7f3c77fe815602');
  });
  it('moves cuts to the chosen origin, marks order and lifts only at real bridges', () => {
    const { gcode, error } = exportDocumentToGcode(plate(), undefined, {
      ...settings, workZero: { x: 508, y: 254, name: 'bottomLeft' }, innerTabs: new Set(['2']),
      tabWidth: 6.35*k, tabHeight: 1.27*k,
    });
    expect(error).toBeUndefined();
    expect(gcode).toContain('XY zero: lower left');
    const sim = simulateGcodeToolpath(gcode);
    expect(cutExtent(sim.segments)).toEqual({ minX: 0, minY: 0, maxX: 254*k, maxY: 127*k });
    const raised = sim.segments.filter(s => s.tab);
    expect(raised.map(s => s.path)).toEqual([2, 2, 3, 3]);
    for (const s of raised) {
      expect(s.zTo).toBeCloseTo(-11.43*k, 3);
      expect(Math.hypot(s.to.x-s.from.x, s.to.y-s.from.y)).toBeCloseTo(9.525*k, 2);
    }
    expect(gcode.match(/Holding tab/g)).toHaveLength(4);
  });
  it('refuses impossible spans instead of clipping the requested bridge', () => {
    const result = exportDocumentToGcode(plate(), undefined, {
      ...settings, innerTabs: new Set(['2']), tabWidth: 80*k,
    });
    expect(result.gcode).toBe('');
    expect(result.error).toBeTruthy();
  });
});

it('locates all six datums on the original plate and identifies only the large cutout', () => {
  const { box, loose } = measureWork(plate(), ['1','2','3'], new Map(), 3.175, 1);
  expect(loose.map(o => o.id)).toEqual(['2']);
  for (const [name, x, y] of [
    ['bottomLeft',508,254], ['bottomRight',762,254], ['topLeft',508,381],
    ['topRight',762,381], ['center',635,317.5], ['drawing',0,0],
  ] as const) {
    expect(workOrigin(box!, name)).toEqual({ name, x, y });
  }
});

it('keeps bridges on a circular cutout above the underside, even with spoilboard allowance', () => {
  const doc = plate();
  doc.entities[1] = { ...makeBaseProps(doc), type: 'circle', id: '2', center: { x: 559, y: 305 }, radius: 25.4 };
  const result = exportDocumentToGcode(doc, undefined, {
    cutDepth: 0.25, stockThickness: 0.24, toolDiameter: 0.125, units: 'in', innerTabs: new Set(['2']),
    workZero: { x: 508, y: 254, name: 'bottomLeft' }, tabWidth: 0.16, tabHeight: 0.06,
  });
  expect(result.error).toBeUndefined();
  expect(result.gcode.match(/Holding tab/g)).toHaveLength(2);
  const tabs = simulateGcodeToolpath(result.gcode).segments.filter(s => s.tab);
  expect(tabs.length).toBeGreaterThan(2);
  expect(tabs.every(s => s.path === 2 && s.zTo === -0.18)).toBe(true);
});

it('does not put a tab across the corner of a square', () => {
  const { gcode } = exportDocumentToGcode(plate(), undefined, {
    cutDepth: 6, toolDiameter: 3, innerTabs: new Set(['2']), tabWidth: 5, tabHeight: 1.2,
  });
  const tabs = simulateGcodeToolpath(gcode).segments.filter(s => s.tab);
  expect(tabs).toHaveLength(2);
  for (const { from, to } of tabs) {
    expect(Math.hypot(to.x-from.x, to.y-from.y)).toBeCloseTo(8);
    for (const p of [from, to]) {
      for (const x of [540,590.8]) for (const y of [280,330.8]) expect(Math.hypot(p.x-x,p.y-y)).toBeGreaterThan(1.49);
    }
  }
});

it('measures a downloaded-style inch program from the chosen corner, including curved bridges', () => {
  const doc = createBlankDocument('Two concentric circles');
  doc.settings.units = 'in';
  for (const radius of [3, 1]) doc.entities.push({
    ...makeBaseProps(doc), type: 'circle', id: String(radius), center: { x: 5, y: 5 }, radius,
  });
  const result = exportDocumentToGcode(doc, undefined, {
    cutDepth: 0.25, stockThickness: 0.24, toolDiameter: 0.125, units: 'in', innerTabs: new Set(['1']),
    workZero: { x: 2, y: 2, name: 'bottomLeft' }, holdingTabs: 2,
  });
  expect(result.gcode).toContain('G0 X4 Y3');
  expect(result.gcode).toContain('G0 X6 Y3');
  expect(result.gcode).toContain('G1 Z-0.18');
});

it.each(['G20', 'G21'])('measures exact travel and cut limits between arc samples in %s', unit => {
  for (const move of ['G2', 'G3']) {
    const sim = simulateGcodeToolpath(`${unit}\nG90\nG0 X3 Y4\n${move} X3 Y4 I-3 J-4 F90`);
    const bounds = { minX: -5, minY: -5, maxX: 5, maxY: 5 };
    expect(sim.bbox).toEqual(bounds);
    expect(cutExtent(sim.segments)).toEqual(bounds);
  }
  const short = simulateGcodeToolpath(`${unit}\nG0 X3 Y4\nG3 X-3 Y4 I-3 J-4 F90`);
  expect(cutExtent(short.segments)).toEqual({ minX: -3, maxX: 3, minY: 4, maxY: 5 });
});

it('records the unchanged drawing datum when adding cutout tabs alone', () => {
  const { gcode } = exportDocumentToGcode(plate(), undefined, {
    cutDepth: 6, toolDiameter: 3, innerTabs: new Set(['2']),
  });
  expect(gcode.split('\n')[1]).toContain('XY zero: drawing 0,0');
});

it('uses both size limits and holds every eligible cutout, leaving small holes untouched', () => {
  const doc = plate();
  for (const [id, x, r] of [['4', 590, 6], ['5', 620, 5.9], ['6', 690, 8]] as const) {
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', id, center: { x, y: 310 }, radius: r });
  }
  const ids = doc.entities.map(e => e.id);
  const candidates = (bit: number) => measureWork(doc, ids, new Map(), bit, 1).loose.map(o => o.id);
  expect(candidates(2)).toEqual(['2', '4', '6']);
  expect(candidates(4)).toEqual(['2', '6']);
  const result = exportDocumentToGcode(doc, ids, {
    cutDepth: 6, toolDiameter: 4, holdingTabs: 0, innerTabs: new Set(candidates(4)),
  });
  expect(result.error).toBeUndefined();
  expect(result.gcode.match(/Holding tab/g)).toHaveLength(4);
  const raised = simulateGcodeToolpath(result.gcode).segments.filter(s => s.tab);
  expect([...new Set(raised.map(s => s.path))]).toEqual([4, 5]);
});

describe.each(['mm', 'in'] as const)('Holding tabs measured from the underside (%s)', units => {
  const stockThickness = units === 'mm' ? 6 : 0.25;
  const height = units === 'mm' ? 1.5 : 0.06;
  const settings = { units, holdingTabs: 2, toolDiameter: units === 'mm' ? 3 : 3 / 25.4, stepDown: units === 'mm' ? 1.5 : 0.06 };
  const doc = createBlankDocument('Plate', 'mm');
  const vertices = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }];
  doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', id: 'p', closed: true, vertices });
  const plan = planKerfToolpaths(doc, ['p'], 3);
  const cut = applyKerfToolpathPlan(doc, plan);
  const ids = plan.result.createdEntities.map(e => e.id);
  const xy = (nc: string) => nc.split('\n').filter(l => /^G\d+ X/.test(l));
  const tops = (nc: string) => [...nc.matchAll(/G1 Z(-?[\d.]+).*Holding tab/g)].map(m => Number(m[1]));
  it.each([undefined, 'drawing', 'bottomLeft', 'bottomRight', 'topLeft', 'topRight', 'center'] as const)(
    'preserves XY with datum %s across shallow, full and deeper cuts', name => {
      const workZero = name && workOrigin({ minX: 0, minY: 0, maxX: 200, maxY: 100 }, name);
      for (const cutDepth of units === 'mm' ? [3, 5, 6, 6.3, 7.5] : [0.12, 0.22, 0.25, 0.26, 0.31]) {
        const opts = { ...settings, workZero, cutDepth };
        const before = exportDocumentToGcode(cut, ids, opts);
        const after = exportDocumentToGcode(cut, ids, { ...opts, stockThickness });
        expect(after.error).toBeUndefined();
        expect(xy(after.gcode)).toEqual(xy(before.gcode));
        const z = tops(after.gcode);
        if (cutDepth <= stockThickness - height) expect(z).toEqual([]);
        else {
          expect(z.length).toBeGreaterThanOrEqual(cutDepth > stockThickness ? 4 : 2);
          for (const top of z) expect(top + stockThickness).toBeCloseTo(height, 6);
        }
      }
    });
  it('keeps both bridges in each local sheet program', () => {
    const nested = nestParts2D(doc, ['p'], { sheetWidth: 240, sheetHeight: 140, spacing: 8, sheetMargin: 10, quantities: { p: 2 } }).doc;
    const packed = nested.entities.filter(e => e.nestCopy?.role === 'part').map(e => e.id);
    const paths = planKerfToolpaths(nested, packed, 3);
    const job = applyKerfToolpathPlan(nested, paths);
    const { sheets } = splitCutByNestSheet(job, paths.result.createdEntities.map(e => e.id));
    expect(sheets).toHaveLength(2);
    for (const sh of sheets) {
      const local = sheetLocalCutDoc(job, sh.ids, sh.origin!);
      const result = exportDocumentToGcode(local, sh.ids, { ...settings, stockThickness, cutDepth: units === 'mm' ? 7.5 : 0.31 });
      expect(result.error).toBeUndefined();
      expect(new Set(tops(result.gcode))).toEqual(new Set([units === 'mm' ? -4.5 : -0.19]));
    }
  });
});
