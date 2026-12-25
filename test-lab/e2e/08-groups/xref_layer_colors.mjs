import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// xbind-lagfarver-01: an Xref keeps its own layers. The Xref has layer A green (ACI 3) with its own dashed linetype
// MYDASH 10/-5 and 0.50 mm, FRZ frozen and NP not plotted; the host has its own A red and MYDASH 20/-10. With the
// mouse: attach, see the Xref's A green next to the host's red A and nothing of FRZ, XBIND > Bind, see x$0$A green with
// the Xref's dashes and states, one Ctrl+Z brings the Xref back and Ctrl+Y binds again, Save as DWG and reopen keeps
// the layers. Facit measured in another CAD program's console (private report). Only synthetic drawings.
const layer = (name, aci, extra = []) => ['0', 'LAYER', '2', name, '70', '0', '62', String(aci), '6', 'CONTINUOUS', ...extra];
const ltype = (name, dash, gap) => ['0', 'LTYPE', '2', name, '70', '0', '3', name, '72', '65', '73', '2', '40', String(dash - gap), '49', String(dash), '49', String(gap)];
const line = (lay, x) => ['0', 'LINE', '8', lay, '10', String(x), '20', '0', '11', String(x), '21', '100'];
const dxf = (ltypes, layers, lines) => [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LTYPE', '70', String(ltypes.length + 1), ...['0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid', '72', '65', '73', '0', '40', '0'], ...ltypes.flat(), '0', 'ENDTAB',
  '0', 'TABLE', '2', 'LAYER', '70', String(layers.length + 1), ...layer('0', 7), ...layers.flat(), '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES', ...lines.flat(), '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

// Layer A uses MYDASH (replacing CONTINUOUS), 0.50 mm. FRZ frozen (70 = 1), NP not plotted (290 = 0).
const withLt = (rows, lt) => rows.map((v, i) => (rows[i - 1] === '6' ? lt : v));
const xrefDxf = () => dxf(
  [ltype('MYDASH', 10, -5)],
  [withLt(layer('A', 3, ['370', '50']), 'MYDASH'), ['0', 'LAYER', '2', 'FRZ', '70', '1', '62', '5', '6', 'CONTINUOUS'], layer('NP', 1, ['290', '0']), layer('Wall', 2)],
  [line('A', 0), line('FRZ', 20), line('NP', 40), line('Wall', 60)],
);
const hostDxf = () => dxf([ltype('MYDASH', 20, -10)], [layer('A', 1), layer('WALL', 5)], [line('A', -40)]);

export default {
  id: 'xref_layer_colors',
  title: 'An Xref keeps its own layer colours, linetypes and states before and after XBIND, undo, redo and DWG',
  commands: ['XATTACH', 'XBIND', 'UNDO', 'REDO', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, worldToPagePoint, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-xreflayers-'));
    const xrefFile = path.join(tmp, 'x.dxf');
    const hostFile = path.join(tmp, 'host.dxf');
    fs.writeFileSync(xrefFile, xrefDxf());
    fs.writeFileSync(hostFile, hostDxf());
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const waitFor = async (what, fn, arg) => {
        try {
          await page.waitForFunction(fn, arg, { timeout: 8000 });
        } catch {
          const s = await state();
          throw new Error(`Timed out waiting for ${what}: ${JSON.stringify({ cmd: s.activeCommand?.name ?? null, prompt: s.activeCommand?.prompt ?? null })}`);
        }
      };
      const waitCmd = (name) => waitFor(`command ${name}`, (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name);
      const waitNoCmd = () => waitFor('no active command', () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null);
      const layerOf = (doc, name) => doc.layers.find((l) => l.name === name);
      const openFile = async (file) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(n), path.basename(file), { timeout: 15000 });
        await waitRaf(page);
      };
      // Pixels along a vertical drawing line at x, from y 20 to 80: how many are mostly green, red, blue or any ink.
      const inkAt = async (x) => {
        const a = await worldToPagePoint(page, x - 1.5, 80);
        const b = await worldToPagePoint(page, x + 1.5, 20);
        return page.getByTestId('cad-scene-canvas').evaluate((canvas, { a, b }) => {
          const r = canvas.getBoundingClientRect();
          const sx = canvas.width / r.width;
          const sy = canvas.height / r.height;
          const x0 = Math.floor((Math.min(a.x, b.x) - r.x) * sx);
          const y0 = Math.floor((Math.min(a.y, b.y) - r.y) * sy);
          const w = Math.max(1, Math.ceil(Math.abs(b.x - a.x) * sx));
          const h = Math.max(1, Math.ceil(Math.abs(b.y - a.y) * sy));
          const d = canvas.getContext('2d').getImageData(x0, y0, w, h).data;
          const bg = [d[0], d[1], d[2]];
          let green = 0, red = 0, blue = 0, ink = 0;
          for (let i = 0; i < d.length; i += 4) {
            const [R, G, B] = [d[i], d[i + 1], d[i + 2]];
            if (Math.abs(R - bg[0]) + Math.abs(G - bg[1]) + Math.abs(B - bg[2]) < 40) continue;
            ink++;
            if (G > R + 30 && G > B + 10) green++;
            if (R > G + 40 && R > B + 40) red++;
            if (B > R + 60 && B > G + 20) blue++;
          }
          return { green, red, blue, ink };
        }, { a, b });
      };
      const zoomAll = async () => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, '-50,-10');
        await submitCli(page, '70,110');
        await waitRaf(page);
        await waitRaf(page);
      };

      await recordStep('Attach the Xref and see its own layer colours', 'Open host.dxf > Insert > Attach Xref > x.dxf > Enter', 'Canvas placement', async () => {
        await openFile(hostFile);
        await clickRibbonTab(page, 'Insert');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), clickRibbonTool(page, /^Attach Xref$/i)]);
        await chooser.setFiles(xrefFile);
        await waitCmd('XATTACH');
        await page.keyboard.press('Enter'); // Enter = 0,0
        await waitNoCmd();
        await zoomAll();
        const doc = await getActiveDoc(page);
        const xr = doc.entities.find((e) => e.type === 'xref');
        assert(xr, 'XATTACH must attach the Xref');
        const own = new Map((xr.layers ?? []).map((l) => [l.name, l]));
        assert(own.get('A')?.colorAci === 3 && own.get('A')?.linetypeName === 'X$0$MYDASH', `The Xref must keep its own A (got ${JSON.stringify(own.get('A'))})`);
        assert(own.get('FRZ')?.frozen === true && own.get('NP')?.printable === false, 'The Xref must keep its frozen and non-plotting layers');
        assert(doc.settings.linetypePatterns?.['X$0$MYDASH']?.join() === '10,-5' && doc.settings.linetypePatterns?.MYDASH?.join() === '20,-10',
          `Both dash lengths must be kept (got ${JSON.stringify(doc.settings.linetypePatterns)})`);
        const xA = await inkAt(0);
        const hostA = await inkAt(-40);
        const frz = await inkAt(20);
        assert(xA.green > 3 && xA.red === 0, `The Xref's A line must be drawn green, not the host's red (got ${JSON.stringify(xA)})`);
        assert(hostA.red > 3, `The host's own A line must stay red (got ${JSON.stringify(hostA)})`);
        // FRZ is blue (ACI 5): no blue there (the grid may cross the strip).
        assert(frz.blue === 0, `The Xref's frozen layer must not be drawn (got ${JSON.stringify(frz)})`);
        return `Xref A green (${xA.green} px), host A red (${hostA.red} px), frozen layer hidden`;
      });

      const checkBound = (doc) => {
        const a = layerOf(doc, 'x$0$A');
        assert(a?.colorAci === 3 && a?.lineweight === 0.5 && a?.linetypeName === 'X$0$MYDASH', `Bind must give x$0$A the Xref's values (got ${JSON.stringify(a)})`);
        assert(doc.settings.linetypePatterns?.['X$0$MYDASH']?.join() === '10,-5', 'x$0$A must keep the Xref dash length');
        assert(layerOf(doc, 'x$0$FRZ')?.frozen === true, 'x$0$FRZ must stay frozen');
        assert(layerOf(doc, 'x$0$NP')?.printable === false, 'x$0$NP must stay non-plotting');
        assert(layerOf(doc, 'x$0$Wall')?.colorAci === 2, 'x$0$Wall must keep the Xref colour');
        assert(layerOf(doc, 'A')?.colorAci === 1, "The host's own A must stay red");
      };

      await recordStep('Bind the Xref and keep its layers', 'Insert > Bind Xref > click the Xref > Bind', 'Verb-First', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Bind Xref$/i);
        await waitCmd('XBIND');
        const pt = await worldToPagePoint(page, 0, 50);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        await page.locator('.cli-opt-chip', { hasText: /^Bind/ }).first().click();
        await waitNoCmd();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(!doc.entities.some((e) => e.type === 'xref'), 'Bind must turn the Xref into a block');
        checkBound(doc);
        const xA = await inkAt(0);
        assert(xA.green > 3 && xA.red === 0, `The bound A line must stay green (got ${JSON.stringify(xA)})`);
        assert((await inkAt(20)).blue === 0, 'The bound frozen layer must stay hidden');
        return `x$0$A ACI 3, 0.50 mm, X$0$MYDASH 10/-5; FRZ frozen, NP not plotted; green on screen (${xA.green} px)`;
      });

      await recordStep('Undo and redo the bind in one step each', 'Ctrl+Z, Ctrl+Y', 'Undo / Redo', async () => {
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(doc.entities.some((e) => e.type === 'xref') && !doc.layers.some((l) => l.name.startsWith('x$0$')), 'One Ctrl+Z must bring the Xref back without bound layers');
        await page.getByTestId('cli-input').press('Control+y');
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(!doc.entities.some((e) => e.type === 'xref'), 'One Ctrl+Y must bind again');
        checkBound(doc);
        return 'Ctrl+Z restores the Xref, Ctrl+Y binds again';
      });

      await recordStep('Save as DWG and reopen keeps the bound layers', 'Ctrl+Shift+S > DWG > Save; Open', 'Round Trip', async () => {
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Bundet');
        await page.getByTestId('save-as-fmt-dwg').click();
        await page.getByTestId('save-as-confirm-btn').click();
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          const confirm = page.getByTestId('confirm-dialog-secondary');
          if (await confirm.isVisible().catch(() => false)) await confirm.click().catch(() => {});
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, 'Save as DWG must download a file');
        const file = path.join(tmp, 'out', downloads[from].suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await downloads[from].saveAs(file);
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const done = page.getByTestId('confirm-dialog-confirm');
        if (/Did the download finish\?/.test(await page.getByTestId('confirm-dialog').innerText({ timeout: 300 }).catch(() => ''))) await done.click().catch(() => {});
        await openFile(file);
        checkBound(await getActiveDoc(page));
        return `${path.basename(file)} reopened with x$0$A green, FRZ frozen, NP not plotting`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
