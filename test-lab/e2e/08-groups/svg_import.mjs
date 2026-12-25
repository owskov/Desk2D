// Suite 08 · 8.G[svg_import] — SVG import keeps curves and asks for the size in mm (svg-import-kurver-01).
// Real mouse/keyboard workflows on synthetic SVG files (no customer data): Insert > SVG Import with 0 objects selected
// shows the size in mm before anything is placed, a typed width or a dpi choice sets the size, Enter imports and
// Esc cancels with nothing changed, the curves come in as closed bulged contours and the circle as a circle, what was
// not brought in is named with counts, one Undo removes the whole import, and File > Open uses the file's own size.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A logo without a physical size: a filled Bézier drop, a circle, a rounded rectangle and an embedded image. */
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
  <path d="M 20 60 C 20 10 100 10 100 60 S 20 110 20 60 Z" fill="#000"/>
  <circle cx="150" cy="40" r="25" fill="none" stroke="#000"/>
  <rect x="120" y="80" width="70" height="30" rx="8" fill="none" stroke="#000"/>
  <image href="data:image/png;base64,AAAA" x="0" y="0" width="10" height="10"/>
</svg>`;
/** A plate with its own size in mm: the contour spans the whole 40 mm page width. */
const PLATE = `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="30mm" viewBox="0 0 80 60">
  <path d="M 0 30 C 0 5 80 5 80 30 S 0 55 0 30 Z" fill="none" stroke="#000"/>
</svg>`;
/** User units of LOGO from the drop's left edge (x 20) to the rectangle's right edge (x 190). */
const LOGO_UNITS = 170;
const mmAt = (dpi) => (LOGO_UNITS * 25.4) / dpi;

/** Extents of circles, arcs and polylines (vertices; fitted arcs may stray by at most the 0.005 mm tolerance). */
function extents(entities) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const add = (x, y) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  for (const e of entities) {
    if (e.type === 'circle') { add(e.center.x - e.radius, e.center.y - e.radius); add(e.center.x + e.radius, e.center.y + e.radius); }
    else if (e.type === 'polyline') for (const v of e.vertices) add(v.x, v.y);
    else if (e.type === 'line') { add(e.p1.x, e.p1.y); add(e.p2.x, e.p2.y); }
  }
  return { width: maxX - minX, height: maxY - minY };
}

export default {
  id: 'svg_import',
  title: 'SVG import: size in mm before placing (typed width, dpi, file size), Enter/Esc, exact curves and circles, counts of what is left out, one Undo',
  commands: ['SVGIMPORT', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-svg-import-'));
    const logoPath = path.join(tmp, 'Engraving logo.svg');
    const platePath = path.join(tmp, 'Plate 40 mm.svg');
    fs.writeFileSync(logoPath, LOGO);
    fs.writeFileSync(platePath, PLATE);
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const dialog = page.getByTestId('svg-import-dialog');
    const width = page.getByTestId('svg-import-width');
    const sizeLine = page.getByTestId('svg-import-size');
    const notice = page.getByTestId('file-notice');
    const summary = () => page.evaluate(() => {
      const s = window.__DESK2D_TEST__.getStateSummary();
      return { entityCount: s.entityCount, selected: s.selectionIds.length, tabCount: s.tabCount, logs: s.lastLogs };
    });
    const doc = () => ctx.getActiveDoc(page);
    const startSvgImport = async (file) => {
      await ctx.clickRibbonTab(page, 'Insert');
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 5000 }),
        page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="SVGIMPORT"]').first().click(),
      ]);
      await chooser.setFiles(file);
      await dialog.waitFor({ state: 'visible', timeout: 5000 });
    };
    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('SVG import size', 'Insert > SVG Import, 0 objects selected', 'Size in mm is shown before placing; typed width; Enter imports', async () => {
        await startSvgImport(logoPath);
        const text = await dialog.innerText();
        assert(/Engraving logo\.svg/.test(text), `The question must name the file, got "${text}"`);
        assert(/no physical size/i.test(text) && /96 dpi/.test(text), `A file without a size must say that 96 dpi is assumed, got "${text}"`);
        assert(await page.getByTestId('svg-import-dpi').inputValue() === '96', 'dpi must default to 96');
        const shown = Number((await width.inputValue()).replace(',', '.'));
        assert(Math.abs(shown - mmAt(96)) < 0.01, `Width field must show ${mmAt(96).toFixed(2)} mm, got ${shown}`);
        assert((await summary()).entityCount === 0, 'Nothing may be placed while the question is open');
        assert(await width.evaluate((el) => el === document.activeElement), 'The width field must have focus');
        await width.fill('120');
        await page.waitForFunction(() => /120/.test(document.querySelector('[data-testid="svg-import-size"]')?.textContent || ''), null, { timeout: 3000 });
        const sized = await sizeLine.innerText();
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
        const s = await summary();
        assert(s.entityCount === 3, `Expected drop, circle and rounded rectangle, got ${s.entityCount}`);
        assert(s.selected === 3, `The imported objects must be selected, got ${s.selected}`);
        assert(await page.locator('.modal-card').count() === 0, 'No modal may cover the result');
        const ents = (await doc()).entities;
        const types = ents.map((e) => e.type).sort().join(',');
        assert(types === 'circle,polyline,polyline', `Unexpected object types ${types}`);
        const curved = ents.filter((e) => e.type === 'polyline');
        assert(curved.every((e) => e.closed && e.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-9)),
          'Drop and rounded rectangle must be closed contours with arcs');
        const ext = extents(ents);
        assert(Math.abs(ext.width - 120) < 0.02, `Imported width must be 120 mm, got ${ext.width}`);
        await notice.waitFor({ state: 'visible', timeout: 4000 });
        const said = await notice.innerText();
        assert(/Not imported:.*Fills \(outline kept\): 1.*Images: 1/s.test(said), `The notice must count what was left out, got "${said}"`);
        return `"${sized.split('\n')[0]}" before placing; 3 objects (closed bulged drop + rounded rectangle, circle) ${ext.width.toFixed(3)} mm wide, selected; notice "${said.split('\n').slice(0, 2).join(' / ')}"`;
      });

      await recordStep('SVG import undo', 'Ctrl+Z', 'One Undo removes the whole import', async () => {
        if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click().catch(() => undefined);
        const viewport = page.locator('[data-testid="cad-viewport"]');
        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + 20, box.y + box.height - 20);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+Z');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 4000 });
        return 'drawing empty again after one Ctrl+Z';
      });

      await recordStep('SVG import cancel', 'Insert > SVG Import, Esc', 'Esc closes the question with nothing changed', async () => {
        await startSvgImport(logoPath);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 4000 });
        await waitRaf(page);
        const s = await summary();
        assert(s.entityCount === 0, `Esc must import nothing, got ${s.entityCount}`);
        assert(s.logs.some((l) => /not imported \(cancelled\)/.test(l)), 'The history must say the import was cancelled');
        return 'no objects, history says cancelled';
      });

      await recordStep('SVG import dpi', 'Insert > SVG Import, Resolution 72, invalid width, Import', 'A dpi choice resizes; an invalid width blocks Import with a message; Cancel stays', async () => {
        await startSvgImport(logoPath);
        await width.fill('0');
        assert(await page.getByTestId('svg-import-ok').isDisabled(), 'Import must be disabled for width 0');
        assert(await page.getByTestId('svg-import-cancel').isEnabled(), 'Cancel must stay available');
        assert(/greater than 0/.test(await sizeLine.innerText()), 'An invalid width must say what to enter');
        await page.getByTestId('svg-import-dpi').selectOption('72');
        const shown = Number((await width.inputValue()).replace(',', '.'));
        assert(Math.abs(shown - mmAt(72)) < 0.01, `At 72 dpi the width must be ${mmAt(72).toFixed(2)} mm, got ${shown}`);
        await page.getByTestId('svg-import-ok').click();
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        const ext = extents((await doc()).entities);
        assert(Math.abs(ext.width - mmAt(72)) < 0.02, `Imported width at 72 dpi must be ${mmAt(72)}, got ${ext.width}`);
        return `width 0 → Import disabled with a message; 72 dpi → ${ext.width.toFixed(2)} mm`;
      });

      await recordStep('SVG open with own size', 'File > Open a 40 mm SVG, Enter', "The file's own size is used and said; no dpi choice", async () => {
        if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click().catch(() => undefined);
        const tabsBefore = (await summary()).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', platePath);
        await dialog.waitFor({ state: 'visible', timeout: 5000 });
        const text = await dialog.innerText();
        assert(/states its own size/i.test(text), `A sized file must say it uses its own size, got "${text}"`);
        assert(await page.getByTestId('svg-import-dpi').count() === 0, 'No dpi choice for a file with its own size');
        assert(Math.abs(Number((await width.inputValue()).replace(',', '.')) - 40) < 0.01, 'Width must show 40 mm');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount === n + 1, tabsBefore, { timeout: 5000 })
          .catch(() => undefined);
        const ents = (await doc()).entities;
        assert(ents.length === 1 && ents[0].type === 'polyline' && ents[0].closed, 'The plate must open as one closed contour');
        const ext = extents(ents);
        assert(Math.abs(ext.width - 40) < 0.02, `Plate width must be 40 mm, got ${ext.width}`);
        return `opened at ${ext.width.toFixed(3)} mm as one closed contour`;
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
