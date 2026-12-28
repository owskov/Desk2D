#!/usr/bin/env node
/**
 * Suite 01 — Release Hygiene, Matrix Completeness, Oracle Self-Test,
 * Additive Cloudflare `_headers`, 3-Phase SW CSP (`DEFECT-01` release-blocking),
 * Zero-Cookie/Zero-Third-Party Privacy, and Capture-Time Canary Token Redaction.
 */
import fs from 'node:fs';
import { watchLocalCookies } from '../../website/tools/local-cookie-check.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  SecretRedactor,
  waitForDesk2dReady,
  waitForPageCondition,
} from '../harness/browser.mjs';
import { formatProductNameFindings, scanProductNames } from '../harness/productNames.mjs';
import { LabSuiteRunner, LAB_ROOT, REPO_ROOT, assert } from '../harness/runner.mjs';
import {
  parseCloudflareHeaders,
  resolveMergedHeaders,
  startCanaryTargetServer,
  startStaticAppServer,
} from '../harness/staticServer.mjs';
import { validateMatricesAgainstSource } from '../matrices/generate-matrices.mjs';
import { canonicalizeF2d, diffCanonicalF2d } from '../oracle/canonicalF2d.mjs';
import { measureDwgLossCategories } from '../oracle/dwgOracle.mjs';
import { evaluatePostconditions, verifyFilletTangency } from '../oracle/geomInvariants.mjs';
import { classifyMissionOutcome } from '../luna/governance.mjs';
import { checkManifestProvenanceFreshness, parseGitStatusZ } from '../scripts/build-profiles.mjs';
import { didCommandSweepRespond } from './02-cad-ui-and-commands-e2e.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');

export async function runSuite01({ releaseCandidate = false } = {}) {
  const redactor = new SecretRedactor();
  const runner = new LabSuiteRunner('01-release-hygiene-and-csp', { releaseCandidate, redactor });
  console.log('\n=== Suite 01: Release Hygiene, Oracles, Additive _headers & 3-Phase SW CSP ===');

  // 1.1 Matrix meta-test + Independent Canonical Oracle Negative Self-Test
  await runner.test('1.1 Matrix completeness (full catalog v1/v2 parity & Node/desktop MCP tools) & canonical oracle self-test', async () => {
    const val = validateMatricesAgainstSource();
    assert(val.ok, `${val.maturityErrors.join(", ")} Unmapped commands (${val.missingCmds.join(',')}) or missing/misclassified MCP tools (${val.missingTools.join(',')})`);
    assert(val.v1Count >= 195 && val.v2Count > val.v1Count, `Expected v1Count>=195 & v2>v1, got ${val.v1Count}/${val.v2Count}`);
    assert(val.mcpToolCount >= 25, `Expected >=25 MCP tools, got ${val.mcpToolCount}`);

    // Prove canonical oracle catches: (a) wrong geometry, (b) swapped DRAWORDER, (c) layer freeze drop, (d) dangling ref
    const base = {
      document: {
        settings: { units: 'mm' },
        currentLayer: '0',
        layers: [
          { name: '0', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true },
          { name: 'FROZEN_L', color: '#ff0000', visible: true, frozen: true, locked: false, printable: true },
        ],
        blocks: {},
        layouts: [],
        constraints: [],
        entities: [
          { id: 'a1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
          { id: 'a2', type: 'circle', layer: '0', center: { x: 50, y: 50 }, radius: 20 },
        ],
      },
    };
    const sameDifferentIds = JSON.parse(JSON.stringify(base));
    sameDifferentIds.document.entities[0].id = 'renamed_1';
    sameDifferentIds.document.entities[1].id = 'renamed_2';
    assert(diffCanonicalF2d(base, sameDifferentIds).ok, 'Canonical diff should ignore volatile IDs');

    const badGeom = JSON.parse(JSON.stringify(base));
    badGeom.document.entities[1].radius = 20.5;
    assert(!diffCanonicalF2d(base, badGeom).ok, 'Oracle MUST fail on wrong geometry');

    const swappedOrder = JSON.parse(JSON.stringify(base));
    swappedOrder.document.entities.reverse();
    assert(!diffCanonicalF2d(base, swappedOrder).ok, 'Oracle MUST fail on swapped DRAWORDER');

    const unfrozen = JSON.parse(JSON.stringify(base));
    unfrozen.document.layers[1].frozen = false;
    assert(!diffCanonicalF2d(base, unfrozen).ok, 'Oracle MUST fail on changed layer frozen flag');

    const dangling = JSON.parse(JSON.stringify(base));
    dangling.document.entities.push({ id: 'bad', type: 'line', layer: 'NON_EXISTENT', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } });
    assert(canonicalizeF2d(dangling).danglingRefs.length === 1, 'Oracle MUST detect dangling layer reference');

    // Prove canonical diff detects currentLayer & Paper Space viewport camera drift, and rejects empty postconditions!
    const layerChange = JSON.parse(JSON.stringify(base));
    layerChange.document.currentLayer = 'FROZEN_L';
    assert(!diffCanonicalF2d(base, layerChange).ok, 'Oracle MUST detect currentLayer change');

    const withVpA = JSON.parse(JSON.stringify(base));
    withVpA.document.layouts = [{ name: 'L1', viewports: [{ x: 0, y: 0, width: 100, height: 80, scale: 1, camera: { x: 10, y: 20, zoom: 1 }, frozenLayers: [] }], paperEntities: [] }];
    const withVpB = JSON.parse(JSON.stringify(withVpA));
    withVpB.document.layouts[0].viewports[0].camera.x = 55;
    assert(!diffCanonicalF2d(withVpA, withVpB).ok, 'Oracle MUST detect Paper Space viewport camera drift');
    assert(!evaluatePostconditions(base.document, []).ok, 'evaluatePostconditions MUST reject empty array');

    // Prove canonical diff detects dimensional constraint targetValue & pointIndices drift!
    const withConstA = JSON.parse(JSON.stringify(base));
    withConstA.document.constraints = [{ id: 'c1', category: 'dimensional', kind: 'distance', entityIds: ['a1', 'a2'], pointIndices: [0, 1], targetValue: 40 }];
    const withConstVal = JSON.parse(JSON.stringify(withConstA));
    withConstVal.document.constraints[0].targetValue = 400;
    assert(!diffCanonicalF2d(withConstA, withConstVal).ok, 'Oracle MUST detect constraint targetValue drift (40 -> 400)');
    const withConstSwap = JSON.parse(JSON.stringify(withConstA));
    withConstSwap.document.constraints[0].pointIndices = [1, 0];
    assert(!diffCanonicalF2d(withConstA, withConstSwap).ok, 'Oracle MUST detect constraint pointIndices swap');

    // Prove geomInvariants rejects open triangle for area & disconnected/wrong-quadrant fillet arc!
    const openTriDoc = {
      entities: [{ id: 'p1', type: 'polyline', layer: '0', closed: false, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }],
    };
    assert(
      !evaluatePostconditions(openTriDoc, [{ kind: 'geom', select: { type: 'polyline' }, predicate: 'area', value: 50, tol: 1e-2 }]).ok,
      'geomInvariants area predicate MUST reject open polyline',
    );
    const badFillet = verifyFilletTangency(
      { p1: { x: 0, y: 0 }, p2: { x: 90, y: 0 } },
      { p1: { x: 100, y: 10 }, p2: { x: 100, y: 100 } },
      { center: { x: 110, y: 10 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 },
      10,
      1e-2,
      { expectedCenter: { x: 90, y: 10 } },
    );
    assert(!badFillet.ok, 'verifyFilletTangency MUST reject disconnected / wrong-quadrant arc');

    // Prove verifyFilletTangency rejects complementary 270° reflex arc (same center, radius, endpoints, swapped start/end)!
    const reflexFillet = verifyFilletTangency(
      { p1: { x: 0, y: 0 }, p2: { x: 90, y: 0 } },
      { p1: { x: 100, y: 10 }, p2: { x: 100, y: 100 } },
      { center: { x: 90, y: 10 }, radius: 10, startAngle: 0, endAngle: -Math.PI / 2, clockwise: false },
      10,
      1e-2,
      { expectedCenter: { x: 90, y: 10 }, expectedSweepRad: Math.PI / 2 },
    );
    assert(!reflexFillet.ok, 'verifyFilletTangency MUST reject complementary 270° reflex fillet arc');

    // Prove dwgOracle catches dropped 1-of-2 polylines, flattened bulge, altered ARC sweep, missing TEXT height, rotated TEXT, shifted TEXT pos, and unexpected extra entity!
    const dwgSrc = {
      document: {
        entities: [
          { id: 'pl1', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 0, y: 0, bulge: 0.5 }, { x: 10, y: 0, bulge: 0 }, { x: 10, y: 10, bulge: 0 }, { x: 0, y: 10, bulge: 0 }] },
          { id: 'pl2', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 20, y: 10 }] },
          { id: 'ar1', type: 'arc', layer: '0', center: { x: 50, y: 50 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
          { id: 'tx1', type: 'text', layer: '0', position: { x: 5, y: 5 }, text: 'HI', height: 4, rotation: 0 },
          { id: 'tx2', type: 'text', layer: '0', position: { x: 15, y: 5 }, text: 'ROT', height: 4, rotation: 0 },
        ],
      },
    };
    const badRaw = {
      countsByType: { LWPOLYLINE: 1, ARC: 1, TEXT: 2, LINE: 1 },
      rawEntities: [
        { type: 'LWPOLYLINE', closed: true, vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 10, y: 0, bulge: 0 }, { x: 10, y: 10, bulge: 0 }, { x: 0, y: 10, bulge: 0 }] }, // flattened bulge 0.5 -> 0!
        { type: 'ARC', center: { x: 50, y: 50 }, radius: 10, startAngle: 0, endAngle: Math.PI }, // wrong sweep!
        { type: 'TEXT', text: 'HI', startPoint: { x: 5, y: 5 } }, // missing height!
        { type: 'TEXT', text: 'ROT', startPoint: { x: 15, y: 5 }, textHeight: 4, rotation: Math.PI / 2 }, // shifted +90° rotation!
        { type: 'LINE', startPoint: { x: 1, y: 1 }, endPoint: { x: 2, y: 2 } }, // unexpected extra entity!
      ],
    };
    const dwgNeg = measureDwgLossCategories(dwgSrc, badRaw);
    assert(
      dwgNeg.undeclaredLosses.filter((m) => m.includes('missing from raw')).length === 5,
      `dwgOracle negative probe should flag all 5 corrupted/missing source primitives (flattened bulge, poly2, arc sweep, dropped height, rotated text), got: ${dwgNeg.undeclaredLosses.join('; ')}`,
    );
    // Independently prove an otherwise-clean DWG with 1 unexpected extra entity is rejected!
    const cleanSrc = {
      document: {
        entities: [{ id: 'l1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      },
    };
    const extraRaw = {
      countsByType: { LINE: 2 },
      rawEntities: [
        { type: 'LINE', startPoint: { x: 0, y: 0 }, endPoint: { x: 10, y: 0 } },
        { type: 'LINE', startPoint: { x: 50, y: 50 }, endPoint: { x: 60, y: 50 } },
      ],
    };
    const extraCheck = measureDwgLossCategories(cleanSrc, extraRaw);
    assert(
      extraCheck.undeclaredLosses.length === 1 && /Unexpected extra entity/i.test(extraCheck.undeclaredLosses[0]),
      `dwgOracle MUST reject unexpected extra raw DWG entity, got: ${extraCheck.undeclaredLosses.join('; ')}`,
    );
    // Independently prove non-finite raw polyline bulge (`NaN`) is rejected!
    const nanBulgeSrc = {
      document: {
        entities: [{ id: 'pl_nan', type: 'polyline', layer: '0', closed: false, vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 10, y: 0, bulge: 0 }] }],
      },
    };
    const nanBulgeRaw = {
      countsByType: { LWPOLYLINE: 1 },
      rawEntities: [{ type: 'LWPOLYLINE', closed: false, vertices: [{ x: 0, y: 0, bulge: Number.NaN }, { x: 10, y: 0, bulge: 0 }] }],
    };
    assert(
      measureDwgLossCategories(nanBulgeSrc, nanBulgeRaw).undeclaredLosses.length >= 1,
      'dwgOracle MUST reject non-finite (NaN) raw polyline bulge!',
    );

    // Prove provenance parser preserves unquoted non-ASCII filenames & renames from `git status -z`!
    const parsedZ = parseGitStatusZ('?? src/Café.ts\0R  src/new_ÅØ.ts\0src/old_ÅØ.ts\0');
    assert(
      parsedZ.length === 2 &&
        parsedZ.some((e) => e.path === 'src/Café.ts' && e.status === '??') &&
        parsedZ.some((e) => e.path === 'src/new_ÅØ.ts' && e.origPath === 'src/old_ÅØ.ts'),
      `parseGitStatusZ failed on non-ASCII / rename records: ${JSON.stringify(parsedZ)}`,
    );

    // Prove 225-command sweep detector is immune to 10-line ring-buffer eviction by an echo-only `> PROPERTIES`!
    const full10 = ['*Cancel*', '> A', 'ok', '*Cancel*', '> B', 'ok', '*Cancel*', '> C', 'ok', '*Cancel*'];
    const evictedEchoOnly = [...full10.slice(1), '> PROPERTIES'];
    const bSnap = { cmdRev: 10, docRev: 5, openModal: null, paint0: 20, logsKey: full10.join('\n') };
    assert(
      !didCommandSweepRespond(bSnap, { cmdRev: 10, docRev: 5, openModal: null, paint0: 20, lastLogs: evictedEchoOnly }),
      'didCommandSweepRespond MUST reject echo-only `> PROPERTIES` even when it evicts an older `*Cancel*` line!',
    );
    const withPostEcho = [...full10.slice(2), '> ORTHO', 'Ortho: ON'];
    assert(
      didCommandSweepRespond(bSnap, { cmdRev: 10, docRev: 5, openModal: null, paint0: 20, lastLogs: withPostEcho }),
      'didCommandSweepRespond MUST accept a genuine non-echo handler log emitted after `> ORTHO`!',
    );
    const directNoEcho = [...full10.slice(1), 'BSAVE: Not currently in Block Editor (run BEDIT first).'];
    assert(
      didCommandSweepRespond(bSnap, { cmdRev: 10, docRev: 5, openModal: null, paint0: 20, lastLogs: directNoEcho }),
      'didCommandSweepRespond MUST accept a genuine direct non-echo handler log (e.g. BSAVE/BCLOSE)!',
    );

    // Prove provenance freshness check rejects both top-level staleness AND partial-rebuild per-profile staleness!
    const staleTop = checkManifestProvenanceFreshness(
      { worktreeFingerprint: 'aaaa', profiles: { v1: { worktreeFingerprint: 'aaaa' } } },
      { worktreeFingerprint: 'bbbb' },
      ['v1'],
    );
    assert(!staleTop.worktreeMatchesBuild, 'Provenance freshness MUST fail when top-level worktree fingerprint is stale');
    const stalePartial = checkManifestProvenanceFreshness(
      { worktreeFingerprint: 'bbbb', profiles: { v1: { worktreeFingerprint: 'bbbb' }, mutants: { worktreeFingerprint: 'aaaa' } } },
      { worktreeFingerprint: 'bbbb' },
      ['v1', 'mutants'],
    );
    assert(
      !stalePartial.worktreeMatchesBuild && stalePartial.staleProfiles.length === 1,
      'Provenance freshness MUST fail when a partial rebuild leaves any required profile stale!',
    );

    // Prove governance distinguishes deterministic operator mistake (product healthy) from product bug!
    assert(
      classifyMissionOutcome({ oracleOk: false, replayPasses: 0, replayTotal: 3, harnessError: false, abortReason: null, referenceOracleOk: true }) === 'operator',
      'Deterministic wrong consumer plan when product passes reference check MUST classify as operator!',
    );
    assert(
      classifyMissionOutcome({ oracleOk: false, replayPasses: 1, replayTotal: 3, harnessError: false, abortReason: null, referenceOracleOk: false }) === 'product',
      '2/3 reproducible failure when product reference fails MUST classify as product!',
    );
    return { v1Count: val.v1Count, v2Count: val.v2Count, mcpToolCount: val.mcpToolCount };
  });

  // 1.2 Additive Cloudflare `_headers` parser & `/cad` subpath prefix test
  await runner.test('1.2 Additive Cloudflare _headers rule merging on /, /index.html, /sw.js, and /cad subpath', async () => {
    const v1HeadersRaw = fs.readFileSync(path.join(BUILDS, 'dist-v1', '_headers'), 'utf8');
    const rules = parseCloudflareHeaders(v1HeadersRaw);
    for (const p of ['/', '/index.html']) {
      const merged = resolveMergedHeaders(rules, p);
      assert(Boolean(merged['Content-Security-Policy']), `${p} missing inherited /* Content-Security-Policy`);
      assert(merged['Cache-Control'] === 'no-cache, must-revalidate', `${p} missing Cache-Control`);
      assert(
        merged['Content-Security-Policy'].includes("connect-src 'self' data: blob:;"),
        `v1 CSP must strictly lock connect-src 'self' data: blob:; got ${merged['Content-Security-Policy']}`,
      );
    }
    const swMerged = resolveMergedHeaders(rules, '/sw.js');
    assert(swMerged['Service-Worker-Allowed'] === '/', '/sw.js missing Service-Worker-Allowed: /');
    assert(swMerged['Cache-Control'].includes('no-store'), '/sw.js missing no-store');

    const v2HeadersRaw = fs.readFileSync(path.join(BUILDS, 'dist-v2', '_headers'), 'utf8');
    const v2Merged = resolveMergedHeaders(parseCloudflareHeaders(v2HeadersRaw), '/');
    assert(
      v2Merged['Content-Security-Policy'].includes('http://127.0.0.1:*'),
      'v2 _headers must allow loopback connect-src for Live Bridge & local LLMs (DEFECT-02)',
    );

    // Subpath `/cad` prefix stripping verification
    const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1'), mountPrefix: '/cad' });
    try {
      const r = await fetch(`${srv.baseUrl}/`);
      assert(r.status === 200, `GET /cad/ returned ${r.status}`);
      assert(Boolean(r.headers.get('content-security-policy')), '/cad/ missing CSP after prefix strip');
      assert(r.headers.get('cache-control') === 'no-cache, must-revalidate', '/cad/ missing Cache-Control');
    } finally {
      await srv.close();
    }
  });

  // 1.3 Production v1 bundle purity, mutant sentinel, v1-test @agent tree-shake, full branding & license hygiene
  await runner.test('1.3 Bundle purity (dist-v1, dist-v1-test, dist-mutants), branding scan, dual licenses & Tauri CSP', async () => {
    const readJsBundle = (dir) => {
      const assets = path.join(dir, 'assets');
      return fs
        .readdirSync(assets)
        .filter((f) => f.endsWith('.js'))
        .map((f) => fs.readFileSync(path.join(assets, f), 'utf8'))
        .join('\n');
    };

    const MUTANT_ID_RE =
      /\b(?:M01_CROSSING_INVERT|M02_GRIP_DROP_OFFSET|M03_DPR_WRONG_DIVISOR|M04_SNAP_DISABLED|M05_GEOM_BULGE_SIGN|M06_FILLET_RADIUS_EPS|M07_DRAWORDER_SWAP|M08_LAYER_FREEZE_DROP|M09_DWG_UNDECLARED_DROP|M10_UNDO_SKIP|M11_BRIDGE_CONFLICT_DROP|M12_BRIDGE_ECHO_LOOP|M13_AUTOSAVE_CORRUPT|M14_PAPER_SPACE_ALLOW_DRAW|M15_LOCKED_LAYER_DELETE|isMutantActive)\b/;
    const PROD_FORBIDDEN_TEST_MARKERS = [
      '__DESK2D_TEST__',
      '__DESK2D_MUTANT_ACTIVE__',
      '__FREE2DCAD_TEST_HOOKS__',
      '__FREE2DCAD_MUTANT_HARNESS__',
    ];

    const v1Js = readJsBundle(path.join(BUILDS, 'dist-v1'));
    for (const m of ['AI & Voice Drafting Assistant', 'Ollama / OpenAI', 'Live MCP Co-pilot Bridge', 'AICHAT', 'AICONNECT', 'AISCRIPT', 'Write a script with AI', 'Connect AI Agent', 'mcp_next_request', 'sync-from-ui', 'new EventSource', 'EventSource.CLOSED', ...PROD_FORBIDDEN_TEST_MARKERS]) {
      assert(!v1Js.includes(m), `Forbidden marker "${m}" leaked into production dist-v1!`);
    }
    assert(!MUTANT_ID_RE.test(v1Js), `Mutant ID string leaked into production dist-v1: ${v1Js.match(MUTANT_ID_RE)?.[0]}`);

    // Also scan production dist-v2, root dist/ (if built), AND shipped dist-agent/*.mjs binaries!
    const v2Js = readJsBundle(path.join(BUILDS, 'dist-v2'));
    for (const m of PROD_FORBIDDEN_TEST_MARKERS) {
      assert(!v2Js.includes(m), `Forbidden test/mutant marker "${m}" leaked into production dist-v2!`);
    }
    assert(!MUTANT_ID_RE.test(v2Js), `Mutant ID string leaked into production dist-v2: ${v2Js.match(MUTANT_ID_RE)?.[0]}`);

    const rootDistAssets = path.join(REPO_ROOT, 'dist', 'assets');
    if (fs.existsSync(rootDistAssets)) {
      const rootJs = readJsBundle(path.join(REPO_ROOT, 'dist'));
      for (const m of PROD_FORBIDDEN_TEST_MARKERS) {
        assert(!rootJs.includes(m), `Forbidden marker "${m}" leaked into root dist/!`);
      }
      assert(!MUTANT_ID_RE.test(rootJs), `Mutant ID string leaked into root dist/: ${rootJs.match(MUTANT_ID_RE)?.[0]}`);
    }

    for (const binName of ['mcp-server.mjs', 'free2dcad-cli.mjs']) {
      const binPath = path.join(REPO_ROOT, 'dist-agent', binName);
      assert(fs.existsSync(binPath), `Expected built agent binary at ${binPath}`);
      const binCode = fs.readFileSync(binPath, 'utf8');
      for (const m of PROD_FORBIDDEN_TEST_MARKERS) {
        assert(!binCode.includes(m), `Forbidden test/mutant marker "${m}" leaked into dist-agent/${binName}!`);
      }
      assert(!MUTANT_ID_RE.test(binCode), `Mutant ID string leaked into dist-agent/${binName}: ${binCode.match(MUTANT_ID_RE)?.[0]}`);
    }

    const v1TestJs = readJsBundle(path.join(BUILDS, 'dist-v1-test'));
    assert(v1TestJs.includes('__DESK2D_TEST__'), 'dist-v1-test should include __DESK2D_TEST__');
    assert(!v1TestJs.includes('__DESK2D_MUTANT_ACTIVE__'), 'dist-v1-test must NOT include mutant sentinel');
    assert(!MUTANT_ID_RE.test(v1TestJs), `Mutant ID leaked into dist-v1-test: ${v1TestJs.match(MUTANT_ID_RE)?.[0]}`);
    assert(!v1TestJs.includes('sync-from-ui'), 'dist-v1-test must keep @agent/LiveBridge tree-shaken out!');

    const mutJs = readJsBundle(path.join(BUILDS, 'dist-mutants'));
    assert(mutJs.includes('__DESK2D_MUTANT_ACTIVE__'), 'dist-mutants MUST emit un-minified __DESK2D_MUTANT_ACTIVE__ sentinel');

    // Third-party CAD product names: the same scan npm test runs (harness/productNames.mjs), over app code,
    // all UI and Help locales, CHANGELOG (Unreleased and the current version) and RELEASE_NOTES. Lists every finding.
    const productNameFindings = scanProductNames({ repoRoot: REPO_ROOT });
    assert(productNameFindings.length === 0, formatProductNameFindings(productNameFindings));

    // Dual license check (root + test-lab)
    for (const args of [['scripts/check-licenses.mjs'], ['scripts/check-licenses.mjs', '--dir', 'test-lab/node_modules']]) {
      const r = spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8' });
      assert(r.status === 0, `check-licenses failed for ${args.join(' ')}: ${r.stderr || r.stdout}`);
    }

    // Tauri CSP strict check (zero bare wildcard https: or invalid [::1]:*!)
    const tauriConf = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    const csp = tauriConf.app?.security?.csp || '';
    assert(csp.includes("'wasm-unsafe-eval'"), 'Tauri CSP must allow wasm-unsafe-eval');
    assert(csp.includes('http://127.0.0.1:*'), 'Tauri CSP must allow loopback bridge/AI');
    const hasBareHttps = /\bhttps:(\s|;|$)/.test(csp);
    assert(!hasBareHttps, `Tauri clean v1 CSP must NOT allow bare wildcard https: (got: ${csp})`);
    assert(!csp.includes('[::1]'), 'Tauri CSP must not contain invalid CSP3 IPv6 [::1]:* literal');

    // Inspect release source/desk2d-source.zip entries (MANDATORY on --release-candidate!)
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const releaseZip = path.join(REPO_ROOT, 'release', `Desk2D-v${pkg.version}-win-x64.zip`);
    if (releaseCandidate) {
      assert(fs.existsSync(releaseZip), `Release-candidate gate requires packaged release ZIP at ${releaseZip}`);
    }
    let sourceZipChecked = false;
    let portableDistParityVerified = false;
    if (fs.existsSync(releaseZip)) {
      const distV1Dir = path.join(BUILDS, 'dist-v1').replace(/'/g, "''");
      const ps = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('${releaseZip}'); try { $e=$z.Entries | Where-Object { $_.FullName -like '*desk2d-source.zip' } | Select-Object -First 1; $ms=New-Object IO.MemoryStream; $s=$e.Open(); $s.CopyTo($ms); $s.Dispose(); $ms.Position=0; $sz=New-Object IO.Compression.ZipArchive($ms); $bad=$sz.Entries | Where-Object { $_.FullName -match '(test-lab/|dist-v|dist-mutants/|\\.wrangler/|playwright-report/|\\.cache/|website/dist/|website/_capture/|\\.tar\\.gz$|\\.tgz$)' } | Select-Object -ExpandProperty FullName; $sz.Dispose(); $ms.Dispose(); if ($bad) { Write-Output ($bad -join [Environment]::NewLine); exit 2 }; $sha=[Security.Cryptography.SHA256]::Create(); $zipMap=@{}; foreach($en in $z.Entries){ if($en.FullName -match '^[^/]+/dist/(.+)$' -and -not $en.FullName.EndsWith('/')){ $rel=$Matches[1]; $es=$en.Open(); $zipMap[$rel]=[BitConverter]::ToString($sha.ComputeHash($es)).Replace('-','').ToLowerInvariant(); $es.Dispose() } }; $diskRoot=(Resolve-Path '${distV1Dir}').Path; $diskMap=@{}; Get-ChildItem -Path $diskRoot -Recurse -File | ForEach-Object { $rel=$_.FullName.Substring($diskRoot.Length+1).Replace('\\','/'); $diskMap[$rel]=[BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($_.FullName))).Replace('-','').ToLowerInvariant() }; if($zipMap.Count -ne $diskMap.Count){ Write-Output "ZIP dist count $($zipMap.Count) != dist-v1 count $($diskMap.Count)"; exit 3 }; foreach($k in $diskMap.Keys){ if($zipMap[$k] -ne $diskMap[$k]){ Write-Output "ZIP dist SHA mismatch on $k"; exit 4 } } } finally { $z.Dispose() }`,
        ],
        { encoding: 'utf8' },
      );
      assert(ps.status === 0, `Release ZIP hygiene / dist-v1 parity failed (exit ${ps.status}): ${ps.stdout || ps.stderr}`);
      sourceZipChecked = true;
      portableDistParityVerified = true;
    }
    return { tauriHasBareHttpsAuditFlag: hasBareHttps, sourceZipChecked, portableDistParityVerified };
  });

  // 1.4 DEFECT-01 Release-Blocking 3-Phase CSP + Zero-Cookie + Zero-Third-Party Gate on Hook-Free dist-v1
  await runner.test('1.4 Hook-free dist-v1: Zero cookies, zero 3rd-party requests, and 3-phase CSP (first load, SW reload, offline reload)', async () => {
    const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1') });
    const canary = await startCanaryTargetServer();
    const browser = await launchEdgeBrowser({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
      const page = await context.newPage();
      const guards = await attachDesk2dPageGuards(page, { redactor });
      const session = await context.newCDPSession(page);
      const cookieCheck = await watchLocalCookies(srv.baseUrl, (method, params) => session.send(method, params));
      for (const event of ['Runtime.bindingCalled', 'Network.requestWillBeSent', 'Network.responseReceived', 'Network.responseReceivedExtraInfo']) {
        session.on(event, (params) => cookieCheck.onEvent(event, params));
      }
      const expectedWorker = fs.readFileSync(path.join(BUILDS, 'dist-v1', 'sw.js'));
      assert(await cookieCheck.checkWorkerScript('/sw.js', expectedWorker), 'Unexpected service worker script or cookie access');
      // HTTP responses from this static server (including requests made
      // by workers) can only set cookies through its parsed header rules.
      const setsCookie = srv.rules.some(({ headers }) =>
        headers.some(([name]) => name.toLowerCase() === 'set-cookie'));
      const workers = [];
      context.on('serviceworker', (worker) => {
        if (new URL(worker.url()).origin !== srv.origin) return;
        workers.push(worker.evaluate(() => {
          // A worker can set a cookie for a path the page never requests.
          if (!self.cookieStore) return;
          const set = CookieStore.prototype.set;
          CookieStore.prototype.set = function (...args) {
            self.__cookieWrite = true;
            return set.apply(this, args);
          };
        }).then(() => worker, () => null));
      });
      const checkPrivacy = async () => {
        assert(new URL(page.url()).origin === srv.origin, 'Unexpected navigation origin');
        assert(await cookieCheck.clean() && !setsCookie, 'Unexpected cookie write or Set-Cookie');
        for (const worker of await Promise.all(workers)) {
          assert(worker && await worker.evaluate(() => !self.__cookieWrite), 'Service worker cookie check failed');
        }
        assert(guards.telemetry.thirdPartyRequests.length === 0, 'Unexpected third-party request');
      };

      const probeCspBlock = async (phaseLabel) => {
        canary.resetHits();
        const beforeCount = (await guards.collectCspViolations()).length;
        const result = await page.evaluate(async (targetUrl) => {
          try {
            await fetch(`${targetUrl}/csp-probe`);
            return { blocked: false };
          } catch (err) {
            return { blocked: true, msg: String(err) };
          }
        }, canary.url);
        // Wait briefly for securitypolicyviolation event delivery
        await page.waitForFunction(
          (minLen) => (window.__DESK2D_CSP_VIOLATIONS__?.length ?? 0) > minLen,
          beforeCount,
          { timeout: 4000 },
        );
        const afterViolations = await guards.collectCspViolations();
        assert(result.blocked, `[${phaseLabel}] Fetch to ${canary.url} should have been blocked by CSP!`);
        assert(afterViolations.length > beforeCount, `[${phaseLabel}] Expected securitypolicyviolation event!`);
        assert(canary.hits.length === 0, `[${phaseLabel}] Canary target server received ${canary.hits.length} hit(s) despite CSP!`);
        return afterViolations[afterViolations.length - 1];
      };

      // Phase A: First load
      const firstNav = await page.goto(srv.baseUrl + '/', { waitUntil: 'load' });
      assert(firstNav && firstNav.status() === 200, 'First load did not return 200');
      assert(Boolean(firstNav.headers()['content-security-policy']), 'First load missing CSP header');
      await waitForDesk2dReady(page, { requireTestHooks: false });

      const hasTestHook = await page.evaluate(() => Boolean(window.__DESK2D_TEST__));
      assert(!hasTestHook, 'Hook-free dist-v1 must NOT expose window.__DESK2D_TEST__!');
      await checkPrivacy();
      assert((await page.locator('[data-testid="ribbon-ai"]').count()) === 0, 'Clean v1 must NOT render AI ribbon button');
      await probeCspBlock('Phase A (First Load)');
      await checkPrivacy();

      // Wait for Service Worker install + controller activation!
      await waitForPageCondition(page,
        async (origin) => {
          if (location.origin !== origin) throw new Error('Service worker origin changed');
          if (!navigator.serviceWorker) return false;
          const reg = await navigator.serviceWorker.ready;
          return Boolean(reg.active && navigator.serviceWorker.controller);
        },
        srv.origin,
        { timeout: 20000 },
      );

      // Phase B: SW-Controlled Reload (proves DEFECT-01 fix!)
      const swNav = await page.reload({ waitUntil: 'load' });
      assert(swNav && swNav.status() === 200, 'SW-controlled reload did not return 200');
      const swCspHeader = swNav.headers()['content-security-policy'] || '';
      assert(
        swCspHeader.includes("connect-src 'self' data: blob:"),
        `DEFECT-01 REGRESSION: SW-controlled reload dropped CSP header! Got: "${swCspHeader}"`,
      );
      await waitForDesk2dReady(page, { requireTestHooks: false });
      await checkPrivacy();
      await probeCspBlock('Phase B (SW-Controlled Reload)');
      await checkPrivacy();

      // Phase C: Offline Reload (proves BOTH cached CSP header AND securitypolicyviolation while offline!)
      await context.setOffline(true);
      const offlineNav = await page.reload({ waitUntil: 'load' });
      assert(offlineNav && offlineNav.status() === 200, 'Offline SW reload did not return 200');
      const offlineCspHeader = offlineNav.headers()['content-security-policy'] || '';
      assert(
        offlineCspHeader.includes("connect-src 'self' data: blob:"),
        `DEFECT-01 REGRESSION: Offline SW reload dropped CSP header! Got: "${offlineCspHeader}"`,
      );
      await waitForDesk2dReady(page, { requireTestHooks: false });
      await checkPrivacy();
      await probeCspBlock('Phase C (Offline Reload)');
      await checkPrivacy();

      await context.close();
      return { cookies: 0, thirdPartyRequests: 0, phasesVerified: ['first-load', 'sw-controlled-reload', 'offline-reload'] };
    } finally {
      await browser.close();
      await canary.close();
      await srv.close();
    }
  });

  // 1.5 Capture-Time Canary Token Secret-Leak Self-Test (including split-chunk OS pipe boundary test!)
  await runner.test('1.5 Capture-time secret redaction canary & split-chunk pipe check', async () => {
    const fakeCanaryToken = 'CANARY_SECRET_TOK_9f8e7d6c5b4a3210';
    redactor.register(fakeCanaryToken);
    const sampleSse = `http://127.0.0.1:54321/events?token=${fakeCanaryToken}&sessionId=default`;
    const sampleHeader = `Authorization: Bearer ${fakeCanaryToken}`;
    const sampleStderr = `[free2dcad-mcp] Live Co-pilot Bridge listening at http://127.0.0.1:54321 (token: ${fakeCanaryToken})`;
    for (const raw of [sampleSse, sampleHeader, sampleStderr]) {
      const cleaned = redactor.redact(raw);
      assert(!cleaned.includes(fakeCanaryToken), `Canary token leaked in redacted string: ${cleaned}`);
    }
    // Split-chunk simulation: token arrives across 2 chunks before redaction of buffered stream
    const splitA = '[free2dcad-mcp] Bridge listening (token: UNREG_SPLIT_TOK_1122';
    const splitB = '3344556677889900)\n';
    const bufferedCleaned = redactor.redact(splitA + splitB);
    assert(!bufferedCleaned.includes('UNREG_SPLIT_TOK_1122') && !bufferedCleaned.includes('3344556677889900'), `Split-chunk token leaked: ${bufferedCleaned}`);
  });

  return runner.writeReport('suite01-hygiene-csp');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rc = process.argv.includes('--release-candidate');
  const { outPath, summary } = await runSuite01({ releaseCandidate: rc });
  console.log(`[Suite 01] ${summary.ok ? 'PASS' : 'FAIL'} (${JSON.stringify(summary.counts)}) -> ${outPath}`);
  process.exit(summary.ok ? 0 : 1);
}
