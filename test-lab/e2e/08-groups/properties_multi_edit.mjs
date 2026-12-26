// Suite 08 · 8.G[properties_multi_edit] — change the shared size of several selected objects in Properties.
//
// Seen in a blind UX run (finde-ux K1): with six holes selected, Properties showed only Layer, Color and Linetype. The
// tester set Ø10.5 on each hole one by one, and "Filter: CIRCLE (6)" jumped back to "All (6)".
//
// Several objects of the same kind show the fields that make sense together (circles/arcs: Radius, Diameter; texts:
// Height, Text Style, Width Factor, Rotation, Justify; dimensions: Dim Style, Text Height, Precision; blocks: Scale,
// Rotation; polylines: Global Width; hatches: Pattern, Scale, Angle). A field shows "Varies" when the values differ, an
// empty entry changes nothing, one edit changes all of them in one Undo step and says how many, and centres,
// insertion points and baselines stay. Locked layers are skipped with a message, a fixed diameter rule takes the new
// value, invalid values are rejected with a reason, and one selected object keeps its fields.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Synthetic plate (no customer data): 6 holes Ø8 + one on a locked layer, an arc, 3 TEXT + 1 MTEXT, 2 slots,
 *  2 copies of a bolt block and 2 hatches. */
function makePlateDxf({ inches = false } = {}) {
  const L = [];
  const p = (c, v) => L.push(String(c), String(v));
  p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, inches ? 1 : 4); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'TABLES');
  p(0, 'TABLE'); p(2, 'LAYER'); p(70, 3);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'HOLES'); p(70, 0); p(62, 1); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'LOCKED'); p(70, 4); p(62, 5); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'BOLT'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'BOLT');
  p(0, 'CIRCLE'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(40, 3);
  p(0, 'LINE'); p(8, '0'); p(10, -3); p(20, 0); p(30, 0); p(11, 3); p(21, 0); p(31, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  for (const [x, y] of [[20, 20], [40, 20], [60, 20], [20, 40], [40, 40], [60, 40]]) {
    p(0, 'CIRCLE'); p(8, 'HOLES'); p(10, x); p(20, y); p(30, 0); p(40, 4);
  }
  p(0, 'CIRCLE'); p(8, 'LOCKED'); p(10, 80); p(20, 20); p(30, 0); p(40, 4);
  p(0, 'ARC'); p(8, '0'); p(10, 80); p(20, 60); p(30, 0); p(40, 6); p(50, 0); p(51, 180);
  for (const [y, s] of [[20, 'PART A'], [30, 'PART B'], [40, 'PART C']]) {
    p(0, 'TEXT'); p(8, '0'); p(10, 100); p(20, y); p(30, 0); p(40, 2.5); p(1, s);
  }
  p(0, 'MTEXT'); p(8, '0'); p(10, 100); p(20, 70); p(30, 0); p(40, 2.5); p(41, 40); p(71, 1); p(1, 'NOTE');
  for (const y of [20, 40]) {
    p(0, 'LWPOLYLINE'); p(8, '0'); p(90, 4); p(70, 1);
    for (const [x, yy] of [[140, y], [170, y], [170, y + 8], [140, y + 8]]) { p(10, x); p(20, yy); }
  }
  for (const x of [150, 170]) {
    p(0, 'INSERT'); p(8, '0'); p(2, 'BOLT'); p(10, x); p(20, 90); p(30, 0);
  }
  for (const x of [20, 60]) {
    p(0, 'HATCH'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(210, 0); p(220, 0); p(230, 1);
    p(2, 'ANSI31'); p(70, 0); p(71, 0); p(91, 1);
    p(92, 2); p(72, 0); p(73, 1); p(93, 4);
    for (const [xx, yy] of [[x, 80], [x + 30, 80], [x + 30, 100], [x, 100]]) { p(10, xx); p(20, yy); }
    p(97, 0); p(75, 0); p(76, 1); p(52, 0); p(41, 1); p(77, 0); p(78, 0); p(98, 0);
  }
  p(0, 'ENDSEC'); p(0, 'EOF');
  return L.join('\n') + '\n';
}

function makeManyCirclesDxf(n) {
  const L = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const cols = Math.ceil(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    L.push('0', 'CIRCLE', '8', '0', '10', String((i % cols) * 12), '20', String(Math.floor(i / cols) * 12), '30', '0', '40', '4');
  }
  L.push('0', 'ENDSEC', '0', 'EOF');
  return L.join('\n') + '\n';
}

export default {
  id: 'properties_multi_edit',
  title: 'Properties edits the shared size of several selected objects (one Undo step, Varies, filter stays)',
  commands: ['PROPERTIES'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const failures = [];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-props-multi-'));
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const props = page.locator('[data-side-panel="props"]');
    const field = (name) => props.getByRole('textbox', { name, exact: true });
    const select = (name) => props.getByRole('combobox', { name, exact: true });
    const filterBox = props.locator('[data-testid="props-type-filter"]');
    const notice = props.locator('[data-testid="props-shared-notice"]');
    const docNow = () => getActiveDoc(page);
    const ofType = async (t) => (await docNow()).entities.filter((e) => e.type === t);
    const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
    const recordStep = async (...args) => {
      try {
        await ctx.recordStep(...args);
      } catch (err) {
        failures.push(`${args[0]}: ${String(err?.message || err).split('\n')[0].slice(0, 240)}`);
      }
    };
    const ensureProps = async () => {
      if (!(await props.isVisible().catch(() => false))) {
        await page.keyboard.press('Control+1');
        await waitRaf(page);
      }
      await props.waitFor({ state: 'visible', timeout: 4000 });
    };
    const clearSelection = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    /** Left → right window over the whole visible drawing area, with the mouse (the plate fits after ZE). */
    const windowSelectAll = async () => {
      await clearSelection();
      const box = await page.locator('[data-testid="cad-overlay-canvas"]').boundingBox();
      const a = { x: box.x + 30, y: box.y + 30 };
      const b = { x: box.x + box.width - 30, y: box.y + box.height - 30 };
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await page.mouse.up();
      await waitRaf(page);
    };
    const clickOn = async (pt) => {
      const s = await worldToPagePoint(page, pt.x, pt.y);
      await page.mouse.click(s.x, s.y);
      await waitRaf(page);
    };
    /** Click in the field, type like a user, Enter. */
    const typeInto = async (locator, text) => {
      await locator.click();
      await page.keyboard.press('Control+a');
      if (text === '') await page.keyboard.press('Delete');
      else await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
      await waitRaf(page);
    };
    const filterTo = async (type) => {
      await filterBox.selectOption(type);
      await waitRaf(page);
    };
    /** After ZE the plate touches the window edge: one wheel step out leaves room for the selection window. */
    const zoomOutStep = async () => {
      const box = await page.locator('[data-testid="cad-overlay-canvas"]').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 240);
      await waitRaf(page);
      await waitRaf(page);
    };
    const undoDepth = async () => (await summary()).undoDepth;
    const undoTo = async (depth) => {
      await page.locator('.cad-canvas, canvas').first().hover().catch(() => {});
      for (let i = 0; i < 12 && (await undoDepth()) > depth; i++) {
        await page.keyboard.press('Control+z');
        await waitRaf(page);
      }
    };

    try {
      const dxf = path.join(tmpDir, 'Plate.dxf');
      fs.writeFileSync(dxf, makePlateDxf());
      await page.setInputFiles('[data-testid="file-open-input"]', dxf);
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.circle ?? 0) >= 7, null, { timeout: 15000 });
      // Two dimensions measured on the plate.
      for (const pts of [['0,0', '60,0', '30,-10'], ['0,0', '0,40', '-10,20']]) {
        await submitCli(page, 'DIMLINEAR');
        for (const t of pts) await submitCli(page, t);
        await page.keyboard.press('Escape');
      }
      await submitCli(page, 'ZE');
      await zoomOutStep();
      await waitRaf(page);
      await clearSelection();
      await ensureProps();
      const doc0 = await docNow();
      assert((doc0.entities.filter((e) => e.type === 'hatch').length) === 2, `Fixture: 2 hatches expected, got ${doc0.entities.filter((e) => e.type === 'hatch').length}`);
      assert(doc0.entities.filter((e) => e.type === 'dimension').length === 2, 'Fixture: 2 dimensions expected');
      const holes0 = doc0.entities.filter((e) => e.type === 'circle');

      // F3 + F1: mixed selection, filter to circles, the filter stays, Diameter is there.
      await recordStep('F3: Filter CIRCLE stays shown and narrows the selection', 'Window select > Properties > Filter: CIRCLE', 'Noun-first selection', async () => {
        await windowSelectAll();
        const s = await summary();
        const fits = await props.locator('.prop-selection-header strong').evaluate(el => el.scrollWidth <= el.clientWidth);
        assert(fits, 'The full selection count must fit next to the type filter');
        assert((s.selectionIds?.length ?? 0) >= 18, `Window must select the whole plate (got ${s.selectionIds?.length})`);
        assert(await props.locator('[data-testid="props-mixed-hint"]').isVisible(), 'A mixed selection must say how to edit sizes');
        await filterTo('circle');
        const sel = (await summary()).selectionIds;
        assert(sel.length === 7, `Filter: CIRCLE must leave the 7 circles selected (got ${sel.length})`);
        assert((await filterBox.inputValue()) === 'circle', `The filter must stay on CIRCLE, got "${await filterBox.inputValue()}"`);
        const shown = (await filterBox.locator('option:checked').textContent())?.trim();
        // Type names are shown in the user's language ("Circle"), not as DXF names ("CIRCLE").
        assert(/Circle \(7\)/.test(shown ?? ''), `Filter shows "${shown}"`);
        const options = await filterBox.locator('option').allTextContents();
        assert(!options.some((o) => /CIRCLE|POLYLINE|INSERT|HATCH|DIMENSION|MTEXT/.test(o)), `No DXF type names in the filter: ${options.join(' | ')}`);
        assert(await field('Diameter').isVisible(), 'Diameter must be shown for 7 circles');
        assert((await field('Diameter').inputValue()) === '8', `Shared diameter 8 expected, got "${await field('Diameter').inputValue()}"`);
        // "All" brings the whole selection back.
        await filterTo('ALL');
        assert((await summary()).selectionIds.length === s.selectionIds.length, 'All must bring back the original selection');
        return 'filter CIRCLE (7) stays, narrows to the circles, All restores';
      });

      // F2 + F4a: one edit for all circles, one Undo step, count, locked skipped, centres stay.
      await recordStep('F2: Diameter 10,5 on all circles in one Undo step', 'Filter CIRCLE > Diameter 10,5 > Enter', 'Noun-first selection', async () => {
        await windowSelectAll();
        await filterTo('circle');
        const depth = await undoDepth();
        await typeInto(field('Diameter'), '10,5');
        const circles = await ofType('circle');
        const unlocked = circles.filter((c) => c.layer !== 'LOCKED');
        assert(unlocked.length === 6 && unlocked.every((c) => near(c.radius, 5.25)), `6 holes must get Ø10.5: ${unlocked.map((c) => c.radius * 2).join(',')}`);
        assert(near(circles.find((c) => c.layer === 'LOCKED').radius, 4), 'The hole on the locked layer must stay Ø8');
        for (const c of circles) {
          const before = holes0.find((h) => h.id === c.id);
          assert(near(c.center.x, before.center.x) && near(c.center.y, before.center.y), 'Centres must stay');
        }
        assert((await undoDepth()) === depth + 1, `One Undo step expected (${depth} → ${await undoDepth()})`);
        const msg = (await notice.textContent())?.trim() ?? '';
        assert(/Diameter set on 6 objects\./.test(msg) && /1 object on a locked layer was skipped/.test(msg), `Count message: "${msg}"`);
        assert((await filterBox.inputValue()) === 'circle', 'The filter must still be CIRCLE after the edit');
        // The locked hole is skipped, so it must not turn the holes' common value into "Varies".
        assert((await field('Diameter').inputValue()) === '10.5', `Shared Diameter of the editable holes: "${await field('Diameter').inputValue()}"`);
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await ofType('circle')).every((c) => near(c.radius, 4)), 'One Ctrl+Z must bring all holes back to Ø8');
        return `6 × Ø10.5 in 1 step; "${msg}"`;
      });

      // F1b: values differ → Varies; empty Enter changes nothing.
      await recordStep('F1b: Varies and an empty entry change nothing', 'Select circles + arc > Radius', 'Noun-first selection', async () => {
        await windowSelectAll();
        // Circles (r 4) and the arc (r 6): Radius differs.
        await filterTo('circle');
        const s = await worldToPagePoint(page, 86, 60);
        await page.mouse.click(s.x, s.y);
        await waitRaf(page);
        const sel = (await summary()).selectionIds;
        assert(sel.length === 8, `7 circles + arc expected (got ${sel.length})`);
        assert((await field('Radius').inputValue()) === '', 'Radius must be empty when the values differ');
        assert((await field('Radius').getAttribute('placeholder')) === 'Varies', 'Placeholder must say Varies');
        const depth = await undoDepth();
        await typeInto(field('Radius'), '');
        assert((await undoDepth()) === depth, 'An empty entry must not change anything');
        await typeInto(field('Radius'), '5');
        const round = [...(await ofType('circle')), ...(await ofType('arc'))].filter((e) => e.layer !== 'LOCKED');
        assert(round.every((e) => near(e.radius, 5)), 'Radius 5 must apply to circles and the arc');
        const arc = (await ofType('arc'))[0];
        assert(near(arc.center.x, 80) && near(arc.center.y, 60), 'The arc centre must stay');
        await undoTo(depth);
        return 'Varies shown, empty = no change, Radius 5 on circles and arc';
      });

      // F4c: 0, negative and text are rejected with a reason.
      await recordStep('F4c: invalid values are rejected with a reason', 'Filter CIRCLE > Diameter 0 / -3 / abc', 'Noun-first selection', async () => {
        await windowSelectAll();
        await filterTo('circle');
        const depth = await undoDepth();
        await typeInto(field('Diameter'), '0');
        let msg = (await notice.textContent())?.trim() ?? '';
        assert(/Diameter must be greater than 0/.test(msg), `0 must be explained: "${msg}"`);
        await typeInto(field('Diameter'), '-3');
        msg = (await notice.textContent())?.trim() ?? '';
        assert(/Diameter must be greater than 0/.test(msg), `-3 must be explained: "${msg}"`);
        await field('Diameter').click();
        // Going back into the field clears the old message, so it cannot be read as the answer to new text.
        assert(!(await notice.isVisible().catch(() => false)), 'Focusing the field must clear the old "greater than 0" message');
        await page.keyboard.press('Control+a');
        await page.keyboard.type('abc');
        assert(!/abc/.test(await field('Diameter').inputValue()), 'Letters are not accepted in a number field');
        msg = (await notice.textContent())?.trim() ?? '';
        assert(/Diameter must be a number/.test(msg), `A refused letter must be explained: "${msg}"`);
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Enter');
        msg = (await notice.isVisible().catch(() => false)) ? ((await notice.textContent()) ?? '') : '';
        assert(/Diameter was left empty, so nothing changed/.test(msg), `An emptied field must say nothing changed: "${msg}"`);
        await field('Diameter').click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('-');
        await page.keyboard.press('Enter');
        msg = (await notice.textContent())?.trim() ?? '';
        assert(/Diameter must be a number/.test(msg), `Text that is not a number must say so: "${msg}"`);
        await page.keyboard.press('Escape');
        assert((await undoDepth()) === depth, 'Rejected values must not change anything');
        assert((await ofType('circle')).every((c) => near(c.radius, 4)), 'Holes must stay Ø8');
        return 'rejected with "must be greater than 0", letters refused';
      });

      // F1 texts: Height, Width Factor, Justify, Rotation; positions stay.
      await recordStep('F1: Height and Width Factor on 3 TEXT, Height on TEXT + MTEXT', 'Filter TEXT > Height 5', 'Noun-first selection', async () => {
        await windowSelectAll();
        await filterTo('text');
        const before = await ofType('text');
        const depth = await undoDepth();
        await typeInto(field('Height'), '5');
        await typeInto(field('Width Factor'), '0,8');
        await select('Justify').selectOption('center');
        await waitRaf(page);
        const after = await ofType('text');
        assert(after.every((t) => near(t.height, 5) && near(t.widthFactor ?? 1, 0.8) && t.align === 'center'), 'All 3 texts must get height 5, width 0.8, centred');
        for (const t of after) {
          const b = before.find((x) => x.id === t.id);
          assert(near(t.position.x, b.position.x) && near(t.position.y, b.position.y), 'Text insertion points must stay');
        }
        assert((await undoDepth()) === depth + 3, 'Three edits = three Undo steps');
        await undoTo(depth);
        // TEXT + MTEXT together: Height and Rotation, no Width Factor.
        await windowSelectAll();
        await filterTo('text');
        const s = await worldToPagePoint(page, 101, 69);
        await page.mouse.click(s.x, s.y);
        await waitRaf(page);
        assert((await summary()).selectionIds.length === 4, 'TEXT + MTEXT (4) expected');
        assert(!(await field('Width Factor').isVisible().catch(() => false)), 'Width Factor is for TEXT only');
        await typeInto(field('Rotation °'), '90');
        const all = [...(await ofType('text')), ...(await ofType('mtext'))];
        assert(all.every((t) => near(t.rotation, Math.PI / 2)), 'Rotation 90° on TEXT and MTEXT');
        await undoTo(depth);
        return 'TEXT: Height/Width Factor/Justify; TEXT+MTEXT: Rotation';
      });

      // F1 dimensions: Text Height and Precision; invalid precision rejected.
      await recordStep('F1: Text Height and Precision on 2 dimensions', 'Filter DIMENSION > Text Height 3,5 > Precision 1', 'Noun-first selection', async () => {
        await windowSelectAll();
        await filterTo('dimension');
        const depth = await undoDepth();
        await typeInto(field('Text Height'), '3,5');
        await typeInto(field('Precision'), '2,5');
        const msg = (await notice.textContent())?.trim() ?? '';
        assert(/whole number from 0 to 8/.test(msg), `Precision 2.5 must be explained: "${msg}"`);
        await typeInto(field('Precision'), '1');
        const dims = await ofType('dimension');
        assert(dims.every((d) => d.styleOverrides?.textHeight === 3.5 && d.styleOverrides?.precision === 1), 'Both dimensions: text height 3.5, precision 1');
        assert((await undoDepth()) === depth + 2, 'Two edits = two Undo steps');
        await undoTo(depth);
        return 'text height 3.5 + precision 1 on 2 dimensions; 2.5 rejected';
      });

      // F1 blocks, polylines, hatches.
      await recordStep('F1: block scale/rotation, polyline width, hatch pattern/scale', 'Filter INSERT / POLYLINE / HATCH', 'Noun-first selection', async () => {
        await windowSelectAll();
        await filterTo('insert');
        const depth = await undoDepth();
        await typeInto(field('Scale X'), '2');
        await typeInto(field('Rotation °'), '90');
        const ins = await ofType('insert');
        assert(ins.every((e) => near(e.scaleX, 2) && near(e.rotation, Math.PI / 2)), 'Both blocks: scale X 2, rotation 90');
        assert(ins.map((e) => e.position.x).sort().join() === '150,170', 'Block insertion points must stay');
        await windowSelectAll();
        await filterTo('polyline');
        await typeInto(field('Global Width'), '0,5');
        assert((await ofType('polyline')).every((e) => near(e.width ?? 0, 0.5)), 'Both slots: width 0.5');
        await windowSelectAll();
        await filterTo('hatch');
        await select('Pattern').selectOption('NET');
        await typeInto(field('Scale'), '2');
        const h = await ofType('hatch');
        assert(h.every((e) => e.pattern === 'NET' && near(e.scale, 2)), 'Both hatches: NET, scale 2');
        await undoTo(depth);
        return 'blocks, slots and hatches changed together';
      });

      // F4b: a fixed diameter rule follows the new value; it does not spring back.
      await recordStep('F4b: a circle with a diameter rule keeps the new diameter', 'DCDIAMETER > Filter CIRCLE > Diameter 12', 'Bound objects', async () => {
        const depth0 = await undoDepth();
        const hole = (await ofType('circle')).find((c) => near(c.center.x, 20) && near(c.center.y, 20));
        await clearSelection();
        await submitCli(page, 'DCDIAMETER');
        await clickOn({ x: hole.center.x + hole.radius, y: hole.center.y });
        await submitCli(page, '8');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const rule = ((await docNow()).constraints ?? []).find((c) => c.kind === 'diameter' && c.entityIds[0] === hole.id);
        assert(rule, 'Fixture: DCDIAMETER must add a diameter rule');
        // One selected ruled hole first: the value must stick there too (it used to be pulled back by the rule).
        await clearSelection();
        await clickOn({ x: hole.center.x + hole.radius, y: hole.center.y });
        await typeInto(field('Diameter'), '9');
        const one = (await ofType('circle')).find((c) => c.id === hole.id);
        assert(near(one.radius, 4.5), `One ruled hole must keep Ø9, got Ø${one.radius * 2}`);
        assert(/1 object has a diameter or radius constraint/.test((await notice.textContent()) ?? ''), 'The constraint change must be told (one hole)');
        await windowSelectAll();
        await filterTo('circle');
        await typeInto(field('Diameter'), '12');
        const after = (await ofType('circle')).find((c) => c.id === hole.id);
        assert(near(after.radius, 6), `The ruled hole must keep Ø12, got Ø${after.radius * 2}`);
        assert(/1 object has a diameter or radius constraint/.test((await notice.textContent()) ?? ''), 'The constraint change must be told (all holes)');
        const rule2 = ((await docNow()).constraints ?? []).find((c) => c.id === rule.id);
        assert(rule2 && near(Number(rule2.expression ?? rule2.targetValue), 12), `The rule must take the new value: ${JSON.stringify(rule2)}`);
        await undoTo(depth0);
        return 'ruled hole Ø12, rule value 12';
      });

      // F6: one object keeps its fields and behaviour.
      await recordStep('F6: one selected circle has the same fields as before', 'Click one hole > Radius 3', 'Noun-first selection', async () => {
        await windowSelectAll();
        await filterTo('circle');
        await clearSelection();
        const hole = (await ofType('circle')).find((c) => near(c.center.x, 40) && near(c.center.y, 20));
        await clickOn({ x: hole.center.x + hole.radius, y: hole.center.y });
        assert((await summary()).selectionIds.length === 1, 'Fixture: one hole picked');
        // A new pick ends the filter: no "Filter: Circle (1)" left over from the earlier selection.
        assert(!(await filterBox.isVisible().catch(() => false)), 'One newly picked object must not show the old type filter');
        for (const name of ['Center X', 'Center Y', 'Radius', 'Diameter']) assert(await field(name).isVisible(), `${name} must be shown for one circle`);
        const depth = await undoDepth();
        await typeInto(field('Radius'), '3');
        assert(near((await ofType('circle')).find((c) => c.id === hole.id).radius, 3), 'Radius 3 on the one circle');
        assert(!(await notice.isVisible().catch(() => false)), 'No count message for one object');
        await typeInto(field('Radius'), '0');
        assert(/Radius must be greater than 0/.test((await notice.textContent()) ?? ''), 'One object: 0 is explained too');
        assert((await undoDepth()) === depth + 1, 'One edit = one Undo step');
        await undoTo(depth);
        return 'Center X/Y, Radius, Diameter; same Undo';
      });

      // F4c: fractions in an inch drawing, as for one object.
      await recordStep('F4c: fractions work in an inch drawing', 'Open inch plate > Filter CIRCLE > Diameter 1/2', 'Noun-first selection', async () => {
        const inch = path.join(tmpDir, 'PlateInch.dxf');
        fs.writeFileSync(inch, makePlateDxf({ inches: true }));
        await page.setInputFiles('[data-testid="file-open-input"]', inch);
        await page.waitForFunction(() => {
          const api = window.__DESK2D_TEST__;
          const s = api.getStateSummary();
          if ((s.activeTabName !== 'PlateInch' && s.activeTabName !== 'PlateInch.dxf') || (s.entityCountsByType?.circle ?? 0) < 7) return false;
          const doc = JSON.parse(api.serializeActiveProject()).document;
          return doc?.settings?.units === 'in';
        }, null, { timeout: 15000 });
        await submitCli(page, 'ZE');
        await zoomOutStep();
        await waitRaf(page);
        await ensureProps();
        await windowSelectAll();
        await filterTo('circle');
        await typeInto(field('Diameter'), '1/2');
        const c = (await ofType('circle')).filter((e) => e.layer !== 'LOCKED');
        assert(c.length === 6 && c.every((e) => near(e.radius, 0.25)), `1/2" must give r 0.25: ${c.map((e) => e.radius).join(',')}`);
        await typeInto(field('Diameter'), '1 1/4');
        assert((await ofType('circle')).filter((e) => e.layer !== 'LOCKED').every((e) => near(e.radius, 0.625)), '1 1/4" must give r 0.625');
        return '1/2 and 1 1/4 accepted';
      });

      // F4c (after the merge with vinkel-broek-og-valg): fractions and a comma in one and in several selected objects,
      // in a length field (Diameter) and in a degree field (Rotation °, never read as a fraction).
      await recordStep('F4c: 1/2, 1 1/4, 22 1/2 and a comma in one and several objects', 'Inch plate > Diameter / Rotation °', 'Noun-first selection', async () => {
        const holes = async () => (await ofType('circle')).filter((e) => e.layer !== 'LOCKED');
        await windowSelectAll();
        await filterTo('circle');
        await typeInto(field('Diameter'), '22 1/2');
        assert((await holes()).every((e) => near(e.radius, 11.25)), `Several: 22 1/2" must give r 11.25: ${(await holes()).map((e) => e.radius).join(',')}`);
        await typeInto(field('Diameter'), '2,5');
        assert((await holes()).every((e) => near(e.radius, 1.25)), 'Several: 2,5 must give r 1.25');
        // One hole: the same input, the same result.
        const hole = (await holes())[0];
        await clearSelection();
        await clickOn({ x: hole.center.x + hole.radius, y: hole.center.y });
        assert((await summary()).selectionIds.length === 1, 'Fixture: one hole picked');
        const one = async () => (await ofType('circle')).find((e) => e.id === hole.id);
        for (const [text, r] of [['1/2', 0.25], ['1 1/4', 0.625], ['22 1/2', 11.25], ['1,5', 0.75]]) {
          await typeInto(field('Diameter'), text);
          assert(near((await one()).radius, r), `One: ${text}" must give r ${r}, got ${(await one()).radius}`);
        }
        // Degrees: a comma works; a fraction is not read in an angle field, so nothing changes and the field says why.
        await windowSelectAll();
        await filterTo('text');
        await typeInto(field('Rotation °'), '22,5');
        const texts = async () => ofType('text');
        assert((await texts()).every((t) => near(t.rotation, (22.5 * Math.PI) / 180)), 'Several texts: Rotation 22,5°');
        const depth = await undoDepth();
        await typeInto(field('Rotation °'), '22 1/2');
        const rot = (await texts()).map((t) => Math.round((t.rotation * 180) / Math.PI * 1000) / 1000);
        const msg = (await notice.isVisible().catch(() => false)) ? ((await notice.textContent()) ?? '').trim() : '';
        assert(rot.every((d) => near(d, 22.5)) && (await undoDepth()) === depth, `Rotation 22 1/2 must change nothing in a degree field: ${rot.join(',')}°`);
        assert(/Rotation ° must be a number/.test(msg), `Rotation 22 1/2 must say why: "${msg}"`);
        await clearSelection();
        const t0 = (await texts())[0];
        await clickOn({ x: t0.position.x + 0.05, y: t0.position.y + 0.05 });
        const oneText = (await summary()).selectionIds.length === 1;
        if (oneText) {
          await typeInto(field('Rotation °'), '30,5');
          assert(near((await texts()).find((t) => t.id === t0.id).rotation, (30.5 * Math.PI) / 180), 'One text: Rotation 30,5°');
        }
        return `several + one: 1/2, 1 1/4, 22 1/2, comma; Rotation 22,5 ok, 22 1/2 refused ("${msg}"); one text 30,5: ${oneText ? 'ok' : 'not picked'}`;
      });

      // F5: 5,000 circles stay quick.
      await recordStep('F5: 5,000 circles: select all and change the diameter quickly', 'Ctrl+A > Diameter 6', 'Performance', async () => {
        const big = path.join(tmpDir, 'Grid5000.dxf');
        fs.writeFileSync(big, makeManyCirclesDxf(5000));
        await page.setInputFiles('[data-testid="file-open-input"]', big);
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCountsByType?.circle ?? 0) >= 5000, null, { timeout: 30000 });
        await submitCli(page, 'ZE');
        await waitRaf(page);
        await ensureProps();
        await clearSelection();
        const box = await page.locator('[data-testid="cad-overlay-canvas"]').boundingBox();
        await page.mouse.click(box.x + 6, box.y + 6);
        await clearSelection();
        const t0 = Date.now();
        await page.keyboard.press('Control+a');
        await field('Diameter').waitFor({ state: 'visible', timeout: 10000 });
        const selectMs = Date.now() - t0;
        await field('Diameter').click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('6');
        const t1 = Date.now();
        await page.keyboard.press('Enter');
        await notice.filter({ hasText: /5000/ }).waitFor({ state: 'visible', timeout: 15000 });
        await waitRaf(page);
        const editMs = Date.now() - t1;
        assert((await summary()).selectionIds.length === 5000, 'Ctrl+A must select the 5000 circles');
        assert((await ofType('circle')).every((e) => near(e.radius, 3)), 'All 5000 circles must get Ø6');
        assert(selectMs < 3000 && editMs < 3000, `Select all ${selectMs} ms, edit ${editMs} ms (budget 3000 ms each)`);
        return `select all ${selectMs} ms, Ø6 on 5000 in ${editMs} ms`;
      });

      ctx.assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
      if (failures.length) throw new Error(`${failures.length} case(s) failed:\n- ${failures.join('\n- ')}`);
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
