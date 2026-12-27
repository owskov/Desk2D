// Suite 08 · 8.G[attribute_entry] — field values typed on the command line, and ATTEDIT on several copies.
// Mouse and keyboard as a user (L3):
//  A. ATTDEF chained fields: NAME=value typed key by key keeps the whole value (spaces, æøå, ², =, empty), also
//     pasted text and text typed while the drawing has focus. Space on an empty line still ends ATTDEF, and Space
//     still runs a typed command elsewhere. The values survive Save as DXF and reopening.
//  B. ATTEDIT with two copies selected marks the copy being edited on the drawing, moves between the copies with
//     Next/Previous and the list, edits all copies at once only when chosen, never overwrites differing values
//     unseen, and each save is one undo step. Verb-first (nothing selected) still works.

import { readFileSync } from 'node:fs';

/** Synthetic public drawing: block ROOM (1000×600) with fields NR and AREA, three copies; block DOOR with NR. */
export function roomsDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  const rect = (w, h) => { line(0, 0, w, 0); line(w, 0, w, h); line(w, h, 0, h); line(0, h, 0, 0); };
  const attdef = (tag, x, y) => { p(0, 'ATTDEF'); p(8, '0'); p(10, x); p(20, y); p(30, 0); p(40, 60); p(1, '?'); p(3, tag); p(2, tag); p(70, 0); };
  const attrib = (tag, x, y, v) => { p(0, 'ATTRIB'); p(8, '0'); p(10, x); p(20, y); p(30, 0); p(40, 60); p(1, v); p(2, tag); p(70, 0); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$ACADVER'); p(1, 'AC1015'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'ROOM'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'ROOM');
  rect(1000, 600); attdef('NR', 100, 400); attdef('AREA', 100, 150);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'DOOR'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'DOOR');
  rect(400, 400); attdef('NR', 50, 200);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  [['A1', 0], ['A2', 2000], ['A3', 4000]].forEach(([nr, x]) => {
    p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'ROOM'); p(10, x); p(20, 0); p(30, 0);
    attrib('NR', x + 100, 400, nr); attrib('AREA', x + 100, 150, '12');
    p(0, 'SEQEND'); p(8, '0');
  });
  p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'DOOR'); p(10, 6000); p(20, 0); p(30, 0);
  attrib('NR', 6050, 200, 'D1');
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'ENDSEC'); p(0, 'EOF');
  return Buffer.from(L.join('\n') + '\n', 'utf8');
}

/** The values a chained ATTDEF line must keep exactly (typed key by key). */
const TYPED_FIELDS = [
  ['ROOMNAME=Rum 101', 'ROOMNAME', 'Rum 101'],
  ['YTA=14 m²', 'YTA', '14 m²'],
  ['NAVN=Æble ø å', 'NAVN', 'Æble ø å'],
  ['FORMULA=a=b c', 'FORMULA', 'a=b c'],
  ['EMPTY=', 'EMPTY', ''],
];

export default {
  id: 'attribute_entry',
  title: 'Field values typed with spaces (ATTDEF) and ATTEDIT on several selected copies',
  commands: ['ATTDEF', 'ATTEDIT'],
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
          throw new Error(`Timed out waiting for ${what}: ${JSON.stringify({ cmd: st.activeCommand, sel: st.selectionIds.length, modal: st.openModal })} log: ${(await logText()).slice(-400)}`);
        }
      };
      const waitCmd = (name) => waitFor(`command ${name}`, (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name);
      const waitNoCmd = () => waitFor('no active command', () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null);
      const waitModal = () => waitFor('the dialog', () => Boolean(document.querySelector('.modal-card')), null);
      const waitNoModal = () => waitFor('the dialog to close', () => !document.querySelector('.modal-card'), null);
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.move(pt.x, pt.y, { steps: 2 });
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const escAll = async () => {
        for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
        await waitRaf(page);
        if ((await summary()).selectionIds.length > 0) {
          await clickWorld(3000, -1500);
          await page.keyboard.press('Escape');
          await waitRaf(page);
        }
      };
      const doc = () => getActiveDoc(page);
      const rooms = async () => (await doc()).entities.filter((e) => e.type === 'insert' && e.blockName === 'ROOM').sort((a, b) => a.position.x - b.position.x);
      const roomAttr = async (i, tag) => (await rooms())[i]?.attributes?.[tag];
      const undo = async () => {
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        await page.keyboard.press('Control+z');
        await waitRaf(page);
      };
      const zoomAll = async () => {
        for (const input of ['ZOOM', 'W', '-300,-900', '6700,1500']) await submitCli(page, input);
        await waitRaf(page);
      };
      /** Share of pixels on the overlay canvas inside a world box drawn in the "being edited" amber. */
      const amberIn = async (x1, y1, x2, y2) => {
        const a = await worldToPagePoint(page, x1, y2);
        const b = await worldToPagePoint(page, x2, y1);
        return page.getByTestId('cad-overlay-canvas').evaluate((canvas, { a, b }) => {
          const r = canvas.getBoundingClientRect();
          const sx = canvas.width / r.width;
          const sy = canvas.height / r.height;
          const x0 = Math.max(0, Math.round((Math.min(a.x, b.x) - 12 - r.left) * sx));
          const y0 = Math.max(0, Math.round((Math.min(a.y, b.y) - 12 - r.top) * sy));
          const wPx = Math.max(1, Math.round((Math.abs(b.x - a.x) + 24) * sx));
          const hPx = Math.max(1, Math.round((Math.abs(b.y - a.y) + 24) * sy));
          const d = canvas.getContext('2d').getImageData(x0, y0, wPx, hPx).data;
          let amber = 0;
          for (let i = 0; i < d.length; i += 4) {
            // #fbbf24 (dark) / #d97706 (light): strong red, medium green, little blue.
            if (d[i + 3] > 150 && d[i] > 200 && d[i + 1] > 100 && d[i + 1] < 200 && d[i + 2] < 90) amber++;
          }
          return amber;
        }, { a, b });
      };
      /** The dialog card does not cover the copy (screen box of the block). */
      const cardCovers = async (x1, y1, x2, y2) => {
        const a = await worldToPagePoint(page, x1, y2);
        const b = await worldToPagePoint(page, x2, y1);
        const card = await page.locator('.modal-card').boundingBox();
        if (!card) return false;
        const box = { l: Math.min(a.x, b.x), r: Math.max(a.x, b.x), t: Math.min(a.y, b.y), b: Math.max(a.y, b.y) };
        return !(card.x >= box.r || card.x + card.width <= box.l || card.y >= box.b || card.y + card.height <= box.t);
      };
      const roomBox = (i) => [i * 2000, 0, i * 2000 + 1000, 600];
      const nav = page.getByTestId('attr-copy-nav');
      const navInfo = () => nav.evaluate((n) => ({ index: Number(n.getAttribute('data-copy-index')), count: Number(n.getAttribute('data-copy-count')), id: n.getAttribute('data-copy-id') }));
      const saveAsDxf = async (name) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId('save-as-fmt-dxf').click();
        let file = null;
        page.once('download', (d) => { file = d; });
        await page.getByTestId('save-as-confirm-btn').click();
        const dialog = page.getByTestId('confirm-dialog');
        const t0 = Date.now();
        while (Date.now() - t0 < 20000) {
          const text = await dialog.innerText({ timeout: 200 }).catch(() => '');
          if (/Did the download finish\?/.test(text)) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
          const verified = page.getByTestId('file-notice-download-verified');
          if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
          if (file && !(await dialog.isVisible().catch(() => false))) break;
          await page.waitForTimeout(100);
        }
        assert(file, 'DXF: no download');
        return readFileSync(await file.path());
      };
      const openBuffer = async (name, buffer) => {
        const tabs = await page.locator('.doc-tab').count();
        await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
        await page.waitForFunction(({ tabs, base }) => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(base)) && (s.entityCountsByType?.insert ?? 0) === 4;
        }, { tabs, base: name.replace(/\.[^.]+$/, '') }, { timeout: 15000 });
        await zoomAll();
      };

      try {
        await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
        await openBuffer('rooms.dxf', roomsDxf());

        await recordStep('Field value with spaces (ATTDEF)', 'Insert > Add Field > NR2 > click room > type NAME=value key by key', `Keyboard ${w}`, async () => {
          await escAll();
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Add Field$/i);
          await waitFor('cursor in the field name box', () => document.activeElement?.getAttribute('data-testid') === 'attdef-tag', null);
          await page.keyboard.type('NR2');
          await page.keyboard.press('Enter');
          await waitNoModal();
          await waitCmd('ATTDEF');
          await clickWorld(600, 500);
          await waitFor('next field prompt', () => window.__DESK2D_TEST__.getStateSummary().activeCommand?.mode === 'NEXT_TAG', null);
          const cli = page.getByTestId('cli-input');
          const placeNext = async (x, y) => {
            await waitFor('field placement', () => window.__DESK2D_TEST__.getStateSummary().activeCommand?.mode === 'PLACE', null);
            await clickWorld(x, y);
            await waitFor('next field prompt', () => window.__DESK2D_TEST__.getStateSummary().activeCommand?.mode === 'NEXT_TAG', null);
          };
          let y = 560;
          for (const [typed] of TYPED_FIELDS) {
            await cli.click();
            await page.keyboard.type(typed, { delay: 15 });
            await page.keyboard.press('Enter');
            await placeNext(700, (y -= 60));
          }
          // Pasted text (no key events) and text typed while the drawing has the focus.
          await cli.click();
          await page.keyboard.insertText('PASTED=Lim ind 7');
          await page.keyboard.press('Enter');
          await placeNext(700, (y -= 60));
          await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
          await page.keyboard.type('CANVAS=På tegningen 2', { delay: 15 });
          await page.keyboard.press('Enter');
          await placeNext(700, (y -= 60));
          // Space on an empty line still ends ATTDEF (as before).
          await cli.click();
          await page.keyboard.press(' ');
          await waitNoCmd();
          const defs = (await doc()).blocks.ROOM.attDefs;
          const want = [...TYPED_FIELDS.map(([, tag, value]) => [tag, value]), ['PASTED', 'Lim ind 7'], ['CANVAS', 'På tegningen 2']];
          for (const [tag, value] of want) {
            const def = defs.find((d) => d.tag === tag);
            assert(def && def.defaultValue === value, `${w}: field ${tag} must keep "${value}", got ${JSON.stringify(def?.defaultValue)} (log: ${(await logText()).slice(-300)})`);
          }
          const copies = await rooms();
          assert(copies.every((c) => c.attributes?.ROOMNAME === 'Rum 101' && c.attributes?.YTA === '14 m²'), `${w}: every copy must show the whole value: ${JSON.stringify(copies.map((c) => c.attributes))}`);
          // Space still runs a typed command where no value is typed.
          await cli.click();
          await page.keyboard.type('CIRCLE', { delay: 15 });
          await page.keyboard.press(' ');
          await waitCmd('CIRCLE');
          await page.keyboard.press('Escape');
          await waitNoCmd();
          return `${want.length} fields kept whole (spaces, æøå, ², =, empty, paste, drawing focus); empty Space ends ATTDEF; CIRCLE+Space still starts CIRCLE`;
        });

        await recordStep('Field values after saving (DXF)', 'Save As DXF > reopen', `File ${w}`, async () => {
          const bytes = await saveAsDxf(`rooms-fields-${w}`);
          // Letters outside ASCII are written as DXF \U+XXXX escapes (code page ANSI_1252 file).
          const text = bytes.toString('latin1').replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
          for (const value of ['Rum 101', '14 m²', 'Æble ø å', 'a=b c', 'Lim ind 7', 'På tegningen 2']) {
            assert(text.includes(value), `${w}: saved DXF must contain "${value}"`);
          }
          await openBuffer(`rooms-fields-${w}.dxf`, bytes);
          const defs = (await doc()).blocks.ROOM.attDefs;
          for (const [, tag, value] of TYPED_FIELDS) {
            assert(defs.find((d) => d.tag === tag)?.defaultValue === value, `${w}: reopened ${tag} must be "${value}", got ${JSON.stringify(defs.find((d) => d.tag === tag)?.defaultValue)}`);
          }
          const copies = await rooms();
          assert(copies.every((c) => c.attributes?.ROOMNAME === 'Rum 101' && c.attributes?.YTA === '14 m²' && c.attributes?.NR !== undefined),
            `${w}: reopened copies must keep the values: ${JSON.stringify(copies.map((c) => c.attributes))}`);
          return 'DXF holds every value; reopened block and copies keep them';
        });

        // B. ATTEDIT on two selected copies (reopened file: rooms A1, A2, A3 with AREA 12).
        await recordStep('ATTEDIT on two selected copies', 'Click room 1 + room 2 > Insert > Edit Values', `Noun-First ${w}`, async () => {
          await escAll();
          await clickWorld(500, 0);
          await clickWorld(2500, 0);
          assert((await summary()).selectionIds.length === 2, `${w}: two rooms must be selected`);
          const [r1, r2] = await rooms();
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Edit Values$/i);
          await waitModal();
          await nav.waitFor({ state: 'visible', timeout: 3000 });
          let info = await navInfo();
          assert(info.count === 2 && info.index === 1 && info.id === r1.id, `${w}: the dialog must say copy 1 of 2 and edit room 1: ${JSON.stringify(info)}`);
          assert(!(await cardCovers(...roomBox(0))), `${w}: the dialog must not cover the copy being edited`);
          assert((await amberIn(...roomBox(0))) > 30, `${w}: room 1 must be marked on the drawing`);
          assert((await amberIn(...roomBox(1))) < 10, `${w}: room 2 must not be marked as the one being edited`);
          // Edit copy 1 → only copy 1 changes, the dialog stays for the next copy.
          const u0 = (await summary()).undoDepth;
          const nrInput = page.locator('.modal-card [data-testid="attr-value-NR"]');
          await nrInput.fill('B1');
          // Unsaved typing: moving to another copy is held until Save or Cancel.
          assert(await page.getByTestId('attr-copy-next').isDisabled(), `${w}: Next must wait while a value is unsaved`);
          await nrInput.press('Enter');
          await waitRaf(page);
          assert(await roomAttr(0, 'NR') === 'B1' && await roomAttr(1, 'NR') === 'A2', `${w}: only room 1 may change (got ${await roomAttr(0, 'NR')}, ${await roomAttr(1, 'NR')})`);
          assert((await summary()).undoDepth - u0 === 1, `${w}: one save must be one undo step`);
          await page.getByTestId('attr-copy-next').click();
          info = await navInfo();
          assert(info.index === 2 && info.id === r2.id, `${w}: Next must go to room 2: ${JSON.stringify(info)}`);
          await waitRaf(page);
          assert((await amberIn(...roomBox(1))) > 30 && (await amberIn(...roomBox(0))) < 10, `${w}: the mark must move to room 2`);
          assert(await page.locator('.modal-card [data-testid="attr-value-NR"]').inputValue() === 'A2', `${w}: room 2 shows its own value`);
          await page.locator('.modal-card [data-testid="attr-value-NR"]').fill('B2');
          await page.locator('.modal-card [data-testid="attr-value-NR"]').press('Enter');
          await waitRaf(page);
          assert(await roomAttr(0, 'NR') === 'B1' && await roomAttr(1, 'NR') === 'B2', `${w}: room 2 gets B2, room 1 keeps B1`);
          // Previous and the list go back.
          await page.getByTestId('attr-copy-prev').click();
          assert((await navInfo()).id === r1.id, `${w}: Previous must go to room 1`);
          await page.getByTestId('attr-copy-select').selectOption({ index: 1 });
          assert((await navInfo()).id === r2.id, `${w}: the list must choose room 2`);
          // Close, then one Ctrl+Z undoes only the last save.
          await page.keyboard.press('Escape');
          await waitNoModal();
          await undo();
          assert(await roomAttr(0, 'NR') === 'B1' && await roomAttr(1, 'NR') === 'A2', `${w}: one undo must revert only room 2`);
          return 'Copy 1 of 2 marked and visible; edits hit only the shown copy; Next/Previous/list; Next waits for unsaved values; 1 undo per save';
        });

        await recordStep('ATTEDIT all selected copies at once', 'Edit Values > All selected copies > change AREA', `Noun-First ${w}`, async () => {
          await escAll();
          await clickWorld(500, 0);
          await clickWorld(2500, 0);
          assert((await summary()).selectionIds.length === 2, `${w}: two rooms must be selected`);
          await clickRibbonTool(page, /^Edit Values$/i);
          await waitModal();
          await page.getByTestId('attr-scope-all').check();
          await waitRaf(page);
          const nr = page.locator('.modal-card [data-testid="attr-value-NR"]');
          const area = page.locator('.modal-card [data-testid="attr-value-AREA"]');
          assert(await nr.inputValue() === '' && /B1/.test(await page.getByTestId('attr-values-varies-NR').innerText()), `${w}: differing NR must show as varies with both values`);
          assert(await area.inputValue() === '12', `${w}: shared AREA shows its value`);
          // The marks are drawn on the next frames after the scope change; a slower machine may need a few.
          let marks = [0, 0];
          for (let t = 0; t < 30 && !(marks[0] > 30 && marks[1] > 30); t++) {
            await waitRaf(page);
            marks = [await amberIn(...roomBox(0)), await amberIn(...roomBox(1))];
            if (!(marks[0] > 30 && marks[1] > 30)) await page.waitForTimeout(100);
          }
          assert(marks[0] > 30 && marks[1] > 30, `${w}: both copies are marked when all are edited (amber px ${JSON.stringify(marks)})`);
          const u0 = (await summary()).undoDepth;
          await area.fill('15');
          await area.press('Enter');
          await waitRaf(page);
          let copies = await rooms();
          assert(copies[0].attributes.AREA === '15' && copies[1].attributes.AREA === '15' && copies[2].attributes.AREA === '12', `${w}: AREA must change on the two selected copies only`);
          assert(copies[0].attributes.NR === 'B1' && copies[1].attributes.NR === 'A2', `${w}: differing NR values must stay untouched: ${copies[0].attributes.NR}, ${copies[1].attributes.NR}`);
          assert((await summary()).undoDepth - u0 === 1, `${w}: saving all copies must be one undo step`);
          // Typing into a varying field says it replaces the different values before saving.
          await nr.fill('X');
          assert(await page.getByTestId('attr-values-overwrite-NR').isVisible(), `${w}: replacing different values must be announced`);
          await nr.press('Enter');
          await waitRaf(page);
          copies = await rooms();
          assert(copies[0].attributes.NR === 'X' && copies[1].attributes.NR === 'X', `${w}: chosen value goes to both`);
          await page.keyboard.press('Escape');
          await waitNoModal();
          await undo();
          await undo();
          copies = await rooms();
          assert(copies[0].attributes.NR === 'B1' && copies[1].attributes.NR === 'A2' && copies[0].attributes.AREA === '12' && copies[1].attributes.AREA === '12', `${w}: two undos restore both saves`);
          return 'All copies only when chosen; varies shown with values; untouched varying fields kept; overwrite announced; 1 undo per save';
        });

        await recordStep('ATTEDIT with different blocks selected', 'Click room 1 + door > Edit Values', `Noun-First ${w}`, async () => {
          await escAll();
          await clickWorld(500, 0);
          await clickWorld(6200, 0);
          await clickRibbonTool(page, /^Edit Values$/i);
          await waitModal();
          assert((await navInfo()).count === 2, `${w}: two copies listed`);
          assert(await page.getByTestId('attr-scope-all').count() === 0 || await page.getByTestId('attr-scope-all').isDisabled(), `${w}: different blocks cannot be edited all at once`);
          await page.keyboard.press('Escape');
          await waitNoModal();
          return 'Room + door: one at a time only';
        });

        await recordStep('ATTEDIT with nothing selected', 'Insert > Edit Values > click room 3', `Verb-First ${w}`, async () => {
          await escAll();
          await clickRibbonTool(page, /^Edit Values$/i);
          await waitCmd('ATTEDIT');
          await clickWorld(4600, 300);
          await waitModal();
          assert(await nav.count() === 0, `${w}: one clicked copy needs no copy list`);
          const input = page.locator('.modal-card [data-testid="attr-value-NR"]');
          await input.fill('C3');
          await input.press('Enter');
          await waitNoModal();
          assert(await roomAttr(2, 'NR') === 'C3', `${w}: the clicked copy gets the value`);
          // From the field dialog with nothing selected: a button picks the copy on the drawing.
          await escAll();
          await clickRibbonTool(page, /^Add Field$/i);
          await waitModal();
          await page.getByTestId('attr-values-pick-btn').click();
          await waitNoModal();
          await waitCmd('ATTEDIT');
          await page.keyboard.press('Escape');
          await waitNoCmd();
          return 'Verb-first pick opens the clicked copy; the field dialog offers "pick on the drawing"';
        });

        assert(guards.telemetry.pageErrors.length === 0, `${w}: page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
  },
};
