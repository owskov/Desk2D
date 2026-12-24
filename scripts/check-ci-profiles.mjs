#!/usr/bin/env node
/**
 * Fails when a workflow job runs a Test Lab suite that needs a build profile the job never builds.
 * beta.37 stopped on GitHub after push because Suite 07 test 7.28 needed `v2-test` and CI built only
 * `v1-test`. This static check reads the workflow files and the suite sources, so the gap shows up in
 * `npm run release:check` within the first minutes of CI instead.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_PROFILES = 'test-lab/scripts/build-profiles.mjs';
const RUN_SUITE = 'test-lab/scripts/run-suite.mjs';

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** Profile names that build-profiles.mjs knows, and the set it builds without `--profiles`. */
export function knownProfiles(root = REPO_ROOT) {
  const src = read(root, BUILD_PROFILES);
  const defs = src.slice(src.indexOf('PROFILE_DEFS'), src.indexOf('};', src.indexOf('PROFILE_DEFS')));
  const names = [...defs.matchAll(/^\s{2}'?([a-z0-9-]+)'?: \{/gm)].map((m) => m[1]);
  const fallback = /function parseRequestedProfiles\(\)[\s\S]*?\n\s*return \[([^\]]*)\];\s*\n\}/.exec(src);
  if (!names.length || !fallback) throw new Error(`${BUILD_PROFILES}: could not read the profile list`);
  return { all: [...names, 'agent'], defaults: strings(fallback[1]) };
}

const strings = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);

/** Profiles a suite file (and the Test Lab modules it imports) reads from test-lab/.builds. */
export function suiteRequirements(entry, { root = REPO_ROOT, profiles = knownProfiles(root).all } = {}) {
  const need = new Set();
  const seen = new Set();
  const known = new Set(profiles);
  const visit = (rel) => {
    if (seen.has(rel) || !rel.startsWith('test-lab/') || rel === BUILD_PROFILES) return;
    seen.add(rel);
    const src = read(root, rel);
    for (const m of src.matchAll(/verifyBuildManifestArtifacts\(\s*\[([^\]]*)\]/g)) strings(m[1]).forEach((p) => need.add(p));
    for (const m of src.matchAll(/['"`/]dist-([a-z0-9-]+)['"`/]/g)) if (known.has(m[1])) need.add(m[1]);
    // run-suite.mjs passes its full profile list as a variable.
    for (const m of src.matchAll(/requiredProfiles = [^;]*;/g)) strings(m[0]).filter((p) => known.has(p)).forEach((p) => need.add(p));
    const dir = path.posix.dirname(rel);
    for (const m of src.matchAll(/(?:from|import\()\s*['"](\.\.?\/[^'"]+\.mjs)['"]/g)) visit(path.posix.join(dir, m[1]));
    // Suite 08 loads every module of a folder: import(new URL(`./08-groups/${f}`, ...)).
    for (const m of src.matchAll(/import\(new URL\(`\.\/([\w-]+)\/\$\{/g)) {
      const sub = path.posix.join(dir, m[1]);
      for (const f of fs.readdirSync(path.join(root, sub)).sort()) if (f.endsWith('.mjs')) visit(`${sub}/${f}`);
    }
  };
  visit(entry);
  return [...need].sort();
}

/** Split a workflow into jobs, each with its `run:` lines in order (no YAML dependency needed). */
export function workflowJobs(text) {
  const jobs = [];
  let inJobs = false;
  let job = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (!inJobs) continue;
    if (/^\S/.test(line)) break;
    const head = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (head) { job = { id: head[1], lines: [] }; jobs.push(job); continue; }
    if (job) job.lines.push(line.replace(/^\s*(?:run:\s*)?/, '').replace(/\s+#.*$/, ''));
  }
  return jobs;
}

/** The suite entry file a shell command starts, if any. */
export function suiteEntry(command, scripts) {
  const npm = /\bnpm run (test:lab:[\w:-]+)/.exec(command);
  if (npm) command = scripts[npm[1]] || '';
  const node = /\bnode (test-lab\/(?:e2e\/[\w.-]+|scripts\/run-suite)\.mjs)/.exec(command);
  return node ? { file: node[1], skipBuild: /--skip-build/.test(command) } : null;
}

/** Returns one message per suite that a job runs before building every profile it needs. */
export function checkWorkflow(name, text, { root = REPO_ROOT } = {}) {
  const { all, defaults } = knownProfiles(root);
  const scripts = JSON.parse(read(root, 'package.json')).scripts;
  const problems = [];
  for (const job of workflowJobs(text)) {
    const built = new Set();
    for (const line of job.lines) {
      if (line.includes(BUILD_PROFILES)) {
        const list = /--profiles\s+([\w,-]+)/.exec(line);
        (list ? list[1].split(',') : defaults).forEach((p) => built.add(p));
      }
      const entry = suiteEntry(line, scripts);
      if (!entry) continue;
      const need = suiteRequirements(entry.file, { root, profiles: all });
      // run-suite.mjs builds its own profiles unless told to skip the build.
      if (entry.file === RUN_SUITE && !entry.skipBuild) { need.forEach((p) => built.add(p)); continue; }
      const missing = need.filter((p) => !built.has(p));
      if (missing.length) {
        problems.push(`${name} job "${job.id}": ${entry.file} needs build profile(s) ${missing.join(', ')}, `
          + `but the job builds only [${[...built].join(', ') || 'none'}] before it. `
          + `Add them to "node ${BUILD_PROFILES} --profiles ...".`);
      }
    }
  }
  return problems;
}

/** Returns one message per `if:` that limits a step to main without also allowing a manual run. */
export function checkMainOnlySteps(name, text) {
  return text.split(/\r?\n/)
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => /^\s*if:.*refs\/heads\/main/.test(line) && !line.includes("github.event_name == 'workflow_dispatch'"))
    .map(({ n }) => `${name}:${n}: this step runs only on main. Allow workflow_dispatch too, so a candidate branch gets it before the tag.`);
}

function main() {
  const dir = path.join(REPO_ROOT, '.github', 'workflows');
  const problems = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.yml')).sort()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    problems.push(...checkWorkflow(`.github/workflows/${f}`, text));
  }
  problems.push(...checkMainOnlySteps('.github/workflows/ci.yml', read(REPO_ROOT, '.github/workflows/ci.yml')));
  if (problems.length) {
    problems.forEach((p) => console.error(`[check-ci-profiles] ${p}`));
    process.exit(1);
  }
  console.log('[check-ci-profiles] OK: every Test Lab suite in the workflows has its build profiles.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
