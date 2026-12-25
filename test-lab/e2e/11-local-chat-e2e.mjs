/**
 * Native WebView2 + stdio, synthetic geometry only. Provider runs are explicit opt-ins:
 * --providers codex,claude,antigravity sends a synthetic prompt via the installed clients.
 * --layout-model <id> opts in to a real Codex visual repair on synthetic labels.
 * Never log the connection code, account details, or the provider's raw transcript.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const arg = key => process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : '';
const exe = path.resolve(arg('--exe') || process.env.DESK2D_EXE || '');
assert.ok(fs.statSync(exe).isFile(), 'Pass --exe pointing to an MCP desktop build');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-local-test-'));
const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, DESK2D_NO_TELEMETRY: '1' };
const app = spawn(exe, [], { windowsHide: true, stdio: 'ignore',
  env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' } });
let browser, page;
async function until(check, timeout = 30000) {
  const end = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(150);
  } while (Date.now() < end);
  throw new Error('Timed out: ' + String(check).slice(0, 100));
}
const ui = id => page.getByTestId('local-' + id);
async function checkComposer(label) {
  const bounds = await ui('chat').evaluate(panel => {
    const box = selector => panel.querySelector(selector).getBoundingClientRect();
    const { top, bottom, left, right } = panel.getBoundingClientRect();
    const inside = selector => {
      const rect = box(selector);
      return rect.width > 0 && rect.height > 0 && rect.top >= top - 1 && rect.bottom <= bottom + 1 &&
        rect.left >= left - 1 && rect.right <= right + 1;
    };
    return {
      send: inside('[data-testid=local-send]'),
      message: inside('[data-testid=local-message]'),
      model: inside('[data-testid=local-model]'),
      header: inside('header'),
      space: box('[role=log]').height >= 88,
    };
  });
  for (const [part, ok] of Object.entries(bounds)) assert.ok(ok, label + ': ' + part + ' not fully visible');
}
// Catch stale handshake timeouts on either cloned Windows socket.
let idle = Number(arg('--idle-ms') || 10500);
async function pair(check) {
  const child = spawn(exe, ['--mcp'], { windowsHide: true, env });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const line = await Promise.race([lines.next(), delay(15000, null, { ref: false })]);
    assert.ok(line?.value, 'Missing reply for ' + method);
    const msg = JSON.parse(line.value);
    assert.equal(msg.id, id);
    return msg;
  }
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  const tool = async (name, args) => {
    const reply = await call(name, args);
    assert.ok(!reply.error && !reply.result.isError, name + ' failed');
    return JSON.parse(reply.result.content[0].text).data;
  };
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    await ui('share').click();
    const code = (await ui('code').inputValue()).match(/\d+:[a-f0-9]{32}/)?.[0];
    assert.ok(code);
    const bad = await call('cad_attach_window', { code: 'invalid' });
    assert.equal(bad.result.isError, true);
    assert.ok((await call('cad_get_ui_context')).error, 'Must not fall back to another window');
    const attached = await call('cad_attach_window', { code });
    assert.equal(attached.result.isError, false);
    await ui('code').waitFor({ state: 'hidden' });
    if (idle) { await delay(idle); idle = 0; }
    await tool('cad_get_ui_context');
    await check(tool, call);
    await ui('stop').click();
    await ui('send').waitFor();
    assert.ok((await call('cad_get_ui_context')).error, 'Must disconnect without fallback');
  } finally { child.stdin.end(); }
}
try {
  const portFile = path.join(profile, 'EBWebView', 'DevToolsActivePort');
  await until(() => fs.existsSync(portFile));
  const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
  page = await until(() => browser.contexts()[0]?.pages()[0]);
  page.setDefaultTimeout(12000);
  await page.getByTestId('ribbon-settings').click();
  assert.equal(await page.getByTestId('ribbon-ai').count(), 0);
  await page.getByTestId('settings-preview-features-toggle').check();
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await page.getByTestId('ribbon-ai').click();
  await ui('chat').waitFor();
  // Non-English labels include functions for per-client setup and status.
  await page.getByTestId('lang-toggle-btn').click();
  await page.getByTestId('lang-opt-da').click();
  await page.waitForFunction(() => document.documentElement.lang === 'da', null, { timeout: 10000 });
  const homeStrip = page.locator('.cad-ribbon-strip');
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.ok(await homeStrip.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1),
    'Danish Home ribbon clipped at laptop size');
  await ui('access').selectOption('full');
  const accessText = await ui('access-confirm').locator('p').innerText();
  assert.match(accessText, /^Fuld agentadgang/);
  assert.doesNotMatch(accessText, /Full Agent/);
  await ui('access-confirm').getByRole('button', { name: 'Annuller' }).click();
  assert.equal(await ui('access').inputValue(), 'drawing');
  await ui('chat').getByRole('button', { name: /Forbind ekstern AI/ }).click();
  const connectDialog = page.getByTestId('agent-connect-dialog');
  await connectDialog.locator('.agent-connect-body button').first().waitFor();
  await connectDialog.locator('.modal-header button').click();
  await page.getByTestId('lang-toggle-btn').click();
  await page.getByTestId('lang-opt-en').click();
  console.log('PASS Danish desktop connection dialog');
  // Exercise native folder operations directly in this isolated test profile.
  // Never send the temporary directory or its contents to a provider.
  const scope = path.join(profile, 'synthetic');
  fs.mkdirSync(scope);
  await page.evaluate(async folder => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    for (const readOnly of [true, false]) {
      const key = crypto.randomUUID().replace(/-/g, '');
      await invoke('local_start', { key, folder, readOnly });
      try {
        const save = (path, overwrite = false) => invoke('local_file', { key, op: 'mcp_write_file',
          args: { path, base64: btoa('synthetic'), overwrite } }).then(() => true, () => false);
        if (await save('../escaped.txt')) throw new Error('Folder boundary failed');
        if ((await save('test.txt')) === readOnly) throw new Error('Write permission mismatch');
        if (await save('test.txt', true)) throw new Error('Overwrite should fail');
      } finally { await invoke('local_end', { key }); }
    }
  }, scope);
  assert.equal(fs.readFileSync(path.join(scope, 'test.txt'), 'utf8'), 'synthetic');
  console.log('PASS native folder scope, read-only and overwrite refusal');
  await until(async () => (await ui('install').textContent()) !== '…');
  const originalSize = await page.evaluate(() => ({width: innerWidth, height: innerHeight}));
  await page.setViewportSize({ width: 1280, height: 800 });
  await checkComposer('Opening chat');
  assert.equal(await ui('chat').getByRole('combobox', { name: 'Model', exact: true }).count(), 1, 'Visible model menu');
  const model = ui('model');
  const catalog = await model.locator('option').evaluateAll(options => options.map(o => o.value));
  const listed = arg('--layout-model') || catalog.find(value => value && value !== '__manual__');
  if (listed) {
    assert.ok(catalog.includes(listed), 'Requested layout model missing from CLI catalog');
    await model.selectOption(listed);
    await ui('message').press('Escape');
    await page.getByTestId('ribbon-ai').click();
    assert.equal(await model.inputValue(), listed);
    console.log('PASS model catalog and saved selection');
  }
  await model.selectOption('__manual__');
  await ui('model-id').fill('synthetic-model');
  await model.selectOption('');
  assert.equal(await ui('model-id').count(), 0);
  assert.equal(await model.inputValue(), '');
  await ui('settings').click();
  await checkComposer('Settings');
  assert.equal(await ui('playback-mode').inputValue(), 'live');
  await ui('playback-mode').selectOption('silent');
  assert.ok(await ui('follow').isDisabled());
  await ui('playback-mode').selectOption('demo');
  await ui('follow').check();
  await ui('follow').uncheck();
  await ui('playback-mode').selectOption('live');
  await ui('settings').click();
  if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') });
  assert.equal(await ui('access').inputValue(), 'drawing');
  const message = ui('message');
  const thumbnail = ui('chat').locator('.local-attachment img');
  const paste = (kind, width = 64) => message.evaluate((el, { kind, width }) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'plain text');
    if (kind !== 'text') {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = 30;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, 30);
      ctx.strokeRect(4, 4, width - 8, 22);
      const data = atob(canvas.toDataURL().split(',')[1]);
      const bytes = Uint8Array.from(data, c => c.charCodeAt(0));
      clipboardData.items.add(new File([bytes], 'clip.png', { type: kind }));
    }
    return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, { kind, width });
  await message.fill('Keep this draft');
  assert.equal(await paste('text'), true);
  assert.equal(await paste('image/png'), false);
  await until(() => thumbnail.evaluate(img => img.naturalWidth === 64));
  const tabs = page.locator('.cad-doc-tabs .doc-tab');
  const original = await tabs.evaluateAll(items => items.findIndex(tab => tab.classList.contains('active')));
  assert.ok(original >= 0);
  await page.locator('.doc-tab-add:not(.doc-tab-menu-btn)').click();
  await until(async () => !(await tabs.nth(original).evaluate(tab => tab.classList.contains('active'))));
  assert.equal(await message.inputValue(), '');
  assert.equal(await thumbnail.count(), 0);
  await ui('drawings').click();
  const drawingPicker = ui('drawing-list');
  await drawingPicker.getByRole('button', { name: /^(All|Alle)$/ }).click();
  assert.equal(await drawingPicker.locator('input:checked').count(), await tabs.count());
  if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') + '-drawings.png' });
  await drawingPicker.getByRole('button', { name: /^(Apply|Anvend)$/ }).click();
  await message.fill('Second document only');
  const excerpt = ui('chat').locator('details textarea');
  await ui('reference').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Reference B') });
  await ui('chat').locator('.local-excerpt summary').click();
  await excerpt.waitFor();
  await tabs.nth(original).click();
  assert.equal(await message.inputValue(), 'Keep this draft');
  assert.equal(await thumbnail.count(), 1);
  assert.equal(await excerpt.count(), 0);
  await tabs.last().click();
  assert.equal(await message.inputValue(), 'Second document only');
  assert.equal(await thumbnail.count(), 0);
  assert.match(await excerpt.inputValue(), /Reference B/);
  await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
  await tabs.nth(original).click();
  await tabs.last().click();
  assert.equal(await message.inputValue(), '');
  assert.equal(await excerpt.count(), 0);
  await ui('drawings').click();
  await drawingPicker.getByRole('button', { name: /^(Separate chats|Adskil chats)$/ }).click();
  await tabs.last().locator('.doc-tab-close').click();
  assert.equal(await message.inputValue(), 'Keep this draft');
  assert.equal(await thumbnail.count(), 1);
  console.log('PASS isolated per-document drafts, attachments and New chat');
  for (const [width, height] of [[1280,720],[1366,768],[1600,900],[1920,1080],[1280,800]]) {
    await page.setViewportSize({ width, height });
    await checkComposer('Image ' + width + 'x' + height);
  }
  if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') + '-paste.png' });
  assert.equal(await paste('image/png', 2200), false);
  await until(() => thumbnail.evaluate(img => img.naturalWidth === 1100));
  assert.equal(await paste('image/gif'), false);
  await ui('chat').getByRole('alert').waitFor();
  assert.equal(await thumbnail.evaluate(img => img.naturalWidth), 1100);
  await message.fill('');
  assert.ok(await ui('send').isEnabled(), 'Pasted image alone can be sent');
  await thumbnail.click();
  const preview = ui('chat').locator('dialog.local-image-preview');
  await preview.waitFor();
  assert.match(await preview.innerText(), /1100 × /);
  assert.ok((await preview.locator('img').boundingBox()).width > 800);
  await preview.getByRole('button', { name: '100 %' }).click();
  assert.equal((await preview.locator('img').boundingBox()).width, 1100);
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'hidden' });
  assert.ok(await thumbnail.isVisible());
  await ui('remove-image').click();
  await thumbnail.waitFor({ state: 'detached' });
  assert.ok(await ui('send').isDisabled(), 'Empty message remains disabled');
  await message.fill('Keep this draft');
  if (process.argv.includes('--local-clipboard-image')) {
    // Explicit local-only check. Never screenshot, log, or send the clipboard contents.
    assert.ok(!arg('--providers') && !arg('--web') && !arg('--full') && !arg('--guide') && !arg('--layout-model'));
    await message.press('Control+v');
    await until(() => thumbnail.evaluate(img => img.naturalWidth > 0));
    await ui('remove-image').click();
    await thumbnail.waitFor({ state: 'detached' });
    console.log('PASS native Ctrl+V image and removal');
  }
  assert.equal(await message.inputValue(), 'Keep this draft');
  await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
  console.log('PASS paste image, replace, downscale, invalid format, remove, preserve text');
  await ui('access').selectOption('web');
  await ui('access-confirm').waitFor();
  await ui('access-save').click();
  await ui('access').selectOption('drawing');
  await ui('message').fill('Search for a datasheet online');
  await ui('send').click();
  await ui('escalate').waitFor();
  assert.equal(await ui('stop').count(), 0);
  await ui('message').fill('');
  await ui('settings').click();
  await ui('library').click();
  await page.getByTestId('library-files').setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from('Test profile') });
  await page.getByTestId('library-attach').click();
  assert.match(await ui('chat').locator('details textarea').inputValue(), /Test profile/);
  await ui('chat').locator('.local-excerpt summary').click();
  await ui('chat').locator('.local-excerpt').getByRole('button', {name:/^(Remove|Fjern)$/}).click();
  await ui('new-profile').click();
  await ui('profile-name').fill('Example');
  await ui('profile-layer').fill('SAMPLE_DIMS');
  await ui('profile-editor').getByText('ISO 129-1', { exact: true }).click();
  await ui('profile-editor').getByLabel(/Preferred units|Foretrukne enheder/).selectOption('mm');
  if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') + '-profile.png' });
  await ui('profile-save').click();
  await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
  assert.equal(await ui('profile').inputValue(), 'Example');
  assert.match(await ui('chat').innerText(), /ISO 129-1 · SAMPLE_DIMS · mm/);
  await ui('message').press('Escape');
  await page.getByTestId('ribbon-ai').click();
  assert.equal(await ui('profile').inputValue(), 'Example');
  await ui('guide').click();
  await ui('guide-name').fill('CIRCLE');
  await ui('guide-demo').click();
  const guide = page.getByTestId('agent-guide');
  await guide.locator('img').waitFor();
  await until(() => guide.locator('img').evaluate(el => el.naturalWidth > 0));
  await page.locator('.agent-pointer').waitFor();
  if (arg('--panel-shot')) await guide.screenshot({ path: arg('--panel-shot') + '-guide.png' });
  await guide.getByRole('button', { name: /Next|Næste/ }).click();
  assert.match(await guide.innerText(), /2\/2/);
  await guide.getByRole('button', { name: /Close|Luk/ }).click();
  await ui('guide-prepare').click();
  await until(async () => await page.getByTestId('cli-input').inputValue() === 'CIRCLE');
  await page.getByTestId('cli-input').press('Escape');
  await ui('guide').click();
  console.log('PASS access confirmation, saved profile, guided demonstration, spotlight and command bar');
  await pair(async (tool, call) => {
    await tool('cad_new_drawing', { name: 'Synthetic' });
    await tool('cad_add_entities', { entities: [{ type: 'rect', x: 0, y: 0, width: 40, height: 20 }] });
    assert.equal((await tool('cad_inspect_summary')).entityCount, 1);
    const { camera, draftingProfile: preferences } = await tool('cad_get_ui_context');
    assert.ok(camera.zoom * 40 > 200, 'First 40 mm part should be visible without manual zoom');
    assert.equal(preferences.layer, 'SAMPLE_DIMS');
    assert.equal(preferences.units, 'mm');
    assert.deepEqual(preferences.standards, ['ISO 129-1']);
    assert.equal((await tool('cad_nest', { sheetWidth: 200, sheetHeight: 100 })).placedCount, 1);
    assert.equal((await tool('cad_split_parts')).parts.length, 1);
    assert.ok((await call('cad_save_or_export', { path: 'blocked.dxf', format: 'dxf' })).result.isError);
    const { total } = await tool('cad_commands');
    await tool('cad_render_preview');
    await tool('cad_inspect_summary', { visualReview: 'clear' });
    assert.equal((await tool('cad_auto_dimension')).added, 2);
    assert.equal((await tool('cad_query_entities', { layer: 'SAMPLE_DIMS' })).entities.length, 2);
    const confirm = () => call('cad_inspect_summary', { visualReview: 'clear' });
    assert.ok((await confirm()).error);
    await tool('cad_render_preview', { bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 } });
    assert.ok((await confirm()).error);
    console.log('PASS paired drawing, stop, preview, scoped files, commands', total);
  });
  await ui('layout-warning').waitFor();
  assert.match(await ui('layout-warning').innerText(), /missing|mangler/i);
  await checkComposer('Layout warning');
  const activity = ui('chat').locator('details.local-activity').last();
  assert.equal(await activity.evaluate(el => el.open), false);
  await activity.locator('summary').click();
  assert.ok(await activity.locator('[data-role=action]').first().isVisible());
  await activity.locator('summary').click();
  if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') + '-warning.png' });
  await ui('layout-warning').getByRole('button').click();
  assert.match(await message.inputValue(), /overlap/);
  await message.fill('');
  await pair(async (tool, call) => {
    const full = await call('cad_render_preview', { width: 1800, height: 1200, showGrid: false, showAxes: false, showScaleBar: false });
    const png = full.result.content.find(c => c.mimeType === 'image/png');
    assert.ok(png?.data);
    if (arg('--panel-shot')) fs.writeFileSync(arg('--panel-shot') + '-drawing.png', Buffer.from(png.data, 'base64'));
    await tool('cad_inspect_summary', { visualReview: 'issues' });
  });
  await ui('layout-warning').waitFor();
  assert.match(await ui('layout-warning').innerText(), /issues|problemer/i);
  await pair(async tool => {
    await tool('cad_render_preview');
    await tool('cad_inspect_summary', { visualReview: 'clear' });
  });
  await ui('layout-warning').waitFor({ state: 'detached' });
  console.log('PASS visual review, full PNG required, unresolved issues and fresh review');
  const undo = ui('chat').getByRole('button', { name: /^(Undo|Fortryd)$/ });
  await undo.click();
  await pair(async tool => assert.equal((await tool('cad_inspect_summary')).entityCount, 1));
  await page.getByTestId('ribbon-undo').click();
  await pair(async tool => assert.equal((await tool('cad_inspect_summary')).entityCount, 0));
  console.log('PASS native undo + re-pair');
  await pair(async tool => {
    await ui('live').waitFor();
    const clock = await ui('clock').innerText();
    await until(async () => await ui('clock').innerText() !== clock, 3000);
    await ui('chat').getByRole('button', { name: /Hide chat|Skjul chat/ }).click();
    await ui('chat').waitFor({ state: 'detached' });
    await ui('reopen').waitFor();
    const paths = Array.from({ length: 60 }, (_, i) => [i, 0, i, 8 + (i % 7)]);
    await tool('cad_add_entities', { entities: [{ type: 'paths', paths }] });
    await ui('playback').waitFor({ timeout: 2000 });
    assert.equal((await tool('cad_inspect_summary')).entityCount, 60, 'All geometry committed during playback');
    if (arg('--panel-shot')) await page.screenshot({ path: arg('--panel-shot') + '-live.png' });
    await ui('skip').click();
    await ui('playback').waitFor({ state: 'detached' });
    await ui('reopen').click();
    assert.ok(await ui('stop').isVisible());
    assert.match(await ui('progress').innerText(), /\+60/);
    await tool('cad_new_drawing', { name: 'Synthetic' });
  });
  await ui('live').waitFor({ state: 'detached' });
  assert.match(await ui('progress').innerText(), /Stopped|Stoppet/);
  console.log('PASS live clock, hidden chat, progressive reveal, atomic geometry, skip, reopen, stop');
  await pair(async (tool, call) => {
    const edited = await call('cad_add_entities', { preview: true, entities: [
      { type: 'paths', paths: [[0, 0, 40, 0, 40, 20, 0, 20, 0, 0], [0, 0, 40, 20]] },
      { type: 'dimension', dimType: 'vertical', p1: [40, 0], p2: { x: 40, y: 20 } },
    ] });
    assert.ok(edited.result.content.some(c => c.mimeType === 'image/png' && c.data));
    assert.equal((await tool('cad_inspect_summary')).entityCount, 3);
    assert.ok(!(await call('cad_inspect_summary', { visualReview: 'clear' })).error);
    await tool('cad_add_entities', { entities: [{ type: 'circle', center: { x: 10, y: 12 }, radius: 2 }] });
    assert.ok((await call('cad_inspect_summary', { visualReview: 'clear' })).error);
  });
  await ui('layout-warning').waitFor();
  await pair(async tool => { await tool('cad_new_drawing', { name: 'Synthetic' }); });
  console.log('PASS sketch strokes, inline preview and review invalidation');
  await pair(async tool => {
    const rect = { type: 'rect', x: 0, y: 0, width: 40, height: 20 };
    await tool('cad_add_entities', { entities: [rect, rect] });
    assert.equal((await tool('cad_inspect_summary')).entityCount, 2);
  });
  const cli = page.getByTestId('cli-input');
  for (const command of ['OVERKILL', 'ALL', '']) {
    // Playwright fill('') sends Delete. Press only Enter for a repeat.
    if (command) await cli.fill(command);
    await cli.press('Enter');
  }
  await cli.press('Escape');
  await pair(async tool => {
    assert.equal((await tool('cad_inspect_summary')).entityCount, 1, 'Keep one rectangle after cleanup and re-selection');
    await tool('cad_new_drawing', { name: 'Synthetic' });
  });
  console.log('PASS OVERKILL, ALL and Enter preserve one rectangle');
  await ui('profile').selectOption('');
  if (arg('--layout-model')) {
    const target = arg('--layout-model');
    assert.equal(await ui('client').inputValue(), 'codex');
    await model.selectOption(target);
    await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
    const capture = async (call, label) => {
      if (!arg('--panel-shot')) return;
      const preview = await call('cad_render_preview', { width: 900, height: 600, showGrid: false, showAxes: false, showScaleBar: false });
      const image = preview.result.content.find(c => c.mimeType === 'image/png');
      fs.writeFileSync(arg('--panel-shot') + '-' + label + '.png', Buffer.from(image.data, 'base64'));
    };
    let original;
    await pair(async (tool, call) => {
      await tool('cad_add_entities', { entities: [
        { type: 'rect', x: 0, y: 0, width: 70, height: 40 },
        { type: 'text', position: { x: 5, y: 50 }, text: 'TOP VIEW', height: 4 },
        { type: 'text', position: { x: 5, y: 50 }, text: 'PLATE A', height: 4 },
        { type: 'dimension', dimType: 'linear', p1: {x: 0, y: 0}, p2: {x: 70, y: 0}, textPos: {x: 35, y: -15} },
      ] });
      original = (await tool('cad_query_entities')).entities.filter(e => e.type !== 'text').map(e => e.geometry);
      await capture(call, 'before');
    });
    await ui('layout-warning').waitFor();
    assert.equal(await model.inputValue(), target);
    await message.fill('Ret tekstoverlappet i den aktuelle tegning ved kun at flytte en af de to tekster. Begge skal være læselige over rektanglet med mindst 10 mm mellem grundlinjerne. Bevar ordlyd, teksthøjde, geometri og mål. Gem ingen filer. Svar kort.');
    await ui('send').click();
    await ui('stop').waitFor();
    await until(async () => await ui('send').isVisible(), 150000);
    await ui('chat').locator('[data-role=agent]').last().waitFor();
    if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') + '-reply.png' });
    const clipped = await ui('chat').locator('[data-role=agent]').last().evaluate(reply =>
      Math.round(reply.getBoundingClientRect().bottom - reply.closest('[role=log]').getBoundingClientRect().bottom));
    const reviewed = !(await ui('chat').getByRole('alert').count());
    const replied = await ui('chat').locator('[data-role=agent]').count();
    await pair(async (tool, call) => {
      await capture(call, 'after');
      const { entities } = await tool('cad_query_entities');
      assert.deepEqual(entities.filter(e => e.type !== 'text').map(e => e.geometry), original);
      const labels = entities.filter(e => e.type === 'text').map(e => e.geometry);
      assert.deepEqual(labels.map(e => e.text).sort(), ['PLATE A','TOP VIEW']);
      assert.ok(labels.every(e => e.height === 4 && e.position.y > 40));
      assert.ok(Math.abs(labels[0].position.y - labels[1].position.y) >= 10, 'Text overlap not resolved');
    });
    assert.ok(replied && reviewed, 'Missing reply or visual review, or unresolved issues');
    assert.ok(clipped <= 1, 'Last line of final reply clipped by ' + clipped + 'px');
    console.log('PASS real Codex layout repair and confirmed visual review', target);
    await pair(async tool => { await tool('cad_new_drawing', { name: 'Synthetic' }); });
  }
  await page.setViewportSize(originalSize);
  for (const provider of ['codex', 'claude', 'antigravity']) {
    if (await ui('client').inputValue() !== provider) await ui('client').selectOption(provider);
    await until(async () => (await ui('install').textContent()) !== '…');
    console.log(provider, await ui('install').textContent());
    if (arg('--guide').split(',').includes(provider)) {
      await ui('guide').click();
      await ui('message').fill('Demonstrate CIRCLE in the guide. Call cad_start_command with name CIRCLE and mode demo. No edits. Reply briefly.');
      await ui('send').click();
      await ui('stop').waitFor();
      await until(async () => {
        if (await ui('send').isVisible()) return true;
        const permission = ui('chat').getByRole('alert');
        if (await permission.isVisible() && /cad_(get_ui_context|commands|start_command)/.test(await permission.innerText()))
          await permission.getByRole('button', { name: /^(Allow|Tillad)$/ }).click();
      }, 120000);
      assert.ok(await guide.locator('img').isVisible(), 'Expected guided CAD demonstration');
      await guide.getByRole('button', { name: /Close|Luk/ }).click();
      await ui('guide').click();
      await pair(async tool => assert.equal((await tool('cad_inspect_summary')).entityCount, 0));
      console.log('PASS real guide without edits', provider);
      await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
    }
    if (arg('--full').split(',').includes(provider)) {
      await ui('access').selectOption('full');
      await ui('access-confirm').getByRole('button', { name: /This chat|Denne chat/ }).click();
      assert.equal(await ui('access').inputValue(), 'full');
      await ui('message').fill('Use only the supplied drawing MCP cad_get_ui_context to check this synthetic drawing. Do not edit, browse or read files. Reply OK.');
      await ui('send').click();
      await ui('stop').waitFor();
      await until(async () => {
        if (await ui('send').isVisible()) return true;
        const permission = ui('chat').getByRole('alert');
        if (await permission.isVisible() && /cad_get_ui_context/.test(await permission.innerText()))
          await permission.getByRole('button', { name: /^(Allow|Tillad)$/ }).click();
      }, 120000);
      const n = await ui('chat').locator('[data-role=action]').count();
      const answered = await ui('chat').locator('[data-role=agent]').count();
      console.log(provider, 'Full events', n, 'answers', answered, 'errors', await ui('chat').getByRole('alert').count());
      if (!n || !answered || await ui('chat').getByRole('alert').count()) process.exitCode = 1;
      await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
      assert.equal(await ui('access').inputValue(), 'drawing');
    }
    if (arg('--web').split(',').includes(provider)) {
      await ui('message').fill('Search the web for the official IANA page on Example Domains. Cite the source as a clickable https Markdown link. Use web search, not prior knowledge. Do not open files, make edits or run commands.');
      await ui('send').click();
      await ui('once').click();
      await ui('stop').waitFor();
      await until(async () => {
        if (await ui('send').isVisible()) return true;
        const permission = ui('chat').getByRole('alert');
        if (await permission.isVisible() && /search_web|search web|web search|iana\.org/i.test(await permission.innerText()))
          await permission.getByRole('button', { name: /^(Allow|Tillad)$/ }).click();
      }, 120000);
      if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') + '-' + provider + '.png' });
      const link = await ui('chat').locator('.agent-link[title^="https://iana.org/"], .agent-link[title^="https://www.iana.org/"]').count();
      const search = await ui('chat').locator('[data-role=action]').filter({ hasText: /^(Codex|Claude|Antigravity) · Web/i }).count();
      console.log(provider, 'Web events', search, 'direct IANA links', link, 'total links', await ui('chat').locator('.agent-link').count(), 'errors', await ui('chat').getByRole('alert').count());
      if (!link || !search || await ui('access').inputValue() !== 'drawing') process.exitCode = 1;
    }
    if (!arg('--providers').split(',').includes(provider)) continue;
    try {
        await ui('chat').getByRole('button', { name: /^(New chat|Ny chat)$/ }).click();
      const withImage = process.argv.includes('--image');
      if (withImage) {
        const png = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 480; canvas.height = 260;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(120, 130, 80, 0, Math.PI * 2); ctx.stroke();
          ctx.font = 'bold 54px Arial'; ctx.fillStyle = '#000'; ctx.fillText('R = 2', 245, 145);
          return canvas.toDataURL('image/png').split(',')[1];
        });
        await ui('chat').locator('input[type=file][accept^="image/"]').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
        await ui('chat').locator('img').waitFor();
      }
      const radius = withImage ? 'using the radius R labelled in the attached image' : 'radius 2';
      await ui('message').fill('Use drawing MCP to add exactly one circle at 10,10 ' + radius + ' with cad_add_entities to this current synthetic drawing. Do not save or open files. Verify with cad_inspect_summary. Reply with the entity count.');
      assert.match(await ui('message').inputValue(), /circle/);
      await ui('send').click();
      await ui('stop').waitFor();
      await until(async () => {
        if (await ui('send').isVisible()) return true;
        const permission = ui('chat').getByRole('alert');
        if (await permission.isVisible() && /cad_(get_ui_context|add_entities|inspect_summary)/.test(await permission.innerText())) {
          await permission.getByRole('button', { name: /^(Allow|Tillad)$/ }).click();
        }
      }, 120000);
      const n = await ui('chat').locator('[data-role=action]').count();
      const answered = await ui('chat').locator('[data-role=agent]').count();
      console.log(provider, 'CAD events', n, 'answers', answered, 'errors', await ui('chat').getByRole('alert').count());
      if (!(await undo.isEnabled()) || !answered || await ui('chat').getByRole('alert').count()) {
        const actions = await ui('chat').locator('[data-role=action]').allTextContents();
        console.log('CAD tools', actions.filter(v => /^cad_\w+…$/.test(v)));
        const alert = await ui('chat').getByRole('alert').allTextContents();
        console.log('Status', alert.map(v => v.replace(/\d+:[a-f0-9]{32}/gi, '[hidden]').slice(0, 130)));
        console.log('CAD summaries', actions.filter(v => !v.startsWith('cad_') && !/[\\/]/.test(v)).map(v => v.slice(0,120)));
      }
      assert.ok(n > 0 && answered > 0 && await undo.isEnabled() && !await ui('chat').getByRole('alert').count(), 'Expected a visible edit and answer');
      await pair(async tool => {
        assert.equal((await tool('cad_inspect_summary')).entityCount, 1);
        const { entities } = await tool('cad_query_entities', { type: 'circle' });
        assert.deepEqual(entities[0]?.geometry, { center: { x: 10, y: 10 }, radius: 2 });
      });
      await undo.click();
      await pair(async tool => assert.equal((await tool('cad_inspect_summary')).entityCount, 0));
      console.log('PASS real client', provider);
    } catch (e) {
      if (await ui('stop').isVisible()) await ui('stop').click();
      if (await undo.isEnabled()) await undo.click();
      console.error('FAIL', provider, e.message.slice(0, 180));
      process.exitCode = 1;
    }
  }
  await ui('message').press('Escape');
  await ui('chat').waitFor({ state: 'hidden' });
} catch (e) {
  console.error(e.message.slice(0, 400), e.stack.split('\n').filter(l => l.includes('11-local-chat')).at(-1));
  if (page) console.error('Visible dialogs', await page.getByRole('dialog').count(), 'alerts', await ui('chat').getByRole('alert').count());
  process.exitCode = 1;
} finally {
  await browser?.close();
  app.kill();
  await delay(800);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
