// grupper-lagtilstande-gem-01: a group made with the Ribbon's Group button still selects as one after saving as DXF
// or DWG, closing and opening the file again, twice. A saved layer state is kept in DXF, and before a DWG save the
// question names it, because DWG files from Desk2D do not hold layer states.
// Only the system Save dialog is simulated: it returns a file in this browser context's private storage (OPFS),
// which the browser writes and reads for real. The drawing is drawn here (synthetic).
import { waitForPageCondition } from '../../harness/browser.mjs';
import { localTestOrigin } from '../../../website/tools/local-cookie-check.mjs';

// Runs in the fresh workflow page. Only the test holds the controller and directory.
// Latch violations even when the app catches an exception and carries on.
async function observeSaves({ origin, warning }) {
  let failed = false;
  const check = (ok = true) => {
    if (failed || location.origin !== origin || !ok) {
      failed = true;
      throw new Error('Unexpected save activity or test origin');
    }
  };
  check(window === window.top);
  const root = await navigator.storage.getDirectory();
  const id = crypto.randomUUID();
  check();
  const unused = await root.getDirectoryHandle(id).then(() => false, (err) => err.name === 'NotFoundError');
  check(unused);
  const dir = await root.getDirectoryHandle(id, { create: true });
  check(dir.name === id);
  const saved = new Map();
  let expected = null;
  let pending = null;
  let armed = false;
  let copy = null;
  // The app has no reason to open the OPFS root, or write a previously saved handle.
  Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: async () => check(false) });
  const create = FileSystemFileHandle.prototype.createWritable;
  FileSystemFileHandle.prototype.createWritable = async function (...args) {
    check(pending?.handle === this && !pending.writing);
    const save = pending;
    save.writing = true;
    const writer = await create.apply(this, args);
    const write = writer.write.bind(writer);
    writer.write = async (blob) => {
      check(pending === save && !save.blob && blob instanceof Blob);
      save.blob = blob;
      return write(blob);
    };
    return writer;
  };
  Object.defineProperty(window, 'showSaveFilePicker', {
    value: async (options) => {
      check(expected !== null && options?.suggestedName === expected);
      const name = expected;
      expected = null;
      pending = { name };
      // OPFS has no exclusive create. Require a fresh context and refuse any
      // existing file, including one introduced after the directory check.
      const absent = await dir.getFileHandle(name).then(() => false, (err) => err.name === 'NotFoundError');
      check(absent);
      const handle = await dir.getFileHandle(name, { create: true });
      check(handle.name === name);
      const path = await dir.resolve(handle);
      check(path?.length === 1 && path[0] === name);
      check((await handle.getFile()).size === 0);
      pending.handle = handle;
      return handle;
    },
  });
  // Sample in the page itself. The notice can legitimately appear after the
  // link click but before the runner receives the download event.
  const copyNoticePresent = () =>
    (document.querySelector('[data-testid="file-notice"]')?.textContent ?? '').replace(/\s+/g, ' ').includes(warning);
  // Only a blob URL created after the actual confirmation can back the Ribbon copy.
  const createURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = createURL(blob);
    if (copy && !copy.url && blob instanceof Blob) copy.blobs.set(url, blob);
    return url;
  };
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[download]');
    if (!link) return;
    if (failed || !copy || copy.url || link.download !== 'confirmed-state_export.dwg' || !copy.blobs.has(link.href)
        || !link.href.startsWith(`blob:${origin}/`) || location.origin !== origin || copyNoticePresent()) {
      event.preventDefault();
      check(false);
    }
    copy.url = link.href;
    // Signal the runner during capture, before the link's default action.
    window.__groupCopyLink();
  }, true);
  const ownFile = async (handle) => {
    check();
    const file = await handle.getFile();
    check(file.name === handle.name);
    return file;
  };
  const read = async (handle) => new Uint8Array(await (await ownFile(handle)).arrayBuffer());
  const idle = () => check(!armed && !expected && !pending && !copy);
  return {
    arm(button, name) {
      idle();
      armed = true;
      button.addEventListener('click', (event) => {
        check(armed && event.isTrusted && event.currentTarget === button);
        armed = false;
        if (name === null) {
          check(!copyNoticePresent());
          copy = { blobs: new Map() };
        } else {
          check(/^(?:grouped-dxf-[12]\.dxf|grouped-dwg-[12]\.dwg|with-state\.(?:dwg|dxf))$/.test(name) && !saved.has(name));
          expected = name;
        }
      }, { capture: true, once: true });
    },
    async ready() {
      check();
      return !!pending?.writing && (await ownFile(pending.handle)).size > 0;
    },
    async finish(name) {
      check(!!pending?.blob && pending.name === name);
      const bytes = await read(pending.handle);
      const written = new Uint8Array(await pending.blob.arrayBuffer());
      check(bytes.length > 0 && bytes.length === written.length && bytes.every((b, i) => b === written[i]));
      saved.set(name, { handle: pending.handle, bytes });
      pending = null;
      return Array.from(bytes);
    },
    async unchanged() {
      idle();
      check(saved.size === 6);
      for (const { handle, bytes } of saved.values()) {
        const now = await read(handle);
        check(now.length === bytes.length && now.every((b, i) => b === bytes[i]));
      }
      idle();
    },
    async takeCopy(url) {
      check(!!copy?.url && copy.url === url);
      const bytes = new Uint8Array(await copy.blobs.get(url).arrayBuffer());
      check(bytes.length > 0);
      copy = null;
      return Array.from(bytes);
    },
  };
}

export default {
  id: 'group_save_reopen',
  title: 'Group → save as DXF/DWG → reopen twice keeps the group; a layer state is kept in DXF and named before a DWG save',
  commands: ['GROUP', 'SAVEAS', 'OPEN', 'LAYER', 'DWGOUT'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const origin = localTestOrigin(ctx.baseUrl);
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    try {
      let downloads = 0;
      let links = 0;
      let outOfOrder = false;
      await page.exposeBinding('__groupCopyLink', ({ frame }) => {
        if (frame !== page.mainFrame() || downloads || links) outOfOrder = true;
        links++;
      });
      page.on('download', () => {
        if (links !== 1 || downloads) outOfOrder = true;
        downloads++;
      });
      const warning = 'The layer state "Plan A" is not kept in the DWG file.';
      const saves = await page.evaluateHandle(observeSaves, { origin, warning });
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const clickWorld = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const clearSelection = async () => {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
      };
      const question = page.getByTestId('confirm-dialog');
      const confirm = page.getByTestId('confirm-dialog-secondary');
      const arm = (button, file) => button.evaluate((el, [s, name]) => s.arm(el, name), [saves, file]);
      const saveAs = async (name, fmt) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${fmt}`).click();
        const save = page.getByTestId('save-as-confirm-btn');
        if (name !== 'with-state' || fmt !== 'dwg') await arm(save, `${name}.${fmt}`);
        await save.click();
      };
      const savedTab = (file) => page.locator(`.doc-tab.active[title^="${file}"]:not([title*="*"])`).waitFor({ timeout: 10000 });
      const checkReceipt = async (expected) => {
        const receipt = page.getByTestId('command-outcome-bar').locator('.command-outcome-summary');
        await receipt.waitFor({ state: 'visible', timeout: 8000 });
        assert(await receipt.innerText() === expected, `Expected receipt: ${expected}`);
        assert((await summary()).lastLogs.at(-1) === expected, `Expected history: ${expected}`);
      };
      const storedBytes = (file) => saves.evaluate((s, name) => s.finish(name), file);
      // Mouse: Quick Access "Open", then the system file picker (Playwright fills it). A new name, so it opens in a new tab.
      const reopen = async (bytes, name) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n),
          name, { timeout: 15000 });
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 3, null, { timeout: 8000 });
        await waitRaf(page);
      };
      /** A click on one grouped line selects both lines; a click on the circle selects only the circle. */
      const groupSelectsAsOne = async (where) => {
        await clickWorld(20, 0);
        const doc = await getActiveDoc(page);
        const ids = (await summary()).selectionIds;
        const lines = doc.entities.filter((e) => e.type === 'line');
        assert(ids.length === 2 && lines.every((l) => ids.includes(l.id)),
          `${where}: a click on a grouped line must select both lines, selected ${ids.length}`);
        const groups = Object.values(doc.groups ?? {});
        assert(lines[0].groupId && lines[0].groupId === lines[1].groupId, `${where}: the lines lost their group`);
        assert(!doc.entities.find((e) => e.type === 'circle').groupId, `${where}: the circle must stay outside the group`);
        await clearSelection();
        await clickWorld(90, 0);
        assert((await summary()).selectionIds.length === 1, `${where}: a click on the circle must select only the circle`);
        await clearSelection();
        return groups.map((g) => g.name).join(', ');
      };

      await recordStep('Group two lines', 'Home > Group (noun-first, mouse)', 'Both lines get one group', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '40,0', '', 'LINE', '0,10', '40,10', '', 'CIRCLE', '85,0', '5']) await submitCli(page, input);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 3, null, { timeout: 5000 });
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);
        await clickWorld(20, 0);
        await clickWorld(20, 10);
        assert((await summary()).selectionIds.length === 2, 'Two clicks must select both lines');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Group$/i);
        await page.waitForFunction(() => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          const lines = d.entities.filter((e) => e.type === 'line');
          return lines.length === 2 && lines[0].groupId && lines[0].groupId === lines[1].groupId;
        }, null, { timeout: 5000 });
        await clearSelection();
        return `Grouped: ${await groupSelectsAsOne('Before saving')}`;
      });

      // The tab with the original drawing, to come back to.
      // Its title changes with each Save As; new tabs open to its right, so its place stays.
      const originalAt = await page.locator('.doc-tab').evaluateAll((tabs) => tabs.findIndex((t) => t.classList.contains('active')));
      const originalTab = () => page.locator('.doc-tab').nth(originalAt);
      for (const fmt of ['dxf', 'dwg']) {
        await recordStep(`Group survives ${fmt.toUpperCase()} save and reopen twice`, `Save As (${fmt.toUpperCase()}) > Open > click a line, twice`,
          'One click selects the whole group after each reopen', async () => {
            await originalTab().click();
            const seen = [];
            // Round 1 saves the drawing, round 2 the drawing reopened from that file.
            for (const round of [1, 2]) {
              const file = `grouped-${fmt}-${round}.${fmt}`;
              await saveAs(file.replace(/\.\w+$/, ''), fmt);
              // Nothing is lost for this drawing, so a DWG save asks nothing.
              assert(!(await question.isVisible().catch(() => false)), `Saving the grouped drawing as ${fmt} must not ask anything`);
              await savedTab(file);
              const bytes = await storedBytes(file);
              if (fmt === 'dxf') {
                const text = Buffer.from(bytes).toString('utf8');
                assert(/\nAcDbGroup\r?\n/.test(text) && /\nACAD_GROUP\r?\n/.test(text), 'The DXF must hold a GROUP object');
              }
              await reopen(bytes, `reopened-${fmt}-${round}.${fmt}`);
              seen.push(await groupSelectsAsOne(`${fmt.toUpperCase()} reopen ${round}`));
            }
            assert(guards.telemetry.pageErrors.length === 0, 'Page errors');
            return `Groups after each reopen: ${seen.join(' | ')}`;
          });
      }

      let stateBytes;
      await recordStep('Layer state in DXF and before a DWG save', 'LAYER > Layer States > Save; Save As DWG; Save As DXF > Open',
        'DWG question names the state; DXF keeps it', async () => {
          await originalTab().click();
          await submitCli(page, 'LAYER');
          const manager = page.getByTestId('layer-manager');
          await manager.waitFor({ timeout: 5000 });
          if (!(await page.getByTestId('layer-state-name-input').isVisible().catch(() => false))) await page.getByTestId('layer-states-toggle').click();
          await page.getByTestId('layer-state-name-input').fill('Plan A');
          await page.getByTestId('layer-state-save-btn').click();
          await page.getByTestId('layer-state-Plan A').waitFor({ timeout: 4000 });
          await saveAs('with-state', 'dwg');
          await question.waitFor({ timeout: 6000 });
          const asked = (await question.innerText()).replace(/\s+/g, ' ');
          assert(asked.includes('The layer state "Plan A" is not kept in the DWG file. DXF and .f2d keep it.'),
            `The DWG question must name the layer state, got "${asked.slice(0, 300)}"`);
          assert(!/group/i.test(asked) && !/metadata/i.test(asked), `The DWG question must not mention groups or metadata: "${asked.slice(0, 300)}"`);
          await arm(confirm, 'with-state.dwg');
          await confirm.click();
          // The DWG lacks the layer state: it is written as a copy and the tab stays marked unsaved.
          await waitForPageCondition(page, (s) => s.ready(), saves, { timeout: 10000 });
          const titled = await page.locator('.doc-tab.active').getAttribute('title');
          assert(titled.includes('*'), `A DWG copy without the layer state must keep the tab marked unsaved, got "${titled}"`);
          assert((await storedBytes('with-state.dwg')).length > 0, 'Save as DWG must write the DWG file');
          await checkReceipt('Saved "with-state.dwg" (DWG R2000 (AC1015)).');
          await saveAs('with-state', 'dxf');
          await savedTab('with-state.dxf');
          stateBytes = await storedBytes('with-state.dxf');
          await reopen(stateBytes, 'reopened-state.dxf');
          const states = ((await getActiveDoc(page)).layerStates ?? []).map((s) => s.name);
          assert(JSON.stringify(states) === JSON.stringify(['Plan A']), `The reopened DXF must keep the layer state, got ${JSON.stringify(states)}`);
          await groupSelectsAsOne('DXF reopen with layer state');
          return `Asked: "${asked.slice(0, 120)}…"; reopened DXF states ${states.join(', ')}`;
        });

      // User Test r1: the top bar's DWG button wrote the copy first and only then pointed to the command history.
      await recordStep('DWG button names the layer state before writing', 'Top bar > DWG (mouse) > Cancel, then DWG > Save as DWG',
        'Asks first; Cancel writes nothing; the notice after the copy names the state', async () => {
          await saves.evaluate((s) => s.unchanged());
          await page.getByTestId('ribbon-dwg').click();
          await question.waitFor({ timeout: 6000 });
          const asked = (await question.innerText()).replace(/\s+/g, ' ');
          assert(asked.includes(warning), `The DWG button must name the layer state first, got "${asked.slice(0, 300)}"`);
          await page.getByTestId('confirm-dialog-cancel').click();
          await question.waitFor({ state: 'detached', timeout: 4000 });
          await page.waitForTimeout(500);
          await saves.evaluate((s) => s.unchanged());
          assert(links === 0 && downloads === 0, 'Cancel must not download a file');
          // A delayed export of the cancelled drawing must not count as this copy.
          await reopen(stateBytes, 'confirmed-state.dxf');
          const states = ((await getActiveDoc(page)).layerStates ?? []).map((s) => s.name);
          assert(JSON.stringify(states) === JSON.stringify(['Plan A']), 'The second drawing must retain its layer state');
          await groupSelectsAsOne('DXF for confirmed export');
          await page.getByTestId('ribbon-dwg').click();
          await question.waitFor({ timeout: 6000 });
          assert((await question.innerText()).replace(/\s+/g, ' ').includes(warning), 'The confirmed copy must warn about the layer state');
          const hasNotice = (text) =>
            (document.querySelector('[data-testid="file-notice"]')?.textContent ?? '').replace(/\s+/g, ' ').includes(text);
          assert(!(await page.evaluate(hasNotice, warning)), 'The copy notice must not precede confirmation');
          await arm(confirm, null);
          const [copy] = await Promise.all([
            page.waitForEvent('download', { timeout: 10000 }),
            confirm.click(),
          ]);
          assert(!outOfOrder && links === 1 && downloads === 1 && copy.suggestedFilename() === 'confirmed-state_export.dwg'
            && copy.url().startsWith(`blob:${origin}/`),
            'Expected one DWG download after the confirmed link');
          const bytes = Buffer.from(await saves.evaluate((s, url) => s.takeCopy(url), copy.url()));
          let size = 0;
          for await (const chunk of await copy.createReadStream()) {
            assert(bytes.subarray(size, size + chunk.length).equals(chunk), 'DWG download differs from the linked blob');
            size += chunk.length;
          }
          assert(size === bytes.length && !(await copy.failure()), 'The complete DWG must be downloaded');
          const notice = page.getByTestId('file-notice');
          await page.waitForFunction(hasNotice, warning, { timeout: 10000 });
          const shown = (await notice.innerText()).replace(/\s+/g, ' ');
          assert(shown.includes(warning), `The notice after the DWG copy must name the state, got "${shown.slice(0, 300)}"`);
          await checkReceipt('Exported "confirmed-state_export.dwg" (DWG R2000 (AC1015)).');
          await saves.evaluate((s) => s.unchanged());
          assert(!outOfOrder && links === 1 && downloads === 1, 'Expected exactly one confirmed DWG download');
          return `No write or download observed after Cancel. After "Save as DWG": "${shown.slice(0, 140)}"`;
        });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
