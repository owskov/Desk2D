import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const aliasMap = {
  '@geom': path.resolve(root, 'src/libs/geom'),
  '@core': path.resolve(root, 'src/libs/core'),
  '@dxf': path.resolve(root, 'src/libs/dxf'),
  '@dwg': path.resolve(root, 'src/libs/dwg'),
  '@export': path.resolve(root, 'src/libs/export'),
  '@renderer': path.resolve(root, 'src/libs/renderer'),
  '@parametric': path.resolve(root, 'src/libs/parametric'),
  '@scripting': path.resolve(root, 'src/libs/scripting'),
  '@agent': path.resolve(root, 'src/libs/agent'),
  '@cam': path.resolve(root, 'src/libs/cam'),
  '@niche': path.resolve(root, 'src/libs/niche'),
  '@engine': path.resolve(root, 'src/engine'),
  '@components': path.resolve(root, 'src/components'),
};

const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  minify: false,
  define: {
    __FREE2DCAD_ENABLE_AI__: 'true',
    __DESK2D_ENABLE_MCP__: 'true',
    __FREE2DCAD_TEST_HOOKS__: 'false',
    __FREE2DCAD_MUTANT_HARNESS__: 'false',
  },
  alias: aliasMap,
  plugins: [{
    name: 'js-macro-bootstrap',
    setup(plugin) {
      // Match Vite's ?raw import when the shared scripting code is bundled for Node.
      plugin.onLoad({ filter: /[\\/]jsMacroFrame\.js$/ }, ({ path: file, suffix }) => {
        if (suffix === '?raw') return { contents: fs.readFileSync(file, 'utf8'), loader: 'text' };
      });
    },
  }],
  // Keep LibreDWG WASM external so Node resolves `node_modules/@mlightcad/libredwg-web/wasm` cleanly
  external: ['@mlightcad/libredwg-web'],
  logLevel: 'info',
};

function resolveOutDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (arg.startsWith('--out-dir=')) {
      const val = arg.slice('--out-dir='.length);
      if (val) return path.resolve(val);
    }
  }
  return path.resolve(root, 'dist-agent');
}

async function main() {
  const outDir = resolveOutDir(process.argv.slice(2));
  await Promise.all([
    build({
      ...commonOptions,
      entryPoints: [path.resolve(root, 'mcp-server/server.ts')],
      outfile: path.join(outDir, 'mcp-server.mjs'),
    }),
    build({
      ...commonOptions,
      entryPoints: [path.resolve(root, 'cli/free2dcad-cli.ts')],
      outfile: path.join(outDir, 'free2dcad-cli.mjs'),
    }),
  ]);
  console.log(`[build-agent-bins] Built ${path.join(outDir, 'mcp-server.mjs')} and ${path.join(outDir, 'free2dcad-cli.mjs')}`);
}

main().catch((err) => {
  console.error('[build-agent-bins] Failed:', err);
  process.exit(1);
});
