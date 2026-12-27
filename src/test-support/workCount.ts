// Test-only helper (never imported by app code): deterministic work-counting checks that are
// 100% independent of CPU speed, OS scheduler jitter, and background machine load.
//
// Instead of timing wall-clock milliseconds, each check counts exact operations executed by the
// algorithm under test (array element reads on Proxied input collections, geometry math calls
// such as Math.hypot / Math.sqrt / Math.atan2, plus optional module step counters for internal
// typed-array loops). The ratio work(big) / work(small) (or work(cheap) / work(costly)) is an
// exact deterministic number that does not move when the PC is at 100% CPU.
import { expect } from 'vitest';

export interface WorkCounter {
  reads: number;
  math: number;
  extra: number;
}

export interface WorkSample<R> {
  result: R;
  total: number;
  reads: number;
  math: number;
  extra: number;
}

const ARRAY_KEYS_TO_WRAP = new Set([
  'entities',
  'constraints',
  'vertices',
  'loops',
  'points',
  'polyVerts',
  'candidateIds',
  'lines',
  'src',
  'dst',
  'sourceVerts',
  'targetVerts',
]);

function isArrayIndexProp(prop: string | symbol): boolean {
  if (typeof prop !== 'string' || prop.length === 0) return false;
  const c0 = prop.charCodeAt(0);
  if (c0 < 48 || c0 > 57) return false;
  for (let i = 1; i < prop.length; i++) {
    const c = prop.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/**
 * Recursively wraps arrays (and selected array-holding fields of plain objects / CAD documents)
 * in lightweight Proxies that increment `counter.reads` on every numeric element access.
 *
 * Preserves identity across repeated references via `seen` WeakMap so WeakMap caches keyed on
 * `doc.entities`, `poly.vertices`, etc. behave identically to unwrapped objects.
 */
export function instrumentWorkInput<T>(
  value: T,
  counter: WorkCounter,
  seen = new WeakMap<object, unknown>(),
  depth = 0,
): T {
  if (value === null || typeof value !== 'object' || depth > 5) return value;
  const existing = seen.get(value as object);
  if (existing !== undefined) return existing as T;

  if (Array.isArray(value)) {
    // Wrap nested array items (e.g. CadEntity objects with `.vertices`, or Point2D[][] loops) first
    const items = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const el = value[i];
      if (el !== null && typeof el === 'object') {
        if (Array.isArray(el)) {
          items[i] = instrumentWorkInput(el, counter, seen, depth + 1);
        } else if ('vertices' in el || 'loops' in el || 'points' in el || 'entities' in el || 'constraints' in el) {
          items[i] = instrumentWorkInput(el, counter, seen, depth + 1);
        } else {
          items[i] = el;
        }
      } else {
        items[i] = el;
      }
    }
    const proxy = new Proxy(items, {
      get(target, prop, receiver) {
        if (isArrayIndexProp(prop)) counter.reads++;
        return Reflect.get(target, prop, receiver);
      },
    });
    seen.set(value, proxy);
    return proxy as unknown as T;
  }

  // Only clone plain objects (never Map, Set, TypedArray, Date, RegExp, etc.)
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;

  const obj = value as Record<string, unknown>;
  let changed = false;
  const out: Record<string, unknown> = {};
  seen.set(value as object, out);
  for (const key of Object.keys(obj)) {
    const v = obj[key];
    if (v !== null && typeof v === 'object') {
      if (ARRAY_KEYS_TO_WRAP.has(key) || (depth <= 2 && ('entities' in v || 'vertices' in v || 'loops' in v || 'src' in v))) {
        const wrapped = instrumentWorkInput(v, counter, seen, depth + 1);
        if (wrapped !== v) changed = true;
        out[key] = wrapped;
      } else {
        out[key] = v;
      }
    } else {
      out[key] = v;
    }
  }
  if (!changed) {
    seen.set(value as object, value);
    return value;
  }
  return out as T;
}

/**
 * Runs `fn` once while counting `Math.hypot`, `Math.sqrt`, `Math.atan2` calls plus any
 * `counter.reads` recorded by `instrumentWorkInput` and any optional `readExtra()` step counter.
 */
export function runCountedWork<R>(
  counter: WorkCounter,
  fn: () => R,
  readExtra?: () => number,
): WorkSample<R> {
  counter.reads = 0;
  counter.math = 0;
  counter.extra = 0;

  const origHypot = Math.hypot;
  const origSqrt = Math.sqrt;
  const origAtan2 = Math.atan2;

  Math.hypot = function (...args: number[]) {
    counter.math++;
    return origHypot.apply(Math, args);
  };
  Math.sqrt = function (x: number) {
    counter.math++;
    return origSqrt.call(Math, x);
  };
  Math.atan2 = function (y: number, x: number) {
    counter.math++;
    return origAtan2.call(Math, y, x);
  };

  let result: R;
  try {
    result = fn();
  } finally {
    Math.hypot = origHypot;
    Math.sqrt = origSqrt;
    Math.atan2 = origAtan2;
  }

  counter.extra = readExtra ? readExtra() : 0;
  const total = counter.reads + counter.math + counter.extra;
  return {
    result,
    total,
    reads: counter.reads,
    math: counter.math,
    extra: counter.extra,
  };
}

export interface WorkGrowthCheck<T, R> {
  label: string;
  sizes: readonly [number, number];
  prepare: (n: number) => T;
  measure: (input: T, n: number) => R;
  /** Fails when work(big) / max(1, work(small)) >= maxRatio. Default (big/small)^1.5. */
  maxRatio?: number;
  /** Optional deterministic internal step counter (returns steps from the last call). */
  readExtraSteps?: () => number;
  /** Optional functional assertions run on both sizes' results. */
  check?: (result: R, n: number) => void;
  /** Disable automatic input Proxy wrapping (when only extraSteps/math should be counted). */
  skipInputProxy?: boolean;
}

export interface WorkGrowthResult<R> {
  ratio: number;
  maxRatio: number;
  small: WorkSample<R>;
  big: WorkSample<R>;
  resultSmall: R;
  resultBig: R;
}

export function expectWorkGrowth<T, R>(check: WorkGrowthCheck<T, R>): WorkGrowthResult<R> {
  const [nSmall, nBig] = check.sizes;
  if (!(nBig > nSmall && nSmall > 0)) {
    throw new Error(`work growth check ${check.label}: sizes must be 0 < small < big`);
  }
  const k = nBig / nSmall;
  const maxRatio = check.maxRatio ?? Math.pow(k, 1.5);

  const runAt = (n: number): WorkSample<R> => {
    const counter: WorkCounter = { reads: 0, math: 0, extra: 0 };
    const raw = check.prepare(n);
    const input = check.skipInputProxy ? raw : instrumentWorkInput(raw, counter);
    return runCountedWork(counter, () => check.measure(input, n), check.readExtraSteps);
  };

  const small = runAt(nSmall);
  const big = runAt(nBig);
  check.check?.(small.result, nSmall);
  check.check?.(big.result, nBig);

  const ratio = big.total / Math.max(1, small.total);
  const detail =
    `${check.label} work(${nSmall})=${small.total} (r=${small.reads},m=${small.math},x=${small.extra}) ` +
    `work(${nBig})=${big.total} (r=${big.reads},m=${big.math},x=${big.extra}) ` +
    `ratio=${ratio.toFixed(2)} limit=${maxRatio.toFixed(2)}`;
  console.info(`[work] ${detail}`);
  expect(ratio, `work growth ${detail}`).toBeLessThan(maxRatio);
  return { ratio, maxRatio, small, big, resultSmall: small.result, resultBig: big.result };
}

export interface WorkCheaperCheck<A, B> {
  label: string;
  cheap: { name: string; prepare: () => A; measure: (input: A) => unknown; skipInputProxy?: boolean };
  costly: { name: string; prepare: () => B; measure: (input: B) => unknown; skipInputProxy?: boolean };
  maxRatio: number;
  readExtraSteps?: () => number;
}

export function expectWorkCheaperThan<A, B>(check: WorkCheaperCheck<A, B>): { ratio: number; cheap: WorkSample<unknown>; costly: WorkSample<unknown> } {
  const cCheap: WorkCounter = { reads: 0, math: 0, extra: 0 };
  const inCheapRaw = check.cheap.prepare();
  const inCheap = check.cheap.skipInputProxy ? inCheapRaw : instrumentWorkInput(inCheapRaw, cCheap);
  const cheap = runCountedWork(cCheap, () => check.cheap.measure(inCheap), check.readExtraSteps);

  const cCostly: WorkCounter = { reads: 0, math: 0, extra: 0 };
  const inCostlyRaw = check.costly.prepare();
  const inCostly = check.costly.skipInputProxy ? inCostlyRaw : instrumentWorkInput(inCostlyRaw, cCostly);
  const costly = runCountedWork(cCostly, () => check.costly.measure(inCostly), check.readExtraSteps);

  const ratio = cheap.total / Math.max(1, costly.total);
  const detail =
    `${check.label} work(${check.cheap.name})=${cheap.total} (r=${cheap.reads},m=${cheap.math},x=${cheap.extra}) ` +
    `work(${check.costly.name})=${costly.total} (r=${costly.reads},m=${costly.math},x=${costly.extra}) ` +
    `ratio=${ratio.toFixed(4)} limit=${check.maxRatio}`;
  console.info(`[work] ${detail}`);
  expect(costly.total, `costly side did zero measurable work: ${detail}`).toBeGreaterThan(0);
  expect(ratio, `work cheaper ${detail}`).toBeLessThan(check.maxRatio);
  return { ratio, cheap, costly };
}

/**
 * Wraps each record (for example one text piece of a PDF) in a Proxy that adds one to `tally.reads` on every property
 * read, whatever its name. Code that looks at the records once each reads them a fixed number of times per record;
 * code that compares every record with every other reads them a number of times that grows with the square. The
 * nested values are returned unwrapped, and writes, spreads and identity checks work as on the records themselves.
 * Use it with `expectWorkGrowth({ skipInputProxy: true, readExtraSteps: () => tally.reads, ... })`, resetting
 * `tally.reads` at the start of `measure`.
 */
export function countRecordReads<T extends object>(records: readonly T[], tally: { reads: number }): T[] {
  const handler: ProxyHandler<T> = {
    get(target, prop) {
      tally.reads++;
      return Reflect.get(target, prop, target);
    },
  };
  return records.map((r) => new Proxy(r, handler));
}
