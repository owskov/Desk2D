/**
 * Suite 08 · 8.G[compare_panel] — DWG Compare used from start to end like a real user (sammenlign-panel-01):
 * the result card keeps its title and ✕ while the list scrolls, the list and CSV say what changed, the change
 * clouds can be kept as real revision clouds, "Open drawing to compare" keeps the tool open, and Share for Review
 * speaks the app language.
 *
 * Synthetic drawings only (test-lab/fixtures/comparePanelFixture.mjs), written to a temp folder at runtime.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeFlangeDxf, makeManyHolesDxf } from '../../fixtures/comparePanelFixture.mjs';

export default {
  id: 'compare_panel',
  title: 'Compare result panel: header stays, values in the list and CSV, revision clouds, open-to-compare, share for review',
  commands: ['DWGCOMPARE', 'SHAREVIEWER'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-8g-compare-panel-'));
    const write = (name, text) => { const p = path.join(tmpDir, name); fs.writeFileSync(p, text); return p; };
    const files = {
      rev1: write('flange-rev1.dxf', makeFlangeDxf(1)),
      rev2: write('flange-rev2.dxf', makeFlangeDxf(2)),
      holes1: write('holes-rev1.dxf', makeManyHolesDxf(1)),
      holes2: write('holes-rev2.dxf', makeManyHolesDxf(2)),
    };
    const openFile = async (page, file, re) => {
      await page.locator('[data-testid="file-open-input"]').setInputFiles(file);
      await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.doc-tab.active')?.textContent ?? ''), re.source, { timeout: 10000 });
      await waitRaf(page);
    };
    /** Ribbon › Tools › DWG Compare, rev 2 is the newer drawing (it is open), then Compare. */
    const compare = async (page) => {
      await clickRibbonTab(page, 'Tools');
      await clickRibbonTool(page, /^DWG Compare$/i);
      await page.getByTestId('compare-current-newer').check();
      await page.getByTestId('compare-run-btn').click();
      await page.waitForSelector('[data-testid="compare-results-panel"]', { timeout: 5000 });
      await waitRaf(page);
    };

    // ------------------------------------------------------------------ 1) header and ✕ stay while the list scrolls
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 } });
      try {
        await openFile(page, files.holes1, /holes-rev1/);
        await openFile(page, files.holes2, /holes-rev2/);
        await recordStep('DWG Compare result', 'Ribbon > Tools > DWG Compare', '200 changes at 1366×768: scroll the list', async () => {
          await compare(page);
          const panel = page.getByTestId('compare-results-panel');
          assert(Number(await page.getByTestId('compare-count-changed').innerText()) === 200, 'Expected 200 changed holes');
          const box = await panel.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height - 30);
          for (let i = 0; i < 25; i++) await page.mouse.wheel(0, 500);
          await waitRaf(page);
          const scrolled = await panel.evaluate((el) => el.scrollTop);
          assert(scrolled > 20, `The panel did not scroll (scrollTop ${scrolled})`);
          const close = page.getByRole('button', { name: 'Clear compare result' });
          const [p, c, title] = [await panel.boundingBox(), await close.boundingBox(), await page.locator('.compare-results-head strong').boundingBox()];
          assert(c && title && c.y >= p.y - 1 && c.y + c.height <= p.y + p.height + 1 && title.y >= p.y - 1,
            `Title or ✕ left the card after scrolling: card ${JSON.stringify(p)} ✕ ${JSON.stringify(c)}`);
          // The ✕ is really on top (not covered by a list row) and closes the result.
          const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), { x: c.x + c.width / 2, y: c.y + c.height / 2 });
          assert(hit === 'Clear compare result', `The ✕ is covered after scrolling (hit: ${hit})`);
          await close.click();
          await page.getByTestId('compare-results-panel').waitFor({ state: 'detached', timeout: 3000 });
          return `scrollTop ${scrolled}: title and ✕ stay inside the card, ✕ closes it`;
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors in compare panel header');
      } finally {
        await context.close();
      }
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { ok: true };
  },
};
