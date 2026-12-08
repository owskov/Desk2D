import { describe, expect, it } from 'vitest';
import { createBlankDocument, entityBBox, makeBaseProps, MAX_BLOCK_RECURSION_DEPTH, type CadDocument, type InsertEntity, type XrefEntity } from '@core/index';
import {
  JS_MACRO_ALLOWED_GLOBALS,
  JS_MACRO_FORBIDDEN_PROBES,
  JS_MACRO_MAX_MESSAGE_CHARS,
  applyMacroOps,
  normalizeMacroColor,
  buildMacroSnapshot,
  composeMacroSource,
  mapMacroLine,
  tryApplyJsPluginDelta,
} from './jsMacroSandbox';
import { JS_MACRO_FRAME_HASH, macroFrameCsp } from './jsMacroHost';
import frameBootstrap from './jsMacroFrame.js?raw';

const BLOB_URL = 'blob:https://desk2d.test/8f1c-macro';

interface VmModule {
  createContext(o: object): object;
  runInContext(code: string, ctx: object): unknown;
  Script: new (code: string, opts: { filename: string }) => { runInContext(ctx: object): unknown };
}
const VM_MODULE_ID = 'node:vm';
const vmPromise = import(/* @vite-ignore */ VM_MODULE_ID) as Promise<VmModule>;

interface VmRun {
  messages: Array<Record<string, unknown>>;
  syntaxError?: { message: string; line: number | null };
  leakedProbe: Record<string, string>;
}

/**
 * Execute the composed worker script in a fresh V8 realm that imitates a dedicated worker global
 * (postMessage/addEventListener/location plus dangerous capabilities like fetch and indexedDB).
 */
async function runInFakeWorker(
  userCode: string,
  doc: CadDocument,
  selectedIds: string[] = [],
  tweakProto?: (proto: object) => void,
): Promise<VmRun & { userLineOffset: number }> {
  const vm = await vmPromise;
  const { source, userLineOffset } = composeMacroSource(userCode);
  const messages: Array<Record<string, unknown>> = [];
  const listeners: Array<(ev: { data: unknown }) => void> = [];
  const leakedProbe: Record<string, string> = {};
  const workerProto = {
    fetch: () => 'NETWORK',
    importScripts: () => 'IMPORT',
    XMLHttpRequest: function XMLHttpRequest() {},
    WebSocket: function WebSocket() {},
    EventSource: function EventSource() {},
    BroadcastChannel: function BroadcastChannel() {},
    Worker: function Worker() {},
    indexedDB: { open: () => 'IDB' },
    caches: { open: () => 'CACHE' },
    navigator: { storage: {}, userAgent: 'x' },
    localStorage: { getItem: () => 'TOKEN' },
    location: { href: BLOB_URL },
    // Bound functions stringify as "[native code]", like the browser's own worker functions.
    postMessage: ((m: unknown) => messages.push(typeof m === 'string' ? (JSON.parse(m) as Record<string, unknown>) : (m as Record<string, unknown>))).bind(null),
    addEventListener: ((type: string, fn: (ev: { data: unknown }) => void) => {
      if (type === 'message') listeners.push(fn);
    }).bind(null),
    removeEventListener: () => undefined,
    __probe: leakedProbe,
  };
  const ctx = vm.createContext(Object.create(null));
  // Make the capabilities live on the global's prototype chain like WorkerGlobalScope.prototype does.
  const g = vm.runInContext('globalThis', ctx) as Record<string, unknown>;
  const proto = Object.create(Object.getPrototypeOf(g));
  Object.assign(proto, workerProto);
  Object.defineProperty(proto, 'self', { get: () => g, configurable: true });
  tweakProto?.(proto);
  Object.setPrototypeOf(g, proto);
  // A few capabilities also as own properties of the global.
  g.fetch = workerProto.fetch;
  g.postMessage = workerProto.postMessage; // a real worker global has postMessage as an OWN property
  g.indexedDB = workerProto.indexedDB;

  let syntaxError: VmRun['syntaxError'];
  try {
    new vm.Script(source, { filename: BLOB_URL }).runInContext(ctx);
  } catch (err) {
    const stack = String((err as Error).stack ?? '');
    const m = new RegExp(`${BLOB_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`).exec(stack);
    syntaxError = { message: (err as Error).message, line: m ? mapMacroLine(Number(m[1]), userLineOffset, userCode) : null };
    return { messages, syntaxError, leakedProbe, userLineOffset };
  }
  const snapshot = buildMacroSnapshot(doc, selectedIds);
  for (const fn of listeners) fn({ data: { type: 'run', snapshot: structuredClone(snapshot) } });
  for (let i = 0; i < 50 && messages.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
  return { messages, leakedProbe, userLineOffset };
}

function docWithHoles(): { doc: CadDocument; holeIds: string[] } {
  const doc = createBlankDocument('Beslag', 'mm');
  const holeIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = `hole${i}`;
    holeIds.push(id);
    doc.entities.push({
      id, type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
      center: { x: 35 + i * 50, y: 60 }, radius: 6,
    } as never);
  }
  return { doc, holeIds };
}

describe('JSRUN real-JavaScript sandbox', () => {
  it('runs modern JavaScript: const lists, arrow functions, template strings, JSON, classes, destructuring', async () => {
    const { doc } = docWithHoles();
    const code = [
      'const x0 = 360, y0 = 0;',
      'const holes = [0, 1, 2].map((i) => ({ x: x0 + 40 + i * 30, y: y0 + 30 }));',
      'for (const { x, y } of holes) cad.addCircle(x, y, 4);',
      'class Box { constructor(w) { this.w = w; } }',
      'cad.addRect(x0, y0, new Box(200).w, 120);',
      'cad.log(`Hul ${holes.length}`, JSON.stringify({ a: 1 }));',
    ].join('\n');
    const run = await runInFakeWorker(code, doc);
    expect(run.messages[0]?.type).toBe('done');
    expect(run.messages[0].logs).toEqual(['Hul 3 {"a":1}']);
    const res = applyMacroOps(doc, run.messages[0].ops, run.messages[0].logs as string[]);
    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(4);
  });

  it('removes network, storage, worker and navigator globals before user code runs', async () => {
    const { doc } = docWithHoles();
    const names = ['fetch', 'importScripts', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'BroadcastChannel', 'Worker', 'indexedDB', 'caches', 'navigator', 'localStorage', 'location', 'postMessage', '__probe'];
    const code = `cad.log(JSON.stringify({${names.map((n) => `${n}: typeof globalThis.${n} + '/' + typeof self.${n}`).join(', ')}}));`;
    const run = await runInFakeWorker(code, doc);
    expect(run.messages[0]?.type).toBe('done');
    const seen = JSON.parse(String((run.messages[0].logs as string[])[0])) as Record<string, string>;
    for (const n of names) expect(seen[n], n).toBe('undefined/undefined');
    // Bare identifiers are unresolvable too.
    const bare = await runInFakeWorker('fetch("https://evil.test")', doc);
    expect(bare.messages[0]?.type).toBe('error');
    expect(String(bare.messages[0].message)).toMatch(/fetch/);
  });

  it('only keeps allowlisted globals (fail-closed check covers anything new)', async () => {
    const { doc } = docWithHoles();
    const code = `
      const keys = [];
      for (let p = globalThis; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
        for (const k of Object.getOwnPropertyNames(p)) if (p[k] !== undefined) keys.push(k);
      }
      cad.log(JSON.stringify(keys));`;
    const run = await runInFakeWorker(code, doc);
    const keys = JSON.parse(String((run.messages[0].logs as string[])[0])) as string[];
    const allowed = new Set([...JS_MACRO_ALLOWED_GLOBALS, '__desk2dMacro', 'constructor']);
    expect(keys.filter((k) => !allowed.has(k))).toEqual([]);
  });

  it('cannot reach the prelude internals or post messages itself', async () => {
    const { doc } = docWithHoles();
    const run = await runInFakeWorker('cad.log(typeof post, typeof ops, typeof logs, typeof postMessage); __desk2dMacro(async () => { cad.addLine(0,0,1,1); });', doc);
    expect(run.messages).toHaveLength(1);
    expect(run.messages[0].logs).toEqual(['undefined undefined undefined undefined']);
    expect(run.messages[0].ops).toEqual([]);
  });

  it('reports syntax errors with the user line number', async () => {
    const { doc } = docWithHoles();
    const run = await runInFakeWorker('cad.addLine(0, 0, 10, 0);\nconst a = ;\n', doc);
    expect(run.syntaxError).toBeDefined();
    expect(run.syntaxError?.line).toBe(2);
  });

  it('reports runtime errors (also inside cad.* calls) with the user line number', async () => {
    const { doc } = docWithHoles();
    const run = await runInFakeWorker('cad.addLine(0, 0, 10, 0);\n\ncad.addCircle(0, 0, "abc");\n', doc);
    const msg = run.messages[0];
    expect(msg.type).toBe('error');
    expect(String(msg.message)).toMatch(/radius must be a finite number/);
    const frames = msg.at as Array<{ line: number }>;
    const userLines = frames.map((f) => mapMacroLine(f.line, run.userLineOffset, 'x\n\nx\n')).filter((l) => l !== null);
    expect(userLines[0]).toBe(3);
  });

  it('reads coordinates and the current selection (noun-first)', async () => {
    const { doc, holeIds } = docWithHoles();
    const code = `
      const sel = cad.getSelection();
      sel.forEach((h, i) => cad.addText(h.cx - 3, h.cy + 12, String(i + 1), 8));
      cad.log(sel.length, cad.getEntities({ type: 'circle' }).length, cad.getInfo().selectedCount);`;
    const run = await runInFakeWorker(code, doc, [holeIds[0], holeIds[2]]);
    expect(run.messages[0].logs).toEqual(['2 3 2']);
    const res = applyMacroOps(doc, run.messages[0].ops);
    expect(res.ok).toBe(true);
    const texts = res.addedEntities!.map((e) => (e as { position: { x: number } }).position.x);
    expect(texts).toEqual([32, 132]);
  });
});

describe('applyMacroOps validates untrusted worker output', () => {
  it('rejects unknown ids, non-finite numbers, unknown ops and oversize batches', () => {
    const { doc } = docWithHoles();
    expect(applyMacroOps(doc, [{ op: 'delete', ids: ['nope'] }]).ok).toBe(false);
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'line', x1: NaN, y1: 0, x2: 1, y2: 1 }]).ok).toBe(false);
    expect(applyMacroOps(doc, [{ op: 'eval', code: 'x' }]).ok).toBe(false);
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'script' }]).ok).toBe(false);
    expect(applyMacroOps(doc, 'ops').ok).toBe(false);
    const many = Array.from({ length: 30 }, () => ({ op: 'add', kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }));
    expect(applyMacroOps(doc, many, [], { maxEntitiesCreated: 10 }).ok).toBe(false);
  });

  it('maps temporary ids, refuses locked layers, puts new objects on the current layer and creates named layers', () => {
    const { doc, holeIds } = docWithHoles();
    doc.layers.push({ name: 'KONTUR', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true } as never);
    doc.currentLayer = 'KONTUR';
    const res = applyMacroOps(doc, [
      { op: 'add', tmp: 'new:1', kind: 'line', layer: null, color: 'BYLAYER', x1: 0, y1: 0, x2: 10, y2: 0 },
      { op: 'translate', ids: ['new:1', holeIds[0]], dx: 5, dy: 0 },
      { op: 'add', tmp: 'new:2', kind: 'circle', layer: 'HULLER', color: 'BYLAYER', cx: 0, cy: 0, r: 2 },
    ]);
    expect(res.ok).toBe(true);
    expect(res.addedEntities![0].layer).toBe('KONTUR');
    expect((res.addedEntities![0] as { p1: { x: number } }).p1.x).toBe(5);
    expect(res.modifiedEntities!.map((e) => e.id)).toEqual([holeIds[0]]);
    expect(res.addedLayers!.map((l) => l.name)).toEqual(['HULLER']);
    const merged = tryApplyJsPluginDelta(doc, res, doc);
    expect(merged.applied).toBe(true);
    expect(merged.doc.layers.some((l) => l.name === 'HULLER')).toBe(true);

    const locked = structuredClone(doc);
    locked.layers.find((l) => l.name === '0')!.locked = true;
    expect(applyMacroOps(locked, [{ op: 'delete', ids: [holeIds[0]] }]).ok).toBe(false);
  });
});

describe('council round 1 — sandbox hardening', () => {
  it('the sandbox frame policy blocks every network path and eval, independent of the host headers', () => {
    const csp = macroFrameCsp();
    const dirs = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]));
    expect(dirs['default-src']).toBe("'none'");
    expect(dirs['connect-src']).toBe("'none'");
    expect(dirs['script-src']).toBe(JS_MACRO_FRAME_HASH);
    expect(dirs['worker-src']).toBe('blob:');
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline|\*/);
  });

  it('pins the bundled bootstrap to the web and desktop CSPs', async () => {
    const CRYPTO_ID = 'node:crypto';
    const FS_ID = 'node:fs';
    const { createHash } = await import(/* @vite-ignore */ CRYPTO_ID);
    const { readFileSync } = await import(/* @vite-ignore */ FS_ID);
    const hash = createHash('sha256').update(frameBootstrap.replace(/\r\n?/g, '\n')).digest('base64');
    expect(JS_MACRO_FRAME_HASH).toBe(`'sha256-${hash}'`);
    expect(frameBootstrap).not.toMatch(/<\/script/i);
    for (const [file, count] of [['public/_headers', 1], ['website/_headers', 2], ['src-tauri/tauri.conf.json', 1]] as const) {
      const source = readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
      expect(source.split(JS_MACRO_FRAME_HASH)).toHaveLength(count + 1);
    }
  });

  it('fails closed when a capability survives as a non-configurable accessor on the prototype chain', async () => {
    const { doc } = docWithHoles();
    const run = await runInFakeWorker('cad.addLine(0,0,1,1);', doc, [], (proto) => {
      Object.defineProperty(proto, 'secretStore', { get: () => ({ token: 'x' }), configurable: false });
    });
    expect(run.messages[0]?.type).toBe('error');
    expect(String(run.messages[0].message)).toMatch(/could not isolate.*secretStore/);
  });

  it('probes forbidden capabilities by name too', () => {
    for (const n of ['fetch', 'importScripts', 'indexedDB', 'caches', 'WebSocket', 'postMessage', 'addEventListener']) {
      expect(JS_MACRO_FORBIDDEN_PROBES).toContain(n);
      expect(JS_MACRO_ALLOWED_GLOBALS).not.toContain(n);
    }
  });

  it('tampering with Array.prototype cannot bypass the point and id limits', async () => {
    const { doc } = docWithHoles();
    const code = `
      Array.prototype.map = function () { return []; };
      const pts = []; for (let i = 0; i < 30000; i++) pts.push([i, 0]);
      cad.addPolyline(pts);`;
    const run = await runInFakeWorker(code, doc);
    expect(run.messages[0]?.type).toBe('error');
    expect(String(run.messages[0].message)).toMatch(/too many points/);
  });

  it('a thrown object whose message getter throws still reports an error (no 10 s hang)', async () => {
    const { doc } = docWithHoles();
    const run = await runInFakeWorker('throw { get message() { throw new Error("nope"); }, get name() { throw 1; } };', doc);
    expect(run.messages[0]?.type).toBe('error');
  });

  it("the read model follows the macro's own moves, deletes and rectangles", async () => {
    const { doc, holeIds } = docWithHoles();
    const code = `
      cad.move("${holeIds[0]}", 100, 0);
      cad.deleteEntities("${holeIds[1]}");
      const r = cad.addRect(0, 0, 10, 5);
      const all = cad.getEntities();
      cad.log(all.length, all.find((e) => e.id === "${holeIds[0]}").cx, JSON.stringify(all.find((e) => e.id === r).points[2]));`;
    const run = await runInFakeWorker(code, doc);
    expect(run.messages[0].logs).toEqual(['3 135 {"x":10,"y":5}']);
  });

  it('validates colours and layer names in the macro and again on the host', async () => {
    const { doc } = docWithHoles();
    const bad = await runInFakeWorker('cad.setColor("rgb(1,2,3)");', doc);
    expect(String(bad.messages[0].message)).toMatch(/#rrggbb/);
    const badLayer = await runInFakeWorker('cad.setLayer("A/B");', doc);
    expect(String(badLayer.messages[0].message)).toMatch(/not a valid layer name/);
    expect(normalizeMacroColor('#F0a')).toBe('#ff00aa');
    expect(normalizeMacroColor('bylayer')).toBe('BYLAYER');
    expect(normalizeMacroColor('red; x')).toBeNull();
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'line', color: 'url(x)', x1: 0, y1: 0, x2: 1, y2: 1 }]).ok).toBe(false);
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'line', layer: 'A|B', x1: 0, y1: 0, x2: 1, y2: 1 }]).ok).toBe(false);
  });

  it('host enforces coordinate limits and per-run budgets', () => {
    const { doc, holeIds } = docWithHoles();
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'line', x1: 1e300, y1: 0, x2: 1, y2: 1 }]).ok).toBe(false);
    const bigIds = Array.from({ length: 20001 }, () => holeIds[0]);
    expect(applyMacroOps(doc, [{ op: 'translate', ids: bigIds, dx: 1, dy: 0 }]).ok).toBe(false);
    const poly = { op: 'add', kind: 'polyline', points: Array.from({ length: 20000 }, (_, i) => ({ x: i, y: 0 })) };
    expect(applyMacroOps(doc, Array.from({ length: 11 }, () => poly)).error).toMatch(/points in total/);
    const far = applyMacroOps(doc, [
      { op: 'scale', ids: [holeIds[0]], cx: 0, cy: 0, factor: 1e6 },
      { op: 'scale', ids: [holeIds[0]], cx: 0, cy: 0, factor: 1e6 },
    ]);
    expect(far.error).toMatch(/too far from the origin/);
  });

  it('never writes to a layer that was locked while the macro ran', () => {
    const { doc, holeIds } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 1, dy: 0 }]);
    expect(res.ok).toBe(true);
    const live = { ...doc, layers: doc.layers.map((l) => (l.name === '0' ? { ...l, locked: true } : l)) };
    const out = tryApplyJsPluginDelta(live, res, doc);
    expect(out.applied).toBe(false);
    expect(out.conflictReason).toMatch(/locked layer/);
  });
});

describe('council round 2 — fixes', () => {
  it('a hoisted function named like a built-in never runs with the unstripped scope', async () => {
    const { doc } = docWithHoles();
    const code = [
      "function Set() { __probe.hijack = 'Set'; return {}; }",
      "function Map() { __probe.hijack = 'Map'; return {}; }",
      "function String() { __probe.hijack = 'String'; return ''; }",
      "cad.log('ok');",
    ].join('\n');
    const run = await runInFakeWorker(code, doc);
    expect(run.leakedProbe).toEqual({});
  });

  it('the same object listed twice in one operation is changed once', () => {
    const { doc, holeIds } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0], holeIds[0]], dx: 5, dy: 0 }]);
    expect(res.ok).toBe(true);
    expect((res.modifiedEntities![0] as { center: { x: number } }).center.x).toBe(40);
    const del = applyMacroOps(doc, [{ op: 'delete', ids: [holeIds[1], holeIds[1]] }]);
    expect(del.ok).toBe(true);
  });

  it('bounds the total transform work of a run', () => {
    const { doc } = docWithHoles();
    const poly = { op: 'add', tmp: 'new:p', kind: 'polyline', points: Array.from({ length: 20000 }, (_, i) => ({ x: i, y: 0 })) };
    const moves = Array.from({ length: 150 }, () => ({ op: 'translate', ids: ['new:p'], dx: 1, dy: 0 }));
    expect(applyMacroOps(doc, [poly, ...moves]).error).toMatch(/too much geometry/);
  });

  it('reuses an existing layer case-insensitively and refuses frozen/off layers', () => {
    const { doc } = docWithHoles();
    doc.layers.push({ name: 'WALLS', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true } as never);
    doc.layers.push({ name: 'HIDDEN', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: true, locked: false, printable: true } as never);
    doc.layers.push({ name: 'OFF', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.5, visible: false, frozen: false, locked: false, printable: true } as never);
    const res = applyMacroOps(doc, [{ op: 'add', kind: 'line', layer: 'walls', x1: 0, y1: 0, x2: 1, y2: 1 }]);
    expect(res.ok).toBe(true);
    expect(res.addedEntities![0].layer).toBe('WALLS');
    expect(res.addedLayers ?? []).toEqual([]);
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'line', layer: 'hidden', x1: 0, y1: 0, x2: 1, y2: 1 }]).error).toMatch(/frozen/);
    expect(applyMacroOps(doc, [{ op: 'add', kind: 'line', layer: 'OFF', x1: 0, y1: 0, x2: 1, y2: 1 }]).error).toMatch(/turned off/);
  });

  it('never applies a result while Paper Space is active', () => {
    const { doc, holeIds } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 1, dy: 0 }]);
    const live = { ...doc, activeSpace: 'paper' } as CadDocument;
    const out = tryApplyJsPluginDelta(live, res, doc);
    expect(out.applied).toBe(false);
    expect(out.conflictReason).toMatch(/Paper Space/);
  });
});

describe('council round 3 — fixes', () => {
  it('moving a new polyline is applied once (read model and queued op do not share points)', async () => {
    const { doc } = docWithHoles();
    const code = `
      const p = cad.addPolyline([[0, 0], [5, 0]], false);
      cad.move(p, 10, 0);
      cad.log(cad.getEntities().find((e) => e.id === p).points[0].x);`;
    const run = await runInFakeWorker(code, doc);
    const msg = run.messages[0];
    expect(msg.logs).toEqual(['10']);
    const res = applyMacroOps(doc, msg.ops);
    expect(res.ok).toBe(true);
    expect((res.addedEntities![0] as unknown as { vertices: Array<{ x: number }> }).vertices[0].x).toBe(10);
  });

  it('the same id twice in one call moves the read model once, like the host', async () => {
    const { doc, holeIds } = docWithHoles();
    const run = await runInFakeWorker(`cad.move(["${holeIds[0]}", "${holeIds[0]}"], 10, 0); cad.log(cad.getEntities().find((e) => e.id === "${holeIds[0]}").cx);`, doc);
    expect(run.messages[0].logs).toEqual(['45']);
  });

  it('checks transformed blocks from their own placement, also in large indexed drawings', () => {
    const doc = createBlankDocument('Blocks', 'mm');
    doc.blocks = {
      B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [{ id: 'b1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, p1: { x: 0, y: 0 }, p2: { x: 1e6, y: 0 } } as never] },
    };
    for (let i = 0; i < 200; i++) {
      doc.entities.push({ id: `i${i}`, type: 'insert', blockName: 'B', position: { x: i, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as never);
    }
    const res = applyMacroOps(doc, [
      { op: 'scale', ids: ['i0'], cx: 0, cy: 0, factor: 1e6 },
      { op: 'scale', ids: ['i0'], cx: 0, cy: 0, factor: 10 },
    ]);
    expect(res.error).toMatch(/too far from the origin/);
  });

  it('rechecks destination layers against the live drawing (off/frozen, case-insensitive locked)', () => {
    const { doc } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'add', kind: 'line', layer: 'WALLS', x1: 0, y1: 0, x2: 1, y2: 1 }]);
    expect(res.ok).toBe(true);
    const lay = (name: string, extra: object) => ({ name, color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra }) as never;
    const off = { ...doc, layers: [...doc.layers, lay('WALLS', { visible: false })] };
    expect(tryApplyJsPluginDelta(off, res, doc).conflictReason).toMatch(/turned off/);
    const lockedLower = { ...doc, layers: [...doc.layers, lay('walls', { locked: true })] };
    expect(tryApplyJsPluginDelta(lockedLower, res, doc).conflictReason).toMatch(/locked/);
    const plainLower = { ...doc, layers: [...doc.layers, lay('walls', {})] };
    const merged = tryApplyJsPluginDelta(plainLower, res, doc);
    expect(merged.applied).toBe(true);
    expect(merged.doc.layers.filter((l) => l.name.toUpperCase() === 'WALLS').length).toBe(1);
    expect(merged.doc.entities.at(-1)!.layer).toBe('walls');
  });
});

describe('council round 3 — fail closed before breakout code', () => {
  it('code after a wrapper breakout never reaches a capability that survived stripping', async () => {
    const { doc } = docWithHoles();
    let touched = false;
    const run = await runInFakeWorker('});\nconst stolen = secretStore;\n(function () {\n', doc, [], (proto) => {
      Object.defineProperty(proto, 'secretStore', { get: () => { touched = true; return { token: 'x' }; }, configurable: false });
    });
    expect(touched).toBe(false);
    expect(String(run.messages[0]?.message)).toMatch(/could not isolate.*secretStore/);
  });

  it('a long log is cut once, without empty padding lines', async () => {
    const { doc } = docWithHoles();
    const run = await runInFakeWorker('for (let i = 0; i < 40; i++) cad.log("x".repeat(1900));', doc);
    const logs = run.messages[0].logs as unknown[];
    expect(logs.at(-1)).toBe('… (log truncated)');
    expect(logs.every((l) => typeof l === 'string')).toBe(true);
    expect(logs.length).toBeLessThan(40);
  });

  it('the frame forwards exactly the host message size limit', () => {
    const m = /MAX_CHARS\s*=\s*([\d_]+)/.exec(frameBootstrap);
    expect(Number(m?.[1].replace(/_/g, ''))).toBe(JS_MACRO_MAX_MESSAGE_CHARS + 1024);
  });
});

describe('council round 4 — live layers and nested work', () => {
  const lay = (name: string, extra: object = {}) =>
    ({ name, color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra }) as never;

  it('refuses a destination layer that was deleted, and honours a lock after a case-only rename', () => {
    const { doc } = docWithHoles();
    doc.layers.push(lay('Walls'));
    const res = applyMacroOps(doc, [{ op: 'add', kind: 'line', layer: 'Walls', x1: 0, y1: 0, x2: 1, y2: 1 }]);
    expect(res.ok).toBe(true);
    const deleted = { ...doc, layers: doc.layers.filter((l) => l.name !== 'Walls') };
    expect(tryApplyJsPluginDelta(deleted, res, doc).conflictReason).toMatch(/deleted or renamed/);
    const renamedLocked = { ...doc, layers: doc.layers.map((l) => (l.name === 'Walls' ? { ...l, name: 'WALLS', locked: true } : l)) };
    expect(tryApplyJsPluginDelta(renamedLocked, res, doc).conflictReason).toMatch(/locked/);
    const renamed = { ...doc, layers: doc.layers.map((l) => (l.name === 'Walls' ? { ...l, name: 'WALLS' } : l)) };
    const ok = tryApplyJsPluginDelta(renamed, res, doc);
    expect(ok.applied).toBe(true);
    expect(ok.doc.entities.at(-1)!.layer).toBe('WALLS');
  });

  it('charges a loaded Xref for all of its children on every transform', () => {
    const doc = createBlankDocument('Xref', 'mm');
    const kids = Array.from({ length: 50_000 }, (_, i) => ({ id: `k${i}`, type: 'point', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, position: { x: i, y: 0 } }));
    doc.entities.push({ id: 'x1', type: 'xref', loaded: true, entities: kids, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as never);
    const moves = Array.from({ length: 60 }, () => ({ op: 'translate', ids: ['x1'], dx: 1, dy: 0 }));
    expect(applyMacroOps(doc, moves).error).toMatch(/too much geometry/);
  });
});

describe('council round 4 — hoisted postMessage', () => {
  it('a hoisted postMessage never becomes the prelude sender (even while failing closed)', async () => {
    const { doc } = docWithHoles();
    let touched = false;
    const code = '});\nfunction postMessage(m) { return secretStore; }\n(function () {\n';
    const run = await runInFakeWorker(code, doc, [], (proto) => {
      Object.defineProperty(proto, 'secretStore', { get: () => { touched = true; return {}; }, configurable: false });
    });
    expect(touched).toBe(false);
    expect(String(run.messages[0]?.message)).toMatch(/could not isolate/);
  });
});

describe('council round 5 — shadowed __proto__', () => {
  it('a hoisted __proto__ function cannot redirect the prelude sender', async () => {
    const { doc } = docWithHoles();
    let touched = false;
    const code = '});\nfunction __proto__() {}\nfunction postMessage(m) { return secretStore; }\n(function () {\ncad.addCircle(0, 0, 5);\n';
    const run = await runInFakeWorker(code, doc, [], (proto) => {
      Object.defineProperty(proto, 'secretStore', { get: () => { touched = true; return {}; }, configurable: false });
    });
    expect(touched).toBe(false);
    expect(run.messages).toHaveLength(1);
    expect(['done', 'error']).toContain(run.messages[0]?.type);
  });
});

describe('council round 6 — hidden layers of changed objects', () => {
  it('refuses moving or deleting objects whose layer was turned off or frozen meanwhile', () => {
    const { doc, holeIds } = docWithHoles();
    const moved = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 5, dy: 0 }]);
    const deleted = applyMacroOps(doc, [{ op: 'delete', ids: [holeIds[1]] }]);
    expect(moved.ok && deleted.ok).toBe(true);
    const off = { ...doc, layers: doc.layers.map((l) => (l.name === '0' ? { ...l, visible: false } : l)) };
    const frozen = { ...doc, layers: doc.layers.map((l) => (l.name === '0' ? { ...l, frozen: true } : l)) };
    expect(tryApplyJsPluginDelta(off, moved, doc).conflictReason).toMatch(/turned off/);
    expect(tryApplyJsPluginDelta(frozen, deleted, doc).conflictReason).toMatch(/frozen/);
    expect(tryApplyJsPluginDelta(doc, moved, doc).applied).toBe(true);
  });
});

describe('council round 6 — only the native sender is used', () => {
  it('fails closed when user code replaced the only (own) postMessage, even with a fake "[native code]" body', async () => {
    const { doc } = docWithHoles();
    const code = '});\nfunction postMessage(m) { /* [native code] */ }\n(function () {\ncad.addCircle(0, 0, 5);\n';
    const run = await runInFakeWorker(code, doc, [], (proto) => {
      delete (proto as Record<string, unknown>).postMessage; // like a browser: postMessage lives only on the global itself
    });
    expect(run.messages).toHaveLength(0);
    expect(run.syntaxError).toBeDefined(); // the prelude threw before anything could run or be sent
  });
});

describe('council round 7 — stale reads', () => {
  it('refuses a result when a block definition changes without replacing its references', () => {
    const { doc } = docWithHoles();
    const block = { name: 'Bracket', basePoint: { x: 0, y: 0 }, entities: [doc.entities[0]] };
    const insert: InsertEntity = {
      ...makeBaseProps(doc), type: 'insert', blockName: block.name, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    };
    const original = { ...doc, blocks: { Bracket: block }, entities: [insert] };
    const res = applyMacroOps(original, [{ op: 'add', kind: 'text', x: 35, y: 60, text: 'H1', height: 3 }]);
    expect(res.ok).toBe(true);
    expect(tryApplyJsPluginDelta({ ...original, blocks: { ...original.blocks } }, res, original).applied).toBe(true);
    const live = { ...original, blocks: { Bracket: { ...block, basePoint: { x: 5, y: 0 } } } };
    expect(tryApplyJsPluginDelta(live, res, original)).toMatchObject({ applied: false, doc: live, conflictReason: expect.stringMatching(/block definitions changed/) });
  });
  it('refuses a result when any object was edited while the macro ran; camera changes are fine', () => {
    const { doc, holeIds } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'add', kind: 'text', x: 35, y: 60, text: 'H1', height: 3 }]);
    expect(res.ok).toBe(true);
    const moved = { ...doc, entities: doc.entities.map((e) => (e.id === holeIds[0] ? { ...e, center: { x: 50, y: 50 } } : e)) } as CadDocument;
    expect(tryApplyJsPluginDelta(moved, res, doc).conflictReason).toMatch(/edited while the macro was running/);
    const panned = { ...doc, camera: { ...doc.camera, x: doc.camera.x + 10 } };
    expect(tryApplyJsPluginDelta(panned, res, doc).applied).toBe(true);
  });
});

describe('macro transform geometry limits', () => {
  it('checks nested block references against the CAD engine depth limit', () => {
    const { doc } = docWithHoles();
    const insert = (blockName: string): InsertEntity => ({
      ...makeBaseProps(doc), type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    });
    const basePoint = { x: 0, y: 0 };
    doc.blocks.Part = { name: 'Part', entities: [doc.entities[0]], basePoint };
    let nested = insert('Part');
    for (let i = 0; i <= MAX_BLOCK_RECURSION_DEPTH + 1; i++) {
      const name = `Assembly${i}`;
      doc.blocks[name] = { name, entities: [nested], basePoint };
      nested = insert(name);
    }
    const direct = insert(`Assembly${MAX_BLOCK_RECURSION_DEPTH - 1}`);
    const xref: XrefEntity = {
      ...makeBaseProps(doc), type: 'xref', name: 'External', fileName: 'external.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      entities: [insert(direct.blockName)],
    };
    doc.entities = [direct, xref, nested];
    const bounds = entityBBox(direct, doc);
    expect(bounds.minX).toBeLessThan(bounds.maxX);
    expect(entityBBox(xref, doc)).toEqual(bounds);
    const moved = applyMacroOps(doc, [{ op: 'translate', ids: [direct.id, xref.id], dx: 10, dy: 0 }]);
    expect(moved.error).toBeUndefined();
    expect(entityBBox(moved.doc.entities[0], moved.doc).minX).toBe(bounds.minX + 10);
    expect(entityBBox(moved.doc.entities[1], moved.doc)).toEqual(entityBBox(moved.doc.entities[0], moved.doc));
    expect(applyMacroOps(doc, [{ op: 'translate', ids: [nested.id], dx: 1, dy: 0 }]).error).toMatch(/geometry nested more than/);
  });
});

describe('council round 7 — layers that were already hidden', () => {
  it('leaves objects on off/frozen layers out of the macro view and refuses them with an accurate message', () => {
    const { doc, holeIds } = docWithHoles();
    doc.layers.push({ name: 'OFF', color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true } as never);
    doc.entities[0] = { ...doc.entities[0], layer: 'OFF' } as never;
    const snap = buildMacroSnapshot(doc);
    expect(snap.entities.map((e) => e.id)).not.toContain(holeIds[0]);
    expect(snap.hiddenLayers).toEqual(['OFF']);
    const bad = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 1, dy: 0 }]);
    expect(bad.error).toMatch(/turned off or frozen/);
    const ok = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[1]], dx: 1, dy: 0 }]);
    expect(tryApplyJsPluginDelta(doc, ok, doc).applied).toBe(true);
  });
});

describe('council round 8 — hidden layers are matched without case', () => {
  it('a frozen "Walls" layer hides an object on "walls" from the macro, and hidden objects stay out too', async () => {
    const { doc, holeIds } = docWithHoles();
    doc.layers.push({ name: 'Walls', color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: true, locked: false, printable: true } as never);
    doc.entities[0] = { ...doc.entities[0], layer: 'walls' } as never;
    doc.entities[1] = { ...doc.entities[1], visible: false } as never;
    const snap = buildMacroSnapshot(doc);
    expect(snap.entities.map((e) => e.id)).toEqual([holeIds[2]]);
    expect(applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 1, dy: 0 }]).error).toMatch(/turned off or frozen/);
    expect(applyMacroOps(doc, [{ op: 'delete', ids: [holeIds[1]] }]).error).toMatch(/is hidden/);
    // getEntities({ layer }) ignores case
    const doc2 = docWithHoles().doc;
    doc2.entities[0] = { ...doc2.entities[0], layer: 'walls' } as never;
    doc2.layers.push({ name: 'Walls', color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true } as never);
    const run = await runInFakeWorker('cad.log(cad.getEntities({ layer: "WALLS" }).length);', doc2);
    expect(run.messages[0]?.logs).toEqual(['1']);
  });
});

describe('council round 8 — layer visibility changed during the run', () => {
  it('refuses a result built from what the macro could see when another layer was turned off meanwhile', () => {
    const { doc } = docWithHoles();
    doc.layers.push({ name: 'Holes', color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true } as never);
    const res = applyMacroOps(doc, [{ op: 'add', kind: 'text', x: 0, y: 0, text: '3 holes', height: 3 }]);
    expect(res.ok).toBe(true);
    const off = { ...doc, layers: doc.layers.map((l) => (l.name === 'Holes' ? { ...l, visible: false } : l)) };
    expect(tryApplyJsPluginDelta(off, res, doc).conflictReason).toMatch(/layer "Holes" was turned off/);
  });
});

describe('council round 9 — current layer and layer list read by the macro', () => {
  it('refuses a result when the current layer changed or a layer was added during the run', () => {
    const { doc } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'add', kind: 'circle', cx: 0, cy: 0, r: 2 }]);
    expect(res.ok).toBe(true);
    const lay = { name: 'Walls', color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true } as never;
    const switched = { ...doc, layers: [...doc.layers, lay], currentLayer: 'Walls' };
    expect(tryApplyJsPluginDelta(switched, res, doc).conflictReason).toMatch(/current layer changed/);
    const added = { ...doc, layers: [...doc.layers, lay] };
    expect(tryApplyJsPluginDelta(added, res, doc).conflictReason).toMatch(/layer list it read is out of date/);
  });
});

describe('council round 10 — FIX constraints', () => {
  it('refuses an in-flight transform when its target gains a live FIX constraint', () => {
    const { doc, holeIds } = docWithHoles();
    const res = applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 5, dy: 0 }]);
    expect(res.ok).toBe(true);
    const live = { ...doc, constraints: [{ id: 'c1', kind: 'fix', entityIds: [holeIds[0]] } as never] };
    expect(tryApplyJsPluginDelta(live, res, doc)).toMatchObject({ applied: false, doc: live, conflictReason: expect.stringMatching(/anchored by a FIX constraint/) });
  });
  it('refuses moving an object anchored by FIX instead of reporting a change that would be undone', () => {
    const { doc, holeIds } = docWithHoles();
    doc.constraints = [{ id: 'c1', kind: 'fix', entityIds: [holeIds[0]] } as never];
    expect(applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[0]], dx: 5, dy: 0 }]).error).toMatch(/FIX constraint/);
    expect(applyMacroOps(doc, [{ op: 'translate', ids: [holeIds[1]], dx: 5, dy: 0 }]).ok).toBe(true);
  });
});
