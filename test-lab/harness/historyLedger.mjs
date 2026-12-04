/**
 * Desk2D Test Lab — Version, Feature & CAD Corpus Test History Ledger.
 *
 * Automatically records EVERY test run into gitignored `test-lab/runs/history.jsonl`
 * (so normal test runs never dirty the git worktree or invalidate build provenance!),
 * and supports promoting verified milestones into git-tracked `test-lab/verified-history.jsonl`
 * plus auto-generating `docs/TEST_HISTORY.md`.
 *
 * Privacy-safe:
 *   - All entries pass through `SecretRedactor` before writing.
 *   - Local Dropbox CAD files are logged ONLY by anonymized corpus ID, format, CAD version,
 *     size, and SHA-256 prefix — NEVER by raw user Dropbox filesystem paths!
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SecretRedactor } from './browser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LAB_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(LAB_ROOT, '..');
export const RUNS_DIR = path.join(LAB_ROOT, 'runs');
export const LOCAL_HISTORY_PATH = path.join(RUNS_DIR, 'history.jsonl');
export const VERIFIED_HISTORY_PATH = path.join(LAB_ROOT, 'verified-history.jsonl');
export const TEST_HISTORY_MD_PATH = path.join(REPO_ROOT, 'docs', 'TEST_HISTORY.md');

export function readAppVersionInfo() {
  let appVersion = 'unknown';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    if (pkg?.version) appVersion = String(pkg.version);
  } catch {
    // ignore
  }
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const commitSha = sha.status === 0 ? sha.stdout.trim() : 'unknown';
  const br = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const gitBranch = br.status === 0 ? br.stdout.trim() : 'unknown';
  return {
    appVersion,
    gitBranch,
    commitSha,
    commitShort: commitSha.slice(0, 7),
  };
}

/**
 * Append one structured history record to `test-lab/runs/history.jsonl` (and optionally to
 * git-tracked `test-lab/verified-history.jsonl` when `recordVerified === true`).
 */
export function appendHistoryEntry(entry, { recordVerified = false, redactor = new SecretRedactor() } = {}) {
  const ver = readAppVersionInfo();
  const normalized = redactor.redactObject({
    schemaVersion: 1,
    executedAt: entry.executedAt || new Date().toISOString(),
    kind: entry.kind || 'unknown',
    appVersion: entry.appVersion || ver.appVersion,
    gitBranch: entry.gitBranch || ver.gitBranch,
    commitSha: entry.commitSha || ver.commitSha,
    commitShort: (entry.commitSha || ver.commitSha).slice(0, 7),
    gitDirty: Boolean(entry.gitDirty),
    worktreeFingerprint: entry.worktreeFingerprint || null,
    worktreeMatchesBuild: entry.worktreeMatchesBuild ?? null,
    releaseCandidate: Boolean(entry.releaseCandidate),
    ok: Boolean(entry.ok),
    durationMs: Number(entry.durationMs || 0),
    counts: entry.counts || null,
    reportFile: entry.reportFile ? path.basename(entry.reportFile) : null,
    summaryNote: entry.summaryNote || null,
    features: Array.isArray(entry.features) ? entry.features : [],
    cadFiles: Array.isArray(entry.cadFiles) ? entry.cadFiles : [],
  });

  const line = JSON.stringify(normalized) + '\n';
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  fs.appendFileSync(LOCAL_HISTORY_PATH, line, 'utf8');

  if (recordVerified) {
    fs.appendFileSync(VERIFIED_HISTORY_PATH, line, 'utf8');
  }
  return normalized;
}

export function readHistoryLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // skip corrupted line
    }
  }
  return out;
}

/**
 * Load merged history (verified committed entries + local runs, deduplicated by executedAt+kind+reportFile).
 */
export function loadMergedHistory({ verifiedOnly = false } = {}) {
  const verified = readHistoryLines(VERIFIED_HISTORY_PATH);
  if (verifiedOnly) return verified;
  const local = readHistoryLines(LOCAL_HISTORY_PATH);
  const seen = new Set();
  const merged = [];
  for (const e of [...verified, ...local]) {
    const key = `${e.executedAt}|${e.kind}|${e.reportFile || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(e);
  }
  return merged.sort((a, b) => String(a.executedAt).localeCompare(String(b.executedAt)));
}

/**
 * Compute latest verification status per feature/test and per CAD format/version.
 */
export function aggregateHistory(entries) {
  const latestByFeature = new Map();
  const latestByCadVersion = new Map();
  const latestByCadFile = new Map();
  const recentFailures = [];

  for (const run of entries) {
    for (const f of run.features || []) {
      const prev = latestByFeature.get(f.id);
      const lastPassAt = f.status === 'PASS' ? run.executedAt : prev?.lastPassAt || null;
      const lastPassVersion = f.status === 'PASS' ? run.appVersion : prev?.lastPassVersion || null;
      const lastPassCommit = f.status === 'PASS' ? run.commitShort : prev?.lastPassCommit || null;
      latestByFeature.set(f.id, {
        id: f.id,
        name: f.name,
        area: f.area || run.kind,
        status: f.status,
        ms: f.ms ?? null,
        executedAt: run.executedAt,
        appVersion: run.appVersion,
        commitShort: run.commitShort,
        xfailDefectId: f.xfailDefectId || null,
        error: f.error || null,
        lastPassAt,
        lastPassVersion,
        lastPassCommit,
      });
      if (f.status === 'FAIL' || f.status === 'XFAIL') {
        recentFailures.push({
          executedAt: run.executedAt,
          appVersion: run.appVersion,
          commitShort: run.commitShort,
          kind: run.kind,
          id: f.id,
          name: f.name,
          status: f.status,
          xfailDefectId: f.xfailDefectId || null,
          error: f.error || '',
        });
      }
    }

    for (const cf of run.cadFiles || []) {
      const verKey = `${String(cf.format || '?').toUpperCase()}:${cf.cadVersion || 'UNKNOWN'}`;
      latestByCadFile.set(cf.id, {
        ...cf,
        executedAt: run.executedAt,
        appVersion: run.appVersion,
        commitShort: run.commitShort,
      });
      if (!latestByCadVersion.has(verKey)) {
        latestByCadVersion.set(verKey, {
          format: String(cf.format || '?').toUpperCase(),
          cadVersion: cf.cadVersion || 'UNKNOWN',
          total: 0,
          pass: 0,
          xfail: 0,
          fail: 0,
          lastTestedAt: run.executedAt,
          appVersion: run.appVersion,
          commitShort: run.commitShort,
        });
      }
    }
  }

  // Recompute CAD version aggregates strictly from the LATEST result of each distinct corpus file
  for (const agg of latestByCadVersion.values()) {
    agg.total = 0;
    agg.pass = 0;
    agg.xfail = 0;
    agg.fail = 0;
  }
  for (const cf of latestByCadFile.values()) {
    const verKey = `${String(cf.format || '?').toUpperCase()}:${cf.cadVersion || 'UNKNOWN'}`;
    const agg = latestByCadVersion.get(verKey);
    if (!agg) continue;
    agg.total++;
    if (cf.status === 'PASS') agg.pass++;
    else if (cf.status === 'XFAIL') agg.xfail++;
    else agg.fail++;
    if (String(cf.executedAt) >= String(agg.lastTestedAt)) {
      agg.lastTestedAt = cf.executedAt;
      agg.appVersion = cf.appVersion;
      agg.commitShort = cf.commitShort;
    }
  }

  return {
    latestByFeature: Array.from(latestByFeature.values()).sort((a, b) => a.id.localeCompare(b.id)),
    latestByCadVersion: Array.from(latestByCadVersion.values()).sort(
      (a, b) => a.format.localeCompare(b.format) || a.cadVersion.localeCompare(b.cadVersion),
    ),
    latestByCadFile: Array.from(latestByCadFile.values()).sort((a, b) => a.id.localeCompare(b.id)),
    recentFailures: recentFailures.slice(-30),
  };
}

/**
 * Render a concise, human-readable Markdown history report (`docs/TEST_HISTORY.md`).
 */
export function renderHistoryMarkdown(entries) {
  const agg = aggregateHistory(entries);
  const recentRuns = [...entries].slice(-20).reverse();
  const lines = [
    '# Desk2D Test Lab — Verified Version, Feature & CAD Corpus History',
    '',
    `> Auto-generated by \`test-lab/scripts/query-history.mjs --write-md\` at \`${new Date().toISOString()}\`.`,
    '> Tracks **when** and on **which Desk2D version + Git commit** every feature, suite, mutant gate, Luna mode, and CAD file version was verified.',
    '',
    '---',
    '',
    '## 1. Recent Test Runs',
    '',
    '| Timestamp (UTC) | Kind | App Version | Commit | RC | Status | Counts / Note |',
    '|---|---|---|---|---|---|---|',
  ];

  for (const r of recentRuns) {
    const countsStr = r.counts
      ? Object.entries(r.counts)
          .map(([k, v]) => `${k}:${v}`)
          .join(' ')
      : r.summaryNote || '-';
    lines.push(
      `| \`${r.executedAt}\` | \`${r.kind}\` | \`v${r.appVersion}\` | \`${r.commitShort}\`${r.gitDirty ? '*' : ''} | ${r.releaseCandidate ? 'RC' : '-'} | **${r.ok ? 'PASS' : 'FAIL'}** | ${countsStr} |`,
    );
  }

  lines.push('', '---', '', '## 2. Latest Verification Status per Feature / Test Case', '');
  lines.push('| Feature / Test ID | Description | Latest Status | Tested On | Last Green Version |');
  lines.push('|---|---|---|---|---|');
  for (const f of agg.latestByFeature) {
    const statusLabel = f.xfailDefectId ? `${f.status} (${f.xfailDefectId})` : f.status;
    const lastGreen = f.lastPassVersion ? `\`v${f.lastPassVersion} @ ${f.lastPassCommit}\`` : '_not yet green_';
    const cleanName = String(f.name || '').replace(/\|/g, '/');
    lines.push(
      `| \`${f.id}\` | ${cleanName} | **${statusLabel}** | \`v${f.appVersion} @ ${f.commitShort}\` (${f.executedAt.slice(0, 10)}) | ${lastGreen} |`,
    );
  }

  lines.push('', '---', '', '## 3. CAD Corpus Format & Version Coverage', '');
  if (agg.latestByCadVersion.length === 0) {
    lines.push('_No CAD corpus waves recorded yet. Run `npm run test:lab:corpus` to populate._');
  } else {
    lines.push('| Format | CAD Version | Files Tested | PASS | XFAIL | FAIL | Last Verified |');
    lines.push('|---|---|---:|---:|---:|---:|---|');
    for (const cv of agg.latestByCadVersion) {
      lines.push(
        `| \`${cv.format}\` | \`${cv.cadVersion}\` | ${cv.total} | ${cv.pass} | ${cv.xfail} | ${cv.fail} | \`v${cv.appVersion} @ ${cv.commitShort}\` (${cv.lastTestedAt.slice(0, 10)}) |`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}
