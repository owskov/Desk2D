import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classify, report } from './ci-runner-diagnostics.mjs';

// Shapes copied from the public Actions API for this repository (release run 51083599375).
const NOT_ACQUIRED = [
  'The job was not acquired by Runner of type hosted even after multiple attempts',
  'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.',
];
const unstarted = { name: 'Build macOS Universal (.dmg — Apple Silicon + Intel)', status: 'completed',
  conclusion: 'cancelled', runner_name: '', labels: ['macos-latest'], steps: [] };
const started = { name: 'Build Windows x64 (.exe, .msi, Portable ZIP)', status: 'completed', conclusion: 'success',
  runner_name: 'GitHub Actions 1000002378', labels: ['windows-latest'],
  steps: [{ name: 'Set up job', conclusion: 'success' }] };

test('a job GitHub never gave a runner is a capacity cancellation, not a build failure', () => {
  const r = classify(unstarted, NOT_ACQUIRED);
  assert.equal(r.kind, 'capacity');
  assert.match(r.detail, /no hosted runner for `macos-latest` \(GitHub capacity\)/);
  assert.match(r.detail, /not a build or release failure/);
  // Without readable annotations a job that never got a runner is still not a Desk2D fault.
  assert.equal(classify({ ...unstarted, runner_name: null }, []).kind, 'capacity');
});

test('cancellations before start by concurrency or a person are named as such', () => {
  assert.equal(classify(unstarted, ['Canceling since a higher priority waiting request for ci-CI exists']).kind, 'superseded');
  assert.equal(classify(unstarted, ['The run was canceled by @someone.']).kind, 'manual');
});

test('a job that started and then failed, timed out or was cancelled is a real fault', () => {
  const failed = { ...started, conclusion: 'failure',
    steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Build Tauri 2', conclusion: 'failure' }] };
  assert.deepEqual([classify(failed).kind, classify(failed).detail.includes('"Build Tauri 2"')], ['failure', true]);
  const hung = { ...started, conclusion: 'cancelled', steps: [{ name: 'Build Tauri 2', conclusion: 'cancelled' }] };
  assert.equal(classify(hung, ['The job running on runner GitHub Actions 7 has exceeded the maximum execution time of 90 minutes.']).kind, 'timeout');
  assert.equal(classify(hung, []).kind, 'cancelled');
  // CI run 49836989444: a running job cancelled by `cancel-in-progress` is not a fault.
  assert.equal(classify(hung, ['Canceling since a higher priority waiting request for ci-CI (PR & Main Verification)-refs/heads/main exists']).kind, 'superseded');
  assert.equal(classify(hung, ['The run was canceled by @someone.']).kind, 'manual');
  assert.equal(classify(started).kind, 'ok');
  assert.equal(classify({ ...started, conclusion: 'skipped', steps: [] }).kind, 'ok');
});

test('a runner that dies mid-job is a GitHub problem worth one re-run, not a Desk2D fault', () => {
  const build = [{ name: 'Set up job', conclusion: 'success' }, { name: 'Build', conclusion: 'failure' }];
  for (const msg of [
    'The hosted runner: GitHub Actions 12 lost communication with the server. Anything in your workflow that terminates the runner process, starves it for CPU/Memory, or blocks its network access can cause this error.',
    'The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.',
  ]) {
    for (const conclusion of ['failure', 'cancelled']) {
      const r = classify({ ...started, conclusion, steps: build }, [msg]);
      assert.equal(r.kind, 'runner-lost', `${conclusion}: ${msg.slice(0, 30)}`);
      assert.match(r.detail, /re-run the failed jobs once/);
    }
  }
  const out = report([classify({ ...started, conclusion: 'failure', steps: build }, ['The runner has received a shutdown signal.'])], { runId: '1' });
  assert.match(out.verdict, /Only GitHub runner problems/);
  assert.match(out.annotations[0], /^::warning /);
});

test('a job that failed before any step ran points at the workflow file', () => {
  const r = classify({ ...unstarted, conclusion: 'failure' }, []);
  assert.equal(r.kind, 'failure');
  assert.match(r.detail, /before any step ran.*workflow file/);
});

test('the summary says when only capacity is at fault and how to recover', () => {
  const out = report([classify(started), classify(unstarted, NOT_ACQUIRED)], { runId: '51083599375', attempt: '1' });
  assert.match(out.verdict, /Only GitHub runner problems/);
  assert.match(out.verdict, /gh run rerun 51083599375 --failed/);
  assert.deepEqual(out.kinds, ['capacity']);
  assert.equal(out.annotations.length, 1);
  // Workflow-command properties must not break on ':' or ',' in job names.
  assert.match(out.annotations[0], /^::warning title=No GitHub runner \(capacity\)%3A Build macOS Universal/);
  const mixed = report([classify(unstarted, NOT_ACQUIRED), classify({ ...started, conclusion: 'failure' })]);
  assert.match(mixed.verdict, /Real failure in 1 job.*1 other job\(s\) only lacked a GitHub runner/);
  assert.equal(report([classify(started)]).annotations.length, 0);
});

const read = p => fs.readFileSync(new URL(`../.github/workflows/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const job = (yml, id) => {
  const start = yml.indexOf(`\n  ${id}:\n`);
  assert.ok(start >= 0, `job ${id} exists`);
  const rest = yml.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z0-9-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
};

test('release and CI gate macOS on the standard Intel runner and keep the Universal build', () => {
  const release = read('release.yml');
  const mac = job(release, 'build-macos-release');
  assert.match(mac, /\n {4}runs-on: macos-26-intel\n/);
  assert.match(mac, /\n {4}timeout-minutes: \d+\n/);
  assert.match(mac, /--target universal-apple-darwin/);
  assert.match(mac, /targets: aarch64-apple-darwin,x86_64-apple-darwin/);
  assert.match(mac, /grep -qw "arm64"[\s\S]*grep -qw "x86_64"/);
  assert.match(mac, /shasum -a 256 \* > SHA256SUMS-macos\.txt/);
  assert.match(job(release, 'publish-release'), /needs: \[build-windows-release, build-macos-release, build-linux-release\]/);
  const ci = job(read('ci.yml'), 'webkit-platform-contract');
  assert.match(ci, /os: \[ubuntu-latest, macos-26-intel\]/);
  assert.match(ci, /\n {4}timeout-minutes: \d+\n/);
  // No gating workflow may wait on an Apple Silicon runner again.
  for (const name of ['release.yml', 'ci.yml']) {
    const labels = read(name).split('\n').filter(l => /^\s*(runs-on|os):/.test(l)).flatMap(l => l.match(/macos[\w.-]*/g) || []);
    assert.ok(labels.length > 0, name);
    for (const label of labels) assert.match(label, /^macos-\d+-intel$/, `${name}: ${label}`);
  }
});

test('every workflow with a macOS job explains capacity cancellations without blocking a green run', () => {
  for (const name of ['release.yml', 'ci.yml', 'macos-arm64.yml']) {
    const diag = job(read(name), 'runner-diagnostics');
    assert.match(diag, /if: always\(\) && \(contains\(needs\.\*\.result, 'failure'\) \|\| contains\(needs\.\*\.result, 'cancelled'\)\)/, name);
    assert.match(diag, /actions: read/, name);
    assert.match(diag, /node scripts\/ci-runner-diagnostics\.mjs/, name);
  }
  const release = read('release.yml');
  assert.match(job(release, 'runner-diagnostics'),
    /needs: \[build-windows-release, build-macos-release, build-linux-release, publish-release, update-rolling-manifest\]/);
});

test('Apple Silicon coverage stays, outside the gating workflows', () => {
  const arm = read('macos-arm64.yml');
  assert.match(arm, /workflows: \['Release Desk2D \(Windows, macOS & Linux \+ GPL Source\)'\]/);
  assert.match(read('release.yml'), /^name: Release Desk2D \(Windows, macOS & Linux \+ GPL Source\)\n/);
  assert.match(job(arm, 'webkit-arm64'), /runs-on: macos-latest[\s\S]*09-webkit-platform-e2e\.mjs --engine webkit[\s\S]*cargo test --locked/);
  const smoke = job(arm, 'release-arm64-smoke');
  assert.match(smoke, /runs-on: macos-latest/);
  assert.match(smoke, /run-id: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  assert.match(smoke, /head_repository\.full_name == github\.repository/);
  assert.match(smoke, /shasum -a 256 -c SHA256SUMS-macos\.txt/);
  assert.match(smoke, /test "\$\(uname -m\)" = "arm64"/);
});

test('release and CI jobs have a time limit and fetch Linux packages only through the shared apt script', () => {
  const jobIds = yml => [...yml.matchAll(/\n {2}([a-z0-9-]+):\n/g)].map(m => m[1])
    .filter(id => yml.indexOf(`\n  ${id}:\n`) > yml.indexOf('\njobs:\n'));
  for (const name of ['release.yml', 'ci.yml', 'microsoft-store.yml']) {
    const yml = read(name);
    const ids = jobIds(yml);
    assert.ok(ids.length > 0, name);
    for (const id of ids) assert.match(job(yml, id), /\n {4}timeout-minutes: \d+\n/, `${name}: job ${id} has no timeout-minutes`);
  }
  const script = fs.readFileSync(new URL('../.github/scripts/apt-install.sh', import.meta.url), 'utf8');
  assert.doesNotMatch(script, /\r/, 'apt-install.sh must keep LF line endings');
  assert.match(script, /timeout "\$limit" apt-get -o Acquire::Retries=3 update/);
  assert.match(script, /timeout "\$limit" apt-get -o Acquire::Retries=3 install -y --download-only "\$@"/);
  assert.match(script, /apt-get install -y --no-download "\$@"/);
  for (const [name, id] of [['ci.yml', 'verify'], ['release.yml', 'build-linux-release']]) {
    assert.match(job(read(name), id),
      /\n {8}timeout-minutes: \d+\n {8}run: >-\n {10}bash \.github\/scripts\/apt-install\.sh\n {10}libwebkit2gtk-4\.1-dev /, `${name}: ${id}`);
  }
  // Only the built .deb may be installed directly; its dependencies come from the cache filled above.
  for (const name of ['release.yml', 'ci.yml']) {
    const direct = read(name).split('\n').filter(l => /apt-get (update|install)/.test(l) && !/apt-get install -y "\.\/\$DEB"/.test(l));
    assert.deepEqual(direct, [], name);
  }
});
