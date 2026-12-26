// gendan-fortrudt-01: after Undo or Redo the recovery copy matches what was last on screen. Returning to the
// saved drawing removes the window's recovery copy (both localStorage and durable IndexedDB), so reload or crash
// never offers an already-undone change, while real unsaved work in other tabs, other windows, or under full
// storage is never lost. Also verifies Quick setup Shift+Tab focus movement at start.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForDesk2dReady } from '../../harness/browser.mjs';

const IDB_NAME = 'free2dcad_autosave_idb_v1';
const IDB_STORE = 'slots';
const WEB_LOCK_GRACE_MS = 2200;

function makePlanF2d(name = 'plan', count = 13) {
  const entities = [];
  for (let i = 0; i < count; i++) {
    entities.push({
      id: `${name}_line_${i + 1}`,
      type: 'line',
      layer: '0',
      color: 'ByLayer',
      linetype: 'ByLayer',
      lineweight: -1,
      ltscale: 1,
      p1: { x: i * 10, y: 0 },
      p2: { x: i * 10, y: 50 },
    });
  }
  return JSON.stringify({
    format: 'Free2dCad',
    schemaVersion: 4,
    document: {
      name,
      currentLayer: '0',
      entities,
      blocks: {},
      layouts: [],
      activeSpace: 'model',
      camera: { x: 60, y: 25, zoom: 3 },
    },
  });
}

export default {
  id: 'undo_recovery',
  title: 'Recovery copy follows Undo/Redo (single tab, multi-tab, two windows, unsaved new drawing, full storage) and Quick setup Shift+Tab',
  commands: ['CIRCLE', 'LINE', 'UNDO', 'REDO', 'SAVE', 'NEW'],
  async run(ctx) {
    const { assert, submitCli, waitRaf, baseUrl, browser } = ctx;
    const failures = [];
    const step = async (feature, entry, mode, fn) => {
      try { await ctx.recordStep(feature, entry, mode, fn); }
      catch (err) { failures.push(`${feature}: ${String(err?.message || err).split('\n')[0].slice(0, 300)}`); }
    };
    const url = `${baseUrl}/?notrack=1`;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-undo-rec-'));
    const planPath = path.join(tmpDir, 'plan.f2d');
    const planBPath = path.join(tmpDir, 'planB.f2d');
    fs.writeFileSync(planPath, makePlanF2d('plan', 13), 'utf8');
    fs.writeFileSync(planBPath, makePlanF2d('planB', 5), 'utf8');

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
    const entities = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document.entities.length;

    const readStores = (page) => page.evaluate(async ({ dbName, storeName }) => {
      const lsSlots = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('free2dcad_autosave_inst_')) continue;
        const raw = localStorage.getItem(k);
        let docs = [];
        try {
          const parsed = JSON.parse(raw || '{}');
          if (parsed?.format === 'Free2dCadAutosaveMultiTab' && Array.isArray(parsed.docs)) {
            docs = parsed.docs.map((d) => {
              const inner = JSON.parse(d);
              return { name: inner?.document?.name ?? '', objects: inner?.document?.entities?.length ?? 0 };
            });
          } else if (parsed?.document) {
            docs = [{ name: parsed.document.name ?? '', objects: parsed.document.entities?.length ?? 0 }];
          }
        } catch { /* ignore */ }
        lsSlots.push({ id: k.slice('free2dcad_autosave_inst_'.length), docs });
      }
      let idbSlots = [];
      if (typeof indexedDB !== 'undefined') {
        const db = await new Promise((res) => {
          const req = indexedDB.open(dbName, 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName, { keyPath: 'id' });
          };
          req.onsuccess = () => res(req.result);
          req.onerror = () => res(null);
        });
        if (db) {
          try {
            idbSlots = await new Promise((res) => {
              const tx = db.transaction(storeName, 'readonly');
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = async () => {
                const out = [];
                for (const r of req.result || []) {
                  // A deletion tombstone (no drawing, `deletedAt`; isIdbTombstone in instanceAutosave.ts) is no recovery copy.
                  if (!r.raw && r.deletedAt > 0) continue;
                  let docs = [];
                  try {
                    const txt = typeof r.raw === 'string' ? r.raw : await r.raw.text();
                    const parsed = JSON.parse(txt);
                    if (parsed?.format === 'Free2dCadAutosaveMultiTab' && Array.isArray(parsed.docs)) {
                      docs = parsed.docs.map((d) => {
                        const inner = JSON.parse(d);
                        return { name: inner?.document?.name ?? '', objects: inner?.document?.entities?.length ?? 0 };
                      });
                    } else if (parsed?.document) {
                      docs = [{ name: parsed.document.name ?? '', objects: parsed.document.entities?.length ?? 0 }];
                    }
                  } catch { /* ignore */ }
                  out.push({ id: r.id, updatedAt: r.updatedAt, docs, drawings: r.drawings ?? null });
                }
                res(out);
              };
              req.onerror = () => res([]);
            });
          } finally {
            db.close();
          }
        }
      }
      return { lsSlots, idbSlots };
    }, { dbName: IDB_NAME, storeName: IDB_STORE });

    const waitForStores = async (page, pred, label, timeoutMs = 15_000) => {
      const t0 = Date.now();
      let last = null;
      for (;;) {
        last = await readStores(page);
        if (pred(last)) return last;
        if (Date.now() - t0 > timeoutMs) {
          throw new Error(`Timed out waiting for storage (${label}); saw ${JSON.stringify(last)}`);
        }
        await page.waitForTimeout(100);
      }
    };

    const drawCircle = async (page, cx = 200, cy = 100, r = 40) => {
      await submitCli(page, 'CIRCLE');
      await submitCli(page, `${cx},${cy}`);
      await submitCli(page, String(r));
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };

    const rows = (page) => page.getByTestId('recovery-row');
    const offeredCounts = async (page, expectNonZero = false) => {
      if (expectNonZero) {
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="recovery-row"]').length > 0, null, { timeout: 15_000 }).catch(() => {});
      } else {
        await page.waitForTimeout(3000);
      }
      await waitRaf(page);
      const list = await rows(page).all();
      const out = [];
      for (const row of list) {
        const txt = await row.getByTestId('recovery-row-count').innerText().catch(() => '');
        out.push(/\d/.test(txt) ? Number(txt.replace(/\D+/g, '')) : -1);
      }
      return out.sort((a, b) => a - b);
    };

    const crashAndReopen = async (context) => {
      const pages = [...context.pages()].filter((p) => !p.isClosed());
      const waitUntil = Date.now() + WEB_LOCK_GRACE_MS;
      for (const p of pages) {
        if (p.isClosed()) continue;
        try {
          const ev = new Promise((r) => p.once('crash', () => r(true)));
          const cdp = await context.newCDPSession(p);
          void cdp.send('Page.crash').catch(() => {});
          await Promise.race([ev, new Promise((r) => setTimeout(r, 4000))]);
        } catch { /* shared renderer */ }
      }
      for (const p of pages) await Promise.race([p.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
      const rem = waitUntil - Date.now();
      if (rem > 0) await new Promise((r) => setTimeout(r, rem));
      const next = await context.newPage();
      await openApp(next);
      return next;
    };

    const withSession = async (fn) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, serviceWorkers: 'block' });
      try { return await fn(context); }
      finally { await context.close().catch(() => {}); }
    };

    try {
      // 1. Open plan.f2d (13) -> draw circle (14) -> autosave -> Undo to 13 -> check storage -> reload -> no recovery
      await step('Undo to saved file clears storage and reload offers nothing', 'Open plan.f2d · CIRCLE · autosave · Ctrl+Z · reload',
        'Both localStorage and IndexedDB clear after Undo; reload offers no recovery', async () => withSession(async (context) => {
          const page = await context.newPage();
          page.on('dialog', (d) => d.accept().catch(() => {}));
          await openApp(page);
          await skipSetup(page);
          await page.setInputFiles('[data-testid="file-open-input"]', planPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(page);
          assert(await entities(page) === 14, 'Expected 14 objects after CIRCLE');
          await waitForStores(page, (s) =>
            s.lsSlots.some((x) => x.docs.some((d) => d.objects === 14)) &&
            s.idbSlots.some((x) => x.docs.some((d) => d.objects === 14)), '14 objects in LS and IDB');

          await page.keyboard.press('Control+z');
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });

          await waitForStores(page, (s) => s.lsSlots.length === 0 && s.idbSlots.length === 0, 'both LS and IDB empty after Undo to clean');

          await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
          await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
          const offered = await offeredCounts(page, false);
          assert(offered.length === 0, `Reload after Undo to saved offered recovery: ${JSON.stringify(offered)}`);
          assert(await page.getByTestId('tabs-restore-autosave').count() === 0, 'Tab bar still shows Unsaved work button after reload');
          return 'LS and IDB cleared; reload offered nothing';
        }));

      // 2. Undo to earlier dirty state (15 -> 14) & Redo after Undo (13 -> 14) & Edit->Save->Undo->Redo
      await step('Undo to earlier dirty state and Redo after Undo', '13 -> 14 -> 15 -> Undo(14) -> crash · Undo(13) -> Redo(14) -> reload',
        'Recovery matches the state last shown on screen', async () => withSession(async (context) => {
          let page = await context.newPage();
          page.on('dialog', (d) => d.accept().catch(() => {}));
          await openApp(page);
          await skipSetup(page);
          await page.setInputFiles('[data-testid="file-open-input"]', planPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(page, 200, 100, 40);
          await drawCircle(page, 300, 100, 20);
          assert(await entities(page) === 15, 'Expected 15 objects');
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.some((d) => d.objects === 15)), '15 objects in IDB');

          // Undo once -> 14 (still dirty!)
          await page.keyboard.press('Control+z');
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 14, null, { timeout: 10_000 });
          await waitForStores(page, (s) =>
            s.lsSlots.some((x) => x.docs.some((d) => d.objects === 14)) &&
            s.idbSlots.some((x) => x.docs.some((d) => d.objects === 14)), '14 objects in LS and IDB after partial Undo');

          page = await crashAndReopen(context);
          let offered = await offeredCounts(page, true);
          assert(JSON.stringify(offered) === '[14]', `Expected [14] after partial Undo + crash, got ${JSON.stringify(offered)}`);

          // Discard that recovery copy so we start clean for Redo after Undo-to-clean
          await rows(page).first().getByTestId('recovery-discard').click();
          await page.getByTestId('recovery-discard-confirm').click();
          await waitForStores(page, (s) => s.lsSlots.length === 0 && s.idbSlots.length === 0, 'cleared after discard');
          await skipSetup(page);

          await page.setInputFiles('[data-testid="file-open-input"]', planPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(page, 200, 100, 40);
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.some((d) => d.objects === 14)), '14 before Undo');
          await page.keyboard.press('Control+z');
          await waitForStores(page, (s) => s.lsSlots.length === 0 && s.idbSlots.length === 0, 'empty after Undo to 13');
          // Now Redo back to 14!
          await page.keyboard.press('Control+y');
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 14, null, { timeout: 10_000 });
          await waitForStores(page, (s) =>
            s.lsSlots.some((x) => x.docs.some((d) => d.objects === 14)) &&
            s.idbSlots.some((x) => x.docs.some((d) => d.objects === 14)), '14 back in LS and IDB after Redo');

          page = await crashAndReopen(context);
          offered = await offeredCounts(page, true);
          assert(JSON.stringify(offered) === '[14]', `Expected [14] after Redo + crash, got ${JSON.stringify(offered)}`);
          return 'partial Undo offered 14; Undo->Redo offered 14';
        }));

      // 3. Multi-tab: Undo Tab A to clean while Tab B stays dirty -> storage shrinks to ONLY Tab B
      await step('Multi-tab Undo keeps other dirty tab and drops undone tab', 'Tab A (14) + Tab B (6) · Undo Tab A to 13 · crash',
        'Recovery offers only Tab B (6 objects), never undone Tab A', async () => withSession(async (context) => {
          let page = await context.newPage();
          page.on('dialog', (d) => d.accept().catch(() => {}));
          await openApp(page);
          await skipSetup(page);
          await page.setInputFiles('[data-testid="file-open-input"]', planPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(page, 200, 100, 40); // Tab A = 14
          await page.setInputFiles('[data-testid="file-open-input"]', planBPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 5, null, { timeout: 10_000 });
          await drawCircle(page, 200, 100, 30); // Tab B = 6
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.length === 2), '2 tabs in IDB');

          // Switch back to Tab A and Undo to clean (13)
          await page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: 'plan.f2d' }).first().click();
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });

          await waitForStores(page, (s) =>
            s.lsSlots.length === 1 && s.lsSlots[0].docs.length === 1 && s.lsSlots[0].docs[0].objects === 6 &&
            s.idbSlots.length === 1 && s.idbSlots[0].docs.length === 1 && s.idbSlots[0].docs[0].objects === 6,
            'only Tab B (6 objects) in LS and IDB');

          page = await crashAndReopen(context);
          const offered = await offeredCounts(page, true);
          assert(JSON.stringify(offered) === '[6]', `Expected only [6] after multi-tab Undo + crash, got ${JSON.stringify(offered)}`);
          return 'multi-tab shrank safely to [6]';
        }));

      // 4. Two windows with the same file: Undo in window 1 never deletes window 2's unsaved edit
      await step('Two windows with same file', 'Win 1 & Win 2 open plan.f2d · edit both · Undo Win 1 · crash both',
        'Only Win 2 unsaved edit is offered', async () => withSession(async (context) => {
          const p1 = await context.newPage();
          await openApp(p1);
          await skipSetup(p1);
          const p2 = await context.newPage();
          await openApp(p2);
          await skipSetup(p2);

          await p1.setInputFiles('[data-testid="file-open-input"]', planPath);
          await p1.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(p1, 200, 100, 40); // Win 1 = 14

          await p2.setInputFiles('[data-testid="file-open-input"]', planPath);
          await p2.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(p2, 250, 100, 25);
          await drawCircle(p2, 300, 100, 15); // Win 2 = 15

          await waitForStores(p1, (s) => s.idbSlots.length === 2, '2 window slots in IDB');

          await p1.bringToFront();
          await p1.keyboard.press('Control+z');
          await p1.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });

          await waitForStores(p1, (s) =>
            s.idbSlots.length === 1 && s.idbSlots[0].docs.some((d) => d.objects === 15),
            'only Win 2 (15 objects) remains in IDB');

          const next = await crashAndReopen(context);
          const offered = await offeredCounts(next, true);
          assert(JSON.stringify(offered) === '[15]', `Expected [15] from Win 2 only, got ${JSON.stringify(offered)}`);
          return 'Win 1 cleared cleanly; Win 2 (15 objects) survived crash';
        }));

      // 5. Drawing without a file: Undo to blank clears; Undo to 1 object updates copy to 1
      await step('Drawing without a file', 'New blank · draw 2 · Undo to 1 · reload · draw 1 · Undo to 0 · reload',
        '1 object offered when 1 remains; nothing offered when undone to blank', async () => withSession(async (context) => {
          let page = await context.newPage();
          page.on('dialog', (d) => d.accept().catch(() => {}));
          await openApp(page);
          await skipSetup(page);
          await page.getByTestId('ribbon-new').click();
          await waitRaf(page);
          await drawCircle(page, 0, 0, 20);
          await drawCircle(page, 60, 0, 20);
          assert(await entities(page) === 2, 'Expected 2 circles');
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.some((d) => d.objects === 2)), '2 objects in IDB');

          await page.keyboard.press('Control+z');
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 1, null, { timeout: 10_000 });
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.some((d) => d.objects === 1)), '1 object in IDB');

          await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
          await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
          let offered = await offeredCounts(page, true);
          assert(JSON.stringify(offered) === '[1]', `Expected [1] for unsaved drawing after 1 Undo, got ${JSON.stringify(offered)}`);

          // Discard and test draw 1 -> Undo to 0 -> reload -> nothing
          await rows(page).first().getByTestId('recovery-discard').click();
          await page.getByTestId('recovery-discard-confirm').click();
          await waitForStores(page, (s) => s.lsSlots.length === 0 && s.idbSlots.length === 0, 'cleared');
          await skipSetup(page);

          await page.getByTestId('ribbon-new').click();
          await waitRaf(page);
          await drawCircle(page, 0, 0, 20);
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.some((d) => d.objects === 1)), '1 object in IDB');
          await page.keyboard.press('Control+z');
          await waitForStores(page, (s) => s.lsSlots.length === 0 && s.idbSlots.length === 0, 'empty after Undo to blank');

          await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
          await waitForDesk2dReady(page, { requireTestHooks: true, timeoutMs: 60_000 });
          offered = await offeredCounts(page, false);
          assert(offered.length === 0, `Expected nothing after Undo to blank, got ${JSON.stringify(offered)}`);
          return 'unsaved drawing offered [1] at 1 object and [] at 0 objects';
        }));

      // 6. Full storage while shrinking multi-tab: previous copy is NEVER deleted before new copy succeeds
      await step('Full storage preserves previous copy on multi-tab Undo', 'Tab A (14) + Tab B (6) · fill both stores · Undo Tab A · crash',
        'Previous copy stays intact so Tab B is never lost', async () => withSession(async (context) => {
          let page = await context.newPage();
          page.on('dialog', (d) => d.accept().catch(() => {}));
          await openApp(page);
          await skipSetup(page);
          await page.setInputFiles('[data-testid="file-open-input"]', planPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 13, null, { timeout: 10_000 });
          await drawCircle(page, 200, 100, 40);
          await page.setInputFiles('[data-testid="file-open-input"]', planBPath);
          await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 5, null, { timeout: 10_000 });
          await drawCircle(page, 200, 100, 30);
          await waitForStores(page, (s) => s.idbSlots.some((x) => x.docs.length === 2), '2 tabs saved before full storage');

          // Simulate both localStorage and IndexedDB full
          await page.evaluate(() => {
            const origSet = Storage.prototype.setItem;
            Storage.prototype.setItem = function (k, v) {
              if (String(k).startsWith('free2dcad_autosave_inst_')) throw new DOMException('full', 'QuotaExceededError');
              return origSet.call(this, k, v);
            };
            IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); };
          });

          await page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: 'plan.f2d' }).first().click();
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await page.waitForTimeout(2500);

          const stores = await readStores(page);
          assert(stores.idbSlots.some((x) => x.docs.some((d) => d.objects === 6)),
            `Previous durable copy lost Tab B under full storage: ${JSON.stringify(stores)}`);

          page = await crashAndReopen(context);
          const offered = await offeredCounts(page, true);
          assert(offered.includes(6), `Tab B (6 objects) was lost after full-storage Undo + crash: ${JSON.stringify(offered)}`);
          return `previous copy preserved under full storage, offered ${JSON.stringify(offered)}`;
        }));

      // 7. Quick setup Shift+Tab as first key moves focus backward and does not close dialog
      await step('Quick setup Shift+Tab as first key', 'Fresh launch · Shift+Tab · Shift+Tab · other key · Escape',
        'Shift+Tab moves focus backward inside Quick setup; only Escape and buttons close it', async () => withSession(async (context) => {
          const page = await context.newPage();
          await openApp(page);
          const setup = page.locator('#quick-setup');
          await setup.waitFor({ timeout: 6000 });

          await page.keyboard.press('Shift+Tab');
          await waitRaf(page);
          assert(await setup.count() === 1, 'Shift+Tab as first key closed Quick setup');
          const firstFocus = await page.evaluate(() => {
            const box = document.getElementById('quick-setup');
            const el = document.activeElement;
            return {
              inside: Boolean(box && el && box.contains(el)),
              tag: el?.tagName ?? null,
              cls: el?.className ?? '',
              text: (el?.textContent || '').trim(),
            };
          });
          assert(firstFocus.inside, `Shift+Tab moved focus outside Quick setup: ${JSON.stringify(firstFocus)}`);
          assert(firstFocus.cls.includes('btn-primary'), `First Shift+Tab should focus last button (btn-primary), got ${JSON.stringify(firstFocus)}`);

          await page.keyboard.press('Shift+Tab');
          await waitRaf(page);
          const secondFocus = await page.evaluate(() => {
            const box = document.getElementById('quick-setup');
            const el = document.activeElement;
            return {
              inside: Boolean(box && el && box.contains(el)),
              cls: el?.className ?? '',
              text: (el?.textContent || '').trim(),
            };
          });
          assert(secondFocus.inside && secondFocus.cls.includes('btn-secondary'),
            `Second Shift+Tab did not move focus backward to Skip: ${JSON.stringify(secondFocus)}`);

          // Non-Escape keys must not close Quick setup even when focus is outside
          await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
          await page.keyboard.press('Shift');
          await page.keyboard.press('a');
          await waitRaf(page);
          assert(await setup.count() === 1, 'Non-Escape key closed Quick setup');

          // Escape closes Quick setup
          await page.keyboard.press('Escape');
          await setup.waitFor({ state: 'detached', timeout: 4000 });
          return `Shift+Tab wrapped to "${firstFocus.text}" then "${secondFocus.text}"; only Escape closed`;
        }));

      assert(failures.length === 0, `undo_recovery failures:\n- ${failures.join('\n- ')}`);
      return 'all undo recovery and Quick setup Shift+Tab checks passed';
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
