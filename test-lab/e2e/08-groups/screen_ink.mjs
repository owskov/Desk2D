// Suite 08 · 8.G[screen_ink] — sort-paa-moerkt-01 (K4 of finde-ux-20261225-0235 and the image underlay follow-up).
// K4: an SVG logo with black strokes came in black and was nearly invisible on the dark canvas (1.18 : 1). Model Space
// now shows black and very dark colours visibly on the dark canvas and white and very light ones on the light canvas
// (at least 3 : 1, hue kept, different colours stay different). The drawing, the file and the paper sheet keep the
// colours. Images: a scan stays dimmed as an underlay; Properties › Show as underlay off shows a photo at full strength.
// graatoner-laerred-01: the drawing greys (ACI 250-255, 8, 9, 7, RGB black) can be told apart in both themes. Black on
// the dark canvas and white on the light one are shown as colour 7; the other greys keep their order with at least
// 1.24 : 1 between neighbours, also inside blocks; dark saturated colours stay apart from black.
// All content is synthetic and made here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="90" viewBox="0 0 300 90">
<g fill="none" stroke="#000000" stroke-width="2"><rect x="10" y="10" width="280" height="70"/><path d="M30 70 L60 20 L90 70 Z"/>
<circle cx="140" cy="45" r="25"/><path d="M190 20 L190 70 M190 45 L240 20 M190 45 L240 70"/></g></svg>`;
const PALE = ['#ffffff', '#f0f0f0', '#ffff00', '#ffffcc', '#00ff00', '#34c759'];
/** Dark to light in the file: RGB black, ACI 250, 251, 252, 253, 8, 254, 9, 7, 255. */
const GREYS = ['#000000', '#333333', '#505050', '#696969', '#828282', '#8b949e', '#bebebe', '#c9d1d9', '#e6edf3', '#ffffff'];
/** Shown as colour 7, out of the grey ramp: black on the dark canvas, colour 7 and white on the light one. */
const AS_SEVEN = { dark: ['#000000', '#e6edf3'], light: ['#e6edf3', '#ffffff'] };
const PANES = { dark: [[0x14, 0x18, 0x20], [0x10, 0x14, 0x1c]], light: [[0xf8, 0xfa, 0xfc], [0xf1, 0xf5, 0xf9]] };

/** Most contrasting pixel within ±3 px of a world point against the background at another world point (scene canvas). */
const contrastAt = (page, w, bgW) => page.evaluate(({ w, bgW }) => {
  const c = document.querySelector('[data-testid="cad-scene-canvas"]');
  const k = c.width / c.getBoundingClientRect().width;
  const g = c.getContext('2d');
  const hooks = window.__DESK2D_TEST__;
  const s = hooks.worldToScreen(w.x, w.y, 0);
  const b = hooks.worldToScreen(bgW.x, bgW.y, 0);
  const lum = (d) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); };
  const bg = g.getImageData(Math.round(b.x * k), Math.round(b.y * k), 1, 1).data;
  let best = 1, ink = null;
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) {
    const d = g.getImageData(Math.round(s.x * k) + dx, Math.round(s.y * k) + dy, 1, 1).data;
    const r = (Math.max(lum(d), lum(bg)) + 0.05) / (Math.min(lum(d), lum(bg)) + 0.05);
    if (r > best) { best = r; ink = [d[0], d[1], d[2]]; }
  }
  return { ratio: Number(best.toFixed(2)), ink, bg: [bg[0], bg[1], bg[2]] };
}, { w, bgW });

/** Pixel colours (scene canvas) at world points. */
const pixelsAt = (page, pts) => page.evaluate((pts) => {
  const c = document.querySelector('[data-testid="cad-scene-canvas"]');
  const k = c.width / c.getBoundingClientRect().width;
  const g = c.getContext('2d');
  return pts.map((p) => {
    const s = window.__DESK2D_TEST__.worldToScreen(p.x, p.y, 0);
    return Array.from(g.getImageData(Math.round(s.x * k), Math.round(s.y * k), 1, 1).data).slice(0, 3);
  });
}, pts);
const lum = (d) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); };
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const hexRgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));

export default {
  id: 'screen_ink',
  title: 'Imported black is visible on the dark canvas and white on the light one (≥ 3:1, file unchanged), images as underlay or at full strength',
  commands: ['SVGIMPORT', 'OPEN', 'IMAGEATTACH'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 } });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-screen-ink-'));
    try {
      const doc = () => ctx.getActiveDoc(page);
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
      const zoomExtents = async () => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await page.mouse.move(4, 600); // off the canvas: no hover
        await waitRaf(page);
      };
      const openProject = async (name, mutate) => {
        const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        mutate(project.document);
        project.document.name = name;
        const file = path.join(tmp, `${name}.f2d`);
        fs.writeFileSync(file, JSON.stringify(project));
        const tabs = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
        await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n + 1, tabs, { timeout: 8000 });
        await waitRaf(page);
      };
      const props = (id, color) => ({ id, layer: '0', color, linetype: 'CONTINUOUS', lineweight: -1, ltscale: 1, visible: true });
      const square = (x, y, s) => [[{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]];

      let circle;
      await recordStep('Black SVG logo on the dark canvas', 'Dark theme, Ribbon > Insert > SVG Import (0 selected), width 80 mm, Import', 'K4: the black logo must be clearly visible', async () => {
        await newDrawing();
        await setTheme('dark');
        const logo = path.join(tmp, 'Logo.svg');
        fs.writeFileSync(logo, LOGO);
        await clickRibbonTab(page, 'Insert');
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 8000 }),
          page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="SVGIMPORT"]').first().click(),
        ]);
        await chooser.setFiles(logo);
        await page.getByTestId('svg-import-dialog').waitFor({ state: 'visible', timeout: 8000 });
        await page.getByTestId('svg-import-width').fill('80');
        await page.getByTestId('svg-import-ok').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0, null, { timeout: 8000 });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await zoomExtents();
        const d = await doc();
        circle = d.entities.find((e) => e.type === 'circle');
        assert(circle, 'The logo must bring its circle');
        assert(d.entities.every((e) => e.color === '#000000'), `The drawing must keep the logo black, got ${[...new Set(d.entities.map((e) => e.color))]}`);
        const probe = { x: circle.center.x - circle.radius, y: circle.center.y };
        const c = await contrastAt(page, probe, { x: circle.center.x - circle.radius * 0.5, y: circle.center.y });
        assert(c.ratio >= 3, `The black logo must show at ≥ 3:1 on the dark canvas, got ${JSON.stringify(c)}`);
        return `Contrast ${c.ratio} : 1 (line ${c.ink}, canvas ${c.bg}); file colours stay #000000`;
      });

      await recordStep('Selected black logo', 'Click on the circle of the logo', 'Selection stays blue, distinct from the shown black', async () => {
        const p = await worldToPagePoint(page, circle.center.x - circle.radius, circle.center.y);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        const sel = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).selectionIds;
        assert(sel.includes(circle.id), `A click on the circle must select it, got ${JSON.stringify(sel)}`);
        const [px] = await pixelsAt(page, [{ x: circle.center.x + circle.radius, y: circle.center.y }]);
        const near = await contrastAt(page, { x: circle.center.x + circle.radius, y: circle.center.y }, { x: circle.center.x + circle.radius * 0.5, y: circle.center.y });
        assert(near.ink && near.ink[2] > near.ink[0] + 40, `The selected circle must be drawn in the blue selection colour, got ${JSON.stringify(near)} (${px})`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `Selected circle ${near.ink} (blue), unselected logo shown as colour 7`;
      });

      for (const theme of ['dark', 'light']) {
        await recordStep(`Grey layers on the ${theme} canvas`, `${theme} theme, File > Open a drawing with fills in ACI 250-255, 8, 9, 7 and RGB black, the same greys in a block (BYBLOCK) and navy next to black`, 'Every grey ≥ 3:1, black/white as colour 7, the other greys in order and ≥ 1.24:1 apart; blocks the same; file unchanged', async () => {
          await setTheme(theme);
          await openProject(`Greys-${theme}`, (d) => {
            d.entities = GREYS.map((c, i) => ({ ...props(`g${i}`, c), type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0, loops: square(i * 14, 0, 10) }));
            d.blocks = { ...(d.blocks ?? {}), GREYBLK: { name: 'GREYBLK', basePoint: { x: 0, y: 0 }, entities: [
              { ...props('child', 'BYBLOCK'), type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0, loops: square(0, 0, 10) }] } };
            GREYS.forEach((c, i) => d.entities.push({ ...props(`b${i}`, c), type: 'insert', blockName: 'GREYBLK', position: { x: i * 14, y: -16 }, scaleX: 1, scaleY: 1, rotation: 0 }));
            ['#000000', '#0a1f44', '#000080'].forEach((c, i) => d.entities.push({ ...props(`n${i}`, c), type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0, loops: square(i * 14, -32, 10) }));
          });
          await zoomExtents();
          const ink = await pixelsAt(page, GREYS.map((_, i) => ({ x: i * 14 + 5, y: 5 })));
          const inBlock = await pixelsAt(page, GREYS.map((_, i) => ({ x: i * 14 + 5, y: -11 })));
          const navy = await pixelsAt(page, [0, 1, 2].map((i) => ({ x: i * 14 + 5, y: -27 })));
          const rows = GREYS.map((c, i) => ({ c, ink: ink[i], canvas: Number(Math.min(...PANES[theme].map((p) => ratio(ink[i], p))).toFixed(2)) }));
          assert(rows.every((r) => r.canvas >= 3), `Every grey must show at ≥ 3:1 on both ${theme} panes, got ${JSON.stringify(rows)}`);
          const seven = rows[GREYS.indexOf('#e6edf3')].ink.join(',');
          for (const c of AS_SEVEN[theme]) assert(rows[GREYS.indexOf(c)].ink.join(',') === seven, `${c} must be shown as colour 7 on the ${theme} canvas, got ${JSON.stringify(rows)}`);
          const ramp = rows.filter((r) => !AS_SEVEN[theme].includes(r.c));
          const steps = [];
          for (let i = 1; i < ramp.length; i++) {
            const step = Number(ratio(ramp[i].ink, ramp[i - 1].ink).toFixed(3));
            const file = ratio(hexRgb(ramp[i].c), hexRgb(ramp[i - 1].c));
            steps.push(`${ramp[i - 1].c}→${ramp[i].c} ${step}`);
            assert(lum(ramp[i].ink) > lum(ramp[i - 1].ink), `Greys must keep their order on the ${theme} canvas: ${steps.join(', ')}`);
            assert(step >= Math.min(1.24, file - 0.005), `Neighbouring greys must stay ≥ 1.24:1 apart on the ${theme} canvas: ${steps.join(', ')}`);
          }
          assert(inBlock.every((px, i) => px.join(',') === ink[i].join(',')), `A grey block (BYBLOCK) must look like the grey itself: ${JSON.stringify({ ink, inBlock })}`);
          const de = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));
          assert(de(navy[0], navy[1]) > 40 && de(navy[0], navy[2]) > 40 && de(navy[1], navy[2]) > 8, `Navy and dark blue must differ from black and each other: ${JSON.stringify(navy)}`);
          const colors = (await doc()).entities.filter((e) => e.type === 'hatch').map((e) => e.color).slice(0, GREYS.length);
          assert(JSON.stringify(colors) === JSON.stringify(GREYS), `The drawing keeps its colours, got ${colors}`);
          return `${rows.map((r) => `${r.c}→${'#' + r.ink.map((v) => v.toString(16).padStart(2, '0')).join('')} ${r.canvas}:1`).join(', ')}; steps ${steps.join(', ')}`;
        });
      }

      await recordStep('White and light colours on the light canvas', 'Light theme, File > Open a drawing with white, light grey, yellow, pale yellow and green fills', '≥ 3:1, every colour its own shade', async () => {
        await setTheme('light');
        await openProject('Pale', (d) => {
          d.entities = PALE.map((c, i) => ({ ...props(`p${i}`, c), type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0, loops: square(i * 14, 0, 10) }));
        });
        await zoomExtents();
        const ink = await pixelsAt(page, PALE.map((_, i) => ({ x: i * 14 + 5, y: 5 })));
        const bg = await pixelsAt(page, PALE.map((_, i) => ({ x: i * 14 + 5, y: 14 })));
        const rows = PALE.map((c, i) => ({ c, ink: ink[i].join(','), ratio: Number(ratio(ink[i], bg[i]).toFixed(2)) }));
        assert(rows.every((r) => r.ratio >= 3), `Every light colour must show at ≥ 3:1 on the light canvas, got ${JSON.stringify(rows)}`);
        // graatoner-laerred-01: white and near-white follow colour 7 (one dark shade); the other colours stay apart.
        assert(rows[0].ink === rows[1].ink, `White and near-white must be shown as colour 7, got ${JSON.stringify(rows)}`);
        assert(new Set(rows.map((r) => r.ink)).size === PALE.length - 1, `Different colours must stay different on screen, got ${JSON.stringify(rows)}`);
        const colors = (await doc()).entities.map((e) => e.color);
        assert(JSON.stringify(colors) === JSON.stringify(PALE), `The drawing keeps its colours, got ${colors}`);
        return rows.map((r) => `${r.c} ${r.ratio}:1`).join(', ');
      });

      await recordStep('The paper sheet shows colours as on paper', 'File > Open a drawing whose sheet has a black square', 'Black stays black on the white sheet', async () => {
        await setTheme('dark');
        await openProject('Sheet', (d) => {
          const layout = d.layouts[0];
          layout.paperEntities = [{ ...props('pb', '#000000'), type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0, loops: square(30, 30, 20) }];
          d.activeSpace = layout.id;
        });
        await page.waitForTimeout(250);
        await waitRaf(page);
        const pt = await page.evaluate(() => window.__DESK2D_TEST__.paperToScreen(40, 40));
        assert(pt, 'The sheet must be shown');
        const px = await page.evaluate((pt) => {
          const c = document.querySelector('[data-testid="cad-scene-canvas"]');
          const k = c.width / c.getBoundingClientRect().width;
          return Array.from(c.getContext('2d').getImageData(Math.round(pt.x * k), Math.round(pt.y * k), 1, 1).data).slice(0, 3);
        }, pt);
        assert(px.every((v) => v < 16), `A black square on the white sheet must stay black, got ${px}`);
        return `Sheet pixel ${px}`;
      });

      await recordStep('Photo at full strength', 'Ribbon > Insert > Image, click it, Properties > Show as underlay off, Undo, save and open again', 'Visible way to full strength per image; saved; undoable', async () => {
        await newDrawing();
        await setTheme('dark');
        const b64 = await page.evaluate(() => {
          const c = document.createElement('canvas');
          c.width = 800; c.height = 500;
          const g = c.getContext('2d');
          g.fillStyle = '#f4f3ef'; g.fillRect(0, 0, 800, 500);
          g.fillStyle = '#c0392b'; g.fillRect(500, 100, 200, 200);
          return c.toDataURL('image/png').split(',')[1];
        });
        const png = path.join(tmp, 'logo-photo.png');
        fs.writeFileSync(png, Buffer.from(b64, 'base64'));
        await clickRibbonTab(page, 'Insert');
        const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
        await clickRibbonTool(page, /^Image$/);
        await (await chooser).setFiles(png);
        await page.waitForFunction((cmd) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === cmd, 'IMAGEATTACH', { timeout: 15000 });
        await submitCli(page, '');
        await submitCli(page, '');
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType.image ?? 0) === 1, null, { timeout: 10000 });
        await page.keyboard.press('Escape');
        await zoomExtents();
        let img = (await doc()).entities.find((e) => e.type === 'image');
        assert(img.underlay === undefined, `A new image is an underlay by default, got ${img.underlay}`);
        const spot = { x: img.position.x + img.width * 0.2, y: img.position.y + img.height * 0.5 };
        const [dim] = await pixelsAt(page, [spot]);
        const p = await worldToPagePoint(page, img.position.x + img.width * 0.3, img.position.y + img.height * 0.3);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
        const toggle = page.getByTestId('prop-image-underlay-toggle');
        await toggle.waitFor({ state: 'visible', timeout: 5000 });
        assert(await toggle.isChecked(), '"Show as underlay" must start on');
        await toggle.click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((e) => e.type === 'image')?.underlay === false, null, { timeout: 5000 });
        await page.keyboard.press('Escape');
        await page.mouse.move(4, 600);
        await waitRaf(page);
        const [full] = await pixelsAt(page, [spot]);
        const bright = (d) => 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
        assert(bright(full) - bright(dim) > 60, `Full strength must look clearly brighter than the underlay, got ${dim} → ${full}`);
        const saved = path.join(tmp, 'Photo.f2d');
        fs.writeFileSync(saved, await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
        await page.getByTestId('ribbon-undo').click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.find((e) => e.type === 'image')?.underlay === undefined, null, { timeout: 5000 });
        await waitRaf(page);
        const [undone] = await pixelsAt(page, [spot]);
        assert(Math.abs(bright(undone) - bright(dim)) < 8, `Undo must bring the underlay back, got ${undone} (was ${dim})`);
        const tabs = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
        await page.locator('[data-testid="file-open-input"]').setInputFiles(saved);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n + 1, tabs, { timeout: 8000 });
        img = (await doc()).entities.find((e) => e.type === 'image');
        assert(img.underlay === false, `The saved choice must come back from .f2d, got ${img.underlay}`);
        return `Underlay ${dim} → full strength ${full}; Undo → ${undone}; reopened with underlay off`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      await context.close();
    }
  },
};
