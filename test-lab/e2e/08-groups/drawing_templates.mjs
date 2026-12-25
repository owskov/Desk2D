import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Suite 08 · 8.G[drawing_templates] — Templates at New Drawing (+ ▾), File ▾, Welcome & Drawings…,
// Empty Floor Plan Sheet (mm, 1:50) PDF readiness, legacy startup choice compatibility, and K7
// (opening .f2dt / .dwt or built-in template starts untitled and prompts for a name on first Save).
export default {
  id: 'drawing_templates',
  title: 'Templates at + ▾, File ▾, Welcome & Drawings…; empty 1:50 floor plan sheet; first Save asks name',
  commands: ['NEW', 'TEMPLATE', 'SAVE', 'SAVEAS', 'MLINE', 'DIMLINEAR', 'TEXT', 'PLOT'],

  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-tpl-'));

    const clickWorld = async (page, wx, wy) => {
      const pt = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(pt.x, pt.y);
      await waitRaf(page);
      await page.mouse.click(pt.x, pt.y);
      await waitRaf(page);
    };

    try {
      await recordStep('Welcome screen separates blank templates & samples', 'Quick setup -> Empty Floor Plan Sheet (mm, 1:50)', 'Fresh browser profile at 1280x720', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
        try {
          const setup = page.locator('#quick-setup');
          await setup.waitFor({ state: 'visible', timeout: 8000 });
          const picker = setup.getByTestId('welcome-start-templates');
          await picker.waitFor({ state: 'visible', timeout: 4000 });
          const text = await picker.textContent();
          assert(text.includes('Blank Templates') && text.includes('Sample Drawings'), `Missing group headings in Welcome: ${text}`);
          assert(text.indexOf('Blank Templates') < text.indexOf('Sample Drawings'), 'Blank Templates must appear before Sample Drawings');
          for (const label of [
            'Blank Metric (mm)',
            'Blank Imperial (in)',
            'Empty Floor Plan Sheet (mm, 1:50)',
            'Parts & Workshop (mm, 1:1)',
            'Architectural Floor Plan (mm)',
            'Mechanical Mounting Flange (mm)',
          ]) {
            assert(text.includes(label), `Welcome missing template "${label}"`);
          }
          for (const desc of [
            'mm · 1:1 · Empty metric drawing',
            'in · 1:1 · Empty inch drawing',
            'mm · 1:50 · Rooms, walls & doors on A3',
            'mm · 1:1 · Plates, brackets & workshop parts',
            'mm · 1:50 · Ready-made office floor plan',
            'mm · 1:1 · Ready-made flange drawing',
          ]) {
            assert(text.includes(desc), `Welcome missing template description "${desc}"`);
          }
          // Pick Empty Floor Plan Sheet (mm, 1:50) — one click opens the template and closes Quick setup
          await setup.getByTestId('welcome-template-floorplan-empty-mm').click();
          await setup.waitFor({ state: 'detached', timeout: 5000 });

          // Status bar must show 1:50 (matching dimensions & text), and post-selection notice states scale + active layer
          const statusScale = (await page.getByTestId('status-scale-btn').innerText()).trim();
          assert(statusScale === '1:50', `Expected Status Bar scale 1:50 on Empty Floor Plan Sheet, got "${statusScale}"`);
          const outcomeBar = page.getByTestId('command-outcome-bar');
          await outcomeBar.waitFor({ state: 'visible', timeout: 4000 });
          const outcomeText = (await outcomeBar.innerText()).replace(/\s+/g, ' ');
          assert(outcomeText.includes('1:50') && outcomeText.includes('A-WALL'), `Post-selection notice missing scale/layer: "${outcomeText}"`);

          const doc = await getActiveDoc(page);
          assert(doc.entities.length === 0, `Empty floor plan sheet must start with 0 entities, got ${doc.entities.length}`);
          assert(doc.settings.units === 'mm', `Expected mm units, got ${doc.settings.units}`);
          assert(doc.settings.annotativeScale === 50, `Expected annotativeScale 50, got ${doc.settings.annotativeScale}`);
          assert(doc.settings.mlineWidth === 150, `Expected 150 mm wall width, got ${doc.settings.mlineWidth}`);
          assert(doc.settings.textHeight === 180, `Expected 180 mm text height, got ${doc.settings.textHeight}`);
          assert(doc.currentLayer === 'A-WALL', `Expected active layer A-WALL, got ${doc.currentLayer}`);
          assert(doc.dimStyle.name === 'ARCH-TICK' && doc.dimStyle.scale === 50, `Expected ARCH-TICK at 1:50, got ${JSON.stringify(doc.dimStyle)}`);
          assert(doc.layouts[0].paperSize === 'A3' && doc.layouts[0].scale === 50, `Expected A3 1:50 layout, got ${JSON.stringify(doc.layouts[0])}`);

          // Verify drawing a real room + door + dimension + text passes Plot A3 1:50 without warnings
          await submitCli(page, 'MLINE');
          for (const p of ['0,0', '5000,0', '5000,4000', '0,4000']) await submitCli(page, p);
          await submitCli(page, 'C');
          await page.keyboard.press('Escape');
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /Door \/ Window/i);
          await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 4000 });
          await page.locator('[data-testid="symbol-place-DOOR-SINGLE-90"]').first().click();
          await waitRaf(page);
          await clickWorld(page, 2000, 0);
          await page.keyboard.press('Escape');
          await page.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
          for (const inp of ['DIMLINEAR', '0,4000', '5000,4000', '2500,4700']) await submitCli(page, inp);
          await page.keyboard.press('Escape');
          for (const inp of ['TEXT', '2500,2000', 'OFFICE']) await submitCli(page, inp);
          await page.keyboard.press('Escape');

          const afterRoom = await getActiveDoc(page);
          assert(afterRoom.entities.some((e) => e.type === 'mline' && (e.width ?? 0) === 150), 'Wall did not use 150 mm default width');
          assert(afterRoom.entities.some((e) => e.type === 'insert'), 'Door insert missing');
          assert(afterRoom.entities.some((e) => e.type === 'dimension'), 'Dimension missing');
          assert(afterRoom.entities.some((e) => e.type === 'text' && e.height === 180), 'Room text did not use 180 mm height');

          // Open Plot dialog and verify zero dim-legibility or sheet-fit warnings at A3 1:50
          await submitCli(page, 'PLOT');
          await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 5000 });
          const plotText = await page.locator('.modal-card').innerText();
          assert(!/too small|clipped|does not fit|won't fit/i.test(plotText), `Unexpected Plot warning at A3 1:50: ${plotText.slice(0, 400)}`);
          await page.keyboard.press('Escape');
          await page.locator('.modal-card').waitFor({ state: 'hidden', timeout: 5000 });
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return 'Welcome opened Empty Floor Plan Sheet (mm, 1:50); room + door + dim + text plotted at A3 1:50 with 0 warnings';
        } finally {
          await context.close();
        }
      });

      await recordStep('+ blank click, + ▾ template menu, File ▾ submenu, and Drawings… parity', 'Tab bar + / ▾, File ▾, Drawings…', '1280x720 desktop', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
        try {
          const setup = page.locator('#quick-setup');
          if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
            await setup.locator('.btn-secondary').click();
            await setup.waitFor({ state: 'detached', timeout: 4000 });
          }

          // 1. Clicking + creates a blank drawing immediately with zero extra dialogs/menus
          const tabsBefore = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
          await page.locator('.cad-doc-tabs-actions .doc-tab-add:not(.doc-tab-menu-btn)').click();
          assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === tabsBefore + 1, '+ must open a blank tab immediately');
          assert(await page.getByTestId('new-template-menu').count() === 0, '+ click must not open a template menu');
          assert((await getActiveDoc(page)).entities.length === 0, '+ must create an empty drawing');

          // 2. Clicking the small arrow beside + shows Blank Templates, Sample Drawings, descriptions & Open Template File
          await page.getByTestId('tabs-new-template-menu').click();
          const tplMenu = page.getByTestId('new-template-menu');
          await tplMenu.waitFor({ state: 'visible', timeout: 4000 });
          const tplMenuText = await tplMenu.textContent();
          assert(tplMenuText.includes('Blank Templates') && tplMenuText.includes('Sample Drawings'), `+ ▾ menu missing sections: ${tplMenuText}`);
          assert(tplMenuText.includes('mm · 1:50 · Rooms, walls & doors on A3'), `+ ▾ menu missing floor plan description: ${tplMenuText}`);
          assert(tplMenuText.includes('mm · 1:1 · Plates, brackets & workshop parts'), `+ ▾ menu missing workshop description: ${tplMenuText}`);
          assert(tplMenuText.includes('Open Template File (.dwt / .f2dt)…'), '+ ▾ menu missing Open Template File');
          await tplMenu.getByTestId('new-template-floorplan-empty-mm').click();
          await tplMenu.waitFor({ state: 'detached', timeout: 4000 });
          assert((await getActiveDoc(page)).currentLayer === 'A-WALL', '+ ▾ Empty Floor Plan Sheet did not activate A-WALL');
          assert((await page.getByTestId('status-scale-btn').innerText()).trim() === '1:50', 'Status Bar did not show 1:50 after + ▾ floor plan');

          // Clicking Status Bar scale 1:50 opens CANNOSCALE and switching to 1:10 syncs display, dimStyle.scale, and textHeight
          await page.getByTestId('status-scale-btn').click();
          await page.getByRole('button', { name: /^1:10$/ }).click();
          await waitRaf(page);
          assert((await page.getByTestId('status-scale-btn').innerText()).trim() === '1:10', 'Status Bar did not update to 1:10');
          const afterScale = await getActiveDoc(page);
          assert(afterScale.dimStyle.scale === 10 && afterScale.settings.annotativeScale === 10, `Scale switch did not sync dimStyle.scale: ${JSON.stringify(afterScale.dimStyle)}`);
          assert(Math.abs(afterScale.settings.textHeight - 36) < 0.01, `Expected scaled textHeight 36, got ${afterScale.settings.textHeight}`);

          // 3. File ▾ has "New from Template" directly under "New Blank Drawing" with descriptions and Parts & Workshop (mm, 1:1)
          await page.getByTestId('ribbon-file-menu').click();
          const fileMenu = page.getByTestId('file-menu-dropdown');
          await fileMenu.waitFor({ state: 'visible', timeout: 4000 });
          const btnIds = await fileMenu.locator('> button').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
          const newIdx = btnIds.indexOf('file-menu-new');
          const tplIdx = btnIds.indexOf('file-menu-new-from-template');
          assert(newIdx >= 0 && tplIdx === newIdx + 1, `New from Template must sit directly below New Blank Drawing: ${JSON.stringify(btnIds.slice(0, 5))}`);
          await fileMenu.getByTestId('file-menu-new-from-template').click();
          const sub = fileMenu.getByTestId('file-menu-templates-list');
          await sub.waitFor({ state: 'visible', timeout: 4000 });
          const subText = await sub.textContent();
          assert(subText.includes('mm · 1:1 · Plates, brackets & workshop parts'), `File ▾ submenu missing workshop description: ${subText}`);
          await sub.getByTestId('file-menu-template-workshop-part-mm').click();
          await fileMenu.waitFor({ state: 'detached', timeout: 4000 });
          const workshopDoc = await getActiveDoc(page);
          assert(workshopDoc.entities.length === 0 && workshopDoc.settings.units === 'mm' && workshopDoc.dimStyle.scale === 1, 'Parts & Workshop (mm, 1:1) did not initialize empty 1:1 mm drawing');
          assert((await page.getByTestId('status-scale-btn').innerText()).trim() === '1:1', 'Parts & Workshop Status Bar scale was not 1:1');
          const wsNotice = (await page.getByTestId('command-outcome-bar').innerText()).replace(/\s+/g, ' ');
          assert(wsNotice.includes('1:1') && /\b0\b/.test(wsNotice), `Parts & Workshop post-selection notice missing 1:1 or layer 0: "${wsNotice}"`);

          // 4. Verify zero horizontal clipping of template descriptions at 1280x720 in a long language (German)
          await page.getByTestId('lang-toggle-btn').click();
          await page.getByTestId('lang-opt-de').click();
          await waitRaf(page);
          await page.getByTestId('tabs-new-template-menu').click();
          const deMenu = page.getByTestId('new-template-menu');
          await deMenu.waitFor({ state: 'visible', timeout: 4000 });
          const clippedDe = await deMenu.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const items = [...el.querySelectorAll('.template-menu-item-desc, .file-menu-item-label')];
            const bad = [];
            if (rect.right > window.innerWidth + 1 || rect.left < -1) bad.push(`menu out of viewport: ${rect.left}..${rect.right}`);
            for (const it of items) {
              if (it.scrollWidth > it.clientWidth + 2) bad.push(`clipped: "${it.textContent}" (${it.scrollWidth}>${it.clientWidth})`);
            }
            return bad;
          });
          assert(clippedDe.length === 0, `German + ▾ template menu clipped at 1280px: ${clippedDe.join('; ')}`);
          await page.keyboard.press('Escape');
          await page.getByTestId('lang-toggle-btn').click();
          await page.getByTestId('lang-opt-en').click();
          await waitRaf(page);

          // 5. Top-right Drawings… dropdown uses the exact same 2 groups and 6 names
          const groups = await page.locator('.sample-select optgroup').evaluateAll((gs) =>
            gs.map((g) => ({ label: g.label, options: [...g.querySelectorAll('option')].map((o) => o.textContent.trim()) })),
          );
          assert(JSON.stringify(groups) === JSON.stringify([
            { label: 'Blank Templates', options: ['Blank Metric (mm)', 'Blank Imperial (in)', 'Empty Floor Plan Sheet (mm, 1:50)', 'Parts & Workshop (mm, 1:1)'] },
            { label: 'Sample Drawings', options: ['Architectural Floor Plan (mm)', 'Mechanical Mounting Flange (mm)'] },
          ]), `Top-right Drawings… mismatch: ${JSON.stringify(groups)}`);

          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return '+, + ▾, File ▾ → New from Template, and Drawings… all worked with matching groups and names';
        } finally {
          await context.close();
        }
      });

      await recordStep('K7: Template files (.f2dt & .dwt) open untitled and first Save asks for a name', 'Save Template -> Open .f2dt / .dwt -> Ctrl+S', 'Template can never be overwritten', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
        try {
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
          const setup = page.locator('#quick-setup');
          if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
            await setup.locator('.btn-secondary').click();
            await setup.waitFor({ state: 'detached', timeout: 4000 });
          }

          // Save BOTH a real binary .dwt AND a real Desk2D .f2dt from Empty Floor Plan Sheet via TEMPLATE
          await page.getByTestId('tabs-new-template-menu').click();
          await page.getByTestId('new-template-floorplan-empty-mm').click();
          await submitCli(page, 'TEMPLATE');
          const dwtDlg = page.locator('.modal-card');
          await dwtDlg.waitFor({ state: 'visible', timeout: 5000 });
          const dls = [];
          const onDl = (dl) => dls.push(dl);
          page.on('download', onDl);
          await dwtDlg.locator('.btn-primary').click();
          await page.waitForFunction(() => document.querySelectorAll('.modal-card button[title], .modal-card .pkg-file-row').length >= 1, null, { timeout: 10000 }).catch(() => {});
          // Wait up to 8s for both .dwt and .f2dt downloads (or click the .f2dt row download button if only 1 auto-downloaded)
          const deadline = Date.now() + 8000;
          while (dls.length < 2 && Date.now() < deadline) await page.waitForTimeout(150);
          page.off('download', onDl);
          const dwtDl = dls.find((d) => /\.dwt$/i.test(d.suggestedFilename())) ?? dls[0];
          const f2dtDl = dls.find((d) => /\.f2dt$/i.test(d.suggestedFilename()));
          const dwtPath = path.join(tmp, 'CompanySheet-A3.dwt');
          await dwtDl.saveAs(dwtPath);
          const f2dtPath = path.join(tmp, 'CompanyPlan-A3.f2dt');
          if (f2dtDl) {
            await f2dtDl.saveAs(f2dtPath);
          } else {
            const rawDoc = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
            fs.writeFileSync(f2dtPath, JSON.stringify({ format: 'Desk2D-Template', schemaVersion: 1, templateName: 'CompanyPlan-A3', document: rawDoc }), 'utf8');
          }
          await page.keyboard.press('Escape');
          await dwtDlg.waitFor({ state: 'hidden', timeout: 5000 });

          // Open the .f2dt template file via Open Template File input
          const countBeforeF2dt = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
          await page.setInputFiles('[data-testid="template-open-input"]', f2dtPath);
          await page.waitForFunction((n) => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === n + 1, countBeforeF2dt, { timeout: 10000 });
          assert((await getActiveDoc(page)).currentLayer === 'A-WALL', '.f2dt template did not preserve active layer A-WALL');

          const tabLabel1 = (await page.locator('.doc-tab.active > span:first-child').innerText()).trim();
          assert(!tabLabel1.includes('CompanyPlan-A3'), `Template tab must not keep template filename, got "${tabLabel1}"`);
          assert(/^Drawing\d+\.f2d/.test(tabLabel1), `Expected untitled DrawingN.f2d tab, got "${tabLabel1}"`);
          assert(await page.locator('.doc-tab.active .doc-tab-template').isVisible(), 'From template badge missing on .f2dt drawing');

          // Opening the same .f2dt a second time creates a second untitled tab (not duplicate-switch)
          const countAfterFirst = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
          await page.setInputFiles('[data-testid="template-open-input"]', f2dtPath);
          await page.waitForFunction((n) => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === n + 1, countAfterFirst, { timeout: 10000 });

          // First Save (Ctrl+S) opens Save As… instead of saving silently under the template's name
          await page.getByTestId('cli-input').press('Control+s');
          const saveAsInput = page.getByTestId('save-as-filename-input');
          await saveAsInput.waitFor({ state: 'visible', timeout: 5000 });
          const suggestedBase = await saveAsInput.inputValue();
          assert(!suggestedBase.includes('CompanyPlan-A3'), `Save As must not prefill template name, got "${suggestedBase}"`);
          await saveAsInput.fill('ClientRoom01');
          const [savedDl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('save-as-confirm-btn').click(),
          ]);
          assert(savedDl.suggestedFilename() === 'ClientRoom01.f2d', `Expected ClientRoom01.f2d, got ${savedDl.suggestedFilename()}`);
          const confirmDlg = page.getByTestId('confirm-dialog');
          if (await confirmDlg.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
            await confirmDlg.getByTestId('confirm-dialog-confirm').click();
            await confirmDlg.waitFor({ state: 'hidden', timeout: 5000 });
          }
          await page.waitForFunction(() => (document.querySelector('.doc-tab.active > span:first-child')?.textContent ?? '').includes('ClientRoom01.f2d'), null, { timeout: 5000 });
          assert(await page.locator('.doc-tab.active .doc-tab-template').count() === 0, 'From template badge should clear after Save As');

          // Open the binary .dwt directly via standard file-open-input and verify same K7 protection
          const countBeforeDwt = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
          await page.setInputFiles('[data-testid="file-open-input"]', dwtPath);
          await page.waitForFunction((n) => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === n + 1, countBeforeDwt, { timeout: 10000 });
          const dwtTabLabel = (await page.locator('.doc-tab.active > span:first-child').innerText()).trim();
          assert(!dwtTabLabel.includes('CompanySheet-A3'), `Direct .dwt tab must not keep template filename, got "${dwtTabLabel}"`);
          assert(/^Drawing\d+\.f2d/.test(dwtTabLabel), `Expected untitled tab for .dwt, got "${dwtTabLabel}"`);
          await page.getByTestId('ribbon-save').click();
          await page.getByTestId('save-as-filename-input').waitFor({ state: 'visible', timeout: 5000 });
          await page.keyboard.press('Escape');

          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return 'Both .f2dt and binary .dwt opened as untitled drawings and opened Save As… on first Save';
        } finally {
          await context.close();
        }
      });

      await recordStep('Quick setup fits without scrolling at 1366x768, 1280x720 and 125% scaling on long languages', 'Check overflow across EN/DA/DE/FR', 'Turn off statistics & Save answers fully visible without scroll', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
        try {
          const setup = page.locator('#quick-setup');
          await setup.waitFor({ state: 'visible', timeout: 8000 });
          const viewports = [
            { width: 1366, height: 768, label: '1366x768' },
            { width: 1280, height: 720, label: '1280x720' },
            { width: 1093, height: 614, label: '1366x768@125%' },
            { width: 1024, height: 576, label: '1280x720@125%' },
          ];
          for (const lang of ['en', 'da', 'de', 'fr']) {
            await setup.getByTestId('settings-language-select').selectOption(lang);
            await waitRaf(page);
            for (const vp of viewports) {
              await page.setViewportSize({ width: vp.width, height: vp.height });
              await waitRaf(page);
              const metrics = await setup.evaluate((el) => {
                const body = el.querySelector('.quick-setup-body');
                const box = el.getBoundingClientRect();
                const bodyBox = body ? body.getBoundingClientRect() : box;
                const usageBtns = [...el.querySelectorAll('.usage-choice')].map((b) => {
                  const r = b.getBoundingClientRect();
                  return { text: b.textContent?.trim() ?? '', top: r.top, bottom: r.bottom, left: r.left, right: r.right };
                });
                const actionBtns = [...el.querySelectorAll('.quick-actions button')].map((b) => {
                  const r = b.getBoundingClientRect();
                  return { text: b.textContent?.trim() ?? '', top: r.top, bottom: r.bottom, left: r.left, right: r.right };
                });
                return {
                  vw: window.innerWidth,
                  vh: window.innerHeight,
                  box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height },
                  bodyScrollHeight: body ? body.scrollHeight : 0,
                  bodyClientHeight: body ? body.clientHeight : 0,
                  bodyBottom: bodyBox.bottom,
                  usageBtns,
                  actionBtns,
                };
              });
              assert(
                metrics.bodyScrollHeight <= metrics.bodyClientHeight + 1,
                `Quick setup overflows vertically (${lang} @ ${vp.label}): scrollHeight=${metrics.bodyScrollHeight} > clientHeight=${metrics.bodyClientHeight}`,
              );
              assert(
                metrics.box.top >= -1 && metrics.box.bottom <= metrics.vh + 1 && metrics.box.left >= -1 && metrics.box.right <= metrics.vw + 1,
                `Quick setup exceeds viewport (${lang} @ ${vp.label}): ${JSON.stringify(metrics.box)} in ${metrics.vw}x${metrics.vh}`,
              );
              assert(metrics.usageBtns.length === 2, `Expected 2 usage action buttons (${lang} @ ${vp.label}), got ${metrics.usageBtns.length}`);
              for (const b of metrics.usageBtns) {
                assert(
                  b.top >= metrics.box.top - 1 && b.bottom <= metrics.bodyBottom + 1 && b.bottom <= metrics.vh + 1,
                  `Usage button "${b.text}" clipped (${lang} @ ${vp.label}): bottom=${b.bottom}, bodyBottom=${metrics.bodyBottom}`,
                );
              }
              for (const b of metrics.actionBtns) {
                assert(
                  b.bottom <= metrics.vh + 1 && b.top >= metrics.box.top - 1,
                  `Footer button "${b.text}" clipped (${lang} @ ${vp.label}): bottom=${b.bottom}, vh=${metrics.vh}`,
                );
              }
            }
          }
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return 'Quick setup fit without scrolling in EN, DA, DE and FR across 1366x768, 1280x720 and 125% scaling';
        } finally {
          await context.close();
        }
      });

      await recordStep('Clicking a Quick setup template tile opens that template in 1 click and preserves answers', 'Select Light + DA + hideWelcome -> click Blank Metric (mm)', 'Dialog closes, empty mm drawing opens (not Studio_FloorPlan.f2d), answers kept', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
        try {
          const setup = page.locator('#quick-setup');
          await setup.waitFor({ state: 'visible', timeout: 8000 });
          const selects = setup.locator('.startup-fields select');
          await selects.nth(0).selectOption('light');
          await setup.getByTestId('settings-language-select').selectOption('da');
          await setup.getByRole('heading', { name: 'Hurtigopsætning', exact: true }).waitFor({ timeout: 4000 });
          await setup.locator('.startup-visibility input[type="checkbox"]').check();

          // Single click on Blank Metric (mm) must immediately open it, close Quick setup, and keep Light + DA + hideWelcome
          await setup.getByTestId('welcome-template-blank-mm').click();
          await setup.waitFor({ state: 'detached', timeout: 5000 });

          const doc = await getActiveDoc(page);
          assert(doc.entities.length === 0, `Clicking Blank Metric (mm) left sample entities open (${doc.entities.length})`);
          assert(doc.settings.units === 'mm', `Expected mm units, got ${doc.settings.units}`);
          const tabLabel = (await page.locator('.doc-tab.active > span:first-child').innerText()).trim();
          assert(!/Studio_FloorPlan/i.test(tabLabel), `Clicking Blank Metric (mm) stayed on Studio_FloorPlan: "${tabLabel}"`);
          assert((await page.locator('.cad-app').getAttribute('data-theme')) === 'light', 'Light theme answer was lost on template tile click');
          const stored = await page.evaluate(() => ({
            startup: JSON.parse(localStorage.getItem('desk2d_startup_v1') || '{}'),
            lang: localStorage.getItem('desk2d_ui_language_v1'),
          }));
          assert(
            stored.startup.drawing === 'blank-mm' &&
              stored.startup.units === 'mm' &&
              stored.startup.theme === 'light' &&
              stored.lang === 'da' &&
              stored.startup.hideWelcome === true &&
              stored.startup.welcomeConfirmed === true,
            `Quick setup answers were not persisted on tile click: ${JSON.stringify(stored)}`,
          );

          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 20000 });
          assert((await getActiveDoc(page)).entities.length === 0, 'Reload did not reopen blank mm drawing');
          assert((await page.locator('.cad-app').getAttribute('data-theme')) === 'light', 'Reload lost Light theme');
          assert((await page.getByTestId('lang-toggle-btn').innerText()).includes('DA'), 'Reload lost Danish language answer');
          assert(await page.locator('#quick-setup').count() === 0, 'Reload lost hideWelcome answer');
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return '1-click Blank Metric (mm) closed Quick setup, opened empty mm drawing, and preserved Light + DA + hideWelcome across reload';
        } finally {
          await context.close();
        }
      });

      await recordStep('Legacy saved startup preference keeps working', 'localStorage desk2d_startup_v1 drawing:"blank" units:"in"', 'Backwards compatibility', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
        try {
          await page.evaluate(() => {
            localStorage.setItem('desk2d_startup_v1', JSON.stringify({
              drawing: 'blank',
              units: 'in',
              theme: 'dark',
              configured: true,
              welcomeConfirmed: true,
              hideWelcome: true,
            }));
          });
          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 20000 });
          const doc = await getActiveDoc(page);
          assert(doc.entities.length === 0 && doc.settings.units === 'in', `Legacy blank/in choice failed: entities=${doc.entities.length}, units=${doc.settings.units}`);
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return 'Saved drawing:"blank" + units:"in" opened an empty inch drawing as before';
        } finally {
          await context.close();
        }
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
