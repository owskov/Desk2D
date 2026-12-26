import fs from 'node:fs';

// Suite 08 · 8.G[svg_cut_file_layers] — svg-skaerefil-lag-01. A laser user nests a plate that has two dimensions, a
// DEFPOINTS frame, a Plot-off line and a centre line on the drawing, an engraving line and a line on an unknown layer
// (XYZ) inside it, and saves an SVG for the laser. Mouse-first on a synthetic drawing:
//   Export SVG asks Sheets only (the cutting file: highlighted, focused) or Whole drawing, and says what Whole drawing
//   also holds that is not for cutting (2 dimensions, 3 helper lines). Whole drawing stays whole. Sheets only holds the
//   plates, their holes and the engraving, and a notice that stays until OK names what is not in the file, by layer
//   (XYZ) and count, and how to keep it. Export DXF says the same. Every file is read back without the Desk2D parser.

const layer = (name, color, extra = {}) => ({ name, color, visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: -1, ...extra });

function readSvgGroups(svg) {
  return [...new Set([...svg.matchAll(/<g id="layer-([^"]+?)(?:-\d+)?"(?: data-layer="([^"]+)")?/g)].map((m) => m[2] ?? m[1]))].sort();
}

export default {
  id: 'svg_cut_file_layers',
  title: 'After NEST, Export SVG says what Whole drawing holds that is not for cutting; Sheets only names what it leaves out',
  commands: ['NEST', 'SVGOUT', 'DXFOUT'],
  async run(ctx) {
    const { assert, recordStep, startBlankViaRibbon, getActiveDoc, clickRibbonTab, clickRibbonTool, waitRaf, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(8000);
    await page.evaluate(() => localStorage.setItem('desk2d_result_feedback_v1', JSON.stringify({ exports: 0, nextAt: 0, off: true })));
    const dialog = page.getByTestId('confirm-dialog');
    const notice = page.getByTestId('file-notice');
    const dismissNotice = async () => {
      const ok = notice.getByRole('button', { name: /^OK$/ });
      if (await ok.isVisible().catch(() => false)) await ok.click();
    };
    const ribbonExport = async (cmd) => {
      await clickRibbonTab(page, 'Output');
      const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
      await btn.waitFor({ state: 'visible', timeout: 4000 });
      await btn.click();
    };
    const answer = async (which) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), dialog.getByTestId(which).click()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('utf8') };
    };

    try {
      await recordStep('Drawing with dimensions and helper layers, nested', 'Open .f2d › Ribbon › Output › 2D Nesting › 2 copies › Apply', 'Fixture: 1 plate, 2 copies', async () => {
        await startBlankViaRibbon(page);
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const d = fixture.document;
        d.name = 'Beslag';
        d.activeSpace = 'model';
        d.settings.units = 'mm';
        const base0 = d.layers.find((l) => l.name === '0') ?? layer('0', '#ffffff');
        d.layers = [base0, layer('PLADE', '#ff0000'), layer('GRAVERING', '#00ff00'), layer('MÅL', '#00ffff'), layer('CENTER', '#ffff00'),
          layer('XYZ', '#ff00ff'), layer('DEFPOINTS', '#ffffff', { printable: false }), layer('NOPLOT', '#0000ff', { printable: false })];
        const on = (id, l) => ({ id, layer: l, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 });
        d.entities = [
          { ...on('plate', 'PLADE'), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }] },
          { ...on('hole', 'PLADE'), type: 'circle', center: { x: 60, y: 40 }, radius: 10 },
          { ...on('engrave', 'GRAVERING'), type: 'line', p1: { x: 10, y: 10 }, p2: { x: 40, y: 10 } },
          { ...on('xyz', 'XYZ'), type: 'line', p1: { x: 100, y: 60 }, p2: { x: 110, y: 70 } },
          { ...on('dim', 'MÅL'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 80 }, p2: { x: 120, y: 80 }, textPos: { x: 60, y: 95 }, linearDir: 'horizontal' },
          { ...on('dim0', '0'), type: 'dimension', dimType: 'linear', p1: { x: 120, y: 0 }, p2: { x: 120, y: 80 }, textPos: { x: 135, y: 40 }, linearDir: 'vertical' },
          { ...on('frame', 'DEFPOINTS'), type: 'polyline', closed: true, vertices: [{ x: -20, y: -20 }, { x: 160, y: -20 }, { x: 160, y: 120 }, { x: -20, y: 120 }] },
          { ...on('noplot', 'NOPLOT'), type: 'line', p1: { x: 0, y: -10 }, p2: { x: 120, y: -10 } },
          { ...on('center', 'CENTER'), type: 'line', p1: { x: 60, y: -5 }, p2: { x: 60, y: 85 } },
        ];
        await page.getByTestId('file-open-input').setInputFiles({ name: 'Beslag.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'Beslag');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^2D Nesting$/i);
        const qty = page.locator('[data-testid="nest-part-qty"]');
        await qty.first().waitFor({ state: 'visible', timeout: 8000 });
        assert((await qty.count()) === 1, `1 part detected, got ${await qty.count()}`);
        await qty.first().fill('2');
        await qty.first().press('Tab');
        await page.waitForFunction(() => {
          const btn = document.querySelector('[data-testid="nest-apply-btn"]');
          return btn && !btn.disabled && /Apply 2 Part/i.test(btn.textContent || '');
        }, null, { timeout: 15000 });
        await page.locator('[data-testid="nest-apply-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-apply-btn"]'), null, { timeout: 8000 });
        await waitRaf(page);
        await dismissNotice();
        const packed = (await getActiveDoc(page)).entities.filter((e) => e.nestCopy?.role === 'part' && !e.nestCopy.mark && e.layer === 'PLADE');
        assert(packed.length === 4, `2 plates and 2 holes packed, got ${packed.length}`);
        return '2 copies of the plate packed next to the original';
      });

      await recordStep('Export SVG asks, and says what Whole drawing holds that is not for cutting', 'Ribbon › Output › Export SVG', 'Question before saving', async () => {
        await ribbonExport('SVGOUT');
        await dialog.waitFor({ state: 'visible' });
        const detail = await dialog.locator('.confirm-dialog-detail').innerText();
        assert(/Sheets only is the file for cutting/.test(detail), `detail: ${detail}`);
        assert(/Whole drawing also holds what is not for cutting: 2 dimensions, 3 helper lines\./.test(detail), `detail: ${detail}`);
        const confirm = dialog.getByTestId('confirm-dialog-confirm');
        assert(/^Sheets only \(recommended\)$/.test((await confirm.innerText()).trim()), 'the primary button is Sheets only');
        assert(await confirm.evaluate((el) => el === document.activeElement && el.classList.contains('primary-btn')), 'Sheets only is highlighted and has focus');
        const { name, text } = await answer('confirm-dialog-secondary');
        const groups = readSvgGroups(text);
        for (const l of ['PLADE', 'GRAVERING', 'XYZ', 'MÅL', '0', 'DEFPOINTS', 'NOPLOT', 'CENTER']) assert(groups.includes(l), `Whole drawing keeps ${l}: ${groups.join(', ')}`);
        assert((text.match(/<text/g) ?? []).length >= 2, `Whole drawing keeps both dimensions: ${(text.match(/<text/g) ?? []).length} texts`);
        assert(!/_sheets/.test(name), `whole drawing file name: ${name}`);
        await dismissNotice();
        return `${name}: whole drawing, as chosen; the question named 2 dimensions and 3 helper lines`;
      });

      await recordStep('Sheets only: the cutting file, and a notice that names what is not in it', 'Ribbon › Output › Export SVG › Sheets only (recommended)', 'Download → file + notice', async () => {
        await ribbonExport('SVGOUT');
        await dialog.waitFor({ state: 'visible' });
        const { name, text } = await answer('confirm-dialog-confirm');
        assert(/_sheets\.svg$/.test(name), `sheets file name: ${name}`);
        const groups = readSvgGroups(text);
        assert(JSON.stringify(groups) === JSON.stringify(['GRAVERING', 'PLADE']), `cutting file layers: ${groups.join(', ')}`);
        assert((text.match(/<circle /g) ?? []).length === 2, 'both holes are in the cutting file');
        assert(!/<text/.test(text), 'no dimension text in the cutting file');
        await notice.waitFor({ state: 'visible' });
        const shown = await notice.innerText();
        assert(/Not in the file: what is not for cutting \(2 dimensions, 3 helper lines\), on the parts \(lines on layer XYZ: 2\)\./.test(shown), `notice: ${shown}`);
        assert(/choose “Keep as marking \(not cut\)” for their layer in 2D Nesting/.test(shown), `notice says how: ${shown}`);
        // It stays until the user closes it (ordinary notices go after 7 s).
        await page.mouse.move(5, 5);
        await page.waitForTimeout(8500);
        assert(await notice.isVisible(), 'the notice is still there after 8.5 s');
        await notice.getByRole('button', { name: /^OK$/ }).click();
        assert(!(await notice.isVisible()), 'OK closes the notice');
        return `${name}: PLADE + GRAVERING only; notice named XYZ (2) and Keep as marking, stayed until OK`;
      });

      await recordStep('Export DXF, Sheets only: the same notice', 'Ribbon › Output › Export DXF (answer kept)', 'Download → file + notice', async () => {
        // Sheets only was the answer for this nest, so Export DXF uses it without asking again.
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 12000 }), ribbonExport('DXFOUT')]);
        assert(!(await dialog.isVisible()), 'the Sheets only answer is kept for this nest');
        const name = dl.suggestedFilename();
        const text = fs.readFileSync(await dl.path()).toString('utf8');
        assert(/_sheets\.dxf$/.test(name), `sheets DXF name: ${name}`);
        assert((text.match(/\n\s*0\r?\nCIRCLE\r?\n/g) ?? []).length === 2, 'both holes in the DXF');
        assert(!/\n\s*0\r?\nDIMENSION\r?\n/.test(text), 'no dimension in the sheets DXF');
        await notice.waitFor({ state: 'visible' });
        assert(/Not in the file: what is not for cutting \(2 dimensions, 3 helper lines\), on the parts \(lines on layer XYZ: 2\)\./.test(await notice.innerText()), 'DXF notice names XYZ');
        await notice.getByRole('button', { name: /^OK$/ }).click();
        assert(guards.telemetry.pageErrors.length === 0, `page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
        assert(guards.telemetry.consoleErrors.length === 0, `console errors: ${guards.telemetry.consoleErrors.join(' | ')}`);
        return `${name}: 2 plates, 2 holes, no dimension; same notice`;
      });
    } finally {
      await context.close();
    }
  },
};
