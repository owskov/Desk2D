import { describe, expect, it } from 'vitest';
import { arc, circle, coverPlate, floorPlan, insert, line, makeDoc, rectLines } from '@core/cutPathCheck.fixtures';
import { createBlankDocument, createId } from '@core/index';
import type { CadDocument, CadEntity } from '@core/types';
import { expectGrowth } from '../../test-support/growth';
import { getAiLaserPreset, prepareAiForLaser } from './aiToLaser';
import { checkCutPaths, sheetThicknessMm } from './cutPathCheck';

const rect = () => rectLines(0, 0, 50, 30);
const blockDoc = makeDoc([insert('P', { x: 0, y: 0 })], [], {
  P: { name: 'P', basePoint: { x: 0, y: 0 }, entities: [...rectLines(0, 0, 50, 30, 0, '0'), line({ x: 0, y: 0 }, { x: 50, y: 0 }, '0')] },
});

// name, drawing, expected open ends, small gaps, double places
const table: Array<[string, CadDocument, number, number, number]> = [
  ['gap 0.001', makeDoc(rectLines(0, 0, 50, 30, 0.001)), 0, 0, 0],
  ['gap 0.01', makeDoc(rectLines(0, 0, 50, 30, 0.01)), 0, 1, 0],
  ['gap 0.1', makeDoc(rectLines(0, 0, 50, 30, 0.1)), 0, 1, 0],
  ['gap 0.5', makeDoc(rectLines(0, 0, 50, 30, 0.5)), 0, 1, 0],
  ['gap 1', makeDoc(rectLines(0, 0, 50, 30, 1)), 2, 0, 0],
  ['exact copy', makeDoc([...rect(), line({ x: 50, y: 0 }, { x: 0, y: 0 })]), 0, 0, 1],
  ['partial overlap', makeDoc([...rect(), line({ x: 10, y: 0 }, { x: 30, y: 0 })]), 0, 0, 1],
  ['arc on circle', makeDoc([circle({ x: 0, y: 0 }, 10), arc({ x: 0, y: 0 }, 10, 0, Math.PI / 2)]), 0, 0, 1],
  ['circle twice', makeDoc([circle({ x: 0, y: 0 }, 10), circle({ x: 0, y: 0 }, 10.01)]), 0, 0, 1],
  ['parallel 0.1 apart (no double, ends touch the sides)', makeDoc([...rect(), line({ x: 0, y: 0.1 }, { x: 50, y: 0.1 })]), 0, 0, 0],
  ['in a block', blockDoc, 0, 0, 1],
  ['hidden layer', makeDoc([...rect(), line({ x: 0, y: 0 }, { x: 50, y: 0 }, 'HID')], [{ name: 'HID', visible: false }]), 0, 0, 0],
  ['non-printing layer', makeDoc([...rect(), line({ x: 0, y: 0 }, { x: 50, y: 0 }, 'NP')], [{ name: 'NP', printable: false }]), 0, 0, 1],
  ['score layer', makeDoc([...rect(), line({ x: 25, y: 5 }, { x: 25, y: 25 }, 'SCORE')], [{ name: 'SCORE' }]), 0, 0, 0],
  ['T stem', makeDoc([...rect(), line({ x: 25, y: 0 }, { x: 25, y: 10 })]), 1, 0, 0],
  ['cover plate', coverPlate(), 0, 0, 8],
  ['floor plan', floorPlan(300), 600, 0, 0],
];

describe('checkCutPaths: the open-end and double-path rules of Laser Studio', () => {
  it.each(table)('%s', (_name, doc, open, gaps, dbl) => {
    const c = checkCutPaths(doc);
    expect(c.openEnds.length).toBe(open);
    expect(c.smallGaps.length).toBe(gaps);
    expect(c.doublePoints.length).toBe(dbl);
  });

  it('the extra copy is selected, the first one is kept; a block reports its insert', () => {
    const keep = line({ x: 0, y: 0 }, { x: 50, y: 0 });
    const extra = line({ x: 50, y: 0 }, { x: 0, y: 0 });
    const doc = makeDoc([keep, ...rect().slice(1), extra]);
    expect(checkCutPaths(doc).doubleIds).toEqual([extra.id]);
    expect(checkCutPaths(blockDoc).doubleIds).toEqual([blockDoc.entities[0].id]);
  });

  it('a scope limits the check to the chosen objects', () => {
    const doc = makeDoc([...rect(), line({ x: 0, y: 0 }, { x: 50, y: 0 }), ...rectLines(100, 0, 50, 30, 1)]);
    const scope = new Set(doc.entities.slice(0, 5).map((e) => e.id));
    const c = checkCutPaths(doc, scope);
    expect(c.doublePoints.length).toBe(1);
    expect(c.openEnds.length).toBe(0);
  });

  it('"ready" in Laser Studio means the same rules hold for what it cuts', () => {
    for (const [name, doc] of table) {
      const res = prepareAiForLaser(doc, getAiLaserPreset('auto'));
      if (!res.ready) continue;
      const out = checkCutPaths(makeDoc(res.cutEntities.map((e) => ({ ...e, layer: 'CUT' }))));
      expect(out.openEnds.length, name).toBe(0);
      expect(out.doublePoints.length, name).toBe(0);
    }
    expect(prepareAiForLaser(table[4][1], getAiLaserPreset('auto')).ready).toBe(false); // gap 1: two open ends
  });

  it('sheet thickness comes from the cut list, in mm', () => {
    const doc = makeDoc(rect());
    expect(sheetThicknessMm(doc)).toBeNull();
    (doc.entities[0] as CadEntity & { cutListMeta?: { thickness?: number } }).cutListMeta = { thickness: 0.3 };
    expect(sheetThicknessMm({ ...doc, settings: { ...doc.settings, units: 'cm' } })).toBeCloseTo(3);
  });

  it('grows linearly with the number of objects (50 000 must not slow the export down)', () => {
    // Plates of four lines and a hole; every 7th has a 0.3 mm gap and every 11th a doubled edge.
    const plates = (n: number): CadDocument => {
      const doc = createBlankDocument('big', 'mm');
      const base = { layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: -1, ltscale: 1, visible: true } as const;
      const L = (x1: number, y1: number, x2: number, y2: number) => ({ ...base, id: createId(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
      const entities: CadEntity[] = [];
      for (let i = 0; i < n / 5; i++) {
        const x = (i % 100) * 30, y = Math.floor(i / 100) * 30, g = i % 7 === 0 ? 0.3 : 0;
        entities.push(L(x, y, x + 20, y), L(x + 20, y, x + 20, y + 20), L(x + 20, y + 20, x, y + 20), L(x, y + 20, x, y + g));
        entities.push(i % 11 === 0 ? L(x + 20, y, x, y) : ({ ...base, id: createId(), type: 'circle', center: { x: x + 10, y: y + 10 }, radius: 2 } as CadEntity));
      }
      return { ...doc, entities };
    };
    expectGrowth({
      label: 'checkCutPaths plates',
      sizes: [2500, 10000],
      prepare: plates,
      measure: (doc) => checkCutPaths(doc),
      check: (c, n) => {
        expect(c.smallGaps.length).toBe(Math.ceil(n / 5 / 7));
        expect(c.doublePoints.length).toBe(Math.ceil(n / 5 / 11));
      },
    });
  });
});
