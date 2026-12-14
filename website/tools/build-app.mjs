#!/usr/bin/env node
// Builds the clean Desk2D v1 web app (no AI) from the repository root into website/.app-build,
// so build.mjs can publish it unchanged at /app/ ("Try it online"), together with its complete
// GPL-3.0 corresponding source:
//   - desk2d-<version>-source.zip      git archive of the exact commit the app is built from, plus the current
//                                      website/ folder (whose build.mjs publishes the app) if it has uncommitted changes
//   - third-party/…                    pinned upstream sources of the bundled GPL components
//                                      (@mlightcad/libredwg-web wrapper + GNU LibreDWG, compiled to WASM)
//   - SOURCES.txt                      what is where, with SHA-256 checksums
//   node tools/build-app.mjs        (run from website/; Node 18+, network access on first run)
// Set DESK2D_ALLOW_DIRTY=1 only for local experiments: by default the build refuses to run when
// app inputs outside website/ differ from HEAD, because the source ZIP would then not match.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireBuildLock } from './build-lock.mjs';

const WEBSITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(WEBSITE, '..');
const OUT = path.join(WEBSITE, '.app-build');
// One build at a time; the site output depends on this build, so invalidate it first (a failed app build
// never leaves an old dist/).
process.on('exit', await acquireBuildLock(WEBSITE));
for (const d of ['dist', '.dist-staging']) fs.rmSync(path.join(WEBSITE, d), { recursive: true, force: true });
const CACHE = path.join(WEBSITE, '.cache', 'third-party');
const fail = (msg) => {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
};
const run = (cmd, args) => {
  // shell: true resolves npm/npx(.cmd) on Windows; quote arguments that contain spaces
  const quoted = args.map((a) => (/\s/.test(a) ? `"${a}"` : a));
  const r = spawnSync([cmd, ...quoted].join(' '), {
    cwd: REPO,
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, VITE_ENABLE_AI: 'false', VITE_ENABLE_MCP: 'false', VITE_TEST_HOOKS: 'false' },
  });
  if (r.status !== 0) fail(`${cmd} ${args.join(' ')} failed (exit ${r.status})`);
};
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// 1) The app must be built from exactly the commit that is archived as its source
const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude)website'], { cwd: REPO, encoding: 'utf8' });
if (dirty.status !== 0) fail('git is required to build the online app (its source ZIP is a git archive)');
// New untracked files count too: Vite would bundle them, but the git archive would not contain them.
const isDirty = Boolean(dirty.stdout.trim());
if (isDirty && process.env.DESK2D_ALLOW_DIRTY !== '1') {
  fail(`App files differ from HEAD — commit them first, so the published source matches the app:\n${dirty.stdout}`);
}
// DESK2D_ALLOW_DIRTY=1 is for local experiments only: the manifest records it and build.mjs refuses to publish it.
if (isDirty) console.warn('! Built from a dirty tree (DESK2D_ALLOW_DIRTY=1) — website/build.mjs will refuse to publish this app.');
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();

// 2) Build the app
// The source offer tells recipients to rebuild with `npm ci` from the archived package-lock.json, so the
// published app must be built from exactly that dependency tree: install it, or verify an existing install.
const installedLock = path.join(REPO, 'node_modules', '.package-lock.json');
if (!fs.existsSync(installedLock)) run('npm', ['ci', '--no-audit', '--no-fund']);
{
  const want = JSON.parse(fs.readFileSync(path.join(REPO, 'package-lock.json'), 'utf8')).packages || {};
  const have = JSON.parse(fs.readFileSync(installedLock, 'utf8')).packages || {};
  const key = (p) => [p.version, p.integrity].join(' ');
  const drift = Object.keys(want).filter((k) => k.startsWith('node_modules/') && (have[k] ? key(want[k]) !== key(have[k]) : !want[k].optional));
  const extra = Object.keys(have).filter((k) => k.startsWith('node_modules/') && !want[k]);
  const bad = [...drift, ...extra];
  if (bad.length) fail(`node_modules does not match package-lock.json (${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ', …' : ''}) — run \`npm ci\` in the repository root, then build again.`);
}
run('node', ['scripts/copy-wasm.mjs']);
run('npx', ['vite', 'build', '--outDir', OUT, '--emptyOutDir']);

run('node', ['scripts/verify-release-frontend.mjs', 'clean', OUT]);
const js = fs.readdirSync(path.join(OUT, 'assets')).filter((f) => f.endsWith('.js'));
const bundle = js.map((f) => fs.readFileSync(path.join(OUT, 'assets', f), 'utf8')).join('\n');
if (bundle.includes('free2dcad_ai_settings_v1')) fail('The app bundle contains the AI assistant — the online demo must be the clean v1 build.');

// 3) Corresponding source: Desk2D itself
const version = JSON.parse(fs.readFileSync(path.join(WEBSITE, 'site.config.json'), 'utf8')).release.version;
const appVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
if (appVersion !== version) fail(`site.config.json release.version (${version}) differs from the app's package.json version (${appVersion}).`);
fs.rmSync(path.join(OUT, 'source'), { recursive: true, force: true });
const srcDir = path.join(OUT, 'source');
fs.mkdirSync(path.join(srcDir, 'third-party'), { recursive: true });
const zipName = `desk2d-${version}-source.zip`;
// The archive is HEAD plus the website/ folder as it is now (via a temporary index; nothing is committed),
// so it always contains the website/build.mjs that post-processes the published app.
const tmpIndex = path.join(os.tmpdir(), `desk2d-src-index-${process.pid}`);
const git = (args) => {
  const r = spawnSync('git', args, { cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: tmpIndex } });
  if (r.status !== 0) fail(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
let tree;
try {
  git(['read-tree', 'HEAD']);
  git(['add', '-A', '--', 'website']);
  tree = git(['write-tree']);
} finally {
  fs.rmSync(tmpIndex, { force: true });
}
const websiteCommitted = tree === git(['rev-parse', 'HEAD^{tree}']);
const zipPath = path.join(srcDir, zipName);
run('git', ['archive', '--format=zip', `--prefix=desk2d-${version}/`, '-o', zipPath, tree]);
const PART = 20 * 1024 * 1024;
const desk2dZipBuf = fs.readFileSync(zipPath);
const desk2dZipSha = createHash('sha256').update(desk2dZipBuf).digest('hex');
let desk2dFiles = [zipName];
let desk2dSplitLines = [];
if (desk2dZipBuf.length > PART) {
  const n = Math.ceil(desk2dZipBuf.length / PART);
  desk2dFiles = [];
  for (let i = 0; i < n; i++) {
    const partName = `${zipName}.part${i + 1}-of-${n}`;
    fs.writeFileSync(path.join(srcDir, partName), desk2dZipBuf.subarray(i * PART, (i + 1) * PART));
    desk2dFiles.push(partName);
  }
  fs.rmSync(zipPath, { force: true });
  desk2dSplitLines = [
    `  Split into ${n} byte-exact parts (hosting limit). Join them, then check the SHA-256:`,
    `    Windows:     copy /b ${desk2dFiles.join(' + ')} ${zipName}`,
    `    macOS/Linux: cat ${desk2dFiles.join(' ')} > ${zipName}`,
    `  SHA-256 of ${zipName}: ${desk2dZipSha}`,
  ];
} else {
  desk2dSplitLines = [`  SHA-256: ${desk2dZipSha}`];
}

// 4) Corresponding source: bundled third-party GPL components (same pins as scripts/package-v1-release.ps1)
const wrapperVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', '@mlightcad', 'libredwg-web', 'package.json'), 'utf8')).version;
const LIBREDWG_VERSION = '0.13.3';
const thirdParty = [
  {
    file: `mlightcad-libredwg-web-${wrapperVersion}-src.tar.gz`,
    url: `https://github.com/mlightcad/libredwg-web/archive/refs/tags/v${wrapperVersion}.tar.gz`,
    root: `libredwg-web-${wrapperVersion}/`, // the upstream source tree (the npm package holds compiled files only)
    what: `@mlightcad/libredwg-web ${wrapperVersion} (GPL-3.0) — the complete source of the bundled DWG reader/writer: its LibreDWG C tree (a fork) plus the JavaScript/WebAssembly bindings and build scripts that produce libredwg-web*.js and *.wasm`,
  },
  {
    file: `gnu-libredwg-${LIBREDWG_VERSION}.tar.gz`,
    url: `https://github.com/LibreDWG/libredwg/archive/refs/tags/${LIBREDWG_VERSION}.tar.gz`,
    root: `libredwg-${LIBREDWG_VERSION}/`,
    what: `GNU LibreDWG ${LIBREDWG_VERSION} (GPL-3.0-or-later) — the upstream release the fork above is based on, for reference (the C code actually compiled into the WebAssembly is the fork in the archive above)`,
  },
];
fs.mkdirSync(CACHE, { recursive: true });
const download = async (url, dest) => {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
};
const lines = [];
for (const tp of thirdParty) {
  const cached = path.join(CACHE, tp.file);
  if (!fs.existsSync(cached)) {
    try {
      await download(tp.url, cached);
    } catch (e) {
      fail(`Could not download ${tp.url} (${e.message}) — the online app cannot be published without this source.`);
    }
  }
  tp.from = tp.url;
  // Must be the upstream source tree (first tar entry = "<project>-<version>/"), not a compiled package
  let first = '';
  try {
    const tar = zlib.gunzipSync(fs.readFileSync(cached));
    const field = (o, n) => tar.subarray(o, o + n).toString('latin1').split(String.fromCharCode(0))[0];
    // skip pax headers ("g"/"x" entries, e.g. GitHub's pax_global_header) to the first real entry
    for (let o = 0; o + 512 <= tar.length; ) {
      const type = field(o + 156, 1);
      if (type !== 'g' && type !== 'x') {
        first = field(o, 100);
        break;
      }
      o += 512 + Math.ceil(parseInt(field(o + 124, 12).trim() || '0', 8) / 512) * 512;
    }
  } catch (e) {
    fail(`${tp.file} is not a valid .tar.gz (${e.message}) — delete it from ${path.relative(REPO, CACHE)} and rebuild.`);
  }
  if (!first.startsWith(tp.root)) fail(`${tp.file} does not contain the upstream source tree "${tp.root}" (first entry: "${first}") — delete it from ${path.relative(REPO, CACHE)} and rebuild.`);
  // Cloudflare Pages serves files up to 25 MiB: larger archives are split into byte-exact parts
  const buf = fs.readFileSync(cached);
  if (buf.length <= PART) {
    fs.copyFileSync(cached, path.join(srcDir, 'third-party', tp.file));
    lines.push(`third-party/${tp.file}\n  ${tp.what}\n  Upstream: ${tp.from}\n  SHA-256: ${sha256(cached)}\n`);
  } else {
    const n = Math.ceil(buf.length / PART);
    const parts = [];
    for (let i = 0; i < n; i++) {
      const name = `${tp.file}.part${i + 1}-of-${n}`;
      fs.writeFileSync(path.join(srcDir, 'third-party', name), buf.subarray(i * PART, (i + 1) * PART));
      parts.push(name);
    }
    tp.parts = parts;
    lines.push(
      `third-party/${parts.join('\nthird-party/')}\n  ${tp.what}\n  Upstream: ${tp.from}\n` +
        `  Split into ${n} byte-exact parts (hosting limit). Join them, then check the SHA-256:\n` +
        `    Windows:     copy /b ${parts.join(' + ')} ${tp.file}\n` +
        `    macOS/Linux: cat ${parts.join(' ')} > ${tp.file}\n` +
        `  SHA-256 of ${tp.file}: ${sha256(cached)}\n`,
    );
  }
}

fs.writeFileSync(
  path.join(srcDir, 'SOURCES.txt'),
  [
    `Desk2D ${version} — complete corresponding source for the online app (GNU GPL v3.0 or later)`,
    '',
    ...desk2dFiles,
    websiteCommitted
      ? `  Desk2D itself: git archive of commit ${commit} — the exact commit the published app was built from.`
      : `  Desk2D itself: git tree ${tree} = commit ${commit} (the app) plus the website/ folder exactly as it was built.`,
    `  Build: npm ci && npm run build   (see README.md inside the archive)`,
    `  The online app is that build as published by website/build.mjs, which adds the app's CSP as a <meta> tag`,
    `  to index.html and patches sw.js to keep the security headers on its cached page (see website/README.md).`,
    ...desk2dSplitLines,
    '',
    ...lines,
    'Other bundled components (React, ReactDOM, Vite runtime helpers) are MIT-licensed; see LICENSES.md in the Desk2D archive.',
    '',
  ].join('\n').replace(/\u2014/g, '-'), // plain ASCII: served as text/plain
);
// Manifest for build.mjs: it refuses to publish /app/ unless every listed archive is present and unchanged
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = Object.fromEntries(
  walk(srcDir)
    .map((f) => [path.relative(srcDir, f).split(path.sep).join('/'), { bytes: fs.statSync(f).size, sha256: sha256(f) }])
    .sort(([a], [b]) => a.localeCompare(b)),
);
const required = [...desk2dFiles, 'SOURCES.txt', ...thirdParty.flatMap((tp) => (tp.parts || [tp.file]).map((f) => `third-party/${f}`))];
for (const f of required) if (!files[f]) fail(`Corresponding source is missing ${f}`);
// …and every file of the built app itself (HTML, JS, CSS, WASM, service worker, icons), so a changed bundle
// cannot be published next to source that no longer matches it
const app = Object.fromEntries(
  walk(OUT)
    .map((f) => path.relative(OUT, f).split(path.sep).join('/'))
    .filter((f) => !f.startsWith('source/') && f !== 'build-manifest.json')
    .sort()
    .map((f) => [f, { bytes: fs.statSync(path.join(OUT, f)).size, sha256: sha256(path.join(OUT, f)) }]),
);
if (!app['index.html'] || !app['sw.js']) fail('The app build lacks index.html or sw.js');
fs.writeFileSync(path.join(OUT, 'build-manifest.json'), JSON.stringify({ version, commit, dirty: isDirty, required, files, app }, null, 2) + '\n');

console.log(`✔ Corresponding source in ${path.relative(REPO, srcDir)} (Desk2D ${commit.slice(0, 7)} + ${thirdParty.length} third-party archives)`);
console.log(`✔ Desk2D web app built into ${path.relative(REPO, OUT)} (clean v1, no AI)`);
