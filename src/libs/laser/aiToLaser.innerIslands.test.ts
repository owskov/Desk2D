/**
 * laser-broer-indre-oeer: with stencil bridges on, islands that cannot reach the edge of the hole (inner rows of a
 * grid) are held through a neighbouring island that is already held (`holdInnerIslands`, on in every preset).
 * Synthetic drawings only (`stencilFixtures.ts`). Off (or missing) = the beta.35 geometry; only "bridged islands"
 * now counts the held islands (laser-broer-optaelling). See `aiToLaser.bridgeSpeed.test.ts` for the byte-for-byte
 * comparison.
 */
import { describe, expect, it } from 'vitest';
import { AI_LASER_PRESETS, getAiLaserPreset, prepareAiForLaser, type AiLaserOptions } from './aiToLaser';
import { buildStencilFixture, MEDIUM_STENCIL_SPECS, ORDINARY_STENCIL_SPECS } from './stencilFixtures';

const spec = (name: string) => [...ORDINARY_STENCIL_SPECS, ...MEDIUM_STENCIL_SPECS].find((s) => s.name === name)!;

/** Islands left loose by beta.35 / f8655ace with Core AI → Laser auto (User Test finding 1 in bank-f-031-01). */
const LOOSE_BEFORE: Record<string, number> = { 'grid-12': 2, 'm-grid-16': 3, 'm-grid-36': 9, 'm-tight-40': 10, 'm-grid-64': 20 };

const SETS: Record<string, (on: boolean) => AiLaserOptions> = {
  auto: (on) => ({ ...getAiLaserPreset('auto'), holdInnerIslands: on }),
  'auto-1bridge': (on) => ({ ...getAiLaserPreset('auto'), bridgeCount: 1, holdInnerIslands: on }),
  // Laser-Heal rule 8 at kerf 0.25 mm (bridge 3 mm), built on Auto like Laser-Heal does.
  'laserheal-r8': (on) => ({
    ...getAiLaserPreset('auto'),
    floatingIslands: 'bridge',
    bridgeWidthMm: 3,
    closeMicroGapMm: 0.85,
    curveToleranceMm: 0.05,
    holdInnerIslands: on,
  }),
};

describe('AI → Laser stencil bridges hold inner islands (laser-broer-indre-oeer)', () => {
  it('is on in every preset', () => {
    for (const p of AI_LASER_PRESETS) expect(p.options.holdInnerIslands).toBe(true);
    expect(getAiLaserPreset('auto').holdInnerIslands).toBe(true);
  });

  for (const name of Object.keys(LOOSE_BEFORE)) {
    for (const [set, opts] of Object.entries(SETS)) {
      it(`${name} · ${set}: every island is held, and nothing new needs checking`, () => {
        const fx = buildStencilFixture(spec(name));
        const off = prepareAiForLaser(fx.doc, opts(false));
        const on = prepareAiForLaser(fx.doc, opts(true));
        expect(off.stats.floatingIslandsAfter).toBeGreaterThan(0);
        expect(on.stats.floatingIslandsAfter).toBe(0);
        expect(on.warnings.some((w) => /floating inner island/.test(w))).toBe(false);
        // Only the bridges for the islands that were loose are added; every bridge from before is still there.
        expect(on.preview.bridgePoints.length).toBeGreaterThan(off.preview.bridgePoints.length);
        const key = (p: { x: number; y: number }) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`;
        const onPts = new Set(on.preview.bridgePoints.map(key));
        for (const p of off.preview.bridgePoints) expect(onPts.has(key(p))).toBe(true);
        // "Bridged islands" counts the islands that are held.
        expect(on.stats.islandsBridged).toBe(fx.islands);
        // No new crossings, self-intersections, narrowed bridges or thin webs from the extra bridges.
        expect(on.stats.selfIntersectionsAfter).toBe(0);
        expect(on.stats.crossingsAfter).toBe(0);
        expect(on.stats.thinWebsCount).toBeLessThanOrEqual(off.stats.thinWebsCount);
        const narrow = (r: typeof on) => r.warnings.filter((w) => /narrowed below/.test(w)).length;
        expect(narrow(on)).toBeLessThanOrEqual(narrow(off));
      });
    }
  }

  it('off (or missing in older options) keeps the beta.35 result: the same loose islands, held ones counted', () => {
    for (const [name, loose] of Object.entries(LOOSE_BEFORE)) {
      const fx = buildStencilFixture(spec(name));
      const legacy = { ...getAiLaserPreset('auto') } as Partial<AiLaserOptions>;
      delete legacy.holdInnerIslands;
      for (const o of [{ ...getAiLaserPreset('auto'), holdInnerIslands: false }, legacy as AiLaserOptions]) {
        const r = prepareAiForLaser(fx.doc, o);
        expect(r.stats.floatingIslandsAfter).toBe(loose);
        // laser-broer-optaelling: only the held islands count as bridged (beta.35 counted every island in the hole).
        expect(r.stats.islandsBridged).toBe(fx.islands - loose);
      }
    }
  });

  it('"bridged islands" and the bridge note count only islands that are held, on or off (laser-broer-optaelling)', () => {
    // User Test r1 (laser-broer-indre-oeer-01): off showed "Islands: 12→2 (12 bridged)" and "to hold 12 floating
    // inner islands" while 2 islands stayed loose. Held = islands before − islands still loose after.
    for (const s of [...ORDINARY_STENCIL_SPECS, ...MEDIUM_STENCIL_SPECS]) {
      const fx = buildStencilFixture(s);
      for (const [set, opts] of Object.entries(SETS)) {
        for (const on of [false, true]) {
          for (const lang of ['en', 'da'] as const) {
            const r = prepareAiForLaser(fx.doc, opts(on), null, lang);
            const held = r.stats.floatingIslandsBefore - r.stats.floatingIslandsAfter;
            const where = `${s.name} · ${set} · ${on ? 'on' : 'off'} · ${lang}`;
            expect(r.stats.islandsBridged, where).toBe(held);
            const note = r.notes.find((n) => /stencil bridge tab|stensil-bro/.test(n));
            if (held === 0) {
              expect(note, where).toBeUndefined();
              continue;
            }
            const word = lang === 'da' ? (held === 1 ? 'løs indre ø' : 'løse indre øer') : held === 1 ? 'floating inner island' : 'floating inner islands';
            expect(note, where).toMatch(new RegExp(` ${lang === 'da' ? 'til' : 'to hold'} ${held} ${word}\\.$`));
          }
        }
      }
    }
  }, 120_000);

  it('only acts with stencil bridges: Warn only and Move to SCORE are unchanged', () => {
    const fx = buildStencilFixture(spec('grid-12'));
    for (const mode of ['warn', 'to-score'] as const) {
      const on = prepareAiForLaser(fx.doc, { ...getAiLaserPreset('auto'), floatingIslands: mode, holdInnerIslands: true });
      const off = prepareAiForLaser(fx.doc, { ...getAiLaserPreset('auto'), floatingIslands: mode, holdInnerIslands: false });
      expect(on.stats).toEqual(off.stats);
      expect(on.preview.bridgePoints.length).toBe(0);
    }
  });

  it('m-tight-40 · Laser-Heal r8: an island already touched by a neighbour’s bridge gets no extra bridge', () => {
    // Design review: a first version bridged such islands again, which split the hole outline and exposed two
    // existing 0.44 / 0.60 mm gaps to the thin-web check (2 → 3). Treating them as held keeps it at or below before.
    const fx = buildStencilFixture(spec('m-tight-40'));
    const off = prepareAiForLaser(fx.doc, SETS['laserheal-r8'](false));
    const on = prepareAiForLaser(fx.doc, SETS['laserheal-r8'](true));
    expect(on.stats.floatingIslandsAfter).toBe(0);
    expect(off.stats.thinWebsCount).toBe(2);
    expect(on.stats.thinWebsCount).toBe(1);
  });
});
