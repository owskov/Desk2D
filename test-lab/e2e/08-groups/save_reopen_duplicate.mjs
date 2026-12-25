// bank-f-052-01: opening a file that is already open is recognised by its name and bytes. After a save the tab
// must be recognised by the bytes it just wrote, and after "Save As" under the same name it must not be found
// from the file it left (that would bind the original to the moved tab and its next Ctrl+S).
// Only the system Save dialog is simulated: it returns a file in this browser context's private storage (OPFS),
// which the browser writes and reads for real. Fixtures are synthetic one-circle DXF files.
const circleDxf = (r) => `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n${r}\n0\nENDSEC\n0\nEOF\n`;

const TEXT = {
  en: {
    switched: '"plan-a.dxf" is already open. Switched to its tab.',
    unknown: /"plan-a\.dxf" is already open, but Desk2D cannot tell whether this is the same file/,
  },
  da: {
    switched: '"plan-a.dxf" er allerede åben. Skiftede til fanen.',
    unknown: /"plan-a\.dxf" er allerede åben, men Desk2D kan ikke afgøre, om det er den samme fil/,
  },
};

export default {
  id: 'save_reopen_duplicate',
  title: 'After Ctrl+S the same file opened again switches to its tab; after Save As the original never does',
  commands: ['OPEN', 'SAVE', 'SAVEAS'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf } = ctx;

    const fresh = async (lang, { picker }) => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      const { page } = opened;
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        if (lang !== 'en') await setup.getByTestId('settings-language-select').selectOption(lang);
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate((usePicker) => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: usePicker ? async ({ suggestedName }) => {
            const root = await navigator.storage.getDirectory();
            return root.getFileHandle(suggestedName, { create: true });
          } : undefined,
        });
      }, picker);
      await waitRaf(page);
      return opened;
    };
    const tabNames = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()
      .then((names) => names.map((n) => n.trim()));
    const activeName = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab.active > span:first-child').innerText()
      .then((n) => n.trim());
    const dxf = (name, text) => ({ name, mimeType: 'application/dxf', buffer: Buffer.from(text) });
    // Mouse: Quick Access "Open", then the system file picker (Playwright fills the picker).
    const openWithMouse = async (page, files) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
      await chooser.setFiles(files);
    };
    const openAndWaitForTabs = async (page, files, count) => {
      await openWithMouse(page, files);
      await page.waitForFunction(([n, name]) => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === n &&
        (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').trim().endsWith(name),
      [count, files[files.length - 1].name], { timeout: 8000 });
      await waitRaf(page);
    };
    const drawLine = async (page, x) => {
      for (const input of ['LINE', `${x},0`, `${x + 40},0`, '']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const savedTab = (page) => page.locator('.doc-tab.active[title^="plan-a.dxf"]:not([title*="*"])');
    const ctrlS = async (page) => {
      await page.getByTestId('cli-input').press('Control+s');
      await savedTab(page).waitFor({ timeout: 8000 });
    };
    const storedFile = (page, name) => page.evaluate(async (n) => {
      const root = await navigator.storage.getDirectory();
      return (await (await root.getFileHandle(n)).getFile()).text();
    }, name);
    const notice = (page) => page.getByTestId('file-notice');
    const noErrors = (guards) =>
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');

    for (const lang of ['en', 'da']) {
      const t = TEXT[lang];

      await recordStep(`Ctrl+S, then open the saved file (${lang})`, 'Open > draw > Ctrl+S twice > Open the saved file (mouse + keyboard)',
        'Switches to the saved tab, no copy', async () => {
          const { page, context, guards } = await fresh(lang, { picker: true });
          try {
            await openAndWaitForTabs(page, [dxf('plan-a.dxf', circleDxf(5))], 1);
            await openAndWaitForTabs(page, [dxf('plan-b.dxf', circleDxf(6))], 2);
            await page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: 'plan-a.dxf' }).click();
            // First Ctrl+S asks where to save (the Save dialog), the second writes straight into that file.
            await drawLine(page, 0);
            await ctrlS(page);
            await drawLine(page, 50);
            await ctrlS(page);
            const written = await storedFile(page, 'plan-a.dxf');
            assert(written.trimEnd().endsWith('EOF'), 'The saved DXF must be complete');
            await page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: 'plan-b.dxf' }).click();
            await openWithMouse(page, [dxf('plan-a.dxf', written)]);
            // The notice of the second Ctrl+S can still show while the file is read, so a visible notice alone is not
            // the answer. Wait for the switch; if it never comes, the check below fails with the notice actually shown.
            await notice(page).filter({ hasText: t.switched }).waitFor({ timeout: 8000 }).catch(() => {});
            await notice(page).waitFor({ timeout: 8000 });
            const shown = (await notice(page).innerText()).replace(/\s+/g, ' ');
            const tabs = await tabNames(page);
            assert(shown.includes(t.switched), `Opening the saved plan-a.dxf in ${lang} must switch to its tab, notice "${shown.slice(0, 200)}"`);
            assert(JSON.stringify(tabs) === JSON.stringify(['plan-a.dxf', 'plan-b.dxf']), `Opening the saved file added a tab (${tabs.join(', ')})`);
            assert((await activeName(page)) === 'plan-a.dxf', `The saved plan-a.dxf tab must be active, got "${await activeName(page)}"`);
            noErrors(guards);
            return `Saved twice (${written.length} bytes), reopened → ${tabs.join(', ')}; "${shown.slice(0, 80)}"`;
          } finally { await context.close(); }
        });

      await recordStep(`Download, then open the downloaded file (${lang})`, 'Open > draw > Ctrl+S (download) > Open it (mouse + keyboard)',
        'Switches to the saved tab, no copy', async () => {
          const { page, context, guards } = await fresh(lang, { picker: false });
          try {
            await openAndWaitForTabs(page, [dxf('plan-a.dxf', circleDxf(5))], 1);
            await drawLine(page, 0);
            const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }),
              page.getByTestId('cli-input').press('Control+s')]);
            assert(download.suggestedFilename() === 'plan-a.dxf', `Downloaded "${download.suggestedFilename()}"`);
            const file = await download.path();
            // The user confirms in the notice that the download finished.
            await page.getByTestId('file-notice-download-verified').click();
            await savedTab(page).waitFor({ timeout: 8000 });
            const written = (await import('node:fs')).readFileSync(file, 'utf8');
            await openWithMouse(page, [dxf('plan-a.dxf', written)]);
            await notice(page).waitFor({ timeout: 8000 });
            const shown = (await notice(page).innerText()).replace(/\s+/g, ' ');
            const tabs = await tabNames(page);
            assert(shown.includes(t.switched), `Opening the downloaded plan-a.dxf in ${lang} must switch to its tab, notice "${shown.slice(0, 200)}"`);
            assert(JSON.stringify(tabs) === JSON.stringify(['plan-a.dxf']), `Opening the downloaded file added a tab (${tabs.join(', ')})`);
            noErrors(guards);
            return `Downloaded ${written.length} bytes, reopened → ${tabs.join(', ')}`;
          } finally { await context.close(); }
        });

      await recordStep(`Save As under the same name, then open the original (${lang})`, 'Open > Save As plan-a.dxf elsewhere > Open the original (mouse + keyboard)',
        'Original opens in a new tab with an explanation; the moved tab is untouched', async () => {
          const { page, context, guards } = await fresh(lang, { picker: true });
          try {
            const original = circleDxf(5);
            await openAndWaitForTabs(page, [dxf('plan-a.dxf', original)], 1);
            await page.getByTestId('cli-input').press('Control+Shift+s');
            await page.getByTestId('save-as-filename-input').fill('plan-a');
            await page.getByTestId('save-as-fmt-dxf').click();
            await page.getByTestId('save-as-confirm-btn').click();
            const extra = page.getByTestId('confirm-dialog-confirm');
            if (await extra.waitFor({ timeout: 1500 }).then(() => true, () => false)) await extra.click();
            await savedTab(page).waitFor({ timeout: 8000 });
            const moved = await storedFile(page, 'plan-a.dxf');
            await openWithMouse(page, [dxf('plan-a.dxf', original)]);
            await notice(page).waitFor({ timeout: 8000 });
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 4000 })
              .catch(() => {});
            const shown = (await notice(page).innerText()).replace(/\s+/g, ' ');
            const tabs = await tabNames(page);
            assert(t.unknown.test(shown), `The original must not be taken for the moved tab in ${lang}, notice "${shown.slice(0, 220)}"`);
            assert(JSON.stringify(tabs) === JSON.stringify(['1. plan-a.dxf', '2. plan-a.dxf']), `Expected the original in a second tab, got ${tabs.join(', ')}`);
            assert((await activeName(page)) === '2. plan-a.dxf', 'The original must open in the new tab');
            assert((await storedFile(page, 'plan-a.dxf')) === moved, 'Opening the original changed the moved file');
            noErrors(guards);
            return `Tabs ${tabs.join(', ')}; "${shown.slice(0, 110)}"`;
          } finally { await context.close(); }
        });
    }
  },
};
