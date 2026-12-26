import { describe, expect, it } from 'vitest';
import { HATCH_DEFINITIONS, generateHatchSegments, type HatchPatternName } from '@geom/index';
import {
  formatHatchLength,
  hatchPatternSize,
  hatchScaleForSize,
  hatchSizeForScale,
} from './hatchSize';

/** Perpendicular distances between neighbouring parallel lines of one direction, measured on generated geometry. */
function measuredGaps(pattern: HatchPatternName, scale: number, angleDeg: number): number[] {
  const box = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 }];
  const segs = generateHatchSegments([box], pattern, 0, scale, 600);
  const t = (angleDeg * Math.PI) / 180;
  const nx = -Math.sin(t);
  const ny = Math.cos(t);
  const offsets = new Set<number>();
  for (const s of segs) {
    const dx = s.p2.x - s.p1.x;
    const dy = s.p2.y - s.p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    if (Math.abs(dx * nx + dy * ny) / len > 1e-6) continue; // not this direction
    offsets.add(Number((s.p1.x * nx + s.p1.y * ny).toFixed(6)));
  }
  const sorted = [...offsets].sort((a, b) => a - b);
  return sorted.slice(1).map((v, i) => Number((v - sorted[i]).toFixed(4)));
}

describe('hatchPatternSize (skravering-maal-i-mm-01)', () => {
  it('names one true size for the patterns that have one, and none for the rest', () => {
    expect(hatchPatternSize('ANSI31')).toEqual({ kind: 'spacing', size: 5 });
    expect(hatchPatternSize('DASH')).toEqual({ kind: 'spacing', size: 5 });
    expect(hatchPatternSize('ANSI32')).toEqual({ kind: 'repeat', size: 10 });
    expect(hatchPatternSize('ANSI37')).toEqual({ kind: 'square', size: 5 });
    expect(hatchPatternSize('CROSS')).toEqual({ kind: 'square', size: 6 });
    expect(hatchPatternSize('NET')).toEqual({ kind: 'square', size: 4 });
    expect(hatchPatternSize('DOTS')).toEqual({ kind: 'dots', size: 4 });
    expect(hatchPatternSize('AR-BRICK')).toEqual({ kind: 'brick', size: 10, height: 5 });
    for (const p of ['SOLID', 'AR-CONC', 'HEX', 'ZIGZAG', 'GRASS'] as const) expect(hatchPatternSize(p)).toBeNull();
  });

  it('every built-in pattern is classified (a new pattern must decide its size)', () => {
    for (const p of Object.keys(HATCH_DEFINITIONS) as HatchPatternName[]) {
      expect(hatchPatternSize(p) === null || hatchPatternSize(p)!.size > 0, p).toBe(true);
    }
  });

  it('the size matches the drawn geometry at any scale', () => {
    // ANSI31 at scale 3: 45° lines 15 apart.
    expect(new Set(measuredGaps('ANSI31', 3, 45))).toEqual(new Set([15]));
    // CROSS at 33.3333 (tiles of 200): 200 apart both ways.
    const s = hatchScaleForSize('CROSS', 200)!;
    expect(new Set(measuredGaps('CROSS', s, 0).map((g) => Math.round(g * 1000) / 1000))).toEqual(new Set([200]));
    expect(new Set(measuredGaps('CROSS', s, 90).map((g) => Math.round(g * 1000) / 1000))).toEqual(new Set([200]));
    // ANSI32 at scale 2: pairs repeat every 20 (gaps 5.6 and 14.4 alternate).
    const gaps32 = measuredGaps('ANSI32', 2, 45);
    expect(new Set(gaps32)).toEqual(new Set([5.6, 14.4]));
    // AR-BRICK at scale 2: courses 10 high.
    expect(new Set(measuredGaps('AR-BRICK', 2, 0))).toEqual(new Set([10]));
  });

  it('scale and size are two ways to the same value', () => {
    expect(hatchSizeForScale('ANSI31', 1)).toBe(5);
    expect(hatchSizeForScale('ANSI31', 0.05)).toBeCloseTo(0.25, 12);
    expect(hatchScaleForSize('ANSI31', 0.5)).toBeCloseTo(0.1, 12);
    expect(hatchSizeForScale('CROSS', hatchScaleForSize('CROSS', 200)!)).toBeCloseTo(200, 9);
    expect(hatchSizeForScale('AR-CONC', 1)).toBeNull();
    expect(hatchScaleForSize('HEX', 10)).toBeNull();
    expect(hatchScaleForSize('ANSI31', 0)).toBeNull();
    expect(hatchScaleForSize('ANSI31', Number.NaN)).toBeNull();
  });
});

describe('formatHatchLength', () => {
  it('prints the drawing unit without float noise', () => {
    expect(formatHatchLength(5, 'mm')).toBe('5 mm');
    expect(formatHatchLength(0.1 + 0.2, 'm')).toBe('0.3 m');
    expect(formatHatchLength(199.99999999997, 'mm')).toBe('200 mm');
    expect(formatHatchLength(1.25, 'in')).toBe('1.25 in');
    expect(formatHatchLength(0.5, 'ft')).toBe('0.5 ft');
    expect(formatHatchLength(33.33333333, 'cm')).toBe('33.33 cm');
    expect(formatHatchLength(0.0123456, 'm')).toBe('0.01235 m');
  });
});
