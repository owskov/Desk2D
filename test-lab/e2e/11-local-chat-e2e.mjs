/**
 * Native WebView2 + stdio, synthetic geometry only. Provider runs are explicit opt-ins:
 * --providers codex,claude,antigravity sends a synthetic prompt via the installed clients.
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
  await page.getByTestId('ribbon-ai').click();
  await ui('chat').waitFor();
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
  if (arg('--panel-shot')) await ui('chat').screenshot({ path: arg('--panel-shot') });
  await pair(async (tool, call) => {
    await tool('cad_new_drawing', { name: 'Synthetic' });
    await tool('cad_add_entities', { entities: [{ type: 'rect', x: 0, y: 0, width: 40, height: 20 }] });
    assert.equal((await tool('cad_inspect_summary')).entityCount, 1);
    assert.equal((await tool('cad_nest', { sheetWidth: 200, sheetHeight: 100 })).placedCount, 1);
    assert.equal((await tool('cad_split_parts')).parts.length, 1);
    assert.ok((await call('cad_save_or_export', { path: 'blocked.dxf', format: 'dxf' })).result.isError);
    const { total } = await tool('cad_commands');
    console.log('PASS paired drawing, stop, preview, scoped files, commands', total);
  });
  const undo = ui('chat').getByRole('button', { name: /^(Undo|Fortryd)$/ });
  await undo.click();
  await pair(async tool => assert.equal((await tool('cad_inspect_summary')).entityCount, 0));
  console.log('PASS native undo + re-pair');
  for (const provider of ['codex', 'claude', 'antigravity']) {
    if (await ui('client').inputValue() !== provider) await ui('client').selectOption(provider);
    await until(async () => (await ui('install').textContent()) !== '…');
    console.log(provider, await ui('install').textContent());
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
        await ui('chat').locator('input[type=file]').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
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
