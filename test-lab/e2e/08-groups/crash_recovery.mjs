// gendan-varig-kopi-01: after a real crash (CDP Page.crash: renderer dies immediately with no pagehide, unload,
// beforeunload or localStorage flush, and its Web Lock is released by the browser) the user's latest work comes back
// from the durable IndexedDB copy. Uses the suite's own browser (`ctx.browser`) in an isolated context per step, so it
// works identically on Windows Edge and the Linux test station without requiring Microsoft Edge.
import { waitForDesk2dReady } from '../../harness/browser.mjs';

const IDB_NAME = 'free2dcad_autosave_idb_v1';
const IDB_STORE = 'slots';
/** Matches `reconcileLiveInstancesWithLocks`'s 2 s boot grace period in instanceAutosave.ts. */
const WEB_LOCK_GRACE_MS = 2200;

export default {
  id: 'crash_recovery',
  title: 'Latest work survives a real crash (small, large, two windows, several tabs, full or missing storage, damaged copy, beta.38 copies, Save and Discard)',
  commands: ['NEW', 'LINE', 'SAVE'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, baseUrl, browser } = ctx;
    const failures = [];
    const step = async (feature, entry, mode, fn) => {
      try { await ctx.recordStep(feature, entry, mode, fn); }
      catch (err) { failures.push(`${feature}: ${String(err?.message || err).split('\n')[0].slice(0, 300)}`); }
    };
    const url = `${baseUrl}/?notrack=1`;

    const openApp = async (page) => {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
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

    /** Read current IndexedDB recovery slot metadata directly from the page's origin. */
    const readIdbSlots = (page) => page.evaluate(async ({ dbName, storeName }) => {
      if (typeof indexedDB === 'undefined') return [];
      const db = await new Promise((res) => {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName, { keyPath: 'id' });
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => res(null);
      });
      if (!db) return [];
      try {
        return await new Promise((res) => {
          const tx = db.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => {
            // A deletion tombstone (no drawing, `deletedAt`; isIdbTombstone in instanceAutosave.ts) is no recovery copy.
            const rows = (req.result || []).filter((r) => r.raw || !(r.deletedAt > 0)).map((r) => ({
              id: r.id,
              name: r.name,
              updatedAt: r.updatedAt,
              bytes: typeof r.bytes === 'number' ? r.bytes : (r.raw?.size ?? r.raw?.length ?? 0),
              drawings: Array.isArray(r.drawings) ? r.drawings : null,
            }));
            res(rows);
          };
          req.onerror = () => res([]);
        });
      } finally {
        db.close();
      }
    }, { dbName: IDB_NAME, storeName: IDB_STORE });

    /** Wait for the durable IndexedDB copy to satisfy `check(slots)`. */
    const waitForIdb = async (page, check, label, timeoutMs = 30_000) => {
      const t0 = Date.now();
      let last = [];
      for (;;) {
        last = await readIdbSlots(page);
        if (check(last)) return last;
        if (Date.now() - t0 > timeoutMs) {
          throw new Error(`Timed out waiting for durable IndexedDB state (${label}); saw ${JSON.stringify(last)}`);
        }
        await page.waitForTimeout(100);
      }
    };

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
    const offered = async (page, expectedCount = 1) => {
      if (expectedCount === 0) {
        // Wait until the Web Lock reconciliation has removed any dead sibling heartbeats (leaving only this window).
        await page.waitForFunction(() => {
          try {
            const live = JSON.parse(localStorage.getItem('free2dcad_autosave_live_v3') || '{}');
            return Object.keys(live).length <= 1;
          } catch { return true; }
        }, null, { timeout: 20_000 }).catch(() => {});
        await waitRaf(page);
        const count = await rows(page).count();
        if (count === 0) return [];
      } else {
        await page.waitForFunction(
          (want) => document.querySelectorAll('[data-testid="recovery-row"]').length >= want,
          expectedCount,
          { timeout: 25_000 },
        ).catch(() => {});
        await waitRaf(page);
      }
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

    /**
     * Crash every open page in `context` with CDP `Page.crash` (immediate renderer crash: no pagehide, unload,
     * beforeunload or clean unmark, and Web Locks are released by the browser), then open a fresh page in the same
     * context (same origin storage, fresh sessionStorage -> new instanceId).
     * When `dropUnflushedLocalStorage` is true, simulates Chromium losing recent unflushed localStorage writes on a
     * whole-browser crash so recovery must come strictly from the durable IndexedDB copy.
     */
    const crashAndRestart = async (context, { dropUnflushedLocalStorage = false } = {}) => {
      const openPages = [...context.pages()].filter((p) => !p.isClosed());
      // Age the live heartbeat timestamps past the 2 s boot grace period (matching a crash a few seconds after edit)
      // or wait for them to age naturally without sleeping unnecessarily.
      const waitGraceUntil = Date.now() + WEB_LOCK_GRACE_MS;
      let crashed = 0;
      for (const p of openPages) {
        if (p.isClosed()) continue;
        try {
          const crashedEvt = new Promise((resolve) => p.once('crash', () => resolve(true)));
          const cdp = await context.newCDPSession(p);
          // Page.crash terminates the renderer before it can reply to the CDP call, so wait for Playwright's
          // `crash` event (never hang awaiting the dead renderer's CDP response or cdp.detach()).
          void cdp.send('Page.crash').catch(() => {});
          await Promise.race([crashedEvt, new Promise((r) => setTimeout(r, 5000))]);
          crashed++;
        } catch {
          // Two tabs on the same origin may share a renderer process: crashing the first already crashed the second.
        }
      }
      for (const p of openPages) {
        await Promise.race([p.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
      }
      const remainingGrace = waitGraceUntil - Date.now();
      if (remainingGrace > 0) await new Promise((r) => setTimeout(r, remainingGrace));

      const page = await context.newPage();
      if (dropUnflushedLocalStorage) {
        // One-shot before the app boots: drop localStorage autosave copies (as a sudden browser kill loses the last
        // ~60 s of localStorage before Chromium flushes to disk), while keeping LIVE_INSTANCES_KEY so Web Lock
        // reconciliation is still exercised.
        await page.addInitScript(() => {
          if (sessionStorage.getItem('__d2d_crash_drop_done')) return;
          sessionStorage.setItem('__d2d_crash_drop_done', '1');
          const keys = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('free2dcad_autosave_inst_') || k === 'free2dcad_autosave_index_v3')) keys.push(k);
          }
          for (const k of keys) localStorage.removeItem(k);
        });
      }
      await openApp(page);
      return { page, crashed };
    };

    const withSession = async (fn) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, serviceWorkers: 'block' });
      try { return await fn(context); }
      finally { await context.close().catch(() => {}); }
    };

    // ---------- Small drawing: durable IndexedDB copy survives crash even without localStorage ----------
    await step('Small drawing', 'Draw 4 lines · Page.crash · restart without unflushed localStorage', 'Every line comes back from durable IndexedDB', async () => withSession(async (context) => {
      let page = await context.newPage();
      await openApp(page);
      await skipSetup(page);
      const total = await newTabWithLines(page, 4, 0);
      await waitForIdb(page, (slots) => slots.some((s) => s.drawings?.some((d) => d.objects === total)), `durable copy with ${total} objects`);
      const r = await crashAndRestart(context, { dropUnflushedLocalStorage: true });
      page = r.page;
      const got = await offered(page, 1);
      assert(got.length === 1, `Expected the drawing once on the start card, got ${JSON.stringify(got)}`);
      assert(got[0] === total, `Lost work: the start card offers ${got[0]} objects, ${total} were drawn before the crash`);
      await page.getByTestId('recovery-restore-all').click();
      await page.waitForFunction((n) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === n, total, { timeout: 15_000 })
        .catch(() => { throw new Error('The drawing did not come back after Restore'); });
      return `${total} objects back from durable copy after renderer crash`;
    }));

    // ---------- Large drawing ----------
    await step('Large drawing', 'Drop a 4500-line DXF · draw · Page.crash', 'The large drawing comes back with the last line', async () => withSession(async (context) => {
      let page = await context.newPage();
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
      await waitForIdb(page, (slots) => slots.some((s) => s.drawings?.some((d) => d.objects === total)), `large durable copy with ${total} objects`);
      const r = await crashAndRestart(context, { dropUnflushedLocalStorage: true });
      page = r.page;
      const got = await offered(page, 1);
      assert(got.length === 1 && got[0] === total, `Large drawing after the crash: offered ${JSON.stringify(got)}, expected [${total}]`);
      return `${total} objects offered after the crash`;
    }));

    // ---------- Two windows, several tabs; restore, Save and Discard remove the durable copy ----------
    await step('Two windows, several tabs', 'Window 1 with two tabs, window 2 with one · crash · Restore all · crash · Ctrl+S one · crash · Discard the rest · crash',
      'Each drawing once, nothing overwritten across windows; saved and discarded drawings never come back', async () => withSession(async (context) => {
        let page = await context.newPage();
        await openApp(page);
        await skipSetup(page);
        const second = await context.newPage();
        await openApp(second);
        await skipSetup(second);
        const a = await newTabWithLines(page, 3, 0);
        const c = await newTabWithLines(second, 4, 300);
        const b = await newTabWithLines(page, 5, 100);
        await line(page, 9, 100); // the last change, in window 1's second tab
        const want = [a, b + 1, c].sort((x, y) => x - y);
        await waitForIdb(
          page,
          (slots) => {
            const objs = slots.flatMap((s) => (s.drawings || []).map((d) => d.objects)).sort((x, y) => x - y);
            return JSON.stringify(objs) === JSON.stringify(want);
          },
          `two windows durable copies ${JSON.stringify(want)}`,
        );
        let r = await crashAndRestart(context);
        page = r.page;
        let got = await offered(page, want.length);
        assert(JSON.stringify(got) === JSON.stringify(want), `After the crash the start card offers ${JSON.stringify(got)}, expected ${JSON.stringify(want)} (each drawing once)`);
        // Restore all: they are open (unsaved) in this window now, and their recovery copy moved with them.
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 15_000 })
          .catch(async () => { throw new Error(`Restore all did not open the three drawings: ${JSON.stringify(await tabNames(page))}`); });
        await waitForIdb(
          page,
          (slots) => slots.length === 1 && JSON.stringify((slots[0].drawings || []).map((d) => d.objects).sort((x, y) => x - y)) === JSON.stringify(want),
          `consolidated durable copy ${JSON.stringify(want)}`,
        );
        r = await crashAndRestart(context);
        page = r.page;
        got = await offered(page, want.length);
        assert(JSON.stringify(got) === JSON.stringify(want), `After restoring and a second crash: ${JSON.stringify(got)}, expected ${JSON.stringify(want)} — no copies twice, none lost`);
        await page.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === 3, null, { timeout: 15_000 });
        // Save the active drawing (Ctrl+S): its recovery copy, durable one included, must go.
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => {
              window.__probePicked = [...(window.__probePicked ?? []), suggestedName];
              return {
                kind: 'file',
                name: suggestedName,
                async createWritable() {
                  return { async write() {}, async close() {}, async abort() {} };
                },
              };
            },
          });
        });
        const savedCount = await entities(page);
        const left = [...want]; left.splice(left.indexOf(savedCount), 1);
        await page.getByTestId('cli-input').press('Control+s');
        await page.waitForFunction(() => (window.__probePicked ?? []).length > 0, null, { timeout: 8000 })
          .catch(() => { throw new Error('Ctrl+S did not ask where to save'); });
        await page.waitForFunction(() => [...document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab > span:first-child')].filter((el) => !/\*\s*$/.test(el.textContent || '')).length === 1, null, { timeout: 15_000 })
          .catch(async () => { throw new Error(`The saved tab still looks unsaved: ${JSON.stringify(await tabNames(page))}`); });
        await waitForIdb(
          page,
          (slots) => {
            const objs = slots.flatMap((s) => (s.drawings || []).map((d) => d.objects)).sort((x, y) => x - y);
            return JSON.stringify(objs) === JSON.stringify(left);
          },
          `durable copy updated to ${JSON.stringify(left)} after Ctrl+S`,
        );
        r = await crashAndRestart(context);
        page = r.page;
        got = await offered(page, left.length);
        assert(JSON.stringify(got) === JSON.stringify(left), `After Ctrl+S and a crash: ${JSON.stringify(got)}, expected ${JSON.stringify(left)} (the saved drawing must not come back)`);
        // Discard both remaining drawings on the start card.
        for (let i = 0; i < left.length; i++) {
          await rows(page).first().getByTestId('recovery-discard').click();
          await page.getByTestId('recovery-discard-confirm').waitFor({ timeout: 4000 });
          await page.getByTestId('recovery-discard-confirm').click();
          await page.waitForFunction((n) => document.querySelectorAll('[data-testid="recovery-row"]').length === n, left.length - i - 1, { timeout: 8000 });
        }
        await waitForIdb(page, (slots) => slots.length === 0, 'empty IndexedDB after Discard');
        r = await crashAndRestart(context);
        page = r.page;
        got = await offered(page, 0);
        assert(got.length === 0, `Discarded drawings came back after a crash: ${JSON.stringify(got)}`);
        return `offered ${JSON.stringify(want)} twice, ${JSON.stringify(left)} after saving one, nothing after Discard`;
      }));

    // ---------- localStorage full ----------
    await step('localStorage full', 'Storage for small copies full · draw · Page.crash', 'The durable copy alone brings the work back, no false warning', async () => withSession(async (context) => {
      let page = await context.newPage();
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
      await waitForIdb(page, (slots) => slots.some((s) => s.drawings?.some((d) => d.objects === total)), `durable copy with ${total} objects when localStorage is full`);
      const notice = await page.getByTestId('recovery-notice').count();
      assert(notice === 0, `A warning says the work has no recovery copy although the durable copy holds it: ${notice ? await page.getByTestId('recovery-notice').innerText() : ''}`);
      const r = await crashAndRestart(context);
      page = r.page;
      const got = await offered(page, 1);
      assert(got.length === 1 && got[0] === total, `With localStorage full the crash lost work: offered ${JSON.stringify(got)}, expected [${total}]`);
      return `${total} objects back from the durable copy alone`;
    }));

    // ---------- Both stores full: a clear message ----------
    await step('All storage full', 'localStorage and IndexedDB full · draw', 'A clear message to save, nothing silently lost', async () => withSession(async (context) => {
      const page = await context.newPage();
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
    await step('No IndexedDB', 'Window without IndexedDB · draw · F5', 'Told once that a crash can cost a minute; F5 still restores', async () => withSession(async (context) => {
      await context.addInitScript(() => {
        try { Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => undefined }); } catch { /* ignore */ }
      });
      const page = await context.newPage();
      await openApp(page);
      await skipSetup(page);
      const total = await newTabWithLines(page, 2, 0);
      const notice = page.getByTestId('recovery-notice');
      await notice.waitFor({ timeout: 8000 }).catch(() => { throw new Error('No message that this window has no crash-safe recovery copy'); });
      const text = (await notice.innerText()).trim();
      assert(/Ctrl\+S/.test(text), `The message does not say how to save: "${text}"`);
      page.once('dialog', (d) => d.accept().catch(() => {}));
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
      const got = await offered(page, 1);
      assert(got.length === 1 && got[0] === total, `Without IndexedDB F5 did not offer the drawing: ${JSON.stringify(got)}`);
      return `message "${text}", F5 offers ${total}`;
    }));

    // ---------- Damaged newer copy, and copies from beta.38 ----------
    await step('Damaged copy and beta.38 copies', 'A newer half-written copy beside an older whole one · two beta.38 copies · F5',
      'The whole copy is offered (once) and every old copy still restores', async () => withSession(async (context) => {
        const page = await context.newPage();
        await openApp(page);
        // The copies are cut from the sample floor plan; new users start blank (nybegynder-emne-02), so choose it.
        await ctx.startSampleViaQuickSetup(page);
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
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
        await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
        const got = await offered(page, 3);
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
