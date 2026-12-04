import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  validateBatchReport,
  safeCopyToBucket,
  runCorpusTriage,
} from './triage-promote.mjs';
import {
  rebuildManifests,
  verifyPinnedManifestIntegrity,
} from './manage-corpus.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIAGE_SCRIPT_PATH = path.resolve(__dirname, 'triage-promote.mjs');
const POLICY_PATH = path.resolve(__dirname, 'triage-policy.json');

const VALID_HEX_A = 'a'.repeat(64);
const VALID_HEX_B = 'b'.repeat(64);
const VALID_HEX_C = 'c'.repeat(64);

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-triage-test-'));
  tempDirs.push(dir);
  return dir;
}

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeSampleDxfBytes(tag = 'A') {
  return Buffer.from(
    [
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', `LAYER_${tag}`, '10', '0', '20', '0', '11', '100', '21', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n'),
    'utf8',
  );
}

function makeMinimalValidReport(sampleFilePath, sampleBytes) {
  const fileHash = sha256Buf(sampleBytes);
  return {
    executedAt: '2026-12-04T12:00:00.000Z',
    scanAll: true,
    workerBundleSha256: VALID_HEX_A,
    inputListSha256: VALID_HEX_B,
    inputContentSha256: VALID_HEX_C,
    discovery: {
      totalFilesSeen: 1,
      eligibleFilesCount: 1,
      excludedOverMaxBytes: 0,
      maxBytes: 26214400,
      dirReadErrorCount: 0,
      statErrorCount: 0,
      reconciled: true,
      sampleErrors: [],
    },
    totalDiscoveredInRoot: 1,
    sampledOutCount: 0,
    batchTested: 1,
    durationMs: 42,
    counts: {
      PASS: 1,
      FAIL: 0,
      PASS_RATE_PCT: 100,
      roundTripAttempted: 1,
      roundTripReparsedOk: 1,
      roundTripCountPreserved: 1,
      roundTripCountChanged: 0,
      roundTripFailed: 0,
    },
    versionBreakdown: {
      'DXF:AC1015': { total: 1, pass: 1, fail: 0 },
    },
    smallestPassByBucket: {
      'DXF:AC1015': {
        filePath: sampleFilePath,
        sha256: fileHash,
        ext: '.dxf',
        detectedFormat: 'dxf',
        detectedVersion: 'AC1015',
        sizeBytes: sampleBytes.length,
        totalEntities: 4,
      },
    },
    clusterCount: 0,
    clusters: [],
    siblingPairsSummary: {
      totalPairs: 0,
      divergentCount: 0,
      topDivergent: [],
    },
    edgePassHighlights: {
      largestEntityCount: [],
      extremeCoordinates: [],
      mostLayouts: [],
      richFeatureDonors: [
        {
          filePath: sampleFilePath,
          sha256: fileHash,
          ext: '.dxf',
          detectedFormat: 'dxf',
          detectedVersion: 'AC1015',
          sizeBytes: sampleBytes.length,
          totalEntities: 40,
          layerCount: 4,
          entityTypes: { LINE: 20, CIRCLE: 10, ARC: 5, LWPOLYLINE: 5 },
        },
      ],
      nonZeroSkipped: [],
    },
  };
}

function makeIsolatedCorpus(tmp) {
  const publicCorpusDir = path.join(tmp, 'public');
  const localDropboxDir = path.join(tmp, 'local-dropbox');
  const publicManifestPath = path.join(tmp, 'manifest.json');
  const localManifestPath = path.join(tmp, 'local-manifest.json');
  const publicSummaryPath = path.join(tmp, 'triage-summary.json');
  const privateDecisionsPath = path.join(tmp, 'triage-decisions-private.json');
  fs.mkdirSync(publicCorpusDir, { recursive: true });
  fs.mkdirSync(localDropboxDir, { recursive: true });
  fs.writeFileSync(publicManifestPath, JSON.stringify({ schemaVersion: 1, files: [] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(localManifestPath, JSON.stringify({ schemaVersion: 1, files: [] }, null, 2) + '\n', 'utf8');
  return {
    publicCorpusDir,
    localDropboxDir,
    publicManifestPath,
    localManifestPath,
    publicSummaryPath,
    privateDecisionsPath,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('triage-promote validation, scan-time hash enforcement & immutable corpus integrity', () => {
  it('accepts a valid consistent batch report and rejects empty/corrupt/unreconciled reports', () => {
    const tmp = makeTempDir();
    const dxfPath = path.join(tmp, 'sample.dxf');
    const dxfBytes = makeSampleDxfBytes('VALID');
    fs.writeFileSync(dxfPath, dxfBytes);

    const valid = makeMinimalValidReport(dxfPath, dxfBytes);
    expect(validateBatchReport(valid)).toEqual({ ok: true, errors: [] });

    // Empty object, null, array
    expect(validateBatchReport({}).ok).toBe(false);
    expect(validateBatchReport(null).ok).toBe(false);
    expect(validateBatchReport([]).ok).toBe(false);

    // discovery.reconciled false or string "true" or non-zero errors
    expect(validateBatchReport({ ...valid, discovery: { ...valid.discovery, reconciled: false } }).ok).toBe(false);
    expect(validateBatchReport({ ...valid, discovery: { ...valid.discovery, reconciled: 'true' } }).ok).toBe(false);
    expect(validateBatchReport({ ...valid, discovery: { ...valid.discovery, dirReadErrorCount: 1 } }).ok).toBe(false);
    expect(validateBatchReport({ ...valid, discovery: { ...valid.discovery, statErrorCount: 1 } }).ok).toBe(false);
    expect(validateBatchReport({ ...valid, discovery: { ...valid.discovery, totalFilesSeen: 2 } }).ok).toBe(false);
  });

  it('rejects contradictory counts including roundTripAttempted > PASS and siblingPairs*2 > PASS', () => {
    const tmp = makeTempDir();
    const dxfPath = path.join(tmp, 'sample.dxf');
    const dxfBytes = makeSampleDxfBytes('COUNTS');
    fs.writeFileSync(dxfPath, dxfBytes);
    const valid = makeMinimalValidReport(dxfPath, dxfBytes);

    // Impossible: 2 round-trip attempts in a 1-file batch
    const rtExceedsPass = {
      ...valid,
      counts: {
        ...valid.counts,
        roundTripAttempted: 2,
        roundTripReparsedOk: 2,
        roundTripCountPreserved: 2,
        roundTripCountChanged: 0,
        roundTripFailed: 0,
      },
    };
    const rtRes = validateBatchReport(rtExceedsPass);
    expect(rtRes.ok).toBe(false);
    expect(rtRes.errors.some((e) => e.includes('roundTripAttempted'))).toBe(true);

    // Impossible: 1 sibling pair (needs 2 passing files) in a 1-file batch
    const sibRes = validateBatchReport({
      ...valid,
      siblingPairsSummary: { totalPairs: 1, divergentCount: 0 },
    });
    expect(sibRes.ok).toBe(false);
    expect(sibRes.errors.some((e) => e.includes('siblingPairsSummary'))).toBe(true);

    // Contradictory scanAll=true with sampledOutCount > 0
    const scanAllRes = validateBatchReport({
      ...valid,
      scanAll: true,
      sampledOutCount: 1,
      totalDiscoveredInRoot: 2,
      discovery: { ...valid.discovery, totalFilesSeen: 2, eligibleFilesCount: 2 },
    });
    expect(scanAllRes.ok).toBe(false);

    // Contradictory PASS_RATE_PCT
    const pctRes = validateBatchReport({
      ...valid,
      counts: { ...valid.counts, PASS_RATE_PCT: 50 },
    });
    expect(pctRes.ok).toBe(false);
  });

  it('requires valid 64-hex scan-time sha256 on all candidates across clusters, highlights, and smallestPassByBucket', () => {
    const tmp = makeTempDir();
    const dxfPath = path.join(tmp, 'sample.dxf');
    const dxfBytes = makeSampleDxfBytes('SHA');
    fs.writeFileSync(dxfPath, dxfBytes);
    const valid = makeMinimalValidReport(dxfPath, dxfBytes);

    // Remove sha256 from richFeatureDonors candidate
    const noDonorSha = structuredClone(valid);
    delete noDonorSha.edgePassHighlights.richFeatureDonors[0].sha256;
    expect(validateBatchReport(noDonorSha).ok).toBe(false);

    // Remove sha256 from smallestPassByBucket candidate
    const noBucketSha = structuredClone(valid);
    delete noBucketSha.smallestPassByBucket['DXF:AC1015'].sha256;
    expect(validateBatchReport(noBucketSha).ok).toBe(false);

    // Remove sha256 from cluster smallestFiles candidate
    const withClusterNoSha = {
      ...valid,
      discovery: { ...valid.discovery, totalFilesSeen: 2, eligibleFilesCount: 2 },
      totalDiscoveredInRoot: 2,
      batchTested: 2,
      counts: { ...valid.counts, PASS: 1, FAIL: 1, PASS_RATE_PCT: 50 },
      versionBreakdown: { 'DXF:AC1015': { total: 2, pass: 1, fail: 1 } },
      clusterCount: 1,
      clusters: [
        {
          category: 'dxf_parse_error',
          count: 1,
          smallestFiles: [{ filePath: dxfPath, sizeBytes: dxfBytes.length }],
        },
      ],
    };
    const clRes = validateBatchReport(withClusterNoSha);
    expect(clRes.ok).toBe(false);
    expect(clRes.errors.some((e) => e.includes('clusters[0].smallestFiles[0].sha256'))).toBe(true);
  });

  it('safeCopyToBucket refuses missing hash, modified source, and tampered/missing pinned duplicates while allowing verified duplicates', () => {
    const tmp = makeTempDir();
    const src = path.join(tmp, 'drawing.dxf');
    const origBytes = makeSampleDxfBytes('COPY');
    const origSha = sha256Buf(origBytes);
    fs.writeFileSync(src, origBytes);
    const destRoot = path.join(tmp, 'local-dropbox');
    const existingHashes = new Map();

    // Missing or invalid expectedSha256 must fail closed and never copy
    expect(safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, null, { localDropboxDir: destRoot })).toEqual({
      missingExpectedSha256: true,
    });
    expect(
      safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, 'not-a-sha', { localDropboxDir: destRoot }),
    ).toEqual({
      missingExpectedSha256: true,
    });
    expect(fs.existsSync(destRoot)).toBe(false);

    // Mutate source after scan -> shaMismatch, zero files copied
    fs.writeFileSync(src, Buffer.from('TAMPERED CONTENT', 'utf8'));
    const mismatch = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(mismatch.shaMismatch).toBe(true);
    expect(fs.existsSync(destRoot)).toBe(false);

    // Restore original source bytes -> succeeds and copied bytes match expectedSha256
    fs.writeFileSync(src, origBytes);
    const okCopy = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(okCopy.alreadyExists).toBe(false);
    expect(okCopy.sha256).toBe(origSha);
    expect(fs.existsSync(okCopy.destAbs)).toBe(true);
    expect(sha256Buf(fs.readFileSync(okCopy.destAbs))).toBe(origSha);

    // Deduplication succeeds when pinned bytes still match expectedSha256
    existingHashes.set(origSha, { id: 'dbx-donor-01', relPath: okCopy.destRel, corpusRole: 'feature-donor' });
    const dedupOk = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(dedupOk.alreadyExists).toBe(true);
    expect(dedupOk.sha256).toBe(origSha);

    // Tamper ONLY the pinned corpus copy -> duplicate check MUST fail closed with existingPinnedMismatch
    fs.writeFileSync(okCopy.destAbs, Buffer.from('CORRUPTED_PINNED_COPY', 'utf8'));
    const tamperedDup = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(tamperedDup.existingPinnedMismatch).toBe(true);
    expect(tamperedDup.alreadyExists).toBeUndefined();

    // Delete pinned corpus copy -> duplicate check MUST fail closed with existingPinnedMissing
    fs.rmSync(okCopy.destAbs);
    const missingDup = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(missingDup.existingPinnedMissing).toBe(true);
  });

  it('runCorpusTriage succeeds end-to-end on --apply, deduplicates cleanly on rerun, and blocks silent re-pinning if a pinned fixture is altered', () => {
    const tmp = makeTempDir();
    const corpus = makeIsolatedCorpus(tmp);
    const srcDxf = path.join(tmp, 'donor.dxf');
    const origBytes = makeSampleDxfBytes('DONOR');
    const origSha = sha256Buf(origBytes);
    fs.writeFileSync(srcDxf, origBytes);

    const reportPath = path.join(tmp, 'batch-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(makeMinimalValidReport(srcDxf, origBytes), null, 2), 'utf8');

    // 1. Initial --apply promotion succeeds end-to-end
    const first = runCorpusTriage({ reportPath, policyPath: POLICY_PATH, apply: true, ...corpus });
    expect(first.ok).toBe(true);
    expect(first.reportValidation.ok).toBe(true);
    expect(first.existingCorpusIntegrity.ok).toBe(true);
    expect(first.triageCounts.promotedVerified).toBe(1);
    expect(first.triageCounts.reconciledMatchesBatchTested).toBe(true);

    const manifestAfterPromote = fs.readFileSync(corpus.localManifestPath, 'utf8');
    const parsedManifest = JSON.parse(manifestAfterPromote);
    expect(parsedManifest.files).toHaveLength(1);
    expect(parsedManifest.files[0].sha256).toBe(origSha);

    // 2. Second --apply rerun with unchanged pinned copy deduplicates cleanly
    const second = runCorpusTriage({ reportPath, policyPath: POLICY_PATH, apply: true, ...corpus });
    expect(second.ok).toBe(true);
    expect(second.triageCounts.alreadyInCorpusBySha256).toBe(1);
    expect(second.triageCounts.promotedVerified).toBe(0);
    const manifestBeforeTamper = fs.readFileSync(corpus.localManifestPath, 'utf8');

    // 3. Tamper ONLY the pinned copy while keeping source & report unchanged (Sol R9 P1 repro)
    const pinnedAbs = path.join(corpus.localDropboxDir, parsedManifest.files[0].relPath);
    fs.writeFileSync(pinnedAbs, makeSampleDxfBytes('TAMPERED_PINNED'));

    // verifyPinnedManifestIntegrity catches the mismatch
    const integrity = verifyPinnedManifestIntegrity(corpus);
    expect(integrity.ok).toBe(false);

    // rebuildManifests refuses to silently re-pin without explicit allowRepin: true
    expect(() => rebuildManifests({ policyPath: POLICY_PATH, ...corpus })).toThrow(/Immutable corpus integrity violation/i);
    expect(fs.readFileSync(corpus.localManifestPath, 'utf8')).toBe(manifestBeforeTamper);

    // Rerun --apply MUST fail closed with ok: false and MUST NOT rewrite local-manifest.json
    const afterTamper = runCorpusTriage({ reportPath, policyPath: POLICY_PATH, apply: true, ...corpus });
    expect(afterTamper.ok).toBe(false);
    expect(afterTamper.existingCorpusIntegrity.ok).toBe(false);
    expect(afterTamper.triageCounts.existingPinnedIntegrityFailed).toBeGreaterThan(0);
    expect(fs.readFileSync(corpus.localManifestPath, 'utf8')).toBe(manifestBeforeTamper);
    expect(JSON.parse(fs.readFileSync(corpus.localManifestPath, 'utf8')).files[0].sha256).toBe(origSha);
  });

  it('runCorpusTriage rejects single-defect invalid reports, prevents private path leaks, and exits 1 via CLI without touching output paths', () => {
    const tmp = makeTempDir();
    const corpus = makeIsolatedCorpus(tmp);
    const dxfPath = path.join(tmp, 'sample.dxf');
    const dxfBytes = makeSampleDxfBytes('NEG');
    fs.writeFileSync(dxfPath, dxfBytes);

    // Single defect A: discovery.reconciled = false alone
    const unrec = makeMinimalValidReport(dxfPath, dxfBytes);
    unrec.discovery.reconciled = false;
    const unrecPath = path.join(tmp, 'unrec.json');
    fs.writeFileSync(unrecPath, JSON.stringify(unrec), 'utf8');
    const unrecRes = runCorpusTriage({ reportPath: unrecPath, policyPath: POLICY_PATH, apply: false, ...corpus });
    expect(unrecRes.ok).toBe(false);
    expect(unrecRes.reportValidation.errors).toEqual(['discovery.reconciled must be true']);
    expect(fs.existsSync(corpus.publicSummaryPath)).toBe(false);

    // Single defect B: hostile private path injected into bucket key alone (no path leak in errors!)
    const hostileBucket = makeMinimalValidReport(dxfPath, dxfBytes);
    const hostileKey = ['D:', 'Dropbox', 'SecretClient', 'Plan.dwg'].join('\\');
    hostileBucket.versionBreakdown[hostileKey] = { total: 'bad', pass: 0, fail: 0 };
    const hostilePath = path.join(tmp, 'hostile-bucket.json');
    fs.writeFileSync(hostilePath, JSON.stringify(hostileBucket), 'utf8');
    const hostileRes = runCorpusTriage({ reportPath: hostilePath, policyPath: POLICY_PATH, apply: false, ...corpus });
    expect(hostileRes.ok).toBe(false);
    expect(JSON.stringify(hostileRes)).not.toContain('SecretClient');
    expect(JSON.stringify(hostileRes)).not.toContain('Dropbox');
    expect(fs.existsSync(corpus.publicSummaryPath)).toBe(false);

    // CLI subprocess with absolute script path and temp output paths exits 1 with zero file writes
    const cliSummary = path.join(tmp, 'cli-summary.json');
    const cliPrivate = path.join(tmp, 'cli-private.json');
    let exitCode = 0;
    try {
      execFileSync(
        process.execPath,
        [TRIAGE_SCRIPT_PATH, '--report', hostilePath, '--public-summary', cliSummary, '--private-decisions', cliPrivate],
        { stdio: 'pipe', cwd: tmp },
      );
    } catch (err) {
      exitCode = err.status ?? 1;
    }
    expect(exitCode).toBe(1);
    expect(fs.existsSync(cliSummary)).toBe(false);
    expect(fs.existsSync(cliPrivate)).toBe(false);

    // Valid report with modified source file on disk -> dry-run returns ok:false (sourceModifiedSinceScanSkipped: 1)
    const validReportPath = path.join(tmp, 'valid-report.json');
    fs.writeFileSync(validReportPath, JSON.stringify(makeMinimalValidReport(dxfPath, dxfBytes)), 'utf8');
    fs.writeFileSync(dxfPath, Buffer.from('CHANGED_AFTER_SCAN', 'utf8'));
    const modRes = runCorpusTriage({ reportPath: validReportPath, policyPath: POLICY_PATH, apply: false, ...corpus });
    expect(modRes.ok).toBe(false);
    expect(modRes.triageCounts.sourceModifiedSinceScanSkipped).toBe(1);
  });

  it('assigns unique content-addressed donor IDs across consecutive batches and preserves deduplication (Sol R10 P1-2)', () => {
    const tmp = makeTempDir();
    const corpus = makeIsolatedCorpus(tmp);

    const dxfA = path.join(tmp, 'donorA.dxf');
    const bytesA = makeSampleDxfBytes('BATCH_A');
    const shaA = sha256Buf(bytesA);
    fs.writeFileSync(dxfA, bytesA);

    const dxfB = path.join(tmp, 'donorB.dxf');
    const bytesB = makeSampleDxfBytes('BATCH_B');
    const shaB = sha256Buf(bytesB);
    fs.writeFileSync(dxfB, bytesB);

    const reportA = path.join(tmp, 'reportA.json');
    const reportB = path.join(tmp, 'reportB.json');
    fs.writeFileSync(reportA, JSON.stringify(makeMinimalValidReport(dxfA, bytesA)), 'utf8');
    fs.writeFileSync(reportB, JSON.stringify(makeMinimalValidReport(dxfB, bytesB)), 'utf8');

    const resA = runCorpusTriage({ reportPath: reportA, policyPath: POLICY_PATH, apply: true, ...corpus });
    expect(resA.ok).toBe(true);
    expect(resA.triageCounts.promotedVerified).toBe(1);

    const resB = runCorpusTriage({ reportPath: reportB, policyPath: POLICY_PATH, apply: true, ...corpus });
    expect(resB.ok).toBe(true);
    expect(resB.triageCounts.promotedVerified).toBe(1);

    const manifest = JSON.parse(fs.readFileSync(corpus.localManifestPath, 'utf8'));
    expect(manifest.files).toHaveLength(2);
    const ids = manifest.files.map((f) => f.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(`dbx-donor-${shaA.slice(0, 8)}-dxf-ac1015`);
    expect(ids).toContain(`dbx-donor-${shaB.slice(0, 8)}-dxf-ac1015`);

    // Reapplying the FIRST report MUST succeed cleanly via deduplication with zero integrity errors
    const rerunA = runCorpusTriage({ reportPath: reportA, policyPath: POLICY_PATH, apply: true, ...corpus });
    expect(rerunA.ok).toBe(true);
    expect(rerunA.triageCounts.alreadyInCorpusBySha256).toBe(1);
    expect(rerunA.triageCounts.existingPinnedIntegrityFailed).toBe(0);
  });

  it('blocks TOCTOU mid-rebuild fixture tampering and keeps local-dropbox error messages anonymized (Sol R10 P1-1 + Carbon P3-1)', () => {
    const tmp = makeTempDir();
    const corpus = makeIsolatedCorpus(tmp);

    // Seed one pinned public fixture and one pinned local fixture with a legacy customer-style filename
    const pubFile = path.join(corpus.publicCorpusDir, 'pinned.dxf');
    const pubBytes = makeSampleDxfBytes('PUB_PINNED');
    const pubSha = sha256Buf(pubBytes);
    fs.writeFileSync(pubFile, pubBytes);

    const localLegacyRel = 'dxf/01_CustomerSecretDrawing.dxf';
    const localFile = path.join(corpus.localDropboxDir, localLegacyRel);
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    const locBytes = makeSampleDxfBytes('LOC_PINNED');
    fs.writeFileSync(localFile, locBytes);

    rebuildManifests({ policyPath: POLICY_PATH, ...corpus });
    const pubManifestBefore = fs.readFileSync(corpus.publicManifestPath, 'utf8');

    // Verify local-dropbox integrity errors omit legacy relPath filenames when id is present (Carbon P3-1)
    fs.writeFileSync(localFile, makeSampleDxfBytes('LOC_TAMPERED'));
    const locCheck = verifyPinnedManifestIntegrity(corpus);
    expect(locCheck.ok).toBe(false);
    expect(JSON.stringify(locCheck.errors)).not.toContain('CustomerSecretDrawing');
    fs.writeFileSync(localFile, locBytes);

    // Simulate TOCTOU: flip the public fixture on disk RIGHT AFTER the preflight integrity read finishes!
    const origReadFileSync = fs.readFileSync.bind(fs);
    let pubReads = 0;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation((p, ...rest) => {
      const data = origReadFileSync(p, ...rest);
      if (typeof p === 'string' && path.resolve(p) === path.resolve(pubFile)) {
        pubReads++;
        if (pubReads >= 2) {
          return makeSampleDxfBytes('PUB_TOCTOU_SWAPPED');
        }
      }
      return data;
    });
    try {
      expect(() => rebuildManifests({ policyPath: POLICY_PATH, ...corpus })).toThrow(
        /Immutable corpus integrity violation \(TOCTOU\)/i,
      );
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(corpus.publicManifestPath, 'utf8')).toBe(pubManifestBefore);
    expect(JSON.parse(fs.readFileSync(corpus.publicManifestPath, 'utf8')).files[0].sha256).toBe(pubSha);
  });
});
