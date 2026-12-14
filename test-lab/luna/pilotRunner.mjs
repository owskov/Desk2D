#!/usr/bin/env node
/**
 * 3-Mode Luna (`gpt-6-luna`) Pilot Runner (Modes 2A, 2B, 2C + Real Mutant Canary + 0-LLM 3x Replay).
 *
 * Strict Producer -> Consumer Separation:
 *   - Mission intents, fixture SHA-256 verification, and `oracle.postconditions` are loaded
 *     EXCLUSIVELY from frozen Producer manifests (`pack-02/manifest.json`, `pack-02/manifest-mode2b.json`,
 *     `pack-06/manifest.json`) — NEVER from the Consumer plan JSON!
 *   - Supports BOTH:
 *       1. Recorded `gpt-6-luna` plan (`--plan <file.json>`, defaults to committed
 *          `test-lab/luna/fixtures/gpt6-luna-pilot-plan.json`), recorded honestly as
 *          `executionSource: 'recorded_gpt6_luna_plan'`.
 *       2. Direct live OpenAI-compatible upstream API (`--openai-url <url>` + `OPENAI_API_KEY`),
 *          wired through `chatProxy.mjs` server-side (0 secrets in browser!) and recorded as
 *          `executionSource: 'live_openai_api'`.
 *   - Luna NEVER grades itself: every mission is verified solely by Desk2D Test Lab's
 *     independent geometry/canonical/fiducial oracles and replayed 3x deterministically with 0 LLM calls,
 *     including canonical `.f2d` parity verification across all 3 replay runs!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  safeRmDir,
  SecretRedactor,
  submitCli,
  waitForBridgeSseConnected,
  waitForDesk2dReady,
  waitForPaintRevision,
} from '../harness/browser.mjs';
import { createIsolatedTempDir, spawnMcpServer } from '../harness/mcpClient.mjs';
import { LAB_ROOT, RUNS_DIR, assert } from '../harness/runner.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { PACKS_DIR, collectAllPackHashes, verifyPackFixtureHash } from '../fixtures/producer.mjs';
import { verifyBuildManifestArtifacts } from '../scripts/build-profiles.mjs';
import { diffCanonicalF2d, formatCanonicalDiffs } from '../oracle/canonicalF2d.mjs';
import { calibrateCanvasFiducials } from '../oracle/fiducials.mjs';
import { evaluatePostconditions } from '../oracle/geomInvariants.mjs';
import { startLunaChatProxy } from './chatProxy.mjs';
import { classifyMissionOutcome, LunaGovernance, validateCanaryBatch } from './governance.mjs';
import { LunaUiBridge, replayMode2AActionLog } from './uiBridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');
export const DEFAULT_LUNA_PLAN_PATH = path.join(__dirname, 'fixtures', 'gpt6-luna-pilot-plan.json');

export async function runMode2AMission({
  browser,
  srvUrl,
  plan,
  redactor,
  querySuffix = '',
  executionSource = 'recorded_gpt6_luna_plan',
}) {
  const packDir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
  // Producer-owned manifest + SHA-256 fixture integrity check!
  const manifest = verifyPackFixtureHash(packDir, 'manifest.json');
  const fixturePath = path.join(packDir, manifest.fixture.file);
  const gov = new LunaGovernance(manifest.budget);

  const executeOnce = async (actionsToRun, isReplay = false) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 });
    const page = await context.newPage();
    const guards = await attachDesk2dPageGuards(page, { redactor, nativeDialogPolicy: manifest.nativeDialogPolicy });
    try {
      await page.goto(srvUrl + '/' + querySuffix, { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      await page.setInputFiles('[data-testid="file-open-input"]', fixturePath);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });
      await submitCli(page, 'ZOOM');
      const paintBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
      await submitCli(page, 'E');
      await waitForPaintRevision(page, paintBefore + 1, 0);

      // Independent fiducial calibration MUST succeed at <= 0.50 CSS px — zero silent fallback!
      const cal = await calibrateCanvasFiducials(page, manifest.fiducialsWorld, { paneIdx: 0, maxErrorCssPx: 0.5 });
      assert(cal.ok, `Mode 2A independent PNG fiducial calibration failed: ${cal.error || cal.reason || `maxErrorCssPx=${cal.maxErrorCssPx}`}`);
      const bridgeOpts = {
        governance: isReplay ? new LunaGovernance(manifest.budget) : gov,
        fixtureRegistry: { arch: fixturePath },
        fiducialTransform: cal.transform,
      };

      if (isReplay) {
        const rep = await replayMode2AActionLog(page, guards, actionsToRun, bridgeOpts);
        const f2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
        const oracle = evaluatePostconditions(JSON.parse(f2d).document, manifest.oracle.postconditions);
        return { ok: rep.ok && oracle.ok && guards.telemetry.pageErrors.length === 0, oracle, f2d };
      }

      const bridge = new LunaUiBridge(page, guards, bridgeOpts);
      // Verify ALL protocol concurrency guards explicitly once in pilot!
      const initObs = await bridge.observe({ image: 'cursor_crop_256' });
      assert(Boolean(initObs.imageBase64), 'Mode 2A cursor_crop_256 image should be captured');
      const staleCheck = await bridge.act({ seq: 999, rev: 'stale_rev_xyz', input: { kind: 'cli', text: 'REGEN' } });
      assert(staleCheck.status === 'stale_rev', `Expected stale_rev guard, got ${staleCheck.status}`);

      let seq = 1;
      for (const input of actionsToRun) {
        const obs = await bridge.observe({ image: 'none' });
        let res;
        if (seq === 1) {
          // Verify synchronous in-flight duplicate-seq lock via two concurrent `act()` calls!
          const [first, concurrentDup] = await Promise.all([
            bridge.act({ seq, rev: obs.rev, input }),
            bridge.act({ seq, rev: obs.rev, input }),
          ]);
          assert(
            concurrentDup.status === 'in_flight_duplicate',
            `Expected concurrent duplicate seq 1 to return in_flight_duplicate, got ${concurrentDup.status}`,
          );
          res = first;
        } else {
          res = await bridge.act({ seq, rev: obs.rev, input });
          if (res.status === 'stale_rev' && res.rev) {
            res = await bridge.act({ seq, rev: res.rev, input });
          }
        }
        if (res.status !== 'ok') {
          return {
            ok: false,
            failedAtSeq: seq,
            res,
            actionLog: bridge.actionLog,
            f2d: await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()),
            oracle: { ok: false, failures: [res.error || res.reason || res.status] },
          };
        }
        // Verify idempotent completed-seq cache + conflicting-payload rejection on step 1!
        if (seq === 1) {
          const dupSame = await bridge.act({ seq: 1, rev: obs.rev, input });
          assert(dupSame.status === 'ok' && dupSame.seq === 1, 'Identical duplicate seq should return cached result');
          const dupDiff = await bridge.act({ seq: 1, rev: obs.rev, input: { kind: 'cli', text: 'REGEN' } });
          assert(dupDiff.status === 'seq_payload_conflict', `Different payload for completed seq 1 must reject: ${dupDiff.status}`);
        }
        seq++;
      }
      const finObs = await bridge.observe({ image: 'none' });
      await bridge.finish({ rev: finObs.rev });

      const f2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const oracle = evaluatePostconditions(JSON.parse(f2d).document, manifest.oracle.postconditions);
      return {
        ok: oracle.ok && guards.telemetry.consoleErrors.length === 0 && guards.telemetry.pageErrors.length === 0,
        oracle,
        f2d,
        actionLog: bridge.actionLog,
        fiducialMaxErrPx: Number(cal.maxErrorCssPx.toFixed(3)),
      };
    } finally {
      await context.close();
    }
  };

  if (plan.tokenUsage) gov.recordTokenUsage(plan.tokenUsage);
  let primary;
  let primaryHarnessError = false;
  try {
    primary = await executeOnce(plan.mode2A.actions, false);
  } catch (err) {
    primaryHarnessError = true;
    primary = {
      ok: false,
      harnessError: err?.message || String(err),
      oracle: { ok: false, failures: [`Harness error: ${err?.message || String(err)}`] },
      f2d: null,
      actionLog: [],
      fiducialMaxErrPx: null,
    };
  }

  // Mandatory 0-LLM 3x Deterministic Replay + canonical .f2d parity across all 3 runs!
  // If primary failed before logging actions (e.g. harness timeout), replay from the recorded plan steps (never an empty trace!).
  const replayActionSource =
    primary.actionLog && primary.actionLog.length > 0
      ? primary.actionLog
      : (plan.mode2A.actions || []).map((input, idx) => ({ seq: idx + 1, input }));
  const replays = [];
  for (let i = 0; i < 3; i++) {
    try {
      const r = await executeOnce(replayActionSource, true);
      const parity = primary.f2d && r.f2d ? diffCanonicalF2d(primary.f2d, r.f2d) : { ok: false, diffs: ['missing .f2d'] };
      replays.push({
        run: i + 1,
        ok: r.ok && parity.ok,
        canonicalParityOk: parity.ok,
        failures: [...(r.oracle?.failures || []), ...(parity.ok ? [] : [formatCanonicalDiffs(parity.diffs, 3)])],
      });
    } catch (err) {
      replays.push({ run: i + 1, ok: false, canonicalParityOk: false, failures: [`Replay harness error: ${err?.message || String(err)}`] });
    }
  }
  // Wire `referenceOracleOk`: when primary fails deterministically, verify whether the product build itself
  // preserves the Producer fixture's baseline invariants (distinguishes 'operator' plan mistakes from 'product' bugs!).
  let referenceOracleOk = primary.ok ? true : null;
  if (!primary.ok && !primaryHarnessError) {
    const refCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const refPage = await refCtx.newPage();
    try {
      await attachDesk2dPageGuards(refPage, { redactor, nativeDialogPolicy: manifest.nativeDialogPolicy });
      await refPage.goto(srvUrl + '/' + querySuffix, { waitUntil: 'load' });
      await waitForDesk2dReady(refPage, { requireTestHooks: true });
      await refPage.setInputFiles('[data-testid="file-open-input"]', fixturePath);
      await refPage.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });
      const refF2d = await refPage.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const refCheck = evaluatePostconditions(JSON.parse(refF2d).document, [
        { kind: 'layerExists', name: 'FROZEN_NOTES', frozen: true },
        { kind: 'entityCount', type: 'line', layer: 'LOCKED_GRID', eq: 1 },
        { kind: 'geom', select: { type: 'polyline', layer: 'WALLS' }, predicate: 'area', value: 48000, tol: 1e-2, quantifier: 'all' },
      ]);
      referenceOracleOk = refCheck.ok;
    } catch {
      referenceOracleOk = false;
    } finally {
      await refCtx.close();
    }
  }
  const replayPasses = replays.filter((r) => r.ok).length;
  return {
    mode: '2A_UI_Consumer',
    executionSource,
    producerManifest: manifest.taskId,
    fixtureSha256: manifest.fixture.sha256,
    model: plan.model || 'gpt-6-luna',
    oracleOk: primary.ok,
    referenceOracleOk,
    oracleFailures: primary.oracle?.failures || [],
    fiducialMaxErrPx: primary.fiducialMaxErrPx,
    pointerActionsExecuted: (primary.actionLog || []).filter((a) => ['pick_world', 'pick_screen', 'hover_world', 'grip', 'drag_box'].includes(a.input?.kind)).length,
    replayPasses,
    replayTotal: 3,
    replays,
    classification: classifyMissionOutcome({
      oracleOk: primary.ok,
      replayPasses,
      replayTotal: 3,
      harnessError: primaryHarnessError,
      abortReason: primary.operatorError ? `operator: ${primary.operatorError}` : gov.abortReason,
      referenceOracleOk,
    }),
    governance: gov.snapshot(),
    actionLog: primary.actionLog,
  };
}

export async function runMode2BMission({
  browser,
  srvUrl,
  plan,
  redactor,
  executionSource = 'recorded_gpt6_luna_plan',
}) {
  const packDir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
  // Producer-owned Mode 2B manifest + SHA-256 fixture integrity check — NEVER read postconditions from Consumer plan!
  const manifest = verifyPackFixtureHash(packDir, 'manifest-mode2b.json');
  const fixturePath = path.join(packDir, manifest.fixture.file);
  const gov = new LunaGovernance(manifest.budget);

  const executeOnce = async (toolCalls, isReplay = false) => {
    const ws = createIsolatedTempDir('desk2d-luna-2b-');
    const mcp = await spawnMcpServer({ transport: 'stdio', workspaceDir: ws, enableBridge: true, bridgePort: 0, redactor });
    const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await context.newPage();
    const guards = await attachDesk2dPageGuards(page, { redactor });
    const runGov = isReplay ? new LunaGovernance(manifest.budget) : gov;
    const executedLog = [];

    try {
      await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
      await page.goto(srvUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      await page.setInputFiles('[data-testid="file-open-input"]', fixturePath);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });

      // Connect real Edge tab to real MCP server Live Bridge!
      await page.click('[data-testid="ribbon-ai"]');
      await page.click('[data-testid="ai-bridge-toggle"]');
      await page.fill('[data-testid="bridge-url-input"]', mcp.endpoints.bridgeUrl);
      await page.fill('[data-testid="bridge-token-input"]', mcp.endpoints.bridgeToken);
      await page.click('[data-testid="bridge-connect-btn"]');
      await waitForBridgeSseConnected(page, 15000);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) >= 1, null, { timeout: 10000 });

      // Collaborative Handoff Step 1: UI selects entities so Luna MCP reads live selection via `cad_get_ui_context`
      await submitCli(page, 'SELECTALL');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length > 0, null, { timeout: 5000 });
      // Wait causally until Bridge server actually receives the browser's updated selection context
      const selDeadline = Date.now() + 6000;
      while (Date.now() < selDeadline) {
        const probe = await mcp.callTool('cad_get_ui_context', { sessionId: 'default' });
        const parsedProbe = (() => {
          try {
            return JSON.parse(probe?.result?.content?.[0]?.text || '{}');
          } catch {
            return {};
          }
        })();
        const probeSel = parsedProbe?.data?.selectedIds ?? parsedProbe?.uiContext?.selectedIds ?? parsedProbe?.selectedIds ?? [];
        if (Array.isArray(probeSel) && probeSel.length > 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      // Step 2: Execute Luna's MCP tool calls live against real `mcp-server.mjs`!
      const docRevBeforeMcpTools = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      let sawLiveSelection = false;
      for (const tc of toolCalls) {
        const bud = runGov.consumeActions(1);
        if (!bud.ok) throw new Error(bud.reason);
        const res = await mcp.callTool(tc.name, tc.arguments);
        const isErr = Boolean(res?.result?.isError);
        const txt = res?.result?.content?.[0]?.text || '';
        executedLog.push({ name: tc.name, arguments: tc.arguments, isError: isErr });
        if (isErr) {
          return {
            ok: false,
            operatorError: `MCP tool ${tc.name} returned error: ${txt.slice(0, 240)}`,
            sawLiveSelection,
            parityOk: false,
            parityDiffs: [],
            undoWorked: false,
            f2d: null,
            oracle: { ok: false, failures: [`MCP tool ${tc.name} failed: ${txt.slice(0, 240)}`] },
            executedLog,
          };
        }
        if (tc.name === 'cad_get_ui_context') {
          const parsedCtx = (() => {
            try {
              return JSON.parse(txt);
            } catch {
              return {};
            }
          })();
          const selArr = parsedCtx?.data?.selectedIds ?? parsedCtx?.uiContext?.selectedIds ?? parsedCtx?.selectedIds ?? [];
          sawLiveSelection = Array.isArray(selArr) && selArr.length > 0;
        }
      }

      // Causal wait for Live Bridge SSE convergence into Edge browser!
      // On convergence timeout, continue to export/parity/oracle so missing Bridge effects evaluate cleanly via oracle + reference check!
      const converged = await page
        .waitForFunction(
          (r) => window.__DESK2D_TEST__.getStateSummary().docRevision > r && (window.__DESK2D_TEST__.getStateSummary().entityCountsByLayer?.MCP_PILOT ?? 0) >= 2,
          docRevBeforeMcpTools,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false);
      await page.keyboard.press('Escape');

      // Verify exact MCP <-> Browser `.f2d` parity!
      const mcpExport = await mcp.callTool('cad_save_or_export', { sessionId: 'default', format: 'f2d', path: 'mcp-final.f2d' });
      assert(!mcpExport?.result?.isError, `MCP export failed: ${JSON.stringify(mcpExport)}`);
      const mcpF2d = fs.readFileSync(path.join(ws, 'mcp-final.f2d'), 'utf8');
      const browserF2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const parity = diffCanonicalF2d(mcpF2d, browserF2d);

      // Evaluate EXCLUSIVELY against Producer-owned postconditions!
      const oracle = evaluatePostconditions(JSON.parse(browserF2d).document, manifest.oracle.postconditions);
      if (!converged) {
        oracle.ok = false;
        oracle.failures = ['Live Bridge SSE convergence timed out before expected MCP_PILOT entities arrived', ...(oracle.failures || [])];
      }

      // Verify 1-step Ctrl+Z / U in browser cleanly reverts last MCP mutation (causal docRevision wait)!
      const countBeforeUndo = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
      const revBeforeUndo = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      await submitCli(page, 'U');
      await page
        .waitForFunction((r) => window.__DESK2D_TEST__.getStateSummary().docRevision > r, revBeforeUndo, { timeout: 6000 })
        .catch(() => {});
      const countAfterUndo = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);

      return {
        ok: converged && sawLiveSelection && parity.ok && oracle.ok && countAfterUndo < countBeforeUndo && guards.telemetry.pageErrors.length === 0,
        sawLiveSelection,
        parityOk: parity.ok,
        parityDiffs: parity.diffs.slice(0, 3),
        undoWorked: countAfterUndo < countBeforeUndo,
        f2d: browserF2d,
        oracle,
        executedLog,
      };
    } finally {
      await context.close();
      await mcp.close();
      await safeRmDir(ws);
    }
  };

  if (plan.mode2B.tokenUsage) gov.recordTokenUsage(plan.mode2B.tokenUsage);
  let primary;
  let primaryHarnessError = false;
  try {
    primary = await executeOnce(plan.mode2B.toolCalls, false);
  } catch (err) {
    primaryHarnessError = true;
    primary = {
      ok: false,
      sawLiveSelection: false,
      parityOk: false,
      undoWorked: false,
      f2d: null,
      oracle: { ok: false, failures: [`Harness error: ${err?.message || String(err)}`] },
      executedLog: [],
    };
  }
  const replays = [];
  for (let i = 0; i < 3; i++) {
    try {
      const r = await executeOnce(plan.mode2B.toolCalls, true);
      const replayParity = primary.f2d && r.f2d ? diffCanonicalF2d(primary.f2d, r.f2d) : { ok: false, diffs: ['missing .f2d'] };
      replays.push({
        run: i + 1,
        ok: r.ok && replayParity.ok,
        parityOk: r.parityOk,
        canonicalParityOk: replayParity.ok,
        failures: [...(r.oracle?.failures || []), ...(replayParity.ok ? [] : [formatCanonicalDiffs(replayParity.diffs, 3)])],
      });
    } catch (err) {
      replays.push({ run: i + 1, ok: false, parityOk: false, canonicalParityOk: false, failures: [`Replay harness error: ${err?.message || String(err)}`] });
    }
  }
  // Wire mode-specific `referenceOracleOk` for Mode 2B: actually exercise the Live Bridge MCP -> Edge SSE -> parity path
  // whenever primary fails (including reproducible convergence timeouts!) so Bridge regressions classify as 'product'!
  let referenceOracleOk = primary.ok ? true : null;
  if (!primary.ok) {
    const refWs = createIsolatedTempDir('desk2d-luna-2b-ref-');
    const refMcp = await spawnMcpServer({ transport: 'stdio', workspaceDir: refWs, enableBridge: true, bridgePort: 0, redactor });
    const refCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const refPage = await refCtx.newPage();
    try {
      await attachDesk2dPageGuards(refPage, { redactor });
      await refPage.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
      await refPage.goto(srvUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(refPage, { requireTestHooks: true });
      await refPage.setInputFiles('[data-testid="file-open-input"]', fixturePath);
      await refPage.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 12, null, { timeout: 10000 });
      await refPage.click('[data-testid="ribbon-ai"]');
      await refPage.click('[data-testid="ai-bridge-toggle"]');
      await refPage.fill('[data-testid="bridge-url-input"]', refMcp.endpoints.bridgeUrl);
      await refPage.fill('[data-testid="bridge-token-input"]', refMcp.endpoints.bridgeToken);
      await refPage.click('[data-testid="bridge-connect-btn"]');
      await waitForBridgeSseConnected(refPage, 15000);
      await refPage.waitForFunction(() => (window.__DESK2D_TEST__.getBridgeState().serverVersion ?? 0) >= 1, null, { timeout: 10000 });
      const revBefore = await refPage.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      const addRes = await refMcp.callTool('cad_add_entities', {
        sessionId: 'default',
        entities: [{ type: 'circle', center: { x: 250, y: 120 }, radius: 10, layer: '0' }],
      });
      if (addRes?.result?.isError) throw new Error('Reference MCP add failed');
      await refPage.waitForFunction((r) => window.__DESK2D_TEST__.getStateSummary().docRevision > r, revBefore, { timeout: 8000 });
      await refMcp.callTool('cad_save_or_export', { sessionId: 'default', format: 'f2d', path: 'ref.f2d' });
      const refMcpF2d = fs.readFileSync(path.join(refWs, 'ref.f2d'), 'utf8');
      const refBrowserF2d = await refPage.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const refParity = diffCanonicalF2d(refMcpF2d, refBrowserF2d);
      const refBase = evaluatePostconditions(JSON.parse(refBrowserF2d).document, [
        { kind: 'layerExists', name: 'FROZEN_NOTES', frozen: true },
        { kind: 'entityCount', type: 'line', layer: 'LOCKED_GRID', eq: 1 },
      ]);
      referenceOracleOk = refParity.ok && refBase.ok;
    } catch {
      referenceOracleOk = false;
    } finally {
      await refCtx.close();
      await refMcp.close();
      await safeRmDir(refWs);
    }
  }
  const replayPasses = replays.filter((r) => r.ok).length;
  return {
    mode: '2B_External_MCP_Copilot',
    executionSource,
    producerManifest: manifest.taskId,
    fixtureSha256: manifest.fixture.sha256,
    model: plan.model || 'gpt-6-luna',
    oracleOk: primary.ok,
    referenceOracleOk,
    sawLiveSelection: primary.sawLiveSelection,
    parityOk: primary.parityOk,
    undoWorked: primary.undoWorked,
    oracleFailures: primary.oracle?.failures || [],
    replayPasses,
    replayTotal: 3,
    replays,
    classification: classifyMissionOutcome({
      oracleOk: primary.ok,
      replayPasses,
      replayTotal: 3,
      harnessError: primaryHarnessError,
      abortReason: primary.operatorError ? `operator: ${primary.operatorError}` : gov.abortReason,
      referenceOracleOk,
    }),
    governance: gov.snapshot(),
    toolCallsLog: primary.executedLog,
  };
}

function normalizeOpenAiCompletionEnvelope(raw, idx) {
  if (raw && Array.isArray(raw.choices)) {
    const fixedChoices = raw.choices.map((ch, ci) => {
      const msg = ch?.message ? { ...ch.message } : { role: 'assistant', content: null };
      if (Array.isArray(msg.tool_calls)) {
        msg.tool_calls = msg.tool_calls.map((tc, ti) => ({
          id: tc.id || `call_${idx}_${ci}_${ti}`,
          type: tc.type || 'function',
          ...tc,
        }));
      }
      return { index: ci, ...ch, message: msg };
    });
    return { id: raw.id || `chatcmpl_luna_${idx}`, object: 'chat.completion', ...raw, choices: fixedChoices };
  }
  const msg = raw?.message ? { ...raw.message } : { role: 'assistant', content: null };
  if (Array.isArray(msg.tool_calls)) {
    msg.tool_calls = msg.tool_calls.map((tc, ti) => ({
      id: tc.id || `call_${idx}_0_${ti}`,
      type: tc.type || 'function',
      ...tc,
    }));
  }
  return {
    id: raw?.id || `chatcmpl_luna_${idx}`,
    object: 'chat.completion',
    choices: [{ index: 0, finish_reason: raw?.finish_reason || 'stop', message: msg }],
    ...(raw?.usage ? { usage: raw.usage } : {}),
  };
}

export async function runMode2CMission({
  browser,
  srvUrl,
  plan,
  redactor,
  openaiUrl = null,
  openaiApiKey = null,
  executionSource = 'recorded_gpt6_luna_plan',
}) {
  // Producer-owned Mode 2C manifest verified against `packs.lock.json` — NEVER read prompt or expectedPostconditions from Consumer plan!
  const packDir = path.join(PACKS_DIR, 'pack-06-luna-mode2c-plate');
  const manifest = verifyPackFixtureHash(packDir, 'manifest.json');
  const gov = new LunaGovernance(manifest.budget);
  const liveUpstreamUrl = openaiUrl ? openaiUrl.replace(/\/+$/, '') : null;
  if (openaiApiKey) redactor.register(openaiApiKey);

  const executeOnce = async (completions, isReplay = false) => {
    const runGov = isReplay ? new LunaGovernance(manifest.budget) : gov;
    let stepIdx = 0;
    const normalized = Array.isArray(completions) ? completions.map((c, i) => normalizeOpenAiCompletionEnvelope(c, i)) : [];

    const proxy = await startLunaChatProxy({
      allowedOrigin: new URL(srvUrl).origin,
      governance: runGov,
      redactor,
      lockedModel: 'gpt-6-luna',
      ...(isReplay
        ? { replayCompletions: normalized }
        : liveUpstreamUrl
          ? {
              upstreamHandler: async (sanitizedReq) => {
                const headers = { 'Content-Type': 'application/json' };
                if (openaiApiKey) headers.Authorization = `Bearer ${openaiApiKey}`;
                const resp = await fetch(`${liveUpstreamUrl}/chat/completions`, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify(sanitizedReq),
                });
                if (!resp.ok) {
                  const errText = await resp.text().catch(() => '');
                  throw new Error(`Live upstream ${resp.status}: ${errText.slice(0, 200)}`);
                }
                return resp.json();
              },
            }
          : {
              upstreamHandler: async () => {
                if (stepIdx >= normalized.length) throw new Error('Completion script exhausted');
                return normalized[stepIdx++];
              },
            }),
    });

    const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await context.newPage();
    const guards = await attachDesk2dPageGuards(page, { redactor });
    try {
      await page.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
      await page.goto(srvUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });

      await page.evaluate(
        ({ baseUrl, tok }) => {
          localStorage.setItem(
            'free2dcad_ai_settings_v1',
            JSON.stringify({
              preset: 'custom',
              baseUrl,
              model: 'gpt-6-luna',
              includeSelection: true,
              attachVisionSnapshot: false,
              autoSpeak: false,
              voiceLang: 'en-US',
              useWhisperFallback: false,
            }),
          );
          sessionStorage.setItem(
            'free2dcad_ai_api_keys_by_origin_v1',
            JSON.stringify({ [new URL(baseUrl).origin]: tok }),
          );
        },
        { baseUrl: proxy.baseUrl, tok: proxy.syntheticToken },
      );
      await page.reload({ waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });

      // Start fresh blank tab so entity counts are deterministic!
      await page.click('[data-testid="ribbon-new"]');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 6000 });

      await page.click('[data-testid="ribbon-ai"]');
      await page.fill('[data-testid="ai-prompt-input"]', manifest.intent);
      await page.click('[data-testid="ai-send-btn"]');

      // Wait for an assistant reply to finish (non-working `.ai-msg-assistant`) before checking entities,
      // so missing tool effects cleanly evaluate via the independent oracle + Mode 2C reference check!
      await page
        .waitForFunction(
          () => document.querySelectorAll('.ai-msg-assistant:not(.ai-msg-working)').length > 0 && !document.querySelector('.ai-msg-working'),
          null,
          { timeout: 25000 },
        )
        .catch(() => {});
      await page
        .waitForFunction(
          (minEnts) => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= minEnts,
          manifest.expectedMinEntities ?? 2,
          { timeout: 3000 },
        )
        .catch(() => {});

      const f2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const ls = await page.evaluate(() => JSON.stringify(localStorage));
      assert(!f2d.includes(proxy.syntheticToken) && !ls.includes(proxy.syntheticToken), 'Proxy token leaked into .f2d or localStorage!');
      if (openaiApiKey) {
        assert(!f2d.includes(openaiApiKey) && !ls.includes(openaiApiKey), 'Upstream OPENAI_API_KEY leaked into browser!');
      }

      // Evaluate EXCLUSIVELY against Producer-owned postconditions!
      const oracle = evaluatePostconditions(JSON.parse(f2d).document, manifest.oracle.postconditions);
      return {
        ok: oracle.ok && guards.telemetry.pageErrors.length === 0,
        oracle,
        f2d,
        capturedCompletions: proxy.capturedCompletions,
        actionsCountedAtProxy: runGov.actionsUsed,
      };
    } finally {
      await context.close();
      await proxy.close();
    }
  };

  let primary;
  let primaryHarnessError = false;
  try {
    primary = await executeOnce(plan?.mode2C?.completions || [], false);
  } catch (err) {
    primaryHarnessError = true;
    primary = {
      ok: false,
      oracle: { ok: false, failures: [`Harness error: ${err?.message || String(err)}`] },
      f2d: null,
      capturedCompletions: [],
      actionsCountedAtProxy: gov.actionsUsed,
    };
  }
  // 0-LLM 3x Chat-Boundary Replay serving captured sanitized completions through proxy + canonical .f2d parity!
  // If primary failed before capturing completions (e.g. timeout), replay from the recorded plan completions (never empty []).
  const replayCompletionSource =
    primary.capturedCompletions && primary.capturedCompletions.length > 0
      ? primary.capturedCompletions
      : plan?.mode2C?.completions || [];
  const replays = [];
  for (let i = 0; i < 3; i++) {
    try {
      const r = await executeOnce(replayCompletionSource, true);
      const replayParity = primary.f2d && r.f2d ? diffCanonicalF2d(primary.f2d, r.f2d) : { ok: false, diffs: ['missing .f2d'] };
      replays.push({
        run: i + 1,
        ok: r.ok && replayParity.ok,
        canonicalParityOk: replayParity.ok,
        actionsCountedAtProxy: r.actionsCountedAtProxy,
        failures: [...(r.oracle?.failures || []), ...(replayParity.ok ? [] : [formatCanonicalDiffs(replayParity.diffs, 3)])],
      });
    } catch (err) {
      replays.push({ run: i + 1, ok: false, canonicalParityOk: false, actionsCountedAtProxy: 0, failures: [`Replay harness error: ${err?.message || String(err)}`] });
    }
  }
  // Wire mode-specific `referenceOracleOk` for Mode 2C: exercise the actual built-in AiAssistantPanel tool-call path
  // via `startLunaChatProxy` whenever primary fails (including timeouts!) so AiAssistantPanel regressions classify as 'product'!
  let referenceOracleOk = primary.ok ? true : null;
  if (!primary.ok) {
    const refCompletions = [
      {
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          tool_calls: [
            {
              type: 'function',
              function: {
                name: 'cad_add_entities',
                arguments: JSON.stringify({
                  entities: [
                    { type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }], closed: true },
                    { type: 'circle', center: { x: 60, y: 40 }, radius: 12 },
                  ],
                }),
              },
            },
          ],
        },
      },
      { finish_reason: 'stop', message: { role: 'assistant', content: 'Reference plate created.' } },
    ];
    try {
      const refRun = await executeOnce(refCompletions, true);
      referenceOracleOk = Boolean(refRun.ok);
    } catch {
      referenceOracleOk = false;
    }
  }
  const replayPasses = replays.filter((r) => r.ok).length;
  return {
    mode: '2C_BuiltIn_AiAssistantPanel',
    executionSource: liveUpstreamUrl ? 'live_openai_api' : executionSource,
    producerManifest: manifest.taskId,
    model: plan?.model || 'gpt-6-luna',
    oracleOk: primary.ok,
    referenceOracleOk,
    actionsCountedAtProxy: primary.actionsCountedAtProxy,
    oracleFailures: primary.oracle?.failures || [],
    replayPasses,
    replayTotal: 3,
    replays,
    classification: classifyMissionOutcome({
      oracleOk: primary.ok,
      replayPasses,
      replayTotal: 3,
      harnessError: primaryHarnessError,
      abortReason: primary.operatorError ? `operator: ${primary.operatorError}` : gov.abortReason,
      referenceOracleOk,
    }),
    governance: gov.snapshot(),
    capturedCompletions: primary.capturedCompletions,
  };
}

export async function runFullPilot(plan, { openaiUrl = null, openaiApiKey = null } = {}) {
  const verifiedBuild = verifyBuildManifestArtifacts(['v1-test', 'v2-test', 'mutants', 'agent']);
  const fixturePackHashes = collectAllPackHashes();
  const redactor = new SecretRedactor();
  if (openaiApiKey) redactor.register(openaiApiKey);
  const srvV1Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
  const srvV2Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v2-test') });
  const srvMutants = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-mutants') });
  const browser = await launchEdgeBrowser({ headless: true });

  const planSource = 'recorded_gpt6_luna_plan';
  const mode2CSource = openaiUrl ? 'live_openai_api' : planSource;

  try {
    console.log('\n=== Desk2D 3-Mode Luna Pilot (Modes 2A, 2B, 2C + Real Mutant Canary + 0-LLM 3x Replay) ===');
    const m2a = await runMode2AMission({ browser, srvUrl: srvV1Test.baseUrl, plan, redactor, executionSource: planSource });
    console.log(`  [Mode 2A] source=${m2a.executionSource} oracle=${m2a.oracleOk ? 'PASS' : 'FAIL'} replay=${m2a.replayPasses}/3 actions=${m2a.governance.actionsUsed} class=${m2a.classification}`);
    const m2b = await runMode2BMission({ browser, srvUrl: srvV2Test.baseUrl, plan, redactor, executionSource: planSource });
    console.log(`  [Mode 2B] source=${m2b.executionSource} oracle=${m2b.oracleOk ? 'PASS' : 'FAIL'} parity=${m2b.parityOk} undo=${m2b.undoWorked} replay=${m2b.replayPasses}/3 class=${m2b.classification}`);
    const m2c = await runMode2CMission({
      browser,
      srvUrl: srvV2Test.baseUrl,
      plan,
      redactor,
      openaiUrl,
      openaiApiKey,
      executionSource: mode2CSource,
    });
    console.log(`  [Mode 2C] source=${m2c.executionSource} oracle=${m2c.oracleOk ? 'PASS' : 'FAIL'} proxyToolCalls=${m2c.actionsCountedAtProxy} replay=${m2c.replayPasses}/3 class=${m2c.classification}`);

    // Real Empirical Mutant Canary (0-LLM): execute Mode 2A against dist-mutants/?mutant=M08_LAYER_FREEZE_DROP
    // and prove the independent Producer oracle specifically catches the seeded FROZEN_NOTES layer freeze drop
    // AND classifies it as 'product' (because referenceOracleOk=false on the mutated build)!
    const mutantCanary = await runMode2AMission({
      browser,
      srvUrl: srvMutants.baseUrl,
      plan,
      redactor,
      querySuffix: '?mutant=M08_LAYER_FREEZE_DROP',
      executionSource: 'mutant_canary_replay',
    });
    const canaryMatchedExpectedFailure =
      !mutantCanary.oracleOk &&
      mutantCanary.referenceOracleOk === false &&
      mutantCanary.classification === 'product' &&
      (mutantCanary.oracleFailures || []).some((f) => /FROZEN_NOTES/i.test(f) && /frozen/i.test(f));
    console.log(
      `  [Canary M08] oracleOk=${mutantCanary.oracleOk} refOk=${mutantCanary.referenceOracleOk} class=${mutantCanary.classification} matchedFrozenNotes=${canaryMatchedExpectedFailure} failures=${JSON.stringify(mutantCanary.oracleFailures)}`,
    );
    const canaryCheck = validateCanaryBatch([
      { taskId: 'canary-known-pass-mode2a', kind: 'known_pass', oracleOk: m2a.oracleOk },
      { taskId: 'canary-known-bug-M08', kind: 'known_bug', oracleOk: !canaryMatchedExpectedFailure },
    ]);

    const allOk =
      m2a.oracleOk &&
      m2a.replayPasses === 3 &&
      m2b.oracleOk &&
      m2b.replayPasses === 3 &&
      m2c.oracleOk &&
      m2c.replayPasses === 3 &&
      canaryCheck.ok;
    const verInfo = readAppVersionInfo();
    const report = redactor.redactObject({
      executedAt: new Date().toISOString(),
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      model: plan.model || 'gpt-6-luna',
      executionSource: openaiUrl ? 'hybrid_recorded_plan_and_live_openai_mode2c' : planSource,
      releaseCandidate: false,
      ok: allOk,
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
        packsLockSha256: fixturePackHashes.packsLockSha256,
      },
      canaryCheck,
      canaryMatchedExpectedFailure,
      canaryClassification: mutantCanary.classification,
      canaryReferenceOracleOk: mutantCanary.referenceOracleOk,
      canaryMutantFailures: mutantCanary.oracleFailures,
      missions: { mode2A: m2a, mode2B: m2b, mode2C: m2c },
    });

    fs.mkdirSync(RUNS_DIR, { recursive: true });
    const outPath = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_luna-3mode-pilot.json`);
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    appendHistoryEntry(
      {
        executedAt: report.executedAt,
        kind: 'luna_pilot',
        appVersion: verInfo.appVersion,
        gitBranch: verInfo.gitBranch,
        commitSha: verifiedBuild.liveProvenance.commitSha,
        gitDirty: verifiedBuild.liveProvenance.gitDirty,
        worktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
        worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
        buildManifestSha256: verifiedBuild.buildManifestSha256,
        releaseCandidate: false,
        ok: allOk,
        summaryNote: `2A:${m2a.replayPasses}/3 2B:${m2b.replayPasses}/3 2C:${m2c.replayPasses}/3 M08:${canaryMatchedExpectedFailure ? 'caught' : 'missed'}`,
        reportFile: outPath,
        features: [
          { id: 'luna:mode2A', name: 'Luna Mode 2A UI Consumer (non-OSNAP fiducial pick_world + 3x replay)', area: 'luna', status: m2a.oracleOk && m2a.replayPasses === 3 ? 'PASS' : 'FAIL' },
          { id: 'luna:mode2B', name: 'Luna Mode 2B External MCP Co-pilot (Live Bridge parity + Undo + 3x replay)', area: 'luna', status: m2b.oracleOk && m2b.replayPasses === 3 ? 'PASS' : 'FAIL' },
          { id: 'luna:mode2C', name: 'Luna Mode 2C Built-in AiAssistantPanel (chatProxy + 3x replay)', area: 'luna', status: m2c.oracleOk && m2c.replayPasses === 3 ? 'PASS' : 'FAIL' },
          { id: 'luna:canaryM08', name: 'Luna Empirical Mutant Canary M08_LAYER_FREEZE_DROP', area: 'luna', status: canaryCheck.ok ? 'PASS' : 'FAIL' },
        ],
      },
      { redactor },
    );
    console.log(`[Luna Pilot] ${allOk ? 'PASS' : 'FAIL'} -> ${outPath}`);
    return { outPath, report };
  } finally {
    await browser.close();
    await srvV1Test.close();
    await srvV2Test.close();
    await srvMutants.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const planIdx = process.argv.indexOf('--plan');
  const openaiUrlIdx = process.argv.indexOf('--openai-url');
  const planPath = planIdx >= 0 && process.argv[planIdx + 1] ? path.resolve(process.argv[planIdx + 1]) : DEFAULT_LUNA_PLAN_PATH;
  const openaiUrl = openaiUrlIdx >= 0 && process.argv[openaiUrlIdx + 1] ? process.argv[openaiUrlIdx + 1] : null;
  const openaiApiKey = process.env.OPENAI_API_KEY || null;

  if (!fs.existsSync(planPath)) {
    console.error(`Pilot plan file not found: ${planPath}`);
    console.error('Usage: node test-lab/luna/pilotRunner.mjs [--plan <luna-plan.json>] [--openai-url <https://.../v1>]');
    process.exit(1);
  }
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8').replace(/^\uFEFF/, ''));
  const { report } = await runFullPilot(plan, { openaiUrl, openaiApiKey });
  process.exit(report.ok ? 0 : 1);
}
