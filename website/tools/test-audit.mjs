#!/usr/bin/env node
// Negative test for the build's header & privacy audit: runs build.mjs in throw-away copies of website/
// with deliberately broken _headers files, site scripts, and media links. Every variant must FAIL the build.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { INTRO_LANGUAGES, SITE_LANGUAGES, languageLinks } from './intro-languages.mjs';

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
  const catalog = path.join('test-lab', 'matrices', 'command-matrix.json');
  fs.mkdirSync(path.dirname(path.join(tmp, catalog)), { recursive: true });
  fs.copyFileSync(path.resolve(SITE, '..', catalog), path.join(tmp, catalog));
  fs.appendFileSync(tmpCmdDst, '\n// simulated new command');
  const stale = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
  if (stale.status === 0 || !stale.stderr.includes('Stale catalog for commands.ts')) throw new Error('Expected stale release catalog rejection');
  fs.copyFileSync(repoCmdSrc, tmpCmdDst);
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

  // Cookie-free counting (F-073): the privacy texts and the counting must go out together. Each variant breaks
  // one side only, and the build must refuse it.
  {
    const mw = path.join(work, 'functions', '_middleware.js');
    const origMw = fs.readFileSync(mw, 'utf8');
    const daLocale = path.join(work, 'content', 'locales', 'da.json');
    const origDa = fs.readFileSync(daLocale, 'utf8');
    const intro = path.join(work, 'content', 'intro', `${INTRO_LANGUAGES[0].path}.json`);
    const origIntro = fs.readFileSync(intro, 'utf8');
    const dropCookiePage = (text) => { const j = JSON.parse(text); delete j.cookiesPage.siteCountItems; delete j.cookiesPage.siteCountHeading; return JSON.stringify(j, null, 2); };
    const dropPanel = (text) => { const j = JSON.parse(text); delete j.s6.privacySiteCount; return JSON.stringify(j, null, 2); };
    const dropIntro = (text) => { const j = JSON.parse(text); for (const q of j.faq) q.answer = q.answer.replace(/<p data-site-count>[\s\S]*?<\/p>/, ''); return JSON.stringify(j, null, 2); };
    const noVia = (text) => text.replaceAll('?via=youtube', 'a label');
    // Only the counting text itself counts: the restore-copy note must be inside the data-site-count paragraph
    const noRestoreNote = (text) => { const j = JSON.parse(text); for (const q of j.faq) q.answer = q.answer.replace(/(<p data-site-count>[\s\S]*?)Cloudflare([\s\S]*?<\/p>)/, '$1Our host$2').replace(/(<p data-site-count>[\s\S]*?)Cloudflare/, '$1Our host'); return JSON.stringify(j, null, 2); };
    const cases = [
      ['counting without a text on the English cookie policy', () => { fs.writeFileSync(enLocale, dropCookiePage(origEn)); fs.writeFileSync(daLocale, dropCookiePage(origDa)); }, '/cookies/: the privacy text does not describe'],
      ['counting without a text in the Danish privacy panel', () => { fs.writeFileSync(enLocale, dropPanel(origEn)); fs.writeFileSync(daLocale, dropPanel(origDa)); }, '/da/: the privacy text does not describe'],
      [`counting without a text on /${INTRO_LANGUAGES[0].path}/`, () => fs.writeFileSync(intro, dropIntro(origIntro)), `/${INTRO_LANGUAGES[0].path}/: the privacy text does not describe`],
      ['counting text that no longer names ?via=', () => { fs.writeFileSync(enLocale, noVia(origEn)); fs.writeFileSync(daLocale, noVia(origDa)); }, 'must mention ?via='],
      [`counting text on /${INTRO_LANGUAGES[0].path}/ without the restore copy`, () => fs.writeFileSync(intro, noRestoreNote(origIntro)), `/${INTRO_LANGUAGES[0].path}/: the counting text (data-site-count) must mention Cloudflare`],
      ['text about counting, but no counting', () => fs.rmSync(mw), 'but nothing counts'],
      ['a Functions folder missing from _routes.json', () => { fs.mkdirSync(path.join(work, 'functions', 'extra'), { recursive: true }); fs.writeFileSync(path.join(work, 'functions', 'extra', 'index.js'), 'export const onRequest = () => new Response("x");\n'); }, 'functions/extra is not routed'],
    ];
    for (const [name, breakIt, word] of cases) {
      breakIt();
      const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
      const reason = `${r.stdout}${r.stderr}`.split(/\r?\n/).find((l) => l.includes(word)) || '';
      console.log(`${r.status !== 0 && reason ? '✔ rejected' : '✖ NOT REJECTED BY THE AUDIT'}: ${name}${reason ? ` — ${reason.trim().slice(0, 110)}` : ''}`);
      if (r.status === 0 || !reason) ok = false;
      fs.writeFileSync(enLocale, origEn);
      fs.writeFileSync(daLocale, origDa);
      fs.writeFileSync(intro, origIntro);
      fs.writeFileSync(mw, origMw);
      fs.rmSync(path.join(work, 'functions', 'extra'), { recursive: true, force: true });
    }
    // The real build: Functions run only for pages and our own links, never for the app or files
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: work, encoding: 'utf8' });
    const routesFile = path.join(work, 'dist', '_routes.json');
    const routes = r.status === 0 && fs.existsSync(routesFile) ? JSON.parse(fs.readFileSync(routesFile, 'utf8')) : null;
    const routesOk = routes && routes.include.includes('/') && routes.include.includes('/da/') && routes.include.includes('/go/*') && routes.include.includes('/start/')
      && !routes.include.some((p) => p === '/*' || p.startsWith('/app') || p.startsWith('/assets') || p.startsWith('/media'));
    const redirects = r.status === 0 ? fs.readFileSync(path.join(work, 'dist', '_redirects'), 'utf8') : '';
    const fallbackOk = /^\/start\/ \/app\/ 302$/m.test(redirects);
    console.log(`${routesOk && fallbackOk ? '✔ verified' : '✖ FAILED'}: _routes.json keeps /app/ and files static (${routes ? routes.include.length : 0} routed paths); _redirects sends /start/ to /app/ without Functions`);
    if (!routesOk || !fallbackOk) ok = false;
  }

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
  for (const lang of ['en', 'da']) {
    const summary = JSON.parse(origFeat).items.find((item) => item.id === 'nesting-studio-2d')[lang].summary;
    if (!summary.includes('FINGERBOX') || !/planned|planlagt/i.test(summary)) {
      console.error('Missing planned FINGERBOX change in ' + lang);
      ok = false;
    }
  }
  for (const lang of ['en', 'da']) {
    const summary = JSON.parse(origFeat).items.find((item) => item.id === 'core-drafting-v2-essentials')[lang].summary;
    if (!summary.includes('ACADEMY') || !/planned|planlagt/i.test(summary)) {
      console.error('Missing planned ACADEMY change in ' + lang);
      ok = false;
    }
  }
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
      const featuresHref = lang === 'da' ? '/da/features/' : '/features/';
      const changelogHref = lang === 'da' ? '/da/changelog/' : '/changelog/';
      const homeHref = lang === 'da' ? '/da/' : '/';
      assert(h.includes(`href="${videosHref}"`), `homepage missing link to ${videosHref}`);
      assert(h.includes(`href="${tradesHref}"`), `homepage missing link to ${tradesHref}`);
      // Verify 9-item nav order & self-linking aria-current="page" on subpages + footer /trades/ link
      const extractNavHrefs = (html) => {
        const m = html.match(/<nav class="topbar__nav"[^>]*>([\s\S]*?)<\/nav>/);
        return m ? Array.from(m[1].matchAll(/href="([^"]+)"/g), (x) => x[1]) : [];
      };
      const expectedHomeNav = ['#familiar', '#videos', '#trades', '#wishes', '#compare', '#changelog', '#download', '#faq', '#feedback'];
      assert(JSON.stringify(extractNavHrefs(h)) === JSON.stringify(expectedHomeNav), `homepage nav mismatch: ${JSON.stringify(extractNavHrefs(h))}`);
      const expectedVideosNav = [`${homeHref}#familiar`, videosHref, `${homeHref}#trades`, `${homeHref}#wishes`, `${homeHref}#compare`, `${homeHref}#changelog`, `${homeHref}#download`, `${homeHref}#faq`, `${homeHref}#feedback`];
      assert(JSON.stringify(extractNavHrefs(v)) === JSON.stringify(expectedVideosNav), `/videos/ nav mismatch: ${JSON.stringify(extractNavHrefs(v))}`);
      assert(v.includes(`href="${videosHref}" aria-current="page"`), '/videos/ active nav item should self-link with aria-current="page"');
      assert(tr.includes(`href="${tradesHref}" aria-current="page"`), '/trades/ active nav item should self-link with aria-current="page"');
      assert(f.includes(`href="${featuresHref}" aria-current="page"`), '/features/ active nav item should self-link with aria-current="page"');
      assert(ch.includes(`href="${changelogHref}" aria-current="page"`), '/changelog/ active nav item should self-link with aria-current="page"');
      const mobileNavMatch = h.match(/<nav class="topbar__menu-panel"[^>]*>([\s\S]*?)<\/nav>/);
      const mobileDlCount = mobileNavMatch ? (mobileNavMatch[1].match(/href="#download"/g) || []).length : 0;
      assert(mobileDlCount === 1, `mobile menu must have exactly one #download link (got ${mobileDlCount})`);
      const footerMatch = h.match(/<footer class="site-footer">([\s\S]*?)<\/footer>/);
      assert(footerMatch && footerMatch[1].includes(`href="${tradesHref}"`), `footer missing link to ${tradesHref}`);
      // Verify all 4 subpage continuation bands point to the exact next homepage section & include visible CTA in accessible name (WCAG 2.5.3)
      const checkContinue = (html, expectedHref, expectedCta, label) => {
        assert(html.includes(`href="${expectedHref}" data-continue-home aria-labelledby="continue-band-cta continue-band-title"`), `${label} continue band must target ${expectedHref} with WCAG 2.5.3 aria-labelledby`);
        assert(html.includes(`id="continue-band-cta" aria-hidden="true">${expectedCta}</span>`), `${label} continue band missing visible CTA span referenced by aria-labelledby`);
      };
      checkContinue(v, `${homeHref}#trades`, t.continueBand.videosCta, '/videos/');
      assert(tr.includes('id="trade-cnc"') && tr.includes('id="trade-wood"'), '/trades/ missing trade showcases');
      checkContinue(tr, `${homeHref}#wishes`, t.continueBand.tradesCta, '/trades/');
      assert(f.includes('id="forum-videos"'), '/features/ missing #forum-videos');
      checkContinue(f, `${homeHref}#compare`, t.continueBand.featuresCta, '/features/');
      const featureVidCount = (f.match(/class="showcase-card showcase-card--video"/g) || []).length;
      assert(featureVidCount === videosData.videos.length, `/features/ should render all ${videosData.videos.length} real-time feature videos (got ${featureVidCount})`);
      checkContinue(ch, `${homeHref}#download`, t.continueBand.changelogCta, '/changelog/');
      assert(vJson.includes('"CollectionPage"') && vJson.includes('"BreadcrumbList"'), '/videos/ JSON-LD missing CollectionPage or BreadcrumbList');
      assert(trJson.includes('"CollectionPage"') && trJson.includes('"BreadcrumbList"'), '/trades/ JSON-LD missing CollectionPage or BreadcrumbList');
      assert(v.includes('data-yt-filter') && v.includes('data-yt-grid'), '/videos/ page missing filter/grid hooks');
      const catalogYtCount = (v.match(/data-track-event="youtube_click" data-track-label="(?!channel")/g) || []).length;
      assert(catalogYtCount === youtubeData.videos.length, `/videos/ page should render all ${youtubeData.videos.length} guides (got ${catalogYtCount})`);
      assert(ck.includes('d2d_consent') && ck.includes('d2d_sid'), 'cookie policy missing required cookie disclosures');
      if (stateName === 'pre-release') {
        assert(!h.includes('href="/app/"') && !h.includes('href="/start/"') && !h.includes('download>'), 'pre-release must not expose /app/, /start/ or ZIP download');
        assert(!h.includes('/dl/macos-dmg') && !h.includes('/dl/linux-appimage') && !h.includes('/dl/linux-deb') && !h.includes('/dl/win-msi') && !h.includes('/dl/win-portable') && !h.includes('/dl/source'), 'pre-release must not expose /dl/* desktop links');
        assert(!hJson.includes('"datePublished"') && !hJson.includes('"downloadUrl"') && !hJson.includes('"installUrl"'), 'pre-release JSON-LD must omit live URLs and datePublished');
        assert(ch.includes(t.changelogPage.releasedLabelPre), 'pre-release changelog missing pre-release label');
      } else {
        assert(hJson.includes('"datePublished":"2026-12-04"'), 'live JSON-LD missing datePublished');
        assert(ch.includes(t.changelogPage.releasedLabelLive), 'live changelog missing released label');
      }
      if (stateName === 'demo-only') {
        assert(h.includes(`href="${c.demo.startUrl || '/app/'}"`) && h.includes('/app/source/'), 'demo-only missing the start link or /app/source/');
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
        assert(h.includes('topbar__download" href="#download"'), 'both-live topbar must show prominent Download button');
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
        const h = renderHomePage({ t, lang, config: modeCfg, vars, featuresData, releasesData, videosData, youtubeData, compareData, jsonLdTag: hJson });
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
          const nativeStore = 'ms-windows-store://pdp/?ProductId=9PDX50LBDZB5';
          const invalidIdConfig = structuredClone(modeCfg);
          invalidIdConfig.downloads.microsoftStore.storeId += '&extra=1';
          const webOnly = renderHomePage({ t, lang, config: invalidIdConfig, vars, featuresData, releasesData, videosData, youtubeData, compareData, jsonLdTag: hJson });
          if (webOnly.includes('ms-windows-store:') || !webOnly.includes('href="/dl/win-store"')) {
            console.log(`✖ live Store mode (${lang}): invalid Store ID must fall back to the HTTPS listing`);
            ok = false;
          }
          if (!h.includes(`href="${nativeStore}" data-store-cta`) || !h.includes('href="/dl/win-store"') || !h.includes(t.s7.recWinStoreWeb) || !h.includes(t.s7.recWinStoreBtn) || !h.includes(t.s7.recWinStoreAltLink) || !h.includes(t.s7.recWinStoreAltBrowser) || !h.includes('data-install-options') || !h.includes(t.s7.recWinStoreIT)) {
            console.log(`✖ live Store mode (${lang}): missing Store app, Store website, browser or .exe choice`);
            ok = false;
          }
          if (h.includes('download data-store-cta') || !h.includes('href="/dl/win-setup" download data-track-event="cta_download" data-track-label="win-setup-alt"') || !h.includes('data-os-panel="browser"') || !h.includes(t.s7.installWarning) || !h.includes('data-store-fallback') || !h.includes(t.s7.recWinStoreFallbackTitle) || !h.includes(t.s7.recWinStoreReport) || /run anyway|kør alligevel/i.test(h)) {
            console.log(`✖ live Store mode (${lang}): missing post-click Store fallback callout`);
            ok = false;
          }
          if (!h.includes('data-win-href="#download"')) {
            console.log(`✖ live Store mode (${lang}): Hero Windows CTA should route to #download instead of bypassing fallback options`);
            ok = false;
          }
        } else {
          if (!h.includes('data-win-href="#download"') || !h.includes('data-mac-href="#download"') || !h.includes('data-linux-href="#download"') || /data-(win|mac|linux)-download=/.test(h)) {
            console.log(`✖ live non-Store mode (${lang}): Hero OS CTA must route every OS to #download (same as topbar Download), never a direct binary`);
            ok = false;
          }
          if (h.includes('ms-windows-store:') || h.includes('href="/dl/win-store"') || h.includes('data-store-fallback') || !h.includes(t.s7.recWinExeBtn)) {
            console.log(`✖ live non-Store mode (${lang}): leaked /dl/win-store or Store fallback, or missing .exe recommended CTA`);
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
      } else {
        // Verify sitemap.xml contains all public routes and every internal #fragment resolves in dist/
        const distDir = path.join(work, 'dist');
        const sitemap = fs.readFileSync(path.join(distDir, 'sitemap.xml'), 'utf8');
        const expectedRoutes = [
          ...INTRO_LANGUAGES.map((l) => `/${l.path}/`),
          '/', '/videos/', '/trades/', '/features/', '/changelog/', '/feedback/', '/cookies/', '/nesting/',
          '/da/', '/da/videos/', '/da/trades/', '/da/features/', '/da/changelog/', '/da/feedback/', '/da/cookies/',
        ];
        const missingSitemap = expectedRoutes.filter((p) => !sitemap.includes(`<loc>${storeOnCfg.siteUrl}${p}</loc>`));
        if (missingSitemap.length) {
          console.log(`✖ sitemap.xml missing routes: ${missingSitemap.join(', ')}`);
          ok = false;
        } else {
          console.log(`✔ verified sitemap.xml covers all ${expectedRoutes.length} EN/DA and introduction routes`);
        }

        const routeIds = new Map();
        const routeHtml = new Map();
        for (const route of expectedRoutes) {
          const relFile = route === '/' ? 'index.html' : path.join(route.slice(1), 'index.html');
          const html = fs.readFileSync(path.join(distDir, relFile), 'utf8');
          routeHtml.set(route, html);
          routeIds.set(route, new Set(Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1])));
        }
        // Introduction pages (/de/, /es/, /pt-br/, /tr/, /zh/, …): one check per registered language.
        const introRoutes = INTRO_LANGUAGES.map((l) => `/${l.path}/`);
        const repo = storeOnCfg.links?.repository || 'https://github.com/owskov/Desk2D';
        const footerOf = (html) => (html.match(/<footer[\s\S]*?<\/footer>/) || [''])[0];
        const fmtUi = (template, vars) => template.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? vars[k] : all));
        // The guide names the app's own labels. Pages without an app locale use the English UI.
        const GUIDE_LABELS = [
          ['Quick setup'], ['Start with'], ['Blank drawing'], ['Start drawing'], ['+ New'], ['Command'], ['File'], ['Save As…'],
          ['Save {v0}', 'Save Drawing1.f2d', { v0: 'Drawing1.f2d' }], ['Did the download finish?'], ['Download verified'],
          ['download::Not yet', 'Not yet'], ['Open'], ['ribbonTab::Home', 'Home'], ['Dist'],
        ];
        // Shown in English in every app language (card title and the DIST read-out), plus typed input and values.
        const LITERAL_LABELS = ['Desk2D Project', 'Distance', 'RECTANG', '0,0', '@100,60', '.f2d', 'dX = 100.00', 'dY = 60.00'];
        let introOk = true;
        for (const intro of INTRO_LANGUAGES) {
          const route = `/${intro.path}/`;
          const html = routeHtml.get(route);
          const problems = [];
          const need = (cond, what) => { if (!cond) problems.push(what); };
          const ui = intro.appLocale ? JSON.parse(fs.readFileSync(path.resolve(SITE, '..', 'src', 'locales', 'ui', `${intro.appLocale}.json`), 'utf8')) : null;
          need(html.includes(`<html lang="${intro.htmlLang}">`), 'html lang');
          need(html.includes(`rel="canonical" href="${storeOnCfg.siteUrl}${route}"`), 'canonical');
          need(html.includes('data-cookie-banner') && html.includes('data-cookie-settings-open'), 'consent controls');
          need(html.includes(`href="${storeOnCfg.demo.startUrl || storeOnCfg.demo.url}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="${intro.track}-browser"`), 'browser app link');
          need(html.includes(`href="${storeOnCfg.downloads.primary.redirectPath || storeOnCfg.downloads.primary.url}" data-track-event="cta_download" data-track-label="${intro.track}-windows"`), 'Windows download link');
          need(html.includes(intro.hero.download) && html.includes('Microsoft Store'), 'download text and Microsoft Store note');
          need(html.includes(` · ${storeOnCfg.downloads.primary.size} · v${storeOnCfg.release.version}`), 'installer size and version');
          for (const [key, enText, vars] of GUIDE_LABELS) {
            const label = ui ? ui[key] : (enText || key);
            if (typeof label !== 'string') { problems.push(`app glossary has no "${key}" in ${intro.appLocale}`); continue; }
            const shown = vars ? fmtUi(label, vars) : label;
            need(html.includes(`>${shown}<`), `app label "${shown}" (${key})`);
          }
          for (const literal of LITERAL_LABELS) need(html.includes(`>${literal}<`), `literal "${literal}"`);
          if (ui) {
            need(html.includes('<strong lang="en">Desk2D Project</strong>') && html.includes('<strong lang="en">Distance</strong>'), 'English-only app labels marked lang="en"');
            need(html.includes('<strong>EN ▾</strong>'), 'language switch hint');
          }
          need(['minute-draw', 'minute-measure', 'minute-pdf'].every((id) => html.includes(`data-track-event="youtube_click" data-track-label="${id}"`)), 'three lesson videos');
          need(['/', '/da/'].every((r) => html.includes(`href="${r}" lang=`)), 'links to EN and DA');
          // Top bar: the globe menu shows the current language code; the old row of language chips is gone.
          need(html.includes(`<summary class="${intro.chipClass} lang-menu__btn">`) && html.includes(`<span class="sr-only">${intro.langNav}: </span><span class="lang-menu__code">${intro.code}</span></summary>`)
            && html.includes(`<nav class="lang-menu__panel" aria-label="${intro.langNav}">`), 'language menu in the top bar names the current language');
          need(!/<header[\s\S]*?<\/header>/.exec(html)[0].includes('<a class="topbar__lang'), 'no language chips left in the top bar');
          need(['/', '/da/'].every((r) => routeHtml.get(r).includes(`href="/${intro.path}/" lang="${intro.htmlLang}" hreflang="${intro.hreflang}"`)), 'EN/DA pages link to it');
          const alternate = `hreflang="${intro.hreflang}" href="${storeOnCfg.siteUrl}${route}"`;
          need(![...routeHtml].some(([r, h]) => h.includes(alternate) !== ['/', '/da/', ...introRoutes].includes(r)), 'hreflang alternates on exactly the home pages');
          need(sitemap.includes(`<xhtml:link rel="alternate" hreflang="${intro.hreflang}" href="${storeOnCfg.siteUrl}${route}"/>`), 'sitemap alternate');
          need(footerOf(html).includes(`href="${repo}" hreflang="en">${intro.footer.source}</a>`), 'footer source link');
          // Footer: every language, with the current one marked and not linked.
          const footerLangs = (footerOf(html).match(/<div class="tr-langs" id="languages"[\s\S]*?<\/div>/) || [''])[0];
          const allLangs = [{ path: '', htmlLang: 'en', nativeName: 'English' }, { path: 'da', htmlLang: 'da', nativeName: 'Dansk' }, ...INTRO_LANGUAGES];
          need(footerLangs.includes(`>${intro.footer.languages}</h2>`) && allLangs.every((o) => (o.path === intro.path
            ? footerLangs.includes(`<span class="tr-langs__current" aria-current="page" lang="${o.htmlLang}">${o.nativeName}</span>`)
            : footerLangs.includes(`<a href="/${o.path ? `${o.path}/` : ''}" lang="${o.htmlLang}"`) && footerLangs.includes(`>${o.nativeName}</a>`))), 'footer language list with the current language marked');
          need(!/\{\w+\}/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), 'no unreplaced {placeholder}');
          if (problems.length) {
            console.log(`✖ ${route}: ${problems.join('; ')}`);
            ok = false;
            introOk = false;
          }
        }
        if (!routeHtml.get('/zh/').includes('<h1>立即开始<wbr>按尺寸绘图。</h1>')) {
          console.log('✖ Chinese headline break is missing');
          ok = false;
          introOk = false;
        }
        // Language menu (globe) in the top bar of every page: all 7 languages in one order, the current one marked with
        // aria-current="page" and linking to the page itself, every link to a page that was built, and the same links
        // as the footer list, so top and bottom cannot differ. Subpages without a translation link to that language's home.
        {
          const langProblems = [];
          const linksOf = (block) => Array.from(block.matchAll(/<a href="([^"]+)"([^>]*)>([^<]+)/g), (m) => ({ href: m[1], attrs: m[2], name: m[3] }));
          for (const [route, html] of routeHtml.entries()) {
            const intro = INTRO_LANGUAGES.find((l) => route === `/${l.path}/`);
            const currentPath = intro ? intro.path : (route.startsWith('/da/') ? 'da' : '');
            const slug = intro ? '' : route.replace(/^\/(da\/)?/, '').replace(/\/$/, '');
            const hasDa = !slug || routeHtml.has(`/da/${slug}/`);
            const expected = languageLinks(currentPath, hasDa ? slug : '').map((l) => (l.current ? { ...l, href: route } : l));
            const menus = html.match(/<details class="lang-menu">[\s\S]*?<\/details>/g) || [];
            if (menus.length !== 1) { langProblems.push(`${route}: ${menus.length} language menus (expected 1)`); continue; }
            const menu = menus[0];
            const header = (html.match(/<header[\s\S]*?<\/header>/) || [''])[0];
            if (!header.includes(menu)) langProblems.push(`${route}: language menu is not in the top bar`);
            if (!/<summary class="[^"]*\blang-menu__btn"(?: aria-label="[^"]+")?>/.test(menu)) langProblems.push(`${route}: summary without lang-menu__btn or name`);
            if (!intro && !menu.includes(`aria-label="${route.startsWith('/da/') ? 'Sprog' : 'Languages'}"`)) langProblems.push(`${route}: menu has no accessible name`);
            const got = linksOf(menu);
            if (JSON.stringify(got.map((a) => a.href)) !== JSON.stringify(expected.map((l) => l.href)) ||
                JSON.stringify(got.map((a) => a.name)) !== JSON.stringify(expected.map((l) => l.nativeName))) {
              langProblems.push(`${route}: menu links ${JSON.stringify(got.map((a) => a.href))}`);
            }
            const current = got.filter((a) => a.attrs.includes('aria-current="page"'));
            const self = expected.find((l) => l.current);
            if (current.length !== 1 || current[0].href !== route || current[0].name !== self.nativeName || current[0].attrs.includes('data-track-event')) {
              langProblems.push(`${route}: current language not marked once with aria-current="page"`);
            }
            for (const a of got) {
              if (!routeHtml.has(a.href)) langProblems.push(`${route}: menu links to a page that does not exist: ${a.href}`);
              const l = expected.find((x) => x.href === a.href);
              if (l && (!a.attrs.includes(`lang="${l.htmlLang}"`) || !a.attrs.includes(`hreflang="${l.hreflang}"`))) langProblems.push(`${route}: ${a.href} without lang/hreflang`);
              if (l && !l.current && !a.attrs.includes(`data-track-event="lang_switch" data-track-label="${l.track}"`)) langProblems.push(`${route}: ${a.href} lost its existing lang_switch label`);
            }
            if (/\sstyle=|<script/.test(menu)) langProblems.push(`${route}: inline style or script in the language menu`);
            // Footer list: the same languages and targets; the current one is named, not linked.
            const footerList = (intro
              ? (html.match(/<div class="tr-langs" id="languages"[\s\S]*?<\/div>/) || [''])[0]
              : (html.match(/<nav class="site-footer__col" id="languages"[\s\S]*?<\/nav>/) || [''])[0]).replace(/<li><a href="#top">[\s\S]*?<\/li>/, '');
            const footerLinks = linksOf(footerList);
            const otherLinks = expected.filter((l) => !l.current);
            if (JSON.stringify(footerLinks.map((a) => a.href)) !== JSON.stringify(otherLinks.map((l) => l.href)) ||
                !footerList.includes(`aria-current="page" lang="${self.htmlLang}">${self.nativeName}</span>`)) {
              langProblems.push(`${route}: footer language list differs from the top menu`);
            }
            // The old globe link to the footer and the language links in the section menu are gone.
            if (html.includes('href="#languages"')) langProblems.push(`${route}: globe still links to #languages`);
            const sectionMenu = (html.match(/<nav class="topbar__menu-panel"[\s\S]*?<\/nav>/) || [''])[0];
            if (sectionMenu.includes('lang_switch')) langProblems.push(`${route}: section menu still lists languages`);
          }
          if (SITE_LANGUAGES.map((l) => l.nativeName).join('|') !== 'English|Dansk|Deutsch|Español|Português (Brasil)|Türkçe|简体中文') {
            langProblems.push(`language order: ${SITE_LANGUAGES.map((l) => l.nativeName).join(', ')}`);
          }
          // No new statistics and no cookie for the language choice: the only tracking is the existing lang_switch event.
          const mainSrc = fs.readFileSync(path.join(SITE, 'src', 'assets', 'main.js'), 'utf8');
          if (/localStorage|sessionStorage|document\.cookie|cookieStore/.test(mainSrc)) langProblems.push('main.js stores something');
          const cssSrc = fs.readFileSync(path.join(SITE, 'src', 'assets', 'styles.css'), 'utf8');
          if (!/\.lang-menu__panel a \{[^}]*min-height: 40px/.test(cssSrc)) langProblems.push('language links lost their 40px target height');
          if (langProblems.length) {
            console.log(`✖ language menu: ${langProblems.join('; ')}`);
            ok = false;
            introOk = false;
          } else {
            console.log(`✔ verified the language menu on all ${routeHtml.size} pages: ${SITE_LANGUAGES.length} languages, current marked, existing targets, same as the footer`);
          }
        }
        // English-only /nesting/ landing page: canonical, hreflang (en + x-default, no da), JSON-LD, sitemap, and EN-only links.
        {
          const nestProblems = [];
          const nestHtml = routeHtml.get('/nesting/') || '';
          const nestUrl = `${storeOnCfg.siteUrl}/nesting/`;
          const checkNest = (cond, msg) => { if (!cond) nestProblems.push(msg); };
          // The default export changes with the sheet count, regardless of the preview tab.
          const output = nestHtml.match(/<article[^>]+aria-labelledby="nest-out">([\s\S]*?)<\/article>/)?.[1] || '';
          const body = output.match(/<p>(.*?)<\/p>/)?.[1] || '';
          const item = output.match(/<li>(.*?)<\/li>/)?.[1] || '';
          const lastStep = [...nestHtml.matchAll(/<p class="nest-page__step">(.*?)<\/p>/g)].at(-1)?.[1] || '';
          for (const [where, text] of [['output', body], ['download item', item], ['last step', lastStep]]) {
            checkNest(/one sheet/i.test(text) && /\bDXF\b/.test(text), where + ' must describe the single-sheet DXF');
            checkNest(/two or more sheets/i.test(text) && /one ZIP/i.test(text) && /default/i.test(text), where + ' must describe the default multi-sheet ZIP');
          }
          checkNest(/one DXF per sheet/i.test(body), 'the ZIP must contain one DXF per sheet');
          checkNest(lastStep.includes('Export Sheet DXF') && lastStep.includes('Export DXF (3 sheets)'), 'wrong export button names');
          checkNest(!/pick each sheet|export (?:each|every) sheet separately|sheet you are looking at/i.test(nestHtml), 'outdated manual sheet export instructions');
          checkNest(nestHtml.includes('<html lang="en">'), 'missing html lang="en"');
          checkNest(nestHtml.includes(`<link rel="canonical" href="${nestUrl}">`), 'wrong or missing canonical');
          checkNest(nestHtml.includes(`<link rel="alternate" hreflang="en" href="${nestUrl}">`), 'missing hreflang="en"');
          checkNest(nestHtml.includes(`<link rel="alternate" hreflang="x-default" href="${nestUrl}">`), 'missing hreflang="x-default"');
          checkNest(!nestHtml.includes('hreflang="da" href="https://desk2d.com/da/nesting/"') && !/<link rel="alternate" hreflang="da"/.test(nestHtml), 'must not declare a Danish hreflang alternate');
          checkNest(!nestHtml.includes('og:locale:alternate'), 'must not declare og:locale:alternate');
          checkNest(!nestHtml.includes('/da/nesting/'), 'must not link to non-existent /da/nesting/');
          checkNest(nestHtml.includes('href="/da/" hreflang="da" lang="da"'), 'topbar DA button must link to /da/');
          const nestSitemapBlock = (sitemap.match(new RegExp(`<url>\\s*<loc>${nestUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</loc>[\\s\\S]*?</url>`)) || [''])[0];
          checkNest(Boolean(nestSitemapBlock), 'missing /nesting/ url block in sitemap.xml');
          checkNest(nestSitemapBlock.includes(`<xhtml:link rel="alternate" hreflang="en" href="${nestUrl}"/>`), 'sitemap missing en alternate');
          checkNest(nestSitemapBlock.includes(`<xhtml:link rel="alternate" hreflang="x-default" href="${nestUrl}"/>`), 'sitemap missing x-default alternate');
          checkNest(!nestSitemapBlock.includes('hreflang="da"'), 'sitemap must not declare a Danish alternate for /nesting/');
          const ldMatch = nestHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
          let ldGraph = [];
          try { ldGraph = JSON.parse(ldMatch?.[1] || '{}')['@graph'] || []; } catch { ldGraph = []; }
          const webPage = ldGraph.find((x) => x['@type'] === 'WebPage');
          const crumbs = ldGraph.find((x) => x['@type'] === 'BreadcrumbList');
          checkNest(Boolean(webPage && webPage.url === nestUrl && webPage.inLanguage === 'en'), 'JSON-LD WebPage missing or wrong url/inLanguage');
          checkNest(Boolean(crumbs && Array.isArray(crumbs.itemListElement) && crumbs.itemListElement.length === 2 && crumbs.itemListElement[1].item === nestUrl), 'JSON-LD BreadcrumbList missing or wrong');
          checkNest((routeHtml.get('/') || '').includes('href="/nesting/"') && (routeHtml.get('/trades/') || '').includes('href="/nesting/"'), 'EN home and /trades/ must link to /nesting/');
          checkNest(!(routeHtml.get('/da/') || '').includes('href="/nesting/"') && !(routeHtml.get('/da/trades/') || '').includes('href="/nesting/"'), 'DA home and /da/trades/ must not link to /nesting/');
          if (nestProblems.length) {
            console.log(`✖ /nesting/ content and SEO check: ${nestProblems.join('; ')}`);
            ok = false;
          } else {
            console.log('✔ verified English-only /nesting/ page: DXF and ZIP downloads, canonical, hreflang (en + x-default), JSON-LD, sitemap, EN-only links');
          }
        }
        if (introOk) console.log(`✔ verified ${INTRO_LANGUAGES.length} introduction pages (${introRoutes.join(', ')}): app labels, links, consent, hreflang, sitemap`);
        // Phone visitors (bank-f-072): every front page offers the same way on to the computer, in its own language:
        // share (shown by main.js only where the phone has a share sheet), copy (always), the page's own address as a
        // visible link, a short film and the downloads. No form, no outside service and no tracking inside the box.
        {
          const fronts = [['/', JSON.parse(fs.readFileSync(path.join(work, 'content', 'locales', 'en.json'), 'utf8')).phone],
            ['/da/', JSON.parse(fs.readFileSync(path.join(work, 'content', 'locales', 'da.json'), 'utf8')).phone],
            ...INTRO_LANGUAGES.map((l) => [`/${l.path}/`, l.phone])];
          const phoneProblems = [];
          for (const [route, p] of fronts) {
            const html = routeHtml.get(route);
            const boxes = html.match(/<section class="phone-path"[\s\S]*?<\/section>/g) || [];
            const box = boxes[0] || '';
            const need = (cond, what) => { if (!cond) phoneProblems.push(`${route} ${what}`); };
            need(boxes.length === 1, 'has exactly one phone box');
            need(box.includes(`>${p.heading}</h2>`) && box.includes(p.body), 'heading and text in the page language');
            need(/<button class="btn btn--primary" type="button" data-phone-share hidden>/.test(box) && box.includes(`${p.share}</button>`), 'share button, hidden until main.js finds a share sheet');
            need(box.includes(`data-phone-copy data-msg-copied="${p.copied}" data-msg-failed="${p.copyFailed}">${p.copy}</button>`), 'copy button with both messages');
            need(box.includes(`href="${storeOnCfg.siteUrl}${route}" data-phone-link>`), 'the page\'s own address as a visible link');
            need(/role="status" data-phone-status><\/p>/.test(box), 'status line for screen readers');
            need(box.includes(`>${p.film}</a>`) && box.includes(`>${p.downloads}</a>`), 'film and download links');
            need(!/data-track-|<form|<input|mailto:|\bqr\b/i.test(box), 'no tracking, form, e-mail or QR');
          }
          const css = fs.readFileSync(path.join(work, 'src', 'assets', 'styles.css'), 'utf8');
          if (!/\.phone-path \{ display: none;/.test(css) || !/@media \(max-width: 40rem\)[^{]*\{\s*\.phone-path \{ display: block; \}/.test(css)) phoneProblems.push('styles.css must show the phone box only on phone-sized screens');
          if (phoneProblems.length) {
            console.log(`✖ phone box: ${phoneProblems.join('; ')}`);
            ok = false;
          } else {
            console.log(`✔ verified the phone box on all ${fronts.length} front pages: share, copy, own address, film and downloads, no tracking`);
          }
        }
        const brokenFragments = [];
        for (const [route, html] of routeHtml.entries()) {
          for (const m of html.matchAll(/href="([^"]*#[^"]+)"/g)) {
            const raw = m[1];
            if (/^https?:/i.test(raw)) continue;
            const [rawPath, frag] = raw.split('#');
            const targetRoute = rawPath === '' ? route : (rawPath.endsWith('/') ? rawPath : `${rawPath}/`);
            const ids = routeIds.get(targetRoute);
            if (!ids || !ids.has(frag)) {
              brokenFragments.push(`${route} -> ${raw}`);
            }
          }
        }
        if (brokenFragments.length) {
          console.log(`✖ broken internal #fragment links in dist/: ${brokenFragments.join(', ')}`);
          ok = false;
        } else {
          console.log(`✔ verified all internal #fragment links resolve across all ${expectedRoutes.length} built pages`);
        }
      }
    }
    fs.writeFileSync(cfgPath, origCfg);
  }

  // What the app sends: the website texts about app statistics must name every count category that /api/track keeps.
  // Commands (c) and how they are started (in) use the same words as the app's "What is shared?" (ProgressSettings.tsx).
  {
    const trackSrc = fs.readFileSync(path.join(SITE, 'functions', 'api', 'track.js'), 'utf8');
    const cats = JSON.parse((trackSrc.match(/const USAGE_MAP_CATEGORIES = (\[[^\]]*\]);/) || [, '[]'])[1].replace(/'/g, '"'));
    const appWords = {
      en: 'commands and how they are started (Ribbon, command line, shortcut, menu or Help)',
      da: 'kommandoer og hvordan de startes (bånd, kommandolinje, genvej, menu eller Hjælp)',
    };
    const appTextProblems = [];
    if (!cats.includes('c') || !cats.includes('in')) appTextProblems.push(`track.js keeps ${cats.join(',')}: update this check and the texts`);
    for (const lang of ['en', 'da']) {
      const loc = JSON.parse(fs.readFileSync(path.join(SITE, 'content', 'locales', `${lang}.json`), 'utf8'));
      const texts = {
        'privacy panel': loc.s6.privacyApp.join(' '),
        'AI/privacy FAQ': loc.s8.items.map((q) => q.a).join(' '),
        'cookie policy summary': loc.cookiesPage.summaryItems.join(' '),
      };
      for (const [where, text] of Object.entries(texts)) if (!text.includes(appWords[lang])) appTextProblems.push(`${lang} ${where}`);
    }
    if (appTextProblems.length) {
      console.log(`✖ website texts about app statistics miss commands/how they are started: ${appTextProblems.join('; ')}`);
      ok = false;
    } else {
      console.log('✔ verified the website names every app usage count category that /api/track keeps (EN/DA, 3 places each)');
    }
  }

  // Every field the server stores must be named where the website describes that statistic (bank-f-058-03).
  // The stored records come from running /api/track itself, so a new field fails here until a text names it.
  {
    const { onRequestPost: trackPost } = await import(new URL('../functions/api/track.js', import.meta.url).href);
    const LEAVES = new Set(['g', 'c', 'of', 'ef', 'h', 'so', 'sd', 'se', 'in', 'nr', 'counts']);
    const fieldsOf = (rec, prefix = '') => Object.entries(rec).flatMap(([k, v]) =>
      v && typeof v === 'object' && !Array.isArray(v) && !LEAVES.has(k) ? fieldsOf(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
    const stored = async (origin, body) => {
      let rec = null;
      const raw = JSON.stringify(body);
      const request = {
        headers: new Headers({ Origin: origin, 'Content-Type': 'application/json', 'CF-IPCountry': 'DK' }),
        text: async () => raw,
        cf: { country: 'DK', regionCode: '84', timezone: 'Europe/Copenhagen' },
      };
      const res = await trackPost({ request, env: { ANALYTICS_BUCKET: { put: async (_k, v) => { rec = JSON.parse(v); } } } });
      if (res.status !== 202 || !rec) throw new Error(`/api/track did not store ${body.event}: HTTP ${res.status}`);
      return fieldsOf(rec);
    };
    const today = Math.floor(Date.now() / 86400000);
    const startWeek = today - ((today + 3) % 7);
    const receipt = () => '12345678-1234-4123-8123-123456789abc';
    const progress = { schema: 1, event: 'app_progress', day: today, startWeek, receipt: receipt() };
    const usageMaps = { g: { core_drafting: 1 }, c: { LINE: 1 }, of: { dwg: 1 }, ef: { pdf: 1 }, h: { 'new-open-save': 1 }, so: { plot: 1 }, sd: { plot: 1 }, se: { cli_unknown_cmd: 1 }, in: { ribbon: 1 } };
    const app = 'tauri://localhost';
    const records = {
      site: await stored('https://desk2d.com', { event: 'pageview', path: '/da/', lang: 'da', label: 'x', referrer: 'https://example.org/', sid: 'a1b2c3d4e5f60708', vw: 1280 }),
      update: await stored(app, { event: 'app_update_failed', trigger: 'auto', runtime: 'tauri', bundleKind: 'nsis', os: 'windows', arch: 'x64', fromVersion: '1.0.0', toVersion: '1.0.1', lang: 'da', vw: 1280, errorCode: 'offline' }),
      ping: await stored(app, { event: 'app_active_ping', newDay: true, newWeek: true, newMonth: true, runtime: 'tauri', bundleKind: 'nsis', os: 'windows', arch: 'x64', version: '1.0.0', lang: 'da' }),
      usage: await stored(app, { event: 'app_usage_summary', day: new Date().toISOString().slice(0, 10), runtime: 'tauri', os: 'windows', version: '1.0.0', lang: 'da', cont: true, nr: ['c:LINE'], ctx: { preview: true, theme: 'dark', units: 'mm', size: 's', sample: 1 }, ...usageMaps }),
      progress: [...new Set([
        ...await stored(app, { ...progress, counts: { active: 1 } }),
        ...await stored(app, { ...progress, channel: 'nsis', counts: { active: 1 } }),
        ...await stored(app, { ...progress, sector: 'metal', counts: { start: 1 } }),
        ...await stored(app, { ...progress, sector: 'metal', purpose: 'work', counts: { answer: 1 } }),
      ])],
    };
    // Feedback stores the report manifest, and limits spam by a keyed hash (HMAC) of the IP address (CF-Connecting-IP).
    const feedbackSrc = fs.readFileSync(path.join(SITE, 'functions', 'api', 'feedback.js'), 'utf8');
    const manifestSrc = (feedbackSrc.match(/const manifest = \{([^}]*)\}/) || [, ''])[1];
    records.feedback = [...manifestSrc.matchAll(/^\s*(\w+)\s*[:,]/gm)].map((m) => m[1]);
    if (/CF-Connecting-IP/.test(feedbackSrc)) {
      // An IP-derived key without the secret (the old unsalted SHA-256) can be traced back to the address.
      if (/desk2d-feedback-rl:\$\{ip\}/.test(feedbackSrc)) throw new Error('feedback spam limit derives a key from the IP address without the secret');
      if (!/hmacHex\(secret, `desk2d-feedback-rl:v2:\$\{d\}:\$\{ip\}`\)/.test(feedbackSrc)) throw new Error('could not find how the feedback spam limit derives its key');
      records.feedback.push('ipHash');
    }
    if (records.feedback.length < 5) throw new Error('could not read the feedback manifest fields');

    // Fields that are part of every record and need no words of their own.
    const INHERENT = {
      ts: 'time of the event', event: 'the event type the text is about', schema: 'format version',
      id: 'report reference shown to the sender', createdAt: 'time of the report', source: 'website or app form',
      title: 'first line of the description', cont: 'flag: continues the same day', nr: 'which of the sent counts are new that day',
    };
    const W = (en, da, intro = {}) => ({ en, da, ...intro });
    const country = W(['country', 'Country'], ['land', 'Land'], { de: ['Land'], es: ['país'], 'pt-br': ['país'], tr: ['Ülke', 'ülke'], zh: ['国家'] });
    const IP = W(['IP'], ['IP'], { de: ['IP'], es: ['IP'], 'pt-br': ['IP'], tr: ['IP'], zh: ['IP'] });
    const words = {
      site: {
        path: W(['pageview', 'pages visited'], ['sidevisning', 'besøgte sider'], { de: ['Besuche'], es: ['visitas'], 'pt-br': ['visitas'], tr: ['Ziyaret'], zh: ['访问'] }),
        lang: W(['language'], ['sprog'], { de: ['Sprache'], es: ['idioma'], 'pt-br': ['idioma'], tr: ['dil'], zh: ['语言'] }),
        label: W(['click'], ['klik'], { de: ['Klick'], es: ['clics'], 'pt-br': ['cliques'], tr: ['tıklama'], zh: ['点击'] }),
        refHost: W(['referr'], ['henvisningsdomæne'], { de: ['verweisenden'], es: ['procedencia'], 'pt-br': ['origem'], tr: ['yönlendiren'], zh: ['来源'] }),
        sid: W(['d2d_sid'], ['d2d_sid'], { de: ['d2d_sid'], es: ['d2d_sid'], 'pt-br': ['d2d_sid'], tr: ['d2d_sid'], zh: ['d2d_sid'] }),
        vp: W(['viewport', 'screen size'], ['skærmstørrelse'], { de: ['Bildschirmgröße'], es: ['tamaño de pantalla'], 'pt-br': ['tamanho de tela'], tr: ['ekran boyut'], zh: ['屏幕尺寸'] }),
        country,
      },
      update: {
        trigger: W(['manual or automatic'], ['manuel eller automatisk']), runtime: W(['desktop app vs. browser'], ['app eller browser']),
        bundleKind: W(['package type'], ['pakketype']), os: W(['OS'], ['OS']), arch: W(['CPU architecture'], ['CPU-arkitektur']),
        fromVersion: W(['old and new version'], ['gamle og nye version']), toVersion: W(['old and new version'], ['gamle og nye version']),
        lang: W(['language'], ['sprog']), vp: W(['window size'], ['vinduesstørrelse']), errorCode: W(['error type'], ['fejltype']),
        country, region: W(['region'], ['region']), timezone: W(['time zone'], ['tidszone']),
      },
      ping: {
        newDay: W(['UTC calendar day'], ['UTC-kalenderdag']), newWeek: W(['UTC calendar day'], ['UTC-kalenderdag']), newMonth: W(['UTC calendar day'], ['UTC-kalenderdag']),
        runtime: W(['desktop app vs. browser'], ['app vs. browser']), bundleKind: W(['package type'], ['pakketype']), os: W(['OS'], ['OS']),
        arch: W(['CPU architecture'], ['CPU-arkitektur']), version: W(['version'], ['version']), lang: W(['language'], ['sprog']), country,
      },
      usage: {
        day: W(['UTC calendar day'], ['UTC-kalenderdag']), runtime: W(['desktop app vs. browser'], ['app vs. browser']), os: W(['OS'], ['OS']),
        version: W(['version'], ['version']), lang: W(['language'], ['sprog']),
        'ctx.preview': W(['Preview'], ['Preview']), 'ctx.theme': W(['theme'], ['tema']), 'ctx.units': W(['units'], ['enheder']),
        'ctx.size': W(['drawing-size'], ['tegningsstørrelse']), 'ctx.sample': W(['sample drawings'], ['eksempeltegninger']),
        g: W(['features'], ['funktioner']), c: W(['commands'], ['kommandoer']), in: W(['how they are started'], ['hvordan de startes']),
        of: W(['file formats'], ['filformater']), ef: W(['file formats'], ['filformater']), h: W(['F1 Help'], ['F1-guides']),
        so: W(['workflows'], ['arbejdsgange']), sd: W(['workflows'], ['arbejdsgange']), se: W(['friction/error'], ['fejlkode']),
      },
      progress: {
        day: W(['seven days'], ['syv dage']), startWeek: W(['starting week'], ['startuge']), counts: W(['active minutes'], ['aktive minutter']),
        channel: W(['package type'], ['pakketype']), country, sector: W(['industry'], ['branche']), purpose: W(['Purpose'], ['Formål']),
      },
      feedback: {
        kind: W(['Bug report'], ['Fejlrapport']), category: W(['Area'], ['Område']), description: W(['What happened'], ['Hvad skete der']),
        contactEmail: W(['Email'], ['E-mail']), diagnostics: W(['metadata'], ['metadata']), files: W(['Attach'], ['Vedhæft']),
        ipHash: W(['hash of your IP address'], ['hash af din IP-adresse']),
      },
    };
    const from = (text, marker) => { const i = text.indexOf(marker); return i < 0 ? '' : text.slice(i); };
    const until = (text, marker) => { const i = text.indexOf(marker); return i < 0 ? text : text.slice(0, i); };
    // Where each statistic is described. "full" texts must name every stored field; short texts name the location data.
    const places = [];
    for (const lang of ['en', 'da']) {
      const loc = JSON.parse(fs.readFileSync(path.join(SITE, 'content', 'locales', `${lang}.json`), 'utf8'));
      const m = lang === 'en'
        ? { ref: 'referring domain', upd: 'Anonymous update statistics', ext: 'Extended usage statistics', app: 'Inside the Desk2D app' }
        : { ref: 'henvisningsdomæne', upd: 'Anonym opdateringsstatistik', ext: 'Udvidet brugsstatistik', app: 'Inde i Desk2D-appen' };
      const items = loc.cookiesPage.summaryItems;
      const appItem = items.find((s) => s.startsWith(m.app)) || '';
      const tableNames = loc.cookiesPage.cookiesList.map((c) => c.name).join(' ');
      const faqApp = loc.s8.items.map((q) => q.a).find((a) => a.includes(m.upd)) || '';
      const panelApp = loc.s6.privacyApp.join(' ');
      const firstSentences = (t) => t.split(/(?<=\.) /).slice(0, 2).join(' ');
      places.push(
        { lang, stat: 'site', full: true, where: 'cookie policy summary', text: `${items.find((s) => s.includes(m.ref)) || ''} ${tableNames}` },
        { lang, stat: 'site', full: true, where: 'cookie settings', text: loc.cookieBanner.analyticsDesc },
        { lang, stat: 'site', full: false, where: 'privacy panel (website)', text: loc.s6.privacySite.join(' ') },
        { lang, stat: 'ping', full: true, where: 'cookie policy summary', text: until(appItem, m.upd) },
        { lang, stat: 'usage', full: true, where: 'cookie policy summary', text: until(appItem, m.upd) },
        { lang, stat: 'update', full: true, where: 'cookie policy summary', text: from(appItem, m.upd) },
        { lang, stat: 'progress', full: true, where: 'cookie policy summary', text: `${items.find((s) => s.startsWith(m.ext)) || ''} ${loc.cookiesPage.cookiesList.map((c) => c.duration).join(' ')}` },
        { lang, stat: 'feedback', full: true, where: 'feedback page', text: JSON.stringify(loc.feedbackPage) },
      );
      for (const [where, text] of [['privacy panel (app)', panelApp], ['AI/privacy FAQ', faqApp]]) {
        places.push({ lang, stat: 'ping', full: false, where, text: until(text, m.upd) });
        places.push({ lang, stat: 'update', full: false, where, text: firstSentences(from(text, m.upd)) });
      }
    }
    for (const intro of INTRO_LANGUAGES) {
      const data = JSON.parse(fs.readFileSync(path.join(SITE, 'content', 'intro', `${intro.path}.json`), 'utf8'));
      const lang = intro.path;
      places.push(
        { lang, stat: 'site', full: true, where: 'cookie settings', text: data.cookieBanner.analyticsDesc },
        { lang, stat: 'site', full: false, where: 'FAQ about this page', text: (data.faq.find((q) => q.answer.includes('/cookies/')) || { answer: '' }).answer },
      );
    }
    const LOCATION = new Set(['country', 'region', 'timezone']);
    const fieldProblems = [];
    for (const [stat, fields] of Object.entries(records)) {
      for (const field of fields) {
        if (INHERENT[field]) continue;
        if (!words[stat][field]) { fieldProblems.push(`${stat}: stored field "${field}" has no description words in test-audit`); continue; }
        for (const p of places.filter((x) => x.stat === stat && (x.full || LOCATION.has(field)))) {
          const want = words[stat][field][p.lang];
          if (!want) { fieldProblems.push(`${stat}: no ${p.lang} words for "${field}"`); continue; }
          if (!want.some((w) => p.text.includes(w))) fieldProblems.push(`${p.lang} ${p.where}: ${stat} field "${field}" (${want.join(' / ')})`);
        }
      }
      // Where location data is stored, the same text must say the IP address is not kept.
      if (fields.includes('country')) for (const p of places.filter((x) => x.stat === stat)) if (!IP[p.lang].some((w) => p.text.includes(w))) fieldProblems.push(`${p.lang} ${p.where}: ${stat} names no IP rule`);
    }
    if (fieldProblems.length) {
      console.log(`✖ website texts miss fields the server stores (${fieldProblems.length}):\n    ${fieldProblems.join('\n    ')}`);
      ok = false;
    } else {
      const n = Object.values(records).reduce((s, f) => s + f.filter((x) => !INHERENT[x]).length, 0);
      console.log(`✔ verified every stored field is named where the website describes it (${n} fields, ${places.length} texts, 7 languages)`);
    }
  }

  // Behavioral unit tests for main.js (continuation safety guards + multi-word catalog search)
  {
    const mainSrc = fs.readFileSync(path.join(SITE, 'src', 'assets', 'main.js'), 'utf8');
    const runMainHarness = ({ cssSupportsVT = false, maxScroll = 1200, initScrollY = 0, bandRect = null, withMenus = false } = {}) => {
      let now = 1000;
      let nextTimerId = 1;
      const timers = new Map();
      const setTimeoutFake = (fn, ms = 0) => {
        const id = nextTimerId++;
        timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0) });
        return id;
      };
      const clearTimeoutFake = (id) => { timers.delete(id); };
      const advance = (ms) => {
        const target = now + ms;
        while (true) {
          let earliest = null;
          for (const [id, t] of timers.entries()) {
            if (t.at <= target && (!earliest || t.at < earliest.t.at)) earliest = { id, t };
          }
          if (!earliest) break;
          now = earliest.t.at;
          timers.delete(earliest.id);
          earliest.t.fn();
        }
        now = target;
      };
      const makeClassList = () => {
        const set = new Set();
        return {
          add: (...xs) => xs.forEach((x) => set.add(x)),
          remove: (...xs) => xs.forEach((x) => set.delete(x)),
          toggle: (x, force) => {
            const on = force === undefined ? !set.has(x) : Boolean(force);
            if (on) set.add(x); else set.delete(x);
            return on;
          },
          contains: (x) => set.has(x),
        };
      };
      const makeEl = (tagName = 'DIV', attrs = {}) => {
        const listeners = new Map();
        const styleProps = new Map();
        const attrMap = new Map(Object.entries(attrs));
        const el = {
          nodeType: 1,
          tagName: tagName.toUpperCase(),
          className: '',
          hidden: false,
          dataset: {},
          value: '',
          textContent: '',
          parentElement: null,
          children: [],
          classList: makeClassList(),
          style: {
            setProperty: (k, v) => styleProps.set(k, String(v)),
            removeProperty: (k) => styleProps.delete(k),
            getPropertyValue: (k) => styleProps.get(k) || '',
          },
          getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
          setAttribute: (k, v) => attrMap.set(k, String(v)),
          removeAttribute: (k) => attrMap.delete(k),
          hasAttribute: (k) => attrMap.has(k),
          appendChild: (child) => { child.parentElement = el; el.children.push(child); return child; },
          contains: (node) => {
            let cur = node;
            while (cur) { if (cur === el) return true; cur = cur.parentElement; }
            return false;
          },
          closest: () => null,
          addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
          },
          dispatch: (type, ev = {}) => {
            for (const fn of listeners.get(type) || []) fn(ev);
          },
          querySelector: () => null,
          querySelectorAll: () => [],
        };
        return el;
      };

      const winListeners = new Map();
      const navigatedTo = [];
      let dialogOpen = false;
      let menuOpen = false;
      const vh = 800;
      const state = { scrollY: initScrollY, vh, scrollHeight: vh + maxScroll };

      const continueBand = makeEl('A', { href: '/#trades' });
      if (bandRect) {
        continueBand.getBoundingClientRect = () => (typeof bandRect === 'function' ? bandRect(state) : bandRect);
      }
      const searchInput = makeEl('INPUT');
      const card1 = makeEl('ARTICLE');
      card1.dataset = { cat: 'laser', search: 'dxf export for laser cutting' };
      const card2 = makeEl('ARTICLE');
      card2.dataset = { cat: 'drafting', search: 'layers and blocks basics' };
      const statusEl = makeEl('P');
      statusEl.dataset = { msgZero: '0', msgOne: '1', msgMany: '{{count}}' };
      const resetBtn = makeEl('BUTTON');
      const ytFilter = makeEl('DIV');
      ytFilter.querySelector = (sel) => (sel === '[data-yt-search]' ? searchInput : null);
      ytFilter.querySelectorAll = () => [];
      const ytGrid = makeEl('DIV');
      ytGrid.querySelectorAll = () => [card1, card2];

      const body = makeEl('BODY');
      const docEl = makeEl('HTML');
      Object.defineProperties(docEl, {
        scrollTop: { get: () => state.scrollY },
        clientHeight: { get: () => state.vh },
        scrollHeight: { get: () => state.scrollHeight },
      });

      const doc = {
        documentElement: docEl,
        body,
        createElement: (tag) => makeEl(tag),
        querySelector: (sel) => {
          if (sel === '[data-continue-home]') return continueBand;
          if (sel === 'dialog[open]') return dialogOpen ? makeEl('DIALOG', { open: '' }) : null;
          if (sel === '.topbar__menu[open], .lang-menu[open]') return menuOpen ? makeEl('DETAILS', { open: '' }) : null;
          if (sel === '[data-yt-filter]') return ytFilter;
          if (sel === '[data-yt-grid]') return ytGrid;
          if (sel === '[data-yt-status]') return statusEl;
          if (sel === '[data-yt-reset]') return resetBtn;
          return null;
        },
        querySelectorAll: (sel) => (sel === '.topbar__menu, .lang-menu' ? menus : []),
        addEventListener: (type, fn) => {
          if (!docListeners.has(type)) docListeners.set(type, []);
          docListeners.get(type).push(fn);
        },
      };
      // Two <details> menus (section menu and language menu), each with a summary and one link.
      const docListeners = new Map();
      const menus = [];
      let focused = null;
      if (withMenus) {
        for (const name of ['section', 'lang']) {
          const menu = makeEl('DETAILS');
          menu.name = name;
          let isOpen = false;
          Object.defineProperty(menu, 'open', {
            get: () => isOpen,
            set: (v) => { const was = isOpen; isOpen = Boolean(v); if (was !== isOpen) menu.dispatch('toggle', {}); },
          });
          const summary = menu.appendChild(makeEl('SUMMARY'));
          summary.focus = () => { focused = summary; };
          const link = menu.appendChild(makeEl('A', { href: '/de/' }));
          link.closest = (sel) => (sel === 'a' ? link : null);
          menu.querySelector = (sel) => (sel === 'summary' ? summary : null);
          menu.summary = summary;
          menu.link = link;
          menus.push(menu);
        }
      }

      const win = {
        document: doc,
        get scrollY() { return state.scrollY; },
        get innerHeight() { return state.vh; },
        innerWidth: 1440,
        location: { pathname: '/videos/', assign: (href) => navigatedTo.push(href) },
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        addEventListener: (type, fn) => {
          if (!winListeners.has(type)) winListeners.set(type, []);
          winListeners.get(type).push(fn);
        },
        dispatchEvent: (ev) => {
          for (const fn of winListeners.get(ev.type) || []) fn(ev);
        },
        setTimeout: setTimeoutFake,
        clearTimeout: clearTimeoutFake,
        getComputedStyle: (el) => ({ overflowY: el._overflowY || 'visible' }),
      };
      if (cssSupportsVT) win.CSSViewTransitionRule = function CSSViewTransitionRule() {};

      const ctx = {
        window: win,
        document: doc,
        navigator: { userAgent: '', connection: null },
        Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
        Date: { now: () => now },
        Math,
        Number,
        String,
        Array,
        Set,
        Map,
        Boolean,
        Event: class FakeEvent { constructor(type) { this.type = type; } },
        setTimeout: setTimeoutFake,
        clearTimeout: clearTimeoutFake,
        getComputedStyle: win.getComputedStyle,
      };
      vm.runInNewContext(mainSrc, ctx);

      return {
        state,
        navigatedTo,
        continueBand,
        searchInput,
        card1,
        card2,
        setDialogOpen: (v) => { dialogOpen = v; },
        setMenuOpen: (v) => { menuOpen = v; },
        menus,
        focused: () => focused,
        emitDoc: (type, ev = {}) => {
          for (const fn of docListeners.get(type) || []) fn(ev);
        },
        makeEl,
        advance,
        emitWin: (type, ev = {}) => {
          for (const fn of winListeners.get(type) || []) fn(ev);
        },
      };
    };

    const behAssert = (cond, msg) => {
      if (!cond) { console.log(`✖ main.js behavioral test: ${msg}`); ok = false; }
    };

    // 0) Section menu and language menu: one open at a time; Escape closes and returns focus to the globe; a click
    //    outside, a chosen link or focus leaving the menu closes it.
    {
      const h = runMainHarness({ withMenus: true });
      const [section, langMenu] = h.menus;
      const outside = h.makeEl('MAIN');
      langMenu.open = true;
      behAssert(langMenu.open && !section.open, 'language menu should open');
      section.open = true;
      behAssert(section.open && !langMenu.open, 'opening the section menu should close the language menu');
      langMenu.open = true;
      behAssert(langMenu.open && !section.open, 'opening the language menu should close the section menu');
      h.emitDoc('keydown', { key: 'Escape' });
      behAssert(!langMenu.open && h.focused() === langMenu.summary, 'Escape should close the language menu and focus its summary');
      langMenu.open = true;
      h.emitDoc('click', { target: langMenu.link });
      behAssert(langMenu.open, 'a click inside the language menu should not count as outside');
      h.emitDoc('click', { target: outside });
      behAssert(!langMenu.open, 'a click outside should close the language menu');
      langMenu.open = true;
      langMenu.dispatch('click', { target: langMenu.link });
      behAssert(!langMenu.open, 'choosing a language should close the menu');
      langMenu.open = true;
      langMenu.dispatch('focusout', { relatedTarget: langMenu.link });
      behAssert(langMenu.open, 'focus moving inside the menu should keep it open');
      langMenu.dispatch('focusout', { relatedTarget: outside });
      behAssert(!langMenu.open, 'focus leaving the menu should close it');
    }

    // 1) Momentum scroll hitting bottom must NOT navigate until user pauses >= 450ms; settled second gesture DOES navigate
    {
      const h = runMainHarness({ cssSupportsVT: true, maxScroll: 1200, initScrollY: 0 });
      h.advance(700); // clear initial load cooldown
      h.state.scrollY = 1200; // hit bottom
      h.emitWin('scroll');
      // Continuous momentum events arriving every 50ms must NOT trigger navigation
      for (let i = 0; i < 10; i++) {
        h.emitWin('wheel', { deltaY: 120, deltaMode: 0, target: h.makeEl('DIV') });
        h.advance(50);
      }
      behAssert(h.navigatedTo.length === 0, 'continuous momentum scroll at bottom must not navigate');
      behAssert(Number(h.continueBand.style.getPropertyValue('--continue-p') || 0) === 0 && !h.continueBand.classList.contains('is-pulling'), 'progress should remain 0 during momentum settle');

      // Pause 500ms at bottom so arming completes
      h.advance(500);

      // Excluded inputs must NOT navigate even after armed
      for (let i = 0; i < 8; i++) h.emitWin('wheel', { deltaY: 120, deltaMode: 0, ctrlKey: true, target: h.makeEl('DIV') });
      behAssert(h.navigatedTo.length === 0, 'ctrlKey zoom wheel must not navigate');

      for (let i = 0; i < 8; i++) h.emitWin('wheel', { deltaY: 120, deltaMode: 0, defaultPrevented: true, target: h.makeEl('DIV') });
      behAssert(h.navigatedTo.length === 0, 'defaultPrevented wheel must not navigate');

      const scroller = h.makeEl('DIV');
      scroller._overflowY = 'auto';
      scroller.scrollHeight = 600;
      scroller.clientHeight = 200;
      scroller.scrollTop = 10;
      for (let i = 0; i < 8; i++) h.emitWin('wheel', { deltaY: 120, deltaMode: 0, target: scroller });
      behAssert(h.navigatedTo.length === 0, 'wheel inside nested scrollable container must not navigate');

      h.setDialogOpen(true);
      for (let i = 0; i < 8; i++) h.emitWin('wheel', { deltaY: 120, deltaMode: 0, target: h.makeEl('DIV') });
      behAssert(h.navigatedTo.length === 0, 'wheel while <dialog open> must not navigate');
      h.setDialogOpen(false);

      // Re-settle after dialog interaction, then send deliberate downward wheel
      h.emitWin('scroll');
      h.advance(500);
      for (let i = 0; i < 6; i++) h.emitWin('wheel', { deltaY: 120, deltaMode: 0, target: h.makeEl('DIV') });
      behAssert(h.navigatedTo.length === 1 && h.navigatedTo[0] === '/#trades', 'settled deliberate downward wheel should navigate to /#trades');
    }

    // 2) Line-mode wheel (deltaMode === 1) normalization
    {
      const h = runMainHarness({ cssSupportsVT: true, maxScroll: 1200, initScrollY: 1200 });
      h.emitWin('load');
      h.advance(700);
      for (let i = 0; i < 8; i++) h.emitWin('wheel', { deltaY: 3, deltaMode: 1, target: h.makeEl('DIV') });
      behAssert(h.navigatedTo.length === 1 && h.navigatedTo[0] === '/#trades', 'deltaMode=1 line wheel should normalize and navigate after deliberate scroll');
    }

    // 3) Touch pullback resets progress & touchcancel aborts cleanly
    {
      const h = runMainHarness({ cssSupportsVT: true, maxScroll: 1200, initScrollY: 1200 });
      h.emitWin('load');
      h.advance(700);
      const tTarget = h.makeEl('DIV');
      h.emitWin('touchstart', { touches: [{ clientY: 500 }], target: tTarget });
      h.emitWin('touchmove', { touches: [{ clientY: 400 }], target: tTarget }); // pull = 100
      behAssert(Number(h.continueBand.style.getPropertyValue('--continue-p')) > 0.3, 'touchmove pull should raise progress');
      h.emitWin('touchmove', { touches: [{ clientY: 495 }], target: tTarget }); // pull = 5 <= 12
      behAssert(h.continueBand.style.getPropertyValue('--continue-p') === '0.000', 'touchmove pull-back <= 12 should reset progress to 0');
      h.emitWin('touchmove', { touches: [{ clientY: 380 }], target: tTarget });
      h.emitWin('touchcancel', {});
      behAssert(h.continueBand.style.getPropertyValue('--continue-p') === '0.000' && h.navigatedTo.length === 0, 'touchcancel must reset progress without navigating');
    }

    // 4) pageshow cancels pending fallback navigation timeout
    {
      const h = runMainHarness({ cssSupportsVT: false, maxScroll: 1200, initScrollY: 0 });
      h.continueBand.dispatch('click', { button: 0, preventDefault: () => {} });
      h.advance(50);
      h.emitWin('pageshow');
      h.advance(500);
      behAssert(h.navigatedTo.length === 0, 'pageshow must cancel pending fallback navigation timer');
    }

    // 5) Multi-word catalog search matches non-adjacent tokens
    {
      const h = runMainHarness({ cssSupportsVT: true, maxScroll: 1200, initScrollY: 0 });
      h.searchInput.value = 'laser dxf';
      h.searchInput.dispatch('input');
      behAssert(!h.card1.hidden && h.card2.hidden, 'multi-word search "laser dxf" should match non-adjacent tokens');
    }

    // 6) Phone footer pushing continueBand off-screen above viewport must NOT arm or navigate on wheel/touch
    {
      const h = runMainHarness({
        cssSupportsVT: true,
        maxScroll: 1200,
        initScrollY: 1200,
        bandRect: () => ({ top: -260, bottom: -140, height: 120 }),
      });
      h.emitWin('load');
      h.advance(700);
      behAssert(h.continueBand.getAttribute('data-continue-scroll') === null, 'off-screen continueBand at bottom must not advertise scroll hint');
      for (let i = 0; i < 8; i++) h.emitWin('wheel', { deltaY: 120, deltaMode: 0, target: h.makeEl('DIV') });
      const tTarget = h.makeEl('DIV');
      h.emitWin('touchstart', { touches: [{ clientY: 600 }], target: tTarget });
      h.emitWin('touchmove', { touches: [{ clientY: 200 }], target: tTarget });
      h.emitWin('touchend', {});
      behAssert(h.navigatedTo.length === 0, 'at bottom with continueBand off-screen, wheel and touch must not navigate');
    }

    if (ok) console.log('✔ verified main.js continuation safety guards (momentum, ctrlKey, dialog, nested scroll, deltaMode, touch, off-screen band, pageshow) & multi-word search');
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
