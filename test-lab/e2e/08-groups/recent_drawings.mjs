// seneste-filer-web: a user of the browser edition finds and opens yesterday's drawing again from the File menu and
// the Welcome card. Day 1 saves or opens a drawing, a reload is day 2. Without a file picker (as in Firefox) the line
// shows name, time and where it went and opens the local copy; with one (Edge, Chrome) it opens the file itself in one
// click, and a moved file never silently becomes an older copy. Remove one line, Clear list, a blocked database and a
// nearly full browser never break Save or Open, and the list never touches autosave. Repeated Ctrl+S of an unchanged
// drawing downloads nothing; a second download of one name says the browser may number it. Own templates appear under
// New from Template. Driven like a user (mouse, keyboard, command line); every drawing is synthetic.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const circleDxf = (r) => `0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n${r}\n0\nENDSEC\n0\nEOF\n`;

export default {
  id: 'recent_drawings',
  title: 'Recent Drawings in the browser: day 1 save/open, day 2 reopen from File menu and Welcome, local copy, moved file, Clear list, no repeat download, own templates',
  commands: ['OPEN', 'SAVE', 'NEW'],
  async run(ctx) {
    const { assert, submitCli, waitRaf } = ctx;
    const failures = [];
    const step = async (feature, entry, mode, fn) => {
      try { await ctx.recordStep(feature, entry, mode, fn); }
      catch (err) { failures.push(`${feature}: ${String(err?.message || err).split('\n')[0].slice(0, 300)}`); }
    };
    const guardsOf = new WeakMap();
    const open = async (init) => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      guardsOf.set(opened.page, opened.guards);
      if (init) {
        await opened.page.addInitScript(init);
        await reload(opened.page);
      }
      return opened;
    };
    const reload = async (page) => {
      guardsOf.get(page)?.setNextNativeDialogDecision('accept');
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__DESK2D_TEST__, null, { timeout: 60000 });
      await waitRaf(page);
    };
    const skipSetup = async (page) => {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.quick-actions .btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
    };
    const noPickers = (page) => page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
      Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
    });
    const activeDoc = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
    const activeName = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab.active > span:first-child').innerText().then((n) => n.trim());
    const drawLine = async (page, x) => {
      for (const input of ['LINE', `${x},0`, `${x + 40},0`, '']) await submitCli(page, input);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const ctrlS = (page) => page.getByTestId('cli-input').press('Control+s');
    const fileMenu = async (page) => {
      await page.getByTestId('ribbon-file-menu').click();
      await page.getByTestId('file-menu-dropdown').waitFor({ timeout: 4000 });
    };
    const closeMenu = async (page) => { await page.keyboard.press('Escape'); await waitRaf(page); };
    const notice = (page) => page.getByTestId('file-notice');
    const recentDbRows = (page) => page.evaluate(() => new Promise((resolve, reject) => {
      const req = indexedDB.open('desk2d_recent_files_v1');
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('entries')) { db.close(); return resolve([]); }
        const all = db.transaction('entries').objectStore('entries').getAll();
        all.onsuccess = () => {
          db.close();
          resolve(all.result.sort((a, b) => b.at - a.at).map(({ name, kind, copy }) => ({ name, kind, hasCopy: !!copy })));
        };
        all.onerror = () => { db.close(); reject(all.error); };
      };
      req.onerror = () => reject(req.error);
    }));
    const newest = Array.from({ length: 10 }, (_, i) => `fill-${11 - i}.dxf`);
    const checkLatestDrawings = (entries) => {
      const names = entries.map((entry) => entry.name);
      assert(names.length === newest.length && names.every((name, i) => name === newest[i]),
        `Expected the 10 newest drawings, got ${names.length}: ${names.join(', ')}`);
      const other = entries.filter((entry) => entry.kind !== 'drawing');
      assert(!other.length, `Expected 10 drawings, got ${names.length - other.length}. Wrong type: ${other.map((e) => `${e.name}=${e.kind}`).join(', ')}`);
      assert(!entries.some((entry) => entry.hasCopy), 'A local copy was stored despite limited space');
    };
    const checkShownDrawings = async (list, place, limit) => {
      const rows = list.getByTestId('recent-row').filter({ visible: true });
      const names = await rows.evaluateAll((items) => items.map((row) => {
        const labels = row.querySelectorAll('[data-testid="recent-row-name"]');
        return labels.length === 1 && labels[0].checkVisibility({ visibilityProperty: true, opacityProperty: true })
          ? labels[0].innerText : null;
      }));
      assert(names.length === limit && names.every((name, i) => name === newest[i]),
        `${place} expected the ${limit} newest drawings, got ${names.length}: ${JSON.stringify(names)}`);
    };
    const autosaveRows = (page) => page.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open('free2dcad_autosave_idb_v1');
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('slots')) { db.close(); return resolve([]); }
        const all = db.transaction('slots').objectStore('slots').getAll();
        all.onsuccess = () => { db.close(); resolve(all.result.map((r) => `${r.id}@${r.updatedAt}`).sort()); };
        all.onerror = () => { db.close(); resolve(null); };
      };
      req.onerror = () => resolve(null);
    }));
    const opfsWrite = (page, name, text) => page.evaluate(async ([n, t]) => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(n, { create: true });
      const w = await handle.createWritable();
      await w.write(t);
      await w.close();
    }, [name, text]);
    const noErrors = (page) => {
      const g = guardsOf.get(page);
      assert(!g.telemetry.pageErrors.length && !g.telemetry.consoleErrors.length,
        `Unexpected browser errors: ${JSON.stringify([...g.telemetry.pageErrors, ...g.telemetry.consoleErrors]).slice(0, 300)}`);
    };

    // ---------- Day 1 without a file picker: Ctrl+S downloads; day 2 finds it in Welcome and the File menu ----------
    await step('Day 2 without a file picker', 'Ctrl+S, reload, Welcome > Continue · File ▾ > Recent', 'Local copy opens in one click', async () => {
      const { page, context } = await open();
      try {
        await skipSetup(page);
        await noPickers(page);
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        await drawLine(page, 0);
        const name = await activeName(page);
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        const saved = download.suggestedFilename();
        await notice(page).waitFor({ timeout: 6000 });
        // Day 2.
        await reload(page);
        const welcome = page.locator('.quick-setup');
        await welcome.waitFor({ timeout: 6000 });
        const list = welcome.getByTestId('recent-drawings-welcome');
        await list.waitFor({ timeout: 6000 });
        assert(await welcome.getByTestId('settings-language-select').count() === 0, 'Day 2 shows Quick setup (language, units, statistics) again');
        const row = list.getByTestId('recent-row').first();
        assert((await row.getByTestId('recent-row-name').innerText()).trim() === saved, `Welcome does not show "${saved}"`);
        const meta = await row.getByTestId('recent-row-meta').innerText();
        assert(/download/i.test(meta) && /\d/.test(meta), `The line does not say when and where it was saved: "${meta}"`);
        assert(await row.getByTestId('recent-row-copy').count() === 1, 'The line does not say that a local copy is kept');
        assert(/local copy/i.test(await list.getByTestId('recent-copy-note').innerText()), 'Welcome does not say a local copy is kept in this browser');
        await row.click();
        await welcome.waitFor({ state: 'detached', timeout: 6000 });
        await page.waitForFunction((n) => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').trim().startsWith(n.replace(/\.f2d$/, '')), saved, { timeout: 8000 });
        const doc = await activeDoc(page);
        assert(doc.entities.length === 1 && doc.entities[0].type === 'line', `The reopened drawing is not the saved one (${doc.entities.length} objects)`);
        assert(/local copy/i.test(await notice(page).innerText()), 'Opening the local copy does not say so');
        await fileMenu(page);
        const menuList = page.getByTestId('recent-drawings-menu');
        assert(await menuList.isVisible(), 'File ▾ has no Recent Drawings');
        assert((await menuList.getByTestId('recent-row-name').first().innerText()).trim() === saved, 'File ▾ does not list the drawing');
        await closeMenu(page);
        noErrors(page);
        return `"${name}" downloaded as "${saved}", found on day 2 in Welcome and File ▾, reopened with 1 line from the local copy`;
      } finally { await context.close(); }
    });

    // ---------- Repeated Ctrl+S: no second download of an unchanged drawing; the message names the real file ----------
    await step('Repeated Ctrl+S', 'Ctrl+S · Ctrl+S · edit · Ctrl+S', 'No repeat download, numbered name explained', async () => {
      const { page, context } = await open();
      try {
        await skipSetup(page);
        await noPickers(page);
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        await drawLine(page, 0);
        const [first] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        const saved = first.suggestedFilename();
        await page.getByTestId('file-notice-download-verified').click().catch(() => {});
        await waitRaf(page);
        let again = null;
        page.once('download', (d) => { again = d; });
        await ctrlS(page);
        await page.waitForTimeout(1500);
        assert(!again, 'An unchanged drawing was downloaded again');
        const unchanged = await notice(page).innerText();
        assert(unchanged.includes(saved) && /no changes|not downloaded again/i.test(unchanged), `Ctrl+S without changes says: "${unchanged}"`);
        await drawLine(page, 100);
        const [second] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        const numbered = saved.replace(/\.f2d$/, ' (1).f2d');
        await page.waitForFunction((n) => (document.querySelector('[data-testid="file-notice"]')?.textContent ?? '').includes(n), numbered, { timeout: 5000 }).catch(() => {});
        const text = await notice(page).innerText();
        assert(text.includes(numbered), `The second download does not say the browser may name it "${numbered}": "${text}"`);
        noErrors(page);
        return `2nd Ctrl+S unchanged: no download ("${unchanged.slice(0, 80)}"); after an edit "${second.suggestedFilename()}" with the note "${numbered}"`;
      } finally { await context.close(); }
    });

    // ---------- Day 2 the user opens the older download of the same name: Desk2D says a newer copy exists ----------
    await step('Older file opened', 'Ctrl+S · edit · Ctrl+S · reload · Open (older file)', 'Newer copy offered, never silent', async () => {
      const { page, context } = await open();
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-recent-'));
      try {
        await skipSetup(page);
        await noPickers(page);
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        await drawLine(page, 0);
        const [first] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        const name = first.suggestedFilename();
        const older = path.join(tmp, name);
        await first.saveAs(older);
        await drawLine(page, 100);
        await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        // The first download is from an hour ago.
        const past = new Date(Date.now() - 3600_000);
        fs.utimesSync(older, past, past);
        await reload(page);
        await skipSetup(page);
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles(older);
        const newer = page.getByTestId('recent-newer');
        await newer.waitFor({ timeout: 8000 });
        const said = await newer.innerText();
        assert(said.includes(name) && /newer/i.test(said), `Opening the older file does not say a newer one exists: "${said}"`);
        assert((await activeDoc(page)).entities.length === 1, 'The older file was not opened as chosen');
        await newer.getByTestId('recent-newer-open').click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 2, null, { timeout: 8000 });
        assert(/local copy/i.test(await notice(page).innerText()), 'Opening the newer copy does not say it is the local copy');
        noErrors(page);
        return `older "${name}" (1 line) opened on day 2: told that a newer copy exists; one click opened it (2 lines)`;
      } finally {
        await context.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    // ---------- With a file picker: one click opens the file itself; a moved file asks first ----------
    await step('Day 2 with a file picker', 'Open (picker), reload, Welcome > Continue · File ▾ > Recent', 'File itself, moved file asks', async () => {
      const { page, context } = await open(() => {
        // The browser's own Open dialog returns files in this context's private storage (OPFS), read for real.
        window.showOpenFilePicker = async () => {
          const root = await navigator.storage.getDirectory();
          return Promise.all((window.__pick ?? []).map((n) => root.getFileHandle(n)));
        };
      });
      try {
        await skipSetup(page);
        await opfsWrite(page, 'plate.dxf', circleDxf(10));
        await page.evaluate(() => { window.__pick = ['plate.dxf']; });
        await page.getByTestId('ribbon-open').click();
        await page.waitForFunction(() => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').includes('plate'), null, { timeout: 8000 });
        // The file changes on disk before day 2: the list must open the file, not the copy.
        await opfsWrite(page, 'plate.dxf', circleDxf(20));
        await reload(page);
        const welcome = page.locator('.quick-setup');
        const row = welcome.getByTestId('recent-drawings-welcome').getByTestId('recent-row').first();
        await row.waitFor({ timeout: 6000 });
        assert((await row.getByTestId('recent-row-name').innerText()).trim() === 'plate.dxf', 'Welcome does not list plate.dxf');
        await row.click();
        await page.waitForFunction(() => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').includes('plate'), null, { timeout: 8000 });
        const doc = await activeDoc(page);
        assert(doc.entities[0]?.radius === 20, `Opened an old copy instead of the file on disk (radius ${doc.entities[0]?.radius})`);
        // The drawing is closed and the file moved away: one click says so and offers a way on, never a silent older copy.
        await fileMenu(page);
        await page.getByTestId('file-menu-close').click();
        await waitRaf(page);
        await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('plate.dxf'));
        const tabs = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
        await fileMenu(page);
        await page.getByTestId('recent-drawings-menu').getByTestId('recent-row').first().click();
        const problem = page.getByTestId('recent-problem');
        await problem.waitFor({ timeout: 6000 });
        const said = await problem.innerText();
        assert(/plate\.dxf/.test(said) && /moved|deleted/i.test(said), `The moved file is not explained: "${said}"`);
        assert(await page.locator('.cad-doc-tabs-scroll .doc-tab').count() === tabs, 'Something was opened without asking');
        assert(await problem.getByTestId('recent-problem-find').isVisible(), 'No way to find the file (Open Files…)');
        const copyBtn = problem.getByTestId('recent-problem-copy');
        assert(/\d/.test(await copyBtn.innerText()), 'The local copy offer has no time');
        await copyBtn.click();
        await page.waitForFunction(() => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').includes('plate'), null, { timeout: 8000 });
        assert((await activeDoc(page)).entities[0]?.radius === 20, 'The local copy is not the last version opened');
        assert(/local copy/i.test(await notice(page).innerText()), 'Opening the local copy does not say so');
        noErrors(page);
        return 'opened plate.dxf through the picker; day 2 one click read the changed file (r=20); after it was moved the user was asked and chose the local copy';
      } finally { await context.close(); }
    });

    // ---------- Remove one line, Clear list: lines and local copies are deleted ----------
    await step('Remove and Clear list', 'File ▾ > Recent > × · Clear list', 'Lines and copies deleted', async () => {
      const { page, context } = await open();
      try {
        await skipSetup(page);
        await noPickers(page);
        for (const [name, r] of [['a.dxf', 5], ['b.dxf', 6], ['c.dxf', 7]]) {
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name, mimeType: 'application/dxf', buffer: Buffer.from(circleDxf(r)) }]);
          await page.waitForFunction((n) => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').includes(n), name.replace('.dxf', ''), { timeout: 8000 });
        }
        await fileMenu(page);
        const menuList = page.getByTestId('recent-drawings-menu');
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="recent-drawings-menu"] [data-testid="recent-row"]').length === 3, null, { timeout: 6000 });
        await menuList.getByTestId('recent-row-remove').first().click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="recent-drawings-menu"] [data-testid="recent-row"]').length === 2, null, { timeout: 6000 });
        assert((await recentDbRows(page)).length === 2, 'Removing a line did not delete it from the browser');
        await menuList.getByTestId('recent-clear').click();
        await page.getByTestId('recent-clear-confirm').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="recent-drawings-menu"]'), null, { timeout: 6000 });
        assert((await recentDbRows(page)).length === 0, 'Clear list left lines or copies in the browser');
        await closeMenu(page);
        await reload(page);
        assert(await page.getByTestId('recent-drawings-welcome').count() === 0, 'An empty list is shown on Welcome');
        noErrors(page);
        return '3 opened files listed; × removed one line, Clear list removed the rest and their copies (0 rows in the browser)';
      } finally { await context.close(); }
    });

    // ---------- A private window or a full browser: Save and Open still work; autosave is untouched ----------
    await step('Blocked storage', 'Ctrl+S · Open with the database blocked and storage full', 'Save and Open work', async () => {
      const { page, context } = await open(() => {
        const real = indexedDB.open.bind(indexedDB);
        indexedDB.open = (name, v) => {
          if (name === 'desk2d_recent_files_v1') throw new DOMException('blocked', 'InvalidStateError');
          return real(name, v);
        };
      });
      try {
        await skipSetup(page);
        await noPickers(page);
        await drawLine(page, 0);
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name: 'blocked.dxf', mimeType: 'application/dxf', buffer: Buffer.from(circleDxf(3)) }]);
        await page.waitForFunction(() => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').includes('blocked'), null, { timeout: 8000 });
        await fileMenu(page);
        assert(await page.getByTestId('recent-drawings-menu').count() === 0, 'A list was shown although the browser keeps none');
        await closeMenu(page);
        noErrors(page);
        return `saved "${download.suggestedFilename()}" and opened blocked.dxf with the database blocked`;
      } finally { await context.close(); }
    });

    await step('Full browser and autosave', 'Ctrl+S with little space left · F5 with unsaved work', 'No copy, autosave untouched', async () => {
      const { page, context } = await open(() => {
        navigator.storage.estimate = async () => ({ quota: 120 * 1024 * 1024, usage: 100 * 1024 * 1024 });
      });
      try {
        await skipSetup(page);
        await noPickers(page);
        await drawLine(page, 0);
        await page.waitForTimeout(2500);
        const before = await autosaveRows(page);
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), ctrlS(page)]);
        const saved = download.suggestedFilename();
        // Fill the list with more drawings than it keeps.
        for (let i = 0; i < 12; i++) {
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name: `fill-${i}.dxf`, mimeType: 'application/dxf', buffer: Buffer.from(circleDxf(i + 1)) }]);
          await page.waitForFunction((n) => (document.querySelector('.cad-doc-tabs-scroll .doc-tab.active > span')?.textContent ?? '').includes(n), `fill-${i}`, { timeout: 8000 });
        }
        // The tab opens before the separate insert and eviction transactions finish.
        // The File menu receives the new list only after both have committed.
        await fileMenu(page);
        await page.waitForFunction(() => {
          const first = document.querySelector('[data-testid="recent-drawings-menu"] [data-testid="recent-row-name"]');
          return first?.textContent === 'fill-11.dxf';
        }, null, { timeout: 6000 });
        checkLatestDrawings(await recentDbRows(page));
        await checkShownDrawings(page.getByTestId('recent-drawings-menu'), 'File menu', 8);
        await closeMenu(page);
        // Unsaved work, then F5: crash recovery is still offered next to the list.
        await drawLine(page, 200);
        await page.waitForTimeout(2500);
        const during = await autosaveRows(page);
        assert(Array.isArray(during) && during.length >= (before?.length ?? 0), 'Autosave lost rows while the list was filled');
        await reload(page);
        const welcome = page.locator('.quick-setup');
        await welcome.getByTestId('recovery-section').waitFor({ timeout: 8000 });
        await welcome.getByTestId('recent-drawings-welcome').waitFor({ timeout: 6000 });
        const rows = welcome.getByTestId('recent-drawings-welcome').getByTestId('recent-row');
        assert(await rows.count() > 0, 'Welcome shows no lines after F5');
        assert(await welcome.getByTestId('recent-row-copy').count() === 0, 'A local copy was kept although the browser has little space left');
        checkLatestDrawings(await recentDbRows(page));
        await checkShownDrawings(welcome.getByTestId('recent-drawings-welcome'), 'Welcome', 5);
        const target = welcome.getByTestId('recovery-row').filter({ hasText: 'fill-11.dxf' });
        await target.waitFor({ timeout: 8000 });
        const restoreOne = target.getByTestId('recovery-restore-one');
        if (await restoreOne.count()) await restoreOne.click();
        else await welcome.getByTestId('recovery-restore-all').click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.length === 2,
          null, { timeout: 8000 });
        const { entities } = await activeDoc(page);
        assert(entities.length === 2, `Expected two restored objects, got ${entities.length}`);
        assert(entities.some((e) => e.type === 'circle' && e.center?.x === 0 && e.center?.y === 0 && e.radius === 12),
          'Restore lost the opened circle at (0, 0) with radius 12');
        assert(entities.some((e) => e.type === 'line' && e.p1.x === 200 && e.p1.y === 0 && e.p2.x === 240 && e.p2.y === 0),
          'Restore lost the unsaved line');
        noErrors(page);
        return `little space: 10 newest drawings without copies before and after F5; circle and unsaved line restored (${during.length} autosave rows)`;
      } finally { await context.close(); }
    });

    // ---------- Own templates under New from Template ----------
    await step('Own templates', 'File ▾ > Save as Template · reload · File ▾ > New from Template', 'Template listed and used', async () => {
      const { page, context } = await open();
      try {
        await skipSetup(page);
        await noPickers(page);
        await page.getByTestId('ribbon-new').click();
        await waitRaf(page);
        // A template keeps settings and layers, not drawn objects: give it a layer of its own.
        await page.getByPlaceholder('New layer name...').fill('FIRMA-A3');
        await page.getByTestId('layer-add-btn').and(page.getByRole('button', { name: '+ Add', exact: true })).click();
        await waitRaf(page);
        await fileMenu(page);
        await page.getByTestId('file-menu-save-template').click();
        const dialog = page.locator('.modal-card');
        await dialog.waitFor({ timeout: 5000 });
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 8000, predicate: (d) => /\.dwt$/i.test(d.suggestedFilename()) }),
          dialog.locator('.btn-primary').click(),
        ]);
        const tpl = download.suggestedFilename();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        await reload(page);
        await skipSetup(page);
        await fileMenu(page);
        await page.getByTestId('file-menu-new-from-template').click();
        const mine = page.getByTestId('file-menu-my-templates');
        await mine.waitFor({ timeout: 6000 });
        const item = mine.getByTestId('my-template-row').filter({ hasText: tpl }).first();
        assert(await item.count() === 1, `New from Template does not list "${tpl}"`);
        await item.click();
        await page.waitForFunction(() => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.layers.some((l) => l.name === 'FIRMA-A3'), null, { timeout: 8000 }).catch(() => {});
        const doc = await activeDoc(page);
        assert(doc.layers.some((l) => l.name === 'FIRMA-A3'), `The new drawing from "${tpl}" does not have the template's layer FIRMA-A3`);
        noErrors(page);
        return `"${tpl}" saved, listed under New from Template on day 2, and a new drawing made from it (layer FIRMA-A3)`;
      } finally { await context.close(); }
    });

    assert(!failures.length, failures.join('\n'));
  },
};
