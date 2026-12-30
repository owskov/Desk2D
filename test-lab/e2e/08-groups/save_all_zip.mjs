import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// gem-alle (skabelon-indgange-01): Save All rewrote an unchanged R12 DXF as a new, larger file, its message named only
// Desk2D_All_Drawings.zip, and File > Open refused that ZIP ("Unzip it first"). Now an unchanged drawing goes into the
// ZIP byte for byte, the command history names the files, and Open takes the ZIP and opens each drawing in its own tab.
// A damaged, password-protected, very large or unsafe ZIP opens nothing and says why; files that are not drawings are
// never opened. Only synthetic drawings and ZIPs made here; downloads go to a temporary folder.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A stored ZIP with exactly these names (no cleaning: the test needs unsafe names too). */
function makeZip(files, { flags = 0x0800 } = {}) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = Buffer.from(f.data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(flags, 8);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(f.declaredSize ?? data.length, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cdBuf, eocd]);
}

/** Entries of a ZIP the app made (stored or deflated). */
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const comp = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + comp);
    out.set(name, method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

const r12 = (x) => ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', String(x), '21', '50', '31', '0', '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n');

export default {
  id: 'save_all_zip',
  title: 'Save All copies an unchanged drawing as it is, names the files, and its ZIP opens again in tabs; unsafe ZIPs open nothing',
  commands: ['SAVEALL', 'OPEN', 'CLOSEALL', 'LINE'],
  async run(ctx) {
    const { assert, recordStep, submitCli, waitRaf } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-saveallzip-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      // No system Save dialog: the browser downloads into the temporary folder.
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      const tabNames = async () => (await page.locator('.doc-tab').allInnerTexts()).map((t) => t.replace(/[×*\s]+$/g, '').trim());
      const history = async () => {
        const expanded = page.getByTestId('cli-history-expanded');
        if (!await expanded.isVisible().catch(() => false)) await page.getByTestId('cli-history-toggle').click();
        await expanded.waitFor({ timeout: 3000 });
        const text = await expanded.innerText();
        await page.getByTestId('cli-history-toggle').click();
        return text;
      };
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      const openFile = async (file) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(file);
        await page.waitForTimeout(1200);
        await waitRaf(page);
      };
      const plate = path.join(tmp, 'plate.dxf');
      const part = path.join(tmp, 'part.dxf');
      fs.writeFileSync(plate, r12(100));
      fs.writeFileSync(part, r12(200));
      let zipPath = '';

      await recordStep('Save All: an unchanged drawing is copied as it is and the message names the files',
        'File > New from Template > Blank Metric; Open plate.dxf and part.dxf; LINE on part.dxf; File > Save All; F2 history',
        'ZIP holds the template drawing, plate.dxf byte for byte and the changed part.dxf', async () => {
          await page.getByTestId('ribbon-file-menu').click();
          await page.getByTestId('file-menu-new-from-template').hover();
          await page.getByTestId('file-menu-template-blank-mm').click();
          await waitRaf(page);
          await submitCli(page, 'LINE'); await submitCli(page, '0,0'); await submitCli(page, '40,0'); await submitCli(page, '');
          await openFile(plate);
          await openFile(part);
          await submitCli(page, 'LINE'); await submitCli(page, '0,0'); await submitCli(page, '30,30'); await submitCli(page, '');
          const before = await tabNames();
          assert(before.some((n) => n.startsWith('plate.dxf')) && before.some((n) => n.startsWith('part.dxf')), `Tabs: ${before.join(' | ')}`);
          await page.getByTestId('ribbon-file-menu').click();
          await page.getByTestId('file-menu-save-all').click();
          const t0 = Date.now();
          while (!downloads.length && Date.now() - t0 < 15000) { await confirmFinished(); await page.waitForTimeout(100); }
          assert(downloads.length === 1, 'Save All must download one ZIP');
          zipPath = path.join(tmp, 'out', downloads[0].suggestedFilename());
          fs.mkdirSync(path.dirname(zipPath), { recursive: true });
          await downloads[0].saveAs(zipPath);
          await page.waitForTimeout(300);
          await confirmFinished();
          const entries = readZip(fs.readFileSync(zipPath));
          const names = [...entries.keys()];
          assert(names.length === before.length && names.includes('plate.dxf') && names.includes('part.dxf'), `ZIP entries: ${names.join(', ')}`);
          assert(entries.get('plate.dxf').equals(fs.readFileSync(plate)), 'The unchanged plate.dxf must be in the ZIP byte for byte');
          assert(!entries.get('part.dxf').equals(fs.readFileSync(part)), 'The changed part.dxf must be saved with its change');
          const lines = (await history()).split('\n');
          const files = lines.find((l) => l.startsWith('SAVEALL: Files: ')) ?? '';
          for (const n of names) assert(files.includes(n), `The message must name ${n}: "${files}"`);
          assert(lines.some((l) => l === 'SAVEALL: Unchanged, copied as opened: plate.dxf.'), 'The message must say plate.dxf was copied unchanged');
          return `${path.basename(zipPath)}: ${names.join(', ')}; ${files}`;
        });

      await recordStep('Open the ZIP again: each drawing in its own tab', 'File > Close All (Discard); Open Desk2D_All_Drawings.zip',
        'One tab per drawing in the ZIP, with the same names', async () => {
          await page.getByTestId('ribbon-file-menu').click();
          await page.getByTestId('file-menu-close-all').click();
          await page.waitForTimeout(600);
          const discard = page.getByTestId('close-all-discard-btn');
          if (await discard.isVisible().catch(() => false)) await discard.click();
          await page.waitForTimeout(600);
          await openFile(zipPath);
          const inZip = [...readZip(fs.readFileSync(zipPath)).keys()];
          await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length >= n, inZip.length, { timeout: 15000 });
          const names = await tabNames();
          for (const n of inZip) assert(names.some((t) => t.startsWith(n)), `Tab for ${n} missing: ${names.join(' | ')}`);
          assert(names.length === inZip.length, `Only the drawings of the ZIP may be open: ${names.join(' | ')}`);
          const text = await history();
          assert(text.includes(`holds ${inZip.length} drawings; each opens in its own tab`), 'The history must say how many drawings the ZIP holds');
          return names.join(' | ');
        });

      await recordStep('A ZIP that is damaged, locked, very large or unsafe opens nothing and says why; other files are left out',
        'Open broken.zip, locked.zip, huge.zip, slip.zip, notes.zip, mixed.zip', 'One clear line each; mixed.zip opens only its drawing', async () => {
          const good = makeZip([{ name: 'a.dxf', data: r12(10) }]);
          const cases = [
            ['broken.zip', good.subarray(0, good.length - 30), /damaged or incomplete/],
            ['locked.zip', makeZip([{ name: 'a.dxf', data: r12(10) }], { flags: 0x0801 }), /password-protected/],
            ['huge.zip', makeZip([{ name: 'a.dxf', data: r12(10), declaredSize: 385 * 1024 * 1024 }]), /more than 384 MB together once unpacked/],
            ['slip.zip', makeZip([{ name: 'a.dxf', data: r12(10) }, { name: '../../evil.dxf', data: r12(10) }]), /path outside its folder \(\.\.\/\.\.\/evil\.dxf\)/],
            ['notes.zip', makeZip([{ name: 'readme.txt', data: 'hello' }, { name: 'tool.exe', data: 'MZ' }]), /contains no drawings/],
          ];
          const tabsBefore = await page.locator('.doc-tab').count();
          for (const [name, bytes, expect] of cases) {
            const file = path.join(tmp, name);
            fs.writeFileSync(file, bytes);
            await openFile(file);
            const last = (await history()).trim().split('\n').pop() ?? '';
            assert(last.includes(`"${name}"`) && expect.test(last) && /Nothing was opened\./.test(last), `${name}: "${last}"`);
            const notice = await page.getByTestId('file-notice').innerText().catch(() => '');
            assert(expect.test(notice), `${name}: the notice must say why, got "${notice.slice(0, 200)}"`);
            assert(await page.locator('.doc-tab').count() === tabsBefore, `${name} must open no tab`);
          }
          const mixed = path.join(tmp, 'mixed.zip');
          fs.writeFileSync(mixed, makeZip([{ name: 'tool.exe', data: 'MZ' }, { name: 'sub/inner.dxf', data: r12(25) }]));
          await openFile(mixed);
          await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length > n, tabsBefore, { timeout: 15000 });
          const names = await tabNames();
          assert(names.length === tabsBefore + 1 && names.some((t) => t.startsWith('inner.dxf')), `mixed.zip: ${names.join(' | ')}`);
          const notice = await page.getByTestId('file-notice').innerText().catch(() => '');
          assert(/not drawings: tool\.exe/.test(notice), `The notice must name the left-out file: "${notice.slice(0, 200)}"`);
          return `${cases.length} ZIPs refused with a reason; mixed.zip opened inner.dxf and left out tool.exe`;
        });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.slice(0, 2).join(' | ')}`);
    } finally {
      await context.close().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
