/**
 * A real browser crash for recovery tests (gendan-varig-kopi-01): starts its OWN Edge with its own profile folder,
 * connects over the DevTools protocol, and can kill that whole browser process tree at once, like a crash or a
 * power cut of the browser. It only ever stops processes it started itself: by PID, after checking that the
 * process was created after the launch and that its command line names this launch's own profile folder.
 * Never by name, never another browser.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { resolveEdgeExecutable, safeRmDir } from './browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Windows processes whose command line contains `marker`, with parent and creation time (ms). */
function processesWithMarker(marker) {
  if (process.platform !== 'win32') return [];
  const ps = [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    // The marker is a folder name we generated ourselves (letters, digits, dashes): safe inside a -like pattern.
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ` +
      `ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; ppid=$_.ParentProcessId; created=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); cmd=$_.CommandLine } } | ConvertTo-Json -Compress`,
  ];
  const res = spawnSync('powershell.exe', ps, { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const text = (res.stdout || '').trim();
  if (!text) return [];
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Launch our own Edge. Returns { browser, context, page(), kill(), close(), profileDir, pid }.
 * The profile folder is kept across `launchCrashBrowser({ profileDir })` calls so a relaunch sees what the
 * killed browser left on disk.
 */
export async function launchCrashBrowser({ profileDir, headless = true, viewport = { width: 1280, height: 800 } } = {}) {
  const exe = resolveEdgeExecutable();
  if (!exe) throw new Error('Microsoft Edge (msedge.exe) was not found');
  const dir = profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-crash-'));
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.basename(dir);
  if (!/^[A-Za-z0-9_-]+$/.test(marker)) throw new Error(`Profile folder name must be plain: ${marker}`);
  try { fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true }); } catch { /* ignore */ }
  const launchedAt = Date.now() - 2000; // CreationDate has coarse resolution on some systems
  const args = [
    ...(headless ? ['--headless=new'] : []),
    `--user-data-dir=${dir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=msEdgeSessionRestore,Translate',
    `--window-size=${viewport.width},${viewport.height}`,
    'about:blank',
  ];
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: true, detached: false });
  const portFile = path.join(dir, 'DevToolsActivePort');
  const t0 = Date.now();
  while (!fs.existsSync(portFile) || fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim() === '') {
    if (Date.now() - t0 > 30_000) throw new Error('Edge did not open its DevTools port within 30 s');
    await sleep(100);
  }
  const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim());
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  let killed = false;

  /** Our own processes only: created after this launch, command line naming our own profile folder. */
  const ownProcesses = () => processesWithMarker(marker).filter((p) => p.created >= launchedAt && String(p.cmd).includes('--user-data-dir=') && String(p.cmd).includes(marker));

  return {
    browser,
    context,
    profileDir: dir,
    pid: child.pid,
    async page() {
      const pages = context.pages();
      const page = pages.find((p) => p.url() === 'about:blank') ?? pages[0] ?? (await context.newPage());
      await page.setViewportSize(viewport).catch(() => {});
      return page;
    },
    /** Kill the whole browser process tree at once (no pagehide, no unload, no flush). Returns the PIDs stopped. */
    async kill() {
      const own = ownProcesses();
      // msedge.exe as started is a launcher: it starts the real browser process (its child) and exits.
      const root = own.find((p) => p.pid === child.pid) ?? own.find((p) => p.ppid === child.pid);
      if (!root) throw new Error(`Refusing to kill: PID ${child.pid} is not our own Edge (start time / command line did not match)`);
      // /T stops the root and every child it started in one go; only our verified root PID is named.
      spawnSync('taskkill', ['/PID', String(root.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      // A helper that outlived its parent (re-parented) but is still ours: stop it by its own verified PID.
      await sleep(500);
      for (const p of ownProcesses()) spawnSync('taskkill', ['/PID', String(p.pid), '/F'], { stdio: 'ignore', windowsHide: true });
      // Under heavy load Windows can take a while to tear down a large process tree.
      const t = Date.now();
      for (let left = ownProcesses(); left.length > 0; left = ownProcesses()) {
        if (Date.now() - t > 180_000) throw new Error(`Our own Edge processes are still running 180 s after the kill: ${left.map((p) => p.pid).join(', ')}`);
        for (const p of left) spawnSync('taskkill', ['/PID', String(p.pid), '/F'], { stdio: 'ignore', windowsHide: true });
        await sleep(500);
      }
      killed = true;
      await browser.close().catch(() => {});
      return own.map((p) => p.pid);
    },
    /** Normal end of a test: close the browser, kill only if it does not go away. */
    async close({ removeProfile = false } = {}) {
      if (!killed) {
        // connectOverCDP's close() only disconnects: ask the browser itself to quit.
        await browser.newBrowserCDPSession().then((s) => s.send('Browser.close')).catch(() => {});
        await browser.close().catch(() => {});
        const t = Date.now();
        while (ownProcesses().length > 0 && Date.now() - t < 10_000) await sleep(250);
        if (ownProcesses().length > 0) await this.kill().catch(() => {});
      }
      if (removeProfile) await safeRmDir(dir);
    },
  };
}
