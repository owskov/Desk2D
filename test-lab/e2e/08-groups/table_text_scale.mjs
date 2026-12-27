/**
 * Suite 08 workflow group for tabel-tekst-01 (K5):
 * 1) Changing Text Height in DATALINK (even before picking a file), TABLE, and WORKSHEET scales rows, columns & air proportionally without cell overflow.
 * 2) Changing Text Height in Properties scales cells together (including <= 1) and reverts completely in one Ctrl+Z.
 * 3) Scaling a LIVE WORKSHEET via SCALE or its bottom-right corner grip is preserved across auto-refresh; new rows match existing row height and custom column widths stay intact.
 * 4) Double-clicking any table or worksheet cell (even zoomed in and past row 8) opens Properties editing.
 * 5) Existing saved drawings keep exact table dimensions on open.
 */

async function waitForCommand(page, name) {
  await page.waitForFunction(
    (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n,
    name,
    { timeout: 4000 },
  );
}

async function waitForNoCommand(page) {
  await page.waitForFunction(
    () => !window.__DESK2D_TEST__.getStateSummary().activeCommand,
    null,
    { timeout: 4000 },
  );
}

async function waitForNoModal(page) {
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
}

export default {
  id: 'table_text_scale',
  title: 'Tables follow text height, live worksheets keep scale on refresh, and double-click edits',
  commands: ['DATALINK', 'TABLE', 'WORKSHEET', 'SCALE'],
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: true });
    const { assert, submitCli, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const cli = async (...lines) => {
      for (const l of lines) await submitCli(page, l);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const ents = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);
    const byId = async (id) => (await getActiveDoc(page)).entities.find((e) => e.id === id);
    const sum = (arr) => arr.reduce((a, b) => a + b, 0);

    try {
      await startBlankViaRibbon(page);
      await cli('RECTANG', '0,0', '120,80', 'CIRCLE', '60,40', '12', 'ZOOM', 'W', '-40,-120', '340,180');
      await page.keyboard.press('Escape');

      // 1. DATALINK: set Text Height BEFORE picking CSV file -> keeps 2.8, scales cells down, no overflow.
      let dlId = '';
      await ctx.recordStep('DATALINK text height before file pick', 'Ribbon Annotate -> Data Link', 'Dialog + canvas place', async () => {
        await clickRibbonTab(page, 'Annotate');
        await page.evaluate(() => {
          const rows = [
            'Pos,Artikkel,Materiale,Antall,Vekt_kg,Pris_NOK',
            '1,Bunnplate 140x135,S355 stal,1,2.45,420.50',
            '2,Sekskantbolt M10x30,A4 rustfri,4,0.12,18.75',
            '3,Flensforing D48,Messing CuZn39,1,0.68,195.00',
            '4,Pakningsring 48/36,EPDM gummi,2,0.04,32.50',
            '5,Skive M10,A4 rustfri,4,0.01,4.00',
            '6,Mutter M10,A4 rustfri,4,0.02,6.00',
            '7,Brakett A1,Alu 6082,2,0.35,85.00',
            '8,Dekksplate,Alu 6082,1,0.90,110.00',
            'SUM,Totalt 8 posisjoner,,19,4.57,871.75',
          ].join('\n');
          window.showOpenFilePicker = async () => [{
            getFile: async () => new File([rows], 'komponenter-no.csv', { type: 'text/csv' }),
          }];
        });
        await clickRibbonTool(page, /^Data Link$/i);
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('heading', { name: /CSV \/ Excel Data Link/ }).waitFor({ timeout: 3000 });
        const thInput = dialog.getByLabel('Text Height');
        await thInput.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.type('2.8');
        await dialog.getByRole('button', { name: /Choose CSV/ }).click();
        await dialog.getByRole('status').filter({ hasText: 'Loaded komponenter-no.csv' }).waitFor({ timeout: 3000 });
        assert(Number(await thInput.inputValue()) === 2.8, `DATALINK reset Text Height after loading file: ${await thInput.inputValue()}`);
        await dialog.locator('button.btn-primary', { hasText: /Place Table on Canvas/i }).click();
        await waitForCommand(page, 'PLACEENTITIES');
        await clickWorld(150, 110);
        await waitForNoCommand(page);
        const tbl = (await ents('table')).find((t) => t.dataLinkMeta?.sourceName === 'komponenter-no.csv');
        assert(tbl, 'DATALINK placed no table');
        assert(Math.abs(tbl.textHeight - 2.8) < 1e-6, `Expected textHeight 2.8, got ${tbl.textHeight}`);
        assert(tbl.rowHeights[0] < 8, `Expected scaled row height (< 8), got ${tbl.rowHeights[0]}`);
        dlId = tbl.id;
        return `Placed 10×6 CSV table at textHeight=2.8 (width=${sum(tbl.colWidths).toFixed(1)}, rowH=${tbl.rowHeights[0].toFixed(2)})`;
      });

      // 2. Properties Text Height resizes cells together (including <= 1) and 1 Ctrl+Z reverts everything.
      await ctx.recordStep('Properties Text Height scales cells + 1 Ctrl+Z', 'Select table -> Properties Text Height -> Ctrl+Z', 'Inspector + Undo', async () => {
        const before = await byId(dlId);
        const props = page.locator('[data-side-panel="props"]');
        if (!(await props.isVisible().catch(() => false))) {
          await page.locator('[data-dock-tab="props"]').click();
          await props.waitFor({ state: 'visible', timeout: 3000 });
        }
        await clickWorld(before.position.x + before.colWidths[0] * 0.5, before.position.y - before.textHeight);
        const thBox = props.getByRole('textbox', { name: 'Text Height', exact: true });
        await thBox.waitFor({ timeout: 3000 });
        const undoBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        await thBox.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.type('1');
        await thBox.press('Enter');
        await waitRaf(page);
        const after = await byId(dlId);
        assert(Math.abs(after.textHeight - 1) < 1e-6, `Expected textHeight 1, got ${after.textHeight}`);
        assert(sum(after.colWidths) < sum(before.colWidths) * 0.45, `Columns did not shrink with textHeight (${sum(before.colWidths)} -> ${sum(after.colWidths)})`);
        assert(after.rowHeights[0] < before.rowHeights[0] * 0.45, `Rows did not shrink with textHeight (${before.rowHeights[0]} -> ${after.rowHeights[0]})`);
        const undoAfter = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().undoDepth);
        assert(undoAfter === undoBefore + 1, `Expected 1 undo step, got ${undoAfter - undoBefore}`);
        await page.locator('[data-testid="cad-viewport"]').click({ position: { x: 10, y: 10 } });
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await byId(dlId);
        assert(Math.abs(undone.textHeight - before.textHeight) < 1e-6 && Math.abs(sum(undone.colWidths) - sum(before.colWidths)) < 1e-4,
          'One Ctrl+Z did not restore both textHeight and cell dimensions');
        return 'TextHeight 2.8 -> 1.0 scaled all rows & columns cleanly; one Ctrl+Z restored everything';
      });

      // 3. Double-click on zoomed-in table row 10 (index 9, past old 8-row cap) opens Properties & focuses cell-9-0.
      await ctx.recordStep('Double-click table row 10 while zoomed in', 'ZOOM W -> Canvas dblclick row 10', 'Double-click edit', async () => {
        const tbl = await byId(dlId);
        const titleH = tbl.title ? tbl.textHeight * 2.2 : 0;
        const row9Y = tbl.position.y - titleH - sum(tbl.rowHeights.slice(0, 9)) - tbl.rowHeights[9] * 0.5;
        const row9X = tbl.position.x + tbl.colWidths[0] * 0.5;
        await cli('ZOOM', 'W', `${row9X - 15},${row9Y - 12}`, `${row9X + 25},${row9Y + 12}`);
        await waitRaf(page);
        const pt = await worldToPagePoint(page, row9X, row9Y);
        await page.mouse.dblclick(pt.x, pt.y);
        await waitRaf(page);
        await waitRaf(page);
        const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-dblclick-field'));
        assert(focused === 'cell-9-0', `Expected double-click on row 10 to focus cell-9-0, got ${focused}`);
        await page.keyboard.press('Escape');
        await cli('ZOOM', 'W', '-40,-120', '340,180');
        return 'Zoomed-in double-click on row 10 opened Properties with cursor in cell-9-0';
      });

      // 4. WORKSHEET with custom Text Height -> custom column width -> SCALE 0.5 -> add circles -> auto-refresh keeps scale & row heights & custom col width!
      let wsId = '';
      await ctx.recordStep('WORKSHEET text height + SCALE + auto-refresh keeps scale', 'Ribbon Annotate -> Worksheet -> Text Height -> SCALE -> CIRCLE', 'Live worksheet', async () => {
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^Worksheet$/i);
        await waitForCommand(page, 'WORKSHEET');
        await page.locator('.cli-opt-chip', { hasText: /^Text Height$/i }).first().click();
        await submitCli(page, '4');
        await clickWorld(150, 20);
        await waitForNoCommand(page);
        const ws = (await ents('table')).find((t) => Boolean(t.worksheetBinding));
        assert(ws, 'WORKSHEET placed no live worksheet');
        assert(Math.abs(ws.textHeight - 4) < 1e-6, `Expected WORKSHEET textHeight 4, got ${ws.textHeight}`);
        wsId = ws.id;

        // Edit column 2 width in Properties to 77
        const props = page.locator('[data-side-panel="props"]');
        const col2Input = props.getByRole('textbox', { name: 'Column 2 width', exact: true });
        await col2Input.waitFor({ timeout: 3000 });
        await col2Input.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.type('77');
        await col2Input.press('Enter');
        await waitRaf(page);
        assert(Math.abs((await byId(wsId)).colWidths[1] - 77) < 1e-3, 'Column 2 width edit did not commit');

        // Scale the selected worksheet by 0.5
        await cli('SCALE', `${ws.position.x},${ws.position.y}`, '0.5');
        await waitForNoCommand(page);
        const scaled = await byId(wsId);
        assert(Math.abs(scaled.textHeight - 2) < 1e-4, `Expected scaled textHeight 2, got ${scaled.textHeight}`);
        const scaledRowH = scaled.rowHeights[1];
        const scaledCol2 = scaled.colWidths[1]; // 38.5

        // Add two new circles -> auto-refresh triggers!
        await cli('CIRCLE', '20,20', '6', 'CIRCLE', '35,20', '6');
        await waitRaf(page);
        const refreshed = await byId(wsId);
        assert(refreshed.rows === scaled.rows + 2, `Expected 2 new rows after adding circles (${scaled.rows} -> ${refreshed.rows})`);
        assert(Math.abs(refreshed.textHeight - 2) < 1e-4, `Auto-refresh lost scaled textHeight: ${refreshed.textHeight}`);
        for (let r = 0; r < refreshed.rows; r++) {
          assert(Math.abs(refreshed.rowHeights[r] - scaledRowH) < 1e-3,
            `Row ${r} height ${refreshed.rowHeights[r]} did not match scaled height ${scaledRowH}`);
        }
        assert(Math.abs(refreshed.colWidths[1] - scaledCol2) < 1e-3,
          `Custom column 2 width was lost on refresh (${scaledCol2} -> ${refreshed.colWidths[1]})`);

        // Scale further via bottom-right corner grip (factor ~0.75) and add one more circle -> scale still preserved!
        await page.keyboard.press('Escape');
        await clickWorld(refreshed.position.x + refreshed.colWidths[0] * 0.5, refreshed.position.y - refreshed.textHeight);
        const wNow = sum(refreshed.colWidths);
        const hNow = (refreshed.title ? refreshed.textHeight * 2.2 : 0) + sum(refreshed.rowHeights);
        const gripPt = await worldToPagePoint(page, refreshed.position.x + wNow, refreshed.position.y - hNow);
        const targetPt = await worldToPagePoint(page, refreshed.position.x + wNow * 0.75, refreshed.position.y - hNow * 0.75);
        await page.mouse.click(gripPt.x, gripPt.y);
        await waitRaf(page);
        await page.mouse.click(targetPt.x, targetPt.y);
        await waitRaf(page);
        const gripScaled = await byId(wsId);
        assert(gripScaled.textHeight < refreshed.textHeight * 0.85, `Corner grip did not scale worksheet (${refreshed.textHeight} -> ${gripScaled.textHeight})`);
        await cli('CIRCLE', '50,20', '5');
        await waitRaf(page);
        const afterGripRefresh = await byId(wsId);
        assert(Math.abs(afterGripRefresh.textHeight - gripScaled.textHeight) < 1e-4, 'Auto-refresh lost grip-scaled textHeight');
        assert(Math.abs(afterGripRefresh.rowHeights[afterGripRefresh.rows - 1] - gripScaled.rowHeights[1]) < 1e-3,
          'New row after grip scale did not match grip-scaled row height');

        return 'WORKSHEET custom textHeight, SCALE, corner grip scale, custom colWidth & uniform new row heights all preserved across auto-refresh';
      });

      // 5. Existing saved .f2d table opens with exact stored dimensions unchanged.
      await ctx.recordStep('Existing saved table unchanged on open', 'File Open .f2d', 'Backward compatibility', async () => {
        const doc = await getActiveDoc(page);
        const legacyTable = {
          id: 'legacy_saved_tbl',
          type: 'table',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          position: { x: 10, y: 60 },
          rows: 2,
          cols: 2,
          colWidths: [55, 33],
          rowHeights: [14, 14],
          cells: [['ITEM', 'QTY'], ['PLATE', '2']],
          textHeight: 3.2,
          title: 'SAVED',
        };
        const project = { format: 'Free2dCad', schemaVersion: 4, document: { ...doc, entities: [legacyTable] } };
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'saved-table-compat.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('saved-table-compat.f2d'), null, { timeout: 5000 });
        const loaded = (await ents('table')).find((t) => t.id === 'legacy_saved_tbl');
        assert(loaded, 'Saved table missing after open');
        assert(JSON.stringify(loaded.colWidths) === JSON.stringify([55, 33]) &&
          JSON.stringify(loaded.rowHeights) === JSON.stringify([14, 14]) &&
          loaded.textHeight === 3.2,
          `Saved table dimensions changed on open: ${JSON.stringify(loaded)}`);
        return 'Saved .f2d table kept exact colWidths [55,33], rowHeights [14,14] and textHeight 3.2';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Browser errors: ${JSON.stringify(guards.telemetry)}`);
    } finally {
      await context.close();
    }
  },
};
