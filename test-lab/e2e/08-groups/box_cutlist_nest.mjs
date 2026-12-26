/**
 * Suite 08 · 8.G[box_cutlist_nest] — one box from the Box Maker all the way to the cutter (kasse-skaereliste-nest-01).
 * Mouse-first: Ribbon › Output › Box Maker (6 mm, kerf 0.15, fixed grain) › Place › Cut List (CSV + table) › 2D Nesting
 * › Apply › Sheets only (DXF) › Save .f2d › reopen › 2D Nesting again, then BOX on the command line and the Danish CSV.
 * FACIT for the 240 × 160 × 100 mm inside box in 6 mm: the bottom is 252 × 172 mm finished and 252.15 × 172.15 mm cut
 * (the outline already holds the kerf, so it is added once). Names, 6 mm and grain 0° stay on every plate; nesting never
 * turns a fixed-grain plate 90°. Synthetic geometry only; every file is read back without the Desk2D parser.
 */

import { readFile } from 'node:fs/promises';

const PLATES = ['Bottom', 'Lid', 'Front', 'Back', 'Left side', 'Right side'];
const PROMPT = '[data-testid="cli-prompt"]';

/** Every LWPOLYLINE of a DXF file: layer and outer size. */
function dxfPolylines(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let cur = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const value = lines[i + 1].trim();
    if (code === '0') {
      if (cur) out.push(cur);
      cur = value === 'LWPOLYLINE' ? { layer: '', xs: [], ys: [] } : null;
    } else if (cur) {
      if (code === '8') cur.layer = value;
      else if (code === '10') cur.xs.push(Number(value));
      else if (code === '20') cur.ys.push(Number(value));
    }
  }
  if (cur) out.push(cur);
  return out.map((p) => ({ layer: p.layer, w: Math.max(...p.xs) - Math.min(...p.xs), h: Math.max(...p.ys) - Math.min(...p.ys) }));
}

export default {
  id: 'box_cutlist_nest',
  title: 'Box Maker › Cut List › 2D Nesting › Sheets only › reopen: names, 6 mm, finished and cut size, fixed grain, CSV for Excel, BOX',
  commands: ['FINGERBOX', 'CUTLIST', 'NEST'],
  async run(ctx) {
    const { assert, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage();
    const dialog = () => page.locator('.modal-card');
    const field = (re) => dialog().getByLabel(re);
    const near = (a, b, tol = 0.011) => Math.abs(a - b) <= tol;
    const promptText = async () => ((await page.locator(PROMPT).count()) ? await page.locator(PROMPT).innerText() : '').trim();
    const waitPrompt = (re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.querySelector('[data-testid="cli-prompt"]')?.textContent || ''), re.source, { timeout: 5000 });
    const waitNoCommand = () => page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 5000 });
    const lastLogs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
    const plates = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.cutListMeta && !e.nestedOutput);
    const bboxOf = (e) => {
      const xs = e.vertices.map((v) => v.x);
      const ys = e.vertices.map((v) => v.y);
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };
    const download = async (click) => {
      const [file] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), click()]);
      return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
    };
    const openNest = async () => {
      await page.keyboard.press('Escape');
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 8000 });
    };
    const sizes = {};
    // Finished and cut size in the nesting part list: every line inside the part column, at full width and at 1280 px,
    // and no tag (Thickness 6 mm, holes …) drawn over it (User Test r1 B2, r2 bug 2).
    const assertSizesReadable = async () => {
      const wide = page.viewportSize();
      for (const size of [wide, { width: 1280, height: 800 }]) {
        if (size) await page.setViewportSize(size);
        await waitRaf(page);
        const bad = await page.evaluate(() => [...document.querySelectorAll('[data-testid="nest-part-finished-cut"]')].flatMap((el) => {
          const td = el.closest('td');
          const cell = td.getBoundingClientRect();
          // The text the user reads (each line of it), not the box around it.
          const range = document.createRange();
          range.selectNodeContents(el);
          const lines = [...range.getClientRects()].filter((r) => r.width > 0);
          const out = [];
          const right = Math.max(...lines.map((r) => r.right));
          if (right > cell.right + 0.5) out.push(`${el.textContent}: ${Math.round(right)} > ${Math.round(cell.right)}`);
          for (const tag of td.querySelectorAll('.nest-tag')) {
            const t = tag.getBoundingClientRect();
            if (lines.some((r) => r.left < t.right && t.left < r.right && r.top < t.bottom && t.top < r.bottom)) out.push(`${tag.textContent} over "${el.textContent}"`);
          }
          return out;
        }));
        assert(bad.length === 0, `${bad.length} finished/cut sizes not readable at ${size?.width} px: ${bad[0]}`);
      }
      if (wide) await page.setViewportSize(wide);
    };

    try {
      await recordStep('Box Maker 6 mm', 'Ribbon › Output › Box Maker', 'Fixed grain is off by default; tick it, place the box', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-50,-450');
        await submitCli(page, '1100,500');
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Box Maker$/i);
        await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
        const grain = dialog().getByLabel(/Fixed grain direction \(wood\)/);
        assert(!(await grain.isChecked()), 'Fixed grain direction must be off by default (MDF, acrylic and card have none)');
        await field(/^Width \(X\)/).fill('240');
        await field(/^Depth \(Y\)/).fill('160');
        await field(/^Height \(Z\)/).fill('100');
        await field(/^Material thickness/).fill('6');
        await field(/^Kerf/).fill('0.15');
        await field(/^Finger width/).fill('12');
        await grain.check();
        await dialog().locator('.modal-footer .btn-primary', { hasText: /Place on Canvas/i }).click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEENTITIES', null, { timeout: 5000 });
        const at = await worldToPagePoint(page, 0, 0);
        await page.mouse.move(at.x, at.y);
        await page.mouse.click(at.x, at.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitNoCommand();
        const placed = await plates();
        assert(placed.length === 6, `6 plates with cut-list data, got ${placed.length}`);
        const names = placed.map((p) => p.cutListMeta.partName).sort();
        assert(JSON.stringify(names) === JSON.stringify([...PLATES].sort()), `plate names: ${names.join(', ')}`);
        for (const p of placed) {
          const m = p.cutListMeta;
          assert(m.thickness === 6 && m.kerf === 0.15 && m.grainAngleDeg === 0, `${m.partName}: ${JSON.stringify(m)}`);
          sizes[m.partName] = bboxOf(p);
        }
        assert(near(sizes.Bottom.w, 252.15) && near(sizes.Bottom.h, 172.15), `Bottom cut path: ${JSON.stringify(sizes.Bottom)}`);
        return `6 plates named ${PLATES.join(', ')}; 6 mm, kerf 0.15, grain 0°; Bottom cut path ${sizes.Bottom.w.toFixed(2)} × ${sizes.Bottom.h.toFixed(2)}`;
      });

      await recordStep('Box Maker remembers', 'Ribbon › Output › Box Maker (again)', 'The grain choice is remembered', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Box Maker$/i);
        await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
        assert(await dialog().getByLabel(/Fixed grain direction \(wood\)/).isChecked(), 'the grain choice was not remembered');
        await dialog().locator('[data-cancel]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
        return 'Reopened Box Maker keeps Fixed grain direction (wood) ticked';
      });

      let table;
      await recordStep('Cut List', 'Ribbon › Output › Cut List › Save CSV › click', 'Keeps 6 mm, material open; finished and cut size; CSV for Excel', async () => {
        await clickRibbonTool(page, /^Cut List$/i);
        await waitPrompt(/6 panels/);
        const p = await promptText();
        assert(/<6>/.test(p) && !/18/.test(p), `the prompt must offer the box's own 6 mm, never 18: ${p}`);
        assert(/Every panel has its own thickness \(6 mm\)/.test(await lastLogs()), 'no note that the panels keep their own thickness');
        await page.locator('[data-testid="cli-input"], .cli-input').first().press('Enter');
        await waitPrompt(/Click where to place the table/);
        const csv = await download(() => page.locator('.cli-opt-chip', { hasText: /^Save CSV$/ }).click());
        assert(/Cut list\.csv$/.test(csv.name), `CSV file name: ${csv.name}`);
        assert(csv.bytes[0] === 0xef && csv.bytes[1] === 0xbb && csv.bytes[2] === 0xbf, 'CSV must start with a UTF-8 BOM for Excel');
        // ';' and decimal commas when the app's or the PC's language writes a decimal comma, else ',' and points; the
        // history names the format, and the other one is one click away (B1).
        const header = ['Part', 'Material', 'Thk (mm)', 'Finished length (mm)', 'Finished width (mm)', 'Cut length (mm)', 'Cut width (mm)', 'Grain', 'Qty', 'Holes', 'm²'];
        const checkCsv = (file, semi) => {
          const sep = semi ? ';' : ',';
          const rows = file.bytes.toString('utf8').slice(1).split('\r\n');
          assert(rows[1] === header.join(sep), `CSV header (${semi ? 'semicolons' : 'commas'}): ${rows[1]}`);
          const bottom = rows.find((r) => r.startsWith(`Bottom${sep}`));
          const want = ['Bottom', '', '6', '252', '172', semi ? '252,15' : '252.15', semi ? '172,15' : '172.15', '0°', '1', '0', ''].join(sep);
          assert(bottom?.startsWith(want), `CSV Bottom row: ${bottom}`);
          // No decimal number Excel could read as a date in the other convention (12.5 in a Danish Excel).
          const cells = rows.slice(2).flatMap((r) => r.split(sep));
          assert(!cells.some((c) => (semi ? /^\d+\.\d+$/ : /^\d+,\d+$/).test(c)), `a number with the wrong decimal mark: ${rows.slice(2).join(' | ')}`);
        };
        const logs = await lastLogs();
        const semi = /Saved the cut list as .* with semicolons and decimal commas/.test(logs);
        assert(semi || /Saved the cut list as .* with commas and decimal points/.test(logs), `the history must name the CSV format: ${logs}`);
        checkCsv(csv, semi);
        const other = await download(() => page.locator('.cli-opt-chip', { hasText: semi ? /^Save CSV with , and \.$/ : /^Save CSV with ; and ,$/ }).click());
        checkCsv(other, !semi);
        assert(new RegExp(`Saved the cut list as .* with ${semi ? 'commas and decimal points' : 'semicolons and decimal commas'}`).test(await lastLogs()), 'the history must name the other format');
        const at = await worldToPagePoint(page, 650, 300);
        await page.mouse.move(at.x, at.y, { steps: 3 });
        await page.mouse.click(at.x, at.y);
        await waitNoCommand();
        table = (await getActiveDoc(page)).entities.find((e) => e.type === 'table');
        assert(table && table.cols === 11 && table.rows === 7, `table ${table?.rows} × ${table?.cols}`);
        const trow = table.cells.find((r) => r[0] === 'Bottom');
        assert(trow && trow[1] === '' && trow[2] === '6' && trow[3] === '252' && trow[5] === '252.15' && trow[7] === '0°', `table Bottom row: ${JSON.stringify(trow)}`);
        assert(/cut size = finished size \+ kerf 0\.15 mm/.test(table.title), `table title: ${table.title}`);
        return `${csv.name}: BOM, ${semi ? '";" and decimal commas' : '"," and points'} as the history says, the other format one click away; Bottom finished 252 × 172, cut 252.15 × 172.15, grain 0°; table 7 × 11 placed`;
      });

      await recordStep('2D Nesting', 'Ribbon › Output › 2D Nesting › Apply', 'Same names, finished/cut size, grain count, no 90° turns', async () => {
        await openNest();
        const rows = page.getByTestId('nest-part-row');
        assert((await rows.count()) === 6, `6 parts in nesting, got ${await rows.count()}`);
        const names = (await page.locator('.nest-part-name').allTextContents()).map((t) => t.replace(/^#\d+/, '').trim()).sort();
        assert(JSON.stringify(names) === JSON.stringify([...PLATES].sort()), `nesting names: ${names.join(', ')}`);
        const dims = await page.getByTestId('nest-part-finished-cut').allInnerTexts();
        assert(dims.some((t) => /^finished 252 × 172\s*\ncut size 252\.15 × 172\.15 mm$/.test(t.trim())), `finished/cut size in nesting: ${dims.join(' | ')}`);
        // Nothing of the two sizes is cut off in the part list (User Test r1 / own film review).
        const thick = await page.getByTestId('nest-part-thickness').allTextContents();
        assert(thick.length === 6 && thick.every((t) => /^Thickness 6 mm$/.test(t.trim())), `thickness in the part rows: ${thick.join(' | ')}`);
        await assertSizesReadable();
        const grain = page.getByTestId('nest-sheet-grain');
        assert(/6 parts have a fixed grain/.test(await grain.innerText()), `grain line: ${await grain.innerText()}`);
        assert((await grain.locator('select').inputValue()) === 'x', 'sheet grain must start along X');
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && /Apply 6 Part/i.test(btn.textContent || '');
        }, null, { timeout: 20000 });
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);
        const copies = (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.nestedOutput);
        assert(copies.length === 6, `6 nested plates, got ${copies.length}`);
        for (const c of copies) {
          const name = c.cutListMeta?.partName;
          assert(name && sizes[name], `nested copy without its name: ${JSON.stringify(c.cutListMeta)}`);
          const b = bboxOf(c);
          assert(near(b.w, sizes[name].w) && near(b.h, sizes[name].h), `${name} turned 90° against its grain: ${b.w.toFixed(2)} × ${b.h.toFixed(2)}`);
          assert(c.cutListMeta.grainAngleDeg === 0 && c.cutListMeta.thickness === 6, `${name} copy lost grain or thickness: ${JSON.stringify(c.cutListMeta)}`);
        }
        return 'Nesting lists the 6 names, "finished 252 × 172 · cut size 252.15 × 172.15 mm" (whole at 1280 px too), "Thickness 6 mm", "6 parts have a fixed grain", sheet grain along X; Apply lays every plate unturned (0/180)';
      });

      let sheetDxf;
      await recordStep('Sheets only', 'Notice › Export sheets only (DXF)', 'Cut paths measured in the file', async () => {
        const button = page.getByTestId('file-notice-nest-sheets');
        await button.waitFor({ state: 'visible', timeout: 5000 });
        sheetDxf = await download(() => button.click());
        assert(/_sheets\.dxf$/.test(sheetDxf.name), `file name: ${sheetDxf.name}`);
        const polys = dxfPolylines(sheetDxf.bytes.toString('utf8')).filter((p) => !/NEST_SHEET|NEST_LABELS/i.test(p.layer));
        assert(polys.length === 6, `6 plates in the sheets-only DXF, got ${polys.length}: ${JSON.stringify(polys)}`);
        const bottom = polys.filter((p) => near(p.w, 252.15) && near(p.h, 172.15));
        assert(bottom.length >= 1, `no 252.15 × 172.15 cut path for the bottom: ${JSON.stringify(polys)}`);
        assert(!polys.some((p) => near(p.w, 252.3) || near(p.w, 252)), 'the kerf must be in the file once (252.15), not twice (252.30) or not at all (252)');
        return `${sheetDxf.name}: 6 plates; bottom 252.15 × 172.15 mm (kerf once)`;
      });

      await recordStep('Reopen', 'Ribbon › Output › Save .f2d › Open › 2D Nesting', 'Names, 6 mm, kerf and grain survive; nesting shows the same', async () => {
        await clickRibbonTab(page, 'Output');
        const saved = await download(() => page.locator('.cad-ribbon-strip').getByRole('button', { name: 'Save .f2d', exact: true }).click());
        await page.getByTestId('file-open-input').setInputFiles({ name: 'kasse-6mm.f2d', mimeType: 'application/json', buffer: saved.bytes });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent.includes('kasse-6mm'), null, { timeout: 8000 });
        await waitRaf(page);
        const back = await plates();
        assert(back.length === 6, `reopened drawing: 6 original plates, got ${back.length}`);
        for (const p of back) {
          const m = p.cutListMeta;
          assert(PLATES.includes(m.partName) && m.thickness === 6 && m.kerf === 0.15 && m.grainAngleDeg === 0, `reopened ${JSON.stringify(m)}`);
        }
        const copies = (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.nestedOutput);
        assert(copies.length === 6, `the applied sheets must stay as they were, got ${copies.length} copies`);
        // The sheets-only DXF opens as plain cut paths, still 252.15 × 172.15 for the bottom.
        await page.getByTestId('file-open-input').setInputFiles({ name: sheetDxf.name, mimeType: 'application/dxf', buffer: sheetDxf.bytes });
        await page.waitForFunction((n) => document.querySelector('.doc-tab.active')?.textContent.includes(n.replace(/\.dxf$/, '')), sheetDxf.name, { timeout: 8000 });
        await waitRaf(page);
        const dxfPlates = (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.closed).map(bboxOf);
        assert(dxfPlates.some((b) => near(b.w, 252.15) && near(b.h, 172.15)), `reopened DXF: ${JSON.stringify(dxfPlates)}`);
        await page.locator('.doc-tab', { hasText: 'kasse-6mm' }).first().click();
        await waitRaf(page);
        await openNest();
        const names = (await page.locator('.nest-part-name').allTextContents()).map((t) => t.replace(/^#\d+/, '').trim());
        assert(PLATES.every((n) => names.includes(n)), `nesting after reopening: ${names.join(', ')}`);
        assert(/fixed grain/.test(await page.getByTestId('nest-sheet-grain').innerText()), 'grain line missing after reopening');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 5000 });
        return 'Reopened .f2d: 6 named plates with 6 mm, kerf 0.15 and grain 0°, 6 applied copies unchanged; sheets DXF reopens at 252.15 × 172.15; nesting shows the names and grain again';
      });

      await recordStep('BOX', 'Command line › BOX', 'Opens the Box Maker', async () => {
        await submitCli(page, 'BOX');
        await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
        await dialog().locator('[data-cancel]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
        return 'BOX opens the Box Maker dialog';
      });

      await recordStep('Danish CSV', 'LANGUAGE da › Cut List › Gem CSV', 'Semicolons, decimal commas, BOM, Danish headers', async () => {
        await submitCli(page, 'LANGUAGE da');
        await page.keyboard.press('Escape');
        await submitCli(page, 'CUTLIST');
        await waitPrompt(/CUTLIST/);
        await page.locator('[data-testid="cli-input"], .cli-input').first().press('Enter');
        await waitPrompt(/CUTLIST \(/);
        const csv = await download(() => page.locator('.cli-opt-chip', { hasText: /^Gem CSV$/ }).click());
        assert(/Skæreliste\.csv$/.test(csv.name), `Danish file name: ${csv.name}`);
        assert(csv.bytes[0] === 0xef && csv.bytes[1] === 0xbb && csv.bytes[2] === 0xbf, 'Danish CSV must start with a UTF-8 BOM');
        const rows = csv.bytes.toString('utf8').slice(1).split('\r\n');
        assert(rows[1].startsWith('Emne;Materiale;Tyk. (mm);Færdig længde (mm);Færdig bredde (mm);Skæremål længde (mm);Skæremål bredde (mm);Åreretning;Antal'), `Danish header: ${rows[1]}`);
        // The plate names are the user's data (made in English here), so they stay as typed.
        assert(rows.some((r) => /^Bottom;;6;252;172;252,15;172,15;0°;/.test(r)), `Danish Bottom row missing: ${rows.slice(2).join(' | ')}`);
        await page.keyboard.press('Escape');
        await waitNoCommand();
        await submitCli(page, 'LANGUAGE en');
        return `${csv.name}: BOM, ";" and decimal commas; Bottom 252 × 172 finished, 252,15 × 172,15 cut`;
      });

      await recordStep('Second box 3 mm', 'Ribbon › Output › Box Maker (3 mm, no grain) › 2D Nesting › material chips', 'Two thicknesses: separate groups, chips filter, sizes readable at 1280 px', async () => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-100,-900');
        await submitCli(page, '1600,600');
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Box Maker$/i);
        await page.waitForSelector('.modal-card .fbox-preview', { timeout: 4000 });
        await field(/^Width \(X\)/).fill('100');
        await field(/^Depth \(Y\)/).fill('60');
        await field(/^Height \(Z\)/).fill('40');
        await field(/^Material thickness/).fill('3');
        await field(/^Kerf/).fill('0.15');
        await field(/^Finger width/).fill('8');
        await dialog().getByLabel(/Fixed grain direction \(wood\)/).uncheck();
        await dialog().locator('.modal-footer .btn-primary', { hasText: /Place on Canvas/i }).click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEENTITIES', null, { timeout: 5000 });
        const at = await worldToPagePoint(page, 0, -800);
        await page.mouse.move(at.x, at.y);
        await page.mouse.click(at.x, at.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitNoCommand();
        const thin = (await plates()).filter((p) => p.cutListMeta.thickness === 3);
        assert(thin.length === 6 && thin.every((p) => p.cutListMeta.grainAngleDeg === undefined), `6 plates of 3 mm without grain: ${JSON.stringify(thin.map((p) => p.cutListMeta))}`);
        await openNest();
        const rows = page.getByTestId('nest-part-row');
        assert((await rows.count()) === 12, `12 parts in nesting, got ${await rows.count()}`);
        const chip3 = page.locator('.nest-mat-pill', { hasText: /^3 mm \(6\)$/ });
        assert((await chip3.count()) === 1 && (await page.locator('.nest-mat-pill', { hasText: /^6 mm \(6\)$/ }).count()) === 1, 'material chips "6 mm (6)" and "3 mm (6)" missing');
        await chip3.click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-part-row"]').length === 6, null, { timeout: 4000 });
        const thick3 = await page.getByTestId('nest-part-thickness').allTextContents();
        assert(thick3.length === 6 && thick3.every((t) => /^Thickness 3 mm$/.test(t.trim())), `the 3 mm chip lists: ${thick3.join(' | ')}`);
        await page.getByTestId('nest-mat-filter-all').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-part-row"]').length === 12, null, { timeout: 4000 });
        await assertSizesReadable();
        // The sheet table at 1280 × 800: the second sheet's material, size and yield are in view, not under the totals (r2 bug 3).
        const wide = page.viewportSize();
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-overview-row"]').length === 2, null, { timeout: 15000 });
        await waitRaf(page);
        const hidden = await page.evaluate(() => {
          const box = document.querySelector('.nest-overview-table-scroll').getBoundingClientRect();
          return [...document.querySelectorAll('[data-testid="nest-overview-row"]')].flatMap((row, i) => [...row.cells].filter((td) => !td.querySelector('.nest-ov-parts-list')).map((td) => {
            const range = document.createRange();
            range.selectNodeContents(td);
            const first = [...range.getClientRects()].find((r) => r.width > 0);
            return first && first.bottom > box.bottom + 0.5 ? `row ${i + 1} "${td.textContent.trim()}": ${Math.round(first.bottom)} > ${Math.round(box.bottom)}` : '';
          })).filter(Boolean);
        });
        // Each whole sheet row, its part chips included, is in view without scrolling (User Test r3 B4).
        const cutRows = await page.evaluate(() => {
          const box = document.querySelector('.nest-overview-table-scroll').getBoundingClientRect();
          return [...document.querySelectorAll('[data-testid="nest-overview-row"]')]
            .map((row, i) => ({ i, b: row.getBoundingClientRect().bottom }))
            .filter((r) => r.b > box.bottom + 0.5)
            .map((r) => `row ${r.i + 1}: ${Math.round(r.b)} > ${Math.round(box.bottom)}`);
        });
        // The NEST status of every part row is whole inside its column (Danish "Ikke placeret" was cut off).
        const cutPills = await page.evaluate(() => [...document.querySelectorAll('.nest-status-pill')].flatMap((pill) => {
          const td = pill.closest('td').getBoundingClientRect();
          const r = pill.getBoundingClientRect();
          return r.right > td.right + 0.5 || pill.scrollWidth > pill.clientWidth + 1 ? [`"${pill.textContent}" ${Math.round(r.right)} > ${Math.round(td.right)}`] : [];
        }));
        if (wide) await page.setViewportSize(wide);
        assert(hidden.length === 0, `sheet table at 1280 × 800 hides ${hidden.length} cells: ${hidden[0]}`);
        assert(cutRows.length === 0, `sheet table at 1280 × 800 cuts ${cutRows.length} rows: ${cutRows[0]}`);
        assert(cutPills.length === 0, `${cutPills.length} part status labels cut off at 1280 × 800: ${cutPills[0]}`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 5000 });
        return 'A 3 mm box without grain next to the 6 mm box: nesting lists 12 parts with chips "6 mm (6)" and "3 mm (6)"; the 3 mm chip shows the 6 MDF plates; sizes readable with the Material column at 1280 px; both sheet rows, with their parts, and every part status show whole at 1280 × 800';
      });

      await recordStep('Nest again', 'Ribbon › Output › 2D Nesting (whole drawing) › Apply › notice › Export sheets only; Ctrl+Z / Ctrl+Y; a moved part', 'The untouched earlier nest is replaced, counts match the file, a changed nest asks', async () => {
        const copies = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'polyline' && e.nestedOutput).length;
        assert((await copies()) === 6, `before: the 6 packed plates of the first nest, got ${await copies()}`);
        const firstSheets = new Set((await getActiveDoc(page)).entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.nestCopy.sheet)).size;
        const sheetWord = firstSheets === 1 ? '1 sheet' : `${firstSheets} sheets`;
        await openNest();
        await page.waitForFunction(() => /Apply 12 Part/i.test(document.querySelector('[data-testid="nest-apply-btn"]')?.textContent || '')
          && !document.querySelector('[data-testid="nest-apply-btn"]').disabled, null, { timeout: 20000 });
        const chip = page.getByTestId('nest-prior-replace');
        assert((await chip.innerText()).includes(`Apply replaces the earlier nest of the same parts (${sheetWord}).`), `no note that Apply replaces the earlier nest (${sheetWord}): ${await chip.innerText()}`);
        assert((await page.getByTestId('nest-prior-ask').count()) === 0, 'an untouched earlier nest must not ask');
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);
        assert((await copies()) === 12, `after Apply: 12 packed plates (6 mm and 3 mm), the old 6 not kept, got ${await copies()}`);
        const notice = page.getByText(`The earlier nest of the same parts (${sheetWord}) was replaced.`, { exact: false });
        await notice.first().waitFor({ state: 'visible', timeout: 5000 });
        assert(await page.getByTestId('file-notice-nest-undo').isVisible(), 'the notice must offer Undo');
        const file = await download(() => page.getByTestId('file-notice-nest-sheets').click());
        const polys = dxfPolylines(file.bytes.toString('utf8')).filter((p) => !/NEST_SHEET|NEST_LABELS/i.test(p.layer));
        assert(polys.length === 12, `Sheets only after nesting again: 12 plates, got ${polys.length}`);
        // One Apply = one Undo: the earlier nest comes back, Redo brings the new one again.
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.filter((e) => e.type === 'polyline' && e.nestedOutput).length === 6, null, { timeout: 5000 });
        await page.keyboard.press('Control+y');
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.filter((e) => e.type === 'polyline' && e.nestedOutput).length === 12, null, { timeout: 5000 });
        // A packed plate moved by hand: nesting again asks first, and the choice can be made in the window.
        await submitCli(page, 'MOVE');
        const moved = (await getActiveDoc(page)).entities.find((e) => e.type === 'polyline' && e.nestedOutput && e.nestCopy?.role === 'part');
        const xs = moved.vertices.map((v) => v.x), ys = moved.vertices.map((v) => v.y);
        const pick = await worldToPagePoint(page, xs[0], ys[0]);
        await page.mouse.click(pick.x, pick.y);
        await page.keyboard.press('Enter');
        await submitCli(page, '0,0');
        await submitCli(page, '3,0');
        await waitNoCommand();
        await openNest();
        await page.waitForFunction(() => /Apply 12 Part/i.test(document.querySelector('[data-testid="nest-apply-btn"]')?.textContent || ''), null, { timeout: 20000 });
        const ask = page.getByTestId('nest-prior-ask');
        await ask.waitFor({ state: 'visible', timeout: 5000 });
        assert(/already nested on 2 sheets in the drawing, and that nest was changed by hand/.test(await ask.innerText()), `ask: ${await ask.innerText()}`);
        await page.getByTestId('nest-prior-replace-btn').click();
        assert(/Apply replaces the earlier nest \(2 sheets\)\. Objects you drew yourself stay\./.test(await ask.innerText()), `after Replace: ${await ask.innerText()}`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 5000 });

        // Only the 3 mm box again (User Test r3 B2): Replace takes only its earlier copies; the 6 mm sheet stays.
        const thinIds = new Set((await plates()).filter((p) => p.cutListMeta.thickness === 3 && !p.nestCopy).map((p) => p.id));
        const thinPlates = (await getActiveDoc(page)).entities.filter((e) => thinIds.has(e.id));
        const bx = thinPlates.flatMap((e) => e.vertices.map((v) => v.x)), by = thinPlates.flatMap((e) => e.vertices.map((v) => v.y));
        const [x0, x1, y0, y1] = [Math.min(...bx) - 10, Math.max(...bx) + 10, Math.min(...by) - 10, Math.max(...by) + 10];
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, `${x0 - 40},${y0 - 40}`);
        await submitCli(page, `${x1 + 40},${y1 + 40}`);
        await waitNoCommand();
        const a = await worldToPagePoint(page, x0, y1), b = await worldToPagePoint(page, x1, y0);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
        await page.mouse.move(b.x, b.y, { steps: 4 });
        await page.mouse.up();
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === n, thinIds.size, { timeout: 4000 });
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        await page.waitForFunction(() => /Apply 6 Part/i.test(document.querySelector('[data-testid="nest-apply-btn"]')?.textContent || '')
          && !document.querySelector('[data-testid="nest-apply-btn"]').disabled, null, { timeout: 20000 });
        const askOnly = page.getByTestId('nest-prior-ask');
        await askOnly.waitFor({ state: 'visible', timeout: 5000 });
        assert(/also holds other parts\. Apply adds new sheets/.test(await askOnly.innerText()), `ask (3 mm only): ${await askOnly.innerText()}`);
        await page.getByTestId('nest-prior-replace-btn').click();
        const m = /Apply replaces only the earlier copies of these parts\. Earlier sheets removed: (\d+)\. Sheets with other parts that stay: (\d+)\. Objects you drew yourself stay\./.exec(await askOnly.innerText());
        assert(m && Number(m[2]) >= 1, `after Replace (3 mm only): ${await askOnly.innerText()}`);
        await page.getByTestId('nest-apply-btn').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 12000 });
        await waitRaf(page);
        assert((await copies()) === 12, `3 mm box again with Replace: 6 mm plates kept + 6 new 3 mm, got ${await copies()}`);
        const doneNote = page.getByText(`The earlier copies of these parts were replaced. Earlier sheets removed: ${m[1]}. Sheets with other parts that stay: ${m[2]}.`, { exact: false });
        await doneNote.first().waitFor({ state: 'visible', timeout: 5000 });
        const only3 = await download(() => page.getByTestId('file-notice-nest-sheets').click());
        const polys3 = dxfPolylines(only3.bytes.toString('utf8')).filter((p) => !/NEST_SHEET|NEST_LABELS/i.test(p.layer));
        assert(polys3.length === 12, `Sheets only after the 3 mm box again: 12 plates (each once), got ${polys3.length}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.filter((e) => e.type === 'polyline' && e.nestedOutput).length === 12, null, { timeout: 5000 });
        return 'Nesting the whole drawing again replaces the untouched 6 mm nest (said before and after Apply, with Undo): 12 plates in the drawing and in Sheets only; Ctrl+Z brings the earlier nest back, Ctrl+Y the new one; after moving a plate by hand the window asks and offers Replace; nesting only the 3 mm box with Replace takes only its earlier copies (the 6 mm sheet stays), 12 plates in Sheets only';
      });

      await recordStep('Box plus rectangle', 'Box Maker › CNC / CAM › Apply Kerf Offset › NC, DXF and SVG', 'One kerf per outline', async () => {
        await startBlankViaRibbon(page);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Box Maker$/i);
        await field(/^Width \(X\)/).fill('240');
        await field(/^Depth \(Y\)/).fill('160');
        await field(/^Height \(Z\)/).fill('100');
        await field(/^Material thickness/).fill('6');
        await field(/^Finger width/).fill('12');
        await field(/^Kerf/).fill('3');
        await dialog().locator('.modal-footer .btn-primary', { hasText: /Place on Canvas/i }).click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PLACEENTITIES');
        await submitCli(page, '0,0');
        await page.keyboard.press('Escape');
        await waitNoCommand();
        for (const t of ['RECTANG', '900,10', '1000,60']) await submitCli(page, t);
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^CNC \/ CAM$/i);
        const cam = name => page.getByTestId('cam-' + name);
        await cam('scope-all').check();
        await cam('bit').selectOption('em-3mm');
        assert(await cam('kerf-blocker').isVisible(), 'plain contour missing its path was allowed');
        await cam('apply-kerf').click();
        await cam('kerf-blocker').waitFor({ state: 'detached', timeout: 5000 });
        assert(/6 .*Box Maker/.test(await cam('included-kerf').innerText()), 'plate kerf not explained');
        await cam('sheet-thickness').fill('6');
        await page.locator('#cam-cut-depth').fill('7.5');
        await cam('confirm-tool-depth').check();
        if (await cam('check-travel').isVisible()) await cam('check-travel').check();
        const nc = (await download(() => cam('export-gcode').click())).bytes.toString('utf8');
        assert((nc.match(/; Path \d+ /g) ?? []).length === 7, 'expected seven paths');
        const z = [...nc.matchAll(/G1 Z(-?[0-9.]+).*Holding tab/g)].map(m => Number(m[1]));
        assert(z.length >= 14 && z.every(n => n === -4.5), 'holding tabs cut into stock');
        const dxf = (await download(() => cam('export-dxf').click())).bytes.toString('utf8');
        const sizes = dxfPolylines(dxf).map(p => Math.round(p.w) + 'x' + Math.round(p.h)).sort();
        assert(sizes.join() === '103x53,175x115,175x115,255x115,255x115,255x175,255x175', sizes.join());
        const svg = (await download(() => cam('export-svg').click())).bytes.toString('utf8');
        assert((svg.match(/<(path|polygon|polyline)\b/g) ?? []).length === 7, 'expected seven SVG contours');
        await cam('bit').selectOption('em-6mm');
        assert(/make the box again/.test(await cam('gcode-blocker').innerText()), 'mismatched kerf lacks guidance');
        assert(!await cam('reapply-kerf-for-bit').count(), 'reapply cannot resize a box');
        await cam('export-dxf').click();
        assert(/Export blocked/.test(await cam('status').innerText()), 'wrong cutter allowed for DXF');
        await cam('export-gcode').click();
        assert(/export blocked/i.test(await cam('status').innerText()), 'wrong cutter allowed for NC');
        return '7 paths, Z -4.5 on 6 mm stock, mismatched bit blocked';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
