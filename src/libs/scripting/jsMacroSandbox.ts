import { pt } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  InsertEntity,
  Layer,
  MAX_BLOCK_RECURSION_DEPTH,
  createId,
  entityBBox,
  makeBaseProps,
  rotateEntity,
  scaleEntity,
  translateEntity,
  type ParametricConstraint,
} from '@core/index';
import { adaptRulesToRotation, adaptRulesToScale, type AdaptedRules } from '../parametric/transformRules';
import { paramMsg } from '../parametric/parametricText';

/**
 * JSRUN — real JavaScript macros in an isolated Web Worker.
 *
 * Security model (the first layer is the boundary; the others are defence in depth):
 *  1. ORIGIN + CSP BOUNDARY (jsMacroHost.ts / jsMacroFrame.js): the macro runs in a blob: Worker created
 *     by an `<iframe sandbox="allow-scripts">` — an OPAQUE origin, so IndexedDB, Cache Storage,
 *     localStorage, cookies and the app's DOM are unreachable by construction — with the frame's own
 *     CSP (`default-src 'none'; connect-src 'none'; script-src <bootstrap hash>`) that the worker
 *     inherits. fetch/XHR/WebSocket/EventSource, `import()` and `importScripts` to ANY URL (including
 *     Desk2D's own origin) and eval/new Function are blocked, even when the host page has no CSP.
 *     Because this boundary does not depend on the prelude, user code that breaks out of the wrapper
 *     (e.g. starting with `});`) gains nothing.
 *  2. Before any macro code runs, the prelude below deletes EVERY global that is not on a small
 *     allowlist of plain ECMAScript built-ins and fails closed if an accessor, object or function on a
 *     non-allowlisted name (or a probed capability such as fetch) survives.
 *  3. Bounded output: per-call and per-run limits in the worker, a size cap on the single result
 *     message (checked in the frame before it reaches the app), and full re-validation on the host.
 *
 * The macro never touches the live drawing: it receives a plain-data snapshot and returns a list
 * of drawing operations. The main thread re-validates every operation ({@link applyMacroOps})
 * before applying it as ONE undo step, so a malicious or buggy macro can only produce ordinary,
 * bounded CAD edits.
 */

export const JS_MACRO_MAX_SOURCE = 128 * 1024;
export const JS_MACRO_DEFAULT_TIMEOUT_MS = 10_000;

export interface JsPluginOptions {
  maxEntitiesCreated?: number;
  maxOps?: number;
  maxLogs?: number;
}

export interface JsPluginResult {
  ok: boolean;
  doc: CadDocument;
  logs: string[];
  createdIds: string[];
  addedEntities?: CadEntity[];
  deletedIds?: string[];
  modifiedEntities?: CadEntity[];
  /** Number of drawing operations applied (add/move/rotate/scale/delete). */
  stepsExecuted: number;
  /** Layers the macro created via cad.setLayer("NEW"). */
  addedLayers?: Layer[];
  /**
   * Rules that cad.rotate / cad.scale changed (as ROTATE / SCALE do, transformRules.ts): the new version of each changed
   * rule and the ids of the rules that no longer fit and were taken out.
   */
  ruleChanges?: { replaced: ParametricConstraint[]; removedIds: string[] };
  error?: string;
  /** 1-based line in the user's macro source where the error happened (when known). */
  errorLine?: number;
  errorColumn?: number;
}

/* ------------------------------------------------------------------------------------------------
 * Snapshot (main thread -> worker)
 * ---------------------------------------------------------------------------------------------- */

export interface MacroEntityData {
  id: string;
  type: string;
  layer: string;
  color: string;
  selected: boolean;
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  [key: string]: unknown;
}

export interface MacroSnapshot {
  name: string;
  units: string;
  currentLayer: string;
  layers: string[];
  /** Layers that are turned off or frozen: their objects are not in `entities` and cannot be changed. */
  hiddenLayers: string[];
  entities: MacroEntityData[];
  selectedIds: string[];
}

const RAD2DEG = 180 / Math.PI;

function geometryOf(e: CadEntity): Record<string, unknown> {
  switch (e.type) {
    case 'line':
      return { x1: e.p1.x, y1: e.p1.y, x2: e.p2.x, y2: e.p2.y, length: Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) };
    case 'circle':
      return { cx: e.center.x, cy: e.center.y, r: e.radius };
    case 'arc':
      return { cx: e.center.x, cy: e.center.y, r: e.radius, startDeg: e.startAngle * RAD2DEG, endDeg: e.endAngle * RAD2DEG };
    case 'ellipse':
      return { cx: e.center.x, cy: e.center.y, rx: e.rx, ry: e.ry, rotationDeg: e.rotation * RAD2DEG };
    case 'polyline':
      return { points: e.vertices.map((v) => ({ x: v.x, y: v.y })), closed: e.closed };
    case 'spline':
      return { points: e.points.map((v) => ({ x: v.x, y: v.y })), closed: e.closed };
    case 'point':
      return { x: e.position.x, y: e.position.y };
    case 'text':
    case 'mtext':
      return { x: e.position.x, y: e.position.y, text: e.text, height: e.height, rotationDeg: e.rotation * RAD2DEG };
    default:
      return {};
  }
}

/** Layers that are off or frozen. Layer names are case-insensitive (DXF), so the set holds UPPER-CASE names. */
function hiddenLayerNamesUpper(doc: CadDocument): Set<string> {
  return new Set(doc.layers.filter((l) => l.frozen || l.visible === false).map((l) => l.name.toUpperCase()));
}

/** Hidden like on the canvas: the object itself is hidden, or its layer (any case) is off or frozen. */
function isHiddenEntity(e: CadEntity, hiddenUpper: Set<string>): boolean {
  return e.visible === false || hiddenUpper.has(String(e.layer ?? '').toUpperCase());
}

/** Build the plain-data view of the drawing that a macro can read (`cad.getEntities()`). */
export function buildMacroSnapshot(doc: CadDocument, selectedIds: Iterable<string> = []): MacroSnapshot {
  const sel = new Set(selectedIds);
  const entities: MacroEntityData[] = [];
  // What you see is what a macro reads and changes: objects on layers that are off or frozen are left out.
  const hidden = hiddenLayerNamesUpper(doc);
  for (const e of doc.entities) {
    if (isHiddenEntity(e, hidden)) continue;
    let bbox: MacroEntityData['bbox'] = null;
    try {
      const b = entityBBox(e, doc);
      if (Number.isFinite(b.minX) && Number.isFinite(b.maxX)) bbox = { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
    } catch {
      bbox = null;
    }
    entities.push({
      ...geometryOf(e),
      id: e.id,
      type: e.type,
      layer: e.layer,
      color: e.color,
      selected: sel.has(e.id),
      bbox,
    });
  }
  return {
    name: doc.name,
    units: doc.settings.units,
    currentLayer: doc.currentLayer || '0',
    layers: doc.layers.map((l) => l.name),
    hiddenLayers: doc.layers.filter((l) => l.frozen || l.visible === false).map((l) => l.name),
    entities,
    selectedIds: entities.filter((e) => e.selected).map((e) => e.id), // hidden objects are not part of the macro view
  };
}

/* ------------------------------------------------------------------------------------------------
 * Worker prelude (plain ES2020 source, injected into the blob before the user's code)
 * ---------------------------------------------------------------------------------------------- */

/** Globals a macro may still see. Everything else is deleted from the worker global scope. */
export const JS_MACRO_ALLOWED_GLOBALS: readonly string[] = [
  'globalThis', 'self', 'Infinity', 'NaN', 'undefined',
  'Object', 'Function', 'Array', 'Number', 'Boolean', 'String', 'Symbol', 'BigInt', 'Date', 'RegExp', 'Promise',
  'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
  'JSON', 'Math', 'Intl', 'Reflect', 'Proxy', 'Iterator',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry',
  'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent', 'escape', 'unescape',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone',
  'TextEncoder', 'TextDecoder',
  'console', 'cad',
];

/**
 * Capabilities that must be gone before user code runs. Probed by name as well (not only via own
 * keys), so lazily-created or prototype-accessor globals cannot slip through the leak check.
 */
export const JS_MACRO_FORBIDDEN_PROBES: readonly string[] = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'Request', 'Response',
  'importScripts', 'indexedDB', 'caches', 'navigator', 'location', 'BroadcastChannel', 'MessageChannel', 'Worker',
  'SharedWorker', 'postMessage', 'close', 'onmessage', 'Blob', 'File', 'FileReader', 'URL', 'crypto', 'performance',
  'WebAssembly', 'Notification', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'scheduler', 'storage',
];

/** Upper bound for one worker -> host message (JSON characters). The frame enforces the same cap. */
export const JS_MACRO_MAX_MESSAGE_CHARS = 6_000_000;

const PRELUDE = String.raw`"use strict";
const __desk2dMacro = (() => {
  const G = globalThis;
  // Find the browser's own postMessage/addEventListener (postMessage is an own property of a worker global,
  // addEventListener sits on EventTarget.prototype). A hoisted "function postMessage() {}" in user code replaces
  // G's own property, so only a NATIVE function anywhere on the chain is accepted. Everything used here is an
  // intrinsic reached through syntax (({}).constructor, (function () {}).toString), never a replaceable global
  // binding, and "__proto__" is never read (a hoisted "function __proto__() {}" would shadow it).
  const ObjI = ({}).constructor;
  const protoOf = ObjI.getPrototypeOf;
  const fnText = (function () {}).toString;
  const isNative = (f) => typeof f === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(fnText.call(f));
  const findNative = (name) => {
    for (let o = G; o; o = protoOf(o)) {
      const v = o[name];
      if (isNative(v)) return v;
    }
    return null;
  };
  const nativePost = findNative('postMessage');
  const nativeListen = findNative('addEventListener');
  if (!nativePost || !nativeListen) {
    // The real sender is gone (user code replaced it), so nothing can be reported back: fail closed.
    throw 'The macro could not start: do not name a function postMessage or addEventListener.';
  }
  const rawPost = nativePost.bind(G);
  const listen = nativeListen.bind(G);
  // Nothing before the strip below may CALL a replaceable global: user code could hoist e.g.
  // "function Set() {…}" above the prelude and would then run with the unstripped scope.
  // Only syntax-level intrinsics (literals, typeof, property reads) are used until stripping is done.
  const LOC = G.location;
  const HREF = LOC && LOC.href;
  const SELF_URL = typeof HREF === 'string' ? HREF : '';
  const ETP = typeof G.EventTarget === 'function' ? G.EventTarget.prototype : null;
  const OP = Object.prototype;
  const ALLOW = { __proto__: null };
  const ALLOW_LIST = __ALLOW__;
  for (let i = 0; i < ALLOW_LIST.length; i++) ALLOW[ALLOW_LIST[i]] = true;
  const PROBES = __PROBES__;
  const getProto = Object.getPrototypeOf, ownKeys = Reflect.ownKeys, defProp = Object.defineProperty;
  const getDesc = Reflect.getOwnPropertyDescriptor, apply = Reflect.apply;
  const JSONs = JSON.stringify, JSONp = JSON.parse, isArr = Array.isArray, NumFinite = Number.isFinite;
  const freeze = Object.freeze, StringC = String, NumberC = Number, BooleanC = Boolean;
  const strSlice = String.prototype.slice, strTrim = String.prototype.trim, strLower = String.prototype.toLowerCase;
  const strSplit = String.prototype.split, strIndexOf = String.prototype.lastIndexOf, reExec = RegExp.prototype.exec;
  const mCos = Math.cos, mSin = Math.sin, mAbs = Math.abs, mMin = Math.min, mMax = Math.max, PI = Math.PI;
  const slice = (s, a, b) => apply(strSlice, s, [a, b]);
  const allowed = (k) => ALLOW[k] === true;
  const MAX_MSG = __MAX_MSG__;

  // 1) Strip every non-allowlisted global along the worker's prototype chain (incl. EventTarget).
  const chain = [];
  for (let p = G; p && p !== OP; p = getProto(p)) chain[chain.length] = p;
  const strip = (obj, k) => {
    try { delete obj[k]; } catch (e) { /* ignore */ }
    if (getDesc(obj, k)) {
      try { defProp(obj, k, { value: undefined, writable: false, configurable: false, enumerable: false }); } catch (e) { /* ignore */ }
    }
  };
  for (let i = 0; i < chain.length; i++) {
    const obj = chain[i];
    const keys = ownKeys(obj);
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (typeof k !== 'string') continue;
      if (obj === ETP ? k === 'constructor' : allowed(k)) continue;
      strip(obj, k);
    }
  }
  // 2) Fail closed: any surviving accessor, object or function on a non-allowlisted name is a capability.
  const leaked = [];
  for (let i = 0; i < chain.length; i++) {
    const obj = chain[i];
    const keys = ownKeys(obj);
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (typeof k !== 'string' || (obj === ETP ? k === 'constructor' : allowed(k))) continue;
      const d = getDesc(obj, k);
      if (!d) continue;
      // Primitive constants (e.g. TEMPORARY/PERSISTENT in Chromium) are harmless.
      if (d.get || d.set || (d.value !== null && (typeof d.value === 'object' || typeof d.value === 'function'))) leaked[leaked.length] = k;
    }
  }
  for (let i = 0; i < PROBES.length; i++) {
    let t;
    try { t = typeof G[PROBES[i]]; } catch (e) { t = 'error'; }
    if (t !== 'undefined') leaked[leaked.length] = PROBES[i];
  }

  const post = (msg) => {
    let s;
    try { s = JSONs(msg); } catch (e) { s = undefined; }
    if (typeof s !== 'string') s = JSONs({ type: 'error', name: 'Error', message: 'The macro result could not be read.', logs: [] });
    if (s.length > MAX_MSG) {
      s = JSONs({ type: 'error', name: 'RangeError', message: 'The macro produced too much data (' + (s.length / 1e6).toFixed(1) + ' MB). Create fewer or simpler objects.', logs: [] });
    }
    rawPost(s);
  };
  // Fail closed NOW, not only when the run starts: code placed after a wrapper breakout ("});") runs right after
  // this prelude, so the whole script must stop here before it can touch a capability that survived stripping.
  if (leaked.length) {
    post({ type: 'error', name: 'SecurityError', message: 'Sandbox could not isolate these globals: ' + leaked.join(', ') + '. Macro not run.', logs: [] });
    throw 'Desk2D sandbox isolation failed; macro not run.'; // a primitive: no user-replaceable constructor runs
  }

  const MAX_LOGS = 500, MAX_LOG_CHARS = 64000, MAX_OPS = 20000, MAX_PTS = 20000, MAX_IDS = 20000;
  const TOTAL_PTS = 200000, TOTAL_IDS = 200000, MAX_COORD = 1e9;
  const logs = [];
  const ops = [];
  let logChars = 0, created = 0, layer = null, color = 'BYLAYER', snap = null, byId = null, ptTotal = 0, idTotal = 0;
  const fmt = (v) => {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined || typeof v === 'bigint') return StringC(v);
    try { const s = JSONs(v); return s === undefined ? StringC(v) : s; } catch (e) { try { return StringC(v); } catch (e2) { return '[object]'; } }
  };
  let logFull = false;
  const log = (...args) => {
    if (logFull || logs.length >= MAX_LOGS) return;
    let line = '';
    for (let i = 0; i < args.length && line.length <= 2000; i++) line += (i ? ' ' : '') + fmt(args[i]);
    if (line.length > 2000) line = slice(line, 0, 2000) + ' …';
    logChars += line.length;
    if (logChars > MAX_LOG_CHARS) { logs[logs.length] = '… (log truncated)'; logFull = true; return; }
    logs[logs.length] = line;
  };
  const num = (v, label) => {
    const n = NumberC(v);
    if (!NumFinite(n)) throw new TypeError(label + ' must be a finite number (got ' + fmt(v) + ')');
    if (mAbs(n) > MAX_COORD) throw new RangeError(label + ' is too large (limit ±1e9)');
    return n;
  };
  const pushOp = (op) => {
    if (ops.length >= MAX_OPS) throw new RangeError('Too many drawing operations (max ' + MAX_OPS + ')');
    ops[ops.length] = op;
  };
  const COLOR_RE = /^#[0-9a-f]{6}$/i;
  const SHORT_COLOR_RE = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
  const LAYER_BAD_RE = /[<>\/\\":;?*|=,` + '`' + String.raw`\x00-\x1f]/;
  const normColor = (c) => {
    const s = apply(strTrim, StringC(c == null ? '' : c), []);
    if (!s) return 'BYLAYER';
    const up = apply(String.prototype.toUpperCase, s, []);
    if (up === 'BYLAYER' || up === 'BYBLOCK') return up;
    if (apply(reExec, COLOR_RE, [s])) return apply(strLower, s, []);
    const m = apply(reExec, SHORT_COLOR_RE, [s]);
    if (m) return apply(strLower, '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3], []);
    throw new TypeError('setColor: use "#rrggbb" (e.g. "#ff0000") or "BYLAYER" (got ' + fmt(c) + ')');
  };
  // Keep the macro's own read model in sync with the operations it queued.
  const index = () => {
    if (byId) return byId;
    byId = { __proto__: null };
    for (let i = 0; i < snap.entities.length; i++) byId['#' + snap.entities[i].id] = snap.entities[i];
    return byId;
  };
  const xy = (e, kx, ky, f) => { if (typeof e[kx] === 'number' && typeof e[ky] === 'number') { const p = f(e[kx], e[ky]); e[kx] = p[0]; e[ky] = p[1]; } };
  const transformSnap = (ids, f, extra) => {
    const m = index();
    const seen = { __proto__: null }; // the same object twice in one call moves once (like the host)
    for (let i = 0; i < ids.length; i++) {
      if (seen['#' + ids[i]] === true) continue;
      seen['#' + ids[i]] = true;
      const e = m['#' + ids[i]];
      if (!e) continue;
      xy(e, 'x1', 'y1', f); xy(e, 'x2', 'y2', f); xy(e, 'cx', 'cy', f); xy(e, 'x', 'y', f);
      if (isArr(e.points)) {
        // Always a NEW array: the queued add op must keep its original points (the host replays the move).
        const np = [];
        for (let j = 0; j < e.points.length; j++) { const p = f(e.points[j].x, e.points[j].y); np[j] = { x: p[0], y: p[1] }; }
        e.points = np;
      }
      e.bbox = null;
      if (extra) extra(e);
    }
  };
  const add = (kind, geom) => {
    created += 1;
    const tmp = 'new:' + created;
    pushOp(freeze({ op: 'add', tmp, kind, layer, color, ...geom }));
    if (snap) {
      let g = geom;
      if (kind === 'rect') g = { points: [{ x: geom.x, y: geom.y }, { x: geom.x + geom.w, y: geom.y }, { x: geom.x + geom.w, y: geom.y + geom.h }, { x: geom.x, y: geom.y + geom.h }], closed: true };
      if (isArr(g.points)) { const cp = []; for (let i = 0; i < g.points.length; i++) cp[i] = { x: g.points[i].x, y: g.points[i].y }; g = { ...g, points: cp }; }
      const ent = { ...g, id: tmp, type: kind === 'rect' ? 'polyline' : kind, layer: layer || snap.currentLayer, color, selected: false, bbox: null };
      snap.entities[snap.entities.length] = ent;
      if (byId) byId['#' + tmp] = ent;
    }
    return tmp;
  };
  const idList = (ids, label) => {
    if (typeof ids === 'string') ids = [ids];
    else if (ids && !isArr(ids) && typeof ids === 'object' && typeof ids.id === 'string') ids = [ids.id];
    if (!isArr(ids)) throw new TypeError(label + ' expects an id, an entity or an array of ids/entities');
    const n = ids.length;
    if (!(n <= MAX_IDS)) throw new RangeError(label + ': too many ids (max ' + MAX_IDS + ')');
    if (idTotal + n > TOTAL_IDS) throw new RangeError(label + ': the macro changes too many objects in total (max ' + TOTAL_IDS + ')');
    idTotal += n;
    const out = [];
    for (let i = 0; i < n; i++) {
      const x = ids[i];
      out[i] = slice(x && typeof x === 'object' ? StringC(x.id) : StringC(x), 0, 64);
    }
    return out;
  };
  const pts = (points) => {
    if (!isArr(points)) throw new TypeError('addPolyline needs an array of at least 2 points');
    const n = points.length;
    if (!(n >= 2)) throw new TypeError('addPolyline needs an array of at least 2 points');
    if (n > MAX_PTS) throw new RangeError('addPolyline: too many points (max ' + MAX_PTS + ')');
    if (ptTotal + n > TOTAL_PTS) throw new RangeError('addPolyline: too many points in total (max ' + TOTAL_PTS + ' per run)');
    ptTotal += n;
    const out = [];
    for (let i = 0; i < n; i++) {
      const p = points[i];
      out[i] = isArr(p) ? { x: num(p[0], 'points[' + i + '][0]'), y: num(p[1], 'points[' + i + '][1]') }
        : { x: num(p && p.x, 'points[' + i + '].x'), y: num(p && p.y, 'points[' + i + '].y') };
    }
    return out;
  };
  const copyEnt = (e) => JSONp(JSONs(e));
  const pick = (filter) => {
    const f = filter && typeof filter === 'object' ? filter : {};
    const type = f.type ? apply(strLower, StringC(f.type), []) : null;
    const lay = f.layer ? apply(strLower, StringC(f.layer), []) : null; // layer names are case-insensitive
    const sel = f.selected === undefined ? null : BooleanC(f.selected);
    const out = [];
    for (let i = 0; i < snap.entities.length; i++) {
      const e = snap.entities[i];
      if ((type === null || type === e.type) && (lay === null || lay === apply(strLower, StringC(e.layer), [])) && (sel === null || sel === e.selected)) out[out.length] = copyEnt(e);
    }
    return out;
  };
  const cad = freeze({
    log,
    setLayer(name) {
      const s = apply(strTrim, StringC(name == null ? '' : name), []);
      if (!s) throw new TypeError('setLayer needs a layer name');
      if (s.length > 255 || apply(reExec, LAYER_BAD_RE, [s])) throw new TypeError('setLayer: "' + slice(s, 0, 40) + '" is not a valid layer name (no < > / \\ " : ; ? * | = , or backtick)');
      layer = s;
    },
    setColor(c) { color = normColor(c); },
    addLine(x1, y1, x2, y2) { return add('line', { x1: num(x1, 'x1'), y1: num(y1, 'y1'), x2: num(x2, 'x2'), y2: num(y2, 'y2') }); },
    addCircle(cx, cy, r) { const rr = num(r, 'radius'); if (!(rr > 0)) throw new RangeError('addCircle: radius must be > 0'); return add('circle', { cx: num(cx, 'cx'), cy: num(cy, 'cy'), r: rr }); },
    addArc(cx, cy, r, startDeg, endDeg) { const rr = num(r, 'radius'); if (!(rr > 0)) throw new RangeError('addArc: radius must be > 0'); return add('arc', { cx: num(cx, 'cx'), cy: num(cy, 'cy'), r: rr, startDeg: num(startDeg, 'startDeg'), endDeg: num(endDeg, 'endDeg') }); },
    addRect(x, y, w, h) { return add('rect', { x: num(x, 'x'), y: num(y, 'y'), w: num(w, 'width'), h: num(h, 'height') }); },
    addPolyline(points, closed) { return add('polyline', { points: pts(points), closed: BooleanC(closed) }); },
    addText(x, y, text, height) {
      const t = StringC(text == null ? '' : text);
      if (t.length > 4096) throw new RangeError('addText: text is longer than 4096 characters');
      const h = height === undefined || height === null ? null : num(height, 'height');
      if (h !== null && !(h > 0)) throw new RangeError('addText: height must be > 0');
      return add('text', { x: num(x, 'x'), y: num(y, 'y'), text: t, height: h });
    },
    translate(ids, dx, dy) {
      const list = idList(ids, 'move'), ddx = num(dx, 'dx'), ddy = num(dy, 'dy');
      pushOp(freeze({ op: 'translate', ids: list, dx: ddx, dy: ddy }));
      transformSnap(list, (x, y) => [x + ddx, y + ddy]);
    },
    move(ids, dx, dy) { cad.translate(ids, dx, dy); },
    rotate(ids, cx, cy, angleDeg) {
      const list = idList(ids, 'rotate'), ccx = num(cx, 'cx'), ccy = num(cy, 'cy'), deg = num(angleDeg, 'angleDeg');
      pushOp(freeze({ op: 'rotate', ids: list, cx: ccx, cy: ccy, angleDeg: deg }));
      const c = mCos((deg * PI) / 180), s = mSin((deg * PI) / 180);
      transformSnap(list, (x, y) => [ccx + (x - ccx) * c - (y - ccy) * s, ccy + (x - ccx) * s + (y - ccy) * c], (e) => {
        if (typeof e.startDeg === 'number') { e.startDeg += deg; e.endDeg += deg; }
        if (typeof e.rotationDeg === 'number') e.rotationDeg += deg;
      });
    },
    scale(ids, cx, cy, factor) {
      const f = num(factor, 'factor');
      if (f === 0) throw new RangeError('scale: factor cannot be 0');
      if (mAbs(f) > 1e6 || mAbs(f) < 1e-6) throw new RangeError('scale: factor must be between 0.000001 and 1000000');
      const list = idList(ids, 'scale'), ccx = num(cx, 'cx'), ccy = num(cy, 'cy');
      pushOp(freeze({ op: 'scale', ids: list, cx: ccx, cy: ccy, factor: f }));
      const af = mAbs(f);
      transformSnap(list, (x, y) => [ccx + (x - ccx) * f, ccy + (y - ccy) * f], (e) => {
        for (const k of ['r', 'rx', 'ry', 'height', 'length']) if (typeof e[k] === 'number') e[k] *= af;
      });
    },
    deleteEntities(ids) {
      const list = idList(ids, 'deleteEntities');
      pushOp(freeze({ op: 'delete', ids: list }));
      const gone = { __proto__: null };
      for (let i = 0; i < list.length; i++) gone['#' + list[i]] = true;
      const keep = [];
      for (let i = 0; i < snap.entities.length; i++) if (gone['#' + snap.entities[i].id] !== true) keep[keep.length] = snap.entities[i];
      snap.entities = keep;
      byId = null;
      return list.length;
    },
    getEntities(filter) { return pick(filter); },
    getSelection() { return pick({ selected: true }); },
    getInfo() {
      let selectedCount = 0;
      for (let i = 0; i < snap.entities.length; i++) if (snap.entities[i].selected) selectedCount++;
      return { name: snap.name, units: snap.units, currentLayer: snap.currentLayer, layers: snap.layers.slice(), hiddenLayers: snap.hiddenLayers ? snap.hiddenLayers.slice() : [], entityCount: snap.entities.length, selectedCount };
    },
  });
  const con = freeze({ log, info: log, warn: (...a) => log('Warning:', ...a), error: (...a) => log('Error:', ...a), debug: log });
  try { defProp(G, 'console', { value: con, writable: false, configurable: false }); } catch (e) { /* ignore */ }

  const where = (err) => {
    const frames = [];
    let stack = '';
    try { stack = err && typeof err.stack === 'string' ? err.stack : ''; } catch (e) { stack = ''; }
    if (!SELF_URL || !stack) return frames;
    const lines = apply(strSplit, stack, ['\n']);
    for (let i = 0; i < lines.length && frames.length < 32; i++) {
      const lineTxt = lines[i];
      const at = apply(strIndexOf, lineTxt, [SELF_URL]);
      if (at < 0) continue;
      const m = apply(reExec, /:(\d+):(\d+)\)?\s*$/, [slice(lineTxt, at + SELF_URL.length)]);
      if (m) frames[frames.length] = { line: NumberC(m[1]), column: NumberC(m[2]) };
    }
    return frames;
  };
  const safeText = (get) => { try { const v = get(); return v === undefined ? '' : slice(StringC(v), 0, 2000); } catch (e) { return ''; } };

  let started = false;
  let userFn = null;
  const start = async (snapshot) => {
    if (started) return;
    started = true;
    if (leaked.length) {
      post({ type: 'error', name: 'SecurityError', message: 'Sandbox could not isolate these globals: ' + leaked.join(', ') + '. Macro not run.', logs: [] });
      return;
    }
    snap = snapshot;
    layer = null;
    try {
      if (typeof userFn !== 'function') throw new Error('The macro did not load.');
      await userFn(cad, con);
      post({ type: 'done', ops, logs });
    } catch (err) {
      const isObj = err !== null && (typeof err === 'object' || typeof err === 'function');
      const name = (isObj && safeText(() => err.name)) || 'Error';
      const message = isObj ? (safeText(() => err.message) || safeText(() => err) || 'Macro failed') : safeText(() => err);
      post({ type: 'error', name, message, at: isObj ? where(err) : [], logs });
    }
  };
  listen('message', (ev) => {
    const d = ev && ev.data;
    if (d && d.type === 'run' && d.snapshot) start(d.snapshot);
  });
  return (fn) => { if (!userFn) userFn = fn; };
})();
__desk2dMacro(async function (cad, console) {
`;

const POSTLUDE = `
});
`;

export interface ComposedMacro {
  source: string;
  /** Number of lines before the first line of user code (blob line N = user line N - offset). */
  userLineOffset: number;
}

/** Wrap user JavaScript in the hardening prelude. The result is the full worker script. */
export function composeMacroSource(userCode: string): ComposedMacro {
  const prelude = PRELUDE.replace('__ALLOW__', JSON.stringify(JS_MACRO_ALLOWED_GLOBALS))
    .replace('__PROBES__', JSON.stringify(JS_MACRO_FORBIDDEN_PROBES))
    .replace('__MAX_MSG__', String(JS_MACRO_MAX_MESSAGE_CHARS));
  const userLineOffset = prelude.split('\n').length - 1;
  // A trailing line comment in user code must not swallow the closing "});".
  return { source: `${prelude}${userCode}${POSTLUDE}`, userLineOffset };
}

/** Convert a blob-script line into a 1-based user-code line (null if it is in the prelude). */
export function mapMacroLine(blobLine: number | undefined | null, userLineOffset: number, userCode: string): number | null {
  if (!blobLine || !Number.isFinite(blobLine)) return null;
  const userLine = blobLine - userLineOffset;
  const total = userCode.split('\n').length;
  if (userLine < 1) return null;
  return Math.min(userLine, total);
}

/* ------------------------------------------------------------------------------------------------
 * Operations (worker -> main thread). Everything below re-validates untrusted worker output.
 * ---------------------------------------------------------------------------------------------- */

/** Largest coordinate/size a macro may use (keeps results renderable and zoomable). */
export const JS_MACRO_MAX_COORD = 1e9;
const RESULT_LIMIT = 1e12;
const finite = (v: unknown, label: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Invalid macro operation: ${label} is not a finite number`);
  if (Math.abs(v) > JS_MACRO_MAX_COORD) throw new Error(`Invalid macro operation: ${label} is outside ±1e9`);
  return v;
};
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const DXF_INVALID_LAYER_RE = /[<>/\\":;?*|=,`\x00-\x1f]/;
export function isValidMacroLayerName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !DXF_INVALID_LAYER_RE.test(name);
}
/** Normalise a macro colour: BYLAYER / BYBLOCK / #rrggbb (#rgb expanded). Returns null when invalid. */
export function normalizeMacroColor(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return 'BYLAYER';
  const up = s.toUpperCase();
  if (up === 'BYLAYER' || up === 'BYBLOCK') return up;
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase() : null;
}
const MAX_IDS_PER_OP = 20_000;
const MAX_ID_REFS_TOTAL = 200_000;
const MAX_VERTICES_TOTAL = 200_000;
/** Total geometry work for move/rotate/scale (sum of vertices touched), so repeated transforms of a huge polyline stay bounded. */
const MAX_TRANSFORM_COST = 2_000_000;
function transformCostOf(e: CadEntity): number {
  const anyE = e as unknown as { vertices?: unknown[]; points?: unknown[]; fitPoints?: unknown[]; controlPoints?: unknown[]; loops?: unknown[][]; clipPolygon?: unknown[] };
  let cost = 1 + (anyE.vertices?.length ?? 0) + (anyE.points?.length ?? 0) + (anyE.fitPoints?.length ?? 0) + (anyE.controlPoints?.length ?? 0) + (anyE.clipPolygon?.length ?? 0);
  if (Array.isArray(anyE.loops)) for (const l of anyE.loops) cost += Array.isArray(l) ? l.length : 0;
  return cost;
}

function newLayerFrom(doc: CadDocument, name: string): Layer {
  const base = doc.layers.find((l) => l.name === '0') ?? doc.layers[0];
  return {
    name,
    color: base?.color ?? '#ffffff',
    linetype: base?.linetype ?? 'CONTINUOUS',
    lineweight: base?.lineweight ?? 0.25,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
  } as Layer;
}

/**
 * Validate and apply the operations returned by a macro. Returns a {@link JsPluginResult} that
 * {@link tryApplyJsPluginDelta} can merge into the live document as ONE undo step.
 */
export function applyMacroOps(
  doc: CadDocument,
  rawOps: unknown,
  logs: string[] = [],
  options: JsPluginOptions = {},
): JsPluginResult {
  const maxCreated = Math.max(1, options.maxEntitiesCreated ?? 10000);
  const maxOps = Math.max(1, options.maxOps ?? 20000);
  const fail = (error: string): JsPluginResult => ({ ok: false, doc, logs, createdIds: [], stepsExecuted: 0, error });
  if (!Array.isArray(rawOps)) return fail('Macro returned no operations.');
  if (rawOps.length > maxOps) return fail(`Macro returned too many operations (${rawOps.length} > ${maxOps}).`);

  const byId = new Map<string, CadEntity>(doc.entities.map((e) => [e.id, e]));
  const order: string[] = doc.entities.map((e) => e.id);
  const tmpToId = new Map<string, string>();
  const createdIds: string[] = [];
  const createdSet = new Set<string>();
  const deleted = new Set<string>();
  const modified = new Set<string>();
  const layerNames = new Set(doc.layers.map((l) => l.name));
  // DXF layer names are case-insensitive: setLayer("walls") reuses an existing "WALLS".
  const layerByUpper = new Map(doc.layers.map((l) => [l.name.toUpperCase(), l]));
  const addedLayers: Layer[] = [];
  const lockedUpper = new Set(doc.layers.filter((l) => l.locked).map((l) => l.name.toUpperCase()));
  const hiddenUpper = hiddenLayerNamesUpper(doc);
  const fixedIds = new Set((doc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds));
  // The drawing's rules as cad.rotate / cad.scale leave them (parametrik-rest-01): the same adaptation as the user's
  // ROTATE / SCALE, so the re-solve after the macro does not pull the turned or scaled objects back.
  let rules: ParametricConstraint[] = doc.constraints ?? [];
  const boundIds = new Set(rules.flatMap((c) => c.entityIds));
  const adaptRules = (ids: readonly string[], adapt: (sub: CadDocument, moved: ReadonlySet<string>) => AdaptedRules) => {
    const moved = new Set(ids.filter((id) => boundIds.has(id)));
    if (moved.size === 0) return { removed: 0, rescaled: 0 };
    const touched = rules.filter((c) => c.entityIds.some((id) => moved.has(id)));
    const need = new Set(touched.flatMap((c) => c.entityIds));
    const sub: CadDocument = { ...doc, entities: [...need].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])), constraints: touched };
    const res = adapt(sub, moved);
    if (res.doc === sub) return res;
    const after = new Map((res.doc.constraints ?? []).map((c) => [c.id, c]));
    const touchedIds = new Set(touched.map((c) => c.id));
    rules = rules.flatMap((c) => (!touchedIds.has(c.id) ? [c] : after.has(c.id) ? [after.get(c.id)!] : []));
    return res;
  };
  const working = { ...doc, entities: doc.entities };
  let steps = 0;
  let idRefs = 0;
  let transformCost = 0;
  const chargeTransform = (cost: number) => {
    transformCost += cost;
    if (transformCost > MAX_TRANSFORM_COST) {
      throw new Error(`The macro moves/rotates/scales too much geometry in total (max ${MAX_TRANSFORM_COST} points per run). Transform once instead of in many small steps.`);
    }
  };
  // Block extents (relative to the base point), measured once per block and charged to the transform budget.
  // Inserts are checked from their own transformed placement, never from a cached scene index of the old drawing.
  const blockExtent = new Map<string, number>();
  const xrefCost = new WeakMap<CadEntity[], number>();
  const getBlock = (name: string) =>
    Object.prototype.hasOwnProperty.call(working.blocks, name) ? working.blocks[name] : undefined;
  // The CAD engine resolves and flattens each chain of INSERTs separately from bounding-box traversal.
  // An INSERT reached through an Xref starts a new block chain, even though its bounds are already nested.
  const chargeNestedGeometry = (e: CadEntity, boundsDepth: number, blockDepth = 0, activeBlocks?: Set<string>): void => {
    if (boundsDepth > MAX_BLOCK_RECURSION_DEPTH || (e.type === 'insert' && blockDepth > MAX_BLOCK_RECURSION_DEPTH)) {
      throw new Error(`The macro cannot transform geometry nested more than ${MAX_BLOCK_RECURSION_DEPTH} levels deep.`);
    }
    chargeTransform(transformCostOf(e));
    if (e.type === 'insert') {
      const def = getBlock(e.blockName);
      if (!Array.isArray(def?.entities) || activeBlocks?.has(e.blockName)) return;
      const ancestors = activeBlocks ?? new Set<string>();
      ancestors.add(e.blockName);
      for (const child of def.entities) {
        if (child.type === 'insert') chargeNestedGeometry(child, boundsDepth, blockDepth + 1, ancestors);
        else chargeNestedGeometry(child, boundsDepth + 1);
      }
      ancestors.delete(e.blockName);
    } else if (e.type === 'xref') {
      for (const child of e.entities) chargeNestedGeometry(child, boundsDepth + 1);
    }
  };
  const extentOfBlock = (name: string): number => {
    const known = blockExtent.get(name);
    if (known !== undefined) return known;
    const def = getBlock(name);
    let ext = 0;
    if (Array.isArray(def?.entities)) {
      // Each child bbox below starts a fresh resolution path. Preserve the depth limit for
      // the full INSERT chain while charging every block the standalone child can visit.
      for (const child of def.entities) chargeNestedGeometry(child, 1, 1);
      for (const c of def.entities) {
        const b = entityBBox(c, working, 1, true);
        for (const v of [b.minX - def.basePoint.x, b.maxX - def.basePoint.x, b.minY - def.basePoint.y, b.maxY - def.basePoint.y]) {
          if (Number.isFinite(v)) ext = Math.max(ext, Math.abs(v));
        }
      }
    }
    blockExtent.set(name, ext);
    return ext;
  };
  const resultTooFar = (e: CadEntity): boolean => {
    if (e.type === 'insert') {
      const ins = e as InsertEntity;
      const dyn = ins.dynamicValues;
      const stretch = Math.max(1, Math.abs(dyn?.stretchX ?? 1), Math.abs(dyn?.stretchY ?? 1));
      const reach = Math.max(Math.abs(ins.scaleX), Math.abs(ins.scaleY)) * stretch * extentOfBlock(ins.blockName) * Math.SQRT2;
      const far = Math.max(Math.abs(ins.position.x), Math.abs(ins.position.y)) + reach;
      return !Number.isFinite(far) || far > RESULT_LIMIT;
    }
    const bb = entityBBox(e, working, 0, true);
    return [bb.minX, bb.minY, bb.maxX, bb.maxY].some((v) => Number.isFinite(v) && Math.abs(v) > RESULT_LIMIT) || Number.isNaN(bb.minX);
  };
  let vertexTotal = 0;

  const resolveIds = (ids: unknown): string[] => {
    if (!Array.isArray(ids)) throw new Error('Invalid macro operation: ids must be an array');
    if (ids.length > MAX_IDS_PER_OP) throw new Error(`Too many ids in one operation (max ${MAX_IDS_PER_OP})`);
    idRefs += ids.length;
    if (idRefs > MAX_ID_REFS_TOTAL) throw new Error(`The macro changes too many objects in total (max ${MAX_ID_REFS_TOTAL})`);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
      const id = typeof raw === 'string' ? (tmpToId.get(raw) ?? raw) : '';
      if (!id || !byId.has(id)) throw new Error(`Unknown entity id "${String(raw).slice(0, 64)}"`);
      if (seen.has(id)) continue; // the same object twice in one operation counts once
      seen.add(id);
      const ent = byId.get(id)!;
      if (lockedUpper.has(String(ent.layer ?? '').toUpperCase())) throw new Error(`Entity ${id} is on locked layer "${ent.layer}"`);
      if (isHiddenEntity(ent, hiddenUpper)) {
        throw new Error(
          ent.visible === false
            ? `Entity ${id} is hidden, so the macro cannot change it. Show it first.`
            : `Entity ${id} is on layer "${ent.layer}", which is turned off or frozen. Turn it on (and thaw it) to change its objects.`,
        );
      }
      out.push(id);
    }
    return out;
  };

  try {
    for (const raw of rawOps) {
      if (!raw || typeof raw !== 'object') throw new Error('Invalid macro operation');
      const op = raw as Record<string, unknown>;
      steps++;
      if (op.op === 'add') {
        if (createdIds.length >= maxCreated) throw new Error(`Entity quota exceeded (max ${maxCreated} new objects)`);
        const wantedLayer = str(op.layer, 256).trim() || doc.currentLayer || '0';
        const existingLayer = layerByUpper.get(wantedLayer.toUpperCase());
        const layerName = existingLayer?.name ?? wantedLayer;
        if (!layerNames.has(layerName) && !isValidMacroLayerName(layerName)) throw new Error(`"${layerName.slice(0, 40)}" is not a valid layer name`);
        if (lockedUpper.has(layerName.toUpperCase())) throw new Error(`Layer "${layerName}" is locked. Unlock it or pick another layer.`);
        if (existingLayer && (existingLayer.frozen || existingLayer.visible === false)) {
          throw new Error(
            `Layer "${layerName}" is ${existingLayer.frozen ? 'frozen' : 'turned off'}, so new objects would be invisible. ${existingLayer.frozen ? 'Thaw the layer' : 'Turn the layer on'} or pick another one.`,
          );
        }
        const color = normalizeMacroColor(op.color);
        if (!color) throw new Error(`Invalid colour "${str(op.color, 32)}". Use "#rrggbb" or "BYLAYER".`);
        if (!layerNames.has(layerName)) {
          const nl = newLayerFrom(doc, layerName);
          addedLayers.push(nl);
          layerNames.add(layerName);
          layerByUpper.set(layerName.toUpperCase(), nl);
        }
        const base = { ...makeBaseProps(working), id: createId(), layer: layerName, color };
        let ent: CadEntity;
        switch (op.kind) {
          case 'line':
            ent = { ...base, type: 'line', p1: pt(finite(op.x1, 'x1'), finite(op.y1, 'y1')), p2: pt(finite(op.x2, 'x2'), finite(op.y2, 'y2')) } as CadEntity;
            break;
          case 'circle': {
            const r = finite(op.r, 'r');
            if (!(r > 0)) throw new Error('Circle radius must be > 0');
            ent = { ...base, type: 'circle', center: pt(finite(op.cx, 'cx'), finite(op.cy, 'cy')), radius: r } as CadEntity;
            break;
          }
          case 'arc': {
            const r = finite(op.r, 'r');
            if (!(r > 0)) throw new Error('Arc radius must be > 0');
            ent = {
              ...base,
              type: 'arc',
              center: pt(finite(op.cx, 'cx'), finite(op.cy, 'cy')),
              radius: r,
              startAngle: (finite(op.startDeg, 'startDeg') * Math.PI) / 180,
              endAngle: (finite(op.endDeg, 'endDeg') * Math.PI) / 180,
            } as CadEntity;
            break;
          }
          case 'rect': {
            const x = finite(op.x, 'x'), y = finite(op.y, 'y'), w = finite(op.w, 'w'), h = finite(op.h, 'h');
            ent = {
              ...base,
              type: 'polyline',
              closed: true,
              vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
            } as CadEntity;
            break;
          }
          case 'polyline': {
            if (!Array.isArray(op.points) || op.points.length < 2 || op.points.length > 20000) throw new Error('Invalid polyline points');
            vertexTotal += op.points.length;
            if (vertexTotal > MAX_VERTICES_TOTAL) throw new Error(`Too many polyline points in total (max ${MAX_VERTICES_TOTAL} per run)`);
            const vertices = op.points.map((p: unknown, i: number) => {
              const q = (p ?? {}) as Record<string, unknown>;
              return { x: finite(q.x, `points[${i}].x`), y: finite(q.y, `points[${i}].y`) };
            });
            ent = { ...base, type: 'polyline', closed: op.closed === true, vertices } as CadEntity;
            break;
          }
          case 'text': {
            const text = str(op.text, 4096);
            const height = op.height === null || op.height === undefined ? doc.settings.textHeight || 2.5 : finite(op.height, 'height');
            ent = {
              ...base,
              type: 'text',
              position: pt(finite(op.x, 'x'), finite(op.y, 'y')),
              text,
              height: Math.max(0.01, Math.abs(height)),
              rotation: 0,
              align: 'left',
            } as CadEntity;
            break;
          }
          default:
            throw new Error(`Invalid macro operation: unknown kind "${String(op.kind)}"`);
        }
        const tmp = str(op.tmp, 64);
        if (tmp) tmpToId.set(tmp, ent.id);
        byId.set(ent.id, ent);
        order.push(ent.id);
        createdIds.push(ent.id);
        createdSet.add(ent.id);
      } else if (op.op === 'translate' || op.op === 'rotate' || op.op === 'scale') {
        const ids = resolveIds(op.ids);
        // A FIX constraint would silently put the object back: refuse with a remedy instead of a fake success.
        const fixedHit = ids.find((id) => fixedIds.has(id));
        if (fixedHit) throw new Error(`Entity ${fixedHit} is anchored by a FIX constraint, so it cannot be moved, rotated or scaled. Remove the constraint first, or leave it out of the macro.`);
        let fn: (e: CadEntity) => CadEntity;
        if (op.op === 'translate') {
          const dx = finite(op.dx, 'dx'), dy = finite(op.dy, 'dy');
          fn = (e) => translateEntity(e, dx, dy);
        } else if (op.op === 'rotate') {
          const c = pt(finite(op.cx, 'cx'), finite(op.cy, 'cy'));
          const rad = (finite(op.angleDeg, 'angleDeg') * Math.PI) / 180;
          fn = (e) => rotateEntity(e, c, rad);
        } else {
          const c = pt(finite(op.cx, 'cx'), finite(op.cy, 'cy'));
          const f = finite(op.factor, 'factor');
          if (f === 0 || Math.abs(f) > 1e6 || Math.abs(f) < 1e-6) throw new Error('Scale factor must be between 0.000001 and 1000000');
          fn = (e) => scaleEntity(e, c, f);
        }
        for (const id of ids) {
          // Inserts are checked from a per-block extent that is measured (and charged) once; a loaded Xref's
          // check walks all its children every time, so it is charged in full.
          const src = byId.get(id)!;
          chargeTransform(transformCostOf(src));
          if (src.type === 'xref') {
            const cached = xrefCost.get(src.entities);
            if (cached !== undefined) {
              chargeTransform(cached);
            } else {
              const before = transformCost;
              for (const child of src.entities) chargeNestedGeometry(child, 1);
              xrefCost.set(src.entities, transformCost - before);
            }
          }
          const next = fn(byId.get(id)!);
          if (resultTooFar(next)) {
            throw new Error('The result would lie too far from the origin (beyond ±1e12). Use smaller moves or scale factors.');
          }
          byId.set(id, next);
          if (!createdSet.has(id)) modified.add(id);
        }
        if (op.op === 'rotate') {
          const turned = adaptRules(ids, adaptRulesToRotation);
          if (turned.removed > 0) logs.push(paramMsg('rotateRulesRemoved', { cmd: 'cad.rotate', n: turned.removed }));
        } else if (op.op === 'scale') {
          const f = finite(op.factor, 'factor');
          const sized = adaptRules(ids, (sub, moved) => adaptRulesToScale(sub, moved, f));
          if (sized.rescaled > 0) logs.push(paramMsg('scaleRulesScaled', { cmd: 'cad.scale', n: sized.rescaled, k: Number(f.toPrecision(6)) }));
        }
      } else if (op.op === 'delete') {
        for (const id of resolveIds(op.ids)) {
          byId.delete(id);
          modified.delete(id);
          if (createdSet.has(id)) {
            createdSet.delete(id);
            const idx = createdIds.indexOf(id);
            if (idx >= 0) createdIds.splice(idx, 1);
          } else {
            deleted.add(id);
          }
        }
      } else {
        throw new Error(`Invalid macro operation "${String(op.op)}"`);
      }
    }
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }

  const entities = order.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  const original = doc.constraints ?? [];
  let ruleChanges: JsPluginResult['ruleChanges'];
  if (rules !== original) {
    const kept = new Set(rules.map((c) => c.id));
    const before = new Map(original.map((c) => [c.id, c]));
    ruleChanges = {
      replaced: rules.filter((c) => before.get(c.id) !== c),
      removedIds: original.filter((c) => !kept.has(c.id)).map((c) => c.id),
    };
  }
  const nextDoc: CadDocument = {
    ...doc,
    layers: addedLayers.length ? [...doc.layers, ...addedLayers] : doc.layers,
    entities,
    ...(rules !== original ? { constraints: rules } : {}),
  };
  return {
    ok: true,
    doc: nextDoc,
    logs,
    createdIds,
    addedEntities: createdIds.map((id) => byId.get(id)!),
    deletedIds: [...deleted],
    modifiedEntities: [...modified].map((id) => byId.get(id)!),
    addedLayers,
    ...(ruleChanges ? { ruleChanges } : {}),
    stepsExecuted: steps,
  };
}

/**
 * Validate and apply a JS macro delta cleanly onto a live document, returning whether the
 * commit succeeded or was rejected due to concurrent document/unit/entity edits.
 */
export function tryApplyJsPluginDelta(
  liveDoc: CadDocument,
  res: JsPluginResult,
  snapshotDoc?: CadDocument,
): { applied: boolean; doc: CadDocument; conflictReason?: string } {
  if (!res.ok) return { applied: false, doc: liveDoc, conflictReason: res.error ?? 'Macro failed' };
  const createdSet = new Set(res.createdIds ?? []);
  const externalDeletedIds = (res.deletedIds ?? []).filter((id) => !createdSet.has(id));
  const externalModified = (res.modifiedEntities ?? []).filter((e) => !createdSet.has(e.id));

  if (liveDoc.activeSpace !== 'model' || (snapshotDoc && (liveDoc.activeSpace !== snapshotDoc.activeSpace || liveDoc.activeTraceId !== snapshotDoc.activeTraceId))) {
    return {
      applied: false,
      doc: liveDoc,
      conflictReason:
        liveDoc.activeSpace !== 'model'
          ? 'Macro result discarded: Paper Space is active. Switch to Model Space (click "Model" or type MSPACE) and run it again.'
          : 'Macro result discarded: the drawing view changed (layout or TRACE) while the macro was running. Run it again.',
    };
  }
  if (snapshotDoc) {
    if (liveDoc.id !== snapshotDoc.id || liveDoc.settings.units !== snapshotDoc.settings.units) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Macro result discarded: drawing or units changed while the macro was running.',
      };
    }
    // The macro may have READ any object (e.g. placed a label at a circle it measured), so any drawing edit
    // while it ran makes its result stale. Camera/view changes keep the same entity objects and are fine.
    const sameContent =
      liveDoc.entities === snapshotDoc.entities ||
      (liveDoc.entities.length === snapshotDoc.entities.length && liveDoc.entities.every((e, i) => e === snapshotDoc.entities[i]));
    if (!sameContent) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Macro result discarded: the drawing was edited while the macro was running, so its result may be out of date. Run it again.',
      };
    }
    // INSERT bounds in the worker also depend on the block definitions, even if the INSERT itself is untouched.
    const blocksChanged = liveDoc.blocks !== snapshotDoc.blocks && (
      Object.keys(liveDoc.blocks).length !== Object.keys(snapshotDoc.blocks).length ||
      Object.entries(liveDoc.blocks).some(([name, block]) => snapshotDoc.blocks[name] !== block)
    );
    if (blocksChanged) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Macro result discarded: block definitions changed while the macro was running. Run it again.',
      };
    }
    // Which objects the macro could see depends on layer visibility too: if that changed, its counts and
    // positions may be stale (e.g. it labelled "1 circle" and that circle's layer was just turned off).
    // The macro read the current layer and the layer list (cad.getInfo()): if either changed, its result is stale.
    if ((liveDoc.currentLayer || '0').toUpperCase() !== (snapshotDoc.currentLayer || '0').toUpperCase()) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: `Macro result discarded: the current layer changed to "${liveDoc.currentLayer}" while the macro ran, so its new objects would land on the old one. Run it again.`,
      };
    }
    // A layer the macro creates itself may have been created by the user meanwhile; it is merged below.
    const ownNew = new Set((res.addedLayers ?? []).map((l) => l.name.toUpperCase()));
    const layerKey = (d: CadDocument) =>
      d.layers.map((l) => l.name.toUpperCase()).filter((n) => !ownNew.has(n)).sort().join('|');
    if (layerKey(liveDoc) !== layerKey(snapshotDoc)) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Macro result discarded: a layer was deleted or renamed (or a new one added) while the macro ran, so the layer list it read is out of date. Run it again.',
      };
    }
    const snapLayerByUpper = new Map(snapshotDoc.layers.map((l) => [l.name.toUpperCase(), l]));
    for (const l of liveDoc.layers) {
      const before = snapLayerByUpper.get(l.name.toUpperCase());
      if (!before) continue;
      const verb =
        !before.frozen && l.frozen ? 'frozen' : before.frozen && !l.frozen ? 'thawed'
          : before.visible !== false && l.visible === false ? 'turned off' : before.visible === false && l.visible !== false ? 'turned on' : null;
      if (verb) {
        return {
          applied: false,
          doc: liveDoc,
          conflictReason: `Macro result discarded: layer "${l.name}" was ${verb} while the macro ran, which changes the objects it could see. Run it again.`,
        };
      }
    }
    const snapById = new Map(snapshotDoc.entities.map((e) => [e.id, e]));
    const liveById = new Map(liveDoc.entities.map((e) => [e.id, e]));
    const touchedIds = new Set<string>([...externalDeletedIds, ...externalModified.map((e) => e.id)]);
    for (const id of touchedIds) {
      const snapE = snapById.get(id);
      const liveE = liveById.get(id);
      if (!snapE || !liveE || snapE !== liveE) {
        return {
          applied: false,
          doc: liveDoc,
          conflictReason: 'Macro result discarded: an object it changed was edited while the macro was running.',
        };
      }
    }
  }
  if (externalModified.length) {
    const fixedIds = new Set((liveDoc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds));
    if (externalModified.some((e) => fixedIds.has(e.id))) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Macro result discarded: an object it would transform is anchored by a FIX constraint. Remove the constraint or leave the object out of the macro.',
      };
    }
  }
  // Layers may have changed while the macro ran (renamed, deleted, locked, frozen, turned off). DXF layer names
  // are case-insensitive, so every destination is resolved against the LIVE layer table by upper-case name.
  const liveByUpper = new Map(liveDoc.layers.map((l) => [l.name.toUpperCase(), l]));
  const proposedUpper = new Set((res.addedLayers ?? []).map((l) => l.name.toUpperCase()));
  const resolvedEntities: CadEntity[] = [];
  for (const e of res.addedEntities ?? []) {
    const live = liveByUpper.get(e.layer.toUpperCase());
    if (!live) {
      if (proposedUpper.has(e.layer.toUpperCase())) {
        resolvedEntities.push(e); // a new layer the macro creates itself
        continue;
      }
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: `Macro result discarded: layer "${e.layer}" was deleted or renamed while the macro ran. Run it again.`,
      };
    }
    if (live.frozen || live.visible === false) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: `Macro result discarded: layer "${live.name}" was ${live.frozen ? 'frozen' : 'turned off'} while the macro ran, so the new objects would be invisible. ${live.frozen ? 'Thaw it' : 'Turn it on'} and run again.`,
      };
    }
    resolvedEntities.push(live.name === e.layer ? e : { ...e, layer: live.name });
  }
  const addedEntities = resolvedEntities;
  // Never write to a layer that is locked now (resolved case-insensitively).
  const isLockedNow = (name: string | undefined) => (name ? liveByUpper.get(name.toUpperCase())?.locked === true : false);
  const liveLayerOf = new Map(liveDoc.entities.map((e) => [e.id, e.layer]));
  const hitsLocked =
    externalDeletedIds.some((id) => isLockedNow(liveLayerOf.get(id))) ||
    externalModified.some((e) => isLockedNow(liveLayerOf.get(e.id)) || isLockedNow(e.layer)) ||
    addedEntities.some((e) => isLockedNow(e.layer));
  if (hitsLocked) {
    return { applied: false, doc: liveDoc, conflictReason: 'Macro result discarded: it would change a locked layer. Unlock the layer and run again.' };
  }
  // Moving/deleting objects whose layer was hidden or frozen meanwhile would change geometry the user cannot see.
  const wasHidden = snapshotDoc ? hiddenLayerNamesUpper(snapshotDoc) : new Set<string>();
  const hiddenNow = (name: string | undefined) => {
    const l = name ? liveByUpper.get(name.toUpperCase()) : undefined;
    // Layers that were already hidden at the start were refused by applyMacroOps with their own message.
    return l && (l.frozen || l.visible === false) && !wasHidden.has(l.name.toUpperCase()) ? l : undefined;
  };
  for (const id of [...externalDeletedIds, ...externalModified.map((e) => e.id)]) {
    const l = hiddenNow(liveLayerOf.get(id));
    if (l) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: `Macro result discarded: layer "${l.name}" was ${l.frozen ? 'frozen' : 'turned off'} while the macro ran, and the macro changes objects on it. ${l.frozen ? 'Thaw it' : 'Turn it on'} and run again.`,
      };
    }
  }
  const delSet = new Set(externalDeletedIds);
  const modMap = new Map(externalModified.map((e) => [e.id, e]));
  const existingIds = new Set(liveDoc.entities.map((e) => e.id));
  const nextEntities: CadEntity[] = [];
  for (const e of liveDoc.entities) {
    if (delSet.has(e.id)) continue;
    nextEntities.push(modMap.get(e.id) ?? e);
  }
  for (const added of addedEntities) {
    if (!existingIds.has(added.id)) nextEntities.push(added);
  }
  const newLayers = (res.addedLayers ?? []).filter((l) => !liveByUpper.has(l.name.toUpperCase()));
  // The rules cad.rotate / cad.scale adapted (by id: a rule the user changed meanwhile is the user's).
  let constraints = liveDoc.constraints;
  if (res.ruleChanges && constraints?.length) {
    const replaced = new Map(res.ruleChanges.replaced.map((c) => [c.id, c]));
    const removed = new Set(res.ruleChanges.removedIds);
    const snapRules = new Map((snapshotDoc?.constraints ?? []).map((c) => [c.id, c]));
    const untouchedSinceSnapshot = (c: { id: string }) => !snapshotDoc || snapRules.get(c.id) === c;
    constraints = constraints.flatMap((c) =>
      !untouchedSinceSnapshot(c) ? [c] : removed.has(c.id) ? [] : replaced.has(c.id) ? [replaced.get(c.id)!] : [c]);
  }
  return {
    applied: true,
    doc: {
      ...liveDoc,
      layers: newLayers.length ? [...liveDoc.layers, ...newLayers] : liveDoc.layers,
      entities: nextEntities,
      ...(constraints !== liveDoc.constraints ? { constraints } : {}),
      modifiedAt: new Date().toISOString(),
    },
  };
}

export function applyJsPluginDelta(liveDoc: CadDocument, res: JsPluginResult, snapshotDoc?: CadDocument): CadDocument {
  return tryApplyJsPluginDelta(liveDoc, res, snapshotDoc).doc;
}

/** Short, human-readable API reference shown in the console and in F1 Help. */
export const JS_MACRO_API_DOC = `cad.addLine(x1, y1, x2, y2)          → id
cad.addCircle(cx, cy, r)              → id
cad.addArc(cx, cy, r, startDeg, endDeg) → id
cad.addRect(x, y, width, height)      → id
cad.addPolyline([[x,y], …], closed)   → id
cad.addText(x, y, "text", height?)    → id
cad.setLayer("NAME")  cad.setColor("#ff0000" | "BYLAYER")
cad.getEntities({ type, layer, selected })  → [{ id, type, layer, x1…/cx, cy, r…, bbox }] (visible layers only)
cad.getSelection()                    → the objects selected before you pressed Run
cad.getInfo()                         → { name, units, currentLayer, layers, hiddenLayers, entityCount, selectedCount }
cad.move(ids, dx, dy)   cad.rotate(ids, cx, cy, deg)   cad.scale(ids, cx, cy, factor)
cad.deleteEntities(ids)               cad.log(...) / console.log(...)
Timers: the macro ends when its code finishes — await them: await new Promise((r) => setTimeout(r, 100));`;
