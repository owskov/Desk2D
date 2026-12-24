import fs from 'node:fs';
import path from 'node:path';

// FILLET instruction place (bank-f-041). Framed tightly, the top edge of a plate lies under the
// instruction at the top of the drawing. Once that edge is picked, the instruction must not cover it.
// Set FILLET_PLACE_SHOTS to a scratch folder to keep the screenshots.
export default {
  id: 'fillet_prompt_place',
  title: 'The FILLET instruction never covers the picked line; radius, pairs, Esc and Undo unchanged',
  commands: ['FILLET'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTool, waitRaf } = ctx;
    const shots = process.env.FILLET_PLACE_SHOTS;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    // FILLET_PLACE_SIZES=1920x1080 runs one size only (for the before/after evidence).
    const sizes = (process.env.FILLET_PLACE_SIZES || '1280x800,1920x1080').split(',')
      .map((size) => size.split('x').map(Number)).map(([width, height]) => ({ width, height }));
    for (const viewport of sizes) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const shot = async (name) => {
        if (shots) await page.screenshot({ path: path.join(shots, `${viewport.width}-${name}.png`) });
      };
      const click = async (x, y) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x - 30, pos.y + 30);
        await waitRaf(page);
        await page.mouse.move(pos.x, pos.y, { steps: 4 });
        await waitRaf(page);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
      };
      // Move the pointer away from the instruction, as a user does when aiming for the second line.
      const park = async () => {
        const pos = await worldToPagePoint(page, 75, 50);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
      };
      const prompt = page.locator('.drafting-prompt');
      // Does the visible instruction cover the given world segment? Samples the segment in page pixels.
      const covers = async (a, b) => {
        const box = await prompt.boundingBox();
        if (!box) return false;
        for (let i = 0; i <= 40; i++) {
          const t = i / 40;
          const p = await worldToPagePoint(page, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
          if (p.x >= box.x - 1 && p.x <= box.x + box.width + 1 && p.y >= box.y - 1 && p.y <= box.y + box.height + 1) return true;
        }
        return false;
      };
      // Visible marking: overlay-canvas ink (alpha) around a world point, read from the actual pixels.
      const ink = async (wx, wy) => {
        const pos = await worldToPagePoint(page, wx, wy);
        return page.evaluate(([x, y]) => {
          const canvas = document.querySelector('[data-testid="cad-overlay-canvas"]');
          const r = canvas.getBoundingClientRect();
          const sx = canvas.width / r.width, sy = canvas.height / r.height;
          const data = canvas.getContext('2d').getImageData(Math.round((x - r.left) * sx) - 2, Math.round((y - r.top) * sy) - 2, 5, 5).data;
          let max = 0;
          for (let i = 3; i < data.length; i += 4) max = Math.max(max, data[i]);
          return max;
        }, [pos.x, pos.y]);
      };
      try {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '150,0', '150,100', '0,100', 'C']) await ctx.submitCli(page, input);
        await page.keyboard.press('Escape');
        // A tight zoom window, as when the user frames the plate to pick precisely: the top edge
        // ends up a few pixels below the top of the drawing, where the instruction sits.
        for (const input of ['ZOOM', 'W', '-2,-2', '152,98']) await ctx.submitCli(page, input);
        await waitRaf(page);
        const original = (await getActiveDoc(page)).entities;
        assert(original.length === 4 && original.every((e) => e.type === 'line'), 'Expected a 150×100 plate of four lines');
        const depth = (await state()).undoDepth;
        const topEdge = [{ x: 0, y: 100 }, { x: 150, y: 100 }];
        const second = async () => /second line/i.test((await state()).activeCommand?.prompt ?? '');

        await ctx.recordStep('FILLET instruction place', 'Home > Fillet, pick the top edge under the instruction', String(viewport.width), async () => {
          await clickRibbonTool(page, /^Fillet$/i);
          assert((await state()).activeCommand?.name === 'FILLET', 'Fillet button did not start FILLET');
          assert(!(await page.locator('.modal-card').count()), 'FILLET opened a modal');
          await park();
          await shot('1-start');
          assert(await covers(...topEdge), 'Fixture: the top edge must start under the instruction');
          await click(75, 100);
          assert(await second(), 'The top edge was not picked through the instruction');
          await park();
          await shot('2-top-edge-picked');
          assert(!(await covers(...topEdge)), 'The instruction covers the picked top edge');
          assert(await ink(30, 100) > 0 && await ink(0, 30) === 0, 'The picked top edge is not marked (or the unpicked left edge is)');
          assert(/second line/i.test(await prompt.innerText()), 'Missing second-line instruction');
          return 'the top place covered the top edge; after the pick the instruction leaves it visible';
        });

        await ctx.recordStep('FILLET instruction place', 'Pick the left edge with the mouse', String(viewport.width), async () => {
          await click(0, 50);
          const doc = await getActiveDoc(page);
          const arcs = doc.entities.filter((e) => e.type === 'arc');
          assert(arcs.length === 1 && Math.abs(arcs[0].radius - doc.settings.filletRadius) < 1e-9, 'Expected one fillet arc at the current radius');
          const s = await state();
          assert(s.activeCommand?.name === 'FILLET' && !(await second()), 'FILLET should wait for the next pair');
          assert(s.undoDepth === depth + 1, 'Expected one undo step');
          await park();
          await shot('3-first-corner');
          assert(await page.getByTestId('canvas-banner-stack').getAttribute('data-fillet-slot') === null, 'The instruction did not return to its top place');
          assert(await ink(75, 100) === 0, 'The marking stayed after the pair was done');
          return `arc R${arcs[0].radius}; instruction back at the top for the next pair`;
        });

        await ctx.recordStep('FILLET instruction place', 'Radius chip, then the bottom-right pair', String(viewport.width), async () => {
          await page.locator('.cli-opt-chip', { hasText: /^Radius$/i }).click();
          await waitRaf(page);
          await page.keyboard.type('12');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await click(75, 0);
          assert(await second(), 'The bottom edge was not picked');
          await park();
          assert(!(await covers({ x: 0, y: 0 }, { x: 150, y: 0 })), 'The instruction covers the picked bottom edge');
          await click(150, 50);
          const arcs = (await getActiveDoc(page)).entities.filter((e) => e.type === 'arc');
          assert(arcs.length === 2 && arcs.some((a) => Math.abs(a.radius - 12) < 1e-9), 'Expected a second fillet at R12');
          assert((await state()).undoDepth === depth + 2, 'Expected two undo steps');
          return 'R12 fillet on the second pair, instruction clear of the bottom edge';
        });

        await ctx.recordStep('FILLET instruction place', 'Esc after one pick, Esc again, then Undo twice', String(viewport.width), async () => {
          await click(110, 100);
          assert(await second(), 'The top edge was not picked again');
          await park();
          // bank-f-049: the first Esc clears only the pick, the second leaves FILLET.
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await state()).activeCommand?.name === 'FILLET' && !(await second()), 'The first Esc should clear only the pick');
          assert(await ink(110, 100) === 0, 'The marking stayed after the pick was cleared');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert(!(await state()).activeCommand, 'The second Esc did not end FILLET');
          assert(!(await page.getByTestId('canvas-banner-stack').getAttribute('data-fillet-slot')), 'Stale instruction place after Esc');
          await page.keyboard.press('Control+z');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(original), 'Undo did not restore the plate');
          return 'Esc clears the half pick, Esc again ends FILLET; two Undo steps restore the plate';
        });
        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
