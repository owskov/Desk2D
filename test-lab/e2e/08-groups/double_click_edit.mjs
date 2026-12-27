// Suite 08 · 8.G[double_click_edit] — a double-click on a text opens the edit that already exists for it.
//
// Seen in a blind UX run (dobbeltklik-redigerer-01): a double-click on a multiline text, a dimension or a text in a
// block only selected it. No field got the cursor and no dialog opened, so a user corrected 1 of 3 texts and gave up on
// the dimension. Today a double-click does the same on a single-line text: it selects, and the user has to find the
// field in Properties.
//
// The rule, per object (mouse only, real `dblclick`):
//   TEXT, MTEXT      → selected; Properties › Content gets the cursor with the text selected.
//   Dimension        → selected; Properties › Override gets the cursor. Its text grip is never left live.
//   Text in a block  → ATTEDIT opens on that copy with the cursor in exactly the field that was double-clicked.
//   Block, no fields → selected, as before; no window.
//   Table            → selected; the double-clicked cell in Properties gets the cursor.
//   Leader with text → selected; Properties › Callout Text gets the cursor.
//   Locked layer     → selected; a clear message; no field gets the cursor and nothing changes.
//   During a command → the command gets the clicks; nothing opens.
//   Shift            → adds to the selection, as before; nothing opens.
//   Several selected → only the double-clicked object stays selected and is edited.
// Enter (Ctrl+Enter in a multiline text) or leaving the field saves one undo step; Esc leaves it unchanged. A click
// afterwards never moves anything, and the second press of the double-click never picks up a grip (TEAM 37). Also
// covered: a title block field on a sheet, a text inside the block editor, overlapping objects and Properties closed.
//
// A typed text is never lost (dobbeltklik-redigerer-02): Content (TEXT, MTEXT), Override, Callout Text and a table
// cell, each left by a click on another object, a click on empty drawing, a double-click on another text, Ctrl+S, a
// switch of drawing tab, closing Properties and a Ribbon command. The text lands on the object it was typed for, as one
// undo step, never on the next object; Ctrl+S saves it in the file. Closing the page right after typing in a saved
// drawing makes the browser ask, and the text is on its object with the drawing marked as changed; after a reload it
// is in the autosave.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForPageCondition } from '../../harness/browser.mjs';

/** Synthetic public drawing (no customer data). */
function makeDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2, layer = '0') => { p(0, 'LINE'); p(8, layer); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'LOCKED'); p(70, 4); p(62, 3); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  // A room tag with two fields: the second one is double-clicked, so the right field must get the cursor.
  p(0, 'BLOCK'); p(8, '0'); p(2, 'ROOM'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'ROOM');
  line(0, 0, 60, 0); line(60, 0, 60, 30); line(60, 30, 0, 30); line(0, 30, 0, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 4); p(20, 18); p(30, 0); p(40, 5); p(1, '-'); p(3, 'Name'); p(2, 'NAME'); p(70, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 4); p(20, 6); p(30, 0); p(40, 5); p(1, '-'); p(3, 'Area'); p(2, 'AREA'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  // A block without fields.
  p(0, 'BLOCK'); p(8, '0'); p(2, 'CHAIR'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'CHAIR');
  line(0, 0, 20, 0); line(20, 0, 20, 20); line(20, 20, 0, 20); line(0, 20, 0, 0);
  p(0, 'ENDBLK'); p(8, '0');
  // A block with a plain text inside (edited in the block editor).
  p(0, 'BLOCK'); p(8, '0'); p(2, 'LABEL'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'LABEL');
  line(0, 0, 40, 0);
  p(0, 'TEXT'); p(8, '0'); p(10, 2); p(20, 3); p(30, 0); p(40, 6); p(1, 'Door');
  p(0, 'ENDBLK'); p(8, '0');
  // A title block for the sheet.
  p(0, 'BLOCK'); p(8, '0'); p(2, 'TB'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'TB');
  line(0, 0, 180, 0); line(180, 0, 180, 40); line(180, 40, 0, 40); line(0, 40, 0, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 10); p(20, 15); p(30, 0); p(40, 6); p(1, '-'); p(3, 'Title'); p(2, 'TITLE'); p(70, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 120); p(20, 15); p(30, 0); p(40, 6); p(1, '-'); p(3, 'Scale'); p(2, 'SCALE'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'INSERT'); p(8, '0'); p(67, 1); p(66, 1); p(2, 'TB'); p(10, 20); p(20, 20); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(67, 1); p(10, 30); p(20, 35); p(30, 0); p(40, 6); p(1, 'PLAN'); p(2, 'TITLE'); p(70, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(67, 1); p(10, 140); p(20, 35); p(30, 0); p(40, 6); p(1, '1:50'); p(2, 'SCALE'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'TEXT'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(40, 8); p(1, 'Kitchen');
  p(0, 'MTEXT'); p(8, '0'); p(10, 0); p(20, 60); p(30, 0); p(40, 8); p(41, 80); p(71, 1); p(1, 'Kokken note');
  p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'ROOM'); p(10, 120); p(20, 0); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 124); p(20, 18); p(30, 0); p(40, 5); p(1, 'Kokken'); p(2, 'NAME'); p(70, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 124); p(20, 6); p(30, 0); p(40, 5); p(1, '12 m2'); p(2, 'AREA'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'INSERT'); p(8, '0'); p(2, 'CHAIR'); p(10, 220); p(20, 0); p(30, 0);
  p(0, 'INSERT'); p(8, '0'); p(2, 'LABEL'); p(10, 220); p(20, 60); p(30, 0);
  p(0, 'MTEXT'); p(8, 'LOCKED'); p(10, 0); p(20, -60); p(30, 0); p(40, 8); p(41, 80); p(71, 1); p(1, 'Locked note');
  // Overlap: a line straight through a text.
  p(0, 'TEXT'); p(8, '0'); p(10, 120); p(20, 60); p(30, 0); p(40, 8); p(1, 'Hall');
  line(110, 64, 170, 64);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

export default {
  id: 'double_click_edit',
  title: 'Double-click on a text, dimension, field, table or leader opens its edit (Esc, one Undo, no stray grip)',
  commands: ['PROPERTIES', 'ATTEDIT', 'DIMLINEAR', 'LEADER', 'TABLE', 'BEDIT'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const failures = [];
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-dblclick-'));
    const dxf = path.join(tmpDir, 'Rooms.dxf');
    fs.writeFileSync(dxf, makeDxf());
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const hotGrip = () => page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
    const props = page.locator('[data-side-panel="props"]');
    const modal = page.locator('.modal-card');
    const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const logLines = async () => page.locator('.cli-log-line').allTextContents();
    const GRIP_LOG = /Grip edit applied|Grebsændring udført/;
    const byId = async (id) => {
      const d = await getActiveDoc(page);
      return d.entities.find((e) => e.id === id) ?? d.layouts?.flatMap((l) => l.paperEntities ?? []).find((e) => e.id === id);
    };
    const screenOf = async (pt) => worldToPagePoint(page, pt.x, pt.y);
    const dbl = async (pt, opts) => {
      const s = await screenOf(pt);
      await page.mouse.dblclick(s.x, s.y, opts);
      await waitRaf(page);
      await waitRaf(page);
    };
    const clickAt = async (pt) => {
      const s = await screenOf(pt);
      await page.mouse.click(s.x, s.y);
      await waitRaf(page);
    };
    /** What has the keyboard: where it is and, for a field, its value and what of it is selected. */
    const focus = () => page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return { where: 'none' };
      const where = a.closest('[data-side-panel="props"]') ? 'props' : a.closest('.modal-card') ? 'dialog' : a.closest('[data-testid="cad-viewport"]') ? 'canvas' : 'other';
      const isField = a.tagName === 'INPUT' || a.tagName === 'TEXTAREA';
      return {
        where,
        field: a.getAttribute('data-dblclick-field') || a.getAttribute('data-testid') || a.getAttribute('aria-label') || a.tagName,
        value: isField ? a.value : null,
        selected: isField ? a.value.slice(a.selectionStart ?? 0, a.selectionEnd ?? 0) : null,
      };
    });
    const escAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      if (await modal.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape');
      }
      await page.evaluate(() => document.activeElement?.blur?.());
      if ((await summary()).activeCommand) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const step = async (name, fn) => {
      if (page.isClosed()) {
        failures.push(`${name}: not run, the page was closed by an earlier case`);
        return;
      }
      const depth = (await summary()).undoDepth;
      try {
        await ctx.recordStep(name, 'Canvas dblclick', 'Edit what was double-clicked', fn);
      } catch (err) {
        failures.push(`${name}: ${String(err?.message || err).split('\n')[0].slice(0, 240)}`);
      }
      if (page.isClosed()) return;
      await escAll();
      if ((await summary()).activeSpace !== 'model') await page.locator('[data-testid="space-tab-model"]').click();
      for (let i = 0; i < 6 && (await summary()).undoDepth > depth; i++) {
        await page.keyboard.press('Control+z');
        await waitRaf(page);
      }
      await escAll();
    };

    try {
      await page.setInputFiles('[data-testid="file-open-input"]', dxf);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.insert ?? 0) >= 3, null, { timeout: 10000 });
      if ((await summary()).activeSpace !== 'model') await page.locator('[data-testid="space-tab-model"]').click();
      await submitCli(page, 'DIMLINEAR');
      for (const t of ['0,-120', '80,-120', '40,-105']) await submitCli(page, t);
      await page.keyboard.press('Escape');
      await submitCli(page, 'LEADER');
      for (const t of ['300,-60', '330,-30']) await submitCli(page, t);
      await submitCli(page, '');
      await submitCli(page, 'Detail A');
      await page.keyboard.press('Escape');
      await submitCli(page, 'ZE');
      await waitRaf(page);
      await escAll();
      if (!(await props.isVisible().catch(() => false))) {
        await page.keyboard.press('Control+1');
        await props.waitFor({ state: 'visible', timeout: 3000 });
      }

      const doc0 = await getActiveDoc(page);
      const find = (pred) => doc0.entities.find(pred);
      const ids = {
        text: find((e) => e.type === 'text' && e.text === 'Kitchen')?.id,
        mtext: find((e) => e.type === 'mtext' && e.layer === '0')?.id,
        dim: find((e) => e.type === 'dimension')?.id,
        room: find((e) => e.type === 'insert' && e.blockName === 'ROOM')?.id,
        chair: find((e) => e.type === 'insert' && e.blockName === 'CHAIR')?.id,
        label: find((e) => e.type === 'insert' && e.blockName === 'LABEL')?.id,
        locked: find((e) => e.type === 'mtext' && e.layer !== '0')?.id,
        hall: find((e) => e.type === 'text' && e.text === 'Hall')?.id,
        leader: find((e) => e.type === 'leader')?.id,
      };
      assert(Object.values(ids).every(Boolean), `Fixture objects missing: ${JSON.stringify(ids)}`);
      const dim0 = await byId(ids.dim);
      const at = {
        text: { x: 12, y: 3 },
        mtext: { x: 12, y: 56 },
        dim: dim0.textPos,
        name: { x: 130, y: 20 },
        area: { x: 130, y: 8 },
        chair: { x: 220, y: 10 },
        locked: { x: 12, y: -64 },
        leaderText: null,
      };

      // 1. TEXT: Content gets the cursor with the text selected; Enter saves one undo step.
      await step('TEXT: double-click puts the cursor in Content', async () => {
        const before = await byId(ids.text);
        await dbl(at.text);
        assert(sameJson((await summary()).selectionIds, [ids.text]), `The text must be selected (got ${JSON.stringify((await summary()).selectionIds)})`);
        const f = await focus();
        assert(f.where === 'props' && f.field === 'content', `Content in Properties must get the cursor (got ${JSON.stringify(f)})`);
        assert(f.selected === 'Kitchen', `The whole text must be selected, so typing replaces it (got ${JSON.stringify(f.selected)})`);
        const d0 = (await summary()).undoDepth;
        await page.keyboard.type('Køkken');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await byId(ids.text)).text === 'Køkken', 'Enter must save the new text');
        assert((await summary()).undoDepth === d0 + 1, `Typing a word must be one undo step (got ${(await summary()).undoDepth - d0})`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(sameJson(await byId(ids.text), before), 'One Ctrl+Z must restore the text');
        return 'Content focused with "Kitchen" selected; Enter saved "Køkken" in one undo step';
      });

      // 2. MTEXT: Content gets the cursor; Esc leaves it unchanged; leaving the field saves one undo step.
      await step('MTEXT: double-click edits Content; Esc changes nothing', async () => {
        const before = await byId(ids.mtext);
        await dbl(at.mtext);
        assert(sameJson((await summary()).selectionIds, [ids.mtext]), 'The multiline text must be selected');
        let f = await focus();
        assert(f.where === 'props' && f.field === 'content', `Content must get the cursor (got ${JSON.stringify(f)})`);
        const d0 = (await summary()).undoDepth;
        await page.keyboard.type('Køkken');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(sameJson(await byId(ids.mtext), before), 'Esc must leave the text unchanged');
        assert((await summary()).undoDepth === d0, 'Esc must add no undo step');
        f = await focus();
        assert(f.where !== 'props', `Esc must leave the field (got ${JSON.stringify(f)})`);
        await dbl(at.mtext);
        await page.keyboard.type('Køkken');
        await page.keyboard.press('Control+Enter');
        await waitRaf(page);
        assert((await byId(ids.mtext)).text === 'Køkken', `Ctrl+Enter must save (got ${(await byId(ids.mtext)).text})`);
        assert((await summary()).undoDepth === d0 + 1, 'One undo step');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await byId(ids.mtext)).text === before.text, 'One Ctrl+Z must restore the text');
        return 'Esc kept the text; Ctrl+Enter saved in one step; one Undo restored it';
      });

      // 3. Dimension: Override gets the cursor; no live text grip; the next click moves nothing.
      await step('Dimension: double-click puts the cursor in Override, no live grip', async () => {
        const before = await byId(ids.dim);
        const grips = (await logLines()).filter((l) => GRIP_LOG.test(l)).length;
        await dbl(at.dim);
        assert(sameJson((await summary()).selectionIds, [ids.dim]), 'The dimension must be selected');
        assert(!(await hotGrip()), 'The text grip must not be live');
        const f = await focus();
        assert(f.where === 'props' && f.field === 'override', `Override must get the cursor (got ${JSON.stringify(f)})`);
        await page.keyboard.type('1200');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await byId(ids.dim)).textOverride === '1200', 'Enter must save the override');
        await clickAt({ x: at.dim.x + 30, y: at.dim.y + 40 });
        const after = await byId(ids.dim);
        assert(sameJson([after.p1, after.p2, after.textPos], [before.p1, before.p2, before.textPos]), 'The click afterwards must move nothing');
        assert((await logLines()).filter((l) => GRIP_LOG.test(l)).length === grips, 'No grip edit');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(sameJson(await byId(ids.dim), before), 'One Ctrl+Z must restore the dimension');
        return 'Override focused; 1200 saved; the click after moved nothing; one Undo restored it';
      });

      // 4. Text in a block: ATTEDIT opens with the cursor in the double-clicked field (AREA, not the first one).
      await step('Block field: double-click opens ATTEDIT on that field', async () => {
        const before = await byId(ids.room);
        await dbl(at.area);
        assert(await modal.isVisible().catch(() => false), 'ATTEDIT must open');
        let f = await focus();
        assert(f.where === 'dialog' && f.field === 'attr-value-AREA', `The AREA field must get the cursor (got ${JSON.stringify(f)})`);
        await page.keyboard.type('14 m2');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        assert(!(await modal.isVisible().catch(() => false)), 'Esc must close ATTEDIT');
        assert(sameJson(await byId(ids.room), before), 'Esc must change nothing');
        await dbl(at.name);
        f = await focus();
        assert(f.where === 'dialog' && f.field === 'attr-value-NAME', `The NAME field must get the cursor (got ${JSON.stringify(f)})`);
        const d0 = (await summary()).undoDepth;
        await page.keyboard.type('Køkken');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const after = await byId(ids.room);
        assert((after.attributes?.NAME) === 'Køkken', `NAME must be saved (got ${JSON.stringify(after.attributes)})`);
        assert(sameJson(after.position, before.position), 'The block must not move');
        assert((await summary()).undoDepth === d0 + 1, 'One undo step');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(sameJson((await byId(ids.room)).attributes, before.attributes), 'One Ctrl+Z must restore the field');
        return 'ATTEDIT opened on AREA, Esc closed it unchanged; NAME saved "Køkken" in one step';
      });

      // 5. A block without fields: selected as before, no window, no field gets the cursor.
      await step('Block without fields: selected, nothing opens', async () => {
        const before = await byId(ids.chair);
        await dbl(at.chair);
        assert(sameJson((await summary()).selectionIds, [ids.chair]), `The block must be selected (got ${JSON.stringify((await summary()).selectionIds)})`);
        assert(!(await modal.isVisible().catch(() => false)), 'No window may open');
        assert((await focus()).where !== 'props', 'No field may get the cursor');
        assert(!(await hotGrip()), 'No live grip');
        assert(sameJson(await byId(ids.chair), before), 'Nothing changes');
        return 'Selected, no window';
      });

      // 6. Locked layer: a clear message, no edit.
      await step('Locked layer: message, no edit', async () => {
        const before = await byId(ids.locked);
        await dbl(at.locked);
        const f = await focus();
        assert(f.where !== 'props' && f.where !== 'dialog', `No field may get the cursor on a locked layer (got ${JSON.stringify(f)})`);
        const last = (await logLines()).slice(-3).join(' | ');
        assert(/locked layer "LOCKED"/i.test(last), `A clear message about the locked layer is needed (got ${last})`);
        await page.keyboard.type('x');
        assert(sameJson(await byId(ids.locked), before), 'Nothing may change');
        return 'Message names the locked layer; nothing changed';
      });

      // 7. During a command a double-click is the command's input; nothing opens.
      await step('During LINE: nothing opens', async () => {
        await submitCli(page, 'LINE');
        await dbl(at.mtext);
        assert(!(await modal.isVisible().catch(() => false)), 'No window may open');
        const f = await focus();
        assert(f.where !== 'props', `No Properties field may get the cursor during a command (got ${JSON.stringify(f)})`);
        assert((await summary()).activeCommand, 'LINE must still run');
        return 'LINE kept the clicks; nothing opened';
      });

      // 8. Shift+double-click adds to the selection as before and opens nothing.
      await step('Shift+double-click: adds, opens nothing', async () => {
        await clickAt(at.text);
        await page.keyboard.down('Shift');
        await dbl(at.mtext);
        await page.keyboard.up('Shift');
        const sel = [...((await summary()).selectionIds ?? [])].sort();
        assert(sameJson(sel, [ids.text, ids.mtext].sort()), `Shift must add (got ${JSON.stringify(sel)})`);
        assert((await focus()).where !== 'props', 'Nothing may get the cursor');
        return 'Both selected, no field focused';
      });

      // 9. Several selected: the double-clicked object alone is selected and edited.
      await step('Several selected: double-click edits that one', async () => {
        await clickAt(at.text);
        await clickAt({ x: 220, y: 10 });
        await dbl(at.mtext);
        assert(sameJson((await summary()).selectionIds, [ids.mtext]), `Only the double-clicked text must stay selected (got ${JSON.stringify((await summary()).selectionIds)})`);
        const f = await focus();
        assert(f.where === 'props' && f.field === 'content' && f.value === 'Kokken note', `Its Content must get the cursor (got ${JSON.stringify(f)})`);
        return 'MTEXT alone selected and focused';
      });

      // 10. Overlapping objects: the object the double-click selected is the one edited.
      await step('Overlap: edits what the double-click selected', async () => {
        await dbl({ x: 126, y: 63.5 });
        const sel = (await summary()).selectionIds ?? [];
        assert(sel.length === 1, `One object must be selected (got ${JSON.stringify(sel)})`);
        const f = await focus();
        if (sel[0] === ids.hall) assert(f.where === 'props' && f.field === 'content' && f.value === 'Hall', `Hall's Content must get the cursor (got ${JSON.stringify(f)})`);
        else assert(f.where !== 'props' || f.field !== 'content', `The line was selected, so no Content may be focused (got ${JSON.stringify(f)})`);
        return sel[0] === ids.hall ? 'The text on top was selected and edited' : 'The line was selected; no text field focused';
      });

      // 11. Leader with text: Callout Text gets the cursor.
      await step('Leader: double-click edits its text', async () => {
        const ld = await byId(ids.leader);
        const mid = { x: (ld.points[0].x + ld.points[1].x) / 2, y: (ld.points[0].y + ld.points[1].y) / 2 };
        await dbl(mid);
        assert(sameJson((await summary()).selectionIds, [ids.leader]), `The leader must be selected (got ${JSON.stringify((await summary()).selectionIds)})`);
        const f = await focus();
        assert(f.where === 'props' && f.field === 'callout' && f.selected === ld.text, `Callout Text must get the cursor with its text selected (got ${JSON.stringify(f)})`);
        await page.keyboard.type('Detail B');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await byId(ids.leader)).text === 'Detail B', 'Enter must save');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await byId(ids.leader)).text === ld.text, 'One Ctrl+Z must restore it');
        return 'Callout Text focused, saved and undone in one step';
      });

      // 12. A title block field on a sheet: ATTEDIT on that field.
      await step('Sheet: double-click on a title block field', async () => {
        await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await waitRaf(page);
        const s = await page.evaluate(() => window.__DESK2D_TEST__.paperToScreen(150, 37));
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        assert(s, 'The sheet must be shown');
        await page.mouse.dblclick(box.x + s.x, box.y + s.y);
        await waitRaf(page);
        await waitRaf(page);
        assert(await modal.isVisible().catch(() => false), 'ATTEDIT must open for the title block');
        const f = await focus();
        assert(f.where === 'dialog' && f.field === 'attr-value-SCALE', `The SCALE field must get the cursor (got ${JSON.stringify(f)})`);
        return 'ATTEDIT opened on SCALE of the title block';
      });

      // 13. An object that was already selected: a double-click on its grip opens the edit and moves nothing.
      await step('Already selected text: double-click on its grip', async () => {
        const before = await byId(ids.text);
        await clickAt(at.text);
        await page.waitForTimeout(600);
        await dbl(before.position);
        assert(!(await hotGrip()), 'No grip may stay live');
        const f = await focus();
        assert(f.where === 'props' && f.field === 'content', `Content must get the cursor (got ${JSON.stringify(f)})`);
        await clickAt({ x: -30, y: -30 });
        assert(sameJson((await byId(ids.text)).position, before.position), 'The click afterwards must move nothing');
        return 'Content focused; the text stayed in place';
      });

      // 13b. Properties closed (laptop width): the double-click opens it with the cursor in the field.
      await step('Properties closed at 1280 px: the double-click opens it', async () => {
        await page.setViewportSize({ width: 1280, height: 720 });
        await waitRaf(page);
        if (await props.isVisible().catch(() => false)) {
          await props.getByRole('button', { name: /Close Properties/i }).click();
          await props.waitFor({ state: 'hidden', timeout: 3000 });
        }
        await submitCli(page, 'ZE');
        await escAll();
        await dbl(at.mtext);
        await props.waitFor({ state: 'visible', timeout: 3000 });
        await page.waitForTimeout(400);
        const f = await focus();
        assert(f.where === 'props' && f.field === 'content' && f.selected === 'Kokken note', `Content must get the cursor in the opened Properties (got ${JSON.stringify(f)})`);
        await page.keyboard.type('Køkken');
        await page.keyboard.press('Control+Enter');
        await waitRaf(page);
        assert((await byId(ids.mtext)).text === 'Køkken', 'Ctrl+Enter must save');
        await page.setViewportSize({ width: 1440, height: 900 });
        await waitRaf(page);
        return 'Properties opened by the double-click; Content focused; saved';
      });

      // 14. Table (a Preview tool): the double-clicked cell gets the cursor.
      await ctx.ensurePreviewFeaturesEnabled(page);
      /** Creates a table with TABLE; returns its id and the middle of row 2, column 2. */
      const placeTable = async () => {
        await submitCli(page, 'TABLE');
        await modal.waitFor({ state: 'visible', timeout: 3000 });
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await waitRaf(page);
        let tbl = (await getActiveDoc(page)).entities.find((e) => e.type === 'table');
        if (!tbl) {
          // The table is placed with a click: an empty spot right of the drawing.
          const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
          await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.3);
          await waitRaf(page);
          tbl = (await getActiveDoc(page)).entities.find((e) => e.type === 'table');
        }
        assert(tbl, 'TABLE must create a table');
        const titleH = tbl.title ? tbl.textHeight * 2.2 : 0;
        return {
          id: tbl.id,
          cell: {
            x: tbl.position.x + tbl.colWidths[0] + tbl.colWidths[1] / 2,
            y: tbl.position.y - titleH - tbl.rowHeights[0] - tbl.rowHeights[1] / 2,
          },
        };
      };
      await step('Table: double-click edits that cell', async () => {
        const { id: tblId, cell } = await placeTable();
        const tbl = { id: tblId };
        await escAll();
        await submitCli(page, 'ZE');
        await waitRaf(page);
        await dbl(cell);
        assert(sameJson((await summary()).selectionIds, [tbl.id]), `The table must be selected (got ${JSON.stringify((await summary()).selectionIds)})`);
        const f = await focus();
        assert(f.where === 'props' && f.field === 'cell-1-1', `Row 2, column 2 must get the cursor (got ${JSON.stringify(f)})`);
        const d0 = (await summary()).undoDepth;
        await page.keyboard.type('42');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        assert((await byId(tbl.id)).cells[1][1] === '42', 'Enter must save the cell');
        assert((await summary()).undoDepth === d0 + 1, 'One undo step');
        return 'Row 2, column 2 focused; 42 saved in one step';
      });

      // 16. A typed text is never lost (dobbeltklik-redigerer-02). The field keeps the typed text until it is left, so
      // every way of leaving it with the mouse or a shortcut must save the text on the object it was typed for, as one
      // undo step, and never on the object clicked next. Real clicks and keys only; nothing calls blur() to save.
      await escAll();
      // Only the file picker is simulated: Desk2D writes a real file into this context's private browser storage.
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
      }));
      /** Waits until object `id` in the saved Rooms.f2d holds `text` (false if it never does). */
      const savedFileHolds = (id, text) => waitForPageCondition(page, async ([eid, t]) => {
        try {
          const file = await (await (await navigator.storage.getDirectory()).getFileHandle('Rooms.f2d')).getFile();
          const ent = JSON.parse(await file.text()).document.entities.find((e) => e.id === eid);
          return JSON.stringify(ent ?? null).includes(t);
        } catch { return false; }
      }, [id, text], { timeout: 5000, polling: 200 }).then(() => true, () => false);
      const activeTitle = async () => (await page.locator('.doc-tab.active').getAttribute('title')) ?? '';
      /** What the user sees after a save: the last log lines and any open window. */
      const saveSeen = async () => `log ${(await logLines()).slice(-2).join(' | ')}; window ${(await page.locator('[role="dialog"], .modal-card').first().innerText().catch(() => '')).slice(0, 160)}`;
      const table = await placeTable();
      await escAll();
      await submitCli(page, 'ZE');
      await waitRaf(page);
      await page.getByTestId('ribbon-new').click();
      const roomsTab = page.locator('.doc-tab[title^="Rooms"]').first();
      const otherTab = page.locator('.doc-tab:not([title^="Rooms"])').first();
      await roomsTab.click();
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.insert ?? 0) >= 3, null, { timeout: 4000 });
      // A table does not survive DXF unchanged, so the drawing is saved once as a Desk2D file; Ctrl+S then writes it.
      await page.getByTestId('cli-input').press('Control+Shift+s');
      await page.getByTestId('save-as-filename-input').fill('Rooms');
      await page.getByTestId('save-as-fmt-f2d').click();
      await page.getByTestId('save-as-confirm-btn').click();
      await page.waitForFunction(() => /^Rooms\.f2d(?! \*)/.test(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? ''), null, { timeout: 5000 });
      await ctx.clickRibbonTab(page, 'Home');
      await escAll();
      const ld0 = await byId(ids.leader);
      const leaderMid = { x: (ld0.points[0].x + ld0.points[1].x) / 2, y: (ld0.points[0].y + ld0.points[1].y) / 2 };
      const draftFields = [
        { name: 'TEXT Content', field: 'content', id: ids.text, at: at.text, read: (e) => e.text, other: 'mtext' },
        { name: 'MTEXT Content', field: 'content', id: ids.mtext, at: at.mtext, read: (e) => e.text, other: 'text' },
        { name: 'Override', field: 'override', id: ids.dim, at: at.dim, read: (e) => e.textOverride ?? '', other: 'text' },
        { name: 'Callout Text', field: 'callout', id: ids.leader, at: leaderMid, read: (e) => e.text, other: 'text' },
        { name: 'Table cell', field: 'cell-1-1', id: table.id, at: table.cell, read: (e) => e.cells[1][1], other: 'text' },
      ];
      const ensureProps = async () => {
        if (await props.isVisible().catch(() => false)) return;
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Control+1');
        await props.waitFor({ state: 'visible', timeout: 3000 });
      };
      /** Double-click the object and type; returns the drawing and undo depth from before typing. */
      const typeInto = async (f, typed) => {
        await ensureProps();
        const before = await getActiveDoc(page);
        const d0 = (await summary()).undoDepth;
        await dbl(f.at);
        const fo = await focus();
        assert(fo.where === 'props' && fo.field === f.field, `${f.name} must get the cursor (got ${JSON.stringify(fo)})`);
        await page.keyboard.type(typed);
        assert((await byId(f.id)) && f.read(await byId(f.id)) !== typed, 'The text must not be saved while typing');
        return { before, d0 };
      };
      /** The typed text is on the object it was typed for, as one undo step; nothing else changed. */
      const assertSavedOnce = async (f, typed, before, d0) => {
        const after = await getActiveDoc(page);
        const target = after.entities.find((e) => e.id === f.id);
        assert(target && f.read(target) === typed, `The text must be saved on the object it was typed for (got ${JSON.stringify(target && f.read(target))})`);
        const beforeById = new Map(before.entities.map((e) => [e.id, e]));
        const changed = after.entities.filter((e) => e.id !== f.id && !sameJson(e, beforeById.get(e.id))).map((e) => `${e.type}:${e.id}`);
        assert(changed.length === 0 && after.entities.length === before.entities.length, `Only that object may change (also changed: ${JSON.stringify(changed)})`);
        assert((await summary()).undoDepth === d0 + 1, `It must be one undo step (got ${(await summary()).undoDepth - d0})`);
        // Undo is checked with the keyboard outside any field.
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(sameJson(await byId(f.id), beforeById.get(f.id)), 'One Ctrl+Z must restore the object');
      };
      const draftEvents = [
        { name: 'click on another object', run: async (f) => clickAt(at[f.other]) },
        { name: 'click on empty drawing', run: async () => clickAt({ x: 200, y: -100 }) },
        {
          name: 'double-click on another text',
          run: async (f) => {
            await dbl(at[f.other]);
            const fo = await focus();
            const otherText = (await byId(ids[f.other])).text;
            assert(fo.where === 'props' && fo.field === 'content' && fo.value === otherText, `The other text must get the cursor with its own text (got ${JSON.stringify(fo)})`);
          },
        },
        {
          name: 'Ctrl+S',
          run: async (f, typed) => {
            await page.keyboard.press('Control+s');
            assert(await savedFileHolds(f.id, typed), `The saved file must hold the typed text on that object (${await saveSeen()})`);
            assert(!(await activeTitle()).includes('*'), `After Ctrl+S the drawing must be saved (${await activeTitle()}; ${await saveSeen()})`);
          },
        },
        {
          name: 'switch drawing tab',
          run: async (f, typed) => {
            await otherTab.click();
            await waitRaf(page);
            const other = await getActiveDoc(page);
            assert(!JSON.stringify(other.entities).includes(typed), 'The text must never go to the other drawing');
            await roomsTab.click();
            await waitRaf(page);
          },
        },
        { name: 'close Properties', run: async () => { await props.getByRole('button', { name: /Close Properties/i }).click(); await props.waitFor({ state: 'hidden', timeout: 3000 }); } },
        { name: 'Ribbon command', run: async () => { await ctx.clickRibbonTool(page, /^Line$/i); assert((await summary()).activeCommand, 'LINE must start'); } },
      ];
      for (const [fi, f] of draftFields.entries()) {
        for (const [ei, ev] of draftEvents.entries()) {
          await step(`Typed text kept: ${f.name} + ${ev.name}`, async () => {
            const typed = `Draft ${fi}${ei}`;
            const { before, d0 } = await typeInto(f, typed);
            await ev.run(f, typed);
            await waitRaf(page);
            await assertSavedOnce(f, typed, before, d0);
            return `"${typed}" saved on ${f.name} in one step`;
          });
        }
      }
      // Esc right after typing is still no change.
      await step('Typed text: Esc changes nothing', async () => {
        for (const f of draftFields) {
          const { before, d0 } = await typeInto(f, 'Never saved');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await clickAt({ x: 200, y: -100 });
          assert(sameJson(await byId(f.id), before.entities.find((e) => e.id === f.id)), `${f.name}: Esc must change nothing`);
          assert((await summary()).undoDepth === d0, `${f.name}: Esc must add no undo step`);
        }
        return 'Esc kept all five fields unchanged';
      });

      // 15. A text inside the block editor.
      await step('Block editor: double-click on a text in the block', async () => {
        const label = await byId(ids.label);
        await clickAt({ x: label.position.x + 20, y: label.position.y });
        await ctx.clickRibbonTab(page, 'Insert');
        await ctx.clickRibbonTool(page, /^Block Editor$/i);
        await page.locator('[data-testid="bedit-edit-geometry-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        await submitCli(page, 'ZE');
        await waitRaf(page);
        assert(await page.locator('.bedit-banner').isVisible().catch(() => false), `The block editor must be open (log ${(await logLines()).slice(-2).join(' | ')})`);
        // The block editor shows the block's own objects at their block coordinates.
        const inner = (await getActiveDoc(page)).blocks.LABEL.entities.find((e) => e.type === 'text' && e.text === 'Door');
        assert(inner, 'Fixture: LABEL must hold the text "Door"');
        await dbl({ x: inner.position.x + 6, y: inner.position.y + 2 });
        const f = await focus();
        assert(f.where === 'props' && f.field === 'content' && f.value === 'Door', `Content must get the cursor in the block editor (got ${JSON.stringify(f)})`);
        await page.keyboard.press('Escape');
        const cancel = page.locator('button', { hasText: /^Cancel \(BCLOSE\)$/ }).first();
        if (await cancel.isVisible().catch(() => false)) await cancel.click();
        const discard = page.getByTestId('bclose-confirm').getByRole('button', { name: /Discard/i });
        if (await discard.isVisible().catch(() => false)) await discard.click();
        return 'Content focused on the text in the block editor';
      });

      // 17. Closing the page right after typing in a saved (clean) drawing: the browser asks before leaving, and the
      // text is already on its object with the drawing marked as changed. The question is dismissed, so the page stays.
      const saveClean = async () => {
        await escAll();
        await page.locator('[data-testid="cad-viewport"]').hover();
        await page.keyboard.press('Control+s');
        await page.waitForFunction(() => !document.querySelector('.doc-tab.active')?.getAttribute('title')?.includes('*'), null, { timeout: 4000 })
          .catch(async () => { throw new Error(`Ctrl+S must save the drawing first (${await saveSeen()})`); });
      };
      /** The type of the first native dialog after `seen` dialogs (null if none comes). */
      const nextNativeDialog = async (seen) => {
        for (let i = 0; i < 30 && guards.telemetry.nativeDialogs.length <= seen; i++) await new Promise((r) => setTimeout(r, 100));
        return guards.telemetry.nativeDialogs[seen]?.type ?? null;
      };
      for (const f of draftFields) {
        await step(`Typed text kept: ${f.name} + closing the page`, async () => {
          if (page.isClosed()) throw new Error('The page was closed by an earlier case');
          await saveClean();
          const typed = `Closing ${f.field}`;
          const { d0 } = await typeInto(f, typed);
          // The harness answers native dialogs; it dismisses this one, so the page stays open.
          const seen = guards.telemetry.nativeDialogs.length;
          await page.close({ runBeforeUnload: true });
          const kind = await nextNativeDialog(seen);
          assert(kind === 'beforeunload' && !page.isClosed(), `The browser must ask before closing (dialog ${kind}, closed ${page.isClosed()})`);
          await waitRaf(page);
          assert(f.read(await byId(f.id)) === typed, `The text must be on its object (got ${JSON.stringify(f.read(await byId(f.id)))})`);
          assert((await activeTitle()).includes('*'), 'The drawing must be marked as changed');
          assert((await summary()).undoDepth === d0 + 1, 'One undo step');
          return 'The browser asked; the text was on its object and the drawing marked as changed';
        });
      }

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);

      // 18. Reloading the page right after typing (the question accepted): the text is in the autosave.
      try {
        await ctx.recordStep('Typed text kept: reloading the page', 'Browser reload', 'Text in the autosave', async () => {
          if (page.isClosed()) throw new Error('The page was closed by an earlier case');
          await saveClean();
          const typed = 'Reload draft';
          await typeInto(draftFields[0], typed);
          const seen = guards.telemetry.nativeDialogs.length;
          guards.setNextNativeDialogDecision('accept');
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
          const kind = await nextNativeDialog(seen);
          await page.waitForFunction(() => !!window.__DESK2D_TEST__, null, { timeout: 60000 });
          const keys = await page.evaluate((t) => Object.keys(localStorage).filter((k) => (localStorage.getItem(k) ?? '').includes(t)), typed);
          assert(kind === 'beforeunload', `The browser must ask before reloading (dialog ${kind})`);
          assert(keys.length > 0, 'The typed text must be in the autosave after the reload');
          return `The browser asked; the text is in the autosave (${keys.length} record(s))`;
        });
      } catch (err) {
        failures.push(`Reload: ${String(err?.message || err).split('\n')[0].slice(0, 240)}`);
      }

      assert(failures.length === 0, `${failures.length} case(s) failed:\n  ${failures.join('\n  ')}`);
      return '16 double-click cases, 35 ways of leaving a typed field, Esc, closing and reloading the page';
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
