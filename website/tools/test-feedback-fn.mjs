#!/usr/bin/env node
// Unit test suite for the Cloudflare Pages Function `functions/api/feedback.js`.
// Zero dependencies; exercises validation, honeypot, CORS, size/extension caps, 503 fallback, and R2 mock storage.
import assert from 'node:assert/strict';
import { onRequestOptions, onRequestPost } from '../functions/api/feedback.js';

function makeFormReq(fields, files = [], origin = 'https://desk2d.com') {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) {
    fd.append('file', new File([f.bytes], f.name, { type: f.type || 'application/octet-stream' }));
  }
  const headers = new Headers();
  if (origin) headers.set('Origin', origin);
  return new Request('https://desk2d.com/api/feedback', { method: 'POST', headers, body: fd });
}

// 1) OPTIONS preflight allows desk2d.com and rejects unknown origin
{
  const okRes = await onRequestOptions({
    request: new Request('https://desk2d.com/api/feedback', { method: 'OPTIONS', headers: { Origin: 'https://desk2d.com' } }),
    env: {},
  });
  assert.equal(okRes.status, 204);
  assert.equal(okRes.headers.get('Access-Control-Allow-Origin'), 'https://desk2d.com');

  const badRes = await onRequestOptions({
    request: new Request('https://desk2d.com/api/feedback', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
    env: {},
  });
  assert.equal(badRes.headers.get('Access-Control-Allow-Origin'), null);
}

// 2) Rejects foreign origin POST
{
  const res = await onRequestPost({
    request: makeFormReq({ kind: 'bug', description: 'test' }, [], 'https://evil.example'),
    env: {},
  });
  assert.equal(res.status, 403);
}

// 3) Silent honeypot drop without touching R2
{
  let putCalled = false;
  const res = await onRequestPost({
    request: makeFormReq({ kind: 'bug', description: 'spam', website: 'http://spam.bot' }),
    env: { FEEDBACK_BUCKET: { put: async () => { putCalled = true; } } },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(putCalled, false);
}

// 4) Returns 503 with fallback flag when no backend is configured
{
  const res = await onRequestPost({
    request: makeFormReq({ kind: 'bug', category: 'dwg-dxf-import', description: 'Hatch missing' }),
    env: {},
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.fallback, true);
}

// 5) Rejects disallowed executable extensions
{
  const res = await onRequestPost({
    request: makeFormReq(
      { kind: 'bug', description: 'trying exe' },
      [{ name: 'bad.exe', bytes: new Uint8Array([1, 2, 3]) }],
    ),
    env: { FEEDBACK_BUCKET: { put: async () => {} } },
  });
  assert.equal(res.status, 400);
}

// 6) Stores valid report + ZIP attachment in R2 and returns D2D-YYYYMMDD-XXXXXX id with zero cookies
{
  const stored = new Map();
  const res = await onRequestPost({
    request: makeFormReq(
      {
        kind: 'bug',
        category: 'dwg-dxf-import',
        description: 'Arcs flip on AC1032 import',
        source: 'in-app',
        diagnostics: JSON.stringify({ app: { version: '1.0.0' } }),
      },
      [{ name: 'Desk2D-bug-2026.zip', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), type: 'application/zip' }],
    ),
    env: {
      FEEDBACK_BUCKET: {
        put: async (key, data) => {
          stored.set(key, data);
        },
      },
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Set-Cookie'), null);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.match(body.id, /^D2D-\d{8}-[A-F0-9]{6}$/);
  assert.deepEqual(body.delivered, ['r2']);
  assert.equal(stored.size, 2);
  const keys = [...stored.keys()];
  assert.ok(keys.some((k) => k.endsWith('/1-Desk2D-bug-2026.zip')));
  assert.ok(keys.some((k) => k.endsWith('/report.json')));
}

console.log('✔ functions/api/feedback.js passed all 6 tests');
