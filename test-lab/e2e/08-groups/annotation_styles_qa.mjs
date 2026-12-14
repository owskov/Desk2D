/**
 * Suite 08 group section (8.G) for `annotation_styles_qa` (Text Styles, Dim Styles & Spell Check).
 * Verifies modeless ToolDock panels, Settings -> Edit Dimension Styles link (single source of truth),
 * live canvas updates, Damerau/workshop spell suggestions (MOUNTNG -> MOUNTING, DIMENSONS -> DIMENSIONS,
 * EGDES -> EDGES), canvas zoom/locate, persistent custom dictionary, and Esc/Undo.
 */

const COMMANDS = ['STYLE', 'DIMSTYLE', 'SPELL'];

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

async function waitForNoModal(page) {
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
}

async function waitForNoToolPanel(page) {
  await page.waitForFunction(() => !document.querySelector('[data-tool-panel]'), null, { timeout: 3000 });
}

async function clickChip(page, labelRe) {
  const chip = page.locator('.cli-opt-chip', { hasText: labelRe }).first();
  await chip.waitFor({ timeout: 4000 });
  await chip.click();
}

async function runAnnotationStylesQaGroup(ctx, page) {
  const {
    assert, recordStep, waitRaf,
    clickRibbonTab, clickRibbonTool, startBlankViaRibbon,
    getActiveDoc, submitCli,
    worldToPagePoint,
  } = ctx;

  const cli = async (...inputs) => {
    for (const s of inputs) await submitCli(page, s);
  };
  const clickWorld = async (wx, wy) => {
    const pt = await worldToPagePoint(page, wx, wy);
    await page.mouse.click(pt.x, pt.y);
    await waitRaf(page);
  };
  const ents = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);
  const annotate = () => clickRibbonTab(page, 'annotate');

  const watchRenderedText = () => page.evaluate(() => {
    window.__stylesQaDrawnText = [];
    for (const canvas of document.querySelectorAll('[data-testid="cad-scene-canvas"]')) {
      const ctx = canvas.getContext('2d');
      if (ctx.__stylesQaHooked) continue;
      ctx.__stylesQaHooked = true;
      const fillText = ctx.fillText.bind(ctx);
      ctx.fillText = (...args) => {
        window.__stylesQaDrawnText.push({ label: String(args[0]), font: ctx.font });
        window.__stylesQaDrawnText = window.__stylesQaDrawnText.slice(-600);
        fillText(...args);
      };
    }
  });
  const renderedText = () => page.evaluate(() => window.__stylesQaDrawnText ?? []);

  // Build a clean test drawing with dimensions and workshop annotations containing real typos.
  await startBlankViaRibbon(page);
  await cli(
    'RECTANG', '0,0', '100,60',
    'DIMLINEAR', '0,0', '100,0', '50,-14',
    'TEXT', '10,80', 'EGDES',
    'TEXT', '10,95', 'egdes',
    'TEXT', '10,110', '4X M8 MOUNTNG HOLES',
    'TEXT', '10,125', 'ALL DIMENSONS IN MM',
    'TEXT', '10,140', 'XZFLANGEBLK',
    'ZOOM', 'E',
  );
  await page.keyboard.press('Escape');
  await waitRaf(page);
  await watchRenderedText();

  // 1. STYLE: modeless Text Styles panel — save ENGRAVE and apply to all existing text live.
  await recordStep('STYLE', 'Ribbon Annotate -> Text Styles', 'Modeless ToolDock: save + live apply', async () => {
    await annotate();
    await clickRibbonTool(page, /^Text Styles$/i);
    const panel = page.locator('[data-tool-panel="styles"]');
    await panel.waitFor({ timeout: 3000 });
    assert((await page.locator('.modal-card').count()) === 0, 'STYLE must open in modeless ToolDock, not a blocking modal');
    await panel.locator('label', { hasText: /^Style Name/ }).locator('input').fill('ENGRAVE');
    await panel.locator('button.btn-primary', { hasText: /Save & Set Current Text Style/i }).click();
    await panel.locator('.layer-card', { hasText: 'ENGRAVE' }).locator('button', { hasText: /^Apply to all/ }).click();
    await waitRaf(page);
    const texts = await ents('text');
    assert(texts.length >= 5 && texts.every((t) => t.styleName === 'ENGRAVE'), `Existing text did not get ENGRAVE: ${texts.map((t) => t.styleName).join(',')}`);
    await page.keyboard.press('Control+z');
    await waitRaf(page);
    assert((await ents('text')).every(t => t.styleName !== 'ENGRAVE'), 'Undo left applied text styles behind');
    await page.keyboard.press('Control+y');
    await waitRaf(page);
    assert((await ents('text')).every(t => t.styleName === 'ENGRAVE'), 'Redo failed to restore text styles');
    // Panel stays open modelessly so user inspects canvas live until closing.
    assert(await panel.isVisible(), 'STYLE panel should remain open after Apply until user closes it');
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    return 'Modeless Text Styles saved ENGRAVE and updated all text live on canvas';
  });

  // 2. DIMSTYLE + Settings link: verify Settings has no duplicate DimStyle inputs and links straight to modeless Dim Styles.
  await recordStep('DIMSTYLE', 'Settings -> Edit Dimension Styles + Ribbon Dim Style', 'Single source of truth + tolerance validation + canvas pick', async () => {
    await cli('OPTIONS');
    await page.waitForSelector('.modal-card', { timeout: 3000 });
    assert((await page.locator('.modal-card label', { hasText: /^Dim Text Height/ }).count()) === 0, 'Settings (OPTIONS) must not duplicate editable DimStyle fields');
    await page.locator('[data-testid="settings-dimstyle-summary"]').waitFor({ timeout: 2000 });
    await page.locator('[data-testid="settings-open-dimstyle-btn"]').click();
    await waitForNoModal(page);
    const panel = page.locator('[data-tool-panel="styles"]');
    await panel.waitFor({ timeout: 3000 });
    assert((await panel.locator('[data-testid="styles-tab-dim"]').getAttribute('aria-selected')) === 'true', 'Settings link did not open Dim Styles tab');

    await panel.locator('label', { hasText: /^Style Name/ }).locator('input').fill('ISO-TOL');
    await panel.locator('label', { hasText: /^Tolerance Mode/ }).locator('select').selectOption('symmetrical');
    await panel.locator('label', { hasText: /^Precision/ }).locator('input').fill('1');
    const up = panel.locator('label', { hasText: /^Upper Tol/ }).locator('input');

    // Malformed tolerance is flagged and blocks saving.
    const styleBefore = (await getActiveDoc(page)).dimStyle.name;
    await up.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('1,25.5');
    await panel.locator('label', { hasText: /^Style Name/ }).locator('input').click();
    assert((await up.inputValue()) === '1,25.5' && (await up.getAttribute('aria-invalid')) === 'true', 'Malformed tolerance was not flagged');
    await panel.locator('button.btn-primary', { hasText: /Save & Set Current DimStyle/i }).click();
    await waitRaf(page);
    assert((await getActiveDoc(page)).dimStyle.name === styleBefore, 'Save went through with malformed tolerance');
    assert(await up.evaluate((el) => el === document.activeElement), 'Malformed field was not refocused');

    await page.keyboard.press('Control+A');
    await page.keyboard.type('0.1');
    await panel.locator('button.btn-primary', { hasText: /Save & Set Current DimStyle/i }).click();
    const styleCard = panel.locator('.layer-card', { hasText: 'ISO-TOL' });
    assert(await styleCard.getByRole('button', { name: 'Apply to selection' }).isDisabled(), 'DIMSTYLE should require selection to restyle existing dims');

    // Pick the existing dimension on canvas and apply live.
    await panel.locator('button', { hasText: /^Select Dimensions on Canvas/ }).click();
    await waitForCommand(page, 'DIMSTYLE', 'SELECT');
    await clickWorld(50, -14);
    const chosen = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
    assert(chosen.length === 1, `DIMSTYLE pick expected 1 dim, got ${chosen.length}`);
    await clickChip(page, /^Done$/i);
    await panel.waitFor({ timeout: 3000 });
    await styleCard.getByRole('button', { name: 'Apply to 1 selected' }).click();
    await waitRaf(page);
    const doc = await getActiveDoc(page);
    assert(doc.dimStyle.name === 'ISO-TOL' && Math.abs(doc.dimStyle.toleranceUpper - 0.1) < 1e-9, 'DIMSTYLE did not save ISO-TOL ±0.1');
    assert(doc.entities.some((e) => e.id === chosen[0] && e.styleName === 'ISO-TOL'), 'DIMSTYLE did not restyle picked dimension');

    // Close panel and check live tolerance text + limits precision.
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    await page.keyboard.press('Escape');
    await waitRaf(page);
    const label = (await renderedText()).find((text) => /±0\.1(?!\d)/.test(text.label));
    assert(label && !(await renderedText()).some((text) => /±0\.10/.test(text.label)), 'Tolerance did not follow one-decimal precision');

    await annotate();
    await clickRibbonTool(page, /^Dim Style$/i);
    await panel.waitFor({ timeout: 3000 });
    await panel.locator('label', { hasText: /^Style Name/ }).locator('input').fill('ISO-LIMIT');
    await panel.locator('label', { hasText: /^Tolerance Mode/ }).locator('select').selectOption('limits');
    await up.fill('0.05');
    await panel.locator('label', { hasText: /^Lower Tol/ }).locator('input').fill('0.05');
    await panel.locator('button.btn-primary', { hasText: /Save & Set Current DimStyle/i }).click();
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    await cli('DIMALIGNED', '120,-40', '220,60', '188,-5');
    await waitForNoCommand(page);
    await waitRaf(page);
    assert((await renderedText()).some((text) => text.label === '141.47/141.37'), 'Aligned dimension limits did not render 141.47/141.37');
    await page.keyboard.press('Control+Z');
    await waitRaf(page);
    return 'Settings links cleanly to modeless Dim Styles; tolerances & live apply verified';
  });

  // 3. SPELL: modeless Spell panel with zoom/locate, workshop suggestions, and persistent custom dictionary.
  await recordStep('SPELL', 'Ribbon Annotate -> Spell', 'Modeless ToolDock: zoom, MOUNTNG/DIMENSONS/EGDES fixes & custom dictionary', async () => {
    await annotate();
    await clickRibbonTool(page, /^Spell$/i);
    const panel = page.locator('[data-tool-panel="spell"]');
    await panel.waitFor({ timeout: 3000 });
    assert((await page.locator('.modal-card').count()) === 0, 'SPELL must open in modeless ToolDock, not a blocking modal');

    // Grouped EGDES + egdes -> locate & fix to EDGES
    const egCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'EGDES' });
    await egCard.waitFor({ timeout: 3000 });
    assert(await egCard.evaluate(card => {
      const buttons = Array.from(card.querySelectorAll('button')).map(b => b.getBoundingClientRect());
      return card.scrollWidth <= card.clientWidth + 1 && buttons.every((a,i) => buttons.slice(i+1).every(b =>
        Math.min(a.right,b.right)-Math.max(a.left,b.left) <= 1 || Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) <= 1));
    }), 'Spell check controls overlap or overflow');
    assert(/2 occurrences/.test(await egCard.textContent()), 'SPELL should group EGDES and egdes into one card');
    await egCard.locator('[data-testid="spell-locate-btn"]').click();
    await waitRaf(page);
    await egCard.locator('button', { hasText: /EDGES$/ }).first().click();
    await waitRaf(page);
    const afterEg = await ents('text');
    assert(afterEg.some((e) => e.text === 'EDGES') && afterEg.some((e) => e.text === 'edges'), 'SPELL did not replace both EGDES cases');

    // Workshop suggestions: MOUNTNG -> MOUNTING and DIMENSONS -> DIMENSIONS
    const mountCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'MOUNTNG' });
    await mountCard.waitFor({ timeout: 3000 });
    await mountCard.locator('button', { hasText: /MOUNTING$/ }).first().click();
    await waitRaf(page);
    assert((await ents('text')).some((e) => e.text === '4X M8 MOUNTING HOLES'), 'SPELL did not fix MOUNTNG -> MOUNTING');

    const dimCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'DIMENSONS' });
    await dimCard.waitFor({ timeout: 3000 });
    await dimCard.locator('button', { hasText: /DIMENSIONS$/ }).first().click();
    await waitRaf(page);
    assert((await ents('text')).some((e) => e.text === 'ALL DIMENSIONS IN MM'), 'SPELL did not fix DIMENSONS -> DIMENSIONS');

    // Persistent custom dictionary (+ Add to dict)
    const customCard = panel.locator('[data-testid="spell-issue-card"]', { hasText: 'XZFLANGEBLK' });
    await customCard.waitFor({ timeout: 3000 });
    await customCard.locator('[data-testid="spell-add-dict"]').click();
    await waitRaf(page);
    await panel.locator('[data-testid="spell-clean"]').waitFor({ timeout: 3000 });

    // Close & reopen to verify persistence, then clean up custom dictionary entry.
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    await clickRibbonTool(page, /^Spell$/i);
    await panel.waitFor({ timeout: 3000 });
    await panel.locator('[data-testid="spell-clean"]').waitFor({ timeout: 3000 });
    await panel.locator('[data-testid="spell-custom-dict-toggle"]').click();
    await panel.locator('button[aria-label="Remove xzflangeblk from custom dictionary"]').click();
    await panel.locator('.tool-dock-close').click();
    await waitForNoToolPanel(page);
    return 'Modeless Spell zoomed on canvas, fixed EGDES/MOUNTNG/DIMENSONS and persisted custom dictionary';
  });
}

export default {
  id: 'annotation_styles_qa',
  title: 'Modeless Text & Dim Styles + Spell Check (workshop dictionary, Settings link, canvas zoom)',
  commands: COMMANDS,
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage();
    try {
      await runAnnotationStylesQaGroup(ctx, page);
      ctx.assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
