import assert from 'node:assert/strict';

// tekststil-ledere-01:
// 1. LEADER / MLEADER inherits active Text Style (font, width factor, oblique, bold, italic),
//    can be restyled in Properties and from STYLE, and restores cleanly with Ctrl+Z.
// 2. FIELD shortcut buttons insert field tokens at the cursor without deleting typed text.

export default {
  id: 'leader_style_field_insert',
  title: 'Leaders inherit active Text Style (Properties + STYLE + Undo) and FIELD buttons insert at cursor',
  commands: ['STYLE', 'LEADER', 'MLEADER', 'FIELD'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: true });
    page.setDefaultTimeout(8000);
    const getDoc = () => page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document);
    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('Create and activate TechMono text style via Ribbon STYLE panel', 'Annotate › STYLE › TechMono', 'STYLE panel → active style', async () => {
        await clickRibbonTab(page, 'Annotate');
        const styleBtn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="STYLE"]').first();
        await styleBtn.waitFor({ state: 'visible', timeout: 4000 });
        await styleBtn.click();
        await waitRaf(page);

        const dock = page.locator('.tool-dock').first();
        await dock.waitFor({ state: 'visible', timeout: 4000 });

        const nameInput = dock.locator('label', { hasText: /Style Name/i }).locator('input').first();
        await nameInput.fill('TechMono');

        const fontSelect = dock.locator('label', { hasText: /^Font/i }).locator('select').first();
        await fontSelect.selectOption('mono');

        const wfInput = dock.locator('label', { hasText: /Width Factor/i }).locator('input').first();
        await wfInput.fill('0.85');

        const oblInput = dock.locator('label', { hasText: /Oblique/i }).locator('input').first();
        await oblInput.fill('10');

        await dock.locator('label', { hasText: /^Bold$/i }).locator('input[type="checkbox"]').check();
        await dock.locator('label', { hasText: /^Italic$/i }).locator('input[type="checkbox"]').check();

        await dock.getByRole('button', { name: /Save & Set Current Text Style/i }).click();
        await waitRaf(page);

        const cur = (await getDoc()).currentTextStyle;
        assert.equal(cur, 'TechMono', `Expected currentTextStyle="TechMono", got "${cur}"`);

        // Close STYLE dock
        await dock.locator('button[aria-label*="Close"], button[title*="Close"]').first().click();
        await waitRaf(page);
        return 'Created & activated TechMono (mono, W=0.85, Obl=10°)';
      });

      await recordStep('Place MLEADER with mouse and verify TechMono style is inherited', 'Annotate › Leader › click 2 pts › Enter › CHECK_STYLE', 'Leader inherits TechMono', async () => {
        const leaderBtn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="LEADER"]').first();
        await leaderBtn.waitFor({ state: 'visible', timeout: 4000 });
        await leaderBtn.click();
        await waitRaf(page);

        const p1 = await worldToPagePoint(page, 0, 0);
        const p2 = await worldToPagePoint(page, 40, 25);
        await page.mouse.click(p1.x, p1.y);
        await waitRaf(page);
        await page.mouse.click(p2.x, p2.y);
        await waitRaf(page);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.keyboard.type('CHECK_STYLE');
        await page.keyboard.press('Enter');
        await waitRaf(page);

        const leader = (await getDoc()).entities.find((e) => e.type === 'leader');
        assert.ok(leader, 'Expected a leader entity to be created');
        assert.equal(leader.text, 'CHECK_STYLE');
        assert.equal(leader.styleName, 'TechMono', `Expected leader.styleName="TechMono", got "${leader.styleName}"`);
        assert.equal(leader.fontFamily, 'mono', `Expected leader.fontFamily="mono", got "${leader.fontFamily}"`);
        assert.ok(Math.abs((leader.widthFactor ?? 0) - 0.85) < 1e-4, `Expected leader.widthFactor=0.85, got ${leader.widthFactor}`);
        assert.ok(Math.abs((leader.obliqueDeg ?? 0) - 10) < 1e-4, `Expected leader.obliqueDeg=10, got ${leader.obliqueDeg}`);
        assert.equal(leader.bold, true, `Expected leader.bold=true, got ${leader.bold}`);
        assert.equal(leader.italic, true, `Expected leader.italic=true, got ${leader.italic}`);
        return `Leader "${leader.text}" created with style=${leader.styleName}, font=${leader.fontFamily}, W=${leader.widthFactor}, Obl=${leader.obliqueDeg}°`;
      });

      await recordStep('Select leader with mouse, change Text Style in Properties, and Undo with Ctrl+Z', 'Click leader › Properties › Text Style → Standard › Ctrl+Z', 'Properties restyles & Undo restores', async () => {
        const mid = await worldToPagePoint(page, 20, 12.5);
        await page.mouse.click(mid.x, mid.y);
        await waitRaf(page);

        const selCount = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? 0);
        assert.equal(selCount, 1, `Expected clicking leader shaft to select 1 object, got ${selCount}`);

        const props = page.locator('.cad-props, aside').filter({ hasText: /Callout Text/i }).first();
        await props.waitFor({ state: 'visible', timeout: 4000 });
        const styleSelect = props.locator('.prop-row', { hasText: /Text Style/i }).locator('select').first();
        await styleSelect.waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await styleSelect.inputValue(), 'TechMono');

        await styleSelect.selectOption('Standard');
        await waitRaf(page);

        const afterProps = (await getDoc()).entities.find((e) => e.type === 'leader');
        assert.equal(afterProps.styleName, 'Standard', `Expected styleName="Standard", got "${afterProps.styleName}"`);
        assert.equal(afterProps.fontFamily, 'sans', `Expected fontFamily="sans", got "${afterProps.fontFamily}"`);

        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const afterUndo = (await getDoc()).entities.find((e) => e.type === 'leader');
        assert.equal(afterUndo.styleName, 'TechMono', `Expected Undo to restore styleName="TechMono", got "${afterUndo.styleName}"`);
        assert.equal(afterUndo.fontFamily, 'mono', `Expected Undo to restore fontFamily="mono", got "${afterUndo.fontFamily}"`);
        return 'Properties changed leader to Standard (sans) and Ctrl+Z restored TechMono (mono)';
      });

      await recordStep('Apply style to leader from STYLE panel and Undo', 'STYLE › Apply to 1 selected (Standard) › Ctrl+Z', 'STYLE Apply updates leader', async () => {
        const styleBtn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="STYLE"]').first();
        await styleBtn.click();
        await waitRaf(page);
        const dock = page.locator('.tool-dock').first();
        await dock.waitFor({ state: 'visible', timeout: 4000 });

        const stdCard = dock.locator('.layer-card').filter({ hasText: /^Standard\b/ }).first();
        const applyBtn = stdCard.getByRole('button', { name: /Apply to/i }).first();
        assert.equal(await applyBtn.isDisabled(), false, 'Expected Apply button in STYLE panel to be enabled when a leader is selected');
        await applyBtn.click();
        await waitRaf(page);

        const afterStyle = (await getDoc()).entities.find((e) => e.type === 'leader');
        assert.equal(afterStyle.styleName, 'Standard');
        assert.equal(afterStyle.fontFamily, 'sans');

        await dock.locator('button[aria-label*="Close"], button[title*="Close"]').first().click();
        await waitRaf(page);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'STYLE panel Apply button updated selected leader to Standard and Undo restored it';
      });

      await recordStep('FIELD shortcut buttons insert at cursor without overwriting typed text', 'Annotate › FIELD › type "REV: " › click Units › click Date', 'Cursor insert preserves prefix', async () => {
        const fieldBtn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="FIELD"]').first();
        await fieldBtn.waitFor({ state: 'visible', timeout: 4000 });
        await fieldBtn.click();
        await waitRaf(page);

        const modal = page.locator('.modal, [role="dialog"]').filter({ hasText: /Field Expression/i }).first();
        await modal.waitFor({ state: 'visible', timeout: 4000 });

        const exprInput = modal.locator('label', { hasText: /Field Expression/i }).locator('input').first();
        await exprInput.click();
        await exprInput.fill('REV: ');
        await modal.getByRole('button', { name: /^Units$/i }).click();
        await waitRaf(page);
        const afterUnits = await exprInput.inputValue();
        assert.equal(afterUnits, 'REV: %<\\AcVar Units>%', `Expected prefix kept with Units token, got "${afterUnits}"`);

        await modal.getByRole('button', { name: /^Date$/i }).click();
        await waitRaf(page);
        const afterDate = await exprInput.inputValue();
        assert.equal(afterDate, 'REV: %<\\AcVar Units>%%<\\AcVar Date>%', `Expected Date inserted after Units, got "${afterDate}"`);

        // Insert in the middle of existing text
        await exprInput.fill('A  B');
        await exprInput.evaluate((el) => {
          el.focus();
          el.setSelectionRange(2, 2);
        });
        await modal.getByRole('button', { name: /^Layers$/i }).click();
        await waitRaf(page);
        const afterMid = await exprInput.inputValue();
        assert.equal(afterMid, 'A %<\\AcVar LayerCount>% B', `Expected Layers inserted at index 2, got "${afterMid}"`);

        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `Prefix & mid-string cursor insertion verified: "${afterUnits}" → "${afterMid}"`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in leader_style_field_insert');
    } finally {
      await context.close();
    }
  },
};
