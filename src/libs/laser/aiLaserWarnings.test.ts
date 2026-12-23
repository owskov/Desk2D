import { describe, expect, it } from 'vitest';
import { aiLaserLeftoverWarning } from './aiToLaser';

describe('AI → Laser leftover warnings (F-031 User Test r1/r3)', () => {
  it('keeps the beta.35 wording when the fixing option is off', () => {
    expect(aiLaserLeftoverWarning('self-x', 1, false, false)).toBe('1 self-intersecting closed CUT contour remains — enable "Repair self-X" for clean laser cutting.');
    expect(aiLaserLeftoverWarning('self-x', 2, false, true)).toBe('2 selvskærende lukkede CUT-konturer tilbage — aktivér "Ret selvskæring" for ren laserskæring.');
    expect(aiLaserLeftoverWarning('crossing', 3, false, false)).toBe('3 overlapping CUT crossings remain — enable "Merge overlapping cuts" (Same Layer or All Cut Layers) to prevent destructive cross-cuts.');
    expect(aiLaserLeftoverWarning('crossing', 1, false, true)).toBe('1 overlappende CUT-kryds tilbage — aktivér "Saml overlappende snit" for at undgå fejlskæring.');
    expect(aiLaserLeftoverWarning('island', 15, false, false)).toBe('15 floating inner islands will drop out when cut — enable "Auto stencil bridges" or move islands to SCORE/ENGRAVE.');
    expect(aiLaserLeftoverWarning('island', 1, false, true)).toBe('1 løs indre ø falder ud ved skæring — aktivér "Auto stensil-broer" eller flyt øer til SCORE/ENGRAVE.');
  });

  it('never says "enable …" for an option that is already on', () => {
    for (const kind of ['self-x', 'crossing', 'island'] as const) {
      for (const n of [1, 4]) {
        const en = aiLaserLeftoverWarning(kind, n, true, false);
        const da = aiLaserLeftoverWarning(kind, n, true, true);
        expect(en.startsWith(`${n} `)).toBe(true);
        expect(da.startsWith(`${n} `)).toBe(true);
        expect(en).not.toMatch(/\benable\b/);
        expect(da).not.toMatch(/aktivér/);
        expect(en).toMatch(/see the marked spots/);
        expect(da).toMatch(/se markeringerne/);
      }
    }
    expect(aiLaserLeftoverWarning('self-x', 1, true, false)).toBe('1 self-intersecting closed CUT contour remains even after "Repair self-X" — see the marked spots and fix them by hand before cutting.');
    expect(aiLaserLeftoverWarning('crossing', 2, true, true)).toBe('2 overlappende CUT-kryds tilbage, selv efter "Saml overlappende snit" — se markeringerne, og ret dem selv for at undgå fejlskæring.');
  });
});
