#!/usr/bin/env node
/**
 * gendan-varig-kopi-01: how much work is lost when the whole browser is killed N seconds after the last change?
 *
 *   node test-lab/scripts/measure-crash-loss.mjs [--dist <dist-dir>] [--waits 5,15,60] [--sizes small,large] [--json out.json]
 *
 * For each size and wait: own Edge with its own profile, draw 4 lines (each one autosaved, ~2 s apart, like steady
 * work), wait, kill the whole browser process tree (harness/crashBrowser.mjs, own PIDs only), start it again on the
 * same profile and count what the start card offers. Synthetic drawings only; the app is opened with ?notrack=1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { submitCli, waitForDesk2dReady, safeRmDir } from '../harness/browser.mjs';
import { launchCrashBrowser } from '../harness/crashBrowser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
};
const dist = path.resolve(arg('--dist', path.join(__dirname, '..', '.builds', 'dist-v1-test')));
const waits = arg('--waits', '5,15,60').split(',').map(Number);
const sizes = arg('--sizes', 'small,large').split(',');
const jsonOut = arg('--json', null);
const LINES = 4;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openApp(page, baseUrl) {
  await page.goto(`${baseUrl}/?notrack=1`, { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
}

export async function skipSetup(page) {
  const setup = page.locator('.quick-setup');
  if (await setup.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    await setup.locator('.quick-actions .btn-secondary').click();
    await setup.waitFor({ state: 'detached', timeout: 5000 });
  }
}

const autosaveRev = (page) => page.evaluate(() => window.__DESK2D_TEST__.getAutosaveRevision()?.rev ?? 0);
const entityCount = (page) => page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length);

export async function waitAutosaveAfter(page, rev, timeout = 60_000) {
  await page.waitForFunction((r) => (window.__DESK2D_TEST__?.getAutosaveRevision()?.rev ?? 0) > r, rev, { timeout });
}

/** A large drawing: a 4500-line DXF dropped on the app (heavy autosave path). */
export async function dropLargeDrawing(page, lines = 4500) {
  const parts = ['0\nSECTION\n2\nENTITIES\n'];
  for (let i = 0; i < lines; i++) parts.push(`0\nLINE\n8\n0\n10\n${i}\n20\n0\n11\n${i}\n21\n5\n`);
  parts.push('0\nENDSEC\n0\nEOF\n');
  const before = await autosaveRev(page);
  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'Big plate.dxf', { type: 'application/dxf' }));
    const target = document.querySelector('.cad-app');
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, parts.join(''));
  await page.waitForFunction((n) => {
    const t = window.__DESK2D_TEST__?.serializeActiveProject();
    return t && JSON.parse(t).document.entities.length >= n;
  }, lines, { timeout: 90_000 });
  return before;
}

/** Draw one line on the command line and wait until its recovery copy is committed. */
export async function drawLine(page, i, y = 200) {
  const before = await autosaveRev(page);
  await submitCli(page, 'LINE');
  await submitCli(page, `${i * 20},${y}`);
  await submitCli(page, `${i * 20 + 10},${y + 10}`);
  await submitCli(page, '');
  await page.keyboard.press('Escape');
  const at = Date.now();
  await waitAutosaveAfter(page, before);
  return at;
}

/** After a relaunch: the largest object count the start card offers (0 when nothing is offered). */
export async function offeredCount(page, timeout = 20_000) {
  const shown = await page.getByTestId('recovery-section').first().waitFor({ timeout }).then(() => true, () => false);
  if (!shown) return { offered: false, objects: 0, rows: 0 };
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="recovery-row-count"]')].every((el) => /\d/.test(el.textContent || '')), null, { timeout: 20_000 }).catch(() => {});
  const counts = await page.locator('[data-testid="recovery-row-count"]').allInnerTexts();
  const nums = counts.map((t) => Number(t.replace(/\D+/g, '')) || 0);
  return { offered: true, objects: nums.length ? Math.max(...nums) : 0, rows: nums.length };
}

async function scenario(baseUrl, size, waitS) {
  let b = await launchCrashBrowser();
  const profileDir = b.profileDir;
  try {
    let page = await b.page();
    await openApp(page, baseUrl);
    await skipSetup(page);
    let base;
    if (size === 'large') {
      const rev = await dropLargeDrawing(page);
      await drawLine(page, 0, 100); // one edit so the drawing is unsaved and copied
      void rev;
      base = await entityCount(page);
    } else {
      await page.getByTestId('ribbon-new').click();
      await drawLine(page, 0, 100);
      base = await entityCount(page);
    }
    // Wait until the first copy has surely reached the disk, so we measure only the last edits.
    await sleep(70_000);
    let last = 0;
    for (let i = 1; i <= LINES; i++) {
      last = await drawLine(page, i);
      if (i < LINES) await sleep(2000);
    }
    const final = await entityCount(page);
    const waitMs = Math.max(0, waitS * 1000 - (Date.now() - last));
    await sleep(waitMs);
    const killedAfter = Math.round((Date.now() - last) / 100) / 10;
    const pids = await b.kill();
    b = await launchCrashBrowser({ profileDir });
    page = await b.page();
    await openApp(page, baseUrl);
    const got = await offeredCount(page);
    const recovered = Math.max(0, got.objects - base);
    return { size, waitS, killedAfterS: killedAfter, pidsKilled: pids.length, linesDrawn: LINES, linesRecovered: Math.min(LINES, recovered), baseObjects: base, finalObjects: final, offered: got.offered, offeredObjects: got.objects, rows: got.rows };
  } finally {
    await b.close().catch(() => {});
    await safeRmDir(profileDir);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srv = await startStaticAppServer({ distDir: dist });
  const results = [];
  try {
    for (const size of sizes) {
      for (const w of waits) {
        const r = await scenario(srv.baseUrl, size, w).catch((err) => ({ size, waitS: w, error: String(err?.message || err).split('\n')[0] }));
        results.push(r);
        console.log(JSON.stringify(r));
      }
    }
  } finally {
    await srv.close();
  }
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2));
}
