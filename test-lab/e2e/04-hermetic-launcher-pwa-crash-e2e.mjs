#!/usr/bin/env node
/**
 * Suite 04 — Hermetic Windows Launcher (`Launch-Desk2D-App.ps1`), True Offline PWA
 * (offline DWG WASM open + export + `/cad/` subpath isolation), Dual-Backend Crash Recovery
 * (`<=4k` localStorage + Web Locks AND `>4k` IndexedDB `rec_idb_*` + `+61s` future heartbeat seed),
 * Edge LNA Check, and Serialized 105k Heavy Stress Perf Verification.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  buildIsolatedWindowsEnv,
  launchEdgeBrowser,
  launchPersistentEdgeContext,
  safeRmDir,
  startBlankDrawing,
  submitCli,
  waitForAutosaveRevision,
  waitForDesk2dReady,
  waitForPaintRevision,
  waitForPageCondition,
} from '../harness/browser.mjs';
import { createIsolatedTempDir } from '../harness/mcpClient.mjs';
import { LabSuiteRunner, LAB_ROOT, REPO_ROOT, assert } from '../harness/runner.mjs';
import { startCanaryTargetServer, startStaticAppServer } from '../harness/staticServer.mjs';
import { PACKS_DIR, verifyPackFixtureHash } from '../fixtures/producer.mjs';
import { pointDistance } from '../oracle/geomInvariants.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');

// A second document must see the exact write before the crash. This is an
// IPC barrier, not a durability claim: recovery is checked after relaunch.
export async function crashAfterHeartbeat(page, origin, instanceId, offset) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin ||
      new URL(page.url()).origin !== origin) throw new Error('Expected the local recovery page');
  const context = page.context();
  const observer = await context.newPage();
  try {
    const url = origin + '/heartbeat-check.html';
    const session = await context.newCDPSession(observer);
    await session.send('Network.setBypassServiceWorker', { bypass: true });
    await observer.route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await observer.goto(url);
    const seed = { origin, instanceId, time: Date.now() + offset, key: 'free2dcad_autosave_live_v3' };
    await page.evaluate(({ origin, instanceId, time, key }) => {
      if (location.origin !== origin) throw new Error('Recovery origin changed');
      const map = JSON.parse(localStorage.getItem(key) || '{}');
      map[instanceId] = time;
      localStorage.setItem(key, JSON.stringify(map));
    }, seed);
    await observer.waitForFunction(({ origin, instanceId, time, key }) => {
      if (location.origin !== origin) throw new Error('Observer origin changed');
      return JSON.parse(localStorage.getItem(key) || '{}')[instanceId] === time;
    }, seed, { timeout: 5000 });
  } finally {
    await observer.close();
  }
  const cdp = await context.newCDPSession(page);
  const crashed = page.waitForEvent('crash', { timeout: 5000 });
  void cdp.send('Page.crash').catch(() => {}); // The target may disappear before acknowledging.
  await crashed;
}

/**
 * Shared Tier 1 storage integrity check (reused directly by `run-mutants.mjs` for M13_AUTOSAVE_CORRUPT!).
 */
export const tier1StorageChecks = {
  async checkLocalStorageAutosaveIntegrity(page, { origin, expectedCircleRadius = 33 }) {
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin ||
        new URL(page.url()).origin !== origin) throw new Error('Expected the local recovery page');
    const ack = await waitForAutosaveRevision(page, 1, 'localStorage', 15000);
    assert(ack.backend === 'localStorage', 'Expected localStorage backend for small drawing');
    const valid = await page.evaluate(({ origin, instanceId, radius }) => {
      if (location.origin !== origin) throw new Error('Recovery origin changed');
      const slot = localStorage.getItem('free2dcad_autosave_inst_' + instanceId);
      if (!slot) return false;
      try {
        const entities = JSON.parse(slot)?.document?.entities;
        return Array.isArray(entities) && entities.length === 1 && entities[0]?.type === 'circle' &&
          Math.abs(entities[0].radius - radius) < 1e-3;
      } catch {
        return false;
      }
    }, { origin, instanceId: ack.instanceId, radius: expectedCircleRadius });
    assert(valid, 'Autosave payload in localStorage is corrupted');
    return ack;
  },
};

export async function runSuite04({ releaseCandidate = false } = {}) {
  const runner = new LabSuiteRunner('04-launcher-pwa-crash-perf', { releaseCandidate });
  console.log('\n=== Suite 04: Hermetic Launcher, True Offline PWA, Dual-Backend Crash Recovery & 105k Perf ===');

  // 4.1 Hermetic `Launch-Desk2D-App.ps1` (Zero Host Mutation!)
  await runner.test('4.1 Hermetic Launch-Desk2D-App.ps1 (-PreferredPort 0, /wasm/, ?openToken replay, CSRF 403, StartMenu no-Desktop)', async () => {
    const tmpRoot = createIsolatedTempDir('desk2d-launcher-hermetic-');
    const localAppData = path.join(tmpRoot, 'LocalAppData');
    const appData = path.join(tmpRoot, 'AppData');
    const tempDir = path.join(tmpRoot, 'Tmp');
    const desktopCopy = path.join(tmpRoot, 'desktop');
    fs.mkdirSync(localAppData, { recursive: true });
    fs.mkdirSync(appData, { recursive: true });
    fs.mkdirSync(tempDir, { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, 'desktop'), desktopCopy, { recursive: true });

    // Stub Register-FileAssociations.ps1 inside TEMP COPY so HKCU is NEVER mutated!
    fs.writeFileSync(
      path.join(desktopCopy, 'Register-FileAssociations.ps1'),
      [
        'function Get-Free2dCadFileAssociationStatus { param($LauncherPath) return @{ supported = $true; stubbed = $true; items = @() } }',
        'function Set-Free2dCadFileAssociations { param($selectedExts, $explicitLauncher, [switch]$OpenWindowsSettingsOnLock) return @{ supported = $true; stubbed = $true; items = @() } }',
        'function Open-Free2dCadWindowsDefaultApps { return $false }',
        '',
      ].join('\n'),
      'utf8',
    );

    const env = buildIsolatedWindowsEnv({ LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: tempDir, TMP: tempDir });
    const sampleF2d = path.join(PACKS_DIR, 'pack-01-golden-lossless', 'lossless-ac1004.f2d');
    const launcherScript = path.join(desktopCopy, 'Launch-Desk2D-App.ps1');

    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-InputFormat',
        'None',
        '-File',
        launcherScript,
        '-DistDir',
        path.join(BUILDS, 'dist-v1'),
        '-PreferredPort',
        '0',
        '-ServerOnly',
      ],
      { cwd: tmpRoot, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let childOut = '';
    let childErr = '';
    child.stdout?.on('data', (d) => { childOut += String(d); });
    child.stderr?.on('data', (d) => { childErr += String(d); });

    try {
      const serverInfoPath = path.join(localAppData, 'Desk2D', 'loopback-server.json');
      const deadline = Date.now() + 20000;
      let info = null;
      while (Date.now() < deadline) {
        if (fs.existsSync(serverInfoPath)) {
          try {
            info = JSON.parse(fs.readFileSync(serverInfoPath, 'utf8').replace(/^\uFEFF/, ''));
            if (info?.port > 0) break;
          } catch {
            // partial write
          }
        }
        if (child.exitCode !== null) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert(
        info && info.port > 0 && info.port !== 42741,
        `Expected OS ephemeral port != 42741 (DEFECT-05), got ${JSON.stringify(info)} (exit=${child.exitCode}, err=${childErr.slice(0, 300)}, out=${childOut.slice(0, 200)})`,
      );
      const base = `http://127.0.0.1:${info.port}`;

      // Verify /__health, security headers (CSP + X-Frame-Options), bad-Host 403, & /wasm/libredwg-web.wasm (\0asm magic!)
      const health = await fetch(`${base}/__health`);
      assert(health.status === 200, `/__health returned ${health.status}`);
      const rootRes = await fetch(`${base}/`);
      assert(rootRes.status === 200, `GET / returned ${rootRes.status}`);
      const launcherCsp = rootRes.headers.get('content-security-policy') || '';
      assert(
        launcherCsp.includes("default-src 'self'") && launcherCsp.includes("frame-ancestors 'none'"),
        `Launcher GET / missing hardened CSP header (got "${launcherCsp}")`,
      );
      assert(
        (rootRes.headers.get('x-frame-options') || '').toUpperCase() === 'DENY',
        `Launcher GET / missing X-Frame-Options: DENY`,
      );
      const badHostStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          { hostname: '127.0.0.1', port: info.port, path: '/__health', method: 'GET', headers: { Host: `evil.example:${info.port}` } },
          (res) => {
            res.resume();
            resolve(res.statusCode || 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      assert(badHostStatus === 403, `Launcher MUST reject non-loopback Host header with 403, got ${badHostStatus}`);

      const wasmRes = await fetch(`${base}/wasm/libredwg-web.wasm`);
      assert(wasmRes.status === 200 && wasmRes.headers.get('content-type')?.includes('application/wasm'), 'Launcher /wasm/libredwg-web.wasm failed');
      const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
      assert(wasmBytes[0] === 0 && wasmBytes[1] === 0x61 && wasmBytes[2] === 0x73 && wasmBytes[3] === 0x6d, 'Invalid WASM magic bytes');

      // Verify CSRF 403 on POST /__file-associations without X-Free2dCad-Action: 1
      const csrfRes = await fetch(`${base}/__file-associations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ extensions: ['.dwg'] }),
      });
      assert(csrfRes.status === 403, `Expected 403 CSRF guard, got ${csrfRes.status}`);

      // Verify one-time open-token file handoff delivery (200 first with X-Free2dCad-Filename, 404 on replay!)
      const openTokensDir = path.join(localAppData, 'Desk2D', 'open-tokens');
      fs.mkdirSync(openTokensDir, { recursive: true });
      const tok = '0123456789abcdef0123456789abcdef';
      fs.writeFileSync(
        path.join(openTokensDir, `app-${tok}.json`),
        JSON.stringify({ name: 'lossless-ac1004.f2d' }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(openTokensDir, `app-${tok}.bin`),
        fs.readFileSync(sampleF2d),
      );
      const firstOpen = await fetch(`${base}/__open_file?token=${tok}`);
      assert(firstOpen.status === 200, `First /__open_file returned ${firstOpen.status}`);
      assert(
        (firstOpen.headers.get('x-free2dcad-filename') || '').includes('lossless-ac1004.f2d'),
        `Missing X-Free2dCad-Filename header`,
      );
      const replayOpen = await fetch(`${base}/__open_file?token=${tok}`);
      assert(replayOpen.status === 404, `Replayed /__open_file should return 404, got ${replayOpen.status}`);

      // Test Install-StartMenu-Shortcuts.ps1 + -Uninstall in isolated APPDATA (NEVER passing -IncludeDesktop!)
      const smScript = path.join(desktopCopy, 'Install-StartMenu-Shortcuts.ps1');
      const inst = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', smScript], { cwd: tmpRoot, env, encoding: 'utf8' });
      assert(inst.status === 0, `Install-StartMenu-Shortcuts failed: ${inst.stderr || inst.stdout}`);
      const smDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Desk2D');
      assert(fs.existsSync(path.join(smDir, 'Desk2D (App).lnk')), 'Expected Desk2D (App).lnk in isolated APPDATA');
      const uninst = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', smScript, '-Uninstall'], { cwd: tmpRoot, env, encoding: 'utf8' });
      assert(uninst.status === 0 && !fs.existsSync(smDir), 'StartMenu -Uninstall did not cleanly remove Desk2D dir');

      return { ephemeralPort: info.port, wasmBytes: wasmBytes.byteLength, openTokenReplayRejected: true };
    } finally {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 250));
      await safeRmDir(tmpRoot);
    }
  });

  // 4.2 True Offline PWA: Never touch DWG online -> go offline -> reload -> draw + export binary DWG & DXF offline + real /cad/ subpath scope isolation!
  await runner.test('4.2 True Offline PWA: lazy DWG WASM & offline reload + /cad/ subpath scope isolation', async () => {
    const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1') });
    const srvSub = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1'), mountPrefix: '/cad' });
    const browser = await launchEdgeBrowser({ headless: true });
    try {
      // Part A: Root `/` true offline PWA + lazy DWG WASM export/reopen + offline DXF export
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, serviceWorkers: 'allow' });
      const page = await context.newPage();
      await attachDesk2dPageGuards(page);
      await page.goto(srv.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: false });

      // Wait for BOTH serviceWorker.ready AND active controller BEFORE touching DWG!
      await waitForPageCondition(page,
        async () => {
          const reg = await navigator.serviceWorker.ready;
          return Boolean(reg.active && navigator.serviceWorker.controller);
        },
        null,
        { timeout: 25000 },
      );

      // Go 100% OFFLINE before first-ever DWG operation!
      await context.setOffline(true);
      await page.reload({ waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: false });
      await startBlankDrawing(page, { requireTestHooks: false });

      // Draw geometry & export binary AC1015 DWG completely offline!
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '50,50');
      await submitCli(page, '20');
      const [dl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        page.click('[data-testid="ribbon-dwg"]'),
      ]);
      const dwgBytes = fs.readFileSync(await dl.path());
      const magic = String.fromCharCode(...dwgBytes.slice(0, 6));
      assert(magic === 'AC1015', `Offline DWG export failed magic check: "${magic}"`);

      // Re-open that binary DWG completely OFFLINE (proving lazy libredwg-web.wasm + chunk work offline!)
      await page.setInputFiles('[data-testid="file-open-input"]', await dl.path());
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="status-sel-badge"]')?.textContent || '').includes('1 obj'),
        null,
        { timeout: 20000 },
      );

      // Export DXF completely offline too!
      const [dxfDl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        submitCli(page, 'DXFOUT'),
      ]);
      const dxfText = fs.readFileSync(await dxfDl.path(), 'utf8');
      assert(dxfText.includes('CIRCLE') && dxfText.includes('EOF'), 'Offline DXFOUT export did not produce valid DXF!');
      await context.close();

      // Part B: Real `/cad/` subpath Service Worker scope isolation in Edge!
      const ctxSub = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
      const pageSub = await ctxSub.newPage();
      await attachDesk2dPageGuards(pageSub);
      await pageSub.goto(srvSub.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(pageSub, { requireTestHooks: false });
      await waitForPageCondition(pageSub,
        async () => {
          const reg = await navigator.serviceWorker.ready;
          return Boolean(reg.active && navigator.serviceWorker.controller);
        },
        null,
        { timeout: 25000 },
      );
      const subMeta = await pageSub.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        const keys = await caches.keys();
        return { scope: reg.scope, cacheKeys: keys };
      });
      assert(
        subMeta.scope === `${srvSub.baseUrl}/`,
        `Subpath SW scope MUST be "${srvSub.baseUrl}/", got "${subMeta.scope}"`,
      );
      assert(
        subMeta.cacheKeys.some((k) => k.startsWith('free2dcad-offline-scope:%2Fcad%2F|')),
        `Expected scope-qualified /cad/ cache key, got ${JSON.stringify(subMeta.cacheKeys)}`,
      );

      // Go offline: `/cad/` MUST reload cleanly, while sibling `/outside-probe` MUST NOT be hijacked by `/cad/` SW!
      await ctxSub.setOffline(true);
      await pageSub.reload({ waitUntil: 'load' });
      await waitForDesk2dReady(pageSub, { requireTestHooks: false });
      const outsidePage = await ctxSub.newPage();
      let outsideHijacked = false;
      try {
        const resp = await outsidePage.goto(`${srvSub.origin}/outside-probe`, { waitUntil: 'domcontentloaded', timeout: 5000 });
        if (resp && resp.status() === 200) outsideHijacked = true;
      } catch {
        // Expected: offline network error because /cad/ SW does NOT intercept sibling paths!
      }
      assert(!outsideHijacked, 'Subpath /cad/ Service Worker hijacked sibling /outside-probe navigation!');
      await ctxSub.close();

      return { offlineDwgBytes: dwgBytes.byteLength, offlineDwgHeader: magic, subpathScope: subMeta.scope };
    } finally {
      await browser.close();
      await srv.close();
      await srvSub.close();
    }
  });

  // 4.3 Dual-Backend Crash Recovery: `<=4k` localStorage + `>4k` heavy-105k IndexedDB + real CDP Page.crash + `+120s` future heartbeat seed
  await runner.test('4.3 Dual-backend crash recovery (localStorage <=4k & IndexedDB heavy-105k) + real CDP Page.crash + future +120s heartbeat seed', async () => {
    const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
    const opened = new Set();
    const launchRecovery = async (profile) => {
      const context = await launchPersistentEdgeContext(profile, {
        headless: true,
        extraArgs: ['--disable-sync', '--disable-features=msEdgeSignIn', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
      });
      opened.add(context);
      context.once('close', () => opened.delete(context));
      return context;
    };
    const profileSmall = createIsolatedTempDir('desk2d-crash-ls-');
    const profileHeavy = createIsolatedTempDir('desk2d-crash-idb-');
    try {
      // A. Small drawing (`localStorage` backend) + REAL `free2dcad_autosave_live_v3` future-dated (+61_000ms) heartbeat + CDP Page.crash!
      {
        const ctx1 = await launchRecovery(profileSmall);
        const p1 = ctx1.pages()[0] || (await ctx1.newPage());
        await attachDesk2dPageGuards(p1);
        await p1.goto(srv.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(p1, { requireTestHooks: true });
        await startBlankDrawing(p1);

        await submitCli(p1, 'CIRCLE');
        await submitCli(p1, '77,88');
        await submitCli(p1, '33');
        const ack = await tier1StorageChecks.checkLocalStorageAutosaveIntegrity(p1, { origin: srv.origin, expectedCircleRadius: 33 });

        // Seed a future-dated (+120_000ms -> safely > +60s even after browser restart) heartbeat under the REAL product key `free2dcad_autosave_live_v3`
        // (instanceAutosave.ts treats >+60s skew as non-live immediately on boot!)
        await crashAfterHeartbeat(p1, srv.baseUrl, ack.instanceId, 120000);
        await ctx1.close();

        // Relaunch on EXACT SAME preserved origin (srv.baseUrl)!
        const ctx2 = await launchRecovery(profileSmall);
        const p2 = ctx2.pages()[0] || (await ctx2.newPage());
        await attachDesk2dPageGuards(p2);
        await p2.goto(srv.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(p2, { requireTestHooks: true });

        // Wait across the 2.5s postGraceTimer window for recovery banner / Restore button!
        const restoreBtn = p2.locator('button:has-text("Restore")').first();
        await restoreBtn.waitFor({ state: 'visible', timeout: 8000 });
        await restoreBtn.click();
        await p2.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 6000 });
        const recDoc = JSON.parse(await p2.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
        assert(
          recDoc.entities[0]?.type === 'circle' &&
            recDoc.entities[0]?.radius === 33 &&
            pointDistance(recDoc.entities[0]?.center, { x: 77, y: 88 }) < 1e-3,
          'Recovered localStorage drawing did not match saved R33 circle at (77,88)',
        );
        await ctx2.close();
      }

      // B. Heavy 105k drawing (`IndexedDB` `rec_idb_*` backend + serialized perf check + exact marker line verification!)
      const heavyPackDir = path.join(PACKS_DIR, 'pack-05-heavy-stress');
      const heavyManifest = verifyPackFixtureHash(heavyPackDir);
      const heavyPath = path.join(heavyPackDir, heavyManifest.fixture.file);
      let heavyLoadMs = 0;
      let heavyZoomMs = 0;
      {
        const ctx1 = await launchRecovery(profileHeavy);
        const p1 = ctx1.pages()[0] || (await ctx1.newPage());
        await attachDesk2dPageGuards(p1);
        await p1.goto(srv.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(p1, { requireTestHooks: true });

        const tLoad0 = Date.now();
        await p1.setInputFiles('[data-testid="file-open-input"]', heavyPath);
        await p1.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 4200, null, { timeout: 20000 });
        heavyLoadMs = Date.now() - tLoad0;

        // Add one marker line to mark dirty -> triggers async IndexedDB heavy autosave!
        await submitCli(p1, 'LINE');
        await submitCli(p1, '0,0');
        await submitCli(p1, '1000,1000');
        await submitCli(p1, '');
        const ackIdb = await waitForAutosaveRevision(p1, 1, 'idb', 20000);
        assert(ackIdb.backend === 'idb', `Expected IndexedDB backend for 4,201-entity drawing, got ${ackIdb.backend}`);

        // Measure Zoom Extents repaint latency on 105,000 expanded leaf entities
        const paintBefore = await p1.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        const tZoom0 = Date.now();
        await submitCli(p1, 'ZOOM');
        await submitCli(p1, 'E');
        await waitForPaintRevision(p1, paintBefore + 1, 0, 15000);
        heavyZoomMs = Date.now() - tZoom0;

        // Age heartbeat past 180s TTL under the REAL key `free2dcad_autosave_live_v3` + real CDP Page.crash!
        await crashAfterHeartbeat(p1, srv.baseUrl, ackIdb.instanceId, -185000);
        await ctx1.close();

        const ctx2 = await launchRecovery(profileHeavy);
        const p2 = ctx2.pages()[0] || (await ctx2.newPage());
        await attachDesk2dPageGuards(p2);
        await p2.goto(srv.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(p2, { requireTestHooks: true });

        const restoreBtn = p2.locator('button:has-text("Restore")').first();
        await restoreBtn.waitFor({ state: 'visible', timeout: 10000 });
        await restoreBtn.click();
        await p2.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 4201, null, { timeout: 20000 });
        const recHeavy = JSON.parse(await p2.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
        const inserts = recHeavy.entities.filter((e) => e.type === 'insert' && e.blockName === 'CELL_25');
        const markerLine = recHeavy.entities.find(
          (e) =>
            e.type === 'line' &&
            ((pointDistance(e.p1, { x: 0, y: 0 }) < 1e-2 && pointDistance(e.p2, { x: 1000, y: 1000 }) < 1e-2) ||
              (pointDistance(e.p2, { x: 0, y: 0 }) < 1e-2 && pointDistance(e.p1, { x: 1000, y: 1000 }) < 1e-2)),
        );
        assert(inserts.length === 4200, `Expected 4200 recovered CELL_25 inserts, got ${inserts.length}`);
        assert(Boolean(markerLine), 'Recovered IndexedDB heavy-105k document missing marker line (0,0)->(1000,1000)!');
        await ctx2.close();
      }

      return { heavyLoadMs, heavyZoomMs, recoveredTopLevelEntities: 4201, expandedLeaves: 105000 };
    } finally {
      await Promise.all([...opened].map((context) => context.close()));
      await srv.close();
      await new Promise((r) => setTimeout(r, 350));
      await safeRmDir(profileSmall);
      await safeRmDir(profileHeavy);
    }
  });

  // 4.4 Edge Local Network Access (LNA) public-origin check (`--ip-address-space-overrides`) on BOTH dist-v1 and dist-v2
  await runner.test('4.4 Edge Local Network Access (LNA) public address-space override check on dist-v1 (blocked) & dist-v2 (loopback CSP)', async () => {
    const srvV1 = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1') });
    const srvV2 = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v2') });
    const canary = await startCanaryTargetServer();
    const browser = await launchEdgeBrowser({
      headless: true,
      extraArgs: [
        `--ip-address-space-overrides=127.0.0.1:${srvV1.port}=public,127.0.0.1:${srvV2.port}=public`,
      ],
    });
    try {
      // A. dist-v1 MUST block loopback probe by CSP with 0 canary hits!
      const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const p1 = await ctx1.newPage();
      const g1 = await attachDesk2dPageGuards(p1);
      await p1.goto(srvV1.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(p1, { requireTestHooks: false });
      const v1Blocked = await p1.evaluate(async (u) => {
        try {
          await fetch(`${u}/health`);
          return false;
        } catch {
          return true;
        }
      }, canary.url);
      assert(v1Blocked && canary.hits.length === 0, 'Public-space dist-v1 page must block loopback probe with 0 hits');
      assert((await g1.collectCspViolations()).length >= 1, 'Expected CSP violation on dist-v1 loopback probe');
      await ctx1.close();

      // B. dist-v2 has loopback connect-src stamped in `_headers`, so CSP MUST NOT fire on loopback probe
      // (even if Chromium LNA itself prompts/blocks public->loopback, CSP itself must have 0 violations!)
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const p2 = await ctx2.newPage();
      const g2 = await attachDesk2dPageGuards(p2);
      await p2.goto(srvV2.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(p2, { requireTestHooks: false });
      const v2Probe = await p2.evaluate(async (u) => {
        try {
          const r = await fetch(`${u}/health`);
          return { reached: r.ok, status: r.status };
        } catch (err) {
          return { reached: false, error: String(err) };
        }
      }, canary.url);
      const v2CspViolations = await g2.collectCspViolations();
      assert(v2CspViolations.length === 0, `dist-v2 loopback fetch triggered unexpected CSP violation: ${JSON.stringify(v2CspViolations)}`);
      await ctx2.close();
      return { v1Blocked: true, v2CspViolations: 0, v2ReachedUnderPublicOverride: v2Probe.reached };
    } finally {
      await browser.close();
      await canary.close();
      await srvV1.close();
      await srvV2.close();
    }
  });

  return runner.writeReport('suite04-launcher-pwa-crash-perf');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rc = process.argv.includes('--release-candidate');
  const { outPath, summary } = await runSuite04({ releaseCandidate: rc });
  console.log(`[Suite 04] ${summary.ok ? 'PASS' : 'FAIL'} (${JSON.stringify(summary.counts)}) -> ${outPath}`);
  process.exit(summary.ok ? 0 : 1);
}
