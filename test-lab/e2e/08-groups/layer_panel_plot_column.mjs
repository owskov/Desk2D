import assert from 'node:assert/strict';

// Headless browsers hide scrollbars. Reserve 15 px in the dock for a classic scrollbar
// and use a wider fallback font to reproduce clipped labels across platforms.
const WIDE_FONT = "Verdana, 'DejaVu Sans', sans-serif";
const WIDE_CSS = `:root { --font-sans: ${WIDE_FONT} !important; }
  .layer-card-meta select { font-family: ${WIDE_FONT} !important; }
  .cad-workspace { --right-dock-width: 275px !important; }`;

const layer = (name, patch = {}) => ({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...patch });
const LAYERS = [
  layer('0'),
  layer('DIMENSIONS', { lineweight: 0.18 }),
  layer('CENTER', { linetype: 'CENTER', lineweight: 0.18 }),
  layer('HIDDEN', { linetype: 'HIDDEN', lineweight: 0.18 }),
  layer('HATCH', { lineweight: 0.13 }),
  layer('TEXT'),
  layer('DEFPOINTS', { lineweight: 0.13, printable: false }),
];

/** Every layer row: is Plot (box and word) whole inside the visible part of the panel, and does the row fit? */
function measureRows(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-testid="layer-manager"]');
    const body = panel.querySelector('.dock-body');
    const br = body.getBoundingClientRect();
    const left = br.left + body.clientLeft;
    const right = left + body.clientWidth;
    const rows = [...panel.querySelectorAll('.layer-list > .layer-card')].map((card) => {
      const label = card.querySelector('.print-check');
      const box = label.querySelector('input').getBoundingClientRect();
      const lr = label.getBoundingClientRect();
      const [linetype, lineweight] = card.querySelectorAll('.layer-card-meta select');
      const meta = card.querySelector('.layer-card-meta').getBoundingClientRect();
      return {
        name: card.querySelector('.layer-name')?.textContent?.trim(),
        word: label.textContent.trim(),
        fullName: linetype.title.endsWith(linetype.selectedOptions[0].text),
        labelIn: lr.left >= left - 0.5 && lr.right <= right + 0.5,
        boxIn: box.left >= left - 0.5 && box.right <= right + 0.5 && box.width > 0,
        wordClipped: label.scrollWidth > label.clientWidth + 1,
        oneLine: lr.top >= meta.top - 0.5 && lr.bottom <= linetype.getBoundingClientRect().bottom + 4,
        linetypeW: Math.round(linetype.getBoundingClientRect().width),
        lineweightW: Math.round(lineweight.getBoundingClientRect().width),
        right: Math.round(lr.right),
      };
    });
    return { sideways: body.scrollWidth - body.clientWidth, right: Math.round(right), rows };
  });
}

export default {
  id: 'layer_panel_plot_column',
  title: 'Layer panel: Plot stays whole and usable at 1280 × 800 (Danish, German) and 1920 × 1080 (German), also with a wide font',
  commands: ['LAYER'],
  async run(ctx) {
    const { recordStep, waitRaf, getActiveDoc } = ctx;
    const views = [
      { lang: 'da', viewport: { width: 1280, height: 800 } },
      { lang: 'de', viewport: { width: 1280, height: 800 } },
      { lang: 'de', viewport: { width: 1920, height: 1080 } },
    ];
    const results = [];
    for (const { lang, viewport } of views) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
      const view = `${viewport.width}×${viewport.height} ${lang}`;
      try {
        await page.evaluate((l) => localStorage.setItem('desk2d_ui_language_v1', l), lang);
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 15000 });
        await ctx.startBlankViaRibbon(page);
        const fixture = await page.evaluate(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()));
        const openFixture = async (name, patch = {}) => {
          Object.assign(fixture.document, { name, layers: LAYERS, currentLayer: '0', entities: [] }, patch);
          await page.getByTestId('file-open-input').setInputFiles({ name: `${name}.f2d`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().activeTabName === n, name);
          await waitRaf(page);
        };
        await openFixture('Plot column');
        const panel = page.getByTestId('layer-manager');
        if (!(await panel.isVisible())) {
          await ctx.submitCli(page, 'LAYER');
          await panel.waitFor({ state: 'visible', timeout: 4000 });
        }
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="layer-manager"] .layer-list > .layer-card').length === 7);
        const plotOf = (name) => panel.locator('.layer-list > .layer-card').filter({ has: page.locator('.layer-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.print-check');
        const printable = async (name) => (await getActiveDoc(page)).layers.find((l) => l.name === name).printable;

        for (const font of ['default', 'wide']) {
          if (font === 'wide') {
            await page.addStyleTag({ content: WIDE_CSS });
            await waitRaf(page);
          }
          await recordStep(`Layers · Plot readable (${view}, ${font} font)`, 'Layer panel › every layer row', 'Read', async () => {
            const m = await measureRows(page);
            assert.deepEqual(m.rows.map(r => r.word), LAYERS.map(() => lang === 'de' ? 'Plotten' : 'Plot'), view);
            const cut = m.rows.filter((r) => !r.labelIn || !r.boxIn || r.wordClipped);
            assert.equal(cut.length, 0, `${view} ${font}: Plot is cut off or outside the panel (right edge ${m.right}) in ${JSON.stringify(cut)}`);
            assert.ok(m.sideways <= 0, `${view} ${font}: the layer panel scrolls sideways by ${m.sideways} px`);
            assert.ok(m.rows.every(r => r.fullName), `${view}: missing full linetype in tooltip`);
            const wrapped = m.rows.filter((r) => !r.oneLine);
            assert.equal(wrapped.length, 0, `${view} ${font}: Plot left the row of its lists in ${wrapped.map((r) => r.name)}`);
            // The other columns stay usable: the linetype keeps its name readable, the lineweight its whole value.
            const narrow = m.rows.filter((r) => r.linetypeW < 90 || r.lineweightW < 50);
            assert.equal(narrow.length, 0, `${view} ${font}: linetype or lineweight list squeezed too far: ${JSON.stringify(narrow)}`);
            results.push(`${view} ${font}: 7/7 "${m.rows[0].word}" whole, linetype ≥ ${Math.min(...m.rows.map((r) => r.linetypeW))} px`);
            return `7 rows: Plot whole, no sideways scrolling, linetype ${m.rows[0].linetypeW} px, lineweight ${m.rows[0].lineweightW} px`;
          });
        }

        await recordStep(`Layers · Plot by mouse and keyboard (${view})`, 'Layer panel › CENTER › Plot (click the word) › Tab + Space', 'Click → keyboard', async () => {
          const plot = plotOf('CENTER');
          assert.equal(await printable('CENTER'), true);
          const box = await plot.boundingBox();
          await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2);
          await waitRaf(page);
          assert.equal(await printable('CENTER'), false, `${view}: a click on the word Plot did not turn Plot off`);
          // A keyboard user reaches the box with Tab from the lineweight list; Space turns it back on.
          await plot.locator('xpath=..').locator('select').nth(1).focus();
          await page.keyboard.press('Tab');
          assert.ok(await plot.locator('input').evaluate((el) => el === document.activeElement), `${view}: Tab from the lineweight list does not reach Plot`);
          await page.keyboard.press('Space');
          await waitRaf(page);
          assert.equal(await printable('CENTER'), true, `${view}: Space on the focused Plot box did not turn Plot on again`);
          return 'Word click turns Plot off; Tab reaches the box and Space turns it on';
        });

        await recordStep(`Layers · Plot after scrolling (${view})`, 'Layer panel › scroll to the last layer', 'Scroll', async () => {
          const r = await page.evaluate(() => {
            const body = document.querySelector('[data-testid="layer-manager"] .dock-body');
            body.scrollTop = body.scrollHeight;
            const label = [...body.querySelectorAll('.layer-list > .layer-card .print-check')].at(-1);
            const lr = label.getBoundingClientRect();
            const br = body.getBoundingClientRect();
            const top = br.top + body.clientTop;
            return {
              inView: lr.top >= top - 0.5 && lr.bottom <= top + body.clientHeight + 0.5 && lr.right <= br.left + body.clientLeft + body.clientWidth + 0.5,
              checked: label.querySelector('input').checked,
              sideways: body.scrollWidth - body.clientWidth,
            };
          });
          assert.ok(r.inView, `${view}: DEFPOINTS' Plot is not in view after scrolling to the end`);
          assert.equal(r.checked, false, 'DEFPOINTS must still show Plot off');
          assert.ok(r.sideways <= 0, `${view}: sideways scrolling after scrolling down (${r.sideways} px)`);
          return 'Last row (DEFPOINTS, Plot off) whole in view, no sideways scrolling';
        });

        if (lang === 'de' && viewport.width === 1280) {
          await openFixture('Plot styles', {
            plotStyleMode: 'stb',
            stbTable: [{ name: 'Normal grau 50 Prozent', outputColor: '#808080', lineweightMm: -1, screening: 50 }],
          });
          await recordStep(`Layers · named plot style (${view}, wide font)`, 'Layer panel with an .STB table', 'Read', async () => {
            const m = await measureRows(page);
            const cut = m.rows.filter((r) => !r.labelIn || !r.boxIn || r.wordClipped);
            assert.equal(cut.length, 0, `With a plot style list Plot is cut off in ${JSON.stringify(cut)}`);
            assert.ok(m.sideways <= 0, `With a plot style list the panel scrolls sideways by ${m.sideways} px`);
            const own = await page.evaluate(() => [...document.querySelectorAll('[data-testid="layer-manager"] .layer-list > .layer-card')].map((card) => {
              const style = card.querySelector('.print-check ~ select');
              const label = card.querySelector('.print-check').getBoundingClientRect();
              const r = style?.getBoundingClientRect();
              return Boolean(r && r.top >= label.bottom - 0.5 && r.width > 150);
            }));
            assert.ok(own.length === 7 && own.every(Boolean), `The plot style list should have a whole line of its own in every row: ${own}`);
            return 'Plot whole; the plot style list sits on its own line';
          });
        }
        assert.equal(guards.telemetry.pageErrors.length, 0, `${view}: page errors ${guards.telemetry.pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    }
    return results.join('; ');
  },
};
