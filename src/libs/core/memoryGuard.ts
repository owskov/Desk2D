/**
 * Renderer memory guard for very large imports.
 *
 * Chromium-based runtimes (Edge, Chrome, the WebView2 desktop shell) cap the JavaScript heap at a few GB
 * and kill the page with an "Out of Memory" error page when it is exceeded — no exception reaches the app.
 * Long-running imports therefore stop early, with an actionable message, once the heap nears that limit.
 * Runtimes without `performance.memory` (Firefox, WebKit, Node) report "not exhausted".
 */

type HostInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The desktop host's command bridge (Tauri), or null in a browser. */
function hostInvoke(): HostInvoke | null {
  const invoke = (globalThis as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? (invoke as HostInvoke) : null;
}

interface ChromiumMemoryInfo {
  usedJSHeapSize: number;
  jsHeapSizeLimit: number;
}

/** Share of the JS heap limit above which an import is stopped instead of risking a renderer crash. */
export const IMPORT_HEAP_STOP_FRACTION = 0.85;

export function readJsHeapUsage(perf: unknown = typeof performance !== 'undefined' ? performance : undefined): ChromiumMemoryInfo | null {
  const mem = (perf as { memory?: Partial<ChromiumMemoryInfo> } | undefined)?.memory;
  if (!mem) return null;
  const used = Number(mem.usedJSHeapSize);
  const limit = Number(mem.jsHeapSizeLimit);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return null;
  return { usedJSHeapSize: used, jsHeapSizeLimit: limit };
}

/** True when the JS heap is above `fraction` of its limit (Chromium only). */
export function isJsHeapNearLimit(fraction = IMPORT_HEAP_STOP_FRACTION, perf?: unknown): boolean {
  const usage = perf === undefined ? readJsHeapUsage() : readJsHeapUsage(perf);
  return usage !== null && usage.usedJSHeapSize > usage.jsHeapSizeLimit * fraction;
}

/**
 * Frees unreachable JS memory before giving up. A closed huge drawing can leave gigabytes of garbage that
 * V8 only collects once it runs short or after a long idle period, so `isExhausted` may report a full heap
 * that is mostly garbage. The desktop host (WebView2) can run a full collection on request; this asks for
 * one and waits up to `maxWaitMs` for `isExhausted` to clear. Resolves true when memory is available
 * again; false in browsers (no such call) or when the memory really is in use.
 */
export async function relieveJsHeap(
  isExhausted: () => boolean = () => isJsHeapNearLimit(),
  opts: { maxWaitMs?: number; invoke?: HostInvoke | null; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const invoke = opts.invoke !== undefined ? opts.invoke : hostInvoke();
  if (!invoke) return !isExhausted();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  try {
    if ((await invoke('collect_garbage')) !== true) return !isExhausted();
  } catch {
    return !isExhausted(); // older desktop host without the command
  }
  // The collection runs on this thread once the host has delivered the request.
  const maxWaitMs = opts.maxWaitMs ?? 3000;
  for (let waited = 0; waited < maxWaitMs; waited += 100) {
    await sleep(100);
    if (!isExhausted()) return true;
  }
  return false;
}

/** A save stopped because writing the file would exhaust the memory the app can use; nothing was written. */
export class SaveTooLargeError extends Error {
  constructor() {
    super('The drawing is too large to save in this format on this device: it needs more memory than the app can use.');
    this.name = 'SaveTooLargeError';
  }
}
