/** A synthetic U bracket, from the ribbon to a nested sheet. */
export default {
  id: 'sheet_unfold',
  title: 'Unfold a U bracket and nest its cut and bend lines',
  commands: ['UNFOLD'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage();
    const { assert, clickRibbonTab, clickRibbonTool, getActiveDoc } = ctx;
    try {
      await ctx.startBlankViaRibbon(page);
      await ctx.recordStep('UNFOLD', 'Output → Unfold sheet', 'Verb-first', async () => {
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Unfold sheet$/i);
        const dialog = page.locator('.modal-unfold');
        await dialog.waitFor();
        const k = dialog.getByLabel('K 1', {exact:true});
        await k.fill('abc');
        assert(await k.inputValue() === 'abc', 'The offending entry must stay visible');
        assert(await dialog.locator('.btn-primary').isDisabled(), 'Rejected K must block placement');
        await k.fill('0.44');
        await dialog.getByLabel('Method 1').selectOption('BA');
        assert(await dialog.getByLabel('BA 1', {exact:true}).inputValue() === '4.52389', 'Stale bend method value');
        assert(await dialog.locator('.uf-bend').first().getByText(/^BA =/).count() === 1, 'Duplicate BA');
        await dialog.getByLabel('Method 1').selectOption('K');
        const radius = dialog.getByLabel('Inside radius');
        await radius.fill('0');
        assert(await dialog.getByRole('alert').isVisible(), 'Missing radius error');
        await radius.fill('2');
        await dialog.getByText(/153\.05 mm/).waitFor();
        await dialog.locator('.btn-primary').click();
        const {x,y} = await ctx.worldToPagePoint(page, 40, 30);
        await page.mouse.move(x, y);
        await ctx.waitRaf(page);
        await page.mouse.click(x, y);
        await page.keyboard.press('Escape');
        await ctx.waitRaf(page);
        const { entities } = await getActiveDoc(page);
        assert(entities.some(e => e.layer === 'CUT' && e.closed), 'No closed cut');
        assert(entities.filter(e => e.layer === 'BEND' && e.type === 'line').length === 2, 'Missing bends');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.locator('[data-testid="nest-apply-btn"]').click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.some(e => e.nestedOutput));
        const nested = (await getActiveDoc(page)).entities.filter(e => e.nestCopy?.mark && e.type === 'line');
        assert(nested.length === 2, 'Bend lines did not follow the part');
        return '153.05 mm, one closed CUT and two BEND lines carried onto the sheet';
      });
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
    } finally { await context.close(); }
  },
};
