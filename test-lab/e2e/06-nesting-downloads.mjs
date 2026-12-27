// Check the default downloads described on /nesting/ in the built browser app.
// npm run test:lab:build -- --profiles v1 && node test-lab/e2e/06-nesting-downloads.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchEdgeBrowser, waitForDesk2dReady } from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';
import { readStoredZip } from './08-groups/dxf_laser_cleanup.mjs';

// Synthetic 300 x 200 rectangle. Only one copy fits on a 350 x 250 sheet.
const drawing = [
  0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 8, 0, 90, 4, 70, 1,
  10, 0, 20, 0, 10, 300, 20, 0, 10, 300, 20, 200, 10, 0, 20, 200,
  0, 'ENDSEC', 0, 'EOF', '',
].join('\r\n');

async function checkJob(browser, origin, sheets) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  try {
    context.on('page', tab => tab.on('framenavigated', frame => {
      const url = frame.url();
      if (!url || /^(about:blank|edge:|chrome-error:)/.test(url)) return;
      if (new URL(url).origin !== origin) {
        console.error('Unexpected external navigation');
        void context.close();
      }
    }));
    const page = await context.newPage();
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.addInitScript(() => {
      delete window.showOpenFilePicker;
      delete window.showSaveFilePicker;
    });
    await page.goto(origin + '/?notrack=1');
    await waitForDesk2dReady(page);
    if (await page.locator('#quick-setup').isVisible()) await page.locator('#quick-setup .btn-primary').click();
    await page.getByTestId('file-open-input').setInputFiles({
      name: 'plate.dxf', mimeType: 'application/dxf', buffer: Buffer.from(drawing),
    });
    await page.locator('.doc-tab.active').filter({ hasText: 'plate' }).waitFor();
    await page.locator('[data-ribbon-tab="output"]').click();
    await page.locator('.cad-ribbon-strip [data-ribbon-cmd="NEST"]').first().click();
    await page.getByRole('heading', { name: '2D True-Shape Nesting Studio' }).waitFor();
    for (const [id, value] of [['nest-sheet-w', 350], ['nest-sheet-h', 250], ['nest-part-qty', sheets]]) {
      const input = page.getByTestId(id);
      await input.fill(String(value));
      await input.press('Tab');
    }
    const label = sheets === 1 ? 'Export Sheet DXF' : 'Export DXF (3 sheets)';
    const button = page.getByRole('button', { name: label, exact: true });
    await button.waitFor();
    const scope = page.getByTestId('nest-export-scope');
    if (sheets === 1) assert.equal(await scope.count(), 0);
    else assert.equal(await scope.inputValue(), 'each');
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const name = download.suggestedFilename();
    const bytes = await readFile(await download.path());
    const files = sheets === 1 ? new Map([[name, bytes]]) : readStoredZip(bytes);
    if (sheets > 1) assert.equal(name, 'plate_nested_sheets.zip');
    assert.deepEqual([...files.keys()].sort(), Array.from({ length: sheets }, (_, i) => 'plate_nested_sheet_' + (i + 1) + '.dxf'));
    for (const data of files.values()) {
      const dxf = data.toString('utf8');
      assert.match(dxf, /\bENTITIES\b/);
      assert.match(dxf, /\bLWPOLYLINE\b/);
      assert.match(dxf, /\bEOF\s*$/);
    }
    console.log(label, name, [...files.keys()]);
  } finally {
    await context.close();
  }
}

const distDir = fileURLToPath(new URL('../.builds/dist-v1/', import.meta.url));
const server = await startStaticAppServer({ distDir, port: 0 });
try {
  const sw = await (await fetch(server.origin + '/sw.js')).text();
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).slice(0, 12);
  assert.equal(sw.match(/const BUILD_ID = '([^']+)'/)?.[1], commit);
  const browser = await launchEdgeBrowser({ extraArgs: [
    '--no-first-run', '--disable-sync', '--disable-features=msEdgeSignIn',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
  ] });
  try {
    await checkJob(browser, server.origin, 1);
    await checkJob(browser, server.origin, 3);
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
