// Check the unpacked setup payload without opening a GUI or starting an AI client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const input = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'release-check', version } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
].map(item => JSON.stringify(item)).join('\n') + '\n';
const { status, error, stdout } = spawnSync(process.argv[2], ['--mcp'], {
  input, encoding: 'utf8', windowsHide: true, timeout: 30000,
});
if (error) throw error;
assert.equal(status, 0, 'MCP process failed');
const replies = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert.equal(replies.find(r => r.id === 1)?.result?.serverInfo?.version, version);
const tools = replies.find(r => r.id === 2)?.result?.tools ?? [];
for (const name of ['cad_attach_window', 'cad_list_files', 'cad_batch', 'cad_auto_dimension']) {
  assert.ok(tools.some(tool => tool.name === name), 'Missing ' + name);
}
console.log('Verified Windows setup MCP version', version, 'with', tools.length, 'tools');
