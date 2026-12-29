import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadEntity } from '@core/index';
import { getAiLaserPreset, prepareAiForLaser } from './aiToLaser';
import { applyLaserHealPlan, createLaserHealPlan, laserHealFindings } from './laserHeal';

// laser-heal-ux-01: »Removed N doubled lines« counts lines the user can find in the drawing — not the pieces the
// cleaner splits doubled lines into — and does not move with the order or direction the lines were drawn in.
const base = { color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true } as const;
const line = (x1: number, y1: number, x2: number, y2: number, layer = 'CUT'): CadEntity =>
  ({ id: createId(), type: 'line', layer, ...base, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
const poly = (pts: Array<[number, number]>, closed: boolean, layer = 'CUT'): CadEntity =>
  ({ id: createId(), type: 'polyline', layer, ...base, closed, vertices: pts.map(([x, y]) => ({ x, y })) }) as CadEntity;
const circle = (x: number, y: number, r: number, layer = 'CUT'): CadEntity =>
  ({ id: createId(), type: 'circle', layer, ...base, center: { x, y }, radius: r }) as CadEntity;
const docOf = (es: CadEntity[]) => {
  const d = createBlankDocument('G', 'mm');
  d.entities = es;
  return d;
};
/** Same lines in another order, some drawn the other way round (seeded, so the test is repeatable). */
function scramble(es: CadEntity[], seed: number): CadEntity[] {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const out = es.map((e) => (e.type === 'line' && rnd() < 0.5 ? ({ ...e, p1: e.p2, p2: e.p1 } as CadEntity) : e));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
const square = () => [line(0, 0, 200, 0), line(200, 0, 200, 120), line(200, 120, 0, 120), line(0, 120, 0, 0)];
const doubled = (es: CadEntity[], heal = false) =>
  prepareAiForLaser(docOf(es), heal ? applyLaserHealPlan(getAiLaserPreset('auto'), createLaserHealPlan(0.15)) : getAiLaserPreset('auto'))
    .stats.duplicatesRemoved;

describe('doubled lines are counted as the user drew them', () => {
  it('a copy of an edge plus a short piece on it are 2 lines, in any order', () => {
    const es = () => [...square(), line(0, 0, 200, 0), line(50, 0, 150, 0)];
    for (let seed = 1; seed <= 25; seed++) expect(doubled(scramble(es(), seed))).toBe(2);
  });

  it('the same with small gaps in the outline that the cleaner closes first', () => {
    const es = () => [line(0, 0, 200, 0), line(200, 0.15, 200, 120), line(200, 120, 0.3, 120), line(0, 120, 0, 0.5), line(0, 0, 200, 0), line(50, 0, 150, 0)];
    for (let seed = 1; seed <= 25; seed++) expect(doubled(scramble(es(), seed), true)).toBe(2);
  });

  it('a plate with a doubled edge, a piece on it and a doubled window counts 3, and the plan agrees', () => {
    const win = (): CadEntity => poly([[140, 70], [180, 70], [180, 100], [140, 100]], true);
    const es = [...square(), line(0, 0, 200, 0), line(50, 0, 150, 0), win(), win(), circle(12, 12, 2.5), circle(188, 108, 2.5)];
    const r = prepareAiForLaser(docOf(es), applyLaserHealPlan(getAiLaserPreset('auto'), createLaserHealPlan(0.15)));
    expect(r.stats.duplicatesRemoved).toBe(3);
    expect(laserHealFindings(r).duplicates).toBe(3 + r.stats.mergedOverlapGroups);
    expect(r.notes.some((n) => /Removed 3 lines that were drawn twice or on top of others\./.test(n))).toBe(true);
  });

  it('a whole square drawn twice is 4 doubled lines', () => {
    expect(doubled([...square(), ...square()])).toBe(4);
  });

  it('a closed outline with its 4 edges drawn again as lines is 4 doubled lines', () => {
    expect(doubled([poly([[0, 0], [200, 0], [200, 120], [0, 120]], true), ...square()])).toBe(4);
  });

  it('two boxes that only share an edge have no doubled lines', () => {
    const box = (x: number) => poly([[x, 0], [x + 50, 0], [x + 50, 40], [x, 40]], true);
    expect(doubled([box(0), box(50)])).toBe(0);
  });

  it('one doubled line gives the singular note', () => {
    const r = prepareAiForLaser(docOf([...square(), line(0, 0, 200, 0)]), getAiLaserPreset('auto'));
    expect(r.stats.duplicatesRemoved).toBe(1);
    expect(r.notes.some((n) => /Removed 1 line that was drawn twice or on top of another\./.test(n))).toBe(true);
  });
});
