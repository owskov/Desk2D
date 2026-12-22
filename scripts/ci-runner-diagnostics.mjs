#!/usr/bin/env node
// Explains why jobs in the current workflow run did not succeed, so a missing
// GitHub-hosted runner (capacity) is not mistaken for a real build failure.
//
// Usage inside a workflow job (needs `permissions: actions: read`):
//   node scripts/ci-runner-diagnostics.mjs
// Reads GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN,
// GITHUB_API_URL, GITHUB_SERVER_URL and GITHUB_STEP_SUMMARY. It never fails the
// run itself: it only writes a job summary and annotations.

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const CAPACITY = /not acquired by Runner|capacity constraints/i;
const SUPERSEDED = /higher priority waiting request/i;
const MANUAL = /(run|job) was cancell?ed by/i;
const TIMEOUT = /exceeded the maximum execution time/i;
// The hosted machine went away during the job (GitHub-side), not a Desk2D step.
const RUNNER_LOST = /lost communication with the server|received a shutdown signal/i;

const failedStep = job => (job.steps || []).find(s => s.conclusion === 'failure' || s.conclusion === 'cancelled');

/**
 * Classify one completed job from the Actions jobs API.
 * @param {object} job - an item of `GET /actions/runs/{id}/attempts/{n}/jobs`
 * @param {string[]} messages - check-run annotation messages for that job
 */
export function classify(job, messages = []) {
  const text = messages.join('\n');
  const labels = (job.labels || []).join(', ') || 'unknown label';
  const started = Boolean(job.runner_name) || (job.steps || []).length > 0;
  const step = failedStep(job)?.name;
  if (job.conclusion === 'success' || job.conclusion === 'skipped' || job.conclusion === 'neutral') {
    return { kind: 'ok', job: job.name, labels };
  }
  if (job.conclusion === 'cancelled' && !started) {
    if (SUPERSEDED.test(text)) {
      return { kind: 'superseded', job: job.name, labels,
        detail: 'Cancelled before it started because a newer run for the same branch took its place. No action needed.' };
    }
    if (MANUAL.test(text)) {
      return { kind: 'manual', job: job.name, labels,
        detail: 'Cancelled by a person before it started.' };
    }
    return { kind: 'capacity', job: job.name, labels,
      detail: `GitHub assigned no hosted runner for \`${labels}\`${CAPACITY.test(text) ? ' (GitHub capacity)' : ''}. ` +
        'No Desk2D step ran, so this is not a build or release failure. Re-run only the failed jobs later.' };
  }
  if (RUNNER_LOST.test(text)) {
    return { kind: 'runner-lost', job: job.name, labels,
      detail: `The GitHub runner stopped during the job${step ? ` (step "${step}")` : ''}. This is usually a GitHub problem: ` +
        're-run the failed jobs once, and treat it as a real fault only if it fails the same way again.' };
  }
  if (TIMEOUT.test(text)) {
    return { kind: 'timeout', job: job.name, labels,
      detail: `Started on a runner and ran past its timeout${step ? ` in step "${step}"` : ''}. Treat it as a real fault: inspect the log before re-running.` };
  }
  if (job.conclusion === 'cancelled') {
    const at = step ? ` in step "${step}"` : '';
    if (SUPERSEDED.test(text)) {
      return { kind: 'superseded', job: job.name, labels,
        detail: `Cancelled${at} because a newer run for the same branch took its place. No action needed.` };
    }
    if (MANUAL.test(text)) {
      return { kind: 'manual', job: job.name, labels, detail: `Cancelled by a person${at}.` };
    }
    return { kind: 'cancelled', job: job.name, labels,
      detail: `Started on a runner and was cancelled${at}. This is not a missing runner: inspect the log.` };
  }
  if (!started) {
    return { kind: 'failure', job: job.name, labels,
      detail: 'Failed before any step ran, usually because of an error in the workflow file. Read the job annotations; a re-run alone will not fix it.' };
  }
  return { kind: 'failure', job: job.name, labels,
    detail: `Real failure${step ? ` in step "${step}"` : ''}. Inspect the log; a re-run alone will not fix it.` };
}

const escapeData = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProp = s => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
const TITLES = {
  capacity: 'No GitHub runner (capacity)',
  'runner-lost': 'GitHub runner stopped',
  superseded: 'Superseded by a newer run',
  manual: 'Cancelled by a person',
  timeout: 'Job timed out',
  cancelled: 'Job cancelled after start',
  failure: 'Job failed',
};

/** Build the job summary markdown and workflow-command annotations. */
export function report(results, { runUrl = '', runId = '', attempt = '' } = {}) {
  const issues = results.filter(r => r.kind !== 'ok');
  const real = issues.filter(r => ['failure', 'timeout', 'cancelled'].includes(r.kind));
  const runner = issues.filter(r => r.kind === 'capacity' || r.kind === 'runner-lost');
  const rerun = `\`gh run rerun ${runId} --failed\``;
  let verdict;
  if (!issues.length) verdict = 'All jobs succeeded or were skipped.';
  else if (real.length) verdict = `**Real failure in ${real.length} job(s).** Fix the cause before re-running.` +
    (runner.length ? ` ${runner.length} other job(s) only lacked a GitHub runner: see the table.` : '');
  else if (runner.length) verdict = '**Only GitHub runner problems.** No Desk2D step failed. ' +
    `Re-run the failed jobs later: ${rerun}.`;
  else verdict = 'Cancelled because a newer run took its place or by a person. No Desk2D step failed.';
  const rows = issues.map(r => `| ${r.job} | \`${r.labels}\` | ${TITLES[r.kind]} | ${r.detail.replace(/\|/g, '\\|')} |`);
  const summary = [
    `## Runner diagnostics${attempt ? ` (attempt ${attempt})` : ''}`,
    '',
    verdict,
    '',
    ...(rows.length ? ['| Job | Runner label | Cause | What it means |', '|---|---|---|---|', ...rows, ''] : []),
    ...(runUrl ? [`Run: ${runUrl}`, ''] : []),
  ].join('\n');
  const annotations = issues.map(r => {
    const level = ['failure', 'timeout', 'cancelled'].includes(r.kind) ? 'error'
      : ['capacity', 'runner-lost'].includes(r.kind) ? 'warning' : 'notice';
    return `::${level} title=${escapeProp(`${TITLES[r.kind]}: ${r.job}`)}::${escapeData(r.detail)}`;
  });
  return { summary, annotations, verdict, kinds: issues.map(r => r.kind) };
}

async function api(base, token, path) {
  const res = await fetch(`${base}${path}`, {
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path}`);
  return res.json();
}

async function main() {
  const env = process.env;
  const base = env.GITHUB_API_URL || 'https://api.github.com';
  const repo = env.GITHUB_REPOSITORY;
  const runId = env.GITHUB_RUN_ID;
  const attempt = env.GITHUB_RUN_ATTEMPT || '1';
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || '';
  if (!repo || !runId) throw new Error('GITHUB_REPOSITORY and GITHUB_RUN_ID are required');
  const { jobs = [] } = await api(base, token, `/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
  const results = [];
  for (const job of jobs.filter(j => j.status === 'completed')) {
    let messages = [];
    if (!['success', 'skipped', 'neutral'].includes(job.conclusion)) {
      try {
        messages = (await api(base, token, `/repos/${repo}/check-runs/${job.id}/annotations?per_page=50`)).map(a => a.message || '');
      } catch (e) {
        console.log(`::warning::Could not read annotations for ${escapeData(job.name)}: ${escapeData(e.message)}`);
      }
    }
    results.push(classify(job, messages));
  }
  const runUrl = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${runId}`;
  const out = report(results, { runUrl, runId, attempt });
  for (const line of out.annotations) console.log(line);
  console.log(out.summary);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${out.summary}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    // Diagnostics must never turn a run red on its own.
    console.log(`::warning::Runner diagnostics unavailable: ${escapeData(e.message)}`);
  });
}
