/**
 * Laser-Heal (F-002) meets laser-lagnavne (layer names in all 13 app languages): Laser-Heal reads a layer's role
 * from the same shared decision as Laser Clean and 2D Nesting (`layerRoles.ts`), never from a list of its own.
 * An engraving layer named in Spanish, German or Turkish is engraved: no Laser-Heal rule closes its gaps, deletes its
 * strokes or treats it as a cut contour for the kerf rules. A layer whose name says nothing gets the same answer —
 * and the same question — with Laser-Heal on and off. Synthetic fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadDocument, type CadEntity } from '@core/index';
import { getAiLaserPreset, prepareAiForLaser, type AiLaserOptions, type AiLaserResult } from './aiToLaser';
import { applyLaserHealPlan, createLaserHealPlan, laserHealFindings } from './laserHeal';
import { layerRoleByName } from './layerRoles';

const base = { color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true } as const;
const pl = (layer: string, pts: Array<[number, number]>, closed = true): CadEntity =>
  ({ id: createId(), type: 'polyline', layer, ...base, closed, vertices: pts.map(([x, y]) => ({ x, y })) }) as CadEntity;
const ln = (layer: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
  ({ id: createId(), type: 'line', layer, ...base, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
const ci = (layer: string, x: number, y: number, r: number): CadEntity =>
  ({ id: createId(), type: 'circle', layer, ...base, center: { x, y }, radius: r }) as CadEntity;

/** Everything Laser-Heal repairs on a cut layer: a 0.2 mm gap, dust, a micro hole, a thin slit and a sharp corner. */
function flaws(layer: string): CadEntity[] {
  return [
    ln(layer, 10, 10, 30, 10),
    ln(layer, 30.2, 10, 50, 10),
    pl(layer, [[60, 10], [60.1, 10], [60.1, 10.1], [60, 10.1]]),
    ci(layer, 70, 30, 0.15),
    pl(layer, [[10, 40], [40, 40], [40, 40.1], [10, 40.1]]),
    pl(layer, [[50, 40], [80, 42], [50, 44]]),
  ];
}

function plateWith(layer: string): CadDocument {
  const doc = createBlankDocument('Lagnavne', 'mm');
  for (const name of ['Plate', layer]) doc.layers.push({ ...doc.layers[0], name });
  doc.entities = [pl('Plate', [[0, 0], [100, 0], [100, 60], [0, 60]]), ...flaws(layer)];
  return doc;
}

const healOn = (): AiLaserOptions => ({ ...applyLaserHealPlan(getAiLaserPreset('auto'), createLaserHealPlan()), laserHeal: true });
const healOff = (): AiLaserOptions => getAiLaserPreset('auto');
/** Output geometry (type and points), so two runs and the drawing can be compared. */
const shapes = (list: readonly CadEntity[]) =>
  list.map((e) => {
    const g = e as unknown as Record<string, unknown>;
    return { type: e.type, p1: g.p1, p2: g.p2, center: g.center, radius: g.radius, closed: g.closed, vertices: g.vertices };
  });
const roleOf = (r: AiLaserResult, name: string) => r.layers.find((l) => l.name === name);

describe('Laser-Heal uses the shared layer-name decision (laser-lagnavne, bank-f-002-06)', () => {
  for (const name of ['GRABADO', 'Gravur', 'GRAVÜR']) {
    it(`an engraving layer named ${name} is engraved: no gap closed, no stroke deleted, no kerf rule as a cut contour`, () => {
      const doc = plateWith(name);
      const on = prepareAiForLaser(doc, healOn());
      const off = prepareAiForLaser(doc, healOff());
      expect(roleOf(on, name)?.autoRole).toBe('engrave');
      expect(roleOf(on, name)?.effectiveRole).toBe('engrave');
      // All six marks are engraved as drawn: the two strokes stay apart, dust, hole, slit and corner are kept.
      expect(on.engraveEntities).toHaveLength(6);
      expect(shapes(on.engraveEntities)).toEqual(shapes(off.engraveEntities));
      expect(shapes(on.engraveEntities)).toEqual(shapes(flaws(name)));
      expect(on.cutEntities).toHaveLength(1);
      expect(on.scoreEntities).toHaveLength(0);
      // Laser-Heal found and repaired nothing: every count is the same as without it.
      expect(on.stats).toEqual(off.stats);
      expect(on.stats.microHolesRemoved ?? 0).toBe(0);
      expect(on.stats.slitsToScore ?? 0).toBe(0);
      expect(on.stats.duplicatesRemoved).toBe(0);
      expect(Object.values(laserHealFindings(on)).every((n) => n === 0)).toBe(true);
    });
  }

  it('the same flaws on a cut layer are repaired (the guard: the rules are really on)', () => {
    const doc = plateWith('Art');
    const on = prepareAiForLaser(doc, healOn());
    expect(roleOf(on, 'Art')?.autoRole).toBe('cut');
    expect(on.stats.microHolesRemoved).toBeGreaterThan(0);
    expect(on.stats.slitsToScore).toBe(1);
    expect(on.engraveEntities).toHaveLength(0);
  });

  it('a layer whose name says nothing is cut with Laser-Heal on and off, and Laser Clean and Nesting ask about it', () => {
    const name = 'XYZ-42';
    const doc = plateWith(name);
    const on = prepareAiForLaser(doc, healOn());
    const off = prepareAiForLaser(doc, healOff());
    // The studio shows the same layer row both ways: »Auto (CUT)«, the question the user answers with the role list.
    expect(on.layers).toEqual(off.layers);
    expect(roleOf(on, name)).toMatchObject({ autoRole: 'cut', effectiveRole: 'cut' });
    // The shared decision: cut only because nothing in the name said otherwise, so Laser Clean and Nesting ask.
    expect(layerRoleByName(name)).toEqual({ role: 'cut', byName: false });
  });

  it('reads every layer the way Laser Clean and 2D Nesting read it, in all 13 languages', () => {
    const names = [
      'GRABADO', 'Gravur', 'GRAVÜR', 'GRAVERING', 'GRAVYR', 'INCISIONE', 'GRAWEROWANIE', 'GRAVAÇÃO', 'GRAVURE', '雕刻',
      'CORTE', 'Schnitt', 'KESİM', 'SKÆR', 'TAGLIO', 'CIĘCIE', 'SNIJDEN', 'DÉCOUPE', 'XYZ-42',
    ];
    const doc = createBlankDocument('Lagnavne', 'mm');
    for (const name of names) doc.layers.push({ ...doc.layers[0], name });
    doc.entities = names.map((name, i) => pl(name, [[i * 10, 0], [i * 10 + 5, 0], [i * 10 + 5, 5], [i * 10, 5]]));
    for (const options of [healOn(), healOff()]) {
      const r = prepareAiForLaser(doc, options);
      for (const name of names) expect(roleOf(r, name)?.autoRole, name).toBe(layerRoleByName(name).role);
    }
  });
});
