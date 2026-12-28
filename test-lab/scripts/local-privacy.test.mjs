import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { watchLocalCookies } from '../../website/tools/local-cookie-check.mjs';
import { checkWorkerCache, languageChecks } from '../e2e/08-groups/language_on_demand.mjs';
import { crashAfterHeartbeat, tier1StorageChecks } from '../harness/crashRecovery.mjs';

// Register the same cases with the active runner (npm test or node --test).
const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');

const origin = 'http://127.0.0.1:12345';
const other = 'http://127.0.0.1:12346';

test('reject non-test bases before issuing a command', async () => {
  let called = false;
  for (const base of ['', 'https://example.invalid', origin + '/path', origin + '@example.invalid', origin + '?x', 'http://127.0.0.1:0']) {
    await assert.rejects(watchLocalCookies(base, () => { called = true; }));
    await assert.rejects(checkWorkerCache(base));
  }
  assert.equal(called, false);
});

test('first and subsequent protocol reads contain only explicit local paths', async () => {
  const reads = [];
  const check = await watchLocalCookies(origin, async (method, params) => {
    if (method === 'Runtime.evaluate') return { result: { value: true } };
    if (method === 'Network.getCookies') {
      reads.push(params.urls);
      return { cookies: reads.length === 1 ? [] : [{}] };
    }
    assert.ok(['Page.enable', 'Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.enable', 'Network.enable'].includes(method));
  });
  assert.equal(await check.clean(), true);
  for (const url of [origin + '/app/other/?query', other + '/skip', 'blob:' + other + '/skip', 'https://example.invalid/']) {
    check.onEvent('Network.requestWillBeSent', { request: { url } });
  }
  assert.equal(await check.clean(), false);
  assert.deepEqual(reads, [[origin + '/'], [origin + '/', origin + '/app/other/']]);
});

test('a missing observer or wrong document fails before any cookie read', async () => {
  const check = await watchLocalCookies(origin, async (method) => {
    assert.notEqual(method, 'Network.getCookies');
    return { result: { value: false } };
  });
  assert.equal(await check.clean(), false);
});

test('Set-Cookie blocks even without a stored cookie and without reading header values', async () => {
  const headers = { get 'sEt-CoOkIe'() { throw new Error('Value accessed'); } };
  for (const [event, data] of [
    ['Network.responseReceivedExtraInfo', { headers }],
    ['Network.responseReceived', { response: { headers } }],
    ['Network.requestWillBeSent', { request: { url: origin }, redirectResponse: { headers } }],
  ]) {
    const check = await watchLocalCookies(origin, async () => ({ result: { value: true }, cookies: [] }));
    assert.equal(await check.clean(), true);
    check.onEvent(event, data);
    assert.equal(await check.clean(), false);
  }
});

test('document and worker writes on unvisited paths signal only a flag', async () => {
  for (const worker of [false, true]) {
    let source;
    const check = await watchLocalCookies(origin, async (method, params) => {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') source = params.source;
      return { result: { value: true }, cookies: [] };
    });
    let calls = 0;
    class Document { set cookie(_) { calls++; } }
    class CookieStore { set() { calls++; } }
    const sandbox = { CookieStore, location: { origin }, __testCookieWrite(payload) {
      assert.ok(payload === '');
      check.onEvent('Runtime.bindingCalled', { name: '__testCookieWrite' });
    } };
    if (worker) {
      await check.watchWorker(async (method, params) => {
        if (method === 'Runtime.evaluate') return { result: { value: runInNewContext(params.expression, sandbox) } };
      });
    } else {
      runInNewContext(source, { ...sandbox, Document });
    }
    assert.equal(await check.clean(), true);
    if (worker) new CookieStore().set({ path: '/unvisited/' });
    else new Document().cookie = 'fixture=; Path=/unvisited/';
    assert.equal(calls, 1);
    assert.equal(await check.clean(), false);
  }
});

test('installation checks the actual local worker before its first script can run', async () => {
  const clean = Buffer.from('self.addEventListener("install", () => {});');
  const write = Buffer.from('self.addEventListener("install", () => cookieStore.set({}));');
  let script = clean;
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    assert.ok(!req.headers.cookie);
    assert.equal(req.headers['service-worker'], 'script');
    res.end(script);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const check = await watchLocalCookies('http://127.0.0.1:' + server.address().port,
      async () => ({ result: { value: true }, cookies: [] }));
    await assert.rejects(check.checkWorkerScript('//example.invalid/sw.js', clean));
    assert.equal(hits, 0);
    assert.equal(await check.checkWorkerScript('/sw.js', clean), true);
    assert.equal(await check.clean(), true);
    script = write;
    assert.equal(await check.checkWorkerScript('/app/sw.js', clean), false);
    assert.equal(await check.checkWorkerScript('/sw.js', write), false);
    assert.equal(await check.clean(), false);
    assert.equal(hits, 3);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('sw.js must come directly from this server, uncached and without credentials', async () => {
  let hits = 0;
  let status = 200;
  let cache = 'no-store, no-cache, must-revalidate';
  const server = createServer((req, res) => {
    hits++;
    assert.equal(req.url, '/sw.js');
    assert.ok(!req.headers.cookie);
    res.writeHead(status, { 'cache-control': cache, location: '/elsewhere' }).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    await checkWorkerCache(base);
    for (cache of ['no-store', 'no-cache', 'x-no-store, no-cache']) await assert.rejects(checkWorkerCache(base));
    cache = 'no-store, no-cache';
    for (status of [404, 302]) await assert.rejects(checkWorkerCache(base));
    assert.equal(hits, 6);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('heartbeat requires same-origin readback and an actual crash for both backends', async () => {
  for (const offset of [120000, -185000]) {
    let crashed = 0;
    let visible = true;
    let event = true;
    const localStorage = new Map();
    localStorage.getItem = (key) => visible && localStorage.get(key);
    localStorage.setItem = localStorage.set;
    const evaluate = (fn, arg) => runInNewContext('(' + fn + ')(arg)', { location: { origin }, localStorage, arg });
    const observer = {
      route() {}, goto() {}, close() {},
      waitForFunction(fn, arg) { if (!evaluate(fn, arg)) throw new Error('Missing heartbeat'); },
    };
    const context = {
      newPage: () => observer,
      newCDPSession: () => ({ async send(method) { if (method === 'Page.crash') crashed++; } }),
    };
    const page = {
      url: () => origin, context: () => context, evaluate,
      async waitForEvent(name) { assert.equal(name, 'crash'); if (!event) throw new Error('No crash'); },
    };
    const run = (base) => crashAfterHeartbeat(page, base, 'fixture', offset);
    await assert.rejects(run(other), /local recovery/);
    visible = false;
    await assert.rejects(run(origin), /Missing heartbeat/);
    assert.equal(crashed, 0);
    visible = true;
    event = false;
    await assert.rejects(run(origin), /No crash/);
    event = true;
    await run(origin);
    assert.equal(crashed, 2);
    assert.equal(Math.sign(JSON.parse(localStorage.get('free2dcad_autosave_live_v3')).fixture - Date.now()), Math.sign(offset));
  }
});

test('these checks never use browser-wide or context-backed request APIs', () => {
  for (const file of [
    '../e2e/01-release-hygiene-and-csp.mjs', '../e2e/04-hermetic-launcher-pwa-crash-e2e.mjs',
    '../harness/crashRecovery.mjs', '../e2e/08-groups/language_on_demand.mjs', '../../website/tools/check-privacy.mjs',
    '../../website/tools/local-cookie-check.mjs',
  ]) {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/Storage\.getCookies|getAllCookies|\.(?:cookies|storageState)\s*\(|\.request\.(?:get|fetch|post)\s*\(/.test(code), file);
  }
});

test('every release phase checks privacy after the CSP action, including offline', () => {
  const code = readFileSync(new URL('../e2e/01-release-hygiene-and-csp.mjs', import.meta.url), 'utf8');
  const phases = [...code.matchAll(/await probeCspBlock\('Phase ([ABC]) [^;]+;\s*await checkPrivacy\(\);/g)];
  assert.deepEqual(phases.map((m) => m[1]), ['A', 'B', 'C']);
});

test('a document change blocks cache, preference, registration and autosave access at the call', async () => {
  const { screen, cacheSummary, controlled, updateWorker } = languageChecks(origin);
  let reads = 0;
  const stop = () => { reads++; throw new Error('Unexpected access'); };
  const page = {
    url: () => origin,
    waitForFunction() {},
    async evaluate(fn, arg) {
      if (!arg) return { backend: 'localStorage', instanceId: 'test' };
      return runInNewContext('(' + fn + ')(arg)', {
        arg, location: { origin: other }, get caches() { return stop(); },
        get localStorage() { return stop(); }, get navigator() { return stop(); },
      });
    },
  };
  for (const call of [screen, cacheSummary, controlled, updateWorker, (p) => updateWorker(p, true),
    (p) => tier1StorageChecks.checkLocalStorageAutosaveIntegrity(p, { origin })]) {
    await assert.rejects(call(page), /origin changed/);
  }
  assert.equal(reads, 0);
});

test('only a valid saved circle passes, without returning the slot or logging invalid input', async () => {
  const check = (slot) => tier1StorageChecks.checkLocalStorageAutosaveIntegrity({
    url: () => origin,
    waitForFunction() {},
    async evaluate(fn, arg) {
      if (!arg) return { backend: 'localStorage', instanceId: 'test' };
      const valid = runInNewContext('(' + fn + ')(arg)', {
        arg, location: { origin }, localStorage: { getItem(key) {
          assert.equal(key, 'free2dcad_autosave_inst_test');
          return slot;
        } },
      });
      assert.equal(typeof valid, 'boolean');
      return valid;
    },
  }, { origin, expectedCircleRadius: 10 });
  const circle = (radius) => JSON.stringify({ document: { entities: [{ type: 'circle', radius }] } });
  await check(circle(10));
  for (const bad of [null, 'invalid synthetic input', '{}', circle(33)]) {
    await assert.rejects(check(bad), /Autosave payload in localStorage is corrupted$/);
  }
});
