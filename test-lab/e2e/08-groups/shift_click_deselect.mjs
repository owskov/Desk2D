// shift-klik-fravaelg-01: Shift+click on a selected object takes it out of the selection. It never makes a grip live,
// and it never places a grip that is already live, so the object can never move or deform. Driven with real mouse
// events on a plate with holes and slots, at 1366×768 and 1920×1080 and at two zoom levels.
export default {
  id: 'shift_click_deselect',
  title: 'Shift+click deselects a selected object (edge, corner, midpoint, grip) and never starts or places a grip edit',
  commands: ['SELECTALL', 'MOVE', 'COPY', 'ERASE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    const slot = (id, x) => ({
      id, type: 'polyline', closed: true,
      vertices: [{ x, y: 140 }, { x: x + 60, y: 140, bulge: 1 }, { x: x + 60, y: 160 }, { x, y: 160, bulge: 1 }],
    });
    const arrayMeta = { arrayId: 'arrA', kind: 'rect', rows: 1, cols: 2, rowSpacing: 0, colSpacing: 40, sourceIds: ['a1'] };
    const entities = [
      // Plate 600×300 with four Ø8 holes, three slots and one Ø50 bore.
      { id: 'plate', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 300 }, { x: 0, y: 300 }] },
      slot('s1', 100), slot('s2', 250), slot('s3', 400),
      { id: 'h1', type: 'circle', center: { x: 30, y: 30 }, radius: 4 },
      { id: 'h2', type: 'circle', center: { x: 570, y: 30 }, radius: 4 },
      { id: 'h3', type: 'circle', center: { x: 30, y: 270 }, radius: 4 },
      { id: 'h4', type: 'circle', center: { x: 570, y: 270 }, radius: 4 },
      { id: 'cb', type: 'circle', center: { x: 500, y: 220 }, radius: 25 },
      // A line below the plate (its midpoint is a grip), a group of two lines, a block, two array members and two
      // lines lying exactly on top of each other.
      { id: 'cl', type: 'line', p1: { x: 0, y: -40 }, p2: { x: 600, y: -40 } },
      { id: 'ga', type: 'line', p1: { x: 0, y: -80 }, p2: { x: 200, y: -80 }, groupId: 'g1' },
      { id: 'gb', type: 'line', p1: { x: 0, y: -100 }, p2: { x: 200, y: -100 }, groupId: 'g1' },
      { id: 'ins', type: 'insert', blockName: 'BOLT', position: { x: 700, y: 150 }, scaleX: 1, scaleY: 1, rotation: 0 },
      { id: 'a1', type: 'circle', center: { x: 700, y: 40 }, radius: 8, arrayMeta },
      { id: 'a2', type: 'circle', center: { x: 740, y: 40 }, radius: 8, arrayMeta },
      { id: 'ova', type: 'line', p1: { x: 300, y: -140 }, p2: { x: 500, y: -140 } },
      { id: 'ovb', type: 'line', p1: { x: 300, y: -140 }, p2: { x: 500, y: -140 } },
    ];
    const ALL = entities.map((e) => e.id);
    const rim45 = { x: 500 + 25 * Math.SQRT1_2, y: 220 + 25 * Math.SQRT1_2 };

    const views = [
      { viewport: { width: 1366, height: 768 }, zoom: ['-60,-180', '800,340'] },
      { viewport: { width: 1366, height: 768 }, zoom: ['-120,-260', '1000,420'] },
      { viewport: { width: 1920, height: 1080 }, zoom: ['-60,-180', '800,340'] },
    ];
    for (const { viewport, zoom } of views) {
      const where = `${viewport.width}×${viewport.height} zoom ${zoom.join(' ')}`;
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const liveGrip = () => page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
      const geometry = async () => JSON.stringify((await getActiveDoc(page)).entities);
      const selected = async () => [...(await summary()).selectionIds].sort();
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const pagePt = (p) => worldToPagePoint(page, p.x, p.y);
      const click = async (p, shift = false) => {
        const s = await pagePt(p);
        await page.mouse.move(s.x, s.y);
        await waitRaf(page);
        // page.mouse.click ignores a `modifiers` option: Shift is only held when the key itself is down.
        if (shift) await page.keyboard.down('Shift');
        await page.mouse.click(s.x, s.y);
        if (shift) await page.keyboard.up('Shift');
        await waitRaf(page);
      };
      /** Shift held, button pressed, the hand slips 3 px, button released. */
      const shiftSlip = async (p) => {
        const s = await pagePt(p);
        await page.mouse.move(s.x, s.y);
        await waitRaf(page);
        await page.keyboard.down('Shift');
        await page.mouse.down();
        await page.mouse.move(s.x + 2, s.y + 2, { steps: 3 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await waitRaf(page);
      };
      const selectAll = async () => {
        await key('Escape');
        await key('Control+a');
        assert((await selected()).join() === [...ALL].sort().join(), `${where}: Ctrl+A must select every object`);
      };
      const without = (...ids) => ALL.filter((id) => !ids.includes(id)).sort().join();
      /** The drawing and the undo history are exactly as before, and no grip is live. */
      const untouched = async (before, depth, what) => {
        assert(!(await liveGrip()), `${where}: ${what} made a grip live`);
        assert((await geometry()) === before, `${where}: ${what} changed the drawing`);
        assert((await summary()).undoDepth === depth, `${where}: ${what} added an undo step`);
      };
      try {
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        await ctx.startBlankViaRibbon(page);
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        project.document.entities = entities.map((e) => ({ ...base, ...e }));
        project.document.groups = { ...(project.document.groups ?? {}), g1: { name: 'G1' } };
        project.document.blocks = {
          ...(project.document.blocks ?? {}),
          BOLT: { name: 'BOLT', basePoint: { x: 0, y: 0 }, entities: [{ ...base, id: 'bolt-c', type: 'circle', center: { x: 0, y: 0 }, radius: 10 }] },
        };
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'shift-plate.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(project)) });
        await page.waitForFunction(({ tabs, count }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes('shift-plate')) && s.entityCount === count;
        }, { tabs, count: entities.length }, { timeout: 15000 });
        for (const input of ['ZOOM', 'W', ...zoom]) await submitCli(page, input);
        await key('Escape');
        const original = await geometry();
        const depth0 = (await summary()).undoDepth;

        // 1. Shift+click on a selected object: on its edge, corner, midpoint and directly on its grips.
        const targets = [
          ['plate corner (vertex grip)', { x: 0, y: 0 }, ['plate']],
          ['plate edge midpoint', { x: 300, y: 0 }, ['plate']],
          ['plate edge', { x: 150, y: 300 }, ['plate']],
          ['slot corner (vertex grip)', { x: 160, y: 140 }, ['s1']],
          ['line midpoint grip', { x: 300, y: -40 }, ['cl']],
          ['line end grip', { x: 600, y: -40 }, ['cl']],
          ['bore quadrant grip (bottom)', { x: 500, y: 195 }, ['cb']],
          ['bore centre grip', { x: 500, y: 220 }, ['cb']],
          ['bore edge', rim45, ['cb']],
          ['Ø8 hole centre grip', { x: 30, y: 30 }, ['h1']],
        ];
        for (const [name, p, gone] of targets) {
          await recordStep(`Shift+click ${name}`, 'Ctrl+A, Shift+click', `Deselects, nothing moves (${where})`, async () => {
            await selectAll();
            await click(p, true);
            await untouched(original, depth0, `Shift+click on the ${name}`);
            assert((await selected()).join() === without(...gone), `${where}: Shift+click on the ${name} must deselect only ${gone}, got ${await selected()}`);
            // The next click (the finding: it placed the live grip) must not move anything either.
            await click({ x: 250, y: 330 }, true);
            await untouched(original, depth0, `The next Shift+click after the ${name}`);
            await key('Escape');
            return `${gone} deselected; drawing and history unchanged`;
          });
        }

        await recordStep('Shift+click several grips in a row (TR finding)', 'Ctrl+A, Shift+click 4 grips', `Each deselects, nothing deforms (${where})`, async () => {
          await selectAll();
          for (const p of [{ x: 570, y: 30 }, { x: 30, y: 270 }, { x: 570, y: 270 }, { x: 600, y: 300 }]) await click(p, true);
          await untouched(original, depth0, 'Four Shift+clicks on grips');
          assert((await selected()).join() === without('h2', 'h3', 'h4', 'plate'), `${where}: the four objects must be deselected, got ${await selected()}`);
          return 'h2, h3, h4 and the plate deselected; drawing unchanged';
        });

        await recordStep('Shift+click with a 3 px slip on a grip', 'Ctrl+A, Shift + press, move 3 px, release', `Still a click (${where})`, async () => {
          await selectAll();
          await shiftSlip({ x: 600, y: 0 });
          await untouched(original, depth0, 'A Shift+click that slipped 3 px');
          assert((await selected()).join() === without('plate'), `${where}: the slipped Shift+click must deselect the plate, got ${await selected()}`);
          await shiftSlip({ x: 300, y: -40 });
          await untouched(original, depth0, 'A Shift+click that slipped 3 px on a midpoint grip');
          assert((await selected()).join() === without('plate', 'cl'), `${where}: the slipped Shift+click must deselect the line`);
          return 'Plate and line deselected; no drag, drawing unchanged';
        });

        // 2. Shift+click on an object that is not selected adds it; a click without Shift on a grip edits as before.
        await recordStep('Shift+click adds an unselected object', 'Esc, click plate edge, Shift+click bore edge', `Added (${where})`, async () => {
          await key('Escape');
          await click({ x: 150, y: 300 });
          await click(rim45, true);
          await click({ x: 30 + 4 * Math.SQRT1_2, y: 30 + 4 * Math.SQRT1_2 }, true);
          await untouched(original, depth0, 'Adding objects with Shift+click');
          assert((await selected()).join() === ['cb', 'h1', 'plate'].join(), `${where}: Shift+click must add the bore and the hole, got ${await selected()}`);
          return 'Plate, bore and hole selected';
        });

        await recordStep('Click on a grip without Shift, then Esc', 'Click plate corner grip, move, Esc', `Grip edit starts; Esc restores exactly (${where})`, async () => {
          await key('Escape');
          await click({ x: 150, y: 300 });
          await click({ x: 600, y: 300 });
          const grip = await liveGrip();
          assert(grip && grip.entityId === 'plate', `${where}: a click without Shift on the corner grip must start the grip edit, got ${JSON.stringify(grip)}`);
          const away = await pagePt({ x: 680, y: 330 });
          await page.mouse.move(away.x, away.y, { steps: 4 });
          await waitRaf(page);
          await key('Escape');
          await untouched(original, depth0, 'Esc during a grip edit');
          return 'Grip edit started; Esc gave back the exact geometry and history';
        });

        await recordStep('A live grip and then Shift+click', 'Click plate corner grip, Shift+click bore edge', `Grip is dropped, nothing moves (${where})`, async () => {
          await key('Escape');
          await click({ x: 150, y: 300 });
          await click(rim45, true);
          await click({ x: 600, y: 300 });
          assert((await liveGrip())?.entityId === 'plate', `${where}: the corner grip must be live`);
          await click(rim45, true);
          await untouched(original, depth0, 'Shift+click while a grip was live');
          assert((await selected()).join() === 'plate', `${where}: the Shift+click must deselect the bore, got ${await selected()}`);
          return 'The live grip was dropped, the bore deselected, the plate kept its shape';
        });

        await recordStep('Click on a grip without Shift, then click', 'Click plate corner grip, click new point, Ctrl+Z', `Grip edit works as before (${where})`, async () => {
          await key('Escape');
          await click({ x: 150, y: 300 });
          await click({ x: 600, y: 300 });
          await click({ x: 640, y: 320 });
          const plate = (await getActiveDoc(page)).entities.find((e) => e.id === 'plate');
          const v = plate.vertices[2];
          assert(Math.abs(v.x - 640) < 1.5 && Math.abs(v.y - 320) < 1.5, `${where}: the corner must move to 640,320, got ${JSON.stringify(v)}`);
          assert((await summary()).undoDepth === depth0 + 1, `${where}: the grip edit must add one undo step`);
          await key('Escape');
          await key('Control+z');
          await untouched(original, depth0, 'Undo of the grip edit');
          return 'Corner moved to 640,320 with one undo step; Ctrl+Z restored the plate';
        });

        // 3. Group, block, array member and two objects on top of each other.
        await recordStep('Shift+click a grip of a grouped line', 'Ctrl+A, Shift+click group line end', `The whole group is deselected (${where})`, async () => {
          await selectAll();
          await click({ x: 0, y: -80 }, true);
          await untouched(original, depth0, 'Shift+click on a group member grip');
          assert((await selected()).join() === without('ga', 'gb'), `${where}: both group members must be deselected, got ${await selected()}`);
          return 'Group G1 deselected';
        });

        await recordStep('Shift+click a block', 'Ctrl+A, Shift+click insertion grip; Ctrl+A, Shift+click edge', `Deselected (${where})`, async () => {
          await selectAll();
          await click({ x: 700, y: 150 }, true);
          await untouched(original, depth0, 'Shift+click on the block insertion grip');
          assert((await selected()).join() === without('ins'), `${where}: the block must be deselected by its grip, got ${await selected()}`);
          await selectAll();
          await click({ x: 710, y: 150 }, true);
          await untouched(original, depth0, 'Shift+click on the block edge');
          assert((await selected()).join() === without('ins'), `${where}: the block must be deselected by its edge, got ${await selected()}`);
          return 'Block deselected by grip and by edge';
        });

        await recordStep('Shift+click an array member', 'Ctrl+A, Shift+click member centre grip and edge', `Only that member (${where})`, async () => {
          await selectAll();
          await click({ x: 740, y: 40 }, true);
          await untouched(original, depth0, 'Shift+click on an array member grip');
          assert((await selected()).join() === without('a2'), `${where}: only the clicked member must be deselected, got ${await selected()}`);
          await click({ x: 692, y: 40 }, true);
          await untouched(original, depth0, 'Shift+click on an array member edge');
          assert((await selected()).join() === without('a1', 'a2'), `${where}: the second member must be deselected too, got ${await selected()}`);
          return 'Array members deselected one at a time';
        });

        await recordStep('Shift+click where two lines lie on top of each other', 'Ctrl+A, Shift+click, Shift+click again', `The selected one is deselected (${where})`, async () => {
          await selectAll();
          await click({ x: 350, y: -140 }, true);
          await untouched(original, depth0, 'Shift+click on two stacked lines');
          const after1 = await selected();
          assert(after1.length === ALL.length - 1 && (!after1.includes('ova') || !after1.includes('ovb')), `${where}: one of the stacked lines must be deselected, got ${after1}`);
          // One stacked line is still selected and the other is not: Shift+click must take the selected one out.
          await click({ x: 350, y: -140 }, true);
          await untouched(original, depth0, 'Second Shift+click on two stacked lines');
          assert((await selected()).join() === without('ova', 'ovb'), `${where}: the second Shift+click must deselect the other stacked line, got ${await selected()}`);
          // Same on the shared midpoint grip.
          await selectAll();
          await click({ x: 350, y: -140 }, true);
          await click({ x: 400, y: -140 }, true);
          await untouched(original, depth0, 'Shift+click on the shared midpoint grip of two stacked lines');
          assert((await selected()).join() === without('ova', 'ovb'), `${where}: the shared midpoint grip must deselect the remaining line, got ${await selected()}`);
          return 'Both stacked lines deselected, one per Shift+click; nothing added back';
        });

        // 4. A command that asks for objects: Shift+click removes the object from its set (MOVE, COPY, ERASE).
        for (const cmd of ['MOVE', 'COPY', 'ERASE']) {
          await recordStep(`Shift+click during ${cmd}`, `${cmd} (0 selected), click plate, bore, hole; Shift+click bore`, `Bore leaves the set (${where})`, async () => {
            await key('Escape');
            await key('Escape');
            await submitCli(page, cmd);
            await click({ x: 150, y: 300 });
            await click(rim45);
            await click({ x: 30 + 4 * Math.SQRT1_2, y: 30 + 4 * Math.SQRT1_2 });
            const picked = [...(await summary()).selectionIds].sort().join();
            assert(picked === ['cb', 'h1', 'plate'].join(), `${where}: ${cmd} must have picked the plate, bore and hole, got ${picked}`);
            await click(rim45, true);
            assert(!(await liveGrip()), `${where}: Shift+click during ${cmd} made a grip live`);
            assert((await geometry()) === original, `${where}: Shift+click during ${cmd} changed the drawing`);
            const left = [...(await summary()).selectionIds].sort().join();
            assert(left === ['h1', 'plate'].join(), `${where}: Shift+click during ${cmd} must remove the bore, got ${left}`);
            assert((await summary()).activeCommand?.name === cmd, `${where}: ${cmd} must still ask for objects`);
            if (cmd === 'MOVE') {
              for (const input of ['', '0,0', '10,0']) await submitCli(page, input);
              const moved = Object.fromEntries((await getActiveDoc(page)).entities.map((e) => [e.id, e]));
              assert(moved.plate.vertices[0].x === 10 && moved.h1.center.x === 40 && moved.cb.center.x === 500,
                `${where}: MOVE must move only the plate and the hole, got plate ${moved.plate.vertices[0].x}, hole ${moved.h1.center.x}, bore ${moved.cb.center.x}`);
              await key('Escape');
              await key('Control+z');
            } else if (cmd === 'ERASE') {
              await submitCli(page, '');
              const afterErase = (await getActiveDoc(page)).entities.map((e) => e.id);
              assert(!afterErase.includes('plate') && !afterErase.includes('h1') && afterErase.includes('cb'),
                `${where}: ERASE must delete only the plate and the hole while keeping the bore`);
              assert((await summary()).undoDepth === depth0 + 1, `${where}: ERASE must add exactly one undo step`);
              await key('Control+z');
            }
            await key('Escape');
            await key('Escape');
            await untouched(original, depth0, `${cmd} and Esc or Ctrl+Z`);
            return `${cmd} kept the plate and hole and dropped the bore`;
          });
        }

        assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
          `${where}: console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 300)}`);
      } finally {
        await context.close();
      }
    }
  },
};
