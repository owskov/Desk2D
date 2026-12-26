import assert from 'node:assert/strict';
import { selectLanguage } from '../select-language.mjs';

// Suite 08 · 8.G[outcome_language_switch] — mtext-lagfarve-01 · 3 (finde-ux-20261225-1510, K6).
// After DIMLINEAR in French the result bar offered "Déplacer sur le calque courant". Switching to Spanish turned the
// bar's text Spanish but left that button French. Now a button that can follow the language does so, and a bar whose
// button cannot follow closes, so a button never says anything else than what it does.
const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
const layer = (name, patch) => ({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...patch });

export default {
  id: 'outcome_language_switch',
  title: 'A result bar with a button follows a language switch or closes; its button does what it says',
  commands: ['DIMLINEAR', 'OVERKILL', 'LANGUAGE'],

  async run(ctx) {
    const { submitCli, recordStep, getActiveDoc, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    try {
      await ctx.startBlankViaRibbon(page);
      // New dimensions go on DIMS (chosen in Dim Styles) while layer 0 is current: the bar offers to move them.
      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      fixture.document.name = 'Outcome languages';
      fixture.document.activeSpace = 'model';
      fixture.document.layers = [...fixture.document.layers.filter((l) => l.name !== 'DIMS'), layer('DIMS', { color: '#ff3b30' })];
      fixture.document.currentLayer = '0';
      fixture.document.settings.dimLayer = 'DIMS';
      fixture.document.entities = [{ ...base, id: 'edge', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'Outcome languages.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Outcome languages');
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');

      const bar = () => page.getByTestId('command-outcome-bar');
      const moveBtn = () => page.getByTestId('outcome-dim-layer-move-btn');

      await recordStep('French → Spanish: the move button follows the language and still moves the dimension', 'FR › DIMLINEAR › ES › Mover a la capa actual', 'Keyboard + mouse', async () => {
        await selectLanguage(page, 'fr');
        for (const inp of ['DIMLINEAR', '0,0', '100,0', '50,-10']) await submitCli(page, inp);
        await moveBtn().waitFor({ state: 'visible', timeout: 4000 });
        // Keep the bar open while the language changes (it closes by itself after a while when not pointed at).
        await moveBtn().hover();
        assert.equal((await moveBtn().innerText()).trim(), 'Déplacer sur le calque courant');
        await selectLanguage(page, 'es');
        await waitRaf(page);
        const shown = (await moveBtn().count()) ? (await moveBtn().innerText()).trim() : null;
        assert.equal(shown, 'Mover a la capa actual', `After switching to Spanish the button says "${shown}"`);
        await moveBtn().click();
        await waitRaf(page);
        const dim = (await getActiveDoc(page)).entities.find((e) => e.type === 'dimension');
        assert.equal(dim?.layer, '0', `The button did not move the dimension to the current layer (it is on "${dim?.layer}")`);
        return `Button "${shown}" moved the dimension to layer 0`;
      });

      await recordStep('A bar whose button cannot follow the language closes on the switch', 'ES › select line › OVERKILL › EN', 'Keyboard + mouse', async () => {
        await page.keyboard.press('Escape');
        const at = await ctx.worldToPagePoint(page, 30, 0);
        await page.mouse.click(at.x, at.y);
        await waitRaf(page);
        assert.deepEqual(await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds), ['edge'], 'The line is not selected');
        await submitCli(page, 'OVERKILL');
        const extra = page.getByTestId('outcome-extra-btn');
        await extra.waitFor({ state: 'visible', timeout: 4000 });
        await extra.hover();
        await selectLanguage(page, 'en');
        await waitRaf(page);
        assert.equal(await extra.count(), 0, `A button kept its old-language text "${await extra.innerText().catch(() => '')}" after the switch`);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'OVERKILL bar with "Run on whole drawing" closed on ES → EN';
      });
    } finally {
      await context.close();
    }
  },
};
