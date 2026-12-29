// Shared by the Suite 08 nesting_sheet_* groups (nesting-tal-finpuds-01): a synthetic two-material drawing like the
// blind UX test (STEEL_3MM ST-01 ×16 + ST-02 ×3, ALU_5MM AL-01 ×12 + AL-02 ×3) nested on 1000 × 600 sheets with
// separate sheets per material, which gives 9 sheets: steel 4 identical + 1, aluminium 3 identical + 1.

export function twoMaterialDxf() {
  const rect = (layer, x, y, w, h) => ['0', 'LWPOLYLINE', '8', layer, '90', '4', '70', '1', '10', x, '20', y, '10', x + w, '20', y, '10', x + w, '20', y + h, '10', x, '20', y + h];
  const text = (x, y, val) => ['0', 'TEXT', '8', 'NOTES', '10', x, '20', y, '30', 0, '40', 12, '1', val];
  const rows = [
    '0', 'SECTION', '2', 'ENTITIES',
    ...rect('STEEL_3MM', 0, 0, 450, 260), ...text(40, 120, 'ST-01 x16'),
    ...rect('STEEL_3MM', 600, 0, 320, 200), ...text(640, 90, 'ST-02 x3'),
    ...rect('ALU_5MM', 0, 400, 460, 250), ...text(40, 520, 'AL-01 x12'),
    ...rect('ALU_5MM', 600, 400, 280, 180), ...text(640, 480, 'AL-02 x3'),
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return rows.map(String).join('\r\n') + '\r\n';
}

/** Waits until the preview is fresh (export enabled and the overview drawn). */
export function waitNestFresh(page) {
  return page.waitForFunction(() => {
    const btn = document.querySelector('[data-testid="nest-export-dxf-btn"]');
    return Boolean(btn && !btn.disabled && document.querySelector('[data-testid="nest-overview-row"]'));
  }, null, { timeout: 20000 });
}

/** Opens the drawing and 2D Nesting, separate sheets, 1000 × 600, spacing 5; returns the number of sheets. */
export async function openTwoMaterialNest(ctx, page, name = 'numbers-overview.dxf', ribbonTab = 'Output') {
  const { clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
  await page.locator('[data-testid="file-open-input"]').setInputFiles({
    name,
    mimeType: 'application/dxf',
    buffer: Buffer.from(twoMaterialDxf(), 'utf8'),
  });
  await page.waitForFunction(() => (window.__DESK2D_TEST__.getStateSummary().entityCount ?? 0) >= 8, null, { timeout: 10000 });
  await waitRaf(page);
  await clickRibbonTab(page, ribbonTab);
  await clickRibbonTool(page, /^2D Nesting$/i);
  await page.waitForSelector('[data-testid="nest-part-row"]', { timeout: 8000 });
  const sep = page.getByTestId('nest-material-separate');
  if (await sep.isVisible().catch(() => false)) await sep.click();
  for (const [id, v] of [['nest-sheet-w', '1000'], ['nest-sheet-h', '600'], ['nest-gap', '5']]) {
    await page.getByTestId(id).fill(v);
    await page.getByTestId(id).press('Tab');
  }
  await waitNestFresh(page);
  await waitRaf(page);
  await waitRaf(page);
  return page.locator('.nest-sheet-tab[id^="nest-tab-"]:not(#nest-tab-all)').count();
}

/** The overview rows as the window shows them. */
export function readOverviewRows(page) {
  return page.getByTestId('nest-overview-row').evaluateAll((els) => els.map((el) => ({
    label: el.querySelector('.nest-ov-sheet-label')?.textContent?.trim() ?? '',
    material: el.querySelector('.nest-ov-mat-text')?.textContent?.trim() ?? '',
    count: Number(el.getAttribute('data-sheet-count') || '1'),
    numbers: (el.getAttribute('data-sheet-numbers') || '').split(',').filter(Boolean).map(Number),
  })));
}
