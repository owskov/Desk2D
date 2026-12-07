// test-lab/e2e/08-groups/split_parts.mjs
// Per-feature-group Suite 08 L3 real-user workflow test for Split Parts Studio (SPLITPARTS).
import fs from 'node:fs';
import zlib from 'node:zlib';

/**
 * Minimal standard ZIP archive reader (supports Stored method 0 & Deflate method 8)
 * so Suite 08 can inspect exact exported `.dxf` & `parts_bom.csv` contents on disk.
 */
function parseZipBuffer(buf) {
  const entries = new Map();
  // Locate End of Central Directory record (PK\x05\x06) scanning backwards
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: EOCD signature not found');
  const cdEntryCount = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < cdEntryCount; idx++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at offset ${cdOffset}`);
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for "${name}" at offset ${localHeaderOffset}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);
    entries.set(name, data);
  }
  return entries;
}

/** Extract DXF group code/value pairs from an ASCII DXF string. */
function parseDxfPairs(dxfText) {
  const lines = dxfText.replace(/\r\n/g, '\n').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push([code, lines[i + 1]]);
  }
  return pairs;
}

/** Extract $CUSTOMPROPERTYTAG/$CUSTOMPROPERTY map and entity geometry bounds from a DXF string. */
function inspectExportedDxf(dxfText) {
  const pairs = parseDxfPairs(dxfText);
  let acadVer = '';
  const customProperties = {};
  let pendingTag = null;
  let inEntities = false;
  let currentEntity = null;
  const entityCounts = {};
  const lwVertices = [];
  const circles = [];

  const flushEntity = () => {
    if (!currentEntity) return;
    entityCounts[currentEntity.type] = (entityCounts[currentEntity.type] || 0) + 1;
    if (currentEntity.type === 'CIRCLE') {
      circles.push({ x: currentEntity.cx, y: currentEntity.cy, r: currentEntity.r });
    }
    currentEntity = null;
  };

  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i];
    if (code === 9 && val.trim() === '$ACADVER' && i + 1 < pairs.length && pairs[i + 1][0] === 1) {
      acadVer = pairs[i + 1][1].trim();
    }
    if (code === 9 && val.trim() === '$CUSTOMPROPERTYTAG' && i + 1 < pairs.length && pairs[i + 1][0] === 1) {
      pendingTag = pairs[i + 1][1];
    } else if (code === 9 && val.trim() === '$CUSTOMPROPERTY' && i + 1 < pairs.length && pairs[i + 1][0] === 1) {
      if (pendingTag !== null) {
        customProperties[pendingTag] = pairs[i + 1][1];
        pendingTag = null;
      }
    }

    if (code === 2 && val.trim() === 'ENTITIES') {
      inEntities = true;
      continue;
    }
    if (inEntities && code === 0 && val.trim() === 'ENDSEC') {
      flushEntity();
      inEntities = false;
      continue;
    }
    if (!inEntities) continue;

    if (code === 0) {
      flushEntity();
      currentEntity = { type: val.trim(), cx: 0, cy: 0, r: 0, lastX: null };
      continue;
    }
    if (!currentEntity) continue;
    if (currentEntity.type === 'LWPOLYLINE') {
      if (code === 10) currentEntity.lastX = Number.parseFloat(val);
      else if (code === 20 && currentEntity.lastX !== null) {
        lwVertices.push({ x: currentEntity.lastX, y: Number.parseFloat(val) });
        currentEntity.lastX = null;
      }
    } else if (currentEntity.type === 'CIRCLE') {
      if (code === 10) currentEntity.cx = Number.parseFloat(val);
      else if (code === 20) currentEntity.cy = Number.parseFloat(val);
      else if (code === 40) currentEntity.r = Number.parseFloat(val);
    }
  }

  return { acadVer, customProperties, entityCounts, lwVertices, circles };
}

export default {
  id: 'split_parts',
  title: 'Split Parts Studio: Core Ribbon, Verb/Noun-First, Exact ZIP/DXF/BOM Disk Verification, Open Tabs, DWG Safeguard, Cleanup & Undo',
  commands: ['SPLITPARTS'],
  async run(ctx) {
    // Open in default Core mode (enablePreview: false) to prove Split Parts is graduated and directly reachable in Core Ribbon!
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;

    try {
      await startBlankViaRibbon(page);

      // Step 1: Core Ribbon reachability + Verb-First on blank drawing (zero dead-end modal + Esc cancel)
      await recordStep('Split Parts Studio', 'Ribbon Output -> Split Parts (Core mode)', 'Verb-First (0 selection / blank)', async () => {
        await clickRibbonTab(page, 'Output');
        const splitBtn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Split Parts$/i }).first();
        await splitBtn.waitFor({ state: 'visible', timeout: 4000 });
        const cmdAttr = await splitBtn.getAttribute('data-ribbon-cmd');
        assert(cmdAttr === 'SPLITPARTS', `Expected Split Parts Ribbon button data-ribbon-cmd="SPLITPARTS", got "${cmdAttr}"`);
        await splitBtn.click();
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });

        const modalInfo = await inspectOpenModalForDeadEnd(page);
        assert(modalInfo.open && !modalInfo.isDeadEnd, `Verb-first blank Split Parts modal was flagged as dead-end: ${JSON.stringify(modalInfo)}`);
        assert(await page.locator('[data-testid="split-empty-state"]').isVisible(), 'Expected empty-state guidance on blank drawing');
        const loadBtn = page.locator('[data-testid="split-load-files-cta"]');
        assert(await loadBtn.isVisible() && !(await loadBtn.isDisabled()), 'Expected enabled Load CAD File(s) escape hatch on blank drawing');

        // Esc cancels cleanly without leaving any modal behind
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 4000 });
        return 'Core Ribbon button visible (SPLITPARTS), blank verb-first modal non-dead-end with Load CAD File(s) CTA, Esc closes cleanly';
      });

      // Step 2: Build realistic 2-part customer sheet (with bolt hole, BORDER frame, DK/EN labels) + CLI entry + DWG metadata safeguard
      await recordStep('Split Parts Studio', 'CLI SPLITPARTS + Tab 3 DWG Safeguard', 'Border Peel + Actionable Error Guidance', async () => {
        // Draw explicit BORDER frame (-40,-40 -> 340,120) on layer BORDER to verify automatic border-frame peeling
        await submitCli(page, '-LAYER');
        await submitCli(page, 'M');
        await submitCli(page, 'BORDER');
        await submitCli(page, '');
        await submitCli(page, 'RECTANG');
        await submitCli(page, '-40,-40');
        await submitCli(page, '340,120');

        // Switch back to Home tab and layer 0 for cutting parts & labels
        await clickRibbonTab(page, 'Home');
        await page.locator('.layer-dropdown').selectOption('0');
        await waitRaf(page);

        // Part 1: 120x80 plate at (0,0) with central R=10 bolt hole at (60,40) + Danish shop-floor label below
        await submitCli(page, 'RECTANG');
        await submitCli(page, '0,0');
        await submitCli(page, '120,80');
        await submitCli(page, 'CIRCLE');
        await submitCli(page, '60,40');
        await submitCli(page, '10');
        await submitCli(page, 'TEXT');
        await submitCli(page, '5,-18');
        await submitCli(page, 'Pos 101 - S355 8mm - 4 stk - Bukkes');

        // Part 2: 80x60 plate at (220,0) + English label below
        await submitCli(page, 'RECTANG');
        await submitCli(page, '220,0');
        await submitCli(page, '300,60');
        await submitCli(page, 'TEXT');
        await submitCli(page, '225,-18');
        await submitCli(page, 'Pos 102 - AISI 304 3mm - 2 pcs');
        await page.keyboard.press('Escape');
        await waitRaf(page);

        // Launch via CLI SPLITPARTS command
        await submitCli(page, 'SPLITPARTS');
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });
        await page.waitForSelector('[data-testid="split-part-row-1"]', { timeout: 5000 });
        await page.waitForSelector('[data-testid="split-part-row-2"]', { timeout: 5000 });

        const countText = await page.locator('[data-testid="split-part-count-pill"]').innerText();
        assert(/2\s*(part|emne)/i.test(countText), `Expected 2 parts detected (with BORDER frame peeled), got "${countText}"`);

        const listText = await page.locator('[data-testid="split-parts-list"]').innerText();
        assert(
          listText.includes('101_S355_8mm_4x.dxf') && listText.includes('102_AISI_304_3mm_2x.dxf'),
          `Parsed part metadata/filenames missing in list: ${listText.slice(0, 240)}`,
        );

        // Trigger DWG metadata-loss safeguard: switch to Tab 3, pick DWG, disable BOM CSV -> alert must appear across tabs with 1-click fix!
        await page.locator('[data-testid="split-tab-export"]').click();
        await page.locator('[data-testid="split-export-format"]').selectOption('dwg');
        const bomCheckbox = page.locator('.split-check-grid input[type="checkbox"]').first();
        if (await bomCheckbox.isChecked()) await bomCheckbox.uncheck();
        const manifestCheckbox = page.locator('.split-check-grid input[type="checkbox"]').nth(1);
        if (await manifestCheckbox.isChecked()) await manifestCheckbox.uncheck();

        // Switch back to Tab 1 and verify the global DWG safeguard banner stays visible above the footer!
        await page.locator('[data-testid="split-tab-parts"]').click();
        const dwgAlert = page.locator('[data-testid="split-dwg-dataloss-bar"]');
        await dwgAlert.waitFor({ state: 'visible', timeout: 4000 });
        // Click 1-click remediation ("Switch to DXF") and confirm banner clears
        await dwgAlert.locator('button.btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-dwg-dataloss-bar"]'), null, { timeout: 3000 });

        // Re-enable BOM CSV on Tab 3 for ZIP export verification
        await page.locator('[data-testid="split-tab-export"]').click();
        if (!(await bomCheckbox.isChecked())) await bomCheckbox.check();

        return 'CLI SPLITPARTS detected 2 parts + peeled BORDER frame; DWG metadata-loss banner visible across tabs with 1-click DXF remediation';
      });

      // Step 3: Custom free property field (KundeProvenu) + exact ZIP export & on-disk DXF/BOM verification
      await recordStep('Split Parts Studio', 'Tab 3 Custom Field -> Export ZIP', 'Exact On-Disk DXF + BOM CSV Verification', async () => {
        await page.locator('[data-testid="split-free-field-name"]').fill('KundeProvenu');
        await page.locator('[data-testid="split-free-field-template"]').fill('{material} {thickness} | {qty}x | {remainder}');
        await page.locator('[data-testid="split-filename-template"]').fill('{part}_{material}_{qty}x');
        await waitRaf(page);

        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.locator('[data-testid="split-export-zip-btn"]').click(),
        ]);
        const zipPath = await download.path();
        assert(zipPath && fs.existsSync(zipPath), `Expected downloaded ZIP file on disk, got "${zipPath}"`);
        const zipEntries = parseZipBuffer(fs.readFileSync(zipPath));
        const names = Array.from(zipEntries.keys()).sort();

        assert(zipEntries.has('101_S355_4x.dxf'), `Missing 101_S355_4x.dxf in ZIP: ${JSON.stringify(names)}`);
        assert(zipEntries.has('102_AISI_304_2x.dxf'), `Missing 102_AISI_304_2x.dxf in ZIP: ${JSON.stringify(names)}`);
        const bomEntryName = names.find((n) => n === 'parts_bom.csv' || n.endsWith('_parts_bom.csv'));
        assert(bomEntryName, `Missing *_parts_bom.csv in ZIP: ${JSON.stringify(names)}`);

        // Inspect Part 101 DXF: AC1024 upgrade, custom properties, LWPOLYLINE + CIRCLE hole at (0,0) origin, zero leaked TEXT entities
        const dxf101 = inspectExportedDxf(zipEntries.get('101_S355_4x.dxf').toString('utf8'));
        assert(dxf101.acadVer === 'AC1024', `Expected AC1024 upgrade for custom properties in Part 101 DXF, got "${dxf101.acadVer}"`);
        assert(dxf101.customProperties.KundeProvenu === 'S355 8mm | 4x | Bukkes', `Unexpected KundeProvenu in Part 101 DXF: ${JSON.stringify(dxf101.customProperties)}`);
        assert(dxf101.customProperties.PartName === '101' && dxf101.customProperties.Material === 'S355' && dxf101.customProperties.Quantity === '4', `Structured properties mismatch in Part 101 DXF: ${JSON.stringify(dxf101.customProperties)}`);
        assert((dxf101.entityCounts.LWPOLYLINE || 0) === 1 && (dxf101.entityCounts.CIRCLE || 0) === 1, `Expected 1 LWPOLYLINE + 1 CIRCLE in Part 101 DXF, got ${JSON.stringify(dxf101.entityCounts)}`);
        assert((dxf101.entityCounts.TEXT || 0) === 0 && (dxf101.entityCounts.MTEXT || 0) === 0, `Source text should be stripped on move-to-property in Part 101 DXF: ${JSON.stringify(dxf101.entityCounts)}`);
        const minX101 = Math.min(...dxf101.lwVertices.map((v) => v.x));
        const minY101 = Math.min(...dxf101.lwVertices.map((v) => v.y));
        const maxX101 = Math.max(...dxf101.lwVertices.map((v) => v.x));
        const maxY101 = Math.max(...dxf101.lwVertices.map((v) => v.y));
        assert(Math.abs(minX101) < 1e-3 && Math.abs(minY101) < 1e-3 && Math.abs(maxX101 - 120) < 1e-3 && Math.abs(maxY101 - 80) < 1e-3, `Part 101 bounds not aligned to (0,0)-(120,80): [${minX101},${minY101}]..[${maxX101},${maxY101}]`);
        assert(dxf101.circles.length === 1 && Math.abs(dxf101.circles[0].x - 60) < 1e-3 && Math.abs(dxf101.circles[0].y - 40) < 1e-3 && Math.abs(dxf101.circles[0].r - 10) < 1e-3, `Part 101 bolt hole mismatch: ${JSON.stringify(dxf101.circles)}`);

        // Inspect Part 102 DXF: translated from world x=220..300 down to origin (0,0)-(80,60)!
        const dxf102 = inspectExportedDxf(zipEntries.get('102_AISI_304_2x.dxf').toString('utf8'));
        assert(dxf102.acadVer === 'AC1024', `Expected AC1024 in Part 102 DXF, got "${dxf102.acadVer}"`);
        assert(dxf102.customProperties.Material === 'AISI 304' && dxf102.customProperties.Thickness === '3mm' && dxf102.customProperties.Quantity === '2', `Part 102 properties mismatch: ${JSON.stringify(dxf102.customProperties)}`);
        const minX102 = Math.min(...dxf102.lwVertices.map((v) => v.x));
        const minY102 = Math.min(...dxf102.lwVertices.map((v) => v.y));
        const maxX102 = Math.max(...dxf102.lwVertices.map((v) => v.x));
        const maxY102 = Math.max(...dxf102.lwVertices.map((v) => v.y));
        assert(Math.abs(minX102) < 1e-3 && Math.abs(minY102) < 1e-3 && Math.abs(maxX102 - 80) < 1e-3 && Math.abs(maxY102 - 60) < 1e-3, `Part 102 not shifted to (0,0)-(80,60): [${minX102},${minY102}]..[${maxX102},${maxY102}]`);

        // Inspect UTF-8 BOM CSV contents
        const bomCsv = zipEntries.get(bomEntryName).toString('utf8');
        assert(bomCsv.startsWith('\uFEFF'), 'parts_bom.csv must start with UTF-8 BOM for Excel');
        assert(bomCsv.includes('101_S355_4x.dxf') && bomCsv.includes('102_AISI_304_2x.dxf') && bomCsv.includes('S355 8mm | 4x | Bukkes'), `BOM CSV missing expected rows/values: ${bomCsv.slice(0, 320)}`);

        return 'ZIP verified on disk: 101_S355_4x.dxf (AC1024, KundeProvenu, bolt hole (60,40) r=10, origin 0,0), 102_AISI_304_2x.dxf (origin 0,0), UTF-8 BOM parts_bom.csv';
      });

      // Step 4: Open in Tabs -> modal closes (no obscuring overlay) + inspect KundeProvenu in PropertiesPanel
      await recordStep('Split Parts Studio', 'Footer -> Open in Tabs + Properties Panel', 'Visible Result & Custom Properties Panel', async () => {
        const tabsBefore = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
        const origTabIdx = await page
          .locator('.cad-doc-tabs-scroll .doc-tab')
          .evaluateAll((els) => els.findIndex((el) => el.classList.contains('active')));
        assert(origTabIdx >= 0, 'Could not locate active source tab before Open in Tabs');
        await page.locator('[data-testid="split-open-tabs-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 6000 });
        await waitRaf(page);

        const tabsAfter = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
        assert(tabsAfter === tabsBefore + 2, `Expected 2 new tabs opened (${tabsBefore} -> ${tabsBefore + 2}), got ${tabsAfter}`);

        const splitTabDoc = await getActiveDoc(page);
        assert(splitTabDoc.customProperties && splitTabDoc.customProperties.KundeProvenu, `Active split part tab missing KundeProvenu custom property: ${JSON.stringify(splitTabDoc.customProperties)}`);
        assert(splitTabDoc.entities.every((e) => e.type !== 'text' && e.type !== 'mtext'), 'Split part tab should not contain stripped source text');

        // Verify Properties panel renders the Drawing Custom Properties section with KundeProvenu visible
        const propsSection = page.locator('[data-testid="doc-custom-properties"]');
        await propsSection.waitFor({ state: 'visible', timeout: 4000 });
        const propsText = await propsSection.innerText();
        assert(/KundeProvenu/i.test(propsText), `PropertiesPanel did not render KundeProvenu custom property: "${propsText.slice(0, 180)}"`);

        // Switch back to the exact original multi-part drawing tab
        await page.locator('.cad-doc-tabs-scroll .doc-tab').nth(origTabIdx).click();
        await waitRaf(page);
        const restoredDoc = await getActiveDoc(page);
        assert(restoredDoc.entities.length >= 6, `Expected original 2-part drawing restored (>=6 entities), got ${restoredDoc.entities.length}`);
        return `Opened 2 clean part tabs (${tabsBefore}->${tabsAfter}), modal closed, KundeProvenu verified in PropertiesPanel`;
      });

      // Step 5: Noun-First selection on canvas (select ONLY Part 2 -> scoped split protects unselected Part 1 & its label)
      await recordStep('Split Parts Studio', 'Canvas click Part 2 -> Ribbon Split Parts', 'Noun-First Scoped Selection', async () => {
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);

        // Click directly on Part 2's top edge (260, 60) with the mouse
        const ptPart2 = await worldToPagePoint(page, 260, 60);
        await page.mouse.click(ptPart2.x, ptPart2.y);
        await waitRaf(page);
        const selCount = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(selCount === 1, `Expected 1 entity selected after clicking Part 2 edge (260,60), got ${selCount}`);

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });

        const scopedCount = await page.locator('[data-testid="split-part-count-pill"]').innerText();
        assert(/1\s*(part|emne)/i.test(scopedCount), `Expected 1 scoped part in noun-first mode, got "${scopedCount}"`);
        const scopedList = await page.locator('[data-testid="split-parts-list"]').innerText();
        assert(
          /102/.test(scopedList) && /AISI[\s_]*304/i.test(scopedList) && !/101/.test(scopedList),
          `Noun-first scoped list mismatch (must contain only Part 102, never 101): "${scopedList.slice(0, 220)}"`,
        );

        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 4000 });
        return 'Mouse-selected Part 2 scoped Split Parts cleanly to 1 part (102, AISI 304) without stealing Part 101';
      });

      // Step 6: Active Drawing Cleanup + single Ctrl+Z Undo restoration
      await recordStep('Split Parts Studio', 'Clean Active Drawing -> Confirm -> Ctrl+Z', 'In-Place Cleanup + Single Undo', async () => {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.waitForSelector('[data-testid="split-clean-active-btn"]', { timeout: 5000 });

        const cleanBtn = page.locator('[data-testid="split-clean-active-btn"]');
        assert(!(await cleanBtn.isDisabled()), 'Clean Active Drawing button should be enabled for 2 matched texts');
        await cleanBtn.click();
        await page.waitForSelector('[data-testid="split-confirm-clean-btn"]', { timeout: 4000 });
        await page.locator('[data-testid="split-confirm-clean-btn"]').click();
        await waitRaf(page);

        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 4000 });
        await waitRaf(page);

        const docAfterClean = await getActiveDoc(page);
        const textsAfterClean = docAfterClean.entities.filter((e) => e.type === 'text' || e.type === 'mtext');
        assert(textsAfterClean.length === 0, `Expected 0 source texts after Active Drawing Cleanup, got ${textsAfterClean.length}`);
        assert(docAfterClean.entities.filter((e) => e.type === 'polyline' && e.closed).length === 3, 'Expected all 3 closed polylines (2 parts + 1 border) preserved after cleanup');
        assert(docAfterClean.entities.filter((e) => e.type === 'circle').length === 1, 'Expected bolt-hole circle preserved after cleanup');
        assert(
          docAfterClean.customProperties?.SplitPart_01 && /101/.test(docAfterClean.customProperties.SplitPart_01) &&
            docAfterClean.customProperties?.SplitPart_02 && /102/.test(docAfterClean.customProperties.SplitPart_02),
          `Expected SplitPart_01 & SplitPart_02 preserved on source doc, got ${JSON.stringify(docAfterClean.customProperties)}`,
        );

        // Single Ctrl+Z reverts the entire cleanup (restores BOTH text annotations + clears SplitPart_01/02)
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const docAfterUndo = await getActiveDoc(page);
        const textsAfterUndo = docAfterUndo.entities.filter((e) => e.type === 'text' || e.type === 'mtext');
        assert(textsAfterUndo.length === 2, `Expected Ctrl+Z to restore 2 text entities, got ${textsAfterUndo.length}`);
        assert(!docAfterUndo.customProperties?.SplitPart_01 && !docAfterUndo.customProperties?.SplitPart_02, `Expected Ctrl+Z to revert SplitPart_NN custom properties, got ${JSON.stringify(docAfterUndo.customProperties)}`);

        return 'Cleaned 2 matched texts into SplitPart_01/02 preserving all cutting geometry, then single Ctrl+Z restored both texts & cleared properties';
      });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Page/console errors during Split Parts workflow: ${JSON.stringify(guards.telemetry)}`,
      );
      return { ok: true, steps: 6, commands: ['SPLITPARTS'] };
    } finally {
      await context.close();
    }
  },
};
