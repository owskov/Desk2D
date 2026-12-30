// Escape in the first-run Quick setup works like Skip: it keeps the language the user picked and
// nothing else, and it never changes the usage statistics choices.
export default {
  id: 'quick_setup_escape',
  title: 'Escape in Quick setup keeps the chosen language, discards the rest and leaves statistics alone',
  commands: [],
  async run(ctx) {
    const { assert, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const setup = page.locator('.quick-setup');
    const strip = page.locator('.cad-ribbon-strip');
    const language = setup.getByTestId('settings-language-select');
    // Found by name and content, never by place: the layout of Quick setup changes (template tiles, lower dialog).
    const startWith = (id) => setup.getByTestId(`welcome-template-${id}`);
    const themeList = setup.locator('select:has(option[value="light"])');
    const unitsList = setup.locator('select:has(option[value="in"])');
    const theme = () => page.locator('.cad-app').getAttribute('data-theme');
    // Every stored statistics or update-statistics choice, so Escape cannot switch any of them on or off.
    const privacy = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
      .filter(k => /usage|progress|telemetry|update/i.test(k)).sort().map(k => [k, localStorage.getItem(k)])));
    try {
      page.setDefaultTimeout(4500);
      await setup.waitFor({ timeout: 4000 });
      const before = await privacy();

      await ctx.recordStep('Quick setup', 'First launch → choose Deutsch → Escape', 'Escape keeps the language like Skip', async () => {
        assert(await theme() === 'dark', 'Fresh profile must start dark');
        await themeList.selectOption('light');
        await language.selectOption('de');
        await unitsList.selectOption('in');
        assert(await startWith('blank-in').getAttribute('aria-pressed') === 'true', 'Inch units did not move the blank start to Blank Imperial');
        await setup.getByRole('checkbox').first().check();
        await strip.getByText('Kreis', { exact: true }).first().waitFor();
        await language.focus();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await setup.waitFor({ state: 'detached' });
        await strip.getByText('Kreis', { exact: true }).first().waitFor({ timeout: 2000 })
          .catch(() => { throw new Error('Escape dropped the chosen language (Deutsch)'); });
        assert(await theme() === 'dark', 'Escape applied the unconfirmed theme');
        // nybegynder-emne-02: a new user starts on a blank mm sheet; Escape must not switch it to the inch blank.
        const doc = await ctx.getActiveDoc(page);
        assert(doc.entities.length === 0 && doc.settings.units === 'mm', 'Escape replaced the blank mm start drawing');
        assert(JSON.stringify(await privacy()) === JSON.stringify(before), 'Escape changed the statistics choices');
        return 'dialog closed, Deutsch kept, theme/drawing unchanged, statistics untouched';
      });

      await ctx.recordStep('Quick setup', 'Reload', 'Only the language survived the restart', async () => {
        await page.reload();
        await setup.waitFor();
        assert(await language.inputValue() === 'de', 'Escape lost the chosen language after restart');
        assert(await startWith('blank-mm').getAttribute('aria-pressed') === 'true' && await startWith('blank-in').getAttribute('aria-pressed') === 'false' &&
          await themeList.inputValue() === 'dark' && await unitsList.inputValue() === 'mm', 'Escape saved an unconfirmed drawing, theme or unit');
        assert(!await setup.getByRole('checkbox').first().isChecked(), 'Escape opted out of the welcome screen');
        assert(JSON.stringify(await privacy()) === JSON.stringify(before), 'Escape changed the statistics choices after restart');
        return 'setup returns in Deutsch with the other defaults';
      });

      await ctx.recordStep('Quick setup', 'Returning launch → choose Français → Escape from the canvas', 'Escape outside the dialog keeps it too', async () => {
        await language.selectOption('fr');
        await setup.getByRole('heading').first().waitFor();
        await page.locator('canvas').first().focus().catch(() => {});
        await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await setup.waitFor({ state: 'detached' });
        await strip.getByText('Cercle', { exact: true }).first().waitFor({ timeout: 2000 })
          .catch(() => { throw new Error('Escape on a returning launch dropped the chosen language (Français)'); });
        await page.reload();
        await setup.waitFor();
        assert(await language.inputValue() === 'fr', 'Returning Escape lost the language after restart');
        assert(JSON.stringify(await privacy()) === JSON.stringify(before), 'Escape changed the statistics choices');
        return 'Français kept on screen and after restart';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
