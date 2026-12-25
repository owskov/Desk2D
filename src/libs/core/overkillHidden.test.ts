import { beforeAll, describe, expect, it } from 'vitest';
import { startCommand } from '../../engine/commandRunner';
import { runOverkillCheck } from '../agent/inspect';
import { commandHistoryLine, overkillSummary } from './commandDisplay';
import { makeBaseProps } from './entityOps';
import { planExportCleanup } from './exportCleanup';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from './i18n';
import { overkillDocument } from './modifyOps';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';
import { runGeometryDoctor } from './v4ModifyOps';

// overkill-skjulte-01 facit: OVERKILL never deletes the visible object and keeps the hidden one.
// Hidden objects (HIDEOBJECTS, layer off, layer frozen) are never deleted, never changed and never used as the
// object that is kept. Two objects are duplicates only when every style property matches (the polyline rule).
// Grouped, linked and generated objects keep their association.

const base = (doc: CadDocument, id: string) => ({ ...makeBaseProps(doc), id });
const line = (doc: CadDocument, id: string, x1: number, x2: number, y = 0, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'line', p1: { x: x1, y }, p2: { x: x2, y }, ...extra }) as CadEntity;
const circle = (doc: CadDocument, id: string, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'circle', center: { x: 10, y: 10 }, radius: 5, ...extra }) as CadEntity;
const arc = (doc: CadDocument, id: string, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'arc', center: { x: 10, y: 10 }, radius: 5, startAngle: 0, endAngle: Math.PI / 2, ...extra }) as CadEntity;
const point = (doc: CadDocument, id: string, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'point', position: { x: 3, y: 4 }, ...extra }) as CadEntity;
const rect = (doc: CadDocument, id: string, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }], ...extra }) as CadEntity;
const text = (doc: CadDocument, id: string, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base(doc, id), type: 'text', position: { x: 0, y: 0 }, text: 'A', height: 2.5, rotation: 0, ...extra }) as CadEntity;

function drawing(build: (doc: CadDocument) => CadEntity[]): CadDocument {
  const doc = createBlankDocument('OverkillHidden');
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: 'OFF', visible: false },
    { ...doc.layers[0], name: 'FROZEN', frozen: true },
  ];
  doc.entities = build(doc);
  return doc;
}

/** HIDEOBJECTS on the given ids, as the user does it. */
function hide(doc: CadDocument, ids: string[]): CadDocument {
  return startCommand('HIDEOBJECTS', doc, new Set(ids)).docPatch!(doc);
}

const visibleIds = (doc: CadDocument) => doc.entities.filter((e) => e.visible !== false && !['OFF', 'FROZEN'].includes(e.layer)).map((e) => e.id);

describe('OVERKILL leaves hidden objects alone (overkill-skjulte-01)', () => {
  it('reproduces finde-fejl O1: two equal lines, one hidden with HIDEOBJECTS, keep the visible line', () => {
    for (const hiddenId of ['a', 'b']) {
      const doc = hide(drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 0, 100)]), [hiddenId]);
      const before = structuredClone(doc);
      const res = startCommand('OVERKILL', doc, new Set());
      expect(res.docPatch, `hidden ${hiddenId}`).toBeUndefined();
      expect(res.outcome?.summary).toBe('No duplicates or overlaps found (1 object checked). 1 hidden object was skipped.');
      expect(res.logs).toEqual(['OVERKILL (whole drawing): No duplicates or overlaps found (1 object checked). 1 hidden object was skipped.']);
      expect(doc).toEqual(before);
      expect(visibleIds(doc)).toEqual(['a', 'b'].filter((id) => id !== hiddenId));
    }
  });

  it('never merges a visible line into a hidden one (hidden 0–100, visible 50–150)', () => {
    for (const order of [['h', 'v'], ['v', 'h']]) {
      const doc = drawing((d) => order.map((id) => (id === 'h' ? line(d, 'h', 0, 100, 0, { visible: false }) : line(d, 'v', 50, 150))));
      const res = overkillDocument(doc);
      expect(res.removedCount + res.mergedCount, order.join()).toBe(0);
      expect(res.doc).toBe(doc);
      expect(res.hiddenSkipped).toBe(1);
    }
  });

  it('skips hidden circles, arcs, points and polylines in either order, for HIDEOBJECTS, layer off and layer frozen', () => {
    const makers = { circle, arc, point, rect };
    const hidings: Array<[string, Partial<CadEntity>]> = [['HIDEOBJECTS', { visible: false }], ['off', { layer: 'OFF' }], ['frozen', { layer: 'FROZEN' }]];
    for (const [type, make] of Object.entries(makers)) {
      for (const [how, hidden] of hidings) {
        for (const hiddenFirst of [true, false]) {
          const doc = drawing((d) => {
            const h = make(d, 'h', hidden);
            const v = make(d, 'v');
            return hiddenFirst ? [h, v] : [v, h];
          });
          const res = overkillDocument(doc);
          const label = `${type} ${how} ${hiddenFirst ? 'first' : 'second'}`;
          expect(res.removedEntities.map((e) => e.id), label).toEqual([]);
          expect(res.doc, label).toBe(doc);
          expect(res.hiddenSkipped, label).toBe(1);
        }
      }
    }
  });

  it('still removes a visible duplicate while a hidden third copy stays untouched', () => {
    const doc = drawing((d) => [line(d, 'h', 0, 100, 0, { visible: false }), line(d, 'v1', 0, 100), line(d, 'v2', 0, 100),
      circle(d, 'ch', { layer: 'FROZEN' }), circle(d, 'c1'), circle(d, 'c2'), text(d, 't', { visible: false }), text(d, 't2', { visible: false })]);
    const before = structuredClone(doc);
    const res = startCommand('OVERKILL', doc, new Set());
    expect(res.outcome?.summary).toBe('Removed 2 duplicates. 2 hidden objects were skipped.');
    expect(res.outcome?.removedEntities?.map((e) => e.id)).toEqual(['v2', 'c2']);
    const next = res.docPatch!(doc);
    expect(next.entities.map((e) => e.id)).toEqual(['h', 'v1', 'ch', 'c1', 't', 't2']);
    expect(next.entities[0]).toBe(doc.entities[0]);
    expect(next.entities[2]).toBe(doc.entities[3]);
    // Undo restores the snapshot taken before the patch: the input drawing is never changed in place.
    expect(doc).toEqual(before);
  });

  it('skips hidden objects inside a selection too, and counts only the skipped hidden ones', () => {
    const doc = drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 0, 100, 0, { visible: false }), line(d, 'c', 0, 100, 5)]);
    const res = startCommand('OVERKILL', doc, new Set(['a', 'b']));
    expect(res.docPatch).toBeUndefined();
    expect(res.logs).toEqual(['OVERKILL (selection, 2 objects): No duplicates or overlaps found (1 object checked). 1 hidden object was skipped.']);
  });
});

describe('OVERKILL compares every style property (one rule for all types)', () => {
  const differences: Array<[string, Partial<CadEntity>]> = [
    ['ACI', { colorAci: 255 }], ['truecolor', { colorTrueColor: true }], ['linetype scale', { ltscale: 2 }],
    ['transparency', { transparency: 0.5 }], ['plot style', { plotStyleName: 'Thin' }], ['annotative', { annotative: true }],
    ['imported Z', { importedZ: 12 }], ['section style', { sectionStyleId: 'S1' }],
  ];
  const makers = { line: (d: CadDocument, id: string, x: Partial<CadEntity>) => line(d, id, 0, 100, 0, x), circle, arc, point, rect };

  it('keeps both objects when one style property differs', () => {
    for (const [type, make] of Object.entries(makers)) {
      for (const [name, diff] of differences) {
        const doc = drawing((d) => [make(d, 'a', {}), make(d, 'b', diff)]);
        const res = overkillDocument(doc);
        expect(res.removedCount + res.mergedCount, `${type} ${name}`).toBe(0);
      }
    }
  });

  it('does not merge overlapping lines that differ in a style property', () => {
    for (const [name, diff] of differences) {
      const doc = drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 50, 150, 0, diff)]);
      expect(overkillDocument(doc).mergedCount, name).toBe(0);
    }
  });

  it('still removes exact twins when all properties match', () => {
    for (const [type, make] of Object.entries(makers)) {
      const doc = drawing((d) => [make(d, 'a', { colorAci: 3, ltscale: 2, transparency: 0.2 }), make(d, 'b', { colorAci: 3, ltscale: 2, transparency: 0.2 })]);
      expect(overkillDocument(doc).removedEntities.map((e) => e.id), type).toEqual(['b']);
    }
  });
});

describe('OVERKILL keeps associations (group, link, nesting, CAM, cut list, array, slot)', () => {
  const associations: Array<[string, Partial<CadEntity>]> = [
    ['group', { groupId: 'g1' }], ['hyperlink', { url: 'https://example.com' }],
    ['nesting', { nestCopy: { run: 'n1', role: 'part', sourceIds: ['x'] } }],
    ['CAM', { camKerf: { sourceId: 'x', width: 0.2, sourceSig: 's', pathSig: 'p', outer: true } }],
    ['cut list', { cutListMeta: { partName: 'Side' } }], ['array', { arrayMeta: { kind: 'rect', sourceIds: ['x'] } as never }],
  ];
  const makers = { line: (d: CadDocument, id: string, x: Partial<CadEntity>) => line(d, id, 0, 100, 0, x), circle, arc, point, rect };

  it('neither removes the associated twin nor removes a plain twin in favour of it', () => {
    for (const [type, make] of Object.entries(makers)) {
      for (const [name, assoc] of associations) {
        for (const assocFirst of [true, false]) {
          const doc = drawing((d) => (assocFirst ? [make(d, 'a', assoc), make(d, 'b', {})] : [make(d, 'b', {}), make(d, 'a', assoc)]));
          const res = overkillDocument(doc);
          expect(res.removedCount + res.mergedCount, `${type} ${name} ${assocFirst}`).toBe(0);
        }
      }
    }
  });

  it('never extends a grouped line by merging an overlapping line into it', () => {
    const doc = drawing((d) => [line(d, 'a', 0, 100, 0, { groupId: 'g1' }), line(d, 'b', 50, 150)]);
    expect(overkillDocument(doc).doc).toBe(doc);
  });

  it('keeps a line that a dimension, constraint, array or CAM toolpath refers to', () => {
    const refs: Array<[string, (d: CadDocument) => void]> = [
      ['constraint', (d) => { d.constraints = [{ id: 'k', category: 'geometric', kind: 'horizontal', entityIds: ['b'] } as never]; }],
      ['dimension', (d) => { d.entities.push({ ...base(d, 'dim'), type: 'dimension', assocRef1: { entityId: 'b' } } as never); }],
      ['kerf source', (d) => { d.entities.push(rect(d, 'k', { camKerf: { sourceId: 'b', width: 0.2, sourceSig: 's', pathSig: 'p', outer: true } })); }],
      ['array source', (d) => { d.entities.push(rect(d, 'r', { arrayMeta: { kind: 'rect', sourceIds: ['b'] } as never })); }],
    ];
    for (const [name, link] of refs) {
      const doc = drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 0, 100)]);
      link(doc);
      expect(overkillDocument(doc).removedEntities.map((e) => e.id), name).not.toContain('b');
    }
  });
});

describe('Other OVERKILL callers with hidden objects', () => {
  it('Geometry Doctor removes no hidden line, also when it lies on a visible polyline edge', () => {
    const doc = drawing((d) => [rect(d, 'r'), line(d, 'edge', 0, 40, 0, { visible: false }),
      line(d, 'h1', 0, 100, 50, { layer: 'OFF' }), line(d, 'v1', 0, 100, 50)]);
    const report = runGeometryDoctor(doc);
    expect(report.removedIds).toEqual([]);
    for (const id of ['edge', 'h1', 'v1']) expect(report.doc.entities.find((e) => e.id === id), id).toEqual(doc.entities.find((e) => e.id === id));
  });

  it('export cleanup leaves hidden twins in the drawing', () => {
    const doc = drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 0, 100, 0, { visible: false }), circle(d, 'c', { layer: 'FROZEN' }), circle(d, 'c2')]);
    const plan = planExportCleanup(doc);
    expect(plan.doc.entities.map((e) => e.id)).toEqual(['a', 'b', 'c', 'c2']);
    expect(plan.counts.duplicates + plan.counts.overlaps).toBe(0);
  });

  it('the agent check reports the hidden objects it skipped', () => {
    const doc = drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 0, 100, 0, { visible: false }), line(d, 'c', 0, 100), line(d, 'd', 0, 100)]);
    const res = runOverkillCheck(doc, 1e-3, true);
    expect(res.data.removedCount).toBe(2);
    expect(res.data.hiddenSkipped).toBe(1);
    expect(res.summary).toBe('Overkill removed 2 duplicate(s) and merged 0 collinear segment(s). Skipped 1 hidden object(s).');
    expect(res.doc.entities.map((e) => e.id)).toEqual(['a', 'b']);
    const clean = runOverkillCheck(drawing((d) => [line(d, 'a', 0, 100), line(d, 'b', 0, 100, 0, { visible: false })]), 1e-3, false);
    expect(clean.summary).toBe('Overkill clean: no duplicate or collinear overlapping entities found. Skipped 1 hidden object(s).');
  });
});

describe('OVERKILL hidden-objects message in all 13 languages', () => {
  const others = SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en');
  beforeAll(async () => {
    await Promise.all(others.map((l) => loadAppLanguage(l)));
  });

  it('writes singular and plural in English and Danish', () => {
    expect(overkillSummary(1, 0, 3, 'en', 1)).toBe('Removed 1 duplicate. 1 hidden object was skipped.');
    expect(overkillSummary(0, 2, 3, 'en', 4)).toBe('Merged 2 overlapping lines. 4 hidden objects were skipped.');
    expect(overkillSummary(1, 0, 3, 'da', 1)).toBe('Fjernede 1 dublet. 1 skjult objekt blev sprunget over.');
    expect(overkillSummary(0, 0, 3, 'da', 2)).toBe('Ingen dubletter eller overlap fundet (3 objekter kontrolleret). 2 skjulte objekter blev sprunget over.');
    expect(overkillSummary(1, 0, 3, 'en', 0)).toBe('Removed 1 duplicate.');
  });

  it('translates the history line and the outcome-bar summary with the hidden count', () => {
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    const lines = [
      'OVERKILL (whole drawing): Removed 2 duplicates. 3 hidden objects were skipped.',
      'OVERKILL (selection, 4 objects): No duplicates or overlaps found (3 objects checked). 1 hidden object was skipped.',
      'Removed 1 duplicate and merged 2 overlapping lines. 7 hidden objects were skipped.',
      'No duplicates or overlaps found (1 object checked). 1 hidden object was skipped.',
    ];
    for (const lang of others) {
      for (const en of lines) {
        const shown = commandHistoryLine(en, lang);
        expect(shown, `${lang}: ${en}`).not.toBe(en);
        expect(shown, `${lang}: ${en} → ${shown}`).not.toMatch(/\b(hidden|skipped|duplicates?|objects|checked|was|were)\b/);
        for (const n of en.match(/\d+/g) ?? []) expect(shown, `${lang}: ${en} → ${shown}`).toContain(n);
      }
    }
    expect(commandHistoryLine(lines[0], 'da')).toBe('OVERKILL (hele tegningen): Fjernede 2 dubletter. 3 skjulte objekter blev sprunget over.');
  });
});
