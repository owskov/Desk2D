// Suite 08 · 8.G[bound_plate_origin] — greb-paa-bundet-01. A plate bound with variables keeps its lower left corner
// when the variables change (and its holes keep their distances to the edges); a grip on a fully bound plate leaves it
// where it is and names the dimension that holds it, with one click to change it; on a partly bound plate only the
// free corners follow; "already determined" names the hole and lists the holes that are still free. Mouse for picks,
// grips and Ribbon buttons, keyboard for values, one Ctrl+Z per change, and .f2d save and reopen keeps it all.
// Only the system Save dialog is simulated (a file in this browser context's private storage, OPFS). Synthetic drawing.
const r3 = (v) => Math.round(v * 1000) / 1000 + 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };

/** A 200×120 plate (one closed polyline) with four Ø9 holes 15 (A) in from the corners; H is measured top-down. */
function plate({ full = true, freeHole = null } = {}) {
  let seq = 0;
  const rule = (kind, entityIds, extra = {}) => ({
    id: extra.id ?? `r${++seq}`,
    category: ['distance', 'horizontalDist', 'verticalDist', 'diameter'].includes(kind) ? 'dimensional' : 'geometric',
    kind,
    entityIds,
    ...extra,
  });
  const vals = { B: 200, H: 120, A: 15, D: 9 };
  const entities = [
    { ...base, id: 'pl', type: 'polyline', closed: true, vertices: [[0, 0], [200, 0], [200, 120], [0, 120]].map(([x, y]) => ({ x, y, bulge: 0 })) },
  ];
  const constraints = [
    rule('horizontal', ['pl'], { pointIndices: [0, 1] }), rule('horizontal', ['pl'], { pointIndices: [2, 3] }),
    rule('vertical', ['pl'], { pointIndices: [1, 2] }), rule('vertical', ['pl'], { pointIndices: [3, 0] }),
    rule('distance', ['pl'], { id: 'dB', expression: 'B', targetValue: 200, pointIndices: [0, 1] }),
  ];
  if (full) constraints.push(rule('distance', ['pl'], { id: 'dH', expression: 'H', targetValue: 120, pointIndices: [3, 0] }));
  const spots = [['h1', 15, 15, 0, true, true], ['h2', 185, 15, 1, false, true], ['h3', 185, 105, 2, false, false], ['h4', 15, 105, 3, true, false]];
  for (const [id, x, y, idx, left, low] of spots) {
    entities.push({ ...base, id, type: 'circle', center: { x, y }, radius: 4.5 });
    constraints.push(left
      ? rule('horizontalDist', ['pl', id], { expression: 'A', targetValue: 15, pointIndices: [idx, 2] })
      : rule('horizontalDist', [id, 'pl'], { expression: 'A', targetValue: 15, pointIndices: [2, idx] }));
    if (id !== freeHole) constraints.push(low
      ? rule('verticalDist', ['pl', id], { expression: 'A', targetValue: 15, pointIndices: [idx, 2] })
      : rule('verticalDist', [id, 'pl'], { expression: 'A', targetValue: 15, pointIndices: [2, idx] }));
    constraints.push(id === 'h1' ? rule('diameter', ['h1'], { expression: 'D', targetValue: 9 }) : rule('equal', ['h1', id]));
  }
  const parameters = Object.entries(vals).map(([name, value]) => ({ name, expression: String(value), value }));
  return { entities, constraints, parameters };
}

export default {
  id: 'bound_plate_origin',
  title: 'Bound plate keeps its lower left corner: variables up/down, held grip names the dimension (one click to change it), partly bound grip, already-determined names the hole, one Undo, .f2d keeps it',
  commands: ['PARAMETERS', 'DCHORIZ'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 } });
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const logLines = () => page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="cli-history"] .cli-log-line')).map((n) => (n.textContent || '').trim()));
    const doc = () => getActiveDoc(page);
    const byId = async () => Object.fromEntries((await doc()).entities.map((e) => [e.id, e]));
    const corners = async () => (await byId()).pl.vertices.map((v) => [r3(v.x), r3(v.y)]);
    const holes = async () => {
      const e = await byId();
      return ['h1', 'h2', 'h3', 'h4'].map((id) => [r3(e[id].center.x), r3(e[id].center.y)]);
    };
    const holesFor = (B, H) => [[15, 15], [B - 15, 15], [B - 15, H - 15], [15, H - 15]];
    const key = async (k) => {
      await page.keyboard.press(k);
      await waitRaf(page);
    };
    const escapeAll = async () => {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const undo = async () => {
      await page.locator('[data-testid="cad-viewport"]').hover();
      await key('Control+z');
    };
    const clickWorld = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const open = async (name, fixture) => {
      await escapeAll();
      await ctx.startBlankViaRibbon(page);
      const project = JSON.parse(await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject()));
      Object.assign(project.document, fixture);
      const tabs = await page.locator('.doc-tab').count();
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(project)) });
      await page.waitForFunction(({ tabs, count, stem }) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return (document.querySelectorAll('.doc-tab').length > tabs || s.activeTabName.includes(stem)) && s.entityCount === count;
      }, { tabs, count: fixture.entities.length, stem: name.replace(/\.[^.]+$/, '') }, { timeout: 15000 });
      for (const input of ['ZOOM', 'W', '-60,-60', '360,220']) await submitCli(page, input);
      await escapeAll();
    };
    /** Parameters panel: type a new value for a variable and press Enter. */
    const setVar = async (name, value) => {
      const cell = page.getByTestId(`param-var-expr-${name}`);
      if (!(await cell.isVisible().catch(() => false))) {
        await clickRibbonTab(page, 'Parametric');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="PARAMETERS"]').first().click();
        await cell.waitFor({ state: 'visible', timeout: 4000 });
      }
      await cell.fill(String(value));
      await cell.press('Enter');
      await waitRaf(page);
    };
    const closePanel = async () => {
      await page.locator('.modal-docked .modal-header h3').first().click().catch(() => {});
      await escapeAll();
    };
    /** Ribbon > Parametric > Badges off: a rule badge sits on the upper right corner and would catch the grip click. */
    const badgesOff = async () => {
      await clickRibbonTab(page, 'Parametric');
      const btn = page.locator('.cad-ribbon-strip button[aria-pressed="true"]', { hasText: /^Badges$/ }).first();
      await btn.click();
      await page.waitForFunction(() => !document.querySelector('.cad-ribbon-strip button[aria-pressed="true"]')?.textContent?.includes('Badges'), null, { timeout: 4000 }).catch(() => {});
      await waitRaf(page);
    };
    /** Mouse: click the plate's bottom edge, then drag the grip at `from` to `to`. */
    const dragGrip = async (from, to) => {
      await escapeAll();
      await clickWorld(100, 0);
      assert(same((await summary()).selectionIds, ['pl']), `A click on the edge must select the plate, got ${JSON.stringify((await summary()).selectionIds)}`);
      const a = await worldToPagePoint(page, ...from);
      const b = await worldToPagePoint(page, ...to);
      await page.mouse.move(a.x, a.y);
      await waitRaf(page);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await page.mouse.up();
      await waitRaf(page);
      const s = await summary();
      // A clicked (not dragged) grip waits for the next click.
      if (s.activeCommand || s.overlayState?.activeGrip) await page.mouse.click(b.x, b.y);
      await waitRaf(page);
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('Variables up keep the lower left corner', 'Open bound plate > Parameters > B 300 Enter > H 150 Enter > Ctrl+Z',
        'Corners (0,0) (300,0) (300,150) (0,150), holes 15 from the edges; one Ctrl+Z undoes H only', async () => {
          await open('bound-plate.f2d', plate());
          assert(same(await corners(), [[0, 0], [200, 0], [200, 120], [0, 120]]), `Opened: ${JSON.stringify(await corners())}`);
          const depth = (await summary()).undoDepth;
          await setVar('B', 300);
          await setVar('H', 150);
          assert(same(await corners(), [[0, 0], [300, 0], [300, 150], [0, 150]]), `300×150 must keep (0,0), got ${JSON.stringify(await corners())}`);
          assert(same(await holes(), holesFor(300, 150)), `Holes must stay 15 from the edges, got ${JSON.stringify(await holes())}`);
          assert((await summary()).undoDepth === depth + 2, 'Each variable change must be one Undo step');
          await closePanel();
          await undo();
          assert(same(await corners(), [[0, 0], [300, 0], [300, 120], [0, 120]]), `One Ctrl+Z must undo only H, got ${JSON.stringify(await corners())}`);
          return '300×150 from (0,0), holes 15 in; Ctrl+Z → 300×120';
        });

      await recordStep('Variables down keep the lower left corner', 'Parameters > B 150 Enter > H 100 Enter', 'Corners (0,0) (150,0) (150,100) (0,100)', async () => {
        await setVar('B', 150);
        await setVar('H', 100);
        assert(same(await corners(), [[0, 0], [150, 0], [150, 100], [0, 100]]), `150×100 must keep (0,0), got ${JSON.stringify(await corners())}`);
        assert(same(await holes(), holesFor(150, 100)), `Holes: ${JSON.stringify(await holes())}`);
        await closePanel();
        return '150×100 from (0,0), holes 15 in';
      });

      await recordStep('Grip on a fully bound plate', 'Badges off > click the plate > drag the upper right corner grip > click "Change B"',
        'Nothing moves, no Undo step, the history names the dimension, one click opens it in Parameters', async () => {
          await open('bound-plate-grip.f2d', plate());
          await badgesOff();
          const before = await byId();
          const depth = (await summary()).undoDepth;
          const lastLines = (await logLines()).slice(-3);
          await dragGrip([200, 120], [230, 150]);
          assert(same(await byId(), before), `The plate must stay where it is, got ${JSON.stringify(await corners())}`);
          assert((await summary()).undoDepth === depth, 'A held grip must not add an Undo step');
          // The history keeps a window of lines, so read what is new at its end.
          const said = (await logLines()).slice(-3).filter((l) => !lastLines.includes(l));
          assert(said.some((l) => /^Nothing changed: .*= B \(200\).* holds? this point/.test(l)), `The history must name the dimension: ${JSON.stringify(said)}`);
          assert(!said.some((l) => /Grip edit applied/.test(l)), `Never "applied" when nothing changed: ${JSON.stringify(said)}`);
          const btn = page.getByTestId('grip-held-change-btn');
          await btn.waitFor({ state: 'visible', timeout: 4000 });
          const label = (await btn.innerText()).trim();
          assert(/^Change [BH]/.test(label), `The button must offer to change the dimension, got "${label}"`);
          await btn.click();
          await waitRaf(page);
          assert((await summary()).openModal === 'parameters', 'One click must open the dimension in Parameters');
          await page.getByTestId('param-var-expr-B').waitFor({ state: 'visible', timeout: 4000 });
          await closePanel();
          return `Held; "${said.find((l) => l.startsWith('Nothing changed'))?.slice(0, 80)}…"; ${label} opened Parameters`;
        });

      await recordStep('Grip on a partly bound plate', 'Open plate without H > drag the upper right corner up to 200,150 > Ctrl+Z',
        'Only the free height follows; (0,0) and the width stay; one Undo', async () => {
          await open('partly-bound-plate.f2d', plate({ full: false }));
          await badgesOff();
          const depth = (await summary()).undoDepth;
          await dragGrip([200, 120], [200, 150]);
          const c = await corners();
          assert(same(c[0], [0, 0]) && same(c[1], [200, 0]), `The lower edge must stay, got ${JSON.stringify(c)}`);
          assert(Math.abs(c[2][1] - 150) < 0.5 && Math.abs(c[3][1] - 150) < 0.5 && c[2][0] === 200 && c[3][0] === 0, `The top must follow to about 150, got ${JSON.stringify(c)}`);
          const h = await holes();
          assert(same(h[0], [15, 15]) && same(h[1], [185, 15]) && Math.abs(h[2][1] - (c[2][1] - 15)) < 1e-3, `Holes must keep 15 from the edges, got ${JSON.stringify(h)}`);
          assert((await summary()).undoDepth === depth + 1, 'One grip drag must be one Undo step');
          await escapeAll();
          await undo();
          assert(same(await corners(), [[0, 0], [200, 0], [200, 120], [0, 120]]), 'One Ctrl+Z must restore 200×120');
          return `Top to ${c[2][1]}, bottom kept; Ctrl+Z restored`;
        });

      for (const [freeHole, tail] of [[null, /All holes are bound to the outline\.$/], ['h4', /Still not bound to the outline: 1 hole \(Circle Ø9 \(15, 105\)\), shown on the drawing\.$/]]) {
        await recordStep(`Already determined names the hole${freeHole ? ' and the free one' : ''}`,
          `Bound plate${freeHole ? ' (upper left hole without its height)' : ''} > Parametric > Horiz Dist > click the left edge > click the lower left hole > Enter (keep 15)`,
          `Nothing added; the message names the hole and ${freeHole ? 'lists the free hole' : 'says all holes are bound'}`, async () => {
            await open(`bound-plate-dc${freeHole ? '-free' : ''}.f2d`, plate({ freeHole }));
            const count = (await doc()).constraints.length;
            await clickRibbonTab(page, 'Parametric');
            await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DCHORIZ"]').first().click();
            await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeCommand?.name === 'DCHORIZ', null, { timeout: 4000 });
            await clickWorld(0, 60);
            await clickWorld(15 + 4.5, 15);
            const asked = (await page.getByTestId('cli-prompt').innerText().catch(() => '')).replace(/\s+/g, ' ');
            assert(asked.includes('<15.00>'), `The prompt must suggest the measured 15.00, got "${asked}"`);
            await page.getByTestId('cli-input').click();
            await key('Enter');
            const all = await logLines();
            const said = all.slice(all.lastIndexOf('> DCHORIZ') + 1);
            const msg = said.find((l) => /already determined/.test(l));
            assert(msg && /^DCHORIZ: Horizontal distance on Circle Ø9 \(15, 15\) is already determined by existing constraints — nothing added\. /.test(msg) && tail.test(msg),
              `The message must name the hole and the free holes: ${JSON.stringify(said)}`);
            const bar = page.getByTestId('command-outcome-bar');
            assert(await bar.isVisible() && (await bar.innerText()).includes('Circle Ø9 (15, 15)'), 'The outcome bar must show which hole it was');
            await escapeAll();
            assert((await doc()).constraints.length === count, 'Nothing may be added');
            return msg.slice(msg.indexOf('nothing added.') + 15);
          });
      }

      await recordStep('.f2d keeps the origin', 'Bound plate > B 300 > Save As .f2d > Open > H 150', 'The reopened plate grows from (0,0) too', async () => {
        await page.evaluate(() => {
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
          });
        });
        await open('bound-plate-save.f2d', plate());
        await setVar('B', 300);
        await closePanel();
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('bound-plate-saved');
        await page.getByTestId('save-as-fmt-f2d').click();
        await page.getByTestId('save-as-confirm-btn').click();
        await page.waitForFunction(() => /^bound-plate-saved\.f2d(?! \*)/.test(document.querySelector('.doc-tab.active')?.getAttribute('title') ?? ''), null, { timeout: 8000 });
        const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await (await (await navigator.storage.getDirectory()).getFileHandle('bound-plate-saved.f2d')).getFile()).arrayBuffer())));
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name: 'bound-plate-reopened.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith('bound-plate-reopened'), null, { timeout: 15000 });
        await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) === 5, null, { timeout: 8000 });
        assert(same(await corners(), [[0, 0], [300, 0], [300, 120], [0, 120]]), `Reopened: ${JSON.stringify(await corners())}`);
        await setVar('H', 150);
        assert(same(await corners(), [[0, 0], [300, 0], [300, 150], [0, 150]]), `After reopen H 150 must keep (0,0), got ${JSON.stringify(await corners())}`);
        assert(same(await holes(), holesFor(300, 150)), `Holes: ${JSON.stringify(await holes())}`);
        await closePanel();
        return 'Saved, reopened, H 150 grew from (0,0)';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
