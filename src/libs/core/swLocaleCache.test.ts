/**
 * sprogfiler-efter-behov-01: the real `public/sw.js`, run in its own V8 realm with an in-memory Cache Storage and a
 * fake network, stamped like `vite.config.ts` stamps it. It must keep only the language in use (UI + F1 Help), store
 * that language before an update can take over, and never leave a half-stored version behind.
 */
import { describe, expect, it } from 'vitest';
import swSource from '../../../public/sw.js?raw';

interface VmModule {
  createContext(o: object): object;
  runInContext(code: string, ctx: object): unknown;
}
const VM_MODULE_ID = 'node:vm';
const vmPromise = import(/* @vite-ignore */ VM_MODULE_ID) as Promise<VmModule>;

const ORIGIN = 'http://app.test';
const SCOPE = `${ORIGIN}/`;
const LANGS = ['da', 'de', 'fr'] as const;

interface Build {
  tag: string;
  files: Map<string, { body: string | Uint8Array<ArrayBuffer>; type: string }>;
  precache: string[];
  locales: Record<string, string[]>;
}

/** A fake build: an index page, its entry chunk, a DWG WASM, and UI + Help chunks per language. */
function makeBuild(tag: string): Build {
  const files = new Map<string, { body: string | Uint8Array<ArrayBuffer>; type: string }>();
  const js = 'application/javascript; charset=utf-8';
  files.set('/', { body: `<!doctype html><html><head><script type="module" src="./assets/index-${tag}.js"></script></head><body></body></html>`, type: 'text/html; charset=utf-8' });
  files.set('/index.html', files.get('/')!);
  files.set(`/assets/index-${tag}.js`, { body: `console.log("${tag}")`, type: js });
  files.set(`/assets/cadWorker-${tag}.js`, { body: 'self.x=1', type: js });
  files.set('/wasm/libredwg-web.wasm', { body: new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), type: 'application/wasm' });
  const locales: Record<string, string[]> = {};
  for (const lang of LANGS) {
    for (const kind of ['help', 'ui']) {
      const rel = `./assets/locale-${kind}-${lang}-${tag}.js`;
      files.set(rel.slice(1), { body: `export default {"${kind}":"${lang}-${tag}"}`, type: js });
      (locales[lang] ??= []).push(rel);
    }
  }
  return { tag, files, precache: [`./assets/cadWorker-${tag}.js`, `./assets/index-${tag}.js`], locales };
}

function stamp(build: Build): string {
  return swSource
    .replace(/'__FREE2DCAD_BUILD_ASSETS__'/g, JSON.stringify(build.precache))
    .replace(/'__DESK2D_LOCALE_ASSETS__'/g, JSON.stringify(build.locales))
    .replace(/__DESK2D_BUILD_ID__/g, build.tag)
    .replace(/__FREE2DCAD_SW_VERSION__/g, `v4-${build.tag}`);
}

const keyOf = (req: unknown): string => {
  const raw = typeof req === 'string' ? req : (req as { url: string }).url;
  const u = new URL(raw);
  return `${u.origin}${u.pathname}${u.search}`;
};

class FakeCache {
  readonly entries = new Map<string, Response>();
  async put(req: unknown, res: Response): Promise<void> {
    this.entries.set(keyOf(req), res.clone());
  }
  async match(req: unknown): Promise<Response | undefined> {
    return this.entries.get(keyOf(req))?.clone();
  }
  paths(): string[] {
    return [...this.entries.keys()].map((k) => new URL(k).pathname).sort();
  }
}

class FakeCacheStorage {
  readonly stores = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    let c = this.stores.get(name);
    if (!c) this.stores.set(name, (c = new FakeCache()));
    return c;
  }
  async keys(): Promise<string[]> {
    return [...this.stores.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name);
  }
  async has(name: string): Promise<boolean> {
    return this.stores.has(name);
  }
}

/** The fake network serving one build; `down` makes every request fail like a lost connection. */
class FakeNet {
  build: Build;
  down = false;
  failPaths = new Set<string>();
  readonly requests: string[] = [];
  constructor(build: Build) {
    this.build = build;
  }
  fetch = async (input: unknown): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : (input as { url: string }).url);
    this.requests.push(url.pathname);
    if (this.down || this.failPaths.has(url.pathname)) throw new TypeError('Failed to fetch');
    const file = this.build.files.get(url.pathname);
    const res = file
      ? new Response(file.body, { status: 200, headers: { 'content-type': file.type } })
      : new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    Object.defineProperty(res, 'type', { value: 'basic' });
    return res;
  };
}

interface Worker {
  dispatch(type: string, event: Record<string, unknown>): Promise<void>;
  install(): Promise<void>;
  activate(): Promise<void>;
  message(data: unknown): Promise<unknown>;
  request(path: string): Promise<Response | undefined>;
  cacheName: string;
}

async function startWorker(build: Build, caches: FakeCacheStorage, net: FakeNet, hasActive: boolean): Promise<Worker> {
  const vm = await vmPromise;
  const handlers = new Map<string, Array<(e: unknown) => void>>();
  const g: Record<string, unknown> = {
    console,
    URL,
    Response,
    Headers,
    Request,
    caches,
    fetch: net.fetch,
    location: new URL(`${ORIGIN}/sw.js`),
    registration: { scope: SCOPE, active: hasActive ? {} : null },
    clients: { matchAll: async () => [{}], claim: async () => undefined },
    skipWaiting: async () => undefined,
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      handlers.set(type, [...(handlers.get(type) ?? []), fn]);
    },
  };
  g.self = g;
  const ctx = vm.createContext(g);
  vm.runInContext(stamp(build), ctx);
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    for (const fn of handlers.get(type) ?? []) fn({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return {
    dispatch,
    cacheName: `free2dcad-offline-scope:${encodeURIComponent('/')}|v4-${build.tag}`,
    install: () => dispatch('install', {}),
    activate: () => dispatch('activate', {}),
    message: async (data: unknown) => {
      const channel = new MessageChannel();
      // A worker that does not answer fails the test quickly instead of hanging until the hang guard.
      const answer = new Promise((resolve) => {
        const timer = setTimeout(() => {
          channel.port1.close();
          resolve({ noAnswer: true });
        }, 5000);
        channel.port1.onmessage = (e) => {
          clearTimeout(timer);
          channel.port1.close();
          resolve(e.data);
        };
      });
      await dispatch('message', { data, ports: [channel.port2] });
      return answer;
    },
    request: async (path: string) => {
      let responded: Promise<Response> | undefined;
      await dispatch('fetch', {
        request: { method: 'GET', url: `${ORIGIN}${path}`, mode: 'cors', cache: 'default' },
        respondWith: (p: Promise<Response>) => {
          responded = p;
        },
      });
      return responded ? await responded : undefined;
    },
  };
}

const localePaths = (cache: FakeCache) => cache.paths().filter((p) => p.includes('/locale-'));

describe('Service Worker language storage (sprogfiler-efter-behov-01)', () => {
  it('first visit precaches the app but no language chunk, then keeps the language the page names', async () => {
    const build = makeBuild('A');
    const caches = new FakeCacheStorage();
    const net = new FakeNet(build);
    const sw = await startWorker(build, caches, net, false);
    await sw.install();
    await sw.activate();
    const cache = await caches.open(sw.cacheName);
    expect(cache.paths()).toEqual(expect.arrayContaining(['/', '/index.html', '/assets/index-A.js', '/assets/cadWorker-A.js', '/wasm/libredwg-web.wasm']));
    expect(localePaths(cache)).toEqual([]);
    expect(net.requests.filter((p) => p.includes('/locale-'))).toEqual([]);

    expect(await sw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'da' })).toEqual({ type: 'DESK2D_LOCALE_STORED', lang: 'da', ok: true });
    expect(localePaths(cache)).toEqual(['/assets/locale-help-da-A.js', '/assets/locale-ui-da-A.js']);

    // Offline the stored language is served from the cache; a language never stored fails cleanly.
    net.down = true;
    const hit = await sw.request('/assets/locale-ui-da-A.js');
    expect(await hit?.text()).toBe('export default {"ui":"da-A"}');
    const miss = await sw.request('/assets/locale-ui-de-A.js');
    expect(miss?.type).toBe('error');
  });

  it('English and unknown languages store nothing; an unknown language is refused', async () => {
    const build = makeBuild('A');
    const caches = new FakeCacheStorage();
    const sw = await startWorker(build, caches, new FakeNet(build), false);
    await sw.install();
    expect(await sw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'en' })).toEqual({ type: 'DESK2D_LOCALE_STORED', lang: 'en', ok: true });
    expect(await sw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'xx' })).toEqual({ type: 'DESK2D_LOCALE_STORED', lang: 'xx', ok: false });
    expect(localePaths(await caches.open(sw.cacheName))).toEqual([]);
  });

  it('a language the user picks online is kept by the fetch handler for later offline use', async () => {
    const build = makeBuild('A');
    const caches = new FakeCacheStorage();
    const net = new FakeNet(build);
    const sw = await startWorker(build, caches, net, false);
    await sw.install();
    const res = await sw.request('/assets/locale-ui-fr-A.js');
    expect(res?.status).toBe(200);
    expect(localePaths(await caches.open(sw.cacheName))).toEqual(['/assets/locale-ui-fr-A.js']);
    net.down = true;
    expect(await (await sw.request('/assets/locale-ui-fr-A.js'))?.text()).toBe('export default {"ui":"fr-A"}');
  });

  it('an update stores the recorded language (and only that one) before it can take over', async () => {
    const a = makeBuild('A');
    const caches = new FakeCacheStorage();
    const net = new FakeNet(a);
    const oldSw = await startWorker(a, caches, net, false);
    await oldSw.install();
    await oldSw.activate();
    await oldSw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'de' });

    const b = makeBuild('B');
    net.build = b;
    net.requests.length = 0;
    const newSw = await startWorker(b, caches, net, true);
    await newSw.install();
    expect(localePaths(await caches.open(newSw.cacheName))).toEqual(['/assets/locale-help-de-B.js', '/assets/locale-ui-de-B.js']);
    expect(net.requests.filter((p) => p.includes('/locale-'))).toEqual(['/assets/locale-help-de-B.js', '/assets/locale-ui-de-B.js']);

    // After the take-over the old cache is gone and the app still opens in German offline.
    await newSw.activate();
    expect(await caches.has(oldSw.cacheName)).toBe(false);
    net.down = true;
    expect(await (await newSw.request('/assets/locale-ui-de-B.js'))?.text()).toBe('export default {"ui":"de-B"}');

    // The record moves on, so the next build stores German too.
    const c = makeBuild('C');
    net.build = c;
    net.down = false;
    const nextSw = await startWorker(c, caches, net, true);
    await nextSw.install();
    expect(localePaths(await caches.open(nextSw.cacheName))).toEqual(['/assets/locale-help-de-C.js', '/assets/locale-ui-de-C.js']);
  });

  it('an update from an older build without a record (beta.38 stored every language) stores every language once', async () => {
    const caches = new FakeCacheStorage();
    const legacy = await caches.open(`free2dcad-offline-scope:${encodeURIComponent('/')}|v4-legacy38`);
    await legacy.put(`${ORIGIN}/index.html`, new Response('<html></html>'));
    const b = makeBuild('B');
    const sw = await startWorker(b, caches, new FakeNet(b), true);
    await sw.install();
    expect(localePaths(await caches.open(sw.cacheName))).toHaveLength(LANGS.length * 2);
  });

  it('the connection dropping during an update leaves the old version whole and no half-stored new cache', async () => {
    const a = makeBuild('A');
    const caches = new FakeCacheStorage();
    const net = new FakeNet(a);
    const oldSw = await startWorker(a, caches, net, false);
    await oldSw.install();
    await oldSw.activate();
    await oldSw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'da' });
    const before = (await caches.open(oldSw.cacheName)).paths();

    const b = makeBuild('B');
    net.build = b;
    net.failPaths.add('/assets/locale-ui-da-B.js');
    const newSw = await startWorker(b, caches, net, true);
    await expect(newSw.install()).rejects.toThrow(/locale-ui-da-B/);
    expect(await caches.has(newSw.cacheName)).toBe(false);
    expect((await caches.open(oldSw.cacheName)).paths()).toEqual(before);

    // Back online, the same update installs completely.
    net.failPaths.clear();
    const retry = await startWorker(b, caches, net, true);
    await retry.install();
    expect(localePaths(await caches.open(retry.cacheName))).toEqual(['/assets/locale-help-da-B.js', '/assets/locale-ui-da-B.js']);
  });

  it('a language a page names while the update installs is the one it stores', async () => {
    const a = makeBuild('A');
    const caches = new FakeCacheStorage();
    const net = new FakeNet(a);
    const oldSw = await startWorker(a, caches, net, false);
    await oldSw.install();
    await oldSw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'da' });
    const b = makeBuild('B');
    net.build = b;
    const newSw = await startWorker(b, caches, net, true);
    await newSw.message({ type: 'DESK2D_CACHE_LOCALE', lang: 'fr' });
    await newSw.install();
    expect(localePaths(await caches.open(newSw.cacheName))).toEqual(['/assets/locale-help-fr-B.js', '/assets/locale-ui-fr-B.js']);
  });
});
