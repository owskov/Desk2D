import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { checkMainOnlySteps, checkWorkflow, suiteRequirements } from './check-ci-profiles.mjs';

const workflow = (profiles, suite = 'npm run test:lab:ux', ifLine = "runner.os == 'Windows'") => `name: CI
on: workflow_dispatch
jobs:
  verify:
    runs-on: windows-latest
    steps:
      - name: Check UI workflows in Edge
        if: ${ifLine}
        shell: pwsh
        run: |
          node test-lab/scripts/build-profiles.mjs --profiles ${profiles}
          ${suite}
`;

test('Suite 07 needs the v1-test and v2-test builds (7.28 reads dist-v2-test)', () => {
  assert.deepEqual(suiteRequirements('test-lab/e2e/07-ui-ux-experience-e2e.mjs'), ['v1-test', 'v2-test']);
});

test('the beta.37 CI step that built only v1-test before Suite 07 is rejected with a clear message', () => {
  const [problem, ...rest] = checkWorkflow('ci.yml', workflow('v1-test'));
  assert.equal(rest.length, 0);
  assert.match(problem, /job "verify": test-lab\/e2e\/07-ui-ux-experience-e2e\.mjs needs build profile\(s\) v2-test/);
  assert.match(problem, /builds only \[v1-test\]/);
  assert.deepEqual(checkWorkflow('ci.yml', workflow('v1-test,v2-test')), []);
});

test('a suite run before its build, or a release gate that skips the build, needs the profiles in the job', () => {
  const late = `name: CI
on: workflow_dispatch
jobs:
  verify:
    runs-on: windows-latest
    steps:
      - run: npm run test:lab:ux
      - run: node test-lab/scripts/build-profiles.mjs --profiles v1-test,v2-test
`;
  assert.equal(checkWorkflow('ci.yml', late).length, 1);
  const gate = 'node test-lab/scripts/run-suite.mjs --tier 1 --skip-build --release-candidate';
  assert.match(checkWorkflow('release.yml', workflow('v1-test', gate))[0], /run-suite\.mjs needs build profile\(s\) agent, mutants, v1, v2, v2-test/);
  const all = workflow('v1-test', gate).replace(' --profiles v1-test', ' --verify-mutant-guard');
  assert.deepEqual(checkWorkflow('release.yml', all), []);
  assert.deepEqual(checkWorkflow('release.yml', workflow('v1-test', 'node test-lab/scripts/run-suite.mjs --tier 1')), []);
});

test('every workflow in the repository builds the profiles its suites need', () => {
  for (const f of fs.readdirSync('.github/workflows').filter((f) => f.endsWith('.yml'))) {
    assert.deepEqual(checkWorkflow(f, fs.readFileSync(`.github/workflows/${f}`, 'utf8')), [], f);
  }
});

test('a CI step that runs only on main also runs on a manual run of a candidate branch', () => {
  assert.equal(checkMainOnlySteps('ci.yml', workflow('v1-test,v2-test', 'npm run test:lab:ux', "github.ref == 'refs/heads/main'")).length, 1);
  assert.deepEqual(checkMainOnlySteps('ci.yml', fs.readFileSync('.github/workflows/ci.yml', 'utf8')), []);
});
