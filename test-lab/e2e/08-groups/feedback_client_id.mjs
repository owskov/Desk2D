/**
 * Suite 08 · 8.G[feedback_client_id] — one-line client ID in the Feedback dialog (L3, mouse-first).
 *
 * A user who reports a problem opens ⚑ Feedback with the mouse, clicks Copy next to "Client ID", pastes the line
 * into the description, and saves the report as a ZIP. The line must be in the clipboard exactly, appear in the
 * report summary and diagnostics, follow the Preview setting, and stay out of the report when Technical
 * diagnostics is unticked. Nothing is sent: /api/feedback is blocked and must stay at zero requests.
 */
import fs from 'node:fs';
import { CLIENT_LINE_RE } from '../feedback-client-id.mjs';

// The line ends with the Service Worker state, which can change from "none" to "current" between two reads while a
// worker takes control (more often on a busy PC). Both are healthy, so lines are compared without that difference;
// "unknown" and "OLD CODE RUNNING" still count.
const sameLine = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  a.replace(/ · SW (?:none|current)$/, ' · SW ok') === b.replace(/ · SW (?:none|current)$/, ' · SW ok');

/** Read one STORED entry from a Desk2D ZIP (createZipArchive never compresses). */
function readZipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP: no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (name === wanted) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      return buf.slice(start, start + size).toString('utf8');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

async function mouseClick(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Element has no box to click');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

export default {
  id: 'feedback_client_id',
  title: 'Feedback client ID: copy the one-line client ID with the mouse, paste it, and find it in the saved report (Preview on/off)',
  commands: ['FEEDBACK'],
  async run(ctx) {
    const { assert, recordStep } = ctx;
    const lines = {};
    for (const enablePreview of [true, false]) {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview });
      let sent = 0;
      try {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(ctx.baseUrl).origin });
        await page.route('**/api/feedback**', (route) => {
          sent++;
          return route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false}' });
        });
        const tag = enablePreview ? 'Preview on' : 'Preview off';

        await recordStep(`Client ID (${tag})`, 'Top bar > ⚑ Feedback > Client ID > Copy', 'Mouse-first, clipboard + paste', async () => {
          // The line ends with the Service Worker state: let a worker that is still installing take control first,
          // so the line copied here and the one in the saved report describe the same page.
          await page.waitForFunction(() => !('serviceWorker' in navigator) || !!navigator.serviceWorker.controller, null, { timeout: 15000 })
            .catch(() => {});
          await mouseClick(page, page.getByTestId('ribbon-feedback'));
          const row = page.getByTestId('feedback-client-id');
          await row.waitFor({ timeout: 4000 });
          await page.locator('[data-testid="feedback-client-id"][data-state="ready"]').waitFor({ timeout: 3000 });
          let line = (await page.getByTestId('feedback-client-line').innerText()).trim();
          assert(CLIENT_LINE_RE.test(line), `Unexpected client line "${line}"`);
          assert(line.includes(`· ${tag} ·`), `Client line must show "${tag}": ${line}`);
          const [enabled, total] = /groups (\d+)\/(\d+)/.exec(line).slice(1).map(Number);
          assert(enablePreview ? enabled === total : enabled < total, `Enabled feature groups ${enabled}/${total} do not match ${tag}`);
          lines[tag] = line;

          await page.evaluate(() => navigator.clipboard.writeText('before'));
          await mouseClick(page, page.getByTestId('feedback-client-copy'));
          await page.waitForFunction(() => document.querySelector('[data-testid="feedback-client-copy-status"]')?.textContent === 'Copied', null, { timeout: 2000 });
          const clip = await page.evaluate(() => navigator.clipboard.readText());
          // Copy re-checks the Service Worker; the dialog then shows exactly what was copied.
          line = (await page.getByTestId('feedback-client-line').innerText()).trim();
          assert(sameLine(clip, line), `Clipboard should hold exactly the client line shown: "${clip}" vs "${line}"`);
          lines[tag] = line;

          const desc = page.getByTestId('feedback-description');
          await mouseClick(page, desc);
          await page.keyboard.type('Hatch preview flickers. ');
          await page.keyboard.press('Control+V');
          const pasted = await desc.inputValue();
          assert(pasted.startsWith('Hatch preview flickers. ') && sameLine(pasted.slice('Hatch preview flickers. '.length), clip), `Pasting into the description gave "${pasted}"`);
          return line;
        });

        await recordStep(`Client ID in saved report (${tag})`, '⚑ Feedback > Download ZIP only', 'Mouse-first, report content', async () => {
          const line = lines[tag];
          const overlay = page.locator('.modal-card');
          const [download] = await Promise.all([page.waitForEvent('download'), mouseClick(page, overlay.getByTestId('feedback-download-zip'))]);
          const zip = fs.readFileSync(await download.path());
          const summary = readZipEntry(zip, 'summary.md') || '';
          const diag = JSON.parse(readZipEntry(zip, 'diagnostics.json') || '{}');
          const saved = /- \*\*Client:\*\* `([^`]+)`/.exec(summary)?.[1];
          assert(sameLine(saved, line), `summary.md must carry the client line:\n${summary.slice(0, 600)}`);
          assert(sameLine(diag.app?.client?.line, line), 'diagnostics.json must carry the client line');
          assert(diag.app.client.preview === enablePreview, 'diagnostics.json must carry the Preview setting');

          // Unticking Technical diagnostics keeps the line out of the report (only the user's own pasted text remains).
          await page.getByTestId('feedback-description').fill('Hatch preview flickers.');
          await mouseClick(page, page.getByTestId('feedback-opt-diagnostics'));
          assert(!(await page.getByTestId('feedback-opt-diagnostics').isChecked()), 'Technical diagnostics should now be off');
          const [download2] = await Promise.all([page.waitForEvent('download'), mouseClick(page, overlay.getByTestId('feedback-download-zip'))]);
          const zip2 = fs.readFileSync(await download2.path());
          assert(!(readZipEntry(zip2, 'summary.md') || '').includes('**Client:**'), 'Client line must not be in the report without diagnostics');
          assert(readZipEntry(zip2, 'diagnostics.json') === null, 'No diagnostics.json without Technical diagnostics');

          await mouseClick(page, overlay.getByRole('button', { name: 'Cancel', exact: true }));
          await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          return 'summary.md + diagnostics.json carry the line; absent when diagnostics are off';
        });

        assert(sent === 0, 'Nothing may be sent to /api/feedback');
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
      } finally {
        await context.close();
      }
    }
    assert(lines['Preview on'] !== lines['Preview off'], 'Preview on/off must give different client lines');
  },
};
