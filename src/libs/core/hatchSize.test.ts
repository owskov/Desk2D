import { describe, expect, it } from 'vitest';
import { HATCH_DEFINITIONS, generateHatchSegments, type HatchPatternName } from '@geom/index';
import {
  materialLimited, materialUnitScale, placedHatch,
  formatHatchLength,
  hatchDrawingToPaper,
  hatchFieldNumber,
  hatchPaperScales,
  hatchPaperToDrawing,
  hatchPaperUnit,
  hatchPatternSize,
  hatchScaleForSize,
  hatchSizeForScale,
  hatchAreaOf,
  hatchAreaReadable,
  suggestHatchScale,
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

describe('hatch size on paper (skravering-maal-i-mm-01)', () => {
  it('converts paper mm at 1:N to drawing units and back for mm, cm and m drawings', () => {
    // 2.5 mm on paper at 1:200 in a metre drawing is 0.5 m: ANSI31 scale 0.1.
    expect(hatchPaperToDrawing(2.5, 200, 'm')).toBeCloseTo(0.5, 12);
    expect(hatchScaleForSize('ANSI31', hatchPaperToDrawing(2.5, 200, 'm'))).toBeCloseTo(0.1, 12);
    expect(hatchDrawingToPaper(0.5, 200, 'm')).toBeCloseTo(2.5, 12);
    // The K3 case: scale 0.15 in metres at 1:200 is 3.75 mm on paper.
    expect(hatchDrawingToPaper(hatchSizeForScale('ANSI31', 0.15)!, 200, 'm')).toBeCloseTo(3.75, 12);
    expect(hatchPaperToDrawing(3, 50, 'mm')).toBe(150);
    expect(hatchPaperToDrawing(3, 50, 'cm')).toBeCloseTo(15, 12);
  });

  it('uses inches on paper for inch and foot drawings', () => {
    expect(hatchPaperUnit('in')).toBe('in');
    expect(hatchPaperUnit('ft')).toBe('in');
    expect(hatchPaperUnit('m')).toBe('mm');
    // 1/8" on paper at 1:48 (1/4" = 1'-0") is 6" = 0.5 ft.
    expect(hatchPaperToDrawing(0.125, 48, 'ft')).toBeCloseTo(0.5, 12);
    expect(hatchPaperToDrawing(0.125, 48, 'in')).toBeCloseTo(6, 12);
    expect(hatchDrawingToPaper(6, 48, 'in')).toBeCloseTo(0.125, 12);
    // The scale saved in the drawing is a clean number, not 1.1999999999999997.
    expect(hatchScaleForSize('ANSI31', hatchPaperToDrawing(0.125, 48, 'in'))).toBe(1.2);
  });

  it('offers common sheet scales and always the drawing’s own one', () => {
    expect(hatchPaperScales('m')).toContain(200);
    expect(hatchPaperScales('ft')).toContain(48);
    expect(hatchPaperScales('mm', 75)).toContain(75);
    expect(hatchPaperScales('mm', 75)).toEqual([...hatchPaperScales('mm', 75)].sort((a, b) => a - b));
  });

  it('shows field values without float noise', () => {
    expect(hatchFieldNumber(hatchSizeForScale('CROSS', hatchScaleForSize('CROSS', 200)!)!)).toBe(200);
    expect(hatchFieldNumber(hatchDrawingToPaper(hatchPaperToDrawing(2.5, 200, 'm'), 200, 'm'))).toBe(2.5);
    // User Test r2: 2.5 in bricks at 1:48 read 0.05208333333 in the field.
    expect(hatchFieldNumber(2.5 / 48)).toBe(0.0520833);
  });
});

describe('suggestHatchScale (skravering-maal-i-mm-01)', () => {
  it('suggests a readable clean scale when the default is a grey blur in a large mm room', () => {
    // 4 × 3 m bathroom in mm: ANSI31 at scale 1 is 600 lines across 3 m.
    const s = suggestHatchScale('ANSI31', { w: 4000, h: 3000 }, 1);
    expect(s).toBe(25); // lines 125 mm apart, 24 across the room
    expect(hatchAreaReadable('ANSI31', { w: 4000, h: 3000 }, s!)).toBe(true);
  });

  it('keeps a default that already reads well (metre plan with 0.25 m lines)', () => {
    expect(suggestHatchScale('ANSI31', { w: 4, h: 3 }, 0.05)).toBeNull();
    expect(suggestHatchScale('ANSI31', { w: 4, h: 3 }, 0.05)).toBeNull();
  });

  it('suggests a finer scale when the pattern is too coarse for a small area', () => {
    // A 50 × 30 mm part with CROSS 200 mm tiles shows no line at all.
    const s = suggestHatchScale('CROSS', { w: 50, h: 30 }, 33.33)!;
    expect(s).toBeLessThan(1);
    expect(hatchAreaReadable('CROSS', { w: 50, h: 30 }, s)).toBe(true);
  });

  it('never suggests a scale the drawing would thin out on a long narrow strip', () => {
    const area = { w: 100000, h: 300 };
    const s = suggestHatchScale('ANSI31', area, 1)!;
    expect(Math.hypot(area.w, area.h) / (5 * s)).toBeLessThanOrEqual(200);
    expect(hatchAreaReadable('ANSI31', area, s)).toBe(true);
  });

  it('works for patterns without one size and ignores solid fill and empty areas', () => {
    expect(suggestHatchScale('AR-CONC', { w: 4000, h: 3000 }, 1)).not.toBeNull();
    expect(suggestHatchScale('SOLID', { w: 4000, h: 3000 }, 1)).toBeNull();
    expect(suggestHatchScale('ANSI31', { w: 0, h: 3000 }, 1)).toBeNull();
    expect(suggestHatchScale('ANSI31', { w: Number.NaN, h: 3000 }, 1)).toBeNull();
  });

  it('suggests clean numbers only', () => {
    for (const [w, h] of [[4000, 3000], [12000, 9000], [700, 450], [10, 8], [36, 24]]) {
      const s = suggestHatchScale('ANSI31', { w, h }, 1e-3) ?? suggestHatchScale('ANSI31', { w, h }, 1e4);
      expect(s).not.toBeNull();
      const m = s! / 10 ** Math.floor(Math.log10(s!));
      expect([1, 2, 2.5, 5].some((n) => Math.abs(m - n) < 1e-9)).toBe(true);
    }
  });
});

describe('hatchAreaOf', () => {
  it('measures the outline of the hatches', () => {
    expect(hatchAreaOf([{ loops: [[{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }]] }])).toEqual({ w: 4000, h: 3000 });
    expect(hatchAreaOf([])).toBeNull();
  });
});

it('fits a single row of wool to a stud bay and respects manual overrides', () => {
  for (const units of ['mm', 'cm', 'm', 'in'] as const) {
    const s = materialUnitScale(units);
    const loops = [[{ x: 0, y: 0 }, { x: 140 * s, y: 0 }, { x: 140 * s, y: 800 * s }, { x: 0, y: 800 * s }]];
    const { angle, scale } = placedHatch('D2_WOOL', loops, units, s, 0);
    expect(angle).toBe(90);
    expect(scale).toBeCloseTo(1.4 * s, 10);
    const lines = generateHatchSegments(loops, 'D2_WOOL', angle, scale);
    const xs = lines.flatMap(l => [l.p1.x, l.p2.x]);
    expect((Math.max(...xs) - Math.min(...xs)) / s).toBeCloseTo(137.2);
    expect(placedHatch('D2_WOOL', loops, units, 2 * s, 15)).toEqual({ scale: 2 * s, angle: 15 });
    expect(materialLimited({ pattern: 'D2_WOOL', loops, scale })).toBe(false);
    expect(materialLimited({ pattern: 'D2_WOOL', loops, scale: scale / 1000 })).toBe(true);
  }
});

it('fits end grain across a narrow stud without changing a manually chosen pitch', () => {
  const loops = [[{ x: 0, y: 0 }, { x: 45, y: 0 }, { x: 45, y: 145 }, { x: 0, y: 145 }]];
  expect(placedHatch('D2_END', loops, 'mm', 1, 0).scale * 80).toBe(45);
  expect(placedHatch('D2_END', loops, 'mm', 0.8, 0).scale * 80).toBe(64);
});
