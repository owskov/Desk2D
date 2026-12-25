// gendan-besked-01: after a closed tab, F5 or a crash the user sees at once that there is unsaved work and gets it back
// with one click. The start card (Quick setup) shows it first, one line per drawing (name, time, objects, newest
// first) with Restore all, Restore and Discard…; Esc, Skip and Later never delete anything, and the work can be found
// again from the tab bar and the File menu. Driven like a user (mouse, keyboard, command line); drawings are synthetic.
import { waitForAutosaveRevision } from '../../harness/browser.mjs';

export default {
  id: 'unsaved_work_start',
  title: 'Unsaved work is shown first at start and comes back with one click (F5, crash, two tabs, corrupt, full storage, large, Swedish, installed app)',
  commands: ['NEW', 'LINE', 'SAVE'],
  async run(ctx) {
    const { assert, submitCli, waitRaf } = ctx;
    const failures = [];
    const step = async (feature, entry, mode, fn) => {
      try { await ctx.recordStep(feature, entry, mode, fn); }
      catch (err) { failures.push(`${feature}: ${String(err?.message || err).split('\n')[0].slice(0, 300)}`); }
    };

    const section = (page) => page.getByTestId('recovery-section');
    const rows = (page) => page.getByTestId('recovery-row');
    const tabNames = async (page) =>
      (await page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()).map((n) => n.trim());
    const activeDoc = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
    const esc = async (page) => { await page.keyboard.press('Escape'); await waitRaf(page); };
    const autosaveRev = (page) => page.evaluate(() => window.__DESK2D_TEST__.getAutosaveRevision()?.rev ?? 0);
    /** Wait until the next recovery copy is committed (the 1.5 s debounce + write). */
    const settleAutosave = async (page, before, backend = null, timeout = 15000) => {
      await waitForAutosaveRevision(page, before + 1, backend, timeout);
    };
    const skipSetup = async (page) => {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.quick-actions .btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
    };
    /** A new blank tab from the Ribbon with `n` short lines drawn on the command line. */
    const tabWithLines = async (page, n, y = 0) => {
      await page.getByTestId('ribbon-new').click();
      await waitRaf(page);
      const before = await autosaveRev(page);
      for (let i = 0; i < n; i++) {
        await submitCli(page, 'LINE');
        await submitCli(page, `${i * 20},${y}`);
        await submitCli(page, `${i * 20 + 10},${y + 10}`);
        await submitCli(page, '');
        await esc(page);
      }
      await settleAutosave(page, before);
      return (await activeDoc(page)).entities.length;
    };
    const guardsOf = new WeakMap();
    const open = async (opts) => {
      const opened = await ctx.openWorkflowPage(opts);
      guardsOf.set(opened.page, opened.guards);
      return opened;
    };
    /** F5 with unsaved work: the browser asks "Leave site?" and the user answers Reload. */
    const reload = async (page) => {
      guardsOf.get(page)?.setNextNativeDialogDecision('accept');
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__DESK2D_TEST__, null, { timeout: 60000 });
    };
    const installPicker = (page) => page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async ({ suggestedName }) => {
          window.__probePicked = [...(window.__probePicked ?? []), suggestedName];
          const root = await navigator.storage.getDirectory();
          return root.getFileHandle(suggestedName, { create: true });
        },
      });
    });
    const rowTexts = async (page) => rows(page).allInnerTexts();
    const rowCount = async (row) => Number((await row.getByTestId('recovery-row-count').innerText()).replace(/\D+/g, ''));
    const noBlank = async (page) => {
      assert(await page.locator('canvas').first().isVisible(), 'The drawing area disappeared (blank screen)');
      assert(await page.locator('.cad-ribbon-strip').first().isVisible(), 'The Ribbon disappeared (blank screen)');
    };

    // ---------- F14: no unsaved work: the start looks as today ----------
    await step('No unsaved work', 'First launch', 'Start card as today, no recovery section or button', async () => {
      const t0 = Date.now();
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await page.locator('.quick-setup').waitFor({ timeout: 6000 });
        const ms = Date.now() - t0;
        await page.waitForTimeout(3000); // past the 2.5 s crash-detection refresh
        assert(await section(page).count() === 0, 'A recovery section was shown without unsaved work');
        assert(await page.getByTestId('tabs-restore-autosave').count() === 0, 'A restore button was shown without unsaved work');
        assert(await page.locator('.recovery-card').count() === 0, 'A recovery card was shown without unsaved work');
        return `start card after ${ms} ms, no recovery UI`;
      } finally { await context.close(); }
    });

    // ---------- F1, F2, F6: F5 with two unsaved tabs ----------
    await step('F5 with two unsaved tabs', 'Start card > Restore all · Ctrl+S', 'Shown first, one click restores both', async () => {
      const { page, context, guards } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await skipSetup(page);
        const a = await tabWithLines(page, 3, 0);
        const b = await tabWithLines(page, 5, 100);
        await reload(page);
        const setup = page.locator('.quick-setup');
        await setup.waitFor({ timeout: 6000 });
        await section(page).waitFor({ timeout: 6000 });
        assert(await setup.getByTestId('recovery-section').count() === 1, 'Unsaved work is not shown on the start card');
        const firstIsRecovery = await setup.evaluate((el) => {
          const body = el.querySelector('.quick-setup-body');
          return !!body && body.firstElementChild?.getAttribute('data-testid') === 'recovery-section';
        });
        assert(firstIsRecovery, 'Unsaved work is not the first thing on the start card');
        const texts = await rowTexts(page);
        assert(texts.length === 2, `Expected 2 drawings in the list, saw ${texts.length}: ${JSON.stringify(texts)}`);
        const counts = [];
        for (let i = 0; i < 2; i++) {
          const row = rows(page).nth(i);
          const rowName = (await row.getByTestId('recovery-row-name').innerText()).trim();
          assert(rowName.length > 0, 'A line has no drawing name');
          assert(/\.(f2d|dxf|dwg)$/i.test(rowName), `Names in the list use one style with the file type, like the tabs: "${rowName}"`);
          assert(/\d/.test(await row.getByTestId('recovery-row-time').innerText()), 'A line has no time');
          counts.push(await rowCount(row));
        }
        assert(counts.sort((x, y) => x - y).join() === [a, b].sort((x, y) => x - y).join(), `Object counts ${counts} != ${[a, b]}`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 })
          .catch(async () => { throw new Error(`Restore all did not end with exactly the two drawings: ${JSON.stringify(await tabNames(page))}`); });
        const names = await tabNames(page);
        const plain = names.map((n) => n.replace(/\s*\*$/, '').toLowerCase());
        assert(new Set(plain).size === plain.length, `Two tabs share a name: ${JSON.stringify(names)}`);
        assert(names.every((n) => /\*$/.test(n)), `Restored tabs are not marked unsaved: ${JSON.stringify(names)}`);
        assert(names.every((n) => !/^\d+\.\s/.test(n)), `Tabs were told apart only by a number: ${JSON.stringify(names)}`);
        const restored = [];
        for (const n of names) {
          await page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: n.replace(/\s*\*$/, '') }).first().click();
          await waitRaf(page);
          restored.push((await activeDoc(page)).entities.length);
        }
        assert(restored.sort((x, y) => x - y).join() === [a, b].sort((x, y) => x - y).join(), `Restored ${restored} != ${[a, b]}`);
        assert(await page.locator('.quick-setup').count() === 0 && await page.locator('.recovery-card').count() === 0,
          'A card still covers the restored drawing');
        await installPicker(page);
        await page.getByTestId('cli-input').press('Control+s');
        await page.waitForFunction(() => (window.__probePicked ?? []).length > 0, null, { timeout: 6000 })
          .catch(() => { throw new Error('Ctrl+S on a restored drawing without a file did not ask where to save'); });
        assert(guards.telemetry.pageErrors.length === 0, 'Page errors: ' + JSON.stringify(guards.telemetry.pageErrors).slice(0, 300));
        return `list ${counts}, restored ${restored} as ${names.join(' | ')}, Ctrl+S asked for a place`;
      } finally { await context.close(); }
    });

    // ---------- User Test R1: discard one of two drawings from the same window ----------
    await step('Discard one of two', 'Deutsch · F5 with two tabs > Verwerfen… on one line > Verwerfen', 'The line and the count go at once; the other drawing stays', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        const setup = page.locator('.quick-setup');
        await setup.waitFor({ timeout: 4000 });
        await setup.getByTestId('settings-language-select').selectOption('de');
        await setup.locator('.quick-actions .btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
        const a = await tabWithLines(page, 2, 0);
        const b = await tabWithLines(page, 4, 100);
        await reload(page);
        await section(page).waitFor({ timeout: 6000 });
        assert(await rows(page).count() === 2, `Expected 2 lines: ${JSON.stringify(await rowTexts(page))}`);
        // The main button is readable (not looking disabled).
        const contrast = await page.getByTestId('recovery-restore-all').evaluate((el) => {
          const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
          const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
          const cs = getComputedStyle(el);
          const l1 = lum(rgb(cs.color)); const l2 = lum(rgb(cs.backgroundColor));
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        });
        const target = rows(page).nth(0);
        const targetCount = await rowCount(target);
        const keep = targetCount === a ? b : a;
        await target.getByTestId('recovery-discard').click();
        await page.getByTestId('recovery-discard-confirm').waitFor({ timeout: 3000 });
        // The question leaves the drawing's name readable, so the user knows what goes.
        const nameCut = await target.getByTestId('recovery-row-name').evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.clientWidth < 60);
        assert(!nameCut, 'The drawing name is cut off in the discard question');
        // On the start card, Esc closes only the question and keeps the card and both lines.
        await esc(page);
        assert(await page.locator('.quick-setup').count() === 1 && await rows(page).count() === 2,
          'Esc in the discard question closed the start card');
        assert(await page.getByTestId('recovery-discard-confirm').count() === 0, 'Esc did not close the discard question');
        await target.getByTestId('recovery-discard').click();
        await page.getByTestId('recovery-discard-confirm').waitFor({ timeout: 3000 });
        await page.getByTestId('recovery-discard-confirm').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="recovery-row"]').length === 1, null, { timeout: 1500 })
          .catch(async () => { throw new Error(`The discarded line stayed in the list: ${JSON.stringify(await rowTexts(page))}`); });
        assert(await rowCount(rows(page).first()) === keep, `The wrong drawing is left: ${JSON.stringify(await rowTexts(page))}`);
        const button = page.getByTestId('tabs-restore-autosave');
        if (await button.count()) assert(/\(1\)/.test(await button.innerText()), `The tab bar still counts the discarded drawing: ${await button.innerText()}`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction((n) => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length === n;
        }, keep, { timeout: 8000 }).catch(() => { throw new Error('The kept drawing did not restore'); });
        assert((await tabNames(page)).length === 1, `Extra tabs: ${JSON.stringify(await tabNames(page))}`);
        assert(await page.getByTestId('tabs-restore-autosave').count() === 0, 'The discarded drawing still waits after restoring the other');
        assert(contrast >= 4.5, `The main Restore button has contrast ${contrast.toFixed(2)}:1 (looks disabled)`);
        return `discarded ${targetCount}, kept and restored ${keep}, button contrast ${contrast.toFixed(1)}:1`;
      } finally { await context.close(); }
    });

    // ---------- F3, F5, F7, F4, F15: Later/Esc keeps, drawing on keeps the old copy, restore one, discard ----------
    await step('Later keeps the work', 'Start card > Esc · new drawing · F5 · Restore one · Discard…', 'Nothing lost without a confirmed choice', async () => {
      const { page, context } = await open({ viewport: { width: 1920, height: 1080 }, enablePreview: false });
      try {
        await skipSetup(page);
        const a = await tabWithLines(page, 3, 0);
        await reload(page);
        await section(page).waitFor({ timeout: 6000 });
        assert((await rowTexts(page)).length === 1, 'Expected one drawing in the list');
        await esc(page);
        await page.waitForTimeout(300);
        assert(await section(page).count() === 0, 'Esc did not close the start card');
        const button = page.getByTestId('tabs-restore-autosave');
        await button.waitFor({ timeout: 4000 }).catch(() => { throw new Error('After Esc the unsaved work cannot be found in the tab bar'); });
        assert(/1/.test(await button.innerText()), `The tab bar button does not say how many drawings wait: "${await button.innerText()}"`);
        // Draw on in a new drawing, then F5 again: both the old and the new work must be in the list, newest first.
        const b = await tabWithLines(page, 5, 100);
        await reload(page);
        await section(page).waitFor({ timeout: 6000 });
        const list = rows(page);
        assert(await list.count() === 2, `Drawing on lost the old copy: ${JSON.stringify(await rowTexts(page))}`);
        assert(await rowCount(list.nth(0)) === b && await rowCount(list.nth(1)) === a,
          `Not newest first: ${JSON.stringify(await rowTexts(page))} (expected ${b} then ${a})`);
        // Restore only the older one.
        await list.nth(1).getByTestId('recovery-restore-one').click();
        await page.waitForFunction((n) => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length === n;
        }, a, { timeout: 8000 }).catch(() => { throw new Error('Restore on one line did not open that drawing'); });
        assert((await tabNames(page)).length === 1, `Restore one left extra tabs: ${JSON.stringify(await tabNames(page))}`);
        await button.waitFor({ timeout: 4000 }).catch(() => { throw new Error('The other drawing is no longer findable after restoring one'); });
        // The File menu opens the same list.
        await page.getByTestId('ribbon-file-menu').click();
        await page.getByTestId('file-menu-restore-autosave').click();
        await section(page).waitFor({ timeout: 4000 }).catch(() => { throw new Error('File menu > Restore Autosave does not show the list'); });
        assert(await rows(page).count() === 1 && await rowCount(rows(page).first()) === b, 'The remaining drawing is not in the list');
        // Discard asks first; Esc in the question keeps it.
        await rows(page).first().getByTestId('recovery-discard').click();
        await page.getByTestId('recovery-discard-confirm').waitFor({ timeout: 3000 })
          .catch(() => { throw new Error('Discard did not ask for confirmation'); });
        await esc(page);
        assert(await rows(page).count() === 1, 'Esc in the discard question closed the list or deleted the drawing');
        assert(await page.getByTestId('recovery-discard-confirm').count() === 0, 'Esc did not close the discard question');
        await rows(page).first().getByTestId('recovery-discard').click();
        await page.getByTestId('recovery-discard-confirm').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="tabs-restore-autosave"]'), null, { timeout: 4000 })
          .catch(() => { throw new Error('Confirmed discard did not remove the drawing'); });
        await reload(page);
        // The restored drawing is still unsaved, so F5 offers it again; the discarded one must not come back.
        await section(page).waitFor({ timeout: 6000 }).catch(() => { throw new Error('The restored, still unsaved drawing was not offered after F5'); });
        const counts = [];
        for (let i = 0; i < await rows(page).count(); i++) counts.push(await rowCount(rows(page).nth(i)));
        assert(!counts.includes(b), `A discarded drawing came back after F5: ${JSON.stringify(await rowTexts(page))}`);
        assert(counts.length === 1 && counts[0] === a, `After F5 only the restored drawing should wait: ${JSON.stringify(await rowTexts(page))}`);
        return `kept ${a} after Esc, list ${b},${a} newest first, restored one, discard asked and removed`;
      } finally { await context.close(); }
    });

    // ---------- F8: two tabs open at the same time ----------
    await step('Two browser tabs at once', 'Second tab of the same app', 'Never offers the other live tab\'s work', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await skipSetup(page);
        await tabWithLines(page, 4, 0);
        const page2 = await context.newPage();
        await page2.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
        await page2.waitForFunction(() => !!window.__DESK2D_TEST__, null, { timeout: 60000 });
        await page2.waitForTimeout(3500);
        assert(await section(page2).count() === 0 && await page2.getByTestId('tabs-restore-autosave').count() === 0,
          'The second tab offers the first tab\'s live work');
        // The first tab keeps its own work.
        assert((await activeDoc(page)).entities.length === 4, 'The first tab lost its drawing');
        await page2.close();
        return 'second tab shows no foreign work';
      } finally { await context.close(); }
    });

    // ---------- F9: corrupt autosave ----------
    await step('Corrupt recovery copy', 'Start card > Restore', 'A clear message, never a blank screen, nothing deleted', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await skipSetup(page);
        await page.evaluate(() => {
          const now = Date.now() - 60_000;
          localStorage.setItem('free2dcad_autosave_inst_rec_corrupt1', '{"format":"Free2dCad","document":{"name":"Broken","entities":[{');
          const idx = JSON.parse(localStorage.getItem('free2dcad_autosave_index_v3') || '[]');
          idx.push({ id: 'rec_corrupt1', name: 'Broken', updatedAt: now });
          localStorage.setItem('free2dcad_autosave_index_v3', JSON.stringify(idx));
        });
        await reload(page);
        await section(page).waitFor({ timeout: 6000 });
        // One drawing in the list: the main button restores it (the line has no second Restore).
        assert(await rows(page).first().getByTestId('recovery-restore-one').count() === 0, 'One drawing shows two Restore buttons');
        await page.getByTestId('recovery-restore-all').click();
        // The card first says "Restoring…" (exactly 10 characters, so reading it then failed the old length check)
        // while the copy is read; the answer replaces it. Wait for the answer itself, an alert naming the copy.
        const status = page.getByTestId('recovery-status');
        const alert = page.locator('[data-testid="recovery-status"][role="alert"]');
        await alert.waitFor({ timeout: 4000 }).catch(async () => {
          throw new Error(`No message about the damaged copy (status: "${await status.innerText().catch(() => 'none')}")`);
        });
        const msg = (await alert.innerText()).trim();
        assert(/Broken/.test(msg) && /damaged/i.test(msg) && /kept/i.test(msg) && /discard/i.test(msg),
          `The message must name the damaged copy, say it is kept and that it can be discarded: "${msg}"`);
        assert(await page.getByTestId('recovery-restore-all').isEnabled() && await rows(page).first().getByTestId('recovery-discard').isVisible(),
          'After the message the card must be usable again, with Discard on the damaged copy');
        await noBlank(page);
        assert(await page.evaluate(() => localStorage.getItem('free2dcad_autosave_inst_rec_corrupt1') !== null),
          'The damaged copy was deleted without the user choosing it');
        return `message "${msg}"`;
      } finally { await context.close(); }
    });

    // ---------- F10: full storage while restoring ----------
    await step('Full storage', 'Start card > Restore all with storage full', 'A clear message and the copy is kept', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await skipSetup(page);
        const a = await tabWithLines(page, 3, 0);
        await reload(page);
        await section(page).waitFor({ timeout: 6000 });
        const before = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('free2dcad_autosave_inst_')));
        await page.evaluate(() => {
          const orig = Storage.prototype.setItem;
          Storage.prototype.setItem = function (k, v) {
            // No room for a new copy: this window's own slot cannot be written (kept copies can be put back).
            const key = String(k);
            if (key.startsWith('free2dcad_autosave_inst_') && !key.startsWith('free2dcad_autosave_inst_rec_')) {
              throw new DOMException('full', 'QuotaExceededError');
            }
            return orig.call(this, k, v);
          };
          // The durable copy (IndexedDB, gendan-varig-kopi-01) has no room either: with room there, it alone keeps
          // the work safe (crash_recovery "localStorage full").
          IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); };
        });
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction((n) => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length === n;
        }, a, { timeout: 8000 }).catch(() => { throw new Error('Restore failed when storage was full'); });
        const status = page.getByTestId('recovery-notice');
        await status.waitFor({ timeout: 4000 }).catch(() => { throw new Error('No visible message that storage is full'); });
        const after = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('free2dcad_autosave_inst_')));
        assert(before.every((k) => after.includes(k)), `The recovery copy was removed although storage was full: ${JSON.stringify({ before, after })}`);
        await noBlank(page);
        const msg = (await status.innerText()).trim();
        // After F5 (storage free again) the drawing is still offered.
        await reload(page);
        await section(page).waitFor({ timeout: 6000 }).catch(() => { throw new Error('After a full storage the drawing was not offered again after F5'); });
        assert(await rowCount(rows(page).first()) === a, `Wrong drawing after F5: ${JSON.stringify(await rowTexts(page))}`);
        return `restored ${a}, message "${msg}", offered again after F5`;
      } finally { await context.close(); }
    });

    // ---------- F11: a very large drawing (IndexedDB) ----------
    await step('Very large drawing', 'Drop 4500-line DXF · edit · F5 · Restore', 'Listed with its object count and restored', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await skipSetup(page);
        const parts = ['0\nSECTION\n2\nENTITIES\n'];
        for (let i = 0; i < 4500; i++) parts.push(`0\nLINE\n8\n0\n10\n${i}\n20\n0\n11\n${i}\n21\n5\n`);
        parts.push('0\nENDSEC\n0\nEOF\n');
        await page.evaluate((text) => {
          const dt = new DataTransfer();
          dt.items.add(new File([text], 'Big plate.dxf', { type: 'application/dxf' }));
          const target = document.querySelector('.cad-app');
          for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
        }, parts.join(''));
        await page.waitForFunction(() => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length >= 4500;
        }, null, { timeout: 60000 });
        const before = await autosaveRev(page);
        await submitCli(page, 'LINE'); await submitCli(page, '0,100'); await submitCli(page, '50,150'); await submitCli(page, '');
        await esc(page);
        const total = (await activeDoc(page)).entities.length;
        await settleAutosave(page, before, 'idb', 60000);
        await reload(page);
        await section(page).waitFor({ timeout: 15000 });
        const row = rows(page).first();
        await page.waitForFunction(() => /\d/.test(document.querySelector('[data-testid="recovery-row-count"]')?.textContent ?? ''), null, { timeout: 15000 });
        assert(await rowCount(row) === total, `Large drawing listed with ${await rowCount(row)} objects, expected ${total}`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction((n) => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length === n;
        }, total, { timeout: 60000 }).catch(() => { throw new Error('The large drawing did not come back'); });
        await noBlank(page);
        assert((await tabNames(page)).length === 1, `Extra tabs after restoring: ${JSON.stringify(await tabNames(page))}`);
        return `${total} objects listed and restored`;
      } finally { await context.close(); }
    });

    // ---------- F12: welcome screen turned off ----------
    await step('Welcome screen off', 'Start without Quick setup', 'The unsaved work is still shown at start', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        const setup = page.locator('.quick-setup');
        await setup.waitFor({ timeout: 4000 });
        await setup.getByRole('checkbox').first().check();
        await setup.locator('.quick-actions .btn-primary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
        const a = await tabWithLines(page, 2, 0);
        await reload(page);
        await page.waitForTimeout(500);
        assert(await page.locator('.quick-setup').count() === 0, 'Quick setup came back although it was turned off');
        await section(page).waitFor({ timeout: 6000 }).catch(() => { throw new Error('Unsaved work is not shown when the welcome screen is off'); });
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction((n) => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length === n;
        }, a, { timeout: 8000 });
        assert((await tabNames(page)).length === 1, `Extra tabs: ${JSON.stringify(await tabNames(page))}`);
        return `card shown alone, ${a} objects restored`;
      } finally { await context.close(); }
    });

    // ---------- F13: Swedish ----------
    await step('Swedish', 'Svenska > F5 > Återställ', 'No English recovery messages', async () => {
      const { page, context } = await open({ viewport: { width: 1366, height: 768 }, enablePreview: false });
      try {
        const setup = page.locator('.quick-setup');
        await setup.waitFor({ timeout: 4000 });
        await setup.getByTestId('settings-language-select').selectOption('sv');
        await setup.locator('.quick-actions .btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
        await tabWithLines(page, 2, 0);
        await reload(page);
        await page.waitForTimeout(2800);
        await tabWithLines(page, 3, 100); // a second session: two copies
        await reload(page);
        await section(page).waitFor({ timeout: 6000 });
        const card = (await section(page).innerText()).trim();
        const english = /Unsaved work|Restore all|Restore\b|Discard|Later|objects\b/;
        assert(!english.test(card), `English text in the Swedish card: ${card.slice(0, 300)}`);
        await rows(page).first().getByTestId('recovery-restore-one').click();
        await page.waitForTimeout(800);
        const history = await page.getByTestId('cli-history').innerText();
        assert(!/Restored autosaved|crash-recovery|click Restore Autosave again|more .*snapshot/i.test(history),
          `English recovery message in Swedish: ${history.split('\n').slice(-3).join(' / ')}`);
        const button = (await page.getByTestId('tabs-restore-autosave').innerText()).trim();
        assert(!/Restore Autosave/.test(button), `English tab bar button: ${button}`);
        return `card "${card.split('\n')[0]}", last line "${history.trim().split('\n').at(-1)}"`;
      } finally { await context.close(); }
    });

    // ---------- F12: installed app (PWA) opened from Explorer with a file while unsaved work waits ----------
    await step('Installed app opened with a file', 'Explorer > Open with Desk2D (launchQueue) · tab bar button', 'The file opens and the unsaved work still waits', async () => {
      const { page, context } = await open({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      try {
        await skipSetup(page);
        const a = await tabWithLines(page, 3, 0);
        // The browser hands an installed app the files opened from Explorer through launchQueue.
        await context.addInitScript(() => {
          Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer: (fn) => { window.__probeLaunch = fn; } } });
        });
        await reload(page);
        await page.waitForFunction(() => !!window.__probeLaunch, null, { timeout: 10000 });
        await page.evaluate(() => {
          const text = '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n7\n0\nENDSEC\n0\nEOF\n';
          const file = new File([text], 'Opened.dxf', { type: 'application/dxf' });
          window.__probeLaunch({ files: [{ getFile: async () => file }] });
        });
        await page.waitForFunction(() => {
          const t = window.__DESK2D_TEST__?.serializeActiveProject();
          return t && JSON.parse(t).document.entities.length === 1;
        }, null, { timeout: 10000 }).catch(() => { throw new Error('The file opened from Explorer did not open'); });
        const button = page.getByTestId('tabs-restore-autosave');
        await button.waitFor({ timeout: 4000 }).catch(() => { throw new Error('The unsaved work cannot be found after opening a file'); });
        assert(/1/.test(await button.innerText()), `The tab bar button does not count the waiting drawing: "${await button.innerText()}"`);
        if (await section(page).count() === 0) await button.click();
        await section(page).waitFor({ timeout: 4000 });
        assert(await rowCount(rows(page).first()) === a, `Wrong waiting drawing: ${JSON.stringify(await rowTexts(page))}`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 2, null, { timeout: 8000 })
          .catch(async () => { throw new Error(`Restore next to the opened file: ${JSON.stringify(await tabNames(page))}`); });
        const names = await tabNames(page);
        assert(new Set(names.map((n) => n.replace(/^\*|\*$/g, '').trim())).size === 2, `Tabs share a name: ${JSON.stringify(names)}`);
        await noBlank(page);
        return `file opened, ${a}-object drawing waited and was restored next to it: ${JSON.stringify(names)}`;
      } finally { await context.close(); }
    });

    assert(failures.length === 0, `${failures.length} recovery flow(s) failed:\n - ${failures.join('\n - ')}`);
    return 'all recovery flows passed';
  },
};
