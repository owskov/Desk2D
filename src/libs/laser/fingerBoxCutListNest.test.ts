/**
 * kasse-skaereliste-nest-01: a box from the Box Maker keeps its plate names, thickness, sizes and grain all the
 * way through the cut list and nesting. A 6 mm box with lid, inside 240 × 160 × 100 mm, kerf 0.15 mm.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, mirrorEntity, rotateEntity, type CadDocument, type PolylineEntity } from '@core/index';
import { generateWoodworkingCutList } from '@niche/nicheOps';
import { extractNestableParts, grainRotationsDeg, nestParts2D } from '@cam/nestingEngine';
import { buildFingerBox, defaultFingerBoxParams, fingerBoxEntities } from './fingerBox';

const NAMES = { bottom: 'Bund', top: 'Låg', front: 'Forside', back: 'Bagside', left: 'Venstre side', right: 'Højre side' } as const;

function boxDoc(units: 'mm' | 'in' = 'mm', fixedGrain = true): CadDocument {
  const doc = createBlankDocument('kasse', units);
  const p = units === 'mm'
    ? { ...defaultFingerBoxParams('mm'), width: 240, depth: 160, height: 100, thickness: 6, kerf: 0.15, fingerWidth: 12, fixedGrain }
    : { ...defaultFingerBoxParams('in'), width: 9, depth: 6, height: 4, thickness: 0.25, kerf: 0.006, fingerWidth: 0.5, fixedGrain };
  const result = buildFingerBox(p, units);
  expect(result.ok).toBe(true);
  doc.entities.push(...fingerBoxEntities(result, doc, { x: 0, y: 0 }, { names: NAMES }));
  return doc;
}

describe('FINGERBOX → CUTLIST → NEST (kasse-skaereliste-nest-01)', () => {
  it('names every plate as the dialog does, in the cut list and in nesting', () => {
    const doc = boxDoc();
    const list = generateWoodworkingCutList(doc);
    expect(list.rows.map((r) => r.partName).sort()).toEqual(Object.values(NAMES).sort());
    const parts = extractNestableParts(doc, doc.entities.map((e) => e.id)).parts;
    expect(parts.map((p) => p.partName).sort()).toEqual(Object.values(NAMES).sort());
  });

  it('keeps the box thickness and leaves an unknown material open (never a silent Plywood 18)', () => {
    const doc = boxDoc();
    const list = generateWoodworkingCutList(doc);
    expect(list.rows.every((r) => r.thicknessMm === 6)).toBe(true);
    expect(list.rows.every((r) => r.material === '')).toBe(true);
    expect(list.thicknessMm).toBe(6);
    expect(list.material).toBe('');
  });

  it('lists the finished size and the cut size (kerf added once) separately', () => {
    const doc = boxDoc();
    const bottom = generateWoodworkingCutList(doc).rows.find((r) => r.partName === 'Bund')!;
    // Outside 252 × 172: the finished plate, and the path the beam follows (kerf / 2 on every side).
    expect([bottom.finishedLength, bottom.finishedWidth]).toEqual([252, 172]);
    expect([bottom.length, bottom.width]).toEqual([252.15, 172.15]);
    expect(bottom.kerfMm).toBe(0.15);
  });

  it('never turns a plate with fixed grain 90° in nesting, and says why when it cannot fit', () => {
    const doc = boxDoc();
    const ids = doc.entities.map((e) => e.id);
    // Default rotation (90° steps) on a sheet where turning the long plates would pack tighter.
    const res = nestParts2D(doc, ids, { sheetWidth: 600, sheetHeight: 400, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270] });
    expect(res.placedCount).toBe(6);
    expect(res.placements.every((pl) => pl.rotationDeg % 180 === 0)).toBe(true);
    // A sheet too narrow for the 252 mm plates lying along the grain: not rotated, reported with the reason.
    const narrow = nestParts2D(doc, ids, { sheetWidth: 200, sheetHeight: 600, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270] });
    expect(narrow.placements.every((pl) => pl.rotationDeg % 180 === 0)).toBe(true);
    expect(narrow.unplacedIds.length).toBeGreaterThan(0);
    expect(Object.values(narrow.unplacedReasons).join(' ')).toMatch(/grain/i);
  });

  it('lays a fixed grain parallel to the sheet grain: 0° parts 0/180, 90° parts 90/270, on the same sheet', () => {
    const doc = boxDoc();
    // A copy of the bottom plate turned 90° in the drawing: its grain turns with it.
    const bottom = doc.entities.find((e) => e.cutListMeta?.partName === 'Bund') as PolylineEntity;
    const turned = { ...rotateEntity(bottom, { x: 0, y: 0 }, Math.PI / 2), id: 'turned', cutListMeta: { ...rotateEntity(bottom, { x: 0, y: 0 }, Math.PI / 2).cutListMeta, partName: 'Bund drejet' } };
    expect(turned.cutListMeta?.grainAngleDeg).toBe(90);
    doc.entities.push(turned);
    const ids = doc.entities.map((e) => e.id);
    for (const sheetGrain of ['x', 'y'] as const) {
      const res = nestParts2D(doc, ids, { sheetWidth: 900, sheetHeight: 900, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270], sheetGrain });
      expect(res.placedCount).toBe(7);
      expect(res.grainLockedPartIds).toHaveLength(7);
      for (const pl of res.placements) {
        const own = pl.partLabel === 'Bund drejet' ? 90 : 0;
        // The grain on the sheet = own grain + turn; parallel to the sheet grain (folded to 0–180°).
        expect(((own + pl.rotationDeg) % 180 + 180) % 180).toBe(sheetGrain === 'x' ? 0 : 90);
      }
      // The packed copies carry the grain they now have on the sheet.
      const copies = res.addedEntities.filter((e) => e.nestCopy?.role === 'part' && e.cutListMeta);
      expect(copies.length).toBe(7);
      expect(copies.every((e) => e.cutListMeta!.grainAngleDeg === (sheetGrain === 'x' ? 0 : 90))).toBe(true);
    }
    expect(grainRotationsDeg(30, 'x')).toEqual([330, 150]);
    expect(grainRotationsDeg(0, 'y')).toEqual([90, 270]);
  });

  it('mirrors the grain with the part', () => {
    const doc = boxDoc();
    const plate = doc.entities[0] as PolylineEntity;
    const tilted = { ...plate, cutListMeta: { ...plate.cutListMeta, grainAngleDeg: 30 } };
    expect(mirrorEntity(tilted, { x: 0, y: 0 }, { x: 0, y: 10 }).cutListMeta?.grainAngleDeg).toBe(150);
    expect(rotateEntity(tilted, { x: 5, y: 5 }, Math.PI).cutListMeta?.grainAngleDeg).toBe(30);
  });

  it('the user\'s own rotation on a row wins over the grain', () => {
    const doc = boxDoc();
    const ids = doc.entities.map((e) => e.id);
    const parts = extractNestableParts(doc, ids).parts;
    const res = nestParts2D(doc, ids, { sheetWidth: 200, sheetHeight: 600, spacing: 5, sheetMargin: 5, partRotationsDeg: Object.fromEntries(parts.map((p) => [p.id, [90]])) });
    expect(res.placedCount).toBe(6);
    expect(res.grainLockedPartIds).toBeUndefined();
  });

  it('a box without fixed grain nests freely as before', () => {
    const doc = boxDoc('mm', false);
    expect(doc.entities.every((e) => e.cutListMeta?.grainAngleDeg === undefined)).toBe(true);
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), { sheetWidth: 200, sheetHeight: 600, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270] });
    expect(res.placedCount).toBe(6);
    expect(res.grainLockedPartIds).toBeUndefined();
  });

  it('keeps names, thickness, finished and cut sizes in inches', () => {
    const doc = boxDoc('in');
    const list = generateWoodworkingCutList(doc);
    const bottom = list.rows.find((r) => r.partName === 'Bund')!;
    // Outside 9.5 × 6.5 in; the cut path adds the 0.006 in kerf once.
    expect(bottom.thicknessMm).toBe(6.35);
    expect([bottom.finishedLength, bottom.finishedWidth]).toEqual([241.3, 165.1]);
    expect([bottom.length, bottom.width]).toEqual([241.45, 165.25]);
    expect(bottom.kerfMm).toBe(0.152);
  });
});
