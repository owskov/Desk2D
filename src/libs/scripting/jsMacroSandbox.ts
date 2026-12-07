import { pt } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  Layer,
  createId,
  entityBBox,
  makeBaseProps,
  rotateEntity,
  scaleEntity,
  translateEntity,
} from '@core/index';

/**
 * JSRUN — real JavaScript macros in an isolated Web Worker.
 *
 * Security model (two independent layers):
 *  1. The macro runs in a dedicated blob: Worker (no DOM, no window, no localStorage, no cookies).
 *     The Worker inherits the app's CSP, so `connect-src` already blocks every external host and
 *     `script-src 'self'` blocks eval/new Function and foreign scripts.
 *  2. Before any macro code runs, the prelude below deletes EVERY global that is not on a small
 *     allowlist of plain ECMAScript built-ins (no fetch, XMLHttpRequest, WebSocket, EventSource,
 *     indexedDB, caches, navigator, BroadcastChannel, importScripts, Worker, location, …). If any
 *     non-allowlisted global survives, the prelude refuses to run the macro (fail closed).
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

/** Build the plain-data view of the drawing that a macro can read (`cad.getEntities()`). */
export function buildMacroSnapshot(doc: CadDocument, selectedIds: Iterable<string> = []): MacroSnapshot {
  const sel = new Set(selectedIds);
  const entities: MacroEntityData[] = [];
  for (const e of doc.entities) {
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
    entities,
    selectedIds: doc.entities.filter((e) => sel.has(e.id)).map((e) => e.id),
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
  'TextEncoder', 'TextDecoder', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'console', 'cad',
];

const PRELUDE = String.raw`"use strict";
const __desk2dMacro = (() => {
  const G = globalThis;
  const post = G.postMessage.bind(G);
  const listen = G.addEventListener.bind(G);
  const SELF_URL = String((G.location && G.location.href) || '');
  const ETP = typeof G.EventTarget === 'function' ? G.EventTarget.prototype : null;
  const OP = Object.prototype;
  const ALLOW = new Set(__ALLOW__);
  const getProto = Object.getPrototypeOf, ownKeys = Reflect.ownKeys, defProp = Object.defineProperty;
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const JSONs = JSON.stringify, MathMin = Math.min, isArr = Array.isArray, NumFinite = Number.isFinite;
  const freeze = Object.freeze, StringC = String;
  const chain = [];
  for (let p = G; p && p !== OP && p !== ETP; p = getProto(p)) chain.push(p);
  for (const obj of chain) {
    for (const k of ownKeys(obj)) {
      if (typeof k !== 'string' || ALLOW.has(k)) continue;
      try { delete obj[k]; } catch (e) { /* ignore */ }
      if (hasOwn(obj, k)) {
        try { defProp(obj, k, { value: undefined, writable: false, configurable: false, enumerable: false }); } catch (e) { /* ignore */ }
      }
    }
  }
  const leaked = [];
  for (const obj of chain) {
    for (const k of ownKeys(obj)) {
      if (typeof k !== 'string' || ALLOW.has(k)) continue;
      let v;
      try { v = obj[k]; } catch (e) { v = undefined; }
      // Primitive constants (e.g. TEMPORARY/PERSISTENT = 0/1 in Chromium) are harmless; objects and functions are capabilities.
      if (v !== null && (typeof v === 'object' || typeof v === 'function')) leaked.push(k);
    }
  }

  const MAX_LOGS = 500, MAX_LOG_CHARS = 64000, MAX_OPS = 20000, MAX_PTS = 20000;
  const logs = [];
  const ops = [];
  let logChars = 0, created = 0, layer = null, color = 'BYLAYER', snap = null;
  const fmt = (v) => {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined || typeof v === 'bigint') return StringC(v);
    try { const s = JSONs(v); return s === undefined ? StringC(v) : s; } catch (e) { return StringC(v); }
  };
  const log = (...args) => {
    if (logs.length >= MAX_LOGS) return;
    let line = args.map(fmt).join(' ');
    if (line.length > 2000) line = line.slice(0, 2000) + ' …';
    logChars += line.length;
    if (logChars > MAX_LOG_CHARS) { logs.push('… (log truncated)'); logs.length = MAX_LOGS; return; }
    logs.push(line);
  };
  const num = (v, label) => {
    const n = Number(v);
    if (!NumFinite(n)) throw new TypeError(label + ' must be a finite number (got ' + fmt(v) + ')');
    return n;
  };
  const pushOp = (op) => {
    if (ops.length >= MAX_OPS) throw new RangeError('Too many drawing operations (max ' + MAX_OPS + ')');
    ops[ops.length] = op;
  };
  const add = (kind, geom) => {
    created += 1;
    const tmp = 'new:' + created;
    pushOp(freeze({ op: 'add', tmp, kind, layer, color, ...geom }));
    if (snap) {
      snap.entities[snap.entities.length] = freeze({ id: tmp, type: kind === 'rect' ? 'polyline' : kind, layer: layer || snap.currentLayer, color, selected: false, bbox: null, ...geom });
    }
    return tmp;
  };
  const idList = (ids, label) => {
    if (typeof ids === 'string') ids = [ids];
    if (ids && !isArr(ids) && typeof ids === 'object' && typeof ids.id === 'string') ids = [ids.id];
    if (!isArr(ids)) throw new TypeError(label + ' expects an id, an entity or an array of ids/entities');
    if (ids.length > MAX_PTS) throw new RangeError(label + ': too many ids (max ' + MAX_PTS + ')');
    return ids.map((x) => (x && typeof x === 'object' ? StringC(x.id) : StringC(x)));
  };
  const pts = (points) => {
    if (!isArr(points) || points.length < 2) throw new TypeError('addPolyline needs an array of at least 2 points');
    if (points.length > MAX_PTS) throw new RangeError('addPolyline: too many points (max ' + MAX_PTS + ')');
    return points.map((p, i) => isArr(p) ? { x: num(p[0], 'points[' + i + '][0]'), y: num(p[1], 'points[' + i + '][1]') }
      : { x: num(p && p.x, 'points[' + i + '].x'), y: num(p && p.y, 'points[' + i + '].y') });
  };
  const copyEnt = (e) => JSON.parse(JSONs(e));
  const cad = freeze({
    log,
    setLayer(name) { const s = StringC(name == null ? '' : name).trim(); if (!s) throw new TypeError('setLayer needs a layer name'); layer = s.slice(0, 128); },
    setColor(c) { const s = StringC(c == null ? '' : c).trim(); color = s ? s.slice(0, 32) : 'BYLAYER'; },
    addLine(x1, y1, x2, y2) { return add('line', { x1: num(x1, 'x1'), y1: num(y1, 'y1'), x2: num(x2, 'x2'), y2: num(y2, 'y2') }); },
    addCircle(cx, cy, r) { const rr = num(r, 'radius'); if (!(rr > 0)) throw new RangeError('addCircle: radius must be > 0'); return add('circle', { cx: num(cx, 'cx'), cy: num(cy, 'cy'), r: rr }); },
    addArc(cx, cy, r, startDeg, endDeg) { const rr = num(r, 'radius'); if (!(rr > 0)) throw new RangeError('addArc: radius must be > 0'); return add('arc', { cx: num(cx, 'cx'), cy: num(cy, 'cy'), r: rr, startDeg: num(startDeg, 'startDeg'), endDeg: num(endDeg, 'endDeg') }); },
    addRect(x, y, w, h) { return add('rect', { x: num(x, 'x'), y: num(y, 'y'), w: num(w, 'width'), h: num(h, 'height') }); },
    addPolyline(points, closed) { return add('polyline', { points: pts(points), closed: Boolean(closed) }); },
    addText(x, y, text, height) {
      const t = StringC(text == null ? '' : text);
      if (t.length > 4096) throw new RangeError('addText: text is longer than 4096 characters');
      return add('text', { x: num(x, 'x'), y: num(y, 'y'), text: t, height: height === undefined ? null : num(height, 'height') });
    },
    translate(ids, dx, dy) { pushOp(freeze({ op: 'translate', ids: idList(ids, 'translate'), dx: num(dx, 'dx'), dy: num(dy, 'dy') })); },
    move(ids, dx, dy) { cad.translate(ids, dx, dy); },
    rotate(ids, cx, cy, angleDeg) { pushOp(freeze({ op: 'rotate', ids: idList(ids, 'rotate'), cx: num(cx, 'cx'), cy: num(cy, 'cy'), angleDeg: num(angleDeg, 'angleDeg') })); },
    scale(ids, cx, cy, factor) { const f = num(factor, 'factor'); if (f === 0) throw new RangeError('scale: factor cannot be 0'); pushOp(freeze({ op: 'scale', ids: idList(ids, 'scale'), cx: num(cx, 'cx'), cy: num(cy, 'cy'), factor: f })); },
    deleteEntities(ids) { const list = idList(ids, 'deleteEntities'); pushOp(freeze({ op: 'delete', ids: list })); return list.length; },
    getEntities(filter) {
      const f = filter && typeof filter === 'object' ? filter : {};
      return snap.entities.filter((e) => (!f.type || StringC(f.type).toLowerCase() === e.type) && (!f.layer || StringC(f.layer) === e.layer) && (f.selected === undefined || Boolean(f.selected) === e.selected)).map(copyEnt);
    },
    getSelection() { return snap.entities.filter((e) => e.selected).map(copyEnt); },
    getInfo() { return { name: snap.name, units: snap.units, currentLayer: snap.currentLayer, layers: snap.layers.slice(), entityCount: snap.entities.length, selectedCount: snap.selectedIds.length }; },
  });
  const con = freeze({ log, info: log, warn: (...a) => log('Warning:', ...a), error: (...a) => log('Error:', ...a), debug: log });
  try { defProp(G, 'console', { value: con, writable: false, configurable: false }); } catch (e) { /* ignore */ }

  const where = (err) => {
    const stack = err && typeof err.stack === 'string' ? err.stack : '';
    const frames = [];
    if (!SELF_URL) return frames;
    for (const lineTxt of stack.split('\n')) {
      const at = lineTxt.lastIndexOf(SELF_URL);
      if (at < 0) continue;
      const m = /:(\d+):(\d+)\)?\s*$/.exec(lineTxt.slice(at + SELF_URL.length));
      if (m && frames.length < 32) frames.push({ line: Number(m[1]), column: Number(m[2]) });
    }
    return frames;
  };

  let started = false;
  let userFn = null;
  const start = async (snapshot) => {
    if (started) return;
    started = true;
    if (leaked.length) {
      post({ type: 'error', message: 'Sandbox could not isolate these globals: ' + leaked.join(', ') + '. Macro not run.', logs: [] });
      return;
    }
    snap = snapshot;
    layer = null;
    try {
      await userFn(cad, con);
      post({ type: 'done', ops, logs });
    } catch (err) {
      const name = err && err.name ? StringC(err.name) : 'Error';
      const message = err && err.message !== undefined ? StringC(err.message) : StringC(err);
      post({ type: 'error', name, message, at: where(err), logs });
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
  const prelude = PRELUDE.replace('__ALLOW__', JSON.stringify(JS_MACRO_ALLOWED_GLOBALS));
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

const finite = (v: unknown, label: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Invalid macro operation: ${label} is not a finite number`);
  return v;
};
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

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
  const addedLayers: Layer[] = [];
  const lockedLayers = new Set(doc.layers.filter((l) => l.locked).map((l) => l.name));
  const working = { ...doc, entities: doc.entities };
  let steps = 0;

  const resolveIds = (ids: unknown): string[] => {
    if (!Array.isArray(ids)) throw new Error('Invalid macro operation: ids must be an array');
    const out: string[] = [];
    for (const raw of ids) {
      const id = typeof raw === 'string' ? (tmpToId.get(raw) ?? raw) : '';
      if (!id || !byId.has(id)) throw new Error(`Unknown entity id "${String(raw)}"`);
      const ent = byId.get(id)!;
      if (lockedLayers.has(ent.layer)) throw new Error(`Entity ${id} is on locked layer "${ent.layer}"`);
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
        const layerName = str(op.layer, 128).trim() || doc.currentLayer || '0';
        if (!layerNames.has(layerName)) {
          const nl = newLayerFrom(doc, layerName);
          addedLayers.push(nl);
          layerNames.add(layerName);
        }
        const base = { ...makeBaseProps(working), id: createId(), layer: layerName, color: str(op.color, 32).trim() || 'BYLAYER' };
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
          if (f === 0) throw new Error('Scale factor cannot be 0');
          fn = (e) => scaleEntity(e, c, f);
        }
        for (const id of ids) {
          byId.set(id, fn(byId.get(id)!));
          if (!createdSet.has(id)) modified.add(id);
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
  const nextDoc: CadDocument = {
    ...doc,
    layers: addedLayers.length ? [...doc.layers, ...addedLayers] : doc.layers,
    entities,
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

  if (snapshotDoc) {
    if (liveDoc.id !== snapshotDoc.id || liveDoc.settings.units !== snapshotDoc.settings.units) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Macro result discarded: drawing or units changed while the macro was running.',
      };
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
  const delSet = new Set(externalDeletedIds);
  const modMap = new Map(externalModified.map((e) => [e.id, e]));
  const existingIds = new Set(liveDoc.entities.map((e) => e.id));
  const nextEntities: CadEntity[] = [];
  for (const e of liveDoc.entities) {
    if (delSet.has(e.id)) continue;
    nextEntities.push(modMap.get(e.id) ?? e);
  }
  for (const added of res.addedEntities ?? []) {
    if (!existingIds.has(added.id)) nextEntities.push(added);
  }
  const liveLayerNames = new Set(liveDoc.layers.map((l) => l.name));
  const newLayers = (res.addedLayers ?? []).filter((l) => !liveLayerNames.has(l.name));
  return {
    applied: true,
    doc: {
      ...liveDoc,
      layers: newLayers.length ? [...liveDoc.layers, ...newLayers] : liveDoc.layers,
      entities: nextEntities,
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
cad.getEntities({ type, layer, selected })  → [{ id, type, layer, x1…/cx, cy, r…, bbox }]
cad.getSelection()                    → the objects selected before you pressed Run
cad.getInfo()                         → { name, units, currentLayer, layers, entityCount, selectedCount }
cad.move(ids, dx, dy)   cad.rotate(ids, cx, cy, deg)   cad.scale(ids, cx, cy, factor)
cad.deleteEntities(ids)               cad.log(...) / console.log(...)`;
