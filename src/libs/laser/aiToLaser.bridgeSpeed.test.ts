/**
 * F-031: AI → Laser on stencils with one big hole and many close islands (synthetic drawings only, see
 * `stencilFixtures.ts`).
 *
 * 1. Output: every result must be identical to v1.0.0-beta.35 (commit aaa79065), the release before the speed-up.
 *    The golden table holds SHA-256 hashes of the whole `AiLaserResult` (entity ids left out, since they are random)
 *    produced by beta.35 for every fixture and option set — Core AI → Laser (auto, auto with one bridge per island)
 *    and Laser-Heal rule 8 at kerf 0.25 mm (bridge 3 mm, gap closing 0.85 mm, smoothing 0.05 mm).
 * 2. Time: the heavy fixtures took 32–607 s in beta.35 (column `beta35Ms`). A return of the quadratic behaviour is
 *    caught by the growth check at the end (islands 16 → 64), which does not depend on how busy the PC is (#203).
 *    Every fixture keeps its test timeout as a hang guard only: a fixed time limit failed whenever the PC was busy
 *    (a 5 s limit on the ordinary and medium fixtures, which take 2–1000 ms, reached 6–10 s under full load).
 *
 * 3. laser-broer-indre-oeer: "Hold inner islands via neighbours" (`holdInnerIslands`, on in every preset) bridges
 *    islands that cannot reach the hole edge to a held neighbour. Table 1 runs with the option removed and must give
 *    the beta.35 hashes, apart from "bridged islands", which now counts only held islands (`GOLDEN_OFF_NEW`).
 *    Table 2 (`GOLDEN_ON`) runs the presets as they are: `BETA35` marks the 30 results that are identical to beta.35
 *    (drawings without loose islands), the other 24 are the approved new results (0 loose islands). For table 2 the option itself is left out of the hash, so `BETA35` really means "same as beta.35".
 *
 * The ordinary and medium fixtures and two heavy ones per table run by default; set D2D_HEAVY=1 to run every heavy
 * one (about 6 minutes).
 */
import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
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

/** Test timeouts (ms) for the heavy fixtures, which take 5–27 s on a desktop PC (see RAPPORT): a hang guard only. */
const HEAVY_TIMEOUT_MS: Record<string, number> = { 'rows-60': 20_000, 'grid-260': 40_000, 'ring-150': 60_000, 'grid-400': 90_000 };

/** Table 2 marker: the result with the option on is byte-identical to the beta.35 hash in `GOLDEN`. */
const BETA35 = 'beta.35';

/**
 * [fixture, option set, SHA-256 of the canonical result (option left out) or `BETA35`, bridges] with
 * `holdInnerIslands` on (approved by the director 23/12, laser-broer-indre-oeer-01 design note).
 */
const GOLDEN_ON: ReadonlyArray<readonly [string, string, string, number]> = [
  ["single-1", "ailaser-auto", BETA35, 2],
  ["single-1", "ailaser-auto-1bridge", BETA35, 1],
  ["single-1", "laserheal-r8-k025", BETA35, 2],
  ["pair-2", "ailaser-auto", BETA35, 4],
  ["pair-2", "ailaser-auto-1bridge", BETA35, 2],
  ["pair-2", "laserheal-r8-k025", BETA35, 4],
  ["row-4", "ailaser-auto", BETA35, 8],
  ["row-4", "ailaser-auto-1bridge", BETA35, 4],
  ["row-4", "laserheal-r8-k025", BETA35, 8],
  ["grid-6", "ailaser-auto", BETA35, 12],
  ["grid-6", "ailaser-auto-1bridge", BETA35, 6],
  ["grid-6", "laserheal-r8-k025", BETA35, 12],
  ["grid-12", "ailaser-auto", "384b97aea82df1e0b72d7483d91b9969dc9f63d4e78c133c5c4718fcd3af32e8", 21],
  ["grid-12", "ailaser-auto-1bridge", "dc9d201623fa687b6427ba2eaccf675a9e6ce268aec021a46cfad7e4b04428c2", 12],
  ["grid-12", "laserheal-r8-k025", "a0f3b5528408ed74a0edb5a73f4decaf876a0072ccb5e99993d60822de9fa187", 21],
  ["m-row-8", "ailaser-auto", BETA35, 16],
  ["m-row-8", "ailaser-auto-1bridge", BETA35, 8],
  ["m-row-8", "laserheal-r8-k025", BETA35, 16],
  ["m-grid-16", "ailaser-auto", "1a7ca9a72421cdfcda2700602922aa1d5626e495fa64879232da5a3089b16043", 26],
  ["m-grid-16", "ailaser-auto-1bridge", "33bb70ee8347d864bdfcf0ece7239b411a3853f47f7ee1656ed854684f2f303e", 16],
  ["m-grid-16", "laserheal-r8-k025", "d368e25af836190dec311eeedf5610160a29706227e22e6c23f770aba1ea526a", 25],
  ["m-grid-24", "ailaser-auto", BETA35, 44],
  ["m-grid-24", "ailaser-auto-1bridge", BETA35, 24],
  ["m-grid-24", "laserheal-r8-k025", BETA35, 24],
  ["m-rows-30", "ailaser-auto", BETA35, 40],
  ["m-rows-30", "ailaser-auto-1bridge", BETA35, 30],
  ["m-rows-30", "laserheal-r8-k025", BETA35, 31],
  ["m-grid-36", "ailaser-auto", "207b1e0ad409d51bb3add11e5a3494dfc06e05d34977f88b708c33938a7551cb", 52],
  ["m-grid-36", "ailaser-auto-1bridge", "cf2e2968ecee10464682076060ae7f2c1e2e881cbe473487baf98b2f7cbf6e9a", 35],
  ["m-grid-36", "laserheal-r8-k025", "6697aeb6fb879d62af8f50b6260e332d99d4d0b3d1ca76ae9f436c3f0708b06e", 35],
  ["m-tight-40", "ailaser-auto", "b2335cf8270564f739b2de9311a3ba154b1c33eabbcb536d3fa914603e555201", 59],
  ["m-tight-40", "ailaser-auto-1bridge", "f979ff5ffa7dffb2a129f05f0171ec20a5eead1cfba32479b8167bd2cd54e7be", 39],
  ["m-tight-40", "laserheal-r8-k025", "23a7d7adf08e43d87909db1c7330c4fcff913faf7c7746db8c419147584a35fa", 35],
  ["m-wide-margin-20", "ailaser-auto", BETA35, 40],
  ["m-wide-margin-20", "ailaser-auto-1bridge", BETA35, 20],
  ["m-wide-margin-20", "laserheal-r8-k025", BETA35, 20],
  ["m-grid-64", "ailaser-auto", "c58d7e8057684f55e213d0fa1e817b33ac55d527292664c9d145b90ba210f8f9", 88],
  ["m-grid-64", "ailaser-auto-1bridge", "6063a5cd2a5e3dd035c2115b56690501282c5cd0d1cdb7b92c9a153ed05aeffb", 59],
  ["m-grid-64", "laserheal-r8-k025", "81f769f617370073ac55defa4ba90f0f65b7637e78527343d19b56df190c1b8a", 59],
  ["m-row-90", "ailaser-auto", BETA35, 92],
  ["m-row-90", "ailaser-auto-1bridge", BETA35, 90],
  ["m-row-90", "laserheal-r8-k025", BETA35, 90],
  ["rows-60", "ailaser-auto", BETA35, 80],
  ["rows-60", "ailaser-auto-1bridge", BETA35, 60],
  ["rows-60", "laserheal-r8-k025", BETA35, 68],
  ["ring-150", "ailaser-auto", "e8a1af011b4ae337c5072b1db2bba617de352f9d031c6b3288d629c72daa441c", 221],
  ["ring-150", "ailaser-auto-1bridge", "9c7daa6349970fd9787791998835922092ecb3cf549d19358679a54cb09437ab", 150],
  ["ring-150", "laserheal-r8-k025", "c787ccb5dbb8854711ff80fb8feddc6ad67cafe8092ca739f7f7b5db1d55090c", 150],
  ["grid-260", "ailaser-auto", "eeecd71220f94e41edf209f79427f8f61141ed4df73220457ab6344ee2872697", 364],
  ["grid-260", "ailaser-auto-1bridge", "058ca84ddacbd162ec3c42c00442c1f59fff8cf9779dbbfd52067502ea41348a", 247],
  ["grid-260", "laserheal-r8-k025", "f322883273452ab24dd214e947ede510104542174a527b140cb97c5d01a7ad4c", 247],
  ["grid-400", "ailaser-auto", "5cb5d11dc4d50aa8b64cca9277e23b239f227f96d2f345da9fc4914d9514356f", 569],
  ["grid-400", "ailaser-auto-1bridge", "61dcbf080c15156bd1d76d770b7ae311ccb3bb3517ccfd8c9bc987cacb644c18", 370],
  ["grid-400", "laserheal-r8-k025", "3a75be9d74f3628f2c5a8be38583983cf67f739090b8e2983811ba1cf714f673", 356],
];

/**
 * laser-broer-optaelling: with the option off, "bridged islands" now counts only the islands that are held (beta.35
 * counted every island in the hole, so it said "12 bridged" / "to hold 12" while 2 stayed loose). That count is part
 * of the hash, so the 24 off runs on drawings with loose islands have new hashes. Each off run is also checked with
 * the beta.35 count put back (`asBeta35Count`): that must give the beta.35 hash above, which proves that only the
 * count and its note changed — geometry, CUT data, bridges and every other field are byte-identical.
 */
const GOLDEN_OFF_NEW: Readonly<Record<string, string>> = {
  "grid-12|ailaser-auto": "b2e912d37f7ad9227eed21660cdd80b3a52cb79f8727222d910e469b52d3c4bd",
  "grid-12|ailaser-auto-1bridge": "b2ef7ace4d73be799b5a7956d306245e05b6b6bf909b7481e17acad4e191be3d",
  "grid-12|laserheal-r8-k025": "5501b7530f0e3e3593636390cb235a14870123f86dd8f4f6ae541e8fe8739fff",
  "grid-260|ailaser-auto": "49d9e8a9560ef5682383a49b2b7d458af178ee3ed4c1e4fb6f16b3612f15ea74",
  "grid-260|ailaser-auto-1bridge": "84683b2fdc3775fefb17fc13e9995a4d667bbe5ffa807723332f38c5cea7d0c1",
  "grid-260|laserheal-r8-k025": "369a3a7842d337c802b84a4efebfb8e0edfd61b8f63dedd7cfe895e72619b423",
  "grid-400|ailaser-auto": "67106df740c7f10d772f43d0368ce81c615382c4a04cae02c1bc88150a4ad53e",
  "grid-400|ailaser-auto-1bridge": "ff0dcb8d7c44a22618a4c33017823b4f779820a2d153774b26ca074393b7cdaf",
  "grid-400|laserheal-r8-k025": "84677c6fec6104d3b453156aa2237b0d30adf508909bd4e58266fb938ac34a07",
  "m-grid-16|ailaser-auto": "92c1fcbf45a3bcccd81dfffc02f8bdb45aafcd15eb22c4d0e59d061a5b367d59",
  "m-grid-16|ailaser-auto-1bridge": "6adb0f6d549cdd9270338d913df78e6a33e3d7ccd60bd9b236af738d2b0ab806",
  "m-grid-16|laserheal-r8-k025": "fff3a21fc99e6f31d6dc4688e0baea163b00ebb13e374ef96aa1e923b6c157dc",
  "m-grid-36|ailaser-auto": "03e23acb6492b4326ec36bf67858e251d15bfcaadcb1734b27bcb1eb205f7147",
  "m-grid-36|ailaser-auto-1bridge": "6e0eb9dddedef4def0aa40cab86a184a1784f5c172d1359e8a1b29001ab9d6e9",
  "m-grid-36|laserheal-r8-k025": "2892814f31077325f89956b043e73857081b909baad8919c52500562ffc7feee",
  "m-grid-64|ailaser-auto": "0649f339f620bb2183017cf4df823552d4206015874596d010e49d3d78b4b183",
  "m-grid-64|ailaser-auto-1bridge": "935e58ee4d870d871fa6889471651fd75eb03f6f2732897b34e774ae5e5d2443",
  "m-grid-64|laserheal-r8-k025": "72fe28a973d0814819477f3d36a119bea0d26d0f5312cbd3da5572e737d6f0d6",
  "m-tight-40|ailaser-auto": "c6ea5bbc4e63c0717dc1104fa9c5129a91f7e30fc324756789253f7c83123939",
  "m-tight-40|ailaser-auto-1bridge": "10b286eb5c9a10679138294e495f306e6c222b85f0b5f07675af1be0e06e952f",
  "m-tight-40|laserheal-r8-k025": "9434b81979e1c71ae28dfd6931011fb7e13316379dd50d0caac90279f8827f1f",
  "ring-150|ailaser-auto": "9dc2714c8713422bb282c9649d8bcee8ffa0992668ec8fb297ad8fc92e1c3677",
  "ring-150|ailaser-auto-1bridge": "7105896dbb27ebb2bd9ba9f8dcabea08096946a44f2f655e7a1015edd4463825",
  "ring-150|laserheal-r8-k025": "42f8d895b1264b67ad1703aef69e9a6e8a1c4c050f08a04c1f6a53cef10b9e27",
};

/** The result as beta.35 reported it: every island in the bridged hole counted as bridged (`n` = islands). */
function asBeta35Count<T extends { stats: { islandsBridged: number }; notes: string[] }>(res: T, n: number): T {
  if (res.stats.islandsBridged === 0) return res;
  return {
    ...res,
    stats: { ...res.stats, islandsBridged: n },
    notes: res.notes.map((x) =>
      x.replace(/ to hold \d+ floating inner islands?\.$/, ` to hold ${n} floating inner island${n === 1 ? '' : 's'}.`),
    ),
  };
}

/** The options as beta.35 knew them (no `holdInnerIslands`). */
function withoutHold(o: AiLaserOptions): AiLaserOptions {
  const x = { ...o };
  delete x.holdInnerIslands;
  return x;
}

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
/**
 * kontrol-foer-eksport-laser-01: holes under the hole limit get their own warning with sizes (`small-hole`), where
 * beta.35 counted them with the tiny islands in one "tiny cutouts" warning. Fold them back into that warning, so the
 * hash still proves that everything else is identical.
 */
function asBeta35Holes(v: unknown): unknown {
  const res = v as { stats?: Record<string, unknown>; warnings?: string[]; options?: { minFeatureMm: number } };
  if (!res?.stats || typeof res.stats.smallHolesCount !== 'number' || !res.warnings || !res.options) return v;
  const { smallHolesCount, smallHoleSizesMm: _s, holeLimitMm: _l, holeLimitFrom: _f, ...stats } = res.stats as Record<string, number>;
  const tiny = (stats.tinyFeaturesCount as number) + smallHolesCount;
  const old = `${tiny} tiny cutout${tiny === 1 ? '' : 's'} smaller than ${res.options.minFeatureMm} mm — verify kerf clearance.`;
  const isHole = (w: string) => /^\d+ holes? (is|are) smaller than /.test(w);
  const isTiny = (w: string) => / smaller than [\d.]+ mm — verify kerf clearance\.$/.test(w);
  const at = res.warnings.findIndex((w) => isHole(w) || isTiny(w));
  const warnings = res.warnings.filter((w) => !isHole(w) && !isTiny(w));
  if (tiny > 0) warnings.splice(at, 0, old);
  return { ...res, stats: { ...stats, tinyFeaturesCount: tiny }, warnings };
}
/**
 * Laser-Heal (F-002, Preview) bookkeeping that beta.35 did not have: its six counters (0 unless a Laser-Heal rule
 * is on), `gapsJoined` (a count only the plan shows) and the "simplified" tag on a smoothed path whose arc fit reduced its nodes (beta.35 tagged it "arcs"; the
 * smoothed note links both tags, so the same paths are shown). Left out, so the hash still compares the geometry.
 */
const LASER_HEAL_STATS = new Set(['dustRemoved', 'microHolesRemoved', 'notchesRemoved', 'cornersBlunted', 'slitsToScore', 'curvesSimplified', 'gapsJoined']);
function canon(v: unknown): string {
  return JSON.stringify(asBeta35Holes(v), (k, x) =>
    k === 'sub' && x === 'small-hole'
      ? 'tiny'
      : k === 'sub' && x === 'simplified'
        ? 'arcs'
        : k === 'subs' && Array.isArray(x)
          ? x.filter((s) => s !== 'simplified')
          :
    // The stencils are drawn on a layer named Art: its unknown-name warning (ailaser-ukendt-lag-01) is no bridge output.
    k === 'id' || k === 'holdInnerIslands' || k === 'unknown' || LASER_HEAL_STATS.has(k)
      ? undefined
      : k === 'warnings' && Array.isArray(x)
        ? x.filter((w) => !String(w).includes('unknown layer name'))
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
    it.skipIf(!run)(`${fixture} · ${set} · inner islands off (beta.35: ${beta35Ms} ms)`, async () => {
      const fx = buildStencilFixture(specByName.get(fixture)!);
      const res = prepareAiForLaser(fx.doc, withoutHold(OPTION_SETS[set]()));
      expect(res.preview.bridgePoints.length).toBe(bridges);
      expect(res.stats.islandsBridged).toBe(res.stats.floatingIslandsBefore - res.stats.floatingIslandsAfter);
      const h = await sha256(canon(res));
      expect(h).toBe(GOLDEN_OFF_NEW[fixture + '|' + set] ?? hash);
      expect(await sha256(canon(asBeta35Count(res, fx.islands)))).toBe(hash);
    }, (heavy ? HEAVY_TIMEOUT_MS[fixture] : 5_000) * 3 + 30_000);
  }

  const goldenHash = new Map(GOLDEN.map(([f, s2, h]) => [f + '|' + s2, h]));
  for (const [fixture, set, hashOn, bridges] of GOLDEN_ON) {
    const heavy = heavyNames.has(fixture);
    const run = !heavy || heavyAll || defaultHeavy.has(fixture + '|' + set);
    const label = hashOn === BETA35 ? 'same as beta.35' : 'new result';
    it.skipIf(!run)(`${fixture} · ${set} · inner islands on (${label})`, async () => {
      const fx = buildStencilFixture(specByName.get(fixture)!);
      const res = prepareAiForLaser(fx.doc, OPTION_SETS[set]());
      expect(res.options.holdInnerIslands).toBe(true);
      expect(res.stats.floatingIslandsAfter).toBe(0);
      expect(res.preview.bridgePoints.length).toBe(bridges);
      expect(await sha256(canon(res))).toBe(hashOn === BETA35 ? goldenHash.get(fixture + '|' + set) : hashOn);
    }, (heavy ? HEAVY_TIMEOUT_MS[fixture] : 5_000) * 3 + 30_000);
  }

  it('both tables cover the same 54 runs, and only drawings that had loose islands change', () => {
    expect(GOLDEN_ON.map(([f, s2]) => f + '|' + s2)).toEqual(GOLDEN.map(([f, s2]) => f + '|' + s2));
    const changed = new Set(GOLDEN_ON.filter(([, , h]) => h !== BETA35).map(([f]) => f));
    expect([...changed].sort()).toEqual(['grid-12', 'grid-260', 'grid-400', 'm-grid-16', 'm-grid-36', 'm-grid-64', 'm-tight-40', 'ring-150']);
    expect(GOLDEN_ON.filter(([, , h]) => h === BETA35).length).toBe(30);
    // Off: exactly the same 24 runs got a new hash, only because "bridged islands" now counts held islands.
    expect(Object.keys(GOLDEN_OFF_NEW).sort()).toEqual(GOLDEN_ON.filter(([, , h]) => h !== BETA35).map(([f, s2]) => f + '|' + s2).sort());
  });

  it('with bridges on, leftover islands are reported as not held by the bridges, not as "enable bridges"', () => {
    const fx = buildStencilFixture(specByName.get('grid-12')!);
    for (const lang of ['en', 'da'] as const) {
      // Inner islands off: grid-12 keeps its two loose middle islands.
      const on = prepareAiForLaser(fx.doc, withoutHold(OPTION_SETS['ailaser-auto']()), null, lang);
      expect(on.stats.floatingIslandsAfter).toBeGreaterThan(0);
      const w = on.warnings.find((x) => /SCORE\/ENGRAVE/.test(x) && /(island|øer|ø )/.test(x))!;
      expect(w).toMatch(lang === 'da' ? /holdes ikke af de automatiske stensil-broer/ : /could not be held by the automatic stencil bridges/);
      expect(w).not.toMatch(/Auto stencil bridges|Auto stensil-broer/);
    }
    const off = prepareAiForLaser(fx.doc, { ...OPTION_SETS['ailaser-auto'](), floatingIslands: 'warn' });
    expect(off.warnings.some((x) => x.includes('enable "Auto stencil bridges"'))).toBe(true);
  });

  it('the bridge stage grows near-linearly with the islands (16 -> 64), as the heavy fixtures need', () => {
    // The rows-60 shape class (two rows of dense smooth islands in one hole) at 200 vertices per island. beta.35 grew
    // with the square of the islands (rows-60: 54 s); a growth check catches that on any load, unlike a budget.
    const rows = (islands: number) =>
      buildStencilFixture({ name: `rows-${islands}`, seed: 31, cols: islands / 2, rows: 2, islandVertices: 200, pitchMm: 9, gapMm: 1.4, marginMm: 3 });
    expectGrowth({
      label: 'AI -> Laser bridges, rows of islands',
      sizes: [16, 64],
      prepare: (islands) => rows(islands).doc,
      measure: (doc) => prepareAiForLaser(doc, getAiLaserPreset('auto')),
      check: (res) => expect(res.stats.floatingIslandsAfter).toBe(0),
    });
  }, 60_000);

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
