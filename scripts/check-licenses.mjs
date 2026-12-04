import fs from 'node:fs';
import path from 'node:path';

/**
 * Licenses compatible with Free2dCad's open-source freeware distribution (GPL-3.0-or-later).
 * All listed permissive licenses (MIT, Apache-2.0, BSD, ISC, etc.) are FSF-verified GPLv3-compatible.
 */
const ALLOWED_LICENSES = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'Python-2.0',
  'GPL-3.0',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  'LGPL-3.0-or-later',
  'MPL-2.0',
  'MIT OR Apache-2.0',
  '(MIT OR CC0-1.0)',
  '(MIT OR Apache-2.0)',
  '(BSD-2-Clause OR MIT OR Apache-2.0)',
  '(MIT AND Zlib)',
  'Apache-2.0 WITH LLVM-exception',
]);

function normalizeLicense(lic) {
  if (!lic) return 'UNKNOWN';
  if (typeof lic === 'string') return lic.trim();
  if (typeof lic === 'object' && lic.type) return String(lic.type).trim();
  return 'UNKNOWN';
}

function isAllowed(lic) {
  if (ALLOWED_LICENSES.has(lic)) return true;
  const cleaned = lic.replace(/[()]/g, '');
  if (cleaned.includes(' OR ')) {
    return cleaned.split(' OR ').some((part) => ALLOWED_LICENSES.has(part.trim()));
  }
  if (cleaned.includes(' AND ')) {
    return cleaned.split(' AND ').every((part) => ALLOWED_LICENSES.has(part.trim()));
  }
  return false;
}

const dirIdx = process.argv.indexOf('--dir');
const customDir = dirIdx >= 0 && process.argv[dirIdx + 1] ? process.argv[dirIdx + 1] : null;
const nodeModulesDir = customDir
  ? path.resolve(process.cwd(), customDir)
  : path.resolve(process.cwd(), 'node_modules');
const found = [];
const violations = [];

function scanDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('@')) {
      scanDir(full);
      continue;
    }
    const pkgPath = path.join(full, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const lic = normalizeLicense(pkg.license || pkg.licenses);
        found.push({ name: pkg.name, version: pkg.version, license: lic });
        if (!isAllowed(lic)) {
          violations.push({ name: pkg.name, version: pkg.version, license: lic });
        }
      } catch {
        // ignore invalid json
      }
    }
    const nested = path.join(full, 'node_modules');
    if (fs.existsSync(nested)) scanDir(nested);
  }
}

scanDir(nodeModulesDir);

console.log(`Scanned ${found.length} installed packages.`);
const counts = {};
for (const p of found) counts[p.license] = (counts[p.license] || 0) + 1;
for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k}: ${v}`);
}

if (violations.length > 0) {
  console.error('\nDisallowed or unknown licenses found:');
  for (const v of violations) {
    console.error(`  - ${v.name}@${v.version}: ${v.license}`);
  }
  process.exit(1);
}

console.log('\nAll dependencies use GPL-3.0-compatible open-source / freeware licenses!');
