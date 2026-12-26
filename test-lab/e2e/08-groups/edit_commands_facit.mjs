// gns-rediger-01: the editing commands with mouse and keyboard in the real app, checked against expected results.
// One Undo removes exactly one command, and the two fixes in this branch hold: ROTATE keeps a table horizontal and
// says so (G4), and STRETCH moves the jog vertex and the break marks of dimensions inside the window (G5).
export default {
  id: 'edit_commands_facit',
  title: 'Editing commands: mouse and keyboard give the expected geometry, one Undo per command, tables and dimension jogs',
  commands: ['ROTATE', 'STRETCH', 'MOVE', 'TRIM', 'MIRROR'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
    const nearPt = (p, x, y) => p && near(p.x, x) && near(p.y, y);
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      /** Open a drawing with exactly these objects, as a native file through the app's own Open input. */
      const open = async (name, entities, zoom) => {
        await ctx.startBlankViaRibbon(page);
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        project.document.entities = entities.map((e) => ({ ...base, ...e }));
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(project)) });
        await page.waitForFunction(({ tabs, count, stem }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(stem)) && s.entityCount === count;
        }, { tabs, count: entities.length, stem: name.replace(/\.[^.]+$/, '') }, { timeout: 15000 });
        for (const input of ['ZOOM', 'W', ...zoom]) await submitCli(page, input);
        await page.keyboard.press('Escape');
        await waitRaf(page);
      };
      const click = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const ribbon = async (cmd) => {
        await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first().click();
        await waitRaf(page);
        const s = await summary();
        assert(s.activeCommand?.name === cmd, `Ribbon ${cmd} must start ${cmd}, active: ${JSON.stringify(s.activeCommand)}`);
      };
      const byId = async () => Object.fromEntries((await getActiveDoc(page)).entities.map((e) => [e.id, e]));
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const historyHas = async (text) => page.waitForFunction((want) => [...document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')]
        .some((el) => el.textContent.trim() === want), text, { timeout: 4000 }).then(() => true, () => false);
      /** One Ctrl+Z gives back exactly the drawing from before the command, and leaves no command running. */
      const oneUndo = async (before, depth) => {
        assert((await summary()).undoDepth === depth + 1, 'The command must add exactly one undo step');
        await key('Control+z');
        const s = await summary();
        assert(!s.activeCommand && s.undoDepth === depth, 'One Ctrl+Z must undo the whole command');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'One Ctrl+Z must restore the drawing');
      };

      await recordStep('ROTATE a table (G4)', 'Click table and line, Ribbon > Rotate, type base 0,0, type 90 Enter',
        'Line turned 90°; 20×10 table moved with its centre to (5,10), still horizontal; history names the table; one Undo', async () => {
          await open('edit-facit-table.f2d', [
            { id: 'tb', type: 'table', position: { x: 0, y: 0 }, rows: 2, cols: 2, colWidths: [10, 10], rowHeights: [5, 5], cells: [['a', 'b'], ['c', 'd']], textHeight: 2 },
            { id: 'ln', type: 'line', p1: { x: 30, y: 0 }, p2: { x: 40, y: 0 } },
          ], ['-40,-30', '60,50']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await click(5, 0);
          await click(35, 0);
          assert((await summary()).selectionIds.length === 2, 'Both the table and the line must be selected');
          await ribbon('ROTATE');
          await submitCli(page, '0,0');
          await submitCli(page, '90');
          const e = await byId();
          assert(nearPt(e.tb.position, -5, 15) && e.tb.colWidths.join() === '10,10', `Table must keep its size around the turned centre, got ${JSON.stringify(e.tb.position)}`);
          assert(nearPt(e.ln.p1, 0, 30) && nearPt(e.ln.p2, 0, 40), `Line must turn 90° about 0,0, got ${JSON.stringify([e.ln.p1, e.ln.p2])}`);
          assert(await historyHas('ROTATE: Rotated 1 object(s) by 90.00°.'), 'History must count only the line as rotated');
          assert(await historyHas('ROTATE: 1 table(s) moved but not turned — tables always stay horizontal.'), 'History must say the table did not turn');
          await oneUndo(before, depth);
          return 'Table at (-5,15) 20×10, line (0,30)-(0,40), 2 history lines, one Undo';
        });

      await recordStep('STRETCH dimensions with a jog and a break (G5)', 'Type STRETCH, crossing window by 2 clicks, type base 0,0 and second point 10,5',
        'Jog vertex, break mark, defpoints and text inside the window move by (10,5); one Undo', async () => {
          await open('edit-facit-stretch.f2d', [
            { id: 'jd', type: 'dimension', dimType: 'jogged', p1: { x: 50, y: 50 }, p2: { x: 70, y: 50 }, textPos: { x: 80, y: 40 }, jogPoint: { x: 50, y: 20 } },
            { id: 'bd', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 100 }, p2: { x: 60, y: 100 }, textPos: { x: 30, y: 120 }, breaks: [{ x: 30, y: 120 }] },
          ], ['-30,0', '120,140']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await submitCli(page, 'STRETCH');
          await click(-10, 10);
          await click(100, 130);
          await submitCli(page, '0,0');
          await submitCli(page, '10,5');
          const e = await byId();
          assert(nearPt(e.jd.jogPoint, 60, 25) && nearPt(e.jd.p1, 60, 55), `Jog vertex must follow, got ${JSON.stringify(e.jd)}`);
          assert(nearPt(e.bd.breaks?.[0], 40, 125) && nearPt(e.bd.textPos, 40, 125), `Break mark must follow, got ${JSON.stringify(e.bd)}`);
          await oneUndo(before, depth);
          return 'jogPoint (60,25), break (40,125), one Undo';
        });

      await recordStep('MOVE several object types at once', 'Window select by mouse drag, Ribbon > Move, type base 0,0 and 5,3',
        'Line, circle, text and hatch all move by (5,3); one Undo restores all', async () => {
          await open('edit-facit-move.f2d', [
            { id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
            { id: 'c', type: 'circle', center: { x: 20, y: 0 }, radius: 5 },
            { id: 't', type: 'text', position: { x: 1, y: 10 }, text: 'Hi', height: 2.5, rotation: 0, align: 'left' },
            { id: 'h', type: 'hatch', loops: [[{ x: 30, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 5 }, { x: 30, y: 5 }]], pattern: 'SOLID', scale: 1, angle: 0 },
          ], ['-20,-30', '60,40']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          const a = await worldToPagePoint(page, -10, -10);
          const b = await worldToPagePoint(page, 50, 20);
          await page.mouse.move(a.x, a.y);
          await page.mouse.down();
          await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
          await page.mouse.move(b.x, b.y, { steps: 4 });
          await page.mouse.up();
          await waitRaf(page);
          assert((await summary()).selectionIds.length === 4, `The window must select all 4 objects, got ${(await summary()).selectionIds.length}`);
          await ribbon('MOVE');
          await submitCli(page, '0,0');
          await submitCli(page, '5,3');
          const e = await byId();
          assert(nearPt(e.l.p1, 5, 3) && nearPt(e.l.p2, 15, 3), 'Line must move by (5,3)');
          assert(nearPt(e.c.center, 25, 3) && e.c.radius === 5, 'Circle must move by (5,3)');
          assert(nearPt(e.t.position, 6, 13), 'Text must move by (5,3)');
          assert(nearPt(e.h.loops[0][0], 35, 3), 'Hatch must move by (5,3)');
          await oneUndo(before, depth);
          return '4 types moved by (5,3), one Undo';
        });

      await recordStep('Grip drag of a line end', 'Click line, drag end grip from 10,0 to 10,5',
        'Line (0,0)-(10,5); one Undo', async () => {
          await open('edit-facit-grip.f2d', [{ id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }], ['-10,-10', '20,15']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await click(5, 0);
          const from = await worldToPagePoint(page, 10, 0);
          const to = await worldToPagePoint(page, 10, 5);
          await page.mouse.move(from.x, from.y);
          await waitRaf(page);
          await page.mouse.down();
          await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
          await page.mouse.move(to.x, to.y, { steps: 4 });
          await page.mouse.up();
          await waitRaf(page);
          let s = await summary();
          // A clicked (not dragged) grip waits for the next click, as in other CAD programs.
          if (s.activeCommand || s.overlayState?.activeGrip) await page.mouse.click(to.x, to.y);
          await waitRaf(page);
          const e = await byId();
          assert(nearPt(e.l.p1, 0, 0) && Math.abs(e.l.p2.x - 10) < 0.2 && Math.abs(e.l.p2.y - 5) < 0.2,
            `End grip must move the end to about (10,5), got ${JSON.stringify(e.l.p2)}`);
          await key('Escape');
          s = await summary();
          assert(s.undoDepth === depth + 1, 'One grip drag must be one undo step');
          await key('Control+z');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'One Ctrl+Z must undo the grip drag');
          return `Line end at ${JSON.stringify(e.l.p2)}, one Undo`;
        });

      await recordStep('TRIM by mouse', 'Ribbon > Trim, click right part of the crossed line, Enter',
        'Line (0,0)-(5,0); one Undo', async () => {
          await open('edit-facit-trim.f2d', [
            { id: 'h', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
            { id: 'v', type: 'line', p1: { x: 5, y: -5 }, p2: { x: 5, y: 5 } },
          ], ['-5,-10', '15,10']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await ribbon('TRIM');
          await click(8, 0);
          await key('Enter');
          const e = await byId();
          assert(nearPt(e.h.p1, 0, 0) && nearPt(e.h.p2, 5, 0), `Trimmed line must be (0,0)-(5,0), got ${JSON.stringify(e.h)}`);
          assert(!(await summary()).activeCommand, 'Enter must finish TRIM');
          await oneUndo(before, depth);
          return 'Line (0,0)-(5,0), one Undo';
        });

      await recordStep('MIRROR two holes onto each other', 'Click both circles, Ribbon > Mirror, vertical axis, keep originals',
        'Both copies remain, the history warns once and one Undo restores all eight objects', async () => {
          await open('mirror-holes.f2d', [-10, 10, 30, 40, 50, 60, 70, 80].map((x, i) =>
            ({ id: `hole${i}`, type: 'circle', center: { x, y: 0 }, radius: 2 })), ['-20,-20', '90,20']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await click(-12, 0);
          await click(12, 0);
          assert((await summary()).selectionIds.length === 2, 'Both holes must be selected');
          await ribbon('MIRROR');
          for (const input of ['0,0', '0,10', 'N']) await submitCli(page, input);
          const after = (await getActiveDoc(page)).entities;
          assert(after.length === 10 && nearPt(after[8].center, 10, 0) && nearPt(after[9].center, -10, 0), 'Both copies must stay');
          assert(await historyHas('MIRROR: 2 copies lie exactly on top of existing objects. Press Ctrl+Z to undo.'), 'Missing overlap warning');
          await oneUndo(before, depth);
          return '8 → 10, warning for two copies, Ctrl+Z → 8';
        });

      await recordStep('MIRROR (Erase source = Yes) keeps associative dimension, hatch, angular & radius dims, and single Undo/Redo',
        'Select only geometry (not dims/hatch), Ribbon > Mirror, axis 0,0 to 0,100, Y (erase source); Ctrl+Z then Ctrl+Y',
        'Geometry keeps IDs; unselected linear, angular, radius dims & hatch follow with exact values; single Undo/Redo restores all', async () => {
          await open('edit-facit-mirror-assoc.f2d', [
            { id: 'ln_m', type: 'line', p1: { x: 10, y: 0 }, p2: { x: 110, y: 0 }, groupId: 'grp_m' },
            { id: 'ln_m2', type: 'line', p1: { x: 10, y: 0 }, p2: { x: 60, y: 50 * Math.sqrt(3) } },
            {
              id: 'pl_m', type: 'polyline', closed: true,
              vertices: [{ x: 20, y: 20 }, { x: 70, y: 20 }, { x: 70, y: 50 }, { x: 20, y: 50 }],
            },
            { id: 'arc_m', type: 'arc', center: { x: 40, y: -40 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
            {
              id: 'd_lin_m', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
              p1: { x: 10, y: 0 }, p2: { x: 110, y: 0 }, textPos: { x: 60, y: -12 },
              assocRef1: { entityId: 'ln_m', pointRole: 'p1' }, assocRef2: { entityId: 'ln_m', pointRole: 'p2' },
            },
            {
              id: 'd_ang_m', type: 'dimension', dimType: 'angular',
              p1: { x: 10, y: 0 }, p2: { x: 110, y: 0 }, p3: { x: 60, y: 50 * Math.sqrt(3) }, textPos: { x: 50, y: 20 },
              assocRef1: { entityId: 'ln_m', pointRole: 'p1' }, assocRef2: { entityId: 'ln_m', pointRole: 'p2' }, assocRef3: { entityId: 'ln_m2', pointRole: 'p2' },
            },
            {
              id: 'd_rad_m', type: 'dimension', dimType: 'radius',
              p1: { x: 40, y: -40 }, p2: { x: 40 + 20 * Math.SQRT1_2, y: -40 + 20 * Math.SQRT1_2 }, textPos: { x: 62, y: -18 },
              assocRef1: { entityId: 'arc_m', pointRole: 'center' }, assocRef2: { entityId: 'arc_m', pointRole: 'rim', angle: Math.PI / 4 },
            },
            {
              id: 'h_m', type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0,
              loops: [[{ x: 20, y: 20 }, { x: 70, y: 20 }, { x: 70, y: 50 }, { x: 20, y: 50 }]],
              associativeIds: ['pl_m'],
            },
          ], ['-140,-90', '140,120']);
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          // Click ONLY the 4 geometric objects by mouse (not the 3 dims and not the hatch)
          await click(80, 0);
          await click(35, 25 * Math.sqrt(3));
          await click(45, 50);
          await click(40 + 20 * Math.cos(Math.PI / 6), -40 + 20 * Math.sin(Math.PI / 6));
          assert((await summary()).selectionIds.length === 4, `Expected 4 geometric objects selected, got ${JSON.stringify((await summary()).selectionIds)}`);
          await ribbon('MIRROR');
          await submitCli(page, '0,0');
          await submitCli(page, '0,100');
          await submitCli(page, 'Y');
          await waitRaf(page);
          const e = await byId();
          assert(e.ln_m && e.ln_m.groupId === 'grp_m' && nearPt(e.ln_m.p1, -10, 0) && nearPt(e.ln_m.p2, -110, 0),
            `Mirrored line must keep ID & groupId at (-10,0)-(-110,0), got ${JSON.stringify(e.ln_m)}`);
          assert(e.d_lin_m && e.d_lin_m.assocRef1?.entityId === 'ln_m' && nearPt(e.d_lin_m.p1, -10, 0) && nearPt(e.d_lin_m.p2, -110, 0),
            `Unselected DIMLINEAR must follow mirrored line, got ${JSON.stringify(e.d_lin_m)}`);
          assert(e.d_ang_m && e.d_ang_m.assocRef3?.entityId === 'ln_m2' && e.d_ang_m.textPos.x < -10 && e.d_ang_m.textPos.y > 0,
            `Unselected DIMANGULAR must stay in mirrored 60° sector, got ${JSON.stringify(e.d_ang_m)}`);
          assert(e.d_rad_m && e.d_rad_m.assocRef1?.entityId === 'arc_m' && nearPt(e.d_rad_m.p1, -40, -40) && near(e.d_rad_m.assocRef2?.angle, (3 * Math.PI) / 4, 1e-3),
            `Unselected DIMRADIUS must follow mirrored arc & rim angle, got ${JSON.stringify(e.d_rad_m)}`);
          const hxs = (e.h_m?.loops?.[0] ?? []).map((p) => p.x);
          assert(e.h_m?.associativeIds?.[0] === 'pl_m' && near(Math.min(...hxs), -70, 1e-4) && near(Math.max(...hxs), -20, 1e-4),
            `Unselected associative HATCH must follow mirrored polyline, got ${JSON.stringify(e.h_m)}`);
          const afterEntities = (await getActiveDoc(page)).entities;
          await oneUndo(before, depth);
          await key('Control+y');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(afterEntities), 'One Ctrl+Y must redo the mirrored geometry and links');
          return 'MIRROR (Y) kept IDs & groupId; linear, 60° angular, radius dims & hatch followed; Undo/Redo exact';
        });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
