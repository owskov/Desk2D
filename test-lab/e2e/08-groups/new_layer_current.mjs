// nyt-lag-aktuelt-01 (UX finde-ux-20261224-1447 K4), driven with the mouse like the tester: »+ Add« in the Layer
// Manager made the new layer current and only said that it was created, so the plate outline was drawn on the
// engraving layer. Now a new layer keeps the current layer, is marked in the list, and the notice offers
// »Make current«. One click on ○ (or the notice) makes a layer current, and the panel always names the current layer.
// Also: the Ribbon layer field, -LAYER New/Make, duplicate names, deleting the current layer and one Ctrl+Z.
// Synthetic drawing only. NEW_LAYER_REVIEW_DIR=<ignored folder> saves review screenshots.
import path from 'node:path';

export default {
  id: 'new_layer_current',
  title: 'A new layer keeps the current layer; one click (○ or the notice) makes it current; Ribbon, -LAYER Make/New, duplicates, delete and Undo agree',
  commands: ['LAYER', '-LAYER'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, getActiveDoc, submitCli, clickRibbonTab, clickRibbonTool } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const shotDir = process.env.NEW_LAYER_REVIEW_DIR;
    const shot = async (name) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    const historyText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const panel = page.getByTestId('layer-manager');
    const card = (name) => panel.locator(`.layer-card[data-layer-name="${name}"]`);
    const current = async () => (await getActiveDoc(page)).currentLayer;
    const names = async () => (await getActiveDoc(page)).layers.map((l) => l.name);
    const shownCurrent = async () => (await panel.getByTestId('layer-current-name').innerText()).trim();
    // The current layer must be in sight, not only in the DOM: the point at its middle shows that very text.
    const currentInSight = () => panel.getByTestId('layer-current-name').evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.height > 0 && (hit === el || el.contains(hit));
    });
    const notice = page.getByTestId('file-notice');
    const makeCurrentBtn = page.getByTestId('file-notice-make-layer-current');
    const add = async (name) => {
      await panel.getByTestId('layer-add-input').fill(name);
      await panel.getByTestId('layer-add-btn').click();
      await waitRaf(page);
    };
    try {
      await ctx.startBlankViaRibbon(page);
      if (!(await panel.isVisible().catch(() => false))) {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Layers?$/i);
      }
      await panel.waitFor({ timeout: 5000 });

      await recordStep('New layer', 'Home > Layers > type GRAVUR > + Add', 'Current layer stays, new layer is marked', async () => {
        const start = await current();
        const depth = (await state()).undoDepth;
        await add('GRAVUR');
        assert((await names()).includes('GRAVUR'), 'GRAVUR must be created');
        assert(await current() === start, `+ Add must keep the current layer "${start}", got "${await current()}"`);
        assert(await shownCurrent() === start, `The panel must name the current layer "${start}", shows "${await shownCurrent()}"`);
        assert(await currentInSight(), 'The current layer must stay in sight at the top of the panel after + Add');
        assert(await card(start).evaluate((el) => el.classList.contains('current')), 'The current layer card must stay highlighted');
        const gravur = card('GRAVUR');
        assert(await gravur.isVisible() && await gravur.evaluate((el) => el.classList.contains('marked')), 'The new layer must be visible and marked');
        assert(!(await gravur.evaluate((el) => el.classList.contains('current'))), 'The new layer must not look current');
        assert(await gravur.locator('.layer-color-input').isEnabled() && await gravur.locator('select').first().isEnabled(),
          'Colour and linetype of the new layer must be editable right away');
        assert(await notice.isVisible() && /GRAVUR/.test(await notice.innerText()) && (await notice.innerText()).includes(`"${start}"`),
          `The notice must name the new layer and the current layer: ${await notice.innerText().catch(() => '')}`);
        assert(await makeCurrentBtn.isVisible(), 'The notice must offer Make current');
        assert((await state()).undoDepth === depth + 1, '+ Add must be one undo step');
        await shot('01-new-layer-kept-current');

        await key('Control+z');
        assert(!(await names()).includes('GRAVUR') && await current() === start, 'One Ctrl+Z must remove GRAVUR and keep the current layer');
        assert(!(await makeCurrentBtn.isVisible().catch(() => false)), 'After Undo the notice must not offer to make a missing layer current');
        await key('Control+y');
        assert((await names()).includes('GRAVUR') && await current() === start, 'Redo must bring GRAVUR back without making it current');
        return `GRAVUR created, "${start}" stays current and named in the panel; notice offers Make current; one Ctrl+Z / Redo`;
      });

      await recordStep('New layer', '+ Add SCHNITT > notice › Make current > draw a LINE', 'One click from the notice', async () => {
        await add('SCHNITT');
        assert(await current() !== 'SCHNITT', 'SCHNITT must not become current by itself');
        await makeCurrentBtn.click();
        await waitRaf(page);
        assert(await current() === 'SCHNITT', `Make current must make SCHNITT current, got "${await current()}"`);
        assert(await shownCurrent() === 'SCHNITT', 'The panel must name SCHNITT as current');
        assert(await card('SCHNITT').evaluate((el) => el.classList.contains('current')), 'The SCHNITT card must look current');
        assert(!(await makeCurrentBtn.isVisible().catch(() => false)), 'The notice must go once the layer is current');
        await key('Escape');
        for (const input of ['LINE', '0,0', '100,0', '']) await submitCli(page, input);
        await key('Escape');
        const doc = await getActiveDoc(page);
        const line = doc.entities.find((e) => e.type === 'line');
        assert(line?.layer === 'SCHNITT', `The outline must be drawn on SCHNITT, got ${line?.layer}`);
        await shot('02-make-current-from-notice');
        return 'Make current in the notice made SCHNITT current; the LINE is on SCHNITT';
      });

      await recordStep('Current layer', 'Layer Manager > ○ on GRAVUR; click / double-click a name', 'One clear click', async () => {
        await card('GRAVUR').locator('.layer-cur-btn').click();
        await waitRaf(page);
        assert(await current() === 'GRAVUR' && await shownCurrent() === 'GRAVUR', 'One click on ○ must make GRAVUR current');
        assert(/Current layer set to "GRAVUR"/.test(await historyText()), 'The history must say that GRAVUR is current');
        await card('SCHNITT').locator('.layer-name').click();
        await waitRaf(page);
        assert(await current() === 'GRAVUR', 'A single click on a name must only mark the layer, not make it current');
        assert(await card('SCHNITT').evaluate((el) => el.classList.contains('marked')), 'A clicked name must mark its layer');
        await card('SCHNITT').locator('.layer-name').dblclick();
        await waitRaf(page);
        assert(await current() === 'SCHNITT', 'A double-click on a name must make it current');
        return '○ makes GRAVUR current (history says so); a name click marks; a double-click makes SCHNITT current';
      });

      await recordStep('Duplicate name', 'Layer Manager > type gravur > + Add', 'Refused with a reason', async () => {
        const before = await names();
        await add('gravur');
        const error = panel.getByTestId('layer-add-error');
        assert(await error.isVisible() && /GRAVUR/.test(await error.innerText()), 'A second spelling must say that GRAVUR exists');
        assert(JSON.stringify(await names()) === JSON.stringify(before) && await current() === 'SCHNITT', 'Nothing may change');
        await panel.getByTestId('layer-add-input').fill('');
        return '"gravur" is refused as the existing GRAVUR; layers and current layer unchanged';
      });

      await recordStep('Delete current layer', 'Layer Manager > × on the current layer SCHNITT > Move to 0 > Ctrl+Z', 'Falls back to 0; one Undo', async () => {
        const depth = (await state()).undoDepth;
        await card('SCHNITT').locator('.ltog.danger').click();
        await waitRaf(page);
        assert(await current() === 'SCHNITT', 'The current layer must remain until confirmation');
        await page.getByTestId('layer-delete-target').selectOption('0');
        await page.getByTestId('layer-delete-move').click();
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(!doc.layers.some((l) => l.name === 'SCHNITT') && doc.currentLayer === '0', `Deleting the current layer must make 0 current, got ${doc.currentLayer}`);
        assert(doc.entities.every((e) => e.layer === '0'), 'The line must move to layer 0');
        assert(await shownCurrent() === '0', 'The panel must name 0 as current');
        assert(/Current layer set to "0"/.test(await historyText()), 'The history must say that 0 is current now');
        assert((await state()).undoDepth === depth + 1, 'Delete must be one undo step');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(doc.layers.some((l) => l.name === 'SCHNITT') && doc.currentLayer === 'SCHNITT', 'One Ctrl+Z must restore SCHNITT as current');
        assert(doc.entities.every((e) => e.layer === 'SCHNITT'), 'One Ctrl+Z must move the line back to SCHNITT');
        return 'Deleting the current layer makes 0 current and says so; one Ctrl+Z restores SCHNITT, current, with its line';
      });

      await recordStep('Other paths', 'Ribbon layer field > GRAVUR; -LAYER Make KONTUR; -LAYER New NEU', 'Same rule everywhere', async () => {
        await clickRibbonTab(page, 'Home');
        await page.locator('.layer-dropdown').selectOption('GRAVUR');
        await waitRaf(page);
        assert(await current() === 'GRAVUR' && await shownCurrent() === 'GRAVUR', 'The Ribbon field must make GRAVUR current and the panel follow');
        for (const input of ['-LAYER', 'M', 'KONTUR', '']) await submitCli(page, input);
        assert(await current() === 'KONTUR', '-LAYER Make must make the new layer current');
        assert(/Created layer "KONTUR" and made it current/.test(await historyText()), '-LAYER Make must say that it created KONTUR and made it current');
        for (const input of ['-LAYER', 'N', 'NEU', '']) await submitCli(page, input);
        assert((await names()).includes('NEU') && await current() === 'KONTUR', '-LAYER New must keep KONTUR current');
        assert(await shownCurrent() === 'KONTUR', 'The panel must name KONTUR');
        assert(await currentInSight(), 'The current layer must be in sight with many layers in the list');
        await shot('03-other-paths');
        return 'Ribbon field sets GRAVUR; -LAYER Make creates KONTUR as current and says so; -LAYER New keeps KONTUR';
      });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
    return 'New layers keep the current layer; ○, notice and double-click make a layer current; all paths agree';
  },
};
