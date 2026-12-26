#!/usr/bin/env node
// Unit tests for Cloudflare Pages Function `functions/go/[slug].js` (campaign short links).
// Verifies same-site 302s, zero cookies, no-store headers, open-redirect resistance and method checks.
import assert from 'node:assert/strict';
import { onRequest, resolveCampaignTarget } from '../functions/go/[slug].js';
import { CAMPAIGN_TARGETS, youtubeLanguageTarget } from '../functions/go/targets.js';

const call = (slug, method = 'GET', query = '') =>
  onRequest({ request: new Request(`https://desk2d.com/go/${slug}${query}`, { method }), params: { slug } });
// A known link lands on its page with one coarse channel label (?via=…); only the page part is compared here.
const pathOf = (res) => (res.headers.get('Location') || '').split('?')[0];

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
  assert.equal(res.headers.get('Location'), '/da/?via=facebook');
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

// 5) Video slugs in Danish and Chinese descriptions reach the page in that language, listed or not
{
  const listedYouTube = Object.keys(CAMPAIGN_TARGETS).filter((slug) =>
    /^yt(?:-|$)/.test(slug) && !slug.endsWith('-da') && !slug.startsWith('yt-test-probe'));
  assert.ok(listedYouTube.length > 100, 'expected the full YouTube slug list');
  for (const slug of listedYouTube) {
    assert.equal(resolveCampaignTarget(`${slug}-zh`), '/zh/', `${slug}-zh must lead to /zh/`);
  }
  // Synthetic video names that are not listed in targets.js
  for (const [slug, dest] of Object.entries({
    'yt-example-command-guide-da': '/da/',
    'yt-example-command-guide-zh': '/zh/',
    'yt-sample2-da': '/da/',
    'yt-sample2-zh': '/zh/',
    'yt-tour-zh': '/zh/', 'yt-shorts-zh': '/zh/', 'yt-gasket-pin-zh': '/zh/', 'yt-zh': '/zh/',
  })) {
    const res = call(slug);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), `${dest}?via=youtube`, `${slug} must redirect to ${dest}`);
    assert.equal(res.headers.get('Set-Cookie'), null);
  }
  assert.equal(call('YT-Sample2-ZH').headers.get('Location'), '/zh/?via=youtube');
  // Anything else unlisted keeps falling back to the home page
  for (const slug of [
    'yt-example-command-guide', 'yt-sample2-en', 'yt-test-probe-zh', 'yt-test-probe-x-da',
    'yt--da', 'yt-sample-', 'yt-da-', 'ytx-sample-da', 'yt_sample-da', 'fb-zh', 'ext-lightburn-zh',
    'github-zh', 'yt-sample-zh/../', `yt-${'a'.repeat(80)}-da`,
  ]) {
    assert.equal(resolveCampaignTarget(slug), null, `expected no target for ${slug}`);
    assert.equal(call(slug).headers.get('Location'), '/', `${slug} must behave like any unknown slug`);
  }
  assert.equal(resolveCampaignTarget(`yt-${'a'.repeat(71)}-da`), '/da/', '80 characters is the limit');
  // Only the fixed language pages come from the rule, never anything from the address
  assert.deepEqual(new Set([
    youtubeLanguageTarget('yt-a-da'), youtubeLanguageTarget('yt-a-zh'), youtubeLanguageTarget('yt-a'),
  ]), new Set(['/da/', '/zh/', null]));
}

// 6) Bilibili: one short link to the Chinese page
{
  const res = call('bili');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/zh/?via=bilibili');
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(call('BILI').headers.get('Location'), '/zh/?via=bilibili');
  // F-066: the link on our Bilibili profile page
  assert.equal(call('bili-profil').headers.get('Location'), '/zh/?via=bilibili');
}

// 7) Existing English and Danish links keep their targets
for (const [slug, dest] of Object.entries({
  'yt': '/', 'yt-da': '/da/', 'yt-tour': '/', 'yt-tour-da': '/da/', 'yt-shorts': '/', 'yt-shorts-da': '/da/',
  'yt-gasket-pin': '/', 'yt-pin': '/', 'yt-channel-da': '/da/', 'yt-app': '/app/', 'yt-app-da': '/app/',
  'yt-test-probe': '/', 'fb-laser': '/da/', 'ext-reddit-cad-da': '/da/', 'linkedin': '/', 'github': '/',
})) {
  assert.equal(pathOf(call(slug)), dest, `${slug} must still lead to ${dest}`);
}
for (const [slug, dest] of Object.entries(CAMPAIGN_TARGETS)) {
  if (slug === 'bili' || slug === 'bili-profil') continue;
  assert.notEqual(dest, '/zh/', `${slug} is not a Chinese link`);
}
// A listed slug keeps its own target even when it looks like a language variant
assert.equal(resolveCampaignTarget('yt-app-da'), '/app/');
assert.equal(resolveCampaignTarget('yt-test-probe-da'), '/da/');

// 8) The channel label is one of four fixed words and never carries the slug, an ID or anything from the request
{
  const seen = new Set();
  for (const slug of Object.keys(CAMPAIGN_TARGETS)) {
    const location = call(slug, 'GET', '?id=123&utm_source=x&ref=abc').headers.get('Location');
    assert.ok(location.startsWith('/'), `${slug} stays on our own site`);
    const query = location.includes('?') ? location.slice(location.indexOf('?') + 1) : '';
    const params = new URLSearchParams(query);
    for (const key of params.keys()) assert.ok(['via', 'notrack'].includes(key), `${slug}: unexpected ${key} in ${location}`);
    assert.ok(!/123|abc|utm/.test(location), `${slug}: nothing from the request is passed on (${location})`);
    if (params.has('via')) seen.add(params.get('via'));
  }
  assert.deepEqual([...seen].sort(), ['bilibili', 'facebook', 'other', 'youtube']);
  for (const [slug, via] of Object.entries({ 'yt-tour': 'youtube', 'fb': 'facebook', 'fb-tl': 'facebook', 'bili': 'bilibili',
    'ext-reddit-cad': 'other', 'linkedin': 'other', 'github': 'other' })) {
    assert.equal(new URLSearchParams(call(slug).headers.get('Location').split('?')[1]).get('via'), via, `${slug} is ${via}`);
  }
  // The test probe (#60) carries no label and always lands with ?notrack=1, so checks are never counted;
  // links straight into the app carry no label
  assert.equal(call('yt-test-probe').headers.get('Location'), '/?notrack=1');
  assert.equal(call('yt-test-probe-da').headers.get('Location'), '/da/?notrack=1');
  assert.equal(call('yt-app').headers.get('Location'), '/app/');
  // ?notrack=1 is passed on, so the landing page is not counted either
  assert.equal(call('yt-tour', 'GET', '?notrack=1').headers.get('Location'), '/?via=youtube&notrack=1');
  assert.equal(call('yt-app', 'GET', '?notrack').headers.get('Location'), '/app/?notrack=1');
  assert.equal(call('nope', 'GET', '?notrack=1').headers.get('Location'), '/?notrack=1', 'an unknown slug keeps notrack');
  assert.equal(call('nope').headers.get('Location'), '/');
}

// 9) Other methods are refused
{
  const res = call('yt', 'POST');
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
}

console.log('✔ All /go/:slug campaign-link tests passed');
