import { describe, expect, it } from 'vitest';
import { measureWork, workOrigin } from './camWorkZero';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { exportDocumentToGcode, simulateGcodeToolpath } from './camOps';
import { cutExtent } from './nestSheetCut';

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
