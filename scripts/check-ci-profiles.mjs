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

const TRUTHY_NO_TELEMETRY = /^(?:1|true|yes|on)$/i;

function unquoteYamlScalar(raw) {
  const trimmed = String(raw ?? '').trim().replace(/\s+#.*$/, '').trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parse a workflow into top-level env + jobs with job-level env and each step's name, env, and run script.
 * Zero-dependency parser matching GitHub Actions YAML indentation conventions.
 */
export function parseWorkflowSteps(text) {
  const lines = text.split(/\r?\n/);
  const workflowEnv = {};
  const jobs = [];

  const indentOf = (line) => line.length - line.trimStart().length;

  const parseEnvBlock = (startIdx, parentIndent) => {
    const env = {};
    let i = startIdx;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim() || /^\s*#/.test(line)) { i += 1; continue; }
      const ind = indentOf(line);
      if (ind <= parentIndent) break;
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line);
      if (m) env[m[1]] = unquoteYamlScalar(m[2]);
      i += 1;
    }
    return { env, next: i };
  };

  const parseRunBlock = (firstLineRest, startIdx, runKeyIndent) => {
    const trimmed = firstLineRest.trim();
    if (/^[|>][+-]?$/.test(trimmed)) {
      const out = [];
      let i = startIdx;
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { out.push(''); i += 1; continue; }
        if (indentOf(line) <= runKeyIndent) break;
        out.push(line.trim());
        i += 1;
      }
      return { run: out.join('\n'), next: i };
    }
    return { run: unquoteYamlScalar(trimmed), next: startIdx };
  };

  let i = 0;
  let inJobs = false;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) { i += 1; continue; }
    const ind = indentOf(line);

    if (ind === 0) {
      if (/^env:\s*$/.test(line)) {
        const parsed = parseEnvBlock(i + 1, 0);
        Object.assign(workflowEnv, parsed.env);
        i = parsed.next;
        continue;
      }
      if (/^jobs:\s*$/.test(line)) {
        inJobs = true;
        i += 1;
        continue;
      }
      inJobs = false;
      i += 1;
      continue;
    }

    if (!inJobs) { i += 1; continue; }

    const jobHead = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobHead) {
      const job = { id: jobHead[1], env: {}, steps: [] };
      jobs.push(job);
      i += 1;
      let inSteps = false;
      let currentStep = null;
      let stepListIndent = -1;
      while (i < lines.length) {
        const jLine = lines[i];
        if (!jLine.trim() || /^\s*#/.test(jLine)) { i += 1; continue; }
        const jInd = indentOf(jLine);
        if (jInd <= 2) break;

        if (jInd === 4 && /^ {4}env:\s*$/.test(jLine)) {
          const parsed = parseEnvBlock(i + 1, 4);
          Object.assign(job.env, parsed.env);
          i = parsed.next;
          continue;
        }
        if (jInd === 4 && /^ {4}steps:\s*$/.test(jLine)) {
          inSteps = true;
          i += 1;
          continue;
        }
        if (jInd === 4) {
          inSteps = false;
          currentStep = null;
          i += 1;
          continue;
        }
        if (!inSteps) { i += 1; continue; }

        const stepStart = /^(\s*)-\s*(.*)$/.exec(jLine);
        if (stepStart && (stepListIndent === -1 || stepStart[1].length <= stepListIndent)) {
          stepListIndent = stepStart[1].length;
          currentStep = { name: '', env: {}, run: '', line: i + 1 };
          job.steps.push(currentStep);
          const rest = stepStart[2];
          const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rest);
          if (kv) {
            if (kv[1] === 'name') {
              currentStep.name = unquoteYamlScalar(kv[2]);
              i += 1;
              continue;
            }
            if (kv[1] === 'env' && !kv[2].trim()) {
              const parsed = parseEnvBlock(i + 1, stepListIndent + 2);
              Object.assign(currentStep.env, parsed.env);
              i = parsed.next;
              continue;
            }
            if (kv[1] === 'run') {
              const parsed = parseRunBlock(kv[2], i + 1, stepListIndent + 2);
              currentStep.run = parsed.run;
              i = parsed.next;
              continue;
            }
          }
          i += 1;
          continue;
        }

        if (currentStep && jInd > stepListIndent) {
          const kv = /^(\s*)([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(jLine);
          if (kv && kv[1].length === stepListIndent + 2) {
            if (kv[2] === 'name') {
              currentStep.name = unquoteYamlScalar(kv[3]);
              i += 1;
              continue;
            }
            if (kv[2] === 'env' && !kv[3].trim()) {
              const parsed = parseEnvBlock(i + 1, kv[1].length);
              Object.assign(currentStep.env, parsed.env);
              i = parsed.next;
              continue;
            }
            if (kv[2] === 'run') {
              const parsed = parseRunBlock(kv[3], i + 1, kv[1].length);
              currentStep.run = parsed.run;
              i = parsed.next;
              continue;
            }
          }
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }

  return { env: workflowEnv, jobs };
}

const APP_LAUNCH_PATTERNS = [
  { label: 'Windows launcher (Launch-Desk2D-App.ps1)', re: /\bLaunch-Desk2D-App\.ps1\b/i },
  { label: 'POSIX launcher (launch-desk2d.sh)', re: /\blaunch-desk2d\.sh\b/ },
  { label: 'Windows packaged MCP check (verify-windows-agent.mjs)', re: /\bverify-windows-agent\.mjs\b/ },
  { label: 'Test Lab E2E suite', re: /\btest-lab\/(?:e2e\/[\w.-]+\.mjs|scripts\/run-suite\.mjs)\b/ },
  { label: 'Test Lab npm suite', re: /\bnpm\s+run\s+test:lab:(?!build\b|matrices\b|packs\b|history\b)[\w:-]+/ },
  { label: 'Website privacy/install browser check', re: /\b(?:check-privacy\.mjs|test-install\.mjs|check:privacy|test:install)\b/ },
  { label: 'macOS .app binary launch', re: /Contents\/MacOS\/desk2d\b|\bopen\s+-a\s+[^\n]*Desk2D\.app/i },
  { label: 'Linux Xvfb app launch', re: /\bxvfb-run\b[^\n]*(?:\bdesk2d\b|AppImage|\$APPIMG\b)/i },
  { label: 'Linux AppImage launch', re: /--appimage-extract-and-run\b/ },
  { label: 'Windows Start-Process app launch', re: /\bStart-Process\b[^\n]*(?:desk2d\.exe|\$(?:msi|nsis|store|app|payload)\w*Exe\b|\$payload\b)/i },
  { label: 'Tauri dev launch', re: /\btauri\s+dev\b/ },
];

function findAppLaunchReason(runScript) {
  if (!runScript) return null;
  const code = runScript
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  for (const { label, re } of APP_LAUNCH_PATTERNS) {
    if (re.test(code)) return label;
  }
  return null;
}

function unsetsNoTelemetry(runScript) {
  if (!runScript) return false;
  return /\bunset\s+DESK2D_NO_TELEMETRY\b|\bRemove-Item\s+(?:-LiteralPath\s+)?Env:DESK2D_NO_TELEMETRY\b|\benv\s+[^\n]*-u\s+DESK2D_NO_TELEMETRY\b|\bDESK2D_NO_TELEMETRY=(?:0|false|no|off|''|"")(?:\s|$)/i.test(
    runScript,
  );
}

/**
 * Fails when any workflow step launches the Desk2D desktop app, launcher, or browser E2E suite
 * without `DESK2D_NO_TELEMETRY=1` (via workflow/job/step `env:`), or clears it inside `run:`.
 */
export function checkWorkflowTelemetry(name, text) {
  const parsed = parseWorkflowSteps(text);
  const problems = [];
  for (const job of parsed.jobs) {
    for (let idx = 0; idx < job.steps.length; idx += 1) {
      const step = job.steps[idx];
      const reason = findAppLaunchReason(step.run);
      if (!reason) continue;
      const effectiveEnv = { ...parsed.env, ...job.env, ...step.env };
      const rawVal = effectiveEnv.DESK2D_NO_TELEMETRY;
      const stepLabel = step.name ? `"${step.name}"` : `#${idx + 1}`;
      if (!rawVal || !TRUTHY_NO_TELEMETRY.test(rawVal)) {
        problems.push(
          `${name}:${step.line} job "${job.id}" step ${stepLabel}: launches Desk2D (${reason}) without DESK2D_NO_TELEMETRY=1 in env.`,
        );
      } else if (unsetsNoTelemetry(step.run)) {
        problems.push(
          `${name}:${step.line} job "${job.id}" step ${stepLabel}: clears or disables DESK2D_NO_TELEMETRY while launching Desk2D (${reason}).`,
        );
      }
    }
  }
  return problems;
}

function main() {
  const dir = path.join(REPO_ROOT, '.github', 'workflows');
  const problems = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.yml')).sort()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    problems.push(...checkWorkflow(`.github/workflows/${f}`, text));
    problems.push(...checkWorkflowTelemetry(`.github/workflows/${f}`, text));
  }
  problems.push(...checkMainOnlySteps('.github/workflows/ci.yml', read(REPO_ROOT, '.github/workflows/ci.yml')));
  if (problems.length) {
    problems.forEach((p) => console.error(`[check-ci-profiles] ${p}`));
    process.exit(1);
  }
  console.log('[check-ci-profiles] OK: every Test Lab suite has its build profiles and every app launch sets DESK2D_NO_TELEMETRY=1.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
