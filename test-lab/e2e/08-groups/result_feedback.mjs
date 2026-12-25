/**
 * Suite 08 · 8.G[result_feedback] — voluntary 👍/👎 after a PDF export (idea bank F-020).
 *
 * Mouse-first real-user path: draw → Output > Plot / PDF → Download Vector PDF (3×) → the discreet question
 * appears only after the dialog has closed, never takes focus and never on the 1st/2nd export → 👎 →
 * optional text → technical details (off by default, shown before sending) → Send → thanks.
 * A second fresh profile: Escape closes it and returns focus, then "Don't ask again" is remembered.
 * Every /api/feedback request is intercepted: the payload is checked and must carry no cookie, no
 * diagnostics, no file name and no attachment. All fixtures are synthetic.
 */

async function drawLine(ctx, page) {
  await ctx.startBlankViaRibbon(page);
  await ctx.submitCli(page, 'LINE');
  await ctx.submitCli(page, '0,0');
  await ctx.submitCli(page, '120,80');
  await page.keyboard.press('Escape');
}

async function exportPdfViaPlot(ctx, page) {
  await page.locator('[data-testid="ribbon-pdf"]').click();
  const card = page.locator('.modal-card').first();
  await card.waitFor({ timeout: 4000 });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    card.getByRole('button', { name: /Download (Vector|Tiled) PDF/ }).click(),
  ]);
  await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 4000 });
  return download.suggestedFilename();
}

const prompt = (page) => page.getByTestId('result-feedback-prompt');

async function promptAppears(page, timeout = 6000) {
  return prompt(page).waitFor({ state: 'visible', timeout }).then(() => true, () => false);
}

async function promptStaysAway(ctx, page, ms = 3200) {
  await page.waitForTimeout(ms);
  return (await prompt(page).count()) === 0;
}

export default {
  id: 'result_feedback',
  title: 'Voluntary 👍/👎 after PDF export: rare, non-blocking, rating without text, opt-in technical details, Esc, Don’t ask again',
  commands: ['PLOT'],
  async run(ctx) {
    const { assert, recordStep } = ctx;

    // ---------------------------------------------------------------- Profile A: answer and send
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 720 }, enablePreview: false });
      const sent = [];
      await page.route('**/api/feedback**', async (route) => {
        const req = route.request();
        sent.push({ headers: await req.allHeaders(), body: req.postDataBuffer()?.toString('utf8') ?? '' });
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"id":"D2D-TEST","delivered":["r2"]}' });
      });
      try {
        // A consent cookie exists on the origin: the answer must still be sent without any cookie.
        await page.evaluate(() => { document.cookie = 'd2d_consent=analytics; path=/'; });
        await drawLine(ctx, page);

        await recordStep('Result feedback', 'Output > Plot / PDF > Download Vector PDF (1st, 2nd)', 'Rare: no question on early exports', async () => {
          const name = await exportPdfViaPlot(ctx, page);
          assert(/\.pdf$/i.test(name), `Expected a PDF download, got ${name}`);
          assert(await promptStaysAway(ctx, page), 'Question must not appear after the 1st PDF export');
          await exportPdfViaPlot(ctx, page);
          assert(await promptStaysAway(ctx, page), 'Question must not appear after the 2nd PDF export');
          return 'Two PDF exports completed without any question';
        });

        await recordStep('Result feedback', 'Download Vector PDF (3rd)', 'Discreet, non-blocking, after the dialog', async () => {
          const focusBefore = await page.evaluate(() => document.activeElement?.tagName || '');
          await exportPdfViaPlot(ctx, page);
          assert(await promptAppears(page), 'Question should appear after the 3rd PDF export');
          const info = await page.evaluate(() => {
            const el = document.querySelector('[data-testid="result-feedback-prompt"]');
            const r = el.getBoundingClientRect();
            return {
              role: el.getAttribute('role'),
              modal: el.getAttribute('aria-modal'),
              focusInside: el.contains(document.activeElement),
              fits: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
              heading: el.querySelector('h2')?.textContent,
              openDialogs: document.querySelectorAll('dialog[open], [aria-modal="true"]').length,
            };
          });
          assert(info.role === 'region' && info.modal === null, `Question must be a non-modal region: ${JSON.stringify(info)}`);
          assert(!info.focusInside, 'Question must not take focus');
          assert(info.fits, 'Question must fit the 1280×720 window');
          assert(info.heading === 'Did you get the result you wanted?', `Heading: ${info.heading}`);
          assert(info.openDialogs === 0, 'Question appeared while a dialog was open');
          // The canvas stays usable: a CAD command still runs with the question visible.
          await ctx.submitCli(page, 'LINE');
          await ctx.submitCli(page, '10,10');
          await ctx.submitCli(page, '40,10');
          await page.keyboard.press('Escape');
          assert((await prompt(page).count()) === 1, 'Escape on the canvas must not close the question');
          return `Question shown after the dialog closed; focus stayed on ${focusBefore || 'page'}; canvas still usable`;
        });

        await recordStep('Result feedback', '👎 > What got in the way? > Technical details > Send', 'Opt-in details shown before sending', async () => {
          const p = prompt(page);
          assert((await p.getByTestId('result-feedback-send').count()) === 0, 'Send appears only after a rating');
          await p.getByTestId('result-feedback-down').click();
          assert((await p.getByTestId('result-feedback-down').getAttribute('aria-pressed')) === 'true', '👎 should be pressed');
          assert((await p.getByTestId('result-feedback-email-reminder').count()) === 0, 'No email reminder before a comment is written');
          await p.getByLabel('What got in the way? (optional)').fill('The title block was cut off on A4.');
          // Addendum 1: a visible, non-blocking reminder that the email is optional and only used to reply.
          const reminder = p.getByTestId('result-feedback-email-reminder');
          await reminder.waitFor({ timeout: 2000 });
          assert(/Add your email if you would like a reply\. We use it only to answer this feedback\./.test(await reminder.innerText()), 'Reminder text');
          const described = await p.getByTestId('result-feedback-email').getAttribute('aria-describedby');
          assert(described && described === (await reminder.getAttribute('id')), 'Email field must be described by the reminder');
          const tech = p.getByTestId('result-feedback-tech');
          assert(!(await tech.isChecked()), 'Technical details must be off by default');
          assert((await p.getByTestId('result-feedback-tech-preview').count()) === 0, 'No details preview before opting in');
          await tech.check();
          await p.getByTestId('result-feedback-tech-preview').waitFor({ timeout: 2000 });
          await p.getByTestId('result-feedback-workarea').selectOption('metal');
          const preview = await p.getByTestId('result-feedback-tech-preview').innerText();
          assert(/Version/.test(preview) && /Platform/.test(preview) && /Metal and machinery/.test(preview), `Preview: ${preview}`);
          await p.getByTestId('result-feedback-send').click();
          await p.getByTestId('result-feedback-thanks').waitFor({ timeout: 4000 });
          const thanks = await p.locator('h2').innerText();
          assert((await page.getByTestId('feedback-email-question').count()) === 0, 'The result card must not ask "Add your email?"');
          assert(/Thank you/.test(thanks) && !/Did you get/.test(thanks), `Thanks card should replace the question heading: ${thanks}`);
          assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'result-feedback-close'),
            'After Send, focus must stay in the card (close button), not fall to the page');
          assert(sent.length === 1, `Expected exactly one request, got ${sent.length}`);
          const { headers, body } = sent[0];
          assert(!headers.cookie, `Request must carry no cookie, got: ${headers.cookie}`);
          for (const [field, re] of [['kind', /feature/], ['category', /export-pdf/], ['source', /in-app/]]) {
            assert(new RegExp(`name="${field}"\\r\\n\\r\\n${re.source}`).test(body), `Field ${field} missing or wrong`);
          }
          assert(/What got in the way\? The title block was cut off on A4\./.test(body), 'Comment missing from report');
          assert(/Work area: Metal and machinery/.test(body), 'Chosen work area missing');
          assert(!/name="diagnostics"|name="bundle"|name="file"|name="contactEmail"/.test(body), 'Report must contain no diagnostics, attachments or contact');
          assert(!/\.pdf|\.dxf|\.dwg|\.f2d|Untitled|D2D-[A-Z0-9]{6}/i.test(body.replace(/D2D-TEST/g, '')), 'Report must contain no file name or id');
          await prompt(page).waitFor({ state: 'detached', timeout: 6000 });
          const focusAfter = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') || document.activeElement?.tagName);
          assert(focusAfter === 'cli-input', `Focus should return to the command line after the thanks card closed, got ${focusAfter}`);
          return 'Rating + comment + reviewed details sent once without email (reminder ignored), without cookie, diagnostics or file names; thanks shown, then closed';
        });

        await recordStep('Result feedback', 'More PDF exports after answering', 'Rare: no repeat', async () => {
          for (let i = 0; i < 3; i++) await exportPdfViaPlot(ctx, page);
          assert(await promptStaysAway(ctx, page), 'Question must not repeat right after an answer');
          return 'No repeat after 3 more exports';
        });
        await recordStep('Feedback dialog', 'Ribbon Feedback > description > Send without email > "Add your email?" > Esc, Add email, Send without email', 'Asked before sending anonymously; nothing lost', async () => {
          const before = sent.length;
          const question = page.getByTestId('feedback-email-question');
          const desc = page.getByTestId('feedback-description');
          const send = () => page.getByRole('button', { name: /^Send (Bug Report|Feature Request)$/ }).click();
          const closeSuccess = async () => {
            await page.getByTestId('feedback-success').waitFor({ timeout: 5000 });
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
          };
          await page.getByTestId('ribbon-feedback').click();
          await desc.waitFor({ timeout: 3000 });
          const reminder = page.getByTestId('feedback-email-reminder');
          assert(/Add your email if you would like a reply/.test(await reminder.innerText()), 'Feedback dialog shows the email reminder while the field is empty');
          await desc.fill('Synthetic report: the plot preview flickers.');
          // 1. Send with an empty email asks first; Esc goes back to the form with the text intact, nothing sent.
          await send();
          await question.waitFor({ timeout: 2000 });
          assert(/^Add your email\?$/.test(await question.locator('h4').innerText()), 'Question title');
          assert(/so we can contact you/.test(await question.locator('p').innerText()), 'Question explains why');
          await page.keyboard.press('Escape');
          await question.waitFor({ state: 'detached', timeout: 2000 });
          assert((await desc.inputValue()) === 'Synthetic report: the plot preview flickers.', 'Esc on the question lost the text');
          assert(sent.length === before, 'Esc on the question must send nothing');
          // 2. "Add email" (mouse) puts the cursor in the email field; typing there and Send goes straight through.
          await send();
          await question.waitFor({ timeout: 2000 });
          // A user types straight away: no wait between the click and the first key (User Test R4 lost typed emails).
          await page.getByRole('button', { name: 'Add email', exact: true }).click();
          await page.keyboard.type('reply@example.com');
          await question.waitFor({ state: 'detached', timeout: 2000 });
          const typed = await page.locator('.modal-card input[inputmode="email"]').inputValue();
          assert(typed === 'reply@example.com', `"Add email" must put the cursor in the email field at once; the field got "${typed}"`);
          assert((await reminder.count()) === 0, 'Reminder disappears once an email is typed');
          await send();
          assert((await question.count()) === 0, 'No question when an email is filled in');
          await closeSuccess();
          // 3. "Send without email" (mouse) sends anonymously as before.
          await page.getByTestId('ribbon-feedback').click();
          await desc.waitFor({ timeout: 3000 });
          await desc.fill('Synthetic report: anonymous on purpose.');
          await send();
          await question.waitFor({ timeout: 2000 });
          await page.getByRole('button', { name: 'Send without email', exact: true }).click();
          await closeSuccess();
          assert(sent.length === before + 2, `Expected two dialog reports, got ${sent.length - before}`);
          assert(/name="contactEmail"\r\n\r\nreply@example\.com/.test(sent[before].body), 'Report with email must carry it');
          assert(!/name="contactEmail"/.test(sent[before + 1].body) && /anonymous on purpose/.test(sent[before + 1].body), 'Report sent without email must not carry contactEmail');
          return 'Feedback dialog: empty email asks first; Esc keeps the text; Add email focuses the field and sends with it; Send without email sends anonymously';
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors (profile A)');
      } finally {
        await context.close();
      }
    }

    // ---------------------------------------------------------------- Profile B: Esc, rating-only, Don't ask again
    {
      const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1920, height: 1080 }, enablePreview: false });
      const sent = [];
      await page.route('**/api/feedback**', (route) => {
        sent.push(route.request().postDataBuffer()?.toString('utf8') ?? '');
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"id":"D2D-TEST"}' });
      });
      try {
        await drawLine(ctx, page);
        await recordStep('Result feedback', 'Tab into the question > Escape', 'Esc closes, focus returns', async () => {
          for (let i = 0; i < 3; i++) await exportPdfViaPlot(ctx, page);
          assert(await promptAppears(page), 'Question should appear after the 3rd export (profile B)');
          const cli = page.locator('[data-testid="cli-input"], .cli-input input, input.cli-input').first();
          await cli.focus();
          await prompt(page).getByTestId('result-feedback-up').focus();
          await page.keyboard.press('Escape');
          await prompt(page).waitFor({ state: 'detached', timeout: 2000 });
          const back = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          assert(back === 'cli-input', `Focus should return to where it came from (command line) after Escape, got ${back}`);
          assert(sent.length === 0, 'Escape must send nothing');
          return 'Escape closed the question without sending; focus went back';
        });

        await recordStep('Result feedback', '👍 > Send (no text, no details)', 'Rating alone is enough', async () => {
          // Simulate that the 30-day pause is over; the counter keeps its real value.
          await page.evaluate(() => {
            const k = 'desk2d_result_feedback_v1';
            const s = JSON.parse(localStorage.getItem(k) || '{}');
            localStorage.setItem(k, JSON.stringify({ ...s, exports: 2, nextAt: 0 }));
          });
          await exportPdfViaPlot(ctx, page);
          assert(await promptAppears(page), 'Question should come back after the pause');
          await prompt(page).getByTestId('result-feedback-up').click();
          await prompt(page).getByTestId('result-feedback-send').click();
          await prompt(page).getByTestId('result-feedback-thanks').waitFor({ timeout: 4000 });
          assert(sent.length === 1 && /\(no comment\)/.test(sent[0]) && /Technical details: not included/.test(sent[0]), 'Rating-only report');
          await prompt(page).getByTestId('result-feedback-close').click();
          await prompt(page).waitFor({ state: 'detached', timeout: 2000 });
          return 'A bare 👍 was sent without text and without technical details';
        });

        await recordStep('Result feedback', '👍 > comment > email (typo, then fixed) > Send', 'Voluntary email only with this answer', async () => {
          await page.evaluate(() => {
            const k = 'desk2d_result_feedback_v1';
            const s = JSON.parse(localStorage.getItem(k) || '{}');
            localStorage.setItem(k, JSON.stringify({ ...s, exports: 2, nextAt: 0 }));
          });
          await exportPdfViaPlot(ctx, page);
          assert(await promptAppears(page), 'Question should come back after the pause (email step)');
          const p = prompt(page);
          await p.getByTestId('result-feedback-up').click();
          await p.getByTestId('result-feedback-comment').fill('Fast and the scale was right.');
          await p.getByTestId('result-feedback-email-reminder').waitFor({ timeout: 2000 });
          await p.getByTestId('result-feedback-email').fill('reply@example');
          await p.getByTestId('result-feedback-send').click();
          await p.getByTestId('result-feedback-email-invalid').waitFor({ timeout: 2000 });
          assert(sent.length === 1, 'A mistyped email must not be sent');
          assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'result-feedback-email'), 'Focus goes to the email field to fix it');
          await p.getByTestId('result-feedback-email').fill('reply@example.com');
          assert((await p.getByTestId('result-feedback-email-reminder').count()) === 0, 'Reminder hides once an email is typed');
          await p.getByTestId('result-feedback-send').click();
          await p.getByTestId('result-feedback-thanks').waitFor({ timeout: 4000 });
          assert(sent.length === 2 && /name="contactEmail"\r\n\r\nreply@example\.com/.test(sent[1]), 'Email sent with this answer');
          const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
          assert(!stored.includes('reply@example'), 'Email must not be stored locally');
          await p.getByTestId('result-feedback-close').click();
          await prompt(page).waitFor({ state: 'detached', timeout: 2000 });
          return 'Typo caught before sending; the fixed email went only with this answer and was not stored';
        });

        await recordStep('Result feedback', "Don't ask again", 'Remembered locally', async () => {
          await page.evaluate(() => {
            const k = 'desk2d_result_feedback_v1';
            const s = JSON.parse(localStorage.getItem(k) || '{}');
            localStorage.setItem(k, JSON.stringify({ ...s, exports: 2, nextAt: 0 }));
          });
          await exportPdfViaPlot(ctx, page);
          assert(await promptAppears(page), 'Question should appear before choosing Don’t ask again');
          await prompt(page).getByTestId('result-feedback-never').focus();
          await page.keyboard.press('Enter');
          const done = await prompt(page).getByTestId('result-feedback-never-done').innerText();
          assert(/won.t be asked again/.test(done), `Don't ask again needs a visible confirmation: ${done}`);
          const focusNow = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
          assert(focusNow === 'cli-input', `Focus should go back at once after Don't ask again, got ${focusNow}`);
          await prompt(page).waitFor({ state: 'detached', timeout: 5000 });
          // A new app window in the same browser profile (the open drawing is unsaved, so no reload).
          const again = await context.newPage();
          await again.route('**/api/feedback**', (route) => {
            sent.push(route.request().postDataBuffer()?.toString('utf8') ?? '');
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
          });
          await again.goto(ctx.baseUrl + '/', { waitUntil: 'load' });
          await again.waitForFunction(() => !!window.__DESK2D_TEST__?.getStateSummary, null, { timeout: 20000 });
          await again.evaluate(() => {
            const k = 'desk2d_result_feedback_v1';
            const s = JSON.parse(localStorage.getItem(k) || '{}');
            localStorage.setItem(k, JSON.stringify({ ...s, exports: 5, nextAt: 0 }));
          });
          await drawLine(ctx, again);
          for (let i = 0; i < 2; i++) await exportPdfViaPlot(ctx, again);
          assert(await promptStaysAway(ctx, again), 'Don’t ask again must survive a new app window');
          assert(sent.length === 2, 'Don’t ask again must send nothing');
          return 'After Don’t ask again, a new app window shows no question even with the pause over';
        });
        assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors (profile B)');
      } finally {
        await context.close();
      }
    }
  },
};
