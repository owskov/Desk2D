import fs from 'node:fs';
import path from 'node:path';
import { selectLanguage } from '../select-language.mjs';

/**
 * Side panels (Core): QuickCalc has one name everywhere, every side panel's ✕ says the same thing, the ✕, Esc in
 * the panel and the Ribbon button close Layers and Properties the same way, and a panel the user closed does not
 * come back by itself at 1280 px or when the window width changes (User Test suggestions after quickcalc-luk-01).
 * Set SIDE_PANEL_REVIEW_DIR to keep screenshots.
 */
export default {
  id: 'side_panel_close',
  title: 'Side panels: one QuickCalc name, the same ✕ and Esc in every panel, closed panels stay closed (mouse, 1280 → 1920)',
  commands: ['CAL', 'LAYER', 'PROPERTIES'],
  async run(ctx) {
    const { assert, clickRibbonTab, waitRaf } = ctx;
    const shotDir = process.env.SIDE_PANEL_REVIEW_DIR || '';
    const viewport = { width: 1280, height: 800 };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
    const calcPanel = page.locator('[data-tool-panel="calc"]');
    const layers = page.locator('[data-side-panel="layers"]');
    const props = page.locator('[data-side-panel="props"]');
    const closeBtn = (panel) => panel.locator('button.dock-close:not(.dock-pin):not(.dock-swap-side), button.tool-dock-close').first();
    const calcBtn = page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="CAL"]').first();
    const dockToggle = (id) => page.locator(`.cad-ribbon-strip [data-dock-toggle="${id}"]`).first();
    const pressed = async (btn) => /(^|\s)active(\s|$)/.test((await btn.getAttribute('class')) ?? '');
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const settle = async () => { await page.waitForTimeout(350); await waitRaf(page); };
    const shot = async (name) => {
      if (!shotDir) return;
      fs.mkdirSync(shotDir, { recursive: true });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
    };
    try {
      await ctx.startBlankViaRibbon(page);

      for (const [lang, home, view, name, closeName] of [
        ['en', 'Home', 'View', 'QuickCalc', 'Close QuickCalc (Esc in the panel)'],
        ['da', 'Start', 'Visning', 'Regnemaskine', 'Luk Regnemaskine (Esc i panelet)'],
      ]) {
        await ctx.recordStep('QuickCalc', `Ribbon > ${home} / ${view} > ${name}`, `One name on both buttons, tooltip and panel (${lang})`, async () => {
          if (lang !== 'en') await selectLanguage(page, lang);
          await clickRibbonTab(page, home);
          assert((await calcBtn.innerText()).trim() === name, `${home} button must be called ${name}, got ${await calcBtn.innerText()}`);
          assert((await calcBtn.getAttribute('title')).startsWith(`${name} — `), `${home} tooltip must start with ${name}: ${await calcBtn.getAttribute('title')}`);
          await clickRibbonTab(page, view);
          assert((await calcBtn.innerText()).trim() === name, `${view} button must be called ${name}, got ${await calcBtn.innerText()}`);
          await calcBtn.click();
          await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
          const title = (await calcPanel.locator('.tool-dock-title').innerText()).trim();
          assert(title === name, `Panel title must be ${name}, got ${title}`);
          const closeTitle = await closeBtn(calcPanel).getAttribute('title');
          assert(closeTitle === closeName, `QuickCalc ✕ must say "${closeName}", got "${closeTitle}"`);
          await shot(`${lang}-quickcalc-open`);
          if (lang === 'en') {
            // User Test R1 bug 1: the entry kept from last time is selected, so typing replaces it.
            const expr = calcPanel.locator('input').first();
            await expr.fill('3.75 in + 10 mm');
            await closeBtn(calcPanel).click();
            await waitRaf(page);
            await calcBtn.click();
            await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
            await waitRaf(page);
            const sel = await expr.evaluate((el) => [document.activeElement === el, el.selectionStart, el.selectionEnd, el.value.length]);
            assert(sel[0] && sel[1] === 0 && sel[2] === sel[3], `Reopened QuickCalc must select its kept entry: ${JSON.stringify(sel)}`);
            await page.keyboard.type('7*6');
            assert((await expr.inputValue()) === '7*6', `Typing must replace the kept entry, got "${await expr.inputValue()}"`);
            // User Test R2 S8: Enter selects the sum, so the next one replaces it.
            await page.keyboard.press('Enter');
            await page.keyboard.type('2+2');
            assert((await expr.inputValue()) === '2+2', `After Enter, typing must replace the sum, got "${await expr.inputValue()}"`);
            // User Test R2 S1: Esc in the drawing leaves QuickCalc open, like Layers and Properties.
            const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
            await page.mouse.click(vp.x + vp.width * 0.3, vp.y + vp.height * 0.4);
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await waitRaf(page);
            assert((await calcPanel.count()) === 1, 'Esc in the drawing must leave QuickCalc open');
            // User Test R3 B-1: Ctrl+1 works while QuickCalc's field has the keyboard (it takes it when it opens).
            await expr.click();
            const propsBefore = await props.count();
            await page.keyboard.press('Control+1');
            await waitRaf(page);
            assert((await props.count()) !== propsBefore, 'Ctrl+1 in the QuickCalc field must show / hide Properties');
            await expr.click();
            await page.keyboard.press('Control+1');
            await waitRaf(page);
            assert((await props.count()) === propsBefore, 'A second Ctrl+1 in the QuickCalc field must undo the first');
            // User Test R2 S2: the QuickCalc ✕ looks like the Layers / Properties ✕.
            const box = await closeBtn(calcPanel).boundingBox();
            assert(box.width >= 23 && box.height >= 23 && (await closeBtn(calcPanel).innerText()).trim() === '✕', `QuickCalc ✕ must be the 24 px ✕, got ${JSON.stringify(box)}`);
          }
          await closeBtn(calcPanel).click();
          await waitRaf(page);
          // The command keeps working, by its name, its aliases and Ctrl+8.
          for (const typed of ['CAL', 'QC', 'QUICKCALC']) {
            await ctx.submitCli(page, typed);
            await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
            await closeBtn(calcPanel).click();
            await waitRaf(page);
          }
          await page.getByTestId('cli-input').click();
          await page.keyboard.press('Control+8');
          await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
          await closeBtn(calcPanel).click();
          await waitRaf(page);
          if (lang !== 'en') await selectLanguage(page, 'en');
          return `${name} on ${home} and ${view}, in the tooltip, panel title and ✕; CAL, QC, QUICKCALC and Ctrl+8 still open it`;
        });
      }

      await ctx.recordStep('Side panels', 'Layers / Properties / QuickCalc ✕', 'Every ✕ says "Close <panel> (keys)"', async () => {
        await clickRibbonTab(page, 'View');
        if (!(await layers.count())) await dockToggle('layers').click();
        await layers.waitFor({ state: 'visible', timeout: 4000 });
        if (!(await props.count())) await dockToggle('props').click();
        await props.waitFor({ state: 'visible', timeout: 4000 });
        const lt = await closeBtn(layers).getAttribute('title');
        const pt = await closeBtn(props).getAttribute('title');
        assert(lt === 'Close Layers (Esc in the panel)', `Layers ✕ must say "Close Layers (Esc in the panel)", got "${lt}"`);
        assert(pt === 'Close Properties (Esc in the panel · Ctrl+1)', `Properties ✕ must say "Close Properties (Esc in the panel · Ctrl+1)", got "${pt}"`);
        await selectLanguage(page, 'da');
        const ltDa = await closeBtn(layers).getAttribute('title');
        const ptDa = await closeBtn(props).getAttribute('title');
        assert(ltDa === 'Luk Lag (Esc i panelet)' && ptDa === 'Luk Egenskaber (Esc i panelet · Ctrl+1)', `Danish ✕: "${ltDa}" / "${ptDa}"`);
        // User Test R1 bug 5: the Layers row buttons are Danish too.
        const rowTitles = await layers.locator('button[title]').evaluateAll((els) => els.map((e) => e.getAttribute('title')));
        for (const t of ['Skjul lag (tændt)', 'Frys lag', 'Lås lag']) assert(rowTitles.includes(t), `Danish Layers row must have "${t}": ${rowTitles.join(' | ')}`);
        for (const t of ['Hide Layer (On)', 'Freeze Layer', 'Lock Layer']) assert(!rowTitles.includes(t), `Danish Layers row still says "${t}"`);
        await selectLanguage(page, 'en');
        await closeBtn(props).click();
        await waitRaf(page);
        return `Layers: "${lt}", Properties: "${pt}", Danish "${ltDa}" / "${ptDa}"`;
      });

      // One rectangle to select, so Esc in a panel can be shown to keep the selection.
      await ctx.submitCli(page, 'RECTANG');
      await ctx.submitCli(page, '0,0');
      await ctx.submitCli(page, '200,100');
      await waitRaf(page);

      for (const id of ['layers', 'props']) {
        const panel = id === 'layers' ? layers : props;
        const label = id === 'layers' ? 'Layers' : 'Properties';
        await ctx.recordStep('Side panels', `${label}: ✕, Esc and Ribbon button`, `All three close ${label} the same way (1280)`, async () => {
          await clickRibbonTab(page, 'View');
          await page.keyboard.press('Escape');
          await ctx.submitCli(page, 'SELECTALL');
          await waitRaf(page);
          const selected = (await state()).selectionIds.length;
          assert(selected === 1, `One object must be selected, got ${selected}`);
          const closedLook = async (how) => {
            await waitRaf(page);
            assert((await panel.count()) === 0, `${how} must close ${label}`);
            assert(!(await pressed(dockToggle(id))), `After ${how}, View → ${label} must not look pressed`);
          };
          // ✕
          if (!(await panel.count())) await dockToggle(id).click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await closeBtn(panel).click();
          await closedLook('✕');
          // Esc in the panel (no command running): closes it, keeps the selection
          await dockToggle(id).click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await panel.locator('.dock-title').click();
          await page.keyboard.press('Escape');
          await closedLook('Esc in the panel');
          assert((await state()).selectionIds.length === 1, `Esc in ${label} must keep the selection`);
          await shot(`en-${id}-closed-by-esc`);
          // Esc after typing in one of its fields: the first Esc leaves the field, the next closes the panel
          if (id === 'layers') {
            await dockToggle(id).click();
            await panel.waitFor({ state: 'visible', timeout: 4000 });
            const field = panel.locator('input[type="text"], input:not([type])').first();
            if (await field.count()) {
              await field.click();
              await page.keyboard.press('Escape');
              await waitRaf(page);
              assert((await panel.count()) === 1, `The first Esc in a ${label} field only leaves the field`);
              await page.keyboard.press('Escape');
              await closedLook('a second Esc after a field');
            } else {
              await closeBtn(panel).click();
            }
          }
          // Ribbon button
          await dockToggle(id).click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(dockToggle(id)), `View → ${label} must look pressed while open`);
          await dockToggle(id).click();
          await closedLook('the Ribbon button');
          // With a command running, Esc in the panel closes the panel and the command keeps going, as in QuickCalc
          // (User Test R2 S1); the next Esc (now on the command line) cancels the command.
          await dockToggle(id).click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await ctx.submitCli(page, 'LINE');
          await panel.locator('.dock-title').click();
          await page.keyboard.press('Escape');
          await closedLook('Esc in the panel while LINE runs');
          assert((await state()).activeCommand?.name === 'LINE', `Esc in ${label} must keep LINE running`);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert(!(await state()).activeCommand, 'The next Esc cancels LINE');
          // Esc in the drawing never closes a side panel (it cancels the command and clears the selection).
          await dockToggle(id).click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          const vp = await page.locator('[data-testid="cad-viewport"]').boundingBox();
          await page.mouse.click(vp.x + vp.width * 0.6, vp.y + vp.height * 0.7);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 1, `Esc in the drawing must leave ${label} open`);
          // A button the mouse just clicked in the panel does not own Esc, as in the Ribbon: Esc cancels in the
          // drawing and the panel stays open (Suite 08 8.5 and power_edit_tools rely on this). Tab to a button closes it.
          await ctx.submitCli(page, 'SELECTALL');
          if (id === 'layers') {
            const card = panel.locator('.layer-card').first();
            await card.getByTitle('Lock Layer', { exact: true }).click();
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await waitRaf(page);
            assert((await panel.count()) === 1, 'Esc after clicking a layer lock must leave Layers open');
            await card.getByTitle('Unlock Layer', { exact: true }).click();
          } else {
            await page.getByTestId('dock-swap-props').click();
            await page.getByTestId('dock-swap-props').click();
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await waitRaf(page);
            assert((await panel.count()) === 1, 'Esc after clicking a Properties dock button must leave Properties open');
          }
          assert((await state()).selectionIds.length === 0, `Esc after a click in ${label} cancels in the drawing`);
          await panel.locator('.dock-title').click();
          await page.keyboard.press('Tab');
          assert(await page.evaluate(() => document.activeElement?.matches(':focus-visible') && document.activeElement.tagName === 'BUTTON'),
            `Tab must reach a button in ${label}`);
          await page.keyboard.press('Escape');
          await closedLook('Esc on a button reached with Tab');
          await dockToggle(id).click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          return `${label}: ✕, Esc in the panel and the Ribbon button give the same closed state, also while LINE runs; Esc in the drawing or after a mouse click on a panel button leaves it open`;
        });
      }

      await ctx.recordStep('Side panels', 'Properties ✕ at 1280 → 1600 → 1920 → 1280', 'A closed Properties panel stays closed', async () => {
        await clickRibbonTab(page, 'View');
        if (!(await props.count())) await dockToggle('props').click();
        await props.waitFor({ state: 'visible', timeout: 4000 });
        await closeBtn(props).click();
        await waitRaf(page);
        for (const size of [{ width: 1600, height: 900 }, { width: 1920, height: 1080 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
          await page.setViewportSize(size);
          await settle();
          assert((await props.count()) === 0, `Properties closed at 1280 must stay closed at ${size.width} px`);
        }
        await shot('en-1920-props-stays-closed');
        // Opened by the user: it stays open across the same widths.
        await dockToggle('props').click();
        await props.waitFor({ state: 'visible', timeout: 4000 });
        await page.setViewportSize({ width: 1280, height: 800 });
        await settle();
        await page.keyboard.press('Control+1');
        await waitRaf(page);
        assert((await props.count()) === 1, 'Ctrl+1 must open Properties at 1280');
        await page.setViewportSize({ width: 1920, height: 1080 });
        await settle();
        assert((await props.count()) === 1, 'Properties opened at 1280 must still be open at 1920');
        await page.setViewportSize({ width: 1280, height: 800 });
        await settle();
        assert((await props.count()) === 1, 'Properties opened at 1280 must still be open back at 1280 (User Test R1 bug 3)');
        await page.setViewportSize({ width: 1920, height: 1080 });
        await settle();
        await closeBtn(props).click();
        await waitRaf(page);
        await page.setViewportSize({ width: 1280, height: 800 });
        await settle();
        await page.setViewportSize({ width: 1920, height: 1080 });
        await settle();
        assert((await props.count()) === 0, 'Properties closed at 1920 must stay closed after 1280 and back');
        return 'Closed at 1280 or 1920, Properties stays closed at every width; opened at 1280, it stays open at 1920';
      });

      await ctx.recordStep('Side panels', 'Layers ✕ at 1280 → QuickCalc → resize', 'A closed Layers panel stays closed', async () => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await settle();
        await clickRibbonTab(page, 'View');
        if (!(await layers.count())) await dockToggle('layers').click();
        await layers.waitFor({ state: 'visible', timeout: 4000 });
        await closeBtn(layers).click();
        await waitRaf(page);
        await calcBtn.click();
        await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
        await closeBtn(calcPanel).click();
        await waitRaf(page);
        assert((await layers.count()) === 0, 'Layers closed by the user must stay closed after QuickCalc closes');
        for (const size of [{ width: 1920, height: 1080 }, { width: 1280, height: 800 }, { width: 700, height: 800 }, { width: 1280, height: 800 }]) {
          await page.setViewportSize(size);
          await settle();
          assert((await layers.count()) === 0, `Layers closed by the user must stay closed at ${size.width} px`);
        }
        // Layers that QuickCalc only pushed aside comes back when QuickCalc closes (it was open).
        await dockToggle('layers').click();
        await layers.waitFor({ state: 'visible', timeout: 4000 });
        await calcBtn.click();
        await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
        assert((await layers.count()) === 0, 'At 1280 QuickCalc takes the right column');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert((await layers.count()) === 1, 'Layers the user had open returns when QuickCalc closes');
        await shot('en-1280-layers-back-after-quickcalc');
        return 'Layers closed by the user stays closed after QuickCalc and at 1920, 1280 and 700 px; Layers that was open returns after QuickCalc';
      });

      await ctx.recordStep('Side panels', '1920: Properties + Layers + QuickCalc → 1280', 'The same layout as opening them at 1280', async () => {
        await page.setViewportSize({ width: 1920, height: 1080 });
        await settle();
        await clickRibbonTab(page, 'View');
        if (!(await layers.count())) await dockToggle('layers').click();
        await layers.waitFor({ state: 'visible', timeout: 4000 });
        if (!(await props.count())) await dockToggle('props').click();
        await props.waitFor({ state: 'visible', timeout: 4000 });
        await calcBtn.click();
        await calcPanel.waitFor({ state: 'visible', timeout: 4000 });
        assert((await layers.count()) === 1 && (await props.count()) === 1, 'At 1920 all three panels fit');
        await page.setViewportSize({ width: 1280, height: 800 });
        await settle();
        await shot('en-1280-after-narrowing-three-panels');
        assert((await calcPanel.count()) === 1, 'QuickCalc stays open');
        assert((await layers.count()) === 0, 'At 1280 QuickCalc takes the right column (User Test R1 bug 4)');
        assert((await props.count()) === 0, 'At 1280 Properties opened at 1920 goes to its edge tab (User Test R1 bug 4)');
        const canvasW = await page.evaluate(() => document.querySelector('canvas')?.getBoundingClientRect().width ?? 0);
        assert(canvasW >= 600, `The drawing must keep room at 1280 px, got ${canvasW}`);
        await closeBtn(calcPanel).click();
        await waitRaf(page);
        assert((await layers.count()) === 1, 'Layers returns when QuickCalc closes');
        return `At 1280 QuickCalc keeps the right column, Layers waits, Properties is its edge tab; drawing ${Math.round(canvasW)} px wide`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
