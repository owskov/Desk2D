import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// xref-lag-i-laglisten-01: the layers of an Xref are listed in the Layers panel as x|A, grouped per Xref and foldable.
// The host has its own A (red); the Xref x has A (green) and Wall (yellow). The same file is attached twice, which is one
// Xref with two insertions. With the mouse: the panel shows one group "x · 2 insertions" with x|A and x|Wall; freezing
// x|A hides it in both insertions while the host's A stays drawn; freezing the host's A never hides x|A; one Ctrl+Z per
// change; the filter finds x|Wall; LAYFRZ with a click on an object inside the Xref freezes x|A; the Xref Manager lists
// one row with "Reload All…"; Save as DXF and Open keep x|A frozen. Facit measured in another CAD program's console
// (private report). Only synthetic drawings; downloads go to a temporary folder.
const layer = (name, aci) => ['0', 'LAYER', '2', name, '70', '0', '62', String(aci), '6', 'CONTINUOUS'];
const line = (lay, x) => ['0', 'LINE', '8', lay, '10', String(x), '20', '0', '11', String(x), '21', '100'];
const dxf = (layers, lines) => [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER', '70', String(layers.length + 1), ...layer('0', 7), ...layers.flat(), '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES', ...lines.flat(), '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');
const xrefDxf = () => dxf([layer('A', 3), layer('Wall', 2)], [line('A', 10), line('Wall', 30)]);
const hostDxf = () => dxf([layer('A', 1)], [line('A', -40)]);

export default {
  id: 'xref_layer_list',
  title: 'Xref layers in the Layers panel as x|A: one group per Xref, freeze apart from the host, filter, LAYFRZ click, DXF',
  commands: ['XATTACH', 'LAYFRZ', 'XREF', 'UNDO', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, getActiveDoc, waitRaf, worldToPagePoint, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-xreflist-'));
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
      const xrefs = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'xref');
      const frozenA = async () => (await xrefs()).map((x) => x.layerOverrides?.A?.frozen === true);
      const undo = async () => {
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
      };
      const openFile = async (file) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(n), path.basename(file), { timeout: 15000 });
        await waitRaf(page);
      };
      const attach = async (point) => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Insert');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), clickRibbonTool(page, /^Attach Xref$/i)]);
        await chooser.setFiles(xrefFile);
        await waitCmd('XATTACH');
        if (point) await submitCli(page, point);
        else await page.keyboard.press('Enter'); // Enter = 0,0
        await waitNoCmd();
      };
      // Pixels along a vertical drawing line at x, from y 20 to 80: how many are mostly green or red. The Xref lines are
      // away from x = 0, where the UCS Y axis is drawn green.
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
          let green = 0, red = 0;
          for (let i = 0; i < d.length; i += 4) {
            const [R, G, B] = [d[i], d[i + 1], d[i + 2]];
            if (G > R + 30 && G > B + 10) green++;
            if (R > G + 40 && R > B + 40) red++;
          }
          return { green, red };
        }, { a, b });
      };
      const zoomAll = async () => {
        await submitCli(page, 'ZOOM');
        await submitCli(page, '-50,-10');
        await submitCli(page, '130,110');
        await waitRaf(page);
        await waitRaf(page);
      };
      const panel = () => page.getByTestId('layer-manager');
      const openPanel = async () => {
        if (!(await panel().isVisible().catch(() => false))) {
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Layers?$/i);
        }
        await panel().waitFor({ timeout: 5000 });
      };
      const group = () => page.getByTestId('xref-layer-group-x');
      const row = (name) => group().locator(`[data-testid="xref-layer-row"][data-layer="${name}"]`);
      const expandGroup = async () => {
        const toggle = group().getByTestId('xref-layer-group-toggle');
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        await row('x|A').waitFor({ timeout: 5000 });
      };

      await recordStep('The same file twice is one Xref with its layers as x|A in the Layers panel', 'Open host.dxf > Insert > Attach Xref ×2 (Enter; 100,0) > Home > Layers', 'Canvas placement', async () => {
        await openFile(hostFile);
        await attach(null);
        await attach('100,0');
        await zoomAll();
        const xs = await xrefs();
        assert(xs.length === 2 && xs.every((x) => x.name === 'x'), `Both insertions must be the Xref x, got ${xs.map((x) => x.name)}`);
        const doc = await getActiveDoc(page);
        assert(!doc.layers.some((l) => l.name.includes('|')), `x|A must not become a host layer, got ${doc.layers.map((l) => l.name)}`);
        await openPanel();
        const toggleText = await group().getByTestId('xref-layer-group-toggle').innerText();
        assert(/Xref x/.test(toggleText) && /2 insertions/.test(toggleText), `One group "Xref x · 2 insertions" expected, got "${toggleText}"`);
        assert(await page.locator('[data-testid^="xref-layer-group-"]:not([data-testid="xref-layer-group-toggle"])').count() === 1, 'One group per Xref');
        assert(await row('x|A').count() === 0, 'The group starts folded');
        await expandGroup();
        const names = await group().getByTestId('xref-layer-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-layer')));
        assert(names.includes('x|A') && names.includes('x|Wall'), `Rows x|A and x|Wall expected, got ${names}`);
        const xA = await inkAt(10);
        const xA2 = await inkAt(110);
        const hostA = await inkAt(-40);
        assert(xA.green > 3 && xA2.green > 3 && hostA.red > 3, `x|A green in both insertions, host A red (got ${JSON.stringify({ xA, xA2, hostA })})`);
        return `One group "${toggleText.replace(/\s+/g, ' ').trim()}", rows ${names.join(', ')}`;
      });

      await recordStep('Freeze x|A: both insertions hide it, the host A stays; one Ctrl+Z', 'Layers > Xref x > x|A ❄; Ctrl+Z', 'Panel', async () => {
        await row('x|A').getByTestId('xref-layer-freeze').click();
        await waitRaf(page);
        assert(JSON.stringify(await frozenA()) === '[true,true]', `x|A must freeze in both insertions, got ${await frozenA()}`);
        const xA = await inkAt(10);
        const xA2 = await inkAt(110);
        const hostA = await inkAt(-40);
        assert(xA.green === 0 && xA2.green === 0, `Frozen x|A must not be drawn (got ${JSON.stringify({ xA, xA2 })})`);
        assert(hostA.red > 3, `The host's A must stay drawn (got ${JSON.stringify(hostA)})`);
        const doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'A')?.frozen !== true, "Freezing x|A must not freeze the host's A");
        await undo();
        assert(JSON.stringify(await frozenA()) === '[false,false]', `One Ctrl+Z must thaw x|A in both, got ${await frozenA()}`);
        return 'x|A frozen in 2 insertions, host A drawn; Ctrl+Z thaws both';
      });

      await recordStep("Freezing the host's A never hides x|A", 'Layers > A ❄; Ctrl+Z', 'Panel', async () => {
        await openPanel();
        const hostCard = panel().locator('.layer-list .layer-card:not(.xref-layer-card)').filter({ has: page.locator('.layer-name', { hasText: /^A$/ }) });
        await hostCard.locator('button[title="Freeze Layer"]').click();
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'A')?.frozen === true, "The host's A must freeze");
        assert(JSON.stringify(await frozenA()) === '[false,false]', `x|A must stay thawed, got ${await frozenA()}`);
        const xA = await inkAt(10);
        const hostA = await inkAt(-40);
        assert(xA.green > 3 && hostA.red === 0, `x|A drawn, host A hidden (got ${JSON.stringify({ xA, hostA })})`);
        await undo();
        assert((await getActiveDoc(page)).layers.find((l) => l.name === 'A')?.frozen !== true, 'One Ctrl+Z must thaw the host A');
        return `Host A frozen, x|A still green (${xA.green} px)`;
      });

      await recordStep('The filter finds Xref layers', 'Layers > filter "x|w"', 'Search', async () => {
        await openPanel();
        const filter = panel().locator('input.layer-filter');
        await filter.fill('x|w');
        await waitRaf(page);
        const names = await group().getByTestId('xref-layer-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-layer')));
        assert(JSON.stringify(names) === '["x|Wall"]', `The filter must show only x|Wall, got ${names}`);
        const hostCards = await panel().locator('.layer-list .layer-card:not(.xref-layer-card)').count();
        assert(hostCards === 0, `No host layer matches "x|w", got ${hostCards}`);
        await filter.fill('');
        return 'Filter "x|w" shows x|Wall only';
      });

      await recordStep('LAYFRZ with a click inside the Xref freezes x|A', 'LAYFRZ > click the Xref line at 110,50 > Enter; Ctrl+Z', 'Verb-First pick', async () => {
        await page.keyboard.press('Escape');
        await submitCli(page, 'LAYFRZ');
        await waitCmd('LAYFRZ');
        const pt = await worldToPagePoint(page, 110, 50);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        assert(JSON.stringify(await frozenA()) === '[true,true]', `A click on x|A must freeze x|A in both insertions, got ${await frozenA()}`);
        assert((await getActiveDoc(page)).layers.find((l) => l.name === 'A')?.frozen !== true, "LAYFRZ on x|A must not freeze the host's A");
        await page.keyboard.press('Enter');
        await waitNoCmd();
        await undo();
        assert(JSON.stringify(await frozenA()) === '[false,false]', `One Ctrl+Z must undo the LAYFRZ pick, got ${await frozenA()}`);
        return 'LAYFRZ click inside the Xref froze x|A; Ctrl+Z thaws it';
      });

      await recordStep('The Xref Manager lists the file once and offers Reload All', 'Insert > Xrefs', 'Dialog', async () => {
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Xrefs$/i);
        const rows = page.getByTestId('xref-manager-row');
        await rows.first().waitFor({ timeout: 5000 });
        const n = await rows.count();
        const text = await rows.first().innerText();
        assert(n === 1 && /2 insertions/.test(text) && /Loaded/.test(text), `One row "x · Loaded · 2 insertions" expected, got ${n}: "${text.slice(0, 160)}"`);
        assert(await page.getByTestId('xref-reload-all-btn').isVisible(), 'The Xref Manager must offer Reload All…');
        await page.keyboard.press('Escape');
        return `One row: ${text.replace(/\s+/g, ' ').slice(0, 80)}`;
      });

      await recordStep('Save as DXF and Open keep x|A frozen', 'Layers > x|A ❄ > Ctrl+Shift+S > DXF > Save; Open', 'Round Trip', async () => {
        await openPanel();
        await expandGroup();
        await row('x|A').getByTestId('xref-layer-freeze').click();
        await waitRaf(page);
        const from = downloads.length;
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('Vaert');
        await page.getByTestId('save-as-fmt-dxf').click();
        await page.getByTestId('save-as-confirm-btn').click();
        const t0 = Date.now();
        while (downloads.length <= from && Date.now() - t0 < 15000) {
          const second = page.getByTestId('confirm-dialog-secondary');
          if (await second.isVisible().catch(() => false)) await second.click().catch(() => {});
          await page.waitForTimeout(100);
        }
        assert(downloads.length > from, 'Save as DXF must download a file');
        const file = path.join(tmp, 'out', downloads[from].suggestedFilename());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await downloads[from].saveAs(file);
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        if (/Did the download finish\?/.test(await page.getByTestId('confirm-dialog').innerText({ timeout: 300 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
        await openFile(file);
        const xs = await xrefs();
        assert(xs.length === 2 && xs.every((x) => x.name === 'x'), `Reopened: two insertions of x expected, got ${xs.map((x) => x.name)}`);
        assert(JSON.stringify(await frozenA()) === '[true,true]', `x|A must stay frozen after DXF, got ${await frozenA()}`);
        assert(xs.every((x) => x.layers?.find((l) => l.name === 'A')?.frozen === false),
          `Reopened: Xref base layer A must stay thawed (got ${JSON.stringify(xs.map((x) => x.layers?.find((l) => l.name === 'A')?.frozen))})`);
        const doc = await getActiveDoc(page);
        assert(doc.layers.find((l) => l.name === 'A')?.frozen !== true, "The host's A must stay thawed after DXF");
        await zoomAll();
        const xA = await inkAt(10);
        const hostA = await inkAt(-40);
        assert(xA.green === 0 && hostA.red > 3, `Reopened: x|A hidden, host A drawn (got ${JSON.stringify({ xA, hostA })})`);
        // Thawing x|A after DXF reopen must clear the override and show the Xref's own green A again (xref-lag-rundtur-01).
        await openPanel();
        await expandGroup();
        await row('x|A').getByTestId('xref-layer-freeze').click();
        await waitRaf(page);
        const afterThaw = await xrefs();
        assert(afterThaw.every((x) => !x.layerOverrides?.A), `Thawing x|A after DXF must clear its override (got ${JSON.stringify(afterThaw.map((x) => x.layerOverrides))})`);
        const xAThawed = await inkAt(10);
        assert(xAThawed.green > 3, `Thawed x|A must draw green again after DXF reopen (got ${JSON.stringify(xAThawed)})`);
        return `${path.basename(file)} reopened: x|A frozen in both insertions, base layer untouched, thaw restores green`;
      });

      // xref-lag-i-laglisten-02: in a large drawing (> 128 objects) Zoom Extents uses a fast index; a layer frozen in
      // the Layers panel inside an Xref must leave it, and showing the layer again must bring it back.
      await recordStep('Zoom Extents follows an Xref layer frozen and thawed in the Layers panel (large drawing)', 'Open > Attach Xref > ZE; Layers > far|A ❄ > ZE; ❄ > ZE', 'Extents', async () => {
        const bigHost = path.join(tmp, 'bighost.dxf');
        const farFile = path.join(tmp, 'far.dxf');
        fs.writeFileSync(bigHost, dxf([], Array.from({ length: 150 }, (_, i) => ['0', 'LINE', '8', '0', '10', String((i % 50) * 2), '20', String(Math.floor(i / 50) * 2), '11', String((i % 50) * 2 + 1), '21', String(Math.floor(i / 50) * 2)])));
        fs.writeFileSync(farFile, dxf([layer('A', 3), layer('Wall', 2)], [line('A', 9000), line('Wall', 5)]));
        await openFile(bigHost);
        await page.keyboard.press('Escape');
        await clickRibbonTab(page, 'Insert');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), clickRibbonTool(page, /^Attach Xref$/i)]);
        await chooser.setFiles(farFile);
        await waitCmd('XATTACH');
        await page.keyboard.press('Enter');
        await waitNoCmd();
        const zoomAfterZe = async () => {
          await page.keyboard.press('Escape');
          await submitCli(page, 'ZE');
          await waitRaf(page);
          await waitRaf(page);
          return (await state()).camera.zoom;
        };
        const z0 = await zoomAfterZe();
        await openPanel();
        const far = page.getByTestId('xref-layer-group-far');
        await far.getByTestId('xref-layer-group-toggle').click();
        const freeze = far.locator('[data-testid="xref-layer-row"][data-layer="far|A"] [data-testid="xref-layer-freeze"]');
        await freeze.click();
        await waitRaf(page);
        const z1 = await zoomAfterZe();
        assert(z1 > z0 * 20, `Zoom Extents must leave out the frozen far|A (zoom ${z0} → ${z1})`);
        await freeze.click();
        await waitRaf(page);
        const z2 = await zoomAfterZe();
        assert(Math.abs(z2 - z0) / z0 < 0.05, `Zoom Extents must count far|A again once it is thawed (zoom ${z0} → ${z2})`);
        return `ZE zoom ${z0.toFixed(4)} → frozen ${z1.toFixed(3)} → thawed ${z2.toFixed(4)}`;
      });

      await recordStep('5 Xrefs with 200 layers each: the filter stays fast', 'New > Attach Xref ×5 > Layers > filter "L19"', 'Many Xref layers', async () => {
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        const big = [];
        for (let k = 1; k <= 5; k++) {
          const names = Array.from({ length: 200 }, (_, i) => `L${String(i).padStart(3, '0')}`);
          const file = path.join(tmp, `big${k}.dxf`);
          fs.writeFileSync(file, dxf(names.map((n, i) => layer(n, (i % 7) + 1)), names.map((n, i) => line(n, i))));
          big.push(file);
        }
        for (const [k, file] of big.entries()) {
          await page.keyboard.press('Escape');
          await clickRibbonTab(page, 'Insert');
          const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), clickRibbonTool(page, /^Attach Xref$/i)]);
          await chooser.setFiles(file);
          await waitCmd('XATTACH');
          await submitCli(page, `0,${k * 200}`);
          await waitNoCmd();
        }
        await page.keyboard.press('Escape');
        await openPanel();
        const groups = page.locator('[data-testid="xref-layer-groups"] .xref-layer-group');
        assert(await groups.count() === 5, `5 Xref groups expected, got ${await groups.count()}`);
        const filter = panel().locator('input.layer-filter');
        const t0 = Date.now();
        await filter.fill('L19');
        // L190..L199 in each of the 5 Xrefs: 50 rows.
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="xref-layer-row"]').length === 50, null, { timeout: 5000 });
        const ms = Date.now() - t0;
        const t1 = Date.now();
        await filter.fill('');
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="xref-layer-row"]').length === 0, null, { timeout: 5000 });
        const clearMs = Date.now() - t1;
        assert(ms < 1500 && clearMs < 1500, `Filtering 1000 Xref layers must stay fast, took ${ms} ms (clear ${clearMs} ms)`);
        return `5 × 200 Xref layers: filter "L19" → 50 rows in ${ms} ms, clear in ${clearMs} ms`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
