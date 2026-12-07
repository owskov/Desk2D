#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildTauriUpdaterManifest,
  validateMinisignSignature,
} from './generate-tauri-updater-manifest.mjs';

function makeValidMinisignSig() {
  // 2-byte alg ('RW') + 8-byte key id + 64-byte Ed25519 signature = 74 bytes
  const rawBlob = Buffer.alloc(74, 0x42);
  rawBlob[0] = 0x52; // 'R'
  rawBlob[1] = 0x57; // 'W'
  const text = `untrusted comment: signature from tauri secret key\n${rawBlob.toString('base64')}\n`;
  return Buffer.from(text, 'utf8').toString('base64');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-upd-manifest-'));
try {
  const ver = '1.0.0-beta.6';
  const validSig = makeValidMinisignSig();

  // 0) Minisign signature validator accepts real format and rejects garbage
  assert.equal(validateMinisignSignature(validSig), true);
  assert.equal(validateMinisignSignature('a'.repeat(64)), false);
  assert.equal(validateMinisignSignature('   '), false);
  assert.equal(validateMinisignSignature(Buffer.from('wrong header\n' + 'A'.repeat(100)).toString('base64')), false);

  // 1) Empty directory -> returns null cleanly (unless requiredPlatforms is set)
  assert.equal(buildTauriUpdaterManifest({ stageDir: tmp, version: ver }), null);
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver, requiredPlatforms: ['windows-x86_64-nsis'] }),
    /No signed Tauri updater artifacts/i,
  );

  // 2) Rejects invalid leading-zero SemVer versions
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: '01.0.0-beta.6' }),
    /Invalid SemVer 2\.0\.0/i,
  );
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: '1.0.0-beta.06' }),
    /Invalid SemVer 2\.0\.0/i,
  );

  // 3) Valid signed platform artifacts -> valid Tauri v2 latest.json with windows-x86_64-nsis (not generic windows-x86_64)
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`), 'stub-exe');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), validSig);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz`), 'stub-tar');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz.sig`), validSig);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage`), 'stub-appimage');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage.sig`), validSig);

  const manifest = buildTauriUpdaterManifest({
    stageDir: tmp,
    version: ver,
    repo: 'owskov/Desk2D',
    notes: 'Release notes body',
    pubDate: '2026-12-08T12:00:00Z',
    requiredPlatforms: ['windows-x86_64-nsis', 'darwin-aarch64', 'linux-x86_64'],
  });

  assert.ok(manifest);
  assert.equal(manifest.version, ver);
  assert.equal(manifest.pub_date, '2026-12-08T12:00:00Z');
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    'darwin-aarch64',
    'linux-x86_64',
    'windows-x86_64-nsis',
  ]);
  assert.equal(manifest.platforms['windows-x86_64'], undefined, 'Must not emit generic windows-x86_64 that traps MSI');
  assert.equal(
    manifest.platforms['windows-x86_64-nsis'].url,
    `https://github.com/owskov/Desk2D/releases/download/v${ver}/Desk2D-v${ver}-win-x64-setup.exe`,
  );
  assert.equal(manifest.platforms['windows-x86_64-nsis'].signature, validSig);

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
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), 'A'.repeat(80));
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }),
    /not a valid Tauri minisign/i,
  );

  // 6) Orphan .sig without artifact fails closed
  fs.unlinkSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), validSig);
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }),
    /without matching artifact/i,
  );

  console.log('✔ All Tauri updater manifest generator tests passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
