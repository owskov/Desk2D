#!/usr/bin/env node
/**
 * Suite 09: Cross-Platform WebKit Platform-Contract E2E (macOS WKWebView & Linux WebKitGTK proxy).
 *
 * Desk2D's core 2D CAD engine is OS-independent TypeScript, verified exhaustively by Vitest and
 * Test Lab Suites 01-08 on Chromium/Edge. On macOS and Linux, however, the native Tauri desktop
 * builds render the exact same frontend inside WebKit (WKWebView / WebKitGTK).
 *
 * This fast, focused platform-contract suite exercises the ~5% OS/WebView boundary inside
 * Playwright's real WebKit engine against the clean v1 production `dist/` with production `_headers` CSP:
 *   1. Clean boot, Canvas 2D paint, 0 console/page errors, 0 CSP violations, 0 third-party requests
 *   2. Binary .dwg import via GNU LibreDWG WASM + ASCII .dxf import under strict CSP
 *   3. Interactive drawing + background blob: Web Worker (2D Sheet Nesting / NEST)
 *   4. Browser exports (.f2d JSON, .dxf ASCII, .pdf Vector PDF 1.4) produce valid non-empty files
 *   5. Native Tauri IPC contract: `save_exported_file` (replaces unreliable WebKit blob downloads)
 *      and macOS Finder `desk2d:pending-open-files` (`RunEvent::Opened`) live file opening
 *   6. Cross-platform input: Meta/Cmd & Ctrl shortcuts, wheel zoom, and clipboard safety
 *
 * Usage:
 *   node test-lab/e2e/09-webkit-platform-e2e.mjs [--engine webkit|chromium] [--dist dist]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright-core';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  startBlankDrawing,
  submitCli,
  waitForDesk2dReady,
} from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function getArg(args, flag, fallback = '') {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return String(args[idx + 1] || '').trim();
}

async function readDownloadBuffer(download) {
  const stream = await download.createReadStream();
  assert.ok(stream, 'Expected readable download stream');
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readEntityCountFromStatus(page) {
  const txt = (await page.locator('[data-testid="status-sel-badge"]').textContent()) || '';
  const m = txt.match(/(\d+)\s*obj/i);
  return m ? Number(m[1]) : -1;
}

async function launchEngine(engine) {
  if (engine === 'chromium') {
    return launchEdgeBrowser({ headless: true });
  }
  return webkit.launch({ headless: true });
}

async function runSuite() {
  const args = process.argv.slice(2);
  const engine = (getArg(args, '--engine', 'webkit') || 'webkit').toLowerCase();
  const distArg = getArg(args, '--dist', 'dist');
  const distDir = path.resolve(REPO_ROOT, distArg);

  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Built frontend not found at ${path.join(distDir, 'index.html')}. Run 'npm run build' first.`);
  }

  const dwgFixture = path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'dwg', 'r2018-ac1032-sample.dwg');
  const dxfFixture = path.join(REPO_ROOT, 'test-lab', 'corpus', 'public', 'dxf', 'r2000-ac1015-apartment.dxf');
  assert.ok(fs.existsSync(dwgFixture), `Missing public DWG fixture: ${dwgFixture}`);
  assert.ok(fs.existsSync(dxfFixture), `Missing public DXF fixture: ${dxfFixture}`);

  const startedAt = Date.now();
  const results = [];
  const server = await startStaticAppServer({ distDir, enforceHeaders: true });
  let browser = null;

  try {
    browser = await launchEngine(engine);

    // ── Context 1: Pure browser WebKit contract (boot, WASM DWG, DXF, Canvas, Worker NEST, exports, input)
    const context = await browser.newContext({
      viewport: { width: 1366, height: 860 },
      acceptDownloads: true,
    });
    // Desk2D renders with Canvas 2D only. A WebGL context the app never uses can still be dropped by
    // the GPU stack (GPU-less macOS Intel VMs), and WebKit then logs "WebGL: context lost.". Record
    // every WebGL context request so the cause shows on every runner, not only where the GPU drops it.
    await context.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      const requests = [];
      Object.defineProperty(window, '__desk2dWebglContextRequests', { value: requests });
      HTMLCanvasElement.prototype.getContext = function getContext(type, ...rest) {
        if (/webgl/i.test(String(type))) requests.push(String(type));
        return original.call(this, type, ...rest);
      };
    });
    const page = await context.newPage();
    const guards = await attachDesk2dPageGuards(page, { nativeDialogPolicy: { default: 'accept' } });

    const runCheck = async (id, label, fn) => {
      const t0 = Date.now();
      const detail = await fn();
      const ms = Date.now() - t0;
      results.push({ id, label, status: 'PASS', ms, detail: detail || 'ok' });
      console.log(`  [PASS] ${id} ${label} (${ms}ms)${detail ? ` — ${detail}` : ''}`);
    };

    await runCheck('P1', `Clean ${engine} boot, Canvas 2D paint & strict CSP`, async () => {
      await page.goto(server.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await waitForDesk2dReady(page, { requireTestHooks: false, timeoutMs: 25000 });

      // New users start on a blank sheet, so pick the sample floor plan in Quick setup (one click) to have something to paint.
      assert.equal(await readEntityCountFromStatus(page), 0, 'A first start must open a blank sheet');
      const setup = page.locator('.quick-setup');
      await setup.getByTestId('welcome-template-floorplan').click();
      await setup.waitFor({ state: 'detached', timeout: 10000 });
      await page.waitForFunction(
        () => /[1-9]\d*\s*obj/i.test(document.querySelector('[data-testid="status-sel-badge"]')?.textContent || ''),
        null,
        { timeout: 15000 },
      );

      // Wait until the sample drawing renders non-background pixels on the 2D canvas
      const distinctColors = await page.waitForFunction(() => {
        const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
        if (!canvas || !(canvas instanceof HTMLCanvasElement)) return 0;
        if (canvas.width <= 100 || canvas.height <= 100) return 0;
        const ctx = canvas.getContext('2d');
        if (!ctx) return 0;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const seen = new Set();
        for (let i = 0; i < data.length; i += 4 * 17) {
          if (data[i + 3] === 0) continue;
          seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
          if (seen.size >= 4) return seen.size;
        }
        return 0;
      }, { timeout: 15000 }).then((h) => h.jsonValue());

      const count = await readEntityCountFromStatus(page);
      assert.ok(count > 0, `Expected sample drawing entities > 0, got ${count}`);
      assert.ok(distinctColors >= 4, `Expected painted non-background canvas pixels, got ${distinctColors} distinct colors`);
      return `sample=${count} obj, paintedColors>=${distinctColors}`;
    });

    await runCheck('P2', 'Binary .dwg (GNU LibreDWG WASM) & .dxf import under strict CSP', async () => {
      // On Windows, WebKit can create a File with a name but no readable backing store from a path.
      // Supply the same public fixture bytes directly so both engines exercise the actual parser.
      const upload = (file, mimeType) => page.setInputFiles('[data-testid="file-open-input"]', {
        name: path.basename(file), mimeType, buffer: fs.readFileSync(file),
      });
      await upload(dwgFixture, 'application/octet-stream');
      await page.waitForFunction(
        () => {
          const hasName = /r2018-ac1032-sample/i.test(document.body.textContent || '');
          const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
          const m = txt.match(/(\d+)\s*obj/i);
          return hasName && Boolean(m && Number(m[1]) >= 150);
        },
        { timeout: 30000 },
      );
      const dwgCount = await readEntityCountFromStatus(page);
      assert.ok(dwgCount >= 150, `Expected imported binary DWG to have >= 150 entities, got ${dwgCount}`);

      await upload(dxfFixture, 'application/dxf');
      await page.waitForFunction(
        () => {
          const hasName = /r2000-ac1015-apartment/i.test(document.body.textContent || '');
          const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
          const m = txt.match(/(\d+)\s*obj/i);
          return hasName && Boolean(m && Number(m[1]) > 0 && Number(m[1]) !== 205);
        },
        { timeout: 20000 },
      );
      const dxfCount = await readEntityCountFromStatus(page);
      assert.ok(dxfCount > 0, `Expected imported DXF to have > 0 entities, got ${dxfCount}`);
      return `DWG=${dwgCount} obj, DXF=${dxfCount} obj`;
    });

    await runCheck('P3', 'Canvas 2D draw + 2D Nesting Web Worker (blob: worker under CSP)', async () => {
      await startBlankDrawing(page, { requireTestHooks: false, timeoutMs: 12000 });
      await submitCli(page, 'REC');
      await submitCli(page, '0,0');
      await submitCli(page, '120,80');
      await page.waitForFunction(() => {
        const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
        const m = txt.match(/(\d+)\s*obj/i);
        return Boolean(m && Number(m[1]) >= 1);
      }, { timeout: 10000 });

      const beforeCount = await readEntityCountFromStatus(page);
      await submitCli(page, 'NEST');
      await page.waitForSelector('[data-testid="nest-apply-btn"]', { timeout: 10000 });
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="nest-apply-btn"]');
        return Boolean(btn && !btn.disabled && /Apply \d+ Part/i.test(btn.textContent || ''));
      }, { timeout: 20000 });
      await page.click('[data-testid="nest-apply-btn"]');

      // Nesting commits generated sheet geometry back into the drawing and closes modal
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="nest-apply-btn"]'),
        { timeout: 15000 },
      );
      // Focus canvas & clear any post-nest auto-selection so status-sel-badge shows total entity count ("N obj")
      await page.locator('[data-testid="cad-scene-canvas"]').first().click({ position: { x: 10, y: 10 } });
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        (prev) => {
          const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
          const m = txt.match(/(\d+)\s*obj/i);
          return Boolean(m && Number(m[1]) > prev);
        },
        beforeCount,
        { timeout: 10000 },
      );
      const afterCount = await readEntityCountFromStatus(page);
      return `entities ${beforeCount} -> ${afterCount}`;
    });

    await runCheck('P4', 'File exports (.dxf, .f2d, vector .pdf) produce valid payloads', async () => {
      await submitCli(page, 'DXFOUT');
      const nestDialog = page.getByTestId('confirm-dialog');
      await nestDialog.waitFor({ state: 'visible', timeout: 10000 });
      const sheetsBtn = page.getByTestId('confirm-dialog-confirm');
      const wholeBtn = page.getByTestId('confirm-dialog-secondary');
      await sheetsBtn.waitFor({ state: 'visible', timeout: 5000 });
      await wholeBtn.waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await sheetsBtn.innerText(), /Sheets only \(recommended\)/i, 'Expected "Sheets only (recommended)" option after NEST');
      assert.match(await wholeBtn.innerText(), /Whole drawing/i, 'Expected "Whole drawing" option after NEST');
      const [dxfDl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        sheetsBtn.click(),
      ]);
      assert.match(dxfDl.suggestedFilename(), /_sheets\.dxf$/i, `Expected *_sheets.dxf, got ${dxfDl.suggestedFilename()}`);
      const dxfBuf = await readDownloadBuffer(dxfDl);
      const dxfStr = dxfBuf.toString('utf8');
      assert.ok(dxfBuf.length > 200 && dxfStr.includes('SECTION') && dxfStr.includes('EOF'), 'Invalid DXF export');
      // Verify the sheets-only DXF holds only the 1 packed part on the sheet (not the original at (0,0) next to it).
      const dxfLines = dxfStr.split(/\r?\n/);
      const pairs = [];
      for (let i = 0; i + 1 < dxfLines.length; i += 2) pairs.push([dxfLines[i].trim(), dxfLines[i + 1].trim()]);
      const entStart = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
      assert.ok(entStart >= 0, 'DXF ENTITIES section missing');
      const dxfEntities = [];
      let cur = null;
      for (let i = entStart + 1; i < pairs.length; i++) {
        const [c, v] = pairs[i];
        if (c === '0') {
          if (cur) dxfEntities.push(cur);
          if (v === 'ENDSEC') { cur = null; break; }
          cur = { type: v, xs: [], ys: [] };
        } else if (cur && c === '10') cur.xs.push(Number(v));
        else if (cur && c === '20') cur.ys.push(Number(v));
      }
      if (cur) dxfEntities.push(cur);
      const lwPolys = dxfEntities.filter((e) => e.type === 'LWPOLYLINE');
      assert.strictEqual(lwPolys.length, 1, `Expected 1 packed LWPOLYLINE in sheets-only DXF (original excluded), got ${lwPolys.length}`);
      const { xs, ys } = lwPolys[0];
      assert.ok(xs.length >= 4 && ys.length >= 4, `Expected >=4 polyline vertices in packed part, got ${xs.length}`);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const spanA = Math.min(maxX - minX, maxY - minY);
      const spanB = Math.max(maxX - minX, maxY - minY);
      assert.ok(Math.abs(spanA - 80) < 0.1 && Math.abs(spanB - 120) < 0.1, `Expected 120x80 packed part, got ${spanB.toFixed(2)}x${spanA.toFixed(2)}`);
      assert.ok(minX > 0 && minY > 0, `Expected packed part inset on sheet (original at 0,0 excluded), got min=(${minX.toFixed(2)},${minY.toFixed(2)})`);

      // Explicitly exercise download-only browsers even on Chromium with the file picker API.
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const [f2dDl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        submitCli(page, 'SAVE'),
      ]);
      const f2dBuf = await readDownloadBuffer(f2dDl);
      assert.ok(f2dBuf.length > 50, `Expected non-empty SAVE download, got ${f2dBuf.length} bytes`);

      await submitCli(page, 'PLOT');
      const pdfBtn = page.getByRole('button', { name: /Download (Vector|Tiled) PDF/i }).first();
      await pdfBtn.waitFor({ state: 'visible', timeout: 10000 });
      const [pdfDl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        pdfBtn.click(),
      ]);
      const pdfBuf = await readDownloadBuffer(pdfDl);
      assert.ok(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-', 'Invalid PDF magic header');

      return `DXF=${dxfBuf.length}B, SAVE=${f2dBuf.length}B, PDF=${pdfBuf.length}B`;
    });

    await runCheck('P5', 'Cross-platform input: wheel zoom, Meta modifier & Meta+Z undo', async () => {
      const canvas = page.locator('[data-testid="cad-scene-canvas"]').first();
      const box = await canvas.boundingBox();
      assert.ok(box && box.width > 100 && box.height > 100, 'Canvas bounding box missing');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -120);
      await page.mouse.wheel(0, 120);

      // Make a known undoable edit, verify count increases, then undo with Meta+Z and assert restoration
      const beforeEdit = await readEntityCountFromStatus(page);
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '300,300');
      await submitCli(page, '25');
      await page.waitForFunction(
        (prev) => {
          const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
          const m = txt.match(/(\d+)\s*obj/i);
          return Boolean(m && Number(m[1]) === prev + 1);
        },
        beforeEdit,
        { timeout: 10000 },
      );

      // Focus canvas, verify Meta/Cmd modifier press/release, then press Meta+Z and assert count returns to beforeEdit
      await canvas.click({ position: { x: 10, y: 10 } });
      await page.keyboard.down('Meta');
      await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 12);
      await page.keyboard.up('Meta');
      await page.keyboard.press('Meta+z');
      await page.waitForFunction(
        (expected) => {
          const txt = document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '';
          const m = txt.match(/(\d+)\s*obj/i);
          return Boolean(m && Number(m[1]) === expected);
        },
        beforeEdit,
        { timeout: 10000 },
      );
      return `wheel + Meta modifier + Meta+Z undo (${beforeEdit} -> ${beforeEdit + 1} -> ${beforeEdit} obj)`;
    });

    const csp1 = await guards.collectCspViolations();
    const webglRequests = await page.evaluate(() => window.__desk2dWebglContextRequests || []);
    assert.deepEqual(webglRequests, [], `WebGL contexts requested by the app: ${webglRequests.join(', ')}`);
    assert.equal(guards.telemetry.consoleErrors.length, 0, `Console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
    assert.equal(guards.telemetry.pageErrors.length, 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    assert.equal(csp1.length, 0, `CSP violations: ${JSON.stringify(csp1)}`);
    assert.equal(guards.telemetry.thirdPartyRequests.length, 0, `Third-party requests: ${JSON.stringify(guards.telemetry.thirdPartyRequests)}`);
    await context.close();

    // ── Context 2: Simulated Tauri desktop shell (WKWebView / WebKitGTK IPC contract)
    const tauriCtx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const tauriPage = await tauriCtx.newPage();
    const tauriGuards = await attachDesk2dPageGuards(tauriPage, { nativeDialogPolicy: { default: 'accept' } });

    const sampleDxfBytes = Array.from(
      Buffer.from(
        '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n100\n21\n50\n0\nENDSEC\n0\nEOF\n',
        'utf8',
      ),
    );

    await tauriPage.addInitScript((dxfBytes) => {
      // This simulated desktop runs under the offline web CSP. Keep the 4s startup
      // updater out of this save test. Suite 08 app_updates covers the shipped default.
      localStorage.setItem('desk2d_app_update_mode_v2', 'off');
      window.__DESK2D_TAURI_SAVES__ = [];
      window.__DESK2D_PENDING_QUEUE__ = [];
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          if (cmd === 'save_exported_file') {
            window.__DESK2D_TAURI_SAVES__.push(args);
            if (window.deferSave) {
              return new Promise((resolve, reject) => {
                window.finishSave = (result) => {
                  delete window.finishSave;
                  if (result.error) reject(new Error(result.error));
                  else resolve(result);
                };
              });
            }
            return {
              saved: true,
              cancelled: false,
              path: `exports/${args?.filename || 'out.dxf'}`,
              bytesWritten: typeof args?.dataBase64 === 'string' ? args.dataBase64.length : 0,
            };
          }
          if (cmd === 'take_pending_open_files') {
            const q = window.__DESK2D_PENDING_QUEUE__.slice();
            window.__DESK2D_PENDING_QUEUE__.length = 0;
            return q;
          }
          if (cmd === 'get_file_association_status') {
            return { supported: false, platform: 'macos', items: [] };
          }
          if (cmd === 'get_updater_capabilities') {
            return {
              configured: false,
              inAppSupported: false,
              platform: 'macos',
              arch: 'aarch64',
              bundleKind: 'macos',
              currentVersion: '1.0.0-beta.7',
              runningInstanceCount: 1,
              sameSessionInstanceCount: 1,
              otherSessionInstanceCount: 0,
              instanceProbeFailed: false,
              otherInstancesRunning: false,
            };
          }
          return null;
        },
      };
      window.__DESK2D_QUEUE_FINDER_OPEN__ = () => {
        window.__DESK2D_PENDING_QUEUE__.push({ name: 'finder-opened-test.dxf', bytes: dxfBytes });
        window.dispatchEvent(new Event('desk2d:pending-open-files'));
      };
    }, sampleDxfBytes);

    await runCheck('P6', 'Frontend Tauri IPC contract: save_exported_file & pending-open-files drain', async () => {
      await tauriPage.goto(server.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await waitForDesk2dReady(tauriPage, { requireTestHooks: false, timeoutMs: 25000 });

      // 1) DXFOUT inside Tauri MUST invoke save_exported_file with base64 DXF payload
      await submitCli(tauriPage, 'DXFOUT');
      await tauriPage.waitForFunction(
        () => Array.isArray(window.__DESK2D_TAURI_SAVES__) && window.__DESK2D_TAURI_SAVES__.length > 0,
        { timeout: 10000 },
      );
      const saveCall = await tauriPage.evaluate(() => window.__DESK2D_TAURI_SAVES__[0]);
      assert.ok(saveCall && /\.dxf$/i.test(saveCall.filename), `Expected .dxf filename, got ${saveCall?.filename}`);
      const decodedDxf = Buffer.from(saveCall.dataBase64, 'base64').toString('utf8');
      assert.ok(decodedDxf.includes('SECTION') && decodedDxf.includes('EOF'), 'Decoded Tauri save payload is not valid DXF');

      // 2) Live macOS Finder open-while-running event MUST drain take_pending_open_files & open drawing
      await tauriPage.evaluate(() => window.__DESK2D_QUEUE_FINDER_OPEN__());
      await tauriPage.waitForFunction(
        () => /finder-opened-test/i.test(document.body.textContent || ''),
        { timeout: 15000 },
      );
      const openedCount = await readEntityCountFromStatus(tauriPage);
      assert.equal(openedCount, 1, `Expected 1 LINE from Finder-opened DXF, got ${openedCount}`);
      return `save=${saveCall.filename} (${decodedDxf.length}B), finderOpen=${openedCount} obj`;
    });

    await runCheck('P7', 'Save As and Save Tab wait for the native write and preserve newer edits', async () => {
      const active = tauriPage.locator('.doc-tab.active');
      const rect = async () => {
        for (const input of ['REC', '0,0', '30,20']) await submitCli(tauriPage, input);
      };
      await rect();
      const original = await active.getAttribute('title');
      assert.match(original, /\*/);
      await tauriPage.evaluate(() => { window.deferSave = true; });
      const saveAs = async () => {
        await tauriPage.getByTestId('cli-input').press('Control+Shift+s');
        await tauriPage.getByTestId('save-as-destination-hint').waitFor();
        await tauriPage.getByTestId('save-as-filename-input').fill('Suggested');
        await tauriPage.getByTestId('save-as-fmt-f2d').click();
        await tauriPage.getByTestId('save-as-confirm-btn').click();
        await tauriPage.waitForFunction(() => !!window.finishSave);
        assert.equal(await active.getAttribute('title'), original);
      };
      const finish = async (result, message) => {
        await tauriPage.evaluate(value => window.finishSave(value), result);
        await tauriPage.locator('.cli-log-line').filter({ hasText: message }).last().waitFor({ state: 'attached' });
      };
      await saveAs();
      await finish({ cancelled: true }, 'SAVEAS cancelled');
      assert.equal(await active.getAttribute('title'), original);
      await active.click({ button: 'right' });
      await tauriPage.getByRole('menuitem', { name: /Save Tab|Gem fane/ }).click();
      await tauriPage.waitForFunction(() => !!window.finishSave);
      await finish({ error: 'Test write failure' }, 'Test write failure');
      assert.equal(await active.getAttribute('title'), original);
      await saveAs();
      await rect();
      await finish({ saved: true, path: 'exports/Older.f2d' }, 'Older.f2d');
      assert.equal(await active.getAttribute('title'), original);
      await saveAs();
      await finish({ saved: true, path: 'exports/Confirmed.f2d' }, 'Confirmed.f2d');
      const title = await active.getAttribute('title');
      assert.match(title, /^Confirmed\.f2d/);
      assert.doesNotMatch(title, /\*/);
    });

    await runCheck('P8', 'Save & Close uses the inactive target and keeps newer edits open', async () => {
      const tabs = tauriPage.locator('.doc-tab');
      const target = tauriPage.locator('.doc-tab[title^="Confirmed.f2d"]');
      const draw = async () => {
        for (const input of ['REC', '1,1', '12,21']) await submitCli(tauriPage, input);
      };
      await draw();
      await startBlankDrawing(tauriPage, { requireTestHooks: false });
      await draw();
      const active = tauriPage.locator('.doc-tab.active');
      const other = await active.getAttribute('title');
      const count = await tabs.count();
      const close = async () => {
        await target.locator('.doc-tab-close').click();
        await tauriPage.getByTestId('confirm-dialog-secondary').click();
        await tauriPage.waitForFunction(() => !!window.finishSave);
        const request = await tauriPage.evaluate(() => window.__DESK2D_TAURI_SAVES__.at(-1));
        assert.equal(request.filename, 'Confirmed.f2d');
        assert.ok(request.directKey && request.directKey === request.rememberKey, 'Repeat save lost its destination');
        assert.ok(JSON.parse(Buffer.from(request.dataBase64, 'base64').toString('utf8')));
      };
      const finish = async () => {
        await tauriPage.evaluate(() => window.finishSave({ saved: true, path: 'exports/Confirmed.f2d' }));
        await tauriPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      };
      await close();
      await target.click();
      await draw();
      await finish();
      assert.equal(await tabs.count(), count);
      assert.match(await target.getAttribute('title'), /\*/);
      await tabs.last().click();
      await close();
      await finish();
      await target.waitFor({ state: 'detached' });
      assert.equal(await tabs.count(), count - 1);
      assert.equal(await active.getAttribute('title'), other);
    });

    await runCheck('P9', 'DWG 2018 copy refuses invalid conversion and leaves the drawing open', async () => {
      const current = tauriPage.locator('.doc-tab.active');
      const title = await current.getAttribute('title');
      const count = await tauriPage.evaluate(() => {
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Windows NT 10.0' });
        const invoke = window.__TAURI_INTERNALS__.invoke;
        window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
          if (cmd === 'convert_dwg_2018') {
            window.dwgInput = args.dxf;
            return new ArrayBuffer(256);
          }
          return invoke(cmd, args);
        };
        return window.__DESK2D_TAURI_SAVES__.length;
      });
      await tauriPage.getByTestId('cli-input').press('Control+Shift+s');
      await tauriPage.getByTestId('save-as-fmt-dwg').click();
      await tauriPage.getByTestId('save-as-dialog').getByRole('checkbox', { name: /2018/ }).check();
      await tauriPage.getByTestId('save-as-confirm-btn').click();
      await tauriPage.getByTestId('save-as-error').waitFor();
      assert.match(await tauriPage.getByTestId('save-as-error').innerText(), /DWG 2018/);
      assert.match(await tauriPage.evaluate(() => window.dwgInput), /ENTITIES[\s\S]+EOF\s*$/);
      assert.equal(await tauriPage.evaluate(() => window.__DESK2D_TAURI_SAVES__.length), count);
      assert.equal(await current.getAttribute('title'), title);
      await tauriPage.keyboard.press('Escape');
      return 'No fallback file written or tab renamed';
    });

    const csp2 = await tauriGuards.collectCspViolations();
    assert.equal(tauriGuards.telemetry.consoleErrors.length, 0, `Tauri-ctx console errors: ${tauriGuards.telemetry.consoleErrors.join(' | ')}`);
    assert.equal(tauriGuards.telemetry.pageErrors.length, 0, `Tauri-ctx page errors: ${tauriGuards.telemetry.pageErrors.join(' | ')}`);
    assert.equal(csp2.length, 0, `Tauri-ctx CSP violations: ${JSON.stringify(csp2)}`);
    await tauriCtx.close();

    const totalMs = Date.now() - startedAt;
    console.log(`\n✔ Suite 09 (${engine} platform contract): ${results.length}/${results.length} passed in ${totalMs}ms`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

runSuite().catch((err) => {
  console.error('\n✖ Suite 09 (WebKit platform contract) FAILED:', err?.stack || err);
  process.exit(1);
});
