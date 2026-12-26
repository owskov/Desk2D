import { expect, it } from 'vitest';
import { generateHatchSegments, HATCH_DEFINITIONS, type HatchPatternName } from './operations';

const names = Object.keys(HATCH_DEFINITIONS).filter(n => n.startsWith('D2_')) as HatchPatternName[];
const box = (w: number, h: number) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];

it('defines eleven distinct building materials with clipped, repeatable strokes', () => {
  expect(names).toHaveLength(11);
  const shapes = new Set<string>();
  for (const name of names) {
    const lines = generateHatchSegments([box(400, 200)], name, 13);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(s => [s.p1, s.p2].every(p => p.x >= -1e-6 && p.x <= 400.000001 && p.y >= -1e-6 && p.y <= 200.000001))).toBe(true);
    shapes.add(JSON.stringify(lines));
  }
  expect(shapes.size).toBe(11);
});
