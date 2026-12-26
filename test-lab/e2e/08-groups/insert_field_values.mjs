// Suite 08 · 8.G[insert_field_values] — insert-feltvaerdier-01: INSERT asks for the field values, and fields can be made
// before their block. Mouse and keyboard as a user (L3):
//  A. INSERT dialog shows the block's fields (question, default, hidden, fixed) and the typed values go on the first copy.
//     Each further copy opens a small value box at the copy: typing + Enter, an empty Enter (keeps the last values),
//     a click while typing (places the next copy with the typed values), turning the question off. Placement keeps going
//     the whole time, one Ctrl+Z removes one copy with its values, Edit Values and the parts list (table + CSV) show them.
//  B. The symbol library places a symbol with a field just as before: no value box.
//  C. ATTDEF with no block in the drawing: a field placed on the drawing shows its name; NAME=value with spaces on the
//     command line places the next one; BLOCK of the drawing + fields makes them fields of the block.

import { readFileSync } from 'node:fs';

/** Synthetic public drawing: block SKILT (300×100) with NR (asked), PART (hidden) and MAKER (constant); no copies yet. */
export function signDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  const attdef = (tag, prompt, value, y, flags) => { p(0, 'ATTDEF'); p(8, '0'); p(10, 20); p(20, y); p(30, 0); p(40, 20); p(1, value); p(3, prompt); p(2, tag); p(70, flags); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$ACADVER'); p(1, 'AC1015'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'SKILT'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'SKILT');
  line(0, 0, 300, 0); line(300, 0, 300, 100); line(300, 100, 0, 100); line(0, 100, 0, 0);
  attdef('NR', 'Room number', 'Rum 101', 60, 0);
  attdef('PART', 'Part number', 'P-7', 30, 1);
  attdef('MAKER', '', 'ACME', 5, 2);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  line(0, -600, 300, -600);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return Buffer.from(L.join('\n') + '\n', 'utf8');
}

export default {
  id: 'insert_field_values',
  title: 'INSERT asks for field values per copy; fields placed before their block (ATTDEF → BLOCK)',
  commands: ['INSERT', 'ATTDEF', 'BLOCK', 'ATTEDIT', 'DATAEXTRACTION'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep, submitCli } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport });
      const w = String(viewport.width);
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
      const waitFor = async (what, fn, arg, timeout = 4000) => {
        try {
          await page.waitForFunction(fn, arg, { timeout });
        } catch {
          const st = await summary();
          throw new Error(`${w}: timed out waiting for ${what}: ${JSON.stringify({ cmd: st.activeCommand, sel: st.selectionIds.length, modal: st.openModal })} log: ${(await logText()).slice(-400)}`);
        }
      };
      const waitCmd = (name) => waitFor(`command ${name}`, (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name);
      const waitMode = (mode) => waitFor(`mode ${mode}`, (m) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.mode === m, mode);
      const waitNoCmd = () => waitFor('no active command', () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null);
      const waitModal = () => waitFor('the dialog', () => Boolean(document.querySelector('.modal-card')), null);
      const waitNoModal = () => waitFor('the dialog to close', () => !document.querySelector('.modal-card'), null);
      const moveWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.move(pt.x, pt.y, { steps: 3 });
        await waitRaf(page);
        return pt;
      };
      const clickWorld = async (x, y) => {
        const pt = await moveWorld(x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const escAll = async () => {
        for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
        await waitRaf(page);
      };
      const doc = () => getActiveDoc(page);
      const signs = async () => (await doc()).entities.filter((e) => e.type === 'insert' && e.blockName === 'SKILT').sort((a, b) => a.position.x - b.position.x);
      const undo = async () => {
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        await page.keyboard.press('Control+z');
        await waitRaf(page);
      };
      const zoomWindow = async (a, b) => {
        for (const input of ['ZOOM', 'W', a, b]) await submitCli(page, input);
        await waitRaf(page);
      };
      const box = page.getByTestId('block-field-box');
      const boxInput = (key) => box.locator(`[data-testid="block-field-input-${key}"]`);
      const openInsertDialog = async () => {
        await clickRibbonTab(page, 'Insert');
        await clickRibbonTool(page, /^Insert Block$/i);
        await waitModal();
        await page.getByTestId('insert-fields').waitFor({ state: 'visible', timeout: 3000 });
      };
      const placeButton = () => page.locator('.modal-card .modal-footer .btn-primary', { hasText: /Place on Canvas/ });

      try {
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        await page.evaluate(() => { try { localStorage.removeItem('desk2d.insert.askEachCopy'); } catch {} });
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'sign.dxf', mimeType: 'application/octet-stream', buffer: signDxf() });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('sign'), null, { timeout: 15000 });
        await zoomWindow('-300,-800', '3700,700');

        await recordStep('INSERT dialog fields', 'Insert > Insert Block > fields > Place on Canvas', `Verb-First ${w}`, async () => {
          await escAll();
          await openInsertDialog();
          const nr = page.getByTestId('insert-field-NR');
          const part = page.getByTestId('insert-field-PART');
          assert(await nr.inputValue() === 'Rum 101' && await part.inputValue() === 'P-7', `${w}: the dialog must show the defaults`);
          const fieldsText = await page.getByTestId('insert-fields').innerText();
          assert(/Room number/.test(fieldsText) && /Part number/.test(fieldsText), `${w}: the questions must be shown: ${fieldsText}`);
          assert(/hidden on the drawing/.test(fieldsText), `${w}: the hidden field must say so: ${fieldsText}`);
          assert(/MAKER/.test(fieldsText) && /ACME/.test(fieldsText) && /fixed value/.test(fieldsText), `${w}: the fixed field is shown, not asked: ${fieldsText}`);
          assert(await page.getByTestId('insert-field-MAKER').count() === 0, `${w}: a fixed field must not be editable`);
          assert(await page.getByTestId('insert-ask-each-copy').isChecked(), `${w}: asking at each copy is on by default`);
          await nr.fill('Rum 7');
          await placeButton().click();
          await waitNoModal();
          await waitCmd('PLACEBLOCK');
          const u0 = (await summary()).undoDepth;
          await clickWorld(0, 0);
          let copies = await signs();
          assert(copies.length === 1 && copies[0].attributes.NR === 'Rum 7' && copies[0].attributes.PART === 'P-7' && copies[0].attributes.MAKER === undefined,
            `${w}: the first copy gets the dialog values (constant MAKER stays on the block definition): ${JSON.stringify(copies.map((c) => c.attributes))}`);
          assert(await box.count() === 0, `${w}: the first copy needs no value box (the dialog asked)`);
          assert((await summary()).activeCommand?.mode === 'PLACE', `${w}: placement goes on after the first copy`);
          assert((await summary()).undoDepth - u0 === 1, `${w}: one copy is one undo step`);
          return 'Questions, defaults, hidden and fixed fields shown; typed value on copy 1; placement continues';
        });

        await recordStep('Value box at each further copy', 'click copy 2 > type > Enter; copy 3 > Enter; copy 4 > type > click', `Mouse + Keyboard ${w}`, async () => {
          const u0 = (await summary()).undoDepth;
          await clickWorld(600, 0);
          await box.waitFor({ state: 'visible', timeout: 3000 });
          assert(/2/.test(await box.locator('.block-field-title').innerText()), `${w}: the box names the copy number`);
          await waitFor('the cursor in the first value', () => document.activeElement?.getAttribute('data-testid') === 'block-field-input-NR', null);
          assert(await boxInput('NR').inputValue() === 'Rum 7', `${w}: the box starts from the last values`);
          assert(await boxInput('MAKER').count() === 0, `${w}: the fixed field is not asked`);
          // The box sits beside the copy; it does not cover the next place in the row.
          const bb = await box.boundingBox();
          const next = await worldToPagePoint(page, 1200, 0);
          assert(bb && !(next.x >= bb.x && next.x <= bb.x + bb.width && next.y >= bb.y && next.y <= bb.y + bb.height), `${w}: the box must not cover the next copy's place`);
          await page.keyboard.type('Rum 8', { delay: 10 });
          await page.keyboard.press('Enter');
          await waitFor('the box to close', () => !document.querySelector('[data-testid="block-field-box"]'), null);
          await waitMode('PLACE');
          let copies = await signs();
          assert(copies.length === 2, `${w}: typing digits in the box must not place a copy (got ${copies.length} copies)`);
          assert(copies[1].attributes.NR === 'Rum 8' && copies[1].attributes.PART === 'P-7' && copies[1].attributes.MAKER === undefined, `${w}: copy 2 gets the typed value (constant MAKER stays on the block definition): ${JSON.stringify(copies[1].attributes)}`);
          assert((await summary()).undoDepth - u0 === 1, `${w}: typing in the box adds no undo step`);
          // Ghost preview goes on with the mouse.
          await moveWorld(1100, 50);
          assert((await summary()).activeCommand?.name === 'PLACEBLOCK', `${w}: placement goes on`);

          // Copy 3: an empty Enter keeps the last values.
          await clickWorld(1200, 0);
          await box.waitFor({ state: 'visible', timeout: 3000 });
          await page.keyboard.press('Enter');
          await waitMode('PLACE');
          copies = await signs();
          assert(copies[2].attributes.NR === 'Rum 8', `${w}: Enter keeps the last value: ${copies[2].attributes.NR}`);

          // Copy 4: type, then click the next place without Enter — copy 4 keeps the typed value, copy 5 is placed.
          await clickWorld(1800, 0);
          await box.waitFor({ state: 'visible', timeout: 3000 });
          await boxInput('NR').fill('Rum 10');
          await boxInput('PART').fill('Del 9 b');
          await clickWorld(2400, 0);
          await box.waitFor({ state: 'visible', timeout: 3000 });
          copies = await signs();
          assert(copies.length === 5, `${w}: the click places copy 5 (got ${copies.length})`);
          assert(copies[3].attributes.NR === 'Rum 10' && copies[3].attributes.PART === 'Del 9 b', `${w}: copy 4 keeps what was typed: ${JSON.stringify(copies[3].attributes)}`);
          assert(copies[4].attributes.NR === 'Rum 10' && await boxInput('NR').inputValue() === 'Rum 10', `${w}: copy 5 starts from those values`);
          assert((await summary()).undoDepth - u0 === 4, `${w}: four copies are four undo steps`);
          return 'Box at copy 2+ with the last values; typed + Enter, empty Enter, typed + click; no extra undo steps';
        });

        await recordStep('Turn the question off', 'value box > "Ask at each new copy" off > click copy 6', `Mouse ${w}`, async () => {
          await box.getByTestId('block-field-ask').click();
          await waitFor('the box to close', () => !document.querySelector('[data-testid="block-field-box"]'), null);
          await clickWorld(3000, 0);
          await waitRaf(page);
          assert(await box.count() === 0, `${w}: with the question off no box opens`);
          const copies = await signs();
          assert(copies.length === 6 && copies[5].attributes.NR === 'Rum 10', `${w}: copy 6 gets the last values`);
          await page.keyboard.press('Escape');
          await waitNoCmd();
          return 'Question turned off from the box: further copies get the last values';
        });

        await recordStep('One Ctrl+Z removes one copy with its values', 'Ctrl+Z', `Keyboard ${w}`, async () => {
          await undo();
          let copies = await signs();
          assert(copies.length === 5 && copies[4].attributes.NR === 'Rum 10', `${w}: one undo removes copy 6 only`);
          await undo();
          copies = await signs();
          assert(copies.length === 4 && copies[3].attributes.NR === 'Rum 10' && copies[3].attributes.PART === 'Del 9 b', `${w}: the next undo removes copy 5 only`);
          await undo();
          copies = await signs();
          assert(copies.length === 3 && copies.every((c) => c.attributes.NR !== 'Rum 10'), `${w}: undo of copy 4 takes its typed values with it: ${JSON.stringify(copies.map((c) => c.attributes.NR))}`);
          return 'Each Ctrl+Z removes exactly one copy together with the values typed for it';
        });

        await recordStep('Edit Values and parts list show the values', 'click copy 2 > Edit Values; DATAEXTRACTION > Download CSV', `Noun-First ${w}`, async () => {
          await escAll();
          await clickWorld(750, 0);
          const [r1, r2] = await signs();
          assert((await summary()).selectionIds.includes(r2.id), `${w}: copy 2 must be selected`);
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Edit Values$/i);
          await waitModal();
          const nr = page.locator('.modal-card [data-testid="attr-value-NR"]');
          assert(await nr.inputValue() === 'Rum 8', `${w}: Edit Values shows copy 2's value: ${await nr.inputValue()}`);
          await page.keyboard.press('Escape');
          await waitNoModal();
          await escAll();
          assert(r1.attributes.NR === 'Rum 7', `${w}: copy 1 keeps the dialog value`);
          await submitCli(page, 'DATAEXTRACTION');
          await waitModal();
          await page.getByTestId('bom-table').waitFor({ state: 'visible', timeout: 3000 });
          const table = await page.getByTestId('bom-table').innerText();
          assert(/Rum 7/.test(table) && /Rum 8/.test(table) && /ACME/.test(table), `${w}: the parts list shows the values and constant field: ${table}`);
          const dlP = page.waitForEvent('download', { timeout: 5000 });
          await page.locator('.modal-card button', { hasText: /Download CSV/ }).click();
          const csv = readFileSync(await (await dlP).path(), 'utf8');
          assert(/Rum 7/.test(csv) && /Rum 8/.test(csv) && /ACME/.test(csv), `${w}: the CSV holds the values and constant field: ${csv}`);
          await page.keyboard.press('Escape');
          await waitNoModal();
          return 'Edit Values (BATTMAN/EATTEDIT) and the parts list table + CSV show the typed values';
        });

        await recordStep('The question remembers being off', 'Insert Block > untick > place 2 copies > reopen', `Mouse ${w}`, async () => {
          await escAll();
          await openInsertDialog();
          await page.getByTestId('insert-ask-each-copy').uncheck();
          await placeButton().click();
          await waitNoModal();
          await waitCmd('PLACEBLOCK');
          await clickWorld(0, 400);
          await clickWorld(600, 400);
          await waitRaf(page);
          assert(await box.count() === 0, `${w}: unticked in the dialog: no box`);
          await page.keyboard.press('Escape');
          await waitNoCmd();
          await openInsertDialog();
          assert(!(await page.getByTestId('insert-ask-each-copy').isChecked()), `${w}: the choice is remembered`);
          await page.getByTestId('insert-ask-each-copy').check();
          await page.keyboard.press('Escape');
          await waitNoModal();
          await undo();
          await undo();
          assert((await signs()).length === 3, `${w}: two undos remove the two copies`);
          return 'Unticked: copies get the last values without a box; the choice is remembered';
        });

        // insert-feltvaerdier-02: udvikling lets clicks pass through messages over the drawing. The value box must stay on
        // top of them, a click on the drawing through a message must still place, and Esc must still end placement.
        await recordStep('Value box above messages over the drawing', 'copy near the corner > messages shown > click through > Esc', `Mouse + Keyboard ${w}`, async () => {
          await escAll();
          await openInsertDialog();
          await page.getByTestId('insert-ask-each-copy').check();
          await placeButton().click();
          await waitNoModal();
          await waitCmd('PLACEBLOCK');
          const before = (await signs()).length;
          await clickWorld(0, 400);
          const vp = await page.getByTestId('cad-viewport').boundingBox();
          assert(vp, `${w}: the drawing area must be on the page`);
          // Copy 2 near the lower right corner, where the box is kept inside the drawing and the notices sit.
          await page.mouse.move(vp.x + vp.width - 40, vp.y + vp.height - 40, { steps: 3 });
          await page.mouse.click(vp.x + vp.width - 40, vp.y + vp.height - 40);
          await box.waitFor({ state: 'visible', timeout: 3000 });
          // The app's own message elements: the result bar inside the drawing and a notice card at the window corner.
          await page.evaluate(() => {
            const bar = document.createElement('div');
            bar.className = 'command-outcome-bar tone-success';
            bar.dataset.e2eMessage = '1';
            // Wider and taller than a real one, so it lies over the box in both window sizes; its layer is the app's own.
            bar.style.width = '96%';
            bar.style.maxWidth = 'none';
            bar.style.minHeight = '90px';
            bar.innerHTML = '<span class="command-outcome-summary">Placed 2 copies of SKILT — a message over the drawing</span>';
            document.querySelector('[data-testid="cad-viewport"]').appendChild(bar);
            const card = document.createElement('div');
            card.className = 'result-feedback-toast';
            card.dataset.e2eMessage = '1';
            card.style.height = '220px';
            card.textContent = 'A notice card over the lower right corner of the drawing';
            document.body.appendChild(card);
          });
          await waitRaf(page);
          const bb = await box.boundingBox();
          const spots = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].map(([fx, fy]) => [bb.x + bb.width * fx, bb.y + bb.height * fy]);
          const covered = await page.evaluate((pts) => pts
            .map(([x, y]) => [x, y, document.elementFromPoint(x, y)])
            .filter(([, , el]) => !el?.closest('[data-testid="block-field-box"]'))
            .map(([x, y, el]) => `${Math.round(x)},${Math.round(y)}: ${el?.className || el?.tagName}`), spots);
          const overlaps = await page.evaluate((b) => [...document.querySelectorAll('[data-e2e-message]')].map((el) => {
            const r = el.getBoundingClientRect();
            return { hit: r.left < b.x + b.width && r.right > b.x && r.top < b.y + b.height && r.bottom > b.y, r: [r.left, r.top, r.right, r.bottom].map(Math.round) };
          }), bb);
          assert(overlaps.every((o) => o.hit), `${w}: the test must put both messages over the box (box ${JSON.stringify(bb)}, messages ${JSON.stringify(overlaps)})`);
          assert(covered.length === 0, `${w}: the value box must not be hidden behind a message: ${covered.join(' · ')}`);
          // Typing still goes to the box.
          await boxInput('NR').fill('Rum 30');
          // A click on the drawing through the message text places the next copy with the values.
          const summarySpot = await page.locator('[data-e2e-message] .command-outcome-summary').boundingBox();
          const sx = summarySpot.x + 12;
          const sy = summarySpot.y + summarySpot.height / 2;
          assert(!(sx >= bb.x && sx <= bb.x + bb.width && sy >= bb.y && sy <= bb.y + bb.height), `${w}: the click spot must be outside the box`);
          await page.mouse.move(sx, sy, { steps: 3 });
          await page.mouse.click(sx, sy);
          await box.waitFor({ state: 'visible', timeout: 3000 });
          let copies = await signs();
          assert(copies.length === before + 3, `${w}: the click through the message places a copy (got ${copies.length - before})`);
          assert(copies.filter((c) => c.attributes.NR === 'Rum 30').length === 2, `${w}: the boxed copy and the next one get the typed value: ${JSON.stringify(copies.map((c) => c.attributes.NR))}`);
          // Esc in the box ends placement; the copy it was open for stays.
          await page.keyboard.press('Escape');
          await waitNoCmd();
          assert(await box.count() === 0, `${w}: Esc closes the box`);
          assert((await signs()).length === before + 3, `${w}: Esc keeps the copies already placed`);
          await page.evaluate(() => document.querySelectorAll('[data-e2e-message]').forEach((el) => el.remove()));
          for (let i = 0; i < 3; i++) await undo();
          assert((await signs()).length === before, `${w}: three undos remove the three copies`);
          return 'Box stays above the result bar and a notice card; click through a message places; typing and Esc unchanged';
        });

        await recordStep('Symbol library placement unchanged', 'Insert > Symbol Library > Revision tag > click 2×', `Mouse ${w}`, async () => {
          await escAll();
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Symbol Library$/i);
          await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
          await page.locator('[data-testid="symbol-search-input"]').fill('');
          if ((await page.locator('[data-testid="symbol-place-REVISION-TAG"]').count()) === 0) await page.locator('[data-testid="symbol-cat-All"]').click();
          await page.locator('[data-testid="symbol-place-REVISION-TAG"]').first().click();
          await waitCmd('PLACEBLOCK');
          await clickWorld(0, -300);
          await clickWorld(400, -300);
          await waitRaf(page);
          assert(await box.count() === 0, `${w}: the symbol library never opens the value box`);
          assert((await summary()).activeCommand?.mode === 'PLACE', `${w}: the symbol library keeps placing`);
          const tags = (await doc()).entities.filter((e) => e.type === 'insert' && e.blockName !== 'SKILT');
          assert(tags.length === 2 && tags.every((b) => Object.values(b.attributes ?? {}).includes('A')), `${w}: two revision tags with the default value`);
          await escAll();
          await page.getByRole('button', { name: 'Close Symbol Library', exact: true }).click().catch(() => {});
          await waitNoCmd();
          return 'Symbol with a field: two clicks, two copies with the default, no box';
        });

        await recordStep('ATTDEF before the block exists', 'New drawing > Insert > Add Field > place > NAME=value > BLOCK', `Verb-First ${w}`, async () => {
          await escAll();
          await ctx.startBlankViaRibbon(page);
          for (const input of ['RECTANG', '0,0', '400,200']) await submitCli(page, input);
          await waitRaf(page);
          await zoomWindow('-200,-200', '900,500');
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Add Field$/i);
          await waitModal();
          await page.getByTestId('attdef-free-hint').waitFor({ state: 'visible', timeout: 3000 });
          assert(!/No blocks in this drawing yet/i.test(await page.locator('.modal-card').innerText()), `${w}: no dead end without a block`);
          await page.getByTestId('attdef-tag').fill('nr');
          await page.getByTestId('attdef-default').fill('Rum 101');
          await page.getByTestId('attdef-prompt').fill('Room number');
          await page.getByTestId('attdef-height').fill('20');
          await page.getByTestId('attdef-place-btn').click();
          await waitNoModal();
          await waitCmd('ATTDEF');
          await moveWorld(40, 130);
          await clickWorld(40, 130);
          await waitMode('NEXT_TAG');
          let fields = (await doc()).entities.filter((e) => e.type === 'text' && e.attDef);
          assert(fields.length === 1 && fields[0].text === 'NR' && fields[0].attDef.defaultValue === 'Rum 101' && fields[0].attDef.prompt === 'Room number' && Math.abs(fields[0].height - 20) < 1e-9,
            `${w}: the field shows its name on the drawing: ${JSON.stringify(fields)}`);
          // The next field typed on the command line with spaces in the value.
          const cli = page.getByTestId('cli-input');
          await cli.click();
          await page.keyboard.type('NAVN=Kontor 3 b', { delay: 10 });
          await page.keyboard.press('Enter');
          await waitMode('PLACE');
          await clickWorld(40, 60);
          await waitMode('NEXT_TAG');
          await cli.click();
          await page.keyboard.press('Enter');
          await waitNoCmd();
          fields = (await doc()).entities.filter((e) => e.type === 'text' && e.attDef);
          assert(fields.length === 2 && fields.some((f) => f.attDef.tag === 'NAVN' && f.attDef.defaultValue === 'Kontor 3 b'), `${w}: NAME=value keeps the spaces: ${JSON.stringify(fields.map((f) => f.attDef))}`);
          // BLOCK: window-select the rectangle and both fields, make the block.
          const a = await worldToPagePoint(page, -50, -50);
          const b = await worldToPagePoint(page, 500, 260);
          await page.mouse.move(a.x, a.y);
          await page.mouse.down();
          await page.mouse.move(b.x, b.y, { steps: 6 });
          await page.mouse.up();
          await waitRaf(page);
          assert((await summary()).selectionIds.length === 3, `${w}: rectangle + two fields selected (got ${(await summary()).selectionIds.length})`);
          await clickRibbonTool(page, /^Create Block$/i);
          await waitModal();
          await page.locator('.modal-card').getByLabel('Block Name').fill('DOOR_SIGN');
          await page.locator('.modal-card').getByRole('button', { name: /^Create Block \(/ }).click();
          await waitNoModal();
          const d = await doc();
          const blk = d.blocks.DOOR_SIGN;
          assert(blk && (blk.attDefs ?? []).map((x) => x.tag).sort().join(',') === 'NAVN,NR', `${w}: the fields become fields of the block: ${JSON.stringify(blk?.attDefs)}`);
          assert(blk.entities.every((e) => !(e.type === 'text' && e.attDef)), `${w}: no loose field label left inside the block`);
          assert(d.entities.every((e) => !(e.type === 'text' && e.attDef)), `${w}: the free fields are now in the copy`);
          const ins = d.entities.find((e) => e.type === 'insert' && e.blockName === 'DOOR_SIGN');
          assert(ins?.attributes?.NR === 'Rum 101' && ins.attributes.NAVN === 'Kontor 3 b', `${w}: the new copy carries the defaults: ${JSON.stringify(ins?.attributes)}`);
          assert(/fields placed before the block became its fields/.test(await logText()), `${w}: the history says what happened`);
          // INSERT now asks for them.
          await escAll();
          await openInsertDialog();
          assert(await page.getByTestId('insert-field-NR').inputValue() === 'Rum 101' && await page.getByTestId('insert-field-NAVN').inputValue() === 'Kontor 3 b', `${w}: INSERT asks for the new fields`);
          await page.keyboard.press('Escape');
          await waitNoModal();
          return 'Free field on the drawing (name shown), NAME=value with spaces, BLOCK turns both into block fields, INSERT asks for them';
        });

        assert(guards.telemetry.pageErrors.length === 0, `${w}: page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
