// bank-f-052-01: in PLINE, typing L while line mode is already on (or A in arc mode) used to do nothing and say
// nothing. It must keep the points, say that the mode is already on and name the key that does something.
// The user starts Polyline from the Ribbon, clicks the points on the canvas and types the options.
const TEXT = {
  en: {
    next: 'PLINE: Line mode is already on. Click the next point.',
    close: 'PLINE: Line mode is already on. Type C to close.',
    arc: 'PLINE: Arc mode is already on. Type L for lines or C to close.',
  },
  da: {
    next: 'PLINE: Linjetilstand er allerede valgt. Klik på næste punkt.',
    close: 'PLINE: Linjetilstand er allerede valgt. Skriv C for at lukke.',
    arc: 'PLINE: Buetilstand er allerede valgt. Skriv L for linjer eller C for at lukke.',
  },
  de: {
    next: 'PLINE: Der Linienmodus ist bereits aktiv. Klicken Sie auf den nächsten Punkt.',
    close: 'PLINE: Der Linienmodus ist bereits aktiv. Geben Sie C ein, um zu schließen.',
    arc: 'PLINE: Der Bogenmodus ist bereits aktiv. Geben Sie L für Linien oder C zum Schließen ein.',
  },
};

export default {
  id: 'pline_mode_message',
  title: 'PLINE: typing the mode that is already on keeps the points and says which key to type',
  commands: ['PLINE'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, getActiveDoc } = ctx;

    for (const lang of ['en', 'da', 'de']) {
      const t = TEXT[lang];
      await recordStep(`PLINE L in line mode (${lang})`, 'Ribbon > Pline, clicks on the canvas, L / A / C typed',
        'Message names C; nothing is lost; C closes', async () => {
          const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
          try {
            const setup = page.locator('.quick-setup');
            if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
              if (lang !== 'en') await setup.getByTestId('settings-language-select').selectOption(lang);
              await setup.locator('.btn-secondary').click();
              await setup.waitFor({ state: 'detached', timeout: 4000 });
            }
            await page.getByTestId('ribbon-new').click();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0, null, { timeout: 8000 });
            await waitRaf(page);
            const before = (await getActiveDoc(page)).entities.length;
            await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PLINE"]').first().click();
            await waitRaf(page);
            const vp = await page.getByTestId('cad-viewport').boundingBox();
            const at = (dx, dy) => ({ x: vp.x + vp.width / 2 + dx, y: vp.y + vp.height / 2 + dy });
            const click = async (dx, dy) => {
              const p = at(dx, dy);
              await page.mouse.move(p.x, p.y);
              await page.mouse.click(p.x, p.y);
              await waitRaf(page);
            };
            const lines = () => page.getByTestId('cli-history').locator('.cli-log-line').allTextContents()
              .then((all) => all.map((l) => l.trim()));
            // Each typed option must add the message once, in the user's language.
            const expectLine = async (text, what) => {
              const shownBefore = (await lines()).filter((l) => l === text).length;
              return async () => {
                await page.waitForFunction(([want, n]) => [...document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')]
                  .filter((el) => el.textContent.trim() === want).length > n, [text, shownBefore], { timeout: 4000 }).catch(() => {});
                const all = await lines();
                assert(all.filter((l) => l === text).length === shownBefore + 1,
                  `${what} in ${lang}: expected the line "${text}", history ends ${JSON.stringify(all.slice(-4))}`);
              };
            };
            const typed = async (value, text, what) => {
              const check = await expectLine(text, what);
              await submitCli(page, value);
              await check();
            };
            await click(-120, 60);
            await click(80, 60);
            await typed('L', t.next, 'L with two points');
            await click(80, -60);
            await typed('L', t.close, 'L with three points');
            // Arc mode: A switches (silently), A again says so, L switches back.
            await submitCli(page, 'A');
            await typed('A', t.arc, 'A in arc mode');
            await submitCli(page, 'L');
            await submitCli(page, 'C');
            await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n + 1, before, { timeout: 8000 });
            const doc = await getActiveDoc(page);
            const pl = doc.entities[doc.entities.length - 1];
            assert(pl.type === 'polyline' && pl.closed === true && pl.vertices.length === 3,
              `C must close the 3 clicked points, got ${pl.type} closed=${pl.closed} vertices=${pl.vertices?.length}`);
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected browser errors');
            return `"${t.next}" → "${t.close}" → "${t.arc}"; C closed 3 points`;
          } finally { await context.close(); }
        });
    }
  },
};
