import assert from 'node:assert/strict';

// Synthetic A3 landscape sheet. Use the canvas, never the ghost, as the origin.
export function paperPoint(box, zoom, x, y) {
  const w = Math.floor(box.width);
  const h = Math.floor(box.height);
  // Fit between the 36 px side margins and 54 / 24 px top / bottom margins.
  const k = zoom * Math.min((w - 72) / 420, (h - 78) / 297);
  return [box.x + w / 2 + (x - 210) * k, box.y + (h + 30) / 2 + (148.5 - y) * k];
}

async function readGhost(page) {
  return page.getByTestId('mview-ghost').evaluate((svg) => {
    const ring = svg.querySelector('circle').getBoundingClientRect();
    const frame = svg.querySelector('rect')?.getBoundingClientRect();
    const text = svg.querySelector('text');
    // Measure the baseline anchor, not the font-dependent glyph bounds.
    const anchor = text.getStartPositionOfChar(0).matrixTransform(text.getScreenCTM());
    return {
      ring: [ring.x + ring.width / 2, ring.y + ring.height / 2],
      anchor: [anchor.x, anchor.y],
      label: text.textContent,
      corners: frame && [[frame.left, frame.top], [frame.right, frame.bottom]],
    };
  });
}

// On blank paper the only ink near the middle of each edge is the dashed frame.
// Measure its centre across several dashes to allow for gaps and antialiasing.
export function readFrame(canvas, [a, b]) {
  const box = canvas.getBoundingClientRect();
  if (canvas.width !== Math.floor(box.width) || canvas.height !== Math.floor(box.height)) {
    throw new Error('Frame sampling requires a 1:1 canvas');
  }
  const ctx = canvas.getContext('2d');
  function edge(axis, point) {
    const x = Math.floor((axis === 0 ? point[0] : (a[0] + b[0]) / 2) - box.x);
    const y = Math.floor((axis === 1 ? point[1] : (a[1] + b[1]) / 2) - box.y);
    const strip = axis === 0 ? ctx.getImageData(x - 3, y - 12, 7, 24) : ctx.getImageData(x - 12, y - 3, 24, 7);
    let ink = 0;
    let moment = 0;
    for (let i = 0; i < strip.data.length / 4; i++) {
      const weight = 255 - strip.data[i * 4];
      ink += weight;
      moment += weight * (axis === 0 ? i % strip.width : Math.floor(i / strip.width));
    }
    if (!ink) throw new Error('Missing viewport edge');
    return (axis === 0 ? box.x + x : box.y + y) - 3 + moment / ink + 0.5;
  }
  return [a, b].map((point) => [edge(0, point), edge(1, point)]);
}

export function checkPosition(first, preview, snapped, final, vp, x) {
  assert.deepEqual([vp.x, vp.y, vp.width, vp.height], [x, 111, 84, 110]);
  assert.equal(first.label, `${x}, 221 mm`);
  assert.equal(preview.label, '84 × 110 mm');
  function near(name, actual, expected) {
    assert.ok(Math.abs(actual[0] - expected[0]) <= 1 && Math.abs(actual[1] - expected[1]) <= 1,
      `${name} at ${actual}, expected ${expected} within 1 CSS px per axis`);
  }
  for (const [i, ghost] of [first, preview].entries()) {
    near(`committed corner ${i}`, final[i], snapped[i]);
    for (const point of [snapped[i], final[i]]) {
      near(`frame corner ${i}`, preview.corners[i], point);
      near(`ring ${i}`, ghost.ring, point);
      near(`text anchor ${i}`, ghost.anchor, [point[0] + 10, point[1] - 8]);
    }
  }
}

export default {
  id: 'mview_position',
  title: 'Paper viewport preview and committed frame in screen coordinates',
  commands: ['MVIEW'],
  async run(ctx) {
    await ctx.recordStep('Sheet navigation', 'Long sheet names', 'Keep both pinned controls usable', async () => {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1000, height: 700 } });
      try {
        await ctx.startBlankViaRibbon(page);
        const layouts = [1, 2, 3].map(n => ({
          id: 'floor' + n, name: `Floor ${n} - mechanical services and ventilation - issue for construction`,
          paperEntities: [], viewports: [],
        }));
        const document = { name: 'Floors', entities: [], constraints: [], layouts, settings: { units: 'mm' } };
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Floors.f2d', mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({ format: 'Free2dCad', schemaVersion: 4, document })),
        });
        const tab = page.getByTestId('space-tab-' + layouts[1].name);
        await tab.waitFor();
        const model = page.getByTestId('space-tab-model');
        const add = page.getByTestId('sheet-add');
        await model.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await ctx.waitRaf(page);
        assert(await tab.evaluate(el => el.matches(':focus-visible')));
        for (const button of [model, tab, add]) {
          assert(await button.evaluate(el => {
            const r = el.getBoundingClientRect();
            return [r.left + 1, r.right - 1].every(x => el.contains(document.elementFromPoint(x, r.top + r.height / 2)));
          }), 'A sheet control is covered');
        }
        await page.keyboard.press('Enter');
        await ctx.waitRaf(page);
        assert(await tab.evaluate(el => el.classList.contains('active')));
        await model.click();
        await ctx.waitRaf(page);
        assert(await model.evaluate(el => el.classList.contains('active')));
        await add.click();
        await ctx.waitRaf(page);
        assert.equal((await ctx.getActiveDoc(page)).layouts.length, layouts.length + 1);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        assert.deepEqual(guards.telemetry.consoleErrors, []);
        return 'Focused sheet, Model and Add sheet all respond';
      } finally {
        await context.close();
      }
    });
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      await ctx.recordStep('Sheet scale and navigation', 'Model → + → viewport', 'Paper placement', async () => {
        await ctx.startBlankViaRibbon(page);
        await page.getByTestId('sheet-add').click();
        await ctx.waitRaf(page);
        const box = await page.getByTestId('cad-scene-canvas').boundingBox();
        const [x, y] = paperPoint(box, 1, 210, 145);
        const sheet = async () => {
          const doc = await ctx.getActiveDoc(page);
          return doc.layouts.find(l => l.id === doc.activeSpace);
        };
        await page.mouse.click(x, y);
        const card = page.getByTestId('sheet-view');
        const scale = card.getByTestId('view-scale');
        assert.match(await page.getByTestId('sheet-banner').innerText(), /Double-click to pan/);
        await scale.selectOption({ label: '5:1' });
        await ctx.waitRaf(page);
        assert.equal(await scale.inputValue(), '0.2');
        assert.equal((await sheet()).viewports[0].scale, 0.2);
        await scale.selectOption('50');
        await ctx.waitRaf(page);
        assert.equal(await scale.inputValue(), '50');
        const before = await sheet();
        assert.equal(before.viewports[0].scale, 50);
        await page.mouse.dblclick(x, y);
        await page.locator('.view-outline.inside').waitFor();
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 32, y + 20, { steps: 4 });
        await page.mouse.up();
        await ctx.waitRaf(page);
        const after = await sheet();
        assert.equal(after.id, before.id);
        assert.equal(after.viewports[0].scale, 50);
        assert.notDeepEqual(after.viewports[0].camera, before.viewports[0].camera);
        await page.keyboard.press('Control+z');
        await ctx.waitRaf(page);
        assert.deepEqual((await sheet()).viewports[0].camera, before.viewports[0].camera);
        // Release over the controls: mouseup must still commit exactly once.
        const panel = await card.boundingBox();
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(panel.x + 12, panel.y + 12, { steps: 4 });
        await page.mouse.up();
        await page.keyboard.press('Escape');
        await ctx.waitRaf(page);
        assert.notDeepEqual((await sheet()).viewports[0].camera, before.viewports[0].camera);
        await ctx.submitCli(page, 'MSPACE');
        await page.locator('.view-outline.inside').waitFor();
        await ctx.submitCli(page, 'PSPACE');
        await page.locator('.view-outline.inside').waitFor({ state: 'detached' });
        assert.equal((await sheet()).id, before.id);
        assert.deepEqual(guards.telemetry.pageErrors, []);
        return 'Fixed 1:50, drag, single undo, MSPACE and PSPACE on the same sheet';
      });
    } finally {
      await context.close();
    }
    for (const [width, x, zoomOut] of [
      [1920, 34, false], [1920, 236, false], [1920, 34, true], [1920, 236, true], [2172, 236, false],
    ]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width, height: 1080 } });
      try {
        await ctx.recordStep(`MVIEW ${width} px, x=${x} mm, ${zoomOut ? 'zoom out' : 'fit'}`,
          'Output > + Viewport', 'Paper placement', async () => {
            await ctx.startBlankViaRibbon(page);
            await ctx.clickRibbonTab(page, 'Output');
            await page.locator('.cad-ribbon-strip [data-ribbon-cmd="MVIEW"]').click();
            await ctx.waitRaf(page);
            const canvas = page.getByTestId('cad-scene-canvas');
            const box = await canvas.boundingBox();
            if (zoomOut) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await page.mouse.wheel(0, 200);
              await page.getByText('Reset Fit', { exact: true }).waitFor({ state: 'visible' });
              await ctx.waitRaf(page);
            }
            const zoom = zoomOut ? 1.15 ** -2 : 1;
            const snapped = [paperPoint(box, zoom, x, 221), paperPoint(box, zoom, x + 84, 111)];
            const ghosts = [];
            for (const point of snapped) {
              const [cx, cy] = point.map(Math.round);
              await page.mouse.move(cx, cy);
              await ctx.waitRaf(page);
              ghosts.push(await readGhost(page));
              await page.mouse.click(cx, cy);
              await ctx.waitRaf(page);
            }
            const doc = await ctx.getActiveDoc(page);
            const layout = doc.layouts.find((l) => l.id === doc.activeSpace);
            assert.equal(layout.viewports.length, 1);
            const final = await canvas.evaluate(readFrame, snapped);
            checkPosition(ghosts[0], ghosts[1], snapped, final, layout.viewports[0], x);
            assert.deepEqual(guards.telemetry.pageErrors, []);
            assert.deepEqual(guards.telemetry.consoleErrors, []);
            return 'Both corners, snap rings and text anchors match one 84 × 110 mm viewport';
          });
      } finally {
        await context.close();
      }
    }
  },
};
