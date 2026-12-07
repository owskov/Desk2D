#!/usr/bin/env node
/**
 * Generate a Tauri v2 updater manifest (`latest.json`) from staged signed release artifacts.
 *
 * Usage:
 *   node scripts/generate-tauri-updater-manifest.mjs \
 *     --dir publish-stage \
 *     --version 1.0.0-beta.6 \
 *     --repo owskov/Desk2D \
 *     --out publish-stage/latest.json \
 *     --require-platforms windows-x86_64-nsis,darwin-aarch64,linux-x86_64
 *
 * Zero external dependencies. Fails closed if any .sig file is malformed, an expected platform is missing,
 * or a version string violates strict SemVer 2.0.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Strict SemVer 2.0.0 (rejects leading zeros on numeric core or numeric prerelease identifiers)
const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

/**
 * Candidate Tauri v2 platform artifacts mapped from staged filenames in `publish-stage/`.
 * Uses `windows-x86_64-nsis` (installer-specific) so MSI installs never accidentally download NSIS.
 */
export function resolvePlatformCandidates(version) {
  return [
    {
      platform: 'windows-x86_64-nsis',
      fileName: `Desk2D-v${version}-win-x64-setup.exe`,
      sigFileName: `Desk2D-v${version}-win-x64-setup.exe.sig`,
    },
    {
      platform: 'darwin-aarch64',
      fileName: `Desk2D-v${version}-macos-aarch64.app.tar.gz`,
      sigFileName: `Desk2D-v${version}-macos-aarch64.app.tar.gz.sig`,
    },
    {
      platform: 'darwin-x86_64',
      fileName: `Desk2D-v${version}-macos-x86_64.app.tar.gz`,
      sigFileName: `Desk2D-v${version}-macos-x86_64.app.tar.gz.sig`,
    },
    {
      platform: 'linux-x86_64',
      fileName: `Desk2D-v${version}-linux-x86_64.AppImage`,
      sigFileName: `Desk2D-v${version}-linux-x86_64.AppImage.sig`,
    },
  ];
}

/**
 * Validate Tauri v2 minisign `.sig` content:
 * Base64-encoded UTF-8 containing an `untrusted comment:` header line and a Base64-encoded
 * 74-byte Ed25519 minisign signature blob on line 2.
 */
export function validateMinisignSignature(rawSig) {
  const sig = String(rawSig || '').trim();
  if (!sig || !/^[A-Za-z0-9+/=]+$/.test(sig) || sig.length < 64) {
    return false;
  }
  let decoded;
  try {
    decoded = Buffer.from(sig, 'base64').toString('utf8');
  } catch {
    return false;
  }
  const lines = decoded.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  if (!lines[0].startsWith('untrusted comment:')) return false;
  if (!/^[A-Za-z0-9+/=]{40,}$/.test(lines[1])) return false;
  try {
    const rawBlob = Buffer.from(lines[1], 'base64');
    // Minisign Ed25519 signature blob = 2-byte alg ('RW') + 8-byte key ID + 64-byte Ed25519 sig = 74 bytes
    return rawBlob.length === 74 && rawBlob[0] === 0x52 && rawBlob[1] === 0x57;
  } catch {
    return false;
  }
}

export function readReleaseNotesForVersion(releasesJsonPath, version) {
  if (!releasesJsonPath || !fs.existsSync(releasesJsonPath)) return '';
  try {
    const data = JSON.parse(fs.readFileSync(releasesJsonPath, 'utf8'));
    const entry = Array.isArray(data?.releases)
      ? data.releases.find((r) => String(r?.version || '').trim() === version)
      : null;
    if (!entry) return '';
    const lines = [];
    if (entry.headlineEn) lines.push(String(entry.headlineEn).trim());
    if (entry.summaryEn) lines.push('', String(entry.summaryEn).trim());
    if (Array.isArray(entry.highlights) && entry.highlights.length > 0) {
      lines.push('');
      for (const h of entry.highlights) {
        if (h?.en) {
          lines.push(`- ${h.tagEn ? `${h.tagEn}: ` : ''}${String(h.en).trim()}`);
        }
      }
    }
    return lines.join('\n').trim();
  } catch {
    return '';
  }
}

export function buildTauriUpdaterManifest({
  stageDir,
  version,
  repo = 'owskov/Desk2D',
  notes = '',
  pubDate = new Date().toISOString(),
  releasesJsonPath = null,
  requiredPlatforms = [],
}) {
  const cleanVer = String(version || '').trim().replace(/^v/i, '');
  if (!STRICT_SEMVER_RE.test(cleanVer)) {
    throw new Error(`Invalid SemVer 2.0.0 version "${version}" for Tauri updater manifest.`);
  }
  const cleanRepo = String(repo || '').trim().replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(cleanRepo)) {
    throw new Error(`Invalid GitHub repository slug "${repo}".`);
  }
  if (!stageDir || !fs.existsSync(stageDir)) {
    throw new Error(`Stage directory does not exist: ${stageDir}`);
  }

  const baseUrl = `https://github.com/${cleanRepo}/releases/download/v${cleanVer}`;
  const platforms = {};

  for (const cand of resolvePlatformCandidates(cleanVer)) {
    const artifactPath = path.join(stageDir, cand.fileName);
    const sigPath = path.join(stageDir, cand.sigFileName);
    const hasSig = fs.existsSync(sigPath);
    const hasArtifact = fs.existsSync(artifactPath);

    if (hasSig && !hasArtifact) {
      throw new Error(`Found signature ${cand.sigFileName} without matching artifact ${cand.fileName}.`);
    }
    if (!hasSig) continue;

    const sig = fs.readFileSync(sigPath, 'utf8').trim();
    if (!validateMinisignSignature(sig)) {
      throw new Error(`Signature file ${cand.sigFileName} is empty or not a valid Tauri minisign Ed25519 signature.`);
    }
    platforms[cand.platform] = {
      signature: sig,
      url: `${baseUrl}/${cand.fileName}`,
    };
  }

  const reqList = Array.isArray(requiredPlatforms)
    ? requiredPlatforms.map((p) => String(p || '').trim()).filter(Boolean)
    : [];
  const presentKeys = Object.keys(platforms);

  if (presentKeys.length === 0) {
    if (reqList.length > 0) {
      throw new Error(`No signed Tauri updater artifacts found, but required platforms were specified: ${reqList.join(', ')}`);
    }
    return null;
  }

  if (reqList.length > 0) {
    const missing = reqList.filter((p) => !platforms[p]);
    if (missing.length > 0) {
      throw new Error(`Missing required signed updater platform(s): ${missing.join(', ')} (found: ${presentKeys.join(', ')})`);
    }
  }

  const resolvedNotes =
    String(notes || '').trim() ||
    readReleaseNotesForVersion(releasesJsonPath, cleanVer) ||
    `Desk2D v${cleanVer}`;

  return {
    version: cleanVer,
    notes: resolvedNotes,
    pub_date: pubDate,
    platforms,
  };
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return '';
  return String(args[idx + 1] || '').trim();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const stageDir = path.resolve(process.cwd(), getArg(args, '--dir') || 'publish-stage');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = getArg(args, '--version') || String(pkg.version || '').trim();
  const repo = getArg(args, '--repo') || process.env.GITHUB_REPOSITORY || 'owskov/Desk2D';
  const outPath = path.resolve(process.cwd(), getArg(args, '--out') || path.join(stageDir, 'latest.json'));
  const reqRaw = getArg(args, '--require-platforms');
  const requiredPlatforms = reqRaw ? reqRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const releasesJsonPath = path.join(root, 'website', 'content', 'releases.json');

  const manifest = buildTauriUpdaterManifest({
    stageDir,
    version,
    repo,
    releasesJsonPath,
    requiredPlatforms,
  });

  if (!manifest) {
    console.log('No signed Tauri updater artifacts (.sig) found in stage directory — skipping latest.json generation.');
    process.exit(0);
  }

  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `Generated Tauri updater manifest ${outPath} for v${manifest.version} (${Object.keys(manifest.platforms).join(', ')}).`,
  );
}
