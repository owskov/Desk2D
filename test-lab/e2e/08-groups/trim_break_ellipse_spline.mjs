// trim-ellipse-spline-01 + lengthen-polylinje: real-mouse L3 tests for TRIM on ellipse (click & drag),
// BREAK on ellipse & spline (open & closed), JOIN of collinear lines & cocircular arcs, and LENGTHEN on open
// polylines (straight + arc end) and open splines (closed splines refused), with one Undo/Redo each.
export default {
  id: 'trim_break_ellipse_spline',
  title: 'TRIM/BREAK on ellipses & splines, JOIN lines/arcs, LENGTHEN open polylines and open splines (mouse)',
  commands: ['TRIM', 'BREAK', 'STRETCH', 'JOIN', 'LENGTHEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const TWO_PI = Math.PI * 2;
    const normAng = (a) => ((a % TWO_PI) + TWO_PI) % TWO_PI;
    const sweepCCW = (s, e) => {
      const d = normAng(e - s);
      return d < 1e-9 ? TWO_PI : d;
    };
    const angNear = (a, b, tol = 0.05) => {
      const d = Math.abs(normAng(a) - normAng(b));
      return Math.min(d, TWO_PI - d) <= tol;
    };
    const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
    const arcEnds = (a) => ({
      start: { x: a.center.x + Math.cos(a.startAngle) * a.radius, y: a.center.y + Math.sin(a.startAngle) * a.radius },
      end: { x: a.center.x + Math.cos(a.endAngle) * a.radius, y: a.center.y + Math.sin(a.endAngle) * a.radius },
    });
    const arcMid = (a) => {
      const sw = a.clockwise ? -sweepCCW(a.endAngle, a.startAngle) : sweepCCW(a.startAngle, a.endAngle);
      const midA = a.startAngle + sw * 0.5;
      return { x: a.center.x + Math.cos(midA) * a.radius, y: a.center.y + Math.sin(midA) * a.radius };
    };
    const arcSagitta = (a) => {
      const { start, end } = arcEnds(a);
      return dist({ x: (start.x + end.x) * 0.5, y: (start.y + end.y) * 0.5 }, arcMid(a));
    };

    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      const open = async (name, entities, zoom, extraLayers = []) => {
        await ctx.startBlankViaRibbon(page);
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        if (extraLayers.length) project.document.layers.push(...extraLayers);
        project.document.entities = entities.map((e) => ({ ...base, ...e }));
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name,
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(
          ({ tabs, count, stem }) => {
            const s = window.__DESK2D_TEST__.getStateSummary();
            return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(stem)) && s.entityCount === count;
          },
          { tabs, count: entities.length, stem: name.replace(/\.[^.]+$/, '') },
          { timeout: 15000 },
        );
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
      const drag = async (x1, y1, x2, y2) => {
        const a = await worldToPagePoint(page, x1, y1);
        const b = await worldToPagePoint(page, x2, y2);
        await page.mouse.move(a.x, a.y);
        await waitRaf(page);
        await page.mouse.down();
        await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
        await page.mouse.move(b.x, b.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
      };
      const ribbon = async (cmd) => {
        await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first().click();
        await waitRaf(page);
        const s = await summary();
        assert(s.activeCommand?.name === cmd, `Ribbon ${cmd} must start ${cmd}, got ${JSON.stringify(s.activeCommand)}`);
      };
      const key = async (k) => {
        await page.keyboard.press(k);
        await waitRaf(page);
      };
      const undoRedoCheck = async (before, after, depth) => {
        assert((await summary()).undoDepth === depth + 1, `Expected undoDepth ${depth + 1}, got ${(await summary()).undoDepth}`);
        await key('Control+z');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'Ctrl+Z must restore exact prior drawing');
        await key('Control+y');
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(after), 'Ctrl+Y must restore exact edited drawing');
      };

      const styleLayer = {
        name: 'CURVES',
        color: '#ff6600',
        linetype: 'DASHED',
        lineweight: 0.35,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      };

      for (const cmd of ['TRIM', 'BREAK']) {
        await recordStep(cmd + ' on a dimensioned line', 'Cut out the middle, undo/redo and move the right piece',
          'The outside span stays 100 and then becomes 115', async () => {
            const pt = (x, y = 0) => ({ x, y });
            await open('split-span.f2d', [
              { id: 'rail', type: 'line', p1: pt(0), p2: pt(100), cutListMeta: { quantity: 2, material: 'Steel' } },
              ...(cmd === 'TRIM' ? [30, 70].map(x => ({ id: 'cut' + x, type: 'line', p1: pt(x, -10), p2: pt(x, 10) })) : []),
              { id: 'span', type: 'dimension', dimType: 'linear', p1: pt(0), p2: pt(100), textPos: pt(50, 20),
                assocRef1: { entityId: 'rail', pointRole: 'p1' }, assocRef2: { entityId: 'rail', pointRole: 'p2' } },
            ], ['-15,-20', '135,40']);
            const before = (await getActiveDoc(page)).entities, depth = (await summary()).undoDepth;
            if (cmd === 'TRIM') {
              await ribbon(cmd);
              await click(50, 0);
            } else {
              await submitCli(page, cmd);
              await click(30, 0);
              await click(70, 0);
            }
            await key('Escape');
            const after = (await getActiveDoc(page)).entities;
            const span = es => es.find(e => e.id === 'span');
            assert(after.length === before.length + 1 && after.filter(e => e.cutListMeta?.quantity === 2).length === 2,
              'Expected two pieces with cut list data');
            assert(span(after).p2.x === 100, 'Original span must survive the cut');
            await undoRedoCheck(before, after, depth);
            await click(85, 0);
            await ribbon('MOVE');
            await submitCli(page, '0,0');
            await submitCli(page, '15,0');
            const moved = span((await getActiveDoc(page)).entities);
            assert(moved.p1.x === 0 && moved.p2.x === 115, 'Only the right end should move');
            return '100 to 115, with one-step undo and redo';
          });
      }

      // 1. TRIM on ellipse by mouse click + drag-trim
      await recordStep(
        'TRIM ellipse by mouse click and PowerTrim drag',
        'Ribbon > TRIM, click right half of ellipse (50,0), then undo/redo; also drag-trim top-left',
        'Full ellipse trimmed to [pi/2, 3pi/2] with preserved layer/style, Undo & Redo exact, drag-trim works',
        async () => {
          await open(
            'trim-ellipse.f2d',
            [
              { id: 'el', type: 'ellipse', layer: 'CURVES', color: '#ff6600', linetype: 'DASHED', center: { x: 0, y: 0 }, rx: 50, ry: 25, rotation: 0 },
              { id: 'cv', type: 'line', p1: { x: 0, y: -40 }, p2: { x: 0, y: 40 } },
              { id: 'ch', type: 'line', p1: { x: -70, y: 0 }, p2: { x: 70, y: 0 } },
            ],
            ['-90,-60', '90,60'],
            [styleLayer],
          );
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await ribbon('TRIM');
          await click(45, 10);
          await key('Escape');
          const after = (await getActiveDoc(page)).entities;
          const el = after.find((e) => e.id === 'el');
          assert(el && el.type === 'ellipse', 'Trimmed ellipse must remain an ellipse');
          assert(angNear(el.startAngle, Math.PI / 2) && angNear(el.endAngle, 0), `Expected [pi/2, 2pi] after removing Q1, got [${el.startAngle}, ${el.endAngle}]`);
          assert(el.layer === 'CURVES' && el.color === '#ff6600' && el.linetype === 'DASHED', 'Style must survive TRIM');
          await undoRedoCheck(before, after, depth);

          // PowerTrim drag across Q2 (-35, 18) -> removes [pi/2, pi], leaving [pi, 2pi]
          await ribbon('TRIM');
          await drag(-50, 30, -20, 5);
          await key('Escape');
          const afterDrag = (await getActiveDoc(page)).entities.find((e) => e.id === 'el');
          assert(angNear(afterDrag.startAngle, Math.PI) && angNear(afterDrag.endAngle, 0), `Drag-trim must leave [pi, 2pi], got [${afterDrag.startAngle}, ${afterDrag.endAngle}]`);
          return 'Click-TRIM + Undo/Redo + PowerTrim drag on ellipse verified';
        },
      );

      for (const type of ['circle', 'ellipse']) {
        await recordStep('BREAK double-click on ' + type, 'Double-click near a quadrant, then cut between two quadrants',
          'No change or undo step on rejection, then a 270 degree arc with exact undo/redo', async () => {
            const shape = type === 'circle' ? { radius: 40 } : { rx: 40, ry: 20, rotation: 0 };
            await open('double-click-' + type + '.f2d', [{ id: 'curve', type, center: { x: 0, y: 0 }, ...shape }],
              ['-70,-60', '70,60']);
            const before = (await getActiveDoc(page)).entities;
            const depth = (await summary()).undoDepth;
            await submitCli(page, 'BREAK');
            const p = await worldToPagePoint(page, 40, 0);
            await page.mouse.dblclick(p.x, p.y - 5);
            await waitRaf(page);
            const rejected = await summary();
            assert(rejected.lastLogs.some(l => l.includes('two different points')), 'Missing explanation for repeated point');
            assert(rejected.undoDepth === depth, 'Rejected BREAK added an undo step');
            assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'Double-click changed geometry');
            await key('Escape');
            await submitCli(page, 'BREAK');
            await click(40, 1);
            await click(1, type === 'circle' ? 40 : 20);
            const after = (await getActiveDoc(page)).entities;
            assert(after.length === 1 && angNear(after[0].startAngle, Math.PI / 2, 0.001) && angNear(after[0].endAngle, 0, 0.001),
              'Both points must use quadrant snaps');
            await undoRedoCheck(before, after, depth);
            return type + ' preserved on double-click, both cuts snapped, undo/redo verified';
          });
      }

      // 2. BREAK on ellipse and open spline by mouse
      await recordStep(
        'BREAK on ellipse and spline by mouse',
        'Run BREAK, click two points on ellipse and two points on open spline',
        'Ellipse opens into elliptical arc; spline splits into 2 open splines; Undo/Redo exact',
        async () => {
          await open(
            'break-ellipse-spline.f2d',
            [
              { id: 'el', type: 'ellipse', layer: 'CURVES', color: '#ff6600', center: { x: 0, y: 0 }, rx: 40, ry: 20, rotation: 0 },
              { id: 'sp', type: 'spline', layer: 'CURVES', color: '#ff6600', points: [{ x: -40, y: 50 }, { x: 0, y: 75 }, { x: 40, y: 50 }], closed: false, mode: 'fit', degree: 3 },
            ],
            ['-70,-40', '70,95'],
            [styleLayer],
          );
          const beforeEl = (await getActiveDoc(page)).entities;
          const d1 = (await summary()).undoDepth;
          await submitCli(page, 'BREAK');
          await click(40, 0);
          await click(0, 20);
          const afterEl = (await getActiveDoc(page)).entities;
          const brkEl = afterEl.find((e) => e.type === 'ellipse');
          assert(brkEl && brkEl.startAngle !== undefined && brkEl.endAngle !== undefined, 'Ellipse must become open ellipse arc');
          assert(angNear(brkEl.startAngle, Math.PI / 2, 0.12) && angNear(brkEl.endAngle, 0, 0.12), `Expected ~[pi/2, 0], got [${brkEl.startAngle}, ${brkEl.endAngle}]`);
          assert(brkEl.layer === 'CURVES' && brkEl.color === '#ff6600', 'Style must follow broken ellipse');
          await undoRedoCheck(beforeEl, afterEl, d1);

          const beforeSp = (await getActiveDoc(page)).entities;
          const d2 = (await summary()).undoDepth;
          await submitCli(page, 'BREAK');
          await click(-20, 65);
          await click(20, 65);
          const afterSp = (await getActiveDoc(page)).entities;
          const sps = afterSp.filter((e) => e.type === 'spline');
          assert(sps.length === 2, `Spline BREAK must produce 2 splines, got ${sps.length}`);
          assert(sps.every((s) => s.layer === 'CURVES' && s.color === '#ff6600'), 'Style must follow broken splines');
          await undoRedoCheck(beforeSp, afterSp, d2);
          return 'BREAK on ellipse (arc) and spline (2 pieces) + Undo/Redo verified';
        },
      );

      // 3. STRETCH on an arc with one endpoint in window
      await recordStep(
        'STRETCH arc endpoint by mouse crossing window',
        'STRETCH crossing window around right end (20,0) of semicircle (0,0)-(10,10)-(20,0), move by (10,0)',
        'Right end moves to (30,0), left end stays (0,0), sagitta=10 preserved, Undo/Redo exact',
        async () => {
          await open(
            'stretch-arc.f2d',
            [{ id: 'a1', type: 'arc', layer: 'CURVES', color: '#ff6600', center: { x: 10, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI, clockwise: false }],
            ['-15,-15', '45,25'],
            [styleLayer],
          );
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await submitCli(page, 'STRETCH');
          await click(15, -5);
          await click(25, 5);
          await submitCli(page, '0,0');
          await submitCli(page, '10,0');
          const after = (await getActiveDoc(page)).entities;
          const a = after.find((e) => e.id === 'a1');
          const ends = arcEnds(a);
          assert(dist(ends.start, { x: 30, y: 0 }) < 1e-2, `Right end must be (30,0), got ${JSON.stringify(ends.start)}`);
          assert(dist(ends.end, { x: 0, y: 0 }) < 1e-2, `Left end must stay (0,0), got ${JSON.stringify(ends.end)}`);
          assert(Math.abs(arcSagitta(a) - 10) < 1e-2, `Sagitta must stay 10, got ${arcSagitta(a)}`);
          await undoRedoCheck(before, after, depth);
          return `Arc stretched to (30,0), sagitta=${arcSagitta(a).toFixed(3)}, R=${a.radius.toFixed(3)}`;
        },
      );

      // 3b. STRETCH quarter-circle corner with coincident DIMLINEAR + composite HATCH (real mouse)
      await recordStep(
        'STRETCH quarter-circle arc corner keeps DIMLINEAR=60.00 and composite HATCH tear-free (mouse)',
        'Open quarter-circle (arc before lines), create DIMLINEAR (0,0)-(40,0) and HATCH (15,15) by mouse, STRETCH (40,0) by (+20,0)',
        'Bottom line & DIMLINEAR measure 60.00 (not 57.53), arc ends at (60,0) and (0,40), HATCH follows stretched arc with no tear, Undo/Redo exact',
        async () => {
          await open(
            'stretch-quarter-dim-hatch.f2d',
            [
              { id: 'a-ccw', type: 'arc', layer: 'CURVES', color: '#ff6600', center: { x: 0, y: 0 }, radius: 40, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
              { id: 'l-bot', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
              { id: 'l-left', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 0, y: 0 }, p2: { x: 0, y: 40 } },
            ],
            ['-15,-25', '80,55'],
            [styleLayer],
          );
          // Create DIMLINEAR with real mouse clicks (OSNAP picks endpoint at (0,0) and (40,0))
          await submitCli(page, 'DIMLINEAR');
          await click(0, 0);
          await click(40, 0);
          await click(20, -15);
          // Create HATCH inside the quarter circle with a real mouse click
          await submitCli(page, 'HATCH');
          await click(15, 15);
          await key('Escape');

          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          // STRETCH crossing window around corner (40,0), move (+20,0)
          await submitCli(page, 'STRETCH');
          await click(35, -5);
          await click(45, 5);
          await click(0, 0);
          await click(20, 0);

          const after = (await getActiveDoc(page)).entities;
          const dim = after.find((e) => e.type === 'dimension');
          const bot = after.find((e) => e.id === 'l-bot');
          const arc = after.find((e) => e.id === 'a-ccw');
          const hatch = after.find((e) => e.type === 'hatch');
          assert(bot && dist(bot.p2, { x: 60, y: 0 }) < 1e-2, `Bottom line must reach (60,0), got ${JSON.stringify(bot?.p2)}`);
          assert(dim && dist(dim.p1, { x: 0, y: 0 }) < 1e-2 && dist(dim.p2, { x: 60, y: 0 }) < 1e-2,
            `DIMLINEAR must measure (0,0)-(60,0), got p1=${JSON.stringify(dim?.p1)} p2=${JSON.stringify(dim?.p2)}`);
          assert(arc && Math.hypot(arc.center.x + arc.radius * Math.cos(arc.startAngle) - 60, arc.center.y + arc.radius * Math.sin(arc.startAngle)) < 1e-2,
            `Arc start must follow the line end to (60,0), got center=${JSON.stringify(arc?.center)} r=${arc?.radius}`);
          assert(arc && Math.hypot(arc.center.x + arc.radius * Math.cos(arc.endAngle), arc.center.y + arc.radius * Math.sin(arc.endAngle) - 40) < 1e-2,
            'Arc end must stay at (0,40)');
          assert(hatch && hatch.loops?.[0]?.length >= 10, 'Hatch loop must remain valid');
          assert(hatch.associativeLoopGroups?.[0]?.includes('a-ccw'), 'Hatch must stay linked to the arc and lines');
          const maxX = Math.max(...hatch.loops[0].map((p) => p.x));
          assert(Math.abs(maxX - 60) < 0.25, `Hatch maxX must reach 60, got ${maxX}`);
          // Verify every hatch loop point sits close to the stretched boundary (no 20 mm tear)
          let maxErr = 0;
          for (const p of hatch.loops[0]) {
            const dBot = p.x >= -1e-3 && p.x <= 60.01 ? Math.abs(p.y) : Math.min(dist(p, { x: 0, y: 0 }), dist(p, { x: 60, y: 0 }));
            const dLeft = p.y >= -1e-3 && p.y <= 40.01 ? Math.abs(p.x) : Math.min(dist(p, { x: 0, y: 0 }), dist(p, { x: 0, y: 40 }));
            const dArc = Math.abs(Math.hypot(p.x - arc.center.x, p.y - arc.center.y) - arc.radius);
            const err = Math.min(dBot, dLeft, dArc);
            if (err > maxErr) maxErr = err;
          }
          assert(maxErr < 0.25, `Hatch loop must hug stretched arc/lines without a tear (maxErr=${maxErr.toFixed(3)})`);
          await undoRedoCheck(before, after, depth);
          return `DIMLINEAR=${Math.abs(dim.p2.x - dim.p1.x).toFixed(2)}, hatch maxErr=${maxErr.toFixed(3)} mm + Undo/Redo`;
        },
      );

      // 3c. STRETCH an arc end whose next wall is locked: the hatch cannot follow, keeps its shape and says so
      await recordStep(
        'STRETCH rounded-corner arc end next to a locked wall keeps the HATCH and reports it (mouse)',
        'Open plate with rounded corner (right wall on a locked layer), HATCH (50,30) by mouse, STRETCH mouse window around arc end (100,50), typed move (100,50) to (110,50)',
        'Arc end moves to (110,50), locked wall and HATCH stay exactly as before, history says the hatch kept its shape, Undo/Redo exact',
        async () => {
          const lockedLayer = { name: 'LOCKED_WALL', color: '#888888', colorAci: 8, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: true, frozen: false, printable: true };
          await open(
            'stretch-arc-locked-wall.f2d',
            [
              { id: 'pb', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
              { id: 'pr', type: 'line', layer: 'LOCKED_WALL', p1: { x: 100, y: 0 }, p2: { x: 100, y: 50 } },
              { id: 'pa', type: 'arc', layer: 'CURVES', color: '#ff6600', center: { x: 90, y: 50 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
              { id: 'pt', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 90, y: 60 }, p2: { x: 0, y: 60 } },
              { id: 'pl', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } },
            ],
            ['-15,-15', '130,75'],
            [styleLayer, lockedLayer],
          );
          await submitCli(page, 'HATCH');
          await click(50, 30);
          await key('Escape');
          const before = (await getActiveDoc(page)).entities;
          const hatchBefore = before.find((e) => e.type === 'hatch');
          assert(hatchBefore?.associativeLoopGroups?.[0]?.includes('pa'), 'Hatch must be linked to the arc');
          const depth = (await summary()).undoDepth;
          await submitCli(page, 'STRETCH');
          await click(95, 45);
          await click(105, 55);
          // Typed points: (110,50) is empty space, so a mouse click there would not snap exactly
          await submitCli(page, '100,50');
          await submitCli(page, '110,50');
          const after = (await getActiveDoc(page)).entities;
          const a = after.find((e) => e.id === 'pa');
          assert(dist(arcEnds(a).start, { x: 110, y: 50 }) < 1e-2, `Arc end must move to (110,50), got ${JSON.stringify(arcEnds(a).start)}`);
          const wall = after.find((e) => e.id === 'pr');
          assert(JSON.stringify(wall) === JSON.stringify(before.find((e) => e.id === 'pr')), 'Locked wall must not change');
          const hatchAfter = after.find((e) => e.type === 'hatch');
          assert(JSON.stringify(hatchAfter) === JSON.stringify(hatchBefore), 'Hatch must keep its exact shape and links');
          const logs = (await summary()).lastLogs || [];
          assert(logs.some((l) => /1 hatch kept its shape/.test(l)), `History must say the hatch kept its shape, got ${JSON.stringify(logs.slice(-4))}`);
          await undoRedoCheck(before, after, depth);
          return 'Arc end moved, locked wall and hatch unchanged, kept-shape notice shown + Undo/Redo';
        },
      );

      // 4. JOIN collinear lines -> 1 line, cocircular arcs -> 1 arc
      await recordStep(
        'JOIN collinear lines into 1 Line and cocircular arcs into 1 Arc',
        'Select collinear lines and cocircular arcs, run JOIN',
        'Collinear lines -> 1 Line (0,0)-(100,0); cocircular arcs -> 1 Arc (0..pi), Undo/Redo exact',
        async () => {
          await open(
            'join-collinear-cocircular.f2d',
            [
              { id: 'l1', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
              { id: 'l2', type: 'line', layer: 'CURVES', color: '#ff6600', p1: { x: 50, y: 0 }, p2: { x: 100, y: 0 } },
              { id: 'a1', type: 'arc', layer: 'CURVES', color: '#ff6600', center: { x: 50, y: 40 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
              { id: 'a2', type: 'arc', layer: 'CURVES', color: '#ff6600', center: { x: 50, y: 40 }, radius: 20, startAngle: Math.PI / 2, endAngle: Math.PI, clockwise: false },
            ],
            ['-20,-20', '120,80'],
            [styleLayer],
          );
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          await submitCli(page, 'SELECTALL');
          await submitCli(page, 'JOIN');
          const after = (await getActiveDoc(page)).entities;
          assert(after.length === 2, `Expected 2 merged objects (1 line + 1 arc), got ${after.length}`);
          const line = after.find((e) => e.type === 'line');
          const arc = after.find((e) => e.type === 'arc');
          assert(line && dist(line.p1, { x: 0, y: 0 }) < 1e-4 && dist(line.p2, { x: 100, y: 0 }) < 1e-4, `Expected Line (0,0)-(100,0), got ${JSON.stringify(line)}`);
          assert(arc && Math.abs(arc.radius - 20) < 1e-4 && Math.abs(sweepCCW(arc.startAngle, arc.endAngle) - Math.PI) < 1e-3, `Expected Arc R=20 0..pi, got ${JSON.stringify(arc)}`);
          await undoRedoCheck(before, after, depth);
          return 'Joined to 1 Line (len=100) + 1 Arc (R=20, 180deg) + Undo/Redo';
        },
      );

      // 5. LENGTHEN on open polyline (with arc end) and open spline by mouse; closed spline refused unchanged.
      // udvikling (merge 01ebb901c) lengthens open splines; beta.39 refused them.
      await recordStep(
        'LENGTHEN open polyline (with arc end) and open spline by mouse; closed spline refused',
        'LENGTHEN DE 20, click near end of open polyline, near end of open spline, and on a closed spline',
        'Polyline end moves to (50,60), arc-end polyline keeps center/radius, open spline grows 20 at the clicked end without moving the rest, closed spline stays unchanged with a message, Undo/Redo exact',
        async () => {
          await open(
            'lengthen-curves.f2d',
            [
              { id: 'pl', type: 'polyline', layer: 'CURVES', color: '#ff6600', vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }], closed: false },
              { id: 'pla', type: 'polyline', layer: 'CURVES', color: '#ff6600', vertices: [{ x: 70, y: 0 }, { x: 90, y: 0, bulge: 1 }, { x: 110, y: 0 }], closed: false },
              { id: 'sp', type: 'spline', layer: 'CURVES', color: '#ff6600', points: [{ x: 0, y: 80 }, { x: 50, y: 110 }, { x: 100, y: 80 }], closed: false, mode: 'fit', degree: 3 },
              { id: 'csp', type: 'spline', layer: 'CURVES', color: '#ff6600', points: [{ x: 115, y: 110 }, { x: 130, y: 122 }, { x: 145, y: 110 }, { x: 130, y: 98 }], closed: true, mode: 'fit', degree: 3 },
            ],
            ['-20,-20', '160,135'],
            [styleLayer],
          );
          const beforePl = (await getActiveDoc(page)).entities;
          const d1 = (await summary()).undoDepth;
          await submitCli(page, 'LENGTHEN');
          await submitCli(page, 'DE');
          await submitCli(page, '20');
          await click(50, 38);
          await key('Escape');
          const afterPl = (await getActiveDoc(page)).entities;
          const pl = afterPl.find((e) => e.id === 'pl');
          assert(dist(pl.vertices[2], { x: 50, y: 60 }) < 1e-3, `Polyline end must be (50,60), got ${JSON.stringify(pl.vertices[2])}`);
          await undoRedoCheck(beforePl, afterPl, d1);

          // Polyline ending with semicircle arc (center (100,0), R=10): delta +5 preserves center (100,0) and R=10
          const beforePla = (await getActiveDoc(page)).entities;
          const d1a = (await summary()).undoDepth;
          await submitCli(page, 'LENGTHEN');
          await submitCli(page, 'DE');
          await submitCli(page, '5');
          await click(110, 0);
          await key('Escape');
          const afterPla = (await getActiveDoc(page)).entities;
          const pla = afterPla.find((e) => e.id === 'pla');
          const expEnd = { x: 100 + 10 * Math.cos(0.5), y: 10 * Math.sin(0.5) };
          assert(dist(pla.vertices[2], expEnd) < 0.05, `Arc-end polyline must extend along R=10 circle around (100,0) to ${JSON.stringify(expEnd)}, got ${JSON.stringify(pla.vertices[2])}`);
          await undoRedoCheck(beforePla, afterPla, d1a);

          // Open spline: +20 at the clicked (right) end; the start and every original fit point stay put.
          const beforeAll = (await getActiveDoc(page)).entities;
          const beforeSp = beforeAll.find((e) => e.id === 'sp');
          const d2 = (await summary()).undoDepth;
          await submitCli(page, 'LENGTHEN');
          await submitCli(page, 'DE');
          await submitCli(page, '20');
          await click(95, 83);
          await key('Escape');
          const afterAll = (await getActiveDoc(page)).entities;
          const afterSp = afterAll.find((e) => e.id === 'sp');
          assert(afterSp && afterSp.type === 'spline' && afterSp.mode === 'fit' && afterSp.closed === false, `LENGTHEN must keep an open spline, got ${JSON.stringify(afterSp)?.slice(0, 200)}`);
          assert(afterSp.layer === 'CURVES' && afterSp.color === '#ff6600', 'Style must follow the lengthened spline');
          const pts = afterSp.points;
          assert(dist(pts[0], beforeSp.points[0]) < 1e-6, `Spline start must not move, got ${JSON.stringify(pts[0])}`);
          let prevIdx = -1;
          for (const op of beforeSp.points) {
            const idx = pts.findIndex((q, i) => i > prevIdx && dist(q, op) < 1e-6);
            assert(idx > prevIdx, `Original fit point ${JSON.stringify(op)} must stay on the spline in order, got ${JSON.stringify(pts).slice(0, 300)}`);
            prevIdx = idx;
          }
          const oldEndIdx = prevIdx;
          assert(oldEndIdx < pts.length - 1, 'The spline must continue past its old end (100,80)');
          let ext = 0;
          for (let i = oldEndIdx; i < pts.length - 1; i++) ext += dist(pts[i], pts[i + 1]);
          assert(Math.abs(ext - 20) < 0.05, `Spline must grow 20 at the clicked end, grew ${ext.toFixed(4)}`);
          const tIn = { x: pts[oldEndIdx].x - pts[oldEndIdx - 1].x, y: pts[oldEndIdx].y - pts[oldEndIdx - 1].y };
          const tOut = { x: pts[pts.length - 1].x - pts[oldEndIdx].x, y: pts[pts.length - 1].y - pts[oldEndIdx].y };
          const cosT = (tIn.x * tOut.x + tIn.y * tOut.y) / (Math.hypot(tIn.x, tIn.y) * Math.hypot(tOut.x, tOut.y));
          assert(cosT > 0.999, `Extension must follow the end tangent, cos=${cosT}`);
          const end = beforeSp.points.at(-1);
          const previous = beforeSp.points.at(-2);
          const scale = 20 / dist(end, previous);
          const expected = { x: end.x + scale * (end.x - previous.x), y: end.y + scale * (end.y - previous.y) };
          assert(dist(afterSp.points.at(-1), expected) < 1e-3, `Wrong tangent extension: ${JSON.stringify(afterSp.points.at(-1))}`);
          const others = (list) => JSON.stringify(list.filter((e) => e.id !== 'sp'));
          assert(others(afterAll) === others(beforeAll), 'LENGTHEN on the spline must not change other objects');
          const spLogs = (await summary()).lastLogs.join(' | ');
          assert(/Updated spline/i.test(spLogs), `Expected "Updated spline" in history, got: ${spLogs}`);
          await undoRedoCheck(beforeAll, afterAll, d2);

          // Closed spline: refused with a message, unchanged, nothing on the undo stack.
          const beforeCsp = (await getActiveDoc(page)).entities.find((e) => e.id === 'csp');
          const d3 = (await summary()).undoDepth;
          await submitCli(page, 'LENGTHEN');
          await submitCli(page, 'DE');
          await submitCli(page, '20');
          await click(145, 110);
          const cspLogs = (await summary()).lastLogs.join(' | ');
          await key('Escape');
          const afterCsp = (await getActiveDoc(page)).entities.find((e) => e.id === 'csp');
          assert(JSON.stringify(afterCsp) === JSON.stringify(beforeCsp), `LENGTHEN must leave a closed spline unchanged, got ${JSON.stringify(afterCsp)}`);
          assert(/Closed objects cannot be lengthened/i.test(cspLogs), `Expected closed-object message, got: ${cspLogs}`);
          assert((await summary()).undoDepth === d3, 'A refused LENGTHEN must not add an undo step');
          return `Polyline end=(50,60), arc-end preserved, open spline +${ext.toFixed(3)} at the clicked end with start/fit points kept, closed spline refused + Undo/Redo`;
        },
      );

      assert(
        !guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
