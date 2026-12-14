#!/usr/bin/env node
/**
 * Builds isolated Desk2D profiles into `test-lab/.builds/` (never clobbering root `dist/`)
 * and records provenance (`commitSha`, flags, build timings, SHA-256 per file, Node/Edge versions).
 *
 * Runs `scripts/copy-wasm.mjs` ONCE up front to prevent Windows NTFS `EBUSY` contention.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(LAB_ROOT, '..');
const BUILDS_DIR = path.join(LAB_ROOT, '.builds');

const PROFILE_DEFS = {
  v1: {
    outDir: path.join(BUILDS_DIR, 'dist-v1'),
    env: { VITE_ENABLE_AI: 'false', VITE_ENABLE_MCP: 'false', VITE_TEST_HOOKS: 'false', VITE_MUTANT_HARNESS: '' },
  },
  'v1-test': {
    outDir: path.join(BUILDS_DIR, 'dist-v1-test'),
    env: { VITE_ENABLE_AI: 'false', VITE_ENABLE_MCP: 'false', VITE_TEST_HOOKS: 'true', VITE_MUTANT_HARNESS: '' },
  },
  v2: {
    outDir: path.join(BUILDS_DIR, 'dist-v2'),
    env: { VITE_ENABLE_AI: 'true', VITE_TEST_HOOKS: 'false', VITE_MUTANT_HARNESS: '' },
  },
  'v2-test': {
    outDir: path.join(BUILDS_DIR, 'dist-v2-test'),
    env: { VITE_ENABLE_AI: 'true', VITE_TEST_HOOKS: 'true', VITE_MUTANT_HARNESS: '' },
  },
  mutants: {
    outDir: path.join(BUILDS_DIR, 'dist-mutants'),
    env: { VITE_ENABLE_AI: 'true', VITE_TEST_HOOKS: 'true', VITE_MUTANT_HARNESS: 'true' },
  },
};

const VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

function runCmd(cmd, args, extraEnv = {}, cwd = REPO_ROOT) {
  const merged = { ...process.env, ...extraEnv };
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === '') delete merged[k];
  }
  const t0 = Date.now();
  const isWinCmd = process.platform === 'win32' && (cmd === 'npm' || cmd === 'npx');
  const res = isWinCmd
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `${cmd}.cmd ${args.join(' ')}`], {
        cwd,
        env: merged,
        stdio: 'pipe',
        encoding: 'utf8',
        shell: false,
      })
    : spawnSync(cmd, args, {
        cwd,
        env: merged,
        stdio: 'pipe',
        encoding: 'utf8',
        shell: false,
      });
  return { status: res.status ?? 1, stdout: res.stdout || '', stderr: res.stderr || '', ms: Date.now() - t0 };
}

function hashDirectory(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        const h = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        out[rel] = h;
      }
    }
  };
  walk(dir);
  return out;
}

function detectEdgeInfo() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const verRes = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item '${p}').VersionInfo.ProductVersion`], {
        encoding: 'utf8',
      });
      return { path: p, version: (verRes.stdout || '').trim() || 'unknown' };
    }
  }
  return { path: null, version: 'not-found' };
}

function parseRequestedProfiles() {
  const idx = process.argv.indexOf('--profiles');
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1].split(',').map((s) => s.trim()).filter(Boolean);
  }
  return ['v1', 'v1-test', 'v2', 'v2-test', 'mutants', 'agent'];
}

/**
 * Parse `git -c core.quotepath=false status --porcelain -z -uall` NUL-delimited records so
 * non-ASCII paths (e.g. `src/Café.ts`), spaces, and renames (`R`/`C`) resolve to exact literal paths
 * without Git C-quoting or octal escape corruption!
 */
export function parseGitStatusZ(stdout) {
  const tokens = String(stdout || '').split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec || rec.length < 4) continue;
    const status = rec.slice(0, 2);
    const filePath = rec.slice(3);
    // In `git status --porcelain -z`, renames/copies (`R` or `C` in X or Y) emit an extra NUL-terminated orig path next!
    let origPath = null;
    if (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') {
      origPath = tokens[i + 1] || null;
      i++;
    }
    entries.push({ status, path: filePath, origPath });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path) || a.status.localeCompare(b.status));
}

export function computeWorktreeProvenance() {
  const shaRes = runCmd('git', ['rev-parse', 'HEAD']);
  const commitSha = shaRes.status === 0 ? shaRes.stdout.trim() : 'unknown';
  const statusRes = runCmd('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '-z', '-uall']);
  const dirtyEntries = statusRes.status === 0 ? parseGitStatusZ(statusRes.stdout) : [];
  const gitDirty = dirtyEntries.length > 0;
  const h = crypto.createHash('sha256');
  h.update(`HEAD=${commitSha}\n`);
  for (const entry of dirtyEntries) {
    const normRel = entry.path.replace(/\\/g, '/');
    if (
      normRel.startsWith('test-lab/.builds/') ||
      normRel.startsWith('test-lab/runs/') ||
      normRel.startsWith('test-lab/corpus/local-dropbox/') ||
      normRel === 'test-lab/corpus/local-manifest.json' ||
      normRel === 'test-lab/verified-history.jsonl' ||
      normRel === 'test-lab/corpus/triage-summary.json' ||
      normRel === 'docs/TEST_HISTORY.md' ||
      normRel.startsWith('release/') ||
      normRel.startsWith('dist/') ||
      // Standalone marketing website folder (separate package.json, outside Desk2D app/CLI/MCP/Test-Lab build graph)
      normRel.startsWith('website/')
    ) {
      continue;
    }
    const abs = path.join(REPO_ROOT, entry.path);
    const keyPrefix = entry.origPath ? `${entry.status} ${entry.origPath} -> ${normRel}` : `${entry.status} ${normRel}`;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const fileSha = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      h.update(`${keyPrefix}:${fileSha}\n`);
    } else {
      h.update(`${keyPrefix}:MISSING\n`);
    }
  }
  return {
    commitSha,
    gitDirty,
    gitDirtyFilesCount: dirtyEntries.length,
    worktreeFingerprint: h.digest('hex').slice(0, 16),
  };
}

/**
 * Pure provenance freshness check across both top-level manifest AND every individual required profile
 * (prevents partial `--profiles` rebuilds from hiding older profiles under a newly stamped top-level hash!).
 */
export function checkManifestProvenanceFreshness(manifest, liveProvenance, requiredProfiles) {
  const staleProfiles = [];
  for (const name of requiredProfiles) {
    const entry = manifest?.profiles?.[name];
    if (!entry || entry.worktreeFingerprint !== liveProvenance.worktreeFingerprint) {
      staleProfiles.push(`${name}(built=${entry?.worktreeFingerprint ?? 'missing'},live=${liveProvenance.worktreeFingerprint})`);
    }
  }
  const topLevelMatches = manifest?.worktreeFingerprint === liveProvenance.worktreeFingerprint;
  const worktreeMatchesBuild = topLevelMatches && staleProfiles.length === 0;
  return { worktreeMatchesBuild, topLevelMatches, staleProfiles };
}

export function verifyBuildManifestArtifacts(
  requiredProfiles = ['v1', 'v1-test', 'v2', 'v2-test', 'agent'],
  { requireLiveWorktreeMatch = false } = {},
) {
  const manifestPath = path.join(BUILDS_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing build manifest at ${manifestPath}. Run build-profiles.mjs first.`);
  }
  const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  const buildManifestSha256 = crypto.createHash('sha256').update(manifestRaw).digest('hex');
  const manifest = JSON.parse(manifestRaw);

  for (const name of requiredProfiles) {
    const entry = manifest.profiles?.[name];
    if (!entry || !entry.outDir || !entry.sha256ByFile) {
      throw new Error(`Build manifest missing required profile "${name}"`);
    }
    const expectedFiles = Object.entries(entry.sha256ByFile);
    if (expectedFiles.length === 0) {
      throw new Error(`Build manifest profile "${name}" has empty sha256ByFile`);
    }
    const actualMap = hashDirectory(entry.outDir);
    const actualKeys = Object.keys(actualMap).sort();
    const expectedKeys = Object.keys(entry.sha256ByFile).sort();
    if (actualKeys.length !== expectedKeys.length || actualKeys.some((k, i) => k !== expectedKeys[i])) {
      throw new Error(`Built file list drifted on disk for profile "${name}"!`);
    }
    for (const [rel, expectedHash] of expectedFiles) {
      if (actualMap[rel] !== expectedHash) {
        throw new Error(`Built artifact SHA-256 mismatch in profile "${name}/${rel}": expected ${expectedHash}, got ${actualMap[rel]}`);
      }
    }
  }

  const liveProvenance = computeWorktreeProvenance();
  const freshness = checkManifestProvenanceFreshness(manifest, liveProvenance, requiredProfiles);
  if (requireLiveWorktreeMatch && !freshness.worktreeMatchesBuild) {
    throw new Error(
      `Stale build provenance for release-candidate run: live=${liveProvenance.worktreeFingerprint}, manifest=${manifest.worktreeFingerprint}, staleProfiles=[${freshness.staleProfiles.join(', ')}]. Rebuild all required profiles first!`,
    );
  }
  return {
    manifest,
    buildManifestSha256,
    liveProvenance,
    worktreeMatchesBuild: freshness.worktreeMatchesBuild,
    staleProfiles: freshness.staleProfiles,
    verifiedProfiles: requiredProfiles,
  };
}

function main() {
  const requested = parseRequestedProfiles();
  fs.mkdirSync(BUILDS_DIR, { recursive: true });

  console.log('[build-profiles] Step 1: Copying libredwg-web.wasm once up front...');
  const wasmRes = runCmd('node', ['scripts/copy-wasm.mjs']);
  if (wasmRes.status !== 0) {
    console.error(wasmRes.stdout, wasmRes.stderr);
    process.exit(wasmRes.status);
  }

  // Negative guardrail check: Vite MUST refuse VITE_MUTANT_HARNESS=true when VITE_TEST_HOOKS!=true!
  if (process.argv.includes('--verify-mutant-guard')) {
    console.log('[build-profiles] Verifying Vite refuses VITE_MUTANT_HARNESS=true without VITE_TEST_HOOKS=true...');
    const guardRes = runCmd(
      process.execPath,
      [VITE_BIN, 'build', '--outDir', path.join(BUILDS_DIR, '_should-fail')],
      { VITE_ENABLE_AI: 'false', VITE_TEST_HOOKS: 'false', VITE_MUTANT_HARNESS: 'true' },
    );
    if (guardRes.status === 0) {
      throw new Error('SECURITY FAILURE: Vite built with VITE_MUTANT_HARNESS=true despite VITE_TEST_HOOKS=false!');
    }
    console.log('  OK: Vite refused mutant build without test hooks.');
  }

  const manifestPath = path.join(BUILDS_DIR, 'manifest.json');
  const existing = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { profiles: {} };

  const { commitSha, gitDirty, gitDirtyFilesCount, worktreeFingerprint } = computeWorktreeProvenance();
  const dirtyLines = { length: gitDirtyFilesCount };
  const edgeInfo = detectEdgeInfo();

  for (const name of requested) {
    if (name === 'agent') {
      console.log('[build-profiles] Building dist-agent/ (MCP server + headless CLI)...');
      const res = runCmd('npm', ['run', 'build:agent']);
      if (res.status !== 0) {
        console.error(res.stdout, res.stderr);
        process.exit(res.status);
      }
      const agentDir = path.join(REPO_ROOT, 'dist-agent');
      existing.profiles.agent = {
        outDir: agentDir,
        builtAt: new Date().toISOString(),
        commitSha,
        worktreeFingerprint,
        buildMs: res.ms,
        sha256ByFile: hashDirectory(agentDir),
      };
      console.log(`  Built dist-agent in ${res.ms} ms`);
      continue;
    }

    const def = PROFILE_DEFS[name];
    if (!def) {
      throw new Error(`Unknown profile "${name}". Expected one of: ${Object.keys(PROFILE_DEFS).join(', ')}, agent`);
    }
    console.log(`[build-profiles] Building profile "${name}" -> ${path.relative(REPO_ROOT, def.outDir)}...`);
    const res = runCmd(
      process.execPath,
      [VITE_BIN, 'build', '--outDir', def.outDir, '--emptyOutDir'],
      def.env,
    );
    if (res.status !== 0) {
      console.error(res.stdout, res.stderr);
      process.exit(res.status);
    }
    existing.profiles[name] = {
      outDir: def.outDir,
      env: def.env,
      builtAt: new Date().toISOString(),
      commitSha,
      worktreeFingerprint,
      buildMs: res.ms,
      sha256ByFile: hashDirectory(def.outDir),
    };
    console.log(`  Built "${name}" in ${res.ms} ms`);
  }

  const manifest = {
    builtAt: new Date().toISOString(),
    commitSha,
    gitDirty,
    gitDirtyFilesCount: dirtyLines.length,
    worktreeFingerprint,
    nodeVersion: process.version,
    edge: edgeInfo,
    profiles: existing.profiles,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[build-profiles] Provenance manifest written to ${manifestPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
