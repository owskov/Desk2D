import { selectLanguage } from '../select-language.mjs';
// Suite 08 · 8.G[sheets_publish_packaging] — Sheets, viewports, publish & packaging (L3, mouse-first).
// Test cases follow the group's internal review checklist (§6) and AGENTS.md §7 (README.md here).
// Also covers ISOPLANE / VPORTS, which moved from this group to `view_drafting_aids` on the same branch.
import fs from 'node:fs';
import path from 'node:path';

// Desk2D writes ZIP entries in Store mode. Read the downloaded members by name.
function storedZipEntries(zip) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    if (zip.readUInt16LE(offset + 8) !== 0) throw new Error('Expected a stored ZIP entry');
    const size = zip.readUInt32LE(offset + 18);
    const nameStart = offset + 30;
    const nameEnd = nameStart + zip.readUInt16LE(offset + 26);
    const start = nameEnd + zip.readUInt16LE(offset + 28);
    const end = start + size;
    if (end > zip.length) throw new Error('Truncated ZIP entry');
    entries.set(zip.toString('utf8', nameStart, nameEnd), zip.subarray(start, end));
    offset = end;
  }
  return entries;
}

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
    const width = Number(process.env.DESK2D_SHEETS_REVIEW_WIDTH) || 1440;
    const evidenceDir = process.env.DESK2D_SHEETS_EVIDENCE_DIR;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width, height: width === 1280 ? 720 : 900 } });
    page.setDefaultTimeout(7500);
    const capture = async (label) => {
      if (!evidenceDir) return;
      const directory = path.join(evidenceDir, String(width));
      fs.mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: path.join(directory, `${label}.png`) });
    };

    const ribbonBtn = (cmd) => page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
    const clickCmd = async (tab, cmd) => {
      await clickRibbonTab(page, tab);
      const btn = ribbonBtn(cmd);
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await waitRaf(page);
      await capture(cmd);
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
    const redViewportPixels = (rects) => page.getByTestId('cad-scene-canvas').evaluate((canvas, bounds) => {
      const box = canvas.getBoundingClientRect();
      const sx = canvas.width / box.width;
      const sy = canvas.height / box.height;
      const painter = canvas.getContext('2d');
      return bounds.map(({ a, b }) => {
        const pixels = painter.getImageData((a.x - box.x) * sx, (a.y - box.y) * sy, (b.x - a.x) * sx, (b.y - a.y) * sy).data;
        let red = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] > 170 && pixels[i] - pixels[i + 1] > 75 && pixels[i] - pixels[i + 2] > 75) red++;
        }
        return red;
      });
    }, rects);

    try {
      await ctx.startBlankViaRibbon(page);
      // Two layers with geometry so per-viewport hiding and layer states have something real to change.
      await submitCli(page, '-LAYER');
      await submitCli(page, 'M');
      await submitCli(page, 'FURNITURE');
      await submitCli(page, 'C');
      await submitCli(page, '#ff3b30');
      await submitCli(page, 'FURNITURE');
      await submitCli(page, '');
      await submitCli(page, 'RECTANG');
      await submitCli(page, '0,0');
      await submitCli(page, '200,120');
      await submitCli(page, '-LAYER');
      await submitCli(page, 'M');
      await submitCli(page, 'WINDOWS');
      await submitCli(page, '');
      await submitCli(page, 'RECTANG');
      await submitCli(page, '40,30');
      await submitCli(page, '100,85');
      await waitRaf(page);

      // 1. Ribbon reachability + layout
      await recordStep('Every command in this section and its group title fit the Ribbon', 'Ribbon › Output / View', 'L1 Reachability', async () => {
        const where = { output: ['LAYOUT', 'MVIEW', 'PAGESETUP', 'VPLAYER', 'PUBLISH', 'SHEETSET', 'PLOTSTYLE', 'ETRANSMIT', 'TEMPLATE', 'SAVEGIT', 'DWGOUTMODERN'], view: ['LAYERSTATE', 'ISOPLANE', 'VPORTS'] };
        for (const [tab, cmds] of Object.entries(where)) {
          await clickRibbonTab(page, tab === 'output' ? 'Output' : 'View');
          for (const cmd of cmds) assert((await ribbonBtn(cmd).count()) === 1 && (await ribbonBtn(cmd).isVisible()), `No visible Ribbon button for ${cmd} on ${tab}`);
          // Suite 07 covers the whole Ribbon, including groups maintained by other features.
          const bad = await page.evaluate((cmds) => {
            const strip = document.querySelector('.cad-ribbon-strip');
            const sb = strip.getBoundingClientRect();
            const buttons = [...strip.querySelectorAll('[data-ribbon-cmd]')].filter((el) => cmds.includes(el.dataset.ribbonCmd));
            const titles = buttons.map((el) => el.closest('.ribbon-group')?.querySelector('.ribbon-group-title')).filter(Boolean);
            return [...new Set([...buttons, ...titles])]
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return r.height === 0 || r.bottom > sb.bottom + 1 || r.right > window.innerWidth;
              })
              .map((el) => (el.textContent || '').trim());
          }, cmds);
          await capture(`ribbon-${tab}`);
          assert(bad.length === 0, `Group controls clipped on ${tab}: ${bad.join(', ')}`);
        }
        return `${GROUP_COMMANDS.length} commands reachable; this section’s group titles visible`;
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
          await capture('MVIEW-ghost');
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
        assert(await page.getByRole('button', { name: 'Hide WINDOWS', exact: true }).isVisible(), 'The populated WINDOWS layer is missing');
        await capture('VPLAYER-layer-buttons');
        await submitCli(page, 'NOPE');
        const log = await page.evaluate(() => document.body.innerText);
        assert(/No layer named "NOPE"/.test(log), 'Unknown layer gave no guidance');
        const hideLayer = page.getByRole('button', { name: 'Hide FURNITURE', exact: true });
        await hideLayer.hover();
        await waitRaf(page);
        const pixelsBefore = await redViewportPixels(vpScreen);
        await hideLayer.click();
        await waitRaf(page);
        const vps = (await activeLayout()).layout.viewports;
        assert(vps[1].frozenLayers.includes('FURNITURE') && !vps[0].frozenLayers.includes('FURNITURE'), `Wrong viewport hidden: ${JSON.stringify(vps.map((v) => v.frozenLayers))}`);
        assert((await page.locator('.cli-opt-chip', { hasText: /^Show FURNITURE$/ }).count()) === 1, 'Chip did not flip to "Show FURNITURE"');
        const pixelsAfter = await redViewportPixels(vpScreen);
        assert(pixelsBefore[0] > 0 && pixelsBefore[1] > 0 && pixelsAfter[0] > 0 && pixelsAfter[1] === 0,
          `Red furniture pixels before ${pixelsBefore}, after ${pixelsAfter}`);
        await page.getByRole('button', { name: 'All layers in Sheets…' }).click();
        const panel = page.getByRole('group', { name: 'Viewport 2 layers' });
        assert(await panel.evaluate((element) => element.contains(document.activeElement)), 'All layers did not focus the chosen viewport');
        assert(await panel.getByRole('button', { name: '⊘ FURNITURE' }).getAttribute('aria-pressed') === 'true', 'Panel does not show the hidden layer');
        await closeModal();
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
        await page.getByRole('combobox', { name: 'Viewport 2 scale', exact: true }).selectOption('50');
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
        assert(await page.getByRole('combobox', { name: /Scale when the whole model is shown/ }).isVisible(), 'Page Setup scale explanation missing');
        await page.evaluate(() => {
          const previousFillText = CanvasRenderingContext2D.prototype.fillText;
          window.sheetsTestTitleBlock = [];
          CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
            if (this.canvas.dataset.testid === 'cad-scene-canvas' && text === 'AS SHOWN') window.sheetsTestTitleBlock.push(text);
            return previousFillText.call(this, text, ...args);
          };
        });
        await page.locator('[data-testid="sheets-page-setup"] label', { hasText: /^Drawing no\./ }).locator('input').fill('A-101');
        await page.locator('[data-testid="sheets-page-setup"] label', { hasText: /^Title$/ }).locator('input').fill('Ground floor');
        await closeModal();
        await page.waitForFunction(() => window.sheetsTestTitleBlock.includes('AS SHOWN'), null, { timeout: 4000 });
        await capture('PAGESETUP-title-block');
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
        const pen = page.getByRole('textbox', { name: 'Pen width on paper (mm)' });
        await pen.click();
        await pen.press('Control+a');
        await pen.pressSequentially('0.5');
        await page.locator('.modal-card button', { hasText: /\+ Add pen rule/i }).click();
        await waitRaf(page);
        const rule = ((await getActiveDoc(page)).ctbTable ?? []).find((r) => r.sourceColor === '#ff3b30');
        assert(rule && rule.outputColor === '#000000', `CTB rule missing/wrong: ${JSON.stringify(rule)}`);
        assert(rule.lineweightMm === 0.5, `Typing 0.5 saved ${rule.lineweightMm} mm`);
        assert(await page.getByText(/0[.,]5\s*mm/).last().isVisible(), 'The saved 0.5 mm pen rule is missing in the dialog');
        await capture('PLOTSTYLE-pen-rule');
        await closeModal();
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
        assert(text.includes('AS SHOWN') && text.includes('Ground floor') && !text.includes('UNTITLED DRAWING'),
          'PDF title block does not match the title and mixed scale on the sheet');
        await page.waitForSelector('[data-testid="sheets-publish"] [role="status"]', { timeout: 4000 });
        await capture('PUBLISH-result');
        await closeModal();
        return `"${pdf.name}" with ${pages} page(s) and PDF layers; result shown`;
      });

      await recordStep('Sheets opens Sheet Set with the selected paper destination', 'Output › Sheets › Sheet index', 'Paper placement and Undo', async () => {
        await clickCmd('Output', 'LAYOUT');
        await page.getByTestId('sheets-section-page').click();
        const drawing = await getActiveDoc(page);
        const index = drawing.layouts.findIndex(l => l.id === drawing.activeSpace);
        const label = await page.getByTestId('sheets-fraction').locator('..').innerText();
        assert(label.includes(`(${index + 1}/${drawing.layouts.length})`), 'Page Setup must show the selected sheet position');
        await page.getByTestId('sheets-index').click();
        const dest = await page.getByTestId('index-destination').inputValue();
        const before = await getActiveDoc(page);
        assert(dest !== 'model' && dest === before.activeSpace, 'Sheets lost its selected sheet');
        await page.getByTestId('place-index').click();
        const box = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(box.x + box.width * 0.32, box.y + box.height * 0.27);
        await waitRaf(page);
        const after = await getActiveDoc(page);
        const tables = d => d.layouts.find(l => l.id === dest).paperEntities?.filter(e => e.type === 'table').length ?? 0;
        assert(after.activeSpace === dest && tables(after) === tables(before) + 1, 'Index missing on the chosen sheet');
        assert(JSON.stringify(after.entities) === JSON.stringify(before.entities), 'Paper placement changed the model');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(tables(await getActiveDoc(page)) === tables(before), 'Undo left a sheet index behind');
        return 'Placed a table on the selected sheet and removed it in one step';
      });

      // 9. SHEETSET: index table placed on the canvas, set survives, undo removes it
      await recordStep('Sheet Set: place index table on the canvas; the set is kept', 'Output › Sheet Set', 'Canvas placement + Undo', async () => {
        await clickCmd('Output', 'SHEETSET');
        const projNo = page.locator('.modal-card label', { hasText: /Project number/ }).locator('input');
        assert(await projNo.inputValue() === '', 'Sheet Set assigned a project number automatically');
        const [combined] = await withDownloads(1, () => page.getByRole('button', { name: 'Publish combined PDF' }).click());
        const combinedText = combined.bytes.toString('latin1');
        assert(combinedText.includes('/OCProperties') && combinedText.includes('Detail A4') && !combinedText.includes('UNTITLED DRAWING'),
          'Sheet Set PDF lost layers or used an unexpected sheet title');
        await projNo.fill('PRJ-007');
        await page.getByTestId('index-destination').selectOption('model');
        const indexScale = page.getByRole('textbox', { name: 'Index print scale (1:N)' });
        const textHeight = page.getByRole('textbox', { name: 'Index text on paper (mm)' });
        const placeIndex = page.getByRole('button', { name: /^Place Index Table on Canvas/ });
        await indexScale.fill('50');
        await textHeight.fill('1,25.5');
        assert(await textHeight.getAttribute('aria-invalid') === 'true', 'Malformed text height was not flagged');
        await placeIndex.click();
        assert(await textHeight.isVisible() && (await textHeight.evaluate((input) => input === document.activeElement)),
          'Invalid text height must keep the dialog open and focus the field');
        await textHeight.fill('1e308');
        assert(await placeIndex.isDisabled(), 'An out-of-range text height is allowed to start placement');
        assert(await page.getByRole('alert').getByText(/text height between 0.1 and 100 mm/).isVisible(), 'The text-height range is not visible');
        await textHeight.fill('3');
        await indexScale.fill('100001');
        assert(await placeIndex.isDisabled(), 'An out-of-range print scale is allowed to start placement');
        assert(await page.getByRole('alert').getByText(/scale between 0.01 and 100,000/).isVisible(), 'The print-scale range is not visible');
        await indexScale.fill('50');
        await page.getByText('Include colour profile and document details for archiving').click();
        assert(await page.getByText('PDF/A certification requires a separate check.').isVisible(), 'Archive option implies PDF/A certification');
        await placeIndex.click();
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
        assert(t.textHeight / 50 === 3, `Index text height on paper was ${t.textHeight / 50} mm`);
        assert(!(await page.locator('.modal-card').isVisible()), 'A modal covers the placed table');
        const width = t.colWidths.reduce((sum, column) => sum + column, 0);
        const height = t.rowHeights.reduce((sum, row) => sum + row, 0) + t.textHeight * 2.2;
        const topLeft = await worldToPagePoint(page, t.position.x, t.position.y);
        const bottomRight = await worldToPagePoint(page, t.position.x + width, t.position.y - height);
        assert(topLeft.x >= vbox.x && topLeft.y >= vbox.y && bottomRight.x <= vbox.x + vbox.width && bottomRight.y <= vbox.y + vbox.height,
          'The index table is clipped after placement');
        await capture('SHEETSET-index-on-canvas');
        await clickCmd('Output', 'SHEETSET');
        const kept = await page.locator('.modal-card label', { hasText: /Project number/ }).locator('input').inputValue();
        assert(kept === 'PRJ-007', `Sheet set lost after placing the index (project no. "${kept}")`);
        await closeModal();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'table').length === tablesBefore, 'Ctrl+Z did not remove the index table');
        return 'Table at the clicked point, no modal over it, set (PRJ-007) kept, Ctrl+Z removes it';
      });

      await recordStep('The maximum-size index still fits after placement', 'Output › Sheet Set › Place Index Table', 'Canvas framing + Undo', async () => {
        const cameraBefore = (await getActiveDoc(page)).camera;
        await clickCmd('Output', 'SHEETSET');
        await page.getByRole('textbox', { name: 'Index print scale (1:N)' }).fill('100000');
        await page.getByRole('textbox', { name: 'Index text on paper (mm)' }).fill('100');
        await page.getByRole('button', { name: /^Place Index Table on Canvas/ }).click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'));
        const viewport = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
        await waitRaf(page);
        const index = (await getActiveDoc(page)).entities.filter((entity) => entity.type === 'table').at(-1);
        assert(index?.textHeight === 100 * 100000, 'Placement did not retain the requested maximum sizing');
        const width = index.colWidths.reduce((sum, column) => sum + column, 0);
        const height = index.rowHeights.reduce((sum, row) => sum + row, 0) + index.textHeight * 2.2;
        const topLeft = await worldToPagePoint(page, index.position.x, index.position.y);
        const bottomRight = await worldToPagePoint(page, index.position.x + width, index.position.y - height);
        assert(topLeft.x >= viewport.x && topLeft.y >= viewport.y
          && bottomRight.x <= viewport.x + viewport.width && bottomRight.y <= viewport.y + viewport.height,
          'The maximum-size index is clipped after placement');
        await capture('SHEETSET-maximum-index-on-canvas');
        const placedCamera = (await getActiveDoc(page)).camera;
        const centerX = viewport.x + viewport.width / 2;
        const centerY = viewport.y + viewport.height / 2;
        await page.mouse.move(centerX, centerY);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(centerX + 180, centerY, { steps: 4 });
        await page.mouse.up({ button: 'middle' });
        await waitRaf(page);
        assert((await getActiveDoc(page)).camera.x !== placedCamera.x, 'The fixture did not pan after placement');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(!undone.entities.some((entity) => entity.id === index.id), 'Ctrl+Z did not remove the large index');
        assert(Object.keys(cameraBefore).every((key) => undone.camera[key] === cameraBefore[key]), 'Ctrl+Z left the drawing at the index zoom');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        const redone = await getActiveDoc(page);
        assert(redone.entities.some((entity) => entity.id === index.id)
          && Object.keys(placedCamera).every((key) => redone.camera[key] === placedCamera[key]), 'Ctrl+Y did not restore the index and its view');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        return 'Both corners of the index fit; Undo and Redo restore the corresponding drawing views';
      });

      // 10–13. Package & Exchange
      await recordStep('eTransmit ZIP contains the drawing, DXF and the pen table', 'Output › Send as ZIP', 'Visible + correct outcome', async () => {
        await clickCmd('Output', 'ETRANSMIT');
        await page.waitForSelector('[data-testid="package-export-dialog"]', { timeout: 4000 });
        const [zip] = await withDownloads(1, () => page.locator('[data-testid="package-run"]').click());
        const entries = storedZipEntries(zip.bytes);
        const base = zip.name.replace(/_eTransmit\.zip$/, '');
        for (const want of [`${base}.f2d`, `${base}.dxf`, `${base}.dwg`, `plotstyles/${base}.ctb`]) {
          assert(entries.has(want), `ZIP lacks ${want}`);
        }
        const version = entries.get(`${base}.dwg`).toString('ascii', 0, 6);
        assert(version === 'AC1015', `DWG packaged by eTransmit has header ${version}`);
        const manifest = entries.get(`${base}_manifest.txt`)?.toString('utf8') ?? '';
        assert(manifest.includes(`${base}.dwg: ${version}`), 'Manifest omits the packaged DWG version');
        const card = await page.locator('[data-testid="package-result"]').innerText();
        assert(/\.zip/.test(card) && /\.ctb/.test(card) && card.includes(version), `Result card incomplete: ${card}`);
        assert(entries.get(`plotstyles/${base}.ctb`).toString('ascii').startsWith('PIAFILEVERSION_2.0,CTBVER1'), 'ZIP does not contain a binary pen table');
        await capture('ETRANSMIT-result');
        return `${zip.name}: f2d + dxf + dwg (${version}) + .ctb listed in the visible result`;
      });

      await recordStep('Template: .dwt is a real DWG and opens as a new drawing', 'Package › Template', 'Correct outcome (file content)', async () => {
        await page.locator('[data-testid="package-mode-template"]').click();
        const files = await withDownloads(2, () => page.locator('[data-testid="package-run"]').click());
        const dwt = files.find((f) => f.name.endsWith('.dwt'));
        const f2dt = files.find((f) => f.name.endsWith('.f2dt'));
        assert(dwt && dwt.bytes.subarray(0, 6).toString('latin1') === 'AC1015', `.dwt is not R2000: ${dwt?.bytes.subarray(0, 8).toString('latin1')}`);
        assert(f2dt && f2dt.bytes.toString('utf8').includes('"format": "Desk2D-Template"'), '.f2dt missing/wrong format');
        assert(await page.getByText(/\b1 pen rule,/).isVisible(), 'The template result does not use singular for one pen rule');
        assert(await page.getByText(/Use \.f2dt in Desk2D/).isVisible(), 'Template choice is not explained');
        await capture('TEMPLATE-result');
        await closeModal();
        const ourTab = await page.evaluate(() => [...document.querySelectorAll('.doc-tab')].findIndex((el) => el.classList.contains('active')));
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: dwt.name, mimeType: 'application/octet-stream', buffer: dwt.bytes });
        await page.waitForFunction(() => {
          const raw = window.__DESK2D_TEST__.serializeActiveProject();
          const d = JSON.parse(raw).document;
          return d.layers.some((l) => l.name === 'FURNITURE') && d.entities.length === 0 &&
            d.layouts.some((layout) => layout.title === 'Ground floor' || layout.viewports?.some((viewport) => viewport.scale === 50));
        }, null, { timeout: 8000 });
        const reopened = await getActiveDoc(page);
        assert(reopened.layouts.some((layout) => layout.viewports?.some((viewport) => viewport.scale === 50)), 'The reopened .dwt lost the scaled viewport');
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: f2dt.name, mimeType: 'application/json', buffer: f2dt.bytes });
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.entities.length === 0 && d.ctbTable?.some((rule) => rule.lineweightMm === 0.5) &&
            d.layouts.some((layout) => layout.title === 'Ground floor' && layout.viewports?.length > 0);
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
        await capture('SAVEGIT-result');
        await closeModal();
        await page.evaluate(() => {
          window.sheetsTestWrites = [];
          window.showSaveFilePicker = async (options) => ({
            name: 'Repository copy.f2d',
            createWritable: async () => {
              const record = { suggestedName: options.suggestedName, text: '', closed: false };
              window.sheetsTestWrites.push(record);
              return {
                write: async (blob) => { record.text = await blob.text(); },
                close: async () => { record.closed = true; },
                abort: async () => {},
              };
            },
          });
        });
        await clickCmd('Output', 'SAVEGIT');
        const saveFile = page.getByRole('button', { name: 'Save to file…' });
        await saveFile.click();
        await page.getByText('Saved file', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
        await saveFile.click();
        await page.waitForFunction(() => window.sheetsTestWrites[1]?.closed, null, { timeout: 5000 });
        const [first, second] = await page.evaluate(() => window.sheetsTestWrites);
        assert(first.suggestedName === a.name && first.closed && second.closed && first.text === second.text, 'Saving to the same selected file was not stable');
        assert(JSON.parse(first.text).document.name === 'Repository copy', 'Saved file does not use the chosen name');
        await closeModal();
        return 'Downloads byte-identical; selecting one repository file twice writes the same bytes and name';
      });

      await recordStep('DWG + DXF reports the DWG version actually written', 'Output › DWG + DXF', 'Correct outcome', async () => {
        await clickCmd('Output', 'DWGOUTMODERN');
        const files = await withDownloads(2, () => page.locator('[data-testid="package-run"]').click());
        const dwg = files.find((f) => f.name.endsWith('.dwg'));
        const dxf = files.find((f) => f.name.endsWith('.dxf'));
        const magic = dwg.bytes.subarray(0, 6).toString('latin1');
        const card = await page.locator('[data-testid="package-result"]').innerText();
        assert(magic === 'AC1015' && card.includes(magic), `Expected R2000 DWG and matching report, got ${magic}: ${card}`);
        assert(/Native paper-space viewports in \.dwg — [1-9]/.test(card), 'DWG viewport compatibility is unclear');
        assert(!/Free2dCad/i.test(card), 'Result uses the old product name');
        const ascii = dxf?.bytes.toString('latin1') ?? '';
        assert(ascii.includes('AC1015') && ascii.includes('DESK2D_LAYOUTS_B64:') && !/FREE2DCAD_LAYOUTS/i.test(ascii), 'DXF version or layout metadata incorrect');
        assert(/\bVIEWPORT\s+5\b/.test(ascii), 'Companion DXF has no native paper-space VIEWPORT records');
        await capture('DWGOUTMODERN-result');
        await closeModal();
        return `DWG header ${magic} shown in the result; DXF AC1015`;
      });

      // 14. LAYERSTATE (Wave 1B: integrated directly inside LayerManager)
      await recordStep('Layer States: save, change a layer, restore', 'View › Layer States', 'Layers panel → data', async () => {
        await clickCmd('View', 'LAYERSTATE');
        const lsSec = page.locator('[data-testid="layer-states-section"]');
        await lsSec.waitFor({ state: 'visible', timeout: 4000 });
        await page.locator('[data-testid="layer-state-name-input"]').fill('All on');
        await page.locator('[data-testid="layer-state-save-btn"]').click();
        await waitRaf(page);
        await submitCli(page, '-LAYER');
        await submitCli(page, 'OFF');
        await submitCli(page, 'FURNITURE');
        await submitCli(page, '');
        await escAll();
        const off = (await getActiveDoc(page)).layers.find((l) => l.name === 'FURNITURE');
        assert(off && off.visible === false, 'Could not turn FURNITURE off for the test');
        await clickCmd('View', 'LAYERSTATE');
        await page.locator('[data-testid="layer-state-All on"] [data-testid="layer-state-restore-btn"]').click();
        await waitRaf(page);
        assert((await getActiveDoc(page)).layers.find((l) => l.name === 'FURNITURE').visible === true, 'Restore did not turn FURNITURE back on');
        return 'Opened Layer States directly inside Layers; snapshot restored FURNITURE';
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

      await recordStep('A model-only DXF prints a single model page without creating drawing sheets', 'Open DXF › Output › Publish PDF', 'Import and file content', async () => {
        const modelDxf = '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n10\n0\nENDSEC\n0\nEOF\n';
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Model detail.dxf', mimeType: 'application/dxf', buffer: Buffer.from(modelDxf) });
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.name === 'Model detail', null, { timeout: 5000 });
        assert((await getActiveDoc(page)).layouts.length === 0, 'Import added sheets to a model-only DXF');
        await clickCmd('Output', 'PAGESETUP');
        assert(await page.getByRole('button', { name: 'Add a sheet →' }).isVisible(), 'Page Setup did not offer to create a sheet');
        await closeModal();
        await clickCmd('Output', 'PUBLISH');
        assert(await page.getByRole('checkbox', { name: /^Whole model/ }).isChecked(), 'Publish did not choose the temporary model page');
        const [pdf] = await withDownloads(1, () => page.getByTestId('sheets-publish-btn').click());
        assert((pdf.bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length === 1, 'Model-only PDF did not contain exactly one page');
        assert((await getActiveDoc(page)).layouts.length === 0, 'Publishing permanently added a sheet');
        await closeModal();
        await clickCmd('Output', 'SHEETSET');
        assert(await page.getByText(/Model detail.*\/ Model\)/).isVisible(), 'Sheet set does not show the model-only drawing as one model page');
        await closeModal();
        await submitCli(page, 'PLOT');
        const [corePdf] = await withDownloads(1, () => page.getByRole('button', { name: 'Download Vector PDF' }).click());
        assert(corePdf.bytes.toString('latin1').startsWith('%PDF'), 'Core PLOT did not export a PDF');
        return 'No drawing sheets added; Publish exported one PDF page, Sheet Set shows Model, and core PLOT exported a PDF';
      });

      await recordStep('A model-only DXF keeps its geometry without a broken paper-space reference', 'Output › DWG + DXF › reopen DXF', 'File content and visible result', async () => {
        await clickCmd('Output', 'DWGOUTMODERN');
        const files = await withDownloads(2, () => page.getByTestId('package-run').click());
        const dxf = files.find((file) => file.name.endsWith('.dxf'));
        assert(dxf, 'Companion DXF missing');
        const paperSpace = dxf.bytes.toString('latin1').match(/^2\r?\n\*Paper_Space\r?\n([\s\S]*?)^0\r?$/m)?.[1];
        assert(paperSpace !== undefined && !/^340\r?$/m.test(paperSpace), 'Model-only DXF has an unexpected paper-space layout pointer');
        await closeModal();
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Reopened model detail.dxf', mimeType: 'application/dxf', buffer: dxf.bytes });
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.name === 'Reopened model detail', null, { timeout: 5000 });
        const reopened = await getActiveDoc(page);
        assert(reopened.layouts.length === 0 && reopened.entities.some((entity) => entity.type === 'line'), 'DXF round trip changed the model-only drawing');
        await clickCmd('Output', 'PAGESETUP');
        assert(await page.getByRole('button', { name: 'Add a sheet →' }).isVisible(), 'Reopening the model-only DXF created a drawing sheet');
        await closeModal();
        return 'Downloaded DXF has an unlinked paper-space block and reopens with its line and zero sheets';
      });

      await recordStep('A sheet index from a metre drawing prints inside its columns', 'Sheet Set › Place Index Table › Plot PDF at 1:50', 'File content', async () => {
        const metreDxf = '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n6\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDSEC\n0\nEOF\n';
        const longName = 'Ground Floor Renovation - Existing Plan - Revision 03';
        await page.getByTestId('file-open-input').setInputFiles({ name: `${longName}.dxf`, mimeType: 'application/dxf', buffer: Buffer.from(metreDxf) });
        await page.waitForFunction((name) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.name === name, longName);
        assert((await getActiveDoc(page)).settings.units === 'm', 'The DXF fixture was not opened in metres');
        const placeIndex = async (scale, height) => {
          await clickCmd('Output', 'SHEETSET');
          await page.getByRole('textbox', { name: 'Index print scale (1:N)' }).fill(scale);
          await page.getByRole('textbox', { name: 'Index text on paper (mm)' }).fill(height);
          await page.getByRole('button', { name: /^Place Index Table on Canvas/ }).click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'));
          const viewport = await page.getByTestId('cad-viewport').boundingBox();
          await page.mouse.click(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
          await waitRaf(page);
          return viewport;
        };
        const cameraBefore = (await getActiveDoc(page)).camera;
        const viewport = await placeIndex('0.01', '0.1');
        const smallIndex = (await getActiveDoc(page)).entities.find((entity) => entity.type === 'table');
        assert(smallIndex && Math.abs(smallIndex.textHeight - 0.000001) < 1e-12, 'Placement did not retain the requested minimum sizing');
        const width = smallIndex.colWidths.reduce((sum, column) => sum + column, 0);
        const left = await worldToPagePoint(page, smallIndex.position.x, smallIndex.position.y);
        const right = await worldToPagePoint(page, smallIndex.position.x + width, smallIndex.position.y);
        assert(left.x >= viewport.x && right.x <= viewport.x + viewport.width && right.x - left.x > viewport.width / 2,
          'The minimum-size index is not fully visible after placement');
        await capture('SHEETSET-minimum-index-on-canvas');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(!undone.entities.some((entity) => entity.id === smallIndex.id)
          && Object.keys(cameraBefore).every((key) => undone.camera[key] === cameraBefore[key]), 'Undo did not bring the original metre drawing back into view');
        await placeIndex('50', '3');
        await submitCli(page, 'PLOT');
        await page.getByRole('textbox', { name: /Plot Scale/ }).fill('50');
        const [pdf] = await withDownloads(1, () => page.getByRole('button', { name: 'Download Vector PDF' }).click());
        const content = pdf.bytes.toString('latin1');
        const ptPerMm = 72 / 25.4;
        const topBorder = [...content.matchAll(/^([\d.]+) ([\d.]+) m ([\d.]+) \2 l S$/gm)]
          .find(([, left, , right]) => Math.abs(Number(right) - Number(left) - 225 * ptPerMm) < 0.01);
        assert(topBorder, 'The downloaded PDF does not show the 225 mm-wide index');
        let columnLeft = Number(topBorder[1]);
        const headers = ['SHEET NO.', 'SHEET TITLE', 'DRAWING FILE', 'LAYOUT', 'REV'];
        const columnWidths = [36, 72, 60, 36, 21];
        const labels = [...content.matchAll(/([\d.]+) [\d.]+ Tm \(([^)]+)\) Tj/g)];
        for (const [i, header] of headers.entries()) {
          const x = Number(labels.find(([, , label]) => label === header)?.[1]);
          const columnRight = columnLeft + columnWidths[i] * ptPerMm;
          assert(x > columnLeft && x < columnRight, `${header} starts outside its PDF column: ${x} not in ${columnLeft}–${columnRight}`);
          columnLeft = columnRight;
        }
        for (const label of [longName, `${longName}.f2d`]) {
          const ratio = content.split('\n')
            .filter((row) => row.includes(`Tm (${label}) Tj`))
            .map((row) => Number(/Tf ([\d.]+) Tz /.exec(row)?.[1]))
            .find((percent) => percent > 0 && percent < 100);
          assert(ratio !== undefined,
            `The long value "${label}" was not fitted to its PDF column`);
        }
        const index = (await getActiveDoc(page)).entities.find((entity) => entity.type === 'table');
        await clickCmd('Output', 'DWGOUTMODERN');
        const downloads = await withDownloads(2, () => page.getByTestId('package-run').click());
        const companion = downloads.find((file) => file.name.endsWith('.dxf'));
        const dxfText = companion?.bytes.toString('latin1').replace(/\r\n/g, '\n') ?? '';
        assert(index && dxfText, 'The metre drawing did not produce an index and its companion DXF');
        const textRecords = [...dxfText.matchAll(/^0\nTEXT\n((?:(?!0\n)[^\n]*\n[^\n]*\n)*)/gm)]
          .map(([, record]) => new Map([...record.matchAll(/([^\n]*)\n([^\n]*)\n/g)].map(([, code, value]) => [code, value])));
        for (const [label, offset] of [['SHEET NO.', 0.05], ['REV', 10.25]]) {
          const record = textRecords.find((pairs) => pairs.get('1') === label);
          const x = Number(record?.get('10'));
          assert(Math.abs(x - index.position.x - offset) < 1e-6,
            `DXF cell "${label}" starts at ${x}; expected ${index.position.x + offset}`);
        }
        await closeModal();
        const dwg = downloads.find((file) => file.name.endsWith('.dwg'));
        assert(dwg?.bytes.subarray(0, 6).toString('latin1') === 'AC1015', 'The metre drawing did not produce an R2000 DWG');
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Reopened metre index.dwg', mimeType: 'application/octet-stream', buffer: dwg.bytes });
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.name === 'Reopened metre index');
        const reopened = await getActiveDoc(page);
        for (const [label, offset] of [['SHEET NO.', 0.05], ['REV', 10.25]]) {
          const text = reopened.entities.find((entity) => entity.type === 'text' && entity.text === label);
          assert(text && Math.abs(text.position.x - index.position.x - offset) < 1e-6,
            `Reopened DWG cell "${label}" has the wrong inset`);
        }
        return 'The smallest index is visible; the PDF fits long values; DXF and R2000 DWG have scaled cell insets';
      });

      await recordStep('Mixed-direction text stays inside its printed cell', 'Open a table › Plot PDF at 1:50', 'File content', async () => {
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        fixture.document.name = 'Mixed direction index';
        fixture.document.activeSpace = 'model';
        fixture.document.layouts = [];
        fixture.document.entities = [{
          ...fixture.document.entities.find((entity) => entity.type === 'text'),
          type: 'table', position: { x: 0, y: 0 }, rows: 1, cols: 1, colWidths: [3.6], rowHeights: [0.375],
          cells: [['[א]'.repeat(35)]], textHeight: 0.15,
        }];
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Mixed direction index.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Mixed direction index');
        await submitCli(page, 'PLOT');
        await page.getByRole('textbox', { name: /Plot Scale/ }).fill('50');
        const [pdf] = await withDownloads(1, () => page.getByRole('button', { name: 'Download Vector PDF' }).click());
        const content = pdf.bytes.toString('latin1');
        const border = [...content.matchAll(/^([\d.]+) ([\d.]+) m ([\d.]+) \2 l S$/gm)]
          .find(([, left, , right]) => Math.abs(Number(right) - Number(left) - 72 * 72 / 25.4) < 0.01);
        assert(border, 'The downloaded PDF does not show the 72 mm-wide cell');
        const xPositions = [...content.matchAll(/([\d.]+) 0 0 [\d.]+ ([\d.]+) [\d.]+ cm [\d.]+ w ([^\r\n]*?) S Q/g)]
          .flatMap(([, scale, x, paths]) => [...paths.matchAll(/(-?[\d.]+) -?[\d.]+ [ml]/g)]
            .map(([, localX]) => Number(x) + Number(localX) * Number(scale)));
        assert(xPositions.length > 30 && Math.max(...xPositions) < Number(border[3]),
          'Painted mixed-direction glyphs cross the right cell border');
        return 'Transformed glyph paths stay inside the 72 mm-wide cell';
      });

      await recordStep('Plot at 1:50 warns about unreadable dimensions and fixes them in one undoable click', 'Open a plan › Output › Plot PDF › A4, 1:50 › Set dimension scale › Download › Ctrl+Z', 'Dialog → data → file', async () => {
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
        const iso = { name: 'ISO-25', textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4, precision: 2, unitSuffix: '', scale: 1, tickStyle: 'arrow', textColor: 'BYLAYER', lineColor: 'BYLAYER' };
        const pts = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];
        fixture.document.name = 'Bedroom plan';
        fixture.document.activeSpace = 'model';
        fixture.document.settings.units = 'mm';
        fixture.document.dimStyle = iso;
        fixture.document.dimStyles = [iso];
        // A sheet saved by an older Desk2D: auto name "(A3)" and the demo title-block text.
        fixture.document.layouts = [{ id: 'layout-1', name: 'Layout 1 (A3)', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false,
          showTitleBlock: true, title: 'UNTITLED DRAWING', author: 'Desk2D User', drawingNumber: 'DWG-001', revision: 'A' }];
        fixture.document.entities = [
          ...pts.map(([x, y], i) => ({ ...base, id: `wall${i}`, type: 'line', p1: { x, y }, p2: { x: pts[(i + 1) % 4][0], y: pts[(i + 1) % 4][1] } })),
          { ...base, id: 'dimW', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 4000, y: 0 }, textPos: { x: 2000, y: -500 } },
          { ...base, id: 'dimH', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 0, y: 3000 }, textPos: { x: -600, y: 1500 } },
        ];
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Bedroom plan.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Bedroom plan');
        await clickCmd('Output', 'PLOT');
        await page.getByRole('combobox', { name: /Paper Size/ }).selectOption('A4');
        const scaleBox = page.getByRole('textbox', { name: /Plot Scale/ });
        await scaleBox.fill('1:');
        await page.getByTestId('plot-scale-invalid').waitFor({ state: 'visible', timeout: 3000 });
        assert(await page.getByRole('button', { name: 'Download Vector PDF' }).isDisabled(), 'PDF export enabled with an unreadable scale');
        // "1:50" as the label suggests: read as 1:50, never as 150.
        await scaleBox.fill('1:50');
        assert(await page.getByTestId('plot-scale-invalid').count() === 0, '"1:50" flagged as an invalid scale');
        const warning = page.getByTestId('plot-dim-legibility');
        await warning.waitFor({ state: 'visible', timeout: 3000 });
        const warnText = await warning.innerText();
        assert(/1:50/.test(warnText) && /text 0\.2 mm/.test(warnText) && /arrows 0\.12 mm/.test(warnText) && /1\.8 mm/.test(warnText),
          `Unexpected legibility warning: ${warnText}`);
        assert(!(await page.getByText('✓ Drawing passed pre-export check').isVisible().catch(() => false)),
          'The pre-check shows green while dimensions print 0.2 mm high');
        // Untouched sheet fields: no demo text in the dialog.
        assert(await page.getByRole('textbox', { name: /Author/ }).inputValue() === '', 'Author still holds demo text');
        assert(await page.getByRole('textbox', { name: /Drawing Number/ }).inputValue() === '', 'Drawing number still holds demo text');
        await capture('PLOT-dim-warning');
        await page.getByTestId('plot-dim-fix-btn').click();
        await page.getByTestId('plot-dim-fixed').waitFor({ state: 'visible', timeout: 3000 });
        assert(await page.getByTestId('plot-dim-legibility').count() === 0, 'Warning still shown after the fix');
        assert(await page.getByText('✓ Drawing passed pre-export check').isVisible(), 'Pre-check not green after the fix');
        assert(/Dimension scale set to 15/.test(await page.getByTestId('plot-dim-fixed').innerText()), 'Fix confirmation does not name scale 15');
        let doc = await getActiveDoc(page);
        assert(doc.dimStyle.scale === 15 && doc.dimStyles.find((s) => s.name === 'ISO-25').scale === 15,
          `Dimension overall scale is ${doc.dimStyle.scale}, expected 15 (3 mm text, 1.8 mm arrows at 1:50)`);
        await capture('PLOT-dim-fixed');
        const [pdf] = await withDownloads(1, () => page.getByRole('button', { name: 'Download Vector PDF' }).click());
        const content = pdf.bytes.toString('latin1');
        // Plotted from Model: the footer names Model, never the old "Layout 1 (A3)" sheet (mtext-lagfarve-01).
        assert(/Desk2D - Model - Page 1\/1/.test(content) && !/Layout 1 \\?\(A[34]\\?\)/.test(content), 'The footer of a PDF from Model does not name Model');
        assert(!content.includes('Desk2D User') && !content.includes('DWG-001') && !content.includes('REV A'), 'PDF title block prints demo text');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        doc = await getActiveDoc(page);
        assert(doc.layouts[0].paperSize === 'A3', 'Download wrote the PDF choices to the drawing');
        assert(doc.layouts[0].name === 'Layout 1 (A3)', 'Download renamed the layout');
        assert(await page.getByText(/PLOT: Sheet .* saved/).count() === 0, 'A PDF download reported a sheet edit');
        // One undo reaches the real edit, the dimension scale.
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.dimStyle.scale === 1 && d.layouts[0].paperSize === 'A3';
        }, null, { timeout: 3000 });
        await escAll();
        return '"1:" flagged, "1:50" read as 1:50; warning 0.2 mm text (no green), one click sets overall scale 15, PDF footer says A4 without demo text, sheet stays A3, Ctrl+Z restores scale 1';
      });

      await recordStep('Object selection keeps its pixel aperture at low zoom', 'Open large DXF › click near a line', 'Canvas selection', async () => {
        const dxf = '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n1500000000\n21\n0\n0\nENDSEC\n0\nEOF\n';
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Large model.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.name === 'Large model');
        const middle = await worldToPagePoint(page, 750000000, 0);
        await page.mouse.move(middle.x, middle.y);
        await page.mouse.wheel(0, 240);
        await waitRaf(page);
        assert((await getActiveDoc(page)).camera.zoom < 6e-7, 'The fixture is not zoomed out enough to exercise the pick aperture');
        const point = await worldToPagePoint(page, 750000000, 0);
        await page.mouse.click(point.x, point.y + 5);
        assert((await summary()).selectionIds.length === 1, 'Clicking five pixels from a visible line failed at low zoom');
        await escAll();
        await submitCli(page, 'LINE');
        const endpoint = await worldToPagePoint(page, 1500000000, 0);
        await page.mouse.move(endpoint.x + 40, endpoint.y + 5);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().overlayState.snap?.kind === 'extension');
        await escAll();
        return 'A click five pixels away selects the line, and snapping to its extension keeps that pixel margin';
      });

      await recordStep('Danish labels in the sheet and CAD styles dialogs', 'Danish UI › Sheet commands', 'Visible localization', async () => {
        await selectLanguage(page, 'da');
        await submitCli(page, 'PLOTSTYLE');
        assert(await page.getByText('Pennetykkelse på papir (mm)', { exact: true }).isVisible(), 'Danish pen-width label missing');
        assert(await page.getByText('Farvestyrke (%)', { exact: true }).isVisible(), 'Danish ink-strength label missing');
        await capture('PLOTSTYLE-Danish');
        await closeModal();
        await submitCli(page, 'STYLE');
        await page.locator('[data-tool-panel="styles"]').waitFor({ timeout: 3000 });
        for (const label of ['Tekststile', 'Målstile']) {
          assert(
            await page.locator('[data-tool-panel="styles"]').getByRole('tab', { name: label, exact: true }).isVisible(),
            `CAD Standards tab not translated: ${label}`,
          );
        }
        await page.locator('[data-tool-panel="styles"] .tool-dock-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="styles"]'), null, { timeout: 3000 });
        await submitCli(page, 'TEMPLATE');
        assert(await page.getByRole('heading', { name: 'Pak og eksportér' }).isVisible(), 'Template dialog not translated');
        await capture('TEMPLATE-Danish');
        await closeModal();
        await submitCli(page, 'SHEETSET');
        assert(await page.getByRole('heading', { name: 'Tegningssæt (SHEETSET)' }).isVisible(), 'Sheet Set heading not translated');
        await capture('SHEETSET-Danish');
        await closeModal();
        return 'Danish labels checked in Plot Styles, CAD Standards, Template and Sheet Set';
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
