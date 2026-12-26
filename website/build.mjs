#!/usr/bin/env node
// Zero-dependency bilingual static build for desk2d.com (Cloudflare Pages).
//   node build.mjs -> website/dist (staged in .dist-staging, published only after all audits pass)
// Generates EN (/, /features/, /changelog/) + DA (/da/, /da/features/, /da/changelog/) + 404.html,
// derives clean command & alias counts directly from ../src/libs/core/commands.ts,
// fingerprints CSS/JS/media, writes _headers + hreflang sitemap.xml, and runs the strict privacy audit.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveHeaders, parseCsp, parseHeaders } from './tools/headers.mjs';
import { countedPages, countingActive, pageHeadersModule, redirectsText, routeProblems, routesJson, TEXT_PAGES, textProblems } from './tools/site-count-build.mjs';
import { acquireBuildLock } from './tools/build-lock.mjs';
import { earliestMessageDate, validateAppMessages } from './tools/app-messages.mjs';
import { INTRO_LANGUAGES, renderIntroPage } from './tools/render-intro.mjs';
import { makeJsonLd, renderChangelogPage, renderCookiesPage, renderFeaturesPage, renderFeedbackPage, renderHomePage, renderNestingPage, renderTradesPage, renderVideosPage } from './tools/render-pages.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(ROOT, '..');
const SRC = path.join(ROOT, 'src');
const CONTENT = path.join(ROOT, 'content');
const FINAL = path.join(ROOT, 'dist');
const DIST = path.join(ROOT, '.dist-staging');

const releaseLock = await acquireBuildLock(ROOT);
fs.rmSync(FINAL, { recursive: true, force: true });
fs.rmSync(DIST, { recursive: true, force: true });
process.on('exit', (code) => {
  if (code !== 0) {
    fs.rmSync(DIST, { recursive: true, force: true });
    fs.rmSync(FINAL, { recursive: true, force: true });
    console.error('  (no dist/ — nothing to deploy)');
  }
  releaseLock();
});

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const featuresData = JSON.parse(fs.readFileSync(path.join(CONTENT, 'features.json'), 'utf8'));
const releasesData = JSON.parse(fs.readFileSync(path.join(CONTENT, 'releases.json'), 'utf8'));
const videosData = JSON.parse(fs.readFileSync(path.join(CONTENT, 'videos.json'), 'utf8'));
const youtubeData = JSON.parse(fs.readFileSync(path.join(CONTENT, 'youtube.json'), 'utf8'));
const compareData = JSON.parse(fs.readFileSync(path.join(CONTENT, 'compare.json'), 'utf8'));
// English-only landing page about 2D Nesting (/nesting/); no Danish version yet, so it is outside the locale parity check.
const nestingPage = JSON.parse(fs.readFileSync(path.join(CONTENT, 'nesting.json'), 'utf8'));
const locales = {
  en: JSON.parse(fs.readFileSync(path.join(CONTENT, 'locales', 'en.json'), 'utf8')),
  da: JSON.parse(fs.readFileSync(path.join(CONTENT, 'locales', 'da.json'), 'utf8')),
};

const warnings = [];
let checkSourceOfferMatchesPublisher = () => {};
const fail = (msg) => {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
};

// ---------------------------------------------------------------------------
// Auto-derive clean command & alias counts from ../src/libs/core/commands.ts
// ---------------------------------------------------------------------------
const matrixFile = path.join(REPO, 'test-lab/matrices/command-matrix.json');
const matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8'));
for (const name of ['commands.ts', 'featureRegistry.ts']) {
  const source = fs.readFileSync(path.join(REPO, 'src/libs/core', name), 'utf8');
  const hash = createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex');
  if (matrix.sourceHashes?.[name] !== hash) fail('Stale catalog for ' + name + '. Run npm run release:sync in the repository root.');
}

const active = matrix.commands.filter(c => c.v1Active);
const names = new Set(active.map(c => c.canonicalName));
const cmdCount = names.size;
if (!cmdCount || cmdCount !== active.length || cmdCount !== matrix.totals.v1Active) fail('Invalid clean command catalog');
const aliases = new Set(active.flatMap(c => c.aliases.filter(alias => alias !== c.canonicalName)));
const aliasCount = aliases.size;
const commandSet = new Set(['F1', ...names, ...aliases]);

function readFeatureRegistry() {
  const allGroupIds = new Set();
  const graduatedGroups = new Set();
  const previewGroups = new Set();
  const previewCommands = new Set();
  const commandToGroup = new Map();
  for (const group of matrix.cleanGroups) {
    if (allGroupIds.has(group.id)) fail('Duplicate group ' + group.id);
    allGroupIds.add(group.id);
    (group.graduated ? graduatedGroups : previewGroups).add(group.id);
    for (const cmd of group.previewCommands) {
      if (!names.has(cmd) || group.graduated) fail('Inconsistent preview command ' + cmd);
      previewCommands.add(cmd);
      commandToGroup.set(cmd, group.id);
    }
  }
  if (!allGroupIds.size) fail('No feature groups in the release catalog');
  return { allGroupIds, graduatedGroups, previewGroups, previewCommands, commandToGroup };
}
const featureReg = readFeatureRegistry();
const stats = {
  commands: cmdCount,
  aliases: aliasCount,
  coreCommands: Math.max(0, cmdCount - featureReg.previewCommands.size),
  previewCommands: featureReg.previewCommands.size,
};

// /nesting/ presents NEST as part of the standard (Core) workspace and links its public videos: keep that true.
if (nestingPage.slug !== 'nesting') fail('content/nesting.json: "slug" must be "nesting"');
if (!names.has('NEST') || featureReg.previewCommands.has('NEST')) fail('content/nesting.json: NEST must be an active Core command for the /nesting/ page');
for (const key of ['title', 'description', 'h1', 'lede', 'ctaOpen', 'ctaVideo', 'homeLink']) {
  if (typeof nestingPage[key] !== 'string' || !nestingPage[key].trim()) fail(`content/nesting.json: "${key}" must be a non-empty string`);
}
for (const key of ['whatItems', 'outItems', 'steps', 'faq', 'videoIds']) {
  if (!Array.isArray(nestingPage[key]) || !nestingPage[key].length) fail(`content/nesting.json: "${key}" must be a non-empty array`);
}
for (const id of nestingPage.videoIds) {
  const v = (youtubeData.videos || []).find((x) => x.id === id);
  if (!v || v.status !== 'live' || !v.youtubeId) fail(`content/nesting.json: video "${id}" must be a live video in content/youtube.json`);
  if (!(v.commands || []).includes('NEST')) fail(`content/nesting.json: video "${id}" is not a NEST video`);
}

// ---------------------------------------------------------------------------
// Schema, locale parity & truth validation for content/ and locales/
// ---------------------------------------------------------------------------
function isValidCalendarDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function canonicalResourceUrl(v) {
  const raw = String(v || '').trim();
  try {
    const u = new URL(raw, config.siteUrl);
    u.hash = '';
    return u.href;
  } catch {
    return raw.split('#')[0];
  }
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function cmpSemver(a, b) {
  const splitVer = (v) => {
    const raw = String(v || '0.0.0');
    const dash = raw.indexOf('-');
    const core = (dash < 0 ? raw : raw.slice(0, dash)).split('.').map((n) => parseInt(n, 10) || 0);
    const pre = dash < 0 ? [] : raw.slice(dash + 1).split('.');
    return { core, pre };
  };
  const pa = splitVer(a);
  const pb = splitVer(b);
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i++) {
    const diff = (pa.core[i] || 0) - (pb.core[i] || 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    if (i >= pa.pre.length) return -1;
    if (i >= pb.pre.length) return 1;
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) return Number(ia) - Number(ib);
    if (na !== nb) return na ? -1 : 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function checkLocaleParity(a, b, p = '') {
  if (typeof a !== typeof b || (a === null) !== (b === null)) {
    fail(`Locale type mismatch at "${p}" (en=${typeof a}, da=${typeof b})`);
  }
  if (typeof a === 'string') {
    if (!a.trim()) fail(`Empty string in en.json at "${p}"`);
    if (!b.trim()) fail(`Empty string in da.json at "${p}"`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) fail(`Locale structure mismatch at "${p}" (array vs non-array)`);
    if (a.length !== b.length) fail(`Locale array length mismatch at "${p}" (en=${a.length}, da=${b.length})`);
    for (let i = 0; i < a.length; i++) checkLocaleParity(a[i], b[i], `${p}[${i}]`);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    for (const k of ka) if (!(k in b)) fail(`Locale key missing in da.json: "${p ? `${p}.` : ''}${k}"`);
    for (const k of kb) if (!(k in a)) fail(`Locale key missing in en.json: "${p ? `${p}.` : ''}${k}"`);
    for (const k of ka) checkLocaleParity(a[k], b[k], p ? `${p}.${k}` : k);
  }
}
checkLocaleParity(locales.en, locales.da);

// Validate all command chips referenced in homepage locales exist in commands.ts
// AND automatically compute Preview/Experimental maturity from featureRegistry.ts
function classifyMaturity(cmds = [], extraText = '') {
  const listed = Array.isArray(cmds) ? cmds : [];
  const previewSet = new Set(listed.filter((cmd) => featureReg.previewCommands.has(cmd)));
  const coreCount = listed.filter((cmd) => !featureReg.previewCommands.has(cmd)).length;
  if (extraText) {
    const tokens = String(extraText).match(/\b[A-Z][A-Z0-9]{2,}\b/g) || [];
    for (const tok of tokens) {
      if (featureReg.previewCommands.has(tok)) previewSet.add(tok);
    }
  }
  const previewList = [...previewSet];
  const maturity = previewList.length === 0
    ? 'core'
    : (listed.length > 0 && coreCount === 0 ? 'preview' : (listed.length === 0 ? 'mixed' : 'mixed'));
  return { _previewCommands: previewList, _maturity: maturity };
}

let autoGatedTabs = 0;
let autoGatedWishes = 0;
let autoGatedVideos = 0;
for (const l of ['en', 'da']) {
  const loc = locales[l];
  // Hard build gate: hero copy must never advertise a preview-gated command token as default-on
  for (const hk of ['ledeBoth', 'ledeDemo', 'ledeDl', 'ledePre']) {
    const txt = String(loc.hero?.[hk] || '');
    const leaked = (txt.match(/\b[A-Z][A-Z0-9]{2,}\b/g) || []).filter((tok) => featureReg.previewCommands.has(tok));
    if (leaked.length > 0) {
      fail(`locales/${l}.json: hero.${hk} references preview-gated command(s) [${[...new Set(leaked)].join(', ')}] — keep hero focused on Core 2D or describe Preview modules cleanly`);
    }
  }
  for (const card of loc.s1.cards || []) {
    Object.assign(card, classifyMaturity([], card.body));
  }
  for (const tab of loc.s2.tabs) {
    for (const cmd of tab.cmds) if (!commandSet.has(cmd)) fail(`locales/${l}.json: s2.tabs[${tab.id}] references unknown command "${cmd}"`);
    Object.assign(tab, classifyMaturity(tab.cmds, tab.body));
    if (l === 'en' && tab._maturity !== 'core') autoGatedTabs++;
  }
  for (const cmd of loc.s2.woodCmds) if (!commandSet.has(cmd)) fail(`locales/${l}.json: s2.woodCmds references unknown command "${cmd}"`);
  const woodMeta = classifyMaturity(loc.s2.woodCmds, `${loc.s2.woodBodyLive || ''} ${loc.s2.woodBodyPre || ''}`);
  loc.s2._woodPreviewCommands = woodMeta._previewCommands;
  loc.s2._woodMaturity = woodMeta._maturity;

  for (const w of loc.s3.wishes) {
    for (const cmd of w.cmds) if (!commandSet.has(cmd)) fail(`locales/${l}.json: s3.wishes "${w.title}" references unknown command "${cmd}"`);
    Object.assign(w, classifyMaturity(w.cmds, w.body));
    if (l === 'en' && w._maturity !== 'core') autoGatedWishes++;
  }
}

const VALID_PERSONAS = new Set(['lt', 'maker', 'occasional', 'studio']);
const VALID_FEATURE_STATUS = new Set(['shipped', 'partial', 'preview']);
const VALID_RELEASE_STATUS = new Set(['pre-release', 'released']);
const catIds = new Set();
for (const c of featuresData.categories || []) {
  if (!c.id || catIds.has(c.id)) fail(`content/features.json: missing or duplicate category id "${c.id}"`);
  catIds.add(c.id);
  for (const l of ['en', 'da']) {
    if (!String(c[l]?.short || '').trim() || !String(c[l]?.label || '').trim()) {
      fail(`content/features.json: category "${c.id}" missing required ${l} short/label`);
    }
  }
}
if (catIds.size === 0) fail('content/features.json: must define at least one category');
const videoCatIds = new Set();
for (const c of videosData.categories || []) {
  if (!c.id || videoCatIds.has(c.id)) fail(`content/videos.json: missing or duplicate category id "${c.id}"`);
  videoCatIds.add(c.id);
  for (const l of ['en', 'da']) {
    if (!String(c[l]?.label || '').trim()) fail(`content/videos.json: category "${c.id}" missing required ${l} label`);
  }
}
const videoSlugs = new Set();
for (const v of videosData.videos || []) {
  if (!v.slug || videoSlugs.has(v.slug)) fail(`content/videos.json: missing or duplicate video slug "${v.slug}"`);
  videoSlugs.add(v.slug);
  if (!videoCatIds.has(v.category)) fail(`content/videos.json: "${v.slug}" references unknown category "${v.category}"`);
  for (const cmd of v.commands || []) {
    if (!commandSet.has(cmd)) fail(`content/videos.json: "${v.slug}" references unknown command "${cmd}" (not in commands.ts)`);
  }
  Object.assign(v, classifyMaturity(v.commands || [], v.en?.summary || ''));
  if (v._maturity !== 'core') autoGatedVideos++;
  for (const l of ['en', 'da']) {
    const loc = v[l];
    if (!loc || !String(loc.title || '').trim() || !String(loc.summary || '').trim() || !String(loc.figCap || '').trim() || !String(loc.aria || '').trim() || !Array.isArray(loc.steps) || loc.steps.length === 0) {
      fail(`content/videos.json: "${v.slug}" missing required ${l} metadata or steps`);
    }
  }
}
const VALID_YT_STATUS = new Set(['live', 'coming_soon']);
const ytCatIds = new Set();
for (const c of youtubeData.categories || []) {
  if (!c.id || ytCatIds.has(c.id)) fail(`content/youtube.json: missing or duplicate category id "${c.id}"`);
  ytCatIds.add(c.id);
  for (const l of ['en', 'da']) {
    if (!String(c[l]?.label || '').trim()) fail(`content/youtube.json: category "${c.id}" missing required ${l} label`);
  }
}
if (ytCatIds.size === 0) fail('content/youtube.json: must define at least one category');
const ytIds = new Set();
for (const v of youtubeData.videos || []) {
  if (!v.id || ytIds.has(v.id)) fail(`content/youtube.json: missing or duplicate id "${v.id}"`);
  ytIds.add(v.id);
  if (!ytCatIds.has(v.category)) {
    fail(`content/youtube.json: "${v.id}" references unknown category "${v.category}"`);
  }
  if (!VALID_YT_STATUS.has(v.status)) fail(`content/youtube.json: "${v.id}" must have status in [live, coming_soon]`);
  if (v.status === 'live' && !/^[A-Za-z0-9_-]{8,20}$/.test(String(v.youtubeId || ''))) {
    fail(`content/youtube.json: live video "${v.id}" must set a valid youtubeId`);
  }
  for (const cmd of v.commands || []) {
    if (!commandSet.has(cmd)) fail(`content/youtube.json: "${v.id}" references unknown command "${cmd}" (not in commands.ts)`);
  }
  for (const l of ['en', 'da']) {
    const loc = v[l];
    if (!loc || !String(loc.kicker || '').trim() || !String(loc.title || '').trim() || !String(loc.summary || '').trim()) {
      fail(`content/youtube.json: "${v.id}" missing required ${l} kicker/title/summary`);
    }
    if (v.status === 'live' && !String(loc.langBadge || '').trim()) {
      fail(`content/youtube.json: live video "${v.id}" missing required ${l}.langBadge`);
    }
  }
}
const VALID_CMP_LEVELS = new Set(['no', 'man', 'part', 'exp', 'auto']);
const cmpSecIds = new Set();
let autoGatedCompareRows = 0;
for (const sec of compareData.sections || []) {
  if (!sec.id || cmpSecIds.has(sec.id)) fail(`content/compare.json: missing or duplicate section id "${sec.id}"`);
  cmpSecIds.add(sec.id);
  if (!String(sec.en || '').trim() || !String(sec.da || '').trim()) fail(`content/compare.json: section "${sec.id}" missing en/da heading`);
  if (!Array.isArray(sec.rows) || sec.rows.length === 0) fail(`content/compare.json: section "${sec.id}" must have at least one row`);
  for (const row of sec.rows) {
    const groups = Array.isArray(row.featureGroups) ? row.featureGroups : [];
    for (const gid of groups) {
      if (!featureReg.allGroupIds.has(gid)) {
        fail(`content/compare.json: row "${row.en?.cap || '?'}" references unknown featureGroup "${gid}" (not in src/libs/core/featureRegistry.ts)`);
      }
    }
    const hasPendingGroup = groups.some((gid) => featureReg.previewGroups.has(gid));
    for (const l of ['en', 'da']) {
      const r = row[l];
      if (!r || !String(r.cap || '').trim() || !Array.isArray(r.cells) || r.cells.length !== 5) {
        fail(`content/compare.json: section "${sec.id}" has malformed ${l} row`);
      }
      for (const [lvl, badge, detail] of r.cells) {
        if (!VALID_CMP_LEVELS.has(lvl)) fail(`content/compare.json: invalid rating level "${lvl}" in "${r.cap}"`);
        if (!String(badge || '').trim() || !String(detail || '').trim()) fail(`content/compare.json: empty badge or detail in "${r.cap}" (${l})`);
      }
    }
    // Single-Source-of-Truth Gate: automatically downgrade Desk2D cell to 'exp' while its featureGroup is in Preview,
    // and refuse to build if an 'auto' row mentions a preview-gated command without declaring featureGroups!
    if (hasPendingGroup) {
      if (row.en.cells[0][0] !== 'no') {
        autoGatedCompareRows++;
        row.en.cells[0] = [
          'exp',
          'Preview',
          `${row.en.cells[0][2]} — Opt-in via Settings → Preview (UI in polish)`,
        ];
        row.da.cells[0] = [
          'exp',
          'Eksperimentel',
          `${row.da.cells[0][2]} — Slås til i Settings → Preview (UI under arbejde)`,
        ];
      }
    } else if (row.en.cells[0][0] === 'auto') {
      const deskText = `${row.en.cap} ${row.en.cells[0][2]}`;
      const tokens = deskText.match(/\b[A-Z][A-Z0-9]{2,}\b/g) || [];
      const leaked = tokens.filter((tok) => featureReg.previewCommands.has(tok));
      if (leaked.length > 0) {
        const suggested = [...new Set(leaked.map((tok) => featureReg.commandToGroup.get(tok)).filter(Boolean))];
        fail(
          `content/compare.json: row "${row.en.cap}" rates Desk2D as "auto" but references preview-gated command(s) [${[...new Set(leaked)].join(', ')}] — add "featureGroups": ${JSON.stringify(suggested)} so desk2d.com automatically reflects featureRegistry.ts`,
        );
      }
    }
  }
}
const featureIds = new Set();
const featuredPersonas = new Set();
for (const item of featuresData.items || []) {
  if (!item.id || featureIds.has(item.id)) fail(`content/features.json: missing or duplicate feature id "${item.id}"`);
  featureIds.add(item.id);
  if (item.videoSlug && !videoSlugs.has(item.videoSlug)) {
    fail(`content/features.json: "${item.id}" references unknown videoSlug "${item.videoSlug}"`);
  }
  if (!catIds.has(item.category)) fail(`content/features.json: "${item.id}" references unknown category "${item.category}"`);
  if (!VALID_PERSONAS.has(item.persona)) fail(`content/features.json: "${item.id}" must declare persona in [lt, maker, occasional, studio]`);
  if (!VALID_FEATURE_STATUS.has(item.status)) fail(`content/features.json: "${item.id}" must declare status in [shipped, partial]`);
  if (!SEMVER_RE.test(String(item.since || ''))) fail(`content/features.json: "${item.id}" has invalid semver since="${item.since}"`);
  if (cmpSemver(item.since, config.release.version) > 0) {
    fail(`content/features.json: "${item.id}" has since="${item.since}" newer than site.config.json release.version (${config.release.version})`);
  }
  for (const l of ['en', 'da']) {
    if (!item[l]?.title || !item[l]?.summary || !item[l]?.audience) {
      fail(`content/features.json: "${item.id}" missing required ${l} title/summary/audience`);
    }
  }
  for (const cmd of item.commands || []) {
    if (!commandSet.has(cmd)) fail(`content/features.json: "${item.id}" references unknown command "${cmd}" (not in commands.ts)`);
  }
  const previewCmds = (item.commands || []).filter((cmd) => featureReg.previewCommands.has(cmd));
  const coreCmds = (item.commands || []).filter((cmd) => !featureReg.previewCommands.has(cmd));
  item._previewCommands = previewCmds;
  item._maturity = previewCmds.length === 0 ? 'core' : (coreCmds.length === 0 ? 'preview' : 'mixed');
  if (item.featured) featuredPersonas.add(item.persona);
}
for (const p of VALID_PERSONAS) {
  if (!featuredPersonas.has(p)) fail(`content/features.json: no featured item covers persona "${p}" (all 4 personas must be represented on homepage)`);
}

if (!Array.isArray(releasesData.releases) || releasesData.releases.length === 0) {
  fail('content/releases.json: must contain at least one release');
}
if (releasesData.releases[0].version !== config.release.version) {
  fail(`content/releases.json[0].version (${releasesData.releases[0].version}) does not match site.config.json release.version (${config.release.version})`);
}
if (releasesData.releases[0].date !== config.release.date) {
  fail(`content/releases.json[0].date (${releasesData.releases[0].date}) does not match site.config.json release.date (${config.release.date})`);
}
const seenVersions = new Set();
for (let i = 0; i < releasesData.releases.length; i++) {
  const rel = releasesData.releases[i];
  if (!SEMVER_RE.test(String(rel.version || ''))) fail(`content/releases.json: invalid semver version "${rel.version}"`);
  if (seenVersions.has(rel.version)) fail(`content/releases.json: duplicate version "${rel.version}"`);
  seenVersions.add(rel.version);
  if (i > 0 && cmpSemver(releasesData.releases[i - 1].version, rel.version) <= 0) {
    fail(`content/releases.json: releases must be strictly descending by semver (${releasesData.releases[i - 1].version} -> ${rel.version})`);
  }
  if (!isValidCalendarDate(rel.date)) fail(`content/releases.json (${rel.version}): date must be a valid calendar date YYYY-MM-DD (got "${rel.date}")`);
  if (!VALID_RELEASE_STATUS.has(rel.status)) fail(`content/releases.json (${rel.version}): status must be "pre-release" or "released" (got "${rel.status}")`);
  for (const f of ['headlineEn', 'headlineDa', 'summaryEn', 'summaryDa']) {
    if (!rel[f]) fail(`content/releases.json (${rel.version}): missing required field "${f}"`);
  }
  for (const h of rel.highlights || []) {
    for (const f of ['tagEn', 'tagDa', 'en', 'da']) {
      if (!h[f]) fail(`content/releases.json (${rel.version}): highlight missing required field "${f}"`);
    }
    if (h.featureId && !featureIds.has(h.featureId)) {
      fail(`content/releases.json (${rel.version}): highlight references unknown featureId "${h.featureId}"`);
    }
    for (const cmd of h.commands || []) {
      if (!commandSet.has(cmd)) fail(`content/releases.json (${rel.version}): highlight references unknown command "${cmd}" (not in commands.ts)`);
    }
  }
}

// ---------------------------------------------------------------------------
// Config validation
// ---------------------------------------------------------------------------
const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
for (const key of ['siteUrl', 'release.version', 'release.date', 'release.platform', 'release.license', 'author.name']) {
  if (!get(config, key)) fail(`site.config.json: "${key}" is required`);
}
if (!/^https:\/\/[^/]+$/.test(config.siteUrl)) fail('site.config.json: siteUrl must look like https://example.com (no trailing slash)');
if (!isValidCalendarDate(config.release.date)) fail(`site.config.json: release.date must be a valid calendar date YYYY-MM-DD (got "${config.release.date}")`);
const demoUrl = get(config, 'demo.url') || '';
if (demoUrl && !/^\/[\w-]+\/$/.test(demoUrl)) fail('site.config.json: "demo.url" must be a root-relative folder like /app/ (or empty)');
if (['/assets/', '/media/', '/fonts/', '/da/', ...INTRO_LANGUAGES.map((l) => `/${l.path}/`), '/videos/', '/trades/', '/features/', '/changelog/', '/feedback/', '/cookies/', '/start/', '/go/', '/dl/', '/v/', '/api/'].includes(demoUrl)) {
  fail(`site.config.json: "demo.url" ${demoUrl} is reserved for the site's own routes`);
}
// F-073: the "Open in browser" buttons link to /start/ (functions/start/), which counts the click and sends the visitor on.
// demo.startUrl only applies while the app is published (demo.url); without it there is no start button.
const configuredStartUrl = get(config, 'demo.startUrl') || '';
if (configuredStartUrl && configuredStartUrl !== '/start/') fail('site.config.json: "demo.startUrl" must be "/start/" (functions/start/index.js) or empty');
const startUrl = demoUrl ? configuredStartUrl : '';
// functions/start/index.js always sends visitors to /app/, so /start/ only fits that app address.
if (startUrl && demoUrl !== '/app/') fail(`site.config.json: "demo.startUrl" needs demo.url "/app/" (functions/start/index.js redirects there), got "${demoUrl}"`);
if (demoUrl) config.demo.displayUrl = `${new URL(config.siteUrl).host}${demoUrl.replace(/\/$/, '')}`;

const generatedSource = demoUrl ? `${demoUrl}source/` : '';
if (demoUrl) {
  const rebuild = 'run `npm run build:app` (it writes the complete GPL source offer)';
  const manifestFile = path.join(ROOT, '.app-build', 'build-manifest.json');
  if (!fs.existsSync(manifestFile)) fail(`demo.url is set but .app-build/build-manifest.json is missing — ${rebuild}.`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.dirty !== false) fail(`.app-build was built from uncommitted app files — commit them, then ${rebuild}.`);
  if (manifest.version !== config.release.version) fail(`.app-build was built for Desk2D ${manifest.version}, but site.config.json says ${config.release.version} — ${rebuild}.`);
  const srcRoot = path.join(ROOT, '.app-build', 'source');
  const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const onDisk = fs.existsSync(srcRoot) ? listFiles(srcRoot).map((f) => path.relative(srcRoot, f).split(path.sep).join('/')) : [];
  const listed = Object.keys(manifest.files || {});
  for (const f of manifest.required || []) if (!listed.includes(f)) fail(`.app-build manifest lacks required source file ${f} — ${rebuild}.`);
  for (const f of listed) {
    const file = path.join(srcRoot, f);
    if (!fs.existsSync(file)) fail(`Corresponding source file missing: .app-build/source/${f} — ${rebuild}.`);
    if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== manifest.files[f].sha256) fail(`Corresponding source file changed since the app build: .app-build/source/${f} — ${rebuild}.`);
  }
  const sourcesTxt = fs.existsSync(path.join(srcRoot, 'SOURCES.txt')) ? fs.readFileSync(path.join(srcRoot, 'SOURCES.txt'), 'utf8') : '';
  const declaredSha = (name) => {
    const split = sourcesTxt.match(new RegExp(`SHA-256 of ${path.posix.basename(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: ([0-9a-f]{64})`));
    if (split) return split[1];
    const lines = sourcesTxt.split(/\r?\n/);
    const at = lines.findIndex((l) => l.trim() === name);
    const sha = at < 0 ? null : lines.slice(at + 1).find((l) => /^\s+SHA-256: [0-9a-f]{64}\s*$/.test(l));
    return sha ? sha.trim().slice('SHA-256: '.length) : null;
  };
  const component = (label, re) => {
    const whole = listed.filter((f) => re.test(f));
    const parts = listed.map((f) => f.match(new RegExp(`^(${re.source.slice(1, -1)})\\.part(\\d+)-of-(\\d+)$`))).filter(Boolean);
    const bases = new Set([...whole, ...parts.map((m) => m[1])]);
    if (bases.size !== 1 || (whole.length && parts.length)) fail(`The GPL source offer must contain exactly one ${label} — ${rebuild}.`);
    const [name] = bases;
    let bytes;
    if (whole.length) bytes = fs.readFileSync(path.join(srcRoot, name));
    else {
      const n = Number(parts[0][3]);
      const nums = parts.map((m) => Number(m[2])).sort((a, b) => a - b);
      if (!parts.every((m) => Number(m[3]) === n) || nums.length !== n || nums.some((k, i) => k !== i + 1)) fail(`${label} split parts invalid — ${rebuild}.`);
      bytes = Buffer.concat(nums.map((k) => fs.readFileSync(path.join(srcRoot, `${name}.part${k}-of-${n}`))));
    }
    if (name === 'SOURCES.txt') return bytes;
    const want = declaredSha(name);
    if (!want) fail(`SOURCES.txt states no SHA-256 for ${name} — ${rebuild}.`);
    if (createHash('sha256').update(bytes).digest('hex') !== want) fail(`${name} does not match SHA-256 in SOURCES.txt — ${rebuild}.`);
    return bytes;
  };
  const zipBuf = component(
    `desk2d-${config.release.version}-source.zip`,
    new RegExp(`^desk2d-${config.release.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-source\\.zip$`),
  );
  const zipEntry = (buf, name) => {
    let eocd = buf.length - 22;
    while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    if (eocd < 0) return null;
    let p = buf.readUInt32LE(eocd + 16);
    const count = buf.readUInt16LE(eocd + 10);
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) return null;
      const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
      const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
      const local = buf.readUInt32LE(p + 42);
      if (buf.toString('utf8', p + 46, p + 46 + nameLen) === name) {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + size);
        return method === 8 ? zlib.inflateRawSync(data) : method === 0 ? data : null;
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return null;
  };
  const lf = (b) => b.toString('utf8').replace(/\r\n/g, '\n');
  checkSourceOfferMatchesPublisher = () => {
    for (const f of ['website/build.mjs', 'website/tools/build-app.mjs', 'website/tools/headers.mjs', 'website/tools/app-source-link.js', 'website/_headers', 'vite.config.ts', 'public/sw.js']) {
      const inZip = zipEntry(zipBuf, `desk2d-${config.release.version}/${f}`);
      if (!inZip) fail(`desk2d-${config.release.version}-source.zip does not contain ${f} — ${rebuild}.`);
      if (lf(inZip) !== lf(fs.readFileSync(path.join(REPO, f)))) fail(`${f} differs from the copy in desk2d-${config.release.version}-source.zip — ${rebuild}.`);
    }
  };
  for (const [label, re] of [
    ['SOURCES.txt', /^SOURCES\.txt$/],
    ['@mlightcad/libredwg-web source archive', /^third-party\/mlightcad-libredwg-web-[\d.]+-src\.tar\.gz$/],
    ['GNU LibreDWG source archive', /^third-party\/gnu-libredwg-[\d.]+\.tar\.gz$/],
  ]) component(label, re);
  const extra = onDisk.filter((f) => !listed.includes(f));
  if (extra.length) fail(`Unlisted files in .app-build/source: ${extra.join(', ')} — ${rebuild}.`);
  const appRoot = path.join(ROOT, '.app-build');
  const appListed = Object.keys(manifest.app || {});
  if (!appListed.includes('index.html') || !appListed.includes('sw.js')) fail(`.app-build manifest does not list app files — ${rebuild}.`);
  for (const f of appListed) {
    const file = path.join(appRoot, f);
    if (!fs.existsSync(file)) fail(`App file missing: .app-build/${f} — ${rebuild}.`);
    if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== manifest.app[f].sha256) fail(`App file changed: .app-build/${f} — ${rebuild}.`);
  }
  const appExtra = listFiles(appRoot).map((f) => path.relative(appRoot, f).split(path.sep).join('/')).filter((f) => !f.startsWith('source/') && f !== 'build-manifest.json' && !appListed.includes(f));
  if (appExtra.length) fail(`Unlisted files in .app-build: ${appExtra.join(', ')} — ${rebuild}.`);
  config.demo.sourceUrl = generatedSource;
  config.demo.sourceNote = 'Desk2D plus the bundled LibreDWG/WASM sources, archived from the exact commit the browser edition was built from.';
  config.demo.sourceNoteDa = 'Desk2D plus indbygget LibreDWG/WASM-kildekode, arkiveret fra præcis det samme commit som browser-udgaven er bygget fra.';
}

const validUrl = (v) => {
  if (v.startsWith('/')) return !v.startsWith('//') && !/[\s"'<>\\]/.test(v);
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
};
for (const key of [
  'downloads.primary.url',
  'downloads.primary.sha256Url',
  'downloads.primary.sourceUrl',
  'downloads.installer.url',
  'downloads.installer.sha256Url',
  'downloads.installer.sourceUrl',
  'demo.sourceUrl',
  'links.repository',
  'links.issues',
  'author.profileUrl',
]) {
  const v = get(config, key);
  if (v && !validUrl(v)) fail(`site.config.json: "${key}" must be an https:// URL or /root-relative path (got "${v}")`);
  if (!v) warnings.push(`"${key}" is empty — the page shows a clean fallback state for it.`);
}
const trimStr = (v) => String(v ?? '').trim();
const primaryUrl = trimStr(get(config, 'downloads.primary.url'));
const primaryRedirectPath = trimStr(get(config, 'downloads.primary.redirectPath'));
const primarySha = trimStr(get(config, 'downloads.primary.sha256Url'));
const primarySrc = trimStr(get(config, 'downloads.primary.sourceUrl'));
const primarySize = trimStr(get(config, 'downloads.primary.size'));
const primaryFileName = trimStr(get(config, 'downloads.primary.fileName'));
const installerUrl = trimStr(get(config, 'downloads.installer.url'));
const installerRedirectPath = trimStr(get(config, 'downloads.installer.redirectPath'));
const installerSha = trimStr(get(config, 'downloads.installer.sha256Url'));
const installerSrc = trimStr(get(config, 'downloads.installer.sourceUrl'));
const storeCfg = get(config, 'downloads.microsoftStore') || {};
const storeEnabled = storeCfg.enabled === true;
const storeUrl = trimStr(storeCfg.url);
const storeRedirectPath = trimStr(storeCfg.redirectPath);
const rawContactEmail = get(config, 'author.contactEmail');
const contactEmail = trimStr(rawContactEmail);
const profileUrl = trimStr(get(config, 'author.profileUrl'));
const issuesUrl = trimStr(get(config, 'links.issues'));
const rawPublishedDate = get(config, 'release.publishedDate');
const publishedDate = trimStr(rawPublishedDate);
const verEsc = config.release.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const verBoundaryRe = new RegExp(`(^|[^0-9A-Za-z.])v${verEsc}([^0-9A-Za-z.]|$)`);

if (rawContactEmail && !/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(String(rawContactEmail))) {
  fail(`site.config.json: "author.contactEmail" must be a clean email address without mailto: or surrounding whitespace (got "${rawContactEmail}")`);
}
if (primaryFileName && !verBoundaryRe.test(primaryFileName)) {
  fail(`site.config.json: "downloads.primary.fileName" ("${primaryFileName}") must match release.version ("v${config.release.version}")`);
}
if (rawPublishedDate && !isValidCalendarDate(rawPublishedDate)) {
  fail(`site.config.json: "release.publishedDate" must be a valid calendar date YYYY-MM-DD without padding (got "${rawPublishedDate}")`);
}

const hasPrimaryDl = Boolean(primaryUrl);
const hasDemoUrl = Boolean(trimStr(get(config, 'demo.url')));
const isLiveRelease = hasPrimaryDl || hasDemoUrl;
const hasDirectContact = Boolean(issuesUrl || contactEmail || profileUrl);

if (installerUrl && !hasPrimaryDl) {
  fail('site.config.json: "downloads.installer.url" cannot be set without "downloads.primary.url" (installer is an optional companion to the primary ZIP).');
}
if (typeof storeCfg.enabled !== 'undefined' && typeof storeCfg.enabled !== 'boolean') {
  fail('site.config.json: "downloads.microsoftStore.enabled" must be a boolean.');
}
if (storeUrl && !validUrl(storeUrl)) {
  fail(`site.config.json: "downloads.microsoftStore.url" must be an https:// URL or /root-relative path (got "${storeUrl}")`);
}
if (storeEnabled && !storeUrl) {
  fail('site.config.json: "downloads.microsoftStore.url" is required when "downloads.microsoftStore.enabled" is true.');
}
if (storeEnabled && !hasPrimaryDl) {
  fail('site.config.json: "downloads.microsoftStore.enabled" cannot be true without "downloads.primary.url".');
}
if (hasPrimaryDl && !primaryFileName) {
  fail('site.config.json: "downloads.primary.fileName" is required whenever "downloads.primary.url" is set.');
}
if (hasPrimaryDl && !primarySha) {
  fail('site.config.json: "downloads.primary.sha256Url" is required whenever "downloads.primary.url" is set (Go-Live Gate #1).');
}
if (hasPrimaryDl && !primarySize) {
  fail('site.config.json: "downloads.primary.size" is required whenever "downloads.primary.url" is set (Go-Live Gate #1).');
}
if (hasPrimaryDl && !primarySrc) {
  fail('site.config.json: "downloads.primary.sourceUrl" is required whenever "downloads.primary.url" is set (GPL-3.0-or-later / Go-Live Gate #2).');
}
if (hasPrimaryDl && new Set([primaryUrl, primarySha, primarySrc].map(canonicalResourceUrl)).size !== 3) {
  fail('site.config.json: "downloads.primary.url", "sha256Url", and "sourceUrl" must resolve to three distinct resources.');
}
if (installerUrl && (!installerSha || !installerSrc)) {
  fail('site.config.json: "downloads.installer.sha256Url" and "sourceUrl" are required whenever "downloads.installer.url" is set.');
}
if (installerUrl && new Set([installerUrl, installerSha, installerSrc].map(canonicalResourceUrl)).size !== 3) {
  fail('site.config.json: "downloads.installer.url", "sha256Url", and "sourceUrl" must resolve to three distinct resources.');
}
if (isLiveRelease && !hasDirectContact) {
  fail('site.config.json: at least one direct feedback/contact path (links.issues, author.contactEmail, or author.profileUrl) is required when publishing a live release (Go-Live Gate #2).');
}
if (isLiveRelease && !publishedDate) {
  fail('site.config.json: "release.publishedDate" (YYYY-MM-DD) is required when publishing a live release.');
}
if (isLiveRelease && publishedDate !== releasesData.releases[0].date) {
  fail(`site.config.json: "release.publishedDate" (${publishedDate}) must match releases[0].date (${releasesData.releases[0].date}) when live so changelog and JSON-LD dates never diverge.`);
}
if (!isLiveRelease && publishedDate) {
  fail('site.config.json: "release.publishedDate" must stay empty in pre-release mode.');
}
if (isLiveRelease && releasesData.releases[0].status !== 'released') {
  fail('content/releases.json: releases[0].status must be "released" whenever demo.url or downloads.primary.url is set (no live/pre-release split-brain).');
}
if (!isLiveRelease && releasesData.releases[0].status !== 'pre-release') {
  fail('content/releases.json: releases[0].status must be "pre-release" when neither demo.url nor downloads.primary.url is set.');
}

// Download redirect map for Cloudflare Pages Function (/dl/:target -> pinned GitHub Release URL)
const DL_REDIRECT_RE = /^\/dl\/([a-z0-9-]+)$/;
const downloadRedirectTargets = {};
const registerDlTarget = (slug, url) => {
  if (url && /^https:\/\/[^/\s]+/.test(url)) downloadRedirectTargets[slug] = url;
};
if (hasPrimaryDl) {
  const primarySlug = primaryRedirectPath
    ? (primaryRedirectPath.match(DL_REDIRECT_RE)?.[1] || fail(`site.config.json: "downloads.primary.redirectPath" must match /dl/<slug> (got "${primaryRedirectPath}")`))
    : 'win-setup';
  registerDlTarget(primarySlug, primaryUrl);
  registerDlTarget(`${primarySlug}-sha256`, primarySha);
  registerDlTarget('source', primarySrc);
  const ghReleaseBaseMatch = primaryUrl.match(/^(https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/releases\/download\/v([^/\s]+))\//);
  if (ghReleaseBaseMatch) {
    const [, ghBase, ghVer] = ghReleaseBaseMatch;
    if (ghVer !== config.release.version) {
      fail(`site.config.json: downloads.primary.url tag v${ghVer} does not match release.version ${config.release.version}`);
    }
    registerDlTarget('win-msi', `${ghBase}/Desk2D-v${ghVer}-win-x64.msi`);
    registerDlTarget('macos-dmg', `${ghBase}/Desk2D-v${ghVer}-macos.dmg`);
    registerDlTarget('linux-appimage', `${ghBase}/Desk2D-v${ghVer}-linux-x86_64.AppImage`);
    registerDlTarget('linux-deb', `${ghBase}/Desk2D-v${ghVer}-linux-amd64.deb`);
    registerDlTarget('sha256sums', `${ghBase}/SHA256SUMS.txt`);
  }
} else if (primaryRedirectPath) {
  fail('site.config.json: "downloads.primary.redirectPath" cannot be set without "downloads.primary.url".');
}
if (installerUrl) {
  const installerSlug = installerRedirectPath
    ? (installerRedirectPath.match(DL_REDIRECT_RE)?.[1] || fail(`site.config.json: "downloads.installer.redirectPath" must match /dl/<slug> (got "${installerRedirectPath}")`))
    : 'win-portable';
  if (installerSlug in downloadRedirectTargets && downloadRedirectTargets[installerSlug] !== installerUrl) {
    fail(`site.config.json: duplicate download redirect slug "/dl/${installerSlug}"`);
  }
  registerDlTarget(installerSlug, installerUrl);
  registerDlTarget(`${installerSlug}-sha256`, installerSha);
} else if (installerRedirectPath) {
  fail('site.config.json: "downloads.installer.redirectPath" cannot be set without "downloads.installer.url".');
}
if (hasPrimaryDl && storeUrl) {
  const storeSlug = storeRedirectPath
    ? (storeRedirectPath.match(DL_REDIRECT_RE)?.[1] || fail(`site.config.json: "downloads.microsoftStore.redirectPath" must match /dl/<slug> (got "${storeRedirectPath}")`))
    : 'win-store';
  if (storeSlug in downloadRedirectTargets && downloadRedirectTargets[storeSlug] !== storeUrl) {
    fail(`site.config.json: duplicate download redirect slug "/dl/${storeSlug}"`);
  }
  registerDlTarget(storeSlug, storeUrl);
} else if (storeRedirectPath && !storeUrl) {
  fail('site.config.json: "downloads.microsoftStore.redirectPath" cannot be set without "downloads.microsoftStore.url".');
}
const allowedDlRedirectPaths = new Set(Object.keys(downloadRedirectTargets).map((slug) => `/dl/${slug}`));
// F-073: same-site redirect links answered by Functions: the counted start link and the Bilibili channel link (/zh/).
if (startUrl) allowedDlRedirectPaths.add(startUrl);
allowedDlRedirectPaths.add('/v/bilibili');
const dlTargetsFile = path.join(ROOT, 'functions', 'dl', 'targets.js');
if (fs.existsSync(path.dirname(dlTargetsFile))) {
  const nextTargetsSrc = [
    '// Auto-generated by website/build.mjs from website/site.config.json.',
    '// Do not edit by hand — update website/site.config.json and run `npm --prefix website run build`.',
    `export const DOWNLOAD_TARGETS = Object.freeze(${JSON.stringify(downloadRedirectTargets, null, 2)});`,
    '',
  ].join('\n');
  const curTargetsSrc = fs.existsSync(dlTargetsFile) ? fs.readFileSync(dlTargetsFile, 'utf8') : '';
  if (curTargetsSrc !== nextTargetsSrc) {
    fs.writeFileSync(dlTargetsFile, nextTargetsSrc, 'utf8');
  }
}

// Video tutorial redirect map for Cloudflare Pages Function (/v/:slug -> allowlisted YouTube URL)
const videoTargetsFile = path.join(ROOT, 'functions', 'v', 'targets.js');
if (fs.existsSync(path.dirname(videoTargetsFile))) {
  const channelUrl = String(youtubeData.channel?.url || '').trim();
  if (!/^https:\/\/(www\.)?youtube\.com\/[^\s]+$/.test(channelUrl)) {
    fail(`content/youtube.json: "channel.url" must be a valid https://www.youtube.com/... URL (got "${channelUrl}")`);
  }
  const videoRedirectTargets = { channel: channelUrl };
  for (const v of youtubeData.videos || []) {
    if (v.status !== 'live') continue;
    const slug = String(v.slug || v.id || '')
      .trim()
      .toLowerCase()
      .replace(/^minute-/, '')
      .replace(/-3min$/, '');
    if (!/^[a-z0-9-]+$/.test(slug)) {
      fail(`content/youtube.json: invalid /v/ redirect slug "${slug}" derived from "${v.id}"`);
    }
    if (slug in videoRedirectTargets) {
      fail(`content/youtube.json: duplicate /v/ redirect slug "${slug}"`);
    }
    videoRedirectTargets[slug] = `https://www.youtube.com/watch?v=${v.youtubeId}`;
  }
  const nextVideoTargetsSrc = [
    '// Auto-generated by website/build.mjs from website/content/youtube.json.',
    '// Do not edit by hand — update website/content/youtube.json and run `npm --prefix website run build`.',
    `export const VIDEO_CHANNEL_URL = ${JSON.stringify(channelUrl)};`,
    `export const VIDEO_TARGETS = Object.freeze(${JSON.stringify(videoRedirectTargets, null, 2)});`,
    '',
  ].join('\n');
  const curVideoTargetsSrc = fs.existsSync(videoTargetsFile) ? fs.readFileSync(videoTargetsFile, 'utf8') : '';
  if (curVideoTargetsSrc !== nextVideoTargetsSrc) {
    fs.writeFileSync(videoTargetsFile, nextVideoTargetsSrc, 'utf8');
  }
}

// ---------------------------------------------------------------------------
// Helpers & static asset copy
// ---------------------------------------------------------------------------
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const escapeXml = escapeHtml;
const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 10);

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

const walkFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const minifyCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*([{}:;,>])\s*/g, '$1').replace(/;}/g, '}').trim();

fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
copyDir(path.join(SRC, 'fonts'), path.join(DIST, 'fonts'));

const mediaMap = new Map();
fs.mkdirSync(path.join(DIST, 'media'), { recursive: true });
for (const name of fs.readdirSync(path.join(SRC, 'media'))) {
  const buf = fs.readFileSync(path.join(SRC, 'media', name));
  const ext = path.extname(name);
  const keepStable = name === 'og-card.png' || name === 'og-card-da.png';
  const out = keepStable ? name : `${path.basename(name, ext)}.${hash(buf)}${ext}`;
  fs.writeFileSync(path.join(DIST, 'media', out), buf);
  mediaMap.set(name, out);
}
const hashMedia = (html) =>
  html.replace(/\/media\/([\w.-]+\.(?:webp|png|mp4|pdf|vtt))/g, (m, name) => {
    if (!mediaMap.has(name)) fail(`HTML references missing media file /media/${name}`);
    return `/media/${mediaMap.get(name)}`;
  });

for (const f of ['favicon.svg', 'robots.txt']) fs.copyFileSync(path.join(SRC, f), path.join(DIST, f));

const css = Buffer.from(minifyCss(fs.readFileSync(path.join(SRC, 'assets/styles.css'), 'utf8')));
const js = fs.readFileSync(path.join(SRC, 'assets/main.js'));
const fbJs = fs.readFileSync(path.join(SRC, 'assets/feedback.js'));
const analyticsJs = fs.readFileSync(path.join(SRC, 'assets/analytics.js'));
const cssName = `styles.${hash(css)}.css`;
const jsName = `main.${hash(js)}.js`;
const fbJsName = `feedback.${hash(fbJs)}.js`;
const analyticsJsName = `analytics.${hash(analyticsJs)}.js`;
fs.writeFileSync(path.join(DIST, 'assets', cssName), css);
fs.writeFileSync(path.join(DIST, 'assets', jsName), js);
fs.writeFileSync(path.join(DIST, 'assets', fbJsName), fbJs);
fs.writeFileSync(path.join(DIST, 'assets', analyticsJsName), analyticsJs);

const vars = { ...config, stats, _previewCommands: [...featureReg.previewCommands] };

function writePage(outRel, rawHtml) {
  let html = rawHtml
    .replaceAll('/assets/styles.css', `/assets/${cssName}`)
    .replaceAll('/assets/main.js', `/assets/${jsName}`)
    .replaceAll('/assets/feedback.js', `/assets/${fbJsName}`)
    .replaceAll('/assets/analytics.js', `/assets/${analyticsJsName}`);
  html = hashMedia(html);
  html = html.replace(/<!--(?!\[)[\s\S]*?-->/g, '').replace(/\n\s*\n+/g, '\n');
  if (/\{\{(?!count\}\})/.test(html)) fail(`Unreplaced template token in rendered page ${outRel}`);
  const fullOut = path.join(DIST, outRel);
  fs.mkdirSync(path.dirname(fullOut), { recursive: true });
  fs.writeFileSync(fullOut, html);
}

for (const lang of ['en', 'da']) {
  const prefix = lang === 'da' ? 'da/' : '';
  const t = locales[lang];
  const tabLinks = lang === 'en' ? { cnc: { href: `/${nestingPage.slug}/`, label: nestingPage.homeLink } } : {};
  writePage(`${prefix}index.html`, renderHomePage({ t, lang, config, vars, featuresData, releasesData, videosData, youtubeData, compareData, tabLinks, jsonLdTag: makeJsonLd({ lang, slug: '', t, config, vars, featuresData }) }));
  writePage(`${prefix}videos/index.html`, renderVideosPage({ t, lang, config, vars, youtubeData, jsonLdTag: makeJsonLd({ lang, slug: 'videos', t, config, vars, featuresData }) }));
  writePage(`${prefix}trades/index.html`, renderTradesPage({ t, lang, config, vars, tabLinks, jsonLdTag: makeJsonLd({ lang, slug: 'trades', t, config, vars, featuresData }) }));
  writePage(`${prefix}features/index.html`, renderFeaturesPage({ t, lang, config, vars, featuresData, videosData, jsonLdTag: makeJsonLd({ lang, slug: 'features', t, config, vars, featuresData }) }));
  writePage(`${prefix}changelog/index.html`, renderChangelogPage({ t, lang, config, vars, releasesData, jsonLdTag: makeJsonLd({ lang, slug: 'changelog', t, config, vars, featuresData }) }));
  writePage(`${prefix}feedback/index.html`, renderFeedbackPage({ t, lang, config, vars, jsonLdTag: makeJsonLd({ lang, slug: 'feedback', t, config, vars, featuresData }) }));
  writePage(`${prefix}cookies/index.html`, renderCookiesPage({ t, lang, config, vars, jsonLdTag: makeJsonLd({ lang, slug: 'cookies', t, config, vars, featuresData }) }));
}
for (const intro of INTRO_LANGUAGES) writePage(`${intro.path}/index.html`, renderIntroPage(intro, { config, youtubeData }));
const nestingUrl = `${config.siteUrl}/${nestingPage.slug}/`;
const nestingJsonLd = `<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebPage', '@id': `${nestingUrl}#page`, url: nestingUrl, name: nestingPage.title, description: nestingPage.description, inLanguage: 'en' },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Desk2D', item: `${config.siteUrl}/` },
        { '@type': 'ListItem', position: 2, name: nestingPage.crumb, item: nestingUrl },
      ],
    },
  ],
}).replace(/</g, '\\u003c')}</script>`;
writePage(`${nestingPage.slug}/index.html`, renderNestingPage({ t: locales.en, config, vars, youtubeData, page: nestingPage, jsonLdTag: nestingJsonLd }));
writePage('404.html', fs.readFileSync(path.join(SRC, '404.html'), 'utf8'));

// Multilingual sitemap.xml with hreflang alternates
const routes = ['', 'videos/', 'trades/', 'features/', 'changelog/', 'feedback/', 'cookies/'];
const sitemapEntries = [];
for (const r of routes) {
  const enLoc = `${config.siteUrl}/${r}`;
  const daLoc = `${config.siteUrl}/da/${r}`;
  // Introduction pages exist only for the home route; they are alternates of the home page.
  const introAlternates = r ? '' : INTRO_LANGUAGES.map((l) => `\n    <xhtml:link rel="alternate" hreflang="${escapeXml(l.hreflang)}" href="${escapeXml(`${config.siteUrl}/${l.path}/`)}"/>`).join('');
  for (const loc of [enLoc, daLoc, ...(r ? [] : INTRO_LANGUAGES.map((l) => `${config.siteUrl}/${l.path}/`))]) {
    sitemapEntries.push(`  <url>
    <loc>${escapeXml(loc)}</loc>
    <lastmod>${escapeXml(config.release.date)}</lastmod>
    <xhtml:link rel="alternate" hreflang="en" href="${escapeXml(enLoc)}"/>
    <xhtml:link rel="alternate" hreflang="da" href="${escapeXml(daLoc)}"/>${introAlternates}
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(enLoc)}"/>
  </url>`);
  }
}
// English-only pages: no Danish alternate yet.
sitemapEntries.push(`  <url>
    <loc>${escapeXml(nestingUrl)}</loc>
    <lastmod>${escapeXml(config.release.date)}</lastmod>
    <xhtml:link rel="alternate" hreflang="en" href="${escapeXml(nestingUrl)}"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(nestingUrl)}"/>
  </url>`);
fs.writeFileSync(
  path.join(DIST, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapEntries.join('\n')}\n</urlset>\n`,
);

// Messages to selected app versions (docs/APP_MESSAGES.md). A mistake fails the build; expired ones are left out.
const appMessagesCheck = validateAppMessages(
  JSON.parse(fs.readFileSync(path.join(CONTENT, 'app-messages.json'), 'utf8')),
  earliestMessageDate(),
);
if (appMessagesCheck.problems.length) fail(`content/app-messages.json is invalid:\n  - ${appMessagesCheck.problems.join('\n  - ')}`);
if (appMessagesCheck.expired.length) console.warn(`  app messages past their last day, not published: ${appMessagesCheck.expired.join(', ')}`);
// Public static release manifest (/version.json) for Desk2D in-app update checks (zero cookies, zero tracking)
const latestRelease = releasesData.releases[0];
const siteBase = String(config.siteUrl || 'https://desk2d.com').replace(/\/+$/, '');
const repoBase = String(config.links?.repository || 'https://github.com/owskov/Desk2D').replace(/\/+$/, '');
const versionManifest = {
  schemaVersion: 1,
  version: latestRelease.version,
  date: latestRelease.date,
  status: latestRelease.status,
  headlineEn: latestRelease.headlineEn,
  headlineDa: latestRelease.headlineDa,
  summaryEn: latestRelease.summaryEn,
  summaryDa: latestRelease.summaryDa,
  changelogUrl: `${siteBase}/changelog/`,
  changelogUrlDa: `${siteBase}/da/changelog/`,
  highlights: (latestRelease.highlights || []).map((h) => ({
    tagEn: h.tagEn,
    tagDa: h.tagDa,
    en: h.en,
    da: h.da,
  })),
  downloads: {
    ...(storeEnabled && downloadRedirectTargets['win-store'] ? { windowsStore: `${siteBase}/dl/win-store` } : {}),
    ...(downloadRedirectTargets['win-setup'] ? { windowsSetup: `${siteBase}/dl/win-setup` } : {}),
    ...(downloadRedirectTargets['win-portable'] ? { windowsPortable: `${siteBase}/dl/win-portable` } : {}),
    ...(downloadRedirectTargets['win-msi'] ? { windowsMsi: `${siteBase}/dl/win-msi` } : {}),
    ...(downloadRedirectTargets['macos-dmg'] ? { macosDmg: `${siteBase}/dl/macos-dmg` } : {}),
    ...(downloadRedirectTargets['linux-appimage'] ? { linuxAppImage: `${siteBase}/dl/linux-appimage` } : {}),
    ...(downloadRedirectTargets['linux-deb'] ? { linuxDeb: `${siteBase}/dl/linux-deb` } : {}),
    releasesPage: `${repoBase}/releases/tag/v${latestRelease.version}`,
  },
  // Read by Desk2D releases after 1.0.0-beta.38 (src/libs/core/appMessages.ts); older versions ignore the field.
  messages: appMessagesCheck.messages,
};
fs.writeFileSync(path.join(DIST, 'version.json'), `${JSON.stringify(versionManifest, null, 2)}\n`);

// _headers
const APP_PREFIX = '/app/';
const headersFor = (text, url) => {
  if (url === APP_PREFIX) return text;
  const out = [];
  let dropping = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('/')) {
      const isApp = line.startsWith(APP_PREFIX);
      dropping = isApp && !url;
      if (!dropping) out.push(isApp ? url + line.slice(APP_PREFIX.length) : line);
    } else if (/^\s+\S/.test(line)) {
      if (!dropping) out.push(line);
    } else {
      dropping = false;
      out.push(line);
    }
  }
  return out.join('\n');
};
const publishedHeaders = headersFor(fs.readFileSync(path.join(ROOT, '_headers'), 'utf8'), demoUrl);
fs.writeFileSync(path.join(DIST, '_headers'), publishedHeaders);

// Optional /app/ publishing (identical strict GPL & CSP handling)
const APP_BUILD = path.join(ROOT, '.app-build');
const appDir = demoUrl ? path.join(DIST, demoUrl.replace(/^\/|\/$/g, '')) : null;
if (appDir) {
  if (!fs.existsSync(path.join(APP_BUILD, 'index.html'))) {
    fail('demo.url is set but website/.app-build is missing — run `npm run build:app` first.');
  }
  copyDir(APP_BUILD, appDir);
  fs.rmSync(path.join(appDir, 'build-manifest.json'), { force: true });
  const appCsp = effectiveHeaders(parseHeaders(publishedHeaders), demoUrl).get('content-security-policy');
  if (!appCsp) fail(`_headers: no Content-Security-Policy for ${demoUrl}`);
  const metaCsp = appCsp.split(';').map((d) => d.trim()).filter((d) => d && !/^(frame-ancestors|report-uri|report-to|sandbox)\b/.test(d)).join('; ');
  const appIndex = path.join(appDir, 'index.html');
  const appHtml = fs.readFileSync(appIndex, 'utf8');
  if (!/<meta charset="UTF-8"\s*\/?>/i.test(appHtml)) fail('app index.html: <meta charset> not found');
  if (!/<\/body>/i.test(appHtml)) fail('app index.html: </body> not found');
  const linkJs = fs.readFileSync(path.join(ROOT, 'tools', 'app-source-link.js'));
  const linkAsset = `assets/desk2d-source-link.${hash(linkJs)}.js`;
  fs.mkdirSync(path.join(appDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(appDir, linkAsset), linkJs);
  fs.writeFileSync(path.join(appDir, 'desk2d-source-link.js'), linkJs);
  fs.writeFileSync(
    appIndex,
    appHtml
      .replace(/(<meta charset="UTF-8"\s*\/?>)/i, `$1\n    <meta http-equiv="Content-Security-Policy" content="${escapeHtml(metaCsp)}" />\n    <link rel="license" href="source/" />`)
      .replace(/<\/body>/i, `    <script src="./${linkAsset}" defer></script>\n  </body>`),
  );
  const swFile = path.join(appDir, 'sw.js');
  let swSrc = fs.readFileSync(swFile, 'utf8');
  const shellHeaders = "headers: { 'content-type': htmlRes.headers.get('content-type') || 'text/html; charset=utf-8' },";
  const nativeSecLoop = "'cross-origin-opener-policy',";
  if (swSrc.split(shellHeaders).length === 2) {
    swSrc = swSrc.replace(
      shellHeaders,
      "headers: Object.fromEntries([['content-type', htmlRes.headers.get('content-type') || 'text/html; charset=utf-8'], ...['content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy'].map((k) => [k, htmlRes.headers.get(k)]).filter(([, v]) => v)]), // desk2d.com build: keep security headers",
    );
  } else if (swSrc.includes('cleanHeaders') && swSrc.includes("'content-security-policy'") && swSrc.includes(nativeSecLoop)) {
    if (!swSrc.includes("'cross-origin-resource-policy'")) {
      swSrc = swSrc.replace(nativeSecLoop, `${nativeSecLoop}\n    'cross-origin-resource-policy',`);
    }
  } else {
    fail('app sw.js: app-shell response headers not found');
  }
  const stamped = swSrc.match(/const RAW_BUILD_ASSETS = (\[[^\]]*\]);/);
  if (!stamped) fail('app sw.js: RAW_BUILD_ASSETS not found');
  swSrc = swSrc.replace(stamped[0], `const RAW_BUILD_ASSETS = ${JSON.stringify([...JSON.parse(stamped[1]), `./${linkAsset}`])};`);
  const swVersion = swSrc.match(/const CACHE_VERSION = '([^']+)';/);
  if (!swVersion) fail('app sw.js: CACHE_VERSION not found');
  const shellHash = createHash('sha256').update(fs.readFileSync(appIndex)).update(swSrc).digest('hex').slice(0, 12);
  fs.writeFileSync(swFile, swSrc.replace(swVersion[0], `const CACHE_VERSION = '${swVersion[1]}-site-${shellHash}';`));
  const srcFiles = walkFiles(path.join(appDir, 'source')).map((f) => path.relative(path.join(appDir, 'source'), f).replace(/\\/g, '/')).filter((f) => f !== 'index.html').sort();
  const mib = (f) => `${(fs.statSync(path.join(appDir, 'source', f)).size / 1048576).toFixed(1)} MiB`;
  const list = srcFiles.map((f) => `<li><a href="${escapeHtml(f)}" download>${escapeHtml(f)}</a> <span class="mono">${f.endsWith('.txt') ? 'checksums &amp; instructions' : mib(f)}</span></li>`).join('\n          ');
  fs.writeFileSync(
    path.join(appDir, 'source', 'index.html'),
    `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>Desk2D ${escapeHtml(config.release.version)} — corresponding source</title>\n  <meta name="robots" content="noindex">\n  <link rel="icon" href="/favicon.svg" type="image/svg+xml">\n  <link rel="stylesheet" href="/assets/${cssName}">\n</head>\n<body>\n  <main class="wrap srcpage">\n    <p class="sheet mono"><span>GPL</span> Corresponding source</p>\n    <h1>Desk2D ${escapeHtml(config.release.version)} — complete source of the online app</h1>\n    <p>Desk2D is free software under the GNU General Public License v3.0 or later. These archives are the complete corresponding source of the app published at <a href="${escapeHtml(demoUrl)}">${escapeHtml(demoUrl)}</a>.</p>\n    <ul class="srcpage__list">\n          ${list}\n    </ul>\n    <p><a href="/">← desk2d.com</a></p>\n  </main>\n</body>\n</html>\n`,
  );
}

// ---------------------------------------------------------------------------
// Strict Privacy & Security Audit
// ---------------------------------------------------------------------------
const COOKIE_ACCESS = /document\s*(?:\.\s*cookie\b|\[\s*(['"`])cookie\1\s*\])/;
const STORAGE_AND_NETWORK_APIS = /\b(cookie|cookieStore|localStorage|sessionStorage|indexedDB|caches|serviceWorker|sendBeacon|XMLHttpRequest|fetch|WebSocket|WebTransport|EventSource|importScripts|Worker|SharedWorker|RTCPeerConnection|BroadcastChannel|openDatabase|getDirectory|createSyncAccessHandle|requestFileSystem|webkitRequestFileSystem)\b/g;

const problems = [];
const allFiles = walkFiles(DIST);
const rel = (f) => path.relative(DIST, f).replace(/\\/g, '/');
const isApp = (f) => appDir && path.resolve(f).startsWith(path.resolve(appDir) + path.sep) && path.resolve(f) !== path.resolve(appDir, 'source', 'index.html');
const files = allFiles.filter((f) => !isApp(f));
const appFiles = allFiles.filter(isApp);

for (const file of appFiles) {
  const name = rel(file);
  if (name.endsWith('.html')) {
    const html = fs.readFileSync(file, 'utf8');
    for (const m of html.matchAll(/\b(src|href)\s*=\s*["']([^"']*)["']/g)) {
      if (/^(https?:)?\/\//i.test(m[2])) problems.push(`${name}: ${m[1]}="${m[2]}" points off-site`);
    }
  }
  if (name.endsWith('.js') || name.endsWith('.html') || name.endsWith('.css')) {
    const text = fs.readFileSync(file, 'utf8');
    if (COOKIE_ACCESS.test(text)) problems.push(`${name}: uses document.cookie`);
    if (/\bcookieStore\b/.test(text)) problems.push(`${name}: uses cookieStore (the Cookie Store API)`);
    if (text.includes('free2dcad_ai_settings_v1')) problems.push(`${name}: contains the AI assistant (online app must be the clean v1 build)`);
    for (const m of text.matchAll(/["'`]((?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})[^\s"'`<>]*)/gi)) {
      const fullUrl = m[1];
      const host = m[2];
      // Static ISO/PDF-A XMP & SVG metadata XML namespace URIs (never fetched; identical in nature to xmlns="http://www.w3.org/2000/svg")
      const isStaticXmlNamespace =
        /^http:\/\/(purl\.org\/dc\/elements\/1\.1\/|ns\.adobe\.com\/(xap\/1\.0|pdf\/1\.3)\/)$/i.test(fullUrl) ||
        fullUrl === 'https://desk2d.com/ns/properties';
      // First-party opt-in feedback endpoint used by packaged Tauri desktop builds (never called on web /app/ or in the background)
      const isFirstPartyFeedbackEndpoint = fullUrl === 'https://desk2d.com/api/feedback';
      // First-party anonymous, ID-free daily usage counter (Model 2A, opt-out in Settings) & opt-in update statistics endpoint
      const isFirstPartyUpdateTelemetryEndpoint = fullUrl === 'https://desk2d.com/api/track';
      // First-party user-clicked Help Center video tutorial redirect links (never fetched or embedded by /app/)
      const isFirstPartyHelpVideoLink = /^https:\/\/desk2d\.com\/v(?:\/[a-z0-9-]+)?$/i.test(fullUrl);
      // First-party release manifest (Tauri desktop) & user-clicked changelog/download/Store links for the in-app updater
      const isFirstPartyUpdaterUrl =
        fullUrl === 'https://desk2d.com/version.json' ||
        fullUrl === 'https://desk2d.com/changelog/' ||
        fullUrl === 'https://desk2d.com/da/changelog/' ||
        fullUrl === 'https://desk2d.com/#download' ||
        fullUrl === 'https://desk2d.com/da/#download' ||
        fullUrl === 'https://desk2d.com/dl/win-setup' ||
        fullUrl === 'https://desk2d.com/dl/macos-dmg' ||
        fullUrl === 'https://desk2d.com/dl/linux-appimage' ||
        fullUrl === 'https://apps.microsoft.com/detail/9PDX50LBDZB5';
      if (
        !/^(www\.w3\.org|react\.dev)$/i.test(host) &&
        !isStaticXmlNamespace &&
        !isFirstPartyFeedbackEndpoint &&
        !isFirstPartyUpdateTelemetryEndpoint &&
        !isFirstPartyHelpVideoLink &&
        !isFirstPartyUpdaterUrl
      ) {
        problems.push(`${name}: references ${host}`);
      }
    }
  }
}

const offSite = (v) => /(^|[\s,])(https?:|wss?:|ftp:)?\/\//i.test(v.trim());
const published = new Set(allFiles.flatMap((f) => {
  const u = `/${rel(f)}`;
  return u.endsWith('/index.html') ? [u, u.slice(0, -'index.html'.length)] : [u];
}));
const checkLocal = (where, ref, base) => {
  const v = ref.trim();
  if (!v || v.startsWith('#') || /^(data|blob|mailto|tel|javascript):/i.test(v) || offSite(v)) return;
  const u = new URL(v, `https://site.invalid${base}`);
  if (u.search) problems.push(`${where}: "${v}" requests our own domain with a query string`);
  else if (!published.has(decodeURI(u.pathname))) problems.push(`${where}: "${v}" is not a published file`);
};
const urlOf = (f) => `/${rel(f)}`;

for (const file of files.filter((f) => f.endsWith('.html'))) {
  const html = fs.readFileSync(file, 'utf8');
  for (const m of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const tag = m[1].toLowerCase();
    const attrs = [...m[2].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)].map((a) => [a[1].toLowerCase(), a[2] ?? a[3] ?? a[4] ?? '']);
    const attr = (n) => attrs.find(([k]) => k === n)?.[1];
    if (attrs.some(([k]) => k === 'ping')) problems.push(`${rel(file)}: <${tag} ping> would send tracking requests`);
    if (attrs.some(([k]) => /^on/.test(k))) problems.push(`${rel(file)}: inline event handler on <${tag}> would violate the CSP`);
    if (tag === 'meta' && /refresh/i.test(attr('http-equiv') || '')) problems.push(`${rel(file)}: <meta http-equiv="refresh"> is not allowed`);
    for (const [k, v] of attrs) {
      if (tag === 'a' && k === 'href') {
        // Only a user-activated link to the configured Store product. No extra parameters.
        if (storeEnabled && /^[A-Z0-9]{12}$/.test(storeCfg.storeId) && v === `ms-windows-store://pdp/?ProductId=${storeCfg.storeId}`) continue;
        if (!offSite(v) && !allowedDlRedirectPaths.has(v.trim())) checkLocal(`${rel(file)}: <a href>`, v, urlOf(file));
        continue;
      }
      if (tag === 'meta') continue;
      if (tag === 'link' && k === 'href' && /^(canonical|alternate)$/i.test(attr('rel') || '')) continue;
      if (/^(src|srcset|imagesrcset|href|poster|data|action|formaction|background|cite|manifest|xlink:href|data-[\w-]+)$/.test(k) && offSite(v)) {
        problems.push(`${rel(file)}: <${tag} ${k}="${v}"> points off-site`);
      } else if (/^(src|poster|data|action|formaction|background|manifest|xlink:href)$/.test(k) || (tag === 'link' && k === 'href') || /^data-(full|poster|poster-sm|src)$/.test(k) || (/^data-/.test(k) && /^[./]/.test(v))) {
        if (k === 'data-track-endpoint' && v === '/api/track') continue;
        if (/^data-/.test(k) && allowedDlRedirectPaths.has(v.trim())) continue;
        checkLocal(`${rel(file)}: <${tag} ${k}>`, v, urlOf(file));
      } else if (/^(srcset|imagesrcset)$/.test(k)) {
        for (const part of v.split(',')) checkLocal(`${rel(file)}: <${tag} ${k}>`, part.trim().split(/\s+/)[0], urlOf(file));
      }
    }
  }
  if (/<iframe|<embed|<object/i.test(html)) problems.push(`${rel(file)}: embeds (iframe/embed/object) are not allowed`);
  const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>/g)];
  if (inlineScripts.length) problems.push(`${rel(file)}: inline <script> would violate the CSP`);
  if (/\sstyle="/.test(html)) problems.push(`${rel(file)}: inline style="" attributes would violate the CSP`);
}
for (const file of files.filter((f) => f.endsWith('.css'))) {
  const text = fs.readFileSync(file, 'utf8');
  if (/@import/i.test(text)) problems.push(`${rel(file)}: @import is not allowed`);
  for (const m of text.matchAll(/url\(\s*["']?([^"')]+)/g)) {
    if (/^(https?:)?\/\//i.test(m[1])) problems.push(`${rel(file)}: url(${m[1]}) points off-site`);
    else checkLocal(`${rel(file)}: url()`, m[1], urlOf(file));
  }
}
for (const file of files.filter((f) => f.endsWith('.js'))) {
  const name = rel(file);
  const isFeedbackScript = name === `assets/${fbJsName}`;
  const isAnalyticsScript = name === `assets/${analyticsJsName}`;
  const text = fs.readFileSync(file, 'utf8');
  const apis = new Set(Array.from(text.matchAll(STORAGE_AND_NETWORK_APIS), (m) => m[1]));
  if (isFeedbackScript) apis.delete('fetch'); // feedback.js may POST to same-origin /api/feedback only
  if (isAnalyticsScript) {
    // analytics.js manages consent cookies (d2d_consent, d2d_sid) and sends consent-gated beacons to /api/track
    apis.delete('cookie');
    apis.delete('sendBeacon');
    apis.delete('fetch');
  }
  for (const api of apis) problems.push(`${name}: uses ${api}`);
  if (!isAnalyticsScript && COOKIE_ACCESS.test(text)) problems.push(`${name}: uses document.cookie`);
  for (const m of text.matchAll(/(["'`])(\/(?!\/)[^"'`\s]*)\1/g)) {
    if (isFeedbackScript && m[2] === '/api/feedback') continue;
    if (isAnalyticsScript && m[2] === '/api/track') continue;
    checkLocal(`${name}: string`, m[2], urlOf(file));
  }
  const urlCheckSrc = isAnalyticsScript
    ? text.replaceAll('https://static.cloudflareinsights.com/beacon.min.js', '')
    : text;
  if (/(https?:|wss?:)?\/\/[a-z0-9-]+\.[a-z]/i.test(urlCheckSrc.replace(/^\s*\/\/.*$/gm, ''))) problems.push(`${name}: contains an absolute URL`);
}

const headers = fs.readFileSync(path.join(DIST, '_headers'), 'utf8');
const headerRules = parseHeaders(headers);
const policyOf = (p) => {
  const value = effectiveHeaders(headerRules, p).get('content-security-policy') || '';
  if (!value) problems.push(`_headers: ${p} gets no Content-Security-Policy`);
  if (value.includes(',')) problems.push(`_headers: ${p} would receive several joined CSP headers — detach with "! Content-Security-Policy"`);
  const { directives, duplicates } = parseCsp(value);
  for (const d of duplicates) problems.push(`_headers: ${p} CSP repeats "${d}"`);
  return directives;
};
const exact = (directives, expected, p) => {
  for (const [k, v] of Object.entries(expected)) {
    const got = (directives.get(k) || []).join(' ');
    if (got !== v) problems.push(`_headers: ${p} must get "${k} ${v}" (gets "${got || 'nothing'}")`);
  }
};
const allowed = (directives, allow, p) => {
  for (const [k, sources] of directives) {
    if (k === 'upgrade-insecure-requests') continue;
    if (!(k in allow)) { problems.push(`_headers: ${p} has unexpected directive "${k}"`); continue; }
    for (const src of sources) if (!allow[k].includes(src)) problems.push(`_headers: ${p} allows "${src}" in ${k}`);
  }
};
const SITE = {
  'default-src': "'none'", 'script-src': "'self'", 'style-src': "'self'", 'img-src': "'self'", 'media-src': "'self'", 'font-src': "'self'",
  'connect-src': "'self'", 'manifest-src': "'none'", 'frame-src': "'none'", 'worker-src': "'none'", 'object-src': "'none'",
  'base-uri': "'none'", 'form-action': "'none'", 'frame-ancestors': "'none'",
};
const strictPaths = ['/', '/index.html', '/da/', ...INTRO_LANGUAGES.map((l) => `/${l.path}/`), '/videos/', '/da/videos/', '/trades/', '/da/trades/', '/features/', '/da/features/', '/changelog/', '/da/changelog/', '/cookies/', '/da/cookies/', '/nesting/', '/version.json', '/404.html', '/no-such-page', '/assets/x.js', '/media/x.webp', '/fonts/x.woff2'];
if (demoUrl) strictPaths.push(`${demoUrl}no-such-page`, `${demoUrl}assets/x.js`, `${demoUrl}wasm/x.wasm`, `${demoUrl}source/`, `${demoUrl}source/index.html`);
for (const p of strictPaths) {
  const d = policyOf(p);
  exact(d, SITE, p);
  allowed(d, Object.fromEntries(Object.entries(SITE).map(([k, v]) => [k, [v]])), p);
}
if (demoUrl) {
  const S = ["'self'"], N = ["'none'"];
  const macroBootstrap = fs.readFileSync(path.join(REPO, 'src/libs/scripting/jsMacroFrame.js'), 'utf8').replace(/\r\n?/g, '\n');
  const macroFrameHash = `'sha256-${createHash('sha256').update(macroBootstrap).digest('base64')}'`;
  const APP_ALLOW = {
    'default-src': S, 'script-src': [...S, "'wasm-unsafe-eval'"], 'style-src': [...S, "'unsafe-inline'"],
    'img-src': [...S, 'data:', 'blob:'], 'font-src': [...S, 'data:'], 'connect-src': [...S, 'data:', 'blob:'], 'media-src': [...S, 'blob:'],
    'worker-src': [...S, 'blob:'], 'frame-src': [...S, 'blob:'], 'manifest-src': S, 'object-src': N, 'base-uri': S, 'form-action': N, 'frame-ancestors': N,
  };
  for (const p of [demoUrl, `${demoUrl}index.html`, `${demoUrl}sw.js`]) {
    const d = policyOf(p);
    const isDocument = p !== `${demoUrl}sw.js`;
    allowed(d, isDocument ? { ...APP_ALLOW, 'script-src': [...APP_ALLOW['script-src'], macroFrameHash] } : APP_ALLOW, p);
    if (isDocument && !d.get('script-src')?.includes(macroFrameHash)) problems.push(`_headers: ${p} is missing the JSRUN bootstrap hash`);
    for (const k of ['default-src', 'script-src', 'object-src', 'base-uri']) if (!d.has(k)) problems.push(`_headers: ${p} app CSP must set ${k}`);
    if (p !== `${demoUrl}sw.js`) exact(d, { 'frame-ancestors': "'none'", 'form-action': "'none'", 'object-src': "'none'" }, p);
  }
  const swHeaders = effectiveHeaders(headerRules, `${demoUrl}sw.js`);
  const swCache = (swHeaders.get('cache-control') || '').toLowerCase();
  for (const directive of ['no-cache', 'no-store', 'must-revalidate']) {
    if (!swCache.includes(directive)) {
      problems.push(`_headers: ${demoUrl}sw.js Cache-Control must include "${directive}" (gets "${swCache || 'nothing'}") so Cloudflare/browsers never serve a stale service worker`);
    }
  }
  const swCdnCache = (swHeaders.get('cdn-cache-control') || '').toLowerCase();
  if (!swCdnCache.includes('no-store')) {
    problems.push(`_headers: ${demoUrl}sw.js CDN-Cache-Control must include "no-store" (gets "${swCdnCache || 'nothing'}")`);
  }
}
const FEEDBACK_SITE = {
  'default-src': "'none'", 'script-src': "'self'", 'style-src': "'self'", 'img-src': "'self' blob:", 'media-src': "'none'", 'font-src': "'self'",
  'connect-src': "'self'", 'manifest-src': "'none'", 'frame-src': "'none'", 'worker-src': "'none'", 'object-src': "'none'",
  'base-uri': "'none'", 'form-action': "'self'", 'frame-ancestors': "'none'",
};
const feedbackCspPaths = ['/feedback/', '/feedback/index.html', '/da/feedback/', '/da/feedback/index.html'];
const feedbackAllow = Object.fromEntries(Object.entries(FEEDBACK_SITE).map(([k, v]) => [k, v.split(' ')]));
for (const p of feedbackCspPaths) {
  const d = policyOf(p);
  exact(d, FEEDBACK_SITE, p);
  allowed(d, feedbackAllow, p);
}
const appCspPaths = demoUrl ? [demoUrl, `${demoUrl}index.html`, `${demoUrl}sw.js`] : [];
for (const rule of headerRules) {
  if (rule.headers.some(([k]) => k === 'content-security-policy') && rule.pattern !== '/*' && !appCspPaths.includes(rule.pattern) && !feedbackCspPaths.includes(rule.pattern)) {
    problems.push(`_headers: rule "${rule.pattern}" changes the Content-Security-Policy`);
  }
}
const siteAllow = Object.fromEntries(Object.entries(SITE).map(([k, v]) => [k, [v]]));
for (const f of allFiles) {
  const url = `/${rel(f)}`;
  for (const p of url.endsWith('/index.html') ? [url, url.slice(0, -'index.html'.length)] : [url]) {
    if (appCspPaths.includes(p) || feedbackCspPaths.includes(p)) continue;
    const d = policyOf(p);
    exact(d, SITE, p);
    allowed(d, siteAllow, p);
  }
}
if (/Set-Cookie/i.test(headers)) problems.push('_headers: must not set cookies');
const verHeaders = effectiveHeaders(headerRules, '/version.json');
const verCache = (verHeaders.get('cache-control') || '').toLowerCase();
for (const directive of ['no-cache', 'no-store', 'must-revalidate']) {
  if (!verCache.includes(directive)) {
    problems.push(`_headers: /version.json Cache-Control must include "${directive}" (gets "${verCache || 'nothing'}")`);
  }
}
const verCdnCache = (verHeaders.get('cdn-cache-control') || '').toLowerCase();
if (!verCdnCache.includes('no-store')) {
  problems.push(`_headers: /version.json CDN-Cache-Control must include "no-store" (gets "${verCdnCache || 'nothing'}")`);
}
if ((verHeaders.get('access-control-allow-origin') || '').trim() !== '*') {
  problems.push('_headers: /version.json must allow CORS (Access-Control-Allow-Origin: *) for Tauri desktop update checks');
}
for (const f of allFiles) if (fs.statSync(f).size > 25 * 1024 * 1024) problems.push(`${rel(f)} exceeds Cloudflare Pages 25 MiB limit`);

// Cookie-free site counting (F-073, lib/site-count.js): which paths run Functions, the /start/ fallback, the
// header safety net for the middleware, and the privacy texts that must match the counting.
{
  const pages = countedPages(DIST, demoUrl || '/app/');
  const routes = routesJson(pages);
  problems.push(...routeProblems(ROOT, routes));
  fs.writeFileSync(path.join(DIST, '_routes.json'), `${JSON.stringify(routes, null, 2)}\n`);
  const redirects = redirectsText(startUrl, demoUrl);
  if (redirects) fs.writeFileSync(path.join(DIST, '_redirects'), redirects);
  if (startUrl && !fs.existsSync(path.join(ROOT, 'functions', 'start', 'index.js'))) problems.push(`demo.startUrl ${startUrl} has no functions/start/index.js`);
  fs.writeFileSync(path.join(ROOT, 'lib', 'page-headers.js'), pageHeadersModule(headerRules, pages));
  const textPages = TEXT_PAGES(INTRO_LANGUAGES.map((l) => l.path));
  const texts = Object.fromEntries(textPages.map((p) => [p, fs.readFileSync(path.join(DIST, ...p.split('/').filter(Boolean), 'index.html'), 'utf8')]));
  problems.push(...textProblems(texts, countingActive(ROOT)));
  console.log(`✔ Cookie-free counting: Functions run for ${routes.include.length} paths (${pages.length} pages), privacy texts checked on ${textPages.length} pages`);
}

if (problems.length) fail(`Privacy audit failed:\n  - ${problems.join('\n  - ')}`);
checkSourceOfferMatchesPublisher();

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
const total = files.reduce((s, f) => s + fs.statSync(f).size, 0);
console.log(`✔ Derived clean catalog stats from validated release matrix: ${stats.commands} commands (${stats.coreCommands} core, ${stats.previewCommands} preview), ${stats.aliases} aliases`);
console.log(`✔ Synced featureRegistry.ts (${featureReg.graduatedGroups.size} graduated, ${featureReg.previewGroups.size} preview groups; ${autoGatedCompareRows} compare rows, ${autoGatedTabs}/${locales.en.s2.tabs.length} trade tabs, ${autoGatedWishes}/${locales.en.s3.wishes.length} wishes, ${autoGatedVideos}/${(videosData.videos || []).length} videos auto-marked Preview/Experimental)`);
if (appFiles.length) console.log(`✔ Online app published at ${demoUrl} (${appFiles.length} files)`);
console.log(`✔ Built ${files.length} site files (${INTRO_LANGUAGES.map((l) => `${l.path.toUpperCase()}: /${l.path}/`).join(' · ')} · EN + DA: home, /videos/, /trades/, /features/, /changelog/, /feedback/, /cookies/ · EN: /nesting/) into website/dist (${kb(total)} total)`);
console.log('✔ Security & consent audit passed: strict same-origin CSP, no third-party requests, no inline scripts/styles, consent-gated analytics');
for (const w of warnings) console.log(`! ${w}`);

fs.renameSync(DIST, FINAL);
