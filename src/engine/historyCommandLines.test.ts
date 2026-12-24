import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from '@core/commandDisplay';
import { historyCount, historyLine, historyLineCount, historyPart, renderHistoryText, writtenHistoryLine } from '@core/historyMessage';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { createBlankDocument, formatGeometryDoctorSummary, type CadDocument, type CadEntity, type GeometryDoctorReport } from '@core/index';
import { paramMsg } from '@parametric/parametricText';
import { doctorSummary } from './camCommands';
import { createPlaceEntitiesCommandState, handlePlaceEntitiesPoint } from './annotatePlacement';
import { handleCommandPoint, startCommand } from './commandRunner';
import { cleanDocumentForLaser, getDefaultLaserProfile, LASER_RULES, parseDxfForLaser } from '../libs/laser/laserCleanup';
import { laserCleanMessage, laserCountsSummary } from '../libs/laser/laserCleanText';
import { makeSheetMetalDrawing } from '../../test-lab/fixtures/synthetic-laser-dxf.mjs';
import { parseDxf, unsupportedInsunitsReason } from '@dxf/index';
import { declaredUnitsReasonText, importUnitsNoteLine } from '../components/nestingFileLoader';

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

  it('shows the HATCH line on picked loops and the BOUNDARY line in da, de and pl without "(s)" forms', () => {
    const circle = (x: number) => ({ type: 'circle', center: { x, y: 0 }, radius: 4 } as Partial<CadEntity>);
    for (const count of [1, 2]) {
      const doc = drawing(Array.from({ length: count }, (_, i) => circle(i * 20)));
      const log = startCommand('HATCH', doc, new Set(doc.entities.map((e) => e.id))).logs![0];
      expect(log).toMatch(count === 1 ? /^HATCH: Filled 1 selected boundary loop with \S+( \(associative\))?\.$/ : /^HATCH: Filled 2 selected boundary loops with \S+( \(associative\))?\.$/);
      for (const lang of LANGS) {
        const shown = commandHistoryLine(log, lang);
        expect(shown, `${lang}: ${shown}`).not.toBe(log);
        expect(shown).toMatch(/^HATCH: /);
        expect(shown).not.toMatch(COMBINED);
      }
    }
    const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }];
    const doc = drawing(corners.map((p1, i) => ({ type: 'line', p1, p2: corners[(i + 1) % 4] } as Partial<CadEntity>)));
    const state = startCommand('BOUNDARY', doc, new Set()).nextState!;
    const log = handleCommandPoint(state, { x: 50, y: 30 }, doc, 0).logs![0];
    expect(log).toBe('BOUNDARY: Created closed polyline boundary (4 vertices).');
    for (const lang of ['de', 'pl'] as AppLanguage[]) {
      const shown = commandHistoryLine(log, lang);
      expect(shown, `${lang}: ${shown}`).not.toBe(log);
      expect(shown).toMatch(/^BOUNDARY: .*4/);
    }
  });

  it('shows the dialog lines (LAYOUT, ETRANSMIT, the batch studio save) in the UI language with real counts', () => {
    const created = historyLine('LAYOUT: Created sheet "{name}" ({paper} {orientation}).', { name: 'A', paper: 'A3', orientation: historyPart('portrait') });
    expect(created).toBe('LAYOUT: Created sheet "A" (A3 portrait).');
    expect(commandHistoryLine(created, 'de')).toBe('LAYOUT: Blatt "A" erstellt (A3 Hochformat).');
    for (const count of [1, 5]) {
      const packaged = historyLineCount(count, 'ETRANSMIT: Packaged 1 file into "{zip}" ({bytes} bytes){hidden}.',
        'ETRANSMIT: Packaged {count} files into "{zip}" ({bytes} bytes){hidden}.', {
          zip: 'p.zip', bytes: 10, hidden: historyCount(count, ' — DWG omits 1 hidden object', ' — DWG omits {count} hidden objects'),
        });
      expect(packaged).toBe(count === 1 ? 'ETRANSMIT: Packaged 1 file into "p.zip" (10 bytes) — DWG omits 1 hidden object.'
        : 'ETRANSMIT: Packaged 5 files into "p.zip" (10 bytes) — DWG omits 5 hidden objects.');
      for (const lang of LANGS) {
        const shown = commandHistoryLine(packaged, lang);
        expect(shown, `${lang}: ${shown}`).not.toBe(packaged);
        expect(shown).not.toMatch(COMBINED);
      }
    }
    const saved = historyLine('{title}: {text}', {
      title: historyPart('DXF Laser Cleanup'),
      text: historyCount(3, 'Saved 1 file to {zip}{reports}. Extract to a folder separate from the source files.',
        'Saved {count} files to {zip}{reports}. Extract to a folder separate from the source files.', { zip: 'laser-clean-3-files.zip', reports: '' }),
    });
    expect(saved).toBe('DXF Laser Cleanup: Saved 3 files to laser-clean-3-files.zip. Extract to a folder separate from the source files.');
    expect(commandHistoryLine(saved, 'da')).toBe(`${commandHistoryLine(historyLine('{title}: {text}', { title: historyPart('DXF Laser Cleanup'), text: '' }), 'da')}`
      + 'Gemte 3 filer i laser-clean-3-files.zip. Udpak til en separat mappe væk fra kildefilerne.');
  });

  it('shows the result texts of Publish and DWG export with real counts, without "side(r)" or "objekt(er)"', () => {
    const page = (n: number) => historyCount(n, 'Saved "{file}" — 1 page{layers} ({kb} KB).', 'Saved "{file}" — {count} pages{layers} ({kb} KB).',
      { file: 'p.pdf', layers: historyPart(' with PDF layers'), kb: 12 });
    expect(renderHistoryText(page(1), 'en')).toBe('Saved "p.pdf" — 1 page with PDF layers (12 KB).');
    expect(renderHistoryText(page(1), 'da')).toBe('Gemt "p.pdf" — 1 side med PDF-lag (12 KB).');
    expect(renderHistoryText(page(3), 'da')).toBe('Gemt "p.pdf" — 3 sider med PDF-lag (12 KB).');
    const omitted = (n: number) => historyCount(n, 'Omitted 1 hidden object (hidden-only block definitions removed).',
      'Omitted {count} hidden objects (hidden-only block definitions removed).');
    expect(renderHistoryText(omitted(2), 'da')).toBe('Udelod 2 skjulte objekter (blokdefinitioner kun brugt af dem er fjernet).');
    for (const lang of LANGS) expect(renderHistoryText(omitted(1), lang)).not.toMatch(COMBINED);
  });

  it('shows the lines UT R2 found in English in the UI language (ATTDEF, SELECTALL, BOUNDARY, DATALINK, DOFCHECK)', () => {
    // ATTDEF: the key had a stray backslash in the catalog (`copy\\'s`), so the line stayed English.
    const attdef = historyLine('ATTDEF: Added field "{tag}" to every "{name}" (default "{value}"). Edit a copy\'s value in Properties.',
      { tag: 'SEAT', name: 'BLK1', value: '?' });
    for (const lang of LANGS) expect(commandHistoryLine(attdef, lang), lang).not.toBe(attdef);
    // SELECTALL: real English singular.
    const one = startCommand('SELECTALL', drawing([line(0)]), new Set()).logs![0];
    expect(one).toBe('Selected 1 object.');
    expect(startCommand('SELECTALL', drawing([line(0), line(20)]), new Set()).logs![0]).toBe('Selected 2 objects.');
    for (const lang of LANGS) expect(commandHistoryLine(one, lang), lang).not.toBe(one);
    // BOUNDARY on empty canvas.
    const doc = drawing([line(0)]);
    const miss = handleCommandPoint(startCommand('BOUNDARY', doc, new Set()).nextState!, { x: 500, y: 500 }, doc, 0).logs![0];
    expect(miss).toMatch(/^BOUNDARY: No enclosed region found at click point\./);
    for (const lang of ['de', 'pl'] as AppLanguage[]) expect(commandHistoryLine(miss, lang), lang).not.toBe(miss);
    // DATALINK: the canvas placement line with the linked-table noun.
    const table = { id: 't1', type: 'text', layer: '0', color: 'BYLAYER', position: { x: 0, y: 0 }, text: 'x', height: 2.5, rotation: 0 } as unknown as CadEntity;
    const state = createPlaceEntitiesCommandState({ label: 'DATALINK', entities: [table], anchor: { x: 0, y: 0 }, noun: 'linked table (4×2)' });
    const placed = handlePlaceEntitiesPoint(state, { x: -56, y: 60.5 }, drawing()).logs![0];
    expect(placed).toBe('DATALINK: Placed linked table (4×2) at (-56.00, 60.50).');
    for (const lang of LANGS) {
      const shown = commandHistoryLine(placed, lang);
      expect(shown, lang).not.toBe(placed);
      expect(shown).toContain('4×2');
      expect(shown).not.toMatch(/linked table/);
    }
    // DOFCHECK in Polish: a form that is right for 1, 2–4 and 5 alike.
    expect(paramMsg('dofSummary', { full: 0, under: 1, over: 0 }, 'pl')).toBe('W pełni określone: 0 · nadal swobodne: 1 · przewymiarowane: 0.');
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
  it('shows the laser cleanup warnings and the removed summary in the UI language (UT R3)', () => {
    const { dxf } = makeSheetMetalDrawing({ openGap: true });
    const { doc } = parseDxfForLaser(dxf, 'part.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    // The engine keeps its English report text; the studio shows it through the Laser Clean texts (laserCleanText).
    const open = res.warnings.find((w) => w.includes('open contour'));
    expect(open).toBe('1 open contour(s) — the laser path will not close (red dots in the preview).');
    const none = { ...res.counts };
    for (const k of Object.keys(none) as (keyof typeof none)[]) none[k] = 0;
    for (const lang of LANGS) {
      for (const w of [...res.warnings, ...res.notes]) {
        const shown = laserCleanMessage(w, lang);
        expect(shown, `${lang}: ${w}`).not.toBe(w);
        expect(shown, lang).not.toMatch(COMBINED);
      }
      const summary = laserCountsSummary(res.counts, LASER_RULES, lang);
      expect(summary, lang).not.toBe(laserCountsSummary(res.counts, LASER_RULES, 'en'));
      expect(laserCountsSummary(none, LASER_RULES, lang), lang).not.toBe('nothing removed');
    }
  });
  it('shows the unsupported-units reason and the units notes of the readers in the UI language (UT final check)', () => {
    const codes = [3, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 99];
    for (const format of ['DXF', 'DWG']) {
      for (const code of codes) {
        const reason = unsupportedInsunitsReason(code, format)!;
        const text = declaredUnitsReasonText(reason);
        // The pattern must keep matching the readers' text: a change there falls back to English here.
        expect(typeof text, reason).not.toBe('string');
        expect(String(text)).toBe(reason);
        for (const lang of LANGS) {
          const shown = renderHistoryText(text as Exclude<typeof text, string | number>, lang);
          expect(shown, `${lang}: ${reason}`).not.toBe(reason);
          expect(shown).toContain(`$INSUNITS ${code}`);
        }
      }
    }
    const noUnits = parseDxf('0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDSEC\n0\nEOF\n', 'p.dxf');
    const notes = [noUnits.settings.importUnitsNote ?? '', 'Units not declared by INSUNITS — read as inches from LUNITS; check the size before cutting.',
      'The DWG does not declare units — read as millimetres; check the size before cutting.'];
    expect(notes[0]).toMatch(/does not declare units/);
    for (const note of notes) {
      const line = importUnitsNoteLine(note);
      expect(line).toBe(note);
      for (const lang of LANGS) expect(writtenHistoryLine(line, lang), `${lang}: ${note}`).not.toBeNull();
    }
  });
});
