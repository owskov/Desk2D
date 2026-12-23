#!/usr/bin/env node
/**
 * Automated i18n QA & CAD Terminology Validator for Desk2D (all supported languages).
 *
 * Checks:
 *  1. 100% key parity across all UI locale JSON files (`src/locales/ui/<lang>.json`)
 *     — no missing keys, no empty strings.
 *  2. 100% Help bundle parity across all non-EN Help locale JSON files (`src/locales/help/<lang>.json`)
 *     — all categories, quickTopics, articles (including exact steps/tips lengths), shortcuts, videos.
 *  3. Exact `{placeholder}` parity between English and every translation.
 *  4. Authoritative CAD glossary forbidden-word checks (`src/locales/glossary.json` `forbiddenByLang`).
 *  5. Protected brand/format tokens (`Desk2D`, `desk2d.com`) preserved when present in source.
 *  6. Length guardrails for compact StatusBar badges so UI stays crisp at 1280px.
 *
 * Exit code 0 on pass, 1 on any violation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { findDuplicateKeys } from '../src/libs/core/jsonDuplicateKeys.ts';

const REPO_ROOT = process.cwd();
const LOCALES_DIR = path.join(REPO_ROOT, 'src', 'locales');
const GLOSSARY = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'glossary.json'), 'utf8'));
const LANGS = GLOSSARY.languages.map((l) => l.code);
const LANG_ARG = process.argv.find((a) => a.startsWith('--lang='))?.slice('--lang='.length);
const NON_EN = LANG_ARG ? [LANG_ARG] : LANGS.filter((l) => l !== 'en');

const STRICT = !process.argv.includes('--warn-only');
const errors = [];
const warnings = [];

// A key that two branches add to the same catalog merges without a git conflict; JSON.parse keeps the last one.
for (const kind of ['ui', 'help']) {
  for (const lang of LANGS) {
    const filePath = path.join(LOCALES_DIR, kind, `${lang}.json`);
    if (!fs.existsSync(filePath)) continue;
    for (const d of findDuplicateKeys(fs.readFileSync(filePath, 'utf8'))) {
      errors.push(`[${lang}] Duplicate ${kind} key ${JSON.stringify(d.key)} in ${d.path}`);
    }
  }
}

function extractPlaceholders(str) {
  const matches = str.match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return [...new Set(matches)].sort();
}

const enUi = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'ui', 'en.json'), 'utf8'));
const enUiKeys = Object.keys(enUi);
const LIVE_TEMPLATE_LANGS = ['da', 'tr', 'zh'];

for (const lang of NON_EN) {
  const filePath = path.join(LOCALES_DIR, 'ui', `${lang}.json`);
  if (!fs.existsSync(filePath)) {
    errors.push(`[${lang}] Missing UI locale file: ${filePath}`);
    continue;
  }
  const dict = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const forbidden = (GLOSSARY.forbiddenByLang?.[lang] || []).map((r) => ({
    re: new RegExp(r.pattern, 'i'),
    reason: r.reason,
  }));

  let missingCount = 0;
  let emptyCount = 0;
  let placeholderMismatches = 0;
  let forbiddenHits = 0;

  for (const key of enUiKeys) {
    if (!Object.prototype.hasOwnProperty.call(dict, key)) {
      missingCount++;
      if (missingCount <= 5) errors.push(`[${lang}] Missing UI key: ${JSON.stringify(key)}`);
      continue;
    }
    const val = dict[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      emptyCount++;
      if (emptyCount <= 5) errors.push(`[${lang}] Empty UI value for key: ${JSON.stringify(key)}`);
      continue;
    }
    const enVal = enUi[key];
    const enPh = extractPlaceholders(enVal);
    const trPh = extractPlaceholders(val);
    if (enPh.join(',') !== trPh.join(',')) {
      placeholderMismatches++;
      if (placeholderMismatches <= 10) {
        errors.push(`[${lang}] Placeholder mismatch on ${JSON.stringify(key)}: expected [${enPh.join(', ')}], got [${trPh.join(', ')}]`);
      }
    }
    for (const rule of forbidden) {
      if (rule.re.test(val)) {
        forbiddenHits++;
        if (forbiddenHits <= 10) {
          errors.push(`[${lang}] Forbidden CAD term in ${JSON.stringify(key)} => ${JSON.stringify(val)} (${rule.reason})`);
        }
      }
    }
    if (enVal.includes('Desk2D') && !val.includes('Desk2D')) {
      warnings.push(`[${lang}] Missing brand name 'Desk2D' in ${JSON.stringify(key)}`);
    }
    if (key.startsWith('status.') && key !== 'status.lang' && val.length > 14) {
      warnings.push(`[${lang}] Long statusbar label (${val.length} chars) for ${key}: ${JSON.stringify(val)}`);
    }
  }
  // Danish, Turkish and Simplified Chinese carry extra FILLET/RESTORECORNER/TEXT templates whose key is the English source (#217).
  for (const key of Object.keys(dict)) {
    if (Object.prototype.hasOwnProperty.call(enUi, key)) continue;
    const live = /^(prompt|log|option(?::[A-Z]+)?)::(.+)$/s.exec(key);
    if (!live || !LIVE_TEMPLATE_LANGS.includes(lang)) {
      errors.push(`[${lang}] UI key not in English: ${JSON.stringify(key)}`);
      continue;
    }
    const val = dict[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      errors.push(`[${lang}] Empty UI value for key: ${JSON.stringify(key)}`);
      continue;
    }
    if (extractPlaceholders(live[2]).join(',') !== extractPlaceholders(val).join(',')) {
      errors.push(`[${lang}] Placeholder mismatch on ${JSON.stringify(key)}: got ${JSON.stringify(val)}`);
    }
    for (const rule of forbidden) {
      if (rule.re.test(val)) errors.push(`[${lang}] Forbidden CAD term in ${JSON.stringify(key)} => ${JSON.stringify(val)} (${rule.reason})`);
    }
  }
  if (missingCount > 5) errors.push(`[${lang}] ... and ${missingCount - 5} more missing UI keys (${missingCount} total)`);
  if (emptyCount > 5) errors.push(`[${lang}] ... and ${emptyCount - 5} more empty UI keys`);
  if (placeholderMismatches > 10) errors.push(`[${lang}] ... and ${placeholderMismatches - 10} more placeholder mismatches`);
  if (forbiddenHits > 10) errors.push(`[${lang}] ... and ${forbiddenHits - 10} more forbidden CAD term hits`);
}

// Validate F1 Help bundles
const enHelp = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'help', 'en.json'), 'utf8'));

for (const lang of NON_EN) {
  const filePath = path.join(LOCALES_DIR, 'help', `${lang}.json`);
  if (!fs.existsSync(filePath)) {
    errors.push(`[${lang}] Missing Help locale file: ${filePath}`);
    continue;
  }
  const help = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const forbidden = (GLOSSARY.forbiddenByLang?.[lang] || []).map((r) => ({
    re: new RegExp(r.pattern, 'i'),
    reason: r.reason,
  }));

  for (const cat of Object.keys(enHelp.categoryLabels)) {
    if (!help.categoryLabels?.[cat]?.trim()) errors.push(`[${lang}] Missing Help categoryLabel: ${cat}`);
  }
  for (const topic of Object.keys(enHelp.quickTopics)) {
    if (!help.quickTopics?.[topic]?.trim()) errors.push(`[${lang}] Missing Help quickTopic: ${topic}`);
  }
  let missingArticles = 0;
  for (const [id, art] of Object.entries(enHelp.articles)) {
    const t = help.articles?.[id];
    if (!t || !t.title?.trim() || !t.summary?.trim()) {
      missingArticles++;
      if (missingArticles <= 5) errors.push(`[${lang}] Missing/incomplete Help article: ${id}`);
      continue;
    }
    if (art.steps && (!Array.isArray(t.steps) || t.steps.length !== art.steps.length)) {
      errors.push(`[${lang}] Help article ${id} steps length mismatch: expected ${art.steps.length}, got ${t.steps?.length ?? 0}`);
    }
    if (art.tips && (!Array.isArray(t.tips) || t.tips.length !== art.tips.length)) {
      errors.push(`[${lang}] Help article ${id} tips length mismatch: expected ${art.tips.length}, got ${t.tips?.length ?? 0}`);
    }
    const allText = [t.title, t.summary, ...(t.steps || []), ...(t.tips || [])].join(' ');
    for (const rule of forbidden) {
      if (rule.re.test(allText)) {
        errors.push(`[${lang}] Forbidden CAD term in Help article ${id}: ${rule.reason}`);
      }
    }
  }
  if (missingArticles > 5) errors.push(`[${lang}] ... and ${missingArticles - 5} more missing Help articles`);

  let missingShortcuts = 0;
  for (const keys of Object.keys(enHelp.shortcuts)) {
    if (!help.shortcuts?.[keys]?.action?.trim()) {
      missingShortcuts++;
      if (missingShortcuts <= 5) errors.push(`[${lang}] Missing Help shortcut: ${keys}`);
    }
  }
  if (missingShortcuts > 5) errors.push(`[${lang}] ... and ${missingShortcuts - 5} more missing Help shortcuts`);

  let missingVideos = 0;
  for (const slug of Object.keys(enHelp.videos)) {
    const v = help.videos?.[slug];
    if (!v || !v.title?.trim() || !v.summary?.trim()) {
      missingVideos++;
      if (missingVideos <= 5) errors.push(`[${lang}] Missing Help video: ${slug}`);
    }
  }
  if (missingVideos > 5) errors.push(`[${lang}] ... and ${missingVideos - 5} more missing Help videos`);
}

console.log(`i18n validation across ${LANGS.length} languages (${enUiKeys.length} UI keys, ${Object.keys(enHelp.articles).length} Help articles, ${Object.keys(enHelp.shortcuts).length} shortcuts, ${Object.keys(enHelp.videos).length} videos):`);
console.log(`  Errors:   ${errors.length}`);
console.log(`  Warnings: ${warnings.length}`);
if (errors.length > 0) {
  console.error('\nErrors:');
  for (const e of errors.slice(0, 60)) console.error('  -', e);
  if (errors.length > 60) console.error(`  ... and ${errors.length - 60} more errors`);
}
if (warnings.length > 0 && warnings.length <= 20) {
  console.warn('\nWarnings:');
  for (const w of warnings) console.warn('  -', w);
}
if (errors.length > 0 && STRICT) process.exit(1);
