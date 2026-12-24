// F-040: files Desk2D cannot open share one compact notice at 1280x800. Each line names its file and the next
// step (export DXF/DWG, unzip). "Open another file…" only clears the refused lines it answers, so a damaged
// drawing and its error report stay listed until the user dismisses them. All files are synthetic.
const STEP = 'ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((\'synthetic part\'),\'2;1\');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n';
const PLT = 'IN;SP1;PU0,0;PD4000,0,4000,2000,0,2000,0,0;PU;SP0;\n';
const DAMAGED_F2D = '{"format":"desk2d","schemaVersion":1,"entities":[{"type":"line"';
const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]); // an empty ZIP archive
const DXF = ['0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'CIRCLE', '8', '0', '10', '50', '20', '40', '40', '20',
  '0', 'ENDSEC', '0', 'EOF', ''].join('\n');

import { selectLanguage } from '../select-language.mjs';

const file = (name, data, mimeType = 'application/octet-stream') => ({ name, mimeType, buffer: Buffer.isBuffer(data) ? data : Buffer.from(data) });

export default {
  id: 'open_unsupported_file',
  title: 'One compact notice for refused and damaged files at 1280x800, with a next step per file',
  commands: ['OPEN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    try {
      const canvasHeight = async () => (await page.getByTestId('cad-scene-canvas').boundingBox())?.height ?? 0;
      const pick = async (button, files) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), button.click()]);
        await chooser.setFiles(files);
      };
      const notice = page.getByTestId('file-open-notice');
      const lines = async () => (await notice.getByRole('alert').innerText()).replace(/\s+/g, ' ');
      const fullCanvas = await canvasHeight();

      await recordStep('Open a STEP part, a plot file and a damaged drawing together', 'Ribbon > Open (3 files)', 'One compact card', async () => {
        await pick(page.getByTestId('ribbon-open'), [
          file('housing.step', STEP), file('plot.plt', PLT), file('Plate-copy.f2d', DAMAGED_F2D, 'application/json'),
        ]);
        await page.getByRole('alert').filter({ hasText: 'Plate-copy.f2d' }).first().waitFor({ timeout: 5000 });
        await waitRaf(page);
        const cards = await page.locator('.drawing-open-notice').count();
        assert(cards === 1, `A refused file and a damaged drawing must share one card, not ${cards} stacked cards`);
        const text = await lines();
        assert(/housing\.step — This is a 3D model\. Export a 2D drawing as DXF or DWG/.test(text), `STEP line needs its next step: ${text}`);
        assert(/plot\.plt — This is a plot file\. Export the drawing as DXF, DWG or PDF/.test(text), `PLT line needs its next step: ${text}`);
        assert(/Plate-copy\.f2d — The file may be incomplete\./.test(text), `The damaged drawing must be listed: ${text}`);
        for (const name of ['Open another file…', 'Review error report…', 'Technical details', 'Dismiss']) {
          assert(await notice.getByRole('button', { name }).isVisible(), `Missing action: ${name}`);
        }
        const card = await notice.boundingBox();
        const left = await canvasHeight();
        assert(card.height <= 170, `The card must stay compact at 1280x800 (height ${Math.round(card.height)} px)`);
        assert(left >= fullCanvas * 0.7, `The canvas must keep at least 70% of its height (${Math.round(left)} of ${Math.round(fullCanvas)} px)`);
        return `1 card, ${Math.round(card.height)} px high; canvas ${Math.round(left)}/${Math.round(fullCanvas)} px`;
      });

      await recordStep('Open another file from the card', 'Card > Open another file… > Bracket.dxf', 'Damaged drawing stays listed', async () => {
        await pick(notice.getByRole('button', { name: 'Open another file…' }), [file('Bracket.dxf', DXF, 'application/dxf')]);
        await page.locator('.doc-tab', { hasText: 'Bracket.dxf' }).first().waitFor({ timeout: 8000 });
        const doc = await ctx.getActiveDoc(page);
        assert(doc.entities.length === 2, `Bracket.dxf must open with its 2 objects (got ${doc.entities.length})`);
        const damaged = page.getByTestId('drawing-open-notice');
        await damaged.waitFor({ timeout: 3000 });
        const text = (await damaged.innerText()).replace(/\s+/g, ' ');
        assert(text.includes('Plate-copy.f2d'), `The damaged drawing notice must stay after another file opens: ${text}`);
        assert(!/housing\.step|plot\.plt/.test(text), `The refused lines it answered must be gone: ${text}`);
        await damaged.getByRole('button', { name: /Review error report/ }).click();
        const failedRow = page.locator('.feedback-failed-open-row');
        await failedRow.waitFor({ timeout: 5000 });
        const row = (await failedRow.innerText()).replace(/\s+/g, ' ');
        assert(row.includes('Plate-copy.f2d'), `The error report must still offer the damaged file, not lose it after Bracket.dxf opened: ${row}`);
        await page.keyboard.press('Escape');
        await damaged.waitFor({ timeout: 5000 });
        return 'Bracket.dxf opened; Plate-copy.f2d stayed listed and its error report still offers that file';
      });

      await recordStep('Open a ZIP and a STEP file', 'Ribbon > Open (2 files)', 'The ZIP line names its file', async () => {
        await pick(page.getByTestId('ribbon-open'), [file('Batch Export.zip', ZIP, 'application/zip'), file('housing.step', STEP)]);
        await notice.waitFor({ timeout: 5000 });
        const zipLine = (await notice.getByTestId('unsupported-file-zip').innerText()).replace(/\s+/g, ' ');
        assert(zipLine.includes('Batch Export.zip') && zipLine.includes('Unzip it first'), `The ZIP line must name the ZIP file: ${zipLine}`);
        assert((await lines()).includes('Plate-copy.f2d'), 'Opening more files must not drop the damaged drawing silently');
        assert(await page.locator('.drawing-open-notice').count() === 1, 'Still one card');
        return zipLine;
      });

      await recordStep('Dismiss the card', 'Card > Dismiss', 'Card closes', async () => {
        await notice.getByRole('button', { name: 'Dismiss' }).click();
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        assert(await page.locator('.drawing-open-notice').count() === 0, 'Dismiss must close the whole card');
        assert(Math.abs(await canvasHeight() - fullCanvas) < 2, 'The canvas must get its full height back');
        return 'Card closed, canvas back to full height';
      });

      // User Test R1 (bank-f-040-02): six refused or damaged files in German took the whole 32vh card at 1280x800.
      await recordStep('Open six problem files in German', 'Status bar > DE; Ribbon > Öffnen (6 files)', 'Card stays compact', async () => {
        await selectLanguage(page, 'de');
        await pick(page.getByTestId('ribbon-open'), [
          file('housing.step', STEP), file('plan.ifc', STEP), file('plot.plt', PLT), file('notes.txt', 'bracket 120 x 60'),
          file('Batch Export.zip', ZIP, 'application/zip'), file('Plate-copy.f2d', DAMAGED_F2D, 'application/json'),
        ]);
        await page.getByRole('alert').filter({ hasText: 'Plate-copy.f2d' }).first().waitFor({ timeout: 5000 });
        await waitRaf(page);
        const card = await notice.boundingBox();
        const left = await canvasHeight();
        assert(card.height <= 170, `Six files in German must keep the card compact at 1280x800 (height ${Math.round(card.height)} px)`);
        assert(left >= fullCanvas * 0.68, `The canvas must keep most of its height (${Math.round(left)} of ${Math.round(fullCanvas)} px)`);
        const text = await lines();
        assert(/housing\.step, plan\.ifc — Dies ist ein 3D-Modell/.test(text), `Files with the same next step must share one line: ${text}`);
        for (const name of ['plot.plt', 'notes.txt', 'Batch Export.zip', 'Plate-copy.f2d']) assert(text.includes(name), `${name} must be listed`);
        for (const name of ['Andere Datei öffnen…', 'Schließen']) {
          const box = await notice.getByRole('button', { name }).boundingBox();
          assert(box && box.y + box.height <= card.y + card.height + 1, `${name} must stay visible without scrolling`);
        }
        // User Test R2: nothing may hide in a scroll area without a cue. The rest is named on a visible line.
        const more = notice.getByTestId('file-open-more');
        assert(await more.isVisible(), 'The folded files must be named on a visible line');
        const moreText = (await more.innerText()).replace(/\s+/g, ' ');
        for (const name of ['notes.txt', 'Batch Export.zip']) assert(moreText.includes(name), `${name} must be named on the visible line: ${moreText}`);
        const overflow = await notice.evaluate((el) => [...el.querySelectorAll('ul, [role="alert"]')].some(x => x.scrollHeight > x.clientHeight + 1));
        assert(!overflow, 'The folded card must not scroll');
        const showAll = notice.getByTestId('file-open-show-all');
        await notice.getByRole('button', { name: 'Andere Datei öffnen…' }).focus();
        let reached = false;
        for (let i = 0; i < 6 && !reached; i++) {
          await page.keyboard.press('Shift+Tab');
          reached = await showAll.evaluate((el) => el === document.activeElement);
        }
        assert(reached, 'Show all must be reachable with the keyboard');
        await page.keyboard.press('Enter');
        const all = (await notice.getByRole('alert').innerText()).replace(/\s+/g, ' ');
        for (const name of ['plot.plt', 'notes.txt', 'Batch Export.zip — Dies ist ein ZIP-Archiv']) assert(all.includes(name), `Show all must list ${name}: ${all}`);
        assert(await showAll.getAttribute('aria-expanded') === 'true', 'The toggle must report that the list is expanded');
        await page.keyboard.press('Escape');
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        return `2 lines + 1 named rest line, card ${Math.round(card.height)} px, canvas ${Math.round(left)}/${Math.round(fullCanvas)} px; Show all by keyboard`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
