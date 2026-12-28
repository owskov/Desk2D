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
/** A plate of exactly 1.3333 in (33.86582 mm): the field shows 33.87, but Enter without a change keeps the file's size. */
const SKEW = `<svg xmlns="http://www.w3.org/2000/svg" width="1.3333in" height="1in" viewBox="0 0 100 75">
  <rect x="0" y="0" width="100" height="75" fill="none" stroke="#000"/>
</svg>`;
const SKEW_MM = 1.3333 * 25.4;
/** Only vertical lines: the width is 0, so the height is the size to type. 80 user units high. */
const VERTICAL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <line x1="10" y1="0" x2="10" y2="40" stroke="#000"/><line x1="10" y1="50" x2="10" y2="80" stroke="#000"/>
</svg>`;
/** Nothing that can be drawn: a shape only inside defs. */
const EMPTY = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><rect width="1" height="1"/></defs></svg>`;
/** User units of LOGO from the drop's left edge (x 20) to the rectangle's right edge (x 190). */
const LOGO_UNITS = 170;
const mmAt = (dpi) => (LOGO_UNITS * 25.4) / dpi;

/** Extents of circles, arcs and polylines (vertices; fitted arcs may stray by at most the 0.005 mm tolerance). */
function extents(entities) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const add = (x, y) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  for (const e of entities) {
    if (e.type === 'circle') { add(e.center.x - e.radius, e.center.y - e.radius); add(e.center.x + e.radius, e.center.y + e.radius); }
    else if (e.type === 'hatch') for (const loop of e.loops) for (const p of loop) add(p.x, p.y);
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
    const skewPath = path.join(tmp, 'Plate 1.3333 in.svg');
    const verticalPath = path.join(tmp, 'Vertical lines.svg');
    const emptyPath = path.join(tmp, 'Empty.svg');
    fs.writeFileSync(skewPath, SKEW);
    fs.writeFileSync(verticalPath, VERTICAL);
    fs.writeFileSync(emptyPath, EMPTY);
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
    /** Objects that a step added, by id. */
    const added = async (beforeIds) => (await doc()).entities.filter((e) => !beforeIds.has(e.id));
    const ids = async () => new Set((await doc()).entities.map((e) => e.id));
    const closeNotice = async () => {
      if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click().catch(() => undefined);
    };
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
        const box = await dialog.boundingBox();
        const vp = page.viewportSize();
        const dx = box.x + box.width / 2 - vp.width / 2, dy = box.y + box.height / 2 - vp.height / 2;
        assert(Math.abs(dx) < 2 && Math.abs(dy) < 2, `The question must stand in the middle of the window like the DXF open question, centre off by ${dx.toFixed(0)}, ${dy.toFixed(0)} px`);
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
        assert(types === 'circle,hatch,polyline', `Unexpected object types ${types}`);
        const curved = ents.filter((e) => e.type === 'polyline');
        assert(curved.every((e) => e.closed && e.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-9)),
          'Rounded rectangle must be a closed contour with arcs');
        const ext = extents(ents);
        assert(Math.abs(ext.width - 120) < 0.02, `Imported width must be 120 mm, got ${ext.width}`);
        await notice.waitFor({ state: 'visible', timeout: 4000 });
        const said = await notice.innerText();
        assert(/Solid fills imported: 1.*Not imported:.*Images: 1/s.test(said), `The notice must count what was left out, got "${said}"`);
        return `"${sized.split('\n')[0]}" before placing; 3 objects (solid drop + rounded rectangle, circle) ${ext.width.toFixed(3)} mm wide, selected; notice "${said.split('\n').slice(0, 2).join(' / ')}"`;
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

      await recordStep('SVG import unchanged size', 'Insert > SVG Import a 1.3333 in file, Enter', 'Enter without a change keeps the exact file size (not the 2 decimals shown)', async () => {
        await closeNotice();
        const before = await ids();
        await startSvgImport(skewPath);
        assert(/states its own size/i.test(await dialog.innerText()), 'A file in inches states its own size');
        const shown = await width.inputValue();
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
        const ext = extents(await added(before));
        assert(Math.abs(ext.width - SKEW_MM) < 1e-6, `Enter without a change must keep ${SKEW_MM} mm, got ${ext.width} (field showed ${shown})`);
        // viewBox 100 × 75 in 1.3333 × 1 in: preserveAspectRatio meet scales uniformly by the width (0.3386582 mm per unit).
        assert(Math.abs(ext.height - 75 * SKEW_MM / 100) < 1e-6, `The height must stay ${75 * SKEW_MM / 100} mm, got ${ext.height}`);
        return `field ${shown}, imported ${ext.width.toFixed(6)} × ${ext.height.toFixed(6)} mm`;
      });

      await recordStep('SVG import vertical lines', 'Insert > SVG Import a file with only vertical lines, type 50, Enter', 'Width 0: the height is the size to type, Import works', async () => {
        await closeNotice();
        const before = await ids();
        await startSvgImport(verticalPath);
        const height = page.getByTestId('svg-import-height');
        assert(await height.count() === 1 && await width.count() === 0, 'With width 0 the field must be the height');
        assert(/Height \(mm\)/.test(await dialog.innerText()), 'The field must be labelled Height (mm)');
        const shown = Number((await height.inputValue()).replace(',', '.'));
        assert(Math.abs(shown - (80 * 25.4) / 96) < 0.01, `Height field must show ${((80 * 25.4) / 96).toFixed(2)} mm, got ${shown}`);
        assert(await page.getByTestId('svg-import-ok').isEnabled(), 'Import must be available for a file with only vertical lines');
        assert(await height.evaluate((el) => el === document.activeElement), 'The height field must have focus');
        await height.fill('50');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
        const ents = await added(before);
        const ext = extents(ents);
        assert(ents.length === 2 && ents.every((e) => e.type === 'line'), `Expected 2 lines, got ${ents.map((e) => e.type)}`);
        assert(Math.abs(ext.height - 50) < 1e-6 && ext.width < 1e-9, `Expected 0 × 50 mm, got ${ext.width} × ${ext.height}`);
        return `Height (mm) field ${shown}; typed 50 → 2 lines, ${ext.height.toFixed(3)} mm high`;
      });

      await recordStep('SVG import empty file', 'Insert > SVG Import a file without geometry', 'A clear message and an enabled way out instead of a locked button', async () => {
        await closeNotice();
        const before = await ids();
        await startSvgImport(emptyPath);
        const text = await dialog.innerText();
        assert(/nothing Desk2D can import/i.test(text), `An empty file must say so, got "${text}"`);
        assert(await page.getByTestId('svg-import-ok').count() === 0, 'No locked Import button for an empty file');
        assert(await width.count() === 0, 'No size field for an empty file');
        const close = page.getByTestId('svg-import-cancel');
        assert(await close.isEnabled() && /Close/.test(await close.innerText()), 'Close must be available');
        assert(await close.evaluate((el) => el === document.activeElement), 'Close must have focus');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 4000 });
        assert((await added(before)).length === 0, 'Nothing may be imported');
        return `"${text.split('\n').find((l) => /nothing/i.test(l))}"; Close (Enter) closes`;
      });

      await recordStep('SVG open with own size', 'File > Open a 40 mm SVG, Enter', "The file's own size is used and said; no dpi choice", async () => {
        if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click().catch(() => undefined);
        const tabsBefore = (await summary()).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', platePath);
        await dialog.waitFor({ state: 'visible', timeout: 5000 });
        assert(await dialog.getByRole('radio').count() === 0, 'Stroke-only files need no fill choice');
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

      await recordStep('SVG relative lengths', 'Open a transformed symbol', 'Compare both endpoints to native SVG bounds', async () => {
        const source = `<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="100mm" viewBox="0 0 200 100">
          <defs><symbol id="segment" viewBox="0 0 100 50">
            <line x1="25%" x2="1in" y1="10%" y2="80%" stroke="black"/>
          </symbol></defs>
          <g transform="translate(7 3) scale(1.25)">
            <use href="#segment" x="10%" y="5%" width="50%" height="50%"/>
          </g>
        </svg>`;
        const ref = await page.evaluate((xml) => {
          const svg = document.importNode(new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement, true);
          svg.style.position = 'absolute';
          svg.style.visibility = 'hidden';
          document.body.appendChild(svg);
          try {
            const { x, y, width, height } = svg.getBBox();
            return [x, 100 - y, x + width, 100 - y - height];
          } finally {
            svg.remove();
          }
        }, source);
        const file = path.join(tmp, 'Relative coordinates.svg');
        fs.writeFileSync(file, source);
        await page.setInputFiles('[data-testid="file-open-input"]', file);
        await dialog.waitFor({ state: 'visible', timeout: 5000 });
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
        const entities = (await doc()).entities;
        assert(entities.length === 1 && entities[0].type === 'line', 'Expected one transformed line');
        const { p1, p2 } = entities[0];
        const actual = [p1.x, p1.y, p2.x, p2.y];
        assert(ref[2] > ref[0] && ref[1] > ref[3] && actual.every((v, i) => Math.abs(v - ref[i]) < 0.001),
          `SVG endpoints ${actual} differ from native getBBox ${ref}`);
        return `Native getBBox ${ref}, imported ${actual} mm`;
      });

      await recordStep('SVG physical units without viewBox', 'Insert > SVG Import a 60×30 mm SVG without viewBox and a mixed SVG', 'Physical SVG states its own size without dpi picker; mixed SVG updates size per dpi while keeping physical shapes fixed', async () => {
        const physNoVb = path.join(tmp, 'Physical no viewBox.svg');
        fs.writeFileSync(physNoVb, `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm"><rect x="10mm" y="5mm" width="60mm" height="30mm" fill="none" stroke="black"/></svg>`);
        const before1 = await ids();
        await startSvgImport(physNoVb);
        const text1 = await dialog.innerText();
        assert(/states its own size/i.test(text1), `Physical SVG without viewBox must state its own size, got "${text1}"`);
        assert(await page.getByTestId('svg-import-dpi').count() === 0, 'Physical SVG without viewBox must not show dpi picker');
        assert(Math.abs(Number((await width.inputValue()).replace(',', '.')) - 60) < 0.01, 'Width field must show 60 mm');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
        const ext1 = extents(await added(before1));
        assert(Math.abs(ext1.width - 60) < 0.01 && Math.abs(ext1.height - 30) < 0.01, `Expected 60×30 mm, got ${ext1.width}×${ext1.height}`);

        const mixedNoVb = path.join(tmp, 'Mixed physical and unitless.svg');
        fs.writeFileSync(mixedNoVb, `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm"><rect x="0" y="0" width="60mm" height="30mm" fill="none" stroke="black"/><line x1="0" y1="0" x2="300" y2="0" stroke="black"/></svg>`);
        const before2 = await ids();
        await startSvgImport(mixedNoVb);
        assert(await page.getByTestId('svg-import-dpi').count() === 1, 'Mixed SVG with unitless geometry must show dpi picker');
        await page.getByTestId('svg-import-dpi').selectOption('300');
        const shown300 = Number((await width.inputValue()).replace(',', '.'));
        assert(Math.abs(shown300 - 60) < 0.01, `At 300 dpi mixed width must stay 60 mm (from 60mm rect), got ${shown300}`);
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await waitRaf(page);
        const added2 = await added(before2);
        const rectExt = extents([added2[0]]);
        const lineExt = extents([added2[1]]);
        assert(Math.abs(rectExt.width - 60) < 0.01 && Math.abs(rectExt.height - 30) < 0.01, `Physical rect must stay 60×30 mm at 300 dpi, got ${rectExt.width}×${rectExt.height}`);
        assert(Math.abs(lineExt.width - (300 * 25.4) / 300) < 0.01, `Unitless 300 line must be 25.4 mm at 300 dpi, got ${lineExt.width}`);
        return `physical no-viewBox ${ext1.width.toFixed(2)}×${ext1.height.toFixed(2)} mm; mixed @300 dpi rect ${rectExt.width.toFixed(2)}×${rectExt.height.toFixed(2)} mm + line ${lineExt.width.toFixed(2)} mm`;
      });

      await recordStep('Unreadable SVG lengths', 'Insert > SVG Import', 'Count skipped objects even if none can be placed', async () => {
        const file = path.join(tmp, 'Unreadable lengths.svg');
        const bad = '<line x2="unknown"/><circle r="calc(5% + 2px)"/>';
        fs.writeFileSync(file, `<svg viewBox="0 0 20 10">${bad}</svg>`);
        await startSvgImport(file);
        assert((await dialog.innerText()).includes('Objects with unreadable lengths: 2'), 'Missing count for empty import');
        await page.getByTestId('svg-import-cancel').click();
        fs.writeFileSync(file, `<svg viewBox="0 0 20 10">${bad}<line x2="50%" stroke="black"/></svg>`);
        await startSvgImport(file);
        await page.keyboard.press('Enter');
        await notice.waitFor({ state: 'visible', timeout: 5000 });
        assert((await notice.innerText()).includes('Objects with unreadable lengths: 2'), 'Missing count in SVG notice');
        await closeNotice();
        return 'Both messages counted two unreadable lengths';
      });
      await recordStep('Filled parts', 'Import a filled plate with a hole, choose both, repeat and cancel',
        'One hatch and two cutting contours, with the last drawing choice retained', async () => {
          const file = path.join(tmp, 'Filled.svg');
          fs.writeFileSync(file, '<svg width="40mm" height="30mm" viewBox="0 0 40 30"><path fill-rule="evenodd" d="M0 0H40V30H0Z M25 15A5 5 0 1 0 15 15A5 5 0 1 0 25 15Z"/></svg>');
          const before = await ids();
          await startSvgImport(file);
          assert(await dialog.locator('input[value="fills"]').isChecked(), 'Default drawing import should retain fills');
          await dialog.getByRole('radio', { name: 'Both', exact: true }).check();
          await page.getByTestId('svg-import-ok').click();
          await waitRaf(page, 3);
          const parts = await added(before);
          assert(parts.length === 3 && parts.some(e => e.type === 'hatch' && e.loops.length === 2)
            && parts.some(e => e.type === 'circle') && parts.some(e => e.type === 'polyline' && e.closed), 'One of each, no duplicate stroke');
          await startSvgImport(file);
          assert(await dialog.locator('input[value="both"]').isChecked(), 'Remember the confirmed mode');
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          assert((await added(before)).length === 3, 'Cancel must not append more geometry');
          return 'One filled plate, one closed outline and a circular hole';
        });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
