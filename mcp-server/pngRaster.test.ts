import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getLastPngRasterFailure, rasterizeSvgWithLocalBrowser } from './workspaceFs';

// Headless Chrome on the GitHub ubuntu runner occasionally hangs during a one-shot `--screenshot` run
// (CI run 51055580004 and five earlier red runs: every failure took >= 30 s, the old single execFile timeout).
// These stand-in browsers reproduce each hang shape deterministically on every OS, without wall-clock races
// against Node.js process startup under heavy CPU load.

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="10" height="10"/></svg>';

type FakeMode = 'write-then-hang' | 'hang-once-then-write' | 'never-write' | 'handover' | 'exit-fail';

// 'handover' copies Edge 159 on Windows: the started process starts a second browser process and exits with
// code 0 at once; that second process holds a file in the profile, writes the screenshot after 2 s (strictly
// past the 1.5 s non-zero exit window) and keeps running until stopped (self-exiting after 30 s as safety).
const fakeBrowserSource = (mode: FakeMode) => `
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const baseDir = path.dirname(fileURLToPath(import.meta.url));
const shot = process.argv.find((a) => a.startsWith('--screenshot='))?.slice('--screenshot='.length);
const counter = path.join(baseDir, 'calls-${mode}.txt');
const calls = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
if (!process.argv.includes('--handed-over')) fs.writeFileSync(counter, String(calls));
const markReady = () => fs.writeFileSync(path.join(baseDir, 'ready-${mode}-' + calls + '.txt'), String(process.pid));
const write = () => fs.writeFileSync(shot, Buffer.from('${PNG_1X1}', 'base64'));
const hang = () => setInterval(() => {}, 1000);
if ('${mode}' === 'write-then-hang') { write(); markReady(); hang(); }
else if ('${mode}' === 'hang-once-then-write') { if (calls === 1) { markReady(); hang(); } else { write(); markReady(); process.exit(0); } }
else if ('${mode}' === 'handover') {
  const profile = process.argv.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  if (process.argv.includes('--handed-over')) {
    fs.appendFileSync(path.join(baseDir, 'pids-handover.txt'), process.pid + '\\n');
    const lock = fs.openSync(path.join(profile, 'lockfile'), 'w');
    setTimeout(write, 2000);
    setTimeout(() => { fs.closeSync(lock); process.exit(0); }, 30000);
  } else {
    const args = process.argv.slice(1).concat('--handed-over');
    spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    process.exit(0);
  }
}
else if ('${mode}' === 'exit-fail') { process.stderr.write('fake browser: unknown flag', () => process.exit(3)); }
else { process.stderr.write('fake browser: renderer stuck', () => { markReady(); hang(); }); }
`;

describe('Local-browser PNG rasterizer survives headless browser hangs', () => {
  let dir: string;
  let tmpRoot: string;
  const savedEnv = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };

  const fake = async (
    mode: FakeMode,
    attemptTimeoutMs = 1500,
    armTimeout?: (fire: () => void, ms: number, attempt: number) => () => void,
  ) => {
    const script = path.join(dir, `${mode}.mjs`);
    await fsp.writeFile(script, fakeBrowserSource(mode), 'utf8');
    return { browserBin: process.execPath, argsPrefix: [script], attemptTimeoutMs, armTimeout };
  };

  /**
   * Fires an attempt's timeout deterministically only AFTER the stand-in browser process has actually
   * started, recorded its call count, and flushed stderr (eliminating startup races under 100% CPU load).
   */
  const fireAfterReady =
    (mode: FakeMode, shouldTimeoutAttempt: (attempt: number) => boolean = () => true, onFired?: (attempt: number) => void) =>
    (fire: () => void, _ms: number, attempt: number) => {
      if (!shouldTimeoutAttempt(attempt)) {
        // Generous hang guard only; cleared as soon as the attempt succeeds or fails fast.
        const guard = setTimeout(() => {
          onFired?.(attempt);
          fire();
        }, 120_000);
        return () => clearTimeout(guard);
      }
      const readyPath = path.join(dir, `ready-${mode}-${attempt}.txt`);
      let done = false;
      let fireTimer: ReturnType<typeof setTimeout> | undefined;
      const poll = setInterval(() => {
        if (done || !fs.existsSync(readyPath)) return;
        done = true;
        clearInterval(poll);
        // Short yield so the parent's stderr pipe data event delivers before the deadline fires.
        fireTimer = setTimeout(() => {
          onFired?.(attempt);
          fire();
        }, 40);
      }, 20);
      const guard = setTimeout(() => {
        if (done) return;
        done = true;
        clearInterval(poll);
        onFired?.(attempt);
        fire();
      }, 120_000);
      return () => {
        done = true;
        clearInterval(poll);
        clearTimeout(guard);
        if (fireTimer) clearTimeout(fireTimer);
      };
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
  // A process that really keeps running (the stand-in lives 30 s) is still there after this wait.
  const stillRunning = async (pids: number[]) => {
    const until = Date.now() + 15_000;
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

  it('accepts a complete screenshot even when the browser never exits', async () => {
    let timedOut = false;
    const png = await rasterizeSvgWithLocalBrowser(
      SVG,
      160,
      160,
      await fake('write-then-hang', 30_000, fireAfterReady('write-then-hang', () => false, () => { timedOut = true; })),
    );
    expect(png).not.toBeNull();
    expect(Buffer.from(png!).toString('base64')).toBe(PNG_1X1);
    // Taken as soon as the complete PNG is polled, never waiting for the attempt deadline to fire.
    expect(timedOut).toBe(false);
    expect(calls('write-then-hang')).toBe(1);
    expect(getLastPngRasterFailure()).toBeNull();
    expect(await leaked()).toEqual([]);
  });

  it('retries once with a fresh profile when the first browser run hangs without a screenshot', async () => {
    const fired: number[] = [];
    const png = await rasterizeSvgWithLocalBrowser(
      SVG,
      160,
      160,
      await fake('hang-once-then-write', 8_000, fireAfterReady('hang-once-then-write', (attempt) => attempt === 1, (a) => fired.push(a))),
    );
    expect(png).not.toBeNull();
    expect(fired).toEqual([1]);
    expect(calls('hang-once-then-write')).toBe(2);
    expect(await leaked()).toEqual([]);
  });

  it('gives up after two bounded attempts and records why', async () => {
    const fired: number[] = [];
    const png = await rasterizeSvgWithLocalBrowser(
      SVG,
      160,
      160,
      await fake('never-write', 1500, fireAfterReady('never-write', () => true, (a) => fired.push(a))),
    );
    expect(png).toBeNull();
    expect(fired).toEqual([1, 2]);
    expect(calls('never-write')).toBe(2);
    const reason = getLastPngRasterFailure() ?? '';
    expect(reason).toMatch(/attempt 1: timed out after 1500 ms.*attempt 2: timed out after 1500 ms/);
    expect(reason).toContain('renderer stuck');
    expect(await leaked()).toEqual([]);
  });

  it('waits for the screenshot when the started process exits with code 0 and hands over to another process', async () => {
    let timedOut = false;
    const png = await rasterizeSvgWithLocalBrowser(
      SVG,
      160,
      160,
      await fake('handover', 120_000, fireAfterReady('handover', () => false, () => { timedOut = true; })),
    );
    const pids = fs.readFileSync(path.join(dir, 'pids-handover.txt'), 'utf8').split(/\s+/).filter(Boolean).map(Number);
    try {
      expect(timedOut).toBe(false);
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
    let timedOut = false;
    const png = await rasterizeSvgWithLocalBrowser(
      SVG,
      160,
      160,
      await fake('exit-fail', 20_000, fireAfterReady('exit-fail', () => false, () => { timedOut = true; })),
    );
    expect(png).toBeNull();
    expect(timedOut).toBe(false);
    expect(calls('exit-fail')).toBe(2);
    const reason = getLastPngRasterFailure() ?? '';
    expect(reason).toMatch(/attempt 1: exited \(code 3, signal null\) without a complete screenshot.*attempt 2: exited \(code 3/);
    expect(reason).toContain('unknown flag');
    expect(reason).not.toContain('timed out');
    expect(await leaked()).toEqual([]);
  });
});
