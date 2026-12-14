#!/usr/bin/env node
/**
 * Semantic Versioning bump helper for Desk2D.
 * Usage:
 *   npm run release:bump -- patch
 *   npm run release:bump -- minor
 *   npm run release:bump -- major
 *   npm run release:bump -- 1.0.1
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (process.argv[2] || '').trim();

if (!arg) {
  console.error('Usage: npm run release:bump -- <patch|minor|major|X.Y.Z>');
  process.exit(1);
}

const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const cur = String(pkg.version || '1.0.0');
const match = cur.match(/^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/);
if (!match) {
  console.error(`Current package.json version "${cur}" is not valid SemVer (X.Y.Z or X.Y.Z-prerelease).`);
  process.exit(1);
}
let [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];

let next = '';
if (arg === 'patch') next = `${major}.${minor}.${patch + 1}`;
else if (arg === 'minor') next = `${major}.${minor + 1}.0`;
else if (arg === 'major') next = `${major + 1}.0.0`;
else if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(arg)) next = arg;
else {
  console.error(`Invalid bump argument "${arg}". Use patch, minor, major, or X.Y.Z.`);
  process.exit(1);
}

pkg.version = next;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
console.log(`Updated package.json: ${cur} -> ${next}`);

const lockPath = path.join(root, 'package-lock.json');
if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.version = next;
  if (lock.packages && lock.packages['']) {
    lock.packages[''].version = next;
  }
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  console.log(`Updated package-lock.json: ${cur} -> ${next}`);
}

const tauriConfPath = path.join(root, 'src-tauri', 'tauri.conf.json');
if (fs.existsSync(tauriConfPath)) {
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  if (typeof tauriConf.version === 'string') {
    tauriConf.version = next;
    fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf8');
    console.log(`Updated src-tauri/tauri.conf.json: ${cur} -> ${next}`);
  }
}

const cargoTomlPath = path.join(root, 'src-tauri', 'Cargo.toml');
if (fs.existsSync(cargoTomlPath)) {
  const cargoSrc = fs.readFileSync(cargoTomlPath, 'utf8');
  const updatedCargo = cargoSrc.replace(
    /(^\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
    `$1${next}$3`,
  );
  if (updatedCargo !== cargoSrc) {
    fs.writeFileSync(cargoTomlPath, updatedCargo, 'utf8');
    console.log(`Updated src-tauri/Cargo.toml: ${cur} -> ${next}`);
  }
}

console.log(`
Next release steps for v${next}:
  1. Sync version & highlights in CHANGELOG.md, RELEASE_NOTES.md, website/site.config.json, and website/content/releases.json.
  2. Run verification gates:
       npm run check-secrets
       npm run typecheck
       npm test
       npm run check-licenses
       npm run build:ai
       npm run build
  3. Build & package the browser-based portable Windows ZIP:
       npm run release:package
  4. Commit and create annotated Git tag:
       git add -A
       git commit -m "chore(release): prepare v${next}"
       git tag -a v${next} -m "Release v${next}"
  5. Build & verify online edition (desk2d.com + /app/ + GPL source):
       npm --prefix website run build:all
       npm --prefix website run test:audit
       npm --prefix website run test:feedback
  6. Push main & tag (triggers GitHub Release + Cloudflare Pages deploy), then verify live production:
       git push origin main --follow-tags
       npm run release:verify-live -- --expect-commit $(git rev-parse HEAD)
`);
