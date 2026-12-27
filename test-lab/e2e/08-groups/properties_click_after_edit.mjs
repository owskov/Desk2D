// Suite 08 · 8.G[properties_click_after_edit] — the first click on the drawing after an edit in Properties.
//
// Seen in a blind UX run (egenskaber-klik-flytter-01): double-click a short text, change Content in Properties, press
// Tab (focus goes to Pos X) and click another text. The edited text jumped to the click ("Grip edit applied") instead
// of the other text being selected. The second press of the double-click had landed on the text's own grip and left
// it live while the user worked in Properties.
//
// The first click on the drawing after an edit in Properties must do what a click always does: select what is under
// the cursor (added to the selection, as any click) or clear. An unfinished value is saved on the object it was typed for, never on the newly clicked one.
// Also a double-click alone (no edit) must not leave a live grip. Covered: Tab, Enter, a click in another field and a click straight on the drawing; TEXT, MTEXT, a dimension, a line,
// a circle, a block with a field and several selected objects; Model and a layout. Deliberate grip edits (click the
// grip, click the new point) still work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Synthetic public drawing (no customer data): two texts as in a revision table, a note, a line, a circle and two
 *  copies of a revision block with one field. */
function makeSheetDxf() {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  const line = (x1, y1, x2, y2, layer = '0') => { p(0, 'LINE'); p(8, layer); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'NOTES'); p(70, 0); p(62, 3); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'REVBOX'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'REVBOX');
  line(0, 0, 30, 0); line(30, 0, 30, 12); line(30, 12, 0, 12); line(0, 12, 0, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 3); p(20, 3); p(30, 0); p(40, 5); p(1, '-'); p(3, 'Revision'); p(2, 'REV'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'TB'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'TB');
  line(0, 0, 180, 0); line(180, 0, 180, 40); line(180, 40, 0, 40); line(0, 40, 0, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 10); p(20, 15); p(30, 0); p(40, 6); p(1, '-'); p(3, 'Title'); p(2, 'TITLE'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  // A title block with a field on the sheet (paper space).
  p(0, 'INSERT'); p(8, '0'); p(67, 1); p(66, 1); p(2, 'TB'); p(10, 20); p(20, 20); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(67, 1); p(10, 30); p(20, 35); p(30, 0); p(40, 6); p(1, 'PLAN'); p(2, 'TITLE'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'TEXT'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(40, 10); p(1, 'A');
  p(0, 'TEXT'); p(8, '0'); p(10, 40); p(20, 0); p(30, 0); p(40, 10); p(1, 'DATE');
  p(0, 'MTEXT'); p(8, '0'); p(10, 0); p(20, 70); p(30, 0); p(40, 8); p(41, 60); p(71, 1); p(1, 'NOTE');
  line(0, 100, 80, 100, 'NOTES');
  p(0, 'CIRCLE'); p(8, '0'); p(10, 150); p(20, 40); p(30, 0); p(40, 20);
  for (const [x, v] of [[100, 'A'], [150, 'B']]) {
    p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'REVBOX'); p(10, x); p(20, -40); p(30, 0);
    p(0, 'ATTRIB'); p(8, '0'); p(10, x + 3); p(20, -37); p(30, 0); p(40, 5); p(1, v); p(2, 'REV'); p(70, 0);
    p(0, 'SEQEND'); p(8, '0');
  }
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

const GRIP_LOG = /Grip edit applied|Grebsændring udført/;

export default {
  id: 'properties_click_after_edit',
  title: 'First click on the drawing after an edit in Properties selects (never finishes a stray grip edit)',
  commands: ['PROPERTIES', 'DIMLINEAR'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    // Every case runs, also after a failing one, so a run shows the whole matrix; the group fails at the end.
    const failures = [];
    // Each case starts from the same drawing: whatever it changed (also a stray grip edit) is undone afterwards.
    const recordStep = async (...args) => {
      const depth = (await summary()).undoDepth;
      try {
        await ctx.recordStep(...args);
      } catch (err) {
        failures.push(`${args[0]}: ${String(err?.message || err).split('\n')[0].slice(0, 220)}`);
      }
      if ((await summary()).activeSpace !== 'model') await page.locator('[data-testid="space-tab-model"]').click();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      for (let i = 0; i < 6 && (await summary()).undoDepth > depth; i++) {
        await page.keyboard.press('Control+z');
        await waitRaf(page);
      }
    };
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-props-click-'));
    const dxf = path.join(tmpDir, 'Revisions.dxf');
    fs.writeFileSync(dxf, makeSheetDxf());
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const hotGrip = () => page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
    const props = page.locator('[data-side-panel="props"]');
    const gripLogCount = async () => (await page.locator('.cli-log-line').allTextContents()).filter((l) => GRIP_LOG.test(l)).length;
    const byId = async (id) => (await getActiveDoc(page)).entities.find((e) => e.id === id);
    const screenOf = async (pt, dx = 0, dy = 0) => {
      const s = await worldToPagePoint(page, pt.x, pt.y);
      return { x: s.x + dx, y: s.y + dy };
    };
    const clickAt = async (s) => {
      await page.mouse.click(s.x, s.y);
      await waitRaf(page);
    };
    const clearSelection = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
      if ((await summary()).selectionIds?.length) {
        await submitCli(page, '');
        await page.keyboard.press('Escape');
        await waitRaf(page);
      }
    };
    const ensureProps = async () => {
      if (!(await props.isVisible().catch(() => false))) {
        await page.keyboard.press('Control+1');
        await waitRaf(page);
      }
      await props.waitFor({ state: 'visible', timeout: 3000 });
    };
    const field = (name) => props.getByRole('textbox', { name, exact: true });
    const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    /** A click on an object adds it to the selection (as without any edit); Esc or a click beside clears it. */
    const selectionIs = async (want) => {
      const got = [...((await summary()).selectionIds ?? [])].sort();
      return { ok: sameJson(got, [...want].sort()), got };
    };

    try {
      await page.setInputFiles('[data-testid="file-open-input"]', dxf);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.insert ?? 0) >= 2, null, { timeout: 10000 });
      await submitCli(page, 'DIMLINEAR');
      for (const t of ['0,130', '80,130', '40,145']) await submitCli(page, t);
      await page.keyboard.press('Escape');
      if ((await summary()).activeSpace !== 'model') await page.locator('[data-testid="space-tab-model"]').click();
      assert((await getActiveDoc(page)).layouts.some((l) => l.paperEntities?.some((e) => e.type === 'insert')), 'Fixture: the title block must be on a sheet');
      await submitCli(page, 'ZE');
      await waitRaf(page);
      await clearSelection();
      await ensureProps();

      const doc0 = await getActiveDoc(page);
      const find = (pred) => doc0.entities.find(pred);
      const ids = {
        text: find((e) => e.type === 'text' && e.text === 'A').id,
        date: find((e) => e.type === 'text' && e.text === 'DATE').id,
        mtext: find((e) => e.type === 'mtext').id,
        line: find((e) => e.type === 'line').id,
        circle: find((e) => e.type === 'circle').id,
        dim: find((e) => e.type === 'dimension').id,
        insert: find((e) => e.type === 'insert' && Math.abs(e.position.x - 100) < 1e-6).id,
      };
      assert(Object.values(ids).every(Boolean), 'Fixture entities missing');
      const dateMiddle = async () => screenOf({ x: 60, y: 5 });

      /** Where the double-click lands: next to the object's own grip (inside the 8 px grip radius), on the object. */
      const nearGrip = {
        text: async (e) => screenOf(e.position, 4, -4),
        mtext: async (e) => screenOf(e.position, 4, 4),
        dim: async (e) => screenOf(e.textPos, 0, 0),
        line: async (e) => screenOf({ x: (e.p1.x + e.p2.x) / 2, y: (e.p1.y + e.p2.y) / 2 }),
        circle: async (e) => screenOf({ x: e.center.x + e.radius, y: e.center.y }),
        insert: async (e) => screenOf(e.position, 0, -3),
      };
      /** Geometry that a stray grip edit would change. */
      const geometry = (e) => {
        switch (e.type) {
          case 'text': case 'mtext': case 'insert': return e.position;
          case 'dimension': return { p1: e.p1, p2: e.p2, textPos: e.textPos };
          case 'line': return { p1: e.p1, p2: e.p2 };
          case 'circle': return e.center;
          default: return null;
        }
      };
      /** The field each case edits, the value typed and how to read it back from the object. */
      const edits = {
        text: { name: 'Height', value: '14', read: (e) => e.height, want: 14 },
        mtext: { name: 'Height', value: '9', read: (e) => e.height, want: 9 },
        dim: { name: 'Dim Scale', value: '2', read: (e) => e.dimScale, want: 2 },
        line: { name: 'LT Scale', value: '3', read: (e) => e.ltscale, want: 3 },
        circle: { name: 'Radius', value: '24', read: (e) => e.radius, want: 24 },
        insert: { testId: 'attr-value-REV', value: 'C', read: (e) => e.attributes?.REV ?? e.attributeValues?.REV, want: 'C' },
      };

      // 1. The reported sequence, exactly: double-click, Content, Tab, click the other text.
      await recordStep('K3: double-click text, change Content, Tab, click the next text', 'Canvas dblclick > Properties Content > Tab > click', 'Noun-first selection', async () => {
        await clearSelection();
        const a = await byId(ids.text);
        const date = await byId(ids.date);
        const grips = await gripLogCount();
        const s = await nearGrip.text(a);
        await page.mouse.dblclick(s.x, s.y);
        await waitRaf(page);
        assert(sameJson((await summary()).selectionIds, [ids.text]), 'Double-click must select the text');
        const content = props.locator('textarea').first();
        await content.click();
        await content.fill('B');
        await page.keyboard.press('Tab');
        await waitRaf(page);
        const focus = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
        assert(focus === 'Pos X', `Tab after Content must go to Pos X (got ${focus})`);
        await clickAt(await dateMiddle());
        const after = await byId(ids.text);
        assert(sameJson(after.position, a.position), `The edited text moved to the click: ${JSON.stringify(a.position)} -> ${JSON.stringify(after.position)}`);
        assert(after.text === 'B', `Content must stay on the edited text (got ${after.text})`);
        assert(sameJson(await byId(ids.date), date), 'The clicked text must be unchanged');
        const sel = await selectionIs([ids.text, ids.date]);
        assert(sel.ok, `The click must select the other text, as a click does without the edit (got ${JSON.stringify(sel.got)})`);
        assert((await gripLogCount()) === grips, 'No grip edit may be applied');
        assert(!(await hotGrip()), 'No grip may be left live');
        return 'Text stays at its place with the new Content; the click selects DATE; no grip edit';
      });

      // 2. Every ending × every kind of object, in Model.
      for (const kind of ['text', 'mtext', 'dim', 'line', 'circle', 'insert']) {
        for (const ending of ['no edit', 'Tab', 'Enter', 'another field', 'drawing']) {
          await recordStep(`${kind}: edit in Properties, ${ending}, click another object`, `Canvas dblclick > Properties ${edits[kind].name ?? 'field REV'} > ${ending} > click`, 'Noun-first selection', async () => {
            await clearSelection();
            const id = ids[kind];
            const before = await byId(id);
            const date = await byId(ids.date);
            const grips = await gripLogCount();
            const s = await nearGrip[kind](before);
            await page.mouse.dblclick(s.x, s.y);
            await waitRaf(page);
            if (kind === 'insert') {
              // 3 px from the REVBOX grip and about 10 px from the REV text: the block's own line is nearer, so the
              // double-click selects the block and Edit Values (ATTEDIT) stays shut (b951ec0a2, which narrowed 3aefda9ea).
              // A double-click on the field text itself still opens Edit Values (double_click_edit covers it).
              assert((await summary()).openModal === null, `Double-click next to the block's grip must only select the block, got the window ${JSON.stringify((await summary()).openModal)}`);
            }
            assert(sameJson((await summary()).selectionIds, [id]), `Double-click must select the ${kind} (got ${JSON.stringify((await summary()).selectionIds)})`);
            const edit = edits[kind];
            const editing = ending !== 'no edit';
            const input = edit.testId ? props.getByTestId(edit.testId) : field(edit.name);
            if (editing) {
              await input.click();
              await input.fill(edit.value);
            }
            if (ending === 'Tab') await page.keyboard.press('Tab');
            else if (ending === 'Enter') await page.keyboard.press('Enter');
            else if (ending === 'another field') await field('Transp %').click();
            await waitRaf(page);
            await clickAt(await dateMiddle());
            const after = await byId(id);
            assert(sameJson(geometry(after), geometry(before)), `${kind} moved after ${ending}: ${JSON.stringify(geometry(before))} -> ${JSON.stringify(geometry(after))}`);
            if (editing) assert(sameJson(edit.read(after), edit.want), `${kind}: the value typed must be saved on it after ${ending} (got ${JSON.stringify(edit.read(after))})`);
            else assert(sameJson(after, before), `${kind}: a double-click alone must not change it`);
            assert(sameJson(await byId(ids.date), date), `${kind}/${ending}: the clicked text must be unchanged`);
            const sel = await selectionIs([id, ids.date]);
            assert(sel.ok, `${kind}/${ending}: the click must select the other text, as a click does without the edit (got ${JSON.stringify(sel.got)})`);
            assert((await gripLogCount()) === grips, `${kind}/${ending}: no grip edit may be applied`);
            assert(!(await hotGrip()), `${kind}/${ending}: no grip may be left live`);
            if (!editing) return `${kind} stayed in place after a double-click alone; the click selected DATE`;
            await page.keyboard.press('Control+z');
            await waitRaf(page);
            assert(sameJson(edit.read(await byId(id)), edit.read(before)), `${kind}/${ending}: one Undo must take the edit back`);
            return `${kind} kept its place with the value on it; the click selected DATE`;
          });
        }
      }

      // 2b. No grip at all: a single click selects, a value is typed and the user clicks straight on another object.
      //     The unfinished value belongs to the object it was typed for, never to the one just clicked.
      const awayFromGrips = {
        text: async () => screenOf({ x: 4, y: 6 }),
        circle: async (e) => screenOf({ x: e.center.x + e.radius * Math.cos(Math.PI / 6), y: e.center.y + e.radius * Math.sin(Math.PI / 6) }),
        insert: async (e) => screenOf({ x: e.position.x + 22, y: e.position.y }),
      };
      for (const [kind, other] of [['text', 'date'], ['circle', 'date'], ['insert', 'insert2']]) {
        await recordStep(`${kind}: single click, type a value, click straight on another ${other === 'insert2' ? 'copy' : 'object'}`, `Canvas click > Properties ${edits[kind].name ?? 'field REV'} > click`, 'Unfinished value saved on its object', async () => {
          await clearSelection();
          const id = ids[kind];
          const otherId = other === 'insert2' ? find((e) => e.type === 'insert' && Math.abs(e.position.x - 150) < 1e-6).id : ids[other];
          const before = await byId(id);
          const otherBefore = await byId(otherId);
          await clickAt(await awayFromGrips[kind](before));
          assert(sameJson((await summary()).selectionIds, [id]), `A click must select the ${kind}`);
          const edit = edits[kind];
          const input = edit.testId ? props.getByTestId(edit.testId) : field(edit.name);
          await input.click();
          await input.fill(edit.value);
          const target = other === 'insert2' ? await screenOf({ x: otherBefore.position.x + 22, y: otherBefore.position.y }) : await dateMiddle();
          await clickAt(target);
          const after = await byId(id);
          const otherAfter = await byId(otherId);
          assert(sameJson(edit.read(after), edit.want), `${kind}: the value typed must be saved on it (got ${JSON.stringify(edit.read(after))}; the clicked object has ${JSON.stringify(edit.read(otherAfter) ?? null)})`);
          assert(sameJson(otherAfter, otherBefore), `${kind}: the value must not land on the clicked object (got ${JSON.stringify(edit.read(otherAfter) ?? null)})`);
          assert(sameJson(geometry(after), geometry(before)) || kind === 'circle', `${kind} moved`);
          assert((await selectionIs([id, otherId])).ok, `${kind}: the click must select the other object`);
          return `${kind}: value saved on it; the clicked object unchanged and selected`;
        });
      }

      // 3. A click on empty space after the edit clears the selection (no grip edit).
      await recordStep('Edit, Tab, click empty space', 'Canvas dblclick > Properties Height > Tab > click beside', 'Clear selection', async () => {
        await clearSelection();
        const a = await byId(ids.text);
        const grips = await gripLogCount();
        const s = await nearGrip.text(a);
        await page.mouse.dblclick(s.x, s.y);
        await field('Height').click();
        await field('Height').fill('11');
        await page.keyboard.press('Tab');
        const empty = await screenOf({ x: 60, y: 40 });
        await clickAt(empty);
        await clickAt({ x: empty.x + 2, y: empty.y + 2 });
        const after = await byId(ids.text);
        assert(sameJson(after.position, a.position) && after.height === 11, `Text must stay with height 11 (got ${JSON.stringify(after.position)} h ${after.height})`);
        assert(((await summary()).selectionIds?.length ?? 0) === 0, 'A click on empty space must clear the selection');
        assert((await gripLogCount()) === grips && !(await hotGrip()), 'No grip edit after the click on empty space');
        await page.keyboard.press('Control+z');
        return 'Text kept its place; the click beside cleared the selection';
      });

      // 4. Several selected: DATE, then Shift+double-click A; change the layer; Tab; click the circle.
      await recordStep('Several selected: Layer, Tab, click the circle', 'Click + Shift+dblclick > Properties Layer > Tab > click', 'Noun-first selection', async () => {
        await clearSelection();
        const a = await byId(ids.text);
        const date = await byId(ids.date);
        const grips = await gripLogCount();
        await clickAt(await dateMiddle());
        const s = await nearGrip.text(a);
        await page.keyboard.down('Shift');
        await page.mouse.dblclick(s.x, s.y);
        await page.keyboard.up('Shift');
        await waitRaf(page);
        const sel = (await summary()).selectionIds ?? [];
        assert(sel.length === 2 && sel.includes(ids.text) && sel.includes(ids.date), `Shift+double-click must add the text (got ${JSON.stringify(sel)})`);
        const layer = props.locator('.prop-row', { hasText: /^Layer/ }).locator('select').first();
        await layer.selectOption('NOTES');
        await page.keyboard.press('Tab');
        await waitRaf(page);
        const circle = await byId(ids.circle);
        await clickAt(await screenOf({ x: circle.center.x, y: circle.center.y + circle.radius }));
        const a2 = await byId(ids.text);
        const d2 = await byId(ids.date);
        assert(sameJson(a2.position, a.position) && sameJson(d2.position, date.position), 'Neither selected text may move');
        assert(a2.layer === 'NOTES' && d2.layer === 'NOTES', `Both texts must be on NOTES (got ${a2.layer}, ${d2.layer})`);
        const sel2 = await selectionIs([ids.text, ids.date, ids.circle]);
        assert(sel2.ok, `The click must add the circle to the selection (got ${JSON.stringify(sel2.got)})`);
        assert((await gripLogCount()) === grips && !(await hotGrip()), 'No grip edit with several selected');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        return 'Both texts on NOTES in place; the click selected the circle';
      });

      // 5. On a layout: a double-click in Model leaves no live grip behind, and on the sheet the title block is selected
      //    by a click and its field edited in Properties; the next click on the sheet does not move or change anything.
      await recordStep('Layout: title block field, then a click on the sheet', 'Layout tab > click title block > Properties field > click on the sheet', 'Paper Space', async () => {
        await clearSelection();
        const a = await byId(ids.text);
        const s = await nearGrip.text(a);
        await page.mouse.dblclick(s.x, s.y);
        await waitRaf(page);
        await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeSpace !== 'model', null, { timeout: 4000 });
        await waitRaf(page);
        assert(!(await hotGrip()), 'No grip may be live on the layout');
        const layoutOf = async () => {
          const d = await getActiveDoc(page);
          return d.layouts.find((l) => l.id === d.activeSpace);
        };
        const tb0 = (await layoutOf()).paperEntities.find((e) => e.type === 'insert');
        const box = await page.locator('[data-testid="cad-viewport"]').boundingBox();
        // The sheet is fitted to the window: find the title block on screen by asking where a click selects it.
        const probe = async (fx, fy) => {
          await clickAt({ x: box.x + box.width * fx, y: box.y + box.height * fy });
          return sameJson((await summary()).selectionIds, [tb0.id]);
        };
        let hit = null;
        for (const fy of [0.85, 0.8, 0.9, 0.75, 0.7]) {
          for (const fx of [0.3, 0.25, 0.35, 0.2, 0.4]) {
            await page.keyboard.press('Escape');
            if (await probe(fx, fy)) { hit = { fx, fy }; break; }
          }
          if (hit) break;
        }
        assert(hit, 'A click on the title block on the sheet must select it');
        await ensureProps();
        const fieldInput = props.getByTestId('attr-value-TITLE');
        const shown = await fieldInput.isVisible().catch(() => false);
        let note = 'Properties shows no fields for a title block on the sheet; the click on the sheet changed nothing';
        if (shown) {
          await fieldInput.click();
          await fieldInput.fill('DETAIL');
          await page.keyboard.press('Tab');
          await clickAt({ x: box.x + 6, y: box.y + 6 });
          note = 'title block field saved, block in place, click beside the sheet cleared the selection';
        } else {
          await clickAt({ x: box.x + 6, y: box.y + 6 });
        }
        const tb1 = (await layoutOf()).paperEntities.find((e) => e.id === tb0.id);
        assert(sameJson(tb1.position, tb0.position), 'The title block must not move');
        if (shown) assert(JSON.stringify(tb1).includes('DETAIL'), 'The field value must be saved on the title block');
        assert(((await summary()).selectionIds?.length ?? 0) === 0, 'A click beside the sheet must clear the selection');
        assert(sameJson((await byId(ids.text)).position, a.position), 'The text double-clicked in Model must not move');
        return note;
      });

      // 6. Deliberate grip edits still work: click the line's end grip, click the new point; same for the text.
      await recordStep('Deliberate grip edit: click grip, click new point', 'Click line > click end grip > click point', 'Grip edit', async () => {
        await clearSelection();
        const line = await byId(ids.line);
        await clickAt(await screenOf({ x: 20, y: 100 }));
        assert(sameJson((await summary()).selectionIds, [ids.line]), 'Click must select the line');
        await clickAt(await screenOf(line.p2));
        assert((await hotGrip())?.entityId === ids.line, 'Clicking the end grip must make it live');
        await clickAt(await screenOf({ x: 90, y: 110 }));
        const moved = await byId(ids.line);
        assert(Math.abs(moved.p2.x - 90) < 2 && Math.abs(moved.p2.y - 110) < 2 && sameJson(moved.p1, line.p1), `The end point must move to the click (got ${JSON.stringify(moved.p2)})`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await clearSelection();
        const a = await byId(ids.text);
        await clickAt(await nearGrip.text(a));
        await waitRaf(page);
        await page.waitForTimeout(600); // a separate click, not the second press of a double-click
        await clickAt(await screenOf(a.position));
        assert((await hotGrip())?.entityId === ids.text, 'Clicking the text grip must make it live');
        await clickAt(await screenOf({ x: -20, y: -20 }));
        const t = await byId(ids.text);
        assert(Math.abs(t.position.x + 20) < 2 && Math.abs(t.position.y + 20) < 2, `The text must move to the click (got ${JSON.stringify(t.position)})`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        return 'Line end and text moved to the clicked points; Undo restored them';
      });

      // 7. A live grip and then an edit of that object in Properties: the next click selects, the grip is dropped.
      await recordStep('Live grip, then an edit in Properties, then a click', 'Click text > click grip > Properties Height > Enter > click', 'Grip edit cancelled by the edit', async () => {
        await clearSelection();
        const a = await byId(ids.text);
        const grips = await gripLogCount();
        await clickAt(await nearGrip.text(a));
        await page.waitForTimeout(600);
        await clickAt(await screenOf(a.position));
        assert((await hotGrip())?.entityId === ids.text, 'Expected a live text grip');
        await field('Height').click();
        await field('Height').fill('12');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await clickAt(await dateMiddle());
        const after = await byId(ids.text);
        assert(sameJson(after.position, a.position) && after.height === 12, `The text must keep its place with height 12 (got ${JSON.stringify(after.position)} h ${after.height})`);
        assert((await selectionIs([ids.text, ids.date])).ok, 'The click must select DATE');
        assert((await gripLogCount()) === grips && !(await hotGrip()), 'The grip must be dropped by the edit');
        await page.keyboard.press('Control+z');
        return 'Edit kept on the text in place; the click selected DATE';
      });

      // 8. Same rule for the Layers panel: a live grip, then a click in Layers (make NOTES current), then a click on DATE.
      await recordStep('Live grip, then a click in Layers, then a click', 'Click line > click end grip > Layers: set NOTES current > click', 'Grip edit ended by the panel', async () => {
        await clearSelection();
        const layers = page.locator('[data-side-panel="layers"]');
        if (!(await layers.isVisible().catch(() => false))) await submitCli(page, 'LAYER');
        await layers.waitFor({ state: 'visible', timeout: 3000 });
        const line = await byId(ids.line);
        const grips = await gripLogCount();
        await clickAt(await screenOf({ x: 20, y: 100 }));
        await clickAt(await screenOf(line.p2));
        assert((await hotGrip())?.entityId === ids.line, 'Expected a live end grip');
        await layers.locator('.layer-card', { hasText: 'NOTES' }).locator('.layer-cur-btn').click();
        await waitRaf(page);
        await clickAt(await dateMiddle());
        assert(sameJson(await byId(ids.line), line), 'The line must not change');
        assert((await selectionIs([ids.line, ids.date])).ok, 'The click must select DATE');
        assert((await gripLogCount()) === grips && !(await hotGrip()), 'No grip edit after the click in Layers');
        await page.locator('[data-side-panel="layers"] .layer-card', { hasText: /^\s*[✓○]?\s*0\b/ }).first().locator('.layer-cur-btn').click().catch(() => {});
        return 'Line unchanged; the click after Layers selected DATE';
      });

      assert(failures.length === 0, `${failures.length} case(s) failed:\n  ${failures.join('\n  ')}`);
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
