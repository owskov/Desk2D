// Suite 08 · 8.G[explode_one_level] — explode-et-niveau-01: EXPLODE opens a block one level at a time.
// Mouse-first L3 on a synthetic DXF: block Y (a rectangle and block I turned 45°) inserted at (100,100), scale 2,
// turned 30° on layer A. Noun-first: click Y on the canvas, Home › Explode: Y's rectangle becomes loose lines and I
// stays one block at the combined place (scale 2, 75°), and the history says so. One Ctrl+Z (in the test page) brings
// Y back. Verb-first: Explode with nothing selected asks for objects; clicking I opens it into loose objects.

/** Block I: a 10-unit line and a circle. Block Y: a 20×10 rectangle and I at (5,3) turned 45°. */
function nestedDxf() {
  return Buffer.from([
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2,
    0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'LAYER', 2, 'A', 70, 0, 62, 1, 6, 'CONTINUOUS',
    0, 'ENDTAB', 0, 'ENDSEC',
    0, 'SECTION', 2, 'BLOCKS',
    0, 'BLOCK', 8, '0', 2, 'I', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'I',
    0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 10, 21, 0, 31, 0,
    0, 'CIRCLE', 8, '0', 10, 5, 20, 2, 30, 0, 40, 1,
    0, 'ENDBLK', 8, '0',
    0, 'BLOCK', 8, '0', 2, 'Y', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'Y',
    0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 20, 21, 0, 31, 0,
    0, 'LINE', 8, '0', 10, 20, 20, 0, 30, 0, 11, 20, 21, 10, 31, 0,
    0, 'LINE', 8, '0', 10, 20, 20, 10, 30, 0, 11, 0, 21, 10, 31, 0,
    0, 'LINE', 8, '0', 10, 0, 20, 10, 30, 0, 11, 0, 21, 0, 31, 0,
    0, 'INSERT', 8, '0', 2, 'I', 10, 5, 20, 3, 30, 0, 41, 1, 42, 1, 50, 45,
    0, 'ENDBLK', 8, '0',
    0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    0, 'INSERT', 8, 'A', 2, 'Y', 10, 100, 20, 100, 30, 0, 41, 2, 42, 2, 50, 30,
    0, 'ENDSEC',
    0, 'EOF',
  ].join('\n') + '\n', 'utf8');
}

const DEG = Math.PI / 180;
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
/** A point of Y's block space in the drawing (scale 2, 30° about (100,100)). */
const yToWorld = (x, y) => ({
  x: 100 + 2 * (x * Math.cos(30 * DEG) - y * Math.sin(30 * DEG)),
  y: 100 + 2 * (x * Math.sin(30 * DEG) + y * Math.cos(30 * DEG)),
});

export default {
  id: 'explode_one_level',
  title: 'EXPLODE opens a nested block one level: the inner block stays a block in place; one Ctrl+Z undoes; verb-first pick',
  commands: ['EXPLODE'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, recordStep, submitCli } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const clickAt = async ({ x, y }) => {
        const pos = await worldToPagePoint(page, x, y);
        await page.mouse.move(pos.x, pos.y);
        await waitRaf(page);
        await page.mouse.down();
        await page.mouse.up();
        await waitRaf(page);
      };
      const historyText = async () => {
        const expanded = page.getByTestId('cli-history-expanded');
        if (!(await expanded.isVisible().catch(() => false))) await page.getByTestId('cli-history-toggle').click().catch(() => {});
        const text = await expanded.innerText().catch(() => '');
        if (await expanded.isVisible().catch(() => false)) await page.getByTestId('cli-history-toggle').click().catch(() => {});
        return text;
      };
      const inserts = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');

      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name: 'nested blocks.dxf', mimeType: 'application/octet-stream', buffer: nestedDxf() });
      await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().activeTabName ?? '').includes('nested blocks'), null, { timeout: 15000 });
      for (const input of ['ZOOM', 'W', '60,90', '150,160']) await submitCli(page, input);
      await waitRaf(page);
      // Midpoint of Y's bottom edge (10,0): on the block's own rectangle, away from block I.
      const yEdge = yToWorld(10, 0);

      await recordStep('Explode one level', 'Click block Y on the canvas > Home > Explode', 'Noun-first (mouse)', async () => {
        const [before] = await inserts();
        assert(before?.blockName === 'Y', `Opened drawing must hold block Y, got ${JSON.stringify((await inserts()).map((e) => e.blockName))}`);
        await key('Escape');
        await clickAt(yEdge);
        const sel = (await state()).selectionIds;
        assert(sel.length === 1 && sel[0] === before.id, `Clicking Y must select it, got ${JSON.stringify(sel)}`);
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Explode$/i);
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        const ins = doc.entities.filter((e) => e.type === 'insert');
        assert(ins.length === 1 && ins[0].blockName === 'I', `Block I must stay one block, got ${JSON.stringify(ins.map((e) => e.blockName))}`);
        const i = ins[0];
        const p = yToWorld(5, 3);
        assert(near(i.position.x, p.x) && near(i.position.y, p.y), `I must sit at ${p.x.toFixed(4)},${p.y.toFixed(4)}, got ${i.position.x},${i.position.y}`);
        assert(near(i.scaleX, 2) && near(i.scaleY, 2) && near(i.rotation, 75 * DEG), `I must have scale 2 and 75°, got ${i.scaleX},${i.scaleY},${(i.rotation / DEG).toFixed(4)}°`);
        assert(i.layer === 'A', `I (on layer 0 inside Y) must take Y's layer A, got ${i.layer}`);
        const lines = doc.entities.filter((e) => e.type === 'line');
        assert(lines.length === 4 && lines.every((l) => l.layer === 'A'), `Y's rectangle must become 4 loose lines on A, got ${lines.length}`);
        const text = await historyText();
        assert(/EXPLODE: Exploded 1 object\(s\) into 5 entities\./.test(text), 'History must count the objects');
        assert(/EXPLODE: 1 nested block stays a block\. Run EXPLODE on it to break it up further\./.test(text), 'History must say the nested block stays a block');
        return 'Y → 4 loose lines on A + block I at the combined place (scale 2, 75°); history says 1 nested block stays a block';
      });

      await recordStep('Explode one level', 'Ctrl+Z in the drawing', 'One undo step', async () => {
        await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.length === 1 && doc.entities[0].type === 'insert' && doc.entities[0].blockName === 'Y',
          `One Ctrl+Z must bring back block Y alone, got ${JSON.stringify(doc.entities.map((e) => e.type + ':' + (e.blockName ?? '')))}`);
        await page.getByTestId('cli-input').press('Control+y');
        await waitRaf(page);
        assert((await inserts()).map((e) => e.blockName).join() === 'I', 'Redo must explode Y again');
        return 'One Ctrl+Z restores Y; Ctrl+Y explodes it again';
      });

      await recordStep('Explode feedback', 'Pick a loose line > Home > Explode > Esc, then Explode > line', 'Both selection orders', async () => {
        const warning = page.locator('[data-outcome-cmd="EXPLODE"]');
        const before = (await getActiveDoc(page)).entities;
        for (const pickFirst of [true, false]) {
          await key('Escape');
          if (pickFirst) await clickAt(yEdge);
          await clickRibbonTool(page, /^Explode$/i);
          if (!pickFirst) await clickAt(yEdge);
          await waitRaf(page);
          assert(await warning.isVisible() && /simple objects.*block or polyline/i.test(await warning.innerText()),
            'A loose line needs a visible reason and next step');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'Refusal must leave the drawing intact');
          await key('Escape');
          assert(!await warning.isVisible(), 'Esc must clear the EXPLODE notice');
        }
        return 'Both selection orders explain the line, preserve geometry and clear on Esc';
      });

      await recordStep('Explode one level', 'Home > Explode (nothing selected) > click block I', 'Verb-first (mouse)', async () => {
        await key('Escape');
        await key('Escape');
        await clickRibbonTool(page, /^Explode$/i);
        await waitRaf(page);
        const prompt = await page.getByTestId('cli-input').getAttribute('placeholder').catch(() => '');
        const s = await state();
        assert(s.activeCommand?.name === 'EXPLODE' && /explode/i.test(s.activeCommand.prompt ?? ''), `Explode with nothing selected must ask for objects, got ${JSON.stringify(s.activeCommand)} / ${prompt}`);
        // A point on I's 10-unit line: I-local (5,0) = Y-local (5,3) + 5·(cos45°, sin45°).
        const onI = yToWorld(5 + 5 * Math.cos(45 * DEG), 3 + 5 * Math.sin(45 * DEG));
        await clickAt(onI);
        // A click at the prompt picks the object; when the command still waits for more objects, Enter finishes.
        if ((await state()).activeCommand?.name === 'EXPLODE') await submitCli(page, '');
        await waitRaf(page);
        const doc = await getActiveDoc(page);
        assert(doc.entities.every((e) => e.type !== 'insert'), `I must be opened into loose objects, got ${JSON.stringify(doc.entities.map((e) => e.type))}`);
        const circle = doc.entities.find((e) => e.type === 'circle');
        // I's circle centre (5,2) turned 45° and moved to (5,3) in Y, then into the drawing.
        const c = yToWorld(5 + 5 * Math.cos(45 * DEG) - 2 * Math.sin(45 * DEG), 3 + 5 * Math.sin(45 * DEG) + 2 * Math.cos(45 * DEG));
        assert(circle && near(circle.radius, 2) && near(circle.center.x, c.x, 1e-6) && near(circle.center.y, c.y, 1e-6),
          `I's circle must sit where it was drawn (${c.x.toFixed(4)},${c.y.toFixed(4)} r2), got ${JSON.stringify(circle && { ...circle.center, r: circle.radius })}`);
        return 'Verb-first prompt, click on I, Enter: loose line and circle in the same place';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3))}`);
    } finally {
      await context.close();
    }
  },
};
