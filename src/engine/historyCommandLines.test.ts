import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from '@core/commandDisplay';
import { historyCount, historyLine, historyLineCount, historyPart } from '@core/historyMessage';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { createBlankDocument, formatGeometryDoctorSummary, type CadDocument, type CadEntity, type GeometryDoctorReport } from '@core/index';
import { paramMsg } from '@parametric/parametricText';
import { doctorSummary } from './camCommands';
import { startCommand } from './commandRunner';

// oversaet-rest-kommandoer-01: the history lines of the command files in the UI language, with real singular
// and plural forms, while English stays as it was written.
const LANGS: AppLanguage[] = ['da', 'de', 'pl'];
const COMBINED = /\w\((?:s|er|e|en|n|i|y|ów|lar|ler)\)|\bcirkel\/cirkler\b|\bde\(t\)/;

beforeAll(async () => {
  await Promise.all(LANGS.map((lang) => loadAppLanguage(lang)));
});

function drawing(entities: Partial<CadEntity>[] = []): CadDocument {
  const doc = createBlankDocument('History', 'mm');
  return { ...doc, entities: entities.map((e, i) => ({ id: `e${i}`, layer: '0', color: 'BYLAYER', ...e }) as CadEntity) };
}

const line = (x: number): Partial<CadEntity> => ({ type: 'line', p1: { x, y: 0 }, p2: { x, y: 10 } } as Partial<CadEntity>);

describe('command-file history lines in the UI language (oversaet-rest-kommandoer-01)', () => {
  it('keeps English exactly as written, values included', () => {
    expect(historyLine('SLOT: Created parametric slot (width {width}).', { width: 8 })).toBe('SLOT: Created parametric slot (width 8).');
    expect(historyLineCount(1, 'SELOPENCRV: Selected 1 open curve.', 'SELOPENCRV: Selected {count} open curves.', {}))
      .toBe('SELOPENCRV: Selected 1 open curve.');
    expect(historyLineCount(3, 'SELOPENCRV: Selected 1 open curve.', 'SELOPENCRV: Selected {count} open curves.'))
      .toBe('SELOPENCRV: Selected 3 open curves.');
    expect(String(historyPart('{first} and {second}', { first: historyCount(1, '1 on a locked layer', '{count} on locked layers'), second: 'x' })))
      .toBe('1 on a locked layer and x');
    const line1 = historyLine('LAYFRZ: Froze layer "{layer}".', { layer: 'Walls' });
    expect(commandHistoryLine(line1, 'en')).toBe(line1);
  });

  it('shows singular and plural selection lines (F2 Power Edit) in da, de and pl without "(s)" forms', () => {
    for (const count of [1, 3]) {
      const res = startCommand('SELOPENCRV', drawing(Array.from({ length: count }, (_, i) => line(i * 20))), new Set());
      const log = res.logs![0];
      expect(log).toBe(count === 1 ? 'SELOPENCRV: Selected 1 open curve.' : 'SELOPENCRV: Selected 3 open curves.');
      for (const lang of LANGS) {
        const shown = commandHistoryLine(log, lang);
        expect(shown, `${lang}: ${shown}`).not.toBe(log);
        expect(shown).toMatch(/^SELOPENCRV/);
        expect(shown).toContain(String(count));
        expect(shown).not.toMatch(COMBINED);
      }
    }
    const da = (n: number) => commandHistoryLine(startCommand('SELOPENCRV', drawing(Array.from({ length: n }, (_, i) => line(i * 20))), new Set()).logs![0], 'da');
    expect(da(1)).not.toBe(da(2).replace('2', '1'));
  });

  it('translates the Insert, Output and Preview lines of the order (F1, F3, F7)', () => {
    const doc = drawing([line(0)]);
    for (const cmd of ['TOOLPALETTES', 'TILEDPLOT', 'PAGESETUP', 'DATALINK', 'PREEXPORTAUDIT', 'PERSISTSEL']) {
      const res = startCommand(cmd, doc, new Set());
      expect(res.logs?.length, cmd).toBeGreaterThan(0);
      for (const log of res.logs!) {
        for (const lang of LANGS) {
          const shown = commandHistoryLine(log, lang);
          expect(shown, `${cmd} ${lang}: ${log}`).not.toBe(log);
          expect(shown).not.toMatch(COMBINED);
        }
      }
    }
  });

  it('starts the open-outline note of CUTLIST with a capital letter after a full stop (UT R1 #14)', () => {
    for (const count of [1, 2]) {
      const note = historyCount(count, '1 open outline skipped — a panel must be a closed shape to be measured',
        '{count} open outlines skipped — a panel must be a closed shape to be measured');
      const line = historyLine('CUTLIST: Placed cut list.{open}', { open: historyPart(' {note}: run GEOMDOCTOR, then CUTLIST again.', { note }) });
      for (const lang of [...LANGS, 'es', 'fr', 'it', 'nl', 'no', 'pt', 'sv', 'tr'] as AppLanguage[]) {
        expect(commandHistoryLine(line, lang), lang).not.toMatch(/\. \p{Ll}/u);
      }
    }
  });

  it('uses real singular and plural forms in the parametric messages (F10)', () => {
    expect(paramMsg('delSome', { n: 1, m: 1 }, 'da')).toBe('DELCONSTRAINT: Fjernede 1 binding fra 1 objekt.');
    expect(paramMsg('delSome', { n: 3, m: 2 }, 'da')).toBe('DELCONSTRAINT: Fjernede 3 bindinger fra 2 objekter.');
    expect(paramMsg('autoFloatingRounds', { n: 1 }, 'da')).toMatch(/^1 cirkel er ikke bundet/);
    expect(paramMsg('autoFloatingRounds', { n: 4 }, 'da')).toMatch(/^4 cirkler er ikke bundet/);
    expect(paramMsg('autoApplied', { n: 1, implied: 0 }, 'en')).toBe('Added 1 constraint and solved (0 implied/duplicate ones skipped).');
    expect(paramMsg('pickApplied', { label: 'FIX', n: 2 }, 'en')).toBe('FIX: added to 2 objects and solved.');
    for (const lang of ['en', ...LANGS] as AppLanguage[]) {
      for (const [key, vars] of [
        ['autoApplied', { n: 1, implied: 2 }], ['autoApplied', { n: 5, implied: 0 }], ['autoFloatingRounds', { n: 1 }],
        ['delSome', { n: 1, m: 2 }], ['delSome', { n: 2, m: 1 }], ['needCount', { kind: 'Fix', n: 1 }], ['needCount', { kind: 'Fix', n: 2 }],
        ['budgetSkipped', { n: 1 }], ['pickApplied', { label: 'FIX', n: 1 }], ['duplicateRule', { what: 'Fix' }], ['delAllDone', { n: 1 }],
      ] as const) {
        const text = paramMsg(key, vars, lang);
        expect(text, `${lang} ${key}`).not.toMatch(COMBINED);
        expect(text).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('writes the Geometry Doctor summary exactly as the report does in English', () => {
    const base = {
      zeroLengthRemoved: 0, duplicatesRemoved: 0, collinearMerged: 0, verticesCleaned: 0, microGapsHealed: 0,
      loopsClosed: 0, outlinesJoined: 0, polylinesSimplified: 0, remainingOpenLoops: [], outlinesBranched: 0,
    } as unknown as GeometryDoctorReport;
    const cases: Partial<GeometryDoctorReport>[] = [
      {},
      { zeroLengthRemoved: 1, duplicatesRemoved: 3 },
      { collinearMerged: 2, verticesCleaned: 1, microGapsHealed: 4, loopsClosed: 1, outlinesJoined: 2, polylinesSimplified: 1 },
      { remainingOpenLoops: [{ x: 0, y: 0 }] as never, outlinesBranched: 1 },
      { remainingOpenLoops: [{ x: 0, y: 0 }, { x: 1, y: 1 }] as never, outlinesBranched: 3, loopsClosed: 2 },
    ];
    for (const c of cases) {
      const r = { ...base, ...c } as GeometryDoctorReport;
      expect(String(doctorSummary(r))).toBe(formatGeometryDoctorSummary(r).replace(/^Geometry Doctor: /, ''));
    }
  });
});
