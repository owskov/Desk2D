#!/usr/bin/env node
/**
 * Unified Desk2D Test Lab CLI Runner (Tier 0 < 90s p95 | Tier 1 full deterministic + mutants).
 * Enforces RC release-blocker preflight BEFORE suites, re-verifies every built artifact SHA-256
 * against `.builds/manifest.json` (even on `--skip-build`!), separates build time from test time,
 * and reports first-attempt flakes transparently (`retries = 0`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSuite01 } from '../e2e/01-release-hygiene-and-csp.mjs';
import { runSuite02 } from '../e2e/02-cad-ui-and-commands-e2e.mjs';
import { runSuite03 } from '../e2e/03-mcp-and-live-bridge-e2e.mjs';
import { runSuite04 } from '../e2e/04-hermetic-launcher-pwa-crash-e2e.mjs';
import { runCadCorpusSuite } from '../e2e/05-cad-corpus-e2e.mjs';
import { runDeepFeaturesSuite } from '../e2e/06-deep-features-e2e.mjs';
import { runUiUxExperienceSuite } from '../e2e/07-ui-ux-experience-e2e.mjs';
import { runCadWorkflowsSuite } from '../e2e/08-cad-workflows-e2e.mjs';
import { verifyBuildManifestArtifacts } from './build-profiles.mjs';
import { runMutantGate } from './run-mutants.mjs';
import { collectAllPackHashes } from '../fixtures/producer.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import { LAB_ROOT, REPO_ROOT, RUNS_DIR, loadXfailRegistry } from '../harness/runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  const tier = Number(parseArg('--tier', '0'));
  const releaseCandidate = process.argv.includes('--release-candidate');
  const recordHistory = process.argv.includes('--record-history');
  const skipBuild = process.argv.includes('--skip-build');
  const includeMutants = process.argv.includes('--with-mutants') || tier >= 1;
  const requiredProfiles = includeMutants
    ? ['v1', 'v1-test', 'v2', 'v2-test', 'mutants', 'agent']
    : ['v1', 'v1-test', 'v2', 'v2-test', 'agent'];

  // 1. Fail-fast RC Release-Blocker Preflight BEFORE running suites!
  const registry = loadXfailRegistry();
  const unresolvedReleaseBlockers = releaseCandidate
    ? Array.from(registry.byId.values())
        .filter((d) => d.releaseBlocking === true && d.status !== 'fixed')
        .map((d) => `${d.id} (status=${d.status})`)
    : [];
  if (releaseCandidate && unresolvedReleaseBlockers.length > 0) {
    console.error(`[run-suite] RC PREFLIGHT BLOCKED — unresolved releaseBlocking defects: ${unresolvedReleaseBlockers.join(', ')}`);
    process.exit(1);
  }

  // 2. Build (or re-verify exact SHA-256 of every built artifact on --skip-build!)
  const tBuild0 = Date.now();
  if (!skipBuild) {
    console.log(`[run-suite] Building isolated profiles for Tier ${tier}...`);
    const b = spawnSync(
      process.execPath,
      [path.join(LAB_ROOT, 'scripts', 'build-profiles.mjs'), '--profiles', requiredProfiles.join(',')],
      { cwd: REPO_ROOT, stdio: 'inherit' },
    );
    if (b.status !== 0) process.exit(b.status ?? 1);
  }
  const buildMs = Date.now() - tBuild0;

  // Always verify EVERY built file hash on disk against `.builds/manifest.json` + compute live content-aware worktree fingerprint!
  // On `--release-candidate`, stale build provenance (any profile or top-level worktree mismatch) fails fast immediately!
  const verifiedBuild = verifyBuildManifestArtifacts(requiredProfiles, { requireLiveWorktreeMatch: releaseCandidate });
  const fixturePackHashes = collectAllPackHashes();

  const tTest0 = Date.now();
  const agentTc = spawnSync(process.execPath, [path.join(LAB_ROOT, 'scripts', 'typecheck-agent.mjs')], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (agentTc.status !== 0) process.exit(agentTc.status ?? 1);

  const suiteSummaries = [];
  suiteSummaries.push((await runSuite01({ releaseCandidate })).summary);
  suiteSummaries.push((await runSuite02({ tier, releaseCandidate })).summary);
  suiteSummaries.push((await runSuite03({ tier, releaseCandidate })).summary);
  if (tier >= 1) {
    suiteSummaries.push((await runSuite04({ releaseCandidate })).summary);
    suiteSummaries.push((await runCadCorpusSuite({ wave: '1', source: 'public', mode: 'both', releaseCandidate })).summary);
    suiteSummaries.push((await runDeepFeaturesSuite({ releaseCandidate })).summary);
    suiteSummaries.push((await runUiUxExperienceSuite({ releaseCandidate })).summary);
    suiteSummaries.push((await runCadWorkflowsSuite({ releaseCandidate })).summary);
  }

  let mutantReport = null;
  if (includeMutants) {
    mutantReport = (await runMutantGate({ releaseCandidate })).report;
  }

  const testMs = Date.now() - tTest0;
  const allSuitesOk = suiteSummaries.every((s) => s.ok);
  const mutantsOk = !mutantReport || mutantReport.ok;
  const provenanceOk = !releaseCandidate || verifiedBuild.worktreeMatchesBuild;
  const overallOk = allSuitesOk && mutantsOk && unresolvedReleaseBlockers.length === 0 && provenanceOk;

  const verInfo = readAppVersionInfo();
  const totalCounts = { PASS: 0, XFAIL: 0, XPASS: 0, FAIL: 0 };
  const featureEntries = [];
  for (const s of suiteSummaries) {
    for (const k of Object.keys(totalCounts)) totalCounts[k] += s.counts?.[k] || 0;
    const prefix = s.suite.split('-')[0];
    for (const r of s.results || []) {
      const mId = String(r.name || '').match(/^(\d+\.\d+)/);
      featureEntries.push({
        id: mId ? `${prefix}:${mId[1]}` : `${prefix}:${r.name}`,
        name: r.name,
        area: s.suite,
        status: r.status,
        ms: r.ms,
        xfailDefectId: r.xfailDefectId || null,
        error: r.status === 'FAIL' || r.status === 'XFAIL' ? String(r.error || '').split('\n')[0].slice(0, 240) : null,
      });
    }
  }
  if (mutantReport) {
    featureEntries.push({
      id: 'mutants:kpi-gate',
      name: `${mutantReport.total}-Mutant Empirical KPI Gate (${mutantReport.killed}/${mutantReport.total} killed, ${mutantReport.invalidKills} invalid, ${mutantReport.baselineFalseAnomalies} false anomalies)`,
      area: 'mutation-gate',
      status: mutantReport.ok ? 'PASS' : 'FAIL',
      ms: null,
    });
  }

  const summary = {
    tier,
    executedAt: new Date().toISOString(),
    appVersion: verInfo.appVersion,
    gitBranch: verInfo.gitBranch,
    releaseCandidate,
    ok: overallOk,
    counts: totalCounts,
    unresolvedReleaseBlockers,
    provenance: {
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      buildWorktreeFingerprint: verifiedBuild.manifest.worktreeFingerprint,
      liveWorktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      artifactHashesVerified: true,
      verifiedProfiles: verifiedBuild.verifiedProfiles,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
      builtAt: verifiedBuild.manifest.builtAt,
      fixturePackHashes,
    },
    buildMs,
    testMs,
    suites: suiteSummaries.map((s) => ({ suite: s.suite, ok: s.ok, counts: s.counts, totalMs: s.totalMs })),
    features: featureEntries.map((f) => ({
      id: f.id,
      status: f.status,
      ...(f.xfailDefectId ? { xfailDefectId: f.xfailDefectId } : {}),
    })),
    mutants: mutantReport
      ? {
          ok: mutantReport.ok,
          killed: mutantReport.killed,
          total: mutantReport.total,
          invalidKills: mutantReport.invalidKills,
          falseAnomalies: mutantReport.baselineFalseAnomalies,
        }
      : null,
  };

  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const summaryPath = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_tier${tier}-summary.json`);
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');

  // Record structured feature & version history into append-only ledger (`test-lab/runs/history.jsonl`, plus `verified-history.jsonl` if `--record-history`)
  appendHistoryEntry(
    {
      executedAt: summary.executedAt,
      kind: `tier${tier}`,
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      worktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
      releaseCandidate,
      ok: overallOk,
      durationMs: testMs,
      counts: totalCounts,
      reportFile: summaryPath,
      features: featureEntries,
    },
    { recordVerified: recordHistory },
  );

  console.log('\n============================================================');
  console.log(`Desk2D Test Lab Tier ${tier}: ${overallOk ? 'PASS' : 'FAIL'} (build=${buildMs}ms, test=${testMs}ms)`);
  for (const s of summary.suites) {
    console.log(`  - ${s.suite}: ${s.ok ? 'PASS' : 'FAIL'} ${JSON.stringify(s.counts)} (${s.totalMs}ms)`);
  }
  if (summary.mutants) {
    console.log(
      `  - ${summary.mutants.total}-Mutant Gate: ${summary.mutants.ok ? 'PASS' : 'FAIL'} killed=${summary.mutants.killed}/${summary.mutants.total}, invalidKills=${summary.mutants.invalidKills}, falseAnomalies=${summary.mutants.falseAnomalies}`,
    );
  }
  console.log(`Report: ${summaryPath}`);
  console.log('============================================================');
  process.exit(overallOk ? 0 : 1);
}

main();
