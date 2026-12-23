// Evaluate the actual TypeScript registries, independently of Vite's output and environment.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function readRegistry(ai, mcp, includeTools = false) {
  const { outputFiles } = await build({
    stdin: {
      contents: [
        "export { COMMAND_CATALOG as commands } from './src/libs/core/commands';",
        "export { FEATURE_REGISTRY as groups, isFeatureGraduated } from './src/libs/core/featureRegistry';",
        "export { POWER_EDIT_TOOLS as powerEdit } from './src/libs/core/powerEditCatalog';",
        includeTools ? "export { DESKTOP_AGENT_TOOLS as desktop, DESKTOP_MCP_TOOLS as tools } from './src/libs/agent/types';" : '',
      ].join('\n'),
      resolveDir: root,
    },
    bundle: true, write: false, platform: 'node', format: 'esm',
    define: {
      __FREE2DCAD_ENABLE_AI__: String(ai),
      __DESK2D_ENABLE_MCP__: String(mcp),
      __FREE2DCAD_TEST_HOOKS__: 'false',
      __FREE2DCAD_MUTANT_HARNESS__: 'false',
    },
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}

export function uniqueNames(entries, label) {
  const names = new Set();
  for (const { name } of entries) {
    if (!name || names.has(name)) throw new Error(label + ': missing or duplicate name ' + name);
    names.add(name);
  }
  if (!names.size) throw new Error(label + ': empty registry');
  return names;
}

export function checkProfile(profile, expected, full) {
  // All commands and groups ship by default. Only reviewed edition differences go here.
  const exclusions = profile === 'clean' ? new Set(['AICHAT', 'AICONNECT', 'AISCRIPT']) : new Set();
  const names = uniqueNames(expected.commands, profile);
  for (const name of uniqueNames(full.commands, 'full')) {
    if (names.has(name) === exclusions.has(name)) throw new Error(profile + ': unexpected availability of ' + name);
    exclusions.delete(name);
  }
  if (exclusions.size) throw new Error('Stale exclusions: ' + [...exclusions]);
  const groups = new Map(expected.groups.map(g => [g.id, g]));
  for (const group of full.groups) {
    if (profile === 'clean' && group.id === 'experimental_ai') continue;
    if (groups.get(group.id)?.tier !== group.tier) throw new Error(profile + ': missing or reclassified group ' + group.id);
  }
  const ai = groups.get('experimental_ai');
  if (profile === 'clean' ? ai : !ai || ai.tier !== 'preview' || expected.isFeatureGraduated(ai)
      || !['AICHAT', 'AICONNECT', 'AISCRIPT'].every(name => ai.commands.includes(name) && names.has(name))) {
    throw new Error(profile + ': unexpected experimental AI policy');
  }
  return names;
}
