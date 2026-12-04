#!/usr/bin/env node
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

/**
 * Load combined verified corpus entries from `manifest.json` (public) and optional `local-manifest.json` (local-dropbox).
 */
export function loadCorpusEntries({ source = 'all', wave = 'all', format = null, cadVersion = null, verifyHashes = true } = {}) {
  const entries = [];
  const loadOne = (manifestPath, baseDir, srcTag) => {
    if (!fs.existsSync(manifestPath)) return;
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const item of raw.files || []) {
      const absPath = path.join(baseDir, item.relPath);
      if (!fs.existsSync(absPath)) {
        throw new Error(`Corpus file missing on disk (${srcTag}): ${absPath}`);
      }
      if (verifyHashes && item.sha256) {
        const actual = sha256File(absPath);
        if (actual !== item.sha256) {
          throw new Error(`Corpus SHA-256 mismatch for ${item.id} (${item.relPath}): expected ${item.sha256}, got ${actual}`);
        }
      }
      entries.push({ ...item, source: srcTag, absPath });
    }
  };

  if (source === 'all' || source === 'public') loadOne(PUBLIC_MANIFEST_PATH, PUBLIC_CORPUS_DIR, 'public');
  if (source === 'all' || source === 'local-dropbox') loadOne(LOCAL_MANIFEST_PATH, LOCAL_DROPBOX_DIR, 'local-dropbox');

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

export function rebuildManifests({ existingPublicMeta = {}, existingLocalMeta = {} } = {}) {
  fs.mkdirSync(PUBLIC_CORPUS_DIR, { recursive: true });
  fs.mkdirSync(LOCAL_DROPBOX_DIR, { recursive: true });

  const prevPubByRel = new Map();
  if (fs.existsSync(PUBLIC_MANIFEST_PATH)) {
    const old = JSON.parse(fs.readFileSync(PUBLIC_MANIFEST_PATH, 'utf8'));
    for (const f of old.files || []) prevPubByRel.set(f.relPath, f);
  }
  const prevLocByRel = new Map();
  if (fs.existsSync(LOCAL_MANIFEST_PATH)) {
    const old = JSON.parse(fs.readFileSync(LOCAL_MANIFEST_PATH, 'utf8'));
    for (const f of old.files || []) prevLocByRel.set(f.relPath, f);
  }

  const seenPublicVer = new Set();
  const publicFiles = walkCadFiles(PUBLIC_CORPUS_DIR).map((abs) => {
    const relPath = path.relative(PUBLIC_CORPUS_DIR, abs).replace(/\\/g, '/');
    const prev = prevPubByRel.get(relPath) || existingPublicMeta[relPath] || {};
    const meta = detectCadFileVersion(abs);
    const sha256 = sha256File(abs);
    const id = prev.id || `pub-${meta.format}-${meta.cadVersion.toLowerCase()}-${path.basename(relPath, path.extname(relPath)).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)}`;
    return {
      id,
      relPath,
      format: meta.format,
      cadVersion: meta.cadVersion,
      versionLabel: meta.versionLabel,
      sizeBytes: meta.sizeBytes,
      sha256,
      wave: prev.wave ?? assignDefaultWave(meta, seenPublicVer),
      license: prev.license || 'Open-Source / Public Sample',
      sourceRepo: prev.sourceRepo || 'public-sample',
      sourceUrl: prev.sourceUrl || null,
      ...(prev.knownDefect ? { knownDefect: prev.knownDefect, knownDefectReason: prev.knownDefectReason || null } : {}),
      notes: prev.notes || null,
    };
  });

  const seenLocalVer = new Set();
  let dbxSeq = 1;
  const localFiles = walkCadFiles(LOCAL_DROPBOX_DIR).map((abs) => {
    const relPath = path.relative(LOCAL_DROPBOX_DIR, abs).replace(/\\/g, '/');
    const prev = prevLocByRel.get(relPath) || existingLocalMeta[relPath] || {};
    const meta = detectCadFileVersion(abs);
    const sha256 = sha256File(abs);
    const id = prev.id || `dbx-${String(dbxSeq++).padStart(3, '0')}-${meta.format}-${meta.cadVersion.toLowerCase()}`;
    return {
      id,
      relPath,
      format: meta.format,
      cadVersion: meta.cadVersion,
      versionLabel: meta.versionLabel,
      sizeBytes: meta.sizeBytes,
      sha256,
      wave: prev.wave ?? assignDefaultWave(meta, seenLocalVer),
      expectReject: prev.expectReject ?? (meta.cadVersion === 'EMPTY_0B'),
      ...(prev.knownDefect ? { knownDefect: prev.knownDefect, knownDefectReason: prev.knownDefectReason || null } : {}),
      sourceOrigin: 'local-dropbox',
      notes: prev.notes || null,
    };
  });

  const pubManifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    description: 'Desk2D Test Lab Public CAD Test Corpus (open-source / public / synthetic samples, SHA-256 pinned)',
    files: publicFiles,
  };
  fs.writeFileSync(PUBLIC_MANIFEST_PATH, JSON.stringify(pubManifest, null, 2) + '\n', 'utf8');

  const locManifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    description: 'Desk2D Test Lab Local Dropbox CAD Test Corpus (gitignored for privacy, SHA-256 pinned)',
    files: localFiles,
  };
  fs.writeFileSync(LOCAL_MANIFEST_PATH, JSON.stringify(locManifest, null, 2) + '\n', 'utf8');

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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || 'index';
  if (cmd === 'index') {
    const { publicFiles, localFiles } = rebuildManifests();
    printCoverageMatrix(publicFiles, localFiles);
  } else if (cmd === 'verify') {
    const entries = loadCorpusEntries({ source: 'all', wave: 'all', verifyHashes: true });
    console.log(`[corpus] Verified SHA-256 of ${entries.length} immutable CAD corpus file(s).`);
  } else {
    console.error(`Unknown subcommand "${cmd}". Use: index | verify`);
    process.exit(1);
  }
}
