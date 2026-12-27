// Suite 08 · 8.G[image_place] — billede-placering-01 (K5 of finde-ux-20261225-1015).
// 1) A picture from Insert › Image used to land in the middle of the view at a size of its own. It now hangs on the
//    mouse as a ghost: the first click sets its corner with OSNAP, then the width is dragged or typed, Enter keeps the
//    size offered. Esc leaves nothing, one Undo removes it, several pictures are placed one after another.
// 2) After IMAGECLIP the grips sat on the corners of the whole picture, out in empty space. They now sit on the clipped edge.
// 3) PDFATTACH is placed the same way.
// 4) IMPORTPOINTS shows the first points read and the delimiter found before Import, and explains a file without points.
// All files are synthetic and made here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MM = 72 / 25.4;
const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
/** A mouse click lands on a whole screen pixel: within one drawing unit at this zoom. */
const about = (a, b) => Math.abs(a - b) <= 1;

/** A one-page vector PDF of 120 × 80 mm with a frame. */
function framePdf() {
  const p = (mm) => (mm * MM).toFixed(3);
  const content = `0.5 w 0 0 0 RG ${p(5)} ${p(5)} ${p(110)} ${p(70)} re S`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p(120)} ${p(80)}] /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function makePng(page, dir, name, color) {
  const b64 = await page.evaluate((color) => {
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 200;
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, 400, 200);
    return c.toDataURL('image/png').split(',')[1];
  }, color);
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}

export default {
  id: 'image_place',
  title: 'A picture or PDF follows the mouse when inserted (corner with OSNAP, width dragged or typed), grips on the clipped edge, IMPORTPOINTS preview',
  commands: ['IMAGEATTACH', 'PDFATTACH', 'IMAGECLIP', 'IMPORTPOINTS', 'UNDO'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTab, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1600, height: 1000 } });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-image-place-'));
    try {
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const ents = async (type) => (await ctx.getActiveDoc(page)).entities.filter((e) => e.type === type);
      const activeIs = (name) => page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name, { timeout: 10000 });
      const idle = () => page.waitForFunction(() => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null, { timeout: 8000 });
      const esc = async () => { for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await waitRaf(page); } };
      const hoverWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y, { steps: 3 });
        await waitRaf(page);
        await page.waitForTimeout(80);
        await waitRaf(page);
      };
      const clickWorld = async (x, y) => {
        await hoverWorld(x, y);
        await page.mouse.down();
        await page.mouse.up();
        await waitRaf(page);
      };
      const tool = async (cmd) => {
        const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await waitRaf(page);
      };
      const chooseWith = async (cmd, files) => {
        await clickRibbonTab(page, 'Insert');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), tool(cmd)]);
        await chooser.setFiles(files);
        await activeIs(cmd);
      };
      /** Red share of the overlay a few screen pixels up and right of a world point (the ghost's lower-left corner). */
      const ghostRedAt = (x, y) => page.evaluate(({ x, y }) => {
        const over = document.querySelector('[data-testid="cad-overlay-canvas"]');
        const k = over.width / over.getBoundingClientRect().width;
        const s = window.__DESK2D_TEST__.worldToScreen(x, y, 0);
        const d = over.getContext('2d').getImageData(Math.round((s.x + 14) * k), Math.round((s.y - 14) * k), 1, 1).data;
        return d[3] > 20 && d[0] > d[1] + 40 && d[0] > d[2] + 40;
      }, { x, y });

      await ctx.startBlankViaRibbon(page);
      const red = await makePng(page, tmpDir, 'photo-red.png', '#e11d48');
      const blue = await makePng(page, tmpDir, 'photo-blue.png', '#2563eb');
      await submitCli(page, 'LINE');
      await submitCli(page, '0,0');
      await submitCli(page, '100,0');
      await esc();
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'W');
      await submitCli(page, '-200,-150');
      await submitCli(page, '600,350');
      await idle().catch(() => {});
      await waitRaf(page);

      let photo = null;
      await recordStep('Picture on the mouse', 'Insert › Image › photo; move the mouse; click near the line end; type 250',
        'Ghost follows the mouse, corner snaps to the endpoint, typed width', async () => {
          await chooseWith('IMAGEATTACH', red);
          await hoverWorld(300, 150);
          assert(await ghostRedAt(300, 150), 'The picture must hang on the mouse as a ghost (red beside the cursor)');
          await hoverWorld(-100, 200);
          assert(await ghostRedAt(-100, 200), 'The ghost must follow the mouse to the new place');
          assert(!(await ghostRedAt(300, 150)), 'The ghost must leave the old place');
          assert((await ents('image')).length === 0, 'Nothing is placed before the click');
          const zoom = (await summary()).camera.zoom;
          await hoverWorld(100 - 3 / zoom, 3 / zoom);
          const snap = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().snap);
          assert(snap?.kind === 'endpoint' && close(snap.point.x, 100) && close(snap.point.y, 0), `The corner must snap to the line end, got ${JSON.stringify(snap)}`);
          await page.mouse.down();
          await page.mouse.up();
          await waitRaf(page);
          assert((await summary()).activeCommand?.name === 'IMAGEATTACH', 'After the corner the width is asked');
          await submitCli(page, '250');
          await idle();
          const [img] = await ents('image');
          assert(img && close(img.position.x, 100) && close(img.position.y, 0) && close(img.width, 250) && close(img.height, 125),
            `The picture must sit at 100,0 at 250×125, got ${JSON.stringify(img && { p: img.position, w: img.width, h: img.height })}`);
          assert((await summary()).selectionIds[0] === img.id, 'The placed picture is selected');
          photo = img;
          return `ghost follows the mouse, corner snapped to (100,0), width 250 → ${img.width}×${img.height}`;
        });

      await recordStep('One Undo, Esc', 'U; Insert › Image, Esc', 'Undo removes the picture; Esc leaves nothing', async () => {
        await submitCli(page, 'U');
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.image ?? 0) === 0, null, { timeout: 6000 });
        assert((await ents('line')).length === 1, 'Undo must keep the line');
        await page.getByTestId('file-notice-calibrate').waitFor({ state: 'hidden', timeout: 3000 });
        await submitCli(page, 'REDO');
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.image ?? 0) === 1, null, { timeout: 6000 });
        const before = (await summary()).entityCount;
        await chooseWith('IMAGEATTACH', blue);
        await hoverWorld(-150, 100);
        await page.keyboard.press('Escape');
        await idle();
        await page.keyboard.press('Escape');
        await clickWorld(-150, 100);
        await clickWorld(-120, 120);
        await idle();
        assert((await summary()).entityCount === before, 'Esc must leave nothing behind');
        assert(!(await page.getByTestId('file-notice-calibrate').isVisible()), 'Esc must not offer to calibrate a cancelled picture');
        assert(!(await ghostRedAt(-150, 100)), 'No ghost after Esc');
        return 'one Undo removed the picture (Redo back); Esc placed nothing';
      });

      await recordStep('Two pictures, width by mouse', 'Insert › Image › two photos; click a corner, click the far corner; then type x,y and Enter',
        'Placed one after another', async () => {
          await esc();
          await chooseWith('IMAGEATTACH', [red, blue]);
          await clickWorld(-180, -100);
          await clickWorld(-80, -60);
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.image ?? 0) === 2, null, { timeout: 6000 });
          assert((await summary()).activeCommand?.name === 'IMAGEATTACH', 'The second picture must follow at once');
          await submitCli(page, '400,-100');
          await submitCli(page, '');
          await idle();
          const imgs = await ents('image');
          assert(imgs.length === 3, `Three pictures expected, got ${imgs.length}`);
          const dragged = imgs.find((e) => about(e.position.x, -180) && about(e.position.y, -100));
          assert(dragged && about(dragged.width, 100) && close(dragged.height / dragged.width, 0.5), `The dragged picture must be 100×50 (width from the mouse), got ${JSON.stringify(dragged && [dragged.width, dragged.height])}`);
          const typed = imgs.find((e) => close(e.position.x, 400) && close(e.position.y, -100));
          assert(typed && close(typed.height / typed.width, 0.5), 'The typed corner keeps the ratio');
          return `dragged 100×50 at (-180,-100); second at (400,-100) ${typed.width}×${typed.height}`;
        });

      await recordStep('Clip, grips on the visible edge', 'IMAGECLIP two corners; select; click the clipped corner grip, click 30,20 further',
        'The grip sits on the clipped corner and moves picture and clip', async () => {
          await esc();
          await clickWorld(photo.position.x + 200, photo.position.y + 60);
          await submitCli(page, 'IMAGECLIP');
          await clickWorld(photo.position.x + 50, photo.position.y + 20);
          await clickWorld(photo.position.x + 170, photo.position.y + 90);
          await page.waitForFunction((id) => {
            const e = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((x) => x.id === id);
            return (e?.clipPolygon?.length ?? 0) >= 3;
          }, photo.id, { timeout: 6000 });
          await esc();
          // The clip corners come from mouse clicks, so take the clipped corner from the drawing.
          const clipped = (await ents('image')).find((e) => e.id === photo.id);
          const cx = Math.min(...clipped.clipPolygon.map((p) => p.x));
          const cy = Math.min(...clipped.clipPolygon.map((p) => p.y));
          await clickWorld(photo.position.x + 100, photo.position.y + 50);
          assert((await summary()).selectionIds.includes(photo.id), 'The clipped picture must be selected by a click on its visible part');
          // A grip is picked with one click and put down with the next.
          await clickWorld(cx, cy);
          const grip = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
          assert(grip?.entityId === photo.id && about(grip.point.x, cx) && about(grip.point.y, cy), `The grip must sit on the clipped corner (${cx},${cy}), got ${JSON.stringify(grip)}`);
          await clickWorld(cx + 30, cy + 20);
          await page.waitForFunction((id) => !window.__DESK2D_TEST__.getOverlayState().activeGrip, photo.id, { timeout: 4000 });
          const moved = (await ents('image')).find((e) => e.id === photo.id);
          assert(about(moved.position.x, photo.position.x + 30) && about(moved.position.y, photo.position.y + 20),
            `The clipped corner grip must move the picture by 30,20, got ${JSON.stringify(moved.position)}`);
          const minX = Math.min(...moved.clipPolygon.map((p) => p.x));
          assert(about(minX, cx + 30) && close(minX - cx, moved.position.x - photo.position.x), `The clip must move with it, got ${minX}`);
          // A click where the picture is cut away does not select it.
          await esc();
          await clickWorld(moved.position.x + 10, moved.position.y + 5);
          assert(!(await summary()).selectionIds.includes(photo.id), 'A click on the cut-away part must miss the picture');
          return `grip at the clipped corner (${cx},${cy}) moved picture and clip by 30,20`;
        });

      await recordStep('PDF underlay on the mouse', 'Insert › PDF Attach › plan.pdf; click 0,-300; type 60', 'Placed at the click, 60 wide', async () => {
        await esc();
        const pdf = path.join(tmpDir, 'plan.pdf');
        fs.writeFileSync(pdf, framePdf());
        await chooseWith('PDFATTACH', pdf);
        await page.waitForTimeout(300);
        await clickWorld(0, -130);
        await submitCli(page, '60');
        await idle();
        const [u] = await ents('pdfunderlay');
        assert(u && about(u.position.x, 0) && about(u.position.y, -130), `The PDF must sit at the click, got ${JSON.stringify(u?.position)}`);
        assert(close(u.scale, 0.5, 1e-6), `A 120 mm page placed 60 wide has scale 0.5, got ${u.scale}`);
        await page.getByTestId('file-notice-calibrate').waitFor({ state: 'visible', timeout: 3000 });
        const notice = await page.getByTestId('file-notice').innerText();
        assert(notice.includes('plan.pdf') && !notice.includes('1:1'), 'A resized underlay must offer calibration without claiming paper size');
        return `PDF at (0,-130), scale ${u.scale}`;
      });

      await recordStep('IMPORTPOINTS preview', 'Insert › ASCII Pts; load a pipe file; change the delimiter; Import',
        'First points with number, X, Y, Z and the delimiter; explanation when nothing is read', async () => {
          await esc();
          const ptsFile = path.join(tmpDir, 'survey.txt');
          fs.writeFileSync(ptsFile, ['Nr|X|Y|Z', ...Array.from({ length: 7 }, (_, i) => `S${i + 1}|${500 + i * 10}|${200 + i * 5}|${12 + i / 10}`)].join('\n'));
          await clickRibbonTab(page, 'Insert');
          await tool('IMPORTPOINTS');
          const dialog = page.locator('[role="dialog"]').filter({ has: page.getByTestId('points-preview') }).first();
          await dialog.waitFor({ timeout: 8000 });
          await dialog.locator('input[type="file"]').setInputFiles(ptsFile);
          const preview = page.getByTestId('points-preview');
          await page.waitForFunction(() => document.querySelector('[data-testid="points-preview"]')?.textContent?.includes('Pipe'), null, { timeout: 6000 });
          const text = await preview.innerText();
          assert(/Delimiter found: Pipe \( \| \)/.test(text) && /Points read: 7/.test(text), `The preview must name the pipe and 7 points, got ${text}`);
          const rows = await preview.locator('tr[data-point-row]').allInnerTexts();
          assert(rows.length === 5 && /S1\s+500\s+200\s+12/.test(rows[0]), `Five rows with number, X, Y and Z expected, got ${JSON.stringify(rows)}`);
          await page.getByTestId('points-delimiter').selectOption(';');
          await page.waitForFunction(() => document.querySelector('[data-testid="points-preview"]')?.textContent?.includes('No points could be read'), null, { timeout: 4000 });
          assert(await preview.locator('table').count() === 0, 'No empty list when nothing is read');
          await page.getByTestId('points-delimiter').selectOption('other');
          await page.getByTestId('points-delimiter-other').fill('|');
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="points-preview"] tr[data-point-row]').length === 5, null, { timeout: 4000 });
          await dialog.locator('button').filter({ hasText: /^Import 7 Point/ }).first().click();
          await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.point ?? 0) === 7, null, { timeout: 6000 });
          return 'pipe found, 5 of 7 rows shown, ";" explains, Other "|" reads again, 7 points imported';
        });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await context.close();
    }
  },
};
