// Suite 08 · 8.G[nesting_messy_file] — 2D Nesting on a messy workshop file (AGENTS.md §7: no dead end, visible result).
// Synthetic DXF drawings from test-lab/fixtures/messy-nesting-dxf.mjs (no customer files), opened through File › Open:
//   1. A plate of loose lines (bottom edge overlapping 40 mm, top edge drawn twice), a doubled hole and slot arc and a
//      title block on CARTOUCHE. The window counts the duplicates, shows the outline that does not close with its
//      numbers and the 6 loose discs inside it, and leaves the title block out with a 1-click "Nest it as a part".
//      One click removes the duplicates: the plate becomes one part with 5 holes (on layer HULLER, cut without a
//      question), and one Ctrl+Z restores the file.
//      "Show on Drawing" closes the window, selects the outline and logs why.
//   2. Three plates inside a frame block: the frame is left out; two outlines with 0.30 / 0.35 mm gaps are closed
//      for nesting in one click, then all three plates are parts with their holes. A 2 mm gap is too wide: after
//      Show on Drawing and JOIN it is one open polyline, and the window still explains it and its loose discs.
//   3. JOIN gives a closed 640 mm outline. Clicking "Closed" twice opens it and asks how to close the 120 mm gap.
//      Closing with a segment restores the original rectangle, including after saving and reopening it.

import { readFile } from 'node:fs/promises';
import { joinOverlapLines, messyBracketDrawing, platesInFrameDrawing } from '../../fixtures/messy-nesting-dxf.mjs';

function checkOutline(assert, doc, closed, stage) {
  const [pl] = doc.entities;
  assert(doc.settings.units === 'mm' && doc.entities.length === 1 && pl.type === 'polyline', `${stage}: expected one polyline in mm`);
  assert(pl.layer === 'KONTUR' && pl.closed === closed, `${stage}: layer=${pl.layer}, closed=${pl.closed}`);
  const corners = [[0, 0], [200, 0], [200, 120], [0, 120]];
  assert(pl.vertices.length === corners.length && pl.vertices.every(({ x, y, bulge = 0 }, i) =>
    x === corners[i][0] && y === corners[i][1] && bulge === 0), `${stage}: expected the four original corners and straight edges`);
  let length = 0;
  for (let i = closed ? 0 : 1; i < pl.vertices.length; i++) {
    const a = pl.vertices.at(i - 1);
    const b = pl.vertices[i];
    length += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const expected = closed ? 640 : 520;
  assert(Math.abs(length - expected) < 0.01, `${stage}: expected ${expected} mm, got ${length} mm`);
}

export default {
  id: 'nesting_messy_file',
  title: '2D Nesting on a messy file: duplicates, outlines that do not close, title block and frame, gaps, JOIN overlap, Properties Closed label',
  commands: ['NEST', 'JOIN'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const lastLogs = async () => (await summary()).lastLogs.join('\n');
    const panel = page.getByTestId('nest-prep-panel');
    const openFile = async (name, dxf) => {
      await page.setInputFiles('[data-testid="file-open-input"]', { name, mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
      await page.locator(`.doc-tab.active[title^="${name}"]`).waitFor({ timeout: 15000 });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0, null, { timeout: 15000 });
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const openNesting = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
      await waitRaf(page);
    };
    const closeNesting = async () => {
      await page.keyboard.press('Escape');
      const discard = page.getByTestId('nest-discard-close-btn');
      await page.waitForTimeout(150);
      if (await discard.isVisible().catch(() => false)) await discard.click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 10000 });
      await waitRaf(page);
    };
    /** Each part row: size, hole count, tags and whether it is on. */
    const partRows = () =>
      page.locator('[data-testid="nest-part-row"]').evaluateAll((rows) =>
        rows.map((r) => {
          const size = (r.querySelector('.nest-part-sub span')?.textContent ?? '').match(/([\d.]+)\s*×\s*([\d.]+)/);
          const holeEl = r.querySelector('.nest-tag[data-holes]');
          const holeTag = [...r.querySelectorAll('.nest-tag')].map((t) => t.textContent ?? '').find((t) => /^\d+\s*(?:h|holes?)$/i.test(t));
          const holes = holeEl ? Number(holeEl.getAttribute('data-holes')) : holeTag ? Number(holeTag.match(/^\d+/)?.[0] ?? 0) : 0;
          return {
            w: size ? Math.round(Number(size[1])) : NaN,
            h: size ? Math.round(Number(size[2])) : NaN,
            holes,
            on: !!r.querySelector('.col-check input')?.checked,
            suspect: !!r.querySelector('[data-testid="nest-part-suspect-tag"]'),
            inOpen: !!r.querySelector('[data-testid="nest-part-in-open-tag"]'),
          };
        }),
      );
    const fmtRows = (rows) => rows.map((r) => `${r.w}x${r.h}/${r.holes}h${r.on ? '' : ' off'}${r.suspect ? ' ?' : ''}${r.inOpen ? ' in-open' : ''}`).join(', ');
    const findRow = (rows, w, h, holes) => rows.find((r) => r.w === w && r.h === h && (holes === undefined || r.holes === holes));
    const noDeadEnd = async (label) => {
      const info = await inspectOpenModalForDeadEnd(page);
      assert(info?.open && !info.isDeadEnd, `${label}: the nesting window is a dead end: ${JSON.stringify(info).slice(0, 300)}`);
    };

    try {
      const bracket = messyBracketDrawing();
      let entitiesBefore = 0;

      await recordStep('Messy file: what is wrong', 'File › Open › Ribbon › Output › 2D Nesting', 'Duplicates, open outline, discs, title block left out', async () => {
        await openFile('Beslag-rodet.dxf', bracket.dxf);
        entitiesBefore = (await summary()).entityCount;
        await openNesting();
        await panel.waitFor({ state: 'visible', timeout: 10000 });
        const dup = await page.getByTestId('nest-prep-duplicates').innerText();
        assert(/2 lines/.test(dup) && /1 arc/.test(dup) && /1 circle/.test(dup), `duplicate count: ${dup}`);
        const open = page.getByTestId('nest-prep-open');
        assert((await open.count()) === 1, `one outline does not close, got ${await open.count()}`);
        assert((await open.getAttribute('data-objects')) === '6', `the outline has 6 objects, got ${await open.getAttribute('data-objects')}`);
        const openText = await open.innerText();
        assert(/200 × 120/.test(openText), `outline size: ${openText}`);
        assert(/overlap by 40/.test(openText), `overlap with a number: ${openText}`);
        assert(/6 loose discs/.test(openText), `discs inside the open outline: ${openText}`);
        const suspect = page.getByTestId('nest-prep-suspect');
        assert((await suspect.count()) === 1, `one title block, got ${await suspect.count()}`);
        assert((await suspect.getAttribute('data-kind')) === 'title-block' && (await suspect.getAttribute('data-state')) === 'left-out',
          `title block state: ${await suspect.getAttribute('data-kind')} ${await suspect.getAttribute('data-state')}`);
        assert(/CARTOUCHE/.test(await suspect.innerText()), `the reason names the layer: ${await suspect.innerText()}`);
        const rows = await partRows();
        assert(!findRow(rows, 200, 60), `the title block is not a part: ${fmtRows(rows)}`);
        assert(rows.filter((r) => r.inOpen).length === 6, `6 discs are tagged "in open outline": ${fmtRows(rows)}`);
        const chip = page.getByTestId('nest-prep-chip');
        assert(await chip.isVisible(), 'a warning next to Export says duplicates would be cut twice');
        await noDeadEnd('messy file');
        return `${dup.split('.')[0]}; outline 6 objects 200 × 120 overlap 40 mm with 6 discs; CARTOUCHE left out`;
      });

      await recordStep('Title block: let the user choose', 'Nest it as a part › Leave it out', 'Never removed silently', async () => {
        const toggle = page.getByTestId('nest-prep-suspect-toggle');
        await toggle.click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-prep-suspect"]')?.getAttribute('data-state') === 'included', null, { timeout: 8000 });
        let rows = await partRows();
        const tb = findRow(rows, 200, 60);
        assert(tb && tb.on && tb.suspect, `included on request, tagged: ${fmtRows(rows)}`);
        await toggle.click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-prep-suspect"]')?.getAttribute('data-state') === 'left-out', null, { timeout: 8000 });
        rows = await partRows();
        assert(!findRow(rows, 200, 60), `left out again: ${fmtRows(rows)}`);
        return 'title block in and out again in one click each';
      });

      await recordStep('Remove duplicates', 'Remove duplicates (one click)', 'Plate with 5 holes, one undo step', async () => {
        const undo0 = (await summary()).undoDepth;
        await page.getByTestId('nest-prep-remove-duplicates').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-prep-duplicates"]'), null, { timeout: 15000 });
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-prep-open"]'), null, { timeout: 15000 });
        const s = await summary();
        assert(s.undoDepth === undo0 + 1, `one undo step, got ${s.undoDepth - undo0}`);
        assert(s.entityCount === entitiesBefore - bracket.expect.afterRemove.removedObjects, `removed ${entitiesBefore - s.entityCount} objects`);
        // The holes are drawn on their own layer HULLER: the name says hole, so they are cut without a question
        // (nesting-bukkelinjer-03).
        assert((await page.locator('[data-testid="nest-layer-q"]').count()) === 0, 'no layer question for HULLER');
        const rows = await partRows();
        const plate = findRow(rows, 200, 120, 5);
        const slot = findRow(rows, 80, 30, 0);
        assert(plate?.on && slot?.on, `plate 200 × 120 with 5 holes and the slot are parts: ${fmtRows(rows)}`);
        assert(!rows.some((r) => r.inOpen) && !findRow(rows, 10, 10) && !findRow(rows, 30, 30), `no loose discs left: ${fmtRows(rows)}`);
        assert(!(await page.getByTestId('nest-prep-chip').isVisible().catch(() => false)), 'the duplicate warning is gone');
        // The repair outcome writes history in a separate render after the geometry changes.
        const removed = 'NEST: Removed duplicates: 2 lines, 1 arc, 1 circle (Ctrl+Z undoes).';
        try {
          await page.waitForFunction(
            (line) => window.__DESK2D_TEST__.getStateSummary().lastLogs.includes(line),
            removed, { timeout: 5000 },
          );
        } catch (error) {
          if (error.name !== 'TimeoutError') throw error;
          throw new Error(`History missing after 5s: ${removed}\nLast 10 lines:\n${await lastLogs()}`);
        }
        await noDeadEnd('after Remove duplicates');
        await closeNesting();
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, entitiesBefore, { timeout: 8000 });
        return `${fmtRows(rows)}; Ctrl+Z restored all ${entitiesBefore} objects`;
      });

      await recordStep('Show on Drawing', '2D Nesting › Show on Drawing', 'Window closes, outline selected', async () => {
        await openNesting();
        // A custom sheet must survive the round trip (User Test R1: it fell back to the preset).
        for (const [id, v] of [['nest-sheet-w', '500'], ['nest-sheet-h', '400']]) {
          await page.getByTestId(id).fill(v);
          await page.getByTestId(id).press('Tab');
        }
        await page.getByTestId('nest-prep-show').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 10000 });
        const s = await summary();
        assert(s.selectionIds.length === 6, `the 6 objects of the outline are selected, got ${s.selectionIds.length}`);
        assert(/does not close/.test(await lastLogs()), 'the command line says why');
        await openNesting();
        assert(await page.getByTestId('nest-prep-open').isVisible(), 'reopened: the outline is still explained');
        const kept = [await page.getByTestId('nest-sheet-w').inputValue(), await page.getByTestId('nest-sheet-h').inputValue()];
        assert(kept[0] === '500' && kept[1] === '400', `reopened: the sheet is kept, got ${kept.join(' × ')}`);
        await closeNesting();
        return '6 objects selected and zoomed; reopening explains it again and keeps the 500 × 400 sheet';
      });

      await recordStep('Frame and gaps', 'File › Open › 2D Nesting › Close gaps up to … mm', 'Frame left out, 3 plates with holes', async () => {
        const frame = platesInFrameDrawing();
        await openFile('Plader-ramme.dxf', frame.dxf);
        await openNesting();
        const suspect = page.locator('[data-testid="nest-prep-suspect"][data-kind="frame"]');
        await suspect.waitFor({ state: 'visible', timeout: 10000 });
        assert((await suspect.getAttribute('data-state')) === 'left-out', 'the frame block is left out');
        assert(/A3-RAMME/.test(await suspect.innerText()), `names the block: ${await suspect.innerText()}`);
        let rows = await partRows();
        assert(!findRow(rows, 420, 297), `the frame is not a part: ${fmtRows(rows)}`);
        const open = page.getByTestId('nest-prep-open');
        assert((await open.count()) === 2, `two outlines do not close, got ${await open.count()}`);
        const whys = await page.getByTestId('nest-prep-why').allInnerTexts();
        assert(whys.some((t) => /0\.30* mm apart/.test(t)) && whys.some((t) => /0\.3[45]\d* mm apart/.test(t)), `gaps with numbers: ${whys.join(' | ')}`);
        // Two small gaps: one button at the top closes both (none hides below the fold at 1280 × 720).
        const all = page.getByTestId('nest-prep-bridge-all');
        assert(await all.isVisible(), 'one button closes all small gaps');
        assert(/0\.37 mm/.test(await all.innerText()), `the button names the largest tolerance: ${await all.innerText()}`);
        await all.click();
        await page.getByTestId('nest-prep-bridged').waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-prep-open"]'), null, { timeout: 15000 });
        rows = await partRows();
        const a = findRow(rows, 150, 100, 1);
        const b = findRow(rows, 150, 100, 2);
        const c = findRow(rows, 120, 80, 2);
        assert(a?.on && b?.on && c?.on, `A 1 hole, B 2 holes, C 2 holes: ${fmtRows(rows)}`);
        assert(!rows.some((r) => r.inOpen), `no loose discs: ${fmtRows(rows)}`);
        await noDeadEnd('frame file');
        await closeNesting();
        return fmtRows(rows);
      });

      await recordStep('A gap too wide, joined on the drawing', 'File › Open › 2D Nesting › Show on Drawing › Home › Join › 2D Nesting', 'Still warned, with its discs', async () => {
        await openFile('Plader-stort-hul.dxf', platesInFrameDrawing({ gapB: 2 }).dxf);
        await openNesting();
        const wide = page.locator('[data-testid="nest-prep-open"][data-objects="4"]');
        await wide.waitFor({ state: 'visible', timeout: 10000 });
        assert(/2 mm apart/.test(await wide.innerText()) && /Too wide to close here/.test(await wide.innerText()), `the wide gap is explained: ${await wide.innerText()}`);
        assert((await wide.getByTestId('nest-prep-bridge').count()) === 0, 'no bridge offered for a 2 mm gap');
        await wide.getByTestId('nest-prep-show').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 10000 });
        assert((await summary()).selectionIds.length === 4, 'the 4 lines are selected');
        await clickRibbonTab(page, 'Home');
        await page.locator('[data-ribbon-cmd="JOIN"]:visible').first().click();
        await page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 8000 }).catch(() => page.keyboard.press('Enter'));
        await waitRaf(page);
        await openNesting();
        const joined = page.locator('[data-testid="nest-prep-open"][data-objects="1"]');
        await joined.waitFor({ state: 'visible', timeout: 10000 });
        const text = await joined.innerText();
        assert(/150 × 100/.test(text) && /\(1 object\)/.test(text) && /not cut until it closes/.test(text) && /2 mm apart/.test(text) && /2 loose discs/.test(text), `the joined open polyline is still explained: ${text}`);
        await closeNesting();
        return text.split('\n')[0];
      });

      await recordStep('JOIN an outline with an overlap', 'Ctrl+A › Home › Join', 'One closed polyline, 640 mm', async () => {
        await openFile('Join-overlap.dxf', joinOverlapLines().dxf);
        const undo0 = (await summary()).undoDepth;
        await page.locator('canvas').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+A');
        await waitRaf(page);
        assert((await summary()).selectionIds.length === 5, 'the 5 lines are selected');
        await clickRibbonTab(page, 'Home');
        await page.locator('[data-ribbon-cmd="JOIN"]:visible').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 }).catch(async () => {
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 8000 });
        });
        const doc = await getActiveDoc(page);
        const pl = doc.entities[0];
        assert(pl.type === 'polyline' && pl.closed, `one closed polyline, got ${pl.type} closed=${pl.closed}`);
        let len = 0;
        const n = pl.vertices.length;
        for (let i = 0; i < n; i++) {
          const p = pl.vertices[i];
          const q = pl.vertices[(i + 1) % n];
          len += Math.hypot(q.x - p.x, q.y - p.y);
        }
        assert(Math.abs(len - 640) < 0.01, `no double path: perimeter ${len.toFixed(2)} mm`);
        assert((await summary()).undoDepth === undo0 + 1, 'JOIN is one undo step');
        return `closed polyline, ${n} vertices, ${len.toFixed(2)} mm`;
      });

      await recordStep('Properties: the word Closed', 'Select › Properties › click "Closed" twice › Close with a segment', 'Open at 520 mm until the 120 mm segment is confirmed', async () => {
        const doc = await getActiveDoc(page);
        checkOutline(assert, doc, true, 'JOIN');
        const id = doc.entities[0].id;
        if ((await summary()).selectionIds.join() !== id) {
          await page.keyboard.press('Control+A');
          await waitRaf(page);
        }
        const props = page.locator('aside[data-side-panel="props"]');
        if (!(await props.isVisible().catch(() => false))) await page.keyboard.press('Control+1');
        await props.waitFor({ state: 'visible', timeout: 5000 });
        const label = props.locator('label', { hasText: /^Closed$/ }).first();
        const box = props.getByRole('checkbox', { name: 'Closed', exact: true });
        const gap = props.getByTestId('props-close-gap');
        const length = props.locator('.prop-kv').filter({ has: page.getByText('Length', { exact: true }) }).locator('strong');
        assert(await box.isChecked(), 'the joined polyline shows Closed');
        await label.click();
        await waitRaf(page);
        assert(!(await box.isChecked()), 'a click on the word clears the box');
        checkOutline(assert, await getActiveDoc(page), false, 'first click');
        assert(!(await gap.isVisible()), 'opening the outline must not ask how to close it');
        await label.click();
        await waitRaf(page);
        const status = gap.getByRole('status');
        assert(await status.isVisible() && (await status.innerText()) === 'Gap 120 mm', 'second click must show Gap 120 mm');
        assert(!(await box.isChecked()), 'Closed must stay unchecked until a segment is chosen');
        checkOutline(assert, await getActiveDoc(page), false, 'pending choice');
        assert(await length.isVisible() && Number(await length.innerText()) === 520, 'Properties must still show 520 mm');
        await gap.getByRole('button', { name: 'Close with a segment', exact: true }).click();
        await waitRaf(page);
        assert(!(await gap.isVisible()) && await box.isChecked(), 'confirming the segment must dismiss the choice and check Closed');
        checkOutline(assert, await getActiveDoc(page), true, 'segment');
        assert(await length.isVisible() && Number(await length.innerText()) === 640, 'Properties must show 640 mm after closing');
        return 'Open at 520 mm, Gap 120 mm, closed with a segment at 640 mm';
      });

      await recordStep('Reopen the closed outline', 'Output › Save .f2d › Open', 'One closed 640 mm KONTUR rectangle with the same four corners', async () => {
        await clickRibbonTab(page, 'Output');
        const [file] = await Promise.all([
          page.waitForEvent('download', { timeout: 10000 }),
          page.locator('.cad-ribbon-strip').getByRole('button', { name: 'Save .f2d', exact: true }).click(),
        ]);
        const buffer = await readFile(await file.path());
        checkOutline(assert, JSON.parse(buffer.toString('utf8')).document, true, 'saved F2D');
        await page.getByTestId('file-open-input').setInputFiles({ name: 'closed-outline.f2d', mimeType: 'application/json', buffer });
        await page.locator('.doc-tab.active[title^="closed-outline.f2d"]').waitFor({ timeout: 15000 });
        await waitRaf(page);
        checkOutline(assert, await getActiveDoc(page), true, 'reopened F2D');
        return 'Reopened one closed KONTUR polyline, four corners, 640 mm';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
