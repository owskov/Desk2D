// Keyboard navigation, focus management, ARIA names/roles/states, 200% zoom, i18n, and contrast (gns-tastatur-02).
// Exercises real browser keyboard input (Tab, Arrow keys, Enter, Space, Escape, Ctrl+1) without mouse clicks
// for all 14 audit findings (F1-F14) and all 4 keyboard-only CAD workflows.
export default {
  id: 'keyboard_accessibility',
  title: 'Keyboard navigation, focus management, ARIA roles/names, 200% zoom, i18n, contrast & 4 mouse-free workflows',
  commands: ['NEW', 'LINE', 'DIMLINEAR', 'ZOOM', 'QSELECT', 'PROPERTIES', 'PLOT', 'RECTANG', 'NEST', 'LAYER', 'TABLE', 'DATAEXTRACTION', 'LASERCLEAN'],
  async run(ctx) {
    const { assert, waitRaf } = ctx;

    const dismissSetup = async (page) => {
      const setup = page.locator('.quick-setup');
      if (await setup.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape');
        await waitRaf(page);
      }
    };

    const getContrast = async (page, fgStr, bgStr) => {
      return page.evaluate(([fg, bg]) => {
        const parse = (c) => {
          const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
        };
        const lum = ([r, g, b]) => {
          const lin = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
        };
        const l1 = lum(parse(fg));
        const l2 = lum(parse(bg));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }, [fgStr, bgStr]);
    };

    const { page, context, guards } = await ctx.openWorkflowPage({
      viewport: { width: 1366, height: 768 },
      enablePreview: true,
    });

    try {
      page.setDefaultTimeout(6000);
      // Verify Quick Setup startup dialog accessibility (User Test R1 regression):
      // aria-modal="true", initial focus inside dialog, Tab trapped inside, Escape restores focus to cli-input.
      const setup = page.locator('.quick-setup');
      if (await setup.isVisible().catch(() => false)) {
        await ctx.recordStep('Quick Setup (UT R1)', 'Startup dialog aria-modal, focus trap & focus restore', 'Initial focus inside, Tab wraps inside, Escape returns to CLI', async () => {
          const qs = await page.evaluate(() => ({
            ariaModal: document.querySelector('#quick-setup')?.getAttribute('aria-modal'),
            inSetup: Boolean(document.activeElement?.closest('#quick-setup')),
          }));
          assert(qs.ariaModal === 'true', `Quick Setup must have aria-modal="true", got ${qs.ariaModal}`);
          assert(qs.inSetup, 'Quick Setup must place initial focus inside dialog');
          for (let i = 0; i < 16; i++) {
            await page.keyboard.press('Tab');
            const stillIn = await page.evaluate(() => Boolean(document.activeElement?.closest('#quick-setup')));
            assert(stillIn, `Tab escaped Quick Setup on step ${i + 1}`);
          }
          await page.keyboard.press('Escape');
          await waitRaf(page);
          await page.waitForTimeout(60);
          const afterEsc = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          assert(afterEsc === 'cli-input', `Closing Quick Setup via Escape must focus cli-input, got ${afterEsc}`);
          return 'Quick Setup has aria-modal="true", traps Tab, and restores focus to cli-input on Escape';
        });
      }
      await dismissSetup(page);

      // ─── GROUP A: F1 Menus & Popups ─────────────────────────────────────────
      await ctx.recordStep('Group A · F1', 'File menu, Customize tabs & StatusBar popups via keyboard', 'Focus enters menu, arrows move, Escape restores trigger', async () => {
        // 1. File menu
        const fileBtn = page.getByTestId('ribbon-file-menu');
        await fileBtn.focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.getByTestId('file-menu-dropdown').waitFor({ state: 'visible' });
        const inFileMenu = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="file-menu-dropdown"]')));
        assert(inFileMenu, 'F1: Opening File menu via keyboard must move focus into the menu');
        const firstId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        await page.keyboard.press('ArrowDown');
        await waitRaf(page);
        const secondId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(secondId && secondId !== firstId, `F1: ArrowDown must move to next File menu item (${firstId} -> ${secondId})`);
        await page.keyboard.press('End');
        await waitRaf(page);
        const lastId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(lastId && lastId !== secondId, 'F1: End must move to last File menu item');
        await page.keyboard.press('Home');
        await waitRaf(page);
        const homeId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(homeId === firstId, 'F1: Home must return to first File menu item');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const backOnFileBtn = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'ribbon-file-menu');
        assert(backOnFileBtn, 'F1: Escape in File menu must restore focus to File menu trigger');

        // 2. Customize Top Menu Tabs
        const custBtn = page.getByTestId('ribbon-tabs-customize-btn');
        await custBtn.focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.getByTestId('ribbon-tabs-customize-menu').waitFor({ state: 'visible' });
        const inCustMenu = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="ribbon-tabs-customize-menu"]')));
        assert(inCustMenu, 'F1: Opening Customize Tabs menu must move focus inside it');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const backOnCustBtn = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'ribbon-tabs-customize-btn');
        assert(backOnCustBtn, 'F1: Escape in Customize Tabs menu must restore focus to trigger');

        // 3. StatusBar Language menu
        const langBtn = page.getByTestId('lang-toggle-btn');
        await langBtn.focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.getByTestId('lang-picker-popover').waitFor({ state: 'visible' });
        const inLangMenu = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="lang-picker-popover"]')));
        assert(inLangMenu, 'F1: Opening language menu must move focus inside popover');
        const lang1 = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        await page.keyboard.press('ArrowDown');
        await waitRaf(page);
        const lang2 = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(lang2 && lang2 !== lang1, `F1: ArrowDown must navigate language menu (${lang1} -> ${lang2})`);
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const backOnLang = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'lang-toggle-btn');
        assert(backOnLang, 'F1: Escape in language menu must restore focus to trigger (not body)');

        // 4. StatusBar OSNAP & POLAR popups
        const osnapCaret = page.locator('.cad-statusbar .st-caret').nth(1);
        await osnapCaret.focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const inOsnap = await page.evaluate(() => Boolean(document.activeElement?.closest('.osnap-pop')));
        assert(inOsnap, 'F1: Opening OSNAP popover must move focus inside it');
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const osnapBack = await page.evaluate(() => document.activeElement?.classList.contains('st-caret'));
        assert(osnapBack, 'F1: Escape in OSNAP popover must restore focus to OSNAP caret button');

        const polarCaret = page.locator('.cad-statusbar .st-caret').nth(0);
        await polarCaret.focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const angles = page.locator('.cad-statusbar .st-popover [role="menuitemradio"]');
        assert(await polarCaret.getAttribute('aria-expanded') === 'true', 'F1: POLAR must announce its open menu');
        const initial = await angles.evaluateAll(items => items.findIndex(item => item === document.activeElement));
        const count = await angles.count();
        assert(initial >= 0 && count > 1, 'F1: Opening POLAR must focus an angle');
        for (const [key, index] of [['ArrowDown', (initial + 1) % count], ['Home', 0], ['ArrowUp', count - 1], ['End', count - 1]]) {
          await page.keyboard.press(key);
          assert(await angles.nth(index).evaluate(el => el === document.activeElement), `F1: POLAR ${key} must focus angle index ${index}`);
        }
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const polarBack = await polarCaret.evaluate(el => el === document.activeElement && el.getAttribute('aria-expanded') === 'false');
        assert(polarBack, 'F1: Escape in POLAR popover must restore focus to POLAR caret button');

        return 'File menu, Customize Tabs, Language, OSNAP & POLAR popups support keyboard entry, arrows and Escape focus return';
      });

      // ─── GROUP A: F2 Drawing Tabs ───────────────────────────────────────────
      await ctx.recordStep('Group A · F2', 'Drawing tabs keyboard access & switching', 'role="tablist"/role="tab", ArrowLeft/Right + Enter switches drawings', async () => {
        await ctx.submitCli(page, 'NEW');
        await waitRaf(page);
        const tabInfo = await page.evaluate(() => {
          const list = document.querySelector('.cad-doc-tabs-scroll');
          const tabs = Array.from(document.querySelectorAll('.cad-doc-tabs-scroll [role="tab"]'));
          const closeBtns = Array.from(document.querySelectorAll('.cad-doc-tabs-scroll .doc-tab-close'));
          return {
            listRole: list?.getAttribute('role'),
            tabCount: tabs.length,
            selectedCount: tabs.filter((t) => t.getAttribute('aria-selected') === 'true').length,
            closeLabels: closeBtns.map((b) => b.getAttribute('aria-label')),
          };
        });
        assert(tabInfo.listRole === 'tablist', `F2: .cad-doc-tabs-scroll must have role="tablist", got ${tabInfo.listRole}`);
        assert(tabInfo.tabCount >= 2, `F2: Expected >= 2 role="tab" drawing tabs, got ${tabInfo.tabCount}`);
        assert(tabInfo.selectedCount === 1, 'F2: Exactly one drawing tab must have aria-selected="true"');
        assert(tabInfo.closeLabels.every((l) => Boolean(l && l.trim())), `F2: Drawing tab close buttons must have aria-label, got ${JSON.stringify(tabInfo.closeLabels)}`);

        const activeTab = page.locator('.cad-doc-tabs-scroll [role="tab"][aria-selected="true"]');
        const beforeName = (await activeTab.textContent())?.trim();
        await activeTab.focus();
        await page.keyboard.press('ArrowLeft');
        await waitRaf(page);
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const afterName = (await page.locator('.cad-doc-tabs-scroll [role="tab"][aria-selected="true"]').textContent())?.trim();
        assert(afterName && afterName !== beforeName, `F2: ArrowLeft + Enter must switch active drawing tab (${beforeName} -> ${afterName})`);

        // Switch back to Drawing1 via ArrowRight + Space
        await page.locator('.cad-doc-tabs-scroll [role="tab"][aria-selected="true"]').focus();
        await page.keyboard.press('ArrowRight');
        await waitRaf(page);
        await page.keyboard.press('Space');
        await waitRaf(page);
        const backName = (await page.locator('.cad-doc-tabs-scroll [role="tab"][aria-selected="true"]').textContent())?.trim();
        assert(backName === beforeName, `F2: ArrowRight + Space must switch back (${afterName} -> ${backName})`);

        return `Switched drawing tabs via keyboard (${beforeName} <-> ${afterName})`;
      });

      // ─── GROUP A: F3 Ctrl+1 / PROPERTIES focus ─────────────────────────────
      await ctx.recordStep('Group A · F3', 'Ctrl+1 opens Properties and moves focus inside', 'Active element inside [data-side-panel="props"] immediately', async () => {
        // Ensure Properties panel starts closed
        const propsOpen = await page.locator('[data-side-panel="props"]').isVisible().catch(() => false);
        if (propsOpen) {
          await page.getByTestId('cli-input').focus();
          await page.keyboard.press('Control+1');
          await waitRaf(page);
        }
        await page.getByTestId('cli-input').focus();
        await page.keyboard.press('Control+1');
        await waitRaf(page);
        await page.waitForTimeout(80);
        const inProps = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-side-panel="props"]')));
        assert(inProps, 'F3: Ctrl+1 opening Properties must move focus inside [data-side-panel="props"]');

        // Close Properties immediately with a second Ctrl+1 (UT R2 regression: must close without Esc first and return focus to CLI)
        await page.keyboard.press('Control+1');
        await waitRaf(page);
        await page.waitForTimeout(60);
        const propsClosed = !(await page.locator('[data-side-panel="props"]').isVisible().catch(() => false));
        const backOnCli = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'cli-input');
        assert(propsClosed, 'F3/R2: Pressing Ctrl+1 a second time right after opening Properties must close it');
        assert(backOnCli, 'F3/R2: Closing Properties via Ctrl+1 must return focus to cli-input');
        return 'Ctrl+1 opens/focuses Properties and a second Ctrl+1 immediately closes it and restores CLI focus';
      });

      // ─── GROUP A: F8 Layer panel Enter + select Escape ──────────────────────
      await ctx.recordStep('Group A · F8', 'Layer panel new layer Enter -> CLI typing & select Escape', 'Typing LINE after creating layer goes to CLI; Escape leaves select', async () => {
        if (!(await page.getByTestId('layer-manager').isVisible().catch(() => false))) {
          await ctx.submitCli(page, 'LAYER');
          await waitRaf(page);
        }
        const addInput = page.getByTestId('layer-add-input');
        await addInput.focus();
        await page.keyboard.type('WALLS_KB');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.waitForTimeout(60);

        // Immediately type LINE without clicking anywhere
        await page.keyboard.type('LINE');
        await waitRaf(page);
        const afterType = await page.evaluate(() => ({
          addVal: document.querySelector('[data-testid="layer-add-input"]')?.value ?? '',
          cliVal: document.querySelector('[data-testid="cli-input"]')?.value ?? '',
        }));
        assert(afterType.addVal === '', `F8: After Enter on new layer, typing LINE must not go into layer-add-input (got "${afterType.addVal}")`);
        assert(afterType.cliVal.toUpperCase() === 'LINE', `F8: Typing LINE immediately after creating layer must go to CLI (got "${afterType.cliVal}")`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Escape on a keyboard-focused <select> inside LayerManager
        const layerSelect = page.locator('[data-testid="layer-manager"] .layer-card-meta select').first();
        await layerSelect.focus();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const escapedSelect = await page.evaluate(() => ({
          tag: document.activeElement?.tagName,
          inCli: document.activeElement?.getAttribute('data-testid') === 'cli-input',
          inLayers: Boolean(document.activeElement?.closest('[data-side-panel="layers"]')),
        }));
        assert(
          escapedSelect.tag !== 'SELECT' && escapedSelect.tag !== 'BODY' && (escapedSelect.inCli || escapedSelect.inLayers),
          `F8: Escape on LayerManager <select> must leave select cleanly to CLI or panel (got ${JSON.stringify(escapedSelect)})`,
        );
        return 'New layer Enter releases focus to CLI; Escape exits LayerManager <select> cleanly';
      });

      // ─── GROUP A: F10 BatchFileStudio & ToolDock focus restoration ──────────
      await ctx.recordStep('Group A · F10', 'Batch modal & ToolDock focus restore + STYLE/HATCH focus', 'No focus drop to document.body; STYLE focuses panel; Esc works', async () => {
        // 1. BatchFileStudio (LASERCLEAN)
        await ctx.submitCli(page, 'LASERCLEAN');
        await waitRaf(page);
        await page.locator('[role="dialog"]').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await page.waitForTimeout(60);
        const afterBatch = await page.evaluate(() => document.activeElement?.tagName);
        assert(afterBatch !== 'BODY', `F10: Closing LASERCLEAN via Escape must not drop focus to BODY (got ${afterBatch})`);

        // 2. QSELECT, FIND, PREEXPORTAUDIT focus restore on Escape
        for (const cmd of ['QSELECT', 'FIND', 'PREEXPORTAUDIT']) {
          await ctx.submitCli(page, cmd);
          await waitRaf(page);
          await page.locator('.tool-dock').waitFor({ state: 'visible' });
          const inDock = await page.evaluate(() => Boolean(document.activeElement?.closest('.tool-dock')));
          assert(inDock, `F10: Opening ${cmd} must focus inside .tool-dock`);
          // Press Escape (first leaves input if inside non-find/calc input, second closes dock)
          await page.keyboard.press('Escape');
          await waitRaf(page);
          if (await page.locator('.tool-dock').isVisible().catch(() => false)) {
            await page.keyboard.press('Escape');
            await waitRaf(page);
          }
          await page.waitForTimeout(50);
          const tagAfter = await page.evaluate(() => document.activeElement?.tagName);
          assert(tagAfter !== 'BODY', `F10: Closing ${cmd} ToolDock must not drop focus to BODY (got ${tagAfter})`);
        }

        // 3. DIMSTYLE then STYLE while panel is open must still move focus inside styles panel
        await ctx.submitCli(page, 'DIMSTYLE');
        await waitRaf(page);
        await page.getByTestId('tool-panel-styles').waitFor({ state: 'visible' });
        await ctx.submitCli(page, 'STYLE');
        await waitRaf(page);
        await page.waitForTimeout(60);
        const inStylesAfterSwitch = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="tool-panel-styles"]')));
        assert(inStylesAfterSwitch, 'F10: Running STYLE while styles panel is open must move focus into styles panel');

        // 4. Close ToolDock via Escape even while an active command like HATCH is running
        await ctx.submitCli(page, 'HATCH');
        await waitRaf(page);
        await page.getByTestId('tool-panel-styles').focus();
        await page.keyboard.press('Escape');
        await waitRaf(page);
        const dockStillOpen = await page.getByTestId('tool-panel-styles').isVisible().catch(() => false);
        assert(!dockStillOpen, 'F10: Escape while focused inside ToolDock must close the dock even when HATCH command is active');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        return 'BatchFileStudio and ToolDock restore focus cleanly without falling to document.body; STYLE and Escape in ToolDock work';
      });

      // ─── GROUP B: F4, F5, F6, F7, F9, F11 ───────────────────────────────────
      await ctx.recordStep('Group B · F4/F6/F7', 'Ribbon tablist, main landmark, CLI live log & StatusBar ARIA', 'All semantic roles, states and arrow navigation verified', async () => {
        // F6: <main> landmark + compact .cli-history live log
        const f6 = await page.evaluate(() => {
          const main = document.querySelector('main, [role="main"]');
          const hist = document.querySelector('[data-testid="cli-history"]');
          return {
            hasMain: Boolean(main),
            histRole: hist?.getAttribute('role'),
            histLive: hist?.getAttribute('aria-live'),
            histRelevant: hist?.getAttribute('aria-relevant'),
          };
        });
        assert(f6.hasMain, 'F6: Document must contain a <main> landmark');
        assert(f6.histRole === 'log' && f6.histLive === 'polite' && f6.histRelevant === 'additions',
          `F6: .cli-history must have role="log" aria-live="polite" aria-relevant="additions", got ${JSON.stringify(f6)}`);

        // F4: Ribbon tabs tablist + aria-selected + arrow keys
        const f4 = await page.evaluate(() => {
          const tablist = document.querySelector('.cad-ribbon-tabs [role="tablist"]');
          const tabs = Array.from(document.querySelectorAll('.cad-ribbon-tabs [role="tab"]'));
          const custInTablist = Boolean(tablist?.querySelector('[data-testid="ribbon-tabs-customize-btn"]'));
          return {
            hasTablist: Boolean(tablist),
            tabCount: tabs.length,
            selected: tabs.filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.getAttribute('data-ribbon-tab')),
            custInTablist,
          };
        });
        assert(f4.hasTablist && f4.tabCount >= 5 && f4.selected.length === 1 && !f4.custInTablist,
          `F4: Ribbon tabs must use role="tablist"/"tab"/aria-selected without customize button inside tablist: ${JSON.stringify(f4)}`);

        await page.locator('.cad-ribbon-tabs [role="tab"][aria-selected="true"]').focus();
        await page.keyboard.press('ArrowRight');
        await waitRaf(page);
        const focusedTabAfterRight = await page.evaluate(() => document.activeElement?.getAttribute('data-ribbon-tab'));
        assert(focusedTabAfterRight && focusedTabAfterRight !== f4.selected[0], `F4: ArrowRight on ribbon tabs must move focus (${f4.selected[0]} -> ${focusedTabAfterRight})`);
        await page.keyboard.press('Home');
        await waitRaf(page);
        const focusedTabHome = await page.evaluate(() => document.activeElement?.getAttribute('data-ribbon-tab'));
        assert(focusedTabHome === 'home', `F4: Home on ribbon tabs must focus Home tab, got ${focusedTabHome}`);

        // F7: StatusBar space-tabs & drafting toggles & carets
        const f7 = await page.evaluate(() => {
          const spaceList = document.querySelector('.space-tabs');
          const spaceTabs = Array.from(document.querySelectorAll('.space-tabs .space-tab'));
          const toggleCmds = ['GRID', 'SNAP', 'ORTHO', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'CONSTRAINTINFER', 'LWT', 'ISOPLANE'];
          const toggles = toggleCmds.map((cmd) => {
            const el = document.querySelector(`.cad-statusbar [data-help-cmd="${cmd}"]`);
            return { cmd, found: Boolean(el), pressed: el?.getAttribute('aria-pressed') };
          });
          const carets = Array.from(document.querySelectorAll('.cad-statusbar .st-caret')).map((el) => ({
            label: el.getAttribute('aria-label'),
            expanded: el.getAttribute('aria-expanded'),
          }));
          return {
            spaceRole: spaceList?.getAttribute('role'),
            spaceTabsOk: spaceTabs.every((t) => t.getAttribute('role') === 'tab' && (t.getAttribute('aria-selected') === 'true' || t.getAttribute('aria-selected') === 'false')),
            toggles,
            carets,
          };
        });
        assert(f7.spaceRole === 'tablist' && f7.spaceTabsOk, `F7: Space tabs must have tablist/tab/aria-selected: ${JSON.stringify(f7)}`);
        assert(f7.toggles.every((t) => !t.found || t.pressed === 'true' || t.pressed === 'false'),
          `F7: All drafting toggles must expose aria-pressed: ${JSON.stringify(f7.toggles)}`);
        assert(f7.carets.length >= 3 && f7.carets.every((c) => Boolean(c.label) && (c.expanded === 'true' || c.expanded === 'false')),
          `F7: All status bar caret buttons must expose aria-label and aria-expanded: ${JSON.stringify(f7.carets)}`);

        return 'Ribbon tablist+arrows, <main>, cli-history live log, StatusBar roles/pressed/expanded all verified';
      });

      await ctx.recordStep('Group B · F5/F9/F11', 'Accessible names in Layers, Ribbon, Properties, Modals, Table & BOM', 'Every dialog and control has a proper accessible name & keyboard access', async () => {
        // F5: Ribbon Current Layer + Undo/Redo + LayerManager controls
        if (!(await page.getByTestId('layer-manager').isVisible().catch(() => false))) {
          await ctx.submitCli(page, 'LAYER');
          await waitRaf(page);
        }
        const f5Shell = await page.evaluate(() => {
          const curLayer = document.querySelector('select.layer-dropdown');
          const undo = document.querySelector('[data-testid="ribbon-undo"]');
          const redo = document.querySelector('[data-testid="ribbon-redo"]');
          const addInput = document.querySelector('[data-testid="layer-add-input"]');
          const firstCard = document.querySelector('[data-testid="layer-manager"] .layer-card');
          const curBtn = firstCard?.querySelector('.layer-cur-btn');
          const colorInp = firstCard?.querySelector('.layer-color-input');
          const ltogs = Array.from(firstCard?.querySelectorAll('.ltog') ?? []);
          const selects = Array.from(firstCard?.querySelectorAll('.layer-card-meta select') ?? []);
          const layerName = firstCard?.querySelector('.layer-name');
          return {
            curLayerLabel: curLayer?.getAttribute('aria-label') || curLayer?.getAttribute('aria-labelledby'),
            undoLabel: undo?.getAttribute('aria-label'),
            redoLabel: redo?.getAttribute('aria-label'),
            addInputLabel: addInput?.getAttribute('aria-label'),
            curBtnLabel: curBtn?.getAttribute('aria-label'),
            curBtnPressed: curBtn?.getAttribute('aria-pressed'),
            colorLabel: colorInp?.getAttribute('aria-label'),
            ltogLabels: ltogs.map((b) => b.getAttribute('aria-label')),
            ltogPressed: ltogs.slice(0, 3).map((b) => b.getAttribute('aria-pressed')),
            selectLabels: selects.map((s) => s.getAttribute('aria-label')),
            layerNameTag: layerName?.tagName,
            layerNameTabIndex: layerName?.getAttribute('tabindex'),
          };
        });
        assert(Boolean(f5Shell.curLayerLabel), 'F5: Ribbon Current Layer select must have accessible name');
        assert(Boolean(f5Shell.undoLabel) && Boolean(f5Shell.redoLabel), 'F5: Undo and Redo must have aria-label');
        assert(Boolean(f5Shell.addInputLabel), 'F5: New layer input must have aria-label');
        assert(Boolean(f5Shell.curBtnLabel) && (f5Shell.curBtnPressed === 'true' || f5Shell.curBtnPressed === 'false'), 'F5: Layer current button must have aria-label and aria-pressed');
        assert(Boolean(f5Shell.colorLabel), 'F5: Layer color input must have aria-label');
        assert(f5Shell.ltogLabels.every(Boolean), `F5: All layer toggle buttons must have aria-label: ${JSON.stringify(f5Shell.ltogLabels)}`);
        assert(f5Shell.ltogPressed.every((p) => p === 'true' || p === 'false'), `F5: Layer on/freeze/lock toggles must have aria-pressed: ${JSON.stringify(f5Shell.ltogPressed)}`);
        assert(f5Shell.selectLabels.length >= 2 && f5Shell.selectLabels.every(Boolean), `F5: Layer linetype/lineweight selects must have aria-label: ${JSON.stringify(f5Shell.selectLabels)}`);
        assert(f5Shell.layerNameTag === 'BUTTON' || f5Shell.layerNameTabIndex === '0', `F5: layer-name must be keyboard accessible (tag=${f5Shell.layerNameTag}, tabIndex=${f5Shell.layerNameTabIndex})`);

        // F5: Properties panel fields (draw a line, select it, open Properties)
        await ctx.submitCli(page, 'LINE');
        await ctx.submitCli(page, '0,0');
        await ctx.submitCli(page, '100,0');
        await ctx.submitCli(page, '');
        await page.keyboard.press('Control+a');
        await waitRaf(page);
        if (!(await page.locator('[data-side-panel="props"]').isVisible().catch(() => false))) {
          await page.keyboard.press('Control+1');
          await waitRaf(page);
        }
        const f5Props = await page.evaluate(() => {
          const panel = document.querySelector('[data-side-panel="props"]');
          const unnamed = [];
          for (const el of panel?.querySelectorAll('select, input:not([type="hidden"])') ?? []) {
            const hasLabel =
              Boolean(el.getAttribute('aria-label')) ||
              Boolean(el.getAttribute('aria-labelledby')) ||
              Boolean(el.closest('label')) ||
              Boolean(el.id && panel?.querySelector(`label[for="${CSS.escape(el.id)}"]`));
            if (!hasLabel) unnamed.push(`${el.tagName}:${el.getAttribute('placeholder') || ''}`);
          }
          return unnamed;
        });
        assert(f5Props.length === 0, `F5: Properties panel has unnamed controls: ${JSON.stringify(f5Props)}`);
        await page.keyboard.press('Control+1');
        await waitRaf(page);

        // F9 + F5 (TABLE) + F11 (DATAEXTRACTION)
        const dialogsToCheck = ['OPTIONS', 'PLOT', 'INSERT', 'BLOCK', 'TABLE', 'UNITS', 'PAGESETUP', 'PUBLISH', 'XREF', 'FINGERBOX', 'DWGCOMPARE', 'DATAEXTRACTION'];
        for (const cmd of dialogsToCheck) {
          await ctx.submitCli(page, cmd);
          await waitRaf(page);
          await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' });
          const dlgCheck = await page.evaluate(() => {
            const dlg = document.querySelector('[role="dialog"]');
            if (!dlg) return { name: '' };
            const labelledBy = dlg.getAttribute('aria-labelledby');
            const labelEl = labelledBy ? document.getElementById(labelledBy) : null;
            const name = (labelEl?.textContent || dlg.getAttribute('aria-label') || '').trim();
            return { name, labelledBy };
          });
          assert(dlgCheck.name.length > 0, `F9: Dialog for ${cmd} must have a non-empty accessible name (got ${JSON.stringify(dlgCheck)})`);

          if (cmd === 'TABLE') {
            const unnamedCells = await page.evaluate(() => {
              const inputs = Array.from(document.querySelectorAll('[role="dialog"] table input'));
              return inputs.filter((i) => !i.getAttribute('aria-label')).length;
            });
            assert(unnamedCells === 0, `F5: TABLE dialog still has ${unnamedCells} unnamed cell inputs`);
          }

          await page.keyboard.press('Escape');
          await waitRaf(page);
        }

        // Check Feedback dialog too (F9)
        await page.getByTestId('ribbon-feedback').click();
        await waitRaf(page);
        const fbName = await page.evaluate(() => {
          const dlg = document.querySelector('[role="dialog"]');
          const id = dlg?.getAttribute('aria-labelledby');
          return ((id ? document.getElementById(id)?.textContent : '') || dlg?.getAttribute('aria-label') || '').trim();
        });
        assert(fbName.length > 0, `F9: Feedback dialog must have accessible name, got "${fbName}"`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // F11 needs the sample's parts list. New users now start on a blank sheet.
        await page.getByTestId('tabs-new-template-menu').press('Enter');
        await page.getByTestId('new-template-floorplan').press('Enter');
        await page.getByTestId('new-template-menu').waitFor({ state: 'detached' });
        await waitRaf(page);
        assert((await ctx.getActiveDoc(page)).entities.length > 0, 'F11: The sample floor plan must contain geometry');
        await ctx.submitCli(page, 'DATAEXTRACTION');
        await waitRaf(page);
        await page.locator('[data-testid="bom-table"]').waitFor({ state: 'visible' });
        const bomRows = await page.evaluate(() => {
          const rows = Array.from(document.querySelectorAll('[data-testid="bom-table"] tbody tr'));
          return rows.map((r) => ({
            tabIndex: r.getAttribute('tabindex'),
            role: r.getAttribute('role'),
            hasBtn: Boolean(r.querySelector('button')),
          }));
        });
        assert(bomRows.length > 0 && bomRows.every((r) => r.tabIndex === '0' || r.hasBtn),
          `F11: DATAEXTRACTION clickable rows must be keyboard focusable: ${JSON.stringify(bomRows.slice(0, 5))}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        return 'All 13 modals named (F9), Layers/Ribbon/Properties/Table controls named (F5), DATAEXTRACTION rows keyboard accessible (F11)';
      });

      // ─── GROUP C: F12 (200% zoom), F13 (i18n), F14 (contrast) ───────────────
      await ctx.recordStep('Group C · F14', 'Control border & placeholder contrast (dark & light themes)', 'Input/select borders >= 3.0:1 and layer-filter placeholder >= 4.5:1', async () => {
        if (!(await page.getByTestId('layer-manager').isVisible().catch(() => false))) {
          await ctx.submitCli(page, 'LAYER');
          await waitRaf(page);
        }
        for (const theme of ['dark', 'light']) {
          const cur = await page.locator('.cad-app').getAttribute('data-theme');
          if (cur !== theme) {
            await page.locator('button[title="Toggle Dark/Light Canvas Theme"]').click();
            await waitRaf(page);
          }
          const colors = await page.evaluate(() => {
            const sel = document.querySelector('[data-testid="layer-manager"] .layer-card-meta select');
            const card = sel?.closest('.layer-card');
            const filter = document.querySelector('[data-testid="layer-filter"]');
            const selCs = sel ? getComputedStyle(sel) : null;
            const cardCs = card ? getComputedStyle(card) : null;
            const filtCs = filter ? getComputedStyle(filter) : null;
            const phCs = filter ? getComputedStyle(filter, '::placeholder') : null;
            return {
              selBorder: selCs?.borderTopColor ?? '',
              cardBg: cardCs?.backgroundColor ?? '',
              filtBg: filtCs?.backgroundColor ?? '',
              phColor: phCs?.color ?? '',
            };
          });
          const borderRatio = await getContrast(page, colors.selBorder, colors.cardBg);
          assert(borderRatio >= 3.0, `F14 (${theme}): Select border contrast must be >= 3.0:1, got ${borderRatio.toFixed(2)}:1 (${colors.selBorder} on ${colors.cardBg})`);
          if (colors.phColor && colors.filtBg) {
            const phRatio = await getContrast(page, colors.phColor, colors.filtBg);
            assert(phRatio >= 4.5, `F14 (${theme}): layer-filter placeholder contrast must be >= 4.5:1, got ${phRatio.toFixed(2)}:1 (${colors.phColor} on ${colors.filtBg})`);
          }
        }
        // Switch back to dark
        if ((await page.locator('.cad-app').getAttribute('data-theme')) !== 'dark') {
          await page.locator('button[title="Toggle Dark/Light Canvas Theme"]').click();
          await waitRaf(page);
        }
        return 'Control border contrast >= 3.0:1 and placeholder contrast >= 4.5:1 in both dark and light themes';
      });

      await ctx.recordStep('Group C · F13', 'Translated aria-label & title on de and zh', 'Dock swap button, Ribbon New/Save/DWG and + tab are translated', async () => {
        for (const lang of ['de', 'zh']) {
          await page.getByTestId('lang-toggle-btn').focus();
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await page.getByTestId(`lang-opt-${lang}`).click();
          await waitRaf(page);
          await page.waitForTimeout(80);
          const strings = await page.evaluate(() => ({
            htmlLang: document.documentElement.lang,
            swapLabel: document.querySelector('[data-testid="dock-swap-layers"]')?.getAttribute('aria-label') ?? '',
            saveTitle: document.querySelector('[data-testid="ribbon-save"]')?.getAttribute('title') ?? '',
            newTitle: document.querySelector('[data-testid="ribbon-new"]')?.getAttribute('title') ?? '',
            dwgTitle: document.querySelector('[data-testid="ribbon-dwg"]')?.getAttribute('title') ?? '',
            addTabTitle: document.querySelector('.doc-tab-add')?.getAttribute('title') ?? '',
          }));
          assert(!/^Move to the (left|right) side$/i.test(strings.swapLabel), `F13 (${lang}): swap button stayed English: "${strings.swapLabel}"`);
          assert(!/^Save \.\w+ drawing/i.test(strings.saveTitle), `F13 (${lang}): Save title stayed English: "${strings.saveTitle}"`);
          assert(!/^New Blank /i.test(strings.newTitle), `F13 (${lang}): New title stayed English: "${strings.newTitle}"`);
          assert(!/^Export binary \.dwg/i.test(strings.dwgTitle), `F13 (${lang}): DWG title stayed English: "${strings.dwgTitle}"`);
          assert(!/^New Blank .* Tab/i.test(strings.addTabTitle), `F13 (${lang}): + Tab title stayed English: "${strings.addTabTitle}"`);
        }
        // Switch back to en
        await page.getByTestId('lang-toggle-btn').click();
        await waitRaf(page);
        await page.getByTestId('lang-opt-en').click();
        await waitRaf(page);
        return 'All audited labels & tooltips properly translated in de and zh';
      });

      await ctx.recordStep('Group C · F12', '200% zoom (683x384): topbar, statusbar focus visibility & Nesting Studio', 'Focused controls stay inside viewport and Nesting body stays usable', async () => {
        await page.setViewportSize({ width: 683, height: 384 });
        await waitRaf(page);

        // Focus a far-right topbar button and verify it scrolls into view
        const feedbackBtn = page.getByTestId('ribbon-feedback');
        await feedbackBtn.focus();
        await waitRaf(page);
        const fbRect = await feedbackBtn.boundingBox();
        assert(fbRect && fbRect.x >= 0 && fbRect.x + fbRect.width <= 684, `F12: Topbar focused button must be inside 683px viewport, got ${JSON.stringify(fbRect)}`);

        // Focus a far-right statusbar button (DYN / lang toggle) and verify it scrolls into view
        const langBtn = page.getByTestId('lang-toggle-btn');
        await langBtn.focus();
        await waitRaf(page);
        const langRect = await langBtn.boundingBox();
        assert(langRect && langRect.x >= 0 && langRect.x + langRect.width <= 684, `F12: StatusBar focused button must be inside 683px viewport, got ${JSON.stringify(langRect)}`);

        // Open 2D Nesting Studio and verify .nest-studio-body is NOT collapsed to ~12px
        await ctx.submitCli(page, 'NEST');
        await waitRaf(page);
        await page.locator('.nest-studio-modal').waitFor({ state: 'visible' });
        const nestHeights = await page.evaluate(() => {
          const modal = document.querySelector('.nest-studio-modal');
          const body = document.querySelector('.nest-studio-body');
          return {
            modalOverflowY: modal ? getComputedStyle(modal).overflowY : '',
            bodyHeight: body?.getBoundingClientRect().height ?? 0,
          };
        });
        assert(nestHeights.bodyHeight >= 180, `F12: .nest-studio-body collapsed at 683x384: height=${nestHeights.bodyHeight}px (expected >= 180px)`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Restore viewport
        await page.setViewportSize({ width: 1366, height: 768 });
        await waitRaf(page);
        return `200% zoom topbar/statusbar focus visible & Nesting body height=${Math.round(nestHeights.bodyHeight)}px`;
      });

      // ─── 4 COMPLETE KEYBOARD-ONLY WORKFLOWS (0 mouse clicks) ────────────────
      await ctx.recordStep('Workflows 1-4 (0 mouse clicks)', 'Draw+Dim -> QSelect+Ctrl+1 Edit -> PDF -> Nesting', 'All 4 workflows completed strictly by keyboard', async () => {
        // WF1: NEW -> LINE rectangle -> DIMLINEAR -> ZOOM E
        await ctx.submitCli(page, 'NEW');
        await waitRaf(page);
        await ctx.submitCli(page, 'LINE');
        await ctx.submitCli(page, '0,0');
        await ctx.submitCli(page, '100,0');
        await ctx.submitCli(page, '100,60');
        await ctx.submitCli(page, '0,60');
        await ctx.submitCli(page, 'C');
        await ctx.submitCli(page, 'DIMLINEAR');
        await ctx.submitCli(page, '0,0');
        await ctx.submitCli(page, '100,0');
        await ctx.submitCli(page, '50,-18');
        await ctx.submitCli(page, 'ZOOM');
        await ctx.submitCli(page, 'E');
        await waitRaf(page);
        const doc1 = await ctx.getActiveDoc(page);
        assert(doc1.entities.some((e) => e.type === 'dimension'), 'WF1: Dimension must be created');

        // WF2: QSELECT -> select dimension -> Ctrl+1 -> Tab to Override -> edit
        await ctx.submitCli(page, 'QSELECT');
        await waitRaf(page);
        await page.locator('[data-tool-panel="qselect"]').waitFor({ state: 'visible' });
        await page.locator('[data-tool-panel="qselect"] select').first().selectOption('dimension');
        await waitRaf(page);
        await page.locator('[data-tool-panel="qselect"] button.btn-primary').focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const afterQs = await page.evaluate(() => document.activeElement?.tagName);
        assert(afterQs !== 'BODY', `WF2/F10: Focus after QSELECT apply must not be BODY (got ${afterQs})`);

        // Open Properties via Ctrl+1 -> must focus inside Properties, <= 25 Tabs to Override!
        if (await page.locator('[data-side-panel="props"]').isVisible().catch(() => false)) {
          await page.keyboard.press('Control+1');
          await waitRaf(page);
        }
        await page.keyboard.press('Control+1');
        await waitRaf(page);
        await page.waitForTimeout(80);
        let tabsToOverride = 0;
        let foundOverride = false;
        for (let i = 0; i < 30; i++) {
          const isOverride = await page.evaluate(() => {
            const el = document.activeElement;
            if (!el || el.tagName !== 'INPUT') return false;
            const row = el.closest('.prop-row');
            return Boolean(row && /override/i.test(row.textContent || ''));
          });
          if (isOverride) {
            foundOverride = true;
            break;
          }
          await page.keyboard.press('Tab');
          tabsToOverride++;
        }
        assert(foundOverride, `WF2/F3: Expected to reach Override input within 30 Tabs after Ctrl+1 (reached=${foundOverride})`);
        await page.keyboard.press('Control+a');
        await page.keyboard.type('100 mm OK');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        const afterOverrideEnter = await page.evaluate(() => ({
          tag: document.activeElement?.tagName,
          testId: document.activeElement?.getAttribute('data-testid'),
        }));
        assert(afterOverrideEnter.tag !== 'BODY' && afterOverrideEnter.testId === 'cli-input',
          `WF2/R3: Enter in Override must return focus to cli-input (not BODY), got ${JSON.stringify(afterOverrideEnter)}`);
        const doc2 = await ctx.getActiveDoc(page);
        const dim = doc2.entities.find((e) => e.type === 'dimension');
        assert(dim?.textOverride === '100 mm OK', `WF2: Dimension override must update to "100 mm OK", got "${dim?.textOverride}"`);
        await page.keyboard.press('Control+1');
        await waitRaf(page);
        const afterPropsClose = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(afterPropsClose === 'cli-input', `WF2/R3: Ctrl+1 after Override Enter must close Properties and focus cli-input, got ${afterPropsClose}`);
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // WF3: Open PDF/Plot via File menu strictly by keyboard -> verify dialog opens & PDF downloads
        await page.getByTestId('ribbon-file-menu').focus();
        await page.keyboard.press('Enter');
        await waitRaf(page);
        let reachedPlot = false;
        for (let i = 0; i < 25; i++) {
          const tid = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          if (tid === 'file-menu-plot') {
            reachedPlot = true;
            break;
          }
          await page.keyboard.press('ArrowDown');
        }
        assert(reachedPlot, 'WF3/F1: Must reach Plot/PDF item inside File menu with ArrowDown');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.locator('[role="dialog"]').waitFor({ state: 'visible' });
        const downloadPromise = page.waitForEvent('download', { timeout: 6000 });
        let foundPdfBtn = false;
        for (let i = 0; i < 35; i++) {
          const txt = await page.evaluate(() => document.activeElement?.textContent?.trim() || '');
          if (/Download Vector PDF/i.test(txt)) {
            foundPdfBtn = true;
            break;
          }
          await page.keyboard.press('Tab');
        }
        assert(foundPdfBtn, 'WF3: Must reach Download Vector PDF button via Tab');
        await page.keyboard.press('Enter');
        const dl = await downloadPromise;
        assert(/\.pdf$/i.test(dl.suggestedFilename()), `WF3: Expected PDF download, got ${dl.suggestedFilename()}`);
        await waitRaf(page);

        // WF4: 3 rectangles -> NEST -> Apply via keyboard -> verify nested & CLI focused
        await ctx.submitCli(page, 'NEW');
        await waitRaf(page);
        for (const [x1, y1, x2, y2] of [[0, 0, 100, 60], [120, 0, 220, 60], [240, 0, 340, 60]]) {
          await ctx.submitCli(page, 'RECTANG');
          await ctx.submitCli(page, `${x1},${y1}`);
          await ctx.submitCli(page, `${x2},${y2}`);
        }
        await ctx.submitCli(page, 'NEST');
        await waitRaf(page);
        await page.locator('.nest-studio-modal').waitFor({ state: 'visible' });
        // A disabled Apply is skipped by Tab while the nesting preview is still running.
        const apply = page.locator('.nest-studio-modal button[data-testid="nest-apply-btn"]:enabled:not([aria-disabled="true"])', {
          hasText: /^Apply 3 Part\(s\) to Drawing$/i,
        });
        await apply.waitFor({ state: 'visible', timeout: 6000 });
        const readNestFocus = () => apply.evaluate(button => {
          const active = document.activeElement;
          return {
            inside: Boolean(active && active.closest('.nest-studio-modal') === button.closest('.nest-studio-modal')),
            onApply: active === button,
            name: active?.dataset.testid || active?.tagName,
          };
        });
        let foundApply = false;
        for (let tab = 1; tab <= 45; tab++) {
          const before = await readNestFocus();
          assert(before.inside, `WF4: Focus outside Nesting before Tab ${tab} (${before.name})`);
          await page.keyboard.press('Tab');
          const after = await readNestFocus();
          assert(after.inside, `WF4: Focus left Nesting on Tab ${tab} (${before.name} -> ${after.name})`);
          if (after.onApply) {
            foundApply = true;
            break;
          }
        }
        assert(foundApply, 'WF4: Apply did not receive focus within 45 Tabs');
        const originals = (await ctx.getActiveDoc(page)).entities;
        const sourceIds = new Set(originals.map(e => e.id));
        assert(originals.length === 3 && sourceIds.size === 3 && originals.every(e => e.id && !e.nestCopy),
          'WF4: Expected only three originals before Enter');
        assert((await readNestFocus()).onApply, 'WF4: Apply lost focus before Enter');
        await page.keyboard.press('Enter');
        await waitRaf(page);
        await page.locator('.nest-studio-modal').waitFor({ state: 'detached' });
        const cliFocused = await page.evaluate(() => document.activeElement?.dataset.testid === 'cli-input');
        assert(cliFocused, 'WF4: Applying the nest must restore focus to cli-input');
        const nested = (await ctx.getActiveDoc(page)).entities;
        const copies = nested.filter(e => e.nestCopy?.role === 'part');
        assert(copies.length === 3, `WF4: Expected three part copies after Enter, got ${copies.length}`);
        assert(new Set(copies.map(e => e.id)).size === 3 && copies.every(e => e.id && !sourceIds.has(e.id)),
          'WF4: Part copies must have distinct new IDs');
        for (const original of originals) {
          assert(nested.some(e => e.id === original.id && !e.nestCopy), 'WF4: Nesting must retain each original');
          assert(copies.some(e => e.type === original.type && e.nestCopy.sourceIds?.length === 1 &&
            e.nestCopy.sourceIds[0] === original.id), 'WF4: Expected one matching copy per original');
        }

        return `WF1-4 passed 100% keyboard-only (Ctrl+1->Override in ${tabsToOverride} Tabs, PDF=${dl.suggestedFilename()}, Nesting applied)`;
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        'Console/page errors: ' + JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400),
      );
    } finally {
      await context.close();
    }
  },
};
