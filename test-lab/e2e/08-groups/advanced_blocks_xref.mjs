// Suite 08 · 8.G[advanced_blocks_xref] — Block Editor, Attributes & XREFs (L3, mouse-first).
//
// Test cases = the group's internal review checklist (owner flows):
//   give table 4 a seat number · add a field to a block · attach the architect's plan at 0,0 · clip an Xref ·
//   make a table stretchable · save a block as a file (modern DWG, not AC1004) · sync fields · name *U blocks ·
//   edit/save/cancel a block in the canvas · bind an Xref.
// Every command of the group is covered for Ribbon reachability, verb-first, noun-first, canvas placement,
// correct outcome (data asserted), actionable errors and Esc/Undo (see ./README.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Synthetic public drawing (no customer data): desk block SKRIVEBORD with field PLADS; table 4 is an old copy
 *  without the ATTRIB; plus one unnamed block *U7 as created by other CAD programs. */
function makeOfficeDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'SKRIVEBORD'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'SKRIVEBORD');
  line(0, 0, 1600, 0); line(1600, 0, 1600, 800); line(1600, 800, 0, 800); line(0, 800, 0, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 800); p(20, 400); p(30, 0); p(40, 120); p(1, '?'); p(3, 'Plads'); p(2, 'PLADS'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'BLOCK'); p(8, '0'); p(2, '*U7'); p(70, 1); p(10, 0); p(20, 0); p(30, 0); p(3, '*U7');
  line(0, 0, 500, 0); line(500, 0, 500, 500); line(500, 500, 0, 500); line(0, 500, 0, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  [0, 2000, 4000, 6000].forEach((x, i) => {
    const hasAttr = i < 3;
    p(0, 'INSERT'); p(8, '0'); if (hasAttr) p(66, 1); p(2, 'SKRIVEBORD'); p(10, x); p(20, 0); p(30, 0);
    if (hasAttr) {
      p(0, 'ATTRIB'); p(8, '0'); p(10, x + 800); p(20, 400); p(30, 0); p(40, 120); p(1, String(i + 1)); p(2, 'PLADS'); p(70, 0);
      p(0, 'SEQEND'); p(8, '0');
    }
  });
  p(0, 'INSERT'); p(8, '0'); p(2, '*U7'); p(10, 0); p(20, -2000); p(30, 0);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

/** Synthetic architect plan in the same coordinate system (walls around the four tables). */
function makeArchitectDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2) => { p(0, 'LINE'); p(8, 'A-WALL'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'ENTITIES');
  line(-200, -200, 8200, -200); line(8200, -200, 8200, 4200); line(8200, 4200, -200, 4200); line(-200, 4200, -200, -200);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

/** Synthetic sheet: title block TB (no fields yet) placed on the layout (paper space, group 67 = 1). */
function makeSheetDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'TB'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'TB');
  line(0, 0, 400, 0); line(400, 0, 400, 270); line(400, 270, 0, 270); line(0, 270, 0, 0);
  p(0, 'TEXT'); p(8, '0'); p(10, 20); p(20, 20); p(30, 0); p(40, 5); p(1, 'TITLE');
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  line(0, 0, 1000, 0);
  p(0, 'INSERT'); p(8, '0'); p(67, 1); p(2, 'TB'); p(10, 10); p(20, 10); p(30, 0);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

export default {
  id: 'advanced_blocks_xref',
  title: 'Block Editor, Attributes & XREFs — fields, grips, WBLOCK (DWG R2000), Xref attach/clip/bind',
  commands: [
    'BEDIT', 'BSAVE', 'BCLOSE', 'WBLOCK', 'ATTDEF', 'ATTEDIT', 'ATTSYNC',
    'XREF', 'XATTACH', 'XCLIP', 'XBIND', 'DYNBLOCKEDITOR', 'RENAMEANONBLOCKS',
  ],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const width = Number(process.env.SUITE08_BLOCKS_WIDTH);
    const { page, context, guards } = await ctx.openWorkflowPage(width ? { viewport: { width, height: width >= 1920 ? 1080 : 800 } } : undefined);
    const evidence = process.env.SUITE08_BLOCKS_SCREENSHOTS;
    const capture = async (label) => {
      if (!evidence) return;
      const dir = path.join(evidence, String(page.viewportSize().width));
      fs.mkdirSync(dir, { recursive: true });
      await waitRaf(page);
      await page.screenshot({ path: path.join(dir, `${label}.png`) });
    };
    let step = 0;
    const recordStep = (title, entry, mode, action) => ctx.recordStep(title, entry, mode, async () => {
      const result = await action();
      await capture(`${String(++step).padStart(2, '0')}-${title.replace(/[^a-z0-9]+/gi, '-').replace(/-$/, '').toLowerCase()}`);
      return result;
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-blocks-'));
    const officePath = path.join(tmpDir, 'Office.dxf');
    const archPath = path.join(tmpDir, 'Architect.dxf');
    fs.writeFileSync(officePath, makeOfficeDxf());
    fs.writeFileSync(archPath, makeArchitectDxf());

    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const activeName = async () => (await summary()).activeCommand?.name ?? null;
    const logText0 = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join(' ⏎ '));
    /** Wait with a readable failure: what was expected and what the app actually shows. */
    const waitFor = async (what, fn, arg) => {
      try {
        await page.waitForFunction(fn, arg, { timeout: 4000 });
      } catch {
        const st = await page.evaluate(() => {
          const s = window.__DESK2D_TEST__.getStateSummary();
          return { cmd: s.activeCommand?.name ?? null, prompt: s.activeCommand?.prompt ?? null, sel: s.selectionIds?.length ?? 0, modal: document.querySelector('.modal-card .modal-header h3')?.textContent ?? null };
        });
        throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(st)} log: ${(await logText0()).slice(-300)}`);
      }
    };
    const waitCmd = (name) => waitFor(`command ${name}`, (n) => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === n, name);
    const waitNoCmd = () => waitFor('no active command', () => !window.__DESK2D_TEST__.getStateSummary().activeCommand, null);
    const waitNoModal = () => waitFor('dialog to close', () => !document.querySelector('.modal-card'), null);
    const fitsOnOneLine = (locator) => locator.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      const fontSize = parseFloat(getComputedStyle(element).fontSize);
      return text.height > 0 && text.height <= 1.45 * fontSize &&
        text.left >= bounds.left - 1 && text.right <= bounds.right + 1 &&
        text.top >= bounds.top - 1 && text.bottom <= bounds.bottom + 1;
    });
    const logText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));
    const escAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
      // Verb-first steps need 0 selection: click an empty spot of the drawing (as a user would).
      if (!(await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeCommand)) && (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds?.length ?? 0)) > 0) {
        const pt = await worldToPagePoint(page, 3000, -1000);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      }
    };
    const clickWorld = async (x, y) => {
      const pt = await worldToPagePoint(page, x, y);
      await page.mouse.move(pt.x, pt.y, { steps: 2 });
      await page.mouse.click(pt.x, pt.y);
      await waitRaf(page);
    };
    const canvasPatch = async (x1, y1, x2, y2) => {
      const a = await worldToPagePoint(page, x1, y1);
      const b = await worldToPagePoint(page, x2, y2);
      return page.getByTestId('cad-scene-canvas').evaluate((canvas, { a, b }) => {
        const bounds = canvas.getBoundingClientRect();
        const sx = canvas.width / bounds.width;
        const sy = canvas.height / bounds.height;
        const data = canvas.getContext('2d').getImageData(
          Math.floor((Math.min(a.x, b.x) - bounds.x) * sx), Math.floor((Math.min(a.y, b.y) - bounds.y) * sy),
          Math.max(1, Math.floor(Math.abs(b.x - a.x) * sx)), Math.max(1, Math.floor(Math.abs(b.y - a.y) * sy)),
        ).data;
        let brightPixels = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] > 170 && data[i + 1] > 170 && data[i + 2] > 170 && data[i + 3] > 170) brightPixels++;
        }
        return brightPixels;
      }, { a, b });
    };
    const inserts = (doc) => doc.entities.filter((e) => e.type === 'insert');
    const tableAt = (doc, x) => inserts(doc).find((e) => e.blockName === 'SKRIVEBORD' && Math.abs(e.position.x - x) < 1e-6);
    const undo = async () => {
      await page.keyboard.press('Control+z');
      await waitRaf(page);
    };
    const openOffice = async () => {
      await page.setInputFiles('[data-testid="file-open-input"]', officePath);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.insert ?? 0) === 5, null, { timeout: 8000 });
      await submitCli(page, 'ZE');
      await waitRaf(page);
      await escAll();
    };

    let wblockFile = null;
    try {
      await openOffice();

      // 1. Ribbon reachability + verb-first with 0 selection (no dead ends, actionable messages).
      await recordStep('Blocks & Xref Ribbon (0 selection)', 'Insert > block, field and Xref tools', 'Verb-First (0 selection)', async () => {
        await clickRibbonTab(page, 'Insert');
        const labels = ['Block Editor', 'Add Field', 'Edit Values', 'Sync Fields', 'Add Grips', 'Name Blocks', 'WBlock', 'Xrefs', 'Attach Xref', 'Clip Block / Xref', 'Bind Xref'];
        for (const l of labels) {
          const button = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: new RegExp(`^${l}$`, 'i') });
          assert(await button.count() === 1 && await button.isVisible(), `Ribbon button "${l}" must be visible on Insert (Preview ON)`);
          assert(await button.evaluate((element) => {
            const buttonBox = element.getBoundingClientRect();
            const strip = element.closest('.cad-ribbon-strip').getBoundingClientRect();
            return buttonBox.left >= strip.left - 1 && buttonBox.right <= strip.right + 1;
          }), `Ribbon button "${l}" must fit without scrolling`);
        }
        const opened = [];
        for (const [label, expectTitle] of [
          [/^Block Editor$/i, /Block Editor/i],
          [/^Add Field$/i, /Block Attributes/i],
          [/^Sync Fields$/i, /Sync Fields/i],
          [/^WBlock$/i, /Save as New Drawing File/i],
          [/^Xrefs$/i, /Xref/i],
        ]) {
          await escAll();
          await clickRibbonTool(page, label);
          const st = await inspectOpenModalForDeadEnd(page);
          assert(st.open && expectTitle.test(st.title), `${label} must open its dialog (got ${JSON.stringify(st)})`);
          assert(!st.deadEnd, `${label} opened a dead-end modal: ${JSON.stringify(st)}`);
          opened.push(st.title);
          await page.keyboard.press('Escape');
          await waitNoModal();
        }
        await submitCli(page, 'JSRUN');
        const scripts = page.getByTestId('script-console');
        await scripts.waitFor({ state: 'visible', timeout: 4000 });
        assert(await scripts.getByTestId('script-lang-js').getAttribute('aria-selected') === 'true',
          'JSRUN must open the dock on JavaScript');
        assert((await page.getByRole('dialog', { name: 'Desk2D Studio' }).count()) === 0,
          'JSRUN must leave dynamic block authoring to the block tools');
        await capture('js-macro-dock');
        await page.keyboard.press('Escape');
        await scripts.waitFor({ state: 'hidden', timeout: 4000 });
        await waitNoModal();
        // Add Grips (0 selection) goes straight to the canvas: click the block; chips switch type or open the full dialog.
        await escAll();
        await clickRibbonTool(page, /^Add Grips$/i);
        await waitCmd('DYNBLOCKEDITOR');
        assert((await page.locator('.modal-card').count()) === 0, 'Add Grips must not open a dialog when a block is on screen');
        assert((await page.locator('.cli-opt-chip', { hasText: /More options/ }).count()) >= 1, 'Add Grips must offer "More options…" (full grip dialog)');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        opened.push('Add Grips → canvas');
        // ATTSYNC with an out-of-date copy lists it before changing anything.
        await clickRibbonTool(page, /^Sync Fields$/i);
        const syncText = await page.locator('[data-testid="attsync-section"]').innerText();
        assert(/SKRIVEBORD/.test(syncText) && /1 of 4/.test(syncText) && /PLADS/.test(syncText), `ATTSYNC must preview "1 of 4 copies lack PLADS" (got "${syncText.slice(0, 160)}")`);
        await page.keyboard.press('Escape');
        await waitNoModal();
        // Clip Block / Xref with blocks but no Xref (blok-beskaering-01): it asks for the block, Xref or image to clip.
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        assert(/Click the block, Xref or image to clip/i.test((await summary()).activeCommand?.prompt ?? ''), 'Clip Block / Xref must ask for the block to clip');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        return `Opened: ${opened.join(' | ')}; ATTSYNC preview + XCLIP pick verified`;
      });

      // 2. Table 4 (no ATTRIB) gets a seat number — Properties (noun-first, 2 clicks) and ATTEDIT (verb-first pick).
      await recordStep('Edit attribute values (ATTEDIT / Properties)', 'Click table > Properties field > Enter; ATTEDIT > click block', 'Noun-First + Verb-First', async () => {
        await escAll();
        await clickWorld(6800, 0);
        if ((await page.locator('[data-testid="attr-value-PLADS"]').count()) === 0) await page.keyboard.press('Control+1');
        const input = page.locator('[data-testid="attr-value-PLADS"]').first();
        await input.waitFor({ state: 'visible', timeout: 3000 });
        assert((await page.locator('[data-testid="attr-values-missing-hint"]').count()) >= 1, 'Properties must explain that table 4 has no stored PLADS yet');
        assert(await page.getByRole('button', { name: 'Sync 1 copy of "SKRIVEBORD"', exact: true }).isVisible(), 'Properties must offer one contextual sync action');
        const u0 = (await summary()).undoDepth;
        await input.click();
        await input.fill('4');
        await input.press('Enter');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(tableAt(doc, 6000)?.attributes?.PLADS === '4', `Table 4 must get PLADS=4 (got ${JSON.stringify(tableAt(doc, 6000)?.attributes)})`);
        assert((await summary()).undoDepth - u0 === 1, 'One value edit must be exactly one undo step');
        // Leave the text box (as a user does by moving to the drawing) — inside a text box Ctrl+Z undoes typing only.
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        await undo();
        doc = await getActiveDoc(page);
        assert(tableAt(doc, 6000)?.attributes?.PLADS !== '4', 'Undo must revert the seat number');
        await page.keyboard.press('Control+y');
        await waitRaf(page);

        // ATTEDIT verb-first: asks to click the block, then the values dialog opens on that copy; Save closes it.
        await escAll();
        await clickRibbonTool(page, /^Edit Values$/i);
        await waitCmd('ATTEDIT');
        await clickWorld(4800, 200); // inside table 3 (not on an edge)
        const dlgInput = page.locator('.modal-card [data-testid="attr-value-PLADS"]');
        await dlgInput.waitFor({ state: 'visible', timeout: 3000 });
        await waitFor('the cursor in the first ATTEDIT value', () => document.activeElement?.closest('.modal-card') && document.activeElement?.getAttribute('data-testid') === 'attr-value-PLADS', null);
        await dlgInput.fill('33');
        await capture('attedit-values');
        await dlgInput.press('Enter');
        await waitNoModal();
        doc = await getActiveDoc(page);
        assert(tableAt(doc, 4000)?.attributes?.PLADS === '33', 'ATTEDIT must store the value on the clicked copy');
        // Esc cancels the pick without side effects
        await escAll();
        await submitCli(page, 'ATTEDIT');
        await waitCmd('ATTEDIT');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        return 'Table 4 PLADS via Properties (1 undo step, undo/redo ok); ATTEDIT click-inside pick + Save closes; Esc cancels';
      });

      // 3. ATTSYNC one click.
      await recordStep('Sync fields (ATTSYNC)', 'Insert > Sync Fields > Sync All', 'Verb-First', async () => {
        await escAll();
        await undo(); // back to table 4 without PLADS (undo ATTEDIT 33, then seat number)
        await undo();
        let doc = await getActiveDoc(page);
        assert(tableAt(doc, 6000)?.attributes?.PLADS === undefined, 'Precondition: table 4 has no PLADS');
        await clickRibbonTool(page, /^Sync Fields$/i);
        const dialog = page.locator('.modal-card');
        assert(await dialog.getByRole('heading', { name: 'Sync Fields (ATTSYNC)' }).isVisible(), 'ATTSYNC must open its own preview');
        assert(await dialog.getByText('Add PLADS with the default value').isVisible(), 'The sync preview must name the missing field');
        assert(await dialog.getByRole('button', { name: 'Sync 1 copy', exact: true }).isEnabled(), 'The singular sync button must offer one direct action');
        assert(await dialog.locator('[data-testid="attdef-place-btn"], [data-testid="attr-values-editor"]').count() === 0, 'The sync preview must only show relevant actions');
        await capture('attsync-one-copy');
        await page.locator('[data-testid="attsync-all-btn"]').click();
        await waitNoModal(); // result visible, not covered by the dialog
        doc = await getActiveDoc(page);
        assert(tableAt(doc, 6000)?.attributes?.PLADS === '?', `ATTSYNC must give table 4 the default "?" (got ${JSON.stringify(tableAt(doc, 6000)?.attributes)})`);
        assert(tableAt(doc, 0)?.attributes?.PLADS === '1', 'ATTSYNC must keep existing values');
        await undo();
        doc = await getActiveDoc(page);
        assert(tableAt(doc, 6000)?.attributes?.PLADS === undefined, 'One undo must revert ATTSYNC');
        return 'Sync All gives table 4 PLADS="?", keeps 1/2/3; one undo reverts';
      });

      // 4. ATTDEF: field placed with the mouse on the clicked block, at the block text height; chained second field; Esc/Undo.
      await recordStep('Add a field (ATTDEF)', 'Insert > Add Field > type name > Enter > click block', 'Canvas Placement (ghost + snap)', async () => {
        await escAll();
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Add Field$/i);
        assert(await page.locator('[data-testid="attdef-block"] option', { hasText: 'SKRIVEBORD (1 field)' }).count() === 1, 'The block list must use singular field counts');
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'attdef-tag', null, { timeout: 3000 });
        const heightField = page.getByRole('textbox', { name: 'Text height' });
        assert(await heightField.getAttribute('placeholder') === 'Auto (picked block)', 'An unknown target must not advertise a guessed height');
        await page.getByTestId('attdef-block').selectOption('SKRIVEBORD');
        assert(await heightField.getAttribute('placeholder') === '120 (block text)', 'A chosen block must advertise its real inferred height');
        await page.getByTestId('attdef-block').selectOption('');
        await page.getByTestId('attdef-tag').focus();
        await page.keyboard.type('REV');
        await capture('attdef-field-form');
        await page.keyboard.press('Tab');
        await page.keyboard.type('A');
        await page.keyboard.press('Enter');
        await waitNoModal();
        await waitCmd('ATTDEF');
        // Click outside every block: refused with guidance, nothing added.
        await clickWorld(3000, -1000);
        assert(/Click on the block/i.test(await logText()), 'A click beside the blocks must explain to click on a block');
        await clickWorld(2260, 530); // inside table 2, away from outline snaps at both widths
        await capture('attdef-field-placed');
        let doc = await getActiveDoc(page);
        const rev = doc.blocks.SKRIVEBORD?.attDefs?.find((a) => a.tag === 'REV');
        assert(rev && Math.abs(rev.height - 120) < 1e-6, `REV must use the block text height 120 (got ${rev?.height})`);
        // ~2 screen pixels at this zoom (≈5 drawing units per pixel)
        assert(Math.abs(rev.position.x - 260) < 15 && Math.abs(rev.position.y - 530) < 15, `REV must land where clicked (block space ≈260,530), got ${JSON.stringify(rev.position)}`);
        assert(inserts(doc).filter((e) => e.blockName === 'SKRIVEBORD').every((e) => e.attributes?.REV === 'A'), 'Every copy must get REV=A');
        // Chained: next field typed straight away.
        await submitCli(page, 'DATE=2026-12-07');
        await clickWorld(2100, 500);
        await submitCli(page, '');
        await waitNoCmd();
        doc = await getActiveDoc(page);
        const date = doc.blocks.SKRIVEBORD?.attDefs?.find((a) => a.tag === 'DATE');
        assert(date && date.defaultValue === '2026-12-07' && Math.abs(date.height - 120) < 1e-6, `Chained DATE field wrong: ${JSON.stringify(date)}`);
        // Undo removes exactly the last field.
        await undo();
        doc = await getActiveDoc(page);
        assert(!doc.blocks.SKRIVEBORD.attDefs.some((a) => a.tag === 'DATE') && doc.blocks.SKRIVEBORD.attDefs.some((a) => a.tag === 'REV'), 'One undo must remove only the last field');
        // Esc during placement adds nothing.
        await clickRibbonTool(page, /^Add Field$/i);
        await waitFor('cursor in the field name box', () => document.activeElement?.getAttribute('data-testid') === 'attdef-tag', null);
        await page.keyboard.type('TMP');
        await page.keyboard.press('Enter');
        await waitCmd('ATTDEF');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        doc = await getActiveDoc(page);
        assert(!doc.blocks.SKRIVEBORD.attDefs.some((a) => a.tag === 'TMP'), 'Esc must not add the field');
        return 'REV placed by click at 260,530 height 120 on all copies; chained DATE=…; undo/Esc verified';
      });

      // 5. Dynamic grips: noun-first width grip in 3 clicks; verb-first via Block Editor tab; undo.
      await recordStep('Make a table stretchable (DYNBLOCKEDITOR)', 'Click table > Add Grips > click right edge', 'Noun-First + Canvas Placement', async () => {
        await escAll();
        await clickWorld(800, 0);
        await clickRibbonTool(page, /^Add Grips$/i);
        await waitCmd('DYNBLOCKEDITOR');
        assert((await page.locator('.modal-card').count()) === 0, 'Noun-first Dynamic Grips must not open a dialog');
        await clickWorld(1600, 400);
        let doc = await getActiveDoc(page);
        const grip = doc.blocks.SKRIVEBORD.dynamicParams?.[0];
        assert(grip?.kind === 'stretch' && grip.axis === 'x' && Math.abs(grip.position.x - 1600) < 1, `Width grip must sit on the right edge: ${JSON.stringify(grip)}`);
        await capture('dynblockeditor-width-grip');
        const widthOffset = page.getByRole('textbox', { name: 'Width offset (mm)' });
        assert(await widthOffset.isVisible() && Number(await widthOffset.inputValue()) === 0,
          'Properties must present the initial zero as an offset in drawing units');
        await widthOffset.fill('400');
        await widthOffset.press('Enter');
        await waitRaf(page);
        assert(tableAt(await getActiveDoc(page), 0)?.dynamicValues?.stretchX === 400, 'Entering a width offset of 400 must store a stretch of +400');
        await undo();
        await clickWorld(800, 0);
        const widthAnchor = await worldToPagePoint(page, grip.position.x, grip.position.y);
        const widthDestination = await worldToPagePoint(page, 1780, grip.position.y);
        const undoBeforeCancel = (await summary()).undoDepth;
        await page.mouse.move(widthAnchor.x, widthAnchor.y);
        await page.mouse.down();
        await page.mouse.click(widthAnchor.x, widthAnchor.y, { button: 'right' });
        await page.mouse.move(widthDestination.x, widthDestination.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        assert(!tableAt(await getActiveDoc(page), 0)?.dynamicValues?.stretchX, 'Right-click must cancel a held Width grip');

        const viewport = await page.getByTestId('cad-viewport').boundingBox();
        await page.mouse.move(widthAnchor.x, widthAnchor.y);
        await page.mouse.down();
        await page.mouse.move(viewport.x + viewport.width + 3, widthAnchor.y);
        await page.mouse.up();
        await clickWorld(2800, 0);
        await waitRaf(page);
        const otherTable = tableAt(await getActiveDoc(page), 2000);
        const afterCancel = await summary();
        assert(afterCancel.selectionIds.includes(otherTable.id) && afterCancel.undoDepth === undoBeforeCancel,
          'Releasing outside must cancel the grip and leave the next selection and Undo unaffected');
        assert(!tableAt(await getActiveDoc(page), 0)?.dynamicValues?.stretchX, 'Releasing outside must leave Width unchanged');
        await escAll();
        await clickWorld(800, 0);

        await page.mouse.move(widthAnchor.x, widthAnchor.y);
        await page.mouse.down();
        await page.mouse.move(widthDestination.x, widthDestination.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        const stretch = tableAt(await getActiveDoc(page), 0)?.dynamicValues?.stretchX;
        assert(stretch !== undefined && Math.abs(stretch - 180) < 15, `Releasing the Width grip must stretch the table, got ${stretch}`);
        await capture('dynblockeditor-width-dragged');
        await undo();
        assert(!tableAt(await getActiveDoc(page), 0)?.dynamicValues?.stretchX, 'One undo must restore the table width');
        await undo();
        doc = await getActiveDoc(page);
        assert(!(doc.blocks.SKRIVEBORD.dynamicParams ?? []).length, 'One undo must remove the grip');
        // Verb-first: Add Grips > click the block (no dialog, no dropdown); Depth via chip.
        await escAll();
        await page.keyboard.press('Escape');
        await clickRibbonTool(page, /^Add Grips$/i);
        await waitCmd('DYNBLOCKEDITOR');
        assert((await page.locator('.modal-card').count()) === 0, 'Verb-first Add Grips must go straight to the canvas');
        // Clicking empty canvas is refused (stays in the command, nothing added).
        await clickWorld(1800, -480);
        assert(!((await getActiveDoc(page)).blocks.SKRIVEBORD.dynamicParams ?? []).length, 'A click beside the block must not add a grip');
        await waitCmd('DYNBLOCKEDITOR');
        await page.locator('.cli-opt-chip', { hasText: /Depth/ }).first().click();
        await clickWorld(2800, 800);
        doc = await getActiveDoc(page);
        const depth = doc.blocks.SKRIVEBORD.dynamicParams?.[0];
        assert(depth?.kind === 'stretch' && depth.axis === 'y' && Math.abs(depth.position.y - 800) < 1, `Depth grip wrong: ${JSON.stringify(depth)}`);
        await undo();
        // "More options…" still opens the full grip dialog (name, field link, auto-wipeout).
        await escAll();
        await clickRibbonTool(page, /^Add Grips$/i);
        await waitCmd('DYNBLOCKEDITOR');
        await page.locator('.cli-opt-chip', { hasText: /More options/ }).first().click();
        await page.locator('[data-testid="dyngrip-place-btn"]').waitFor({ state: 'visible', timeout: 5000 });
        await capture('dynblockeditor-options');
        await page.keyboard.press('Escape');
        await waitNoModal();
        await clickWorld(800, 0);
        await clickRibbonTool(page, /^Add Grips$/i);
        await waitCmd('DYNBLOCKEDITOR');
        await clickWorld(1600, 400); // keep this Width grip for the WBLOCK readback
        return 'Width grip at x=1600 in 3 clicks (no dialog); verb-first: Add Grips > Depth chip > click block (3 clicks, miss refused); More options opens dialog; undo verified';
      });

      // 6. Name unnamed blocks with a preview list.
      await recordStep('Name unnamed blocks (RENAMEANONBLOCKS)', 'Insert > Name Blocks > type name > Rename', 'Verb-First', async () => {
        await escAll();
        await clickRibbonTool(page, /^Name Blocks$/i);
        assert(await page.getByRole('heading', { name: 'Name Blocks (RENAMEANONBLOCKS)' }).isVisible(), 'The rename workflow must have its own title');
        await page.locator('[data-testid="anon-name-0"]').fill('Shelf');
        await capture('renameanonblocks-preview');
        await page.locator('[data-testid="anon-rename-btn"]').click();
        await waitNoModal();
        let doc = await getActiveDoc(page);
        assert(doc.blocks.Shelf && !doc.blocks.SHELF && !doc.blocks['*U7'], `*U7 must become Shelf, spelled as typed (blocks: ${Object.keys(doc.blocks).join(',')})`);
        assert(inserts(doc).some((e) => e.blockName === 'Shelf'), 'The copy must follow the new name');
        await undo();
        doc = await getActiveDoc(page);
        assert(doc.blocks['*U7'], 'Undo must restore *U7');
        return '*U7 → Shelf (as typed) incl. its copy; undo restores';
      });

      // 7. BEDIT / BSAVE / BCLOSE in the canvas.
      await recordStep('Edit a block in the canvas (BEDIT/BSAVE/BCLOSE)', 'Click table > Block Editor > Edit Geometry in Canvas > Save / Cancel', 'Noun-First', async () => {
        await escAll();
        await clickWorld(800, 0);
        await clickRibbonTool(page, /^Block Editor$/i);
        const selectedOption = page.getByTestId('bedit-block-select').locator('option:checked');
        const contents = (await selectedOption.innerText()).match(/^SKRIVEBORD \((\d+ objects and \d+ fields)\)$/)?.[1];
        assert(contents, 'BEDIT block picker must distinguish geometry objects from fields');
        await page.locator('[data-testid="bedit-edit-geometry-btn"]').click();
        await waitNoModal();
        await waitRaf(page);
        assert((await logText()).includes(`in isolated canvas (${contents})`), 'The BEDIT log must match the block picker counts');
        const before = (await getActiveDoc(page)).blocks.SKRIVEBORD.entities.length;
        const oldInk = await canvasPatch(800, 394, 1190, 535);
        const newInk = await canvasPatch(450, 180, 840, 315);
        assert(oldInk > newInk + 25, 'BEDIT must draw the field name on the canvas');
        await capture('bedit-field-name-before');
        const geometry = (id) => page.evaluate((entityId) => window.__DESK2D_TEST__.getEntityGeometry(entityId), id);
        await clickWorld(826, 445);
        const [fieldId] = (await summary()).selectionIds;
        const field = fieldId ? await geometry(fieldId) : null;
        assert(field?.type === 'text' && field.text === 'PLADS', 'Clicking the label must select the field');
        const inspector = page.getByTestId('bedit-field-properties');
        assert(await inspector.getByText('PLADS', { exact: true }).isVisible(), 'The field name must appear in Properties');
        assert(await inspector.locator('textarea, input[type="text"]:not([data-number-input]), select').count() === 2, 'Only the default and prompt are editable, never the tag');
        const setField = async (id, value) => {
          const box = inspector.locator('#bedit-' + id);
          await box.fill(value);
          await box.press('Enter');
          await waitRaf(page);
        };
        await setField('defaultValue', 'Reserved');
        await setField('prompt', 'Seat number');
        assert(await inspector.locator('input[data-number-input]').count() === 4, 'Properties must expose position, height, and rotation');
        await capture('bedit-field-properties');
        const undoBeforeFieldCommands = (await summary()).undoDepth;
        await submitCli(page, 'TXTEXP');
        await waitRaf(page);
        assert((await logText()).includes('Block fields cannot be converted to other objects') && await inspector.isVisible(),
          'Converting a field to strokes must leave it in place and explain why');
        await submitCli(page, 'COPY');
        await submitCli(page, '800,400');
        await submitCli(page, '450,185');
        await waitRaf(page);
        assert((await logText()).includes('Block fields have unique names') && (await summary()).undoDepth === undoBeforeFieldCommands,
          'COPY must explain how to add a field and leave no plain text duplicate or undo step');
        await page.keyboard.press('Escape');
        await clickWorld(826, 445);
        await clickRibbonTool(page, /^Create Block$/i);
        const blockDialog = page.locator('.modal-card');
        await blockDialog.getByLabel('Block Name').fill('FIELD_AS_GEOMETRY');
        // The label reads "Turn the selected object into a block insert" since 9194fa2c3 (all 13 languages).
        await blockDialog.getByRole('checkbox', { name: /^Turn the (\d+ )?selected objects? into a block insert$/i }).uncheck();
        await blockDialog.getByRole('button', { name: /^Create Block \(/ }).click();
        await waitNoModal();
        await waitRaf(page);
        assert(!(await getActiveDoc(page)).blocks.FIELD_AS_GEOMETRY && await inspector.isVisible() &&
          (await logText()).includes('Select geometry without block fields'),
          'BLOCK without conversion must keep the field intact and refuse to create a loose label');
        const anchor = await worldToPagePoint(page, 800, 400);
        const destination = await worldToPagePoint(page, 450, 185);
        await page.mouse.move(anchor.x, anchor.y);
        await page.mouse.down();
        await page.mouse.move(destination.x, destination.y, { steps: 6 });
        await page.mouse.up();
        await waitRaf(page);
        const moved = await geometry(field.id);
        assert(Math.abs(moved.position.x - 450) < 5 && Math.abs(moved.position.y - 185) < 5, 'The field grip must follow the mouse');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(await canvasPatch(450, 180, 840, 315) > newInk + 25 && await canvasPatch(800, 394, 1190, 535) < oldInk - 25,
          'Moving the field must move the text pixels from the old spot to the new one');
        await capture('bedit-field-name-moved');
        await submitCli(page, 'LINE');
        await submitCli(page, '100,100');
        await submitCli(page, '300,100');
        await submitCli(page, '');
        const movedAnchor = await worldToPagePoint(page, moved.position.x, moved.position.y);
        await clickWorld(moved.position.x + 26, moved.position.y + 45);
        await page.mouse.click(movedAnchor.x, movedAnchor.y);
        await page.keyboard.press('Control+x');
        await waitRaf(page);
        assert(!await geometry(field.id), 'Cut must remove the field from the editor until pasted');
        const undoAfterCut = (await summary()).undoDepth;
        await clickWorld(800, 0);
        await waitRaf(page);
        assert((await summary()).selectionIds.length === 1 && (await summary()).undoDepth === undoAfterCut,
          'Clicking geometry after cutting a field with a pending grip must select without adding an Undo step');
        await undo();
        assert((await geometry(field.id))?.text === 'PLADS', 'One Undo must restore the cut field');
        await page.keyboard.press('Escape');
        await clickWorld(moved.position.x + 26, moved.position.y + 45);
        await page.mouse.click(movedAnchor.x, movedAnchor.y);
        await page.keyboard.press('Control+x');
        await page.keyboard.press('Control+v');
        // The cut field sits on the cursor (indsaet-med-punkt-01): one click puts it back.
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'PASTECLIP', null, { timeout: 4000 });
        await page.mouse.move(movedAnchor.x - 15, movedAnchor.y - 10);
        await page.mouse.click(movedAnchor.x, movedAnchor.y);
        await waitRaf(page);
        const pastedField = await geometry(field.id);
        assert(pastedField?.text === 'PLADS' && await inspector.isVisible(), 'Paste must restore a block field with its original identity');
        const undoBeforeRepeat = (await summary()).undoDepth;
        await page.keyboard.press('Control+v');
        await waitRaf(page);
        assert((await summary()).undoDepth === undoBeforeRepeat, 'Pasting the same field again must not create a duplicate');
        assert((await summary()).activeCommand === null, 'A paste that cannot happen must say so at once, not put the field on the cursor');
        await clickWorld(800, 0);
        await waitRaf(page);
        const fieldAfterClick = await geometry(field.id);
        assert(fieldAfterClick.position.x === pastedField.position.x && fieldAfterClick.position.y === pastedField.position.y &&
          (await summary()).undoDepth === undoBeforeRepeat,
          'Clicking geometry after pasting a cut field must not move the restored field or add an Undo step');
        await page.keyboard.press('Escape');
        await clickWorld(pastedField.position.x + 26, pastedField.position.y + 45);
        const pastedAnchor = await worldToPagePoint(page, pastedField.position.x, pastedField.position.y);
        await page.mouse.click(pastedAnchor.x, pastedAnchor.y);
        await page.locator('button', { hasText: /^Save Block \(BSAVE\)$/ }).first().click();
        await waitRaf(page);
        assert(await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().selectionBox) === null,
          'Clicking Save Block must not start a canvas selection box');
        let doc = await getActiveDoc(page);
        assert(doc.blocks.SKRIVEBORD.entities.length === before + 1, `BSAVE must add the line to the block (${before} → ${doc.blocks.SKRIVEBORD.entities.length})`);
        const savedField = doc.blocks.SKRIVEBORD.attDefs.find((a) => a.tag === 'PLADS');
        assert(savedField?.position.x === pastedField.position.x && savedField.position.y === pastedField.position.y && savedField.defaultValue === 'Reserved' && savedField.prompt === 'Seat number', 'BSAVE must save the pasted position, default and prompt');
        for (const [index, x] of [0, 2000, 4000].entries()) {
          const copy = tableAt(doc, x);
          const position = copy?.attributeOverrides?.PLADS?.position;
          assert(copy?.attributes?.PLADS === String(index + 1), 'BSAVE must preserve each imported attribute value');
          assert(position && Math.abs(position.x - x - pastedField.position.x) < 1e-6 && Math.abs(position.y - pastedField.position.y) < 1e-6,
            `BSAVE must move the imported value on table ${index + 1}, got ${JSON.stringify(position)}`);
        }
        assert(!tableAt(doc, 6000)?.attributeOverrides?.PLADS?.position, 'The older copy must still inherit its field position');
        await capture('bsave-field-positions-on-all-copies');
        assert(!doc.blocks.SKRIVEBORD.entities.some((e) => e.type === 'text' && e.text === 'PLADS'), 'The BEDIT label must not become loose text in the definition');
        const undoAfterSave = (await summary()).undoDepth;
        await clickWorld(2800, 0);
        await waitRaf(page);
        const afterSaveClick = await summary();
        assert(afterSaveClick.selectionIds.includes(tableAt(doc, 2000).id) && afterSaveClick.undoDepth === undoAfterSave,
          'The first click after BSAVE must select the table without committing the old field grip');
        await undo();
        assert((await getActiveDoc(page)).blocks.SKRIVEBORD.attDefs.find((a) => a.tag === 'PLADS').position.x === 800,
          'One Undo must restore the field position before BEDIT');
        await page.keyboard.press('Control+y');
        await waitRaf(page);
        // Add a new field in the editor, change the draft before BSAVE, then undo the whole edit.
        await escAll();
        await clickWorld(800, 0);
        await clickRibbonTool(page, /^Block Editor$/i);
        await page.getByTestId('bedit-edit-geometry-btn').click();
        await waitNoModal();
        await clickRibbonTool(page, /^Add Field$/i);
        assert(await page.getByTestId('attdef-free-option').count() === 0, 'No loose field in BEDIT');
        await page.getByTestId('attdef-tag').fill('PLADS');
        assert(await page.getByTestId('attdef-place-btn').isDisabled(), 'A duplicate tag cannot replace an existing field');
        await page.getByTestId('attdef-tag').fill('PN');
        await page.getByTestId('attdef-default').fill('16');
        await page.getByTestId('attdef-place-btn').click();
        await waitNoModal();
        await clickWorld(200, 200);
        await submitCli(page, '');
        await waitRaf(page);
        await setField('defaultValue', '25');
        await page.locator('.bedit-banner button', { hasText: /BSAVE/ }).first().click();
        await waitRaf(page);
        const withField = await getActiveDoc(page);
        assert(withField.blocks.SKRIVEBORD.attDefs.some(a => a.tag === 'PN' && a.defaultValue === '25'), 'New definition');
        assert(!withField.blocks.SKRIVEBORD.entities.some(e => e.type === 'text' && e.text === 'PN'), 'No static label');
        for (const x of [0, 2000, 4000, 6000]) {
          assert(tableAt(withField, x).attributes?.PN === '25', 'Every copy must receive the new default');
          assert(tableAt(withField, x).attributes?.PLADS === tableAt(doc, x).attributes?.PLADS, 'Old values must survive');
        }
        await undo();
        const restored = await getActiveDoc(page);
        assert(!restored.blocks.SKRIVEBORD.attDefs.some(a => a.tag === 'PN') &&
          restored.entities.every(e => e.attributes?.PN === undefined), 'One Undo removes the field and all values');
        // BCLOSE with unsaved changes asks in the bar; Discard keeps the block unchanged.
        await escAll();
        await clickWorld(800, 0);
        await clickRibbonTool(page, /^Block Editor$/i);
        await page.locator('[data-testid="bedit-edit-geometry-btn"]').click();
        await waitNoModal();
        await submitCli(page, 'LINE');
        await submitCli(page, '100,200');
        await submitCli(page, '300,200');
        await submitCli(page, '');
        await clickWorld(pastedField.position.x + 26, pastedField.position.y + 45);
        await clickWorld(pastedField.position.x, pastedField.position.y);
        await page.locator('button', { hasText: /^Cancel \(BCLOSE\)$/ }).first().click();
        await page.locator('[data-testid="bclose-confirm"]').waitFor({ state: 'visible', timeout: 3000 });
        const confirm = page.getByTestId('bclose-confirm');
        const beditBanner = page.locator('.bedit-banner');
        assert(await fitsOnOneLine(confirm) && !(await beditBanner.innerText()).includes('field grip'),
          'The discard confirmation must fit without competing with the field-editing hint');
        assert(await beditBanner.getByRole('button').count() === 3, 'Discard, Keep Editing and Save remain available');
        await capture('bclose-confirm-discard');
        await page.locator('[data-testid="bclose-discard-btn"]').click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        assert(doc.blocks.SKRIVEBORD.entities.length === before + 1, 'BCLOSE › Discard must keep the saved block unchanged');
        const undoAfterDiscard = (await summary()).undoDepth;
        await clickWorld(2800, 0);
        await waitRaf(page);
        const afterDiscardClick = await summary();
        assert(afterDiscardClick.selectionIds.includes(tableAt(doc, 2000).id) && afterDiscardClick.undoDepth === undoAfterDiscard,
          'The first click after BCLOSE must select the table without committing the discarded field grip');
        return `BSAVE added 1 line to all copies; BCLOSE asked and discarded (${before + 1} block objects)`;
      });

      // 8. WBLOCK: noun-first block → download is a modern DWG (AC1015) with the block field; verb-first pick + base point; Esc.
      await recordStep('Save a block as a file (WBLOCK)', 'Click table > WBlock; WBlock > Objects I pick > Enter > base point', 'Noun-First + Verb-First', async () => {
        await escAll();
        await clickWorld(2800, 0);
        // The notice expires on its own. Observe it when the save fires, before reading the downloaded file.
        const notice = page.getByTestId('file-notice').filter({ hasText: 'SKRIVEBORD.dwg' });
        let [dl] = await Promise.all([
          page.waitForEvent('download', { timeout: 8000 }),
          notice.waitFor({ state: 'visible', timeout: 8000 }).then(() => capture('wblock-download-notice')),
          clickRibbonTool(page, /^WBlock$/i),
        ]);
        let bytes = fs.readFileSync(await dl.path());
        assert(bytes.subarray(0, 6).toString('latin1') === 'AC1015', `WBLOCK must write DWG R2000 (AC1015), got "${bytes.subarray(0, 6).toString('latin1')}" (AC1004 no longer allowed)`);
        assert(dl.suggestedFilename() === 'SKRIVEBORD.dwg', `File name must be the block name (got ${dl.suggestedFilename()})`);
        wblockFile = path.join(tmpDir, 'SKRIVEBORD.dwg');
        fs.writeFileSync(wblockFile, bytes); // reopened in Desk2D at the end (field + block checked after a real round trip)
        assert(await notice.getAttribute('role') === 'status' && await notice.getAttribute('aria-live') === 'polite',
          'WBLOCK must announce the download without taking focus');
        const openInvalidDrawing = async () => {
          const [badFilePicker] = await Promise.all([
            page.waitForEvent('filechooser'),
            page.getByTestId('ribbon-open').click(),
          ]);
          await badFilePicker.setFiles({
            name: 'invalid-project.f2d', mimeType: 'application/json', buffer: Buffer.from('not a project'),
          });
        };
        await openInvalidDrawing();
        const errorNotice = page.getByTestId('file-open-notice');
        await errorNotice.waitFor({ timeout: 3000 });
        assert((await errorNotice.getByRole('alert').innerText()).includes('invalid-project.f2d'),
          'The drawing error must identify the rejected file');
        assert(await errorNotice.getByRole('button', { name: /Report this problem/ }).isVisible(),
          'The error report must remain available alongside the WBLOCK notice');
        const history = page.getByTestId('cli-history-expanded');
        const f2 = page.getByTestId('cli-history-toggle');
        const themeToggle = page.getByTitle('Toggle Dark/Light Canvas Theme');
        for (const theme of ['dark', 'light']) {
          assert(await page.locator(`.cad-app[data-theme="${theme}"]`).isVisible(), `Expected ${theme} canvas theme`);
          for (const expanded of [false, true]) {
            assert(await notice.isVisible() && await history.isVisible() === expanded,
              `Expected the file notice and ${expanded ? 'expanded' : 'compact'} history in ${theme}`);
            const overlap = await notice.evaluate((banner) => {
              const a = banner.getBoundingClientRect();
              const error = document.querySelector('[data-testid="file-open-notice"]').getBoundingClientRect();
              const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
              return intersects(a, error) || ['.cli-input-row', '.cli-history', '.cli-history-drawer'].some((selector) => {
                const cli = document.querySelector(selector)?.getBoundingClientRect();
                return cli && (intersects(a, cli) || intersects(error, cli));
              });
            });
            assert(!overlap, `File or error notice covered the other notice or the command line in ${theme} mode`);
            await f2.click({ timeout: 1500 });
            assert(await history.isVisible() !== expanded && await notice.isVisible(),
              `F2 must toggle history while the WBLOCK notice is still visible in ${theme} mode`);
          }
          await themeToggle.click();
        }
        await notice.getByRole('button', { name: 'OK' }).click();
        assert(!await notice.isVisible() && await errorNotice.isVisible(), 'OK must dismiss only the WBLOCK notice');
        await errorNotice.getByRole('button', { name: 'Close', exact: true }).click();
        assert(!await errorNotice.isVisible(), 'The user must be able to dismiss the error offer separately');
        await escAll(); // Clear the WBLOCK selection before checking idle Escape.
        await openInvalidDrawing();
        await errorNotice.waitFor({ timeout: 3000 });
        // bank-f-047 N2: an idle Esc meant for the drawing (focus on the command line, not on the card) no longer
        // closes the card unannounced; Close does.
        await page.getByTestId('cli-input').focus();
        await page.keyboard.press('Escape');
        assert(await errorNotice.isVisible(), 'Esc on the drawing must not close the file card');
        await errorNotice.getByRole('button', { name: 'Close', exact: true }).click();
        await errorNotice.waitFor({ state: 'hidden', timeout: 3000 });

        // Verb-first: nothing selected → dialog → pick objects on canvas → Enter → click base point.
        await escAll();
        await clickRibbonTool(page, /^WBlock$/i);
        assert(await page.getByText(/^Will be saved as .*\.dwg in DWG R2000 format\.$/).isVisible(),
          'The WBLOCK dialog must describe the future save before a file is downloaded');
        await page.locator('[data-testid="wblock-src-selection"]').check();
        await page.locator('[data-testid="wblock-filename"]').fill('two-tables');
        await capture('wblock-source-dialog');
        await page.locator('[data-testid="wblock-pick-objects-btn"]').click();
        await waitNoModal();
        await waitCmd('WBLOCK');
        await clickWorld(800, 0);
        await clickWorld(2800, 0);
        await submitCli(page, '');
        const dlP = page.waitForEvent('download', { timeout: 8000 });
        await clickWorld(0, 0);
        dl = await dlP;
        bytes = fs.readFileSync(await dl.path());
        assert(dl.suggestedFilename() === 'two-tables.dwg' && bytes.subarray(0, 6).toString('latin1') === 'AC1015', `Picked objects must save as two-tables.dwg (AC1015), got ${dl.suggestedFilename()}`);
        // Esc at the base-point step writes nothing.
        await escAll();
        await clickWorld(800, 0);
        await page.keyboard.down('Shift');
        await clickWorld(2800, 0);
        await page.keyboard.up('Shift');
        await submitCli(page, 'WBLOCK');
        await waitCmd('WBLOCK');
        let downloaded = false;
        const onDl = () => { downloaded = true; };
        page.on('download', onDl);
        await page.keyboard.press('Escape');
        await waitNoCmd();
        await page.waitForTimeout(300);
        page.off('download', onDl);
        assert(!downloaded, 'Esc at the WBLOCK base point must not save a file');
        return 'SKRIVEBORD.dwg = AC1015 with PLADS + notice; picked objects → two-tables.dwg; Esc writes nothing';
      });

      // 8b. XCLIP on an ordinary block (blok-beskaering-01): click the block and two corners; Off keeps the boundary and
      // one Ctrl+Z turns it back; CLIP > Polygonal from the command line; Frame; Delete.
      await recordStep('Clip a block (XCLIP / CLIP)', 'Insert > Clip Block / Xref > click block > 2 corners; Off / Frame / Delete; CLIP > P > corners > Enter', 'Verb-First + Noun-First + Command Line', async () => {
        await escAll();
        const shelf = async () => inserts(await getActiveDoc(page)).find((e) => Math.abs(e.position.x) < 1e-6 && Math.abs(e.position.y + 2000) < 1e-6);
        assert(await shelf(), 'The shelf block (*U7, 500 × 500 at 0,-2000) must be in the drawing');
        // Zoom to the shelf so its edges are several pixels wide (window corners typed on the command line).
        for (const t of ['ZOOM', '-100,-2150', '600,-1350']) await submitCli(page, t);
        await waitNoCmd();
        await waitRaf(page);
        const before = { visible: await canvasPatch(20, -2015, 200, -1985), hidden: await canvasPatch(300, -2015, 480, -1985) };
        assert(before.visible > 0 && before.hidden > 0, `The whole bottom edge of the shelf must be drawn first (${JSON.stringify(before)})`);
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        await clickWorld(250, -2000);
        assert((await page.locator('.cli-opt-chip', { hasText: /^Polygonal$/ }).count()) === 1, 'The block clip must offer Polygonal');
        await clickWorld(-50, -2050);
        await clickWorld(250, -1700);
        await waitNoCmd();
        let s = await shelf();
        // The corner may snap a little; the right half of the shelf (x 300–500) must be outside the clip.
        assert(s?.clipPolygon?.length === 4 && Math.max(...s.clipPolygon.map((p) => p.x)) > 200 && Math.max(...s.clipPolygon.map((p) => p.x)) < 300,
          `XCLIP must clip the block to the rectangle (got ${JSON.stringify(s?.clipPolygon)})`);
        // Unselected, so the shelf is drawn in its own colour, not the selection colour.
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const after = { visible: await canvasPatch(20, -2015, 200, -1985), hidden: await canvasPatch(300, -2015, 480, -1985) };
        assert(after.visible > 0 && after.hidden === 0, `Only the clipped part of the shelf may be drawn (${JSON.stringify(after)})`);
        await capture('xclip-block');
        // Noun-first: the block selected → Off shows it whole and keeps the boundary; one Ctrl+Z clips it again.
        await escAll();
        await clickWorld(100, -2000);
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        await page.locator('.cli-opt-chip', { hasText: /^Off$/ }).first().click();
        await waitNoCmd();
        s = await shelf();
        assert(!s?.clipPolygon && s?.clipFilter?.off === true, 'XCLIP › Off must show the whole block and keep the boundary');
        await undo();
        s = await shelf();
        assert(s?.clipPolygon?.length === 4, 'One Ctrl+Z must clip the block again');
        // Command line: CLIP, click the block, P, three corners, Enter.
        await escAll();
        await submitCli(page, 'CLIP');
        await waitCmd('XCLIP');
        await clickWorld(100, -2000);
        for (const t of ['P', '0,-2100', '300,-2100', '150,-1600']) await submitCli(page, t);
        await page.keyboard.press('Enter');
        await waitNoCmd();
        s = await shelf();
        assert(s?.clipPolygon?.length === 3, `CLIP › Polygonal must clip the block to a triangle (got ${JSON.stringify(s?.clipPolygon)})`);
        // The history line is written after the command ends, so wait for it (slow machines).
        const applied = await page.waitForFunction(() => Array.from(document.querySelectorAll('.cli-log-line'))
          .some((n) => /Applied clip polygon with 3 corners/.test(n.textContent || '')), null, { timeout: 5000 }).then(() => true, () => false);
        assert(applied, 'The history must say the polygon was applied');
        await undo();
        assert((await shelf())?.clipPolygon?.length === 4, 'One Ctrl+Z must give back the rectangle');
        // Frame on and off; Delete removes the clip.
        for (const want of [true, false]) {
          await escAll();
          await clickWorld(100, -2000);
          await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
          await waitCmd('XCLIP');
          await page.locator('.cli-opt-chip', { hasText: /^Frame$/ }).first().click();
          await waitNoCmd();
          assert(Boolean((await getActiveDoc(page)).settings.clipFrame) === want, `XCLIP › Frame must turn the frames ${want ? 'on' : 'off'}`);
        }
        await escAll();
        await clickWorld(100, -2000);
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        await page.locator('.cli-opt-chip', { hasText: /^Delete$/ }).first().click();
        await waitNoCmd();
        s = await shelf();
        assert(!s?.clipPolygon && !s?.clipFilter, 'XCLIP › Delete must remove the clip');
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZE');
        await waitRaf(page);
        await escAll();
        return 'Verb-first rectangle (screen shows only the clipped part); noun-first Off + one Ctrl+Z; CLIP polygon from the command line + one Ctrl+Z; Frame on/off; Delete';
      });

      // 9. XATTACH: ghost placement, Enter = 0,0; scale chip + click; Esc; undo.
      await recordStep("Attach the architect's plan (XATTACH)", 'Insert > Attach Xref > file > Enter', 'Canvas Placement (ghost, Enter = 0,0)', async () => {
        await escAll();
        let chooserP = page.waitForEvent('filechooser', { timeout: 5000 });
        await clickRibbonTool(page, /^Attach Xref$/i);
        await (await chooserP).setFiles(archPath);
        await waitCmd('XATTACH');
        assert((await summary()).activeCommand?.prompt?.includes('Enter for 0,0'), 'XATTACH must offer Enter = 0,0');
        const ghostPoint = await worldToPagePoint(page, 200, 300);
        await page.mouse.move(ghostPoint.x, ghostPoint.y);
        await capture('xattach-ghost-and-origin');
        await page.keyboard.press('Enter'); // focus is on the command line already
        await waitNoCmd();
        let doc = await getActiveDoc(page);
        const xrs = doc.entities.filter((e) => e.type === 'xref');
        assert(xrs.length === 1 && xrs[0].position.x === 0 && xrs[0].position.y === 0, `Xref must land at 0,0 (got ${JSON.stringify(xrs.map((x) => x.position))})`);
        await clickWorld(3000, -200);
        const opacity = page.getByRole('textbox', { name: 'Opacity', exact: true });
        const savedOpacity = async () => (await getActiveDoc(page)).entities.find((e) => e.id === xrs[0].id)?.opacity;
        const initialOpacity = Number(await opacity.inputValue());
        assert(initialOpacity === 0.75 && await savedOpacity() === initialOpacity, 'The Xref must start at 75% opacity');
        await opacity.fill('0.62');
        await opacity.press('Enter');
        assert(Number(await opacity.inputValue()) === 0.62 && await savedOpacity() === 0.62,
          'Enter must commit the edited fractional opacity to the drawing');
        await opacity.fill('0.31');
        await opacity.press('Escape');
        assert(Number(await opacity.inputValue()) === 0.62 && await savedOpacity() === 0.62,
          'Escape must restore the last committed opacity');
        await undo();
        await clickWorld(3000, -200);
        assert(Number(await opacity.inputValue()) === 0.75 && await savedOpacity() === 0.75,
          'One Undo must restore the original visible and saved opacity');
        await escAll();
        // Second attach: Esc places nothing.
        chooserP = page.waitForEvent('filechooser', { timeout: 5000 });
        await clickRibbonTool(page, /^Attach Xref$/i);
        await (await chooserP).setFiles(archPath);
        await waitCmd('XATTACH');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'xref').length === 1, 'Esc during XATTACH placement must not attach');
        // Scale chip + click place.
        chooserP = page.waitForEvent('filechooser', { timeout: 5000 });
        await clickRibbonTool(page, /^Attach Xref$/i);
        await (await chooserP).setFiles(archPath);
        await waitCmd('XATTACH');
        await page.locator('.cli-opt-chip', { hasText: /^Scale/ }).first().click();
        await submitCli(page, '0.5');
        await waitFor('Xref placement at scale 0.5', () => {
          const command = window.__DESK2D_TEST__.getStateSummary().activeCommand;
          return command?.mode === 'PLACE' && command.prompt.includes('Scale 0.5');
        }, null);
        // Test an arbitrary placement point on clear canvas, away from OSNAP targets.
        await clickWorld(3400, -850);
        await waitNoCmd();
        doc = await getActiveDoc(page);
        const placed = doc.entities.filter((e) => e.type === 'xref').map((x) => ({ p: x.position, s: x.scaleX }));
        const scaled = placed.find((x) => Math.abs(x.p.x - 3400) < 15 && Math.abs(x.p.y + 850) < 15);
        assert(scaled && Math.abs(scaled.s - 0.5) < 1e-9, `Scaled Xref must be placed at the click with scale 0.5 (got ${JSON.stringify(placed)})`);
        await undo();
        doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'xref').length === 1, 'One undo must remove the last attach');
        return 'Enter → 0,0; Esc attaches nothing; Scale 0.5 + click; undo';
      });

      // 10. XCLIP: verb-first pick + two corners; existing clip protection + Esc; noun-first; Off/On/Delete.
      await recordStep('Clip an Xref (XCLIP)', 'Insert > Clip Block / Xref > click Xref > 2 corners; Esc preserves clip; Off/On', 'Verb-First + Noun-First', async () => {
        await escAll();
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        await clickWorld(3000, -200); // on the wall line of the Xref
        await clickWorld(-500, -500);
        await clickWorld(4200, 1500);
        let doc = await getActiveDoc(page);
        let xr = doc.entities.find((e) => e.type === 'xref');
        assert(xr?.clipPolygon?.length === 4, 'XCLIP must clip the Xref to 4 corners');
        assert(Math.abs(Math.min(...xr.clipPolygon.map((p) => p.x)) + 500) < 15 && Math.abs(Math.max(...xr.clipPolygon.map((p) => p.x)) - 4200) < 15, `Clip corners wrong: ${JSON.stringify(xr.clipPolygon)}`);
        await capture('xclip-result');
        // Re-running XCLIP on an already-clipped Xref announces it and protects the clip on Esc.
        await escAll();
        await clickWorld(3000, -200);
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        assert((await page.locator('.cli-opt-chip', { hasText: /^New boundary$/ }).count()) === 1, 'Already-clipped Xref must offer New boundary');
        await page.keyboard.press('Escape');
        await waitNoCmd();
        doc = await getActiveDoc(page);
        assert(doc.entities.find((e) => e.type === 'xref')?.clipPolygon?.length === 4, 'Esc must keep existing Xref clip intact');
        // Noun-first: Xref selected → Off hides the clip (keeps boundary); Undo restores it.
        await escAll();
        await clickWorld(3000, -200);
        await clickRibbonTool(page, /^Clip Block \/ Xref$/i);
        await waitCmd('XCLIP');
        await page.locator('.cli-opt-chip', { hasText: /^Off$/ }).first().click();
        await waitRaf(page);
        doc = await getActiveDoc(page);
        xr = doc.entities.find((e) => e.type === 'xref');
        assert(!xr?.clipPolygon, 'XCLIP › Off must hide the active clip');
        await undo();
        doc = await getActiveDoc(page);
        assert(doc.entities.find((e) => e.type === 'xref')?.clipPolygon?.length === 4, 'Undo must restore the clip');
        return 'Verb-first pick + corners; existing-clip protection + Esc; noun-first Off; undo restores';
      });

      // 11. Xref Manager (XREF) + XBIND: Insert merges layers, Bind prefixes; verb-first XBIND pick.
      await recordStep('Bind an Xref (XREF / XBIND)', 'Insert > Xrefs > Insert; XBIND > click Xref > Bind', 'Verb-First + Dialog', async () => {
        await escAll();
        await clickRibbonTool(page, /^Xrefs$/i);
        assert(await fitsOnOneLine(page.getByRole('button', { name: 'Reload File', exact: true })),
          'The Reload File label must fit within its button on one line');
        await capture('xref-manager');
        await page.locator('.modal-card button', { hasText: /^Insert$/ }).first().click();
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(!doc.entities.some((e) => e.type === 'xref'), 'Insert must turn the Xref into a block');
        assert(doc.layers.some((l) => l.name === 'A-WALL') && !doc.layers.some((l) => l.name.includes('$0$')), 'Insert must merge the Xref layers into this drawing');
        await page.keyboard.press('Escape');
        await waitNoModal();
        await undo();
        doc = await getActiveDoc(page);
        assert(doc.entities.some((e) => e.type === 'xref'), 'Undo must bring the Xref back');
        await escAll();
        await clickRibbonTool(page, /^Bind Xref$/i);
        await waitCmd('XBIND');
        await clickWorld(3000, -200);
        const bindPrompt = page.locator('.canvas-command-banner').getByText('Insert to merge layers, or Bind to prefix them:');
        assert(await bindPrompt.isVisible() && await fitsOnOneLine(bindPrompt), 'The XBIND layer choice must fit on one line on the canvas');
        assert(await page.locator('.cli-opt-chip', { hasText: /^Insert/ }).isVisible(), 'Bind Xref must present the Insert option after a canvas pick');
        await capture('xbind-mode-choice');
        await page.locator('.cli-opt-chip', { hasText: /^Bind/ }).first().click();
        await waitNoCmd();
        doc = await getActiveDoc(page);
        assert(doc.layers.some((l) => /\$0\$A-WALL$/.test(l.name)), `Bind must keep layers apart as …$0$A-WALL (layers: ${doc.layers.map((l) => l.name).join(',')})`);
        return 'Xref Manager › Insert merges layers (undo ok); XBIND verb-first › Bind prefixes $0$';
      });

      // 12. Reopen the WBLOCK file in Desk2D: modern DWG round trip keeps the block geometry and its field.
      await recordStep('Reopen the saved block file (WBLOCK → DWG R2000)', 'File > Open SKRIVEBORD.dwg', 'Round Trip', async () => {
        assert(wblockFile, 'WBLOCK step did not produce a file');
        await escAll();
        const tabsBefore = (await summary()).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', wblockFile);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n || /SKRIVEBORD/i.test(window.__DESK2D_TEST__.getStateSummary().activeTabName || ''), tabsBefore, { timeout: 10000 });
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const lines = doc.entities.filter((e) => e.type === 'line' || e.type === 'polyline');
        assert(lines.length >= 4, `The reopened file must contain the table outline (got ${doc.entities.map((e) => e.type).join(',')})`);
        const fieldDefs = doc.blocks.SKRIVEBORD?.attDefs ?? [];
        assert(
          fieldDefs.some((a) => a.tag === 'PLADS' && a.defaultValue === 'Reserved' && a.prompt === 'Seat number' && Math.abs(a.height - 120) < 1e-6),
          `The reopened WBLOCK file must keep the edited PLADS field, got ${JSON.stringify(fieldDefs)}`,
        );
        const label = doc.entities.find((e) => e.type === 'text' && e.text === 'PLADS');
        assert(label && !doc.entities.some((e) => e.type === 'text' && e.text === 'Reserved'), 'The model space field must display PLADS instead of its default');
        assert(doc.blocks.SKRIVEBORD?.dynamicParams?.some((p) => p.name === 'Width'), 'The named block must keep the Width grip');
        assert(await canvasPatch(label.position.x, label.position.y - 5, label.position.x + 390, label.position.y + 130) > 25,
          'The reopened file must draw the field name on the canvas');
        return `Reopened SKRIVEBORD.dwg: ${lines.length} outline objects, visible field name PLADS, edited default, prompt and Width grip preserved`;
      });

      // 13. Title blocks live on layouts: ATTDEF + ATTEDIT clicks land on the paper sheet (not a pan).
      await recordStep('Fields on a layout title block (ATTDEF / ATTEDIT in paper space)', 'Layout tab > Add Field > type name > Enter > click title block; ATTEDIT', 'Paper Space Canvas Placement', async () => {
        await escAll();
        const sheetPath = path.join(tmpDir, 'Sheet.dxf');
        fs.writeFileSync(sheetPath, makeSheetDxf());
        const tabsBefore = (await summary()).tabCount;
        await page.setInputFiles('[data-testid="file-open-input"]', sheetPath);
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabsBefore, { timeout: 10000 });
        await waitRaf(page);
        await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        let doc = await getActiveDoc(page);
        const layout = doc.layouts.find((l) => l.id === doc.activeSpace);
        assert(layout?.paperEntities?.some((e) => e.type === 'insert' && e.blockName === 'TB'), 'The title block must be on the layout');
        await clickRibbonTool(page, /^Add Field$/i);
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'attdef-tag', null, { timeout: 4000 });
        await page.keyboard.type('SHEET');
        await page.keyboard.press('Enter');
        await waitNoModal();
        await waitCmd('ATTDEF');
        await page.locator('[data-testid="paper-command-banner"]').waitFor({ state: 'visible', timeout: 4000 });
        const box = await page.locator('canvas').first().boundingBox();
        // Live ghost of the field follows the mouse on the sheet (overlay canvas gets painted).
        const overlayInk = () => page.evaluate(() => {
          const c = document.querySelector('[data-testid="cad-overlay-canvas"]');
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
          return n;
        });
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 20, { steps: 3 });
        await waitRaf(page);
        await waitRaf(page);
        assert((await overlayInk()) > 0, 'Placing a field on a layout must show a live ghost on the sheet');
        // The title block covers most of the sheet, so the sheet centre is on the block.
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + 20);
        await waitRaf(page);
        doc = await getActiveDoc(page);
        const def = (doc.blocks.TB.attDefs ?? []).find((a) => a.tag === 'SHEET');
        assert(def, `A click on the paper title block must add the field (log: ${(await logText()).slice(-300)})`);
        assert(def.position.x > 0 && def.position.x < 400 && def.position.y > 0 && def.position.y < 270, `Field must land inside the title block: ${JSON.stringify(def.position)}`);
        assert(doc.activeSpace !== 'model', 'Placing the field must not leave the layout');
        await submitCli(page, '');
        await waitNoCmd();
        // ATTEDIT on the layout: the title block is still selected after placing, so its values open directly.
        assert((await summary()).selectionIds?.length === 1, 'The title block must stay selected after adding its field');
        await submitCli(page, 'ATTEDIT');
        await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 4000 });
        assert((await page.locator('.modal-card').innerText()).includes('SHEET'), 'ATTEDIT on the layout must show the title block field');
        await page.keyboard.press('Escape');
        await waitNoModal();
        // Noun-first on a layout with the mouse: a click on empty desk clears, a click on the title block selects it
        // (a drag still pans the sheet).
        await page.mouse.click(box.x + 6, box.y + 6);
        await waitRaf(page);
        assert(((await summary()).selectionIds?.length ?? 0) === 0, 'A click beside the sheet must clear the selection');
        const tbId = (await getActiveDoc(page)).layouts.find((l) => l.id === doc.activeSpace).paperEntities.find((e) => e.type === 'insert' && e.blockName === 'TB').id;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + 20);
        await waitRaf(page);
        assert(JSON.stringify((await summary()).selectionIds) === JSON.stringify([tbId]), `A click on the title block on the sheet must select it (got ${JSON.stringify((await summary()).selectionIds)})`);
        // Selected first, then ATTEDIT: its values open directly.
        await submitCli(page, 'ATTEDIT');
        await page.locator('.modal-card').waitFor({ state: 'visible', timeout: 4000 });
        assert((await page.locator('.modal-card').innerText()).includes('SHEET'), 'ATTEDIT after clicking the title block must show its field');
        await page.keyboard.press('Escape');
        await waitNoModal();
        // WBLOCK with the title block still selected saves it from the layout (no "switch to Model" refusal).
        assert((await summary()).selectionIds?.length === 1, 'The title block must still be selected');
        const dlP = page.waitForEvent('download', { timeout: 8000 });
        await clickRibbonTool(page, /^WBlock$/i);
        const dl = await dlP;
        const tb = fs.readFileSync(await dl.path());
        assert(tb.subarray(0, 6).toString('latin1') === 'AC1015' && dl.suggestedFilename() === 'TB.dwg', `WBLOCK on the layout must save TB.dwg as AC1015 (got ${dl.suggestedFilename()})`);
        assert((await getActiveDoc(page)).activeSpace !== 'model', 'WBLOCK must not leave the layout');
        return 'Layout: Add Field > SHEET > ghost > click title block (field inside TB); ATTEDIT opens its values; click-select the title block on the sheet > ATTEDIT; WBlock saves TB.dwg (AC1015)';
      });

      await recordStep('Keep BCLOSE with its drawing', 'Edit the same block in two tabs > delete field > Cancel > switch tabs', 'Canvas', async () => {
        const banner = page.locator('.bedit-banner');
        const confirm = page.getByTestId('bclose-confirm');
        const cancel = banner.getByRole('button', { name: /BCLOSE/ });
        const tab = (name) => page.locator('.doc-tab', { hasText: name });
        for (const name of ['CleanDesk', 'EditedDesk']) {
          await page.setInputFiles('[data-testid="file-open-input"]', {
            name: name + '.dxf', mimeType: 'application/dxf', buffer: Buffer.from(makeOfficeDxf()),
          });
          await tab(name).waitFor();
          await clickRibbonTab(page, 'Insert');
          await clickRibbonTool(page, /^Block Editor$/i);
          await page.getByTestId('bedit-block-select').selectOption('SKRIVEBORD');
          await page.getByTestId('bedit-edit-geometry-btn').click();
          await cancel.waitFor();
          await waitRaf(page);
        }
        await clickWorld(826, 445);
        await page.getByTestId('bedit-field-properties').getByText('PLADS', { exact: true }).waitFor();
        await page.keyboard.press('Delete');
        await cancel.click();
        await confirm.waitFor();
        await tab('CleanDesk').click();
        await waitRaf(page);
        assert(await cancel.isVisible() && !await confirm.isVisible(), 'A clean editor must not offer to discard edits from another drawing');
        await tab('EditedDesk').click();
        await confirm.waitFor();
        await banner.getByRole('button', { name: /BSAVE/ }).click();
        await banner.waitFor({ state: 'hidden' });
        const edited = await getActiveDoc(page);
        assert(!edited.blocks.SKRIVEBORD.attDefs?.length && inserts(edited).every(e => e.attributes?.PLADS === undefined),
          'BSAVE must remove the deleted field and its values');
        await tab('CleanDesk').click();
        await cancel.click();
        await banner.waitFor({ state: 'hidden' });
        const clean = await getActiveDoc(page);
        assert(clean.blocks.SKRIVEBORD.attDefs?.[0]?.tag === 'PLADS' && tableAt(clean, 0).attributes?.PLADS === '1',
          'The other drawing must retain its definition and value');
        return 'Only the edited drawing showed the question and lost the deleted field';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 300)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
