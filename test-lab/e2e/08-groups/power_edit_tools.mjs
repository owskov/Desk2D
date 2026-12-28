/**
 * Suite 08 › 8.G[power_edit_tools] — Power Edit & CAD Utilities (Preview).
 * Covers all 30 commands against AGENTS.md §7 (Ribbon, verb-first, noun-first, ghost placement, correct
 * outcome, actionable errors, Esc/Undo). Test cases follow the internal review checklist for this group.
 */

import path from 'node:path';

const GROUPS = ['pe-select', 'pe-modify', 'pe-draw', 'pe-text-blocks', 'pe-cleanup'];

const COMMANDS = [
  'BREAKATPOINT', 'REVERSE', 'OOPS', 'SPLINEDIT',
  'LASSO', 'FENCE', 'SELECTSIMILAR', 'SELLAYER', 'SELOPENCRV', 'SELCLOSED', 'SELDUPLICATES', 'SELZERO',
  'TXTEXP', 'BURST', 'TCASE', 'FLATTEN', 'NCOPY', 'ISOPROJECT', 'GOTOURL', 'PURE2D',
  'SYMOFFSET', 'MIDLINE', 'SLOT', 'SLOTEQUAL', 'RESTORECORNER', 'FILLETRAD',
  'MSTRETCH', 'ARRAYEDIT', 'CALIBRATE', 'SIMPLIFYCURVES',
];

/** Commands that legitimately act immediately on 0 selection (whole-drawing queries / restore / Z cleanup). */
const IMMEDIATE = new Set(['OOPS', 'SELOPENCRV', 'SELCLOSED', 'SELDUPLICATES', 'SELZERO', 'FLATTEN']);

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;

export default {
  id: 'power_edit_tools',
  title: 'Power Edit: 30 tools — Ribbon, verb/noun-first, ghost placement, CALIBRATE confirm, SPLINEDIT shape, Esc/Undo',
  commands: COMMANDS,
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const captureDir = process.env.POWER_EDIT_SCREENSHOTS;
    const width = Number(process.env.POWER_EDIT_VIEWPORT || 1440);
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width, height: width >= 1920 ? 1080 : 900 } });
    const capture = async (name) => {
      if (captureDir) await page.screenshot({ path: path.join(captureDir, String(width), `${name}.png`) });
    };
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const prompt = page.getByTestId('cli-prompt');
    const logLines = async () => (await page.locator('.cli-log-line').allTextContents()).join('\n');
    const fitsCli = () => prompt.evaluate((element) => {
      const row = element.parentElement;
      const input = row.querySelector('input');
      return element.scrollWidth <= element.clientWidth + 1
        && row.scrollWidth <= row.clientWidth + 1
        && input.getBoundingClientRect().width >= 60;
    });
    const boxPixels = async (name, x, y, radius = 8) => {
      const center = await worldToPagePoint(page, x, y);
      return page.getByTestId(name).evaluate((canvas, { center, radius }) => {
        const bounds = canvas.getBoundingClientRect();
        const scale = canvas.width / bounds.width;
        const left = Math.round((center.x - bounds.left - radius) * scale);
        const top = Math.round((center.y - bounds.top - radius) * scale);
        const diameter = Math.round(radius * 2 * scale);
        return [...canvas.getContext('2d').getImageData(left, top, diameter, diameter).data];
      }, { center, radius });
    };
    const changedPixels = (before, after) => {
      let count = 0;
      for (let i = 0; i < before.length; i += 4) {
        if (Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1])
          + Math.abs(before[i + 2] - after[i + 2]) + Math.abs(before[i + 3] - after[i + 3]) > 50) count++;
      }
      return count;
    };
    const esc = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const chip = async (label) => {
      await page.locator('.cli-opt-chip', { hasText: label }).first().click();
      await waitRaf(page);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const tool = async (cmd) => {
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.scrollIntoViewIfNeeded();
      await btn.click();
      await waitRaf(page);
    };
    const selectIds = async (ids) => {
      await esc();
      // noun-first selection through the real canvas: click each entity at a known point
      for (const [x, y] of ids) {
        await page.keyboard.down('Shift');
        await clickWorld(x, y);
        await page.keyboard.up('Shift');
      }
    };
    const enter = async () => {
      await submitCli(page, '');
      await waitRaf(page);
    };
    const physicalEnter = async () => {
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };
    const undo = async () => {
      await esc();
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };
    const ents = async () => (await getActiveDoc(page)).entities;
    const cli = async (...cmds) => {
      for (const c of cmds) await submitCli(page, c);
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);
      await recordStep('Drafting', 'Home > Line', 'Concentric circles and one-shot Center', async () => {
        await cli('CIRCLE', '0,0', '40', 'CIRCLE', '0,0', '50', 'CIRCLE', '0,0', '60', 'ZOOM', 'W', '-80,-80', '80,80');
        await clickRibbonTab(page, 'Home');
        await tool('LINE');
        await clickWorld(36, 48);
        await clickWorld(0, 40);
        await esc();
        const line = (await ents()).at(-1);
        assert(line.type === 'line' && near(line.p1.x, 36, 1) && near(line.p1.y, 48, 1),
          'A free pick at the rim jumped to the shared center');
        assert(near(line.p2.x, 0) && near(line.p2.y, 40), 'Missed the inner quadrant');
        const banner = page.getByTestId('canvas-banner-stack');
        const indicator = banner.getByRole('button', { name: /1× Center/ });
        const picker = banner.getByRole('button', { name: /1× OSNAP/ });
        const armCenter = async (viaMenu) => {
          if (viaMenu) {
            await picker.click({ timeout: 3000 });
          } else {
            const rim = await worldToPagePoint(page, -30, -40);
            await page.keyboard.down('Shift');
            await page.mouse.click(rim.x, rim.y, { button: 'right' });
            await page.keyboard.up('Shift');
          }
          await page.getByRole('button', { name: /Center\s+CEN/i }).click({ timeout: 3000 });
          await waitRaf(page);
          assert(await indicator.isVisible(), 'The armed Center override is invisible');
        };
        const modes = page.getByRole('button', { name: 'Configure Object Snap Modes' });
        await modes.click();
        await clickWorld(-65, -65);
        assert(!(await page.locator('.osnap-pop').isVisible()) && !(await page.getByTestId('canvas-selection-box-banner').isVisible()),
          'Dismissing OSNAP started a selection or left the menu open');
        await tool('LINE');
        await modes.click();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(!(await page.locator('.osnap-pop').isVisible()) && await picker.isVisible(), 'Esc should close only OSNAP');
        await picker.click();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(await picker.isVisible() && !(await page.locator('.cad-context-menu').isVisible()), 'Esc cancelled Line with the snap menu open');
        await armCenter(false);
        await esc();
        await tool('LINE');
        assert(!(await indicator.isVisible()), 'Cancelled Center override leaked into the next line');
        await armCenter(true);
        await clickWorld(-30, -40);
        assert(!(await indicator.isVisible()), 'Used Center override still shown');
        await clickWorld(-48, 36);
        await esc();
        const spoke = (await ents()).at(-1);
        assert(spoke.type === 'line' && near(spoke.p1.x, 0) && near(spoke.p1.y, 0),
          'Explicit Center did not pick the shared center from the rim');
        assert(near(spoke.p2.x, -48, 1) && near(spoke.p2.y, 36, 1), 'Center override persisted after a single click');
        await cli('ZOOM', 'W', '-55,-50', '55,50');
        await tool('LINE');
        await clickWorld(0, 40);
        const top = await worldToPagePoint(page, 0, 50);
        const promptBox = await banner.locator('.cmd-prompt').boundingBox();
        const bannerBox = await banner.boundingBox();
        assert(top.x >= promptBox.x && top.x < promptBox.x + promptBox.width &&
          top.y >= bannerBox.y && top.y < bannerBox.y + bannerBox.height, 'Zoom fixture missed the command prompt ' + JSON.stringify({top,promptBox,bannerBox}));
        await page.mouse.move(top.x, top.y);
        await waitRaf(page);
        const count = (await ents()).length;
        await page.mouse.click(top.x, top.y);
        await waitRaf(page);
        const placed = await ents();
        const radial = placed.at(-1);
        assert(placed.length === count + 1 && radial.type === 'line' &&
          near(radial.p1.x, 0) && near(radial.p1.y, 40) && near(radial.p2.x, 0) && near(radial.p2.y, 50),
          'The prompt intercepted the zoomed quadrant pick');
        await esc();
        return 'Free pick, quadrant under the prompt and one-shot Center verified in line geometry';
      });
      await ctx.startBlankViaRibbon(page);
      await recordStep('Drafting shortcuts', 'Home > Align, Divide, Array', 'Selection safety and polar placement', async () => {
        await cli('CIRCLE', '0,0', '30', 'LINE', '60,0', '75,0', '', 'ZOOM', 'W', '-80,-80', '120,80');
        await clickRibbonTab(page, 'Home');
        await clickWorld(68, 0);
        const input = page.getByTestId('cli-input');
        await input.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Delete');
        await waitRaf(page);
        assert((await ents()).length === 2 && (await summary()).selectionIds.length === 1, 'Clearing the CLI changed geometry or selection');
        await page.keyboard.type('ALIGN');
        await physicalEnter();
        assert((await summary()).activeCommand?.name === 'ALIGN', 'Selection lost during CLI input');
        await page.keyboard.press('Escape');
        await esc();
        for (const command of ['ALIGN', 'DIVIDE']) {
          await tool(command);
          assert((await summary()).activeCommand?.name === command, command + ' failed from Home');
          await page.keyboard.press('Escape');
        }
        await clickWorld(68, 0);
        await tool('ARRAY');
        const panel = page.locator('[data-tool-panel="array"]');
        const grid = panel.locator('.grid-2').first();
        assert(await grid.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Array inputs overflow their grid');
        await panel.getByRole('button', { name: 'Polar', exact: true }).click();
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'UX_PICK', 'Polar did not start picking');
        const pickCenter = panel.getByTestId('array-pick-center-btn');
        const checkCenterButton = async (active) => {
          assert(await pickCenter.evaluate((button, pressed) => {
            const box = button.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(button.querySelector('span'));
            const icon = button.querySelector('svg').getBoundingClientRect();
            const lines = [...text.getClientRects()];
            return button.getAttribute('aria-pressed') === String(pressed) &&
              lines.length > 0 && icon.width > 0 && lines.every(line => line.left > icon.right) &&
              [icon, ...lines].every(r => r.left > box.left && r.right < box.right && r.top > box.top && r.bottom < box.bottom);
          }, active), 'Polar center icon and text must fit inside the button');
        };
        await checkCenterButton(true);
        await clickWorld(30, 0);
        const center = panel.getByLabel('Center X');
        assert(near(Number(await center.inputValue()), 30), 'Polar did not snap to the quadrant');
        await checkCenterButton(false);
        await pickCenter.click();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await checkCenterButton(false);
        assert(near(Number(await center.inputValue()), 30), 'Cancelling a new pick changed the center');
        // Pressing Escape again while the Array panel is open (with no active pick) closes the panel cleanly without leaving a dead 0-selected panel.
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await panel.count()) === 0 && (await summary()).selectionIds.length === 1, 'Escape in open Array panel must close panel cleanly without clearing selection');
        // Single Escape right after opening Array (auto-focused input on Rectangular tab) must close panel and preserve selection.
        await tool('ARRAY');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await panel.count()) === 0 && (await summary()).selectionIds.length === 1, 'First Escape in freshly opened Array panel must close panel cleanly without clearing selection');
        await tool('ARRAY');
        await panel.getByRole('button', { name: 'Polar', exact: true }).click();
        await waitRaf(page);
        await clickWorld(30, 0);
        await checkCenterButton(false);
        // Invalid Total Items (1) must disable submit, clear stale preview copies, and show alert; valid value restores both.
        const totalItemsInput = panel.getByLabel('Total Items');
        await totalItemsInput.fill('1');
        await waitRaf(page);
        assert(await page.getByTestId('array-submit-btn').isDisabled(), 'Invalid Total Items=1 must disable Generate Array');
        assert(/Adjust values/i.test(await page.getByTestId('array-preview-status').innerText()), 'Invalid Total Items=1 must clear stale copy count preview');
        assert(await panel.locator('[role="alert"]').isVisible(), 'Invalid Total Items=1 must show validation alert');
        await totalItemsInput.fill('6');
        await waitRaf(page);
        assert(!(await page.getByTestId('array-submit-btn').isDisabled()), 'Restoring valid Total Items=6 must re-enable Generate Array');
        assert(/5 copies/i.test(await page.getByTestId('array-preview-status').innerText()), 'Restoring valid Total Items=6 must show 5 copies preview');
        // An emptied field (deleted with the keyboard, field still focused) is invalid at once, like Total Items = 1.
        const expectBlocked = async (what) => {
          await waitRaf(page);
          assert(await page.getByTestId('array-submit-btn').isDisabled(), what + ' must disable the Array button');
          assert(/Adjust values/i.test(await page.getByTestId('array-preview-status').innerText()), what + ' must clear the stale copy count');
          assert(await panel.getByTestId('array-invalid-msg').isVisible(), what + ' must show the validation message');
        };
        await totalItemsInput.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
        assert((await totalItemsInput.inputValue()) === '', 'Total Items did not stay empty while typing');
        await expectBlocked('Empty Total Items');
        await page.keyboard.type('6');
        await waitRaf(page);
        assert(!(await page.getByTestId('array-submit-btn').isDisabled()) && /5 copies/i.test(await page.getByTestId('array-preview-status').innerText()), 'Typing 6 again must restore button and preview');
        await center.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
        await expectBlocked('Empty Center X');
        await page.keyboard.type('30');
        await waitRaf(page);
        assert(!(await page.getByTestId('array-submit-btn').isDisabled()), 'Typing Center X again must re-enable Generate Array');
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        assert((await ents()).some(e => e.arrayMeta?.kind === 'polar' && near(e.arrayMeta.center.x, 30)), 'Array center was not committed');
        // Single Escape in freshly opened ARRAYEDIT (auto-focused input) must close panel cleanly.
        await esc();
        await cli('AE');
        await clickWorld(68, 0);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 3000 });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await panel.count()) === 0, 'First Escape in freshly opened ARRAYEDIT panel must close panel cleanly');
        // ARRAYEDIT: an emptied Total Items blocks Update Array the same way.
        await cli('AE');
        await clickWorld(68, 0);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 3000 });
        await panel.getByLabel('Total Items').click();
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
        await expectBlocked('Empty Total Items in ARRAYEDIT');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await panel.count()) === 0, 'Escape must close ARRAYEDIT with an empty field');
        assert((await ents()).filter(e => e.arrayMeta?.kind === 'polar').length === 6, 'Cancelled ARRAYEDIT changed the array');
        // Rectangular 1×1 makes no copies: blocked with a clear message, like Total Items = 1.
        await esc();
        await clickWorld(68, 0);
        await tool('ARRAY');
        await panel.getByLabel('Rows').fill('1');
        await panel.getByLabel('Columns').fill('1');
        await expectBlocked('Rectangular 1×1');
        assert(/1×1/.test(await panel.getByTestId('array-invalid-msg').innerText()), 'Rectangular 1×1 must explain why it is blocked');
        await panel.getByLabel('Columns').fill('2');
        await waitRaf(page);
        assert(!(await page.getByTestId('array-submit-btn').isDisabled()), 'Rectangular 1×2 must be allowed');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await panel.count()) === 0, 'Escape must close the Rectangular Array panel');
        return 'CLI deletion guard, Home tools and polar quadrant verified with real clicks';
      });
      await ctx.startBlankViaRibbon(page);
      // ---- Fixture: a supplier "plate" (same ideas as the review DXF) ----
      await cli('LINE', '0,0', '100,0', '');
      await cli('LINE', '100,0', '100,50', '');
      await cli('CIRCLE', '50,25', '5');
      await cli('CIRCLE', '20,25', '10');
      await cli('CIRCLE', '20,25', '10'); // duplicate hole
      await cli('TEXT', '0,-40', 'laser');
      await cli('SPLINE', '0,80', '30,120', '70,70', '120,110', '160,80', '');
      const arcPts = [];
      for (let i = 0; i <= 40; i++) {
        const a = (Math.PI * i) / 40;
        arcPts.push(`${(300 + 40 * Math.cos(a)).toFixed(4)},${(100 + 40 * Math.sin(a)).toFixed(4)}`);
      }
      await cli('PLINE', ...arcPts, '');
      await cli('ZOOM', 'W', '-80,-80', '440,220');
      let doc = await getActiveDoc(page);
      assert(doc.entities.length === 8, `fixture should have 8 objects, got ${doc.entities.length}`);
      const id = (pred) => doc.entities.find(pred)?.id;
      const L1 = id((e) => e.type === 'line' && near(e.p1.y, 0) && near(e.p2.y, 0));
      const L2 = id((e) => e.type === 'line' && near(e.p1.x, 100) && near(e.p2.x, 100));
      const C1 = id((e) => e.type === 'circle' && near(e.radius, 5));
      assert(L1 && L2 && C1, 'fixture ids');

      await recordStep('Ribbon: 30 buttons in 5 Power Edit groups', 'Ribbon › Power Edit', 'Discoverability', async () => {
        await clickRibbonTab(page, 'Power Edit');
        const seen = new Set();
        for (const g of GROUPS) {
          const grp = page.locator(`[data-ribbon-group="${g}"]`);
          assert((await grp.count()) === 1, `group ${g} missing`);
          for (const c of await grp.locator('.cad-tool-btn').evaluateAll((els) => els.map((e) => e.getAttribute('data-ribbon-cmd')))) seen.add(c);
          await grp.scrollIntoViewIfNeeded();
          // Visible area = clientHeight (excludes a horizontal scrollbar), so a scrollbar covering titles fails too.
          const clipped = await grp.locator('.ribbon-group-title').evaluate((t) => {
            const strip = t.closest('.cad-ribbon-strip');
            const sr = strip.getBoundingClientRect();
            const tr = t.getBoundingClientRect();
            return tr.bottom > sr.top + strip.clientTop + strip.clientHeight + 0.5;
          });
          assert(!clipped, `title of ${g} hidden (pushed out of the Ribbon or under its scrollbar — RAPPORT 2.11)`);
        }
        const viewport = page.viewportSize();
        // All 30 buttons on screen without scrolling at the narrow and wide audited desktop sizes.
        for (const vp of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
          await page.setViewportSize(vp);
          await waitRaf(page);
          const off = await page.locator('.cad-ribbon-strip .cad-tool-btn').evaluateAll((els, w) =>
            els.filter((e) => e.getBoundingClientRect().right > w + 2).map((e) => e.getAttribute('data-ribbon-cmd')), vp.width);
          assert(off.length === 0, `at ${vp.width}px these buttons are off-screen: ${off.join(', ')}`);
        }
        await page.setViewportSize(viewport);
        await cli('ZOOM', 'W', '-80,-80', '440,220'); // restore the fixture view after the resize
        const missing = COMMANDS.filter((c) => !seen.has(c));
        // Linked Iso View (group linked_iso_views) sits under Iso Projection in Power Draw; nothing else may join.
        const foreign = [...seen].filter((c) => !COMMANDS.includes(c) && c !== 'ISOLINK');
        assert(missing.length === 0 && foreign.length === 0 && COMMANDS.length === 30,
          `commands without a button: ${missing.join(', ')}; unexpected buttons: ${foreign.join(', ')}`);
        const tip = await page.locator('[data-ribbon-cmd="LASSO"]').first().getAttribute('title');
        assert(/free-form/.test(tip ?? '') && !/\bLASO\b/.test(tip ?? ''), `tooltip must explain, not show cryptic aliases: ${tip}`);
        return '30/30 commands have a button; group titles inside the Ribbon; tooltips explain when to use';
      });

      await recordStep('Verb-first sweep of all 30 buttons', 'Ribbon › Power Edit (0 selection)', 'Verb-First + Esc', async () => {
        const problems = [];
        for (const cmd of COMMANDS) {
          await esc();
          const before = await summary();
          await tool(cmd);
          const s = await summary();
          await capture(cmd);
          if (await page.locator('.modal-card').count()) problems.push(`${cmd} opened a modal`);
          if (!IMMEDIATE.has(cmd) && !s.activeCommand) problems.push(`${cmd} ended without asking (dead-end): ${s.lastLogs.at(-1)}`);
          if (!IMMEDIATE.has(cmd) && s.docRevision !== before.docRevision) problems.push(`${cmd} changed the drawing before any pick`);
          if (s.activeCommand && /first\.$/.test(s.lastLogs.at(-1) ?? '')) problems.push(`${cmd} still says "select … first"`);
          await esc();
          const after = await summary();
          if (after.activeCommand) problems.push(`${cmd} not cancelled by Esc`);
          if (!IMMEDIATE.has(cmd) && after.entityCount !== before.entityCount) problems.push(`${cmd} left orphans after Esc`);
        }
        assert(problems.length === 0, problems.join('\n'));
        return '23 tools ask for picks or a choice; 7 whole-drawing tools act with an explicit report; Esc leaves no orphans';
      });

      await recordStep('CALIBRATE never scales silently', 'Ribbon › Calibrate Scale', 'Verb-First, explicit Whole drawing, confirm', async () => {
        await esc();
        const rev0 = (await summary()).docRevision;
        await tool('CALIBRATE');
        assert(/^CALIBRATE: Select objects to scale.*Enter/.test(await prompt.innerText()) && await fitsCli(),
          'N4: calibration selection instructions, options, and input are visible together');
        await clickWorld(0, 0);
        await clickWorld(100, 0);
        let s = await summary();
        assert(s.activeCommand?.mode === 'SELECT' && s.docRevision === rev0, 'clicks while selecting must not start scaling');
        await chip(/^Whole drawing$/);
        await clickWorld(0, 0);
        await clickWorld(100, 0);
        await submitCli(page, '200');
        await physicalEnter(); // a stray Enter must not apply
        s = await summary();
        assert(s.docRevision === rev0 && /WHOLE drawing/i.test(s.activeCommand?.prompt ?? ''), 'must confirm before scaling the whole drawing');
        assert(await fitsCli() && await page.getByRole('button', { name: 'Apply', exact: true }).isVisible(),
          'N4: the calibration scale and Apply remain visible together');
        await capture('CALIBRATE-confirm');
        await chip(/^Cancel$/);
        assert((await summary()).docRevision === rev0, 'Cancel must leave the drawing untouched');
        // noun-first + Apply
        await selectIds([[30, 0]]);
        await tool('CALIBRATE');
        await clickWorld(0, 0);
        await clickWorld(100, 0);
        await submitCli(page, '50');
        await chip(/^Apply$/);
        const l1 = (await ents()).find((e) => e.id === L1);
        const l2 = (await ents()).find((e) => e.id === L2);
        assert(near(Math.abs(l1.p2.x - l1.p1.x), 50, 1e-6) && near(l2.p2.y, 50, 1e-6), 'only the selected line scaled ×0.5');
        await undo();
        const back = (await ents()).find((e) => e.id === L1);
        assert(near(back.p2.x, 100, 1e-6), 'one Undo reverts CALIBRATE');
        return 'no scaling without explicit choice + Apply; preview/confirm; noun-first scales selection only; Undo restores';
      });

      await recordStep('Selection tools', 'Ribbon › Power Select', 'Verb/Noun-First', async () => {
        const sel = async () => new Set((await summary()).selectionIds);
        await esc();
        await tool('SELECTSIMILAR');
        assert(/Click one example object/.test(await prompt.innerText()) && /Click one example object on the canvas/.test(await logLines()),
          'N5: the prompt and the log both ask for one example object');
        await clickWorld(55, 25); // C1 rim
        let s = await sel();
        assert(s.size === 3, `Similar (type+layer) should pick 3 circles, got ${s.size}`);
        const otherHole = await boxPixels('cad-scene-canvas', 20, 35);
        await chip(/^Same size/);
        assert(await page.getByRole('button', { name: 'Same size: on', pressed: true }).isVisible(),
          'N1: Same size visibly turns on exactly once');
        s = await sel();
        assert(s.size === 1 && s.has(C1), 'Similar + Same size should keep only the r5 hole');
        const refined = await boxPixels('cad-scene-canvas', 20, 35);
        assert(changedPixels(otherHole, refined) > 5, 'N1: the other hole loses its visible selection highlight');
        await capture('SELECTSIMILAR-refined');
        await physicalEnter();
        assert(!/SELECTSIMILAR/.test(await prompt.innerText()) && (await sel()).has(C1) && (await sel()).size === 1,
          'N1: real Enter after mouse activation completes Similar with the refined selection');
        assert(changedPixels(refined, await boxPixels('cad-scene-canvas', 20, 35)) === 0,
          'N1: Enter does not visually reselect the other hole');
        await esc();
        await tool('SELECTSIMILAR');
        await clickWorld(55, 25);
        const sizeToggle = page.getByRole('button', { name: 'Same size: off', pressed: false });
        await sizeToggle.focus();
        await page.keyboard.press('Space');
        await waitRaf(page);
        await physicalEnter();
        assert(!/SELECTSIMILAR/.test(await prompt.innerText()) && (await sel()).size === 1,
          'N1: an option remains keyboard-activatable and the following Enter finishes');
        await esc();
        await tool('SELLAYER');
        await clickWorld(30, 0);
        assert((await sel()).size === 8, 'By Layer (clicked object on layer 0) selects all 8');
        await esc();
        await tool('SELOPENCRV');
        s = await sel();
        assert(s.has(L1) && s.has(L2) && !s.has(C1), 'Open Curves: lines yes, circles no');
        await tool('SELCLOSED');
        s = await sel();
        assert(s.has(C1) && !s.has(L1), 'Closed Shapes: circles yes, lines no');
        await tool('SELDUPLICATES');
        assert((await sel()).size === 1, 'Duplicates: exactly the doubled hole');
        await tool('SELZERO');
        assert((await sel()).size === 0 && /0 zero-length/.test((await summary()).lastLogs.join(' ')), 'Zero-Length reports 0 on a clean drawing');
        await esc();
        await tool('LASSO');
        for (const [x, y] of [[36, 10], [68, 10], [68, 42], [36, 42]]) await clickWorld(x, y);
        await chip(/^Window$/);
        assert(/Window · 4 pts/.test(await prompt.innerText()), 'N1: Lasso keeps all four mouse picks after choosing Window');
        await physicalEnter();
        s = await sel();
        assert(s.size === 1 && s.has(C1) && !/LASSO/.test(await prompt.innerText()),
          `N1: real Enter after Window completes Lasso around the r5 hole, got ${[...s]} — ${(await summary()).lastLogs.at(-1)}`);
        await esc();
        await tool('FENCE');
        await clickWorld(30, -10);
        await clickWorld(30, 10);
        await enter();
        assert((await sel()).has(L1), 'Fence crossing L1 selects it');
        await esc();
        return 'Similar (+size), By Layer, Open/Closed/Duplicates/Zero-Length, Lasso Window, Fence verified';
      });

      await recordStep('Modify tools', 'Ribbon › Power Modify', 'Verb/Noun-First + Undo', async () => {
        let before = (await ents()).length;
        await tool('BREAKATPOINT');
        await clickWorld(30, 0);
        await clickWorld(30, 0);
        let lines = (await ents()).filter((e) => e.type === 'line' && near(e.p1.y, 0) && near(e.p2.y, 0));
        assert(lines.length === 2, 'Break at Point splits L1 in two');
        await undo();
        assert((await ents()).length === before, 'Undo restores L1');
        await selectIds([[30, 0]]);
        await tool('REVERSE');
        const r = (await ents()).find((e) => e.id === L1);
        assert(near(r.p1.x, 100) && near(r.p2.x, 0), 'Reverse swaps L1 direction (noun-first)');
        await undo();
        // OOPS after other edits
        await selectIds([[55, 25]]);
        await page.keyboard.press('Delete');
        await waitRaf(page);
        await cli('LINE', '200,-50', '220,-50', '');
        await tool('OOPS');
        assert((await ents()).some((e) => e.id === C1), 'Oops restores the erased hole after another command');
        assert((await ents()).some((e) => e.type === 'line' && near(e.p1.x, 200)), 'Oops keeps the later line');
        // MSTRETCH: one window around the top of L2, move +20 Y
        await esc();
        await tool('MSTRETCH');
        await clickWorld(90, 40);
        await clickWorld(110, 60);
        await enter();
        await submitCli(page, '100,50');
        await submitCli(page, '@0,20');
        const l2 = (await ents()).find((e) => e.id === L2);
        assert(near(Math.max(l2.p1.y, l2.p2.y), 70), 'Multi-Stretch moved the top of L2 to y=70');
        await undo();
        // FILLET -> FILLETRAD -> RESTORECORNER
        await cli('FILLET', 'R', '5');
        await clickWorld(80, 0);
        await clickWorld(100, 30);
        let arc = (await ents()).find((e) => e.type === 'arc');
        assert(arc && near(arc.radius, 5), 'fixture fillet R5');
        await tool('FILLETRAD');
        await clickWorld(arc.center.x + 5 * Math.cos(-Math.PI / 4), arc.center.y + 5 * Math.sin(-Math.PI / 4));
        await submitCli(page, '8');
        arc = (await ents()).find((e) => e.type === 'arc');
        assert(arc && near(arc.radius, 8), 'Fillet Radius changed R5 -> R8');
        await tool('RESTORECORNER');
        await clickWorld(arc.center.x + 8 * Math.cos(-Math.PI / 4), arc.center.y + 8 * Math.sin(-Math.PI / 4));
        assert(!(await ents()).some((e) => e.type === 'arc'), 'Restore Corner removed the fillet');
        const l1c = (await ents()).find((e) => e.id === L1);
        assert(near(Math.max(l1c.p1.x, l1c.p2.x), 100), 'sharp corner back at x=100');
        // SPLINEDIT keeps the curve (exact Fit -> CV)
        await esc();
        await tool('SPLINEDIT');
        await clickWorld(0, 80);
        await chip(/^Edit as Control points$/);
        const sp = (await ents()).find((e) => e.type === 'spline');
        assert(sp.mode === 'cv' && sp.points.length === 13 && near(sp.points[0].x, 0) && near(sp.points[12].x, 160), 'Spline converted exactly; ends unchanged');
        await undo();
        // ARRAY -> ARRAYEDIT in the modeless Array ToolDock panel
        await selectIds([[55, 25]]);
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Array$/);
        await page.locator('[data-tool-panel="array"] .btn-primary', { hasText: /Generate Array/ }).click();
        await waitRaf(page);
        let members = (await ents()).filter((e) => e.arrayMeta);
        assert(members.length === 12, `Array 3x4 => 12, got ${members.length}`);
        await clickRibbonTab(page, 'Power Edit');
        await esc();
        await tool('ARRAYEDIT');
        await clickWorld(55, 25);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 3000 });
        await page.locator('[data-tool-panel="array"] label:has-text("Rows") input').fill('2');
        await page.locator('[data-tool-panel="array"] .btn-primary', { hasText: /Update Array/ }).click();
        await waitRaf(page);
        members = (await ents()).filter((e) => e.arrayMeta);
        assert(members.length === 8 && (await page.locator('[data-tool-panel="array"]').count()) === 0, 'Edit Array 2x4 => 8 and panel closed');
        assert(!/arr_/.test((await summary()).lastLogs.join(' ')), 'no internal array id in the log');
        await clickRibbonTab(page, 'Output');
        // dwg-moenster-advarsel-01: DXF keeps the array editable in Desk2D, so the export saves without a question about it.
        await page.locator('[data-ribbon-cmd="DXFOUT"]:visible').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.some((l) => /^Exported ASCII DXF/.test(l)), null, { timeout: 10000 });
        assert((await page.getByTestId('confirm-dialog').count()) === 0, 'No array question before a DXF export that keeps the array');
        assert((await ents()).filter(e => e.arrayMeta).length === 8, 'The export must retain all array members');
        await clickRibbonTab(page, 'Power Edit');
        await undo();
        await undo();
        before = (await ents()).length;
        assert(before === 9, `back to the fixture + the line drawn in the Oops step (9), got ${before}`);
        return 'Break, Reverse, Oops, Multi-Stretch, Fillet Radius, Restore Corner, Spline (exact), Array edit in the Array dialog';
      });

      await recordStep('Fit point preview and confirmation', 'Ribbon › Power Modify › Edit Spline', 'Verb-first + visible grips count', async () => {
        // A translation of a five-control-point clamped spline. Its middle knot is at (97.5, 167.5).
        await cli('SPLINE', 'CV', '-20,145', '30,205', '100,135', '160,195', '220,155', '');
        const curve = (await ents()).find((e) => e.type === 'spline' && e.mode === 'cv');
        assert(curve?.points.length === 5, 'fixture is a spline with five control points');
        const rev = (await summary()).docRevision;
        const before = await boxPixels('cad-scene-canvas', 97.5, 167.5);
        await tool('SPLINEDIT');
        await clickWorld(97.5, 167.5);
        assert(/Choose how to edit the spline/.test(await prompt.innerText()) && await fitsCli(),
          'N4: Spline instructions, choices, and input fit in the command line');
        const overlay = await boxPixels('cad-overlay-canvas', 97.5, 167.5);
        await chip(/^Edit as Fit points$/);
        const message = await prompt.innerText();
        const points = Number(message.match(/5 control points → (\d+) fit points/)?.[1]);
        assert(points > 5 && points < 65 && await fitsCli(), `N2: visible, reduced grip count before conversion: ${message}`);
        assert(changedPixels(overlay, await boxPixels('cad-overlay-canvas', 97.5, 167.5)) > 5,
          'N2: a conversion ghost is visible on the curve');
        await capture('SPLINEDIT-confirm');
        await physicalEnter();
        assert((await summary()).docRevision === rev, 'N2: Enter alone leaves the original spline');
        await chip(/^Cancel$/);
        assert(changedPixels(before, await boxPixels('cad-scene-canvas', 97.5, 167.5)) === 0 && (await summary()).docRevision === rev,
          'N2: Cancel visibly leaves the original curve as it was');
        await tool('SPLINEDIT');
        await clickWorld(97.5, 167.5);
        await chip(/^Edit as Fit points$/);
        await chip(/^Apply$/);
        const fit = (await ents()).find((e) => e.id === curve.id);
        assert(fit.mode === 'fit' && fit.points.length === points && /Undo restores the original spline/.test(await logLines()),
          'N2: Apply uses the listed grips and tells the user how to revert');
        await capture('SPLINEDIT-fit-grips');
        await undo();
        assert((await ents()).find((e) => e.id === curve.id)?.mode === 'cv', 'Undo restores the original control points');
        await undo();
        return `Five control points → ${points} fit grips; visible preview, explicit Apply, Cancel and Undo verified`;
      });

      await recordStep('Draw tools', 'Ribbon › Power Draw', 'Canvas placement + ghost', async () => {
        await esc();
        await tool('SLOT');
        assert(/SLOT \(width 20\)/.test(await prompt.innerText()) && /Width is 20/.test(await logLines()),
          'N5: Slot starts with the same width in the prompt and log');
        await chip(/^Width$/);
        await submitCli(page, '16');
        assert(/SLOT \(width 16\)/.test(await prompt.innerText()), 'N5: updated width has the same visible formatting');
        await chip(/^Arc Slot$/);
        assert(/SLOT \(Arc, width 16\)/.test(await prompt.innerText()), 'N5: Arc Slot retains the width formatting');
        await chip(/^Straight$/);
        await clickWorld(200, 0);
        assert(/SLOT \(width 16\).*second/.test(await prompt.innerText()), 'N5: width remains visible on the second pick');
        await chip(/^Width$/);
        const beforeWidth = (await summary()).docRevision;
        await clickWorld(240, 0);
        assert((await summary()).docRevision === beforeWidth && /before picking the next point/.test(await logLines()),
          'SLOT waits for width and tells the user what to enter when the canvas is clicked');
        await submitCli(page, '18');
        assert(/SLOT \(width 18\).*second/.test(await prompt.innerText()), 'SLOT preserves the first pick and updates the current prompt');
        await clickWorld(240, 0);
        const slot = (await ents()).find((e) => e.type === 'polyline' && e.slotMeta);
        assert(slot?.slotMeta.width === 18 && /width 18/.test(await logLines()), 'Slot created at the displayed width');
        await capture('SLOT-width-after-first-pick');
        await esc();
        await tool('SLOTEQUAL');
        await clickWorld(220, (slot.slotMeta.width ?? 10) / 2);
        await enter();
        await submitCli(page, '6');
        const eq = (await ents()).find((e) => e.id === slot.id);
        assert(near(eq.slotMeta.width, 6), 'Equal Slots set width 6 (verb-first pick)');
        await esc();
        await tool('MIDLINE');
        await submitCli(page, '200,-60');
        await submitCli(page, '230,-60');
        const ml = (await ents()).find((e) => e.type === 'line' && near(e.p1.y, -60) && near(e.p2.y, -60));
        assert(ml && near(Math.abs(ml.p2.x - ml.p1.x), 60), 'Mid-Line grows equally both ways (length 60)');
        await esc();
        await tool('SYMOFFSET');
        await submitCli(page, '15');
        assert(/distance 15 to each side/.test((await summary()).activeCommand?.prompt ?? ''), 'prompt shows the typed distance');
        await clickWorld(215, -60);
        const offs = (await ents()).filter((e) => e.type === 'line' && (near(e.p1.y, -45) || near(e.p1.y, -75)));
        assert(offs.length === 2, 'Two-Side Offset created ±15 lines');
        await esc();
        // ISOPROJECT: ghost placement, Esc leaves nothing, click places
        let n0 = (await ents()).length;
        await tool('ISOPROJECT');
        await clickWorld(55, 25);
        await enter();
        await chip(/^Iso Top$/);
        assert((await summary()).activeCommand?.mode === 'PLACE', 'projection follows the mouse (ghost)');
        await esc();
        assert((await ents()).length === n0, 'Esc while placing leaves no orphans');
        await selectIds([[55, 25]]);
        await tool('ISOPROJECT');
        await chip(/^Iso Top$/);
        await clickWorld(360, -40);
        const ell = (await ents()).find((e) => e.type === 'ellipse');
        // Within OSNAP/tracking reach of the click (it may lock onto the y=-45 offset line), far from the original.
        assert(
          ell && Math.hypot(ell.center.x - 360, ell.center.y + 40) <= 8 && Math.hypot(ell.center.x - 50, ell.center.y - 25) > 200,
          `projection placed where clicked, not on the original: ${JSON.stringify(ell?.center)}`,
        );
        return 'Slot, Equal Slots, Mid-Line, Two-Side Offset, Iso Projection (ghost, Esc, noun-first)';
      });

      await recordStep('Text, blocks & links', 'Ribbon › Text, Blocks & Links', 'Verb/Noun-First', async () => {
        await esc();
        await tool('TCASE');
        await clickWorld(30, 0); // a line: rejected with guidance
        assert(/cannot be used here/.test((await summary()).lastLogs.at(-1) ?? ''), 'wrong type explained');
        await clickWorld(6, -36);
        await enter();
        await chip(/^UPPERCASE$/);
        assert((await ents()).some((e) => e.type === 'text' && e.text === 'LASER'), 'Text Case -> LASER');
        await esc();
        await tool('GOTOURL');
        await clickWorld(30, 0);
        await submitCli(page, 'about:blank');
        assert((await summary()).activeCommand?.name === 'GOTOURL', 'unsafe link rejected, still asking');
        await submitCli(page, 'example.com');
        assert((await ents()).find((e) => e.id === L1)?.url === 'https://example.com', 'link normalized to https://example.com');
        await esc();
        await cli('TEXT', '0,-64', 'blåbær kør ×²³µμ⌀');
        await cli('TEXT', '0,-52', 'A©B');
        const supported = (await ents()).find((e) => e.type === 'text' && e.text.startsWith('blåbær'));
        const unsupported = (await ents()).find((e) => e.type === 'text' && e.text === 'A©B');
        assert(supported && unsupported, 'Danish and unsupported text fixtures');
        const originalStrokes = await boxPixels('cad-scene-canvas', 7, -61, 10);
        await tool('TXTEXP');
        await clickWorld(6, -60);
        await clickWorld(6, -48);
        await enter();
        const t = await ents();
        const engraving = t.filter((e) => e.type === 'polyline' && e.vertices.every((p) => p.y >= -64 - supported.height && p.y <= -64 + 1.3 * supported.height));
        const xs = engraving.flatMap((e) => e.vertices.map((p) => p.x));
        // Width of the text as the canvas shows it: the renderer's font sized so its capitals are the text height,
        // measured in this browser.
        const shownWidth = await page.evaluate(({ text, height }) => {
          const ctx = document.createElement('canvas').getContext('2d');
          const family = '"Inter", "Segoe UI", Arial, sans-serif';
          ctx.font = `500 256px ${family}`;
          const cap = ctx.measureText('H').actualBoundingBoxAscent / 256;
          ctx.font = `500 ${(height / cap) * 100}px ${family}`;
          return ctx.measureText(text).width / 100;
        }, { text: supported.text, height: supported.height });
        assert(Math.min(...xs) >= -1e-6 && Math.max(...xs) <= shownWidth * 1.03 && Math.max(...xs) - Math.min(...xs) >= shownWidth * 0.85,
          `TXTEXP engraves in the width the text is shown with (${(Math.max(...xs) - Math.min(...xs)).toFixed(2)} of ${shownWidth.toFixed(2)})`);
        const tops = engraving.map((e) => Math.max(...e.vertices.map((p) => p.y)) + 64);
        assert(tops.some((y) => near(y, supported.height)) && tops.filter((y) => y < 0.75 * supported.height).length > 10,
          'TXTEXP engraves small letters small (ascenders at full height, the rest at x-height)');
        assert(!t.some((e) => e.id === supported.id) && t.some((e) => e.id === unsupported.id),
          'TXTEXP converts Danish text and retains the complete unsupported text');
        assert(t.filter((e) => e.type === 'polyline').length > 15 && /Kept text with unsupported characters \("©"\).*retry/.test(await logLines()),
          'TXTEXP shows how to handle the unchanged text instead of silently engraving a crossed box');
        assert(changedPixels(originalStrokes, await boxPixels('cad-scene-canvas', 7, -61, 10)) > 5,
          'TXTEXP shows the new engraving strokes on the canvas');
        await capture('TXTEXP-engraving');
        await undo();
        await undo();
        await undo();
        // Block the hole -> NCOPY + BURST
        await esc();
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Create Block$/i);
        await page.waitForSelector('[data-testid="block-pick-objects-btn"]', { timeout: 3000 });
        await page.locator('.modal-card input[type="text"]').first().fill('HOLE');
        await page.locator('[data-testid="block-pick-objects-btn"]').click();
        await clickWorld(55, 25);
        await chip(/^Done$/);
        await page.locator('.modal-card button.btn-primary', { hasText: /Create Block/i }).click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await clickRibbonTab(page, 'Power Edit');
        await esc(); // Create Block leaves the new insert selected — clear it to exercise verb-first
        await tool('NCOPY');
        assert((await summary()).activeCommand?.mode === 'SELECT', 'Copy Nested asks for the block first');
        await clickWorld(55, 25);
        await chip(/^Pick objects/);
        await clickWorld(55, 25);
        await physicalEnter();
        assert(await page.getByRole('button', { name: 'In place', exact: true }).isVisible(),
          'N3: In place is available before picking the base point');
        const beforeGhost = await boxPixels('cad-overlay-canvas', 255, 140);
        await clickWorld(50, 25);
        const target = await worldToPagePoint(page, 250, 140);
        await page.mouse.move(target.x, target.y);
        await waitRaf(page);
        assert(/Specify second point/.test(await prompt.innerText()) && await page.locator('.cli-opt-chip').count() === 0,
          'N3: final point prompt shows no stale Pick objects or In place chips');
        assert(changedPixels(beforeGhost, await boxPixels('cad-overlay-canvas', 255, 140)) > 5,
          'N3: the copy is visibly previewed at the destination');
        await capture('NCOPY-destination');
        await clickWorld(250, 140);
        const cp = (await ents()).find((e) => e.type === 'circle' && near(e.radius, 5) && Math.hypot(e.center.x - 250, e.center.y - 140) <= 8);
        assert(
          cp && (await ents()).some((e) => e.type === 'insert'),
          `Copy Nested placed away from the block; block stays: ${JSON.stringify((await ents()).filter((e) => e.type === 'circle' || e.type === 'insert').map((e) => [e.type, e.center ?? e.position]))} ${JSON.stringify((await summary()).lastLogs.slice(-4))}`,
        );
        await undo();
        await tool('BURST');
        await clickWorld(55, 25);
        await enter();
        const b = await ents();
        assert(!b.some((e) => e.type === 'insert') && b.some((e) => e.type === 'circle' && near(e.radius, 5)), 'Burst replaced the block by its circle');
        return 'Text Case (wrong pick explained), Hyperlink (safe), Text to Lines, Copy Nested (ghost), Burst';
      });

      await recordStep('Cleanup tools', 'Ribbon › Cleanup & Scale', 'Whole-drawing with report', async () => {
        await esc();
        const pl = (await ents()).find((e) => e.type === 'polyline' && e.vertices.length === 41);
        assert(pl, 'micro-segment polyline fixture');
        await tool('SIMPLIFYCURVES');
        const simpBefore = await summary();
        assert(simpBefore.activeCommand?.mode === 'SELECT', 'Simplify Curves asks for polylines first (or an explicit Whole drawing)');
        await chip(/^Whole drawing$/);
        const simpPreview = await summary();
        assert(simpPreview.activeCommand?.mode === 'TOL' && simpPreview.docRevision === simpBefore.docRevision,
          'Whole drawing first shows a preview with a tolerance and changes nothing yet');
        const simpPrompt = simpPreview.activeCommand?.prompt ?? '';
        assert(/41 → \d+ points within 0\.05 mm/.test(simpPrompt), `preview prompt shows points before and after: ${simpPrompt}`);
        await esc();
        assert((await summary()).docRevision === simpBefore.docRevision
          && (await ents()).find((e) => e.id === pl.id)?.vertices.length === 41, 'Esc on the preview changes nothing');
        await tool('SIMPLIFYCURVES');
        await chip(/^Whole drawing$/);
        await submitCli(page, '0.1');
        await waitRaf(page);
        assert(/within 0\.1 mm/.test((await summary()).activeCommand?.prompt ?? ''), 'a typed tolerance updates the preview');
        await enter();
        assert((await summary()).docRevision > simpBefore.docRevision, 'Enter applied the previewed simplification');
        const simp = (await ents()).find((e) => e.id === pl.id);
        assert(simp.vertices.length < 10, `Simplify Curves reduced 41 vertices, now ${simp.vertices.length}`);
        await tool('FLATTEN');
        assert(/Nothing to flatten/.test((await summary()).lastLogs.at(-1) ?? ''), 'Flatten Z explains that nothing had Z');
        await tool('PURE2D');
        const pureImports = () => page.evaluate(() => localStorage.getItem('desk2d_pure_2d_imports_v1') === '1');
        assert(!(await pureImports()), 'Keep 2D waits for consent');
        await chip(/^This drawing only$/);
        assert(!(await pureImports()), 'One-time flatten leaves the preference off');
        await tool('PURE2D');
        await chip(/^Also enable pure 2D$/);
        assert(await pureImports(), 'Explicit opt-in keeps imports flat');
        const logs = (await summary()).lastLogs.join(' ');
        assert(/PURE2D: Setting "Enforce pure 2D" is now ON/.test(logs), 'Keep 2D explains the hidden setting');
        await tool('PURE2D');
        await chip(/^Turn Off$/);
        assert(!(await pureImports()), 'Off also clears the preference for subsequent files');
        assert(/now OFF/.test((await summary()).lastLogs.at(-1) ?? ''), 'Keep 2D can be turned off');
        return 'Simplify Curves, Flatten Z message, Keep 2D on/off';
      });

      await recordStep('Calibrate explains protected picks', 'Ribbon › Cleanup & Scale › Calibrate Scale', 'Both selection orders', async () => {
        await esc();
        await cli('GCFIX');
        await clickWorld(70, 0);
        const fixed = (await getActiveDoc(page)).constraints?.some((c) => c.kind === 'fix' && c.entityIds.includes(L1));
        assert(fixed, 'fixture line is held by a Fix constraint');
        await esc();
        const rev = (await summary()).docRevision;
        await tool('CALIBRATE');
        await clickWorld(70, 0);
        assert(/held by a Fix constraint/.test(await logLines()) && /Select objects to scale/.test(await prompt.innerText()),
          'CALIBRATE explains a protected canvas pick and keeps asking for eligible objects');
        assert((await summary()).docRevision === rev, 'CALIBRATE did not change the protected line');
        await capture('CALIBRATE-fix-guidance');
        await selectIds([[70, 0]]);
        assert((await summary()).selectionIds.includes(L1), 'the user selected the fixed line before starting');
        await tool('CALIBRATE');
        assert(/CALIBRATE: Skipped 1 held by a Fix constraint/.test((await summary()).lastLogs.at(-1) ?? '')
          && /Select unlocked objects without a Fix constraint/.test(await logLines())
          && /Select objects to scale/.test(await prompt.innerText()), 'CALIBRATE visibly explains a fixed noun-first pick');
        assert((await summary()).docRevision === rev, 'noun-first CALIBRATE did not change the fixed line');
        await capture('CALIBRATE-fix-noun-first');
        await esc();
        return 'Fix constraint explained in the visible log in both selection orders';
      });

      await recordStep('Edit Spline explains a locked layer', 'Ribbon › Power Modify › Edit Spline', 'Both selection orders', async () => {
        await esc();
        await cli('-LAYER', 'M', 'SPLINE_REF', '');
        await cli('SPLINE', '0,165', '30,185', '60,165', '');
        await cli('LAYLCK', '0,165');
        const doc = await getActiveDoc(page);
        const spline = doc.entities.find((e) => e.type === 'spline' && e.layer === 'SPLINE_REF');
        assert(spline && doc.layers.some((l) => l.name === 'SPLINE_REF' && l.locked), 'locked spline fixture');
        const rev = (await summary()).docRevision;
        const expectGuidance = async () => {
          assert(/SPLINEDIT: The spline is on a locked layer\. Unlock its layer or pick an unlocked spline\./.test((await summary()).lastLogs.at(-1) ?? '')
            && /on a locked layer/.test(await logLines()) && /Click a spline/.test(await prompt.innerText()),
          'SPLINEDIT shows how to continue after a locked pick');
          assert((await summary()).docRevision === rev, 'SPLINEDIT leaves the locked spline untouched');
        };
        await tool('SPLINEDIT');
        await clickWorld(0, 165);
        await expectGuidance();
        await capture('SPLINEDIT-locked-verb-first');
        await selectIds([[0, 165]]);
        assert((await summary()).selectionIds.includes(spline.id), 'the user selected the locked spline before starting');
        await tool('SPLINEDIT');
        await expectGuidance();
        await capture('SPLINEDIT-locked-noun-first');
        await esc();
        return 'Both selection orders show the locked-layer explanation and the way forward';
      });

      await recordStep('Layer changes during Power Edit confirmation', 'Power Edit and Layer Properties Manager', 'Apply uses the current drawing', async () => {
        await cli('-LAYER', 'M', 'PREVIEW_SOURCE', '');
        await cli('SPLINE', 'CV', '-20,145', '30,205', '100,135', '160,195', '220,155', '');
        await cli('LINE', '0,130', '60,130', '');
        const layers = page.getByTestId('layer-manager');
        if (!(await layers.isVisible())) await cli('LAYER');
        const source = layers.locator('.layer-card').filter({ has: page.getByText('PREVIEW_SOURCE', { exact: true }) });
        const curve = (await ents()).find((e) => e.type === 'spline' && e.layer === 'PREVIEW_SOURCE');
        const line = (await ents()).find((e) => e.type === 'line' && e.layer === 'PREVIEW_SOURCE');
        assert(curve?.mode === 'cv' && line, 'editable CV spline and line share the test layer');
        const lock = async () => {
          await source.getByTitle('Lock Layer', { exact: true }).click();
          await waitRaf(page);
          assert(await source.getByTitle('Unlock Layer', { exact: true }).isVisible(), 'the layer is visibly locked');
        };
        const unlock = async () => {
          await source.getByTitle('Unlock Layer', { exact: true }).click();
          await waitRaf(page);
        };
        const fitPreview = async () => {
          await tool('SPLINEDIT');
          await clickWorld(97.5, 167.5);
          await chip(/^Edit as Fit points$/);
        };
        await fitPreview();
        await lock();
        const splineRev = (await summary()).docRevision;
        await chip(/^Apply$/);
        assert(/SPLINEDIT: The spline is on a locked layer/.test((await summary()).lastLogs.at(-1) ?? '')
          && /Unlock its layer or pick an unlocked spline/.test(await logLines())
          && !(await page.locator('.cli-opt-chip', { hasText: /^Apply$/ }).count()),
        'Edit Spline closes the stale preview and explains why Apply did not convert');
        assert((await summary()).docRevision === splineRev && (await ents()).find((e) => e.id === curve.id)?.mode === 'cv',
          'SPLINEDIT leaves the locked spline as control points');
        await capture('SPLINEDIT-lock-after-preview');

        await selectIds([[30, 130]]);
        assert((await summary()).selectionIds.includes(line.id), 'the user preselected the locked line');
        await tool('CALIBRATE');
        assert(/CALIBRATE: Skipped 1 on a locked layer/.test((await summary()).lastLogs.at(-1) ?? '')
          && /Select unlocked objects without a Fix constraint/.test(await logLines())
          && /Select objects to scale/.test(await prompt.innerText()), 'CALIBRATE visibly explains a locked noun-first pick');
        await esc();
        await unlock();
        await selectIds([[30, 130]]);
        await tool('CALIBRATE');
        await cli('0,130', '60,130', '120');
        assert(/Scale 1 selected object by ×2/.test(await prompt.innerText()), 'calibration shows its confirmed scope');
        await lock();
        const scaleRev = (await summary()).docRevision;
        await chip(/^Apply$/);
        assert(/Nothing was scaled.*on (?:a )?locked layers?.*restart Calibrate Scale/.test((await summary()).lastLogs.at(-1) ?? '')
          && /Nothing was scaled/.test(await logLines())
          && !(await page.locator('.cli-opt-chip', { hasText: /^Apply$/ }).count()),
        'Calibrate closes the stale preview and explains how to retry');
        assert((await summary()).docRevision === scaleRev && (await ents()).find((e) => e.id === line.id)?.p2.x === line.p2.x,
          'CALIBRATE did not scale the locked line');
        await capture('CALIBRATE-lock-after-preview');

        await unlock();
        await fitPreview();
        await source.locator('.ltog.danger').click();
        await page.getByTestId('layer-delete-target').selectOption('0');
        await page.getByTestId('layer-delete-move').click();
        await waitRaf(page);
        assert(!(await source.count()), 'the layer has disappeared from the panel');
        const deleteRev = (await summary()).docRevision;
        await chip(/^Apply$/);
        const after = (await ents()).find((e) => e.id === curve.id);
        assert(/spline changed after the preview.*Restart Edit Spline/.test((await summary()).lastLogs.at(-1) ?? '')
          && /spline changed after the preview/.test(await logLines()), 'SPLINEDIT visibly rejects an outdated conversion');
        assert((await summary()).docRevision === deleteRev && after?.layer === '0' && after.mode === 'cv',
          'SPLINEDIT leaves the original spline on layer 0 after its former layer was deleted');
        await capture('SPLINEDIT-layer-deleted-after-preview');
        return 'Protected and reassigned geometry keeps its original shape, with a visible reason and retry instructions';
      });

      await recordStep('Reverse keeps imported splines in place', 'Open public DXF → Select all → Ribbon › Power Modify › Reverse', 'Noun-first + canvas pixels + Undo', async () => {
        // Splines from DXF/DWG have uneven knots: REVERSE must turn the direction around without moving the curve.
        const name = 'r2018-ac1032-curved-hatches';
        await page.setInputFiles('[data-testid="file-open-input"]', path.resolve(`test-lab/corpus/public/dxf/${name}.dxf`));
        await page.locator(`.doc-tab.active[title^="${name}"]`).waitFor();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0);
        await esc();
        await cli('ZE');
        const before = (await ents()).filter((e) => e.type === 'spline');
        assert(before.length > 0 && before.every((e) => e.mode === 'cv' && e.knots?.length), 'the public file has CV splines with knots');
        const scene = page.getByTestId('cad-scene-canvas');
        const snap = (key) => scene.evaluate((c, k) => {
          window[k] = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        }, key);
        const diff = () => page.evaluate(() => {
          const a = window.__rsBefore;
          const b = window.__rsAfter;
          let changed = 0;
          let ink = 0;
          for (let i = 0; i < a.length; i += 4) {
            if (Math.abs(a[i] - a[0]) + Math.abs(a[i + 1] - a[1]) + Math.abs(a[i + 2] - a[2]) > 50) ink++;
            if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 50) changed++;
          }
          return { changed, ink };
        });
        await waitRaf(page);
        await snap('__rsBefore');
        await cli('SELECTALL');
        await clickRibbonTab(page, 'Power Edit');
        await tool('REVERSE');
        assert(/REVERSE: Reversed direction on \d+ object/.test((await summary()).lastLogs.join('\n')), 'REVERSE reports what it reversed');
        await esc();
        await waitRaf(page);
        await waitRaf(page);
        await snap('__rsAfter');
        const { changed, ink } = await diff();
        await capture('REVERSE-imported-spline');
        assert(ink > 500 && changed <= Math.max(10, ink * 0.002), `REVERSE moved the drawn curve: ${changed} of ${ink} drawn pixels changed`);
        const after = (await ents()).filter((e) => e.type === 'spline');
        for (const sp of before) {
          const r = after.find((e) => e.id === sp.id);
          const n = sp.points.length - 1;
          assert(r && r.points.every((p, i) => near(p.x, sp.points[n - i].x, 1e-9) && near(p.y, sp.points[n - i].y, 1e-9)),
            'REVERSE turned the spline around');
          const used = sp.points.length + Math.max(1, Math.min(Math.round(sp.degree ?? 3), n)) + 1;
          const s = sp.knots[0] + sp.knots[used - 1];
          assert(r.knots.slice(0, used).every((k, i) => near(k, s - sp.knots[used - 1 - i], 1e-9)), 'REVERSE mirrored the knots with the points');
        }
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = (await ents()).filter((e) => e.type === 'spline');
        assert(before.every((sp) => JSON.stringify(undone.find((e) => e.id === sp.id)) === JSON.stringify(sp)), 'Undo gives the original splines back');
        return `${before.length} imported spline(s) reversed with mirrored knots; ${changed} of ${ink} drawn pixels changed; Undo restored them`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
