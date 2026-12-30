import { selectLanguage } from '../select-language.mjs';
/**
 * Suite 08 · 8.G[parametric_constraints] — Parametric & 2D Constraints (Preview group).
 *
 * Mouse-first L3 workflows for every command of the group, built from the owner review checklist
 * (internal review report §6): Ribbon reachability, verb-first (0 selection), noun-first, visible and
 * geometrically correct outcome, actionable errors and Esc/Undo — plus the owner's wish that a constraint
 * can be deleted by clicking its badge and pressing Delete.
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const COMMANDS = [
  'GEOMCONSTRAINT', 'DIMCONSTRAINT', 'PARAMETERS', 'AUTOCONSTRAINT', 'DELCONSTRAINT', 'DOFCHECK',
  'CONSTRAINTINFER',
  'GCHORIZONTAL', 'GCVERTICAL', 'GCFIX', 'GCCOINCIDENT', 'GCPARALLEL', 'GCPERPENDICULAR',
  'GCTANGENT', 'GCCONCENTRIC', 'GCEQUAL', 'GCCOLLINEAR', 'GCSYMMETRIC', 'GCSMOOTH',
  'DCDISTANCE', 'DCHORIZ', 'DCVERT', 'DCRADIUS', 'DCDIAMETER', 'DCANGLE',
];

const PICK_COMMANDS = COMMANDS.filter((c) => /^(GC|DC)/.test(c));
const PANEL_COMMANDS = ['GEOMCONSTRAINT', 'DIMCONSTRAINT', 'PARAMETERS'];

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;
const mid = (doc, id) => {
  const l = doc.entities.find((e) => e.id === id);
  return [(l.p1.x + l.p2.x) / 2, (l.p1.y + l.p2.y) / 2];
};
const len = (l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
const dirAngle = (l) => (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
const angleBetween = (a, b) => {
  const u = { x: a.p2.x - a.p1.x, y: a.p2.y - a.p1.y };
  const v = { x: b.p2.x - b.p1.x, y: b.p2.y - b.p1.y };
  const cos = Math.abs(u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y));
  return (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
};
const sameLine = (a, b, tol = 1e-6) =>
  near(a.p1.x, b.p1.x, tol) && near(a.p1.y, b.p1.y, tol) && near(a.p2.x, b.p2.x, tol) && near(a.p2.y, b.p2.y, tol);

export default {
  id: 'parametric_constraints',
  title: 'Parametric & 2D Constraints: every GC/DC rule mouse-first, Auto-bind, variables, badge + Delete, safe delete, DOF Check & Undo',
  commands: COMMANDS,
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, waitForMeasuredCanvas, clickRibbonTab, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const reviewWidth = Number(process.env.PARAMETRIC_REVIEW_WIDTH);
    const viewport = reviewWidth === 1280 ? { width: 1280, height: 720 }
      : reviewWidth === 1920 ? { width: 1920, height: 1080 } : undefined;
    const evidenceDir = process.env.PARAMETRIC_REVIEW_DIR && viewport
      ? path.join(process.env.PARAMETRIC_REVIEW_DIR, String(viewport.width)) : null;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
    const danishReview = Boolean(evidenceDir);
    const parametricTab = danishReview ? 'Parametrisk' : 'Parametric';
    const visuallyVerified = new Set();

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const ent = (doc, id) => doc.entities.find((e) => e.id === id);
    const cons = (doc) => doc.constraints ?? [];
    const capture = async (label) => {
      if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, `${label}.png`), animations: 'disabled' });
    };
    const recordVisible = async (cmd) => {
      if (visuallyVerified.has(cmd)) return;
      await capture(cmd);
      visuallyVerified.add(cmd);
    };
    const scene = page.getByTestId('cad-scene-canvas');
    const scenePixels = () => scene.evaluate((canvas) => canvas.toDataURL());
    // Badges and screen points use the measured canvas size; window resizes and docks change it first.
    const constraintBadges = async () => {
      await waitForMeasuredCanvas(page);
      return page.evaluate(() => window.__DESK2D_TEST__.getConstraintBadges());
    };
    const visibleDofEdge = async () => {
      await waitForMeasuredCanvas(page);
      const { x, y } = await page.evaluate(() => window.__DESK2D_TEST__.worldToScreen(30, 0, 0));
     const hasCyan = await scene.evaluate((canvas, { x, y }) => {
        const px = Math.round(x * canvas.width / canvas.clientWidth);
        const py = Math.round(y * canvas.height / canvas.clientHeight);
        const { data } = canvas.getContext('2d').getImageData(px - 3, py - 3, 7, 7);
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 2] > 170 && data[i + 1] > 100 && data[i + 1] > data[i] + 45) return true;
        }
        return false;
      }, { x, y });
      assert(hasCyan, 'DOF Check reported a movable edge, but the edge is missing the cyan DOF colour');
    };
    const visibleBadge = async (constraintIds) => {
      const badge = (await constraintBadges())
        .find((hit) => constraintIds.includes(hit.constraintId) && !hit.overflowCount);
      assert(badge, `No individual drawing badge for ${constraintIds.join(', ')}`);
      const tinted = await scene.evaluate((canvas, { x, y, w, h }) => {
        if (x < 0 || y < 0 || x + w > canvas.clientWidth || y + h > canvas.clientHeight) return 0;
        const sx = canvas.width / canvas.clientWidth;
        const sy = canvas.height / canvas.clientHeight;
        const { data } = canvas.getContext('2d').getImageData(
          Math.floor(x * sx), Math.floor(y * sy), Math.ceil(w * sx), Math.ceil(h * sy),
        );
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          // Both fills are dark saturated blue/cyan. Grid, neutral strokes and the bright DOF stroke don't qualify.
          if (data[i + 2] < 170 && data[i + 2] > data[i] + 35 && data[i + 3] > 220) count++;
        }
        return count;
      }, badge);
      assert(tinted >= 12, `The ${badge.text} badge exists in layout but is missing from canvas pixels (${tinted})`);
    };
    const visibleLog = async (pattern) => {
      const entry = page.getByTestId('cli-history').locator('.cli-log-line').filter({ hasText: pattern }).last();
      // The edit can finish before its outcome is rendered in the command bar.
      try {
        await entry.waitFor({ state: 'visible', timeout: 5000 });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        const lines = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs);
        throw new Error(`Command line feedback missing after 5s: ${pattern}\nLast 10 lines:\n${lines.join('\n')}`);
      }
    };
    const escapeAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const ribbon = async (cmd) => {
      await clickRibbonTab(page, parametricTab);
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const waitCommand = async (name) => {
      await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name, { timeout: 4000 });
    };
    /** Fresh blank drawing with the given CLI drawing commands, zoomed to the window; returns entity ids in order. */
    const sketch = async (draw, win = ['-40,-60', '260,140']) => {
      await escapeAll();
      await ctx.startBlankViaRibbon(page);
      for (const seq of draw) for (const s of seq) await submitCli(page, s);
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, win[0]);
      await submitCli(page, win[1]);
      await escapeAll();
      const doc = await getActiveDoc(page);
      return doc.entities.map((e) => e.id);
    };
    const line = (a, b) => ['LINE', a, b, ''];
    const circle = (c, r) => ['CIRCLE', c, String(r)];
    /** Ctrl+Z with focus on the canvas side (not in a text field). */
    const undo = async () => {
      await page.locator('[data-testid="cad-viewport"]').hover();
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };
    /** Verb-first pick of 1–3 objects for a GC/DC command, then an optional typed value. */
    const pick = async (cmd, points, value) => {
      const checkPixels = !visuallyVerified.has(cmd);
      const before = checkPixels ? new Set(cons(await getActiveDoc(page)).map((c) => c.id)) : null;
      await ribbon(cmd);
      await waitCommand(cmd);
      for (const [x, y] of points) await clickWorld(x, y);
      if (value !== undefined) await submitCli(page, value);
      await waitRaf(page);
      await escapeAll();
      const after = await getActiveDoc(page);
      if (before) {
        await visibleBadge(cons(after).filter((c) => !before.has(c.id)).map((c) => c.id));
        await recordVisible(cmd);
      }
      return after;
    };

    try {
      if (evidenceDir) {
        await mkdir(evidenceDir, { recursive: true });
        await selectLanguage(page, 'da');
        await waitRaf(page);
        const feedback = await page.getByTestId('ribbon-feedback').boundingBox();
        assert(feedback && feedback.x + feedback.width <= viewport.width, 'Danish preview top bar clips the Feedback button');
      }
      await recordStep('Cancel Radius before sizing a line', 'Radius → Esc → Length', 'Both pick orders, intentional distance and Undo', async () => {
        const original = page.viewportSize();
        const checkPrompt = async (label, value) => {
          const prompt = page.getByTestId('cli-prompt');
          const text = await prompt.innerText();
          assert(await prompt.isVisible() && text.includes(label), `Expected ${label} in visible prompt, got ${text}`);
          const chip = page.locator('.cli-opt-chip').filter({ hasText: value });
          assert(await chip.isVisible(), `Missing measured option ${value}: ${text}`);
        };
        try {
          for (const size of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
            await page.setViewportSize(size);
            for (const preselect of [true, false]) {
              const label = `${size.width} ${preselect ? 'circle first' : 'Radius first'}`;
              const [top, leg, hole] = await sketch([
                line('0,0', '75,0'), line('75,0', '75,-65'), circle('0,-85', 10),
              ], ['-35,-115', '155,35']);
              const initial = await getActiveDoc(page);
              const unchanged = (doc) => {
                const c = ent(doc, hole);
                assert(near(c.center.x, 0) && near(c.center.y, -85) && near(c.radius, 10), `${label}: circle changed`);
                assert(sameLine(ent(doc, leg), ent(initial, leg)), `${label}: vertical leg moved`);
              };
              if (preselect) await clickWorld(10, -85);
              await ribbon('DCRADIUS');
              if (!preselect) await clickWorld(10, -85);
              await checkPrompt('Radius', '10.00');
              await page.keyboard.press('Escape');
              await waitRaf(page);
              const cancelled = await summary();
              assert(!cancelled.activeCommand && !cancelled.selectionIds.length, `${label}: one Esc left Radius or its selection active`);
              await clickWorld(37.5, 0);
              const selected = (await summary()).selectionIds;
              assert(selected.length === 1 && selected[0] === top, `${label}: expected only the 75 mm line`);
              await ribbon('DCDISTANCE');
              await checkPrompt(danishReview ? 'Længde' : 'Length', '75.00');
              await submitCli(page, '120');
              await waitRaf(page);
              const sized = await getActiveDoc(page);
              // dc-maal-hjoerner-01: the leg that meets the line follows it (vertical, 65 long) and the corner gets a
              // Join points rule; before, the leg stayed behind and the corner opened.
              const dims = cons(sized).filter((c) => c.category === 'dimensional');
              const rule = dims[0];
              assert(dims.length === 1 && rule.kind === 'distance' && rule.entityIds.length === 1 && rule.entityIds[0] === top &&
                cons(sized).every((c) => c === rule || c.kind === 'coincident'), `${label}: expected one single-line dimension`);
              assert(sameLine(ent(sized, top), { p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 } }, 1e-3), `${label}: incorrect extension`);
              assert(sameLine(ent(sized, leg), { p1: { x: 120, y: 0 }, p2: { x: 120, y: -65 } }, 1e-3), `${label}: the leg must follow the corner`);
              const moved = ent(sized, hole);
              assert(near(moved.center.x, 0) && near(moved.center.y, -85) && near(moved.radius, 10), `${label}: circle changed`);
              await visibleBadge([rule.id]);
              await undo();
              const restored = await getActiveDoc(page);
              unchanged(restored);
              assert(!cons(restored).length && sameLine(ent(restored, top), ent(initial, top)), `${label}: Undo failed`);
            }
            await escapeAll();
            await clickWorld(10, -85);
            await clickWorld(37.5, 0);
            await ribbon('DCDISTANCE');
            await checkPrompt(danishReview ? 'Afstand' : 'Distance', '85.00');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            const paired = await getActiveDoc(page);
            const pair = cons(paired)[0];
            assert(pair?.kind === 'distance' && pair.entityIds.length === 2 && near(len(paired.entities[0]), 75),
              `${size.width}: intentional two-object distance failed`);
            await undo();
            assert(!cons(await getActiveDoc(page)).length, 'Undo did not remove the two-object distance');
          }
        } finally {
          await page.setViewportSize(original);
        }
        return '1280×800 and 1920×1080, both orders: one Esc, length 75 → 120, circle fixed, intentional distance 85, Undo';
      });

      // ── 1. Ribbon reachability + verb-first for all 25 commands ──────────────────────────────
      await recordStep('Parametric: every command on the Ribbon, verb-first with 0 selection', 'Ribbon > Parametric > each button', 'Verb-First (0 selection) + Esc', async () => {
        await sketch([line('0,0', '120,0'), circle('60,60', 10)]);
        await clickRibbonTab(page, parametricTab);
        const missing = [];
        for (const cmd of COMMANDS) {
          if ((await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).count()) === 0) missing.push(cmd);
        }
        assert(missing.length === 0, `Commands without a Parametric Ribbon button: ${missing.join(', ')}`);

        for (const cmd of PICK_COMMANDS) {
          await ribbon(cmd);
          const s = await summary();
          assert(s.selectionIds.length === 0, `${cmd}: selection changed by starting the command`);
          assert(s.activeCommand?.name === cmd && (s.activeCommand.prompt ?? '').length > 5, `${cmd} (0 selection) did not ask for objects: ${JSON.stringify(s.activeCommand)}`);
          const modal = await inspectOpenModalForDeadEnd(page);
          assert(!modal.open || !modal.isDeadEnd, `${cmd} opened a dead-end modal`);
          await escapeAll();
          const after = await summary();
          assert(after.activeCommand === null, `${cmd}: Esc did not cancel`);
        }
        for (const cmd of PANEL_COMMANDS) {
          await ribbon(cmd);
          const modal = await inspectOpenModalForDeadEnd(page);
          assert(modal.open && !modal.isDeadEnd, `${cmd} (0 selection): panel missing or dead-end ${JSON.stringify(modal)}`);
          await escapeAll();
          assert((await summary()).openModal === null, `${cmd}: Esc did not close the panel`);
        }
        // DELCONSTRAINT with nothing selected asks for objects; DOFCHECK / AUTOCONSTRAINT explain themselves.
        await ribbon('DELCONSTRAINT');
        let s = await summary();
        assert(s.activeCommand?.name === 'DELCONSTRAINT' || s.lastLogs.some((l) => /DELCONSTRAINT/.test(l)), 'Delete Constr on a drawing without rules said nothing');
        await escapeAll();
        await ribbon('DOFCHECK');
        s = await summary();
        assert(s.lastLogs.some((l) => /DOFCHECK/i.test(l)), 'DOF Check on a drawing without constraints said nothing');
        await escapeAll();
        const infer0 = Boolean((await getActiveDoc(page)).settings?.inferConstraints);
        await ribbon('CONSTRAINTINFER');
        assert(Boolean((await getActiveDoc(page)).settings?.inferConstraints) !== infer0, 'Live Constr button did not toggle');
        await ribbon('CONSTRAINTINFER');
        assert(Boolean((await getActiveDoc(page)).settings?.inferConstraints) === infer0, 'Live Constr button did not toggle back');
        const doc = await getActiveDoc(page);
        assert(cons(doc).length === 0 && doc.entities.length === 2, 'Verb-first sweep created constraints or orphan entities');
        return `${COMMANDS.length} commands on the Ribbon; ${PICK_COMMANDS.length} pick commands ask for objects, 3 panels open with an escape hatch, Esc cancels`;
      });

      // ── 2. Rectangle: Auto Constrain (noun-first), DOF Check, Undo ──────────────────────────
      let rect;
      await recordStep('Auto Constrain a rectangle without redundant rules, DOF Check names objects, one Undo', 'Select → Parametric > Auto Constrain / DOF Check', 'Noun-First + Undo', async () => {
        rect = await sketch([line('0,0', '120,0'), line('120,0', '120,60'), line('120,60', '0,60'), line('0,60', '0,0')]);
        await submitCli(page, 'SELECTALL');
        const undoBefore = (await summary()).undoDepth;
        await ribbon('AUTOCONSTRAINT');
        let doc = await getActiveDoc(page);
        const kinds = cons(doc).map((c) => c.kind).sort();
        assert(kinds.filter((k) => k === 'coincident').length === 4, `Expected 4 corners, got ${kinds}`);
        assert(kinds.filter((k) => k === 'horizontal').length === 2 && kinds.filter((k) => k === 'vertical').length === 2, `Expected 2 H + 2 V, got ${kinds}`);
        assert(!kinds.includes('parallel') && !kinds.includes('perpendicular'), `Redundant ∥/⊥ added: ${kinds}`);
        assert((await summary()).undoDepth === undoBefore + 1, 'Auto Constrain should be one undo step');
        await escapeAll();
        await visibleBadge(cons(doc).filter((c) => c.kind === 'horizontal').map((c) => c.id));
        await recordVisible('AUTOCONSTRAINT');
        await ribbon('DOFCHECK');
        const s = await summary();
        const log = s.lastLogs.join(' ');
        assert(!/over-?constrained: [1-9]|overbestemt: [1-9]/i.test(log), `DOF Check reports over-constrained right after Auto Constrain: ${log}`);
        assert(s.selectionIds.length === 0 || s.activeCommand?.name === 'DOFCHECK', 'DOF Check replaced the selection by itself');
        await visibleLog(/(?:Can still move:.*Line|Kan stadig flytte sig:.*Linje) .*\(/i);
        await visibleDofEdge();
        await recordVisible('DOFCHECK');
        await escapeAll();
        await undo();
        doc = await getActiveDoc(page);
        assert(cons(doc).length === 0, 'One Ctrl+Z did not remove the whole Auto Constrain result');
        await ribbon('AUTOCONSTRAINT'); // nothing selected: works on the drawing (adds rules only, nothing is deleted)
        doc = await getActiveDoc(page);
        assert(cons(doc).length === 8, `Auto Constrain without selection should describe the rectangle (8 rules), got ${cons(doc).length}`);
        return `4 corners + 2 H + 2 V, no ∥/⊥, DOF Check clean, one Undo reverts`;
      });

      // ── 3. Dimension keeps the reference end; Fix; badge + Delete ──────────────────────────
      await recordStep('Length dimension grows only to the right, height stays; badge click + Delete removes one rule', 'Parametric > Distance → click edge → type 150; badge → Delete', 'Verb-First + Canvas badge', async () => {
        let doc = await pick('DCDISTANCE', [[60, 0]], '150');
        const [b, r, t, l] = rect.map((id) => ent(doc, id));
        assert(near(len(b), 150), `Bottom should be 150, got ${len(b)}`);
        assert(near(Math.min(b.p1.x, b.p2.x), 0), `Left end moved: ${JSON.stringify(b)}`);
        assert(near(len(r), 60) && near(len(l), 60), `Height changed: ${len(r)} / ${len(l)}`);
        assert(near(Math.abs(t.p2.x - t.p1.x), 150), 'Top edge did not follow');
        const dim = cons(doc).find((c) => c.kind === 'distance');
        assert(dim, 'No distance constraint stored');
        const n = cons(doc).length;
        // Badge of the dimension: drawn at the edge midpoint, 8 px right / 13 px up.
        const mid = await worldToPagePoint(page, 75, 0);
        await page.mouse.click(mid.x + 20, mid.y - 13);
        await waitRaf(page);
        await page.keyboard.press('Escape'); // leaves inline edit, keeps the badge marked
        await page.mouse.click(mid.x + 20, mid.y - 13);
        await waitRaf(page);
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.entities.length === 4, 'Badge + Delete deleted geometry');
        assert(cons(doc).length === n - 1, `Badge + Delete should remove exactly one rule (${n} → ${cons(doc).length})`);
        await undo();
        doc = await getActiveDoc(page);
        assert(cons(doc).length === n, 'Ctrl+Z did not restore the deleted rule');
        // Fix the left edge: a click in its middle locks the whole line; a value change then grows to the right only.
        doc = await pick('GCFIX', [[0, 30]]);
        const fix = cons(doc).find((c) => c.kind === 'fix');
        assert(fix && !fix.pointIndices, 'GCFIX in the middle should lock the whole edge');
        return 'd=150 grows right only (height 60 kept), badge + Delete removes 1 rule, Ctrl+Z restores it, Fix locks the left edge';
      });

      // ── 4. Fixed edge: actionable error ─────────────────────────────────────────────────────
      await recordStep('Dimension on a Fixed edge explains the lock and offers a fix', 'Parametric > Distance on the fixed edge', 'Actionable error', async () => {
        const before = await getActiveDoc(page);
        await ribbon('DCDISTANCE');
        await clickWorld(0, 30);
        await submitCli(page, '80');
        await waitRaf(page);
        const s = await summary();
        const text = `${s.lastLogs.join(' ')} ${s.activeCommand?.prompt ?? ''}`;
        assert(/fix|lås/i.test(text), `No plain-language Fixed explanation: ${text}`);
        assert(!/con_|unstable geometry/i.test(text), `Internal ids / vague error: ${text}`);
        const resolve = s.activeCommand;
        assert(resolve?.name === 'CONSTRAINT_RESOLVE', `No one-click fix offered on the fixed edge: ${JSON.stringify(resolve)}`);
        assert(/fix|lås/i.test(resolve.prompt ?? ''), `The offered fix does not name the Fix lock: ${resolve.prompt}`);
        await escapeAll();
        const after = await getActiveDoc(page);
        assert(sameLine(ent(after, rect[3]), ent(before, rect[3])), 'Fixed edge moved');
        return `Fixed lock explained; offered: ${resolve.prompt}; Esc leaves the edge untouched`;
      });

      // ── 5. Variables: bredde, formula, live update, hole follows ───────────────────────────
      await recordStep('Variables drive dimensions; formula h = bredde * 0.5; hole keeps dx 20 to the edge', 'Parametric > Parameters / Dim Constraint… / dx Horiz', 'Docked panel, live result + Undo', async () => {
        const ids = await sketch([line('0,0', '120,0'), line('120,0', '120,60'), line('120,60', '0,60'), line('0,60', '0,0'), circle('25,30', 5)]);
        await submitCli(page, 'SELECTALL');
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        // Pin only the bottom-left corner (click at the end): the plate may grow up and right from there.
        await ribbon('GCFIX');
        await clickWorld(0, 1);
        await escapeAll();
        const pin = cons(await getActiveDoc(page)).find((c) => c.kind === 'fix');
        assert(pin && pin.pointIndices?.length === 1, `GCFIX at the end should pin one point: ${JSON.stringify(pin)}`);
        await ribbon('PARAMETERS');
        await page.locator('[data-testid="param-new-name"]').fill('bredde');
        await page.locator('[data-testid="param-new-expr"]').fill('150');
        await page.locator('[data-testid="param-set-btn"]').click();
        await page.locator('[data-testid="param-new-name"]').fill('h');
        await page.locator('[data-testid="param-new-expr"]').fill('bredde * 0.5');
        await page.locator('[data-testid="param-set-btn"]').click();
        await escapeAll();
        let doc = await pick('DCDISTANCE', [[60, 0]], 'bredde');
        doc = await pick('DCVERT', [[150, 30]], 'h');
        doc = await pick('DCHORIZ', [[0, 30], [30, 30]], '20');
        let b = ent(doc, ids[0]);
        let hole = ent(doc, ids[4]);
        assert(near(len(b), 150), `bredde = 150 not applied: ${len(b)}`);
        assert(near(len(ent(doc, ids[1])), 75), `h = bredde*0.5 = 75 not applied: ${len(ent(doc, ids[1]))} ${JSON.stringify(doc.parameters)} ${(await summary()).lastLogs.slice(-6).join(' / ')}`);
        assert(near(hole.center.x, 20), `Hole dx 20 not applied: ${hole.center.x}`);
        await ribbon('PARAMETERS');
        const cell = page.locator('[data-testid="param-var-expr-bredde"]');
        const beforeUpdate = await scenePixels();
        await cell.fill('200');
        await cell.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        b = ent(doc, ids[0]);
        hole = ent(doc, ids[4]);
        assert(near(len(b), 200), `Changing bredde to 200 did not update the drawing: ${len(b)}`);
        assert(near(len(ent(doc, ids[1])), 100), `h did not follow bredde: ${len(ent(doc, ids[1]))}`);
        assert(near(hole.center.x, 20) && near(Math.min(b.p1.x, b.p2.x), 0), `Hole lost its 20 mm to the pinned edge: ${hole.center.x}`);
        assert((await summary()).openModal === 'parameters', 'Parameters panel closed while editing');
        assert(await cell.isVisible() && await scenePixels() !== beforeUpdate, 'Parameters did not show the variable and live drawing together');
        assert(/(?:4 fully defined · 1 can still move · 0 over-defined|4 helt bestemt · 1 kan stadig flytte sig · 0 overbestemt)/i
          .test(await page.locator('.modal-docked').innerText()), 'Parameters must report four fixed edges and only the hole as movable');
        await recordVisible('PARAMETERS');
        await page.locator('.modal-docked .modal-header h3').first().click();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[0])), 150), 'Ctrl+Z with the panel open did not restore bredde = 150');
        await escapeAll();
        return 'bredde 150→200 live (h = 100, hole stays 20 from the fixed edge), Ctrl+Z → 150 with the panel open';
      });

      // ── 6. Orientation rules on slanted lines: the SECOND object moves, lengths are kept ───
      await recordStep('H / V / ∥ / ⊥ / Collinear: the second line turns, the first stays, lengths kept', 'Parametric > H, V, Par, Perp, Collin → click lines', 'Verb-First pick', async () => {
        const ids = await sketch([line('0,0', '100,8'), line('0,40', '100,52'), line('150,0', '160,80'), line('0,100', '100,108'), line('130,104', '200,112')], ['-40,-40', '260,160']);
        let doc0 = await getActiveDoc(page);
        let doc = await pick('GCHORIZONTAL', [[50, 4]]);
        let a = ent(doc, ids[0]);
        assert(near(a.p1.y, a.p2.y) && near(len(a), len(ent(doc0, ids[0])), 1e-2), `GCHORIZONTAL: ${JSON.stringify(a)}`);
        doc = await pick('GCVERTICAL', [mid(doc, ids[2])]);
        const v = ent(doc, ids[2]);
        assert(near(v.p1.x, v.p2.x), `GCVERTICAL: ${JSON.stringify(v)}`);
        doc0 = doc;
        doc = await pick('GCPARALLEL', [mid(doc, ids[0]), mid(doc, ids[1])]);
        assert(angleBetween(ent(doc, ids[0]), ent(doc, ids[1])) < 1e-3, 'GCPARALLEL not parallel');
        assert(sameLine(ent(doc, ids[0]), ent(doc0, ids[0]), 1e-4), 'GCPARALLEL moved the first (reference) line');
        assert(near(len(ent(doc, ids[1])), len(ent(doc0, ids[1])), 1e-2), 'GCPARALLEL changed the length of the second line');
        doc0 = doc;
        doc = await pick('GCPERPENDICULAR', [mid(doc, ids[0]), mid(doc, ids[3])]);
        assert(near(angleBetween(ent(doc, ids[0]), ent(doc, ids[3])), 90, 1e-3), 'GCPERPENDICULAR not 90°');
        assert(sameLine(ent(doc, ids[0]), ent(doc0, ids[0]), 1e-4), 'GCPERPENDICULAR moved the reference line');
        assert(near(len(ent(doc, ids[3])), len(ent(doc0, ids[3])), 1e-2), `GCPERPENDICULAR stretched the turned line ${len(ent(doc0, ids[3]))} → ${len(ent(doc, ids[3]))}`);
        doc0 = doc;
        doc = await pick('GCCOLLINEAR', [mid(doc, ids[1]), mid(doc, ids[4])]);
        const p = ent(doc, ids[1]);
        const q = ent(doc, ids[4]);
        const cross = (pt) => (p.p2.x - p.p1.x) * (pt.y - p.p1.y) - (p.p2.y - p.p1.y) * (pt.x - p.p1.x);
        assert(Math.abs(cross(q.p1)) / len(p) < 1e-3 && Math.abs(cross(q.p2)) / len(p) < 1e-3, 'GCCOLLINEAR: not on one line');
        assert(sameLine(ent(doc, ids[1]), ent(doc0, ids[1]), 1e-4), 'GCCOLLINEAR moved the reference line');
        return 'H, V, ∥, ⊥ (length kept), collinear: reference stays, follower turns';
      });

      // ── 7. Coincident closes the corner; Concentric; Equal circles & lines ────────────────
      await recordStep('Coincident closes the nearest corner; Concentric and Equal on circles and lines', 'Parametric > Coinc / Conc / Equal', 'Verb-First pick', async () => {
        const ids = await sketch([line('0,0', '100,0'), line('104,3', '104,60'), circle('170,30', 10), circle('190,40', 16), line('0,90', '60,90'), line('100,90', '190,90')], ['-40,-40', '260,140']);
        let doc = await pick('GCCOINCIDENT', [[50, 0], [104, 40]]);
        const a = ent(doc, ids[0]);
        const c = ent(doc, ids[1]);
        assert(Math.hypot(a.p2.x - c.p1.x, a.p2.y - c.p1.y) < 1e-4, `Corner not closed: a.p2=${JSON.stringify(a.p2)} c.p1=${JSON.stringify(c.p1)}`);
        assert(near(a.p1.x, 0, 1e-4) && near(a.p1.y, 0, 1e-4), 'The far end of the first line moved');
        doc = await pick('GCCONCENTRIC', [[180, 30], [206, 40]]);
        let c1 = ent(doc, ids[2]);
        let c2 = ent(doc, ids[3]);
        assert(Math.hypot(c1.center.x - c2.center.x, c1.center.y - c2.center.y) < 1e-4, 'GCCONCENTRIC: centres differ');
        assert(near(c1.center.x, 170, 1e-4) && near(c1.center.y, 30, 1e-4), 'GCCONCENTRIC moved the first circle');
        doc = await pick('GCEQUAL', [[180, 30], [170 + 16, 30]]);
        c1 = ent(doc, ids[2]);
        c2 = ent(doc, ids[3]);
        assert(near(c1.radius, c2.radius, 1e-4) && near(c1.radius, 10, 1e-4), `GCEQUAL circles: ${c1.radius} / ${c2.radius}`);
        doc = await pick('GCEQUAL', [[30, 90], [150, 90]]);
        assert(near(len(ent(doc, ids[4])), len(ent(doc, ids[5])), 1e-3) && near(len(ent(doc, ids[4])), 60, 1e-3), 'GCEQUAL lines: lengths differ or reference changed');
        return 'Corner a.end↔c.start closed, concentric/equal keep the first object, equal lines 60';
      });

      // ── 8. Tangent (line+circle, circle+circle), Smooth (line+arc), Symmetric ──────────────
      await recordStep('Tangent moves only the circle; circle-circle tangent; Smooth; Symmetric with axis and midpoint axis', 'Parametric > Tan / Smooth / Symm', 'Verb-First pick + Enter option', async () => {
        const ids = await sketch([
          line('0,60', '120,60'), circle('60,40', 7), circle('180,30', 10), circle('215,30', 12),
          line('0,0', '60,0'), ['ARC', '62,2', '80,15', '90,35'],
          line('100,100', '100,140'), circle('80,120', 5), circle('124,122', 5), circle('160,110', 4), circle('210,114', 4),
        ], ['-40,-20', '260,160']);
        const doc0 = await getActiveDoc(page);
        let doc = await pick('GCTANGENT', [[30, 60], [60, 33]]);
        const t = ent(doc, ids[0]);
        const h = ent(doc, ids[1]);
        assert(sameLine(t, ent(doc0, ids[0]), 1e-4), 'GCTANGENT moved the line');
        assert(near(h.radius, 7, 1e-4) && near(Math.abs(60 - h.center.y), 7, 1e-3), `GCTANGENT: circle not tangent (${JSON.stringify(h.center)}, r ${h.radius})`);
        doc = await pick('GCTANGENT', [[190, 30], [227, 30]]);
        const k1 = ent(doc, ids[2]);
        const k2 = ent(doc, ids[3]);
        const d = Math.hypot(k2.center.x - k1.center.x, k2.center.y - k1.center.y);
        assert(near(d, k1.radius + k2.radius, 1e-3) || near(d, Math.abs(k1.radius - k2.radius), 1e-3), `Circle-circle tangent: d=${d}`);
        doc = await pick('GCSMOOTH', [[30, 0], [80, 15]]);
        assert(cons(doc).some((c) => c.kind === 'smooth'), 'GCSMOOTH: no smooth rule stored');
        const lineEnd = ent(doc, ids[4]).p2;
        const arc = ent(doc, ids[5]);
        const arcEnds = [arc.startAngle, arc.endAngle].map((a) => ({ x: arc.center.x + arc.radius * Math.cos(a), y: arc.center.y + arc.radius * Math.sin(a) }));
        const lineStart = ent(doc, ids[4]).p1;
        const joined = arcEnds.some((q) => [lineEnd, lineStart].some((p) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-3));
        assert(joined, `GCSMOOTH: line and arc not joined (line ${JSON.stringify([lineStart, lineEnd])}, arc ends ${JSON.stringify(arcEnds)})`);
        // Symmetric about a picked axis line
        doc = await pick('GCSYMMETRIC', [[80, 125], [124, 127], [100, 120]]);
        const s1 = ent(doc, ids[7]);
        const s2 = ent(doc, ids[8]);
        assert(near(s1.center.x + s2.center.x, 200, 1e-3) && near(s1.center.y, s2.center.y, 1e-3), `GCSYMMETRIC (axis): ${JSON.stringify([s1.center, s2.center])}`);
        // Midpoint axis via Enter instead of picking an axis
        await ribbon('GCSYMMETRIC');
        await clickWorld(160, 114);
        await clickWorld(210, 118);
        await submitCli(page, '');
        await waitRaf(page);
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(cons(doc).filter((c) => c.kind === 'symmetric').length === 2, 'GCSYMMETRIC with Enter (midpoint axis) stored no rule');
        return 'Tangent line+circle (line untouched), circle+circle, smooth join, symmetric with axis and with Enter';
      });

      // ── 9. Dimensions: vertical, diameter, radius, angle; bracket in both orders ─────────
      await recordStep('dy / Ø / R / ∠ dimensions and the 45° bracket solve without "unstable geometry"', 'Parametric > Vert, Diam, Radius, Angle', 'Verb-First pick + typed value', async () => {
        const ids = await sketch([line('0,0', '0,50'), circle('60,25', 8), circle('110,25', 6), line('-150,30', '-150,100'), line('-150,100', '-70,100'), line('-70,100', '-150,30')], ['-180,-20', '160,130']);
        let doc = await pick('DCVERT', [[0, 25]], '70');
        assert(near(Math.abs(ent(doc, ids[0]).p2.y - ent(doc, ids[0]).p1.y), 70), 'DCVERT 70 not applied');
        assert(near(ent(doc, ids[0]).p1.y, 0, 1e-4), 'DCVERT moved the reference end');
        doc = await pick('DCDIAMETER', [[68, 25]], '20');
        assert(near(ent(doc, ids[1]).radius, 10), 'DCDIAMETER 20 not applied');
        assert(near(ent(doc, ids[1]).center.x, 60, 1e-4), 'DCDIAMETER moved the centre');
        doc = await pick('DCRADIUS', [[116, 25]], '9');
        assert(near(ent(doc, ids[2]).radius, 9), 'DCRADIUS 9 not applied');
        await submitCli(page, 'SELECTALL');
        await escapeAll();
        // Bracket: Auto Constrain, angle 45 between shelf and brace, then shelf 100.
        await page.locator('[data-testid="cad-viewport"]').hover();
        await clickWorld(-150, 60);
        await page.keyboard.down('Shift');
        await clickWorld(-110, 100);
        await clickWorld(-110, 65);
        await page.keyboard.up('Shift');
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        await ribbon('DCANGLE');
        await clickWorld(-170, 115);
        await visibleLog(danishReview ? /DCANGLE:.*Klik.*Vinkel/i : /DCANGLE:.*Click.*Angle/i);
        await escapeAll();
        doc = await pick('DCANGLE', [[-110, 100], [-110, 65]], '45');
        assert(cons(doc).some((c) => c.kind === 'angle' && c.expression === '45'), 'The bracket has no driving 45-degree angle');
        let log = (await summary()).lastLogs.join(' ');
        assert(!/unstable|ustabil/i.test(log), `Angle 45 → unstable: ${log}`);
        doc = await pick('DCDISTANCE', [[-120, 100]], '100');
        log = (await summary()).lastLogs.join(' ');
        assert(!/unstable|ustabil|con_/i.test(log), `Shelf 100 after angle → error: ${log}`);
        const shelf = ent(doc, ids[4]);
        const brace = ent(doc, ids[5]);
        assert(near(len(shelf), 100), `Shelf should be 100, got ${len(shelf)}`);
        assert(near(angleBetween(shelf, brace), 45, 1e-2), `Brace angle should be 45, got ${angleBetween(shelf, brace)}`);
        const labels = cons(doc).filter((c) => c.category === 'dimensional').map((c) => c.kind);
        assert(['verticalDist', 'diameter', 'radius', 'angle', 'distance'].every((k) => labels.includes(k)), `Missing stored dimensions: ${labels}`);
        return `dy 70, Ø20, R9, ∠45 + shelf 100 (${dirAngle(brace).toFixed(1)}° brace), no "unstable"`;
      });

      // ── 10. Builder panel verb-first escape hatch + DIMCONSTRAINT naming a variable ────────
      await recordStep('Builder without selection offers "Pick on canvas"; DIMCONSTRAINT Diameter with a name creates a variable', 'Parametric > Geom Constraint… / Dim Constraint…', 'Escape hatch + Noun-First', async () => {
        const ids = await sketch([line('0,0', '100,10'), circle('60,60', 10)]);
        await ribbon('GEOMCONSTRAINT');
        await page.locator('[data-testid="constraint-kind-horizontal"]').click();
        const primary = page.locator('[data-testid="constraint-primary-btn"]');
        assert(await primary.isEnabled(), 'Builder primary button disabled with 0 selection (dead end)');
        const helpText = await page.getByTestId('constraint-kind-help').innerText();
        assert(/(?:Needs 1 object|Kræver 1 objekt)\./.test(helpText), `Builder has an unclear one-object requirement: ${helpText}`);
        await capture('GEOMCONSTRAINT-panel');
        await primary.click();
        await waitRaf(page);
        const s = await summary();
        assert(s.openModal === null || s.openModal === 'constraints', 'Builder did not hand over to canvas picking');
        assert(s.activeCommand !== null, 'Builder "Pick on canvas" did not start a canvas pick');
        await clickWorld(50, 5);
        await waitRaf(page);
        await escapeAll();
        let doc = await getActiveDoc(page);
        const l0 = ent(doc, ids[0]);
        assert(near(l0.p1.y, l0.p2.y), `Builder pick-on-canvas did not apply Horizontal: ${JSON.stringify(l0)}`);
        await visibleBadge(cons(doc).filter((c) => c.kind === 'horizontal').map((c) => c.id));
        await recordVisible('GEOMCONSTRAINT');
        // Noun-first: select the circle, Dim Constraint…, Diameter, named variable.
        await clickWorld(70, 60);
        assert((await summary()).selectionIds.includes(ids[1]), 'Circle not selected by click');
        await ribbon('DIMCONSTRAINT');
        await page.locator('[data-testid="constraint-kind-diameter"]').click();
        await page.locator('[data-testid="constraint-value-input"]').fill('24');
        await page.locator('[data-testid="constraint-param-name-input"]').fill('hul');
        await capture('DIMCONSTRAINT-panel');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(ent(doc, ids[1]).radius, 12), `Diameter 24 not applied: r=${ent(doc, ids[1]).radius}`);
        assert((doc.parameters ?? []).some((p) => p.name === 'hul' && near(Number(p.value ?? p.expression), 24)), 'Named variable "hul" missing in Parameters');
        await visibleBadge(cons(doc).filter((c) => c.kind === 'diameter').map((c) => c.id));
        await recordVisible('DIMCONSTRAINT');
        await ribbon('PARAMETERS');
        assert(await page.locator('[data-testid="param-var-expr-hul"]').count() === 1, 'Variable "hul" not listed in the Parameters panel');
        await escapeAll();
        return 'Builder 0-selection → canvas pick → Horizontal; Ø24 named "hul" listed in Parameters';
      });

      // ── 11. Live Constr (CONSTRAINTINFER) ──────────────────────────────────────────────────
      await recordStep('Live Constr adds Horizontal (and a length) while drawing a nearly level line', 'Parametric > Live Constr → LINE', 'Toggle + draw', async () => {
        await sketch([]);
        const wasOn = async () => (await getActiveDoc(page)).settings?.inferConstraints === true;
        await clickRibbonTab(page, parametricTab);
        const autoDim = page.locator('.cad-ribbon-strip button[aria-pressed]').filter({ hasText: /^(Auto-Dim|Auto-mål)$/ });
        const autoConstrain = page.locator('.cad-ribbon-strip [data-ribbon-cmd="AUTOCONSTRAINT"]');
        assert(await autoDim.evaluate((button) => !button.closest('.ribbon-group').querySelector('[data-ribbon-cmd="AUTOCONSTRAINT"]')),
          'Auto-Dim and Auto Constrain share a Ribbon group');
        assert(await autoConstrain.isVisible(), 'Auto Constrain is missing');
        if (await autoDim.getAttribute('aria-pressed') === 'false') await autoDim.click();
        await ribbon('CONSTRAINTINFER');
        if (!(await wasOn())) await ribbon('CONSTRAINTINFER');
        assert(await wasOn(), 'Live Constr did not switch on');
        // Keep the pointer over the direction of travel while entering the exact length.
        await submitCli(page, 'LINE');
        await clickWorld(0, 0);
        const pointer = await worldToPagePoint(page, 100, 0.6);
        await page.mouse.move(pointer.x, pointer.y);
        await waitRaf(page);
        const cli = page.locator('.cli-input');
        await cli.fill('50');
        await cli.press('Enter');
        await submitCli(page, '');
        await escapeAll();
        const doc = await getActiveDoc(page);
        const drawn = doc.entities.find((e) => e.type === 'line');
        assert(drawn && near(drawn.p1.y, drawn.p2.y, 1e-6) && near(drawn.p2.x - drawn.p1.x, 50),
          `Live Constr did not draw 50 to the right: ${JSON.stringify(drawn)}`);
        assert(cons(doc).some((c) => c.kind === 'horizontal'), `Live Constr did not infer Horizontal: ${cons(doc).map((c) => c.kind)}`);
        assert(cons(doc).some((c) => c.kind === 'distance' && Number(c.expression ?? c.targetValue) === 50), 'Auto-Dim did not infer a 50-unit length');
        await visibleBadge(cons(doc).filter((c) => c.kind === 'horizontal').map((c) => c.id));
        await visibleBadge(cons(doc).filter((c) => c.kind === 'distance').map((c) => c.id));
        await recordVisible('CONSTRAINTINFER');
        await submitCli(page, 'LINE');
        await clickWorld(0, 30);
        await page.keyboard.down('Control');
        try { await clickWorld(100, 30.6); } finally { await page.keyboard.up('Control'); }
        await submitCli(page, '');
        await escapeAll();
        const next = await getActiveDoc(page);
        assert(next.entities.length === 2 && cons(next).length === cons(doc).length, 'Ctrl did not suppress the inferred constraint on the second line');
        await page.keyboard.press('F6');
        await waitRaf(page);
        assert(!(await wasOn()), 'F6 did not switch Live Constr off');
        return `Inferred: ${cons(doc).map((c) => c.kind).join(', ')}`;
      });

      // ── 12. DELCONSTRAINT: one object only, nothing without selection, ALL needs Yes, Undo ─
      await recordStep('Delete Constraints removes only the picked object\'s rules; nothing without selection; Ctrl+Z', 'Parametric > Delete Constr', 'Verb-First + Noun-First + Confirm + Undo', async () => {
        rect = await sketch([line('0,0', '120,0'), line('120,0', '120,60'), line('120,60', '0,60'), line('0,60', '0,0')]);
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        let doc = await getActiveDoc(page);
        const n = cons(doc).length;
        // Noun-first: one line selected
        await clickWorld(60, 0);
        const sel1 = (await summary()).selectionIds;
        await ribbon('DELCONSTRAINT');
        await waitCommand('DELCONSTRAINT');
        // The edge carries several rules: the command asks first; NO keeps them all.
        await submitCli(page, 'CANCEL');
        await escapeAll();
        assert(cons(await getActiveDoc(page)).length === n, 'Noun-first DELCONSTRAINT deleted several rules without asking');
        await clickWorld(60, 0);
        await ribbon('DELCONSTRAINT');
        await waitCommand('DELCONSTRAINT');
        await submitCli(page, 'YES');
        const afterDel = await summary();
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(cons(doc).length < n && cons(doc).length > 0 && !cons(doc).some((c) => c.entityIds.includes(rect[0])), `Noun-first delete: ${n} → ${cons(doc).length} (sel ${sel1}, cmd ${JSON.stringify(afterDel.activeCommand)}, ${afterDel.lastLogs.slice(-2).join(' / ')})`);
        await undo();
        doc = await getActiveDoc(page);
        assert(cons(doc).length === n, 'Ctrl+Z did not restore the deleted rules');
        // Verb-first: nothing selected → asks, Enter deletes nothing; ALL then NO deletes nothing
        await escapeAll();
        await ribbon('DELCONSTRAINT');
        await waitCommand('DELCONSTRAINT');
        await submitCli(page, '');
        await escapeAll();
        assert(cons(await getActiveDoc(page)).length === n, 'DELCONSTRAINT without selection deleted rules');
        await ribbon('DELCONSTRAINT');
        await submitCli(page, 'ALL');
        await submitCli(page, 'NO');
        await escapeAll();
        assert(cons(await getActiveDoc(page)).length === n, 'ALL + NO deleted rules');
        await ribbon('DELCONSTRAINT');
        await submitCli(page, 'ALL');
        const beforeDelete = await scenePixels();
        await submitCli(page, 'YES');
        await escapeAll();
        assert(cons(await getActiveDoc(page)).length === 0, 'ALL + YES did not delete');
        await visibleLog(/DELCONSTRAINT: (?:Deleted all \d+ constraints|Slettede alle \d+ bindinger)/i);
        assert(await scenePixels() !== beforeDelete, 'Deleting all rules left the same drawing badges visible');
        await recordVisible('DELCONSTRAINT');
        await undo();
        assert(cons(await getActiveDoc(page)).length === n, 'One Ctrl+Z did not restore ALL');
        return `Noun-first asked, then removed only the bottom edge's rules, verb-first asked, ALL needs Yes, Undo restores ${n}`;
      });

      // ── 13. Council round 2: "+N" never selects geometry; Builder Ø on a picked hole keeps Ø8; conflict fix chip ─
      await recordStep('"+N" opens the hidden rules without touching the selection; verb-first Builder Ø keeps the hole; conflict one-click fix', 'Canvas "+N" pill / Dim Constraint… / CLI chip', 'Mouse-first + Delete safety', async () => {
        const ids = await sketch([line('0,0', '120,0'), line('0,40', '120,40'), circle('60,90', 4)], ['-40,-40', '200,130']);
        // Five rules on the lower line's midpoint → 4 badges + a "+1" pill.
        let doc = await pick('DCDISTANCE', [[60, 0]], '120');
        doc = await pick('GCHORIZONTAL', [[60, 0]]);
        doc = await pick('GCPARALLEL', [[60, 0], [60, 40]]);
        doc = await pick('GCEQUAL', [[60, 0], [60, 40]]);
        doc = await pick('GCFIX', [[60, 0]]);
        const nRules = cons(doc).length;
        assert(nRules >= 5, `Expected ≥5 rules, got ${nRules}`);
        await waitRaf(page);
        const badges = await constraintBadges();
        const pill = badges.find((b) => b.overflowCount);
        assert(pill, `No "+N" pill among ${badges.length} badges: ${badges.map((b) => b.text).join(' ')}`);
        const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const selBefore = (await summary()).selectionIds;
        await page.mouse.click(vp.x + pill.x + pill.w / 2, vp.y + pill.y + pill.h / 2);
        await waitRaf(page);
        let st = await summary();
        assert(st.openModal === 'parameters', '"+N" did not open the Parameters panel');
        assert(JSON.stringify(st.selectionIds) === JSON.stringify(selBefore), `"+N" changed the drawing selection: ${st.selectionIds}`);
        const rows = await page.locator('[data-testid="param-constraint-row"]').count();
        assert(rows === pill.overflowCount, `Filtered panel should list the ${pill.overflowCount} hidden rule(s), lists ${rows}`);
        // Picking a hidden rule in that list rings the "+N" pill that holds it.
        const pillClip = { x: vp.x + pill.x - 4, y: vp.y + pill.y - 4, width: pill.w + 8, height: pill.h + 8 };
        const pillBefore = await page.screenshot({ clip: pillClip });
        await page.locator('[data-testid="param-constraint-row"]').last().click();
        await waitRaf(page);
        assert(!pillBefore.equals(await page.screenshot({ clip: pillClip })), 'A hidden rule picked from the "+N" list does not mark its pill');
        await page.locator('.modal-docked .modal-header h3').first().click();
        await escapeAll();
        // Right-click on "+N" opens the same list — it never selects one of the hidden rules.
        await page.mouse.click(vp.x + pill.x + pill.w / 2, vp.y + pill.y + pill.h / 2, { button: 'right' });
        await waitRaf(page);
        st = await summary();
        assert(st.openModal === 'parameters', 'Right-click on "+N" did not open the hidden-rule list');
        assert(JSON.stringify(st.selectionIds) === JSON.stringify(selBefore), `Right-click on "+N" changed the selection: ${st.selectionIds}`);
        assert(await page.locator('[data-testid="param-constraint-row"]').count() === pill.overflowCount, 'Right-click "+N" list has the wrong rule count');
        await page.locator('.modal-docked .modal-header h3').first().click();
        await escapeAll();
        // A click just inside the corner of a visible badge picks exactly that badge — a dense neighbour never steals it.
        let edgeChecked = 0;
        for (const b of badges.filter((x) => !x.overflowCount)) {
          const before = cons(await getActiveDoc(page));
          const c0 = before.find((c) => c.id === b.constraintId);
          if (!c0 || c0.category === 'dimensional') continue; // a dimension badge opens its value field instead
          for (const [px, py] of [[b.x + 1, b.y + 1], [b.x + b.w - 1, b.y + b.h - 1]]) {
            await page.mouse.click(vp.x + px, vp.y + py);
            await waitRaf(page);
            await page.locator('[data-testid="cad-viewport"]').hover();
            await page.keyboard.press('Delete');
            await waitRaf(page);
            const after = cons(await getActiveDoc(page));
            assert(after.length === before.length - 1 && !after.some((c) => c.id === b.constraintId), `Click at the edge of "${b.text}" did not pick that badge`);
            await undo();
            await waitRaf(page);
            edgeChecked++;
          }
        }
        assert(edgeChecked >= 2, `No geometric badge edge was checked (${badges.map((b) => b.text).join(' ')})`);
        await escapeAll();
        // Badges switched off: picking a rule in the Parameters list (Delete would act on it) still marks its objects.
        await clickRibbonTab(page, parametricTab);
        const badgeToggle = page.locator('.cad-ribbon-strip button[aria-pressed]', { hasText: /^(Badges|Symboler)$/ }).first();
        await badgeToggle.click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).settings.showConstraints === false, 'Badges toggle did not hide the symbols');
        await ribbon('PARAMETERS');
        const a0 = await worldToPagePoint(page, 10, 0);
        const a1 = await worldToPagePoint(page, 110, 0);
        const clip = { x: Math.min(a0.x, a1.x), y: a0.y - 6, width: Math.abs(a1.x - a0.x), height: 12 };
        const shotBefore = await page.screenshot({ clip });
        const lowerRow = page.locator('[data-testid="param-constraint-row"]', { hasText: /Horizontal|Vandret/ }).first();
        assert((await lowerRow.count()) === 1, 'No horizontal rule listed for the lower line');
        await lowerRow.click();
        await waitRaf(page);
        const shotAfter = await page.screenshot({ clip });
        assert(!shotBefore.equals(shotAfter), 'With badges off, a rule picked in the list is not marked on the canvas');
        await page.locator('.modal-docked .modal-header h3').first().click();
        await escapeAll();
        await clickRibbonTab(page, parametricTab);
        await badgeToggle.click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).settings.showConstraints !== false, 'Badges toggle did not show the symbols again');
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Delete');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.entities.length === 3, 'Delete after "+N" erased geometry!');

        // Builder Ø with nothing selected: pick the Ø8 hole on the canvas, value untouched → stays Ø8.
        await escapeAll();
        await ribbon('DIMCONSTRAINT');
        await page.locator('[data-testid="constraint-kind-diameter"]').click();
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        await clickWorld(64, 90);
        await waitRaf(page);
        st = await summary();
        if (st.activeCommand?.name === 'CONSTRAIN_PICK') await submitCli(page, 'APPLY');
        await escapeAll();
        doc = await getActiveDoc(page);
        const hole = ent(doc, ids[2]);
        assert(near(hole.radius, 4, 1e-6), `Verb-first Builder Ø changed the hole: r=${hole.radius}`);
        assert(cons(doc).some((c) => c.kind === 'diameter' && Number(c.expression) === 8), 'Ø8 lock not stored');

        // Conflict: the upper line is Equal to the fixed 120 line → 90 is impossible; the command line offers a
        // one-click fix (remove the blocking rule) that works.
        await ribbon('DCDISTANCE');
        await clickWorld(30, 40);
        await submitCli(page, '90');
        await waitRaf(page);
        st = await summary();
        assert(st.activeCommand?.name === 'CONSTRAINT_RESOLVE', `No one-click fix offered: ${JSON.stringify(st.activeCommand)} ${st.lastLogs.slice(-2).join(' / ')}`);
        await submitCli(page, 'REMOVE');
        await escapeAll();
        doc = await getActiveDoc(page);
        const up = ent(doc, ids[1]);
        assert(near(len(up), 90, 1e-3), `Remove & apply did not give 90: ${len(up)}`);
        assert(near(len(ent(doc, ids[0])), 120, 1e-6), 'Remove & apply changed the fixed line');
        await undo();
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[1])), 120, 1e-3), 'One Ctrl+Z did not revert Remove & apply');
        return `"+${pill.overflowCount}" lists the hidden rules, selection + geometry kept; Ø8 kept; conflict fixed in one click, Undo reverts`;
      });

      // ── 14. Council round 3: blank Builder value + Enter keeps the size; a badge remedy beside an independent sketch ─
      await recordStep('Builder Length with a blank value + Enter keeps the line; badge conflict fix leaves an independent sketch alone', 'Dim Constraint… → Pick → Enter; canvas badge → value → Remove & apply', 'Verb-First + Canvas badge + Undo', async () => {
        const ids = await sketch([line('0,0', '120,0'), circle('60,60', 4), line('150,0', '165,0')], ['-20,-30', '200,110']);
        // Verb-first Builder, Length (default kind), value left empty → pick the line → Enter.
        await ribbon('DIMCONSTRAINT');
        const valueBox = page.locator('[data-testid="constraint-value-input"]');
        assert((await valueBox.inputValue()) === '', `Value box should start empty (= current size), shows "${await valueBox.inputValue()}"`);
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        await clickWorld(60, 0);
        await waitRaf(page);
        if ((await summary()).activeCommand?.name === 'CONSTRAIN_PICK') await submitCli(page, '');
        await escapeAll();
        let doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[0])), 120, 1e-6), `Blank value + Enter resized the line: ${len(ent(doc, ids[0]))}`);
        assert(cons(doc).some((c) => c.kind === 'distance' && Number(c.expression) === 120), `Length 120 not stored: ${JSON.stringify(cons(doc))}`);

        // Fixed Ø8 hole + an independent, fixed 15 mm line with its own length rule.
        doc = await pick('DCDIAMETER', [[64, 60]], '8');
        doc = await pick('GCFIX', [[64, 60]]);
        doc = await pick('DCDISTANCE', [[157.5, 0]], '15');
        doc = await pick('GCFIX', [[157.5, 0]]);
        const dia = cons(doc).find((c) => c.kind === 'diameter');
        assert(dia, 'No diameter rule');
        await waitRaf(page);
        const badge = (await constraintBadges()).find((b) => b.constraintId === dia.id);
        assert(badge, 'No Ø badge on the canvas');
        const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.click(vp.x + badge.x + badge.w / 2, vp.y + badge.y + badge.h / 2);
        await waitRaf(page);
        const input = page.locator('[data-testid="constraint-inline-popover"] input');
        await input.waitFor({ state: 'visible', timeout: 4000 });
        await input.fill('16');
        await input.press('Enter');
        await waitRaf(page);
        const st = await summary();
        assert(st.activeCommand?.name === 'CONSTRAINT_RESOLVE', `Ø16 on a fixed hole offered no one-click fix: ${JSON.stringify(st.activeCommand)} ${st.lastLogs.slice(-2).join(' / ')}`);
        // The offer waits on the command line (the CLI chip) — accept it there.
        await submitCli(page, 'REMOVE');
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(ent(doc, ids[1]).radius, 8, 1e-4), `Remove & apply did not give Ø16: r=${ent(doc, ids[1]).radius}`);
        assert(near(len(ent(doc, ids[2])), 15, 1e-6), `The independent line changed: ${len(ent(doc, ids[2]))}`);
        assert(near(len(ent(doc, ids[0])), 120, 1e-6), 'The 120 line changed');
        await undo();
        doc = await getActiveDoc(page);
        assert(near(ent(doc, ids[1]).radius, 4, 1e-6), 'One Ctrl+Z did not revert the badge fix');
        return 'Blank Builder value + Enter kept 120; Ø8→Ø16 on a fixed hole fixed in one click, independent 15 line untouched, Undo reverts';
      });

      // ── 15. Council round 4: panel saves keep the scoped solve; Builder conflict fix follows the selection ─────
      await recordStep('Builder/Parameters never re-solve an independent sketch with an old unmet rule; a Builder fix is dropped when the selection changes', 'Dim Constraint… / Parameters panel / canvas click', 'Noun-first + docked panels + reopen .f2d', async () => {
        const ids = await sketch([line('0,0', '120,0'), line('150,0', '165,0')], ['-20,-40', '200,60']);
        let doc = await pick('DCDISTANCE', [[157.5, 0]], '15');
        // A drawing saved elsewhere with an old, unmet rule on the separate line B (25 while it measures 15).
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        const old = (project.document.constraints ?? []).find((c) => c.kind === 'distance' && c.entityIds.includes(ids[1]));
        assert(old, 'B has no length rule to age');
        old.expression = '25';
        old.targetValue = 25;
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'old-rule.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(
          (bId) => {
            const d = window.__DESK2D_TEST__.getStateSummary();
            return d.entityCount === 2;
          },
          ids[1],
          { timeout: 8000 },
        );
        await escapeAll();
        doc = await getActiveDoc(page);
        const lenB = () => len(ent(doc, ids[1]));
        assert(cons(doc).some((c) => c.kind === 'distance' && Number(c.targetValue) === 25), 'Reopened drawing lost the old 25 rule');
        assert(near(lenB(), 15, 1e-6), `Reopening already solved B: ${lenB()}`);
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-20,-40');
        await submitCli(page, '200,60');
        await escapeAll();

        // Builder (noun-first): A = 100 saved as a new variable "aLen" → only A changes.
        await clickWorld(60, 0);
        await ribbon('DIMCONSTRAINT');
        await page.locator('[data-testid="constraint-value-input"]').fill('100');
        await page.locator('[data-testid="constraint-param-name-input"]').fill('aLen');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[0])), 100, 1e-4), `Builder did not set A = 100: ${len(ent(doc, ids[0]))}`);
        assert(near(lenB(), 15, 1e-6), `Builder save re-solved the independent line B: ${lenB()}`);

        // Parameters: change aLen to 90 inline, then delete it → A keeps 90, B stays 15 throughout.
        await ribbon('PARAMETERS');
        const cell = page.locator('[data-testid="param-var-expr-aLen"]');
        await cell.fill('90');
        await cell.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[0])), 90, 1e-4), `Variable edit did not move A to 90: ${len(ent(doc, ids[0]))}`);
        assert(near(lenB(), 15, 1e-6), `Variable edit re-solved B: ${lenB()}`);
        // Wave 1A: deleting a referenced variable opens the themed in-app ConfirmDialog (no native browser confirm)
        await page.locator('[data-testid="param-var-delete-aLen"]').click();
        await page.locator('[data-testid="confirm-dialog-confirm"]').waitFor({ state: 'visible', timeout: 3000 });
        await page.locator('[data-testid="confirm-dialog-confirm"]').click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(!(doc.parameters ?? []).some((p) => p.name === 'aLen'), 'Variable aLen not deleted');
        assert(near(len(ent(doc, ids[0])), 90, 1e-4), `Deleting aLen changed A: ${len(ent(doc, ids[0]))}`);
        assert(near(lenB(), 15, 1e-6), `Deleting aLen re-solved B: ${lenB()}`);
        await escapeAll();

        // Verb-first Builder (nothing selected): A = 80 saved as a new variable "bLen", picked on the canvas → only A.
        await escapeAll();
        assert((await summary()).selectionIds.length === 0, 'Selection not empty before the verb-first Builder run');
        await ribbon('DIMCONSTRAINT');
        await page.locator('[data-testid="constraint-value-input"]').fill('80');
        await page.locator('[data-testid="constraint-param-name-input"]').fill('bLen');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        await clickWorld(45, 0);
        await waitRaf(page);
        if ((await summary()).activeCommand?.name === 'CONSTRAIN_PICK') await submitCli(page, '');
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[0])), 80, 1e-4), `Verb-first Builder did not set A = 80: ${len(ent(doc, ids[0]))}`);
        assert((doc.parameters ?? []).some((p) => p.name === 'bLen'), 'Variable bLen not created');
        assert(near(lenB(), 15, 1e-6), `Verb-first Builder save re-solved B: ${lenB()}`);

        // Builder conflict on the fixed line A, then select B: the "Remove … & apply" fix must disappear.
        doc = await pick('GCFIX', [[45, 0]]);
        await clickWorld(45, 0);
        await ribbon('DIMCONSTRAINT');
        await page.locator('[data-testid="constraint-value-input"]').fill('50');
        await page.locator('[data-testid="constraint-primary-btn"]').click();
        await waitRaf(page);
        const fixBtn = page.locator('[data-testid="constraint-remove-conflict-btn"]');
        assert((await fixBtn.count()) === 1, `No one-click fix for 50 on the fixed line: ${(await summary()).lastLogs.slice(-1)}`);
        await clickWorld(157.5, 0);
        await waitRaf(page);
        assert((await fixBtn.count()) === 0, 'The Builder still offers a fix computed for the previous selection');
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(cons(doc).some((c) => c.kind === 'fix' && c.entityIds.includes(ids[0])), "A lost its Fix");
        assert(near(lenB(), 15, 1e-6), `B changed: ${lenB()}`);

        // Parameters "new variable" box: bLen = 70 is blocked by A's Fix → a fix is offered; Escape withdraws it
        // (panel stays open), nothing changes. A rule is marked on the canvas meanwhile: Escape in the panel field
        // still belongs to the panel (the canvas must not swallow the second Escape).
        const fixId = cons(await getActiveDoc(page)).find((c) => c.kind === 'fix' && c.entityIds.includes(ids[0]))?.id;
        const fixBadge = (await constraintBadges()).find((b) => b.constraintId === fixId && !b.overflowCount);
        assert(fixBadge, 'No badge for the Fix on line A');
        const vpBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.click(vpBox.x + fixBadge.x + fixBadge.w / 2, vpBox.y + fixBadge.y + fixBadge.h / 2);
        await waitRaf(page);
        await ribbon('PARAMETERS');
        await page.locator('[data-testid="param-new-name"]').fill('bLen');
        const newExpr = page.locator('[data-testid="param-new-expr"]');
        await newExpr.fill('70');
        await newExpr.press('Enter');
        await waitRaf(page);
        const paramFix = page.locator('[data-testid="param-remove-conflict-btn"]');
        assert((await paramFix.count()) === 1, 'Parameters offered no fix for bLen = 70 on the fixed line');
        await newExpr.press('Escape');
        await waitRaf(page);
        assert((await paramFix.count()) === 0, 'Escape in the new-variable box did not withdraw the fix offer');
        assert((await summary()).openModal === 'parameters', 'The first Escape should only withdraw the offer, not close the panel');
        await newExpr.press('Escape');
        await waitRaf(page);
        assert((await summary()).openModal !== 'parameters', 'The second Escape should close the Parameters panel');
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, ids[0])), 80, 1e-4), `Withdrawn offer still changed A: ${len(ent(doc, ids[0]))}`);
        return 'Old unmet rule on B left alone by Builder save, variable edit and delete; Builder and Parameters fixes withdrawn on selection change / Escape';
      });

      await recordStep('Reverse keeps the pinned end; inch conversion and file reopening preserve the intended data', 'Fix → Reverse → Parameters → Switch Units → Save .f2d / Export DXF', 'Canvas + file round-trip', async () => {
        const [id] = await sketch([line('0,0', '101.6,0')]);
        let doc = await pick('GCFIX', [[0, 0]]);
        assert(cons(doc).some((c) => c.kind === 'fix' && c.pointIndices?.[0] === 0), 'Fix did not pin the start point');
        await clickWorld(50, 0);
        await submitCli(page, 'REVERSE');
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(ent(doc, id).p1.x, 101.6) && near(ent(doc, id).p2.x, 0), 'REVERSE did not reverse the line');
        assert(cons(doc).some((c) => c.kind === 'fix' && c.pointIndices?.[0] === 1 && c.anchorPoints?.[0]?.x === 0), 'REVERSE moved the pin to the other physical end');

        await ribbon('PARAMETERS');
        await page.getByTestId('param-new-name').fill('bredde');
        await page.getByTestId('param-new-expr').fill('101.6');
        await page.getByTestId('param-set-btn').click();
        await escapeAll();
        await pick('DCDISTANCE', [[50, 0]], 'bredde');
        await submitCli(page, 'UNITSWITCH');
        await submitCli(page, 'in');
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(doc.settings.units === 'in' && near(len(ent(doc, id)), 4), '101.6 mm did not become 4 in');
        await ribbon('PARAMETERS');
        const cell = page.getByTestId('param-var-expr-bredde');
        await cell.fill('5');
        await cell.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(near(len(ent(doc, id)), 5) && near(ent(doc, id).p2.x, 0), 'Variable in inches failed to resize from the pinned point');
        await escapeAll();

        const reopenDownload = async (label, mimeType, expectedConstraints) => {
          await clickRibbonTab(page, 'Output');
          const downloaded = page.waitForEvent('download');
          await page.locator('.cad-ribbon-strip').getByRole('button', { name: label, exact: true }).click();
          if (mimeType === 'application/dxf') {
            // A DXF loses the rules and variables: Desk2D asks once per drawing (4dace0c6a). Keep the plain DXF.
            const question = page.getByTestId('confirm-dialog');
            await question.waitFor({ state: 'visible', timeout: 4000 });
            assert(/2 constraints and 1 variable|2 bindinger og 1 variabel/i.test(await question.innerText()), 'The DXF question must name what is lost');
            await page.getByTestId('confirm-dialog-secondary').click();
          }
          const download = await downloaded;
          if (mimeType === 'application/dxf') await visibleLog(/(?:DXF contains the solved geometry.*constraints and variables|DXF indeholder den beregnede geometri.*bindinger og variabler).*\.f2d/i);
          const buffer = await readFile(await download.path());
          await ctx.startBlankViaRibbon(page);
          await page.getByTestId('file-open-input').setInputFiles({ name: download.suggestedFilename(), mimeType, buffer });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 });
          const reopened = await getActiveDoc(page);
          assert(reopened.settings.units === 'in' && near(len(reopened.entities[0]), 5), `${label}: reopened drawing lost the inch geometry`);
          assert(cons(reopened).length === expectedConstraints, `${label}: reopened drawing has unexpected rules`);
          return reopened;
        };
        const native = await reopenDownload(danishReview ? 'Gem .f2d' : 'Save .f2d', 'application/json', 2);
        assert(native.parameters?.some((p) => p.name === 'bredde' && Number(p.expression) === 5), '.f2d lost bredde');
        assert(cons(native).some((c) => c.expression === 'bredde'), '.f2d lost the dimension formula');
        const dxf = await reopenDownload(danishReview ? 'Eksportér DXF' : 'Export DXF', 'application/dxf', 0);
        assert(!dxf.parameters?.length, 'DXF imported native variables that were not in the file');
        return 'Fixed end survived REVERSE and 101.6 mm → 4 in; changed to 5 in; .f2d has formula and rules; DXF has 5 in geometry and a loss notice';
      });

      await recordStep('Reverse a driving edge of a pinned plate without moving the pin or the joined corners', 'Auto-bind → point Fix → dimensions → Reverse', 'Canvas + Undo', async () => {
        const ids = await sketch([line('0,0', '120,0'), line('120,0', '120,60'), line('120,60', '0,60'), line('0,60', '0,0')]);
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        await pick('GCFIX', [[1, 0]]);
        await pick('DCDISTANCE', [[60, 0]], '120');
        await pick('DCDISTANCE', [[0, 30]], '60');
        // The attempted move can leave a solver-scale residual at the pin; it must not block a physical no-op.
        await clickWorld(60, 60);
        await submitCli(page, 'MOVE');
        await submitCli(page, '60,60');
        await submitCli(page, '60,85');
        await escapeAll();
        const before = await getActiveDoc(page);
        assert(near(ent(before, ids[2]).p1.y, 60), 'MOVE displaced the fully constrained top edge');
        const pin = cons(before).find((c) => c.kind === 'fix' && c.entityIds.includes(ids[0]));
        assert(pin?.pointIndices?.[0] === 0, 'The fixture did not pin the starting point of the bottom edge');
        await clickWorld(60, 0);
        await submitCli(page, 'REVERSE');
        await escapeAll();
        const after = await getActiveDoc(page);
        const edge = ent(before, ids[0]);
        assert(sameLine(ent(after, ids[0]), { p1: edge.p2, p2: edge.p1 }), 'REVERSE did not reverse the plate edge');
        assert(ids.slice(1).every((id) => sameLine(ent(after, id), ent(before, id))), 'REVERSE moved a joined edge');
        const remappedPin = cons(after).find((c) => c.id === pin.id);
        assert(remappedPin?.pointIndices?.[0] === 1 && JSON.stringify(remappedPin.anchorPoints) === JSON.stringify(pin.anchorPoints),
          'REVERSE lost the fixed physical endpoint');
        await capture('REVERSE-pinned-plate');
        await undo();
        const restored = await getActiveDoc(page);
        assert(sameLine(ent(restored, ids[0]), edge) && cons(restored).find((c) => c.id === pin.id)?.pointIndices?.[0] === 0,
          'One Ctrl+Z did not restore both edge order and the physical pin');
        return 'Endpoint order reversed, all geometry stayed in place, and one Ctrl+Z restored edge order and pin indices';
      });

      await recordStep('Reverse an older polyline without moving its four-unit segment or endpoint lock', 'Open .f2d → REVERSE or PEDIT → Reverse', 'Native file + Canvas + Undo', async () => {
        const [id] = await sketch([['PLINE', '0,0', '10,0', '14,0', '26,0', '']], ['-5,-10', '31,10']);
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        project.document.settings.showConstraints = true;
        project.document.constraints = [
          { id: 'legacy-length', kind: 'distance', category: 'dimensional', entityIds: [id], pointIndices: [1], targetValue: 4 },
          { id: 'locked-corner', kind: 'fix', category: 'geometric', entityIds: [id], pointIndices: [2], anchorPoints: [{ x: 14, y: 0 }] },
        ];
        await ctx.startBlankViaRibbon(page);
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'legacy-polyline-dimension.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 });
        await visibleBadge(['legacy-length']);
        for (const cmd of ['REVERSE', 'PEDIT']) {
          await escapeAll();
          if (cmd === 'REVERSE') {
            await clickWorld(20, 0);
            await submitCli(page, cmd);
          } else {
            await submitCli(page, cmd);
            await waitCommand('PEDIT');
            await clickWorld(20, 0);
            await page.locator('.cli-options').getByRole('button', { name: /^(Reverse|Vend retning)$/ }).click({ timeout: 4000 });
          }
          await escapeAll();
          const reversed = await getActiveDoc(page);
          const vertices = ent(reversed, id).vertices;
          const indices = cons(reversed).find((c) => c.id === 'legacy-length')?.pointIndices;
          const pin = cons(reversed).find((c) => c.id === 'locked-corner');
          assert(vertices.map((p) => p.x).join(',') === '26,14,10,0', `${cmd} moved the polyline geometry`);
          assert(indices?.join(',') === '2,1' && near(vertices[indices[1]].x - vertices[indices[0]].x, 4), `${cmd} changed the distance reference`);
          assert(pin?.pointIndices?.[0] === 1 && near(vertices[1].x, pin.anchorPoints[0].x), `${cmd} moved the fixed endpoint`);
          await visibleBadge(['legacy-length']);
          await capture(`${cmd}-legacy-polyline-segment`);
          await undo();
          const restored = await getActiveDoc(page);
          assert(ent(restored, id).vertices[0].x === 0 && cons(restored).find((c) => c.id === 'legacy-length')?.pointIndices?.join(',') === '1',
            `Undo after ${cmd} did not restore the old geometry and distance reference`);
        }
        return 'REVERSE and verb-first PEDIT preserved the four-unit segment and fixed vertex; Undo restored the original references';
      });

      await recordStep('An older distance from the last polyline vertex stays solved after Reverse and reopen', 'Open .f2d → PEDIT → Reverse → reopen → Re-solve all', 'Native file + Canvas + Parameters', async () => {
        const [id] = await sketch([['PLINE', '0,0', '10,0', '10,4', '26,4', '']], ['-5,-10', '31,14']);
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        project.document.settings.showConstraints = true;
        project.document.constraints = [
          { id: 'legacy-offset', kind: 'horizontalDist', category: 'dimensional', entityIds: [id], pointIndices: [3], targetValue: -16 },
          { id: 'locked-corner', kind: 'fix', category: 'geometric', entityIds: [id], pointIndices: [1], anchorPoints: [{ x: 10, y: 0 }] },
        ];
        const open = async (json, name) => {
          await ctx.startBlankViaRibbon(page);
          await page.getByTestId('file-open-input').setInputFiles({
            name, mimeType: 'application/json', buffer: Buffer.from(json),
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 });
        };
        await open(JSON.stringify(project), 'legacy-polyline-offset.f2d');
        await submitCli(page, 'PEDIT');
        await waitCommand('PEDIT');
        await clickWorld(20, 4);
        await page.locator('.cli-options').getByRole('button', { name: /^(Reverse|Vend retning)$/ }).click({ timeout: 4000 });
        await escapeAll();
        const saved = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
        await open(saved, 'legacy-polyline-offset-reversed.f2d');
        const reopened = await getActiveDoc(page);
        const vertices = ent(reopened, id).vertices.map(({ x, y }) => [x, y]);
        assert(JSON.stringify(vertices) === '[[26,4],[10,4],[10,0],[0,0]]', 'PEDIT moved the vertices of the legacy polyline');
        assert(cons(reopened).find((c) => c.id === 'legacy-offset')?.pointIndices?.join(',') === '0,2',
          'The reopened distance does not reference the same physical pair');
        assert(cons(reopened).find((c) => c.id === 'locked-corner')?.pointIndices?.join(',') === '2', 'The reopened Fix lost its endpoint');
        await ribbon('PARAMETERS');
        await page.getByRole('button', { name: /^(Re-solve all|Regn alt om)$/ }).click({ timeout: 4000 });
        await waitRaf(page);
        await visibleLog(/SOLVER:.*2\/2/);
        const solved = await getActiveDoc(page);
        assert(JSON.stringify(ent(solved, id).vertices.map(({ x, y }) => [x, y])) === JSON.stringify(vertices),
          'The first solve after reopening moved a vertex');
        await visibleBadge(['legacy-offset']);
        await capture('pedit-legacy-fallback-reopen-resolve');
        await escapeAll();
        return 'Legacy offset references the same two vertices after reversal and reopen; the first solve satisfies both rules without moving any vertex';
      });

      await recordStep('Signed offsets keep their physical direction when reversing a bound edge or arc', 'Horizontal distance → Reverse → edit or re-solve', 'Canvas + dimensions', async () => {
        const ids = await sketch([line('10,5', '0,5'), line('0,0', '10,0'), line('0,0', '0,5'), line('10,0', '10,5')], ['-5,-8', '18,14']);
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        await pick('GCFIX', [[0, 0]]);
        await pick('DCHORIZ', [[5, 5]], '-10');
        await clickWorld(5, 5);
        await submitCli(page, 'REVERSE');
        await escapeAll();
        const taller = await pick('DCDISTANCE', [[0, 2.5]], '8');
        assert(near(len(ent(taller, ids[2])), 8) && near(len(ent(taller, ids[3])), 8), 'A reversed signed width prevented the height from solving');
        assert(near(len(ent(taller, ids[0])), 10) && near(len(ent(taller, ids[1])), 10), 'Changing the height changed the signed width');
        assert(cons(taller).some((c) => c.kind === 'horizontalDist' && c.expression === '-10' && c.pointIndices?.join(',') === '1,0'),
          'Reverse did not preserve the ordered width reference');
        await capture('reverse-signed-width-then-height');

        const [arcId] = await sketch([['ARC', '10,0', '5,5', '0,0']], ['-5,-8', '18,14']);
        const dimensioned = await pick('DCHORIZ', [[5, 5]], '-10');
        const original = ent(dimensioned, arcId);
        assert(cons(dimensioned).some((c) => c.kind === 'horizontalDist' && c.expression === '-10'), 'The signed arc offset did not apply');
        await clickWorld(5, 5);
        await submitCli(page, 'REVERSE');
        await escapeAll();
        const turned = await getActiveDoc(page);
        const arc = ent(turned, arcId);
        assert(near(arc.startAngle, original.endAngle) && near(arc.endAngle, original.startAngle), 'The arc did not reverse its endpoints');
        assert(cons(turned).some((c) => c.kind === 'horizontalDist' && c.pointIndices?.join(',') === '1,0'), 'Reverse did not remap the signed arc offset');
        await ribbon('PARAMETERS');
        await page.getByRole('button', { name: /^(Re-solve all|Regn alt om)$/ }).click({ timeout: 4000 });
        await waitRaf(page);
        await visibleLog(/SOLVER:.*1\/1/);
        const resolved = ent(await getActiveDoc(page), arcId);
        assert(near(resolved.center.x, original.center.x) && near(resolved.center.y, original.center.y) &&
          near(resolved.radius, original.radius) && near(resolved.startAngle, arc.startAngle) && near(resolved.endAngle, arc.endAngle),
          'Re-solving moved the reversed arc');
        await capture('reverse-signed-arc-resolve');
        await escapeAll();
        return 'The signed width survived a new 8-unit height and the signed arc re-solved in place';
      });

      await recordStep('Editing a legacy signed distance keeps the same physical end before and after reversing', 'Open .f2d → Reverse → edit dimension badge', 'Native file + Canvas', async () => {
        const [id] = await sketch([line('10,0', '0,0')], ['-5,-8', '15,8']);
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        project.document.settings.showConstraints = true;
        project.document.constraints = [
          { id: 'legacy-width', kind: 'horizontalDist', category: 'dimensional', entityIds: [id], pointIndices: [1], targetValue: -10 },
        ];
        const buffer = Buffer.from(JSON.stringify(project));
        for (const turns of [0, 1, 2]) {
          await ctx.startBlankViaRibbon(page);
          await page.getByTestId('file-open-input').setInputFiles({
            name: `legacy-signed-width-${turns}.f2d`, mimeType: 'application/json', buffer,
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 });
          for (let i = 0; i < turns; i++) {
            await clickWorld(5, 0);
            await submitCli(page, 'REVERSE');
            await escapeAll();
          }
          await visibleBadge(['legacy-width']);
          const badge = (await constraintBadges()).find((b) => b.constraintId === 'legacy-width');
          const viewport = await page.locator('[data-testid="cad-viewport"]').boundingBox();
          await page.mouse.dblclick(viewport.x + badge.x + badge.w / 2, viewport.y + badge.y + badge.h / 2);
          const value = page.getByTestId('constraint-inline-popover').locator('input');
          await value.fill('-12');
          await value.press('Enter');
          await waitRaf(page);
          const resized = ent(await getActiveDoc(page), id);
          assert(near(Math.min(resized.p1.x, resized.p2.x), -2) && near(Math.max(resized.p1.x, resized.p2.x), 10),
            `Badge edit after ${turns} reversals moved the reference end`);
          await visibleBadge(['legacy-width']);
          await capture(`legacy-signed-width-edited-${turns}-reversals`);
          await escapeAll();
        }
        return 'Each fresh legacy drawing resized to x=-2…10; the original reference at x=10 stayed in place';
      });

      await recordStep('An ordinary length keeps its reference end when edited after reversing', 'Distance → save and reopen → REVERSE → edit dimension badge', 'Canvas + Native file', async () => {
        const [id] = await sketch([line('10,0', '0,0')], ['-5,-8', '15,8']);
        const doc = await pick('DCDISTANCE', [[5, 0]], '10');
        const dim = cons(doc).find((c) => c.kind === 'distance' && c.entityIds.includes(id));
        assert(dim && !dim.pointIndices?.length, 'The fixture must exercise the implicit reference of an ordinary length');
        const saved = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
        const buffer = Buffer.from(saved);
        for (const turns of [0, 1, 2]) {
          await ctx.startBlankViaRibbon(page);
          await page.getByTestId('file-open-input').setInputFiles({
            name: `ordinary-length-${turns}.f2d`, mimeType: 'application/json', buffer,
          });
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 });
          for (let i = 0; i < turns; i++) {
            await clickWorld(5, 0);
            await submitCli(page, 'REVERSE');
            await escapeAll();
          }
          await visibleBadge([dim.id]);
          const badge = (await constraintBadges()).find((b) => b.constraintId === dim.id);
          const viewport = await page.locator('[data-testid="cad-viewport"]').boundingBox();
          await page.mouse.dblclick(viewport.x + badge.x + badge.w / 2, viewport.y + badge.y + badge.h / 2);
          const value = page.getByTestId('constraint-inline-popover').locator('input');
          await value.fill('12');
          await value.press('Enter');
          await waitRaf(page);
          const resized = ent(await getActiveDoc(page), id);
          assert(near(Math.min(resized.p1.x, resized.p2.x), -2) && near(Math.max(resized.p1.x, resized.p2.x), 10),
            `Ordinary length edit after ${turns} reversals moved the x=10 reference end`);
          await visibleBadge([dim.id]);
          await capture(`ordinary-length-edited-${turns}-reversals`);
          await escapeAll();
        }
        return 'Each fresh drawing resized to x=-2…10; the same end stayed in place before and after reversing';
      });

      await recordStep('Builder updates the same length after reversing its line', 'REVERSE → Dimensions… → keep length → resize', 'Verb-first and noun-first Builder + canvas badge', async () => {
        const [id] = await sketch([line('10,0', '0,0')], ['-5,-8', '15,8']);
        const dim = cons(await pick('DCDISTANCE', [[5, 0]], '10')).find((c) => c.kind === 'distance');
        await clickWorld(5, 0);
        await submitCli(page, 'REVERSE');
        await escapeAll();
        await ribbon('DIMCONSTRAINT');
        const primary = page.getByTestId('constraint-primary-btn');
        await primary.click();
        await waitCommand('CONSTRAIN_PICK');
        await clickWorld(5, 0);
        if ((await summary()).activeCommand?.name === 'CONSTRAIN_PICK') await submitCli(page, '');
        await escapeAll();
        const checkDimension = async (target) => {
          const doc = await getActiveDoc(page);
          const rules = cons(doc);
          assert(rules.length === 1 && rules[0].id === dim.id && rules[0].targetValue === target &&
            rules[0].pointIndices?.join(',') === '1,0', `Expected the same dimension at ${target}, got ${JSON.stringify(rules)}`);
          const resized = ent(doc, id);
          assert(near(resized.p1.x, 10 - target) && near(resized.p2.x, 10), 'Builder or badge moved the physical reference end');
          await visibleBadge([dim.id]);
        };
        await checkDimension(10);
        await clickWorld(5, 0);
        await ribbon('DIMCONSTRAINT');
        await page.getByTestId('constraint-value-input').fill('12');
        await primary.click();
        await primary.waitFor({ state: 'hidden', timeout: 4000 });
        await waitRaf(page);
        await checkDimension(12);
        const badge = (await constraintBadges()).find((b) => b.constraintId === dim.id);
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.dblclick(vp.x + badge.x + badge.w / 2, vp.y + badge.y + badge.h / 2);
        const input = page.getByTestId('constraint-inline-popover').locator('input');
        await input.fill('14');
        await input.press('Enter');
        await waitRaf(page);
        await checkDimension(14);
        await capture('reverse-length-builder-and-badge');
        await escapeAll();
        return 'The Builder kept one length rule and its physical reference through edits from 10 to 12 and then 14';
      });

      await recordStep('A value field chosen in the list opens in front of the panel, and a corner under a symbol stays reachable', 'Parameters list → value field; select → corner grip under a symbol', 'Docked panel + canvas grip', async () => {
        const [base] = await sketch([line('0,0', '40,0')]);
        const dim = cons(await pick('DCDISTANCE', [[20, 0]], '40')).find((c) => c.kind === 'distance');
        assert(dim, 'No distance rule on the line');
        // From the list: the field is in front of the panel, has the cursor and changes the line.
        await ribbon('PARAMETERS');
        const row = page.locator('[data-testid="param-constraint-row"]').first();
        await row.click();
        const popover = page.getByTestId('constraint-inline-popover');
        await popover.waitFor({ state: 'visible', timeout: 4000 });
        await page.waitForFunction(() => document.activeElement?.closest('[data-testid="constraint-inline-popover"]'), null, { timeout: 4000 });
        const box = await popover.boundingBox();
        const onTop = await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('[data-testid="constraint-inline-popover"]')), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
        assert(onTop, 'The value field opened from the list is hidden behind another window');
        const depth = (await summary()).undoDepth;
        await page.keyboard.press('Control+a');
        await page.keyboard.type('55');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(near(len(ent(doc, base)), 55) && (await summary()).undoDepth === depth + 1, `The value from the list did not set the length in one step: ${len(ent(doc, base))}`);
        await page.locator('.modal-docked .modal-header h3').first().click();
        await escapeAll();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        // A corner placed right under the symbol: selecting the corner's line and clicking the corner takes its grip.
        const badge = (await constraintBadges()).find((b) => b.constraintId === dim.id && !b.overflowCount);
        assert(badge, 'No symbol for the distance rule');
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        const under = await page.evaluate(({ x, y }) => window.__DESK2D_TEST__.screenToWorld(x, y, 0), { x: badge.x + badge.w / 2, y: badge.y + badge.h / 2 });
        const cx = Math.round(under.x * 100) / 100, cy = Math.round(under.y * 100) / 100;
        for (const token of line(`${cx},${cy}`, `${cx},${cy + 40}`)) await submitCli(page, token);
        await escapeAll();
        doc = await getActiveDoc(page);
        const post = doc.entities.find((e) => e.id !== base && e.type === 'line');
        const corner = await page.evaluate(({ x, y }) => window.__DESK2D_TEST__.worldToScreen(x, y, 0), { x: cx, y: cy });
        const again = (await constraintBadges()).find((b) => b.constraintId === dim.id && !b.overflowCount);
        assert(again && corner.x > again.x && corner.x < again.x + again.w && corner.y > again.y && corner.y < again.y + again.h,
          `Fixture: the corner (${corner.x},${corner.y}) is not under the symbol ${JSON.stringify(again)}`);
        await clickWorld(cx, cy + 30);
        assert(JSON.stringify((await summary()).selectionIds) === JSON.stringify([post.id]), 'The upright line was not selected');
        const before = (await summary()).undoDepth;
        await page.mouse.click(vp.x + corner.x, vp.y + corner.y);
        await waitRaf(page);
        const grip = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
        assert(grip && grip.entityId === post.id, `The symbol took the click on the corner instead of its grip: ${JSON.stringify(grip)}`);
        assert(!(await popover.isVisible()), 'The click on the corner opened the value field');
        await clickWorld(cx + 10, cy - 10);
        doc = await getActiveDoc(page);
        const moved = ent(doc, post.id);
        assert(near(moved.p1.x, cx + 10, 0.5) && near(moved.p1.y, cy - 10, 0.5) && near(len(ent(doc, base)), 55),
          `The corner did not move to the click: ${JSON.stringify(moved.p1)}`);
        assert((await summary()).undoDepth === before + 1, 'Moving the corner took more than one Undo step');
        await capture('corner-grip-under-symbol');
        await escapeAll();
        return `Field in front of the panel set 40 → 55 in one step; the corner under the symbol moved to (${moved.p1.x.toFixed(2)}, ${moved.p1.y.toFixed(2)})`;
      });

      await recordStep('A reversed arc keeps its editable length badge on the visible curve', 'Distance → zoom to arc → REVERSE → edit the badge', 'Zoom window + canvas badge', async () => {
        const [id] = await sketch([['ARC', '10,0', '5,5', '0,0']], ['-5,-8', '18,14']);
        const dim = cons(await pick('DCDISTANCE', [[5, 5]], '10')).find((c) => c.kind === 'distance');
        for (const token of ['ZOOM', 'W', '4,4', '6,6']) await submitCli(page, token);
        await escapeAll();
        await waitForMeasuredCanvas(page);
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        const chord = await page.evaluate(() => window.__DESK2D_TEST__.worldToScreen(5, 0, 0));
        assert(chord.y > vp.height + 40, 'The fixture must zoom far enough to take the chord out of view');
        for (let turns = 0; turns < 3; turns++) {
          if (turns) {
            await clickWorld(5, 5);
            await submitCli(page, 'REVERSE');
            await escapeAll();
          }
          await visibleBadge([dim.id]);
          await capture(`arc-length-badge-${turns}-reversals`);
          const badge = (await constraintBadges()).find((b) => b.constraintId === dim.id);
          await page.mouse.dblclick(vp.x + badge.x + badge.w / 2, vp.y + badge.y + badge.h / 2);
          const popover = page.getByTestId('constraint-inline-popover');
          await popover.waitFor({ state: 'visible', timeout: 4000 });
          if (turns === 2) {
            const input = popover.locator('input');
            await input.fill('12');
            await input.press('Enter');
            await waitRaf(page);
          } else {
            await escapeAll();
          }
        }
        const doc = await getActiveDoc(page);
        const arc = ent(doc, id);
        const length = Math.abs(2 * arc.radius * Math.sin((arc.endAngle - arc.startAngle) / 2));
        assert(near(length, 12) && cons(doc).some((c) => c.id === dim.id && c.targetValue === 12), 'Editing the visible arc badge did not resize the chord');
        await escapeAll();
        return 'The same arc badge stayed visible and editable with its chord outside the view after both reversals';
      });

      await recordStep('Blank Builder input preserves the sign of a reversed offset', 'REVERSE → Dimensions… → leave signed distance blank', 'Verb-first and noun-first Builder', async () => {
        for (const [command, kind, start, x, y] of [
          ['DCHORIZ', 'horizontalDist', '10,0', 5, 0],
          ['DCVERT', 'verticalDist', '0,10', 0, 5],
        ]) {
          const [id] = await sketch([line(start, '0,0')], ['-5,-8', '15,18']);
          const dim = cons(await pick(command, [[x, y]], '-10')).find((c) => c.kind === kind);
          await clickWorld(x, y);
          await submitCli(page, 'REVERSE');
          await escapeAll();
          const reversed = ent(await getActiveDoc(page), id);
          const checkSigned = async () => {
            const doc = await getActiveDoc(page);
            const rules = cons(doc);
            assert(rules.length === 1 && rules[0].id === dim.id && rules[0].targetValue === -10 &&
              rules[0].pointIndices?.join(',') === '1,0', `Blank Builder changed the ordered signed offset: ${JSON.stringify(rules)}`);
            const line = ent(doc, id);
            assert(near(line.p1.x, reversed.p1.x) && near(line.p1.y, reversed.p1.y) &&
              near(line.p2.x, reversed.p2.x) && near(line.p2.y, reversed.p2.y), 'Blank Builder moved the reversed line');
            await visibleBadge([dim.id]);
          };
          const primary = page.getByTestId('constraint-primary-btn');
          const value = page.getByTestId('constraint-value-input');
          await ribbon('DIMCONSTRAINT');
          await page.getByTestId(`constraint-kind-${kind}`).click();
          assert(await value.inputValue() === '', 'The verb-first value should be blank');
          await primary.click();
          await waitCommand('CONSTRAIN_PICK');
          await clickWorld(x, y);
          if ((await summary()).activeCommand?.name === 'CONSTRAIN_PICK') await submitCli(page, '');
          await escapeAll();
          await checkSigned();
          await clickWorld(x, y);
          assert((await summary()).selectionIds.includes(id), `Select the ${kind} line before reopening the Builder`);
          await ribbon('DIMCONSTRAINT');
          await page.getByTestId(`constraint-kind-${kind}`).click();
          await waitRaf(page);
          const prefill = await value.inputValue();
          assert(prefill === '-10', `The ${kind} noun-first value must show the existing signed offset, got ${JSON.stringify(prefill)}`);
          await value.fill('');
          await primary.click();
          await primary.waitFor({ state: 'hidden', timeout: 4000 });
          await waitRaf(page);
          await checkSigned();
          await capture(`reverse-${kind}-builder-blank`);
          await escapeAll();
        }
        return 'Both Builder workflows kept the sign, binding ID, ordered endpoints and visible badge of each reversed offset';
      });

      await recordStep('Blank Builder angle keeps a joined corner; Quick-Dim sets the same inside angle', 'Dimensions… → Angle; Live Constr → Angle', 'Verb-first Builder + canvas HUD', async () => {
        const ids = await sketch([line('0,0', '0,70'), line('0,70', '80,70'), line('80,70', '0,0')], ['-30,-35', '130,105']);
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        const before = await getActiveDoc(page);
        await ribbon('DIMCONSTRAINT');
        await page.getByTestId('constraint-kind-angle').click();
        assert(await page.getByTestId('constraint-value-input').inputValue() === '', 'Builder Angle value should start empty');
        await page.getByTestId('constraint-primary-btn').click();
        await waitCommand('CONSTRAIN_PICK');
        await clickWorld(40, 35);
        await clickWorld(40, 70);
        if ((await summary()).activeCommand?.name === 'CONSTRAIN_PICK') await submitCli(page, '');
        await escapeAll();
        const locked = await getActiveDoc(page);
        const stored = cons(locked).find((c) => c.kind === 'angle');
        assert(stored?.angleReference && near(Number(stored.expression), 41.1859), 'Blank Builder pick did not lock the inside angle');
        assert(ids.every((id) => sameLine(ent(locked, id), ent(before, id))), 'Blank Builder pick moved the bracket');
        await visibleBadge([stored.id]);
        await capture('builder-blank-joined-angle');
        await undo();

        if (!(await getActiveDoc(page)).settings.inferConstraints) await ribbon('CONSTRAINTINFER');
        await clickWorld(40, 70);
        await page.keyboard.down('Shift');
        try { await clickWorld(40, 35); } finally { await page.keyboard.up('Shift'); }
        const quick = page.getByTestId('quick-constrain-bar');
        await quick.waitFor({ state: 'visible', timeout: 4000 });
        await quick.locator('button[title^="Angle:"], button[title^="Vinkel:"]').click({ timeout: 4000 });
        const value = quick.locator('.qc-dim-inline input');
        assert(near(Number(await value.inputValue()), 41.1859, 0.01), 'Quick-Dim must show the current inside angle');
        await value.fill('45');
        await value.press('Enter');
        await waitRaf(page);
        const applied = await getActiveDoc(page);
        const angle = cons(applied).find((c) => c.kind === 'angle');
        const shelf = ent(applied, ids[1]);
        const brace = ent(applied, ids[2]);
        assert(angle?.angleReference && angle.expression === '45', 'Quick-Dim did not apply 45° with a corner reference');
        assert(near(shelf.p2.x, brace.p1.x) && near(shelf.p2.y, brace.p1.y), 'Quick-Dim separated the corner');
        assert(near(Math.abs(dirAngle(brace) - dirAngle(shelf)), 135, 0.01), 'Quick-Dim solved the supplementary angle');
        await visibleBadge([angle.id]);
        await capture('quick-dim-inside-angle-45');
        await escapeAll();
        await ribbon('CONSTRAINTINFER');
        return 'Blank Builder angle preserved all three edges; Quick-Dim displayed 41.19° and solved the same inside angle to 45°';
      });

      await recordStep('Quick-Constrain shows six degrees of freedom for two joined lines', 'Join points → Live Constr → select both lines', 'Canvas HUD', async () => {
        const ids = await sketch([line('0,0', '30,0'), line('30,0', '50,20')], ['-20,-30', '80,55']);
        const doc = await pick('GCCOINCIDENT', [[28, 0], [32, 2]]);
        assert(cons(doc).some((c) => c.kind === 'coincident' && ids.every((id) => c.entityIds.includes(id))), 'The two lines were not joined');
        if (!doc.settings.inferConstraints) await ribbon('CONSTRAINTINFER');
        await clickWorld(15, 0);
        await page.keyboard.down('Shift');
        try { await clickWorld(40, 10); } finally { await page.keyboard.up('Shift'); }
        const dof = page.getByTestId('quick-constrain-bar').locator('.qc-dof-pill');
        await dof.waitFor({ state: 'visible', timeout: 4000 });
        assert((await dof.textContent()).trim() === 'DOF 6', `Joined lines report ${await dof.textContent()} instead of DOF 6`);
        await capture('quick-constrain-joined-lines-dof');
        await escapeAll();
        await ribbon('CONSTRAINTINFER');
        return 'The selection shares two coordinates at its common endpoint and shows DOF 6';
      });

      await recordStep('Resize a point-fixed plate from 12000 to 16000 and edit the driving badge', 'Auto-bind → point Fix → Dimensions… → badge', 'Builder + canvas badge + Undo', async () => {
        const ids = await sketch([line('0,0', '12000,0'), line('12000,0', '12000,6000'), line('12000,6000', '0,6000'), line('0,6000', '0,0')], ['-3000,-3500', '21000,9500']);
        await ribbon('AUTOCONSTRAINT');
        await escapeAll();
        await pick('GCFIX', [[0, 0]]);
        const pinned = await getActiveDoc(page);
        const fix = cons(pinned).find((c) => c.kind === 'fix' && c.pointIndices?.length === 1);
        assert(fix?.anchorPoints?.length === 1 && near(fix.anchorPoints[0].x, 0) && near(fix.anchorPoints[0].y, 0),
          'The fixture did not pin the origin corner');
        const checkPin = (doc) => {
          const pinnedEdge = ent(doc, fix.entityIds[0]);
          const point = fix.pointIndices[0] === 0 ? pinnedEdge.p1 : pinnedEdge.p2;
          const anchor = fix.anchorPoints[0];
          assert(Math.hypot(point.x - anchor.x, point.y - anchor.y) <= 1e-6,
            `The pin moved during resizing: (${anchor.x}, ${anchor.y}) → (${point.x}, ${point.y})`);
        };
        await clickWorld(6000, 0);
        await ribbon('DIMCONSTRAINT');
        await page.getByTestId('constraint-value-input').fill('16000');
        await page.getByTestId('constraint-primary-btn').click();
        await page.getByTestId('constraint-primary-btn').waitFor({ state: 'hidden', timeout: 4000 });
        await waitRaf(page);
        const resized = await getActiveDoc(page);
        assert(near(len(ent(resized, ids[0])), 16000), 'The Builder closed without resizing the plate');
        checkPin(resized);
        const dimension = cons(resized).find((c) => c.kind === 'distance' && c.entityIds.includes(ids[0]));
        assert(dimension, 'The Builder did not store the driving dimension');
        await visibleBadge([dimension.id]);
        const badge = (await constraintBadges()).find((b) => b.constraintId === dimension.id);
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(vp.x + badge.x + badge.w / 2, vp.y + badge.y + badge.h / 2);
        const input = page.getByTestId('constraint-inline-popover').locator('input');
        await input.fill('17000');
        await input.press('Enter');
        await waitRaf(page);
        const edited = await getActiveDoc(page);
        assert(near(len(ent(edited, ids[0])), 17000), 'The badge did not resize the plate');
        checkPin(edited);
        assert(near(ent(edited, ids[2]).p1.y, 6000), 'Changing the width changed the height');
        await capture('pinned-plate-17000-after-badge');
        await undo();
        assert(near(len(ent(await getActiveDoc(page), ids[0])), 16000), 'Undo did not restore the previous width');
        return 'Builder and badge resize the plate around its pinned point; Undo restores the previous length';
      });

      // dc-maal-hjoerner-01: the DC buttons keep corners together as sketch dimensions do (User Test R1 B1–B8 of
      // skitsemaal-hjoerne-01): ends that meet keep meeting, other edges keep length and direction, an impossible value
      // changes nothing and says why, and every change is one Ctrl+Z.
      await recordStep('DC rules keep corners together (lines, fillets, polylines)', 'Parametric > Angle / Length / Radius / Diameter → click → type; badge → new value', 'Verb-First pick + typed value + one Ctrl+Z each', async () => {
        const meets = (p, q) => near(p.x, q.x, 1e-5) && near(p.y, q.y, 1e-5);
        const depth = async () => (await summary()).undoDepth;
        const closedLoop = (doc, ids) => ids.every((id, k) => meets(ent(doc, id).p2, ent(doc, ids[(k + 1) % ids.length]).p1));
        const bulgeRadius = (p, q) => (Math.hypot(q.x - p.x, q.y - p.y) * (1 + p.bulge * p.bulge)) / (4 * Math.abs(p.bulge));
        const arcRadii = (pl) => pl.vertices.flatMap((v, k) => (Math.abs(v.bulge ?? 0) > 1e-7 ? [bulgeRadius(v, pl.vertices[(k + 1) % pl.vertices.length])] : []));
        const s45 = 10 * Math.SQRT1_2;

        // B1: Angle 60° on LINE 0,0 → 50,0 → 50,40 → 90,40: the second line turns about the corner and keeps 40.
        const [a, b, c] = await sketch([['LINE', '0,0', '50,0', '50,40', '90,40', '']], ['-30,-30', '130,100']);
        let d0 = await depth();
        let doc = await pick('DCANGLE', [[25, 0], [50, 20]], '60');
        assert(meets(ent(doc, a).p1, { x: 0, y: 0 }) && meets(ent(doc, a).p2, { x: 50, y: 0 }), 'B1: the first line must stay where it was');
        assert(meets(ent(doc, a).p2, ent(doc, b).p1), `B1: the corner must stay closed, got ${JSON.stringify([ent(doc, a).p2, ent(doc, b).p1])}`);
        assert(near(len(ent(doc, b)), 40, 1e-5) && near(Math.abs(dirAngle(ent(doc, b)) - dirAngle(ent(doc, a))), 120, 1e-4), 'B1: the corner must be 60° with the second line 40 long');
        assert(meets(ent(doc, b).p2, ent(doc, c).p1) && near(ent(doc, c).p1.y, ent(doc, c).p2.y, 1e-5) && near(len(ent(doc, c)), 40, 1e-5), 'B1: the next edge must move along, level and 40 long');
        assert(await depth() === d0 + 1, 'B1: one angle = one Undo step');
        await capture('dc-corner-angle-60');
        // B1 (new value): the badge edit to 75° uses the same plan.
        const angle = cons(doc).find((r) => r.kind === 'angle');
        await visibleBadge([angle.id]);
        const badge = (await constraintBadges()).find((h) => h.constraintId === angle.id);
        const vp = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(vp.x + badge.x + badge.w / 2, vp.y + badge.y + badge.h / 2);
        const input = page.getByTestId('constraint-inline-popover').locator('input');
        await input.fill('75');
        await input.press('Enter');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(meets(ent(doc, a).p2, ent(doc, b).p1) && near(len(ent(doc, b)), 40, 1e-5), 'B1: after 75° the corner must stay closed and the line 40 long');
        assert(near(Math.abs(dirAngle(ent(doc, b)) - dirAngle(ent(doc, a))), 105, 1e-4), 'B1: the badge must set 75°');
        assert(await depth() === d0 + 2, 'B1: one badge edit = one Undo step');
        await undo();
        doc = await getActiveDoc(page);
        assert(near(Math.abs(dirAngle(ent(doc, b)) - dirAngle(ent(doc, a))), 120, 1e-4) && meets(ent(doc, a).p2, ent(doc, b).p1), 'B1: one Ctrl+Z must take back only the 75°');
        await undo();
        doc = await getActiveDoc(page);
        assert(meets(ent(doc, b).p2, { x: 50, y: 40 }) && !cons(doc).length, 'B1: the second Ctrl+Z must restore the corner and remove its rules');
        await escapeAll();

        // B7 + B5: a rectangle of four lines stays closed for an angle and for a length (and says another edge changed).
        let rect = await sketch([line('0,0', '60,0'), line('60,0', '60,40'), line('60,40', '0,40'), line('0,40', '0,0')], ['-30,-30', '130,100']);
        d0 = await depth();
        doc = await pick('DCANGLE', [[30, 0], [60, 20]], '80');
        assert(closedLoop(doc, rect), 'B7: the rectangle must stay closed after the 80° angle');
        assert(near(Math.abs(dirAngle(ent(doc, rect[1])) - dirAngle(ent(doc, rect[0]))), 100, 1e-4), 'B7: the corner must be 80°');
        assert(await depth() === d0 + 1, 'B7: one angle = one Undo step');
        await capture('dc-rectangle-angle-80');
        rect = await sketch([line('0,0', '60,0'), line('60,0', '60,40'), line('60,40', '0,40'), line('0,40', '0,0')], ['-30,-30', '130,100']);
        doc = await pick('DCDISTANCE', [[30, 0]], '80');
        assert(near(len(ent(doc, rect[0])), 80, 1e-5) && closedLoop(doc, rect), 'B5: the bottom edge must be 80 and the rectangle closed');
        assert(near(ent(doc, rect[1]).p1.x, ent(doc, rect[1]).p2.x, 1e-5) && near(len(ent(doc, rect[1])), 40, 1e-5), 'B5: the right edge must move along, vertical and 40 long');
        await visibleLog(/edges you did not dimension changed length|andre kanter også fået ny længde/);
        await capture('dc-rectangle-length-80');

        // B4 + B3: a radius that does not fit changes nothing and says why; R20 on the R10 fillet trims both lines.
        const [fa, fb, arc] = await sketch([line('0,0', '40,0'), line('50,10', '50,40'), ['ARC', '40,0', `${40 + s45},${10 - s45}`, '50,10']], ['-30,-30', '130,100']);
        const before = await getActiveDoc(page);
        d0 = await depth();
        doc = await pick('DCRADIUS', [[40 + s45, 10 - s45]], '100');
        assert(JSON.stringify(doc.entities) === JSON.stringify(before.entities) && !cons(doc).some((r) => r.kind === 'radius'), 'B4: an impossible radius must change nothing');
        assert(await depth() === d0, 'B4: an impossible radius must not add an Undo step');
        await visibleLog(/no longer fits between its lines|kan buen ikke længere være mellem sine linjer/);
        doc = await pick('DCRADIUS', [[40 + s45, 10 - s45]], '20');
        const f2 = ent(doc, arc);
        assert(near(f2.radius, 20, 1e-6), 'B3: the arc must get radius 20');
        assert(meets(ent(doc, fa).p1, { x: 0, y: 0 }) && meets(ent(doc, fb).p2, { x: 50, y: 40 }), 'B3: the far ends of the lines must stay');
        assert(meets(ent(doc, fa).p2, { x: 30, y: 0 }) && meets(ent(doc, fb).p1, { x: 50, y: 20 }), `B3: the lines must be trimmed to the new fillet, got ${JSON.stringify([ent(doc, fa).p2, ent(doc, fb).p1])}`);
        assert(await depth() === d0 + 1, 'B3: one radius = one Undo step');
        await capture('dc-fillet-r20');

        // B2 + B6: an angle between two edges of one polyline, and a length on a polyline edge.
        let [pl] = await sketch([['PLINE', '0,0', '50,0', '50,40', '']], ['-30,-30', '130,100']);
        doc = await pick('DCANGLE', [[25, 0], [50, 20]], '60');
        let v = ent(doc, pl).vertices;
        assert(meets(v[0], { x: 0, y: 0 }) && meets(v[1], { x: 50, y: 0 }), 'B2: the first polyline edge must stay');
        assert(near(Math.hypot(v[2].x - v[1].x, v[2].y - v[1].y), 40, 1e-5) && near(Math.atan2(v[2].y - v[1].y, v[2].x - v[1].x) * 180 / Math.PI, 120, 1e-4), 'B2: the corner must be 60° with the second edge 40 long');
        [pl] = await sketch([['PLINE', '0,0', '50,0', '50,40', '']], ['-30,-30', '130,100']);
        doc = await pick('DCDISTANCE', [[25, 0]], '80');
        v = ent(doc, pl).vertices;
        assert(meets(v[0], { x: 0, y: 0 }) && meets(v[1], { x: 80, y: 0 }) && meets(v[2], { x: 80, y: 40 }), `B6: both polyline edges must keep their direction, got ${JSON.stringify(v)}`);

        // B8: Radius on a fillet arc of a polyline (RECTANG with fillets): too big says why, R20 keeps the outline.
        [pl] = await sketch([['RECTANG', 'F', '8', '0,0', '100,60']], ['-30,-30', '130,100']);
        const plBefore = ent(await getActiveDoc(page), pl);
        const onArc = [8 - 8 * Math.SQRT1_2, 8 - 8 * Math.SQRT1_2];
        doc = await pick('DCRADIUS', [onArc], '60');
        assert(JSON.stringify(ent(doc, pl)) === JSON.stringify(plBefore), 'B8: a radius that does not fit must change nothing');
        await visibleLog(/no longer fits between its lines|kan buen ikke længere være mellem sine linjer/);
        d0 = await depth();
        doc = await pick('DCRADIUS', [onArc], '20');
        const radii = arcRadii(ent(doc, pl)).sort((x, y) => x - y);
        assert(radii.length === 4 && near(radii[3], 20, 1e-5) && radii.slice(0, 3).every((r) => near(r, 8, 1e-6)), `B8: one fillet must become R20, the others stay R8, got ${radii}`);
        const xs = ent(doc, pl).vertices.map((p) => p.x);
        const ys = ent(doc, pl).vertices.map((p) => p.y);
        assert(near(Math.min(...xs), 0, 1e-5) && near(Math.max(...xs), 100, 1e-5) && near(Math.min(...ys), 0, 1e-5) && near(Math.max(...ys), 60, 1e-5), 'B8: the straight edges must stay on their lines');
        assert(await depth() === d0 + 1, 'B8: one radius = one Undo step');
        await capture('dc-polyline-fillet-r20');
        await escapeAll();
        return 'angle 60° and badge 75° keep the corner (2× Ctrl+Z back); rectangle stays closed for 80° and length 80 (with note); R100 refused with reason, R20 trims both lines; polyline angle 60° and length 80 keep edge directions; polyline fillet R60 refused, R20 keeps the outline';
      });

      // gns-parametrisk-01: before, the re-solve after ROTATE / SCALE pulled a bound rectangle back to its old rules
      // (30° came back unrotated as 60 × 64.64, 2× came back 60 × 80) and MIRROR with erase dropped every rule.
      await recordStep('ROTATE, SCALE and MIRROR keep a bound rectangle as the user made it', 'Auto Constrain + Length → ROTATE / SCALE / MIRROR', 'Noun-first + visible note + Ctrl+Z', async () => {
        const boundRect = async () => {
          const ids = await sketch([line('0,0', '60,0'), line('60,0', '60,40'), line('60,40', '0,40'), line('0,40', '0,0')], ['-120,-80', '160,120']);
          await submitCli(page, 'SELECTALL');
          await ribbon('AUTOCONSTRAINT');
          await escapeAll();
          await pick('DCDISTANCE', [[30, 0]], '60');
          assert(cons(await getActiveDoc(page)).length === 9, 'Expected 4 joins, 2 H, 2 V and the length');
          return ids;
        };
        const edgeLen = (doc, id) => len(ent(doc, id));
        let [b, r] = await boundRect();
        for (const s of ['SELECTALL', 'ROTATE', '0,0', '30']) await submitCli(page, s);
        await escapeAll();
        let doc = await getActiveDoc(page);
        assert(near(dirAngle(ent(doc, b)), 30, 1e-6) && near(edgeLen(doc, b), 60, 1e-6) && near(edgeLen(doc, r), 40, 1e-6),
          `ROTATE 30°: expected a turned 60 × 40 rectangle, got ${JSON.stringify(ent(doc, b))} / ${edgeLen(doc, r)}`);
        assert(!cons(doc).some((c) => c.kind === 'horizontal' || c.kind === 'vertical') && cons(doc).length === 5, 'ROTATE 30°: the H / V rules must be gone, the rest kept');
        await visibleLog(/4 Horizontal\/Vertical rule\(s\) no longer fit the turned objects|4 regel\(er\) om vandret eller lodret/);
        await undo();
        doc = await getActiveDoc(page);
        assert(near(dirAngle(ent(doc, b)), 0, 1e-9) && cons(doc).length === 9, 'Ctrl+Z after ROTATE must bring back the rectangle and its rules');

        for (const s of ['SELECTALL', 'SCALE', '0,0', '2']) await submitCli(page, s);
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(near(edgeLen(doc, b), 120, 1e-6) && near(edgeLen(doc, r), 80, 1e-6), `SCALE 2: expected 120 × 80, got ${edgeLen(doc, b)} × ${edgeLen(doc, r)}`);
        assert(cons(doc).find((c) => c.kind === 'distance')?.targetValue === 120, 'SCALE 2: the length rule must become 120');
        await visibleLog(/1 dimension\(s\) on the scaled objects were multiplied by 2|1 mål på de skalerede objekter er ganget med 2/);
        await capture('scale-bound-rectangle');

        [b, r] = await boundRect();
        for (const s of ['SELECTALL', 'MIRROR', '-10,0', '-10,10', 'Y']) await submitCli(page, s);
        await escapeAll();
        doc = await getActiveDoc(page);
        const live = new Set(doc.entities.map((e) => e.id));
        const mirBottom = ent(doc, b);
        assert(live.has(b) && Math.min(mirBottom.p1.x, mirBottom.p2.x) < -70 && cons(doc).length === 9 && cons(doc).every((c) => c.entityIds.every((id) => live.has(id))),
          `MIRROR (erase source): the 9 rules must stay on the mirrored rectangle, got ${cons(doc).length}`);
        return 'ROTATE 30° keeps 60 × 40 turned, removes 4 H/V rules with a note, Ctrl+Z restores; SCALE 2 gives 120 × 80 with length 120; MIRROR with erase keeps all 9 rules on the copies';
      });

      // parametrik-rest-01: MOVE of one bound edge 5 used to move the figure 4.9766. An edit now lands within 1e-6, an
      // impossible one takes the nearest place and says so, and nothing about rules changes in silence.
      await recordStep('A bound figure lands where you put it, and rules never change in silence', 'Click edge → MOVE 5 / Fix + MOVE / ERASE / BLOCK / ellipse / Join points', 'Noun-first + visible note + Ctrl+Z', async () => {
        const boundRect = async () => {
          const ids = await sketch([line('0,0', '60,0'), line('60,0', '60,40'), line('60,40', '0,40'), line('0,40', '0,0')], ['-120,-80', '160,120']);
          await submitCli(page, 'SELECTALL');
          await ribbon('AUTOCONSTRAINT');
          await escapeAll();
          await pick('DCDISTANCE', [[30, 0]], '60');
          assert(cons(await getActiveDoc(page)).length === 9, 'Expected 4 joins, 2 H, 2 V and the length');
          return ids;
        };
        const at = (p, x, y, tol = 1e-6) => near(p.x, x, tol) && near(p.y, y, tol);
        const [b, r, t, l] = await boundRect();
        await clickWorld(30, 0);
        for (const s of ['MOVE', '0,0', '5,0']) await submitCli(page, s);
        await escapeAll();
        let doc = await getActiveDoc(page);
        assert(at(ent(doc, b).p1, 5, 0) && at(ent(doc, b).p2, 65, 0) && at(ent(doc, t).p1, 65, 40) && at(ent(doc, l).p1, 5, 40),
          `MOVE 5 of one bound edge must move the whole figure exactly 5, got ${JSON.stringify([ent(doc, b), ent(doc, t)])}`);
        assert(cons(doc).length === 9, 'MOVE must keep all 9 rules');
        await capture('move-bound-edge-exact');
        await undo();
        doc = await getActiveDoc(page);
        assert(at(ent(doc, b).p1, 0, 0) && at(ent(doc, b).p2, 60, 0), 'Ctrl+Z after MOVE must bring the figure back');

        // Impossible: the left edge is Fixed, so the bottom edge cannot go right. Nearest place + a note.
        await pick('GCFIX', [[0, 20]]);
        await clickWorld(30, 0);
        for (const s of ['MOVE', '0,0', '5,0']) await submitCli(page, s);
        // MOVE's warning is appended after the document commit. Enter alone does not await that render.
        const nearest = /could not be placed exactly where you put them|kunne ikke placeres præcist, hvor du satte dem/;
        const feedback = page.getByTestId('cli-history').locator('.cli-log-line').filter({ hasText: nearest }).last();
        try {
          await feedback.waitFor({ state: 'visible', timeout: 4000 });
        } catch {
          const recent = (await page.getByTestId('cli-history').innerText()).split('\n').slice(-5);
          throw new Error(`Missing nearest-position notice after MOVE. Last messages: ${JSON.stringify(recent)}`);
        }
        await visibleLog(nearest);
        await escapeAll();
        doc = await getActiveDoc(page);
        assert(at(ent(doc, l).p1, 0, 40) && at(ent(doc, l).p2, 0, 0) && near(len(ent(doc, b)), 60, 1e-6),
          'An impossible MOVE must keep the Fixed edge and the length 60');
        await undo();
        await undo();

        // ERASE of one bound edge: 3 rules go with it (2 Join points, Vertical), and the history says 3.
        await clickWorld(60, 20);
        await submitCli(page, 'ERASE');
        await visibleLog(/ERASE: 3 rules on these objects were removed as well|ERASE: 3 regler på disse objekter blev også fjernet/);
        doc = await getActiveDoc(page);
        assert(!doc.entities.some((e) => e.id === r) && cons(doc).length === 6, `ERASE must leave 6 rules, got ${cons(doc).length}`);
        await undo();
        assert(cons(await getActiveDoc(page)).length === 9, 'Ctrl+Z after ERASE must bring back the 9 rules');

        // BLOCK with the selection converted: the 9 rules go, and the history says 9.
        await escapeAll();
        await submitCli(page, 'SELECTALL');
        await submitCli(page, 'BLOCK');
        await page.locator('.modal-card input[type="text"]').first().fill('RECT525');
        await page.locator('.modal-card button.btn-primary').first().click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await visibleLog(/BLOCK: 9 rules on these objects were removed as well|BLOCK: 9 regler på disse objekter blev også fjernet/);
        doc = await getActiveDoc(page);
        assert(cons(doc).length === 0 && doc.entities.some((e) => e.type === 'insert'), 'BLOCK (convert) must leave one insert and no rules');
        await undo();
        assert(cons(await getActiveDoc(page)).length === 9, 'Ctrl+Z after BLOCK must bring back the lines and their 9 rules');

        // A preselected ellipse is never skipped in silence.
        await sketch([['ELLIPSE', '100,0', '140,0', '10'], line('0,0', '50,1')], ['-40,-60', '260,140']);
        await clickWorld(120, 10);
        await ribbon('GCHORIZONTAL');
        await visibleLog(/the selected ellipse was skipped|den valgte ellipse blev sprunget over/);
        await escapeAll();

        // Join points with a circle uses its centre: the history says so.
        const [pt, hole] = await sketch([['POINT', '6,1', ''], circle('0,0', 5)], ['-20,-20', '20,20']);
        doc = await pick('GCCOINCIDENT', [[6, 1], [-5, 0]]);
        await visibleLog(/joined to the centre of the circle, not to its edge|samlet med cirklens centrum, ikke med dens kant/);
        assert(at(ent(doc, pt).position, ent(doc, hole).center.x, ent(doc, hole).center.y, 1e-6), 'Join points must put the point on the centre');
        await capture('join-circle-centre-note');
        return 'MOVE 5 of a bound edge moves the figure exactly 5 (1e-6) and Ctrl+Z restores; with a Fixed edge the nearest place is kept and a note shows; ERASE says 3 rules, BLOCK says 9, both undo; a preselected ellipse and Join points at a circle centre each give a note';
      });

      assert(COMMANDS.every((cmd) => visuallyVerified.has(cmd)), `Missing visible outcome: ${COMMANDS.filter((cmd) => !visuallyVerified.has(cmd)).join(', ')}`);
      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 3).join(' | ')}`);
      assert(guards.telemetry.consoleErrors.length === 0, `Console errors: ${guards.telemetry.consoleErrors.slice(0, 3).join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
