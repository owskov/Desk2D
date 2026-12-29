import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  submitCli,
  waitForDesk2dReady,
  waitForDocRevision,
  waitForPaintRevision,
  worldToPagePoint,
} from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { LabSuiteRunner, assert } from '../harness/runner.mjs';
import { verifyBuildManifestArtifacts } from '../scripts/build-profiles.mjs';
import { appendHistoryEntry, readAppVersionInfo } from '../harness/historyLedger.mjs';
import {
  evaluatePostconditions,
  pointDistance,
  verifyFilletTangency,
} from '../oracle/geomInvariants.mjs';
import { diffCanonicalF2d } from '../oracle/canonicalF2d.mjs';
import { loadCorpusEntries } from '../corpus/manage-corpus.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const BUILDS = path.join(REPO_ROOT, 'test-lab', '.builds');
const RUNS_DIR = path.join(REPO_ROOT, 'test-lab', 'runs');

async function startBlank(page) {
  await page.keyboard.press('Escape');
  await submitCli(page, 'NEW');
  await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? -1) === 0, null, { timeout: 8000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function getActiveDoc(page) {
  const raw = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
  return JSON.parse(raw).document;
}

async function getLastLogs(page, n = 8) {
  return page.evaluate((k) => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).slice(-k), n);
}

function findNonFiniteCoords(obj, prefix = 'doc', hits = []) {
  if (hits.length >= 5 || obj === null || obj === undefined) return hits;
  if (typeof obj === 'number') {
    if (!Number.isFinite(obj)) hits.push(`${prefix}=${String(obj)}`);
    return hits;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < Math.min(obj.length, 4000) && hits.length < 5; i++) {
      findNonFiniteCoords(obj[i], `${prefix}[${i}]`, hits);
    }
    return hits;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'dataUrl' || k === 'id') continue;
      findNonFiniteCoords(v, `${prefix}.${k}`, hits);
      if (hits.length >= 5) break;
    }
  }
  return hits;
}

async function assertLiveFiniteGeometry(page, label) {
  const bad = await page.evaluate(() => window.__DESK2D_TEST__.findNonFiniteGeometry());
  assert(
    Array.isArray(bad) && bad.length === 0,
    `${label}: live non-finite geometry detected before JSON serialization: ${JSON.stringify(bad.slice(0, 5))}`,
  );
}

async function newCleanPage(browser, baseUrl, { acceptDownloads = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 840 }, acceptDownloads });
  const page = await context.newPage();
  const guards = await attachDesk2dPageGuards(page);
  await page.goto(baseUrl + '/', { waitUntil: 'load' });
  await waitForDesk2dReady(page, { requireTestHooks: true });
  return { context, page, guards };
}

/**
 * Pure fail-closed selector for Suite 06 `6.7` feature-donor drawings (exported for verification).
 * Requires explicitly classified `featureDonor: true` or `corpusRole === 'feature-donor'` entries —
 * NEVER silently falls back to unclassified files by filename/ID substring!
 */
export function selectClassifiedFeatureDonors(entries, { minCount = 2, maxCount = 2 } = {}) {
  const classified = (entries || []).filter((e) => e && (e.featureDonor === true || e.corpusRole === 'feature-donor'));
  // Prefer authentic local-dropbox classified donors first, then classified public production-style donors
  const sorted = [...classified].sort((a, b) => {
    const aLocal = a.source === 'local-dropbox' ? 0 : 1;
    const bLocal = b.source === 'local-dropbox' ? 0 : 1;
    return aLocal - bLocal || String(a.id || '').localeCompare(String(b.id || ''));
  });
  const selected = sorted.slice(0, maxCount);
  assert(
    selected.length >= minCount,
    `Expected >= ${minCount} explicitly classified feature-donor drawings (featureDonor=true or corpusRole="feature-donor"), got ${selected.length}`,
  );
  return selected;
}

export async function runDeepFeaturesSuite({ recordHistory = false, releaseCandidate = false } = {}) {
  const verifiedBuild = verifyBuildManifestArtifacts(['v1-test'], {
    requireLiveWorktreeMatch: releaseCandidate,
  });
  const verInfo = readAppVersionInfo();
  const runner = new LabSuiteRunner('06-deep-features-e2e', {
    releaseCandidate,
    provenance: {
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      buildWorktreeFingerprint: verifiedBuild.manifest.worktreeFingerprint,
      liveWorktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
    },
  });

  console.log('\n=== Suite 06: Deep Functional E2E across ALL 11 Feature Categories + Real Feature-Donors ===');
  const srv = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
  const browser = await launchEdgeBrowser({ headless: true });

  try {
    // 6.1 DRAW category (LINE, PLINE closed, CIRCLE, ARC, RECTANG, POLYGON, ELLIPSE, POINT, XLINE, RAY)
    await runner.test('6.1 Draw category: LINE, PLINE, CIRCLE, ARC, RECTANG, POLYGON, ELLIPSE, POINT, XLINE & RAY oracles', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      await startBlank(page);

      // LINE (0,0) -> (100,0)
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '');

      // Closed PLINE triangle (0,50) -> (60,50) -> (30,90) -> C
      await submitCli(page, 'PLINE');
      await submitCli(page, '0,50');
      await submitCli(page, '60,50');
      await submitCli(page, '30,90');
      await submitCli(page, 'C');

      // CIRCLE at (150,50) R=25
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '150,50');
      await submitCli(page, '25');

      // 3-point ARC (200,0) -> (210,10) -> (220,0) (semicircle center (210,0) R=10)
      await submitCli(page, 'ARC');
      await submitCli(page, '200,0');
      await submitCli(page, '210,10');
      await submitCli(page, '220,0');

      // RECTANG (250,0) -> (300,40)
      await submitCli(page, 'RECTANG');
      await submitCli(page, '250,0');
      await submitCli(page, '300,40');

      // POLYGON 6-sided centered (350,50) inscribed R=20
      await submitCli(page, 'POLYGON');
      await submitCli(page, '6');
      await submitCli(page, '350,50');
      await submitCli(page, 'I');
      await submitCli(page, '20');

      // ELLIPSE axis (400,50) -> (440,50), minor half-axis 10
      await submitCli(page, 'ELLIPSE');
      await submitCli(page, '400,50');
      await submitCli(page, '440,50');
      await submitCli(page, '10');

      // POINT at (10,10) (continuous point mode -> finish with empty Enter)
      await submitCli(page, 'POINT');
      await submitCli(page, '10,10');
      await submitCli(page, '');

      // XLINE through (0,120) -> (10,120)
      await submitCli(page, 'XLINE');
      await submitCli(page, '0,120');
      await submitCli(page, '10,120');
      await submitCli(page, '');

      // RAY from (0,140) -> (10,140)
      await submitCli(page, 'RAY');
      await submitCli(page, '0,140');
      await submitCli(page, '10,140');
      await submitCli(page, '');

      const doc = await getActiveDoc(page);
      const pc = evaluatePostconditions(doc, [
        { kind: 'entityCount', type: 'line', eq: 1 },
        { kind: 'entityCount', type: 'circle', eq: 1 },
        { kind: 'entityCount', type: 'arc', eq: 1 },
        { kind: 'entityCount', type: 'ellipse', eq: 1 },
        { kind: 'entityCount', type: 'point', eq: 1 },
        { kind: 'entityCount', type: 'xline', eq: 1 },
        { kind: 'entityCount', type: 'ray', eq: 1 },
        { kind: 'entityCount', type: 'polyline', eq: 3 }, // triangle + rectang + hexagon
        { kind: 'geom', select: { type: 'line' }, predicate: 'length', value: 100, tol: 1e-4, quantifier: 'all' },
        { kind: 'geom', select: { type: 'circle' }, predicate: 'radius', value: 25, tol: 1e-4, quantifier: 'all' },
      ]);
      assert(pc.ok, `Draw postconditions failed: ${pc.failures.join('; ')}`);

      const arc = doc.entities.find((e) => e.type === 'arc');
      assert(arc && Math.abs(arc.radius - 10) < 1e-3 && pointDistance(arc.center, { x: 210, y: 0 }) < 1e-3, `3pt ARC mismatch: ${JSON.stringify(arc)}`);
      const polys = doc.entities.filter((e) => e.type === 'polyline');
      assert(polys.every((p) => p.closed), 'Triangle, Rectang, and Polygon must all be closed polylines');
      assert(polys.some((p) => p.vertices.length === 6), 'Expected 6-vertex hexagon polyline');
      assert(polys.some((p) => p.vertices.length === 4), 'Expected 4-vertex rectangle polyline');
      await assertLiveFiniteGeometry(page, '6.1 Draw');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Draw test');

      await context.close();
      return { entitiesCreated: doc.entities.length };
    });

    // 6.2 MODIFY category (MOVE, COPY, ROTATE, SCALE, MIRROR, EXPLODE, FILLET, CHAMFER, UNDO/REDO/OOPS)
    await runner.test('6.2 Modify category: MOVE, COPY, ROTATE, SCALE, MIRROR, EXPLODE, CHAMFER, FILLET, UNDO/REDO/OOPS oracles', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      await startBlank(page);

      // Draw line (0,0)->(40,0), select all, MOVE by (10,20) -> (10,20)->(50,20)
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '40,0');
      await submitCli(page, '');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'MOVE');
      await submitCli(page, '0,0');
      await submitCli(page, '10,20');
      let doc = await getActiveDoc(page);
      assert(doc.entities.length === 1 && pointDistance(doc.entities[0].p1, { x: 10, y: 20 }) < 1e-3 && pointDistance(doc.entities[0].p2, { x: 50, y: 20 }) < 1e-3, `MOVE oracle failed: ${JSON.stringify(doc.entities[0])}`);

      // COPY by (0,30) -> 2 lines, second at (10,50)->(50,50)
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'COPY');
      await submitCli(page, '0,0');
      await submitCli(page, '0,30');
      await submitCli(page, '');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 2, `COPY expected 2 entities, got ${doc.entities.length}`);

      // U (single-step undo) removes copy (back to 1), REDO restores copy (back to 2)
      await submitCli(page, 'U');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 1, `U after COPY expected 1, got ${doc.entities.length}`);
      await submitCli(page, 'REDO');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 2, `REDO after COPY expected 2, got ${doc.entities.length}`);

      // ERASE + OOPS restores erased geometry!
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'ERASE');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 0, `ERASE expected 0, got ${doc.entities.length}`);
      await submitCli(page, 'OOPS');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 2, `OOPS expected 2 restored entities, got ${doc.entities.length}`);

      // Fresh blank for ROTATE 90 + SCALE 2 + MIRROR
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '10,0');
      await submitCli(page, '');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'ROTATE');
      await submitCli(page, '0,0');
      await submitCli(page, '90');
      doc = await getActiveDoc(page);
      assert(pointDistance(doc.entities[0].p2, { x: 0, y: 10 }) < 1e-3, `ROTATE 90 expected (0,10), got ${JSON.stringify(doc.entities[0].p2)}`);

      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'SCALE');
      await submitCli(page, '0,0');
      await submitCli(page, '2');
      doc = await getActiveDoc(page);
      assert(pointDistance(doc.entities[0].p2, { x: 0, y: 20 }) < 1e-3, `SCALE 2 expected (0,20), got ${JSON.stringify(doc.entities[0].p2)}`);

      // MIRROR across x=10 (keep source = N) -> line at (20,0)->(20,20)
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'MIRROR');
      await submitCli(page, '10,0');
      await submitCli(page, '10,20');
      await submitCli(page, 'N');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 2, `MIRROR (keep=N) expected 2 lines, got ${doc.entities.length}`);
      assert(doc.entities.some((e) => pointDistance(e.p1, { x: 20, y: 0 }) < 1e-3 && pointDistance(e.p2, { x: 20, y: 20 }) < 1e-3), 'MIRROR image line missing at x=20');

      // MIRROR (erase source = Y) preserves entity ID and moves unselected associative dimension
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '10,0');
      await submitCli(page, '110,0');
      await submitCli(page, '');
      await submitCli(page, 'DIMLINEAR');
      await submitCli(page, '10,0');
      await submitCli(page, '110,0');
      await submitCli(page, '60,-15');
      doc = await getActiveDoc(page);
      const mirLineId = doc.entities.find((e) => e.type === 'line')?.id;
      assert(mirLineId, 'MIRROR (erase=Y) setup line missing');
      await submitCli(page, 'MIRROR');
      await submitCli(page, 'W');
      await submitCli(page, '0,-5');
      await submitCli(page, '120,5');
      await submitCli(page, '');
      await submitCli(page, '0,0');
      await submitCli(page, '0,100');
      await submitCli(page, 'Y');
      doc = await getActiveDoc(page);
      const mirLine = doc.entities.find((e) => e.id === mirLineId);
      const mirDim = doc.entities.find((e) => e.type === 'dimension');
      assert(mirLine && pointDistance(mirLine.p1, { x: -10, y: 0 }) < 1e-3 && pointDistance(mirLine.p2, { x: -110, y: 0 }) < 1e-3,
        `MIRROR (erase=Y) must keep line ID at (-10,0)-(-110,0), got ${JSON.stringify(mirLine)}`);
      assert(mirDim && mirDim.assocRef1?.entityId === mirLineId && pointDistance(mirDim.p1, { x: -10, y: 0 }) < 1e-3 && pointDistance(mirDim.p2, { x: -110, y: 0 }) < 1e-3,
        `MIRROR (erase=Y) must update unselected associative dimension, got ${JSON.stringify(mirDim)}`);

      // RECTANG -> EXPLODE -> 4 lines -> CHAMFER 5x5 on corner!
      await startBlank(page);
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, '60,40');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'EXPLODE');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 4 && doc.entities.every((e) => e.type === 'line'), `EXPLODE rect expected 4 lines, got ${doc.entities.map((e) => e.type).join(',')}`);

      // FILLET R=10 on L-corner (0,0)->(100,0) & (0,0)->(0,100) via interactive picks
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '');
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '0,100');
      await submitCli(page, '');
      await submitCli(page, 'FILLET');
      await submitCli(page, 'R');
      await submitCli(page, '10');
      // The first prompt also takes a radius. Use unambiguous points in this geometry check.
      await submitCli(page, '50;0');
      await submitCli(page, '0;50');
      doc = await getActiveDoc(page);
      const lines = doc.entities.filter((e) => e.type === 'line');
      const arc = doc.entities.find((e) => e.type === 'arc');
      assert(lines.length === 2 && arc, `FILLET R=10 failed: lines=${lines.length}, arc=${Boolean(arc)}`);
      const ft = verifyFilletTangency(lines[0], lines[1], arc, 10, 1e-2);
      assert(ft.ok, `FILLET tangency failed: ${(ft.issues || []).join('; ')}`);

      // CHAMFER D 5,5 on fresh L-corner
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '');
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '0,100');
      await submitCli(page, '');
      await submitCli(page, 'CHAMFER');
      await submitCli(page, 'D');
      await submitCli(page, '5');
      await submitCli(page, '5');
      await submitCli(page, '50,0');
      await submitCli(page, '0,50');
      doc = await getActiveDoc(page);
      assert(doc.entities.filter((e) => e.type === 'line').length === 3, `CHAMFER expected 3 lines (2 trimmed + 1 bevel), got ${doc.entities.length}`);
      const bevel = doc.entities.find((e) => Math.abs(pointDistance(e.p1, e.p2) - Math.hypot(5, 5)) < 0.05);
      assert(Boolean(bevel), 'CHAMFER 5x5 bevel length sqrt(50) missing');

      // DEFECT-03 click-click selection box path (non-drag right-to-left Crossing vs left-to-right Window)
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '-50,-60');
      await submitCli(page, '150,60');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      // Shared mapping: waits until the app has measured the live canvas (test-lab/harness/browser.mjs).
      const toPagePt = (wx, wy) => worldToPagePoint(page, wx, wy);
      // Click-click LEFT-to-RIGHT (Window) across middle of line -> must select 0
      const w1 = await toPagePt(35, 25);
      const w2 = await toPagePt(65, -25);
      await page.mouse.click(w1.x, w1.y);
      await page.mouse.click(w2.x, w2.y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      let selIds = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds || []);
      assert(selIds.length === 0, `DEFECT-03 click-click Window expected 0 selected, got ${selIds.length}`);
      // Click-click RIGHT-to-LEFT (Crossing) across middle of line -> must select 1
      await page.mouse.click(w2.x, w1.y);
      await page.mouse.click(w1.x, w2.y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      selIds = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds || []);
      assert(selIds.length === 1, `DEFECT-03 click-click Crossing expected 1 selected, got ${selIds.length}`);
      await page.keyboard.press('Escape');

      // FR-017 One-Shot OSNAP Override during active LINE command point-entry click (Council P1-2 gate!):
      // On line (0,0)->(10,0) zoomed to [-200, 210], (0,0) and midpoint (5,0) are ~13px apart.
      // Clicking at (2.2, 0) is closer to endpoint (0,0) so running OSNAP commits (0,0),
      // whereas arming Shift+Right-Click -> Midpoint MUST commit exact midpoint (5,0) at the same click!
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '10,0');
      await submitCli(page, '');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '-200,-120');
      await submitCli(page, '210,120');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const probeClick = await toPagePt(2.2, 0);
      // Baseline without one-shot override: must snap to endpoint (0,0)
      await submitCli(page, 'LINE');
      await page.mouse.click(probeClick.x, probeClick.y);
      await submitCli(page, '0,30');
      await submitCli(page, '');
      doc = await getActiveDoc(page);
      const baseNewLine = doc.entities[1];
      assert(
        baseNewLine && pointDistance(baseNewLine.p1, { x: 0, y: 0 }) < 1e-3,
        `FR-017 baseline expected running OSNAP endpoint (0,0), got ${JSON.stringify(baseNewLine?.p1)}`,
      );
      await submitCli(page, 'U');
      // Now arm Shift+Right-Click -> Midpoint one-shot override during LINE and click the EXACT same screen point!
      await submitCli(page, 'LINE');
      await page.keyboard.down('Shift');
      await page.mouse.click(probeClick.x + 60, probeClick.y - 40, { button: 'right' });
      await page.keyboard.up('Shift');
      await page.waitForSelector('.cad-context-menu', { timeout: 3000 });
      await page.locator('.cad-context-menu button', { hasText: /Midpoint/i }).first().click();
      await page.mouse.click(probeClick.x, probeClick.y);
      await submitCli(page, '5,30');
      await submitCli(page, '');
      doc = await getActiveDoc(page);
      const midNewLine = doc.entities[1];
      assert(
        midNewLine && pointDistance(midNewLine.p1, { x: 5, y: 0 }) < 1e-3,
        `FR-017 one-shot Midpoint override ignored on LINE click: expected (5,0), got ${JSON.stringify(midNewLine?.p1)}`,
      );

      await assertLiveFiniteGeometry(page, '6.2 Modify');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Modify test');

      await context.close();
      return { verified: ['MOVE', 'COPY', 'UNDO', 'REDO', 'ERASE', 'OOPS', 'ROTATE', 'SCALE', 'MIRROR', 'EXPLODE', 'FILLET', 'CHAMFER', 'CLICK_CLICK_CROSSING', 'ONESHOT_OSNAP_LINE'] };
    });

    // 6.3 ANNOTATE category (TEXT, DIMLINEAR, DIMALIGNED, DIMRADIUS, LEADER + live associative dim MOVE update)
    await runner.test('6.3 Annotate category: TEXT, DIMLINEAR, DIMALIGNED, DIMRADIUS, LEADER & associative dim update', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      await startBlank(page);

      // Draw base geometry: line (0,0)->(100,0), diagonal (0,50)->(30,90) [len=50], circle (150,50) R=25
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '');
      await submitCli(page, 'LINE');
      await submitCli(page, '0,50');
      await submitCli(page, '30,90');
      await submitCli(page, '');
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '150,50');
      await submitCli(page, '25');

      // TEXT
      await submitCli(page, 'TEXT');
      await submitCli(page, '10,120');
      await submitCli(page, 'DESK2D_LABEL');

      // DIMLINEAR along (0,0)->(100,0) offset at (50,-20)
      await submitCli(page, 'DIMLINEAR');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '50,-20');

      // DIMALIGNED along (0,50)->(30,90) offset at (-10,80) -> length = 50
      await submitCli(page, 'DIMALIGNED');
      await submitCli(page, '0,50');
      await submitCli(page, '30,90');
      await submitCli(page, '-10,80');

      // DIMRADIUS on circle (150,50) R=25 (pick rim at (175,50), place label at (190,60))
      await submitCli(page, 'DIMRADIUS');
      await submitCli(page, '175,50');
      await submitCli(page, '190,60');

      // LEADER (2 points -> Enter for callout text -> type label)
      await submitCli(page, 'LEADER');
      await submitCli(page, '100,0');
      await submitCli(page, '120,20');
      await submitCli(page, '');
      await submitCli(page, 'CHECK_NOTE');

      let doc = await getActiveDoc(page);
      const txt = doc.entities.find((e) => e.type === 'text');
      assert(txt && txt.text === 'DESK2D_LABEL', `TEXT missing/mismatch: ${JSON.stringify(txt)}`);
      const dims = doc.entities.filter((e) => e.type === 'dimension');
      assert(dims.length >= 3, `Expected >= 3 dimensions (linear, aligned, radius), got ${dims.length}: ${dims.map((d) => d.dimType).join(',')}`);
      const lin = dims.find((d) => d.dimType === 'linear');
      const ali = dims.find((d) => d.dimType === 'aligned');
      const rad = dims.find((d) => d.dimType === 'radius');
      assert(lin && Math.abs(pointDistance(lin.p1, lin.p2) - 100) < 0.05, `DIMLINEAR endpoints mismatch: ${JSON.stringify(lin)}`);
      assert(ali && Math.abs(pointDistance(ali.p1, ali.p2) - 50) < 0.05, `DIMALIGNED length 50 mismatch: ${JSON.stringify(ali)}`);
      assert(rad && Math.abs(pointDistance(rad.p1, rad.p2) - 25) < 0.05, `DIMRADIUS R=25 mismatch: ${JSON.stringify(rad)}`);
      assert(doc.entities.some((e) => e.type === 'leader'), 'LEADER entity missing');

      // Live associative dimension update test: isolate a single line + DIMLINEAR, MOVE ONLY the line by (+25, +15),
      // and verify the unmoved associative DIMLINEAR automatically tracks the line's new endpoints!
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '');
      await submitCli(page, 'DIMLINEAR');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await submitCli(page, '50,-25');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '-30,-50');
      await submitCli(page, '130,50');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      // Select ONLY the line by clicking its midpoint (50,0) on canvas (NOT the dimension at y=-25!)
      const lineMid = await worldToPagePoint(page, 50, 0);
      await page.mouse.click(lineMid.x, lineMid.y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const selBeforeMove = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds || []);
      assert(selBeforeMove.length === 1, `Expected only the line selected before associative MOVE, got ${selBeforeMove.length}`);
      await submitCli(page, 'MOVE');
      await submitCli(page, '0,0');
      await submitCli(page, '25,15');
      doc = await getActiveDoc(page);
      const movedLine = doc.entities.find((e) => e.type === 'line');
      const assocDim = doc.entities.find((e) => e.type === 'dimension');
      assert(
        movedLine && pointDistance(movedLine.p1, { x: 25, y: 15 }) < 1e-3 && pointDistance(movedLine.p2, { x: 125, y: 15 }) < 1e-3,
        `Moved line coordinates mismatch: ${JSON.stringify(movedLine)}`,
      );
      assert(
        assocDim && pointDistance(assocDim.p1, { x: 25, y: 15 }) < 1e-2 && pointDistance(assocDim.p2, { x: 125, y: 15 }) < 1e-2,
        `Associative DIMLINEAR did not follow moved line to (25,15)->(125,15): got p1=${JSON.stringify(assocDim?.p1)}, p2=${JSON.stringify(assocDim?.p2)}`,
      );

      await assertLiveFiniteGeometry(page, '6.3 Annotate');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Annotate test');

      await context.close();
      return { textCount: 1, dimCount: dims.length, hasLeader: true, associativeDimUpdated: true };
    });

    // 6.4 BLOCKS, GROUPS & LAYERS category (LayerManager + LAYLCK/LAYFRZ/LAYTHW + BLOCK/INSERT/EXPLODE + GROUP/UNGROUP)
    await runner.test('6.4 Blocks, Groups & Layers: LayerManager, LAYLCK/LAYFRZ, BLOCK/INSERT/EXPLODE & GROUP/UNGROUP', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      await startBlank(page);

      // Create layer WALLS via LayerManager UI: it keeps the current layer (nyt-lag-aktuelt-01), then ○ makes it current
      await submitCli(page, 'LAYER');
      await page.waitForSelector('[data-testid="layer-manager"]', { timeout: 4000 });
      await page.fill('[data-testid="layer-add-input"]', 'WALLS');
      await page.click('[data-testid="layer-add-btn"]');
      await page.waitForFunction(() => {
        const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
        return (d.layers || []).some((l) => l.name === 'WALLS') && d.currentLayer === '0';
      }, null, { timeout: 4000 });
      await page.click('.layer-card[data-layer-name="WALLS"] .layer-cur-btn');
      await page.waitForFunction(() => {
        const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
        return d.currentLayer === 'WALLS';
      }, null, { timeout: 4000 });

      // Draw 2 lines on WALLS, GROUP them, verify shared groupId, then UNGROUP
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '20,0');
      await submitCli(page, '');
      await submitCli(page, 'LINE');
      await submitCli(page, '20,0');
      await submitCli(page, '20,20');
      await submitCli(page, '');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'GROUP');
      let doc = await getActiveDoc(page);
      assert(doc.entities.every((e) => e.layer === 'WALLS'), `Expected entities on WALLS, got ${doc.entities.map((e) => e.layer).join(',')}`);
      assert(doc.entities[0].groupId && doc.entities[0].groupId === doc.entities[1].groupId, 'GROUP failed to assign shared groupId');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'UNGROUP');
      doc = await getActiveDoc(page);
      assert(doc.entities.every((e) => !e.groupId), 'UNGROUP failed to clear groupId');

      // Create a BLOCK via Block dialog, INSERT it at exact (100, 50), verify position, then EXPLODE back into 2 lines!
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'BLOCK');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      await page.locator('.modal-card input[type="text"]').first().fill('BRACKET_L');
      await page.locator('.modal-card button', { hasText: /Create Block|Save Block/i }).first().click();
      await page.waitForFunction(() => {
        const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
        return Boolean(d.blocks && d.blocks['BRACKET_L']);
      }, null, { timeout: 4000 });

      await submitCli(page, 'INSERT');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      const insertNumInputs = page.locator('.modal-card input[type="number"], .modal-card input[data-number-input]');
      assert((await insertNumInputs.count()) >= 2, 'INSERT modal missing X/Y number inputs');
      await insertNumInputs.nth(0).fill('100');
      await insertNumInputs.nth(1).fill('50');
      await page.locator('.modal-card button', { hasText: /Insert Block/i }).first().click();
      await page.waitForFunction(() => {
        const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
        return d.entities.some(
          (e) => e.type === 'insert' && e.blockName === 'BRACKET_L' && Math.abs((e.position?.x ?? 0) - 100) < 1e-2 && Math.abs((e.position?.y ?? 0) - 50) < 1e-2,
        );
      }, null, { timeout: 4000 });
      doc = await getActiveDoc(page);
      const insertedBlk = doc.entities.find(
        (e) => e.type === 'insert' && e.blockName === 'BRACKET_L' && pointDistance(e.position, { x: 100, y: 50 }) < 1e-2,
      );
      assert(Boolean(insertedBlk), `INSERT BRACKET_L expected at (100,50), got inserts=${JSON.stringify(doc.entities.filter((e) => e.type === 'insert').map((e) => e.position))}`);

      // EXPLODE all BRACKET_L inserts and verify translated lines at (100,50)->(120,50) & (120,50)->(120,70)!
      const insertCountBeforeExplode = doc.entities.filter((e) => e.type === 'insert').length;
      const linesBeforeExplode = doc.entities.filter((e) => e.type === 'line').length;
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'EXPLODE');
      doc = await getActiveDoc(page);
      assert(
        !doc.entities.some((e) => e.type === 'insert'),
        'EXPLODE did not replace BRACKET_L insert entities',
      );
      assert(
        doc.entities.filter((e) => e.type === 'line').length === linesBeforeExplode + insertCountBeforeExplode * 2,
        `EXPLODE BRACKET_L expected ${linesBeforeExplode + insertCountBeforeExplode * 2} lines, got ${doc.entities.filter((e) => e.type === 'line').length}`,
      );
      assert(
        doc.entities.some((e) => e.type === 'line' && pointDistance(e.p1, { x: 100, y: 50 }) < 1e-2 && pointDistance(e.p2, { x: 120, y: 50 }) < 1e-2),
        'Exploded BRACKET_L line at (100,50)->(120,50) missing',
      );

      // Lock WALLS layer via verb-first LAYLCK (picking a WALLS object) and confirm ERASE preserves EXACT wall entity count!
      const wallEntities = doc.entities.filter((e) => e.layer === 'WALLS');
      const wallsBefore = wallEntities.length;
      assert(wallsBefore >= 2, `Expected >=2 WALLS entities before LAYLCK, got ${wallsBefore}`);
      const wallSeed = wallEntities.find((e) => e.type === 'line');
      assert(wallSeed, 'Expected a line on WALLS to pick for LAYLCK/LAYULK');
      const wallPickPt = `${(wallSeed.p1.x + wallSeed.p2.x) / 2},${(wallSeed.p1.y + wallSeed.p2.y) / 2}`;
      await submitCli(page, 'LAYLCK');
      await submitCli(page, wallPickPt);
      doc = await getActiveDoc(page);
      assert(doc.layers.find((l) => l.name === 'WALLS')?.locked === true, 'LAYLCK did not lock layer WALLS');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'ERASE');
      await page.keyboard.press('Escape'); // exit interactive ERASE prompt when 0 unlocked entities were selected
      const docAfterLockedErase = await getActiveDoc(page);
      const wallsAfter = docAfterLockedErase.entities.filter((e) => e.layer === 'WALLS').length;
      assert(wallsAfter === wallsBefore, `LAYLCK failed: expected exact ${wallsBefore} WALLS entities, got ${wallsAfter}`);
      await submitCli(page, 'LAYULK');
      await submitCli(page, wallPickPt);
      doc = await getActiveDoc(page);
      assert(doc.layers.find((l) => l.name === 'WALLS')?.locked === false, 'LAYULK did not unlock layer WALLS');

      // Switch current layer back to 0 via ribbon layer dropdown, select a WALLS entity, run LAYFRZ -> verify WALLS.frozen === true, then LAYTHW -> frozen === false!
      await page.locator('.layer-dropdown').selectOption('0');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeLayer === '0', null, { timeout: 3000 });
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'LAYFRZ');
      doc = await getActiveDoc(page);
      assert(doc.layers.find((l) => l.name === 'WALLS')?.frozen === true, 'LAYFRZ did not freeze layer WALLS');
      await submitCli(page, 'LAYTHW');
      doc = await getActiveDoc(page);
      assert(doc.layers.find((l) => l.name === 'WALLS')?.frozen === false, 'LAYTHW did not thaw layer WALLS');

      await assertLiveFiniteGeometry(page, '6.4 Blocks/Layers');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Blocks/Layers test');

      await context.close();
      return { blockCreated: 'BRACKET_L', insertPosVerified: true, explodedLines: 2, lockedLayerExactCount: wallsAfter, layfrzLaythwOk: true };
    });

    // 6.5 INQUIRY, VIEW & SETTINGS category (DIST, AREA, ID, AUDIT, PURGE, VPORTS, UCS, toggles, Paper Space)
    await runner.test('6.5 Inquiry, View & Settings: DIST, AREA, ID, AUDIT, PURGE, VPORTS, UCS, toggles & Paper Space', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      await startBlank(page);

      // DIST between (0,0) and (30,40) MUST log exact 50 (not 150 or 50.5!)
      await submitCli(page, 'DIST');
      await submitCli(page, '0,0');
      await submitCli(page, '30,40');
      const distLogs = await getLastLogs(page, 4);
      assert(
        distLogs.some((l) => /(?:^|[^\d.])50(?:\.0+)?(?!\.\d|\d)/.test(l)),
        `DIST (0,0)->(30,40) expected exact 50 in logs: ${JSON.stringify(distLogs)}`,
      );

      // AREA of 50x40 rectangle -> exact 2000 (not 12000!)
      await submitCli(page, 'AREA');
      await submitCli(page, '0,0');
      await submitCli(page, '50,0');
      await submitCli(page, '50,40');
      await submitCli(page, '0,40');
      await submitCli(page, '');
      const areaLogs = await getLastLogs(page, 4);
      assert(
        areaLogs.some((l) => /(?:^|[^\d.])2000(?:\.0+)?(?!\.\d|\d)/.test(l)),
        `AREA 50x40 expected exact 2000 in logs: ${JSON.stringify(areaLogs)}`,
      );

      // ID at (12.5, -7.25)
      await submitCli(page, 'ID');
      await submitCli(page, '12.5,-7.25');
      const idLogs = await getLastLogs(page, 3);
      assert(idLogs.some((l) => l.includes('12.5') && l.includes('-7.25')), `ID expected (12.5, -7.25) in logs: ${JSON.stringify(idLogs)}`);

      // AUDIT logs clean check with zero errors found/repaired, and PURGE genuinely removes an unused layer!
      await submitCli(page, 'AUDIT');
      const auditLogs = await getLastLogs(page, 3);
      assert(
        auditLogs.some((l) => /^AUDIT: Checked \d+ objects?\. Found 0 errors, repaired 0\.$/.test(l)),
        `AUDIT expected clean zero-error summary in logs: ${JSON.stringify(auditLogs)}`,
      );

      await submitCli(page, 'LAYER');
      await page.waitForSelector('[data-testid="layer-add-input"]', { timeout: 4000 });
      await page.fill('[data-testid="layer-add-input"]', 'UNUSED_PURGE_ME');
      await page.click('[data-testid="layer-add-btn"]');
      await page.waitForFunction(() => {
        const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
        return (d.layers || []).some((l) => l.name === 'UNUSED_PURGE_ME');
      }, null, { timeout: 4000 });
      // Switch active layer back to 0 via ribbon layer dropdown (PURGE protects currentLayer just like AutoCAD)
      await page.locator('.layer-dropdown').selectOption('0');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeLayer === '0', null, { timeout: 3000 });
      await submitCli(page, 'PURGE');
      await page.waitForFunction(
        () => (window.__DESK2D_TEST__.getStateSummary().lastLogs || []).some((l) => /PURGE:/i.test(l)),
        null,
        { timeout: 3000 },
      );
      let doc = await getActiveDoc(page);
      assert(!doc.layers.some((l) => l.name === 'UNUSED_PURGE_ME'), 'PURGE failed to remove unused layer UNUSED_PURGE_ME');
      const purgeLogs = await getLastLogs(page, 3);
      assert(purgeLogs.some((l) => /PURGE:.*Removed\s+[1-9]/i.test(l)), `PURGE log missing removed count: ${JSON.stringify(purgeLogs)}`);

      // UCS origin shift to (10,20) then UCS W reset back to (0,0)
      await submitCli(page, 'UCS');
      await submitCli(page, '10,20');
      await submitCli(page, '');
      doc = await getActiveDoc(page);
      assert(
        doc.ucs && pointDistance(doc.ucs.origin, { x: 10, y: 20 }) < 1e-3,
        `UCS origin shift to (10,20) failed: ${JSON.stringify(doc.ucs)}`,
      );
      await submitCli(page, 'UCS');
      await submitCli(page, 'W');
      doc = await getActiveDoc(page);
      assert(
        doc.ucs && pointDistance(doc.ucs.origin, { x: 0, y: 0 }) < 1e-3,
        `UCS W reset to (0,0) failed: ${JSON.stringify(doc.ucs)}`,
      );

      // VPORTS cycles single -> 2v -> 2h -> 4 -> single
      await submitCli(page, 'VPORTS');
      doc = await getActiveDoc(page);
      assert(doc.tiledVports === '2v', `VPORTS expected 2v, got ${doc.tiledVports}`);
      await submitCli(page, 'VPORTS');
      await submitCli(page, 'VPORTS');
      await submitCli(page, 'VPORTS');
      doc = await getActiveDoc(page);
      assert(doc.tiledVports === 'single', `VPORTS cycle back to single failed: ${doc.tiledVports}`);

      // Settings: SETVAR LTSCALE via CAD LISP & LTSCALE opens Settings modal cleanly
      await submitCli(page, '(setvar "LTSCALE" 2.5)');
      doc = await getActiveDoc(page);
      assert(Math.abs((doc.settings.ltscale ?? 1) - 2.5) < 1e-6, `SETVAR LTSCALE 2.5 failed: ${doc.settings.ltscale}`);
      await submitCli(page, 'LTSCALE');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

      // Switch to Paper Space layout tab and back to Model Space
      const layoutTab = page.locator('.space-tab').nth(1);
      await layoutTab.click();
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
      await page.click('[data-testid="space-tab-model"]');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 4000 });
      await assertLiveFiniteGeometry(page, '6.5 Inquiry/View/Settings');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Inquiry/View/Settings test');

      await context.close();
      return { distVerified: 50, areaVerified: 2000, purgeRemovedUnusedLayer: true, ucsShiftAndResetOk: true, vportsAndPaperSpaceOk: true };
    });

    // 6.6 PARAMETRIC, AUTOLISP & EXPRESS category (live LISP, OVERKILL, FLATTEN, PARAMETERS equations + GEOMCONSTRAINT & DIMCONSTRAINT live solving!)
    await runner.test('6.6 Parametric, Scripting & Express: live CAD LISP, OVERKILL, FLATTEN, PARAMETERS equations & GCON/DCON solver', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      await startBlank(page);

      // Live CAD LISP expression creating a circle at (50,50) R=25 via variables & arithmetic!
      await submitCli(page, '(progn (setq cx 50) (setq r (+ 10 15)) (command "CIRCLE" (list cx 50) r))');
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 1, null, { timeout: 5000 });
      let doc = await getActiveDoc(page);
      const cir = doc.entities.find((e) => e.type === 'circle');
      assert(cir && pointDistance(cir.center, { x: 50, y: 50 }) < 1e-3 && Math.abs(cir.radius - 25) < 1e-3, `LISP CIRCLE mismatch: ${JSON.stringify(cir)}`);

      // Draw 2 identical overlapping lines -> OVERKILL deduplicates 2 -> 1!
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '80,0');
      await submitCli(page, '');
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '80,0');
      await submitCli(page, '');
      doc = await getActiveDoc(page);
      assert(doc.entities.filter((e) => e.type === 'line').length === 2, 'Expected 2 overlapping lines before OVERKILL');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'OVERKILL');
      doc = await getActiveDoc(page);
      assert(doc.entities.filter((e) => e.type === 'line').length === 1, `OVERKILL expected 1 deduplicated line, got ${doc.entities.filter((e) => e.type === 'line').length}`);

      // FLATTEN non-destructive check
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'FLATTEN');
      doc = await getActiveDoc(page);
      assert(doc.entities.length === 2, `FLATTEN dropped entities: ${doc.entities.length}`);

      // Live Parametric Equation & Geometric/Dimensional Constraint Solver!
      // 1. Fresh blank: create slanted line (0,0)->(60,15), apply GEOMCONSTRAINT HORIZONTAL -> line rotates level about p1, length kept
      await startBlank(page);
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '60,15');
      await submitCli(page, '');
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'GEOMCONSTRAINT');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      await page.locator('[data-testid=\"constraint-kind-horizontal\"]').click();
      await page.locator('[data-testid="constraint-primary-btn"]').click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
      doc = await getActiveDoc(page);
      const solvedLine = doc.entities.find((e) => e.type === 'line');
      assert(
        solvedLine &&
          Math.abs(solvedLine.p1.y - solvedLine.p2.y) < 1e-3 &&
          // Levelling rotates the line about its first point and keeps its length (sqrt(60² + 15²)), like a rotation.
          Math.abs(Math.abs(solvedLine.p2.x - solvedLine.p1.x) - Math.hypot(60, 15)) < 1e-3 &&
          Math.hypot(solvedLine.p1.x, solvedLine.p1.y) < 1e-3,
        `GEOMCONSTRAINT HORIZONTAL did not level slanted line about its start while keeping its length: p1=${JSON.stringify(solvedLine?.p1)}, p2=${JSON.stringify(solvedLine?.p2)}`,
      );

      // 2. Define parametric equations W = 80 and H = W / 2 (= 40) in PARAMETERS modal, then drive a Circle R=10 to R=H (=40) via DIMCONSTRAINT!
      await startBlank(page);
      await submitCli(page, 'CIRCLE');
      await submitCli(page, '50,50');
      await submitCli(page, '10');
      await submitCli(page, 'PARAMETERS');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      const nameInput = page.locator('[data-testid="param-new-name"]');
      const exprInput = page.locator('[data-testid="param-new-expr"]');
      const setBtn = page.locator('[data-testid="param-set-btn"]');
      await nameInput.fill('W');
      await exprInput.fill('80');
      await setBtn.click();
      await nameInput.fill('H');
      await exprInput.fill('W / 2');
      await setBtn.click();
      await page.waitForFunction(() => {
        const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
        return (d.parameters || []).some((p) => p.name === 'H' && Math.abs(p.value - 40) < 1e-6);
      }, null, { timeout: 4000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });

      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'DIMCONSTRAINT');
      await page.waitForSelector('.modal-card', { timeout: 4000 });
      await page.locator('[data-testid=\"constraint-kind-radius\"]').click();
      await page.locator('[data-testid="constraint-value-input"]').fill('H');
      await page.locator('[data-testid="constraint-primary-btn"]').click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
      doc = await getActiveDoc(page);
      const solvedCir = doc.entities.find((e) => e.type === 'circle');
      assert(
        solvedCir && Math.abs(solvedCir.radius - 40) < 1e-2,
        `DIMCONSTRAINT RADIUS=H (40) did not resize circle from 10 to 40: got r=${solvedCir?.radius}`,
      );

      await assertLiveFiniteGeometry(page, '6.6 Parametric/LISP/Express');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in Parametric/LISP/Express test');

      await context.close();
      return { lispCircleOk: true, overkillDedupOk: true, horizontalSolved: true, paramEquationSolvedRadius: solvedCir.radius };
    });

    // 6.7 FILE EXPORTS (with re-import geometry oracles!) & LIVE PINNED `feature-donor` WORKFLOWS
    await runner.test('6.7 File Exports (.f2d/DXF/DWG/SVG/Vector-PDF export) & Live Editing on Hash-Verified Feature-Donor Drawings', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl, { acceptDownloads: true });
      fs.mkdirSync(RUNS_DIR, { recursive: true });
      const tmpExportDir = fs.mkdtempSync(path.join(RUNS_DIR, 'suite06-rt-'));
      try {
        await startBlank(page);

        // Draw deterministic test geometry: RECTANG (0,0)->(120,80) + CIRCLE (60,40) R=20
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,0');
        await submitCli(page, '120,80');
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '60,40');
        await submitCli(page, '20');
        const snapBefore = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;

        // 1. DXFOUT -> save with .dxf extension -> re-import into blank drawing -> verify circle R=20 + closed 120x80 rect!
        const [dxfDl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), submitCli(page, 'DXFOUT')]);
        const dxfOutPath = path.join(tmpExportDir, 'roundtrip.dxf');
        await dxfDl.saveAs(dxfOutPath);
        const dxfText = fs.readFileSync(dxfOutPath, 'utf8');
        assert(dxfText.includes('SECTION') && dxfText.includes('ENTITIES') && dxfText.includes('CIRCLE') && !dxfText.includes('NaN'), 'Invalid DXFOUT output');

        // 2. DWGOUT -> save with .dwg extension -> check AC1015 header
        const [dwgDl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), submitCli(page, 'DWGOUT')]);
        const dwgOutPath = path.join(tmpExportDir, 'roundtrip.dwg');
        await dwgDl.saveAs(dwgOutPath);
        const dwgBuf = fs.readFileSync(dwgOutPath);
        assert(dwgBuf.length > 200 && dwgBuf.subarray(0, 6).toString('ascii') === 'AC1015', `Invalid DWGOUT header/size: ${dwgBuf.length}`);

        // 3. SVG export
        // SVGOUT asks what the file is for (svg-folie-uden-ark-01); Enter exports for viewing.
        const [svgDl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), (async () => {
          await submitCli(page, 'SVGOUT');
          await page.getByTestId('svg-purpose-view').click();
          await page.getByTestId('svg-export-confirm').click();
        })()]);
        const svgText = fs.readFileSync(await svgDl.path(), 'utf8');
        assert(svgText.includes('<svg') && svgText.includes('<circle') && !svgText.includes('NaN'), 'Invalid SVG export');

        // 4. Vector PDF via Plot dialog
        await page.click('[data-testid="ribbon-pdf"]');
        await page.waitForSelector('.modal-card', { timeout: 4000 });
        const [pdfDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 12000 }),
          page.locator('.modal-card button', { hasText: /Export.*PDF|Plot.*PDF|Download.*PDF/i }).first().click(),
        ]);
        const pdfText = fs.readFileSync(await pdfDl.path(), 'latin1');
        assert(pdfText.startsWith('%PDF-1.4') && pdfText.includes('%%EOF') && pdfText.length > 500, `Invalid Vector PDF output (len=${pdfText.length})`);
        await page.keyboard.press('Escape');

        // 5. `.f2d` canonical round-trip via Ribbon Output -> Save .f2d -> reopen
        await page.locator('.ribbon-tab-btn', { hasText: /^Output$/ }).click();
        const [f2dDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 12000 }),
          page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /Save \.f2d|Project/i }).first().click(),
        ]);
        const f2dPath = path.join(tmpExportDir, 'roundtrip.f2d');
        await f2dDl.saveAs(f2dPath);
        await startBlank(page);
        await page.setInputFiles('[data-testid="file-open-input"]', f2dPath);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 2, null, { timeout: 8000 });
        const snapAfter = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
        const diff = diffCanonicalF2d(snapBefore, snapAfter);
        assert(diff.ok, `.f2d round-trip canonical drift: ${(diff.diffs || []).slice(0, 3).join('; ')}`);

        // Re-import DXFOUT and verify exact Circle (60,40,R=20) & Rectang 120x80 geometry survived!
        for (const [label, rtPath] of [['DXFOUT', dxfOutPath], ['DWGOUT', dwgOutPath]]) {
          await startBlank(page);
          await page.setInputFiles('[data-testid="file-open-input"]', rtPath);
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 2, null, { timeout: 12000 });
          const rtDoc = await getActiveDoc(page);
          const rtCir = rtDoc.entities.find((e) => e.type === 'circle');
          assert(
            rtCir && pointDistance(rtCir.center, { x: 60, y: 40 }) < 1e-2 && Math.abs(rtCir.radius - 20) < 1e-2,
            `${label} re-import circle mismatch: ${JSON.stringify(rtCir)}`,
          );
          const rtPoly = rtDoc.entities.find((e) => e.type === 'polyline');
          assert(
            rtPoly && rtPoly.closed === true && rtPoly.vertices.length === 4,
            `${label} re-import rectangle expected closed 4-vertex polyline, got ${JSON.stringify(rtPoly)}`,
          );
          const expectedCorners = [
            { x: 0, y: 0 },
            { x: 120, y: 0 },
            { x: 120, y: 80 },
            { x: 0, y: 80 },
          ];
          for (const corner of expectedCorners) {
            const hasCorner = rtPoly.vertices.some((v) => pointDistance(v, corner) < 1e-2);
            assert(
              hasCorner,
              `${label} re-import rectangle missing corner (${corner.x},${corner.y}) in ${JSON.stringify(rtPoly.vertices)}`,
            );
          }
          // Verify exact 120x80=9600 shoelace area (rejects duplicate/degenerate vertex reordering!)
          let twiceArea = 0;
          for (let i = 0; i < rtPoly.vertices.length; i++) {
            const a = rtPoly.vertices[i];
            const b = rtPoly.vertices[(i + 1) % rtPoly.vertices.length];
            twiceArea += a.x * b.y - b.x * a.y;
          }
          const polyArea = Math.abs(twiceArea) / 2;
          assert(Math.abs(polyArea - 9600) < 1e-1, `${label} re-import rectangle area expected 9600, got ${polyArea}`);
          await assertLiveFiniteGeometry(page, `6.7 ${label} re-import`);
        }

        // 6. LIVE EDITING WORKFLOW ON HASH-VERIFIED REAL-WORLD `feature-donor` DRAWINGS (+ full original geometry & added DIMLINEAR DXF re-import oracle!)
        const arcGeomPoints = (arc) => {
          const sa = Number(arc.startAngle ?? 0);
          const ea = Number(arc.endAngle ?? 0);
          const cw = Boolean(arc.clockwise);
          let sweep = cw ? sa - ea : ea - sa;
          while (sweep <= 0) sweep += Math.PI * 2;
          while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
          const midA = cw ? sa - sweep / 2 : sa + sweep / 2;
          return {
            startPt: { x: arc.center.x + arc.radius * Math.cos(sa), y: arc.center.y + arc.radius * Math.sin(sa) },
            endPt: { x: arc.center.x + arc.radius * Math.cos(ea), y: arc.center.y + arc.radius * Math.sin(ea) },
            midPt: { x: arc.center.x + arc.radius * Math.cos(midA), y: arc.center.y + arc.radius * Math.sin(midA) },
          };
        };

        const polyVerticesMatchOrdered = (sampleVerts, candVerts, closed, tol = 1e-2) => {
          if (!Array.isArray(candVerts) || candVerts.length !== sampleVerts.length) return false;
          const n = sampleVerts.length;
          const segCount = closed ? n : n - 1;
          const checkOrder = (offset, dir) => {
            const mapIdx = (i) => ((offset + dir * i) % n + n) % n;
            for (let i = 0; i < n; i++) {
              const sv = sampleVerts[i];
              const cv = candVerts[mapIdx(i)];
              if (pointDistance(sv, cv) >= tol) return false;
            }
            // Verify EVERY segment's bulge in BOTH forward and reversed directions!
            for (let i = 0; i < segCount; i++) {
              const srcBulge = Number(sampleVerts[i].bulge ?? 0);
              if (dir === 1) {
                const candBulge = Number(candVerts[mapIdx(i)].bulge ?? 0);
                if (Math.abs(candBulge - srcBulge) >= 1e-2) return false;
              } else {
                // Reversed segment maps sampleVerts[i]->sampleVerts[(i+1)%n] to candVerts[mapIdx((i+1)%n)]->candVerts[mapIdx(i)] with negated bulge!
                const candStartIdx = mapIdx((i + 1) % n);
                const candBulge = Number(candVerts[candStartIdx].bulge ?? 0);
                if (Math.abs(candBulge - (-srcBulge)) >= 1e-2) return false;
              }
            }
            return true;
          };
          if (!closed) {
            return checkOrder(0, 1) || checkOrder(n - 1, -1);
          }
          for (let off = 0; off < n; off++) {
            if (checkOrder(off, 1) || checkOrder(off, -1)) return true;
          }
          return false;
        };

        const sampleOriginalEntities = (entities, maxSamples = 5) => {
          const samples = [];
          const seenTypes = new Set();
          const addIfValid = (e) => {
            if (samples.length >= maxSamples) return;
            if (e.type === 'line' && pointDistance(e.p1, e.p2) > 0.05) {
              samples.push({ type: 'line', p1: { ...e.p1 }, p2: { ...e.p2 } });
              seenTypes.add('line');
            } else if (e.type === 'circle' && e.radius > 0.05) {
              samples.push({ type: 'circle', center: { ...e.center }, radius: e.radius });
              seenTypes.add('circle');
            } else if (e.type === 'arc' && e.radius > 0.05) {
              samples.push({
                type: 'arc',
                center: { ...e.center },
                radius: e.radius,
                ...arcGeomPoints(e),
              });
              seenTypes.add('arc');
            } else if (e.type === 'polyline' && Array.isArray(e.vertices) && e.vertices.length >= 2) {
              const span = pointDistance(e.vertices[0], e.vertices[e.vertices.length - 1]);
              if (span > 0.05 || (e.vertices.length >= 3 && pointDistance(e.vertices[0], e.vertices[1]) > 0.05)) {
                samples.push({
                  type: 'polyline',
                  closed: Boolean(e.closed),
                  vertices: e.vertices.map((v) => ({ x: v.x, y: v.y, bulge: Number(v.bulge ?? 0) })),
                });
                seenTypes.add('polyline');
              }
            }
          };
          // First pass: diversify across entity types
          for (const e of entities) {
            if (samples.length >= maxSamples) break;
            if (!seenTypes.has(e.type)) addIfValid(e);
          }
          // Second pass: fill up to maxSamples from remaining distinct valid geometry
          for (const e of entities) {
            if (samples.length >= maxSamples) break;
            if (
              e.type === 'line' &&
              !samples.some((s) => s.type === 'line' && pointDistance(s.p1, e.p1) < 1e-2 && pointDistance(s.p2, e.p2) < 1e-2)
            ) {
              addIfValid(e);
            } else if (
              e.type === 'circle' &&
              !samples.some((s) => s.type === 'circle' && pointDistance(s.center, e.center) < 1e-2 && Math.abs(s.radius - e.radius) < 1e-2)
            ) {
              addIfValid(e);
            } else if (
              e.type === 'polyline' &&
              Array.isArray(e.vertices) &&
              e.vertices.length >= 2 &&
              !samples.some((s) => s.type === 'polyline' && s.closed === Boolean(e.closed) && polyVerticesMatchOrdered(s.vertices, e.vertices, s.closed))
            ) {
              addIfValid(e);
            }
          }
          return samples;
        };

        const matchesSampledEntity = (sample, entities) => {
          const tol = 1e-2;
          if (sample.type === 'line') {
            return entities.some(
              (e) =>
                e.type === 'line' &&
                ((pointDistance(e.p1, sample.p1) < tol && pointDistance(e.p2, sample.p2) < tol) ||
                  (pointDistance(e.p1, sample.p2) < tol && pointDistance(e.p2, sample.p1) < tol)),
            );
          }
          if (sample.type === 'circle') {
            return entities.some(
              (e) => e.type === 'circle' && pointDistance(e.center, sample.center) < tol && Math.abs(e.radius - sample.radius) < tol,
            );
          }
          if (sample.type === 'arc') {
            return entities.some((e) => {
              if (e.type !== 'arc') return false;
              if (pointDistance(e.center, sample.center) >= tol || Math.abs(e.radius - sample.radius) >= tol) return false;
              const pts = arcGeomPoints(e);
              const endpointsMatch =
                (pointDistance(pts.startPt, sample.startPt) < tol && pointDistance(pts.endPt, sample.endPt) < tol) ||
                (pointDistance(pts.startPt, sample.endPt) < tol && pointDistance(pts.endPt, sample.startPt) < tol);
              return endpointsMatch && pointDistance(pts.midPt, sample.midPt) < tol;
            });
          }
          if (sample.type === 'polyline') {
            return entities.some(
              (e) =>
                e.type === 'polyline' &&
                Boolean(e.closed) === sample.closed &&
                polyVerticesMatchOrdered(sample.vertices, e.vertices, sample.closed, tol),
            );
          }
          return false;
        };

        const allCorpus = loadCorpusEntries({ source: 'all', wave: 'all', verifyHashes: true });
        const donors = selectClassifiedFeatureDonors(allCorpus, { minCount: 2, maxCount: 2 });

        const donorSummaries = [];
        for (const donor of donors) {
          await startBlank(page);
          const rev0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
          await page.setInputFiles('[data-testid="file-open-input"]', donor.absPath);
          await page.waitForFunction((r0) => window.__DESK2D_TEST__.getStateSummary().docRevision > r0, rev0, { timeout: 25000 });
          await page.waitForFunction(() => {
            const logs = window.__DESK2D_TEST__.getStateSummary().lastLogs || [];
            return logs.some((l) => /^Opened |^Imported |^Error opening /i.test(l));
          }, null, { timeout: 25000 });

          const baseDoc = await getActiveDoc(page);
          const baseCount = baseDoc.entities.length;
          assert(baseCount > 0, `Feature donor ${donor.id} imported 0 entities`);
          const originalSamples = sampleOriginalEntities(baseDoc.entities, 5);
          assert(originalSamples.length === 5, `Feature donor ${donor.id}: expected 5 sampleable original entities, got ${originalSamples.length}`);

          // Perform live edits ON TOP OF the real production drawing: add distinct marker LINE + CIRCLE(R=15.25) + DIMLINEAR!
          await submitCli(page, 'ZOOM');
          await submitCli(page, 'E');
          await submitCli(page, 'LINE');
          await submitCli(page, '1234.5,678.25');
          await submitCli(page, '1334.5,678.25');
          await submitCli(page, '');
          await submitCli(page, 'CIRCLE');
          await submitCli(page, '1284.5,728.25');
          await submitCli(page, '15.25');
          await submitCli(page, 'DIMLINEAR');
          await submitCli(page, '1234.5,678.25');
          await submitCli(page, '1334.5,678.25');
          await submitCli(page, '1284.5,660');
          const editedCount = (await getActiveDoc(page)).entities.length;
          assert(editedCount === baseCount + 3, `Donor ${donor.id}: expected ${baseCount + 3} ents after edits, got ${editedCount}`);

          // Undo + Redo on top of real donor drawing
          await submitCli(page, 'U');
          assert((await getActiveDoc(page)).entities.length === baseCount + 2, `Donor ${donor.id}: U (undo) failed`);
          await submitCli(page, 'REDO');
          assert((await getActiveDoc(page)).entities.length === baseCount + 3, `Donor ${donor.id}: REDO failed`);
          await submitCli(page, 'AUDIT');
          await assertLiveFiniteGeometry(page, `6.7 donor ${donor.id}`);

          // Round-trip export edited production drawing as DXF AND re-import to verify BOTH original + added geometry (incl. DIMLINEAR!) survived!
          const [donorDxfDl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), submitCli(page, 'DXFOUT')]);
          const donorOutPath = path.join(tmpExportDir, `${donor.id}-edited.dxf`);
          await donorDxfDl.saveAs(donorOutPath);
          const donorDxfSize = fs.statSync(donorOutPath).size;
          assert(donorDxfSize > 500, `Donor ${donor.id}: DXFOUT too small (${donorDxfSize}B)`);

          await startBlank(page);
          const revRt = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
          await page.setInputFiles('[data-testid="file-open-input"]', donorOutPath);
          await page.waitForFunction((r0) => window.__DESK2D_TEST__.getStateSummary().docRevision > r0, revRt, { timeout: 25000 });
          const rtDonorDoc = await getActiveDoc(page);
          assert(
            rtDonorDoc.entities.length >= baseCount + 3,
            `Donor ${donor.id}: re-imported DXFOUT lost geometry (expected >= ${baseCount + 3}, got ${rtDonorDoc.entities.length})`,
          );
          for (const sample of originalSamples) {
            assert(
              matchesSampledEntity(sample, rtDonorDoc.entities),
              `Donor ${donor.id}: original donor ${sample.type} entity lost or drifted after DXFOUT re-import: ${JSON.stringify(sample)}`,
            );
          }
          const rtMarkerCircle = rtDonorDoc.entities.find(
            (e) => e.type === 'circle' && pointDistance(e.center, { x: 1284.5, y: 728.25 }) < 1e-2 && Math.abs(e.radius - 15.25) < 1e-2,
          );
          const rtMarkerLine = rtDonorDoc.entities.find(
            (e) =>
              e.type === 'line' &&
              ((pointDistance(e.p1, { x: 1234.5, y: 678.25 }) < 1e-2 && pointDistance(e.p2, { x: 1334.5, y: 678.25 }) < 1e-2) ||
                (pointDistance(e.p1, { x: 1334.5, y: 678.25 }) < 1e-2 && pointDistance(e.p2, { x: 1234.5, y: 678.25 }) < 1e-2)),
          );
          const rtMarkerDim = rtDonorDoc.entities.find(
            (e) =>
              e.type === 'dimension' &&
              e.p1 &&
              e.p2 &&
              ((pointDistance(e.p1, { x: 1234.5, y: 678.25 }) < 1e-2 && pointDistance(e.p2, { x: 1334.5, y: 678.25 }) < 1e-2) ||
                (pointDistance(e.p1, { x: 1334.5, y: 678.25 }) < 1e-2 && pointDistance(e.p2, { x: 1234.5, y: 678.25 }) < 1e-2)),
          );
          assert(Boolean(rtMarkerCircle), `Donor ${donor.id}: added marker CIRCLE(1284.5,728.25,R=15.25) missing after DXFOUT re-import`);
          assert(Boolean(rtMarkerLine), `Donor ${donor.id}: added marker LINE missing after DXFOUT re-import`);
          assert(Boolean(rtMarkerDim), `Donor ${donor.id}: added marker DIMLINEAR(1234.5,678.25 -> 1334.5,678.25) missing after DXFOUT re-import`);
          await assertLiveFiniteGeometry(page, `6.7 donor ${donor.id} re-import`);

          donorSummaries.push({
            id: donor.id,
            sha256Prefix: donor.sha256.slice(0, 12),
            format: donor.format,
            baseCount,
            editedCount,
            reimportedCount: rtDonorDoc.entities.length,
            originalSamplesVerified: originalSamples.length,
            addedMarkersVerified: ['LINE', 'CIRCLE', 'DIMLINEAR'],
            donorDxfSize,
          });
        }

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in File/Donor test');
        await context.close();
        return { exportsOk: ['f2d', 'dxf-reimport', 'dwg-reimport', 'svg', 'pdf'], donorsTested: donorSummaries };
      } finally {
        fs.rmSync(tmpExportDir, { recursive: true, force: true });
      }
    });
    // 6.8 EXPRESS: LASERHEAL (Preview command, opens AI -> Laser with the plan) — kerf-based Laser-Heal plan on the open drawing, from the command line
    await runner.test('6.8 Express: LASERHEAL CLI alias opens the AI -> Laser Laser-Heal plan on the drawing, Apply plan & 1-step U (undo)', async () => {
      const { context, page, guards } = await newCleanPage(browser, srv.baseUrl);
      try {
        await page.evaluate(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await page.reload({ waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        await startBlank(page);
        for (const l of ['RECTANG', '0,0', '80,50', 'CIRCLE', '20,20', '0.15', 'CIRCLE', '40,25', '8']) await submitCli(page, l);
        const before = await getActiveDoc(page);
        assert(before.entities.length === 3, `Expected 3 drawn entities, got ${before.entities.length}`);
        await submitCli(page, 'LASERHEAL');
        await page.locator('[data-testid="batch-file-studio"]').waitFor({ state: 'visible', timeout: 6000 });
        // The studio starts empty and offers the open drawing only when it has something to clean (laser-heal-ux-01).
        const suggest = page.locator('[data-testid="ailaser-suggest"][data-state="done"]');
        await suggest.waitFor({ state: 'visible', timeout: 10000 });
        assert(Number(await suggest.getAttribute('data-count')) >= 1, 'The open drawing with a too-small hole must be offered for cleaning');
        await page.locator('[data-testid="ailaser-suggest-load"]').click();
        await page.waitForFunction(() => {
          const st = document.querySelector('[data-testid="ailaser-heal-status"]');
          const c = document.querySelector('[data-testid="ailaser-heal-found-microHoles"]');
          return st && !st.classList.contains('busy') && c && c.getAttribute('data-count') !== '';
        }, null, { timeout: 10000 });
        const counts = await page.evaluate(() => Object.fromEntries(
          [...document.querySelectorAll('[data-testid^="ailaser-heal-found-"]')].map((el) => [el.getAttribute('data-testid').slice(19), Number(el.getAttribute('data-count'))]),
        ));
        assert(counts.microHoles === 1 && counts.dust === 0 && counts.slits === 0, `LASERHEAL plan counts: ${JSON.stringify(counts)}`);
        const mid = await getActiveDoc(page);
        assert(mid.entities.length === 3, 'The Laser-Heal analysis must not change the drawing');
        const undo0 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        await page.locator('[data-testid="ailaser-heal-apply"]').click();
        // One file: Laser-Heal steps aside with a bar (laser-heal-ux-01); close the studio from it.
        await page.locator('[data-testid="bfs-peek-close"]').click({ timeout: 6000 });
        await page.locator('[data-testid="batch-file-studio"]').waitFor({ state: 'detached', timeout: 6000 });
        const after = await getActiveDoc(page);
        const undo1 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        const circles = after.entities.filter((e) => e.type === 'circle');
        assert(undo1 === undo0 + 1, `Apply plan must be one undo step (${undo0} -> ${undo1})`);
        assert(circles.length === 1 && Math.abs(circles[0].radius - 8) < 1e-6, `Only the 0.3 mm micro-hole is removed, the 16 mm hole stays: ${JSON.stringify(circles.map((c) => c.radius))}`);
        assert(after.entities.every((e) => e.layer === 'CUT'), 'Healed plate and hole are on CUT');
        await submitCli(page, 'U');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().undoDepth === n, undo0, { timeout: 5000 })
          .catch(async () => { throw new Error(`UNDO did not step back once: ${JSON.stringify(await getLastLogs(page, 4))}`); });
        const undone = await getActiveDoc(page);
        assert(undone.entities.length === 3 && undone.entities.filter((e) => e.type === 'circle').length === 2, 'One UNDO restores the original drawing');
        await assertLiveFiniteGeometry(page, '6.8 LASERHEAL');
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected browser errors in LASERHEAL test');
        return { counts, afterEntities: after.entities.length };
      } finally {
        await context.close();
      }
    });
  } finally {
    await browser.close();
    await srv.close();
  }

  const out = runner.writeReport('suite06-deep-features');
  const overallOk = out.summary.counts.FAIL === 0 && out.summary.counts.XPASS === 0;
  appendHistoryEntry(
    {
      executedAt: out.summary.executedAt,
      kind: 'suite06_features',
      appVersion: verInfo.appVersion,
      gitBranch: verInfo.gitBranch,
      commitSha: verifiedBuild.liveProvenance.commitSha,
      gitDirty: verifiedBuild.liveProvenance.gitDirty,
      worktreeFingerprint: verifiedBuild.liveProvenance.worktreeFingerprint,
      worktreeMatchesBuild: verifiedBuild.worktreeMatchesBuild,
      buildManifestSha256: verifiedBuild.buildManifestSha256,
      releaseCandidate,
      ok: overallOk,
      durationMs: out.summary.totalMs,
      counts: out.summary.counts,
      summaryNote: '11 CAD feature categories + real feature-donor live editing + LASERHEAL CLI',
      reportFile: out.outPath,
      features: out.summary.results.map((r) => ({
        id: `06:${r.name.split(' ')[0]}`,
        name: r.name,
        status: r.status,
        ms: r.ms,
        error: r.error || null,
      })),
    },
    { recordVerified: recordHistory },
  );
  console.log(`[Suite 06] ${overallOk ? 'PASS' : 'FAIL'} ${JSON.stringify(out.summary.counts)} -> ${out.outPath}`);
  return { ok: overallOk, ...out };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const recordHistory = process.argv.includes('--record-history');
  const releaseCandidate = process.argv.includes('--release-candidate');
  const res = await runDeepFeaturesSuite({ recordHistory, releaseCandidate });
  process.exit(res.ok ? 0 : 1);
}
