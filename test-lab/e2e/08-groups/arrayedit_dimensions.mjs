// arrayedit-vinkelmaal-01: after ARRAYEDIT no dimension may keep a wrong value without it showing.
// A polar array of 8 holes goes to 6 through the Array dialog. The angle between hole 0 and hole 1 follows hole 1
// and shows 60°. The angle between holes 6 and 7 (both gone) is unlinked and shows ?° instead of 45°, and the
// history says so, also in Danish and Chinese. One undo brings back 8 holes and both 45° angles.
import path from 'node:path';
import { selectLanguage } from '../select-language.mjs';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const deg = (d) => {
  const a1 = Math.atan2(d.p2.y - d.p1.y, d.p2.x - d.p1.x);
  const a2 = Math.atan2(d.p3.y - d.p1.y, d.p3.x - d.p1.x);
  let a = Math.abs(a2 - a1) * 180 / Math.PI;
  if (a > 180) a = 360 - a;
  return a;
};
const refs = (d) => [d.assocRef1, d.assocRef2, d.assocRef3].filter(Boolean).map((r) => r.entityId);
const R = 50;
const at = (k, n) => [R * Math.cos((2 * Math.PI * k) / n), R * Math.sin((2 * Math.PI * k) / n)];
const xy = ([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`;

async function useLanguage(page, code) {
  if (code !== 'zh') return selectLanguage(page, code);
  if (!(await page.locator('html').getAttribute('lang'))?.startsWith('zh')) {
    await page.getByTestId('lang-toggle-btn').click();
    await page.getByTestId('lang-opt-zh').click();
  }
  await page.waitForFunction(() => document.documentElement.lang.startsWith('zh'), null, { timeout: 3000 });
}

export default {
  id: 'arrayedit_dimensions',
  title: 'ARRAYEDIT 8 → 6 holes: the angle on kept copies follows (60°), the one on removed copies shows ?° and is counted in every language; one undo restores',
  commands: ['ARRAY', 'ARRAYEDIT', 'DIMANGULAR'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const shots = process.env.ARRAYEDIT_SCREENSHOTS;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const capture = async (name) => {
      if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
    };
    const ents = async () => (await getActiveDoc(page)).entities;
    const cli = async (...cmds) => {
      for (const c of cmds) await submitCli(page, c);
      await waitRaf(page);
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const esc = async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const logText = async () => (await page.locator('.cli-log-line').allTextContents()).join('\n');
    const panel = page.locator('[data-tool-panel="array"]');
    const holes = async () => (await ents()).filter((e) => e.type === 'circle');
    const dim = async (pick) => (await ents()).filter((e) => e.type === 'dimension').find(pick);

    try {
      await ctx.startBlankViaRibbon(page);
      let hole1 = '';
      await recordStep('Polar array of 8 holes + two angle dimensions', 'Home > Array (Polar) + DIMANGULAR', 'Noun-first', async () => {
        await cli('CIRCLE', '50,0', '5', 'ZOOM', 'W', '-90,-90', '90,90');
        await esc();
        await clickWorld(55, 0);
        await clickRibbonTab(page, 'Home');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="ARRAY"]').first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await waitRaf(page);
        await panel.getByRole('button', { name: 'Polar', exact: true }).click();
        await waitRaf(page);
        await page.keyboard.press('Escape'); // cancel the center pick; type the center instead
        await waitRaf(page);
        await panel.getByLabel('Center X').fill('0');
        await panel.getByLabel('Center Y').fill('0');
        await panel.getByLabel('Total Items').fill('8');
        await waitRaf(page);
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        const h = await holes();
        assert(h.length === 8, `Expected 8 holes, got ${h.length}`);
        await esc();
        hole1 = h.find((e) => near(e.center.x, at(1, 8)[0], 1e-6) && near(e.center.y, at(1, 8)[1], 1e-6))?.id;
        assert(hole1, 'No hole at 45°');
        await cli('DIMANGULAR', '0,0', xy(at(0, 8)), xy(at(1, 8)), '30,12');
        await cli('DIMANGULAR', '0,0', xy(at(6, 8)), xy(at(7, 8)), '12,-30');
        const dims = (await ents()).filter((e) => e.type === 'dimension');
        assert(dims.length === 2 && dims.every((d) => near(deg(d), 45, 1e-4)), 'Two 45° angle dimensions were not made');
        assert(dims.every((d) => refs(d).length === 2), 'The angle dimensions are not linked to the holes');
        await capture('1-before-8-holes');
        return '8 holes, two linked 45° angles';
      });

      await recordStep('ARRAYEDIT 8 → 6: followed angle shows 60°, removed one shows ?°', 'AE > click hole > Total Items 6 > Update Array', 'Mouse-first', async () => {
        await cli('AE');
        await clickWorld(55, 0);
        await page.waitForSelector('[data-tool-panel="array"] h3:has-text("Edit Array")', { timeout: 3000 });
        await panel.getByLabel('Total Items').fill('6');
        await waitRaf(page);
        await page.getByTestId('array-submit-btn').click();
        await waitRaf(page);
        assert((await holes()).length === 6, 'ARRAYEDIT did not make 6 holes');
        const kept = await dim((d) => refs(d).includes(hole1));
        assert(kept, 'The angle on hole 1 lost its link although hole 1 still exists');
        assert(near(deg(kept), 60, 1e-4), `The angle on hole 1 shows ${deg(kept).toFixed(2)}°, expected 60°`);
        assert(!kept.textOverride, 'The followed angle must show its measured value');
        const lost = await dim((d) => !refs(d).includes(hole1));
        assert(lost && refs(lost).length === 0, 'The angle on removed holes must be unlinked');
        assert(lost.textOverride === '?°', `The angle on removed holes must show ?°, has ${lost.textOverride ?? 'its old 45°'}`);
        const log = await logText();
        assert(/ARRAYEDIT: 1 dimension pointed to a copy that no longer exists\. It is no longer linked and shows \? instead of a value\./.test(log),
          'History must say that 1 dimension was unlinked');
        await esc();
        await capture('2-after-6-holes');
        return 'angle on hole 1 = 60° (linked), angle on removed holes = ?° (unlinked), history counts 1';
      });

      await recordStep('The message in Danish and Chinese', 'Status bar > Language', 'Same history line', async () => {
        await useLanguage(page, 'da');
        await waitRaf(page);
        let log = await logText();
        assert(/ARRAYEDIT: 1 mål pegede på en kopi, som ikke findes længere/.test(log), 'Danish history line missing');
        await useLanguage(page, 'zh');
        await waitRaf(page);
        log = await logText();
        assert(/ARRAYEDIT：有 1 个标注指向已不存在的副本/.test(log), 'Chinese history line missing');
        await capture('3-history-zh');
        await useLanguage(page, 'en');
        return 'da + zh history lines shown';
      });

      await recordStep('One undo restores 8 holes and both 45° angles', 'Ctrl+Z', 'Keyboard', async () => {
        await esc();
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert((await holes()).length === 8, 'Undo did not bring back 8 holes');
        const dims = (await ents()).filter((e) => e.type === 'dimension');
        assert(dims.length === 2 && dims.every((d) => near(deg(d), 45, 1e-4) && refs(d).length === 2 && !d.textOverride),
          'Undo did not bring back both linked 45° angles');
        return '8 holes, 2 linked 45° angles';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 300)}`);
    } finally {
      await context.close();
    }
  },
};
