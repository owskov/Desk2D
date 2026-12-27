import type { CadDocument } from './types';
import { compareDrawings, type DwgCompareResult } from './analysisOps';
import { runGeometryDoctor, type GeometryDoctorOptions, type GeometryDoctorReport } from './v4ModifyOps';
import type { CadWorkerRequest, CadWorkerResponse } from './cadWorker';

/**
 * FR-035: Real Bundled Multi-Core Web Worker Pool & Hardware Telemetry.
 * Offloads heavy CPU-bound CAD operations (`geomDoctor`, `compare`, `nest`) to a persistent
 * Vite module Web Worker (`cadWorker.ts`) in browser runtimes, with automatic fallback in Node/Vitest.
 */

export type CadWorkerTaskKind = 'geomDoctor' | 'compare' | 'nest' | 'custom';

/** Typed error for aborted/timed-out worker jobs so callers NEVER rerun them synchronously on the UI thread. */
export class WorkerAbortError extends Error {
  readonly reason: 'timeout' | 'cancelled' | 'worker_error';
  constructor(reason: 'timeout' | 'cancelled' | 'worker_error', message: string) {
    super(message);
    this.name = 'WorkerAbortError';
    this.reason = reason;
  }
}

export interface DispatchWorkerOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** When false (e.g. untrusted JS plugins in browser), reject instead of falling back to main thread on worker errors. Default true. */
  allowFallbackOnError?: boolean;
  /** Use an isolated dedicated Worker for this job so cancelling/terminating it NEVER disrupts other in-flight jobs. */
  dedicatedWorker?: boolean;
  /** Interim progress posted by jobs that report it (worker runs only; the main-thread fallback reports none). */
  onProgress?: (progress: unknown) => void;
}

export interface CadWorkerTelemetry {
  workerSupported: boolean;
  workerActive: boolean;
  hardwareConcurrency: number;
  webgl2Supported: boolean;
  tasksCompleted: number;
  workerTasksCompleted: number;
  lastDurationMs: number;
}

let completedTasks = 0;
let workerCompletedTasks = 0;
let lastTaskDurationMs = 0;
let nextMsgId = 1;
let sharedWorker: Worker | null = null;
const pending = new Map<
  number,
  {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
    onProgress?: (progress: unknown) => void;
  }
>();

function rejectAllPending(reason: 'cancelled' | 'worker_error', message: string): void {
  const entries = [...pending.values()];
  pending.clear();
  for (const entry of entries) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.reject(new WorkerAbortError(reason, message));
  }
}

function getOrCreateCadWorker(): Worker | null {
  if (typeof Worker === 'undefined' || typeof window === 'undefined') return null;
  if (sharedWorker) return sharedWorker;
  try {
    const w = new Worker(new URL('./cadWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<CadWorkerResponse>) => {
      const entry = pending.get(ev.data.id);
      if (!entry) return;
      if ('progress' in ev.data) {
        entry.onProgress?.(ev.data.progress);
        return;
      }
      if (entry.timer) clearTimeout(entry.timer);
      pending.delete(ev.data.id);
      if (ev.data.ok) entry.resolve(ev.data.result);
      else entry.reject(new Error(ev.data.error));
    };
    const handleFatal = (msg: string) => {
      sharedWorker = null;
      rejectAllPending('worker_error', msg);
    };
    w.onerror = (err) => handleFatal(err.message || 'CAD Worker crashed');
    w.onmessageerror = () => handleFatal('CAD Worker message deserialization failed');
    sharedWorker = w;
    return w;
  } catch {
    return null;
  }
}

export function terminateCadWorkerPool(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  rejectAllPending('cancelled', 'CAD Worker pool terminated');
}

export function detectHardwareCapabilities(): CadWorkerTelemetry {
  const workerSupported = typeof Worker !== 'undefined';
  const hardwareConcurrency =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? Math.max(1, navigator.hardwareConcurrency)
      : 1;
  // Detect WebGL2 from the global constructor only. Desk2D renders with Canvas 2D, so creating a
  // throw-away WebGL context here would allocate a GPU context nobody uses. On macOS machines whose
  // GPU stack drops it (e.g. GPU-less Intel VMs), WebKit then logs "WebGL: context lost." as a
  // console error.
  const webgl2Supported = typeof globalThis.WebGL2RenderingContext === 'function';
  return {
    workerSupported,
    workerActive: sharedWorker !== null,
    hardwareConcurrency,
    webgl2Supported,
    tasksCompleted: completedTasks,
    workerTasksCompleted: workerCompletedTasks,
    lastDurationMs: lastTaskDurationMs,
  };
}

export type CadWorkerRequestPayload = CadWorkerRequest extends infer U
  ? U extends { id: number }
    ? Omit<U, 'id'>
    : never
  : never;

export async function dispatchWorkerOrFallback<T>(
  req: CadWorkerRequestPayload,
  fallback: () => T | Promise<T>,
  timeoutOrOpts: number | DispatchWorkerOptions = 15000,
): Promise<{ result: T; durationMs: number; usedWorker: boolean }> {
  const opts: DispatchWorkerOptions =
    typeof timeoutOrOpts === 'number' ? { timeoutMs: timeoutOrOpts } : timeoutOrOpts;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const signal = opts.signal;
  const allowFallbackOnError = opts.allowFallbackOnError ?? true;

  if (signal?.aborted) {
    throw new WorkerAbortError('cancelled', 'CAD Worker job cancelled before start');
  }

  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const canUseWorkers = typeof Worker !== 'undefined' && typeof window !== 'undefined';

  if (canUseWorkers) {
    const id = nextMsgId++;
    if (opts.dedicatedWorker) {
      let dedicated: Worker | null = null;
      let startupErr: unknown = null;
      try {
        dedicated = new Worker(new URL('./cadWorker.ts', import.meta.url), { type: 'module' });
      } catch (err) {
        startupErr = err;
        dedicated = null;
      }
      if (!dedicated && !allowFallbackOnError) {
        throw new WorkerAbortError(
          'worker_error',
          `Dedicated CAD Worker failed to start: ${startupErr instanceof Error ? startupErr.message : String(startupErr ?? 'Worker unavailable')}`,
        );
      }
      if (dedicated) {
        const w = dedicated;
        try {
          const result = (await new Promise<unknown>((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
              if (timer) clearTimeout(timer);
              if (signal) signal.removeEventListener('abort', onAbort);
              w.terminate();
            };
            const finishResolve = (v: unknown) => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve(v);
            };
            const finishReject = (e: Error) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(e);
            };
            const onAbort = () => finishReject(new WorkerAbortError('cancelled', 'CAD Worker job cancelled'));
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            const timer =
              timeoutMs > 0
                ? setTimeout(
                    () => finishReject(new WorkerAbortError('timeout', `CAD Worker timed out after ${timeoutMs} ms`)),
                    timeoutMs,
                  )
                : undefined;
            w.onmessage = (ev: MessageEvent<CadWorkerResponse>) => {
              if (ev.data.id !== id) return;
              if ('progress' in ev.data) {
                if (!settled) opts.onProgress?.(ev.data.progress);
                return;
              }
              if (ev.data.ok) finishResolve(ev.data.result);
              else finishReject(new Error(ev.data.error));
            };
            w.onerror = (err) => finishReject(new WorkerAbortError('worker_error', err.message || 'CAD Worker crashed'));
            w.onmessageerror = () => finishReject(new WorkerAbortError('worker_error', 'CAD Worker message error'));
            try {
              w.postMessage({ ...req, id });
            } catch (postErr) {
              finishReject(postErr instanceof Error ? postErr : new Error(String(postErr)));
            }
          })) as T;
          const durationMs = Math.max(0, Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start).toFixed(2)));
          completedTasks++;
          workerCompletedTasks++;
          lastTaskDurationMs = durationMs;
          return { result, durationMs, usedWorker: true };
        } catch (err) {
          // NEVER fall back to main thread on timeout, user cancel, or when worker-only execution is requested!
          if (err instanceof WorkerAbortError && (err.reason === 'timeout' || err.reason === 'cancelled')) {
            throw err;
          }
          if (!allowFallbackOnError) {
            throw err instanceof Error ? err : new Error(String(err));
          }
        }
      }
    } else {
      const w = getOrCreateCadWorker();
      if (w) {
        try {
          const result = (await new Promise<unknown>((resolve, reject) => {
            const onAbort = () => {
              if (!pending.has(id)) return;
              const entry = pending.get(id);
              if (entry?.timer) clearTimeout(entry.timer);
              pending.delete(id);
              reject(new WorkerAbortError('cancelled', 'CAD Worker job cancelled'));
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            const timer =
              timeoutMs > 0
                ? setTimeout(() => {
                    if (!pending.has(id)) return;
                    pending.delete(id);
                    if (signal) signal.removeEventListener('abort', onAbort);
                    // Terminate hung shared worker cleanly (rejects others with cancelled, never main-thread rerun)
                    if (sharedWorker) {
                      sharedWorker.terminate();
                      sharedWorker = null;
                    }
                    rejectAllPending('cancelled', 'CAD Worker pool reset after timeout');
                    reject(new WorkerAbortError('timeout', `CAD Worker timed out after ${timeoutMs} ms`));
                  }, timeoutMs)
                : undefined;
            pending.set(id, {
              resolve: (v) => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve(v);
              },
              reject: (e) => {
                if (signal) signal.removeEventListener('abort', onAbort);
                reject(e);
              },
              timer,
              onProgress: opts.onProgress,
            });
            try {
              w.postMessage({ ...req, id });
            } catch (postErr) {
              if (timer) clearTimeout(timer);
              if (signal) signal.removeEventListener('abort', onAbort);
              pending.delete(id);
              reject(postErr instanceof Error ? postErr : new Error(String(postErr)));
            }
          })) as T;
          const durationMs = Math.max(0, Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start).toFixed(2)));
          completedTasks++;
          workerCompletedTasks++;
          lastTaskDurationMs = durationMs;
          return { result, durationMs, usedWorker: true };
        } catch (err) {
          // NEVER fall back to main thread on timeout or cancellation!
          if (err instanceof WorkerAbortError && (err.reason === 'timeout' || err.reason === 'cancelled')) {
            throw err;
          }
          if (!allowFallbackOnError) {
            throw err instanceof Error ? err : new Error(String(err));
          }
        }
      }
    }
  }

  if (signal?.aborted) {
    throw new WorkerAbortError('cancelled', 'CAD Worker job cancelled');
  }
  if (!allowFallbackOnError) {
    throw new WorkerAbortError(
      'worker_error',
      'CAD Worker is unavailable; synchronous main-thread fallback is disabled.',
    );
  }
  const result = await fallback();
  const durationMs = Math.max(0, Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start).toFixed(2)));
  completedTasks++;
  lastTaskDurationMs = durationMs;
  return { result, durationMs, usedWorker: false };
}

export function runGeometryDoctorAsync(
  doc: CadDocument,
  options?: GeometryDoctorOptions,
): Promise<{ result: GeometryDoctorReport; durationMs: number; usedWorker: boolean }> {
  return dispatchWorkerOrFallback(
    { kind: 'geomDoctor', doc, options },
    () => runGeometryDoctor(doc, options),
  );
}

export function runCompareDrawingsAsync(
  docA: CadDocument,
  docB: CadDocument,
  tol?: number,
): Promise<{ result: DwgCompareResult; durationMs: number; usedWorker: boolean }> {
  return dispatchWorkerOrFallback(
    { kind: 'compare', docA, docB, tol },
    () => compareDrawings(docA, docB, tol),
  );
}

export async function runCadBackgroundTask<TInput, TResult>(
  _kind: CadWorkerTaskKind,
  input: TInput,
  compute: (data: TInput) => TResult,
): Promise<{ result: TResult; durationMs: number; usedWorker: boolean }> {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const result = compute(input);
  const durationMs = Math.max(0, Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start).toFixed(2)));
  completedTasks++;
  lastTaskDurationMs = durationMs;
  return { result, durationMs, usedWorker: false };
}
