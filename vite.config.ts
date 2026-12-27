import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { trimIdentityUiEntries } from './src/libs/core/uiCatalogTrim';

/**
 * Language chunks: every UI catalog except English (`src/locales/ui/<lang>.json`) and every F1 Help catalog
 * (`src/locales/help/<lang>.json`) is its own chunk, named `assets/locale-ui-<lang>-<hash>.js` /
 * `assets/locale-help-<lang>-<hash>.js`, so the Service Worker can tell them apart from the app's own chunks.
 */
const LOCALE_MODULE_RE = /\/src\/locales\/(ui|help)\/([a-z]{2})\.json$/;
const LOCALE_CHUNK_RE = /^locale-(ui|help)-([a-z]{2})-[A-Za-z0-9_-]+\.js$/;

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

      // Enumerate all built JS & CSS chunks under `assets/` deterministically. Language chunks are not precached
      // as a whole: the worker stores only the language in use (`LOCALE_ASSETS` in `public/sw.js`).
      const assetsDir = path.join(resolvedOut, 'assets');
      const builtAssets: string[] = [];
      const localeAssets: Record<string, string[]> = {};
      if (fs.existsSync(assetsDir)) {
        for (const entry of fs.readdirSync(assetsDir).sort()) {
          const locale = LOCALE_CHUNK_RE.exec(entry);
          if (locale) {
            (localeAssets[locale[2]] ??= []).push(`./assets/${entry}`);
          } else if (entry.endsWith('.js') || entry.endsWith('.css')) {
            builtAssets.push(`./assets/${entry}`);
          }
        }
      }
      if (swSrc.includes('__FREE2DCAD_BUILD_ASSETS__')) {
        swSrc = swSrc.replace(/'__FREE2DCAD_BUILD_ASSETS__'/g, JSON.stringify(builtAssets));
      }
      if (swSrc.includes('__DESK2D_LOCALE_ASSETS__')) {
        swSrc = swSrc.replace(/'__DESK2D_LOCALE_ASSETS__'/g, JSON.stringify(localeAssets));
      }

      // Same build ID as the page bundle, so a running page can tell when its Service Worker comes from another build.
      swSrc = swSrc.replace(/__DESK2D_BUILD_ID__/g, desk2dBuildId);

      if (swSrc.includes('__FREE2DCAD_SW_VERSION__')) {
        const hash = crypto
          .createHash('sha256')
          .update(indexHtml)
          .update('\n')
          .update(builtAssets.join('\n'))
          .update('\n')
          .update(JSON.stringify(localeAssets))
          .update('\n')
          .update(swSrc)
          .digest('hex')
          .slice(0, 12);
        swSrc = swSrc.replace(/__FREE2DCAD_SW_VERSION__/g, `v4-${hash}`);
      }
      fs.writeFileSync(swPath, swSrc, 'utf8');
    },
  };
}

/**
 * Catalog keys that only AI script help (AISCRIPT) uses. AISCRIPT is compiled out wherever the desktop-only
 * labels are (SCRIPT_AI_COMPILED in ScriptConsolePanel.tsx), so its texts leave those catalogs too. A key that
 * any other source file also contains stays, so shared labels such as "Save" keep their translation.
 */
function aiScriptOnlyKeys(): Set<string> {
  const src = path.resolve(__dirname, 'src');
  const own = path.join(src, 'components', 'ScriptAiAssist.tsx');
  const keys = new Set(
    [...fs.readFileSync(own, 'utf8').matchAll(/'((?:[^'\\\r\n]|\\.)+)'/g)].map((m) => m[1].replace(/\\(.)/g, '$1')),
  );
  for (const file of fs.readdirSync(src, { recursive: true }) as string[]) {
    const full = path.join(src, file);
    if (full === own || !/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const key of keys) if (text.includes(key)) keys.delete(key);
  }
  return keys;
}

/**
 * Production builds keep only the English UI entries that differ from their key (see `src/libs/core/uiCatalogTrim.ts`):
 * about 9,000 of the 10,000 entries only repeat the key, and `tUi`/`trUi` give the same text without them. Vitest
 * keeps the whole file, so catalog tests still see every key.
 */
function trimEnglishUiCatalog(): Plugin {
  return {
    name: 'trim-english-ui-catalog',
    enforce: 'pre',
    transform(source, id) {
      if (process.env.VITEST || !/\/src\/locales\/ui\/en\.json$/.test(id)) return null;
      return { code: JSON.stringify(trimIdentityUiEntries(JSON.parse(source) as Record<string, string>)), map: null };
    },
  };
}

/**
 * When `VITE_ENABLE_AI` is not `'true'` (default v1 build), swaps `AiAssistantPanel` for a tiny no-op stub
 * so Rollup completely tree-shakes `AiAssistantPanel.tsx` and `src/libs/agent/` out of `dist/` while keeping
 * all v2 AI/MCP source files and Vitest unit tests 100% intact in git.
 */
function gateAiPanelForV1(enableAi: boolean, enableMcp: boolean): Plugin {
  const stubPath = path.resolve(__dirname, 'src/components/AiAssistantPanelStub.tsx');
  let aiScriptKeys: Set<string> | undefined;
  return {
    name: 'gate-ai-panel-v1',
    enforce: 'pre',
    // JSON dictionaries are dynamically indexed and cannot be tree-shaken like the panels.
    // Drop desktop-only labels before Vite compiles each browser/portable language chunk.
    transform(source, id) {
      if (enableMcp || !/\/src\/locales\/ui\/[a-z]+\.json$/.test(id)) return null;
      const messages = JSON.parse(source) as Record<string, string>;
      aiScriptKeys ??= aiScriptOnlyKeys();
      for (const key of Object.keys(messages)) {
        if (key.startsWith('aiStart::') || key.startsWith('agentConnect::') || key.includes('AICONNECT') ||
            key.includes('Connect AI Agent') || key.includes('AI Chat') ||
            key.startsWith('AI Agent') || key.startsWith('AI agent ') ||
            key.startsWith('Your AI provider may receive') ||
            key.startsWith('AI Provider') || key.startsWith('AI & Voice') ||
            key.startsWith('AI &amp; Voice') || key.startsWith('2D CAD AI &amp; Voice') ||
            key.startsWith('Live Co-pilot Bridge') ||
            key.includes('AISCRIPT') || key === 'AI Script' ||
            // AI script help: its own panel, and its lines in Scripts & Macros and the history.
            aiScriptKeys.has(key) || key.includes('AI script') || key.startsWith('AI suggestion') ||
            key === 'Send error to AI') {
          delete messages[key];
        }
      }
      return { code: JSON.stringify(messages), map: null };
    },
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
// Native desktop includes local AI under Preview. Browser-only distributions opt out explicitly.
const enableMcpBuild = enableAiBuild || process.env.VITE_ENABLE_MCP !== 'false';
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

/**
 * Build ID shown in the client line of feedback reports and diagnostics: the first 12 hex digits of the
 * git commit the bundle is built from, plus `+dirty` when tracked files differ from that commit.
 * `DESK2D_BUILD_COMMIT` (a 7-40 digit hex SHA) is used instead of git when set, e.g. for builds from the
 * GPL source archive, which has no `.git`. Without either the ID is `unknown` — it is never invented.
 */
function resolveBuildId(): string {
  const fromEnv = String(process.env.DESK2D_BUILD_COMMIT ?? '').trim().toLowerCase();
  if (fromEnv) {
    if (!/^[0-9a-f]{7,40}$/.test(fromEnv)) {
      throw new Error('Build refused: DESK2D_BUILD_COMMIT must be a 7-40 digit hexadecimal git commit SHA.');
    }
    return fromEnv.slice(0, 12);
  }
  const git = (args: string[]) => spawnSync('git', args, { cwd: __dirname, encoding: 'utf8', windowsHide: true });
  const head = git(['rev-parse', 'HEAD']);
  const sha = head.status === 0 ? head.stdout.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{40}$/.test(sha)) return 'unknown';
  const status = git(['status', '--porcelain', '--untracked-files=no']);
  const dirty = status.status !== 0 || status.stdout.trim() !== '';
  return `${sha.slice(0, 12)}${dirty ? '+dirty' : ''}`;
}
const desk2dBuildId: string = process.env.VITEST ? 'test' : resolveBuildId();

/**
 * Eliminates the two Emscripten embind `newFunc(Function, ...)` dynamic-code-generation helpers inside
 * `@mlightcad/libredwg-web/wasm/libredwg-web.js` (`craftInvokerFunction` and `__emval_get_method_caller`)
 * by replacing them with pure JS closure invokers (equivalent to Emscripten `-sDYNAMIC_EXECUTION=0`).
 *
 * This enables full native binary DWG decoding (AC1004..AC1032) in the browser under Desk2D's strict
 * Cloudflare Pages / Tauri CSP (`script-src 'self' 'wasm-unsafe-eval'`) with ZERO `'unsafe-eval'`!
 */
function patchLibreDwgNoEval(): Plugin {
  const TARGET_CRAFT =
    'function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc,isAsync){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and \'this\' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=usesDestructorStack(argTypes);var returns=argTypes[0].name!=="void";var closureArgs=[humanName,throwBindingError,cppInvokerFunc,cppTargetFunc,runDestructors,argTypes[0],argTypes[1]];for(var i=0;i<argCount-2;++i){closureArgs.push(argTypes[i+2])}if(!needsDestructorStack){for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i){if(argTypes[i].destructorFunction!==null){closureArgs.push(argTypes[i].destructorFunction)}}}let[args,invokerFnBody]=createJsInvoker(argTypes,isClassMethodFunc,returns,isAsync);args.push(invokerFnBody);var invokerFn=newFunc(Function,args)(...closureArgs);return createNamedFunction(humanName,invokerFn)}';
  const REPLACE_CRAFT =
    'function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc,isAsync){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and \'this\' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=usesDestructorStack(argTypes);var returns=argTypes[0].name!=="void";var retType=argTypes[0];var classParam=argTypes[1];var expectedArgCount=argCount-2;var invokerFn=function(){var destructors=needsDestructorStack?[]:null;var wired=[cppTargetFunc];if(isClassMethodFunc){wired.push(classParam["toWireType"](destructors,this))}for(var i=0;i<expectedArgCount;++i){wired.push(argTypes[i+2]["toWireType"](destructors,arguments[i]))}var rv=cppInvokerFunc.apply(null,wired);if(needsDestructorStack){runDestructors(destructors)}else{for(var j=isClassMethodFunc?1:2;j<argTypes.length;++j){if(argTypes[j].destructorFunction!==null){argTypes[j].destructorFunction(wired[j-(isClassMethodFunc?0:1)])}}}if(returns){return retType["fromWireType"](rv)}};return createNamedFunction(humanName,invokerFn)}';
  const TARGET_EMVAL =
    'function __emval_get_method_caller(argCount,argTypes,kind){argTypes>>>=0;var types=emval_lookupTypes(argCount,argTypes);var retType=types.shift();argCount--;var functionBody=`return function (obj, func, destructorsRef, args) {\\n`;var offset=0;var argsList=[];if(kind===0){argsList.push("obj")}var params=["retType"];var args=[retType];for(var i=0;i<argCount;++i){argsList.push("arg"+i);params.push("argType"+i);args.push(types[i]);functionBody+=`  var arg${i} = argType${i}.readValueFromPointer(args${offset?"+"+offset:""});\\n`;offset+=types[i].argPackAdvance}var invoker=kind===1?"new func":"func.call";functionBody+=`  var rv = ${invoker}(${argsList.join(", ")});\\n`;if(!retType.isVoid){params.push("emval_returnValue");args.push(emval_returnValue);functionBody+="  return emval_returnValue(retType, destructorsRef, rv);\\n"}functionBody+="};\\n";params.push(functionBody);var invokerFunction=newFunc(Function,params)(...args);var functionName=`methodCaller<(${types.map(t=>t.name).join(", ")}) => ${retType.name}>`;return emval_addMethodCaller(createNamedFunction(functionName,invokerFunction))}';
  const REPLACE_EMVAL =
    'function __emval_get_method_caller(argCount,argTypes,kind){argTypes>>>=0;var types=emval_lookupTypes(argCount,argTypes);var retType=types.shift();argCount--;var offsets=[];var offset=0;for(var i=0;i<argCount;++i){offsets.push(offset);offset+=types[i].argPackAdvance}var invokerFunction=function(obj,func,destructorsRef,args){var callArgs=new Array(argCount);for(var i=0;i<argCount;++i){callArgs[i]=types[i].readValueFromPointer(args+offsets[i])}var rv=kind===1?Reflect.construct(func,callArgs):kind===0?func.apply(obj,callArgs):func.call.apply(func,callArgs);if(!retType.isVoid){return emval_returnValue(retType,destructorsRef,rv)}};var functionName=`methodCaller<(${types.map(t=>t.name).join(", ")}) => ${retType.name}>`;return emval_addMethodCaller(createNamedFunction(functionName,invokerFunction))}';

  return {
    name: 'patch-libredwg-no-eval',
    enforce: 'pre',
    transform(code, id) {
      const norm = id.replace(/\\/g, '/');
      if (!norm.includes('@mlightcad/libredwg-web/') || !norm.endsWith('libredwg-web.js')) return null;
      if (!code.includes('newFunc(Function,')) return null;
      let next = code;
      if (!next.includes(TARGET_CRAFT) || !next.includes(TARGET_EMVAL)) {
        throw new Error(
          `patch-libredwg-no-eval: upstream @mlightcad/libredwg-web changed craftInvokerFunction or __emval_get_method_caller; update CSP-safe closure patch in vite.config.ts!`,
        );
      }
      next = next.replace(TARGET_CRAFT, REPLACE_CRAFT).replace(TARGET_EMVAL, REPLACE_EMVAL);
      if (next.includes('newFunc(Function,')) {
        throw new Error('patch-libredwg-no-eval: unexpected remaining newFunc(Function,...) call in libredwg-web.js!');
      }
      return { code: next, map: null };
    },
  };
}

/**
 * CAD Worker bundles get empty UI catalogs: a worker job that writes messages (AI → Laser) receives the
 * sending thread's strings with the request (`uiCatalogsFor`), so the worker stays small and holds no
 * desktop-only labels in the browser build.
 */
function emptyWorkerUiCatalogs(): Plugin {
  return {
    name: 'empty-worker-ui-catalogs',
    enforce: 'pre',
    transform(_source, id) {
      if (!/\/src\/locales\/ui\/[a-z]+\.json$/.test(id)) return null;
      return { code: '{}', map: null };
    },
  };
}

/**
 * Academy Mode (Preview) posters: `virtual:desk2d-academy-posters` maps each live video's Help slug to its
 * self-hosted 640 px poster from website/content/youtube.json. The posters are emitted as ordinary hashed
 * build assets (img-src 'self' on web and desktop), and the module is only imported lazily by the Academy
 * panel, so nothing is fetched until Academy Mode shows a film. No YouTube image or player is referenced.
 */
function academyPosters(): Plugin {
  const publicId = 'virtual:desk2d-academy-posters';
  const resolvedId = '\0' + publicId;
  const catalogPath = path.resolve(__dirname, 'website/content/youtube.json');
  return {
    name: 'desk2d-academy-posters',
    resolveId(source) {
      return source === publicId ? resolvedId : null;
    },
    load(id) {
      if (id !== resolvedId) return null;
      this.addWatchFile(catalogPath);
      const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
        videos?: Array<{ id?: string; status?: string; posterSm?: string; posterW?: number; posterH?: number }>;
      };
      const imports: string[] = [];
      const entries: string[] = [];
      for (const video of catalog.videos ?? []) {
        if (video.status !== 'live' || typeof video.id !== 'string' || typeof video.posterSm !== 'string') continue;
        // Same slug rule as website/build.mjs (/v/<slug>) and helpVideoCatalog.ts.
        const slug = video.id.replace(/^minute-/, '').replace(/-3min$/, '');
        const rel = video.posterSm.replace(/^\/+/, '');
        if (!/^media\/[a-z0-9-]+\.webp$/.test(rel)) continue;
        const file = path.resolve(__dirname, 'website/src', rel);
        if (!fs.existsSync(file)) continue;
        const name = `p${imports.length}`;
        imports.push(`import ${name} from ${JSON.stringify(`/website/src/${rel}?url`)};`);
        const ratio = video.posterW && video.posterH ? video.posterH / video.posterW : 0.5625;
        entries.push(`${JSON.stringify(slug)}: { src: ${name}, ratio: ${Number(ratio.toFixed(4))} }`);
      }
      return `${imports.join('\n')}\nexport default { ${entries.join(', ')} };\n`;
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __FREE2DCAD_ENABLE_AI__: JSON.stringify(enableAiBuild),
    __DESK2D_ENABLE_MCP__: JSON.stringify(enableMcpBuild),
    __FREE2DCAD_APP_VERSION__: JSON.stringify(appVersion),
    __DESK2D_BUILD_ID__: JSON.stringify(desk2dBuildId),
    __FREE2DCAD_TEST_HOOKS__: JSON.stringify(enableTestHooks),
    __FREE2DCAD_MUTANT_HARNESS__: JSON.stringify(enableMutantHarness),
  },
  plugins: [patchLibreDwgNoEval(), gateAiPanelForV1(enableAiBuild, enableMcpBuild), trimEnglishUiCatalog(), react(), stampSwCacheVersion(), transformV2Headers(enableAiBuild), academyPosters()],
  worker: { plugins: () => [emptyWorkerUiCatalogs()] },
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: (chunk) => {
          const locale = chunk.facadeModuleId ? LOCALE_MODULE_RE.exec(chunk.facadeModuleId.replace(/\\/g, '/')) : null;
          return locale ? `assets/locale-${locale[1]}-${locale[2]}-[hash].js` : 'assets/[name]-[hash].js';
        },
      },
    },
  },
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
    include: ['src/**/*.test.ts', 'mcp-server/**/*.test.ts', 'test-lab/**/*.test.mjs'],
    // test-lab/.builds holds extracted source trees from the client ID acceptance test; their tests are not ours.
    exclude: ['**/node_modules/**', '**/dist/**', 'test-lab/.builds/**'],
    setupFiles: ['src/test-support/i18nSetup.ts'],
    // Hang guards only, never speed checks: a busy PC (other teams' builds, coverage, a full test lab) can make an
    // ordinary test take many times its usual time. Speed is checked with growth checks that compare two input
    // sizes under the same load (src/test-support/growth.ts), so these limits only stop a test that never ends.
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
