import { beforeAll, describe, expect, it } from 'vitest';
import { applyDraftingToggle } from '../../engine/commandRunner';
import { commandHistoryLine } from './commandDisplay';
import { draftingToggleLogLines } from './draftingToggleLog';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';
import { createBlankDocument } from './types';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

describe('Drafting aid toggle log lines (requirement C)', () => {
  it('emits one short log line for each drafting-aid toggle', () => {
    const doc = createBlankDocument();
    const s = { ...doc.settings, gridVisible: true, snapEnabled: false, osnapEnabled: true, otrack: true, dynInput: true, showLineweights: false };

    expect(draftingToggleLogLines(s, { gridVisible: false })).toEqual(['GRID: OFF.']);
    expect(draftingToggleLogLines(s, { snapEnabled: true })).toEqual(['SNAP: ON.']);
    expect(draftingToggleLogLines(s, { osnapEnabled: false })).toEqual(['OSNAP: OFF.']);
    expect(draftingToggleLogLines(s, { otrack: false })).toEqual(['OTRACK: OFF.']);
    expect(draftingToggleLogLines(s, { dynInput: false })).toEqual(['DYNMODE: OFF.']);
    expect(draftingToggleLogLines(s, { showLineweights: true })).toEqual(['LWT: ON.']);
  });

  it('notes mutual exclusion in one line when ORTHO turns off POLAR or vice versa', () => {
    const base = createBlankDocument().settings;
    const polarOn = { ...base, polar: true, ortho: false };
    const orthoOn = { ...base, polar: false, ortho: true };
    const bothOff = { ...base, polar: false, ortho: false };

    expect(draftingToggleLogLines(polarOn, { ortho: true, polar: false })).toEqual(['ORTHO: ON (POLAR OFF).']);
    expect(draftingToggleLogLines(orthoOn, { polar: true, ortho: false })).toEqual(['POLAR: ON (ORTHO OFF).']);
    expect(draftingToggleLogLines(bothOff, { ortho: true, polar: false })).toEqual(['ORTHO: ON.']);
    expect(draftingToggleLogLines(bothOff, { polar: true, ortho: false })).toEqual(['POLAR: ON.']);

    // Polar angle picker updates
    expect(draftingToggleLogLines(polarOn, { polarAngleDeg: 30, polar: true, ortho: false })).toEqual(['POLAR: 30°.']);
    expect(draftingToggleLogLines(orthoOn, { polarAngleDeg: 30, polar: true, ortho: false })).toEqual(['POLAR: ON (30°, ORTHO OFF).']);
    expect(draftingToggleLogLines(bothOff, { polarAngleDeg: 30, polar: true, ortho: false })).toEqual(['POLAR: ON (30°).']);
  });

  it('applyDraftingToggle in the engine also reports mutual exclusion ORTHO <-> POLAR', () => {
    const doc = createBlankDocument();
    doc.settings = { ...doc.settings, polar: true, ortho: false };
    const resOrtho = applyDraftingToggle('ORTHO', 'ON', doc);
    expect(resOrtho.logs).toEqual(['ORTHO: ON (POLAR OFF).']);

    const doc2 = resOrtho.docPatch!(doc);
    const resPolar = applyDraftingToggle('POLAR', 'ON', doc2);
    expect(resPolar.logs).toEqual(['POLAR: ON (ORTHO OFF).']);
  });

  it('translates mutual exclusion and polar angle lines in all 13 UI languages', () => {
    const samples = [
      'ORTHO: ON (POLAR OFF).',
      'POLAR: ON (ORTHO OFF).',
      'POLAR: ON (30°).',
      'POLAR: ON (30°, ORTHO OFF).',
      'POLAR: 30°.',
    ];
    expect(commandHistoryLine('ORTHO: ON (POLAR OFF).', 'da')).toBe('ORTHO: TIL (POLAR FRA).');
    expect(commandHistoryLine('POLAR: ON (ORTHO OFF).', 'de')).toBe('POLAR: EIN (ORTHO AUS).');
    expect(commandHistoryLine('POLAR: ON (30°, ORTHO OFF).', 'da')).toBe('POLAR: TIL (30°, ORTHO FRA).');
    for (const lang of OTHER_LANGS) {
      for (const line of samples) {
        const out = commandHistoryLine(line, lang);
        if (line !== 'POLAR: 30°.') {
          expect(out, `${lang}: ${line}`).not.toBe(line);
        }
        expect(out).not.toMatch(/\{[a-z]+\}/);
      }
    }
  });
});
