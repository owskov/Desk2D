/**
 * 8.G[cleanup_xref_purge_attsync] — oprydning-xref-01:
 *   1) PURGE keeps blocks used by leaders (leader.blockName) and empty settings.dimLayer.
 *   2) RENAME on a layer updates settings.dimLayer so new dimensions stay on that layer.
 *   3) LAYMRG and LAYDEL only act on host objects (never Xref entities on a same-named layer),
 *      report accurate host counts, and show a short note that matching Xref layers stay unchanged.
 *   4) ATTSYNC finds and syncs block copies nested inside other blocks, preserves existing values,
 *      leaves Xref blocks alone, and reports up-to-date only when nested copies are synced too.
 *   5) Every action is one Undo step; Ctrl+Z restores the drawing completely.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function syntheticF2d() {
  const now = new Date().toISOString();
  const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
  return JSON.stringify({
    format: 'Free2dCad',
    schemaVersion: 4,
    document: {
      id: 'doc-cleanup-xref',
      name: 'CleanupXrefTest',
      version: '4.0.0',
      currentLayer: '0',
      activeSpace: 'model',
      camera: { x: 40, y: 20, zoom: 3 },
      ucs: { origin: { x: 0, y: 0 }, rotation: 0 },
      namedViews: [],
      createdAt: now,
      modifiedAt: now,
      layers: [
        { name: '0', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'DIMS', color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
        { name: 'Walls', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'Arch', color: '#f59e0b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'Assembly', color: '#34d399', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'UNUSED_L', color: '#94a3b8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      ],
      settings: {
        units: 'mm',
        precision: 2,
        gridVisible: true,
        gridSpacing: 10,
        gridMajorEvery: 5,
        snapEnabled: false,
        snapSpacing: 5,
        ortho: false,
        polar: true,
        polarAngleDeg: 45,
        osnapEnabled: true,
        osnapModes: {
          endpoint: true, midpoint: true, center: true, geometricCenter: true, quadrant: true,
          intersection: true, perpendicular: true, tangent: true, nearest: false, node: true,
          extension: true, parallel: false, insertion: true,
        },
        otrack: true,
        dynInput: true,
        showLineweights: false,
        ltscale: 1,
        pdmode: 34,
        pdsize: 6,
        filletRadius: 10,
        chamferDist1: 10,
        chamferDist2: 10,
        offsetDist: 10,
        hatchPattern: 'ANSI31',
        dimLayer: 'DIMS',
        hatchScale: 1,
        hatchAngle: 0,
        textHeight: 10,
        polygonSides: 6,
        donutInner: 10,
        donutOuter: 20,
        mlineWidth: 20,
        mlineJustification: 'zero',
        wipeoutFrame: true,
      },
      dimStyle: {
        name: 'ISO-25', textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4,
        precision: 2, unitSuffix: '', scale: 1, tickStyle: 'arrow', textColor: 'BYLAYER', lineColor: 'BYLAYER',
      },
      dimStyles: [
        {
          name: 'ISO-25', textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4,
          precision: 2, unitSuffix: '', scale: 1, tickStyle: 'arrow', textColor: 'BYLAYER', lineColor: 'BYLAYER',
        },
      ],
      textStyles: [
        { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
      ],
      currentTextStyle: 'Standard',
      layouts: [
        { id: 'layout-1', name: 'Layout 1 (A3)', paperEntities: [{ ...base, id: 'sheet_line', type: 'line', layer: '0', p1: { x: 10, y: 10 }, p2: { x: 30, y: 10 } }], paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: true, title: '', author: '', drawingNumber: '', revision: '' },
      ],
      blocks: {
        TAG_BUBBLE: {
          name: 'TAG_BUBBLE',
          basePoint: { x: 0, y: 0 },
          entities: [{ ...base, id: 'tb_c', type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 5 }],
        },
        UNUSED_BLK: {
          name: 'UNUSED_BLK',
          basePoint: { x: 0, y: 0 },
          entities: [{ ...base, id: 'ub_l', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
        },
        INNER: {
          name: 'INNER',
          basePoint: { x: 0, y: 0 },
          entities: [{ ...base, id: 'in_l', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 15, y: 0 } }],
          attDefs: [
            { tag: 'ID', prompt: 'ID', defaultValue: 'DEF-ID', position: { x: 0, y: 4 }, height: 3 },
            { tag: 'NEW_FIELD', prompt: 'New', defaultValue: 'NEW-DEF', position: { x: 0, y: 9 }, height: 3 },
          ],
        },
        OUTER: {
          name: 'OUTER',
          basePoint: { x: 0, y: 0 },
          entities: [
            {
              ...base,
              id: 'nested_inner',
              type: 'insert',
              layer: '0',
              blockName: 'INNER',
              position: { x: 5, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              attributes: { ID: 'KEEP-ME' },
            },
          ],
        },
      },
      entities: [
        { ...base, id: 'host_wall', type: 'line', layer: 'Walls', p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
        { ...base, id: 'host_arch', type: 'line', layer: 'Arch', p1: { x: 0, y: 30 }, p2: { x: 80, y: 30 } },
        {
          ...base,
          id: 'ldr_tag',
          type: 'leader',
          layer: '0',
          points: [{ x: 10, y: 10 }, { x: 30, y: 20 }],
          text: 'T1',
          textHeight: 3,
          blockName: 'TAG_BUBBLE',
        },
        {
          ...base,
          id: 'top_inner',
          type: 'insert',
          layer: '0',
          blockName: 'INNER',
          position: { x: 0, y: 50 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          attributes: { ID: 'TOP-1', NEW_FIELD: 'TOP-OK' },
        },
        {
          ...base,
          id: 'top_outer',
          type: 'insert',
          layer: 'Assembly',
          blockName: 'OUTER',
          position: { x: 40, y: 50 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
        {
          ...base,
          id: 'xref_plan',
          type: 'xref',
          layer: '0',
          name: 'RefPlan',
          fileName: 'RefPlan.f2d',
          position: { x: 100, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          loaded: true,
          layers: [
            { name: 'Walls', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
          ],
          entities: [
            { ...base, id: 'xr_w1', type: 'line', layer: 'Walls', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
            { ...base, id: 'xr_w2', type: 'line', layer: 'Walls', p1: { x: 0, y: 10 }, p2: { x: 40, y: 10 } },
          ],
        },
      ],
    },
  });
}

export default {
  id: 'cleanup_xref_purge_attsync',
  title: 'PURGE keeps leader blocks & dimLayer, RENAME updates dimLayer, LAYMRG/LAYDEL spare Xrefs, ATTSYNC updates nested blocks',
  commands: ['ERASE', 'OOPS', 'PURGE', 'RENAME', 'LAYMRG', 'LAYDEL', 'ATTSYNC', 'UNDO'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, waitRaf, submitCli, recordStep } = ctx;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2d-cleanup-xref-'));
    const f2dFile = path.join(tmp, 'cleanup_xref_test.f2d');
    fs.writeFileSync(f2dFile, syntheticF2d(), 'utf8');

    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    const state = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
    const escAll = async () => { await key('Escape'); await key('Escape'); };
    const click = async (x, y) => {
      const p = await worldToPagePoint(page, x, y);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const chip = (re) => page.locator('.cli-opt-chip', { hasText: re }).first();
    const historyText = () => page.evaluate(() => Array.from(document.querySelectorAll('.cli-log-line')).map((n) => n.textContent || '').join('\n'));

    try {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
      await chooser.setFiles(f2dFile);
      await page.waitForFunction(
        (n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').includes(n),
        path.basename(f2dFile),
        { timeout: 10000 },
      );
      await waitRaf(page);
      for (const input of ['ZOOM', 'W', '-20,-20', '160,80']) await submitCli(page, input);
      await escAll();

      await recordStep('PURGE keeps leader block and dimLayer', 'PURGE > Undo', 'Removes unused only, one Undo restores', async () => {
        const depth = (await state()).undoDepth;
        await submitCli(page, 'PURGE');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(Boolean(doc.blocks.TAG_BUBBLE), 'PURGE must keep TAG_BUBBLE used by leader.blockName');
        assert(!doc.blocks.UNUSED_BLK, 'PURGE must remove UNUSED_BLK');
        assert(doc.layers.some((l) => l.name === 'DIMS'), 'PURGE must keep empty settings.dimLayer (DIMS)');
        assert(!doc.layers.some((l) => l.name === 'UNUSED_L'), 'PURGE must remove UNUSED_L');
        assert((await state()).undoDepth === depth + 1, 'PURGE must be one Undo step');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(Boolean(doc.blocks.UNUSED_BLK) && doc.layers.some((l) => l.name === 'UNUSED_L'), 'Undo must restore purged block and layer');
        return 'Kept TAG_BUBBLE and DIMS, purged UNUSED_BLK and UNUSED_L, Undo restored both';
      });

      await recordStep('RENAME layer updates settings.dimLayer', 'RENAME > L > DIMS > MAAL > Undo', 'dimLayer follows rename in one Undo step', async () => {
        const depth = (await state()).undoDepth;
        for (const input of ['RENAME', 'L', 'DIMS', 'MAAL']) await submitCli(page, input);
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        assert(doc.settings.dimLayer === 'MAAL', `RENAME must update settings.dimLayer to MAAL (got ${doc.settings.dimLayer})`);
        assert((await state()).undoDepth === depth + 1, 'RENAME must be one Undo step');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(doc.settings.dimLayer === 'DIMS', 'Undo must restore settings.dimLayer to DIMS');
        await key('Control+y');
        doc = await getActiveDoc(page);
        assert(doc.settings.dimLayer === 'MAAL', 'Redo must restore settings.dimLayer to MAAL');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(doc.settings.dimLayer === 'DIMS', 'Second Undo must restore settings.dimLayer to DIMS');
        return 'RENAME updated settings.dimLayer to MAAL; Undo/Redo restored DIMS/MAAL';
      });

      await recordStep('LAYMRG spares Xref with same layer name', 'Click host Walls line > LAYMRG > click Arch > Yes > Undo', 'Exact host count + Xref note + Xref untouched', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await click(40, 0);
        await submitCli(page, 'LAYMRG');
        await waitRaf(page);
        await click(40, 30);
        const s = await state();
        assert(s.activeCommand?.mode === 'LAYMRG_CONFIRM', `Expected LAYMRG_CONFIRM (got ${s.activeCommand?.mode})`);
        assert(s.activeCommand.prompt.includes('1 in the drawing'), `Count must be 1 host object, not Xref objects: ${s.activeCommand.prompt}`);
        assert(/attached references is left unchanged/i.test(await historyText()), 'LAYMRG confirmation must note matching Xref layer is unchanged');
        await chip(/^Yes/).click();
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        const xr = doc.entities.find((e) => e.type === 'xref');
        assert(!doc.layers.some((l) => l.name === 'Walls'), 'Host Walls layer must be merged away');
        assert(doc.entities.find((e) => e.id === 'host_wall')?.layer === 'Arch', 'Host line must move to Arch');
        assert(xr && xr.entities.length === 2 && xr.entities.every((e) => e.layer === 'Walls'), 'Xref entities on Walls must stay untouched');
        assert((await state()).undoDepth === depth + 1, 'LAYMRG must be one Undo step');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(doc.layers.some((l) => l.name === 'Walls') && doc.entities.find((e) => e.id === 'host_wall')?.layer === 'Walls', 'Undo must restore Walls');
        return 'Count matched host only (1), Xref Walls stayed untouched, Undo restored';
      });

      await recordStep('LAYDEL spares Xref with same layer name', 'Click host Walls line > LAYDEL > Undo', 'Host deleted, Xref untouched, note logged', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await click(40, 0);
        await submitCli(page, 'LAYDEL');
        await waitRaf(page);
        assert((await getActiveDoc(page)).layers.some((l) => l.name === 'Walls'), 'LAYDEL must wait for confirmation');
        await submitCli(page, 'D');
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        const xr = doc.entities.find((e) => e.type === 'xref');
        assert(!doc.layers.some((l) => l.name === 'Walls'), 'Host Walls layer must be deleted');
        assert(!doc.entities.some((e) => e.id === 'host_wall'), 'Host line on Walls must be deleted');
        assert(xr && xr.entities.length === 2 && xr.entities.every((e) => e.layer === 'Walls'), 'Xref entities on Walls must stay untouched after LAYDEL');
        assert(/LAYDEL:.*attached references is left unchanged/i.test(await historyText()), 'LAYDEL must log short Xref-unchanged note');
        assert((await state()).undoDepth === depth + 1, 'LAYDEL must be one Undo step');
        await key('Control+z');
        doc = await getActiveDoc(page);
        assert(doc.layers.some((l) => l.name === 'Walls') && doc.entities.some((e) => e.id === 'host_wall'), 'Undo must restore deleted layer and host line');
        return 'Host Walls deleted, Xref Walls untouched, note logged, Undo restored';
      });

      await recordStep('ATTSYNC syncs nested block copy and preserves values', 'ATTSYNC > Sync 1 copy > ATTSYNC again > Undo', 'Nested INNER synced, KEEP-ME preserved', async () => {
        await escAll();
        const depth = (await state()).undoDepth;
        await submitCli(page, 'ATTSYNC');
        await page.waitForSelector('[data-testid="attsync-all-btn"]', { timeout: 5000 });
        await page.locator('[data-testid="attsync-all-btn"]').click();
        await waitRaf(page);
        let doc = await getActiveDoc(page);
        const nested = doc.blocks.OUTER.entities.find((e) => e.type === 'insert');
        assert(nested?.attributes?.ID === 'KEEP-ME' && nested?.attributes?.NEW_FIELD === 'NEW-DEF',
          `Nested INNER must preserve KEEP-ME and add NEW-DEF (got ${JSON.stringify(nested?.attributes)})`);
        assert((await state()).undoDepth === depth + 1, 'ATTSYNC must be one Undo step');

        await submitCli(page, 'ATTSYNC');
        await waitRaf(page);
        assert((await historyText()).includes('ATTSYNC: All block copies already have every field — nothing to sync.'),
          'Second ATTSYNC must report everything is in sync');
        await key('Control+z');
        doc = await getActiveDoc(page);
        const undone = doc.blocks.OUTER.entities.find((e) => e.type === 'insert');
        assert(undone?.attributes?.ID === 'KEEP-ME' && !('NEW_FIELD' in (undone?.attributes ?? {})), 'Undo must restore nested block attributes');
        return 'Nested copy synced with preserved value, second ATTSYNC up to date, Undo restored';
      });

      await recordStep('OOPS after PURGE', 'Erase nested copy > PURGE > OOPS > three single undos',
        'Geometry and layer return together, each Undo reverses exactly one operation', async () => {
          await escAll();
          const depth = (await state()).undoDepth;
          const check = async (delta, copy, definition) => {
            const d = await getActiveDoc(page);
            assert((await state()).undoDepth === depth + delta, 'Unexpected undo depth at ' + delta);
            assert(d.entities.some((e) => e.id === 'top_outer') === copy, 'Unexpected copy at ' + delta);
            assert(d.layers.some((l) => l.name === 'Assembly') === definition, 'Unexpected layer at ' + delta);
            assert(Boolean(d.blocks.OUTER) === definition, 'Unexpected block at ' + delta);
            if (definition) assert(d.blocks.OUTER.entities[0].attributes.ID === 'KEEP-ME', 'Lost nested value');
          };
          await click(52, 50);
          await submitCli(page, 'ERASE');
          await check(1, false, true);
          await submitCli(page, 'PURGE');
          await check(2, false, false);
          const saved = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
          await submitCli(page, 'OOPS');
          await waitRaf(page);
          await check(3, true, true);
          await escAll();
          await click(52, 50);
          assert((await state()).selectionIds.includes('top_outer'), 'Restored geometry cannot be picked');
          await escAll();
          await key('Control+z');
          await check(2, false, false);
          await key('Control+z');
          await check(1, false, true);
          await key('Control+z');
          await check(0, true, true);
          await page.locator('[data-testid^="space-tab-"]:not([data-testid="space-tab-model"])').first().click();
          await waitRaf(page);
          // ERASE works on the sheet's own objects (papirrum-skriv): with nothing picked it only asks, and Esc leaves
          // both the sheet and the model as they were.
          await submitCli(page, 'ERASE');
          assert((await state()).activeSpace !== 'model' && (await state()).activeCommand?.name === 'ERASE', 'ERASE must start on the sheet');
          await escAll();
          assert(!(await state()).activeCommand, 'Esc must end ERASE on the sheet');
          assert((await getActiveDoc(page)).layouts[0].paperEntities.some((e) => e.id === 'sheet_line'), 'Lost sheet geometry');
          await check(0, true, true);
          await page.getByTestId('space-tab-model').click();
          await waitRaf(page);
          const [open] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await open.setFiles({ name: 'purged.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(saved) });
          await page.waitForFunction(() => document.querySelector('.doc-tab.active')?.title.includes('purged.f2d'));
          await submitCli(page, 'OOPS');
          const reopened = await getActiveDoc(page);
          assert(!reopened.blocks.OUTER && !reopened.entities.some((e) => e.id === 'top_outer'), 'OOPS leaked into reopened file');
          return 'Restored and picked nested geometry, reversed each step, refused sheet erase, no OOPS after reopen';
        });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
      return 'PURGE, RENAME, LAYMRG, LAYDEL, ATTSYNC and single-step Undo all verified end-to-end';
    } finally {
      await context.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
