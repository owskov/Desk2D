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

// Keep Turkish pageviews and actions distinct from English in consented website statistics.
for (const event of ['pageview', 'cta_launch_app', 'cta_download']) {
  const bucket = makeMockBucket();
  const request = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, path: '/tr/?private=1', lang: 'tr' }),
  });
  const res = await onRequestPost({ request, env: { FEEDBACK_BUCKET: bucket } });
  assert.equal(res.status, 202);
  const [rec] = bucket.items.values();
  assert.equal(rec.path, '/tr/');
  assert.equal(rec.lang, 'tr');
  assert.equal(rec.event, event);
}

// Simplified Chinese pageviews and actions are kept apart in the same way.
for (const event of ['pageview', 'cta_launch_app', 'cta_download', 'lang_switch']) {
  const bucket = makeMockBucket();
  const request = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, path: '/zh/?private=1', lang: 'zh', label: 'zh-browser' }),
  });
  const res = await onRequestPost({ request, env: { FEEDBACK_BUCKET: bucket } });
  assert.equal(res.status, 202);
  const [rec] = bucket.items.values();
  assert.equal(rec.path, '/zh/');
  assert.equal(rec.lang, 'zh');
  assert.equal(rec.event, event);
}
// German, Spanish and Brazilian Portuguese introduction pages store their primary language.
for (const [pagePath, lang] of [['/de/', 'de'], ['/es/', 'es'], ['/pt-br/', 'pt']]) {
  const track = pagePath.slice(1, -1);
  for (const [event, label] of [['pageview', ''], ['cta_launch_app', `${track}-browser`], ['cta_download', `${track}-windows`], ['lang_switch', 'tr']]) {
    const bucket = makeMockBucket();
    const request = new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, path: `${pagePath}?private=1`, lang, label }),
    });
    const res = await onRequestPost({ request, env: { FEEDBACK_BUCKET: bucket } });
    assert.equal(res.status, 202);
    const [rec] = bucket.items.values();
    assert.equal(rec.path, pagePath);
    assert.equal(rec.lang, lang);
    assert.equal(rec.event, event);
    if (label) assert.equal(rec.label, label);
  }
}
// The page's own language tag is not a stored language value.
{
  const bucket = makeMockBucket();
  const request = new Request('https://desk2d.com/api/track', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'pageview', path: '/zh/', lang: 'zh-Hans' }),
  });
  const res = await onRequestPost({ request, env: { FEEDBACK_BUCKET: bucket } });
  assert.equal(res.status, 202);
  assert.equal([...bucket.items.values()][0].lang, '');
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
        lang: 'xx',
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

// 11) Accepts valid ID-free app_usage_summary from Tauri & desk2d.com, scrubs PII/unknown keys/geo, enforces strict canonical allowlists
{
  const todayUtc = new Date().toISOString().slice(0, 10);
  for (const [origin, runtime, os] of [
    ['http://tauri.localhost', 'tauri', 'windows'],
    ['tauri://localhost', 'tauri', 'macos'],
    ['https://desk2d.com', 'web', 'linux'],
  ]) {
    const bucket = makeMockBucket();
    const req = attachCf(
      new Request('https://desk2d.com/api/track', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.88',
        },
        body: JSON.stringify({
          event: 'app_usage_summary',
          day: todayUtc,
          runtime,
          os,
          version: 'v1.0.0-beta.8+dev',
          lang: 'da',
          cont: true,
          ctx: { preview: true, theme: 'light', units: 'mm', size: 'l', sample: 2 },
          g: { core_drafting: 12, nesting_2d: 3, evil_group: 99, __proto__: 7, constructor: 4 },
          c: {
            LINE: 8,
            NEST: 3,
            SECRET_CUSTOM_MACRO: 9,
            'C:\\secret\\file.dwg': 5,
            lowercase_bad: 4,
            TRIM: true,
            ARC: '5',
          },
          of: { dxf: 2, dwg: 1, secret_ext: 7 },
          ef: { pdf: 1, dxf: 2, exe: 9 },
          h: { '2d-sheet-nesting': 1, 'scripts-lisp': 2, 'command-aliases': 1, 'non-existent-secret': 2 },
          so: { nesting: 2, evilModal: 4 },
          sd: { nesting: 1 },
          se: { cli_unknown_cmd: 3, raw_error_stack: 5 },
          in: { ribbon: 9, cli: 4, keylogger: 10 },
          nr: ['g:nesting_2d', 'c:NEST', 'c:SECRET_CUSTOM_MACRO', 'c:CIRCLE', 'h:not-allowed', 'g:nesting_2d'],
          // Must all be dropped:
          country: 'DK',
          region: '84',
          sid: 'should-drop',
          userId: 'secret-user',
          drawingFile: 'Secret.dwg',
        }),
      }),
      { country: 'DK', regionCode: '84', city: 'Aarhus', timezone: 'Europe/Copenhagen' },
    );

    const res = await onRequestPost({ request: req, env: { FEEDBACK_BUCKET: bucket } });
    assert.equal(res.status, 202, `app_usage_summary should succeed for ${origin}`);
    assert.equal(res.headers.get('Set-Cookie'), null);
    assert.equal(bucket.items.size, 1);

    const [[key, rec]] = [...bucket.items.entries()];
    assert.match(key, /^analytics\/\d{4}-\d{2}-\d{2}\/\d{2}\/usage-/);
    assert.equal(rec.event, 'app_usage_summary');
    assert.equal(rec.day, todayUtc);
    assert.equal(rec.runtime, runtime);
    assert.equal(rec.os, os);
    assert.equal(rec.version, '1.0.0-beta.8');
    assert.equal(rec.lang, 'da');
    assert.equal(rec.cont, true);
    assert.deepEqual(rec.ctx, { preview: true, theme: 'light', units: 'mm', size: 'l', sample: 2 });
    assert.deepEqual(rec.g, { core_drafting: 12, nesting_2d: 3 });
    // Non-canonical uppercase macro + booleans + string counts MUST be rejected!
    assert.deepEqual(rec.c, { LINE: 8, NEST: 3 });
    assert.deepEqual(rec.of, { dxf: 2, dwg: 1 });
    assert.deepEqual(rec.ef, { dxf: 2, pdf: 1 });
    assert.deepEqual(rec.h, { 'scripts-lisp': 2, '2d-sheet-nesting': 1, 'command-aliases': 1 });
    assert.deepEqual(rec.so, { nesting: 2 });
    assert.deepEqual(rec.sd, { nesting: 1 });
    assert.deepEqual(rec.se, { cli_unknown_cmd: 3 });
    assert.deepEqual(rec.in, { ribbon: 9, cli: 4 });
    // nr retains ONLY allowlisted tokens actually present in rec[cat] (drops c:CIRCLE and c:SECRET_CUSTOM_MACRO)
    assert.deepEqual(rec.nr, ['g:nesting_2d', 'c:NEST']);
    // Strict minimization: no geo, no IP, no IDs, no filenames
    assert.equal('country' in rec, false);
    assert.equal('region' in rec, false);
    assert.equal('timezone' in rec, false);
    assert.equal('sid' in rec, false);
    assert.equal('userId' in rec, false);
    assert.equal('drawingFile' in rec, false);
    assert.equal(JSON.stringify(rec).includes('198.51.100.88'), false);
    assert.equal(JSON.stringify(rec).includes('Secret'), false);
    assert.equal(JSON.stringify(rec).includes('SECRET_CUSTOM_MACRO'), false);
  }
}

// 12) app_usage_summary size limits (2049-4096 B accepted, >4096 B rejected), day clamping, cont:false ignores nr, empty 400, R2 503
{
  const todayUtc = new Date().toISOString().slice(0, 10);
  const bucketMedium = makeMockBucket();
  const mediumRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_usage_summary',
        day: '1999-01-01', // out-of-range day must clamp to server UTC day
        runtime: 'web',
        os: 'windows',
        cont: false,
        nr: ['g:core_drafting'], // ignored when cont === false
        g: { core_drafting: 5 },
        ignoredPadding: 'x'.repeat(2400),
      }),
    }),
    env: { FEEDBACK_BUCKET: bucketMedium },
  });
  assert.equal(mediumRes.status, 202);
  const [[, medRec]] = [...bucketMedium.items.entries()];
  assert.equal(medRec.day, todayUtc);
  assert.equal('nr' in medRec, false);
  assert.equal('ignoredPadding' in medRec, false);

  const emptyRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_usage_summary',
        runtime: 'web',
        os: 'windows',
        cont: false,
        ctx: { preview: false, theme: 'dark', units: 'mm', size: 'empty', sample: 0 },
        g: { not_allowed: 5 },
        c: { CUSTOM_SECRET_MACRO: 3 },
      }),
    }),
    env: { FEEDBACK_BUCKET: makeMockBucket() },
  });
  assert.equal(emptyRes.status, 400);

  const hugeSummaryRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_usage_summary',
        runtime: 'web',
        os: 'windows',
        g: { core_drafting: 1 },
        pad: 'x'.repeat(4500),
      }),
    }),
    env: { FEEDBACK_BUCKET: makeMockBucket() },
  });
  assert.equal(hugeSummaryRes.status, 413);

  const noBucketRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_usage_summary',
        runtime: 'web',
        os: 'windows',
        g: { core_drafting: 1 },
      }),
    }),
    env: {},
  });
  assert.equal(noBucketRes.status, 503);

  // 13) Accepts CORS-safelisted text/plain JSON payload from Tauri on pagehide exit (no preflight)
  const bucketPlain = makeMockBucket();
  const plainRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'http://tauri.localhost', 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        event: 'app_usage_summary',
        day: todayUtc,
        runtime: 'tauri',
        os: 'windows',
        version: '1.0.0-beta.10',
        cont: false,
        g: { core_drafting: 2 },
        c: { LINE: 2 },
      }),
    }),
    env: { FEEDBACK_BUCKET: bucketPlain },
  });
  assert.equal(plainRes.status, 202);
  assert.equal(plainRes.headers.get('Access-Control-Allow-Origin'), 'http://tauri.localhost');
  assert.equal(bucketPlain.items.size, 1);
}

// 14) Website analytics.js suppresses all /api/track beacons on ?notrack=1 (persisting in session cookie) and navigator.webdriver
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const vm = await import('node:vm');
  const { fileURLToPath } = await import('node:url');
  const scriptSrc = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/assets/analytics.js'),
    'utf8',
  );

  const runAnalytics = ({ search = '', hash = '', webdriver = false, cookieMap = new Map([['d2d_consent', 'analytics:1']]), lang = 'en' } = {}) => {
    let beaconCalls = 0;
    let fetchCalls = 0;
    const payloads = [];
    const doc = {
      get cookie() {
        return [...cookieMap.entries()].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
      },
      set cookie(raw) {
        const parts = String(raw).split(';').map((s) => s.trim());
        const eq = parts[0].indexOf('=');
        if (eq <= 0) return;
        const k = parts[0].slice(0, eq);
        const v = decodeURIComponent(parts[0].slice(eq + 1));
        if (parts.some((p) => /^Max-Age=0$/i.test(p))) cookieMap.delete(k);
        else cookieMap.set(k, v);
      },
      referrer: '',
      documentElement: { lang },
      head: { appendChild: () => {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
    };
    const sandbox = {
      URLSearchParams,
      Blob,
      window: {
        location: { protocol: 'https:', pathname: '/', search, hash },
        innerWidth: 1440,
        crypto: { getRandomValues: (arr) => arr.fill(1) },
      },
      navigator: {
        webdriver,
        sendBeacon: (url, data) => {
          beaconCalls += 1;
          payloads.push(data);
          return true;
        },
      },
      document: doc,
      fetch: (url, init) => {
        fetchCalls += 1;
        payloads.push(init?.body);
        return Promise.resolve({ ok: true });
      },
    };
    vm.runInNewContext(scriptSrc, sandbox);
    return { beaconCalls, fetchCalls, cookieMap, payloads };
  };

  // The pageview carries the page's primary language subtag (the endpoint keeps only known values).
  for (const [docLang, expected] of [['en', 'en'], ['da', 'da'], ['tr', 'tr'], ['zh-Hans', 'zh'], ['de', 'de'], ['es', 'es'], ['pt-BR', 'pt'], ['', 'en']]) {
    const run = runAnalytics({ lang: docLang });
    assert.equal(run.payloads.length, 1, `one pageview for lang="${docLang}"`);
    const body = run.payloads[0];
    const text = typeof body === 'string' ? body : await body.text();
    assert.equal(JSON.parse(text).lang, expected, `lang="${docLang}" is sent as ${expected}`);
  }

  // Normal consented visitor sends 1 pageview beacon
  const normal = runAnalytics();
  assert.equal(normal.beaconCalls + normal.fetchCalls, 1);

  // ?notrack=1 sends 0 beacons and persists in session cookie for subsequent loads without query param
  const jar = new Map([['d2d_consent', 'analytics:1']]);
  const suppressed = runAnalytics({ search: '?notrack=1', cookieMap: jar });
  assert.equal(suppressed.beaconCalls + suppressed.fetchCalls, 0);
  assert.equal(jar.get('d2d_notrack'), '1');

  const afterReload = runAnalytics({ search: '', cookieMap: jar });
  assert.equal(afterReload.beaconCalls + afterReload.fetchCalls, 0);

  // Explicit ?notrack=0 clears session cookie and resumes consented tracking
  const resumed = runAnalytics({ search: '?notrack=0', cookieMap: jar });
  assert.equal(jar.has('d2d_notrack'), false);
  assert.equal(resumed.beaconCalls + resumed.fetchCalls, 1);

  // Automated webdriver browser also sends 0 beacons
  const wd = runAnalytics({ webdriver: true });
  assert.equal(wd.beaconCalls + wd.fetchCalls, 0);
}

{
  const bucket=makeMockBucket();
  const day=Math.floor(Date.now()/86400000);
  const post=async extra=>onRequestPost({
    request:new Request('https://desk2d.com/api/track',{method:'POST',headers:{Origin:'https://desk2d.com'},
      body:JSON.stringify({event:'app_progress',schema:1,day,startWeek:day-(day+3)%7,
        receipt:'fe69e63a-0218-4dab-bd98-6ed0eb6c606d',counts:{active:1,minutes:42},...extra})}),
    env:{ANALYTICS_BUCKET:bucket}});
  for(const payload of [{counts:{filename:1}},{counts:{minutes:1500}},{counts:{chat:'prompt'}},{sector:'metal'},
    {purpose:'work'},{sector:'wood',counts:{chat:1}},{day:day-20},{receipt:'not-a-receipt'}])assert.equal((await post(payload)).status,400);
  for(let i=0;i<2;i++)assert.equal((await post({filename:'test',sid:'ignored',version:'1.2.3'})).status,202);
  assert.equal(bucket.items.size,1);
  assert.deepEqual(Object.keys([...bucket.items.values()][0]).sort(),['counts','day','event','schema','startWeek']);
  assert.equal((await post({channel:'web',sector:'wood',counts:{active:1}})).status,400);
  assert.equal((await post({channel:'web',counts:{active:1,preview:1}})).status,202);
  assert.deepEqual(Object.keys([...bucket.items.values()][0]).sort(),['channel','country','counts','day','event','schema']);
  assert.equal((await post({purpose:'work',sector:'metal',counts:{answer:1}})).status,202);
}
// 12b) Academy Mode counters (F-061) ride in the same ID-free summary: only the fixed Academy words are kept,
// never a film, command, address or free text, and they count as reach like every other category.
{
  const todayUtc = new Date().toISOString().slice(0, 10);
  const bucket = makeMockBucket();
  const res = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'http://tauri.localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'app_usage_summary',
        day: todayUtc,
        runtime: 'tauri',
        os: 'windows',
        version: '1.0.0-beta.38',
        lang: 'da',
        cont: true,
        ctx: { preview: true, theme: 'dark', units: 'mm', size: 'xs', sample: 0 },
        ac: {
          on: 1, dynamic: 2, always: 1, manual: 1, popout: 6, open: 3, play: 4, fallback: 1,
          'cmd-line': 9, 'https://desk2d.com/v/cmd-line': 2, LINE: 5, width: 300, slug: 'x', __proto__: 3,
        },
        nr: ['ac:play', 'ac:cmd-line', 'ac:popout', 'ac:width'],
      }),
    }),
    env: { FEEDBACK_BUCKET: bucket },
  });
  assert.equal(res.status, 202, 'Academy counters must be accepted');
  const [[, rec]] = [...bucket.items.entries()];
  assert.deepEqual({ ...rec.ac }, { popout: 6, play: 4, open: 3, dynamic: 2, always: 1, fallback: 1, manual: 1, on: 1 });
  assert.deepEqual(rec.nr, ['ac:play', 'ac:popout']);
  assert.equal(/cmd-line|desk2d\.com\/v|LINE|width|slug/.test(JSON.stringify(rec)), false);

  // A summary with only Academy counters is a real summary, not an empty one.
  const only = makeMockBucket();
  const onlyRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/track', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'app_usage_summary', day: todayUtc, runtime: 'web', os: 'linux', cont: false, ac: { play: 1 } }),
    }),
    env: { FEEDBACK_BUCKET: only },
  });
  assert.equal(onlyRes.status, 202);
  assert.deepEqual({ ...[...only.items.values()][0].ac }, { play: 1 });
}
console.log('✔ /api/track function tests passed (including the introduction pages: TR, ZH, DE, ES, PT-BR)');
