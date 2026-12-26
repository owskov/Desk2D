import fs from 'node:fs';
import path from 'node:path';
import { waitForDesk2dReady } from '../../harness/browser.mjs';

/**
 * Academy Mode (Preview): the short video for the command just started appears in a collapsible column docked
 * beside the canvas (never over the drawing). Mouse-first: Settings, Ribbon buttons and canvas clicks; the command
 * line only where typing IS the user path. Set ACADEMY_REVIEW_DIR to keep screenshots of each viewport.
 * User Test r1 regressions: B1 (panel covered the drawing and prompt), B2 (a click under the poster opened YouTube
 * instead of placing a point), B3 (Esc from the drawing never closed the panel), B4 (task films for CIRCLE/DIST).
 * F-061: the film opens in a separate window (tab as before when the browser blocks it), the open panel can be
 * made wider or narrower by mouse, keyboard and buttons, and it has three views: pop out by itself (standard),
 * always and manually. It never pops out under the pointer, never takes focus and never moves the drawing.
 */
const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com|youtu\.be)$/i;

export default {
  id: 'academy_mode',
  title: 'Academy Mode: command video panel (Preview, off by default, poster only, Esc, verb/noun-first)',
  commands: ['ACADEMY'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const shotDir = process.env.ACADEMY_REVIEW_DIR || '';

    // 1. Core stays unchanged while Preview features are off.
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
      try {
        await ctx.recordStep('Academy Mode', 'Core (Preview off)', 'No Academy UI', async () => {
          await ctx.startBlankViaRibbon(page);
          await clickRibbonTab(page, 'View');
          assert((await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Academy$/i }).count()) === 0,
            'Core View tab must not show the Academy button');
          await page.evaluate(() => window.localStorage.setItem('desk2d_academy_mode_v1', '1'));
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert((await page.locator('[data-testid="academy-panel"]').count()) === 0,
            'A saved Academy choice must not show a panel while Preview is off');
          await page.keyboard.press('Escape');
          await page.locator('[data-testid="ribbon-settings"]').click();
          await page.waitForSelector('[data-testid="settings-preview-features-toggle"]', { timeout: 4000 });
          assert((await page.locator('[data-testid="settings-academy-mode-toggle"]').count()) === 0,
            'Settings must not offer Academy Mode while Preview is off');
          await page.locator('.modal-header button[aria-label]').first().click();
          await page.evaluate(() => window.localStorage.removeItem('desk2d_academy_mode_v1'));
          return 'No button, no panel and no setting in Core';
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors (Core)');
      } finally {
        await context.close();
      }
    }

    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: true });
      const external = [];
      page.on('request', (req) => {
        try {
          const host = new URL(req.url()).hostname;
          if (YOUTUBE_HOSTS.test(host)) external.push(req.url());
        } catch {
          // data: / blob: URLs
        }
      });
      const panel = page.locator('[data-testid="academy-panel"]');
      const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const shot = async (name) => {
        if (!shotDir) return;
        fs.mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, `${viewport.width}-${name}.png`) });
      };
      const canvasBox = () => page.locator('canvas.cad-canvas-overlay').boundingBox();
      const academyBtn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Academy$/i }).first();
      // R2-S2: closing the column turns Academy Mode off, so the user opens it again with one click on View → Academy.
      const openFromRibbon = async (backTo = 'Home') => {
        await clickRibbonTab(page, 'View');
        assert((await panel.count()) === 0 && !(await academyBtn.getAttribute('class')).includes('active'),
          'Closed column: View → Academy must not look pressed');
        await academyBtn.click();
        await panel.waitFor({ state: 'visible', timeout: 4000 });
        assert((await academyBtn.getAttribute('class')).includes('active'), 'View → Academy must look pressed again');
        if (backTo) await clickRibbonTab(page, backTo);
      };
      const clickWorld = async (x, y) => {
        const p = await worldToPagePoint(page, x, y);
        await page.mouse.click(p.x, p.y);
        await waitRaf(page);
      };
      // F-061 R1-1: after a Ribbon click a waiting panel pops out only once the mouse is in the drawing, clear of the
      // place the open panel would take. The user moves there to draw: the left part of the canvas.
      const toDrawing = async () => {
        const c = await canvasBox();
        await page.mouse.move(c.x + c.width * 0.2, c.y + c.height * 0.5, { steps: 3 });
        await waitRaf(page);
      };
      try {
        await ctx.startBlankViaRibbon(page);
        await ctx.recordStep('Academy Mode', 'Settings > Preview > Academy Mode', `Off by default (${viewport.width})`, async () => {
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Line$/i);
          assert((await panel.count()) === 0, 'Academy Mode must be off by default');
          await page.keyboard.press('Escape');
          await page.locator('[data-testid="ribbon-settings"]').click();
          const toggle = page.locator('[data-testid="settings-academy-mode-toggle"]');
          await toggle.waitFor({ state: 'visible', timeout: 4000 });
          assert(!(await toggle.isChecked()), 'Academy Mode toggle must start unchecked');
          await toggle.check();
          await page.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          await clickRibbonTab(page, 'View');
          const btn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Academy$/i }).first();
          assert(await btn.isVisible(), 'View → Academy button must be visible with Preview on');
          assert((await btn.getAttribute('class')).includes('active'), 'Academy button must show as on');
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(/Start a command/.test(await page.getByTestId('academy-empty').innerText()), 'Empty panel must say what to do');
          // F-061: the three views sit inside the panel, with "pop out by itself" chosen as the standard.
          assert((await panel.getAttribute('data-academy-view')) === 'dynamic', 'Pop out by itself must be the standard view');
          assert((await page.getByTestId('academy-view-dynamic').getAttribute('aria-pressed')) === 'true', 'Standard view must look chosen');
          for (const v of ['always', 'manual']) {
            assert((await page.getByTestId(`academy-view-${v}`).getAttribute('aria-pressed')) === 'false', `${v} must not look chosen`);
          }
          return 'Turned on in Settings; View → Academy shows it is on; the docked panel invites a command; three views, standard chosen';
        });

        // User Test R2-S2 (integration beta.37): ✕ closed the column but left Academy Mode on, so View → Academy still
        // looked pressed and the next click turned the mode off instead of opening the column. ✕, Esc and the button
        // now share one state: closing turns Academy Mode off, and one click on the button opens the column again.
        await ctx.recordStep('Academy Mode', 'Panel ✕ > View > Academy', `Close with ✕, open again (${viewport.width})`, async () => {
          const btn = academyBtn;
          const pressed = async () => (await btn.getAttribute('class')).includes('active');
          await clickRibbonTab(page, 'View');
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(), 'Academy button must look pressed while the column is open');
          await page.getByTestId('academy-close').click();
          await waitRaf(page);
          assert((await panel.count()) === 0, '✕ must close the column');
          assert(!(await pressed()), 'After ✕ the Academy button must no longer look pressed');
          assert((await page.evaluate(() => window.localStorage.getItem('desk2d_academy_mode_v1'))) === '0',
            '✕ must save Academy Mode as off, like the button');
          await btn.click();
          await waitRaf(page);
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert(await pressed(), 'One click after ✕ must open the column and show the button pressed');
          // F-061 R1-2: Esc in the drawing with nothing to cancel only folds the column; Academy Mode stays on.
          await page.locator('[data-testid="cli-input"]').focus();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.getAttribute('class')).includes('is-collapsed') && (await pressed()),
            'A stray Esc must fold the column, not turn Academy Mode off');
          assert((await page.evaluate(() => window.localStorage.getItem('desk2d_academy_mode_v1'))) === '1', 'Esc must keep Academy Mode on');
          await page.getByTestId('academy-expand').click();
          await waitRaf(page);
          assert(!(await panel.getAttribute('class')).includes('is-collapsed'), 'The strip opens the column again');
          await shot('reopened');
          await clickRibbonTab(page, 'Home');
          return '✕ closes the column and releases View → Academy; one click opens it again; a stray Esc only folds it';
        });

        await ctx.recordStep('Academy Mode', 'Ribbon > Home > Line', `Verb-first LINE film (${viewport.width})`, async () => {
          await clickRibbonTab(page, 'Home');
          const before = (await getActiveDoc(page)).entities.length;
          await clickRibbonTool(page, /^Line$/i);
          await toDrawing();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          assert((await panel.getAttribute('data-academy-cmd')) === 'LINE', 'Panel must belong to LINE');
          assert((await panel.getAttribute('data-academy-slug')) === 'cmd-line', 'LINE must show the LINE film');
          assert(/LINE/.test(await page.getByTestId('academy-film-title').innerText()), 'Title must name LINE');
          await page.waitForFunction(() => {
            const img = document.querySelector('[data-testid="academy-play"] img');
            return img && img.complete && img.naturalWidth > 0;
          }, null, { timeout: 6000 });
          const img = await page.locator('[data-testid="academy-play"] img').evaluate((el) => ({
            src: el.src, w: el.naturalWidth, h: el.naturalHeight,
          }));
          assert(new URL(img.src).origin === new URL(page.url()).origin, `Poster must be self-hosted: ${img.src}`);
          assert(img.w >= 320 && img.h >= 180, 'Poster must be a real image');
          assert((await page.locator('iframe').count()) === 0, 'No embedded player before a click');
          await context.setOffline(true);
          try {
            await page.getByTestId('academy-offline').waitFor();
            assert(await page.getByTestId('academy-exercise').isVisible(), 'The LINE exercise must remain available offline');
            assert(!(await page.getByTestId('academy-play').count()), 'No unusable Play button offline');
          } finally {
            await context.setOffline(false);
          }
          await page.getByTestId('academy-play').waitFor();
          // The command keeps the focus and works normally.
          assert((await state()).activeCommand?.name === 'LINE', 'LINE must be running');
          const focusInPanel = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="academy-panel"]')));
          assert(!focusInPanel, 'The panel must not take focus');
          const box = await panel.boundingBox();
          const canvas = await canvasBox();
          // B1: a docked column beside the canvas, never on top of the drawing or its prompt.
          assert(box && canvas && box.width <= 260 && box.x >= canvas.x + canvas.width - 1,
            `Panel must sit beside the canvas, not over it (panel x ${box?.x}, canvas right ${canvas && canvas.x + canvas.width})`);
          const chip = await page.locator('.canvas-command-banner').first().boundingBox({ timeout: 1500 }).catch(() => null);
          assert(!chip || chip.x + chip.width <= box.x + 1, 'The floating prompt must not run under the panel');
          // B2: the top-right corner of the canvas is drawing area: a click there places a point and opens nothing.
          await page.evaluate(() => {
            window.__academyOpened = [];
            window.open = (url) => { window.__academyOpened.push(String(url)); return null; };
          });
          await clickWorld(0, 0);
          await page.getByTestId('academy-close').click();
          await openFromRibbon();
          assert((await panel.getAttribute('data-academy-slug')) === 'cmd-line', 'Reopening must restore the guide');
          assert((await state()).activeCommand?.name === 'LINE', 'Reopening must preserve the first point');
          await clickWorld(100, 0);
          await page.mouse.click(canvas.x + canvas.width - 40, canvas.y + 60);
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          const ents = (await getActiveDoc(page)).entities;
          const corner = ents.at(-1);
          assert(ents.length === before + 2 && corner.type === 'line' && Math.abs(corner.p1.x - ents.at(-2).p2.x) < 1e-6 && corner.p2.y > 50,
            `LINE must draw by mouse, including a segment to the top-right corner of the canvas: ${JSON.stringify(ents.slice(before).map((e) => [e.type, e.p1, e.p2]))}`);
          assert((await page.evaluate(() => window.__academyOpened.length)) === 0, 'A canvas click must never open a video');
          assert(await panel.isVisible(), 'The first Esc cancels the command, not the panel');
          await shot('line');
          // B3: with nothing left to cancel, the next Esc gets the panel out of the way. F-061 R1-2: it folds to the
          // strip and Academy Mode stays on.
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.getAttribute('class')).includes('is-collapsed'), 'A second Esc with nothing to cancel must fold the panel');
          const wider = await canvasBox();
          assert(wider.width > canvas.width + 100, 'Folding the panel must give its width back to the canvas');
          // Close it for the next step with View → Academy.
          await clickRibbonTab(page, 'View');
          await academyBtn.click();
          await waitRaf(page);
          assert((await panel.count()) === 0, 'View → Academy turns it off');
          return 'LINE film with self-hosted poster beside the canvas; corner click draws; Esc cancels, the next Esc folds';
        });

        // User Test r2 F1: opening, folding or closing the column re-centred the canvas, so the drawing jumped
        // half the column width (about 116 px at 1280) sideways. Every point must stay where it is on screen.
        await ctx.recordStep('Academy Mode', 'Ribbon > Line, fold, unfold, Esc', `Drawing stays put (${viewport.width})`, async () => {
          assert((await panel.count()) === 0, 'Start with the column closed');
          await clickRibbonTab(page, 'View');
          // Two drawn endpoints plus two empty points in the left part of the canvas (still visible with the column).
          const free = await page.evaluate(() => {
            const r = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
            const at = (fx, fy) => window.__DESK2D_TEST__.screenToWorld(r.width * fx, r.height * fy, 0);
            return [at(0.2, 0.3), at(0.2, 0.7)].map((p) => [Math.round(p.x / 10) * 10, Math.round(p.y / 10) * 10]);
          });
          const probes = [[0, 0], [100, 0], ...free];
          const measure = async () => {
            const out = [];
            for (const [x, y] of probes) out.push(await worldToPagePoint(page, x, y));
            return out;
          };
          const base = await measure();
          const drift = async (label) => {
            const now = await measure();
            const worst = Math.max(...now.map((p, i) => Math.max(Math.abs(p.x - base[i].x), Math.abs(p.y - base[i].y))));
            assert(worst <= 1, `${label}: the drawing moved ${worst.toFixed(1)} px on screen ` +
              `(${probes.map(([x, y], i) => `(${x},${y}) ${base[i].x.toFixed(0)},${base[i].y.toFixed(0)} → ${now[i].x.toFixed(0)},${now[i].y.toFixed(0)}`).join('; ')})`);
            return worst;
          };
          // The mouse rests over the end of the line, then the column opens from View → Academy.
          await page.mouse.move(base[1].x, base[1].y);
          const before = (await getActiveDoc(page)).entities.length;
          await academyBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await waitRaf(page);
          const opened = await drift('Opening the column');
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          await drift('Starting LINE with the column open');
          // Clicking where two points were before the column opened must draw exactly there.
          await page.mouse.click(base[2].x, base[2].y);
          await waitRaf(page);
          await page.mouse.click(base[3].x, base[3].y);
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          const ents = (await getActiveDoc(page)).entities;
          const drawn = ents.at(-1);
          const tol = 2 / (await getActiveDoc(page)).camera.zoom;
          const [[ax, ay], [bx, by]] = free;
          assert(ents.length === before + 1 && drawn.type === 'line' &&
            Math.abs(drawn.p1.x - ax) <= tol && Math.abs(drawn.p1.y - ay) <= tol &&
            Math.abs(drawn.p2.x - bx) <= tol && Math.abs(drawn.p2.y - by) <= tol,
            `Clicks at the old screen positions must hit (${ax},${ay})-(${bx},${by}): ${JSON.stringify(drawn && [drawn.p1, drawn.p2])}`);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === before, 'Undo removes the test line');
          assert(await panel.isVisible(), 'The first Esc cancels LINE, not the column');
          await page.getByTestId('academy-collapse').click();
          await waitRaf(page);
          const folded = await drift('Folding the column');
          await page.getByTestId('academy-expand').click();
          await waitRaf(page);
          const unfolded = await drift('Unfolding the column');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.getAttribute('class')).includes('is-collapsed'), 'Esc with nothing to cancel folds the column');
          const escFold = await drift('Folding the column with Esc');
          await page.getByTestId('academy-expand').click();
          await waitRaf(page);
          await page.getByTestId('academy-close').click();
          await waitRaf(page);
          assert((await panel.count()) === 0, '✕ closes the column');
          const closed = await drift('Closing the column');
          await clickRibbonTab(page, 'Home');
          return `Max drift open ${opened.toFixed(1)} / fold ${folded.toFixed(1)} / unfold ${unfolded.toFixed(1)} / Esc fold ${escFold.toFixed(1)} / close ${closed.toFixed(1)} px; clicks land on the same world points`;
        });

        await ctx.recordStep('Academy Mode', 'Select line > Ribbon > Move', `Noun-first MOVE (${viewport.width})`, async () => {
          await openFromRibbon();
          const depth = (await state()).undoDepth;
          await clickWorld(50, 0);
          const picked = (await state()).selectionIds;
          assert(picked.length === 1, 'Line must be selected by click');
          const byId = async () => (await getActiveDoc(page)).entities.find((e) => e.id === picked[0]);
          await clickRibbonTool(page, /^Move$/i);
          await waitRaf(page);
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          const s = await state();
          assert(s.activeCommand?.name === 'MOVE' && s.selectionIds.length === 1, 'MOVE must run on the selection');
          assert((await panel.getAttribute('data-academy-cmd')) === 'MOVE', 'Panel must switch to MOVE');
          assert((await panel.getAttribute('data-academy-slug')) === 'cmd-move', 'MOVE must show the MOVE film');
          await clickWorld(0, 0);
          await clickWorld(0, 40);
          await waitRaf(page);
          const line = await byId();
          assert(Math.abs(line.p1.y - 40) < 1e-6 && Math.abs(line.p2.y - 40) < 1e-6, 'Line must move 40 up');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          const back = await byId();
          assert(Math.abs(back.p1.y) < 1e-6 && (await state()).undoDepth === depth, 'One Undo restores the line');
          return 'Selection kept, MOVE film shown, move + undo';
        });

        await ctx.recordStep('Academy Mode', 'Command line', `Typed command and no-film command (${viewport.width})`, async () => {
          // MOVE is done and nothing is selected, so no Esc here: with nothing to cancel it would fold the column.
          const idle = await state();
          assert(!idle.activeCommand && idle.selectionIds.length === 0 && (await panel.isVisible()), 'Start idle with the column open');
          await ctx.submitCli(page, 'O');
          await waitRaf(page);
          assert((await panel.getAttribute('data-academy-cmd')) === 'OFFSET', 'Typed O must show OFFSET');
          assert((await panel.getAttribute('data-academy-slug')) === 'cmd-offset', 'OFFSET must show the OFFSET film');
          await page.keyboard.press('Escape');
          await ctx.submitCli(page, 'ID');
          await waitRaf(page);
          assert((await panel.getAttribute('data-academy-cmd')) === 'ID' && (await panel.getAttribute('data-academy-slug')) === '',
            'A command without a guide keeps the strip with no film');
          // F-061 "pop out by itself": a command without a film folds the panel to the slim strip.
          assert((await panel.getAttribute('class')).includes('is-collapsed'), 'ID has no film: the panel must fold to the strip');
          assert((await page.getByTestId('academy-tab-film').count()) === 0, 'The strip must not promise a film for ID');
          assert((await page.getByTestId('academy-play').count()) === 0, 'No play button without a film');
          assert((await state()).activeCommand?.name === 'ID', 'Folding must not cancel ID');
          await page.keyboard.press('Escape');
          return 'Alias O → OFFSET film; ID → folds to the strip';
        });

        await ctx.recordStep('Academy Mode', 'Panel › and tab', `Fold and unfold (${viewport.width})`, async () => {
          await clickRibbonTool(page, /^Line$/i);
          await toDrawing();
          await panel.waitFor({ state: 'visible', timeout: 4000 });
          await page.getByTestId('academy-collapse').click();
          await waitRaf(page);
          assert((await panel.getAttribute('class')).includes('is-collapsed'), 'Panel must fold');
          const small = await panel.boundingBox();
          assert(small && small.width <= 40, 'Folded panel must be a slim strip');
          await page.keyboard.press('Escape');
          await clickRibbonTool(page, /^Arc$/i);
          await waitRaf(page);
          assert((await panel.getAttribute('class')).includes('is-collapsed'), 'Panel must stay folded for the next command');
          assert((await panel.getAttribute('data-academy-cmd')) === 'ARC', 'Folded tab must follow the command');
          await shot('folded');
          await page.getByTestId('academy-expand').click();
          await waitRaf(page);
          assert(!(await panel.getAttribute('class')).includes('is-collapsed'), 'Tab must unfold the panel');
          assert((await state()).activeCommand?.name === 'ARC', 'Unfolding must not cancel ARC');
          // B4: ARC has no guide of its own, so no task film stands in for it.
          assert((await panel.getAttribute('data-academy-slug')) === '', 'ARC must not show a task film');
          await page.keyboard.press('Escape');
          return 'Folds to a slim strip, stays folded, unfolds by click; ARC shows the empty state';
        });

        // F-061 helpers: points of the drawing in the left part of the canvas, which stays visible next to the panel.
        const isFolded = async () => (await panel.getAttribute('class')).includes('is-collapsed');
        const drawingProbe = async () => {
          const free = await page.evaluate(() => {
            const r = document.querySelector('[data-testid="cad-viewport"]').getBoundingClientRect();
            const at = (fx, fy) => window.__DESK2D_TEST__.screenToWorld(r.width * fx, r.height * fy, 0);
            return [at(0.15, 0.3), at(0.25, 0.7), at(0.4, 0.5)];
          });
          const measure = async () => {
            const out = [];
            for (const p of free) out.push(await worldToPagePoint(page, p.x, p.y));
            return out;
          };
          const base = await measure();
          return {
            async check(label) {
              const now = await measure();
              const worst = Math.max(...now.map((p, i) => Math.max(Math.abs(p.x - base[i].x), Math.abs(p.y - base[i].y))));
              assert(worst <= 1, `${label}: the drawing moved ${worst.toFixed(1)} px on screen`);
              return worst;
            },
          };
        };
        const focusOutsidePanel = () => page.evaluate(() => !document.activeElement?.closest('[data-testid="academy-panel"]'));
        const typeWithoutMouse = async (text) => {
          // The user types with the mouse resting where it is: focus by keyboard, never by a click.
          await page.locator('[data-testid="cli-input"]').focus();
          await page.keyboard.type(text);
          await page.keyboard.press('Enter');
          await waitRaf(page);
        };

        await ctx.recordStep('Academy Mode', 'Ribbon > Line, command line > ID', `Pops out for a film, folds for none (${viewport.width})`, async () => {
          await clickRibbonTab(page, 'Home');
          assert((await panel.getAttribute('data-academy-view')) === 'dynamic', 'Standard view');
          await ctx.submitCli(page, 'ID');
          await waitRaf(page);
          assert(await isFolded(), 'Start folded');
          await page.keyboard.press('Escape');
          const probe = await drawingProbe();
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          // R1-1: the mouse is still on the Ribbon, from where it may go anywhere in the drawing: the panel waits.
          assert(await isFolded(), 'With the mouse on the Ribbon the panel must wait as a strip');
          await toDrawing();
          assert(!(await isFolded()), 'LINE has a film: the panel must pop out once the mouse is in the drawing');
          assert((await panel.getAttribute('data-academy-slug')) === 'cmd-line', 'The popped-out panel shows the LINE film');
          assert((await state()).activeCommand?.name === 'LINE', 'Popping out must not interrupt LINE');
          assert(await focusOutsidePanel(), 'Popping out must not take focus');
          const out = await probe.check('Popping out');
          await page.keyboard.press('Escape');
          await ctx.submitCli(page, 'ID');
          await waitRaf(page);
          assert(await isFolded(), 'ID has no film: the panel must fold back');
          const back = await probe.check('Folding back');
          await page.keyboard.press('Escape');
          await clickRibbonTool(page, /^Move$/i);
          await toDrawing();
          assert(!(await isFolded()) && (await panel.getAttribute('data-academy-slug')) === 'cmd-move', 'MOVE pops out with its film');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          return `LINE pops out, ID folds, MOVE pops out; drawing drift ${out.toFixed(1)} / ${back.toFixed(1)} px`;
        });

        await ctx.recordStep('Academy Mode', 'Mouse at the right edge, type L', `Never pops out under the pointer (${viewport.width})`, async () => {
          await ctx.submitCli(page, 'ID');
          await waitRaf(page);
          await page.keyboard.press('Escape');
          assert(await isFolded(), 'Start folded');
          const strip = await panel.boundingBox();
          const canvas = await canvasBox();
          // The mouse rests on the drawing next to its right edge, where the open panel (or a docked panel it
          // would push left) would appear, ready to click a point there.
          assert(canvas.x + canvas.width <= strip.x + 1, 'The drawing ends left of the strip');
          const rest = { x: canvas.x + canvas.width - 40, y: canvas.y + canvas.height * 0.5 };
          await page.mouse.move(rest.x, rest.y);
          await typeWithoutMouse('L');
          assert((await state()).activeCommand?.name === 'LINE', 'LINE must start');
          assert(await isFolded(), 'The panel must wait as a strip while the pointer is where it would open');
          assert((await page.getByTestId('academy-tab-film').count()) === 1, 'The strip shows that a film is ready');
          // A click there draws, it never hits the panel.
          const before = (await getActiveDoc(page)).entities.length;
          await page.mouse.click(rest.x, rest.y);
          await waitRaf(page);
          assert(await isFolded(), 'Still a strip after the first point');
          // Moving away to the left lets the panel pop out, away from the pointer.
          await page.mouse.move(canvas.x + canvas.width * 0.2, rest.y, { steps: 4 });
          await waitRaf(page);
          assert(!(await isFolded()), 'The panel must pop out once the pointer has moved away');
          const box = await panel.boundingBox();
          assert(box.x > canvas.x + canvas.width * 0.2 + 24, 'The panel must not open under the pointer');
          await page.mouse.click(canvas.x + canvas.width * 0.2, rest.y);
          await waitRaf(page);
          await page.keyboard.press('Escape');
          await waitRaf(page);
          const ents = (await getActiveDoc(page)).entities;
          assert(ents.length === before + 1 && ents.at(-1).type === 'line', `One line from the right edge to the left: ${ents.length - before}`);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.length === before, 'Undo removes the test line');
          return 'Waited as a strip under the pointer, drew there, popped out when the pointer moved away';
        });

        await ctx.recordStep('Academy Mode', 'Panel > Always / Manually', `Three views, remembered (${viewport.width})`, async () => {
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert(!(await isFolded()), 'Open panel');
          await page.getByTestId('academy-view-always').click();
          await waitRaf(page);
          assert((await panel.getAttribute('data-academy-view')) === 'always', 'Always chosen');
          assert(await focusOutsidePanel(), 'Choosing a view must keep the keyboard in the drawing');
          assert((await state()).activeCommand?.name === 'LINE', 'Choosing a view must not cancel LINE');
          assert((await page.getByTestId('academy-collapse').count()) === 0, 'Always: no fold button');
          assert((await page.evaluate(() => localStorage.getItem('desk2d_academy_view_v1'))) === 'always', 'Always is saved');
          await page.keyboard.press('Escape');
          await ctx.submitCli(page, 'ID');
          await waitRaf(page);
          assert(!(await isFolded()), 'Always: a command without a film keeps the panel open');
          assert(/No short guide video for ID/.test(await page.getByTestId('academy-empty').innerText()), 'Neutral empty state for ID');
          await page.keyboard.press('Escape');

          await page.getByTestId('academy-view-manual').click();
          await waitRaf(page);
          assert((await panel.getAttribute('data-academy-view')) === 'manual' && !(await isFolded()), 'Manually chosen, still open');
          await page.getByTestId('academy-collapse').click();
          await waitRaf(page);
          assert(await isFolded(), 'Manually: fold');
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert(await isFolded(), 'Manually: a command with a film keeps the strip');
          assert((await page.getByTestId('academy-tab-film').count()) === 1, 'The strip shows that a film is ready');
          await page.keyboard.press('Escape');

          // Remembered in a new window of the app.
          const second = await context.newPage();
          await second.goto(page.url(), { waitUntil: 'load' });
          await waitForDesk2dReady(second, { requireTestHooks: true });
          const p2 = second.locator('[data-testid="academy-panel"]');
          await p2.waitFor({ state: 'visible', timeout: 6000 });
          assert((await p2.getAttribute('data-academy-view')) === 'manual', 'The view is remembered');
          assert((await p2.getAttribute('class')).includes('is-collapsed'), 'Manually: still folded after a restart');
          await second.close();

          await page.getByTestId('academy-expand').click();
          await waitRaf(page);
          assert(!(await isFolded()), 'Click the strip to open it');
          await page.getByTestId('academy-view-dynamic').click();
          await waitRaf(page);
          assert((await panel.getAttribute('data-academy-view')) === 'dynamic', 'Back to pop out by itself');
          return 'Always stays open, Manually stays a strip until clicked; both remembered; back to the standard';
        });

        await ctx.recordStep('Academy Mode', 'Panel edge drag, ← →, − +', `Width by mouse and keyboard (${viewport.width})`, async () => {
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert(!(await isFolded()), 'Open panel');
          const probe = await drawingProbe();
          const maxW = Math.max(200, Math.min(560, Math.floor(viewport.width * 0.4)));
          const width = async () => Math.round((await panel.boundingBox()).width);
          const saved = () => page.evaluate(() => localStorage.getItem('desk2d_academy_panel_width_v1'));
          const start = await width();
          const grip = await page.getByTestId('academy-resize').boundingBox();
          const gy = grip.y + grip.height * 0.4;
          await page.mouse.move(grip.x + 3, gy);
          await page.mouse.down();
          await page.mouse.move(grip.x + 3 - 60, gy, { steps: 5 });
          await page.mouse.move(grip.x + 3 - 100, gy, { steps: 5 });
          await page.mouse.up();
          await waitRaf(page);
          const dragged = await width();
          assert(Math.abs(dragged - (start + 100)) <= 2, `Dragging the edge 100 px left must widen the panel by 100 px (${start} → ${dragged})`);
          const d1 = await probe.check('Dragging the width');
          assert((await saved()) === String(dragged), `The width is remembered (${await saved()})`);
          assert((await state()).activeCommand?.name === 'LINE', 'Resizing must not cancel LINE');
          assert(await focusOutsidePanel(), 'Dragging must not take focus');
          // Limits: never wider than 40 % of the window (at most 560 px), never narrower than 200 px.
          const g2 = await page.getByTestId('academy-resize').boundingBox();
          await page.mouse.move(g2.x + 3, gy);
          await page.mouse.down();
          await page.mouse.move(g2.x - 900, gy, { steps: 8 });
          await page.mouse.up();
          await waitRaf(page);
          assert((await width()) === maxW, `Upper limit ${maxW} (got ${await width()})`);
          const handle = page.getByTestId('academy-resize');
          await handle.focus();
          await page.keyboard.press('Home');
          await waitRaf(page);
          assert((await width()) === 200, `Home: lower limit 200 (got ${await width()})`);
          await page.keyboard.press('ArrowLeft');
          await waitRaf(page);
          assert((await width()) === 216, `←: 16 px wider (got ${await width()})`);
          await page.keyboard.press('Shift+ArrowLeft');
          await waitRaf(page);
          assert((await width()) === 280, `Shift+←: 64 px wider (got ${await width()})`);
          await page.keyboard.press('ArrowRight');
          await waitRaf(page);
          assert((await width()) === 264, `→: 16 px narrower (got ${await width()})`);
          assert((await handle.getAttribute('aria-valuenow')) === '264', 'The grip tells its value');
          assert((await state()).activeCommand?.name === 'LINE', 'Arrow keys on the grip must not reach LINE');
          const d2 = await probe.check('Width by keyboard');
          await page.getByTestId('academy-wider').click();
          await waitRaf(page);
          assert((await width()) === 328, `+: 64 px wider (got ${await width()})`);
          await page.getByTestId('academy-narrower').click();
          await waitRaf(page);
          assert((await width()) === 264 && (await saved()) === '264', `−: back to 264 and saved (got ${await width()})`);
          const d3 = await probe.check('Width by buttons');
          // Remembered in a new window of the app.
          const second = await context.newPage();
          await second.goto(page.url(), { waitUntil: 'load' });
          await waitForDesk2dReady(second, { requireTestHooks: true });
          await second.getByTestId('academy-expand').click();
          const w2 = Math.round((await second.locator('[data-testid="academy-panel"]').boundingBox()).width);
          await second.close();
          assert(w2 === 264, `The width is remembered after a restart (got ${w2})`);
          await page.locator('[data-testid="cli-input"]').focus();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await shot('width');
          return `Drag ${start} → ${dragged} px, limits 200-${maxW}, keys and buttons; drift ${Math.max(d1, d2, d3).toFixed(1)} px; remembered`;
        });

        await ctx.recordStep('Academy Mode', 'Poster click', `Click to play, no embed (${viewport.width})`, async () => {
          await clickRibbonTool(page, /^Line$/i);
          await page.getByTestId('academy-play').waitFor({ state: 'visible', timeout: 4000 });
          // F-061: a separate, sized browser window. The stand-in records the call and returns a window object, as a
          // browser does when it opens one (window.open with noopener would always return null).
          await page.evaluate(() => {
            window.__academyOpened = [];
            window.open = (url, target, features) => {
              const win = { opener: window };
              window.__academyOpened.push({ url: String(url), target: String(target), features: String(features ?? ''), win });
              return win;
            };
          });
          // R1-3: the keyboard stays with the command after a mouse click on Play.
          await page.locator('[data-testid="cli-input"]').focus();
          await page.getByTestId('academy-play').click();
          await page.waitForFunction(() => window.__academyOpened.length === 1, null, { timeout: 3000 });
          const afterPlay = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          assert(afterPlay === 'cli-input', `Play must leave the keyboard on the command line (got ${afterPlay})`);
          const opened = await page.evaluate(() => {
            const o = window.__academyOpened[0];
            return { url: o.url, target: o.target, features: o.features, openerCut: o.win.opener === null };
          });
          const filmUrl = `https://desk2d.com/v/${await panel.getAttribute('data-academy-slug')}`;
          assert(opened.url === filmUrl && opened.target === '_blank', `Opened ${JSON.stringify(opened)}`);
          assert(/popup=yes/.test(opened.features) && /width=960/.test(opened.features) && /height=600/.test(opened.features),
            `A separate, sized window: ${opened.features}`);
          assert(!/noopener/.test(opened.features) && opened.openerCut, 'The new window must lose its link back to the app at once');
          assert(/Opened in your browser/.test(await page.getByTestId('academy-status').innerText()), 'Status must confirm');
          assert((await page.getByTestId('academy-fallback').count()) === 0, 'No fallback note when the window opened');
          assert((await page.locator('iframe').count()) === 0, 'Play must not embed YouTube');
          assert((await state()).activeCommand?.name === 'LINE', 'Play must not cancel LINE');
          // The browser blocks the window: the film goes to a new tab exactly as before, and the address is shown.
          await page.evaluate(() => {
            window.__academyOpened = [];
            window.open = (url, target, features) => {
              window.__academyOpened.push({ url: String(url), target: String(target), features: String(features ?? '') });
              return null;
            };
          });
          await page.getByTestId('academy-play').click();
          await page.waitForFunction(() => window.__academyOpened.length === 2, null, { timeout: 3000 });
          const fallback = await page.evaluate(() => window.__academyOpened[1]);
          assert(fallback.url === filmUrl && fallback.features === 'noopener,noreferrer', `Fallback tab: ${JSON.stringify(fallback)}`);
          const note = await page.getByTestId('academy-fallback').innerText();
          assert(note.includes(filmUrl.replace('https://', '')), `The fallback note gives the address: ${note}`);
          // R1-5: one message, not "Opened" next to "did not open", and the address is a link.
          assert(!/Opened in your browser/.test(await page.getByTestId('academy-status').innerText()), 'No "Opened" next to the fallback note');
          assert((await page.getByTestId('academy-fallback-link').getAttribute('href')) === filmUrl, 'The address in the note is a link');
          assert((await state()).activeCommand?.name === 'LINE', 'Play must not cancel LINE');
          return 'Play opens desk2d.com/v/<slug> in a separate 960×600 window; blocked → new tab as before, with the address';
        });

        await ctx.recordStep('Academy Mode', 'Keyboard Esc in panel', `Close with Esc (${viewport.width})`, async () => {
          await page.getByTestId('academy-collapse').focus();
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert((await panel.count()) === 0, 'Esc inside the panel must close it');
          const focus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          assert(focus === 'cli-input', `Focus must return to the command line (got ${focus})`);
          assert((await state()).activeCommand?.name === 'LINE', 'Esc in the panel must not cancel LINE');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert((await panel.count()) === 0, 'After closing, the next command must not bring the column back by itself');
          await page.keyboard.press('Escape');
          await openFromRibbon();
          return 'Esc closes and turns Academy off, focus returns, LINE keeps running; View → Academy opens it again';
        });

        await ctx.recordStep('Academy Mode', 'Ribbon > View > Academy', `Turn off (${viewport.width})`, async () => {
          await clickRibbonTab(page, 'View');
          await clickRibbonTool(page, /^Academy$/i);
          await waitRaf(page);
          assert((await panel.count()) === 0, 'Turning off must hide the panel');
          await clickRibbonTab(page, 'Home');
          await clickRibbonTool(page, /^Line$/i);
          await waitRaf(page);
          assert((await panel.count()) === 0, 'No panel once Academy Mode is off');
          assert((await state()).activeCommand?.name === 'LINE', 'LINE still starts normally');
          await page.keyboard.press('Escape');
          const saved = await page.evaluate(() => window.localStorage.getItem('desk2d_academy_mode_v1'));
          assert(saved === '0', 'Choice must be saved');
          return 'View → Academy turns it off and saves the choice';
        });

        assert(external.length === 0, `YouTube must not be contacted: ${external.join(', ')}`);
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors (${viewport.width}): ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      } finally {
        await context.close();
      }
    }
    return { ok: true };
  },
};
