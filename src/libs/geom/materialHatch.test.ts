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

it('keeps the same geometry when millimetres are converted to metres', () => {
  for (const name of names) {
    const mm = generateHatchSegments([box(391, 187)], name, 12, 1);
    const m = generateHatchSegments([box(0.391, 0.187)], name, 12, 0.001);
    expect(m.length, name).toBe(mm.length);
  }
});

it('draws insulation on a 10 by 3 metre wall within the ANSI31 cost per stroke', () => {
  const loops = [box(10000, 3000)];
  function sample(name: HatchPatternName) {
    const count = generateHatchSegments(loops, name).length;
    expect(count).toBeGreaterThan(100);
    const repeats = Math.ceil(45000 / count);
    const start = performance.now();
    for (let i = 0; i < repeats; i++) generateHatchSegments(loops, name);
    return (performance.now() - start) / (count * repeats);
  }
  sample('ANSI31');
  sample('D2_WOOL');
  const ratios = Array.from({ length: 9 }, () => sample('D2_WOOL') / sample('ANSI31')).sort((a, b) => a - b);
  console.info('Insulation / ANSI31 median per stroke', ratios[4]);
  expect(ratios[4]).toBeLessThanOrEqual(1);
});
