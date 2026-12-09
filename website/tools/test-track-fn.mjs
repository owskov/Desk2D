#!/usr/bin/env node
// Unit tests for website/functions/api/track.js (consent-gated first-party analytics & opt-in update stats).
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

function attachCf(req, cf) {
  Object.defineProperty(req, 'cf', { value: cf, configurable: true });
  return req;
}

// 1) Rejects disallowed cross-origin POST & OPTIONS
{
  const req = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'pageview', path: '/' }),
  });
  const res = await onRequestPost({ request: req, env: {} });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);

  const optBad = await onRequestOptions({
    request: new Request('https://desk2d.com/api/track', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
    env: {},
  });
  assert.equal(optBad.status, 403);
}

// 2) Rejects unsupported event name & non-object JSON
{
  const req = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'keylogger', path: '/' }),
  });
  const res = await onRequestPost({ request: req, env: {} });
  assert.equal(res.status, 400);

  const arrReq = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify(['app_update_started']),
  });
  const arrRes = await onRequestPost({ request: arrReq, env: {} });
  assert.equal(arrRes.status, 400);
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

// 4) Accepts valid website event, scrubs query strings & referrer path, writes to R2 under analytics/YYYY-MM-DD/HH/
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

// 5) Accepts valid app_update_completed from all Tauri origins & desk2d.com/app/, stores ONLY allowlisted fields + CF country/region/timezone
{
  for (const origin of [
    'http://tauri.localhost',
    'https://tauri.localhost',
    'tauri://localhost',
    'https://app.desk2d.com',
    'https://desk2d.com',
  ]) {
    const optRes = await onRequestOptions({
      request: new Request('https://desk2d.com/api/track', { method: 'OPTIONS', headers: { Origin: origin } }),
      env: {},
    });
    assert.equal(optRes.status, 204, `OPTIONS should accept ${origin}`);
    assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), origin);

    const bucket = makeMockBucket();
    const req = attachCf(
      new Request('https://desk2d.com/api/track', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 SecretBrowser/99.0',
          'CF-Connecting-IP': '203.0.113.42',
        },
        body: JSON.stringify({
          event: 'app_update_completed',
          trigger: 'auto',
          runtime: 'tauri',
          bundleKind: 'nsis',
          os: 'windows',
          arch: 'x64',
          fromVersion: 'v1.0.0-beta.6+local',
          toVersion: '1.0.0-beta.7',
          lang: 'da',
          vw: 1440,
          // Injected PII / unknown fields must NEVER be stored!
          email: 'user@example.com',
          ip: '203.0.113.42',
          drawingFile: '/workspace/client/SecretPlan.dwg',
          userAgent: 'ShouldBeIgnored',
          errorCode: 'download-failed', // ignored on non-failure event
        }),
      }),
      {
        country: 'dk',
        regionCode: '84',
        region: 'Capital Region',
        city: 'Copenhagen',
        postalCode: '2100',
        latitude: '55.70',
        longitude: '12.57',
        timezone: 'Europe/Copenhagen',
      },
    );

    const res = await onRequestPost({ request: req, env: { FEEDBACK_BUCKET: bucket } });
    assert.equal(res.status, 202, `POST app_update_completed should succeed for ${origin}`);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(res.headers.get('Set-Cookie'), null);
    assert.equal(bucket.items.size, 1);

    const [[key, rec]] = [...bucket.items.entries()];
    assert.match(key, /^analytics\/\d{4}-\d{2}-\d{2}\/\d{2}\//);
    assert.equal(rec.event, 'app_update_completed');
    assert.equal(rec.trigger, 'auto');
    assert.equal(rec.runtime, 'tauri');
    assert.equal(rec.bundleKind, 'nsis');
    assert.equal(rec.os, 'windows');
    assert.equal(rec.arch, 'x64');
    assert.equal(rec.fromVersion, '1.0.0-beta.6');
    assert.equal(rec.toVersion, '1.0.0-beta.7');
    assert.equal(rec.lang, 'da');
    assert.equal(rec.vp, 'desktop');
    assert.equal(rec.country, 'DK');
    assert.equal(rec.region, '84');
    assert.equal(rec.timezone, 'Europe/Copenhagen');

    // PII-free storage verification: no city, postalCode, coords, IP, UA, email, filenames, or errorCode
    assert.equal('errorCode' in rec, false);
    assert.equal('email' in rec, false);
    assert.equal('ip' in rec, false);
    assert.equal('drawingFile' in rec, false);
    assert.equal('userAgent' in rec, false);
    assert.equal('city' in rec, false);
    assert.equal('postalCode' in rec, false);
    assert.equal('latitude' in rec, false);
    assert.equal('longitude' in rec, false);
    const serialized = JSON.stringify(rec);
    assert.equal(serialized.includes('203.0.113.42'), false);
    assert.equal(serialized.includes('SecretBrowser'), false);
    assert.equal(serialized.includes('Copenhagen') && !serialized.includes('Europe/Copenhagen'), false);
    assert.equal(serialized.includes('SecretPlan'), false);
    assert.equal(serialized.includes('user@example.com'), false);
  }
}

// 6) App-only origins (Tauri / app.desk2d.com) are rejected for website-only events like pageview
{
  const bucket = makeMockBucket();
  for (const origin of ['http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost', 'https://app.desk2d.com']) {
    const req = new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'pageview', path: '/' }),
    });
    const res = await onRequestPost({ request: req, env: { FEEDBACK_BUCKET: bucket } });
    assert.equal(res.status, 403, `Website event pageview must be rejected from app-only origin ${origin}`);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.equal(bucket.items.size, 0);
}

// 7) Sanitizes app_update_failed errorCode and rejects invalid SemVer / unknown enums / weird timezone
{
  const bucket = makeMockBucket();
  const req = attachCf(
    new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'tauri://localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_update_failed',
        trigger: 'manual',
        runtime: 'evil-runtime',
        bundleKind: 'exe-hack',
        os: 'solaris',
        arch: 'sparc',
        fromVersion: '/workspace/client/v1.0.0',
        toVersion: '01.0.0',
        lang: 'fr',
        vw: 500,
        errorCode: 'Error at /workspace/client/app.ts:42',
      }),
    }),
    {
      country: 'INVALID',
      region: 'North<script>alert(1)</script>',
      timezone: 'Europe/Berlin; DROP TABLE',
    },
  );
  const res = await onRequestPost({ request: req, env: { FEEDBACK_BUCKET: bucket } });
  assert.equal(res.status, 202);
  const [[, rec]] = [...bucket.items.entries()];
  assert.equal(rec.event, 'app_update_failed');
  assert.equal(rec.trigger, 'manual');
  assert.equal(rec.runtime, 'unknown');
  assert.equal(rec.bundleKind, 'unknown');
  assert.equal(rec.os, 'unknown');
  assert.equal(rec.arch, 'unknown');
  assert.equal(rec.fromVersion, '');
  assert.equal(rec.toVersion, '');
  assert.equal(rec.lang, '');
  assert.equal(rec.vp, 'mobile');
  assert.equal(rec.country, '');
  assert.equal(rec.region, 'Northscriptalert1script');
  assert.equal(rec.timezone, '');
  assert.equal(rec.errorCode, 'generic');

  // Known errorCode passes through cleanly
  const bucket2 = makeMockBucket();
  const req2 = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event: 'app_update_failed',
      trigger: 'manual',
      runtime: 'web',
      bundleKind: 'pwa',
      os: 'macos',
      arch: 'arm64',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
      lang: 'en',
      vw: 800,
      errorCode: 'sw-not-ready',
    }),
  });
  const res2 = await onRequestPost({ request: req2, env: { FEEDBACK_BUCKET: bucket2 } });
  assert.equal(res2.status, 202);
  const [[, rec2]] = [...bucket2.items.entries()];
  assert.equal(rec2.errorCode, 'sw-not-ready');
  assert.equal(rec2.vp, 'tablet');
  assert.equal(rec2.bundleKind, 'pwa');
  assert.equal(rec2.os, 'macos');
  assert.equal(rec2.arch, 'arm64');
}

// 8) OPTIONS preflight & GET rejection
{
  const optRes = await onRequestOptions({
    request: new Request('https://desk2d.com/api/track', { method: 'OPTIONS', headers: { Origin: 'https://desk2d.com' } }),
    env: {},
  });
  assert.equal(optRes.status, 204);
  const getRes = await onRequest();
  assert.equal(getRes.status, 405);
}

// 9) Accepts ID-free app_active_ping (DAU/WAU/MAU + platform × channel) from Tauri & desk2d.com, scrubs PII, rejects all-false pings
{
  const badRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'app_active_ping', newDay: false, newWeek: false, newMonth: false }),
    }),
    env: {},
  });
  assert.equal(badRes.status, 400);

  for (const [origin, runtime, bundleKind, os] of [
    ['tauri://localhost', 'tauri', 'dmg', 'macos'],
    ['http://tauri.localhost', 'tauri', 'nsis', 'windows'],
    ['https://desk2d.com', 'web', 'pwa', 'macos'],
    ['https://desk2d.com', 'web', 'pwa', 'ios'],
    ['https://desk2d.com', 'web', 'pwa', 'android'],
    ['https://desk2d.com', 'web', 'pwa', 'chromeos'],
  ]) {
    const bucket = makeMockBucket();
    const req = attachCf(
      new Request('https://desk2d.com/api/track', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.77',
        },
        body: JSON.stringify({
          event: 'app_active_ping',
          newDay: true,
          newWeek: true,
          newMonth: false,
          runtime,
          bundleKind,
          os,
          arch: 'arm64',
          version: 'v1.0.0-beta.8+local',
          lang: 'da',
          vw: 1440,
          sid: 'must-be-dropped',
          userId: 'secret-user',
          drawingFile: 'SecretDrawing.dwg',
        }),
      }),
      { country: 'DK', regionCode: '84', city: 'Aarhus', timezone: 'Europe/Copenhagen' },
    );
    const res = await onRequestPost({ request: req, env: { FEEDBACK_BUCKET: bucket } });
    assert.equal(res.status, 202, `app_active_ping should succeed for ${origin}/${os}`);
    assert.equal(res.headers.get('Set-Cookie'), null);
    assert.equal(bucket.items.size, 1);
    const [[key, rec]] = [...bucket.items.entries()];
    assert.match(key, /^analytics\/\d{4}-\d{2}-\d{2}\/\d{2}\/ping-/);
    assert.equal(rec.event, 'app_active_ping');
    assert.equal(rec.newDay, true);
    assert.equal(rec.newWeek, true);
    assert.equal(rec.newMonth, false);
    assert.equal(rec.runtime, runtime);
    assert.equal(rec.bundleKind, bundleKind);
    assert.equal(rec.os, os);
    assert.equal(rec.arch, 'arm64');
    assert.equal(rec.version, '1.0.0-beta.8');
    assert.equal(rec.lang, 'da');
    assert.equal(rec.country, 'DK');
    // Strict data minimization on default-ON usage counter: no vp, region, timezone, city, sid, userId, IP, or filenames
    assert.equal('vp' in rec, false);
    assert.equal('region' in rec, false);
    assert.equal('timezone' in rec, false);
    assert.equal('sid' in rec, false);
    assert.equal('userId' in rec, false);
    assert.equal('drawingFile' in rec, false);
    assert.equal('city' in rec, false);
    assert.equal(JSON.stringify(rec).includes('198.51.100.77'), false);
    assert.equal(JSON.stringify(rec).includes('Europe/Copenhagen'), false);
  }
}

// 10) app_active_ping returns retryable 503 when R2 bucket is missing or put() throws so period markers are not lost
{
  const makeUsageReq = () =>
    new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_active_ping',
        newDay: true,
        newWeek: true,
        newMonth: true,
        runtime: 'web',
        bundleKind: 'pwa',
        os: 'macos',
        arch: 'arm64',
        version: '1.0.0-beta.8',
        lang: 'en',
      }),
    });

  const missingBucketRes = await onRequestPost({ request: makeUsageReq(), env: {} });
  assert.equal(missingBucketRes.status, 503);
  const missingBody = await missingBucketRes.json();
  assert.equal(missingBody.ok, false);
  assert.equal(missingBody.error, 'storage_unavailable');

  const failingBucket = {
    async put() {
      throw new Error('R2 transient failure');
    },
  };
  const failedWriteRes = await onRequestPost({
    request: makeUsageReq(),
    env: { FEEDBACK_BUCKET: failingBucket },
  });
  assert.equal(failedWriteRes.status, 503);
  const failedBody = await failedWriteRes.json();
  assert.equal(failedBody.ok, false);
  assert.equal(failedBody.error, 'storage_write_failed');
}

console.log('✔ /api/track function tests passed (10/10)');
