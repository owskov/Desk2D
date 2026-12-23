import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, purgeDocument } from '@core/index';
import { commandHistoryLine, purgeRemovedText } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import { startCommand } from '../engine/commandRunner';
import { camScopeCountText, camScopeOutlinesText, camSelectedDrillPointsText } from './camStudioText';

// The last CAM Studio and PURGE texts that wrote a count with a plural marker ("Selection (1 outline(s))",
// "1 part outline(s)", "1 Teilekontur(en)", "drill point(s) — they", "ubrugt(e) lag og 1 blok(ke)"). 1 has its own catalog key and every
// other count the plural key, in all 13 UI languages.
const LANGS = SUPPORTED_APP_LANGUAGES as readonly AppLanguage[];
beforeAll(async () => {
  await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
});

const PLURAL_MARKER = /\((?:s|e|en|n|r|er|ke|i|es|x|ów|y|a|r)\)|\w\/(?:i|e|s|en|er|lagen|Blöcke)\b|laag\/lagen|Block\/Blöcke/u;

function purgeLog(layers: number, blocks: number) {
  const doc = purgeDocument(createBlankDocument('Purge')).doc;
  for (let i = 0; i < layers; i++) {
    doc.layers.push({ name: `UNUSED_${i}`, color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  }
  for (let i = 0; i < blocks; i++) doc.blocks[`BLK_${i}`] = { name: `BLK_${i}`, basePoint: { x: 0, y: 0 }, entities: [] };
  const res = startCommand('PURGE', doc, new Set());
  return { log: res.logs![0], summary: res.outcome!.summary };
}

/** [name, text for 1, text for 2]. */
const pairs = (lang: AppLanguage): [string, string, string][] => [
  ['scope selection', camScopeOutlinesText(1, lang), camScopeOutlinesText(2, lang)],
  ['scope parts', camScopeCountText(1, 0, lang), camScopeCountText(2, 0, lang)],
  ['scope parts + holes', camScopeCountText(1, 1, lang), camScopeCountText(2, 2, lang)],
  ['drill points', camSelectedDrillPointsText(1, 'G81', lang), camSelectedDrillPointsText(2, 'G81', lang)],
  ['purge', commandHistoryLine(purgeLog(1, 1).summary, lang), commandHistoryLine(purgeLog(2, 2).summary, lang)],
  ['purge log', commandHistoryLine(purgeLog(1, 1).log, lang), commandHistoryLine(purgeLog(2, 2).log, lang)],
];

describe('CAM scope line, selected drill points and PURGE: singular and plural', () => {
  it('words 1 and more correctly in English', () => {
    expect(camScopeOutlinesText(1, 'en')).toBe('1 outline');
    expect(camScopeOutlinesText(0, 'en')).toBe('0 outlines');
    expect(camScopeCountText(1, 0, 'en')).toBe('1 part outline');
    expect(camScopeCountText(3, 0, 'en')).toBe('3 part outlines');
    expect(camScopeCountText(1, 1, 'en')).toBe('1 part outline + 1 hole');
    expect(camScopeCountText(2, 5, 'en')).toBe('2 part outlines + 5 holes');
    expect(camSelectedDrillPointsText(1, 'G81', 'en')).toBe('The selection holds 1 drill point — it is drilled with the G81 cycle. ');
    expect(camSelectedDrillPointsText(4, 'G83', 'en')).toBe('The selection holds 4 drill points — they are drilled with the G83 cycle. ');
    expect(purgeLog(1, 1)).toEqual({ log: 'PURGE: Removed 1 unused layer and 1 unused block.', summary: 'Removed 1 unused layer and 1 unused block.' });
    expect(purgeLog(1, 2).summary).toBe('Removed 1 unused layer and 2 unused blocks.');
    expect(purgeLog(3, 1).summary).toBe('Removed 3 unused layers and 1 unused block.');
    expect(purgeLog(3, 0).summary).toBe('Removed 3 unused layers and 0 unused blocks.');
    expect(purgeLog(0, 0).log).toBe('PURGE: Removed 0 unused layers and 0 unused blocks.');
    expect(purgeRemovedText(2, 1, 'en')).toBe('Removed 2 unused layers and 1 unused block.');
  });

  it('words 1 and more correctly in Danish, German and Polish', () => {
    expect(camScopeCountText(1, 0, 'da')).toBe('1 emneomrids');
    expect(camScopeCountText(2, 1, 'da')).toBe('2 emneomrids + 1 hul');
    expect(camScopeOutlinesText(1, 'de')).toBe('1 Kontur');
    expect(camScopeOutlinesText(3, 'pl')).toBe('konturów: 3');
    expect(camScopeCountText(1, 0, 'de')).toBe('1 Teilekontur');
    expect(camScopeCountText(2, 2, 'de')).toBe('2 Teilekonturen + 2 Bohrungen');
    expect(camScopeCountText(1, 0, 'pl')).toBe('1 kontur części');
    expect(camSelectedDrillPointsText(1, 'G81', 'da')).toBe('Det markerede borepunkt (1) bores med G81. ');
    expect(camSelectedDrillPointsText(2, 'G81', 'da')).toBe('De markerede borepunkter (2) bores med G81. ');
    expect(commandHistoryLine(purgeLog(1, 1).summary, 'da')).toBe('Fjernede 1 ubrugt lag og 1 ubrugt blok.');
    expect(commandHistoryLine(purgeLog(2, 3).summary, 'da')).toBe('Fjernede 2 ubrugte lag og 3 ubrugte blokke.');
    expect(commandHistoryLine(purgeLog(1, 1).log, 'da')).toBe('PURGE: Fjernede 1 ubrugt lag og 1 ubrugt blok.');
    expect(commandHistoryLine(purgeLog(1, 2).summary, 'de')).toBe('1 ungenutzter Layer und 2 ungenutzte Blöcke entfernt.');
    expect(commandHistoryLine(purgeLog(1, 1).summary, 'pl')).toBe('Usunięto 1 nieużywaną warstwę i 1 nieużywany blok.');
  });

  it('has no plural markers, no placeholders and no English in any language, and 1 reads differently from 2', () => {
    const en = pairs('en');
    for (const lang of LANGS) {
      pairs(lang).forEach(([name, one, two], i) => {
        for (const text of [one, two]) {
          expect(text, `${lang} ${name}`).not.toMatch(PLURAL_MARKER);
          expect(text, `${lang} ${name}`).not.toMatch(/\{v\d\}/);
          if (lang !== 'en') expect(text, `${lang} ${name}`).not.toBe(text === one ? en[i][1] : en[i][2]);
        }
        expect(one, `${lang} ${name}`).toMatch(/(^|\D)1(\D|$)/);
        // Chinese and Turkish do not inflect a noun after a number, and Danish "omrids" is the same in the plural, so
        // 1 may read like 2 with the number changed.
        if (lang !== 'zh' && lang !== 'tr' && !(lang === 'da' && (name === 'scope parts' || name === 'scope selection'))) expect(one, `${lang} ${name}`).not.toBe(two.replace(/(^|\D)2(?=\D|$)/g, '$11'));
      });
    }
  });

  it('keeps the Purge panel and the typed PURGE command on the same catalog text', () => {
    for (const lang of LANGS) {
      for (const [l, b] of [[1, 1], [1, 2], [2, 1], [3, 4], [0, 1]] as const) {
        const shown = lang === 'en' ? purgeLog(l, b).summary : commandHistoryLine(purgeLog(l, b).summary, lang);
        expect(purgeRemovedText(l, b, lang), `${lang} ${l}/${b}`).toBe(shown);
      }
    }
  });
});
