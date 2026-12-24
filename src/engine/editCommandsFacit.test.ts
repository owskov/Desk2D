import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import type { DimensionEntity, TableEntity } from '@core/types';
import { commandHistoryLine } from '@core/commandDisplay';
import { stretchEntityMulti, findStretchAffectedIds } from '@core/entityOps';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// gns-rediger-01: the editing commands checked against a list of expected results written before reading the code.
// Each block below is a result that differed from that list.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

function docWith(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument();
  doc.entities = entities;
  return doc;
}

/** Run a command on a preselection with clicks (points) and typed input (strings, '' = Enter). */
function run(cmd: string, doc: CadDocument, ids: string[], steps: Array<{ x: number; y: number } | string>) {
  const logs: string[] = [];
  let undo = 0;
  const apply = (r: CommandActionResult) => {
    if (r.docPatch) doc = r.docPatch(doc);
    if (r.pushUndo) undo++;
    logs.push(...(r.logs ?? []));
    return r.nextState ?? null;
  };
  let state: ActiveCommandState | null = apply(startCommand(cmd, doc, new Set(ids)));
  for (const s of steps) {
    if (!state) throw new Error(`${cmd} ended early`);
    state = apply(typeof s === 'string' ? handleCommandInput(state, s, doc, null, 0) : handleCommandPoint(state, s, doc, 0));
  }
  return { doc, logs, undo, state };
}

describe('G4: ROTATE of a table', () => {
  const table = (): TableEntity => ({
    ...makeBaseProps(createBlankDocument()), id: 'tb', type: 'table', position: { x: 0, y: 0 }, rows: 2, cols: 2,
    colWidths: [10, 10], rowHeights: [5, 5], cells: [['a', 'b'], ['c', 'd']], textHeight: 2,
  });
  const line = (): CadEntity => ({ ...makeBaseProps(createBlankDocument()), id: 'ln', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });

  it('moves the table with its centre, keeps it horizontal and says so instead of "Rotated"', () => {
    const r = run('ROTATE', docWith([table()]), ['tb'], [{ x: 0, y: 0 }, '90']);
    const t = r.doc.entities[0] as TableEntity;
    // Centre (10,-5) turned 90° about the origin is (5,10); the 20×10 table stays horizontal around it.
    expect(t.position.x).toBeCloseTo(-5, 9);
    expect(t.position.y).toBeCloseTo(15, 9);
    expect(t.colWidths).toEqual([10, 10]);
    expect(r.logs).toEqual(['ROTATE: 1 table(s) moved but not turned — tables always stay horizontal.']);
    expect(r.undo).toBe(1);
  });

  it('counts only the objects that turned when a table is in the selection', () => {
    const r = run('ROTATE', docWith([table(), line()]), ['tb', 'ln'], [{ x: 0, y: 0 }, '90']);
    expect(r.logs).toEqual([
      'ROTATE: Rotated 1 object(s) by 90.00°.',
      'ROTATE: 1 table(s) moved but not turned — tables always stay horizontal.',
    ]);
    const l = r.doc.entities[1] as Extract<CadEntity, { type: 'line' }>;
    expect(l.p2.x).toBeCloseTo(0, 9);
    expect(l.p2.y).toBeCloseTo(10, 9);
    expect(r.undo).toBe(1);
  });

  it('a full turn changes nothing and needs no table line', () => {
    const r = run('ROTATE', docWith([table()]), ['tb'], [{ x: 0, y: 0 }, '360']);
    expect(r.logs).toEqual(['ROTATE: Rotated 1 object(s) by 360.00°.']);
  });

  it('the table line is shown in every language', () => {
    for (const n of ['1', '3']) {
      const line = `ROTATE: ${n} table(s) moved but not turned — tables always stay horizontal.`;
      expect(commandHistoryLine(line, 'en')).toBe(line);
      for (const lang of OTHER_LANGS) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, lang).not.toBe(line);
        expect(shown, lang).toContain(n);
        expect(shown, lang).not.toMatch(/moved but not turned/);
      }
    }
    expect(commandHistoryLine('ROTATE: 1 table(s) moved but not turned — tables always stay horizontal.', 'da'))
      .toBe('ROTATE: 1 tabel flyttet, men ikke drejet. Tabeller er altid vandrette.');
  });
});

describe('G5: STRETCH moves the jog vertex and break marks inside the window', () => {
  const base = makeBaseProps(createBlankDocument());
  const jogged: DimensionEntity = { ...base, id: 'jd', type: 'dimension', dimType: 'jogged', p1: { x: 50, y: 50 }, p2: { x: 70, y: 50 }, textPos: { x: 80, y: 40 }, jogPoint: { x: 50, y: 20 } };
  const broken: DimensionEntity = { ...base, id: 'bd', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 100 }, p2: { x: 60, y: 100 }, textPos: { x: 30, y: 120 }, breaks: [{ x: 30, y: 120 }] };

  it('a window around the whole dimension moves every point, including jog and breaks', () => {
    const box = [{ minX: -10, minY: 0, maxX: 100, maxY: 130 }];
    const j = stretchEntityMulti(jogged, box, { x: 5, y: 7 });
    expect(j.jogPoint).toEqual({ x: 55, y: 27 });
    const b = stretchEntityMulti(broken, box, { x: 5, y: 7 });
    expect(b.breaks).toEqual([{ x: 35, y: 127 }]);
    expect(b.textPos).toEqual({ x: 35, y: 127 });
  });

  it('points outside the window stay, and a window around only the jog vertex stretches the dimension', () => {
    const box = [{ minX: 40, minY: 10, maxX: 60, maxY: 30 }];
    expect(findStretchAffectedIds(docWith([jogged]), box)).toEqual(['jd']);
    const j = stretchEntityMulti(jogged, box, { x: 0, y: -5 });
    expect(j.jogPoint).toEqual({ x: 50, y: 15 });
    expect(j.p1).toEqual(jogged.p1);
    const b = stretchEntityMulti(broken, [{ minX: 50, minY: 90, maxX: 70, maxY: 110 }], { x: 10, y: 0 });
    expect(b.p2).toEqual({ x: 70, y: 100 });
    expect(b.breaks).toEqual(broken.breaks);
  });

  it('the STRETCH command moves them in one undo step', () => {
    const r = run('STRETCH', docWith([jogged, broken]), [], [{ x: -10, y: 0 }, { x: 100, y: 130 }, { x: 0, y: 0 }, { x: 5, y: 7 }]);
    const [j, b] = r.doc.entities as DimensionEntity[];
    expect(j.jogPoint).toEqual({ x: 55, y: 27 });
    expect(b.breaks).toEqual([{ x: 35, y: 127 }]);
    expect(r.undo).toBe(1);
  });
});
