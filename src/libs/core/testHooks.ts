/**
 * Build-gated post-commit test probe, deterministic synchronization gates, and runtime mutant switch.
 *
 * ZERO PRODUCTION FOOTPRINT:
 * Every reference to `window.__DESK2D_TEST__` and `'__DESK2D_MUTANT_ACTIVE__'` sits strictly behind
 * compile-time constants `__FREE2DCAD_TEST_HOOKS__` and `__FREE2DCAD_MUTANT_HARNESS__` (injected as
 * `false` by `vite.config.ts` for all normal `npm run build` / `npm run build:ai` builds), so Rollup
 * completely tree-shakes this entire module out of shipped production artifacts.
 */

import type { AppLanguage } from './i18n';
import type { UiCatalogProbeResult } from './uiCatalogProbe';

export const TEST_HOOKS_ENABLED: boolean =
  typeof __FREE2DCAD_TEST_HOOKS__ !== 'undefined' && __FREE2DCAD_TEST_HOOKS__ === true;

export const MUTANT_HARNESS_ENABLED: boolean =
  typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ === true;

export interface TestAutosaveRevision {
  rev: number;
  backend: 'localStorage' | 'idb' | null;
  instanceId: string;
  tabId: string;
  docRev: number;
  atMs: number;
}

export interface TestBridgeState {
  connected: boolean;
  sseConnected: boolean;
  sseConnectCount: number;
  lastSseDocUpdateVersion: number | null;
  lastSseDocUpdateCount: number;
  status: string;
  serverEpoch: string | null;
  serverVersion: number | null;
  syncSeq: number;
  conflict: boolean;
  boundTabId: string | null;
  manualOp: 'push' | 'pull' | null;
  lastError: string | null;
}

export interface TestOverlayState {
  snap: { kind: string; point: { x: number; y: number } } | null;
  selectionBox: {
    startWorld: { x: number; y: number };
    endWorld: { x: number; y: number };
    crossing: boolean;
  } | null;
  activeGrip: { entityId: string; gripIndex: number; kind: string; point: { x: number; y: number } } | null;
  hoveredId: string | null;
}

export interface TestStateSummary {
  docRevision: number;
  cmdRevision: number;
  overlayRevision: number;
  overlayPaintRevision: number;
  paintRevisions: Record<string, number>;
  autosaveRevision: TestAutosaveRevision;
  activeTabId: string;
  activeTabName: string;
  tabCount: number;
  activeSpace: string;
  activeLayer: string;
  entityCount: number;
  entityCountsByType: Record<string, number>;
  entityCountsByLayer: Record<string, number>;
  selectionIds: string[];
  activeCommand: { name: string; step: number; prompt: string; mode?: string } | null;
  openModal: string | null;
  dirty: boolean;
  undoDepth: number;
  redoDepth: number;
  camera: { x: number; y: number; zoom: number };
  lastLogs: string[];
  /** Marks drawn on the canvas by the result feedback (e.g. the open gap of a failed HATCH click). */
  uxMarkers?: Array<{ kind: string; label?: string }>;
  bridgeState: TestBridgeState;
  overlayState: TestOverlayState;
}

export interface NonFiniteGeometryFinding {
  scope: string;
  id?: string;
  path: string;
  value: string;
}

export interface Desk2dTestHookApi {
  readonly version: 1;
  readonly mutantSentinel?: string;
  getStateSummary: () => TestStateSummary;
  getOverlayState: () => TestOverlayState;
  getBridgeState: () => TestBridgeState;
  getPaintRevision: (paneId?: string | number) => number;
  getAutosaveRevision: () => TestAutosaveRevision;
  worldToScreen: (wx: number, wy: number, paneIdx?: number) => { x: number; y: number } | null;
  screenToWorld: (sx: number, sy: number, paneIdx?: number) => { x: number; y: number } | null;
  /** On a layout: sheet millimetres → canvas pixels, with the canvas size (null in Model). */
  paperToScreen: (mx: number, my: number) => { x: number; y: number; width: number; height: number } | null;
  getPaneRects: () => Array<{ index: number; x: number; y: number; w: number; h: number }>;
  /** Constraint badges of the active pane in viewport-element coordinates (Suite 08 badge clicks). */
  getConstraintBadges: () => Array<{ constraintId: string; text: string; x: number; y: number; w: number; h: number; overflowCount?: number }>;
  getEntityGeometry: (id: string) => unknown;
  findNonFiniteGeometry: () => NonFiniteGeometryFinding[];
  serializeActiveProject: () => string | null;
  holdBridgeDebounce: () => void;
  releaseBridgeDebounce: () => void;
  isBridgeDebounceHeld: () => boolean;
  getMutant: () => string | null;
  setMutant: (id: string | null) => void;
  /** Ask for the web desktop-app suggestion now, as after a save (it never comes on its own in test builds). */
  requestDesktopNudge: () => void;
  /** Built-version check: every UI text in `lang` with the shipped (trimmed) catalog vs the full source catalog. */
  probeUiCatalog: (lang: AppLanguage, fullEnglish: Record<string, string>) => Promise<UiCatalogProbeResult>;
  /** Inject passive/background command-history lines (E2E scroll-retention test hook). */
  appendPassiveLogs: (lines: string[]) => void;
}

export interface TestHookProviders {
  getStateSummary?: () => Omit<
    TestStateSummary,
    'docRevision' | 'cmdRevision' | 'overlayRevision' | 'overlayPaintRevision' | 'paintRevisions' | 'autosaveRevision' | 'bridgeState' | 'overlayState'
  >;
  /** Publish a canvas size the browser has laid out but ResizeObserver has not reported yet. */
  syncViewport?: () => void;
  worldToScreen?: (wx: number, wy: number, paneIdx?: number) => { x: number; y: number } | null;
  screenToWorld?: (sx: number, sy: number, paneIdx?: number) => { x: number; y: number } | null;
  paperToScreen?: (mx: number, my: number) => { x: number; y: number; width: number; height: number } | null;
  getPaneRects?: () => Array<{ index: number; x: number; y: number; w: number; h: number }>;
  getConstraintBadges?: () => Array<{ constraintId: string; text: string; x: number; y: number; w: number; h: number; overflowCount?: number }>;
  getEntityGeometry?: (id: string) => unknown;
  findNonFiniteGeometry?: () => NonFiniteGeometryFinding[];
  serializeActiveProject?: () => string | null;
  requestDesktopNudge?: () => void;
  appendPassiveLogs?: (lines: string[]) => void;
  getBridgeLiveRefs?: () => {
    serverEpoch: string | null;
    serverVersion: number | null;
    syncSeq: number;
    sseConnectCount: number;
    lastSseDocUpdateVersion: number | null;
    lastSseDocUpdateCount: number;
  };
}

let docRevision = 0;
let cmdRevision = 0;
let overlayRevision = 0;
let overlayPaintRevision = 0;
const paintRevisions: Record<string, number> = { '0': 0 };
let autosaveRevision: TestAutosaveRevision = {
  rev: 0,
  backend: null,
  instanceId: '',
  tabId: '',
  docRev: 0,
  atMs: 0,
};
let bridgeState: TestBridgeState = {
  connected: false,
  sseConnected: false,
  sseConnectCount: 0,
  lastSseDocUpdateVersion: null,
  lastSseDocUpdateCount: 0,
  status: 'disconnected',
  serverEpoch: null,
  serverVersion: null,
  syncSeq: 0,
  conflict: false,
  boundTabId: null,
  manualOp: null,
  lastError: null,
};
let overlayState: TestOverlayState = {
  snap: null,
  selectionBox: null,
  activeGrip: null,
  hoveredId: null,
};
const providers: TestHookProviders = {};

// Deterministic hold/release gate right before the 50ms Live Bridge debounce callback (Schedule A)
let bridgeDebounceHeld = false;
let bridgeDebounceWaiters: Array<() => void> = [];

// Runtime-selected mutant ID (active ONLY when MUTANT_HARNESS_ENABLED === true)
let activeMutantId: string | null = null;

function initMutantFromUrl(): void {
  if (!MUTANT_HARNESS_ENABLED || typeof window === 'undefined') return;
  try {
    const m = new URLSearchParams(window.location.search).get('mutant');
    if (m && m.trim()) activeMutantId = m.trim();
  } catch {
    // ignore URL parse errors
  }
}

export function isMutantActive(id: string): boolean {
  if (!MUTANT_HARNESS_ENABLED) return false;
  if (activeMutantId === null) initMutantFromUrl();
  return activeMutantId === id;
}

export function registerTestHookProviders(next: Partial<TestHookProviders>): void {
  if (!TEST_HOOKS_ENABLED) return;
  Object.assign(providers, next);
  ensureWindowTestApi();
}

export function bumpTestDocRevision(): void {
  if (!TEST_HOOKS_ENABLED) return;
  docRevision += 1;
}

export function bumpTestCmdRevision(): void {
  if (!TEST_HOOKS_ENABLED) return;
  cmdRevision += 1;
}

export function recordTestOverlayCommit(next: TestOverlayState): void {
  if (!TEST_HOOKS_ENABLED) return;
  overlayState = next;
  overlayRevision += 1;
}

export function bumpTestPaintRevision(paneIdx: number | string = 0): void {
  if (!TEST_HOOKS_ENABLED) return;
  const key = String(paneIdx);
  paintRevisions[key] = (paintRevisions[key] ?? 0) + 1;
}

export function bumpTestOverlayPaintRevision(): void {
  if (!TEST_HOOKS_ENABLED) return;
  overlayPaintRevision += 1;
}

export function recordTestAutosaveCommit(
  backend: 'localStorage' | 'idb',
  instanceId: string,
  tabId: string,
  docRev: number,
): void {
  if (!TEST_HOOKS_ENABLED) return;
  autosaveRevision = {
    rev: autosaveRevision.rev + 1,
    backend,
    instanceId,
    tabId,
    docRev,
    atMs: Date.now(),
  };
}

export function updateTestBridgeState(next: Partial<TestBridgeState>): void {
  if (!TEST_HOOKS_ENABLED) return;
  bridgeState = { ...bridgeState, ...next };
}

export function waitBridgeDebounceGate(): Promise<void> {
  if (!TEST_HOOKS_ENABLED || !bridgeDebounceHeld) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    bridgeDebounceWaiters.push(resolve);
  });
}

export function ensureWindowTestApi(): void {
  if (!TEST_HOOKS_ENABLED || typeof window === 'undefined') return;
  const w = window as unknown as Record<string, unknown>;
  if (w['__DESK2D_TEST__']) return;

  initMutantFromUrl();

  const api: Desk2dTestHookApi = {
    version: 1,
    ...(MUTANT_HARNESS_ENABLED ? { mutantSentinel: '__DESK2D_MUTANT_ACTIVE__' } : {}),
    getStateSummary() {
      const base = providers.getStateSummary?.() ?? {
        activeTabId: '',
        activeTabName: '',
        tabCount: 0,
        activeSpace: 'model',
        activeLayer: '0',
        entityCount: 0,
        entityCountsByType: {},
        entityCountsByLayer: {},
        selectionIds: [],
        activeCommand: null,
        openModal: null,
        dirty: false,
        undoDepth: 0,
        redoDepth: 0,
        camera: { x: 0, y: 0, zoom: 1 },
        lastLogs: [],
      };
      const liveBridge = providers.getBridgeLiveRefs ? { ...bridgeState, ...providers.getBridgeLiveRefs() } : { ...bridgeState };
      return {
        ...base,
        docRevision,
        cmdRevision,
        overlayRevision,
        overlayPaintRevision,
        paintRevisions: { ...paintRevisions },
        autosaveRevision: { ...autosaveRevision },
        bridgeState: liveBridge,
        overlayState: { ...overlayState },
      };
    },
    getOverlayState: () => ({ ...overlayState }),
    getBridgeState: () => (providers.getBridgeLiveRefs ? { ...bridgeState, ...providers.getBridgeLiveRefs() } : { ...bridgeState }),
    getPaintRevision: (paneId = 0) => paintRevisions[String(paneId)] ?? 0,
    getAutosaveRevision: () => ({ ...autosaveRevision }),
    // Like a real mouse event, a coordinate lookup for a test click first adopts the laid-out canvas size.
    // Otherwise a lookup right after a panel closes uses the old width, and the click misses its target.
    worldToScreen: (wx, wy, paneIdx = 0) => {
      providers.syncViewport?.();
      return providers.worldToScreen?.(wx, wy, paneIdx) ?? null;
    },
    screenToWorld: (sx, sy, paneIdx = 0) => {
      providers.syncViewport?.();
      return providers.screenToWorld?.(sx, sy, paneIdx) ?? null;
    },
    paperToScreen: (mx, my) => providers.paperToScreen?.(mx, my) ?? null,
    // Raw published pane state, deliberately not synced: 8.G[viewport_placement] uses it to see a pending resize.
    getPaneRects: () => providers.getPaneRects?.() ?? [],
    getConstraintBadges: () => providers.getConstraintBadges?.() ?? [],
    getEntityGeometry: (id) => providers.getEntityGeometry?.(id) ?? null,
    findNonFiniteGeometry: () => providers.findNonFiniteGeometry?.() ?? [],
    serializeActiveProject: () => providers.serializeActiveProject?.() ?? null,
    requestDesktopNudge: () => providers.requestDesktopNudge?.(),
    holdBridgeDebounce() {
      bridgeDebounceHeld = true;
    },
    releaseBridgeDebounce() {
      bridgeDebounceHeld = false;
      const waiters = bridgeDebounceWaiters;
      bridgeDebounceWaiters = [];
      for (const fn of waiters) fn();
    },
    isBridgeDebounceHeld: () => bridgeDebounceHeld,
    getMutant: () => (MUTANT_HARNESS_ENABLED ? activeMutantId : null),
    setMutant(id: string | null) {
      if (!MUTANT_HARNESS_ENABLED) return;
      activeMutantId = id && id.trim() ? id.trim() : null;
    },
    async probeUiCatalog(lang, fullEnglish) {
      const { probeShippedUiCatalog } = await import('./uiCatalogProbe');
      return probeShippedUiCatalog(lang, fullEnglish);
    },
    appendPassiveLogs(lines) {
      providers.appendPassiveLogs?.(lines);
    },
  };

  w['__DESK2D_TEST__'] = api;
}
