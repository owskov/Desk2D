import { beforeAll, describe, expect, it } from 'vitest';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { commandHistoryLine } from './commandDisplay';
import { makeBaseProps } from './entityOps';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from './i18n';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';
import { formatGeometryDoctorSummary, runGeometryDoctor, type GeometryDoctorOptions } from './v4ModifyOps';
import { getCamDoctorOptions } from '../../engine/camCommands';
import { catalogPrompt } from './commandPromptText';

// geometry-doctor-skjulte-01 facit: Geometry Doctor never changes or deletes an object the user cannot see or edit.
// Hidden objects (HIDEOBJECTS, layer off, layer frozen) and objects on locked layers are left exactly as they are in
// every step (zero-length, duplicates, heal / close / snap, join, simplify), and they are never the reason a visible
// object is changed. The message says how many hidden objects were skipped, as OVERKILL does; nothing when none.

const base = (doc: CadDocument, id: string) => ({ ...makeBaseProps(doc), id });
const line = (doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra }) as CadEntity;
const pline = (doc: CadDocument, id: string, pts: Array<[number, number]>, closed: boolean, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'polyline', closed, vertices: pts.map(([x, y]) => ({ x, y })), ...extra }) as CadEntity;

function drawing(build: (doc: CadDocument) => CadEntity[]): CadDocument {
  const doc = createBlankDocument('DoctorHidden', 'mm');
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: 'OFF', visible: false },
    { ...doc.layers[0], name: 'FROZEN', frozen: true },
    { ...doc.layers[0], name: 'LOCKED', locked: true },
  ];
  doc.entities = build(doc);
  return doc;
}

/** HIDEOBJECTS on the given ids, as the user does it. */
function hide(doc: CadDocument, ids: string[]): CadDocument {
  return startCommand('HIDEOBJECTS', doc, new Set(ids)).docPatch!(doc);
}

const HIDINGS: Array<[string, Partial<CadEntity>]> = [['HIDEOBJECTS', { visible: false }], ['off', { layer: 'OFF' }], ['frozen', { layer: 'FROZEN' }]];
const UNTOUCHABLE: Array<[string, Partial<CadEntity>]> = [...HIDINGS, ['locked', { layer: 'LOCKED' }]];
const OPTS: GeometryDoctorOptions = { ...getCamDoctorOptions('mm') };
const byId = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id);

// The objects each step would change if they were visible: a zero-length line (step 1), a nearly-closed polyline with a
// repeated corner (step 3), two dangling lines 0.02 mm apart (step 3 snap) and a noisy polyline (step 4).
const zeroLength = (d: CadDocument, x: Partial<CadEntity>) => [line(d, 'z', 500, 500, 500, 500, x)];
const nearlyClosed = (d: CadDocument, x: Partial<CadEntity>) =>
  [pline(d, 'p', [[0, 0], [100, 0], [100, 0], [100, 50], [0, 50], [0, 0.02]], false, x)];
// The same outline without the repeated corner: only "closed 1 nearly-closed outline" (for the message tests).
const closable = (d: CadDocument, x: Partial<CadEntity>) =>
  [pline(d, 'p', [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0.02]], false, x)];
const danglingPair = (d: CadDocument, x: Partial<CadEntity>) =>
  [line(d, 'a', 200, 0, 250, 0, x), line(d, 'b', 250.02, 0, 300, 40, x)];
const noisy = (d: CadDocument, x: Partial<CadEntity>) =>
  [pline(d, 'n', [[0, 200], [10, 200.001], [20, 199.999], [30, 200.001], [40, 200], [50, 260]], false, x)];
const STEPS = { zeroLength, nearlyClosed, danglingPair, noisy };

describe('Geometry Doctor leaves hidden and locked objects alone (geometry-doctor-skjulte-01)', () => {
  beforeAll(async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
  });

  it('control: the same objects visible and unlocked are fixed by every step', () => {
    const doc = drawing((d) => Object.values(STEPS).flatMap((make) => make(d, {})));
    const r = runGeometryDoctor(doc, OPTS);
    expect(r.zeroLengthRemoved).toBe(1);
    expect(r.loopsClosed).toBe(1);
    expect(r.microGapsHealed).toBe(1);
    expect(r.polylinesSimplified).toBeGreaterThanOrEqual(1);
    expect(r.removedIds).toContain('z');
    for (const id of ['p', 'a', 'b', 'n']) expect(r.changedIds, id).toContain(id);
  });

  for (const [how, extra] of UNTOUCHABLE) {
    for (const [step, make] of Object.entries(STEPS)) {
      it(`${step}: an object that is ${how} is neither changed nor deleted`, () => {
        const doc = drawing((d) => make(d, extra));
        const before = structuredClone(doc);
        const r = runGeometryDoctor(doc, OPTS);
        expect(r.removedIds).toEqual([]);
        expect(r.changedIds).toEqual([]);
        expect(r.doc.entities).toEqual(before.entities);
        expect(doc).toEqual(before);
      });
    }
  }

  it('HIDEOBJECTS through the command, then Geometry Doctor on the whole drawing: hidden polylines are not healed or simplified', () => {
    const doc = hide(drawing((d) => [...nearlyClosed(d, {}), ...noisy(d, {}), ...zeroLength(d, {})]), ['p', 'n', 'z']);
    const before = structuredClone(doc);
    const r = runGeometryDoctor(doc, OPTS);
    expect(r.doc.entities).toEqual(before.entities);
    expect(r.summary).toBe('Geometry Doctor: nothing to fix. No open endpoints remain. 3 hidden objects were skipped.');
  });

  for (const [how, extra] of UNTOUCHABLE) {
    it(`a visible dangling line is never pulled towards the end of a line that is ${how}`, () => {
      const doc = drawing((d) => [line(d, 'v', 200, 0, 250, 0), line(d, 'h', 250.02, 0, 300, 40, extra)]);
      const r = runGeometryDoctor(doc, OPTS);
      expect(r.microGapsHealed).toBe(0);
      expect(byId(r.doc, 'v')).toEqual(byId(doc, 'v'));
      expect(byId(r.doc, 'h')).toEqual(byId(doc, 'h'));
    });
  }

  it('a hidden line with a gap to a visible line is not snapped while the visible pair next to it is', () => {
    const doc = drawing((d) => [
      line(d, 'v1', 0, 0, 50, 0), line(d, 'v2', 50.02, 0, 100, 40),
      line(d, 'h1', 0, 100, 50, 100, { visible: false }), line(d, 'v3', 50.02, 100, 100, 140),
    ]);
    const r = runGeometryDoctor(doc, OPTS);
    expect(r.microGapsHealed).toBe(1);
    expect(r.changedIds.sort()).toEqual(['v1', 'v2']);
    expect(byId(r.doc, 'h1')).toEqual(byId(doc, 'h1'));
    expect(byId(r.doc, 'v3')).toEqual(byId(doc, 'v3'));
  });

  it('the summary says how many hidden objects were skipped, and nothing when none were', () => {
    const one = runGeometryDoctor(drawing((d) => [...closable(d, {}), ...noisy(d, { layer: 'FROZEN' })]), OPTS);
    expect(one.summary).toBe('Geometry Doctor: closed 1 nearly-closed outline. No open endpoints remain. 1 hidden object was skipped.');
    const none = runGeometryDoctor(drawing((d) => closable(d, {})), OPTS);
    expect(none.summary).toBe('Geometry Doctor: closed 1 nearly-closed outline. No open endpoints remain.');
    expect(none.summary).not.toMatch(/hidden/);
    // Locked objects are visible: they are skipped as before, but they are not hidden objects.
    const locked = runGeometryDoctor(drawing((d) => [...closable(d, {}), ...noisy(d, { layer: 'LOCKED' })]), OPTS);
    expect(locked.polylinesSimplified).toBe(0);
    expect(locked.summary).toBe('Geometry Doctor: closed 1 nearly-closed outline. 2 open endpoints remain (join or close them before cutting).');
    expect(formatGeometryDoctorSummary({ ...one, hiddenSkipped: 2 })).toMatch(/ 2 hidden objects were skipped\.$/);
  });

  it('GEOMDOCTOR: preview, Apply and the history say it, in every language; Apply keeps the hidden object; Ctrl+Z state is the original', () => {
    const doc = drawing((d) => [...closable(d, {}), ...noisy(d, { visible: false }), ...zeroLength(d, { layer: 'OFF' })]);
    const original = structuredClone(doc);
    const s0 = startCommand('GEOMDOCTOR', doc, new Set());
    expect(s0.nextState?.name).toBe('GEOMDOCTOR');
    expect(s0.logs).toEqual(['GEOMDOCTOR preview (nothing changed yet): close 1 nearly-closed outline. 2 hidden objects were skipped.']);
    expect(s0.nextState?.prompt).toContain('will fix: close 1 nearly-closed outline. 2 hidden objects were skipped. Red dashed');
    const s1 = handleCommandInput(s0.nextState!, 'APPLY', doc, null, 2);
    expect(s1.logs?.[0]).toBe('GEOMDOCTOR: closed 1 nearly-closed outline. No open endpoints remain. 2 hidden objects were skipped. (Ctrl+Z to undo)');
    expect(s1.pushUndo).toBe(true);
    const after = s1.docPatch!(doc);
    expect(byId(after, 'n')).toEqual(byId(original, 'n'));
    expect(byId(after, 'z')).toEqual(byId(original, 'z'));
    expect((byId(after, 'p') as { closed: boolean }).closed).toBe(true);
    // The undo stack keeps the document the command was started on: it must be exactly the original drawing.
    expect(doc).toEqual(original);

    const da = (line: string) => commandHistoryLine(line, 'da');
    expect(da(s0.logs![0])).toBe('GEOMDOCTOR-forhåndsvisning (intet ændret endnu): lukker 1 næsten lukket omrids. 2 skjulte objekter blev sprunget over.');
    expect(da(s1.logs![0])).toMatch(/ 2 skjulte objekter blev sprunget over\. \(Ctrl\+Z fortryder\)$/);
    expect(catalogPrompt(s0.nextState!.prompt, 'da')).toContain('2 skjulte objekter blev sprunget over.');
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      for (const shown of [commandHistoryLine(s0.logs![0], lang), commandHistoryLine(s1.logs![0], lang)]) {
        expect(shown, lang).not.toMatch(/hidden objects were skipped/);
      }
    }
    const single = startCommand('GEOMDOCTOR', drawing((d) => [...closable(d, {}), ...noisy(d, { visible: false })]), new Set());
    expect(single.logs?.[0]).toMatch(/ 1 hidden object was skipped\.$/);
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      expect(commandHistoryLine(single.logs![0], lang), lang).not.toMatch(/hidden object was skipped/);
    }
  });

  it('GEOMDOCTOR with nothing to fix still says hidden objects were skipped (and drawing is unchanged)', () => {
    const doc = drawing((d) => noisy(d, { visible: false }));
    const s0 = startCommand('GEOMDOCTOR', doc, new Set());
    expect(s0.nextState).toBeNull();
    expect(s0.docPatch).toBeUndefined();
    expect(s0.logs).toEqual(['GEOMDOCTOR (the whole drawing): nothing to fix. No open endpoints remain. 1 hidden object was skipped.']);
  });
});

// Requirement 3: the other cleanup tools with the same pattern. SIMPLIFYCURVES "Whole drawing" simplified hidden
// polylines too; JOIN on all, nesting's Remove duplicates and PURGE already leave hidden objects alone.
describe('other cleanup tools leave hidden objects alone (geometry-doctor-skjulte-01)', () => {
  for (const [how, extra] of HIDINGS) {
    it(`SIMPLIFYCURVES › Whole drawing never simplifies a polyline that is ${how}`, () => {
      const doc = drawing((d) => [...noisy(d, {}), { ...noisy(d, extra)[0], id: 'hn' }]);
      const s0 = startCommand('SIMPLIFYCURVES', doc, new Set());
      expect(s0.nextState?.options.some((o) => o.keyword === 'ALL')).toBe(true);
      const s1 = handleCommandInput(s0.nextState!, 'ALL', doc, null, 2);
      expect(s1.docPatch).toBeUndefined(); // preview first; Enter applies
      const s2 = handleCommandInput(s1.nextState!, '', doc, null, 2);
      const after = s2.docPatch!(doc);
      expect(byId(after, 'hn'), how).toEqual(byId(doc, 'hn'));
      expect((byId(after, 'n') as { vertices: unknown[] }).vertices.length).toBeLessThan(6);
      expect(s2.logs?.[0]).toMatch(/^SIMPLIFYCURVES: Simplified 1 polyline:/);
    });
  }

  it('JOIN › All and Ctrl+A select only visible, unlocked objects: a hidden line is never joined', () => {
    const doc = drawing((d) => [line(d, 'a', 0, 0, 10, 0), line(d, 'b', 10, 0, 10, 10), line(d, 'h', 10, 10, 0, 10, { visible: false })]);
    const s0 = startCommand('JOIN', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, 'ALL', doc, null, 2);
    const after = s1.docPatch ? s1.docPatch(doc) : doc;
    expect(byId(after, 'h')).toEqual(byId(doc, 'h'));
  });
});
