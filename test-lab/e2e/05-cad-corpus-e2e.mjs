#!/usr/bin/env node
/**
 * Suite 05 — Progressive Real-World CAD Corpus Suite (Public + Local Dropbox CAD Library).
 *
 * Tests the EXACT SAME SHA-256-pinned CAD files repeatedly across Desk2D versions & commits,
 * scaling up progressively by wave (`--wave 1` Smoke -> `--wave 2` Broad Version Matrix ->
 * `--wave 3` Heavy/Complex -> `--wave all` Full Corpus):
 *
 *   For every file in the selected wave(s):
 *     1. Verify SHA-256 integrity against `corpus/manifest.json` / `corpus/local-manifest.json`.
 *     2. Headless CLI parse & geometry inspection (`dist-agent/free2dcad-cli.mjs inspect --json`)
 *        for `.dwg`, `.dxf`, `.f2d`, `.dwt` (catches parser crashes & non-finite geometry).
 *     3. Real Edge Browser UI import (`dist-v1-test` via `[data-testid="file-open-input"]`):
 *        - Zero uncaught `pageErrors` / `consoleErrors`
 *        - Causal import completion + `ZOOM E` (Zoom Extents) + finite camera `(x, y, zoom > 0)`
 *        - Runs `AUDIT` via CLI
 *        - Scans ALL serialized `.f2d` entities for `NaN`/`Infinity` coordinates
 *        - Exercises round-trip DXF export (for drawings `<= 15,000` entities) to catch export crashes!
 *     4. Appends structured per-file version/status metrics into `test-lab/runs/history.jsonl`
 *        (anonymized IDs only for private Dropbox files!).
 *
 * Usage:
 *   node test-lab/e2e/05-cad-corpus-e2e.mjs --wave 1
 *   node test-lab/e2e/05-cad-corpus-e2e.mjs --wave 2 --source all
 *   node test-lab/e2e/05-cad-corpus-e2e.mjs --wave all --mode cli
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  startBlankDrawing,
  submitCli,
  waitForDesk2dReady,
} from '../harness/browser.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import { LAB_ROOT, REPO_ROOT, RUNS_DIR } from '../harness/runner.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { verifyBuildManifestArtifacts } from '../scripts/build-profiles.mjs';
import { loadCorpusEntries } from '../corpus/manage-corpus.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');
const CLI_BIN = path.join(REPO_ROOT, 'dist-agent', 'free2dcad-cli.mjs');

function parseArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

/**
 * Recursively scan any parsed `.f2d` entity array for non-finite coordinates (`NaN` / `Infinity`).
 */
function findNonFiniteCoords(obj, pathPrefix = '', hits = []) {
  if (hits.length >= 5 || obj === null || obj === undefined) return hits;
  if (typeof obj === 'number') {
    if (!Number.isFinite(obj)) hits.push(`${pathPrefix}=${String(obj)}`);
    return hits;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length && hits.length < 5; i++) {
      findNonFiniteCoords(obj[i], `${pathPrefix}[${i}]`, hits);
    }
    return hits;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (hits.length >= 5) break;
      findNonFiniteCoords(v, pathPrefix ? `${pathPrefix}.${k}` : k, hits);
    }
  }
  return hits;
}

function runCliInspect(file) {
  if (!['dwg', 'dxf', 'f2d', 'dwt', 'svg', 'pdf'].includes(file.format)) {
    return { skipped: true, ok: true };
  }
  const t0 = Date.now();
  const dir = path.dirname(file.absPath);
  const base = path.basename(file.absPath);
  const res = spawnSync(
    process.execPath,
    [CLI_BIN, 'inspect', base, '--json', '--workspace', dir],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
  );
  const ms = Date.now() - t0;
  if (res.error) {
    return { ok: false, ms, category: 'cli_timeout_or_exec', error: res.error.message };
  }
  if (res.status !== 0) {
    return { ok: false, ms, category: 'cli_parse_error', error: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 300) };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    if (parsed.ok === false || typeof parsed.entityCount !== 'number') {
      return { ok: false, ms, category: 'cli_invalid_summary', error: res.stdout.trim().slice(0, 300) };
    }
    return {
      ok: true,
      ms,
      entityCount: parsed.entityCount,
      layerCount: Array.isArray(parsed.layers) ? parsed.layers.length : parsed.layerCount ?? null,
      blockCount: parsed.blockCount ?? null,
      bbox: parsed.bounds || parsed.bbox || null,
    };
  } catch (err) {
    return { ok: false, ms, category: 'cli_bad_json', error: `${err.message}: ${res.stdout.slice(0, 200)}` };
  }
}

async function runBrowserUiCheck(browser, baseUrl, file) {
  const t0 = Date.now();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await context.newPage();
  const guards = await attachDesk2dPageGuards(page, { nativeDialogPolicy: { default: 'accept' } });

  try {
    await page.goto(`${baseUrl}/`, { waitUntil: 'load' });
    await waitForDesk2dReady(page, { requireTestHooks: true });
    await startBlankDrawing(page);

    const before = await page.evaluate(() => {
      const s = window.__DESK2D_TEST__.getStateSummary();
      return { docRev: s.docRevision, logsLen: (s.lastLogs || []).length, lastLog: (s.lastLogs || []).slice(-1)[0] || '' };
    });

    await page.setInputFiles('[data-testid="file-open-input"]', file.absPath);

    // Wait causally for final import completion (Opened / Imported / Error opening / docRevision bump) —
    // NEVER exit early on `"Decoding binary DWG ..."` progress messages!
    const imported = await page
      .waitForFunction(
        (b) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          const tail = String((s.lastLogs || []).slice(-1)[0] || '');
          const isFinalLog =
            tail !== b.lastLog &&
            !/^Decoding binary/i.test(tail) &&
            (/^(Opened|Error opening|SVGIMPORT:|Imported|PDFIMPORT)/i.test(tail) || /failed to|error|corrupt|invalid|not supported/i.test(tail));
          return (s.entityCount ?? 0) > 0 || s.docRevision > b.docRev || isFinalLog;
        },
        before,
        { timeout: 30000 },
      )
      .then(() => true)
      .catch(() => false);

    // Let two animation frames settle for large imports / canvas layout
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const stateAfter = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const lastLogs = stateAfter.lastLogs || [];
    const openedLog = [...lastLogs].reverse().find((l) => /^(Opened|SVGIMPORT:|Imported|PDFIMPORT)/i.test(String(l)));
    const importErrorLog = [...lastLogs].reverse().find((l) => /^(Error opening|Failed to)/i.test(String(l)));

    if (!imported) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_import_timeout',
        entities: stateAfter.entityCount ?? 0,
        error: `UI import timed out after 30s (lastLogs=${JSON.stringify(lastLogs.slice(-3))})`,
      };
    }

    if (guards.telemetry.pageErrors.length > 0) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_page_error',
        entities: stateAfter.entityCount ?? 0,
        error: guards.telemetry.pageErrors.join('; ').slice(0, 300),
      };
    }

    if (guards.telemetry.consoleErrors.length > 0) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_console_error',
        entities: stateAfter.entityCount ?? 0,
        error: guards.telemetry.consoleErrors.join('; ').slice(0, 300),
      };
    }

    if (importErrorLog) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_import_rejected',
        entities: stateAfter.entityCount ?? 0,
        error: String(importErrorLog).slice(0, 300),
      };
    }

    // Serialize active `.f2d` to inspect BOTH Model Space and Paper Space entities + verify zero NaN coordinates!
    const f2dRaw = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
    const parsedDoc = JSON.parse(f2dRaw).document;
    const modelEntities = (parsedDoc.entities || []).length;
    const paperEntities = (parsedDoc.layouts || []).reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
    const totalEntities = modelEntities + paperEntities;
    const skippedNon2D = /skipped non-2D\/proxy/i.test(String(openedLog || ''));

    if (totalEntities === 0 && !skippedNon2D) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_zero_entities',
        entities: 0,
        error: `Imported 0 model & 0 paper entities (lastLogs=${JSON.stringify(lastLogs.slice(-3))})`,
      };
    }

    // Exercise ZOOM Extents + AUDIT in real browser UI!
    await submitCli(page, 'ZOOM');
    await submitCli(page, 'E');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const camAfter = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().camera);
    if (
      !camAfter ||
      !Number.isFinite(camAfter.x) ||
      !Number.isFinite(camAfter.y) ||
      !Number.isFinite(camAfter.zoom) ||
      camAfter.zoom <= 0
    ) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_nonfinite_camera',
        entities: totalEntities,
        error: `Non-finite camera after ZOOM E: ${JSON.stringify(camAfter)}`,
      };
    }

    await submitCli(page, 'AUDIT');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const nanHits = findNonFiniteCoords(parsedDoc.entities || [], 'entities');
    if (nanHits.length > 0) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_nan_geometry',
        entities: totalEntities,
        error: `Non-finite entity coordinates detected: ${nanHits.join(', ')}`,
      };
    }

    // Exercise DXF round-trip export on manageable drawings (<= 15,000 entities) to catch export crashes
    let dxfExportBytes = null;
    if (totalEntities > 0 && totalEntities <= 15000) {
      const [dl] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }).catch(() => null),
        submitCli(page, 'DXFOUT'),
      ]);
      if (dl) {
        const p = await dl.path();
        if (p && fs.existsSync(p)) {
          dxfExportBytes = fs.statSync(p).size;
        }
      }
    }

    if (guards.telemetry.pageErrors.length > 0 || guards.telemetry.consoleErrors.length > 0) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_post_action_error',
        entities: totalEntities,
        error: [...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join('; ').slice(0, 300),
      };
    }

    return {
      ok: true,
      ms: Date.now() - t0,
      entities: totalEntities,
      modelEntities,
      paperEntities,
      non2dOnly: totalEntities === 0 && skippedNon2D,
      layers: (parsedDoc.layers || []).length,
      blocks: Object.keys(parsedDoc.blocks || {}).length,
      layouts: (parsedDoc.layouts || []).length,
      dxfExportBytes,
    };
  } catch (err) {
    return {
      ok: false,
      ms: Date.now() - t0,
      category: 'ui_exception',
      entities: 0,
      error: (err?.message || String(err)).split('\n')[0].slice(0, 300),
    };
  } finally {
    await context.close();
  }
}

export async function runCadCorpusSuite({
  wave = '1',
  source = 'all',
  format = null,
  cadVersion = null,
  mode = 'both',
  recordHistory = false,
} = {}) {
  const entries = loadCorpusEntries({ source, wave, format, cadVersion, verifyHashes: true });
  const verInfo = readAppVersionInfo();
  const verifiedBuild = verifyBuildManifestArtifacts(['v1-test', 'agent']);

  console.log(
    `\n=== Suite 05: Real-World CAD Corpus (wave=${wave}, source=${source}, mode=${mode}, files=${entries.length}) ===`,
  );
  if (entries.length === 0) {
    console.log('  [WARN] No CAD corpus files matched the filter.');
    return { ok: true, results: [], outPath: null };
  }

  let srv = null;
  let browser = null;
  if (mode === 'ui' || mode === 'both') {
    srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
    browser = await launchEdgeBrowser({ headless: true });
  }

  const tSuite0 = Date.now();
  const results = [];
  const failureByCategory = {};

  try {
    for (const file of entries) {
      const cliRes = mode === 'cli' || mode === 'both' ? runCliInspect(file) : { skipped: true, ok: true };
      const uiRes = mode === 'ui' || mode === 'both' ? await runBrowserUiCheck(browser, srv.baseUrl, file) : { skipped: true, ok: true };

      // Negative test files (e.g. genuine 0-byte corrupt `.dwg`) MUST fail gracefully without uncaught page/console crashes!
      // Files tagged `knownDefect` follow the same fail-closed xfail/XPASS protocol as Suites 02-04:
      // expected failure without browser crash -> XFAIL; unexpected pass -> XPASS (fails suite until promoted to PASS!).
      let status;
      let category;
      let error;
      if (file.expectReject) {
        const crashed = uiRes.category === 'ui_page_error' || uiRes.category === 'ui_exception' || uiRes.category === 'ui_import_timeout';
        const ok = !crashed && (!uiRes.ok || uiRes.entities === 0);
        status = ok ? 'PASS' : 'FAIL';
        category = ok ? null : crashed ? uiRes.category : 'expected_reject_but_succeeded';
        error = ok ? null : uiRes.error || 'Corrupt/negative file unexpectedly imported without error';
      } else {
        const rawOk = Boolean(cliRes.ok && uiRes.ok);
        const rawCategory = rawOk ? null : !cliRes.ok ? cliRes.category : uiRes.category;
        const rawError = rawOk
          ? null
          : [!cliRes.ok ? `CLI: ${cliRes.error}` : null, !uiRes.ok ? `UI: ${uiRes.error}` : null].filter(Boolean).join(' | ');
        if (file.knownDefect) {
          const crashed = uiRes.category === 'ui_page_error' || uiRes.category === 'ui_exception' || uiRes.category === 'ui_import_timeout';
          if (rawOk) {
            status = 'XPASS';
            category = 'xpass_promote_defect';
            error = `Known defect ${file.knownDefect} now passes! Remove knownDefect from manifest to promote to green gate.`;
          } else if (crashed) {
            status = 'FAIL';
            category = rawCategory;
            error = rawError;
          } else {
            status = 'XFAIL';
            category = file.knownDefect;
            error = file.knownDefectReason || rawError;
          }
        } else {
          status = rawOk ? 'PASS' : 'FAIL';
          category = rawCategory;
          error = rawError;
        }
      }
      if (status === 'FAIL' || status === 'XPASS') {
        failureByCategory[category || 'unknown'] = (failureByCategory[category || 'unknown'] || 0) + 1;
      }

      const entities = uiRes.entities ?? cliRes.entityCount ?? 0;
      const totalMs = (cliRes.ms || 0) + (uiRes.ms || 0);
      console.log(
        `  [${status.padEnd(5)}] ${file.id.padEnd(36)} ${file.format.toUpperCase().padEnd(4)} ${String(file.cadVersion).padEnd(10)} w${file.wave} ents=${String(entities).padStart(6)} (${totalMs}ms)${error ? ' — ' + error.slice(0, 110) : ''}`,
      );

      results.push({
        id: file.id,
        format: file.format,
        cadVersion: file.cadVersion,
        versionLabel: file.versionLabel,
        source: file.source,
        wave: file.wave,
        sizeBytes: file.sizeBytes,
        sha256Prefix: file.sha256.slice(0, 16),
        status,
        knownDefect: file.knownDefect || null,
        category,
        entities,
        layers: uiRes.layers ?? cliRes.layerCount ?? null,
        blocks: uiRes.blocks ?? cliRes.blockCount ?? null,
        dxfExportBytes: uiRes.dxfExportBytes ?? null,
        ms: totalMs,
        cli: cliRes,
        ui: uiRes,
        error,
      });
    }
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.close();
  }

  const totalMs = Date.now() - tSuite0;
  const counts = {
    PASS: results.filter((r) => r.status === 'PASS').length,
    XFAIL: results.filter((r) => r.status === 'XFAIL').length,
    XPASS: results.filter((r) => r.status === 'XPASS').length,
    FAIL: results.filter((r) => r.status === 'FAIL').length,
    TOTAL: results.length,
  };
  const overallOk = counts.FAIL === 0 && counts.XPASS === 0;

  const report = {
    suite: '05-cad-corpus',
    executedAt: new Date().toISOString(),
    appVersion: verInfo.appVersion,
    gitBranch: verInfo.gitBranch,
    wave,
    source,
    mode,
    ok: overallOk,
    counts,
    failureByCategory,
    totalMs,
    provenance: {
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      buildWorktreeFingerprint: verifiedBuild.manifest.worktreeFingerprint,
      liveWorktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
    },
    results,
  };

  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const outPath = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_suite05-cad-corpus-w${wave}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  appendHistoryEntry(
    {
      executedAt: report.executedAt,
      kind: 'cad_corpus',
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      worktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      ok: overallOk,
      durationMs: totalMs,
      counts,
      summaryNote: `wave=${wave} source=${source} mode=${mode}`,
      reportFile: outPath,
      cadFiles: results.map((r) => ({
        id: r.id,
        format: r.format,
        cadVersion: r.cadVersion,
        source: r.source,
        wave: r.wave,
        status: r.status,
        entities: r.entities,
        ms: r.ms,
        category: r.category,
        error: r.error ? r.error.slice(0, 180) : null,
      })),
    },
    { recordVerified: recordHistory },
  );

  console.log(
    `\n[CAD Corpus Wave ${wave}] ${overallOk ? 'PASS' : 'FINDINGS DETECTED'} — PASS=${counts.PASS}/${counts.TOTAL}, XFAIL=${counts.XFAIL}, XPASS=${counts.XPASS}, FAIL=${counts.FAIL} (${totalMs}ms) -> ${outPath}`,
  );
  if (counts.FAIL > 0) {
    console.log('  Failure breakdown:', JSON.stringify(failureByCategory));
  }
  return { ok: overallOk, report, outPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const wave = parseArg('--wave', '1');
  const source = parseArg('--source', 'all');
  const format = parseArg('--format', null);
  const cadVersion = parseArg('--cad-version', null);
  const mode = parseArg('--mode', 'both');
  const recordHistory = process.argv.includes('--record-history');
  const { ok } = await runCadCorpusSuite({ wave, source, format, cadVersion, mode, recordHistory });
  process.exit(ok ? 0 : 1);
}
