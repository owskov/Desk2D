/**
 * Real-Process Desk2D MCP Server & Headless CLI Harness.
 *
 * Supports BOTH mutually exclusive transport topologies of `dist-agent/mcp-server.mjs`:
 *   - Topology A: `stdio` (alternating newline-delimited AND `Content-Length` framing) + optional `--bridge-port 0`
 *   - Topology B: `--http-port 0` (authenticated loopback JSON-RPC) + optional `--bridge-port 0`
 *
 * Also enforces:
 *   - Per-worker isolated `TEMP`/`TMP` propagated into child processes
 *   - Zero-instrumentation cross-process PNG rasterization semaphore (`max = 2`)
 *     around `cad_render_preview(format='png')` so parallel workers never contend on headless Edge!
 *   - Capture-time secret redaction (ephemeral HTTP & Bridge tokens parsed from stderr and scrubbed immediately!)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildIsolatedWindowsEnv, safeRmDir, SecretRedactor } from './browser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(LAB_ROOT, '..');
const MCP_BIN = path.join(REPO_ROOT, 'dist-agent', 'mcp-server.mjs');
const CLI_BIN = path.join(REPO_ROOT, 'dist-agent', 'free2dcad-cli.mjs');

const PNG_LOCK_DIR = path.join(os.tmpdir(), 'desk2d-testlab-png-sem');

/**
 * Cross-process file-slot semaphore (`max = 2`) for headless Edge PNG renders.
 */
export async function withCrossProcessPngSlot(fn, maxSlots = 2, timeoutMs = 45000) {
  fs.mkdirSync(PNG_LOCK_DIR, { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let acquiredPath = null;

  while (!acquiredPath) {
    for (let i = 0; i < maxSlots; i++) {
      const slotPath = path.join(PNG_LOCK_DIR, `slot-${i}.lock`);
      try {
        const fd = fs.openSync(slotPath, 'wx');
        fs.writeSync(fd, `${process.pid}:${Date.now()}`);
        fs.closeSync(fd);
        acquiredPath = slotPath;
        break;
      } catch {
        // Stale lock recovery (> 90s old)
        try {
          const st = fs.statSync(slotPath);
          if (Date.now() - st.mtimeMs > 90000) {
            fs.unlinkSync(slotPath);
          }
        } catch {
          // ignore race
        }
      }
    }
    if (!acquiredPath) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for cross-process PNG semaphore slot (max=${maxSlots})`);
      }
      await new Promise((r) => setTimeout(r, 75));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      fs.unlinkSync(acquiredPath);
    } catch {
      // ignore
    }
  }
}

export function createIsolatedTempDir(prefix = 'desk2d-lab-tmp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseEndpointsFromStderr(text) {
  const out = { httpUrl: null, httpPort: null, httpToken: null, bridgeUrl: null, bridgePort: null, bridgeToken: null };
  const httpMatch = /HTTP MCP server listening at (http:\/\/127\.0\.0\.1:(\d+)\/mcp)\s+\(Bearer token:\s*([A-Za-z0-9._~+/=-]+)\)/i.exec(text)
    || /listening at (http:\/\/127\.0\.0\.1:(\d+)\/mcp).*?token[:\s]+([A-Za-z0-9._~+/=-]+)/i.exec(text);
  if (httpMatch) {
    out.httpUrl = httpMatch[1];
    out.httpPort = Number(httpMatch[2]);
    out.httpToken = httpMatch[3];
  }
  const bridgeMatch = /Live Co-pilot Bridge listening at (http:\/\/127\.0\.0\.1:(\d+))\s+\(token:\s*([A-Za-z0-9._~+/=-]+)\)/i.exec(text)
    || /Bridge listening at (http:\/\/127\.0\.0\.1:(\d+)).*?token[:\s]+([A-Za-z0-9._~+/=-]+)/i.exec(text);
  if (bridgeMatch) {
    out.bridgeUrl = bridgeMatch[1];
    out.bridgePort = Number(bridgeMatch[2]);
    out.bridgeToken = bridgeMatch[3];
  }
  return out;
}

/**
 * Spawn real `dist-agent/mcp-server.mjs` in either `stdio` OR `http` topology.
 */
export async function spawnMcpServer({
  transport = 'stdio', // 'stdio' | 'http'
  workspaceDir,
  enableBridge = false,
  bridgePort = 0,
  bridgeToken = null,
  httpPort = 0,
  httpToken = null,
  readOnly = false,
  noFs = false,
  redactor = new SecretRedactor(),
  tempDir = null,
}) {
  const autoCreatedTempDir = !tempDir;
  const resolvedTempDir = tempDir || createIsolatedTempDir('desk2d-mcp-tmp-');
  if (!fs.existsSync(MCP_BIN)) {
    throw new Error(`MCP binary not built at ${MCP_BIN}. Run npm run build:agent first.`);
  }
  const args = [MCP_BIN];
  if (workspaceDir && !noFs) args.push('--workspace', workspaceDir);
  if (readOnly) args.push('--read-only');
  if (noFs) args.push('--no-fs');
  if (transport === 'http') {
    args.push('--http-port', String(httpPort));
    if (httpToken) args.push('--http-token', httpToken);
  }
  if (enableBridge) {
    args.push('--bridge-port', String(bridgePort));
    if (bridgeToken) args.push('--bridge-token', bridgeToken);
  }

  const child = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    env: buildIsolatedWindowsEnv({ TEMP: resolvedTempDir, TMP: resolvedTempDir }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let rawStderr = '';
  let endpoints = parseEndpointsFromStderr('');
  const stderrWaiters = [];

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    rawStderr += chunk;
    const parsed = parseEndpointsFromStderr(rawStderr);
    if (parsed.httpToken) redactor.register(parsed.httpToken);
    if (parsed.bridgeToken) redactor.register(parsed.bridgeToken);
    endpoints = parsed;
    for (const w of stderrWaiters.splice(0, stderrWaiters.length)) w();
  });

  const waitForReady = async (timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const httpOk = transport !== 'http' || Boolean(endpoints.httpUrl && endpoints.httpToken);
      const bridgeOk = !enableBridge || Boolean(endpoints.bridgeUrl && endpoints.bridgeToken);
      if (httpOk && bridgeOk) return endpoints;
      if (child.exitCode !== null) {
        throw new Error(`mcp-server exited early (${child.exitCode}): ${redactor.redact(rawStderr)}`);
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for mcp-server readiness. stderr: ${redactor.redact(rawStderr)}`);
      }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 100);
        stderrWaiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  };

  // Stdio JSON-RPC framing state (supports BOTH newline-delimited AND Content-Length framing!)
  let nextId = 1;
  const pendingRpc = new Map();
  let stdoutBuf = Buffer.alloc(0);

  if (transport === 'stdio') {
    child.stdout.on('data', (chunk) => {
      stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
      while (stdoutBuf.length > 0) {
        const asStr = stdoutBuf.toString('utf8');
        if (asStr.startsWith('Content-Length:')) {
          const sepIdx = stdoutBuf.indexOf('\r\n\r\n');
          if (sepIdx === -1) break;
          const header = stdoutBuf.slice(0, sepIdx).toString('utf8');
          const m = /Content-Length:\s*(\d+)/i.exec(header);
          if (!m) break;
          const len = Number(m[1]);
          const total = sepIdx + 4 + len;
          if (stdoutBuf.length < total) break;
          const payload = stdoutBuf.slice(sepIdx + 4, total).toString('utf8');
          stdoutBuf = stdoutBuf.slice(total);
          dispatchStdioMessage(payload);
        } else {
          const nlIdx = stdoutBuf.indexOf('\n');
          if (nlIdx === -1) break;
          const line = stdoutBuf.slice(0, nlIdx).toString('utf8').trim();
          stdoutBuf = stdoutBuf.slice(nlIdx + 1);
          if (line) dispatchStdioMessage(line);
        }
      }
    });
  }

  function dispatchStdioMessage(rawJson) {
    try {
      const msg = JSON.parse(rawJson);
      if (msg.id !== undefined && pendingRpc.has(msg.id)) {
        const { resolve, timer } = pendingRpc.get(msg.id);
        clearTimeout(timer);
        pendingRpc.delete(msg.id);
        resolve(msg);
      }
    } catch {
      // ignore non-JSON stdout
    }
  }

  async function rpc(method, params = {}, { framing = 'newline', timeoutMs = 30000, headers = {} } = {}) {
    const id = nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    const isPngPreview =
      method === 'tools/call' &&
      params?.name === 'cad_render_preview' &&
      String(params?.arguments?.format || '').toLowerCase() === 'png';

    const execCall = async () => {
      if (transport === 'http') {
        const resp = await fetch(endpoints.httpUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${endpoints.httpToken}`,
            ...headers,
          },
          body: JSON.stringify(payload),
        });
        const text = await resp.text();
        return { httpStatus: resp.status, body: text ? JSON.parse(text) : null };
      }

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingRpc.delete(id);
          reject(new Error(`Stdio MCP RPC "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        pendingRpc.set(id, { resolve, timer });
        const json = JSON.stringify(payload);
        if (framing === 'content-length') {
          const bytes = Buffer.from(json, 'utf8');
          child.stdin.write(`Content-Length: ${bytes.length}\r\n\r\n`);
          child.stdin.write(bytes);
        } else {
          child.stdin.write(json + '\n');
        }
      });
    };

    return isPngPreview ? withCrossProcessPngSlot(execCall) : execCall();
  }

  async function callTool(name, toolArgs = {}, opts = {}) {
    const res = await rpc('tools/call', { name, arguments: toolArgs }, opts);
    return transport === 'http' ? res.body : res;
  }

  await waitForReady();

  return {
    child,
    transport,
    endpoints,
    tempDir: resolvedTempDir,
    getSafeStderr: () => redactor.redact(rawStderr),
    rpc,
    callTool,
    async close() {
      for (const { timer } of pendingRpc.values()) clearTimeout(timer);
      pendingRpc.clear();
      if (child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        await new Promise((resolve) => {
          const t = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            resolve();
          }, 2500);
          child.once('exit', () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
      if (autoCreatedTempDir) {
        await safeRmDir(resolvedTempDir);
      }
    },
  };
}

/**
 * Run `dist-agent/free2dcad-cli.mjs` with mandatory `--workspace <dir>` sandboxing & isolated TEMP.
 */
export function runCadCli(cliArgs, { workspaceDir, tempDir = null, allowUnsandboxed = false } = {}) {
  const autoCreated = !tempDir;
  const resolvedTemp = tempDir || createIsolatedTempDir('desk2d-cli-tmp-');
  if (!fs.existsSync(CLI_BIN)) {
    throw new Error(`CLI binary not built at ${CLI_BIN}. Run npm run build:agent first.`);
  }
  const fullArgs = [CLI_BIN, ...cliArgs];
  if (workspaceDir) {
    fullArgs.push('--workspace', workspaceDir);
  } else if (!allowUnsandboxed) {
    throw new Error('Test Lab policy: runCadCli requires workspaceDir unless allowUnsandboxed=true (negative security tests only).');
  }
  try {
    const res = spawnSync(process.execPath, fullArgs, {
      cwd: REPO_ROOT,
      env: buildIsolatedWindowsEnv({ TEMP: resolvedTemp, TMP: resolvedTemp }),
      encoding: 'utf8',
      timeout: 60000,
    });
    return {
      status: res.status ?? 1,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      tempDir: resolvedTemp,
    };
  } finally {
    if (autoCreated) {
      try {
        fs.rmSync(resolvedTemp, { recursive: true, force: true });
      } catch {
        // ignore cleanup race
      }
    }
  }
}
