/// <reference types="vite/client" />

/**
 * Compile-time feature flag injected by Vite (`vite.config.ts`).
 * - Default production build (`npm run build`): `false` (local chat uses the separate MCP flag)
 * - v2 / AI build (`npm run build:ai` with `VITE_ENABLE_AI=true`): `true`
 */
declare const __FREE2DCAD_ENABLE_AI__: boolean;
/**
 * Local AI-agent (MCP) support: "Connect AI Agent" and the engine a `desk2d --mcp` window runs.
 * `true` by default on desktop. Browser-only packages set `VITE_ENABLE_MCP=false`.
 */
declare const __DESK2D_ENABLE_MCP__: boolean;
declare const __FREE2DCAD_APP_VERSION__: string;
/** First 12 hex digits of the build's git commit (`+dirty` when tracked files differed), or `unknown`. */
declare const __DESK2D_BUILD_ID__: string;
declare const __FREE2DCAD_TEST_HOOKS__: boolean;
declare const __FREE2DCAD_MUTANT_HARNESS__: boolean;

/** Academy Mode posters (vite.config.ts `academyPosters`): Help video slug → self-hosted 640 px poster URL. */
declare module 'virtual:desk2d-academy-posters' {
  const posters: Readonly<Record<string, { readonly src: string; readonly ratio: number }>>;
  export default posters;
}
