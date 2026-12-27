import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { applyEngravePlan, DEFAULT_ENGRAVE_PROFILE, planEngraving, type EngraveFileInput } from './engraveText';

const names = ['RUM 101', 'RUM 102', 'RUM 103', 'TEKNIKRUM'];
const profile = { ...DEFAULT_ENGRAVE_PROFILE };
const input = { fileName: 'signs.dxf', index: 1 };
const list = (texts = names, heightMm?: number): EngraveFileInput =>
  ({ ...input, signs: { texts, order: texts.map((_, i) => i), heightMm } });

function plates(units: 'mm' | 'in' = 'mm') {
  const d = createBlankDocument('signs', units);
  const k = units === 'mm' ? 1 : 1 / 25.4;
  d.layers.push({ ...d.layers[0], name: 'CUT' }, { ...d.layers[0], name: 'ENGRAVE', color: '#22c55e' });
  // Deliberately shuffled, slightly different widths and y positions.
  d.entities = [[150, 0], [0, 80], [0, 0], [150, 81]].map(([x, y], i) => ({
    type: 'polyline', layer: 'CUT', closed: true, id: 'plate' + i, color: 'BYLAYER',
    linetype: 'BYLAYER', visible: true, lineweight: -1, ltscale: 1,
    vertices: [[0, 0], [120 + i, 0], [120 + i, 50], [0, 50]].map(([a, b]) => ({ x: (x + a) * k, y: (y + b) * k })),
  } as CadEntity));
  return d;
}

describe('One engraving per part', () => {
  for (const units of ['mm', 'in'] as const) {
    it(`saves four names in reading order with one maximum height, layer and colour (${units})`, () => {
      const doc = plates(units);
      const plan = planEngraving(doc, list(), profile);
      const saved = parseDxf(writeDxf(applyEngravePlan(doc, plan, profile).doc), 'saved');
      const labels = saved.entities.filter(e => e.type === 'text');
      expect(labels.map(e => e.text)).toEqual(names);
      expect(saved.settings.units).toBe(units);
      expect(saved.entities.filter(e => e.layer === 'CUT')).toHaveLength(4);
      const factor = units === 'in' ? 25.4 : 1;
      expect(labels.map(e => [e.position.x * factor > 140, e.position.y * factor > 70]))
        .toEqual([[false,true],[true,true],[false,false],[true,false]]);
      for (const e of labels) {
        expect(e.layer).toBe('ENGRAVE');
        expect(e.color.toLowerCase()).toBe('#22c55e');
        expect(e.height).toBeCloseTo(plan.height, 7);
      }
      const h = plan.height * factor;
      expect(h).toBeGreaterThan(profile.textHeightMm);
      expect(planEngraving(doc, list(names, h + 0.01), profile).fits).toBe(false);
    });
  }
  it('identifies the limiting sign and refuses any partial application', () => {
    const d = plates();
    const h = planEngraving(d, list(), profile).height;
    const plan = planEngraving(d, list(names, h + 1), profile);
    expect(plan.fits).toBe(false);
    expect(plan.signs?.map(p => p.fits)).toEqual([true,true,true,false]);
    expect(applyEngravePlan(d, plan, profile).doc).toBe(d);
  });
  it('does not silently fill missing, empty or extra rows', () => {
    const d = plates();
    for (const rows of [names.slice(1), [...names, 'EXTRA'], [...names.slice(1), ' ']]) {
      expect(planEngraving(d, list(rows), profile).fits).toBe(false);
    }
  });

  it('uses the selected outlines only and preserves holes when looking for room', () => {
    const d = plates();
    d.entities.push({ ...d.entities[0], type: 'circle', id: 'hole', center: { x: 60, y: 105 }, radius: 5 } as CadEntity);
    const plan = planEngraving(d, { ...list(['A', 'B']), entityIds: ['plate1', 'plate3'] }, profile);
    expect(plan.fits).toBe(true);
    expect(plan.signs?.[0].holeCount).toBe(1);
    expect(plan.signs?.every(p => p.center.y > 80 && p.clearance >= profile.marginMm)).toBe(true);
  });

  it('rotates on a vertical plate, honours reordered lines and saves every stroke', () => {
    const d = plates();
    const first = d.entities[1];
    if (first.type !== 'polyline') throw Error('plate');
    first.vertices = first.vertices.map(p => ({ x: p.y - 80, y: p.x + 80 }));
    const data = list();
    data.signs!.order = [1, 2, 3, 0];
    const cfg = { ...profile, output: 'polylines' as const };
    const plan = planEngraving(d, data, cfg);
    expect(plan.fits).toBe(true);
    expect(Math.abs(plan.signs![3].rotationDeg)).toBe(90);
    const saved = parseDxf(writeDxf(applyEngravePlan(d, plan, cfg).doc), 'lines');
    const marks = saved.entities.filter(e => e.layer === 'ENGRAVE');
    expect(marks.length).toBeGreaterThan(4);
    expect(marks).toHaveLength(plan.signs!.reduce((sum, p) => sum + p.strokes.length, 0));
    expect(marks.every(e => e.type === 'polyline' && e.color.toLowerCase() === '#22c55e')).toBe(true);
  });

  it('blocks a tiny part, even in automatic mode, without changing the others', () => {
    const d = plates();
    const last = d.entities[0];
    if (last.type !== 'polyline') throw Error('plate');
    last.vertices = last.vertices.map(p => ({ x: p.x, y: p.y / 20 }));
    const plan = planEngraving(d, list(), profile);
    expect(plan.fits).toBe(false);
    expect(plan.signs?.filter(p => !p.fits)).toHaveLength(1);
    expect(applyEngravePlan(d, plan, profile).doc).toBe(d);
  });
});
