#!/usr/bin/env node
/**
 * Desk2D Test Lab — History Ledger Query & Markdown Export CLI.
 *
 * Examples:
 *   node test-lab/scripts/query-history.mjs                     # Overview of latest runs, features & CAD versions
 *   node test-lab/scripts/query-history.mjs --feature FILLET    # Lookup when/which version FILLET was tested
 *   node test-lab/scripts/query-history.mjs --version 1.0.0     # Filter by app version
 *   node test-lab/scripts/query-history.mjs --cad-version AC1032 # Filter CAD corpus files by DWG/DXF version
 *   node test-lab/scripts/query-history.mjs --failures          # Show latest FAIL / XFAIL items
 *   node test-lab/scripts/query-history.mjs --promote-latest    # Copy latest local runs into verified-history.jsonl
 *   node test-lab/scripts/query-history.mjs --write-md          # Regenerate docs/TEST_HISTORY.md
 */
import fs from 'node:fs';
import {
  LOCAL_HISTORY_PATH,
  TEST_HISTORY_MD_PATH,
  VERIFIED_HISTORY_PATH,
  aggregateHistory,
  assertVerifiedEntryEvidence,
  assertVerifiedRowCleanOnDisk,
  loadMergedHistory,
  readHistoryLines,
  readHistoryLinesStrict,
  renderHistoryMarkdown,
  sanitizeForVerifiedHistory,
} from '../harness/historyLedger.mjs';

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const featureFilter = parseArg('--feature');
const versionFilter = parseArg('--version');
const cadVerFilter = parseArg('--cad-version');
const showFailures = process.argv.includes('--failures');
const verifiedOnly = process.argv.includes('--verified-only');
const includeLocalMd = process.argv.includes('--include-local');
const promoteLatest = process.argv.includes('--promote-latest');
const verifyLedger = process.argv.includes('--verify-ledger');
const writeMd = process.argv.includes('--write-md');

if (promoteLatest) {
  const local = readHistoryLines(LOCAL_HISTORY_PATH);
  const existing = readHistoryLines(VERIFIED_HISTORY_PATH);
  const seen = new Set(existing.map((e) => `${e.executedAt}|${e.kind}|${e.reportFile || ''}`));
  // Evaluate strictly the LATEST local run per `kind` against full publication evidence invariants:
  // ok === true, worktreeMatchesBuild === true, valid 64-hex buildManifestSha256 matching live manifest,
  // existing reportFile on disk whose live SHA-256 equals reportSha256, and zero private path leaks!
  const latestAnyByKind = new Map();
  for (const e of local) {
    latestAnyByKind.set(e.kind, e);
  }
  let added = 0;
  let skipped = 0;
  for (const [kind, entry] of latestAnyByKind.entries()) {
    try {
      assertVerifiedEntryEvidence(entry, { requireLiveManifestMatch: true });
    } catch (err) {
      skipped++;
      console.log(`[history] Skipping non-verified latest candidate for kind="${kind}": ${err.message}`);
      continue;
    }
    const key = `${entry.executedAt}|${entry.kind}|${entry.reportFile || ''}`;
    if (!seen.has(key)) {
      const safeEntry = sanitizeForVerifiedHistory(entry);
      fs.appendFileSync(VERIFIED_HISTORY_PATH, JSON.stringify(safeEntry) + '\n', 'utf8');
      seen.add(key);
      added++;
    }
  }
  console.log(
    `[history] Promoted ${added} verified fresh passing run(s) into ${VERIFIED_HISTORY_PATH} (skipped=${skipped})`,
  );
}

if (verifyLedger) {
  let verifiedRows;
  try {
    verifiedRows = readHistoryLinesStrict(VERIFIED_HISTORY_PATH, {
      requireExists: true,
      requireNonEmpty: true,
    });
  } catch (err) {
    console.error(`[history] Verified ledger check FAILED: ${err.message}`);
    process.exit(1);
  }
  let failures = 0;
  for (let i = 0; i < verifiedRows.length; i++) {
    const row = verifiedRows[i];
    try {
      assertVerifiedRowCleanOnDisk(row, `verified-ledger[${i}]`);
      assertVerifiedEntryEvidence(row, { requireLiveManifestMatch: false });
    } catch (err) {
      failures++;
      console.error(`[history] Ledger row ${i + 1} (${row.kind} @ ${row.executedAt}) FAILED verification: ${err.message}`);
    }
  }
  if (failures > 0) {
    console.error(`[history] Verified ledger check FAILED (${failures}/${verifiedRows.length} invalid row(s)).`);
    process.exit(1);
  }
  console.log(`[history] Verified ledger OK (${verifiedRows.length} row(s), 100% evidence & raw-on-disk privacy verified).`);
}

let entries = loadMergedHistory({ verifiedOnly });
if (versionFilter) {
  entries = entries.filter((e) => String(e.appVersion) === versionFilter.replace(/^v/i, ''));
}

if (writeMd) {
  let mdEntries = loadMergedHistory({ verifiedOnly: !includeLocalMd });
  if (versionFilter) {
    mdEntries = mdEntries.filter((e) => String(e.appVersion) === versionFilter.replace(/^v/i, ''));
  }
  const md = renderHistoryMarkdown(mdEntries);
  fs.writeFileSync(TEST_HISTORY_MD_PATH, md, 'utf8');
  console.log(`[history] Wrote ${TEST_HISTORY_MD_PATH} (${mdEntries.length} verified run(s) indexed)`);
}

if (entries.length === 0) {
  console.log('[history] No test history entries found yet.');
  process.exit(0);
}

const agg = aggregateHistory(entries);

if (featureFilter) {
  const q = featureFilter.toLowerCase();
  const hits = agg.latestByFeature.filter(
    (f) => f.id.toLowerCase().includes(q) || String(f.name || '').toLowerCase().includes(q),
  );
  console.log(`\n=== Feature History Matching "${featureFilter}" (${hits.length} hit(s)) ===`);
  for (const f of hits) {
    console.log(
      `  [${f.status.padEnd(5)}] ${f.id.padEnd(14)} v${f.appVersion} @ ${f.commitShort} (${f.executedAt.slice(0, 19)}Z) — ${f.name}`,
    );
  }
  process.exit(0);
}

if (cadVerFilter) {
  const q = cadVerFilter.toLowerCase();
  const hits = agg.latestByCadFile.filter(
    (c) => String(c.cadVersion || '').toLowerCase().includes(q) || String(c.format || '').toLowerCase().includes(q),
  );
  console.log(`\n=== CAD Corpus Files Matching "${cadVerFilter}" (${hits.length} file(s)) ===`);
  for (const c of hits) {
    console.log(
      `  [${c.status.padEnd(5)}] ${String(c.format).toUpperCase().padEnd(4)} ${String(c.cadVersion || '?').padEnd(8)} wave=${c.wave} ents=${String(c.entities ?? '?').padStart(6)} v${c.appVersion}@${c.commitShort} — ${c.id}${c.error ? ' :: ' + c.error.slice(0, 80) : ''}`,
    );
  }
  process.exit(0);
}

if (showFailures) {
  console.log(`\n=== Recent FAIL / XFAIL Entries (${agg.recentFailures.length}) ===`);
  for (const f of agg.recentFailures) {
    console.log(
      `  [${f.status.padEnd(5)}] ${f.executedAt.slice(0, 19)}Z v${f.appVersion}@${f.commitShort} ${f.id} — ${f.name}${f.xfailDefectId ? ` (${f.xfailDefectId})` : ''}`,
    );
    if (f.error) console.log(`          ${f.error.split('\n')[0].slice(0, 140)}`);
  }
  process.exit(0);
}

console.log(`\n=== Desk2D Test Lab History (${entries.length} run(s) logged) ===`);
console.log('Latest 10 runs:');
for (const r of entries.slice(-10).reverse()) {
  const counts = r.counts
    ? Object.entries(r.counts)
        .map(([k, v]) => `${k}:${v}`)
        .join(' ')
    : r.summaryNote || '';
  console.log(
    `  ${r.executedAt.slice(0, 19)}Z  ${String(r.kind).padEnd(11)} v${String(r.appVersion).padEnd(6)} ${r.commitShort}${r.gitDirty ? '*' : ' '}  ${r.ok ? 'PASS' : 'FAIL'}  ${counts}`,
  );
}
console.log(`\nTracked features/tests: ${agg.latestByFeature.length} | CAD corpus files: ${agg.latestByCadFile.length}`);
if (agg.latestByCadVersion.length > 0) {
  console.log('CAD version coverage:');
  for (const cv of agg.latestByCadVersion) {
    console.log(
      `  ${cv.format.padEnd(4)} ${cv.cadVersion.padEnd(10)} total=${cv.total} PASS=${cv.pass} XFAIL=${cv.xfail} FAIL=${cv.fail} (last: v${cv.appVersion}@${cv.commitShort})`,
    );
  }
}
