import { describe, expect, it } from 'vitest';
import { describeGrowth, expectGrowth, growthClock, GROWTH_USUAL_PAIRS, measureGrowth } from './growth';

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
    // Use the default 15 ms sample window (not 3 ms, which is shorter than a Windows scheduler tick).
    // Because timePair only extends past 5 pairs while ratio >= maxRatio, a single burst of OS load on
    // the small size can stop one run early; if that happens, take two more runs and require the median
    // (at least 2 of 3 independent runs) to reach maxRatio so a linear function still cannot pass.
    const run = () => measureGrowth({ label: 'self-test quadratic', sizes: [1_500, 6_000], prepare: makeInput, measure: quadratic });
    const first = run();
    expect(first.maxRatio).toBe(8);
    if (first.ratio >= first.maxRatio) return;
    const runs = [first, run(), run()].sort((a, b) => a.ratio - b.ratio);
    const median = runs[1];
    expect(median.ratio, runs.map((r) => describeGrowth('self-test quadratic', [1_500, 6_000], r)).join(' | ')).toBeGreaterThanOrEqual(
      median.maxRatio,
    );
  }, 15_000);

  it('times in CPU time of this thread, so time spent waiting for the processor is not counted', () => {
    // tidsproever-belastning-01: other processes only make this thread wait, and waiting is what a wall clock counted.
    const clock = growthClock();
    expect(clock.kind).toBe('thread-cpu');
    const cpu0 = clock.now();
    const wall0 = performance.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    expect(performance.now() - wall0).toBeGreaterThanOrEqual(90);
    // At most one clock step (about 15.6 ms on Windows) may fall inside the wait.
    expect(clock.now() - cpu0).toBeLessThan(Math.max(20, 1.5 * clock.tickMs));
  });

  it('rejects sizes that are not increasing', () => {
    expect(() => measureGrowth({ label: 'bad', sizes: [10, 10], prepare: makeInput, measure: linear })).toThrow(/sizes/);
  });

  it.skipIf(MUTANT)('collects at least GROWTH_USUAL_PAIRS pairs for linear operations so the pair-ratio median activates', () => {
    const r = expectGrowth({ label: 'self-test usual pairs', sizes: [50_000, 200_000], prepare: makeInput, measure: linear });
    expect(r.small.times.length).toBeGreaterThanOrEqual(GROWTH_USUAL_PAIRS);
    expect(r.big.times.length).toBeGreaterThanOrEqual(GROWTH_USUAL_PAIRS);
  });

  it.skipIf(MUTANT)('catches a quadratic operation even when each single run is faster than 0.05 ms', () => {
    const fastQuadratic = (a: Float64Array): number => {
      let s = 0;
      for (let i = 0; i < a.length; i++) for (let j = 0; j < a.length; j += 16) s += a[i] - a[j];
      return s;
    };
    // 400 and 1600 items (tidsproever-belastning-01): a run still takes about 0.004 ms, and a sample of the CPU clock's
    // 4 ticks (62.5 ms on Windows) fits within the 20 000 runs a sample may hold. At 200 items it did not, so the small
    // side's sample covered only 1-2 ticks of that clock.
    const r = measureGrowth({ label: 'self-test fast quadratic', sizes: [400, 1600], prepare: makeInput, measure: fastQuadratic });
    expect(r.small.best).toBeLessThan(0.05);
    expect(r.ratio, describeGrowth('self-test fast quadratic', [400, 1600], r)).toBeGreaterThanOrEqual(r.maxRatio);
  });
});
