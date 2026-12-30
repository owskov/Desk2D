// Suite 08 · 8.G[sheets_names_props_lock] — sheets: Properties of an object on the sheet, unique sheet names and a
// locked viewport's view (gns-ark-01).
//
// 1. A title block on a sheet (paper space) is selected by a click, and Properties shows and saves its fields. Before,
//    the panel only looked at Model objects and showed nothing.
// 2. Two sheets never share a name: a rename to a name already used (also "Model", the first tab) is refused with a
//    note, and a new sheet's automatic name is never one that is already there (it was "Sheet 3 (A3)" twice after a
//    delete). A typed name that is taken is refused the same way.
// 3. A locked viewport keeps its view: its scale and model centre cannot be changed in Sheets & viewports.
// 4. Page setup: a new paper renames an auto-named sheet ("Layout 1 (A3)" → "Layout 1 (A4)") as Plot does.
// 5. Measured in the PDF the dialog publishes: paper, 1:50 and 1:20 on one sheet, clipped at each viewport's edge, and
//    a layer hidden in one viewport only is missing there and printed in the other.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const MM = 72 / 25.4;

/** Page boxes and, per page, the straight segments drawn inside each clip rectangle (Desk2D writes absolute pt). */
function readPdf(bytes) {
  const s = bytes.toString('latin1');
  const boxes = [...s.matchAll(/\/MediaBox\s*\[([^\]]+)\]/g)].map((m) => m[1].trim().split(/\s+/).map(Number));
  const pages = [];
  const re = /<<([^>]*?)>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    let raw = Buffer.from(s.slice(start, s.indexOf('endstream', start)), 'latin1');
    if (/FlateDecode/.test(m[1])) {
      try { raw = zlib.inflateSync(raw); } catch { continue; }
    }
    const text = raw.toString('latin1');
    if (!/ re W n/.test(text) && !/ m .* l/.test(text)) continue;
    const clips = [];
    const stack = [];
    let clip = null;
    for (const line of text.split(/\r?\n/)) {
      if (line === 'q') stack.push(clip);
      else if (line === 'Q') clip = stack.pop() ?? null;
      const c = /^(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re W n$/.exec(line);
      if (c) {
        clip = { x: +c[1], y: +c[2], w: +c[3], h: +c[4], segs: [] };
        clips.push(clip);
      }
      for (const g of line.matchAll(/(-?[\d.]+) (-?[\d.]+) m (-?[\d.]+) (-?[\d.]+) l/g)) {
        const [x1, y1, x2, y2] = g.slice(1, 5).map(Number);
        if (clip) clip.segs.push({ x1, y1, x2, y2, len: Math.hypot(x2 - x1, y2 - y1) });
      }
    }
    pages.push(clips);
  }
  return { boxes, pages };
}

/** Synthetic public drawing (no customer data): a line in Model and a title block with one field on the sheet. */
function makeSheetDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2, extra = []) => { p(0, 'LINE'); p(8, '0'); for (const [c, v] of extra) p(c, v); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'HIDE'); p(70, 0); p(62, 1); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'TB'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'TB');
  line(0, 0, 180, 0); line(180, 0, 180, 40); line(180, 40, 0, 40); line(0, 40, 0, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 10); p(20, 15); p(30, 0); p(40, 6); p(1, '-'); p(3, 'Title'); p(2, 'TITLE'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'INSERT'); p(8, '0'); p(67, 1); p(66, 1); p(2, 'TB'); p(10, 220); p(20, 20); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(67, 1); p(10, 230); p(20, 35); p(30, 0); p(40, 6); p(1, 'PLAN'); p(2, 'TITLE'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  // Model: a 1000 mm line on 0 and one on HIDE, 100 mm above it.
  line(0, 0, 1000, 0);
  p(0, 'LINE'); p(8, 'HIDE'); p(10, 0); p(20, 100); p(30, 0); p(11, 1000); p(21, 100); p(31, 0);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

export default {
  id: 'sheets_names_props_lock',
  title: 'Sheets: Properties of a title block on the sheet, unique sheet names, a locked viewport keeps its view',
  commands: ['LAYOUT', 'MVIEW', 'PROPERTIES'],
  async run(ctx) {
    const { assert, getActiveDoc, waitRaf, clickRibbonTab } = ctx;
    const failures = [];
    const step = async (...args) => {
      try {
        await ctx.recordStep(...args);
      } catch (err) {
        failures.push(`${args[0]}: ${String(err?.message || err).split('\n')[0].slice(0, 240)}`);
      }
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-sheets-names-'));
    const dxf = path.join(tmpDir, 'Ark.dxf');
    fs.writeFileSync(dxf, makeSheetDxf());
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const props = page.locator('[data-side-panel="props"]');
    const modal = page.locator('.modal-card');
    const activeLayout = async () => {
      const d = await getActiveDoc(page);
      return d.layouts.find((l) => l.id === d.activeSpace) ?? null;
    };
    const openSheets = async () => {
      if (await modal.isVisible().catch(() => false)) return;
      await clickRibbonTab(page, 'Output');
      const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="LAYOUT"]').first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
      await page.waitForSelector('[data-testid="sheets-section-sheets"]', { timeout: 4000 });
    };
    const closeSheets = async () => {
      if (!(await modal.isVisible().catch(() => false))) return;
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
    };
    const names = async () => (await getActiveDoc(page)).layouts.map((l) => l.name);
    const renameTo = async (layoutId, name) => {
      await page.locator(`[data-testid="sheet-card-${layoutId}"]`).click();
      const input = modal.getByRole('textbox', { name: 'Sheet name', exact: true });
      await input.click();
      await input.fill(name);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };

    try {
      await page.setInputFiles('[data-testid="file-open-input"]', dxf);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 1, null, { timeout: 10000 });
      await waitRaf(page);
      const sheet = (await getActiveDoc(page)).layouts.find((l) => l.paperEntities?.some((e) => e.type === 'insert'));
      assert(sheet, 'Fixture: the title block must be on a sheet');

      // 1. Properties of the title block on the sheet: shown, edited, saved on that object only, one Ctrl+Z.
      await step('Properties shows and saves a field of the title block on the sheet', 'Sheet tab > click title block > Properties field', 'Paper Space', async () => {
        await page.locator(`[data-testid="space-tab-${sheet.name}"]`).click();
        await page.waitForFunction((id) => window.__DESK2D_TEST__.getStateSummary().activeSpace === id, sheet.id, { timeout: 4000 });
        await waitRaf(page);
        const tb = (await activeLayout()).paperEntities.find((e) => e.type === 'insert');
        // Middle of the 180 × 40 mm title block, in page pixels (the hook answers in canvas pixels).
        const local = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.paperToScreen(x, y), [tb.position.x + 90, tb.position.y + 20]);
        assert(local, 'paperToScreen returned nothing on the sheet');
        const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const at = { x: canvasBox.x + local.x, y: canvasBox.y + local.y };
        await page.mouse.click(at.x, at.y);
        await waitRaf(page);
        assert(JSON.stringify((await summary()).selectionIds) === JSON.stringify([tb.id]), 'A click on the title block must select it');
        if (!(await props.isVisible().catch(() => false))) await page.keyboard.press('Control+1');
        await props.waitFor({ state: 'visible', timeout: 3000 });
        const field = props.getByTestId('attr-value-TITLE');
        assert(await field.isVisible().catch(() => false), 'Properties shows no field for the title block on the sheet');
        assert((await field.inputValue()) === 'PLAN', `Field shows "${await field.inputValue()}", expected PLAN`);
        const modelBefore = JSON.stringify((await getActiveDoc(page)).entities);
        const depth = (await summary()).undoDepth;
        await field.fill('DETALJE');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const after = (await activeLayout()).paperEntities.find((e) => e.id === tb.id);
        assert(after?.attributes?.TITLE === 'DETALJE', `The field was not saved on the title block: ${JSON.stringify(after?.attributes)}`);
        assert(JSON.stringify(after.position) === JSON.stringify(tb.position), 'The title block moved');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === modelBefore, 'Model objects changed');
        assert((await summary()).undoDepth === depth + 1, 'Expected one undo step');
        // The dock can occupy the space to the right of the title block. Return focus to the drawing.
        const view = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.click(view.x + view.width * 0.5, view.y + view.height * 0.4);
        await waitRaf(page);
        assert(!await page.locator('[data-side-panel] :focus').count(), 'Focus stayed in a field');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = (await activeLayout()).paperEntities.find((e) => e.id === tb.id);
        assert(undone?.attributes?.TITLE === 'PLAN', `Ctrl+Z did not bring PLAN back: ${JSON.stringify(undone?.attributes)}`);
        return 'Field PLAN shown, DETALJE saved on the sheet\'s title block, Model unchanged, Ctrl+Z restores PLAN';
      });

      // 2. Rename to a name another sheet has, or to "Model": refused, with a note.
      await step('Sheet rename to a used name or "Model" is refused', 'Output › Sheets › Sheet name', 'Dialog → data', async () => {
        await openSheets();
        if ((await getActiveDoc(page)).layouts.length < 2) {
          await modal.locator('button', { hasText: /\+ Add sheet/ }).click();
          await waitRaf(page);
        }
        const [a, b] = (await getActiveDoc(page)).layouts;
        assert(a && b, 'Fixture: two sheets expected');
        for (const taken of [a.name, a.name.toUpperCase(), 'Model', 'model']) {
          await renameTo(b.id, taken);
          const now = (await getActiveDoc(page)).layouts.find((l) => l.id === b.id).name;
          assert(now === b.name, `Rename of "${b.name}" to "${taken}" was accepted (now "${now}")`);
          assert(await modal.getByText('Name already used.', { exact: true }).isVisible().catch(() => false), `No note for "${taken}"`);
          assert((await modal.getByRole('textbox', { name: 'Sheet name', exact: true }).inputValue()) === b.name, 'The name field must show the kept name');
        }
        const depth = (await summary()).undoDepth;
        await renameTo(b.id, 'Snit A-A');
        await modal.locator('h3').first().click();
        const renamed = await summary();
        assert(renamed.undoDepth === depth + 1, 'Enter and blur must commit a rename exactly once');
        assert(renamed.lastLogs.filter((line) => line.includes('Renamed sheet') && line.includes('Snit A-A')).length === 1,
          'Expected one rename in the command log');
        assert((await names()).includes('Snit A-A'), 'A free name must still be accepted');
        assert(!(await modal.getByText('Name already used.', { exact: true }).isVisible().catch(() => false)), 'The note must go away after a valid rename');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const input = modal.getByRole('textbox', { name: 'Sheet name', exact: true });
        assert(await input.inputValue() === b.name && (await names()).includes(b.name), 'Undo must restore the sheet in the dialog');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        assert(await input.inputValue() === 'Snit A-A', 'Redo must restore the new name in the dialog');
        await closeSheets();
        await page.getByTestId('space-tab-Snit A-A').dblclick();
        await input.waitFor();
        assert(await input.inputValue() === 'Snit A-A', 'Double-click should open the clicked sheet');
        await input.fill('Detail');
        await modal.locator('h3').first().click();
        await closeSheets();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(await page.getByTestId('space-tab-Snit A-A').isVisible(), 'Undo must restore the tab after blur');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        assert(await page.getByTestId('space-tab-Detail').isVisible(), 'Redo must restore the tab');
        return 'Taken names refused. Enter and blur each rename once, undo and redo work in Sheets and on the tab.';
      });

      // 3. New sheets: the automatic name is never taken (also after a delete); a typed name that is taken is refused.
      await step('New sheet names are unique, also after a delete', 'Output › Sheets › + Add sheet / Delete', 'Dialog → data', async () => {
        await openSheets();
        const add = modal.locator('button', { hasText: /\+ Add sheet/ });
        const newName = modal.getByRole('textbox', { name: 'New sheet name', exact: true });
        await add.click();
        await waitRaf(page);
        // Delete a sheet before the last one (not the one with the title block, used again below).
        const first = (await getActiveDoc(page)).layouts.find((l) => !l.paperEntities?.length);
        await page.locator(`[data-testid="sheet-card-${first.id}"]`).click();
        const del = page.locator('[data-testid="sheets-delete-sheet"]');
        await del.click();
        await del.click();
        await waitRaf(page);
        await add.click();
        await waitRaf(page);
        let list = await names();
        assert(new Set(list.map((n) => n.toUpperCase())).size === list.length, `Two sheets share a name: ${JSON.stringify(list)}`);
        const count = list.length;
        await newName.fill(list[0]);
        await add.click();
        await waitRaf(page);
        list = await names();
        assert(list.length === count, `A sheet with the taken name "${list[0]}" was added: ${JSON.stringify(list)}`);
        assert(await modal.getByText('Name already used.', { exact: true }).isVisible().catch(() => false), 'No note for a taken new name');
        await newName.fill('');
        await closeSheets();
        return `Names after add, delete, add: ${JSON.stringify(list)}; taken typed name refused`;
      });

      // 4. A locked viewport keeps its view: scale and model centre are not editable while Lock is ticked.
      await step('A locked viewport keeps its scale and model centre', 'Output › + Viewport, then Sheets › Lock', 'Dialog → data', async () => {
        await closeSheets();
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MVIEW"]').first().click();
        await waitRaf(page);
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const a = { x: box.x + box.width * 0.25, y: box.y + box.height * 0.3 };
        const b = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.6 };
        await page.mouse.move(a.x, a.y);
        await page.mouse.click(a.x, a.y);
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.click(b.x, b.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const layout = await activeLayout();
        assert(layout?.viewports?.length === 1, 'MVIEW did not place one viewport');
        await openSheets();
        await page.locator(`[data-testid="sheet-card-${layout.id}"]`).click();
        const scale = modal.getByRole('combobox', { name: 'Viewport 1 scale', exact: true });
        await scale.selectOption('50');
        await waitRaf(page);
        await modal.getByRole('checkbox', { name: 'Lock' }).first().check();
        await waitRaf(page);
        await modal.getByRole('button', { name: /Model view, position & size/ }).first().click();
        const centreX = modal.getByRole('textbox', { name: 'Model centre X' });
        const vp0 = (await activeLayout()).viewports[0];
        assert(vp0.locked && vp0.scale === 50, `Setup: viewport should be locked at 1:50 (${JSON.stringify([vp0.locked, vp0.scale])})`);
        assert(await scale.isDisabled(), 'The scale of a locked viewport can be changed');
        assert(await centreX.isDisabled(), 'The model centre of a locked viewport can be changed');
        // The frame itself may still be moved and sized, as before.
        assert(await modal.getByRole('textbox', { name: 'Left edge X (mm)' }).isEnabled(), 'The frame position must stay editable');
        await modal.getByRole('checkbox', { name: 'Lock' }).first().uncheck();
        await waitRaf(page);
        assert(await scale.isEnabled() && await centreX.isEnabled(), 'Unlocking must make scale and centre editable again');
        await closeSheets();
        return 'Locked at 1:50: scale and model centre disabled, frame editable; unlocked: editable again';
      });

      // 5. Two scales on one sheet and VP Freeze, measured in the PDF that Publish downloads.
      await step('Published PDF: paper, 1:50 and 1:20, clip at the frame, layer hidden in one viewport only', 'Output › + Viewport, Sheets › VP Freeze, Publish to PDF', 'PDF output', async () => {
        await closeSheets();
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MVIEW"]').first().click();
        await waitRaf(page);
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const a = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.3 };
        const b = { x: box.x + box.width * 0.85, y: box.y + box.height * 0.6 };
        await page.mouse.move(a.x, a.y);
        await page.mouse.click(a.x, a.y);
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.click(b.x, b.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const layout = await activeLayout();
        assert(layout?.viewports?.length === 2, `Expected two viewports, got ${layout?.viewports?.length}`);
        await openSheets();
        await page.locator(`[data-testid="sheet-card-${layout.id}"]`).click();
        for (const [i, scale] of [[1, '50'], [2, '20']]) {
          await modal.getByRole('combobox', { name: `Viewport ${i} scale`, exact: true }).selectOption(scale);
          await waitRaf(page);
        }
        const details = modal.getByRole('button', { name: /Model view, position & size/ });
        while (await details.count()) {
          await details.first().click();
          await waitRaf(page);
        }
        for (const axis of ['X', 'Y']) {
          const inputs = modal.getByRole('textbox', { name: `Model centre ${axis}` });
          for (let i = 0; i < 2; i++) {
            await inputs.nth(i).fill(axis === 'X' ? '500' : '50');
            await page.keyboard.press('Tab');
          }
        }
        await modal.getByRole('group', { name: 'Viewport 1 layers' }).getByRole('button', { name: 'HIDE', exact: true }).click();
        await waitRaf(page);
        const vps = (await activeLayout()).viewports;
        assert(vps[0].scale === 50 && vps[1].scale === 20, `Scales ${vps.map((v) => v.scale)}`);
        assert(vps.every((v) => v.camera.x === 500 && v.camera.y === 50), `Centres ${JSON.stringify(vps.map((v) => v.camera))}`);
        assert(vps[0].frozenLayers.includes('HIDE') && !vps[1].frozenLayers.includes('HIDE'), 'HIDE must be hidden in viewport 1 only');
        await page.getByTestId('sheets-section-publish').click();
        const sheetsBox = page.getByTestId('sheets-publish');
        for (const l of (await getActiveDoc(page)).layouts) {
          const escapedName = l.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const box = sheetsBox.locator('label.check-inline', { hasText: new RegExp(`^\\s*${escapedName}(?:\\s+\\(|\\s+—|$)`) }).locator('input[type="checkbox"]');
          if (l.id === layout.id) await box.check();
          else await box.uncheck();
        }
        const got = [];
        const onDl = (d) => got.push(d);
        page.on('download', onDl);
        try {
          await page.getByTestId('sheets-publish-btn').click();
          const t0 = Date.now();
          while (!got.length && Date.now() - t0 < 12000) await page.waitForTimeout(100);
        } finally {
          page.off('download', onDl);
        }
        assert(got.length === 1, 'Publish did not download a PDF');
        const pdf = readPdf(fs.readFileSync(await got[0].path()));
        const paper = { A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189] }[layout.paperSize];
        assert(paper, `Unexpected paper ${layout.paperSize}`);
        const [pw, ph] = layout.orientation === 'landscape' ? [paper[1], paper[0]] : paper;
        assert(pdf.boxes.length === 1, `Expected 1 page, got ${pdf.boxes.length}`);
        const [, , bw, bh] = pdf.boxes[0];
        assert(Math.abs(bw - pw * MM) < 0.5 && Math.abs(bh - ph * MM) < 0.5, `Page ${bw} × ${bh} pt, expected ${layout.paperSize} ${pw} × ${ph} mm`);
        const clips = pdf.pages[0] ?? [];
        const out = [];
        for (const [i, vp] of vps.entries()) {
          const clip = clips.find((c) => Math.abs(c.x - vp.x * MM) < 0.5 && Math.abs(c.y - vp.y * MM) < 0.5);
          assert(clip && Math.abs(clip.w - vp.width * MM) < 0.5 && Math.abs(clip.h - vp.height * MM) < 0.5,
            `Viewport ${i + 1} is not clipped at its frame: ${JSON.stringify(clips.map(({ x, y, w, h }) => [x, y, w, h]))}`);
          const want = (1000 / vp.scale) * MM;
          const lines = clip.segs.filter((g) => Math.abs(g.y1 - g.y2) < 0.01 && Math.abs(g.len - want) < 0.3);
          out.push(`${i + 1}: 1:${vp.scale} → ${lines.map((g) => (g.len / MM).toFixed(2)).join(' & ')} mm`);
          assert(lines.length === (i === 0 ? 1 : 2), `Viewport ${i + 1} (1:${vp.scale}) shows ${lines.length} line(s) of ${(want / MM).toFixed(2)} mm, expected ${i === 0 ? '1 (HIDE hidden)' : '2'}`);
        }
        await closeSheets();
        return `${layout.paperSize} ${layout.orientation} ${bw.toFixed(2)} × ${bh.toFixed(2)} pt; ${out.join('; ')}; each clipped at its frame`;
      });

      // 6. Undo across sheets: a change on sheet A, then one on sheet B; two Ctrl+Z revert both, newest first.
      await step('Ctrl+Z reverts changes made on two sheets in reverse order', 'Sheet tabs, Properties, + Viewport, Ctrl+Z', 'Undo', async () => {
        await closeSheets();
        const d0 = await getActiveDoc(page);
        const tbSheet = d0.layouts.find((l) => l.paperEntities?.some((e) => e.type === 'insert'));
        const other = d0.layouts.find((l) => l.id !== tbSheet.id);
        await page.locator(`[data-testid="space-tab-${tbSheet.name}"]`).click();
        await waitRaf(page);
        const tb = tbSheet.paperEntities.find((e) => e.type === 'insert');
        const local = await page.evaluate(([x, y]) => window.__DESK2D_TEST__.paperToScreen(x, y), [tb.position.x + 90, tb.position.y + 20]);
        const canvasBox = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.click(canvasBox.x + local.x, canvasBox.y + local.y);
        await waitRaf(page);
        if (!(await props.isVisible().catch(() => false))) await page.keyboard.press('Control+1');
        const field = props.getByTestId('attr-value-TITLE');
        await field.fill('ARK A');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.locator(`[data-testid="space-tab-${other.name}"]`).click();
        await waitRaf(page);
        const vpsBefore = (other.viewports ?? []).length;
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MVIEW"]').first().click();
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
        await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 3 });
        await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const mid = await getActiveDoc(page);
        assert((mid.layouts.find((l) => l.id === other.id).viewports ?? []).length === vpsBefore + 1, 'MVIEW did not add a viewport on sheet B');
        assert(mid.layouts.find((l) => l.id === tbSheet.id).paperEntities.find((e) => e.id === tb.id).attributes.TITLE === 'ARK A', 'Sheet A field not saved');
        await page.mouse.click(box.x + 4, box.y + 4);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        let d = await getActiveDoc(page);
        assert((d.layouts.find((l) => l.id === other.id).viewports ?? []).length === vpsBefore, 'First Ctrl+Z must remove the viewport on sheet B');
        assert(d.layouts.find((l) => l.id === tbSheet.id).paperEntities.find((e) => e.id === tb.id).attributes.TITLE === 'ARK A', 'First Ctrl+Z must leave sheet A alone');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        d = await getActiveDoc(page);
        const title = d.layouts.find((l) => l.id === tbSheet.id).paperEntities.find((e) => e.id === tb.id).attributes.TITLE;
        assert(title !== 'ARK A', 'Second Ctrl+Z must revert the field on sheet A');
        return `Viewport on B removed first, then A's field back to "${title}"; still on ${d.activeSpace === other.id ? 'sheet B' : d.activeSpace}`;
      });

      // 7. Many sheets: 20 sheets, switching to the last tab, and Publish of all 20 pages in tab order.
      await step('20 sheets: tab switch and a 20-page Publish in tab order', 'Output › Sheets › + Add sheet ×n, sheet tab, Publish to PDF', 'Many sheets', async () => {
        await openSheets();
        const add = modal.locator('button', { hasText: /\+ Add sheet/ });
        while ((await getActiveDoc(page)).layouts.length < 20) {
          await add.click();
          await waitRaf(page);
        }
        await closeSheets();
        const d = await getActiveDoc(page);
        assert(d.layouts.length === 20 && new Set(d.layouts.map((l) => l.name.toUpperCase())).size === 20, `20 unique sheets expected: ${JSON.stringify(d.layouts.map((l) => l.name))}`);
        const last = d.layouts[19];
        const tab = page.locator(`[data-testid="space-tab-${last.name}"]`);
        await tab.scrollIntoViewIfNeeded();
        const t0 = Date.now();
        await tab.click();
        await page.waitForFunction((id) => window.__DESK2D_TEST__.getStateSummary().activeSpace === id, last.id, { timeout: 4000 });
        await waitRaf(page);
        const switchMs = Date.now() - t0;
        assert(switchMs < 1500, `Switching to sheet 20 took ${switchMs} ms`);
        await openSheets();
        await page.getByTestId('sheets-section-publish').click();
        for (const box of await page.getByTestId('sheets-publish').locator('label.check-inline input[type="checkbox"]').all()) await box.check();
        const got = [];
        const onDl = (x) => got.push(x);
        page.on('download', onDl);
        try {
          await page.getByTestId('sheets-publish-btn').click();
          const t1 = Date.now();
          while (!got.length && Date.now() - t1 < 20000) await page.waitForTimeout(100);
        } finally {
          page.off('download', onDl);
        }
        assert(got.length === 1, 'Publish did not download a PDF');
        const pdf = readPdf(fs.readFileSync(await got[0].path()));
        assert(pdf.boxes.length === 20, `Expected 20 pages, got ${pdf.boxes.length}`);
        const sizes = { A4: [210, 297], A3: [297, 420] };
        const wrong = d.layouts.map((l, i) => {
          const [a, b] = sizes[l.paperSize] ?? [0, 0];
          const [pw, ph] = l.orientation === 'landscape' ? [b, a] : [a, b];
          const [, , w, h] = pdf.boxes[i];
          return Math.abs(w - pw * MM) < 0.5 && Math.abs(h - ph * MM) < 0.5 ? null : `${i + 1} ${l.name}: ${w}×${h}`;
        }).filter(Boolean);
        assert(wrong.length === 0, `Pages not in tab order or wrong paper: ${wrong.join(', ')}`);
        await closeSheets();
        return `20 unique sheets; tab 20 in ${switchMs} ms; Publish: 20 pages, each with its sheet's paper, in tab order`;
      });

      // 8. Page setup: a new paper renames an auto-named sheet ("Layout 1 (A3)" → "Layout 1 (A4)") as Plot does, so the
      //    tab never names the wrong paper; a name the user typed stays.
      await step('Page setup paper change: the auto sheet name follows, a typed name stays', 'Output › Sheets › Page setup › Paper size', 'Dialog → data', async () => {
        await openSheets();
        const auto = (await getActiveDoc(page)).layouts.find((l) => /^Layout \d+ \(A3\)$/.test(l.name));
        assert(auto, 'Fixture: an auto-named A3 sheet ("Layout n (A3)") is needed');
        const typed = (await getActiveDoc(page)).layouts.find((l) => l.id !== auto.id);
        await renameTo(typed.id, 'Snit B');
        const paperOf = async (id) => {
          await page.locator(`[data-testid="sheet-card-${id}"]`).click();
          await page.getByTestId('sheets-section-page').click();
          return page.getByTestId('sheets-page-setup').getByRole('combobox', { name: 'Paper size', exact: true });
        };
        await (await paperOf(auto.id)).selectOption('A4');
        await waitRaf(page);
        let l = (await getActiveDoc(page)).layouts.find((x) => x.id === auto.id);
        assert(l.paperSize === 'A4' && l.name === auto.name.replace('(A3)', '(A4)'), `After A4: "${l.name}" on ${l.paperSize}`);
        await (await paperOf(auto.id)).selectOption('A3');
        await waitRaf(page);
        l = (await getActiveDoc(page)).layouts.find((x) => x.id === auto.id);
        assert(l.name === auto.name, `Back on A3: "${l.name}"`);
        await (await paperOf(typed.id)).selectOption('A2');
        await waitRaf(page);
        const t2 = (await getActiveDoc(page)).layouts.find((x) => x.id === typed.id);
        assert(t2.name === 'Snit B' && t2.paperSize === 'A2', `Typed name changed: "${t2.name}" on ${t2.paperSize}`);
        await closeSheets();
        assert(await page.locator(`[data-testid="space-tab-${auto.name}"]`).isVisible(), 'The tab must show the sheet name');
        return `"${auto.name}" → "${auto.name.replace('(A3)', '(A4)')}" on A4 and back; "Snit B" stays on A2`;
      });

      await step('Copy and reorder sheets', 'Sheet tab and Sheets', 'Mouse, keyboard and Undo', async () => {
        const tabs = page.locator('.space-tab').filter({ hasNotText: /^Model$/ });
        const before = await tabs.allTextContents();
        const depth = (await summary()).undoDepth;
        await tabs.first().focus();
        await tabs.first().click({ button: 'right' });
        assert(await page.getByTestId('sheet-left').isDisabled(), 'The first sheet cannot move left');
        await page.getByTestId('sheet-copy').click();
        await waitRaf(page);
        const copied = await tabs.allTextContents();
        assert(copied.length === before.length + 1 && !before.includes(copied[1]), 'Copy must follow its source');
        assert((await summary()).undoDepth === depth + 1, 'One undo step per copy');
        await tabs.nth(1).press('Control+Shift+ArrowLeft');
        await waitRaf(page);
        assert(await tabs.first().textContent() === copied[1], 'Keyboard move did not reach the first position');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(await tabs.first().textContent() === before[0], 'Undo must restore the order');
        await openSheets();
        await page.getByTestId('sheet-left').click();
        await waitRaf(page);
        assert((await modal.locator('.sheet-overview-name').first().textContent()).startsWith(copied[1]), 'Sheet cards out of order');
        await page.getByTestId('sheet-right').click();
        await waitRaf(page);
        const selected = modal.locator('.sheet-overview-card.active .sheet-overview-name');
        await page.getByTestId('sheet-copy').click();
        await waitRaf(page);
        assert(!(await selected.textContent()).startsWith(copied[1] + ' ·'), 'Copy must be selected');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await selected.textContent()).startsWith(copied[1] + ' ·'), 'Undo copy must select the source card');
        await closeSheets();
        assert(JSON.stringify(await tabs.allTextContents()) === JSON.stringify(copied), 'Dialog and tabs must agree');
        return 'Copy beside original, keyboard move, one-step undo and both directions in Sheets';
      });

      assert(failures.length === 0, `${failures.length} step(s) failed: ${failures.join(' | ')}`);
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify(guards.telemetry).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
