#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildTauriUpdaterManifest,
  extractSignedVersionFromTrustedComment,
  parseMinisignPublicKey,
  validateMinisignSignature,
  verifyMinisignArtifactSignature,
} from './generate-tauri-updater-manifest.mjs';

function makeTestMinisignKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPub32 = spki.subarray(spki.length - 32);
  const keyId = crypto.randomBytes(8);

  // Genuine Minisign Ed25519 public key = 'Ed' (0x45,0x64 — Base64 starts with 'RW') + 8-byte key ID + 32-byte pubkey
  const pubBlob = Buffer.concat([Buffer.from([0x45, 0x64]), keyId, rawPub32]);
  const pubLine = pubBlob.toString('base64');
  assert.ok(pubLine.startsWith('RW'), `Genuine Minisign public key line must start with RW (got ${pubLine.slice(0, 4)})`);
  const pubText = `untrusted comment: minisign public key TEST\n${pubLine}\n`;
  const pubkeyB64 = Buffer.from(pubText, 'utf8').toString('base64');

  const sign = (
    fileBytes,
    { prehashed = true, version = '', fileName = 'test.bin' } = {},
  ) => {
    const alg = prehashed ? Buffer.from([0x45, 0x44]) : Buffer.from([0x45, 0x64]); // 'ED' or 'Ed'
    const payload = prehashed ? crypto.createHash('blake2b512').update(fileBytes).digest() : fileBytes;
    const fileSig = crypto.sign(null, payload, privateKey);
    const sigBlob = Buffer.concat([alg, keyId, fileSig]);
    const trustedComment = version
      ? `timestamp:1700000000\tfile:${fileName}\tversion:${version}`
      : `timestamp:1700000000\tfile:${fileName}`;
    const globalSig = crypto.sign(
      null,
      Buffer.concat([fileSig, Buffer.from(trustedComment, 'utf8')]),
      privateKey,
    );
    const sigText = [
      'untrusted comment: signature from tauri secret key',
      sigBlob.toString('base64'),
      `trusted comment: ${trustedComment}`,
      globalSig.toString('base64'),
      '',
    ].join('\n');
    return Buffer.from(sigText, 'utf8').toString('base64');
  };

  return { pubkeyB64, sign };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-upd-manifest-'));
try {
  const ver = '1.0.0-beta.6';
  const kp = makeTestMinisignKeypair();
  const otherKp = makeTestMinisignKeypair();

  // 0) Real Minisign Ed25519 public key parsing & cryptographic verification
  // Published minisign example public key from official minisign docs (raw prefix 0x45,0x64 -> Base64 'RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3')
  const publishedMinisignPub =
    'untrusted comment: minisign public key E7620F1842B4E81F\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n';
  assert.ok(parseMinisignPublicKey(publishedMinisignPub), 'Published real Minisign public key (raw text) must parse');
  assert.ok(
    parseMinisignPublicKey(Buffer.from(publishedMinisignPub, 'utf8').toString('base64')),
    'Published real Minisign public key (Base64-wrapped) must parse',
  );

  // Reject bogus public key with literal ASCII 'RW' bytes (0x52,0x57 -> Base64 'Ul...')
  const wrongPubBlob = Buffer.concat([Buffer.from([0x52, 0x57]), Buffer.alloc(40, 0x11)]);
  const wrongPubB64 = Buffer.from(`untrusted comment: wrong\n${wrongPubBlob.toString('base64')}\n`, 'utf8').toString('base64');
  assert.equal(parseMinisignPublicKey(wrongPubB64), null, 'Literal ASCII RW bytes (0x52,0x57) MUST be rejected as pubkey');

  const sampleBytes = Buffer.from('stub-exe-payload');
  const sigED = kp.sign(sampleBytes, { prehashed: true, version: ver });
  const sigEd = kp.sign(sampleBytes, { prehashed: false, version: ver });
  const sigNoVer = kp.sign(sampleBytes, { prehashed: true });

  assert.ok(parseMinisignPublicKey(kp.pubkeyB64), 'Generated minisign pubkey must parse');
  assert.equal(extractSignedVersionFromTrustedComment(`timestamp:1\tfile:a.exe\tversion:${ver}`), ver);
  assert.equal(validateMinisignSignature(sigED), true, 'Valid 4-line ED prehashed minisign sig must pass');
  assert.equal(validateMinisignSignature(sigEd), true, 'Valid 4-line Ed legacy minisign sig must pass');
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigED, kp.pubkeyB64, ver), true, 'ED version-bound sig must verify');
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigEd, kp.pubkeyB64, ver), true, 'Ed version-bound sig must verify');

  // Version mismatch or missing signed version MUST fail when expectedVersion is enforced (CVE-2026-95625)
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigED, kp.pubkeyB64, '1.0.0-beta.7'), false);
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigNoVer, kp.pubkeyB64, ver), false);
  assert.equal(verifyMinisignArtifactSignature(Buffer.from('tampered'), sigED, kp.pubkeyB64, ver), false);
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigED, otherKp.pubkeyB64, ver), false);

  // Reject 'RW' literal bytes as signature, and reject truncated 2-line sigs
  const fakeRwBlob = Buffer.alloc(74, 0x42);
  fakeRwBlob[0] = 0x52;
  fakeRwBlob[1] = 0x57;
  const fakeRw4Line = Buffer.from(
    `untrusted comment: fake\n${fakeRwBlob.toString('base64')}\ntrusted comment: test\n${Buffer.alloc(64, 1).toString('base64')}\n`,
    'utf8',
  ).toString('base64');
  assert.equal(validateMinisignSignature(fakeRw4Line), false);

  const truncated2Line = Buffer.from(
    Buffer.from(sigED, 'base64').toString('utf8').split('\n').slice(0, 2).join('\n'),
    'utf8',
  ).toString('base64');
  assert.equal(validateMinisignSignature(truncated2Line), false);
  assert.equal(validateMinisignSignature('a'.repeat(130)), false);
  assert.equal(validateMinisignSignature('   '), false);

  // 1) Empty directory -> returns null cleanly (unless requiredPlatforms is set)
  assert.equal(buildTauriUpdaterManifest({ stageDir: tmp, version: ver }), null);
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver, requiredPlatforms: ['windows-x86_64-nsis'] }),
    /No signed Tauri updater artifacts/i,
  );

  // 2) Rejects invalid leading-zero SemVer versions, allows valid +build.metadata
  assert.throws(() => buildTauriUpdaterManifest({ stageDir: tmp, version: '01.0.0-beta.6' }), /Invalid SemVer 2\.0\.0/i);
  assert.throws(() => buildTauriUpdaterManifest({ stageDir: tmp, version: '1.0.0-beta.06' }), /Invalid SemVer 2\.0\.0/i);
  assert.equal(buildTauriUpdaterManifest({ stageDir: tmp, version: '1.2.3+build.7' }), null);

  // 3) Valid version-bound signed platform artifacts -> verified Tauri v2 latest.json with both windows-x86_64-nsis & windows-x86_64
  const winBytes = Buffer.from('stub-exe');
  const macBytes = Buffer.from('stub-tar');
  const linBytes = Buffer.from('stub-appimage');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`), winBytes);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), kp.sign(winBytes, { version: ver }));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz`), macBytes);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz.sig`), kp.sign(macBytes, { version: ver }));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage`), linBytes);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage.sig`), kp.sign(linBytes, { version: ver }));

  const manifest = buildTauriUpdaterManifest({
    stageDir: tmp,
    version: ver,
    repo: 'owskov/Desk2D',
    notes: 'Release notes body',
    pubDate: '2026-12-08T12:00:00Z',
    pubkey: kp.pubkeyB64,
    requiredPlatforms: ['windows-x86_64-nsis', 'windows-x86_64', 'darwin-aarch64', 'linux-x86_64'],
  });

  assert.ok(manifest);
  assert.equal(manifest.version, ver);
  assert.equal(manifest.pub_date, '2026-12-08T12:00:00Z');
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    'darwin-aarch64',
    'linux-x86_64',
    'windows-x86_64',
    'windows-x86_64-nsis',
  ]);
  assert.equal(
    manifest.platforms['windows-x86_64-nsis'].url,
    `https://github.com/owskov/Desk2D/releases/download/v${ver}/Desk2D-v${ver}-win-x64-setup.exe`,
  );
  assert.equal(manifest.platforms['windows-x86_64'].url, manifest.platforms['windows-x86_64-nsis'].url);

  // 3b) Wrong pubkey fails closed cryptographically
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver, pubkey: otherKp.pubkeyB64 }),
    /Cryptographic Ed25519 \+ signed-version verification FAILED/i,
  );

  // 3c) CLI --verify-env-pubkey fails closed when TAURI_UPDATER_PUBKEY is unset
  const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'generate-tauri-updater-manifest.mjs');
  const cliEnv = { ...process.env };
  delete cliEnv.TAURI_UPDATER_PUBKEY;
  const cliRes = spawnSync(process.execPath, [scriptPath, '--dir', tmp, '--version', ver, '--verify-env-pubkey'], {
    env: cliEnv,
    encoding: 'utf8',
  });
  assert.notEqual(cliRes.status, 0, '--verify-env-pubkey without TAURI_UPDATER_PUBKEY MUST exit non-zero');
  assert.match(`${cliRes.stdout}${cliRes.stderr}`, /TAURI_UPDATER_PUBKEY is missing or empty/i);

  // 3d) Universal macOS tarball maps cleanly to BOTH darwin-aarch64 and darwin-x86_64
  const uniTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-upd-universal-'));
  try {
    const uniMacBytes = Buffer.from('stub-universal-tar');
    fs.writeFileSync(path.join(uniTmp, `Desk2D-v${ver}-win-x64-setup.exe`), winBytes);
    fs.writeFileSync(path.join(uniTmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), kp.sign(winBytes, { version: ver }));
    fs.writeFileSync(path.join(uniTmp, `Desk2D-v${ver}-macos-universal.app.tar.gz`), uniMacBytes);
    fs.writeFileSync(path.join(uniTmp, `Desk2D-v${ver}-macos-universal.app.tar.gz.sig`), kp.sign(uniMacBytes, { version: ver }));
    fs.writeFileSync(path.join(uniTmp, `Desk2D-v${ver}-linux-x86_64.AppImage`), linBytes);
    fs.writeFileSync(path.join(uniTmp, `Desk2D-v${ver}-linux-x86_64.AppImage.sig`), kp.sign(linBytes, { version: ver }));

    const uniManifest = buildTauriUpdaterManifest({
      stageDir: uniTmp,
      version: ver,
      repo: 'owskov/Desk2D',
      pubkey: kp.pubkeyB64,
      requiredPlatforms: ['windows-x86_64-nsis', 'windows-x86_64', 'darwin-aarch64', 'darwin-x86_64', 'linux-x86_64'],
    });
    assert.ok(uniManifest);
    assert.deepEqual(Object.keys(uniManifest.platforms).sort(), [
      'darwin-aarch64',
      'darwin-x86_64',
      'linux-x86_64',
      'windows-x86_64',
      'windows-x86_64-nsis',
    ]);
    assert.equal(
      uniManifest.platforms['darwin-aarch64'].url,
      `https://github.com/owskov/Desk2D/releases/download/v${ver}/Desk2D-v${ver}-macos-universal.app.tar.gz`,
    );
    assert.equal(uniManifest.platforms['darwin-x86_64'].url, uniManifest.platforms['darwin-aarch64'].url);
    assert.equal(uniManifest.platforms['darwin-x86_64'].signature, uniManifest.platforms['darwin-aarch64'].signature);
  } finally {
    fs.rmSync(uniTmp, { recursive: true, force: true });
  }

  // 4) Missing required platform fails closed
  assert.throws(
    () =>
      buildTauriUpdaterManifest({
        stageDir: tmp,
        version: ver,
        requiredPlatforms: ['windows-x86_64-nsis', 'darwin-x86_64'],
      }),
    /Missing required signed updater platform/i,
  );

  // 5) Malformed / garbage .sig fails closed
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), 'A'.repeat(140));
  assert.throws(() => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }), /not a valid 4-line Tauri minisign/i);

  // 6) Orphan .sig without artifact fails closed
  fs.unlinkSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), kp.sign(winBytes, { version: ver }));
  assert.throws(() => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }), /without matching artifact/i);

  console.log('✔ All Tauri updater manifest generator & Ed25519/version-bound cryptographic tests passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
