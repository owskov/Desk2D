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

const fakeBrowserSource = (mode: 'write-then-hang' | 'hang-once-then-write' | 'never-write') => `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const shot = process.argv.find((a) => a.startsWith('--screenshot='))?.slice('--screenshot='.length);
const counter = path.join(path.dirname(fileURLToPath(import.meta.url)), 'calls-${mode}.txt');
const calls = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
fs.writeFileSync(counter, String(calls));
const write = () => fs.writeFileSync(shot, Buffer.from('${PNG_1X1}', 'base64'));
const hang = () => setInterval(() => {}, 1000);
if ('${mode}' === 'write-then-hang') { write(); hang(); }
else if ('${mode}' === 'hang-once-then-write') { if (calls === 1) hang(); else { write(); process.exit(0); } }
else { process.stderr.write('fake browser: renderer stuck'); hang(); }
`;

describe('Local-browser PNG rasterizer survives headless browser hangs', () => {
  let dir: string;
  let tmpRoot: string;
  const savedEnv = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };

  const fake = async (mode: Parameters<typeof fakeBrowserSource>[0]) => {
    const script = path.join(dir, `${mode}.mjs`);
    await fsp.writeFile(script, fakeBrowserSource(mode), 'utf8');
    return { browserBin: process.execPath, argsPrefix: [script], attemptTimeoutMs: 1500 };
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
    const t0 = Date.now();
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('write-then-hang'));
    expect(png).not.toBeNull();
    expect(Buffer.from(png!).toString('base64')).toBe(PNG_1X1);
    expect(Date.now() - t0).toBeLessThan(1500 + 4000); // well before any timeout path
    expect(calls('write-then-hang')).toBe(1);
    expect(getLastPngRasterFailure()).toBeNull();
    expect(await leaked()).toEqual([]);
  });

  it('retries once with a fresh profile when the first browser run hangs without a screenshot', async () => {
    const png = await rasterizeSvgWithLocalBrowser(SVG, 160, 160, await fake('hang-once-then-write'));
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
});
