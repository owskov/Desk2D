import fs from 'node:fs';
import { createHash } from 'node:crypto';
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

/** A realistic patterned RGB PNG (w x h) so async decode and real canvas pixel sampling are both exercised. */
function pngRgb(w = 640, h = 480, r = 230, g = 35, b = 35) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const jitter = ((x * 7 + y * 13) & 7) - 3;
      raw[row + 1 + x * 3] = Math.max(0, Math.min(255, r + jitter));
      raw[row + 2 + x * 3] = Math.max(0, Math.min(255, g + jitter));
      raw[row + 3 + x * 3] = Math.max(0, Math.min(255, b + jitter));
    }
  }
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

// Read the six stored entries produced by eTransmit. Follow the central directory
// to each local record so that text in a different member cannot stand in for a file.
function readPicturePackage(zip, assert) {
  const end = zip.length - 22;
  assert(end >= 0 && zip.readUInt32LE(end) === 0x06054b50 && zip.readUInt16LE(end + 20) === 0,
    'Expected the eTransmit ZIP end record');
  const count = zip.readUInt16LE(end + 10);
  assert(count === 6 && zip.readUInt16LE(end + 8) === count && zip.readUInt32LE(end + 4) === 0,
    'eTransmit ZIP with 2 images must have 6 entries, got ' + count);
  const directory = zip.readUInt32LE(end + 16);
  assert(directory + zip.readUInt32LE(end + 12) === end, 'Invalid ZIP directory extent');
  const files = new Map(), names = new Set(), ranges = [];
  let pos = directory;
  for (let i = 0; i < count; i++) {
    assert(pos + 46 <= end && zip.readUInt32LE(pos) === 0x02014b50, 'Missing ZIP directory entry');
    const flags = zip.readUInt16LE(pos + 8);
    const size = zip.readUInt32LE(pos + 24);
    const length = zip.readUInt16LE(pos + 28);
    const attributes = zip.readUInt32LE(pos + 38);
    const fileType = attributes >>> 28;
    const local = zip.readUInt32LE(pos + 42);
    assert(!(attributes & 0x18) && (fileType === 0 || fileType === 8), 'Expected a regular ZIP file entry');
    assert((flags === 0 || flags === 0x800) && zip.readUInt16LE(pos + 10) === 0 &&
      zip.readUInt32LE(pos + 20) === size && zip.readUInt16LE(pos + 30) === 0 &&
      zip.readUInt16LE(pos + 34) === 0, 'Expected a stored eTransmit member');
    assert(pos + 46 + length <= end && local + 30 + length + size <= directory,
      'ZIP member outside archive bounds');
    const rawName = zip.subarray(pos + 46, pos + 46 + length);
    const name = rawName.toString('utf8');
    const key = name.normalize('NFC').toLowerCase();
    assert(Buffer.from(name).equals(rawName) && (flags === 0x800 || /^[\x00-\x7f]+$/.test(name)) &&
      !/[\\\0]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..') &&
      !names.has(key), 'Invalid or ambiguous ZIP path: ' + name);
    names.add(key);
    // Flags through filename length include method, CRC and both sizes.
    assert(zip.readUInt32LE(local) === 0x04034b50 && zip.readUInt16LE(local + 28) === 0 &&
      zip.subarray(local + 6, local + 28).equals(zip.subarray(pos + 8, pos + 30)) &&
      zip.subarray(local + 30, local + 30 + length).equals(rawName), 'ZIP headers disagree for ' + name);
    const start = local + 30 + length;
    const bytes = zip.subarray(start, start + size);
    assert(zlib.crc32(bytes) === zip.readUInt32LE(pos + 16), 'ZIP CRC mismatch for ' + name);
    files.set(name, bytes);
    ranges.push([local, start + size]);
    pos += 46 + length + zip.readUInt16LE(pos + 32);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  assert(pos === end && ranges.every(([offset], i) => offset === (i ? ranges[i - 1][1] : 0)) &&
    ranges.at(-1)[1] === directory, 'Unexpected gap, overlap or extra ZIP member');
  return files;
}

// The two unrotated pictures in D1 must keep their own frames in both exchange
// copies. Read the actual group pairs independently of the app's DXF importer.
function checkPictureLinks(text, prefix, expected, assert, files) {
  const lines = text.trimEnd().split(/\r?\n/);
  const frames = [], definitions = new Map();
  let section = '';
  for (let i = 0; i < lines.length; i += 2) {
    if (lines[i].trim() !== '0') continue;
    const type = lines[i + 1]?.trim();
    if (type === 'SECTION') {
      // Only the first pair names the section. HEADER can have more group 2 values.
      assert(lines[i + 2]?.trim() === '2', 'Expected a DXF section name');
      section = lines[i + 3]?.trim();
    }
    if (type === 'ENDSEC') section = '';
    if (type !== 'IMAGE' && type !== 'IMAGEDEF') continue;
    const fields = new Map();
    for (let j = i + 2; j < lines.length && lines[j].trim() !== '0'; j += 2) {
      const code = Number(lines[j]);
      if (!fields.has(code)) fields.set(code, []);
      fields.get(code).push(lines[j + 1]);
    }
    const field = (code, fallback) => {
      const values = fields.get(code);
      if (!values && fallback !== undefined) return fallback;
      assert(values?.length === 1 && values[0]?.trim(), 'Expected one DXF group ' + code + ' in ' + type);
      return values[0];
    };
    if (type === 'IMAGEDEF') {
      const handle = field(5).trim().toUpperCase();
      assert(section === 'OBJECTS' && !definitions.has(handle), 'Invalid or duplicate IMAGEDEF ' + handle);
      definitions.set(handle, field(1).replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
    }
    if (type === 'IMAGE') {
      assert(section === 'ENTITIES', 'Unexpected IMAGE outside model entities');
      // Groups 13/23 are pixels. The two pixel vectors give drawing units per pixel.
      assert(+field(21, 0) === 0 && +field(12, 0) === 0, 'Unexpected rotation or skew of an IMAGE');
      frames.push({
        handle: field(340).trim().toUpperCase(), x: +field(10), y: +field(20),
        width: +field(13) * +field(11, 1), height: +field(23) * +field(22, 1),
      });
    }
  }
  assert(frames.length === 2 && definitions.size === 2, 'Expected exactly two IMAGE and two IMAGEDEF records');
  for (const picture of expected) {
    const file = prefix + picture.file;
    const frame = frames.find(f => definitions.get(f.handle) === file);
    assert(frame, 'No IMAGE links to ' + file);
    checkPictureFrame(frame, picture, assert);
    if (files) {
      const bytes = files.get(file);
      assert(bytes, 'Missing linked picture in eTransmit ZIP: ' + file);
      assert(bytes.equals(picture.bytes), 'Changed picture bytes in eTransmit ZIP: ' + file);
    }
  }
}

function checkPictureFrame(frame, picture, assert) {
  // The writer rounds each pixel vector to nine decimal places.
  for (const key of ['x', 'y', 'width', 'height']) {
    assert(Math.abs(frame[key] - picture[key]) < 1e-6,
      picture.file + ' changed ' + key + ' from ' + picture[key] + ' to ' + frame[key]);
  }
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
      // Chromium on Linux with the C locale can silently omit non-ASCII paths
      // from a selection, even when setFiles resolves. Send those batches as
      // named bytes from disk. Never retry a cancelled or partial selection.
      const selectFiles = async (input, files, setFiles) => {
        const locale = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG;
        const byValue = process.platform === 'linux' && locale === 'C' && files.some(f => /[^\x00-\x7f]/.test(f));
        const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.dxf': 'application/dxf', '.dwg': 'image/vnd.dwg' };
        const payloads = files.map(f => ({
          name: path.basename(f),
          mimeType: types[path.extname(f).toLowerCase()] ?? 'application/octet-stream',
          buffer: fs.readFileSync(f),
        }));
        const expected = payloads.map(({ name, buffer }) => [name, buffer.length, createHash('sha256').update(buffer).digest('hex')]);
        // Keep the File objects at capture time. The app clears the input on change.
        const trace = await input.evaluateHandle(el => {
          const events = [];
          const controller = new AbortController();
          for (const type of ['input', 'change', 'cancel']) {
            el.addEventListener(type, () => events.push({ type, files: Array.from(el.files) }),
              { capture: true, signal: controller.signal });
          }
          return { events, controller };
        });
        try {
          await setFiles(byValue ? payloads : files);
          const actual = await trace.evaluate(async ({ events }) => Promise.all(events.map(async ({ type, files }) => ({
            type,
            files: await Promise.all(files.map(async file => {
              if (!(file instanceof File)) throw new Error('Expected a browser File');
              const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
              return [file.name, file.size, Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')];
            })),
          }))));
          assert(expected.length > 0 && actual.map(e => e.type).join(',') === 'input,change' &&
            actual.every(e => JSON.stringify(e.files) === JSON.stringify(expected)),
            'File selection must deliver all files in order with unchanged bytes. Expected ' +
              JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
        } finally {
          await trace.evaluate(({ controller }) => controller.abort());
          await trace.dispose();
        }
      };
      const openWithDialog = async (files) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.getByTestId('ribbon-open').click()]);
        assert(chooser.isMultiple(), 'File > Open must take several files at once');
        const accept = await page.getByTestId('file-open-input').getAttribute('accept');
        assert(/\.png/.test(accept) && /\.jpe?g/.test(accept) && /\.dxf/.test(accept), `File > Open must list drawings and picture files, got "${accept}"`);
        assert(await chooser.element().evaluate(el => el === document.querySelector('[data-testid="file-open-input"]')),
          'Open must use the drawing file input');
        await selectFiles(chooser.element(), files, selection => chooser.setFiles(selection));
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
        const source = page.locator('#drop-source');
        await selectFiles(source, files, selection => source.setInputFiles(selection));
        await page.evaluate(() => {
          const source = document.querySelector('#drop-source');
          const dataTransfer = new DataTransfer();
          for (const f of source.files) dataTransfer.items.add(f);
          source.remove();
          document.querySelector('.cad-app').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
        });
      };
      // billede-placering-01: a picture dropped on its own hangs on the cursor; Enter twice places it in the middle of
      // the view at the size offered, where it used to land.
      const placeWithEnter = async () => {
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'IMAGEATTACH', null, { timeout: 8000 });
        await ctx.submitCli(page, '');
        await ctx.submitCli(page, '');
      };
      /** Read the actual RGBA pixel on the scene canvas at the center of `img` without touching mouse or keyboard. */
      const sampleImageCenterPixel = async (img, p = page) => {
        const doc = await getActiveDoc(p);
        return p.evaluate(({ target, cam }) => {
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          if (!canvas || !cam) return null;
          const dpr = window.devicePixelRatio || 1;
          const cssW = canvas.clientWidth || (canvas.width / dpr);
          const cssH = canvas.clientHeight || (canvas.height / dpr);
          const wx = target.position.x + target.width * 0.5;
          const wy = target.position.y + target.height * 0.5;
          const sx = cssW * 0.5 + (wx - cam.x) * cam.zoom;
          const sy = cssH * 0.5 - (wy - cam.y) * cam.zoom;
          const px = Math.round(sx * dpr);
          const py = Math.round(sy * dpr);
          if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return { outOfBounds: true, px, py, w: canvas.width, h: canvas.height };
          const ctx2d = canvas.getContext('2d');
          const d = ctx2d.getImageData(px, py, 1, 1).data;
          return { r: d[0], g: d[1], b: d[2], a: d[3], px, py };
        }, { target: img, cam: doc?.camera });
      };
      const waitForImagePixel = async (img, predicate, ms = 4000, p = page) => {
        const t0 = Date.now();
        let px = await sampleImageCenterPixel(img, p);
        while ((!px || px.outOfBounds || !predicate(px)) && Date.now() - t0 < ms) {
          await p.waitForTimeout(100);
          px = await sampleImageCenterPixel(img, p);
        }
        return px;
      };
      /** Build a valid baseline JPEG buffer in the browser canvas so JPG underlays + PDF DCTDecode are tested for real. */
      const makeJpgBuffer = async (r = 25, g = 220, b = 45) => {
        const b64 = await page.evaluate(({ r, g, b }) => {
          const c = document.createElement('canvas');
          c.width = 640;
          c.height = 480;
          const g2 = c.getContext('2d');
          g2.fillStyle = `rgb(${r}, ${g}, ${b})`;
          g2.fillRect(0, 0, 640, 480);
          return c.toDataURL('image/jpeg', 0.92).split(',')[1];
        }, { r, g, b });
        return Buffer.from(b64, 'base64');
      };
      const exportPdfNow = async () => {
        await clickRibbonTab(page, 'Output');
        await ctx.clickRibbonTool(page, /^Plot PDF$/i);
        const dlBtn = page.locator('.modal-card').getByRole('button', { name: /^Download Vector PDF$/ });
        await dlBtn.waitFor({ state: 'visible', timeout: 5000 });
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), dlBtn.click()]);
        const pdfBytes = fs.readFileSync(await download.path());
        await page.keyboard.press('Escape');
        await page.locator('.modal-card').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
        await clickRibbonTab(page, 'Home');
        return pdfBytes;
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
          assert(other.length === 0, `other.png, which no opened drawing uses, must NOT be placed on any tab (got ${other.length})`);
          const text = await logs();
          assert(/The picture other\.png did not match any image frame in the opened drawing, so it was not placed\./.test(text),
            `Unmatched other.png must be clearly reported, got "${text.slice(-500)}"`);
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
          return `A: ${shown(A).map((e) => e.file).join(', ')}; B: ${shown(B)[0].file} + placeholder stamp.png, then filled by Image; other.png not placed on any tab`;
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

      await recordStep('Image paints immediately without clicking, re-opening already-open DXF + image attaches it without losing work, and immediate PDF export embeds PNG & JPG',
        'Open DXF+PNG (check pixels without click, export PDF), open DXF alone + draw line + re-open DXF+PNG from another tab, drop DXF+JPG (check pixels without click, export PDF)',
        'Pixels paint without any canvas click; re-open attaches picture and preserves edits; PDF embeds PNG & JPG immediately', async () => {
          // 1. Fresh File > Open of DXF + bright-red PNG: canvas must paint red pixels WITHOUT clicking the canvas.
          const dxfRed = write('paint/red-scan.dxf', dxfWithPictures(['red-underlay.png']));
          const picRed = write('paint/red-underlay.png', pngRgb(640, 480, 235, 30, 30));
          await openWithDialog([dxfRed, picRed]);
          const redDoc = await waitFor((d) => d.name === 'red-scan' && shown(d).length === 1);
          const redImg = pictures(redDoc)[0];
          const redPx = await waitForImagePixel(redImg, (px) => px.r - px.b >= 40, 3000);
          assert(redPx && !redPx.outOfBounds && redPx.r - redPx.b >= 40,
            `PNG underlay must paint immediately without clicking the canvas (got pixel ${JSON.stringify(redPx)})`);
          // Immediate PDF export right after opening must include the PNG image.
          const redPdf = await exportPdfNow();
          const redPdfStr = redPdf.toString('latin1');
          assert(redPdfStr.includes('/Subtype /Image'), 'Immediate PDF export after opening DXF + PNG must embed /Subtype /Image');

          // 2. Open a DXF alone (missing image), draw a line (unsaved work), switch to another tab, then re-open
          //    the SAME DXF + its PNG via File > Open: must switch tab, keep the drawn line, attach the picture,
          //    and paint it immediately without clicking.
          const dxfReopen = write('reopen/site-plan.dxf', dxfWithPictures(['site-red.png']));
          const picReopen = write('reopen/site-red.png', pngRgb(640, 480, 235, 30, 30));
          await openWithDialog([dxfReopen]);
          const aloneDoc = await waitFor((d) => d.name === 'site-plan' && pictures(d).length === 1 && shown(d).length === 0);
          const beforeLineCount = aloneDoc.entities.filter((e) => e.type === 'line').length;
          // Draw a real line via CLI (unsaved user work on the open tab).
          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '0,30');
          await ctx.submitCli(page, '40,30');
          await page.keyboard.press('Escape');
          await waitFor((d) => d.name === 'site-plan' && d.entities.filter((e) => e.type === 'line').length === beforeLineCount + 1);
          // Switch to a new blank tab so re-open also exercises switching back to the already-open tab.
          await page.getByTestId('ribbon-new').click();
          await waitFor((d) => d.name !== 'site-plan');
          const tabsBeforeReopen = (await summary()).tabCount;
          await openWithDialog([dxfReopen, picReopen]);
          const linkedDoc = await waitFor((d) => d.name === 'site-plan' && shown(d).length === 1, 8000);
          assert(shown(linkedDoc).length === 1, 'Re-opening already-open DXF + PNG must attach the picture');
          assert(linkedDoc.entities.filter((e) => e.type === 'line').length === beforeLineCount + 1,
            'Re-opening already-open DXF + PNG must keep existing user edits untouched');
          assert((await summary()).tabCount === tabsBeforeReopen, 'Re-opening already-open DXF must not create a duplicate tab');
          const reopenPx = await waitForImagePixel(pictures(linkedDoc)[0], (px) => px.r - px.b >= 40, 3000);
          assert(reopenPx && !reopenPx.outOfBounds && reopenPx.r - reopenPx.b >= 40,
            `Re-opened DXF + PNG must paint immediately without clicking (got pixel ${JSON.stringify(reopenPx)})`);
          const reopenNotice = await page.getByTestId('file-notice').innerText({ timeout: 3000 }).catch(() => '');
          assert(/site-red\.png/i.test(reopenNotice), `File notice must acknowledge the linked picture, got "${reopenNotice}"`);

          // 3. Drag-and-drop DXF + real bright-green JPG: paints immediately without click, and immediate PDF export embeds /DCTDecode.
          const jpgBuf = await makeJpgBuffer(25, 225, 45);
          const dxfJpg = write('jpg/green-plan.dxf', dxfWithPictures(['green-photo.jpg']));
          const picJpg = write('jpg/green-photo.jpg', jpgBuf);
          await drop([picJpg, dxfJpg]);
          const jpgDoc = await waitFor((d) => d.name === 'green-plan' && shown(d).length === 1);
          const jpgPx = await waitForImagePixel(pictures(jpgDoc)[0], (px) => px.g - px.r >= 35, 3000);
          assert(jpgPx && !jpgPx.outOfBounds && jpgPx.g - jpgPx.r >= 35,
            `Dropped JPG underlay must paint immediately without clicking the canvas (got pixel ${JSON.stringify(jpgPx)})`);
          const jpgPdf = await exportPdfNow();
          const jpgPdfStr = jpgPdf.toString('latin1');
          assert(jpgPdfStr.includes('/Subtype /Image') && jpgPdfStr.includes('/DCTDecode'),
            'Immediate PDF export after dropping DXF + JPG must embed /Subtype /Image with /DCTDecode');

          // 4. Drag-and-drop already-open DXF (opened alone) + JPG: attaches JPG, preserves edits, paints immediately.
          const dxfJpgReopen = write('jpg-reopen/site-jpg.dxf', dxfWithPictures(['site-green.jpg']));
          const picJpgReopen = write('jpg-reopen/site-green.jpg', jpgBuf);
          await drop([dxfJpgReopen]);
          await waitFor((d) => d.name === 'site-jpg' && pictures(d).length === 1 && shown(d).length === 0);
          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '0,35');
          await ctx.submitCli(page, '40,35');
          await page.keyboard.press('Escape');
          await waitFor((d) => d.name === 'site-jpg' && d.entities.some((e) => e.type === 'line'));
          const tabsBeforeJpgDrop = (await summary()).tabCount;
          await drop([dxfJpgReopen, picJpgReopen]);
          const linkedJpgDoc = await waitFor((d) => d.name === 'site-jpg' && shown(d).length === 1, 8000);
          assert(linkedJpgDoc.entities.some((e) => e.type === 'line'), 'Re-dropping already-open DXF + JPG must preserve edits');
          assert((await summary()).tabCount === tabsBeforeJpgDrop, 'Re-dropping already-open DXF must not create a duplicate tab');
          const jpgReopenPx = await waitForImagePixel(pictures(linkedJpgDoc)[0], (px) => px.g - px.r >= 35, 3000);
          assert(jpgReopenPx && !jpgReopenPx.outOfBounds && jpgReopenPx.g - jpgReopenPx.r >= 35,
            `Re-dropped DXF + JPG must paint immediately without clicking (got pixel ${JSON.stringify(jpgReopenPx)})`);

          return `PNG px=${JSON.stringify(redPx)}, reopen PNG px=${JSON.stringify(reopenPx)}, JPG px=${JSON.stringify(jpgPx)}, PDF PNG+JPG embedded`;
        });

      await recordStep('billede-til-kollega D1 & D2: exported DXF and eTransmit encode Danish/Chinese image paths cleanly (round-trip shows image), and unmatched companion picture never modifies another open tab',
        'Attach Køkken foto å.png + 平面图.png -> export DXF & eTransmit -> reopen DXF + images -> verify pixels; then open another DXF + unmatched image while existing tab is open',
        'Zero mojibake in exported DXF/eTransmit; reopened images render immediately; other open tab stays completely clean and unmodified', async () => {
          // 1. Create a fresh drawing, attach Danish (æøå) and Chinese (outside ANSI_1252) PNGs via standalone drop
          await page.getByTestId('ribbon-new').click();
          const startDoc = await getActiveDoc(page);
          const dkPic = write('kollega/Køkken foto å.png', pngRgb(640, 480, 235, 35, 35));
          const zhPic = write('kollega/平面图.png', pngRgb(640, 480, 35, 70, 235));
          await drop([dkPic]); await placeWithEnter();
          await waitFor((d) => d.id === startDoc.id && shown(d).length === 1, 8000);
          // Move the first image left so the two images sit side-by-side (non-overlapping) for clean pixel verification
          await ctx.submitCli(page, 'MOVE');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '-220,0');
          await page.waitForTimeout(150);
          await drop([zhPic]); await placeWithEnter();
          const original = await waitFor((d) => d.id === startDoc.id && shown(d).length === 2, 8000);
          assert(original.id && original.id === startDoc.id && pictures(original).length === 2 && shown(original).length === 2,
            'Expected exactly two visible pictures in the new drawing before export');
          const expected = [dkPic, zhPic].map(source => {
            const file = path.basename(source);
            const img = pictures(original).find(e => (e.file || e.name) === file);
            assert(img, 'Missing original picture ' + file);
            return { file, x: img.position.x, y: img.position.y, width: img.width, height: img.height,
              bytes: fs.readFileSync(source) };
          });
          assert(expected[0].x < expected[1].x, 'The Danish picture must be to the left before export');

          // 2. Export plain DXF via Output > Export DXF (confirm image-link question modal)
          await clickRibbonTab(page, 'Output');
          const dxfBtn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="DXFOUT"]').first();
          await dxfBtn.scrollIntoViewIfNeeded();
          const downloadOrder = [];
          const transfers = [];
          const trackTransfer = download => transfers.push(download);
          page.on('download', trackTransfer);
          const recordDownload = () => downloadOrder.push('download');
          await page.exposeFunction('recordImageLinkConsent', () => { downloadOrder.push('choice'); });
          page.on('download', recordDownload);
          const confirmBtn = page.locator('.modal-card').getByRole('button', { name: /Save DXF anyway/i });
          let dxfDl;
          try {
            await dxfBtn.click();
            await confirmBtn.waitFor({ state: 'visible', timeout: 4000 });
            assert(downloadOrder.length === 0, 'DXF downloaded before consent to both image links');
            // Playwright may still be waiting for the button to become actionable. Record the
            // actual click in the capture phase, before the app can start the download.
            await confirmBtn.evaluate(button => button.addEventListener('click', event => {
              if (event.isTrusted) void window.recordImageLinkConsent();
            }, { once: true, capture: true }));
            [dxfDl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), confirmBtn.click()]);
            assert(downloadOrder.join(',') === 'choice,download',
              `Expected consent followed by one DXF download, got ${downloadOrder.join(',')}`);
          } finally {
            page.off('download', recordDownload);
          }
          assert(/\.dxf$/i.test(dxfDl.suggestedFilename()), 'Consent must download a DXF');
          const exportedDxfPath = write('kollega/Køkken plan øst.dxf', fs.readFileSync(await dxfDl.path()));
          const exportedDxfText = fs.readFileSync(exportedDxfPath, 'utf8');
          assert(!/[^\x09\x0a\x0d\x20-\x7e]/.test(exportedDxfText), 'Exported AC1015 DXF must be pure 7-bit ASCII (no raw UTF-8 mojibake)');
          assert(exportedDxfText.includes('K\\U+00F8kken foto \\U+00E5.png'), 'Exported DXF must encode Danish IMAGEDEF path with \\U+XXXX');
          assert(exportedDxfText.includes('\\U+5E73\\U+9762\\U+56FE.png'), 'Exported DXF must encode Chinese IMAGEDEF path with \\U+XXXX');
          checkPictureLinks(exportedDxfText, '', expected, assert);

          // 3. Export eTransmit ZIP via ETRANSMIT and verify DXF inside ZIP uses 7-bit \U+XXXX,
          //    in-dialog notice does not self-recommend ETRANSMIT, and manifest/result/log counts all match (K2)
          await ctx.submitCli(page, 'ETRANSMIT');
          const pkgRun = page.getByTestId('package-run');
          await pkgRun.waitFor({ state: 'visible', timeout: 5000 });
          const lossNoticeEl = page.getByTestId('package-dwg-loss-notice');
          await lossNoticeEl.waitFor({ state: 'visible', timeout: 4000 });
          const lossNoticeText = await lossNoticeEl.innerText();
          assert(!/use eTransmit|ETRANSMIT/i.test(lossNoticeText),
            `eTransmit warning box must not recommend eTransmit inside eTransmit: "${lossNoticeText}"`);
          assert(lossNoticeText.includes('images/'),
            `eTransmit warning box should explain DXF links to images/: "${lossNoticeText}"`);

          const [zipDl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), pkgRun.click()]);
          const pkgResult = page.getByTestId('package-result');
          await pkgResult.waitFor({ state: 'visible', timeout: 5000 });
          const resultText = await pkgResult.innerText();
          const zipBytes = fs.readFileSync(await zipDl.path());
          const members = readPicturePackage(zipBytes, assert);
          assert(resultText.includes('6 files'), `eTransmit result card must show "6 files", got "${resultText}"`);
          assert(resultText.includes('images/'), `eTransmit result card must explain images/ unpacking, got "${resultText}"`);

          const dxfs = [...members.keys()].filter(name => /\.dxf$/i.test(name));
          assert(dxfs.length === 1 && !dxfs[0].includes('/'), 'Expected one DXF at the ZIP root');
          const packedDxf = members.get(dxfs[0]).toString('latin1');
          // A layout comment (999) may precede the first section. Nothing may follow the first EOF.
          const drawing = /^(?:999\r?\n[^\r\n]*\r?\n)*0\r?\nSECTION[\s\S]*?\n0\r?\nEOF\b/.exec(packedDxf);
          assert(drawing && drawing[0] === packedDxf.trimEnd(), 'Expected one complete eTransmit DXF');
          assert(!/[^\x09\x0a\x0d\x20-\x7e]/.test(packedDxf), 'DXF inside eTransmit ZIP must be pure 7-bit ASCII');
          assert(packedDxf.includes('images/K\\U+00F8kken foto \\U+00E5.png'), 'eTransmit DXF must encode Danish images/ path with \\U+XXXX');
          assert(packedDxf.includes('images/\\U+5E73\\U+9762\\U+56FE.png'), 'eTransmit DXF must encode Chinese images/ path with \\U+XXXX');
          checkPictureLinks(packedDxf, 'images/', expected, assert, members);

          const manifests = [...members.keys()].filter(name => /^(?:[^/]+_)?manifest\.txt$/i.test(name));
          assert(manifests.length === 1, 'Expected one eTransmit manifest at the ZIP root');
          const manifestMatch = /Desk2D eTransmit Manifest[\s\S]*?Note: DWG and DXF are exchange copies; the \.f2d file is the complete Desk2D drawing\./.exec(members.get(manifests[0]).toString('utf8'));
          assert(manifestMatch, 'eTransmit ZIP must contain manifest');
          assert(manifestMatch[0].includes('Package files (6)'), `Manifest must report Package files (6), got:\n${manifestMatch[0]}`);
          assert(manifestMatch[0].includes('Images (2)\r\n'), `Manifest must report Images (2) for 2 images (not 3), got:\n${manifestMatch[0]}`);
          assert(!manifestMatch[0].includes('Images (3)'), 'Manifest must not count helper note as an image');

          const cmdLogText = await page.locator('.command-history, [data-testid="command-history"], .cli-history').first().innerText().catch(() => '');
          if (cmdLogText) {
            assert(cmdLogText.includes('Packaged 6 files'), `Command log must report Packaged 6 files, got "${cmdLogText.slice(-300)}"`);
          }

          await page.keyboard.press('Escape');
          await page.getByTestId('package-export-dialog').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
          await clickRibbonTab(page, 'Home');

          // 4. Round-trip: open the exported DXF together with BOTH picture files and confirm both show immediately without click
          await openWithDialog([exportedDxfPath, dkPic, zhPic]);
          const isReopened = (d) => d.id && d.id !== original.id && d.name === 'Køkken plan øst';
          const rtDoc = await waitFor((d) => isReopened(d) && shown(d).length === 2, 10000);
          assert(isReopened(rtDoc), 'Expected a new document named Køkken plan øst after reopening the DXF');
          assert(pictures(rtDoc).length === 2, 'Round-tripped DXF must contain exactly two image frames');
          assert(shown(rtDoc).length === 2, `Round-tripped DXF must show both Danish and Chinese images, got ${shown(rtDoc).length}`);
          const rtFiles = pictures(rtDoc).map((e) => e.file).sort();
          assert(rtFiles[0] === 'Køkken foto å.png' && rtFiles[1] === '平面图.png',
            `Round-tripped image links must match exact filenames without mojibake, got ${JSON.stringify(rtFiles)}`);
          const dkImg = pictures(rtDoc).find((e) => e.file === 'Køkken foto å.png');
          const zhImg = pictures(rtDoc).find((e) => e.file === '平面图.png');
          for (const picture of expected) {
            const img = pictures(rtDoc).find(e => e.file === picture.file);
            checkPictureFrame({ x: img.position.x, y: img.position.y, width: img.width, height: img.height }, picture, assert);
            const png = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(img.dataUrl);
            assert(png && Buffer.from(png[1], 'base64').equals(picture.bytes), 'Changed PNG bytes for ' + picture.file);
          }
          const dkPx = await waitForImagePixel(dkImg, (px) => px.r - px.b >= 35, 3000);
          assert(dkPx && !dkPx.outOfBounds && dkPx.r - dkPx.b >= 35,
            `Round-tripped Danish image must paint red immediately without click, got ${JSON.stringify(dkPx)}`);
          const zhPx = await waitForImagePixel(zhImg, (px) => px.b - px.r >= 35, 3000);
          assert(zhPx && !zhPx.outOfBounds && zhPx.b - zhPx.r >= 35,
            `Round-tripped Chinese image must paint blue immediately without click, got ${JSON.stringify(zhPx)}`);

          // 5. D2: With a clean drawing open in the active tab, open a DXF + unmatched picture together.
          //    The previously open tab MUST remain completely untouched (not dirty, same entity count) and
          //    a clear notice must explain that the picture did not match any frame in the opened drawing.
          const cleanHostDxf = write('d2/clean-host.dxf', dxfWithPictures([]));
          await openWithDialog([cleanHostDxf]);
          const hostDoc = await waitFor((d) => d.name === 'clean-host', 8000);
          const hostCountBefore = hostDoc.entities.length;
          const hostTab = page.locator('.doc-tab.active');
          const hostTabTextBefore = await hostTab.innerText();
          assert(!hostTabTextBefore.includes('*'), `Host tab should start clean, got "${hostTabTextBefore}"`);

          const targetDxf = write('d2/target-plan.dxf', dxfWithPictures(['expected-frame.png']));
          const wrongPic = write('d2/wrong-photo.png', pngRgb(120, 90, 200, 120, 20));
          await openWithDialog([targetDxf, wrongPic]);
          const targetDoc = await waitFor((d) => d.name === 'target-plan', 8000);
          await page.waitForTimeout(800);

          assert(pictures(targetDoc).length === 1 && shown(targetDoc).length === 0 && pictures(targetDoc)[0].file === 'expected-frame.png',
            `Target DXF must keep only its own placeholder without placing wrong-photo.png, got ${JSON.stringify(pictures(targetDoc).map((e) => [e.file, e.name]))}`);
          const d2Notice = await page.getByTestId('file-notice').innerText({ timeout: 3000 }).catch(() => '');
          assert(/wrong-photo\.png/.test(d2Notice) && /did not match any image frame/i.test(d2Notice),
            `File notice must clearly explain unmatched wrong-photo.png, got "${d2Notice}"`);
          assert(/expected-frame\.png/.test(d2Notice),
            `File notice must also preserve the missing placeholder notice for expected-frame.png, got "${d2Notice}"`);

          // Switch back to clean-host tab and confirm ZERO entities added and ZERO dirty flag!
          const tabs = page.locator('.doc-tab');
          const tabCount = await tabs.count();
          let checkedHost = false;
          for (let i = 0; i < tabCount; i++) {
            const label = await tabs.nth(i).innerText();
            if (/clean-host/i.test(label)) {
              assert(!label.includes('*'), `clean-host tab must NOT become dirty when another DXF + unmatched image is opened, got "${label}"`);
              await tabs.nth(i).click();
              await page.waitForTimeout(200);
              const hostAfter = await getActiveDoc(page);
              assert(hostAfter.entities.length === hostCountBefore && pictures(hostAfter).length === 0,
                `clean-host must remain completely unmodified (entities ${hostCountBefore} -> ${hostAfter.entities.length}, images ${pictures(hostAfter).length})`);
              checkedHost = true;
              break;
            }
          }
          assert(checkedHost, 'Could not locate clean-host tab to verify D2 isolation');
          page.off('download', trackTransfer);
          assert(transfers.length === 2 && transfers[0] === dxfDl && transfers[1] === zipDl && /\.zip$/i.test(zipDl.suggestedFilename()),
            'Expected exactly the consented DXF and the requested eTransmit ZIP through reopen');
          return `D1 round-trip OK (${rtFiles.join(', ')}, px=${JSON.stringify(dkPx)}); D2 clean-host untouched & notice="${d2Notice.slice(0, 120)}"`;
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
