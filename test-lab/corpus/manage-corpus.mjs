/**
 * Desk2D Test Lab — Immutable CAD Test Corpus Manager.
 *
 * Manages TWO strictly separated corpus tiers:
 *   1. `test-lab/corpus/public/`       — Open-source / public-domain / synthetic multi-version CAD samples
 *                                        (committed in git, pinned in `test-lab/corpus/manifest.json`).
 *   2. `test-lab/corpus/local-dropbox/` — Gitignored local copies of real-world user CAD drawings from Dropbox
 *                                        (NEVER committed to git or bundled into release archives; pinned locally
 *                                        in gitignored `test-lab/corpus/local-manifest.json` with anonymized IDs).
 *
 * Detects exact binary DWG headers (`AC1004`..`AC1032`), ASCII/Binary DXF `$ACADVER`, `.f2d`/`.dwt`, `.svg`, `.pdf`,
 * assigns progressive test waves (Wave 1 Smoke -> Wave 2 Broad Version Matrix -> Wave 3 Heavy/Complex -> Wave 4 Full),
 * and verifies SHA-256 immutability before every run so the exact same files are re-tested across app versions!
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CORPUS_DIR = __dirname;
export const PUBLIC_CORPUS_DIR = path.join(CORPUS_DIR, 'public');
export const LOCAL_DROPBOX_DIR = path.join(CORPUS_DIR, 'local-dropbox');
export const PUBLIC_MANIFEST_PATH = path.join(CORPUS_DIR, 'manifest.json');
export const LOCAL_MANIFEST_PATH = path.join(CORPUS_DIR, 'local-manifest.json');
export const TRIAGE_POLICY_PATH = path.join(CORPUS_DIR, 'triage-policy.json');

export function loadTriagePolicy(policyPath = TRIAGE_POLICY_PATH) {
  if (!fs.existsSync(policyPath)) {
    throw new Error(`Triage policy missing: ${policyPath}`);
  }
  return JSON.parse(fs.readFileSync(policyPath, 'utf8'));
}

export const DWG_VERSION_LABELS = {
  AC1002: 'R2.5',
  AC1003: 'R2.6',
  AC1004: 'R9',
  AC1006: 'R10',
  AC1009: 'R11/R12',
  AC1012: 'R13',
  AC1014: 'R14',
  AC1015: 'R2000',
  AC1018: 'R2004',
  AC1021: 'R2007',
  AC1024: 'R2010',
  AC1027: 'R2013',
  AC1032: 'R2018+',
};

export const TARGET_DWG_VERSIONS = [
  'AC1004', 'AC1006', 'AC1009', 'AC1012', 'AC1014',
  'AC1015', 'AC1018', 'AC1021', 'AC1024', 'AC1027', 'AC1032',
];
export const TARGET_DXF_VERSIONS = [
  'AC1009', 'AC1015', 'AC1018', 'AC1021', 'AC1024', 'AC1027', 'AC1032', 'BINARY_DXF',
];

export function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Inspect file header bytes to detect exact CAD format and version without external dependencies.
 */
export function detectCadFileVersion(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, '');
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const headLen = Math.min(stat.size, ext === 'dxf' ? 65536 : 4096);
    const buf = Buffer.alloc(headLen);
    fs.readSync(fd, buf, 0, headLen, 0);

    if (stat.size === 0) {
      return { format: ext || 'unknown', cadVersion: 'EMPTY_0B', versionLabel: 'Empty 0B', sizeBytes: 0 };
    }

    if (ext === 'dwg') {
      const code = buf.subarray(0, 6).toString('ascii');
      const valid = /^AC10\d\d$/.test(code);
      return {
        format: 'dwg',
        cadVersion: valid ? code : 'UNKNOWN',
        versionLabel: valid ? DWG_VERSION_LABELS[code] || code : 'UNKNOWN',
        sizeBytes: stat.size,
      };
    }

    if (ext === 'dxf') {
      if (buf.length >= 4 && (buf[0] === 0x08 || buf[0] === 0xc8) && buf[1] === 0x09 && buf[2] === 0xfe && buf[3] === 0x02) {
        return {
          format: 'dxf',
          cadVersion: 'DGN_V7_MISNAMED_DXF',
          versionLabel: `Bentley ${buf[0] === 0xc8 ? '3D' : '2D'} DGN v7 saved as .dxf`,
          sizeBytes: stat.size,
        };
      }
      if (
        buf.length >= 8 &&
        buf[0] === 0xd0 &&
        buf[1] === 0xcf &&
        buf[2] === 0x11 &&
        buf[3] === 0xe0 &&
        buf[4] === 0xa1 &&
        buf[5] === 0xb1 &&
        buf[6] === 0x1a &&
        buf[7] === 0xe1
      ) {
        return {
          format: 'dxf',
          cadVersion: 'DGN_V8_MISNAMED_DXF',
          versionLabel: 'OLE2 / MicroStation DGN v8 saved as .dxf',
          sizeBytes: stat.size,
        };
      }
      const prefix6 = buf.subarray(0, 6).toString('ascii');
      if (/^AC10\d\d$/.test(prefix6)) {
        return {
          format: 'dxf',
          cadVersion: `DWG_MISNAMED_DXF:${prefix6}`,
          versionLabel: `Binary DWG (${prefix6}) saved as .dxf`,
          sizeBytes: stat.size,
        };
      }
      const prefix = buf.subarray(0, 22).toString('ascii');
      if (prefix.startsWith('AutoCAD Binary DXF')) {
        return { format: 'dxf', cadVersion: 'BINARY_DXF', versionLabel: 'Binary DXF', sizeBytes: stat.size };
      }
      const text = buf.toString('latin1');
      const m = text.match(/\$ACADVER\r?\n\s*1\r?\n\s*(AC10\d\d)/);
      if (m) {
        const code = m[1];
        return {
          format: 'dxf',
          cadVersion: code,
          versionLabel: DWG_VERSION_LABELS[code] || code,
          sizeBytes: stat.size,
        };
      }
      const hasHeader = /\r?\n\s*HEADER\r?\n/.test(text);
      return {
        format: 'dxf',
        cadVersion: hasHeader ? 'HEADER_NO_ACADVER' : 'NO_HEADER_SECTION',
        versionLabel: hasHeader ? 'DXF (Header w/o $ACADVER)' : 'DXF (No HEADER)',
        sizeBytes: stat.size,
      };
    }

    if (ext === 'f2d' || ext === 'dwt') {
      const prefix6 = buf.subarray(0, 6).toString('ascii');
      if (ext === 'dwt' && /^AC10\d\d$/.test(prefix6)) {
        return {
          format: 'dwt',
          cadVersion: `DWG_DWT:${prefix6}`,
          versionLabel: `AutoCAD Binary DWT (${DWG_VERSION_LABELS[prefix6] || prefix6})`,
          sizeBytes: stat.size,
        };
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const sv = parsed?.schemaVersion ?? '?';
        return { format: ext, cadVersion: `F2D_V${sv}`, versionLabel: `Desk2D v${sv}`, sizeBytes: stat.size };
      } catch {
        return { format: ext, cadVersion: 'INVALID_JSON', versionLabel: 'Invalid JSON', sizeBytes: stat.size };
      }
    }

    if (ext === 'svg') {
      const text = buf.toString('utf8');
      const hasSvg = /<svg\b/i.test(text);
      return { format: 'svg', cadVersion: hasSvg ? 'SVG_1_1' : 'INVALID_SVG', versionLabel: 'SVG', sizeBytes: stat.size };
    }

    if (ext === 'pdf') {
      const m = buf.subarray(0, 32).toString('ascii').match(/%PDF-(\d+\.\d+)/);
      return {
        format: 'pdf',
        cadVersion: m ? `PDF_${m[1].replace('.', '_')}` : 'UNKNOWN_PDF',
        versionLabel: m ? `PDF ${m[1]}` : 'PDF',
        sizeBytes: stat.size,
      };
    }

    return { format: ext || 'unknown', cadVersion: 'UNKNOWN', versionLabel: 'Unknown', sizeBytes: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function walkCadFiles(rootDir, out = []) {
  if (!fs.existsSync(rootDir)) return out;
  const SUPPORTED = new Set(['.dwg', '.dxf', '.f2d', '.dwt', '.svg', '.pdf']);
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkCadFiles(abs, out);
    } else if (SUPPORTED.has(path.extname(entry.name).toLowerCase())) {
      out.push(abs);
    }
  }
  return out;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function verifyPinnedManifestIntegrity({
  publicManifestPath = PUBLIC_MANIFEST_PATH,
  publicCorpusDir = PUBLIC_CORPUS_DIR,
  localManifestPath = LOCAL_MANIFEST_PATH,
  localDropboxDir = LOCAL_DROPBOX_DIR,
} = {}) {
  const errors = [];
  let checkedCount = 0;
  const seenIds = new Set();
  const checkOne = (manifestPath, baseDir, srcTag) => {
    if (!fs.existsSync(manifestPath)) return;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      errors.push(`${srcTag} manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!raw || !Array.isArray(raw.files)) {
      errors.push(`${srcTag} manifest is missing a files array`);
      return;
    }
    for (const item of raw.files) {
      checkedCount++;
      const anonId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : null;
      const label = `${srcTag}:${anonId || (srcTag === 'local-dropbox' ? 'unidentified-entry' : item?.relPath || 'unknown')}`;
      const detailTag = srcTag === 'local-dropbox' && anonId ? '' : item?.relPath ? ` (${item.relPath})` : '';
      if (!anonId) {
        errors.push(`${label} is missing id`);
      } else if (seenIds.has(anonId)) {
        errors.push(`${label} duplicates an existing corpus id`);
      } else {
        seenIds.add(anonId);
      }
      if (!item?.relPath || typeof item.relPath !== 'string') {
        errors.push(`${label} is missing relPath`);
        continue;
      }
      if (typeof item.sha256 !== 'string' || !SHA256_HEX_RE.test(item.sha256)) {
        errors.push(`${label} is missing a valid 64-hex sha256`);
        continue;
      }
      const absPath = path.join(baseDir, item.relPath);
      if (!fs.existsSync(absPath)) {
        errors.push(`${label}${detailTag} is missing on disk`);
        continue;
      }
      const actual = sha256File(absPath);
      if (actual !== item.sha256) {
        errors.push(`${label}${detailTag} SHA-256 mismatch: expected ${item.sha256}, actual ${actual}`);
      }
    }
  };

  checkOne(publicManifestPath, publicCorpusDir, 'public');
  checkOne(localManifestPath, localDropboxDir, 'local-dropbox');
  return { ok: errors.length === 0, checkedCount, errors };
}

/**
 * Load combined verified corpus entries from `manifest.json` (public) and optional `local-manifest.json` (local-dropbox).
 */
export function loadCorpusEntries({
  source = 'all',
  wave = 'all',
  format = null,
  cadVersion = null,
  verifyHashes = true,
  policyPath = TRIAGE_POLICY_PATH,
  publicManifestPath = PUBLIC_MANIFEST_PATH,
  publicCorpusDir = PUBLIC_CORPUS_DIR,
  localManifestPath = LOCAL_MANIFEST_PATH,
  localDropboxDir = LOCAL_DROPBOX_DIR,
} = {}) {
  const policy = loadTriagePolicy(policyPath);
  const requiresDefectId = policy?.roles?.['regression-bug']?.requiresDefectId === true;
  const entries = [];
  const loadOne = (manifestPath, baseDir, srcTag) => {
    if (!fs.existsSync(manifestPath)) return;
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const item of raw.files || []) {
      const absPath = path.join(baseDir, item.relPath);
      if (!fs.existsSync(absPath)) {
        throw new Error(`Corpus file missing on disk (${srcTag}): ${absPath}`);
      }
      if (verifyHashes) {
        if (typeof item.sha256 !== 'string' || !SHA256_HEX_RE.test(item.sha256)) {
          throw new Error(`Corpus entry missing valid 64-hex SHA-256 for ${item.id} (${item.relPath})`);
        }
        const actual = sha256File(absPath);
        if (actual !== item.sha256) {
          throw new Error(`Corpus SHA-256 mismatch for ${item.id} (${item.relPath}): expected ${item.sha256}, got ${actual}`);
        }
      }
      if (requiresDefectId && item.corpusRole === 'regression-bug' && !item.defectId) {
        throw new Error(`Policy violation (requiresDefectId=true): corpus regression ${item.id} (${srcTag}/${item.relPath}) lacks defectId`);
      }
      entries.push({ ...item, source: srcTag, absPath });
    }
  };

  if (source === 'all' || source === 'public') loadOne(publicManifestPath, publicCorpusDir, 'public');
  if (source === 'all' || source === 'local-dropbox') loadOne(localManifestPath, localDropboxDir, 'local-dropbox');

  return entries.filter((e) => {
    if (wave !== 'all') {
      const maxWave = Number(wave);
      if (Number.isFinite(maxWave) && Number(e.wave ?? 1) > maxWave) return false;
    }
    if (format && String(e.format).toLowerCase() !== String(format).toLowerCase()) return false;
    if (cadVersion && String(e.cadVersion).toLowerCase() !== String(cadVersion).toLowerCase()) return false;
    return true;
  });
}

function assignDefaultWave(meta, seenVersions) {
  const key = `${meta.format}:${meta.cadVersion}`;
  // First small/medium representative of every distinct CAD version goes into Wave 1/2
  if (meta.sizeBytes <= 512 * 1024 && !seenVersions.has(key)) {
    seenVersions.add(key);
    return meta.sizeBytes <= 128 * 1024 ? 1 : 2;
  }
  if (meta.sizeBytes <= 512 * 1024) return 2;
  if (meta.sizeBytes <= 3 * 1024 * 1024) return 3;
  return 4;
}

export function rebuildManifests({
  existingPublicMeta = {},
  existingLocalMeta = {},
  policyPath = TRIAGE_POLICY_PATH,
  allowRepin = false,
  publicManifestPath = PUBLIC_MANIFEST_PATH,
  publicCorpusDir = PUBLIC_CORPUS_DIR,
  localManifestPath = LOCAL_MANIFEST_PATH,
  localDropboxDir = LOCAL_DROPBOX_DIR,
} = {}) {
  const policy = loadTriagePolicy(policyPath);
  const requiresDefectId = policy?.roles?.['regression-bug']?.requiresDefectId === true;
  fs.mkdirSync(publicCorpusDir, { recursive: true });
  fs.mkdirSync(localDropboxDir, { recursive: true });

  if (!allowRepin) {
    const integrity = verifyPinnedManifestIntegrity({
      publicManifestPath,
      publicCorpusDir,
      localManifestPath,
      localDropboxDir,
    });
    if (!integrity.ok) {
      throw new Error(
        `Immutable corpus integrity violation (refusing to silently re-pin or drop existing fixtures): ${integrity.errors.join('; ')}`,
      );
    }
  }

  const prevPubByRel = new Map();
  if (fs.existsSync(publicManifestPath)) {
    const old = JSON.parse(fs.readFileSync(publicManifestPath, 'utf8'));
    for (const f of old.files || []) prevPubByRel.set(f.relPath, f);
  }
  const prevLocByRel = new Map();
  if (fs.existsSync(localManifestPath)) {
    const old = JSON.parse(fs.readFileSync(localManifestPath, 'utf8'));
    for (const f of old.files || []) prevLocByRel.set(f.relPath, f);
  }

  const seenIds = new Set();
  const seenPublicRels = new Set();
  const seenPublicVer = new Set();
  const publicFiles = walkCadFiles(publicCorpusDir).map((abs) => {
    const relPath = path.relative(publicCorpusDir, abs).replace(/\\/g, '/');
    seenPublicRels.add(relPath);
    const prevEntry = prevPubByRel.get(relPath) || null;
    const prev = { ...(prevEntry || {}), ...(existingPublicMeta[relPath] || {}) };
    const meta = detectCadFileVersion(abs);
    const sha256 = sha256File(abs);
    const id = prev.id || `pub-${meta.format}-${meta.cadVersion.toLowerCase()}-${path.basename(relPath, path.extname(relPath)).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)}`;
    if (!allowRepin && prevEntry?.sha256 && sha256 !== prevEntry.sha256) {
      throw new Error(
        `Immutable corpus integrity violation (TOCTOU): public fixture ${id} (${relPath}) changed during rebuild (expected ${prevEntry.sha256}, actual ${sha256})`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`Corpus integrity violation: duplicate corpus id "${id}" detected during manifest rebuild`);
    }
    seenIds.add(id);
    const corpusRole = prev.corpusRole || (relPath.startsWith('regressions/') ? 'regression-bug' : 'core-corpus');
    if (requiresDefectId && corpusRole === 'regression-bug' && !prev.defectId) {
      throw new Error(`Policy violation (triage-policy.json requiresDefectId=true): public regression "${relPath}" (${id}) is missing defectId!`);
    }
    return {
      id,
      relPath,
      format: meta.format,
      cadVersion: meta.cadVersion,
      versionLabel: meta.versionLabel,
      sizeBytes: meta.sizeBytes,
      sha256,
      wave: prev.wave ?? assignDefaultWave(meta, seenPublicVer),
      corpusRole,
      ...(prev.defectId ? { defectId: prev.defectId } : {}),
      ...(prev.publicUnitGuard ? { publicUnitGuard: prev.publicUnitGuard } : {}),
      ...(prev.fixedInVersion ? { fixedInVersion: prev.fixedInVersion } : {}),
      ...(prev.featureDonor ? { featureDonor: true } : {}),
      ...(prev.expectReject ? { expectReject: true } : {}),
      ...(prev.expectedErrorRegex ? { expectedErrorRegex: prev.expectedErrorRegex } : {}),
      ...(prev.expectedUiErrorRegex ? { expectedUiErrorRegex: prev.expectedUiErrorRegex } : {}),
      ...(prev.expectedExactEntities !== undefined ? { expectedExactEntities: prev.expectedExactEntities } : {}),
      ...(prev.expectedMinEntities !== undefined ? { expectedMinEntities: prev.expectedMinEntities } : {}),
      ...(prev.expectedWarningRegex ? { expectedWarningRegex: prev.expectedWarningRegex } : {}),
      ...(prev.expectedMaxUnknownEntities !== undefined ? { expectedMaxUnknownEntities: prev.expectedMaxUnknownEntities } : {}),
      ...(prev.expectedMinSkippedNon2D !== undefined ? { expectedMinSkippedNon2D: prev.expectedMinSkippedNon2D } : {}),
      ...(prev.expectedInsertBlock ? { expectedInsertBlock: prev.expectedInsertBlock } : {}),
      ...(prev.expectedInsertPos ? { expectedInsertPos: prev.expectedInsertPos } : {}),
      license: prev.license || 'Open-Source / Public Sample',
      sourceRepo: prev.sourceRepo || 'public-sample',
      sourceUrl: prev.sourceUrl || null,
      ...(prev.knownDefect
        ? {
            knownDefect: prev.knownDefect,
            knownDefectReason: prev.knownDefectReason || null,
            ...(prev.knownDefectMatch ? { knownDefectMatch: prev.knownDefectMatch } : {}),
          }
        : {}),
      notes: prev.notes || null,
    };
  });

  if (!allowRepin) {
    for (const [relPath, prevEntry] of prevPubByRel.entries()) {
      if (!seenPublicRels.has(relPath)) {
        throw new Error(`Immutable corpus integrity violation (TOCTOU): public fixture ${prevEntry.id || relPath} vanished during rebuild`);
      }
    }
  }

  const seenLocalRels = new Set();
  const seenLocalVer = new Set();
  let dbxSeq = 1;
  const localFiles = walkCadFiles(localDropboxDir).map((abs) => {
    const relPath = path.relative(localDropboxDir, abs).replace(/\\/g, '/');
    seenLocalRels.add(relPath);
    const prevEntry = prevLocByRel.get(relPath) || null;
    const prev = { ...(prevEntry || {}), ...(existingLocalMeta[relPath] || {}) };
    const meta = detectCadFileVersion(abs);
    const sha256 = sha256File(abs);
    const id = prev.id || `dbx-${String(dbxSeq++).padStart(3, '0')}-${sha256.slice(0, 8)}-${meta.format}-${meta.cadVersion.toLowerCase()}`;
    if (!allowRepin && prevEntry?.sha256 && sha256 !== prevEntry.sha256) {
      throw new Error(
        `Immutable corpus integrity violation (TOCTOU): local fixture ${id} changed during rebuild (expected ${prevEntry.sha256}, actual ${sha256})`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`Corpus integrity violation: duplicate corpus id "${id}" detected during manifest rebuild`);
    }
    seenIds.add(id);
    const corpusRole =
      prev.corpusRole ||
      (relPath.startsWith('regressions/')
        ? 'regression-bug'
        : relPath.startsWith('edge-cases/')
          ? 'edge-case'
          : relPath.startsWith('feature-donors/')
            ? 'feature-donor'
            : meta.cadVersion === 'EMPTY_0B' || meta.cadVersion.startsWith('DWG_MISNAMED') || meta.cadVersion.startsWith('DGN_') || meta.cadVersion.includes('NO_HEADER')
              ? 'edge-case'
              : 'core-corpus');
    if (requiresDefectId && corpusRole === 'regression-bug' && !prev.defectId) {
      throw new Error(`Policy violation (triage-policy.json requiresDefectId=true): local regression "${relPath}" (${id}) is missing defectId!`);
    }
    return {
      id,
      relPath,
      format: meta.format,
      cadVersion: meta.cadVersion,
      versionLabel: meta.versionLabel,
      sizeBytes: meta.sizeBytes,
      sha256,
      wave: prev.wave ?? assignDefaultWave(meta, seenLocalVer),
      corpusRole,
      ...(prev.defectId ? { defectId: prev.defectId } : {}),
      ...(prev.publicUnitGuard ? { publicUnitGuard: prev.publicUnitGuard } : {}),
      ...(prev.fixedInVersion ? { fixedInVersion: prev.fixedInVersion } : {}),
      ...(prev.featureDonor || relPath.startsWith('feature-donors/') ? { featureDonor: true } : {}),
      expectReject: prev.expectReject ?? (meta.cadVersion === 'EMPTY_0B' || meta.cadVersion.startsWith('DGN_')),
      ...(prev.expectedErrorRegex ? { expectedErrorRegex: prev.expectedErrorRegex } : {}),
      ...(prev.expectedUiErrorRegex ? { expectedUiErrorRegex: prev.expectedUiErrorRegex } : {}),
      ...(prev.expectedExactEntities !== undefined ? { expectedExactEntities: prev.expectedExactEntities } : {}),
      ...(prev.expectedMinEntities !== undefined ? { expectedMinEntities: prev.expectedMinEntities } : {}),
      ...(prev.expectedWarningRegex ? { expectedWarningRegex: prev.expectedWarningRegex } : {}),
      ...(prev.expectedMaxUnknownEntities !== undefined ? { expectedMaxUnknownEntities: prev.expectedMaxUnknownEntities } : {}),
      ...(prev.expectedMinSkippedNon2D !== undefined ? { expectedMinSkippedNon2D: prev.expectedMinSkippedNon2D } : {}),
      ...(prev.allowZeroEntities ? { allowZeroEntities: true } : {}),
      ...(prev.knownDefect
        ? {
            knownDefect: prev.knownDefect,
            knownDefectReason: prev.knownDefectReason || null,
            ...(prev.knownDefectMatch ? { knownDefectMatch: prev.knownDefectMatch } : {}),
          }
        : {}),
      sourceOrigin: 'local-dropbox',
      notes: prev.notes || null,
    };
  });

  if (!allowRepin) {
    for (const [relPath, prevEntry] of prevLocByRel.entries()) {
      if (!seenLocalRels.has(relPath)) {
        throw new Error(`Immutable corpus integrity violation (TOCTOU): local fixture ${prevEntry.id || 'unknown'} vanished during rebuild`);
      }
    }
  }

  const pubManifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    description: 'Desk2D Test Lab Public CAD Test Corpus (open-source / public / synthetic samples, SHA-256 pinned)',
    files: publicFiles,
  };
  fs.writeFileSync(publicManifestPath, JSON.stringify(pubManifest, null, 2) + '\n', 'utf8');

  const locManifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    description: 'Desk2D Test Lab Local Dropbox CAD Test Corpus (gitignored for privacy, SHA-256 pinned)',
    files: localFiles,
  };
  fs.writeFileSync(localManifestPath, JSON.stringify(locManifest, null, 2) + '\n', 'utf8');

  return { publicFiles, localFiles };
}

export function printCoverageMatrix(publicFiles, localFiles) {
  const all = [
    ...publicFiles.map((f) => ({ ...f, source: 'public' })),
    ...localFiles.map((f) => ({ ...f, source: 'local-dropbox' })),
  ];
  const byKey = new Map();
  for (const f of all) {
    const k = `${f.format}:${f.cadVersion}`;
    if (!byKey.has(k)) byKey.set(k, { public: 0, local: 0, waves: new Set() });
    const row = byKey.get(k);
    if (f.source === 'public') row.public++;
    else row.local++;
    row.waves.add(f.wave);
  }

  console.log(`\n=== Desk2D CAD Test Corpus Matrix (Public=${publicFiles.length}, Local-Dropbox=${localFiles.length}, Total=${all.length}) ===`);
  console.log('DWG Version Coverage:');
  for (const v of TARGET_DWG_VERSIONS) {
    const r = byKey.get(`dwg:${v}`) || { public: 0, local: 0, waves: new Set() };
    const status = r.public + r.local > 0 ? 'COVERED' : 'MISSING';
    console.log(`  [${status.padEnd(7)}] DWG ${v} (${(DWG_VERSION_LABELS[v] || '').padEnd(7)}) — public=${r.public}, dropbox=${r.local}`);
  }
  console.log('DXF Version Coverage:');
  for (const v of TARGET_DXF_VERSIONS) {
    const r = byKey.get(`dxf:${v}`) || { public: 0, local: 0, waves: new Set() };
    const status = r.public + r.local > 0 ? 'COVERED' : 'MISSING';
    console.log(`  [${status.padEnd(7)}] DXF ${v.padEnd(10)} (${(DWG_VERSION_LABELS[v] || v).padEnd(10)}) — public=${r.public}, dropbox=${r.local}`);
  }
  const other = Array.from(byKey.entries()).filter(([k]) => !k.startsWith('dwg:') && !k.startsWith('dxf:'));
  if (other.length > 0) {
    console.log('Other Formats (F2D/DWT/SVG/PDF):');
    for (const [k, r] of other.sort()) {
      console.log(`  [COVERED] ${k.padEnd(20)} — public=${r.public}, dropbox=${r.local}`);
    }
  }
}

export function verifyRegressionPublicReproducers({
  policyPath = TRIAGE_POLICY_PATH,
  publicManifestPath = PUBLIC_MANIFEST_PATH,
  localManifestPath = LOCAL_MANIFEST_PATH,
} = {}) {
  const policy = loadTriagePolicy(policyPath);
  const enforce = policy?.roles?.['regression-bug']?.createSyntheticPublicReproducer === true;
  const repoRoot = path.resolve(CORPUS_DIR, '../..');
  const pubRaw = fs.existsSync(publicManifestPath) ? JSON.parse(fs.readFileSync(publicManifestPath, 'utf8')) : { files: [] };
  const locRaw = fs.existsSync(localManifestPath) ? JSON.parse(fs.readFileSync(localManifestPath, 'utf8')) : { files: [] };
  const publicDefectIds = new Set(
    (pubRaw.files || [])
      .filter((f) => f.corpusRole === 'regression-bug' && f.defectId)
      .map((f) => String(f.defectId)),
  );
  const covered = [];
  const uncovered = [];
  for (const lf of locRaw.files || []) {
    if (lf.corpusRole !== 'regression-bug') continue;
    const defId = String(lf.defectId || '');
    if (defId && publicDefectIds.has(defId)) {
      covered.push({ defectId: defId, guardKind: 'public_corpus_file' });
      continue;
    }
    if (lf.publicUnitGuard && typeof lf.publicUnitGuard === 'string') {
      const colonIdx = lf.publicUnitGuard.indexOf(':');
      const relFile = colonIdx > 0 ? lf.publicUnitGuard.slice(0, colonIdx) : lf.publicUnitGuard;
      const marker = colonIdx > 0 ? lf.publicUnitGuard.slice(colonIdx + 1) : null;
      const absGuard = path.resolve(repoRoot, relFile);
      const ok =
        fs.existsSync(absGuard) &&
        (!marker || fs.readFileSync(absGuard, 'utf8').includes(marker));
      if (ok) {
        covered.push({ defectId: defId, guardKind: 'public_unit_guard', guard: lf.publicUnitGuard });
        continue;
      }
    }
    uncovered.push({ defectId: defId || lf.id, localId: lf.id });
  }
  return {
    policyEnforced: enforce,
    publicRegressionDefectIds: Array.from(publicDefectIds).sort(),
    localRegressionsChecked: covered.length + uncovered.length,
    coveredLocalRegressions: covered,
    uncoveredLocalRegressions: uncovered,
    ok: !enforce || uncovered.length === 0,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || 'index';
  if (cmd === 'index') {
    const allowRepin = process.argv.includes('--allow-repin');
    const { publicFiles, localFiles } = rebuildManifests({ allowRepin });
    printCoverageMatrix(publicFiles, localFiles);
  } else if (cmd === 'verify') {
    const entries = loadCorpusEntries({ source: 'all', wave: 'all', verifyHashes: true });
    const regCov = verifyRegressionPublicReproducers();
    if (!regCov.ok) {
      console.error(
        `[corpus] Policy violation (createSyntheticPublicReproducer=true): uncovered local regressions: ${JSON.stringify(regCov.uncoveredLocalRegressions)}`,
      );
      process.exit(1);
    }
    console.log(
      `[corpus] Verified SHA-256 of ${entries.length} immutable CAD corpus file(s) and public regression guards (${regCov.coveredLocalRegressions.length}/${regCov.localRegressionsChecked} local regressions covered).`,
    );
  } else {
    console.error(`Unknown subcommand "${cmd}". Use: index | verify`);
    process.exit(1);
  }
}
