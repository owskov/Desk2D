#!/usr/bin/env bash
# Desk2D Portable Localhost Launcher for macOS & Linux (GPL-3.0-or-later)
# Serves the static dist/ bundle strictly on 127.0.0.1 with matching CSP & security headers.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="${DESK2D_DIST_DIR:-$REPO_ROOT/dist}"
PORT="${DESK2D_PORT:-0}"
SMOKE_TEST=0

for arg in "$@"; do
  case "$arg" in
    --smoke-test|-SmokeTest) SMOKE_TEST=1 ;;
    --port=*) PORT="${arg#*=}" ;;
    --dist=*) DIST_DIR="${arg#*=}" ;;
  esac
done

if [ ! -f "$DIST_DIR/index.html" ]; then
  echo "Desk2D error: built frontend not found at $DIST_DIR/index.html. Run 'npm run build' first." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Desk2D error: Node.js >= 20 is required to run the portable macOS/Linux launcher." >&2
  exit 1
fi

exec node - "$DIST_DIR" "$PORT" "$SMOKE_TEST" <<'NODE_EOF'
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const distDir = fs.realpathSync(path.resolve(process.argv[2]));
const indexReal = fs.realpathSync(path.join(distDir, 'index.html'));
const requestedPort = Number(process.argv[3]) || 0;
const smokeTest = process.argv[4] === '1';

const isContainedRealPath = (candidatePath) => {
  try {
    const real = fs.realpathSync(candidatePath);
    const rel = path.relative(distDir, real);
    return !rel.startsWith('..') && !path.isAbsolute(rel) ? real : null;
  } catch {
    return null;
  }
};

if (!isContainedRealPath(indexReal)) {
  console.error('Desk2D error: index.html escapes dist directory via symlink.');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

let boundPort = 0;

const server = http.createServer((req, res) => {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  const host = String(req.headers.host || '').toLowerCase();
  const allowedHosts = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);
  if (!allowedHosts.has(host)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden Host');
    return;
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (urlPath.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const full = path.resolve(distDir, rel);
  const relFromDist = path.relative(distDir, full);
  if (relFromDist.startsWith('..') || path.isAbsolute(relFromDist)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let target = null;
  if (fs.existsSync(full)) {
    const canonical = isContainedRealPath(full);
    if (!canonical) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    try {
      if (fs.statSync(canonical).isFile()) target = canonical;
    } catch {
      target = null;
    }
  }
  if (!target) {
    // Only fall back to index.html for extensionless SPA routes, not missing static assets
    if (path.extname(rel)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    target = indexReal;
  }

  const ext = path.extname(target).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(target);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
});

server.listen(requestedPort, '127.0.0.1', () => {
  const addr = server.address();
  boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const baseUrl = `http://127.0.0.1:${boundPort}/`;
  if (smokeTest) {
    const check = (pathSuffix, headers, expectedStatus) =>
      new Promise((resolve) => {
        const req = http.request(
          { hostname: '127.0.0.1', port: boundPort, path: pathSuffix, method: 'GET', headers },
          (resp) => {
            const csp = String(resp.headers['content-security-policy'] || '');
            resp.resume();
            resp.on('end', () => resolve({ status: resp.statusCode, csp }));
          },
        );
        req.on('error', () => resolve({ status: 0, csp: '' }));
        req.end();
      });
    const probeNonce = crypto.randomBytes(8).toString('hex');
    const symlinkProbeName = `.__desk2d_smoke_escape_${probeNonce}__`;
    const symlinkProbePath = path.join(distDir, symlinkProbeName);
    const outsideProbePath = path.resolve(distDir, '..', `.__desk2d_smoke_outside_${probeNonce}__`);
    let symlinkCreated = false;
    let symlinkRequestPath = `/${symlinkProbeName}`;
    let outsideCreated = false;
    try {
      const existingOutside = path.resolve(distDir, '..', 'package.json');
      let targetOutside = existingOutside;
      if (!fs.existsSync(targetOutside)) {
        fs.writeFileSync(outsideProbePath, 'probe', { encoding: 'utf8', flag: 'wx' });
        outsideCreated = true;
        targetOutside = outsideProbePath;
      }
      try {
        fs.symlinkSync(targetOutside, symlinkProbePath);
        symlinkCreated = true;
      } catch (err) {
        if (process.platform === 'win32' && err && err.code === 'EPERM') {
          fs.symlinkSync(path.dirname(targetOutside), symlinkProbePath, 'junction');
          symlinkRequestPath = `/${symlinkProbeName}/${path.basename(targetOutside)}`;
          symlinkCreated = true;
        }
      }
    } catch {}
    Promise.all([
      check('/', { Host: `127.0.0.1:${boundPort}` }, 200),
      check('/%E0%A4%A', { Host: `127.0.0.1:${boundPort}` }, 400),
      check('/', { Host: 'evil.example' }, 403),
      symlinkCreated
        ? check(symlinkRequestPath, { Host: `127.0.0.1:${boundPort}` }, 403)
        : Promise.resolve({ status: 0, csp: '' }),
    ]).then(([rOk, rBad, rHost, rSym]) => {
      if (symlinkCreated) {
        try { fs.unlinkSync(symlinkProbePath); } catch {
          try { fs.rmdirSync(symlinkProbePath); } catch {}
        }
      }
      if (outsideCreated) {
        try { fs.unlinkSync(outsideProbePath); } catch {}
      }
      const pass =
        rOk.status === 200 &&
        rOk.csp.includes("'wasm-unsafe-eval'") &&
        rBad.status === 400 &&
        rHost.status === 403 &&
        symlinkCreated &&
        rSym.status === 403;
      if (!pass) {
        console.error('Desk2D POSIX smoke-test failed:', { rOk, rBad, rHost, symlinkCreated, rSym });
      }
      server.close(() => process.exit(pass ? 0 : 1));
    });
    return;
  }
  console.log(`Desk2D running locally at ${baseUrl} (Ctrl+C to quit)`);
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(opener, [baseUrl], { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    console.warn(`Desk2D: could not launch "${opener}" automatically; open ${baseUrl} in your browser.`);
  });
  child.unref();
});
NODE_EOF
