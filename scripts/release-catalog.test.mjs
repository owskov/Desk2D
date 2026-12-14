import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkProfile, readRegistry } from './release-catalog.mjs';
import { compareRegistry, inspectBundle } from './verify-release-frontend.mjs';
import { checkInventory } from './verify-windows-agent.mjs';

test('a new ordinary command or group is required even if gated out of the clean build by accident', async () => {
  const clean = await readRegistry(false, false);
  const full = await readRegistry(true, true);
  checkProfile('clean', clean, full);
  const commands = [...full.commands, { name: 'FUTURE' }];
  assert.throws(() => checkProfile('clean', clean, { ...full, commands }), /FUTURE/);
  const groups = [...full.groups, { id: 'later', tier: 'core' }];
  assert.throws(() => checkProfile('clean', clean, { ...full, groups }), /later/);
});

test('all native packages require AI, restricted to Preview', async () => {
  const desktop = await readRegistry(false, true);
  const browser = await readRegistry(false, false);
  checkProfile('agent', desktop, desktop);
  assert.throws(() => checkProfile('agent', browser, desktop), /AICHAT|AICONNECT/);
  const groups = desktop.groups.map(g => g.id === 'experimental_ai' ? { ...g, ownerApproved: true, l3TestLabVerified: true } : g);
  assert.throws(() => checkProfile('agent', { ...desktop, groups }, desktop), /experimental AI/);
});

test('only reachable code counts, including lazy chunks and buttons without a CLI command', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, content) => fs.writeFileSync(path.join(dir, file), content);
  const expected = {
    commands: [{ name: 'FUTURE', label: 'New tool', aliases: ['FT'], category: 'draw' }],
    groups: [{ id: 'new', tier: 'core', commands: ['FUTURE'], primaryCommands: ['FUTURE'], ribbonTabs: ['home'] }],
  };
  write('index.html', '<script type="module" src="./app.js"></script>');
  write('app.js', 'import("./chunk.js")');
  write('chunk.js', 'export default ' + JSON.stringify(expected));
  write('stale.js', 'render({cmd:"DIALOG"})');
  const verify = () => compareRegistry(inspectBundle(dir), expected, ['DIALOG']);
  assert.throws(verify, /DIALOG/);
  write('app.js', 'import("./chunk.js");render({cmd:"DIALOG"})');
  verify();
  write('chunk.js', 'export default ' + JSON.stringify(expected).replace('"FT"', '"OLD"'));
  assert.throws(verify, /FUTURE: changed aliases/);
  write('chunk.js', 'console.log("FUTURE")');
  assert.throws(verify, /Missing FUTURE/);
});

test('a new MCP tool or prompt is checked automatically, including its definition', () => {
  const first = { name: 'existing' };
  const future = { name: 'future', inputSchema: { type: 'object' } };
  const expected = [first, future];
  checkInventory('tools', [future, first], expected);
  assert.throws(() => checkInventory('tools', [], expected), /missing existing,future/);
  assert.throws(() => checkInventory('tools', [first], expected), /missing future/);
  assert.throws(() => checkInventory('tools', [first, first], expected), /duplicate/);
  assert.throws(() => checkInventory('tools', [first, { name: 'future' }], expected), /stale definition/);
  assert.throws(() => checkInventory('prompts', [first], []), /unexpected/);
  assert.throws(() => checkInventory('tools', undefined, []), /missing list/);
});
