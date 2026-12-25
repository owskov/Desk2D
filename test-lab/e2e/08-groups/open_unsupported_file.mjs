// F-040 / bank-f-047: every file that did not open is listed on one compact card at 1280x800. Each line names its
// file and the next step (export DXF/DWG, unzip). The card has the same actions in the same order every time,
// shows the files from the latest open, and nothing on it disappears without being said. All files are synthetic.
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
// The one order for the card's actions (bank-f-047 S3). A case may leave one out, never reorder them.
const ORDER = { en: ['Open another file…', 'Report this problem…', 'Close'], de: ['Andere Datei öffnen…', 'Dieses Problem melden…', 'Schließen'] };

export default {
  id: 'open_unsupported_file',
  title: 'One compact card for files that did not open: same actions in the same order, nothing closes silently',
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
      const fileNotice = page.getByTestId('file-notice');
      const lines = async () => (await notice.getByRole('alert').innerText()).replace(/\s+/g, ' ');
      const actions = async () => (await notice.locator('.sw-update-banner__actions button').allInnerTexts()).map(s => s.trim());
      const inOrder = async (lang = 'en') => {
        const got = await actions();
        const want = ORDER[lang].filter(label => got.includes(label));
        assert(JSON.stringify(got) === JSON.stringify(want) && got[0] === ORDER[lang][0] && got.at(-1) === ORDER[lang][2],
          `The card's actions must keep one order (${ORDER[lang].join(' · ')}), got: ${got.join(' · ')}`);
        return got;
      };
      const tabs = async () => (await page.locator('.doc-tab').allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim());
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
        assert(/Plate-copy\.f2d — The file may be incomplete\..*\(F2D \/ JSON · Invalid or incomplete JSON\)/.test(text),
          `The damaged drawing must be listed with its technical detail, no toggle needed: ${text}`);
        const got = await inOrder();
        assert(got.length === 3, `A damaged drawing on the card offers all three actions: ${got.join(' · ')}`);
        const card = await notice.boundingBox();
        const left = await canvasHeight();
        assert(card.height <= 170, `The card must stay compact at 1280x800 (height ${Math.round(card.height)} px)`);
        assert(left >= fullCanvas * 0.7, `The canvas must keep at least 70% of its height (${Math.round(left)} of ${Math.round(fullCanvas)} px)`);
        return `1 card, ${Math.round(card.height)} px high; actions ${got.join(' · ')}; canvas ${Math.round(left)}/${Math.round(fullCanvas)} px`;
      });

      // User Test R1 F-01: after an open from the toolbar the card has the keyboard focus, so Tab reaches its actions
      // at once; typed commands still go to the command line, and closing hands the focus to the command line.
      await recordStep('Use the card from the keyboard right after the open', 'Tab · type L · Esc', 'Card has the focus, typing still works', async () => {
        assert(await notice.evaluate((el) => el === document.activeElement), 'The card must take the focus after an open from the toolbar');
        await page.keyboard.press('Tab');
        const first = await page.evaluate(() => document.activeElement?.textContent?.trim());
        assert(await notice.evaluate((el) => el.contains(document.activeElement)), `One Tab must stay in the card (got ${first})`);
        await notice.focus();
        await page.keyboard.type('L');
        const cli = page.getByTestId('cli-input');
        assert(await cli.evaluate((el) => el === document.activeElement) && /L/i.test(await cli.inputValue()),
          'A command typed while the card has the focus must go to the command line');
        await cli.fill('');
        await notice.focus();
        await page.keyboard.press('Escape');
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        assert(await cli.evaluate((el) => el === document.activeElement), 'Closing the card from the keyboard must hand the focus to the command line');
        await pick(page.getByTestId('ribbon-open'), [
          file('housing.step', STEP), file('plot.plt', PLT), file('Plate-copy.f2d', DAMAGED_F2D, 'application/json'),
        ]);
        await page.getByRole('alert').filter({ hasText: 'Plate-copy.f2d' }).first().waitFor({ timeout: 5000 });
        const said = ((await fileNotice.count()) ? await fileNotice.innerText() : '').replace(/\s+/g, ' ');
        assert(!said.includes('the notice about'), `A card the user closed is not announced again: ${said}`);
        return `First Tab: ${first}; L went to the command line; Esc closed the card and focused the command line`;
      });

      // N2: Esc on the drawing cancels drawing work; it must not silently close a card the user may not have read.
      await recordStep('Press Esc on the drawing', 'Canvas > Esc', 'The card stays', async () => {
        await page.getByTestId('cad-scene-canvas').click({ position: { x: 200, y: 150 } });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(await notice.isVisible(), 'Esc on the drawing must not close the file card without saying so');
        return 'Card still shown after two Esc presses on the canvas';
      });

      // N1: from the command line, where the keyboard focus normally is, the card is a few Shift+Tab presses away.
      await recordStep('Reach the card from the command line', 'Command line > Shift+Tab', 'Close is reached in a few presses', async () => {
        await page.getByTestId('cli-input').focus();
        let presses = 0;
        let reached = false;
        while (!reached && presses < 8) {
          await page.keyboard.press('Shift+Tab');
          presses++;
          reached = await notice.getByRole('button', { name: 'Close', exact: true }).evaluate((el) => el === document.activeElement);
        }
        assert(reached, 'The card must be reachable from the command line with Shift+Tab within 8 presses');
        return `Close reached after ${presses} Shift+Tab press(es) from the command line`;
      });

      // S1 + N3: opening another file starts a new card. The old one closes and the app says so.
      await recordStep('Open another file from the card', 'Card > Open another file… > Bracket.dxf', 'Card closes with a visible note', async () => {
        await pick(notice.getByRole('button', { name: 'Open another file…' }), [file('Bracket.dxf', DXF, 'application/dxf')]);
        await page.locator('.doc-tab', { hasText: 'Bracket.dxf' }).first().waitFor({ timeout: 8000 });
        const doc = await ctx.getActiveDoc(page);
        assert(doc.entities.length === 2, `Bracket.dxf must open with its 2 objects (got ${doc.entities.length})`);
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        await fileNotice.waitFor({ timeout: 3000 });
        const said = (await fileNotice.innerText()).replace(/\s+/g, ' ');
        assert(said.includes('You opened more files, so the notice about 3 files that did not open was closed. They are still listed in the command history.'),
          `Closing the card must be said: ${said}`);
        await page.getByTestId('cli-history-toggle').click();
        const history = (await page.getByTestId('cli-history-expanded').innerText()).replace(/\s+/g, ' ');
        for (const name of ['housing.step', 'plot.plt', 'Plate-copy.f2d', 'the notice about 3 files that did not open was closed'])
          assert(history.includes(name), `The command history must still list ${name}: ${history.slice(-600)}`);
        await page.getByTestId('cli-history-toggle').click();
        return said;
      });

      // S2: a failure from a later open gets its own card instead of rewriting the earlier one.
      await recordStep('Open a damaged drawing, then a STEP part separately', 'Ribbon > Open × 2', 'Each open has its own card', async () => {
        await pick(page.getByTestId('ribbon-open'), [file('Plate-copy.f2d', DAMAGED_F2D, 'application/json')]);
        await notice.waitFor({ timeout: 5000 });
        const first = await lines();
        assert(first.startsWith('Could not open “Plate-copy.f2d”'), `One file gets its name in the title: ${first}`);
        assert((await actions()).length === 3, 'A damaged drawing offers all three actions');
        await inOrder();
        await pick(page.getByTestId('ribbon-open'), [file('housing.step', STEP)]);
        await notice.getByRole('alert').filter({ hasText: 'housing.step' }).waitFor({ timeout: 5000 });
        // User Test R2 N-02: the card of the new open takes the focus again, like the first one did.
        assert(await notice.evaluate((el) => el === document.activeElement), 'The card that replaces an earlier one must take the focus');
        const second = await lines();
        assert(second.startsWith('Could not open “housing.step”') && !second.includes('Plate-copy.f2d'),
          `The second open must not be merged into the first card: ${second}`);
        const got = await inOrder();
        assert(JSON.stringify(got) === JSON.stringify(['Open another file…', 'Close']), `A refused file only offers Open and Close: ${got.join(' · ')}`);
        const said = (await fileNotice.innerText()).replace(/\s+/g, ' ');
        assert(said.includes('the notice about “Plate-copy.f2d” was closed.'), `Replacing the card must be said: ${said}`);
        return `${first.slice(0, 40)}… → ${second.slice(0, 40)}…; ${said}`;
      });

      // S6 (team/355): the same file opened again switches to its tab instead of a silent numbered copy.
      await recordStep('Open Bracket.dxf again', 'Ribbon > Open > Bracket.dxf', 'Switches to its tab and says so', async () => {
        const before = await tabs();
        await pick(page.getByTestId('ribbon-open'), [file('Bracket.dxf', DXF, 'application/dxf')]);
        await fileNotice.filter({ hasText: 'is already open' }).waitFor({ timeout: 5000 });
        const after = await tabs();
        assert(after.length === before.length && !after.some(t => /\d\. Bracket\.dxf/.test(t)), `No numbered copy: ${after.join(' | ')}`);
        return (await fileNotice.innerText()).replace(/\s+/g, ' ');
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
        await inOrder('de');
        for (const name of ORDER.de) {
          const box = await notice.getByRole('button', { name }).boundingBox();
          assert(box && box.y + box.height <= card.y + card.height + 1, `${name} must stay visible without scrolling`);
        }
        const more = notice.getByTestId('file-open-more');
        assert(await more.isVisible(), 'The folded files must be named on a visible line');
        const overflow = await notice.evaluate((el) => [...el.querySelectorAll('ul, [role="alert"]')].some(x => x.scrollHeight > x.clientHeight + 1));
        assert(!overflow, 'The folded card must not scroll');
        const showAll = notice.getByTestId('file-open-show-all');
        await notice.getByRole('button', { name: ORDER.de[0] }).focus();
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
        return `2 lines + 1 named rest line, card ${Math.round(card.height)} px, canvas ${Math.round(left)}/${Math.round(fullCanvas)} px; Show all by keyboard`;
      });

      // N4: the card keeps its expanded list while the report form is open and after it closes.
      await recordStep('Report the problem and come back', 'Card > Dieses Problem melden… > Esc', 'The list stays expanded', async () => {
        await notice.getByRole('button', { name: ORDER.de[1] }).click();
        const failedRow = page.locator('.feedback-failed-open-row');
        await failedRow.waitFor({ timeout: 5000 });
        const row = (await failedRow.innerText()).replace(/\s+/g, ' ');
        assert(row.includes('Plate-copy.f2d'), `The report must offer the damaged file: ${row}`);
        await page.keyboard.press('Escape');
        await notice.waitFor({ timeout: 5000 });
        assert(await notice.getByTestId('file-open-show-all').getAttribute('aria-expanded') === 'true',
          'The card must come back as the user left it (Show all still on)');
        const all = await lines();
        assert(all.includes('Batch Export.zip — Dies ist ein ZIP-Archiv'), `The expanded list must still be shown: ${all}`);
        return 'Report form offered Plate-copy.f2d; after Esc the card is still expanded';
      });

      await recordStep('Close the card from the keyboard', 'Card > Esc (focus on the card)', 'Card closes', async () => {
        await notice.getByRole('button', { name: ORDER.de[2] }).focus();
        await page.keyboard.press('Escape');
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        assert(await page.locator('.drawing-open-notice').count() === 0, 'Esc on the card must close the whole card');
        assert(Math.abs(await canvasHeight() - fullCanvas) < 2, 'The canvas must get its full height back');
        return 'Card closed from the keyboard, canvas back to full height';
      });

      // User Test R1 F-02: a drawing opened together with failing files must not lose its lower part behind the card.
      await recordStep('Open a drawing together with a failing file', 'Ribbon > Open (Gusset.dxf, notes.txt)', 'The whole drawing stays visible', async () => {
        await pick(page.getByTestId('ribbon-open'), [file('Gusset.dxf', DXF, 'application/dxf'), file('notes.txt', 'bracket 120 x 60')]);
        await page.locator('.doc-tab', { hasText: 'Gusset.dxf' }).first().waitFor({ timeout: 8000 });
        await notice.waitFor({ timeout: 5000 });
        await waitRaf(page); await waitRaf(page); await waitRaf(page);
        const view = await page.evaluate(() => {
          const t = window.__DESK2D_TEST__;
          const r = document.querySelector('[data-testid="cad-scene-canvas"]').getBoundingClientRect();
          const vp = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
          const at = (x, y) => { const p = t.worldToScreen(x, y, 0); return [vp.x + p.x, vp.y + p.y]; };
          return { canvas: [r.left, r.top, r.right, r.bottom], points: [at(0, 0), at(100, 0), at(50, 60), at(30, 40), at(70, 40)] };
        });
        const [l, top, r, b] = view.canvas;
        const out = view.points.filter(([x, y]) => x < l - 1 || x > r + 1 || y < top - 1 || y > b + 1);
        assert(out.length === 0, `The opened drawing must fit the canvas above the card: ${JSON.stringify(view)}`);
        // The same for a drawing that was shown whole on the full canvas before a later open failed.
        await notice.getByRole('button', { name: ORDER.de[2], exact: true }).click();
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        await pick(page.getByTestId('ribbon-open'), [file('Rib.dxf', DXF, 'application/dxf')]);
        await page.locator('.doc-tab', { hasText: 'Rib.dxf' }).first().waitFor({ timeout: 8000 });
        await waitRaf(page); await waitRaf(page);
        // R2 N-01: six files fold the list; Show all makes the card taller and the canvas smaller once more.
        await pick(page.getByTestId('ribbon-open'), [
          file('housing.step', STEP), file('plan.ifc', STEP), file('plot.plt', PLT), file('notes.txt', 'bracket 120 x 60'),
          file('Batch Export.zip', ZIP, 'application/zip'), file('Plate-copy.f2d', DAMAGED_F2D, 'application/json'),
        ]);
        await page.getByRole('alert').filter({ hasText: 'Plate-copy.f2d' }).first().waitFor({ timeout: 5000 });
        await notice.getByTestId('file-open-show-all').click();
        await waitRaf(page); await waitRaf(page); await waitRaf(page);
        const again = await page.evaluate(() => {
          const t = window.__DESK2D_TEST__;
          const r = document.querySelector('[data-testid="cad-scene-canvas"]').getBoundingClientRect();
          const vp = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
          const at = (x, y) => { const p = t.worldToScreen(x, y, 0); return [vp.x + p.x, vp.y + p.y]; };
          return { canvas: [r.left, r.top, r.right, r.bottom], points: [at(0, 0), at(100, 0), at(50, 60), at(30, 40), at(70, 40)] };
        });
        const [l2, t2, r2, b2] = again.canvas;
        const out2 = again.points.filter(([x, y]) => x < l2 - 1 || x > r2 + 1 || y < t2 - 1 || y > b2 + 1);
        assert(out2.length === 0, `A drawing shown whole must stay whole when a later open fails: ${JSON.stringify(again)}`);
        return `All 5 extreme points of Gusset.dxf and then Rib.dxf inside the canvas (${Math.round(b - top)} px, then ${Math.round(b2 - t2)} px) with the card shown`;
      });

      // R2 N-01 was seen at 1920x1080 in every language: the one-file card there must not crop a drawing either.
      await recordStep('Open a drawing, then a failing file, at 1920x1080', 'Ribbon > Open (Web.dxf), then notes.txt', 'The whole drawing stays visible', async () => {
        await notice.getByRole('button', { name: ORDER.de[2], exact: true }).click();
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        await page.setViewportSize({ width: 1920, height: 1080 });
        await waitRaf(page); await waitRaf(page);
        await pick(page.getByTestId('ribbon-open'), [file('Web.dxf', DXF, 'application/dxf')]);
        await page.locator('.doc-tab', { hasText: 'Web.dxf' }).first().waitFor({ timeout: 8000 });
        await waitRaf(page); await waitRaf(page);
        await pick(page.getByTestId('ribbon-open'), [file('notes.txt', 'bracket 120 x 60')]);
        await notice.waitFor({ timeout: 5000 });
        await waitRaf(page); await waitRaf(page); await waitRaf(page);
        const wide = await page.evaluate(() => {
          const t = window.__DESK2D_TEST__;
          const r = document.querySelector('[data-testid="cad-scene-canvas"]').getBoundingClientRect();
          const vp = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
          const at = (x, y) => { const p = t.worldToScreen(x, y, 0); return [vp.x + p.x, vp.y + p.y]; };
          return { canvas: [r.left, r.top, r.right, r.bottom], points: [at(0, 0), at(100, 0), at(50, 60), at(30, 40), at(70, 40)] };
        });
        const [l3, t3, r3, b3] = wide.canvas;
        const out3 = wide.points.filter(([x, y]) => x < l3 - 1 || x > r3 + 1 || y < t3 - 1 || y > b3 + 1);
        assert(out3.length === 0, `At 1920x1080 a drawing shown whole must stay whole when a later open fails: ${JSON.stringify(wide)}`);
        return `All 5 extreme points of Web.dxf inside the ${Math.round(b3 - t3)} px canvas at 1920x1080 with the card shown`;
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
