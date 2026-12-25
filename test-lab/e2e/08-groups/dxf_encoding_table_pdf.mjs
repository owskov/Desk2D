import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// dxf-tegnsaet-01: received DXF text encoding (m² without mÂ²), ROOM SCHEDULE ACAD_TABLE text height
// matching screen & PDF at 1:50, and Space them out keeping 94° angular dimensions off neighbors in R12.

const PT_PER_MM = 72 / 25.4;
const HELVETICA_CAP_EM = 0.718;

function pdfCapHeightsMm(text) {
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out = [];
  for (const stream of streams) {
    if (!/\bTj\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fontPt = 0;
    let prev = '';
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === 'Tf' && i >= 1) {
        const pt = Number(toks[i - 1]);
        if (Number.isFinite(pt)) fontPt = pt;
      } else if (t === 'Tj' && prev.startsWith('(') && prev.endsWith(')')) {
        const decoded = prev
          .slice(1, -1)
          .replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
          .replace(/\\([()\\])/g, '$1');
        out.push({ text: decoded, capMm: (fontPt * HELVETICA_CAP_EM) / PT_PER_MM });
      }
      prev = t;
    }
  }
  return out;
}

export default {
  id: 'dxf_encoding_table_pdf',
  title: 'Received DXF character encoding (m²), ACAD_TABLE PDF text height at 1:50, and angular dim auto-space',
  commands: ['OPEN', 'PLOT', 'PREEXPORTAUDIT', 'DIMAUTOSPACE'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    page.setDefaultTimeout(10000);
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    try {
      await ctx.startBlankViaRibbon(page);

      const aptPath = path.resolve(process.cwd(), 'test-lab/corpus/public/dxf/r2000-ac1015-apartment.dxf');
      await recordStep('Open r2000-ac1015-apartment.dxf: m² decoded cleanly and ROOM SCHEDULE textHeight is 160 mm', 'File input › r2000-ac1015-apartment.dxf', 'DXF import → entity check', async () => {
        await page.getByTestId('file-open-input').setInputFiles(aptPath);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName?.includes('apartment'));
        await waitRaf(page);
        const doc = await ctx.getActiveDoc(page);
        const mtexts = doc.entities.filter((e) => e.type === 'mtext').map((e) => e.text);
        const tbl = doc.entities.find((e) => e.type === 'table');
        const info = { mtexts, tblTextHeight: tbl?.textHeight, tblCells: tbl?.cells?.flat() ?? [] };
        assert.ok(info.mtexts.some((t) => t.includes('34.6 m²')), `Expected 34.6 m² in MTEXT, got ${JSON.stringify(info.mtexts)}`);
        assert.ok(!info.mtexts.some((t) => t.includes('Â²')), 'Found mÂ² mojibake in MTEXT');
        assert.ok(info.tblCells.includes('58.7 m²'), `Expected 58.7 m² in TABLE, got ${JSON.stringify(info.tblCells)}`);
        assert.ok(!info.tblCells.some((c) => c.includes('Â²')), 'Found mÂ² mojibake in TABLE');
        assert.ok(Math.abs((info.tblTextHeight ?? 0) - 160) < 1, `Expected table textHeight ≈ 160, got ${info.tblTextHeight}`);
        return `m² intact, ROOM SCHEDULE textHeight=${info.tblTextHeight} mm`;
      });

      await recordStep('Plot r2000-ac1015-apartment.dxf on A3 at 1:50: ROOM SCHEDULE & 58.7 m² print at 3.2 mm (no mÂ²)', 'Output › Plot PDF › A3 1:50 › Download Vector PDF', 'Dialog → PDF stream', async () => {
        await clickRibbonTab(page, 'Output');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
        await btn.waitFor({ state: 'visible', timeout: 4000 });
        await btn.click();
        await waitRaf(page);
        const paperSel = page.locator('.modal-card select').first();
        if (await paperSel.isVisible()) await paperSel.selectOption('A3');
        const scaleInput = page.locator('.modal-card input[type="text"], .modal-card input[type="number"]').filter({ hasNotText: /./ });
        const byLabel = page.getByLabel(/Plot Scale/i);
        if (await byLabel.count()) {
          await byLabel.first().fill('50');
        } else if (await scaleInput.count()) {
          await scaleInput.first().fill('50');
        }
        await waitRaf(page);
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const runs = pdfCapHeightsMm(pdf.text);
        const sched = runs.find((r) => r.text.includes('ROOM SCHEDULE'));
        const total = runs.find((r) => r.text.includes('58.7 m²'));
        assert.ok(sched && Math.abs(sched.capMm - 3.2) <= 0.3, `Expected ROOM SCHEDULE ≈ 3.2 mm in PDF, got ${sched?.capMm}`);
        assert.ok(total && Math.abs(total.capMm - 3.2) <= 0.3, `Expected 58.7 m² ≈ 3.2 mm in PDF, got ${total?.capMm}`);
        assert.ok(!runs.some((r) => r.text.includes('Â²')), 'Found mÂ² mojibake in PDF');
        return `${pdf.name}: ROOM SCHEDULE=${sched.capMm.toFixed(2)} mm, 58.7 m²=${total.capMm.toFixed(2)} mm`;
      });

      const r12Path = path.resolve(process.cwd(), 'test-lab/corpus/public/dxf/r12-ac1009-sample.dxf');
      await recordStep('R12 sample: Space them out does not blow up 94° angular dimensions across neighbors', 'File input › r12-ac1009-sample.dxf › Tools › Pre-Export Check › Space them out', 'UI fix → geometry check', async () => {
        await page.getByTestId('file-open-input').setInputFiles(r12Path);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName?.includes('r12'));
        await waitRaf(page);
        // Set overall dim scale to 70 (matching A3-fit legibility scale) and reload as .f2d, then click Pre-Export Check › Space them out
        const proj = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        proj.document.name = 'r12_scaled';
        proj.document.dimStyle.scale = 70;
        if (Array.isArray(proj.document.dimStyles)) {
          for (const ds of proj.document.dimStyles) ds.scale = 70;
        }
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'r12_scaled.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(proj)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'r12_scaled');
        await waitRaf(page);
        const beforeDoc = await ctx.getActiveDoc(page);
        const beforeR = beforeDoc.entities
          .filter((e) => e.type === 'dimension' && e.dimType === 'angular')
          .map((d) => Math.hypot(d.textPos.x - d.p1.x, d.textPos.y - d.p1.y));
        assert.equal(beforeR.length, 2, `Expected 2 angular dims in r12, got ${beforeR.length}`);
        await clickRibbonTab(page, 'Tools');
        await ctx.clickRibbonTool(page, /^Pre-Export Check$/i);
        const row = page.getByTestId('preflight-dimOverlap');
        await row.waitFor({ state: 'visible', timeout: 5000 });
        await row.getByRole('button', { name: /Space them out/i }).click();
        await waitRaf(page);
        const afterDoc = await ctx.getActiveDoc(page);
        const afterR = afterDoc.entities
          .filter((e) => e.type === 'dimension' && e.dimType === 'angular')
          .map((d) => Math.hypot(d.textPos.x - d.p1.x, d.textPos.y - d.p1.y));
        for (let i = 0; i < beforeR.length; i++) {
          assert.ok(afterR[i] < beforeR[i] * 2.5, `Angular dim ${i} radius exploded from ${beforeR[i].toFixed(1)} to ${afterR[i].toFixed(1)}`);
        }
        return `Angular radii stayed bounded: ${beforeR.map((v) => v.toFixed(1)).join(', ')} -> ${afterR.map((v) => v.toFixed(1)).join(', ')}`;
      });

      await recordStep('Legacy AC1015 codepages (BLÅ–HVID, MÅ², а«») stay codepage-decoded and DIMAUTOSPACE separates concentric 45°/30° angular dims', 'File input › synthetic AC1015 ANSI_1252/1251 + DIMAUTOSPACE', 'DXF codepage + concentric angular dim check', async () => {
        const makeAc1015Dxf = (codepage, texts) => {
          const head = Buffer.from(
            `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\n${codepage}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n`,
            'ascii',
          );
          const chunks = [head];
          texts.forEach((rawBytes, idx) => {
            chunks.push(Buffer.from(`0\nTEXT\n8\n0\n10\n0\n20\n${idx * 20}\n40\n5\n1\n`, 'ascii'));
            chunks.push(Buffer.from(rawBytes));
            chunks.push(Buffer.from('\n', 'ascii'));
          });
          chunks.push(Buffer.from('0\nENDSEC\n0\nEOF\n', 'ascii'));
          return Buffer.concat(chunks);
        };

        // CP1252 bytes: "BLÅ–HVID" (C5 96), "MÅ²" (C5 B2), "Å° Å°" (C5 B0 20 C5 B0)
        const cp1252Buf = makeAc1015Dxf('ANSI_1252', [
          [0x42, 0x4c, 0xc5, 0x96, 0x48, 0x56, 0x49, 0x44],
          [0x4d, 0xc5, 0xb2],
          [0xc5, 0xb0, 0x20, 0xc5, 0xb0],
        ]);
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'legacy_cp1252_traps.dxf',
          mimeType: 'application/dxf',
          buffer: cp1252Buf,
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName?.includes('legacy_cp1252_traps'));
        await waitRaf(page);
        const doc1252 = await ctx.getActiveDoc(page);
        const texts1252 = doc1252.entities.filter((e) => e.type === 'text').map((e) => e.text);
        assert.deepEqual(texts1252, ['BLÅ–HVID', 'MÅ²', 'Å° Å°'], `CP1252 traps misdecoded: ${JSON.stringify(texts1252)}`);

        // CP1251 bytes: "а«»" (E0 AB BB)
        const cp1251Buf = makeAc1015Dxf('ANSI_1251', [[0xe0, 0xab, 0xbb]]);
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'legacy_cp1251_traps.dxf',
          mimeType: 'application/dxf',
          buffer: cp1251Buf,
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName?.includes('legacy_cp1251_traps'));
        await waitRaf(page);
        const doc1251 = await ctx.getActiveDoc(page);
        const texts1251 = doc1251.entities.filter((e) => e.type === 'text').map((e) => e.text);
        assert.deepEqual(texts1251, ['а«»'], `CP1251 trap misdecoded: ${JSON.stringify(texts1251)}`);

        // Two overlapping concentric angular dims (45° and 30° around (0,0)) in standard mm drawing (textHeight 10)
        const proj = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        proj.document.name = 'concentric_ang_mm';
        proj.document.units = 'mm';
        proj.document.dimStyle = { ...proj.document.dimStyle, textHeight: 10, scale: 1 };
        if (Array.isArray(proj.document.dimStyles)) {
          for (const ds of proj.document.dimStyles) {
            ds.textHeight = 10;
            ds.scale = 1;
          }
        }
        const rad30 = (30 * Math.PI) / 180;
        const rad45 = (45 * Math.PI) / 180;
        proj.document.entities = [
          {
            id: 'ang45',
            type: 'dimension',
            dimType: 'angular',
            layer: '0',
            color: 'BYLAYER',
            linetype: 'BYLAYER',
            lineweight: -1,
            ltscale: 1,
            visible: true,
            p1: { x: 0, y: 0 },
            p2: { x: 80, y: 0 },
            p3: { x: 80 * Math.cos(rad45), y: 80 * Math.sin(rad45) },
            textPos: { x: 30, y: 12 },
          },
          {
            id: 'ang30',
            type: 'dimension',
            dimType: 'angular',
            layer: '0',
            color: 'BYLAYER',
            linetype: 'BYLAYER',
            lineweight: -1,
            ltscale: 1,
            visible: true,
            p1: { x: 0, y: 0 },
            p2: { x: 80, y: 0 },
            p3: { x: 80 * Math.cos(rad30), y: 80 * Math.sin(rad30) },
            textPos: { x: 30, y: 12 },
          },
        ];
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'concentric_ang_mm.f2d',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(proj)),
        });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'concentric_ang_mm');
        await waitRaf(page);
        const row = page.getByTestId('preflight-dimOverlap');
        await row.waitFor({ state: 'visible', timeout: 5000 });
        await row.getByRole('button', { name: /Space them out/i }).click();
        await waitRaf(page);
        const spacedDoc = await ctx.getActiveDoc(page);
        const d30 = spacedDoc.entities.find((e) => e.id === 'ang30');
        const d45 = spacedDoc.entities.find((e) => e.id === 'ang45');
        assert.ok(d30 && d45, 'Expected both angular dims after DIMAUTOSPACE');
        const r30 = Math.hypot(d30.textPos.x, d30.textPos.y);
        const r45 = Math.hypot(d45.textPos.x, d45.textPos.y);
        assert.ok(r45 > r30 + 20, `Expected 45° angular dim to separate outward from 30°: r30=${r30.toFixed(1)}, r45=${r45.toFixed(1)}`);
        return `CP1252=${texts1252.join('/')}, CP1251=${texts1251[0]}, angular r30=${r30.toFixed(1)} -> r45=${r45.toFixed(1)}`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in dxf_encoding_table_pdf');
    } finally {
      await context.close();
    }
  },
};
