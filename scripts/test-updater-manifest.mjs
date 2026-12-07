#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildTauriUpdaterManifest,
  parseMinisignPublicKey,
  validateMinisignSignature,
  verifyMinisignArtifactSignature,
} from './generate-tauri-updater-manifest.mjs';

function makeTestMinisignKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPub32 = spki.subarray(spki.length - 32);
  const keyId = crypto.randomBytes(8);

  // Minisign public key = 'RW' (0x52,0x57) + 8-byte key ID + 32-byte Ed25519 public key
  const pubBlob = Buffer.concat([Buffer.from([0x52, 0x57]), keyId, rawPub32]);
  const pubText = `untrusted comment: minisign public key TEST\n${pubBlob.toString('base64')}\n`;
  const pubkeyB64 = Buffer.from(pubText, 'utf8').toString('base64');

  const sign = (fileBytes, { prehashed = true, trustedComment = 'timestamp:1700000000\tfile:test.bin' } = {}) => {
    const alg = prehashed ? Buffer.from([0x45, 0x44]) : Buffer.from([0x45, 0x64]); // 'ED' or 'Ed'
    const payload = prehashed ? crypto.createHash('blake2b512').update(fileBytes).digest() : fileBytes;
    const fileSig = crypto.sign(null, payload, privateKey);
    const sigBlob = Buffer.concat([alg, keyId, fileSig]);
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

  // 0) Real Minisign Ed25519 signature validation & cryptographic verification
  const sampleBytes = Buffer.from('stub-exe-payload');
  const sigED = kp.sign(sampleBytes, { prehashed: true });
  const sigEd = kp.sign(sampleBytes, { prehashed: false });

  assert.ok(parseMinisignPublicKey(kp.pubkeyB64), 'Valid minisign pubkey must parse');
  assert.equal(validateMinisignSignature(sigED), true, 'Valid 4-line ED prehashed minisign sig must pass');
  assert.equal(validateMinisignSignature(sigEd), true, 'Valid 4-line Ed legacy minisign sig must pass');
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigED, kp.pubkeyB64), true, 'ED sig must verify cryptographically');
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigEd, kp.pubkeyB64), true, 'Ed sig must verify cryptographically');

  // Wrong artifact bytes or wrong key MUST fail cryptographic verification
  assert.equal(verifyMinisignArtifactSignature(Buffer.from('tampered'), sigED, kp.pubkeyB64), false);
  assert.equal(verifyMinisignArtifactSignature(sampleBytes, sigED, otherKp.pubkeyB64), false);

  // Reject 'RW' public-key magic masquerading as a signature, and reject truncated 2-line sigs!
  const fakeRwBlob = Buffer.alloc(74, 0x42);
  fakeRwBlob[0] = 0x52; // 'R'
  fakeRwBlob[1] = 0x57; // 'W'
  const fakeRw4Line = Buffer.from(
    `untrusted comment: fake\n${fakeRwBlob.toString('base64')}\ntrusted comment: test\n${Buffer.alloc(64, 1).toString('base64')}\n`,
    'utf8',
  ).toString('base64');
  assert.equal(validateMinisignSignature(fakeRw4Line), false, 'RW public-key magic MUST be rejected as a signature');

  const truncated2Line = Buffer.from(
    Buffer.from(sigED, 'base64').toString('utf8').split('\n').slice(0, 2).join('\n'),
    'utf8',
  ).toString('base64');
  assert.equal(validateMinisignSignature(truncated2Line), false, 'Truncated 2-line signature missing trusted comment & global sig MUST be rejected');

  assert.equal(validateMinisignSignature('a'.repeat(130)), false);
  assert.equal(validateMinisignSignature('   '), false);

  // 1) Empty directory -> returns null cleanly (unless requiredPlatforms is set)
  assert.equal(buildTauriUpdaterManifest({ stageDir: tmp, version: ver }), null);
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver, requiredPlatforms: ['windows-x86_64-nsis'] }),
    /No signed Tauri updater artifacts/i,
  );

  // 2) Rejects invalid leading-zero SemVer versions, allows valid +build.metadata
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: '01.0.0-beta.6' }),
    /Invalid SemVer 2\.0\.0/i,
  );
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: '1.0.0-beta.06' }),
    /Invalid SemVer 2\.0\.0/i,
  );
  assert.equal(buildTauriUpdaterManifest({ stageDir: tmp, version: '1.2.3+build.7' }), null);

  // 3) Valid signed platform artifacts -> verified Tauri v2 latest.json with both windows-x86_64-nsis & windows-x86_64
  const winBytes = Buffer.from('stub-exe');
  const macBytes = Buffer.from('stub-tar');
  const linBytes = Buffer.from('stub-appimage');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`), winBytes);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), kp.sign(winBytes));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz`), macBytes);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz.sig`), kp.sign(macBytes));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage`), linBytes);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage.sig`), kp.sign(linBytes));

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
  assert.equal(
    manifest.platforms['windows-x86_64'].url,
    manifest.platforms['windows-x86_64-nsis'].url,
  );

  // 3b) Wrong pubkey fails closed cryptographically
  assert.throws(
    () =>
      buildTauriUpdaterManifest({
        stageDir: tmp,
        version: ver,
        pubkey: otherKp.pubkeyB64,
      }),
    /Cryptographic Ed25519 verification FAILED/i,
  );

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
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }),
    /not a valid 4-line Tauri minisign/i,
  );

  // 6) Orphan .sig without artifact fails closed
  fs.unlinkSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), kp.sign(winBytes));
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }),
    /without matching artifact/i,
  );

  console.log('✔ All Tauri updater manifest generator & Ed25519 cryptographic tests passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
