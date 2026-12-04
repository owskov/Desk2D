#!/usr/bin/env node
/**
 * Typechecks mcp-server and cli TypeScript sources via test-lab/tsconfig.agent-check.json
 * (closing the gap where root `tsconfig.json` only includes `["src"]`).
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(LAB_ROOT, '..');
const tscBin = path.join(REPO_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');

const res = spawnSync(tscBin, ['--noEmit', '-p', path.join(LAB_ROOT, 'tsconfig.agent-check.json')], {
  cwd: REPO_ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(res.status ?? 1);
