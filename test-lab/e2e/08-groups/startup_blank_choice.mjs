// After Skip in the first-run Quick setup the sample drawing stays open, and the tab bar offers to start blank
// next time. The offer must say what it does, confirm the choice, let the user take it back in place and in
// Settings, and the stored choice must decide which drawing opens at the next start.
export default {
  id: 'startup_blank_choice',
  title: 'Skip → the "Start blank next time" offer explains itself, can be taken back and decides the next start',
  commands: [],
  async run(ctx) {
    const { assert, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const setup = page.locator('.quick-setup');
    const choice = page.locator('.cad-doc-tabs-actions');
    const offer = choice.getByRole('button', { name: 'Start blank next time' });
    const keep = choice.getByRole('button', { name: 'Keep the sample' });
    const entities = async () => (await ctx.getActiveDoc(page)).entities.length;
    const visibleInside = async (locator) => {
      const box = await locator.boundingBox();
      const bar = await page.locator('.cad-doc-tabs').boundingBox();
      return !!box && !!bar && box.width > 0 && box.x >= bar.x - 1 && box.x + box.width <= bar.x + bar.width + 1;
    };
    const skip = async () => {
      await setup.waitFor({ timeout: 4000 });
      await setup.getByRole('button', { name: 'Skip', exact: true }).click();
      await waitRaf(page);
      await setup.waitFor({ state: 'detached' });
    };
    try {
      page.setDefaultTimeout(4500);

      await ctx.recordStep('Startup drawing', 'First launch → Skip', 'The tab bar offer says what it does', async () => {
        await skip();
        assert(await entities() > 0, 'Skip did not keep the sample drawing open');
        await offer.waitFor({ timeout: 2000 })
          .catch(() => { throw new Error('No "Start blank next time" offer next to the tabs after Skip'); });
        const hint = choice.locator('.startup-choice-hint');
        assert(await hint.isVisible().catch(() => false),
          'The "Start blank next time" offer has no visible explanation');
        assert(/sample drawing opens at every start/i.test(await hint.innerText()), 'The explanation does not say the sample opens at every start');
        const tip = String(await offer.getAttribute('title'));
        assert(/next time Desk2D starts/i.test(tip) && /stays open/i.test(tip), 'The tooltip does not explain the next start and that this drawing stays open');
        assert(/Settings → Startup & defaults/.test(tip), 'The tooltip does not say where to change the choice later');
        assert(await visibleInside(hint) && await visibleInside(offer), 'The explanation or the button is cut off at 1280 px');
        return 'hint + tooltip explain the next start and the Settings path';
      });

      await ctx.recordStep('Startup drawing', 'Click Start blank next time → Keep the sample → Start blank next time', 'The choice is confirmed and can be taken back in place', async () => {
        await offer.click();
        await waitRaf(page);
        const status = choice.getByRole('status');
        await status.waitFor({ timeout: 2000 })
          .catch(() => { throw new Error('Clicking "Start blank next time" gave no confirmation (dead-end: the button just vanished)'); });
        assert(/Next start: blank drawing/.test(await status.innerText()), 'The confirmation does not name the next start');
        assert(await entities() > 0, 'The choice closed or emptied the open sample drawing');
        await keep.click();
        await waitRaf(page);
        await offer.waitFor({ timeout: 2000 }).catch(() => { throw new Error('"Keep the sample" did not bring the offer back'); });
        await offer.click();
        await waitRaf(page);
        await keep.waitFor({ timeout: 2000 });
        return 'confirmed, taken back and chosen again without leaving the tab bar';
      });

      await ctx.recordStep('Startup drawing', 'Reload', 'The next start opens a blank drawing', async () => {
        await page.reload();
        await setup.waitFor();
        // The start choice is template tiles since b9f5cad68: find the tile by name, not the first list by place.
        assert(await setup.getByTestId('welcome-template-blank-mm').getAttribute('aria-pressed') === 'true', 'Quick setup does not show the stored blank start');
        await skip();
        assert(await entities() === 0, 'The next start did not open a blank drawing');
        assert(await offer.count() + await keep.count() + await choice.locator('.startup-choice').count() === 0, 'The startup offer is still shown on a blank start');
        return 'blank drawing at the next start; no offer on it';
      });

      await ctx.recordStep('Startup drawing', 'Settings → Startup & defaults → Start with: Sample drawing → Reload', 'The choice can be switched back in Settings', async () => {
        await page.getByTestId('ribbon-settings').click();
        const section = page.locator('details.startup-defaults');
        await section.locator('summary').click();
        const startWith = section.getByTestId('startup-drawing-select');
        assert(await startWith.inputValue() === 'blank-mm', 'Settings does not show the stored blank start');
        await startWith.selectOption('sample');
        await page.getByRole('button', { name: 'Save Settings' }).first().click();
        await waitRaf(page);
        await page.reload();
        await skip();
        assert(await entities() > 0, 'Settings → Sample drawing did not bring the sample back at the next start');
        await offer.waitFor({ timeout: 2000 });
        return 'sample back at the next start, offer shown again';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
