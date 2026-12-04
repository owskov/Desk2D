import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Stamps `sw.js` in the resolved build output directory with:
 * 1) The exact build-time precache manifest of all built `.js`/`.css` assets in `assets/` (eliminating
 *    fragile runtime regex scraping of JS string literals like `"./sw.js"`!).
 * 2) A content-derived cache version (SHA-256 of built `index.html` + asset list + `sw.js`) so every
 *    production build gets its own offline cache and purges superseded hashed assets on activation.
 */
function stampSwCacheVersion(): Plugin {
  let outDir = 'dist';
  let rootDir = __dirname;
  return {
    name: 'stamp-sw-cache-version',
    apply: 'build',
    configResolved(config) {
      rootDir = config.root;
      outDir = config.build.outDir;
    },
    closeBundle() {
      const resolvedOut = path.isAbsolute(outDir) ? outDir : path.resolve(rootDir, outDir);
      const swPath = path.join(resolvedOut, 'sw.js');
      const indexPath = path.join(resolvedOut, 'index.html');
      if (!fs.existsSync(swPath) || !fs.existsSync(indexPath)) return;
      const indexHtml = fs.readFileSync(indexPath, 'utf8');
      let swSrc = fs.readFileSync(swPath, 'utf8');

      // Enumerate all built JS & CSS chunks under `assets/` deterministically
      const assetsDir = path.join(resolvedOut, 'assets');
      const builtAssets: string[] = [];
      if (fs.existsSync(assetsDir)) {
        for (const entry of fs.readdirSync(assetsDir).sort()) {
          if (entry.endsWith('.js') || entry.endsWith('.css')) {
            builtAssets.push(`./assets/${entry}`);
          }
        }
      }
      if (swSrc.includes('__FREE2DCAD_BUILD_ASSETS__')) {
        swSrc = swSrc.replace(/'__FREE2DCAD_BUILD_ASSETS__'/g, JSON.stringify(builtAssets));
      }

      if (swSrc.includes('__FREE2DCAD_SW_VERSION__')) {
        const hash = crypto
          .createHash('sha256')
          .update(indexHtml)
          .update('\n')
          .update(builtAssets.join('\n'))
          .update('\n')
          .update(swSrc)
          .digest('hex')
          .slice(0, 12);
        swSrc = swSrc.replace(/__FREE2DCAD_SW_VERSION__/g, `v3-${hash}`);
      }
      fs.writeFileSync(swPath, swSrc, 'utf8');
    },
  };
}

/**
 * When `VITE_ENABLE_AI` is not `'true'` (default v1 build), swaps `AiAssistantPanel` for a tiny no-op stub
 * so Rollup completely tree-shakes `AiAssistantPanel.tsx` and `src/libs/agent/` out of `dist/` while keeping
 * all v2 AI/MCP source files and Vitest unit tests 100% intact in git.
 */
function gateAiPanelForV1(enableAi: boolean): Plugin {
  const stubPath = path.resolve(__dirname, 'src/components/AiAssistantPanelStub.tsx');
  return {
    name: 'gate-ai-panel-v1',
    enforce: 'pre',
    resolveId(source) {
      if (enableAi || process.env.VITEST) return null;
      const norm = source.replace(/\\/g, '/');
      if (
        norm === './components/AiAssistantPanel' ||
        norm === './components/AiAssistantPanel.tsx' ||
        norm.endsWith('/src/components/AiAssistantPanel') ||
        norm.endsWith('/src/components/AiAssistantPanel.tsx')
      ) {
        return stubPath;
      }
      return null;
    },
  };
}

/**
 * When `VITE_ENABLE_AI === 'true'` (v2 local AI & Live Bridge build), extends `connect-src` inside
 * emitted `<outDir>/_headers` to permit loopback ports (`127.0.0.1`, `localhost`) while
 * keeping clean v1 (`public/_headers`) strictly `'self' data: blob:`.
 */
function transformV2Headers(enableAi: boolean): Plugin {
  let outDir = 'dist';
  let rootDir = __dirname;
  return {
    name: 'transform-v2-headers',
    apply: 'build',
    configResolved(config) {
      rootDir = config.root;
      outDir = config.build.outDir;
    },
    closeBundle() {
      if (!enableAi) return;
      const resolvedOut = path.isAbsolute(outDir) ? outDir : path.resolve(rootDir, outDir);
      const headersPath = path.join(resolvedOut, '_headers');
      if (!fs.existsSync(headersPath)) return;
      const src = fs.readFileSync(headersPath, 'utf8');
      const next = src.replace(
        /connect-src 'self' data: blob:;/g,
        "connect-src 'self' data: blob: http://127.0.0.1:* http://localhost:*;",
      );
      if (next !== src) {
        fs.writeFileSync(headersPath, next, 'utf8');
      }
    },
  };
}

const enableAiBuild = Boolean(process.env.VITEST) || process.env.VITE_ENABLE_AI === 'true';
const enableTestHooks = !process.env.VITEST && process.env.VITE_TEST_HOOKS === 'true';
const enableMutantHarness = !process.env.VITEST && process.env.VITE_MUTANT_HARNESS === 'true';
if (enableMutantHarness && !enableTestHooks) {
  throw new Error(
    'Build refused: VITE_MUTANT_HARNESS=true requires VITE_TEST_HOOKS=true so mutants can never compile into release artifacts.',
  );
}
const appVersion: string = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

export default defineConfig({
  base: './',
  define: {
    __FREE2DCAD_ENABLE_AI__: JSON.stringify(enableAiBuild),
    __FREE2DCAD_APP_VERSION__: JSON.stringify(appVersion),
    __FREE2DCAD_TEST_HOOKS__: JSON.stringify(enableTestHooks),
    __FREE2DCAD_MUTANT_HARNESS__: JSON.stringify(enableMutantHarness),
  },
  plugins: [gateAiPanelForV1(enableAiBuild), react(), stampSwCacheVersion(), transformV2Headers(enableAiBuild)],
  resolve: {
    alias: {
      '@geom': path.resolve(__dirname, 'src/libs/geom'),
      '@core': path.resolve(__dirname, 'src/libs/core'),
      '@dxf': path.resolve(__dirname, 'src/libs/dxf'),
      '@dwg': path.resolve(__dirname, 'src/libs/dwg'),
      '@export': path.resolve(__dirname, 'src/libs/export'),
      '@renderer': path.resolve(__dirname, 'src/libs/renderer'),
      '@parametric': path.resolve(__dirname, 'src/libs/parametric'),
      '@scripting': path.resolve(__dirname, 'src/libs/scripting'),
      '@agent': path.resolve(__dirname, 'src/libs/agent'),
      '@cam': path.resolve(__dirname, 'src/libs/cam'),
      '@niche': path.resolve(__dirname, 'src/libs/niche'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'mcp-server/**/*.test.ts'],
  },
});
