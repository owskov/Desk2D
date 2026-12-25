// A plain .mjs/.js file that a Vitest test imports must not start with `#!`: with CRLF line ends (core.autocrlf=true
// on Windows) Vitest cannot read it ("SyntaxError: Invalid or unexpected token"). TypeScript files are not affected
// (esbuild strips the line). Scripts run with `node file.mjs` work without the line.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIP = new Set(['node_modules', '.builds', 'runs', 'corpus', 'dist', 'dist-agent']);

function testFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) testFiles(p, out);
    else if (/\.test\.(m?[jt]s)$/.test(name)) out.push(p);
  }
  return out;
}

describe('files imported by tests have no #! line', () => {
  it('every relative .mjs/.js import of a test starts without #!', () => {
    const bad = [];
    let checked = 0;
    for (const dir of ['src', 'mcp-server', 'test-lab']) {
      for (const test of testFiles(path.join(ROOT, dir))) {
        const text = readFileSync(test, 'utf8');
        const specifiers = new Set();
        for (const m of text.matchAll(/(?:from|import)\s*\(?\s*(?:\/\*[\s\S]*?\*\/\s*)?['"](\.{1,2}\/[^'"]+\.m?js)['"]/g)) {
          specifiers.add(m[1]);
        }
        const varPaths = new Map();
        for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"](\.{1,2}\/[^'"]+\.m?js)['"]/g)) {
          varPaths.set(m[1], m[2]);
        }
        for (const m of text.matchAll(/\bimport\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?([A-Za-z_$][\w$]*)\s*\)/g)) {
          const resolved = varPaths.get(m[1]);
          if (resolved) specifiers.add(resolved);
        }
        for (const spec of specifiers) {
          const target = path.resolve(path.dirname(test), spec);
          if (!existsSync(target)) continue;
          checked++;
          if (readFileSync(target).subarray(0, 2).toString() === '#!') bad.push(`${path.relative(ROOT, target)} (imported by ${path.relative(ROOT, test)})`);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });
});
