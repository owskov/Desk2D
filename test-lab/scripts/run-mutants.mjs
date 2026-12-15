#!/usr/bin/env node
/**
 * Single-Build 15-Mutant Empirical KPI Runner (`test-lab/.builds/dist-mutants`).
 *
 * ZERO CUSTOM MUTANT-ONLY PROBES:
 * Every single one of the 15 mutants executes the EXACT SAME shared Tier 1 oracle check
 * exported by Suite 02 (`tier1CadChecks`), Suite 03 (`tier1BridgeChecks`), or Suite 04
 * (`tier1StorageChecks`)!
 *
 * Pass Threshold (Council Approved):
 *   - Artifact SHA-256 hashes re-verified against `.builds/manifest.json` before execution
 *   - Unmutated baseline: 0.0% false-anomaly rate (ALL 15 checks MUST PASS!)
 *   - Every mutated run MUST activate `getMutant() === m.id` AND fail with an error matching
 *     `expectedErrorRegex` (timeouts or unrelated harness errors fail as INVALID_KILL!)
 *   - Mutated runs: Tier 1 deterministic oracles MUST kill >= 14 / 15 (>= 93.3%) seeded mutants!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  safeRmDir,
  SecretRedactor,
  startBlankDrawing,
  submitCli,
  waitForBridgeSseConnected,
  waitForDesk2dReady,
  waitForPaintRevision,
} from '../harness/browser.mjs';
import { startBridgeBarrierProxy } from '../harness/bridgeBarrierProxy.mjs';
import { createIsolatedTempDir, spawnMcpServer } from '../harness/mcpClient.mjs';
import { LAB_ROOT, RUNS_DIR, assert } from '../harness/runner.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { PACKS_DIR, verifyPackFixtureHash } from '../fixtures/producer.mjs';
import { verifyBuildManifestArtifacts } from './build-profiles.mjs';
import { tier1CadChecks } from '../e2e/02-cad-ui-and-commands-e2e.mjs';
import { tier1BridgeChecks } from '../e2e/03-mcp-and-live-bridge-e2e.mjs';
import { tier1StorageChecks } from '../e2e/04-hermetic-launcher-pwa-crash-e2e.mjs';
import { tier1WorkflowChecks } from '../e2e/08-cad-workflows-e2e.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');

async function openAndVerifyMutant(page, url, expectedMutantId) {
  await page.goto(url, { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true });
  const active = await page.evaluate(() => window.__DESK2D_TEST__.getMutant());
  if (expectedMutantId) {
    assert(
      active === expectedMutantId,
      `HARNESS_ERROR: Expected active mutant "${expectedMutantId}", got "${active}"`,
    );
  } else {
    assert(active === null, `HARNESS_ERROR: Baseline run unexpectedly had active mutant "${active}"`);
  }
}

async function openArchPackCalibrated(page, maxErrorCssPx = 0.5) {
  const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
  const manifest = verifyPackFixtureHash(pack2Dir);
  await page.setInputFiles('[data-testid="file-open-input"]', path.join(pack2Dir, manifest.fixture.file));
  await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });
  await submitCli(page, 'ZOOM');
  const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
  await submitCli(page, 'E');
  await waitForPaintRevision(page, pBefore + 1, 0);
  const cal = await tier1CadChecks.checkFiducialCalibrationPane(page, manifest.fiducialsWorld, { paneIdx: 0, maxErrorCssPx });
  const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
  assert(Boolean(canvasBox), 'cad-viewport boundingBox unavailable');
  return { pack2Dir, manifest, cal, canvasBox };
}

const MUTANT_CHECKS = [
  {
    id: 'M01_CROSSING_INVERT',
    family: 'select',
    sharedOracle: 'Suite02.tier1CadChecks.checkCrossingAndWindowSelection',
    expectedErrorRegex: /Crossing \(R->L\) box failed to select bolthole_1/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        const { cal, canvasBox } = await openArchPackCalibrated(page);
        await tier1CadChecks.checkCrossingAndWindowSelection(page, { cal, canvasBox });
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M02_GRIP_DROP_OFFSET',
    family: 'modify',
    sharedOracle: 'Suite02.tier1CadChecks.checkClickClickGripMove',
    expectedErrorRegex: /Grip drop offset mismatch/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        const { cal, canvasBox } = await openArchPackCalibrated(page);
        await tier1CadChecks.checkClickClickGripMove(page, { cal, canvasBox });
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M03_DPR_WRONG_DIVISOR',
    family: 'view',
    dpr: 1.25,
    sharedOracle: 'Suite02.tier1CadChecks.checkFiducialCalibrationPane',
    expectedErrorRegex: /Fiducial calibration failed/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await openArchPackCalibrated(page, 0.5);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M04_SNAP_DISABLED',
    family: 'draw',
    sharedOracle: 'Suite02.tier1CadChecks.checkOsnapEndpointSnap',
    expectedErrorRegex: /OSNAP failed/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await tier1CadChecks.checkOsnapEndpointSnap(page);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M05_GEOM_BULGE_SIGN',
    family: 'geom_shared',
    sharedOracle: 'Suite02.tier1CadChecks.checkBulgeExplodeOrientation',
    expectedErrorRegex: /bulgeToArc flipped arc orientation/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await tier1CadChecks.checkBulgeExplodeOrientation(page, path.join(PACKS_DIR, 'pack-07-bulge-explode'));
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M06_FILLET_RADIUS_EPS',
    family: 'modify',
    sharedOracle: 'Suite02.tier1CadChecks.checkFilletTangencyR10',
    expectedErrorRegex: /Fillet tangency failed/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await tier1CadChecks.checkFilletTangencyR10(page);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M07_DRAWORDER_SWAP',
    family: 'file',
    sharedOracle: 'Suite02.tier1CadChecks.checkDrawOrderExport',
    expectedErrorRegex: /Canonical \.f2d DRAWORDER mismatch/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await tier1CadChecks.checkDrawOrderExport(page);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M08_LAYER_FREEZE_DROP',
    family: 'layers',
    sharedOracle: 'Suite02.tier1CadChecks.checkFrozenLayerExport',
    expectedErrorRegex: /Canonical \.f2d frozen layer mismatch/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
        const manifest = verifyPackFixtureHash(pack2Dir);
        await page.setInputFiles('[data-testid="file-open-input"]', path.join(pack2Dir, manifest.fixture.file));
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });
        await tier1CadChecks.checkFrozenLayerExport(page, pack2Dir);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M09_DWG_UNDECLARED_DROP',
    family: 'file',
    sharedOracle: 'Suite02.tier1CadChecks.checkLosslessDwgRoundTrip',
    expectedErrorRegex: /Undeclared DWG primitive losses/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await tier1CadChecks.checkLosslessDwgRoundTrip(page, path.join(PACKS_DIR, 'pack-01-golden-lossless'));
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M10_UNDO_SKIP',
    family: 'modify',
    sharedOracle: 'Suite02.tier1CadChecks.checkUndoRemovesEntity',
    expectedErrorRegex: /UNDO failed to remove circle/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await tier1CadChecks.checkUndoRemovesEntity(page);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M11_BRIDGE_CONFLICT_DROP',
    family: 'mcp_bridge',
    sharedOracle: 'Suite03.tier1BridgeChecks.checkScheduleBConflictLatch',
    expectedErrorRegex: /Bridge 409 conflict latch dropped/i,
    run: async (ctx, url, expectedMutantId) => {
      const redactor = new SecretRedactor();
      const ws = createIsolatedTempDir('desk2d-m11-');
      const mcp = await spawnMcpServer({ transport: 'stdio', workspaceDir: ws, enableBridge: true, bridgePort: 0, redactor });
      const proxy = await startBridgeBarrierProxy({ targetPort: mcp.endpoints.bridgePort, redactor });
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page, { redactor });
        await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await page.click('[data-testid="ribbon-ai"]');
        await page.click('[data-testid="ai-bridge-toggle"]');
        await page.fill('[data-testid="bridge-url-input"]', proxy.url);
        await page.fill('[data-testid="bridge-token-input"]', mcp.endpoints.bridgeToken);
        await page.click('[data-testid="bridge-connect-btn"]');
        await waitForBridgeSseConnected(page, 12000);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) >= 1, null, { timeout: 10000 });
        await tier1BridgeChecks.checkScheduleBConflictLatch(page, mcp, proxy);
      } finally {
        await page.close();
        await proxy.close();
        await mcp.close();
        await safeRmDir(ws);
      }
    },
  },
  {
    id: 'M12_BRIDGE_ECHO_LOOP',
    family: 'mcp_bridge',
    sharedOracle: 'Suite03.tier1BridgeChecks.checkMcpStreamZeroEcho',
    expectedErrorRegex: /emitted upload echo/i,
    run: async (ctx, url, expectedMutantId) => {
      const redactor = new SecretRedactor();
      const ws = createIsolatedTempDir('desk2d-m12-');
      const mcp = await spawnMcpServer({ transport: 'stdio', workspaceDir: ws, enableBridge: true, bridgePort: 0, redactor });
      const proxy = await startBridgeBarrierProxy({ targetPort: mcp.endpoints.bridgePort, redactor });
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page, { redactor });
        await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await page.click('[data-testid="ribbon-ai"]');
        await page.click('[data-testid="ai-bridge-toggle"]');
        await page.fill('[data-testid="bridge-url-input"]', proxy.url);
        await page.fill('[data-testid="bridge-token-input"]', mcp.endpoints.bridgeToken);
        await page.click('[data-testid="bridge-connect-btn"]');
        await waitForBridgeSseConnected(page, 12000);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) >= 1, null, { timeout: 10000 });
        await tier1BridgeChecks.checkMcpStreamZeroEcho(page, mcp, proxy, ws);
      } finally {
        await page.close();
        await proxy.close();
        await mcp.close();
        await safeRmDir(ws);
      }
    },
  },
  {
    id: 'M13_AUTOSAVE_CORRUPT',
    family: 'file',
    sharedOracle: 'Suite04.tier1StorageChecks.checkLocalStorageAutosaveIntegrity',
    expectedErrorRegex: /Autosave payload in localStorage is corrupted/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '10,10');
        await submitCli(page, '10');
        await tier1StorageChecks.checkLocalStorageAutosaveIntegrity(page, { expectedCircleRadius: 10 });
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M14_PAPER_SPACE_ALLOW_DRAW',
    family: 'view',
    sharedOracle: 'Suite02.tier1CadChecks.checkPaperSpacePickNoOp',
    expectedErrorRegex: /Paper Space click mutated model entities/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await startBlankDrawing(page);
        const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await tier1CadChecks.checkPaperSpacePickNoOp(page, { canvasBox });
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M15_LOCKED_LAYER_DELETE',
    family: 'layers',
    sharedOracle: 'Suite02.tier1CadChecks.checkLockedLayerProtection',
    expectedErrorRegex: /ERASE deleted an entity on locked layer LOCKED_GRID/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
        const manifest = verifyPackFixtureHash(pack2Dir);
        await page.setInputFiles('[data-testid="file-open-input"]', path.join(pack2Dir, manifest.fixture.file));
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });
        await tier1CadChecks.checkLockedLayerProtection(page);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M16_CONSTRAINT_DEADEND_DISABLED',
    family: 'ux_workflow',
    sharedOracle: 'Suite08.tier1WorkflowChecks.checkConstraintsNotDeadEnd',
    expectedErrorRegex: /Verb-first dead-end modal detected in Constraints|Constraints primary CTA is disabled/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await tier1WorkflowChecks.checkConstraintsNotDeadEnd(page);
      } finally {
        await page.close();
      }
    },
  },
  {
    id: 'M17_NEST_SILENT_ZERO',
    family: 'ux_workflow',
    sharedOracle: 'Suite08.tier1WorkflowChecks.checkNestSilentZeroRejected',
    expectedErrorRegex: /Nesting silently closed on 0 closed profiles|Nesting missing actionable 0-profile error/i,
    run: async (ctx, url, expectedMutantId) => {
      const page = await ctx.newPage();
      try {
        await attachDesk2dPageGuards(page);
        await openAndVerifyMutant(page, url, expectedMutantId);
        await tier1WorkflowChecks.checkNestSilentZeroRejected(page);
      } finally {
        await page.close();
      }
    },
  },
];

export async function runMutantGate({ releaseCandidate = false } = {}) {
  console.log(`\n=== Single-Build ${MUTANT_CHECKS.length}-Mutant Empirical Oracle KPI Gate (dist-mutants, ${MUTANT_CHECKS.length}/${MUTANT_CHECKS.length} Shared Tier 1 Oracles) ===`);
  const verifiedBuild = verifyBuildManifestArtifacts(['mutants', 'agent'], { requireLiveWorktreeMatch: releaseCandidate });
  const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-mutants') });
  const browser = await launchEdgeBrowser({ headless: true });
  const verInfo = readAppVersionInfo();
  const report = {
    startedAt: new Date().toISOString(),
    appVersion: verInfo.appVersion,
    gitBranch: verInfo.gitBranch,
    releaseCandidate,
    provenance: {
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      buildWorktreeFingerprint: verifiedBuild.manifest.worktreeFingerprint,
      liveWorktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      staleProfiles: verifiedBuild.staleProfiles,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
      artifactHashesVerified: true,
    },
    baselineFalseAnomalies: 0,
    invalidKills: 0,
    killed: 0,
    total: MUTANT_CHECKS.length,
    results: [],
  };

  try {
    for (const m of MUTANT_CHECKS) {
      const dpr = m.dpr ?? 1;
      // 1. Unmutated baseline MUST PASS (0.0% false-anomaly rate!)
      const ctxBase = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: dpr, acceptDownloads: true });
      let baseOk = true;
      let baseErr = null;
      try {
        await m.run(ctxBase, `${srv.baseUrl}/`, null);
      } catch (err) {
        baseOk = false;
        baseErr = err?.message || String(err);
        report.baselineFalseAnomalies += 1;
      } finally {
        await ctxBase.close();
      }

      // 2. Mutated run (`?mutant=<id>`) MUST activate mutant AND fail with an error matching `expectedErrorRegex`!
      const ctxMut = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: dpr, acceptDownloads: true });
      let killed = false;
      let invalidKill = false;
      let killReason = null;
      try {
        await m.run(ctxMut, `${srv.baseUrl}/?mutant=${encodeURIComponent(m.id)}`, m.id);
      } catch (err) {
        killReason = (err?.message || String(err)).split('\n')[0];
        if (/HARNESS_ERROR:|Timeout \d+ms exceeded/i.test(killReason) || !m.expectedErrorRegex.test(killReason)) {
          invalidKill = true;
          report.invalidKills += 1;
        } else {
          killed = true;
        }
      } finally {
        await ctxMut.close();
      }

      if (killed) report.killed += 1;
      const statusTag = !baseOk ? 'FALSE_ANOMALY' : invalidKill ? 'INVALID_KILL' : killed ? 'KILLED' : 'SURVIVED';
      console.log(`  [${statusTag.padEnd(13)}] ${m.id} (${m.family}) ${killReason ? '— ' + killReason.slice(0, 95) : baseErr || ''}`);
      report.results.push({
        id: m.id,
        family: m.family,
        sharedOracle: m.sharedOracle,
        baseOk,
        killed,
        invalidKill,
        expectedErrorRegex: m.expectedErrorRegex.source,
        baseErr,
        killReason,
      });
    }
  } finally {
    await browser.close();
    await srv.close();
  }

  report.killRate = report.killed / report.total;
  report.falseAnomalyRate = report.baselineFalseAnomalies / report.total;
  const provenanceOk = !releaseCandidate || verifiedBuild.worktreeMatchesBuild;
  const uxWorkflowMutants = report.results.filter((r) => r.family === 'ux_workflow');
  const uxWorkflowOk =
    uxWorkflowMutants.length > 0 && uxWorkflowMutants.every((r) => r.baseOk && r.killed && !r.invalidKill);
  report.ok =
    report.baselineFalseAnomalies === 0 &&
    report.invalidKills === 0 &&
    report.killed >= report.total - 1 &&
    // The global allowance must never hide an undetected file integrity defect.
    report.results.some((r) => r.id === 'M09_DWG_UNDECLARED_DROP' && r.killed) &&
    report.results.every((r) => r.family !== 'file' || r.killed) &&
    uxWorkflowOk &&
    provenanceOk;

  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const outPath = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_mutants-kpi.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  appendHistoryEntry({
    executedAt: report.startedAt,
    kind: 'mutants',
    appVersion: verInfo.appVersion,
    gitBranch: verInfo.gitBranch,
    commitSha: verifiedBuild.liveProvenance.commitSha,
    gitDirty: verifiedBuild.liveProvenance.gitDirty,
    worktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
    worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
    buildManifestSha256: verifiedBuild.buildManifestSha256,
    releaseCandidate,
    ok: report.ok,
    counts: { KILLED: report.killed, TOTAL: report.total, INVALID: report.invalidKills, FALSE_ANOM: report.baselineFalseAnomalies },
    reportFile: outPath,
    features: report.results.map((r) => ({
      id: `mutant:${r.id}`,
      name: `${r.id} (${r.family}) via ${r.sharedOracle}`,
      area: 'mutation-gate',
      status: r.baseOk && r.killed && !r.invalidKill ? 'PASS' : 'FAIL',
      error: r.baseErr || (r.invalidKill ? r.killReason : null),
    })),
  });
  console.log(
    `[Mutant Gate] ${report.ok ? 'PASS' : 'FAIL'} — Killed ${report.killed}/${report.total} (${(report.killRate * 100).toFixed(1)}%), Invalid Kills: ${report.invalidKills}, False Anomalies: ${report.baselineFalseAnomalies}/${report.total} -> ${outPath}`,
  );
  return { outPath, report };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { report } = await runMutantGate({ releaseCandidate: process.argv.includes('--release-candidate') });
  process.exit(report.ok ? 0 : 1);
}
