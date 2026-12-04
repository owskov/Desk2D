import fs from 'node:fs';
import path from 'node:path';

/**
 * Licenses compatible with Desk2D's open-source distribution (source: GPL-3.0-or-later;
 * combined distributions linking GPL-3.0-only LibreDWG are distributed under GPL-3.0-only).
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
  'Zlib',
  'Python-2.0',
  'GPL-3.0',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  'LGPL-3.0-or-later',
  'MPL-2.0',
  'Apache-2.0 WITH LLVM-exception',
]);

function normalizeLicense(lic) {
  if (!lic) return 'UNKNOWN';
  if (typeof lic === 'string') return lic.trim();
  if (typeof lic === 'object' && lic.type) return String(lic.type).trim();
  return 'UNKNOWN';
}

/**
 * Recursive-descent SPDX expression evaluator honoring parentheses, AND, OR, and WITH.
 * Rejects malformed or unknown expressions conservatively (fail-closed).
 */
function isAllowed(lic) {
  const src = String(lic || '').trim();
  if (!src) return false;
  if (ALLOWED_LICENSES.has(src)) return true;

  // Tokenize parentheses, operators (AND / OR / WITH), and SPDX identifiers
  const tokens = src.match(/\(|\)|[^\s()]+/g);
  if (!tokens || tokens.length === 0) return false;
  let pos = 0;

  function parseOr() {
    let val = parseAnd();
    while (pos < tokens.length && tokens[pos] === 'OR') {
      pos++;
      const rhs = parseAnd();
      val = val || rhs;
    }
    return val;
  }

  function parseAnd() {
    let val = parseAtom();
    while (pos < tokens.length && tokens[pos] === 'AND') {
      pos++;
      const rhs = parseAtom();
      val = val && rhs;
    }
    return val;
  }

  function isSpdxLicenseIdToken(tok) {
    return (
      typeof tok === 'string' &&
      tok !== '(' &&
      tok !== ')' &&
      tok !== 'AND' &&
      tok !== 'OR' &&
      tok !== 'WITH' &&
      /^[A-Za-z0-9.-]+\+?$/.test(tok)
    );
  }

  function isSpdxExceptionIdToken(tok) {
    // Per SPDX 2.3.1 ABNF, exception identifiers (`idstring`) MUST NOT carry a trailing `+`
    return (
      typeof tok === 'string' &&
      tok !== '(' &&
      tok !== ')' &&
      tok !== 'AND' &&
      tok !== 'OR' &&
      tok !== 'WITH' &&
      /^[A-Za-z0-9.-]+$/.test(tok)
    );
  }

  function parseAtom() {
    if (pos >= tokens.length) throw new Error('Unexpected end of SPDX expression');
    if (tokens[pos] === '(') {
      pos++;
      const val = parseOr();
      if (pos >= tokens.length || tokens[pos] !== ')') {
        throw new Error('Unmatched parenthesis in SPDX expression');
      }
      pos++;
      return val;
    }
    if (!isSpdxLicenseIdToken(tokens[pos])) {
      throw new Error(`Unexpected token "${tokens[pos]}" in SPDX expression`);
    }
    let id = tokens[pos++];
    if (pos < tokens.length && tokens[pos] === 'WITH') {
      pos++;
      if (pos >= tokens.length || !isSpdxExceptionIdToken(tokens[pos])) {
        throw new Error('Invalid or missing exception identifier after WITH');
      }
      id = `${id} WITH ${tokens[pos++]}`;
    }
    return ALLOWED_LICENSES.has(id);
  }

  try {
    const ok = parseOr();
    return pos === tokens.length && ok;
  } catch {
    return false;
  }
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

if (!fs.existsSync(nodeModulesDir)) {
  console.error(`License scan FAILED: directory does not exist (${nodeModulesDir}). Run npm ci first.`);
  process.exit(1);
}

scanDir(nodeModulesDir);

if (found.length === 0) {
  console.error(`License scan FAILED: 0 installed npm packages found in ${nodeModulesDir}.`);
  process.exit(1);
}

// Verify declared workspace license in src-tauri/Cargo.toml (note: full transitive Rust crate
// audit requires cargo/Cargo.lock when building native installers)
const gpl3OnlyPackages = found.filter((p) => p.license === 'GPL-3.0' || p.license === 'GPL-3.0-only');
let cargoManifestChecked = false;
if (!customDir) {
  const cargoTomlPath = path.resolve(process.cwd(), 'src-tauri', 'Cargo.toml');
  if (fs.existsSync(cargoTomlPath)) {
    const cargoText = fs.readFileSync(cargoTomlPath, 'utf8');
    const licMatch = cargoText.match(/^\s*license\s*=\s*"([^"]+)"/m);
    const cargoLic = licMatch ? licMatch[1].trim() : 'UNKNOWN';
    cargoManifestChecked = true;
    if (!isAllowed(cargoLic)) {
      violations.push({ name: 'src-tauri/Cargo.toml', version: 'workspace', license: cargoLic });
    }
  }
}

console.log(
  `Scanned ${found.length} installed npm packages${cargoManifestChecked ? ' + src-tauri/Cargo.toml manifest license' : ''}.`,
);
const counts = {};
for (const p of found) counts[p.license] = (counts[p.license] || 0) + 1;
for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k}: ${v}`);
}

if (gpl3OnlyPackages.length > 0) {
  console.log(
    `\nCompliance note: ${gpl3OnlyPackages.map((p) => `${p.name}@${p.version} (${p.license})`).join(', ')} ` +
      'is GPL-3.0-only. Combined builds bundling it are redistributed under GPL-3.0 terms as a whole; ' +
      'Desk2D original source files remain GPL-3.0-or-later.',
  );
}

if (violations.length > 0) {
  console.error('\nDisallowed or unknown licenses found:');
  for (const v of violations) {
    console.error(`  - ${v.name}@${v.version}: ${v.license}`);
  }
  process.exit(1);
}

console.log('\nAll dependencies use GPL-3.0-compatible open-source licenses!');
