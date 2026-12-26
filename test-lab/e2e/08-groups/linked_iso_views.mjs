// Suite 08 — Linked Iso Views (ISOLINK, Preview). Mouse-first L3 workflow:
// verb-first + noun-first creation with a following ghost, the view updating in the same undo step
// when the originals change, a blocked edit of the view opening the 1-click actions, Break link and Undo.
export default {
  id: 'linked_iso_views',
  title: 'Linked Iso Views: ghost placement, live update in one undo step, blocked view edit -> Switch / Break, Esc/Undo',
  commands: ['ISOLINK'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const doc = () => getActiveDoc(page);
      const esc = async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };
      const chip = async (label) => {
        await page.locator('.cli-opt-chip', { hasText: label }).first().click();
        await waitRaf(page);
      };
      const clickWorld = async (x, y, shift = false) => {
        const p = await worldToPagePoint(page, x, y);
        if (shift) await page.keyboard.down('Shift');
        await page.mouse.click(p.x, p.y);
        if (shift) await page.keyboard.up('Shift');
        await waitRaf(page);
      };
      const moveWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y, { steps: 3 });
        await waitRaf(page);
      };
      const tool = async () => {
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="ISOLINK"]').first();
        // Lives in the Power Draw group (beside Iso Projection) and is on screen without scrolling the ribbon.
        assert((await page.locator('.cad-ribbon-strip [data-ribbon-group="pe-draw"] [data-ribbon-cmd="ISOLINK"]').count()) === 1, 'Linked Iso View sits in the Power Draw group');
        const box = await btn.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= viewport.width, `Linked Iso View is fully on screen at ${viewport.width}px (x=${box?.x}, w=${box?.width})`);
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await waitRaf(page);
      };
      const members = (d) => d.entities.filter((e) => e.isoLinkId);
      const ellipse = (d) => members(d).find((e) => e.type === 'ellipse');
      const onEllipse = (el) => [el.center.x + el.rx * Math.cos(el.rotation), el.center.y + el.rx * Math.sin(el.rotation)];
      const modalOpen = () => page.locator('[role="dialog"]:visible').count();
      const tag = String(viewport.width);
      try {
        await ctx.startBlankViaRibbon(page);
        for (const c of ['LINE', '0,0', '100,0', '']) await submitCli(page, c);
        for (const c of ['LINE', '100,0', '100,50', '']) await submitCli(page, c);
        for (const c of ['CIRCLE', '25,25', '5']) await submitCli(page, c);
        for (const c of ['ZOOM', 'W', '-60,-160', '460,160']) await submitCli(page, c);
        await esc();
        await clickRibbonTab(page, 'Power Edit');

        await recordStep('Linked Iso View', 'Ribbon > Power Edit > Linked Iso View', `Verb-First + ghost (${tag})`, async () => {
          const before = await doc();
          const depth = (await summary()).undoDepth;
          await tool();
          let s = await summary();
          assert(s.activeCommand?.name === 'ISOLINK' && s.activeCommand.mode === 'SELECT', 'verb-first asks for objects on the canvas');
          await clickWorld(50, 0);
          await clickWorld(100, 25);
          await clickWorld(30, 25);
          await submitCli(page, '');
          s = await summary();
          assert(s.activeCommand?.mode === 'MODE', 'Enter goes to the projection chips');
          await chip(/^Iso Top$/);
          assert((await summary()).activeCommand?.mode === 'PLACE', 'the view follows the mouse (ghost)');
          await moveWorld(300, 0);
          assert((await summary()).undoDepth === depth, 'ghost created history');
          assert((await doc()).entities.length === before.entities.length, 'ghost edited the drawing');
          await esc();
          assert((await doc()).entities.length === before.entities.length && !(await doc()).isoLinks?.length, 'Esc leaves no orphans');

          await tool();
          for (const [x, y] of [[50, 0], [100, 25], [30, 25]]) await clickWorld(x, y);
          await submitCli(page, '');
          await chip(/^Iso Top$/);
          await moveWorld(300, 0);
          await clickWorld(300, 0);
          const after = await doc();
          s = await summary();
          assert(after.isoLinks?.length === 1, 'one link stored in the drawing');
          assert(members(after).length === 3, `three projected objects, got ${members(after).length}`);
          assert(s.undoDepth === depth + 1, 'placement is one undo step');
          assert(!s.activeCommand, 'command finished after the click');
          assert((await modalOpen()) === 0, 'no modal covers the result');
          const el = ellipse(after);
          assert(el && Math.hypot(el.center.x - 50, el.center.y - 25) > 150, 'view placed away from the originals');
          return 'Ribbon, verb-first pick, chips, ghost without history, Esc clean, click places one undo step';
        });

        await recordStep('Linked Iso View', 'MOVE an original hole', `Same undo step (${tag})`, async () => {
          const before = await doc();
          const elBefore = ellipse(before);
          const ids = members(before).map((e) => e.id).sort();
          const depth = (await summary()).undoDepth;
          await esc();
          await clickWorld(30, 25);
          for (const c of ['MOVE', '25,25', '@15,0']) await submitCli(page, c);
          await esc();
          const after = await doc();
          const circle = after.entities.find((e) => e.type === 'circle');
          assert(Math.abs(circle.center.x - 40) < 1e-6, 'hole moved');
          const elAfter = ellipse(after);
          assert(Math.abs(elAfter.center.x - elBefore.center.x) > 5, 'iso view followed the hole');
          assert(JSON.stringify(members(after).map((e) => e.id).sort()) === JSON.stringify(ids), 'member ids stayed stable');
          assert((await summary()).undoDepth === depth + 1, 'move + view update share one undo step');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          const undone = await doc();
          assert(Math.abs(undone.entities.find((e) => e.type === 'circle').center.x - 25) < 1e-6, 'Undo moved the hole back');
          assert(Math.hypot(ellipse(undone).center.x - elBefore.center.x, ellipse(undone).center.y - elBefore.center.y) < 1e-6,
            'one Undo reverts the hole and the view together');
          return 'Hole moved, view followed with stable ids, one Ctrl+Z reverts both';
        });

        await recordStep('Linked Iso View', 'Click one line of the view', `Whole view picked; erase keeps originals (${tag})`, async () => {
          const before = await doc();
          const ids = members(before).map((e) => e.id).sort();
          await esc();
          await clickWorld(...onEllipse(ellipse(before)));
          const picked = (await summary()).selectionIds.slice().sort();
          assert(JSON.stringify(picked) === JSON.stringify(ids), `one click picks the whole linked view (${picked.length}/${ids.length})`);
          await submitCli(page, 'ERASE');
          await waitRaf(page);
          const erased = await doc();
          assert(members(erased).length === 0 && !erased.isoLinks?.length, 'whole view erased');
          assert(erased.entities.length === before.entities.length - ids.length, 'originals kept');
          assert((await summary()).lastLogs.some((l) => /Linked iso view deleted\. Its originals are unchanged\./.test(l)), 'says the originals are unchanged');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert(members(await doc()).length === ids.length, 'Undo brings the view back');
          return 'A click on any view line selects the whole view; ERASE removes it and keeps the originals; Ctrl+Z restores';
        });

        await recordStep('Linked Iso View', 'Grip-edit one line of the view', `Blocked -> reason in the prompt bar + 1-click actions (${tag})`, async () => {
          const before = await doc();
          const el = ellipse(before);
          const depth = (await summary()).undoDepth;
          await esc();
          await clickWorld(...onEllipse(el));
          await clickWorld(el.center.x, el.center.y); // the ellipse's centre grip
          await clickWorld(el.center.x + 12, el.center.y + 9);
          await waitRaf(page);
          const after = await doc();
          const elAfter = ellipse(after);
          assert(members(after).length === members(before).length && Math.hypot(elAfter.center.x - el.center.x, elAfter.center.y - el.center.y) < 1e-6,
            'view edit was undone, not half-applied');
          const s = await summary();
          assert(s.undoDepth === depth, "a refused grip edit leaves Undo unchanged");
          assert(s.lastLogs.some((l) => /Edit undone — this iso view follows its originals/.test(l)), 'clear explanation in the history');
          assert(!s.lastLogs.some((l) => /Grip edit applied/.test(l)), `the history never first says the refused grip edit was applied: ${s.lastLogs.slice(-4).join(' | ')}`);
          assert(s.activeCommand?.name === 'ISOLINK' && s.activeCommand.mode === 'MANAGE', 'actions offered right away (no dead end)');
          const prompt = await page.locator('#cli-prompt').innerText();
          assert(/Edit undone/.test(prompt), `the reason is in the prompt bar: "${prompt}"`);
          await page.keyboard.press('Escape'); // ONE Esc leaves the actions and lets go of the view
          await waitRaf(page);
          const left = await summary();
          assert(!left.activeCommand && left.selectionIds.length === 0, 'one Esc ends the actions and clears the selection, so the next click starts fresh');
          await clickWorld(...onEllipse(el));
          await tool();
          assert((await summary()).activeCommand?.mode === 'MANAGE', 'view actions again from the ribbon');
          await chip(/^Switch projection$/);
          await chip(/^Iso Left$/);
          const switched = await doc();
          assert(switched.isoLinks[0].mode === 'iso-left', 'projection switched');
          assert(members(switched).length === 3 && (await modalOpen()) === 0, 'view stays visible after switching');
          return 'Grip edit of a view line reverted; prompt bar says why; Switch projection in two clicks';
        });

        await recordStep('Linked Iso View', 'FILLET two lines of the view', `Blocked, nothing left behind (${tag})`, async () => {
          await esc();
          const before = await doc();
          const lines = members(before).filter((e) => e.type === 'line');
          assert(lines.length === 2, 'two view lines');
          const at = (l, t) => [l.p1.x + (l.p2.x - l.p1.x) * t, l.p1.y + (l.p2.y - l.p1.y) * t];
          const shared = (q) => lines[1 - lines.indexOf(q)];
          const near = (l) => {
            const o = shared(l);
            const d1 = Math.min(Math.hypot(l.p1.x - o.p1.x, l.p1.y - o.p1.y), Math.hypot(l.p1.x - o.p2.x, l.p1.y - o.p2.y));
            const d2 = Math.min(Math.hypot(l.p2.x - o.p1.x, l.p2.y - o.p1.y), Math.hypot(l.p2.x - o.p2.x, l.p2.y - o.p2.y));
            return d1 < d2 ? 0.2 : 0.8; // click near the shared corner
          };
          for (const c of ['FILLET', 'R', '4']) await submitCli(page, c);
          await clickWorld(...at(lines[0], near(lines[0])));
          await clickWorld(...at(lines[1], near(lines[1])));
          await waitRaf(page);
          const after = await doc();
          assert(after.entities.length === before.entities.length, `no stray fillet arc (${before.entities.length} -> ${after.entities.length})`);
          assert(JSON.stringify(members(after)) === JSON.stringify(members(before)), 'view unchanged');
          const logs = (await summary()).lastLogs;
          assert(logs.some((l) => /Edit undone — this iso view follows its originals/.test(l)), 'explained');
          assert(!logs.some((l) => /FILLET: Applied radius/.test(l)), `the history never first says the refused fillet was applied: ${logs.slice(-4).join(' | ')}`);
          await esc();
          return 'FILLET on the view is undone completely (no arc left), with the explanation';
        });

        await recordStep('Linked Iso View', 'New hole inside the part, then erase an original', `Message on the drawing, not only in the history (${tag})`, async () => {
          await esc();
          const notice = page.locator('[data-testid="file-notice"]');
          const cli = page.locator('#cli-prompt');
          const onDrawing = async (re, what) => {
            await notice.waitFor({ state: 'visible', timeout: 4000 });
            const text = await notice.innerText();
            assert(re.test(text), `${what} is shown on the drawing: "${text}"`);
            const a = await notice.boundingBox();
            const b = await cli.boundingBox();
            assert(a && b && (a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x),
              'the message does not cover the command line');
          };
          for (const c of ['CIRCLE', '70,25', '4']) await submitCli(page, c);
          await waitRaf(page);
          await onDrawing(/new object is not in the linked iso view/i, 'a new hole that the view does not show');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await notice.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
          const before = await doc();
          const hole = before.entities.find((e) => e.type === 'circle' && !e.isoLinkId);
          await clickWorld(hole.center.x + hole.radius, hole.center.y);
          await submitCli(page, 'ERASE');
          await waitRaf(page);
          await onDrawing(/deleted original is no longer shown/i, 'an erased original that the view no longer shows');
          assert(members(await doc()).length === members(before).length - 1, 'the view dropped the erased hole');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert(members(await doc()).length === members(before).length, 'Undo brings the hole and its view back');
          return 'A new hole outside the view and an erased original are both explained on the drawing, beside the command line';
        });

        await recordStep('Linked Iso View', 'Select view > Linked Iso View', `Noun-First Break link + Undo (${tag})`, async () => {
          await esc();
          const before = await doc();
          const el = ellipse(before);
          await clickWorld(...onEllipse(el));
          await tool();
          assert((await summary()).activeCommand?.mode === 'MANAGE', 'noun-first: selected view opens its actions');
          await chip(/^Break link$/);
          const broken = await doc();
          assert(!broken.isoLinks?.length && members(broken).length === 0, 'link broken, view is plain geometry');
          assert(broken.entities.length === before.entities.length, 'no geometry lost when breaking');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await doc()).isoLinks?.length === 1, 'Undo links the view again');
          return 'Noun-first view selection -> Break link, one Undo restores the link';
        });

        await recordStep('Linked Iso View', 'STRETCH, SCALE, FILLET, TRIM, ERASE and layer change of the originals', `View follows, one undo step each (${tag})`, async () => {
          await esc();
          const X = 1000;
          for (const c of ['-LAYER', 'M', 'HOLES', '', '-LAYER', 'S', '0', '']) await submitCli(page, c);
          for (const c of ['LINE', `${X},0`, `${X + 100},0`, `${X + 100},50`, `${X},50`, `${X},0`, '']) await submitCli(page, c);
          for (const c of ['CIRCLE', `${X + 25},25`, '5']) await submitCli(page, c);
          for (const c of ['ZOOM', 'W', `${X - 300},-160`, `${X + 400},160`]) await submitCli(page, c);
          await esc();
          await tool();
          for (const [x, y] of [[X + 50, 0], [X + 100, 25], [X + 50, 50], [X, 25], [X + 30, 25]]) await clickWorld(x, y);
          await submitCli(page, '');
          await chip(/^Iso Top$/);
          await moveWorld(X + 300, 0);
          await clickWorld(X + 300, 0);
          for (const c of ['LINE', `${X + 70},40`, `${X + 70},60`, '']) await submitCli(page, c); // a cutting edge for TRIM
          await esc();
          const linkId = (await doc()).isoLinks.find((l) => l.sourceIds.length === 5).id;
          const view = (d) => JSON.stringify(d.entities.filter((e) => e.isoLinkId === linkId));
          const oneStep = async (what, act) => {
            await esc();
            const before = await doc();
            const depth = (await summary()).undoDepth;
            await act();
            await esc();
            const after = await doc();
            assert(view(after) !== view(before), `${what}: the linked view followed the original`);
            assert((await summary()).undoDepth === depth + 1, `${what}: the edit and the view update are one undo step`);
            await page.keyboard.press('Control+z');
            await waitRaf(page);
            const undone = await doc();
            assert(view(undone) === view(before), `${what}: one Ctrl+Z restores the view`);
            assert(JSON.stringify(undone.isoLinks) === JSON.stringify(before.isoLinks), `${what}: one Ctrl+Z restores the link`);
          };
          await oneStep('STRETCH', async () => {
            await submitCli(page, 'STRETCH');
            await clickWorld(X + 110, 60);
            await clickWorld(X + 90, -10);
            for (const c of [`${X + 100},0`, '@20,0']) await submitCli(page, c);
          });
          await oneStep('SCALE', async () => {
            await clickWorld(X + 30, 25);
            for (const c of ['SCALE', `${X + 25},25`, '2']) await submitCli(page, c);
          });
          await oneStep('FILLET', async () => {
            for (const c of ['FILLET', 'R', '5']) await submitCli(page, c);
            await clickWorld(X + 90, 0);
            await clickWorld(X + 100, 10);
          });
          await oneStep('TRIM', async () => {
            await submitCli(page, 'TRIM');
            await clickWorld(X + 85, 50);
          });
          await oneStep('ERASE', async () => {
            await clickWorld(X + 30, 25);
            await submitCli(page, 'ERASE');
          });
          await oneStep('Layer change', async () => {
            await clickWorld(X + 30, 25);
            const select = page.getByTestId('props-layer').first();
            if (!(await select.isVisible().catch(() => false))) {
              const rail = page.locator('[data-testid="props-edge-rail"] button');
              if (await rail.isVisible().catch(() => false)) await rail.click();
              else await page.locator('[data-dock-toggle="props"]').first().click();
            }
            await select.waitFor({ state: 'visible', timeout: 4000 });
            await select.selectOption('HOLES');
            await waitRaf(page);
            const member = (await doc()).entities.find((e) => e.isoLinkId === linkId && e.type === 'ellipse');
            assert(member?.layer === 'HOLES', `the view of the hole moved to the hole's new layer (${member?.layer})`);
          });
          for (const c of ['ZOOM', 'W', '-60,-160', '460,160']) await submitCli(page, c);
          await esc();
          return 'STRETCH, SCALE, FILLET, TRIM, ERASE and a layer change of an original each update the view in the same undo step; one Ctrl+Z restores both';
        });

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
  },
};
