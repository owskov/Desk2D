import { RIBBON_TAB_ORDER, RibbonTabId } from './featureRegistry';

export type DefaultDrawingFormat = 'dwg' | 'dxf' | 'f2d';
export type CadAssociationExt = '.dwg' | '.dxf' | '.f2d' | '.dwt';
export type AppUpdateMode = 'notify' | 'auto' | 'off';

export const DEFAULT_DRAWING_FORMAT_STORAGE_KEY = 'free2dcad_default_drawing_format_v1';
export const DEFAULT_DRAWING_FORMAT_FALLBACK: DefaultDrawingFormat = 'dwg';
export const DEFAULT_APP_PROMPT_SUPPRESSED_KEY = 'free2dcad_suppress_default_app_prompt_v1';
export const SHOW_PREVIEW_FEATURES_STORAGE_KEY = 'desk2d_show_preview_features_v1';
export const COMMAND_LEARNING_HINTS_STORAGE_KEY = 'desk2d_command_learning_hints_v1';
export const APP_UPDATE_MODE_STORAGE_KEY = 'desk2d_app_update_mode_v1';
export const APP_UPDATE_SKIPPED_VERSION_STORAGE_KEY = 'desk2d_app_update_skipped_version_v1';
export const HIDDEN_RIBBON_TABS_STORAGE_KEY = 'desk2d_hidden_ribbon_tabs_v1';
export const UPDATE_TELEMETRY_CONSENT_STORAGE_KEY = 'desk2d_update_telemetry_consent_v1';
export const USAGE_COUNTER_ENABLED_STORAGE_KEY = 'desk2d_usage_counter_enabled_v1';
export const RECENT_SYMBOLS_STORAGE_KEY = 'desk2d_recent_symbols_v1';
export const MAX_RECENT_SYMBOLS = 16;

export const CAD_FILE_ASSOCIATION_DEFAULTS: ReadonlyArray<{
  ext: CadAssociationExt;
  label: string;
  description: string;
}> = [
  { ext: '.dwg', label: 'DWG Drawing', description: 'Binary 2D CAD Drawing (.dwg)' },
  { ext: '.dxf', label: 'DXF Drawing', description: 'ASCII DXF 2D Drawing (.dxf)' },
  { ext: '.f2d', label: 'Desk2D Project', description: 'Desk2D Native Project (.f2d)' },
  { ext: '.dwt', label: 'CAD Template', description: '2D CAD Drawing Template (.dwt)' },
];

export interface FileAssociationItem {
  ext: CadAssociationExt;
  progId: string;
  label: string;
  description: string;
  registered: boolean;
  isDefault: boolean;
  currentHandler: string;
  userChoiceLocked: boolean;
}

export interface FileAssociationStatusResponse {
  supported: boolean;
  updateCheckSupported?: boolean;
  platform?: string;
  launcherPath?: string;
  reason?: string;
  items: FileAssociationItem[];
  lockedExtensions?: string[];
  openedWindowsSettings?: boolean;
  installerDeclined?: boolean;
}

export interface PreferenceStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function getDefaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage environments (e.g. sandboxed iframes or Node tests)
  }
  return null;
}

export function normalizeDefaultDrawingFormat(value: unknown): DefaultDrawingFormat {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase().replace(/^\./, '');
    if (clean === 'dwg' || clean === 'dxf' || clean === 'f2d') {
      return clean;
    }
  }
  return DEFAULT_DRAWING_FORMAT_FALLBACK;
}

export function readDefaultDrawingFormat(storage?: PreferenceStorageLike | null): DefaultDrawingFormat {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return DEFAULT_DRAWING_FORMAT_FALLBACK;
  try {
    return normalizeDefaultDrawingFormat(store.getItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY));
  } catch {
    return DEFAULT_DRAWING_FORMAT_FALLBACK;
  }
}

export function writeDefaultDrawingFormat(
  format: DefaultDrawingFormat,
  storage?: PreferenceStorageLike | null,
): DefaultDrawingFormat {
  const normalized = normalizeDefaultDrawingFormat(format);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY, normalized);
    } catch {
      // Ignore quota / privacy mode errors
    }
  }
  return normalized;
}

/** Resolve the save format for a drawing tab from its filename extension, falling back to `fallbackFormat`. */
export function resolveDrawingFileFormat(
  sourceFileName: string | undefined | null,
  fallbackFormat: DefaultDrawingFormat = DEFAULT_DRAWING_FORMAT_FALLBACK,
): DefaultDrawingFormat {
  if (typeof sourceFileName === 'string') {
    const lower = sourceFileName.trim().toLowerCase();
    if (lower.endsWith('.dwg')) return 'dwg';
    if (lower.endsWith('.dxf')) return 'dxf';
    if (lower.endsWith('.f2d') || lower.endsWith('.json')) return 'f2d';
  }
  return normalizeDefaultDrawingFormat(fallbackFormat);
}

/** Build a clean filename for a drawing document in the requested format (without duplicating extensions). */
export function formatDrawingFileName(docName: string, format: DefaultDrawingFormat): string {
  const ext = normalizeDefaultDrawingFormat(format);
  const trimmed = (docName || 'Drawing1').trim() || 'Drawing1';
  const base = trimmed.replace(/\.(dwg|dxf|f2d|dwt|json)$/i, '') || 'Drawing1';
  return `${base}.${ext}`;
}

export function readSuppressDefaultAppPrompt(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(DEFAULT_APP_PROMPT_SUPPRESSED_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeSuppressDefaultAppPrompt(
  suppressed: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(suppressed);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(DEFAULT_APP_PROMPT_SUPPRESSED_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/**
 * Read whether opt-in Preview / Experimental CAD features are enabled in the UI.
 * Defaults strictly to `false` so new users see only the verified Core 2D Drafting workflow.
 */
export function readShowPreviewFeatures(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(SHOW_PREVIEW_FEATURES_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeShowPreviewFeatures(
  enabled: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(enabled);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(SHOW_PREVIEW_FEATURES_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/**
 * Read whether bidirectional Command <-> Ribbon learning hints are enabled.
 * Defaults to `true` so users passively learn shortcuts and Ribbon locations.
 */
export function readCommandLearningHints(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return true;
  try {
    const raw = store.getItem(COMMAND_LEARNING_HINTS_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== '0' && raw !== 'false';
  } catch {
    return true;
  }
}

export function writeCommandLearningHints(
  enabled: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(enabled);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(COMMAND_LEARNING_HINTS_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

export function normalizeAppUpdateMode(value: unknown, fallback: AppUpdateMode = 'notify'): AppUpdateMode {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase();
    if (clean === 'notify' || clean === 'auto' || clean === 'off') {
      return clean;
    }
  }
  return fallback;
}

/**
 * Default update mode by runtime & telemetry consent:
 * - While `updateTelemetryConsent` is `false` (default), Desk2D stays strictly zero-tracking
 *   and defaults to `'notify'` across every runtime (never auto-downloading/reloading without opt-in).
 * - Once opted in on Web PWA (`/app/`), `'auto'` is available and recommended for clean tabs;
 *   native desktop & portable loopback default to `'notify'` unless the user opts into `'auto'`.
 */
export function getDefaultAppUpdateMode(
  runtime: 'web' | 'tauri' | 'desktop-loopback' | 'unknown' = 'unknown',
  telemetryConsent = false,
): AppUpdateMode {
  return runtime === 'web' && telemetryConsent ? 'auto' : 'notify';
}

/**
 * Resolve the effective update mode honoring the opt-in telemetry consent requirement:
 * automatic updates (`'auto'`) are never active while `telemetryConsent` is `false`.
 */
export function resolveEffectiveAppUpdateMode(
  mode: AppUpdateMode,
  telemetryConsent: boolean,
): AppUpdateMode {
  return mode === 'auto' && !telemetryConsent ? 'notify' : mode;
}

export function readAppUpdateMode(
  fallback: AppUpdateMode = 'notify',
  storage?: PreferenceStorageLike | null,
): AppUpdateMode {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return fallback;
  try {
    const raw = store.getItem(APP_UPDATE_MODE_STORAGE_KEY);
    if (raw === null) return fallback;
    return normalizeAppUpdateMode(raw, fallback);
  } catch {
    return fallback;
  }
}

export function writeAppUpdateMode(
  mode: AppUpdateMode,
  storage?: PreferenceStorageLike | null,
): AppUpdateMode {
  const normalized = normalizeAppUpdateMode(mode, 'notify');
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(APP_UPDATE_MODE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return normalized;
}

export function readSkippedUpdateVersion(storage?: PreferenceStorageLike | null): string | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(APP_UPDATE_SKIPPED_VERSION_STORAGE_KEY);
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

export function writeSkippedUpdateVersion(
  version: string | null,
  storage?: PreferenceStorageLike | null,
): string | null {
  const cleaned = typeof version === 'string' ? version.trim() : '';
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(APP_UPDATE_SKIPPED_VERSION_STORAGE_KEY, cleaned);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return cleaned || null;
}

const VALID_RIBBON_TABS: ReadonlySet<string> = new Set<string>(RIBBON_TAB_ORDER);

/**
 * Normalize an arbitrary persisted value into a canonical, deduplicated list of hidden Ribbon tab IDs.
 * Never allows every single tab in `RIBBON_TAB_ORDER` to be hidden at once (keeps `'home'` visible).
 */
export function normalizeHiddenRibbonTabs(raw: unknown): RibbonTabId[] {
  if (!Array.isArray(raw)) return [];
  const chosen = new Set<RibbonTabId>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const key = item.trim().toLowerCase();
    if (VALID_RIBBON_TABS.has(key)) {
      chosen.add(key as RibbonTabId);
    }
  }
  if (chosen.size >= RIBBON_TAB_ORDER.length) {
    chosen.delete('home');
  }
  return RIBBON_TAB_ORDER.filter((tab) => chosen.has(tab));
}

/**
 * Read the user's hidden top-menu Ribbon tabs from local storage.
 * Defaults to `[]` (all available tabs visible).
 */
export function readHiddenRibbonTabs(storage?: PreferenceStorageLike | null): RibbonTabId[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return [];
  try {
    const raw = store.getItem(HIDDEN_RIBBON_TABS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeHiddenRibbonTabs(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Persist the user's hidden top-menu Ribbon tabs and return the normalized list. */
export function writeHiddenRibbonTabs(
  hiddenTabs: readonly RibbonTabId[],
  storage?: PreferenceStorageLike | null,
): RibbonTabId[] {
  const normalized = normalizeHiddenRibbonTabs(hiddenTabs);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(HIDDEN_RIBBON_TABS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return normalized;
}

/**
 * Toggle visibility of one Ribbon tab within `availableTabs`, refusing to hide the last remaining visible tab.
 */
export function setRibbonTabVisibility(
  currentHidden: readonly RibbonTabId[],
  tab: RibbonTabId,
  visible: boolean,
  availableTabs: readonly RibbonTabId[],
): RibbonTabId[] {
  const hiddenSet = new Set<RibbonTabId>(normalizeHiddenRibbonTabs(currentHidden));
  if (visible) {
    hiddenSet.delete(tab);
  } else {
    const remainingVisible = availableTabs.filter((t) => t !== tab && !hiddenSet.has(t));
    if (remainingVisible.length === 0) {
      return normalizeHiddenRibbonTabs(Array.from(hiddenSet));
    }
    hiddenSet.add(tab);
  }
  return normalizeHiddenRibbonTabs(Array.from(hiddenSet));
}

/**
 * Read whether the user explicitly opted in to anonymous in-app update statistics.
 * Defaults strictly to `false` so Desk2D stays 100% zero-tracking by default.
 */
export function readUpdateTelemetryConsent(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(UPDATE_TELEMETRY_CONSENT_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeUpdateTelemetryConsent(
  enabled: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(enabled);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(UPDATE_TELEMETRY_CONSENT_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

// In-memory overrides when storage is unavailable or setItem throws, so an explicit
// opt-out (or opt-in) is always honored for the lifetime of the session.
const usageCounterFailedWriteOverrides = new WeakMap<PreferenceStorageLike, boolean>();
let usageCounterNullStorageOverride: boolean | null = null;

/**
 * Read whether the anonymous, ID-free daily active usage counter (Model 2A) is enabled.
 * Defaults to `true` (opt-out toggle in Settings). Never stores user IDs, cookies, IP, or drawings.
 */
export function readUsageCounterEnabled(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) {
    return usageCounterNullStorageOverride ?? true;
  }
  if (usageCounterFailedWriteOverrides.has(store)) {
    return usageCounterFailedWriteOverrides.get(store)!;
  }
  try {
    const raw = store.getItem(USAGE_COUNTER_ENABLED_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== '0' && raw !== 'false';
  } catch {
    return usageCounterFailedWriteOverrides.get(store) ?? true;
  }
}

export function writeUsageCounterEnabled(
  enabled: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(enabled);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) {
    usageCounterNullStorageOverride = next;
    return next;
  }
  try {
    store.setItem(USAGE_COUNTER_ENABLED_STORAGE_KEY, next ? '1' : '0');
    usageCounterFailedWriteOverrides.delete(store);
  } catch {
    // Storage quota / privacy mode error — retain explicit user choice in memory
    usageCounterFailedWriteOverrides.set(store, next);
  }
  return next;
}

/** Test-only reset helper for in-memory usage-counter preference fallbacks. */
export function _resetUsageCounterPreferenceMemoryForTest(): void {
  usageCounterNullStorageOverride = null;
}

/**
 * Decide whether the startup Default App prompt should be displayed.
 * Keeps prompting on every startup until EITHER:
 * 1) The user explicitly ticked "Don't ask again" (`suppressed === true`), OR
 * 2) Free2dCad is already the active default app for every supported CAD extension.
 * Only prompts when the desktop OS association bridge is available (`status.supported === true`).
 */
export function shouldPromptForDefaultApps(
  status: FileAssociationStatusResponse | null | undefined,
  suppressed: boolean,
): boolean {
  if (suppressed) return false;
  if (!status || !status.supported || status.installerDeclined || !Array.isArray(status.items) || status.items.length === 0) {
    return false;
  }
  return status.items.some((item) => !item.isDefault);
}

/** Normalize raw JSON returned from `/__file-associations` or Tauri IPC into a strictly typed response object. */
export function normalizeFileAssociationStatus(raw: unknown): FileAssociationStatusResponse {
  if (!raw || typeof raw !== 'object') {
    return { supported: false, items: [] };
  }
  const obj = raw as Record<string, unknown>;
  const supported = Boolean(obj.supported);
  const allowedExts = new Set<string>(CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext));
  const items: FileAssociationItem[] = [];
  if (Array.isArray(obj.items)) {
    for (const entry of obj.items) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const extRaw = typeof rec.ext === 'string' ? rec.ext.trim().toLowerCase() : '';
      if (!allowedExts.has(extRaw)) continue;
      const meta = CAD_FILE_ASSOCIATION_DEFAULTS.find((d) => d.ext === extRaw)!;
      items.push({
        ext: meta.ext,
        progId: typeof rec.progId === 'string' ? rec.progId : `Desk2D.${meta.ext.slice(1)}`,
        label: typeof rec.label === 'string' && rec.label ? rec.label : meta.label,
        description: typeof rec.description === 'string' && rec.description ? rec.description : meta.description,
        registered: Boolean(rec.registered),
        isDefault: Boolean(rec.isDefault),
        currentHandler: typeof rec.currentHandler === 'string' ? rec.currentHandler : '',
        userChoiceLocked: Boolean(rec.userChoiceLocked),
      });
    }
  }
  return {
    supported,
    ...(typeof obj.updateCheckSupported === 'boolean'
      ? { updateCheckSupported: obj.updateCheckSupported }
      : {}),
    ...(typeof obj.platform === 'string' ? { platform: obj.platform } : {}),
    ...(typeof obj.launcherPath === 'string' ? { launcherPath: obj.launcherPath } : {}),
    ...(typeof obj.reason === 'string' ? { reason: obj.reason } : {}),
    items,
    ...(Array.isArray(obj.lockedExtensions)
      ? { lockedExtensions: obj.lockedExtensions.filter((v): v is string => typeof v === 'string') }
      : {}),
    ...(typeof obj.openedWindowsSettings === 'boolean'
      ? { openedWindowsSettings: obj.openedWindowsSettings }
      : {}),
    ...(typeof obj.installerDeclined === 'boolean'
      ? { installerDeclined: obj.installerDeclined }
      : {}),
  };
}

export type TauriInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Return the Tauri v2 IPC invoke function when running inside the native Desk2D desktop app, or `null` otherwise. */
export function getTauriInvoke(win?: unknown): TauriInvokeFn | null {
  const target = (win !== undefined ? win : typeof window !== 'undefined' ? window : null) as {
    __TAURI_INTERNALS__?: { invoke?: unknown };
  } | null;
  const invoke = target?.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? (invoke as TauriInvokeFn) : null;
}

export interface DataTransferItemLike {
  kind?: string;
  getAsFile?: () => File | null;
  webkitGetAsEntry?: () => { isDirectory?: boolean; name?: string } | null;
}

export interface DataTransferLike {
  types?: ArrayLike<string> | Iterable<string> | null;
  files?: ArrayLike<File> | null;
  items?: ArrayLike<DataTransferItemLike> | null;
}

/** Check whether a drag event's `DataTransfer` carries OS files from Explorer/Finder. */
export function hasFileDragPayload(dt: DataTransferLike | null | undefined): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  if (dt.types) {
    const typesArr = Array.from(dt.types);
    if (typesArr.some((t) => t === 'Files' || t === 'application/x-moz-file')) return true;
  }
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      if (dt.items[i]?.kind === 'file') return true;
    }
  }
  return false;
}

/**
 * Extract all dropped `File` objects from an HTML5 `DataTransfer` (including WebView2/Explorer drops).
 * Uses `items` first so dropped folders can be detected and skipped cleanly, falling back to `files`.
 */
export function extractDroppedFiles(dt: DataTransferLike | null | undefined): {
  files: File[];
  skippedDirectories: string[];
} {
  const files: File[] = [];
  const skippedDirectories: string[] = [];
  if (!dt) return { files, skippedDirectories };

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (!item || item.kind !== 'file') continue;
      try {
        const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
        if (entry?.isDirectory) {
          skippedDirectories.push(entry.name || 'folder');
          continue;
        }
      } catch {
        // Ignore environments without webkitGetAsEntry support
      }
      const f = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
      if (f) files.push(f);
    }
  }

  if (files.length === 0 && skippedDirectories.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      if (f) files.push(f);
    }
  }

  return { files, skippedDirectories };
}

function normalizeRecentSymbolIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_RECENT_SYMBOLS) break;
  }
  return out;
}

/** Read recently inserted symbol IDs (most recent first) from local storage. */
export function readRecentSymbolIds(storage?: PreferenceStorageLike | null): string[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return [];
  try {
    const raw = store.getItem(RECENT_SYMBOLS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeRecentSymbolIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Prepend one or more inserted symbol IDs to the MRU list, deduplicate, persist, and return the updated list. */
export function recordRecentSymbolIds(
  symbolIds: readonly string[],
  storage?: PreferenceStorageLike | null,
): string[] {
  const existing = readRecentSymbolIds(storage);
  const merged = normalizeRecentSymbolIds([...symbolIds, ...existing]);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(RECENT_SYMBOLS_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return merged;
}

/** Clear the persisted list of recently inserted symbols. */
export function clearRecentSymbolIds(storage?: PreferenceStorageLike | null): string[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(RECENT_SYMBOLS_STORAGE_KEY, '[]');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return [];
}

export const FAVORITE_SYMBOLS_STORAGE_KEY = 'desk2d_favorite_symbols_v1';

/** Read the user's starred Symbol Library items (in starred order). */
export function readFavoriteSymbolIds(storage?: PreferenceStorageLike | null): string[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return [];
  try {
    const raw = store.getItem(FAVORITE_SYMBOLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const v of parsed) {
      if (typeof v === 'string' && v.trim() && !out.includes(v.trim()) && out.length < 64) out.push(v.trim());
    }
    return out;
  } catch {
    return [];
  }
}

/** Star / unstar a Symbol Library item, persist, and return the updated list. */
export function toggleFavoriteSymbolId(symbolId: string, storage?: PreferenceStorageLike | null): string[] {
  const id = symbolId.trim();
  const current = readFavoriteSymbolIds(storage);
  const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id].slice(-64);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(FAVORITE_SYMBOLS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}
