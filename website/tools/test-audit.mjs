#!/usr/bin/env node
// Negative test for the build's header & privacy audit: runs build.mjs in throw-away copies of website/
// with deliberately broken _headers files, site scripts, and media links. Every variant must FAIL the build.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const orig = fs.readFileSync(path.join(SITE, '_headers'), 'utf8');
const cfg = JSON.parse(fs.readFileSync(path.join(SITE, 'site.config.json'), 'utf8'));
const hasAppDemo = Boolean(cfg.demo && cfg.demo.url);

const siteRuleLast = (t) => {
  const blocks = t.split(/\n(?=\S)/);
  const site = blocks.find((b) => b.startsWith('/*\n') || b.startsWith('/*\r\n'));
  return `${blocks.filter((b) => b !== site).join('\n').trimEnd()}\n\n${site}`;
};
const variants = {
  'duplicate connect-src in site policy': orig.replace("connect-src 'self';", "connect-src 'self'; connect-src *;"),
  'site script-src unsafe-inline': orig.replace("script-src 'self'; style-src 'self'; img-src 'self'", "script-src 'self' 'unsafe-inline'; style-src 'self'; img-src 'self'"),
  'Set-Cookie header': orig.replace('X-Content-Type-Options: nosniff', 'X-Content-Type-Options: nosniff\n  Set-Cookie: a=b'),
  'weaker CSP on one real media file': `${orig.trimEnd()}\n\n/media/og-card.png\n  ! Content-Security-Policy\n  Content-Security-Policy: default-src *\n`,
  'feedback connect-src widened to another origin': orig.replace("media-src 'none'; font-src 'self'; connect-src 'self'; manifest-src 'none';", "media-src 'none'; font-src 'self'; connect-src 'self' https://evil.example; manifest-src 'none';"),
};
if (hasAppDemo) {
  variants['/* rule moved to the end'] = siteRuleLast(orig);
  variants['no "!" detach'] = orig.replace(/^\s*! Content-Security-Policy\r?\n/gm, '');
  variants['app connect-src to another origin'] = orig.replace("connect-src 'self' data: blob:", "connect-src 'self' https://evil.example data: blob:");
  variants['app sw.js missing no-store'] = orig.replace('Cache-Control: no-cache, no-store, must-revalidate', 'Cache-Control: no-cache');
  variants['app sw.js missing CDN-Cache-Control no-store'] = orig.replace(/^\s*CDN-Cache-Control: no-store\r?\n/gm, '');
  variants['app document CSP missing JSRUN hash'] = orig.replace(/ 'sha256-[^']+'/g, '');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-audit-'));
let ok = true;
try {
  const work = path.join(tmp, 'website');
  fs.cpSync(SITE, work, { recursive: true, filter: (src) => !/[\\/](dist|_capture|node_modules|\.cache)([\\/]|$)/.test(path.relative(SITE, src) ? `/${path.relative(SITE, src)}` : '') });
  const repoCmdSrc = path.resolve(SITE, '..', 'src', 'libs', 'core', 'commands.ts');
  const tmpCmdDst = path.join(tmp, 'src', 'libs', 'core', 'commands.ts');
  fs.mkdirSync(path.dirname(tmpCmdDst), { recursive: true });
  fs.copyFileSync(repoCmdSrc, tmpCmdDst);
  const repoRegSrc = path.resolve(SITE, '..', 'src', 'libs', 'core', 'featureRegistry.ts');
  const tmpRegDst = path.join(tmp, 'src', 'libs', 'core', 'featureRegistry.ts');
  fs.copyFileSync(repoRegSrc, tmpRegDst);
  const bootstrap = path.join('src', 'libs', 'scripting', 'jsMacroFrame.js');
  fs.mkdirSync(path.dirname(path.join(tmp, bootstrap)), { recursive: true });
  fs.copyFileSync(path.resolve(SITE, '..', bootstrap), path.join(tmp, bootstrap));
  for (const extraRel of ['vite.config.ts', path.join('public', 'sw.js')]) {
    const srcFile = path.resolve(SITE, '..', extraRel);
    if (fs.existsSync(srcFile)) {
      const dstFile = path.join(tmp, extraRel);
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      fs.copyFileSync(srcFile, dstFile);
    }
  }
  for (const [name, text] of Object.entries(variants)) {
    if (text === orig) { console.log(`✖ variant "${name}" did not change _headers (test is stale)`); ok = false; continue; }
    fs.writeFileSync(path.join(work, '_headers'), text);
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('_headers:')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: ${name}${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(path.join(work, '_headers'), orig);

  const js = path.join(work, 'src', 'assets', 'main.js');
  const origJs = fs.readFileSync(js, 'utf8');
  for (const [name, line, word] of [
    ['document.cookie', 'void document.cookie;', 'uses cookie'],
    ["document['cookie']", "void document['cookie'];", 'uses cookie'],
    ['document["cookie"]', 'void document["cookie"];', 'uses cookie'],
    ['document[`cookie`]', 'void document[`cookie`];', 'uses cookie'],
    ['self.caches?.open', "void self.caches?.open('x');", 'uses caches'],
    ["window['fetch']", "void window['fetch']('/x');", 'uses fetch'],
    ['globalThis.localStorage', 'void globalThis.localStorage;', 'uses localStorage'],
    ['navigator.storage.getDirectory (OPFS)', "void navigator.storage.getDirectory().then((d) => d.getFileHandle('x', { create: true }));", 'uses getDirectory'],
    ['same-origin beacon to an unlisted path', "new Image().src = '/collect.gif';", 'not a published file'],
    ['same-origin beacon with a query string', "new Image().src = '/favicon.svg?visit=1';", 'query string'],
  ]) {
    fs.writeFileSync(js, `${origJs}\n${line}\n`);
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes(word)) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: script uses ${name}${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(js, origJs);

  const fbJs = path.join(work, 'src', 'assets', 'feedback.js');
  const origFbJs = fs.readFileSync(fbJs, 'utf8');
  for (const [name, line, word] of [
    ['feedback.js localStorage', 'void localStorage;', 'uses localStorage'],
    ['feedback.js off-site fetch', "fetch('https://evil.example/api');", 'contains an absolute URL'],
    ['feedback.js unlisted same-origin path', "fetch('/api/other');", 'not a published file'],
  ]) {
    fs.writeFileSync(fbJs, `${origFbJs}\n${line}\n`);
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes(word)) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: ${name}${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(fbJs, origFbJs);

  const anJs = path.join(work, 'src', 'assets', 'analytics.js');
  const origAnJs = fs.readFileSync(anJs, 'utf8');
  for (const [name, line, word] of [
    ['analytics.js localStorage', 'void localStorage;', 'uses localStorage'],
    ['analytics.js off-site fetch', "fetch('https://evil.example/collect');", 'contains an absolute URL'],
    ['analytics.js unlisted same-origin path', "fetch('/api/other');", 'not a published file'],
  ]) {
    fs.writeFileSync(anJs, `${origAnJs}\n${line}\n`);
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes(word)) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: ${name}${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(anJs, origAnJs);

  // Content variant: lightbox pointing to an unpublished media file
  const enLocale = path.join(work, 'content', 'locales', 'en.json');
  const origEn = fs.readFileSync(enLocale, 'utf8');
  const brokenEn = origEn.replace('/media/ind-sheet-1440.webp', '/media/missing-full.webp');
  if (brokenEn === origEn) { console.log('✖ lightbox variant did not change en.json (test is stale)'); ok = false; }
  fs.writeFileSync(enLocale, brokenEn);
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('missing-full.webp')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: lightbox points to unpublished file${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(enLocale, origEn);

  // Truth & Go-Live Gate variants
  const cfgPath = path.join(work, 'site.config.json');
  const origCfg = fs.readFileSync(cfgPath, 'utf8');
  const noShaCfg = JSON.parse(origCfg);
  noShaCfg.downloads.primary.url = 'https://example.com/Desk2D.zip';
  noShaCfg.downloads.primary.sha256Url = '';
  fs.writeFileSync(cfgPath, JSON.stringify(noShaCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('sha256Url')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: primary download without sha256Url${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(cfgPath, origCfg);

  const noSizeCfg = JSON.parse(origCfg);
  noSizeCfg.downloads.primary.url = 'https://example.com/Desk2D.zip';
  noSizeCfg.downloads.primary.sha256Url = 'https://example.com/Desk2D.zip.sha256';
  noSizeCfg.downloads.primary.sourceUrl = 'https://example.com/Desk2D-src.zip';
  noSizeCfg.downloads.primary.size = '';
  noSizeCfg.links.issues = 'https://example.com/issues';
  fs.writeFileSync(cfgPath, JSON.stringify(noSizeCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('downloads.primary.size')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: primary download without size${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const noSrcCfg = JSON.parse(origCfg);
  noSrcCfg.downloads.primary.url = 'https://example.com/Desk2D.zip';
  noSrcCfg.downloads.primary.sha256Url = 'https://example.com/Desk2D.zip.sha256';
  noSrcCfg.downloads.primary.size = '42 MB';
  noSrcCfg.downloads.primary.sourceUrl = '';
  noSrcCfg.links.issues = 'https://example.com/issues';
  fs.writeFileSync(cfgPath, JSON.stringify(noSrcCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('downloads.primary.sourceUrl')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: primary download without GPL sourceUrl${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const noContactCfg = JSON.parse(origCfg);
  noContactCfg.downloads.primary.url = 'https://example.com/Desk2D.zip';
  noContactCfg.downloads.primary.sha256Url = 'https://example.com/Desk2D.zip.sha256';
  noContactCfg.downloads.primary.size = '42 MB';
  noContactCfg.downloads.primary.sourceUrl = 'https://example.com/Desk2D-src.zip';
  noContactCfg.links.repository = 'https://example.com/repo';
  noContactCfg.links.issues = '';
  noContactCfg.author.contactEmail = '';
  noContactCfg.author.profileUrl = '';
  fs.writeFileSync(cfgPath, JSON.stringify(noContactCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('direct feedback/contact path')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: live release with repo only (no contact/issues)${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const splitBrainCfg = JSON.parse(origCfg);
  splitBrainCfg.release.publishedDate = splitBrainCfg.release.date;
  splitBrainCfg.downloads.primary.url = 'https://example.com/Desk2D.zip';
  splitBrainCfg.downloads.primary.sha256Url = 'https://example.com/Desk2D.zip.sha256';
  splitBrainCfg.downloads.primary.size = '42 MB';
  splitBrainCfg.downloads.primary.sourceUrl = 'https://example.com/Desk2D-src.zip';
  splitBrainCfg.links.issues = 'https://example.com/issues';
  const relPathEarly = path.join(work, 'content', 'releases.json');
  const origRelEarly = fs.readFileSync(relPathEarly, 'utf8');
  fs.writeFileSync(relPathEarly, origRelEarly.replace('"status": "released"', '"status": "pre-release"'));
  fs.writeFileSync(cfgPath, JSON.stringify(splitBrainCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('releases[0].status must be "released"')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: live release with pre-release changelog status${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(relPathEarly, origRelEarly);

  const dupUrlsCfg = JSON.parse(origCfg);
  dupUrlsCfg.release.publishedDate = '2026-12-04';
  dupUrlsCfg.downloads.primary.url = '/release/desk.zip';
  dupUrlsCfg.downloads.primary.sha256Url = 'https://desk2d.com/release/desk.zip#sha';
  dupUrlsCfg.downloads.primary.sourceUrl = '/x/../release/desk.zip';
  dupUrlsCfg.downloads.primary.size = '42 MB';
  dupUrlsCfg.links.issues = 'https://example.com/issues';
  fs.writeFileSync(cfgPath, JSON.stringify(dupUrlsCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('three distinct resources')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: relative/absolute/dotdot-aliased URLs for ZIP/SHA/source${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const badEmailCfg = JSON.parse(origCfg);
  badEmailCfg.author.contactEmail = 'mailto:ole@desk2d.com';
  fs.writeFileSync(cfgPath, JSON.stringify(badEmailCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('clean email address')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: mailto:-prefixed contactEmail${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const badDateCfg = JSON.parse(origCfg);
  badDateCfg.release.publishedDate = '2026-99-99';
  fs.writeFileSync(cfgPath, JSON.stringify(badDateCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('valid calendar date')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: impossible calendar publishedDate${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const staleNameCfg = JSON.parse(origCfg);
  staleNameCfg.downloads.primary.fileName = `Desk2D-v${staleNameCfg.release.version}.1-win-x64.zip`;
  fs.writeFileSync(cfgPath, JSON.stringify(staleNameCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('must match release.version')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: spoofed ZIP filename version (v${staleNameCfg.release.version}.1)${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const instAloneCfg = JSON.parse(origCfg);
  instAloneCfg.downloads.primary.url = '';
  instAloneCfg.downloads.primary.redirectPath = '';
  instAloneCfg.downloads.installer.url = 'https://example.com/setup.exe';
  instAloneCfg.downloads.installer.sha256Url = 'https://example.com/setup.exe.sha256';
  instAloneCfg.downloads.installer.sourceUrl = 'https://example.com/setup-src.zip';
  fs.writeFileSync(cfgPath, JSON.stringify(instAloneCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('cannot be set without "downloads.primary.url"')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: installer set without primary ZIP${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const badDlRedirectCfg = JSON.parse(origCfg);
  badDlRedirectCfg.downloads.primary.redirectPath = 'https://evil.example/redirect';
  fs.writeFileSync(cfgPath, JSON.stringify(badDlRedirectCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('must match /dl/<slug>')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: non-/dl/ download redirectPath${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const badStoreNoUrlCfg = JSON.parse(origCfg);
  badStoreNoUrlCfg.downloads.microsoftStore = { enabled: true, url: '', redirectPath: '/dl/win-store' };
  fs.writeFileSync(cfgPath, JSON.stringify(badStoreNoUrlCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('downloads.microsoftStore.url')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: microsoftStore enabled without url${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }

  const badStoreRedirectCfg = JSON.parse(origCfg);
  badStoreRedirectCfg.downloads.microsoftStore = { enabled: true, url: 'https://apps.microsoft.com/detail/9PDX50LBDZB5', redirectPath: 'https://evil.example/store' };
  fs.writeFileSync(cfgPath, JSON.stringify(badStoreRedirectCfg, null, 2));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('must match /dl/<slug>')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: non-/dl/ microsoftStore redirectPath${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(cfgPath, origCfg);

  const relPath = path.join(work, 'content', 'releases.json');
  const origRel = fs.readFileSync(relPath, 'utf8');
  const preCfgForRel = JSON.parse(origCfg);
  preCfgForRel.demo.url = '';
  preCfgForRel.demo.sourceUrl = '';
  preCfgForRel.downloads.primary.url = '';
  preCfgForRel.downloads.primary.redirectPath = '';
  preCfgForRel.downloads.primary.sha256Url = '';
  preCfgForRel.downloads.primary.size = '';
  preCfgForRel.downloads.primary.sourceUrl = '';
  preCfgForRel.downloads.installer.url = '';
  preCfgForRel.downloads.installer.redirectPath = '';
  preCfgForRel.downloads.installer.sha256Url = '';
  preCfgForRel.downloads.installer.sourceUrl = '';
  if (preCfgForRel.downloads.microsoftStore) {
    preCfgForRel.downloads.microsoftStore.enabled = false;
  }
  preCfgForRel.release.publishedDate = '';
  fs.writeFileSync(cfgPath, JSON.stringify(preCfgForRel, null, 2));
  fs.writeFileSync(relPath, origRel.replace('"status": "pre-release"', '"status": "released"'));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('releases[0].status must be "pre-release"')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: released changelog while pre-release${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(cfgPath, origCfg);
  fs.writeFileSync(relPath, origRel);

  const daLocale = path.join(work, 'content', 'locales', 'da.json');
  const origDa = fs.readFileSync(daLocale, 'utf8');
  fs.writeFileSync(daLocale, origDa.replace('"skip": "Spring til indhold"', '"skip": "   "'));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('Empty string in da.json')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: blank required translation in da.json${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(daLocale, origDa);

  const featPath = path.join(work, 'content', 'features.json');
  const origFeat = fs.readFileSync(featPath, 'utf8');
  fs.writeFileSync(featPath, origFeat.replace('"MEASUREGEOM"', '"NOT_A_REAL_CMD"'));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('NOT_A_REAL_CMD')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: unknown command in features.json${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(featPath, origFeat.replace(/"since":\s*"[^"]+"/, '"since": "9.9.9"'));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('9.9.9')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: feature since newer than release.version${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(featPath, origFeat);

  // Verify featureRegistry.ts single-source-of-truth gate rejects unflagged preview command in compare.json
  const cmpPath = path.join(work, 'content', 'compare.json');
  const origCmp = fs.readFileSync(cmpPath, 'utf8');
  fs.writeFileSync(cmpPath, origCmp.replace('"featureGroups": ["cam_nesting"],', ''));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('preview-gated command')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: unflagged preview command in compare.json${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(cmpPath, origCmp);

  // Verify hero truth-gate rejects preview-gated command token in hero copy
  const enLocalePath = path.join(work, 'content', 'locales', 'en.json');
  const origEnForHero = fs.readFileSync(enLocalePath, 'utf8');
  fs.writeFileSync(enLocalePath, origEnForHero.replace('"ledeBoth": "', '"ledeBoth": "Includes GCODEOUT and '));
  {
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('hero.ledeBoth references preview-gated command')) || '';
    console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: preview command leaked in hero copy${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
    if (r.status === 0 || !reason) ok = false;
  }
  fs.writeFileSync(enLocalePath, origEnForHero);

  // Render & JSON-LD exclusivity matrix across all 4 channel states x 2 languages (EN + DA)
  const { makeJsonLd, renderHomePage, renderVideosPage, renderTradesPage, renderFeaturesPage, renderChangelogPage, renderCookiesPage } = await import('./render-pages.mjs');
  const featuresData = JSON.parse(origFeat);
  const releasesData = JSON.parse(origRel);
  const videosData = JSON.parse(fs.readFileSync(path.join(work, 'content', 'videos.json'), 'utf8'));
  const youtubeData = JSON.parse(fs.readFileSync(path.join(work, 'content', 'youtube.json'), 'utf8'));
  const compareData = JSON.parse(fs.readFileSync(path.join(work, 'content', 'compare.json'), 'utf8'));
  const locales = {
    en: JSON.parse(origEn),
    da: JSON.parse(origDa),
  };
  const clearLive = (c) => {
    c.release.publishedDate = '';
    c.demo.url = '';
    c.demo.sourceUrl = '';
    c.downloads.primary.url = '';
    c.downloads.primary.redirectPath = '';
    c.downloads.primary.sha256Url = '';
    c.downloads.primary.size = '';
    c.downloads.primary.sourceUrl = '';
    c.downloads.installer.url = '';
    c.downloads.installer.redirectPath = '';
    c.downloads.installer.sha256Url = '';
    c.downloads.installer.sourceUrl = '';
    if (c.downloads.microsoftStore) c.downloads.microsoftStore.enabled = false;
    return c;
  };
  const matrixStates = [
    ['pre-release', (c) => clearLive(c)],
    ['demo-only', (c) => { clearLive(c); c.release.publishedDate = '2026-12-04'; c.demo.url = '/app/'; c.demo.sourceUrl = '/app/source/'; c.links.issues = 'https://example.com/issues'; return c; }],
    ['zip-only', (c) => { clearLive(c); c.release.publishedDate = '2026-12-04'; c.downloads.primary.url = 'https://example.com/Desk2D.zip'; c.downloads.primary.sha256Url = 'https://example.com/Desk2D.zip.sha256'; c.downloads.primary.size = '42 MB'; c.downloads.primary.sourceUrl = 'https://example.com/Desk2D-src.zip'; c.downloads.installer.url = 'https://example.com/Desk2D-Setup.exe'; c.downloads.installer.sha256Url = 'https://example.com/Desk2D-Setup.exe.sha256'; c.downloads.installer.sourceUrl = 'https://example.com/Desk2D-Setup-src.zip'; c.links.issues = 'https://example.com/issues'; return c; }],
    ['both-live', (c) => { clearLive(c); c.release.publishedDate = '2026-12-04'; c.demo.url = '/app/'; c.demo.sourceUrl = '/app/source/'; c.downloads.primary.url = 'https://example.com/Desk2D.zip'; c.downloads.primary.sha256Url = 'https://example.com/Desk2D.zip.sha256'; c.downloads.primary.size = '42 MB'; c.downloads.primary.sourceUrl = 'https://example.com/Desk2D-src.zip'; c.downloads.installer.url = 'https://example.com/Desk2D-Setup.exe'; c.downloads.installer.sha256Url = 'https://example.com/Desk2D-Setup.exe.sha256'; c.downloads.installer.sourceUrl = 'https://example.com/Desk2D-Setup-src.zip'; c.links.issues = 'https://example.com/issues'; c.links.repository = 'https://example.com/repo'; return c; }],
  ];
  for (const [stateName, mutate] of matrixStates) {
    const c = mutate(JSON.parse(origCfg));
    const rels = JSON.parse(JSON.stringify(releasesData));
    rels.releases[0].status = stateName === 'pre-release' ? 'pre-release' : 'released';
    const vars = { ...c, stats: { commands: 257, coreCommands: 136, previewCommands: 121, aliases: 303 }, _previewCommands: ['XREF', 'PUBLISH'] };
    for (const lang of ['en', 'da']) {
      const t = locales[lang];
      const hJson = makeJsonLd({ lang, slug: '', t, config: c, vars, featuresData });
      const vJson = makeJsonLd({ lang, slug: 'videos', t, config: c, vars, featuresData });
      const trJson = makeJsonLd({ lang, slug: 'trades', t, config: c, vars, featuresData });
      const fJson = makeJsonLd({ lang, slug: 'features', t, config: c, vars, featuresData });
      const chJson = makeJsonLd({ lang, slug: 'changelog', t, config: c, vars, featuresData });
      const ckJson = makeJsonLd({ lang, slug: 'cookies', t, config: c, vars, featuresData });
      const h = renderHomePage({ t, lang, config: c, vars, featuresData, releasesData: rels, videosData, youtubeData, compareData, jsonLdTag: hJson });
      const v = renderVideosPage({ t, lang, config: c, vars, youtubeData, jsonLdTag: vJson });
      const tr = renderTradesPage({ t, lang, config: c, vars, jsonLdTag: trJson });
      const f = renderFeaturesPage({ t, lang, config: c, vars, featuresData, videosData, jsonLdTag: fJson });
      const ch = renderChangelogPage({ t, lang, config: c, vars, releasesData: rels, jsonLdTag: chJson });
      const ck = renderCookiesPage({ t, lang, config: c, vars, jsonLdTag: ckJson });
      const assert = (cond, msg) => { if (!cond) { console.log(`✖ render matrix (${stateName}/${lang}): ${msg}`); ok = false; } };
      const unreplaced = (s) => /\{\{(?!count\}\})/.test(s);
      assert(!unreplaced(h) && !unreplaced(v) && !unreplaced(tr) && !unreplaced(f) && !unreplaced(ch) && !unreplaced(ck), 'unreplaced template token');
      assert(h.includes(`<html lang="${lang}">`), 'missing html lang attribute');
      assert(h.includes('id="videos"'), 'missing YouTube video guides section');
      assert(h.includes('id="changelog"') && h.includes('id="feedback"'), 'missing compact changelog or feedback band on homepage');
      const homeYtCount = (h.match(/data-track-event="youtube_click" data-track-label="(?!channel")/g) || []).length;
      assert(homeYtCount === 3, `homepage should show 3 curated YouTube guides (got ${homeYtCount})`);
      const videosHref = lang === 'da' ? '/da/videos/' : '/videos/';
      const tradesHref = lang === 'da' ? '/da/trades/' : '/trades/';
      assert(h.includes(`href="${videosHref}"`), `homepage missing link to ${videosHref}`);
      assert(h.includes(`href="${tradesHref}"`), `homepage missing link to ${tradesHref}`);
      assert(tr.includes('id="trade-cnc"') && tr.includes('id="trade-wood"') && tr.includes('data-continue-home'), '/trades/ page missing trade showcases or continue band');
      assert(v.includes('data-yt-filter') && v.includes('data-yt-grid'), '/videos/ page missing filter/grid hooks');
      const catalogYtCount = (v.match(/data-track-event="youtube_click" data-track-label="(?!channel")/g) || []).length;
      assert(catalogYtCount === youtubeData.videos.length, `/videos/ page should render all ${youtubeData.videos.length} guides (got ${catalogYtCount})`);
      assert(ck.includes('d2d_consent') && ck.includes('d2d_sid'), 'cookie policy missing required cookie disclosures');
      if (stateName === 'pre-release') {
        assert(!h.includes('href="/app/"') && !h.includes('download>'), 'pre-release must not expose /app/ or ZIP download');
        assert(!h.includes('/dl/macos-dmg') && !h.includes('/dl/linux-appimage') && !h.includes('/dl/linux-deb') && !h.includes('/dl/win-msi') && !h.includes('/dl/win-portable') && !h.includes('/dl/source'), 'pre-release must not expose /dl/* desktop links');
        assert(!hJson.includes('"datePublished"') && !hJson.includes('"downloadUrl"') && !hJson.includes('"installUrl"'), 'pre-release JSON-LD must omit live URLs and datePublished');
        assert(ch.includes(t.changelogPage.releasedLabelPre), 'pre-release changelog missing pre-release label');
      } else {
        assert(hJson.includes('"datePublished":"2026-12-04"'), 'live JSON-LD missing datePublished');
        assert(ch.includes(t.changelogPage.releasedLabelLive), 'live changelog missing released label');
      }
      if (stateName === 'demo-only') {
        assert(h.includes('href="/app/"') && h.includes('/app/source/'), 'demo-only missing /app/ or /app/source/');
        assert(h.includes(t.s6.busCopyDemoOnly) && !h.includes(c.downloads.primary.fileName), 'demo-only leaked ZIP button or wrong bus copy');
        assert(!h.includes('/dl/macos-dmg') && !h.includes('/dl/linux-appimage') && !h.includes('/dl/linux-deb') && !h.includes('/dl/win-msi') && !h.includes('/dl/win-portable') && !h.includes('/dl/source'), 'demo-only must not expose /dl/* desktop links');
        assert(hJson.includes('"installUrl"') && !hJson.includes('"downloadUrl"'), 'demo-only JSON-LD URL exclusivity mismatch');
      }
      if (stateName === 'zip-only') {
        assert(h.includes(t.hero.ledeDl.replace(/&/g, '&amp;')) && !h.includes('href="/app/"'), 'zip-only leaked /app/ or wrong hero lede');
        assert(h.includes('Desk2D-Setup.exe') && h.includes('Desk2D-Setup.exe.sha256') && h.includes('Desk2D-Setup-src.zip'), 'zip-only missing installer SHA-256 or GPL source');
        assert(h.includes(t.s8.platformFaqDl) && !h.includes('only the portable Windows 10/11 x64 ZIP'), 'zip-only FAQ must cover Windows desktop build including installer');
        assert(hJson.includes('Windows 10 (x64), Windows 11 (x64)') && hJson.includes('"downloadUrl"') && !hJson.includes('"installUrl"'), 'zip-only JSON-LD exclusivity mismatch');
      }
      if (stateName === 'both-live') {
        assert(h.includes('/app/source/') && h.includes('Desk2D-src.zip') && h.includes('42 MB'), 'both-live missing channel source links or size');
        assert(h.includes('Desk2D-Setup.exe') && h.includes('Desk2D-Setup.exe.sha256') && h.includes('Desk2D-Setup-src.zip'), 'both-live missing installer SHA-256 or GPL source');
        assert(hJson.includes('"downloadUrl"') && hJson.includes('"installUrl"'), 'both-live JSON-LD missing downloadUrl or installUrl');
      }
    }
    console.log(`✔ verified render & JSON-LD exclusivity matrix: ${stateName} (EN + DA)`);
  }

  // Verify live GitHub-backed config renders all cross-platform /dl/* desktop links & 3-layer UX in EN + DA (both Store off and Store on)
  if (cfg.downloads?.primary?.url && cfg.downloads.primary.url.includes('github.com/')) {
    for (const storeMode of [false, true]) {
      const modeCfg = JSON.parse(JSON.stringify(cfg));
      modeCfg.downloads.microsoftStore = {
        enabled: storeMode,
        storeId: '9PDX50LBDZB5',
        url: 'https://apps.microsoft.com/detail/9PDX50LBDZB5',
        redirectPath: '/dl/win-store',
      };
      const vars = { ...modeCfg, stats: { commands: 257, coreCommands: 136, previewCommands: 121, aliases: 303 }, _previewCommands: ['XREF', 'PUBLISH'] };
      for (const lang of ['en', 'da']) {
        const t = locales[lang];
        const hJson = makeJsonLd({ lang, slug: '', t, config: modeCfg, vars, featuresData });
        const h = renderHomePage({ t, lang, config: modeCfg, vars, featuresData, videosData, youtubeData, compareData, jsonLdTag: hJson });
        for (const pathLink of ['/dl/win-setup', '/dl/win-msi', '/dl/win-portable', '/dl/macos-dmg', '/dl/linux-appimage', '/dl/linux-deb', '/dl/sha256sums', '/dl/source']) {
          if (!h.includes(`href="${pathLink}"`)) {
            console.log(`✖ live cross-platform links (store=${storeMode}/${lang}): missing href="${pathLink}"`);
            ok = false;
          }
        }
        const expectedOtherTitle = t.s7.otherPlatformsTitle.replace(/&/g, '&amp;');
        if (!h.includes(expectedOtherTitle) || !h.includes('<details class="download-more" id="other-downloads">')) {
          console.log(`✖ live 3-layer UX (store=${storeMode}/${lang}): missing collapsible Layer 3 <details>`);
          ok = false;
        }
        if (!h.includes(t.s7.guideTitle)) {
          console.log(`✖ live 3-layer UX (store=${storeMode}/${lang}): missing Layer 2 guide heading`);
          ok = false;
        }
        if (storeMode) {
          if (!h.includes('href="/dl/win-store"') || !h.includes(t.s7.recWinStoreBtn) || !h.includes(t.s7.recWinStoreAltLink)) {
            console.log(`✖ live Store mode (${lang}): missing /dl/win-store primary CTA or subtle .exe fallback`);
            ok = false;
          }
        } else {
          if (h.includes('href="/dl/win-store"') || !h.includes(t.s7.recWinExeBtn)) {
            console.log(`✖ live non-Store mode (${lang}): leaked /dl/win-store or missing .exe recommended CTA`);
            ok = false;
          }
        }
      }
    }
    console.log('✔ verified live GitHub cross-platform /dl/* download 3-layer UX (EN + DA, Store off + Store on)');

    // Also run full build.mjs with microsoftStore.enabled = true to confirm strict CSP & privacy audit passes when Store is flipped on
    const storeOnCfg = JSON.parse(origCfg);
    storeOnCfg.downloads.microsoftStore = {
      enabled: true,
      storeId: '9PDX50LBDZB5',
      url: 'https://apps.microsoft.com/detail/9PDX50LBDZB5',
      redirectPath: '/dl/win-store',
    };
    fs.writeFileSync(cfgPath, JSON.stringify(storeOnCfg, null, 2));
    {
      const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
      const verJsonPath = path.join(work, 'dist', 'version.json');
      const verOk = r.status === 0 && fs.existsSync(verJsonPath) && JSON.parse(fs.readFileSync(verJsonPath, 'utf8')).downloads?.windowsStore === `${storeOnCfg.siteUrl}/dl/win-store`;
      console.log(`${verOk ? '✔ verified' : '✖ FAILED'}: full build.mjs privacy/CSP audit + version.json with microsoftStore.enabled=true`);
      if (!verOk) {
        console.log((r.stdout || '') + (r.stderr || ''));
        ok = false;
      }
    }
    fs.writeFileSync(cfgPath, origCfg);
  }

  if (hasAppDemo) {
    const sw = path.join(work, '.app-build', 'sw.js');
    const mfFile = path.join(work, '.app-build', 'build-manifest.json');
    const origSw = fs.readFileSync(sw);
    const origMf = fs.readFileSync(mfFile, 'utf8');
    const badSw = Buffer.concat([origSw, Buffer.from('\nvoid self.cookieStore;\n')]);
    const mf = JSON.parse(origMf);
    mf.app['sw.js'] = { bytes: badSw.length, sha256: createHash('sha256').update(badSw).digest('hex') };
    fs.writeFileSync(sw, badSw);
    fs.writeFileSync(mfFile, JSON.stringify(mf, null, 2));
    {
      const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
      const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes('uses cookieStore')) || '';
      console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: app service worker uses cookieStore${reason ? ` — ${reason.trim().slice(0, 100)}` : ''}`);
      if (r.status === 0 || !reason) ok = false;
    }
    fs.writeFileSync(sw, origSw);
    fs.writeFileSync(mfFile, origMf);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (!ok) process.exit(1);
console.log('\n✔ The privacy audit rejects every broken variant');
