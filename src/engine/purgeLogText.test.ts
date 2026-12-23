import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, purgeDocument } from '@core/index';
import { commandHistoryLine, commandOutcomeDetail } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trFmt, trUi, UI_TRANSLATIONS, type AppLanguage } from '@core/i18n';
import { startCommand } from './commandRunner';

// PURGE typed on the command line: the command history line ("PURGE: Removed …") and the outcome bar's Details
// ("Layer: <name>", "Block: <name>") are shown in the UI language. The user's own layer and block names stay as
// they are.
const OTHER_LANGS = (SUPPORTED_APP_LANGUAGES as readonly AppLanguage[]).filter((l) => l !== 'en');
// Names a user could give: one reads like the English label, one like the Danish label, one has placeholder and
// replacement-pattern characters.
const LAYERS = ['Layer', 'Lag 2', 'Walls {v1} $& 50%'];
const BLOCK = 'Block: Door';

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

function purge(withUnused: boolean) {
  // Start from a drawing with nothing to purge (the blank template's spare layers are unused too).
  const doc = purgeDocument(createBlankDocument('Purge')).doc;
  if (withUnused) {
    for (const name of LAYERS) {
      doc.layers.push({ name, color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    }
    doc.blocks[BLOCK] = { name: BLOCK, basePoint: { x: 0, y: 0 }, entities: [] };
  }
  const res = startCommand('PURGE', doc, new Set());
  expect(res.outcome).toBeDefined();
  expect(res.logs).toHaveLength(1);
  return { log: res.logs![0], details: res.outcome!.details ?? [] };
}

describe('PURGE command log and details in every UI language', () => {
  it('translates the command history line and keeps the command word', () => {
    const { log } = purge(true);
    expect(log).toBe('PURGE: Removed 3 unused layer(s) and 1 unused block(s).');
    expect(commandHistoryLine(log, 'en')).toBe(log);
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(log, lang);
      expect(shown, lang).toBe(`PURGE: ${trFmt('Removed {v0} unused layer(s) and {v1} unused block(s).', { v0: 3, v1: 1 }, lang)}`);
      expect(shown, lang).not.toBe(log);
    }
  });

  it('translates the log line when nothing was purged', () => {
    const { log } = purge(false);
    expect(log).toBe('PURGE: Removed 0 unused layer(s) and 0 unused block(s).');
    for (const lang of OTHER_LANGS) {
      expect(commandHistoryLine(log, lang), lang).toBe(`PURGE: ${trFmt('Removed {v0} unused layer(s) and {v1} unused block(s).', { v0: 0, v1: 0 }, lang)}`);
    }
  });

  it('translates the Layer and Block labels in the details and keeps the names', () => {
    const { details } = purge(true);
    expect(details).toEqual([...LAYERS.map((n) => `Layer: ${n}`), `Block: ${BLOCK}`]);
    expect(details.map((d) => commandOutcomeDetail('PURGE', d, 'en'))).toEqual(details);
    const da = details.map((d) => commandOutcomeDetail('PURGE', d, 'da'));
    expect(da).toEqual(['Lag: Layer', 'Lag: Lag 2', 'Lag: Walls {v1} $& 50%', 'Blok: Block: Door']);
    expect(commandOutcomeDetail('PURGE', 'Layer: Walls', 'zh')).toBe('图层：Walls');
    expect(commandOutcomeDetail('PURGE', 'Block: Door', 'fr')).toBe('Bloc : Door');
    for (const lang of OTHER_LANGS) {
      const shown = details.map((d) => commandOutcomeDetail('PURGE', d, lang));
      const layerLabel = trUi('Layer: {v0}', lang, 'purge');
      const blockLabel = trUi('Block: {v0}', lang, 'purge');
      // German and Italian use the English word "Layer" too, so check that the label comes from the catalog.
      expect(Object.keys(UI_TRANSLATIONS[lang] ?? {}), lang).toEqual(expect.arrayContaining(['purge::Layer: {v0}', 'purge::Block: {v0}']));
      expect(layerLabel, lang).toContain('{v0}');
      expect(blockLabel, lang).toContain('{v0}');
      shown.forEach((text, i) => {
        const name = i < LAYERS.length ? LAYERS[i] : BLOCK;
        expect(text, `${lang} #${i}`).toBe((i < LAYERS.length ? layerLabel : blockLabel).replace('{v0}', () => name));
        expect(text, `${lang} #${i}`).toContain(name);
      });
    }
  });

  it('leaves details of other commands unchanged', () => {
    expect(commandOutcomeDetail('LIST', 'Layer: Walls', 'da')).toBe('Layer: Walls');
    expect(commandOutcomeDetail('PURGE', 'Something else', 'da')).toBe('Something else');
  });
});
