/**
 * Renderer memory guard for very large imports.
 *
 * Chromium-based runtimes (Edge, Chrome, the WebView2 desktop shell) cap the JavaScript heap at a few GB
 * and kill the page with an "Out of Memory" error page when it is exceeded — no exception reaches the app.
 * Long-running imports therefore stop early, with an actionable message, once the heap nears that limit.
 * Runtimes without `performance.memory` (Firefox, WebKit, Node) report "not exhausted".
 */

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

/** A save stopped because writing the file would exhaust the memory the app can use; nothing was written. */
export class SaveTooLargeError extends Error {
  constructor() {
    super('The drawing is too large to save in this format on this device: it needs more memory than the app can use.');
    this.name = 'SaveTooLargeError';
  }
}
