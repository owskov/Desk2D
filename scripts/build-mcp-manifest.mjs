// Writes src-tauri/mcp-manifest.json: everything `desk2d --mcp` answers before a Desk2D window
// exists (server info, instructions, tool schemas, prompts). The Rust front embeds the file, so an
// AI app can list the tools without starting the app. Run after changing agent tools or prompts:
//
//   npm run build:mcp-manifest
//
// `src/libs/agent/mcpManifest.test.ts` fails when the committed file is out of date.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = (name) => path.resolve(root, 'src/libs', name);
const outFile = path.resolve(root, 'src-tauri/mcp-manifest.json');
const bundleFile = path.resolve(root, 'node_modules/.cache/desk2d/mcp-manifest-entry.mjs');

await build({
  stdin: {
    contents: "export { buildDesktopMcpManifest } from './src/libs/agent/mcpProtocol';",
    resolveDir: root,
    loader: 'ts',
  },
  outfile: bundleFile,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  logLevel: 'warning',
  define: {
    __FREE2DCAD_ENABLE_AI__: 'true',
    __DESK2D_ENABLE_MCP__: 'true',
    __FREE2DCAD_TEST_HOOKS__: 'false',
    __FREE2DCAD_MUTANT_HARNESS__: 'false',
  },
  alias: {
    '@geom': lib('geom'),
    '@core': lib('core'),
    '@dxf': lib('dxf'),
    '@dwg': lib('dwg'),
    '@export': lib('export'),
    '@renderer': lib('renderer'),
    '@parametric': lib('parametric'),
    '@scripting': lib('scripting'),
    '@agent': lib('agent'),
    '@cam': lib('cam'),
    '@niche': lib('niche'),
    '@engine': path.resolve(root, 'src/engine'),
    '@components': path.resolve(root, 'src/components'),
  },
  plugins: [{
    name: 'js-macro-bootstrap',
    setup(plugin) {
      plugin.onLoad({ filter: /[\\/]jsMacroFrame\.js$/ }, ({ path: file, suffix }) => {
        if (suffix === '?raw') return { contents: fs.readFileSync(file, 'utf8'), loader: 'text' };
      });
    },
  }],
  external: ['@mlightcad/libredwg-web'],
});

const { buildDesktopMcpManifest } = await import(pathToFileURL(bundleFile).href);
const manifest = buildDesktopMcpManifest();
const json = JSON.stringify(manifest, null, 2) + '\n';
if (process.argv.includes('--check')) {
  assert.deepEqual(JSON.parse(fs.readFileSync(outFile, 'utf8')), JSON.parse(json),
    'Stale MCP manifest. Run npm run release:sync');
} else if (!fs.existsSync(outFile) || fs.readFileSync(outFile, 'utf8').replaceAll('\r\n', '\n') !== json) {
  fs.writeFileSync(outFile, json, 'utf8');
}
console.log('[build-mcp-manifest]', path.relative(root, outFile), manifest.tools.length, 'tools,', manifest.prompts.length, 'prompts');
