#!/usr/bin/env node
// Tiny local preview server for website/dist that also applies the rules from _headers,
// so the Content-Security-Policy is exercised exactly like on Cloudflare Pages.
//   node serve.mjs [port]   (default 8788)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveHeaders, parseHeaders } from './tools/headers.mjs';
import { onRequestOptions as feedbackOptions, onRequestPost as feedbackPost } from './functions/api/feedback.js';
import { onRequest as dlRequest } from './functions/dl/[target].js';
import { onRequest as goRequest } from './functions/go/[slug].js';

const SITE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(SITE_DIR, 'dist');
const LOCAL_INBOX = path.join(SITE_DIR, '.feedback-inbox');
const PORT = Number(process.argv[2] || process.env.PORT || 8788);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8', '.woff2': 'font/woff2',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.wasm': 'application/wasm', '.zip': 'application/zip', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

const rules = parseHeaders(fs.readFileSync(path.join(ROOT, '_headers'), 'utf8'));

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const dlMatch = url.pathname.match(/^\/dl\/([^/]+)$/);
  if (dlMatch) {
    const webReq = new Request(url.href, { method: req.method });
    const webRes = dlRequest({ request: webReq, params: { target: decodeURIComponent(dlMatch[1]) } });
    const outHeaders = Object.fromEntries(webRes.headers.entries());
    res.writeHead(webRes.status, outHeaders);
    res.end(req.method === 'HEAD' ? undefined : Buffer.from(await webRes.arrayBuffer()));
    return;
  }
  const goMatch = url.pathname.match(/^\/go\/([^/]+)$/);
  if (goMatch) {
    const webReq = new Request(url.href, { method: req.method });
    const webRes = goRequest({ request: webReq, params: { slug: decodeURIComponent(goMatch[1]) } });
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    res.end();
    return;
  }
  if (url.pathname === '/api/feedback' && (req.method === 'POST' || req.method === 'OPTIONS')) {
    try {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 16 * 1024 * 1024) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Payload too large.' }));
          return;
        }
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(', '));
        else if (v !== undefined) headers.set(k, v);
      }
      const webReq = new Request(url.href, {
        method: req.method,
        headers,
        body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
      });
      const localEnv = {
        ALLOW_LOCAL_DEV: 'true',
        FEEDBACK_BUCKET: {
          put: async (key, data) => {
            const outPath = path.join(LOCAL_INBOX, ...key.split('/'));
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
            fs.writeFileSync(outPath, buf);
          },
        },
      };
      const webRes = req.method === 'OPTIONS'
        ? await feedbackOptions({ request: webReq, env: localEnv })
        : await feedbackPost({ request: webReq, env: localEnv });
      const outHeaders = Object.fromEntries(webRes.headers.entries());
      res.writeHead(webRes.status, outHeaders);
      res.end(Buffer.from(await webRes.arrayBuffer()));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Local feedback handler error' }));
    }
    return;
  }
  let file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    // Like Pages: /app -> /app/ so the app's relative asset paths resolve
    if (!url.pathname.endsWith('/')) { res.writeHead(308, { Location: `${url.pathname}/${url.search}` }).end(); return; }
    file = path.join(file, 'index.html');
  }
  let status = 200;
  if (!fs.existsSync(file)) { file = path.join(ROOT, '404.html'); status = 404; }
  for (const [k, v] of effectiveHeaders(rules, url.pathname)) {
    // HSTS / upgrade-insecure-requests are meaningless (and harmful) on plain-http localhost
    if (k === 'strict-transport-security') continue;
    res.setHeader(k, k === 'content-security-policy' ? v.replace(/;\s*upgrade-insecure-requests/g, '') : v);
  }
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range && status === 200) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Number(range[2]) : stat.size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`Desk2D site preview: http://127.0.0.1:${PORT}/`));
