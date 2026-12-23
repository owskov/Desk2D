import { describe, expect, it } from 'vitest';
import { getAiLaserPreset, prepareAiForLaser } from '../libs/laser/aiToLaser';
import { buildStencilFixture, ORDINARY_STENCIL_SPECS } from '../libs/laser/stencilFixtures';
import { aiLaserApplySummary } from './aiLaserSummary';

const spec = (name: string) => ORDINARY_STENCIL_SPECS.find((s) => s.name === name)!;

describe('AI → Laser "Apply to Drawing" summary', () => {
  it('says so when islands are still loose, instead of only reporting them as bridged (User Test r2)', () => {
    // "Hold inner islands via neighbours" off: the two middle islands of grid-12 stay loose (beta.35 behaviour).
    const res = prepareAiForLaser(buildStencilFixture(spec('grid-12')).doc, { ...getAiLaserPreset('auto'), holdInnerIslands: false });
    const n = res.stats.floatingIslandsAfter;
    expect(n).toBeGreaterThan(0);
    expect(aiLaserApplySummary(res.stats, false)).toContain(`⚠ ${n} floating inner islands are not held and will drop out when cut.`);
    expect(aiLaserApplySummary(res.stats, true)).toContain(`⚠ ${n} løse indre øer holdes ikke og falder ud ved skæring.`);
    expect(aiLaserApplySummary({ ...res.stats, floatingIslandsAfter: 1 }, false)).toContain('⚠ 1 floating inner island is not held');
    expect(aiLaserApplySummary({ ...res.stats, floatingIslandsAfter: 1 }, true)).toContain('⚠ 1 løs indre ø holdes ikke');
  });

  it('counts only the held islands as bridged when "Hold inner islands" is off (laser-broer-optaelling)', () => {
    // User Test r1 (laser-broer-indre-oeer-01): "12 bridged" and "to hold 12" while 2 of the 12 islands stay loose.
    const res = prepareAiForLaser(buildStencilFixture(spec('grid-12')).doc, { ...getAiLaserPreset('auto'), holdInnerIslands: false });
    expect(res.stats.floatingIslandsBefore).toBe(12);
    expect(res.stats.floatingIslandsAfter).toBe(2);
    expect(res.stats.islandsBridged).toBe(10);
    expect(aiLaserApplySummary(res.stats, false)).toContain('(10 bridged islands');
    expect(aiLaserApplySummary(res.stats, true)).toContain('(10 brobyggede øer');
    expect(res.notes).toContain('Added 17 stencil bridge tabs (2 mm) to hold 10 floating inner islands.');
  });

  it('has no warning on grid-12 when inner islands are held through their neighbours (laser-broer-indre-oeer)', () => {
    const res = prepareAiForLaser(buildStencilFixture(spec('grid-12')).doc, getAiLaserPreset('auto'));
    expect(res.stats.floatingIslandsAfter).toBe(0);
    expect(res.stats.islandsBridged).toBe(12);
    expect(aiLaserApplySummary(res.stats, false)).not.toContain('⚠');
    expect(aiLaserApplySummary(res.stats, false)).toContain('(12 bridged islands');
  });

  it('stays as before when every island is held', () => {
    const res = prepareAiForLaser(buildStencilFixture(spec('row-4')).doc, getAiLaserPreset('auto'));
    expect(res.stats.floatingIslandsAfter).toBe(0);
    const en = aiLaserApplySummary(res.stats, false);
    expect(en).not.toContain('⚠');
    expect(en).toMatch(/^AILASER: Prepared \d+ cut contours?, \d+ score paths?, and \d+ engrave paths? \(\d+ bridged islands?, \d+ arcs? fitted\)\. Undo with Ctrl\+Z\.$/);
    expect(aiLaserApplySummary(res.stats, true)).toMatch(/\. Fortryd med Ctrl\+Z\.$/);
  });
});
