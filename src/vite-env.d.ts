/// <reference types="vite/client" />

/**
 * Compile-time feature flag injected by Vite (`vite.config.ts`).
 * - Default production build (`npm run build`): `false` (clean v1 without AI/Voice UI or `@agent` bundle)
 * - v2 / AI build (`npm run build:ai` with `VITE_ENABLE_AI=true`): `true`
 */
declare const __FREE2DCAD_ENABLE_AI__: boolean;
/**
 * Local AI-agent (MCP) support: "Connect AI Agent" and the engine a `desk2d --mcp` window runs.
 * `true` when built with `VITE_ENABLE_MCP=true` or `VITE_ENABLE_AI=true`; `false` in the clean v1 build.
 */
declare const __DESK2D_ENABLE_MCP__: boolean;
declare const __FREE2DCAD_APP_VERSION__: string;
declare const __FREE2DCAD_TEST_HOOKS__: boolean;
declare const __FREE2DCAD_MUTANT_HARNESS__: boolean;
