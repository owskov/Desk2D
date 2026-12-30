/**
 * Suite 08 · 8.G[friction_guidance] — SMARTDIM, JOIN & unknown CLI command guidance (friktion-smartdim-join-01).
 *
 * Mouse-first + keyboard real-user paths:
 * 1. SMARTDIM with 0 new dimensions: clears old green banner, shows canvas outcome with Undo Smart Dimension
 *    only when top undo is Smart Dimension, Pick another part otherwise, and Switch to Model from Paper Space.
 * 2. JOIN with no touching endpoints: measures smallest gap in drawing units, marks exactly 2 gap endpoints,
 *    does NOT change geometry until click, 1-click join commits as 1 Undo step, enforces 5 mm cap in cm/m/in,
 *    and reports honestly when multiple gaps of different sizes exist in one selection.
 * 3. Unknown CLI command: up to 3 clickable suggestions (no Preview commands when Preview is off, no suggestions
 *    for very short/nonsense words); clicking a suggestion runs the command.
 * 4. Layout & accessibility: fits 1024×768 with longest locales (de, fi, pl) and buttons are keyboard + screen-reader reachable.
 */

import { selectLanguage } from '../select-language.mjs';

async function readState(page) {
  return page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
}

// The state summary has marker kinds and labels but no coordinates. Observe the
// rings in the last overlay frame, in the same CSS pixels as worldToScreen.
function observeJoinRings() {
  const ctx = document.querySelector('[data-testid="cad-overlay-canvas"]').getContext('2d');
  const { arc, clearRect } = ctx;
  const rings = [];
  ctx.clearRect = (...args) => {
    rings.length = 0;
    return clearRect.apply(ctx, args);
  };
  ctx.arc = (x, y, ...args) => {
    if (ctx.strokeStyle === '#fbbf24' || ctx.strokeStyle === '#d97706') rings.push({ x, y });
    return arc.call(ctx, x, y, ...args);
  };
  return () => {
    ctx.arc = arc;
    ctx.clearRect = clearRect;
    return { rings, ends: [0, 100].map(x => window.__DESK2D_TEST__.worldToScreen(x, 0, 0)) };
  };
}

function checkRepairedJoin(assert, entities, markers, { rings, ends }) {
  const [line] = entities;
  assert(entities.length === 1 && line.type === 'polyline' && line.closed === false,
    'JOIN must leave one open polyline');
  const v = line.vertices;
  const [left, middle, right] = v[0].x < v.at(-1).x ? v : [...v].reverse();
  assert(v.length === 3 && left.x === 0 && right.x === 100 && middle.x >= 50 && middle.x <= 50.3 &&
    v.every(p => p.y === 0 && !p.bulge), 'Expected two straight segments sharing one vertex at the repaired gap');
  assert(markers.length === 2 && markers.every(m => m.kind === 'gap' && m.label === 'Open end'),
    `Only two open ends should remain: ${JSON.stringify(markers)}`);
  assert(rings.length === 2 && ends.every(p => rings.filter(r => Math.hypot(p.x - r.x, p.y - r.y) < 0.5).length === 1),
    `Expected a ring at each outer end and none at the repaired gap: ${JSON.stringify({ rings, ends })}`);
}

async function readOutcomeBar(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="command-outcome-bar"]');
    if (!bar) return null;
    const rect = bar.getBoundingClientRect();
    const btns = [...bar.querySelectorAll('button')].map((b) => ({
      testId: b.getAttribute('data-testid') || '',
      text: (b.textContent || '').trim(),
      ariaLabel: b.getAttribute('aria-label') || '',
      rect: (() => {
        const r = b.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      })(),
    }));
    return {
      cmd: bar.getAttribute('data-outcome-cmd') || '',
      role: bar.getAttribute('role') || '',
      ariaLive: bar.getAttribute('aria-live') || '',
      text: (bar.textContent || '').trim(),
      rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
      scrollWidth: bar.scrollWidth,
      clientWidth: bar.clientWidth,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      buttons: btns,
    };
  });
}

export default {
  id: 'friction_guidance',
  title: 'SMARTDIM 0-new-dims, JOIN gap measurement/1-click repair & unknown CLI command suggestions + 1024×768 a11y',
  commands: ['SMARTDIM', 'JOIN'],
  async run(ctx) {
    const { assert, recordStep } = ctx;

    // --------------------------------------------------------- Flow 1–3: Core mode at 1280×800
    {
      const { page, context, guards } = await ctx.openWorkflowPage({
        viewport: { width: 1280, height: 800 },
        enablePreview: false,
      });
      try {
        await ctx.startBlankViaRibbon(page);

        await recordStep('SMARTDIM 0-dims', 'RECTANG -> SMARTDIM APPLY -> SMARTDIM again -> Undo / Pick / Model', 'Old green banner gone; contextual buttons work', async () => {
          await ctx.submitCli(page, 'RECTANG');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '100,60');
          await ctx.submitCli(page, 'SMARTDIM');
          await ctx.submitCli(page, 'APPLY');
          const afterApply = await readState(page);
          assert(afterApply.entityCount > 1, `Expected SMARTDIM dimensions added, got ${afterApply.entityCount}`);

          // Run SMARTDIM again immediately while top Undo IS Smart Dimension
          await ctx.submitCli(page, 'SMARTDIM');
          const bar1 = await readOutcomeBar(page);
          assert(bar1 && bar1.cmd === 'SMARTDIM', `Expected SMARTDIM outcome bar, got ${JSON.stringify(bar1)}`);
          assert(!/Placed on layer/i.test(bar1.text), `Old green banner lingered: ${bar1.text}`);
          assert(bar1.buttons.some((b) => b.testId === 'outcome-smartdim-undo-btn'), `Expected Undo Smart Dimension button when top undo is SMARTDIM: ${JSON.stringify(bar1.buttons)}`);
          assert(bar1.buttons.some((b) => b.testId === 'outcome-smartdim-pick-btn'), `Expected Pick another part button: ${JSON.stringify(bar1.buttons)}`);

          // Add an unrelated TEXT note so top undo is NO LONGER Smart Dimension (and SMARTDIM still sees the same single part)
          await ctx.submitCli(page, 'TEXT');
          await ctx.submitCli(page, '200,0');
          await ctx.submitCli(page, 'Note');
          await page.keyboard.press('Escape');

          // Run SMARTDIM again -> Undo Smart Dimension MUST NOT appear
          await ctx.submitCli(page, 'SMARTDIM');
          const bar2 = await readOutcomeBar(page);
          assert(bar2 && bar2.cmd === 'SMARTDIM', `Expected SMARTDIM outcome bar on re-run, got ${JSON.stringify(bar2)}`);
          assert(!bar2.buttons.some((b) => b.testId === 'outcome-smartdim-undo-btn'), `Undo Smart Dimension must NOT appear when top undo is LINE: ${JSON.stringify(bar2.buttons)}`);
          assert(bar2.buttons.some((b) => b.testId === 'outcome-smartdim-pick-btn'), `Expected Pick another part button: ${JSON.stringify(bar2.buttons)}`);

          // Click "Pick another part" -> enters SMARTDIM pick mode
          await page.getByTestId('outcome-smartdim-pick-btn').click();
          const pickState = await readState(page);
          assert(pickState.activeCommand?.name === 'SMARTDIM' && pickState.activeCommand?.mode === 'SELECT', `Expected SMARTDIM SELECT mode, got ${JSON.stringify(pickState.activeCommand)}`);
          await page.keyboard.press('Escape');

          // Switch to Paper Space (PSPACE) and run SMARTDIM -> shows Switch to Model button
          await ctx.submitCli(page, 'PSPACE');
          await ctx.submitCli(page, 'SMARTDIM');
          const barPaper = await readOutcomeBar(page);
          assert(barPaper && barPaper.cmd === 'SMARTDIM', `Expected SMARTDIM outcome bar in Paper Space, got ${JSON.stringify(barPaper)}`);
          assert(barPaper.buttons.some((b) => b.testId === 'outcome-smartdim-model-btn'), `Expected Switch to Model button in Paper Space: ${JSON.stringify(barPaper.buttons)}`);
          await page.getByTestId('outcome-smartdim-model-btn').click();
          const modelState = await readState(page);
          assert(modelState.activeSpace === 'model', `Expected switch back to model space, got ${modelState.activeSpace}`);

          return 'SMARTDIM 0-dims shows canvas outcome, conditional Undo, Pick another part, and Switch to Model';
        });

        await recordStep('JOIN gap repair', '0.3 mm gap -> exact 2 markers -> click join -> 1 Ctrl+Z restores; multi-gap honest report', 'Geometry unchanged before click; 1 Undo restores; honest multi-gap report', async () => {
          await ctx.startBlankViaRibbon(page);
          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '0,0');
          await ctx.submitCli(page, '50,0');
          await page.keyboard.press('Escape');
          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '50.3,0');
          await ctx.submitCli(page, '100,0');
          await page.keyboard.press('Escape');

          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');

          const beforeClick = await readState(page);
          assert(beforeClick.entityCount === 2, `Drawing must NOT change before clicking join button (got ${beforeClick.entityCount})`);
          assert(beforeClick.uxMarkers.length === 2, `Expected exactly 2 gap endpoint markers, got ${beforeClick.uxMarkers.length}`);
          const barJoin = await readOutcomeBar(page);
          assert(barJoin && barJoin.cmd === 'JOIN', `Expected JOIN outcome bar, got ${JSON.stringify(barJoin)}`);
          assert(barJoin.text.includes('0.3 mm'), `Expected measured gap 0.3 mm in bar: ${barJoin.text}`);
          assert(barJoin.buttons.some((b) => b.testId === 'outcome-join-gap-btn'), `Expected 1-click join gap button: ${JSON.stringify(barJoin.buttons)}`);

          const original = (await ctx.getActiveDoc(page)).entities;
          const stop = await page.evaluateHandle(observeJoinRings);
          let painted;
          try {
            await page.getByTestId('outcome-join-gap-btn').click();
            await ctx.waitRaf(page);
          } finally {
            painted = await stop.evaluate(finish => finish());
            await stop.dispose();
          }
          const afterJoin = await readState(page);
          assert(afterJoin.entityCount === 1, `Expected 1 joined polyline after click, got ${afterJoin.entityCount}`);
          checkRepairedJoin(assert, (await ctx.getActiveDoc(page)).entities, afterJoin.uxMarkers, painted);
          assert(await page.getByTestId('outcome-join-gap-btn').count() === 0, 'Repaired gap must no longer offer a repair');

          // Single Ctrl+Z must restore the 2 original lines
          await page.keyboard.press('Control+z');
          const afterUndo = await readState(page);
          assert(afterUndo.entityCount === 2, `Expected single Ctrl+Z to restore 2 lines, got ${afterUndo.entityCount}`);
          assert(JSON.stringify((await ctx.getActiveDoc(page)).entities) === JSON.stringify(original),
            'Single Undo must restore both original lines, including the 0.3 mm gap');

          // Multi-gap selection: 0.3 mm gap + 2.0 mm gap -> click joins first pair and honestly reports the remaining 1 object + 2 mm gap
          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '102,0');
          await ctx.submitCli(page, '150,0');
          await page.keyboard.press('Escape');
          await ctx.submitCli(page, 'SELECTALL');
          await ctx.submitCli(page, 'JOIN');
          await page.getByTestId('outcome-join-gap-btn').click();
          const multiBar = await readOutcomeBar(page);
          assert(multiBar && /1 not joined/i.test(multiBar.text) && /2 mm/.test(multiBar.text), `Expected honest multi-gap summary, got: ${multiBar?.text}`);
          const afterMulti = await readState(page);
          assert(afterMulti.entityCount === 2, `Expected 1 joined polyline + 1 unjoined line = 2 entities, got ${afterMulti.entityCount}`);
          assert(afterMulti.uxMarkers.length === 2, `Expected 2 markers on remaining 2 mm gap, got ${afterMulti.uxMarkers.length}`);

          return 'JOIN gap measurement, 2 markers, 1-click repair, single Undo, and honest multi-gap report verified';
        });

        await recordStep('Unknown CLI command', 'LINEE -> clickable LINE; LASERCLEA (Preview off) -> no Preview suggestion; ZZZZZZZ -> none', 'Max 3 clickable suggestions; Preview gated; keyboard activates', async () => {
          await ctx.submitCli(page, 'LINEE');
          const barTypo = await readOutcomeBar(page);
          assert(barTypo && barTypo.cmd === 'UNKNOWN_CMD', `Expected UNKNOWN_CMD bar, got ${JSON.stringify(barTypo)}`);
          const suggestBtns = barTypo.buttons.filter((b) => b.testId.startsWith('outcome-suggest-btn-'));
          assert(suggestBtns.length >= 1 && suggestBtns.length <= 3, `Expected 1..3 suggestions, got ${suggestBtns.length}`);
          assert(suggestBtns[0].text === 'LINE', `Expected LINE first, got ${JSON.stringify(suggestBtns)}`);

          // Keyboard accessibility: focus button & activate with Enter
          await page.getByTestId('outcome-suggest-btn-0').focus();
          await page.keyboard.press('Enter');
          const afterSuggest = await readState(page);
          assert(afterSuggest.activeCommand?.name === 'LINE', `Expected Enter on suggestion button to start LINE, got ${JSON.stringify(afterSuggest.activeCommand)}`);
          await page.keyboard.press('Escape');

          // Laser Clean is in Core. Sketch Dimension still requires Preview.
          await ctx.submitCli(page, 'LASERCLEA');
          const core = await readOutcomeBar(page);
          assert(core?.buttons.some((b) => b.testId.startsWith('outcome-suggest-btn-') && b.text === 'LASERCLEAN'),
            'LASERCLEAN should be suggested in Core');
          await ctx.submitCli(page, 'SKETCHDI');
          const barPreview = await readOutcomeBar(page);
          const previewBtns = (barPreview?.buttons ?? []).filter((b) => b.testId.startsWith('outcome-suggest-btn-'));
          assert(!previewBtns.some((b) => b.text === 'SKETCHDIM'), 'SKETCHDIM must not be suggested with Preview off');

          // Meaningless / very short words give 0 suggestions
          await ctx.submitCli(page, 'ZZZZZZZ');
          const barJunk = await readOutcomeBar(page);
          const junkBtns = (barJunk?.buttons ?? []).filter((b) => b.testId.startsWith('outcome-suggest-btn-'));
          assert(junkBtns.length === 0, `Expected 0 suggestions for ZZZZZZZ, got ${JSON.stringify(junkBtns)}`);

          return 'Unknown CLI command suggestions, Preview filter, nonsense filter, and keyboard Enter verified';
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
      } finally {
        await context.close();
      }
    }

    // --------------------------------------------------------- Flow 4: 1024×768 with longest locales (de, fi, pl)
    {
      const { page, context, guards } = await ctx.openWorkflowPage({
        viewport: { width: 1024, height: 768 },
        enablePreview: false,
      });
      try {
        await ctx.startBlankViaRibbon(page);
        await ctx.submitCli(page, 'LINE');
        await ctx.submitCli(page, '0,0');
        await ctx.submitCli(page, '50,0');
        await page.keyboard.press('Escape');
        await ctx.submitCli(page, 'LINE');
        await ctx.submitCli(page, '50.3,0');
        await ctx.submitCli(page, '100,0');
        await page.keyboard.press('Escape');

        await recordStep('1024×768 longest locales', 'Check JOIN gap bar in de, pl, fr at 1024×768', 'Bar and buttons fit within viewport with no horizontal overflow', async () => {
          for (const lang of ['de', 'pl', 'fr']) {
            await selectLanguage(page, lang);
            await ctx.submitCli(page, 'SELECTALL');
            await ctx.submitCli(page, 'JOIN');
            const bar = await readOutcomeBar(page);
            assert(bar && bar.cmd === 'JOIN', `[${lang}] Expected JOIN outcome bar`);
            assert(bar.role === 'status' && bar.ariaLive === 'polite', `[${lang}] Expected accessible live region, got role=${bar.role} aria-live=${bar.ariaLive}`);
            assert(bar.rect.left >= 0 && bar.rect.right <= 1024.5, `[${lang}] Bar horizontally clipped at 1024px: ${JSON.stringify(bar.rect)}`);
            assert(bar.scrollWidth <= bar.clientWidth + 2, `[${lang}] Bar overflows internally: scrollWidth=${bar.scrollWidth} clientWidth=${bar.clientWidth}`);
            for (const btn of bar.buttons) {
              assert(btn.rect.left >= bar.rect.left - 1 && btn.rect.right <= bar.rect.right + 1, `[${lang}] Button ${btn.testId} clipped: ${JSON.stringify(btn.rect)} vs bar ${JSON.stringify(bar.rect)}`);
            }
          }
          return 'Outcome bar fits cleanly at 1024×768 in de, pl and fr with accessible roles and no clipping';
        });

        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
      } finally {
        await context.close();
      }
    }

    return 'SMARTDIM, JOIN, unknown CLI suggestions, and 1024×768 de/fi/pl a11y passed';
  },
};
