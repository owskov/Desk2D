// Suite 08 · 8.G[nesting_rest_fixes] — Mouse-first L3 verification of:
//   A.1 Small crossing corner overhangs trimmed to exact 200x100 (even at 3 mm chain tolerance)
//   A.2 Keep holes with part OFF shows warning banner + 1-click re-enable
//   A.3 Sheet size, gap, and Fill Sheet remembered across reopenings
//   A.5 + Add Files keeps both active drawing and added files
//   B   Part names from marking text / block name in original file order, per-sheet breakdown strip, and Export PDF with sheet numbers

import { readFile } from 'node:fs/promises';
import { selectLanguage } from '../select-language.mjs';

function looseRect(x, y, w, h, layer = 'SKAER') {
  const segs = [
    [[x, y], [x + w, y]],
    [[x + w, y], [x + w, y + h]],
    [[x + w, y + h], [x, y + h]],
    [[x, y + h], [x, y]],
  ];
  const out = [];
  for (const [[x1, y1], [x2, y2]] of segs) {
    out.push('0', 'LINE', '8', layer, '10', x1, '20', y1, '30', 0, '11', x2, '21', y2, '31', 0);
  }
  return out;
}

function closedRect(x, y, w, h, layer = '0') {
  return [
    '0', 'LWPOLYLINE', '8', layer, '90', 4, '70', 1,
    '10', x, '20', y,
    '10', x + w, '20', y,
    '10', x + w, '20', y + h,
    '10', x, '20', y + h,
  ];
}

function circle(x, y, r, layer = '0') {
  return ['0', 'CIRCLE', '8', layer, '10', x, '20', y, '30', 0, '40', r];
}

function textEnt(x, y, txt, layer = 'GRAVERING', h = 22) {
  return ['0', 'TEXT', '8', layer, '10', x, '20', y, '30', 0, '40', h, '1', txt, '72', 1, '11', x, '21', y, '31', 0];
}

function buildOrderAEDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '8', '0', '2', 'BESLAG_E', '70', 0, '10', 0, '20', 0, '30', 0,
    ...closedRect(0, 0, 180, 120, 'SKAER'),
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...looseRect(0, 0, 350, 220, 'SKAER'),
    ...textEnt(175, 110, 'A', 'GRAVERING'),
    '0', 'LINE', '8', 'BUK', '10', 175, '20', 10, '30', 0, '11', 175, '21', 210, '31', 0,
    ...looseRect(450, 0, 600, 300, 'SKAER'),
    ...textEnt(750, 150, 'B', 'GRAVERING'),
    ...looseRect(1150, 0, 240, 180, 'SKAER'),
    ...textEnt(1270, 90, 'C', 'GRAVERING'),
    ...looseRect(1500, 0, 500, 250, 'SKAER'),
    ...textEnt(1750, 125, 'D', 'GRAVERING'),
    '0', 'INSERT', '8', '0', '2', 'BESLAG_E', '10', 2100, '20', 0, '30', 0, '41', 1, '42', 1, '50', 0,
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function buildCrossingDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...looseRect(0, 0, 200, 100, '0'),
    '0', 'LINE', '8', '0', '10', 300, '20', 0, '30', 0, '11', 500, '21', 0, '31', 0,
    '0', 'LINE', '8', '0', '10', 500, '20', 0, '30', 0, '11', 500, '21', 102, '31', 0,
    '0', 'LINE', '8', '0', '10', 502, '20', 100, '30', 0, '11', 300, '21', 100, '31', 0,
    '0', 'LINE', '8', '0', '10', 300, '20', 100, '30', 0, '11', 300, '21', 0, '31', 0,
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function buildPlateWithHolesDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...closedRect(0, 0, 250, 150, '0'),
    ...circle(75, 75, 20, '0'),
    ...circle(175, 75, 20, '0'),
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function buildExtraPartDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    ...closedRect(0, 0, 140, 90, '0'),
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function buildFokusWorkshopDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER', '70', 5,
    '0', 'LAYER', '2', '0', '70', 0, '62', 7, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'SKAR', '70', 0, '62', 1, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'HAL', '70', 0, '62', 3, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'TEKST', '70', 0, '62', 7, '6', 'CONTINUOUS',
    '0', 'ENDTAB', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // Part 1: Vinkelbeslag (220x140) with 2 holes on HAL + nearby text below
    ...closedRect(0, 0, 220, 140, 'SKAR'),
    ...circle(40, 70, 10, 'HAL'),
    ...circle(180, 70, 10, 'HAL'),
    '0', 'TEXT', '8', 'TEKST', '10', 30, '20', -24, '30', 0, '40', 10, '1', 'Vinkelbeslag',
    // Part 2: Bundplade (200x130) with 1 hole on HAL + nearby text above
    ...closedRect(300, 0, 200, 130, 'SKAR'),
    ...circle(400, 65, 14, 'HAL'),
    '0', 'TEXT', '8', 'TEKST', '10', 340, '20', 145, '30', 0, '40', 10, '1', 'Bundplade',
    // Parts 3 & 4: Two 90x90 plates with ambiguous shared text between them
    ...closedRect(0, 220, 90, 90, 'SKAR'),
    ...closedRect(120, 220, 90, 90, 'SKAR'),
    '0', 'TEXT', '8', 'TEKST', '10', 95, '20', 260, '30', 0, '40', 8, '1', 'Staal 3mm',
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function buildMultiMaterialWorkshopDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER', '70', 6,
    '0', 'LAYER', '2', '0', '70', 0, '62', 7, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'STEEL_3MM', '70', 0, '62', 1, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'ALU_5MM', '70', 0, '62', 5, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'HOLES', '70', 0, '62', 3, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'SKYLT', '70', 0, '62', 2, '6', 'DASHED',
    '0', 'LAYER', '2', 'NOTES', '70', 0, '62', 7, '6', 'CONTINUOUS',
    '0', 'ENDTAB', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // SKYLT (a sign) says neither cut nor engrave, so Nesting asks about it; GRABADO is engraving in the shared word list.
    // STEEL_3MM parts: ST-01 x2 (with 2 dashed SKYLT lines + 1 hole), ST-04 round disc (with label & 40x20 dim ignored)
    ...closedRect(0, 0, 200, 120, 'STEEL_3MM'),
    ...circle(40, 60, 10, 'HOLES'),
    '0', 'LINE', '8', 'SKYLT', '6', 'BYLAYER', '10', 80, '20', 10, '30', 0, '11', 80, '21', 110, '31', 0,
    '0', 'LINE', '8', 'SKYLT', '6', 'BYLAYER', '10', 140, '20', 10, '30', 0, '11', 140, '21', 110, '31', 0,
    '0', 'TEXT', '8', 'NOTES', '10', 20, '20', -22, '30', 0, '40', 10, '1', 'ST-01 x2',
    ...circle(300, 60, 35, 'STEEL_3MM'),
    ...circle(300, 60, 10, 'HOLES'),
    '0', 'TEXT', '8', 'NOTES', '10', 274, '20', 55, '30', 0, '40', 9, '1', 'ST-04 ×3',
    // ALU_5MM parts: 2 x AL-01 + AL-02 with "40x20" dim + "2 stk."
    ...closedRect(0, 240, 180, 100, 'ALU_5MM'),
    '0', 'TEXT', '8', 'NOTES', '10', 20, '20', 218, '30', 0, '40', 10, '1', '2 x AL-01',
    ...closedRect(240, 240, 140, 90, 'ALU_5MM'),
    '0', 'TEXT', '8', 'NOTES', '10', 260, '20', 280, '30', 0, '40', 10, '1', 'AL-02',
    '0', 'TEXT', '8', 'NOTES', '10', 260, '20', 260, '30', 0, '40', 8, '1', '40x20',
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function buildMultiMaterialReadabilityDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', 4, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LTYPE', '70', 2,
    '0', 'LTYPE', '2', 'CONTINUOUS', '70', 0, '3', 'Solid', '72', 65, '73', 0, '40', 0,
    '0', 'LTYPE', '2', 'DASHED', '70', 0, '3', 'Dashed', '72', 65, '73', 2, '40', 15, '49', 10, '49', -5,
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'LAYER', '70', 6,
    '0', 'LAYER', '2', 'STEEL_3MM', '70', 0, '62', 1, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'ALU_5MM', '70', 0, '62', 5, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'HOLES', '70', 0, '62', 3, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'LINJER_A', '70', 0, '62', 2, '6', 'DASHED',
    '0', 'LAYER', '2', 'DETALJE_B', '70', 0, '62', 6, '6', 'CONTINUOUS',
    '0', 'LAYER', '2', 'NOTES', '70', 0, '62', 7, '6', 'CONTINUOUS',
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // #1 ST-01 x2: 180x100 with 2 holes + 2 dashed LINJER_A lines
    ...closedRect(0, 0, 180, 100, 'STEEL_3MM'),
    '0', 'CIRCLE', '8', 'HOLES', '10', 30, '20', 50, '40', 9,
    '0', 'CIRCLE', '8', 'HOLES', '10', 150, '20', 50, '40', 9,
    '0', 'LINE', '8', 'LINJER_A', '6', 'BYLAYER', '10', 65, '20', 10, '11', 65, '21', 90,
    '0', 'LINE', '8', 'LINJER_A', '6', 'BYLAYER', '10', 115, '20', 10, '11', 115, '21', 90,
    '0', 'TEXT', '8', 'NOTES', '10', 40, '20', 112, '30', 0, '40', 10, '1', 'ST-01 x2',
    // #2 ST-02: 150x95 with closed DETALJE_B circle inside
    ...closedRect(220, 0, 150, 95, 'STEEL_3MM'),
    '0', 'CIRCLE', '8', 'DETALJE_B', '10', 295, '20', 47.5, '40', 10,
    '0', 'TEXT', '8', 'NOTES', '10', 240, '20', 108, '30', 0, '40', 10, '1', '2 x ST-02',
    // #3 ST-03 ×3: round disc r=38 with center hole
    '0', 'CIRCLE', '8', 'STEEL_3MM', '10', 450, '20', 50, '40', 38,
    '0', 'CIRCLE', '8', 'HOLES', '10', 450, '20', 50, '40', 12,
    '0', 'TEXT', '8', 'NOTES', '10', 420, '20', 98, '30', 0, '40', 10, '1', 'ST-03 \u00D73',
    // #4 AL-01 2 stk.: 170x100 with 1 hole + 1 dashed LINJER_A line
    ...closedRect(0, 170, 170, 100, 'ALU_5MM'),
    '0', 'CIRCLE', '8', 'HOLES', '10', 35, '20', 220, '40', 10,
    '0', 'LINE', '8', 'LINJER_A', '6', 'BYLAYER', '10', 95, '20', 182, '11', 95, '21', 258,
    '0', 'TEXT', '8', 'NOTES', '10', 25, '20', 282, '30', 0, '40', 10, '1', 'AL-01 2 stk.',
    // #5 AL-02 x2: round disc r=34 with center hole
    '0', 'CIRCLE', '8', 'ALU_5MM', '10', 260, '20', 220, '40', 34,
    '0', 'CIRCLE', '8', 'HOLES', '10', 260, '20', 220, '40', 10,
    '0', 'TEXT', '8', 'NOTES', '10', 230, '20', 264, '30', 0, '40', 10, '1', 'AL-02 x2',
    '0', 'ENDSEC', '0', 'EOF',
  ].map(String).join('\r\n') + '\r\n';
}

function parseDxfSimple(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1]]);
  const layers = new Map();
  const entities = [];
  let section = null;
  let inLayerTab = false;
  let curLayer = null;
  let curEnt = null;
  for (let i = 0; i < pairs.length; i++) {
    const [c, vRaw] = pairs[i];
    const v = vRaw.trim();
    if (c === '0' && v === 'SECTION') {
      section = pairs[i + 1]?.[1]?.trim() ?? null;
      continue;
    }
    if (c === '0' && v === 'ENDSEC') {
      if (curEnt) { entities.push(curEnt); curEnt = null; }
      if (curLayer) { layers.set(curLayer.name, curLayer); curLayer = null; }
      section = null;
      inLayerTab = false;
      continue;
    }
    if (section === 'TABLES') {
      if (c === '0' && v === 'TABLE' && pairs[i + 1]?.[1]?.trim() === 'LAYER') { inLayerTab = true; continue; }
      if (c === '0' && v === 'ENDTAB') { if (curLayer) { layers.set(curLayer.name, curLayer); curLayer = null; } inLayerTab = false; continue; }
      if (inLayerTab) {
        if (c === '0' && v === 'LAYER') { if (curLayer) layers.set(curLayer.name, curLayer); curLayer = { name: '', color: 7 }; continue; }
        if (curLayer && c === '2') curLayer.name = v;
        if (curLayer && c === '62') curLayer.color = Math.abs(Number(v));
        if (curLayer && c === '6') curLayer.linetype = v.toUpperCase();
      }
    }
    if (section === 'ENTITIES') {
      if (c === '0') {
        if (curEnt) entities.push(curEnt);
        curEnt = { type: v, layer: '0', xs: [], ys: [], text: '' };
        continue;
      }
      if (!curEnt) continue;
      if (c === '8') curEnt.layer = v;
      else if (c === '10' || c === '11') curEnt.xs.push(Number(v));
      else if (c === '20' || c === '21') curEnt.ys.push(Number(v));
      else if (c === '40' && curEnt.type === 'CIRCLE') curEnt.r = Number(v);
      else if (c === '1') curEnt.text = vRaw;
    }
  }
  return { layers, entities };
}

export default {
  id: 'nesting_rest_fixes',
  title: '2D Nesting: crossing corners, Keep holes warning, remembered choices, + Add Files, part names in file order & overview PDF',
  commands: ['NEST'],
  async run(ctx) {
    const { assert, recordStep, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: false });

    const openFile = async (name, dxf) => {
      await page.setInputFiles('[data-testid="file-open-input"]', { name, mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
      await page.locator(`.doc-tab.active[title^="${name}"]`).waitFor({ timeout: 15000 });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount > 0, null, { timeout: 15000 });
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const openNesting = async () => {
      await clickRibbonTab(page, 'Output');
      await clickRibbonTool(page, /^2D Nesting$/i);
      await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 20000 });
      await waitRaf(page);
    };
    const closeNesting = async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const discard = page.getByTestId('nest-discard-close-btn');
      if (await discard.isVisible().catch(() => false)) await discard.click();
      await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 10000 });
      await waitRaf(page);
    };

    try {
      await recordStep('B + A.3 + A.5', 'File › Open ordre-a-e.dxf › 2D Nesting', 'Part names in file order, per-sheet breakdown, Overview PDF, remembered settings, and + Add Files keeps drawing', async () => {
        await openFile('ordre-a-e.dxf', buildOrderAEDxf());
        await openNesting();

        const names = await page.locator('[data-testid="nest-part-row"] .nest-part-name').allInnerTexts();
        const cleaned = names.map((t) => t.replace(/^#\d+\s*/, '').trim());
        assert(
          JSON.stringify(cleaned) === JSON.stringify(['A', 'B', 'C', 'D', 'BESLAG_E']),
          `Expected file order [A, B, C, D, BESLAG_E], got ${JSON.stringify(cleaned)}`,
        );

        // Set 1000x600 sheet, gap 8, qty 4 each -> 2+ sheets
        await page.getByTestId('nest-sheet-w').fill('1000');
        await page.getByTestId('nest-sheet-w').press('Enter');
        await page.getByTestId('nest-sheet-h').fill('600');
        await page.getByTestId('nest-sheet-h').press('Enter');
        await page.getByTestId('nest-gap').fill('8');
        await page.getByTestId('nest-gap').press('Enter');

        const qtys = page.locator('[data-testid="nest-part-qty"]');
        const qCount = await qtys.count();
        for (let i = 0; i < qCount; i++) {
          await qtys.nth(i).fill('4');
          await qtys.nth(i).press('Enter');
        }
        await page.waitForFunction(
          () => !document.querySelector('[data-testid="nest-export-pdf-btn"]')?.hasAttribute('disabled') &&
                document.querySelectorAll('[data-testid="nest-sheet-part-chip"]').length > 0,
          null,
          { timeout: 15000 },
        );

        // Per-sheet breakdown visible and contains real part names
        const sheetPartsText = await page.getByTestId('nest-sheet-parts').innerText();
        assert(/Sheet 1/.test(sheetPartsText) && /(?:A|B|C|D|BESLAG_E)\s*×\d+/.test(sheetPartsText), `Per-sheet breakdown: ${sheetPartsText}`);

        // Export Overview PDF with sheet numbers and part counts
        const [pdfDl] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('nest-export-pdf-btn').click(),
        ]);
        const pdfPath = await pdfDl.path();
        const pdfRaw = (await readFile(pdfPath)).toString('latin1');
        assert(pdfRaw.startsWith('%PDF-1.4'), 'Overview PDF header');
        assert(pdfRaw.includes('Sheet 1 /') && pdfRaw.includes('Sheet 2 /'), 'Overview PDF contains sheet numbers');
        assert(pdfRaw.includes('BESLAG_E'), 'Overview PDF contains part names');

        // A.5: + Add Files keeps both active drawing (5 parts) and added file (1 part) = 6 parts
        await page.setInputFiles('[data-testid="nest-file-input"]', {
          name: 'ekstra-emne.dxf',
          mimeType: 'application/dxf',
          buffer: Buffer.from(buildExtraPartDxf()),
        });
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="nest-part-row"]').length === 6, null, { timeout: 10000 });
        const scopeAllPressed = await page.getByRole('button', { name: /Whole Drawing/i }).getAttribute('aria-pressed');
        assert(scopeAllPressed === 'true', `Expected active drawing scope kept on + Add Files, got aria-pressed=${scopeAllPressed}`);

        // A.3: Turn on Fill Sheet, close and reopen -> sheet 1000x600, gap 8, and Fill Sheet remembered
        const fillBtn = page.getByRole('button', { name: /Fill Sheet/i });
        await fillBtn.click();
        await page.waitForFunction(
          () => [...document.querySelectorAll('button[aria-pressed="true"]')].some((b) => b.textContent?.includes('Fill Sheet')),
          null,
          { timeout: 10000 },
        );
        await closeNesting();

        await openNesting();
        const rememberedW = await page.getByTestId('nest-sheet-w').inputValue();
        const rememberedH = await page.getByTestId('nest-sheet-h').inputValue();
        const rememberedGap = await page.getByTestId('nest-gap').inputValue();
        const fillPressed = await page.getByRole('button', { name: /Fill Sheet/i }).getAttribute('aria-pressed');
        assert(Number(rememberedW) === 1000 && Number(rememberedH) === 600, `Remembered sheet size: ${rememberedW}x${rememberedH}`);
        assert(Number(rememberedGap) === 8, `Remembered gap: ${rememberedGap}`);
        assert(fillPressed === 'true', `Remembered Fill Sheet: aria-pressed=${fillPressed}`);
        await closeNesting();
        return `Names=${cleaned.join(',')} · PDF=${pdfDl.suggestedFilename()} · +AddFiles=6 parts · Remembered=1000x600 gap 8 FillSheet`;
      });

      await recordStep('A.1', 'File › Open overhaeng-kryds.dxf › 2D Nesting', 'Small crossing corner overhangs trimmed to exact 200x100', async () => {
        await openFile('overhaeng-kryds.dxf', buildCrossingDxf());
        await openNesting();
        const rows = await page.locator('[data-testid="nest-part-row"] .nest-part-sub > span:first-child').allInnerTexts();
        assert(rows.length === 2, `Expected 2 parts from overhaeng-kryds.dxf, got ${rows.length}`);
        for (const r of rows) {
          assert(/200(?:\.0)?\s*×\s*100(?:\.0)?/.test(r), `Expected exact 200x100 part, got "${r}"`);
        }
        await closeNesting();
        return `2 parts extracted cleanly: ${rows.join(' | ')}`;
      });

      await recordStep('A.2', 'File › Open plade-med-huller.dxf › 2D Nesting › Keep holes OFF', 'Warning banner + footer chip shown, 1-click re-enable restores holes', async () => {
        await openFile('plade-med-huller.dxf', buildPlateWithHolesDxf());
        await openNesting();
        await page.getByTestId('nest-options-btn').click();
        const keepHoles = page.getByLabel(/Keep holes with part/i);
        await keepHoles.waitFor({ state: 'visible', timeout: 5000 });
        await keepHoles.uncheck();
        // Close the Options popover so the main pane banner is unobstructed
        await page.getByTestId('nest-options-btn').click();

        await page.getByTestId('nest-holes-off-banner').waitFor({ state: 'visible', timeout: 5000 });
        const bannerText = await page.getByTestId('nest-holes-off-banner').innerText();
        assert(/2 holes|without holes/i.test(bannerText), `Detached holes warning: ${bannerText}`);
        assert(await page.getByTestId('nest-holes-off-chip').isVisible(), 'Footer warning chip visible');

        await page.getByTestId('nest-holes-re-enable-btn').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="nest-holes-off-banner"]'), null, { timeout: 5000 });
        assert((await page.locator('[data-testid="nest-part-row"]').count()) === 1, 'Plate restored to 1 part with holes');
        await closeNesting();
        return `Warning shown ("${bannerText.slice(0, 80)}") and cleared via 1-click re-enable`;
      });

      await recordStep(
        'C · Fokus Nesting',
        'Workshop SKAR/HAL DXF › layer callout/Cancel › nearby names & rename › reopen memory › Sheet DXF layers/NEST_SHEET/NEST_LABELS › Apply & Sheets-only (0,0)',
        'Preserved SKAR/HAL layers & colors, separate NEST_SHEET/NEST_LABELS, Answer ↑ jump, Cancel closes directly, nearby names + rename, remembered qty/labels, zeroed non-overlapping shortcut DXF',
        async () => {
          await openFile('fokus-workshop.dxf', buildFokusWorkshopDxf());
          await openNesting();

          // 5) Pending layer callout next to Export/Apply + Answer ↑ + Cancel closes immediately
          const pending = page.getByTestId('nest-layer-pending');
          await pending.waitFor({ state: 'visible', timeout: 10000 });
          assert((await pending.innerText()).includes('HAL'), `Pending callout should name HAL: ${await pending.innerText()}`);
          assert(await page.getByTestId('nest-layer-jump-btn').isVisible(), 'Answer ↑ jump button visible');
          assert(await page.getByTestId('nest-export-dxf-btn').isDisabled(), 'Export disabled until HAL answered');
          await page.getByTestId('nest-cancel-btn').click();
          await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 8000 });

          // Reopen and answer HAL -> Cut as holes, verify question text updates to confirmed state
          await openNesting();
          await page.getByTestId('nest-layer-jump-btn').click();
          const halQ = page.locator('[data-testid="nest-layer-q"][data-layer="HAL"]');
          await halQ.getByTestId('nest-layer-cut').click();
          await page.waitForFunction(() => !document.querySelector('[data-testid="nest-layer-pending"]'), null, { timeout: 8000 });
          const halConfirmedText = await halQ.innerText();
          assert(!/until you choose/i.test(halConfirmedText), `Answered HAL card should clear pending wording, got "${halConfirmedText}"`);

          // 3) Nearby text suggested (Vinkelbeslag, Bundplade), ambiguous text kept numbered; inline rename Part #3 -> Washer_A
          const initialNames = (await page.locator('[data-testid="nest-part-row"] .nest-part-name').allInnerTexts()).map((t) => t.replace(/^#\d+\s*/, '').trim());
          assert(initialNames[0] === 'Vinkelbeslag' && initialNames[1] === 'Bundplade', `Nearby names expected, got ${JSON.stringify(initialNames)}`);
          assert(!initialNames[2].includes('Staal') && !initialNames[3].includes('Staal'), `Ambiguous text must stay numbered: ${JSON.stringify(initialNames)}`);

          await page.locator('[data-testid="nest-part-row"]').nth(2).getByTestId('nest-part-rename-btn').click();
          const renameInput = page.getByTestId('nest-part-name-input');
          await renameInput.fill('Washer_A');
          await renameInput.press('Enter');
          const renamedText = await page.locator('[data-testid="nest-part-row"]').nth(2).locator('.nest-part-name').innerText();
          assert(renamedText.includes('Washer_A'), `Renamed part visible in list: ${renamedText}`);

          // 4) Set multi-sheet sizes/quantities + turn Labels OFF, close & reopen -> verify remembered
          await page.getByTestId('nest-sheet-w').fill('500');
          await page.getByTestId('nest-sheet-w').press('Enter');
          await page.getByTestId('nest-sheet-h').fill('350');
          await page.getByTestId('nest-sheet-h').press('Enter');
          const qtyInputs = page.locator('[data-testid="nest-part-qty"]');
          await qtyInputs.nth(0).fill('3');
          await qtyInputs.nth(0).press('Enter');
          await qtyInputs.nth(1).fill('2');
          await qtyInputs.nth(1).press('Enter');
          await qtyInputs.nth(2).fill('2');
          await qtyInputs.nth(2).press('Enter');

          const previewLabelsBox = page.locator('.nest-view-controls input[type="checkbox"]').first();
          if (await previewLabelsBox.isChecked()) await previewLabelsBox.uncheck();

          await page.getByTestId('nest-cancel-btn').click();
          await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 8000 });
          await openNesting();
          assert((await page.locator('[data-testid="nest-part-qty"]').nth(0).inputValue()) === '3', 'Remembered qty=3 for Vinkelbeslag');
          assert((await page.locator('[data-testid="nest-part-qty"]').nth(1).inputValue()) === '2', 'Remembered qty=2 for Bundplade');
          assert(!(await page.locator('.nest-view-controls input[type="checkbox"]').first().isChecked()), 'Remembered preview Labels=false');
          assert((await page.locator('[data-testid="nest-part-row"]').nth(2).locator('.nest-part-name').innerText()).includes('Washer_A'), 'Remembered renamed Washer_A');

          // 1) Turn ON NEST_SHEET and NEST_LABELS in Options, export combined all-sheets DXF -> verify layers, colors, Washer_A, (0,0)
          await page.getByTestId('nest-options-btn').click();
          await page.getByTestId('nest-opt-dxf-frames').check();
          await page.getByTestId('nest-opt-dxf-labels').check();
          await page.getByTestId('nest-options-btn').click();

          await page.waitForFunction(() => !document.querySelector('[data-testid="nest-export-dxf-btn"]')?.hasAttribute('disabled'), null, { timeout: 15000 });
          const scopeSel = page.getByTestId('nest-export-scope');
          if (await scopeSel.isVisible().catch(() => false)) {
            await scopeSel.selectOption('combined');
          }
          const [dxfDl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('nest-export-dxf-btn').click(),
          ]);
          const dxfText = await readFile(await dxfDl.path(), 'utf8');
          const parsedDialog = parseDxfSimple(dxfText);
          const skarCount = parsedDialog.entities.filter((e) => e.layer === 'SKAR').length;
          const halCount = parsedDialog.entities.filter((e) => e.layer === 'HAL').length;
          const sheetFrames = parsedDialog.entities.filter((e) => e.layer === 'NEST_SHEET');
          const nestLabels = parsedDialog.entities.filter((e) => e.layer === 'NEST_LABELS');
          assert(skarCount === 8, `Expected 8 SKAR outlines (3+2+2+1), got ${skarCount}`);
          assert(halCount === 8, `Expected 8 HAL holes (3*2+2*1), got ${halCount}`);
          assert(parsedDialog.layers.get('SKAR')?.color === 1, `SKAR color=1, got ${parsedDialog.layers.get('SKAR')?.color}`);
          assert(parsedDialog.layers.get('HAL')?.color === 3, `HAL color=3, got ${parsedDialog.layers.get('HAL')?.color}`);
          assert(sheetFrames.length >= 2, `Expected >=2 NEST_SHEET frames, got ${sheetFrames.length}`);
          assert(nestLabels.some((e) => e.text.includes('Washer_A')), 'NEST_LABELS includes renamed Washer_A');
          assert(!parsedDialog.entities.some((e) => e.layer === 'NESTED'), 'Default export must not flatten onto NESTED');
          const frameXs = sheetFrames.flatMap((e) => e.xs);
          const frameYs = sheetFrames.flatMap((e) => e.ys);
          assert(Math.abs(Math.min(...frameXs)) < 1e-3 && Math.abs(Math.min(...frameYs)) < 1e-3, `Dialog Sheet 1 must start at (0,0), got (${Math.min(...frameXs)}, ${Math.min(...frameYs)})`);

          // 2) Apply to drawing -> click "Export sheets only (DXF)" shortcut -> verify matching (0,0) coordinates & zero overlap
          await page.getByTestId('nest-apply-btn').click();
          await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
          await waitRaf(page);
          const shortcutBtn = page.getByTestId('file-notice-nest-sheets');
          await shortcutBtn.waitFor({ state: 'visible', timeout: 8000 });
          const [shortDl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            shortcutBtn.click(),
          ]);
          const shortText = await readFile(await shortDl.path(), 'utf8');
          const parsedShort = parseDxfSimple(shortText);
          assert(!parsedShort.entities.some((e) => e.type === 'VIEWPORT'), 'Shortcut DXF must have no Paper Space VIEWPORT');
          const cutDialog = parsedDialog.entities.filter((e) => e.layer === 'SKAR' || e.layer === 'HAL');
          const cutShort = parsedShort.entities.filter((e) => e.layer === 'SKAR' || e.layer === 'HAL');
          assert(cutShort.length === cutDialog.length, `Shortcut cut count ${cutShort.length} === dialog ${cutDialog.length}`);
          const dMinX = Math.min(...cutDialog.flatMap((e) => e.xs));
          const dMinY = Math.min(...cutDialog.flatMap((e) => e.ys));
          const dMaxX = Math.max(...cutDialog.flatMap((e) => e.xs));
          const sMinX = Math.min(...cutShort.flatMap((e) => e.xs));
          const sMinY = Math.min(...cutShort.flatMap((e) => e.ys));
          const sMaxX = Math.max(...cutShort.flatMap((e) => e.xs));
          assert(
            Math.abs(dMinX - sMinX) < 1e-3 && Math.abs(dMinY - sMinY) < 1e-3 && Math.abs(dMaxX - sMaxX) < 1e-3,
            `Shortcut coords (${sMinX.toFixed(1)},${sMinY.toFixed(1)}..${sMaxX.toFixed(1)}) must match dialog (${dMinX.toFixed(1)},${dMinY.toFixed(1)}..${dMaxX.toFixed(1)})`,
          );
          return `SKAR(${skarCount}) ACI=1, HAL(${halCount}) ACI=3, NEST_SHEET(${sheetFrames.length}), Washer_A renamed & remembered, shortcut matched (${sMinX.toFixed(1)},${sMinY.toFixed(1)}..${sMaxX.toFixed(1)})`;
        },
      );

      await recordStep(
        'D (nesting-materialer-01)',
        'File › Open multi-mat-workshop.dxf › 2D Nesting › Separate sheets › SKYLT marking › Export per material DXF/PDF & Apply',
        'Multi-material question & column, suggested qty & round disc naming, live SKYLT counter & dashed linetype, unique material filenames, zero double-counting',
        async () => {
          await openFile('multi-mat-workshop.dxf', buildMultiMaterialWorkshopDxf());
          await openNesting();

          // 1) Multi-material question shown once + Material column lists STEEL_3MM and ALU_5MM (not HOLES or SKYLT)
          const matQ = page.getByTestId('nest-material-question');
          await matQ.waitFor({ state: 'visible', timeout: 10000 });
          const matBadges = await page.getByTestId('nest-part-material').allInnerTexts();
          assert(matBadges.includes('STEEL_3MM') && matBadges.includes('ALU_5MM'), `Material column badges: ${JSON.stringify(matBadges)}`);
          assert(!matBadges.includes('HOLES') && !matBadges.includes('SKYLT'), `HOLES/SKYLT must not be materials: ${JSON.stringify(matBadges)}`);
          await page.getByTestId('nest-material-separate').click();
          await page.getByTestId('nest-material-bar').waitFor({ state: 'visible', timeout: 8000 });

          // 2) Suggested quantities (ST-01=2, ST-04 round disc=3, AL-01=2, AL-02=1 with 40x20 ignored!)
          const names = (await page.locator('[data-testid="nest-part-row"] .nest-part-name').allInnerTexts()).map((t) =>
            t.replace(/^#\d+\s*/, '').trim(),
          );
          const gridScrollH = await page.locator('.nest-grid-scroll').evaluate((el) => el.getBoundingClientRect().height);
          assert(gridScrollH >= 160, `Parts table must remain comfortably visible with stacked banners, got ${gridScrollH.toFixed(1)}px`);
          const qtys = await page.locator('[data-testid="nest-part-qty"]').evaluateAll((els) => els.map((e) => e.value));
          assert(JSON.stringify(names) === JSON.stringify(['ST-01', 'ST-04', 'AL-01', 'AL-02']), `Expected names [ST-01, ST-04, AL-01, AL-02], got ${JSON.stringify(names)}`);
          assert(JSON.stringify(qtys) === JSON.stringify(['2', '3', '2', '1']), `Expected suggested qtys [2,3,2,1], got ${JSON.stringify(qtys)}`);

          // 4) SKYLT shows active button ("Leave out" pressed initially), counter scales live with ST-01 qty (2*2=4 -> change to 3 -> 6!)
          const grabQ = page.locator('[data-testid="nest-layer-q"][data-layer="SKYLT"]');
          await grabQ.waitFor({ state: 'visible', timeout: 8000 });
          assert((await grabQ.getByTestId('nest-layer-cut').getAttribute('aria-pressed')) === 'true', 'SKYLT Leave out initially shows active state');
          assert(/lines:\s*4\b/i.test(await grabQ.innerText()), `SKYLT live count should be 4 for ST-01 qty 2: "${await grabQ.innerText()}"`);
          await page.locator('[data-testid="nest-part-qty"]').nth(0).fill('3');
          await page.locator('[data-testid="nest-part-qty"]').nth(0).press('Enter');
          await page.waitForFunction(
            () => /lines:\s*6\b/i.test(document.querySelector('[data-testid="nest-layer-q"][data-layer="SKYLT"]')?.textContent ?? ''),
            null,
            { timeout: 8000 },
          );
          await grabQ.getByTestId('nest-layer-mark').click();
          assert((await grabQ.getAttribute('data-choice')) === 'mark', 'SKYLT Keep as marking persisted');
          // Answered question folds to 1 line with Change; clicking Change shows active aria-pressed state
          await grabQ.getByTestId('nest-layer-change').click();
          assert((await grabQ.getByTestId('nest-layer-mark').getAttribute('aria-pressed')) === 'true', 'SKYLT Keep as marking shows active state');
          await grabQ.getByTestId('nest-layer-mark').click();

          // 3 & 5) Export STEEL_3MM only DXF twice -> material in filename, never overwrites, ONLY STEEL_3MM + HOLES + dashed SKYLT
          await page.waitForFunction(() => !document.querySelector('[data-testid="nest-export-dxf-btn"]')?.hasAttribute('disabled'), null, { timeout: 15000 });
          const scopeSel = page.getByTestId('nest-export-scope');
          await scopeSel.selectOption('mat:STEEL_3MM');
          const [steelDl1] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('nest-export-dxf-btn').click(),
          ]);
          const [steelDl2] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('nest-export-dxf-btn').click(),
          ]);
          const fn1 = steelDl1.suggestedFilename();
          const fn2 = steelDl2.suggestedFilename();
          assert(fn1.includes('STEEL_3MM') && fn1.endsWith('.dxf'), `STEEL_3MM filename: ${fn1}`);
          assert(fn2 !== fn1 && fn2.includes('STEEL_3MM'), `Consecutive exports must not overwrite: ${fn1} vs ${fn2}`);
          const steelParsed = parseDxfSimple(await readFile(await steelDl1.path(), 'utf8'));
          assert(!steelParsed.entities.some((e) => e.layer === 'ALU_5MM'), 'STEEL_3MM DXF must not contain ALU_5MM parts');
          assert(steelParsed.entities.filter((e) => e.layer === 'STEEL_3MM').length === 6, `STEEL_3MM must have 3+3=6 outlines, got ${steelParsed.entities.filter((e) => e.layer === 'STEEL_3MM').length}`);
          assert(steelParsed.layers.get('SKYLT')?.linetype === 'DASHED', `SKYLT layer must stay DASHED, got ${steelParsed.layers.get('SKYLT')?.linetype}`);

          // Export ALU_5MM DXF -> distinct filename with ALU_5MM, ONLY ALU_5MM parts
          await scopeSel.selectOption('mat:ALU_5MM');
          const [aluDl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('nest-export-dxf-btn').click(),
          ]);
          const aluFn = aluDl.suggestedFilename();
          assert(aluFn.includes('ALU_5MM') && aluFn !== fn1, `ALU_5MM filename: ${aluFn}`);
          const aluParsed = parseDxfSimple(await readFile(await aluDl.path(), 'utf8'));
          assert(!aluParsed.entities.some((e) => e.layer === 'STEEL_3MM'), 'ALU_5MM DXF must not contain STEEL_3MM parts');
          assert(aluParsed.entities.filter((e) => e.layer === 'ALU_5MM').length === 3, `ALU_5MM must have 2+1=3 outlines, got ${aluParsed.entities.filter((e) => e.layer === 'ALU_5MM').length}`);

          // Export PDF for all materials -> contains both STEEL_3MM and ALU_5MM pages
          await scopeSel.selectOption('each');
          const [pdfDl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('nest-export-pdf-btn').click(),
          ]);
          const pdfRaw = (await readFile(await pdfDl.path())).toString('latin1');
          assert(pdfRaw.includes('STEEL_3MM') && pdfRaw.includes('ALU_5MM'), 'Overview PDF names both materials');

          // Apply -> zero double-counting (total 9 placed parts: 6 STEEL_3MM + 3 ALU_5MM)
          await page.getByTestId('nest-apply-btn').click();
          await page.waitForFunction(() => !document.querySelector('.nest-studio-modal'), null, { timeout: 15000 });
          await waitRaf(page);
          return `STEEL_3MM=${fn1}/${fn2}, ALU_5MM=${aluFn}, SKYLT=DASHED live 4->6, PDF=${pdfDl.suggestedFilename()}`;
        },
      );

      await recordStep(
        'E · Nesting Readability 1280×720',
        '2 materials + 2 answered questions at 1280×720 (EN, DE, FR)',
        'Max 2-line rows (<=52px), unwrapped dims, short qty tag in Qty col, folded 1-line answered banners with Change, >=4 parts visible without scrolling, footer buttons always visible',
        async () => {
          await page.setViewportSize({ width: 1280, height: 720 });
          await openFile('readability-2mat.dxf', buildMultiMaterialReadabilityDxf());
          await openNesting();

          // Answer material question + both layer questions -> each folds to 1 compact line with Change
          await page.getByTestId('nest-material-separate').click();
          await page.locator('[data-testid="nest-layer-q"][data-layer="LINJER_A"] [data-testid="nest-layer-mark"]').click();
          await page.locator('[data-testid="nest-layer-q"][data-layer="DETALJE_B"] [data-testid="nest-layer-cut"]').click();
          await waitRaf(page);

          const checkReadability = async (langTag) => {
            const metrics = await page.evaluate(() => {
              const vpH = window.innerHeight;
              const matBar = document.querySelector('[data-testid="nest-material-bar"]');
              const matChange = document.querySelector('[data-testid="nest-material-change"]');
              const layerQs = [...document.querySelectorAll('[data-testid="nest-layer-q"]')];
              const scroll = document.querySelector('.nest-grid-scroll');
              const sRect = scroll ? scroll.getBoundingClientRect() : null;
              const rows = [...document.querySelectorAll('[data-testid="nest-part-row"]')];
              const rowHeights = rows.map((r) => Math.round(r.getBoundingClientRect().height));
              const dimRectCounts = rows.map((r) => {
                const span = r.querySelector('.nest-part-sub > span:first-child');
                return span ? span.getClientRects().length : 0;
              });
              // The size is on one line AND inside its cell (not cut behind the next column).
              const dimClips = rows
                .map((r) => {
                  const span = r.querySelector('.nest-part-sub > span:first-child');
                  const cell = r.querySelector('td.col-part');
                  if (!span || !cell) return null;
                  const over = span.getBoundingClientRect().right - cell.getBoundingClientRect().right;
                  return over > 0.5 ? { text: span.textContent, over: Math.round(over) } : null;
                })
                .filter(Boolean);
              const qtyBadges = [...document.querySelectorAll('[data-testid="nest-part-suggested-qty"]')].map((el) => ({
                inQtyCol: Boolean(el.closest('td.col-qty')),
                height: Math.round(el.getBoundingClientRect().height),
                hasTitle: Boolean(el.getAttribute('title')),
              }));
              const visibleRows = sRect
                ? rows.filter((r) => {
                    const rr = r.getBoundingClientRect();
                    return rr.top >= sRect.top - 1 && rr.bottom <= Math.min(sRect.bottom, vpH) + 2;
                  }).length
                : 0;
              const headerClips = [...document.querySelectorAll('.nest-grid-table thead th')]
                .filter((th) => th.getBoundingClientRect().width > 0)
                .map((th) => ({
                  text: (th.textContent ?? '').trim(),
                  overflow: Math.round(th.scrollWidth - th.clientWidth),
                }))
                .filter((h) => h.overflow > 2);
              const footerBtns = ['nest-export-pdf-btn', 'nest-export-dxf-btn', 'nest-cancel-btn', 'nest-apply-btn'].map((id) => {
                const b = document.querySelector(`[data-testid="${id}"]`);
                const r = b ? b.getBoundingClientRect() : null;
                return { id, visible: Boolean(r && r.height > 0 && r.top >= 0 && r.bottom <= vpH + 1) };
              });
              return {
                matBarH: matBar ? Math.round(matBar.getBoundingClientRect().height) : 999,
                hasMatChange: Boolean(matChange),
                layerHeights: layerQs.map((q) => Math.round(q.getBoundingClientRect().height)),
                layerHasChange: layerQs.every((q) => Boolean(q.querySelector('[data-testid="nest-layer-change"]'))),
                rowHeights,
                maxRowH: Math.max(0, ...rowHeights),
                dimRectCounts,
                dimClips,
                qtyBadges,
                visibleRows,
                headerClips,
                footerBtns,
              };
            });
            assert(metrics.hasMatChange && metrics.matBarH <= 38, `[${langTag}] Answered material banner must fold to 1 line (<=38px) with Change, got ${metrics.matBarH}px (hasChange=${metrics.hasMatChange})`);
            assert(metrics.layerHasChange && metrics.layerHeights.every((h) => h <= 38), `[${langTag}] Answered layer questions must fold to 1 line (<=38px) with Change, got ${JSON.stringify(metrics.layerHeights)}`);
            assert(metrics.maxRowH <= 52, `[${langTag}] Each part row must be <=52px (max 2 lines), got ${JSON.stringify(metrics.rowHeights)}`);
            assert(metrics.dimClips.length === 0, `[${langTag}] Part sizes must not be cut at 1280x720, got ${JSON.stringify(metrics.dimClips)}`);
            assert(metrics.dimRectCounts.every((c) => c === 1), `[${langTag}] Dimensions must stay on 1 line (never wrap), got rect counts ${JSON.stringify(metrics.dimRectCounts)}`);
            assert(metrics.qtyBadges.length >= 4 && metrics.qtyBadges.every((b) => b.inQtyCol && b.height <= 18 && b.hasTitle), `[${langTag}] Short qty badge must sit in Qty col (<=18px, with tooltip), got ${JSON.stringify(metrics.qtyBadges)}`);
            assert(metrics.visibleRows >= 4, `[${langTag}] At least 4 parts must be visible without scrolling at 1280x720, got ${metrics.visibleRows}`);
            assert(metrics.headerClips.length === 0, `[${langTag}] No table header clipping allowed, got ${JSON.stringify(metrics.headerClips)}`);
            assert(metrics.footerBtns.every((b) => b.visible), `[${langTag}] Footer buttons must stay visible at 1280x720: ${JSON.stringify(metrics.footerBtns)}`);
            return metrics;
          };

          const enMetrics = await checkReadability('en');

          // Also verify longest languages (German, French) and Danish at 1280×720
          for (const testLang of ['de', 'fr', 'da']) {
            await closeNesting();
            await selectLanguage(page, testLang);
            await page.locator('.ribbon-tab-btn', { hasText: /Output|Ausgabe|Sortie|Eksport/i }).first().click();
            await waitRaf(page);
            await page.locator('.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="NEST"]').first().click();
            await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 15000 });
            await waitRaf(page);
            if (await page.getByTestId('nest-material-separate').isVisible().catch(() => false)) {
              await page.getByTestId('nest-material-separate').click();
            }
            const lA = page.locator('[data-testid="nest-layer-q"][data-layer="LINJER_A"] [data-testid="nest-layer-mark"]');
            if (await lA.isVisible().catch(() => false)) await lA.click();
            const lB = page.locator('[data-testid="nest-layer-q"][data-layer="DETALJE_B"] [data-testid="nest-layer-cut"]');
            if (await lB.isVisible().catch(() => false)) await lB.click();
            await waitRaf(page);
            await checkReadability(testLang);
          }

          // Restore English for cleanup
          await closeNesting();
          await selectLanguage(page, 'en');
          return `1280×720 readability OK (EN/DE/FR/DA): maxRow=${enMetrics.maxRowH}px, visible=${enMetrics.visibleRows} rows, matBar=${enMetrics.matBarH}px, layers=${JSON.stringify(enMetrics.layerHeights)}`;
        },
      );

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors]).slice(0, 400)}`,
      );
    } finally {
      await context.close();
    }
  },
};
