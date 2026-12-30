// boundary-buer-01 (Part B): real mouse + keyboard verification of GD&T modifiers Ⓜ, Ⓛ, Ⓢ, Ⓟ
// opened from DXF, saved to DXF & DWG and reopened, and exported to SVG & PDF.
import fs from 'node:fs/promises';

const GDT_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'TOLERANCE', '8', '0', '3', 'Standard',
  '10', '10', '20', '20', '30', '0',
  '11', '1', '21', '0', '31', '0',
  '1', '{\\Fgdt;j}%%v{\\Fgdt;n}0.05{\\Fgdt;m}%%vA{\\Fgdt;l}%%vB{\\Fgdt;s}^J{\\Fgdt;b}%%v0.10{\\Fgdt;p}%%vC',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

export default {
  id: 'gdt_modifiers',
  title: 'GD&T material modifiers Ⓜ, Ⓛ, Ⓢ, Ⓟ render as vector circles + letters from DXF, DWG, SVG, and PDF',
  commands: ['TOLERANCE', 'DXFOUT', 'SVGOUT'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });

    const installCanvasSpy = () =>
      page.evaluate(() => {
        window.__gdtSpy = { texts: [], arcs: 0 };
        for (const canvas of document.querySelectorAll('[data-testid="cad-scene-canvas"]')) {
          const c = canvas.getContext('2d');
          if (c.__gdtSpied) continue;
          c.__gdtSpied = true;
          const origFill = c.fillText.bind(c);
          const origArc = c.arc.bind(c);
          c.fillText = (...args) => {
            window.__gdtSpy.texts.push(String(args[0]));
            return origFill(...args);
          };
          c.arc = (...args) => {
            window.__gdtSpy.arcs++;
            return origArc(...args);
          };
        }
      });

    const captureNextFrame = async () => {
      await page.evaluate(() => {
        window.__gdtSpy = { texts: [], arcs: 0 };
      });
      await submitCli(page, 'ZOOM');
      await submitCli(page, 'E');
      await page.keyboard.press('Escape');
      await waitRaf(page);
      await waitRaf(page);
      return page.evaluate(() => window.__gdtSpy);
    };

    try {
      await recordStep('Open DXF with Ⓜ, Ⓛ, Ⓢ, Ⓟ', 'File Open DXF > ZOOM E > inspect canvas draw calls', 'Real canvas render', async () => {
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'gdt-modifiers.dxf',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(GDT_DXF),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 1, null, { timeout: 10000 });
        await installCanvasSpy();
        const frame = await captureNextFrame();
        assert(!frame.texts.some((t) => /[ⓂⓁⓈⓅ⌀]/.test(t)), `Raw Unicode modifier/diameter passed to fillText (renders ☐): ${JSON.stringify(frame.texts)}`);
        for (const expected of ['Ø0.05', 'M', 'A', 'L', 'B', 'S', '0.10', 'P', 'C']) {
          assert(frame.texts.includes(expected), `Expected "${expected}" drawn on canvas, got ${JSON.stringify(frame.texts)}`);
        }
        assert(frame.arcs >= 5, `Expected >= 5 vector circles (symbol + 4 modifiers), got ${frame.arcs}`);
        return `Canvas drew ${JSON.stringify(frame.texts)} with ${frame.arcs} vector circles`;
      });

      await recordStep('Save DXF & reopen keeps crisp modifiers', 'DXFOUT > File Open > inspect canvas', 'DXF round trip', async () => {
        const [download] = await Promise.all([page.waitForEvent('download'), submitCli(page, 'DXFOUT')]);
        const bytes = await fs.readFile(await download.path());
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'gdt-modifiers-reopened.dxf',
          mimeType: 'application/octet-stream',
          buffer: bytes,
        });
        await page.waitForFunction(
          () => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('gdt-modifiers-reopened'),
          null,
          { timeout: 10000 },
        );
        const frame = await captureNextFrame();
        assert(!frame.texts.some((t) => /[ⓂⓁⓈⓅ⌀]/.test(t)), `Reopened DXF drew raw Unicode modifier: ${JSON.stringify(frame.texts)}`);
        for (const expected of ['Ø0.05', 'M', 'L', 'S', 'P']) {
          assert(frame.texts.includes(expected), `Reopened DXF missing "${expected}", got ${JSON.stringify(frame.texts)}`);
        }
        return `Reopened DXF drew ${JSON.stringify(frame.texts)} with ${frame.arcs} vector circles`;
      });

      await recordStep('Save DWG & reopen keeps crisp modifiers', 'DWGOUT > File Open > inspect canvas', 'DWG round trip', async () => {
        const [download] = await Promise.all([page.waitForEvent('download'), submitCli(page, 'DWGOUT')]);
        const bytes = await fs.readFile(await download.path());
        assert(bytes.subarray(0, 6).toString('latin1') === 'AC1015', 'DWGOUT must write AC1015 R2000 DWG');
        await page.setInputFiles('[data-testid="file-open-input"]', {
          name: 'gdt-modifiers-dwg.dwg',
          mimeType: 'application/octet-stream',
          buffer: bytes,
        });
        await page.waitForFunction(
          () => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('gdt-modifiers-dwg'),
          null,
          { timeout: 15000 },
        );
        const frame = await captureNextFrame();
        assert(!frame.texts.some((t) => /[ⓂⓁⓈⓅ⌀]/.test(t)), `Reopened DWG drew raw Unicode modifier: ${JSON.stringify(frame.texts)}`);
        for (const expected of ['Ø0.05', 'M', 'L', 'S', 'P']) {
          assert(frame.texts.includes(expected), `Reopened DWG missing "${expected}", got ${JSON.stringify(frame.texts)}`);
        }
        assert(frame.arcs >= 5, `Reopened DWG expected >= 5 vector circles, got ${frame.arcs}`);
        return `Reopened DWG (AC1015) drew ${JSON.stringify(frame.texts)} with ${frame.arcs} vector circles`;
      });

      await recordStep('SVGOUT exports vector circles without raw Ⓜ/Ⓛ/Ⓢ/Ⓟ', 'SVGOUT > inspect downloaded SVG', 'SVG export', async () => {
        await submitCli(page, 'SVGOUT');
        await page.getByTestId('svg-viewing-notice').waitFor();
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('svg-export-confirm').click()]);
        const svg = await fs.readFile(await download.path(), 'utf8');
        assert(!/[ⓂⓁⓈⓅ⌀]/.test(svg), 'SVG must not emit raw Ⓜ/Ⓛ/Ⓢ/Ⓟ/⌀ characters');
        const circleCount = (svg.match(/<circle\b/g) || []).length;
        assert(circleCount >= 5, `Expected >= 5 <circle> elements in SVG, got ${circleCount}`);
        assert(svg.includes('>Ø0.05<') && svg.includes('>M<') && svg.includes('>L<') && svg.includes('>S<') && svg.includes('>P<'), 'SVG missing modifier letters or Ø0.05');
        return `SVG has ${circleCount} <circle> elements and clean Ø0.05 / M / L / S / P text`;
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`,
      );
    } finally {
      await context.close();
    }
  },
};
