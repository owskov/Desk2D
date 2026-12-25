import { selectLanguage } from '../select-language.mjs';
/** Fresh profile through first drawing, measurement, cleanup and recovery. */
export default {
  id: 'startup_cleanup',
  title: 'Quick setup, AREA, PowerScale, cleanup preview, Undo and Working Drawing recovery',
  commands: ['AREA', 'CALIBRATE', 'PREEXPORTAUDIT'],
  async run(ctx) {
    const {assert, submitCli, getActiveDoc, waitRaf, clickRibbonTab} = ctx;
    const {page, context, guards} = await ctx.openWorkflowPage({viewport: {width:1280, height:800}, enablePreview:false});
    const cli = async (...inputs) => { for (const input of inputs) await submitCli(page, input); await waitRaf(page); };
    const esc = async () => { await page.keyboard.press('Escape'); await waitRaf(page); };
    const setup = page.locator('.quick-setup');
    // Quick setup picks the start drawing with template buttons (b9f5cad68); the remaining lists are theme, language, units.
    const startWith = id => setup.getByTestId('welcome-template-' + id);
    const theme = setup.locator('select:has(option[value="light"])');
    const language = setup.getByTestId('settings-language-select');
    const units = setup.locator('select:has(option[value="in"])');
    const capture = async name => {
      if (process.env.DESK2D_SETUP_SHOTS) await page.screenshot({path:process.env.DESK2D_SETUP_SHOTS + '/' + name + '.png'});
    };
    try {
      page.setDefaultTimeout(4500);
      await setup.waitFor({timeout:4000});
      const welcome = page.getByTestId('open-welcome');
      const hide = setup.getByRole('checkbox');
      const pulse = () => welcome.evaluate(el => getComputedStyle(el).animationName);
      for (const width of [1440, 1100, 1280]) {
        await page.setViewportSize({width, height:800});
        const bounds = await welcome.boundingBox();
        assert(bounds && bounds.x >= width - 110 && bounds.x + bounds.width <= width, 'Welcome not visible at right of Home at ' + width);
        if (width >= 1280) assert(await page.locator('.cad-ribbon-strip').evaluate(el => el.scrollWidth <= el.clientWidth),
          'Welcome pushed tools off screen at ' + width);
        if (width === 1440) await capture('welcome-wide');
      }
      await page.emulateMedia({reducedMotion:'no-preference'});
      assert(await pulse() === 'welcome-pulse' && !await hide.isChecked(), 'First launch must invite setup without opting out');
      await capture('welcome-first');
      await page.emulateMedia({reducedMotion:'reduce'});
      assert(await pulse() === 'none', 'Welcome ignored reduced motion');
      await page.emulateMedia({reducedMotion:'no-preference'});
      await hide.check();
      // A slow connection: the German texts arrive only after Skip. The choice must still be kept, and the list must
      // show German meanwhile (startup-cleanup-sprog-01; before, Skip saved English and German was lost).
      let releaseGerman;
      const germanHeld = new Promise(resolve => { releaseGerman = resolve; });
      const germanFile = /\/assets\/locale-ui-de-[^/]+\.js$/;
      await context.route(germanFile, async route => { await germanHeld; await route.continue(); });
      await language.selectOption('de');
      const listWhileLoading = await language.inputValue();
      await setup.locator('.btn-secondary').click();
      releaseGerman();
      await page.waitForFunction(() => document.documentElement.lang === 'de', null, {timeout: 4500})
        .catch(() => { throw new Error('Skip before German had loaded lost the choice'); });
      await context.unroute(germanFile);
      assert(listWhileLoading === 'de', 'The language list jumped back to ' + listWhileLoading + ' while German loaded');
      await page.locator('.cad-ribbon-strip').getByText('Kreis', { exact: true }).first().waitFor();
      assert(await pulse() === 'welcome-pulse', 'Skip confirmed the setup');
      const originalSize = page.viewportSize();
      await page.setViewportSize({ width: 1280, height: 800 });
      for (const [code, label] of Object.entries({
        fr: 'Cercle', it: 'Cerchio', es: 'Círculo', pt: 'Círculo', nl: 'Cirkel',
        pl: 'Okrąg', sv: 'Cirkel', no: 'Sirkel', de: 'Kreis',
      })) {
        await selectLanguage(page, code);
        const strip = page.locator('.cad-ribbon-strip');
        await strip.getByText(label, { exact: true }).first().waitFor();
        await waitRaf(page);
        assert(await strip.evaluate(el => el.scrollWidth <= el.clientWidth + 1), code + ' Home exceeds 1280px');
        assert(await page.locator('.sample-select').evaluate(el => {
          const ctx = document.createElement('canvas').getContext('2d');
          const style = getComputedStyle(el);
          ctx.font = style.font;
          const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return available >= ctx.measureText(el.selectedOptions[0].textContent).width + 15;
        }), code + ' drawing picker clips its label');
      }
      await page.setViewportSize(originalSize);
      await page.reload();
      await setup.waitFor();
      assert(await setup.getByTestId('settings-language-select').inputValue() === 'de', 'Skip lost the selected language');
      assert(!await hide.isChecked() && await pulse() === 'welcome-pulse', 'Skip saved an unconfirmed choice');
      const survey = setup.locator('.progress-questions');
      const [purpose, industry] = await survey.locator('select').all();
      const saved = () => page.evaluate(() => localStorage.getItem('desk2d_progress_opt_v1'));
      assert(await saved() === null && await industry.isDisabled(), 'Skip must leave optional questions unanswered');
      await purpose.selectOption('study');
      await industry.selectOption('education');
      const share = survey.getByRole('checkbox');
      assert(!await share.isChecked(), 'Industry milestones require a separate choice');
      await share.check();
      await purpose.selectOption('work');
      assert(!await share.count() && await industry.inputValue() === 'unknown', 'Changing purpose kept stale industry');
      await industry.selectOption('metal');
      assert(!await share.isChecked() && await saved() === null, 'Editing answers submitted a choice');
      await startWith('blank-mm').click();
      await theme.selectOption('light');
      // Danish is fetched on demand (ca97f4d08): the setup keeps German until Danish is loaded, then switches by
      // itself, without Save or a restart, and never shows English or a mix in between.
      await page.evaluate(() => {
        const title = () => document.querySelector('.quick-setup #quick-title')?.textContent ?? '';
        const seen = window.__setupTitles = [title()];
        new MutationObserver(() => { if (title() !== seen.at(-1)) seen.push(title()); })
          .observe(document.querySelector('.quick-setup'), { subtree: true, childList: true, characterData: true });
      });
      await language.selectOption('da');
      await setup.getByRole('heading', { name: 'Hurtigopsætning', exact: true }).waitFor();
      const titles = await page.evaluate(() => window.__setupTitles);
      assert(JSON.stringify(titles) === JSON.stringify(['Schnelleinrichtung', 'Hurtigopsætning']),
        'Language did not go straight from German to Danish: ' + JSON.stringify(titles));
      assert(await language.inputValue() === 'da' && await setup.locator('.btn-secondary').innerText() === 'Spring over',
        'Language list and buttons must follow the Danish heading');
      await units.selectOption('in');
      assert(await startWith('blank-in').getAttribute('aria-pressed') === 'true', 'Inch units did not move the blank start to Blank Imperial');
      await setup.getByRole('button', { name: 'Gem svar' }).click();
      const retry = setup.getByRole('button', { name: 'Prøv igen' });
      await retry.waitFor();
      assert(await saved() === null && await industry.inputValue() === 'metal', 'Failed save consumed the form or lost the draft');
      assert((await setup.getByRole('alert').innerText()).includes('hverken gemt eller sendt'), 'Offline setup must not claim to have sent answers');
      await retry.click();
      assert(await saved() === null, 'Retry changed the usage preference');
      await capture('setup');
      await setup.locator('.btn-primary').click();
      await waitRaf(page);
      assert((await getActiveDoc(page)).entities.length === 0, 'Setup left the sample open');
      await page.reload();
      await page.waitForFunction(() => window.__DESK2D_TEST__?.getStateSummary().entityCount === 0);
      await page.waitForSelector('.cad-app[data-theme="light"]');
      const blank = await getActiveDoc(page);
      await setup.waitFor();
      assert(await survey.isVisible() && await purpose.inputValue() === 'unknown' && await saved() === null, 'Unavailable answers must be retryable without persisting the draft');
      assert(blank.settings.units === 'in' && await language.inputValue() === 'da' && await pulse() === 'none',
        'Confirmed setup must return with saved values and no pulse');
      await hide.check();
      await setup.locator('.btn-primary').click();
      await page.reload();
      await welcome.waitFor();
      await page.waitForTimeout(500); // Beyond the native file activation grace period.
      assert(!await setup.count() && await pulse() === 'none', 'Explicit opt-out did not survive restart');
      await page.getByTestId('ribbon-settings').click();
      const progress = page.locator('.progress-settings');
      const extended = progress.getByTestId('settings-progress-toggle');
      await extended.waitFor();
      assert(await extended.isChecked(), 'Saved extended statistics must be shown by the labelled checkbox');
      assert((await progress.innerText()).includes('Annuller fortryder dem ikke'), 'Immediate choices need a warning about Cancel');
      assert(!/^(On|Slået til)$/m.test(await progress.innerText()), 'Statistics status must identify what is enabled');
      await esc();
      await welcome.click();
      assert(await hide.isChecked(), 'Reopening reset the startup preference');
      await hide.uncheck();
      await esc();
      await welcome.click();
      assert(await hide.isChecked(), 'Escape saved an unwanted change');
      // Cancel in the reopened setup drops a language that is still loading: Danish stays.
      let releaseTurkish;
      const turkishHeld = new Promise(resolve => { releaseTurkish = resolve; });
      const turkishFile = /\/assets\/locale-ui-tr-[^/]+\.js$/;
      await context.route(turkishFile, async route => { await turkishHeld; await route.continue(); });
      await language.selectOption('tr');
      assert(await language.inputValue() === 'tr', 'The list must show the language being loaded');
      const turkishArrived = page.waitForResponse(turkishFile);
      await esc();
      releaseTurkish();
      await turkishArrived;
      await waitRaf(page);
      await context.unroute(turkishFile);
      assert(await page.locator('html').getAttribute('lang') === 'da' && await page.getByTestId('lang-toggle-btn').innerText().then(t => t.startsWith('DA')),
        'Cancel must drop a language that was still loading');
      await welcome.click();
      assert(await language.inputValue() === 'da', 'Reopened setup must show the kept language');
      await hide.uncheck();
      await setup.locator('.btn-primary').click();
      await page.reload();
      await setup.waitFor();
      await startWith('floorplan').click();
      await setup.locator('.btn-primary').click();
      await waitRaf(page);
      assert((await getActiveDoc(page)).entities.length > 0, 'Returning setup could not switch from blank to sample');
      await page.reload();
      await setup.waitFor();
      await startWith('blank-in').click();
      await setup.locator('.btn-primary').click();
      await waitRaf(page);
      assert((await getActiveDoc(page)).entities.length === 0, 'Returning setup could not switch back to blank');
      await cli('AREA','0,0','100,0','','100,50','0,50','');
      assert(/5000[.0]* in²/.test(await page.locator('.cli-log-line').allTextContents().then(lines=>lines.join(' '))), 'Area missing from command history');
      await capture('area');
      for (let i=0; i<2; ++i) { await cli('LINE','0,0','100,0'); await esc(); }
      await welcome.click();
      await startWith('floorplan').click();
      await units.selectOption('mm');
      await capture('welcome-reopened');
      await setup.locator('.btn-primary').click();
      const dirty = await getActiveDoc(page);
      assert(dirty.entities.length === 2 && dirty.settings.units === 'in', 'Welcome modified the open drawing');
      await page.getByTestId('ribbon-powerscale').click();
      await page.getByTestId('ribbon-powerscale-panel').locator('button').first().click();
      await cli('ALL', '0,0','100,0');
      const prompt = await page.evaluate(()=>window.__DESK2D_TEST__.getStateSummary().activeCommand?.prompt);
      assert(/measured 100[.0]* in/.test(prompt), 'Missing reference distance or unit: ' + prompt);
      await esc();
      await cli('PREEXPORTAUDIT');
      const panel = page.locator('.export-cleanup');
      await panel.locator('button').first().click();
      assert(/2 → 1/.test(await panel.innerText()) && (await getActiveDoc(page)).entities.length === 2, 'Expected non-mutating cleanup preview');
      await capture('cleanup');
      await panel.getByText('Udfør oprydning').click();
      await waitRaf(page);
      assert((await getActiveDoc(page)).entities.length === 1,'Cleanup did not remove the copy');
      await esc();
      await page.keyboard.press('Control+z');
      await waitRaf(page);
      assert((await getActiveDoc(page)).entities.length === 2,'One Undo did not restore both lines');
      await cli('RECTANG','0,0','100,50');
      await cli('RECTANG','200,0','300,50');
      await clickRibbonTab(page,'Noter');
      await page.locator('.cad-tool-btn').filter({hasText:'Arbejdstegning'}).first().click();
      await capture('recovery');
      await page.locator('.modal-card').getByText('Vælg emne',{exact:true}).click();
      await cli('W','199,-1','301,51','');
      await page.locator('.modal-card').getByText('Opret ark',{exact:true}).waitFor({timeout:3000});
      await capture('pick');
      await esc();
      await cli('UNITS');
      assert(await page.locator('.modal-card select[data-autofocus]').evaluate(el => el === document.activeElement), 'UNITS did not focus drawing units');
      await page.locator('.startup-defaults summary').click();
      await page.locator('.startup-defaults select:has(option[value="cm"])').selectOption('cm');
      await page.locator('.modal-card').getByText('Gem indstillinger',{exact:true}).click();
      await waitRaf(page);
      assert((await getActiveDoc(page)).settings.units === 'in', 'Changed current units when changing defaults');
      await page.getByTestId('ribbon-new').click();
      await waitRaf(page);
      assert((await getActiveDoc(page)).settings.units === 'cm', 'New drawing ignored changed defaults');
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,'Unexpected browser errors');
    } finally { await context.close(); }

    const fresh = await ctx.openWorkflowPage({enablePreview:false});
    try {
      const drop = async name => fresh.page.evaluate(fileName => {
        const d = new DataTransfer();
        const dxf = '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n2\n20\n5\n40\n10\n0\nENDSEC\n0\nEOF\n';
        d.items.add(new File([dxf],fileName));
        document.querySelector('.cad-app').dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));
      },name);
      await drop('first.dxf');
      await fresh.page.locator('.doc-tab').filter({hasText:'first.dxf'}).first().waitFor({timeout:5000});
      assert(await fresh.page.locator('.doc-tab').count() === 1 && !await fresh.page.locator('.quick-setup').count(), 'Drop left an unwanted setup or sample');
      await drop('second.dxf');
      await fresh.page.locator('.doc-tab').filter({hasText:'second.dxf'}).first().waitFor({timeout:5000});
      assert(await fresh.page.locator('.doc-tab').count() === 2,'Second drop replaced a user drawing');
      await fresh.page.getByTestId('open-welcome').click();
      await fresh.page.getByTestId('welcome-template-blank-mm').click();
      await fresh.page.locator('.quick-setup .usage-choice').first().click();
      assert(await fresh.page.evaluate(() => localStorage.getItem('desk2d_usage_counter_enabled_v1') === '0'
        && localStorage.getItem('desk2d_progress_opt_v1') === 'no' && !localStorage.getItem('desk2d_progress_v1')),
        'One click must disable both counters');
      await fresh.page.locator('.quick-setup .btn-primary').click();
      assert(await fresh.page.locator('.doc-tab').count() === 2 && (await getActiveDoc(fresh.page)).entities.length === 1,
        'Reopening setup replaced imported drawings');
    } finally { await fresh.context.close(); }
  },
};
