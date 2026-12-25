/**
 * Deployment-faithful Cloudflare Pages `_headers` static HTTP server for Desk2D Test Lab.
 *
 * Implements Cloudflare Pages' exact TOP-TO-BOTTOM ADDITIVE rule merging across all matching path patterns
 * (e.g. `/*` Content-Security-Policy merges with `/` and `/index.html` Cache-Control instead of being dropped),
 * strips optional `mountPrefix` (e.g. `/cad`) before rule matching for subpath PWA testing, and ships a
 * companion canary server for verifying 0-hit blocked CSP network attempts.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Parse Cloudflare Pages `_headers` syntax into ordered `{ pattern, headers }` rules.
 */
export function parseCloudflareHeaders(rawText) {
  const rules = [];
  let current = null;
  for (const rawLine of rawText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!/^\s/.test(rawLine)) {
      current = { pattern: trimmed, headers: [] };
      rules.push(current);
    } else if (current) {
      const colon = trimmed.indexOf(':');
      if (colon > 0) {
        const name = trimmed.slice(0, colon).trim();
        const value = trimmed.slice(colon + 1).trim();
        current.headers.push([name, value]);
      }
    }
  }
  return rules;
}

function matchHeaderPattern(pattern, pathname) {
  if (pattern === pathname) return true;
  if (pattern === '/*') return true;
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -1); // keeps trailing '/'
    return pathname.startsWith(prefix);
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(pathname);
}

/**
 * Compute additive top-to-bottom merged headers for `pathname` (case-insensitive header keys,
 * later rules for the same header name override earlier ones while distinct headers accumulate!).
 */
export function resolveMergedHeaders(rules, pathname) {
  const out = new Map();
  for (const rule of rules) {
    if (!matchHeaderPattern(rule.pattern, pathname)) continue;
    for (const [name, value] of rule.headers) {
      const lower = name.toLowerCase();
      if (name.startsWith('!')) {
        out.delete(lower.slice(1));
      } else {
        out.set(lower, { name, value });
      }
    }
  }
  const result = {};
  for (const { name, value } of out.values()) {
    result[name] = value;
  }
  return result;
}

export async function startStaticAppServer({
  distDir,
  mountPrefix = '',
  port = 0,
  host = '127.0.0.1',
  enforceHeaders = true,
  extraHeaders = null,
}) {
  let absDist = path.resolve(distDir);
  const normPrefix = mountPrefix
    ? '/' + mountPrefix.replace(/^\/+|\/+$/g, '')
    : '';
  const readRules = () => {
    const headersFile = path.join(absDist, '_headers');
    return enforceHeaders && fs.existsSync(headersFile)
      ? parseCloudflareHeaders(fs.readFileSync(headersFile, 'utf8'))
      : [];
  };
  let parsedRules = readRules();
  // Update and offline tests: deploy another build on the same origin, or drop every connection (or only some
  // paths) like a lost network, for the page and its Service Worker alike.
  let networkDown = false;
  const failPaths = new Set();

  const requests = [];

  const server = http.createServer((req, res) => {
    if (networkDown || failPaths.has(new URL(req.url || '/', `http://${host}`).pathname)) {
      req.socket.destroy();
      return;
    }
    const reqUrl = new URL(req.url || '/', `http://${host}`);
    let pathname = decodeURIComponent(reqUrl.pathname);

    if (normPrefix) {
      if (pathname === normPrefix) {
        res.writeHead(302, { Location: `${normPrefix}/` });
        res.end();
        return;
      }
      if (!pathname.startsWith(`${normPrefix}/`)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      pathname = pathname.slice(normPrefix.length) || '/';
    }

    requests.push({ method: req.method, pathname, ts: Date.now() });

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidate = path.resolve(absDist, rel);
    if (!candidate.startsWith(absDist + path.sep) && candidate !== absDist) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let filePath = candidate;
    let effectiveHeaderPath = pathname;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      const ext = path.extname(rel);
      if (!ext) {
        filePath = path.join(absDist, 'index.html');
        effectiveHeaderPath = '/index.html';
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const defaultMime = MIME_BY_EXT[ext] || 'application/octet-stream';
    const merged = resolveMergedHeaders(parsedRules, effectiveHeaderPath);
    const headers = {
      'Content-Type': defaultMime,
      ...merged,
      ...(extraHeaders || {}),
    };

    const body = fs.readFileSync(filePath);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const baseUrl = `http://${host}:${actualPort}${normPrefix}`;

  return {
    server,
    port: actualPort,
    baseUrl,
    origin: `http://${host}:${actualPort}`,
    get rules() {
      return parsedRules;
    },
    requests,
    /** Serve another build from now on (a new deployment on the same origin). */
    setDistDir: (dir) => {
      absDist = path.resolve(dir);
      parsedRules = readRules();
    },
    /** true: every request fails like a lost connection. */
    setNetworkDown: (down) => {
      networkDown = Boolean(down);
    },
    failPaths,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/**
 * Tiny loopback canary target server: records every hit so CSP negative tests prove
 * BOTH browser `securitypolicyviolation` AND zero actual network hits on the target!
 */
export async function startCanaryTargetServer(host = '127.0.0.1') {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url, origin: req.headers.origin || null, ts: Date.now() });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({ canary: true }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    port,
    url: `http://${host}:${port}`,
    hits,
    resetHits() {
      hits.length = 0;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
