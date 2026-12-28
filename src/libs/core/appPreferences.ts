import { RIBBON_TAB_ORDER, RibbonTabId } from './featureRegistry';

export type DefaultDrawingFormat = 'dwg' | 'dxf' | 'f2d';
export type CadAssociationExt = '.dwg' | '.dxf' | '.f2d' | '.dwt';
export type AppUpdateMode = 'notify' | 'auto' | 'off';

export const DEFAULT_DRAWING_FORMAT_STORAGE_KEY = 'free2dcad_default_drawing_format_v1';
/**
 * New drawings are lossless Desk2D files unless the user picked another type in Settings (owner choice A,
 * 23/12). DWG and DXF stay deliberate choices; opened DWG/DXF files keep their own format.
 */
export const DEFAULT_DRAWING_FORMAT_FALLBACK: DefaultDrawingFormat = 'f2d';
export const DEFAULT_APP_PROMPT_SUPPRESSED_KEY = 'free2dcad_suppress_default_app_prompt_v1';
/** Last file-type selection the user applied (local only; never sent anywhere). */
export const FILE_ASSOC_SELECTION_STORAGE_KEY = 'desk2d_file_assoc_selection_v1';
export const SHOW_PREVIEW_FEATURES_STORAGE_KEY = 'desk2d_show_preview_features_v1';
export const COMMAND_LEARNING_HINTS_STORAGE_KEY = 'desk2d_command_learning_hints_v1';
/**
 * Update mode preference (v2). Automatic updates are the default and no longer depend on the
 * anonymous update statistics opt-in. The v1 value is migrated once by `readAppUpdateMode`.
 */
export const APP_UPDATE_MODE_STORAGE_KEY = 'desk2d_app_update_mode_v2';
/** Pre-v2 update mode key, from when automatic updates required the statistics opt-in. */
export const LEGACY_APP_UPDATE_MODE_STORAGE_KEY = 'desk2d_app_update_mode_v1';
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
  /** Friendly name of the program that currently opens this type (from the desktop host, optional). */
  currentHandlerName?: string;
  /** `false` when this install type cannot offer Desk2D for the type (older Microsoft Store package). */
  available: boolean;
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
  /** Desktop install type reported by the host: "msix" (Microsoft Store), "nsis", "msi", … */
  installKind?: string;
  /** Desk2D cannot register types itself; the user must choose Desk2D in Windows Settings (Store/MSIX). */
  settingsOnly?: boolean;
  /** Selected types this install type cannot offer at all (see `FileAssociationItem.available`). */
  unavailableExtensions?: string[];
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

const PURE_2D_IMPORTS_KEY = 'desk2d_pure_2d_imports_v1';
// In a restricted browser keep the explicit choice for this session, including Turn Off.
let sessionPure2D: boolean | undefined;

export function readPure2DImports(storage?: PreferenceStorageLike | null): boolean {
  if (storage === undefined && sessionPure2D !== undefined) return sessionPure2D;
  try {
    return (storage === undefined ? getDefaultStorage() : storage)?.getItem(PURE_2D_IMPORTS_KEY) === '1';
  } catch {
    return false;
  }
}

export function writePure2DImports(enabled: boolean, storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  try {
    if (store) {
      store.setItem(PURE_2D_IMPORTS_KEY, enabled ? '1' : '0');
      if (storage === undefined) sessionPure2D = undefined;
      return true;
    }
  } catch { /* restricted storage */ }
  if (storage === undefined) sessionPure2D = enabled;
  return false;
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

/**
 * File types the user last chose to open in Desk2D (`null` = never applied a selection). Used so the
 * Default App dialog and the startup prompt respect a type the user deliberately handed back.
 */
export function readFileAssocSelection(storage?: PreferenceStorageLike | null): CadAssociationExt[] | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(FILE_ASSOC_SELECTION_STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const allowed = new Set<string>(CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext));
    return parsed.filter((e): e is CadAssociationExt => typeof e === 'string' && allowed.has(e));
  } catch {
    return null;
  }
}

export function writeFileAssocSelection(
  extensions: readonly string[],
  storage?: PreferenceStorageLike | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;
  const allowed = new Set<string>(CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext));
  try {
    store.setItem(
      FILE_ASSOC_SELECTION_STORAGE_KEY,
      JSON.stringify(Array.from(new Set(extensions.filter((e) => allowed.has(e))))),
    );
  } catch {
    // Ignore storage quota / privacy mode errors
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
 * Default update mode: automatic on every runtime. Automatic updates only download in the
 * background and apply when it is safe (no unsaved edits, no other Desk2D window). Desktop builds
 * install a downloaded update when the user closes Desk2D. Store/MSI/Portable builds cannot
 * install in-app, so for them `auto` means "check automatically and tell me".
 * The arguments are kept for API compatibility; neither changes the default.
 */
export function getDefaultAppUpdateMode(
  _runtime: 'web' | 'tauri' | 'desktop-loopback' | 'unknown' = 'unknown',
  _telemetryConsent = false,
): AppUpdateMode {
  return 'auto';
}

/**
 * Effective update mode. Automatic updates no longer require the anonymous update statistics
 * opt-in (statistics stay opt-in and are sent only with consent), so the mode is returned as is.
 */
export function resolveEffectiveAppUpdateMode(
  mode: AppUpdateMode,
  _telemetryConsent: boolean,
): AppUpdateMode {
  return mode;
}

/**
 * Map a v1 update mode to v2. Under v1, `auto` (and even 1-click) required the statistics opt-in,
 * so `notify` without consent was never a free choice: it becomes `auto`. `notify` with consent
 * was an explicit "ask me first" choice and `off` an explicit opt-out; both are kept.
 */
export function migrateLegacyAppUpdateMode(
  legacyRaw: string | null,
  telemetryConsent: boolean,
): AppUpdateMode | null {
  if (legacyRaw === null) return null;
  const legacy = normalizeAppUpdateMode(legacyRaw, 'auto');
  if (legacy === 'notify' && !telemetryConsent) return 'auto';
  return legacy;
}

export function readAppUpdateMode(
  fallback: AppUpdateMode = 'auto',
  storage?: PreferenceStorageLike | null,
): AppUpdateMode {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return fallback;
  try {
    const raw = store.getItem(APP_UPDATE_MODE_STORAGE_KEY);
    if (raw !== null) return normalizeAppUpdateMode(raw, fallback);
    const migrated = migrateLegacyAppUpdateMode(
      store.getItem(LEGACY_APP_UPDATE_MODE_STORAGE_KEY),
      readUpdateTelemetryConsent(store),
    );
    if (migrated === null) return fallback;
    try {
      store.setItem(APP_UPDATE_MODE_STORAGE_KEY, migrated);
    } catch {
      // Ignore storage quota / privacy mode errors (the migration is recomputed next time)
    }
    return migrated;
  } catch {
    return fallback;
  }
}

export function writeAppUpdateMode(
  mode: AppUpdateMode,
  storage?: PreferenceStorageLike | null,
): AppUpdateMode {
  const normalized = normalizeAppUpdateMode(mode, 'auto');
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
 * 2) Desk2D is already the active default app for every CAD extension this install can offer.
 * Only prompts when the desktop OS association bridge is available (`status.supported === true`).
 * Microsoft Store builds only prompt when another program owns a type: a type with no recorded handler
 * usually opens in Desk2D already (it is the only app offering it).
 */
export function shouldPromptForDefaultApps(
  status: FileAssociationStatusResponse | null | undefined,
  suppressed: boolean,
  /** Last applied selection (`readFileAssocSelection`); types left out on purpose never trigger the prompt. */
  wantedExts?: readonly string[] | null,
): boolean {
  if (suppressed) return false;
  if (!status || !status.supported || status.installerDeclined || !Array.isArray(status.items) || status.items.length === 0) {
    return false;
  }
  const wanted = wantedExts ? new Set(wantedExts) : null;
  return status.items.some(
    (item) =>
      (!wanted || wanted.has(item.ext)) &&
      item.available !== false &&
      !item.isDefault &&
      // Store builds: a type with no recorded handler usually opens in Desk2D already (it is the only app
      // offering it), so only nag when another program actually owns the type.
      !(status.settingsOnly && !(item.currentHandler || '').trim()),
  );
}

/**
 * Types that open in Desk2D now but did not at the previous status (e.g. chosen in Windows Settings while the user had
 * edited the ticks). They are added to BOTH the ticks and the baseline: the user's choice is already done, so it must not
 * show up as a pending change or a hand-back.
 */
export function newlyDesk2DTypes(
  before: ReadonlySet<string> | null,
  items: readonly FileAssociationItem[],
): CadAssociationExt[] {
  if (!before) return [];
  return items.filter((it) => it.available !== false && it.isDefault && !before.has(it.ext)).map((it) => it.ext);
}

/**
 * Types that opened in Desk2D at the previous status but no longer do (e.g. a type Windows kept in Desk2D that the user then
 * moved to another program in Windows Settings). A result naming such a type as "still in Desk2D" is outdated.
 */
export function leftDesk2DTypes(
  before: ReadonlySet<string> | null,
  items: readonly FileAssociationItem[],
): CadAssociationExt[] {
  if (!before) return [];
  return items.filter((it) => before.has(it.ext) && !(it.available !== false && it.isDefault)).map((it) => it.ext);
}

/** Sorted selection key with extra types merged in. */
export function selectionKeyWith(key: string, extra: readonly string[]): string {
  const set = new Set(key ? key.split(',') : []);
  for (const e of extra) set.add(e);
  return Array.from(set).sort().join(',');
}

/** Derived state of Settings → "Windows Default App & File Associations" (pure, unit-tested). */
export interface SettingsFileAssocView {
  /** Ticked types not yet opening in Desk2D (needs "Set as default"). */
  adds: number;
  /** Types opening in Desk2D that the user unticked (hand back). */
  releases: number;
  /** Something to apply: a type to add or hand back, or a selection that differs from the saved choice
   *  (e.g. unticking a type Windows has not confirmed yet). */
  hasChanges: boolean;
  /** Primary button label. */
  applyLabel: 'Set as default' | 'Apply changes';
  /** The same selection was applied already and only hand-backs remain (Windows kept its own choice). */
  onlyStuckReleases: boolean;
  /** Types still opening in Desk2D after this selection was applied (only Windows Settings can change them). */
  keptAfterApply: CadAssociationExt[];
  /** Types the user still has to confirm in Windows Settings. Store builds: every offerable type not in Desk2D. */
  pendingExts: CadAssociationExt[];
  desk2DExts: CadAssociationExt[];
  /** Everything wanted opens in Desk2D: stale guidance is hidden and a green banner is shown. */
  allSet: boolean;
}

export function settingsFileAssocView(
  status: FileAssociationStatusResponse | null | undefined,
  selected: ReadonlySet<string>,
  lastAppliedKey: string | null,
  /** Sorted key of the selection Settings started from (saved choice + types in Desk2D), or the last applied one. */
  baselineKey: string | null = null,
): SettingsFileAssocView {
  const offerable = (status?.items ?? []).filter((it) => it.available !== false);
  const settingsOnly = Boolean(status?.settingsOnly);
  const selectionKey = Array.from(selected).sort().join(',');
  const adds = offerable.filter((it) => selected.has(it.ext) && !it.isDefault).length;
  const releases = offerable.filter((it) => it.isDefault && !selected.has(it.ext)).length;
  const selectionChanged = !settingsOnly && baselineKey !== null && selectionKey !== baselineKey;
  const hasChanges = adds + releases > 0 || selectionChanged;
  const appliedThis = lastAppliedKey === selectionKey;
  const keptExts = offerable.filter((it) => it.isDefault && !selected.has(it.ext)).map((it) => it.ext);
  const keptAfterApply = appliedThis ? keptExts : [];
  // Store builds cannot tick/apply: like the dialog, every offerable type counts as wanted there.
  const pendingExts = offerable
    .filter((it) => (settingsOnly || selected.has(it.ext)) && !it.isDefault)
    .map((it) => it.ext);
  const desk2DExts = offerable.filter((it) => it.isDefault).map((it) => it.ext);
  const allSet =
    Boolean(status?.supported) &&
    desk2DExts.length > 0 &&
    pendingExts.length === 0 &&
    keptAfterApply.length === 0 &&
    (settingsOnly || !hasChanges);
  return {
    adds,
    releases,
    hasChanges,
    applyLabel: adds > 0 && releases === 0 ? 'Set as default' : 'Apply changes',
    onlyStuckReleases: appliedThis && adds === 0 && releases > 0,
    keptAfterApply,
    pendingExts,
    desk2DExts,
    allSet,
  };
}

const KNOWN_HANDLER_NAMES: Record<string, string> = {
  dwgviewr: 'DWG TrueView',
  acad: 'AutoCAD',
  acadlt: 'AutoCAD LT',
  notepad: 'Notepad',
  'notepad++': 'Notepad++',
  freecad: 'FreeCAD',
  librecad: 'LibreCAD',
  draftsight: 'DraftSight',
  desk2d: 'Desk2D',
};

/**
 * Human-readable name of the program that currently opens a file type.
 * Prefers the host-provided name, maps well-known CAD viewers (e.g. `dwgviewr.9128.409` → "DWG TrueView"),
 * and never returns raw packaged-app ProgIDs such as `AppXk2…`.
 */
export function friendlyFileHandlerName(item: Pick<FileAssociationItem, 'currentHandler' | 'currentHandlerName'>): string {
  const raw = (item.currentHandlerName || item.currentHandler || '').trim();
  if (!raw) return '';
  const head = raw.split(/[.\\/ ]/)[0]?.toLowerCase() ?? '';
  if (KNOWN_HANDLER_NAMES[head]) return KNOWN_HANDLER_NAMES[head];
  if (KNOWN_HANDLER_NAMES[raw.toLowerCase()]) return KNOWN_HANDLER_NAMES[raw.toLowerCase()];
  if (/^appx[a-z0-9]{8,}$/i.test(raw)) return 'a Microsoft Store app';
  return raw;
}

export type FileAssociationBadgeTone = 'ok' | 'warn' | 'muted';

/** Status badge shown next to each file type in the Default App dialog and Settings. */
export function describeFileAssociationItem(item: FileAssociationItem, da = false): {
  tone: FileAssociationBadgeTone;
  showHint?: boolean;
  text: string;
  title: string;
} {
  if (item.isDefault) {
    return { tone: 'ok', text: da ? '✓ Åbnes i Desk2D' : '✓ Opens in Desk2D', title: da ? `Filer af typen ${item.ext} åbnes i Desk2D.` : `${item.ext} files open in Desk2D.` };
  }
  if (item.available === false) {
    return {
      tone: 'muted',
      text: da ? 'Ikke i denne Store-version' : 'Not in this Store version',
      title: da ? `Brug Filer → Åbn til ${item.ext} indtil næste opdatering fra Microsoft Store.` : `This Microsoft Store version of Desk2D cannot be chosen for ${item.ext} yet — it arrives with the next Microsoft Store update. Until then open ${item.ext} files with File → Open inside Desk2D.`,
    };
  }
  const handler = friendlyFileHandlerName(item);
  if (handler.toLowerCase() === 'desk2d') {
    // Windows can return the same display name for a different registered handler.
    return {
      tone: 'warn',
      showHint: true,
      text: da ? 'Desk2D · ikke bekræftet' : 'Desk2D · unconfirmed',
      title: da
        ? `Windows viser Desk2D, men tilknytningen er ikke bekræftet. Kontrollér ${item.ext} under Standardapps i Windows.`
        : `Windows reports Desk2D, but the association is unconfirmed. Check ${item.ext} under Default apps in Windows.`,
    };
  }
  if (handler) {
    return {
      tone: 'warn',
      text: da ? `Åbnes i ${handler}` : `Opens in ${handler}`,
      title: da ? `Filer af typen ${item.ext} åbnes i ${handler}.` : `${item.ext} files currently open in ${handler}${item.currentHandler && item.currentHandler !== handler ? ` (${item.currentHandler})` : ''}.`,
    };
  }
  return { tone: 'muted', text: da ? 'Ingen standardapp' : 'No default app', title: da ? `Ingen standardapp er valgt til ${item.ext}.` : `No program is set to open ${item.ext} files.` };
}

/**
 * One clear, actionable sentence after the user applied file associations (or after a refresh),
 * telling what happened and exactly what to click next.
 */
export function describeFileAssociationOutcome(
  status: FileAssociationStatusResponse,
  selected: readonly string[],
  /** Status before the apply: lets the message name types that were handed back to another program. */
  previous?: FileAssociationStatusResponse | null,
): string {
  const sel = new Set(selected.map((e) => e.toLowerCase()));
  const items = status.items.filter((it) => sel.has(it.ext));
  const unavailable = new Set(
    (status.unavailableExtensions ?? items.filter((it) => it.available === false).map((it) => it.ext)).map((e) =>
      e.toLowerCase(),
    ),
  );
  const done = items.filter((it) => it.isDefault).map((it) => it.ext);
  // Unticked types that still open in Desk2D: Windows kept the user's own choice (UserChoice).
  const stillDesk2D = status.items
    .filter((it) => !sel.has(it.ext) && it.available !== false && it.isDefault)
    .map((it) => it.ext);
  const pending = items.filter((it) => !it.isDefault && !unavailable.has(it.ext)).map((it) => it.ext);
  const parts: string[] = [];
  if (pending.length > 0) {
    const opened = status.openedWindowsSettings === true;
    const where = opened
      ? 'In the Windows Settings window that just opened'
      : 'Click "Open Windows Settings", then';
    const lead = status.settingsOnly
      ? ''
      : `Desk2D is registered for ${pending.join(', ')}. Windows asks you to confirm the change yourself. `;
    parts.push(
      `${lead}${where}: ${
        pending.length === 1
          ? `click ${pending[0]}, choose Desk2D, then click "Set default".`
          : `for ${pending.slice(0, -1).join(', ')} and ${pending[pending.length - 1]} one at a time, click the type, choose Desk2D, then click "Set default".`
      } Come back here — the status updates automatically.`,
    );
  } else if (done.length > 0) {
    parts.push(`Done — ${done.join(', ')} ${done.length === 1 ? 'opens' : 'open'} in Desk2D.`);
  }
  if (unavailable.size > 0) {
    const list = Array.from(unavailable).join(', ');
    parts.push(
      `${list}: this Microsoft Store version of Desk2D can't be chosen for these yet — it arrives with the next Microsoft Store update. Until then open them with File → Open in Desk2D.`,
    );
  }
  const wasDesk2D = new Set((previous?.items ?? []).filter((it) => it.isDefault).map((it) => it.ext));
  const handedBack = status.items.filter(
    (it) => wasDesk2D.has(it.ext) && !sel.has(it.ext) && !it.isDefault && it.available !== false,
  );
  if (selected.length === 0 && (handedBack.length > 0 || previous)) {
    parts.push('No file types selected — Desk2D no longer sets itself as the default for CAD files.');
  }
  if (handedBack.length > 0) {
    // One sentence per program (".f2d and .dwt no longer open in Desk2D …"), not one per type.
    const byProgram = new Map<string, string[]>();
    for (const it of handedBack) {
      const name = friendlyFileHandlerName(it);
      byProgram.set(name, [...(byProgram.get(name) ?? []), it.ext]);
    }
    const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
    parts.push(
      Array.from(byProgram, ([name, exts]) => {
        const one = exts.length === 1;
        return name
          ? `${andList(exts)} ${one ? 'opens' : 'open'} in ${name} again.`
          : `${andList(exts)} no longer ${one ? 'opens' : 'open'} in Desk2D (no default app now).`;
      }).join(' '),
    );
  }
  if (stillDesk2D.length > 0) {
    const list = stillDesk2D.join(', ');
    parts.push(
      `Windows still opens ${list} in Desk2D (chosen in Windows Settings, or set for all users by the installer) — only Windows Settings can change that: click "Open Windows Settings", type ${list} under "Set a default for a file type" and choose another program.`,
    );
  }
  if (parts.length === 0) {
    return selected.length === 0
      ? 'No file types selected — Desk2D no longer sets itself as the default for CAD files.'
      : 'Restored previous Windows default apps for all CAD file types.';
  }
  return parts.join(' ');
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
        ...(typeof rec.currentHandlerName === 'string' && rec.currentHandlerName
          ? { currentHandlerName: rec.currentHandlerName }
          : {}),
        available: rec.available !== false,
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
    ...(typeof obj.installKind === 'string' && obj.installKind ? { installKind: obj.installKind } : {}),
    ...(obj.settingsOnly === true ? { settingsOnly: true } : {}),
    ...(Array.isArray(obj.unavailableExtensions)
      ? {
          unavailableExtensions: obj.unavailableExtensions.filter((v): v is string => typeof v === 'string'),
        }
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
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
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
export function extractDroppedFiles(dt: DataTransferLike | null | undefined, onFile?: (file: File, item: DataTransferItemLike) => void): {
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
      if (f) {
        files.push(f);
        onFile?.(f, item);
      }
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
