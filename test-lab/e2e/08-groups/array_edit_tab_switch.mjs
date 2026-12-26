// Suite 08 · 8.G[array_edit_tab_switch] — skabelon-indgange-01 punkt 3 (already fixed in 3cf091aff, kept here as a
// regression check). The Array panel editing an array in one tab never edits another tab: a tab switch closes it,
// also when the other tab is a copy with the same object ids. Coming back, ARRAYEDIT shows the array's own values.
export default {
  id: 'array_edit_tab_switch',
  title: 'ARRAYEDIT panel closes on a tab switch and never changes the array in the other tab (copy with the same ids)',
  commands: ['ARRAY', 'ARRAYEDIT', 'DUPLICATETAB'],

  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1000 } });
    const holes = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle').length;
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const esc = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const panel = page.locator('[data-tool-panel="array"]');
    const tabs = page.locator('.cad-doc-tabs-scroll .doc-tab');
    try {
      await ctx.startBlankViaRibbon(page);
      await recordStep('Edit an array, switch to its copy, and come back', 'AE → change Total Items → click the other tab', 'Mouse-first', async () => {
        for (const c of ['CIRCLE', '50,0', '5', 'ZOOM', 'W', '-90,-90', '90,90']) await submitCli(page, c);
        await esc();
        await clickWorld(55, 0);
        await submitCli(page, 'ARRAY');
        await panel.waitFor({ state: 'visible', timeout: 4000 });
        await panel.getByRole('button', { name: 'Polar', exact: true }).click();
        await page.keyboard.press('Escape');
        await panel.getByLabel('Center X').fill('0');
        await panel.getByLabel('Center Y').fill('0');
        await panel.getByLabel('Total Items').fill('8');
        await page.getByTestId('array-submit-btn').click();
        await esc();
        assert(await holes() === 8, 'The polar array did not make 8 holes');
        await submitCli(page, 'DUPLICATETAB');
        await waitRaf(page);
        const n = await tabs.count();
        assert(await holes() === 8, 'The copy does not have 8 holes');
        await tabs.nth(n - 2).click();
        await waitRaf(page);
        await submitCli(page, 'AE');
        await clickWorld(55, 0);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 3000 });
        await panel.getByLabel('Total Items').fill('5');
        await tabs.nth(n - 1).click();
        await waitRaf(page);
        assert(await panel.count() === 0, 'The Array panel stayed open on another tab while it was editing an array');
        assert(await holes() === 8, 'The copy in the other tab changed');
        await tabs.nth(n - 2).click();
        await waitRaf(page);
        assert(await holes() === 8, 'The original changed without Update Array');
        await submitCli(page, 'AE');
        await clickWorld(55, 0);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 3000 });
        assert(await panel.getByLabel('Total Items').inputValue() === '8', 'ARRAYEDIT does not show the array\'s own count');
        await panel.getByLabel('Total Items').fill('6');
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        assert(await holes() === 6, 'Update Array did not change the array in its own tab');
        await esc();
        await tabs.nth(n - 1).click();
        await waitRaf(page);
        assert(await holes() === 8, 'Updating one tab changed the copy');
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
        return 'Panel closed on the switch; each tab kept its own array (6 and 8)';
      });
    } finally {
      await context.close();
    }
  },
};
