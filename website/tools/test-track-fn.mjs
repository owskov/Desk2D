#!/usr/bin/env node
// Unit tests for website/functions/api/track.js (consent-gated first-party analytics endpoint).
import assert from 'node:assert/strict';
import { onRequest, onRequestOptions, onRequestPost } from '../functions/api/track.js';

function makeMockBucket() {
  const items = new Map();
  return {
    items,
    async put(key, value) {
      items.set(key, JSON.parse(String(value)));
    },
  };
}

// 1) Rejects disallowed cross-origin POST
{
  const req = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'pageview', path: '/' }),
  });
  const res = await onRequestPost({ request: req, env: {} });
  assert.equal(res.status, 403);
}

// 2) Rejects unsupported event name
{
  const req = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'keylogger', path: '/' }),
  });
  const res = await onRequestPost({ request: req, env: {} });
  assert.equal(res.status, 400);
}

// 3) Rejects oversized payload
{
  const req = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'pageview', path: '/', label: 'x'.repeat(3000) }),
  });
  const res = await onRequestPost({ request: req, env: {} });
  assert.equal(res.status, 413);
}

// 4) Accepts valid event, scrubs query strings & referrer path, writes to R2 under analytics/YYYY-MM-DD/
{
  const bucket = makeMockBucket();
  const req = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: {
      Origin: 'https://desk2d.com',
      'Content-Type': 'application/json',
      'CF-IPCountry': 'DK',
    },
    body: JSON.stringify({
      event: 'youtube_click',
      path: '/da/?utm_source=secret#frag',
      lang: 'da',
      label: 'tour-3min',
      referrer: 'https://www.youtube.com/watch?v=abc123&token=secret',
      sid: 'a1b2c3d4e5f60708',
      vw: 1440,
    }),
  });
  const res = await onRequestPost({ request: req, env: { FEEDBACK_BUCKET: bucket } });
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(bucket.items.size, 1);
  const [[key, rec]] = [...bucket.items.entries()];
  assert.match(key, /^analytics\/\d{4}-\d{2}-\d{2}\/\d{2}\//);
  assert.equal(rec.event, 'youtube_click');
  assert.equal(rec.path, '/da/');
  assert.equal(rec.lang, 'da');
  assert.equal(rec.label, 'tour-3min');
  assert.equal(rec.refHost, 'www.youtube.com');
  assert.equal(rec.sid, 'a1b2c3d4e5f60708');
  assert.equal(rec.vp, 'desktop');
  assert.equal(rec.country, 'DK');
}

// 5) OPTIONS preflight & GET rejection
{
  const optRes = await onRequestOptions({
    request: new Request('https://desk2d.com/api/track', { method: 'OPTIONS', headers: { Origin: 'https://desk2d.com' } }),
    env: {},
  });
  assert.equal(optRes.status, 204);
  const getRes = await onRequest();
  assert.equal(getRes.status, 405);
}

console.log('✔ /api/track function tests passed (5/5)');
