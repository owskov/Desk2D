/** Exercise the embedded panel and real MCP engine without an account or paid model call.
 * Run with --dist pointing at a VITE_ENABLE_MCP=true frontend. Only the native CLI transport is simulated.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { launchEdgeBrowser, submitCli, waitForDesk2dReady } from '../harness/browser.mjs';
import { startStaticAppServer } from '../harness/staticServer.mjs';

const index = process.argv.indexOf('--dist');
assert.ok(index > 0 && process.argv[index + 1], 'Pass --dist <MCP frontend>');
const server = await startStaticAppServer({ distDir: path.resolve(process.argv[index + 1]), enforceHeaders: true });
const browser = await launchEdgeBrowser({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    let queue = [], waiter;
    const replies = new Map();
    let seq = 0;
    window.signal = (kind, data = '') => {
      if (!waiter) return queue.push({ kind, data });
      const resolve = waiter;
      waiter = undefined;
      resolve({ kind, data });
    };
    window.tool = (name, args) => new Promise(resolve => {
      const id = ++seq;
      replies.set(id, resolve);
      window.signal('request', JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }));
    });
    window.__TAURI_INTERNALS__ = {
      async invoke(cmd, args) {
        switch (cmd) {
          case 'mcp_host_info': return location.search === '?worker' ? { worker: true, supported: true } : null;
          case 'mcp_next_request': return (await (queue.shift() ?? new Promise(resolve => { waiter = resolve; }))).data;
          case 'local_clients': window.askedForClients = true; return { installed: !window.missingClient, loggedIn: true, models: [] };
          case 'local_folder': return 'X:\\Manual';
          case 'local_start':
            window.scope = { folder: args.folder, readOnly: args.readOnly };
            if (args.folder?.endsWith('Missing')) throw new Error('Choose an existing folder.');
            return 'test';
          case 'local_prompt':
            window.imagePayload = args.turn.image ? JSON.stringify(args.turn) : null;
            window.received = { access: args.turn.access, nativeFolder: args.turn.nativeFolder, image: args.turn.image?.startsWith('iVBOR'), prompt: args.turn.prompt };
            window.signal('paired');
            return;
          case 'local_next': return queue.shift() ?? new Promise(resolve => { waiter = resolve; });
          case 'mcp_send':
          case 'local_reply': {
            const response = JSON.parse(args.line);
            replies.get(response.id)(response.result ?? { isError: true, error: response.error });
            replies.delete(response.id);
            return;
          }
          case 'local_end': queue = []; waiter?.(null); waiter = undefined; return;
          case 'take_pending_open_files': return [];
          default: return null;
        }
      },
    };
  });
  const ui = name => page.getByTestId('local-' + name);
  const tool = async (name, args = {}) => {
    const result = await page.evaluate(([toolName, input]) => window.tool(toolName, input), [name, args]);
    assert.ok(result && !result.isError, name);
    return JSON.parse(result.content[0].text).data;
  };
  const send = async () => {
    await ui('message').fill('Test drawing');
    await ui('send').click();
    await ui('stop').waitFor();
  };
  const finish = async () => {
    await page.evaluate(() => window.signal('done'));
    await ui('send').waitFor();
  };
  const mode = async value => {
    await ui('settings').click();
    await ui('playback-mode').selectOption(value);
    await ui('settings').click();
  };
  const setPreview = async enabled => {
    await page.getByTestId('ribbon-settings').click();
    await page.getByTestId('settings-preview-ai').waitFor();
    await page.getByTestId('settings-preview-features-toggle').setChecked(enabled);
    await page.getByRole('button', { name: 'Save Settings' }).click();
  };
  // The first load of the full app on a cold CI runner can take longer than the 5 s step limit (CI 51652296340,
  // windows, attempt 1); every later step keeps that limit.
  await page.goto(server.baseUrl, { timeout: 30_000 });
  await waitForDesk2dReady(page, { requireTestHooks: false });
  assert.equal(await page.getByTestId('ribbon-ai').count(), 0);
  await page.getByTestId('ribbon-file-menu').click();
  assert.equal(await page.getByTestId('file-menu-agent-connect').count(), 0);
  await page.keyboard.press('Escape');
  for (const command of ['AICHAT', 'AI', 'AICONNECT', 'MCP']) await submitCli(page, command);
  assert.equal(await ui('chat').count(), 0);
  assert.equal(await page.getByTestId('agent-connect-dialog').count(), 0);
  assert.equal(await page.evaluate(() => !!window.askedForClients), false);
  await setPreview(true);
  await page.getByTestId('ribbon-ai').click();
  await ui('chat').waitFor();
  await setPreview(false);
  await ui('chat').waitFor({ state: 'detached' });
  assert.equal(await page.getByTestId('ribbon-ai').count(), 0);
  await setPreview(true);
  await page.reload();
  await waitForDesk2dReady(page, { requireTestHooks: false });
  await page.getByTestId('ribbon-ai').waitFor();
  await page.getByTestId('ribbon-file-menu').click();
  await page.getByTestId('file-menu-agent-connect').waitFor();
  await page.keyboard.press('Escape');
  console.log('PASS experimental AI opt-in, CLI aliases, disable and saved preference');
  await page.getByTestId('ribbon-ai').click();
  await page.evaluate(() => { window.missingClient = true; });
  await ui('client').selectOption('claude');
  await ui('install').filter({ hasText: 'Client missing' }).waitFor();
  await ui('message').fill('Test');
  await ui('message').press('Enter');
  for (const language of ['en', 'da']) {
    if (language === 'da') {
      await page.getByTestId('lang-toggle-btn').click();
      await page.getByTestId('lang-opt-da').click();
      await page.waitForFunction(() => document.documentElement.lang === 'da', null, { timeout: 10000 });
    }
    await ui('chat').getByText(language === 'da' ? /Installér eller skift/ : /Install or switch/).waitFor();
    // The Quick Bar (Preview) takes a row above the panel. With it, every starter must still be reachable by scrolling;
    // without it, they all fit at once.
    if (language === 'en') {
      await page.getByTestId('quick-band').waitFor();
      const lastStarter = ui('chat').locator('.local-prompts button').last();
      await lastStarter.scrollIntoViewIfNeeded();
      assert.ok(await ui('chat').evaluate(el => {
        const area = el.querySelector('.local-scroll').getBoundingClientRect();
        const last = el.querySelector('.local-prompts button:last-child').getBoundingClientRect();
        return last.top >= area.top && last.bottom <= area.bottom;
      }), 'The last starter cannot be reached next to the Quick Bar');
      await page.getByTestId('quick-band-hide').click();
      await page.getByTestId('quick-band').waitFor({ state: 'detached' });
    }
    assert.ok(await ui('chat').evaluate(el => {
      const area = el.querySelector('.local-scroll').getBoundingClientRect();
      const last = el.querySelector('.local-prompts button:last-child').getBoundingClientRect();
      return area.bottom - last.bottom >= 2;
    }), 'Missing client feedback clips the last starter');
  }
  for (const width of [1280, 1366, 1380, 1381, 1440, 1536, 1599, 1600, 1920]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 });
    assert.ok(await page.locator('.cad-ribbon-strip').evaluate(el => el.scrollWidth <= el.clientWidth + 1),
      'Danish Home ribbon clipped at ' + width);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId('lang-toggle-btn').click();
  await page.getByTestId('lang-opt-en').click();
  await ui('message').fill('');
  await page.evaluate(() => { window.missingClient = false; });
  await ui('client').selectOption('codex');
  await ui('install').filter({ hasText: 'Signed in' }).waitFor();
  console.log('PASS missing client language switch and starter visibility');
  const zoom = page.locator('.st-btn').filter({ hasText: /^\d+%$/ });
  const initialZoom = await zoom.innerText();
  for (let cycle = 0; cycle < 3; cycle++) {
    await ui('message').press('Escape');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await zoom.innerText(), initialZoom);
    await page.getByTestId('ribbon-ai').click();
    await ui('message').waitFor();
    assert.equal(await zoom.innerText(), initialZoom);
  }
  const settleCanvas = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  for (let cycle = 0; cycle < 4; cycle++) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await settleCanvas();
    await page.setViewportSize({ width: 1280, height: 800 });
    await settleCanvas();
    assert.equal(await zoom.innerText(), initialZoom, 'Window resize round trip changed the zoom');
  }
  await ui('new-profile').click();
  await ui('profile-name').fill('Draft profile');
  await ui('profile-name').press('Escape');
  await ui('profile-editor').getByRole('button', { name: /Keep editing|Fortsæt redigering/ }).click();
  assert.equal(await ui('profile-name').inputValue(), 'Draft profile');
  await ui('profile-name').press('Escape');
  await ui('profile-editor').getByRole('button', { name: /^(Discard|Kassér)$/ }).click();
  await ui('guide').click();
  const guideCard = page.getByTestId('agent-guide');
  for (const [command, count, text] of [['TRIM', 3, /intersection/], ['DIMLINEAR', 2, /90 mm/]]) {
    await ui('guide-name').fill(command);
    await ui('guide-demo').click();
    await guideCard.locator('img').waitFor();
    for (let step = 1; step < count; step++) await guideCard.getByText('Next', { exact: false }).click();
    assert.match(await guideCard.innerText(), text);
    await page.keyboard.press('F2');
    await page.getByTestId('cli-history-expanded').waitFor();
    assert.equal(await guideCard.isVisible(), false);
    assert.equal(await page.locator('.agent-pointer').isVisible(), false);
    await page.keyboard.press('F2');
    await guideCard.waitFor();
    await page.getByTestId('ribbon-settings').click();
    await page.getByTestId('settings-preview-features-toggle').waitFor();
    assert.equal(await guideCard.isVisible(), false);
    await page.keyboard.press('Escape');
    await guideCard.waitFor();
  }
  console.log('PASS reversible resize, command-specific demos and modal stacking');
  for (const alias of ['DIM', 'dimension', 'mål', 'vandret målsætning', 'horizontal dimension']) {
    await ui('guide-name').fill(alias);
    await ui('guide-demo').click();
    await guideCard.getByRole('button', { name: /DIMLINEAR/ }).waitFor();
    await guideCard.locator('img').waitFor();
  }
  await ui('guide-name').fill('How do I dimension horizontally?');
  await ui('guide-name').press('Enter');
  await guideCard.getByText('Next', { exact: false }).click();
  assert.match(await guideCard.innerText(), /90 mm/);
  await page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
  await settleCanvas();
  assert.match(await guideCard.innerText(), /90 mm/);
  const leftEdge = (await guideCard.boundingBox()).x;
  await guideCard.getByRole('button', { name: 'Move guide right' }).click();
  assert.ok((await guideCard.boundingBox()).x > leftEdge);
  await guideCard.getByRole('button', { name: 'Move guide left' }).click();
  assert.equal((await guideCard.boundingBox()).x, leftEdge);
  await guideCard.getByRole('button', { name: /DIMLINEAR/ }).click();
  assert.equal(await page.getByTestId('cli-input').inputValue(), 'DIMLINEAR');
  assert.match(await guideCard.innerText(), /Press Enter to start/);
  await page.getByTestId('cli-input').press('Escape');
  assert.equal(await page.getByTestId('cli-input').inputValue(), '');
  assert.match(await guideCard.innerText(), /90 mm/);
  assert.ok(await guideCard.getByRole('button', { name: /Prepare DIMLINEAR/ }).isEnabled());
  await page.keyboard.press('Escape');
  await guideCard.waitFor({state:'detached'});
  assert.equal(await page.getByTestId('cli-input').inputValue(), '');
  const commandBar = page.getByTestId('cli-input');
  for (const name of ['MIRROR', 'DIMLINEAR', 'OFFSET']) {
    await ui('guide-name').fill(name);
    await ui('guide-prepare').click();
    await guideCard.waitFor();
    assert.equal(await commandBar.inputValue(), name);
    if (name === 'OFFSET') await commandBar.fill('LINE');
    await guideCard.getByRole('button', {name: 'Close', exact: true}).click();
    assert.equal(await commandBar.inputValue(), name === 'OFFSET' ? 'LINE' : '');
  }
  await commandBar.press('Escape');
  console.log('PASS closing a prepared guide cancels its own input only');
  await page.locator('.doc-tab').filter({ has: page.locator('.doc-tab-close') }).last().locator('.doc-tab-close').click();
  await ui('guide-name').fill('OFFSET');
  await ui('guide-demo').click();
  await guideCard.locator('img').waitFor();
  await ui('guide-name').fill('OFSET');
  await ui('guide-demo').click();
  await ui('chat').getByRole('alert').filter({hasText: 'OFFSET'}).waitFor();
  assert.equal(await guideCard.count(), 0);
  await ui('chat').getByRole('alert').getByRole('button', { name: /OFFSET/ }).click();
  await guideCard.locator('img').waitFor();
  assert.equal(await ui('guide-name').inputValue(), 'OFFSET');
  await ui('guide-name').fill('CIRCLE');
  await ui('guide-demo').click();
  await guideCard.waitFor();
  await ui('guide').click();
  await guideCard.waitFor({state:'detached'});
  console.log('PASS repeated dock zoom, discard guard and current guide only');
  await page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
  await ui('message').evaluate(el => {
    const clipboardData = new DataTransfer();
    const png = document.createElement('canvas').toDataURL().split(',')[1];
    clipboardData.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await ui('chat').locator('.local-attachment').waitFor();
  const thumb = ui('chat').locator('.local-thumbnail');
  const clipboardName = await thumb.locator('bdi').innerText();
  assert.match(clipboardName, /^pasted-screenshot-\d{8}-\d{6}\.png$/);
  assert.match(await thumb.innerText(), /300 × 150 px/);
  await thumb.press('Enter');
  const preview = ui('chat').getByRole('dialog', { name: clipboardName });
  await preview.waitFor();
  await preview.getByRole('button', { name: 'Back to chat' }).click();
  assert.ok(await thumb.evaluate(el => el === document.activeElement));
  await ui('reference').setInputFiles({name:'spec.txt', mimeType:'text/plain', buffer:Buffer.from('Panel width 120 mm')});
  const summary = ui('chat').locator('.local-excerpt summary');
  await summary.waitFor();
  assert.match(await ui('message').getAttribute('placeholder'), /image and text excerpt/);
  assert.ok(await ui('chat').evaluate(panel => {
    const pane = panel.querySelector('.local-scroll').getBoundingClientRect();
    const log = panel.querySelector('.local-log').getBoundingClientRect();
    return Math.min(log.bottom, pane.bottom) - Math.max(log.top, pane.top) >= 70;
  }), 'attachments leave space for the conversation');
  await summary.click();
  const editor = ui('chat').locator('details textarea');
  await editor.waitFor();
  assert.ok((await editor.boundingBox()).height > 280, 'Excerpt has room to review at laptop size');
  assert.equal(await ui('send').isVisible(), false);
  await editor.fill('Edited excerpt');
  await editor.press('Escape');
  await ui('send').waitFor();
  assert.equal(await editor.inputValue(), 'Edited excerpt');
  for (const [width,height] of [[1280,800],[1920,1080]]) {
    await page.setViewportSize({width,height});
    assert.ok(await ui('chat').evaluate(panel => {
      const area = panel.getBoundingClientRect();
      return ['[data-testid=local-message]', '[data-testid=local-send]', 'footer button'].every(selector => {
        const rect = panel.querySelector(selector).getBoundingClientRect();
        return rect.top >= area.top && rect.bottom <= area.bottom && rect.right <= area.right && rect.height > 0;
      });
    }), 'Both attachments must leave all composer controls visible');
  }
  await page.setViewportSize({width:1280,height:800});
  await summary.click();
  await ui('chat').getByRole('button', {name:'Remove',exact:true}).click();
  await ui('send').click();
  await ui('stop').waitFor();
  await page.waitForFunction(() => window.received?.image);
  assert.equal(await page.evaluate(name => window.imagePayload.includes(name), clipboardName), false);
  assert.match(await page.evaluate(() => window.received.prompt), /attached an image|vedhæftet et billede/);
  await finish();
  await ui('reuse-image').click();
  await ui('message').fill('   ');
  await page.evaluate(() => { window.received = null; });
  await ui('message').press('Enter');
  await page.waitForFunction(() => window.received?.image);
  await finish();
  assert.equal(await ui('reuse-image').count(), 1);
  assert.ok(await ui('send').isDisabled());
  console.log('PASS image-only Send, reuse, whitespace Enter, no empty messages');
  const lines = { entities: [{ type: 'paths', paths: Array.from({ length: 60 }, (_, i) => [i, 0, i, 8 + i % 8]) }] };
  await send();
  await tool('cad_add_entities', lines);
  await ui('playback').waitFor();
  const frame = () => ui('playback').evaluate(el => el.toDataURL());
  const first = await frame();
  await page.waitForFunction(snapshot => {
    const canvas = document.querySelector('.agent-reveal');
    return canvas && canvas.toDataURL() !== snapshot;
  }, first);
  assert.equal((await tool('cad_inspect_summary')).entityCount, 60);
  await ui('skip').click();
  await tool('cad_add_entities', { entities: [{ type: 'circle', center: [4, 4], radius: 2 }] });
  await finish();
  assert.match(await ui('progress').innerText(), /\+61/);
  const undo = ui('chat').getByRole('button', { name: /^(Undo|Fortryd)$/ });
  await undo.click();
  await send();
  assert.equal((await tool('cad_inspect_summary')).entityCount, 0, 'Undo must revert both steps of the turn');
  await tool('cad_add_entities', lines);
  await page.getByTestId('cad-scene-canvas').click();
  assert.equal(await ui('playback').count(), 0);
  await ui('canvas-stop').click();
  await ui('send').waitFor();
  assert.match(await ui('progress').innerText(), /Stopped|Stoppet/);
  console.log('PASS distinct frames, skip, two edits in one undo, canvas interruption and stop');
  for (const value of ['instant', 'silent', 'demo']) {
    await mode(value);
    await send();
    await tool('cad_add_entities', lines);
    if (value === 'demo') await ui('playback').waitFor();
    assert.equal(await ui('playback').count(), value === 'demo' ? 1 : 0);
    assert.equal(await ui('live').count(), value === 'silent' ? 0 : 1);
    await ui('stop').click();
    await ui('send').waitFor();
    assert.equal(await ui('playback').count(), 0);
  }
  await mode('live');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await send();
  await tool('cad_add_entities', lines);
  assert.equal(await ui('playback').count(), 0);
  await ui('chat').getByRole('button', { name: /Hide chat|Skjul chat/ }).click();
  await page.evaluate(() => window.signal('permission', 'Example'));
  await ui('reopen').filter({ hasText: /Permission|tilladelse/ }).waitFor();
  const consent = ui('live').getByRole('alert');
  assert.match(await consent.innerText(), /Example/);
  await consent.getByRole('button', { name: /^(Deny|Afvis)$/ }).click();
  await ui('reopen').click();
  await finish();
  assert.deepEqual(errors, []);
  console.log('PASS Instant, Silent, Demo, reduced motion and permission while minimized');
  const tabs = page.locator('.cad-doc-tabs .doc-tab');
  const newTab = () => page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
  const replies = ui('chat').locator('[data-role=agent]');
  const respond = async text => {
    await page.evaluate(value => window.signal('text', value), text);
    await finish();
  };
  const picker = ui('drawing-list');
  const option = name => picker.getByRole('button', { name });
  const apply = () => option(/^(Apply|Anvend)$/).click();
  const boxes = picker.getByRole('checkbox');
  const firstTab = await tabs.count();
  const a = tabs.nth(firstTab), b = tabs.nth(firstTab + 1), c = tabs.nth(firstTab + 2);
  await newTab();
  await send();
  await respond('First drawing reply');
  await ui('message').pressSequentially('Private draft');
  await ui('message').press('Control+a');
  await ui('message').pressSequentially('Draft A');
  await ui('client').selectOption('claude');
  await ui('message').press('Control+z');
  await ui('message').press('Control+y');
  assert.equal(await replies.count(), 0);
  assert.equal(await ui('message').inputValue(), '');
  await send();
  assert.doesNotMatch(await page.evaluate(() => window.received.prompt), /First drawing reply/);
  await respond('Other provider reply');
  await ui('client').selectOption('codex');
  assert.equal(await replies.innerText(), 'First drawing reply');
  assert.equal(await ui('message').inputValue(), 'Draft A');
  console.log('PASS isolated client histories, drafts and prompt context');
  await ui('message').press('Control+a');
  await ui('message').pressSequentially('Draft A2');
  await ui('message').press('Control+z');
  assert.equal(await ui('message').inputValue(), 'Draft A');
  await newTab();
  await ui('message').press('Control+y');
  assert.equal(await ui('message').inputValue(), '', 'Redo cannot import another drawing’s draft');
  assert.equal(await replies.count(), 0);
  await send();
  await respond('Private B');
  await newTab();
  await a.click();
  assert.equal(await replies.innerText(), 'First drawing reply');
  assert.equal(await ui('message').inputValue(), 'Draft A');
  await ui('drawings').click();
  await picker.locator('label span').nth(firstTab).click();
  assert.equal(await boxes.nth(firstTab).isChecked(), false);
  await picker.locator(':scope > small').click();
  assert.ok(await picker.isVisible(), 'Reading the sharing explanation must not discard the selection');
  await option(/^(All|Alle)$/).click();
  assert.equal(await picker.locator('input:checked').count(), await tabs.count());
  await option(/^(None|Ingen)$/).click();
  assert.equal(await picker.locator('input:checked').count(), 0);
  await boxes.nth(firstTab).check();
  await boxes.nth(firstTab + 1).check();
  await apply();
  await b.click();
  assert.equal(await replies.innerText(), 'First drawing reply');
  assert.equal(await ui('message').inputValue(), '');
  await send();
  await page.waitForFunction(() => window.received.prompt.includes('First drawing reply'));
  assert.doesNotMatch(await page.evaluate(() => window.received.prompt), /Private B/);
  assert.equal((await tool('cad_inspect_summary')).entityCount, 0);
  await a.click();
  await ui('chat').getByRole('button', { name: /Task still targets|Opgaven gælder stadig/ }).waitFor();
  const rejected = await page.evaluate(() => window.tool('cad_add_entities', { entities: [{ type: 'circle', center: [4, 4], radius: 2 }] }));
  assert.match(rejected.error.message, /drawing or selection changed/, 'Switching tabs cannot redirect a pending drawing edit');
  await respond('Shared answer');
  assert.equal(await replies.last().innerText(), 'Shared answer');
  assert.equal(await ui('message').inputValue(), 'Draft A');
  await c.click();
  assert.equal(await replies.count(), 0);
  await send();
  assert.equal((await tool('cad_inspect_summary')).entityCount, 0);
  assert.doesNotMatch(await page.evaluate(() => window.received.prompt), /Shared answer|First drawing reply/);
  await respond('Private C');
  await b.click();
  await ui('drawings').click();
  await option(/^(All|Alle)$/).click();
  await apply();
  await c.click();
  assert.equal(await replies.last().innerText(), 'Shared answer');
  await ui('drawings').click();
  await option(/^(None|Ingen)$/).click();
  await apply();
  await ui('client').selectOption('claude');
  assert.equal(await replies.count(), 0, 'Shared conversation must not leak into another client');
  await ui('client').selectOption('codex');
  await ui('message').fill('Paused');
  assert.ok(await ui('send').isDisabled());
  assert.ok(await ui('share').isDisabled());
  await a.click();
  assert.equal(await replies.last().innerText(), 'Shared answer');
  await ui('drawings').click();
  await boxes.nth(firstTab).check();
  await boxes.nth(firstTab + 1).check();
  await apply();
  await c.click();
  assert.equal(await replies.innerText(), 'Private C');
  await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
  await b.click();
  assert.equal(await replies.last().innerText(), 'Shared answer');
  await ui('drawings').click();
  await option(/^(Separate chats|Adskil chats)$/).click();
  assert.equal(await replies.innerText(), 'Private B');
  await a.click();
  assert.equal(await replies.last().innerText(), 'Shared answer');
  await c.click();
  assert.equal(await replies.count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS tab histories, isolated drafts, All/None/subset, pause, edit pin, separate chats and New chat');
  const folder = 'X:\\Jobs\\Nye tegninger ø\\New folder';
  const task = 'Filerne i denne sti, ' + folder + '  målsæt og lav arbejdstegninger';
  await ui('access').selectOption('full');
  await ui('access-confirm').getByRole('button', { name: /^(This chat|Denne chat)$/ }).click();
  await page.evaluate(() => { window.scope = null; window.received = null; });
  await ui('message').fill(task);
  await ui('message').press('Enter');
  assert.equal(await ui('folder-path').textContent(), folder);
  assert.equal(await page.evaluate(() => window.scope), null, 'Wait for confirmation before starting the provider');
  await ui('folder-request').locator('button').first().press('Escape');
  assert.equal(await ui('message').inputValue(), task);
  await ui('send').click();
  await ui('folder-copies').click();
  await ui('stop').waitFor();
  await page.waitForFunction(() => window.received);
  assert.deepEqual(await page.evaluate(() => window.scope), { folder, readOnly: false });
  const granted = await page.evaluate(() => window.received);
  assert.equal(granted.access, 'full');
  assert.equal(granted.nativeFolder, false);
  assert.ok(granted.prompt.includes(JSON.stringify(folder)));
  assert.match(granted.prompt, /cad_list_files/);
  assert.match(granted.prompt, /cad_batch/);
  assert.doesNotMatch(granted.prompt, /No folder shared/);
  await respond('Two files written.');
  await send();
  assert.deepEqual(await page.evaluate(() => window.scope), { folder: null, readOnly: true });
  await finish();
  for (const choice of ['read', 'skip']) {
    await ui('message').fill(task);
    await ui('send').click();
    await ui('folder-' + choice).click();
    await ui('stop').waitFor();
    assert.deepEqual(await page.evaluate(() => window.scope), { folder: choice === 'read' ? folder : null, readOnly: true });
    await finish();
  }
  const typo = task.replace('New folder', 'Missing');
  await page.evaluate(() => { window.received = null; });
  await ui('message').fill(typo);
  await ui('send').click();
  await ui('folder-copies').click();
  await ui('chat').getByRole('alert').filter({ hasText: 'existing folder' }).waitFor();
  assert.equal(await ui('message').inputValue(), typo);
  assert.equal(await page.evaluate(() => window.received), null);
  await ui('send').click();
  await a.click();
  assert.equal(await ui('folder-request').count(), 0);
  await c.click();
  assert.equal(await ui('message').inputValue(), typo);
  assert.equal(await ui('folder-request').count(), 0);
  await ui('chat').getByRole('button', { name: /^(Pick folder|Vælg mappe)$/ }).click();
  await ui('chat').locator('.local-scope').waitFor();
  await ui('message').fill(task);
  await ui('send').click();
  await ui('folder-copies').click();
  await ui('stop').waitFor();
  assert.deepEqual(await page.evaluate(() => window.scope), { folder, readOnly: false });
  await finish();
  await send();
  assert.deepEqual(await page.evaluate(() => window.scope), { folder: 'X:\\Manual', readOnly: true });
  await finish();
  assert.deepEqual(errors, []);
  console.log('PASS folder confirmation, MCP-only grant, expiration, read-only, skip, missing path and tab change');
  await page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
  await settleCanvas();
  const badge = page.getByTestId('status-sel-badge');
  for (const value of ['CIRCLE', '0,0', '20']) {
    await commandBar.fill(value);
    await commandBar.press('Enter');
  }
  await badge.filter({hasText: /^1 obj/}).waitFor();
  await ui('guide').click();
  const search = ui('guide-name');
  await search.fill('');
  await search.pressSequentially('mirror');
  await ui('guide-point').click();
  await guideCard.waitFor();
  await page.keyboard.press('Control+z');
  await badge.filter({hasText: /^0 obj/}).waitFor();
  assert.equal(await search.inputValue(), 'mirror');
  await page.keyboard.press('Control+y');
  await badge.filter({hasText: /^1 obj/}).waitFor();
  await ui('guide').click();
  await page.keyboard.press('Control+z');
  await badge.filter({hasText: /^0 obj/}).waitFor();
  await ui('guide').click();
  await page.keyboard.press('Control+Shift+z');
  await badge.filter({hasText: /^1 obj/}).waitFor();
  for (const [field, word] of [[search, 'circle'], [ui('message'), 'my draft']]) {
    await field.fill('');
    await field.pressSequentially(word);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Control+z');
      assert.ok(await field.evaluate(el => document.activeElement === el));
      assert.notEqual(await field.inputValue(), word);
      assert.match(await badge.innerText(), /^1 obj/);
    }
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+y');
    assert.equal(await field.inputValue(), word);
    assert.ok(await field.evaluate(el => document.activeElement === el));
  }
  console.log('PASS drawing undo after guide actions and repeated text undo/redo confined to one editor');
  const draft = ui('message');
  await draft.press('Control+a');
  await draft.pressSequentially('replacement');
  await draft.press('Control+z');
  assert.equal(await draft.inputValue(), 'my draft');
  await draft.press('Control+a');
  await draft.press('Backspace');
  await search.click();
  await search.pressSequentially('X');
  await commandBar.pressSequentially('CIR');
  await draft.press('Control+z');
  assert.equal(await draft.inputValue(), 'my draft');
  assert.equal(await commandBar.inputValue(), 'CIR');
  await search.press('Control+z');
  assert.equal(await search.inputValue(), 'circle');
  await commandBar.press('Control+z');
  assert.equal(await commandBar.inputValue(), '');
  await search.press('Control+y');
  assert.match(await search.inputValue(), /X/);
  await commandBar.press('Control+Shift+z');
  assert.equal(await commandBar.inputValue(), 'CIR');
  await commandBar.press('Escape');
  assert.match(await badge.innerText(), /^1 obj/);
  console.log('PASS independent command, guide and draft histories after interleaved edits');
  const drawingArea = page.locator('.cad-canvas').first();
  const suggestions = page.locator('.cli-autocomplete');
  await commandBar.pressSequentially('CIRC');
  for (const field of [draft, search]) {
    await suggestions.waitFor();
    await field.click();
    await suggestions.waitFor({state: 'hidden'});
    assert.equal(await commandBar.inputValue(), 'CIRC');
    await commandBar.click();
  }
  await suggestions.getByText('CIRCLE', {exact: true}).waitFor();
  const picked = suggestions.locator('.cli-auto-item.active .cli-auto-name');
  assert.equal(await picked.count(), 0);
  await commandBar.press('ArrowDown');
  assert.equal(await picked.innerText(), 'CIRCLE');
  await commandBar.press('Enter');
  assert.match(await page.locator('#cli-prompt').innerText(), /^CIRCLE/);
  await commandBar.press('Escape');
  await page.getByTestId('lang-toggle-btn').click();
  await page.getByTestId('lang-opt-da').click();
  await page.waitForFunction(() => document.documentElement.lang === 'da', null, { timeout: 10000 });
  await commandBar.pressSequentially('CIR');
  // Up on a half-typed name recalls the earlier command and Down brings the typed text back. Once the person is in the
  // list, Up and Down move in it.
  await commandBar.press('ArrowUp');
  assert.equal(await commandBar.inputValue(), 'CIRCLE');
  await commandBar.press('ArrowDown');
  assert.equal(await commandBar.inputValue(), 'CIR');
  await commandBar.press('ArrowDown');
  assert.equal(await picked.innerText(), 'CIRCLE');
  await commandBar.press('ArrowUp');
  assert.equal(await picked.innerText(), await suggestions.locator('.cli-auto-name').last().innerText());
  await commandBar.press('ArrowDown');
  assert.equal(await picked.innerText(), 'CIRCLE');
  await commandBar.press('ArrowDown');
  assert.equal(await picked.innerText(), 'POLYGON');
  await commandBar.press('Enter');
  const prompt = page.locator('#cli-prompt');
  const banners = page.getByTestId('canvas-banner-stack');
  assert.match(await prompt.innerText(), /Angiv antal sider/);
  assert.match(await banners.innerText(), /Angiv antal sider/);
  for (const [value, expected] of [['5', /polygonens centrum/], ['E', /første endepunkt/], ['0,0', /andet endepunkt/]]) {
    await commandBar.fill(value);
    await commandBar.press('Enter');
    assert.match(await prompt.innerText(), expected);
    assert.match(await banners.innerText(), expected);
  }
  await commandBar.press('Escape');
  await page.getByTestId('lang-toggle-btn').click();
  await page.getByTestId('lang-opt-en').click();
  console.log('PASS first arrow choice, wrapping and Danish polygon prompts in both UI surfaces');
  for (const mode of ['point', 'demo']) {
    await search.fill('cirlce');
    if (mode === 'point') await ui('guide-point').click();
    else await search.press('Enter');
    const correction = ui('chat').getByRole('alert').getByRole('button', {name: /CIRCLE/});
    await correction.waitFor();
    if (mode === 'point') await correction.click();
    else await correction.press('Space');
    await guideCard.waitFor();
    assert.ok(await search.evaluate(el => document.activeElement === el));
    await page.keyboard.press('Control+z');
    assert.equal(await search.inputValue(), 'cirlce');
    assert.match(await badge.innerText(), /^1 obj/);
    await page.keyboard.press('Control+y');
    assert.equal(await search.inputValue(), 'CIRCLE');
    assert.match(await badge.innerText(), /^1 obj/);
  }
  console.log('PASS command suggestions on focus only, immediate undo after pointer and keyboard corrections');
  await commandBar.pressSequentially('xyz');
  await drawingArea.click({ position: { x: 180, y: 170 } });
  await page.keyboard.press('Escape');
  assert.equal(await commandBar.inputValue(), '');
  await page.keyboard.type('L');
  await page.keyboard.press('Enter');
  assert.match(await page.getByTestId('cli-history').innerText(), /> LINE/);
  await page.keyboard.press('Escape');
  await commandBar.fill('xyz');
  await drawingArea.click({ position: { x: 180, y: 170 } });
  await page.keyboard.press('Enter');
  assert.equal(await commandBar.inputValue(), '');
  assert.match(await page.getByTestId('cli-history').innerText(), /Unknown command "xyz"/);
  await search.fill('paralel copy');
  await ui('guide-demo').click();
  await ui('chat').getByRole('alert').getByRole('button', { name: /OFFSET/ }).click();
  await guideCard.getByRole('button', { name: /Prepare OFFSET/ }).click();
  await commandBar.press('Enter');
  await guideCard.getByRole('button', { name: /Show steps/ }).waitFor();
  await settleCanvas();
  const banner = await page.getByTestId('canvas-banner-stack').boundingBox();
  assert.ok(banner.height > 0 && (await guideCard.boundingBox()).y >= banner.y + banner.height,
    'The compact guide must leave the command prompt visible');
  await guideCard.getByRole('button', { name: /Show steps/ }).click();
  await guideCard.locator('img').waitFor();
  await guideCard.getByRole('button', { name: /Prepare OFFSET/ }).click();
  const blocked = guideCard.getByRole('alert').filter({ hasText: /Finish the active command/ });
  await blocked.waitFor();
  await page.keyboard.press('Escape');
  await blocked.waitFor({ state: 'hidden' });
  assert.ok(await guideCard.isVisible() && await search.isVisible());
  await guideCard.getByRole('button', { name: /Prepare OFFSET/ }).click();
  await commandBar.press('Enter');
  await guideCard.getByRole('button', { name: /Show steps/ }).waitFor();
  await ui('guide-prepare').click();
  const panelWarning = ui('chat').getByRole('alert').filter({ hasText: /Finish the active command/ });
  await panelWarning.waitFor();
  await page.keyboard.press('Escape');
  await panelWarning.waitFor({ state: 'hidden' });
  assert.ok(await search.isVisible());
  await ui('guide-prepare').click();
  await guideCard.waitFor();
  assert.equal(await commandBar.inputValue(), 'OFFSET');
  await page.keyboard.press('Escape');
  await search.press('Control+z');
  assert.equal(await search.inputValue(), 'paralel copy');
  await search.press('Control+y');
  assert.equal(await search.inputValue(), 'OFFSET');
  await ui('chat').getByRole('button', { name: 'New chat', exact: true }).click();
  await draft.press('Control+z');
  assert.equal(await draft.inputValue(), '', 'A new chat must not restore a discarded draft');
  console.log('PASS canvas cancel and submit, guided command, compact demo and cancel while in guide');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(server.baseUrl + '?worker');
  await waitForDesk2dReady(page, { requireTestHooks: false });
  await page.getByTestId('agent-activity-bar').waitFor();
  await page.getByTestId('ribbon-ai').click();
  await ui('chat').waitFor();
  await ui('message').press('Escape');
  await tool('cad_new_drawing', { name: 'External' });
  await page.locator('.doc-tab.active').filter({ hasText: 'External' }).waitFor();
  await tool('cad_add_entities', lines);
  await ui('playback').waitFor();
  assert.equal(await ui('canvas-stop').count(), 0, 'External client owns cancellation');
  await ui('skip').click();
  assert.equal((await tool('cad_inspect_summary')).entityCount, 60);
  assert.deepEqual(errors, []);
  console.log('PASS external MCP worker reveal and skip');
} finally {
  await browser.close();
  await server.close();
}
