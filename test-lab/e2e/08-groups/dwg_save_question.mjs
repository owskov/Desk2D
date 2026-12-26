import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { paperPoint } from './mview_position.mjs';
import { waitForPageCondition } from '../../harness/browser.mjs';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const FOREIGN = /Some DWG-specific data is not included, such as named views and styles\./;
const ORIGINAL_KEPT = /Your original file is not changed\./;

// Saving as DWG never loses editable content without the user knowing. A Desk2D drawing with linear dimensions and
// its own colors saves as DWG without loss, so Ctrl+S saves it directly. The first Ctrl+S that would turn content into
// loose lines asks once: "Also save a .f2d" (recommended), "Save as DWG" or Cancel. The command line never asks.
// In a browser with a file picker, Ctrl+S in a .dwg tab uses the picker like other formats. A DWG opened from a file
// (another program's, or one Desk2D cannot tell is its own) is never replaced, in the browser or on the desktop: the
// first Ctrl+S goes to a new file, says once what the new DWG lacks, and the next Ctrl+S updates that file. The desktop
// path runs against a stand-in for the desktop host that follows its save rules. Only synthetic drawings.
export default {
  id: 'dwg_save_question',
  title: 'DWG save asks once before losing editable content; Ctrl+S in a DWG tab uses the file picker',
  commands: ['SAVE', 'SAVEAS', 'DIMLINEAR', 'DIMARC', 'ARC'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc, waitRaf, submitCli } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-dwgask-'));
    const helpers = (page) => {
      const downloads = [];
      page.on('download', (d) => downloads.push(d));
      // A file notice hides itself after a few seconds; keep every text it showed so a step can read it later.
      const watchNotices = () => page.evaluate(() => {
        if (window.__notices) return;
        window.__notices = [];
        new MutationObserver(() => {
          const t = document.querySelector('[data-testid="file-notice"]')?.innerText ?? '';
          if (t && window.__notices.at(-1) !== t) window.__notices.push(t);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      const noticesSince = async (n) => (await page.evaluate(() => window.__notices ?? [])).slice(n).join('\n');
      const noticeCount = async () => { await watchNotices(); return page.evaluate(() => window.__notices.length); };
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const entities = async (type) => (await getActiveDoc(page)).entities.filter((e) => !type || e.type === type);
      const drawLinearDimension = async (y = 0) => {
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Dim$/i);
        await clickWorld(0, y);
        await clickWorld(60, y);
        await clickWorld(30, y - 12);
        await page.keyboard.press('Escape');
      };
      // An opened drawing is zoomed to its extents: scroll out first, then draw a linear dimension and check it is there.
      const addDimensionToOpened = async (y) => {
        const canvas = await page.locator('canvas').first().boundingBox();
        await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
        for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 240); await waitRaf(page); }
        const before = (await entities('dimension')).length;
        await drawLinearDimension(y);
        const after = (await entities('dimension')).length;
        assert(after === before + 1, `Dim with three clicks must add a dimension (${before} → ${after})`);
      };
      const drawArcLengthDimension = async () => {
        // An opened drawing is zoomed to its extents; scroll out with the mouse wheel to make room for the arc.
        const canvas = await page.locator('canvas').first().boundingBox();
        await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
        for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 240); await waitRaf(page); }
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Arc$/i);
        await clickWorld(10, 20);
        await clickWorld(20, 26);
        await clickWorld(30, 20);
        await page.keyboard.press('Escape');
        const arcs = await entities('arc');
        assert(arcs.length >= 1, 'Three clicks with Arc must draw an arc');
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^Arc Len$/i);
        await clickWorld(20, 26);
        await clickWorld(20, 34);
        await page.keyboard.press('Escape');
        const dims = (await entities('dimension')).filter((d) => d.dimType === 'arcLength');
        assert(dims.length >= 1, 'Arc Len on the arc must add an arc length dimension');
      };
      const openFile = async (file) => {
        const before = await page.locator('.doc-tab').count();
        const was = await page.locator('.doc-tab.active').getAttribute('title').catch(() => '');
        await page.setInputFiles('[data-testid="file-open-input"]', file);
        // The same unchanged file opened again switches to its open tab; these steps want another tab,
        // so they click "Open a second copy" as a user would.
        const copy = page.getByTestId('file-notice-open-copy');
        await page.waitForFunction(([n, name, was]) => document.querySelectorAll('.doc-tab').length !== n
          || !!document.querySelector('[data-testid="file-notice-open-copy"]')
          || ((document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(name) && !(was ?? '').includes(name)),
        [before, path.basename(file), was], { timeout: 15000 }).catch(() => {});
        if (await copy.isVisible().catch(() => false)) await copy.click();
        // A new tab, or (in a fresh window) the empty start tab replaced by the drawing.
        await page.waitForFunction(([n, name, was]) => {
          const t = document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '';
          const count = document.querySelectorAll('.doc-tab').length;
          return t.includes(name) && (count === n + 1 || (count === n && !(was ?? '').includes(name)));
        }, [before, path.basename(file), was], { timeout: 15000 });
      };
      // A browser download asks the user to confirm that it finished; the downloads here did.
      const confirmFinished = async () => {
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        const dialog = page.getByTestId('confirm-dialog');
        if (/Did the download finish\?/.test(await dialog.innerText({ timeout: 200 }).catch(() => ''))) {
          await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        }
      };
      // Waits until n more downloads have started, keeps them, and confirms the browser download check if it asks.
      const takeDownloads = async (from, n) => {
        const t0 = Date.now();
        while (downloads.length < from + n && Date.now() - t0 < 15000) {
          await confirmFinished();
          await page.waitForTimeout(100);
        }
        assert(downloads.length >= from + n, `Expected ${n} download(s), got ${downloads.length - from}`);
        const out = [];
        for (const d of downloads.slice(from, from + n)) {
          const dir = path.join(tmp, String(downloads.indexOf(d)));
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, d.suggestedFilename());
          await d.saveAs(file);
          out.push({ name: d.suggestedFilename(), file });
        }
        await page.waitForTimeout(300);
        await confirmFinished();
        return out;
      };
      const question = page.getByTestId('confirm-dialog');
      const ctrlS = () => page.getByTestId('cli-input').press('Control+s');
      const title = () => page.locator('.doc-tab.active').getAttribute('title');
      return { downloads, noticesSince, noticeCount, clickWorld, entities, drawLinearDimension, addDimensionToOpened, drawArcLengthDimension, openFile, takeDownloads, question, ctrlS, title };
    };

    let bracketDwg = '';
    try {
      // ---- Download-only browser (no file picker) ----
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      try {
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        const h = helpers(page);

        await recordStep('Desk2D drawing with dimensions saves as DWG without a question', 'Ctrl+Shift+S > DWG', 'Nothing is lost', async () => {
          await page.getByTestId('ribbon-new').click();
          await h.drawLinearDimension();
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('Bracket');
          await page.getByTestId('save-as-fmt-dwg').click();
          const from = h.downloads.length;
          await page.getByTestId('save-as-confirm-btn').click();
          const [saved] = await h.takeDownloads(from, 1);
          assert(saved.name === 'Bracket.dwg', `Save As DWG downloaded "${saved.name}"`);
          assert(!/Save as DWG\?/.test(await h.question.innerText().catch(() => '')), 'Nothing is lost, so the DWG question must not appear');
          const notice = await page.getByTestId('file-notice').innerText().catch(() => '');
          assert(!/loose lines|nearest|\*/i.test(notice), `A lossless DWG must not warn, got "${notice.slice(0, 300)}"`);
          bracketDwg = saved.file;
          return 'Bracket.dwg was written without a question or a loss warning';
        });

        await recordStep('A plain download says where the file went', 'Home > Dim > Ctrl+S', 'Lossless DWG, no file picker', async () => {
          await h.drawLinearDimension(-30);
          const before = await h.noticeCount();
          const from = h.downloads.length;
          await h.ctrlS();
          const [saved] = await h.takeDownloads(from, 1);
          assert(/\.dwg$/.test(saved.name), `Ctrl+S saved "${saved.name}"`);
          assert(!/Save as DWG\?/.test(await h.question.innerText().catch(() => '')), 'Nothing is lost, so no question');
          const notice = await h.noticesSince(before);
          // A second download under the same name may be numbered by the browser, and the note then says so (seneste-filer-web).
          const numbered = `Your browser already has a “${saved.name}” in Downloads, so it may save this one with a number, such as “${saved.name.replace(/(\.[^.]+)$/, ' (1)$1')}”.`;
          assert(notice.includes(`“${saved.name}” is in your browser’s downloads folder. This browser cannot choose where to save a file.`) || notice.includes(numbered),
            `A plain download must say where the file went, got "${notice.slice(0, 300)}"`);
          return `Ctrl+S downloaded ${saved.name} and said: "${notice.split('\n')[0].slice(0, 160)}"`;
        });

        let seen = 0;
        const askOnCtrlS = async () => {
          seen = await h.noticeCount();
          const from = h.downloads.length;
          await h.ctrlS();
          await h.question.waitFor({ timeout: 6000 });
          const text = await h.question.innerText();
          assert(/Save as DWG\?/.test(text) && /1 arc length dimension/.test(text) && /loose lines/.test(text), `The question must name the lost arc length dimension, got "${text.slice(0, 400)}"`);
          // The tab came from a DWG file, so the same question says what the new DWG lacks (no second dialog).
          assert(FOREIGN.test(text) && ORIGINAL_KEPT.test(text), `The question must say what the new DWG lacks and that the original stays, got "${text.slice(0, 600)}"`);
          assert(h.downloads.length === from, 'Nothing may be saved before the user answers');
          const primary = page.getByTestId('confirm-dialog-confirm');
          assert(/Also save a \.f2d/.test(await primary.innerText()), 'The recommended answer must be the primary button');
          assert(await primary.evaluate((el) => el === document.activeElement), 'The recommended answer must have focus');
          return from;
        };

        await recordStep('First lossy Ctrl+S asks; Save as DWG says where the file went', 'Open DWG > Arc > Annotate > Arc Len > Ctrl+S', 'DWG tab', async () => {
          await h.openFile(bracketDwg);
          const reopened = await h.entities('dimension');
          assert(reopened.length === 1 && reopened[0].dimType === 'linear', `Bracket.dwg must reopen with its linear dimension, got ${JSON.stringify(reopened.map((d) => d.dimType))}`);
          await h.drawArcLengthDimension();
          const from = await askOnCtrlS();
          await page.getByTestId('confirm-dialog-secondary').click();
          const [saved] = await h.takeDownloads(from, 1);
          assert(saved.name === 'Bracket.dwg', `Save as DWG downloaded "${saved.name}"`);
          const notice = await h.noticesSince(seen);
          assert(/downloads folder/.test(notice) && /arc length/i.test(notice), `The notice must say where the DWG went and what was lost, got "${notice.slice(0, 400)}"`);
          assert((await h.title()).includes('*'), 'A lossy DWG copy must keep the tab marked unsaved');
          return `Asked with Also save a .f2d focused; Save as DWG downloaded ${saved.name}; notice: "${notice.slice(0, 160)}"`;
        });

        await recordStep('The question is not repeated for the same drawing', 'Home > Dim > Ctrl+S', 'Second save', async () => {
          await h.drawLinearDimension(-30);
          // Let the first notice go, as a user who keeps working would, so the second one is its own.
          await page.getByTestId('file-notice').waitFor({ state: 'detached', timeout: 12000 }).catch(() => {});
          seen = await h.noticeCount();
          const from = h.downloads.length;
          await h.ctrlS();
          const [saved] = await h.takeDownloads(from, 1);
          assert(saved.name === 'Bracket.dwg', `Second Ctrl+S saved "${saved.name}"`);
          assert(!/Save as DWG\?/.test(await h.question.innerText().catch(() => '')), 'The question must be asked only once per drawing');
          const notice = await h.noticesSince(seen);
          assert(/arc length/i.test(notice), `The loss must still be named in the notice, got "${notice.slice(0, 300)}"`);
          assert(!FOREIGN.test(notice), `What the new DWG lacks is said once per drawing, got "${notice.slice(0, 400)}"`);
          return 'The second Ctrl+S saved directly and still named the arc length dimension in the notice';
        });

        await recordStep('Cancel saves nothing; Also save a .f2d gives both files', 'Ctrl+S > Cancel > Ctrl+S > Also save a .f2d', 'Another DWG tab', async () => {
          await h.openFile(bracketDwg);
          await h.drawArcLengthDimension();
          let from = await askOnCtrlS();
          await page.getByTestId('confirm-dialog-cancel').click();
          await page.waitForTimeout(1200);
          assert(h.downloads.length === from, 'Cancel must save nothing');
          assert((await h.title()).includes('*'), 'Cancel must keep the tab marked unsaved');
          // Cancel is not an answer: the next Ctrl+S asks again.
          from = await askOnCtrlS();
          await page.getByTestId('confirm-dialog-confirm').click();
          const files = await h.takeDownloads(from, 2);
          const names = files.map((f) => f.name).sort();
          assert(names[0] === 'Bracket.dwg' && names[1] === 'Bracket.f2d', `Expected Bracket.dwg and Bracket.f2d, got ${JSON.stringify(names)}`);
          await page.waitForFunction(() => {
            const t = document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '';
            return t.startsWith('Bracket.f2d') && !t.includes('*');
          }, null, { timeout: 6000 });
          // The .f2d keeps everything: reopened, the arc length dimension is still a dimension.
          await h.openFile(files.find((f) => f.name === 'Bracket.f2d').file);
          const arcDims = (await h.entities('dimension')).filter((d) => d.dimType === 'arcLength');
          assert(arcDims.length === 1, `The .f2d must keep the arc length dimension, found ${arcDims.length}`);
          return `Cancel saved nothing and asked again; Also save a .f2d downloaded ${names.join(' and ')}, the tab went on as Bracket.f2d without *, and the .f2d kept the arc length dimension`;
        });

        await recordStep('Viewports on the sheets are named in the question and come back', 'Output > + Viewport ×2 > Ctrl+Shift+S > DWG > reopen', 'Synthetic sheet with 2 viewports', async () => {
          await page.getByTestId('ribbon-new').click();
          await h.drawLinearDimension();
          // Two viewports on the A3 sheet, placed with the mouse (same paper mapping as Suite 08 mview_position).
          for (const [x, y] of [[34, 221], [236, 221]]) {
            await clickRibbonTab(page, 'Output');
            await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MVIEW"]').click();
            await waitRaf(page);
            const box = await page.getByTestId('cad-scene-canvas').boundingBox();
            for (const [px, py] of [paperPoint(box, 1, x, y), paperPoint(box, 1, x + 84, y - 110)]) {
              await page.mouse.click(Math.round(px), Math.round(py));
              await waitRaf(page);
            }
          }
          const viewports = async () => (await getActiveDoc(page)).layouts.reduce((n, l) => n + (l.viewports?.length ?? 0), 0);
          assert(await viewports() === 2, `Two MVIEW placements must give 2 viewports, found ${await viewports()}`);
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('Sheets');
          await page.getByTestId('save-as-fmt-dwg').click();
          const from = h.downloads.length;
          await page.getByTestId('save-as-confirm-btn').click();
          await h.question.waitFor({ timeout: 8000 });
          const text = await h.question.innerText();
          assert(/2 viewports on the sheets/.test(text) && /other CAD programs/i.test(text),
            `The question must name the 2 sheet viewports that other programs will not show, got "${text.slice(0, 500)}"`);
          await page.getByTestId('confirm-dialog-secondary').click();
          const [saved] = await h.takeDownloads(from, 1);
          assert(saved.name === 'Sheets.dwg', `Save As downloaded "${saved.name}"`);
          await h.openFile(saved.file);
          const after = await viewports();
          assert(after === 2, `Reopened in Desk2D the DWG must give the 2 viewports back, found ${after}`);
          return `The question named the 2 sheet viewports: "${text.split('\n').find((l) => /viewports/.test(l))?.slice(0, 200)}"; reopening ${saved.name} gave ${after} viewports back`;
        });

        await recordStep('The command line never asks', 'SAVE', 'Lossy DWG tab', async () => {
          await h.openFile(bracketDwg);
          await h.drawArcLengthDimension();
          seen = await h.noticeCount();
          const from = h.downloads.length;
          await submitCli(page, 'SAVE');
          const [saved] = await h.takeDownloads(from, 1);
          assert(saved.name === 'Bracket.dwg', `SAVE on the command line saved "${saved.name}"`);
          assert(!/Save as DWG\?/.test(await h.question.innerText().catch(() => '')), 'The command line must never ask');
          const notice = await h.noticesSince(seen);
          assert(/arc length/i.test(notice), `SAVE must still warn about the loss, got "${notice.slice(0, 300)}"`);
          assert(!guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
          return 'SAVE on the command line saved Bracket.dwg without a question and named the loss in the notice';
        });
      } finally {
        await context.close();
      }

      // ---- Browser with a file picker (simulated; the browser writes a real file in its private storage) ----
      const picker = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      try {
        const page = picker.page;
        await page.evaluate(() => {
          window.__pickerCalls = [];
          // The user keeps the suggested name, or types the next name queued in __pickNames.
          window.__pickNames = [];
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => {
              window.__pickerCalls.push(suggestedName);
              const root = await navigator.storage.getDirectory();
              return root.getFileHandle(window.__pickNames.shift() ?? suggestedName, { create: true });
            },
          });
        });
        const h = helpers(page);
        const pickedSize = (name) => page.evaluate(async (n) => {
          const root = await navigator.storage.getDirectory();
          return (await (await root.getFileHandle(n)).getFile()).size;
        }, name);
        const pickerCalls = () => page.evaluate(() => window.__pickerCalls.slice());
        const pickedHash = (name) => page.evaluate(async (n) => {
          const root = await navigator.storage.getDirectory();
          const buf = await (await (await root.getFileHandle(n)).getFile()).arrayBuffer();
          return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
        }, name);

        await recordStep('Ctrl+S in a new DWG tab uses the file picker', 'Settings > DWG > + New > Dim > Ctrl+S', 'Browser with a file picker', async () => {
          // The user made DWG the default type for new drawings, so the new tab is a .dwg tab.
          await page.locator('[data-testid="ribbon-settings"]').click();
          const select = page.locator('label', { hasText: 'Default New Drawing File Type' }).locator('select');
          await select.waitFor({ timeout: 4000 });
          await select.selectOption('dwg');
          await page.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          await page.getByTestId('ribbon-new').click();
          const tab = await h.title();
          assert(/^Drawing\d+\.dwg/.test(tab), `The new tab must be a .dwg tab, got "${tab}"`);
          await h.drawLinearDimension();
          const from = h.downloads.length;
          await h.ctrlS();
          await page.waitForFunction(() => window.__pickerCalls.length === 1, null, { timeout: 8000 });
          await page.waitForTimeout(800);
          assert(h.downloads.length === from, 'Ctrl+S in a DWG tab must not fall back to a download when the browser has a file picker');
          assert(!/Save as DWG\?/.test(await h.question.innerText().catch(() => '')), 'Nothing is lost, so no question');
          const [name] = await pickerCalls();
          assert(/^Drawing\d+\.dwg$/.test(name), `The picker must suggest the tab's DWG name, got "${name}"`);
          const size = await pickedSize(name);
          assert(size > 1000, `The picked DWG file must hold the drawing, got ${size} bytes`);
          await page.waitForFunction(() => !(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('*'), null, { timeout: 6000 });
          // The tab is now bound to that file: the next Ctrl+S writes it again without asking where.
          await h.drawLinearDimension(-30);
          await h.ctrlS();
          await page.waitForFunction(() => !(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('*'), null, { timeout: 8000 });
          assert((await pickerCalls()).length === 1 && h.downloads.length === from, 'The second Ctrl+S must write the same file, without a picker or a download');
          const again = await pickedSize(name);
          assert(again > size, `The second Ctrl+S must write the larger drawing, got ${again} bytes after ${size}`);
          return `Ctrl+S opened the file picker for ${name} (${size} bytes), cleared the *, and the next Ctrl+S wrote the same file (${again} bytes); no download`;
        });

        await recordStep('After the question, a lossy DWG save updates the drawing\'s own file', 'Arc > Arc Len > Ctrl+S > Save as DWG > Ctrl+S', 'Browser with a file picker', async () => {
          // User Test r2 N1: the user agreed to what DWG loses, so the DWG they saved earlier is updated, not refused.
          await h.drawArcLengthDimension();
          const [name] = await pickerCalls();
          const size = await pickedSize(name);
          const from = h.downloads.length;
          await h.ctrlS();
          await h.question.waitFor({ timeout: 6000 });
          await page.getByTestId('confirm-dialog-secondary').click();
          await waitForPageCondition(page, async ([n, s]) => {
            const root = await navigator.storage.getDirectory();
            return (await (await root.getFileHandle(n)).getFile()).size !== s;
          }, [name, size], { timeout: 8000 });
          await page.waitForTimeout(800);
          assert((await pickerCalls()).length === 1 && h.downloads.length === from, 'The DWG must replace its own file without a picker or a download');
          const lossy = await pickedSize(name);
          assert((await h.title()).includes('*'), 'A lossy DWG keeps the tab marked unsaved until it is saved as .f2d');
          const notice = await page.getByTestId('file-notice').innerText().catch(() => '');
          assert(!/protected|new file name/i.test(notice), `The user's own file must not be refused, got "${notice.slice(0, 300)}"`);
          // The question is not asked again, and the next Ctrl+S updates the same file again.
          await h.drawLinearDimension(-60);
          await h.ctrlS();
          await waitForPageCondition(page, async ([n, s]) => {
            const root = await navigator.storage.getDirectory();
            return (await (await root.getFileHandle(n)).getFile()).size !== s;
          }, [name, lossy], { timeout: 8000 });
          assert(!/Save as DWG\?/.test(await h.question.innerText().catch(() => '')), 'The question is asked only once per drawing');
          assert((await pickerCalls()).length === 1 && h.downloads.length === from, 'The second lossy Ctrl+S must update the same file');
          assert(!picker.guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
          return `After Save as DWG, ${name} was updated in place (${size} → ${lossy} → ${await pickedSize(name)} bytes) with no picker or download; the tab kept its *`;
        });

        await recordStep('A DWG from a file is never replaced; Ctrl+S goes to a new file, which the next Ctrl+S updates', 'Open DWG > Dim > Ctrl+S > keep name > Ctrl+S > new name > Dim > Ctrl+S', 'Browser with a file picker', async () => {
          // The original sits where the picker opens; the browser cannot tell it is the opened file (Open button).
          const original = fs.readFileSync(bracketDwg);
          await page.evaluate(async (bytes) => {
            const root = await navigator.storage.getDirectory();
            const w = await (await root.getFileHandle('Bracket.dwg', { create: true })).createWritable();
            await w.write(new Uint8Array(bytes));
            await w.close();
          }, Array.from(original));
          assert(await pickedHash('Bracket.dwg') === sha256(original), 'The original must be in place before the test');
          assert(original.subarray(0, 6).toString() === 'AC1015', 'The original is an R2000 (AC1015) DWG');
          await h.openFile(bracketDwg);
          await h.addDimensionToOpened(-30);
          const calls = (await pickerCalls()).length;
          let seen = await h.noticeCount();
          await h.ctrlS();
          await page.waitForFunction((n) => window.__pickerCalls.length === n + 1, calls, { timeout: 8000 });
          await page.waitForTimeout(1200);
          let notice = await h.noticesSince(seen);
          assert(/original file is protected/.test(notice) && /Choose a new name/.test(notice), `Ctrl+S must say the original is protected, got "${notice.slice(0, 400)}"`);
          assert(await pickedHash('Bracket.dwg') === sha256(original), 'Keeping the suggested name must leave the original byte for byte unchanged');
          assert((await h.title()).includes('*'), 'Picker: nothing was saved, so the tab stays marked *');
          // The user picks a new name: the drawing is saved there and the tab shows that file.
          seen = await h.noticeCount();
          await page.evaluate(() => window.__pickNames.push('Bracket-new.dwg'));
          await h.ctrlS();
          await page.waitForFunction(() => {
            const t = document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '';
            return t.startsWith('Bracket-new.dwg') && !t.includes('*');
          }, null, { timeout: 8000 });
          await page.waitForTimeout(600);
          notice = await h.noticesSince(seen);
          assert(FOREIGN.test(notice) && ORIGINAL_KEPT.test(notice), `The first save must say what the new DWG lacks, got "${notice.slice(0, 500)}"`);
          const first = await pickedSize('Bracket-new.dwg');
          assert(first > 1000, `Bracket-new.dwg must hold the drawing, got ${first} bytes`);
          // The new file is the drawing's own file now: the next Ctrl+S updates it without asking.
          seen = await h.noticeCount();
          await h.addDimensionToOpened(-60);
          await h.ctrlS();
          await waitForPageCondition(page, async (s) => {
            const root = await navigator.storage.getDirectory();
            return (await (await root.getFileHandle('Bracket-new.dwg')).getFile()).size !== s;
          }, first, { timeout: 8000 });
          await page.waitForFunction(() => !(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('*'), null, { timeout: 6000 });
          assert((await pickerCalls()).length === calls + 2, 'The next Ctrl+S must update Bracket-new.dwg without the file picker');
          assert(!FOREIGN.test(await h.noticesSince(seen)), 'What the new DWG lacks is said once per drawing');
          assert(await pickedHash('Bracket.dwg') === sha256(original), 'The original must still be byte for byte unchanged');
          assert(!picker.guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
          return `Bracket.dwg (AC1015, ${original.length} bytes) stayed byte for byte unchanged; the new name got ${first} bytes, the tab became Bracket-new.dwg, and the next Ctrl+S updated it (${await pickedSize('Bracket-new.dwg')} bytes) with no picker`;
        });
      } finally {
        await picker.context.close();
      }

      // ---- Desktop app (a stand-in for the desktop host with the same save rules as drawing_sink) ----
      const desk = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      try {
        const page = desk.page;
        await page.evaluate(() => {
          const files = window.__deskFiles = new Map();
          const remembered = new Map();
          const origins = new Map();
          window.__deskDialogs = [];
          window.__deskDialogPaths = [];
          window.__deskOpenPath = '';
          // The desktop app learns where an opened file lives (WebView2 hands the file to the host).
          window.chrome = { webview: { postMessageWithAdditionalObjects: (msg) => origins.set(msg.split(':')[1], window.__deskOpenPath) } };
          const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          window.__TAURI_INTERNALS__ = {
            invoke: async (cmd, args = {}) => {
              // Binds an opened drawing to its file when the host's copy has exactly the bytes the page parsed.
              if (cmd === 'bind_open_drawing') {
                const path = origins.get(args.id);
                const file = path && files.get(path);
                if (!file || file.length > 4 << 20) return false;
                const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', file)), (x) => x.toString(16).padStart(2, '0')).join('');
                if (args.hashes?.length !== 1 || args.hashes[0] !== hash) return false;
                remembered.set(args.id, path);
                return true;
              }
              if (cmd !== 'save_exported_file') return null;
              let path;
              if (args.directKey && !args.saveCopy) {
                path = remembered.get(args.directKey);
                if (!path || !files.has(path)) throw new Error('The file changed outside Desk2D. Use Save As to save a separate copy.');
              } else {
                // The Save dialog opens in the original's folder with the suggested name; the user may type another.
                const dir = (origins.get(args.originId) || 'C:/Drawings/x').replace(/[^/]*$/, '');
                window.__deskDialogs.push(args.filename);
                path = window.__deskDialogPaths.shift() ?? dir + args.filename;
              }
              if (files.has(path) && (args.saveCopy || args.newFileOnly)) {
                throw new Error('Choose a new file name for the copy. Existing drawings are protected.');
              }
              files.set(path, bytes(args.dataBase64));
              if (args.rememberKey && !args.saveCopy) remembered.set(args.rememberKey, path);
              return { saved: true, path };
            },
          };
        });
        const h = helpers(page);
        const deskHash = (p) => page.evaluate(async (path) => {
          const f = window.__deskFiles.get(path);
          return f ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', f)), (b) => b.toString(16).padStart(2, '0')).join('') : '';
        }, p);
        const deskSize = (p) => page.evaluate((path) => window.__deskFiles.get(path)?.length ?? 0, p);
        const dialogs = () => page.evaluate(() => window.__deskDialogs.length);

        await recordStep('Desktop: a DWG from another program stays byte for byte unchanged; the new file is updated', 'Open DWG > Dim > Ctrl+S > keep name > Ctrl+S > new name > Dim > Ctrl+S', 'Desktop app', async () => {
          const original = fs.readFileSync(bracketDwg);
          const at = 'C:/Drawings/Bracket.dwg';
          await page.evaluate(([p, b]) => { window.__deskFiles.set(p, new Uint8Array(b)); window.__deskOpenPath = p; }, [at, Array.from(original)]);
          await h.openFile(bracketDwg);
          await h.addDimensionToOpened(-30);
          let seen = await h.noticeCount();
          await h.ctrlS();
          await page.waitForFunction(() => window.__deskDialogs.length === 1, null, { timeout: 8000 });
          await page.waitForTimeout(1200);
          let notice = await h.noticesSince(seen);
          assert(/original file is protected/.test(notice), `Ctrl+S must say the original is protected, got "${notice.slice(0, 400)}"`);
          assert(/Existing drawings are protected|new file name/i.test(notice), `Keeping the name must be refused, got "${notice.slice(0, 400)}"`);
          assert(await deskHash(at) === sha256(original), 'Keeping the suggested name must leave the original byte for byte unchanged');
          assert((await h.title()).includes('*'), 'Desktop: nothing was saved, so the tab stays marked *');
          seen = await h.noticeCount();
          await page.evaluate(() => window.__deskDialogPaths.push('C:/Drawings/Bracket-2.dwg'));
          await h.ctrlS();
          await page.waitForFunction(() => {
            const t = document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '';
            return t.startsWith('Bracket-2.dwg') && !t.includes('*');
          }, null, { timeout: 8000 });
          await page.waitForTimeout(600);
          notice = await h.noticesSince(seen);
          assert(FOREIGN.test(notice) && ORIGINAL_KEPT.test(notice), `The first save must say what the new DWG lacks, got "${notice.slice(0, 500)}"`);
          const first = await deskSize('C:/Drawings/Bracket-2.dwg');
          assert(first > 1000, `Bracket-2.dwg must hold the drawing, got ${first} bytes`);
          await h.addDimensionToOpened(-60);
          await h.ctrlS();
          await page.waitForFunction(([p, s]) => (window.__deskFiles.get(p)?.length ?? 0) !== s, ['C:/Drawings/Bracket-2.dwg', first], { timeout: 8000 });
          await page.waitForFunction(() => !(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('*'), null, { timeout: 6000 });
          assert(await dialogs() === 2, 'The next Ctrl+S must update Bracket-2.dwg without a Save dialog');
          assert(await deskHash(at) === sha256(original), 'The original must still be byte for byte unchanged');
          return `Bracket.dwg (AC1015) stayed byte for byte unchanged; Bracket-2.dwg got ${first} bytes and the next Ctrl+S updated it (${await deskSize('C:/Drawings/Bracket-2.dwg')} bytes) without a dialog`;
        });

        await recordStep('Desktop: a DWG Desk2D saved itself is updated by the next Ctrl+S', 'Settings > DWG > + New > Dim > Ctrl+S > Dim > Ctrl+S', 'Desktop app', async () => {
          await page.locator('[data-testid="ribbon-settings"]').click();
          const select = page.locator('label', { hasText: 'Default New Drawing File Type' }).locator('select');
          await select.waitFor({ timeout: 4000 });
          await select.selectOption('dwg');
          await page.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          await page.getByTestId('ribbon-new').click();
          const tab = (await h.title()).match(/^[^\s*]+\.dwg/)?.[0] ?? '';
          assert(/^Drawing\d+\.dwg$/.test(tab), `The new tab must be a .dwg tab, got "${await h.title()}"`);
          await h.drawLinearDimension();
          const before = await dialogs();
          await h.ctrlS();
          await page.waitForFunction((n) => window.__deskDialogs.length === n + 1, before, { timeout: 8000 });
          await page.waitForFunction(() => !(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes('*'), null, { timeout: 8000 });
          const at = 'C:/Drawings/' + tab;
          const size = await deskSize(at);
          assert(size > 1000, `Ctrl+S must write ${at}, got ${size} bytes`);
          await h.drawLinearDimension(-30);
          await h.ctrlS();
          await page.waitForFunction(([p, s]) => (window.__deskFiles.get(p)?.length ?? 0) !== s, [at, size], { timeout: 8000 });
          assert(await dialogs() === before + 1, 'The second Ctrl+S must update the same file without a Save dialog');
          assert(!desk.guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
          return `Ctrl+S wrote ${tab} (${size} bytes) and the next Ctrl+S updated it (${await deskSize(at)} bytes) without a dialog`;
        });
      } finally {
        await desk.context.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
