#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTauriUpdaterManifest } from './generate-tauri-updater-manifest.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-upd-manifest-'));
try {
  const ver = '1.0.0-beta.6';
  const fakeSig = 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNpZ25lcgpSV1F0ZXN0c2lnMTIzNDU2Nzg5MA==';

  // 1) Empty directory -> returns null cleanly
  assert.equal(buildTauriUpdaterManifest({ stageDir: tmp, version: ver }), null);

  // 2) Valid signed platform artifacts -> valid Tauri v2 latest.json
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`), 'stub-exe');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), fakeSig);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz`), 'stub-tar');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-macos-aarch64.app.tar.gz.sig`), fakeSig);
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage`), 'stub-appimage');
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-linux-x86_64.AppImage.sig`), fakeSig);

  const manifest = buildTauriUpdaterManifest({
    stageDir: tmp,
    version: ver,
    repo: 'owskov/Desk2D',
    notes: 'Release notes body',
    pubDate: '2026-12-08T12:00:00Z',
  });

  assert.ok(manifest);
  assert.equal(manifest.version, ver);
  assert.equal(manifest.pub_date, '2026-12-08T12:00:00Z');
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    'darwin-aarch64',
    'linux-x86_64',
    'windows-x86_64',
  ]);
  assert.equal(
    manifest.platforms['windows-x86_64'].url,
    `https://github.com/owskov/Desk2D/releases/download/v${ver}/Desk2D-v${ver}-win-x64-setup.exe`,
  );
  assert.equal(manifest.platforms['windows-x86_64'].signature, fakeSig);

  // 3) Empty/malformed .sig fails closed
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), '   ');
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }),
    /empty or malformed/i,
  );

  // 4) Orphan .sig without artifact fails closed
  fs.unlinkSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe`));
  fs.writeFileSync(path.join(tmp, `Desk2D-v${ver}-win-x64-setup.exe.sig`), fakeSig);
  assert.throws(
    () => buildTauriUpdaterManifest({ stageDir: tmp, version: ver }),
    /without matching artifact/i,
  );

  console.log('✔ All Tauri updater manifest generator tests passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
