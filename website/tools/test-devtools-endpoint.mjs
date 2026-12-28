#!/usr/bin/env node
// Unit tests for website/tools/devtools-endpoint.mjs (how check-privacy finds the browser's DevTools endpoint).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { parseDevToolsActivePort, parseStderrEndpoint, processesUsingProfile, stopPids, waitForDevToolsEndpoint, waitForSocketOpen } from './devtools-endpoint.mjs';

const ID = '/devtools/browser/fbe4a10a-fde1-4d6a-8e62-9a643512d7ba';
const fakeChild = () => Object.assign(new EventEmitter(), { pid: 4242, stderr: new PassThrough() });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-devtools-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`✔ ${name}`); };

await test('parses DevToolsActivePort (LF and CRLF) into a loopback ws:// URL', () => {
  assert.equal(parseDevToolsActivePort(`57294\n${ID}`), `ws://127.0.0.1:57294${ID}`);
  assert.equal(parseDevToolsActivePort(`57294\r\n${ID}\r\n`), `ws://127.0.0.1:57294${ID}`);
});

await test('rejects missing, partial or invalid DevToolsActivePort content', () => {
  for (const bad of [undefined, '', '57294', '57294\n', `0\n${ID}`, `70000\n${ID}`, `abc\n${ID}`, '57294\n/devtools/page/x', `57294\n${ID} extra`]) {
    assert.equal(parseDevToolsActivePort(bad), null, JSON.stringify(bad));
  }
});

await test('stderr fallback accepts loopback endpoints only', () => {
  assert.equal(parseStderrEndpoint(`\nDevTools listening on ws://127.0.0.1:9222${ID}\n`), `ws://127.0.0.1:9222${ID}`);
  assert.equal(parseStderrEndpoint(`DevTools listening on ws://192.168.1.5:9222${ID}`), null);
  assert.equal(parseStderrEndpoint('nothing here'), null);
});

await test('waits for DevToolsActivePort written after start, even when stderr stays empty', async () => {
  const dir = tmp();
  const child = fakeChild();
  const p = waitForDevToolsEndpoint({ profile: dir, child, timeoutMs: 3000, intervalMs: 20 });
  await sleep(60);
  fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), '57294'); // partial write must not resolve
  await sleep(60);
  fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), `57294\n${ID}`);
  assert.deepEqual(await p, { url: `ws://127.0.0.1:57294${ID}`, source: 'DevToolsActivePort' });
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('a launcher that exits with code 0 does not stop the wait (Edge on Windows)', async () => {
  const dir = tmp();
  const child = fakeChild();
  const p = waitForDevToolsEndpoint({ profile: dir, child, timeoutMs: 3000, intervalMs: 20 });
  child.emit('exit', 0, null);
  await sleep(60);
  fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), `57294\n${ID}`);
  assert.equal((await p).source, 'DevToolsActivePort');
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('falls back to the stderr line when no port file appears', async () => {
  const dir = tmp();
  const child = fakeChild();
  const p = waitForDevToolsEndpoint({ profile: dir, child, timeoutMs: 3000, intervalMs: 20 });
  child.stderr.write('[0101/000000.000:INFO] starting\n');
  child.stderr.write(`DevTools listening on ws://127.0.0.1:9333${ID}\n`);
  assert.deepEqual(await p, { url: `ws://127.0.0.1:9333${ID}`, source: 'stderr' });
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('times out with a clear message naming the PID, the port file and the stderr tail', async () => {
  const dir = tmp();
  const child = fakeChild();
  const t0 = Date.now();
  child.stderr.write('some warning\n');
  await assert.rejects(waitForDevToolsEndpoint({ profile: dir, child, timeoutMs: 200, intervalMs: 20 }), (err) => {
    assert.match(err.message, /DevTools endpoint not found within 0 s/);
    assert.match(err.message, /started PID: 4242/);
    assert.match(err.message, /DevToolsActivePort: not written/);
    assert.match(err.message, /stderr: some warning/);
    assert.match(err.message, /CHROME_PATH/);
    return true;
  });
  assert.ok(Date.now() - t0 < 2000, 'gives up promptly after the timeout');
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('fails fast when the started process exits with an error', async () => {
  const dir = tmp();
  const child = fakeChild();
  const p = waitForDevToolsEndpoint({ profile: dir, child, timeoutMs: 5000, intervalMs: 20 });
  child.emit('exit', 13, null);
  await assert.rejects(p, /exited before DevTools was ready[\s\S]*exited with code 13/);
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('startup failure does not expose a path or wait for the deadline', async () => {
  const child = fakeChild();
  const dir = tmp();
  try {
    const pending = waitForDevToolsEndpoint({ profile: dir, child });
    child.emit('error', new Error('synthetic path'));
    await assert.rejects(pending, { message: 'Browser launch failed' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('DevTools startup handles open, error, early close and no reply', async () => {
  for (const name of ['open', 'error', 'close', null]) {
    const socket = new EventTarget();
    const pending = waitForSocketOpen(socket, 30);
    if (name) socket.dispatchEvent(new Event(name));
    if (name === 'open') await pending;
    else await assert.rejects(pending, { message: 'DevTools connection failed' });
  }
});

await test('finds no process for an unused profile directory', () => {
  const dir = tmp();
  assert.deepEqual(processesUsingProfile(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('finds a process started with the profile on its command line, and stops exactly that PID', async () => {
  const dir = tmp();
  const own = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '--', `--user-data-dir=${dir}`], { stdio: 'ignore' });
  await sleep(300);
  try {
    assert.deepEqual(processesUsingProfile(dir), [own.pid]);
    stopPids([own.pid]);
    await sleep(500);
    assert.deepEqual(processesUsingProfile(dir), []);
  } finally {
    stopPids([own.pid]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n✔ devtools-endpoint: ${passed} tests passed`);
