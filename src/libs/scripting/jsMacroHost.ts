import type { CadDocument } from '@core/index';
import {
  JS_MACRO_DEFAULT_TIMEOUT_MS,
  JS_MACRO_MAX_MESSAGE_CHARS,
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

/** The sandbox frame script (public/js-macro-frame.js). */
export const JS_MACRO_FRAME_FILE = 'js-macro-frame.js';

// The isolated (opaque-origin) frame cannot use the app's offline cache, so the web version needs a connection.
const OFFLINE_MESSAGE =
  'JavaScript macros need a connection in the browser version: their isolated sandbox cannot use the offline cache. You are offline — LISP and .scr scripts still work.';

/** Desktop builds serve the app from the machine itself, so being offline does not matter there. */
function isLocalAppUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'tauri:' || u.hostname === 'tauri.localhost' || u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

/** How long the sandbox frame may take to start before we report that it is blocked. */
const FRAME_READY_TIMEOUT_MS = 5000;

export function isJsMacroSupported(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  );
}

function friendlySyntax(message: string): string {
  return message.replace(/^Uncaught\s+/, '');
}

/**
 * The sandbox frame's own Content-Security-Policy. It is enforced IN ADDITION to whatever policy the host
 * page has (srcdoc documents inherit it), so it only ever tightens things:
 *  - no network at all (connect-src 'none'; script-src = exactly the frame script, so no import()/importScripts),
 *  - no eval / new Function (no 'unsafe-eval'),
 *  - workers only from blob: (the macro worker itself).
 */
/** A CSP source expression cannot contain whitespace, ';', ',' or quotes. */
export function isCspSafeUrl(url: string): boolean {
  return /^[^\s;,'"]+$/.test(url);
}

export function macroFrameCsp(frameUrl: string): string {
  // An unusable URL gets 'none' (the frame then cannot start); runJsMacro reports that case clearly up front.
  const scriptSrc = isCspSafeUrl(frameUrl) ? frameUrl : "'none'";
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    'worker-src blob:',
    "connect-src 'none'",
    "img-src 'none'",
    "style-src 'none'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Run real JavaScript isolated from Desk2D:
 *   app page ── postMessage ──▶ <iframe sandbox="allow-scripts"> (opaque origin + strict CSP)
 *                                    └─▶ fresh blob: Worker (hardened prelude + macro)
 * A new frame + worker is created for every run and always destroyed afterwards. The worker's output is
 * re-validated here ({@link applyMacroOps}) only AFTER the frame is gone.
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
  // Static file from public/, served next to index.html. Not served from the service-worker cache: browsers never let a
  // service worker answer requests from an opaque-origin frame, so the web version needs a connection for JSRUN.
  const frameUrl = new URL(JS_MACRO_FRAME_FILE, document.baseURI).href;
  if (!isCspSafeUrl(frameUrl)) {
    return Promise.resolve(
      fail('JavaScript macros cannot start because Desk2D is served from a web address containing ; , quotes or spaces. LISP and .scr scripts still work.'),
    );
  }

  // Known offline up front: say so at once instead of after the 5 s start timeout.
  if (typeof navigator !== 'undefined' && navigator.onLine === false && !isLocalAppUrl(frameUrl)) {
    return Promise.resolve(fail(OFFLINE_MESSAGE));
  }

  return new Promise<JsPluginResult>((resolve) => {
    let settled = false;
    let started = false;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.title = 'Desk2D JavaScript macro sandbox';
    iframe.dataset.desk2dMacroSandbox = '1';
    iframe.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden;pointer-events:none';
    iframe.srcdoc =
      `<!doctype html><html><head><meta charset="utf-8">` +
      `<meta http-equiv="Content-Security-Policy" content="${escAttr(macroFrameCsp(frameUrl))}">` +
      `<script src="${escAttr(frameUrl)}"></script></head><body></body></html>`;

    const timeoutMs = opts.timeoutMs ?? JS_MACRO_DEFAULT_TIMEOUT_MS;
    const cleanup = () => {
      clearTimeout(readyTimer);
      clearTimeout(runTimer);
      window.removeEventListener('message', onMessage);
      opts.signal?.removeEventListener('abort', onAbort);
      iframe.remove(); // destroys the frame and terminates its worker
    };
    const finish = (make: () => JsPluginResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      let res: JsPluginResult;
      try {
        res = make();
      } catch (err) {
        // Never leave a run hanging, whatever the (untrusted) result looked like.
        res = fail(`Macro returned data that could not be used: ${err instanceof Error ? err.message : String(err)}`.slice(0, 400));
      }
      resolve(res);
    };
    const onAbort = () => finish(() => fail('Macro cancelled.'));
    const readyTimer = setTimeout(
      () =>
        finish(() =>
          fail(
            typeof navigator !== 'undefined' && navigator.onLine === false && !isLocalAppUrl(frameUrl)
              ? OFFLINE_MESSAGE
              : 'Could not start the JavaScript sandbox: its file (js-macro-frame.js) did not load — the server or this app’s security settings blocked it. LISP and .scr scripts still work.',
          ),
        ),
      FRAME_READY_TIMEOUT_MS,
    );
    let runTimer: ReturnType<typeof setTimeout> | undefined;

    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframe.contentWindow || settled) return;
      const d = ev.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'desk2d-macro-frame-ready') {
        if (started) return;
        started = true;
        clearTimeout(readyTimer);
        runTimer = setTimeout(
          () => finish(() => fail(`Macro stopped after ${Math.round(timeoutMs / 1000)} s. Is there an endless loop (while/for without an end), or does it build up too much data? Your drawing is unchanged.`)),
          timeoutMs,
        );
        iframe.contentWindow?.postMessage({ type: 'desk2d-macro-run', source, snapshot }, '*');
        return;
      }
      if (d.type === 'start-failed') {
        finish(() => fail(`Could not run the macro: ${String(d.message ?? 'unknown error').slice(0, 300)}`));
        return;
      }
      if (d.type === 'too-large') {
        finish(() => fail('The macro produced too much data. Create fewer or simpler objects.'));
        return;
      }
      if (d.type === 'worker-error') {
        const lineno = typeof d.lineno === 'number' ? d.lineno : 0;
        const rawMsg = typeof d.message === 'string' ? d.message.slice(0, 2000) : '';
        if (!lineno && !rawMsg) {
          finish(() =>
            fail(
              'The macro’s sandbox stopped without an error message: it may have used too much memory, or the browser / this app’s security settings blocked it. Your drawing is unchanged. LISP and .scr scripts still work.',
            ),
          );
          return;
        }
        const line = mapMacroLine(lineno, userLineOffset, code);
        const msg = friendlySyntax(rawMsg || 'Syntax error');
        const col = typeof d.colno === 'number' ? d.colno : null;
        finish(() => fail(line ? `Line ${line}: ${msg}` : msg, line, col));
        return;
      }
      if (d.type === 'worker-message') {
        const json = typeof d.json === 'string' ? d.json : '';
        // The frame is removed by finish() before the (bounded) result is parsed and validated.
        finish(() => {
          if (json.length > JS_MACRO_MAX_MESSAGE_CHARS + 1024) return fail('The macro produced too much data. Create fewer or simpler objects.');
          let m: Record<string, unknown> | null = null;
          try {
            const parsed: unknown = JSON.parse(json);
            m = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
          } catch {
            m = null;
          }
          if (!m) return fail('Macro returned data that could not be read.');
          const logs = Array.isArray(m.logs) ? (m.logs as unknown[]).slice(0, 500).map((l) => String(l).slice(0, 2000)) : [];
          if (m.type === 'error') {
            const frames = Array.isArray(m.at) ? (m.at as Array<{ line?: number; column?: number }>).slice(0, 32) : [];
            const at = frames.find((f) => mapMacroLine(f?.line, userLineOffset, code) !== null) ?? null;
            const line = mapMacroLine(at?.line, userLineOffset, code);
            const name = typeof m.name === 'string' && m.name !== 'Error' ? `${m.name.slice(0, 40)}: ` : '';
            const msg = `${name}${String(m.message ?? 'Macro failed').slice(0, 2000)}`;
            return fail(line ? `Line ${line}: ${msg}` : msg, line, at?.column, logs);
          }
          if (m.type === 'done') return applyMacroOps(doc, m.ops, logs, opts);
          return fail('Macro returned data that could not be read.', null, null, logs);
        });
      }
    };

    if (opts.signal?.aborted) {
      settled = true;
      clearTimeout(readyTimer);
      resolve(fail('Macro cancelled.'));
      return;
    }
    opts.signal?.addEventListener('abort', onAbort);
    window.addEventListener('message', onMessage);
    document.body.appendChild(iframe);
  });
}
