// Synthetic hole and adjacent length on the same non-current style.
export default {
  id: 'dimension_tolerance',
  title: 'Properties edits only selected dimensions and preserves the current style',
  commands: ['PROPERTIES', 'DIMSTYLE'],
  async run(ctx) {
    const { assert, getActiveDoc, waitRaf, worldToPagePoint, clickRibbonTab, recordStep } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    try {
      const blank = await getActiveDoc(page);
      const detail = { ...blank.dimStyle, name: 'Detail', scale: 1, precision: 2, decimalSeparator: ',', textHeight: 2.5 };
      const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
      const seed = { ...blank, name: 'plate', dimStyles: [blank.dimStyle, detail], entities: [
        { ...base, id: 'c', type: 'circle', center: { x: 20, y: 30 }, radius: 10 },
        { ...base, id: 'hole', type: 'dimension', dimType: 'diameter', styleName: 'Detail',
          p1: { x: 20, y: 30 }, p2: { x: 30, y: 30 }, textPos: { x: 55, y: 30 } },
        { ...base, id: 'width', type: 'dimension', dimType: 'linear', styleName: 'Detail', linearDir: 'horizontal',
          p1: { x: 0, y: 5 }, p2: { x: 80, y: 5 }, textPos: { x: 40, y: -5 } },
      ] };
      await page.getByTestId('file-open-input').setInputFiles({ name: 'plate.f2d', mimeType: 'application/octet-stream',
        buffer: Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document: seed })) });
      await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().activeTabName.includes('plate'));
      for (const token of ['ZOOM', 'W', '-10,-15', '90,55']) await ctx.submitCli(page, token);
      const pick = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const panel = page.getByTestId('dim-tolerance');
      const mode = panel.locator('select');
      const row = (key) => panel.locator('[data-shared-field="' + key + '"]');
      const type = async (field, text) => {
        const input = row(field).locator('input');
        await input.fill(text);
        await input.press('Enter');
        await waitRaf(page);
      };
      const label = () => page.getByTestId('prop-dim-text').locator('strong').innerText();
      const original = await getActiveDoc(page);
      await recordStep('A tolerance on the hole only', 'Click diameter → Properties', 'Mouse', async () => {
        await pick(15, 30);
        const rail = page.locator('[data-testid="props-edge-rail"] button');
        if (await rail.isVisible()) await rail.click();
        await panel.waitFor({ timeout: 5000 });
        await mode.selectOption('deviation');
        await type('toleranceUpper', '0,1');
        await type('toleranceLower', '0');
        await type('tolerancePrecision', '1');
        await mode.selectOption('symmetrical');
        await mode.selectOption('limits');
        assert(await label() === 'Ø20,1/20,0', 'Changing modes lost the lower deviation');
        await mode.selectOption('deviation');
        await type('dimPost', 'H7');
        assert(await label() === 'Ø20,00 +0,1/0,0 H7', 'Unexpected hole value: ' + await label());
        const d = await getActiveDoc(page);
        assert(JSON.stringify(d.entities[2]) === JSON.stringify(original.entities[2]), 'Neighbour changed');
        assert(JSON.stringify(d.dimStyles) === JSON.stringify(original.dimStyles), 'Style changed');
        await row('dimPost').locator('button').click();
        assert(!(await label()).includes('H7') && (await label()).includes('+0,1'), 'Suffix reset affected tolerance');
        await page.keyboard.press('Escape');
        await pick(40, -2.15);
        assert(await label() === '80,00', 'Neighbour should still read 80,00, got ' + await label());
      });
      await recordStep('Mixed dimensions', 'Select both → change one field → Undo', 'Mouse', async () => {
        await pick(15, 30);
        assert(await mode.inputValue() === '*VARIES*', 'Different modes must show Varies');
        await mode.selectOption('deviation');
        const upper = row('toleranceUpper').locator('input');
        assert(await upper.inputValue() === '' && await upper.getAttribute('placeholder') === 'Varies', 'Different values must show Varies');
        const before = JSON.stringify((await getActiveDoc(page)).entities);
        await upper.focus();
        await upper.blur();
        assert(JSON.stringify((await getActiveDoc(page)).entities) === before, 'Focus changed dimensions');
        await type('toleranceUpper', '0.25');
        assert((await getActiveDoc(page)).entities.slice(1).every(d => d.styleOverrides.toleranceUpper === 0.25), 'Mixed edit failed');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(JSON.stringify((await getActiveDoc(page)).entities) === before, 'One Undo must restore both');
      });
      await recordStep('Save without activating', 'Select hole → Annotate → Dim Style', 'Mouse', async () => {
        await page.keyboard.press('Escape');
        await pick(15, 30);
        await clickRibbonTab(page, 'Annotate');
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIMSTYLE"]').first().click();
        const styles = page.locator('[data-tool-panel="styles"]');
        const name = styles.locator('label', { hasText: /^Style Name/ }).locator('input');
        assert(await name.inputValue() === 'Detail', 'Expected selected style on open');
        await page.keyboard.press('Escape');
        await styles.waitFor({ state: 'hidden', timeout: 3000 });
        await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIMSTYLE"]').first().click();
        await name.fill('Copy');
        await styles.getByTestId('dimstyle-save-only').click();
        await waitRaf(page);
        const d = await getActiveDoc(page);
        assert(d.dimStyles.some(s => s.name === 'Copy') && d.dimStyle.name === original.dimStyle.name, 'Save activated a style');
        assert(d.entities[1].styleName === 'Detail', 'Save reassigned the hole');
        assert(!guards.telemetry.pageErrors.length, guards.telemetry.pageErrors.join(' | '));
      });
    } finally {
      await context.close();
    }
  },
};
