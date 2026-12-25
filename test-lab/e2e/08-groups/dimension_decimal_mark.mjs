// Suite 08 · 8.G[dimension_decimal_mark] — dimensions keep the decimal mark of the drawing (AutoCAD DIMDSEP).
// Mouse-first L3 in Core mode: open a synthetic AutoCAD-style DXF whose style and header use a comma ($DIMDSEP 44,
// DIMSTYLE 278 44) and one dimension that has its own period (DSTYLE 278 46). The canvas and Properties show 12,50
// and 22.50; Settings > Edit Dimension Styles shows Comma under Decimal Mark and switching to Period changes only the
// way the number is written. Save as DXF and DWG write the mark back and reopen the same; a new drawing stays 12.50.
import fs from 'node:fs';
import path from 'node:path';
import { RUNS_DIR } from '../../harness/runner.mjs';

const DIM = (length, y, xdata = []) => [
  0, 'DIMENSION', 8, '0', 2, '*D' + y, 10, length, 20, y + 5, 30, 0, 11, length / 2, 21, y + 5, 31, 0, 70, 32, 3, 'ISO-25',
  100, 'AcDbAlignedDimension', 13, 0, 23, y, 33, 0, 14, length, 24, y, 34, 0, 50, 0, 100, 'AcDbRotatedDimension', ...xdata,
];
const OWN_PERIOD = [1001, 'ACAD', 1000, 'DSTYLE', 1002, '{', 1070, 278, 1070, 46, 1002, '}'];

/** A drawing as AutoCAD saves it with the metric ISO-25 style: comma in the header and the style, one dimension with its own period. */
export function commaDrawingDxf() {
  return Buffer.from([
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 9, '$DIMSTYLE', 2, 'ISO-25',
    9, '$DIMDEC', 70, 2, 9, '$DIMDSEP', 70, 44, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'DIMSTYLE', 70, 1,
    0, 'DIMSTYLE', 2, 'ISO-25', 70, 0, 140, 2.5, 41, 2.5, 271, 2, 278, 44,
    0, 'ENDTAB', 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', ...DIM(12.5, 0), ...DIM(22.5, 20, OWN_PERIOD), 0, 'ENDSEC', 0, 'EOF',
  ].join('\n') + '\n', 'utf8');
}

/** Group code/value pairs of a DXF text. */
function pairs(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  return out;
}

export default {
  id: 'dimension_decimal_mark',
  title: 'Dimensions keep the drawing\'s decimal mark (DIMDSEP): canvas, Properties, Dim Style choice, DXF/DWG save and reopen',
  commands: ['DIMSTYLE', 'DIMLINEAR', 'SAVEAS'],
  async run(ctx) {
    const { assert, submitCli, recordStep, getActiveDoc, worldToPagePoint, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    const shots = path.join(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_dimension-decimal-mark`);
    const capture = async (name) => {
      fs.mkdirSync(shots, { recursive: true });
      await waitRaf(page);
      await waitRaf(page);
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
    };

    // Text drawn on the canvas, as the user sees it (the dimension text goes through fillText).
    const watchDrawnText = () => page.evaluate(() => {
      window.__dsepDrawn = [];
      for (const canvas of document.querySelectorAll('[data-testid="cad-scene-canvas"]')) {
        const c = canvas.getContext('2d');
        if (c.__dsepHooked) continue;
        c.__dsepHooked = true;
        const fillText = c.fillText.bind(c);
        c.fillText = (...args) => {
          window.__dsepDrawn.push(String(args[0]));
          window.__dsepDrawn = window.__dsepDrawn.slice(-400);
          fillText(...args);
        };
      }
    });
    // The canvas draws only when the view changes, so zoom to a slightly different window and collect what it draws.
    let jitter = 0;
    const redrawnText = async () => {
      await page.evaluate(() => { window.__dsepDrawn = []; });
      jitter = jitter ? 0 : 0.5;
      for (const input of ['ZOOM', 'W', `${-6 - jitter},-6`, `${30 + jitter},32`]) await submitCli(page, input);
      const t0 = Date.now();
      let drawn = [];
      while (Date.now() - t0 < 10000) {
        await waitRaf(page);
        drawn = await page.evaluate(() => window.__dsepDrawn ?? []);
        if (drawn.some((t) => /\d/.test(t))) break;
        await page.waitForTimeout(100);
      }
      return drawn;
    };
    const expectDrawn = async (want, notWant, label) => {
      const drawn = await redrawnText();
      for (const w of want) assert(drawn.includes(w), `${label}: the canvas must show ${w}, drew ${JSON.stringify(drawn.slice(-40))}`);
      for (const n of notWant) assert(!drawn.includes(n), `${label}: the canvas must not show ${n}`);
    };
    const zoomTo = async () => {
      for (const input of ['ZOOM', 'W', '-6,-6', '30,32']) await submitCli(page, input);
      await waitRaf(page);
    };
    const openBuffer = async (name, buffer) => {
      await page.locator('[data-testid="file-open-input"]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
      const base = name.replace(/\.[^.]+$/, '');
      await page.waitForFunction((base) => {
        const s = window.__DESK2D_TEST__.getStateSummary();
        return s.activeTabName.includes(base) && s.entityCount >= 2;
      }, base, { timeout: 30000 });
      await zoomTo();
      await watchDrawnText();
    };
    /** Click the dimension line of the dimension measured along y and read Properties > Dimension Text. */
    const propsDimText = async (lineY, length) => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      const pt = await worldToPagePoint(page, length * 0.2, lineY);
      await page.mouse.click(pt.x, pt.y);
      await waitRaf(page);
      const sel = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds);
      assert(sel.length === 1, `Clicking the dimension line at y=${lineY} must select one dimension, got ${sel.length}`);
      const row = page.getByTestId('prop-dim-text');
      if (!(await row.isVisible().catch(() => false))) {
        const rail = page.locator('[data-testid="props-edge-rail"] button');
        if (await rail.isVisible().catch(() => false)) await rail.click();
      }
      await row.waitFor({ state: 'visible', timeout: 5000 });
      return (await row.locator('strong').innerText()).trim();
    };
    const openDimStyles = async ({ keepSelection = false } = {}) => {
      if (!keepSelection) await page.keyboard.press('Escape');
      await submitCli(page, 'OPTIONS');
      await page.waitForSelector('.modal-card', { timeout: 5000 });
      await page.locator('[data-testid="settings-open-dimstyle-btn"]').click();
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 5000 });
      const panel = page.locator('[data-tool-panel="styles"]');
      await panel.waitFor({ timeout: 5000 });
      assert((await panel.locator('[data-testid="styles-tab-dim"]').getAttribute('aria-selected')) === 'true', 'Settings must open the Dim Styles tab');
      return panel;
    };
    const decimalMark = (panel) => panel.locator('label', { hasText: /^Decimal Mark/ }).locator('select');
    const closePanel = async (panel) => {
      await panel.locator('.tool-dock-close').click();
      await page.waitForFunction(() => !document.querySelector('[data-tool-panel="styles"]'), null, { timeout: 5000 });
    };
    const saveAs = async (fmt, name) => {
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
      await page.keyboard.press('Escape');
      await page.getByTestId('cli-input').press('Control+Shift+s');
      await page.getByTestId('save-as-filename-input').fill(name);
      await page.getByTestId(`save-as-fmt-${fmt}`).click();
      let file = null;
      page.once('download', (d) => { file = d; });
      await page.getByTestId('save-as-confirm-btn').click();
      const dialog = page.getByTestId('confirm-dialog');
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        const text = await dialog.innerText({ timeout: 200 }).catch(() => '');
        if (/Did the download finish\?/.test(text)) await page.getByTestId('confirm-dialog-confirm').click().catch(() => {});
        else if (/Save as DWG\?/.test(text)) await page.getByTestId('confirm-dialog-secondary').click().catch(() => {});
        const verified = page.getByTestId('file-notice-download-verified');
        if (await verified.isVisible().catch(() => false)) await verified.click().catch(() => {});
        if (file && !(await dialog.isVisible().catch(() => false))) break;
        await page.waitForTimeout(100);
      }
      assert(file, `${fmt}: no download`);
      return fs.readFileSync(await file.path());
    };

    try {
      await ctx.startBlankViaRibbon(page);

      await recordStep('Open comma drawing', 'Open > AutoCAD DXF with $DIMDSEP 44', 'Canvas + Properties show the drawing\'s mark', async () => {
        await openBuffer('Komma-maal.dxf', commaDrawingDxf());
        // The three review pictures come first, so a run without the fix shows the same views.
        await capture('1-opened-comma-drawing');
        const pt = await worldToPagePoint(page, 12.5 * 0.2, 5);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        const rail = page.locator('[data-testid="props-edge-rail"] button');
        if (await rail.isVisible().catch(() => false)) await rail.click();
        await page.waitForTimeout(300);
        await capture('2-properties-dimension');
        const stylePanel = await openDimStyles();
        await capture('3-dimstyle-decimal-mark');
        await closePanel(stylePanel);
        await page.keyboard.press('Escape');
        await expectDrawn(['12,50', '22.50'], ['12.50', '22,50'], 'Opened');
        const a = await propsDimText(5, 12.5);
        assert(a === '12,50', `Properties > Dimension Text must be 12,50, got "${a}"`);
        const b = await propsDimText(25, 22.5);
        assert(b === '22.50', `The dimension with its own period must stay 22.50, got "${b}"`);
        const doc = await getActiveDoc(page);
        const measured = doc.entities.filter((e) => e.type === 'dimension').map((e) => Math.abs(e.p2.x - e.p1.x)).sort((x, y) => x - y);
        assert(measured[0] === 12.5 && measured[1] === 22.5, `The measured values must stay 12.5 and 22.5, got ${measured}`);
        return 'Canvas and Properties show 12,50 (style comma) and 22.50 (own period)';
      });

      await recordStep('Dim Style decimal mark', 'Settings > Edit Dimension Styles > Decimal Mark', 'Shows Comma; Period rewrites only the mark', async () => {
        const panel = await openDimStyles();
        let select = decimalMark(panel);
        assert((await select.inputValue()) === ',', `Decimal Mark must show the drawing's comma, got "${await select.inputValue()}"`);
        assert(await panel.getByTestId('dimstyle-save-apply-hint').isVisible(), 'The panel must say what Save and Apply each do');
        const card = (await panel.locator('.layer-card', { hasText: 'ISO-25' }).innerText()).replace(/\s+/g, ' ');
        assert(/Closed Arrow/.test(card) && /12,5/.test(card), `The ISO-25 card must name the tick style and show the comma, got "${card}"`);
        // Esc on the list closes the panel and changes nothing.
        await select.focus();
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-tool-panel="styles"]'), null, { timeout: 5000 });
        await expectDrawn(['12,50', '22.50'], ['12.50'], 'Esc on Decimal Mark');
        const again = await openDimStyles();
        select = decimalMark(again);
        await select.selectOption('.');
        await again.locator('button.btn-primary', { hasText: /Save & Set Current DimStyle/i }).click();
        await waitRaf(page);
        await closePanel(again);
        await expectDrawn(['12.50', '22.50'], ['12,50'], 'Period');
        const doc = await getActiveDoc(page);
        assert(doc.entities.filter((e) => e.type === 'dimension').every((e) => e.textOverride === undefined || e.textOverride === ''),
          'Choosing the mark must not turn dimensions into hand-written text');
        const back = await openDimStyles();
        await decimalMark(back).selectOption(',');
        await back.locator('button.btn-primary', { hasText: /Save & Set Current DimStyle/i }).click();
        await waitRaf(page);
        await closePanel(back);
        await expectDrawn(['12,50', '22.50'], ['12.50'], 'Comma again');

        // A second style saved with a period keeps the period (the form's choice is part of the edited style), and
        // Set Current on ISO-25 afterwards says so in the result line instead of repeating the last save.
        const second = await openDimStyles();
        await second.locator('label', { hasText: /^Style Name/ }).locator('input').fill('MECH');
        await decimalMark(second).selectOption('.');
        await second.locator('button.btn-primary', { hasText: /Save & Set Current DimStyle/i }).click();
        await waitRaf(page);
        const saved = await second.getByTestId('styles-apply-msg').innerText();
        assert(/Saved & activated "MECH"/.test(saved), `Save must report the new style, got "${saved}"`);
        let styles = await getActiveDoc(page);
        const mech = (styles.dimStyles ?? []).find((s) => s.name === 'MECH');
        assert(mech && mech.decimalSeparator !== ',' && styles.dimStyle.name === 'MECH', `MECH must be current and keep the chosen period, got ${JSON.stringify(mech?.decimalSeparator)}`);
        await second.locator('.layer-card', { hasText: 'ISO-25' }).getByRole('button', { name: 'Set Current' }).click();
        await waitRaf(page);
        const current = await second.getByTestId('styles-apply-msg').innerText();
        assert(/Current dimension style is now "ISO-25"/.test(current) && !/Saved & activated/.test(current),
          `Set Current must name the style now current, got "${current}"`);
        styles = await getActiveDoc(page);
        assert(styles.dimStyle.name === 'ISO-25' && styles.dimStyle.decimalSeparator === ',', `ISO-25 must be current with its comma, got ${styles.dimStyle.name} ${JSON.stringify(styles.dimStyle.decimalSeparator)}`);
        await closePanel(second);
        await expectDrawn(['12,50', '22.50'], ['12.50'], 'Set Current ISO-25');

        // Apply the style to the dimension with its own period: it takes the style's comma; Undo gives the period back.
        await page.keyboard.press('Escape');
        const pt = await worldToPagePoint(page, 22.5 * 0.2, 25);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
        const applyPanel = await openDimStyles({ keepSelection: true });
        await applyPanel.locator('.layer-card', { hasText: 'ISO-25' }).getByRole('button', { name: 'Apply to 1 selected' }).click();
        await waitRaf(page);
        const msg = await applyPanel.getByTestId('styles-apply-msg').innerText();
        assert(/Applied "ISO-25" to 1 dimension/.test(msg), `Apply must report what it did, got "${msg}"`);
        await closePanel(applyPanel);
        await expectDrawn(['12,50', '22,50'], ['22.50'], 'Applied ISO-25');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        await expectDrawn(['12,50', '22.50'], ['22,50'], 'Undo apply');
        return 'Decimal Mark showed Comma; Esc on it closed the panel; Period gave 12.50, Comma again 12,50; MECH kept its period and Set Current named ISO-25; the own period stayed 22.50 until Apply gave it 22,50, and Undo gave 22.50 back';
      });

      await recordStep('Save as DXF and reopen', 'Ctrl+Shift+S > DXF', '$DIMDSEP 44, style 278 44, own DSTYLE 278 46', async () => {
        const text = (await saveAs('dxf', 'Komma-gemt.dxf')).toString('utf8');
        const p = pairs(text);
        const hdr = p.findIndex(([c, v]) => c === 9 && v === '$DIMDSEP');
        assert(hdr >= 0 && p[hdr + 1][1] === '44', `The DXF header must hold $DIMDSEP 44, got ${hdr >= 0 ? p[hdr + 1][1] : 'nothing'}`);
        const rec = p.findIndex(([c, v]) => c === 0 && v === 'DIMSTYLE');
        const styleBlock = [];
        for (let i = 0; i < p.length; i++) {
          if (p[i][0] !== 0 || p[i][1] !== 'DIMSTYLE') continue;
          const r = [];
          for (let j = i + 1; j < p.length && p[j][0] !== 0; j++) r.push(p[j]);
          styleBlock.push(r);
        }
        assert(rec >= 0, 'The DXF must have a DIMSTYLE table');
        const iso = styleBlock.find((r) => r.some(([c, v]) => c === 2 && v === 'ISO-25'));
        assert(iso && iso.some(([c, v]) => c === 278 && v === '44'), 'DIMSTYLE ISO-25 must hold 278 = 44');
        assert(/1070\s*\r?\n\s*278\s*\r?\n\s*1070\s*\r?\n\s*46\b/.test(text), 'The dimension with its own period must keep DSTYLE 278 = 46');
        assert(p.some(([c, v]) => c === 1 && v === '12,50'), 'The saved dimension block text must read 12,50 so AutoCAD shows the same');
        await openBuffer('Komma-gemt.dxf', Buffer.from(text, 'utf8'));
        await expectDrawn(['12,50', '22.50'], ['12.50'], 'Reopened DXF');
        return 'DXF holds $DIMDSEP 44, ISO-25 278 44, DSTYLE 278 46 and block text 12,50; reopened the same';
      });

      await recordStep('Save as DWG and reopen', 'Ctrl+Shift+S > DWG', 'Same text after reopening', async () => {
        const bytes = await saveAs('dwg', 'Komma-gemt.dwg');
        await openBuffer('Komma-gemt.dwg', bytes);
        await expectDrawn(['12,50', '22.50'], ['12.50'], 'Reopened DWG');
        return 'DWG reopened with 12,50 and 22.50';
      });

      await recordStep('New drawing', 'New > DIMLINEAR 0,0 12.5,0 6,8', 'Drawings without the setting look as before', async () => {
        await ctx.startBlankViaRibbon(page);
        await watchDrawnText();
        const panel = await openDimStyles();
        assert((await decimalMark(panel).inputValue()) === '.', 'A new drawing must start with Period, as before');
        await closePanel(panel);
        for (const input of ['DIMLINEAR', '0,0', '12.5,0', '6,8']) await submitCli(page, input);
        await zoomTo();
        await expectDrawn(['12.50'], ['12,50'], 'New drawing');
        return 'New drawing shows Period and 12.50';
      });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
