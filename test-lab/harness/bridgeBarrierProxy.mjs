/**
 * Deterministic 3-Channel Loopback Barrier Proxy for Desk2D Live Co-pilot Bridge E2E testing.
 *
 * Sits between Edge and `mcp-server.mjs`'s Live Bridge (`127.0.0.1:<targetPort>`),
 * exposing independent deterministic hold/release gates for:
 *   1. `uiPostBarrier`     — holds browser `POST /sync-from-ui` before forwarding to Bridge server
 *   2. `uiResponseBarrier` — holds Bridge HTTP response (`200`/`409` on `/sync-from-ui` or `/document`) before returning to Edge
 *   3. `sseEventBarrier`   — holds SSE `event: doc_update` / `event: connected` chunks before flushing to Edge
 *
 * Also supports drop/reconnect simulation (closing active SSE stream to test Schedule C2 same-epoch reconnect!)
 * and records every message with capture-time token redaction.
 */
import http from 'node:http';
import { SecretRedactor } from './browser.mjs';

class BarrierGate {
  constructor(name) {
    this.name = name;
    this.armed = false;
    this.predicate = null;
    this.held = [];
    this.hitWaiters = [];
  }
  arm(predicate = () => true) {
    this.armed = true;
    this.predicate = predicate;
  }
  disarm() {
    this.armed = false;
    this.predicate = null;
  }
  async maybeHold(meta) {
    if (!this.armed) return;
    if (this.predicate && !this.predicate(meta)) return;
    await new Promise((resolve) => {
      this.held.push({ meta, resolve });
      const waiters = this.hitWaiters;
      this.hitWaiters = [];
      for (const w of waiters) w(meta);
    });
  }
  waitForHit(timeoutMs = 10000) {
    if (this.held.length > 0) return Promise.resolve(this.held[0].meta);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Barrier "${this.name}" timed out after ${timeoutMs}ms`)), timeoutMs);
      this.hitWaiters.push((meta) => {
        clearTimeout(timer);
        resolve(meta);
      });
    });
  }
  releaseNext() {
    const item = this.held.shift();
    if (item) item.resolve();
    return Boolean(item);
  }
  releaseAll() {
    const items = this.held.splice(0, this.held.length);
    for (const item of items) item.resolve();
    return items.length;
  }
}

export async function startBridgeBarrierProxy({
  targetPort,
  targetHost = '127.0.0.1',
  redactor = new SecretRedactor(),
}) {
  let currentTargetPort = targetPort;
  const uiPostBarrier = new BarrierGate('uiPostBarrier');
  const uiResponseBarrier = new BarrierGate('uiResponseBarrier');
  const sseEventBarrier = new BarrierGate('sseEventBarrier');

  const log = [];
  const activeSseResponses = new Set();
  const activeUpstreamSseReqs = new Set();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1`);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    // Handle SSE `/events` with chunk-level barrier control
    if (method === 'GET' && pathname === '/events') {
      const upstreamReq = http.request(
        {
          hostname: targetHost,
          port: currentTargetPort,
          path: req.url,
          method: 'GET',
          headers: { ...req.headers, host: `${targetHost}:${currentTargetPort}` },
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode || 200, upstreamRes.headers);
          activeSseResponses.add(res);
          activeUpstreamSseReqs.add(upstreamReq);

          let buf = '';
          const queue = [];
          let draining = false;

          const drain = async () => {
            if (draining) return;
            draining = true;
            try {
              while (queue.length > 0) {
                const frame = queue.shift();
                const eventMatch = /^event:\s*(\S+)/m.exec(frame);
                const eventName = eventMatch ? eventMatch[1] : 'message';
                log.push({ dir: 'sse', eventName, ts: Date.now() });
                await sseEventBarrier.maybeHold({ eventName, frame: redactor.redact(frame) });
                if (!res.writableEnded) res.write(frame);
              }
            } finally {
              draining = false;
            }
          };

          upstreamRes.setEncoding('utf8');
          upstreamRes.on('data', (chunk) => {
            buf += chunk;
            let idx;
            while ((idx = buf.indexOf('\n\n')) !== -1) {
              const frame = buf.slice(0, idx + 2);
              buf = buf.slice(idx + 2);
              queue.push(frame);
            }
            void drain();
          });

          upstreamRes.on('end', () => {
            activeSseResponses.delete(res);
            activeUpstreamSseReqs.delete(upstreamReq);
            if (!res.writableEnded) res.end();
          });
        },
      );

      upstreamReq.on('error', () => {
        activeSseResponses.delete(res);
        activeUpstreamSseReqs.delete(upstreamReq);
        if (!res.writableEnded) res.end();
      });

      req.on('close', () => {
        activeSseResponses.delete(res);
        activeUpstreamSseReqs.delete(upstreamReq);
        upstreamReq.destroy();
      });

      upstreamReq.end();
      return;
    }

    // Buffer non-SSE request body
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const bodyBuf = Buffer.concat(chunks);
    let parsedBody = null;
    try {
      if (bodyBuf.length > 0) parsedBody = JSON.parse(bodyBuf.toString('utf8'));
    } catch {
      // non-JSON
    }

    const reqMeta = {
      method,
      pathname,
      force: Boolean(parsedBody?.force),
      expectedServerVersion: parsedBody?.expectedServerVersion ?? null,
      syncSeq: parsedBody?.syncSeq ?? null,
      ts: Date.now(),
    };
    log.push({ dir: 'req', ...reqMeta, url: redactor.redact(req.url || '') });

    if (method === 'POST' && pathname === '/sync-from-ui') {
      await uiPostBarrier.maybeHold(reqMeta);
    }

    const upstream = await new Promise((resolve, reject) => {
      const uReq = http.request(
        {
          hostname: targetHost,
          port: currentTargetPort,
          path: req.url,
          method,
          headers: { ...req.headers, host: `${targetHost}:${currentTargetPort}` },
        },
        (uRes) => {
          const rChunks = [];
          uRes.on('data', (c) => rChunks.push(c));
          uRes.on('end', () => {
            resolve({
              statusCode: uRes.statusCode || 500,
              headers: uRes.headers,
              body: Buffer.concat(rChunks),
            });
          });
        },
      );
      uReq.on('error', reject);
      if (bodyBuf.length > 0) uReq.write(bodyBuf);
      uReq.end();
    }).catch((err) => ({
      statusCode: 502,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ error: String(err) })),
    }));

    const resMeta = {
      method,
      pathname,
      statusCode: upstream.statusCode,
      force: reqMeta.force,
      syncSeq: reqMeta.syncSeq,
      ts: Date.now(),
    };
    log.push({ dir: 'res', ...resMeta });

    if (
      (method === 'POST' && pathname === '/sync-from-ui') ||
      (method === 'GET' && pathname === '/document')
    ) {
      await uiResponseBarrier.maybeHold(resMeta);
    }

    res.writeHead(upstream.statusCode, upstream.headers);
    res.end(upstream.body);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    uiPostBarrier,
    uiResponseBarrier,
    sseEventBarrier,
    log,
    countSyncFromUiPosts() {
      return log.filter((e) => e.dir === 'req' && e.method === 'POST' && e.pathname === '/sync-from-ui').length;
    },
    setTargetPort(nextPort) {
      currentTargetPort = nextPort;
    },
    dropAllSseStreams() {
      for (const r of activeSseResponses) {
        try {
          r.destroy();
        } catch {
          // ignore
        }
      }
      for (const ur of activeUpstreamSseReqs) {
        try {
          ur.destroy();
        } catch {
          // ignore
        }
      }
      activeSseResponses.clear();
      activeUpstreamSseReqs.clear();
    },
    releaseAllBarriers() {
      uiPostBarrier.disarm();
      uiResponseBarrier.disarm();
      sseEventBarrier.disarm();
      uiPostBarrier.releaseAll();
      uiResponseBarrier.releaseAll();
      sseEventBarrier.releaseAll();
    },
    async close() {
      this.releaseAllBarriers();
      this.dropAllSseStreams();
      await new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
