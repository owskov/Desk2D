import { beforeAll, describe, expect, it } from 'vitest';
import { computeDimensionGeometry, makeBaseProps } from './entityOps';
import { createPathArray, createPolarArray, createRectangularArray } from './modifyOps';
import { updateAssociativeArray } from './v4ModifyOps';
import { createBlankDocument, type AssociativeArrayMeta, type CadDocument, type CadEntity, type DimensionEntity, type HatchEntity } from './types';
import { syncAssociativeDimensions, syncAssociativeHatches } from '../parametric/associative';
import { pruneOrphanedConstraints } from '../parametric/solver';
import { serializeProject, deserializeProject } from '../export/projectIO';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { writeDwgR2000WithReport } from '../dwg/r2000Writer';
import { parseDwg } from '../dwg/reader';
import { arrayEditLogs } from './arrayEditLog';
import { writtenHistoryLine } from './historyMessage';
import { loadAppLanguage, type AppLanguage } from './i18n';

const LANGS: AppLanguage[] = ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
beforeAll(async () => {
  await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
});

/**
 * arrayedit-vinkelmaal-01 · Facit: what ARRAYEDIT must do to dimensions, hatches and constraints on array copies.
 *
 * Copy k of the old array is copy k of the new one (polar and path: k-th item; rectangular: same row and column).
 * Anything pointing at a copy that still exists follows it and shows the new value. Anything pointing at a copy
 * that no longer exists is unlinked, and a dimension shows `?` instead of a value that would look valid.
 *
 * | Array                       | Change           | Dimension                    | Before   | After            |
 * |-----------------------------|------------------|------------------------------|----------|------------------|
 * | polar, 360°, r 50           | 8 → 6 (count ↓)  | angle copy 0 → copy 1        | 45.00°   | 60.00° (linked)  |
 * |                             |                  | angle copy 6 → copy 7        | 45.00°   | ?° (unlinked)    |
 * |                             |                  | radius on copy 2             | R5.00    | R5.00 at 120°    |
 * |                             |                  | aligned centre → copy 3      | 50.00    | 50.00 at 180°    |
 * | polar, 360°, r 50           | 6 → 8 (count ↑)  | angle copy 0 → copy 1        | 60.00°   | 45.00°           |
 * | rect 2×3, 30 / 20           | 2×2, 40 / 25 (↓) | horizontal (0,0) → (0,1)     | 20.00    | 25.00            |
 * |                             |                  | horizontal (0,1) → (0,2)     | 20.00    | ? (unlinked)     |
 * |                             |                  | vertical (0,0) → (1,0)       | 30.00    | 40.00            |
 * | rect 2×2, 30 / 20           | 3×3 (↑)          | horizontal (0,0) → (0,1)     | 20.00    | 20.00 (linked)   |
 * | path, line 100, 5 items     | 3 items (↓)      | aligned copy 0 → copy 1      | 25.00    | 50.00            |
 * |                             |                  | aligned copy 3 → copy 4      | 25.00    | ? (unlinked)     |
 * | path, line 100, 5 items     | 6 items (↑)      | aligned copy 0 → copy 1      | 25.00    | 20.00            |
 */

const RING = 50;
const HOLE = 5;

type Built = { doc: CadDocument; ids: string[] };

function blank(): CadDocument {
  return createBlankDocument('ArrayEditFacit', 'mm');
}

function circle(doc: CadDocument, id: string, x: number, y: number, r = HOLE): CadEntity {
  return { ...makeBaseProps(doc), id, type: 'circle', center: { x, y }, radius: r } as CadEntity;
}

/** Members in the generator's own order: ids[0] is the original, ids[k] is copy k. */
function build(doc: CadDocument, src: CadEntity, meta: Omit<AssociativeArrayMeta, 'arrayId' | 'sourceIds'>, copies: CadEntity[]): Built {
  const m = { arrayId: 'arr', ...meta, sourceIds: [src.id] } as AssociativeArrayMeta;
  const members = [src, ...copies].map((e) => ({ ...e, arrayMeta: m }));
  doc.entities.push(...members);
  return { doc, ids: members.map((e) => e.id) };
}

function polar(count: number): Built {
  const doc = blank();
  const src = circle(doc, 'h0', RING, 0);
  const center = { x: 0, y: 0 };
  return build(doc, src, { kind: 'polar', center, count, fillAngleDeg: 360, rotateItems: true }, createPolarArray([src], center, count, 360, true, doc));
}

function rect(rows: number, cols: number): Built {
  const doc = blank();
  const src = circle(doc, 'r0', 0, 0, 2);
  return build(doc, src, { kind: 'rect', rows, cols, rowSpacing: 30, colSpacing: 20 }, createRectangularArray([src], rows, cols, 30, 20));
}

function path(count: number): Built {
  const doc = blank();
  const line = { ...makeBaseProps(doc), id: 'path', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity;
  doc.entities.push(line);
  const src = circle(doc, 'p0', 0, 0, 2);
  return build(doc, src, { kind: 'path', pathEntityId: 'path', pathMode: 'count', count, rotateItems: false }, createPathArray([src], line, doc, 'count', count, false));
}

const centerOf = (doc: CadDocument, id: string) => {
  const e = doc.entities.find((x) => x.id === id);
  if (!e || e.type !== 'circle') throw new Error(`no circle ${id}`);
  return e.center;
};

function dim(doc: CadDocument, id: string, d: Partial<DimensionEntity>): void {
  doc.entities.push({ ...makeBaseProps(doc), id, type: 'dimension', textPos: { x: 0, y: -20 }, ...d } as CadEntity);
}

function angle(doc: CadDocument, id: string, a: string, b: string): void {
  const pa = centerOf(doc, a);
  const pb = centerOf(doc, b);
  const mid = { x: (pa.x + pb.x) / 4, y: (pa.y + pb.y) / 4 };
  dim(doc, id, {
    dimType: 'angular', p1: { x: 0, y: 0 }, p2: { ...pa }, p3: { ...pb }, textPos: mid,
    assocRef2: { entityId: a, pointRole: 'center' }, assocRef3: { entityId: b, pointRole: 'center' },
  });
}

function between(doc: CadDocument, id: string, a: string, b: string, dimType: DimensionEntity['dimType'], linearDir?: DimensionEntity['linearDir']): void {
  const pa = centerOf(doc, a);
  const pb = centerOf(doc, b);
  dim(doc, id, {
    dimType, ...(linearDir ? { linearDir } : {}), p1: { ...pa }, p2: { ...pb }, textPos: { x: (pa.x + pb.x) / 2 - 7, y: (pa.y + pb.y) / 2 - 7 },
    assocRef1: { entityId: a, pointRole: 'center' }, assocRef2: { entityId: b, pointRole: 'center' },
  });
}

/** ARRAYEDIT as the app commits it: rebuild, then the associative sync and constraint pruning of commitDocChange. */
function edit(doc: CadDocument, patch: Partial<AssociativeArrayMeta>) {
  const out = updateAssociativeArray(doc, 'arr', patch);
  expect(out.error).toBeUndefined();
  const committed = pruneOrphanedConstraints(syncAssociativeHatches(syncAssociativeDimensions(out.doc), doc));
  return { ...out, doc: committed };
}

const dimOf = (doc: CadDocument, id: string): DimensionEntity => {
  const e = [...doc.entities, ...(doc.layouts ?? []).flatMap((l) => l.paperEntities ?? [])].find((x) => x.id === id);
  if (!e || e.type !== 'dimension') throw new Error(`no dimension ${id}`);
  return e;
};
const label = (doc: CadDocument, id: string) => computeDimensionGeometry(dimOf(doc, id), doc).label;
const refsOf = (d: DimensionEntity) => [d.assocRef1, d.assocRef2, d.assocRef3].flatMap((r) => (r ? [r.entityId] : []));
const live = (doc: CadDocument) => new Set(doc.entities.map((e) => e.id));
const near = (p: { x: number; y: number }, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x, 6);
  expect(p.y).toBeCloseTo(y, 6);
};

function polarWithDependents(): Built {
  const b = polar(8);
  const { doc, ids } = b;
  angle(doc, 'a01', ids[0], ids[1]);
  angle(doc, 'a67', ids[6], ids[7]);
  const c2 = centerOf(doc, ids[2]);
  dim(doc, 'r2', {
    dimType: 'radius', p1: { ...c2 }, p2: { x: c2.x + HOLE, y: c2.y }, textPos: { x: c2.x + 12, y: c2.y + 4 },
    assocRef1: { entityId: ids[2], pointRole: 'center' }, assocRef2: { entityId: ids[2], pointRole: 'rim', angle: 0 },
  });
  const c3 = centerOf(doc, ids[3]);
  dim(doc, 'c3', { dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { ...c3 }, textPos: { x: c3.x / 2 - 5, y: c3.y / 2 + 5 }, assocRef2: { entityId: ids[3], pointRole: 'center' } });
  for (const [hid, k] of [['f1', 1], ['f7', 7]] as const) {
    const c = centerOf(doc, ids[k]);
    const loop = Array.from({ length: 24 }, (_, i) => ({ x: c.x + HOLE * Math.cos((i / 24) * 2 * Math.PI), y: c.y + HOLE * Math.sin((i / 24) * 2 * Math.PI) }));
    doc.entities.push({ ...makeBaseProps(doc), id: hid, type: 'hatch', loops: [loop], pattern: 'SOLID', scale: 1, angle: 0, associativeIds: [ids[k]] } as HatchEntity);
  }
  doc.constraints = [
    { id: 'k1', category: 'geometric', kind: 'fix', entityIds: [ids[1]] },
    { id: 'k7', category: 'geometric', kind: 'fix', entityIds: [ids[7]] },
  ] as CadDocument['constraints'];
  return b;
}

describe('ARRAYEDIT · dimensions follow the copies they point to (arrayedit-vinkelmaal-01)', () => {
  it('polar 8 → 6: the angle between copy 0 and copy 1 becomes 60°; the one on removed copies shows ?°', () => {
    const { doc, ids } = polarWithDependents();
    expect(label(doc, 'a01')).toBe('45.00°');
    expect(label(doc, 'a67')).toBe('45.00°');
    const out = edit(doc, { count: 6 });
    expect(out.itemCount).toBe(6);
    // Copy 1 still exists (now at 60°): the angle follows it and shows the new pitch.
    expect(live(out.doc).has(ids[1])).toBe(true);
    near(centerOf(out.doc, ids[1]), RING * Math.cos(Math.PI / 3), RING * Math.sin(Math.PI / 3));
    expect(refsOf(dimOf(out.doc, 'a01'))).toEqual([ids[0], ids[1]]);
    expect(label(out.doc, 'a01')).toBe('60.00°');
    // Copies 6 and 7 are gone: no link to them, and no value that looks like a pitch of the new array.
    expect(live(out.doc).has(ids[6]) || live(out.doc).has(ids[7])).toBe(false);
    expect(refsOf(dimOf(out.doc, 'a67'))).toEqual([]);
    expect(label(out.doc, 'a67')).toBe('?°');
    // Radius on copy 2 and the distance centre → copy 3 follow their copies (120° and 180°) and stay valid.
    near(dimOf(out.doc, 'r2').p1, RING * Math.cos((2 * Math.PI) / 3), RING * Math.sin((2 * Math.PI) / 3));
    expect(label(out.doc, 'r2')).toBe('R5.00');
    near(dimOf(out.doc, 'c3').p2, -RING, 0);
    expect(label(out.doc, 'c3')).toBe('50.00');
  });

  it('polar 8 → 6: hatches and constraints follow kept copies and drop removed ones; counted in the result', () => {
    const { doc, ids } = polarWithDependents();
    const out = edit(doc, { count: 6 });
    const f1 = out.doc.entities.find((e) => e.id === 'f1') as HatchEntity;
    const f7 = out.doc.entities.find((e) => e.id === 'f7') as HatchEntity;
    expect(f1.associativeIds).toEqual([ids[1]]);
    const cx = f1.loops[0].reduce((s, p) => s + p.x, 0) / f1.loops[0].length;
    expect(cx).toBeCloseTo(RING * 0.5, 3);
    expect(f7.associativeIds).toBeUndefined();
    expect((out.doc.constraints ?? []).map((c) => c.id)).toEqual(['k1']);
    expect(out.detached).toEqual({ dimensions: 1, hatches: 1, constraints: 1 });
  });

  it('polar 6 → 8: the angle between copy 0 and copy 1 becomes 45°', () => {
    const { doc, ids } = polar(6);
    angle(doc, 'a01', ids[0], ids[1]);
    expect(label(doc, 'a01')).toBe('60.00°');
    const out = edit(doc, { count: 8 });
    expect(label(out.doc, 'a01')).toBe('45.00°');
    expect(out.detached).toBeUndefined();
  });

  it('rectangular 2×3 → 2×2 with new spacing: same row and column follow, a removed column shows ?', () => {
    const { doc, ids } = rect(2, 3);
    // Generator order: (0,1) (0,2) (1,0) (1,1) (1,2)
    between(doc, 'h01', ids[0], ids[1], 'linear', 'horizontal');
    between(doc, 'h12', ids[1], ids[2], 'linear', 'horizontal');
    between(doc, 'v01', ids[0], ids[3], 'linear', 'vertical');
    expect([label(doc, 'h01'), label(doc, 'h12'), label(doc, 'v01')]).toEqual(['20.00', '20.00', '30.00']);
    const out = edit(doc, { cols: 2, colSpacing: 25, rowSpacing: 40 });
    expect(out.itemCount).toBe(4);
    expect(label(out.doc, 'h01')).toBe('25.00');
    expect(label(out.doc, 'v01')).toBe('40.00');
    expect(refsOf(dimOf(out.doc, 'h12'))).toEqual([ids[1]]);
    expect(label(out.doc, 'h12')).toBe('?');
    expect(out.detached).toEqual({ dimensions: 1, hatches: 0, constraints: 0 });
  });

  it('rectangular 2×2 → 3×3: every copy keeps its row and column, nothing is unlinked', () => {
    const { doc, ids } = rect(2, 2);
    between(doc, 'h01', ids[0], ids[1], 'linear', 'horizontal');
    between(doc, 'd03', ids[0], ids[3], 'aligned');
    const out = edit(doc, { rows: 3, cols: 3 });
    expect(out.itemCount).toBe(9);
    expect(label(out.doc, 'h01')).toBe('20.00');
    near(centerOf(out.doc, ids[3]), 20, 30);
    expect(refsOf(dimOf(out.doc, 'd03'))).toEqual([ids[0], ids[3]]);
    expect(out.detached).toBeUndefined();
  });

  it('path 5 → 3: copy 1 moves to 50 and the distance follows; the one on copy 4 shows ?', () => {
    const { doc, ids } = path(5);
    between(doc, 'p01', ids[0], ids[1], 'aligned');
    between(doc, 'p34', ids[3], ids[4], 'aligned');
    expect([label(doc, 'p01'), label(doc, 'p34')]).toEqual(['25.00', '25.00']);
    const out = edit(doc, { count: 3 });
    expect(label(out.doc, 'p01')).toBe('50.00');
    expect(label(out.doc, 'p34')).toBe('?');
    expect(refsOf(dimOf(out.doc, 'p34'))).toEqual([]);
  });

  it('path 5 → 6: the distance between copy 0 and copy 1 becomes 20', () => {
    const { doc, ids } = path(5);
    between(doc, 'p01', ids[0], ids[1], 'aligned');
    const out = edit(doc, { count: 6 });
    expect(label(out.doc, 'p01')).toBe('20.00');
  });

  it('keeps an own text with <> and replaces only the value', () => {
    const { doc, ids } = polar(8);
    angle(doc, 'a67', ids[6], ids[7]);
    (dimOf(doc, 'a67') as { textOverride?: string }).textOverride = '8× <>';
    const out = edit(doc, { count: 6 });
    expect(label(out.doc, 'a67')).toBe('8× ?°');
  });

  it('paper-space dimensions on removed copies are unlinked and marked too', () => {
    const { doc, ids } = rect(1, 3);
    const c2 = centerOf(doc, ids[2]);
    const paperDim = { ...makeBaseProps(doc), id: 'pd', type: 'dimension', dimType: 'radius', p1: { ...c2 }, p2: { x: c2.x + 2, y: c2.y }, textPos: { x: c2.x + 5, y: 5 }, assocRef1: { entityId: ids[2], pointRole: 'center' } } as CadEntity;
    doc.layouts = [{ ...(doc.layouts[0] ?? {}), paperEntities: [paperDim] } as never, ...doc.layouts.slice(1)];
    const out = updateAssociativeArray(doc, 'arr', { cols: 2 });
    const pd = dimOf(out.doc, 'pd');
    expect(pd.assocRef1).toBeUndefined();
    expect(pd.textOverride).toBe('R?');
    expect(out.detached?.dimensions).toBe(1);
  });

  it('one undo step gives everything back: the document before the edit is untouched', () => {
    const { doc } = polarWithDependents();
    const before = JSON.stringify(doc);
    edit(doc, { count: 6 });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('the message counts what was unlinked, in the UI language', () => {
    const { doc } = polarWithDependents();
    const out = edit(doc, { count: 6 });
    const lines = arrayEditLogs(out);
    expect(lines[0]).toBe('ARRAYEDIT: Updated the array (6 items).');
    expect(lines.slice(1)).toEqual([
      'ARRAYEDIT: 1 dimension pointed to a copy that no longer exists. It is no longer linked and shows ? instead of a value. Undo (Ctrl+Z) brings it back.',
      'ARRAYEDIT: 1 hatch used a copy that no longer exists as its boundary. It keeps its shape and no longer follows that copy.',
      'ARRAYEDIT: 1 constraint on a copy that no longer exists was removed.',
    ]);
    for (const lang of LANGS) {
      for (const line of lines) {
        const shown = writtenHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).toBeTruthy();
        expect(shown).not.toBe(line);
      }
    }
    expect(writtenHistoryLine(lines[1], 'zh')).toContain('1');
    const many = arrayEditLogs({ itemCount: 6, detached: { dimensions: 3, hatches: 0, constraints: 0 } });
    expect(many[1]).toMatch(/^ARRAYEDIT: 3 dimensions pointed to copies/);
  });

  it('save and reopen in F2D, DXF and DWG keeps the followed values and the ? marks', async () => {
    const { doc, ids } = polarWithDependents();
    const out = edit(doc, { count: 6 });
    const want = ['60.00°', '?°', 'R5.00', '50.00'];
    const labels = (d: CadDocument) => {
      const dims = d.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      return dims.map((e) => computeDimensionGeometry(e, d).label).sort();
    };
    expect(labels(out.doc)).toEqual([...want].sort());
    const f2d = deserializeProject(serializeProject(out.doc));
    expect(labels(f2d)).toEqual([...want].sort());
    expect(refsOf(dimOf(f2d, 'a01'))).toEqual([ids[0], ids[1]]);
    expect(refsOf(dimOf(f2d, 'a67'))).toEqual([]);
    const dxf = parseDxf(writeDxf(out.doc), 'facit.dxf');
    expect(labels(dxf)).toEqual([...want].sort());
    const dwg = (await parseDwg(writeDwgR2000WithReport(out.doc).bytes, 'facit.dwg')).doc;
    expect(labels(dwg)).toEqual([...want].sort());
    // The link itself: the followed angle still points at two holes, the unlinked one at nothing.
    for (const back of [dxf, dwg]) {
      const dims = back.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      const byLabel = (l: string) => dims.find((e) => computeDimensionGeometry(e, back).label === l)!;
      const holes = new Set(back.entities.filter((e) => e.type === 'circle').map((e) => e.id));
      expect(refsOf(byLabel('60.00°')).filter((id) => holes.has(id))).toHaveLength(2);
      expect(refsOf(byLabel('?°'))).toEqual([]);
    }
  });
});
