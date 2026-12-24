import { describe, expect, it } from 'vitest';
import { fillLoopsArea, polygonBooleanArea, type Point2D } from '@geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type CadUnit } from './types';
import { extractClosedLoop, formatEntityListReport, getEntityMetrics, makeBaseProps } from './entityOps';
import { extractDrawingData } from './analysisOps';
import { evaluateFieldText } from '../scripting/fieldsAndFormulas';
import { measureArea, summarizeEntityCompact } from '../agent/inspect';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';

// Hand-written answers (private report skravering-areal-01/FACIT.md), computed before the fix.
// A hatch is drawn with the even-odd rule: a point is filled when an odd number of loops enclose it.

const sq = (x: number, y: number, w: number, h = w): Point2D[] => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
];
const centred = (c: number, w: number): Point2D[] => sq(c - w / 2, c - w / 2, w);

function hatchDoc(loops: Point2D[][], units: CadUnit = 'mm', type: 'hatch' | 'gradient' | 'region' = 'hatch') {
  const doc = createBlankDocument('Area', units);
  const base = makeBaseProps(doc);
  const entity: CadEntity = type === 'hatch'
    ? { ...base, type, loops, pattern: 'SOLID', scale: 1, angle: 0 }
    : type === 'gradient'
      ? { ...base, type, loops, color1: '#000000', color2: '#ffffff', gradientStyle: 'linear', angle: 0 }
      : { ...base, type, loops };
  doc.entities = [entity];
  return { doc, entity };
}

const circleLoop = (cx: number, cy: number, r: number) => {
  const doc = createBlankDocument();
  return extractClosedLoop({ ...makeBaseProps(doc), type: 'circle', center: { x: cx, y: cy }, radius: r })!;
};
/** Area of a regular n-gon inscribed in radius r: what a sampled circle is drawn as. */
const ngon = (r: number, n = 64) => (n / 2) * r * r * Math.sin((2 * Math.PI) / n);

const CASES: Array<[string, Point2D[][], number]> = [
  ['A square with a square hole', [sq(0, 0, 100), sq(30, 30, 40)], 8400],
  ["A' the hole listed first", [sq(30, 30, 40), sq(0, 0, 100)], 8400],
  ['B ring with an island in its hole', [centred(50, 100), centred(50, 60), centred(50, 20)], 6800],
  ['C two separate squares', [sq(0, 0, 10), sq(20, 0, 10)], 200],
  ['D islands on several levels', [100, 80, 60, 40, 20].map((w) => centred(50, w)), 6000],
  ['D shuffled', [40, 100, 20, 80, 60].map((w) => centred(50, w)), 6000],
  ['E overlapping loops (overlap drawn empty)', [sq(0, 0, 10), sq(5, 0, 10, 10)], 100],
  ['two squares sharing an edge', [sq(0, 0, 10), sq(10, 0, 10)], 200],
  ['an island touching its hole at one corner', [sq(0, 0, 100), sq(20, 20, 60), sq(20, 20, 10)], 10000 - 3600 + 100],
  ['a self-crossing bow-tie loop', [[{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]], 50],
  ['closing point repeated', [[...sq(0, 0, 100), { x: 0, y: 0 }], [...sq(30, 30, 40), { x: 30, y: 30 }]], 8400],
  ['far from the origin', [sq(5e6, 5e6, 100), sq(5e6 + 30, 5e6 + 30, 40), sq(5e6 + 200, 5e6, 10)], 8500],
];

describe('hatch area = the area that is drawn (even-odd), skravering-areal-01', () => {
  it.each(CASES)('%s', (_name, loops, expected) => {
    const { doc, entity } = hatchDoc(loops);
    expect(getEntityMetrics(entity, doc).area).toBeCloseTo(expected, 6);
  });

  it('F circle with a circular hole: the drawn 64-gon area, within the chord error of the exact area', () => {
    const { doc, entity } = hatchDoc([circleLoop(0, 0, 50), circleLoop(0, 0, 20)]);
    const area = getEntityMetrics(entity, doc).area!;
    expect(area).toBeCloseTo(ngon(50) - ngon(20), 6); // 6586.75
    expect(Math.abs(area - 2100 * Math.PI) / (2100 * Math.PI)).toBeLessThan(0.002); // exact 6597.34
  });

  it('G arc polyline boundary: 100x100 square with a half-circle top bulge', () => {
    const doc = createBlankDocument();
    const loop = extractClosedLoop({
      ...makeBaseProps(doc), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100, bulge: 1 }, { x: 0, y: 100 }],
    })!;
    const { doc: d, entity } = hatchDoc([loop, sq(40, 40, 20)]);
    const exact = 10000 + (Math.PI * 2500) / 2 - 400;
    expect(Math.abs(getEntityMetrics(entity, d).area! - exact) / exact).toBeLessThan(0.002);
  });

  it('H, I inch drawing: area in drawing units, labelled in²', () => {
    const h = hatchDoc([sq(0, 0, 4), sq(1, 1, 2)], 'in');
    expect(getEntityMetrics(h.entity, h.doc).area).toBeCloseTo(12, 9);
    const i = hatchDoc([sq(0, 0, 1), sq(2, 0, 1)], 'in');
    expect(getEntityMetrics(i.entity, i.doc).area).toBeCloseTo(2, 9);
    const measured = measureArea(i.doc, { entityId: i.entity.id });
    expect(measured.ok && measured.summary).toContain('area=2 in²');
  });

  it('gradient and region use the same net area', () => {
    for (const type of ['gradient', 'region'] as const) {
      const { doc, entity } = hatchDoc([centred(50, 100), centred(50, 60), centred(50, 20)], 'mm', type);
      expect(getEntityMetrics(entity, doc).area).toBeCloseTo(6800, 6);
    }
  });

  it('every reader shows the same number: LIST, fields, data extraction, AI tools', () => {
    const { doc, entity } = hatchDoc([sq(0, 0, 10), sq(20, 0, 10)]);
    expect(formatEntityListReport(entity, doc).join('\n')).toContain('Area=200.00');
    expect(evaluateFieldText('%<\\AcObjProp Area>%', doc, entity)).toBe('200.00');
    expect(extractDrawingData(doc)[0].area).toBeCloseTo(200, 9);
    expect(summarizeEntityCompact(entity, doc).metrics.area).toBe(200);
    const m = measureArea(doc, { entityId: entity.id });
    expect(m.ok && m.data.area).toBe(200);

    const region = hatchDoc([sq(0, 0, 10), sq(20, 0, 10)], 'mm', 'region');
    expect(evaluateFieldText('%<\\AcObjProp Area>%', region.doc, region.entity)).toBe('200.00');
  });

  it('the fast nested path and the full even-odd Boolean agree on random loop sets', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let t = 0; t < 60; t++) {
      const loops: Point2D[][] = [];
      const count = 1 + Math.floor(rnd() * 7);
      for (let k = 0; k < count; k++) {
        const r = 2 + rnd() * 40;
        const n = 3 + Math.floor(rnd() * 40);
        const cx = rnd() * 100, cy = rnd() * 100;
        loops.push(Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((2 * Math.PI * i) / n), y: cy + r * Math.sin((2 * Math.PI * i) / n) })));
      }
      expect(fillLoopsArea(loops)).toBeCloseTo(polygonBooleanArea(loops), 6);
    }
  });

  it('caches the result per loop set and recomputes when the loops change', () => {
    const { doc, entity } = hatchDoc([sq(0, 0, 10), sq(20, 0, 10)]);
    expect(getEntityMetrics(entity, doc).area).toBeCloseTo(200, 9);
    expect(getEntityMetrics(entity, doc).area).toBeCloseTo(200, 9);
    if (entity.type !== 'hatch') throw new Error('hatch');
    entity.loops[1][1].x = 40; entity.loops[1][2].x = 40; // in-place edit: 20 wide now
    expect(getEntityMetrics(entity, doc).area).toBeCloseTo(300, 9);
  });
});

describe('AREA › Object on a hatch (F2)', () => {
  const areaObject = (doc: CadDocument, pick: Point2D) => {
    let state = startCommand('AREA', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'O', doc, null, 0).nextState!;
    return handleCommandPoint(state, pick, doc, 1).logs?.join('\n') ?? '';
  };

  it.each([
    ['A', [sq(0, 0, 100), sq(30, 30, 40)], '8400.00', '560.00'],
    ['B', [centred(50, 100), centred(50, 60), centred(50, 20)], '6800.00', '720.00'],
    ['C', [sq(0, 0, 10), sq(20, 0, 10)], '200.00', '80.00'],
  ] as const)('%s: same net area as Properties, perimeter of all loops', (_n, loops, area, perimeter) => {
    const { doc } = hatchDoc(loops.map((l) => l.slice()));
    const log = areaObject(doc, { x: 5, y: 0 });
    expect(log).not.toContain('not a closed boundary');
    expect(log).toContain(`AREA (Object): Area = ${area} mm² | Perimeter = ${perimeter} mm`);
  });

  it('gradient fills measure the same way', () => {
    const { doc } = hatchDoc([sq(0, 0, 10), sq(20, 0, 10)], 'mm', 'gradient');
    expect(areaObject(doc, { x: 5, y: 0 })).toContain('AREA (Object): Area = 200.00 mm² | Perimeter = 80.00 mm');
  });
});
