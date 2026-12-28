#!/usr/bin/env node
/**
 * Suite 02 — Real Edge CAD UI, Full Dynamic v1 Command Matrix (245+ cmds + aliases),
 * Multi-Family Golden & Non-Vacuous Metamorphic Oracles, Independent PNG Fiducial Calibration
 * across DPR {1.0, 1.25, 1.5} x {1 viewport, 4 VPORTS panes 0 & 1}, Fiducial-Driven Pointer /
 * Window+Crossing / Click-Click Grip / Locked Layer / Paper Space / Confirm / Keyboard Matrix,
 * and Coordinate-Level Bidirectional DWG AC1015 + Raw LibreDWG `dwg_read_data` Oracle.
 *
 * Also exports `tier1CadChecks` so `run-mutants.mjs` executes the EXACT SAME Tier 1
 * assertions against `dist-mutants` (zero custom mutant-only probes!).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachDesk2dPageGuards,
  launchEdgeBrowser,
  startBlankDrawing,
  submitCli,
  waitForCmdRevision,
  waitForDesk2dReady,
  waitForDocRevision,
  waitForOverlayPaintRevision,
  waitForOverlayRevision,
  waitForPaintRevision,
} from '../harness/browser.mjs';
import { LabSuiteRunner, LAB_ROOT, assert } from '../harness/runner.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { canonicalizeF2d, diffCanonicalF2d, formatCanonicalDiffs } from '../oracle/canonicalF2d.mjs';
import { verifyDwgRoundTripBidirectional } from '../oracle/dwgOracle.mjs';
import { calibrateCanvasFiducials } from '../oracle/fiducials.mjs';
import { arcSweepRad, evaluatePostconditions, independentBulgeArc, pointDistance, verifyFilletTangency } from '../oracle/geomInvariants.mjs';
import { PACKS_DIR, verifyPackFixtureHash } from '../fixtures/producer.mjs';
import { checkSelectedLinetype, openSweepLinetype } from './linetypeSweep.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDS = path.join(LAB_ROOT, '.builds');

/** Exercise the real dialog with deterministic, isolated shell replies. Suite 10 covers the native shell. */
export async function checkAgentSetupDialog(page) {
  await page.evaluate(() => {
    const exePath = 'C:\\Apps\\Desk2D.exe';
    const codex = { id: 'codex', name: 'Codex', installed: true, connected: false, args: [] };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value) => { window.copiedAgentText = value; },
    } });
    window.__TAURI_INTERNALS__ = {
      async invoke(command, opts) {
        if (command === 'mcp_host_info') return { supported: true, exePath };
        if (command === 'mcp_connect_status') return new Promise((resolve) => {
          window.finishAgentScan = () => resolve([codex]);
        });
        if (command === 'mcp_connect_client') {
          return { ...codex, command: exePath, connected: true, verified: false,
            args: ['--mcp', '--read-only', '--workspace', opts.workspace] };
        }
        throw new Error('Unexpected shell call: ' + command);
      },
    };
  });
  const control = (id) => page.getByTestId('agent-connect-' + id);
  await page.getByTestId('ribbon-file-menu').click();
  await page.getByTestId('file-menu-agent-connect').click();
  await page.waitForFunction(() => !!window.finishAgentScan);
  assert(!(await control('copy').count()), 'Setup text must wait for existing folder limits');
  await page.evaluate(() => window.finishAgentScan());
  await control('dialog').locator('summary').first().click();
  await control('workspace').fill('relative');
  assert(await control('copy').isDisabled() && await control('client-codex-connect').isDisabled(), 'Relative folder accepted');
  await control('workspace').fill('D:\\Test parts');
  await control('readonly').check();
  assert(!(await control('example-laser').count()) && !(await control('example-dimension').count()), 'Write jobs offered in read-only mode');
  await control('example-list').click();
  assert((await page.evaluate(() => window.copiedAgentText)).includes('D:\\Test parts'), 'Wrong folder in example');
  await control('client-codex-connect').click();
  await control('client-codex-note').waitFor();
  assert(await control('dialog').locator('.agent-connect-client-unverified').count() === 1, 'Failed CLI verification shown as connected');
  await control('check').click();
  const probe = await page.evaluate(() => window.copiedAgentText);
  assert(probe.includes('cad_app_window') && probe.includes('"status"'), 'Missing window probe');
  // A blocked clipboard must leave both a selectable message and working modal keyboard controls.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Clipboard unavailable'); };
    document.execCommand = () => false;
  });
  await control('check').click();
  await control('dialog').locator('textarea[readonly]').filter({ hasText: 'cad_app_window' }).waitFor();
  assert(await control('dialog').evaluate((el) => el.contains(document.activeElement)), 'Copy fallback lost dialog focus');
  await page.keyboard.press('Escape');
  await control('dialog').waitFor({ state: 'detached' });
}

/**
 * Pure eviction-proof handler-response detector for the 225-command sweep (`2.7`).
 * Immune to 10-line `lastLogs` ring-buffer eviction: an echo-only `> CMD` that pushes an
 * older non-echo line (like `*Cancel*`) off the front of `lastLogs` leaves `> CMD` as the
 * trailing line (`lastLine.startsWith('>')`), so it NEVER counts as a handler response!
 * Only a non-log state signal (`cmdRevision`, `docRevision`, `openModal`, `paint0`) OR a
 * newly appended trailing non-echo handler log line (with or without a preceding `> CMD` echo) passes.
 */
export function didCommandSweepRespond(before, after) {
  if (
    after.cmdRev > before.cmdRev ||
    after.docRev > before.docRev ||
    after.openModal !== before.openModal ||
    after.openToolPanel !== before.openToolPanel ||
    after.paint0 > before.paint0
  ) {
    return true;
  }
  const afterLogs = Array.isArray(after.lastLogs) ? after.lastLogs : [];
  if (afterLogs.length === 0 || afterLogs.join('\n') === (before.logsKey || '')) return false;
  const lastLine = String(afterLogs[afterLogs.length - 1] || '').trim();
  return Boolean(lastLine && !lastLine.startsWith('>'));
}

/**
 * Reusable Tier 1 interactive checks shared directly with `run-mutants.mjs`
 * so the 15-mutant KPI measures our REAL Tier 1 test suite!
 */
export const tier1CadChecks = {
  async openArchFixture(page, fixturePath) {
    // The sample drawing already has enough entities to satisfy the count check.
    // Wait for the loaded fixture to become active before reading or editing it. In a fresh session the fixture
    // replaces the untouched start drawing, so the tab count stays the same; otherwise it gets a new tab.
    const before = await page.evaluate(() => {
      const { tabCount, activeTabId } = window.__DESK2D_TEST__.getStateSummary();
      return { tabCount, activeTabId };
    });
    await page.setInputFiles('[data-testid="file-open-input"]', fixturePath);
    await page.waitForFunction(({ tabCount, activeTabId }) => {
      const state = window.__DESK2D_TEST__.getStateSummary();
      return state.tabCount >= tabCount && state.activeTabId !== activeTabId && state.entityCount >= 12;
    }, before, { timeout: 10000 });
  },

  async checkCrossingAndWindowSelection(page, { cal, canvasBox }) {
    const toPagePt = (wx, wy) => {
      const local = cal.transform.worldToCss(wx, wy);
      return { x: canvasBox.x + local.x, y: canvasBox.y + local.y };
    };
    const pRight = toPagePt(135, 155);
    const pLeft = toPagePt(122, 138); // touches bolthole_1 (center 120,140, R=12) without enclosing it

    // A1. Crossing (R -> L) MUST select bolthole_1
    await page.mouse.move(pRight.x, pRight.y);
    await page.mouse.down();
    const ovBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayRevision);
    await page.mouse.move(pLeft.x, pLeft.y, { steps: 10 });
    await waitForOverlayRevision(page, ovBefore + 1);
    await page.mouse.up();
    const crossingSel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(crossingSel.includes('bolthole_1'), `Crossing (R->L) box failed to select bolthole_1; got ${JSON.stringify(crossingSel)}`);

    // A2. Partial Window (L -> R) over exact same region MUST NOT select bolthole_1
    await page.keyboard.press('Escape');
    await page.mouse.move(pLeft.x, pLeft.y);
    await page.mouse.down();
    const ovBeforeW = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayRevision);
    await page.mouse.move(pRight.x, pRight.y, { steps: 10 });
    await waitForOverlayRevision(page, ovBeforeW + 1);
    await page.mouse.up();
    const windowPartialSel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(!windowPartialSel.includes('bolthole_1'), `Window (L->R) partial box must NOT select bolthole_1; got ${JSON.stringify(windowPartialSel)}`);

    // A3. Positive Window (L -> R) fully enclosing bolthole_1 (104..136, 124..156) MUST select bolthole_1!
    const wTopLeft = toPagePt(102, 158);
    const wBotRight = toPagePt(138, 122);
    await page.keyboard.press('Escape');
    await page.mouse.move(wTopLeft.x, wTopLeft.y);
    await page.mouse.down();
    const ovBeforePos = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayRevision);
    await page.mouse.move(wBotRight.x, wBotRight.y, { steps: 10 });
    await waitForOverlayRevision(page, ovBeforePos + 1);
    await page.mouse.up();
    const windowEnclosedSel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(windowEnclosedSel.includes('bolthole_1'), `Window (L->R) fully enclosing box MUST select bolthole_1; got ${JSON.stringify(windowEnclosedSel)}`);
  },

  async checkClickClickGripMove(page, { cal, canvasBox }) {
    const toPagePt = (wx, wy) => {
      const local = cal.transform.worldToCss(wx, wy);
      return { x: canvasBox.x + local.x, y: canvasBox.y + local.y };
    };
    await page.keyboard.press('Escape');
    const onLinePt = toPagePt(150, 80);
    await page.mouse.click(onLinePt.x, onLinePt.y);
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.includes('wall_corner_a'), null, { timeout: 4000 });
    const gripStart = toPagePt(100, 80);
    const gripDest = toPagePt(100, 60);
    await page.mouse.click(gripStart.x, gripStart.y); // Click #1 arms grip
    await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__.getOverlayState().activeGrip), null, { timeout: 4000 });
    await page.mouse.move(gripDest.x, gripDest.y, { steps: 8 });
    const docRevBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
    await page.mouse.click(gripDest.x, gripDest.y); // Click #2 commits grip
    await waitForDocRevision(page, docRevBefore + 1);
    const movedLine = await page.evaluate(() => window.__DESK2D_TEST__.getEntityGeometry('wall_corner_a'));
    assert(
      pointDistance(movedLine.p1, { x: 100, y: 60 }) <= 2.5,
      `Grip drop offset mismatch: expected (100,60), got (${movedLine.p1.x.toFixed(2)}, ${movedLine.p1.y.toFixed(2)})`,
    );
  },

  async checkLockedLayerProtection(page) {
    const countBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    await submitCli(page, 'SELECTALL');
    await submitCli(page, 'ERASE');
    await page.waitForFunction(
      (n) => window.__DESK2D_TEST__.getStateSummary().entityCount < n,
      countBefore,
      { timeout: 4000 },
    );
    const lockedStillThere = await page.evaluate(() => Boolean(window.__DESK2D_TEST__.getEntityGeometry('locked_axis')));
    assert(lockedStillThere, 'ERASE deleted an entity on locked layer LOCKED_GRID!');
    const revBeforeU = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
    await submitCli(page, 'U');
    await waitForDocRevision(page, revBeforeU + 1);
  },

  async checkPaperSpacePickNoOp(page, { canvasBox }) {
    await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
    const countBeforePaper = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    const sheetCount = () => page.evaluate(() => {
      const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
      return d.layouts.find((l) => l.id === d.activeSpace)?.paperEntities?.length ?? 0;
    });
    const sheetBefore = await sheetCount();
    // papirrum-skriv: LINE draws on the sheet itself (paper mm); the model must never change from a sheet.
    await submitCli(page, 'LINE');
    await page.mouse.click(canvasBox.x + 250, canvasBox.y + 200);
    await page.mouse.click(canvasBox.x + 350, canvasBox.y + 260);
    await page.keyboard.press('Escape');
    // Causal two-RAF settle before verifying the model invariant
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const countAfterPaper = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    assert(countAfterPaper === countBeforePaper, `Paper Space click mutated model entities (${countBeforePaper} -> ${countAfterPaper})`);
    const sheetAfter = await sheetCount();
    assert(sheetAfter === sheetBefore + 1, `LINE on the sheet must add one sheet object (${sheetBefore} -> ${sheetAfter})`);
    // The line goes again with one Ctrl+Z, so the checks after this one start from the same drawing.
    await page.keyboard.press('Control+z');
    await page.waitForFunction((n) => {
      const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
      return (d.layouts.find((l) => l.id === d.activeSpace)?.paperEntities?.length ?? 0) === n;
    }, sheetBefore, { timeout: 3000 });
    const revBeforePaper = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
    await page.click('[data-testid="space-tab-model"]');
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 4000 });
    return { revBeforePaper };
  },

  async checkFilletTangencyR10(page) {
    await submitCli(page, 'LINE');
    await submitCli(page, '0,0');
    await submitCli(page, '100,0');
    await submitCli(page, '');
    await submitCli(page, 'LINE');
    await submitCli(page, '100,0');
    await submitCli(page, '100,100');
    await submitCli(page, '');
    await submitCli(page, 'ZOOM');
    const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
    await submitCli(page, 'E');
    await waitForPaintRevision(page, pBefore + 1, 0);

    const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
    const clickW = async (wx, wy) => {
      const l = await page.evaluate(({ x, y }) => window.__DESK2D_TEST__.worldToScreen(x, y, 0), { x: wx, y: wy });
      await page.mouse.click(box.x + l.x, box.y + l.y);
    };
    await submitCli(page, 'FILLET');
    await submitCli(page, 'R');
    await submitCli(page, '10');
    await clickW(40, 0);
    await clickW(100, 40);
    await page.waitForFunction(
      () => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.arc ?? 0) === 1,
      null,
      { timeout: 6000 },
    );
    const doc = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
    const lines = doc.entities.filter((e) => e.type === 'line');
    const arc = doc.entities.find((e) => e.type === 'arc');
    const check = verifyFilletTangency(lines[0], lines[1], arc, 10, 1e-2, {
      expectedCenter: { x: 90, y: 10 },
      expectedSweepRad: Math.PI / 2,
    });
    assert(check.ok, `Fillet tangency failed: ${check.issues.join('; ')}`);
    return { filletRadius: Number(arc.radius.toFixed(4)) };
  },

  async checkOsnapEndpointSnap(page) {
    await submitCli(page, 'LINE');
    await submitCli(page, '0,0');
    await submitCli(page, '100,0');
    await submitCli(page, '');
    const zoomBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().camera.zoom);
    await submitCli(page, 'ZOOM');
    await submitCli(page, 'E');
    // Causal wait: wait until ZOOM Extents actually commits the new camera zoom + 2 RAFs for ResizeObserver settle!
    await page.waitForFunction(
      (z0) => Math.abs(window.__DESK2D_TEST__.getStateSummary().camera.zoom - z0) > 1e-4,
      zoomBefore,
      { timeout: 6000 },
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
    const nearEnd = await page.evaluate(() => window.__DESK2D_TEST__.worldToScreen(100, 0, 0));
    await submitCli(page, 'LINE');
    // Move & click 5px away from endpoint (100,0) -> OSNAP MUST snap exact to (100,0)!
    await page.mouse.move(box.x + nearEnd.x + 5, box.y + nearEnd.y - 5, { steps: 3 });
    await page.mouse.click(box.x + nearEnd.x + 5, box.y + nearEnd.y - 5);
    await submitCli(page, '100,80');
    await submitCli(page, '');
    const doc = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
    const l2 = doc.entities[1];
    assert(pointDistance(l2.p1, { x: 100, y: 0 }) < 0.01, `OSNAP failed: l2.p1=(${l2.p1.x},${l2.p1.y})`);
  },

  async checkBulgeExplodeOrientation(page, pack7Dir) {
    const manifest = verifyPackFixtureHash(pack7Dir);
    const bulgeFilePath = path.join(pack7Dir, manifest.fixture.file);
    const srcDoc = JSON.parse(fs.readFileSync(bulgeFilePath, 'utf8')).document;
    const srcPoly = srcDoc.entities.find((e) => e.type === 'polyline');
    const v0 = srcPoly.vertices[0];
    const v1 = srcPoly.vertices[1];
    await page.setInputFiles('[data-testid="file-open-input"]', bulgeFilePath);
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 6000 });
    await submitCli(page, 'SELECTALL');
    await submitCli(page, 'EXPLODE');
    await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.arc ?? 0) === 1, null, { timeout: 6000 });
    const doc = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
    const arc = doc.entities.find((e) => e.type === 'arc');
    const expected = independentBulgeArc(v0, v1, v0.bulge);
    const sweep = arcSweepRad(arc.startAngle, arc.endAngle, Boolean(arc.clockwise));
    const arcP1 = {
      x: arc.center.x + arc.radius * Math.cos(arc.startAngle),
      y: arc.center.y + arc.radius * Math.sin(arc.startAngle),
    };
    const arcP2 = {
      x: arc.center.x + arc.radius * Math.cos(arc.endAngle),
      y: arc.center.y + arc.radius * Math.sin(arc.endAngle),
    };
    const endpointsMatch =
      (pointDistance(arcP1, v0) < 0.05 && pointDistance(arcP2, v1) < 0.05) ||
      (pointDistance(arcP1, v1) < 0.05 && pointDistance(arcP2, v0) < 0.05);
    assert(
      pointDistance(arc.center, expected.center) < 0.05 &&
        Boolean(arc.clockwise) === !expected.ccw &&
        Math.abs(arc.radius - expected.radius) < 0.05 &&
        Math.abs(sweep - expected.theta) < 1e-2 &&
        endpointsMatch,
      `Shared @geom bulgeToArc flipped arc orientation/center/sweep! got center=(${arc.center.x.toFixed(2)},${arc.center.y.toFixed(2)}) R=${arc.radius.toFixed(2)} cw=${Boolean(arc.clockwise)} sweep=${(sweep * 180 / Math.PI).toFixed(2)}° vs expected center=(${expected.center.x.toFixed(2)},${expected.center.y.toFixed(2)}) R=${expected.radius.toFixed(2)} cw=${!expected.ccw} sweep=${(expected.theta * 180 / Math.PI).toFixed(2)}°`,
    );
  },

  async checkFiducialCalibrationPane(page, fiducialsWorld, { paneIdx = 0, maxErrorCssPx = 0.5 } = {}) {
    const cal = await calibrateCanvasFiducials(page, fiducialsWorld, { paneIdx, maxErrorCssPx });
    assert(
      cal.ok,
      `Fiducial calibration failed (pane=${paneIdx}, limit=${maxErrorCssPx}px): ${cal.error || cal.reason || `maxErrorCssPx=${cal.maxErrorCssPx}`}`,
    );
    return cal;
  },

  async checkDrawOrderExport(page) {
    await submitCli(page, 'LINE');
    await submitCli(page, '0,0');
    await submitCli(page, '10,0');
    await submitCli(page, '');
    await submitCli(page, 'CIRCLE');
    await submitCli(page, '50,50');
    await submitCli(page, '10');
    await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 6000 });
    const serialized = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
    const expected = JSON.parse(serialized);
    expected.document.entities = [
      expected.document.entities.find((e) => e.type === 'line'),
      expected.document.entities.find((e) => e.type === 'circle'),
    ];
    const diff = diffCanonicalF2d(expected, serialized);
    assert(diff.ok, `Canonical .f2d DRAWORDER mismatch: ${formatCanonicalDiffs(diff.diffs)}`);
  },

  async checkFrozenLayerExport(page, pack2Dir) {
    const manifest = verifyPackFixtureHash(pack2Dir);
    const p2Path = path.join(pack2Dir, manifest.fixture.file);
    const originalF2d = fs.readFileSync(p2Path, 'utf8');
    const exported = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
    const diff = diffCanonicalF2d(originalF2d, exported);
    assert(diff.ok, `Canonical .f2d frozen layer mismatch: ${formatCanonicalDiffs(diff.diffs)}`);
  },

  async checkUndoRemovesEntity(page) {
    const revBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
    await submitCli(page, 'CIRCLE');
    await submitCli(page, '0,0');
    await submitCli(page, '10');
    await waitForDocRevision(page, revBefore + 1);
    const countAfterDraw = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    await submitCli(page, 'U');
    // Immediate command `U` commits synchronously without opening an activeCommand; settle 2 animation frames causally!
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const n = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
    assert(n === countAfterDraw - 1, `UNDO failed to remove circle (entityCount=${n}, before=${countAfterDraw})`);
  },

  async checkLosslessDwgRoundTrip(page, pack1Dir) {
    const manifest = verifyPackFixtureHash(pack1Dir);
    const p1Path = path.join(pack1Dir, manifest.fixture.file);
    const src = JSON.parse(fs.readFileSync(p1Path, 'utf8'));
    const expectedCount = src.document.entities.length;
    await page.setInputFiles('[data-testid="file-open-input"]', p1Path);
    await page.waitForFunction(
      (n) => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === n,
      expectedCount,
      { timeout: 8000 },
    );
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.click('[data-testid="ribbon-dwg"]'),
    ]);
    const dwgBytes = fs.readFileSync(await dl.path());
    const uiLogs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs);
    const dwgCheck = await verifyDwgRoundTripBidirectional({ sourceDoc: src, dwgBytes, uiNoticeLines: uiLogs });
    assert(dwgCheck.undeclaredLosses.length === 0, `Undeclared DWG primitive losses: ${dwgCheck.undeclaredLosses.join('; ')}`);
    assert(dwgCheck.rawReadback.header === 'AC1015', `Expected AC1015 header, got ${dwgCheck.rawReadback.header}`);
    return dwgCheck;
  },
};

export async function runSuite02({ tier = 1, releaseCandidate = false } = {}) {
  const runner = new LabSuiteRunner('02-cad-ui-and-commands', { releaseCandidate });
  const matrixMeta = JSON.parse(fs.readFileSync(path.join(LAB_ROOT, 'matrices', 'command-matrix.json'), 'utf8'));
  const totalV1Cmds = matrixMeta.commands.filter((c) => c.v1Active).length;
  const totalV2Cmds = matrixMeta.commands.filter((c) => c.v2Active).length;
  console.log(`\n=== Suite 02: Desk2D CAD UI, ${totalV1Cmds}/${totalV2Cmds} Matrix, Fiducials & Independent Oracles (Tier ${tier}) ===`);

  const srvV1Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v1-test') });
  const browser = await launchEdgeBrowser({ headless: true });

  try {
    // 2.1 Core Interactive Drafting + Non-Vacuous Metamorphic Oracles (ROTATE, MIRROR, SCALE, U/REDO) + F1 Help
    await runner.test('2.1 Interactive CAD UI, LayerManager, F1 Help & non-vacuous metamorphic oracles', async () => {
      const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
      const page = await context.newPage();
      const guards = await attachDesk2dPageGuards(page);
      await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      await startBlankDrawing(page);

      for (const c of ['RECTANG', '0,0', '100,60', 'CIRCLE', '50,30', '15', 'LINE', '0,0', '100,0', '', 'LINE', '100,0', '100,60', '', 'ZOOM', 'E']) {
        await submitCli(page, c);
      }
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 4, null, { timeout: 8000 });

      const f2dJson = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const doc = JSON.parse(f2dJson).document;
      const pcCheck = evaluatePostconditions(doc, [
        { kind: 'entityCount', type: 'polyline', eq: 1 },
        { kind: 'entityCount', type: 'circle', eq: 1 },
        { kind: 'geom', select: { type: 'polyline' }, predicate: 'area', value: 6000, tol: 1e-2, quantifier: 'all' },
        { kind: 'geom', select: { type: 'polyline' }, predicate: 'length', value: 320, tol: 1e-2, quantifier: 'all' },
        { kind: 'geom', select: { type: 'circle' }, predicate: 'radius', value: 15, tol: 1e-3, quantifier: 'all' },
        { kind: 'geom', select: { type: 'circle' }, predicate: 'center', value: { x: 50, y: 30 }, tol: 1e-3, quantifier: 'all' },
      ]);
      assert(pcCheck.ok, `Golden geometry invariants failed: ${pcCheck.failures.join('; ')}`);

      // Non-Vacuous Directional Metamorphic Identity 1: ROTATE +90° x 4 (asserts exact (+50,+30) -> (-30,+50) after step 1!)
      const beforeRot = canonicalizeF2d(f2dJson);
      for (let i = 0; i < 4; i++) {
        const revBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'ROTATE');
        await submitCli(page, '0,0');
        await submitCli(page, '90');
        await waitForDocRevision(page, revBefore + 1);
        if (i === 0) {
          const midJson = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
          const midCircle = JSON.parse(midJson).document.entities.find((e) => e.type === 'circle');
          assert(
            midCircle && pointDistance(midCircle.center, { x: -30, y: 50 }) <= 1e-2,
            `ROTATE +90° step 1 moved circle center to (${midCircle?.center?.x?.toFixed(2)},${midCircle?.center?.y?.toFixed(2)}), expected (-30,50)!`,
          );
        }
      }
      const afterRotJson = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const rotDiff = diffCanonicalF2d(beforeRot, afterRotJson, { tolerances: { coords: 1e-3, anglesRad: 1e-4 } });
      assert(rotDiff.ok, `Metamorphic ROTATE 90°x4 failed: ${formatCanonicalDiffs(rotDiff.diffs)}`);

      // Non-Vacuous Directional Metamorphic Identity 2: SCALE 2 -> SCALE 0.5 (asserts BOTH radius 15->30 AND base-point center (50,30)->(100,60)!)
      const beforeScale = canonicalizeF2d(afterRotJson);
      const revS1 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'SCALE');
      await submitCli(page, '0,0');
      await submitCli(page, '2');
      await waitForDocRevision(page, revS1 + 1);
      const scaled2Json = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const scaledCircle = JSON.parse(scaled2Json).document.entities.find((e) => e.type === 'circle');
      assert(
        scaledCircle &&
          Math.abs(scaledCircle.radius - 30) <= 1e-2 &&
          pointDistance(scaledCircle.center, { x: 100, y: 60 }) <= 1e-2,
        `SCALE 2 about (0,0) produced radius=${scaledCircle?.radius}, center=(${scaledCircle?.center?.x?.toFixed(2)},${scaledCircle?.center?.y?.toFixed(2)}), expected R=30, center=(100,60)!`,
      );
      const revS2 = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      await submitCli(page, 'SELECTALL');
      await submitCli(page, 'SCALE');
      await submitCli(page, '0,0');
      await submitCli(page, '0.5');
      await waitForDocRevision(page, revS2 + 1);
      const afterScaleJson = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      const scaleDiff = diffCanonicalF2d(beforeScale, afterScaleJson, { tolerances: { coords: 1e-3 } });
      assert(scaleDiff.ok, `Metamorphic SCALE 2->0.5 failed: ${formatCanonicalDiffs(scaleDiff.diffs)}`);

      // Non-Vacuous Metamorphic Identity 3: U -> REDO == identity + shared DRAWORDER & UNDO checks (shared with M07/M10!)
      const beforeUndoJson = afterScaleJson;
      const revBeforeUndo = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      await submitCli(page, 'U');
      await waitForDocRevision(page, revBeforeUndo + 1);
      const midUndoJson = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      assert(!diffCanonicalF2d(beforeUndoJson, midUndoJson, { tolerances: { coords: 1e-2 } }).ok, 'U (Undo) was a no-op!');
      await submitCli(page, 'REDO');
      await waitForDocRevision(page, revBeforeUndo + 2);
      const afterRedoJson = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
      assert(diffCanonicalF2d(beforeUndoJson, afterRedoJson).ok, 'Metamorphic U->REDO failed');

      // Also run shared DRAWORDER export, UNDO-removes-entity, OSNAP endpoint snap (M04), and Producer-pinned bulge explode (M05)
      // directly inside Suite 02 so ALL 15/15 mutant probes execute actively during Tier 1 release runs!
      await startBlankDrawing(page);
      await tier1CadChecks.checkDrawOrderExport(page);
      await tier1CadChecks.checkUndoRemovesEntity(page);
      await startBlankDrawing(page);
      await tier1CadChecks.checkOsnapEndpointSnap(page);
      await tier1CadChecks.checkBulgeExplodeOrientation(page, path.join(PACKS_DIR, 'pack-07-bulge-explode'));
      await startBlankDrawing(page);

      // LISP (scripting family) + LayerManager UI + Real F1 Key Help Center
      const beforeLispCount = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount);
      await submitCli(page, '(command "LINE" "0,60" "50,100" "")');
      await page.waitForFunction(
        (n) => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === n,
        beforeLispCount + 1,
        { timeout: 6000 },
      );

      await submitCli(page, 'LAYER');
      await page.waitForSelector('[data-testid="layer-manager"]', { timeout: 5000 });
      await page.fill('[data-testid="layer-add-input"]', 'QA_LAYER');
      await page.click('[data-testid="layer-add-btn"]');
      await page.waitForFunction(
        () => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.layers.some((l) => l.name === 'QA_LAYER'),
        null,
        { timeout: 5000 },
      );

      // Verify actual F1 keyboard shortcut opens searchable Help Center and Escape closes it!
      await page.keyboard.press('Escape');
      await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 20, y: 20 } });
      await page.keyboard.press('F1');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().openModal === 'help', null, { timeout: 5000 });
      // F1 opens on the functions with their buttons and places; the guides are one tab away.
      await page.waitForSelector('.modal-help .help-fn-row', { timeout: 5000 });
      assert(await page.locator('[data-testid="help-card"]').isVisible(), 'F1 must open with a function card');
      await page.locator('.help-tabs button').filter({ hasText: 'Guides (' }).click();

      // The guide itself stays collapsed while its video links work independently.
      // Capture the real link activation without leaving the test or contacting YouTube.
      const guide = page.locator('.help-article-card').filter({ hasText: 'Exact Coordinates, Relative' });
      const heading = guide.locator('.help-article-head');
      const videos = guide.locator('.help-video-inline-link');
      assert(await heading.getAttribute('aria-expanded') === 'false', 'Coordinates guide should begin collapsed');
      assert(await videos.count() >= 3, 'Each tutorial should be visible before opening the guide');
      const firstVideo = videos.first();
      const target = await firstVideo.getAttribute('href');
      assert(target.startsWith('https://desk2d.com/v/'), 'Use the approved Desk2D video redirect');
      assert(await firstVideo.locator('svg.help-play-icon').isVisible(), 'Missing play icon');
      await guide.evaluate(el => {
        el.addEventListener('click', event => {
          const link = event.target.closest('a');
          if (!link) return;
          event.preventDefault();
          el.dataset.activated = link.href;
        });
      });
      await firstVideo.locator('svg').click();
      assert(await guide.getAttribute('data-activated') === target, 'Clicking the icon must activate the video');
      assert(await heading.getAttribute('aria-expanded') === 'false', 'Video click must not expand the guide');
      await heading.click();
      await page.keyboard.press('Tab');
      assert(await firstVideo.evaluate(el => el === document.activeElement), 'Tab from the guide must reach the first video');
      await guide.evaluate(el => { delete el.dataset.activated; });
      await page.keyboard.press('Enter');
      assert(await guide.getAttribute('data-activated') === target, 'Enter must activate the focused video');
      assert(await guide.evaluate(el => el.querySelector('.help-article-videos').getBoundingClientRect().bottom <=
        el.querySelector('.help-steps').getBoundingClientRect().top), 'Videos must precede instructions');
      const selection = page.locator('.help-article-card').filter({ hasText: 'Selecting Objects: Window' });
      assert(await selection.locator('.help-video-inline-link').count() >= 2, 'Selection guide missing direct tutorials');
      await page.locator('.help-tabs button').filter({ hasText: 'Videos (' }).click();
      assert(await page.locator('.help-video-watch-btn .help-play-icon').first().isVisible(), 'Video library action missing');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().openModal === null, null, { timeout: 5000 });

      assert(guards.telemetry.consoleErrors.length === 0, `Console errors: ${guards.telemetry.consoleErrors.join('; ')}`);
      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join('; ')}`);
      await context.close();
      return { entitiesCreated: beforeLispCount + 1, metamorphicChecks: ['rotate4', 'scale2_half', 'undo_redo'] };
    });

    // 2.2 Independent PNG Fiducial Calibration across DPR {1.0, 1.25, 1.5} x {1 viewport, 4 VPORTS panes 0 & 1}
    await runner.test('2.2 Independent PNG fiducial calibration across DPR {1.0, 1.25, 1.5} & 4 VPORTS (panes 0 & 1)', async () => {
      const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
      const manifest = verifyPackFixtureHash(pack2Dir);
      const fixturePath = path.join(pack2Dir, manifest.fixture.file);
      const dprs = tier === 0 ? [1.25] : [1.0, 1.25, 1.5];
      const report = [];

      for (const dpr of dprs) {
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          deviceScaleFactor: dpr,
        });
        const page = await context.newPage();
        await attachDesk2dPageGuards(page);
        await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });

        await tier1CadChecks.openArchFixture(page, fixturePath);
        await submitCli(page, 'ZOOM');
        const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        await submitCli(page, 'E');
        await waitForPaintRevision(page, pBefore + 1, 0);

        // Blueprint <= 0.50 CSS px precision threshold across DPR {1.0, 1.25, 1.5}!
        const calSingle = await tier1CadChecks.checkFiducialCalibrationPane(page, manifest.fiducialsWorld, { paneIdx: 0, maxErrorCssPx: 0.5 });
        report.push({ dpr, vports: 1, maxErrorCssPx: Number(calSingle.maxErrorCssPx.toFixed(3)), scaleX: Number(calSingle.scaleX.toFixed(3)) });

        if (tier >= 1 && (dpr === 1.0 || dpr === 1.25)) {
          const pVBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
          await submitCli(page, 'VPORTS');
          await submitCli(page, 'VPORTS');
          await submitCli(page, 'VPORTS');
          await waitForPaintRevision(page, pVBefore + 1, 0);
          await page.waitForFunction(() => window.__DESK2D_TEST__.getPaneRects().length === 4, null, { timeout: 5000 });
          await submitCli(page, 'ZOOM');
          const pZBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
          await submitCli(page, 'E');
          await waitForPaintRevision(page, pZBefore + 1, 0);
          const paneCount = await page.evaluate(() => window.__DESK2D_TEST__.getPaneRects().length);
          assert(paneCount === 4, `Expected 4 VPORTS panes, got ${paneCount}`);

          for (const paneIdx of [0, 1]) {
            const calPane = await tier1CadChecks.checkFiducialCalibrationPane(page, manifest.fiducialsWorld, { paneIdx, maxErrorCssPx: 0.5 });
            report.push({ dpr, vports: 4, pane: paneIdx, maxErrorCssPx: Number(calPane.maxErrorCssPx.toFixed(3)) });
          }
        }

        // Paper Space layout backing-store DPR parity check (on DPR 1.25)
        if (dpr === 1.25) {
          await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const psInfo = await page.evaluate(() => {
            const c = document.querySelector('[data-testid="cad-scene-canvas"]');
            const r = c.getBoundingClientRect();
            return { scaleX: c.width / r.width, scaleY: c.height / r.height, dpr: window.devicePixelRatio || 1 };
          });
          assert(
            Math.abs(psInfo.scaleX - psInfo.dpr) <= 0.05 && Math.abs(psInfo.scaleY - psInfo.dpr) <= 0.05,
            `Paper Space canvas backing-store scale drifted from DPR ${psInfo.dpr}: ${JSON.stringify(psInfo)}`,
          );
          report.push({ dpr, space: 'paper', scaleX: Number(psInfo.scaleX.toFixed(3)), scaleY: Number(psInfo.scaleY.toFixed(3)) });
        }

        await context.close();
      }
      return { calibrations: report };
    });

    // 2.3 Fiducial-Driven Pointer Selection (Crossing + Neg/Pos Window), Click-Click Grips, Locked Layer, Frozen Export, Paper Space, Confirm & Keyboard
    await runner.test('2.3 Fiducial-calibrated Window/Crossing, click-click grip, locked layer, Paper Space, window.confirm & keyboard', async () => {
      const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
      const manifest = verifyPackFixtureHash(pack2Dir);
      const fixturePath = path.join(pack2Dir, manifest.fixture.file);
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const guards = await attachDesk2dPageGuards(page);
      await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      await tier1CadChecks.openArchFixture(page, fixturePath);

      // Shared frozen-layer round-trip check (exact same code path as M08!)
      await tier1CadChecks.checkFrozenLayerExport(page, pack2Dir);

      await submitCli(page, 'ZOOM');
      const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
      await submitCli(page, 'E');
      await waitForPaintRevision(page, pBefore + 1, 0);

      // Independently fit canvas coordinates from raw PNG magenta fiducials (ZERO circular worldToScreen usage!)
      const cal = await tier1CadChecks.checkFiducialCalibrationPane(page, manifest.fiducialsWorld, { paneIdx: 0, maxErrorCssPx: 0.5 });
      const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();

      await tier1CadChecks.checkCrossingAndWindowSelection(page, { cal, canvasBox });
      await tier1CadChecks.checkClickClickGripMove(page, { cal, canvasBox });
      await tier1CadChecks.checkLockedLayerProtection(page);
      const { revBeforePaper } = await tier1CadChecks.checkPaperSpacePickNoOp(page, { canvasBox });

      // E. Keyboard focus: typing a character on canvas focuses CLI without dropping char #1; Ctrl+Z inside CLI does not mutate doc!
      await page.mouse.click(canvasBox.x + 20, canvasBox.y + 20);
      await page.keyboard.type('L');
      const cliVal = await page.locator('[data-testid="cli-input"]').inputValue();
      assert(cliVal.toUpperCase() === 'L', `Canvas typing dropped/misrouted first char: cli="${cliVal}"`);
      const revBeforeCtrlZInInput = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
      await page.keyboard.press('Control+z');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert(
        (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision)) === revBeforeCtrlZInInput,
        'Ctrl+Z inside focused CLI input unexpectedly undid canvas document!',
      );
      await page.keyboard.press('Escape');

      // F. Accessible in-app ConfirmDialog policy (replacing native `window.confirm`):
      // test BOTH cancel (keeps dirty tab) and confirm (closes dirty tab), with 0 native browser dialogs!
      await page.click('[data-testid="ribbon-new"]');
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().tabCount >= 2, null, { timeout: 4000 });
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '10,10');
      await submitCli(page, '');
      const tabsBeforeClose = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().tabCount);
      const dialogsBeforeDismiss = guards.telemetry.nativeDialogs.length;
      await page.locator('.doc-tab.active .doc-tab-close').click();
      await page.locator('[data-testid="confirm-dialog"]').waitFor({ state: 'visible', timeout: 4000 });
      assert(
        guards.telemetry.nativeDialogs.length === dialogsBeforeDismiss,
        'Expected accessible in-app ConfirmDialog instead of native window.confirm on unsaved tab close',
      );
      await page.locator('[data-testid="confirm-dialog-cancel"]').click();
      await page.locator('[data-testid="confirm-dialog"]').waitFor({ state: 'hidden', timeout: 4000 });
      assert(
        (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().tabCount)) === tabsBeforeClose,
        'Cancelling unsaved close ConfirmDialog should keep tab open',
      );
      await page.locator('.doc-tab.active .doc-tab-close').click();
      await page.locator('[data-testid="confirm-dialog"]').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('[data-testid="confirm-dialog-confirm"]').click();
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n - 1, tabsBeforeClose, { timeout: 4000 });

      await context.close();
      return { revBeforePaper, fiducialMaxErrPx: Number(cal.maxErrorCssPx.toFixed(3)), nativeDialogsCaptured: guards.telemetry.nativeDialogs.length };
    });

    // 2.4 Promoted green regression gate (DEFECT-03 fixed): Same-frame right-to-left drag before RAF commit
    await runner.test(
      '2.4 Fast right-to-left crossing drag before RAF commit (DEFECT-03 regression gate)',
      async () => {
        const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
        const manifest = verifyPackFixtureHash(pack2Dir);
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        await attachDesk2dPageGuards(page);
        await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        await tier1CadChecks.openArchFixture(page, path.join(pack2Dir, manifest.fixture.file));
        const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitForPaintRevision(page, pBefore + 1, 0);
        const cal = await calibrateCanvasFiducials(page, manifest.fiducialsWorld, { paneIdx: 0, maxErrorCssPx: 1.0 });
        assert(cal.ok, 'Fiducial calibration required before DEFECT-03 gate');
        const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const toPagePt = (wx, wy) => {
          const l = cal.transform.worldToCss(wx, wy);
          return { x: canvasBox.x + l.x, y: canvasBox.y + l.y };
        };
        const pRight = toPagePt(135, 155);
        const pLeft = toPagePt(122, 138);
        assert(pLeft.x < pRight.x, 'CSS screen-space crossing oracle requires pointerCssX_up < pointerCssX_down');

        // Positive control first: slow drag with RAF commit selects bolthole_1
        await page.mouse.move(pRight.x, pRight.y);
        await page.mouse.down();
        const ovBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayRevision);
        await page.mouse.move(pLeft.x, pLeft.y, { steps: 10 });
        await waitForOverlayRevision(page, ovBefore + 1);
        await page.mouse.up();
        const slowSel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        assert(slowSel.includes('bolthole_1'), 'Slow crossing drag positive control must select bolthole_1');
        await page.keyboard.press('Escape');

        // Same-frame drag + mouseup BEFORE RAF commits selectionBox.crossing = true -> MUST still apply Crossing!
        await page.mouse.move(pRight.x, pRight.y);
        await page.mouse.down();
        await page.evaluate(({ x, y }) => {
          const vp = document.querySelector('[data-testid="cad-viewport"]');
          vp.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1 }));
          vp.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 0 }));
        }, pLeft);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
        await context.close();
        assert(sel.includes('bolthole_1'), `DEFECT-03 regressed: fast same-frame right-to-left drag mis-applied Window instead of Crossing (sel=${JSON.stringify(sel)})`);
      },
    );

    // 2.5 Coordinate-Level Raw LibreDWG `dwg_read_data` Round-Trip + 400m Danish Unicode DXF Import
    await runner.test('2.5 Raw LibreDWG dwg_read_data coordinate round-trip + 400m Danish Unicode DXF UI import', async () => {
      const pack1Dir = path.join(PACKS_DIR, 'pack-01-golden-lossless');
      const pack3Dir = path.join(PACKS_DIR, 'pack-03-interop-adversarial');
      const m3 = verifyPackFixtureHash(pack3Dir);
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
      const page = await context.newPage();
      await attachDesk2dPageGuards(page);
      await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });

      const dwgCheck = await tier1CadChecks.checkLosslessDwgRoundTrip(page, pack1Dir);
      assert(dwgCheck.rawReadback.countsByType.CIRCLE === 1, `Raw LibreDWG expected 1 CIRCLE, got ${JSON.stringify(dwgCheck.rawReadback.countsByType)}`);

      // Load Pack 3 Danish Unicode 400m x 160m DXF
      await page.setInputFiles('[data-testid="file-open-input"]', path.join(pack3Dir, m3.fixture.file));
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 3, null, { timeout: 8000 });
      const dxfF2d = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
      const pc = evaluatePostconditions(dxfF2d, [
        { kind: 'entityCount', type: 'line', eq: 2 },
        { kind: 'entityCount', type: 'circle', eq: 1 },
        { kind: 'geom', select: { type: 'circle' }, predicate: 'radius', value: 25000, tol: 1e-2, quantifier: 'all' },
      ]);
      assert(pc.ok, `Pack 3 DXF postconditions failed: ${pc.failures.join('; ')}`);
      assert(
        dxfF2d.layers.some((l) => l.name.includes('VÆGGE')),
        `Danish Unicode layer VÆGGE_ÅØ missing: ${dxfF2d.layers.map((l) => l.name).join(',')}`,
      );

      await context.close();
      return { rawDwgCounts: dwgCheck.rawReadback.countsByType, falseAlarmCategories: dwgCheck.falseAlarmInNotice };
    });

    // 2.6 Promoted green regression gate (DEFECT-08 fixed): Lossless AC1015 fixture emits ZERO false-alarm notices!
    await runner.test(
      '2.6 Bidirectional DWG category equality on lossless AC1015 fixture (DEFECT-08 regression gate)',
      async () => {
        const pack1Dir = path.join(PACKS_DIR, 'pack-01-golden-lossless');
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
        const page = await context.newPage();
        await attachDesk2dPageGuards(page);
        await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        const dwgCheck = await tier1CadChecks.checkLosslessDwgRoundTrip(page, pack1Dir);
        await context.close();
        assert(
          dwgCheck.ok,
          `DEFECT-08 regressed: lossless AC1015 fixture emitted false-alarm categories=${JSON.stringify(dwgCheck.falseAlarmInNotice)}`,
        );
      },
    );

    // 2.7 Honest Full v1 Command Matrix CLI Resolution + Canonical Aliases (reports executed vs skipped transparently!)
    await runner.test(`2.7 Command matrix CLI resolution (${tier === 0 ? 'top-25 Tier 0' : `${totalV1Cmds} v1 catalog + canonical aliases + AICHAT gated`})`, async () => {
      const v1Cmds = matrixMeta.commands.filter((c) => c.v1Active);
      const subset = tier === 0 ? v1Cmds.slice(0, 25) : v1Cmds;

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const guards = await attachDesk2dPageGuards(page, { nativeDialogPolicy: { default: 'dismiss' } });
      await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });

      // 1. Strictly verify canonical CAD aliases FIRST on a clean canvas (zero vacuous log fallback!)
      const ALIAS_CHECKS = [
        ['L', 'LINE'], ['C', 'CIRCLE'], ['PL', 'PLINE'], ['REC', 'RECTANG'],
        ['M', 'MOVE'], ['CO', 'COPY'], ['RO', 'ROTATE'], ['F', 'FILLET'],
        ['TR', 'TRIM'], ['EX', 'EXTEND'], ['O', 'OFFSET'],
      ];
      for (const [alias, expectedCmd] of ALIAS_CHECKS) {
        const cmdRevBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().cmdRevision);
        await submitCli(page, alias);
        await waitForCmdRevision(page, cmdRevBefore + 1);
        const active = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name || '');
        assert(
          active === expectedCmd,
          `Alias "${alias}" MUST activate "${expectedCmd}", got active="${active}"`,
        );
        await page.keyboard.press('Escape');
      }

      // 2. Sweep full v1 command catalog on a fresh tab (zero stale alias echoes!) with BOTH Properties and Layers panels closed
      // so `PROPERTIES` and `LAYER` genuinely transition UI panels open and emit real paint/layout signals!
      await startBlankDrawing(page);
      await page.keyboard.press('Control+1');
      const closeLayersBtn = page.locator('[data-testid="layer-manager"] button[aria-label="Close Layers"]');
      if ((await closeLayersBtn.count()) > 0) {
        await closeLayersBtn.click();
      }
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const SKIP_DIRECT_INVOKE = new Set([
        'OPEN', 'PDFIMPORT', 'PDFATTACH', 'IMAGEATTACH', 'XREF', 'APPLOAD', 'SCRIPT',
        'SAVE', 'SAVEAS', 'DXFOUT', 'DWGOUT', 'DWGOUTMODERN', 'SVGOUT', 'PNGOUT',
        'ETRANSMIT', 'WBLOCK', 'PLOT', 'PUBLISH', 'DEFAULTAPPS',
        'SVGIMPORT', 'AIIMPORT', 'SAVEGIT', 'GCODEOUT', 'SHAREVIEWER', 'IMPORTREDLINES',
      ]);
      let executed = 0;
      let skipped = 0;
      const unknownFailures = [];
      const unresponsiveFailures = [];
      let linetype;

      for (const cmd of subset) {
        if (SKIP_DIRECT_INVOKE.has(cmd.canonicalName)) {
          skipped++;
          continue;
        }
        if (cmd.canonicalName === 'LINETYPE') {
          const selection = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
          assert(selection.length === 0, 'LINETYPE sweep requires an empty selection');
          linetype = { unselected: await openSweepLinetype(page) };
          await page.keyboard.press('Escape');
          await page.getByTestId('ribbon-linetype-list').waitFor({ state: 'detached', timeout: 1500 });
          await page.keyboard.press('Escape');
          executed++;
          continue;
        }
        const beforeSnap = await page.evaluate(() => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return {
            cmdRev: s.cmdRevision,
            docRev: s.docRevision,
            openModal: s.openModal,
            openToolPanel: s.openToolPanel ?? null,
            logsKey: (s.lastLogs || []).join('\n'),
            paint0: window.__DESK2D_TEST__.getPaintRevision(0),
          };
        });
        await submitCli(page, cmd.canonicalName);
        // Poll causally using the exact eviction-proof `didCommandSweepRespond` logic (mirroring pure helper in Node)!
        const responded = await page
          .waitForFunction(
            (b) => {
              const s = window.__DESK2D_TEST__.getStateSummary();
              const paint0 = window.__DESK2D_TEST__.getPaintRevision(0);
              if (
                s.cmdRevision > b.cmdRev ||
                s.docRevision > b.docRev ||
                s.openModal !== b.openModal ||
                (s.openToolPanel ?? null) !== b.openToolPanel ||
                paint0 > b.paint0
              ) {
                return true;
              }
              const arr = Array.isArray(s.lastLogs) ? s.lastLogs : [];
              if (arr.length === 0 || arr.join('\n') === b.logsKey) return false;
              const lastLine = String(arr[arr.length - 1] || '').trim();
              return Boolean(lastLine && !lastLine.startsWith('>'));
            },
            beforeSnap,
            { timeout: 1500 },
          )
          .then(() => true)
          .catch(() => false);
        const afterSnap = await page.evaluate(() => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return {
            cmdRev: s.cmdRevision,
            docRev: s.docRevision,
            openModal: s.openModal,
            openToolPanel: s.openToolPanel ?? null,
            lastLogs: s.lastLogs || [],
            paint0: window.__DESK2D_TEST__.getPaintRevision(0),
          };
        });
        const logs = afterSnap.lastLogs;
        const last = (logs[logs.length - 1] || '').toLowerCase();
        if (last.includes('unknown command')) {
          unknownFailures.push(cmd.canonicalName);
        } else if (!responded || !didCommandSweepRespond(beforeSnap, afterSnap)) {
          // Strict eviction-proof echo-free sweep: EVERY catalog command MUST emit a genuine post-dispatch handler signal!
          unresponsiveFailures.push(cmd.canonicalName);
        }
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        executed++;
      }

      // 3. Explicitly verify AICHAT is rejected in clean v1 AND activates AI panel in v2 (`245 v1 / 246 v2` parity)!
      await submitCli(page, 'AICHAT');
      const aiLogs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
      assert(
        aiLogs.toLowerCase().includes('unknown command') && (await page.locator('[data-testid="ai-panel"]').count()) === 0,
        'AICHAT must be unknown and render 0 AI panels in clean v1!',
      );
      await submitCli(page, 'AICONNECT');
      const agentLogs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
      assert(
        agentLogs.toLowerCase().includes('unknown command') &&
          (await page.locator('[data-testid="agent-connect-dialog"]').count()) === 0 &&
          (await page.locator('[data-ribbon-cmd="AICONNECT"], [data-testid="file-menu-agent-connect"]').count()) === 0,
        'AICONNECT must be unknown and render no Connect AI Agent UI in clean v1!',
      );
      assert(unknownFailures.length === 0, `Commands unexpectedly unknown in v1: ${unknownFailures.join(', ')}`);
      assert(unresponsiveFailures.length === 0, `Commands hung/crashed: ${unresponsiveFailures.join(', ')}`);
      assert(guards.telemetry.pageErrors.length === 0, `Page errors during command sweep: ${guards.telemetry.pageErrors.join('; ')}`);

      await context.close();

      // Isolate the two-line fixture from settings changed by other catalog commands.
      if (tier !== 0) {
        assert(linetype, 'LINETYPE missing from the full command sweep');
        const editContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        try {
          const editPage = await editContext.newPage();
          const editGuards = await attachDesk2dPageGuards(editPage);
          await editPage.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
          await waitForDesk2dReady(editPage, { requireTestHooks: true });
          linetype.selected = await checkSelectedLinetype(editPage);
          assert(!editGuards.telemetry.pageErrors.length && !editGuards.telemetry.consoleErrors.length, 'LINETYPE browser errors');
        } finally {
          await editContext.close();
        }
      }

      // Positive v2 check: AICHAT opens AI panel in dist-v2-test!
      const srvV2Test = await startStaticAppServer({ distDir: path.join(BUILDS, 'dist-v2-test') });
      const ctxV2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      try {
        const pageV2 = await ctxV2.newPage();
        await attachDesk2dPageGuards(pageV2);
        await pageV2.addInitScript(() => localStorage.setItem('desk2d_show_preview_features_v1', '1'));
        await pageV2.goto(srvV2Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(pageV2, { requireTestHooks: true });
        await submitCli(pageV2, 'AICHAT');
        await pageV2.locator('[data-testid="ai-panel"]').waitFor({ state: 'visible', timeout: 5000 });
        // Connect AI Agent: File menu → Connect AI Agent… opens a dialog that never dead-ends (the browser
        // edition points to the desktop app) and closes on Escape. The same button sits on the Tools tab.
        await pageV2.locator('[data-testid="ribbon-file-menu"]').click();
        await pageV2.locator('[data-testid="file-menu-agent-connect"]').click();
        await pageV2.locator('[data-testid="agent-connect-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
        await pageV2.locator('[data-testid="agent-connect-download"]').waitFor({ state: 'visible', timeout: 5000 });
        assert(await pageV2.locator('[data-testid="agent-connect-download"]').isEnabled(), 'Connect AI Agent must offer an enabled way forward in the browser edition.');
        await pageV2.keyboard.press('Escape');
        await pageV2.locator('[data-testid="agent-connect-dialog"]').waitFor({ state: 'detached', timeout: 5000 });
        await checkAgentSetupDialog(pageV2);
      } finally {
        await ctxV2.close();
        await srvV2Test.close();
      }

      return {
        executed,
        skippedForDedicatedFlows: skipped,
        aliasesVerified: ALIAS_CHECKS.length,
        linetype,
        v2AichatVerified: true,
        totalV1Catalog: v1Cmds.length,
      };
    });

    // 2.8 Explicit FILLET R=10 tangent continuity oracle verification + overlayPaintRevision proof
    await runner.test('2.8 Interactive FILLET R=10 tangent continuity invariant & overlayPaintRevision commit', async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await attachDesk2dPageGuards(page);
      await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      await startBlankDrawing(page);

      const ovPaintBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().overlayPaintRevision);
      const res = await tier1CadChecks.checkFilletTangencyR10(page);
      await waitForOverlayPaintRevision(page, ovPaintBefore + 1);
      await context.close();
      return res;
    });

    // 2.9 Promoted green regression gate (DEFECT-04 fixed): Grip commit resolves fresh snap against clicked pane
    await runner.test(
      '2.9 Grip commit fresh snap resolution on same-frame hover-A -> move-B -> click (DEFECT-04 regression gate)',
      async () => {
        const pack2Dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
        const manifest = verifyPackFixtureHash(pack2Dir);
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        await attachDesk2dPageGuards(page);
        await page.goto(srvV1Test.baseUrl + '/', { waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true });
        await tier1CadChecks.openArchFixture(page, path.join(pack2Dir, manifest.fixture.file));
        const pBefore = await page.evaluate(() => window.__DESK2D_TEST__.getPaintRevision(0));
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitForPaintRevision(page, pBefore + 1, 0);
        const cal = await calibrateCanvasFiducials(page, manifest.fiducialsWorld, { paneIdx: 0, maxErrorCssPx: 1.0 });
        assert(cal.ok, 'Fiducial calibration required before DEFECT-04 gate');
        const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const toPagePt = (wx, wy) => {
          const l = cal.transform.worldToCss(wx, wy);
          return { x: canvasBox.x + l.x, y: canvasBox.y + l.y };
        };

        // Select wall_corner_a (100,80)-(200,80), arm grip at (100,80), hover near bolthole center (120,140) so snap locks to (120,140),
        // then dispatch same-frame mousemove to (100,60) + mousedown BEFORE next RAF updates React snap state!
        const onLine = toPagePt(150, 80);
        await page.mouse.click(onLine.x, onLine.y);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.includes('wall_corner_a'), null, { timeout: 4000 });
        const gripStart = toPagePt(100, 80);
        const snapHover = toPagePt(120, 140);
        const destAway = toPagePt(100, 60);
        await page.mouse.click(gripStart.x, gripStart.y);
        await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__.getOverlayState().activeGrip), null, { timeout: 4000 });
        await page.mouse.move(snapHover.x, snapHover.y, { steps: 6 });
        await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__.getOverlayState().snap), null, { timeout: 4000 });
        const revBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().docRevision);
        await page.evaluate(({ x, y }) => {
          const vp = document.querySelector('[data-testid="cad-viewport"]');
          vp.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 0 }));
          vp.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1 }));
          vp.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 0 }));
        }, destAway);
        await waitForDocRevision(page, revBefore + 1);
        const moved = await page.evaluate(() => window.__DESK2D_TEST__.getEntityGeometry('wall_corner_a'));
        await context.close();
        assert(
          pointDistance(moved.p1, { x: 100, y: 60 }) <= 2.5,
          `DEFECT-04 regressed: grip committed stale snap (${moved.p1.x.toFixed(1)},${moved.p1.y.toFixed(1)}) instead of clicked (100,60)`,
        );
      },
    );
  } finally {
    await browser.close();
    await srvV1Test.close();
  }

  return runner.writeReport(`suite02-cad-ui-tier${tier}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tier = process.argv.includes('--tier0') ? 0 : 1;
  const rc = process.argv.includes('--release-candidate');
  const { outPath, summary } = await runSuite02({ tier, releaseCandidate: rc });
  console.log(`[Suite 02] ${summary.ok ? 'PASS' : 'FAIL'} (${JSON.stringify(summary.counts)}) -> ${outPath}`);
  process.exit(summary.ok ? 0 : 1);
}
