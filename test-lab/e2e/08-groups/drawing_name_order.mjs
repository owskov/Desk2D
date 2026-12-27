// The file picker writes into an isolated origin. In desktop mode intercept only the native
// host boundary, including the key used for a repeat save. No real file can be overwritten.
export default {
  id: 'drawing_name_order',
  title: 'Untitled files, templates, recovery and Save As keep distinct names in either order',
  commands: ['NEW', 'OPEN', 'SAVE', 'SAVEAS'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, submitCli, waitRaf } = ctx;
    for (const [lang, base] of [['en', 'Drawing'], ['da', 'Tegning']]) {
      const file = (n) => base + n + '.f2d';
      for (const desktop of [false, true]) {
        const mode = desktop ? 'desktop' : 'browser';
        await recordStep('Drawing names (' + lang + ', ' + mode + ')', 'Restore, open, save, new, template, Save As',
          'Only unsaved drawings yield their names and Save targets the right file', async () => {
            const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
            try {
              await page.addInitScript((native) => {
                window.writes = [];
                if (native) {
                  window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
                    if (cmd === 'take_pending_open_files') return [];
                    if (cmd !== 'save_exported_file') return null;
                    window.writes.push({ name: args.filename, key: args.directKey, remember: args.rememberKey });
                    return { saved: true, cancelled: false, path: args.filename };
                  } };
                } else {
                  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async ({ suggestedName }) => {
                    window.writes.push({ name: suggestedName });
                    return (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
                  } });
                }
              }, desktop);
              await page.reload();
              const setup = page.locator('.quick-setup');
              if (lang === 'da') await setup.getByTestId('settings-language-select').selectOption(lang);
              await setup.getByTestId('welcome-template-blank-mm').click();
              await setup.waitFor({ state: 'detached' });
              const tabs = page.locator('.cad-doc-tabs-scroll .doc-tab');
              const check = async (...numbers) => {
                await waitRaf(page);
                const names = (await tabs.locator('> span:first-child').allTextContents()).map(n => n.trim().replace(/ \*$/, ''));
                assert(names.join() === numbers.map(file).join(), mode + ' ' + lang + ': expected ' + numbers + ', got ' + names);
              };
              const line = async () => {
                for (const input of ['LINE', '0,0', '40,0', '']) await submitCli(page, input);
                await page.keyboard.press('Escape');
              };
              const save = async (n, as = false) => {
                const count = await page.evaluate(() => window.writes.length);
                await page.getByTestId('cli-input').press(as ? 'Control+Shift+s' : 'Control+s');
                if (as) {
                  await page.getByTestId('save-as-filename-input').fill(base + n);
                  await page.getByTestId('save-as-confirm-btn').click();
                }
                await page.waitForFunction(k => window.writes.length > k, count, { timeout: 8000 });
                const write = await page.evaluate(() => window.writes.at(-1));
                assert(write.name === file(n) && !write.key, 'Wrong first save target for ' + file(n));
                await page.locator('.doc-tab.active:not([title*="*"])').waitFor({ timeout: 8000 });
                if (!desktop) {
                  const written = await page.evaluate(async name => {
                    const handle = await (await navigator.storage.getDirectory()).getFileHandle(name);
                    return JSON.parse(await (await handle.getFile()).text()).document.entities;
                  }, file(n));
                  assert(written.some(e => e.type === 'line'), 'Saved file lost the line');
                } else {
                  await line();
                  await page.getByTestId('cli-input').press('Control+s');
                  await page.waitForFunction(k => window.writes.length === k + 2, count, { timeout: 8000 });
                  const repeat = await page.evaluate(() => window.writes.at(-1));
                  assert(write.remember && repeat.key === write.remember && repeat.name === file(n),
                    'Repeat save did not reuse the chosen destination for ' + file(n));
                  await page.locator('.doc-tab.active:not([title*="*"])').waitFor({ timeout: 8000 });
                }
              };
              // Seed one legacy recovery copy without a source path, then open a file of that name.
              await line();
              const text = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
              await page.getByTestId('cli-input').press('Control+z');
              await page.locator('.doc-tab.active:not([title*="*"])').waitFor();
              await page.evaluate(({ text, name }) => {
                localStorage.setItem('free2dcad_autosave_inst_names', text);
                localStorage.setItem('free2dcad_autosave_index_v3', JSON.stringify([{ id: 'names', name, updatedAt: Date.now() - 120000 }]));
              }, { text, name: base + 1 });
              await page.reload();
              await page.getByTestId('recovery-restore-all').click({ timeout: 10000 });
              await page.locator('.doc-tab.active[title*="*"]').waitFor({ timeout: 8000 });
              await check(1);
              const other = JSON.parse(text);
              other.document.name = 'Internal';
              other.document.entities = [];
              if (desktop) {
                await page.getByTestId('file-open-input').setInputFiles({
                  name: file(1), mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(other)),
                });
              } else {
                const transfer = await page.evaluateHandle(({ text, name }) => {
                  const data = new DataTransfer();
                  data.items.add(new File([text], name));
                  return data;
                }, { text: JSON.stringify(other), name: file(1) });
                const canvas = page.locator('canvas').first();
                for (const type of ['dragenter', 'dragover', 'drop']) await canvas.dispatchEvent(type, { dataTransfer: transfer });
              }
              await tabs.nth(1).waitFor();
              await check(2, 1);
              await tabs.first().click();
              assert((await getActiveDoc(page)).entities.length === 1, 'Recovered line lost');
              await save(2);
              await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
              await check(2, 1, 3);
              await page.getByTestId('tabs-new-template-menu').click();
              await page.getByTestId('new-template-floorplan-empty-mm').click();
              await check(2, 1, 3, 4);
              await tabs.nth(2).click();
              await line();
              await save(4, true);
              await check(2, 1, 4, 3);
              await tabs.nth(3).click();
              assert((await getActiveDoc(page)).name === base + 3, 'Template did not move to the free name');
              assert(!guards.telemetry.pageErrors.length, 'Unexpected page errors');
              return mode + ' ' + lang + ': ' + (await tabs.allTextContents()).join(', ');
            } finally { await context.close(); }
          });
      }
    }
  },
};
