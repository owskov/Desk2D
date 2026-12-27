import { describe, expect, it } from 'vitest';
import enUi from '../../locales/ui/en.json';
import daUi from '../../locales/ui/da.json';
import deUi from '../../locales/ui/de.json';
import esUi from '../../locales/ui/es.json';
import frUi from '../../locales/ui/fr.json';
import itUi from '../../locales/ui/it.json';
import nlUi from '../../locales/ui/nl.json';
import noUi from '../../locales/ui/no.json';
import plUi from '../../locales/ui/pl.json';
import ptUi from '../../locales/ui/pt.json';
import svUi from '../../locales/ui/sv.json';
import trUi from '../../locales/ui/tr.json';
import zhUi from '../../locales/ui/zh.json';
import {
  addCustomSpellWord,
  applySpellWordReplacement,
  createBlankDocument,
  loadCustomSpellDictionary,
  loadEnglishSpellDictionary,
  makeBaseProps,
  setEnglishSpellDictionaryForTest,
  SPELL_DICT_MANIFEST,
  spellCheckDocument,
  spellCheckDocumentReport,
} from './index';
import {
  FACIT_COMMON_TECHNICAL_WORDS,
  FACIT_DOMAIN_EXCLUSIONS,
  FACIT_ENGLISH_TYPOS,
} from './spellFacit';
import { cpuNow } from '../../test-support/cpuTime';

const ALL_LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const;
const LOCALE_DICTS: Record<(typeof ALL_LANGS)[number], Record<string, string>> = {
  en: enUi,
  da: daUi,
  de: deUi,
  es: esUi,
  fr: frUi,
  it: itUi,
  nl: nlUi,
  no: noUi,
  pl: plUi,
  pt: ptUi,
  sv: svUi,
  tr: trUi,
  zh: zhUi,
};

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
      const dict = LOCALE_DICTS[lang];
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
    if (notTop1.length) console.log(`[FACIT NOT TOP1] ${notTop1.join(' | ')}`);
    if (badSuggestions.length) console.log(`[FACIT BAD SUGG SAMPLE] ${badSuggestions.slice(0, 10).join(' | ')}`);
    expect(missed).toEqual([]);
    expect(badSuggestions).toEqual([]);
    expect(notTop1).toEqual([]);
  });

  it('never flags CAD terms, command names, materials, measurements, part numbers or abbreviations', () => {
    const doc = docWithText(FACIT_DOMAIN_EXCLUSIONS.join(' '));
    const flagged = spellCheckDocument(doc).map((i) => i.word);
    console.log(`[FACIT DOMAIN] accepted=${FACIT_DOMAIN_EXCLUSIONS.length - flagged.length}/${FACIT_DOMAIN_EXCLUSIONS.length} falsePositives=${flagged.length} sample=${flagged.slice(0, 20).join(',')}`);
    expect(flagged).toEqual([]);
  });
});

describe('SPELL language detection, CAD entity types, locked layers & scale (D)', () => {
  it('skips non-English drawing notes instead of flagging them as spelling errors', () => {
    const foreignSamples: Array<[string, string]> = [
      ['sv', 'Alla skarpa kanter ska gradas enligt ritning före ytbehandling'],
      ['nl', 'Alle scherpe randen ontbramen volgens tekening voor de poedercoating'],
      ['de', 'Alle scharfen Kanten nach Zeichnung entgraten und Oberfläche prüfen'],
      ['fr', 'Ébavurer toutes les arêtes vives selon le dessin avant finition'],
      ['es', 'Desbarbar todas las aristas vivas según el plano salvo indicación contraria'],
      ['it', 'Sbavare tutti gli spigoli vivi secondo il disegno salvo diversa indicazione'],
      ['pl', 'Gratować wszystkie ostre krawędzie według rysunku przed malowaniem'],
      ['da', 'Alle skarpe kanter skal afgrates ifølge tegning før levering'],
      ['tr', 'Tüm keskin kenarları çizime göre çapak alın ve yüzeyi temizleyin'],
      ['zh', '所有锐边倒角去毛刺按图纸加工'],
    ];

    for (const [lang, sample] of foreignSamples) {
      const report = spellCheckDocumentReport(docWithText(sample));
      expect(report.issues, `Non-English (${lang}) must not produce typo cards`).toEqual([]);
      expect(report.skippedNonEnglishCount, `Non-English (${lang}) must be counted as skipped`).toBe(1);
      expect(report.checkedTextCount, `Non-English (${lang}) checkedTextCount`).toBe(0);
    }
  });

  it('checks English notes while skipping a foreign note on the same drawing, and still checks heavily misspelled English', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 0 }, text: 'Weldding accordng to drawng specfication', height: 3.5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 10 }, text: 'Main powder brushed finish history', height: 3.5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 20 }, text: 'Alla skarpa kanter ska gradas enligt ritning', height: 3.5, rotation: 0, align: 'left' },
    );
    const report = spellCheckDocumentReport(doc);
    expect(report.skippedNonEnglishCount).toBe(1);
    expect(report.checkedTextCount).toBe(2);
    expect(report.issues.map((i) => i.word)).toEqual(['Weldding', 'accordng', 'drawng', 'specfication']);
  });

  it('checks and replaces inside formatted MTEXT, block attributes, and dimension overrides while skipping tables', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      {
        ...makeBaseProps(doc),
        id: 'mt1',
        type: 'mtext',
        position: { x: 0, y: 0 },
        text: '{\\fArial;ALL \\H2.5x;WELDDING\\PACCORDING TO {\\C1;MAIN} %%c25mm %<\\AcVar Filename>%}',
        height: 3.5,
        width: 100,
        rotation: 0,
        lineSpacing: 1.2,
      },
      {
        ...makeBaseProps(doc),
        id: 'ins1',
        type: 'insert',
        blockName: 'TITLE',
        position: { x: 0, y: 20 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        attributes: { NOTE: 'BRUSHED POWEDER FINISH', PART: 'PN-4021A' },
      },
      {
        ...makeBaseProps(doc),
        id: 'dim1',
        type: 'dimension',
        dimType: 'linear',
        p1: { x: 0, y: 0 },
        p2: { x: 100, y: 0 },
        textPos: { x: 50, y: -10 },
        textOverride: '<> MM ACCORDNG TO NOTE',
        inspection: { label: 'INSPECION', rate: '100%', shape: 'round' },
      },
      {
        ...makeBaseProps(doc),
        id: 'tbl1',
        type: 'table',
        position: { x: 0, y: 50 },
        rows: 2,
        cols: 2,
        colWidths: [40, 40],
        rowHeights: [10, 10],
        cells: [['PART', 'DESC'], ['ZZPARTTOKEN', 'WELDDING']],
        textHeight: 3,
      },
    );

    const issues = spellCheckDocument(doc);
    expect(issues.map((i) => `${i.entityId}:${i.word}`)).toEqual([
      'mt1:WELDDING',
      'ins1:POWEDER',
      'dim1:ACCORDNG',
      'dim1:INSPECION',
    ]);

    // Replacing inside formatted MTEXT preserves every formatting code and field
    const mtRes = applySpellWordReplacement(doc, issues.filter((i) => i.entityId === 'mt1'), 'WELDING');
    expect(mtRes.changedIds).toEqual(['mt1']);
    const mtAfter = mtRes.doc.entities.find((e) => e.id === 'mt1');
    expect(mtAfter?.type === 'mtext' && mtAfter.text).toBe(
      '{\\fArial;ALL \\H2.5x;WELDING\\PACCORDING TO {\\C1;MAIN} %%c25mm %<\\AcVar Filename>%}',
    );

    // Replacing inside block attribute preserves sibling part number attribute
    const insRes = applySpellWordReplacement(mtRes.doc, issues.filter((i) => i.entityId === 'ins1'), 'POWDER');
    const insAfter = insRes.doc.entities.find((e) => e.id === 'ins1');
    expect(insAfter?.type === 'insert' && insAfter.attributes).toEqual({
      NOTE: 'BRUSHED POWDER FINISH',
      PART: 'PN-4021A',
    });

    // Replacing inside dimension override & inspection label leaves zero remaining issues
    const dim1Res = applySpellWordReplacement(insRes.doc, issues.filter((i) => i.word === 'ACCORDNG'), 'ACCORDING');
    const dim2Res = applySpellWordReplacement(dim1Res.doc, issues.filter((i) => i.word === 'INSPECION'), 'INSPECTION');
    expect(spellCheckDocument(dim2Res.doc)).toEqual([]);
  });

  it('refuses editing objects on locked layers and edits only unlocked occurrences when mixed', () => {
    const doc = createBlankDocument();
    doc.layers.push({
      name: 'LOCKED_NOTES',
      color: '#ffffff',
      visible: true,
      frozen: false,
      locked: true,
      printable: true,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
    });
    doc.entities.push(
      { ...makeBaseProps(doc), id: 't_lock', layer: 'LOCKED_NOTES', type: 'text', position: { x: 0, y: 0 }, text: 'WELDDING NOTE', height: 3.5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), id: 't_open', layer: '0', type: 'text', position: { x: 0, y: 10 }, text: 'WELDDING DETAIL', height: 3.5, rotation: 0, align: 'left' },
    );

    const report = spellCheckDocumentReport(doc);
    expect(report.lockedIssueCount).toBe(1);
    expect(report.issues.find((i) => i.entityId === 't_lock')?.locked).toBe(true);
    expect(report.issues.find((i) => i.entityId === 't_open')?.locked).toBeUndefined();

    // Locked-only replacement changes nothing
    const lockOnly = applySpellWordReplacement(doc, report.issues.filter((i) => i.entityId === 't_lock'), 'WELDING');
    expect(lockOnly.changedIds).toEqual([]);
    expect(lockOnly.skippedLockedIds).toEqual(['t_lock']);
    expect(lockOnly.lockedLayers).toEqual(['LOCKED_NOTES']);
    expect(lockOnly.doc).toBe(doc);

    // Mixed replacement edits only the unlocked entity and skips the locked one
    const mixed = applySpellWordReplacement(doc, report.issues, 'WELDING');
    expect(mixed.changedIds).toEqual(['t_open']);
    expect(mixed.skippedLockedIds).toEqual(['t_lock']);
    expect((mixed.doc.entities.find((e) => e.id === 't_open') as { text: string }).text).toBe('WELDING DETAIL');
    expect((mixed.doc.entities.find((e) => e.id === 't_lock') as { text: string }).text).toBe('WELDDING NOTE');
  });

  it('remembers ignored and custom dictionary words across checks', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    addCustomSpellWord('ACMEFLANGE', storage);
    const doc = docWithText('ACMEFLANGE TEMPWORD WELDDING');
    expect(spellCheckDocument(doc, loadCustomSpellDictionary(storage)).map((i) => i.word)).toEqual(['TEMPWORD', 'WELDDING']);
    expect(spellCheckDocument(doc, [...loadCustomSpellDictionary(storage), 'TEMPWORD']).map((i) => i.word)).toEqual(['WELDDING']);
  });

  it('checks a drawing with 2,000 text entities accurately and quickly', () => {
    const doc = createBlankDocument();
    for (let i = 0; i < 2000; i++) {
      const text = i % 250 === 0
        ? `NOTE ${i}: WELDDING ACCORDNG TO MAIN DRAWING PN-${1000 + i}`
        : `NOTE ${i}: BRUSHED POWDER COATED FINISH ACCORDING TO HISTORY PN-${1000 + i} M8x20`;
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `t_${i}`,
        type: 'text',
        position: { x: (i % 50) * 100, y: Math.floor(i / 50) * 20 },
        text,
        height: 3.5,
        rotation: 0,
        align: 'left',
      });
    }
    const t0 = cpuNow();
    const report = spellCheckDocumentReport(doc);
    const elapsedMs = cpuNow() - t0;
    expect(report.checkedTextCount).toBe(2000);
    expect(report.skippedNonEnglishCount).toBe(0);
    // 8 entities (0, 250, 500, ..., 1750) * 2 typos each = 16 issues
    expect(report.issues).toHaveLength(16);
    expect(new Set(report.issues.map((i) => i.word))).toEqual(new Set(['WELDDING', 'ACCORDNG']));
    expect(elapsedMs).toBeLessThan(2000);
    console.log(`[2000 TEXTS] checked=${report.checkedTextCount} issues=${report.issues.length} elapsed=${elapsedMs.toFixed(1)}ms`);
  });
});

describe('SPELL suggestion relevance & user custom fix non-reflagging (E)', () => {
  it('ranks the intended fix #1 for K6 and common workshop typos without distance-2 noise', () => {
    const cases: Array<[string, string]> = [
      ['Weldding', 'Welding'],
      ['accordng', 'according'],
      ['brusheed', 'brushed'],
      ['poweder', 'powder'],
      ['histroy', 'history'],
      ['egdes', 'edges'],
      ['mountng', 'mounting'],
      ['dimensons', 'dimensions'],
      ['temprature', 'temperature'],
      ['instalation', 'installation'],
      ['specfication', 'specification'],
      ['paintng', 'painting'],
      ['grindding', 'grinding'],
    ];
    for (const [typo, want] of cases) {
      const iss = spellCheckDocument(docWithText(`NOTE ${typo} REQUIRED`)).find(
        (i) => i.word.toLowerCase() === typo.toLowerCase(),
      );
      expect(iss, `Expected ${typo} to be flagged`).toBeDefined();
      expect(iss!.suggestions[0], `Top suggestion for ${typo}`).toBe(want);
      // Distance-1 typos must not be padded with unrelated distance-2 noise
      expect(iss!.suggestions.length, `Suggestions for ${typo}: [${iss!.suggestions.join(', ')}]`).toBeLessThanOrEqual(4);
    }
    // Specifically verify Weldding suggests Welding #1 and is not padded with unrelated distance-2 words
    const weldIss = spellCheckDocument(docWithText('Weldding note'))[0];
    expect(weldIss.suggestions[0]).toBe('Welding');
    expect(weldIss.suggestions.length).toBeLessThanOrEqual(2);
    expect(weldIss.suggestions).not.toContain('Wadding');
    expect(weldIss.suggestions).not.toContain('Wedging');
  });

  it('returns no bogus suggestions for gibberish / random part tokens', () => {
    const doc = docWithText('PART QXZZZV AND XZFLANGEBLK');
    const issues = spellCheckDocument(doc);
    for (const iss of issues) {
      expect(iss.suggestions, `Unexpected bogus suggestions for ${iss.word}`).toEqual([]);
    }
  });

  it('never re-flags a word the user corrected to a valid English word, phrase, or CAD code, while still flagging typos', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      { ...makeBaseProps(doc), id: 'e1', type: 'text', position: { x: 0, y: 0 }, text: 'Weldding accordng to spec', height: 3.5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), id: 'e2', type: 'text', position: { x: 0, y: 10 }, text: 'MOUNTNG POWEDER', height: 3.5, rotation: 0, align: 'left' },
    );

    // 1. User manually types "according" for "accordng" (exact K6 bug!)
    let issues = spellCheckDocument(doc);
    let next = applySpellWordReplacement(doc, issues.filter((i) => i.word === 'accordng'), '  according  ').doc;
    issues = spellCheckDocument(next);
    expect(issues.some((i) => i.word.toLowerCase() === 'according')).toBe(false);
    expect(issues.some((i) => i.word === 'Weldding')).toBe(true);

    // 2. User manually replaces "Weldding" with multi-word "TIG welding"
    next = applySpellWordReplacement(next, issues.filter((i) => i.word === 'Weldding'), 'TIG welding').doc;
    issues = spellCheckDocument(next);
    expect(issues.some((i) => i.entityId === 'e1')).toBe(false);

    // 3. User replaces "MOUNTNG" with a measurement/code "M8x20" and "POWEDER" with "powder-coated"
    next = applySpellWordReplacement(next, issues.filter((i) => i.word === 'MOUNTNG'), 'M8x20').doc;
    issues = spellCheckDocument(next);
    next = applySpellWordReplacement(next, issues.filter((i) => i.word === 'POWEDER'), 'powder-coated').doc;
    expect(spellCheckDocument(next)).toEqual([]);

    // 4. If the user types another typo instead of a real word, it IS still flagged
    const badFix = applySpellWordReplacement(doc, spellCheckDocument(doc).filter((i) => i.word === 'accordng'), 'accordngg').doc;
    expect(spellCheckDocument(badFix).some((i) => i.word === 'accordngg')).toBe(true);

    // 5. Replacing a grouped all-caps suggestion ("EDGES") preserves mixed-case occurrences ("EGDES" -> "EDGES", "egdes" -> "edges")
    const caseDoc = createBlankDocument();
    caseDoc.entities.push(
      { ...makeBaseProps(caseDoc), id: 'c1', type: 'text', position: { x: 0, y: 0 }, text: 'EGDES', height: 3.5, rotation: 0, align: 'left' },
      { ...makeBaseProps(caseDoc), id: 'c2', type: 'text', position: { x: 0, y: 10 }, text: 'egdes', height: 3.5, rotation: 0, align: 'left' },
    );
    const caseFixed = applySpellWordReplacement(caseDoc, spellCheckDocument(caseDoc), 'EDGES').doc;
    expect(caseFixed.entities.map((e) => (e as { text: string }).text)).toEqual(['EDGES', 'edges']);
  });

  it('loads the 60,388-word Public Domain dictionary lazily and verifies its manifest', async () => {
    setEnglishSpellDictionaryForTest(null, { disableNodeAutoLoad: true });
    try {
      const loaded = await loadEnglishSpellDictionary();
      expect(loaded).not.toBeNull();
      expect(loaded!.wordCount).toBe(SPELL_DICT_MANIFEST.wordCount);
      expect(loaded!.wordCount).toBeGreaterThanOrEqual(60000);
      expect(loaded!.words.has('according')).toBe(true);
      expect(loaded!.words.has('brushed')).toBe(true);
      expect(loaded!.words.has('powder')).toBe(true);
      expect(loaded!.words.has('weldding')).toBe(false);
    } finally {
      setEnglishSpellDictionaryForTest(null);
    }
  });
});
