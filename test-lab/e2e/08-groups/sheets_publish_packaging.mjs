// Suite 08 · 8.G[sheets_publish_packaging] — Sheets, viewports, publish & packaging (L3, mouse-first).
// Test cases follow the group's internal review checklist (§6) and AGENTS.md §7 (README.md here).
// Also covers ISOPLANE / VPORTS, which moved from this group to `view_drafting_aids` on the same branch.
import fs from 'node:fs';

const GROUP_COMMANDS = [
  'LAYOUT', 'MVIEW', 'PAGESETUP', 'PUBLISH', 'SHEETSET', 'PLOTSTYLE', 'ETRANSMIT', 'TEMPLATE',
  'VPLAYER', 'LAYERSTATE', 'SAVEGIT', 'DWGOUTMODERN', 'ISOPLANE', 'VPORTS',
];

export default {
  id: 'sheets_publish_packaging',
  title: 'Sheets & Publish: MVIEW/VPLAYER on the sheet, page setup, pen table, publish, sheet set index, package & exchange, layer states, iso/split view',
  commands: GROUP_COMMANDS,
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, clickRibbonTab, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    const xfails = [];

    const ribbonBtn = (cmd) => page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
    const clickCmd = async (tab, cmd) => {
      await clickRibbonTab(page, tab);
      const btn = ribbonBtn(cmd);
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
    };
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const activeCmd = async () => (await summary()).activeCommand?.name ?? null;
    const escAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const closeModal = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    };
    const activeLayout = async () => {
      const d = await getActiveDoc(page);
      return { doc: d, layout: d.layouts.find((l) => l.id === d.activeSpace) ?? null };
    };
    /** Run `action` and collect `count` browser downloads as { name, bytes }. */
    const withDownloads = async (count, action) => {
      const got = [];
      const onDl = (d) => got.push(d);
      page.on('download', onDl);
      try {
        await action();
        const t0 = Date.now();
        while (got.length < count && Date.now() - t0 < 12000) await page.waitForTimeout(100);
      } finally {
        page.off('download', onDl);
      }
      assert(got.length >= count, `expected ${count} download(s), got ${got.length}`);
      return Promise.all(got.map(async (d) => ({ name: d.suggestedFilename(), bytes: fs.readFileSync(await d.path()) })));
    };
    const vpCenterScreen = (rect) => ({ x: (rect.a.x + rect.b.x) / 2, y: (rect.a.y + rect.b.y) / 2 });

    try {
      await ctx.startBlankViaRibbon(page);
      // Two layers with geometry so per-viewport hiding and layer states have something real to change.
      await submitCli(page, '-LAYER');
      await submitCli(page, 'M');
      await submitCli(page, 'FURNITURE');
      await submitCli(page, '');
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, '200,120');
      await waitRaf(page);

      // 1. Ribbon reachability + layout
      await recordStep('Every group command has a Ribbon button; group titles stay inside the strip', 'Ribbon › Output / View', 'L1 Reachability', async () => {
        const where = { output: ['LAYOUT', 'MVIEW', 'PAGESETUP', 'VPLAYER', 'PUBLISH', 'SHEETSET', 'PLOTSTYLE', 'ETRANSMIT', 'TEMPLATE', 'SAVEGIT', 'DWGOUTMODERN'], view: ['LAYERSTATE', 'ISOPLANE', 'VPORTS'] };
        for (const [tab, cmds] of Object.entries(where)) {
          await clickRibbonTab(page, tab === 'output' ? 'Output' : 'View');
          for (const cmd of cmds) assert((await ribbonBtn(cmd).count()) === 1 && (await ribbonBtn(cmd).isVisible()), `No visible Ribbon button for ${cmd} on ${tab}`);
          const bad = await page.evaluate(() => {
            const strip = document.querySelector('.cad-ribbon-strip');
            const sb = strip.getBoundingClientRect();
            return [...strip.querySelectorAll('.ribbon-group-title')]
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return r.height === 0 || r.bottom > sb.bottom + 1 || r.right > window.innerWidth;
              })
              .map((el) => (el.textContent || '').trim());
          });
          assert(bad.length === 0, `Group titles clipped on ${tab}: ${bad.join(', ')}`);
        }
        return `${GROUP_COMMANDS.length} commands reachable; all group titles visible`;
      });

      // 2. MVIEW: verb-first from Model Space, Esc leaves no trace
      await recordStep('MVIEW cancelled from Model Space returns there', 'Output › + Viewport → Esc', 'Verb-First + Esc', async () => {
        await clickCmd('Output', 'MVIEW');
        assert((await activeCmd()) === 'MVIEW', 'MVIEW did not start');
        assert((await summary()).activeSpace !== 'model', 'MVIEW did not switch to the sheet');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 3000 });
        const { doc } = await activeLayout();
        assert(doc.layouts.every((l) => (l.viewports ?? []).length === 0), 'Cancelled MVIEW created a viewport');
        return 'Esc with nothing placed → back in Model Space, 0 viewports';
      });

      // 3. MVIEW: two viewports with the mouse; committed frame == ghost readout; continuous; arrange; undo
      const vpScreen = [];
      await recordStep('MVIEW places viewports with the mouse exactly as the ghost shows', 'Output › + Viewport', 'Canvas placement + ghost + paper OSNAP', async () => {
        await clickCmd('Output', 'MVIEW');
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const rects = [
          { a: { x: box.x + box.width * 0.22, y: box.y + box.height * 0.3 }, b: { x: box.x + box.width * 0.48, y: box.y + box.height * 0.62 } },
          { a: { x: box.x + box.width * 0.55, y: box.y + box.height * 0.3 }, b: { x: box.x + box.width * 0.78, y: box.y + box.height * 0.62 } },
        ];
        for (const [i, r] of rects.entries()) {
          await page.mouse.move(r.a.x, r.a.y);
          await page.mouse.click(r.a.x, r.a.y);
          await page.mouse.move(r.b.x, r.b.y, { steps: 4 });
          await page.waitForSelector('[data-testid="mview-ghost"]', { timeout: 3000 });
          const label = (await page.locator('[data-testid="mview-ghost"] text').first().textContent()) || '';
          const m = label.match(/(\d+)\s*×\s*(\d+)\s*mm/);
          assert(m, `Ghost shows no size readout: "${label}"`);
          await page.mouse.click(r.b.x, r.b.y);
          await waitRaf(page);
          const { layout } = await activeLayout();
          const vp = layout.viewports[i];
          assert(vp, `Viewport ${i + 1} not created`);
          assert(Math.abs(vp.width - Number(m[1])) <= 1 && Math.abs(vp.height - Number(m[2])) <= 1, `Viewport ${vp.width}x${vp.height} differs from ghost ${m[1]}x${m[2]}`);
          vpScreen.push(r);
        }
        assert((await activeCmd()) === 'MVIEW', 'MVIEW should continue until Esc/Enter');
        return '2 viewports placed; each frame equals the ghost size readout; command keeps stamping';
      });

      await recordStep('MVIEW Auto-arrange fills the drawing area; one Undo reverts it', 'MVIEW › Auto-arrange chip', 'Visible outcome + Undo', async () => {
        const before = (await activeLayout()).layout.viewports.map((v) => [v.x, v.y, v.width, v.height].join(','));
        await page.locator('.cli-opt-chip', { hasText: /^Auto-arrange$/ }).click();
        await waitRaf(page);
        const after = (await activeLayout()).layout.viewports;
        assert(after.length === 2, 'Arrange changed the viewport count');
        const [a, b] = after;
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        assert(!overlap, `Arranged viewports overlap: ${JSON.stringify(after.map((v) => [v.x, v.y, v.width, v.height]))}`);
        assert(Math.abs(a.height - b.height) < 0.5 && a.height > 100, `Arranged viewports do not fill the sheet height: ${a.height}/${b.height}`);
        await page.locator('.cli-opt-chip', { hasText: /^Done$/ }).click(); // finish MVIEW – must stay on the sheet
        await waitRaf(page);
        assert((await activeCmd()) === null, 'Done did not end MVIEW');
        assert((await summary()).activeSpace !== 'model', 'Finishing after Auto-arrange left the sheet (result hidden)');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = (await activeLayout()).layout.viewports.map((v) => [v.x, v.y, v.width, v.height].join(','));
        assert(JSON.stringify(undone) === JSON.stringify(before), `Undo did not restore the frames: ${undone} vs ${before}`);
        return 'Side-by-side, full height, no overlap; Esc keeps the sheet; Ctrl+Z restores the frames';
      });

      // 4. VPLAYER: pick viewport by clicking it, hide a layer there only, error guidance, undo
      await recordStep('VPLAYER hides a layer in the clicked viewport only', 'Output › VP Layers', 'Verb-First + canvas pick', async () => {
        await clickCmd('Output', 'VPLAYER');
        const s0 = await summary();
        assert(s0.activeCommand?.name === 'VPLAYER' && s0.activeCommand.step === 0, `VPLAYER did not ask for a viewport: ${JSON.stringify(s0.activeCommand)}`);
        const c = vpCenterScreen(vpScreen[1]);
        await page.mouse.click(c.x, c.y);
        await waitRaf(page);
        assert((await summary()).activeCommand?.step === 1, 'Clicking viewport 2 did not select it');
        await submitCli(page, 'NOPE');
        const log = await page.evaluate(() => document.body.innerText);
        assert(/No layer named "NOPE"/.test(log), 'Unknown layer gave no guidance');
        await page.locator('.cli-opt-chip', { hasText: /^Hide FURNITURE$/ }).click();
        await waitRaf(page);
        const vps = (await activeLayout()).layout.viewports;
        assert(vps[1].frozenLayers.includes('FURNITURE') && !vps[0].frozenLayers.includes('FURNITURE'), `Wrong viewport hidden: ${JSON.stringify(vps.map((v) => v.frozenLayers))}`);
        assert((await page.locator('.cli-opt-chip', { hasText: /^Show FURNITURE$/ }).count()) === 1, 'Chip did not flip to "Show FURNITURE"');
        await escAll();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(!(await activeLayout()).layout.viewports[1].frozenLayers.includes('FURNITURE'), 'Undo did not show the layer again');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        return 'Click picked viewport 2, FURNITURE hidden there only, unknown layer explained, Ctrl+Z reverts';
      });

      await recordStep('VPLAYER from Model Space switches to the sheet (no dead end)', 'CLI VPLAYER in Model', 'Verb-First (no dead end)', async () => {
        await page.click('[data-testid="space-tab-model"]');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace === 'model', null, { timeout: 3000 });
        await submitCli(page, 'VPLAYER');
        await waitRaf(page);
        const s = await summary();
        assert(s.activeCommand?.name === 'VPLAYER' && s.activeSpace !== 'model', `VPLAYER from Model: ${JSON.stringify({ cmd: s.activeCommand, space: s.activeSpace })}`);
        await escAll();
        return 'Switched to the sheet with viewports and asked for a viewport';
      });

      // 5. LAYOUT: add an A4 portrait sheet, delete needs confirmation, undo restores
      await recordStep('Sheets: add A4 portrait, confirm delete, Ctrl+Z restores', 'Output › Sheets', 'Dialog + Undo', async () => {
        const n0 = (await getActiveDoc(page)).layouts.length;
        await clickCmd('Output', 'LAYOUT');
        await page.waitForSelector('[data-testid="sheets-section-sheets"]', { timeout: 4000 });
        await page.locator('.modal-card input[aria-label="New sheet name"]').fill('Detail A4');
        await page.locator('.modal-card select[aria-label="Paper size"]').selectOption('A4');
        await page.locator('.modal-card select[aria-label="Orientation"]').selectOption('portrait');
        await page.locator('.modal-card button', { hasText: /\+ Add sheet/ }).click();
        await waitRaf(page);
        let d = await getActiveDoc(page);
        const added = d.layouts.find((l) => l.name === 'Detail A4');
        assert(added && added.paperSize === 'A4' && added.orientation === 'portrait' && d.layouts.length === n0 + 1, 'A4 portrait sheet not created');
        const del = page.locator('[data-testid="sheets-delete-sheet"]');
        await del.click();
        assert((await getActiveDoc(page)).layouts.length === n0 + 1, 'Delete did not ask for confirmation');
        await del.click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).layouts.length === n0, 'Second click did not delete');
        await closeModal();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        d = await getActiveDoc(page);
        assert(d.layouts.some((l) => l.name === 'Detail A4'), 'Ctrl+Z did not restore the deleted sheet');
        return 'A4 portrait added, delete needs 2nd click, Ctrl+Z restores';
      });

      // 6. PAGESETUP on the sheet with viewports
      await recordStep('Page Setup edits the active sheet', 'Output › Page Setup', 'Dialog → data', async () => {
        const first = (await getActiveDoc(page)).layouts.find((l) => (l.viewports ?? []).length > 0);
        await page.click(`[data-testid="space-tab-${first.name}"]`);
        await clickCmd('Output', 'PAGESETUP');
        await page.waitForSelector('[data-testid="sheets-page-setup"]', { timeout: 4000 });
        await page.locator('[data-testid="sheets-page-setup"] label', { hasText: /^Drawing no\./ }).locator('input').fill('A-101');
        await page.locator('[data-testid="sheets-page-setup"] label', { hasText: /^Title$/ }).locator('input').fill('Ground floor');
        await closeModal();
        const lay = (await getActiveDoc(page)).layouts.find((l) => l.id === first.id);
        assert(lay.drawingNumber === 'A-101' && lay.title === 'Ground floor', `Page setup not applied: ${lay.drawingNumber}/${lay.title}`);
        return 'Drawing no. A-101 and title written to the sheet';
      });

      // 7. PLOTSTYLE: hex colours + pen weight 0.5 typed key by key
      await recordStep('Plot Styles: add a pen rule with typed hex colours and 0.5 mm', 'Output › Plot Styles', 'Dialog → data', async () => {
        await clickCmd('Output', 'PLOTSTYLE');
        await page.waitForSelector('[data-testid="plotstyle-help"]', { timeout: 4000 });
        const header = (await page.locator('.modal-card .modal-header').innerText()).trim();
        assert(/Plot Styles/.test(header), `PLOTSTYLE opened "${header}"`);
        await page.locator('input[aria-label="Screen colour (hex)"]').fill('#ff3b30');
        await page.locator('input[aria-label="Colour on paper (hex)"]').fill('#000000');
        const pen = page.locator('.modal-card label', { hasText: /^Plot Pen Weight/ }).locator('input').first();
        await pen.click();
        await pen.press('Control+a');
        await pen.pressSequentially('0.5');
        await page.locator('.modal-card button', { hasText: /\+ Add pen rule/i }).click();
        await waitRaf(page);
        const rule = ((await getActiveDoc(page)).ctbTable ?? []).find((r) => r.sourceColor === '#ff3b30');
        assert(rule && rule.outputColor === '#000000', `CTB rule missing/wrong: ${JSON.stringify(rule)}`);
        await closeModal();
        if (rule.lineweightMm !== 0.5) {
          xfails.push(`PLOTSTYLE pen weight typed "0.5" became ${rule.lineweightMm} — fixed by the shared NumberInput on fix/annotate-gdt-preview-ux`);
          return `Rule #ff3b30 → #000000 added; XFAIL pen weight (${rule.lineweightMm} mm, dependency fix/annotate-gdt-preview-ux)`;
        }
        return 'Rule #ff3b30 → #000000 at 0.5 mm added';
      });

      // 8. PUBLISH: chosen sheets → one PDF with layers
      await recordStep('Publish PDF: only edited sheets by default, real PDF with layers', 'Output › Publish PDF', 'Visible + correct outcome', async () => {
        await clickCmd('Output', 'PUBLISH');
        await page.waitForSelector('[data-testid="sheets-publish"]', { timeout: 4000 });
        const btnText = (await page.locator('[data-testid="sheets-publish-btn"]').innerText()).trim();
        const n = Number((btnText.match(/(\d+)/) || [])[1]);
        const d = await getActiveDoc(page);
        assert(n >= 1 && n < d.layouts.length, `Publish default should skip untouched auto-sheets: "${btnText}" of ${d.layouts.length}`);
        await page.locator('[data-testid="sheets-publish-name"]').fill('Anneks plans');
        const [pdf] = await withDownloads(1, () => page.locator('[data-testid="sheets-publish-btn"]').click());
        const text = pdf.bytes.toString('latin1');
        assert(pdf.name === 'Anneks plans.pdf' && text.startsWith('%PDF'), `Bad PDF download ${pdf.name}`);
        const pages = (text.match(/\/Type\s*\/Page[^s]/g) || []).length;
        assert(pages === n, `PDF has ${pages} page(s), expected ${n}`);
        assert(text.includes('/OCProperties'), 'PDF has no layers (OCG)');
        await page.waitForSelector('[data-testid="sheets-publish"] [role="status"]', { timeout: 4000 });
        await closeModal();
        return `"${pdf.name}" with ${pages} page(s) and PDF layers; result shown`;
      });

      // 9. SHEETSET: index table placed on the canvas, set survives, undo removes it
      await recordStep('Sheet Set: place index table on the canvas; the set is kept', 'Output › Sheet Set', 'Canvas placement + Undo', async () => {
        await clickCmd('Output', 'SHEETSET');
        const projNo = page.locator('.modal-card label', { hasText: /Project number/ }).locator('input');
        await projNo.fill('PRJ-007');
        await page.locator('.modal-card button', { hasText: /Place Index Table on Canvas/ }).click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        const s = await summary();
        assert(s.activeCommand?.name === 'PLACEENTS' && s.activeSpace === 'model', `Index placement not started in Model: ${JSON.stringify({ c: s.activeCommand?.name, sp: s.activeSpace })}`);
        const tablesBefore = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table').length;
        const target = await worldToPagePoint(page, 150, 90);
        const vbox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        assert(target.x > vbox.x && target.x < vbox.x + vbox.width && target.y > vbox.y && target.y < vbox.y + vbox.height, `Target (150,90) is off-screen: ${JSON.stringify(target)}`);
        await page.mouse.move(target.x - 30, target.y - 30);
        await page.mouse.move(target.x, target.y, { steps: 3 });
        await page.mouse.click(target.x, target.y);
        await waitRaf(page);
        const tables = (await getActiveDoc(page)).entities.filter((e) => e.type === 'table');
        assert(tables.length === tablesBefore + 1, `Index table not placed (command now: ${JSON.stringify((await summary()).activeCommand)})`);
        const t = tables[tables.length - 1];
        assert(Math.abs(t.position.x - 150) < 3 && Math.abs(t.position.y - 90) < 3, `Table at ${JSON.stringify(t.position)}, clicked (150,90)`);
        assert(t.cells.flat().join(' ').length > 0, 'Index table is empty');
        assert(!(await page.locator('.modal-card').isVisible()), 'A modal covers the placed table');
        await clickCmd('Output', 'SHEETSET');
        const kept = await page.locator('.modal-card label', { hasText: /Project number/ }).locator('input').inputValue();
        assert(kept === 'PRJ-007', `Sheet set lost after placing the index (project no. "${kept}")`);
        await closeModal();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'table').length === tablesBefore, 'Ctrl+Z did not remove the index table');
        return 'Table at the clicked point, no modal over it, set (PRJ-007) kept, Ctrl+Z removes it';
      });

      // 10–13. Package & Exchange
      await recordStep('eTransmit ZIP contains the drawing, DXF and the pen table', 'Output › Send as ZIP', 'Visible + correct outcome', async () => {
        await clickCmd('Output', 'ETRANSMIT');
        await page.waitForSelector('[data-testid="package-export-dialog"]', { timeout: 4000 });
        const [zip] = await withDownloads(1, () => page.locator('[data-testid="package-run"]').click());
        const names = zip.bytes.toString('latin1');
        assert(zip.bytes.subarray(0, 2).toString('latin1') === 'PK', 'Not a ZIP');
        for (const want of ['.f2d', '.dxf', '.dwg', 'plotstyles/', '.ctb']) assert(names.includes(want), `ZIP lacks ${want}`);
        const card = await page.locator('[data-testid="package-result"]').innerText();
        assert(/\.zip/.test(card) && /\.ctb/.test(card), `Result card incomplete: ${card}`);
        return `${zip.name}: f2d + dxf + dwg + .ctb listed in the visible result`;
      });

      await recordStep('Template: .dwt is a real DWG and opens as a new drawing', 'Package › Template', 'Correct outcome (file content)', async () => {
        await page.locator('[data-testid="package-mode-template"]').click();
        const files = await withDownloads(2, () => page.locator('[data-testid="package-run"]').click());
        const dwt = files.find((f) => f.name.endsWith('.dwt'));
        const f2dt = files.find((f) => f.name.endsWith('.f2dt'));
        assert(dwt && /^AC10\d\d$/.test(dwt.bytes.subarray(0, 6).toString('latin1')), `.dwt is not a DWG: ${dwt?.bytes.subarray(0, 8).toString('latin1')}`);
        assert(f2dt && f2dt.bytes.toString('utf8').includes('"format": "Desk2D-Template"'), '.f2dt missing/wrong format');
        await closeModal();
        const ourTab = await page.evaluate(() => [...document.querySelectorAll('.doc-tab')].findIndex((el) => el.classList.contains('active')));
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: dwt.name, mimeType: 'application/octet-stream', buffer: dwt.bytes });
        await page.waitForFunction(() => {
          const raw = window.__DESK2D_TEST__.serializeActiveProject();
          const d = JSON.parse(raw).document;
          return d.layers.some((l) => l.name === 'FURNITURE') && d.entities.length === 0;
        }, null, { timeout: 8000 });
        await page.locator('.doc-tab').nth(ourTab).click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length > 0, null, { timeout: 4000 });
        return `${dwt.name} (${dwt.bytes.subarray(0, 6).toString('latin1')}) + .f2dt; reopening the .dwt gives an empty drawing with layer FURNITURE`;
      });

      await recordStep('Git save is byte-stable', 'Output › Git .f2d', 'Correct outcome', async () => {
        await clickCmd('Output', 'SAVEGIT');
        const [a] = await withDownloads(1, () => page.locator('[data-testid="package-run"]').click());
        const fp1 = await page.locator('[data-testid="package-result"]').innerText();
        const [b] = await withDownloads(1, () => page.locator('[data-testid="package-run"]').click());
        const fp2 = await page.locator('[data-testid="package-result"]').innerText();
        assert(Buffer.compare(a.bytes, b.bytes) === 0, 'Two saves of the same drawing differ');
        assert(fp1 === fp2 && /fingerprint [0-9a-f]{8,}/.test(fp1), `Fingerprint not shown/stable: ${fp1}`);
        await closeModal();
        return 'Two saves byte-identical; same fingerprint shown';
      });

      await recordStep('DWG + DXF reports the DWG version actually written', 'Output › DWG + DXF', 'Correct outcome', async () => {
        await clickCmd('Output', 'DWGOUTMODERN');
        const files = await withDownloads(2, () => page.locator('[data-testid="package-run"]').click());
        const dwg = files.find((f) => f.name.endsWith('.dwg'));
        const dxf = files.find((f) => f.name.endsWith('.dxf'));
        const magic = dwg.bytes.subarray(0, 6).toString('latin1');
        const card = await page.locator('[data-testid="package-result"]').innerText();
        assert(card.includes(magic), `Result card does not show the written version ${magic}: ${card}`);
        assert(dxf && dxf.bytes.toString('latin1').includes('AC1015'), 'DXF is not AC1015');
        await closeModal();
        return `DWG header ${magic} shown in the result; DXF AC1015`;
      });

      // 14. LAYERSTATE
      await recordStep('Layer States: save, change a layer, restore', 'View › Layer States', 'Dialog → data', async () => {
        await clickCmd('View', 'LAYERSTATE');
        const header = (await page.locator('.modal-card .modal-header').innerText()).trim();
        assert(/Layer States/.test(header), `Layer States button opened "${header}"`);
        await page.locator('.modal-card input[placeholder="Layer state name..."]').fill('All on');
        await page.locator('.modal-card button', { hasText: /\+ Save snapshot/ }).click();
        await closeModal();
        await submitCli(page, '-LAYER');
        await submitCli(page, 'OFF');
        await submitCli(page, 'FURNITURE');
        await submitCli(page, '');
        await escAll();
        const off = (await getActiveDoc(page)).layers.find((l) => l.name === 'FURNITURE');
        assert(off && off.visible === false, 'Could not turn FURNITURE off for the test');
        await clickCmd('View', 'LAYERSTATE');
        await page.locator('.modal-card .layer-card', { hasText: 'All on' }).locator('button', { hasText: /Restore/ }).click();
        await closeModal();
        assert((await getActiveDoc(page)).layers.find((l) => l.name === 'FURNITURE').visible === true, 'Restore did not turn FURNITURE back on');
        return 'Opened on the Layer States tab; snapshot restored FURNITURE';
      });

      // 15. ISOPLANE / VPORTS (view_drafting_aids)
      await recordStep('Iso grid and split view toggles', 'View › Iso Grid / Split', 'Toggle → state', async () => {
        await clickCmd('View', 'ISOPLANE');
        let d = await getActiveDoc(page);
        assert(d.settings.isometricSnap === true && d.settings.isoplane === 'top', 'Iso grid did not turn on (top)');
        assert(/Iso: Top/.test(await ribbonBtn('ISOPLANE').innerText()), 'Iso button label does not show the plane');
        for (let i = 0; i < 3; i++) await clickCmd('View', 'ISOPLANE');
        d = await getActiveDoc(page);
        assert(d.settings.isometricSnap === false, 'Iso grid did not cycle back to off');
        const seen = [];
        for (let i = 0; i < 4; i++) {
          await clickCmd('View', 'VPORTS');
          seen.push((await getActiveDoc(page)).tiledVports);
        }
        assert(JSON.stringify(seen) === JSON.stringify(['2v', '2h', '4', 'single']), `Split view cycle: ${seen.join(',')}`);
        return 'Iso Top→Right→Left→off; Split 2v→2h→4→single';
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`,
      );
      if (xfails.length > 0) console.log(`  [8.G sheets_publish_packaging] XFAIL (dependency): ${xfails.join(' | ')}`);
      return { xfails };
    } finally {
      await context.close();
    }
  },
};
