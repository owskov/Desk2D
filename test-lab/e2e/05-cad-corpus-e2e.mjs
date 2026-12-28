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
import { checkVectorImport, hasVectorOracle, orchard, webPlan } from '../oracle/vectorImport.mjs';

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

/**
 * Strict fail-closed classifier for `free2dcad-cli.mjs` child process results (exported for direct verification).
 * ONLY an explicit JSON `{ ok: false, errorKind: "parse_error", error: "..." }` on stderr/stdout counts as
 * `cli_parse_error`; signal kills, runtime exceptions, and untyped non-zero exits become `cli_crash_signal` or
 * `cli_crash_or_exception` (fatal infra failures that NEVER satisfy `expectReject` or `knownDefect`!).
 */
export function classifyCliProcessResult(res, ms = 0) {
  if (res.error) {
    return { ok: false, ms, category: 'cli_timeout_or_exec', error: res.error.message };
  }
  if (res.signal) {
    return { ok: false, ms, category: 'cli_crash_signal', error: `CLI terminated by signal ${res.signal}` };
  }
  if (res.status !== 0) {
    const rawErr = String(res.stderr || res.stdout || '').trim();
    let parsedErr = null;
    if (rawErr) {
      try {
        parsedErr = JSON.parse(rawErr);
      } catch {
        const lines = rawErr.split(/\r?\n/).reverse();
        for (const ln of lines) {
          const t = ln.trim();
          if (t.startsWith('{') && t.endsWith('}')) {
            try {
              parsedErr = JSON.parse(t);
              break;
            } catch {
              // ignore non-JSON line
            }
          }
        }
      }
    }
    if (parsedErr && parsedErr.ok === false && parsedErr.errorKind === 'parse_error' && typeof parsedErr.error === 'string') {
      return {
        ok: false,
        ms,
        category: 'cli_parse_error',
        errorKind: 'parse_error',
        error: parsedErr.error.slice(0, 300),
      };
    }
    return {
      ok: false,
      ms,
      category: 'cli_crash_or_exception',
      errorKind: parsedErr?.errorKind || 'untyped_crash',
      error: (parsedErr?.error || rawErr || `exit ${res.status}`).slice(0, 300),
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    if (parsed.ok === false || typeof parsed.entityCount !== 'number') {
      return { ok: false, ms, category: 'cli_invalid_summary', error: String(res.stdout || '').trim().slice(0, 300) };
    }
    return {
      ok: true,
      ms,
      entityCount: parsed.entityCount,
      paperEntityCount: Array.isArray(parsed.layouts)
        ? parsed.layouts.reduce((acc, l) => acc + (Number(l.paperEntityCount) || 0), 0)
        : 0,
      layerCount: Array.isArray(parsed.layers) ? parsed.layers.length : parsed.layerCount ?? null,
      blockCount: Array.isArray(parsed.blocks) ? parsed.blocks.length : parsed.blockCount ?? null,
      bbox: parsed.bounds || parsed.bbox || null,
      openWarnings: Array.isArray(parsed.openWarnings) ? parsed.openWarnings : [],
    };
  } catch (err) {
    return { ok: false, ms, category: 'cli_bad_json', error: `${err.message}: ${String(res.stdout || '').slice(0, 200)}` };
  }
}

function runCliConvertCheck(file, output) {
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(RUNS_DIR, 'suite05-cli-convert-'));
  try {
    const base = path.basename(file.absPath);
    fs.copyFileSync(file.absPath, path.join(tmpDir, base));
    const res = spawnSync(
      process.execPath,
      [CLI_BIN, 'convert', base, output, '--json', '--workspace', tmpDir],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
    );
    if (res.error) return { ok: false, error: res.error.message, openWarnings: [] };
    if (res.signal) return { ok: false, error: `convert signal ${res.signal}`, openWarnings: [] };
    if (res.status !== 0) {
      return { ok: false, error: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 240), openWarnings: [] };
    }
    const parsed = JSON.parse(res.stdout);
    const outPath = path.join(tmpDir, output);
    const outBytes = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
    if (output === 'converted.f2d' && outBytes) {
      checkVectorImport(file, JSON.parse(fs.readFileSync(outPath, 'utf8')).document);
    }
    return {
      ok: parsed.ok === true && outBytes > 0,
      outBytes,
      openWarnings: Array.isArray(parsed.openWarnings) ? parsed.openWarnings : [],
      error: parsed.ok && outBytes ? null : 'CLI convert failed or produced empty output',
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), openWarnings: [] };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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
  const inspected = classifyCliProcessResult(res, ms);
  if (inspected.ok && file.expectedWarningRegex) {
    inspected.convertCheck = runCliConvertCheck(file, 'converted.dxf');
  }
  if (inspected.ok && hasVectorOracle(file)) {
    const check = runCliConvertCheck(file, 'converted.f2d');
    if (!check.ok) return { ...inspected, ok: false, category: 'cli_oracle_mismatch', error: check.error };
    inspected.f2dBytes = check.outBytes;
  }
  return inspected;
}

async function chooseFilledAreas(dialog) {
  const fills = dialog.locator('input[name="vector-paint"][value="fills"]');
  await fills.check();
  if (!(await fills.isChecked())) throw new Error('Filled areas not selected');
}

async function checkSavedImport(page, baseUrl, file) {
  // Force the download path. A new tab must read the actual saved bytes.
  await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
  await page.getByTestId('cli-input').press('Control+Shift+s');
  await page.getByTestId('save-as-filename-input').fill('vector-roundtrip');
  await page.getByTestId('save-as-fmt-f2d').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByTestId('save-as-confirm-btn').click(),
  ]);
  const buffer = fs.readFileSync(await download.path());
  checkVectorImport(file, JSON.parse(buffer.toString('utf8')).document);
  const reopened = await page.context().newPage();
  try {
    const guards = await attachDesk2dPageGuards(reopened, { nativeDialogPolicy: { default: 'accept' } });
    await reopened.goto(baseUrl);
    await waitForDesk2dReady(reopened, { requireTestHooks: true });
    const name = 'vector-reopened.f2d';
    await reopened.getByTestId('file-open-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await reopened.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().lastLogs
      .some((line) => line.startsWith('Opened') && line.includes(n)), name);
    checkVectorImport(file, await reopened.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document));
    const errors = [...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors];
    if (errors.length) throw new Error(errors.join('; '));
    return buffer.length;
  } finally {
    await reopened.close();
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
    const name = path.basename(file.absPath);
    const donePrefix = file.format === 'pdf' ? `PDFIMPORT: Imported "${name}"` :
      file.id === webPlan ? `Opened "${name}"` : null;
    // SVG files first show their size in mm (svg-import-kurver-01): accept the file's own size.
    if (file.format === 'svg') {
      const sizeQuestion = page.getByTestId('svg-import-dialog');
      if (await sizeQuestion.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)) {
        if (file.id === webPlan) await chooseFilledAreas(sizeQuestion);
        await page.getByTestId('svg-import-ok').click();
      } else if (file.id === webPlan) {
        throw new Error('Missing SVG size and fill dialog');
      }
    }
    // PDF files first ask for the page and the drawing scale (pdf-import-side-01): all pages at 1:1, as before.
    if (file.format === 'pdf') {
      const pdfQuestion = page.getByTestId('pdf-import-dialog');
      if (await pdfQuestion.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)) {
        const pageSelect = page.getByTestId('pdf-import-page');
        if (await pageSelect.locator('option[value="all"]').count()) await pageSelect.selectOption('all');
        await page.getByTestId('pdf-import-scale').selectOption('1');
        await page.waitForFunction(() => document.querySelector('[data-testid="pdf-import-scale-note"]')?.getAttribute('data-status') !== 'reading');
        if (file.id === orchard && (await pageSelect.inputValue() !== 'all' ||
          await page.getByTestId('pdf-import-scale').inputValue() !== '1')) {
          throw new Error('Orchard House requires all pages at 1:1');
        }
        if (await page.getByTestId('pdf-import-ok').count()) {
          await page.getByTestId('pdf-import-ok').click();
          // Unstroked paths trigger a second question after extraction. Other PDFs can finish directly.
          const fill = page.getByTestId('fill-import-dialog');
          await page.waitForFunction(() => document.querySelector('[data-testid="fill-import-dialog"][open]') ||
            window.__DESK2D_TEST__.getStateSummary().lastLogs.some((line) =>
              /^PDFIMPORT(: Imported | error:|: Nothing to import)/.test(line)));
          if (await fill.isVisible()) {
            await chooseFilledAreas(fill);
            await fill.getByTestId('fill-import-ok').click();
          } else if (file.id === orchard) {
            throw new Error('Missing PDF fill choice');
          }
        } else await page.getByTestId('pdf-import-cancel').click();
      } else if (file.id === orchard) {
        throw new Error('Missing PDF page and scale dialog');
      }
    }

    // Wait causally for final import completion (Opened / Imported / Error opening / docRevision bump) —
    // NEVER exit early on `"Decoding binary DWG ..."` progress messages!
    const imported = await page
      .waitForFunction(
        (b) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          const tail = String((s.lastLogs || []).slice(-1)[0] || '');
          if (b.donePrefix) {
            // Progress, a revision bump and an open dialog are not a completed import.
            return s.lastLogs.some((line) => line.startsWith(b.donePrefix)) && s.entityCount > 0;
          }
          const isFinalLog =
            tail !== b.lastLog &&
            !/^Decoding binary/i.test(tail) &&
            (/^(Opened|Error opening|Could not open\b|SVGIMPORT:|Imported)/i.test(tail) || /failed to|error|corrupt|invalid|not supported|damaged/i.test(tail));
          return (s.entityCount ?? 0) > 0 || s.docRevision > b.docRev || isFinalLog;
        },
        { ...before, donePrefix },
        { timeout: process.env.CI ? 90000 : 30000 },
      )
      .then(() => true)
      .catch(() => false);

    // Let two animation frames settle for large imports / canvas layout
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const stateAfter = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const lastLogs = stateAfter.lastLogs || [];
    const openedLog = [...lastLogs].reverse().find((l) => /^(Opened|SVGIMPORT:|Imported|PDFIMPORT: Imported )/i.test(String(l)));
    const importErrorLog = [...lastLogs].reverse().find((l) => /^(Error opening|Failed to|Could not open\b)/i.test(String(l)));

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
      const entityCount = stateAfter.entityCount ?? 0;
      const isStructuredNotice = /^Could not open\b/i.test(String(importErrorLog));
      if (isStructuredNotice) {
        const noticeCard = page.locator('[data-testid="file-open-notice"]');
        const cardVisible = await noticeCard.isVisible().catch(() => false);
        const cardTitle = cardVisible ? (await noticeCard.locator('strong').first().innerText().catch(() => '')).trim() : '';
        const cardReason = cardVisible
          ? (await noticeCard.locator('[data-testid="drawing-open-line"], [data-testid="unsupported-file-line"], [data-testid="unsupported-file-zip"]').first().innerText().catch(() => '')).trim()
          : '';
        const cardDetail = cardVisible
          ? (await noticeCard.locator('.file-open-notice__detail').first().innerText().catch(() => '')).trim()
          : '';
        const expectedFileName = path.basename(file.relPath);
        const hasFileName = cardTitle.includes(expectedFileName) || cardReason.includes(expectedFileName);
        const hasReason = cardReason.length > 0 && /\s—\s+[A-Z0-9 /]+\s·\s+\S+/.test(String(importErrorLog));
        if (entityCount !== 0 || !cardVisible || !hasFileName || !hasReason) {
          return {
            ok: false,
            ms: Date.now() - t0,
            category: 'ui_reject_incomplete_notice',
            entities: entityCount,
            error: `Incomplete UI rejection notice (entities=${entityCount}, cardVisible=${cardVisible}, hasFileName=${hasFileName}, hasReason=${hasReason}, title="${cardTitle}", reason="${cardReason}", detail="${cardDetail}", log="${String(importErrorLog).slice(0, 200)}")`,
          };
        }
        return {
          ok: false,
          ms: Date.now() - t0,
          category: 'ui_import_rejected',
          entities: 0,
          uiNoticeStructured: true,
          uiNoticeFileName: expectedFileName,
          uiNoticeReason: cardReason.slice(0, 300),
          error: String(importErrorLog).slice(0, 300),
        };
      }
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_import_rejected',
        entities: entityCount,
        error: String(importErrorLog).slice(0, 300),
      };
    }

    // Check LIVE JS numbers BEFORE JSON.stringify turns NaN/Infinity into null!
    const liveNanHits = await page.evaluate(() => window.__DESK2D_TEST__.findNonFiniteGeometry());
    if (Array.isArray(liveNanHits) && liveNanHits.length > 0) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_nan_geometry',
        entities: stateAfter.entityCount ?? 0,
        error: `Live non-finite coordinates detected before serialization: ${liveNanHits.slice(0, 5).map((h) => `${h.scope}:${h.path}=${h.value}`).join(', ')}`,
      };
    }

    // Serialize active `.f2d` to inspect BOTH Model Space and Paper Space entities + regression geometry assertions!
    const f2dRaw = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
    const parsedDoc = JSON.parse(f2dRaw).document;
    const modelEntities = (parsedDoc.entities || []).length;
    const paperEntities = (parsedDoc.layouts || []).reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
    const totalEntities = modelEntities + paperEntities;
    const skippedMatch = /(\d+)\s+skipped (?:non-2D\/proxy|unsupported)/i.exec(String(openedLog || ''));
    const skippedNon2DCount = skippedMatch ? Number(skippedMatch[1]) : 0;
    const skippedNon2D = skippedNon2DCount > 0;
    const allLogsText = lastLogs.join('\n');

    if (totalEntities === 0 && !skippedNon2D && !file.allowZeroEntities) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_zero_entities',
        entities: 0,
        error: `Imported 0 model & 0 paper entities (lastLogs=${JSON.stringify(lastLogs.slice(-3))})`,
      };
    }

    // Specific regression & oracle gates pinned in manifest
    if (hasVectorOracle(file)) checkVectorImport(file, parsedDoc);
    if (file.expectedExactEntities !== undefined && totalEntities !== file.expectedExactEntities) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_entity_count_mismatch',
        entities: totalEntities,
        error: `Expected exactly ${file.expectedExactEntities} entities, got ${totalEntities} (model=${modelEntities}, paper=${paperEntities})`,
      };
    }
    if (file.expectedMinEntities !== undefined && totalEntities < file.expectedMinEntities) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_entity_count_low',
        entities: totalEntities,
        error: `Expected >= ${file.expectedMinEntities} entities, got ${totalEntities}`,
      };
    }
    if (file.expectedMaxUnknownEntities !== undefined && skippedNon2DCount > file.expectedMaxUnknownEntities) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_unexpected_skipped_non2d',
        entities: totalEntities,
        error: `Expected <= ${file.expectedMaxUnknownEntities} skipped non-2D entities, got ${skippedNon2DCount}`,
      };
    }
    if (file.expectedMinSkippedNon2D !== undefined && skippedNon2DCount < file.expectedMinSkippedNon2D) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_missing_skipped_non2d',
        entities: totalEntities,
        error: `Expected >= ${file.expectedMinSkippedNon2D} skipped non-2D entities, got ${skippedNon2DCount}`,
      };
    }
    if (file.expectedWarningRegex && !new RegExp(file.expectedWarningRegex, 'i').test(allLogsText)) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_missing_expected_warning',
        entities: totalEntities,
        error: `Expected UI warning matching /${file.expectedWarningRegex}/i, got logs: ${allLogsText.slice(0, 220)}`,
      };
    }
    if (file.expectedInsertBlock) {
      const ins = (parsedDoc.entities || []).find(
        (e) => e.type === 'insert' && String(e.blockName || '').toUpperCase() === String(file.expectedInsertBlock).toUpperCase(),
      );
      if (!ins) {
        return {
          ok: false,
          ms: Date.now() - t0,
          category: 'ui_missing_expected_insert',
          entities: totalEntities,
          error: `Expected INSERT of block "${file.expectedInsertBlock}" not found in imported entities`,
        };
      }
      if (file.expectedInsertPos) {
        const dx = Math.abs((ins.position?.x ?? NaN) - file.expectedInsertPos.x);
        const dy = Math.abs((ins.position?.y ?? NaN) - file.expectedInsertPos.y);
        if (!(dx <= 1e-2 && dy <= 1e-2)) {
          return {
            ok: false,
            ms: Date.now() - t0,
            category: 'ui_insert_position_mismatch',
            entities: totalEntities,
            error: `Expected INSERT "${file.expectedInsertBlock}" at (${file.expectedInsertPos.x},${file.expectedInsertPos.y}), got (${ins.position?.x},${ins.position?.y})`,
          };
        }
      }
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

    const postAuditNanHits = await page.evaluate(() => window.__DESK2D_TEST__.findNonFiniteGeometry());
    const nanHits = findNonFiniteCoords(parsedDoc.entities || [], 'entities');
    if (postAuditNanHits.length > 0 || nanHits.length > 0) {
      return {
        ok: false,
        ms: Date.now() - t0,
        category: 'ui_nan_geometry',
        entities: totalEntities,
        error: `Non-finite entity coordinates detected: ${[...postAuditNanHits.map((h) => `${h.path}=${h.value}`), ...nanHits].join(', ')}`,
      };
    }

    // MANDATORY DXF round-trip export gate on every eligible positive drawing (1 <= totalEntities <= 15,000)
    let dxfExportBytes = null;
    if (totalEntities > 0 && totalEntities <= 15000) {
      const timeout = process.env.CI ? 60000 : 15000;
      const download = page.waitForEvent('download', { timeout }).catch(() => null);
      await submitCli(page, 'DXFOUT');
      // These two public samples link image.JPG. Only accept the linked-image copy question.
      const linkedImage = file.id === 'pub-dwg-ac1032-r2018-ac1032-sample' || file.id === 'pub-dxf-binary_dxf-r2018-ac1032-binary';
      if (linkedImage) {
        const question = page.getByTestId('confirm-dialog').filter({ hasText: 'The image image.JPG is saved as a link' });
        await question.getByRole('button', { name: 'Create DXF copy', exact: true }).click({ timeout });
      }
      const dl = await download;
      const p = dl ? await dl.path() : null;
      dxfExportBytes = p && fs.existsSync(p) ? fs.statSync(p).size : 0;
      if (!dl || !dxfExportBytes || dxfExportBytes <= 0) {
        return {
          ok: false,
          ms: Date.now() - t0,
          category: 'ui_dxf_export_missing',
          entities: totalEntities,
          error: `Mandatory DXFOUT download did not produce a non-empty file for ${totalEntities}-entity drawing`,
        };
      }
      if (linkedImage) {
        // A fresh tab cannot satisfy this check with the original import still on screen.
        const reopened = await page.context().newPage();
        try {
          await reopened.goto(baseUrl);
          await waitForDesk2dReady(reopened, { requireTestHooks: true });
          const name = 'linked-image-roundtrip.dxf';
          await reopened.getByTestId('file-open-input').setInputFiles({
            name, mimeType: 'application/dxf', buffer: fs.readFileSync(p),
          });
          await reopened.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().lastLogs
            .some((line) => line.startsWith('Opened') && line.includes(n)), name, { timeout });
          const linked = await reopened.evaluate(() => {
            const doc = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
            return doc.entities.some((e) => e.type === 'image' && e.file === 'image.JPG' && !e.dataUrl);
          });
          if (!linked) throw new Error('DXFOUT: reopened drawing lost its external image.JPG link');
        } finally {
          await reopened.close();
        }
      }
    }

    const f2dBytes = hasVectorOracle(file) ? await checkSavedImport(page, baseUrl, file) : undefined;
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
      skippedNon2DCount,
      non2dOnly: totalEntities === 0 && skippedNon2D,
      layers: (parsedDoc.layers || []).length,
      blocks: Object.keys(parsedDoc.blocks || {}).length,
      layouts: (parsedDoc.layouts || []).length,
      dxfExportBytes,
      f2dBytes,
      vectorImportLog: hasVectorOracle(file) ? lastLogs.find((line) => line.startsWith(donePrefix)) : undefined,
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

const UI_CRASH_CATEGORIES = new Set([
  'ui_page_error',
  'ui_console_error',
  'ui_exception',
  'ui_import_timeout',
  'ui_post_action_error',
]);
const CLI_INFRA_CATEGORIES = new Set([
  'cli_timeout_or_exec',
  'cli_crash_signal',
  'cli_crash_or_exception',
  'cli_bad_json',
  'cli_invalid_summary',
]);

/**
 * Pure fail-closed classifier for Suite 05 corpus files (exported for direct verification):
 * - Crashes / console errors / timeouts ALWAYS fail (never satisfy `expectReject` or `knownDefect`).
 * - `expectReject` requires clean parser rejection on EVERY enabled surface (and `expectedErrorRegex` match if set;
 *   the UI is matched against `expectedUiErrorRegex` when set, since the app shows a short reason, not the parser text).
 * - `knownDefect` requires BOTH enabled surfaces to reject cleanly AND match `knownDefectMatch` regex.
 */
export function classifyCorpusFileOutcome(file, cliRes, uiRes) {
  const cliEnabled = !cliRes?.skipped;
  const uiEnabled = !uiRes?.skipped;
  const uiCrashed = uiEnabled && UI_CRASH_CATEGORIES.has(uiRes?.category);
  const cliInfra = cliEnabled && CLI_INFRA_CATEGORIES.has(cliRes?.category);

  if (uiCrashed || cliInfra) {
    const category = uiCrashed ? uiRes.category : cliRes.category;
    const error = [cliInfra ? `CLI: ${cliRes.error}` : null, uiCrashed ? `UI: ${uiRes.error}` : null]
      .filter(Boolean)
      .join(' | ');
    return { status: 'FAIL', category, error };
  }

  if (file.expectReject) {
    const cliRejectedClean = !cliEnabled || (!cliRes.ok && cliRes.category === 'cli_parse_error');
    const uiRejectedClean = !uiEnabled || (
      !uiRes.ok &&
      uiRes.category === 'ui_import_rejected' &&
      (uiRes.entities ?? 0) === 0 &&
      (!uiRes.uiNoticeStructured || (Boolean(uiRes.uiNoticeFileName) && Boolean(uiRes.uiNoticeReason)))
    );
    if (!cliRejectedClean || !uiRejectedClean) {
      return {
        status: 'FAIL',
        category: 'expected_reject_but_succeeded',
        error: `Negative file did not reject cleanly on all enabled surfaces (cliOk=${cliRes?.ok}, cliCat=${cliRes?.category}, uiOk=${uiRes?.ok}, uiCat=${uiRes?.category}, uiEnts=${uiRes?.entities})`,
      };
    }
    const uiRegex = file.expectedUiErrorRegex ?? file.expectedErrorRegex;
    if (file.expectedErrorRegex || uiRegex) {
      const cliMatch = !cliEnabled || !file.expectedErrorRegex || new RegExp(file.expectedErrorRegex, 'i').test(String(cliRes.error || ''));
      // The localized UI file-open notice intentionally omits raw parser text / LibreDWG codes (DrawingOpenNotice.dwg.test.ts),
      // showing the filename + plain reason instead; CLI still strictly enforces file.expectedErrorRegex. A file with its
      // own expectedUiErrorRegex must match it as well.
      const uiMatch = !uiEnabled || !uiRegex || (
        uiRes.uiNoticeStructured
          ? Boolean(uiRes.uiNoticeFileName) && Boolean(uiRes.uiNoticeReason) && /\s—\s+[A-Z0-9 /]+\s·\s+\S+/.test(String(uiRes.error || ''))
            && (!file.expectedUiErrorRegex || new RegExp(file.expectedUiErrorRegex, 'i').test(String(uiRes.error || '')))
          : new RegExp(uiRegex, 'i').test(String(uiRes.error || ''))
      );
      if (!cliMatch || !uiMatch) {
        return {
          status: 'FAIL',
          category: 'expected_reject_error_mismatch',
          error: `Rejection message did not match (CLI /${file.expectedErrorRegex ?? ''}/i: "${String(cliRes?.error || '').slice(0, 120)}", UI /${uiRegex ?? ''}/i: "${String(uiRes?.error || '').slice(0, 120)}")`,
        };
      }
    }
    return { status: 'PASS', category: null, error: null };
  }

  if (file.knownDefect) {
    const bothOk = (!cliEnabled || cliRes.ok) && (!uiEnabled || uiRes.ok);
    if (bothOk) {
      return {
        status: 'XPASS',
        category: 'xpass_promote_defect',
        error: `Known defect ${file.knownDefect} now passes! Remove knownDefect from manifest to promote to green gate.`,
      };
    }
    if (!file.knownDefectMatch) {
      return {
        status: 'FAIL',
        category: 'xfail_missing_match_regex',
        error: `Known defect ${file.knownDefect} lacks mandatory knownDefectMatch regex in manifest`,
      };
    }
    const rx = new RegExp(file.knownDefectMatch, 'i');
    const cliMatched = !cliEnabled || (!cliRes.ok && cliRes.category === 'cli_parse_error' && rx.test(String(cliRes.error || '')));
    const uiMatched = !uiEnabled || (!uiRes.ok && uiRes.category === 'ui_import_rejected' && rx.test(String(uiRes.error || '')));
    if (!cliMatched || !uiMatched) {
      return {
        status: 'FAIL',
        category: 'xfail_error_mismatch',
        error: `Known defect ${file.knownDefect} failed to match /${file.knownDefectMatch}/i on all enabled surfaces (CLI="${String(cliRes?.error || 'OK').slice(0, 120)}", UI="${String(uiRes?.error || 'OK').slice(0, 120)}")`,
      };
    }
    return {
      status: 'XFAIL',
      category: file.knownDefect,
      error: file.knownDefectReason || `Matched ${file.knownDefect}`,
    };
  }

  // Positive file: check CLI + UI success plus CLI-side regression expectations (counts, warnings, convert warnings, skipped non-2D!)
  let cliExtraErr = null;
  if (cliEnabled && cliRes.ok) {
    const cliTotal = (cliRes.entityCount ?? 0) + (cliRes.paperEntityCount ?? 0);
    const wText = (cliRes.openWarnings || []).join('\n');
    const cliSkippedMatch = /Skipped\s+(\d+)\s+unsupported (?:DWG|DXF) entity/i.exec(wText);
    const cliSkippedCount = cliSkippedMatch ? Number(cliSkippedMatch[1]) : 0;
    if (file.expectedExactEntities !== undefined && cliTotal !== file.expectedExactEntities) {
      cliExtraErr = `CLI expected ${file.expectedExactEntities} entities, got ${cliTotal}`;
    } else if (file.expectedMaxUnknownEntities !== undefined && cliSkippedCount > file.expectedMaxUnknownEntities) {
      cliExtraErr = `CLI expected <= ${file.expectedMaxUnknownEntities} skipped non-2D entities, got ${cliSkippedCount}`;
    } else if (file.expectedMinSkippedNon2D !== undefined && cliSkippedCount < file.expectedMinSkippedNon2D) {
      cliExtraErr = `CLI expected >= ${file.expectedMinSkippedNon2D} skipped non-2D entities, got ${cliSkippedCount}`;
    } else if (file.expectedWarningRegex) {
      const rx = new RegExp(file.expectedWarningRegex, 'i');
      if (!rx.test(wText)) {
        cliExtraErr = `CLI inspect openWarnings did not match /${file.expectedWarningRegex}/i (got "${wText.slice(0, 140)}")`;
      } else if (cliRes.convertCheck) {
        const convWarnText = (cliRes.convertCheck.openWarnings || []).join('\n');
        if (!cliRes.convertCheck.ok) {
          cliExtraErr = `CLI convert check failed: ${cliRes.convertCheck.error}`;
        } else if (!rx.test(convWarnText)) {
          cliExtraErr = `CLI convert openWarnings did not match /${file.expectedWarningRegex}/i (got "${convWarnText.slice(0, 140)}")`;
        }
      }
    }
  }

  const rawOk = Boolean((!cliEnabled || (cliRes.ok && !cliExtraErr)) && (!uiEnabled || uiRes.ok));
  if (rawOk) return { status: 'PASS', category: null, error: null };
  const rawCategory = cliExtraErr ? 'cli_oracle_mismatch' : !cliRes.ok ? cliRes.category : uiRes.category;
  const rawError = [
    !cliRes.ok ? `CLI: ${cliRes.error}` : null,
    cliExtraErr ? `CLI: ${cliExtraErr}` : null,
    !uiRes.ok ? `UI: ${uiRes.error}` : null,
  ]
    .filter(Boolean)
    .join(' | ');
  return { status: 'FAIL', category: rawCategory, error: rawError };
}

export async function runCadCorpusSuite({
  wave = '1',
  source = 'all',
  format = null,
  cadVersion = null,
  mode = 'both',
  recordHistory = false,
  releaseCandidate = false,
} = {}) {
  const entries = loadCorpusEntries({ source, wave, format, cadVersion, verifyHashes: true });
  const verInfo = readAppVersionInfo();
  const verifiedBuild = verifyBuildManifestArtifacts(['v1-test', 'agent'], {
    requireLiveWorktreeMatch: releaseCandidate,
  });

  console.log(
    `\n=== Suite 05: Real-World CAD Corpus (wave=${wave}, source=${source}, mode=${mode}, files=${entries.length}) ===`,
  );
  if (entries.length === 0) {
    const msg = `No CAD corpus files matched filter (wave=${wave}, source=${source}, format=${format || '*'}, cadVersion=${cadVersion || '*'})`;
    console.error(`  [FAIL] ${msg}`);
    return {
      ok: false,
      results: [],
      outPath: null,
      summary: {
        suite: '05-cad-corpus',
        ok: false,
        counts: { PASS: 0, XFAIL: 0, XPASS: 0, FAIL: 1 },
        totalMs: 0,
        results: [{ name: '5.0 Corpus filter non-empty gate', status: 'FAIL', ms: 0, error: msg }],
      },
    };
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

      const { status, category, error } = classifyCorpusFileOutcome(file, cliRes, uiRes);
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
        corpusRole: file.corpusRole || null,
        wave: file.wave,
        sizeBytes: file.sizeBytes,
        sha256Prefix: file.sha256.slice(0, 16),
        status,
        knownDefect: file.knownDefect || null,
        category,
        entities,
        paperEntities: uiRes.paperEntities ?? cliRes.paperEntityCount ?? 0,
        totalEntities: entities,
        layers: uiRes.layers ?? cliRes.layerCount ?? null,
        blocks: uiRes.blocks ?? cliRes.blockCount ?? null,
        dxfExportBytes: uiRes.dxfExportBytes ?? null,
        cliOk: cliRes.skipped ? null : Boolean(cliRes.ok),
        uiOk: uiRes.skipped ? null : Boolean(uiRes.ok),
        exportOk: uiRes.dxfExportBytes != null ? uiRes.dxfExportBytes > 0 : null,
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
    releaseCandidate: Boolean(releaseCandidate),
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
      buildManifestSha256: verifiedBuild.buildManifestSha256,
      releaseCandidate,
      ok: overallOk,
      durationMs: totalMs,
      counts,
      summaryNote: `wave=${wave} source=${source} mode=${mode}`,
      reportFile: outPath,
      cadFiles: results.map((r) => {
        const isPrivate = r.source === 'local-dropbox';
        return {
          id: r.id,
          format: r.format,
          cadVersion: r.cadVersion,
          source: r.source,
          corpusRole: r.corpusRole,
          wave: r.wave,
          status: r.status,
          entities: r.entities,
          paperEntities: r.paperEntities,
          totalEntities: r.totalEntities,
          cliOk: r.cliOk,
          uiOk: r.uiOk,
          exportOk: r.exportOk,
          ms: r.ms,
          knownDefect: r.knownDefect,
          diagnosticCode: r.category || (r.status === 'PASS' ? 'OK' : 'ERROR'),
          ...(isPrivate ? {} : { error: r.error ? r.error.slice(0, 180) : null }),
        };
      }),
    },
    { recordVerified: recordHistory },
  );

  console.log(
    `\n[CAD Corpus Wave ${wave}] ${overallOk ? 'PASS' : 'FINDINGS DETECTED'} — PASS=${counts.PASS}/${counts.TOTAL}, XFAIL=${counts.XFAIL}, XPASS=${counts.XPASS}, FAIL=${counts.FAIL} (${totalMs}ms) -> ${outPath}`,
  );
  if (counts.FAIL > 0) {
    console.log('  Failure breakdown:', JSON.stringify(failureByCategory));
  }
  const suiteSummary = {
    suite: `05-cad-corpus-w${wave}-${source}`,
    ok: overallOk,
    counts: { PASS: counts.PASS, XFAIL: counts.XFAIL, XPASS: counts.XPASS, FAIL: counts.FAIL },
    totalMs,
    results: [
      {
        name: `5.1 CAD Corpus (wave=${wave}, source=${source}, ${counts.PASS}/${counts.TOTAL} PASS, ${counts.XFAIL} XFAIL)`,
        status: overallOk ? 'PASS' : 'FAIL',
        ms: totalMs,
        error: overallOk ? null : JSON.stringify(failureByCategory),
      },
    ],
  };
  return { ok: overallOk, report, outPath, summary: suiteSummary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const wave = parseArg('--wave', '1');
  const source = parseArg('--source', 'all');
  const format = parseArg('--format', null);
  const cadVersion = parseArg('--cad-version', null);
  const mode = parseArg('--mode', 'both');
  const recordHistory = process.argv.includes('--record-history');
  const releaseCandidate = process.argv.includes('--release-candidate');
  const { ok } = await runCadCorpusSuite({ wave, source, format, cadVersion, mode, recordHistory, releaseCandidate });
  process.exit(ok ? 0 : 1);
}
