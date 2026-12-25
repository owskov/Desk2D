#!/usr/bin/env node
/**
 * gendan-varig-kopi-01: what does writing the recovery copy cost while the user works on a large drawing?
 *
 *   node test-lab/scripts/measure-autosave-cost.mjs [--dist <dist-dir>] [--lines 3900,20000] [--runs 3]
 *
 * Per size: drop a synthetic DXF with that many lines, draw one line, then zoom with the mouse wheel while the
 * recovery copy is written. Reports the longest main-thread task in that window (PerformanceObserver longtask),
 * the slowest and 95th-percentile frame while zooming, and how long until the durable IndexedDB copy holds the edit.
 * 3900 lines stays on the localStorage path (+ durable mirror); 20000 lines takes the large-drawing IndexedDB path.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { launchEdgeBrowser, submitCli, waitForDesk2dReady } from '../harness/browser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
};
const dist = path.resolve(arg('--dist', path.join(__dirname, '..', '.builds', 'dist-v1-test')));
const sizes = arg('--lines', '3900,20000').split(',').map(Number);
const runs = Number(arg('--runs', '3'));

async function measure(browser, baseUrl, lines) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/?notrack=1`, { waitUntil: 'load' });
    await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
    const setup = page.locator('.quick-setup');
    if (await setup.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
      await setup.locator('.quick-actions .btn-secondary').click();
      await setup.waitFor({ state: 'detached', timeout: 5000 });
    }
    const parts = ['0\nSECTION\n2\nENTITIES\n'];
    for (let i = 0; i < lines; i++) parts.push(`0\nLINE\n8\n0\n10\n${i % 400}\n20\n${Math.floor(i / 400) * 7}\n11\n${(i % 400) + 3}\n21\n${Math.floor(i / 400) * 7 + 5}\n`);
    parts.push('0\nENDSEC\n0\nEOF\n');
    await page.evaluate((text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'Cost plate.dxf', { type: 'application/dxf' }));
      const target = document.querySelector('.cad-app');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, parts.join(''));
    await page.waitForFunction((n) => JSON.parse(window.__DESK2D_TEST__?.serializeActiveProject() || '{"document":{"entities":[]}}').document.entities.length >= n, lines, { timeout: 120_000 });
    // Let the copy after opening settle first.
    await page.waitForTimeout(8000);
    await page.evaluate(() => {
      window.__cost = { longtasks: [], frames: [] };
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__cost.longtasks.push(e.duration); }).observe({ type: 'longtask', buffered: false });
    });
    const box = await page.locator('canvas').first().boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await submitCli(page, 'LINE'); await submitCli(page, '0,-20'); await submitCli(page, '50,-30'); await submitCli(page, '');
    await page.keyboard.press('Escape');
    const editAt = await page.evaluate(() => Date.now());
    // Zoom in and out with the wheel for 7 s (across the 1.5 s autosave debounce and the write), timing every frame.
    await page.mouse.move(cx, cy);
    await page.evaluate(() => {
      let last = performance.now();
      const until = last + 7000;
      const tick = (t) => { window.__cost.frames.push(t - last); last = t; if (t < until) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const t0 = Date.now();
    let dir = -1;
    while (Date.now() - t0 < 7000) {
      await page.mouse.wheel(0, dir * 120);
      await page.waitForTimeout(60);
      if ((Date.now() - t0) % 1400 < 70) dir = -dir;
    }
    // When did the durable copy (IndexedDB) of this window hold the edit?
    const durable = await page.evaluate(async (since) => {
      const id = sessionStorage.getItem('free2dcad_instance_id_v1');
      const read = () => new Promise((res) => {
        const r = indexedDB.open('free2dcad_autosave_idb_v1', 1);
        r.onsuccess = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('slots')) { db.close(); res(null); return; }
          const g = db.transaction('slots', 'readonly').objectStore('slots').get(id);
          g.onsuccess = () => { db.close(); res(g.result?.updatedAt ?? null); };
          g.onerror = () => { db.close(); res(null); };
        };
        r.onerror = () => res(null);
      });
      for (let i = 0; i < 100; i++) {
        const at = await read();
        if (at && at >= since) return at - since;
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    }, editAt);
    const cost = await page.evaluate(() => window.__cost);
    const frames = cost.frames.slice(1).sort((a, b) => a - b);
    const p95 = frames[Math.floor(frames.length * 0.95)] ?? 0;
    return {
      lines,
      longestTaskMs: Math.round(Math.max(0, ...cost.longtasks)),
      longTasks: cost.longtasks.length,
      worstFrameMs: Math.round(frames[frames.length - 1] ?? 0),
      p95FrameMs: Math.round(p95),
      durableCopyAfterEditMs: durable,
    };
  } finally {
    await context.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srv = await startStaticAppServer({ distDir: dist });
  const browser = await launchEdgeBrowser({ headless: true });
  try {
    for (const n of sizes) {
      for (let r = 0; r < runs; r++) console.log(JSON.stringify({ run: r + 1, ...(await measure(browser, srv.baseUrl, n)) }));
    }
  } finally {
    await browser.close();
    await srv.close();
  }
}
