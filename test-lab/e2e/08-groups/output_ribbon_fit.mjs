// With Preview on, the whole Output ribbon fits at 1280x720 in every UI language: every group lies inside the strip,
// and no button or label is cut off (User Test of beta.37 saw German "Duplikate lös…"; fe0fde5e fits Output by
// measurement). The language is changed with the mouse in the status bar, the tab is opened with the mouse.
// Set OUTPUT_FIT_REVIEW_DIR to keep one screenshot per language.
import fs from 'node:fs';
import path from 'node:path';

const LANGS = ['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
// <html lang> is the BCP 47 tag (appLanguageTag): zh is 'zh-Hans', every other code is used as is.
const TAG = { zh: 'zh-Hans' };

/** Change the UI language with the mouse in the status bar and wait until it is applied. */
async function pickLanguage(page, code) {
  const tag = TAG[code] ?? code;
  const button = page.getByTestId('lang-toggle-btn');
  if (await page.locator('html').getAttribute('lang') !== tag) {
    await button.click();
    await page.getByTestId('lang-opt-' + code).click();
  }
  await page.waitForFunction(t => document.documentElement.lang === t, tag, { timeout: 3000 });
  if ((await button.innerText()).split(/\s/)[0] !== code.toUpperCase()) throw new Error('Language indicator did not update to ' + code);
}

export default {
  id: 'output_ribbon_fit',
  title: 'Output ribbon with Preview on fits at 1280x720 in all 13 languages: no group, button or label cut off',
  commands: [],
  async run(ctx) {
    const { assert, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: true });
    const shotsDir = process.env.OUTPUT_FIT_REVIEW_DIR;
    const strip = page.locator('.cad-ribbon-strip');
    // Everything that would hide part of Output: a group outside the strip, a button outside it or covered,
    // or any text inside a button that is wider or taller than its box (ellipsis or overflow).
    const audit = () => strip.evaluate(el => {
      const box = el.getBoundingClientRect();
      const bad = [];
      const groups = [...el.querySelectorAll('.ribbon-group')];
      for (const g of groups) {
        const r = g.getBoundingClientRect();
        const title = (g.querySelector('.ribbon-group-label, .ribbon-group-title')?.textContent || g.getAttribute('aria-label') || '').trim();
        if (r.left < box.left - 0.5 || r.right > box.right + 0.5) bad.push(`group "${title}" outside the strip (${Math.round(r.left)}–${Math.round(r.right)} of ${Math.round(box.left)}–${Math.round(box.right)})`);
        if (getComputedStyle(g).opacity !== '1') bad.push(`group "${title}" faded`);
        for (const b of g.querySelectorAll('button')) {
          const t = b.getBoundingClientRect();
          if (t.width === 0 || t.height === 0) continue;
          const name = (b.textContent || b.getAttribute('aria-label') || b.dataset.ribbonCmd || '').trim().replace(/\s+/g, ' ');
          if (t.left < box.left - 0.5 || t.right > box.right + 0.5 || t.top < box.top - 0.5 || t.bottom > box.top + el.clientHeight + 0.5) bad.push(`button "${name}" outside the strip`);
          else if (!b.contains(document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2))) bad.push(`button "${name}" covered`);
          for (const n of [b, ...b.querySelectorAll('*')]) {
            if (n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0 && getComputedStyle(n).overflowX !== 'visible') bad.push(`"${name}" cut off (${n.scrollWidth}>${n.clientWidth}px)`);
            if (n.scrollHeight > n.clientHeight + 1 && n.clientHeight > 0 && getComputedStyle(n).overflowY !== 'visible') bad.push(`"${name}" cut off vertically (${n.scrollHeight}>${n.clientHeight}px)`);
          }
        }
      }
      const overflow = document.documentElement.scrollWidth - innerWidth;
      if (overflow > 1) bad.push(`page scrolls sideways by ${overflow}px`);
      return { groups: groups.length, buttons: el.querySelectorAll('button').length, bad: [...new Set(bad)] };
    });
    try {
      page.setDefaultTimeout(4500);
      await ctx.startBlankViaRibbon(page);
      const results = [];
      for (const lang of LANGS) {
        await ctx.recordStep('Output ribbon', `Status bar → ${lang.toUpperCase()} → Output tab`, '1280x720, Preview on: nothing cut off', async () => {
          await pickLanguage(page, lang);
          await page.locator('[data-ribbon-tab="output"]').click();
          await waitRaf(page);
          await waitRaf(page);
          const r = await audit();
          if (shotsDir) {
            fs.mkdirSync(shotsDir, { recursive: true });
            await page.screenshot({ path: path.join(shotsDir, `output-${lang}-1280x720.png`), clip: { x: 0, y: 0, width: 1280, height: 200 } });
          }
          assert(r.groups >= 4 && r.buttons >= 8, `${lang}: Output shows too little (${r.groups} groups, ${r.buttons} buttons)`);
          assert(r.bad.length === 0, `${lang}: ${r.bad.join('; ')}`);
          results.push(`${lang} ${r.groups}/${r.buttons}`);
          return `${r.groups} groups, ${r.buttons} buttons, nothing cut off`;
        });
      }
      assert(results.length === LANGS.length, 'Not every language was checked');
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400));
    } finally {
      await context.close();
    }
  },
};
