import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import {
  JS_MACRO_ALLOWED_GLOBALS,
  applyMacroOps,
  buildMacroSnapshot,
  composeMacroSource,
  mapMacroLine,
  tryApplyJsPluginDelta,
} from './jsMacroSandbox';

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
async function runInFakeWorker(userCode: string, doc: CadDocument, selectedIds: string[] = []): Promise<VmRun & { userLineOffset: number }> {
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
    postMessage: (m: Record<string, unknown>) => messages.push(m),
    addEventListener: (type: string, fn: (ev: { data: unknown }) => void) => {
      if (type === 'message') listeners.push(fn);
    },
    removeEventListener: () => undefined,
    __probe: leakedProbe,
  };
  const ctx = vm.createContext(Object.create(null));
  // Make the capabilities live on the global's prototype chain like WorkerGlobalScope.prototype does.
  const g = vm.runInContext('globalThis', ctx) as Record<string, unknown>;
  const proto = Object.create(Object.getPrototypeOf(g));
  Object.assign(proto, workerProto);
  Object.defineProperty(proto, 'self', { get: () => g, configurable: true });
  Object.setPrototypeOf(g, proto);
  // A few capabilities also as own properties of the global.
  g.fetch = workerProto.fetch;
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
