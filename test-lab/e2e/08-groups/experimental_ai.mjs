// The standard browser edition deliberately has no AI. Exercise the dedicated
// API build here. Native client, sharing and drawing flows run in suites 11/12.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticAppServer } from '../../harness/staticServer.mjs';
import { attachDesk2dPageGuards, waitForDesk2dReady } from '../../harness/browser.mjs';
import { verifyBuildManifestArtifacts } from '../../scripts/build-profiles.mjs';

/**
 * AISCRIPT (L3): a user describes a script, a FAKE local provider (Playwright route on the app's own
 * loopback origin) answers, and the user runs, edits, fixes or discards the suggestion with the mouse.
 * No real AI and no outside network. Uses the AI test build so the drawing can be checked exactly.
 */
async function runAiScriptWorkflow(ctx) {
  const { assert, browser, recordStep } = ctx;
  verifyBuildManifestArtifacts(['v2-test']);
  const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.builds/dist-v2-test');
  const server = await startStaticAppServer({ distDir });
  const summary = (page) => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      const context = await browser.newContext({ viewport, locale: 'en-US' });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        const guards = await attachDesk2dPageGuards(page);
        const id = (name) => page.getByTestId(name);
        const requests = [];
        let answer = null;
        let hold = false;
        await page.route(new URL('/v1/models', server.baseUrl).href, (route) => route.fulfill({ json: { data: [{ id: 'workshop-coder' }] } }));
        await page.route(new URL('/v1/chat/completions', server.baseUrl).href, async (route) => {
          const body = route.request().postDataJSON();
          requests.push(body);
          if (hold) return; // never answers: only Esc can end the wait
          return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: answer(body) } }] } });
        });
        await page.goto(server.baseUrl);
        await waitForDesk2dReady(page, { requireTestHooks: true });

        await recordStep(`AI Script setup ${viewport.width}`, 'Ribbon > Tools > AI Script', 'Verb-First (0 selection), no provider yet', async () => {
          assert(!await page.locator('[data-ribbon-cmd="AISCRIPT"]').count(), 'AI Script must start hidden (Preview off)');
          await id('ribbon-settings').click();
          await id('settings-preview-features-toggle').check();
          await page.getByRole('button', { name: 'Save Settings' }).click();
          await id('ribbon-new').click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCount === 0);
          await page.locator('.ribbon-tab-btn', { hasText: /^Tools$/ }).first().click();
          await page.locator('[data-ribbon-cmd="AISCRIPT"]').click();
          await id('script-console').waitFor();
          await id('script-ai-setup').waitFor();
          const checkLayout = async () => {
            for (const control of ['script-lang-lisp', 'script-ai-request', 'script-ai-test', 'script-editor', 'script-run']) {
              assert(await id(control).evaluate(el => {
                const panel = el.closest('.script-dock-body').getBoundingClientRect();
                const r = el.getBoundingClientRect();
                return r.top >= panel.top - 1 && r.bottom <= panel.bottom + 1 &&
                  el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
              }), 'Control outside the visible script panel: ' + control);
            }
          };
          await checkLayout();
          const guide = await id('script-ai-setup').innerText();
          assert(/Install Ollama/.test(guide) && /Test connection/.test(guide), 'No setup guidance without a provider');
          assert(await id('script-ai-request').isVisible(), 'Description hidden before setup');
          assert(guide.includes('ollama pull ' + await id('script-ai-model').inputValue()), 'Guide and default model disagree');
          await id('script-ai-request').fill('Draw three holes');
          await page.locator('.cad-tool-btn[data-ribbon-cmd="APPLOAD"]').click();
          await id('script-ai-open').waitFor();
          for (const control of ['script-editor', 'script-run']) {
            assert(await id(control).evaluate(el => {
              const panel = el.closest('[data-testid="script-console"]').getBoundingClientRect();
              const r = el.getBoundingClientRect();
              return r.top >= panel.top && r.bottom <= panel.bottom + 1;
            }), 'Manual LISP control hidden after AI setup: ' + control);
          }
          await page.locator('[data-ribbon-cmd="AISCRIPT"]').click();
          await id('script-ai-request').waitFor();
          assert(await id('script-ai-request').inputValue() === 'Draw three holes', 'Switching to LISP erased the draft');
          assert(!await id('script-ai-generate').count(), 'Write script shown before a provider is set up');
          assert(await id('script-ai-save').isEnabled() && await id('script-ai-test').isEnabled(), 'Setup buttons must be usable');
          // A cloud address is refused with an explanation (phase 1: this PC only).
          await id('script-ai-url').fill('https://api.example.com/v1');
          await id('script-ai-save').click();
          await id('script-ai-probe').filter({ hasText: /only uses an AI app on this PC/ }).waitFor();
          assert(await id('script-ai-probe').evaluate(el => {
            const panel = el.closest('[data-testid="script-console"]').getBoundingClientRect();
            const r = el.getBoundingClientRect();
            return r.top >= panel.top && r.bottom <= panel.bottom + 1;
          }), 'Connection feedback outside the visible panel');
          await checkLayout();
          await id('script-ai-preset').selectOption('custom');
          await id('script-ai-url').fill(server.baseUrl + '/v1');
          await id('script-ai-model').fill('workshop-coder');
          await id('script-ai-test').click();
          await id('script-ai-probe').filter({ hasText: /"workshop-coder" is installed/ }).waitFor();
          await id('script-ai-save').click();
          await id('script-ai-request').waitFor();
          assert(await id('script-ai-request').inputValue() === 'Draw three holes', 'Setup erased the draft');
          assert(await focusLands(page, 'script-ai-request'), 'Description not focused after Save');
          assert(requests.length === 0, 'Setup must not ask the AI anything');
          return 'Guidance with working buttons, cloud address refused, local provider tested and saved';
        });

        await recordStep(`AI Script .scr ${viewport.width}`, 'Script Console > Write script > Run', 'Describe → suggestion → Run → one Ctrl+Z', async () => {
          await id('script-lang-scr').click();
          answer = () => 'Draws three holes in a row.\n```scr\nCIRCLE 35,60 6\nCIRCLE 85,60 6\nCIRCLE 135,60 6\nQSAVE\n```';
          const before = await summary(page);
          await id('script-ai-request').fill('Draw 3 holes Ø12 in a row, 50 mm apart');
          await id('script-ai-generate').click();
          await id('script-ai-proposal').waitFor();
          const req = requests.at(-1);
          assert(!req.tools && req.messages[1].content.includes('Draw 3 holes Ø12'), 'Request must carry the description and no tools');
          assert(/DRAWING CONTEXT \(untrusted data/.test(req.messages[1].content), 'Drawing data not marked as untrusted');
          assert((await id('script-editor').inputValue()).startsWith('CIRCLE 35,60 6'), 'Suggestion not in the editor');
          assert(/three holes/.test(await id('script-ai-explanation').innerText()), 'Explanation missing');
          assert(/QSAVE works with files: it is skipped/.test(await id('script-ai-risks').innerText()), 'File command not pointed out');
          let now = await summary(page);
          assert(now.entityCount === before.entityCount && now.undoDepth === before.undoDepth, 'Suggestion ran or changed the drawing by itself');
          const dock = await id('script-console').boundingBox();
          const box = await id('script-ai-proposal').boundingBox();
          assert(box.x >= dock.x - 1 && box.x + box.width <= dock.x + dock.width + 1, 'Suggestion box outside the console');
          await id('script-ai-run').click();
          await id('script-output').filter({ hasText: /Script finished: 4 commands, 3 new objects/ }).waitFor();
          await id('script-output').filter({ hasText: /Skipped for an AI script: SAVE/ }).waitFor();
          assert(!await id('script-ai-proposal').count(), 'Suggestion still pending after Run');
          now = await summary(page);
          assert(now.entityCountsByType.circle === 3 && now.undoDepth === before.undoDepth + 1, `Expected 3 circles in one undo step: ${JSON.stringify(now)}`);
          assert(now.openModal === null, 'A dialog covers the result');
          await id('ribbon-undo').click();
          now = await summary(page);
          assert(!now.entityCountsByType.circle && now.entityCount === before.entityCount, 'One Undo did not remove the whole AI run');
          return '3 circles drawn only after Run, QSAVE skipped, one Undo removes the run';
        });

        await recordStep(`AI Script fix + discard ${viewport.width}`, 'LISP tab > Run > Send error to AI > Discard', 'Error back to AI with one click', async () => {
          await id('script-lang-lisp').click();
          const original = await id('script-editor').inputValue();
          const start = (await summary(page)).entityCount;
          answer = () => 'Draws a circle.\n```lisp\n(command "CIRCLE" (list 0 0) (radius-of-hole))\n```';
          await id('script-ai-request').fill('Draw a circle with radius 10 at 0,0');
          await id('script-ai-generate').click();
          await id('script-ai-proposal').waitFor();
          await id('script-ai-run').click();
          await id('script-ai-fixbox').waitFor();
          assert((await summary(page)).entityCount === start, 'Failed LISP changed the drawing');
          const shownError = (await id('script-output').locator('.script-out-error').first().innerText()).trim();
          answer = () => 'Fixed: uses the radius directly.\n```lisp\n(command "CIRCLE" (list 0 0) 10)\n(princ "Circle drawn.")\n```';
          await id('script-ai-fix').click();
          await id('script-ai-proposal').filter({ hasText: /Corrected AI suggestion/ }).waitFor();
          const fixReq = requests.at(-1).messages;
          assert(fixReq.at(-2).role === 'assistant' && /radius-of-hole/.test(fixReq.at(-2).content), 'Failed code not sent back');
          assert(/untrusted data, JSON/.test(fixReq.at(-1).content) && fixReq.at(-1).content.includes(JSON.stringify(shownError).slice(1, 30)),
            `Shown error not sent back as data: ${shownError} / ${fixReq.at(-1).content}`);
          assert((await id('script-editor').inputValue()).includes('(list 0 0) 10)'), 'Corrected code not in the editor');
          await id('script-ai-edit').click();
          assert(await focusLands(page, 'script-editor'), 'Edit did not put the cursor in the editor');
          await page.keyboard.type('; checked\n');
          assert((await id('script-editor').inputValue()).startsWith('; checked'), 'Typing after Edit did not change the code');
          // Edit keeps Run / Discard; Discard goes back to the code from before AI, also after a fix round.
          await id('script-ai-discard').click();
          assert(await id('script-editor').inputValue() === original, 'Discard did not restore the earlier code');
          assert((await summary(page)).entityCount === start, 'Discard changed the drawing');
          return 'Error sent back with one click, corrected suggestion shown, Discard restored the earlier code';
        });

        await recordStep(`AI Script Esc + outage ${viewport.width}`, 'Write script > Esc', 'Esc stops a slow AI; actionable outage message', async () => {
          hold = true;
          await id('script-ai-request').fill('Draw a slot 40 x 10');
          await id('script-ai-generate').click();
          await id('script-ai-status').waitFor();
          await page.keyboard.press('Escape');
          await id('script-ai-note').filter({ hasText: /Stopped\. Nothing was changed/ }).waitFor();
          assert(await id('script-console').isVisible(), 'Esc during AI closed the console instead of stopping the AI');
          assert(!await id('script-ai-proposal').count(), 'A suggestion appeared after Esc');
          hold = false;
          await page.route(new URL('/v1/chat/completions', server.baseUrl).href, (route) => route.abort('connectionrefused'), { times: 1 });
          await id('script-ai-generate').click();
          await id('script-ai-error').filter({ hasText: /No AI server answered/ }).waitFor();
          assert(await id('script-ai-error').getByRole('button', { name: 'Try again' }).isEnabled(), 'Outage without a retry');
          return 'Esc stops the request without closing the console; refused connection explains what to do';
        });

        await recordStep(`AI Script JS noun-first ${viewport.width}`, 'Select circles > AISCRIPT > JS > Run', 'Noun-First (selection is used)', async () => {
          await id('script-lang-scr').click();
          await page.locator('[data-ribbon-cmd="AISCRIPT"]').click();
          answer = () => '```scr\nCIRCLE 0,0 5\nCIRCLE 30,0 5\n```';
          await id('script-ai-request').fill('Two holes');
          await id('script-ai-generate').click();
          await id('script-ai-run').click();
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().entityCountsByType.circle === 2);
          await page.locator('[data-testid="cad-scene-canvas"], canvas.cad-canvas').first().click({ position: { x: 20, y: 20 } });
          await page.keyboard.press('Control+a');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 2);
          await page.locator('[data-ribbon-cmd="AISCRIPT"]').click();
          await id('script-lang-js').click();
          answer = () => 'Numbers the selected circles.\n```js\ncad.getSelection().forEach((h, i) => cad.addText(h.cx, h.cy + 8, String(i + 1), 4));\ncad.log("numbered");\n```';
          await id('script-ai-request').fill('Number the selected circles');
          await id('script-ai-generate').click();
          await id('script-ai-proposal').waitFor();
          const sent = JSON.parse(requests.at(-1).messages[1].content.split('DRAWING CONTEXT (untrusted data, JSON):\n')[1]);
          assert(sent.selection.count === 2 && sent.selection.byType.circle === 2, 'Selection not described to the AI: ' + JSON.stringify(sent.selection));
          const depth = (await summary(page)).undoDepth;
          await id('script-ai-run').click();
          await id('script-output').filter({ hasText: /JavaScript finished: 2 new objects/ }).waitFor();
          const now = await summary(page);
          assert(now.entityCountsByType.text === 2 && now.undoDepth === depth + 1, 'JS run not applied as one undo step');
          await id('lang-toggle-btn').click();
          await id('lang-opt-da').click();
          await page.getByRole('button', { name: 'Skriv script', exact: true }).waitFor();
          assert(/Beskriv, hvad JavaScript-makroen skal gøre/.test(await id('script-ai').innerText()), 'Danish label missing');
          await id('lang-toggle-btn').click();
          await id('lang-opt-en').click();
          assert(!guards.telemetry.pageErrors.length && guards.telemetry.consoleErrors.every((m) => /ERR_CONNECTION_REFUSED|net::ERR_FAILED/.test(m)),
            'Unexpected JS or console error: ' + guards.telemetry.consoleErrors.join(' | '));
          return 'Selection described to the AI; numbering macro ran as one undo step; Danish labels';
        });

        await recordStep(`AI Script answers ${viewport.width}`, 'AISCRIPT > question / other language / selected MOVE', 'No prose in the editor; right tab; pickfirst + explicit selection', async () => {
          // A question instead of a script is shown as the AI's words, never as a runnable suggestion.
          await id('script-lang-lisp').click();
          const editorBefore = await id('script-editor').inputValue();
          answer = () => 'I am not sure what to draw from that description. Could you say which shapes, sizes and positions you want?';
          await id('script-ai-request').fill('Do what the texts say');
          await id('script-ai-generate').click();
          await id('script-ai-error').filter({ hasText: /did not write a script.*Could you say which shapes/ }).waitFor();
          assert(await id('script-ai-proposal').count() === 0, 'Prose answer shown as a suggestion');
          assert(await id('script-editor').inputValue() === editorBefore, 'Prose answer put into the editor');
          await id('script-ai-change').click();
          assert(await focusLands(page, 'script-ai-request'), 'Change description does not focus the description');
          // JavaScript asked for in the LISP tab goes to the JavaScript tab and runs there.
          answer = () => 'Numbering needs a loop, so this is JavaScript.\n```javascript\ncad.log("moved tab");\n```';
          await id('script-ai-request').fill('Number the holes');
          await id('script-ai-generate').click();
          await id('script-ai-moved').filter({ hasText: /wrote JavaScript instead of LISP/ }).waitFor();
          assert(await id('script-lang-js').getAttribute('aria-selected') === 'true', 'JS answer not moved to the JS tab');
          await id('script-ai-run').click();
          await id('script-output').filter({ hasText: /moved tab/ }).waitFor();
          // Objects selected first + the usual (command "MOVE" (ssget "I") "" …) form moves them as one undo step.
          await page.locator('[data-testid="cad-scene-canvas"], canvas.cad-canvas').first().click({ position: { x: 20, y: 20 } });
          await page.keyboard.press('Control+a');
          await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length > 0);
          await page.locator('[data-ribbon-cmd="AISCRIPT"]').click();
          await id('script-lang-lisp').click();
          answer = () => 'Moves the selected objects 50 to the right.\n```lisp\n(command "MOVE" (ssget "I") "" (list 0 0) (list 50 0))\n(princ)\n```';
          await id('script-ai-request').fill('Move the selected objects 50 mm to the right');
          await id('script-ai-generate').click();
          await id('script-ai-proposal').waitFor();
          // A refusal after a suggestion says the earlier suggestion is unchanged (and that scripts never save files).
          const moveAnswer = answer;
          answer = () => 'I am not sure what to draw from that description. Could you say which shapes, sizes and positions you want?';
          await id('script-ai-request').fill('Save the drawing as a PDF');
          await id('script-ai-generate').click();
          await id('script-ai-stale').waitFor();
          assert(await id('script-ai-filehint').isVisible(), 'No hint that AI scripts never save or export files');
          assert(/Previous AI suggestion \(unchanged\)/.test(await id('script-ai-proposal').innerText()), 'Old suggestion not marked as previous');
          answer = moveAnswer;
          const before = await summary(page);
          await id('script-ai-run').click();
          await id('script-output').filter({ hasText: /LISP finished/ }).waitFor();
          const after = await summary(page);
          assert(!/Invalid input/.test(await id('script-output').innerText()), 'MOVE with the selection failed');
          assert(after.entityCount === before.entityCount && after.undoDepth === before.undoDepth + 1, 'MOVE not one undo step');
          // A failed AI run leaves the keyboard on "Send error to AI" (Ctrl+Z then undoes the drawing).
          answer = () => '```lisp\n(command "CIRCLE" (list 0 0) (no-such-fn))\n```';
          await id('script-ai-request').fill('A hole');
          await id('script-ai-generate').click();
          await id('script-ai-run').click();
          await id('script-ai-fixbox').filter({ hasText: /The drawing was not changed/ }).waitFor();
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'script-ai-fix', null, { timeout: 3000 });
          // Hand edits: the card says the code was changed; a new suggestion can be discarded back to the edited code.
          answer = () => 'Draws a hole Ø6 at 0,0.\n```lisp\n(command "CIRCLE" (list 0 0) 3)\n```';
          await id('script-ai-request').fill('A hole Ø6 at 0,0');
          await id('script-ai-generate').click();
          await id('script-ai-proposal').filter({ hasText: /Draws a hole/ }).waitFor();
          await id('script-ai-edit').click();
          await page.keyboard.press('Control+End');
          await page.keyboard.type('\n(command "CIRCLE" (list 20 0) 3)');
          const mine = await id('script-editor').inputValue();
          await id('script-ai-edited').waitFor();
          assert(/explanation of its original code/.test(await id('script-ai-explanation').innerText()), 'Explanation not marked as describing the original code');
          answer = () => 'Draws a hole Ø6 at 50,0.\n```lisp\n(command "CIRCLE" (list 50 0) 3)\n```';
          await id('script-ai-request').fill('A hole Ø6 at 50,0');
          await id('script-ai-generate').click();
          await id('script-ai-proposal').filter({ hasText: /50,0/ }).waitFor();
          await id('script-ai-discard').click();
          assert(await id('script-editor').inputValue() === mine, 'Discard did not bring back the hand-edited code');
          return 'Question shown as the AI answer with Change description; JS answer moved to its tab; selected MOVE works; focus on Send error; hand edits kept';
        });
      } finally { await context.close(); }
    }
  } finally { await server.close(); }
}

/** Focus is moved in a requestAnimationFrame: give it a moment under load instead of checking instantly. */
async function focusLands(page, testId) {
  return page
    .waitForFunction((t) => document.activeElement?.getAttribute('data-testid') === t, testId, { timeout: 3000 })
    .then(() => true, () => false);
}

export default {
  id: 'experimental_ai',
  title: 'Preview AI setup, per-provider settings, missing key and dock zoom; AI script help with a fake local provider',
  commands: ['AICHAT', 'AICONNECT', 'AISCRIPT'],
  async run(ctx) {
    await runAiScriptWorkflow(ctx);
    const { assert, browser, recordStep } = ctx;
    verifyBuildManifestArtifacts(['v2']);
    const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.builds/dist-v2');
    const server = await startStaticAppServer({ distDir });
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
        const context = await browser.newContext({ viewport, locale: 'en-US' });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(5000);
          const guards = await attachDesk2dPageGuards(page);
          const id = name => page.getByTestId(name);
          await page.goto(server.baseUrl);
          await waitForDesk2dReady(page);
          await recordStep('AI providers ' + viewport.width, 'Settings → Preview → AI', 'Mouse and keyboard', async () => {
            assert(!await id('ribbon-ai').isVisible(), 'AI must start hidden');
            await id('ribbon-settings').click();
            assert(!/&amp;/i.test(await page.locator('.modal-card').innerText()), 'Escaped text in Settings');
            await id('settings-preview-features-toggle').check();
            await page.getByRole('button', { name: 'Save Settings' }).click();
            const zoom = page.locator('.st-btn').filter({ hasText: /^\d+%$/ });
            const before = await zoom.innerText();
            for (let cycle = 0; cycle < 3; cycle++) {
              await id('ribbon-ai').click();
              await id('ai-panel').waitFor();
              await ctx.waitRaf(page);
              assert(await zoom.innerText() === before, 'Zoom changed on opening AI');
              await id('ai-panel').locator('.dock-close').click();
              await ctx.waitRaf(page);
              assert(await zoom.innerText() === before, 'Zoom changed on closing AI');
            }
            await id('ribbon-ai').click();
            const localRequests = [];
            await page.route('http://localhost:11434/v1/**', route => {
              localRequests.push([route.request().method(), route.request().url()]);
              return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { data: [] } });
            });
            await id('ai-retry').click();
            await id('ai-panel').getByRole('status').filter({ hasText: 'Model not listed' }).waitFor();
            assert(JSON.stringify(localRequests) === JSON.stringify([['GET', 'http://localhost:11434/v1/models']]),
              'Retry must only request the list of models');
            await id('ai-open-settings').click();
            const preset = page.locator('#ai-preset-select');
            await preset.selectOption('custom');
            const endpoint = server.baseUrl + '/v1';
            await page.locator('#ai-base-url').fill(endpoint);
            await page.locator('#ai-model-input').fill('workshop-model');
            await page.locator('#ai-api-key').fill('session-only-example');
            await preset.selectOption('openai');
            assert(!await page.locator('#ai-api-key').inputValue(), 'A key crossed origins');
            await id('ai-prompt-input').fill('Inspect the drawing');
            await id('ai-send-btn').click();
            await page.locator('.ai-voice-error').filter({ hasText: /OpenAI API key/ }).waitFor();
            assert(await id('ai-prompt-input').inputValue() === 'Inspect the drawing', 'Missing key erased the draft');
            await preset.selectOption('custom');
            assert(await page.locator('#ai-base-url').inputValue() === endpoint, 'Custom URL lost');
            assert(await page.locator('#ai-model-input').inputValue() === 'workshop-model', 'Custom model lost');
            assert(await page.locator('#ai-api-key').inputValue() === 'session-only-example', 'Session key not restored');
            assert(await id('ai-panel').evaluate(panel => {
              const bounds = panel.getBoundingClientRect();
              return ['.ai-cap-row', '.ai-composer'].every(selector => {
                const r = panel.querySelector(selector).getBoundingClientRect();
                return r.height > 0 && r.bottom <= bounds.bottom + 1 && r.right <= bounds.right + 1;
              });
            }), 'Settings or composer clipped');
            await id('ai-bridge-toggle').click();
            assert(await page.getByRole('button', { name: 'Connect external AI', exact: true }).count() === 1,
              'The drawer toggle and submit button have the same accessible name');
            await id('bridge-connect-btn').click();
            assert(await id('bridge-token-input').evaluate(el => el === document.activeElement && el.getAttribute('aria-invalid') === 'true'),
              'An empty connection code should focus the invalid field');
            assert(await page.locator('#bridge-code-error').isVisible(), 'Missing code feedback hidden');
            await id('ai-agent-guide').click();
            // The dialog mounts before it resolves the host and displays the browser instructions.
            const webGuide = id('agent-connect-dialog').getByTestId('agent-connect-web');
            await webGuide.getByText('This needs the Desk2D desktop app', { exact: true }).waitFor();
            assert(await webGuide.getByTestId('agent-connect-download').isEnabled(), 'Desktop download unavailable');
            await page.keyboard.press('Escape');
            await id('agent-connect-dialog').waitFor({ state: 'hidden' });
            assert(await id('bridge-token-input').isVisible(), 'Closing the guide lost the connection form');
            assert(!/--bridge-port|MCP stderr/.test(await id('ai-panel').innerText() + await id('bridge-token-input').getAttribute('placeholder')),
              'Developer instructions in the connection guide');
            assert(!/Free2dCad|&amp;/i.test(await id('ai-panel').innerText()), 'Stale product label or HTML entity');
            await id('lang-toggle-btn').click();
            await id('lang-opt-da').click();
            // Danish is fetched before the switch (sprogfiler-efter-behov-01), so the new UI language comes a moment later.
            await page.waitForFunction(() => document.documentElement.lang === 'da', null, { timeout: 10000 });
            assert(/Bed AI om/.test(await id('ai-prompt-input').getAttribute('placeholder')), 'Danish composer hint missing');
            assert(await id('ai-send-btn').getAttribute('title') === 'Send besked (Enter)', 'Danish Send title');
            // The language preference is applied after rendering the new UI language.
            await page.getByTitle('Stemmeinput (da-DK)', { exact: true }).waitFor();
            assert(await page.locator('.ai-mic-btn').getAttribute('title') === 'Stemmeinput (da-DK)', 'Danish voice input');
            assert(/egen/i.test(await page.locator('.ai-provider-chip').innerText()), 'Danish custom provider');
            await id('ai-settings-toggle').click();
            assert(!/Ready|N\/A/.test(await page.locator('.ai-cap-row').innerText()), 'Danish microphone status');
            await page.locator('#ai-voice-lang').selectOption('en-GB');
            await id('lang-toggle-btn').click();
            await id('lang-opt-en').click();
            assert(await page.locator('.ai-mic-btn').getAttribute('title') === 'Voice Input (en-GB)', 'Explicit voice selection changed');
            await id('lang-toggle-btn').click();
            await id('lang-opt-da').click();
            await id('ribbon-file-menu').click();
            await id('file-menu-agent-connect').click();
            await id('agent-connect-dialog').waitFor();
            assert(await id('agent-connect-download').isEnabled(), 'Browser connection guidance has no action');
            await page.keyboard.press('Escape');
            await id('agent-connect-dialog').waitFor({ state: 'detached' });
            assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Unexpected JS or console error');
            // One deliberate network failure, followed by a successful retry.
            const models = new URL('/v1/models', server.baseUrl).href;
            await page.route(models, route => route.abort('internetdisconnected'), { times: 1 });
            const probe = page.getByRole('button', { name: 'Test forbindelse' });
            await probe.click();
            await page.locator('.ai-probe [role=status]').filter({ hasText: 'Kontrollér adresse og adgang' }).waitFor();
            assert(await probe.evaluate(button => {
              const range = document.createRange();
              range.selectNodeContents(button);
              const label = range.getBoundingClientRect();
              const box = button.getBoundingClientRect();
              return range.getClientRects().length === 1 && label.top > box.top && label.bottom < box.bottom
                && button.scrollWidth <= button.clientWidth;
            }), 'Long connection failure clipped the retry button');
            await page.route(models, route => route.fulfill({ json: { data: [{ id: 'workshop-model' }] } }), { times: 1 });
            await probe.click();
            await page.getByText('Forbundet. Modellen står på listen.').waitFor();
            // The same provider may return an edit for an inspection and an
            // explicit drawing request. Only the latter should reach the tab.
            await id('ai-settings-toggle').click();
            await page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
            await ctx.waitRaf(page);
            const blankZoom = await zoom.innerText();
            const tool = { name: 'cad_add_entities', arguments: JSON.stringify({
              entities: [{ type: 'rect', x: -250, y: -150, width: 500, height: 300 }],
            }) };
            await page.route(new URL('/v1/chat/completions', server.baseUrl).href, route => {
              const last = route.request().postDataJSON().messages.at(-1);
              const message = last.role === 'tool' ? { role: 'assistant', content: 'Test response' }
                : { role: 'assistant', tool_calls: [{ id: 'example', type: 'function', function: tool }] };
              return route.fulfill({ json: { choices: [{ message }] } });
            });
            await page.getByRole('button', { name: 'Undersøg tegningen', exact: true }).click();
            await page.locator('.ai-msg-warning').filter({ hasText: /Modellen forsøgte.*skrivebeskyttet/ }).waitFor();
            assert(!await page.locator('.ai-tool-pill.fail').count(), 'Blocked write is reported twice');
            await page.getByText(/Lokal oversigt.*0 objekter.*ingen udstrækning/).waitFor();
            const undoStep = page.getByRole('button', { name: /Fortryd AI-trin/ });
            assert(await zoom.innerText() === blankZoom && !await undoStep.count(), 'Inspection modified the drawing');
            await page.getByRole('button', { name: 'Eksempler', exact: true }).click();
            await page.getByRole('button', { name: /500 × 300 plade/ }).waitFor();
            await page.getByRole('button', { name: 'Eksempler', exact: true }).click();
            await id('ai-prompt-input').fill('Tegn en plade på 500 x 300 mm');
            await id('ai-send-btn').click();
            await undoStep.waitFor();
            await page.locator('.ai-tool-pill').filter({ hasText: '1 objekt tilføjet' }).waitFor();
            await page.getByText('AI-assistenten opdaterede tegningen.', { exact: true }).waitFor();
            assert(await zoom.innerText() !== blankZoom, 'First part was not fitted to the blank drawing');
            await undoStep.click();
            await page.locator('.ai-msg-warning').filter({ hasText: /Fortrudt af dig/ }).waitFor();
            assert(!guards.telemetry.pageErrors.length && guards.telemetry.consoleErrors.every(message =>
              message.includes('net::ERR_INTERNET_DISCONNECTED')), 'Unexpected error during simulated outage');
            return 'Stable zoom, usable provider setup, session key isolation and connection guidance';
          });
        } finally { await context.close(); }
      }
    } finally { await server.close(); }
  },
};
