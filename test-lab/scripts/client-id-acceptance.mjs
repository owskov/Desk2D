/**
 * Acceptance test for the one-line client ID (Feedback dialog): an old cached browser build and an updated
 * installation with the SAME version number must give different lines that show the code actually running
 * and the active features.
 *
 *   node test-lab/scripts/client-id-acceptance.mjs [--a <git ref>] [--b <git ref>] [--out <dir>]
 *
 * Defaults: --a HEAD~1 (the "old" build), --b HEAD (the "new" build). Both refs must have the same
 * package.json version and contain the client ID feature.
 *
 * 1. Builds each ref from `git archive` (exact committed files) as a production browser build
 *    (VITE_ENABLE_AI=false, VITE_ENABLE_MCP=false, VITE_TEST_HOOKS=false) into test-lab/.builds/client-id/<sha>/,
 *    with DESK2D_BUILD_COMMIT=<sha> because an archive has no .git. Fails if a bundle contains test hooks.
 * 2. Web: serves build A at http://desk2d.test:<port>/ (host mapped to 127.0.0.1 and treated as a secure origin
 *    so the Service Worker runs exactly as on a web host). Reads the line, then serves build B on the same
 *    origin, lets the browser fetch the new Service Worker, and reads the line again in the still-open old page.
 * 3. Portable: runs the real Portable launcher (desktop/Launch-Desk2D-App.ps1 -ServerOnly, hermetic
 *    LOCALAPPDATA/APPDATA/TEMP, file-association registry calls stubbed) on build B with Preview on.
 * 4. Web after reload: the old page is closed; a new page runs build B.
 *
 * All lines and screenshots are written to the --out folder (default test-lab/runs/client-id-acceptance-<time>/).
 * Nothing is sent: /api/feedback is blocked.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachDesk2dPageGuards, buildIsolatedWindowsEnv, launchEdgeBrowser, waitForDesk2dReady } from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { CLIENT_LINE_RE } from '../e2e/feedback-client-id.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const refA = arg('--a', 'HEAD~1');
const refB = arg('--b', 'HEAD');
const OUT = path.resolve(arg('--out', path.join(REPO_ROOT, 'test-lab', 'runs', `client-id-acceptance-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
const WEB_HOST = 'desk2d.test';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function git(args, opts = {}) {
  const res = spawnSync('git', args, { cwd: REPO_ROOT, encoding: opts.encoding ?? 'utf8', maxBuffer: 1 << 30 });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout;
}

function buildRef(ref) {
  const sha = git(['rev-parse', `${ref}^{commit}`]).trim();
  const version = JSON.parse(git(['show', `${sha}:package.json`])).version;
  const root = path.join(REPO_ROOT, 'test-lab', '.builds', 'client-id', sha.slice(0, 12));
  const src = path.join(root, 'src');
  const dist = path.join(root, 'dist');
  if (fs.existsSync(path.join(dist, 'index.html')) && fs.existsSync(path.join(root, 'built.json'))) {
    return { ref, sha, version, dist };
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(src, { recursive: true });
  const tar = path.join(root, 'source.tar');
  git(['archive', '--format=tar', '-o', tar, sha]);
  // Relative paths: GNU tar would read "C:" in an absolute Windows path as a remote host.
  const untar = spawnSync('tar', ['-xf', 'source.tar', '-C', 'src'], { cwd: root, encoding: 'utf8' });
  assert(untar.status === 0, `tar failed: ${untar.stderr}`);
  fs.rmSync(tar);
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(src, 'node_modules'), 'junction');
  const env = {
    ...process.env,
    DESK2D_BUILD_COMMIT: sha,
    VITE_ENABLE_AI: 'false',
    VITE_ENABLE_MCP: 'false',
    VITE_TEST_HOOKS: 'false',
  };
  delete env.VITE_MUTANT_HARNESS;
  for (const [cmd, args] of [
    [process.execPath, ['scripts/copy-wasm.mjs']],
    [process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir']],
  ]) {
    const res = spawnSync(cmd, args, { cwd: src, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    assert(res.status === 0, `Build of ${ref} failed:\n${res.stdout.slice(-2000)}\n${res.stderr.slice(-2000)}`);
  }
  fs.writeFileSync(path.join(root, 'built.json'), JSON.stringify({ ref, sha, version }, null, 2));
  return { ref, sha, version, dist };
}

function assertProductionBundle(build) {
  const assets = path.join(build.dist, 'assets');
  for (const f of fs.readdirSync(assets).filter((n) => n.endsWith('.js'))) {
    const js = fs.readFileSync(path.join(assets, f), 'utf8');
    assert(!js.includes('__DESK2D_TEST__'), `${build.ref}: test hooks found in ${f}`);
  }
  const sw = fs.readFileSync(path.join(build.dist, 'sw.js'), 'utf8');
  assert(sw.includes(`const BUILD_ID = '${build.sha.slice(0, 12)}'`), `${build.ref}: sw.js is not stamped with ${build.sha.slice(0, 12)}`);
}

async function readClientLine(page, shot) {
  await page.getByTestId('ribbon-feedback').click();
  await page.getByTestId('feedback-client-id').waitFor({ timeout: 5000 });
  // The line is final once the dialog's local Service Worker / launcher questions have been answered.
  await page.locator('[data-testid="feedback-client-id"][data-state="ready"]').waitFor({ timeout: 8000 });
  const line = (await page.getByTestId('feedback-client-line').innerText()).trim();
  const stale = await page.getByTestId('feedback-client-stale').isVisible().catch(() => false);
  const staleText = stale ? (await page.getByTestId('feedback-client-stale').innerText()).trim() : '';
  if (shot) {
    await page.getByTestId('feedback-client-id').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, `${shot}.png`) });
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
  assert(CLIENT_LINE_RE.test(line), `Unexpected client line: ${line}`);
  return { line, stale, staleText };
}

/** Poll the page's Service Worker registration (waitForFunction cannot await an async predicate). */
async function waitForSw(page, want, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let seen = null;
  while (Date.now() < deadline) {
    seen = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return { controller: Boolean(navigator.serviceWorker.controller), waiting: Boolean(reg?.waiting), installing: Boolean(reg?.installing) };
    });
    if (want(seen)) return seen;
    await page.waitForTimeout(250);
  }
  throw new Error(`Service Worker did not reach the expected state: ${JSON.stringify(seen)}`);
}

async function openApp(context, url) {
  const page = await context.newPage();
  // No launcher mock: the Portable channel must come from the real launcher's answer.
  const guards = await attachDesk2dPageGuards(page, { mockHostFileAssocEndpoints: false });
  await page.route('**/api/feedback**', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false}' }));
  await page.goto(url, { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: false });
  return { page, guards };
}

async function startPortableLauncher(distDir) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-client-id-'));
  const dirs = Object.fromEntries(['LocalAppData', 'AppData', 'Tmp'].map((d) => [d, path.join(tmpRoot, d)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const desktopCopy = path.join(tmpRoot, 'desktop');
  fs.cpSync(path.join(REPO_ROOT, 'desktop'), desktopCopy, { recursive: true });
  // Never touch the real file associations (HKCU) from a test.
  fs.writeFileSync(path.join(desktopCopy, 'Register-FileAssociations.ps1'), [
    'function Get-Free2dCadFileAssociationStatus { param($LauncherPath) return @{ supported = $true; stubbed = $true; items = @() } }',
    'function Set-Free2dCadFileAssociations { param($selectedExts, $explicitLauncher, [switch]$OpenWindowsSettingsOnLock) return @{ supported = $true; stubbed = $true; items = @() } }',
    'function Open-Free2dCadWindowsDefaultApps { return $false }',
    '',
  ].join('\n'), 'utf8');
  const env = buildIsolatedWindowsEnv({ LOCALAPPDATA: dirs.LocalAppData, APPDATA: dirs.AppData, TEMP: dirs.Tmp, TMP: dirs.Tmp });
  const child = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-InputFormat', 'None', '-File', path.join(desktopCopy, 'Launch-Desk2D-App.ps1'),
    '-DistDir', distDir, '-PreferredPort', '0', '-ServerOnly', '-IdleTimeoutSeconds', '600',
  ], { cwd: tmpRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr?.on('data', (d) => { err += String(d); });
  const infoPath = path.join(dirs.LocalAppData, 'Desk2D', 'loopback-server.json');
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const info = JSON.parse(fs.readFileSync(infoPath, 'utf8').replace(/^\uFEFF/, ''));
      if (info?.port > 0) {
        return {
          baseUrl: `http://127.0.0.1:${info.port}`,
          stop: async () => {
            child.kill();
            await new Promise((r) => setTimeout(r, 500));
            fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
          },
        };
      }
    } catch {
      // not written yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error(`Portable launcher did not start: ${err.slice(0, 400)}`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const a = buildRef(refA);
  const b = buildRef(refB);
  assert(a.sha !== b.sha, 'The two refs must be different commits');
  assert(a.version === b.version, `Both builds must have the same version (${a.version} vs ${b.version})`);
  assertProductionBundle(a);
  assertProductionBundle(b);
  const idA = a.sha.slice(0, 12);
  const idB = b.sha.slice(0, 12);
  console.log(`Build A ${refA} = ${idA}, build B ${refB} = ${idB}, both v${a.version}`);

  const results = {};
  let srv = await startStaticAppServer({ distDir: a.dist });
  const port = srv.port;
  const webUrl = `http://${WEB_HOST}:${port}/`;
  const browser = await launchEdgeBrowser({
    headless: true,
    extraArgs: [`--host-resolver-rules=MAP ${WEB_HOST} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=http://${WEB_HOST}:${port}`],
  });
  let launcher = null;
  try {
    const webContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const { page: oldPage, guards } = await openApp(webContext, webUrl);
    await oldPage.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 20000 });
    results.webA = await readClientLine(oldPage, '1-web-build-A');

    // Deploy build B on the same origin; the browser fetches the new Service Worker while the old page stays open
    // with the Feedback dialog already open.
    await oldPage.getByTestId('ribbon-feedback').click();
    await oldPage.locator('[data-testid="feedback-client-id"][data-state="ready"]').waitFor({ timeout: 8000 });
    await srv.close();
    srv = await startStaticAppServer({ distDir: b.dist, port });
    await oldPage.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
    });
    await waitForSw(oldPage, (s) => s.waiting);
    // The open dialog must switch to the warning on its own.
    await oldPage.getByTestId('feedback-client-stale').waitFor({ timeout: 10000 });
    results.webAStaleLive = { line: (await oldPage.getByTestId('feedback-client-line').innerText()).trim() };
    await oldPage.screenshot({ path: path.join(OUT, '2a-web-build-A-dialog-open-when-B-arrives.png') });
    await oldPage.keyboard.press('Escape');
    await oldPage.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    results.webAStale = await readClientLine(oldPage, '2-web-build-A-with-B-downloaded');
    assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);

    // The user closes the old window; the next visit runs build B.
    await oldPage.close();
    const { page: newPage } = await openApp(webContext, webUrl);
    await waitForSw(newPage, (s) => s.controller && !s.waiting && !s.installing);
    results.webB = await readClientLine(newPage, '4-web-build-B-after-reload');
    await webContext.close();

    if (process.platform === 'win32') {
      launcher = await startPortableLauncher(b.dist);
      const portableContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      await portableContext.addInitScript(() => {
        try { localStorage.setItem('desk2d_show_preview_features_v1', '1'); } catch { /* ignore */ }
      });
      const { page } = await openApp(portableContext, `${launcher.baseUrl}/`);
      // Only the launcher's own answer on /__file-associations makes the channel "Portable".
      results.portableB = await readClientLine(page, '3-portable-build-B-preview-on');
      await portableContext.close();
    }
  } finally {
    await browser.close();
    await srv.close();
    if (launcher) await launcher.stop();
  }

  const L = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.line]));
  fs.writeFileSync(path.join(OUT, 'lines.json'), JSON.stringify({ a: { ref: refA, sha: a.sha }, b: { ref: refB, sha: b.sha }, version: a.version, results }, null, 2));
  console.log(JSON.stringify(L, null, 2));

  const v = `Desk2D ${a.version} · `;
  assert(L.webA === `${v}build ${idA} · channel Web · profile v1-clean · Preview off · groups ${/groups (\d+\/\d+)/.exec(L.webA)[1]} · SW current`, `Web build A line: ${L.webA}`);
  assert(L.webAStale.startsWith(`${v}build ${idA} · channel Web ·`) && L.webAStale.endsWith(`OLD CODE RUNNING: newer build ${idB} downloaded (SW waiting)`),
    `Old cached page must show build A and the downloaded build B: ${L.webAStale}`);
  assert(results.webAStale.stale && /newer Desk2D build/.test(results.webAStale.staleText), 'The dialog must show the visible "newer build downloaded" warning');
  assert(!results.webA.stale && !results.webB.stale, 'No stale warning when the running code is current');
  assert(L.webB.startsWith(`${v}build ${idB} · channel Web ·`) && L.webB.endsWith('SW current'), `Web after reload must run build B: ${L.webB}`);
  if (L.portableB) {
    assert(L.portableB.startsWith(`${v}build ${idB} · channel Portable · profile v1-clean · Preview on ·`), `Portable build B line: ${L.portableB}`);
    assert(L.portableB !== L.webAStale, 'Old cached browser build and updated Portable installation must differ');
  }
  assert(L.webAStale !== L.webB, 'Old and new browser code with the same version must give different lines');
  assert(L.webAStaleLive === L.webAStale, `A dialog left open must update when build B arrives: ${L.webAStaleLive}`);
  console.log(`PASS client ID acceptance -> ${OUT}`);
}

main().catch((err) => {
  console.error(`FAIL client ID acceptance: ${err.message}`);
  process.exit(1);
});
