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

/**
 * Share of the JS heap limit above which a fully read drawing is not shown. Showing it (layout fit, first
 * render, scene index) needs headroom the parse guard does not cover. Measured in Chromium with a 4 GB heap:
 * the third open 300 MB synthetic DXF ends its parse at ~64 % (garbage included) and opens fine.
 */
export const IMPORT_APPLY_HEAP_FRACTION = 0.8;
/** A just-read file is "small" when this many times its size still fits in the free heap. */
const SMALL_IMPORT_HEADROOM_FACTOR = 4;
/** Files above this size always go through the threshold (and garbage-collection) check. */
export const SMALL_IMPORT_MAX_BYTES = 32 * 1024 * 1024;
/**
 * Generous heap cost of one expanded scene leaf (object, bounds, index entries). Measured: a 300 MB
 * synthetic DXF with ~1.1 M objects shows at ~1 GB of heap including the drawing itself (~1 KB per object).
 */
const SCENE_LEAF_BYTES_ESTIMATE = 2048;

/**
 * Whether a drawing that has just been read can be shown without risking the renderer's "Out of Memory"
 * page: true below IMPORT_APPLY_HEAP_FRACTION, otherwise after freeing garbage (desktop) brings it below.
 * A small drawing is never refused: when both its file (`fileBytes`) and the scene it expands to
 * (`sceneLeaves`, block references included) fit comfortably in the heap that is still free, showing it
 * cannot be what runs the app out of memory, even when other open drawings already use most of it.
 */
export async function hasHeapRoomToApplyImport(
  opts: {
    fileBytes?: number;
    sceneLeaves?: number;
    perf?: unknown;
    invoke?: HostInvoke | null;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const usage = opts.perf === undefined ? readJsHeapUsage() : readJsHeapUsage(opts.perf);
  if (!usage) return true;
  const free = usage.jsHeapSizeLimit * 0.95 - usage.usedJSHeapSize;
  if (
    opts.fileBytes !== undefined &&
    opts.fileBytes <= SMALL_IMPORT_MAX_BYTES &&
    opts.sceneLeaves !== undefined &&
    opts.fileBytes * SMALL_IMPORT_HEADROOM_FACTOR + opts.sceneLeaves * SCENE_LEAF_BYTES_ESTIMATE < free
  ) {
    return true;
  }
  const over = () => isJsHeapNearLimit(IMPORT_APPLY_HEAP_FRACTION, opts.perf);
  if (!over()) return true;
  return relieveJsHeap(over, { invoke: opts.invoke, sleep: opts.sleep });
}

/** A save stopped because writing the file would exhaust the memory the app can use; nothing was written. */
export class SaveTooLargeError extends Error {
  constructor() {
    super('The drawing is too large to save in this format on this device: it needs more memory than the app can use.');
    this.name = 'SaveTooLargeError';
  }
}

/** RangeErrors V8 raises when a string, array or buffer outgrows what the engine can allocate. */
const ENGINE_SIZE_LIMIT_MESSAGE = /Invalid string length|Invalid (typed )?array length|Array buffer allocation failed|out of memory/i;
/**
 * True for errors meaning the file was too large to write in memory (nothing was written). Other
 * RangeErrors (e.g. a stack overflow from deeply nested blocks) are real errors and are reported as such.
 */
export function isSaveTooLargeError(err: unknown): boolean {
  return err instanceof SaveTooLargeError || (err instanceof RangeError && ENGINE_SIZE_LIMIT_MESSAGE.test(err.message));
}
