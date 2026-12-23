import { describe, expect, it } from 'vitest';
import { parseDxfBytesWithStats } from './parser';
import type { SplineEntity } from '@core/index';

// Some programs write a closed curve as a fit-point SPLINE whose last fit point repeats the first, without the
// closed flag and without control points. Read as an open curve it shows a corner where the ends meet.
const fitSpline = (n: number, extra: string[] = [], flags = 1032, repeatFirst = true) => {
  const pts: string[] = [];
  const count = repeatFirst ? n + 1 : n;
  for (let i = 0; i < count; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push('11', (512000 + 50 * Math.cos(a)).toFixed(4), '21', (6200000 + 50 * Math.sin(a)).toFixed(4), '31', '0');
  }
  return ['0', 'SECTION', '2', 'ENTITIES', '0', 'SPLINE', '8', 'SPL', '70', String(flags), '71', '3', '72', '0', '73', '0',
    '74', String(count), ...extra, ...pts, '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n');
};
const parse = (dxf: string) => {
  const { doc } = parseDxfBytesWithStats(new TextEncoder().encode(dxf), 'loop.dxf');
  const splines = doc.entities.filter((e): e is SplineEntity => e.type === 'spline');
  expect(splines).toHaveLength(1);
  return splines[0];
};

describe('fit-point SPLINE that ends where it starts', () => {
  it('is read as a closed loop without the repeated point when no end tangents are given', () => {
    const s = parse(fitSpline(16));
    expect(s.mode).toBe('fit');
    expect(s.closed).toBe(true);
    expect(s.points).toHaveLength(16);
  });

  it('is a closed loop when its start and end tangents point the same way', () => {
    const s = parse(fitSpline(16, ['12', '0', '22', '1', '32', '0', '13', '0', '23', '2', '33', '0']));
    expect(s.closed).toBe(true);
  });

  it('keeps a deliberate corner: different start and end tangents stay an open curve', () => {
    const s = parse(fitSpline(16, ['12', '1', '22', '1', '32', '0', '13', '-1', '23', '1', '33', '0']));
    expect(s.closed).toBe(false);
    expect(s.points).toHaveLength(17);
  });

  it('leaves open curves and already closed splines unchanged', () => {
    const open = parse(fitSpline(16, [], 1032, false));
    expect(open.closed).toBe(false);
    expect(open.points).toHaveLength(16);
    const flagged = parse(fitSpline(16, [], 1033, false));
    expect(flagged.closed).toBe(true);
    expect(flagged.points).toHaveLength(16);
  });
});
