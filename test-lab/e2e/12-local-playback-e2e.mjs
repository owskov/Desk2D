/** Exercise the embedded panel and real MCP engine without an account or paid model call.
 * Run with --dist pointing at a VITE_ENABLE_MCP=true frontend. Only the native CLI transport is simulated.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { launchEdgeBrowser, waitForDesk2dReady } from '../harness/browser.mjs';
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
          case 'local_clients': return { installed: true, loggedIn: true, models: [] };
          case 'local_start': return 'test';
          case 'local_prompt':
            window.received = { image: args.turn.image?.startsWith('iVBOR'), prompt: args.turn.prompt };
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
  await page.goto(server.baseUrl);
  await waitForDesk2dReady(page, { requireTestHooks: false });
  await page.getByTestId('ribbon-ai').click();
  await page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
  await ui('message').evaluate(el => {
    const clipboardData = new DataTransfer();
    const png = document.createElement('canvas').toDataURL().split(',')[1];
    clipboardData.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await ui('send').click();
  await ui('stop').waitFor();
  await page.waitForFunction(() => window.received?.image);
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
  await ui('reopen').click();
  await ui('chat').getByRole('button', { name: /^(Deny|Afvis)$/ }).click();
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
  await ui('message').fill('Draft A');
  await newTab();
  assert.equal(await replies.count(), 0);
  await send();
  await respond('Private B');
  await newTab();
  await a.click();
  assert.equal(await replies.innerText(), 'First drawing reply');
  assert.equal(await ui('message').inputValue(), 'Draft A');
  await ui('drawings').click();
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
