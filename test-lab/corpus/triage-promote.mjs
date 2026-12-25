import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  LOCAL_DROPBOX_DIR,
  LOCAL_MANIFEST_PATH,
  PUBLIC_CORPUS_DIR,
  PUBLIC_MANIFEST_PATH,
  TRIAGE_POLICY_PATH,
  detectCadFileVersion,
  loadCorpusEntries,
  loadTriagePolicy,
  rebuildManifests,
  sha256File,
  verifyPinnedManifestIntegrity,
  verifyRegressionPublicReproducers,
} from './manage-corpus.mjs';
import { assertNoPrivatePathLeak } from '../harness/historyLedger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const POLICY_PATH = path.join(__dirname, 'triage-policy.json');
const DEFAULT_BATCH_REPORT = path.join(ROOT, 'test-lab/runs/batch-hunter-latest.json');
const PRIVATE_DECISIONS_PATH = path.join(ROOT, 'test-lab/runs/triage-decisions-private.json');
const PUBLIC_SUMMARY_PATH = path.join(ROOT, 'test-lab/corpus/triage-summary.json');

function detectBentleyDgnKind(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const fd = fs.openSync(filePath, 'r');
  try {
    const b = Buffer.alloc(8);
    const n = fs.readSync(fd, b, 0, 8, 0);
    if (n >= 4 && (b[0] === 0x08 || b[0] === 0xc8) && b[1] === 0x09 && b[2] === 0xfe && b[3] === 0x02) {
      return b[0] === 0xc8 ? 'dgn_v7_3d' : 'dgn_v7_2d';
    }
    if (
      n >= 8 &&
      b[0] === 0xd0 &&
      b[1] === 0xcf &&
      b[2] === 0x11 &&
      b[3] === 0xe0 &&
      b[4] === 0xa1 &&
      b[5] === 0xb1 &&
      b[6] === 0x1a &&
      b[7] === 0xe1
    ) {
      return 'dgn_v8_ole2';
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function parseArg(name, fallback = null) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}

function loadExistingLocalHashes(localManifestPath = LOCAL_MANIFEST_PATH) {
  const byHash = new Map();
  if (!fs.existsSync(localManifestPath)) return byHash;
  const manifest = JSON.parse(fs.readFileSync(localManifestPath, 'utf8'));
  for (const f of manifest.files || []) {
    if (f.sha256) byHash.set(f.sha256, f);
  }
  return byHash;
}

function isPositiveBucketRepresentative(entry) {
  return Boolean(entry && entry.expectReject !== true && !entry.knownDefect && entry.allowZeroEntities !== true);
}

function normalizedBucketKey(item) {
  const fmt = String(item?.detectedFormat || item?.ext || '')
    .replace(/^\./, '')
    .toUpperCase();
  const ver = String(item?.detectedVersion || 'UNKNOWN').toUpperCase();
  return `${fmt}:${ver}`;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function isNonNegInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isPosInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function validateCandidateRecord(cand, label, errors) {
  if (!cand || typeof cand !== 'object' || Array.isArray(cand)) {
    errors.push(`${label} must be a non-null object`);
    return;
  }
  if (typeof cand.filePath !== 'string' || !cand.filePath.trim()) {
    errors.push(`${label}.filePath must be a non-empty string`);
  }
  if (!isNonNegInt(cand.sizeBytes)) {
    errors.push(`${label}.sizeBytes must be a non-negative integer`);
  }
  if (typeof cand.sha256 !== 'string' || !SHA256_HEX_RE.test(cand.sha256)) {
    errors.push(`${label}.sha256 must be a 64-char lowercase hex SHA-256`);
  }
}

export function validateBatchReport(report) {
  const errors = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return { ok: false, errors: ['report must be a non-null JSON object'] };
  }

  for (const field of ['workerBundleSha256', 'inputListSha256', 'inputContentSha256']) {
    if (typeof report[field] !== 'string' || !SHA256_HEX_RE.test(report[field])) {
      errors.push(`${field} must be a 64-char lowercase hex SHA-256`);
    }
  }

  if (report.executedAt !== undefined && (typeof report.executedAt !== 'string' || Number.isNaN(Date.parse(report.executedAt)))) {
    errors.push('executedAt must be a valid ISO timestamp string');
  }
  if (report.durationMs !== undefined && (typeof report.durationMs !== 'number' || !Number.isFinite(report.durationMs) || report.durationMs < 0)) {
    errors.push('durationMs must be a non-negative finite number');
  }

  const d = report.discovery;
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    errors.push('discovery object is missing');
  } else {
    if (!isPosInt(d.totalFilesSeen)) errors.push('discovery.totalFilesSeen must be a positive integer');
    if (!isPosInt(d.eligibleFilesCount)) errors.push('discovery.eligibleFilesCount must be a positive integer');
    if (!isNonNegInt(d.excludedOverMaxBytes)) errors.push('discovery.excludedOverMaxBytes must be a non-negative integer');
    if (!isPosInt(d.maxBytes)) errors.push('discovery.maxBytes must be a positive integer');
    if (!isNonNegInt(d.dirReadErrorCount)) errors.push('discovery.dirReadErrorCount must be a non-negative integer');
    if (!isNonNegInt(d.statErrorCount)) errors.push('discovery.statErrorCount must be a non-negative integer');
    if (d.reconciled !== true) errors.push('discovery.reconciled must be true');
    if (isNonNegInt(d.dirReadErrorCount) && d.dirReadErrorCount > 0) {
      errors.push(`discovery.dirReadErrorCount=${d.dirReadErrorCount} must be 0`);
    }
    if (isNonNegInt(d.statErrorCount) && d.statErrorCount > 0) {
      errors.push(`discovery.statErrorCount=${d.statErrorCount} must be 0`);
    }
    if (d.sampleErrors !== undefined && (!Array.isArray(d.sampleErrors) || d.sampleErrors.length > 0)) {
      errors.push('discovery.sampleErrors must be an empty array when reconciled with zero errors');
    }
    if (
      isPosInt(d.totalFilesSeen) &&
      isPosInt(d.eligibleFilesCount) &&
      isNonNegInt(d.excludedOverMaxBytes) &&
      isNonNegInt(d.statErrorCount) &&
      d.eligibleFilesCount + d.excludedOverMaxBytes + d.statErrorCount !== d.totalFilesSeen
    ) {
      errors.push(
        `discovery totals do not reconcile: eligible(${d.eligibleFilesCount}) + excluded(${d.excludedOverMaxBytes}) + statErr(${d.statErrorCount}) !== totalFilesSeen(${d.totalFilesSeen})`,
      );
    }
  }

  if (!isPosInt(report.totalDiscoveredInRoot)) {
    errors.push('totalDiscoveredInRoot must be a positive integer');
  } else if (d && isPosInt(d.eligibleFilesCount) && report.totalDiscoveredInRoot !== d.eligibleFilesCount) {
    errors.push(
      `totalDiscoveredInRoot(${report.totalDiscoveredInRoot}) !== discovery.eligibleFilesCount(${d.eligibleFilesCount})`,
    );
  }
  if (!isNonNegInt(report.sampledOutCount)) {
    errors.push('sampledOutCount must be a non-negative integer');
  } else if (report.scanAll === true && report.sampledOutCount !== 0) {
    errors.push(`scanAll=true requires sampledOutCount=0 (got ${report.sampledOutCount})`);
  }
  if (!isPosInt(report.batchTested)) {
    errors.push('batchTested must be a positive integer');
  }
  if (
    isPosInt(report.totalDiscoveredInRoot) &&
    isNonNegInt(report.sampledOutCount) &&
    isPosInt(report.batchTested) &&
    report.batchTested + report.sampledOutCount !== report.totalDiscoveredInRoot
  ) {
    errors.push(
      `batchTested(${report.batchTested}) + sampledOutCount(${report.sampledOutCount}) !== totalDiscoveredInRoot(${report.totalDiscoveredInRoot})`,
    );
  }

  const c = report.counts;
  if (!c || typeof c !== 'object' || Array.isArray(c)) {
    errors.push('counts object is missing');
  } else {
    if (!isNonNegInt(c.PASS)) errors.push('counts.PASS must be a non-negative integer');
    if (!isNonNegInt(c.FAIL)) errors.push('counts.FAIL must be a non-negative integer');
    if (isNonNegInt(c.PASS) && isNonNegInt(c.FAIL) && isPosInt(report.batchTested)) {
      if (c.PASS + c.FAIL !== report.batchTested) {
        errors.push(`counts.PASS(${c.PASS}) + counts.FAIL(${c.FAIL}) !== batchTested(${report.batchTested})`);
      }
      if (c.PASS_RATE_PCT !== undefined) {
        const expectedPct = Number(((c.PASS / report.batchTested) * 100).toFixed(2));
        if (
          typeof c.PASS_RATE_PCT !== 'number' ||
          !Number.isFinite(c.PASS_RATE_PCT) ||
          c.PASS_RATE_PCT < 0 ||
          c.PASS_RATE_PCT > 100 ||
          Math.abs(c.PASS_RATE_PCT - expectedPct) > 0.011
        ) {
          errors.push(`counts.PASS_RATE_PCT(${c.PASS_RATE_PCT}) does not match PASS/batchTested (${expectedPct})`);
        }
      }
    }
    for (const rtKey of [
      'roundTripAttempted',
      'roundTripReparsedOk',
      'roundTripCountPreserved',
      'roundTripCountChanged',
      'roundTripFailed',
    ]) {
      if (!isNonNegInt(c[rtKey])) errors.push(`counts.${rtKey} must be a non-negative integer`);
    }
    if (isNonNegInt(c.roundTripAttempted) && isNonNegInt(c.PASS) && c.roundTripAttempted > c.PASS) {
      errors.push(`counts.roundTripAttempted(${c.roundTripAttempted}) exceeds counts.PASS(${c.PASS})`);
    }
    if (
      isNonNegInt(c.roundTripAttempted) &&
      isNonNegInt(c.roundTripReparsedOk) &&
      isNonNegInt(c.roundTripFailed) &&
      c.roundTripReparsedOk + c.roundTripFailed !== c.roundTripAttempted
    ) {
      errors.push(
        `counts.roundTripReparsedOk(${c.roundTripReparsedOk}) + counts.roundTripFailed(${c.roundTripFailed}) !== roundTripAttempted(${c.roundTripAttempted})`,
      );
    }
    if (
      isNonNegInt(c.roundTripReparsedOk) &&
      isNonNegInt(c.roundTripCountPreserved) &&
      isNonNegInt(c.roundTripCountChanged) &&
      c.roundTripCountPreserved + c.roundTripCountChanged !== c.roundTripReparsedOk
    ) {
      errors.push(
        `counts.roundTripCountPreserved(${c.roundTripCountPreserved}) + counts.roundTripCountChanged(${c.roundTripCountChanged}) !== roundTripReparsedOk(${c.roundTripReparsedOk})`,
      );
    }
  }

  if (report.siblingPairsSummary !== undefined) {
    const sp = report.siblingPairsSummary;
    if (!sp || typeof sp !== 'object' || Array.isArray(sp)) {
      errors.push('siblingPairsSummary must be an object');
    } else {
      if (!isNonNegInt(sp.totalPairs)) errors.push('siblingPairsSummary.totalPairs must be a non-negative integer');
      if (!isNonNegInt(sp.divergentCount)) errors.push('siblingPairsSummary.divergentCount must be a non-negative integer');
      if (isNonNegInt(sp.totalPairs) && isNonNegInt(sp.divergentCount) && sp.divergentCount > sp.totalPairs) {
        errors.push(`siblingPairsSummary.divergentCount(${sp.divergentCount}) > totalPairs(${sp.totalPairs})`);
      }
      if (isNonNegInt(sp.totalPairs) && c && isNonNegInt(c.PASS) && sp.totalPairs * 2 > c.PASS) {
        errors.push(`siblingPairsSummary.totalPairs(${sp.totalPairs}) * 2 exceeds counts.PASS(${c.PASS})`);
      }
    }
  }

  const vb = report.versionBreakdown;
  const passingBucketKeys = [];
  if (!vb || typeof vb !== 'object' || Array.isArray(vb) || Object.keys(vb).length === 0) {
    errors.push('versionBreakdown must be a non-empty object');
  } else {
    let vbTotal = 0;
    let vbPass = 0;
    let vbFail = 0;
    let bucketIdx = 0;
    for (const [bucketKey, stats] of Object.entries(vb)) {
      bucketIdx++;
      if (!stats || typeof stats !== 'object' || Array.isArray(stats)) {
        errors.push(`versionBreakdown[#${bucketIdx}] must be an object`);
        continue;
      }
      if (!isNonNegInt(stats.total) || !isNonNegInt(stats.pass) || !isNonNegInt(stats.fail)) {
        errors.push(`versionBreakdown[#${bucketIdx}] total/pass/fail must be non-negative integers`);
        continue;
      }
      if (stats.pass + stats.fail !== stats.total) {
        errors.push(
          `versionBreakdown[#${bucketIdx}] pass(${stats.pass}) + fail(${stats.fail}) !== total(${stats.total})`,
        );
      }
      if (stats.pass > 0) passingBucketKeys.push(bucketKey);
      vbTotal += stats.total;
      vbPass += stats.pass;
      vbFail += stats.fail;
    }
    if (isPosInt(report.batchTested) && vbTotal !== report.batchTested) {
      errors.push(`versionBreakdown sum(total)=${vbTotal} !== batchTested(${report.batchTested})`);
    }
    if (c && isNonNegInt(c.PASS) && vbPass !== c.PASS) {
      errors.push(`versionBreakdown sum(pass)=${vbPass} !== counts.PASS(${c.PASS})`);
    }
    if (c && isNonNegInt(c.FAIL) && vbFail !== c.FAIL) {
      errors.push(`versionBreakdown sum(fail)=${vbFail} !== counts.FAIL(${c.FAIL})`);
    }
  }

  if (report.smallestPassByBucket !== undefined || passingBucketKeys.length > 0) {
    const spb = report.smallestPassByBucket;
    if (!spb || typeof spb !== 'object' || Array.isArray(spb)) {
      errors.push('smallestPassByBucket must be an object when passing buckets exist');
    } else {
      const passingSet = new Set(passingBucketKeys);
      let idx = 0;
      for (const [k, cand] of Object.entries(spb)) {
        idx++;
        if (!passingSet.has(k)) {
          errors.push(`smallestPassByBucket[#${idx}] does not correspond to a passing versionBreakdown bucket`);
        }
        validateCandidateRecord(cand, `smallestPassByBucket[#${idx}]`, errors);
      }
      for (let i = 0; i < passingBucketKeys.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(spb, passingBucketKeys[i])) {
          errors.push(`smallestPassByBucket is missing entry for passing bucket #${i + 1}`);
        }
      }
    }
  }

  if (report.edgePassHighlights !== undefined) {
    const eph = report.edgePassHighlights;
    if (!eph || typeof eph !== 'object' || Array.isArray(eph)) {
      errors.push('edgePassHighlights must be an object');
    } else {
      for (const listName of ['largestEntityCount', 'extremeCoordinates', 'mostLayouts', 'richFeatureDonors', 'nonZeroSkipped']) {
        if (eph[listName] === undefined) continue;
        if (!Array.isArray(eph[listName])) {
          errors.push(`edgePassHighlights.${listName} must be an array`);
          continue;
        }
        if (c && isNonNegInt(c.PASS) && eph[listName].length > c.PASS) {
          errors.push(`edgePassHighlights.${listName}.length(${eph[listName].length}) exceeds counts.PASS(${c.PASS})`);
        }
        for (let i = 0; i < eph[listName].length; i++) {
          validateCandidateRecord(eph[listName][i], `edgePassHighlights.${listName}[${i}]`, errors);
        }
      }
    }
  }

  if (!Array.isArray(report.clusters)) {
    errors.push('clusters must be an array');
  } else {
    let clusterFailSum = 0;
    for (let i = 0; i < report.clusters.length; i++) {
      const cl = report.clusters[i];
      if (!cl || typeof cl !== 'object' || Array.isArray(cl)) {
        errors.push(`clusters[${i}] must be an object`);
        continue;
      }
      if (typeof cl.category !== 'string' || !cl.category.trim()) {
        errors.push(`clusters[${i}].category must be a non-empty string`);
      }
      if (!isPosInt(cl.count)) {
        errors.push(`clusters[${i}].count must be a positive integer`);
      } else {
        clusterFailSum += cl.count;
      }
      if (cl.verifiedEmptySourceCount !== undefined) {
        if (!isNonNegInt(cl.verifiedEmptySourceCount)) {
          errors.push(`clusters[${i}].verifiedEmptySourceCount must be a non-negative integer`);
        } else if (isPosInt(cl.count) && cl.verifiedEmptySourceCount > cl.count) {
          errors.push(`clusters[${i}].verifiedEmptySourceCount(${cl.verifiedEmptySourceCount}) > count(${cl.count})`);
        }
      }
      if (cl.allMembersVerifiedEmpty === true && isPosInt(cl.count) && cl.verifiedEmptySourceCount !== cl.count) {
        errors.push(`clusters[${i}].allMembersVerifiedEmpty=true requires verifiedEmptySourceCount === count`);
      }
      if (!Array.isArray(cl.smallestFiles) || cl.smallestFiles.length === 0) {
        errors.push(`clusters[${i}].smallestFiles must be a non-empty array`);
      } else {
        if (isPosInt(cl.count) && cl.smallestFiles.length > cl.count) {
          errors.push(`clusters[${i}].smallestFiles.length(${cl.smallestFiles.length}) > count(${cl.count})`);
        }
        for (let j = 0; j < cl.smallestFiles.length; j++) {
          validateCandidateRecord(cl.smallestFiles[j], `clusters[${i}].smallestFiles[${j}]`, errors);
        }
      }
    }
    if (c && isNonNegInt(c.FAIL) && clusterFailSum !== c.FAIL) {
      errors.push(`clusters sum(count)=${clusterFailSum} !== counts.FAIL(${c.FAIL})`);
    }
    if (report.clusterCount !== undefined && report.clusterCount !== report.clusters.length) {
      errors.push(`clusterCount(${report.clusterCount}) !== clusters.length(${report.clusters.length})`);
    }
  }

  return { ok: errors.length === 0, errors };
}

function sanitizeDiscoveryForPublic(discovery) {
  if (!discovery || typeof discovery !== 'object' || Array.isArray(discovery)) return null;
  return {
    totalFilesSeen: Number(discovery.totalFilesSeen ?? 0),
    eligibleFilesCount: Number(discovery.eligibleFilesCount ?? 0),
    excludedOverMaxBytes: Number(discovery.excludedOverMaxBytes ?? 0),
    maxBytes: Number(discovery.maxBytes ?? 0),
    dirReadErrorCount: Number(discovery.dirReadErrorCount ?? 0),
    statErrorCount: Number(discovery.statErrorCount ?? 0),
    reconciled: discovery.reconciled === true,
  };
}

export function safeCopyToBucket(
  srcPath,
  subDir,
  prefix,
  existingHashes,
  expectedSha256,
  { localDropboxDir = LOCAL_DROPBOX_DIR } = {},
) {
  if (typeof expectedSha256 !== 'string' || !SHA256_HEX_RE.test(expectedSha256)) {
    return { missingExpectedSha256: true };
  }
  if (!srcPath || !fs.existsSync(srcPath)) return null;
  const hash = sha256File(srcPath);
  if (hash !== expectedSha256) {
    return { shaMismatch: true, expectedSha256, sha256: hash };
  }
  if (existingHashes.has(hash)) {
    const existing = existingHashes.get(hash);
    const existingAbs = existing?.relPath ? path.join(localDropboxDir, existing.relPath) : null;
    if (!existingAbs || !fs.existsSync(existingAbs)) {
      return { existingPinnedMissing: true, existing, expectedSha256, sha256: hash };
    }
    const actualPinnedSha256 = sha256File(existingAbs);
    if (actualPinnedSha256 !== expectedSha256) {
      return { existingPinnedMismatch: true, existing, expectedSha256, actualPinnedSha256, sha256: hash };
    }
    return { alreadyExists: true, existing, sha256: hash };
  }
  const ext = path.extname(srcPath).toLowerCase() || '.dwg';
  const shortHash = hash.slice(0, 10);
  const destName = `${prefix}_${shortHash}${ext}`;
  const destRel = `${subDir}/${destName}`;
  const destAbs = path.join(localDropboxDir, subDir, destName);
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  fs.copyFileSync(srcPath, destAbs);
  const destHash = sha256File(destAbs);
  if (destHash !== expectedSha256) {
    try {
      fs.rmSync(destAbs, { force: true });
    } catch {
      // ignore cleanup failure
    }
    return { copyVerifyFailed: true, expectedSha256, sha256: destHash };
  }
  const meta = detectCadFileVersion(destAbs);
  return { alreadyExists: false, destRel, destAbs, sha256: hash, meta };
}

/**
 * Evaluate a batch-hunter report and decide for every anomaly cluster and standout passing file
 * whether to promote it into:
 *   - `regression-bug` (local-dropbox/regressions/)
 *   - `edge-case`      (local-dropbox/edge-cases/)
 *   - `feature-donor`  (local-dropbox/feature-donors/)
 *   - `discard-duplicate` (stats only; never bloats corpus)
 */
export function runCorpusTriage({
  reportPath = DEFAULT_BATCH_REPORT,
  policyPath = TRIAGE_POLICY_PATH,
  apply = false,
  maxRegressionsPerCluster = null,
  maxEdgeCasesPerKind = null,
  targetFeatureDonors = null,
  privateDecisionsPath = PRIVATE_DECISIONS_PATH,
  publicSummaryPath = PUBLIC_SUMMARY_PATH,
  publicManifestPath = PUBLIC_MANIFEST_PATH,
  publicCorpusDir = PUBLIC_CORPUS_DIR,
  localManifestPath = LOCAL_MANIFEST_PATH,
  localDropboxDir = LOCAL_DROPBOX_DIR,
} = {}) {
  if (!fs.existsSync(reportPath)) {
    throw new Error(`Batch hunter report not found: ${reportPath}. Run batch-hunter.mjs first.`);
  }
  const policy = loadTriagePolicy(policyPath);
  const effectiveMaxRegressionsPerCluster = Math.max(
    0,
    Number(maxRegressionsPerCluster ?? policy.roles?.['regression-bug']?.maxPerCluster ?? 1),
  );
  const effectiveMaxEdgeCasesPerKind = Math.max(
    0,
    Number(maxEdgeCasesPerKind ?? policy.roles?.['edge-case']?.maxPerCategory ?? 1),
  );
  const effectiveTargetFeatureDonors = Math.max(
    0,
    Number(targetFeatureDonors ?? policy.roles?.['feature-donor']?.targetCount ?? 4),
  );
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const reportValidation = validateBatchReport(report);
  if (!reportValidation.ok) {
    console.error(`[triage-promote] INVALID BATCH REPORT (${reportValidation.errors.length} error(s)):`);
    for (const err of reportValidation.errors) {
      console.error(`  - ${err}`);
    }
    const rejectedSummary = {
      ok: false,
      evaluatedAt: new Date().toISOString(),
      policyVersion: policy.schemaVersion ?? 1,
      reportValidation,
      discovery: sanitizeDiscoveryForPublic(report?.discovery),
      batchDiscoveredTotal: isPosInt(report?.totalDiscoveredInRoot) ? report.totalDiscoveredInRoot : null,
      batchSampledOut: isNonNegInt(report?.sampledOutCount) ? report.sampledOutCount : null,
      batchTestedTotal: isPosInt(report?.batchTested) ? report.batchTested : null,
      triageCounts: {
        selectedCandidates: 0,
        promotedVerified: 0,
        alreadyInCorpusBySha256: 0,
        sourceMissingSkipped: 0,
        sourceModifiedSinceScanSkipped: 0,
        missingScanSha256Skipped: 0,
        existingPinnedIntegrityFailed: 0,
        unselectedHealthyInCoveredBuckets: 0,
        unselectedHealthyInUncoveredBuckets: 0,
        unselectedAnomalyClusterSiblings: 0,
        reconciledSum: 0,
        reconciledMatchesBatchTested: false,
        byRole: {},
      },
      anonymizedDecisions: [],
    };
    assertNoPrivatePathLeak(rejectedSummary, 'triage-summary');
    return rejectedSummary;
  }

  // Layer 1 defense against silent re-pinning: verify ALL existing pinned corpus fixtures on disk before copying or rebuilding!
  const existingCorpusIntegrity = verifyPinnedManifestIntegrity({
    publicManifestPath,
    publicCorpusDir,
    localManifestPath,
    localDropboxDir,
  });
  if (!existingCorpusIntegrity.ok) {
    console.error(
      `[triage-promote] EXISTING CORPUS INTEGRITY ERROR (${existingCorpusIntegrity.errors.length} error(s) — refusing to promote or rebuild manifests):`,
    );
    for (const err of existingCorpusIntegrity.errors) {
      console.error(`  - ${err}`);
    }
    const integrityRejectedSummary = {
      ok: false,
      evaluatedAt: new Date().toISOString(),
      policyVersion: policy.schemaVersion ?? 1,
      reportValidation,
      existingCorpusIntegrity,
      discovery: sanitizeDiscoveryForPublic(report.discovery),
      batchDiscoveredTotal: report.totalDiscoveredInRoot,
      batchSampledOut: report.sampledOutCount ?? 0,
      batchTestedTotal: report.batchTested,
      triageCounts: {
        selectedCandidates: 0,
        promotedVerified: 0,
        alreadyInCorpusBySha256: 0,
        sourceMissingSkipped: 0,
        sourceModifiedSinceScanSkipped: 0,
        missingScanSha256Skipped: 0,
        existingPinnedIntegrityFailed: existingCorpusIntegrity.errors.length,
        unselectedHealthyInCoveredBuckets: 0,
        unselectedHealthyInUncoveredBuckets: 0,
        unselectedAnomalyClusterSiblings: 0,
        reconciledSum: 0,
        reconciledMatchesBatchTested: false,
        byRole: {},
      },
      anonymizedDecisions: [],
    };
    assertNoPrivatePathLeak(integrityRejectedSummary, 'triage-summary');
    return integrityRejectedSummary;
  }

  const existingHashes = loadExistingLocalHashes(localManifestPath);
  const decisions = [];
  const expectedShaByDecisionIndex = new Map();
  const newLocalMeta = {};
  const selectedPassingPaths = new Set();
  const selectedPassingByBucket = new Map();
  const selectedAnomalyPaths = new Set();

  const trackPassingSelection = (cand, explicitBucket = null) => {
    if (cand?.filePath) selectedPassingPaths.add(cand.filePath);
    const norm = explicitBucket ? explicitBucket.toUpperCase() : normalizedBucketKey(cand);
    selectedPassingByBucket.set(norm, (selectedPassingByBucket.get(norm) || 0) + 1);
  };

  const recordCandidate = (role, clusterCategory, clusterCount, cand, promoted, pendingEntry) => {
    let action;
    let corpusId = null;
    let sha256 = cand?.sha256 || null;
    const hasValidScanSha = typeof cand?.sha256 === 'string' && SHA256_HEX_RE.test(cand.sha256);
    if (!apply) {
      if (!hasValidScanSha) {
        action = 'missing_scan_sha256_skipped';
      } else if (!cand?.filePath || !fs.existsSync(cand.filePath)) {
        action = 'source_missing_skipped';
      } else if (sha256File(cand.filePath) !== cand.sha256) {
        action = 'source_modified_since_scan_skipped';
      } else if (existingHashes.has(cand.sha256)) {
        const existing = existingHashes.get(cand.sha256);
        const existingAbs = existing?.relPath ? path.join(localDropboxDir, existing.relPath) : null;
        if (!existingAbs || !fs.existsSync(existingAbs) || sha256File(existingAbs) !== cand.sha256) {
          action = 'existing_pinned_integrity_failed';
          corpusId = existing?.id || null;
        } else {
          action = 'recommended';
          corpusId = existing?.id || null;
        }
      } else {
        action = 'recommended';
      }
    } else if (!hasValidScanSha || promoted?.missingExpectedSha256) {
      action = 'missing_scan_sha256_skipped';
    } else if (promoted?.existingPinnedMissing || promoted?.existingPinnedMismatch) {
      action = 'existing_pinned_integrity_failed';
      corpusId = promoted.existing?.id || null;
      sha256 = promoted.actualPinnedSha256 || promoted.sha256 || null;
    } else if (!promoted) {
      action = 'source_missing_skipped';
    } else if (promoted.shaMismatch) {
      action = 'source_modified_since_scan_skipped';
      sha256 = promoted.sha256 || null;
    } else if (promoted.copyVerifyFailed) {
      action = 'copy_failed';
      sha256 = promoted.sha256 || null;
    } else if (promoted.alreadyExists) {
      action = 'already_in_corpus';
      corpusId = promoted.existing?.id || null;
      sha256 = promoted.sha256 || null;
    } else if (promoted.destAbs && fs.existsSync(promoted.destAbs) && pendingEntry?.id) {
      action = 'promoted_pending_verify';
      corpusId = pendingEntry.id;
      sha256 = promoted.sha256;
    } else {
      action = 'copy_failed';
    }
    const idx = decisions.length;
    if (hasValidScanSha) {
      expectedShaByDecisionIndex.set(idx, cand.sha256);
    }
    decisions.push({
      role,
      clusterCategory,
      clusterCount,
      detectedVersion: cand.detectedVersion || null,
      sizeBytes: cand.sizeBytes ?? null,
      action,
      corpusId,
      sha256Prefix: sha256 ? sha256.slice(0, 12) : null,
      sourcePathPrivate: cand.filePath || null,
    });
  };

  // 1. Evaluate every anomaly cluster: smallest reproducer becomes `regression-bug` or `edge-case`
  let regSeq = 1;
  let edgeSeq = 1;
  let anomalyDecisionsCount = 0;
  for (const cluster of report.clusters || []) {
    const firstCand = (cluster.smallestFiles || [])[0];
    const dgnKinds = (cluster.smallestFiles || [])
      .map((c) => detectBentleyDgnKind(c?.filePath))
      .filter(Boolean);
    const isBentleyDgn =
      cluster.category === 'dxf_parse_error' &&
      ((dgnKinds.length > 0 && dgnKinds.length === (cluster.smallestFiles || []).length) ||
        /DGN \(IGDS|OLE2 \/ MicroStation DGN v8/i.test(String(cluster.sampleError || '')));
    // Require EVERY member of a `silent_zero_entities` cluster to be independently verified empty in its raw source!
    const isEmptyTemplate =
      cluster.category === 'silent_zero_entities' &&
      cluster.allMembersVerifiedEmpty === true &&
      (firstCand?.detectedFormat === 'dwg_dwt' || firstCand?.detectedFormat === 'dxf');
    const isCorruptOrEmpty = ['empty_0b', 'invalid_dwg_sig', 'corrupt_or_truncated'].includes(cluster.category) || isBentleyDgn;
    const isUpstreamLimit = cluster.category === 'libredwg_err64';
    const role = isCorruptOrEmpty || isUpstreamLimit || isEmptyTemplate ? 'edge-case' : 'regression-bug';
    const subDir = role === 'regression-bug' ? 'regressions' : 'edge-cases';
    const limit = role === 'regression-bug' ? effectiveMaxRegressionsPerCluster : effectiveMaxEdgeCasesPerKind;
    const candidates = (cluster.smallestFiles || []).slice(0, limit);

    for (const cand of candidates) {
      if (cand?.filePath && selectedAnomalyPaths.has(cand.filePath)) continue;
      if (cand?.filePath) selectedAnomalyPaths.add(cand.filePath);
      anomalyDecisionsCount++;
      const prefix =
        role === 'regression-bug'
          ? `reg${String(regSeq++).padStart(2, '0')}_${cluster.category}`
          : `edge${String(edgeSeq++).padStart(2, '0')}_${isBentleyDgn ? 'bentley_dgn_as_dxf' : isEmptyTemplate ? 'empty_template' : cluster.category}`;
      let promoted = null;
      let pendingEntry = null;
      if (apply && cand?.filePath) {
        promoted = safeCopyToBucket(cand.filePath, subDir, prefix, existingHashes, cand.sha256, { localDropboxDir });
        if (
          promoted &&
          !promoted.alreadyExists &&
          !promoted.shaMismatch &&
          !promoted.missingExpectedSha256 &&
          !promoted.existingPinnedMissing &&
          !promoted.existingPinnedMismatch &&
          !promoted.copyVerifyFailed &&
          fs.existsSync(promoted.destAbs)
        ) {
          const anonId = `dbx-${role === 'regression-bug' ? 'reg' : 'edge'}-${promoted.sha256.slice(0, 8)}-${promoted.meta.format}`;
          pendingEntry = {
            id: anonId,
            wave: role === 'regression-bug' ? 2 : 3,
            corpusRole: role,
            ...(role === 'regression-bug' ? { defectId: `REG-${promoted.sha256.slice(0, 6).toUpperCase()}` } : {}),
            expectReject: isCorruptOrEmpty,
            ...(isBentleyDgn ? { expectedErrorRegex: 'DGN \\(IGDS|OLE2 / MicroStation DGN v8', expectedUiErrorRegex: '^Could not open ".+" — [A-Z]+ · Invalid file structure$' } : {}),
            ...(isEmptyTemplate ? { allowZeroEntities: true } : {}),
            ...(isUpstreamLimit
              ? {
                  knownDefect: 'UPSTREAM-LIBREDWG-AC1021',
                  knownDefectReason: `Upstream GNU LibreDWG WASM R2007 error 64 (${cluster.detectedVersion})`,
                  knownDefectMatch: 'LibreDWG error 64',
                }
              : {}),
            notes: `Auto-triaged from batch-hunter cluster (${isBentleyDgn ? 'bentley_dgn_renamed_dxf' : isEmptyTemplate ? 'verified_empty_cad_template' : cluster.category}, clusterCount=${cluster.count})`,
          };
          newLocalMeta[promoted.destRel] = pendingEntry;
          existingHashes.set(promoted.sha256, { id: anonId, relPath: promoted.destRel, corpusRole: role });
        }
      }
      recordCandidate(role, cluster.category, cluster.count, cand, promoted, pendingEntry);
    }
  }

  // 2. Evaluate standout PASS edge cases (extreme coordinates, largest entity count, most layouts)
  const edgeKinds = [
    ['extreme_coords', report.edgePassHighlights?.extremeCoordinates || []],
    ['high_entities', report.edgePassHighlights?.largestEntityCount || []],
    ['many_layouts', report.edgePassHighlights?.mostLayouts || []],
  ];
  for (const [kind, list] of edgeKinds) {
    let pickedForKind = 0;
    for (const item of list) {
      if (pickedForKind >= effectiveMaxEdgeCasesPerKind) break;
      if (!item || !item.filePath) continue;
      if (item.sizeBytes > 15 * 1024 * 1024) continue;
      if (selectedPassingPaths.has(item.filePath)) continue;
      const prefix = `edge_${kind}`;
      let promoted = null;
      let pendingEntry = null;
      if (apply) {
        promoted = safeCopyToBucket(item.filePath, 'edge-cases', prefix, existingHashes, item.sha256, { localDropboxDir });
        if (
          promoted &&
          !promoted.alreadyExists &&
          !promoted.shaMismatch &&
          !promoted.missingExpectedSha256 &&
          !promoted.existingPinnedMissing &&
          !promoted.existingPinnedMismatch &&
          !promoted.copyVerifyFailed &&
          fs.existsSync(promoted.destAbs)
        ) {
          const anonId = `dbx-edge-${kind}-${promoted.sha256.slice(0, 8)}`;
          pendingEntry = {
            id: anonId,
            wave: 3,
            corpusRole: 'edge-case',
            notes: `Stress/boundary edge-case (${kind}: ents=${item.totalEntities}, layouts=${item.layoutCount}, maxCoord=${Math.round(item.maxAbsCoord || 0)})`,
          };
          newLocalMeta[promoted.destRel] = pendingEntry;
          existingHashes.set(promoted.sha256, { id: anonId, relPath: promoted.destRel, corpusRole: 'edge-case' });
        }
      }
      pickedForKind++;
      trackPassingSelection(item);
      recordCandidate('edge-case', kind, 1, item, promoted, pendingEntry);
    }
  }

  // 3. Promote diverse real-world drawings as `feature-donor`s for Suite 06 live editing & export workflows
  let donorCount = 0;
  const seenDonorFormat = new Set();
  for (const item of report.edgePassHighlights?.richFeatureDonors || []) {
    if (donorCount >= effectiveTargetFeatureDonors) break;
    if (!item || !item.filePath || item.sizeBytes > 4 * 1024 * 1024) continue;
    if (selectedPassingPaths.has(item.filePath)) continue;
    const fmtVer = `${item.ext}:${item.detectedVersion}`;
    if (seenDonorFormat.has(fmtVer) && donorCount < 2) continue;
    seenDonorFormat.add(fmtVer);
    const prefix = `donor${String(donorCount + 1).padStart(2, '0')}`;
    let promoted = null;
    let pendingEntry = null;
    if (apply) {
      promoted = safeCopyToBucket(item.filePath, 'feature-donors', prefix, existingHashes, item.sha256, { localDropboxDir });
      if (
        promoted &&
        !promoted.alreadyExists &&
        !promoted.shaMismatch &&
        !promoted.missingExpectedSha256 &&
        !promoted.existingPinnedMissing &&
        !promoted.existingPinnedMismatch &&
        !promoted.copyVerifyFailed &&
        fs.existsSync(promoted.destAbs)
      ) {
        const anonId = `dbx-donor-${promoted.sha256.slice(0, 8)}-${promoted.meta.format}-${promoted.meta.cadVersion.toLowerCase()}`;
        pendingEntry = {
          id: anonId,
          wave: 2,
          corpusRole: 'feature-donor',
          featureDonor: true,
          notes: `Real-world feature-test donor (${item.totalEntities} ents, ${item.layerCount} layers, types=${Object.keys(item.entityTypes || {}).join(',')})`,
        };
        newLocalMeta[promoted.destRel] = pendingEntry;
        existingHashes.set(promoted.sha256, { id: anonId, relPath: promoted.destRel, corpusRole: 'feature-donor' });
      }
    }
    donorCount++;
    trackPassingSelection(item);
    recordCandidate('feature-donor', 'feature_donor', 1, item, promoted, pendingEntry);
  }

  // 3b. Ensure 100% passing format/version bucket coverage using ONLY positive passing corpus representatives!
  const preCorpusEntries = loadCorpusEntries({
    source: 'all',
    wave: 'all',
    verifyHashes: false,
    policyPath,
    publicManifestPath,
    publicCorpusDir,
    localManifestPath,
    localDropboxDir,
  });
  const preBuckets = new Set();
  for (const e of preCorpusEntries) {
    if (!isPositiveBucketRepresentative(e)) continue;
    const fmt = String(e.format || '').toUpperCase();
    const ver = String(e.cadVersion || '').toUpperCase();
    preBuckets.add(`${fmt}:${ver}`);
    if (ver.startsWith('DWG_DWT:')) preBuckets.add(`DWG_DWT:${ver.slice('DWG_DWT:'.length)}`);
    if (ver.startsWith('DWG_MISNAMED_DXF:')) preBuckets.add(`DWG_MISNAMED_DXF:${ver.slice('DWG_MISNAMED_DXF:'.length)}`);
  }
  for (const [bucketKey, stats] of Object.entries(report.versionBreakdown || {})) {
    if (Number(stats?.pass ?? 0) <= 0) continue;
    const norm = bucketKey.toUpperCase();
    if (preBuckets.has(norm)) continue;
    const sample = report.smallestPassByBucket?.[bucketKey];
    if (!sample || !sample.filePath) continue;
    if (selectedPassingPaths.has(sample.filePath)) continue;
    const safeBucket = norm.replace(/[^A-Z0-9]+/g, '_').toLowerCase();
    const prefix = `core_${safeBucket}`;
    let promoted = null;
    let pendingEntry = null;
    if (apply) {
      promoted = safeCopyToBucket(sample.filePath, 'edge-cases', prefix, existingHashes, sample.sha256, { localDropboxDir });
      if (
        promoted &&
        !promoted.alreadyExists &&
        !promoted.shaMismatch &&
        !promoted.missingExpectedSha256 &&
        !promoted.existingPinnedMissing &&
        !promoted.existingPinnedMismatch &&
        !promoted.copyVerifyFailed &&
        fs.existsSync(promoted.destAbs)
      ) {
        const anonId = `dbx-core-${safeBucket}-${promoted.sha256.slice(0, 8)}`;
        pendingEntry = {
          id: anonId,
          wave: 2,
          corpusRole: 'edge-case',
          notes: `Auto-promoted bucket representative for uncovered passing format/version bucket ${norm}`,
        };
        newLocalMeta[promoted.destRel] = pendingEntry;
        existingHashes.set(promoted.sha256, { id: anonId, relPath: promoted.destRel, corpusRole: 'edge-case' });
      }
    }
    trackPassingSelection(sample, norm);
    recordCandidate('edge-case', `bucket_${safeBucket}`, Number(stats.pass), sample, promoted, pendingEntry);
  }

  // 4. Rebuild (with allowRepin=false) & readback-verify EVERY promoted AND already_in_corpus entry against full scan-time SHA-256!
  const existingPinnedFailedBeforeRebuild = decisions.filter((d) => d.action === 'existing_pinned_integrity_failed').length;
  if (apply && existingPinnedFailedBeforeRebuild === 0) {
    rebuildManifests({
      existingLocalMeta: newLocalMeta,
      policyPath,
      allowRepin: false,
      publicManifestPath,
      publicCorpusDir,
      localManifestPath,
      localDropboxDir,
    });
    const readback = fs.existsSync(localManifestPath)
      ? JSON.parse(fs.readFileSync(localManifestPath, 'utf8'))
      : { files: [] };
    const byId = new Map();
    const duplicateReadbackIds = new Set();
    for (const f of readback.files || []) {
      if (!f?.id) continue;
      if (byId.has(f.id)) duplicateReadbackIds.add(f.id);
      else byId.set(f.id, f);
    }
    for (let i = 0; i < decisions.length; i++) {
      const d = decisions[i];
      if (d.action === 'promoted_pending_verify' || d.action === 'already_in_corpus') {
        const entry = d.corpusId && !duplicateReadbackIds.has(d.corpusId) ? byId.get(d.corpusId) : null;
        const abs = entry ? path.join(localDropboxDir, entry.relPath) : null;
        const expectedSha = expectedShaByDecisionIndex.get(i);
        if (
          entry &&
          abs &&
          expectedSha &&
          fs.existsSync(abs) &&
          entry.sha256 === expectedSha &&
          sha256File(abs) === expectedSha
        ) {
          if (d.action === 'promoted_pending_verify') d.action = 'promoted';
        } else {
          d.action = d.action === 'already_in_corpus' ? 'existing_pinned_integrity_failed' : 'promotion_readback_failed';
        }
      }
    }
  }

  // 5. Verify actual permanent-corpus POSITIVE bucket coverage & exact per-bucket reconciliation (zero double-counting!)
  const corpusEntries = loadCorpusEntries({
    source: 'all',
    wave: 'all',
    verifyHashes: false,
    policyPath,
    publicManifestPath,
    publicCorpusDir,
    localManifestPath,
    localDropboxDir,
  });
  const corpusBuckets = new Set();
  const corpusShaSet = new Set();
  for (const e of corpusEntries) {
    if (e.sha256) corpusShaSet.add(e.sha256);
    if (!isPositiveBucketRepresentative(e)) continue;
    const fmt = String(e.format || '').toUpperCase();
    const ver = String(e.cadVersion || '').toUpperCase();
    corpusBuckets.add(`${fmt}:${ver}`);
    if (ver.startsWith('DWG_DWT:')) corpusBuckets.add(`DWG_DWT:${ver.slice('DWG_DWT:'.length)}`);
    if (ver.startsWith('DWG_MISNAMED_DXF:')) corpusBuckets.add(`DWG_MISNAMED_DXF:${ver.slice('DWG_MISNAMED_DXF:'.length)}`);
  }

  let unselectedHealthyCovered = 0;
  let unselectedHealthyUncovered = 0;
  let bucketOverSelection = false;
  const uncoveredBuckets = [];
  for (const [bucketKey, stats] of Object.entries(report.versionBreakdown || {})) {
    const passCount = Number(stats?.pass ?? 0);
    if (passCount <= 0) continue;
    const norm = bucketKey.toUpperCase();
    const selectedInBucket = selectedPassingByBucket.get(norm) || 0;
    if (selectedInBucket > passCount) {
      bucketOverSelection = true;
    }
    const unselectedInBucket = Math.max(0, passCount - selectedInBucket);
    if (corpusBuckets.has(norm)) {
      unselectedHealthyCovered += unselectedInBucket;
    } else {
      unselectedHealthyUncovered += unselectedInBucket;
      uncoveredBuckets.push({ bucket: norm, passCount, selectedInBucket, unselectedInBucket });
    }
  }

  const promotedCount = decisions.filter((d) => d.action === 'promoted').length;
  const alreadyCount = decisions.filter((d) => d.action === 'already_in_corpus').length;
  const missingSourceCount = decisions.filter((d) => d.action === 'source_missing_skipped').length;
  const modifiedSourceCount = decisions.filter((d) => d.action === 'source_modified_since_scan_skipped').length;
  const missingScanShaCount = decisions.filter((d) => d.action === 'missing_scan_sha256_skipped').length;
  const existingPinnedFailedCount = decisions.filter((d) => d.action === 'existing_pinned_integrity_failed').length;
  const copyFailedCount = decisions.filter((d) => d.action === 'copy_failed').length;
  const readbackFailedCount = decisions.filter((d) => d.action === 'promotion_readback_failed').length;
  const anomalyOverSelection = anomalyDecisionsCount > report.counts.FAIL;
  const unselectedAnomalySiblings = Math.max(0, report.counts.FAIL - anomalyDecisionsCount);
  const reconciledSum =
    decisions.length + unselectedHealthyCovered + unselectedHealthyUncovered + unselectedAnomalySiblings;

  // Private detailed decisions stay strictly inside gitignored test-lab/runs/
  fs.mkdirSync(path.dirname(privateDecisionsPath), { recursive: true });
  fs.writeFileSync(
    privateDecisionsPath,
    JSON.stringify({ evaluatedAt: new Date().toISOString(), apply, decisions }, null, 2) + '\n',
    'utf8',
  );

  const regPublicCoverage = verifyRegressionPublicReproducers({
    policyPath,
    publicManifestPath,
    localManifestPath,
  });
  const reconciledMatchesBatchTested =
    isPosInt(report.batchTested) &&
    reconciledSum === report.batchTested &&
    !bucketOverSelection &&
    !anomalyOverSelection;
  const allPassingBucketsCovered = uncoveredBuckets.length === 0;
  const promotionIntegrityOk =
    existingCorpusIntegrity.ok &&
    existingPinnedFailedCount === 0 &&
    missingScanShaCount === 0 &&
    copyFailedCount === 0 &&
    readbackFailedCount === 0 &&
    missingSourceCount === 0 &&
    modifiedSourceCount === 0;
  const policyOk =
    reportValidation.ok &&
    regPublicCoverage.ok &&
    reconciledMatchesBatchTested &&
    allPassingBucketsCovered &&
    promotionIntegrityOk;

  // Public anonymized summary (ZERO private Dropbox filenames or paths — privacy canary enforced!)
  const publicSummary = {
    ok: policyOk,
    evaluatedAt: new Date().toISOString(),
    policyVersion: policy.schemaVersion ?? 1,
    reportValidation,
    existingCorpusIntegrity,
    appliedPolicyLimits: {
      maxRegressionsPerCluster: effectiveMaxRegressionsPerCluster,
      maxEdgeCasesPerKind: effectiveMaxEdgeCasesPerKind,
      targetFeatureDonors: effectiveTargetFeatureDonors,
      requiresDefectId: policy?.roles?.['regression-bug']?.requiresDefectId === true,
      createSyntheticPublicReproducer: policy?.roles?.['regression-bug']?.createSyntheticPublicReproducer === true,
    },
    workerBundleSha256: report.workerBundleSha256 || null,
    inputListSha256: report.inputListSha256 || null,
    inputContentSha256: report.inputContentSha256 || null,
    discovery: sanitizeDiscoveryForPublic(report.discovery),
    batchDiscoveredTotal: report.totalDiscoveredInRoot,
    batchSampledOut: report.sampledOutCount ?? 0,
    batchTestedTotal: report.batchTested,
    batchPassCount: report.counts?.PASS ?? 0,
    batchAnomalyCount: report.counts?.FAIL ?? 0,
    batchPassRatePct: report.counts?.PASS_RATE_PCT ?? 0,
    roundTripAttempted: report.counts?.roundTripAttempted ?? 0,
    roundTripReparsedOk: report.counts?.roundTripReparsedOk ?? report.counts?.roundTripVerified ?? 0,
    roundTripCountPreserved: report.counts?.roundTripCountPreserved ?? 0,
    roundTripCountChanged: report.counts?.roundTripCountChanged ?? 0,
    roundTripFailed: report.counts?.roundTripFailed ?? 0,
    siblingPairsEvaluated: report.siblingPairsSummary?.totalPairs ?? 0,
    siblingPairsDivergent: report.siblingPairsSummary?.divergentCount ?? 0,
    versionBreakdown: report.versionBreakdown,
    corpusVerification: {
      totalPinnedCorpusFiles: corpusEntries.length,
      uniqueSha256Count: corpusShaSet.size,
      uncoveredPassingBuckets: uncoveredBuckets,
      regressionPublicReproducerCoverage: regPublicCoverage,
    },
    triageCounts: {
      selectedCandidates: decisions.length,
      promotedVerified: promotedCount,
      alreadyInCorpusBySha256: alreadyCount,
      sourceMissingSkipped: missingSourceCount,
      sourceModifiedSinceScanSkipped: modifiedSourceCount,
      missingScanSha256Skipped: missingScanShaCount,
      existingPinnedIntegrityFailed: existingPinnedFailedCount,
      unselectedHealthyInCoveredBuckets: unselectedHealthyCovered,
      unselectedHealthyInUncoveredBuckets: unselectedHealthyUncovered,
      unselectedAnomalyClusterSiblings: unselectedAnomalySiblings,
      reconciledSum,
      reconciledMatchesBatchTested,
      byRole: decisions.reduce((a, d) => {
        a[d.role] = (a[d.role] || 0) + 1;
        return a;
      }, {}),
    },
    anonymizedDecisions: decisions.map(({ sourcePathPrivate: _redacted, ...rest }) => rest),
  };
  assertNoPrivatePathLeak(publicSummary, 'triage-summary');
  fs.writeFileSync(publicSummaryPath, JSON.stringify(publicSummary, null, 2) + '\n', 'utf8');

  console.log(
    `[triage-promote] Evaluated ${report.batchTested} files -> selected=${decisions.length} (promoted=${promotedCount}, alreadyInCorpus=${alreadyCount}, missingSource=${missingSourceCount}, modifiedSkipped=${modifiedSourceCount}, missingScanSha=${missingScanShaCount}, existingPinnedFailed=${existingPinnedFailedCount}), coveredHealthy=${unselectedHealthyCovered}, uncoveredHealthy=${unselectedHealthyUncovered}, anomalySiblings=${unselectedAnomalySiblings}`,
  );
  if (!regPublicCoverage.ok) {
    console.error(
      `[triage-promote] POLICY VIOLATION (createSyntheticPublicReproducer=true): uncovered local regression(s): ${JSON.stringify(regPublicCoverage.uncoveredLocalRegressions)}`,
    );
  }
  if (!reconciledMatchesBatchTested) {
    console.error(
      `[triage-promote] RECONCILIATION ERROR: reconciledSum=${reconciledSum} != batchTested=${report.batchTested}`,
    );
  }
  if (!allPassingBucketsCovered) {
    console.error(
      `[triage-promote] COVERAGE ERROR: ${uncoveredBuckets.length} passing bucket(s) lack a positive permanent-corpus representative`,
    );
  }
  if (!promotionIntegrityOk) {
    console.error(
      `[triage-promote] PROMOTION INTEGRITY ERROR: existingPinnedFailed=${existingPinnedFailedCount}, missingScanSha=${missingScanShaCount}, copyFailed=${copyFailedCount}, readbackFailed=${readbackFailedCount}, missingSource=${missingSourceCount}, modifiedSource=${modifiedSourceCount}`,
    );
  }
  console.log(`  Public anonymized summary: ${publicSummaryPath}`);
  return publicSummary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apply = process.argv.includes('--apply');
  const reportPath = parseArg('--report', DEFAULT_BATCH_REPORT);
  const publicSummaryPath = parseArg('--public-summary', PUBLIC_SUMMARY_PATH);
  const privateDecisionsPath = parseArg('--private-decisions', PRIVATE_DECISIONS_PATH);
  const summary = runCorpusTriage({ reportPath, apply, publicSummaryPath, privateDecisionsPath });
  process.exit(summary.ok ? 0 : 1);
}
