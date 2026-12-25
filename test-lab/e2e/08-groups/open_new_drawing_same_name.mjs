// faner-samme-navn: a user saves Drawing1.f2d, starts again with Quick setup's "Empty drawing" and opens the file.
// The new empty drawing already carries the name its first save would get (Drawing1.f2d), but it is no file: the
// opened file takes its place without a notice, exactly as after "Skip". The same holds for Open, a drop, a file
// handed over by the desktop app (Explorer, the Windows recent list) and the empty drawing left after closing the
// last tab. A new drawing with work in it is always kept, and it takes the next free name so the two tabs differ.
// The saved file is written by the app itself into this browser context's private storage (OPFS); the only thing
// simulated is the system Save dialog (and, for the desktop step, the host that hands over the file).
const TEXT = {
  en: {
    first: 'Drawing1.f2d', second: 'Drawing2.f2d',
    renamed: /The new drawing "Drawing1\.f2d" is now called "Drawing2\.f2d", so it can be told apart from the opened file "Drawing1\.f2d"/,
  },
  da: {
    first: 'Tegning1.f2d', second: 'Tegning2.f2d',
    renamed: /Den nye tegning "Tegning1\.f2d" hedder nu "Tegning2\.f2d", så den kan skelnes fra den åbnede fil "Tegning1\.f2d"/,
  },
};
const CANNOT_TELL = /cannot tell whether|kan ikke afgøre/;

export default {
  id: 'open_new_drawing_same_name',
  title: 'A saved Drawing1.f2d opened into an untouched new Drawing1 takes its place; a new drawing with work is kept under the next free name',
  commands: ['OPEN', 'NEW', 'SAVE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;

    const tabNames = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()
      .then((names) => names.map((n) => n.trim()));
    const noErrors = (guards) =>
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        'Unexpected browser errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 300));
    const noticeText = async (page) => {
      const n = page.getByTestId('file-notice');
      return (await n.count()) ? (await n.innerText()).trim() : '';
    };
    // Quick setup with the mouse: language, then "Empty drawing" and "Start drawing", or "Skip".
    const quickSetup = async (page, lang, how) => {
      const setup = page.locator('.quick-setup');
      await setup.waitFor({ timeout: 6000 });
      if (lang !== 'en') await setup.getByTestId('settings-language-select').selectOption(lang);
      if (how === 'blank') {
        await setup.locator('.startup-fields select').first().selectOption('blank');
        await setup.locator('.btn-primary').click();
      } else {
        await setup.locator('.btn-secondary').click();
      }
      await setup.waitFor({ state: 'detached', timeout: 4000 });
      await waitRaf(page);
    };
    const fresh = async (lang, how = 'blank') => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      await quickSetup(opened.page, lang, how);
      return opened;
    };
    const drawCircle = async (page) => {
      for (const input of ['CIRCLE', '0,0', '25']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const drawLine = async (page) => {
      for (const input of ['LINE', '0,0', '40,0', '']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };

    // The user's own saved drawing: Quick setup "Empty drawing", one circle, Ctrl+S into the simulated Save dialog.
    const savedDrawing = async (lang) => {
      const { page, context } = await fresh(lang);
      try {
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
          });
        });
        const name = TEXT[lang].first;
        await drawCircle(page);
        await page.getByTestId('cli-input').press('Control+s');
        await page.locator(`.doc-tab.active[title^="${name}"]:not([title*="*"])`).waitFor({ timeout: 8000 });
        const text = await page.evaluate(async (n) => (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).text(), name);
        assert(text.length > 0, `Saving ${name} wrote no bytes`);
        return { name, mimeType: 'application/octet-stream', buffer: Buffer.from(text), entities: (await getActiveDoc(page)).entities.length };
      } finally { await context.close(); }
    };
    const saved = { en: await savedDrawing('en'), da: await savedDrawing('da') };

    // The ways a file arrives. Each resolves once the file's tab is active.
    const waitForOpened = async (page, file) => {
      await page.waitForFunction(([name, n]) => {
        const active = (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').trim();
        let count = -1;
        try { count = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length; } catch { /* still opening */ }
        return active.endsWith(name) && count === n;
      }, [file.name, file.entities], { timeout: 8000 }).catch(async () => {
        throw new Error(`"${file.name}" did not open (tabs: ${(await tabNames(page)).join(', ')})`);
      });
      await waitRaf(page);
    };
    const openWithMouse = async (page, file) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
      await chooser.setFiles([file]);
      await waitForOpened(page, file);
    };
    const dropOnCanvas = async (page, file) => {
      const transfer = await page.evaluateHandle(({ name, text }) => {
        const d = new DataTransfer();
        d.items.add(new File([text], name));
        return d;
      }, { name: file.name, text: file.buffer.toString() });
      const canvas = page.locator('canvas').first();
      const box = await canvas.boundingBox();
      const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      await page.mouse.move(at.clientX, at.clientY);
      for (const type of ['dragenter', 'dragover', 'drop']) await canvas.dispatchEvent(type, { dataTransfer: transfer, ...at });
      await waitForOpened(page, file);
    };

    const ways = [
      ['Quick Access > Open (mouse)', openWithMouse],
      ['Drop the file on the drawing area (mouse)', dropOnCanvas],
    ];
    for (const lang of ['en', 'da']) {
      const t = TEXT[lang];
      const file = saved[lang];
      for (const [entry, open] of ways) {
        await recordStep(`Empty drawing, then the saved file (${lang})`, `Quick setup > Empty drawing > ${entry}`, 'The file takes the empty tab, no notice', async () => {
          const { page, context, guards } = await fresh(lang);
          try {
            const before = await tabNames(page);
            assert(JSON.stringify(before) === JSON.stringify([t.first]), `Quick setup should leave one empty "${t.first}" (tabs: ${before.join(', ')})`);
            await open(page, file);
            const after = await tabNames(page);
            assert(JSON.stringify(after) === JSON.stringify([t.first]), `Expected only the opened "${t.first}", got tabs ${after.join(', ')}`);
            const notice = await noticeText(page);
            assert(!CANNOT_TELL.test(notice), `A notice still says Desk2D cannot tell: "${notice}"`);
            noErrors(guards);
            return `Tabs ${before.join(', ')} → ${after.join(', ')} (${file.entities} objects), notice "${notice}"`;
          } finally { await context.close(); }
        });
      }

      await recordStep(`New drawing with work, then the saved file (${lang})`, 'Quick setup > Empty drawing > draw a line > Quick Access > Open (mouse)',
        'Both tabs stay, the new drawing takes the next free name', async () => {
          const { page, context, guards } = await fresh(lang);
          try {
            await drawLine(page);
            await openWithMouse(page, file);
            const after = await tabNames(page);
            assert(JSON.stringify(after) === JSON.stringify([`${t.second} *`, t.first]),
              `Expected the unsaved "${t.second} *" next to the opened "${t.first}", got ${after.join(', ')}`);
            const notice = await noticeText(page);
            assert(!CANNOT_TELL.test(notice), `A notice still says Desk2D cannot tell: "${notice}"`);
            const line = page.getByTestId('cli-history').locator('.cli-log-line').filter({ hasText: t.second }).last();
            await line.waitFor({ timeout: 4000 });
            const said = (await line.innerText()).trim();
            assert(t.renamed.test(said), `History line about the new name: got "${said}"`);
            await page.locator('.cad-doc-tabs-scroll .doc-tab').first().click();
            await waitRaf(page);
            const kept = await getActiveDoc(page);
            assert(kept.entities.length === 1 && kept.name === t.second.replace(/\.f2d$/, ''),
              `The new drawing lost its line or name (${kept.entities.length} objects, "${kept.name}")`);
            noErrors(guards);
            return `Tabs ${after.join(', ')}; history "${said}"`;
          } finally { await context.close(); }
        });
    }

    await recordStep('Last tab closed, then the saved file (en)', 'Skip > close the sample tab (×) > Quick Access > Open (mouse)', 'The file takes the empty tab', async () => {
      const { page, context, guards } = await fresh('en', 'skip');
      try {
        await page.locator('.cad-doc-tabs-scroll .doc-tab.active .doc-tab-close').click();
        await page.waitForFunction((n) => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').trim() === n,
          TEXT.en.first, { timeout: 4000 });
        await openWithMouse(page, saved.en);
        const after = await tabNames(page);
        assert(JSON.stringify(after) === JSON.stringify([TEXT.en.first]), `Expected only the opened "${TEXT.en.first}", got ${after.join(', ')}`);
        noErrors(guards);
        return `Tabs ${after.join(', ')}`;
      } finally { await context.close(); }
    });

    await recordStep('Desktop: file handed over by Windows (en)', 'Quick setup > Empty drawing > double-click the file in Explorer or the recent list',
      'The file takes the empty tab, no notice', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
        try {
          // The desktop host hands over files through take_pending_open_files; nothing else is answered.
          await page.addInitScript(() => {
            window.__deskPending = [];
            window.__TAURI_INTERNALS__ = {
              invoke: async (cmd) => (cmd === 'take_pending_open_files' ? window.__deskPending.splice(0) : null),
            };
          });
          await page.reload({ waitUntil: 'load' });
          await quickSetup(page, 'en', 'blank');
          const before = await tabNames(page);
          await page.evaluate(({ name, bytes }) => {
            window.__deskPending.push({ name, bytes, origin_id: 'origin-1' });
            window.dispatchEvent(new Event('desk2d:pending-open-files'));
          }, { name: saved.en.name, bytes: [...saved.en.buffer] });
          await waitForOpened(page, saved.en);
          const after = await tabNames(page);
          assert(JSON.stringify(after) === JSON.stringify([TEXT.en.first]), `Expected only the opened "${TEXT.en.first}", got ${after.join(', ')}`);
          const notice = await noticeText(page);
          assert(!CANNOT_TELL.test(notice), `A notice still says Desk2D cannot tell: "${notice}"`);
          noErrors(guards);
          return `Tabs ${before.join(', ')} → ${after.join(', ')}`;
        } finally { await context.close(); }
      });
  },
};
