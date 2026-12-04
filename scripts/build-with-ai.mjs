import { spawnSync } from 'node:child_process';

const mode = process.argv[2] === 'dev' ? 'dev' : 'build';
const env = { ...process.env, VITE_ENABLE_AI: 'true' };
if (mode === 'build' && process.env.VITE_TEST_HOOKS !== 'true') {
  env.VITE_TEST_HOOKS = 'false';
  delete env.VITE_MUTANT_HARNESS;
}

function runStep(cmd, args) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

runStep('node', ['scripts/copy-wasm.mjs']);
if (mode === 'dev') {
  runStep('npx', ['vite']);
} else {
  runStep('npx', ['tsc', '-b']);
  runStep('npx', ['vite', 'build']);
}
