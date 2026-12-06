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

// 5) Other methods are refused
{
  const res = call('yt', 'POST');
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
}

console.log('✔ All /go/:slug campaign-link tests passed');
