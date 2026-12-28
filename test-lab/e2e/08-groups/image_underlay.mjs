// Suite 08 · 8.G[image_underlay] — billede-underlag-01 (K2 and K3 of finde-ux-20261225-0031).
// K2: a 1400×950 px picture came in as 160×109 instead of 160×108.5714 (0.4 % stretch, about 20 mm on a 5 m wall after
// calibrating). Every way in now keeps the pixel ratio, the history and Properties show the same number, an older
// stretched picture stays as it was until the user picks "Original aspect ratio".
// K3: new lines vanished over a light scan in the dark theme (and a dark one in the light theme), above all while the
// cursor was on the picture. Model Space now dims the picture on screen and the hover no longer repaints it on top.
// All pictures are synthetic and made in the page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PX_W = 1400;
const PX_H = 950;
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
const fmt = (v) => String(Number(v.toFixed(4)));

async function makePng(page, dir, kind) {
  const b64 = await page.evaluate(({ kind, w, h }) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = kind === 'light' ? '#f4f3ef' : '#1c1c1c';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = kind === 'light' ? '#8a8a8a' : '#6a6a6a';
    g.lineWidth = 6;
    g.strokeRect(100, 100, w - 200, h - 200);
    return c.toDataURL('image/png').split(',')[1];
  }, { kind, w: PX_W, h: PX_H });
  const file = path.join(dir, `scan-${kind}.png`);
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}

/** WCAG contrast between the line and the picture 8 px beside it, on the screen as the user sees it (scene + overlay). */
async function lineContrast(page, a, b) {
  return page.evaluate(({ a, b }) => {
    const hooks = window.__DESK2D_TEST__;
    const scene = document.querySelector('[data-testid="cad-scene-canvas"]');
    const over = document.querySelector('[data-testid="cad-overlay-canvas"]');
    const comp = document.createElement('canvas');
    comp.width = scene.width;
    comp.height = scene.height;
    const g = comp.getContext('2d');
    g.drawImage(scene, 0, 0);
    g.drawImage(over, 0, 0, scene.width, scene.height);
    const k = scene.width / scene.getBoundingClientRect().width;
    const lum = (d) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]);
    };
    const ratios = [];
    for (const t of [0.3, 0.7]) {
      const s = hooks.worldToScreen(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 0);
      const px = Math.round(s.x * k);
      const py = Math.round(s.y * k);
      const Lb = lum(g.getImageData(px, py - Math.round(8 * k), 1, 1).data);
      let best = 1;
      let ink = null;
      for (let dy = -2; dy <= 2; dy++) {
        const d = g.getImageData(px, py + dy, 1, 1).data;
        const L = lum(d);
        const r = (Math.max(L, Lb) + 0.05) / (Math.min(L, Lb) + 0.05);
        if (r > best) { best = r; ink = [d[0], d[1], d[2]]; }
      }
      const bg = g.getImageData(px, py - Math.round(8 * k), 1, 1).data;
      ratios.push({ ratio: Number(best.toFixed(2)), line: ink, picture: [bg[0], bg[1], bg[2]] });
    }
    return ratios;
  }, { a, b });
}

/** Mean brightness of the picture on screen in a small patch (world point), scene canvas only. */
async function patchLuma(page, w) {
  return page.evaluate((w) => {
    const scene = document.querySelector('[data-testid="cad-scene-canvas"]');
    const k = scene.width / scene.getBoundingClientRect().width;
    const s = window.__DESK2D_TEST__.worldToScreen(w.x, w.y, 0);
    const d = scene.getContext('2d').getImageData(Math.round(s.x * k) - 2, Math.round(s.y * k) - 2, 5, 5).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return sum / (d.length / 4);
  }, w);
}

export default {
  id: 'image_underlay',
  title: 'Image underlay: exact pixel ratio on every way in, one-click fix for old stretched images, lines visible over light/dark images in both themes',
  commands: ['IMAGEATTACH', 'COPYCLIP', 'PASTECLIP', 'CALIBRATE', 'IMAGECLIP'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-image-underlay-'));
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const images = async () => (await ctx.getActiveDoc(page)).entities.filter((e) => e.type === 'image');
      const waitImages = (n) => page.waitForFunction((want) => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.image ?? 0) === want, n, { timeout: 10000 });
      const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      const setTheme = async (theme) => {
        for (let i = 0; i < 2; i++) {
          if ((await page.evaluate(() => document.querySelector('[data-theme]')?.getAttribute('data-theme'))) === theme) return;
          await page.locator('button[title="Toggle Dark/Light Canvas Theme"]').first().click();
          await waitRaf(page);
        }
        assert((await page.evaluate(() => document.querySelector('[data-theme]')?.getAttribute('data-theme'))) === theme, `Theme must be ${theme}`);
      };
      const newDrawing = async () => {
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="ribbon-new"]').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
      };
      // billede-placering-01: the picture hangs on the cursor; Enter twice puts it where IMAGEATTACH used to (middle of the
      // view, size offered). Suite 08 image_place covers the mouse.
      const placeWithEnter = async () => {
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, 'IMAGEATTACH', { timeout: 10000 });
        await submitCli(page, '');
        await submitCli(page, '');
      };
      const attachWithRibbon = async (file) => {
        await clickRibbonTab(page, 'Insert');
        const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
        await clickRibbonTool(page, /^Image$/);
        await (await chooser).setFiles(file);
        await placeWithEnter();
      };
      const clickWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      const hoverWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.move(p.x, p.y);
        await waitRaf(page);
        await page.waitForTimeout(120);
        await waitRaf(page);
      };
      const lightPng = await makePng(page, tmpDir, 'light');
      const darkPng = await makePng(page, tmpDir, 'dark');

      let first;
      await recordStep('Attach a picture', 'Ribbon > Insert > Image (0 selection)', 'Verb-first: file picker, exact pixel ratio', async () => {
        await newDrawing();
        await attachWithRibbon(lightPng);
        await waitImages(1);
        [first] = await images();
        assert(close(first.height / first.width, PX_H / PX_W), `Height/width must be ${PX_H}/${PX_W}, got ${first.width}×${first.height}`);
        assert(!Number.isInteger(first.height), `The height must not be rounded (109 was the bug), got ${first.height}`);
        const want = `(${fmt(first.width)}×${fmt(first.height)})`;
        assert((await logText()).includes(`IMAGEATTACH: Placed "scan-light.png" ${want}`), `The history must show ${want}`);
        const shown = await page.locator('input[aria-label="Height"]').inputValue();
        assert(shown === fmt(first.height), `Properties must show the same height as the history (${fmt(first.height)}), got ${shown}`);
        assert((await page.getByTestId('prop-image-aspect').innerText()).includes('As in the image'), 'An unstretched picture needs no fix');
        return `${first.width}×${first.height} (history and Properties ${want})`;
      });

      await recordStep('Lines stay visible over a light picture', 'Dark theme, Ribbon > Home > Line, two clicks, cursor on the picture', 'Hover must not hide the lines', async () => {
        await setTheme('dark');
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        const y = first.position.y + first.height * 0.62;
        const a = { x: first.position.x + first.width * 0.17, y };
        const b = { x: first.position.x + first.width * 0.83, y };
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Line$/);
        await clickWorld(a.x, a.y);
        await clickWorld(b.x, b.y);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.line ?? 0) === 1, null, { timeout: 5000 });
        const line = (await ctx.getActiveDoc(page)).entities.find((e) => e.type === 'line');
        await hoverWorld(first.position.x + first.width * 0.75, first.position.y + first.height * 0.3);
        const hovered = (await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().hoveredId));
        assert(hovered === first.id, `The cursor must be on the picture (hover), got ${hovered}`);
        const ratios = await lineContrast(page, line.p1, line.p2);
        assert(ratios.every((r) => r.ratio >= 3), `A new line over a light picture in the dark theme must keep 3:1 contrast while hovering, got ${JSON.stringify(ratios)}`);
        return `Contrast while hovering the picture: ${ratios.map((r) => r.ratio).join(' / ')} : 1 (${JSON.stringify(ratios[0])})`;
      });

      await recordStep('Opacity has a visible effect', 'Properties > Opacity 0.85 → 0.3', 'Screen only, value saved as typed', async () => {
        await clickWorld(first.position.x + first.width * 0.75, first.position.y + first.height * 0.3);
        const sel = (await summary()).selectionIds;
        assert(sel.length === 1 && sel[0] === first.id, `A click on the picture must select it, got ${JSON.stringify(sel)}`);
        const spot = { x: first.position.x + first.width * 0.3, y: first.position.y + first.height * 0.4 }; // plain paper, off the axes
        const before = await patchLuma(page, spot);
        const field = page.locator('input[aria-label="Opacity"]');
        await field.fill('0.3');
        await field.press('Enter');
        await page.waitForFunction((id) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((e) => e.id === id)?.opacity === 0.3, first.id, { timeout: 5000 });
        await waitRaf(page);
        const after = await patchLuma(page, spot);
        assert(before - after > 15, `Opacity 0.3 must look clearly darker than 0.85 on the dark canvas, got ${before.toFixed(1)} → ${after.toFixed(1)}`);
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction((id) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((e) => e.id === id)?.opacity === 0.85, first.id, { timeout: 5000 });
        return `Brightness ${before.toFixed(1)} → ${after.toFixed(1)}; Undo back to 0.85`;
      });

      await recordStep('Lines stay visible over a dark picture', 'Light theme, Ribbon > Insert > Image + Line', 'Hover must not hide the lines', async () => {
        await newDrawing();
        await setTheme('light');
        await attachWithRibbon(darkPng);
        await waitImages(1);
        const [img] = await images();
        assert(close(img.height / img.width, PX_H / PX_W), 'The dark picture keeps its ratio too');
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        const y = img.position.y + img.height * 0.62;
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Line$/);
        await clickWorld(img.position.x + img.width * 0.17, y);
        await clickWorld(img.position.x + img.width * 0.83, y);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.line ?? 0) === 1, null, { timeout: 5000 });
        const line = (await ctx.getActiveDoc(page)).entities.find((e) => e.type === 'line');
        await hoverWorld(img.position.x + img.width * 0.75, img.position.y + img.height * 0.3);
        const ratios = await lineContrast(page, line.p1, line.p2);
        assert(ratios.every((r) => r.ratio >= 3), `A new line over a dark picture in the light theme must keep 3:1 contrast, got ${JSON.stringify(ratios)}`);
        await setTheme('dark');
        return `Contrast while hovering: ${ratios.map((r) => r.ratio).join(' / ')} : 1`;
      });

      await recordStep('Drag and drop', 'Drop scan-light.png on the window', 'Same exact ratio', async () => {
        await newDrawing();
        await page.evaluate(() => {
          const input = document.createElement('input');
          input.type = 'file';
          input.id = 'image-drop-source';
          input.hidden = true;
          document.body.append(input);
        });
        await page.locator('#image-drop-source').setInputFiles(lightPng);
        await page.evaluate(() => {
          const source = document.querySelector('#image-drop-source');
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(source.files[0]);
          source.remove();
          document.querySelector('.cad-app').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
        });
        await placeWithEnter();
        await waitImages(1);
        const [img] = await images();
        assert(close(img.height / img.width, PX_H / PX_W), `A dropped picture must keep ${PX_W}×${PX_H}, got ${img.width}×${img.height}`);
        first = img;
        return `${img.width}×${img.height}`;
      });

      await recordStep('Copy and paste', 'Click the picture, Ctrl+C, Ctrl+V', 'The copy has the same size', async () => {
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await clickWorld(first.position.x + first.width * 0.75, first.position.y + first.height * 0.3);
        assert((await summary()).selectionIds[0] === first.id, 'The picture must be selected before copying');
        await page.getByTestId('cli-input').press('Control+C');
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + box.width - 30, box.y + 30);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+V');
        // The copy sits on the cursor (indsaet-med-punkt-01): one click places it.
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PASTECLIP', null, { timeout: 8000 });
        await page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2 - 20);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await waitImages(2);
        const all = await images();
        assert(all.every((e) => e.width === first.width && e.height === first.height), `The pasted copy must keep ${first.width}×${first.height}, got ${all.map((e) => `${e.width}×${e.height}`)}`);
        return `Both ${first.width}×${first.height}`;
      });

      await recordStep('Save and open again', 'File > Open the saved .f2d', 'Reload keeps the exact height', async () => {
        const saved = path.join(tmpDir, 'Plan.f2d');
        fs.writeFileSync(saved, await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        const tabs = (await summary()).tabCount;
        await page.locator('[data-testid="file-open-input"]').setInputFiles(saved);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n + 1, tabs, { timeout: 8000 });
        await waitImages(2);
        const all = await images();
        assert(all.every((e) => e.height === first.height && e.width === first.width), `Reopened pictures must keep ${first.width}×${first.height}`);
        return `Reopened: ${all.map((e) => `${e.width}×${e.height}`).join(', ')}`;
      });

      await recordStep('An older stretched picture', 'File > Open a drawing with 160×109, Properties > Original aspect ratio, Undo', 'Never changed by itself; one click fixes it', async () => {
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        const img = project.document.entities.find((e) => e.type === 'image');
        project.document.entities = [{ ...img, width: 160, height: 109 }];
        project.document.name = 'Old';
        const old = path.join(tmpDir, 'Old.f2d');
        fs.writeFileSync(old, JSON.stringify(project));
        const tabsBefore = (await summary()).tabCount;
        await page.locator('[data-testid="file-open-input"]').setInputFiles(old);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n + 1, tabsBefore, { timeout: 8000 });
        await waitImages(1);
        let [pic] = await images();
        assert(pic.width === 160 && pic.height === 109, `Opening must not change an existing picture, got ${pic.width}×${pic.height}`);
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await clickWorld(pic.position.x + 120, pic.position.y + 30);
        const fix = page.getByTestId('prop-image-original-aspect');
        await fix.waitFor({ state: 'visible', timeout: 5000 });
        await fix.click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities[0].height !== 109, null, { timeout: 5000 });
        [pic] = await images();
        assert(pic.width === 160 && close(pic.height, (160 * PX_H) / PX_W), `One click must give 160×${(160 * PX_H) / PX_W}, got ${pic.width}×${pic.height}`);
        assert((await page.locator('input[aria-label="Height"]').inputValue()) === '108.5714', 'Properties must show 108.5714 after the fix');
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities[0].height === 109, null, { timeout: 5000 });
        return 'Opened as 160×109, fixed to 160×108.571428… with one click, one Undo back';
      });

      await recordStep('Snap, calibrate and clip', 'Line to a picture corner, CALIBRATE on two corners, IMAGECLIP', 'Work as before, ratio kept', async () => {
        await newDrawing();
        await attachWithRibbon(lightPng);
        await waitImages(1);
        let [img] = await images();
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        const zoom = (await summary()).camera.zoom;
        const near = 3 / zoom; // 3 px off the corner
        // Snap: the corner of the picture is an endpoint.
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Line$/);
        await hoverWorld(img.position.x + img.width - near, img.position.y + near);
        const snap = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().snap);
        assert(snap && snap.kind === 'endpoint' && close(snap.point.x, img.position.x + img.width, 1e-6) && close(snap.point.y, img.position.y, 1e-6),
          `The picture corner must snap as an endpoint, got ${JSON.stringify(snap)}`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        // Calibrate: the bottom edge is really 5000 mm.
        await clickWorld(img.position.x + img.width * 0.75, img.position.y + img.height * 0.3);
        await submitCli(page, 'CALIBRATE');
        await clickWorld(img.position.x + near, img.position.y + near);
        await clickWorld(img.position.x + img.width - near, img.position.y + near);
        await submitCli(page, '5000');
        // The preview is shown first; the user confirms with Apply.
        await page.locator('.cli-prompt-bar button, .cli-options button, button').filter({ hasText: /^Apply$/ }).first().click();
        await page.waitForFunction(() => {
          const e = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((x) => x.type === 'image');
          return e && Math.abs(e.width - 5000) < 1e-6;
        }, null, { timeout: 6000 });
        [img] = await images();
        assert(close(img.height, (5000 * PX_H) / PX_W, 1e-9), `After calibrating to 5000 the height must be ${(5000 * PX_H) / PX_W}, got ${img.height}`);
        // Clip: a rectangle inside the picture.
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await clickWorld(img.position.x + img.width * 0.75, img.position.y + img.height * 0.3);
        await submitCli(page, 'IMAGECLIP');
        await clickWorld(img.position.x + img.width * 0.2, img.position.y + img.height * 0.2);
        await clickWorld(img.position.x + img.width * 0.8, img.position.y + img.height * 0.8);
        await page.waitForFunction(() => {
          const e = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((x) => x.type === 'image');
          return (e?.clipPolygon?.length ?? 0) >= 3;
        }, null, { timeout: 6000 });
        [img] = await images();
        return `Corner snapped; calibrated to 5000 × ${img.height}; clipped with ${img.clipPolygon.length} corners`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await context.close();
    }
  },
};
