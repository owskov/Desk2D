import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AgentHostIO } from '../src/libs/agent/types';

export const MAX_WORKSPACE_FILE_BYTES = 32 * 1024 * 1024; // 32 MiB
const MAX_SYMLINK_HOPS = 16;

const WINDOWS_RESERVED_BASENAME_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;
const WINDOWS_SHORTNAME_RE = /~\d+(\.|$)/;

export interface WorkspaceSandboxOptions {
  workspaceRoot: string;
  allowWrite?: boolean;
  allowPngRaster?: boolean;
  dwgWasmDir?: string;
  /** When true, refuse to overwrite existing files atomically via O_EXCL (`flag: 'wx'`) */
  exclusiveWrite?: boolean;
}

function normalizeForComparison(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const normRoot = normalizeForComparison(root);
  const normCand = normalizeForComparison(candidate);
  const rel = path.relative(normRoot, normCand);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../');
}

function assertSafePathSegments(relPath: string, forWrite: boolean): void {
  const segments = relPath.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    // Reject NTFS Alternate Data Streams (`file.cmd:x.svg`, `.git::$INDEX_ALLOCATION`, `CON:x.svg`)
    if (seg.includes(':')) {
      throw new Error(`Access denied: illegal colon (NTFS stream) in path segment "${seg}".`);
    }
    // Reject trailing dot or whitespace (Windows silently strips them, aliasing `.git.` / `.git ` -> `.git`)
    if (seg !== '.' && seg !== '..' && /[. ]$/.test(seg)) {
      throw new Error(`Access denied: path segment "${seg}" must not end with a dot or space.`);
    }
    // Reject Windows reserved device names including `CONIN$`, `CONOUT$`, superscripts (`COM¹`), and trailing-space stems (`con .svg`)
    const baseStem = seg.split('.')[0].trim();
    if (WINDOWS_RESERVED_BASENAME_RE.test(baseStem)) {
      throw new Error(`Access denied: "${seg}" is a reserved Windows device name.`);
    }
    if (forWrite) {
      if (seg.toLowerCase() === '.git') {
        throw new Error('Access denied: writing inside ".git" metadata directory is forbidden.');
      }
      if (WINDOWS_SHORTNAME_RE.test(seg)) {
        throw new Error(`Access denied: Windows 8.3 shortname segment "${seg}" is forbidden on writes.`);
      }
    }
  }
}

function resolveWithSymlinkGuard(realRoot: string, candidate: string, forWrite: boolean, hops = 0): string {
  if (hops > MAX_SYMLINK_HOPS) {
    throw new Error('Access denied: symbolic link resolution exceeded maximum hop limit.');
  }
  if (!isInsideRoot(realRoot, candidate)) {
    throw new Error(`Access denied: path escapes workspace root "${realRoot}".`);
  }
  const rel = path.relative(realRoot, candidate);
  assertSafePathSegments(rel, forWrite);

  // Walk every segment from `realRoot` downwards; whenever ANY live OR dangling symlink/junction is
  // encountered, recursively re-walk the resolved target + remaining segments from `realRoot`!
  // This catches chained/nested dangling junctions (`junc-deep -> junc-out/newsub`) AND in-root junctions to `.git`!
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = realRoot;
  for (let i = 0; i < segments.length; i++) {
    const next = path.join(cur, segments[i]);
    let lst: fs.Stats | null = null;
    try {
      lst = fs.lstatSync(next);
    } catch {
      lst = null;
    }
    if (!lst) {
      const finalPath = path.join(cur, ...segments.slice(i));
      if (!isInsideRoot(realRoot, finalPath)) {
        throw new Error('Access denied: resolved target escapes workspace root.');
      }
      assertSafePathSegments(path.relative(realRoot, finalPath), forWrite);
      return finalPath;
    }
    if (lst.isSymbolicLink()) {
      let resolvedTarget: string;
      try {
        resolvedTarget = fs.realpathSync(next);
      } catch {
        const rawLink = fs.readlinkSync(next);
        resolvedTarget = path.resolve(path.dirname(next), rawLink);
      }
      if (!isInsideRoot(realRoot, resolvedTarget)) {
        throw new Error('Access denied: symbolic link target escapes workspace root.');
      }
      const remaining = segments.slice(i + 1);
      const rebasedCandidate = remaining.length > 0 ? path.join(resolvedTarget, ...remaining) : resolvedTarget;
      return resolveWithSymlinkGuard(realRoot, rebasedCandidate, forWrite, hops + 1);
    }
    cur = next;
  }

  try {
    const finalReal = fs.realpathSync(cur);
    if (!isInsideRoot(realRoot, finalReal)) {
      throw new Error('Access denied: resolved path escapes workspace root.');
    }
    assertSafePathSegments(path.relative(realRoot, finalReal), forWrite);
    return finalReal;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Access denied:')) throw err;
    if (!isInsideRoot(realRoot, cur)) {
      throw new Error('Access denied: resolved path escapes workspace root.');
    }
    assertSafePathSegments(path.relative(realRoot, cur), forWrite);
    return cur;
  }
}

/**
 * Resolve a user-supplied file path strictly inside `workspaceRoot`.
 * Rejects `..` traversal, absolute escapes, drive switches, Windows device names,
 * NTFS ADS colons, 8.3 shortname aliases, trailing dots/spaces, `.git` writes (incl. via junctions),
 * and live, dangling, or chained symlink/junction escapes.
 */
export function resolveSandboxedPath(
  workspaceRoot: string,
  requestedPath: string,
  options?: { forWrite?: boolean },
): string {
  if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
    throw new Error('File path must be a non-empty string.');
  }
  if (requestedPath.includes('\0')) {
    throw new Error('File path contains illegal null byte.');
  }
  const trimmed = requestedPath.trim();
  const realRoot = (() => {
    try {
      return fs.realpathSync(path.resolve(workspaceRoot));
    } catch {
      return path.resolve(workspaceRoot);
    }
  })();

  const candidate = path.resolve(realRoot, trimmed);
  if (!isInsideRoot(realRoot, candidate)) {
    throw new Error(`Access denied: path "${requestedPath}" escapes workspace root "${realRoot}".`);
  }
  return resolveWithSymlinkGuard(realRoot, candidate, options?.forWrite === true, 0);
}

export function locateDefaultDwgWasmDir(): string | undefined {
  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(
      path.resolve(here, '../node_modules/@mlightcad/libredwg-web/wasm'),
      path.resolve(here, '../../node_modules/@mlightcad/libredwg-web/wasm'),
    );
  } catch {
    // ignore
  }
  candidates.push(path.resolve(process.cwd(), 'node_modules/@mlightcad/libredwg-web/wasm'));

  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'libredwg-web.wasm'))) {
        return dir;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

export function findLocalChromiumBinary(): string | null {
  const candidates: string[] =
    process.platform === 'win32'
      ? [
          path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge'];

  for (const bin of candidates) {
    try {
      if (bin && fs.existsSync(bin)) return bin;
    } catch {
      // ignore
    }
  }
  return null;
}

function isValidPngBuffer(buf: Uint8Array): boolean {
  return (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

/** A PNG is complete once it ends with the IEND chunk type + CRC, so a half-written file is never accepted. */
function isCompletePngBuffer(buf: Uint8Array): boolean {
  const n = buf.length;
  return (
    isValidPngBuffer(buf) &&
    n >= 45 &&
    buf[n - 8] === 0x49 &&
    buf[n - 7] === 0x45 &&
    buf[n - 6] === 0x4e &&
    buf[n - 5] === 0x44 &&
    buf[n - 4] === 0xae &&
    buf[n - 3] === 0x42 &&
    buf[n - 2] === 0x60 &&
    buf[n - 1] === 0x82
  );
}

function readCompletePng(pngPath: string): Uint8Array | null {
  try {
    if (!fs.existsSync(pngPath)) return null;
    const buf = new Uint8Array(fs.readFileSync(pngPath));
    return isCompletePngBuffer(buf) ? buf : null;
  } catch {
    return null;
  }
}

const PNG_ATTEMPT_TIMEOUT_MS = 20_000;
const PNG_ATTEMPTS = 2;
/**
 * After the screenshot is complete, let the browser exit by itself (releases profile locks on Windows) before
 * stopping it. Edge needs about 2 s to shut down after the screenshot, and longer on a busy machine.
 */
const PNG_EXIT_GRACE_MS = 5_000;

let lastPngRasterFailure: string | null = null;

/** Why the most recent local-browser PNG rasterization in this process returned null (null after a success). */
export function getLastPngRasterFailure(): string | null {
  return lastPngRasterFailure;
}

/**
 * One headless screenshot attempt. Headless Chrome on CI runners occasionally hangs, either before
 * writing the screenshot or after writing it without exiting. A complete PNG is accepted as soon as it exists;
 * a hang is killed at the deadline so the caller can retry with a fresh profile.
 * A started process that exits with code 0 before the screenshot exists has handed over to another browser
 * process (Edge 159 on Windows does this unless `--edge-skip-compat-layer-relaunch` works), so the wait goes
 * on until the attempt's own deadline. Any other exit code without a screenshot fails after a short check.
 * `handedOver` tells the caller that browser processes the started PID does not cover may still run.
 */
function runHeadlessScreenshotAttempt(
  browserBin: string,
  args: string[],
  pngPath: string,
  timeoutMs: number,
): Promise<{ png: Uint8Array | null; failure: string | null; handedOver: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    let stderrTail = '';
    let exited = false;
    let handedOverAfterMs: number | null = null;
    const startedAt = Date.now();
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(browserBin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-400);
    });
    const finish = (png: Uint8Array | null, failure: string | null) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(deadline);
      if (graceTimer) clearTimeout(graceTimer);
      const tail = stderrTail.replace(/\s+/g, ' ').trim().slice(-200);
      if (!exited) {
        // Only the started process is killed here (instantly). On Windows its GPU, network, renderer and
        // crash-handler processes can live on and keep the profile locked; the caller then finds them by the
        // profile path and stops them before it removes the temp folder.
        try {
          child.kill();
        } catch {
          // already gone
        }
      }
      resolve({ png, failure: failure && tail ? `${failure}; stderr: ${tail}` : failure, handedOver: handedOverAfterMs !== null });
    };
    const poll = setInterval(() => {
      if (graceTimer) return;
      const png = readCompletePng(pngPath);
      if (!png) return;
      // After a handover there is no started process left to wait for; the caller ends what still runs.
      if (exited) finish(png, null);
      else graceTimer = setTimeout(() => finish(png, null), PNG_EXIT_GRACE_MS);
    }, 100);
    const deadline = setTimeout(() => {
      const png = readCompletePng(pngPath);
      const handover =
        handedOverAfterMs === null
          ? ''
          : ` (the started process exited with code 0 after ${handedOverAfterMs} ms and handed over to another process)`;
      finish(png, png ? null : `timed out after ${timeoutMs} ms without a complete screenshot${handover}`);
    }, timeoutMs);
    child.on('error', (err) => finish(null, `could not start: ${err.message}`));
    child.on('exit', (code, signal) => {
      exited = true;
      if (code === 0 && !readCompletePng(pngPath)) {
        // Handover: keep polling for the screenshot until the deadline above.
        handedOverAfterMs = Date.now() - startedAt;
        return;
      }
      // The screenshot can land on disk a moment after the process exits.
      const until = Date.now() + 1500;
      const check = () => {
        const png = readCompletePng(pngPath);
        if (png) return finish(png, null);
        if (Date.now() >= until) return finish(null, `exited (code ${code}, signal ${signal}) without a complete screenshot`);
        setTimeout(check, 50);
      };
      check();
    });
  });
}

/**
 * PIDs of the processes whose command line names this rasterizer's own temp folder (unique random name,
 * passed in `--user-data-dir` to the browser and every child process it starts). Never matches by
 * process name, so the user's own Edge or Chrome is never touched. Returns null when the process list
 * cannot be read.
 */
function processesUsingTempDir(tmpDir: string): Promise<number[] | null> {
  const needle = path.basename(tmpDir);
  if (!/^free2dcad-png-[A-Za-z0-9]{6,}$/.test(needle)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (err: Error | null, out: string, pidColumn: (line: string) => number) => {
      if (err) return resolve(null);
      const own = new Set([process.pid]);
      resolve(
        out
          .split(/\r?\n/)
          .map(pidColumn)
          .filter((pid) => Number.isInteger(pid) && pid > 0 && !own.has(pid)),
      );
    };
    if (process.platform === 'win32') {
      // The folder name is passed in an environment variable, never spliced into the command.
      const ps =
        "Get-CimInstance Win32_Process -Filter (\"CommandLine LIKE '%\" + $env:D2D_PNG_TMP_NAME + \"%'\") | " +
        'Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }';
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { env: { ...process.env, D2D_PNG_TMP_NAME: needle }, encoding: 'utf8', windowsHide: true, timeout: 15_000 },
        (err, out) => done(err, String(out), (line) => Number(line.trim())),
      );
    } else {
      execFile('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) =>
        done(err, String(out).split('\n').filter((l) => l.includes(needle)).join('\n'), (line) => Number(line.trim().split(/\s+/)[0])),
      );
    }
  });
}

/**
 * Ends the browser processes still using this rasterizer's temp folder: they get a short moment to exit by
 * themselves (which releases the profile cleanly), and what still runs after that is stopped by PID.
 * Returns true when any such process was found.
 */
async function stopBrowsersUsingTempDir(tmpDir: string): Promise<boolean> {
  let left = await processesUsingTempDir(tmpDir);
  if (!left?.length) return false;
  await new Promise((r) => setTimeout(r, 1000));
  left = await processesUsingTempDir(tmpDir);
  for (const pid of left ?? []) {
    try {
      process.kill(pid, process.platform === 'win32' ? undefined : 'SIGKILL');
    } catch {
      // already gone
    }
  }
  return true;
}

async function removeTempDirQuickly(dirPath: string): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await fsp.rm(dirPath, { recursive: true, force: true });
      if (!fs.existsSync(dirPath)) return true;
    } catch {
      // retry after brief delay
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function removeTempDirReliably(dirPath: string, budgetMs: number): Promise<void> {
  // On Windows, headless Edge/Chrome child processes (Crashpad/GPU) can hold file locks inside
  // `--user-data-dir` for a few hundred ms after main process exit; on a fully busy machine the profile
  // stayed locked for 12-33 s after Edge was stopped (measured). Retry patiently so %TEMP% never leaks!
  const until = Date.now() + budgetMs;
  do {
    try {
      await fsp.rm(dirPath, { recursive: true, force: true });
      if (!fs.existsSync(dirPath)) return;
    } catch {
      // retry after brief delay
    }
    await new Promise((r) => setTimeout(r, 150));
  } while (Date.now() < until);
}

/**
 * Sandboxed zero-dependency headless SVG -> PNG rasterizer using locally installed Edge/Chrome.
 * - Renders SVG strictly via `<img src="data:image/svg+xml;base64,...">` (never runs scripts or fetches external URLs)
 * - Enforces strict CSP (`default-src 'none'; img-src data:; style-src 'unsafe-inline'`)
 * - Passes isolated `--user-data-dir` inside temp dir and retries cleanup reliably until Edge releases locks
 */
export async function rasterizeSvgWithLocalBrowser(
  svg: string,
  width: number,
  height: number,
  /** Test seam only: a stand-in browser executable, leading args and a shorter per-attempt timeout. */
  testOverrides?: { browserBin: string; argsPrefix?: string[]; attemptTimeoutMs?: number },
): Promise<Uint8Array | null> {
  const browserBin = testOverrides?.browserBin ?? findLocalChromiumBinary();
  if (!browserBin) {
    lastPngRasterFailure = 'no Edge/Chrome/Chromium executable found';
    return null;
  }

  const w = Math.max(160, Math.min(2400, Math.round(width)));
  const h = Math.max(160, Math.min(2400, Math.round(height)));
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'free2dcad-png-'));
  const htmlPath = path.join(tmpDir, 'preview.html');
  const pngPath = path.join(tmpDir, 'preview.png');
  // Set when a started process handed over to another browser process that the started PID does not cover.
  let browsersMayRemain = false;

  try {
    const svgBase64 = Buffer.from(svg, 'utf8').toString('base64');
    const html = [
      '<!doctype html>',
      '<html><head><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\';">',
      `<style>html,body{margin:0;padding:0;overflow:hidden;width:${w}px;height:${h}px;background:#111622;}img{display:block;width:${w}px;height:${h}px;}</style>`,
      '</head><body>',
      `<img src="data:image/svg+xml;base64,${svgBase64}" width="${w}" height="${h}" alt="preview"/>`,
      '</body></html>',
    ].join('');
    await fsp.writeFile(htmlPath, html, 'utf8');
    const fileUrl = `file:///${htmlPath.replace(/\\/g, '/')}`;

    const failures: string[] = [];
    for (let attempt = 1; attempt <= PNG_ATTEMPTS; attempt++) {
      // Fresh profile per attempt: a hung browser may leave a locked or half-initialized profile behind.
      const profileDir = path.join(tmpDir, `profile-${attempt}`);
      await fsp.mkdir(profileDir, { recursive: true });
      await fsp.rm(pngPath, { force: true });
      const { png, failure, handedOver } = await runHeadlessScreenshotAttempt(
        browserBin,
        [
          ...(testOverrides?.argsPrefix ?? []),
          '--headless=new',
          // Edge on Windows relaunches itself in a new process when a Windows compatibility layer is set for
          // it (the __COMPAT_LAYER environment variable, which a process can inherit). Since Edge 159 the
          // process we start then exits with code 0 at once and the screenshot comes seconds later from the
          // new process. This Edge switch skips that relaunch, so the started process writes the screenshot.
          // Chrome and Chromium ignore it (Playwright passes it to every Chromium-based browser it starts).
          // It is undocumented and may go away, so a handover is also waited for below.
          '--edge-skip-compat-layer-relaunch',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-crash-reporter',
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-sync',
          '--metrics-recording-only',
          '--no-first-run',
          '--no-default-browser-check',
          '--hide-scrollbars',
          `--user-data-dir=${profileDir}`,
          `--window-size=${w},${h}`,
          `--screenshot=${pngPath}`,
          fileUrl,
        ],
        pngPath,
        testOverrides?.attemptTimeoutMs ?? PNG_ATTEMPT_TIMEOUT_MS,
      );
      if (handedOver) browsersMayRemain = true;
      if (png) {
        lastPngRasterFailure = null;
        return png;
      }
      failures.push(`attempt ${attempt}: ${failure ?? 'no screenshot'}`);
    }
    lastPngRasterFailure = `${path.basename(browserBin)} failed: ${failures.join(' | ')}`;
    return null;
  } catch (err) {
    lastPngRasterFailure = `${path.basename(browserBin)} failed: ${err instanceof Error ? err.message : String(err)}`;
    return null;
  } finally {
    // The process list is only read when something may still run (a handover, or a folder still in use),
    // because that lookup takes one to several seconds on Windows.
    const stopped =
      (browsersMayRemain || !(await removeTempDirQuickly(tmpDir))) && (await stopBrowsersUsingTempDir(tmpDir));
    await removeTempDirReliably(tmpDir, stopped ? 30_000 : 10_000);
  }
}

export function createWorkspaceHostIO(options: WorkspaceSandboxOptions): AgentHostIO {
  const root = path.resolve(options.workspaceRoot);
  const allowWrite = options.allowWrite !== false;
  const allowPngRaster = options.allowPngRaster !== false;
  const exclusiveWrite = options.exclusiveWrite === true;
  const dwgWasmDir = options.dwgWasmDir ?? locateDefaultDwgWasmDir();

  return {
    dwgWasmDir,
    async readTextFile(filePath: string) {
      const resolvedPath = resolveSandboxedPath(root, filePath, { forWrite: false });
      const stat = await fsp.stat(resolvedPath);
      if (!stat.isFile()) throw new Error(`"${filePath}" is not a file.`);
      if (stat.size > MAX_WORKSPACE_FILE_BYTES) {
        throw new Error(`File "${filePath}" exceeds 32 MiB limit.`);
      }
      const content = await fsp.readFile(resolvedPath, 'utf8');
      return { content, resolvedPath };
    },
    async readBinaryFile(filePath: string) {
      const resolvedPath = resolveSandboxedPath(root, filePath, { forWrite: false });
      const stat = await fsp.stat(resolvedPath);
      if (!stat.isFile()) throw new Error(`"${filePath}" is not a file.`);
      if (stat.size > MAX_WORKSPACE_FILE_BYTES) {
        throw new Error(`File "${filePath}" exceeds 32 MiB limit.`);
      }
      const buf = await fsp.readFile(resolvedPath);
      return { bytes: new Uint8Array(buf), resolvedPath };
    },
    async writeTextFile(filePath: string, content: string) {
      if (!allowWrite) throw new Error('Workspace writes are disabled (--read-only).');
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_WORKSPACE_FILE_BYTES) {
        throw new Error('Output exceeds 32 MiB write limit.');
      }
      const resolvedPath = resolveSandboxedPath(root, filePath, { forWrite: true });
      try {
        const existingStat = await fsp.lstat(resolvedPath);
        if (existingStat.isFile() && existingStat.nlink > 1) {
          throw new Error('Access denied: refusing to overwrite multi-linked hardlink file.');
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Access denied:')) throw err;
      }
      await fsp.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fsp.writeFile(resolvedPath, content, { encoding: 'utf8', flag: exclusiveWrite ? 'wx' : 'w' });
      return { resolvedPath, bytesWritten: bytes };
    },
    async writeBinaryFile(filePath: string, bytes: Uint8Array) {
      if (!allowWrite) throw new Error('Workspace writes are disabled (--read-only).');
      if (bytes.length > MAX_WORKSPACE_FILE_BYTES) {
        throw new Error('Output exceeds 32 MiB write limit.');
      }
      const resolvedPath = resolveSandboxedPath(root, filePath, { forWrite: true });
      try {
        const existingStat = await fsp.lstat(resolvedPath);
        if (existingStat.isFile() && existingStat.nlink > 1) {
          throw new Error('Access denied: refusing to overwrite multi-linked hardlink file.');
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Access denied:')) throw err;
      }
      await fsp.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fsp.writeFile(resolvedPath, bytes, { flag: exclusiveWrite ? 'wx' : 'w' });
      return { resolvedPath, bytesWritten: bytes.length };
    },
    ...(allowPngRaster
      ? {
          rasterizeSvgToPng: (svg: string, width: number, height: number) =>
            rasterizeSvgWithLocalBrowser(svg, width, height),
        }
      : {}),
  };
}
