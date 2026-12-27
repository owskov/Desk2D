/**
 * sammenlign-retning-01: DWG Compare must read older → newer the right way round, and an object that is surely the
 * same object but changed shows as "changed" with before and after — never as removed + added.
 *
 * Facit: the synthetic bracket in test-lab/fixtures/compareDataQaFixture.mjs (rev A sent, rev B came back),
 * compared in both orders, as open drawings and after a round trip through .f2d, DWG and DXF files.
 */
import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  compareDrawings,
  compareResultCounts,
  createBlankDocument,
  drawingRevision,
  makeBaseProps,
  nameRevision,
  suggestCompareOrder,
  type DwgCompareResult,
} from '@core/index';
import { compareResultToCsv, deserializeProject, serializeProject } from '@export/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { BRACKET_FACIT, makeBracketCompareDxf } from '../../../test-lab/fixtures/compareDataQaFixture.mjs';

const opts = { detectMoves: true, detectChanges: true, skipHiddenLayers: true } as const;
const revA = () => parseDxf(makeBracketCompareDxf('A'), 'bracket-A-102-revA');
const revB = () => parseDxf(makeBracketCompareDxf('B'), 'bracket-A-102-from-supplier');

/** Counts read in the chosen direction (older → newer), as the result card shows them. */
function facitCounts(res: DwgCompareResult, currentIsNewer: boolean) {
  const c = compareResultCounts(res, currentIsNewer);
  return { unchanged: c.unchanged, removed: c.removed, added: c.added, moved: c.moved, changed: c.changed, ...c.changedByKind };
}

async function viaDwg(doc: CadDocument): Promise<CadDocument> {
  return (await parseDwg(writeDwgR2000(doc), `${doc.name}.dwg`)).doc;
}
const viaF2d = (doc: CadDocument) => deserializeProject(serializeProject(doc), doc.name);
const viaDxf = (doc: CadDocument) => parseDxf(writeDxf(doc), doc.name);

describe('DWG Compare direction and changed objects (sammenlign-retning-01)', () => {
  it('K6: the drawing that came back from the supplier is the newer one, whichever tab is active', () => {
    const a = revA(), b = revB();
    expect(drawingRevision(a)).toBe('A');
    expect(drawingRevision(b)).toBe('B');
    // Active tab = the supplier's drawing (opened last): it must be suggested as NEWER.
    const fromSupplier = suggestCompareOrder({ name: b.name, doc: b }, { name: a.name, doc: a });
    expect(fromSupplier).toMatchObject({ currentIsNewer: true, basis: 'revision', current: 'B', other: 'A' });
    const fromOwn = suggestCompareOrder({ name: a.name, doc: a }, { name: b.name, doc: b });
    expect(fromOwn).toMatchObject({ currentIsNewer: false, basis: 'revision' });
  });

  it('facit: same counts in both orders, read older → newer', () => {
    const a = revA(), b = revB();
    const facit = { ...BRACKET_FACIT };
    expect(facitCounts(compareDrawings(a, b, 1e-6, opts), false)).toEqual(facit);
    expect(facitCounts(compareDrawings(b, a, 1e-6, opts), true)).toEqual(facit);
  });

  it('a changed object shows before and after (radius, length, text, layer) and the moved hole its offset', () => {
    const res = compareDrawings(revA(), revB(), 1e-6, opts);
    const changes = (res.changed ?? []).map((c) => [c.kind, c.valueA, c.valueB]);
    expect(changes).toEqual(expect.arrayContaining([
      ['radius', 4, 4.5],
      ['length', 30, 40],
      ['text', 'BRACKET A-102 REV A', 'BRACKET A-102 REV B'],
      ['text', 'MATERIAL S235 t=4', 'MATERIAL S355 t=4'],
      ['layer', 'CONTOUR', 'HIDDEN'],
    ]));
    expect(res.moved?.map((m) => [m.dx, m.dy])).toEqual([[0, -3]]);
    // Nothing that was paired as "changed" is also counted as removed or added.
    const paired = new Set((res.changed ?? []).flatMap((c) => [c.from, c.to]));
    expect([...res.onlyInA, ...res.onlyInB].some((e) => paired.has(e))).toBe(false);
  });

  it('facit holds after saving both revisions as .f2d, DWG and DXF', async () => {
    for (const [label, io] of [['f2d', viaF2d], ['dxf', viaDxf], ['dwg', viaDwg]] as const) {
      const a = await io(revA()), b = await io(revB());
      const forward = facitCounts(compareDrawings(a, b, 1e-6, opts), false);
      const backward = facitCounts(compareDrawings(b, a, 1e-6, opts), true);
      expect({ label, ...forward }).toEqual({ label, ...BRACKET_FACIT });
      expect({ label, ...backward }).toEqual({ label, ...BRACKET_FACIT });
    }
  });

  it('doubt stays out: two equal candidates are never paired as changed', () => {
    const d = createBlankDocument('a', 'mm');
    const circle = (id: string, x: number, r: number): CadEntity => ({ ...makeBaseProps(d), id, layer: '0', type: 'circle', center: { x, y: 0 }, radius: r });
    const line = (id: string, x1: number, x2: number, layer = '0'): CadEntity => ({ ...makeBaseProps(d), id, layer, type: 'line', p1: { x: x1, y: 0 }, p2: { x: x2, y: 0 } });
    const a = { ...d, entities: [circle('c1', 0, 5), circle('c2', 0, 6), line('l1', 100, 130)] };
    const b = { ...d, id: 'other', entities: [circle('c3', 0, 7), line('l2', 100, 70), line('l3', 100, 130, 'X')] };
    b.layers = [...b.layers, { ...b.layers[0], name: 'X' }];
    const res = compareDrawings(a, b, 1e-6, opts);
    // Two concentric circles in A, one in B: which one grew is unknown → removed + added.
    // l1 → l2 turns round (other direction) and l1 → l3 changed layer: only the layer change is sure.
    expect((res.changed ?? []).map((c) => c.kind)).toEqual(['layer']);
    expect(res.onlyInA.map((e) => e.id).sort()).toEqual(['c1', 'c2']);
    expect(res.onlyInB.map((e) => e.id).sort()).toEqual(['c3', 'l2']);
  });

  it('without change detection the old result is unchanged (removed + added)', () => {
    const res = compareDrawings(revA(), revB(), 1e-6, { detectMoves: true, skipHiddenLayers: true });
    expect(res.changed).toBeUndefined();
    expect(res.onlyInA.length).toBe(BRACKET_FACIT.removed + BRACKET_FACIT.changed);
    expect(res.onlyInB.length).toBe(BRACKET_FACIT.added + BRACKET_FACIT.changed);
  });

  it('CSV gives the same numbers as the result card', () => {
    const res = compareDrawings(revB(), revA(), 1e-6, opts);
    const csv = compareResultToCsv(res, { current: 'from-supplier', compared: 'revA', currentIsNewer: true });
    const status = csv.split('\r\n').slice(1).map((row) => row.split(',')[0]);
    const count = (s: string) => status.filter((x) => x === s).length;
    expect({ removed: count('REMOVED'), added: count('ADDED'), moved: count('MOVED'), changed: count('CHANGED'), unchanged: count('UNCHANGED') })
      .toEqual({ removed: 1, added: 2, moved: 1, changed: 5, unchanged: 2 });
    // A circle by its diameter, in the drawing's unit (sammenlign-panel-01).
    expect(csv).toContain('Diameter: Ø8 → Ø9 mm');
    expect(csv).toContain('Layer: CONTOUR → HIDDEN');
  });

  describe('order suggestion: what we know, otherwise ask', () => {
    const plain = (rev: 'A' | 'B', savedJulian?: number) => parseDxf(makeBracketCompareDxf(rev, { revisionText: false, savedJulian }), `part-${rev === 'A' ? 'mine' : 'returned'}`);

    it('reads revision marks in texts, attributes, properties and file names', () => {
      expect(nameRevision('bracket-A-102-revA')).toBe('A');
      expect(nameRevision('Plan_rev_c')).toBe('C');
      expect(nameRevision('Plan Rev. 3')).toBe('3');
      expect(nameRevision('Plan_v12')).toBe('12');
      expect(nameRevision('revne i væg')).toBeNull();
      expect(nameRevision('reverse')).toBeNull();
      const d = createBlankDocument('p', 'mm');
      d.customProperties = { Revision: 'C' };
      expect(drawingRevision(d)).toBe('C');
      expect(drawingRevision(plain('A'))).toBeNull();
    });

    it('unknown → null (ask), never a guess from the alphabet', () => {
      const a = plain('A'), b = plain('B');
      expect(suggestCompareOrder({ name: 'part-returned', doc: b }, { name: 'part-mine', doc: a }).currentIsNewer).toBeNull();
      expect(suggestCompareOrder({ name: 'bracket-A-102-from-supplier', doc: b }, { name: 'bracket-A-102-revA', doc: a }).currentIsNewer).toBeNull();
    });

    it('falls back to the date in the file, the file date and the opening order, in that order', () => {
      const julian = (iso: string) => Date.parse(iso) / 86400000 + 2440587.5;
      const a = plain('A', julian('2026-12-01T10:00:00Z')), b = plain('B', julian('2026-12-20T10:00:00Z'));
      expect(a.sourceSavedAt).toBe('2026-12-01T10:00:00.000Z');
      const saved = suggestCompareOrder({ name: 'part-mine', doc: a, savedAtMs: Date.parse(a.sourceSavedAt!) }, { name: 'part-returned', doc: b, savedAtMs: Date.parse(b.sourceSavedAt!) });
      expect(saved).toMatchObject({ currentIsNewer: false, basis: 'saved' });
      const x = plain('A'), y = plain('B');
      const mtime = suggestCompareOrder({ name: 'x', doc: x, fileModifiedMs: 2_000_000 }, { name: 'y', doc: y, fileModifiedMs: 1_000_000 });
      expect(mtime).toMatchObject({ currentIsNewer: true, basis: 'file-date' });
      const opened = suggestCompareOrder({ name: 'x', doc: x, openedAtMs: 1_000_000 }, { name: 'y', doc: y, openedAtMs: 1_060_000 });
      expect(opened).toMatchObject({ currentIsNewer: false, basis: 'opened' });
      // Opened in the same go (one multi-file open): the order says nothing.
      expect(suggestCompareOrder({ name: 'x', doc: x, openedAtMs: 1_000_000 }, { name: 'y', doc: y, openedAtMs: 1_000_400 }).currentIsNewer).toBeNull();
    });

    it('a revision in the drawings outweighs dates; disagreeing revisions mean ask', () => {
      const a = revA(), b = revB();
      // rev A was saved again today (e.g. a note added): the revision letters still decide.
      const s = suggestCompareOrder({ name: a.name, doc: a, savedAtMs: 2_000_000 }, { name: b.name, doc: b, savedAtMs: 1_000_000 });
      expect(s).toMatchObject({ currentIsNewer: false, basis: 'revision' });
      // The title says rev B but the file name says rev C vs rev D the other way round: unknown.
      const conflict = suggestCompareOrder({ name: 'part-revD', doc: a }, { name: 'part-revC', doc: b });
      expect(conflict.currentIsNewer).toBeNull();
      expect(conflict.conflict).toBe(true);
    });
  });
});
