// Suite 08 · 8.G[dimstyle_preserve_fields] — dimstyle-stilfelter-01.
// Editing a non-current dimension style (or creating a new style from it, renaming, setting current, or switching
// styles with unsaved edits) in DIMSTYLE must keep all untouched and hidden fields (linearFactor, unitFormat,
// zeroSuppression, extOffset, extExtend, textColor, lineColor, fit, textInside, lineInside, lineIncrement, roundOff,
// altScale, altSuffix) intact, so a 100-unit architectural 2x dimension keeps reading 16'-8" instead of 100.00.
// Same preservation applies to Text Styles (STYLE: sourceFont, height, bold, italic, annotative) and across .f2d,
// DXF and DWG save & reopen.
export default {
  id: 'dimstyle_preserve_fields',
  title: 'DIMSTYLE and STYLE keep hidden and untouched fields on edit, copy, set current, style switch, and .f2d/DXF/DWG reopen',
  commands: ['DIMSTYLE', 'STYLE', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, getActiveDoc, clickRibbonTab } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    try {
      await ctx.startBlankViaRibbon(page);
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: async ({ suggestedName }) => {
            const root = await navigator.storage.getDirectory();
            return root.getFileHandle(suggestedName, { create: true });
          },
        });
      });

      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const openFile = async (bytes, name) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), name, { timeout: 15000 });
        await waitRaf(page);
      };
      const saveAs = async (name, fmt) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${fmt}`).click();
        await page.getByTestId('save-as-confirm-btn').click();
        const dialog = page.getByTestId('confirm-dialog');
        if (await dialog.waitFor({ timeout: 1500 }).then(() => true, () => false)) await page.getByTestId('confirm-dialog-confirm').click();
      };
      const storedBytes = (file) => page.evaluate(async (n) => {
        const root = await navigator.storage.getDirectory();
        for (let i = 0; i < 50; i++) {
          try {
            const f = await (await root.getFileHandle(n)).getFile();
            if (f.size > 0) return Array.from(new Uint8Array(await f.arrayBuffer()));
          } catch { /* wait */ }
          await new Promise((r) => setTimeout(r, 100));
        }
        return [];
      }, file);

      const findDim = (doc, name) =>
        (doc.dimStyles ?? []).find((s) => s.name.toLowerCase() === name.toLowerCase()) ??
        (doc.dimStyle?.name?.toLowerCase() === name.toLowerCase() ? doc.dimStyle : undefined);
      const findText = (doc, name) => (doc.textStyles ?? []).find((s) => s.name.toLowerCase() === name.toLowerCase());

      // Build a clean synthetic .f2d seed based on the active blank document.
      const baseDoc = await getActiveDoc(page);
      const standardStyle = { ...baseDoc.dimStyle, name: 'Standard', textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4, precision: 2, scale: 1, tickStyle: 'arrow', textColor: 'BYLAYER', lineColor: 'BYLAYER' };
      const detail2x = {
        ...standardStyle,
        name: 'DETAIL_2X',
        textHeight: 3.5,
        arrowSize: 2.5,
        extOffset: 5,
        extExtend: 4.5,
        precision: 2,
        unitSuffix: '',
        scale: 1,
        tickStyle: 'archtick',
        textColor: '#ff0000',
        lineColor: '#00aa00',
        linearFactor: 2,
        roundOff: 0,
        unitFormat: 4,
        zeroSuppression: 8,
        lineIncrement: 8.5,
        fit: 2,
        textInside: true,
        lineInside: false,
        textMove: 0,
      };
      const siteTextStyle = {
        name: 'Site',
        sourceFont: { file: 'site.shx', family: '', signature: 'sans/1/1/none' },
        fontFamily: 'sans',
        height: 3.5,
        widthFactor: 1,
        obliqueDeg: 0,
        bold: true,
        italic: true,
        annotative: true,
      };
      const seedDoc = {
        ...baseDoc,
        name: 'dimstyle-seed',
        dimStyle: standardStyle,
        dimStyles: [standardStyle, detail2x],
        textStyles: [...(baseDoc.textStyles ?? []), siteTextStyle],
        currentTextStyle: 'Standard',
        entities: [
          { id: 'l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
          { id: 'd1', type: 'dimension', layer: 'DIMENSIONS', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, dimType: 'linear', linearDir: 'horizontal', styleName: 'DETAIL_2X', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -18 } },
        ],
      };
      const seedJson = JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: seedDoc });
      await openFile(Buffer.from(seedJson, 'utf8'), 'dimstyle-seed.f2d');

      const watchDrawnText = () => page.evaluate(() => {
        window.__dimStylePreserveLabels = [];
        for (const canvas of document.querySelectorAll('[data-testid="cad-scene-canvas"]')) {
          const g = canvas.getContext('2d');
          if (g.__dimStylePreserveHooked) continue;
          g.__dimStylePreserveHooked = true;
          const orig = g.fillText.bind(g);
          g.fillText = (...args) => {
            window.__dimStylePreserveLabels.push(String(args[0]));
            window.__dimStylePreserveLabels = window.__dimStylePreserveLabels.slice(-400);
            orig(...args);
          };
        }
      });
      await watchDrawnText();

      await recordStep('Edit one field on non-current DETAIL_2X after unsaved edit on Standard', 'Annotate › Dim Style › unsaved edit on Standard › click DETAIL_2X › change textMove › Save', 'Mouse UI', async () => {
        await clickRibbonTab(page, 'Annotate');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIMSTYLE"]').first();
        await btn.waitFor({ state: 'visible' });
        await btn.click();
        const panel = page.locator('[data-tool-panel="styles"]');
        await panel.waitFor();

        const format = panel.getByTestId('dimstyle-format');
        await format.selectOption('4');
        const precision = panel.locator('label', { hasText: /^Precision/ }).locator('select');
        assert(await precision.inputValue() === '4', 'New fractional styles suggest 1/16');
        assert((await panel.getByTestId('dimstyle-sample').innerText()).includes('5/16'), 'Missing fractional preview');
        await precision.selectOption('1');
        assert((await panel.getByTestId('dimstyle-sample').innerText()).includes('1/2'), 'Preview must follow precision');
        // Make an unsaved edit on Standard (should NOT leak to Standard or DETAIL_2X when switching).
        const textHInput = panel.locator('label', { hasText: /^Text Height/ }).locator('input');
        await textHInput.fill('42');

        // Switch to DETAIL_2X in the style list.
        await panel.locator('.layer-card button', { hasText: 'DETAIL_2X' }).first().click();
        await waitRaf(page);
        assert((await textHInput.inputValue()) === '3.5', `Expected DETAIL_2X textHeight 3.5 after switch, got ${await textHInput.inputValue()}`);

        // Edit ONLY "When the value is moved" (textMove: 0 -> 1) and save.
        const moveSel = panel.getByTestId('dimstyle-text-move');
        await moveSel.selectOption('1');
        await panel.getByRole('button', { name: /Save & Set Current DimStyle/ }).click();
        await waitRaf(page);

        const doc = await getActiveDoc(page);
        const saved = findDim(doc, 'DETAIL_2X');
        const std = findDim(doc, 'Standard');
        assert(saved, 'DETAIL_2X missing after save');
        assert(saved.textMove === 1, `Expected textMove=1, got ${saved.textMove}`);
        assert(saved.linearFactor === 2, `linearFactor lost: ${saved.linearFactor}`);
        assert(saved.unitFormat === 4, `unitFormat lost: ${saved.unitFormat}`);
        assert(saved.zeroSuppression === 8, `zeroSuppression lost: ${saved.zeroSuppression}`);
        assert(saved.extOffset === 5 && saved.extExtend === 4.5, `extOffset/extExtend lost: ${saved.extOffset}/${saved.extExtend}`);
        assert(saved.textColor === '#ff0000' && saved.lineColor === '#00aa00', `colors lost: ${saved.textColor}/${saved.lineColor}`);
        assert(saved.fit === 2 && saved.textInside === true && saved.lineInside === false, `fit/inside flags lost: ${saved.fit}/${saved.textInside}/${saved.lineInside}`);
        assert(saved.lineIncrement === 8.5, `lineIncrement lost: ${saved.lineIncrement}`);
        assert(saved.altUnits === undefined && saved.altScale === undefined && saved.altSuffix === undefined, `untouched altUnits/altScale/altSuffix were overwritten: ${saved.altUnits}/${saved.altScale}/${saved.altSuffix}`);
        assert(std && std.textHeight === 10, `Unsaved edit leaked to Standard: textHeight=${std?.textHeight}`);

        // Trigger a redraw and confirm canvas draws 16'-8" (not 100.00).
        await ctx.submitCli(page, 'ZOOM');
        await ctx.submitCli(page, 'E');
        await waitRaf(page);
        const labels = await page.evaluate(() => window.__dimStylePreserveLabels ?? []);
        assert(labels.some((l) => l.includes("16'-8\"")), `Expected 16'-8" on canvas, saw: ${labels.slice(-15).join(', ')}`);
        assert(!labels.some((l) => l === '100.00'), `Dimension regressed to 100.00 on canvas`);

        // Create a new style from DETAIL_2X and verify it inherits hidden fields while DETAIL_2X stays untouched.
        await panel.locator('label', { hasText: /^Style Name/ }).locator('input').fill('DETAIL_2X_COPY');
        await panel.locator('label', { hasText: /^Precision/ }).locator('select').selectOption({ label: '1/8' });
        await panel.getByRole('button', { name: /Save & Set Current DimStyle/ }).click();
        await waitRaf(page);
        const afterCopy = await getActiveDoc(page);
        const copy = findDim(afterCopy, 'DETAIL_2X_COPY');
        const orig = findDim(afterCopy, 'DETAIL_2X');
        assert(copy && copy.precision === 3 && copy.linearFactor === 2 && copy.unitFormat === 4 && copy.fit === 2 && copy.lineInside === false,
          `New style from selected lost hidden fields: ${JSON.stringify(copy)}`);
        assert(orig && orig.precision === 2 && orig.textMove === 1, `Source style DETAIL_2X was mutated by copy: ${JSON.stringify(orig)}`);

        // Set Current on Standard after an unsaved edit on DETAIL_2X_COPY.
        await textHInput.fill('77');
        await panel.locator('.layer-card', { hasText: 'Standard' }).getByRole('button', { name: /Set Current/ }).click();
        await waitRaf(page);
        const afterStd = await getActiveDoc(page);
        assert(afterStd.dimStyle.name === 'Standard' && afterStd.dimStyle.textHeight === 10, 'Set Current did not activate clean Standard');
        assert(findDim(afterStd, 'DETAIL_2X_COPY')?.textHeight === 3.5, 'Unsaved edit leaked on Set Current');
        return 'DETAIL_2X kept all hidden fields + 16\'-8", copy inherited them, and unsaved edits stayed isolated';
      });

      await recordStep('STYLE preserves hidden TextStyle fields (sourceFont, height, bold, italic, annotative)', 'Styles › Text Styles › click Site › change Width Factor › Save', 'Mouse UI', async () => {
        const panel = page.locator('[data-tool-panel="styles"]');
        await panel.getByTestId('styles-tab-text').click();
        await panel.locator('.layer-card button', { hasText: 'Site' }).first().click();
        await waitRaf(page);
        await panel.locator('label', { hasText: /^Width Factor/ }).locator('input').fill('0.85');
        await panel.getByRole('button', { name: /Save & Set Current Text Style/ }).click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const site = findText(doc, 'Site');
        assert(site, 'Site text style missing after save');
        assert(Math.abs(site.widthFactor - 0.85) < 1e-6, `Width Factor not updated: ${site.widthFactor}`);
        assert(site.sourceFont?.file === 'site.shx', `sourceFont lost: ${JSON.stringify(site.sourceFont)}`);
        assert(site.height === 3.5 && site.bold === true && site.italic === true && site.annotative === true,
          `Hidden TextStyle fields lost: ${JSON.stringify(site)}`);
        await panel.locator('.tool-dock-close').click();
        await key('Escape');
        return 'Site TextStyle kept sourceFont, height=3.5, bold, italic and annotative with widthFactor=0.85';
      });

      const editedTabIdx = await page.locator('.doc-tab').evaluateAll((tabs) => tabs.findIndex((t) => t.classList.contains('active')));
      for (const fmt of ['f2d', 'dxf', 'dwg']) {
        await recordStep(`Save as ${fmt.toUpperCase()} and reopen: DETAIL_2X and Site keep their fields`, `Save As (${fmt.toUpperCase()}) › Open`, 'Mouse → file → mouse', async () => {
          await page.locator('.doc-tab').nth(editedTabIdx).click();
          await key('Escape');
          await saveAs(`dimstyle-preserve-${fmt}`, fmt);
          const bytes = await storedBytes(`dimstyle-preserve-${fmt}.${fmt}`);
          assert(bytes.length > 0, `No ${fmt} file written`);
          await openFile(bytes, `reopened-dimstyle.${fmt}`);
          const back = await getActiveDoc(page);
          const ds = findDim(back, 'DETAIL_2X');
          assert(ds, `DETAIL_2X missing after ${fmt} reopen`);
          assert(ds.textMove === 1, `${fmt}: textMove=${ds.textMove}`);
          assert(ds.linearFactor === 2, `${fmt}: linearFactor=${ds.linearFactor}`);
          assert(ds.unitFormat === 4, `${fmt}: unitFormat=${ds.unitFormat}`);
          assert(ds.zeroSuppression === 8, `${fmt}: zeroSuppression=${ds.zeroSuppression}`);
          assert(ds.extOffset === 5 && ds.extExtend === 4.5, `${fmt}: extOffset/extExtend=${ds.extOffset}/${ds.extExtend}`);
          assert(ds.fit === 2 && ds.textInside === true && ds.lineInside === false, `${fmt}: fit/inside=${ds.fit}/${ds.textInside}/${ds.lineInside}`);
          assert(ds.lineIncrement === 8.5, `${fmt}: lineIncrement=${ds.lineIncrement}`);
          if (fmt === 'f2d') {
            assert(ds.textColor === '#ff0000' && ds.lineColor === '#00aa00', `f2d: colors=${ds.textColor}/${ds.lineColor}`);
          }
          const ts = findText(back, 'Site');
          assert(ts && Math.abs(ts.widthFactor - 0.85) < 1e-4 && ts.sourceFont?.file === 'site.shx' && Math.abs(ts.height - 3.5) < 1e-4,
            `${fmt}: Site text style lost fields: ${JSON.stringify(ts)}`);
          return `${fmt.toUpperCase()} reopened with DETAIL_2X (linearFactor=2, unitFormat=4, zeroSuppression=8, fit=2, lineInside=false, textMove=1) and Site intact`;
        });
      }

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
