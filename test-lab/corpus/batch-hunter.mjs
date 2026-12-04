import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const WORKER_BUNDLE = path.join(ROOT, 'test-lab/.builds/batch-hunter-worker.mjs');
const OUT_REPORT = path.join(ROOT, 'test-lab/runs/batch-hunter-latest.json');

function parseArg(name, fallback = null) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}

async function buildWorkerBundle() {
  fs.mkdirSync(path.dirname(WORKER_BUNDLE), { recursive: true });
  await build({
    entryPoints: [path.join(__dirname, 'batch-hunter-worker-entry.ts')],
    outfile: WORKER_BUNDLE,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    minify: false,
    define: {
      __FREE2DCAD_ENABLE_AI__: 'false',
      __FREE2DCAD_TEST_HOOKS__: 'false',
      __FREE2DCAD_MUTANT_HARNESS__: 'false',
    },
    alias: {
      '@geom': path.resolve(ROOT, 'src/libs/geom'),
      '@core': path.resolve(ROOT, 'src/libs/core'),
      '@dxf': path.resolve(ROOT, 'src/libs/dxf'),
      '@dwg': path.resolve(ROOT, 'src/libs/dwg'),
      '@export': path.resolve(ROOT, 'src/libs/export'),
      '@renderer': path.resolve(ROOT, 'src/libs/renderer'),
      '@parametric': path.resolve(ROOT, 'src/libs/parametric'),
      '@scripting': path.resolve(ROOT, 'src/libs/scripting'),
      '@agent': path.resolve(ROOT, 'src/libs/agent'),
      '@cam': path.resolve(ROOT, 'src/libs/cam'),
      '@niche': path.resolve(ROOT, 'src/libs/niche'),
      '@engine': path.resolve(ROOT, 'src/engine'),
    },
    external: ['@mlightcad/libredwg-web'],
    logLevel: 'warning',
  });
}

export function collectCadFiles(rootDir, { maxBytes = 25 * 1024 * 1024, exts = ['.dwg', '.dxf', '.dwt'] } = {}) {
  if (!rootDir || !fs.existsSync(rootDir)) {
    throw new Error(`Batch Hunter root directory does not exist: "${rootDir}"`);
  }
  const rootStat = fs.statSync(rootDir);
  if (!rootStat.isDirectory()) {
    throw new Error(`Batch Hunter root path is not a directory: "${rootDir}"`);
  }
  // Verify root itself is readable (fail loudly on unreadable root!)
  fs.readdirSync(rootDir, { withFileTypes: true });

  const extSet = new Set(exts.map((e) => e.toLowerCase()));
  const found = [];
  const dirReadErrors = [];
  const statErrors = [];
  let totalFilesSeen = 0;
  let excludedOverMaxBytes = 0;
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      dirReadErrors.push({ dir, error: (err?.message || String(err)).slice(0, 160) });
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!extSet.has(ext)) continue;
        totalFilesSeen++;
        try {
          const st = fs.statSync(full);
          if (st.size <= maxBytes) {
            found.push({ filePath: full, ext, sizeBytes: st.size });
          } else {
            excludedOverMaxBytes++;
          }
        } catch (err) {
          statErrors.push({ filePath: full, error: (err?.message || String(err)).slice(0, 160) });
        }
      }
    }
  }
  found.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return {
    files: found,
    discovery: {
      totalFilesSeen,
      eligibleFilesCount: found.length,
      excludedOverMaxBytes,
      maxBytes,
      dirReadErrorCount: dirReadErrors.length,
      statErrorCount: statErrors.length,
      reconciled: totalFilesSeen === found.length + excludedOverMaxBytes + statErrors.length,
      sampleErrors: [...dirReadErrors.slice(0, 5), ...statErrors.slice(0, 5)],
    },
  };
}

export function selectBatch(allFiles, { maxDwg = 2000, maxDwt = 500, maxDxf = 3000 } = {}) {
  const dwgs = allFiles.filter((f) => f.ext === '.dwg');
  const dwts = allFiles.filter((f) => f.ext === '.dwt');
  const dxfs = allFiles.filter((f) => f.ext === '.dxf');

  const pickStratified = (list, rawLimit) => {
    if (rawLimit === Infinity) return [...list];
    const limit = Math.max(0, Math.floor(Number(rawLimit) || 0));
    if (limit === 0 || list.length === 0) return [];
    if (list.length <= limit) return [...list];
    // Stratified sampling across sorted directories + size extremes, strictly bounded by `limit`!
    const bySize = [...list].sort((a, b) => a.sizeBytes - b.sizeBytes);
    const chosen = new Set();
    const smallQuota = Math.min(50, Math.floor(limit * 0.25));
    const largeQuota = Math.min(100, Math.floor(limit * 0.25));
    for (const f of bySize.slice(0, smallQuota)) {
      if (chosen.size >= limit) break;
      chosen.add(f);
    }
    if (largeQuota > 0) {
      for (const f of bySize.slice(-largeQuota)) {
        if (chosen.size >= limit) break;
        chosen.add(f);
      }
    }
    // Stride across path-sorted list for maximum directory/project diversity
    const remaining = limit - chosen.size;
    if (remaining > 0) {
      const step = Math.max(1, list.length / remaining);
      for (let i = 0; i < list.length && chosen.size < limit; i += step) {
        chosen.add(list[Math.floor(i)]);
      }
      // Fill any leftover slots deterministically if collisions occurred
      for (let i = 0; i < list.length && chosen.size < limit; i++) {
        chosen.add(list[i]);
      }
    }
    return Array.from(chosen).slice(0, limit);
  };

  return [
    ...pickStratified(dwgs, maxDwg),
    ...pickStratified(dwts, maxDwt),
    ...pickStratified(dxfs, maxDxf),
  ];
}

async function runPool(items, { workersCount = 6, timeoutMs = 15000 } = {}) {
  const results = new Array(items.length);
  let nextIdx = 0;
  let completed = 0;
  const t0 = Date.now();

  const spawnWorker = () => {
    const w = new Worker(WORKER_BUNDLE);
    return w;
  };

  const runSlot = async () => {
    let w = spawnWorker();
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      const item = items[idx];
      // Do DXFOUT round-trip on every DWT, every 4th DWG, and every 8th DXF (plus any file > 500KB)
      const doRoundTrip = item.ext === '.dwt' || (item.ext === '.dwg' && idx % 4 === 0) || (item.ext === '.dxf' && idx % 8 === 0);

      const res = await new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          w.terminate().catch(() => {});
          w = spawnWorker();
          resolve({
            ok: false,
            category: 'worker_timeout',
            error: `Timed out after ${timeoutMs}ms`,
            sizeBytes: item.sizeBytes,
            ms: timeoutMs,
          });
        }, timeoutMs);

        const onMsg = (msg) => {
          if (settled || msg.id !== idx) return;
          settled = true;
          clearTimeout(timer);
          w.off('message', onMsg);
          w.off('error', onErr);
          w.off('exit', onExit);
          resolve(msg.result);
        };
        const onErr = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          w.terminate().catch(() => {});
          w = spawnWorker();
          resolve({
            ok: false,
            category: 'worker_crash',
            error: (err?.message || String(err)).slice(0, 240),
            sizeBytes: item.sizeBytes,
            ms: 0,
          });
        };
        const onExit = (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          w = spawnWorker();
          resolve({
            ok: false,
            category: 'worker_abort',
            error: `Worker exited unexpectedly with code ${code}`,
            sizeBytes: item.sizeBytes,
            ms: 0,
          });
        };

        w.on('message', onMsg);
        w.on('error', onErr);
        w.on('exit', onExit);
        w.postMessage({ id: idx, filePath: item.filePath, doRoundTrip });
      });

      results[idx] = {
        filePath: item.filePath,
        ext: item.ext,
        sizeBytes: item.sizeBytes,
        ...res,
      };
      completed++;
      if (completed % 250 === 0 || completed === items.length) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        const fails = results.filter((r) => r && !r.ok).length;
        console.log(`[batch-hunter] Progress: ${completed}/${items.length} (${elapsed}s, anomalies=${fails})`);
      }
    }
    await w.terminate().catch(() => {});
  };

  await Promise.all(Array.from({ length: Math.min(workersCount, Math.max(1, items.length)) }, () => runSlot()));
  return results;
}

function analyzeSiblingPairs(results) {
  // Group files in same directory with same stem where both .dwg and .dxf exist
  const byStem = new Map();
  for (const r of results) {
    if (!r || !r.ok) continue;
    const ext = r.ext.toLowerCase();
    if (ext !== '.dwg' && ext !== '.dxf') continue;
    const key = path.join(path.dirname(r.filePath), path.basename(r.filePath, path.extname(r.filePath))).toLowerCase();
    if (!byStem.has(key)) byStem.set(key, {});
    byStem.get(key)[ext] = r;
  }
  const pairs = [];
  for (const [, p] of byStem.entries()) {
    if (!p['.dwg'] || !p['.dxf']) continue;
    const dwg = p['.dwg'];
    const dxf = p['.dxf'];
    const ratio = dxf.totalEntities > 0 ? dwg.totalEntities / dxf.totalEntities : 1;
    pairs.push({
      dwgPath: dwg.filePath,
      dxfPath: dxf.filePath,
      dwgVersion: dwg.detectedVersion,
      dxfVersion: dxf.detectedVersion,
      dwgEntities: dwg.totalEntities,
      dxfEntities: dxf.totalEntities,
      dwgLayers: dwg.layerCount,
      dxfLayers: dxf.layerCount,
      dwgBlocks: dwg.blockCount,
      dxfBlocks: dxf.blockCount,
      entityRatio: Number(ratio.toFixed(3)),
      divergent: Math.abs(dwg.totalEntities - dxf.totalEntities) > Math.max(5, dxf.totalEntities * 0.25),
    });
  }
  return pairs;
}

async function main() {
  const scanRoot = parseArg('--root', '');
  if (!scanRoot) {
    console.error('[batch-hunter] Missing required --root <path-to-cad-folder> argument.');
    process.exit(1);
  }
  const workers = Math.max(1, Math.min(12, Number(parseArg('--workers', '6')) || 6));
  const scanAll = process.argv.includes('--all');
  const maxDwg = scanAll ? Infinity : Number(parseArg('--max-dwg', '2000')) || 2000;
  const maxDwt = scanAll ? Infinity : Number(parseArg('--max-dwt', '500')) || 500;
  const maxDxf = scanAll ? Infinity : Number(parseArg('--max-dxf', '3500')) || 3500;
  const timeoutMs = Number(parseArg('--timeout-ms', '20000')) || 20000;

  console.log(`[batch-hunter] Bundling worker (${WORKER_BUNDLE})...`);
  await buildWorkerBundle();
  const workerBundleSha256 = crypto.createHash('sha256').update(fs.readFileSync(WORKER_BUNDLE)).digest('hex');

  console.log(`[batch-hunter] Scanning ${scanRoot}${scanAll ? ' (--all unlimited)' : ''}...`);
  const { files: allFiles, discovery } = collectCadFiles(scanRoot);
  const byExtAll = allFiles.reduce((a, f) => {
    a[f.ext] = (a[f.ext] || 0) + 1;
    return a;
  }, {});
  const batch = selectBatch(allFiles, { maxDwg, maxDwt, maxDxf });
  const sampledOutCount = Math.max(0, allFiles.length - batch.length);
  const inputListSha256 = crypto
    .createHash('sha256')
    .update(batch.map((f) => `${f.filePath}|${f.sizeBytes}`).join('\n'))
    .digest('hex');
  console.log(
    `[batch-hunter] Discovered ${discovery.totalFilesSeen} CAD files (eligible=${allFiles.length}, overMaxBytes=${discovery.excludedOverMaxBytes}, dirErrs=${discovery.dirReadErrorCount}, statErrs=${discovery.statErrorCount}, byExt=${JSON.stringify(byExtAll)}); testing ${batch.length} (sampledOut=${sampledOutCount}) across ${workers} workers...`,
  );

  const t0 = Date.now();
  const results = await runPool(batch, { workersCount: workers, timeoutMs });
  const durationMs = Date.now() - t0;

  const inputContentSha256 = crypto
    .createHash('sha256')
    .update(results.map((r) => `${r.filePath}|${r.sizeBytes}|${r.sha256 || 'MISSING'}`).join('\n'))
    .digest('hex');

  const passed = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const roundTripAttemptedCount = results.filter((r) => r.roundTripAttempted).length;
  const roundTripReparsedOkCount = results.filter((r) => r.roundTripReparsedOk).length;
  const roundTripCountPreservedCount = results.filter((r) => r.roundTripCountPreserved).length;
  const roundTripCountChangedCount = results.filter((r) => r.roundTripReparsedOk && !r.roundTripCountPreserved).length;
  const roundTripFailedCount = results.filter((r) => r.roundTripAttempted && !r.roundTripReparsedOk).length;

  // Cluster failures by category + normalized signature
  const clusters = {};
  for (const f of failed) {
    const sig = `${f.category || 'unknown'}::${(f.detectedVersion || '?')}::${String(f.error || '')
      .replace(/"[^"]+"/g, '"<FILE>"')
      .replace(/\d+/g, '<N>')
      .slice(0, 120)}`;
    if (!clusters[sig]) {
      clusters[sig] = {
        category: f.category,
        detectedVersion: f.detectedVersion,
        sampleError: f.error,
        count: 0,
        verifiedEmptySourceCount: 0,
        smallestFiles: [],
      };
    }
    clusters[sig].count++;
    if (f.verifiedEmptySource === true) {
      clusters[sig].verifiedEmptySourceCount++;
    }
    clusters[sig].smallestFiles.push({
      filePath: f.filePath,
      sha256: f.sha256 || null,
      sizeBytes: f.sizeBytes,
      error: f.error,
      detectedFormat: f.detectedFormat,
      detectedVersion: f.detectedVersion,
      layerCount: f.layerCount ?? 0,
      blockCount: f.blockCount ?? 0,
      skippedCount: f.skippedCount ?? 0,
      verifiedEmptySource: Boolean(f.verifiedEmptySource),
    });
  }
  for (const c of Object.values(clusters)) {
    c.allMembersVerifiedEmpty = c.count > 0 && c.verifiedEmptySourceCount === c.count;
    c.smallestFiles.sort((a, b) => a.sizeBytes - b.sizeBytes);
    c.smallestFiles = c.smallestFiles.slice(0, 8);
  }

  // Highlight interesting edge-case PASS files (huge entities, extreme coords, many layouts, rare entity types, rich feature donors)
  const edgePassHighlights = {
    largestEntityCount: [...passed].sort((a, b) => (b.totalEntities || 0) - (a.totalEntities || 0)).slice(0, 10),
    extremeCoordinates: [...passed]
      .filter((r) => (r.maxAbsCoord || 0) > 1e6)
      .sort((a, b) => (b.maxAbsCoord || 0) - (a.maxAbsCoord || 0))
      .slice(0, 10),
    mostLayouts: [...passed]
      .filter((r) => (r.layoutCount || 0) > 3)
      .sort((a, b) => (b.layoutCount || 0) - (a.layoutCount || 0))
      .slice(0, 10),
    richFeatureDonors: [...passed]
      .filter((r) => {
        const types = Object.keys(r.entityTypes || {});
        return r.totalEntities >= 30 && r.totalEntities <= 1500 && r.layerCount >= 4 && types.length >= 4 && !r.dxfOutError;
      })
      .sort((a, b) => Object.keys(b.entityTypes || {}).length - Object.keys(a.entityTypes || {}).length || a.sizeBytes - b.sizeBytes)
      .slice(0, 15),
    nonZeroSkipped: [...passed]
      .filter((r) => (r.skippedCount || 0) > 0)
      .sort((a, b) => (b.skippedCount || 0) - (a.skippedCount || 0))
      .slice(0, 10),
  };

  const versionBreakdown = {};
  const smallestPassByBucket = {};
  for (const r of results) {
    const k = `${String(r.detectedFormat || r.ext).toUpperCase()}:${r.detectedVersion || 'UNKNOWN'}`;
    if (!versionBreakdown[k]) versionBreakdown[k] = { total: 0, pass: 0, fail: 0 };
    versionBreakdown[k].total++;
    if (r.ok) {
      versionBreakdown[k].pass++;
      if (!smallestPassByBucket[k] || r.sizeBytes < smallestPassByBucket[k].sizeBytes) {
        smallestPassByBucket[k] = {
          filePath: r.filePath,
          sha256: r.sha256 || null,
          ext: r.ext,
          detectedFormat: r.detectedFormat,
          detectedVersion: r.detectedVersion,
          sizeBytes: r.sizeBytes,
          totalEntities: r.totalEntities,
        };
      }
    } else {
      versionBreakdown[k].fail++;
    }
  }

  const siblingPairs = analyzeSiblingPairs(results);
  const divergentPairs = siblingPairs.filter((p) => p.divergent);

  const report = {
    executedAt: new Date().toISOString(),
    scanRoot,
    scanAll,
    workerBundleSha256,
    inputListSha256,
    inputContentSha256,
    discovery,
    totalDiscoveredInRoot: allFiles.length,
    sampledOutCount,
    batchTested: results.length,
    durationMs,
    counts: {
      PASS: passed.length,
      FAIL: failed.length,
      PASS_RATE_PCT: Number(((passed.length / Math.max(1, results.length)) * 100).toFixed(2)),
      roundTripAttempted: roundTripAttemptedCount,
      roundTripReparsedOk: roundTripReparsedOkCount,
      roundTripCountPreserved: roundTripCountPreservedCount,
      roundTripCountChanged: roundTripCountChangedCount,
      roundTripFailed: roundTripFailedCount,
    },
    versionBreakdown,
    smallestPassByBucket,
    clusterCount: Object.keys(clusters).length,
    clusters: Object.entries(clusters)
      .map(([signature, data]) => ({ signature, ...data }))
      .sort((a, b) => b.count - a.count),
    siblingPairsSummary: {
      totalPairs: siblingPairs.length,
      divergentCount: divergentPairs.length,
      topDivergent: divergentPairs.slice(0, 15),
    },
    edgePassHighlights: Object.fromEntries(
      Object.entries(edgePassHighlights).map(([k, arr]) => [
        k,
        arr.map((r) => ({
          filePath: r.filePath,
          sha256: r.sha256 || null,
          ext: r.ext,
          detectedFormat: r.detectedFormat,
          detectedVersion: r.detectedVersion,
          sizeBytes: r.sizeBytes,
          totalEntities: r.totalEntities,
          modelCount: r.modelCount,
          paperCount: r.paperCount,
          layerCount: r.layerCount,
          blockCount: r.blockCount,
          layoutCount: r.layoutCount,
          skippedCount: r.skippedCount,
          maxAbsCoord: r.maxAbsCoord,
          entityTypes: r.entityTypes,
          roundTripReparsedOk: Boolean(r.roundTripReparsedOk),
          roundTripCountPreserved: Boolean(r.roundTripCountPreserved),
        })),
      ]),
    ),
  };

  fs.mkdirSync(path.dirname(OUT_REPORT), { recursive: true });
  fs.writeFileSync(OUT_REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`\n=== BATCH HUNTER COMPLETE (${(durationMs / 1000).toFixed(1)}s) ===`);
  console.log(
    `Tested: ${results.length}/${allFiles.length} eligible (${discovery.totalFilesSeen} seen, ${discovery.excludedOverMaxBytes} >maxBytes, ${sampledOutCount} sampledOut) | PASS: ${passed.length} (${report.counts.PASS_RATE_PCT}%) | RT reparsedOk=${roundTripReparsedOkCount}/${roundTripAttemptedCount} (countPreserved=${roundTripCountPreservedCount}, countChanged=${roundTripCountChangedCount}) | ANOMALIES: ${failed.length} across ${report.clusterCount} cluster(s)`,
  );
  console.log(`Sibling DWG+DXF pairs: ${siblingPairs.length} (${divergentPairs.length} divergent)`);
  console.log('\nTop failure clusters:');
  for (const c of report.clusters.slice(0, 15)) {
    console.log(`  [${String(c.count).padStart(4)}x] ${c.category} (${c.detectedVersion}) — ${String(c.sampleError || '').slice(0, 110)}`);
  }
  console.log(`\nFull private report written to: ${OUT_REPORT}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[batch-hunter] Fatal:', err);
    process.exit(1);
  });
}
