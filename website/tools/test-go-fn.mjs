#!/usr/bin/env node
// Unit tests for Cloudflare Pages Function `functions/go/[slug].js` (campaign short links).
// Verifies same-site 302s, zero cookies, no-store headers, open-redirect resistance and method checks.
import assert from 'node:assert/strict';
import { onRequest, resolveCampaignTarget } from '../functions/go/[slug].js';
import { CAMPAIGN_TARGETS } from '../functions/go/targets.js';

const call = (slug, method = 'GET') =>
  onRequest({ request: new Request(`https://desk2d.com/go/${slug}`, { method }), params: { slug } });

// 1) Every configured slug resolves to a same-site path
for (const [slug, dest] of Object.entries(CAMPAIGN_TARGETS)) {
  assert.match(slug, /^[a-z0-9-]+$/, `bad slug ${slug}`);
  assert.equal(resolveCampaignTarget(slug), dest);
  assert.ok(dest.startsWith('/') && !dest.startsWith('//'), `${slug} must be same-site`);
}

// 2) GET and HEAD return 302 with strict headers and no cookies
for (const method of ['GET', 'HEAD']) {
  const res = call('fb-laser', method);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/da/');
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store');
  assert.match(res.headers.get('X-Robots-Tag') || '', /noindex/i);
}

// 3) Unknown / hostile slugs fall back to the home page (never off-site)
for (const bad of ['', 'unknown', '__proto__', 'constructor', '../app/', 'https://evil.example', '//evil.example']) {
  assert.equal(resolveCampaignTarget(bad), null, `expected null for "${bad}"`);
  const res = call(bad);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/');
}

// 4) Off-site or protocol-relative destinations in a custom map are rejected
assert.equal(resolveCampaignTarget('x', { x: 'https://evil.example/' }), null);
assert.equal(resolveCampaignTarget('x', { x: '//evil.example/' }), null);
assert.equal(resolveCampaignTarget('x', { x: '/../etc' }), null);

// 5) Chinese videos: every listed YouTube slug (also shorts and -pin, not -da) has <slug>-zh -> /zh/
{
  const zhSlugs = Object.keys(CAMPAIGN_TARGETS).filter((slug) => slug.endsWith('-zh'));
  const youtubeSources = Object.keys(CAMPAIGN_TARGETS).filter((slug) =>
    /^yt(?:-|$)/.test(slug) && !slug.endsWith('-zh') && !slug.endsWith('-da') && !slug.startsWith('yt-test-probe'));
  assert.ok(youtubeSources.length > 100, 'expected the full YouTube slug list');
  for (const slug of youtubeSources) {
    assert.equal(resolveCampaignTarget(`${slug}-zh`), '/zh/', `${slug}-zh must lead to /zh/`);
  }
  assert.equal(zhSlugs.length, youtubeSources.length, 'only listed YouTube slugs get a -zh variant');
  for (const slug of ['yt-zh', 'yt-tour-zh', 'yt-shorts-zh', 'yt-gasket-pin-zh', 'yt-cardboardplasma-zh', 'yt-channel-zh']) {
    const res = call(slug);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), '/zh/', `${slug} must redirect to /zh/`);
    assert.equal(res.headers.get('Set-Cookie'), null);
  }
  // Danish slugs, the excluded test probe, non-YouTube channels and unknown slugs get no -zh variant
  for (const slug of ['yt-da-zh', 'yt-tour-da-zh', 'yt-test-probe-zh', 'fb-zh', 'ext-lightburn-zh', 'github-zh', 'yt-unknown-zh', 'yt-tour-zh-zh']) {
    assert.equal(resolveCampaignTarget(slug), null, `expected no target for ${slug}`);
    assert.equal(call(slug).headers.get('Location'), '/', `${slug} must behave like any unknown slug`);
  }
}

// 6) Bilibili: one short link to the Chinese page
{
  const res = call('bili');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/zh/');
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(call('BILI').headers.get('Location'), '/zh/');
}

// 7) Existing English and Danish links keep their targets
for (const [slug, dest] of Object.entries({
  'yt': '/', 'yt-da': '/da/', 'yt-tour': '/', 'yt-tour-da': '/da/', 'yt-shorts': '/', 'yt-shorts-da': '/da/',
  'yt-gasket-pin': '/', 'yt-pin': '/', 'yt-channel-da': '/da/', 'yt-app': '/app/', 'yt-app-da': '/app/',
  'yt-test-probe': '/', 'fb-laser': '/da/', 'ext-reddit-cad-da': '/da/', 'linkedin': '/', 'github': '/',
})) {
  assert.equal(call(slug).headers.get('Location'), dest, `${slug} must still lead to ${dest}`);
}
for (const [slug, dest] of Object.entries(CAMPAIGN_TARGETS)) {
  if (slug.endsWith('-zh') || slug === 'bili') continue;
  assert.notEqual(dest, '/zh/', `${slug} is not a Chinese link`);
}

// 8) Other methods are refused
{
  const res = call('yt', 'POST');
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
}

console.log('✔ All /go/:slug campaign-link tests passed');
