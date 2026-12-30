import { describe, expect, it } from 'vitest';
import {
  cloneEntitySetWithRemap,
  createBlankDocument,
  makeBaseProps,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
} from '@core/index';
import { dist, pt } from '@geom/index';
import { scaleEntityForUnits } from '../core/pasteUnits';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { applyKerfToolpathPlan, getKerfPaths, planKerfToolpaths } from './camOps';
import { kerfWidthMatches } from './kerfValidation';
import { laserCleanCamBlocker, laserCamOutputBlocker, unsafeNestSheetKerf, nestSheetsStaleKerf, refreshStaleKerfToolpaths, staleKerfToolpaths } from './kerfCutFile';
import { nestSheetsOnlyDoc } from './nestExport';
import { nestParts2D } from './nestingEngine';

const MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** 100 × 50 mm plate with a Ø20 hole, in `units`. */
function plate(units: CadUnit = 'mm'): CadDocument {
  const k = 1 / MM[units];
  const d = createBlankDocument('Plate', units);
  const b = makeBaseProps(d);
  d.entities.push(
    { ...b, id: 'P', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100 * k, 0), pt(100 * k, 50 * k), pt(0, 50 * k)] },
    { ...b, id: 'H', type: 'circle', center: pt(50 * k, 25 * k), radius: 10 * k },
  );
  return d;
}

const withKerf = (d: CadDocument, widthMm: number, ids = ['P', 'H']) =>
  applyKerfToolpathPlan(d, planKerfToolpaths(d, ids, widthMm / MM[d.settings.units]));

const moveEntity = (d: CadDocument, id: string, dx: number, dy = 0): CadDocument => ({
  ...d,
  entities: d.entities.map((e) => (e.id === id ? translateEntity(e, dx, dy) : e)),
});

/** Distance (mm) from the hole's toolpath to the hole, measured on the toolpath itself. */
function holeOffsetMm(d: CadDocument, holeId = 'H'): number {
  const hole = d.entities.find((e) => e.id === holeId)!;
  const path = d.entities.find((e) => e.camKerf?.sourceId === holeId)!;
  if (hole.type !== 'circle' || path.type !== 'circle') throw new Error('circle expected');
  return (hole.radius - path.radius + dist(hole.center, path.center)) * MM[d.settings.units];
}

describe('laser and agent exports with CAM paths', () => {
  it('blocks current, partial, moved and orphaned paths even after reopening', () => {
    const full = withKerf(plate(), 3);
    const partial = withKerf(plate(), 3, ['H']);
    const stale = moveEntity(full, 'P', 2);
    const orphan = { ...full, entities: full.entities.filter(e => e.id !== 'H') };
    for (const original of [full, partial, stale, orphan]) {
      const doc = deserializeProject(serializeProject(original));
      const before = structuredClone(doc);
      expect(laserCamOutputBlocker(doc, 'en')).toMatch(/CAM.*twice/);
      expect(doc).toEqual(before);
    }
  });

  it('checks the full Laser Clean input before automatic filtering, except for an explicit subset', () => {
    const doc = deserializeProject(serializeProject(withKerf(plate(), 3)));
    const all = new Set(doc.entities.map((e) => e.id));
    for (const selection of [undefined, new Set<string>(), all, new Set(['missing'])]) {
      expect(laserCleanCamBlocker(doc, 'en', selection)).toMatch(/CAM/);
    }
    expect(laserCleanCamBlocker(doc, 'en', new Set(['H']))).toBeNull();
    expect(laserCleanCamBlocker(plate(), 'en', new Set())).toBeNull();
  });

  it('detects moved and legacy paths without blocking an unused layer or block', () => {
    const doc = withKerf(plate(), 3);
    const path = doc.entities.find(e => e.camKerf)!;
    doc.entities = doc.entities.filter(e => !e.camKerf);
    const insert: CadEntity = { ...makeBaseProps(doc), id: 'B', type: 'insert', blockName: 'part',
      position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    doc.blocks.part = { name: 'part', basePoint: pt(0, 0), entities: [insert, { ...path, layer: '0', visible: false }] };
    expect(laserCamOutputBlocker(doc, 'en')).toBeNull();
    doc.entities.push(insert);
    expect(laserCamOutputBlocker(doc, 'en')).toMatch(/CAM/);
    doc.blocks.part.entities = [insert];
    expect(laserCamOutputBlocker(doc, 'en')).toBeNull();
    doc.entities.push({ ...path, camKerf: undefined, layer: 'cam_kerf' });
    expect(laserCamOutputBlocker(doc, 'en')).toMatch(/CAM/);
  });
});

describe('kerf-foraeldet-skaerefil-01: a cut file never uses an out-of-date kerf toolpath', () => {
  for (const units of ['mm', 'in'] as const) {
    it(`[${units}] current toolpaths: no block, also after .f2d save + reopen`, () => {
      const d = withKerf(plate(units), 3);
      expect(staleKerfToolpaths(d)).toEqual([]);
      const reopened = deserializeProject(serializeProject(d));
      expect(staleKerfToolpaths(reopened)).toEqual([]);
    });

    it(`[${units}] an edge moved 0.01 mm makes exactly that toolpath out of date; one click makes it again`, () => {
      const d = withKerf(plate(units), 3);
      const moved = moveEntity(d, 'H', 0.01 / MM[units]);
      const stale = staleKerfToolpaths(moved);
      expect(stale).toHaveLength(1);
      expect(stale[0].sourceId).toBe('H');
      // Also after .f2d save + reopen
      expect(staleKerfToolpaths(deserializeProject(serializeProject(moved)))).toHaveLength(1);
      const fixed = refreshStaleKerfToolpaths(moved, stale);
      expect(fixed.updated).toBe(1);
      expect(fixed.removed).toBe(0);
      expect(staleKerfToolpaths(fixed.doc)).toEqual([]);
      expect(holeOffsetMm(fixed.doc)).toBeCloseTo(1.5, 9);
      // The outer toolpath was current and is kept as it was.
      const outer = (x: CadDocument) => x.entities.find((e) => e.camKerf?.sourceId === 'P');
      expect(outer(fixed.doc)).toBe(outer(moved));
    });

    it(`[${units}] Ø3 → Ø3.01 cutter: the 0.001 mm width rule never lets a 0.01 mm change through`, () => {
      const d = withKerf(plate(units), 3);
      const w = [...getKerfPaths(d).values()][0].width;
      expect(kerfWidthMatches(w, 3 / MM[units], units)).toBe(true);
      expect(kerfWidthMatches(w, 3.01 / MM[units], units)).toBe(false);
      // The old 1 % file rule let it through: that is the reported bug.
      expect(Math.abs(w - 3.01 / MM[units]) > Math.max((3.01 / MM[units]) * 0.01, 1e-9)).toBe(false);
      // Made again for Ø3.01, the toolpath is offset 1.505 mm.
      const again = withKerf(d, 3.01);
      expect(holeOffsetMm(again)).toBeCloseTo(1.505, 9);
    });

    it(`[${units}] copy to another drawing keeps current toolpaths current`, () => {
      const d = withKerf(plate('mm'), 3);
      const f = 1 / MM[units];
      const copies = cloneEntitySetWithRemap(d.entities, (e) => scaleEntityForUnits(e, f));
      const target = createBlankDocument('Target', units);
      const pasted: CadDocument = { ...target, layers: d.layers, entities: copies };
      expect(staleKerfToolpaths(pasted)).toEqual([]);
      const edited = moveEntity(pasted, copies.find((e) => e.type === 'circle' && !e.camKerf)!.id, 0.01 / MM[units]);
      expect(staleKerfToolpaths(edited)).toHaveLength(1);
    });
  }

  it('a toolpath of a deleted outline is out of date and is removed by the one click', () => {
    const d = withKerf(plate(), 3);
    const gone: CadDocument = { ...d, entities: d.entities.filter((e) => e.id !== 'H') };
    const stale = staleKerfToolpaths(gone);
    expect(stale).toHaveLength(1);
    expect(stale[0].sourceId).toBeNull();
    const fixed = refreshStaleKerfToolpaths(gone, stale);
    expect(fixed).toMatchObject({ updated: 0, removed: 1 });
    expect(fixed.doc.entities.filter((e) => e.camKerf)).toHaveLength(1);
  });

  it('a hole that became a part (the other side of the line) is out of date', () => {
    const d = withKerf(plate(), 3, ['H']);
    // Without the plate the Ø20 circle is a part: its toolpath was offset inwards and must not be cut.
    const noPlate: CadDocument = { ...d, entities: d.entities.filter((e) => e.id !== 'P') };
    expect(staleKerfToolpaths(noPlate).map((s) => s.sourceId)).toEqual(['H']);
  });
});

describe('kerf-foraeldet-skaerefil-01: sheet files after NEST', () => {
  const nested = () => {
    const src = plate();
    const n = nestParts2D(src, ['P', 'H'], { sheetWidth: 300, sheetHeight: 200, sheetMargin: 10, spacing: 5 }).doc;
    const ids = n.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    return applyKerfToolpathPlan(n, planKerfToolpaths(n, ids, 3));
  };
  const packedHole = (d: CadDocument) => d.entities.find((e) => e.type === 'circle' && e.nestCopy?.role === 'part')!;

  it('blocks current, partial, hidden, and unlinked sheet paths before conversion', () => {
    const d = nested();
    expect(unsafeNestSheetKerf(d)).toBe(true);
    const plain = { ...d, entities: d.entities.filter(e => !e.camKerf) };
    const path = d.entities.find(e => e.camKerf)!;
    for (const e of [path, { ...path, visible: false }, { ...path, camKerf: undefined },
      { ...path, camKerf: { ...path.camKerf!, sourceId: 'missing', sourceIds: ['missing'] } }]) {
      expect(unsafeNestSheetKerf({ ...plain, entities: [...plain.entities, e] })).toBe(true);
    }
    expect(unsafeNestSheetKerf(plain)).toBe(false);
    expect(unsafeNestSheetKerf(withKerf(plain, 3, ['P']))).toBe(false);
    expect(unsafeNestSheetKerf(nestSheetsOnlyDoc(d))).toBe(true);
  });

  it('preserves ordinary packed parts and markings', () => {
    const d = nested();
    const entities = d.entities.filter(e => !e.camKerf);
    const hole = packedHole(d);
    const mark = { ...hole, id: 'mark', nestCopy: { ...hole.nestCopy!, mark: true } };
    const plain = { ...d, entities: [...entities, mark] };
    expect(unsafeNestSheetKerf(plain)).toBe(false);
    const sheets = nestSheetsOnlyDoc(plain);
    expect(sheets.entities.map(e => e.id).sort()).toEqual([hole.id, 'mark',
      entities.find(e => e.type === 'polyline' && e.nestCopy?.role === 'part')!.id].sort());
  });

  it('refreshes the moved hole in the drawing while sheet export remains blocked', () => {
    const d = nested();
    const hole = packedHole(d);
    const edited = moveEntity(d, hole.id, 0.01);
    const stale = nestSheetsStaleKerf(edited);
    expect(stale).toHaveLength(1);
    expect(unsafeNestSheetKerf(edited)).toBe(true);
    // Before the fix the sheet file carried the old toolpath, 0.01 mm off the hole.
    const oldFile = nestSheetsOnlyDoc(edited, '_sheets', { stripLayouts: true });
    const oldPath = oldFile.entities.find((e) => e.camKerf?.sourceId === hole.id) as CadEntity & { center: { x: number } };
    const oldHole = oldFile.entities.find((e) => e.id === hole.id) as CadEntity & { center: { x: number } };
    expect(Math.abs(oldHole.center.x - oldPath.center.x)).toBeCloseTo(0.01, 9);
    const fixed = refreshStaleKerfToolpaths(edited, stale).doc;
    expect(nestSheetsStaleKerf(fixed)).toEqual([]);
    expect(unsafeNestSheetKerf(fixed)).toBe(true);
    const file = nestSheetsOnlyDoc(fixed, '_sheets', { stripLayouts: true });
    const path = file.entities.find((e) => e.camKerf?.sourceId === hole.id) as CadEntity & { center: { x: number }; radius: number };
    const h = file.entities.find((e) => e.id === hole.id) as CadEntity & { center: { x: number }; radius: number };
    expect(Math.abs(h.center.x - path.center.x)).toBeLessThan(1e-9);
    expect(h.radius - path.radius).toBeCloseTo(1.5, 9);
  });

  it('a toolpath of an original (not on a sheet) never blocks the sheet file', () => {
    const d = nested();
    const src = withKerf(d, 3, ['P']);
    const edited = moveEntity(src, 'P', 0.01);
    expect(staleKerfToolpaths(edited).length).toBeGreaterThan(0);
    expect(nestSheetsStaleKerf(edited)).toEqual([]);
  });
});
