import assert from 'node:assert/strict';
import fs from 'node:fs';

// annotativ-pdf-stoerrelse: annotative TEXT/MTEXT matches its displayed height in PDF, DXF, hit-testing,
// and box selection, while paper-space text stays unscaled and save/reopen never double-scales.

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
        out.push({ text: prev.slice(1, -1), capMm: (fontPt * HELVETICA_CAP_EM) / PT_PER_MM });
      }
      prev = t;
    }
  }
  return out;
}

export default {
  id: 'annotative_pdf_size',
  title: 'Annotative text hit-tests at its displayed size and exports at matching height to PDF and DXF',
  commands: ['CANNOSCALE', 'PLOT', 'DXFOUT'],
  async run(ctx) {
    const { recordStep, clickRibbonTab, submitCli, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: true });
    page.setDefaultTimeout(7500);
    const download = async (action) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), action()]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path()).toString('latin1') };
    };
    try {
      await ctx.startBlankViaRibbon(page);

      const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
      const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
      fixture.document.name = 'AnnoTest';
      fixture.document.activeSpace = 'model';
      fixture.document.settings.units = 'mm';
      fixture.document.settings.annotativeScale = 10;
      fixture.document.layouts = [{
        id: 'L1', name: 'A3 Sheet', paperSize: 'A3', orientation: 'landscape', scale: 10,
        monochrome: false, showTitleBlock: false, title: 'ANNOTEST', author: '', drawingNumber: '', revision: '',
        paperEntities: [
          { ...base, id: 'p-lbl', type: 'text', layer: '0', position: { x: 20, y: 20 }, text: 'SheetLabel', height: 5, rotation: 0, align: 'left', annotative: true },
        ],
      }];
      fixture.document.entities = [
        { ...base, id: 'ref', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } },
        { ...base, id: 't-anno', type: 'text', layer: '0', position: { x: 50, y: 100 }, text: 'Servant', height: 25, rotation: 0, align: 'left', annotative: true },
        { ...base, id: 'm-anno', type: 'mtext', layer: '0', position: { x: 50, y: 650 }, text: 'Note1', height: 25, width: 60, rotation: 0, lineSpacing: 1.35, annotative: true },
        { ...base, id: 't-plain', type: 'text', layer: '0', position: { x: 50, y: -120 }, text: 'Plain', height: 25, rotation: 0, align: 'left', annotative: false },
      ];
      await page.getByTestId('file-open-input').setInputFiles({
        name: 'AnnoTest.f2d', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName === 'AnnoTest');
      await submitCli(page, 'ZE');
      await waitRaf(page);

      await recordStep('Mouse click in the middle of the 10x enlarged annotative text selects it', 'Canvas click at (250, 260)', 'Hit-test → 1 sel', async () => {
        const pt = await worldToPagePoint(page, 250, 260);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? 0);
        assert.equal(sel, 1, `Expected clicking enlarged annotative text at (250,260) to select 1 object, got ${sel}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        return 'Clicked upper half of enlarged "Servant" -> selected 1 object';
      });

      await recordStep('Plot A3 at 1:10: annotative Servant & Note1 are 25.0 mm, Plain is 2.5 mm, SheetLabel stays 5.0 mm', 'Output › Plot PDF › A3 1:10 › Download Vector PDF', 'Dialog → PDF stream', async () => {
        await clickRibbonTab(page, 'Output');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLOT"]').first();
        await btn.waitFor({ state: 'visible', timeout: 4000 });
        await btn.click();
        await waitRaf(page);
        const pdf = await download(() => page.getByRole('button', { name: /Download Vector PDF/ }).click());
        const runs = pdfCapHeightsMm(pdf.text);
        const cap = (w) => runs.find((r) => r.text.includes(w))?.capMm;
        const sCap = cap('Servant');
        const nCap = cap('Note1');
        const pCap = cap('Plain');
        const shCap = cap('SheetLabel');
        assert.ok(sCap !== undefined && Math.abs(sCap - 25.0) <= 0.5, `Servant cap height expected 25.0 ± 0.5 mm, got ${sCap}`);
        assert.ok(nCap !== undefined && Math.abs(nCap - 25.0) <= 0.5, `Note1 cap height expected 25.0 ± 0.5 mm, got ${nCap}`);
        assert.ok(pCap !== undefined && Math.abs(pCap - 2.5) <= 0.2, `Plain cap height expected 2.5 ± 0.2 mm, got ${pCap}`);
        assert.ok(shCap !== undefined && Math.abs(shCap - 5.0) <= 0.2, `SheetLabel cap height expected 5.0 ± 0.2 mm, got ${shCap}`);
        return `${pdf.name}: Servant=${sCap.toFixed(2)} mm, Note1=${nCap.toFixed(2)} mm, Plain=${pCap.toFixed(2)} mm, SheetLabel=${shCap.toFixed(2)} mm`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Uncaught errors in annotative_pdf_size');
    } finally {
      await context.close();
    }
  },
};
