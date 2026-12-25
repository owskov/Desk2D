import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getLastPngRasterFailure, rasterizeSvgWithLocalBrowser } from './workspaceFs';

// Headless Chrome on the GitHub ubuntu runner occasionally hangs during a one-shot `--screenshot` run
// (CI run 51055580004 and five earlier red runs: every failure took >= 30 s, the old single execFile timeout).
// These stand-in browsers reproduce each hang shape deterministically on every OS.

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="10" height="10"/></svg>';

type FakeMode = 'write-then-hang' | 'hang-once-then-write' | 'never-write' | 'handover' | 'exit-fail';

// 'handover' copies Edge 159 on Windows: the started process starts a second browser process and exits with
// code 0 at once; that second process holds a file in the profile, writes the screenshot 4 s later and then
// keeps running. Its PID goes to pids-handover.txt. It ends itself after 30 s, so a failing run leaves nothing.
const fakeBrowserSource = (mode: FakeMode) => `
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const shot = process.argv.find((a) => a.startsWith('--screenshot='))?.slice('--screenshot='.length);
const counter = path.join(path.dirname(fileURLToPath(import.meta.url)), 'calls-${mode}.txt');
const calls = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
if (!process.argv.includes('--handed-over')) fs.writeFileSync(counter, String(calls));
const write = () => fs.writeFileSync(shot, Buffer.from('${PNG_1X1}', 'base64'));
const hang = () => setInterval(() => {}, 1000);
if ('${mode}' === 'write-then-hang') { write(); hang(); }
else if ('${mode}' === 'hang-once-then-write') { if (calls === 1) hang(); else { write(); process.exit(0); } }
else if ('${mode}' === 'handover') {
  const profile = process.argv.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  if (process.argv.includes('--handed-over')) {
    fs.appendFileSync(path.join(path.dirname(counter), 'pids-handover.txt'), process.pid + '\\n');
    const lock = fs.openSync(path.join(profile, 'lockfile'), 'w');
    setTimeout(write, 4000);
    setTimeout(() => { fs.closeSync(lock); process.exit(0); }, 30000);
  } else {
    const args = process.argv.slice(1).concat('--handed-over');
    spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    process.exit(0);
  }
}
else if ('${mode}' === 'exit-fail') { process.stderr.write('fake browser: unknown flag'); process.exit(3); }
else { process.stderr.write('fake browser: renderer stuck'); hang(); }
`;

describe('Local-browser PNG rasterizer survives headless browser hangs', () => {
  let dir: string;
  let tmpRoot: string;
  const savedEnv = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };

  const fake = async (mode: FakeMode, attemptTimeoutMs = 1500) => {
    const script = path.join(dir, `${mode}.mjs`);
    await fsp.writeFile(script, fakeBrowserSource(mode), 'utf8');
    return { browserBin: process.execPath, argsPrefix: [script], attemptTimeoutMs };
  };
  // Signal 0 also answers for a process that is still being torn down after SIGKILL, and on Linux for a zombie
  // its new parent (init or a subreaper) has not reaped yet (CI 51640497849, ubuntu, attempt 1). Neither runs.
  const running = (pid: number) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    if (process.platform !== 'linux') return true;
    try {
      return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\)\s+/s, '')[0] !== 'Z';
    } catch {
      return false;
    }
  };
  // A process that really keeps running (the stand-in lives 30 s) is still there after this short wait.
  const stillRunning = async (pids: number[]) => {
    const until = Date.now() + 5000;
    let left = pids.filter(running);
    while (left.length && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
      left = left.filter(running);
    }
    return left;
  };
  const calls = (mode: string) => Number(fs.readFileSync(path.join(dir, `calls-${mode}.txt`), 'utf8'));
  const leaked = async () => (await fsp.readdir(tmpRoot)).filter((n) => n.startsWith('free2dcad-png-'));

  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'd2d-fake-browser-'));
    tmpRoot = path.join(dir, 'tmp');
    await fsp.mkdir(tmpRoot);
    process.env.TEMP = tmpRoot;
    process.env.TMP = tmpRoot;
    process.env.TMPDIR = tmpRoot;
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fsp.rm(dir, { recursive: true, force: true });
  });

  // The attempt limit for the tests where the stand-in does write: starting Node can take seconds on a busy PC,
  // and a write after the limit would be a retry, not the behaviour under test.
  const ROOMY_ATTEMPT_MS = 30_000;

  it('accepts a complete screenshot even when the browser never exits', async () => {
    const t0 = Date.now();
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('write-then-hang', ROOMY_ATTEMPT_MS));
    expect(png).not.toBeNull();
    expect(Buffer.from(png!).toString('base64')).toBe(PNG_1X1);
    // Taken as soon as it is complete, not when the attempt runs out (that path also returns a complete PNG).
    expect(Date.now() - t0).toBeLessThan(ROOMY_ATTEMPT_MS);
    expect(calls('write-then-hang')).toBe(1);
    expect(getLastPngRasterFailure()).toBeNull();
    expect(await leaked()).toEqual([]);
  });

  it('retries once with a fresh profile when the first browser run hangs without a screenshot', async () => {
    // The first run hangs until its limit, so the limit is the test's own length: 8 s leaves the second run, which
    // writes at once, room to start on a busy PC.
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('hang-once-then-write', 8_000));
    expect(png).not.toBeNull();
    expect(calls('hang-once-then-write')).toBe(2);
    expect(await leaked()).toEqual([]);
  });

  it('gives up after two bounded attempts and records why', async () => {
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('never-write'));
    expect(png).toBeNull();
    expect(calls('never-write')).toBe(2);
    const reason = getLastPngRasterFailure() ?? '';
    expect(reason).toMatch(/attempt 1: timed out after 1500 ms.*attempt 2: timed out after 1500 ms/);
    expect(reason).toContain('renderer stuck');
    expect(await leaked()).toEqual([]);
  });

  it('waits for the screenshot when the started process exits with code 0 and hands over to another process', async () => {
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('handover', 20_000));
    const pids = fs.readFileSync(path.join(dir, 'pids-handover.txt'), 'utf8').split(/\s+/).filter(Boolean).map(Number);
    try {
      expect(getLastPngRasterFailure()).toBeNull();
      expect(png).not.toBeNull();
      expect(Buffer.from(png!).toString('base64')).toBe(PNG_1X1);
      expect(calls('handover')).toBe(1);
      // The handed-over process held a file in the profile: the temp folder is still removed, and that
      // process (found by its own profile path, never by name) no longer runs.
      expect(await leaked()).toEqual([]);
      expect(await stillRunning(pids)).toEqual([]);
    } finally {
      for (const pid of pids.filter(running)) process.kill(pid);
    }
  });

  it('still fails fast when the started process exits with another code than 0', async () => {
    const t0 = Date.now();
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('exit-fail', 20_000));
    expect(png).toBeNull();
    expect(Date.now() - t0).toBeLessThan(20_000); // both attempts together, inside one attempt's own limit
    expect(calls('exit-fail')).toBe(2);
    const reason = getLastPngRasterFailure() ?? '';
    expect(reason).toMatch(/attempt 1: exited \(code 3, signal null\) without a complete screenshot.*attempt 2: exited \(code 3/);
    expect(reason).toContain('unknown flag');
    expect(reason).not.toContain('timed out');
    expect(await leaked()).toEqual([]);
  });
});
