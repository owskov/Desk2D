// Suite 08 · 8.G[array_from_script] — array-fra-script-01. K1: a .scr with "-ARRAY L  R 2 6 1280 456" stopped with
// »Unknown command "R"« and drew 1 of 12 mounting holes. In the real app, as a user does it: the script draws all 12
// at the right centers and one Ctrl+Z takes the run back; the command line asks the -ARRAY prompts one by one (also
// in a turned UCS) and one Ctrl+Z removes the array; LISP does the same; ARRAY and the Ribbon button still open the
// Array panel; a script with -INSERT of a block the drawing lacks stops at that line and says why instead of running
// its answers as commands (script-svar-01: -INSERT takes its answers in a script now).
// The drawings are drawn here (synthetic).

const HOLES = (first, ucs) => {
  const c = Math.cos(ucs?.rotation ?? 0), s = Math.sin(ucs?.rotation ?? 0), o = ucs?.origin ?? { x: 0, y: 0 };
  const out = [];
  for (let r = 0; r < 2; r++) for (let k = 0; k < 6; k++) {
    const x = first.x + k * 456, y = first.y + r * 1280;
    out.push({ x: o.x + x * c - y * s, y: o.y + x * s + y * c });
  }
  return out;
};
const key = (p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`;
const sameSet = (a, b) => a.length === b.length && a.map(key).sort().join(' ') === b.map(key).sort().join(' ');

export default {
  id: 'array_from_script',
  title: '-ARRAY from a script, the command line (also in a turned UCS) and LISP: 12 holes at the right centers, one Ctrl+Z; ARRAY keeps the panel; -INSERT in a script stops with a reason',
  commands: ['ARRAY', 'CIRCLE', 'ZOOM'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, clickRibbonTab, clickRibbonTool, getActiveDoc } = ctx;
    const failures = [];
    const recordStep = (...args) => ctx.recordStep(...args).catch(async (err) => {
      failures.push(`${args[0]}: ${String(err?.message || err).split('\n')[0]}`);
      await page.keyboard.press('Escape').catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
    });
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const holes = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'circle' && e.radius === 5);
    const cli = async (...inputs) => { for (const t of inputs) { await submitCli(page, t); await waitRaf(page); } };
    const esc = async () => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await waitRaf(page); };
    const out = async () => (await page.locator('[data-testid="script-output"]').textContent().catch(() => '')) ?? '';
    const waitOut = (re) => page.waitForFunction(([src, flags]) => new RegExp(src, flags).test(document.querySelector('[data-testid="script-output"]')?.textContent ?? ''), [re.source, re.flags], { timeout: 15000 });
    const waitCount = (n) => page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n, n, { timeout: 8000 })
      .catch(async () => {
        const st = await summary();
        throw new Error(`Expected ${n} objects, found ${st.entityCount} (command: ${JSON.stringify(st.activeCommand ?? null)}). Output: ${(await out()).slice(-400)}`);
      });
    const undo = async () => { await page.keyboard.press('Control+z'); await waitRaf(page); };
    const openDrawing = async (name, ucs) => {
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      project.document.entities = [];
      if (ucs) project.document.ucs = ucs;
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(project)) });
      await page.waitForFunction(({ tabs, name }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(name.replace(/\.f2d$/, ''));
      }, { tabs, name }, { timeout: 15000 });
      await waitRaf(page);
    };
    const console_ = async (lang) => {
      if (!(await page.locator('[data-testid="script-console"]').isVisible().catch(() => false))) {
        await clickRibbonTab(page, 'Tools');
        await clickRibbonTool(page, /^Run Script$/);
        await page.waitForSelector('[data-testid="script-console"]', { timeout: 4000 });
      }
      await page.locator(`[data-testid="script-lang-${lang}"]`).click();
      await waitRaf(page);
      return page.locator('[data-testid="script-editor"]');
    };
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await ctx.startBlankViaRibbon(page);

      await recordStep('K1 .scr with -ARRAY draws all 12 holes', 'Tools > Run Script, Run', 'Mouse + script', async () => {
        const editor = await console_('scr');
        await editor.fill('CIRCLE 100,100 5\n-ARRAY L  R 2 6 1280 456\nZOOM E\n');
        await page.locator('[data-testid="script-run"]').click();
        await waitOut(/Script finished/);
        const hs = await holes();
        assert(sameSet(hs.map((h) => h.center), HOLES({ x: 100, y: 100 })), `Wrong holes (${hs.length}): ${hs.map((h) => key(h.center)).join(' ')}. Output: ${await out()}`);
        assert(!/Unknown command/.test(await out()), `No unknown command may remain: ${await out()}`);
        assert(new Set(hs.map((h) => h.arrayMeta?.arrayId)).size === 1, 'The 12 holes must be one associative array');
        await undo();
        await waitCount(0);
        return '12 holes at the facit centers, one array; one Ctrl+Z takes the run back';
      });

      await recordStep('Sliced .scr (>40 ms) started with Run Script still undoes on direct Ctrl+Z', 'Tools > Run Script (sliced), Ctrl+Z', 'Mouse + script', async () => {
        const editor = await console_('scr');
        // Force the sliced runner (> 40 ms) via a quick LISP delay before the array so this path is always verified,
        // even on an idle machine: focus must return to Run Script (not the editor textarea) so Ctrl+Z undoes the drawing.
        await editor.fill('(repeat 12000 (setq _k 1))\nCIRCLE 100,100 5\n-ARRAY L  R 2 6 1280 456\n');
        await page.locator('[data-testid="script-run"]').click();
        await waitOut(/Script finished:.*12 new objects/);
        assert((await summary()).entityCount === 12, 'Sliced script must draw all 12 holes');
        await undo();
        await waitCount(0);
        return 'sliced .scr returned focus to Run Script; direct Ctrl+Z undid all 12 objects';
      });

      await recordStep('-INSERT in a script stops at its line and says why', 'Script Console, Run', 'Script', async () => {
        const editor = await console_('scr');
        await editor.fill('CIRCLE 0,0 5\n-INSERT FOO 0,0 1 1 0\nCIRCLE 50,0 5\n');
        await page.locator('[data-testid="script-run"]').click();
        await waitOut(/Line 2: Invalid input "FOO" for -INSERT: Block "FOO" is not in this drawing\./);
        assert((await summary()).entityCount === 1, 'Only the circle before -INSERT may be drawn');
        assert(!/Unknown command "FOO"/.test(await out()), `The answers must not run as commands: ${await out()}`);
        // After an error the console puts the cursor on the error line, so Ctrl+Z would undo editor text: U on the command line.
        await cli('U');
        await waitCount(0);
        return 'Line 2 names -INSERT and the missing block; FOO never ran as a command; U takes the circle back';
      });

      await recordStep('LISP (command "-ARRAY" (entlast) "" "R" 2 6 1280 456)', 'Script Console > LISP, Run', 'LISP', async () => {
        const editor = await console_('lisp');
        await editor.fill('(command "CIRCLE" "100,100" 5)\n(command "-ARRAY" (entlast) "" "R" 2 6 1280 456)\n');
        await page.locator('[data-testid="script-run"]').click();
        await waitCount(12);
        const hs = await holes();
        assert(sameSet(hs.map((h) => h.center), HOLES({ x: 100, y: 100 })), `Wrong LISP holes: ${hs.map((h) => key(h.center)).join(' ')}`);
        await undo();
        await waitCount(0);
        await page.keyboard.press('Escape');
        return '12 holes from LISP; one Ctrl+Z';
      });

      for (const [label, ucs] of [['WCS', undefined], ['UCS turned 30°', { origin: { x: 1000, y: 500 }, rotation: Math.PI / 6 }]]) {
        await recordStep(`Command line -ARRAY prompts one by one (${label})`, 'Command line: CIRCLE, -ARRAY, L, Enter, R, 2, 6, 1280, 456', 'Keyboard', async () => {
          if (ucs) await openDrawing('array-ucs.f2d', ucs);
          await esc();
          await cli('CIRCLE', '100,100', '5');
          await cli('-ARRAY');
          let s = await summary();
          assert(s.activeCommand?.name === '-ARRAY' && /Select objects/.test(s.activeCommand.prompt), `-ARRAY must ask for objects first: ${JSON.stringify(s.activeCommand)}`);
          await cli('L', '');
          s = await summary();
          assert(/Enter array type \[Rectangular\/POlar\/PAth\] <Rectangular>/.test(s.activeCommand?.prompt ?? ''), `Type prompt: ${s.activeCommand?.prompt}`);
          assert((await page.locator('[data-tool-panel="array"]').count()) === 0, '-ARRAY must not open the Array panel');
          await cli('R', '2', '6', '1280');
          s = await summary();
          assert(/distance between columns <50>/.test(s.activeCommand?.prompt ?? ''), `Column prompt: ${s.activeCommand?.prompt}`);
          await cli('456');
          await waitCount(12);
          const hs = await holes();
          assert(sameSet(hs.map((h) => h.center), HOLES({ x: 100, y: 100 }, ucs)), `Wrong holes in ${label}: ${hs.map((h) => key(h.center)).join(' ')}`);
          assert(((await summary()).selectionIds?.length ?? 0) === 0, 'Nothing may stay selected after the array');
          await undo();
          await waitCount(1);
          return `12 holes at the facit centers in ${label}; one Ctrl+Z leaves the first hole`;
        });
      }

      await recordStep('ARRAY and the Ribbon button still open the Array panel', 'Command line ARRAY; Ribbon Home > Array', 'Keyboard + mouse', async () => {
        await esc();
        await cli('ARRAY', 'L', '');
        await page.waitForSelector('[data-tool-panel="array"]', { timeout: 4000 });
        await esc();
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="array"]'), null, { timeout: 3000 }).catch(() => {});
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Array$/);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'ARRAY', null, { timeout: 3000 });
        await esc();
        return 'typed ARRAY and the Ribbon keep the panel';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(" | ")}`);
      assert(failures.length === 0, `array_from_script: ${failures.length} step(s) failed:\n${failures.join('\n')}`);
    } finally {
      await context.close();
    }
  },
};
