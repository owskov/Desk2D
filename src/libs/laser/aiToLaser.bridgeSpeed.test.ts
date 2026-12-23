/**
 * F-031: AI → Laser on stencils with one big hole and many close islands (synthetic drawings only, see
 * `stencilFixtures.ts`).
 *
 * 1. Output: every result must be identical to v1.0.0-beta.35 (commit aaa79065), the release before the speed-up.
 *    The golden table holds SHA-256 hashes of the whole `AiLaserResult` (entity ids left out, since they are random)
 *    produced by beta.35 for every fixture and option set — Core AI → Laser (auto, auto with one bridge per island)
 *    and Laser-Heal rule 8 at kerf 0.25 mm (bridge 3 mm, gap closing 0.85 mm, smoothing 0.05 mm).
 * 2. Time: the heavy fixtures took 32–607 s in beta.35 (column `beta35Ms`); the budgets below catch a return of the
 *    quadratic behaviour while leaving room for slow CI machines.
 *
 * The ordinary and medium fixtures and two heavy ones run by default; set D2D_HEAVY=1 to run every heavy one
 * (about 3 minutes).
 */
import { describe, expect, it } from 'vitest';
import { getAiLaserPreset, prepareAiForLaser, type AiLaserOptions } from './aiToLaser';
import {
  buildStencilFixture,
  HEAVY_STENCIL_SPECS,
  MEDIUM_STENCIL_SPECS,
  ORDINARY_STENCIL_SPECS,
  type StencilFixtureSpec,
} from './stencilFixtures';

const OPTION_SETS: Record<string, () => AiLaserOptions> = {
  'ailaser-auto': () => getAiLaserPreset('auto'),
  'ailaser-auto-1bridge': () => ({ ...getAiLaserPreset('auto'), bridgeCount: 1 }),
  // Laser-Heal rule 8 (bridges) at kerf 0.25 mm: bridge max(2, 12 × kerf) = 3 mm, gaps 0.85 mm, smoothing 0.05 mm.
  'laserheal-r8-k025': () => ({
    ...getAiLaserPreset('auto'),
    floatingIslands: 'bridge',
    bridgeWidthMm: 3,
    closeMicroGapMm: 0.85,
    curveToleranceMm: 0.05,
  }),
};

/** [fixture, option set, SHA-256 of the canonical result, bridges, beta.35 time in ms] from v1.0.0-beta.35. */
const GOLDEN: ReadonlyArray<readonly [string, string, string, number, number]> = [
  ["single-1", "ailaser-auto", "2cf908a27988c4e5f8ce9aa32f1456318de15e803d302c29a4e4f711f1ba03c0", 2, 26],
  ["single-1", "ailaser-auto-1bridge", "6f97a2fdd2699b7fe87450233d53c0a6ef43e7a94db12a9504a0ed16dbc05f31", 1, 5],
  ["single-1", "laserheal-r8-k025", "3134129a2f23e49c4ae0cbdd41c349ba38176847776fa3317d98297d093c5bfa", 2, 5],
  ["pair-2", "ailaser-auto", "cd65cdc0bcb43729b09815493c57ba6b717fd4bcb2a2103a241f9f4ea835da78", 4, 7],
  ["pair-2", "ailaser-auto-1bridge", "bb601c3454bb36db4a13ad19b1ffec4a982dc968fec6d0eceb2e5bb731dd3f5c", 2, 3],
  ["pair-2", "laserheal-r8-k025", "8734883a7d69fcfd8a32753dad65841b9dbdb3f700889ffe34f404994b384309", 4, 5],
  ["row-4", "ailaser-auto", "212663017c683d9f9a058d32555db4fb448fcd0c9612d8e14b2d0070c7799566", 8, 37],
  ["row-4", "ailaser-auto-1bridge", "d01c3c4277c98a223705d1fd22bf95fe92336cb3210b3bab8e1bfa4dfb6228d2", 4, 26],
  ["row-4", "laserheal-r8-k025", "2ab5b0f053b96e656166fa5c8da23bd5af825e168a8ae5f2fdbca9080d8f8b4f", 8, 29],
  ["grid-6", "ailaser-auto", "74ed5c57f9d72f28c71f2676eed990cbf2957a74542991bd755dea71765ea32f", 12, 51],
  ["grid-6", "ailaser-auto-1bridge", "ac53855c5ab978767b5b2db5d608ee9f563d53860686338f9f93578b70de2551", 6, 37],
  ["grid-6", "laserheal-r8-k025", "fb2b3a4f0c43a19b8b6ee76b47f16fdb2a8a6366f42a61d43ea392c558590b79", 12, 49],
  ["grid-12", "ailaser-auto", "ee534ddb80e1b1f1bc0b34590d4d22b8cfbcd3ca62f6c81ce145141a1c797d00", 17, 250],
  ["grid-12", "ailaser-auto-1bridge", "909f113782f0b2dec419304c25e4aad5cba571a79032781fc4fe9df040c95d01", 10, 211],
  ["grid-12", "laserheal-r8-k025", "b298cdca082fea1b7bbf9a4815223b8c69a1fcf328e3bf2d9a3001b96d716e70", 17, 296],
  ["m-row-8", "ailaser-auto", "a5d602f75a5ad0b0ac3a4d4a8b90b3c09ed098d722d7457ca92935bb1cbac7f6", 16, 158],
  ["m-row-8", "ailaser-auto-1bridge", "53a9378143d22c3faafb7cb767ae5c74d4ffce591333b166fcdd45c67109518f", 8, 109],
  ["m-row-8", "laserheal-r8-k025", "252a29e79257a6796f30bb3acbdf5e11fca1ebf837723e1f2b512d0f0f161b6f", 16, 176],
  ["m-grid-16", "ailaser-auto", "433d60b02d0aaf41ea875dcaafba1f92abf7c6bc3610ff4e54b2e7f26e580d02", 20, 335],
  ["m-grid-16", "ailaser-auto-1bridge", "ca3651c30a778439ca610ee90bc2070a29a294bd0581fa07c7a02ec2ca94f27e", 13, 257],
  ["m-grid-16", "laserheal-r8-k025", "bb7b2fcd24db4fc2223b95e0a629861a0544e111928fa2411d1bc033a58640eb", 20, 326],
  ["m-grid-24", "ailaser-auto", "8a678523955a4d2a860ea2717f4a482eed35003070e170d7acaa10b9f3056675", 44, 800],
  ["m-grid-24", "ailaser-auto-1bridge", "f44391fbfe1ffb712700ce9c20d8eb91db0a115d4a8efd2e9d4858764f489fc8", 24, 522],
  ["m-grid-24", "laserheal-r8-k025", "5ad59ea342e8c77123d73e1451fa5cefed1911ae24ae1002f9870889929959fd", 24, 612],
  ["m-rows-30", "ailaser-auto", "9e1d205880b57d3697eb6a047ff2dc9921dc1a9a1046809243e338580149eb31", 40, 1136],
  ["m-rows-30", "ailaser-auto-1bridge", "033b6297d3740cd22d3f4b34d02012f189bc25a186a993bd6b11895e13d43f8b", 30, 1081],
  ["m-rows-30", "laserheal-r8-k025", "828f1a360b1cf335e908e3bb319c68b621776c3a17954b7d84248bac998fcbe2", 31, 1067],
  ["m-grid-36", "ailaser-auto", "638a1f6b7a77d78c6c55b3c5bffa4e0a490e6d3e8f3e6d8cc532d06d7a333102", 34, 1751],
  ["m-grid-36", "ailaser-auto-1bridge", "385056a051da26818569405c0c410d44d096c23071f39bcb4622661058ef542a", 26, 1638],
  ["m-grid-36", "laserheal-r8-k025", "c8f144c8fd89000e3b78d8d1135c1ee2a8f6feec0301307e69aa7b562a725829", 26, 1864],
  ["m-tight-40", "ailaser-auto", "aaf1d2fdecbd292deb31cef86546a27d6ef30bffd8491ee358e0cdea75a9685b", 40, 1015],
  ["m-tight-40", "ailaser-auto-1bridge", "ce61e674f6f29b64e691fa9270e09d623efa60d9a0b1ebaf16d2baf0d6dbfec4", 29, 881],
  ["m-tight-40", "laserheal-r8-k025", "af91937791cb2444a66e572664ceca65728ae50ae16c8eff6323db946262399f", 29, 714],
  ["m-wide-margin-20", "ailaser-auto", "1e914d7791b26554aab79747ac37bb66fc14dab2e308b712f0f71dc0c34d226f", 40, 849],
  ["m-wide-margin-20", "ailaser-auto-1bridge", "d89652bf856e4d5faf578c511dc71b767495dac03b515ace4eccc248bca68fd2", 20, 566],
  ["m-wide-margin-20", "laserheal-r8-k025", "87ed6c1dbb54de8aab3d105772d04d2e49a624ad2cfe32a2bee209f4de638829", 20, 629],
  ["m-grid-64", "ailaser-auto", "37114c62e2e5f4bddb9747c7d102760fb07005c9127c9c3c8ef0b4d3eac34170", 51, 1793],
  ["m-grid-64", "ailaser-auto-1bridge", "9553d9c1392bc533ae6edc9240419c9bf7db0467297d9ea0232227544c0bc205", 39, 1486],
  ["m-grid-64", "laserheal-r8-k025", "cc94c2dbf67f7ff0cb1a6ca04015002fbc73abcfa03e9eb018d035ec85be14ca", 38, 1276],
  ["m-row-90", "ailaser-auto", "de81abd289416cafa1fdd3b0a436ec4c3bec6553ab50be5a63786a844f935618", 92, 3939],
  ["m-row-90", "ailaser-auto-1bridge", "3f527fe5e75dc22e9daaf937f71015052bb1acc3a426c5aca27511f95cf666a9", 90, 4523],
  ["m-row-90", "laserheal-r8-k025", "8949a4214a8c9f6cab59b5ad9b13f6453184d1ba00fa627cca009a78df68c53f", 90, 4572],
  ["rows-60", "ailaser-auto", "f13ea7d678c021c99e873fc0eb8024d56307b600bd88a667ea4817a587c51f26", 80, 54362],
  ["rows-60", "ailaser-auto-1bridge", "4ddbd455d0f333a6109002640a1437174e56cce31f02f406c2aa39c6fca17817", 60, 37160],
  ["rows-60", "laserheal-r8-k025", "3dc1420e467a5c623dae1755a7213713d640165cf505e7bde61da9686d15b1b2", 68, 32087],
  ["ring-150", "ailaser-auto", "0e9a2217675f4799ff875b9203e2facb09dedab7de940b589d307f9ed16f358a", 195, 151696],
  ["ring-150", "ailaser-auto-1bridge", "9b8408fc12f9c6c73cfe0135351fcc0bc6816954fe3463875e39668019dbd14e", 137, 106828],
  ["ring-150", "laserheal-r8-k025", "88b1b10d74a27a6aa6ac835ed8d5308774e746277736d32b1352ea78b484c883", 137, 105455],
  ["grid-260", "ailaser-auto", "01c9981fac68bd5f0170d8b762490d2d0ace01a42c657d1f65fdd8c5a13e615b", 110, 199541],
  ["grid-260", "ailaser-auto-1bridge", "28e69dd4814a55e18caf7e700b6314bf6bc7d0a6b7e4ef50b6f1b7703ba59ef7", 101, 159201],
  ["grid-260", "laserheal-r8-k025", "4d914295e862a2f0eaac2d32c7605101a19837cbf5c41883c73c7b4e61d688af", 101, 165194],
  ["grid-400", "ailaser-auto", "1684b48bd20cf665d93192746690ee24c26160d5cd6436147021b20ecceb8412", 147, 606647],
  ["grid-400", "ailaser-auto-1bridge", "3536e9342f0d848395bc625a791bfb3939029f4c7afd99769ff886bbf2f1bf15", 132, 554423],
  ["grid-400", "laserheal-r8-k025", "05808d336e4ef1b1cdb547aaec3a1ebd627be084cc9820d40bbebde4e785d10b", 132, 471606],
];

/** Time budgets (ms) for the heavy fixtures with the new code (measured 5–27 s on a desktop PC; see RAPPORT). */
const BUDGET_MS: Record<string, number> = { 'rows-60': 20_000, 'grid-260': 40_000, 'ring-150': 60_000, 'grid-400': 90_000 };

const ID = /^[a-z]+_[0-9a-z]+_[0-9a-z]+$/;
/**
 * The only intended differences from beta.35 (User Test r1/r3): when bridges, self-X repair or merging are already
 * on, the leftover warnings no longer tell the user to enable them. Map those sentences back to the beta.35 wording,
 * so the hash still proves that everything else (geometry, bridges, statistics, other messages) is identical.
 */
const BETA35_WORDING: ReadonlyArray<readonly [RegExp, string]> = [
  [
    / could not be held by the automatic stencil bridges and will drop out when cut — see the marked spots, and move them to SCORE\/ENGRAVE or draw a bridge yourself\.$/,
    ' will drop out when cut — enable "Auto stencil bridges" or move islands to SCORE/ENGRAVE.',
  ],
  [
    / even after "Repair self-X" — see the marked spots and fix them by hand before cutting\.$/,
    ' — enable "Repair self-X" for clean laser cutting.',
  ],
  [
    / even after "Merge overlapping cuts" — see the marked spots and fix them by hand to prevent destructive cross-cuts\.$/,
    ' — enable "Merge overlapping cuts" (Same Layer or All Cut Layers) to prevent destructive cross-cuts.',
  ],
];
const asBeta35 = (x: string): string => BETA35_WORDING.reduce((t, [re, old]) => t.replace(re, old), x);
function canon(v: unknown): string {
  return JSON.stringify(v, (k, x) =>
    k === 'id'
      ? undefined
      : typeof x === 'string'
        ? ID.test(x)
          ? '<id>'
          : asBeta35(x)
        : x instanceof Set || x instanceof Map
          ? [...x]
          : x,
  );
}
async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const heavyAll =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.D2D_HEAVY === '1';
const specByName = new Map<string, StencilFixtureSpec>(
  [...ORDINARY_STENCIL_SPECS, ...MEDIUM_STENCIL_SPECS, ...HEAVY_STENCIL_SPECS].map((s) => [s.name, s]),
);
const heavyNames = new Set(HEAVY_STENCIL_SPECS.map((s) => s.name));
const defaultHeavy = new Set(['rows-60|ailaser-auto', 'grid-260|ailaser-auto']);

describe('AI → Laser stencil bridges (F-031): same output as beta.35, within the time budget', () => {
  for (const [fixture, set, hash, bridges, beta35Ms] of GOLDEN) {
    const heavy = heavyNames.has(fixture);
    const run = !heavy || heavyAll || defaultHeavy.has(fixture + '|' + set);
    const budget = heavy ? BUDGET_MS[fixture] : 5_000;
    it.skipIf(!run)(`${fixture} · ${set} (beta.35: ${beta35Ms} ms)`, async () => {
      const fx = buildStencilFixture(specByName.get(fixture)!);
      const t0 = performance.now();
      const res = prepareAiForLaser(fx.doc, OPTION_SETS[set]());
      const ms = performance.now() - t0;
      expect(res.preview.bridgePoints.length).toBe(bridges);
      expect(await sha256(canon(res))).toBe(hash);
      expect(ms).toBeLessThan(budget);
    }, (heavy ? BUDGET_MS[fixture] : 5_000) * 3 + 30_000);
  }

  it('with bridges on, leftover islands are reported as not held by the bridges, not as "enable bridges"', () => {
    const fx = buildStencilFixture(specByName.get('grid-12')!);
    for (const lang of ['en', 'da'] as const) {
      const on = prepareAiForLaser(fx.doc, OPTION_SETS['ailaser-auto'](), null, lang);
      expect(on.stats.floatingIslandsAfter).toBeGreaterThan(0);
      const w = on.warnings.find((x) => /SCORE\/ENGRAVE/.test(x) && /(island|øer|ø )/.test(x))!;
      expect(w).toMatch(lang === 'da' ? /holdes ikke af de automatiske stensil-broer/ : /could not be held by the automatic stencil bridges/);
      expect(w).not.toMatch(/Auto stencil bridges|Auto stensil-broer/);
    }
    const off = prepareAiForLaser(fx.doc, { ...OPTION_SETS['ailaser-auto'](), floatingIslands: 'warn' });
    expect(off.warnings.some((x) => x.includes('enable "Auto stencil bridges"'))).toBe(true);
  });

  it('reports progress up to the end, with most of the range in the bridge step', () => {
    const fx = buildStencilFixture(specByName.get('m-grid-16')!);
    const seen: Array<{ step: number; fraction: number }> = [];
    prepareAiForLaser(fx.doc, getAiLaserPreset('auto'), null, 'en', (p) => seen.push({ step: p.step, fraction: p.fraction }));
    expect(seen[0].step).toBe(1);
    expect(seen[seen.length - 1].step).toBe(12);
    for (let i = 1; i < seen.length; i++) expect(seen[i].fraction).toBeGreaterThanOrEqual(seen[i - 1].fraction);
    const inBridges = seen.filter((p) => p.step === 8);
    expect(inBridges.length).toBeGreaterThan(16);
    expect(inBridges[inBridges.length - 1].fraction - inBridges[0].fraction).toBeGreaterThan(0.5);
  });
});
