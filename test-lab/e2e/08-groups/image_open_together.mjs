import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// billednavn-dxf-01: a DXF and its picture file chosen together in File > Open opened with a placeholder ("its
// picture file was not opened with the drawing"), and the picture was placed loose in the drawing open before.
// Now File > Open, a drop and the desktop app's own open plan the files alike: drawings first, in whichever order
// they were chosen, and each drawing shows the pictures it links to (by file name only, any case, æøå and 图) in its
// own tab. A picture no drawing uses opens as before. A missing picture is named, with the way to show it later;
// two different files of one name are never guessed. Only synthetic DXF and PNG files made here, and the public
// DWG sample of the corpus; the desktop app is the same IPC stub as Suite 09.

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DWG = path.join(here, '..', '..', 'corpus', 'public', 'dwg', 'r2018-ac1032-sample.dwg');

/** A w x h px grey PNG; `shade` makes two pictures of one size differ. */
function png(w = 40, h = 20, shade = 60) {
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
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = (shade + x * 4) & 0xff;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** An R2007 (UTF-8) DXF: a circle and one IMAGE per picture path, each 40 x 20 px (1 unit a pixel) at x = 100 * n. */
function dxfWithPictures(paths) {
  const rows = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1021'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'],
    [0, 'CIRCLE'], [5, '2A'], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbCircle'], [10, -30], [20, 10], [30, 0], [40, 5],
    ...paths.flatMap((_, n) => [
      [0, 'IMAGE'], [5, `A${n}1`], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbRasterImage'], [90, 0],
      [10, 100 * n], [20, 0], [30, 0], [11, 1], [21, 0], [31, 0], [12, 0], [22, 1], [32, 0], [13, 40], [23, 20],
      [340, `B${n}2`], [70, 3], [280, 0], [281, 50], [282, 50], [283, 0],
    ]),
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'OBJECTS'],
    ...paths.flatMap((p, n) => [
      [0, 'IMAGEDEF'], [5, `B${n}2`], [100, 'AcDbRasterImageDef'], [90, 0], [1, p], [10, 40], [20, 20], [11, 1], [21, 1], [280, 1], [281, 0],
    ]),
    [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return rows.map(([code, value]) => `${String(code).padStart(3)}\n${value}`).join('\n') + '\n';
}

export default {
  id: 'image_open_together',
  title: 'A drawing and its picture files chosen together (Open, drop, desktop) show the pictures in the drawing; a missing one is named with the way on',
  commands: ['OPEN', 'IMAGEATTACH'],
  async run(ctx) {
    const { assert, recordStep, getActiveDoc, clickRibbonTab } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-image-open-'));
    const write = (rel, data) => {
      const file = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      return file;
    };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
    let desktop = null;
    try {
      const skipSetup = async (p) => {
        const setup = p.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
      };
      await skipSetup(page);
      const summary = (p = page) => p.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const logs = async (p = page) => (await summary(p)).lastLogs.join('\n');
      const pictures = (doc) => doc.entities.filter((e) => e.type === 'image');
      const shown = (doc) => pictures(doc).filter((e) => /^data:image\//.test(e.dataUrl));
      const waitFor = async (test, ms = 15000, p = page) => {
        const t0 = Date.now();
        let doc = await getActiveDoc(p);
        while (!(await test(doc)) && Date.now() - t0 < ms) { await p.waitForTimeout(150); doc = await getActiveDoc(p); }
        return doc;
      };
      const openWithDialog = async (files) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.getByTestId('ribbon-open').click()]);
        assert(chooser.isMultiple(), 'File > Open must take several files at once');
        const accept = await page.getByTestId('file-open-input').getAttribute('accept');
        assert(/\.png/.test(accept) && /\.jpe?g/.test(accept) && /\.dxf/.test(accept), `File > Open must list drawings and picture files, got "${accept}"`);
        await chooser.setFiles(files);
      };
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
      /** Every tab's drawing, by clicking each tab, then back to the one that was active. */
      const allTabs = async () => {
        const tabs = page.locator('.doc-tab');
        const n = await tabs.count();
        const active = await page.locator('.doc-tab.active').getAttribute('title');
        const out = [];
        for (let i = 0; i < n; i++) {
          await tabs.nth(i).click();
          await page.waitForTimeout(150);
          out.push(await getActiveDoc(page));
        }
        for (let i = 0; i < n; i++) if (await tabs.nth(i).getAttribute('title') === active) await tabs.nth(i).click();
        await page.waitForTimeout(150);
        return out;
      };

      await recordStep('File > Open: a DXF and its picture chosen together, the picture first, give one tab with the picture in place',
        'Ribbon > Open > choose GÅRD.png and Plan æøå 图.dxf', 'One tab; no placeholder; nothing placed in the drawing open before', async () => {
          await page.getByTestId('ribbon-new').click();
          const before = await summary();
          const blank = await getActiveDoc(page);
          const dxf = write('open/Plan æøå 图.dxf', dxfWithPictures(['billeder\\gård.PNG']));
          const pic = write('open/GÅRD.png', png());
          await openWithDialog([pic, dxf]);
          const doc = await waitFor((d) => d.id !== blank.id && pictures(d).length === 1 && shown(d).length === 1);
          const img = pictures(doc)[0];
          assert(img && /^data:image\/png/.test(img.dataUrl), `The picture must show in the drawing, got ${JSON.stringify(img && { ...img, dataUrl: img.dataUrl.slice(0, 20) })}`);
          assert(img.file === 'billeder/gård.PNG' && Math.abs(img.position.x) < 1e-9 && Math.abs(img.position.y) < 1e-9 &&
            Math.abs(img.width - 40) < 1e-9 && Math.abs(img.height - 20) < 1e-9, `The picture must keep its link, place and size, got ${JSON.stringify({ file: img.file, p: img.position, w: img.width, h: img.height })}`);
          await page.waitForTimeout(800);
          const after = await summary();
          assert(after.tabCount === before.tabCount + 1, `One new tab, got ${before.tabCount} -> ${after.tabCount}`);
          assert(!/shown as a placeholder/.test(after.lastLogs.join('\n')), 'No placeholder note when the picture came along');
          const tabs = await allTabs();
          const placed = tabs.reduce((n, d) => n + pictures(d).length, 0);
          assert(placed === 1, `The picture must not also be placed loose in another tab, got ${placed} pictures in ${tabs.length} tabs`);
          return `${doc.name}: ${doc.entities.map((e) => e.type).join(', ')}; picture ${img.file} shown at 0,0, 40 x 20; ${after.tabCount} tabs`;
        });

      await recordStep('File > Open: two drawings and three pictures at once; each picture goes to the drawings that use it; the missing one is named, and IMAGEATTACH shows it',
        'Ribbon > Open > choose 平面图.png, A.dxf, gård.png, B.dxf, other.png; then Insert > Image > stamp.png',
        'A shows 2 pictures, B shows 1 and names stamp.png; other.png is not linked; Image fills the placeholder', async () => {
          const a = write('two/A.dxf', dxfWithPictures(['gård.png', '平面图.png']));
          const b = write('two/B.dxf', dxfWithPictures(['GÅRD.PNG', 'stamp.png']));
          const files = [write('two/平面图.png', png(40, 20, 90)), a, write('two/gård.png', png()), b, write('two/other.png', png(30, 30))];
          const before = await summary();
          await openWithDialog(files);
          let doc = await waitFor((d) => d.name === 'B' && pictures(d).length === 2);
          await page.waitForTimeout(1200);
          const after = await summary();
          assert(after.tabCount === before.tabCount + 2, `Two new tabs, got ${before.tabCount} -> ${after.tabCount}`);
          const tabs = await allTabs();
          const A = tabs.find((d) => d.name === 'A');
          const B = tabs.find((d) => d.name === 'B');
          assert(A && shown(A).length === 2, `A must show both its pictures, got ${A && shown(A).map((e) => e.file)}`);
          assert(B && shown(B).length === 1 && shown(B)[0].file === 'GÅRD.PNG' && shown(B)[0].position.x === 0,
            `B must show GÅRD.PNG in its own IMAGE, got ${B && JSON.stringify(shown(B).map((e) => [e.file, e.position.x]))}`);
          const stamp = pictures(B).find((e) => e.file === 'stamp.png');
          assert(stamp && stamp.dataUrl === '' && stamp.position.x === 100, 'B keeps stamp.png as its placeholder');
          // The same gård.png in both drawings, and 平面图.png only in A.
          assert(shown(A).find((e) => e.file === '平面图.png')?.dataUrl !== shown(B)[0].dataUrl, 'Each IMAGE shows the picture of its own name');
          const other = tabs.flatMap((d) => pictures(d)).filter((e) => !e.file);
          assert(other.length === 1, `other.png, which no drawing uses, opens as on its own: placed once, got ${other.length}`);
          const text = await logs();
          assert(/The image stamp\.png is shown as a placeholder: its picture file was not opened with the drawing\. To show it, drop the picture file onto the drawing, or choose it with Insert › Image \(IMAGEATTACH\)\./.test(text),
            `B must name the missing picture and the way on, got "${text.slice(-500)}"`);
          assert(!/The image (gård|GÅRD|平面图)/.test(text), 'No placeholder note for a picture that came along');
          // The way on, as the note says: Insert > Image > stamp.png fills the placeholder, no second picture.
          await clickRibbonTab(page, 'Insert');
          const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="IMAGEATTACH"]').first();
          await btn.scrollIntoViewIfNeeded();
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), btn.click()]);
          await chooser.setFiles(write('later/stamp.png', png(40, 20, 150)));
          doc = await waitFor((d) => d.name === 'B' && shown(d).length === 2, 8000);
          assert(shown(doc).length === 2 && pictures(doc).length === 2, `Image must fill the stamp.png placeholder, got ${pictures(doc).map((e) => [e.file, e.dataUrl.slice(0, 15)])}`);
          const notice = await page.getByTestId('file-notice').innerText({ timeout: 3000 }).catch(() => '');
          assert(/Picture file stamp\.png found: the image is shown\./.test(notice), `Image must say the picture is shown, got "${notice.slice(0, 200)}"`);
          await clickRibbonTab(page, 'Home');
          return `A: ${shown(A).map((e) => e.file).join(', ')}; B: ${shown(B)[0].file} + placeholder stamp.png, then filled by Image; other.png placed once`;
        });

      await recordStep('Drop a DWG and its picture, the picture first: the picture shows in the DWG\'s IMAGE (name in another case)',
        'drag image.jpg and the public r2018 DWG sample onto Desk2D', 'Same rule as DXF', async () => {
          const dwg = write('dwg/r2018 sample.dwg', fs.readFileSync(PUBLIC_DWG));
          const pic = write('dwg/image.jpg', png(40, 20, 30));
          await drop([pic, dwg]);
          const doc = await waitFor((d) => /r2018/.test(d.name) && pictures(d).length >= 1 && shown(d).length >= 1, 25000);
          const img = pictures(doc)[0];
          assert(/r2018/.test(doc.name) && img && img.file === 'image.JPG' && /^data:image\//.test(img.dataUrl),
            `The DWG's IMAGE must show image.jpg, got ${JSON.stringify(img && { file: img.file, d: img.dataUrl.slice(0, 20) })} in "${doc.name}"`);
          assert(!/The image image\.JPG is shown as a placeholder/.test(await logs()), 'No placeholder note for the DWG');
          return `${doc.name}: IMAGE ${img.file} shown`;
        });

      await recordStep('Drop two drawings of one name from two folders, each with its own logo.png: neither logo is guessed, and the note says why',
        'drag left/plan.dxf, left/logo.png, right/plan.dxf, right/logo.png onto Desk2D', 'Never the wrong picture', async () => {
          const files = [
            write('left/plan.dxf', dxfWithPictures(['logo.png'])), write('left/logo.png', png(40, 20, 10)),
            write('right/plan.dxf', dxfWithPictures(['logo.png', 'x.png'])), write('right/logo.png', png(41, 20, 200)),
          ];
          const before = await summary();
          await drop(files);
          let text = '';
          const t0 = Date.now();
          while (Date.now() - t0 < 15000) {
            text = await logs();
            if (/Two different picture files named logo\.png were chosen/.test(text)) break;
            await page.waitForTimeout(150);
          }
          assert(/Two different picture files named logo\.png were chosen, so neither is shown: it is not clear which one the drawing uses\. Drop the right one onto the drawing\./.test(text),
            `The drop must say that logo.png is not guessed, got "${text.slice(-400)}"`);
          await page.waitForTimeout(600);
          const after = await summary();
          assert(after.tabCount === before.tabCount + 2, `Both drawings open, got ${before.tabCount} -> ${after.tabCount}`);
          const doc = await getActiveDoc(page);
          assert(pictures(doc).length === 2 && shown(doc).length === 0, `No logo is guessed and none placed loose, got ${JSON.stringify(pictures(doc).map((e) => [e.file, e.dataUrl.slice(0, 12)]))}`);
          return `2 tabs, both logo.png placeholders kept; "${text.split('\n').find((l) => /Two different/.test(l))}"`;
        });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);

      await recordStep('Desktop app: the DXF and its picture given together (several files on the app) show the picture in one tab',
        'Explorer: select Plan.dxf and Gård.png, open with Desk2D (pending-open queue)', 'Same as File > Open', async () => {
          desktop = await context.newPage();
          const dxfBytes = [...Buffer.from(dxfWithPictures(['Gård.png']), 'utf8')];
          const pngBytes = [...png()];
          await desktop.addInitScript(({ dxfBytes, pngBytes }) => {
            window.__DESK2D_PENDING_QUEUE__ = [];
            window.__TAURI_INTERNALS__ = {
              invoke: async (cmd) => {
                if (cmd === 'take_pending_open_files') {
                  const q = window.__DESK2D_PENDING_QUEUE__.slice();
                  window.__DESK2D_PENDING_QUEUE__.length = 0;
                  return q;
                }
                if (cmd === 'get_file_association_status') return { supported: false, platform: 'windows', items: [] };
                return null;
              },
            };
            window.__QUEUE_TOGETHER__ = () => {
              // The picture first, as Explorer may give them.
              window.__DESK2D_PENDING_QUEUE__.push({ name: 'GÅRD.PNG', bytes: pngBytes, origin_id: 'p1' }, { name: 'Plan.dxf', bytes: dxfBytes, origin_id: 'd1' });
              window.dispatchEvent(new Event('desk2d:pending-open-files'));
            };
          }, { dxfBytes, pngBytes });
          await desktop.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
          await desktop.waitForFunction(() => !!window.__DESK2D_TEST__, null, { timeout: 25000 });
          await skipSetup(desktop);
          const before = await summary(desktop);
          await desktop.evaluate(() => window.__QUEUE_TOGETHER__());
          const doc = await waitFor((d) => d.name === 'Plan' && shown(d).length === 1, 15000, desktop);
          await desktop.waitForTimeout(800);
          const after = await summary(desktop);
          assert(doc.name === 'Plan' && shown(doc).length === 1 && pictures(doc).length === 1 && pictures(doc)[0].file === 'Gård.png',
            `The desktop open must show Gård.png in Plan, got "${doc.name}" ${JSON.stringify(pictures(doc).map((e) => [e.file, e.dataUrl.slice(0, 12)]))}`);
          assert(after.tabCount === before.tabCount + 1 || (before.tabCount === 1 && after.tabCount === 1),
            `One tab for the drawing, got ${before.tabCount} -> ${after.tabCount}`);
          assert(!/shown as a placeholder/.test(after.lastLogs.join('\n')), 'No placeholder note');
          return `Plan: Gård.png shown; tabs ${before.tabCount} -> ${after.tabCount}`;
        });
    } finally {
      await desktop?.close().catch(() => {});
      await context.close().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
