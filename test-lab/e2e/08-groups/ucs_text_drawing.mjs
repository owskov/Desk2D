// Suite 08 · 8.G[ucs_text_drawing] — tekst-i-drejet-ucs-01 (K3 of finde-fejl-20261225-0220, K2 of -0133, K1/K2 of -0319).
// With the mouse from the Ribbon and the keyboard on the command line, in UCS Z 30 (typed, as users do):
//  - Rect: two clicked corners and the typed @100,60 give 100 × 60 turned 30° (was 56.603 × 101.962 along the world
//    axes); RECTANG D 100 60 is turned too.
//  - Text: a click, Enter (height), Enter (rotation), then "Hello world" typed key by key: the text is turned 30° and
//    keeps its space; words typed straight after the click are the text at once. One Ctrl+Z removes the text.
//  - PDMODE 3 sets the point style (Ctrl+Z goes back), UCS X explains that Desk2D draws in 2D, UCS P returns to World.
// The drawings are drawn here (synthetic).

const DEG = Math.PI / 180;
const R = 30 * DEG;
const w = (x, y) => ({ x: x * Math.cos(R) - y * Math.sin(R), y: x * Math.sin(R) + y * Math.cos(R) });
const len = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const ang = (a, b) => (((Math.atan2(b.y - a.y, b.x - a.x) / DEG) % 360) + 360) % 360;

export default {
  id: 'ucs_text_drawing',
  title: 'What is drawn in a rotated UCS follows the UCS (RECTANG, TEXT); TEXT asks height, then rotation; PDMODE and UCS options',
  commands: ['RECTANG', 'TEXT', 'UCS', 'PDMODE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, worldToPagePoint, getActiveDoc } = ctx;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      try {
        await page.goto(ctx.baseUrl + '/?notrack=1', { waitUntil: 'load' });
        await page.waitForFunction(() => Boolean(window.__DESK2D_TEST__?.getStateSummary), null, { timeout: 15000 });
        const setup = page.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const cli = page.locator('[data-testid="cli-input"], .cli-input').first();
        const typeOnCli = async (text) => {
          await cli.click();
          await page.keyboard.type(text, { delay: 15 });
          await key('Enter');
        };
        const click = async (p) => {
          const pt = await worldToPagePoint(page, p.x, p.y);
          await page.mouse.move(pt.x, pt.y);
          await waitRaf(page);
          await page.mouse.click(pt.x, pt.y);
          await waitRaf(page);
        };
        const ribbon = async (cmd) => {
          await key('Escape');
          await key('Escape');
          await page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`).first().click();
          await waitRaf(page);
          const s = await summary();
          assert(s.activeCommand?.name === cmd, `Ribbon ${cmd} must start ${cmd}, active: ${JSON.stringify(s.activeCommand)}`);
        };
        const entities = async () => (await getActiveDoc(page)).entities;
        const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, `${what}: expected ${b}, got ${a}`);
        const historyHas = async (text) => page.waitForFunction((want) => [...document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')]
          .some((el) => el.textContent.includes(want)), text, { timeout: 4000 }).then(() => true, () => false);
        const fresh = async () => {
          await ctx.startBlankViaRibbon(page);
          // Snap off, so a click lands where it is meant to, not on the grid
          await page.evaluate(() => window.__DESK2D_TEST__?.setSnapEnabled?.(false));
          for (const input of ['UCS', 'Z', '30']) await submitCli(page, input);
          for (const input of ['ZOOM', 'W', '-80,-20', '160,160']) await submitCli(page, input);
          await key('Escape');
          const doc = await getActiveDoc(page);
          near(doc.ucs.rotation / DEG, 30, 1e-9, 'UCS Z 30 (typed) turns the UCS');
        };

        await recordStep('Rect: two clicked corners in UCS 30 give 100 × 60 turned 30°', 'UCS Z 30 (typed) > Ribbon > Rect, 2 clicks (mouse)',
          `K1 #176, ${viewport.width}`, async () => {
            await fresh();
            await ribbon('RECTANG');
            await click(w(0, 0));
            await click(w(100, 60));
            const r = (await entities()).find((e) => e.type === 'polyline');
            assert(r, 'Rect must draw a polyline');
            const v = r.vertices;
            near(len(v[0], v[1]), 100, 0.6, 'Side along UCS X');
            near(len(v[1], v[2]), 60, 0.6, 'Side along UCS Y');
            near(ang(v[0], v[1]), 30, 0.5, 'Turn of the first side');
            return `${len(v[0], v[1]).toFixed(2)} × ${len(v[1], v[2]).toFixed(2)} at ${ang(v[0], v[1]).toFixed(2)}° (was 56.603 × 101.962 at 0°)`;
          });

        await recordStep('Rect: @100,60 and D 100 60 typed in UCS 30', 'Ribbon > Rect, click (mouse) > @100,60 / D 100 60 (keyboard)',
          `K1 both ways, ${viewport.width}`, async () => {
            await fresh();
            await ribbon('RECTANG');
            await click(w(0, 0));
            await typeOnCli('@100,60');
            await ribbon('RECTANG');
            await click(w(0, 80));
            for (const input of ['D', '100', '60']) await typeOnCli(input);
            const rects = (await entities()).filter((e) => e.type === 'polyline');
            assert(rects.length === 2, `Expected 2 rectangles, got ${rects.length}`);
            for (const [i, r] of rects.entries()) {
              const v = r.vertices;
              near(len(v[0], v[1]), 100, 1e-6, `Rect ${i + 1} side along UCS X`);
              near(len(v[1], v[2]), 60, 1e-6, `Rect ${i + 1} side along UCS Y`);
              near(ang(v[0], v[1]), 30, 1e-6, `Rect ${i + 1} turn`);
            }
            return '@100,60 and D 100 60: both 100 × 60 at 30°';
          });

        await recordStep('Text: click, Enter, Enter, "Hello world" typed key by key', 'Ribbon > Text, click (mouse) > Enter, Enter, typing (keyboard) > Ctrl+Z',
          `K3 and tekst-hoejde-foerst, ${viewport.width}`, async () => {
            await fresh();
            await ribbon('TEXT');
            await click(w(10, 10));
            let s = await summary();
            assert(/Specify height/.test(s.activeCommand?.prompt ?? ''), `After the point TEXT must ask the height, got ${s.activeCommand?.prompt}`);
            await cli.click();
            await key('Enter');
            s = await summary();
            assert(/rotation angle of text <0>/.test(s.activeCommand?.prompt ?? ''), `Then the rotation <0>, got ${s.activeCommand?.prompt}`);
            await key('Enter');
            const undoBefore = (await summary()).undoDepth;
            await typeOnCli('Hello world');
            const t = (await entities()).filter((e) => e.type === 'text').at(-1);
            assert(t?.text === 'Hello world', `The text must keep its space, got ${JSON.stringify(t?.text)}`);
            near(((t.rotation / DEG) % 360 + 360) % 360, 30, 1e-6, 'Text rotation in UCS 30');
            near(t.position.x, w(10, 10).x, 0.6, 'Text start x');
            assert((await summary()).undoDepth === undoBefore + 1, 'Placing the text must be one Undo step');
            await key('Escape');
            await key('Escape');
            await key('Control+z');
            assert(!(await entities()).some((e) => e.type === 'text'), 'One Ctrl+Z must remove the text');
            return 'Height and rotation asked, Enter kept both; "Hello world" at 30°; one Ctrl+Z removed it';
          });

        await recordStep('Text: words typed straight after the click are the text', 'Ribbon > Text, click (mouse) > "Quick note" (keyboard)',
          `No slower everyday use, ${viewport.width}`, async () => {
            await fresh();
            await ribbon('TEXT');
            await click(w(10, 40));
            await typeOnCli('Quick note');
            const t = (await entities()).filter((e) => e.type === 'text').at(-1);
            assert(t?.text === 'Quick note', `Words at the height question must be the text, got ${JSON.stringify(t?.text)}`);
            near(((t.rotation / DEG) % 360 + 360) % 360, 30, 1e-6, 'Text rotation in UCS 30');
            return '"Quick note" placed at once, turned 30°';
          });

        await recordStep('PDMODE 3, UCS X message, UCS P back to World', 'PDMODE 3 > Ctrl+Z > Ctrl+Y > UCS X > UCS P (keyboard)',
          `K2 of 0133, ${viewport.width}`, async () => {
            await fresh();
            const before = (await getActiveDoc(page)).settings.pdmode;
            for (const input of ['PDMODE', '3']) await typeOnCli(input);
            assert((await getActiveDoc(page)).settings.pdmode === 3, 'PDMODE 3 must set the point style');
            assert(await historyHas('PDMODE set to 3.'), 'The history must say PDMODE set to 3.');
            await key('Escape');
            await key('Control+z');
            assert((await getActiveDoc(page)).settings.pdmode === before, 'Ctrl+Z must restore the point style');
            await key('Control+y');
            assert((await getActiveDoc(page)).settings.pdmode === 3, 'Ctrl+Y must give PDMODE 3 back');
            for (const input of ['UCS', 'X']) await typeOnCli(input);
            assert(await historyHas('is not available, because Desk2D draws in 2D'), 'UCS X must explain that Desk2D draws in 2D');
            await typeOnCli('P');
            const doc = await getActiveDoc(page);
            assert(Math.abs(doc.ucs.rotation) < 1e-12 && doc.ucs.origin.x === 0 && doc.ucs.origin.y === 0, `UCS P must return to World, got ${JSON.stringify(doc.ucs)}`);
            return `PDMODE 3 (Ctrl+Z back to ${before}, Ctrl+Y 3 again); UCS X explained; UCS P → World`;
          });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
          `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
  },
};
