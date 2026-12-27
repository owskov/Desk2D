// Suite 08 · 8.G[pdf_import_words] — a PDF that places every letter on its own comes back as words and lines
// (pdf-import-bogstaver-01). Real mouse workflow on the public flange.pdf in test-lab/corpus/public/pdf (one glyph per
// BT, 248 letters): File Open on the ribbon, the title block reads as words that can be found and edited, the first
// letter keeps its place, and the history says how many pieces became how many texts, also in Danish.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectLanguage } from '../select-language.mjs';

const FLANGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../corpus/public/pdf/flange.pdf');

export default {
  id: 'pdf_import_words',
  title: 'PDF import: letters placed one by one become words and lines in place; the history counts the joining',
  commands: ['OPEN', 'PDFIMPORT'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    const history = async () => {
      const expanded = page.getByTestId('cli-history-expanded');
      if (!await expanded.isVisible().catch(() => false)) await page.getByTestId('cli-history-toggle').click();
      await expanded.waitFor({ timeout: 3000 });
      const text = await expanded.innerText();
      await page.getByTestId('cli-history-toggle').click();
      return text;
    };
    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('PDF import words', 'Ribbon > Open flange.pdf', 'Title block comes back as words and lines, first letters in place', async () => {
        const tabs = await page.locator('.doc-tab').count();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(FLANGE);
        // Open of a PDF asks for the page and the scale first (pdf-import-side-01); flange.pdf says 1:1.
        await page.getByTestId('pdf-import-dialog').waitFor({ state: 'visible', timeout: 15000 });
        assert(await page.getByTestId('pdf-import-scale').inputValue() === '1', 'flange.pdf states 1:1, so 1:1 is suggested');
        await page.keyboard.press('Enter');
        const fill = page.getByTestId('fill-import-dialog');
        await fill.waitFor({ state: 'visible', timeout: 15000 });
        assert(await fill.locator('input[value="fills"]').isChecked(), 'A drawing keeps the PDF fills by default');
        await fill.getByTestId('fill-import-ok').click();
        await page.waitForFunction((n) => document.querySelectorAll('.doc-tab').length === n + 1, tabs, { timeout: 15000 });
        await waitRaf(page);
        const texts = (await ctx.getActiveDoc(page)).entities.filter((e) => e.type === 'text');
        const lines = texts.map((t) => t.text);
        assert(texts.length === 47, `flange.pdf must give 47 texts (248 letters before), got ${texts.length}: ${lines.slice(0, 12).join(' | ')}`);
        for (const line of ['Revision note', 'Rev No', 'Designed by', 'Approved by - date', 'Title/Name, destination, material, dimension etc', '11/10/2017', 'Detail 2:1']) {
          assert(lines.includes(line), `Missing the line "${line}"`);
        }
        // "Revision note": its R stood at 187.41, 272.32 mm on the sheet.
        const rev = texts.find((t) => t.text === 'Revision note');
        assert(Math.abs(rev.position.x - 187.41) < 0.01 && Math.abs(rev.position.y - 272.32) < 0.01,
          `"Revision note" must start where its R was (187.41, 272.32), got ${rev.position.x.toFixed(2)}, ${rev.position.y.toFixed(2)}`);
        assert(await page.locator('.modal-card').count() === 0, 'No modal may cover the imported drawing');
        return `47 texts, e.g. "${lines.filter((l) => l.length > 6).slice(0, 4).join('", "')}"; "Revision note" at ${rev.position.x.toFixed(2)}, ${rev.position.y.toFixed(2)}`;
      });

      await recordStep('PDF import history', 'History (F2)', 'The history says how many pieces were joined into how many texts', async () => {
        const text = await history();
        // 224 of the 248 letters were joined into 23 texts; 24 stand alone (zone letters, sheet numbers): 47 texts.
        assert(/PDFIMPORT: Joined 224 text pieces into 23 texts\./.test(text), `History must count the joining, got "${text.slice(-400)}"`);
        assert(/PDFIMPORT: Imported "flange\.pdf" \(1 page, \d+ vectors, 47 texts\)\./.test(text), 'History must still give the import summary');
        await selectLanguage(page, 'da');
        const da = await history();
        assert(/PDFIMPORT: Samlede 224 tekststykker til 23 tekster\./.test(da), `Danish history must say "Samlede 224 tekststykker til 23 tekster.", got "${da.slice(-400)}"`);
        await selectLanguage(page, 'en');
        return 'EN "Joined 224 text pieces into 23 texts." · DA "Samlede 224 tekststykker til 23 tekster."';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
