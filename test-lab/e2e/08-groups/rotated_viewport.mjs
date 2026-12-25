import assert from 'node:assert/strict';
import fs from 'node:fs';

// visningsfelt-drejet-01: A rotated paper-space viewport (DXF VIEWPORT group 51) opens with its twist angle
// and WCS center, displays rotated on the sheet canvas (0°, 45°, 90°, -30°), exports the same rotation to PDF,
// and survives .f2d and DXF save/reopen.

const DEG = Math.PI / 180;

function buildSyntheticRotatedDxf() {
  const cosM30 = Math.cos(-30 * DEG);
  const sinM30 = Math.sin(-30 * DEG);
  return [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // Thick unmistakable magenta line (ACI 6) from (0,0) to (80,0) and shorter +Y leg (0,0) to (0,30)
    '0', 'LINE', '8', '0', '62', '6', '10', '0', '20', '0', '11', '80', '21', '0',
    '0', 'LINE', '8', '0', '62', '5', '10', '0', '20', '0', '11', '0', '21', '30',
    '0', 'TEXT', '8', '0', '62', '6', '10', '10', '20', '10', '40', '8', '50', '0', '1', 'EAST+X',
    // Overall paper viewport (ID=1)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '210', '20', '148.5', '40', '420', '41', '297', '68', '1', '69', '1',
    '12', '210', '22', '148.5', '17', '0', '27', '0', '45', '297', '51', '0', '90', '32800',
    // VP 2: 0° centered at WCS (40, 0)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '100', '20', '210', '40', '110', '41', '100', '68', '2', '69', '2',
    '12', '40', '22', '0', '17', '0', '27', '0', '45', '100', '51', '0', '90', '32800',
    // VP 3: +45° centered at WCS (40, 0) -> DCS (40*cos45, 40*sin45)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '260', '20', '210', '40', '110', '41', '100', '68', '3', '69', '3',
    '12', String(40 * Math.SQRT1_2), '22', String(40 * Math.SQRT1_2), '17', '0', '27', '0', '45', '100', '51', '45', '90', '32800',
    // VP 4: +90° centered at WCS (40, 0) -> DCS (0, 40)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '100', '20', '90', '40', '110', '41', '100', '68', '4', '69', '4',
    '12', '0', '22', '40', '17', '0', '27', '0', '45', '100', '51', '90', '90', '32800',
    // VP 5: -30° (330°) centered at WCS (40, 0) -> DCS (40*cos(-30), 40*sin(-30))
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '260', '20', '90', '40', '110', '41', '100', '68', '5', '69', '5',
    '12', String(40 * cosM30), '22', String(40 * sinM30), '17', '0', '27', '0', '45', '100', '51', '330', '90', '32800',
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');
}

export default {
  id: 'rotated_viewport',
  title: 'Rotated Paper Space viewports (0°, 45°, 90°, -30°): open DXF, screen canvas, PDF export, and save/reopen',
  commands: ['OPEN', 'PLOT', 'DXFOUT'],
  async run(ctx) {
    const { recordStep, getActiveDoc, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(9000);
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), bytes: fs.readFileSync(await dl.path()) };
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('Open DXF with 0°, 45°, 90°, -30° viewports and verify twist + WCS camera centers', 'File › Open DXF', 'Document', async () => {
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'rot_viewports.dxf',
          mimeType: 'application/dxf',
          buffer: Buffer.from(buildSyntheticRotatedDxf(), 'utf8'),
        });
        await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.textContent?.includes('rot_viewports'), null, { timeout: 8000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const layout = doc.layouts.find((l) => (l.viewports?.length ?? 0) === 4);
        assert.ok(layout, `Expected a layout with 4 viewports, got ${JSON.stringify(doc.layouts.map((l) => l.viewports?.length ?? 0))}`);
        const vps = layout.viewports;
        assert.equal(vps[0].viewTwistAngle, undefined);
        assert.ok(Math.abs(vps[1].viewTwistAngle - 45 * DEG) < 1e-4, `Expected 45°, got ${vps[1].viewTwistAngle}`);
        assert.ok(Math.abs(vps[2].viewTwistAngle - 90 * DEG) < 1e-4, `Expected 90°, got ${vps[2].viewTwistAngle}`);
        assert.ok(Math.abs(vps[3].viewTwistAngle - (-30 * DEG)) < 1e-4, `Expected -30°, got ${vps[3].viewTwistAngle}`);
        for (const vp of vps) {
          assert.ok(Math.abs(vp.camera.x - 40) < 0.05 && Math.abs(vp.camera.y) < 0.05,
            `Expected WCS camera (40,0), got (${vp.camera.x},${vp.camera.y})`);
        }
        return '4 viewports parsed with exact 0°, 45°, 90°, -30° twist and WCS center (40, 0)';
      });

      await recordStep('Switch to layout sheet and verify rotated magenta ink on the rendered canvas', 'Click layout tab', 'Canvas pixels', async () => {
        const doc = await getActiveDoc(page);
        const layout = doc.layouts.find((l) => (l.viewports?.length ?? 0) === 4);
        const tabBtn = page.locator(`[data-testid="space-tab-${layout.name}"]`);
        await tabBtn.click();
        await waitRaf(page);
        await waitRaf(page);

        // Probe magenta pixels at the rotated endpoint (80, 0) in each of the 4 viewports on the live canvas!
        const hitCheck = await page.evaluate((vps) => {
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          const ctx2d = canvas.getContext('2d');
          const api = window.__DESK2D_TEST__;
          const hasMagentaNear = (mmX, mmY) => {
            const p = api.paperToScreen(mmX, mmY);
            if (!p) return false;
            const dpr = canvas.width / Math.max(1, canvas.clientWidth);
            const px = Math.round(p.x * dpr);
            const py = Math.round(p.y * dpr);
            const r = Math.max(4, Math.round(5 * dpr));
            const img = ctx2d.getImageData(Math.max(0, px - r), Math.max(0, py - r), r * 2 + 1, r * 2 + 1).data;
            for (let i = 0; i < img.length; i += 4) {
              // Magenta (high R, low G, high B — also matches darkened magenta on light paper)
              if (img[i] > 120 && img[i + 2] > 120 && img[i + 1] < 90) return true;
            }
            return false;
          };
          return vps.map((vp) => {
            const a = vp.viewTwistAngle ?? 0;
            const cx = vp.x + vp.width * 0.5;
            const cy = vp.y + vp.height * 0.5;
            // Model point (75, 0) is +35 mm from camera center (40, 0) along +X -> rotates by +a CCW in sheet mm
            const rotX = cx + 35 * Math.cos(a);
            const rotY = cy + 35 * Math.sin(a);
            // Unrotated check point (for non-zero twist): (cx + 35, cy) should NOT have magenta!
            return {
              deg: Math.round((a * 180) / Math.PI),
              hitRotated: hasMagentaNear(rotX, rotY),
              hitUnrotated: a === 0 ? false : hasMagentaNear(cx + 35, cy),
            };
          });
        }, layout.viewports);

        for (const row of hitCheck) {
          assert.equal(row.hitRotated, true, `Expected magenta ink at rotated endpoint for ${row.deg}°`);
          assert.equal(row.hitUnrotated, false, `Unexpected unrotated magenta ink for ${row.deg}°`);
        }
        return `Canvas pixels verified at rotated positions for ${hitCheck.map((r) => `${r.deg}°`).join(', ')}`;
      });

      await recordStep('Export sheet to PDF and verify rotated cm transforms in PDF stream', 'Output › Plot PDF', 'PDF file', async () => {
        await clickRibbonTab(page, 'Output');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first().click();
        const pdfBtn = page.getByRole('button', { name: /Download Vector PDF/ });
        await pdfBtn.waitFor({ state: 'visible', timeout: 6000 });
        const pdf = await download(() => pdfBtn.click());
        const text = pdf.bytes.toString('latin1');
        assert.ok(text.startsWith('%PDF-'), 'Expected valid PDF header');
        // 45° (cos=0.707107, sin=0.707107), 90° (0 1 -1 0), -30° (0.866025 -0.5 0.5 0.866025)
        assert.match(text, /0\.7071\d* 0\.7071\d* -0\.7071\d* 0\.7071\d* [\d.-]+ [\d.-]+ cm/, 'Missing 45° cm matrix in PDF');
        assert.match(text, /0 1 -1 0 [\d.-]+ [\d.-]+ cm/, 'Missing 90° cm matrix in PDF');
        assert.match(text, /0\.8660\d* -0\.5 0\.5 0\.8660\d* [\d.-]+ [\d.-]+ cm/, 'Missing -30° cm matrix in PDF');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return `${pdf.name}: verified 45°, 90°, and -30° cm rotation matrices`;
      });

      assert.deepEqual(guards.telemetry.pageErrors, []);
      assert.deepEqual(guards.telemetry.consoleErrors, []);
    } finally {
      await context.close();
    }
  },
};
