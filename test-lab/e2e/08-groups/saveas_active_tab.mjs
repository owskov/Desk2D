// saveas-kommando-forkert-fane-01 (#176): SAVEAS / SA typed on the command line must save the drawing the user is
// working in. Before the fix the command opened the dialog without a target tab, so it saved the tab Save As was
// last opened for (also when only opened and cancelled) or nothing ("The drawing was closed").
// The same check covers RENAMEDWG, ETRANSMIT, PLOT, SPLITPARTS and BATCHEXPORT.
// Only the system Save dialog is simulated: it returns a file in this browser context's private storage (OPFS),
// which the browser writes and reads for real. The saved file is reopened in a fresh page to see what it holds.

const FORMATS = ['f2d', 'dxf', 'dwg'];
const MIME = { f2d: 'application/json', dxf: 'application/dxf', dwg: 'application/acad' };

export default {
  id: 'saveas_active_tab',
  title: 'SAVEAS, SA and the other one-tab commands on the command line act on the active tab, never on a tab used before',
  commands: ['SAVEAS', 'RENAMEDWG', 'ETRANSMIT', 'PLOT', 'SPLITPARTS', 'BATCHEXPORT'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, getActiveDoc } = ctx;
    // Every case runs, so a failure shows the whole matrix; the section fails at the end if any case failed.
    const failures = [];
    const recordStep = (feature, entry, mode, fn) =>
      ctx.recordStep(feature, entry, mode, fn).catch((err) => { failures.push(`${feature}: ${String(err?.message || err).split('\n')[0]}`); });

    const fresh = async (enablePreview = false) => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview });
      const { page } = opened;
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: async ({ suggestedName }) => {
            const root = await navigator.storage.getDirectory();
            return root.getFileHandle(suggestedName, { create: true });
          },
        });
      });
      await waitRaf(page);
      return opened;
    };
    const summary = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const tabTitles = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab').evaluateAll((els) =>
      els.map((el) => (el.getAttribute('title') ?? '').split(' — ')[0]));
    const tabCount = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab').count();
    const waitTabs = (page, n) => page.waitForFunction((count) =>
      document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === count, n, { timeout: 8000 });
    const clickTab = async (page, idx) => {
      await page.locator('.cad-doc-tabs-scroll .doc-tab').nth(idx).locator('span').first().click();
      await waitRaf(page);
    };
    const storedFile = (page, name) => page.evaluate(async (n) => {
      const root = await navigator.storage.getDirectory();
      const bytes = new Uint8Array(await (await (await root.getFileHandle(n)).getFile()).arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    }, name);
    const noErrors = (guards) =>
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Unexpected browser errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 300)}`);

    // Tab A: a blank drawing with one line. Tab B: a new blank drawing with one circle r 25 (mouse "+" or Alt+N).
    const twoTabs = async (page) => {
      await ctx.startBlankViaRibbon(page);
      for (const input of ['LINE', '0,0', '40,0', '']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      const aIdx = await page.locator('.cad-doc-tabs-scroll .doc-tab').evaluateAll((els) => els.findIndex((el) => el.classList.contains('active')));
      return { aIdx };
    };
    const addTabB = async (page, path, aIdx) => {
      const before = await tabCount(page);
      if (path === 'mouse') await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
      else {
        await page.getByTestId('cli-input').focus();
        await page.keyboard.press('Alt+n');
      }
      await waitTabs(page, before + 1);
      await waitRaf(page);
      const bIdx = before;
      assert(bIdx !== aIdx, 'Tab B must be a new tab');
      for (const input of ['CIRCLE', '100,100', '25']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
      const s = await summary(page);
      assert(s.entityCountsByType.circle === 1 && !s.entityCountsByType.line, `Tab B must hold only the circle, got ${JSON.stringify(s.entityCountsByType)}`);
      return { bIdx };
    };
    // Save As opened on tab A and cancelled: mouse File menu › Save As… › Cancel, or Ctrl+Shift+S › Esc.
    const openAndCancelSaveAs = async (page, path) => {
      if (path === 'mouse') {
        await page.getByTestId('ribbon-file-menu').click();
        await page.getByTestId('file-menu-save-as').click();
      } else {
        await page.getByTestId('cli-input').press('Control+Shift+s');
      }
      const dlg = page.getByTestId('save-as-dialog');
      await dlg.waitFor({ timeout: 4000 });
      if (path === 'mouse') await dlg.getByRole('button', { name: /^Cancel$/ }).click();
      else await page.keyboard.press('Escape');
      await dlg.waitFor({ state: 'detached', timeout: 4000 });
    };

    for (const path of ['mouse', 'keyboard']) {
      for (const fmt of FORMATS) {
        for (const prior of [true, false]) {
          const cmd = path === 'keyboard' && fmt === 'dxf' ? 'SA' : 'SAVEAS';
          const label = `${cmd} on tab B saves B (.${fmt}, ${prior ? 'after Save As opened and cancelled on A' : 'no earlier Save As'}, ${path})`;
          await recordStep(label, `Tab A line${prior ? ' › Save As › Cancel' : ''} › tab B circle › ${cmd} › new name › Save › reopen`,
            'File holds B; A keeps its name and mark', async () => {
              const { page, context, guards } = await fresh();
              try {
                const { aIdx } = await twoTabs(page, path);
                if (prior) await openAndCancelSaveAs(page, path);
                const { bIdx } = await addTabB(page, path, aIdx);
                const before = await tabTitles(page);
                const bName = before[bIdx].replace(/ \*$/, '').replace(/\.[a-z0-9]+$/i, '');
                await submitCli(page, cmd);
                const dlg = page.getByTestId('save-as-dialog');
                await dlg.waitFor({ timeout: 4000 });
                const input = page.getByTestId('save-as-filename-input');
                const proposed = await input.inputValue();
                assert(proposed === bName, `${cmd} must propose the active tab's name "${bName}", got "${proposed}"`);
                const target = `B-kopi-${fmt}`;
                if (path === 'mouse') {
                  await input.click();
                  await input.fill(target);
                  await page.getByTestId(`save-as-fmt-${fmt}`).click();
                  await page.getByTestId('save-as-confirm-btn').click();
                } else {
                  await input.press('Control+a');
                  await page.keyboard.type(target);
                  await page.getByTestId(`save-as-fmt-${fmt}`).focus();
                  await page.keyboard.press('Space');
                  await input.focus();
                  await page.keyboard.press('Enter');
                }
                const extra = page.getByTestId('confirm-dialog-confirm');
                if (await extra.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
                  if (path === 'mouse') await extra.click();
                  else { await extra.focus(); await page.keyboard.press('Enter'); }
                }
                const fileName = `${target}.${fmt}`;
                await page.waitForFunction((n) => [...document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab')]
                  .some((el) => (el.getAttribute('title') ?? '').startsWith(`${n} —`)), fileName, { timeout: 15000 })
                  .catch(() => {});
                const s = await summary(page);
                assert(!s.lastLogs.some((l) => /The drawing was closed/.test(l)), `"The drawing was closed" shown while both tabs are open: ${s.lastLogs.slice(-4).join(' | ')}`);
                const after = await tabTitles(page);
                assert(after[aIdx] === before[aIdx], `Tab A must keep its name and unsaved mark: "${before[aIdx]}" → "${after[aIdx]}"`);
                assert(after[bIdx] === fileName, `Tab B must now be "${fileName}" and saved, got "${after[bIdx]}"`);
                const b64 = await storedFile(page, fileName);
                noErrors(guards);

                // Reopen the saved file in a fresh page, as a user opening it later would.
                const second = await fresh();
                try {
                  await ctx.startBlankViaRibbon(second.page);
                  const [chooser] = await Promise.all([second.page.waitForEvent('filechooser'), second.page.getByTestId('ribbon-open').click()]);
                  await chooser.setFiles([{ name: fileName, mimeType: MIME[fmt], buffer: Buffer.from(b64, 'base64') }]);
                  await second.page.waitForFunction((n) => (window.__DESK2D_TEST__.getStateSummary().activeTabName ?? '').startsWith(n.replace(/\.[^.]+$/, '')),
                    fileName, { timeout: 15000 });
                  await waitRaf(second.page);
                  const doc = await getActiveDoc(second.page);
                  const circles = doc.entities.filter((e) => e.type === 'circle' && Math.abs(e.radius - 25) < 1e-6);
                  const lines = doc.entities.filter((e) => e.type === 'line');
                  assert(circles.length === 1 && lines.length === 0,
                    `${fileName} must hold tab B (one circle r 25, no line), got ${doc.entities.map((e) => e.type).join(',') || 'nothing'}`);
                  noErrors(second.guards);
                } finally { await second.context.close(); }
                return `${fileName}: ${Buffer.from(b64, 'base64').length} bytes, reopened = circle r25; A stays "${after[aIdx]}"`;
              } finally { await context.close(); }
            });
        }
      }
    }

    // RENAMEDWG: rename dialog opened on tab A and cancelled, then RENAMEDWG on tab B renames B only.
    for (const path of ['mouse', 'keyboard']) {
      await recordStep(`RENAMEDWG on tab B renames B (${path})`, 'Tab A › rename › Cancel › tab B › RENAMEDWG', 'B renamed, A unchanged', async () => {
        const { page, context, guards } = await fresh();
        try {
          const { aIdx } = await twoTabs(page, path);
          const { bIdx } = await addTabB(page, path, aIdx);
          // Rename opened for tab A from its tab (double-click / context menu), then cancelled.
          await page.locator('.cad-doc-tabs-scroll .doc-tab').nth(aIdx).dblclick();
          const dlg = page.getByTestId('rename-drawing-dialog');
          await dlg.waitFor({ timeout: 4000 });
          if (path === 'mouse') await dlg.getByRole('button', { name: /^Cancel$/ }).click();
          else await page.keyboard.press('Escape');
          await dlg.waitFor({ state: 'detached', timeout: 4000 });
          await clickTab(page, bIdx);
          const before = await tabTitles(page);
          await submitCli(page, 'RENAMEDWG');
          await dlg.waitFor({ timeout: 4000 });
          const input = page.getByTestId('rename-drawing-input');
          const bName = before[bIdx].replace(/ \*$/, '').replace(/\.[a-z0-9]+$/i, '');
          assert((await input.inputValue()) === bName, `RENAMEDWG must propose "${bName}", got "${await input.inputValue()}"`);
          await input.fill('B-renamed');
          if (path === 'mouse') await page.getByTestId('rename-drawing-confirm-btn').click();
          else await input.press('Enter');
          await dlg.waitFor({ state: 'detached', timeout: 4000 });
          const after = await tabTitles(page);
          assert(after[aIdx] === before[aIdx], `Tab A must keep "${before[aIdx]}", got "${after[aIdx]}"`);
          assert(/^B-renamed\.f2d \*$/.test(after[bIdx]), `Tab B must be renamed, got "${after[bIdx]}"`);
          noErrors(guards);
          return `A "${after[aIdx]}", B "${after[bIdx]}"`;
        } finally { await context.close(); }
      });
    }

    // ETRANSMIT: the package dialog names the active drawing, not the one it was opened for before.
    await recordStep('ETRANSMIT on tab B packages B', 'Tab A › ETRANSMIT › Esc › tab B › ETRANSMIT', 'Package named after B', async () => {
      const { page, context, guards } = await fresh();
      try {
        const { aIdx } = await twoTabs(page, 'keyboard');
        await submitCli(page, 'ETRANSMIT');
        const name = page.getByTestId('package-file-name');
        await name.waitFor({ timeout: 4000 });
        const aName = await name.inputValue();
        await page.keyboard.press('Escape');
        await name.waitFor({ state: 'detached', timeout: 4000 });
        const { bIdx } = await addTabB(page, 'mouse', aIdx);
        const titles = await tabTitles(page);
        const bName = titles[bIdx].replace(/ \*$/, '').replace(/\.[a-z0-9]+$/i, '');
        await submitCli(page, 'ETRANSMIT');
        await name.waitFor({ timeout: 4000 });
        assert((await name.inputValue()) === bName && bName !== aName, `ETRANSMIT must name "${bName}", got "${await name.inputValue()}"`);
        await page.keyboard.press('Escape');
        noErrors(guards);
        return `A package "${aName}", B package "${bName}"`;
      } finally { await context.close(); }
    });
    // PLOT, SPLITPARTS and BATCHEXPORT keep no tab of their own: opened on A, closed, then run on B, they show B.
    await recordStep('PLOT on tab B exports B', 'Tab A › PLOT › Esc › tab B › PLOT › Download Vector PDF', 'PDF named after B', async () => {
      const { page, context, guards } = await fresh();
      try {
        const { aIdx } = await twoTabs(page);
        await submitCli(page, 'PLOT');
        const meta = page.getByTestId('plot-preview-meta');
        await meta.waitFor({ timeout: 4000 });
        await page.keyboard.press('Escape');
        await meta.waitFor({ state: 'detached', timeout: 4000 });
        const { bIdx } = await addTabB(page, 'mouse', aIdx);
        const bName = (await tabTitles(page))[bIdx].replace(/ \*$/, '').replace(/\.[a-z0-9]+$/i, '');
        await submitCli(page, 'PLOT');
        await meta.waitFor({ timeout: 4000 });
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }),
          page.getByRole('button', { name: /Download Vector PDF/ }).click()]);
        const name = download.suggestedFilename();
        assert(name.startsWith(bName) && name.endsWith('.pdf'), `PLOT on B must export "${bName}…pdf", got "${name}"`);
        noErrors(guards);
        return `PDF "${name}"`;
      } finally { await context.close(); }
    });
    await recordStep('SPLITPARTS on tab B splits B', 'Tab A › SPLITPARTS › close › tab B › SPLITPARTS', 'Counts B\'s part', async () => {
      const { page, context, guards } = await fresh(true); // Split Parts is a Preview feature
      try {
        const { aIdx } = await twoTabs(page);
        await submitCli(page, 'SPLITPARTS');
        const dlg = page.getByTestId('split-parts-dialog');
        await dlg.waitFor({ timeout: 4000 });
        const aPill = (await page.getByTestId('split-part-count-pill').innerText()).trim();
        await page.keyboard.press('Escape');
        await dlg.waitFor({ state: 'detached', timeout: 4000 });
        const { bIdx } = await addTabB(page, 'mouse', aIdx);
        // A second circle, so B's count (2 parts) cannot be mistaken for A's.
        for (const input of ['CIRCLE', '200,100', '10']) await submitCli(page, input);
        await page.keyboard.press('Escape');
        await clickTab(page, bIdx);
        await submitCli(page, 'SPLITPARTS');
        await dlg.waitFor({ timeout: 4000 });
        const bPill = (await page.getByTestId('split-part-count-pill').innerText()).trim();
        assert(/^2 parts$/.test(bPill) && aPill !== bPill, `SPLITPARTS on B (two circles) must count 2 parts, got "${bPill}" (A: "${aPill}")`);
        await page.keyboard.press('Escape');
        noErrors(guards);
        return `A "${aPill}", B "${bPill}"`;
      } finally { await context.close(); }
    });
    await recordStep('BATCHEXPORT lists every tab', 'Tab A › BATCHEXPORT › Esc › tab B › BATCHEXPORT', 'Both tabs listed', async () => {
      const { page, context, guards } = await fresh();
      try {
        const { aIdx } = await twoTabs(page);
        const dlg = page.getByTestId('batch-export-dialog');
        await submitCli(page, 'BATCHEXPORT');
        await dlg.waitFor({ timeout: 4000 });
        await page.keyboard.press('Escape');
        await dlg.waitFor({ state: 'detached', timeout: 4000 });
        await addTabB(page, 'mouse', aIdx);
        await submitCli(page, 'BATCHEXPORT');
        await dlg.waitFor({ timeout: 4000 });
        const rows = await page.getByTestId('batch-tab-checklist').locator('label').allInnerTexts();
        // The start drawing may stay as a third tab; A and B must both be there.
        assert(rows.some((r) => r.includes('Drawing1')) && rows.some((r) => r.includes('Drawing2')),
          `BATCHEXPORT must list both tabs, got ${JSON.stringify(rows)}`);
        await page.keyboard.press('Escape');
        noErrors(guards);
        return `${rows.length} tabs listed`;
      } finally { await context.close(); }
    });
    assert(!failures.length, `${failures.length} case(s) failed:\n${failures.join('\n')}`);
  },
};
