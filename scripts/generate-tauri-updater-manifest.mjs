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
 *     --pubkey "$TAURI_UPDATER_PUBKEY" \
 *     --require-platforms windows-x86_64-nsis,windows-x86_64,darwin-aarch64,linux-x86_64
 *
 * Zero external dependencies (uses Node built-in `node:crypto`). Fails closed if any .sig file is
 * malformed, fails Ed25519/BLAKE2b-512 verification against `--pubkey`, an expected platform is
 * missing, or a version string violates strict SemVer 2.0.0.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Strict SemVer 2.0.0 (rejects leading zeros on numeric core or numeric prerelease identifiers; allows +build.metadata)
const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// DER SubjectPublicKeyInfo (SPKI) prefix for a raw 32-byte Ed25519 public key.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Candidate Tauri v2 platform artifacts mapped from staged filenames in `publish-stage/`.
 * Emits both `windows-x86_64-nsis` and `windows-x86_64` for the NSIS installer (safe because
 * Windows MSI builds omit `plugins.updater` entirely and never query `latest.json`).
 */
export function resolvePlatformCandidates(version) {
  return [
    {
      platforms: ['windows-x86_64-nsis', 'windows-x86_64'],
      fileName: `Desk2D-v${version}-win-x64-setup.exe`,
      sigFileName: `Desk2D-v${version}-win-x64-setup.exe.sig`,
    },
    {
      platforms: ['darwin-aarch64', 'darwin-x86_64'],
      fileName: `Desk2D-v${version}-macos-universal.app.tar.gz`,
      sigFileName: `Desk2D-v${version}-macos-universal.app.tar.gz.sig`,
    },
    {
      platforms: ['darwin-aarch64'],
      fileName: `Desk2D-v${version}-macos-aarch64.app.tar.gz`,
      sigFileName: `Desk2D-v${version}-macos-aarch64.app.tar.gz.sig`,
    },
    {
      platforms: ['darwin-x86_64'],
      fileName: `Desk2D-v${version}-macos-x86_64.app.tar.gz`,
      sigFileName: `Desk2D-v${version}-macos-x86_64.app.tar.gz.sig`,
    },
    {
      platforms: ['linux-x86_64'],
      fileName: `Desk2D-v${version}-linux-x86_64.AppImage`,
      sigFileName: `Desk2D-v${version}-linux-x86_64.AppImage.sig`,
    },
  ];
}

/**
 * Parse a Tauri v2 minisign `.sig` payload (Base64-encoded UTF-8 of 4-line minisign signature).
 * Returns parsed components or `null` if structurally invalid.
 *
 * Minisign signature format:
 *   Line 0: `untrusted comment: ...`
 *   Line 1: Base64 of 74-byte blob = 2-byte alg (`ED` 0x45,0x44 prehashed or `Ed` 0x45,0x64 legacy) + 8-byte key ID + 64-byte Ed25519 sig
 *   Line 2: `trusted comment: ...`
 *   Line 3: Base64 of 64-byte Ed25519 global signature over `(sig64 || trustedCommentBody)`
 */
export function parseMinisignSignature(rawSig) {
  const sig = String(rawSig || '').trim();
  if (!sig || !/^[A-Za-z0-9+/=]+$/.test(sig) || sig.length < 120) {
    return null;
  }
  let decoded;
  try {
    decoded = Buffer.from(sig, 'base64').toString('utf8');
  } catch {
    return null;
  }
  const lines = decoded.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length !== 4) return null;
  if (!lines[0].startsWith('untrusted comment:')) return null;
  if (!/^[A-Za-z0-9+/=]{96,}$/.test(lines[1].trim())) return null;
  if (!lines[2].startsWith('trusted comment:')) return null;
  if (!/^[A-Za-z0-9+/=]{80,}$/.test(lines[3].trim())) return null;

  try {
    const rawBlob = Buffer.from(lines[1].trim(), 'base64');
    // Minisign Ed25519 signature blob = 2-byte alg ('ED' 0x45,0x44 prehashed or 'Ed' 0x45,0x64 legacy) + 8-byte key ID + 64-byte Ed25519 sig = 74 bytes
    // (NOTE: literal ASCII 'RW' 0x52,0x57 is NEVER valid; 'RW' is the Base64 encoding of public-key prefix 'Ed' 0x45,0x64.)
    if (rawBlob.length !== 74) return null;
    const isPrehashed = rawBlob[0] === 0x45 && rawBlob[1] === 0x44; // 'ED'
    const isLegacy = rawBlob[0] === 0x45 && rawBlob[1] === 0x64; // 'Ed'
    if (!isPrehashed && !isLegacy) return null;

    const globalSig = Buffer.from(lines[3].trim(), 'base64');
    if (globalSig.length !== 64) return null;

    // Minisign strips the single space or tab delimiter immediately following "trusted comment:"
    const trustedCommentBody = lines[2].slice('trusted comment:'.length).replace(/^[ \t]/, '');
    return {
      prehashed: isPrehashed,
      keyId: rawBlob.subarray(2, 10),
      fileSig: rawBlob.subarray(10, 74),
      trustedCommentBody,
      globalSig,
    };
  } catch {
    return null;
  }
}

export function validateMinisignSignature(rawSig) {
  return parseMinisignSignature(rawSig) !== null;
}

/**
 * Parse a Tauri updater public key (Base64-encoded 2-line minisign public key, or raw 2-line text).
 * Returns `{ keyId: Buffer, publicKey: KeyObject }` or `null`.
 */
export function parseMinisignPublicKey(rawPubkey) {
  const input = String(rawPubkey || '').trim();
  if (!input) return null;
  let text = input;
  if (!text.includes('untrusted comment:')) {
    if (!/^[A-Za-z0-9+/=\s]+$/.test(text)) return null;
    try {
      text = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2 || !lines[0].startsWith('untrusted comment:')) return null;
  try {
    const raw = Buffer.from(lines[1], 'base64');
    // Minisign Ed25519 public key = 2-byte alg ('Ed' 0x45,0x64 — which Base64-encodes to 'RW...') + 8-byte key ID + 32-byte pubkey = 42 bytes
    if (raw.length !== 42 || raw[0] !== 0x45 || raw[1] !== 0x64) return null;
    const keyId = raw.subarray(2, 10);
    const pubKey32 = raw.subarray(10, 42);
    const publicKey = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, pubKey32]),
      format: 'der',
      type: 'spki',
    });
    return { keyId, publicKey };
  } catch {
    return null;
  }
}

/**
 * Extract the `version:<VER>` field from a Tauri minisign trusted comment (tab-separated key:value pairs).
 */
export function extractSignedVersionFromTrustedComment(trustedCommentBody) {
  const fields = String(trustedCommentBody || '').split('\t');
  for (const field of fields) {
    if (field.startsWith('version:')) {
      return field.slice('version:'.length).trim();
    }
  }
  return null;
}

/**
 * Cryptographically verify a Tauri minisign `.sig` against artifact bytes and the Tauri updater public key.
 * Verifies key ID match, Ed25519 file signature (BLAKE2b-512 prehashed for 'ED', raw for 'Ed'),
 * Ed25519 global signature over `(fileSig || trustedCommentBody)`, and optional version binding.
 */
export function verifyMinisignArtifactSignature(artifactBytes, rawSig, rawPubkey, expectedVersion = '') {
  const parsedSig = parseMinisignSignature(rawSig);
  const parsedKey = parseMinisignPublicKey(rawPubkey);
  if (!parsedSig || !parsedKey) return false;
  if (!parsedSig.keyId.equals(parsedKey.keyId)) return false;

  const payload = parsedSig.prehashed
    ? crypto.createHash('blake2b512').update(artifactBytes).digest()
    : artifactBytes;
  if (!crypto.verify(null, payload, parsedKey.publicKey, parsedSig.fileSig)) {
    return false;
  }
  const globalPayload = Buffer.concat([
    parsedSig.fileSig,
    Buffer.from(parsedSig.trustedCommentBody, 'utf8'),
  ]);
  if (!crypto.verify(null, globalPayload, parsedKey.publicKey, parsedSig.globalSig)) {
    return false;
  }
  const expectedClean = String(expectedVersion || '').trim().replace(/^v/i, '');
  if (expectedClean) {
    const signedVer = extractSignedVersionFromTrustedComment(parsedSig.trustedCommentBody);
    if (!signedVer || signedVer.replace(/^v/i, '') !== expectedClean) {
      return false;
    }
  }
  return true;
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
  pubkey = '',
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
  const cleanPubkey = String(pubkey || '').trim();
  if (cleanPubkey && !parseMinisignPublicKey(cleanPubkey)) {
    throw new Error('Provided Tauri updater public key is not a valid minisign Ed25519 public key.');
  }

  const baseUrl = `https://github.com/${cleanRepo}/releases/download/v${encodeURIComponent(cleanVer)}`;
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
      throw new Error(`Signature file ${cand.sigFileName} is empty or not a valid 4-line Tauri minisign Ed25519 signature.`);
    }
    if (cleanPubkey) {
      const artifactBytes = fs.readFileSync(artifactPath);
      if (!verifyMinisignArtifactSignature(artifactBytes, sig, cleanPubkey, cleanVer)) {
        throw new Error(
          `Cryptographic Ed25519 + signed-version verification FAILED for ${cand.fileName} (expected version ${cleanVer}) against the configured TAURI_UPDATER_PUBKEY.`,
        );
      }
    }
    const entry = {
      signature: sig,
      url: `${baseUrl}/${encodeURIComponent(cand.fileName)}`,
    };
    for (const platformKey of cand.platforms) {
      platforms[platformKey] = { ...entry };
    }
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
  const verifyEnvPubkey = args.includes('--verify-env-pubkey');
  const pubkey = getArg(args, '--pubkey') || (verifyEnvPubkey ? String(process.env.TAURI_UPDATER_PUBKEY || '').trim() : '');
  if (verifyEnvPubkey && !pubkey) {
    throw new Error('--verify-env-pubkey was passed, but TAURI_UPDATER_PUBKEY is missing or empty.');
  }
  const releasesJsonPath = path.join(root, 'website', 'content', 'releases.json');

  const manifest = buildTauriUpdaterManifest({
    stageDir,
    version,
    repo,
    releasesJsonPath,
    requiredPlatforms,
    pubkey,
  });

  if (!manifest) {
    console.log('No signed Tauri updater artifacts (.sig) found in stage directory — skipping latest.json generation.');
    process.exit(0);
  }

  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `Generated Tauri updater manifest ${outPath} for v${manifest.version} (${Object.keys(manifest.platforms).join(', ')})${pubkey ? ' [Ed25519 verified]' : ''}.`,
  );
}
