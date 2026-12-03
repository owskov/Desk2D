#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AgentSessionManager, type AgentHostIO } from '../src/libs/agent/index';
import { createWorkspaceHostIO, locateDefaultDwgWasmDir, MAX_WORKSPACE_FILE_BYTES } from './workspaceFs';
import {
  isAllowedLocalOrigin,
  isAllowedLoopbackHostHeader,
  normalizeSessionId,
  safeParseRequestUrl,
  startLiveBridgeServer,
  timingSafeTokenMatch,
  type LiveBridgeHandle,
} from './liveBridgeServer';
import { createMcpDispatcher } from './protocol';

interface ServerCliArgs {
  workspace: string;
  noFs: boolean;
  readOnly: boolean;
  httpPort: number | null;
  httpToken?: string;
  bridgePort: number | null;
  bridgeToken?: string;
  showHelp: boolean;
}

function requireFlagValue(argv: string[], idx: number, flagName: string): string {
  const val = argv[idx + 1];
  if (val === undefined || val === '' || val.startsWith('--')) {
    throw new Error(`Option "${flagName}" requires a value.`);
  }
  return val;
}

function parsePort(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid port for ${flagName}: "${raw}"`);
  const p = Number(raw);
  if (!Number.isInteger(p) || p < 0 || p > 65535) throw new Error(`Port out of range for ${flagName}: ${p}`);
  return p;
}

function parseArgs(argv: string[]): ServerCliArgs {
  const out: ServerCliArgs = {
    workspace: process.cwd(),
    noFs: false,
    readOnly: false,
    httpPort: null,
    bridgePort: null,
    showHelp: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.showHelp = true;
    } else if (a === '--workspace') {
      out.workspace = path.resolve(requireFlagValue(argv, i, '--workspace'));
      i++;
    } else if (a === '--no-fs') {
      out.noFs = true;
    } else if (a === '--read-only') {
      out.readOnly = true;
    } else if (a === '--http-port') {
      out.httpPort = parsePort(requireFlagValue(argv, i, '--http-port'), '--http-port');
      i++;
    } else if (a === '--http-token') {
      out.httpToken = requireFlagValue(argv, i, '--http-token');
      i++;
    } else if (a === '--bridge-port') {
      out.bridgePort = parsePort(requireFlagValue(argv, i, '--bridge-port'), '--bridge-port');
      i++;
    } else if (a === '--bridge-token') {
      out.bridgeToken = requireFlagValue(argv, i, '--bridge-token');
      i++;
    } else {
      throw new Error(`Unknown option "${a}". Run with --help for supported options.`);
    }
  }
  return out;
}

function printHelp(): void {
  process.stderr.write(
    [
      'Free2dCad MCP Server (v3.0.0 — Open Source GPL-3.0-or-later)',
      '',
      'Usage: node dist-agent/mcp-server.mjs [options]',
      '',
      'Options:',
      '  --workspace <dir>      Sandboxed root folder for file open/save (default: current directory)',
      '  --read-only            Allow reading files in --workspace, forbid disk writes',
      '  --no-fs                Disable all disk file I/O (inline content only)',
      '  --http-port <port>     Serve authenticated MCP JSON-RPC on 127.0.0.1:<port>/mcp instead of stdio',
      '  --http-token <tok>     Explicit Bearer token for --http-port (auto-generated random token if omitted)',
      '  --bridge-port <port>   Start loopback Live Co-pilot Bridge for open Free2dCad UI (0 = ephemeral port)',
      '  --bridge-token <tok>   Explicit Bearer token for Live Co-pilot Bridge (auto-generated if omitted)',
      '  -h, --help             Show this help message',
      '',
    ].join('\n'),
  );
}

/**
 * Dual-framing stdio transport supporting BOTH:
 * - Standard newline-delimited JSON-RPC (MCP 2024-11-05 / 2025-03-26 stdio transport)
 * - Header-framed LSP/MCP messages (`Content-Length:` in any header order, capped at 32 MiB)
 * Preserves per-request framing so alternating newline & Content-Length requests reply cleanly.
 */
function startStdioTransport(
  handleMessage: (msg: unknown) => Promise<unknown | null>,
  onShutdown?: () => Promise<void>,
): void {
  let buf = Buffer.alloc(0);

  const writeResponse = (resp: unknown, useContentLength: boolean) => {
    const json = JSON.stringify(resp);
    if (useContentLength) {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  let processing: Promise<void> = Promise.resolve();

  const enqueuePayload = (rawJson: string, useContentLength: boolean) => {
    processing = processing.then(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch (err) {
        writeResponse(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: `JSON parse error: ${err instanceof Error ? err.message : String(err)}` },
          },
          useContentLength,
        );
        return;
      }
      const resp = await handleMessage(parsed);
      if (resp !== null) {
        writeResponse(resp, useContentLength);
      }
    });
  };

  const drainBuffer = () => {
    while (buf.length > 0) {
      while (buf.length > 0 && (buf[0] === 0x0a || buf[0] === 0x0d)) {
        buf = buf.subarray(1);
      }
      if (buf.length === 0) break;

      // Detect HTTP/LSP header block (`Content-Length:` or `Content-Type:` in any order)
      const headPreview = buf.subarray(0, Math.min(64, buf.length)).toString('ascii');
      if (/^(Content-Length|Content-Type):/i.test(headPreview)) {
        const crlfEnd = buf.indexOf('\r\n\r\n');
        const lfEnd = buf.indexOf('\n\n');
        let headerEnd = -1;
        let sepLen = 4;
        if (crlfEnd >= 0 && (lfEnd < 0 || crlfEnd < lfEnd)) {
          headerEnd = crlfEnd;
          sepLen = 4;
        } else if (lfEnd >= 0) {
          headerEnd = lfEnd;
          sepLen = 2;
        }
        if (headerEnd < 0) break;

        const headerText = buf.subarray(0, headerEnd).toString('ascii');
        const lenMatch = /(?:^|\r?\n)Content-Length:\s*(\d+)/i.exec(headerText);
        if (!lenMatch) {
          buf = buf.subarray(headerEnd + sepLen);
          writeResponse(
            { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Missing Content-Length header.' } },
            true,
          );
          continue;
        }
        const contentLen = Number(lenMatch[1]);
        if (!Number.isSafeInteger(contentLen) || contentLen < 0 || contentLen > MAX_WORKSPACE_FILE_BYTES) {
          // Reject oversized Content-Length cleanly instead of stalling forever
          buf = Buffer.alloc(0);
          writeResponse(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: `Content-Length ${contentLen} exceeds 32 MiB frame limit.` },
            },
            true,
          );
          break;
        }

        const bodyStart = headerEnd + sepLen;
        if (buf.length < bodyStart + contentLen) break;

        const bodyStr = buf.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        buf = buf.subarray(bodyStart + contentLen);
        enqueuePayload(bodyStr, true);
        continue;
      }

      // Standard newline-delimited JSON (cap unbounded lines at 32 MiB to prevent memory exhaustion!)
      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx < 0) {
        if (buf.length > MAX_WORKSPACE_FILE_BYTES) {
          buf = Buffer.alloc(0);
          writeResponse(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Line frame exceeds 32 MiB limit.' },
            },
            false,
          );
        }
        break;
      }
      const line = buf.subarray(0, nlIdx).toString('utf8').trim();
      buf = buf.subarray(nlIdx + 1);
      if (line.length > 0) {
        enqueuePayload(line, false);
      }
    }
  };

  process.stdin.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    drainBuffer();
  });

  process.stdin.on('end', () => {
    const tail = buf.toString('utf8').trim();
    if (tail && !/^(Content-Length|Content-Type):/i.test(tail)) {
      enqueuePayload(tail, false);
    }
    processing.finally(async () => {
      if (onShutdown) {
        try {
          await onShutdown();
        } catch {
          // ignore
        }
      }
      process.exit(0);
    });
  });
}

async function startHttpMcpTransport(
  port: number,
  explicitToken: string | undefined,
  handleMessage: (msg: unknown) => Promise<unknown | null>,
): Promise<{ server: http.Server; port: number; token: string }> {
  const MAX_HTTP_BYTES = 16 * 1024 * 1024;
  const HARD_DRAIN_CAP_BYTES = 64 * 1024 * 1024;
  const token = explicitToken?.trim() || crypto.randomBytes(32).toString('hex');

  const sendJson = (
    res: http.ServerResponse,
    status: number,
    body: unknown,
    extraHeaders?: Record<string, string>,
  ) => {
    if (res.writableEnded) return;
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(payload);
  };

  const server = http.createServer(async (req, res) => {
    try {
      // 1. Defend against DNS rebinding via strict Host validation
      if (!isAllowedLoopbackHostHeader(req.headers.host)) {
        sendJson(res, 403, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Forbidden Host header.' } });
        return;
      }

      // 2. Defend against cross-origin browser CSRF
      const origin = req.headers.origin;
      if (origin) {
        if (!isAllowedLocalOrigin(origin)) {
          sendJson(res, 403, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Forbidden Origin header.' } });
          return;
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      // 3. Safe URL parsing (malformed `GET // HTTP/1.1` returns 400 instead of crashing!)
      const urlObj = safeParseRequestUrl(req.url);
      if (!urlObj) {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Malformed request URL.' } });
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/health') {
        sendJson(res, 200, { ok: true, server: 'free2dcad-mcp', version: '3.0.0', authRequired: true });
        return;
      }

      // 4. Require timing-safe Bearer authentication for ALL MCP endpoints (isolates Windows RDS multi-user loopback!)
      const auth = req.headers.authorization;
      if (typeof auth !== 'string' || !auth.startsWith('Bearer ') || !timingSafeTokenMatch(token, auth.slice(7).trim())) {
        sendJson(res, 401, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized: valid Authorization: Bearer <token> header required.' },
        });
        return;
      }

      if (urlObj.pathname === '/mcp' || urlObj.pathname === '/') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST, OPTIONS');
          sendJson(res, 405, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Method Not Allowed: use POST /mcp.' },
          });
          return;
        }
        // 5. Require `application/json` content-type (blocks simple cross-origin `text/plain` POST requests!)
        const ct = (req.headers['content-type'] || '').toLowerCase();
        if (!/^application\/json(\s*;|$)/.test(ct)) {
          sendJson(res, 415, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Content-Type must be application/json.' },
          });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        let exceeded = false;
        let aborted = false;

        const sendMcp413 = () => {
          if (aborted) return;
          aborted = true;
          chunks.length = 0;
          req.resume();
          res.once('finish', () => {
            const cleanupTimer = setTimeout(() => {
              if (req.socket && !req.socket.destroyed) req.socket.destroy();
            }, 2000);
            if (typeof (cleanupTimer as { unref?: () => void }).unref === 'function') {
              (cleanupTimer as { unref: () => void }).unref();
            }
          });
          sendJson(
            res,
            413,
            { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large.' } },
            { Connection: 'close' },
          );
        };

        req.on('error', () => {
          aborted = true;
          chunks.length = 0;
        });

        req.on('data', (chunk: Buffer) => {
          if (aborted) return;
          total += chunk.length;
          if (total > MAX_HTTP_BYTES) {
            if (!exceeded) {
              exceeded = true;
              chunks.length = 0; // O(1) memory while draining remainder so browser receives clean HTTP 413!
            }
            if (total > HARD_DRAIN_CAP_BYTES) {
              sendMcp413();
            }
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', async () => {
          if (aborted) return;
          if (exceeded) {
            sendMcp413();
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (err) {
            sendJson(res, 400, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
            });
            return;
          }
          try {
            const resp = await handleMessage(parsed);
            if (resp === null) {
              res.writeHead(202);
              res.end();
              return;
            }
            sendJson(res, 200, resp);
          } catch (err) {
            sendJson(res, 500, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32603, message: err instanceof Error ? err.message : 'Internal server error.' },
            });
          }
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Use POST /mcp or GET /health.' });
    } catch (err) {
      sendJson(res, 500, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: err instanceof Error ? err.message : 'Internal server error.' },
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  process.stderr.write(
    `[free2dcad-mcp] Authenticated loopback HTTP MCP listening at http://127.0.0.1:${actualPort}/mcp (token: ${token})\n`,
  );
  return { server, port: actualPort, token };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.showHelp) {
    printHelp();
    process.exit(0);
  }
  if (!args.noFs) {
    let st: fs.Stats;
    try {
      st = fs.statSync(args.workspace);
    } catch {
      throw new Error(`Workspace directory "${args.workspace}" does not exist.`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Workspace path "${args.workspace}" is not a directory.`);
    }
  }

  const sessionMgr = new AgentSessionManager();
  let bridge: LiveBridgeHandle | null = null;

  if (args.bridgePort !== null) {
    bridge = await startLiveBridgeServer({
      port: args.bridgePort,
      token: args.bridgeToken,
      sessionMgr,
    });
    process.stderr.write(
      `[free2dcad-mcp] Live Co-pilot Bridge listening at ${bridge.url} (token: ${bridge.token})\n`,
    );
  }

  // Even when `--no-fs` disables disk I/O, keep `dwgWasmDir` resolved so inline `.dwg` works from any CWD!
  const baseFsIO: AgentHostIO = args.noFs
    ? { dwgWasmDir: locateDefaultDwgWasmDir() }
    : createWorkspaceHostIO({
        workspaceRoot: args.workspace,
        allowWrite: !args.readOnly,
        allowPngRaster: true,
      });

  const hostIO: AgentHostIO = {
    ...baseFsIO,
    onDocumentMutated: bridge
      ? (sessionId, doc, summary) => {
          bridge!.broadcastDocumentUpdate(sessionId, doc, summary);
        }
      : undefined,
    getUiContext: bridge ? () => bridge!.getUiContext() : undefined,
    getMutationBlockReason: bridge
      ? (sessionId) => {
          if (normalizeSessionId(sessionId) !== 'default') return null;
          const ui = bridge!.getUiContext();
          return ui.connected && ui.mutationBlockReason ? ui.mutationBlockReason : null;
        }
      : undefined,
  };

  const dispatch = createMcpDispatcher(sessionMgr, hostIO);

  if (args.httpPort !== null) {
    const { server: httpServer } = await startHttpMcpTransport(args.httpPort, args.httpToken, dispatch);
    const shutdown = async () => {
      httpServer.close();
      if (bridge) await bridge.close();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } else {
    const shutdownStdio = async () => {
      if (bridge) await bridge.close();
    };
    process.once('SIGINT', () => {
      void shutdownStdio().finally(() => process.exit(0));
    });
    process.once('SIGTERM', () => {
      void shutdownStdio().finally(() => process.exit(0));
    });
    process.stderr.write(
      `[free2dcad-mcp] Ready on stdio (workspace: ${args.noFs ? 'disabled' : args.workspace})\n`,
    );
    startStdioTransport(dispatch, shutdownStdio);
  }
}

main().catch((err) => {
  process.stderr.write(`[free2dcad-mcp] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
