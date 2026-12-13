import fs from 'node:fs/promises';

// A synthetic reference, independent of the CAD renderer. Compare the colored strokes only,
// excluding the grid, cursor, selection overlay and antialiasing fringes.
const fixture = ['0', 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, '0', 62, 6, 10, 0, 20, 0, 11, 120, 21, 60,
  0, 'CIRCLE', 8, '0', 62, 6, 10, 60, 20, 30, 40, 22,
  0, 'ENDSEC', 0, 'EOF', ''].join('\n');

async function mask(page) {
  return page.getByTestId('cad-scene-canvas').evaluate(async canvas => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { width, height } = canvas;
    // Keep repeated pixel reads off the live GPU canvas. Browsers can switch its rasterizer after readback.
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    const ctx = copy.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const points = [];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > pixels[i + 1] + 70 && pixels[i + 2] > pixels[i + 1] + 70) points.push(i / 4);
    }
    return { width, height, points };
  });
}

export default {
  id: 'visual_roundtrip',
  title: 'Visible line and circle survive DXF and R2000 exchange',
  commands: ['DXFOUT', 'DWGOUT'],
  async run(ctx) {
    const { assert, submitCli, recordStep } = ctx;
    const { page, context } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 } });
    try {
      await recordStep('Drawing pixels', 'Open, export and reopen', 'Match the reference strokes', async () => {
        const open = async (name, buffer) => {
          await page.setInputFiles('[data-testid="file-open-input"]', { name, buffer, mimeType: 'application/octet-stream' });
          await page.locator('.doc-tab.active[title^="' + name + '"]').waitFor();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 2);
          await submitCli(page, 'ZE');
          return mask(page);
        };
        const before = await open('Reference.dxf', Buffer.from(fixture));
        assert(before.points.length > 300, 'Empty or missing magenta geometry');
        const reference = new Set(before.points);
        const metrics = [];
        for (const ext of ['dxf', 'dwg']) {
          const [download] = await Promise.all([page.waitForEvent('download'), submitCli(page, ext.toUpperCase() + 'OUT')]);
          const after = await open('Result.' + ext, await fs.readFile(await download.path()));
          assert(before.width === after.width && before.height === after.height, 'Canvas resized during exchange');
          const common = after.points.filter(pixel => reference.has(pixel)).length;
          const overlap = common / (reference.size + after.points.length - common);
          assert(overlap > 0.97, ext + ' stroke overlap ' + overlap);
          metrics.push(ext + ' ' + (overlap * 100).toFixed(2) + '%');
        }
        return reference.size + ' colored pixels, overlap ' + metrics.join(', ');
      });
    } finally {
      await context.close();
    }
  },
};
