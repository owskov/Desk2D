/**
 * Suite 07 · 7.27 — the one-line client ID in the Feedback dialog (L2: layout, language, keyboard, contrast).
 *
 * Opens the dialog the way a user does (⚑ Feedback in the top bar), in English and Danish, at 1280x720 and
 * 900x700. Checks that the client line is one line with fixed fields, fits without horizontal overflow, has a
 * labelled Copy button that works from the keyboard and announces the result, meets WCAG AA contrast and is the
 * same line that "Inspect exact diagnostic metadata" shows. Nothing is sent: /api/feedback is blocked.
 */
import { attachDesk2dPageGuards, waitForDesk2dReady } from '../harness/browser.mjs';

export const CLIENT_LINE_RE =
  /^Desk2D \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? · build (?:[0-9a-f]{12}(?:\+dirty)?|unknown) · channel (?:Store|NSIS|MSI|Portable|Web|DEB|AppImage|macOS|unknown) · profile (?:v1-clean|desktop-agent|v2-ai) · Preview (?:on|off) · groups \d+\/\d+ · (?:SW (?:none|current|unknown)|OLD CODE RUNNING: .+)$/;

const TEXT = {
  en: { label: 'Client ID', copy: 'Copy', aria: 'Copy client ID', copied: 'Copied', hint: /No personal data/ },
  da: { label: 'Klient-id', copy: 'Kopiér', aria: 'Kopiér klient-id', copied: 'Kopieret', hint: /Ingen persondata/ },
};

async function contrastOf(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const parse = (s) => {
      const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(s || '');
      return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
    };
    const layers = [];
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const c = parse(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0) layers.push(c);
    }
    let bg = { r: 13, g: 17, b: 23 };
    for (let i = layers.length - 1; i >= 0; i--) {
      const c = layers[i];
      bg = { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a) };
    }
    const fg = parse(getComputedStyle(el).color);
    const lum = (c) => {
      const ch = [c.r, c.g, c.b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  }, selector);
}

async function assertFits(page, assert, label) {
  const box = await page.evaluate(() => {
    const card = document.querySelector('.modal-card');
    const row = document.querySelector('[data-testid="feedback-client-id"]');
    const btn = document.querySelector('[data-testid="feedback-client-copy"]');
    const c = card.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const scrollers = [...card.querySelectorAll('*')].filter((n) => n.clientWidth > 1 && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible' && n.tagName !== 'PRE');
    return {
      rowInside: r.left >= c.left - 1 && r.right <= c.right + 1,
      btnInside: b.left >= c.left - 1 && b.right <= c.right + 1 && b.width > 20 && b.height >= 20,
      cardInWindow: c.right <= innerWidth + 1,
      hScrollers: scrollers.map((n) => n.className || n.tagName).slice(0, 3),
    };
  });
  assert(box.rowInside && box.btnInside && box.cardInWindow, `${label}: client ID row or Copy button is clipped ${JSON.stringify(box)}`);
  assert(box.hScrollers.length === 0, `${label}: horizontal overflow inside the Feedback dialog ${JSON.stringify(box.hScrollers)}`);
}

export async function checkFeedbackClientIdDialog({ browser, baseUrl, assert }) {
  const notes = [];
  for (const lang of ['en', 'da']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseUrl).origin });
      if (lang === 'da') {
        await context.addInitScript(() => {
          try { localStorage.setItem('desk2d_ui_language_v1', 'da'); } catch { /* ignore */ }
        });
      }
      const page = await context.newPage();
      // EN: the real test server answers /__file-associations with HTML (no launcher). DA: the harness's launcher
      // mock answers with the launcher's JSON, as the Portable ZIP launcher does.
      const launcherMock = lang === 'da';
      const guards = await attachDesk2dPageGuards(page, { mockHostFileAssocEndpoints: launcherMock });
      let sent = 0;
      await page.route('**/api/feedback**', (route) => {
        sent++;
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false}' });
      });
      await page.goto(baseUrl + '/', { waitUntil: 'load' });
      await waitForDesk2dReady(page, { requireTestHooks: true });
      // A first visit: the Service Worker takes control shortly after load. Copy always re-checks, so wait for it.
      await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 15000 });

      await page.getByTestId('ribbon-feedback').click();
      const row = page.getByTestId('feedback-client-id');
      await row.waitFor({ timeout: 4000 });
      await page.locator('[data-testid="feedback-client-id"][data-state="ready"]').waitFor({ timeout: 3000 });
      const t = TEXT[lang];
      const line = (await page.getByTestId('feedback-client-line').innerText()).trim();
      assert(CLIENT_LINE_RE.test(line), `${lang}: unexpected client line "${line}"`);
      assert(!/\n/.test(line), `${lang}: client line must be one line`);
      // A bare loopback server is not the Portable launcher: the channel must not be guessed.
      const channel = launcherMock ? 'channel Portable' : 'channel unknown';
      assert(line.includes(channel), `${lang}: loopback page ${launcherMock ? 'with' : 'without'} a launcher answer must say "${channel}": ${line}`);
      assert((await row.locator('.feedback-client-label').innerText()).trim() === t.label, `${lang}: label should be "${t.label}"`);
      assert(t.hint.test(await row.locator('.feedback-client-hint').innerText()), `${lang}: privacy hint missing`);
      const copyBtn = page.getByTestId('feedback-client-copy');
      assert((await copyBtn.innerText()).trim() === t.copy, `${lang}: Copy button text should be "${t.copy}"`);
      assert((await copyBtn.getAttribute('aria-label')) === t.aria, `${lang}: Copy button needs the accessible name "${t.aria}"`);
      await assertFits(page, assert, `${lang} 1280x720`);
      const ratio = await contrastOf(page, '[data-testid="feedback-client-line"]');
      assert(ratio >= 4.5, `${lang}: client line contrast ${ratio.toFixed(2)} < 4.5`);
      const hintRatio = await contrastOf(page, '.feedback-client-hint');
      assert(hintRatio >= 4.5, `${lang}: client hint contrast ${hintRatio.toFixed(2)} < 4.5`);

      // Keyboard: focus reaches the button with Tab from the diagnostics checkbox, Enter copies and is announced.
      await page.getByTestId('feedback-opt-diagnostics').focus();
      await page.keyboard.press('Tab');
      assert((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'feedback-client-copy',
        `${lang}: Tab from Technical diagnostics should reach the client ID Copy button`);
      await page.evaluate(() => navigator.clipboard.writeText('before'));
      await page.keyboard.press('Enter');
      await page.waitForFunction((txt) => document.querySelector('[data-testid="feedback-client-copy-status"]')?.textContent === txt, t.copied, { timeout: 2000 });
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      const shownAfterCopy = (await page.getByTestId('feedback-client-line').innerText()).trim();
      assert(clip === shownAfterCopy, `${lang}: the dialog must show the line that was copied: "${clip}" vs "${shownAfterCopy}"`);
      assert(clip === line, `${lang}: clipboard should hold exactly the client line, got "${clip}" but the dialog showed "${line}"`);
      assert((await copyBtn.innerText()).includes(t.copied), `${lang}: button should confirm "${t.copied}"`);

      // The line shown is the line in the diagnostics that would be sent.
      await page.locator('.feedback-inspect summary').click();
      const json = JSON.parse(await page.locator('.feedback-inspect pre').innerText());
      assert(json.app?.client?.line === line, `${lang}: Inspect diagnostics must contain the same client line`);
      assert(Array.isArray(json.app.client.enabledGroups) && json.app.client.enabledGroups.includes('core_drafting'),
        `${lang}: diagnostics must list the enabled feature groups`);

      await page.setViewportSize({ width: 900, height: 700 });
      await page.waitForTimeout(100);
      await assertFits(page, assert, `${lang} 900x700`);

      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
      assert(sent === 0, `${lang}: nothing may be sent`);
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `${lang}: console/page errors ${JSON.stringify([...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].slice(0, 3))}`);
      notes.push(`${lang}: ${line}`);
    } finally {
      await context.close();
    }
  }
  return notes.join(' | ');
}
