#!/usr/bin/env node
/**
 * Builds Desk2D's lazy-loaded English spell-check dictionary from the pinned
 * upstream 12Dicts `2of4brif.txt` word list (Public Domain by Alan Beale,
 * distributed via `github.com/en-wl/wordlist` tag `rel-2020.12.07`).
 *
 * Output:
 *  - public/dictionaries/en-12dicts-2of4brif.txt  (front-coded sorted lowercase word list)
 *  - public/dictionaries/LICENSE-12DICTS.txt      (verbatim Public Domain notice & provenance)
 *  - src/libs/core/spellDictManifest.ts           (SHA-256, byte length & word count, read by the app)
 *  - src/libs/core/spellDictSource.ts             (upstream source, address & license, never imported by the
 *                                                  app, so the address stays out of the browser bundle)
 *
 * Usage:
 *   node scripts/dictionaries/build-spell-dict.mjs
 *   node scripts/dictionaries/build-spell-dict.mjs --input /path/to/2of4brif.txt
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_DIR = path.join(ROOT, 'public', 'dictionaries');
const OUT_FILE = path.join(OUT_DIR, 'en-12dicts-2of4brif.txt');
const LICENSE_FILE = path.join(OUT_DIR, 'LICENSE-12DICTS.txt');
const MANIFEST_FILE = path.join(ROOT, 'src', 'libs', 'core', 'spellDictManifest.ts');
const SOURCE_FILE = path.join(ROOT, 'src', 'libs', 'core', 'spellDictSource.ts');

const UPSTREAM = {
  name: '12Dicts 2of4brif (International English inflected word list)',
  author: 'Alan Beale (packaged by Kevin Atkinson in en-wl/wordlist)',
  repository: 'https://github.com/en-wl/wordlist',
  tag: 'rel-2020.12.07',
  commit: '5ef55f9c42730ebe4394a78b77855468a6f15dd2',
  url: 'https://raw.githubusercontent.com/en-wl/wordlist/5ef55f9c42730ebe4394a78b77855468a6f15dd2/alt12dicts/2of4brif.txt',
  readmeUrl: 'https://raw.githubusercontent.com/en-wl/wordlist/5ef55f9c42730ebe4394a78b77855468a6f15dd2/alt12dicts/README-orig',
  license: 'Public Domain',
};

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function frontCode(words) {
  const sorted = [...words].sort();
  let prev = '';
  const lines = [];
  for (const w of sorted) {
    let prefix = 0;
    const max = Math.min(prev.length, w.length, 35);
    while (prefix < max && prev.charCodeAt(prefix) === w.charCodeAt(prefix)) prefix++;
    lines.push(prefix.toString(36) + w.slice(prefix));
    prev = w;
  }
  return `${lines.join('\n')}\n`;
}

function decodeFrontCode(text) {
  const words = [];
  let prev = '';
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine) continue;
    const prefix = parseInt(rawLine[0], 36);
    const word = prev.slice(0, prefix) + rawLine.slice(1);
    words.push(word);
    prev = word;
  }
  return words;
}

const inputArgIdx = process.argv.indexOf('--input');
const inputPath = inputArgIdx >= 0 ? process.argv[inputArgIdx + 1] : null;

let rawBuf;
if (inputPath) {
  rawBuf = fs.readFileSync(path.resolve(inputPath));
} else {
  const res = await fetch(UPSTREAM.url);
  if (!res.ok) throw new Error(`Failed to download ${UPSTREAM.url}: HTTP ${res.status}`);
  rawBuf = Buffer.from(await res.arrayBuffer());
}

const sourceSha256 = sha256(rawBuf);
const rawText = rawBuf.toString('utf8');
const wordSet = new Set();
for (const rawLine of rawText.split(/\r?\n/)) {
  // Strip 12Dicts marker suffixes (!, #, %, &, =, +, ^, ~, :, -)
  const cleaned = rawLine.replace(/[!#%&=+^~:-]+$/, '').trim().toLowerCase();
  if (/^[a-z]{2,}$/.test(cleaned)) {
    wordSet.add(cleaned);
  }
}

const encoded = frontCode(wordSet);
const decodedCheck = decodeFrontCode(encoded);
if (decodedCheck.length !== wordSet.size) {
  throw new Error(`Round-trip decode mismatch: expected ${wordSet.size}, got ${decodedCheck.length}`);
}

const encodedBuf = Buffer.from(encoded, 'utf8');
const outSha256 = sha256(encodedBuf);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_FILE, encodedBuf);

const licenseNotice = `Desk2D English Spell-Check Dictionary — Provenance & License Notice
===================================================================

File: en-12dicts-2of4brif.txt (front-coded sorted lowercase word list)
Words: ${wordSet.size}
Source: ${UPSTREAM.name}
Upstream URL: ${UPSTREAM.url}
Upstream Tag / Commit: ${UPSTREAM.tag} (${UPSTREAM.commit})
Upstream SHA-256: ${sourceSha256}
License: Public Domain (compatible with GNU GPL v3.0 or later)

Verbatim Public Domain statement from upstream alt12dicts/README-orig
(${UPSTREAM.readmeUrl}):

  The 12dicts lists were compiled by Alan Beale. I explicitly release them to the
  public domain, but request acknowledgment of their use. (Actually, the
  dependency of the 2of12inf list and the 2+2+3 lists on AGID prevents their
  release into the public domain. However, I do not impose any additional
  requirements on their use beyond those imposed by AGID and its sources, as
  described in agid.txt.)

  - Alan Beale -

Note: 2of4brif.txt is an independent international (British/American) inflected
list compiled by Alan Beale without AGID dependency, and is explicitly in the
Public Domain. Packaged by Kevin Atkinson in github.com/en-wl/wordlist.
`;
fs.writeFileSync(LICENSE_FILE, licenseNotice, 'utf8');

const manifest = {
  file: 'dictionaries/en-12dicts-2of4brif.txt',
  format: 'front-coded-base36-v1',
  language: 'en',
  wordCount: wordSet.size,
  bytes: encodedBuf.byteLength,
  sha256: outSha256,
};

const source = {
  name: UPSTREAM.name,
  author: UPSTREAM.author,
  url: UPSTREAM.url,
  tag: UPSTREAM.tag,
  commit: UPSTREAM.commit,
  sha256: sourceSha256,
  license: UPSTREAM.license,
};

fs.writeFileSync(
  MANIFEST_FILE,
  `// Generated by scripts/dictionaries/build-spell-dict.mjs. Do not edit by hand.\n// Source and license: spellDictSource.ts and public/dictionaries/LICENSE-12DICTS.txt.\nexport const SPELL_DICT_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const;\n`,
  'utf8',
);

fs.writeFileSync(
  SOURCE_FILE,
  `// Generated by scripts/dictionaries/build-spell-dict.mjs. Do not edit by hand.\n// Where the word list comes from and its license. The app never fetches this address, and no app code\n// imports this file, so the address stays out of the browser bundle (website privacy audit).\nexport const SPELL_DICT_SOURCE = ${JSON.stringify(source, null, 2)} as const;\n`,
  'utf8',
);

console.log(`Built ${path.relative(ROOT, OUT_FILE)}: ${wordSet.size} words, ${encodedBuf.byteLength} bytes, sha256=${outSha256}`);
console.log(`Upstream 2of4brif.txt sha256=${sourceSha256}`);
