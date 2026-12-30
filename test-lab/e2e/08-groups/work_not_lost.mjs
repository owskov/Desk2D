// gns-gem-gendan-01: no drawing work may be lost. Every route into Save, Rename, Close, Undo/Redo and crash
// recovery is driven like a user (mouse, keyboard shortcut, command line) with two open tabs, and the drawing is
// counted before and after: objects, layers, dimensions and a coordinate fingerprint. Only the system Save dialog
// is simulated: it returns a file in this browser context's private storage (OPFS), which the browser really
// writes and reads. The renderer crash is a real Chromium renderer crash (CDP Page.crash), so no pagehide runs.
// Drawings are synthetic and made on the command line.
import fs from 'node:fs';
import path from 'node:path';
import { RUNS_DIR } from '../../harness/runner.mjs';

const ID_KEYS = new Set(['id', 'handle', 'ownerId', 'createdAt', 'modifiedAt', 'groupId', 'arrayId', 'sourceIds']);
const round = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
function canon(value) {
  if (Array.isArray(value)) return value.map(canon);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) if (!ID_KEYS.has(k)) out[k] = canon(value[k]);
    return out;
  }
  return round(value);
}
/** Objects, layers, dimensions and a coordinate fingerprint of a document (ids ignored). */
export function summarize(doc) {
  const entities = doc?.entities ?? [];
  const geo = entities.map((e) => JSON.stringify(canon(e))).sort();
  let h = 2166136261;
  for (const ch of geo.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const layers = (doc?.layers ?? []).map((l) => l.name).sort();
  const byLayer = {};
  for (const e of entities) { const n = e.layer ?? '?'; byLayer[n] = (byLayer[n] ?? 0) + 1; }
  return {
    objects: entities.length,
    layers: layers.length,
    layerNames: layers.join(','),
    dims: entities.filter((e) => /dim/i.test(String(e.type))).length,
    byLayer: JSON.stringify(byLayer),
    fp: h.toString(16),
  };
}
const same = (a, b) => ['objects', 'layers', 'dims', 'fp', 'byLayer'].every((k) => a[k] === b[k]);

export default {
  id: 'work_not_lost',
  title: 'No work lost: Save, Save As, Rename, Close, Undo/Redo chains and crash recovery with two tabs',
  commands: ['SAVE', 'QSAVE', 'RENAMEDWG', 'CLOSE', 'UNDO', 'REDO'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf } = ctx;
    const results = [];
    const note = (r) => { results.push(r); if (process.env.WORK_NOT_LOST_OUT) {
      console.error('[work_not_lost]', r.scenario, r.ok ? 'ok' : 'FAIL');
      fs.writeFileSync(process.env.WORK_NOT_LOST_OUT, JSON.stringify(results, null, 2));
    }
    return r; };
    const wanted = (name) => !process.env.WORK_NOT_LOST_ONLY || process.env.WORK_NOT_LOST_ONLY.split(',').includes(name);
    // Every flow runs even when an earlier one fails; the group fails at the end with the list.
    const step = async (feature, entry, mode, fn) => {
      if (!wanted(fn.name || '') && process.env.WORK_NOT_LOST_ONLY && !process.env.WORK_NOT_LOST_ONLY.split(',').some((k) => feature.toLowerCase().includes(k))) return;
      try { await recordStep(feature, entry, mode, fn); }
      catch (err) { note({ scenario: feature, ok: false, error: String(err?.message || err).split('\n')[0].slice(0, 300) }); }
    };

    const fresh = async () => {
      const opened = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
      const { page } = opened;
      page.setDefaultTimeout(8000);
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await installPicker(page);
      await installKeyLog(page);
      return opened;
    };
    /** The last keys, focus moves and form submits in the page, so a key that went astray can be told apart. */
    const installKeyLog = (page) => page.evaluate(() => {
      const log = (window.__workNotLostKeys = []);
      const name = (el) => !el ? '-' : el === document.body ? 'body'
        : `${el.tagName.toLowerCase()}${el.dataset?.testid ? `[${el.dataset.testid}]` : ''}`;
      const add = (rec) => { log.push({ t: Math.round(performance.now()), ...rec }); if (log.length > 60) log.shift(); };
      for (const type of ['keydown', 'keyup']) {
        window.addEventListener(type, (e) => {
          const rec = { type, key: e.key, target: name(e.target) };
          add(rec);
          // Read after every listener has run: was the key's default action (here: submit) cancelled?
          setTimeout(() => { rec.prevented = e.defaultPrevented; }, 0);
        }, true);
      }
      document.addEventListener('focusin', (e) => add({ type: 'focus', target: name(e.target) }), true);
      document.addEventListener('submit', (e) => add({ type: 'submit', target: name(e.target) }), true);
    });
    /**
     * A step that waits for a state the app never reached: say which step, what the page showed, and keep a
     * screenshot of that moment (the 8.G evidence only has the one taken when the context closes).
     */
    const stuckAt = async (page, stepName, extra = {}) => {
      let shot = null;
      try {
        fs.mkdirSync(RUNS_DIR, { recursive: true });
        shot = path.join(RUNS_DIR, `work_not_lost-${new Date().toISOString().replace(/[:.]/g, '-')}-${stepName.replace(/[^a-z0-9_-]/gi, '_')}.png`);
        await page.screenshot({ path: shot, timeout: 5000 });
      } catch { shot = null; }
      const seen = await page.evaluate(() => ({
        focus: document.activeElement === document.body ? 'body'
          : `${document.activeElement?.tagName.toLowerCase()}${document.activeElement?.dataset?.testid ? `[${document.activeElement.dataset.testid}]` : ''}`,
        dialogs: [...document.querySelectorAll('[role="dialog"], .modal-backdrop')].map((d) => d.getAttribute('data-testid') ?? d.className).slice(0, 6),
        keys: (window.__workNotLostKeys ?? []).slice(-16),
        logs: window.__DESK2D_TEST__?.getStateSummary().lastLogs?.slice(-4) ?? [],
      })).catch((e) => ({ error: String(e?.message || e).split('\n')[0] }));
      const info = { step: stepName, ...extra, ...seen, screenshot: shot && path.relative(RUNS_DIR, shot) };
      console.error(`[work_not_lost] waited in vain at ${stepName}: ${JSON.stringify(info)}`);
      return info;
    };
    const installPicker = (page) => page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async ({ suggestedName }) => {
          const root = await navigator.storage.getDirectory();
          window.__probePicked = [...(window.__probePicked ?? []), suggestedName];
          return root.getFileHandle(suggestedName, { create: true });
        },
      });
    });
    const state = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const activeDoc = async (page) => JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject())).document;
    const storedText = (page, name) => page.evaluate(async (n) => {
      const root = await navigator.storage.getDirectory();
      try { return await (await (await root.getFileHandle(n)).getFile()).text(); } catch { return null; }
    }, name);
    const storedDoc = async (page, name) => {
      const text = await storedText(page, name);
      if (text == null) return null;
      try { const j = JSON.parse(text); return j.document ?? j; } catch { return { entities: [], raw: text.length }; }
    };
    /**
     * Runs Package & Export and returns the file it wrote: a download, or the save picker's file once it is complete.
     * It used to wait 6 s for the download; under the load of a long full run that could pass with no file, and the
     * check failed without any wrong content (drop:package). A picker file is read only once it is complete.
     */
    const runPackage = async (page) => {
      const pickedBefore = (await page.evaluate(() => window.__probePicked ?? [])).length;
      const downloadP = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
      const pickedP = page.waitForFunction((n) => (window.__probePicked ?? []).length > n, pickedBefore, { timeout: 30000 }).catch(() => null);
      await page.getByTestId('package-run').click();
      // Whichever way the app saves: a download, or the save picker (then no download comes).
      const first = await Promise.race([downloadP.then((d) => (d ? 'download' : 'none')), pickedP.then(() => 'picker')]);
      const dl = first === 'download' ? await downloadP : null;
      if (dl) {
        try { const j = JSON.parse(fs.readFileSync(await dl.path(), 'utf8')); return { name: dl.suggestedFilename(), doc: j.document ?? j, via: 'download' }; }
        catch { return { name: dl.suggestedFilename(), doc: null, raw: true, via: 'download' }; }
      }
      const name = (await page.evaluate(() => window.__probePicked ?? [])).at(-1) ?? null;
      if (!name) return { name: null, doc: null, via: 'none' };
      let doc = null;
      for (let i = 0; i < 150; i++) {
        const text = await storedText(page, name);
        try { if (text) { const j = JSON.parse(text); doc = j.document ?? j; break; } } catch { /* still being written */ }
        await page.waitForTimeout(200);
      }
      return { name, doc, via: 'picker' };
    };
    const tab = (page, name) => page.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: name }).first();
    const activeName = (page) => page.locator('.cad-doc-tabs-scroll .doc-tab.active > span:first-child').innerText().then((n) => n.trim());
    const esc = async (page) => { await page.keyboard.press('Escape'); await waitRaf(page); };
    const cli = async (page, inputs) => { for (const i of inputs) await submitCli(page, i); await waitRaf(page); };

    /** Draw the reference content on the active tab: 3 layers (0, A<tag>, B<tag>), lines, a circle and a dimension. */
    const drawReference = async (page, tag, dx = 0) => {
      await cli(page, ['-LAYER', 'M', `A${tag}`, '']);
      await esc(page);
      await cli(page, ['LINE', `${dx},0`, `${dx + 100},50`, '']);
      await esc(page);
      await cli(page, ['CIRCLE', `${dx + 50},50`, '25']);
      await esc(page);
      await cli(page, ['-LAYER', 'M', `B${tag}`, '']);
      await esc(page);
      await cli(page, ['LINE', `${dx + 10},10`, `${dx + 20},10`, '']);
      await esc(page);
      await cli(page, ['DIMLINEAR', `${dx},0`, `${dx + 100},0`, `${dx + 50},-20`]);
      await esc(page);
    };
    /** New tab via the Ribbon, then the reference content, then Save As (Ctrl+Shift+S) as <name>.f2d. */
    const namedTab = async (page, name, tag, dx) => {
      await page.getByTestId('ribbon-new').click();
      await waitRaf(page);
      await drawReference(page, tag, dx);
      await page.getByTestId('cli-input').press('Control+Shift+s');
      await page.getByTestId('save-as-filename-input').fill(name);
      await page.getByTestId('save-as-fmt-f2d').click();
      await page.getByTestId('save-as-confirm-btn').click();
      await page.locator(`.doc-tab.active[title^="${name}.f2d"]:not([title*="*"])`).waitFor({ timeout: 8000 });
    };
    const addLine = async (page, x) => { await cli(page, ['LINE', `${x},200`, `${x + 5},205`, '']); await esc(page); };

    // ---------- 1. Save from every route on the second of two tabs ----------
    await step('Save from every route writes the active tab only', 'Ribbon Save · File menu Save · Ctrl+S · SAVE · QSAVE',
      'Two tabs, the active one saved', async () => {
        const { page, context, guards } = await fresh();
        try {
          await namedTab(page, 'Alpha', 'a', 0);
          await namedTab(page, 'Beta', 'b', 500);
          const routes = {
            ribbon: async () => page.getByTestId('ribbon-save').click(),
            fileMenu: async () => { await page.getByTestId('ribbon-file-menu').click(); await page.getByTestId('file-menu-save').click(); },
            ctrlS: async () => page.getByTestId('cli-input').press('Control+s'),
            SAVE: async () => submitCli(page, 'SAVE'),
            QSAVE: async () => submitCli(page, 'QSAVE'),
          };
          let x = 1000;
          const alphaSaved = summarize(await storedDoc(page, 'Alpha.f2d'));
          for (const [route, go] of Object.entries(routes)) {
            // Alpha gets an unsaved edit that must not leak into Beta's file; Beta gets the edit that must be saved.
            await tab(page, 'Alpha').click(); await waitRaf(page);
            await addLine(page, x); x += 10;
            const alphaBefore = summarize(await activeDoc(page));
            await tab(page, 'Beta').click(); await waitRaf(page);
            await addLine(page, x); x += 10;
            const betaBefore = summarize(await activeDoc(page));
            await go();
            const saved = await page.locator('.doc-tab.active[title^="Beta.f2d"]:not([title*="*"])').waitFor({ timeout: 6000 }).then(() => true, () => false);
            await waitRaf(page);
            const file = summarize(await storedDoc(page, 'Beta.f2d'));
            const alphaFile = summarize(await storedDoc(page, 'Alpha.f2d'));
            const alphaDirty = (await tab(page, 'Alpha').getAttribute('title')).includes('*');
            note({ scenario: `save:${route}`, active: await activeName(page), betaBefore, file, alphaBefore, alphaFile,
              ok: saved && same(file, betaBefore) && alphaDirty && same(alphaFile, alphaSaved) });
          }
          assert(!guards.telemetry.pageErrors.length, 'Unexpected runtime errors');
          return results.filter((r) => r.scenario.startsWith('save:')).map((r) => `${r.scenario}:${r.ok ? 'ok' : 'FAIL'} ${r.file.objects}/${r.betaBefore.objects}`).join(' · ');
        } finally { await context.close(); }
      });

    // ---------- 2. Rename from the menu and the command line ----------
    await step('Rename renames the active tab', 'File menu Rename · RENAMEDWG', 'Two tabs', async () => {
      const { page, context } = await fresh();
      try {
        await namedTab(page, 'Alpha', 'a', 0);
        await namedTab(page, 'Beta', 'b', 500);
        for (const [route, open] of [
          ['fileMenu', async () => { await page.getByTestId('ribbon-file-menu').click(); await page.getByTestId('file-menu-rename').click(); }],
          ['RENAMEDWG', async () => submitCli(page, 'RENAMEDWG')],
        ]) {
          // Rename Alpha from its own tab context menu first, so a remembered target tab exists.
          await tab(page, 'Beta').click(); await waitRaf(page);
          await open();
          const dialogBox = page.getByTestId('rename-drawing-dialog');
          const input = page.locator('.modal-dialog input[type="text"], [role="dialog"] input[type="text"]').first();
          await input.waitFor({ timeout: 4000 });
          // The dialog is ready when it has put the cursor in its name field itself, as a user sees it.
          const ready = await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'rename-drawing-input',
            null, { timeout: 4000 }).then(() => true, () => false);
          const notReady = ready ? null : await stuckAt(page, `rename:${route}:dialog-focus`);
          await input.fill(`Renamed-${route}`);
          await input.press('Enter');
          // Enter renames and closes the dialog. A dialog still open blocks the command line for every later step.
          const closed = await dialogBox.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
          const stuck = closed ? null : await stuckAt(page, `rename:${route}:closed-after-Enter`,
            { value: await input.inputValue({ timeout: 1000 }).catch(() => null) });
          if (!closed) await esc(page);
          await waitRaf(page);
          const names = (await page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()).map((n) => n.trim());
          note({ scenario: `rename:${route}`, names: names.join(','), ...(notReady ? { notReady } : {}), ...(stuck ? { stuck } : {}),
            ok: closed && names.some((n) => n.startsWith(`Renamed-${route}`)) && (await activeName(page)).startsWith(`Renamed-${route}`) });
          // Back to the original name for the next route.
          await submitCli(page, 'RENAMEDWG');
          const again = page.locator('.modal-dialog input[type="text"], [role="dialog"] input[type="text"]').first();
          await again.waitFor({ timeout: 4000 });
          await again.fill('Beta');
          await again.press('Enter');
          if (!await dialogBox.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false)) {
            note({ scenario: `rename:${route}:back`, ok: false, stuck: await stuckAt(page, `rename:${route}:back-closed-after-Enter`) });
            await esc(page);
          }
          await waitRaf(page);
        }
        return results.filter((r) => r.scenario.startsWith('rename:')).map((r) => `${r.scenario}:${r.ok ? 'ok' : 'FAIL'} [${r.names ?? ''}]`).join(' · ');
      } finally { await context.close(); }
    });

    // ---------- 3. Close with unsaved work ----------
    await step('Close with unsaved work keeps it until the user discards', 'Tab ✕ · CLOSE · Ctrl+W', 'Cancel, then Discard', async () => {
      const { page, context } = await fresh();
      try {
        await namedTab(page, 'Alpha', 'a', 0);
        await namedTab(page, 'Beta', 'b', 500);
        await addLine(page, 900);
        const betaBefore = summarize(await activeDoc(page));
        await tab(page, 'Alpha').click(); await waitRaf(page);
        const alphaBefore = summarize(await activeDoc(page));
        await tab(page, 'Beta').click(); await waitRaf(page);
        for (const [route, go] of [
          ['tabX', async () => tab(page, 'Beta').locator('.doc-tab-close').click()],
          ['CLOSE', async () => submitCli(page, 'CLOSE')],
        ]) {
          await go();
          await page.getByTestId('confirm-dialog-cancel').click();
          await waitRaf(page);
          const after = summarize(await activeDoc(page));
          note({ scenario: `close-cancel:${route}`, betaBefore, after, ok: same(after, betaBefore) && (await activeName(page)).startsWith('Beta') });
        }
        await submitCli(page, 'CLOSE');
        await page.getByTestId('confirm-dialog-confirm').click();
        await waitRaf(page);
        const left = summarize(await activeDoc(page));
        note({ scenario: 'close-discard', alphaBefore, left, ok: same(left, alphaBefore) && (await activeName(page)).startsWith('Alpha') });
        return results.filter((r) => r.scenario.startsWith('close')).map((r) => `${r.scenario}:${r.ok ? 'ok' : 'FAIL'}`).join(' · ');
      } finally { await context.close(); }
    });

    // ---------- 4. Long Undo / Redo chain ----------
    await step('70-step Undo/Redo chain returns exactly to both ends', 'Ctrl+Z / Ctrl+Y · UNDO / REDO', 'One tab of two', async () => {
      const { page, context } = await fresh();
      try {
        await namedTab(page, 'Alpha', 'a', 0);
        await namedTab(page, 'Beta', 'b', 500);
        const start = summarize(await activeDoc(page));
        const startUndo = (await state(page)).undoDepth;
        // Under the 80-step history limit (MAX_UNDO_HISTORY), so Undo all must reach the start exactly.
        const N = 70;
        for (let i = 0; i < N; i++) {
          if (i % 10 === 9) { await cli(page, ['-LAYER', 'M', `L${i}`, '']); await esc(page); }
          else if (i % 10 === 5) { await cli(page, ['CIRCLE', `${i * 3},300`, '2']); await esc(page); }
          else await addLine(page, i * 3);
        }
        const end = summarize(await activeDoc(page));
        const s1 = await state(page);
        for (let i = 0; i < N; i++) await page.getByTestId('cli-input').press('Control+z');
        await waitRaf(page);
        const undone = summarize(await activeDoc(page));
        const s2 = await state(page);
        for (let i = 0; i < N / 2; i++) await page.getByTestId('cli-input').press('Control+y');
        await waitRaf(page);
        const half = summarize(await activeDoc(page));
        // Save at the half-way point: the file must hold exactly what is shown.
        await page.getByTestId('cli-input').press('Control+s');
        await page.locator('.doc-tab.active[title^="Beta.f2d"]:not([title*="*"])').waitFor({ timeout: 6000 }).catch(() => {});
        const halfFile = summarize(await storedDoc(page, 'Beta.f2d'));
        for (let i = 0; i < N; i++) await submitCli(page, 'REDO');
        await waitRaf(page);
        const redone = summarize(await activeDoc(page));
        const s3 = await state(page);
        // Undo once after the save: the tab must show unsaved changes again.
        await submitCli(page, 'UNDO');
        await waitRaf(page);
        const dirtyAfterUndo = (await state(page)).dirty;
        note({ scenario: 'undo-redo', start, end, undone, half, halfFile, redone,
          depth: { startUndo, afterEdits: s1.undoDepth, afterUndo: s2.undoDepth, redoAfterUndo: s2.redoDepth, afterRedo: s3.undoDepth },
          dirtyAfterUndo,
          ok: same(undone, start) && same(redone, end) && same(halfFile, half) && dirtyAfterUndo });
        const r = results.at(-1);
        return `start ${start.objects}/${start.layers} → end ${end.objects}/${end.layers} → undo ${undone.objects}/${undone.layers} → redo ${redone.objects}/${redone.layers}; half ${half.objects}=file ${halfFile.objects}: ${r.ok ? 'ok' : 'FAIL'}`;
      } finally { await context.close(); }
    });

    // ---------- 5. Crash recovery with two dirty tabs ----------
    await step('Renderer crash with two unsaved tabs: Restore brings both back', 'File menu > Restore autosave', 'Real renderer crash', async () => {
      const { page, context } = await fresh();
      try {
        await namedTab(page, 'Alpha', 'a', 0);
        await addLine(page, 700);
        const alphaBefore = summarize(await activeDoc(page));
        await namedTab(page, 'Beta', 'b', 500);
        await addLine(page, 800);
        await addLine(page, 810);
        const betaBefore = summarize(await activeDoc(page));
        // Let the 1.5 s autosave debounce settle before the crash.
        await page.waitForTimeout(2500);
        const cdp = await context.newCDPSession(page);
        // Page.crash never answers (the renderer is gone): wait for the crash event instead.
        const crashed = page.waitForEvent('crash', { timeout: 10000 }).then(() => true, () => false);
        void cdp.send('Page.crash').catch(() => {});
        const didCrash = await crashed;
        const page2 = await context.newPage();
        page2.setDefaultTimeout(8000);
        await page2.goto(ctx.baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page2.waitForFunction(() => !!window.__DESK2D_TEST__, null, { timeout: 60000 });
        const setup = page2.locator('.quick-setup');
        if (await setup.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
          await setup.locator('.btn-secondary').click();
          await setup.waitFor({ state: 'detached', timeout: 4000 });
        }
        await page2.getByTestId('ribbon-file-menu').click();
        const offered = await page2.getByTestId('file-menu-restore-autosave').waitFor({ timeout: 4000 }).then(() => true, () => false);
        const restored = {};
        if (offered) {
          // gendan-besked-01: the File menu opens the list of unsaved drawings; "Restore all" brings them back.
          await page2.getByTestId('file-menu-restore-autosave').click();
          await page2.getByTestId('recovery-restore-all').click();
          await page2.waitForTimeout(800);
          const names = (await page2.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()).map((n) => n.trim());
          for (const n of names) {
            await page2.locator('.cad-doc-tabs-scroll .doc-tab', { hasText: n }).first().click();
            await page2.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            restored[n] = summarize(await activeDoc(page2));
          }
        }
        const find = (prefix) => Object.entries(restored).find(([n]) => n.replace(/^\d+\.\s*/, '').startsWith(prefix))?.[1];
        const a = find('Alpha'), b = find('Beta');
        note({ scenario: 'crash-recovery', didCrash, offered, alphaBefore, betaBefore, restored,
          ok: offered && !!a && !!b && same(a, alphaBefore) && same(b, betaBefore) });
        const r = results.at(-1);
        return `offered=${offered}; Alpha ${alphaBefore.objects}→${a?.objects}, Beta ${betaBefore.objects}→${b?.objects}: ${r.ok ? 'ok' : 'FAIL'}`;
      } finally { await context.close(); }
    });

    // ---------- 6. A file dropped on the window while a dialog is open ----------
    // Dropping a drawing (or opening one from Explorer) adds a tab and makes it active behind an open dialog.
    // The dialog must never act on that other drawing.
    const dropFile = (page, name, text) => page.evaluate(([n, t]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([t], n, { type: 'application/dxf' }));
      const target = document.querySelector('[role="dialog"]') ?? document.querySelector('.cad-app');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [name, text]);
    const gammaDxf = '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n7\n0\nENDSEC\n0\nEOF\n';
    const waitTabs = (page, n) => page.waitForFunction((c) => document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab').length === c, n, { timeout: 8000 });
    await step('A dialog never acts on a drawing dropped behind it', 'SAVEGIT · RENAMEDWG, then a file dropped on the window', 'Two tabs + drop', async () => {
      const { page, context } = await fresh();
      try {
        // The browser hands an installed app the files opened from Explorer through launchQueue.
        await context.addInitScript(() => {
          // Chromium has its own read-only launchQueue: replace it so the test can hand the app a file.
          Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer: (fn) => { window.__probeLaunch = fn; } } });
        });
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => !!window.__DESK2D_TEST__ && !!window.__probeLaunch, null, { timeout: 60000 });
        const setupAgain = page.locator('.quick-setup');
        if (await setupAgain.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
          await setupAgain.locator('.btn-secondary').click();
          await setupAgain.waitFor({ state: 'detached', timeout: 4000 });
        }
        await installPicker(page);
        await namedTab(page, 'Alpha', 'a', 0);
        await namedTab(page, 'Beta', 'b', 500);
        const betaBefore = summarize(await activeDoc(page));
        // a) Package & Export (stable .f2d for version control), opened on Beta.
        await submitCli(page, 'SAVEGIT');
        await page.getByTestId('package-file-name').waitFor();
        const nameBefore = await page.getByTestId('package-file-name').inputValue();
        await dropFile(page, 'Gamma.dxf', gammaDxf);
        await waitTabs(page, 3).catch(() => {});
        await waitRaf(page);
        const active = await activeName(page);
        const stillOpen = await page.getByTestId('package-file-name').isVisible().catch(() => false);
        let written = null, writtenName = null, via = null;
        if (stillOpen) {
          const out = await runPackage(page);
          writtenName = out.name;
          via = out.via;
          written = out.raw ? { raw: true } : out.doc ? summarize(out.doc) : null;
        }
        // What does the dialog's own written file hold: Beta (the drawing it was opened for) or the dropped one?
        const wrong = !!written && written.objects !== betaBefore.objects;
        note({ scenario: 'drop:package', nameBefore, activeAfterDrop: active, stillOpen, writtenName, via, written, betaBefore,
          ok: !wrong && (!stillOpen || (active.startsWith('Beta') && !!written && writtenName?.startsWith('Beta'))) });
        if (await page.locator('[role="dialog"]').first().isVisible().catch(() => false)) await esc(page);
        // b) Rename from the command line on Beta, a file dropped, then Enter.
        await tab(page, 'Beta').click(); await waitRaf(page);
        await submitCli(page, 'RENAMEDWG');
        const input = page.locator('.modal-dialog input[type="text"], [role="dialog"] input[type="text"]').first();
        await input.waitFor({ timeout: 4000 });
        await dropFile(page, 'Delta.dxf', gammaDxf.replace('40\n7', '40\n9'));
        await waitTabs(page, 4).catch(() => {});
        await waitRaf(page);
        const renameOpen = await input.isVisible().catch(() => false);
        if (renameOpen) { await input.fill('Renamed'); await input.press('Enter'); await waitRaf(page); }
        const names = (await page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()).map((n) => n.trim());
        note({ scenario: 'drop:rename', renameOpen, names: names.join(','),
          // Wrong: another drawing took the name while Beta kept its own.
          ok: !(names.some((n) => n.startsWith('Renamed')) && names.some((n) => n.startsWith('Beta'))) });

        // c) Opened from Explorer while the dialog is open (the app's launch queue, as an installed app gets it).
        // d) A large drawing still loading when the dialog opens, finishing behind it.
        // Beta was renamed in b); the dialog now belongs to that tab.
        const own = 'Renamed';
        const exportCheck = async (scenario, openBehind, settle, afterOpen = async () => {}) => {
          await tab(page, own).click(); await waitRaf(page);
          const before = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
          const pending = await openBehind();
          await submitCli(page, 'SAVEGIT');
          await page.getByTestId('package-file-name').waitFor();
          const openedFirst = (await page.locator('.cad-doc-tabs-scroll .doc-tab').count()) > before;
          await afterOpen();
          await settle(before + 1);
          await pending;
          await waitRaf(page);
          const activeNow = await activeName(page);
          const open = await page.getByTestId('package-file-name').isVisible().catch(() => false);
          let file = null, fileName = null, via = null;
          if (open) {
            const out = await runPackage(page);
            fileName = out.name;
            via = out.via;
            file = out.raw ? { raw: true } : out.doc ? summarize(out.doc) : null;
          }
          if (await page.locator('[role="dialog"]').first().isVisible().catch(() => false)) await esc(page);
          const betaNow = summarize(await (async () => { await tab(page, own).click(); await waitRaf(page); return activeDoc(page); })());
          note({ scenario, openedFirst, activeAfter: activeNow, stillOpen: open, fileName, via, file, beta: betaNow,
            // The other drawing must arrive after the dialog opened, or the flow proves nothing.
            ok: !openedFirst && (open && activeNow.startsWith(own) && !!file && same(file, betaNow) && fileName?.startsWith(own)) });
          if (await page.locator('[role="dialog"]').first().isVisible().catch(() => false)) await esc(page);
        };
        await exportCheck('drop:explorer', async () => {}, (n) => waitTabs(page, n).catch(() => {}), () => page.evaluate((t) => {
          window.__probeLaunch?.({ files: [{ getFile: async () => new File([t], 'Echo.dxf', { type: 'application/dxf' }) }] });
        }, gammaDxf));
        const big = (() => { const parts = ['0\nSECTION\n2\nENTITIES\n']; for (let i = 0; i < 450000; i++) parts.push(`0\nLINE\n8\n0\n10\n${i}\n20\n0\n11\n${i}\n21\n5\n`); parts.push('0\nENDSEC\n0\nEOF\n'); return parts.join(''); })();
        await exportCheck('drop:slow-open', async () => {
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name: 'Large.dxf', mimeType: 'application/dxf', buffer: Buffer.from(big) }]);
        }, async (n) => {
          const confirm = page.getByTestId('confirm-dialog-confirm');
          if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.click();
          await waitTabs(page, n).catch(() => {});
        });
        return results.filter((r) => r.scenario.startsWith('drop:')).map((r) => `${r.scenario}:${r.ok ? 'ok' : 'FAIL'}`).join(' · ');
      } finally { await context.close(); }
    });

    // ---------- 7. The Dimension Styles panel stays open across a tab switch ----------
    await step('Dimension Styles never writes one drawing\'s style into another', 'DIMSTYLE panel, then a click on another tab', 'Two tabs', async () => {
      const { page, context } = await fresh();
      try {
        await namedTab(page, 'Alpha', 'a', 0);
        await namedTab(page, 'Beta', 'b', 500);
        const betaStyle = (await activeDoc(page)).dimStyle;
        await tab(page, 'Alpha').click(); await waitRaf(page);
        await submitCli(page, 'DIMSTYLE');
        const height = page.locator('label', { hasText: 'Text Height' }).locator('input').first();
        await height.waitFor();
        await height.fill('7');
        await page.getByRole('button', { name: 'Save & Set Current DimStyle' }).click();
        await waitRaf(page);
        const alphaStyle = (await activeDoc(page)).dimStyle;
        // The panel stays open; the user switches to Beta and saves there.
        await tab(page, 'Beta').click(); await waitRaf(page);
        const shown = Number(await height.inputValue());
        await page.getByRole('button', { name: 'Save & Set Current DimStyle' }).click();
        await waitRaf(page);
        const betaAfter = (await activeDoc(page)).dimStyle;
        note({ scenario: 'styles:tab-switch', alphaTextHeight: alphaStyle.textHeight, betaBefore: betaStyle.textHeight,
          shownOnBeta: shown, betaAfter: betaAfter.textHeight,
          ok: alphaStyle.textHeight === 7 && shown === betaStyle.textHeight && betaAfter.textHeight === betaStyle.textHeight });
        const r = results.at(-1);
        return `Alpha ${r.alphaTextHeight}; Beta ${r.betaBefore} → shown ${r.shownOnBeta} → ${r.betaAfter}: ${r.ok ? 'ok' : 'FAIL'}`;
      } finally { await context.close(); }
    });

    // ---------- 8. A window that is meant for another tab stays on that tab ----------
    // The tab menu's Export PDF and a double-click on a tab switch tab and open the window in one step.
    // The window belongs to the tab it was opened for, so the guard must not jump back.
    await step('A window opened for another tab stays on that tab', 'Tab menu Export PDF · double-click Rename', 'Two tabs, the other one targeted', async () => {
      const { page, context } = await fresh();
      try {
        await namedTab(page, 'Alpha', 'a', 0);
        await namedTab(page, 'Beta', 'b', 500);
        const ids = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().activeTabId);
        const settle = async () => { await waitRaf(page); await page.waitForTimeout(300); await waitRaf(page); };
        await tab(page, 'Alpha').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Export PDF…' }).click();
        await settle();
        const pdf = await state(page);
        const pdfName = await activeName(page);
        await esc(page);
        await tab(page, 'Beta').click(); await waitRaf(page);
        await tab(page, 'Alpha').dblclick();
        await page.getByTestId('rename-drawing-dialog').waitFor();
        await settle();
        const ren = await state(page);
        const renName = await activeName(page);
        await page.getByTestId('rename-drawing-input').fill('AlphaNew');
        await page.getByTestId('rename-drawing-confirm-btn').click();
        await settle();
        const names = (await page.locator('.cad-doc-tabs-scroll .doc-tab > span:first-child').allTextContents()).map((n) => n.trim());
        note({ scenario: 'intended-tab', betaId: ids, pdf: { modal: pdf.openModal, active: pdfName }, rename: { modal: ren.openModal, active: renName }, names,
          ok: pdf.openModal === 'plot' && pdfName.startsWith('Alpha') && ren.openModal === 'renameDrawing' && renName.startsWith('Alpha')
            && names.some((n) => n.startsWith('AlphaNew')) && names.some((n) => n.startsWith('Beta')) });
        const r = results.at(-1);
        return `Export PDF → ${pdf.openModal} on ${pdfName}; Rename → ${ren.openModal} on ${renName}; tabs ${names.join(' | ')}: ${r.ok ? 'ok' : 'FAIL'}`;
      } finally { await context.close(); }
    });

    if (process.env.WORK_NOT_LOST_OUT) fs.writeFileSync(process.env.WORK_NOT_LOST_OUT, JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).map((r) => (r.error ? `${r.scenario} (${r.error})` : r.scenario));
    assert(failed.length === 0, `Work lost or wrong tab in: ${failed.join(', ')}`);
  },
};
