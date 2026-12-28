// gruppe-navn-01: a group gets a name and is found again, and one object of a group can be picked without breaking it.
// Group stays one click (Home > Group); the new group is selected and gets a readable number ("Group 1"); its name is
// typed in Properties, or with GROUP <name> on the command line. A taken name is explained and changes nothing.
// A second click (or a double-click) on an object of a selected group picks only that object; moving it keeps the
// group, deleting it leaves one object, and the group is then removed with a message. A copy gets "Sofa (2)", and the
// names survive DXF. The revision cloud sits on the Annotate tab, next to Leader (it was under Insert > Fills).
// The drawing is drawn here (synthetic). Only the system Save dialog is simulated (OPFS).
export default {
  id: 'group_names',
  title: 'Group gets a name (Properties or GROUP <name>), one object of a group can be picked and moved, copies and DXF keep names',
  commands: ['GROUP', 'PROPERTIES', 'MOVE', 'COPY', 'ERASE', 'SAVEAS', 'REVCLOUD'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, clickRibbonTab, clickRibbonTool, worldToPagePoint, getActiveDoc } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 }, enablePreview: false });
    try {
      const setup = page.locator('.quick-setup');
      if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await setup.locator('.btn-secondary').click();
        await setup.waitFor({ state: 'detached', timeout: 4000 });
      }
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: async ({ suggestedName }) => {
            const root = await navigator.storage.getDirectory();
            return root.getFileHandle(suggestedName, { create: true });
          },
        });
      });
      const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
      const selected = async () => (await summary()).selectionIds.slice().sort();
      const props = page.locator('[data-side-panel="props"]');
      const ensureProps = async () => {
        if (!(await props.isVisible().catch(() => false))) {
          await page.keyboard.press('Control+1');
          await waitRaf(page);
        }
        await props.waitFor({ state: 'visible', timeout: 4000 });
      };
      const nameField = () => props.getByRole('textbox', { name: 'Group name', exact: true });
      const pageAt = (x, y) => worldToPagePoint(page, x, y);
      const clickWorld = async (x, y) => {
        const pt = await pageAt(x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const clearSelection = async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 0, null, { timeout: 3000 });
      };
      const groupNames = async () => {
        const doc = await getActiveDoc(page);
        const used = new Set(doc.entities.map((e) => e.groupId).filter(Boolean));
        return Object.entries(doc.groups ?? {}).filter(([gid]) => used.has(gid)).map(([, g]) => g.name).sort();
      };
      const groupOf = async (id) => {
        const doc = await getActiveDoc(page);
        const gid = doc.entities.find((e) => e.id === id)?.groupId;
        return gid ? { gid, name: doc.groups?.[gid]?.name, members: doc.entities.filter((e) => e.groupId === gid).map((e) => e.id).sort() } : null;
      };
      const fit = async () => {
        for (const input of ['ZOOM', 'W', '-110,-80', '270,70']) await submitCli(page, input);
        await waitRaf(page);
      };
      const logs = async () => (await summary()).lastLogs.join('\n');
      const ids = async () => (await getActiveDoc(page)).entities.map((e) => e.id);

      // A sofa (two lines), a chair (a circle and a line) and a loose circle.
      let sofa = [];
      let chair = [];
      await recordStep('Group with one click', 'Click 2 lines > Home > Group (mouse)', 'One group "Group 1", selected; Properties shows name and count', async () => {
        await ctx.startBlankViaRibbon(page);
        for (const input of ['LINE', '0,0', '40,0', '', 'LINE', '0,10', '40,10', '', 'CIRCLE', '85,5', '10', 'LINE', '80,25', '90,25', '', 'CIRCLE', '150,5', '5']) {
          await submitCli(page, input);
        }
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 5, null, { timeout: 5000 });
        const all = await ids();
        sofa = all.slice(0, 2).sort();
        chair = all.slice(2, 4).sort();
        // Properties is open from the start, so the drawing does not move under the mouse when it opens.
        await ensureProps();
        await fit();
        await clickWorld(10, 0);
        await clickWorld(10, 10);
        assert((await selected()).join() === sofa.join(), 'Two clicks must select both sofa lines');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Group$/i);
        await page.waitForFunction((a) => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          const g = d.entities.find((e) => e.id === a)?.groupId;
          return g && d.groups?.[g]?.name;
        }, sofa[0], { timeout: 5000 });
        const g = await groupOf(sofa[0]);
        assert(g.members.join() === sofa.join(), `Both lines must be in the group, got ${g.members}`);
        assert(g.name === 'Group 1', `An unnamed group must get a readable number, got "${g.name}"`);
        assert((await summary()).openModal === null, 'Group must not open a dialog');
        assert((await selected()).join() === sofa.join(), 'The new group must stay selected');
        assert(/Grouped 2 objects as "Group 1"/.test(await logs()), `The history must name the group, got ${await logs()}`);
        await ensureProps();
        await props.getByTestId('props-group').waitFor({ timeout: 4000 });
        assert((await nameField().inputValue()) === 'Group 1', 'Properties must show the group name');
        assert((await props.getByTestId('props-group-count').innerText()).includes('2'), 'Properties must show the number of objects');
        assert(await props.getByTestId('props-group-hint').isVisible(), 'Properties must say how to pick one object');
        return `"${g.name}" with ${g.members.length} objects; Properties shows name, count and hint`;
      });

      await recordStep('Name the group in Properties', 'Properties > Group name > type "Sofa" > Enter', 'The group is named "Sofa" in one Undo step', async () => {
        const depth = (await summary()).undoDepth;
        await nameField().fill('Sofa');
        await nameField().press('Enter');
        await waitRaf(page);
        assert((await groupOf(sofa[0])).name === 'Sofa', `Properties must rename the group, got "${(await groupOf(sofa[0])).name}"`);
        assert((await summary()).undoDepth === depth + 1, 'Renaming must be one Undo step');
        return 'Renamed to "Sofa"';
      });

      await recordStep('GROUP <name> on the command line', 'Click circle + line > type GROUP Chair', 'A group named "Chair"', async () => {
        await clearSelection();
        await clickWorld(92.0711, 12.0711);
        await clickWorld(83, 25);
        assert((await selected()).join() === chair.join(), `Two clicks must select the chair, got ${await selected()}`);
        await submitCli(page, 'GROUP Chair');
        await page.waitForFunction((a) => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.groups?.[d.entities.find((e) => e.id === a)?.groupId]?.name === 'Chair';
        }, chair[0], { timeout: 5000 });
        assert((await groupOf(chair[0])).members.join() === chair.join(), 'GROUP Chair must group the circle and the line');
        return `Groups: ${(await groupNames()).join(', ')}`;
      });

      await recordStep('A taken name is explained', 'Properties > type "sofa"; then GROUP Sofa', 'Says the name is taken; nothing changes', async () => {
        await ensureProps();
        const depth = (await summary()).undoDepth;
        await nameField().fill('sofa');
        await nameField().press('Enter');
        const problem = props.getByTestId('props-group-problem');
        await problem.waitFor({ timeout: 3000 });
        assert((await problem.innerText()).includes('There is already a group named "Sofa". Nothing was changed.'), `Got "${await problem.innerText()}"`);
        await submitCli(page, 'GROUP Sofa');
        await waitRaf(page);
        assert((await groupOf(chair[0])).name === 'Chair', 'A taken name must not rename the group');
        assert((await summary()).undoDepth === depth, 'A taken name must not add an Undo step');
        assert(/already a group named "Sofa"/.test(await logs()), `The history must explain the taken name, got ${await logs()}`);
        return 'Taken name refused in Properties and on the command line';
      });

      await recordStep('Pick one object of a group and move it', 'Click a sofa line twice > MOVE 0,0 0,-30', 'Only that line moves; the group stays', async () => {
        await clearSelection();
        await fit();
        await clickWorld(10, 0);
        assert((await selected()).length === 2, 'The first click selects the whole group');
        await clickWorld(10, 0);
        assert((await selected()).join() === sofa[0], `The second click must pick only the clicked line, got ${await selected()}`);
        await ensureProps();
        assert((await props.getByTestId('props-group-count').innerText()).includes('1 of 2 selected'), 'Properties must say 1 of 2');
        assert(await props.getByTestId('props-group-select-all').isVisible(), 'Properties must offer to select the whole group');
        for (const input of ['MOVE', '0,0', '0,-30']) await submitCli(page, input);
        await page.waitForFunction((a) => {
          const d = JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document;
          return d.entities.find((e) => e.id === a)?.p1?.y === -30;
        }, sofa[0], { timeout: 5000 });
        const doc = await getActiveDoc(page);
        assert(doc.entities.find((e) => e.id === sofa[1]).p1.y === 10, 'The other sofa line must not move');
        assert((await groupOf(sofa[0])).members.join() === sofa.join(), 'Moving one object must keep the group');
        // A double-click on an object of a not selected group picks only that object.
        await clearSelection();
        await fit();
        const pt = await pageAt(83, 25);
        await page.mouse.dblclick(pt.x, pt.y);
        await waitRaf(page);
        assert((await selected()).join() === chair[1], `A double-click must pick only the chair's line, got ${await selected()}`);
        assert((await groupOf(chair[0])).members.join() === chair.join(), 'A double-click must keep the group');
        return 'One line moved, group kept; double-click picks one object';
      });

      await recordStep('Delete one of two objects', 'Pick the chair circle > Delete; then Undo', 'The group is removed with a message; Undo brings it back', async () => {
        await clearSelection();
        await fit();
        await clickWorld(92.0711, 12.0711);
        await clickWorld(92.0711, 12.0711);
        assert((await selected()).join() === chair[0], `Two clicks pick only the circle, got ${await selected()} (chair ${chair})`);
        await page.keyboard.press('Delete');
        await page.waitForFunction((a) => !JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.some((e) => e.id === a), chair[0], { timeout: 4000 });
        assert((await groupOf(chair[1])) === null, 'The last object must leave the group');
        assert(!(await groupNames()).includes('Chair'), 'The group "Chair" must be removed');
        assert(/The group "Chair" was removed/.test(await logs()), `The history must say the group was removed, got ${await logs()}`);
        await page.keyboard.press('Control+z');
        await page.waitForFunction((a) => JSON.parse(window.__DESK2D_TEST__.serializeActiveProject()).document.entities.some((e) => e.id === a), chair[0], { timeout: 4000 });
        const back = await groupOf(chair[0]);
        assert(back?.name === 'Chair' && back.members.join() === chair.join(), `Undo must bring the group back, got ${JSON.stringify(back)}`);
        return 'Removed with a message; Undo restores "Chair"';
      });

      await recordStep('A copy gets its own name', 'Click the sofa > COPY 0,0 0,50', 'The copy is "Sofa (2)"', async () => {
        await clearSelection();
        await fit();
        await clickWorld(10, 10);
        assert((await selected()).length === 2, 'A click selects the whole sofa');
        for (const input of ['COPY', '0,0', '0,50', '']) await submitCli(page, input);
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 7, null, { timeout: 5000 });
        await page.keyboard.press('Escape');
        const names = await groupNames();
        assert(JSON.stringify(names) === JSON.stringify(['Chair', 'Sofa', 'Sofa (2)']), `The copy must be named "Sofa (2)", got ${JSON.stringify(names)}`);
        return `Groups: ${names.join(', ')}`;
      });

      await recordStep('Names survive DXF', 'Save As DXF > Open', 'The reopened file shows the names', async () => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill('named-groups');
        await page.getByTestId('save-as-fmt-dxf').click();
        await page.getByTestId('save-as-confirm-btn').click();
        await page.locator('.doc-tab.active[title^="named-groups.dxf"]:not([title*="*"])').waitFor({ timeout: 10000 });
        const bytes = await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          return Array.from(new Uint8Array(await (await (await root.getFileHandle('named-groups.dxf')).getFile()).arrayBuffer()));
        });
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name: 'reopened-names.dxf', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction(() => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith('reopened-names'), null, { timeout: 15000 });
        await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 7, null, { timeout: 8000 });
        const names = await groupNames();
        assert(JSON.stringify(names) === JSON.stringify(['Chair', 'Sofa', 'Sofa (2)']), `The reopened DXF must keep the names, got ${JSON.stringify(names)}`);
        await ensureProps();
        await fit();
        await clickWorld(10, 10);
        assert((await nameField().inputValue()) === 'Sofa', 'Properties must show the name from the file');
        await clearSelection();
        return `Reopened: ${names.join(', ')}`;
      });

      await recordStep('Revision cloud on the Annotate tab', 'Annotate > RevCloud > click 4 points > Enter', 'A cloud is drawn; it is not on the Insert tab', async () => {
        await clickRibbonTab(page, 'Insert');
        const onInsert = await page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^RevCloud$/i }).count();
        assert(onInsert === 0, 'The revision cloud must not stand on the Insert tab');
        await clickRibbonTab(page, 'Annotate');
        const count = (await summary()).entityCount;
        await clickRibbonTool(page, /^RevCloud$/i);
        for (const [x, y] of [[-10, -40], [50, -40], [50, 20], [-10, 20]]) await clickWorld(x, y);
        await page.keyboard.press('Enter');
        await page.waitForFunction((n) => window.__DESK2D_TEST__.getStateSummary().entityCount === n + 1, count, { timeout: 5000 });
        await page.keyboard.press('Escape');
        return 'Cloud drawn from the Annotate tab';
      });

      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
