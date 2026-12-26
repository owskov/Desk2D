// filletrad-kopi-laas-01: real-browser verification of FILLETRAD & RESTORECORNER on copied fillets,
// stale beta.38-style files, locked corner layers (with 1-click unlock), layer preservation, and 1-step Undo/Redo.
export default {
  id: 'filletrad_copy_lock',
  title: 'FILLETRAD on copied fillets, stale memory files, locked layers (with unlock button), layer preservation, and 1-step Undo/Redo',
  commands: ['FILLET', 'COPY', 'FILLETRAD', 'RESTORECORNER'],
  async run(ctx) {
    const { assert, recordStep, waitRaf, getActiveDoc, worldToPagePoint, submitCli } = ctx;
    const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const click = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const logs = async () => (await state()).lastLogs.join('\n');

    try {
      await ctx.startBlankViaRibbon(page);

      // 1. Draw corner (0,0)-(100,0)-(100,60), FILLET R=10, COPY +150, FILLETRAD 15 on copy (mouse pick) + Undo/Redo
      await recordStep('FILLETRAD copy', 'LINE + FILLET R=10 + COPY +150 + FILLETRAD 15 (mouse)', 'Copy updates to (235,15), original stays at X=90, 1-step Undo/Redo', async () => {
        for (const cmd of ['LINE', '0,0', '100,0']) await submitCli(page, cmd);
        await key('Escape');
        for (const cmd of ['LINE', '100,0', '100,60']) await submitCli(page, cmd);
        await key('Escape');
        for (const cmd of ['ZOOM', 'W', '-20,-30', '300,90']) await submitCli(page, cmd);
        await key('Escape');

        await submitCli(page, 'FILLET');
        await submitCli(page, 'R');
        await submitCli(page, '10');
        await click(40, 0);
        await click(100, 40);
        await key('Escape');

        let doc = await getActiveDoc(page);
        assert(doc.entities.length === 3, `Expected 3 entities after FILLET, got ${doc.entities.length}`);

        // COPY all 3 by +150,0
        await submitCli(page, 'COPY');
        await submitCli(page, 'ALL');
        await submitCli(page, '');
        await submitCli(page, '0,0');
        await submitCli(page, '150,0');
        await key('Escape');

        doc = await getActiveDoc(page);
        assert(doc.entities.length === 6, `Expected 6 entities after COPY, got ${doc.entities.length}`);
        const depthBefore = (await state()).undoDepth;

        // Verb-first FILLETRAD with mouse click on copied arc midpoint (240 + 7.07, 10 - 7.07)
        await submitCli(page, 'FILLETRAD');
        await click(240 + 10 * Math.SQRT1_2, 10 - 10 * Math.SQRT1_2);
        assert((await state()).activeCommand?.name === 'FILLETRAD' && (await state()).activeCommand?.step === 1,
          `Expected FILLETRAD step 1 after clicking copy arc, got ${JSON.stringify((await state()).activeCommand)}`);
        await submitCli(page, '15');

        doc = await getActiveDoc(page);
        const origLine = doc.entities.find((e) => e.type === 'line' && near(e.p1.x, 0) && near(e.p1.y, 0));
        const copyArc = doc.entities.find((e) => e.type === 'arc' && e.center.x > 150);
        assert(origLine && near(origLine.p2.x, 90, 1e-4), `Original line1 must stay at X=90, got ${origLine?.p2?.x}`);
        assert(copyArc && near(copyArc.center.x, 235, 1e-4) && near(copyArc.center.y, 15, 1e-4) && near(copyArc.radius, 15, 1e-4),
          `Copy arc must have center (235,15) R=15, got ${JSON.stringify(copyArc?.center)} R=${copyArc?.radius}`);
        assert((await state()).undoDepth === depthBefore + 1, 'FILLETRAD must push exactly 1 undo step');

        // 1-step Undo and Redo
        await key('Control+z');
        doc = await getActiveDoc(page);
        const undoneArc = doc.entities.find((e) => e.type === 'arc' && e.center.x > 150);
        assert(undoneArc && near(undoneArc.center.x, 240, 1e-4) && near(undoneArc.radius, 10, 1e-4),
          `Undo must restore copy arc to (240,10) R=10, got ${JSON.stringify(undoneArc?.center)} R=${undoneArc?.radius}`);

        await key('Control+y');
        doc = await getActiveDoc(page);
        const redoneArc = doc.entities.find((e) => e.type === 'arc' && e.center.x > 150);
        assert(redoneArc && near(redoneArc.center.x, 235, 1e-4) && near(redoneArc.center.y, 15, 1e-4) && near(redoneArc.radius, 15, 1e-4),
          `Redo must restore copy arc to (235,15) R=15`);
        return 'Original line stayed at X=90; copy arc updated to (235,15) R=15 with 1-step Undo/Redo';
      });

      // 2. Open a beta.38-style file with stale filletMemory (copy arc points to original lines) -> refuses safely
      await recordStep('Stale beta.38 file', 'Open .f2d with stale copy filletMemory + FILLETRAD', 'Nothing changes; guidance points to delete arc + FILLET', async () => {
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
        project.document.entities = [
          { ...base, id: 'o1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 90, y: 0 } },
          { ...base, id: 'o2', type: 'line', p1: { x: 100, y: 10 }, p2: { x: 100, y: 60 } },
          {
            ...base, id: 'oa', type: 'arc', center: { x: 90, y: 10 }, radius: 10,
            startAngle: 1.5 * Math.PI, endAngle: 0, clockwise: false,
            filletMemory: { kind: 'fillet', line1Id: 'o1', line2Id: 'o2', corner: { x: 100, y: 0 }, line1End: 1, line2End: 0, value1: 10 },
          },
          { ...base, id: 'c1', type: 'line', p1: { x: 150, y: 0 }, p2: { x: 240, y: 0 } },
          { ...base, id: 'c2', type: 'line', p1: { x: 250, y: 10 }, p2: { x: 250, y: 60 } },
          {
            ...base, id: 'ca', type: 'arc', center: { x: 240, y: 10 }, radius: 10,
            startAngle: 1.5 * Math.PI, endAngle: 0, clockwise: false,
            filletMemory: { kind: 'fillet', line1Id: 'o1', line2Id: 'o2', corner: { x: 250, y: 0 }, line1End: 1, line2End: 0, value1: 10 },
          },
        ];
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'beta38-stale-copy.f2d',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(({ tabs }) => document.querySelectorAll('.doc-tab').length > tabs, { tabs }, { timeout: 15000 });
        for (const cmd of ['ZOOM', 'W', '-20,-30', '300,90']) await submitCli(page, cmd);
        await key('Escape');

        await submitCli(page, 'FILLETRAD');
        await click(240 + 10 * Math.SQRT1_2, 10 - 10 * Math.SQRT1_2);
        const logText = await logs();
        assert(logText.includes('no longer meet this arc') && logText.includes('FILLET'),
          `Expected stale-memory guidance with FILLET, got: ${logText}`);
        await key('Escape');

        const doc = await getActiveDoc(page);
        assert(near(doc.entities.find((e) => e.id === 'o1').p2.x, 90, 1e-4), 'Original line must remain at X=90');
        assert(near(doc.entities.find((e) => e.id === 'ca').radius, 10, 1e-4), 'Copy arc must remain at R=10');
        return 'Stale beta.38 copy rejected cleanly without modifying any entity';
      });

      // 3. Locked corner layer refuses FILLETRAD with same unlock banner as FILLET; after unlock, arc stays on layer "0"
      await recordStep('Locked layer & layer keep', 'Open mixed-layer locked .f2d + FILLETRAD + Unlock', 'Refuses with Steel unlock button; after unlock, arc stays on layer 0', async () => {
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        const layer0 = project.document.layers[0];
        project.document.layers = [layer0, { ...layer0, name: 'Steel', locked: true }];
        project.document.currentLayer = 'Steel';
        const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
        project.document.entities = [
          { ...base, id: 's1', layer: 'Steel', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 90, y: 0 } },
          { ...base, id: 's2', layer: '0', type: 'line', p1: { x: 100, y: 10 }, p2: { x: 100, y: 60 } },
          {
            ...base, id: 'sa', layer: '0', type: 'arc', center: { x: 90, y: 10 }, radius: 10,
            startAngle: 1.5 * Math.PI, endAngle: 0, clockwise: false,
            filletMemory: { kind: 'fillet', line1Id: 's1', line2Id: 's2', corner: { x: 100, y: 0 }, line1End: 1, line2End: 0, value1: 10 },
          },
        ];
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({
          name: 'locked-steel-fillet.f2d',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(JSON.stringify(project)),
        });
        await page.waitForFunction(({ tabs }) => document.querySelectorAll('.doc-tab').length > tabs, { tabs }, { timeout: 15000 });
        for (const cmd of ['ZOOM', 'W', '-20,-30', '140,90']) await submitCli(page, cmd);
        await key('Escape');

        // Select arc noun-first and run FILLETRAD
        await click(90 + 10 * Math.SQRT1_2, 10 - 10 * Math.SQRT1_2);
        await submitCli(page, 'FILLETRAD');
        const bar = page.getByTestId('command-outcome-bar');
        const unlockBtn = page.getByTestId('outcome-unlock-layers-btn');
        await bar.waitFor({ state: 'visible', timeout: 4000 });
        assert((await bar.innerText()).includes('Steel'), `Outcome bar must name locked layer Steel`);
        assert(await unlockBtn.isVisible(), 'Outcome bar must show Unlock button');

        let doc = await getActiveDoc(page);
        assert(near(doc.entities.find((e) => e.id === 's1').p2.x, 90, 1e-4), 'Locked Steel line must stay at X=90');
        assert(doc.entities.find((e) => e.id === 'sa').layer === '0', 'Arc must stay on layer 0');

        // Unlock via the banner button, then run FILLETRAD 15 -> arc stays on layer "0"!
        await unlockBtn.click();
        await waitRaf(page);
        await submitCli(page, 'FILLETRAD');
        await submitCli(page, '15');

        doc = await getActiveDoc(page);
        const arcAfter = doc.entities.find((e) => e.id === 'sa');
        const lineAfter = doc.entities.find((e) => e.id === 's1');
        assert(near(lineAfter.p2.x, 85, 1e-4), `After unlock, Steel line should trim to X=85, got ${lineAfter.p2.x}`);
        assert(near(arcAfter.radius, 15, 1e-4), `After unlock, arc radius should be 15, got ${arcAfter.radius}`);
        assert(arcAfter.layer === '0', `Arc must remain on layer "0", got "${arcAfter.layer}"`);
        return 'Refused locked Steel with unlock button; after unlock FILLETRAD 15 kept arc on layer 0';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Unexpected console/page errors: ${JSON.stringify(guards.telemetry)}`);
    } finally {
      await context.close();
    }
  },
};
