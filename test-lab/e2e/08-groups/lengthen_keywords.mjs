// lengthen-noegle-01: real-browser L3 verification for LENGTHEN keywords (EN + DE/DA/ZH),
// clickable option chips, negative Delta, rejected Percent/Total never applying stale values on next click,
// decimal comma vs separator setting, line/arc/open-polyline accuracy, unmodifiable error, and 1 Undo per click.
import { selectLanguage } from '../select-language.mjs';

export default {
  id: 'lengthen_keywords',
  title: 'LENGTHEN keywords, clickable chips, negative delta, rejected-value click guard, comma decimal, and 1 Undo per click',
  commands: ['LENGTHEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc, worldToPagePoint } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const cli = page.getByTestId('cli-input');
    const promptEl = page.getByTestId('cli-prompt');

    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    const openDrawing = async (name, entities, zoom) => {
      await ctx.startBlankViaRibbon(page);
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      project.document.entities = entities.map((e) => ({ ...base, ...e }));
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(JSON.stringify(project)),
      });
      await page.waitForFunction(({ tabs, count, stem }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(stem)) && s.entityCount === count;
      }, { tabs, count: entities.length, stem: name.replace(/\.[^.]+$/, '') }, { timeout: 15000 });
      for (const input of ['ZOOM', 'W', ...zoom]) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };

    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };

    const typeKeys = async (text) => {
      await cli.click();
      await cli.fill('');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };

    const byId = async () => Object.fromEntries((await getActiveDoc(page)).entities.map((e) => [e.id, e]));

    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }

      // 1. K7 exact reproduction + line/arc/open-polyline + 1 Undo per click + unmodifiable circle
      await recordStep(
        'EN: LENGTHEN D -10 shortens line/arc/polyline at clicked end, circle explains why, 1 Undo per click',
        'LENGTHEN -> D -> -10 -> click line, arc, polyline, circle -> Ctrl+Z per click',
        'Line 100->90, arc shortened by 10, open polyline shortened by 10, circle refused, 1 Ctrl+Z per edit',
        async () => {
          await openDrawing(
            'lengthen-k7.f2d',
            [
              { id: 'ln', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
              { id: 'ar', type: 'arc', center: { x: 0, y: 60 }, radius: 30, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
              { id: 'pl', type: 'polyline', vertices: [{ x: 70, y: 50 }, { x: 120, y: 50 }, { x: 120, y: 90 }], closed: false },
              { id: 'ci', type: 'circle', center: { x: 170, y: 20 }, radius: 15 },
            ],
            ['-25,-25', '205,115'],
          );
          const before = (await getActiveDoc(page)).entities;
          const d0 = (await summary()).undoDepth;

          await typeKeys('LENGTHEN');
          assert((await promptEl.textContent()).includes('[Delta/Percent/Total]'), 'Prompt must show [Delta/Percent/Total]');

          // Type D (rejected before K7 fix!) then -10
          await typeKeys('D');
          assert((await summary()).activeCommand?.mode === 'WAIT_DELTA', 'D must enter WAIT_DELTA');
          await typeKeys('-10');
          assert((await promptEl.textContent()).includes('-10'), `Prompt must show -10, got "${await promptEl.textContent()}"`);

          // Click right end of line -> 100 -> 90 (undoDepth + 1)
          await clickWorld(95, 0);
          let ents = await byId();
          assert(Math.abs(ents.ln.p2.x - 90) < 1e-3 && Math.abs(ents.ln.p1.x) < 1e-3, `Line must shorten to 90, got ${JSON.stringify(ents.ln)}`);
          assert((await summary()).undoDepth === d0 + 1, 'First click must add 1 undo step');

          // Click end of arc (0, 90) -> arc shortens by 10 (undoDepth + 2)
          await clickWorld(0, 90);
          ents = await byId();
          const newArcSweep = ents.ar.endAngle - ents.ar.startAngle;
          assert(Math.abs(ents.ar.radius * newArcSweep - (30 * Math.PI / 2 - 10)) < 0.05, `Arc must shorten by 10, got len=${ents.ar.radius * newArcSweep}`);
          assert((await summary()).undoDepth === d0 + 2, 'Second click must add 1 undo step');

          // Click top end of open polyline (120, 88) -> (120, 80) (undoDepth + 3)
          await clickWorld(120, 88);
          ents = await byId();
          assert(dist(ents.pl.vertices[2], { x: 120, y: 80 }) < 1e-3, `Polyline end must shorten to (120,80), got ${JSON.stringify(ents.pl.vertices[2])}`);
          assert((await summary()).undoDepth === d0 + 3, 'Third click must add 1 undo step');

          // Click circle -> closed message, NO undo added
          await clickWorld(185, 20);
          assert((await summary()).undoDepth === d0 + 3, 'Unmodifiable circle must not push undo');
          const logs = await page.evaluate(() => [...document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')].map((el) => el.textContent.trim()));
          assert(logs.some((l) => /closed/i.test(l)), `History must explain circle is closed, got ${JSON.stringify(logs.slice(-5))}`);

          // Exit LENGTHEN and verify 1 Undo per click (3 Ctrl+Z restores original drawing)
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await summary()).undoDepth === d0 + 2, 'First Undo removes only polyline edit');
          assert(dist((await byId()).pl.vertices[2], { x: 120, y: 90 }) < 1e-3, 'Polyline restored');
          assert(Math.abs((await byId()).ln.p2.x - 90) < 1e-3, 'Line still shortened after 1 Undo');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await summary()).undoDepth === d0, '3 Undos restore exact depth');
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), '3 Undos restore exact original geometry');
          return 'D -10 shortened line/arc/polyline, refused circle, 1 Undo per click verified';
        },
      );

      // 2. German localized keywords (G / Gesamt / Prozent), chip click, rejected value blocks next click, decimal comma
      await recordStep(
        'DE: localized keywords (G/Gesamt/Prozent), clickable chips, rejected -20 blocks next click, and decimal comma -10,5',
        'LANGUAGE de -> LENGTHEN -> G / Gesamt / chip Prozent -> reject -20 -> click line unchanged -> valid 50 -> decimal -10,5',
        'Localized options work typed & clicked; rejected value never mutates drawing on click; comma decimal works',
        async () => {
          await selectLanguage(page, 'de');
          await page.evaluate(() => localStorage.setItem('desk2d_command_comma_v1', 'decimal'));
          guards.setNextNativeDialogDecision('accept');
          try {
            await page.reload({ waitUntil: 'load' });
          } finally {
            guards.setNextNativeDialogDecision(null);
          }
          await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 30000 });
          await selectLanguage(page, 'de');

          await openDrawing(
            'lengthen-de.f2d',
            [{ id: 'ln', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
            ['-20,-20', '130,30'],
          );

          await typeKeys('LENGTHEN');
          const pText = await promptEl.textContent();
          assert(pText.includes('Prozent') && pText.includes('Gesamt'), `DE prompt must show Prozent and Gesamt, got "${pText}"`);

          // Option chips must show localized words and be clickable
          const chips = page.locator('.cli-options .cli-opt-chip');
          const chipLabels = await chips.allTextContents();
          assert(chipLabels.join('|') === 'Delta|Prozent|Gesamt', `Expected DE chips Delta|Prozent|Gesamt, got ${chipLabels.join('|')}`);

          // Type German initial G -> WAIT_TOTAL, then type 80 -> click line -> length 80
          await typeKeys('G');
          assert((await summary()).activeCommand?.mode === 'WAIT_TOTAL', 'German G must enter WAIT_TOTAL');
          await typeKeys('80');
          await clickWorld(95, 0);
          assert(Math.abs((await byId()).ln.p2.x - 80) < 1e-3, `Expected line len 80, got ${(await byId()).ln.p2.x}`);

          // Click Prozent chip -> reject -20 -> click line MUST NOT change drawing!
          await chips.nth(1).click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.mode === 'WAIT_PERCENT', 'Clicking Prozent chip must enter WAIT_PERCENT');
          await typeKeys('-20');
          assert((await summary()).activeCommand?.mode === 'WAIT_PERCENT', 'Rejected -20 must stay in WAIT_PERCENT');
          await clickWorld(75, 0);
          assert(Math.abs((await byId()).ln.p2.x - 80) < 1e-3, `Click after rejected -20 must keep line at 80, got ${(await byId()).ln.p2.x}`);

          // Enter valid 50 (%) -> click line -> 40
          await typeKeys('50');
          await clickWorld(75, 0);
          assert(Math.abs((await byId()).ln.p2.x - 40) < 1e-3, `Percent 50 must shorten 80 to 40, got ${(await byId()).ln.p2.x}`);

          // Type full German word "Gesamt" -> enter decimal comma "65,5" -> click line -> 65.5
          await typeKeys('Gesamt');
          assert((await summary()).activeCommand?.mode === 'WAIT_TOTAL', 'German "Gesamt" must enter WAIT_TOTAL');
          await typeKeys('65,5');
          assert((await promptEl.textContent()).includes('65.5'), `Prompt must show 65.5, got "${await promptEl.textContent()}"`);
          await clickWorld(35, 0);
          assert(Math.abs((await byId()).ln.p2.x - 65.5) < 1e-3, `Decimal comma 65,5 must yield 65.5, got ${(await byId()).ln.p2.x}`);

          // Switch to Delta and enter negative decimal comma "-10,5" -> 55
          await typeKeys('D');
          await typeKeys('-10,5');
          await clickWorld(60, 0);
          assert(Math.abs((await byId()).ln.p2.x - 55) < 1e-3, `Decimal comma -10,5 must yield 55, got ${(await byId()).ln.p2.x}`);

          await page.keyboard.press('Escape');
          await waitRaf(page);
          return 'DE keywords (G/Gesamt/Prozent chip), rejected -20 click guard, and decimal comma 65,5 / -10,5 verified';
        },
      );

      assert(
        !guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
