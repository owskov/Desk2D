import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// underlag-i-dxf-01 (K1): a drawing traced over a PDF underlay was exported as DXF, and the receiver got the
// underlay's outline and lines as loose lines among the user's own, without a word. A laser would cut them. Now Export
// DXF asks first, names the underlay and points to PDF import or EXPLODE; the DXF holds only the user's own circle.
// Save As DWG asks the same question with "Also save a .f2d". Export SVG leaves it out and says so. Only a synthetic
// PDF made here; downloads go to a temporary folder.
const MM = 72 / 25.4;
/** A one-page vector PDF (120 x 80 mm): a frame and a 30 mm diagonal line, at a corner far from the user's circle. */
function underlayPdf() {
  const p = (mm) => (mm * MM).toFixed(3);
  const content = `0.5 w 0 0 0 RG ${p(5)} ${p(5)} ${p(110)} ${p(70)} re S ${p(20)} ${p(20)} m ${p(50)} ${p(50)} l S`;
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

export default {
  id: 'pdf_underlay_dxf',
  title: 'A PDF underlay is left out of DXF, DWG and SVG, and the save says so first (PDF import or EXPLODE for its lines)',
  commands: ['PDFATTACH', 'CIRCLE', 'DXFOUT', 'SAVEAS', 'XLINE', 'SVGOUT'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, waitRaf, worldToPagePoint, clickRibbonTab, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-underlay-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const pdf = path.join(tmp, 'plan.pdf');
      fs.writeFileSync(pdf, underlayPdf());
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const tool = async (cmd) => {
        const btn = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await waitRaf(page);
      };
      const esc = async () => { for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await waitRaf(page); } };
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const takeDownload = async (from) => {
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) { await confirmFinished(); await page.waitForTimeout(100); }
        assert(downloads.length > from, 'A file must be downloaded');
        const d = downloads[from];
        const file = path.join(tmp, 'out', String(from), d.suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await d.saveAs(file);
        await page.waitForTimeout(300);
        await confirmFinished();
        return file;
      };
      const question = page.getByTestId('confirm-dialog');
      const asked = async (ms) => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          const text = await question.innerText({ timeout: 100 }).catch(() => '');
          if (text && !/Did the download finish\?/.test(text)) return text;
          await page.waitForTimeout(100);
        }
        return '';
      };
      const dxfLines = (text) => text.split(/\r?\n/).map((s) => s.trim());
      const entityTypes = (text) => {
        const l = dxfLines(text);
        const start = l.findIndex((v, i) => v === 'ENTITIES' && l[i - 1] === '2');
        const end = l.findIndex((v, i) => i > start && v === 'ENDSEC');
        const types = [];
        for (let i = start + 1; i < end; i += 2) if (l[i] === '0') types.push(l[i + 1]);
        // Drawing objects only: the sheet's VIEWPORT is no geometry.
        return types.filter((t) => !['VIEWPORT', 'ENDSEC'].includes(t));
      };

      let at = { x: 0, y: 0 };
      await recordStep('Attach a PDF underlay and draw over it', 'Insert > PDF Attach > plan.pdf; Home > Circle (2 clicks)',
        'Canvas-first underlay, then the user\'s own circle', async () => {
          await page.getByTestId('ribbon-new').click();
          await clickRibbonTab(page, 'Insert');
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tool('PDFATTACH')]);
          await chooser.setFiles(pdf);
          // billede-placering-01: the underlay hangs on the cursor; Enter twice = middle of the view at 1:1, as before.
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, 'PDFATTACH', { timeout: 15000 });
          await submitCli(page, '');
          await submitCli(page, '');
          const t0 = Date.now();
          let doc = await getActiveDoc(page);
          while (!doc.entities.some((e) => e.type === 'pdfunderlay') && Date.now() - t0 < 15000) {
            await page.waitForTimeout(150);
            doc = await getActiveDoc(page);
          }
          const ul = doc.entities.find((e) => e.type === 'pdfunderlay');
          assert(ul, 'PDF Attach must place an underlay');
          at = ul.position;
          await clickRibbonTab(page, 'Home');
          await page.getByTestId('cli-input').click();
          await tool('CIRCLE');
          // Below-left of the underlay (placed at the view center), away from its lines.
          await clickWorld(at.x - 30, at.y - 20);
          await clickWorld(at.x - 22, at.y - 20);
          await esc();
          doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'circle').length === 1, 'Two clicks with Circle must draw one circle');
          return `Underlay plan.pdf (${ul.pages?.[0]?.length ?? '?'} objects on the page) and 1 circle`;
        });

      await recordStep('Export DXF asks first and names the underlay', 'Output > Export DXF > Cancel; Output > Export DXF > Create DXF copy',
        'Same question as the other DXF losses; the file holds only the circle', async () => {
          await clickRibbonTab(page, 'Output');
          const from = downloads.length;
          await tool('DXFOUT');
          const text = await asked(6000);
          assert(/The PDF underlay plan\.pdf is left out of the DXF file\./.test(text) && /PDF import \(PDFIMPORT\) or EXPLODE/.test(text) &&
            /Save as \.f2d to keep the underlay\./.test(text), `Export DXF must name the underlay first, got "${text.slice(0, 400)}"`);
          await page.getByTestId('confirm-dialog-cancel').click();
          await page.waitForTimeout(800);
          assert(downloads.length === from, 'Cancel must save nothing');
          await tool('DXFOUT');
          assert(/plan\.pdf/.test(await asked(6000)), 'Export DXF must ask again');
          await page.getByTestId('confirm-dialog-confirm').click();
          const file = await takeDownload(from);
          const dxf = fs.readFileSync(file, 'latin1');
          const types = entityTypes(dxf);
          assert(JSON.stringify(types) === JSON.stringify(['CIRCLE']), `The DXF must hold only the user's circle, got ${JSON.stringify(types)}`);
          return `Asked: "${text.split('\n').find((l) => /plan\.pdf/.test(l))?.slice(0, 220)}"; Cancel saved nothing; ${path.basename(file)} entities: ${types.join(', ')}`;
        });

      await recordStep('Save As DWG asks the same question and offers a .f2d', 'Ctrl+Shift+S > DWG > Save > Save as DWG',
        'DWG loss question', async () => {
          const from = downloads.length;
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('Underlag');
          await page.getByTestId('save-as-fmt-dwg').click();
          await page.getByTestId('save-as-confirm-btn').click();
          const text = await asked(6000);
          assert(/Save as DWG\?/.test(text) && /The PDF underlay plan\.pdf is left out of the DWG file\./.test(text) &&
            /PDF import \(PDFIMPORT\) or EXPLODE/.test(text), `Save As DWG must name the underlay, got "${text.slice(0, 400)}"`);
          assert(/Also save a \.f2d/.test(await page.getByTestId('confirm-dialog-confirm').innerText()), 'The question must offer a .f2d');
          await page.getByTestId('confirm-dialog-secondary').click();
          const file = await takeDownload(from);
          assert(fs.readFileSync(file).subarray(0, 6).toString('latin1') === 'AC1015', `Expected an AC1015 DWG, got ${path.basename(file)}`);
          return `Asked: "${text.split('\n').find((l) => /plan\.pdf/.test(l))?.slice(0, 200)}"; ${path.basename(file)} saved`;
        });

      await recordStep('Export SVG leaves the underlay out and says so, next to the construction-line note; EXPLODE still gives its lines',
        'Home > Draw · More curves > XLine (2 clicks); Output > Export SVG; type EXPLODE > click the underlay\'s frame line > Enter',
        'Visible outcome; both SVG notes; the way to lines still works', async () => {
          await esc();
          // A construction line below the underlay: the SVG draws it trimmed and says so (svg-konstruktionslinjer).
          await clickRibbonTab(page, 'Home');
          await page.getByTestId('ribbon-draw-more').click();
          await waitRaf(page);
          await page.locator('[data-testid="ribbon-draw-more-panel"] [data-ribbon-cmd="XLINE"]').first().click();
          await clickWorld(at.x - 60, at.y - 40);
          await clickWorld(at.x + 60, at.y - 40);
          await esc();
          assert((await getActiveDoc(page)).entities.some((e) => e.type === 'xline'), 'XLine with two clicks must draw an XLINE');
          await clickRibbonTab(page, 'Output');
          const from = downloads.length;
          await tool('SVGOUT');
          // Export SVG first asks what the file is for (svg-folie-uden-ark-01): for viewing, as before.
          await page.getByTestId('svg-viewing-notice').waitFor();
          await page.getByTestId('svg-export-confirm').click();
          const file = await takeDownload(from);
          const svg = fs.readFileSync(file, 'utf8');
          // The circle and the trimmed XLINE; the underlay's frame and diagonal would be two more.
          assert((svg.match(/<(?:line|polyline|path|polygon)\b/g) ?? []).length <= 2, `The SVG must hold only the circle and the XLINE, got ${svg.slice(0, 300)}`);
          const notice = await page.getByTestId('file-notice').innerText({ timeout: 3000 }).catch(() => '');
          assert(/The PDF underlay plan\.pdf is left out of the SVG file\./.test(notice), `Export SVG must say the underlay is left out, got "${notice.slice(0, 200)}"`);
          const logs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
          assert(/construction line \(XLINE\/RAY\) is drawn trimmed to the SVG frame/.test(logs) &&
            /The PDF underlay plan\.pdf is left out of the SVG file\./.test(logs), `The history must show both SVG notes, got "${logs.slice(-400)}"`);
          await esc();
          await page.getByTestId('cli-input').fill('EXPLODE');
          await page.getByTestId('cli-input').press('Enter');
          await waitRaf(page);
          // The PDF's frame runs 5 mm inside the page: click its bottom line.
          await clickWorld(at.x + 60, at.y + 5);
          await page.keyboard.press('Enter');
          await waitRaf(page);
          const t0 = Date.now();
          let doc = await getActiveDoc(page);
          while (doc.entities.some((e) => e.type === 'pdfunderlay') && Date.now() - t0 < 4000) { await page.waitForTimeout(150); doc = await getActiveDoc(page); }
          assert(!doc.entities.some((e) => e.type === 'pdfunderlay') && doc.entities.filter((e) => e.type !== 'circle').length >= 2,
            `EXPLODE must turn the underlay into lines, got ${JSON.stringify(doc.entities.map((e) => e.type))}`);
          return `SVG without the underlay; notice "${notice.slice(0, 120)}"; EXPLODE gave ${doc.entities.length - 1} objects`;
        });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
