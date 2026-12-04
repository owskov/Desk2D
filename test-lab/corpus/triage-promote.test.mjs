import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  validateBatchReport,
  safeCopyToBucket,
  runCorpusTriage,
} from './triage-promote.mjs';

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

describe('triage-promote validation, scan-time hash enforcement & fail-closed behavior', () => {
  it('accepts a valid consistent batch report and rejects empty/corrupt/unreconciled reports', () => {
    const tmp = makeTempDir();
    const dxfPath = path.join(tmp, 'sample.dxf');
    const dxfBytes = Buffer.from('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n', 'utf8');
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
    const dxfBytes = Buffer.from('0\nEOF\n', 'utf8');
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
    const dxfBytes = Buffer.from('0\nEOF\n', 'utf8');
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

  it('safeCopyToBucket refuses missing/invalid expectedSha256 and refuses modified file bytes without copying', () => {
    const tmp = makeTempDir();
    const src = path.join(tmp, 'drawing.dxf');
    const origBytes = Buffer.from('0\nSECTION\n0\nEOF\n', 'utf8');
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

    // Mutate file after scan -> shaMismatch, zero files copied
    fs.writeFileSync(src, Buffer.from('TAMPERED CONTENT', 'utf8'));
    const mismatch = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(mismatch.shaMismatch).toBe(true);
    expect(fs.existsSync(destRoot)).toBe(false);

    // Restore original bytes -> succeeds and copied bytes match expectedSha256
    fs.writeFileSync(src, origBytes);
    const okCopy = safeCopyToBucket(src, 'feature-donors', 'donor01', existingHashes, origSha, {
      localDropboxDir: destRoot,
    });
    expect(okCopy.alreadyExists).toBe(false);
    expect(okCopy.sha256).toBe(origSha);
    expect(fs.existsSync(okCopy.destAbs)).toBe(true);
    expect(sha256Buf(fs.readFileSync(okCopy.destAbs))).toBe(origSha);
  });

  it('runCorpusTriage fails closed with ok:false, exit 1, zero disk writes on invalid reports, and zero path leaks', () => {
    const tmp = makeTempDir();
    const dxfPath = path.join(tmp, 'sample.dxf');
    const dxfBytes = Buffer.from('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n', 'utf8');
    fs.writeFileSync(dxfPath, dxfBytes);

    const outSummary = path.join(tmp, 'out-summary.json');
    const outPrivate = path.join(tmp, 'out-private.json');

    // Hostile report with private path injected into bucket key & discovery.reconciled = false
    const hostile = makeMinimalValidReport(dxfPath, dxfBytes);
    hostile.discovery.reconciled = false;
    hostile.versionBreakdown['D:\\Dropbox\\SecretClient\\Plan.dwg'] = { total: 'bad', pass: 0, fail: 0 };
    const hostileReportPath = path.join(tmp, 'hostile-report.json');
    fs.writeFileSync(hostileReportPath, JSON.stringify(hostile), 'utf8');

    const res = runCorpusTriage({
      reportPath: hostileReportPath,
      apply: false,
      privateDecisionsPath: outPrivate,
      publicSummaryPath: outSummary,
    });
    expect(res.ok).toBe(false);
    expect(res.reportValidation.ok).toBe(false);
    expect(JSON.stringify(res)).not.toContain('SecretClient');
    expect(JSON.stringify(res)).not.toContain('Dropbox');
    expect(fs.existsSync(outSummary)).toBe(false);
    expect(fs.existsSync(outPrivate)).toBe(false);

    // CLI subprocess exits with code 1 and does not modify repo triage-summary.json
    const repoSummaryPath = path.resolve(process.cwd(), 'test-lab/corpus/triage-summary.json');
    const beforeRepoSummary = fs.readFileSync(repoSummaryPath, 'utf8');
    let exitCode = 0;
    try {
      execFileSync(process.execPath, ['test-lab/corpus/triage-promote.mjs', '--report', hostileReportPath], {
        stdio: 'pipe',
      });
    } catch (err) {
      exitCode = err.status ?? 1;
    }
    expect(exitCode).toBe(1);
    expect(fs.readFileSync(repoSummaryPath, 'utf8')).toBe(beforeRepoSummary);

    // Valid report with modified source file on disk -> dry-run returns ok:false (sourceModifiedSinceScanSkipped: 1)
    const validReportPath = path.join(tmp, 'valid-report.json');
    fs.writeFileSync(validReportPath, JSON.stringify(makeMinimalValidReport(dxfPath, dxfBytes)), 'utf8');
    fs.writeFileSync(dxfPath, Buffer.from('CHANGED_AFTER_SCAN', 'utf8'));
    const modRes = runCorpusTriage({
      reportPath: validReportPath,
      apply: false,
      privateDecisionsPath: outPrivate,
      publicSummaryPath: outSummary,
    });
    expect(modRes.ok).toBe(false);
    expect(modRes.triageCounts.sourceModifiedSinceScanSkipped).toBe(1);
  });
});
