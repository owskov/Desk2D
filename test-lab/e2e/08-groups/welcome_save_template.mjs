// nybegynder-emne-01 (3): a new user opens Welcome from the Home tab, picks "Parts & Workshop (mm, 1:1)" and presses
// Save settings. Before, nothing visible happened and the open drawing stayed as it was, so the user believed the
// template was in use. Now the result bar asks whether to make a new drawing with it at once. The open drawing, with
// its unsaved work, is never replaced: the new drawing opens in a new tab.
export default {
  id: 'welcome_save_template',
  title: 'Welcome › template › Save settings asks to make a new drawing with it now, in a new tab; unsaved work is kept',
  commands: ['NEW', 'RECTANG'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    page.setDefaultTimeout(5000);
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const setup = page.locator('#quick-setup');
    const offer = page.getByTestId('outcome-new-from-startup-btn');
    const openWelcome = async () => {
      await ctx.clickRibbonTab(page, 'Home');
      await page.getByTestId('open-welcome').click();
      await setup.waitFor({ state: 'visible' });
    };
    try {
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.getByRole('button', { name: 'Skip', exact: true }).click();
        await setup.waitFor({ state: 'detached' });
      }
      await ctx.startBlankViaRibbon(page);
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, '180,100');
      await waitRaf(page);
      const before = await summary();
      const tabs = page.locator('.cad-doc-tabs-scroll .doc-tab');
      const oldIdx = await tabs.evaluateAll((els) => els.findIndex((el) => el.classList.contains('active')));
      assert(before.dirty && before.entityCount === 1, 'The test drawing should hold one unsaved rectangle');

      await ctx.recordStep('Save settings with a template', 'Home › Welcome › Parts & Workshop (mm, 1:1) › Save settings', 'Mouse', async () => {
        await openWelcome();
        await setup.getByTestId('welcome-template-workshop-part-mm').click();
        await setup.getByRole('button', { name: 'Save settings' }).click();
        await setup.waitFor({ state: 'detached' });
        await offer.waitFor({ timeout: 3000 }).catch(() => { throw new Error('Save settings with a new template gave nothing visible'); });
        const text = await page.getByTestId('command-outcome-bar').innerText();
        assert(/Parts & Workshop \(mm, 1:1\)/.test(text) && /new drawing with it now\?/.test(text), `The result bar does not ask about the template: "${text}"`);
        const now = await summary();
        assert(now.tabCount === before.tabCount && now.activeTabId === before.activeTabId && now.entityCount === 1 && now.dirty,
          'Save settings changed or replaced the open drawing');
        return text.replace(/\s+/g, ' ').trim();
      });

      await ctx.recordStep('New drawing now', 'Result bar › New drawing now', 'Mouse', async () => {
        await offer.click();
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n + 1, before.tabCount);
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 0 && doc.settings.gridSpacing === 10 && doc.layouts[0]?.scale === 1,
          'The new tab is not the Parts & Workshop template (0 objects, 10 mm grid, sheet at 1:1)');
        await tabs.nth(oldIdx).click();
        await page.waitForFunction((id) => window.__DESK2D_TEST__.getStateSummary().activeTabId === id, before.activeTabId);
        const old = await summary();
        assert(old.entityCount === 1 && old.dirty, 'The drawing with unsaved work was lost or replaced');
        return 'template in a new tab; the unsaved drawing is still there';
      });

      await ctx.recordStep('Nothing changed, nothing asked', 'Home › Welcome › Save settings', 'Mouse', async () => {
        await openWelcome();
        await setup.getByRole('button', { name: 'Save settings' }).click();
        await setup.waitFor({ state: 'detached' });
        await waitRaf(page);
        assert(await offer.count() === 0, 'Save settings without a new choice asked again');
        return 'no question when the choice did not change';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
