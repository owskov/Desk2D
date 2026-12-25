#!/usr/bin/env node
/**
 * Third-party CAD product name scan, shared by `npm test` (productNames.test.mjs) and Suite 01 test 1.3.
 *
 * Desk2D's own user-facing text must not name other CAD products. The scan reads exactly these files:
 *   - the app's code text: src/**\/*.ts and *.tsx (tests excluded)
 *   - every UI and Help locale: src/locales/ui/*.json and src/locales/help/*.json (all 13 languages)
 *   - CHANGELOG.md: only the [Unreleased] section and the section of the version in package.json
 *     (the version being prepared). Older, released sections are history and are never scanned.
 *   - RELEASE_NOTES.md: the release text of that version.
 * Film texts and the website's own pages may name other products under the project rules, so they are not read.
 *
 * Every finding is returned at once with file and line, so one run shows everything to fix.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, '..', '..');

/** The names checked, case-insensitive, as whole words. */
export const PRODUCT_NAME_RE = /\b(AutoCAD|AutoLISP|Express Tools)\b/gi;

/**
 * Parts of code files that may contain a name. Each keeps the line count (the text is blanked, not removed),
 * so the line numbers of the findings stay right.
 */
export const CODE_EXCEPTIONS = [
  {
    file: 'src/libs/core/annotationOps.ts',
    match: /const ENGLISH_WORDS = `[\s\S]*?`;/,
    reason: 'Spell-check word list: the word must not be marked as misspelt. The list is never shown as text.',
  },
  {
    file: 'src/libs/core/appPreferences.ts',
    match: /^  acad: 'AutoCAD',\r?\n  acadlt: 'AutoCAD LT',\r?$/m,
    within: /const KNOWN_HANDLER_NAMES: Record<string, string> = \{[^}]*\};/,
    reason:
      'Windows ProgID labels: they name the program the user already has as file handler. Every other entry in the table is still checked.',
  },
];

/** Code lines that are skipped, with the reason. */
export const CODE_LINE_EXCEPTIONS = [
  { test: (line) => /^\s*(import\s|\/\/|\*|\/\*|\{\/\*)/.test(line), reason: 'Imports and comments are never shown to users.' },
  { test: (line) => /runAutoLisp\(/.test(line), reason: 'Call of the Lisp interpreter by its code name, not text for users.' },
  {
    test: (line) => /AutoCAD Binary DXF/.test(line),
    reason: 'The fixed signature at the start of every binary DXF file: it must be matched exactly to open such files.',
  },
];

const blank = (text) => text.replace(/[^\r\n]/g, '');

function codeLines(rel, content) {
  let text = content;
  for (const ex of CODE_EXCEPTIONS) {
    if (ex.file !== rel) continue;
    text = ex.within
      ? text.replace(ex.within, (block) => block.replace(ex.match, blank))
      : text.replace(ex.match, blank);
  }
  return text
    .split(/\r?\n/)
    .map((line) =>
      CODE_LINE_EXCEPTIONS.some((ex) => ex.test(line)) ? '' : line.replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, ''),
    );
}

function findIn(file, lines, findings) {
  lines.forEach((line, i) => {
    for (const m of line.matchAll(PRODUCT_NAME_RE)) {
      findings.push({ file, line: i + 1, name: m[1], text: line.trim().slice(0, 160) });
    }
  });
}

function walk(dir, keep, list = []) {
  if (!fs.existsSync(dir)) return list;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, keep, list);
    else if (keep(e.name)) list.push(f);
  }
  return list;
}

/**
 * The lines of CHANGELOG.md that are scanned: [Unreleased] and the section of `version`. Lines of every other
 * section are blanked, so line numbers match the file.
 */
export function changelogLinesToScan(content, version) {
  const heads = new Set(['unreleased', String(version ?? '').toLowerCase()]);
  let inScope = false;
  return content.split(/\r?\n/).map((line) => {
    const head = /^## \[([^\]]+)\]/.exec(line);
    if (head) inScope = heads.has(head[1].toLowerCase());
    else if (/^## /.test(line)) inScope = false;
    return inScope ? line : '';
  });
}

/** Returns every finding as { file, line, name, text }, file relative to the repository root with forward slashes. */
export function scanProductNames({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const findings = [];
  const rel = (f) => path.relative(repoRoot, f).replace(/\\/g, '/');
  const read = (f) => fs.readFileSync(f, 'utf8');

  const srcFiles = walk(path.join(repoRoot, 'src'), (n) => /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n));
  for (const f of srcFiles.sort()) findIn(rel(f), codeLines(rel(f), read(f)), findings);

  for (const kind of ['ui', 'help']) {
    const dir = path.join(repoRoot, 'src', 'locales', kind);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : [];
    for (const n of files) findIn(rel(path.join(dir, n)), read(path.join(dir, n)).split(/\r?\n/), findings);
  }

  const changelog = path.join(repoRoot, 'CHANGELOG.md');
  if (fs.existsSync(changelog)) {
    const pkgPath = path.join(repoRoot, 'package.json');
    const version = fs.existsSync(pkgPath) ? JSON.parse(read(pkgPath)).version : undefined;
    findIn('CHANGELOG.md', changelogLinesToScan(read(changelog), version), findings);
  }
  const notes = path.join(repoRoot, 'RELEASE_NOTES.md');
  if (fs.existsSync(notes)) findIn('RELEASE_NOTES.md', read(notes).split(/\r?\n/), findings);

  return findings;
}

/** One line per finding, ready for an assertion message or the console. */
export function formatProductNameFindings(findings) {
  return [
    `${findings.length} third-party CAD product name(s) found. Rephrase the text without the product name:`,
    ...findings.map((f) => `  ${f.file}:${f.line}  "${f.name}"  ${f.text}`),
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const findings = scanProductNames();
  if (findings.length) {
    console.error(formatProductNameFindings(findings));
    process.exitCode = 1;
  } else {
    console.log('No third-party CAD product names in app text, locales, CHANGELOG (Unreleased/current) or RELEASE_NOTES.');
  }
}
