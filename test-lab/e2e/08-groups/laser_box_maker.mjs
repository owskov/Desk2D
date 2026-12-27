/**
 * Suite 08 group section (8.G) for the graduated group `laser_box_maker` (FINGERBOX finger-joint box generator).
 * Mouse-first: Ribbon Output -> Box Maker, live preview, actionable invalid values (no dead end), canvas placement
 * with ghost + click, Esc back to the dialog with the values kept, one Undo for all plates, open box (5 plates),
 * straight into 2D Nesting, and the Danish dialog. Synthetic geometry only.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const COMMANDS = ['FINGERBOX'];

async function waitForState(page, fn, arg, what) {
  try {
    await page.waitForFunction(fn, arg, { timeout: 5000 });
  } catch {
    const st = await page.evaluate(() => {
      const s = window.__DESK2D_TEST__.getStateSummary();
      return { cmd: s.activeCommand, sel: s.selectionIds.length, logs: s.lastLogs.slice(-3) };
    });
    throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(st)}`);
  }
}

async function runWorkflow(ctx, page) {
  const { assert, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd, submitCli } = ctx;
  const evidenceDir = process.env.FINGERBOX_REVIEW_DIR;
  const screenshot = async (label) => {
    if (!evidenceDir) return;
    await fs.mkdir(evidenceDir, { recursive: true });
    await page.screenshot({ path: path.join(evidenceDir, `${page.viewportSize().width}-${label.replace(/[^\w-]+/g, '-')}.png`) });
  };
  const recordStep = (label, entry, mode, action) => ctx.recordStep(label, entry, mode, async () => {
    const result = await action();
    await screenshot(label);
    return result;
  });
  const dialog = () => page.locator('.modal-card');
  const field = (re) => dialog().getByLabel(re);
  const polys = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline');
  const waitForCommand = (name) => waitForState(page, (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name, `${name} to start`);
  const waitForNoCommand = () => waitForState(page, () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, 'the command to finish');
  const waitForNoModal = () => page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
  const openBoxMaker = async () => {
    await page.keyboard.press('Escape');
    await clickRibbonTab(page, 'Output');
    await clickRibbonTool(page, /^Box Maker$/i);
    await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
  };
  const bbox = (ents) => {
    const v = ents.flatMap((e) => e.vertices);
    return { minX: Math.min(...v.map((p) => p.x)), minY: Math.min(...v.map((p) => p.y)), maxX: Math.max(...v.map((p) => p.x)), maxY: Math.max(...v.map((p) => p.y)) };
  };
  // Every plate name must sit inside its own plate and never overlap another name (User Test r1 B1).
  const labelsFit = () => page.evaluate(() => {
    const groups = [...document.querySelectorAll('.modal-card .fbox-preview svg g')];
    const boxes = groups.map((g) => ({ plate: g.querySelector('path').getBBox(), label: g.querySelector('text').getBBox(), name: g.querySelector('text').textContent }));
    const bad = [];
    for (const b of boxes) {
      const tol = 1e-6 * Math.max(b.plate.width, b.plate.height);
      if (b.label.x < b.plate.x - tol || b.label.y < b.plate.y - tol || b.label.x + b.label.width > b.plate.x + b.plate.width + tol || b.label.y + b.label.height > b.plate.y + b.plate.height + tol) bad.push(`${b.name} outside its plate`);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].label, c = boxes[j].label;
      if (a.x < c.x + c.width && c.x < a.x + a.width && a.y < c.y + c.height && c.y < a.y + a.height) bad.push(`${boxes[i].name} overlaps ${boxes[j].name}`);
    }
    return { count: boxes.length, bad };
  });
  const clicks = {};

  await startBlankViaRibbon(page);
  await submitCli(page, 'ZOOM');
  await submitCli(page, 'W');
  await submitCli(page, '-50,-50');
  await submitCli(page, '450,350');
  await page.keyboard.press('Escape');
  await waitRaf(page);

  // 1. Ribbon -> dialog with a live preview of 6 plates; no X/Y fields; no disabled-only CTA.
  await recordStep('FINGERBOX open', 'Ribbon Output -> Box Maker', 'Verb-first (0 selection) + live preview', async () => {
    await openBoxMaker();
    const title = await dialog().locator('.modal-header h3').innerText();
    assert(/Finger-Joint Box/i.test(title), `Unexpected dialog title "${title}"`);
    const plates = await dialog().locator('.fbox-preview svg path.fbox-plate').count();
    assert(plates === 6, `Preview should show 6 plates with lid, got ${plates}`);
    const labels = await dialog().locator('label').allTextContents();
    assert(!labels.some((t) => /^\s*(Insert |Position )?[XY]\s*[:=]?\s*$/i.test(t)), `Dialog asks for raw X/Y: ${labels.join(' | ')}`);
    const dead = await inspectOpenModalForDeadEnd(page);
    assert(!dead.isDeadEnd, `FINGERBOX opened a dead-end modal: ${JSON.stringify(dead)}`);
    const summary = await dialog().locator('.fbox-summary').innerText();
    assert(/106 × 86 × 56/.test(summary) && /100 × 80 × 50/.test(summary), `Summary sizes wrong: ${summary}`);
    clicks.open = 2;
    return 'Output -> Box Maker (2 clicks): preview with 6 plates, outside 106 × 86 × 56 / inside 100 × 80 × 50';
  });

  // 2. Invalid value: preview says what to change; Place jumps to the field; the dialog never dead-ends.
  await recordStep('FINGERBOX invalid', 'Box Maker dialog', 'Actionable error + 1-click fix', async () => {
    await field(/^Height \(Z\)/).fill('0');
    await page.waitForSelector('.modal-card .fbox-error', { timeout: 3000 });
    const msg = await dialog().locator('.fbox-error').first().innerText();
    assert(/Height \(Z\).*greater than 0/i.test(msg), `Error message not actionable: "${msg}"`);
    assert((await dialog().locator('.fbox-preview svg').count()) === 0, 'Invalid values must not show a stale preview');
    assert((await field(/^Height \(Z\)/).getAttribute('aria-invalid')) === 'true', 'Invalid field not marked aria-invalid');
    await dialog().locator('.modal-footer .btn-primary').click();
    await waitRaf(page);
    assert((await dialog().count()) === 1, 'Place with an invalid value must keep the dialog open');
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '');
    assert(/^Height \(Z\)/.test(focused), `Place did not move focus to the invalid field (focus on "${focused}")`);
    assert((await polys()).length === 0, 'Invalid box placed geometry');
    // Outside size smaller than the walls: message names the minimum.
    await field(/^Height \(Z\)/).fill('50');
    await dialog().getByLabel(/Outside size/).check();
    await field(/^Width \(X\)/).fill('5');
    const outerMsg = await dialog().locator('.fbox-error').first().innerText();
    assert(/more than 6 mm/.test(outerMsg) && /Inside size/.test(outerMsg), `Outer-size message unclear: "${outerMsg}"`);
    await dialog().getByLabel(/Inside size/).check();
    await field(/^Width \(X\)/).fill('100');
    await page.waitForSelector('.modal-card .fbox-preview svg', { timeout: 3000 });
    return 'Height 0 -> red field + "enter a value greater than 0", no preview; Place focuses Height; outside width 5 -> "more than 6 mm … or choose Inside size"';
  });

  // 3. Place on canvas: ghost follows the mouse; one click places 6 closed plates at the click, selected.
  let placedIds = [];
  await recordStep('FINGERBOX place', 'Box Maker -> Place on Canvas', 'Canvas placement with ghost', async () => {
    await field(/^Kerf/).fill('0.2');
    await dialog().locator('.modal-footer .btn-primary', { hasText: /Place on Canvas/i }).click();
    await waitForCommand('PLACEENTITIES');
    assert((await dialog().count()) === 0, 'Dialog must close while placing on the canvas');
    const hover = await worldToPagePoint(page, 120, 90);
    await page.mouse.move(hover.x, hover.y);
    await waitRaf(page);
    await screenshot('FINGERBOX-ghost');
    const target = await worldToPagePoint(page, 40, 30);
    await page.mouse.move(target.x, target.y);
    await page.mouse.click(target.x, target.y);
    await waitRaf(page);
    const placed = await polys();
    assert(placed.length === 6 && placed.every((p) => p.closed), `Expected 6 closed plates, got ${placed.length}`);
    const b = bbox(placed);
    assert(Math.abs(b.minX - 40) < 2 && Math.abs(b.minY - 30) < 2, `Plates not placed at the click: ${JSON.stringify(b)}`);
    const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(sel.length === 6, `Placed plates should stay selected for NEST, got ${sel.length}`);
    assert((await dialog().count()) === 0, 'A modal covers the placed plates');
    placedIds = placed.map((p) => p.id);
    clicks.place = 2;
    return `Place on Canvas -> click (2 clicks): 6 closed polylines, sheet ${Math.round(b.maxX - b.minX)} × ${Math.round(b.maxY - b.minY)} at the click, selected`;
  });

  // 3b. Stamping (AGENTS.md §7.2): placement stays active for another copy; R turns the ghost 90°; Done ends;
  //     each copy is its own Undo step.
  await recordStep('FINGERBOX stamp', 'Placement continues -> R -> click -> Done', 'Continuous stamping + rotate 90°', async () => {
    const st = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand);
    assert(st?.name === 'PLACEENTITIES', `Placement should continue for another copy, got ${JSON.stringify(st)}`);
    const prompt = await page.locator('.cli-input-row').innerText();
    assert(/another copy/i.test(prompt) && /R rotates 90°/.test(prompt), `Stamping prompt unclear: "${prompt}"`);
    const chips = (await page.locator('.cli-opt-chip').allTextContents()).map((t) => t.trim());
    assert(chips.includes('Rotate 90°') && chips.includes('Done'), `Stamping choices missing: ${chips.join(', ')}`);
    const first = bbox(await polys());
    const hover = await worldToPagePoint(page, 300, 30);
    await page.mouse.move(hover.x, hover.y);
    await page.keyboard.press('r');
    await waitRaf(page);
    await page.mouse.move(hover.x + 2, hover.y);
    await waitRaf(page);
    await screenshot('FINGERBOX-stamp-rotated-ghost');
    await page.mouse.click(hover.x, hover.y);
    await waitRaf(page);
    const all = await polys();
    assert(all.length === 12 && all.every((p) => p.closed), `Second copy should add 6 closed plates, have ${all.length}`);
    assert(new Set(all.map((p) => p.id)).size === 12, 'Stamped copies reuse entity ids');
    const copy = bbox(all.filter((p) => !placedIds.includes(p.id)));
    const near = (a, c) => Math.abs(a - c) < 0.5;
    assert(near(copy.maxX - copy.minX, first.maxY - first.minY) && near(copy.maxY - copy.minY, first.maxX - first.minX), `R did not turn the copy 90°: ${JSON.stringify(copy)}`);
    assert(Math.abs(copy.minX - 300) < 5 && Math.abs(copy.minY - 30) < 5, `Turned copy should keep its lower-left corner at the click: ${JSON.stringify(copy)}`);
    await page.locator('.cli-opt-chip', { hasText: /^Done$/ }).click();
    await waitForNoCommand();
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    const left = await polys();
    assert(left.length === 6 && left.every((p) => placedIds.includes(p.id)), `One Undo should remove only the second copy, ${left.length} left`);
    clicks.stamp = 3;
    return 'Placement stays active ("Click to place another copy … R rotates 90° · Enter or Esc ends", chips Rotate 90° / Done); R turns the ghost; click adds a rotated copy with new ids; Done ends; one Undo removes only that copy';
  });

  // 4. One Undo removes all plates; Redo brings them back.
  await recordStep('FINGERBOX undo', 'Ctrl+Z / Ctrl+Y', 'Undo whole operation', async () => {
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert((await polys()).length === 0, 'One Undo did not remove all plates');
    await page.keyboard.press('Control+Y');
    await waitRaf(page);
    const back = await polys();
    assert(back.length === 6 && back.every((p) => placedIds.includes(p.id)), 'Redo did not restore the 6 plates');
    return 'Ctrl+Z removes all 6 plates in one step, Ctrl+Y restores them';
  });

  // 5. Straight into 2D Nesting: the placed plates are detected as 6 parts and nest.
  await recordStep('FINGERBOX -> NEST', 'Ribbon Output -> 2D Nesting', 'Whole drawing (the placed plates)', async () => {
    // Nothing else is in the drawing, so NEST takes exactly the 6 plates.
    await page.keyboard.press('Escape');
    await clickRibbonTool(page, /^2D Nesting$/i);
    await page.waitForSelector('.nest-header-meta', { timeout: 6000 });
    const meta = await page.locator('.nest-header-meta').innerText();
    assert(/6 part\(s\) detected/i.test(meta), `NEST should detect the 6 plates, got "${meta}"`);
    await page.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="nest-apply-btn"]');
      return btn && !btn.disabled && /Apply 6 Part/i.test(btn.textContent || '');
    }, null, { timeout: 15000 });
    await page.locator('[data-testid="nest-apply-btn"]').click();
    await waitForNoModal();
    await waitRaf(page);
    const nested = (await polys()).filter((p) => p.nestedOutput);
    assert(nested.length === 6, `Expected 6 nested plates, got ${nested.length}`);
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert((await polys()).filter((p) => p.nestedOutput).length === 0, 'Undo after NEST left nested copies');
    return '2D Nesting detects 6 parts and nests all 6; Undo removes the nested copies';
  });

  // 6. Esc during placement returns to the dialog with the typed values; nothing is placed.
  await recordStep('FINGERBOX Esc', 'Box Maker -> Place -> Esc', 'Esc keeps values, no orphan', async () => {
    const before = (await polys()).length;
    await openBoxMaker();
    await field(/^Width \(X\)/).fill('120');
    await dialog().getByLabel(/With lid/).uncheck();
    const open = await dialog().locator('.fbox-preview svg path.fbox-plate').count();
    assert(open === 5, `Open box preview should show 5 plates, got ${open}`);
    await dialog().locator('.modal-footer .btn-primary').click();
    await waitForCommand('PLACEENTITIES');
    await page.keyboard.press('Escape');
    await waitForNoCommand();
    await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
    const kept = await field(/^Width \(X\)/).inputValue();
    assert(kept === '120', `Esc lost the typed width: "${kept}"`);
    assert(!(await dialog().getByLabel(/With lid/).isChecked()), 'Esc lost the open-box choice');
    assert((await polys()).length === before, 'Esc during placement left orphan plates');
    // Place the open box: 5 plates.
    await dialog().locator('.modal-footer .btn-primary').click();
    await waitForCommand('PLACEENTITIES');
    const target = await worldToPagePoint(page, 400, 320);
    await page.mouse.click(target.x, target.y);
    await waitRaf(page);
    await page.keyboard.press('Escape'); // after a placed copy, Esc ends placement (nothing is undone)
    await waitForNoCommand();
    const added = (await polys()).length - before;
    assert(added === 5, `Open box should add 5 plates, added ${added}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert((await polys()).length === before, 'One Undo did not remove the open box');
    clicks.escape = 3;
    return 'Esc while placing -> back in the dialog with width 120 and "open box" kept, nothing placed; open box places 5 plates; one Undo removes them';
  });

  // 7. Danish UI: dialog title, fields and preview labels are Danish.
  await recordStep('FINGERBOX Danish', 'LANGUAGE da -> Eksport -> Æskegenerator', 'Localised dialog', async () => {
    await submitCli(page, 'LANGUAGE da');
    await page.keyboard.press('Escape');
    await clickRibbonTab(page, 'Eksport');
    await clickRibbonTool(page, /^Æskegenerator$/i);
    await page.waitForSelector('.modal-card .fbox-preview svg', { timeout: 4000 });
    const title = await dialog().locator('.modal-header h3').innerText();
    assert(/Æske med fingersamlinger/.test(title), `Danish title missing: "${title}"`);
    const labelsText = (await dialog().locator('.fbox-grid label').allTextContents()).join(' | ');
    assert(/Materialetykkelse/.test(labelsText) && /Fingerbredde/.test(labelsText), `Danish field labels missing: ${labelsText}`);
    // The session kept the open box from step 6; ticking the Danish lid box brings the lid plate back.
    await dialog().getByLabel(/Med låg/i).check();
    await page.waitForFunction(() => document.querySelectorAll('.modal-card .fbox-plate').length === 6, null, { timeout: 4000 });
    const plateLabels = (await dialog().locator('.fbox-plate-label').allTextContents()).join(',');
    assert(/Bund/.test(plateLabels) && /Låg/.test(plateLabels), `Danish plate labels missing: ${plateLabels}`);
    const daFit = await labelsFit();
    assert(daFit.count === 6 && daFit.bad.length === 0, `Danish plate labels do not fit: ${daFit.bad.join('; ')}`);
    // Danish placement prompt and choices (User Test r2 S1).
    await dialog().locator('.modal-footer .btn-primary').click();
    await waitForCommand('PLACEENTITIES');
    const daPrompt = await page.locator('.cli-input-row').innerText();
    assert(/Klik for at placere/.test(daPrompt) && /R drejer 90°/.test(daPrompt), `Danish placement prompt missing: "${daPrompt}"`);
    const daChips = (await page.locator('.cli-opt-chip').allTextContents()).map((t) => t.trim());
    assert(daChips.includes('Rotér 90°') && daChips.includes('‹ Tilbage til dialogen') && daChips.includes('Annuller'), `Danish placement choices: ${daChips.join(', ')}`);
    await page.locator('.cli-opt-chip', { hasText: 'Tilbage til dialogen' }).click();
    await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
    await page.keyboard.press('Escape');
    await waitForNoModal();
    await submitCli(page, 'LANGUAGE en');
    return 'Danish: "Æske med fingersamlinger (laser / CNC)", Materialetykkelse, Fingerbredde, plates Bund/Låg';
  });

  // 8. Inch drawing: starts from inch defaults (not 100 mm values as 100 in), labels fit small plates,
  //    and the kerf warning names a typical range in inches (User Test r1 B1/B2).
  await recordStep('FINGERBOX inches', 'UNITSWITCH in -> Output -> Box Maker', 'Imperial drawing', async () => {
    await submitCli(page, 'UNITSWITCH');
    await submitCli(page, 'in');
    await page.keyboard.press('Escape');
    assert((await getActiveDoc(page)).settings.units === 'in', 'UNITSWITCH did not switch the drawing to inches');
    await openBoxMaker();
    const w0 = await field(/^Width \(X\) \(in\)/).inputValue();
    assert(w0 === '4', `Inch drawing should start from the 4 in default width, got "${w0}"`);
    await field(/^Kerf/).fill('0.05');
    await page.waitForSelector('.modal-card .fbox-warning', { timeout: 3000 });
    const warn = (await dialog().locator('.fbox-warning').allTextContents()).join(' | ');
    assert(/typical is 0\.002–0\.0118 in/.test(warn), `Kerf warning range not in inches: "${warn}"`);
    const fit = await labelsFit();
    assert(fit.count === 6 && fit.bad.length === 0, `Inch plate labels do not fit: ${fit.bad.join('; ')}`);
    await screenshot('FINGERBOX inches dialog');
    await dialog().locator('[data-cancel]').click();
    await waitForNoModal();
    await submitCli(page, 'UNITSWITCH');
    await submitCli(page, 'mm');
    await page.keyboard.press('Escape');
    return 'Inch drawing: dialog starts at 4 × 3 × 2 in, plate labels fit inside their plates, kerf 0.05 in warns "typical is 0.002–0.0118 in"';
  });

  await page.keyboard.press('Escape');
  return clicks;
}

export default {
  id: 'laser_box_maker',
  title: 'FINGERBOX: Ribbon button, live preview, actionable invalid values, ghost placement, Esc keeps values, one Undo, open box, NEST, Danish',
  commands: COMMANDS,
  async run(ctx) {
    const width = Number(process.env.FINGERBOX_REVIEW_WIDTH);
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false, viewport: { width: width || 1366, height: width === 1920 ? 1080 : 768 } });
    try {
      await runWorkflow(ctx, page);
      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
