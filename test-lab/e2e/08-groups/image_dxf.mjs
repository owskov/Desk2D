import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// billede-i-dxf-01: an attached picture was saved in DXF and DWG as a frame polyline among the user's own lines, and
// only the history said so. A laser would cut it. Now Export DXF keeps the picture as a real IMAGE linked to its file
// and asks first, saying the file must go with the DXF (eTransmit puts both in one ZIP). Save As DWG leaves the picture
// out with the same question. Opened again without its picture file, the drawing shows a placeholder that names the
// file; dropping the file shows the picture. Only a synthetic PNG made here; downloads go to a temporary folder.

/** A 40 x 20 px PNG: a grey gradient. */
function scanPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const w = 40, h = 20;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = 60 + x * 4;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export default {
  id: 'image_dxf',
  title: 'A picture is a real IMAGE link in DXF, never a frame; DWG leaves it out; both ask first; a missing picture file is a placeholder',
  commands: ['IMAGEATTACH', 'CIRCLE', 'DXFOUT', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, waitRaf, worldToPagePoint, clickRibbonTab } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-image-'));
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
      const png = path.join(tmp, 'scan.png');
      fs.writeFileSync(png, scanPng());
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
      const dxfPairs = (text) => {
        const l = text.split(/\r?\n/).map((s) => s.trim());
        const pairs = [];
        for (let i = 0; i + 1 < l.length; i += 2) pairs.push([l[i], l[i + 1]]);
        return pairs;
      };
      const section = (pairs, name) => {
        const start = pairs.findIndex(([c, v], i) => c === '2' && v === name && pairs[i - 1]?.[1] === 'SECTION');
        const end = pairs.findIndex(([c, v], i) => i > start && c === '0' && v === 'ENDSEC');
        return start < 0 ? [] : pairs.slice(start + 1, end);
      };
      const records = (pairs) => pairs.filter(([c]) => c === '0').map(([, v]) => v);
      const waitDoc = async (test, ms = 15000) => {
        const t0 = Date.now();
        let doc = await getActiveDoc(page);
        while (!test(doc) && Date.now() - t0 < ms) { await page.waitForTimeout(150); doc = await getActiveDoc(page); }
        return doc;
      };
      const pictures = (doc) => doc.entities.filter((e) => e.type === 'image');
      const drop = async (files) => {
        await page.evaluate(() => {
          const input = document.createElement('input');
          input.type = 'file';
          input.multiple = true;
          input.id = 'drop-source';
          input.hidden = true;
          document.body.append(input);
        });
        await page.locator('#drop-source').setInputFiles(files);
        await page.evaluate(() => {
          const source = document.querySelector('#drop-source');
          const dataTransfer = new DataTransfer();
          for (const f of source.files) dataTransfer.items.add(f);
          source.remove();
          document.querySelector('.cad-app').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
        });
      };

      let img = null;
      await recordStep('Attach a picture and draw next to it', 'Insert > Image > scan.png; Home > Circle (2 clicks)',
        'Canvas-first picture, then the user\'s own circle', async () => {
          await page.getByTestId('ribbon-new').click();
          await clickRibbonTab(page, 'Insert');
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tool('IMAGEATTACH')]);
          await chooser.setFiles(png);
          // billede-placering-01: the picture hangs on the cursor; click its corner, then its width.
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, 'IMAGEATTACH', { timeout: 10000 });
          const cam = (await getActiveDoc(page)).camera;
          await clickWorld(cam.x, cam.y);
          await clickWorld(cam.x + 120, cam.y);
          const doc0 = await waitDoc((d) => pictures(d).length === 1);
          assert(Math.abs(pictures(doc0)[0].width - 120) < 1e-6, `The second click sets the width 120, got ${pictures(doc0)[0].width}`);
          img = pictures(doc0)[0];
          assert(img && /^data:image\/png/.test(img.dataUrl), 'Image must place the picture');
          await clickRibbonTab(page, 'Home');
          await page.getByTestId('cli-input').click();
          await tool('CIRCLE');
          // Left of the picture, away from it.
          await clickWorld(img.position.x - 30, img.position.y + 10);
          await clickWorld(img.position.x - 20, img.position.y + 10);
          await esc();
          const doc = await getActiveDoc(page);
          assert(doc.entities.filter((e) => e.type === 'circle').length === 1, 'Two clicks with Circle must draw one circle');
          return `Picture scan.png ${img.width} x ${img.height} and 1 circle`;
        });

      let dxfFile = '';
      await recordStep('Export DXF asks first: the picture is a link, its file must go with the DXF', 'Output > Export DXF > Cancel; Output > Export DXF > Save DXF anyway',
        'Same question as the other DXF losses; the file holds the circle and a real IMAGE, never a frame', async () => {
          await clickRibbonTab(page, 'Output');
          const from = downloads.length;
          await tool('DXFOUT');
          const text = await asked(6000);
          assert(/The image scan\.png is saved as a link to its picture file, not inside the DXF file\./.test(text) &&
            /eTransmit \(ETRANSMIT\) puts both in one ZIP/.test(text), `Export DXF must say the picture file must go with it, got "${text.slice(0, 400)}"`);
          await page.getByTestId('confirm-dialog-cancel').click();
          await page.waitForTimeout(800);
          assert(downloads.length === from, 'Cancel must save nothing');
          await tool('DXFOUT');
          assert(/scan\.png/.test(await asked(6000)), 'Export DXF must ask again');
          assert(await page.getByTestId('confirm-dialog-confirm').innerText() === 'Package with eTransmit', 'Missing package action');
          await page.getByRole('button', { name: 'Save DXF anyway' }).click();
          dxfFile = await takeDownload(from);
          const pairs = dxfPairs(fs.readFileSync(dxfFile, 'latin1'));
          const types = records(section(pairs, 'ENTITIES')).filter((t) => t !== 'VIEWPORT');
          assert(JSON.stringify([...types].sort()) === JSON.stringify(['CIRCLE', 'IMAGE']), `The DXF must hold the circle and one IMAGE, got ${JSON.stringify(types)}`);
          const objects = section(pairs, 'OBJECTS');
          const defAt = objects.findIndex(([c, v]) => c === '0' && v === 'IMAGEDEF');
          const defFile = objects.slice(defAt).find(([c]) => c === '1')?.[1];
          assert(defAt >= 0 && defFile === 'scan.png', `The IMAGEDEF must link to scan.png next to the DXF (no folder), got ${defFile}`);
          assert(records(section(pairs, 'CLASSES')).length >= 3, 'The DXF must declare the IMAGE classes');
          return `Asked: "${text.split('\n').find((l) => /scan\.png/.test(l))?.slice(0, 200)}"; Cancel saved nothing; ${path.basename(dxfFile)} entities: ${types.join(', ')}; IMAGEDEF ${defFile}`;
        });

      await recordStep('Save As DWG asks the same question: the picture is left out', 'Ctrl+Shift+S > DWG > Save > Save as DWG',
        'DWG loss question names the picture and the way to keep it', async () => {
          await esc();
          const from = downloads.length;
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('Billede');
          await page.getByTestId('save-as-fmt-dwg').click();
          await page.getByTestId('save-as-confirm-btn').click();
          const text = await asked(6000);
          assert(/Save as DWG\?/.test(text) && /The image scan\.png is left out of the DWG file\./.test(text) &&
            /Save as DXF or use eTransmit \(ETRANSMIT\)/.test(text), `Save As DWG must name the picture, got "${text.slice(0, 400)}"`);
          await page.getByTestId('confirm-dialog-secondary').click();
          const file = await takeDownload(from);
          assert(fs.readFileSync(file).subarray(0, 6).toString('latin1') === 'AC1015', `Expected an AC1015 DWG, got ${path.basename(file)}`);
          return `Asked: "${text.split('\n').find((l) => /scan\.png/.test(l))?.slice(0, 200)}"; ${path.basename(file)} saved`;
        });

      await recordStep('Open the DXF without its picture file: a placeholder that names the file; drop the file and the picture shows',
        'Ribbon > Open > the DXF; drag scan.png onto the drawing', 'Clear outcome; nothing to cut', async () => {
          const drawn = (await getActiveDoc(page)).id;
          const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles(dxfFile);
          let doc = await waitDoc((d) => d.id !== drawn && pictures(d).length === 1 && d.entities.some((e) => e.type === 'circle'));
          const ph = pictures(doc)[0];
          assert(ph && ph.dataUrl === '' && ph.file === 'scan.png', `The picture must open as a placeholder linked to scan.png, got ${JSON.stringify(ph && { ...ph, dataUrl: ph.dataUrl.slice(0, 20) })}`);
          assert(Math.abs(ph.width - img.width) < 1e-6 && Math.abs(ph.height - img.height) < 1e-6 &&
            Math.abs(ph.position.x - img.position.x) < 1e-6 && Math.abs(ph.position.y - img.position.y) < 1e-6, 'The placeholder must keep the picture\'s place and size');
          assert(JSON.stringify(doc.entities.map((e) => e.type).sort()) === JSON.stringify(['circle', 'image']), `No frame lines, got ${JSON.stringify(doc.entities.map((e) => e.type))}`);
          const logs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
          assert(/The image scan\.png is shown as a placeholder/.test(logs), `Opening must say the picture file is missing, got "${logs.slice(-400)}"`);
          await drop([png]);
          doc = await waitDoc((d) => pictures(d).some((e) => /^data:image\/png/.test(e.dataUrl)), 8000);
          assert(pictures(doc).length === 1 && /^data:image\/png/.test(pictures(doc)[0].dataUrl), 'Dropping scan.png must show the picture in the placeholder, not add a second one');
          const notice = await page.getByTestId('file-notice').innerText({ timeout: 3000 }).catch(() => '');
          assert(/Picture file scan\.png found: the image is shown\./.test(notice), `Dropping must say the picture is shown, got "${notice.slice(0, 200)}"`);
          return `Placeholder ${ph.width} x ${ph.height}; after drop: "${notice.slice(0, 120)}"`;
        });

      await recordStep('Drop a DXF and its picture file together: the picture shows at once, placed once; dropped again, the open tab stays as it is',
        'drag Kopi.dxf and scan.png onto Desk2D, twice', 'No placeholder, no second picture', async () => {
          const kopi = path.join(tmp, 'kopi', 'Kopi.dxf');
          fs.mkdirSync(path.dirname(kopi), { recursive: true });
          fs.copyFileSync(dxfFile, kopi);
          const placeholderNotes = async () => (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n')))
            .split('shown as a placeholder').length;
          const notesBefore = await placeholderNotes();
          await drop([kopi, png]);
          let doc = await waitDoc((d) => /Kopi/.test(d.name) && pictures(d).length >= 1);
          assert(/Kopi/.test(doc.name), `Kopi.dxf must open in its own tab, got "${doc.name}"`);
          await page.waitForTimeout(800);
          doc = await getActiveDoc(page);
          assert(pictures(doc).length === 1 && /^data:image\/png/.test(pictures(doc)[0].dataUrl) && pictures(doc)[0].file === 'scan.png',
            `The dropped picture must show in the drawing's IMAGE, once, got ${JSON.stringify(doc.entities.map((e) => e.type))}`);
          assert(await placeholderNotes() === notesBefore, 'No placeholder note when the picture came along');
          let logs = '';
          await drop([kopi, png]);
          const t0 = Date.now();
          while (Date.now() - t0 < 6000) {
            logs = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs.join('\n'));
            if (/Already open: "Kopi\.dxf"/.test(logs)) break;
            await page.waitForTimeout(150);
          }
          assert(/Already open: "Kopi\.dxf"/.test(logs), `The second drop must switch to the open tab, got "${logs.slice(-300)}"`);
          await page.waitForTimeout(800);
          const after = await getActiveDoc(page);
          assert(/Kopi/.test(after.name) && pictures(after).length === 1, `The picture must not be placed a second time, got ${JSON.stringify(after.entities.map((e) => e.type))}`);
          return `${after.name}: ${after.entities.map((e) => e.type).join(', ')}, the picture shown; the second drop switched to it`;
        });

      await recordStep('Save a DXF with a linked image', 'Save > Package with eTransmit', 'Open the existing package dialog', async () => {
        await page.getByTestId('ribbon-save').click();
        const text = await asked(6000);
        assert(/Save DXF anyway/.test(text) && /scan\.png/.test(text), 'Save must explain the link and offer a DXF copy');
        await page.getByRole('button', { name: 'Package with eTransmit' }).click();
        await page.getByTestId('package-run').waitFor();
        return 'Linked image warning leads directly to eTransmit';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
