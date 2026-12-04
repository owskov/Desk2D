/// <reference types="vite/client" />

/**
 * Compile-time feature flag injected by Vite (`vite.config.ts`).
 * - Default production build (`npm run build`): `false` (clean v1 without AI/Voice UI or `@agent` bundle)
 * - v2 / AI build (`npm run build:ai` with `VITE_ENABLE_AI=true`): `true`
 */
declare const __FREE2DCAD_ENABLE_AI__: boolean;
declare const __FREE2DCAD_APP_VERSION__: string;
declare const __FREE2DCAD_TEST_HOOKS__: boolean;
declare const __FREE2DCAD_MUTANT_HARNESS__: boolean;
