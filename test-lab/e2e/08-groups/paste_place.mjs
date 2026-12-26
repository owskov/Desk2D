// Suite 08 · 8.G[paste_place] — indsaet-med-punkt-01 (K5 of finde-ux-20261225-2354). Objects copied in another
// drawing were pasted at a fixed place, with no ghost and no point to pick, and the cm → mm conversion was only in
// the history. Now Ctrl+V and right-click Paste put the copy on the cursor with a ghost and full OSNAP: a click or a
// typed x,y places it, Esc leaves nothing behind, a unit conversion is shown on the canvas, one Undo removes the
// paste, and PASTEORIG puts it at the coordinates it was copied from.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// A 10 × 5 cm plate far from the origin with a hole, in a drawing that declares centimeters ($INSUNITS 5).
const line = (x1, y1, x2, y2) => ['0', 'LINE', '8', 'PLATE', '10', String(x1), '20', String(y1), '30', '0', '11', String(x2), '21', String(y2), '31', '0'];
const CM_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '5', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  ...line(5000, 3000, 5010, 3000), ...line(5010, 3000, 5010, 3005), ...line(5010, 3005, 5000, 3005), ...line(5000, 3005, 5000, 3000),
  '0', 'CIRCLE', '8', 'PLATE', '10', '5005', '20', '3002.5', '30', '0', '40', '1',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\r\n');

export default {
  id: 'paste_place',
  title: 'Paste on the cursor: ghost + OSNAP, click or x,y places, Esc leaves nothing, units shown, one Undo, PASTEORIG',
  commands: ['COPYCLIP', 'PASTECLIP', 'PASTEORIG'],
  async run(ctx) {
    const { assert, submitCli, recordStep, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-paste-place-'));
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const count = async () => (await summary()).entityCount;
      const waitCount = (n) => page.waitForFunction((want) => window.__DESK2D_TEST__.getStateSummary().entityCount === want, n, { timeout: 8000 });
      const waitCommand = (name) => page.waitForFunction((want) => (window.__DESK2D_TEST__.getStateSummary().activeCommand?.name ?? null) === want, name, { timeout: 8000 });
      const plate = async () => {
        const doc = await ctx.getActiveDoc(page);
        const lines = doc.entities.filter((e) => e.type === 'line' && e.layer === 'PLATE');
        const xs = lines.flatMap((l) => [l.p1.x, l.p2.x]);
        const ys = lines.flatMap((l) => [l.p1.y, l.p2.y]);
        return { lines, circles: doc.entities.filter((e) => e.type === 'circle'), minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
      };
      const copyAll = async (n) => {
        await page.getByTestId('cli-input').press('Control+A');
        await page.getByTestId('cli-input').press('Control+C');
        for (let i = 0; i < 40; i++) {
          if ((await page.evaluate(() => navigator.clipboard.readText())).startsWith(`Desk2D objects (${n}).`)) break;
          await page.waitForTimeout(100);
        }
      };
      // The user moves the mouse into the drawing (the copy then sits on the cursor) and presses Ctrl+V.
      const hoverWorld = async (x, y, dx = 0, dy = 0) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.move(pt.x + dx - 30, pt.y + dy - 20);
        await page.mouse.move(pt.x + dx, pt.y + dy, { steps: 4 });
        return { x: pt.x + dx, y: pt.y + dy };
      };
      const ctrlV = async () => {
        await page.keyboard.press('Control+V');
      };

      await recordStep('Copy from a cm drawing', 'Open DXF ($INSUNITS cm), Ctrl+A, Ctrl+C', 'Source drawing in centimeters, far from the origin', async () => {
        const file = path.join(tmpDir, 'Plate-cm.dxf');
        fs.writeFileSync(file, CM_DXF);
        await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
        await waitCount(5);
        const doc = await ctx.getActiveDoc(page);
        assert(doc.settings.units === 'cm', `The DXF must open in cm, got ${doc.settings.units}`);
        await copyAll(5);
        return 'A 10 × 5 cm plate with a hole at (5000, 3000) cm copied';
      });

      let undoBefore = 0;
      await recordStep('Ctrl+V puts the copy on the cursor', 'New mm drawing, LINE, hover, Ctrl+V', 'Other drawing, other units', async () => {
        await page.keyboard.press('Escape');
        await page.locator('select.sample-select').selectOption('blank-mm');
        await waitCount(0);
        await submitCli(page, 'LINE');
        await submitCli(page, '0,0');
        await submitCli(page, '200,0');
        await submitCli(page, '');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-100,-150');
        await submitCli(page, '500,250');
        await waitCount(1);
        undoBefore = (await summary()).undoDepth;
        await hoverWorld(100, 120);
        await ctrlV();
        await waitCommand('PASTECLIP');
        assert(await count() === 1, 'Nothing may be added before the user places the copy');
        const notice = page.getByTestId('command-notice');
        await notice.waitFor({ state: 'visible', timeout: 4000 });
        const text = await notice.innerText();
        assert(/Scaled 10: centimeters to millimeters/.test(text), `The conversion must be shown on the canvas while placing, got "${text}"`);
        if (process.env.PASTE_PLACE_SHOTS) {
          await hoverWorld(150, 80);
          await page.screenshot({ path: path.join(process.env.PASTE_PLACE_SHOTS, 'paste-ghost-cm-to-mm.png') });
        }
        return `Placement started; canvas shows "${text}"`;
      });

      await recordStep('Click with OSNAP places the corner', 'Hover near the line end, click', 'Endpoint snap', async () => {
        // A few pixels off the end of the line: OSNAP pulls the copy's lower-left corner onto (200, 0).
        const at = await hoverWorld(200, 0, 4, -3);
        await page.mouse.click(at.x, at.y);
        await waitCount(6);
        const s = await summary();
        assert(s.activeCommand === null, `Placement must end after the click, got ${JSON.stringify(s.activeCommand)}`);
        const p = await plate();
        assert(close(p.minX, 200) && close(p.minY, 0), `The lower-left corner must snap to (200, 0), got (${p.minX}, ${p.minY})`);
        assert(close(p.maxX - p.minX, 100) && close(p.maxY - p.minY, 50), `10 × 5 cm must become 100 × 50 mm, got ${p.maxX - p.minX} × ${p.maxY - p.minY}`);
        assert(p.circles.length === 1 && close(p.circles[0].radius, 10) && close(p.circles[0].center.x, 250) && close(p.circles[0].center.y, 25),
          `The hole must keep its place and real size, got ${JSON.stringify(p.circles[0])}`);
        assert(s.undoDepth === undoBefore + 1, `The paste must be one Undo step, depth ${undoBefore} -> ${s.undoDepth}`);
        return `Plate placed at (200, 0), 100 × 50 mm, hole r 10 at (250, 25); one Undo step`;
      });

      await recordStep('One Undo removes the whole paste', 'Ribbon Undo', 'After a placed paste', async () => {
        await page.getByTestId('ribbon-undo').click();
        await waitCount(1);
        return 'All 5 pasted objects removed with one Undo';
      });

      await recordStep('Esc cancels without a trace', 'Ctrl+V, Esc', 'Nothing placed', async () => {
        await hoverWorld(100, 120);
        await ctrlV();
        await waitCommand('PASTECLIP');
        await page.keyboard.press('Escape');
        await waitCommand(null);
        const s = await summary();
        assert(s.entityCount === 1 && s.undoDepth === undoBefore, `Esc must leave the drawing and the Undo list as they were, got ${s.entityCount} objects, depth ${s.undoDepth}`);
        return 'Esc ended the placement; drawing and Undo list unchanged';
      });

      await recordStep('Typed x,y places the corner', 'Right-click > Paste, type 300,100', 'Keyboard placement', async () => {
        const at = await hoverWorld(100, 120);
        await page.mouse.click(at.x, at.y, { button: 'right' });
        await page.locator('.cad-context-menu button, [class*="context-menu"] button', { hasText: /^Paste/ }).first().click();
        await waitCommand('PASTECLIP');
        await submitCli(page, '300,100');
        await waitCount(6);
        const p = await plate();
        assert(close(p.minX, 300) && close(p.minY, 100), `Typed 300,100 must put the corner there, got (${p.minX}, ${p.minY})`);
        await page.getByTestId('ribbon-undo').click();
        await waitCount(1);
        return 'Right-click Paste, then 300,100 placed the corner at (300, 100)';
      });

      await recordStep('Paste in the middle of LINE', 'LINE, click a point, Ctrl+V, click, then the line goes on', 'A running command waits', async () => {
        await submitCli(page, 'LINE');
        const first = await hoverWorld(0, -100);
        await page.mouse.click(first.x, first.y);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.step === 1, null, { timeout: 4000 });
        await hoverWorld(300, 100);
        await ctrlV();
        await waitCommand('PASTECLIP');
        const at = await hoverWorld(300, 100);
        await page.mouse.click(at.x, at.y);
        await waitCount(6);
        await waitCommand('LINE');
        await submitCli(page, '100,-100');
        await submitCli(page, '');
        await waitCount(7);
        const doc = await ctx.getActiveDoc(page);
        // The second point was typed (100,-100); the first was the click near (0,-100) before the paste.
        const drawn = doc.entities.find((e) => e.type === 'line' && e.layer !== 'PLATE' && close(e.p2.x, 100) && close(e.p2.y, -100));
        assert(drawn && Math.abs(drawn.p1.x) < 2 && Math.abs(drawn.p1.y + 100) < 2,
          `LINE must go on from its first point after the paste, got ${JSON.stringify(doc.entities.filter((e) => e.type === 'line' && e.layer !== 'PLATE').map((e) => [e.p1, e.p2]))}`);
        await page.getByTestId('ribbon-undo').click();
        await waitCount(6);
        await page.getByTestId('ribbon-undo').click();
        await waitCount(1);
        return 'The paste was placed while LINE waited; LINE then went on from its first point; two Undo steps (line, paste)';
      });

      await recordStep('PASTEORIG keeps the copied coordinates', 'PASTEORIG', 'Other drawing', async () => {
        await submitCli(page, 'PASTEORIG');
        await waitCount(6);
        const p = await plate();
        assert(close(p.minX, 50000) && close(p.minY, 30000) && close(p.maxX, 50100), `PASTEORIG must keep (5000, 3000) cm = (50000, 30000) mm, got (${p.minX}, ${p.minY})`);
        // The view moves in the render after the paste (the zoom runs in an effect), so wait for it instead of reading
        // the first frame. Under load that frame can still show the old view (paste_place, startup-cleanup-sprog-02).
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        const plateInView = async () => {
          const pt = await worldToPagePoint(page, 50050, 30025);
          return pt.x > box.x && pt.x < box.x + box.width && pt.y > box.y && pt.y < box.y + box.height;
        };
        const atOnce = await plateInView();
        if (process.env.PASTE_PLACE_SHOTS) {
          await page.screenshot({ path: path.join(process.env.PASTE_PLACE_SHOTS, 'pasteorig-at-once.png') });
          console.log(`[paste_place] PASTEORIG plate in view at once: ${atOnce}`);
        }
        let inView = atOnce;
        for (let i = 0; !inView && i < 40; i++) { await waitRaf(page); await page.waitForTimeout(50); inView = await plateInView(); }
        if (process.env.PASTE_PLACE_SHOTS) await page.screenshot({ path: path.join(process.env.PASTE_PLACE_SHOTS, 'pasteorig-after.png') });
        assert(inView, 'The view must move to the plate pasted outside it');
        await page.getByTestId('ribbon-undo').click();
        await waitCount(1);
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'W');
        await submitCli(page, '-100,-150');
        await submitCli(page, '500,250');
        return 'PASTEORIG pasted at (50000, 30000) mm without asking for a point and showed it; one Undo removed it';
      });

      await recordStep('Same drawing: copy on the cursor too', 'Ctrl+A, Ctrl+C, Ctrl+V, click', 'Copy within one drawing', async () => {
        await copyAll(1);
        await hoverWorld(0, 150);
        await ctrlV();
        await waitCommand('PASTECLIP');
        const at = await hoverWorld(0, 150);
        await page.mouse.click(at.x, at.y);
        await waitCount(2);
        const lines = (await ctx.getActiveDoc(page)).entities.filter((e) => e.type === 'line');
        const copy = lines.find((l) => Math.abs(l.p1.y) > 1);
        assert(copy && close(copy.p2.x - copy.p1.x, 200) && Math.abs(copy.p1.y - 150) < 3, `The copy must land on the cursor, got ${JSON.stringify(copy)}`);
        // In the drawing it came from there is no "Original position", and PASTEORIG says why.
        await submitCli(page, 'PASTEORIG');
        await page.waitForFunction(() => Array.from(document.querySelectorAll('.cli-log-line')).some((n) => /PASTEORIG: The copy is from this drawing/.test(n.textContent || '')), null, { timeout: 4000 });
        assert(await count() === 2, 'PASTEORIG must not paste on top of the originals');
        return `The copied line landed at y=${copy.p1.y.toFixed(2)} where it was clicked; PASTEORIG here explains instead of covering the original`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
