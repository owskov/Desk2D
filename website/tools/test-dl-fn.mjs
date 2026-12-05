#!/usr/bin/env node
// Unit test suite for Cloudflare Pages Function `functions/dl/[target].js`.
// Zero dependencies; verifies allowlisted 302 redirects, zero cookies, no-store headers,
// open-redirect resistance, unknown-target 404s, method checks, and parity with site.config.json.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onRequest, onRequestGet, onRequestHead, resolveDownloadTarget } from '../functions/dl/[target].js';
import { DOWNLOAD_TARGETS } from '../functions/dl/targets.js';

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(fs.readFileSync(path.join(SITE, 'site.config.json'), 'utf8'));

// 1) Targets match site.config.json
assert.equal(DOWNLOAD_TARGETS['win-setup'], config.downloads.primary.url, 'win-setup must match primary.url');
assert.equal(DOWNLOAD_TARGETS['win-portable'], config.downloads.installer.url, 'win-portable must match installer.url');
assert.equal(DOWNLOAD_TARGETS['win-setup-sha256'], config.downloads.primary.sha256Url, 'win-setup-sha256 must match primary.sha256Url');
assert.equal(DOWNLOAD_TARGETS['win-portable-sha256'], config.downloads.installer.sha256Url, 'win-portable-sha256 must match installer.sha256Url');
assert.equal(DOWNLOAD_TARGETS.source, config.downloads.primary.sourceUrl, 'source must match primary.sourceUrl');

// 2) Valid GET returns 302 with strict no-store, no-referrer, noindex, zero cookies
{
  const res = onRequestGet({
    request: new Request('https://desk2d.com/dl/win-setup', { method: 'GET' }),
    params: { target: 'win-setup' },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), config.downloads.primary.url);
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store');
  assert.match(res.headers.get('Cache-Control') || '', /no-store/i);
  assert.match(res.headers.get('X-Robots-Tag') || '', /noindex/i);
}

// 3) Valid HEAD returns 302 with matching Location
{
  const res = onRequestHead({
    request: new Request('https://desk2d.com/dl/win-portable', { method: 'HEAD' }),
    params: { target: 'win-portable' },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), config.downloads.installer.url);
  assert.equal(res.headers.get('Set-Cookie'), null);
}

// 4) Unknown, prototype-pollution, path-traversal, and URL injection targets return 404
for (const bad of ['', 'unknown', '__proto__', 'constructor', 'toString', '../app/', 'https://evil.example', 'win-setup?x=1']) {
  assert.equal(resolveDownloadTarget(bad), null, `Expected null for bad target "${bad}"`);
  const res = onRequestGet({
    request: new Request('https://desk2d.com/dl/bad', { method: 'GET' }),
    params: { target: bad },
  });
  assert.equal(res.status, 404, `Expected 404 for "${bad}"`);
  assert.equal(res.headers.get('Location'), null);
  assert.equal(res.headers.get('Set-Cookie'), null);
}

// 5) Non-GET/HEAD returns 405
{
  const res = onRequest({
    request: new Request('https://desk2d.com/dl/win-setup', { method: 'POST' }),
    params: { target: 'win-setup' },
  });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
}

// 6) Non-HTTPS destination in custom map is rejected defensively
assert.equal(resolveDownloadTarget('evil', { evil: 'javascript:alert(1)' }), null);
assert.equal(resolveDownloadTarget('evil', { evil: 'http://insecure.example/a.exe' }), null);

console.log('✔ All /dl/:target Cloudflare Pages Function tests passed');
