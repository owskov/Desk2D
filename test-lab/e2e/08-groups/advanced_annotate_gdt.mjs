/**
 * Suite 08 group section (8.G) for the preview group `advanced_annotate_gdt` (Tables, GD&T, Fields & Styles).
 * Test cases follow the group's internal review checklist; see 08-groups/README.md for the contract.
 */


const activeCmd = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand ?? null);

/** `mode` = 'SELECT' waits for the verb-first pick step (step -1). */
async function waitForCommand(page, name, mode) {
  await page.waitForFunction(
    ([n, m]) => {
      const c = window.__DESK2D_TEST__.getStateSummary().activeCommand;
      return c?.name === n && (!m || c.step === -1);
    },
    [name, mode],
    { timeout: 4000 },
  );
}

async function waitForNoCommand(page) {
  await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 4000 });
}

async function clickDone(page) {
  await page.locator('.cli-opt-chip', { hasText: /^Done$/i }).first().click();
}

async function runWorkflow(ctx, page) {
  const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
  const clickWorld = async (x, y) => {
    const p = await worldToPagePoint(page, x, y);
    await page.mouse.click(p.x, p.y);
    await waitRaf(page);
  };
  const countType = async (type) => (await getActiveDoc(page)).entities.filter((e) => e.type === type).length;
  const clicks = {};

  await startBlankViaRibbon(page);
  await submitCli(page, 'RECTANG');
  await submitCli(page, '0,0');
  await submitCli(page, '100,60');
  await submitCli(page, 'DIMLINEAR');
  await submitCli(page, '0,0');
  await submitCli(page, '100,0');
  await submitCli(page, '50,-10');
  await submitCli(page, 'DIMLINEAR');
  await submitCli(page, '0,0');
  await submitCli(page, '60,0');
  await submitCli(page, '30,-13');
  await submitCli(page, 'ZOOM');
  await submitCli(page, 'W');
  await submitCli(page, '-60,-60');
  await submitCli(page, '260,160');
  await page.keyboard.press('Escape');
  await waitRaf(page);
  assert((await countType('dimension')) === 2, 'Annotate setup: expected 2 linear dimensions');

  // A. RAPPORT 2.8 — real NumberInput in a dialog keeps minus, decimal point and Danish decimal comma.
  await recordStep('Number fields (minus / decimal)', 'Ribbon Home -> Array dialog', 'Keyboard in modal', async () => {
    await clickRibbonTab(page, 'Home');
    await clickRibbonTool(page, /^Array$/i);
    await waitForCommand(page, 'ARRAY');
    await clickWorld(100, 30);
    await clickDone(page);
    await page.waitForSelector('.modal-card', { timeout: 4000 });
    const rowSp = page.locator('.modal-card label', { hasText: /^Row Spacing/ }).locator('input');
    const colSp = page.locator('.modal-card label', { hasText: /^Column Spacing/ }).locator('input');
    const typeInto = async (loc, text) => {
      await loc.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.type(text);
      return loc.inputValue();
    };
    const typedNeg = await typeInto(rowSp, '-88');
    const typedDot = await typeInto(colSp, '0.1');
    assert(typedNeg === '-88', `Row spacing lost the minus sign while typing: "${typedNeg}"`);
    assert(typedDot === '0.1', `Column spacing lost the decimal point while typing: "${typedDot}"`);
    const typedComma = await typeInto(colSp, '-12,5');
    assert(typedComma === '-12,5', `Danish decimal comma was rewritten while typing: "${typedComma}"`);
    await rowSp.click();
    const blurred = await colSp.inputValue();
    assert(blurred === '-12.5', `Decimal comma should normalise to -12.5 on blur, got "${blurred}"`);
    await page.locator('.modal-card .modal-footer button', { hasText: /^Cancel$/i }).click();
    await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    return 'Typed -88, 0.1 and -12,5 into real dialog number fields without losing characters';
  });

  await clickRibbonTab(page, 'Annotate');

  // B. GD&T frame: dialog has no X/Y, places on the canvas with a leader (tip click + placement click).
  await recordStep('GD&T frame on canvas', 'Ribbon Annotate -> GD&T Tol', 'Canvas placement + leader', async () => {
    const before = await countType('tolerance');
    await clickRibbonTool(page, /^GD&T Tol$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const labels = await page.locator('.modal-card label').allTextContents();
    assert(!labels.some((t) => /^\s*(X|Y|Position X|Position Y)\b/.test(t)), `TOLERANCE dialog still asks for X/Y: ${labels.join(' | ')}`);
    await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
    await waitForCommand(page, 'PLACEENTITIES');
    assert((await page.locator('.modal-card').count()) === 0, 'TOLERANCE dialog must close while placing');
    await clickWorld(100, 30); // leader tip on the right edge
    await clickWorld(150, 90); // frame position
    await waitForNoCommand(page);
    const doc = await getActiveDoc(page);
    const tol = doc.entities.filter((e) => e.type === 'tolerance');
    assert(tol.length === before + 1, 'GD&T frame was not placed');
    const p = tol[tol.length - 1].position;
    assert(Math.hypot(p.x - 150, p.y - 90) < 3, `GD&T frame not at the clicked point: ${JSON.stringify(p)}`);
    assert(doc.entities.some((e) => e.type === 'leader'), 'GD&T frame leader missing');
    clicks.tolerance = 4; // button, Place on Canvas, tip, position
    return 'GD&T Tol -> Place on Canvas -> tip click -> frame click (4 clicks), frame + leader at the clicked points';
  });

  // C. Field and Table: no X/Y, placed with a click.
  await recordStep('Field & Table on canvas', 'Ribbon Annotate -> Field / Table', 'Canvas placement', async () => {
    const entBefore = (await getActiveDoc(page)).entities.length;
    await clickRibbonTool(page, /^Field$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
    await waitForCommand(page, 'PLACEENTITIES');
    await clickWorld(-40, 100);
    await waitForNoCommand(page);
    const afterField = (await getActiveDoc(page)).entities.length;
    assert(afterField > entBefore, 'FIELD placement added nothing');

    const tablesBefore = await countType('table');
    await clickRibbonTool(page, /^Table$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const tLabels = await page.locator('.modal-card label').allTextContents();
    assert(!tLabels.some((t) => /^\s*(Insert )?[XY]\b/.test(t)), `TABLE dialog still asks for X/Y: ${tLabels.join(' | ')}`);
    await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
    await waitForCommand(page, 'PLACEENTITIES');
    await clickWorld(160, 0);
    await waitForNoCommand(page);
    assert((await countType('table')) === tablesBefore + 1, 'TABLE placement failed');

    // Esc while the ghost is shown places nothing; one Undo removes a placed table.
    await clickRibbonTool(page, /^Table$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    await page.locator('.modal-card button.btn-primary', { hasText: /Place on Canvas/i }).click();
    await waitForCommand(page, 'PLACEENTITIES');
    await page.keyboard.press('Escape');
    await waitForNoCommand(page);
    assert((await countType('table')) === tablesBefore + 1, 'Esc during TABLE placement left an orphan table');
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    assert((await countType('table')) === tablesBefore, 'One Undo did not remove the placed table');
    await page.keyboard.press('Control+Y');
    await waitRaf(page);
    clicks.field = 3;
    clicks.table = 3;
    return 'Field and Table: button -> Place on Canvas -> click (3 clicks each); Esc leaves no orphan, one Undo reverts';
  });

  // D. Verb-first DIMSPACE (0 selection): pick both dims on the canvas, Done.
  await recordStep('Verb-first DIMSPACE', 'Ribbon Annotate -> DimSpace (0 selected)', 'Mouse-Driven Verb-First', async () => {
    await page.keyboard.press('Escape');
    const before = JSON.stringify((await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension'));
    await clickRibbonTool(page, /^DimSpace$/i);
    await waitForCommand(page, 'DIMSPACE', 'SELECT');
    await clickWorld(80, -10);
    await clickWorld(20, -13);
    await clickDone(page);
    await waitForNoCommand(page);
    const after = JSON.stringify((await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension'));
    assert(after !== before, 'DIMSPACE did not move the picked dimensions');
    clicks.dimspace = 4;
    return 'DimSpace with nothing selected -> pick 2 dims -> Done (4 clicks), dimensions re-spaced';
  });

  // E. Verb-first QDIM with ghost placement.
  await recordStep('Verb-first QDIM', 'Ribbon Annotate -> QuickDim (0 selected)', 'Mouse-Driven Verb-First + ghost', async () => {
    await page.keyboard.press('Escape');
    const before = await countType('dimension');
    await clickRibbonTool(page, /^QuickDim$/i);
    await waitForCommand(page, 'QDIM', 'SELECT');
    await clickWorld(50, 60);
    await clickDone(page);
    await page.waitForFunction(() => {
      const c = window.__DESK2D_TEST__.getStateSummary().activeCommand;
      return c?.name === 'QDIM' && c.step !== -1;
    }, null, { timeout: 4000 });
    await clickWorld(50, 80);
    await waitForNoCommand(page);
    assert((await countType('dimension')) > before, 'QDIM added no dimensions');
    return 'QuickDim -> pick edge -> Done -> place (4 clicks)';
  });

  // F. DIMAUTOSPACE runs on the drawing and leaves no blocking UI.
  await recordStep('DIMAUTOSPACE', 'Ribbon Annotate -> Auto Space', 'One-click', async () => {
    await page.keyboard.press('Escape');
    await clickRibbonTool(page, /^Auto Space$/i);
    await waitRaf(page);
    const modal = await inspectOpenModalForDeadEnd(page);
    assert(!modal.open, 'DIMAUTOSPACE must not open a modal');
    const cmd = await activeCmd(page);
    assert(!cmd, `DIMAUTOSPACE left a command running: ${cmd?.name}`);
    return 'Auto Space ran in one click without a modal';
  });

  // G. SECTIONSTYLE: save style, pick objects on canvas (escape hatch), Assign & Close.
  await recordStep('Section style assign', 'Ribbon Annotate -> Section Style (0 selected)', 'Modal + canvas pick', async () => {
    await page.keyboard.press('Escape');
    await clickRibbonTool(page, /^Section Style$/i);
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    const dead = await inspectOpenModalForDeadEnd(page);
    assert(!dead.deadEnd, `Section Style dialog is a dead end: ${JSON.stringify(dead)}`);
    await page.locator('.modal-card button', { hasText: /Save Section Style/i }).click();
    await page.locator('.modal-card button', { hasText: /Select Objects on Canvas/i }).click();
    await waitForCommand(page, 'SECTIONSTYLE', 'SELECT');
    await clickWorld(0, 30);
    await clickDone(page);
    await page.waitForSelector('.modal-card', { timeout: 4000 });
    await page.locator('.modal-card button', { hasText: /Assign & Close/i }).first().click();
    await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    const doc = await getActiveDoc(page);
    assert(doc.entities.some((e) => e.type === 'polyline' && e.sectionStyleId), 'Section style was not assigned to the rectangle');
    clicks.sectionstyle = 6;
    return 'Section Style -> Save -> Select on Canvas -> pick -> Done -> Assign & Close (6 clicks)';
  });

  await page.keyboard.press('Escape');
  return clicks;
}

export default {
  id: 'advanced_annotate_gdt',
  title: 'Number fields, canvas placement of GD&T/Field/Table (Esc + Undo), verb-first DIMSPACE/QDIM, DIMAUTOSPACE, Section Style pick',
  commands: ['TABLE', 'TOLERANCE', 'FIELD', 'QDIM', 'DIMSPACE', 'DIMAUTOSPACE', 'SECTIONSTYLE'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage();
    try {
      await runWorkflow(ctx, page);
      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
