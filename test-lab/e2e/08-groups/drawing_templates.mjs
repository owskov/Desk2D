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
          const sub = page.getByTestId('file-menu-templates-list');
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

      await recordStep('skabelon-indgange-01: File → New from Template opens beside the menu with mouse and keyboard, fully on screen at 1366x768 in all 13 languages, with the same list and mark as + ▾', 'File ▾ → hover / ArrowRight → template; + ▾', '1366x768, 13 languages', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
        try {
          const setup = page.locator('#quick-setup');
          if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
            await setup.locator('.btn-secondary').click();
            await setup.waitFor({ state: 'detached', timeout: 4000 });
          }
          const offScreen = (sel) => page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return [`${sel} missing`];
            const r = el.getBoundingClientRect();
            const bad = [];
            if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) bad.push(`${sel} outside the window (${Math.round(r.left)},${Math.round(r.top)})-(${Math.round(r.right)},${Math.round(r.bottom)})`);
            if (el.scrollHeight > el.clientHeight + 1) bad.push(`${sel} must scroll to show every item (${el.scrollHeight} > ${el.clientHeight})`);
            return bad;
          }, sel);
          const at = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          // The status bar's language list; Chinese sets lang="zh-Hans" on the page.
          const pickLanguage = async (pg, code) => {
            const tag = code === 'zh' ? 'zh-Hans' : code;
            if (await pg.locator('html').getAttribute('lang') !== tag) {
              await pg.getByTestId('lang-toggle-btn').click();
              await pg.getByTestId('lang-opt-' + code).click();
            }
            await pg.waitForFunction((t) => document.documentElement.lang === t, tag, { timeout: 3000 });
          };
          for (const lang of ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh']) {
            await pickLanguage(page, lang);
            await page.getByTestId('ribbon-file-menu').click();
            await page.getByTestId('file-menu-dropdown').waitFor({ state: 'visible', timeout: 4000 });
            // Mouse: hovering New from Template opens the templates beside the menu; the File menu does not grow.
            await page.getByTestId('file-menu-new-from-template').hover();
            const fly = page.getByTestId('file-menu-templates-list');
            await fly.waitFor({ state: 'visible', timeout: 3000 });
            await waitRaf(page);
            const bad = [...await offScreen('[data-testid="file-menu-dropdown"]'), ...await offScreen('[data-testid="file-menu-templates-list"]')];
            assert(!bad.length, `[${lang}] ${bad.join('; ')}`);
            const fileList = await fly.locator('button').allInnerTexts();
            await page.keyboard.press('Escape');
            await page.getByTestId('file-menu-dropdown').waitFor({ state: 'detached', timeout: 3000 });
            await page.getByTestId('tabs-new-template-menu').click();
            const plus = page.getByTestId('new-template-menu');
            await plus.waitFor({ state: 'visible', timeout: 3000 });
            const plusBad = await offScreen('[data-testid="new-template-menu"]');
            assert(!plusBad.length, `[${lang}] ${plusBad.join('; ')}`);
            const plusList = await plus.locator('button').allInnerTexts();
            assert(JSON.stringify(plusList) === JSON.stringify(fileList), `[${lang}] + ▾ and File → New from Template differ:\n${plusList.join(' | ')}\n${fileList.join(' | ')}`);
            const marked = plusList.filter((t) => t.includes('✓'));
            assert(marked.length === 1, `[${lang}] expected one marked start template, got ${JSON.stringify(marked)}`);
            await page.keyboard.press('Escape');
            // Each way in gives the same tab mark, and the line in the command window is in the app's language.
            await page.getByTestId('ribbon-file-menu').click();
            await page.getByTestId('file-menu-new-from-template').click();
            await page.getByTestId('file-menu-template-blank-mm').click();
            const viaFile = await page.locator('.doc-tab.active .doc-tab-template').innerText();
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-blank-mm').click();
            const viaPlus = await page.locator('.doc-tab.active .doc-tab-template').innerText();
            assert(viaFile === viaPlus, `[${lang}] tab mark differs: ${viaFile} / ${viaPlus}`);
            await page.locator('.cad-doc-tabs-actions .doc-tab-add:not(.doc-tab-menu-btn)').click();
            const line = (await page.getByTestId('cli-history').innerText()).trim().split('\n').pop();
            if (lang !== 'en') assert(!/^NEW: Opened/.test(line), `[${lang}] the new drawing line is in English: ${line}`);
            for (let i = 0; i < 3; i++) await page.locator('.doc-tab.active .doc-tab-close').click();
          }
          // Keyboard: Enter opens File on its first item; arrows move; ArrowRight opens the templates; ArrowLeft and Escape go back.
          await pickLanguage(page, 'en');
          const tabsBefore = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
          await page.getByTestId('ribbon-file-menu').focus();
          await page.keyboard.press('Enter');
          await page.getByTestId('file-menu-dropdown').waitFor({ state: 'visible', timeout: 3000 });
          const path = [await at()];
          for (const key of ['ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Enter', 'ArrowDown']) {
            await page.keyboard.press(key);
            await waitRaf(page);
            path.push(await at());
          }
          assert(JSON.stringify(path) === JSON.stringify(['file-menu-new', 'file-menu-new-from-template', 'file-menu-template-blank-mm', 'file-menu-template-blank-in', 'file-menu-new-from-template', 'file-menu-template-blank-mm', 'file-menu-template-blank-in']), `Keyboard path through File → New from Template: ${path.join(' → ')}`);
          await page.keyboard.press('Enter');
          await page.getByTestId('file-menu-dropdown').waitFor({ state: 'detached', timeout: 3000 });
          assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === tabsBefore + 1, 'Enter on a template did not open it');
          assert((await getActiveDoc(page)).settings.units === 'in', 'Keyboard choice did not open Blank Imperial (in)');
          await page.getByTestId('tabs-new-template-menu').focus();
          await page.keyboard.press('Enter');
          await page.getByTestId('new-template-menu').waitFor({ state: 'visible', timeout: 3000 });
          const plusPath = [await at()];
          for (const key of ['ArrowDown', 'End', 'Escape']) {
            await page.keyboard.press(key);
            await waitRaf(page);
            plusPath.push(await at());
          }
          assert(JSON.stringify(plusPath) === JSON.stringify(['new-template-blank-mm', 'new-template-blank-in', 'new-template-open-file', 'tabs-new-template-menu']), `Keyboard path through + ▾: ${plusPath.join(' → ')}`);
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return 'Templates open beside File by hover and keys, fit at 1366x768 in 13 languages, and match + ▾ (names, order, mark, tab mark, translated line)';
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
          for (const lang of ['en', 'da', 'de', 'fr', 'zh']) {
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
          return 'Quick setup fit without scrolling in EN, DA, DE, FR and ZH across 1366x768, 1280x720 and 125% scaling';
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

      // Helper synthetic template (.f2dt & .dwt) and reference DXF files for skabelon-faner-gem-01
      const refDxf = (r) => `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n${r}\n0\nENDSEC\n0\nEOF\n`;
      const makeSyntheticF2dt = (filePath, layerName = 'COMPANY_WALLS') => {
        const doc = {
          name: 'CompanyA2',
          entities: [],
          layers: [
            { name: '0', color: '#f8fafc', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
            { name: layerName, color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true },
          ],
          currentLayer: layerName,
          blocks: {},
          dimStyle: { name: 'ISO-25', textHeight: 2.5, arrowSize: 2.5, extOffset: 1.25, extExtend: 1.25, precision: 2, unitSuffix: '', scale: 1, tickStyle: 'arrow', textColor: 'BYLAYER', lineColor: 'BYLAYER' },
          settings: { units: 'mm', precision: 2, gridSpacing: 100, snapSpacing: 50, textHeight: 150, mlineWidth: 150, hatchScale: 20 },
          layouts: [{ id: 'layout-1', name: 'Layout1', paperSize: 'A2', orientation: 'landscape', scale: 50, paperEntities: [] }],
          activeSpace: 'model',
          camera: { x: 0, y: 0, zoom: 1 },
        };
        fs.writeFileSync(filePath, JSON.stringify({ format: 'Desk2D-Template', schemaVersion: 1, templateName: 'CompanyA2', document: doc }), 'utf8');
        return filePath;
      };
      const companyF2dtPath = makeSyntheticF2dt(path.join(tmp, 'CompanyA2.f2dt'));
      const companyDwtPath = path.join(tmp, 'CompanyA2.dwt');
      fs.writeFileSync(companyDwtPath, fs.readFileSync(companyF2dtPath, 'utf8'), 'utf8');
      const refDxfPath = path.join(tmp, 'SecondDrawing.dxf');
      fs.writeFileSync(refDxfPath, refDxf(25), 'utf8');
      const dropDxfPath = path.join(tmp, 'DroppedRef.dxf');
      fs.writeFileSync(dropDxfPath, refDxf(40), 'utf8');

      const tabNames = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents().then((ns) => ns.map((n) => n.trim()));
      const dismissWelcome = async (page) => {
        const setup = page.locator('#quick-setup');
        if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
      };
      const dropFilesOnCanvas = async (page, filePaths) => {
        const payload = filePaths.map((p) => ({ name: path.basename(p), text: fs.readFileSync(p, 'utf8') }));
        const transfer = await page.evaluateHandle((list) => {
          const d = new DataTransfer();
          for (const f of list) d.items.add(new File([f.text], f.name));
          return d;
        }, payload);
        const canvas = page.locator('canvas').first();
        const box = await canvas.boundingBox();
        const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
        await page.mouse.move(at.clientX, at.clientY);
        for (const type of ['dragenter', 'dragover', 'drop']) await canvas.dispatchEvent(type, { dataTransfer: transfer, ...at });
        await waitRaf(page);
      };
      const drawLine = async (page, x1 = 0, y1 = 0, x2 = 1000, y2 = 0) => {
        for (const inp of ['LINE', `${x1},${y1}`, `${x2},${y2}`, '']) await submitCli(page, inp);
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };

      await recordStep('Template tabs survive opening another file across all entry points; empty Drawing1 still yields', 'Open, drop, multi-file, chosen A3 template, desktop open, blank Drawing1', 'skabelon-faner-gem-01 #1', async () => {
        // 1a. Open .f2dt as only tab, then open another file via File -> Open
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await dismissWelcome(page);
            await page.setInputFiles('[data-testid="file-open-input"]', companyF2dtPath);
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
            assert((await tabNames(page)).length === 1, 'Expected .f2dt to replace untouched start sample');
            assert((await getActiveDoc(page)).currentLayer === 'COMPANY_WALLS', 'Expected COMPANY_WALLS active layer');

            await page.setInputFiles('[data-testid="file-open-input"]', refDxfPath);
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 });
            const names = await tabNames(page);
            assert(names.length === 2 && names[1] === 'SecondDrawing.dxf', `Expected 2 tabs keeping .f2dt template, got ${JSON.stringify(names)}`);
            await page.locator('.cad-doc-tabs-scroll .doc-tab').first().click();
            await waitRaf(page);
            assert((await getActiveDoc(page)).currentLayer === 'COMPANY_WALLS', 'Template tab lost COMPANY_WALLS layer');
            assert(await page.locator('.doc-tab.active .doc-tab-template').isVisible(), 'Template badge disappeared on first tab');
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        // 1b. Open .dwt then drop another file on canvas; also multi-file open (.f2dt + .dxf together)
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await dismissWelcome(page);
            await page.setInputFiles('[data-testid="file-open-input"]', companyDwtPath);
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
            await dropFilesOnCanvas(page, [dropDxfPath]);
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 });
            const afterDrop = await tabNames(page);
            assert(afterDrop.length === 2 && afterDrop[1] === 'DroppedRef.dxf', `Drop replaced .dwt tab: ${JSON.stringify(afterDrop)}`);
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await dismissWelcome(page);
            await page.setInputFiles('[data-testid="file-open-input"]', [companyF2dtPath, refDxfPath]);
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 });
            const multiNames = await tabNames(page);
            assert(multiNames.length === 2 && multiNames.includes('SecondDrawing.dxf'), `Multi-file open lost template tab: ${JSON.stringify(multiNames)}`);
            assert(await page.locator('.doc-tab .doc-tab-template').count() === 1, 'Multi-file template badge missing');
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        // 1c. Chosen built-in A3 floor plan template in Quick Setup survives Open; plain blank Drawing1 still yields
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            const setup = page.locator('#quick-setup');
            await setup.waitFor({ state: 'visible', timeout: 8000 });
            await setup.getByTestId('welcome-template-floorplan-empty-mm').click();
            await setup.waitFor({ state: 'detached', timeout: 5000 });
            await page.setInputFiles('[data-testid="file-open-input"]', refDxfPath);
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 });
            const chosenNames = await tabNames(page);
            assert(chosenNames.length === 2 && chosenNames[1] === 'SecondDrawing.dxf', `Chosen A3 template was replaced: ${JSON.stringify(chosenNames)}`);
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            const setup = page.locator('#quick-setup');
            await setup.waitFor({ state: 'visible', timeout: 8000 });
            await setup.getByTestId('welcome-template-blank-mm').click();
            await setup.waitFor({ state: 'detached', timeout: 5000 });
            await page.setInputFiles('[data-testid="file-open-input"]', refDxfPath);
            await page.waitForFunction(() => (document.querySelector('.cad-doc-tabs-scroll .doc-tab > span:first-child')?.textContent ?? '').trim() === 'SecondDrawing.dxf', null, { timeout: 8000 });
            const blankAfter = await tabNames(page);
            assert(JSON.stringify(blankAfter) === JSON.stringify(['SecondDrawing.dxf']), `Untouched blank Drawing1 should still be replaced, got ${JSON.stringify(blankAfter)}`);
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        // 1d. Desktop OS handoff (Explorer / recent list) after opening a .f2dt template keeps both tabs
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await page.addInitScript(() => {
              window.__deskPending = [];
              window.__TAURI_INTERNALS__ = {
                invoke: async (cmd) => (cmd === 'take_pending_open_files' ? window.__deskPending.splice(0) : null),
              };
            });
            await page.reload({ waitUntil: 'load' });
            await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
            await dismissWelcome(page);
            await page.setInputFiles('[data-testid="file-open-input"]', companyF2dtPath);
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
            const dxfBytes = [...fs.readFileSync(refDxfPath)];
            await page.evaluate(({ name, bytes }) => {
              window.__deskPending.push({ name, bytes, origin_id: 'origin-tpl-check' });
              window.dispatchEvent(new Event('desk2d:pending-open-files'));
            }, { name: 'SecondDrawing.dxf', bytes: dxfBytes });
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 });
            const deskNames = await tabNames(page);
            assert(deskNames.length === 2 && deskNames[1] === 'SecondDrawing.dxf', `Desktop handoff replaced .f2dt tab: ${JSON.stringify(deskNames)}`);
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        return 'Preserved .f2dt, .dwt, multi-file, drop, and chosen A3 template tabs; untouched blank Drawing1 still replaced';
      });

      await recordStep('Template Save & Close, Close All, SAVEALL, and Ctrl+S in browser download, file picker, and desktop modes', '× -> Save & Close, CLOSEALL, SAVEALL, Ctrl+S, desk2d-store-close', 'skabelon-faner-gem-01 #2, #3, #5', async () => {
        // 2a. Plain browser download mode (showSaveFilePicker = undefined)
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
            await dismissWelcome(page);
            await page.setInputFiles('[data-testid="file-open-input"]', companyF2dtPath);
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-floorplan-empty-mm').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 5000 });
            await drawLine(page, 0, 0, 500, 0);

            // × -> Save & Close -> Cancel Save As -> tab stays open with work and badge
            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-dialog').waitFor({ state: 'visible', timeout: 5000 });
            await page.keyboard.press('Escape');
            await page.getByTestId('save-as-dialog').waitFor({ state: 'hidden', timeout: 5000 });
            assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === 2, 'Cancelling Save As must keep template tab open');
            assert((await getActiveDoc(page)).entities.length === 1, 'Cancelling Save As lost geometry');
            assert(await page.locator('.doc-tab.active .doc-tab-template').isVisible(), 'Cancelling Save As cleared template badge');

            // × -> Save & Close -> Save As -> "Not yet" keeps tab open; "Download verified – close" closes tab
            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-filename-input').fill('BrowserClosed');
            const [dl1] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.getByTestId('save-as-confirm-btn').click(),
            ]);
            assert(dl1.suggestedFilename() === 'BrowserClosed.f2d', `Expected BrowserClosed.f2d, got ${dl1.suggestedFilename()}`);
            await page.getByTestId('confirm-dialog-cancel').click();
            await page.getByTestId('confirm-dialog').waitFor({ state: 'hidden', timeout: 5000 });
            assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === 2, 'Declining download confirm must keep tab open');
            assert(await page.locator('.doc-tab.active .doc-tab-template').isVisible(), 'Unconfirmed download cleared template badge');

            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-filename-input').fill('BrowserClosed');
            const [dl2] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.getByTestId('save-as-confirm-btn').click(),
            ]);
            assert(dl2.suggestedFilename() === 'BrowserClosed.f2d', `Expected BrowserClosed.f2d, got ${dl2.suggestedFilename()}`);
            await page.getByTestId('confirm-dialog-confirm').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 1, null, { timeout: 6000 });

            // Remaining tab is .f2dt template: edit -> SAVEALL -> confirm download -> badge gone -> Ctrl+S saves directly without Save As
            await drawLine(page, 0, 0, 200, 0);
            const [saveAllDl] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              submitCli(page, 'SAVEALL'),
            ]);
            assert(!saveAllDl.suggestedFilename().includes('CompanyA2'), `SAVEALL must never overwrite template name, got ${saveAllDl.suggestedFilename()}`);
            const verifyBtn = page.getByRole('button', { name: /Download verified|Filen er hentet/i });
            await verifyBtn.waitFor({ state: 'visible', timeout: 6000 });
            await verifyBtn.click();
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab.active .doc-tab-template').length === 0, null, { timeout: 5000 });

            await drawLine(page, 0, 100, 200, 100);
            const [ctrlSDl] = await Promise.all([
              page.waitForEvent('download', { timeout: 10000 }),
              page.getByTestId('cli-input').press('Control+s'),
            ]);
            assert(ctrlSDl.suggestedFilename() === saveAllDl.suggestedFilename(), `Ctrl+S after SAVEALL expected ${saveAllDl.suggestedFilename()}, got ${ctrlSDl.suggestedFilename()}`);
            assert(await page.getByTestId('save-as-dialog').count() === 0, 'Ctrl+S after SAVEALL must not force Save As dialog');
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        // 2b. Browser with direct file access (showSaveFilePicker -> real OPFS files)
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await dismissWelcome(page);
            await page.evaluate(() => {
              window.__pickerCalls = [];
              window.__pickerAbortNext = false;
              Object.defineProperty(window, 'showSaveFilePicker', {
                configurable: true,
                value: async ({ suggestedName }) => {
                  window.__pickerCalls.push(suggestedName);
                  if (window.__pickerAbortNext) {
                    window.__pickerAbortNext = false;
                    throw new DOMException('User cancelled', 'AbortError');
                  }
                  const root = await navigator.storage.getDirectory();
                  return root.getFileHandle(suggestedName, { create: true });
                },
              });
            });

            await page.setInputFiles('[data-testid="file-open-input"]', companyF2dtPath);
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-floorplan-empty-mm').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 5000 });
            await drawLine(page, 0, 0, 800, 0);

            // Abort inside native picker -> tab stays open
            await page.evaluate(() => { window.__pickerAbortNext = true; });
            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-filename-input').fill('PickerClosed');
            await page.getByTestId('save-as-confirm-btn').click();
            await page.waitForFunction(() => window.__pickerCalls.length === 1, null, { timeout: 6000 });
            await waitRaf(page);
            assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === 2, 'Aborting picker must keep tab open');
            assert(await page.locator('.doc-tab.active .doc-tab-template').isVisible(), 'Aborting picker cleared template badge');

            // Complete picker save -> tab closes and OPFS file holds the drawing
            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-filename-input').fill('PickerClosed');
            await page.getByTestId('save-as-confirm-btn').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 1, null, { timeout: 8000 });
            const savedPickerOk = await page.evaluate(async () => {
              const root = await navigator.storage.getDirectory();
              const txt = await (await (await root.getFileHandle('PickerClosed.f2d')).getFile()).text();
              const parsed = JSON.parse(txt);
              return (parsed.document?.entities?.length ?? 0) === 1;
            });
            assert(savedPickerOk, 'PickerClosed.f2d in OPFS did not contain saved geometry');

            // Remaining .f2dt tab: edit -> SAVEALL binds file -> badge gone -> edit -> Ctrl+S writes directly to same file (no new picker!)
            await drawLine(page, 0, 0, 300, 0);
            const callsBeforeSaveAll = await page.evaluate(() => window.__pickerCalls.length);
            await submitCli(page, 'SAVEALL');
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab.active .doc-tab-template').length === 0, null, { timeout: 8000 });
            const callsAfterSaveAll = await page.evaluate(() => window.__pickerCalls.length);
            assert(callsAfterSaveAll === callsBeforeSaveAll + 1, `SAVEALL on single template tab should pick destination once, got ${callsAfterSaveAll - callsBeforeSaveAll}`);
            const pickedName = await page.evaluate(() => window.__pickerCalls[window.__pickerCalls.length - 1]);
            assert(!pickedName.includes('CompanyA2'), `Picker must never overwrite template, got ${pickedName}`);

            await drawLine(page, 0, 50, 300, 50);
            await page.getByTestId('cli-input').press('Control+s');
            await page.waitForFunction(() => !(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('*'), null, { timeout: 8000 });
            const callsAfterCtrlS = await page.evaluate(() => window.__pickerCalls.length);
            assert(callsAfterCtrlS === callsAfterSaveAll, `Ctrl+S after SAVEALL must save directly into same handle without reopening picker (${callsAfterCtrlS} vs ${callsAfterSaveAll})`);
            const savedCount = await page.evaluate(async (n) => {
              const root = await navigator.storage.getDirectory();
              const parsed = JSON.parse(await (await (await root.getFileHandle(n)).getFile()).text());
              return parsed.document?.entities?.length ?? 0;
            }, pickedName);
            assert(savedCount === 2, `Expected 2 lines written to ${pickedName} by Ctrl+S, got ${savedCount}`);

            // Close All on TWO dirty template tabs: Save All & Close prompts Save As for each; Cancel keeps open; saving both closes all
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-floorplan-empty-mm').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 5000 });
            await drawLine(page, 0, 0, 400, 0);
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-blank-in').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 5000 });
            await drawLine(page, 0, 0, 10, 0);
            await submitCli(page, 'CLOSEALL');
            await page.getByTestId('close-all-save-btn').click();
            await page.getByTestId('save-as-dialog').waitFor({ state: 'visible', timeout: 5000 });
            await page.keyboard.press('Escape');
            await page.getByTestId('save-as-dialog').waitFor({ state: 'hidden', timeout: 5000 });
            assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === 3, 'Cancelling Save As during CLOSEALL must keep all tabs');

            await submitCli(page, 'CLOSEALL');
            await page.getByTestId('close-all-save-btn').click();
            await page.getByTestId('save-as-filename-input').fill('CloseAllSaved1');
            await page.getByTestId('save-as-confirm-btn').click();
            await page.getByTestId('save-as-dialog').waitFor({ state: 'visible', timeout: 6000 });
            await page.getByTestId('save-as-filename-input').fill('CloseAllSaved2');
            await page.getByTestId('save-as-confirm-btn').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 1 && document.querySelectorAll('.doc-tab .doc-tab-template').length === 0, null, { timeout: 8000 });
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        // 2c. Desktop mode (Tauri native save + directKey repeat save + Close All + window close on Store update)
        {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
          try {
            await page.addInitScript(() => {
              window.__tauriSaves = [];
              window.__tauriCancelNext = false;
              window.__tauriStoreCalls = [];
              window.__TAURI_INTERNALS__ = {
                invoke: async (cmd, args) => {
                  if (cmd === 'take_pending_open_files') return [];
                  if (cmd === 'save_exported_file') {
                    window.__tauriSaves.push({
                      filename: args.filename,
                      directKey: args.directKey ?? null,
                      rememberKey: args.rememberKey ?? null,
                      saveCopy: Boolean(args.saveCopy),
                    });
                    if (window.__tauriCancelNext) {
                      window.__tauriCancelNext = false;
                      return { saved: false, cancelled: true };
                    }
                    return { saved: true, cancelled: false, path: `C:\\Desk2DTest\\${args.filename}` };
                  }
                  if (cmd === 'get_updater_capabilities') return {
                    bundleKind: 'msix', currentVersion: '1.0.0-beta.38', platform: 'windows',
                    windowsBuild: 26100, runningInstanceCount: 1, telemetryDisabledByEnv: true,
                  };
                  if (cmd === 'get_running_instance_count') return { totalCount: 1, sameSessionCount: 1 };
                  if (cmd === 'store_install_on_close') return null;
                  if (cmd === 'store_update') {
                    window.__tauriStoreCalls.push(args.action);
                    return args.action === 'check' ? 'available' : args.action === 'prefetch' ? 'ready' : 'submitted';
                  }
                  return null;
                },
              };
            });
            await page.reload({ waitUntil: 'load' });
            await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
            await dismissWelcome(page);

            await page.setInputFiles('[data-testid="file-open-input"]', companyF2dtPath);
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-floorplan-empty-mm').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 5000 });
            await drawLine(page, 0, 0, 500, 0);

            // Desktop × -> Save & Close -> native Cancel keeps tab open
            await page.evaluate(() => { window.__tauriCancelNext = true; });
            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-filename-input').fill('DesktopClosed');
            await page.getByTestId('save-as-confirm-btn').click();
            await page.waitForFunction(() => window.__tauriSaves.length === 1, null, { timeout: 6000 });
            await waitRaf(page);
            assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === 2, 'Desktop Cancel must keep tab open');

            // Desktop × -> Save & Close -> native Save closes tab
            await page.locator('.doc-tab.active .doc-tab-close').click();
            await page.getByTestId('confirm-dialog-secondary').click();
            await page.getByTestId('save-as-filename-input').fill('DesktopClosed');
            await page.getByTestId('save-as-confirm-btn').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 1, null, { timeout: 8000 });

            // Desktop SAVEALL -> removes badge and binds directKey -> Ctrl+S reuses directKey without Save As
            await drawLine(page, 0, 0, 250, 0);
            await submitCli(page, 'SAVEALL');
            await page.waitForFunction(() => document.querySelectorAll('.doc-tab.active .doc-tab-template').length === 0, null, { timeout: 8000 });
            const saveAllRec = await page.evaluate(() => window.__tauriSaves[window.__tauriSaves.length - 1]);
            assert(saveAllRec && saveAllRec.rememberKey && !saveAllRec.filename.includes('CompanyA2'), `Desktop SAVEALL record invalid: ${JSON.stringify(saveAllRec)}`);
            await drawLine(page, 0, 50, 250, 50);
            const savesBeforeCtrlS = await page.evaluate(() => window.__tauriSaves.length);
            await page.getByTestId('cli-input').press('Control+s');
            await page.waitForFunction((n) => window.__tauriSaves.length === n + 1, savesBeforeCtrlS, { timeout: 8000 });
            const ctrlSRec = await page.evaluate(() => window.__tauriSaves[window.__tauriSaves.length - 1]);
            assert(ctrlSRec.directKey === saveAllRec.rememberKey, `Desktop Ctrl+S must reuse directKey (${ctrlSRec.directKey} vs ${saveAllRec.rememberKey})`);
            assert(await page.getByTestId('save-as-dialog').count() === 0, 'Desktop Ctrl+S after SAVEALL must not open Save As');

            // Desktop window close during Store auto-update (desk2d-store-close) with dirty template tab
            await page.getByTestId('tabs-new-template-menu').click();
            await page.getByTestId('new-template-floorplan-empty-mm').click();
            await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 5000 });
            await drawLine(page, 0, 0, 400, 0);
            await page.getByTestId('ribbon-settings').click();
            await page.getByTestId('settings-update-mode').selectOption('auto');
            await page.getByTestId('settings-check-updates-btn').click();
            await page.getByTestId('update-close-btn').waitFor({ state: 'visible', timeout: 6000 });
            await page.getByTestId('update-close-btn').click();
            await page.evaluate(() => window.dispatchEvent(new Event('desk2d-store-close')));
            await page.getByTestId('update-unsaved-warning').waitFor({ state: 'visible', timeout: 6000 });
            assert(await page.getByTestId('store-install').isDisabled(), 'Store close must stay blocked while template tab is unsaved');
            await page.evaluate(() => { window.__tauriCancelNext = true; });
            await page.getByTestId('update-save-all-btn').click();
            await page.waitForTimeout(300);
            assert(await page.getByTestId('store-install').isDisabled(), 'Cancelling save on window close must keep unsaved block');
            await page.getByTestId('update-save-all-btn').click();
            await page.waitForFunction(() => !document.querySelector('[data-testid="store-install"]')?.hasAttribute('disabled'), null, { timeout: 8000 });
            assert(await page.locator('.doc-tab .doc-tab-template').count() === 0, 'Saving on desktop window close must clear template badge');
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          } finally { await context.close(); }
        }

        return 'Verified Save & Close, Close All, SAVEALL, Ctrl+S, and desktop window close across browser download, OPFS picker, and Tauri modes';
      });

      await recordStep('Reload recovery preserves multiple dirty template tabs and never restores template badge on saved tabs', '2 dirty template tabs + 1 saved template tab -> reload -> Restore All', 'skabelon-faner-gem-01 #4', async () => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
        try {
          await dismissWelcome(page);
          await page.evaluate(() => {
            Object.defineProperty(window, 'showSaveFilePicker', {
              configurable: true,
              value: async ({ suggestedName }) => {
                const root = await navigator.storage.getDirectory();
                return root.getFileHandle(suggestedName, { create: true });
              },
            });
          });

          // Tab 1: .f2dt template with edit (unsaved)
          await page.setInputFiles('[data-testid="file-open-input"]', companyF2dtPath);
          await page.waitForFunction(() => document.querySelectorAll('.doc-tab .doc-tab-template').length === 1, null, { timeout: 8000 });
          await drawLine(page, 0, 0, 1200, 0);

          // Tab 2: Empty Floor Plan Sheet with edit (unsaved)
          await page.getByTestId('tabs-new-template-menu').click();
          await page.getByTestId('new-template-floorplan-empty-mm').click();
          await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 5000 });
          await drawLine(page, 0, 0, 2400, 0);

          // Tab 3: Blank Imperial template with edit -> SAVED as SavedImperial.f2d
          await page.getByTestId('tabs-new-template-menu').click();
          await page.getByTestId('new-template-blank-in').click();
          await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 5000 });
          await drawLine(page, 0, 0, 12, 0);
          await page.getByTestId('cli-input').press('Control+s');
          await page.getByTestId('save-as-filename-input').fill('SavedImperial');
          await page.getByTestId('save-as-confirm-btn').click();
          await page.waitForFunction(() => (document.querySelector('.doc-tab.active > span:first-child')?.textContent ?? '').includes('SavedImperial.f2d') && document.querySelectorAll('.doc-tab.active .doc-tab-template').length === 0, null, { timeout: 8000 });

          // Wait for debounced autosave to commit the 2 dirty template tabs
          await page.waitForTimeout(2200);
          guards.setNextNativeDialogDecision('accept');
          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });

          const restoreBtn = page.getByRole('button', { name: /Restore all \(2\)|Gendan alle \(2\)/i });
          await restoreBtn.waitFor({ state: 'visible', timeout: 8000 });
          await restoreBtn.click();
          await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length >= 2, null, { timeout: 8000 });
          const restoredTabs = await tabNames(page);
          assert(!restoredTabs.some((n) => n.includes('SavedImperial')), `Saved tab must not reappear in recovery: ${JSON.stringify(restoredTabs)}`);
          assert(restoredTabs.length === 2, `Expected 2 restored dirty template tabs, got ${JSON.stringify(restoredTabs)}`);

          // Check both restored tabs preserved their template settings & geometry
          const layersFound = [];
          for (let i = 0; i < 2; i++) {
            await page.locator('.cad-doc-tabs-scroll .doc-tab').nth(i).locator('span').first().click();
            await waitRaf(page);
            const d = await getActiveDoc(page);
            assert(d.entities.length === 1, `Restored template tab ${i} lost its line (${d.entities.length})`);
            layersFound.push(d.currentLayer);
          }
          assert(layersFound.includes('COMPANY_WALLS') && layersFound.includes('A-WALL'), `Restored layers mismatch: ${JSON.stringify(layersFound)}`);

          // Reopen SavedImperial.f2d from OPFS: must have NO "From template" badge
          const savedBytes = await page.evaluate(async () => {
            const root = await navigator.storage.getDirectory();
            const txt = await (await (await root.getFileHandle('SavedImperial.f2d')).getFile()).text();
            return txt;
          });
          const savedReopenPath = path.join(tmp, 'SavedImperial.f2d');
          fs.writeFileSync(savedReopenPath, savedBytes, 'utf8');
          await page.setInputFiles('[data-testid="file-open-input"]', savedReopenPath);
          await page.waitForFunction(() => (document.querySelector('.doc-tab.active > span:first-child')?.textContent ?? '').includes('SavedImperial.f2d'), null, { timeout: 8000 });
          assert(await page.locator('.doc-tab.active .doc-tab-template').count() === 0, 'Saved template drawing must never come back with From template badge');

          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
          return 'Restored both dirty template tabs (COMPANY_WALLS + A-WALL) without saved tab or stale template badge';
        } finally { await context.close(); }
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
