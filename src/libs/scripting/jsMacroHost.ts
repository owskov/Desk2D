import type { CadDocument } from '@core/index';
import {
  JS_MACRO_DEFAULT_TIMEOUT_MS,
  JS_MACRO_MAX_SOURCE,
  JsPluginOptions,
  JsPluginResult,
  applyMacroOps,
  buildMacroSnapshot,
  composeMacroSource,
  mapMacroLine,
} from './jsMacroSandbox';

export interface RunJsMacroOptions extends JsPluginOptions {
  selectedIds?: Iterable<string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function isJsMacroSupported(): boolean {
  return typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
}

function friendlySyntax(message: string): string {
  return message.replace(/^Uncaught\s+/, '');
}

/**
 * Run real JavaScript in a fresh, hardened blob: Worker. A new worker is created for every run and
 * always terminated afterwards (no long-lived worker state, no memory build-up across runs).
 */
export function runJsMacro(code: string, doc: CadDocument, opts: RunJsMacroOptions = {}): Promise<JsPluginResult> {
  const fail = (error: string, line?: number | null, column?: number | null, logs: string[] = []): JsPluginResult => ({
    ok: false,
    doc,
    logs,
    createdIds: [],
    stepsExecuted: 0,
    error,
    ...(line ? { errorLine: line } : {}),
    ...(line && column ? { errorColumn: column } : {}),
  });
  if (code.length > JS_MACRO_MAX_SOURCE) return Promise.resolve(fail(`Macro is larger than ${JS_MACRO_MAX_SOURCE / 1024} KB.`));
  if (!isJsMacroSupported()) return Promise.resolve(fail('JavaScript macros need Web Workers, which this browser does not provide.'));

  const { source, userLineOffset } = composeMacroSource(code);
  const snapshot = buildMacroSnapshot(doc, opts.selectedIds ?? []);
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  let worker: Worker;
  try {
    worker = new Worker(url, { name: 'desk2d-js-macro' });
  } catch (err) {
    URL.revokeObjectURL(url);
    return Promise.resolve(fail(`Could not start the macro sandbox: ${err instanceof Error ? err.message : String(err)}`));
  }

  return new Promise<JsPluginResult>((resolve) => {
    let settled = false;
    const timeoutMs = opts.timeoutMs ?? JS_MACRO_DEFAULT_TIMEOUT_MS;
    const finish = (res: JsPluginResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve(res);
    };
    const onAbort = () => finish(fail('Macro cancelled.'));
    const timer = setTimeout(
      () => finish(fail(`Macro stopped after ${Math.round(timeoutMs / 1000)} s. Is there an endless loop (while/for without an end)?`)),
      timeoutMs,
    );
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener('abort', onAbort);

    worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      const line = mapMacroLine(ev.lineno, userLineOffset, code);
      const msg = friendlySyntax(ev.message || 'Syntax error');
      finish(fail(line ? `Line ${line}: ${msg}` : msg, line, ev.colno));
    };
    worker.onmessageerror = () => finish(fail('Macro returned data that could not be read.'));
    worker.onmessage = (ev: MessageEvent) => {
      const d = ev.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      const logs = Array.isArray(d.logs) ? (d.logs as unknown[]).slice(0, 500).map((l) => String(l).slice(0, 2000)) : [];
      if (d.type === 'error') {
        const frames = Array.isArray(d.at) ? (d.at as Array<{ line?: number; column?: number }>) : [];
        const at = frames.find((f) => mapMacroLine(f?.line, userLineOffset, code) !== null) ?? null;
        const line = mapMacroLine(at?.line, userLineOffset, code);
        const name = typeof d.name === 'string' && d.name !== 'Error' ? `${d.name}: ` : '';
        const msg = `${name}${String(d.message ?? 'Macro failed')}`;
        finish(fail(line ? `Line ${line}: ${msg}` : msg, line, at?.column, logs));
        return;
      }
      if (d.type === 'done') {
        finish(applyMacroOps(doc, d.ops, logs, opts));
      }
    };
    worker.postMessage({ type: 'run', snapshot });
  });
}
