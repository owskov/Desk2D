#!/usr/bin/env node
// Post-deploy live verification for desk2d.com and its online /app/ edition.
// Confirms that production actually serves the expected Desk2D version & commit,
// that /app/sw.js is NOT cached by Cloudflare/browsers (catching max-age=14400),
// that /app/ index.html + sw.js + entry bundle are consistent, that no cookies
// or AI bundle bytes leak into production, and that every /v/<slug> video link the
// app ships redirects to its own YouTube video instead of falling back to the channel.
//
// Usage:
//   node website/tools/verify-live-deploy.mjs
//   node website/tools/verify-live-deploy.mjs --expect-commit $(git rev-parse HEAD)
//   node website/tools/verify-live-deploy.mjs --url https://desk2d.com --expect-version 1.0.0-beta.2
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_DIR = path.resolve(TOOLS_DIR, '..');
const REPO_DIR = path.resolve(WEBSITE_DIR, '..');

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: node website/tools/verify-live-deploy.mjs [options]

Options:
  --url <origin>             Base URL to verify (default: siteUrl from website/site.config.json)
  --expect-version <semver>  Expected Desk2D version (default: version from package.json)
  --expect-commit <sha>      Optional git commit SHA (full or >=7-char prefix) expected in /app/source/SOURCES.txt
  --timeout <ms>             Per-request timeout in ms (default: 15000)
`);
  process.exit(0);
}

function getArg(flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return '';
  return String(args[idx + 1] || '').trim();
}

const siteConfig = JSON.parse(fs.readFileSync(path.join(WEBSITE_DIR, 'site.config.json'), 'utf8'));
const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package.json'), 'utf8'));

const baseUrl = (getArg('--url') || siteConfig.siteUrl || 'https://desk2d.com').replace(/\/+$/, '');
const expectVersion = getArg('--expect-version') || String(rootPkg.version || '').trim();
const expectCommit = getArg('--expect-commit').toLowerCase();
const timeoutMs = Number(getArg('--timeout') || '15000');

const results = [];
const record = (ok, label, detail = '') => {
  results.push({ ok, label, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${label}${detail ? ` — ${detail}` : ''}`);
};

function parsePositiveMaxAge(cacheControl) {
  const m = String(cacheControl || '').match(/(?:^|,)\s*max-age\s*=\s*(\d+)/i);
  if (!m) return 0;
  return Number(m[1]) || 0;
}

async function fetchChecked(urlPath) {
  const url = `${baseUrl}${urlPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'cache-control': 'no-cache' },
    });
    const text = await res.text();
    return { url, status: res.status, headers: res.headers, text };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  console.log(`Verifying live deployment at ${baseUrl} (expected version: ${expectVersion}${expectCommit ? `, commit: ${expectCommit}` : ''})\n`);

  // 1) Marketing homepage & Cookie Policy
  const home = await fetchChecked('/');
  record(home.status === 200, 'GET / returns HTTP 200', `HTTP ${home.status}`);
  record(!home.headers.get('set-cookie'), 'GET / sets zero HTTP Set-Cookie headers');
  record(home.text.includes(expectVersion), `GET / references version ${expectVersion}`);
  record(home.text.includes('id="videos"'), 'GET / includes YouTube video guides section');
  record(!/Ole\s+Bisballe|Wiedemann|owskov18/i.test(home.text), 'GET / contains no personal author attribution');

  const cookiesEn = await fetchChecked('/cookies/');
  record(cookiesEn.status === 200 && cookiesEn.text.includes('d2d_consent'), 'GET /cookies/ returns HTTP 200 with Cookie Policy', `HTTP ${cookiesEn.status}`);
  const cookiesDa = await fetchChecked('/da/cookies/');
  record(cookiesDa.status === 200 && cookiesDa.text.includes('d2d_consent'), 'GET /da/cookies/ returns HTTP 200 with Danish Cookie Policy', `HTTP ${cookiesDa.status}`);

  // 1b) Public release manifest (/version.json) for in-app update checks
  const verManifest = await fetchChecked('/version.json');
  record(verManifest.status === 200, 'GET /version.json returns HTTP 200', `HTTP ${verManifest.status}`);
  record(!verManifest.headers.get('set-cookie'), 'GET /version.json sets zero cookies');
  const verCc = (verManifest.headers.get('cache-control') || '').toLowerCase();
  record(
    parsePositiveMaxAge(verCc) === 0 && verCc.includes('no-store'),
    'GET /version.json is uncached (no-store)',
    `Cache-Control: ${verCc || '(missing)'}`,
  );
  record(
    (verManifest.headers.get('access-control-allow-origin') || '').trim() === '*',
    'GET /version.json allows CORS (Access-Control-Allow-Origin: *)',
    `ACAO: ${verManifest.headers.get('access-control-allow-origin') || '(missing)'}`,
  );
  record(
    (verManifest.headers.get('cross-origin-resource-policy') || '').trim().toLowerCase() === 'cross-origin',
    'GET /version.json sets Cross-Origin-Resource-Policy: cross-origin',
    `CORP: ${verManifest.headers.get('cross-origin-resource-policy') || '(missing)'}`,
  );
  let verJsonOk = false;
  try {
    const parsed = JSON.parse(verManifest.text);
    verJsonOk = parsed && parsed.version === expectVersion;
  } catch {
    verJsonOk = false;
  }
  record(verJsonOk, `GET /version.json matches version ${expectVersion}`);

  // 2) Online app shell (/app/)
  const app = await fetchChecked('/app/');
  record(app.status === 200, 'GET /app/ returns HTTP 200', `HTTP ${app.status}`);
  record(!app.headers.get('set-cookie'), 'GET /app/ sets zero cookies');
  const appCsp = app.headers.get('content-security-policy') || '';
  record(appCsp.includes("'wasm-unsafe-eval'"), 'GET /app/ sends strict app CSP');
  const appCc = app.headers.get('cache-control') || '';
  const appMaxAge = parsePositiveMaxAge(appCc);
  record(appMaxAge === 0, 'GET /app/ HTML is not cached with positive max-age', `Cache-Control: ${appCc || '(missing)'}`);

  const entryMatch = app.text.match(/<script\b[^>]*type=["']module["'][^>]*src=["'](\.\/assets\/[^"']+\.js)["']/i);
  const entryAsset = entryMatch ? entryMatch[1] : '';
  record(Boolean(entryAsset), 'GET /app/ references versioned module entry script', entryAsset || 'not found');

  // 3) Service worker (/app/sw.js)
  const sw = await fetchChecked('/app/sw.js');
  record(sw.status === 200, 'GET /app/sw.js returns HTTP 200', `HTTP ${sw.status}`);
  const swCc = sw.headers.get('cache-control') || '';
  const swCcLower = swCc.toLowerCase();
  const swMaxAge = parsePositiveMaxAge(swCc);
  record(
    swMaxAge === 0 && swCcLower.includes('no-store'),
    'GET /app/sw.js is uncached (no positive max-age & includes no-store)',
    `Cache-Control: ${swCc || '(missing)'}${swMaxAge > 0 ? ' — check website/_headers and Cloudflare Browser Cache TTL = Respect Existing Headers' : ''}`,
  );

  const swVerMatch = sw.text.match(/const CACHE_VERSION = '([^']+)';/);
  const swAssetsMatch = sw.text.match(/const RAW_BUILD_ASSETS = (\[[^\]]*\]);/);
  record(Boolean(swVerMatch), 'GET /app/sw.js has stamped CACHE_VERSION', swVerMatch ? swVerMatch[1] : 'missing');
  let swHasEntry = false;
  if (swAssetsMatch && entryAsset) {
    try {
      const assets = JSON.parse(swAssetsMatch[1]);
      swHasEntry = Array.isArray(assets) && assets.includes(entryAsset);
    } catch {
      swHasEntry = false;
    }
  }
  record(swHasEntry, 'GET /app/sw.js precache manifest matches /app/ entry script', entryAsset || 'missing');
  record(sw.text.includes('DESK2D_SKIP_WAITING'), 'GET /app/sw.js supports safe client-driven update activation (DESK2D_SKIP_WAITING)');

  // 4) Entry JS bundle
  if (entryAsset) {
    const bundlePath = `/app/${entryAsset.replace(/^\.\//, '')}`;
    const bundle = await fetchChecked(bundlePath);
    record(bundle.status === 200, `GET ${bundlePath} returns HTTP 200`, `HTTP ${bundle.status}`);
    record(bundle.text.includes(expectVersion), `Live JS bundle contains version ${expectVersion}`);
    record(!bundle.text.includes('free2dcad_ai_settings_v1'), 'Live JS bundle is clean v1 (zero AI bytes)');
  }

  // 5) GPL-3.0 corresponding source manifest (/app/source/SOURCES.txt)
  const sources = await fetchChecked('/app/source/SOURCES.txt');
  record(sources.status === 200, 'GET /app/source/SOURCES.txt returns HTTP 200', `HTTP ${sources.status}`);
  record(
    sources.text.includes(`Desk2D ${expectVersion}`),
    `GET /app/source/SOURCES.txt matches version ${expectVersion}`,
  );
  const commitMatch = sources.text.match(/commit\s+([0-9a-f]{7,40})/i);
  const liveCommit = commitMatch ? commitMatch[1].toLowerCase() : '';
  record(Boolean(liveCommit), 'GET /app/source/SOURCES.txt records exact source commit SHA', liveCommit || 'not found');
  if (expectCommit) {
    record(
      Boolean(liveCommit) && (liveCommit.startsWith(expectCommit) || expectCommit.startsWith(liveCommit)),
      `Live /app/ source commit matches expected ${expectCommit}`,
      `live=${liveCommit || 'none'}`,
    );
  }

  // 6) Video links: F1 Help and Academy open desk2d.com/v/<slug>. A slug the live site does not know falls back
  //    to the YouTube channel, whose home page plays another film, so every slug in targets.js must resolve live.
  const targetsSrc = fs.readFileSync(path.join(WEBSITE_DIR, 'functions', 'v', 'targets.js'), 'utf8');
  const frozen = /VIDEO_TARGETS = Object\.freeze\((\{[\s\S]*?\})\);/.exec(targetsSrc);
  const targets = frozen ? JSON.parse(frozen[1]) : {};
  const wrongVideoLinks = [];
  const slugs = Object.keys(targets).filter((slug) => slug !== 'channel');
  for (let i = 0; i < slugs.length; i += 8) {
    await Promise.all(
      slugs.slice(i, i + 8).map(async (slug) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(`${baseUrl}/v/${slug}?notrack=1`, { redirect: 'manual', signal: controller.signal });
          const location = res.headers.get('location') || '';
          if (res.status !== 302 || location !== targets[slug]) wrongVideoLinks.push(`${slug} → ${location || `HTTP ${res.status}`}`);
        } catch (err) {
          wrongVideoLinks.push(`${slug} → ${err?.message || err}`);
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  }
  record(
    slugs.length > 0 && wrongVideoLinks.length === 0,
    `All ${slugs.length} /v/<slug> video links redirect to their own video (not the channel)`,
    wrongVideoLinks.length ? `${wrongVideoLinks.length} wrong: ${wrongVideoLinks.slice(0, 5).join('; ')}${wrongVideoLinks.length > 5 ? ' …' : ''}` : '',
  );

  const failed = results.filter((r) => !r.ok);
  console.log('');
  if (failed.length > 0) {
    console.error(`FAIL: ${failed.length}/${results.length} live deployment check(s) failed.`);
    process.exit(1);
  }
  console.log(`PASS: All ${results.length} live deployment checks succeeded for Desk2D ${expectVersion}.`);
}

main().catch((err) => {
  console.error(`FAIL: Live deployment verification errored: ${err?.message || err}`);
  process.exit(1);
});
