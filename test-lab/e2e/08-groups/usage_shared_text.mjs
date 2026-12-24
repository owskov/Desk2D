// Quick setup and Settings explain anonymous usage statistics with one and the same text under "What is shared?".
// The text says how the country is found (the server derives it, the IP address is not stored) and names the
// commands and how they are started, which the daily usage summary counts. Opening the explanation with the mouse
// never changes a statistics choice. Set USAGE_TEXT_REVIEW_DIR to keep screenshots of both places.
import fs from 'node:fs';
import path from 'node:path';

const TEXT = {
  en: {
    summary: 'What is shared?',
    country: 'Country is server-derived without IP storage.',
    commands: 'commands and how they are started (Ribbon, command line, shortcut, menu or Help)',
  },
  da: {
    summary: 'Hvilke oplysninger deles?',
    country: 'Land udledes af serveren uden at gemme IP-adressen.',
    commands: 'kommandoer og hvordan de startes (bånd, kommandolinje, genvej, menu eller Hjælp)',
  },
};

export default {
  id: 'usage_shared_text',
  title: 'Quick setup and Settings show the same "What is shared?" text, and reading it changes no statistics choice',
  commands: [],
  async run(ctx) {
    const { assert, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    const setup = page.locator('.quick-setup');
    const shotsDir = process.env.USAGE_TEXT_REVIEW_DIR;
    const shot = async (name) => {
      if (!shotsDir) return;
      fs.mkdirSync(shotsDir, { recursive: true });
      await page.screenshot({ path: path.join(shotsDir, name) });
    };
    // Every stored statistics or update-statistics choice, so reading the text cannot switch any of them.
    const privacy = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
      .filter(k => /usage|progress|telemetry|update/i.test(k)).sort().map(k => [k, localStorage.getItem(k)])));
    const insideViewport = async (locator) => {
      const box = await locator.boundingBox();
      return !!box && box.width > 0 && box.x >= -1 && box.x + box.width <= 1281;
    };
    /** Click "What is shared?" inside `scope` with the mouse and return the text it reveals. */
    const openShared = async (scope, lang) => {
      const summary = scope.locator('details > summary', { hasText: TEXT[lang].summary });
      assert(await summary.count() === 1, `Expected one "${TEXT[lang].summary}" in this view, found ${await summary.count()}`);
      await summary.click();
      await waitRaf(page);
      const text = scope.locator('details[open] > p.prop-hint').first();
      await text.waitFor({ state: 'visible', timeout: 2000 })
        .catch(() => { throw new Error(`Clicking "${TEXT[lang].summary}" did not reveal the explanation`); });
      assert(await insideViewport(text), `The "${TEXT[lang].summary}" text is cut off at 1280 px`);
      return (await text.innerText()).trim();
    };
    const checkText = (text, lang, where) => {
      assert(text.includes(TEXT[lang].country), `${where} (${lang}) does not say how the country is found: "${text.slice(0, 160)}…"`);
      assert(text.includes(TEXT[lang].commands), `${where} (${lang}) does not name commands and how they are started`);
    };
    const settingsText = async (lang) => {
      await page.getByTestId('ribbon-settings').click();
      const stats = page.locator('.progress-settings');
      await stats.waitFor({ timeout: 4000 });
      const text = await openShared(stats, lang);
      await stats.locator('details[open] > p.prop-hint').first().scrollIntoViewIfNeeded();
      await shot(`settings-${lang}-1280.png`);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      await stats.waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => { throw new Error('Escape did not close Settings'); });
      return text;
    };
    try {
      page.setDefaultTimeout(4500);
      await setup.waitFor({ timeout: 4000 });
      const before = await privacy();
      let quickEn = '';

      await ctx.recordStep('Usage statistics', 'First launch → Quick setup → click "What is shared?"', 'Quick setup says how the country is found', async () => {
        quickEn = await openShared(setup.locator('.welcome-progress'), 'en');
        checkText(quickEn, 'en', 'Quick setup');
        await shot('quick-setup-en-1280.png');
        assert(JSON.stringify(await privacy()) === JSON.stringify(before), 'Opening the explanation changed a statistics choice');
        return `Quick setup text (${quickEn.length} chars) names the server-derived country and commands`;
      });

      await ctx.recordStep('Usage statistics', 'Skip → Ribbon › Settings → click "What is shared?" → Esc', 'Settings shows exactly the same text', async () => {
        await setup.getByRole('button', { name: 'Skip', exact: true }).click();
        await setup.waitFor({ state: 'detached' });
        const settings = await settingsText('en');
        assert(settings === quickEn, `Settings and Quick setup differ:\nQuick setup: ${quickEn}\nSettings:    ${settings}`);
        assert(JSON.stringify(await privacy()) === JSON.stringify(before), 'Reading the text in Settings changed a statistics choice');
        return 'identical text in Quick setup and Settings; statistics choices untouched';
      });

      await ctx.recordStep('Usage statistics', 'Reload → Quick setup → Dansk → click "Hvilke oplysninger deles?" → Esc → Settings', 'Same text in Danish in both places', async () => {
        await page.reload();
        await setup.waitFor();
        await setup.getByTestId('settings-language-select').selectOption('da');
        await setup.locator('.welcome-progress details > summary', { hasText: TEXT.da.summary }).waitFor({ timeout: 3000 });
        const quickDa = await openShared(setup.locator('.welcome-progress'), 'da');
        checkText(quickDa, 'da', 'Quick setup');
        await shot('quick-setup-da-1280.png');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await setup.waitFor({ state: 'detached' });
        const settingsDa = await settingsText('da');
        assert(settingsDa === quickDa, `Danish Settings and Quick setup differ:\nQuick setup: ${quickDa}\nSettings:    ${settingsDa}`);
        assert(JSON.stringify(await privacy()) === JSON.stringify(before), 'Reading the Danish text changed a statistics choice');
        return 'identical Danish text in Quick setup and Settings; statistics choices untouched';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
