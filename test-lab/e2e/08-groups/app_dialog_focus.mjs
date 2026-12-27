// proeve-work-not-lost-01: the dialogs App draws itself (Rename, Save As, Export several) put the cursor where the user
// types, with one backdrop. Before the fix the shared dialog host drew a second, empty dialog behind them and moved
// the focus to it one frame after opening: a user who typed a new name and pressed Enter, without clicking the field
// first, renamed nothing and was left with the dialog open. The test types and presses keys like that user, with no
// click into the dialog.

export default {
  id: 'app_dialog_focus',
  title: 'Rename, Save As and Export several take the keyboard at once: type, Enter and Esc work without a click, one backdrop',
  commands: ['RENAMEDWG', 'SAVEAS', 'BATCHEXPORT'],
  async run(ctx) {
    const { assert, submitCli, waitRaf } = ctx;
    // Every case runs, so a failure shows the whole list; the section fails at the end if any case failed.
    const failures = [];
    const recordStep = (feature, entry, mode, fn) =>
      ctx.recordStep(feature, entry, mode, fn).catch((err) => { failures.push(`${feature} · ${entry}: ${String(err?.message || err).split('\n')[0]}`); });
    const { page } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const activeName = () => page.locator('.cad-doc-tabs-scroll .doc-tab.active > span:first-child').innerText().then((n) => n.trim());
    const activeTab = () => page.locator('.cad-doc-tabs-scroll .doc-tab.active').first();
    // Past the frame in which the old host took the focus back, plus a little time, as a user would wait to read.
    const settle = async () => { await waitRaf(page); await waitRaf(page); await page.waitForTimeout(250); await waitRaf(page); };
    const focusFacts = () => page.evaluate(() => {
      const el = document.activeElement;
      return {
        testid: el?.getAttribute?.('data-testid') ?? null,
        tag: el ? `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''}` : null,
        value: el instanceof HTMLInputElement ? el.value : null,
        selected: el instanceof HTMLInputElement ? el.selectionStart === 0 && el.selectionEnd === el.value.length && el.value.length > 0 : null,
        backdrops: document.querySelectorAll('.modal-backdrop').length,
        cards: document.querySelectorAll('.modal-card').length,
      };
    });
    const closed = (testid) => page.getByTestId(testid).waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false);
    const escape = async () => { await page.keyboard.press('Escape'); await waitRaf(page); };

    const routes = {
      'File menu': async () => { await page.getByTestId('ribbon-file-menu').click(); await page.getByTestId('file-menu-rename').click(); },
      'Double-click the tab': async () => { await activeTab().dblclick(); },
      'Tab menu': async () => { await activeTab().click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Rename…' }).click(); },
      RENAMEDWG: async () => { await submitCli(page, 'RENAMEDWG'); },
    };

    try {
      await ctx.startBlankViaRibbon(page);
      await settle();

      for (const [route, open] of Object.entries(routes)) {
        await recordStep('Rename without a click', route, 'Type a new name and press Enter', async () => {
          const before = await activeName();
          const name = `Ny ${route.replace(/\W+/g, '')}`;
          await open();
          await page.getByTestId('rename-drawing-dialog').waitFor({ timeout: 4000 });
          await settle();
          const f = await focusFacts();
          // The name field is ready to be typed over: focused with the old name selected, and only one dialog shown.
          const ready = f.testid === 'rename-drawing-input' && f.selected === true && f.backdrops === 1 && f.cards === 1;
          await page.keyboard.type(name);
          await page.keyboard.press('Enter');
          const shut = await closed('rename-drawing-dialog');
          if (!shut) await escape();
          await settle();
          const after = await activeName();
          assert(ready && shut && after.startsWith(name),
            `${route}: focus ${f.testid ?? f.tag} (old name selected: ${f.selected}), ${f.backdrops} backdrop(s), ${f.cards} dialog card(s); ` +
            `after typing and Enter the dialog ${shut ? 'closed' : 'stayed open'} and the tab is "${after}" (was "${before}", wanted "${name}")`);
          // After the dialog the keyboard belongs to the command line again: a typed command lands there.
          await page.keyboard.type('ZOOM');
          const cli = await page.getByTestId('cli-input').inputValue();
          await escape();
          await page.getByTestId('cli-input').fill('').catch(() => {});
          await settle();
          assert(/ZOOM$/i.test(cli.trim()), `${route}: after Rename, typing "ZOOM" gave the command line "${cli}"`);
          return `focus ${f.testid}, old name selected, 1 backdrop → "${after}"; then ZOOM typed on the command line`;
        });
      }

      await recordStep('Rename without a click', 'Esc', 'Esc closes and keeps the name', async () => {
        const before = await activeName();
        await routes['File menu']();
        await page.getByTestId('rename-drawing-dialog').waitFor({ timeout: 4000 });
        await settle();
        await page.keyboard.type('Not this');
        await page.keyboard.press('Escape');
        const shut = await closed('rename-drawing-dialog');
        if (!shut) await escape();
        await settle();
        const after = await activeName();
        assert(shut && after === before, `Esc: the dialog ${shut ? 'closed' : 'stayed open'} and the tab is "${after}" (was "${before}")`);
        return `closed, tab still "${after}"`;
      });

      await recordStep('Save As without a click', 'File menu › Save As', 'The file name takes the keyboard; Esc closes', async () => {
        await page.getByTestId('ribbon-file-menu').click();
        await page.getByTestId('file-menu-save-as').click();
        await page.getByTestId('save-as-dialog').waitFor({ timeout: 4000 });
        await settle();
        const f = await focusFacts();
        await page.keyboard.press('Escape');
        const shut = await closed('save-as-dialog');
        if (!shut) await escape();
        assert(f.testid === 'save-as-filename-input' && f.backdrops === 1 && f.cards === 1 && shut,
          `Save As: focus ${f.testid ?? f.tag}, ${f.backdrops} backdrop(s), ${f.cards} dialog card(s); Esc ${shut ? 'closed it' : 'left it open'}`);
        return 'focus on the file name, 1 backdrop, Esc closed it';
      });

      await recordStep('Export several without a click', 'File menu › Batch Export', 'The dialog takes the keyboard; Esc closes', async () => {
        await page.getByTestId('ribbon-file-menu').click();
        await page.getByTestId('file-menu-batch-export').click();
        await page.getByTestId('batch-export-dialog').waitFor({ timeout: 4000 });
        await settle();
        const f = await focusFacts();
        const inside = await page.evaluate(() => Boolean(document.activeElement?.closest?.('[data-testid="batch-export-dialog"]')));
        await page.keyboard.press('Escape');
        const shut = await closed('batch-export-dialog');
        if (!shut) await escape();
        assert(inside && f.backdrops === 1 && f.cards === 1 && shut,
          `Batch Export: focus ${f.testid ?? f.tag} (${inside ? 'inside' : 'outside'} the dialog), ${f.backdrops} backdrop(s), ${f.cards} dialog card(s); Esc ${shut ? 'closed it' : 'left it open'}`);
        return `focus ${f.testid ?? f.tag} inside the dialog, 1 backdrop, Esc closed it`;
      });
    } finally {
      await page.context().close().catch(() => {});
    }
    assert(failures.length === 0, `${failures.length} case(s) failed:\n${failures.join('\n')}`);
  },
};
