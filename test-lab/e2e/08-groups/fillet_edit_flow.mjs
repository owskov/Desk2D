import fs from 'node:fs';
import path from 'node:path';

// FILLET and editing flow (bank-f-049). Mouse-first, from the Ribbon, at a small and a large window:
//  1. two edges of a rectangle round (FILLET) or bevel (CHAMFER) the corner between them;
//  2. the Polyline option rounds a whole polyline and FILLET keeps waiting for the next one;
//  3. a refusal is shown on the canvas instruction, not only in the history line;
//  4. opening and closing the Layers panel leaves the drawing where it was;
//  5. the first Esc after one pick only clears that pick; the second Esc leaves FILLET;
//  6. before any click the instruction moves off a constraint badge that sits under it.
// Every point runs on its own page, so a failing point never hides the others (see FILLET_FLOW_SHOTS).
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

export default {
  id: 'fillet_edit_flow',
  title: 'FILLET/CHAMFER on rectangle edges, Polyline keeps the tool, refusals on the canvas, Layers panel keeps the view, Esc steps back, badges stay visible',
  commands: ['FILLET', 'CHAMFER', 'RECTANG', 'LAYER'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTool, waitRaf, submitCli } = ctx;
    const shots = process.env.FILLET_FLOW_SHOTS;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    const sizes = (process.env.FILLET_FLOW_SIZES || '1280x800,1920x1080').split(',')
      .map((size) => size.split('x').map(Number)).map(([width, height]) => ({ width, height }));
    const failures = [];

    for (const viewport of sizes) {
      const point = async (label, fn, { enablePreview = false } = {}) => {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview });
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
        const park = async () => {
          const pos = await worldToPagePoint(page, 75, 50);
          await page.mouse.move(pos.x, pos.y);
          await waitRaf(page);
        };
        const rect = async () => {
          await ctx.startBlankViaRibbon(page);
          for (const input of ['RECTANG', '0,0', '150,100']) await submitCli(page, input);
          await page.keyboard.press('Escape');
          for (const input of ['ZOOM', 'W', '-40,-40', '190,140']) await submitCli(page, input);
          await waitRaf(page);
          const doc = await getActiveDoc(page);
          assert(doc.entities.length === 1 && doc.entities[0].type === 'polyline' && doc.entities[0].closed, 'Expected one closed 150×100 rectangle');
          return doc;
        };
        const helpers = { page, state, shot, click, park, rect };
        try {
          await ctx.recordStep('FILLET edit flow', label, String(viewport.width), () => fn(helpers));
          assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, `${label}: console/page errors`);
        } catch (err) {
          failures.push(`${viewport.width} · ${label}: ${String(err?.message || err).split('\n')[0]}`);
        } finally {
          await context.close();
        }
      };

      await point('1 FILLET and CHAMFER: two rectangle edges, then Undo', async ({ page, state, shot, click, park, rect }) => {
        const original = (await rect()).entities;
        const depth = (await state()).undoDepth;
        await clickRibbonTool(page, /^Fillet$/i);
        assert((await state()).activeCommand?.name === 'FILLET', 'Fillet button did not start FILLET');
        await click(75, 100);
        assert(/second edge/i.test((await state()).activeCommand?.prompt ?? ''), `Top edge not taken as a first pick: ${(await state()).activeCommand?.prompt}`);
        await park();
        await shot('1-fillet-first-edge');
        await click(0, 50);
        let pl = (await getActiveDoc(page)).entities[0];
        const radius = (await getActiveDoc(page)).settings.filletRadius;
        const arcs = pl.vertices.filter((v) => Math.abs(v.bulge ?? 0) > 1e-9);
        assert(pl.type === 'polyline' && pl.vertices.length === 5 && arcs.length === 1, `Expected one rounded corner on the rectangle: ${JSON.stringify(pl.vertices)}`);
        assert(pl.vertices.some((v) => near(v.x, 0) && near(v.y, 100 - radius)), 'The rounded corner is not the top-left one');
        const s = await state();
        assert(s.activeCommand?.name === 'FILLET' && /first line/i.test(s.activeCommand?.prompt ?? ''), 'FILLET should wait for the next corner');
        assert(s.undoDepth === depth + 1, 'Expected one undo step for the corner');
        await park();
        await shot('1-fillet-done');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickRibbonTool(page, /^Chamfer$/i);
        assert((await state()).activeCommand?.name === 'CHAMFER', 'Chamfer button did not start CHAMFER');
        await click(150, 50);
        await click(75, 0);
        pl = (await getActiveDoc(page)).entities[0];
        assert(pl.vertices.length === 6, `Expected the bottom-right corner bevelled: ${JSON.stringify(pl.vertices)}`);
        assert(!pl.vertices.some((v) => near(v.x, 150) && near(v.y, 0)), 'The bottom-right corner is still sharp');
        assert((await state()).undoDepth === depth + 2, 'Expected one undo step for the chamfer');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(original), 'Two Undo steps did not restore the rectangle');
        return `R${radius} top-left corner and a bevelled bottom-right corner from two edges each; Undo restores the rectangle`;
      });

      await point('2 FILLET Polyline option keeps the tool', async ({ page, state, shot, click, rect }) => {
        await rect();
        await clickRibbonTool(page, /^Fillet$/i);
        await page.locator('.cli-opt-chip', { hasText: /^Polyline$/i }).click();
        await waitRaf(page);
        await click(75, 0);
        const pl = (await getActiveDoc(page)).entities[0];
        assert(pl.vertices.filter((v) => Math.abs(v.bulge ?? 0) > 1e-9).length === 4, 'The Polyline option did not round all four corners');
        const s = await state();
        await shot('2-polyline-done');
        assert(s.activeCommand?.name === 'FILLET', 'FILLET ended after one polyline');
        assert(/first line/i.test(s.activeCommand?.prompt ?? ''), `FILLET does not ask for the next pick: ${s.activeCommand?.prompt}`);
        return 'four corners rounded; FILLET waits for the next pick';
      });

      await point('3 Refusal shown on the canvas instruction', async ({ page, state, shot, click, park, rect }) => {
        await rect();
        await clickRibbonTool(page, /^Fillet$/i);
        await page.locator('.cli-opt-chip', { hasText: /^Radius$/i }).click();
        await waitRaf(page);
        await page.keyboard.type('120');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await click(75, 100);
        await click(0, 50);
        await park();
        const notice = page.getByTestId('command-notice');
        assert(await notice.count() === 1, 'No refusal on the canvas instruction');
        const text = await notice.innerText();
        assert(/too large/i.test(text) && /120/.test(text), `Unexpected refusal text: ${text}`);
        const box = await notice.boundingBox();
        assert(box && box.width > 20 && box.y >= 0 && box.y + box.height <= viewport.height, 'The refusal is not visible in the window');
        await shot('3-refusal');
        assert((await getActiveDoc(page)).entities[0].vertices.length === 4, 'A refused fillet changed the rectangle');
        await click(75, 100);
        assert(await notice.count() === 0, 'The refusal stayed after the next pick');
        assert((await state()).activeCommand?.name === 'FILLET', 'FILLET ended after the refusal');
        return `"${text}" on the canvas; gone after the next pick`;
      });

      await point('4 Layers panel open and close keeps the drawing in place', async ({ page, shot, rect }) => {
        await rect();
        const toggle = page.locator('.cad-ribbon-strip [data-dock-toggle="layers"]').first();
        const where = async () => worldToPagePoint(page, 150, 100);
        const panelOpen = () => page.locator('.layer-manager, [data-testid="layer-manager"]').count();
        const moves = [];
        for (let i = 0; i < 2; i++) {
          const before = await where();
          const wasOpen = await panelOpen();
          await toggle.click();
          await page.waitForTimeout(400);
          await waitRaf(page);
          const after = await where();
          moves.push({ opened: !wasOpen, dx: after.x - before.x, dy: after.y - before.y });
          await shot(`4-layers-${wasOpen ? 'closed' : 'opened'}`);
        }
        for (const m of moves) {
          assert(Math.abs(m.dx) <= 1 && Math.abs(m.dy) <= 1, `The drawing moved ${m.dx.toFixed(1)},${m.dy.toFixed(1)} px when the Layers panel was ${m.opened ? 'opened' : 'closed'}`);
        }
        return `moves ${moves.map((m) => `${m.opened ? 'open' : 'close'} ${m.dx.toFixed(1)},${m.dy.toFixed(1)}`).join('; ')} px`;
      });

      await point('5 First Esc clears the pick, second Esc leaves FILLET', async ({ page, state, shot, click, park }) => {
        // Separate lines, so the step proves Esc itself (a rectangle edge was not pickable before bank-f-049).
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '150,0', '150,100', '0,100', 'C']) await submitCli(page, input);
        await page.keyboard.press('Escape');
        for (const input of ['ZOOM', 'W', '-40,-40', '190,140']) await submitCli(page, input);
        await waitRaf(page);
        const original = JSON.stringify((await getActiveDoc(page)).entities);
        await clickRibbonTool(page, /^Fillet$/i);
        await click(75, 100);
        assert(/second line/i.test((await state()).activeCommand?.prompt ?? ''), 'The top edge was not picked');
        await park();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        let s = await state();
        assert(s.activeCommand?.name === 'FILLET', 'The first Esc ended FILLET');
        assert(!s.activeCommand?.entityIds?.length && /first line/i.test(s.activeCommand?.prompt ?? ''), 'The first Esc did not clear the pick');
        assert(/Esc again/i.test(await page.getByTestId('command-notice').innerText()), 'No hint that a second Esc leaves FILLET');
        await shot('5-first-esc');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        s = await state();
        assert(!s.activeCommand, 'The second Esc did not end FILLET');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === original, 'Esc changed the drawing');
        await clickRibbonTool(page, /^Fillet$/i);
        await click(75, 100);
        assert(/second line/i.test((await state()).activeCommand?.prompt ?? ''), 'Missing first pick before closing');
        const close = page.locator('.cmd-cancel-x:visible');
        const box = await close.boundingBox();
        const canvas = await page.getByTestId('cad-viewport').boundingBox();
        assert(box && canvas && box.y >= canvas.y + canvas.height, 'FILLET close button overlaps the drawing');
        await close.click();
        await waitRaf(page);
        assert(!(await state()).activeCommand, 'Close should end FILLET even with a pending pick');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === original, 'Closing FILLET changed the drawing');
        return 'Esc clears the pick then exits; Close exits in one click with no change to the drawing';
      });

      await point('6 Instruction leaves a constraint badge visible before any click', async ({ page, state, shot }) => {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '150,0', '150,100', '0,100', 'C']) await submitCli(page, input);
        await page.keyboard.press('Escape');
        await submitCli(page, 'GCHORIZONTAL');
        const pos = await worldToPagePoint(page, 75, 100);
        await page.mouse.click(pos.x, pos.y);
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        assert(((await getActiveDoc(page)).constraints ?? []).length >= 1, 'Fixture: no constraint on the top edge');
        // Frame the plate so its top edge and the badge lie just under the instruction at the top of the drawing.
        for (const input of ['ZOOM', 'W', '-2,-2', '152,98']) await submitCli(page, input);
        await waitRaf(page);
        await clickRibbonTool(page, /^Fillet$/i);
        await page.mouse.move(viewport.width / 2, viewport.height / 2);
        await waitRaf(page);
        await page.waitForTimeout(200);
        assert((await state()).activeCommand?.name === 'FILLET', 'Fillet button did not start FILLET');
        const badges = await page.evaluate(() => window.__DESK2D_TEST__.getConstraintBadges());
        const canvas = await page.getByTestId('cad-overlay-canvas').boundingBox();
        const prompt = await page.locator('.drafting-prompt').boundingBox();
        assert(badges.length >= 1 && canvas && prompt, 'Fixture: no visible badge or instruction');
        const hidden = badges.filter((b) => {
          const x = canvas.x + b.x, y = canvas.y + b.y;
          return x + b.w >= prompt.x && x <= prompt.x + prompt.width && y + b.h >= prompt.y && y <= prompt.y + prompt.height;
        });
        await shot('6-badge-before-click');
        assert(!hidden.length, `The instruction covers ${hidden.length} constraint badge(s) before any click`);
        return `instruction at ${Math.round(prompt.y)} px, ${badges.length} badge(s) visible`;
      }, { enablePreview: true });
    }
    assert(!failures.length, `FILLET edit flow failed:\n${failures.join('\n')}`);
  },
};
