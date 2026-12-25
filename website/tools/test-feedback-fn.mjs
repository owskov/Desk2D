#!/usr/bin/env node
// Unit test suite for the Cloudflare Pages Function `functions/api/feedback.js`.
// Zero dependencies; exercises validation, honeypot, CORS, size/extension caps, 503 fallback, and R2 mock storage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { getActiveRateLockCount, onRequestOptions, onRequestPost } from '../functions/api/feedback.js';

// Random per run: the R2 and Durable Object spam limits are only used with a secret (FEEDBACK_RATE_SECRET).
const TEST_RATE_SECRET = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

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

// 7) Security hardening: forces safe R2 octet-stream + attachment disposition on .svg uploads,
//    allowlists category/source, and rejects oversized JSON bodies (>256 KiB) with HTTP 413
{
  const storedMeta = new Map();
  const res = await onRequestPost({
    request: makeFormReq(
      {
        kind: 'bug',
        category: 'arbitrary-evil-label',
        source: 'unknown-source',
        description: 'SVG test ```\n</details>\n@everyone',
      },
      [{ name: 'xss.svg', bytes: new TextEncoder().encode('<svg onload="alert(1)"/>'), type: 'image/svg+xml' }],
    ),
    env: {
      FEEDBACK_BUCKET: {
        put: async (key, data, opts) => {
          storedMeta.set(key, { data, opts });
        },
      },
    },
  });
  assert.equal(res.status, 200);
  const svgEntry = [...storedMeta.entries()].find(([k]) => k.endsWith('/1-xss.svg'));
  assert.ok(svgEntry, 'Expected SVG attachment to be stored');
  assert.equal(svgEntry[1].opts.httpMetadata.contentType, 'application/octet-stream');
  assert.match(svgEntry[1].opts.httpMetadata.contentDisposition, /^attachment; filename="xss\.svg"$/);
  const manifestEntry = [...storedMeta.entries()].find(([k]) => k.endsWith('/report.json'));
  const manifest = JSON.parse(manifestEntry[1].data);
  assert.equal(manifest.category, 'other');
  assert.equal(manifest.source, 'website');

  // Oversized JSON payload (>256 KiB) MUST return 413
  const bigJson = JSON.stringify({ kind: 'bug', description: 'x', diagnostics: { pad: 'A'.repeat(270 * 1024) } });
  const bigRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/feedback', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: bigJson,
    }),
    env: { FEEDBACK_BUCKET: { put: async () => {} } },
  });
  assert.equal(bigRes.status, 413);
}

// 8) Public GitHub issue renders user free-text strictly inert inside a dynamic tilde fence
//    (neutralizing autolinks, reference images, fence breakouts, HTML, @mentions, paths & filenames),
//    withholds raw diagnostics & attachment filenames, and sets webhook mention suppression
{
  const origFetch = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: 1 }), { status: 201 });
  };
  try {
    const descPayload = [
      'Breakout ~~~~ and ```js',
      'alert(1)',
      '``` and </details > and @octocat',
      'Autolink https://evil.example and www.evil.example and <https://evil.example>',
      'Ref image ![img][1]',
      '[1]: https://evil.example/track.png',
      'Path in text: /home/alice/clients/secret-building.dwg and @here <@12345>',
    ].join('\n');
    const res = await onRequestPost({
      request: makeFormReq(
        {
          kind: 'bug',
          category: 'ui-crash',
          title: 'Crash @everyone https://evil.example/x',
          description: descPayload,
          diagnostics: JSON.stringify({ secretPath: 'private-only-field' }),
        },
        [{ name: 'confidential-client-plan.dwg', bytes: new Uint8Array([0x41, 0x43]), type: 'application/octet-stream' }],
      ),
      env: {
        FEEDBACK_BUCKET: { put: async () => {} },
        GITHUB_TOKEN: 'dummy',
        GITHUB_REPO: 'example/desk2d',
        GITHUB_PUBLISH_FREE_TEXT: 'true',
        FEEDBACK_WEBHOOK_URL: 'https://hooks.example/test',
      },
    });
    assert.equal(res.status, 200);
    const ghCall = captured.find((c) => String(c.url).includes('api.github.com'));
    const whCall = captured.find((c) => String(c.url).includes('hooks.example'));
    assert.ok(ghCall && whCall);
    assert.deepEqual(ghCall.body.labels, ['bug', 'area:ui-crash']);
    // Must wrap description in a 5-tilde fence (strictly longer than the 4-tilde breakout attempt)
    assert.equal(ghCall.body.body.includes('~~~~~text\n'), true);
    assert.equal(ghCall.body.body.includes('\n~~~~~\n'), true);
    assert.equal(ghCall.body.body.includes('@octocat'), false);
    assert.equal(ghCall.body.body.includes('secret-building.dwg'), false);
    assert.equal(ghCall.body.body.includes('private-only-field'), false);
    assert.equal(ghCall.body.body.includes('confidential-client-plan.dwg'), false);
    assert.equal(ghCall.body.body.includes('1 attachment(s)'), true);
    assert.equal(ghCall.body.title.includes('@everyone'), false);
    assert.equal(ghCall.body.title.includes('evil.example'), false);
    assert.equal(whCall.body.content.includes('@everyone'), false);
    assert.equal(whCall.body.content.includes('@here'), false);
    assert.equal(whCall.body.content.includes('<@12345>'), false);
    assert.equal(whCall.body.title.includes('@everyone'), false);
    assert.deepEqual(whCall.body.allowed_mentions, { parse: [] });
    assert.equal(whCall.body.mrkdwn, false);

    // GitHub-only + Resend-failing + SAFE DEFAULT (GITHUB_PUBLISH_FREE_TEXT unset):
    // MUST use a fixed non-user title (never leaking description into title!) AND must NOT claim archived when Resend fails
    captured.length = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('api.resend.com')) {
        return new Response('Resend outage', { status: 500 });
      }
      captured.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: 2 }), { status: 201 });
    };
    const ghOnlyRes = await onRequestPost({
      request: makeFormReq(
        {
          kind: 'bug',
          category: 'other',
          title: 'Example Customer Inc.',
          description: 'Example Customer Inc. Campus (Rev 2).dwg crash details',
          diagnostics: JSON.stringify({ v: 1 }),
        },
        [{ name: 'sample.dxf', bytes: new Uint8Array([0x30]), type: 'text/plain' }],
      ),
      env: {
        GITHUB_TOKEN: 'dummy',
        GITHUB_REPO: 'example/desk2d',
        RESEND_API_KEY: 'dummy-resend',
        FEEDBACK_TO_EMAIL: 'maintainers@example.com',
      },
    });
    assert.equal(ghOnlyRes.status, 502);
    const ghOnlyData = await ghOnlyRes.json();
    assert.equal(ghOnlyData.ok, false);
    assert.equal(ghOnlyData.textDelivered, false);
    assert.equal(ghOnlyData.fallback, true);
    assert.deepEqual(ghOnlyData.delivered, ['github']);
    assert.equal(captured.length, 1);
    assert.match(captured[0].body.title, /^\[Bug\] Moderated feedback report \(D2D-/);
    assert.equal(captured[0].body.title.includes('Example Customer'), false);
    assert.equal(captured[0].body.body.includes('Example Customer'), false);
    assert.equal(captured[0].body.body.includes('no private storage backend configured'), true);
    assert.equal(captured[0].body.body.includes('archived under'), false);
  } finally {
    globalThis.fetch = origFetch;
  }
}

// 9) Streaming body-cap cancellation (no Content-Length) + non-object JSON rejection
{
  let chunksPulled = 0;
  const bigStream = new ReadableStream({
    pull(controller) {
      chunksPulled++;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (chunksPulled > 20) controller.close();
    },
  });
  const streamRes = await onRequestPost({
    request: new Request('https://desk2d.com/api/feedback', {
      method: 'POST',
      headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
      body: bigStream,
      duplex: 'half',
    }),
    env: { FEEDBACK_BUCKET: { put: async () => {} } },
  });
  assert.equal(streamRes.status, 413);
  assert.ok(chunksPulled <= 6, `Expected early stream cancellation, pulled ${chunksPulled} chunks`);

  for (const badBody of ['[]', 'null']) {
    const badRes = await onRequestPost({
      request: new Request('https://desk2d.com/api/feedback', {
        method: 'POST',
        headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json' },
        body: badBody,
      }),
      env: { FEEDBACK_BUCKET: { put: async () => {} } },
    });
    assert.equal(badRes.status, 400);
  }
}

// 10) Serialized concurrent rate-limit enforcement on CF-Connecting-IP (and ignores spoofed X-Forwarded-For)
{
  const makeIpReq = (cfIp, xff) => {
    const headers = new Headers({
      Origin: 'https://desk2d.com',
      'Content-Type': 'application/json',
    });
    if (cfIp) headers.set('CF-Connecting-IP', cfIp);
    if (xff) headers.set('X-Forwarded-For', xff);
    return new Request('https://desk2d.com/api/feedback', {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'bug', description: 'parallel burst test' }),
    });
  };

  // Fire 8 concurrent requests from the same CF-Connecting-IP -> strictly 5 allowed, 3 rate-limited (429)
  const burst = await Promise.all(
    Array.from({ length: 8 }, () =>
      onRequestPost({
        request: makeIpReq('198.51.100.42', ''),
        env: { FEEDBACK_BUCKET: { put: async () => {} } },
      }),
    ),
  );
  const okCount = burst.filter((r) => r.status === 200).length;
  const limitedCount = burst.filter((r) => r.status === 429).length;
  assert.equal(okCount, 5, `Expected exactly 5 allowed in burst, got ${okCount}`);
  assert.equal(limitedCount, 3, `Expected exactly 3 rate-limited in burst, got ${limitedCount}`);
  // Verify per-IP lock map cleans up completely after concurrent burst (no unbounded Map leak)
  assert.equal(getActiveRateLockCount(), 0, 'Expected isolateRateLocks map to clean up to size 0');

  // Spoofed X-Forwarded-For alone (without CF-Connecting-IP) does not trigger another IP's bucket
  const xffOnly = await onRequestPost({
    request: makeIpReq('', '198.51.100.42'),
    env: { FEEDBACK_BUCKET: { put: async () => {} } },
  });
  assert.equal(xffOnly.status, 200);

  // 11) Strongly atomic Cloudflare Pages R2 conditional ETag CAS enforces cross-isolate quota cleanly
  //     (even with concurrent readers racing on the same ETag, strictly 5 succeed and 5 get 429)
  {
    const store = new Map();
    let etagSeq = 0;
    const casBucket = {
      async get(key) {
        // Artificial microtask yield so concurrent isolates interleave reads on the same ETag
        await Promise.resolve();
        const entry = store.get(key);
        if (!entry) return null;
        return { etag: entry.etag, text: async () => entry.value };
      },
      async put(key, value, opts = {}) {
        await Promise.resolve();
        const cur = store.get(key);
        if (opts?.onlyIf?.etagDoesNotMatch === '*' && cur) return null;
        if (opts?.onlyIf?.etagMatches && (!cur || cur.etag !== opts.onlyIf.etagMatches)) return null;
        const etag = `etag-${++etagSeq}`;
        store.set(key, { etag, value: typeof value === 'string' ? value : '' });
        return { key, etag };
      },
    };
    const casBurst = await Promise.all(
      Array.from({ length: 10 }, () =>
        onRequestPost({
          request: makeIpReq('203.0.113.77', ''),
          env: { FEEDBACK_BUCKET: casBucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
        }),
      ),
    );
    assert.equal(casBurst.filter((r) => r.status === 200).length, 5);
    assert.equal(casBurst.filter((r) => r.status === 429).length, 5);
    assert.equal(getActiveRateLockCount(), 0);
  }

  // 12) Strongly atomic Cloudflare Pages Durable Object (FEEDBACK_RATE_DO) + strict fail-closed flag
  {
    let doCount = 0;
    const fakeDoNamespace = {
      idFromName: (name) => ({ name }),
      get: () => ({
        async fetch(_url, init) {
          const cfg = JSON.parse(init.body);
          assert.equal(cfg.maxRequests, 5);
          doCount++;
          const allowed = doCount <= 2;
          return new Response(JSON.stringify({ allowed }), { status: allowed ? 200 : 429 });
        },
      }),
    };
    const doBurst = await Promise.all(
      Array.from({ length: 4 }, () =>
        onRequestPost({
          request: makeIpReq('203.0.113.9', ''),
          env: { FEEDBACK_BUCKET: { put: async () => {} }, FEEDBACK_RATE_DO: fakeDoNamespace, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
        }),
      ),
    );
    assert.equal(doBurst.filter((r) => r.status === 200).length, 2);
    assert.equal(doBurst.filter((r) => r.status === 429).length, 2);

    const failClosed = await onRequestPost({
      request: makeIpReq('203.0.113.10', ''),
      env: { FEEDBACK_BUCKET: { put: async () => {} }, FEEDBACK_REQUIRE_ATOMIC_RATE_LIMIT: 'true' },
    });
    assert.equal(failClosed.status, 503);

    // Strict atomic mode with NO CF-Connecting-IP MUST also fail closed (Sol R4 P2-1)
    const failClosedNoIp = await onRequestPost({
      request: makeIpReq('', ''),
      env: { FEEDBACK_BUCKET: { put: async () => {} }, FEEDBACK_REQUIRE_ATOMIC_RATE_LIMIT: 'true' },
    });
    assert.equal(failClosedNoIp.status, 503);
    assert.equal(getActiveRateLockCount(), 0);
  }

  // 13) R2 per-key write contention (error 10058): transient retry recovers, sustained error degrades cleanly to 503 + CORS
  {
    let attempts = 0;
    const transient10058Bucket = {
      async get() { return null; },
      async put(key) {
        if (String(key).startsWith('_ratelimit/')) {
          attempts++;
          if (attempts === 1) {
            const err = new Error('Reduce your concurrent request rate for the same object');
            err.code = 10058;
            throw err;
          }
        }
        return { key, etag: 'etag-ok' };
      },
    };
    const recovered = await onRequestPost({
      request: makeIpReq('203.0.113.88', ''),
      env: { FEEDBACK_BUCKET: transient10058Bucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
    });
    assert.equal(recovered.status, 200);
    assert.equal(attempts, 2);

    const persistent10058Bucket = {
      async get() { return null; },
      async put() {
        const err = new Error('R2 error 10058: too many concurrent writes to same object');
        err.code = 10058;
        throw err;
      },
    };
    const controlled503 = await onRequestPost({
      request: makeIpReq('203.0.113.89', ''),
      env: { FEEDBACK_BUCKET: persistent10058Bucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
    });
    assert.equal(controlled503.status, 503);
    assert.equal(controlled503.headers.get('Access-Control-Allow-Origin'), 'https://desk2d.com');
    assert.equal(controlled503.headers.get('Retry-After'), '2');
    const body503 = await controlled503.json();
    assert.equal(body503.fallback, true);
    assert.equal(getActiveRateLockCount(), 0);
  }

  // 14) Rejected Resend transport fetch degrades cleanly so independent GitHub delivery still succeeds (Sol R4 P2-2 & Gemini R4 P2-2)
  {
    const origFetch = globalThis.fetch;
    const ghCaptured = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('api.resend.com')) {
        throw new Error('ECONNRESET: Resend transport failure');
      }
      ghCaptured.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: 99 }), { status: 201 });
    };
    try {
      const res = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: 'Resend outage resilience',
          description: `Path leak check: ${['C:', 'Users', 'fixture', 'Drawings', 'Example Private Drawing.dwg'].join('\\')}`,
          diagnostics: JSON.stringify({ ok: true }),
        }),
        env: {
          GITHUB_TOKEN: 'dummy',
          GITHUB_REPO: 'example/desk2d',
          GITHUB_PUBLISH_FREE_TEXT: 'true',
          RESEND_API_KEY: 'dummy-resend',
          FEEDBACK_TO_EMAIL: 'maintainers@example.com',
        },
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.deepEqual(data.delivered, ['github']);
      assert.equal(ghCaptured.length, 1);
      assert.equal(ghCaptured[0].body.body.includes('Path leak check: <USER_DIR>'), true);
      assert.equal(ghCaptured[0].body.body.includes('Example'), false);
      assert.equal(ghCaptured[0].body.body.includes('Private Drawing'), false);
      assert.equal(ghCaptured[0].body.body.includes('Drawing.dwg'), false);
      assert.equal(ghCaptured[0].body.body.includes('archived under'), false);
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  // 15) Redact BEFORE title truncation + parenthesized filename scrubbing (Sol R5 P1-1)
  {
    const origFetch = globalThis.fetch;
    const ghCaptured = [];
    globalThis.fetch = async (url, init) => {
      ghCaptured.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: 101 }), { status: 201 });
    };
    try {
      const longWinPath = [
        'C:',
        'Users',
        'alice',
        'Drawings',
        'Very Long Confidential Client Building Floorplan Revision 04 Drawing (Sample Customer).dwg',
      ].join('\\');
      const res = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: '',
          description: `${longWinPath}\nCrash when zooming`,
        }),
        env: { GITHUB_TOKEN: 'dummy', GITHUB_REPO: 'example/desk2d', GITHUB_PUBLISH_FREE_TEXT: 'true' },
      });
      assert.equal(res.status, 200);
      assert.equal(ghCaptured.length, 1);
      for (const secret of ['Confidential', 'Sample Customer', 'Floorplan', '.dwg']) {
        assert.equal(ghCaptured[0].body.title.includes(secret), false, `Title leaked ${secret}: ${ghCaptured[0].body.title}`);
        assert.equal(ghCaptured[0].body.body.includes(secret), false, `Body leaked ${secret}`);
      }

      // Explicit >120-char title + legacy ellipsis-truncated title + standalone multi-word filename (R6-R7)
      ghCaptured.length = 0;
      const explicitLongRes = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: `Crash opening ${longWinPath}`,
          description: [
            'Sample Customer Floor Plan (Rev 2).dwg (status ok/warn)',
            'Example University of Architecture Floor Plan.dwg',
            'Sample Customer (East Wing) (Rev 2).dwg',
            'Crash opening Acme Corp (North Wing) Plan.dwg',
            'Example Design, Inc. Floor Plan.dwg',
            `${['C:', 'Users', 'alice', 'Example Design, Inc', 'Site Plan.dwg'].join('\\')}`,
            `${['', 'home', 'alice', 'Example Design, Inc', 'Floor Plan.dwg'].join('/')}`,
            `at ${['E:', 'Projects', 'Site Plan (Rev 2)', 'Floor (A).dxf'].join('\\\\')} line 3`,
          ].join('\n'),
        }),
        env: { GITHUB_TOKEN: 'dummy', GITHUB_REPO: 'example/desk2d', GITHUB_PUBLISH_FREE_TEXT: 'true' },
      });
      assert.equal(explicitLongRes.status, 200);
      assert.equal(ghCaptured.length, 1);
      for (const secret of [
        'Confidential',
        'Sample Customer',
        'Floorplan',
        'Floor',
        'University',
        'Architecture',
        'East Wing',
        'Acme Corp',
        'North Wing',
        'Example Design',
        'Site Plan',
        '.dwg',
        '.dxf',
      ]) {
        assert.equal(ghCaptured[0].body.title.includes(secret), false, `Explicit long title leaked ${secret}`);
        assert.equal(ghCaptured[0].body.body.includes(secret), false, `Body leaked ${secret}`);
      }
      assert.equal(ghCaptured[0].body.body.includes('(status ok/warn)'), true);
      assert.equal(ghCaptured[0].body.body.includes('at <LOCAL_PATH> line 3'), true);

      // Legacy HEAD sentence-split title (`Example Customer Inc.`) AND ellipsis-truncated title
      ghCaptured.length = 0;
      const legacySentenceRes = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: 'Example Customer Inc.',
          description: 'Example Customer Inc. Campus (Rev 2).dwg\nSecond line',
        }),
        env: { GITHUB_TOKEN: 'dummy', GITHUB_REPO: 'example/desk2d', GITHUB_PUBLISH_FREE_TEXT: 'true' },
      });
      assert.equal(legacySentenceRes.status, 200);
      assert.equal(ghCaptured[0].body.title.includes('Example Customer'), false);
      assert.equal(ghCaptured[0].body.body.includes('Example Customer'), false);

      ghCaptured.length = 0;
      const legacyTruncatedTitle = `${longWinPath.slice(0, 83)}…`;
      const legacyClientRes = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: legacyTruncatedTitle,
          description: `${longWinPath}\nSecond line`,
        }),
        env: { GITHUB_TOKEN: 'dummy', GITHUB_REPO: 'example/desk2d', GITHUB_PUBLISH_FREE_TEXT: 'true' },
      });
      assert.equal(legacyClientRes.status, 200);
      assert.equal(ghCaptured[0].body.title.includes('Confidential'), false);
      assert.equal(ghCaptured[0].body.title.includes('Floorplan'), false);

      // Adversarial ReDoS payload (`=.=.=...`) must complete rapidly (< 100 ms)
      ghCaptured.length = 0;
      const t0 = performance.now();
      const redosRes = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: 'ReDoS probe',
          description: '=.'.repeat(5000),
        }),
        env: { GITHUB_TOKEN: 'dummy', GITHUB_REPO: 'example/desk2d', GITHUB_PUBLISH_FREE_TEXT: 'true' },
      });
      assert.equal(redosRes.status, 200);
      assert.ok(performance.now() - t0 < 100, 'Expected linear-time redaction on =.=.= input');
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  // 16) Real 1-write/sec R2 rate-limit simulation succeeds for in-quota reports & unreadable quota fails closed (Sol R5 P2-1)
  {
    let lastWriteAt = 0;
    const store = new Map();
    let seq = 0;
    const onePerSecBucket = {
      async get(key) {
        const cur = store.get(key);
        return cur ? { etag: cur.etag, text: async () => cur.value } : null;
      },
      async put(key, value, opts = {}) {
        if (String(key).startsWith('_ratelimit/')) {
          const now = Date.now();
          if (now - lastWriteAt < 1000) {
            const err = new Error('Reduce your concurrent request rate for the same object (10058)');
            err.code = 10058;
            throw err;
          }
          const cur = store.get(key);
          if (opts?.onlyIf?.etagDoesNotMatch === '*' && cur) return null;
          if (opts?.onlyIf?.etagMatches && (!cur || cur.etag !== opts.onlyIf.etagMatches)) return null;
          lastWriteAt = now;
          const etag = `e-${++seq}`;
          store.set(key, { etag, value: String(value) });
          return { key, etag };
        }
        return { key, etag: `r-${++seq}` };
      },
    };
    const [rA, rB] = await Promise.all([
      onRequestPost({
        request: makeIpReq('203.0.113.200', ''),
        env: { FEEDBACK_BUCKET: onePerSecBucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
      }),
      onRequestPost({
        request: makeIpReq('203.0.113.200', ''),
        env: { FEEDBACK_BUCKET: onePerSecBucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
      }),
    ]);
    assert.equal(rA.status, 200);
    assert.equal(rB.status, 200);

    // Unreadable existing quota object (text() rejects) MUST fail closed with 503 instead of resetting count to 1
    let putCalled = false;
    const unreadableBucket = {
      async get() {
        return {
          etag: 'e-bad',
          text: async () => { throw new Error('R2 read stream failure'); },
        };
      },
      async put() {
        putCalled = true;
        return { etag: 'should-not-write' };
      },
    };
    const resUnreadable = await onRequestPost({
      request: makeIpReq('203.0.113.201', ''),
      env: { FEEDBACK_BUCKET: unreadableBucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
    });
    assert.equal(resUnreadable.status, 503);
    assert.equal(putCalled, false);

    // Invalid numeric quota counters (-1, 0.5) MUST also fail closed with 503 and zero writes (Sol R6 P2-1)
    for (const badCount of [-1, 0.5]) {
      let wroteBad = false;
      const badDomainBucket = {
        async get() {
          return {
            etag: 'e-bad-domain',
            text: async () => JSON.stringify({ count: badCount, expiresAt: Date.now() + 60_000 }),
          };
        },
        async put() {
          wroteBad = true;
          return { etag: 'should-not-write' };
        },
      };
      const resBad = await onRequestPost({
        request: makeIpReq('203.0.113.202', ''),
        env: { FEEDBACK_BUCKET: badDomainBucket, FEEDBACK_RATE_SECRET: TEST_RATE_SECRET },
      });
      assert.equal(resBad.status, 503);
      assert.equal(wroteBad, false);
    }
  }

  // 17) Partial HTTP 200 (text delivered via Resend while R2 attachment fails) AND stub-only HTTP 502 (only moderated GitHub stub created)
  {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ id: 202 }), { status: 201 });
    try {
      const failingUploadBucket = {
        async get() { return null; },
        async put(key) {
          if (String(key).startsWith('_ratelimit/')) return { key, etag: 'rl-1' };
          throw new Error('R2 attachment write failed');
        },
      };
      // (a) Full text delivered privately via Resend, but R2 attachment write fails -> partial HTTP 200 + fallback ZIP prompt
      const resPartial = await onRequestPost({
        request: makeFormReq(
          { kind: 'bug', category: 'other', title: 'Upload failure notice', description: 'Attached DXF failed to upload' },
          [{ name: 'drawing.dxf', bytes: new Uint8Array([0x30, 0x0a]), type: 'text/plain' }],
        ),
        env: {
          FEEDBACK_BUCKET: failingUploadBucket,
          RESEND_API_KEY: 'dummy-resend',
          FEEDBACK_TO_EMAIL: 'maintainers@example.com',
          GITHUB_TOKEN: 'dummy',
          GITHUB_REPO: 'example/desk2d',
        },
      });
      assert.equal(resPartial.status, 200);
      const dataPartial = await resPartial.json();
      assert.deepEqual(dataPartial.delivered, ['email', 'github']);
      assert.equal(dataPartial.textDelivered, true);
      assert.equal(dataPartial.partial, true);
      assert.equal(dataPartial.fallback, true);
      assert.equal(dataPartial.attachmentsStored, 0);
      assert.equal(dataPartial.attachmentsExpected, 1);
      assert.match(dataPartial.warning, /ZIP/i);

      // (b) Text-only submission with ONLY moderated GitHub stub (default GITHUB_PUBLISH_FREE_TEXT='false', no R2/Resend)
      //     MUST NOT confirm receipt (returns HTTP 502 with ok: false, textDelivered: false, fallback: true) (Sol R8 P1)
      const resStubOnly = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: 'Text-only bug report',
          description: 'Important triage steps that must not be silently discarded',
        }),
        env: {
          GITHUB_TOKEN: 'dummy',
          GITHUB_REPO: 'example/desk2d',
        },
      });
      assert.equal(resStubOnly.status, 502);
      const dataStubOnly = await resStubOnly.json();
      assert.equal(dataStubOnly.ok, false);
      assert.equal(dataStubOnly.textDelivered, false);
      assert.equal(dataStubOnly.fallback, true);
      assert.deepEqual(dataStubOnly.delivered, ['github']);
      assert.match(dataStubOnly.error, /reference stub/i);

      // (c) Webhook-only >500-char submission returns HTTP 502 with accurate truncated-notification message (Sol R9 P2-2)
      const resWebhookTrunc = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: 'Long webhook report',
          description: 'A'.repeat(501),
        }),
        env: { FEEDBACK_WEBHOOK_URL: 'https://hooks.example/test' },
      });
      assert.equal(resWebhookTrunc.status, 502);
      const dataWh = await resWebhookTrunc.json();
      assert.equal(dataWh.ok, false);
      assert.equal(dataWh.textDelivered, false);
      assert.equal(dataWh.fallback, true);
      assert.match(dataWh.error, /truncated notification/i);
      assert.equal(/reference stub/i.test(dataWh.error), false);

      // (d) >10,000-char description is explicitly rejected with HTTP 400 (never silently truncated) (Sol R9 P1-1)
      const resTooLong = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          description: 'X'.repeat(10_025),
        }),
        env: { FEEDBACK_BUCKET: { put: async () => {} } },
      });
      assert.equal(resTooLong.status, 400);
      const dataTooLong = await resTooLong.json();
      assert.equal(dataTooLong.ok, false);
      assert.match(dataTooLong.error, /10000-character limit/i);

      // (e) Empty 0-byte attachment is explicitly rejected with HTTP 400 instead of silently dropped (Sol R9 P2-1)
      const resEmptyFile = await onRequestPost({
        request: makeFormReq(
          { kind: 'bug', category: 'other', description: 'Report with empty log' },
          [{ name: 'empty.log', bytes: new Uint8Array(0), type: 'text/plain' }],
        ),
        env: { FEEDBACK_BUCKET: { put: async () => {} } },
      });
      assert.equal(resEmptyFile.status, 400);
      const dataEmptyFile = await resEmptyFile.json();
      assert.equal(dataEmptyFile.ok, false);
      assert.match(dataEmptyFile.error, /empty \(0 bytes\)/i);
      // (f) Combined moderated GitHub stub + truncated webhook HTTP 502 reports BOTH accurately (Sol R10 P2-2)
      const resBothPartial = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          title: 'Combined stub and webhook',
          description: 'B'.repeat(501),
        }),
        env: {
          GITHUB_TOKEN: 'dummy',
          GITHUB_REPO: 'example/desk2d',
          FEEDBACK_WEBHOOK_URL: 'https://hooks.example/test',
        },
      });
      assert.equal(resBothPartial.status, 502);
      const dataBoth = await resBothPartial.json();
      assert.deepEqual(dataBoth.delivered, ['github', 'webhook']);
      assert.match(dataBoth.error, /reference stub and a truncated notification/i);

      // (g) Exactly 10,000-char multiline report (with LF expanded to CRLF by multipart) succeeds cleanly (Sol R10 P2-1)
      const resExact10k = await onRequestPost({
        request: makeFormReq({
          kind: 'bug',
          category: 'other',
          description: `${'A'.repeat(4999)}\n${'B'.repeat(5000)}`,
        }),
        env: { FEEDBACK_BUCKET: { put: async () => {} } },
      });
      assert.equal(resExact10k.status, 200);
    } finally {
      globalThis.fetch = origFetch;
    }
  }
}

// 18) Automated 7/7 character-for-character PII scrubber parity guard between diagnostics.ts and feedback.js (Opus R10 P3-1)
{
  const diagSrc = fs.readFileSync(new URL('../../src/libs/core/diagnostics.ts', import.meta.url), 'utf8');
  const fnSrc = fs.readFileSync(new URL('../functions/api/feedback.js', import.meta.url), 'utf8');
  const extract = (src) =>
    [...src.matchAll(/text = text\.replace\(\s*(\/[\s\S]*?\/[a-z]*),\s*'[^']+',\s*\);/g)].map((m) => m[1]);
  const a = extract(diagSrc).slice(0, 7);
  const b = extract(fnSrc).slice(0, 7);
  assert.equal(a.length, 7);
  assert.equal(b.length, 7);
  for (let i = 0; i < 7; i++) {
    assert.equal(a[i], b[i], `Scrubber regex #${i + 1} drifted between diagnostics.ts and feedback.js`);
  }
}

// 19) Native Cloudflare Email Sending via FEEDBACK_MAILER service binding delivers alongside R2
{
  const sentEmails = [];
  const req = makeFormReq({
    kind: 'bug',
    category: 'drawing-editing',
    description: 'Native Cloudflare Email Sending test report',
    contactEmail: 'reporter@example.com',
    source: 'in-app',
  });
  req.headers.set('CF-Connecting-IP', '203.0.113.199');
  const res = await onRequestPost({
    request: req,
    env: {
      FEEDBACK_BUCKET: { put: async () => {} },
      FEEDBACK_TO_EMAIL: 'maintainers@example.com',
      FEEDBACK_MAILER: {
        fetch: async (_url, init) => {
          sentEmails.push(JSON.parse(init.body));
          return new Response(JSON.stringify({ ok: true, messageId: 'msg-123' }), { status: 200 });
        },
      },
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.delivered, ['r2', 'email']);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'maintainers@example.com');
  assert.equal(sentEmails[0].replyTo, 'reporter@example.com');
  assert.match(sentEmails[0].subject, /^\[Desk2D Bug\] Native Cloudflare Email Sending test report \(D2D-/);
  assert.match(sentEmails[0].text, /Native Cloudflare Email Sending test report/);
}

// 20) Packaged Tauri desktop origins (Windows/macOS/Linux) are allowed while spoofed lookalikes remain rejected
{
  const allowedDesktopOrigins = [
    'http://tauri.localhost',
    'https://tauri.localhost',
    'tauri://localhost',
  ];
  for (let i = 0; i < allowedDesktopOrigins.length; i++) {
    const desktopOrigin = allowedDesktopOrigins[i];
    const optRes = await onRequestOptions({
      request: new Request('https://desk2d.com/api/feedback', {
        method: 'OPTIONS',
        headers: { Origin: desktopOrigin },
      }),
      env: {},
    });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), desktopOrigin);

    const postReq = makeFormReq(
      { kind: 'bug', category: 'drawing-editing', description: `Desktop report from ${desktopOrigin}`, source: 'in-app' },
      [],
      desktopOrigin,
    );
    postReq.headers.set('CF-Connecting-IP', `203.0.113.${210 + i}`);
    const postRes = await onRequestPost({
      request: postReq,
      env: { FEEDBACK_BUCKET: { put: async () => {} } },
    });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.headers.get('Access-Control-Allow-Origin'), desktopOrigin);
    const body = await postRes.json();
    assert.equal(body.ok, true);
  }

  for (const spoofed of ['http://tauri.localhost.evil.example', 'https://tauri.localhost:8443', 'tauri://evil.example']) {
    const optRes = await onRequestOptions({
      request: new Request('https://desk2d.com/api/feedback', {
        method: 'OPTIONS',
        headers: { Origin: spoofed },
      }),
      env: {},
    });
    assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), null);

    const postRes = await onRequestPost({
      request: makeFormReq({ kind: 'bug', description: 'spoofed origin test' }, [], spoofed),
      env: { FEEDBACK_BUCKET: { put: async () => {} } },
    });
    assert.equal(postRes.status, 403);
  }
}

// 21) Backend accepts pasted screenshot images (.png, .jpg, .webp) cleanly and stores them in R2
{
  const stored = new Map();
  const req = makeFormReq(
    { kind: 'bug', category: 'ui-crash', description: 'Attached pasted screenshots via Ctrl+V', source: 'website' },
    [
      { name: 'pasted-screenshot-20261208-134012.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), type: 'image/png' },
      { name: 'pasted-screenshot-20261208-134012-2.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff]), type: 'image/jpeg' },
      { name: 'pasted-screenshot-20261208-134012-3.webp', bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]), type: 'image/webp' },
    ],
  );
  req.headers.set('CF-Connecting-IP', '203.0.113.220');
  const res = await onRequestPost({
    request: req,
    env: {
      FEEDBACK_BUCKET: {
        put: async (key, data, opts) => {
          stored.set(key, { data, opts });
        },
      },
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.delivered, ['r2']);
  assert.equal(stored.size, 4);
  const keys = [...stored.keys()];
  assert.ok(keys.some((k) => k.endsWith('/1-pasted-screenshot-20261208-134012.png')));
  assert.ok(keys.some((k) => k.endsWith('/2-pasted-screenshot-20261208-134012-2.jpg')));
  assert.ok(keys.some((k) => k.endsWith('/3-pasted-screenshot-20261208-134012-3.webp')));
  const manifestKey = keys.find((k) => k.endsWith('/report.json'));
  const manifest = JSON.parse(stored.get(manifestKey).data);
  assert.equal(manifest.files.length, 3);
}

// 22) Website feedback.js client: Ctrl+V screenshot paste, plain-text non-interference, thumbnails,
//     blob URL revocation on remove/reset/pagehide, hidden-form guard, MAX_FILES cap, and EN/DA Ctrl+V copy
{
  const makeEl = (tag, id = '') => {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      checked: true,
      value: '',
      textContent: '',
      placeholder: '',
      className: '',
      dataset: {},
      children: [],
      parentElement: null,
      files: [],
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch: (ev, eventObj = {}) => {
        for (const fn of listeners.get(ev) || []) fn(eventObj);
      },
      appendChild: (child) => {
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      append: (...kids) => {
        for (const k of kids) el.appendChild(k);
      },
      querySelectorAll: () => [],
      contains: () => false,
      focus: () => {},
      click: () => el.dispatch('click', { preventDefault() {} }),
      reset: () => {},
      remove: () => {},
    };
    Object.defineProperty(el, 'innerHTML', {
      get: () => '',
      set: (v) => {
        if (v === '') el.children.length = 0;
      },
    });
    return el;
  };

  const els = {
    'feedback-app': makeEl('div', 'feedback-app'),
    'fb-form': makeEl('form', 'fb-form'),
    'fb-chips-bug': makeEl('div', 'fb-chips-bug'),
    'fb-chips-feature': makeEl('div', 'fb-chips-feature'),
    'fb-desc-label': makeEl('label', 'fb-desc-label'),
    'fb-desc': makeEl('textarea', 'fb-desc'),
    'fb-email': makeEl('input', 'fb-email'),
    'fb-hp': makeEl('input', 'fb-hp'),
    'fb-drop': makeEl('div', 'fb-drop'),
    'fb-file-input': makeEl('input', 'fb-file-input'),
    'fb-file-list': makeEl('ul', 'fb-file-list'),
    'fb-size-badge': makeEl('span', 'fb-size-badge'),
    'fb-diag-check': makeEl('input', 'fb-diag-check'),
    'fb-diag-pre': makeEl('pre', 'fb-diag-pre'),
    'fb-submit': makeEl('button', 'fb-submit'),
    'fb-download-zip': makeEl('button', 'fb-download-zip'),
    'fb-error': makeEl('div', 'fb-error'),
    'fb-success': makeEl('div', 'fb-success'),
    'fb-success-ref': makeEl('strong', 'fb-success-ref'),
    'fb-another': makeEl('button', 'fb-another'),
    'fb-fallback': makeEl('div', 'fb-fallback'),
    'fb-fallback-msg': makeEl('p', 'fb-fallback-msg'),
    'fb-fallback-download': makeEl('button', 'fb-fallback-download'),
    'fb-fallback-copy': makeEl('button', 'fb-fallback-copy'),
  };
  els['feedback-app'].dataset = {
    version: '1.0.0-beta.6',
    descLabelBug: 'What happened?',
    descLabelFeature: 'Feature?',
    descPlaceholderBug: 'Bug placeholder',
    descPlaceholderFeature: 'Feature placeholder',
    submitBug: 'Send bug report',
    submitFeature: 'Send feature request',
    removeAria: 'Remove',
    errTooMany: 'Maximum 5 files allowed.',
    errTooLarge: 'Files exceed 14 MB.',
    errBadType: 'Unsupported file type.',
  };

  const docListeners = new Map();
  const winListeners = new Map();
  let blobSeq = 0;
  const createdUrls = [];
  const revokedUrls = [];

  const mockDocument = {
    documentElement: { lang: 'en' },
    body: makeEl('body'),
    getElementById: (id) => els[id] || null,
    createElement: (tag) => makeEl(tag),
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
  };
  const mockWindow = {
    location: { hash: '' },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
  };
  const mockUrl = {
    createObjectURL: () => {
      const u = `blob:https://desk2d.com/mock-${++blobSeq}`;
      createdUrls.push(u);
      return u;
    },
    revokeObjectURL: (u) => {
      revokedUrls.push(u);
    },
  };

  const fbClientSrc = fs.readFileSync(new URL('../src/assets/feedback.js', import.meta.url), 'utf8');
  vm.runInNewContext(fbClientSrc, {
    document: mockDocument,
    window: mockWindow,
    navigator: { userAgent: 'MockBrowser/1.0', platform: 'Win32', language: 'en-US' },
    screen: { width: 1920, height: 1080 },
    URL: mockUrl,
    File,
    Blob,
    FormData,
    TextEncoder,
    Uint8Array,
    Uint32Array,
    DataView,
    Date,
    Set,
    Map,
    Array,
    String,
    Number,
    Math,
    JSON,
    setTimeout: (fn) => {
      // keep timer handle simple without holding the Node event loop open
      return { fn };
    },
    clearTimeout: () => {},
  });

  const firePaste = (clipboardData) => {
    let prevented = false;
    const ev = {
      clipboardData,
      preventDefault: () => {
        prevented = true;
      },
    };
    for (const fn of docListeners.get('paste') || []) fn(ev);
    return prevented;
  };

  // (a) Plain text paste MUST NOT be intercepted
  const textPrevented = firePaste({
    items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
  });
  assert.equal(textPrevented, false);
  assert.equal(els['fb-file-list'].children.length, 0);

  // (b) Pasting a PNG screenshot attaches it, creates a blob thumbnail, and prevents default
  const png1 = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2])], 'image.png', { type: 'image/png' });
  const img1Prevented = firePaste({
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => png1 }],
  });
  assert.equal(img1Prevented, true);
  assert.equal(els['fb-file-list'].hidden, false);
  assert.equal(els['fb-file-list'].children.length, 1);
  assert.equal(createdUrls.length, 1);
  const firstLi = els['fb-file-list'].children[0];
  const firstInfo = firstLi.children[0];
  const firstImg = firstInfo.children.find((c) => c.tagName === 'IMG');
  const firstMeta = firstInfo.children.find((c) => c.tagName === 'SPAN');
  assert.ok(firstImg && firstImg.className === 'fb-file-thumb' && firstImg.src === createdUrls[0]);
  assert.match(firstMeta.textContent, /^pasted-screenshot-\d{8}-\d{6}\.png \(6 B\)$/);

  // (c) Pasting a second PNG in the same second gets a unique deduped filename and second thumbnail
  const png2 = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 3, 4, 5])], 'image.png', { type: 'image/png' });
  firePaste({
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => png2 }],
  });
  assert.equal(els['fb-file-list'].children.length, 2);
  assert.equal(createdUrls.length, 2);
  const secondMeta = els['fb-file-list'].children[1].children[0].children.find((c) => c.tagName === 'SPAN');
  assert.notEqual(firstMeta.textContent.split(' ')[0], secondMeta.textContent.split(' ')[0]);

  // (d) Removing the first attached screenshot immediately revokes its blob URL (leaving #2 active)
  const firstRemoveBtn = els['fb-file-list'].children[0].children[1];
  firstRemoveBtn.click();
  assert.equal(els['fb-file-list'].children.length, 1);
  assert.deepEqual(revokedUrls, [createdUrls[0]]);

  // (e) Pasting while form is hidden (post-submit success view) is ignored
  els['fb-form'].hidden = true;
  const hiddenPrevented = firePaste({
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => png1 }],
  });
  assert.equal(hiddenPrevented, false);
  assert.equal(els['fb-file-list'].children.length, 1);
  els['fb-form'].hidden = false;

  // (f) Resetting via "Send another" revokes remaining blob URLs
  els['fb-another'].click();
  assert.equal(els['fb-file-list'].children.length, 0);
  assert.deepEqual(revokedUrls, [createdUrls[0], createdUrls[1]]);

  // (g) Enforces MAX_FILES = 5 when pasting 6 screenshots
  for (let i = 0; i < 6; i++) {
    firePaste({
      items: [{ kind: 'file', type: 'image/webp', getAsFile: () => new File([new Uint8Array([1, 2, 3])], 'x.webp', { type: 'image/webp' }) }],
    });
  }
  assert.equal(els['fb-file-list'].children.length, 5);
  assert.equal(els['fb-error'].hidden, false);
  assert.equal(els['fb-error'].textContent, 'Maximum 5 files allowed.');

  // (h) pagehide cleans up all remaining blob URLs
  for (const fn of winListeners.get('pagehide') || []) fn();
  assert.equal(revokedUrls.length, createdUrls.length);

  // (i) EN & DA locales mention Ctrl+V in feedbackPage drop-zone copy
  const enLocale = JSON.parse(fs.readFileSync(new URL('../content/locales/en.json', import.meta.url), 'utf8'));
  const daLocale = JSON.parse(fs.readFileSync(new URL('../content/locales/da.json', import.meta.url), 'utf8'));
  assert.match(enLocale.feedbackPage.dropHint, /Ctrl\+V/);
  assert.match(daLocale.feedbackPage.dropHint, /Ctrl\+V/);
}

// 23) Spam-limit keys cannot be traced back to an IP address (feedback-ip-aftryk-01).
//     Addresses come from the documentation range 192.0.2.0/24 (RFC 5737). The secret is random per run.
{
  const { createHash, createHmac, randomBytes } = await import('node:crypto');
  const secret = randomBytes(32).toString('hex');
  const realNow = Date.now;
  const at = (iso) => { Date.now = () => Date.parse(iso); };
  const jsonReq = (ip) => new Request('https://desk2d.com/api/feedback', {
    method: 'POST',
    headers: { Origin: 'https://desk2d.com', 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({ kind: 'bug', description: 'rate key privacy test' }),
  });
  // R2 double with conditional writes, list and delete, recording every rate-limit key it stores.
  const makeBucket = (seed = []) => {
    const store = new Map(seed.map((o) => [o.key, { etag: 'seed', value: o.value ?? '{}', uploaded: o.uploaded }]));
    let seq = 0;
    const rateKeys = [];
    return {
      store,
      rateKeys,
      async get(key) {
        const cur = store.get(key);
        return cur ? { etag: cur.etag, text: async () => cur.value } : null;
      },
      async put(key, value, opts = {}) {
        const cur = store.get(key);
        if (opts?.onlyIf?.etagDoesNotMatch === '*' && cur) return null;
        if (opts?.onlyIf?.etagMatches && (!cur || cur.etag !== opts.onlyIf.etagMatches)) return null;
        if (String(key).startsWith('_ratelimit/')) rateKeys.push(String(key));
        const etag = `e-${++seq}`;
        store.set(key, { etag, value: typeof value === 'string' ? value : '', uploaded: new Date(Date.now()) });
        return { key, etag };
      },
      async list({ prefix = '', limit = 1000 } = {}) {
        const objects = [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .slice(0, limit)
          .map(([key, v]) => ({ key, uploaded: v.uploaded }));
        return { objects, truncated: false };
      },
      async delete(keys) {
        for (const k of [].concat(keys)) store.delete(k);
      },
    };
  };
  // Every way to derive the key that is public in this repository, old and new, without the secret.
  const publicCandidates = (ip) => {
    const days = ['2026-12-24', '2026-12-23', new Date(Date.now()).toISOString().slice(0, 10)];
    const msgs = [`desk2d-feedback-rl:${ip}`, ip, ...days.map((d) => `desk2d-feedback-rl:v2:${d}:${ip}`)];
    const out = [];
    for (const m of msgs) {
      out.push(createHash('sha256').update(m).digest('hex'));
      out.push(createHmac('sha256', '').update(m).digest('hex'));
    }
    return out;
  };
  const traceBack = (storedKeys) => {
    for (let host = 0; host < 256; host++) {
      const ip = `192.0.2.${host}`;
      for (const cand of publicCandidates(ip)) {
        for (const k of storedKeys) {
          const hex = (k.match(/([a-f0-9]{16,})\.json$/) || [])[1];
          if (hex && cand.startsWith(hex)) return ip;
        }
      }
    }
    return null;
  };
  const origWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    // (a) With the secret: the stored key is not found by trying the documentation range.
    at('2026-12-24T12:00:00.000Z');
    const bucketA = makeBucket();
    const resA = await onRequestPost({ request: jsonReq('192.0.2.77'), env: { FEEDBACK_BUCKET: bucketA, FEEDBACK_RATE_SECRET: secret } });
    assert.equal(resA.status, 200);
    assert.ok(bucketA.rateKeys.length >= 1, 'the secret-keyed R2 spam limit must still store a counter');
    for (const k of bucketA.rateKeys) assert.equal(k.includes('192.0.2.77'), false);
    const found = traceBack(bucketA.rateKeys);
    assert.equal(found, null, `stored spam-limit key leads back to ${found} without the secret`);
    // ...whereas whoever holds the secret gets the same key again (the limit really is per address).
    const bucketA2 = makeBucket();
    await onRequestPost({ request: jsonReq('192.0.2.77'), env: { FEEDBACK_BUCKET: bucketA2, FEEDBACK_RATE_SECRET: secret } });
    assert.deepEqual(bucketA2.rateKeys, bucketA.rateKeys);

    // (b) The key changes every UTC day and with the secret.
    at('2026-12-25T12:00:00.000Z');
    const bucketB = makeBucket();
    await onRequestPost({ request: jsonReq('192.0.2.77'), env: { FEEDBACK_BUCKET: bucketB, FEEDBACK_RATE_SECRET: secret } });
    assert.equal(bucketB.rateKeys.length, 1);
    assert.notEqual(bucketB.rateKeys[0], bucketA.rateKeys[0], 'key must change with the UTC date');
    const bucketB2 = makeBucket();
    await onRequestPost({ request: jsonReq('192.0.2.77'), env: { FEEDBACK_BUCKET: bucketB2, FEEDBACK_RATE_SECRET: randomBytes(32).toString('hex') } });
    assert.notEqual(bucketB2.rateKeys[0], bucketB.rateKeys[0], 'key must change with the secret');

    // (c) Without a secret (or with a short one): feedback stays open, nothing IP-derived is stored,
    //     the limit still works inside the isolate, and the operator is warned instead of silently
    //     falling back to the old unsalted key.
    for (const [label, env, ip] of [
      ['missing', {}, '192.0.2.10'],
      ['too short', { FEEDBACK_RATE_SECRET: 'short' }, '192.0.2.11'],
    ]) {
      warnings.length = 0;
      let doCalls = 0;
      const bucketC = makeBucket();
      const envC = {
        FEEDBACK_BUCKET: bucketC,
        FEEDBACK_RATE_DO: { idFromName: () => { doCalls++; return {}; }, get: () => ({ fetch: async () => new Response('{"allowed":true}') }) },
        ...env,
      };
      const statuses = [];
      for (let i = 0; i < 6; i++) statuses.push((await onRequestPost({ request: jsonReq(ip), env: envC })).status);
      assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429], `${label} secret: limit must still apply per isolate`);
      assert.deepEqual(bucketC.rateKeys, [], `${label} secret: no IP-derived key may be written to R2`);
      assert.equal(doCalls, 0, `${label} secret: no IP-derived name may be sent to a Durable Object`);
      assert.ok(warnings.some((w) => w.includes('FEEDBACK_RATE_SECRET')), `${label} secret: operator must be warned`);
      assert.equal(warnings.some((w) => w.includes(ip)), false, 'the warning must not contain the address');
    }
    // Strict atomic mode cannot be honoured without a stable secret: it keeps failing closed as configured.
    const strict = await onRequestPost({ request: jsonReq('192.0.2.12'), env: { FEEDBACK_BUCKET: makeBucket(), FEEDBACK_REQUIRE_ATOMIC_RATE_LIMIT: 'true' } });
    assert.equal(strict.status, 503);

    // (d) The limit holds across UTC midnight (R2, Durable Object and in-isolate paths).
    const fakeDo = () => {
      const counters = new Map();
      return {
        names: counters,
        idFromName: (name) => ({ name }),
        get: ({ name }) => ({
          async fetch(_url, init) {
            const { maxRequests, windowSec } = JSON.parse(init.body);
            const now = Date.now();
            const c = counters.get(name);
            const live = c && c.expiresAt > now ? c : { count: 0, expiresAt: now + windowSec * 1000 };
            if (live.count >= maxRequests) return new Response('{"allowed":false}', { status: 429 });
            counters.set(name, { count: live.count + 1, expiresAt: live.expiresAt });
            return new Response('{"allowed":true}', { status: 200 });
          },
        }),
      };
    };
    for (const [label, makeEnv, ip] of [
      ['R2', () => ({ FEEDBACK_BUCKET: makeBucket(), FEEDBACK_RATE_SECRET: secret }), '192.0.2.20'],
      ['Durable Object', () => ({ FEEDBACK_RATE_DO: fakeDo(), FEEDBACK_BUCKET: { put: async () => {} }, FEEDBACK_RATE_SECRET: secret }), '192.0.2.21'],
      ['in-isolate', () => ({ FEEDBACK_BUCKET: { put: async () => {} }, FEEDBACK_RATE_SECRET: secret }), '192.0.2.22'],
      ['in-isolate without secret', () => ({ FEEDBACK_BUCKET: { put: async () => {} } }), '192.0.2.23'],
    ]) {
      const envD = makeEnv();
      const send = async (iso) => { at(iso); return (await onRequestPost({ request: jsonReq(ip), env: envD })).status; };
      const before = [];
      for (let i = 0; i < 5; i++) before.push(await send('2026-12-24T23:58:00.000Z'));
      assert.deepEqual(before, [200, 200, 200, 200, 200], `${label}: five allowed before midnight`);
      assert.equal(await send('2026-12-25T00:02:00.000Z'), 429, `${label}: limit must survive midnight`);
      assert.equal(await send('2026-12-25T00:07:59.000Z'), 429, `${label}: still limited inside the window`);
      assert.equal(await send('2026-12-25T00:08:30.000Z'), 200, `${label}: allowed again after the window`);
    }

    // (e) Expired rate-limit records are deleted by the code itself (old unsalted ones included);
    //     live counters and reports are kept.
    at('2026-12-24T12:00:00.000Z');
    const old = new Date(Date.parse('2026-12-13T09:00:00.000Z'));
    const fresh = new Date(Date.now() - 60_000);
    const bucketE = makeBucket([
      { key: `_ratelimit/${'a'.repeat(24)}.json`, uploaded: old },
      { key: `_ratelimit/v2/${'b'.repeat(32)}.json`, uploaded: new Date(Date.now() - 11 * 60_000) },
      { key: `_ratelimit/v2/${'c'.repeat(32)}.json`, uploaded: fresh },
      { key: 'reports/2026-12-13/D2D-20261213-ABCDEF/report.json', uploaded: old },
    ]);
    const resE = await onRequestPost({ request: jsonReq('192.0.2.30'), env: { FEEDBACK_BUCKET: bucketE, FEEDBACK_RATE_SECRET: secret } });
    assert.equal(resE.status, 200);
    assert.equal(bucketE.store.has(`_ratelimit/${'a'.repeat(24)}.json`), false, 'expired old-format key must be deleted');
    assert.equal(bucketE.store.has(`_ratelimit/v2/${'b'.repeat(32)}.json`), false, 'expired key must be deleted');
    assert.equal(bucketE.store.has(`_ratelimit/v2/${'c'.repeat(32)}.json`), true, 'live counter must be kept');
    assert.equal(bucketE.store.has('reports/2026-12-13/D2D-20261213-ABCDEF/report.json'), true, 'reports are never touched');
    assert.equal(bucketE.rateKeys.every((k) => bucketE.store.has(k)), true, 'the counter just written must be kept');
    assert.equal(getActiveRateLockCount(), 0);
  } finally {
    Date.now = realNow;
    console.warn = origWarn;
  }
}

console.log('✔ functions/api/feedback.js and website feedback client passed all 23 tests');
