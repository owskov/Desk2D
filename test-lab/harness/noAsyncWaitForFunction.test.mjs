// Playwright's waitForFunction cannot poll an async function: the Promise it returns counts as true, so the wait
// ends after the first call whatever the Promise holds. The check then reads a file or a Service Worker state that
// is not there yet, and fails only when the PC is busy (superhatch_dxf_group on A25, 26/12). Browser tests use
// waitForPageCondition (harness/browser.mjs) for a condition that needs `await`.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LAB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.builds', 'runs', 'corpus']);

function scripts(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) scripts(p, out);
    else if (/\.m?js$/.test(name) && !/\.test\.m?js$/.test(name)) out.push(p);
  }
  return out;
}

/** Lines where waitForFunction gets an async function as its predicate. */
export function asyncPredicates(text) {
  const hits = [];
  for (const m of text.matchAll(/\.waitForFunction\(\s*async\b/g)) hits.push(text.slice(0, m.index).split('\n').length);
  return hits;
}

describe('waitForFunction never gets an async predicate', () => {
  it('finds the pattern, also across a line break', () => {
    expect(asyncPredicates('await page.waitForFunction(async () => true);')).toEqual([1]);
    expect(asyncPredicates('x\nawait page.waitForFunction(\n  async () => {\n')).toEqual([2]);
    expect(asyncPredicates('await page.waitForFunction(() => true);')).toEqual([]);
  });

  it('no test-lab script waits with an async predicate', () => {
    const bad = [];
    let checked = 0;
    for (const file of scripts(LAB)) {
      checked++;
      for (const line of asyncPredicates(readFileSync(file, 'utf8'))) bad.push(`${path.relative(LAB, file).replace(/\\/g, '/')}:${line}`);
    }
    expect(checked).toBeGreaterThan(50);
    expect(bad, 'use waitForPageCondition from harness/browser.mjs instead').toEqual([]);
  });
});
