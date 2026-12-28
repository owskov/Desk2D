// Finds and stops the Chromium-based browser that check-privacy starts with --remote-debugging-port=0.
// The browser writes the chosen port and the browser target path to <user-data-dir>/DevToolsActivePort.
// That file is the primary source: Edge on Windows does not always print "DevTools listening on ws://…"
// to a piped stderr. stderr stays as a fallback. Only loopback endpoints are accepted.
// On Windows msedge.exe may hand over to a second browser process and exit at once, so the spawned PID is
// not the browser. The browser is therefore identified by its own unique, empty profile directory.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LOOPBACK = /^ws:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/devtools\/browser\/[\w-]+$/;

// Line 1: port. Line 2: /devtools/browser/<id>. Returns null while the file is missing, partial or invalid.
export function parseDevToolsActivePort(text) {
  const [portLine = '', pathLine = ''] = String(text ?? '').split(/\r?\n/);
  if (!/^\d{1,5}$/.test(portLine.trim())) return null;
  const port = Number(portLine.trim());
  const target = pathLine.trim();
  if (port < 1 || port > 65535 || !/^\/devtools\/browser\/[\w-]+$/.test(target)) return null;
  return `ws://127.0.0.1:${port}${target}`;
}

export function parseStderrEndpoint(text) {
  const m = /DevTools listening on (ws:\/\/\S+)/.exec(String(text ?? ''));
  return m && LOOPBACK.test(m[1]) ? m[1] : null;
}

// Resolves { url, source } as soon as DevToolsActivePort (or, failing that, stderr) names the endpoint.
// Rejects with an explanatory error when the started process fails (non-zero exit) or nothing appears
// within timeoutMs. A launcher that exits with code 0 is normal and does not stop the wait.
// stderr keeps being drained afterwards, so the browser can never block on a full pipe.
export function waitForDevToolsEndpoint({ profile, child, timeoutMs = 30000, intervalMs = 100 }) {
  const portFile = path.join(profile, 'DevToolsActivePort');
  let stderrTail = '';
  let exited = null;
  child.stderr?.on('data', (d) => { stderrTail = (stderrTail + d).slice(-4000); });
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let timer = null;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      child.off?.('exit', onExit);
      child.off?.('error', onError);
      fn(value);
    };
    const describe = (why) => new Error([
      `${why}.`,
      `  started PID: ${child.pid ?? 'none'}${exited ? ` (exited with code ${exited.code ?? exited.signal} after ${exited.after} s)` : ''}`,
      `  ${portFile}: ${fs.existsSync(portFile) ? 'present but not a valid endpoint' : 'not written'}`,
      `  stderr: ${stderrTail.trim() ? stderrTail.trim().split(/\r?\n/).slice(-5).join(' | ') : '(empty)'}`,
      '  Check that the browser starts headless on this machine, or point CHROME_PATH at another Chromium-based browser.',
    ].join('\n'));
    const poll = () => {
      let url = null;
      try { url = parseDevToolsActivePort(fs.readFileSync(portFile, 'utf8')); } catch { /* not written yet */ }
      if (url) return finish(resolve, { url, source: 'DevToolsActivePort' });
      url = parseStderrEndpoint(stderrTail);
      if (url) return finish(resolve, { url, source: 'stderr' });
      if (exited && exited.code !== 0) return finish(reject, describe('The browser exited before DevTools was ready'));
      if (Date.now() - started >= timeoutMs) finish(reject, describe(`DevTools endpoint not found within ${Math.round(timeoutMs / 1000)} s`));
    };
    const onExit = (code, signal) => {
      exited = { code, signal, after: ((Date.now() - started) / 1000).toFixed(1) };
      poll();
    };
    const onError = () => finish(reject, new Error('Browser launch failed'));
    child.once?.('error', onError);
    child.once?.('exit', onExit);
    timer = setInterval(poll, intervalMs);
    poll();
  });
}

export function waitForSocketOpen(socket, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const finish = (event) => {
      clearTimeout(timer);
      for (const name of ['open', 'error', 'close']) socket.removeEventListener(name, finish);
      if (event?.type === 'open') resolve();
      else reject(new Error('DevTools connection failed'));
    };
    const timer = setTimeout(finish, timeoutMs);
    for (const name of ['open', 'error', 'close']) socket.addEventListener(name, finish);
  });
}

// PIDs of every process whose command line names this profile directory (only the browser this check
// started can use it), excluding the lookup itself. Returns null when the process list cannot be read.
export function processesUsingProfile(profile) {
  // The directory's own name (e.g. desk2d-privacy-Ab12Cd) is random and unique; matching on it also covers
  // child processes that quote or normalise the full path differently.
  const needle = path.basename(profile);
  if (!/^desk2d-(privacy|devtools-test)-[a-zA-Z0-9]{6}$/.test(needle)) return null;
  try {
    let out;
    const options = { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] };
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process -ErrorAction Stop -Filter \"CommandLine LIKE '%" + needle +
        "%' AND ProcessId <> $PID\" -Property ProcessId | ForEach-Object { $_.ProcessId }";
      out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], options);
    } else {
      try { out = execFileSync('pgrep', ['-f', needle], options); }
      catch (err) {
        if (err.status === 1) return [];
        throw err;
      }
    }
    return out.split(/\r?\n/).map(Number).filter((n) => n > 0 && n !== process.pid);
  } catch {
    return null;
  }
}

// Stops only the given PIDs (and, on Windows, their process trees). Never by process name.
export function stopPids(pids) {
  for (const pid of pids) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else process.kill(pid, 'SIGKILL');
    } catch { /* already gone */ }
  }
}
