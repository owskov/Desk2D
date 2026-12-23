import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, purgeDocument } from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trFmt, trUi, type AppLanguage } from '@core/i18n';
import { startCommand } from './commandRunner';

// PURGE typed on the command line: the outcome bar (toast) shows commandHistoryLine(summary) in the UI language.
const OTHER_LANGS = (SUPPORTED_APP_LANGUAGES as readonly AppLanguage[]).filter((l) => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

function purgeSummary(withUnused: boolean): string {
  // Start from a drawing with nothing to purge (the blank template's spare layers are unused too).
  const doc = purgeDocument(createBlankDocument('Purge')).doc;
  if (withUnused) {
    doc.layers.push(
      { name: 'UNUSED_A', color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'UNUSED_B', color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    doc.blocks.UNUSED_BLK = { name: 'UNUSED_BLK', basePoint: { x: 0, y: 0 }, entities: [] };
  }
  const summary = startCommand('PURGE', doc, new Set()).outcome?.summary;
  expect(summary).toBeDefined();
  return summary!;
}

describe('PURGE outcome message in every UI language', () => {
  it('translates the removed-count toast', () => {
    const summary = purgeSummary(true);
    expect(summary).toBe('Removed 2 unused layer(s) and 1 unused block(s).');
    expect(commandHistoryLine(summary, 'en')).toBe(summary);
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(summary, lang);
      expect(shown, lang).toBe(trFmt('Removed {v0} unused layer(s) and {v1} unused block(s).', { v0: 2, v1: 1 }, lang));
      expect(shown, lang).not.toBe(summary);
      expect(shown, lang).toContain('2');
      expect(shown, lang).toContain('1');
    }
  });

  it('translates the nothing-to-purge toast', () => {
    const summary = purgeSummary(false);
    expect(summary).toBe('No unused layers or blocks found.');
    for (const lang of OTHER_LANGS) {
      const shown = commandHistoryLine(summary, lang);
      expect(shown, lang).toBe(trUi(summary, lang));
      expect(shown, lang).not.toBe(summary);
    }
  });
});
