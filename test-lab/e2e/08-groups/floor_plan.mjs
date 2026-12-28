// Suite 08 · 8.G[floor_plan] — Home › Floor Plan in default Core mode (Preview OFF).
//
// An architect looks on the Home tab for walls, doors, openings and rooms. This section draws a room
// the way a user does: Wall (MLINE) with a typed thickness, Door / Window (opens the Symbol Library on
// Doors & Windows), the door stamped on the wall, Wall Opening (one click on the door) and Room Tag
// (one click inside the room). It also checks that the group is not under Wiring and that Annotate
// keeps only the wire tools.
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

export default {
  id: 'floor_plan',
  title: 'Home › Floor Plan in Core: wall, door, wall opening and room tag in one place',
  commands: ['MLINE', 'TOOLPALETTES', 'WALLOPENING', 'ROOMTAG'],

  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    const group = page.getByTestId('ribbon-group-floor-plan');
    const tool = (label) => group.locator('.cad-tool-btn', { hasText: label }).first();
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const clickWorld = async (wx, wy) => {
      const p = await worldToPagePoint(page, wx, wy);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const esc = async () => {
      await page.mouse.move(5, 5);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const zoomWindow = async (x1, y1, x2, y2) => {
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, `${x1},${y1}`);
      await submitCli(page, `${x2},${y2}`);
      await waitRaf(page);
    };
    try {
      await recordStep('Floor Plan group', 'Ribbon Home -> Floor Plan', 'Core discoverability (Preview OFF)', async () => {
        await startBlankViaRibbon(page);
        await clickRibbonTab(page, 'Home');
        assert(await group.isVisible(), 'Home › Floor Plan is not visible in Core');
        assert((await group.locator('.ribbon-group-title').innerText()).trim() === 'Floor Plan', 'Group title is not "Floor Plan"');
        const cmds = await group.locator('.cad-tool-btn').evaluateAll((bs) => bs.map((b) => [b.dataset.ribbonCmd, b.textContent.trim()]));
        assert(JSON.stringify(cmds) === JSON.stringify([['MLINE', 'Wall'], ['TOOLPALETTES', 'Door / Window'], ['WALLOPENING', 'Wall Opening'], ['ROOMTAG', 'Room Area Tag']]),
          `Unexpected Floor Plan tools: ${JSON.stringify(cmds)}`);
        // Every tool is whole and clickable inside the strip
        const whole = await group.evaluate((g) => {
          const strip = g.closest('.cad-ribbon-strip').getBoundingClientRect();
          return [...g.querySelectorAll('button')].every((b) => {
            const r = b.getBoundingClientRect();
            return r.left >= strip.left && r.right <= strip.right && b.scrollWidth <= b.clientWidth + 1 &&
              b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          });
        });
        assert(whole, 'A Floor Plan tool is clipped or covered');
        // Not under Wiring: Annotate keeps only the wire tools
        await clickRibbonTab(page, 'Annotate');
        const wiring = page.getByTestId('ribbon-group-smart-tools');
        assert((await wiring.locator('[data-ribbon-cmd="WALLOPENING"], [data-ribbon-cmd="ROOMTAG"]').count()) === 0, 'Room tools still sit in the Wiring group');
        assert((await wiring.locator('.ribbon-group-title').innerText()).trim() === 'Wiring', 'Annotate group should be titled Wiring');
        await clickRibbonTab(page, 'Home');
        return 'Wall, Door / Window, Wall Opening and Room Tag visible on Home in Core; Wiring has only wire tools';
      });

      let doorId = null;
      await recordStep('Wall (MLINE)', 'Ribbon Home -> Floor Plan -> Wall', 'Verb-First, typed thickness', async () => {
        await tool('Wall').click();
        await waitRaf(page);
        let st = (await summary()).activeCommand;
        assert(st?.name === 'MLINE', `Wall did not start MLINE: ${st?.name}`);
        const width = page.locator('.cli-opt-chip').filter({ hasText:/Width.*150 mm/ });
        assert(await width.isVisible(), 'Current wall thickness not offered at the first pick');
        await width.click();
        await submitCli(page, '150');
        for (const p of ['0,0', '5000,0', '5000,4000', '0,4000']) await submitCli(page, p);
        await submitCli(page, 'C');
        const doc = await getActiveDoc(page);
        const walls = doc.entities.filter((e) => e.type === 'mline');
        assert(walls.length === 1 && near(walls[0].width ?? walls[0].scale ?? 150, 150), `Expected one 150 mm wall, got ${JSON.stringify(walls.map((w) => w.width ?? w.scale))}`);
        await zoomWindow(-800, -800, 5800, 4800);
        return 'One closed 150 mm MLINE wall 5000 × 4000';
      });

      await recordStep('Door / Window', 'Ribbon Home -> Floor Plan -> Door / Window', 'Palette opens on Doors & Windows; canvas stamping', async () => {
        await esc();
        // A user who last browsed another category still lands on Doors & Windows
        await tool('Door / Window').click();
        await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
        await page.locator('[data-testid="symbol-cat-Electrical"]').click();
        await page.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
        await tool('Door / Window').click();
        await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
        assert(await page.locator('[data-testid="symbol-cat-Architectural"]').getAttribute('aria-selected') === 'true',
          'Symbol Library did not open on Doors & Windows');
        // While the palette is open, a second click on Door / Window brings Doors & Windows back
        await page.locator('[data-testid="symbol-cat-All"]').click();
        await tool('Door / Window').click();
        await waitRaf(page);
        assert(await page.locator('[data-testid="symbol-cat-Architectural"]').getAttribute('aria-selected') === 'true',
          'Door / Window did not switch the open palette to Doors & Windows');
        assert((await page.locator('.modal-card').count()) === 0, 'Door / Window opened a blocking modal');
        await page.locator('[data-testid="symbol-place-DOOR-SINGLE-90"]').first().click();
        await waitRaf(page);
        const opening = page.getByTestId('door-opening-width');
        const leaf = page.getByTestId('door-leaf-width');
        assert(+await leaf.inputValue() === 900 && +await opening.inputValue() === 980, 'Door and opening sizes not shown');
        await opening.fill('900');
        await opening.press('Enter');
        await waitRaf(page);
        await clickWorld(2000, 0);
        const plan = await getActiveDoc(page);
        assert(near(plan.entities.find(e=>e.type === 'mline').openings?.[0]?.width,900), 'Chosen opening not cut on placement');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const undone = await getActiveDoc(page);
        assert(!undone.entities.some(e=>e.type === 'insert' || e.openings?.length), 'One Undo must remove both the door and opening');
        await esc();
        await page.locator('[data-testid="symbol-place-DOOR-SINGLE-90"]').first().click();
        await waitRaf(page);
        await clickWorld(2000, 0);
        await esc();
        await page.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
        const doors = (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
        assert(doors.length === 1, `Expected one door on the wall, got ${doors.length}`);
        doorId = doors[0].id;
        assert((await getActiveDoc(page)).entities.some(e=>e.openings?.some(o=>o.insertId===doorId)), 'Door was placed without a wall opening');
        return 'Doors & Windows preselected (closed and open palette); one door stamped on the wall';
      });

      await recordStep('Wall Opening', 'Ribbon Home -> Floor Plan -> Wall Opening', 'Verb-First, one click on the door', async () => {
        await tool('Wall Opening').click();
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'WALLOPENING', 'Wall Opening did not start WALLOPENING');
        const door = (await getActiveDoc(page)).entities.find((e) => e.id === doorId);
        await clickWorld(door.position.x + 450, door.position.y + 400);
        await esc();
        const wall = (await getActiveDoc(page)).entities.find((e) => e.type === 'mline');
        assert(wall.openings?.length === 1, `Door click did not cut an opening: ${JSON.stringify(wall.openings)}`);
        return 'Opening cut in the MLINE wall at the door';
      });

      await recordStep('Room Area Tag', 'Ribbon Home -> Floor Plan -> Room Tag', 'Verb-First, name then one click', async () => {
        await tool('Room Area Tag').click();
        await waitRaf(page);
        assert((await summary()).activeCommand?.name === 'ROOMTAG', 'Room Tag did not start ROOMTAG');
        await submitCli(page, 'Office');
        await clickWorld(2500, 2500);
        await esc();
        const texts = (await getActiveDoc(page)).entities.filter((e) => e.type === 'text');
        const name = texts.find((t) => t.text === 'Office');
        const area = texts.find((t) => /m²/.test(t.text));
        assert(name && area, `Room tag missing after the door opening: ${texts.map((t) => t.text).join(' | ')}`);
        return `Room tagged: ${name.text} ${area.text}`;
      });

      await recordStep('Room Area Tag across open doorway', 'Single-line partition with 900 mm door', 'Closes doorway in area, offers one-click Include next room', async () => {
        await startBlankViaRibbon(page);
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,0');
        await submitCli(page, '8000,5000');
        await submitCli(page, 'LINE');
        await submitCli(page, '4800,0');
        await submitCli(page, '4800,1200');
        await esc();
        await submitCli(page, 'LINE');
        await submitCli(page, '4800,2100');
        await submitCli(page, '4800,5000');
        await esc();
        await zoomWindow(-500, -500, 8500, 5500);
        await tool('Room Area Tag').click();
        await waitRaf(page);
        await submitCli(page, 'Room B');
        await clickWorld(6400, 2500);
        await page.waitForSelector('[data-testid="outcome-roomtag-include-neighbor-btn"]', { timeout: 4000 });
        const docB = await getActiveDoc(page);
        const areaB = docB.entities.find((e) => e.type === 'text' && /m²/.test(e.text));
        assert(areaB && /16[.,]00 m²/.test(areaB.text), `Expected 16.00 m² for Room B across 900 mm doorway, got ${areaB?.text}`);
        assert(docB.entities.filter((e) => e.type === 'line').length === 2, 'ROOMTAG must not add extra lines to the drawing');
        const outcomeText = await page.getByTestId('command-outcome-bar').innerText();
        assert(/900\s*mm/.test(outcomeText), `Outcome bar did not name the 900 mm opening: ${outcomeText}`);
        await page.getByTestId('outcome-roomtag-include-neighbor-btn').click();
        await waitRaf(page);
        const docMerged = await getActiveDoc(page);
        const areaMerged = docMerged.entities.find((e) => e.type === 'text' && /m²/.test(e.text));
        assert(areaMerged && /40[.,]00 m²/.test(areaMerged.text), `Include next room did not update area to 40.00 m², got ${areaMerged?.text}`);
        await esc();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const docUndone = await getActiveDoc(page);
        const areaUndone = docUndone.entities.find((e) => e.type === 'text' && /m²/.test(e.text));
        assert(areaUndone && /16[.,]00 m²/.test(areaUndone.text), `Undo after Include next room did not restore 16.00 m², got ${areaUndone?.text}`);

        // User Test R1 regression: tagging BOTH rooms then clicking Include next room replaces both tags cleanly with 1 combined tag, and toast Undo restores both + "(2 tagged)"
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await tool('Room Area Tag').click();
        await waitRaf(page);
        await submitCli(page, 'Room A');
        await clickWorld(2400, 2500);
        await waitRaf(page);
        await submitCli(page, 'Room B');
        await clickWorld(6400, 2500);
        await page.waitForSelector('[data-testid="outcome-roomtag-include-neighbor-btn"]', { timeout: 4000 });
        await page.getByTestId('outcome-roomtag-include-neighbor-btn').click();
        await waitRaf(page);
        const docBothMerged = await getActiveDoc(page);
        const mergedAreas = docBothMerged.entities.filter((e) => e.type === 'text' && /m²/.test(e.text));
        assert(mergedAreas.length === 1 && /40[.,]00 m²/.test(mergedAreas[0].text), `Expected 1 combined 40.00 m² tag without overlap, got ${mergedAreas.map((t) => t.text).join(', ')}`);
        assert((await summary()).activeCommand?.prompt?.includes('(1 tagged)'), `Expected "(1 tagged)" after absorbing neighbor tag, got ${(await summary()).activeCommand?.prompt}`);
        await page.getByTestId('outcome-undo-btn').click();
        await waitRaf(page);
        const docRestored = await getActiveDoc(page);
        const restoredAreas = docRestored.entities.filter((e) => e.type === 'text' && /m²/.test(e.text));
        assert(restoredAreas.length === 2, `Toast Undo should restore both room tags, got ${restoredAreas.length}`);
        assert((await summary()).activeCommand?.prompt?.includes('(2 tagged)'), `Toast Undo should restore "(2 tagged)", got ${(await summary()).activeCommand?.prompt}`);
        await esc();
        return 'Room B = 16.00 m² (900 mm opening closed) -> one-click Include next room = 40.00 m² (no overlap when both tagged) -> Undo restores 2 tags and count';
      });

      for (const [width, height, gap, name, total] of [
        [1400, 3000, 900, 'Hall / Kontor', '18.60 m²'],
        [850, 1700, 700, 'Teknisk rum', '9.61 m²'],
      ]) {
        for (const both of [false, true]) {
          await recordStep('Room label ' + width + (both ? ' twice' : ' once'), 'Include next room', 'Replace complete labels and undo/redo', async () => {
            await startBlankViaRibbon(page);
            await submitCli(page, 'RECTANG');
            await submitCli(page, '0,0');
            await submitCli(page, (4800 + width) + ',' + height);
            for (const [a, b] of [[0, (height - gap) / 2], [(height + gap) / 2, height]]) {
              await submitCli(page, 'LINE');
              await submitCli(page, '4800,' + a);
              await submitCli(page, '4800,' + b);
              await esc();
            }
            await zoomWindow(-500, -500, 8500, height + 500);
            await tool('Room Area Tag').click();
            await waitRaf(page);
            await submitCli(page, name);
            await clickWorld(4800 + width / 2, height / 2);
            const labels = async () => (await getActiveDoc(page)).entities.filter(e => e.layer === 'A-ROOM');
            const first = await labels();
            assert(first.filter(e => e.type === 'text').length >= 3, 'Expected a wrapped name');
            assert(first.some(e => e.type === 'leader') === (width === 850), 'Wrong outside label placement');
            if (both) await clickWorld(2200, height / 2);
            const before = await labels();
            assert(before.filter(e => e.type === 'text' && /m²/.test(e.text)).length === (both ? 2 : 1), 'Wrong initial label count');
            await page.getByTestId('outcome-roomtag-include-neighbor-btn').click();
            await waitRaf(page);
            const after = await labels();
            assert(after.length === 2 && after[0].text === name && after[1].text.replace(',', '.') === total, 'Stale label part or wrong area');
            await esc();
            for (const [key, expected] of [['Control+z', before], ['Control+y', after]]) {
              await page.keyboard.press(key);
              await waitRaf(page);
              const restored = await labels();
              assert(restored.length === expected.length && restored.every((e, i) => e.id === expected[i].id && e.text === expected[i].text), 'Wrong label after ' + key);
            }
            return name + ' ' + total;
          });
        }
      }

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
