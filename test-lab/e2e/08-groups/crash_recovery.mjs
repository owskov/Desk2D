// gendan-varig-kopi-01: after a crash of the whole browser (or the PC) the user's latest work comes back, not the work
// of a minute ago. Every step kills OUR OWN Edge for real (harness/crashBrowser.mjs: the whole process tree, own PIDs
// only, checked by start time and command line) a few seconds after the last change, starts it again on the same
// profile and checks what the start card offers. Driven like a user (Ribbon, command line, start card); synthetic
// drawings only; the app is always opened with ?notrack=1.
import { launchCrashBrowser } from '../../harness/crashBrowser.mjs';
import { safeRmDir, waitForDesk2dReady } from '../../harness/browser.mjs';

const KILL_AFTER_MS = 4000;

export default {
  id: 'crash_recovery',
  title: 'Latest work survives a real kill of the whole browser (small, large, two windows, several tabs, full or missing storage, damaged copy, beta.38 copies, Save and Discard)',
  commands: ['NEW', 'LINE', 'SAVE'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, baseUrl } = ctx;
    const failures = [];
    const step = async (feature, entry, mode, fn) => {
      try { await ctx.recordStep(feature, entry, mode, fn); }
      catch (err) { failures.push(`${feature}: ${String(err?.message || err).split('\n')[0].slice(0, 300)}`); }
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = `${baseUrl}/?notrack=1`;

    const openApp = async (page) => {
      await page.goto(url, { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
    };
    const skipSetup = async (page) => {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
        await setup.locator('.quick-actions .btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 5000 });
      }
    };
    const autosaveRev = (page) => page.evaluate(() => window.__DESK2D_TEST__.getAutosaveRevision()?.rev ?? 0);
    const entities = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document.entities.length;
    /** One line on the command line; resolves when its recovery copy is written (1.5 s debounce + write). */
    const line = async (page, i, y) => {
      const before = await autosaveRev(page);
      await submitCli(page, 'LINE');
      await submitCli(page, `${i * 20},${y}`);
      await submitCli(page, `${i * 20 + 10},${y + 10}`);
      await submitCli(page, '');
      await page.keyboard.press('Escape');
      await page.waitForFunction((r) => (window.__DESK2D_TEST__?.getAutosaveRevision()?.rev ?? 0) > r, before, { timeout: 60_000 });
    };
    const newTabWithLines = async (page, n, y) => {
      await page.getByTestId('ribbon-new').click();
      await waitRaf(page);
      for (let i = 0; i < n; i++) await line(page, i, y);
      return entities(page);
    };
    const rows = (page) => page.getByTestId('recovery-row');
    /**
     * What the start card offers after a restart: the object count of every line, smallest first (empty when nothing
     * is offered). A line whose count the copy does not say (an old large copy) is -1.
     */
    const offered = async (page, expectSome = true) => {
      const shown = await page.getByTestId('recovery-section').first().waitFor({ timeout: expectSome ? 20_000 : 6_000 }).then(() => true, () => false);
      if (!shown) return [];
      await sleep(1500); // a copy freed by the Web Lock check can join the list a moment later
      const lines = await rows(page).all();
      const out = [];
      for (const row of lines) {
        const count = row.getByTestId('recovery-row-count');
        const text = (await count.count()) ? await count.innerText() : '';
        out.push(/\d/.test(text) ? Number(text.replace(/\D+/g, '')) : -1);
      }
      return out.sort((a, b) => a - b);
    };
    const tabNames = async (page) => (await page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()).map((n) => n.trim());
    /** Kill a few seconds after the last change, start again on the same profile, open the app. */
    const crashAndRestart = async (b) => {
      await sleep(KILL_AFTER_MS);
      const killed = await b.kill();
      const next = await launchCrashBrowser({ profileDir: b.profileDir });
      const page = await next.page();
      await openApp(page);
      return { b: next, page, killed: killed.length };
    };
    const withCrashBrowser = async (fn) => {
      let b = await launchCrashBrowser();
      const profileDir = b.profileDir;
      const holder = { get b() { return b; }, set b(v) { b = v; } };
      try { return await fn(holder); }
      finally { await b.close().catch(() => {}); await safeRmDir(profileDir); }
    };

    // ---------- Small drawing, last change 4 s before the crash ----------
    await step('Small drawing', 'Draw 4 lines · kill the browser 4 s later · start again', 'Every line comes back', async () => withCrashBrowser(async (h) => {
      let page = await h.b.page();
      await openApp(page);
      await skipSetup(page);
      const total = await newTabWithLines(page, 4, 0);
      const r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
      const got = await offered(page);
      assert(got.length === 1, `Expected the drawing once on the start card, got ${JSON.stringify(got)}`);
      assert(got[0] === total, `Lost work: the start card offers ${got[0]} objects, ${total} were drawn 4 s before the crash`);
      await page.getByTestId('recovery-restore-all').click();
      await page.waitForFunction((n) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === n, total, { timeout: 15_000 })
        .catch(() => { throw new Error('The drawing did not come back after Restore'); });
      return `${total} objects back after a kill of ${r.killed} own processes`;
    }));

    // ---------- Large drawing ----------
    await step('Large drawing', 'Drop a 4500-line DXF · draw · kill 4 s later', 'The large drawing comes back with the last line', async () => withCrashBrowser(async (h) => {
      let page = await h.b.page();
      await openApp(page);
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
      await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__?.serializeActiveProject() || '{"document":{"entities":[]}}').document.entities.length >= 4500, null, { timeout: 90_000 });
      await line(page, 0, 100);
      await line(page, 1, 100);
      const total = await entities(page);
      const r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
      const got = await offered(page);
      assert(got.length === 1 && got[0] === total, `Large drawing after the crash: offered ${JSON.stringify(got)}, expected [${total}]`);
      return `${total} objects offered after the crash`;
    }));

    // ---------- Two windows, several tabs; restore, Save and Discard remove the durable copy ----------
    await step('Two windows, several tabs', 'Window 1 with two tabs, window 2 with one · kill · Restore all · kill · Ctrl+S one · kill · Discard the rest · kill',
      'Each drawing once, nothing overwritten across windows; saved and discarded drawings never come back', async () => withCrashBrowser(async (h) => {
        let page = await h.b.page();
        await openApp(page);
        await skipSetup(page);
        const second = await h.b.context.newPage();
        await openApp(second);
        await skipSetup(second);
        const a = await newTabWithLines(page, 3, 0);
        const c = await newTabWithLines(second, 4, 300);
        const b = await newTabWithLines(page, 5, 100);
        await line(page, 9, 100); // the last change, in window 1's second tab
        const want = [a, b + 1, c].sort((x, y) => x - y);
        let r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
        let got = await offered(page);
        assert(JSON.stringify(got) === JSON.stringify(want), `After the crash the start card offers ${JSON.stringify(got)}, expected ${JSON.stringify(want)} (each drawing once)`);
        // Restore all: they are open (unsaved) in this window now, and their recovery copy moved with them.
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 15_000 })
          .catch(async () => { throw new Error(`Restore all did not open the three drawings: ${JSON.stringify(await tabNames(page))}`); });
        const rev = await autosaveRev(page);
        await page.waitForFunction((x) => (window.__DESK2D_TEST__?.getAutosaveRevision()?.rev ?? 0) > x, rev, { timeout: 15_000 }).catch(() => {});
        r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
        got = await offered(page);
        assert(JSON.stringify(got) === JSON.stringify(want), `After restoring and a second crash: ${JSON.stringify(got)}, expected ${JSON.stringify(want)} — no copies twice, none lost`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 15_000 });
        // Save the active drawing (Ctrl+S): its recovery copy, durable one included, must go.
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => {
              window.__probePicked = [...(window.__probePicked ?? []), suggestedName];
              const root = await navigator.storage.getDirectory();
              return root.getFileHandle(suggestedName, { create: true });
            },
          });
        });
        const savedCount = await entities(page);
        await page.getByTestId('cli-input').press('Control+s');
        await page.waitForFunction(() => (window.__probePicked ?? []).length > 0, null, { timeout: 8000 })
          .catch(() => { throw new Error('Ctrl+S did not ask where to save'); });
        await page.waitForFunction(() => [...document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab > span:first-child')].filter((el) => !/\*\s*$/.test(el.textContent || '')).length === 1, null, { timeout: 15_000 })
          .catch(async () => { throw new Error(`The saved tab still looks unsaved: ${JSON.stringify(await tabNames(page))}`); });
        await sleep(2500); // the next autosave of the two unsaved drawings
        r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
        got = await offered(page);
        const left = [...want]; left.splice(left.indexOf(savedCount), 1);
        assert(JSON.stringify(got) === JSON.stringify(left), `After Ctrl+S and a crash: ${JSON.stringify(got)}, expected ${JSON.stringify(left)} (the saved drawing must not come back)`);
        // Discard both remaining drawings on the start card.
        for (let i = 0; i < left.length; i++) {
          await rows(page).first().getByTestId('recovery-discard').click();
          await page.getByTestId('recovery-discard-confirm').waitFor({ timeout: 4000 });
          await page.getByTestId('recovery-discard-confirm').click();
          await page.waitForFunction((n) => document.querySelectorAll('[data-testid="recovery-row"]').length === n, left.length - i - 1, { timeout: 8000 });
        }
        r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
        got = await offered(page, false);
        assert(got.length === 0, `Discarded drawings came back after a crash: ${JSON.stringify(got)}`);
        return `offered ${JSON.stringify(want)} twice, ${JSON.stringify(left)} after saving one, nothing after Discard`;
      }));

    // ---------- localStorage full ----------
    await step('localStorage full', 'Storage for small copies full · draw · kill 4 s later', 'The durable copy alone brings the work back, no false warning', async () => withCrashBrowser(async (h) => {
      let page = await h.b.page();
      await openApp(page);
      await skipSetup(page);
      await page.evaluate(() => {
        const orig = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (String(k).startsWith('free2dcad_autosave_inst_')) throw new DOMException('full', 'QuotaExceededError');
          return orig.call(this, k, v);
        };
      });
      await page.getByTestId('ribbon-new').click();
      for (let i = 0; i < 3; i++) {
        await submitCli(page, 'LINE'); await submitCli(page, `${i * 20},0`); await submitCli(page, `${i * 20 + 10},10`); await submitCli(page, '');
        await page.keyboard.press('Escape');
      }
      const total = await entities(page);
      await sleep(2000);
      const notice = await page.getByTestId('recovery-notice').count();
      assert(notice === 0, `A warning says the work has no recovery copy although the durable copy holds it: ${notice ? await page.getByTestId('recovery-notice').innerText() : ''}`);
      const r = await crashAndRestart(h.b); h.b = r.b; page = r.page;
      const got = await offered(page);
      assert(got.length === 1 && got[0] === total, `With localStorage full the crash lost work: offered ${JSON.stringify(got)}, expected [${total}]`);
      return `${total} objects back from the durable copy alone`;
    }));

    // ---------- Both stores full: a clear message ----------
    await step('All storage full', 'localStorage and IndexedDB full · draw', 'A clear message to save, nothing silently lost', async () => withCrashBrowser(async (h) => {
      const page = await h.b.page();
      await openApp(page);
      await skipSetup(page);
      await page.evaluate(() => {
        const orig = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (String(k).startsWith('free2dcad_autosave_inst_')) throw new DOMException('full', 'QuotaExceededError');
          return orig.call(this, k, v);
        };
        IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); };
      });
      await page.getByTestId('ribbon-new').click();
      await submitCli(page, 'LINE'); await submitCli(page, '0,0'); await submitCli(page, '10,10'); await submitCli(page, '');
      await page.keyboard.press('Escape');
      const notice = page.getByTestId('recovery-notice');
      await notice.waitFor({ timeout: 8000 }).catch(() => { throw new Error('No message although no recovery copy could be written'); });
      const text = (await notice.innerText()).trim();
      assert(/Ctrl\+S/.test(text), `The message does not say how to save: "${text}"`);
      return `message "${text}"`;
    }));

    // ---------- No IndexedDB (private window or blocked storage) ----------
    await step('No IndexedDB', 'Window without IndexedDB · draw · F5', 'Told once that a crash can cost a minute; F5 still restores', async () => withCrashBrowser(async (h) => {
      await h.b.context.addInitScript(() => {
        try { Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => undefined }); } catch { /* ignore */ }
      });
      const page = await h.b.page();
      await openApp(page);
      await skipSetup(page);
      const total = await newTabWithLines(page, 2, 0);
      const notice = page.getByTestId('recovery-notice');
      await notice.waitFor({ timeout: 8000 }).catch(() => { throw new Error('No message that this window has no crash-safe recovery copy'); });
      const text = (await notice.innerText()).trim();
      assert(/Ctrl\+S/.test(text), `The message does not say how to save: "${text}"`);
      page.once('dialog', (d) => d.accept().catch(() => {}));
      await page.reload({ waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
      const got = await offered(page);
      assert(got.length === 1 && got[0] === total, `Without IndexedDB F5 did not offer the drawing: ${JSON.stringify(got)}`);
      return `message "${text}", F5 offers ${total}`;
    }));

    // ---------- Damaged newer copy, and copies from beta.38 ----------
    await step('Damaged copy and beta.38 copies', 'A newer half-written copy beside an older whole one · two beta.38 copies · F5',
      'The whole copy is offered (once) and every old copy still restores', async () => withCrashBrowser(async (h) => {
        const page = await h.b.page();
        await openApp(page);
        await skipSetup(page);
        await page.evaluate(async () => {
          // Copies in the app's own format: the start drawing, cut to n objects and renamed.
          const base = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject());
          const doc = (name, n) => JSON.stringify({ ...base, document: { ...base.document, name, entities: base.document.entities.slice(0, n) } });
          const now = Date.now() - 120_000;
          const idx = JSON.parse(localStorage.getItem('free2dcad_autosave_index_v3') || '[]');
          // beta.38 localStorage copy: no recorded length.
          localStorage.setItem('free2dcad_autosave_inst_rec_old_ls', doc('Old small', 2));
          idx.push({ id: 'rec_old_ls', name: 'Old small', updatedAt: now - 1000 });
          // A slot whose newer localStorage copy is half written, its older durable copy whole.
          const whole = doc('Half', 6);
          localStorage.setItem('free2dcad_autosave_inst_rec_half', whole.slice(0, 60));
          idx.push({ id: 'rec_half', name: 'Half', updatedAt: now + 5000, chars: whole.length });
          localStorage.setItem('free2dcad_autosave_index_v3', JSON.stringify(idx));
          const db = await new Promise((res, rej) => { const r = indexedDB.open('free2dcad_autosave_idb_v1', 1); r.onupgradeneeded = () => r.result.createObjectStore('slots', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
          await new Promise((res) => {
            const tx = db.transaction('slots', 'readwrite');
            const blob = new Blob([whole], { type: 'application/json' });
            tx.objectStore('slots').put({ id: 'rec_half', name: 'Half', raw: blob, updatedAt: now, bytes: blob.size, drawings: [{ name: 'Half', objects: 6 }] });
            // beta.38 IndexedDB copy: no recorded size.
            tx.objectStore('slots').put({ id: 'rec_idb_old', name: 'Old large', raw: new Blob([doc('Old large', 7)], { type: 'application/json' }), updatedAt: now - 2000 });
            tx.oncomplete = () => res(); tx.onerror = () => res();
          });
          db.close();
        });
        page.once('dialog', (d) => d.accept().catch(() => {}));
        await page.reload({ waitUntil: 'load' });
        await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
        const got = await offered(page);
        // The old large copy has no object list (beta.38): its line shows no count until it is restored.
        assert(JSON.stringify(got) === JSON.stringify([-1, 2, 6]), `Start card offers ${JSON.stringify(got)}, expected [-1,2,6] (the whole copy of the half-written slot, once)`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 15_000 })
          .catch(async () => { throw new Error(`Restore all did not open all three: ${JSON.stringify(await tabNames(page))}`); });
        const counts = [];
        for (const n of await tabNames(page)) {
          await page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: n.replace(/\s*\*$/, '') }).first().click();
          await waitRaf(page);
          counts.push(await entities(page));
        }
        assert(JSON.stringify(counts.sort((x, y) => x - y)) === '[2,6,7]', `Restored ${JSON.stringify(counts)}`);
        return 'half-written copy skipped for the older whole one; beta.38 copies restored';
      }));

    assert(failures.length === 0, `crash_recovery failures:\n- ${failures.join('\n- ')}`);
    return 'all crash recovery workflows passed';
  },
};
