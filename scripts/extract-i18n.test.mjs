// node --test scripts/extract-i18n.test.mjs
// Runs the extractor on a small synthetic repository, so the test never touches the real catalogs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = process.env.EXTRACT_I18N_SCRIPT || path.join(path.dirname(fileURLToPath(import.meta.url)), 'extract-i18n.mjs');
const CRLF = '\r\n';
const flat = (pairs) => ['{', pairs.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(`,${CRLF}`), '}', ''].join(CRLF);

// "Manual only" and "manual.dotted" were added by hand and are used nowhere: they must survive.
// "Kept by literal" is used through a variable the extractor cannot follow: it must not even be listed as unused.
const EN = flat([
  ['Alpha', 'Alpha'],
  ['Kept by literal', 'Kept by literal'],
  ['Manual only', 'Manual only'],
  ['Zulu', 'Zulu'],
  ['manual.dotted', 'Added by hand'],
]);
// Deliberately not sorted: the tool must keep the order it finds.
const DA = flat([
  ['Zulu', 'Zulu'],
  ['Alpha', 'Alfa'],
  ['Manual only', 'Kun i hånden'],
  ['Kept by literal', 'Bevaret'],
  ['manual.dotted', 'Lagt ind i hånden'],
]);
const DE = flat([
  ['Alpha', 'Alpha'],
  ['Kept by literal', 'Behalten'],
  ['Manual only', 'Nur von Hand'],
  ['Zulu', 'Zulu'],
  ['manual.dotted', 'Von Hand'],
]);
const APP = `
import { tr, trBi, trUi } from './i18n';
export const a = tr('Alpha');
export const z = tr('Zulu');
export const b = tr('Brand new');
export const h = (lang) => trBi('Hello', 'Hej', lang);
const label = 'Kept by literal';
export const k = (lang) => trUi(label, lang);
`;
const HELP_CONTENT = `
export const HELP_CATEGORY_LABELS = { basics: 'Basics' };
export const HELP_QUICK_TOPICS = ['Start'];
export const HELP_ARTICLES = [{ id: 'a1', title: 'One', summary: 'First', keywords: ['k'], steps: ['s1'], tips: ['t1'] }];
export const HELP_SHORTCUTS = [];
export const HELP_VIDEO_TUTORIALS = [];
`;
const HELP_EN = {
  categoryLabels: { basics: 'Basics' },
  quickTopics: { Start: 'Start' },
  articles: {
    a1: { title: 'One', summary: 'First', keywords: ['k'], steps: ['s1'], tips: ['t1'] },
    'by-hand': { title: 'Kept', summary: 'Added by hand' },
  },
  shortcuts: {},
  videos: {},
};

function makeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-i18n-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, 'utf8');
  };
  write('src/locales/ui/en.json', EN);
  write('src/locales/ui/da.json', DA);
  write('src/locales/ui/de.json', DE);
  write('src/locales/help/en.json', JSON.stringify(HELP_EN, null, 2).replace(/\n/g, CRLF) + CRLF);
  write('src/app.ts', APP);
  write('src/libs/core/helpContent.ts', HELP_CONTENT);
  write('src/libs/core/helpScripting.ts', 'export const SCRIPTING_HELP_ARTICLES = [];\n');
  return root;
}

const run = (root, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' });
const read = (root, rel) => fs.readFileSync(path.join(root, 'src/locales', rel), 'utf8');
const snapshot = (root) => Object.fromEntries(['ui/en.json', 'ui/da.json', 'ui/de.json', 'help/en.json'].map((f) => [f, read(root, f)]));
const insertLine = (text, beforeKey, line) => text.replace(`  ${JSON.stringify(beforeKey)}:`, `${line},${CRLF}  ${JSON.stringify(beforeKey)}:`);

test('1. only what is new in the code is added, in place, and a second run changes nothing', (t) => {
  const root = makeRepo(t);
  const first = run(root);
  assert.equal(first.status, 0, first.stderr);

  // en.json: exactly two new lines next to their alphabetical neighbours; every other byte, CRLF included, as before.
  let expectedEn = insertLine(EN, 'Kept by literal', '  "Brand new": "Brand new"');
  expectedEn = insertLine(expectedEn, 'Kept by literal', '  "Hello": "Hello"');
  assert.equal(read(root, 'ui/en.json'), expectedEn);
  // da.json keeps its own (unsorted) order and only gains the inline Danish of trBi.
  assert.equal(read(root, 'ui/da.json'), insertLine(DA, 'Manual only', '  "Hello": "Hej"'));
  assert.equal(read(root, 'ui/de.json'), DE, 'other languages are never written');

  const after = snapshot(root);
  const second = run(root);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(snapshot(root), after, 'the second run must not change any file');
  assert.match(second.stdout, /No changes/);
});

test('2. keys that look unused are listed but never deleted without --prune', (t) => {
  const root = makeRepo(t);
  const res = run(root);
  assert.equal(res.status, 0, res.stderr);
  const en = JSON.parse(read(root, 'ui/en.json'));
  const da = JSON.parse(read(root, 'ui/da.json'));
  const help = JSON.parse(read(root, 'help/en.json'));
  for (const key of ['Manual only', 'manual.dotted', 'Kept by literal']) {
    assert.ok(key in en, `en.json lost ${key}`);
    assert.ok(key in da, `da.json lost ${key}`);
  }
  assert.ok(help.articles['by-hand'], 'help/en.json lost an article added by hand');
  assert.match(res.stdout, /\? "Manual only"/);
  assert.match(res.stdout, /\? "manual\.dotted"/);
  assert.match(res.stdout, /\? help articles\.by-hand/);
  assert.doesNotMatch(res.stdout, /\? "Kept by literal"/, 'a key still present as a string in src/ is not unused');

  const pruned = run(root, '--prune');
  assert.equal(pruned.status, 0, pruned.stderr);
  for (const file of ['ui/en.json', 'ui/da.json', 'ui/de.json']) {
    const dict = JSON.parse(read(root, file));
    assert.ok(!('Manual only' in dict) && !('manual.dotted' in dict), `--prune keeps ${file} in step with English`);
    assert.ok('Kept by literal' in dict && 'Alpha' in dict, `--prune removed a used key from ${file}`);
  }
  assert.ok(!JSON.parse(read(root, 'help/en.json')).articles['by-hand']);
});

test('3. --check writes nothing and fails only while a normal run would change a file', (t) => {
  const root = makeRepo(t);
  const before = snapshot(root);
  const check = run(root, '--check');
  assert.equal(check.status, 1, 'new keys in the code: --check fails');
  assert.deepEqual(snapshot(root), before, '--check must not write');
  assert.match(check.stdout, /\+ "Brand new"/);

  assert.equal(run(root).status, 0);
  const clean = run(root, '--check');
  assert.equal(clean.status, 0, clean.stdout);
  assert.equal(run(root, '--check', '--prune').status, 1, 'a pending --prune also counts as a change');
});

test('a catalog it cannot keep byte for byte is refused, not rewritten', (t) => {
  const root = makeRepo(t);
  const odd = '{\r\n  "Alpha": "Alpha", "Zulu": "Zulu"\r\n}\r\n';
  fs.writeFileSync(path.join(root, 'src/locales/ui/en.json'), odd);
  const res = run(root);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Nothing was written/);
  assert.equal(read(root, 'ui/en.json'), odd);
});
