// Query the packaged stdio server without opening a GUI or starting an AI client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { uniqueNames } from './release-catalog.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('../src-tauri/mcp-manifest.json', import.meta.url), 'utf8'));

// The manifest is verified against the live tool and prompt definitions by mcpManifest.test.ts.
export function checkInventory(label, actual, expected) {
  assert(Array.isArray(actual), label + ': missing list');
  if (expected.length === 0) return assert.deepEqual(actual, [], label + ': unexpected entries');
  const expectedNames = uniqueNames(expected, label);
  const actualNames = actual.length ? uniqueNames(actual, label) : new Set();
  assert.deepEqual(actualNames, expectedNames, label + ': missing ' +
    [...expectedNames].filter(n => !actualNames.has(n)) + ', unexpected ' +
    [...actualNames].filter(n => !expectedNames.has(n)));
  const byName = new Map(actual.map(row => [row.name, row]));
  for (const row of expected) assert.deepEqual(byName.get(row.name), row, label + ': stale definition for ' + row.name);
}

export function verifyPackage(exe, channel) {
  assert(['nsis', 'msi', 'msix'].includes(channel), 'Expected nsis, msi or msix');
  const enabled = channel === 'nsis';
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: manifest.defaultProtocolVersion, capabilities: {}, clientInfo: { name: 'release-check', version } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'prompts/list' },
  ].map(item => JSON.stringify(item)).join('\n') + '\n';
  const { status, error, stdout } = spawnSync(exe, ['--mcp'], {
    input, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  });
  if (error) throw error;
  assert.equal(status, 0, 'MCP process failed');
  const replies = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  function result(id) {
    const matches = replies.filter(r => r.id === id);
    assert.equal(matches.length, 1, channel + ': expected one reply to ' + id);
    assert(matches[0].result && !matches[0].error && !matches[0].result.nextCursor, 'Invalid or incomplete MCP response');
    return matches[0].result;
  }
  assert.deepEqual(result(1).serverInfo, { name: manifest.serverInfo.name, version });
  checkInventory(channel + ' tools', result(2).tools, enabled ? manifest.tools : []);
  checkInventory(channel + ' prompts', result(3).prompts, enabled ? manifest.prompts : []);
  console.log('[release]', channel, version, result(2).tools.length, 'tools,', result(3).prompts.length, 'prompts verified');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyPackage(process.argv[2], process.argv[3] ?? 'nsis');
}
