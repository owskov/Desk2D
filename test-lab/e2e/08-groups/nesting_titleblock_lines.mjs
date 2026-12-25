// Suite 08 · 8.G[nesting_titleblock_lines] — 2D Nesting "Check before cutting" (AGENTS.md §7: no dead end, visible
// result). Synthetic DXF drawings from test-lab/fixtures/nest-titleblock-lines-dxf.mjs (no customer files), opened
// through File › Open:
//   1. A title block drawn as 4 lines in block TITLEBLOCK next to a 100 × 60 plate: it is left out with its name and
//      "Nest it as a part" brings it back in one click (before the fix it was nested as a plain contour).
//   2. A line on top of the plate's bottom edge: "Drawn twice: 1 line"; one click on Remove duplicates removes it in
//      one undo step and the plate stays one closed part (before the fix nothing was reported).
//   3. A loose circle on layer BEND outside the plate: left out as a bend or marking layer, no disc to cut.

import { bendLayerLoops, plateWith, titleBlockOfLines } from '../../fixtures/nest-titleblock-lines-dxf.mjs';

export default {
  id: 'nesting_titleblock_lines',
  title: '2D Nesting check: title block of a block\'s lines, line on a polyline edge, loop on a bend layer',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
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
    const partRows = () =>
      page.locator('[data-testid="nest-part-row"]').evaluateAll((rows) =>
        rows.map((r) => {
          const size = (r.querySelector('.nest-part-sub span')?.textContent ?? '').match(/([\d.]+)\s*×\s*([\d.]+)/);
          return {
            w: size ? Math.round(Number(size[1])) : NaN,
            h: size ? Math.round(Number(size[2])) : NaN,
            on: !!r.querySelector('.col-check input')?.checked,
            tag: r.querySelector('[data-testid="nest-part-suspect-tag"]')?.textContent ?? '',
          };
        }),
      );
    const fmtRows = (rows) => rows.map((r) => `${r.w}x${r.h}${r.on ? '' : ' off'}${r.tag ? ` [${r.tag}]` : ''}`).join(', ');
    const noDeadEnd = async (label) => {
      const info = await inspectOpenModalForDeadEnd(page);
      assert(info?.open && !info.isDeadEnd, `${label}: the nesting window is a dead end: ${JSON.stringify(info).slice(0, 300)}`);
    };
    const suspectState = () => page.getByTestId('nest-prep-suspect').getAttribute('data-state');

    try {
      await recordStep('Title block of a block\'s lines', 'File › Open › Output › 2D Nesting', 'Left out with its name, 1 click to nest it', async () => {
        await openFile('Titleblock-lines.dxf', titleBlockOfLines());
        await openNesting();
        await panel.waitFor({ state: 'visible', timeout: 10000 });
        const suspect = page.getByTestId('nest-prep-suspect');
        assert((await suspect.count()) === 1, `one title block, got ${await suspect.count()}`);
        const text = await suspect.innerText();
        assert((await suspectState()) === 'left-out' && /TITLEBLOCK/.test(text) && /180 × 40/.test(text), `title block left out with its name: ${text}`);
        let rows = await partRows();
        assert(rows.length === 1 && rows[0].w === 100 && rows[0].h === 60, `only the plate is a part: ${fmtRows(rows)}`);
        await noDeadEnd('title block');
        await page.getByTestId('nest-prep-suspect-toggle').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-prep-suspect"]')?.getAttribute('data-state') === 'included', null, { timeout: 8000 });
        rows = await partRows();
        assert(rows.some((r) => r.w === 180 && r.h === 40 && r.on && r.tag), `nested on request and tagged: ${fmtRows(rows)}`);
        await page.getByTestId('nest-prep-suspect-toggle').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="nest-prep-suspect"]')?.getAttribute('data-state') === 'left-out', null, { timeout: 8000 });
        await closeNesting();
        return `${text.split('.')[0]}; parts ${fmtRows(rows)} when included`;
      });

      await recordStep('Line on a polyline edge', 'File › Open › 2D Nesting › Remove duplicates', 'Counted, removed in one undo step, plate stays closed', async () => {
        await openFile('Plate-line-on-edge.dxf', plateWith([{ t: 'LINE', layer: 'KONTUR', a: [100, 0], b: [0, 0] }]));
        const before = (await summary()).entityCount;
        await openNesting();
        const dup = page.getByTestId('nest-prep-duplicates');
        await dup.waitFor({ state: 'visible', timeout: 10000 });
        const text = await dup.innerText();
        assert(/1 line/.test(text), `the line on the edge is counted: ${text}`);
        await noDeadEnd('line on edge');
        const undo0 = (await summary()).undoDepth;
        await page.getByTestId('nest-prep-remove-duplicates').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-prep-duplicates"]'), null, { timeout: 15000 });
        const s = await summary();
        assert(s.undoDepth === undo0 + 1 && s.entityCount === before - 1, `one object removed in one undo step: ${before} → ${s.entityCount}, undo +${s.undoDepth - undo0}`);
        const rows = await partRows();
        assert(rows.length === 1 && rows[0].w === 100 && rows[0].h === 60 && rows[0].on, `the plate is still one closed part: ${fmtRows(rows)}`);
        assert((await page.getByTestId('nest-prep-open').count()) === 0, 'no outline opened');
        await closeNesting();
        await page.keyboard.press('Control+z');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, before, { timeout: 8000 });
        return `${text.split('.')[0]}; removed, plate ${fmtRows(rows)}; Ctrl+Z restored ${before} objects`;
      });

      await recordStep('Loop on a bend layer', 'File › Open › 2D Nesting', 'Left out as a bend or marking layer, no disc', async () => {
        await openFile('Bend-loops.dxf', bendLayerLoops());
        await openNesting();
        await panel.waitFor({ state: 'visible', timeout: 10000 });
        const suspects = page.getByTestId('nest-prep-suspect');
        assert((await suspects.count()) === 2, `circle on BEND and rectangle on FOLD, got ${await suspects.count()}`);
        const kinds = await suspects.evaluateAll((els) => els.map((e) => `${e.getAttribute('data-kind')}/${e.getAttribute('data-state')}`));
        assert(kinds.every((k) => k === 'marking/left-out'), `both left out as markings: ${kinds}`);
        const text = await suspects.first().innerText();
        assert(/bend or marking layer/.test(text) && /BEND|FOLD/.test(text), `the reason names the layer: ${text}`);
        const rows = await partRows();
        assert(rows.length === 1 && rows[0].w === 200 && rows[0].h === 100, `only the plate is a part, no disc: ${fmtRows(rows)}`);
        await noDeadEnd('bend layer');
        await closeNesting();
        return `${kinds.join(', ')}; parts ${fmtRows(rows)}`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
