#!/usr/bin/env node
// Unit test suite for Cloudflare Pages Function `functions/v/[slug].js` (video tutorial redirects).
// Verifies allowlisted YouTube-only 302s, zero cookies, no-store/no-referrer headers,
// open-redirect resistance, channel fallback, method checks, and parity with content/youtube.json.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BILIBILI_PROFILE_URL, isSafeYouTubeUrl, onRequest, resolveVideoTarget } from '../functions/v/[slug].js';
import { onRequest as onIndexRequest } from '../functions/v/index.js';
import { VIDEO_CHANNEL_URL, VIDEO_TARGETS } from '../functions/v/targets.js';

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const youtubeData = JSON.parse(fs.readFileSync(path.join(SITE, 'content', 'youtube.json'), 'utf8'));

const toVideoSlug = (v) =>
  String(v.slug || v.id || '')
    .trim()
    .toLowerCase()
    .replace(/^minute-/, '')
    .replace(/-3min$/, '');

// 1) Targets stay in parity with website/content/youtube.json
assert.equal(VIDEO_CHANNEL_URL, youtubeData.channel.url, 'VIDEO_CHANNEL_URL must match youtube.json channel.url');
assert.equal(VIDEO_TARGETS.channel, youtubeData.channel.url, 'channel slug must match youtube.json channel.url');

const liveVideos = (youtubeData.videos || []).filter((v) => v.status === 'live');
assert.ok(liveVideos.length > 0, 'expected at least one live video in youtube.json');
for (const v of liveVideos) {
  const slug = toVideoSlug(v);
  assert.match(slug, /^[a-z0-9-]+$/, `bad slug derived for ${v.id}: ${slug}`);
  const expected = `https://www.youtube.com/watch?v=${v.youtubeId}`;
  assert.equal(VIDEO_TARGETS[slug], expected, `slug "${slug}" must point to ${expected}`);
  assert.equal(resolveVideoTarget(slug), expected);
}
for (const [slug, dest] of Object.entries(VIDEO_TARGETS)) {
  assert.match(slug, /^[a-z0-9-]+$/, `bad slug ${slug}`);
  assert.ok(isSafeYouTubeUrl(dest), `destination for "${slug}" must be an allowlisted YouTube HTTPS URL`);
}

// 1b) Every in-app Help Center video slug resolves in VIDEO_TARGETS (no dead links in HelpModal)
const helpContentSrc = fs.readFileSync(path.resolve(SITE, '..', 'src', 'libs', 'core', 'helpContent.ts'), 'utf8');
const appVideoSlugs = Array.from(helpContentSrc.matchAll(/makeVideo\(\{\s*slug:\s*'([a-z0-9-]+)'/g), (m) => m[1]);
assert.ok(appVideoSlugs.length >= 16, `expected >=16 in-app help video slugs, found ${appVideoSlugs.length}`);
for (const slug of appVideoSlugs) {
  assert.ok(
    resolveVideoTarget(slug),
    `in-app Help Center video slug "${slug}" is missing from website/functions/v/targets.js`,
  );
}

const call = (slug, method = 'GET') =>
  onRequest({ request: new Request(`https://desk2d.com/v/${slug}`, { method }), params: { slug } });

// 2) GET and HEAD return 302 with strict headers and zero cookies
for (const method of ['GET', 'HEAD']) {
  const res = call('layers', method);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), VIDEO_TARGETS.layers);
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store');
  assert.match(res.headers.get('Cache-Control') || '', /no-store/i);
  assert.match(res.headers.get('X-Robots-Tag') || '', /noindex/i);
}

// 3) Bare /v/ index redirects cleanly to the channel
for (const method of ['GET', 'HEAD']) {
  const res = onIndexRequest({ request: new Request('https://desk2d.com/v/', { method }), params: {} });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), VIDEO_CHANNEL_URL);
  assert.equal(res.headers.get('Set-Cookie'), null);
}

// 4) Unknown, prototype-pollution, path-traversal, and URL-injection slugs fall back to the Desk2D channel
for (const bad of ['', 'unknown', '__proto__', 'constructor', 'toString', '../app/', 'https://evil.example', '//evil.example', 'tour?x=1']) {
  assert.equal(resolveVideoTarget(bad), null, `expected null for "${bad}"`);
  const res = call(bad);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), VIDEO_CHANNEL_URL);
  assert.equal(res.headers.get('Set-Cookie'), null);
}

// 5) Non-YouTube or non-HTTPS destinations in a custom map are rejected defensively
for (const evil of [
  'https://evil.example/watch?v=abc',
  'https://youtube.com.evil.example/watch?v=abc',
  'http://www.youtube.com/watch?v=abc',
  'javascript:alert(1)',
  '//www.youtube.com/watch?v=abc',
  'https://user:pass@youtu.be/abc',
]) {
  assert.equal(resolveVideoTarget('x', { x: evil }), null, `expected rejection for "${evil}"`);
}

// 6) F-066: /v/bilibili is the one fixed link to our Bilibili channel; other slugs never reach Bilibili
{
  for (const slug of ['bilibili', 'BILIBILI']) {
    const res = call(slug);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), BILIBILI_PROFILE_URL);
    assert.equal(res.headers.get('Set-Cookie'), null);
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  }
  assert.equal(BILIBILI_PROFILE_URL, 'https://space.bilibili.com/3747599385365764');
  assert.equal(resolveVideoTarget('bilibili'), null, 'Bilibili is not a YouTube video target');
  for (const slug of ['bili', 'bilibili-x', 'space']) assert.ok(!call(slug).headers.get('Location').includes('bilibili'), slug);
}

// 7) Non-GET/HEAD methods are refused
{
  const res = call('tour', 'POST');
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
}

console.log(`✔ All /v/:slug YouTube redirect tests passed (${Object.keys(VIDEO_TARGETS).length} targets verified)`);
