import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, spellCheckDocument } from './index';
import {
  FACIT_COMMON_TECHNICAL_WORDS,
  FACIT_DOMAIN_EXCLUSIONS,
  FACIT_ENGLISH_TYPOS,
} from './spellFacit';

const LOCALES_DIR = path.resolve(process.cwd(), 'src/locales/ui');
const ALL_LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const;

describe('SPELL Fix button translations across all 13 UI locales (A)', () => {
  const expectedFix: Record<(typeof ALL_LANGS)[number], string> = {
    en: 'Fix',
    da: 'Ret',
    de: 'Korrigieren',
    es: 'Corregir',
    fr: 'Corriger',
    it: 'Correggi',
    nl: 'Corrigeren',
    no: 'Rett',
    pl: 'Popraw',
    pt: 'Corrigir',
    sv: 'Rätta',
    tr: 'Düzelt',
    zh: '更正',
  };

  const lockTranslations = new Set([
    'Lås',
    'Lås fast',
    'Vastzetten',
    'Fixieren',
    'Fijar',
    'Fissa',
    'Ustal',
    'Sabitle',
    '固定',
  ]);

  it('translates "Fix" as "correct/repair" rather than "lock/pin" in every locale', () => {
    for (const lang of ALL_LANGS) {
      const dict = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`), 'utf8')) as Record<string, string>;
      expect(dict['Fix'], `${lang}.json "Fix" must not mean lock/pin`).not.toBeUndefined();
      expect(lockTranslations.has(dict['Fix']), `${lang}.json "Fix" = "${dict['Fix']}" means lock/pin`).toBe(false);
      expect(dict['Fix'], `${lang}.json "Fix"`).toBe(expectedFix[lang]);
    }
  });
});

function docWithText(text: string) {
  const doc = createBlankDocument();
  doc.entities.push({
    ...makeBaseProps(doc),
    type: 'text',
    position: { x: 0, y: 0 },
    text,
    height: 3.5,
    rotation: 0,
    align: 'left',
  });
  return doc;
}

describe('SPELL facit accuracy benchmark (B/C/D/E)', () => {
  it('facit contains >= 300 unique common words and >= 100 unique typos', () => {
    const uniqueCommon = new Set(FACIT_COMMON_TECHNICAL_WORDS.map((w) => w.toLowerCase()));
    const uniqueTypos = new Set(FACIT_ENGLISH_TYPOS.map((t) => t.typo.toLowerCase()));
    expect(uniqueCommon.size).toBeGreaterThanOrEqual(300);
    expect(uniqueTypos.size).toBeGreaterThanOrEqual(100);
    expect(uniqueCommon.size).toBe(FACIT_COMMON_TECHNICAL_WORDS.length);
    expect(uniqueTypos.size).toBe(FACIT_ENGLISH_TYPOS.length);
  });

  it('accepts all 320+ common English words from technical notes with 0 false positives', () => {
    const doc = docWithText(FACIT_COMMON_TECHNICAL_WORDS.join(' '));
    const flagged = spellCheckDocument(doc).map((i) => i.word);
    const accepted = FACIT_COMMON_TECHNICAL_WORDS.length - flagged.length;
    console.log(`[FACIT COMMON] accepted=${accepted}/${FACIT_COMMON_TECHNICAL_WORDS.length} falsePositives=${flagged.length} sample=${flagged.slice(0, 15).join(',')}`);
    expect(flagged).toEqual([]);
  });

  it('catches all 110 typical English typos and suggests the right correction', () => {
    const missed: string[] = [];
    const badSuggestions: string[] = [];
    const notTop1: string[] = [];
    for (const tc of FACIT_ENGLISH_TYPOS) {
      const doc = docWithText(`NOTE ${tc.typo} REQUIRED`);
      const issue = spellCheckDocument(doc).find((i) => i.word.toLowerCase() === tc.typo.toLowerCase());
      if (!issue) {
        missed.push(tc.typo);
        continue;
      }
      const lowerSugg = issue.suggestions.map((s) => s.toLowerCase());
      const expLower = tc.expected.map((e) => e.toLowerCase());
      if (!expLower.some((e) => lowerSugg.includes(e))) {
        badSuggestions.push(`${tc.typo}->[${issue.suggestions.join(',')}] (want ${tc.expected.join('/')})`);
      } else if (!expLower.includes(lowerSugg[0])) {
        notTop1.push(`${tc.typo}->#1:${issue.suggestions[0]} (want ${tc.expected.join('/')})`);
      }
    }
    const caught = FACIT_ENGLISH_TYPOS.length - missed.length;
    const rightSugg = caught - badSuggestions.length;
    const top1 = rightSugg - notTop1.length;
    console.log(`[FACIT TYPOS] caught=${caught}/${FACIT_ENGLISH_TYPOS.length} missed=${missed.length} (${missed.join(',')}) rightSugg=${rightSugg}/${caught} top1=${top1}/${caught} badSuggCount=${badSuggestions.length}`);
    if (badSuggestions.length) console.log(`[FACIT BAD SUGG SAMPLE] ${badSuggestions.slice(0, 10).join(' | ')}`);
    expect(missed).toEqual([]);
    expect(badSuggestions).toEqual([]);
  });

  it('never flags CAD terms, command names, materials, measurements, part numbers or abbreviations', () => {
    const doc = docWithText(FACIT_DOMAIN_EXCLUSIONS.join(' '));
    const flagged = spellCheckDocument(doc).map((i) => i.word);
    console.log(`[FACIT DOMAIN] accepted=${FACIT_DOMAIN_EXCLUSIONS.length - flagged.length}/${FACIT_DOMAIN_EXCLUSIONS.length} falsePositives=${flagged.length} sample=${flagged.slice(0, 20).join(',')}`);
    expect(flagged).toEqual([]);
  });
});
