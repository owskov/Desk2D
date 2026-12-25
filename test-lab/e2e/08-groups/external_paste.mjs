// Ctrl+V after copying in another program. Desk2D's own Copy/Paste keeps objects in the app and marks the system
// clipboard; Ctrl+V pastes them while that mark is still there. Content copied later in another program wins: plain
// DXF or SVG text is pasted, anything else gets a visible message in the UI language with a 1-click "Open file…".
const DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'SITE', '10', '512000', '20', '6200000', '30', '0', '11', '512100', '21', '6200000', '31', '0',
  '0', 'CIRCLE', '8', 'SITE', '10', '512050', '20', '6200040', '30', '0', '40', '25',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\r\n');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect x="5" y="5" width="60" height="20"/><circle cx="20" cy="15" r="8"/></svg>';

export default {
  id: 'external_paste',
  title: 'Paste from another program: visible message with Open file, DXF/SVG text pasted, own Copy/Paste unchanged',
  commands: ['PASTECLIP', 'COPYCLIP'],
  async run(ctx) {
    const { assert, submitCli, recordStep, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
      const count = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().entityCount ?? -1);
      const notice = page.getByTestId('file-notice');
      const openBtn = page.getByTestId('paste-open-file');
      const setSystemClipboard = (text) => page.evaluate((t) => navigator.clipboard.writeText(t), text);
      const pressPaste = async () => {
        // A user clicks into the drawing and presses Ctrl+V.
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + box.width - 40, box.y + box.height / 2);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+V');
      };
      // Desk2D's own copy sits on the cursor after Paste; one click in the drawing places it (indsaet-med-punkt-01).
      const placeOwnCopy = async () => {
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PASTECLIP', null, { timeout: 8000 });
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        await page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2 - 20);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      };
      const menuPaste = async () => {
        // A user right-clicks the drawing and chooses Paste.
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + box.width - 40, box.y + box.height / 2);
        await page.keyboard.press('Escape');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
        await page.locator('.cad-context-menu button, [class*="context-menu"] button', { hasText: /^Paste/ }).first().click();
      };
      const expectNotice = async (re, why) => {
        await notice.waitFor({ state: 'visible', timeout: 4000 }).catch(() => undefined);
        const text = (await notice.isVisible()) ? await notice.innerText() : '';
        assert(re.test(text), `${why}: expected a visible message matching ${re}, got "${text}"`);
        return text;
      };
      const closeNotice = async () => {
        if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click();
        await notice.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => undefined);
      };

      await ctx.startBlankViaRibbon(page);

      await recordStep('Paste from another program', 'Ctrl+V on the canvas', 'Foreign content on the system clipboard', async () => {
        await setSystemClipboard('Object copied in another CAD program');
        await pressPaste();
        const text = await expectNotice(/another program.*DXF.*open the file/i, 'Foreign clipboard content');
        assert(await count() === 0, 'Nothing may be added to the drawing');
        const cli = await page.getByTestId('cli-input').inputValue();
        assert(cli === '', `The clipboard text must not land in the command line, got "${cli}"`);
        assert(await openBtn.isVisible(), 'The message must offer Open file…');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 4000 }), openBtn.click()]);
        assert(Boolean(chooser), 'Open file… must open the file picker');
        await page.keyboard.press('Escape');
        return `"${text.split('\n')[0]}" with Open file…, which opens the file picker; drawing unchanged`;
      });

      await recordStep('Paste with nothing copied', 'Ctrl+V and right-click > Paste', 'Empty system clipboard', async () => {
        await closeNotice();
        await setSystemClipboard('');
        await pressPaste();
        await expectNotice(/Nothing to paste.*Ctrl\+C/i, 'Empty clipboard via Ctrl+V');
        await closeNotice();
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
        await page.locator('.cad-context-menu button, [class*="context-menu"] button', { hasText: /^Paste/ }).first().click();
        await expectNotice(/Nothing copied in Desk2D.*Ctrl\+C/i, 'Right-click Paste with nothing copied');
        assert(await openBtn.isVisible(), 'The message must offer Open file…');
        assert(await count() === 0, 'Nothing may be added to the drawing');
        await closeNotice();
        return 'Both paths show a visible next step with Open file…';
      });

      await recordStep('Paste DXF text', 'Ctrl+V', 'Plain DXF text far from the origin', async () => {
        await setSystemClipboard(DXF);
        await pressPaste();
        await expectNotice(/Pasted 2 objects from DXF text/i, 'DXF text');
        assert(await count() === 2, `Expected 2 pasted objects, got ${await count()}`);
        const doc = await ctx.getActiveDoc(page);
        const circle = doc.entities.find((e) => e.type === 'circle');
        assert(circle && circle.center.x === 512050 && circle.center.y === 6200040 && circle.radius === 25,
          `The circle must keep its coordinates, got ${JSON.stringify(circle)}`);
        const pt = await worldToPagePoint(page, 512050, 6200040);
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        assert(pt.x > box.x && pt.x < box.x + box.width && pt.y > box.y && pt.y < box.y + box.height,
          'The view must move to the pasted objects');
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 4000 });
        await closeNotice();
        return 'Line and circle pasted at their own coordinates, shown in the view, and removed with one Undo';
      });

      await recordStep('Paste SVG text', 'Ctrl+V', 'Plain SVG source text', async () => {
        await setSystemClipboard(SVG);
        await pressPaste();
        await expectNotice(/Pasted \d+ objects? from SVG text/i, 'SVG text');
        assert(await count() >= 2, `Expected the SVG shapes, got ${await count()}`);
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 4000 });
        await closeNotice();
        return 'Rectangle and circle pasted; one Undo removes them';
      });

      await recordStep('Paste from the menu', 'Right-click > Paste', 'DXF text on the system clipboard, nothing copied in Desk2D', async () => {
        await setSystemClipboard(DXF);
        await menuPaste();
        await expectNotice(/Pasted 2 objects from DXF text/i, 'Right-click Paste with DXF text');
        assert(await count() === 2, `Expected 2 pasted objects, got ${await count()}`);
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 4000 });
        await closeNotice();
        return 'Right-click Paste pasted the DXF text like Ctrl+V; one Undo removes it';
      });

      await recordStep('Own Copy/Paste unchanged', 'Ctrl+C, Ctrl+V', 'Desk2D copy, nothing newer copied elsewhere', async () => {
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '50,0');
        await submitCli(page, '');
        await page.getByTestId('cli-input').press('Control+A');
        await page.getByTestId('cli-input').press('Control+C');
        // Desk2D also marks the system clipboard with its copy (text that says what it is when pasted elsewhere).
        let systemText = '';
        for (let i = 0; i < 40 && !/^Desk2D objects \(1\)\./.test(systemText); i++) {
          if (i) await page.waitForTimeout(100);
          systemText = await page.evaluate(() => navigator.clipboard.readText());
        }
        assert(/^Desk2D objects \(1\)\. Paste them in Desk2D with Ctrl\+V\.$/.test(systemText),
          `Desk2D's copy must also mark the system clipboard, got "${systemText.slice(0, 80)}"`);
        await page.getByTestId('cli-input').press('Control+V');
        await placeOwnCopy();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 4000 });
        const lines = (await ctx.getActiveDoc(page)).entities.filter((e) => e.type === 'line');
        assert(lines.length === 2 && lines.some((l) => l.p1.x !== 0 || l.p1.y !== 0) && lines.every((l) => Math.abs(l.p2.x - l.p1.x - 50) < 1e-9),
          'The copy must be the Desk2D line, placed where it was clicked');
        assert(!(await notice.isVisible()) || !/clipboard/i.test(await notice.innerText()), 'No external-paste message for an own paste');
        const cli = await page.getByTestId('cli-input').inputValue();
        assert(cli === '', `The clipboard text must not land in the command line, got "${cli}"`);
        await menuPaste();
        await placeOwnCopy();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 3, null, { timeout: 4000 });
        assert(!(await notice.isVisible()) || !/clipboard/i.test(await notice.innerText()), 'No external-paste message for an own paste from the menu');
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 4000 });
        return 'Ctrl+V and right-click Paste put the Desk2D copy on the cursor; one click placed it';
      });

      await recordStep('Newer copy in another program wins', 'Ctrl+C in Desk2D, copy elsewhere, Ctrl+V', 'DXF text, then other content', async () => {
        await setSystemClipboard(DXF);
        await pressPaste();
        await expectNotice(/Pasted 2 objects from DXF text/i, 'DXF text copied after the Desk2D copy');
        assert(await count() === 4, `Expected the 2 DXF objects next to the 2 lines, got ${await count()}`);
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 4000 });
        await closeNotice();
        await setSystemClipboard('Object copied in another CAD program');
        await pressPaste();
        await expectNotice(/another program.*DXF.*open the file/i, 'Other content copied after the Desk2D copy');
        assert(await count() === 2, 'The old Desk2D copy must not be pasted instead');
        await closeNotice();
        await setSystemClipboard(DXF);
        await menuPaste();
        await expectNotice(/Pasted 2 objects from DXF text/i, 'Right-click Paste with DXF text copied after the Desk2D copy');
        assert(await count() === 4, `Right-click Paste: expected the 2 DXF objects, got ${await count() - 2}`);
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2, null, { timeout: 4000 });
        await closeNotice();
        // Another program's own objects are invisible to the browser: the clipboard reads as empty, yet it is newer.
        await setSystemClipboard('');
        await pressPaste();
        await expectNotice(/another program.*DXF.*open the file/i, 'Unreadable content copied after the Desk2D copy (Ctrl+V)');
        assert(await count() === 2, 'Ctrl+V: the old Desk2D copy must not be pasted for newer unreadable content');
        await closeNotice();
        await menuPaste();
        await expectNotice(/another program.*DXF.*open the file/i, 'Unreadable content copied after the Desk2D copy (right-click Paste)');
        assert(await count() === 2, 'Right-click Paste: the old Desk2D copy must not be pasted for newer unreadable content');
        await closeNotice();
        return 'DXF text copied later was pasted with Ctrl+V and with right-click Paste (one Undo each); later foreign or unreadable content got the message, not the old Desk2D objects';
      });

      await recordStep('Paste into another drawing', 'Ctrl+C, + New, Ctrl+V', 'Objects far from the new drawing\'s view', async () => {
        await ctx.startBlankViaRibbon(page);
        await submitCli(page, 'LINE');
        await submitCli(page, '50000,40000');
        await submitCli(page, '50100,40000');
        await submitCli(page, '');
        await page.getByTestId('cli-input').press('Control+A');
        await page.getByTestId('cli-input').press('Control+C');
        let systemText = '';
        for (let i = 0; i < 40 && !/^Desk2D objects \(1\)\./.test(systemText); i++) {
          if (i) await page.waitForTimeout(100);
          systemText = await page.evaluate(() => navigator.clipboard.readText());
        }
        await ctx.startBlankViaRibbon(page);
        await pressPaste();
        await placeOwnCopy();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 4000 });
        const line = (await ctx.getActiveDoc(page)).entities.find((e) => e.type === 'line');
        assert(line, 'The line must be pasted into the new drawing');
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const inBox = (pt) => pt.x > box.x && pt.x < box.x + box.width && pt.y > box.y && pt.y < box.y + box.height;
        let a = null, b = null;
        for (let i = 0; i < 30; i++) {
          a = await worldToPagePoint(page, line.p1.x, line.p1.y);
          b = await worldToPagePoint(page, line.p2.x, line.p2.y);
          if (inBox(a) && inBox(b)) break;
          await page.waitForTimeout(100);
        }
        assert(inBox(a) && inBox(b), `The pasted line must be in view, got ends at ${JSON.stringify([a, b])} for viewport ${JSON.stringify(box)}`);
        return 'The pasted line is shown in the view of the other drawing';
      });

      await recordStep('Paste in the same drawing keeps the view', 'Zoom Extents, Ctrl+A, Ctrl+C, Ctrl+V', 'Copy lands in view', async () => {
        await ctx.startBlankViaRibbon(page);
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,0');
        await submitCli(page, '1000,600');
        await submitCli(page, 'LINE');
        await submitCli(page, '100,100');
        await submitCli(page, '900,500');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await page.waitForTimeout(400);
        await page.getByTestId('cli-input').press('Control+A');
        await page.getByTestId('cli-input').press('Control+C');
        for (let i = 0; i < 40; i++) {
          if (/^Desk2D objects \(2\)\./.test(await page.evaluate(() => navigator.clipboard.readText()))) break;
          await page.waitForTimeout(100);
        }
        const camBefore = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().camera);
        await pressPaste();
        await placeOwnCopy();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 4, null, { timeout: 4000 });
        await page.waitForTimeout(600);
        const camAfter = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().camera);
        assert(Math.abs(camAfter.zoom - camBefore.zoom) < 1e-9 && Math.abs(camAfter.x - camBefore.x) < 1e-6 && Math.abs(camAfter.y - camBefore.y) < 1e-6,
          `A paste that lands in view must leave the view unchanged, camera ${JSON.stringify(camBefore)} -> ${JSON.stringify(camAfter)}`);
        return 'The copy landed in view next to the originals and the view stayed as it was';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
