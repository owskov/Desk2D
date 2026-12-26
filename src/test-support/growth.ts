// Test-only helper (never imported by app code): growth checks that do not depend on how busy the PC is (#203).
//
// A fixed millisecond limit fails whenever other processes compete for the processor, even when the code is
// unchanged. A growth check instead runs the same operation at a small and a big input size, interleaved so both
// share the same load, and holds the ratio of the two costs against a limit. A regression to a higher complexity
// class raises it: with sizes `k` times apart, linear code gives about k, n log n a little more and quadratic code
// about k². The default limit k^1.5 lies halfway (on a log scale) between linear and quadratic: 8 for k = 4.
//
// The clock (tidsproever-belastning-01): in Node every sample is timed in CPU time of this thread
// (`process.threadCpuUsage`), not wall time. Time the thread spends waiting while other processes run is not counted,
// so a busy PC no longer lands in one sample and not the other. On Windows that clock advances in scheduler ticks of
// about 15.6 ms, so a sample spans at least GROWTH_CPU_TICKS_PER_SAMPLE ticks. With that clock the ratio is the median
// of the ratios within the pairs (the two samples of a pair are taken back to back). Load no longer has to be filtered
// out by taking the fastest sample, and the fastest sample is what broke: V8 (Node 24) can run a hot loop ~10x slower
// for hundreds of calls before it switches to its fastest code, and longer on a busy PC, where its compiler threads
// wait. When the switch fell between the small and the big sample of the last pair, the fastest small sample and the
// fastest big sample came from different code, and the ratio was off by that factor in either direction. Both
// samples of a pair run the same code except in the one pair the switch falls in, which cannot move the median.
// Where no CPU clock exists (a browser) the wall clock is used with the statistics described at `ratioOf`.
// Where the work can be counted instead of timed, prefer `expectWorkGrowth` in ./workCount, which no load can move.
//
// What a growth check does not catch: a constant-factor slowdown that keeps the complexity (for example 2x slower
// everywhere). Such a change shows in the `[growth]` log line, which still prints both absolute times.
import { expect } from 'vitest';

export interface GrowthSamples {
  /** Runs per timed sample in the last pair (calibrated per side, see `minSampleMs`). */
  reps: number;
  /** Every timed sample, in ms per single run. */
  readonly times: number[];
  /** Fastest sample, in ms per single run. */
  best: number;
}

export interface GrowthCheck<T, R> {
  label: string;
  /** Small and big input size. The ratio between them is the expected growth of linear code. */
  sizes: readonly [number, number];
  /** Builds the input for one run at size n. Runs untimed, once per timed run, so identity caches never hit. */
  prepare: (n: number) => T;
  /** The operation under test. Only this is timed. */
  measure: (input: T, n: number) => R;
  /** Fails when best(big) / best(small) reaches this. Default (big/small)^1.5. */
  maxRatio?: number;
  /** Runs per timed sample are raised, for each size on its own, until one sample takes at least this long. */
  minSampleMs?: number;
  /** Optional checks on the result at each size (run once, outside the timing). */
  check?: (result: R, n: number) => void;
}

export interface GrowthResult<R> {
  ratio: number;
  maxRatio: number;
  small: GrowthSamples;
  big: GrowthSamples;
  resultSmall: R;
  resultBig: R;
}

/** Interleaved pairs always taken. */
export const GROWTH_MIN_PAIRS = 3;
/** Pairs taken while the check has run less than GROWTH_PAIRS_BUDGET_MS. */
export const GROWTH_USUAL_PAIRS = 5;
/** Upper bound on pairs while the ratio is still over the limit (a burst of load can hit one size only). */
export const GROWTH_MAX_PAIRS = 12;
/** Upper bound on runs per timed sample. */
const MAX_REPS = 20_000;

/**
 * Proof mode for the report (never set in normal runs): `DESK2D_GROWTH_MUTANT=quadratic` makes every growth check
 * do its per-item work n/nSmall times over, which is exactly what a regression from linear to quadratic looks like
 * (for example an indexed lookup replaced by a scan). Each check must then fail.
 */
const MUTANT = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  ?.DESK2D_GROWTH_MUTANT;

const fmt = (s: GrowthSamples): string => `[${s.times.map((t) => t.toFixed(1)).join(', ')}]`;

type CpuUsage = () => { user: number; system: number };
const nodeProcess = (globalThis as { process?: { threadCpuUsage?: CpuUsage; cpuUsage?: CpuUsage } }).process;
const cpuUsage: CpuUsage | undefined =
  typeof nodeProcess?.threadCpuUsage === 'function'
    ? () => nodeProcess.threadCpuUsage!()
    : typeof nodeProcess?.cpuUsage === 'function'
      ? () => nodeProcess.cpuUsage!()
      : undefined;

export interface GrowthClock {
  /** 'thread-cpu': CPU time of this thread; 'process-cpu': of the whole process; 'wall': elapsed time. */
  kind: 'thread-cpu' | 'process-cpu' | 'wall';
  /** Current reading in ms. */
  now: () => number;
  /** Smallest step the clock advances by, in ms (about 15.6 for CPU time on Windows, microseconds elsewhere). */
  tickMs: number;
}

/** A timed sample spans at least this many clock ticks, so its rounding to whole ticks stays small. */
export const GROWTH_CPU_TICKS_PER_SAMPLE = 4;

let clock: GrowthClock | undefined;
/** The clock every growth check times with. Measured once: its step size decides the shortest useful sample. */
export function growthClock(): GrowthClock {
  if (clock) return clock;
  if (!cpuUsage) return (clock = { kind: 'wall', now: () => performance.now(), tickMs: 0.001 });
  const now = (): number => {
    const u = cpuUsage();
    return (u.user + u.system) / 1000;
  };
  // Busy-wait for two steps of the clock and take the larger: one wait costs at most two ticks (about 31 ms on Windows).
  const step = (): number => {
    const t0 = now();
    const until = performance.now() + 200;
    let t = t0;
    while (t === t0 && performance.now() < until) t = now();
    return t - t0;
  };
  step();
  const tickMs = Math.max(0.001, step(), step());
  return (clock = { kind: nodeProcess?.threadCpuUsage ? 'thread-cpu' : 'process-cpu', now, tickMs });
}

/** One timed operation: `prepare` runs untimed before every run, `measure` is timed. */
interface TimedOp<T, R> {
  prepare: () => T;
  measure: (input: T) => R;
  /** Runs per sample multiplied by this (proof mode only). */
  factor: number;
}

interface PairResult {
  ratio: number;
  small: GrowthSamples;
  big: GrowthSamples;
}

/**
 * Time limits for one check, so a test stays well inside its timeout on a saturated PC: pairs beyond GROWTH_MIN_PAIRS
 * are taken only while the measured pairs have run less than GROWTH_PAIRS_BUDGET_MS, and extra pairs while the ratio
 * is over the limit only while they have run less than GROWTH_BUDGET_MS. Heavy operations (50-400 ms/run) still need
 * enough budget to reach GROWTH_USUAL_PAIRS so the pair-ratio median activates, and to take recovery pairs after a
 * transient load burst.
 */
const GROWTH_PAIRS_BUDGET_MS = 6000;
const GROWTH_BUDGET_MS = 15000;

/**
 * Times `top` and `bottom` in interleaved pairs under the same load and returns best(top) / best(bottom), taking
 * more pairs (up to GROWTH_MAX_PAIRS) only while the ratio is still at or over `maxRatio`.
 *
 * With `equalize`, both sides time windows of the same length: the faster operation is repeated, with a fresh input
 * each time, until one sample takes as long as one sample of the slower side (and at least minSampleMs). That matters
 * on a saturated PC: a long window is almost always interrupted and a short one often is not, so with unequal windows
 * the fastest long sample would carry more load than the fastest short one, and the ratio would rise with the load.
 * Only the time per single run is compared.
 */
function timePair<A, B>(
  top: TimedOp<A, unknown>,
  bottom: TimedOp<B, unknown>,
  maxRatio: number,
  minSampleMs: number,
  equalize: boolean,
): PairResult {
  const { now, tickMs, kind } = growthClock();
  const cpuClock = kind !== 'wall';
  const sample = <T>(op: TimedOp<T, unknown>, reps: number): number => {
    const runs = reps * op.factor;
    const inputs: T[] = [];
    for (let i = 0; i < runs; i++) inputs.push(op.prepare());
    const t0 = now();
    for (let i = 0; i < runs; i++) op.measure(inputs[i]);
    return now() - t0;
  };
  // Batch size per side: double the runs until one sample takes minSampleMs. This first estimate of the time per run
  // can be far too high on a busy PC (one interrupted sample), so with `equalize` the batch sizes are set again before
  // every pair from the fastest run seen so far on each side, which only gets closer to the code's own cost.
  const estimate = <T>(op: TimedOp<T, unknown>): { reps: number; perRun: number } => {
    let reps = 1;
    let t = sample(op, 1);
    while (t < minSampleMs && reps < MAX_REPS) {
      // Below two clock steps a reading says too little to extrapolate from (on a coarse clock it is often 0).
      const grow = t < 2 * tickMs ? reps * 4 : Math.ceil((reps * minSampleMs) / Math.max(t, 0.01));
      reps = Math.min(MAX_REPS, Math.max(reps * 2, grow));
      t = sample(op, reps);
    }
    return { reps, perRun: Math.max(t, tickMs / 2, 0.001) / reps };
  };
  const eTop = estimate(top);
  const eBottom = estimate(bottom);
  // Start the pair time budget after calibration so heavy operations do not spend their budget before pair 0.
  const started = performance.now();
  const small: GrowthSamples = { reps: eBottom.reps, times: [], best: eBottom.perRun };
  const big: GrowthSamples = { reps: eTop.reps, times: [], best: eTop.perRun };
  const fitReps = (): void => {
    if (!equalize) return;
    const windowMs = Math.max(minSampleMs, big.best, small.best);
    const fit = (perRun: number): number => Math.min(MAX_REPS, Math.max(1, Math.round(windowMs / perRun)));
    big.reps = fit(big.best);
    // Cap small.reps so a one-off spike in estimate(top) on a busy PC cannot blow up small's batch size and burn
    // the pair budget, while still meeting minSampleMs and equalizing any ratio up to maxRatio.
    const minSmallReps = Math.min(MAX_REPS, Math.max(1, Math.round(minSampleMs / small.best)));
    const maxUsefulSmallReps = Math.max(minSmallReps, Math.ceil(maxRatio) * big.reps);
    small.reps = Math.min(fit(small.best), maxUsefulSmallReps);
  };
  const take = <T>(into: GrowthSamples, op: TimedOp<T, unknown>): void => {
    const ms = sample(op, into.reps);
    const perRunMs = ms / into.reps;
    into.times.push(perRunMs);
    // A reading under one clock step says too little about the cost per run to size the next batch from (a coarse
    // CPU clock can read 0, which sized the batch to MAX_REPS).
    if (ms >= tickMs) into.best = Math.min(into.best, perRunMs);
  };
  // Growth checks (equalized windows) use two estimates of the same ratio, and the lower one counts: fastest against
  // fastest, and, from GROWTH_USUAL_PAIRS pairs on, the median of the ratios within each pair (the two samples of a
  // pair are taken back to back, so they share the same load). On a saturated PC an unlucky sample can raise either
  // one; both rise together only when the code itself grows faster. A real regression multiplies every sample of the
  // big size, so it raises both. The median of fewer pairs is too noisy to count (it hid a quadratic mutant once).
  // Cheaper-than checks use fastest against fastest only: there the costly side times the longer window, so load
  // already pushes the ratio down, and a noisy costly sample would pull the median down further and hide a regression.
  // The 0.05 ms timer-jitter floor applies to the timed sample window (shared across `small.reps` runs), so per-run
  // jitter scales down with `small.reps`. Keeping the floor unscaled clamped sub-0.05 ms operations up to 0.05 ms even
  // when batched into a >= 15 ms window, hiding quadratic mutants on fast cache-resident inputs.
  // The floor is also never under one step of the clock: a coarse CPU clock can read 0 for a short sample.
  // With the CPU clock (see the top of this file) the ratio is the median of the pair ratios from the first pair on,
  // for growth and cheaper-than checks alike: no load is in any sample, so neither needs the fastest sample.
  const ratioOf = (): number => {
    const floor = Math.max(0.05, tickMs) / Math.max(1, small.reps);
    const pairMedian = (): number => {
      const pairRatios = big.times.map((t, i) => t / Math.max(small.times[i], floor)).sort((x, y) => x - y);
      const mid = pairRatios.length >> 1;
      return pairRatios.length % 2 ? pairRatios[mid] : (pairRatios[mid - 1] + pairRatios[mid]) / 2;
    };
    if (cpuClock) return pairMedian();
    const fastest = (s: GrowthSamples): number => Math.min(...s.times);
    const bestRatio = fastest(big) / Math.max(fastest(small), floor);
    if (!equalize || big.times.length < GROWTH_USUAL_PAIRS) return bestRatio;
    return Math.min(bestRatio, pairMedian());
  };
  const elapsed = (): number => performance.now() - started;
  let pairs = 0;
  while (
    pairs < GROWTH_MIN_PAIRS ||
    (pairs < GROWTH_USUAL_PAIRS && elapsed() < GROWTH_PAIRS_BUDGET_MS) ||
    (ratioOf() >= maxRatio && pairs < GROWTH_MAX_PAIRS && elapsed() < GROWTH_BUDGET_MS)
  ) {
    fitReps();
    // Alternate the order inside each pair so a steady change in load does not favour one side.
    if (pairs % 2 === 0) {
      take(small, bottom);
      take(big, top);
    } else {
      take(big, top);
      take(small, bottom);
    }
    pairs++;
  }
  // `best` reports the fastest timed sample (the calibration estimate only seeds the batch sizes).
  small.best = Math.min(...small.times);
  big.best = Math.min(...big.times);
  return { ratio: ratioOf(), small, big };
}

/** The shortest timed sample: the caller's (default 15 ms), and never under GROWTH_CPU_TICKS_PER_SAMPLE clock steps. */
const sampleWindowMs = (requested: number | undefined): number => {
  const { kind, tickMs } = growthClock();
  return Math.max(requested ?? 15, kind === 'wall' ? 0 : GROWTH_CPU_TICKS_PER_SAMPLE * tickMs);
};

export function measureGrowth<T, R>(check: GrowthCheck<T, R>): GrowthResult<R> {
  const [nSmall, nBig] = check.sizes;
  if (!(nBig > nSmall && nSmall > 0)) throw new Error(`growth check ${check.label}: sizes must be 0 < small < big`);
  const k = nBig / nSmall;
  const maxRatio = check.maxRatio ?? Math.pow(k, 1.5);
  const mutantFactor = (n: number): number => (MUTANT === 'quadratic' ? Math.max(1, Math.round(n / nSmall)) : 1);

  // Untimed warm-up at both sizes, so JIT compilation and one-time setup are not charged to a measured run.
  const resultSmall = check.measure(check.prepare(nSmall), nSmall);
  const warmBigStart = performance.now();
  const resultBig = check.measure(check.prepare(nBig), nBig);
  const warmBigMs = performance.now() - warmBigStart;
  check.check?.(resultSmall, nSmall);
  check.check?.(resultBig, nBig);

  const minSampleMs = sampleWindowMs(check.minSampleMs);
  // Fast operations (< minSampleMs) can still sit in Ignition/Maglev (or mid-reopt after earlier tests in the same
  // file deoptimized shared helpers) after a single warm-up call. Warm both sizes equally for a short untimed window
  // so estimate() and pair 0 measure steady-state JIT code on both sides.
  if (warmBigMs < minSampleMs) {
    const warmUntil = performance.now() + Math.min(minSampleMs * 2, 30);
    for (let w = 0; w < 16 && performance.now() < warmUntil; w++) {
      check.measure(check.prepare(nSmall), nSmall);
      check.measure(check.prepare(nBig), nBig);
    }
  }

  const op = (n: number): TimedOp<T, R> => ({
    prepare: () => check.prepare(n),
    measure: (input) => check.measure(input, n),
    factor: mutantFactor(n),
  });
  const r = timePair(op(nBig), op(nSmall), maxRatio, minSampleMs, true);
  return { ...r, maxRatio, resultSmall, resultBig };
}

export interface CheaperCheck<A, B> {
  label: string;
  /** The operation that must stay cheap (for example a hover that skips the work). */
  cheap: { name: string; prepare: () => A; measure: (input: A) => unknown };
  /** The reference operation on the same input (for example the click that does the work). */
  costly: { name: string; prepare: () => B; measure: (input: B) => unknown };
  /** Fails when best(cheap) / best(costly) reaches this. */
  maxRatio: number;
  minSampleMs?: number;
}

/**
 * Load-independent check that one operation stays much cheaper than another on the same input: both are timed in
 * interleaved pairs under the same load, and only their ratio is held against the limit. Logs one `[growth]` line.
 */
export function expectCheaperThan<A, B>(check: CheaperCheck<A, B>): PairResult {
  check.cheap.measure(check.cheap.prepare());
  check.costly.measure(check.costly.prepare());
  const r = timePair(
    { prepare: check.cheap.prepare, measure: check.cheap.measure, factor: 1 },
    { prepare: check.costly.prepare, measure: check.costly.measure, factor: 1 },
    check.maxRatio,
    sampleWindowMs(check.minSampleMs),
    // Not equalized: the costly side times the longer window, so load pushes this ratio down rather than up, and
    // stretching the cheap side to the costly side's window would only add time.
    false,
  );
  const detail =
    `${check.label} [${growthClock().kind}] t(${check.cheap.name})=${r.big.best.toFixed(2)} ms t(${check.costly.name})=${r.small.best.toFixed(2)} ms ` +
    `ratio=${r.ratio.toFixed(3)} limit=${check.maxRatio} reps=${r.big.reps}/${r.small.reps} ` +
    `runs(${check.cheap.name})=${fmt(r.big)} runs(${check.costly.name})=${fmt(r.small)}`;
  console.info(`[growth] ${detail}`);
  expect(r.ratio, `cheaper ${detail}`).toBeLessThan(check.maxRatio);
  return r;
}

export function describeGrowth(label: string, sizes: readonly [number, number], r: GrowthResult<unknown>): string {
  const [nSmall, nBig] = sizes;
  return (
    `${label}${MUTANT ? ` [mutant ${MUTANT}]` : ''} [${growthClock().kind}] t(${nSmall})=${r.small.best.toFixed(2)} ms ` +
    `t(${nBig})=${r.big.best.toFixed(2)} ms ratio=${r.ratio.toFixed(2)} limit=${r.maxRatio.toFixed(2)} ` +
    `reps=${r.small.reps}/${r.big.reps} runs${nSmall}=${fmt(r.small)} runs${nBig}=${fmt(r.big)}`
  );
}

/**
 * Growth check: fails only when the operation grows faster with its input than the limit allows, never because
 * the PC is busy. Logs one `[growth]` line with both absolute times, so the margin can be read in the test log.
 */
export function expectGrowth<T, R>(check: GrowthCheck<T, R>): GrowthResult<R> {
  const result = measureGrowth(check);
  const detail = describeGrowth(check.label, check.sizes, result);
  console.info(`[growth] ${detail}`);
  // In proof mode every check in a test must be seen to fail, so a failed check does not stop the ones after it.
  (MUTANT ? expect.soft : expect)(result.ratio, `growth ${detail}`).toBeLessThan(result.maxRatio);
  return result;
}
