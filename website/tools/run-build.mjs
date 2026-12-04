#!/usr/bin/env node
// Entry point of every npm build script: deletes the previous output first (under the build lock, with
// nothing but node:fs, so even a step that cannot start leaves no older dist/), then runs the requested
// steps in order (each takes the build lock itself while it writes) and stops at the first failure.
//   node tools/run-build.mjs app        -> tools/build-app.mjs (online app + GPL source offer)
//   node tools/run-build.mjs site       -> build.mjs (site -> dist/)
//   node tools/run-build.mjs app site   -> both (npm run build:all)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireBuildLock } from './build-lock.mjs';

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STEPS = { app: path.join('tools', 'build-app.mjs'), site: 'build.mjs' };
const steps = process.argv.slice(2);
if (!steps.length || steps.some((s) => !STEPS[s])) {
  console.error(`usage: node tools/run-build.mjs ${Object.keys(STEPS).join('|')} [...]`);
  process.exit(2);
}

const release = await acquireBuildLock(SITE);
for (const d of ['dist', '.dist-staging']) fs.rmSync(path.join(SITE, d), { recursive: true, force: true });
release();

for (const step of steps) {
  const r = spawnSync(process.execPath, [STEPS[step]], { cwd: SITE, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}
