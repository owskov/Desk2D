// The standard browser edition deliberately has no AI. Exercise the dedicated
// API build here. Native client, sharing and drawing flows run in suites 11/12.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticAppServer } from '../../harness/staticServer.mjs';
import { attachDesk2dPageGuards, waitForDesk2dReady } from '../../harness/browser.mjs';
import { verifyBuildManifestArtifacts } from '../../scripts/build-profiles.mjs';

export default {
  id: 'experimental_ai',
  title: 'Preview AI setup, per-provider settings, missing key and dock zoom',
  commands: ['AICHAT', 'AICONNECT'],
  async run(ctx) {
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
            await id('ai-settings-toggle').click();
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
            assert(!/Free2dCad|&amp;/i.test(await id('ai-panel').innerText()), 'Stale product label or HTML entity');
            await id('lang-toggle-btn').click();
            await id('lang-opt-da').click();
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
            await page.locator('.ai-probe [role=status]').filter({ hasText: 'CORS' }).waitFor();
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
