// ny-fane-navne-dubletfil-01: three things a user meets around tabs and file names.
// 1. "+ New" names the tab in the user's language with the default .f2d format, and the history line is shown in
//    that language (the stored log line stays English).
// 2. The close dialog names the drawing exactly as its tab does, extension included.
// 3. Opening a file that is already open switches to its tab with a short notice (same name and the same bytes).
//    A file with the same name but other contents still opens in a new tab, and the notice says why.
// Fixtures are synthetic one-circle DXF files.
const circleDxf = (r) => `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n${r}\n0\nENDSEC\n0\nEOF\n`;

const TEXT = {
  en: {
    first: 'Drawing1.f2d', tab: 'Drawing2.f2d', history: /^NEW: Opened blank F2D drawing "Drawing2\.f2d"/,
    switched: '"plan-a.dxf" is already open. Switched to its tab.',
    unsaved: '"plan-a.dxf" is already open with unsaved changes. Switched to its tab.',
    differs: /"plan-a\.dxf" is already open, but this file has different contents.*"3\. plan-a\.dxf"/,
    copy: 'Open a second copy',
  },
  da: {
    // Skip leaves the original English tab in place. The first Danish name is still free.
    first: 'Drawing1.f2d', tab: 'Tegning1.f2d', history: /^Åbnede en tom F2D-tegning "Tegning1\.f2d"/,
    switched: '"plan-a.dxf" er allerede åben. Skiftede til fanen.',
    unsaved: '"plan-a.dxf" er allerede åben med ugemte ændringer. Skiftede til fanen.',
    differs: /"plan-a\.dxf" er allerede åben, men denne fil har et andet indhold.*"3\. plan-a\.dxf"/,
    copy: 'Åbn en kopi i ny fane',
  },
};

export default {
  id: 'new_tab_names_duplicate',
  title: '"+ New" is named in the user\'s language; close dialog shows the full name; the same file opened again switches to its tab',
  commands: ['NEW', 'OPEN', 'CLOSE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;

    const fresh = async (lang) => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      const { page } = opened;
      // A first-time user picks the language in Quick setup and skips the rest (mouse).
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        if (lang !== 'en') await setup.getByTestId('settings-language-select').selectOption(lang);
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await waitRaf(page);
      return opened;
    };
    const tabNames = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()
      .then((names) => names.map((n) => n.trim()));
    const activeName = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab.active > span:first-child').innerText()
      .then((n) => n.trim());
    const file = (name, r) => ({ name, mimeType: 'application/dxf', buffer: Buffer.from(circleDxf(r)) });
    // Mouse: Quick Access "Open", then the system file picker (Playwright fills the picker).
    const openWithMouse = async (page, files) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
      await chooser.setFiles(files);
    };
    // The first file replaces the untouched start drawing (bank-f-035), so wait for the tab count the user sees.
    const openAndWaitForTabs = async (page, files, count) => {
      await openWithMouse(page, files);
      await page.waitForFunction(([n, name]) => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === n &&
        (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').trim().endsWith(name),
      [count, files[files.length - 1].name], { timeout: 8000 });
      await waitRaf(page);
    };
    const notice = (page) => page.getByTestId('file-notice');
    const drawLine = async (page) => {
      for (const input of ['LINE', '0,0', '40,0', '']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const noErrors = (guards) =>
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');

    for (const lang of ['en', 'da']) {
      const t = TEXT[lang];

      await recordStep(`"+ New" tab name (${lang})`, 'Tab bar + (mouse)', 'Named in the user\'s language, default .f2d', async () => {
        const { page, context, guards } = await fresh(lang);
        try {
          // Quick setup now starts on the first blank drawing. The next one must skip its name.
          const start = await activeName(page);
          assert(start === t.first, `Expected the blank start tab "${t.first}", got "${start}"`);
          await page.locator('.cad-doc-tabs-actions .doc-tab-add').first().click();
          await waitRaf(page);
          const name = await activeName(page);
          assert(name === t.tab, `"+ New" in ${lang}: expected tab "${t.tab}", got "${name}"`);
          const line = page.getByTestId('cli-history').locator('.cli-log-line').filter({ hasText: t.tab }).last();
          await line.waitFor({ timeout: 4000 });
          const shown = (await line.innerText()).trim();
          assert(t.history.test(shown), `"+ New" history line in ${lang}: got "${shown}"`);
          noErrors(guards);
          return `Tab "${name}", history "${shown}"`;
        } finally { await context.close(); }
      });

      await recordStep(`Close dialog names the file (${lang})`, 'Open > draw > tab × (mouse)', 'Full name with extension', async () => {
        const { page, context, guards } = await fresh(lang);
        try {
          await openAndWaitForTabs(page, [file('Shim-plate.dxf', 7)], 1);
          await drawLine(page);
          await page.locator('.cad-doc-tabs-scroll .doc-tab.active .doc-tab-close').click();
          const dialog = page.getByTestId('confirm-dialog');
          await dialog.waitFor({ timeout: 4000 });
          const text = await dialog.innerText();
          assert(text.includes('"Shim-plate.dxf"'), `Close dialog in ${lang} must name "Shim-plate.dxf", got "${text.replace(/\s+/g, ' ').slice(0, 200)}"`);
          await page.getByTestId('confirm-dialog-cancel').click();
          await dialog.waitFor({ state: 'detached', timeout: 4000 });
          assert((await tabNames(page)).some((n) => n.startsWith('Shim-plate.dxf')), 'Cancel closed the drawing');
          noErrors(guards);
          return `Dialog: ${text.replace(/\s+/g, ' ').slice(0, 120)}`;
        } finally { await context.close(); }
      });

      await recordStep(`Same file opened again (${lang})`, 'Open the open file again (mouse)', 'Switch to the open tab with a notice', async () => {
        const { page, context, guards } = await fresh(lang);
        try {
          await openAndWaitForTabs(page, [file('plan-a.dxf', 5)], 1);
          await openAndWaitForTabs(page, [file('plan-b.dxf', 6)], 2);
          assert((await activeName(page)) === 'plan-b.dxf', 'plan-b.dxf should be active before the second Open');
          await openWithMouse(page, [file('plan-a.dxf', 5)]);
          await notice(page).filter({ hasText: t.switched }).waitFor({ timeout: 8000 });
          const tabs = await tabNames(page);
          assert(JSON.stringify(tabs) === JSON.stringify(['plan-a.dxf', 'plan-b.dxf']), `Opening plan-a.dxf again added a tab (${tabs.join(', ')})`);
          assert((await activeName(page)) === 'plan-a.dxf', `The open plan-a.dxf tab must be active, got "${await activeName(page)}"`);
          // Escape hatch: the user can still open a second copy on purpose.
          await notice(page).getByTestId('file-notice-open-copy').click();
          await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 8000 });
          const copies = await tabNames(page);
          assert(JSON.stringify(copies) === JSON.stringify(['1. plan-a.dxf', 'plan-b.dxf', '3. plan-a.dxf']), `"${t.copy}" gave tabs ${copies.join(', ')}`);
          noErrors(guards);
          return `Switched to plan-a.dxf (${tabs.join(', ')}); "${t.copy}" → ${copies.join(', ')}`;
        } finally { await context.close(); }
      });

      await recordStep(`Same file opened again after editing (${lang})`, 'Draw, then Open the same file (mouse)', 'Edits kept, notice says unsaved', async () => {
        const { page, context, guards } = await fresh(lang);
        try {
          await openAndWaitForTabs(page, [file('plan-a.dxf', 5)], 1);
          await drawLine(page);
          const edited = (await getActiveDoc(page)).entities.length;
          await openAndWaitForTabs(page, [file('plan-b.dxf', 6)], 2);
          await openWithMouse(page, [file('plan-a.dxf', 5)]);
          await notice(page).filter({ hasText: t.unsaved }).waitFor({ timeout: 8000 });
          const tabs = await tabNames(page);
          assert(tabs.length === 2 && tabs[0].startsWith('plan-a.dxf') && (await activeName(page)).startsWith('plan-a.dxf'), `Expected the edited plan-a.dxf tab to be active, got ${tabs.join(', ')}`);
          const kept = (await getActiveDoc(page)).entities.length;
          assert(kept === edited, `The open drawing lost or gained objects (${edited} → ${kept})`);
          noErrors(guards);
          return `Edited plan-a.dxf kept (${kept} objects), tabs ${tabs.join(', ')}`;
        } finally { await context.close(); }
      });

      await recordStep(`Same name, other contents (${lang})`, 'Open a different plan-a.dxf (mouse)', 'New tab, notice explains', async () => {
        const { page, context, guards } = await fresh(lang);
        try {
          await openAndWaitForTabs(page, [file('plan-a.dxf', 5)], 1);
          await openAndWaitForTabs(page, [file('plan-b.dxf', 6)], 2);
          await openAndWaitForTabs(page, [file('plan-a.dxf', 9)], 3);
          const tabs = await tabNames(page);
          assert(JSON.stringify(tabs) === JSON.stringify(['1. plan-a.dxf', 'plan-b.dxf', '3. plan-a.dxf']), `A different plan-a.dxf must get its own tab (${tabs.join(', ')})`);
          await notice(page).waitFor({ timeout: 8000 });
          const text = (await notice(page).innerText()).replace(/\s+/g, ' ');
          assert(t.differs.test(text), `The notice must explain the new tab in ${lang}, got "${text.slice(0, 240)}"`);
          assert(!(await notice(page).getByTestId('file-notice-open-copy').count()), 'A different file must not offer "open a copy"');
          noErrors(guards);
          return `Tabs ${tabs.join(', ')}; notice "${text.slice(0, 140)}"`;
        } finally { await context.close(); }
      });
    }
  },
};
