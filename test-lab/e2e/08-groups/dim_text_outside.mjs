// Suite 08 · 8.G[dim_text_outside] — maal-tekst-udenfor-01. The value of a linear dimension is dragged outside the
// extension lines with its own grip, with the mouse: the dimension line follows it (the default) or, with "A line leads
// to the value" in Dim Styles, a leader is drawn to it. "Put value back in place" in Properties puts it back in one
// click and Ctrl+Z undoes that. MOVE keeps the value with the dimension. Saved as DXF and DWG and opened again, the value
// stands where it was put (DXF group 11 with flag 128). A dimension too narrow for its arrows draws them outside.
// Every visible change is checked on the canvas pixels. Synthetic drawing only; files stay in this browser's storage.
export default {
  id: 'dim_text_outside',
  title: 'Move a dimension value outside with its grip (dimension line follows or a leader), put it back from Properties, MOVE, DXF/DWG reopen, narrow dimension arrows outside',
  commands: ['DIMLINEAR', 'DIMARC', 'ARC', 'DIMSTYLE', 'PROPERTIES', 'MOVE', 'SAVEAS', 'OPEN'],
  async run(ctx) {
    const { assert, submitCli, recordStep, waitRaf, worldToPagePoint, getActiveDoc, clickRibbonTab } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1440, height: 900 }, enablePreview: false });
    page.setDefaultTimeout(7500);
    try {
      await ctx.startBlankViaRibbon(page);
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          configurable: true,
          value: async ({ suggestedName }) => {
            const root = await navigator.storage.getDirectory();
            return root.getFileHandle(suggestedName, { create: true });
          },
        });
      });
      const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
      const click = async (x, y) => {
        const pt = await worldToPagePoint(page, x, y);
        await page.mouse.move(pt.x, pt.y, { steps: 4 });
        await waitRaf(page);
        await page.mouse.click(pt.x, pt.y);
        await waitRaf(page);
      };
      const zoom = async () => {
        for (const t of ['ZOOM', 'W', '-5,-45', '135,25']) await submitCli(page, t);
        await key('Escape');
      };
      const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
      const main = async () => (await dims()).find((d) => Math.abs(d.p2.x - d.p1.x) > 50);
      /** The style the main dimension is drawn with (its named style, else the drawing's), with its overrides. */
      const style = async () => {
        const doc = await getActiveDoc(page);
        const d = doc.entities.find((e) => e.type === 'dimension' && Math.abs(e.p2.x - e.p1.x) > 50);
        const named = d?.styleName ? (doc.dimStyles ?? []).find((x) => x.name === d.styleName) : undefined;
        return { ...(named ?? doc.dimStyle), ...(d?.styleOverrides ?? {}), ...(d?.dimScale ? { scale: d.dimScale } : {}) };
      };
      const h = async () => { const s = await style(); return s.textHeight * (s.scale ?? 1); };
      /** Is something drawn within 3 px of a world point? Compared with an empty spot of the same canvas. */
      const inkAt = async (x, y) => {
        await waitRaf(page);
        return page.evaluate(([wx, wy]) => {
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          const rect = canvas.getBoundingClientRect();
          const px = (sx, sy) => [Math.round(sx * canvas.width / rect.width), Math.round(sy * canvas.height / rect.height)];
          const g = canvas.getContext('2d');
          const empty = window.__DESK2D_TEST__.worldToScreen(130, 20, 0);
          const [ex, ey] = px(empty.x, empty.y);
          const bg = g.getImageData(ex, ey, 1, 1).data;
          const s = window.__DESK2D_TEST__.worldToScreen(wx, wy, 0);
          const [cx, cy] = px(s.x, s.y);
          const d = g.getImageData(cx - 3, cy - 3, 7, 7).data;
          for (let i = 0; i < d.length; i += 4) {
            if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 90) return true;
          }
          return false;
        }, [x, y]);
      };
      const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, `${what}: expected ${b}, got ${a}`);
      /** Select the main dimension (click its line) and drag its value's grip, click by click, to `to` (the value's middle). */
      const dragValue = async (to, fromX = 50) => {
        await key('Escape');
        const d = await main();
        const lineY = d.textPos.y;
        await click(30, lineY);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds)).includes(d.id), 'Clicking the dimension line did not select the dimension');
        await click(fromX, lineY + 0.7 * await h());
        const grip = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
        const middle = { x: fromX, y: lineY + 0.7 * await h() };
        assert(grip && Math.hypot(grip.point.x - middle.x, grip.point.y - middle.y) < 1e-6,
          `The click on the value took ${grip ? `the grip at ${grip.point.x},${grip.point.y}` : 'no grip'}, not the value's grip at ${middle.x},${middle.y}`);
        const prompt = page.getByTestId('dim-value-grip-prompt');
        assert(await prompt.isVisible() && /Click where the value should go/.test(await prompt.innerText()), 'No prompt says where to click after the value grip was taken');
        await click(to.x, to.y);
        assert(await prompt.count() === 0, 'The prompt stays after the value was placed');
        await key('Escape');
        return main();
      };

      for (const t of ['DIMLINEAR', '0,0', '100,0', '50,-15']) await submitCli(page, t);
      await key('Escape');
      for (const t of ['DIMLINEAR', '10,10', '13,10', '11.5,18']) await submitCli(page, t);
      await key('Escape');
      await zoom();

      let lineY = 0;
      await recordStep('Drag the value outside: the dimension line follows', 'Click the dimension › click the grip on the value › click beside it', 'Mouse on canvas (noun-first)', async () => {
        const th = await h();
        const target = { x: 118, y: -25 };
        const before = await inkAt(108, target.y - 0.7 * th);
        const d = await dragValue(target);
        assert(d.userTextPos, 'The dimension has no moved value after the drag');
        lineY = d.textPos.y;
        near(lineY, target.y - 0.7 * th, 0.5, 'The dimension line did not move with the value');
        near(d.userTextPos.x, target.x, 0.5, 'The value is not where it was dropped');
        assert(d.p1.x === 0 && d.p2.x === 100, 'The measured points changed');
        assert(!before && await inkAt(108, lineY), 'The dimension line is not drawn on to the moved value');
        return `Value at x ${d.userTextPos.x.toFixed(1)}, line at y ${lineY.toFixed(1)}, drawn on past the extension line`;
      });

      await recordStep('Put the value back in place in one click, and Ctrl+Z', 'Properties strip › Put value back in place › Ctrl+Z', 'Mouse + keyboard', async () => {
        await click(30, lineY);
        const props = page.locator('[data-side-panel="props"]');
        if (await props.count() === 0) await page.getByTestId('dock-tab-props').click();
        const btn = page.getByTestId('props-dim-text-reset-btn');
        await btn.waitFor({ state: 'visible' });
        const hint = await page.getByTestId('props-dim-text-place').innerText();
        assert(/has been moved/.test(hint), `Properties hint: ${hint}`);
        await btn.click();
        await waitRaf(page);
        let d = await main();
        assert(!d.userTextPos, 'The value was not put back');
        near(d.textPos.y, lineY, 1e-6, 'Putting the value back moved the dimension line');
        near(d.textPos.x, 50, 1e-6, 'The grip of the dimension line was left out where the value had been');
        assert(!await inkAt(108, lineY), 'The line past the extension line is still drawn');
        assert(await btn.count() === 0, 'The button is still offered after the value is back');
        await page.mouse.move(700, 120);
        await key('Escape');
        await key('Control+z');
        d = await main();
        assert(d.userTextPos && await inkAt(108, lineY), 'Ctrl+Z did not bring the moved value back');
        return 'One click put it back (line stays), Ctrl+Z brought it back';
      });

      await recordStep('Dim Styles: "A line leads to the value", then drag again', 'Annotate › Dim Style › When the value is moved › Save; drag the value above', 'Mouse', async () => {
        await key('Escape');
        await clickRibbonTab(page, 'Annotate');
        const btn = page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIMSTYLE"]').first();
        await btn.waitFor({ state: 'visible' });
        await btn.click();
        const panel = page.locator('[data-tool-panel="styles"]');
        await panel.waitFor();
        const choice = panel.getByTestId('dimstyle-text-move');
        await choice.scrollIntoViewIfNeeded();
        const options = await choice.locator('option').allInnerTexts();
        assert(options.join('|') === 'The dimension line follows the value|A line leads to the value|The value stands alone, without a line', `Options: ${options.join(' | ')}`);
        assert(await choice.inputValue() === '0', `The choice does not start on the default: ${await choice.inputValue()}`);
        const hint = panel.getByTestId('dimstyle-text-move-hint');
        assert(await hint.isVisible() && /no room between the extension lines/.test(await hint.innerText()), 'The style choice does not say it also counts for narrow dimensions');
        await choice.selectOption('1');
        await panel.getByRole('button', { name: /Save & Set Current DimStyle/ }).click();
        await waitRaf(page);
        assert((await style()).textMove === 1, 'The choice was not saved in the style');
        await key('Escape');
        await page.mouse.move(700, 120);
        // The value still stands on the continued dimension line (it went there with the line following it).
        const d = await dragValue({ x: 112, y: 8 }, (await main()).userTextPos.x);
        const s = await style();
        const gap = 0.25 * s.textHeight * (s.scale ?? 1);
        const mid = { x: 50, y: d.textPos.y };
        const end = { x: d.userTextPos.x - gap, y: d.userTextPos.y };
        const leaderMid = { x: (mid.x + end.x) / 2, y: (mid.y + end.y) / 2 };
        assert(await inkAt(leaderMid.x, leaderMid.y), `No leader drawn at ${leaderMid.x.toFixed(1)},${leaderMid.y.toFixed(1)}`);
        assert(!await inkAt(108, d.textPos.y), 'With a leader the dimension line must not be drawn on past the extension line');
        return `Saved "A line leads to the value"; leader drawn to ${d.userTextPos.x.toFixed(1)},${d.userTextPos.y.toFixed(1)}`;
      });

      await recordStep('MOVE takes the value along', 'Select the dimension › MOVE 0,0 › 10,0 › Ctrl+Z', 'Noun-first + command line', async () => {
        const d0 = await main();
        await key('Escape');
        await click(30, d0.textPos.y);
        for (const t of ['MOVE', '0,0', '10,0']) await submitCli(page, t);
        const d1 = await main();
        near(d1.userTextPos.x - d0.userTextPos.x, 10, 1e-6, 'MOVE did not take the value along');
        near(d1.userTextPos.y, d0.userTextPos.y, 1e-6, 'MOVE changed the value height');
        await key('Escape');
        await key('Control+z');
        near((await main()).userTextPos.x, d0.userTextPos.x, 1e-6, 'Ctrl+Z after MOVE');
        return `Value moved 10 with the dimension and back with Ctrl+Z`;
      });

      const saveAs = async (name, fmt) => {
        await page.getByTestId('cli-input').press('Control+Shift+s');
        await page.getByTestId('save-as-filename-input').fill(name);
        await page.getByTestId(`save-as-fmt-${fmt}`).click();
        await page.getByTestId('save-as-confirm-btn').click();
        const dialog = page.getByTestId('confirm-dialog');
        if (await dialog.waitFor({ timeout: 1500 }).then(() => true, () => false)) await page.getByTestId('confirm-dialog-confirm').click();
      };
      const storedBytes = (file) => page.evaluate(async (n) => {
        const root = await navigator.storage.getDirectory();
        for (let i = 0; i < 50; i++) {
          try {
            const f = await (await root.getFileHandle(n)).getFile();
            if (f.size > 0) return Array.from(new Uint8Array(await f.arrayBuffer()));
          } catch { /* not written yet */ }
          await new Promise((r) => setTimeout(r, 100));
        }
        return [];
      }, file);
      const reopen = async (bytes, name) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
        await chooser.setFiles([{ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
        await page.waitForFunction((n) => (document.querySelector('.doc-tab.active')?.getAttribute('title') ?? '').startsWith(n), name, { timeout: 15000 });
        await zoom();
      };
      const original = await main();
      const originalTab = await page.locator('.doc-tab').evaluateAll((tabs) => tabs.findIndex((t) => t.classList.contains('active')));
      for (const fmt of ['dxf', 'dwg']) {
        await recordStep(`Save as ${fmt.toUpperCase()} and open again: the value stands where it was put`, `Save As (${fmt.toUpperCase()}) › Open`, 'Mouse → file → mouse', async () => {
          await page.locator('.doc-tab').nth(originalTab).click();
          await key('Escape');
          await saveAs(`value-outside-${fmt}`, fmt);
          const bytes = await storedBytes(`value-outside-${fmt}.${fmt}`);
          assert(bytes.length > 0, `No ${fmt} file was written`);
          let note = '';
          if (fmt === 'dxf') {
            const lines = Buffer.from(bytes).toString('latin1').split(/\r?\n/).map((s) => s.trim());
            const moved = [];
            for (let i = 0; i + 1 < lines.length; i += 2) {
              if (lines[i] !== '0' || lines[i + 1] !== 'DIMENSION') continue;
              let j = i + 2;
              const rec = {};
              for (; j + 1 < lines.length && lines[j] !== '0'; j += 2) rec[lines[j]] ??= lines[j + 1];
              if ((Number(rec['70']) & 128) !== 0) moved.push(rec);
            }
            assert(moved.length === 1, `${moved.length} DIMENSION records carry the user-placed flag (128), expected 1`);
            near(Number(moved[0]['11']), original.userTextPos.x, 1e-6, 'DXF group 11 x');
            near(Number(moved[0]['21']), original.userTextPos.y, 1e-6, 'DXF group 21 y');
            note = `group 70 = ${moved[0]['70']}, 11/21 = ${Number(moved[0]['11']).toFixed(2)}/${Number(moved[0]['21']).toFixed(2)}; `;
          }
          await reopen(bytes, `reopened-value.${fmt}`);
          const back = await main();
          assert(back?.userTextPos, `The reopened ${fmt} lost the moved value`);
          near(back.userTextPos.x, original.userTextPos.x, 1e-6, `Reopened ${fmt} value x`);
          near(back.userTextPos.y, original.userTextPos.y, 1e-6, `Reopened ${fmt} value y`);
          const s = await style();
          assert((back.styleOverrides?.textMove ?? s.textMove) === 1, `The reopened ${fmt} lost "A line leads to the value"`);
          const gap = 0.25 * s.textHeight * (s.scale ?? 1);
          const lm = { x: (50 + back.userTextPos.x - gap) / 2, y: (back.textPos.y + back.userTextPos.y) / 2 };
          assert(await inkAt(lm.x, lm.y), `The reopened ${fmt} does not draw the leader`);
          return `${note}reopened with the value at ${back.userTextPos.x.toFixed(2)},${back.userTextPos.y.toFixed(2)} and its leader`;
        });
      }

      await recordStep('A dimension too narrow for its arrows draws them outside', 'DIMLINEAR 3 mm', 'Canvas pixels', async () => {
        const s = await style();
        const asz = s.arrowSize * (s.scale ?? 1);
        const narrow = (await dims()).find((d) => Math.abs(d.p2.x - d.p1.x) < 5);
        assert(narrow, 'The 3 mm dimension is missing');
        const y = narrow.textPos.y;
        assert(await inkAt(10 - 1.5 * asz, y) && await inkAt(13 + 1.5 * asz, y), 'The arrow tails outside the extension lines are not drawn');
        // Just past the left tail (one arrow long) nothing is drawn.
        assert(!await inkAt(10 - 2 * asz - 1.5, y), 'The tail beyond the left arrow is longer than one arrow');
        return `Arrows outside the 3 mm dimension, tails drawn at ${(10 - 1.5 * asz).toFixed(2)} and ${(13 + 1.5 * asz).toFixed(2)}`;
      });

      await recordStep('Zoomed out, a click on an arc length value takes the value grip, not the arc grip beside it', 'ARC › DIMARC › zoom out › click the dimension › click the grip on the value › click beside it', 'Mouse on canvas', async () => {
        await key('Escape');
        for (const t of ['ARC', 'C', '200,0', '250,0', '200,50']) await submitCli(page, t);
        await key('Escape');
        for (const t of ['ZOOM', 'W', '140,-30', '330,110']) await submitCli(page, t);
        await key('Escape');
        await submitCli(page, 'DIMARC');
        await click(200 + 50 * Math.SQRT1_2, 50 * Math.SQRT1_2);
        await click(245, 45);
        await key('Escape');
        const arcDim = async () => (await dims()).find((d) => d.dimType === 'arcLength');
        const d0 = await arcDim();
        assert(d0, 'DIMARC made no arc length dimension');
        const r = Math.hypot(d0.textPos.x - 200, d0.textPos.y);
        const a0 = Math.atan2(d0.textPos.y, d0.textPos.x - 200);
        // So far out that the value grip (about 9 units from the arc grip with lettering 10 high) is in reach of both.
        for (const t of ['ZOOM', 'W', '-450,-500', '850,500']) await submitCli(page, t);
        await key('Escape');
        const a70 = 70 * Math.PI / 180;
        await click(200 + r * Math.cos(a70), r * Math.sin(a70));
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds)).includes(d0.id), 'Clicking the dimension arc did not select it');
        // The value's middle stands beyond the arc grip, outward and a little along the arc (as the canvas grip shows).
        const valueGrip = { x: d0.textPos.x + 4.6, y: d0.textPos.y + 8.1 };
        const s0 = await worldToPagePoint(page, d0.textPos.x, d0.textPos.y);
        const s1 = await worldToPagePoint(page, valueGrip.x, valueGrip.y);
        assert(Math.hypot(s1.x - s0.x, s1.y - s0.y) < 8, 'The view is not zoomed out far enough for the two grips to be in reach of one click');
        await click(valueGrip.x, valueGrip.y);
        const grip = await page.evaluate(() => window.__DESK2D_TEST__.getOverlayState().activeGrip);
        assert(grip && Math.hypot(grip.point.x - d0.textPos.x, grip.point.y - d0.textPos.y) > 1,
          `The click on the value took ${grip ? `the grip at ${grip.point.x.toFixed(2)},${grip.point.y.toFixed(2)} (the arc's)` : 'no grip'}`);
        await click(330, 40);
        await key('Escape');
        const d1 = await arcDim();
        assert(d1.userTextPos, 'The arc length value was not moved');
        near(Math.atan2(d1.textPos.y, d1.textPos.x - 200), a0, 1e-6, 'The arc moved to another angle');
        near(d1.p2.x, d0.p2.x, 1e-9, 'The measured arc changed');
        return `Value grip taken at ${Math.hypot(s1.x - s0.x, s1.y - s0.y).toFixed(1)} px from the arc grip; value moved to ${d1.userTextPos.x.toFixed(1)},${d1.userTextPos.y.toFixed(1)}, arc kept at ${(a0 * 180 / Math.PI).toFixed(0)}°`;
      });

      await recordStep('One-drag mouse move on the dimension value grip works and one Ctrl+Z undoes it (maal-naboer-01)', 'DIMLINEAR 100 mm › click dimension › press and drag value grip › release › Ctrl+Z', 'Mouse drag + keyboard', async () => {
        await key('Escape');
        await ctx.startBlankViaRibbon(page);
        for (const t of ['DIMLINEAR', '0,0', '100,0', '50,-25']) await submitCli(page, t);
        await key('Escape');
        for (const t of ['ZOOM', 'W', '-30,-70', '165,30']) await submitCli(page, t);
        await key('Escape');
        const th = await h();
        const d0 = await main();
        assert(d0 && !d0.userTextPos, 'Fresh dimension already has userTextPos');
        await click(30, d0.textPos.y);
        assert((await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds)).includes(d0.id), 'Did not select dimension before drag');
        const fromPt = await worldToPagePoint(page, 50, d0.textPos.y + 0.7 * th);
        const toPt = await worldToPagePoint(page, 125, -38);
        await page.mouse.move(fromPt.x, fromPt.y, { steps: 3 });
        await waitRaf(page);
        await page.mouse.down();
        await page.mouse.move(toPt.x, toPt.y, { steps: 10 });
        await waitRaf(page);
        await page.mouse.up();
        await waitRaf(page);
        const afterDrag = await main();
        assert(afterDrag.userTextPos, 'Dragging the value grip in one drag did not move the value');
        near(afterDrag.userTextPos.x, 125, 1.5, 'Dragged value x');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const afterUndo = await main();
        assert(!afterUndo.userTextPos, 'One Ctrl+Z did not restore the dragged value');
        await key('Escape');
        return `Single-drag moved value to x=${afterDrag.userTextPos.x.toFixed(1)} and one Ctrl+Z restored it`;
      });

      // Measure the actual scene on both tabs. Layout 1 fits the drawing, so recover its scale
      // from the four extension lines, independently of where the labels were placed.
      const measureChain = async (paper, narrow) => {
        await waitRaf(page);
        return page.evaluate(({ paper, narrow }) => {
          const api = window.__DESK2D_TEST__;
          const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
          const rect = canvas.getBoundingClientRect();
          const px = ({ x, y }) => [Math.round(x * canvas.width / rect.width), Math.round(y * canvas.height / rect.height)];
          const { width, height } = canvas;
          const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
          const index = (x, y) => {
            if (x < 0 || y < 0 || x >= width || y >= height) throw Error(`Outside canvas: ${x},${y} of ${width}×${height}`);
            return (y * width + x) * 4;
          };
          // Empty area above and left of the chain, or 10 mm inside the A3 frame.
          const ref = px(paper ? api.paperToScreen(20, 277) : api.worldToScreen(-55, 65, 0));
          const bg = index(...ref);
          const [frameLeft, frameTop] = paper ? px(api.paperToScreen(13, 284)) : [0, 0];
          const [frameRight, frameBottom] = paper ? px(api.paperToScreen(407, 35)) : [width - 1, height - 1];
          const ink = (x, y) => {
            // Fit can put a missing label's expected position off the sheet. Neither
            // the frame nor the desktop outside the drawing window is dimension ink.
            if (paper && (x < frameLeft || x > frameRight || y < frameTop || y > frameBottom)) return false;
            const i = index(x, y);
            return Math.abs(data[i] - data[bg]) + Math.abs(data[i + 1] - data[bg + 1]) + Math.abs(data[i + 2] - data[bg + 2]) > 90;
          };
          if (data[bg + 3] !== 255) throw Error('Transparent chain background');
          for (let x = ref[0] - 3; x <= ref[0] + 3; x++) {
            for (let y = ref[1] - 3; y <= ref[1] + 3; y++) {
              if (ink(x, y)) throw Error('Chain reference is not empty');
            }
          }
          let project = (x, y) => px(api.worldToScreen(x, y, 0));
          if (paper) {
            // Exclude the frame and title block. The dimension line is the longest horizontal row.
            let row = frameTop, most = 0;
            for (let y = frameTop; y <= frameBottom; y++) {
              let count = 0;
              for (let x = frameLeft; x <= frameRight; x++) if (ink(x, y)) count++;
              if (count > most) { most = count; row = y; }
            }
            const stems = [];
            for (let x = frameLeft; x <= frameRight; x++) {
              if (ink(x, row + 20) && !ink(x - 1, row + 20)) stems.push(x);
            }
            if (stems.length !== 4) throw Error(`Layout 1: expected four extension lines below row ${row}, got ${stems}`);
            const scale = (stems[3] - stems[0]) / 34;
            project = (x, y) => [Math.round(stems[0] + x * scale), Math.round(row + (25 - y) * scale)];
          }
          const inkAt = (x, y) => {
            const [cx, cy] = project(x, y);
            for (let i = cx - 3; i <= cx + 3; i++) {
              for (let j = cy - 3; j <= cy + 3; j++) if (ink(i, j)) return true;
            }
            return false;
          };
          const inkInRect = (x1, y1, x2, y2) => {
            const [left, bottom] = project(x1, y1);
            const [right, top] = project(x2, y2);
            let count = 0;
            for (let i = left; i <= right; i++) {
              for (let j = top; j <= bottom; j++) if (ink(i, j)) count++;
            }
            return count;
          };
          if (narrow) return {
            ref, leftLine: inkAt(-27.5, 25), leftText: inkInRect(-42, 28, -12, 39),
            rightLine: inkAt(61.5, 25), rightText: inkInRect(47, 28, 77, 39),
            // The horizontal leader at y=44 can exceed the text threshold on its own.
            // Sample it past the elbow at x=15 and count the digits only above it.
            leader: inkInRect(14, 28, 17, 39), shelf: inkInRect(18, 43, 46, 45),
            lifted: inkInRect(15, 46, 46, 55),
          };
          // The top of each 2.5 mm label is clear of the 1.25 mm extension above the dimension line.
          const labels = [5, 15, 27].map((x) => {
            const [cx, top] = project(x, 28.5);
            const [left, bottom] = project(x - 4.8, 26.5);
            const [right] = project(x + 4.8, 26.5);
            let lo = right, hi = left, count = 0;
            for (let i = left; i <= right; i++) {
              for (let j = top; j <= bottom; j++) {
                if (ink(i, j)) { lo = Math.min(lo, i); hi = Math.max(hi, i); count++; }
              }
            }
            return { x, count, offset: ((lo + hi) / 2 - cx) / ((right - left) / 9.6) };
          });
          return { ref, labels };
        }, { paper, narrow });
      };

      for (const narrow of [false, true]) {
        const name = narrow ? 'Narrow chain: free sides and lifted middle' : 'Default chain: three centered values';
        await recordStep(name, 'DIMLINEAR 10 + 10 + 14 mm on Model and Layout 1', 'Ribbon + canvas pixels', async () => {
          await ctx.startBlankViaRibbon(page);
          if (narrow) {
            await clickRibbonTab(page, 'Annotate');
            await page.locator('.cad-ribbon-strip [data-ribbon-cmd="DIMSTYLE"]').first().click();
            const panel = page.locator('[data-tool-panel="styles"]');
            for (const [label, value] of [['Text Height', '10'], ['Arrow Size', '6']]) {
              const input = panel.getByLabel(label, { exact: true });
              await input.fill(value);
              await input.press('Tab');
            }
            await panel.getByRole('button', { name: /Save & Set Current DimStyle/ }).click();
            await waitRaf(page);
            await key('Escape');
          }
          const ds = await style();
          assert(ds.textHeight === (narrow ? 10 : 2.5) && ds.arrowSize === (narrow ? 6 : 2.5) && ds.scale === 1,
            `${name}: unexpected text/arrow/scale ${ds.textHeight}/${ds.arrowSize}/${ds.scale}`);
          for (const [x1, x2] of [[0, 10], [10, 20], [20, 34]]) {
            for (const t of ['DIMLINEAR', `${x1},0`, `${x2},0`, `${(x1 + x2) / 2},25`]) await submitCli(page, t);
            await key('Escape');
          }
          assert((await dims()).length === 3, 'Expected exactly three dimensions');
          for (const t of ['ZOOM', 'W', '-65,-10', '105,85']) await submitCli(page, t);
          await key('Escape');
          const model = await measureChain(false, narrow);
          await page.locator('.space-tab', { hasText: /Layout 1/ }).first().click();
          await waitRaf(page);
          const sheet = await measureChain(true, narrow);
          await page.getByTestId('space-tab-model').click();
          await waitRaf(page);
          const evidence = JSON.stringify({ model, sheet });
          for (const [tab, m] of [['Model', model], ['Layout 1', sheet]]) {
            if (narrow) {
              assert(m.leftLine && m.leftText > 40, `${tab}: missing left value on the free side. ${evidence}`);
              assert(m.rightLine && m.rightText > 40, `${tab}: missing right value on the free side. ${evidence}`);
              assert(m.leader > 10 && m.shelf > 10, `${tab}: missing middle leader. ${evidence}`);
              assert(m.lifted > 40, `${tab}: missing lifted value. ${evidence}`);
            } else {
              for (const label of m.labels) {
                assert(label.count > 40 && Math.abs(label.offset) < 0.75, `${tab}: value not centered at x=${label.x}. ${evidence}`);
              }
            }
          }
          return evidence;
        });
      }


      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ').slice(0, 400)}`);
    } finally {
      await context.close();
    }
  },
};
