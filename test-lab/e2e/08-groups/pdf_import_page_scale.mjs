// Suite 08 · 8.G[pdf_import_page_scale] — pdf-import-side-01: a plan drawn at 1:50 comes in from a PDF at its real
// size. The user picks the page (or all pages side by side) and the drawing scale in a small window (Enter imports,
// Esc cancels); a labelled drawing scale is suggested. Unclear scales require a manual choice and the window says
// so. The notice after the import names page and scale and has a Calibrate Scale button; PDFATTACH and IMAGEATTACH
// point to it as well, and after calibrating the view shows the drawing. All PDFs are synthetic and built here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MM = 72 / 25.4;
const pt = (mm) => (mm * MM).toFixed(4);
const text = (x, y, size, s) => `BT /F1 ${size} Tf ${pt(x)} ${pt(y)} Td (${s}) Tj ET`;

/** A small PDF writer: Helvetica as /F1 on every A3 page, an xref table, optional /Encrypt. */
function buildPdf(contents, { encrypt = false, cropBox = '' } = {}) {
  const objs = ['', ''];
  const add = (b) => objs.push(b);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const c of contents) {
    add(`<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
    const s = objs.length;
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(420)} ${pt(297)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${s} 0 R >>`);
    kids.push(objs.length);
  }
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} ${cropBox} >>`;
  if (encrypt) add('<< /Filter /Standard /V 1 /R 2 /O (xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx) /U (xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx) /P -4 >>');
  let out = '%PDF-1.7\n';
  const offs = [];
  objs.forEach((b, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${encrypt ? ` /Encrypt ${objs.length} 0 R /ID [<00> <00>]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Page 1: a 9000 mm wall at 1:50 (180 mm from (40, 40) to (220, 40)), a dashed line and the title-block texts. */
const planPage = (titles) => [
  '0 0 0 RG 0.7 w',
  `${pt(40)} ${pt(40)} m ${pt(220)} ${pt(40)} l S`,
  `[${pt(6)} ${pt(3)}] 0 d ${pt(40)} ${pt(80)} m ${pt(140)} ${pt(80)} l S [] 0 d`,
  ...titles.map((s, i) => text(320, 30 - i * 6, 10, s)),
  text(40, 260, 14, 'GROUND FLOOR PLAN'),
].join('\n');
/** Page 2: a 50 x 50 mm detail square. */
const detailPage = () => [`${pt(40)} ${pt(40)} ${pt(50)} ${pt(50)} re S`, text(40, 100, 10, 'DETAIL PAGE 2')].join('\n');

const wall = (doc) => Math.max(...doc.entities.filter((e) => e.type === 'line').map((e) => Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y)));

export default {
  id: 'pdf_import_page_scale',
  title: 'PDF import: choose page and scale (1:50 plan in true size, also in m and in), Esc cancels, scale suggestion never guesses, Calibrate Scale from the notice',
  commands: ['PDFIMPORT', 'OPEN', 'CALIBRATE', 'PDFATTACH', 'IMAGEATTACH', 'UNITS'],
  async run(ctx) {
    const { assert, submitCli, recordStep, clickRibbonTab, clickRibbonTool, waitRaf, worldToPagePoint, inspectOpenModalForDeadEnd } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-pdf-import-'));
    const write = (name, bytes) => { const f = path.join(tmp, name); fs.writeFileSync(f, bytes); return f; };
    const plan = write('plan-2pages.pdf', buildPdf([planPage(['SCALE 1:50 100% PRINT SIZE', 'DRAWN 2026-12-26 11:50']), detailPage()]));
    const mixed = write('plan-mixed.pdf', buildPdf([planPage(['SCALE 1:50', 'SCALE 1:20'])]));
    const bare = write('plan-bare.pdf', buildPdf([planPage(['1:50'])]));
    const clock = write('plan-clock.pdf', buildPdf([planPage(['PRINTED 11:50', 'kl. 1:50'])]));
    const locked = write('locked.pdf', buildPdf([planPage(['SCALE 1:50'])], { encrypt: true }));
    const blank = write('scan-only.pdf', buildPdf(['']));
    const many = write('many-pages.pdf', buildPdf(Array.from({ length: 60 }, () => detailPage())));
    const doc = () => ctx.getActiveDoc(page);
    const dialog = page.getByTestId('pdf-import-dialog');
    const notice = page.getByTestId('file-notice');
    const tabs = () => page.locator('.doc-tab').count();
    const history = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const importPdf = async (file) => {
      await page.keyboard.press('Escape');
      await clickRibbonTab(page, 'Insert');
      const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
      await clickRibbonTool(page, /^PDF Import$/);
      await (await chooser).setFiles(file);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('PDF import window', 'Insert > PDF Import (0 selection) > plan-2pages.pdf', 'Window asks page and scale; 1:50 from the PDF is suggested', async () => {
        const before = await tabs();
        await importPdf(plan);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        const deadEnd = await inspectOpenModalForDeadEnd(page);
        assert(!deadEnd.deadEnd, `The import window must not be a dead end: ${JSON.stringify(deadEnd)}`);
        const options = await page.getByTestId('pdf-import-page').locator('option').allTextContents();
        assert(options.length === 3 && /^Page 1 \(420 × 297 mm\)$/.test(options[0]) && options[2] === 'All pages side by side',
          `Pages offered: ${JSON.stringify(options)}`);
        assert(await page.getByTestId('pdf-import-scale').inputValue() === '50', 'The 1:50 written in the PDF must be suggested');
        const note = page.getByTestId('pdf-import-scale-note');
        assert(await note.getAttribute('data-status') === 'found' && /The PDF says 1:50\. Check a known length/.test(await note.innerText()),
          `The window must say where 1:50 comes from: "${await note.innerText()}"`);
        assert(await tabs() === before, 'Nothing may be imported before the user confirms');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 15000 });
        await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length >= n, before, { timeout: 15000 });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.startsWith('plan-2pages'), null, { timeout: 15000 });
        const d = await doc();
        const w = wall(d);
        assert(Math.abs(w - 9000) <= 0.5, `The 9000 mm wall must measure 9000 ± 0.5 mm, got ${w}`);
        assert(!d.entities.some((e) => e.type === 'text' && e.text === 'DETAIL PAGE 2'), 'Only page 1 may be imported');
        assert(/PDFIMPORT: Imported "plan-2pages\.pdf" \(1 page, /.test(await history()), 'The history counts the imported page, not every page in the file');
        const dashed = d.entities.find((e) => e.type === 'line' && e.linetype !== 'CONTINUOUS');
        assert(dashed && Math.abs(dashed.ltscale - 50) < 1e-9, `The dashes must follow the scale (ltscale 50), got ${dashed?.ltscale}`);
        const shown = await notice.innerText();
        assert(/Imported page 1 of plan-2pages\.pdf at 1:50\./.test(shown) && /Calibrate Scale/.test(shown), `Notice: "${shown}"`);
        assert(await page.getByTestId('file-notice-calibrate').isVisible(), 'The notice must have a Calibrate Scale button');
        // The scale is part of the import: Undo has no half-scaled step to go back to.
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(Math.abs(wall(await doc()) - 9000) <= 0.5, 'Undo must not leave the plan at paper size');
        // UT R2: the notice stays until it is closed, and Esc in the drawing closes it.
        await page.mouse.move(640, 400);
        await page.keyboard.press('Escape');
        await notice.waitFor({ state: 'hidden', timeout: 3000 });
        return `Wall ${w.toFixed(3)} mm, page 2 left out, dashes ×50, notice "${shown.slice(0, 70)}…"`;
      });

      await recordStep('Esc cancels', 'Insert > PDF Import > Esc', 'Nothing imported, history says so', async () => {
        const before = await tabs();
        await importPdf(plan);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await page.waitForTimeout(200);
        assert(await tabs() === before, 'Esc must not import');
        assert(/PDFIMPORT: "plan-2pages\.pdf" was not imported \(cancelled\)\./.test(await history()), 'History must say it was cancelled');
        return 'Esc closed the window, no tab added';
      });

      await recordStep('Page 2 at another scale', 'Window: page 2, Other scale 1:20', 'Only page 2, at its own place, 50 mm square becomes 1000 mm', async () => {
        await importPdf(plan);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        await page.getByTestId('pdf-import-page').selectOption('2');
        await page.waitForFunction(() => document.querySelector('[data-testid="pdf-import-scale-note"]')?.getAttribute('data-status') === 'none', null, { timeout: 10000 });
        await page.getByTestId('pdf-import-scale').selectOption('other');
        await page.getByTestId('pdf-import-scale-custom').fill('20');
        assert(/Size in the drawing: 8400 × 5940 mm/.test(await page.getByTestId('pdf-import-size').innerText()), 'The size at 1:20 must be shown');
        await page.getByTestId('pdf-import-ok').click();
        await dialog.waitFor({ state: 'hidden', timeout: 15000 });
        await page.waitForFunction(() => /Imported page 2 of/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 15000 });
        const d = await doc();
        const sq = d.entities.find((e) => e.type === 'polyline');
        const xs = sq.vertices.map((v) => v.x);
        assert(Math.abs(Math.max(...xs) - Math.min(...xs) - 1000) < 0.5 && Math.abs(Math.min(...xs) - 800) < 0.5,
          `The detail must be 1000 mm wide at x = 800, got ${Math.min(...xs)}..${Math.max(...xs)}`);
        assert(/at 1:20\./.test(await notice.innerText()), 'The notice must name 1:20');
        return 'Page 2 only, square 1000 mm at x = 800';
      });

      await recordStep('Calibrate from the notice', 'Import at 1:1 > notice > Calibrate Scale > two wall ends > 9000 > Apply', 'Wall 9000 mm, whole drawing in view, one Undo back', async () => {
        await importPdf(plan);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        await page.getByTestId('pdf-import-scale').selectOption('1');
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden', timeout: 15000 });
        await page.waitForFunction(() => /at 1:1\./.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 15000 });
        assert(Math.abs(wall(await doc()) - 180) < 0.01, 'At 1:1 the wall is 180 mm on paper');
        await page.getByTestId('file-notice-calibrate').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CALIBRATE', null, { timeout: 5000 });
        await clickWorld(40, 40);
        await clickWorld(220, 40);
        await submitCli(page, '9000');
        await page.locator('button').filter({ hasText: /^Apply$/ }).first().click();
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.entities.some((e) => e.type === 'line' && Math.abs(Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) - 9000) < 0.5);
        }, null, { timeout: 8000 });
        await waitRaf(page);
        // The view shows the whole drawing after the scale changed (it grew 50 times around the first point).
        const ends = await page.evaluate(() => {
          const h = window.__DESK2D_TEST__;
          const r = document.querySelector('[data-testid="cad-scene-canvas"]').getBoundingClientRect();
          return { a: h.worldToScreen(40, 40, 0), b: h.worldToScreen(40 + 9000, 40, 0), w: r.width, h: r.height };
        });
        assert(ends.a.x >= 0 && ends.b.x <= ends.w && ends.a.y >= 0 && ends.a.y <= ends.h, `The calibrated wall must be in view: ${JSON.stringify(ends)}`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.entities.some((e) => e.type === 'line' && Math.abs(Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) - 180) < 0.01);
        }, null, { timeout: 5000 });
        return 'Calibrated 180 → 9000 mm from the notice, wall in view, one Undo back to 180';
      });

      for (const [factor, grade] of [[40, 'FALL 1:50'], [48, 'SLOPE 1:20']]) {
        await recordStep('Drawing scale ' + factor, 'Import a 100 mm line and press Enter', 'Only the labelled scale sets the length', async () => {
          const name = 'graded-plan-' + factor;
          const content = [
            `0 0 m ${pt(100)} 0 l S`, text(20, 20, 10, 'SCALE 1:' + factor),
            text(20, 40, 10, grade), text(20, 60, 10, factor * 100 + ' mm'),
          ].join('\n');
          await importPdf(write(name + '.pdf', buildPdf([content])));
          await dialog.waitFor({ state: 'visible', timeout: 15000 });
          assert(await page.getByTestId('pdf-import-scale-custom').inputValue() === String(factor), 'Custom scale must match the label');
          await page.keyboard.press('Enter');
          await page.waitForFunction((id) => window.__DESK2D_TEST__.getStateSummary().activeTabName.startsWith(id), name, { timeout: 15000 });
          const length = wall(await doc());
          assert(Math.abs(length - factor * 100) < 0.01, 'Unexpected length ' + length);
          return length.toFixed(2) + ' mm';
        });
      }

      for (const [units, factor, eps] of [['m', 1000, 0.5 / 1000], ['in', 25.4, 0.5 / 25.4]]) {
        await recordStep(`True size in ${units}`, `UNITS ${units} > PDF Import at 1:50`, `9000 mm wall in a drawing in ${units}`, async () => {
          await page.keyboard.press('Escape');
          await page.locator('[data-testid="ribbon-new"]').click();
          await submitCli(page, 'UNITS');
          await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 5000 });
          await page.getByTestId('settings-units-select').selectOption(units);
          await page.locator('.modal-card .btn-primary').click();
          await page.locator('.modal-card').waitFor({ state: 'hidden', timeout: 5000 });
          await importPdf(plan);
          await dialog.waitFor({ state: 'visible', timeout: 15000 });
          assert(new RegExp(`In this drawing: [\\d.]+ × [\\d.]+ ${units}`).test(await page.getByTestId('pdf-import-size').innerText()),
            'The window must show the size in the drawing units');
          await page.keyboard.press('Enter');
          await dialog.waitFor({ state: 'hidden', timeout: 15000 });
          await page.waitForFunction((u) => {
            const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
            return d.settings.units === u && d.entities.length > 0;
          }, units, { timeout: 15000 });
          const w = wall(await doc());
          assert(Math.abs(w - 9000 / factor) <= eps, `In ${units} the wall must be ${9000 / factor}, got ${w}`);
          return `Wall ${w.toFixed(4)} ${units} = ${(w * factor).toFixed(3)} mm`;
        });
      }

      await recordStep('Never a silent guess', 'Try Enter on mixed scales and a bare ratio', 'A scale must be chosen first', async () => {
        const note = page.getByTestId('pdf-import-scale-note');
        const list = page.getByTestId('pdf-import-scale');
        const ok = page.getByTestId('pdf-import-ok');
        for (const [file, status] of [[mixed, 'several'], [bare, 'uncertain']]) {
          await importPdf(file);
          await dialog.waitFor({ state: 'visible', timeout: 15000 });
          assert(await list.inputValue() === '' && await note.getAttribute('data-status') === status
            && /uncertain.*check a known length/.test(await note.innerText()), 'Missing warning: ' + await note.innerText());
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert(await dialog.isVisible() && await ok.isDisabled(), 'Enter must wait for an explicit choice');
          await list.selectOption('1');
          assert(await ok.isEnabled(), 'Explicit 1:1 must be allowed');
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        }
        await importPdf(clock);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        assert(await page.getByTestId('pdf-import-scale').inputValue() === '1' && await note.getAttribute('data-status') === 'none',
          `Clock times must not be read as a scale: "${await note.innerText()}"`);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        return 'Several scales or one bare ratio → explicit choice; 11:50 and "kl. 1:50" → no scale';
      });

      await recordStep('Clear messages', 'Password PDF, PDF without vectors, PDF with 60 pages', 'Clear message, nothing hangs', async () => {
        const before = await tabs();
        await importPdf(locked);
        await page.waitForFunction(() => /protected with a password/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 10000 });
        assert(await dialog.count() === 0 && await tabs() === before, 'A password PDF opens no window and no tab');
        // pdf-import-side-02: an ordinary notice still hides after 7 s (only Calibrate Scale, Export sheets only and the
        // out-of-date kerf notice stay). Waited for, not timed to the millisecond.
        const shownAt = Date.now();
        await page.waitForFunction(() => !/protected with a password/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 15000 });
        const hidMs = Date.now() - shownAt;
        assert(hidMs > 5000, `The password notice must stay readable for about 7 s, it hid after ${hidMs} ms`);
        await importPdf(blank);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        const note = page.getByTestId('pdf-import-scale-note');
        assert(await note.getAttribute('data-status') === 'empty' && /no lines or text/.test(await note.innerText()), 'An empty page must be said');
        assert(await page.getByTestId('pdf-import-ok').count() === 0 && await page.getByTestId('pdf-import-cancel').innerText() === 'Close',
          'An empty PDF offers Close only');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        const t0 = Date.now();
        await importPdf(many);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        const openMs = Date.now() - t0;
        assert(/This PDF has 60 pages\. Choose the page to import\./.test(await page.getByTestId('pdf-import-many-pages').innerText()), 'Many pages must be said');
        const options = await page.getByTestId('pdf-import-page').locator('option').allTextContents();
        assert(options.length === 60 && !options.includes('All pages side by side'), `60 pages, no "All pages": ${options.length}`);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        assert(await tabs() === before, 'Nothing imported');
        return `Password: notice, hid after ${Math.round(hidMs / 100) / 10} s; empty: Close only; 60 pages: window in ${openMs} ms without "All pages"`;
      });

      await recordStep('Cropped sheet', 'Insert > PDF Import > 1:1', 'Only the visible 50.8 mm of the line remains', async () => {
        const cropped = write('cropped.pdf', buildPdf(['36 90 m 324 90 l S 0 60 m 72 60 l S'], { cropBox: '/CropBox [108 0 252 180]' }));
        await importPdf(cropped);
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        await page.getByTestId('pdf-import-scale').selectOption('1');
        await page.getByTestId('pdf-import-ok').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.startsWith('cropped'), null, { timeout: 15000 });
        const { entities, settings } = await doc();
        const [line] = entities;
        // The last UNITS step selected inches. Cropping precedes the unit conversion.
        assert(settings.units === 'in', `Expected inches, got ${settings.units}`);
        assert(entities.length === 1 && line.type === 'line' && Math.abs(line.p1.x) < 1e-6 && Math.abs(line.p2.x - 2) < 1e-6 &&
          Math.abs(line.p1.y - 1.25) < 1e-6 && Math.abs(line.p2.y - 1.25) < 1e-6,
          `Expected one line from 0 to 2 inches at y=1.25, got ${JSON.stringify(entities)}`);
        return `Visible line from ${line.p1.x} to ${line.p2.x} in (50.8 mm)`;
      });

      await recordStep('Underlays point to the calibration', 'Insert > PDF Attach, Insert > Image > notice > Calibrate Scale', 'One click starts CALIBRATE on the underlay', async () => {
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="ribbon-new"]').click();
        await clickRibbonTab(page, 'Insert');
        const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
        await clickRibbonTool(page, /^PDF Attach$/);
        await (await chooser).setFiles(plan);
        await page.waitForFunction((cmd) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === cmd, 'PDFATTACH', { timeout: 15000 });
        await submitCli(page, '');
        assert(!(await page.getByTestId('file-notice-calibrate').isVisible()), 'Calibration must wait until the width is confirmed');
        await submitCli(page, '');
        await page.waitForFunction(() => /as an underlay at paper size \(1:1\)/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 15000 });
        // UT R1: other notices hide after 7 s; this one keeps its Calibrate Scale button until the user closes it.
        await page.waitForTimeout(7600);
        assert(await page.getByTestId('file-notice-calibrate').isVisible(), 'The Calibrate Scale notice must stay after 7 s');
        await page.getByTestId('file-notice-calibrate').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CALIBRATE', null, { timeout: 5000 });
        const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(sel === 1, `The underlay must be what is calibrated, selected ${sel}`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        const png = await page.evaluate(() => {
          const c = document.createElement('canvas');
          c.width = 400; c.height = 300;
          const g = c.getContext('2d');
          g.fillStyle = '#eee'; g.fillRect(0, 0, 400, 300); g.strokeRect(50, 50, 300, 200);
          return c.toDataURL('image/png').split(',')[1];
        });
        const pic = write('scan.png', Buffer.from(png, 'base64'));
        await clickRibbonTab(page, 'Insert');
        const chooser2 = page.waitForEvent('filechooser', { timeout: 8000 });
        await clickRibbonTool(page, /^Image$/);
        await (await chooser2).setFiles(pic);
        await page.waitForFunction((cmd) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === cmd, 'IMAGEATTACH', { timeout: 15000 });
        await submitCli(page, '');
        assert(!(await page.getByTestId('file-notice-calibrate').isVisible()), 'Calibration must wait until the width is confirmed');
        await submitCli(page, '');
        await page.waitForFunction(() => /Placed the picture scan\.png/.test(document.querySelector('[data-testid="file-notice"]')?.textContent ?? ''), null, { timeout: 10000 });
        await page.getByTestId('file-notice-calibrate').click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'CALIBRATE', null, { timeout: 5000 });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        // The name is the same in the Ribbon and on the command list, not "PowerScale".
        await clickRibbonTab(page, 'Home');
        assert(await page.getByTestId('ribbon-powerscale').count() > 0, 'The Calibrate Scale slide-out is on Home');
        const ribbonText = (await page.locator('.ribbon-row').first().textContent()) ?? '';
        assert(/Calibrate Scale/.test(ribbonText) && !/PowerScale/.test(ribbonText), 'The Ribbon says Calibrate Scale, with no "PowerScale" left');
        return 'PDFATTACH and IMAGEATTACH notices start CALIBRATE on the new underlay with one click';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
