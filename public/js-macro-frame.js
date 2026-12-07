/*
 * Desk2D JSRUN sandbox frame (GPL-3.0-or-later).
 *
 * Loaded only inside <iframe sandbox="allow-scripts" srcdoc="…">, i.e. in an OPAQUE origin, with its own
 * Content-Security-Policy (default-src 'none'; script-src <this file>; worker-src blob:; connect-src 'none').
 * That policy and the opaque origin are inherited by the macro Worker, so macro code can never reach the
 * network (fetch, WebSocket, import(), importScripts), Desk2D's storage (IndexedDB, Cache Storage,
 * localStorage, cookies) or the app's DOM — regardless of the hosting server's own headers.
 *
 * Protocol (all messages are plain data):
 *   host  -> frame : { type: 'desk2d-macro-run', source: string, snapshot: object }
 *   frame -> host  : { type: 'desk2d-macro-frame-ready' }
 *                    { type: 'worker-message', json: string }      (one final 'done' or 'error' message)
 *                    { type: 'worker-error', message, lineno, colno }
 *                    { type: 'start-failed', message }
 *                    { type: 'too-large', size }
 * Worker output is forwarded as a JSON string only after a size check, so a hostile macro cannot make the
 * host deserialise an arbitrarily large object graph.
 */
(function () {
  'use strict';
  var host = window.parent;
  var MAX_CHARS = 6001024; // = JS_MACRO_MAX_MESSAGE_CHARS + 1024 (jsMacroSandbox.ts / jsMacroHost.ts)
  var worker = null;
  var url = null;
  /**
   * Once this file has loaded, no further script may load from ANY URL: CSP source matching ignores the query
   * string, so `import('<this file>?data')` would otherwise still reach the server. Policies stack (every one
   * is enforced), so this only tightens the srcdoc policy, and the worker inherits both.
   */
  function lockScripts() {
    var m = document.createElement('meta');
    m.httpEquiv = 'Content-Security-Policy';
    m.content = "script-src 'none'; worker-src blob:";
    document.head.appendChild(m);
  }
  lockScripts();
  function send(msg) {
    host.postMessage(msg, '*');
  }
  function stop() {
    if (worker) worker.terminate();
    if (url) URL.revokeObjectURL(url);
    worker = null;
    url = null;
  }
  window.addEventListener('message', function (e) {
    if (e.source !== host || worker) return;
    var d = e.data;
    if (!d || d.type !== 'desk2d-macro-run' || typeof d.source !== 'string') return;
    try {
      url = URL.createObjectURL(new Blob([d.source], { type: 'text/javascript' }));
      worker = new Worker(url, { name: 'desk2d-js-macro' });
    } catch (err) {
      stop();
      send({ type: 'start-failed', message: String((err && err.message) || err) });
      return;
    }
    worker.onerror = function (ev) {
      ev.preventDefault();
      send({ type: 'worker-error', message: String(ev.message || '').slice(0, 2000), lineno: ev.lineno | 0, colno: ev.colno | 0 });
      stop();
    };
    worker.onmessageerror = function () {
      send({ type: 'start-failed', message: 'The macro returned data that could not be read.' });
      stop();
    };
    worker.onmessage = function (ev) {
      var s = ev.data;
      if (typeof s !== 'string') {
        send({ type: 'start-failed', message: 'The macro returned data in an unexpected format.' });
      } else if (s.length > MAX_CHARS) {
        send({ type: 'too-large', size: s.length });
      } else {
        send({ type: 'worker-message', json: s });
      }
      stop();
    };
    worker.postMessage({ type: 'run', snapshot: d.snapshot });
  });
  send({ type: 'desk2d-macro-frame-ready' });
})();
