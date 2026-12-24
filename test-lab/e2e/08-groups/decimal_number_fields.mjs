// A decimal comma typed or pasted into a number field must give the same number as a decimal point, in every UI
// language. A native <input type="number"> drops a comma it does not take as the decimal mark, so "12,5" became 125
// without a word (seen in en, da, de and zh). Properties (typed and Ctrl+V), SuperHatch spacing, the BLOCK base point
// and the ATTDEF text height are checked, with the unchanged arrow, Escape and empty-field behaviour and a save/reopen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUNS_DIR } from '../../harness/runner.mjs';
import { selectLanguage } from '../select-language.mjs';

const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;

/** selectLanguage waits for <html lang> == code; Chinese is applied as lang="zh-Hans". */
async function useLanguage(page, code) {
  if (code !== 'zh') return selectLanguage(page, code);
  if (!(await page.locator('html').getAttribute('lang'))?.startsWith('zh')) {
    await page.getByTestId('lang-toggle-btn').click();
    await page.getByTestId('lang-opt-zh').click();
  }
  await page.waitForFunction(() => document.documentElement.lang.startsWith('zh'), null, { timeout: 3000 });
}

export default {
  id: 'decimal_number_fields',
  title: 'Decimal comma and point give the same number in Properties, SuperHatch and block fields (en/da/de/zh)',
  commands: ['PROPERTIES', 'SUPERHATCH', 'BLOCK', 'ATTDEF'],
  async run(ctx) {
    const { assert, submitCli, getActiveDoc, worldToPagePoint, waitRaf, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: true });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.baseUrl });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-8g-decimal-'));
    const shots = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_decimal-number-fields`);
    const capture = async (name) => {
      fs.mkdirSync(shots, { recursive: true });
      await waitRaf(page);
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
    };
    const observed = {};
    const note = (lang, key, value) => { (observed[lang] ??= {})[key] = value; };
    const radius = async () => (await getActiveDoc(page)).entities.find((e) => e.type === 'circle')?.radius;
    const props = page.locator('[data-side-panel="props"]');
    /** The Properties field that holds `shown`: rows are labelled in the UI language, so it is found by its value. */
    const radiusField = async (shown) => {
      // On the circle at 30°: away from the quadrant grips, so a click on the selected circle never starts a grip edit.
      const pos = await worldToPagePoint(page, 100 + shown * Math.cos(Math.PI / 6), 50 + shown * Math.sin(Math.PI / 6));
      await page.mouse.click(pos.x, pos.y);
      await waitRaf(page);
      if (!(await props.isVisible().catch(() => false))) {
        await page.keyboard.press('Control+1');
        await waitRaf(page);
      }
      await props.waitFor({ state: 'visible', timeout: 3000 });
      const found = await props.evaluate((el, v) => {
        el.querySelectorAll('[data-d2d-radius]').forEach((x) => x.removeAttribute('data-d2d-radius'));
        const input = [...el.querySelectorAll('.prop-row input')].find((i) => Number(i.value) === v);
        input?.setAttribute('data-d2d-radius', '');
        return Boolean(input);
      }, shown);
      assert(found, `No Properties field shows the radius ${shown}`);
      return props.locator('[data-d2d-radius]');
    };
    const leaveField = async () => {
      await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
      await waitRaf(page);
    };
    const undoTo = async (r) => {
      await leaveField();
      await page.keyboard.press('Control+z');
      await waitRaf(page);
      assert(near(await radius(), r), `One undo should restore radius ${r}, got ${await radius()}`);
    };
    /** Replace the field text by typing (keyboard) or by Ctrl+V of the same text, then press Enter. */
    const enter = async (field, text, how) => {
      await field.click();
      await page.keyboard.press('Control+a');
      if (how === 'paste') {
        await page.evaluate((t) => navigator.clipboard.writeText(t), text);
        await page.keyboard.press('Control+v');
      } else {
        await page.keyboard.type(text);
      }
      await page.keyboard.press('Enter');
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);
      for (const c of ['CIRCLE', '100,50', '37', 'ZOOM', 'W', '-40,-150', '260,250']) await submitCli(page, c);
      await waitRaf(page);
      assert(near(await radius(), 37), 'Expected one circle with radius 37');

      for (const lang of ['en', 'da', 'de', 'zh']) {
        await recordStep('Properties', `Radius in ${lang}`, 'Comma and point typed and pasted', async () => {
          await leaveField();
          await useLanguage(page, lang);
          for (const [key, text, how] of [['typed 12,5', '12,5', 'type'], ['pasted 12,5', '12,5', 'paste'], ['typed 12.5', '12.5', 'type'], ['pasted 12.5', '12.5', 'paste']]) {
            await enter(await radiusField(37), text, how);
            const r = await radius();
            note(lang, key, r);
            if (!near(r, 37)) await undoTo(37);
          }
          await enter(await radiusField(37), '12,5', 'type');
          await capture(`properties-${lang}-typed-comma`);
          if (!near(await radius(), 37)) await undoTo(37);
          // Unchanged: an arrow step, Escape cancels the typed text, an empty field keeps the radius.
          const field = await radiusField(37);
          await field.click();
          await page.keyboard.press('ArrowUp');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert(near(await radius(), 38), `${lang}: ArrowUp + Enter should give radius 38, got ${await radius()}`);
          await undoTo(37);
          const esc = await radiusField(37);
          await esc.click();
          await page.keyboard.press('Control+a');
          await page.keyboard.type('12,5');
          await page.keyboard.press('Escape');
          await waitRaf(page);
          assert(near(await radius(), 37), `${lang}: Escape must cancel the typed radius, got ${await radius()}`);
          assert(Number(await (await radiusField(37)).inputValue()) === 37, `${lang}: Escape must show the stored radius again`);
          const empty = await radiusField(37);
          await empty.click();
          await page.keyboard.press('Control+a');
          await page.keyboard.press('Backspace');
          await page.keyboard.press('Enter');
          await waitRaf(page);
          assert(near(await radius(), 37), `${lang}: An empty field must keep the radius, got ${await radius()}`);
          return `${lang}: ${JSON.stringify(observed[lang])}; arrow, Escape and empty field unchanged`;
        });
      }

      for (const lang of ['en', 'da']) {
        await recordStep('Save and reopen', `Radius 12,5 in ${lang}`, 'Save As download + File > Open', async () => {
          await leaveField();
          await useLanguage(page, lang);
          // Start from 20, so the typed 12,5 is always a real change (the reopened drawing already holds 12.5).
          await enter(await radiusField(await radius()), '20', 'type');
          assert(near(await radius(), 20), `${lang}: typing 20 gave radius ${await radius()}`);
          await enter(await radiusField(20), '12,5', 'type');
          note(lang, 'radius before save', await radius());
          await leaveField();
          // The download-only browser case, as in drawing_saves: Save As > name > Desk2D drawing > Save.
          await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill(`Decimal-${lang}`);
          await page.getByTestId('save-as-fmt-f2d').click();
          const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('save-as-confirm-btn').click()]);
          assert(download.suggestedFilename() === `Decimal-${lang}.f2d`, `Saved as ${download.suggestedFilename()}`);
          const file = path.join(tmp, download.suggestedFilename());
          await download.saveAs(file);
          const arrived = page.getByTestId('confirm-dialog-confirm');
          if (await arrived.waitFor({ timeout: 4000 }).then(() => true, () => false)) await arrived.click();
          const tabs = (await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary())).tabCount;
          await page.setInputFiles('[data-testid="file-open-input"]', file);
          await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().tabCount > n, tabs, { timeout: 10000 }).catch(() => {});
          await waitRaf(page);
          note(lang, 'radius after reopen', await radius());
          return `${lang}: ${download.suggestedFilename()} reopened with radius ${await radius()}`;
        });
      }

      for (const lang of ['en', 'da']) {
        await recordStep('SuperHatch', `Spacing in ${lang}`, 'Comma and point typed', async () => {
          await leaveField();
          await useLanguage(page, lang);
          await page.keyboard.press('Escape');
          await submitCli(page, 'SUPERHATCH');
          await page.waitForSelector('[data-testid="sh-tab-library"]', { timeout: 3000 });
          await page.locator('[data-testid="sh-tab-library"]').click();
          await page.locator('[data-testid="sh-card"]').first().click();
          const spacing = page.getByTestId('sh-spacing-x');
          for (const text of ['12.5', '12,5']) {
            await spacing.click();
            await page.keyboard.press('Control+a');
            await page.keyboard.type(text);
            await page.keyboard.press('Tab');
            await waitRaf(page);
            note(lang, `SuperHatch spacing typed ${text}`, Number(await spacing.inputValue()));
          }
          await capture(`superhatch-${lang}-typed-comma`);
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          return `${lang}: ${observed[lang]['SuperHatch spacing typed 12.5']} / ${observed[lang]['SuperHatch spacing typed 12,5']}`;
        });
        await recordStep('Block base point', `BLOCK base point in ${lang}`, 'Comma and point typed in the BLOCK dialog', async () => {
          const name = `DEC_${lang.toUpperCase()}`;
          const x0 = lang === 'en' ? 140 : 200;
          for (const c of ['ZOOM', 'W', '-40,-150', '260,250', 'RECTANG', `${x0},-140`, `${x0 + 40},-120`]) await submitCli(page, c);
          await page.keyboard.press('Escape');
          const edge = await worldToPagePoint(page, x0 + 10, -140);
          await page.mouse.click(edge.x, edge.y);
          await waitRaf(page);
          await submitCli(page, 'BLOCK');
          const modal = page.locator('.modal-card');
          await modal.locator('input[type="text"]:not([data-number-input])').first().fill(name);
          const base = modal.locator('input[type="number"], input[data-number-input]');
          for (const [i, text] of [[0, '12,5'], [1, '12.5']]) {
            await base.nth(i).click();
            await page.keyboard.press('Control+a');
            await page.keyboard.type(text);
            await page.keyboard.press('Tab');
          }
          await modal.locator('.modal-footer .btn-primary').click();
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          const block = (await getActiveDoc(page)).blocks?.[name];
          assert(block, `BLOCK did not create ${name}`);
          note(lang, 'Block base point X typed 12,5', block.basePoint.x);
          note(lang, 'Block base point Y typed 12.5', block.basePoint.y);
          return `${lang}: ${name} base point ${JSON.stringify(block.basePoint)}`;
        });
        await recordStep('Block field', `Text height in ${lang}`, 'Comma and point typed (ATTDEF)', async () => {
          await submitCli(page, 'ATTDEF');
          // The text height is the dialog's only number field (native before the fix, NumberInput after).
          const height = page.locator('.modal-card').locator('input[type="number"], input[data-number-input]');
          await height.first().waitFor({ state: 'visible', timeout: 3000 });
          assert((await height.count()) === 1, `ATTDEF shows ${await height.count()} number fields`);
          for (const text of ['12.5', '12,5']) {
            await height.click();
            await page.keyboard.press('Control+a');
            await page.keyboard.type(text);
            await page.keyboard.press('Tab');
            await waitRaf(page);
            note(lang, `Block field height typed ${text}`, Number(await height.inputValue()));
          }
          await capture(`attdef-${lang}-typed-comma`);
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          return `${lang}: ${observed[lang]['Block field height typed 12.5']} / ${observed[lang]['Block field height typed 12,5']}`;
        });
      }

      await recordStep('Same number', 'All languages', 'Comma = point', async () => {
        const wrong = [];
        for (const [lang, values] of Object.entries(observed)) {
          for (const [key, value] of Object.entries(values)) if (!near(value, 12.5)) wrong.push(`${lang} ${key} = ${value}`);
        }
        assert(wrong.length === 0, `Expected 12.5 everywhere: ${wrong.join('; ')}. All: ${JSON.stringify(observed)}`);
        return JSON.stringify(observed);
      });
      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
    } finally {
      // Written even when a step fails, so a red run still shows every value the geometry got.
      fs.mkdirSync(shots, { recursive: true });
      fs.writeFileSync(path.join(shots, 'decimal-number-fields.json'), JSON.stringify(observed, null, 2));
      fs.rmSync(tmp, { recursive: true, force: true });
      await context.close();
    }
  },
};
