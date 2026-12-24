import { describe, expect, it } from 'vitest';
import { describeGrowth, expectGrowth, measureGrowth } from './growth';

// Self-test of the growth check: a linear operation passes and a quadratic one fails, on any load (#203).
// Plain arithmetic over a Float64Array, so the cost per item is the same at both sizes.
const MUTANT = Boolean((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DESK2D_GROWTH_MUTANT);
const makeInput = (n: number): Float64Array => {
  const a = new Float64Array(n);
  for (let i = 0; i < n; i++) a[i] = (i * 7919) % 1013;
  return a;
};
const linear = (a: Float64Array): number => {
  let s = 0;
  for (let r = 0; r < 40; r++) for (let i = 0; i < a.length; i++) s += a[i] * (r + 1);
  return s;
};
const quadratic = (a: Float64Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < a.length; j += 4) s += a[i] - a[j];
  return s;
};

describe('growth check (test helper)', () => {
  it.skipIf(MUTANT)('passes a linear operation', () => {
    const r = expectGrowth({ label: 'self-test linear', sizes: [50_000, 200_000], prepare: makeInput, measure: linear });
    expect(r.maxRatio).toBe(8);
  });

  it.skipIf(MUTANT)('fails a quadratic operation', () => {
    const r = measureGrowth({ label: 'self-test quadratic', sizes: [1_500, 6_000], prepare: makeInput, measure: quadratic, minSampleMs: 3 });
    expect(r.ratio, describeGrowth('self-test quadratic', [1_500, 6_000], r)).toBeGreaterThanOrEqual(r.maxRatio);
  });

  it('rejects sizes that are not increasing', () => {
    expect(() => measureGrowth({ label: 'bad', sizes: [10, 10], prepare: makeInput, measure: linear })).toThrow(/sizes/);
  });
});
