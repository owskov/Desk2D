/**
 * Unified Desk2D App Updater Coordinator (Web PWA + Native Tauri 2 + Portable ZIP).
 *
 * Privacy & Safety Guarantees:
 * - Zero cookies, zero user identifiers, zero third-party telemetry.
 * - Strictly honors user preference (`notify` | `auto` | `off`), allowing 100% offline/zero-check mode.
 * - Strict HTTPS allowlist for release manifests, downloads, and changelog URLs.
 * - Never restarts or reloads over unsaved CAD edits; in `auto` mode on native Tauri builds,
 *   verified updates are downloaded in the background and only auto-installed on a clean,
 *   empty workspace (otherwise a compact "Restart to update" button appears in the top bar).
 * - Makes ZERO network calls on loopback (`127.0.0.1` / `localhost`) unless the local
 *   Portable ZIP launcher endpoint is confirmed active or the user explicitly triggers a check.
 */
import {
  AppUpdateMode,
  getDefaultAppUpdateMode,
  getTauriInvoke,
  normalizeAppUpdateMode,
  PreferenceStorageLike,
  readAppUpdateMode,
  readSkippedUpdateVersion,
  TauriInvokeFn,
  writeAppUpdateMode,
  writeSkippedUpdateVersion,
} from './appPreferences';
import { detectRuntimeMode } from './diagnostics';
import { applyPendingSwUpdate, checkSwUpdateNow, setSwUpdateMode, SwUpdateState } from './swUpdate';

export type AppUpdateRuntime = 'web' | 'tauri' | 'desktop-loopback' | 'unknown';
export type DesktopPlatform = 'windows' | 'macos' | 'linux' | 'unknown';
export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready-to-restart'
  | 'installing'
  | 'error';

export type AppUpdateSource = 'none' | 'sw' | 'tauri-native' | 'manifest-download';

export interface VersionManifestHighlight {
  tagEn: string;
  tagDa: string;
  en: string;
  da: string;
}

export interface VersionManifestDownloads {
  windowsSetup?: string;
  windowsPortable?: string;
  windowsMsi?: string;
  macosDmg?: string;
  linuxAppImage?: string;
  linuxDeb?: string;
  releasesPage?: string;
}

export interface VersionManifest {
  schemaVersion: number;
  version: string;
  date: string;
  status: 'released' | 'pre-release';
  headlineEn: string;
  headlineDa: string;
  summaryEn: string;
  summaryDa: string;
  changelogUrl: string;
  changelogUrlDa: string;
  highlights: VersionManifestHighlight[];
  downloads: VersionManifestDownloads;
}

export interface AppUpdateReleaseNotes {
  version: string;
  date: string;
  headlineEn: string;
  headlineDa: string;
  summaryEn: string;
  summaryDa: string;
  highlights: VersionManifestHighlight[];
  changelogUrl: string;
  changelogUrlDa: string;
  downloadUrl: string | null;
  downloadLabelEn: string;
  downloadLabelDa: string;
  rawBody?: string;
}

export interface TauriUpdaterCapabilities {
  configured: boolean;
  inAppSupported: boolean;
  platform: DesktopPlatform;
  arch: string;
  bundleKind: string;
  currentVersion: string;
}

export interface TauriUpdateCheckResult {
  available: boolean;
  currentVersion: string;
  version?: string;
  date?: string;
  body?: string;
}

export interface TauriUpdateProgress {
  phase: 'idle' | 'downloading' | 'downloaded' | 'installing' | 'error';
  downloaded: number;
  total: number | null;
  version: string | null;
  error: string | null;
}

export interface AppUpdateState {
  runtime: AppUpdateRuntime;
  mode: AppUpdateMode;
  status: AppUpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  updateSource: AppUpdateSource;
  nativeUpdaterConfigured: boolean;
  nativeInstallSupported: boolean;
  bundleKind: string;
  platform: DesktopPlatform;
  downloadProgress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  releaseNotes: AppUpdateReleaseNotes | null;
  skippedVersion: string | null;
  lastCheckedAt: number | null;
  error: string | null;
  autoUpdateDeferredReason: 'unsaved-work' | 'drawing-open' | null;
}

export const DESK2D_VERSION_MANIFEST_URL = 'https://desk2d.com/version.json';
export const DESK2D_CHANGELOG_URL_EN = 'https://desk2d.com/changelog/';
export const DESK2D_CHANGELOG_URL_DA = 'https://desk2d.com/da/changelog/';
export const DESK2D_RELEASES_URL = 'https://desk2d.com/changelog/';

const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const AUTO_CHECK_STARTUP_DELAY_MS = 4_000;
const MANIFEST_FETCH_TIMEOUT_MS = 8_000;
const PROGRESS_POLL_INTERVAL_MS = 250;

// ---------------------------------------------------------------------------
// SemVer 2.0.0 Parsing & Comparison
// ---------------------------------------------------------------------------

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: unknown): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return { major, minor, patch, prerelease };
}

/**
 * Compare two SemVer 2.0.0 strings.
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either string is invalid.
 */
export function compareSemver(aRaw: string, bRaw: string): -1 | 0 | 1 | null {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) return null;

  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  // Release version has higher precedence than a pre-release version of the same tuple.
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = typeof ai === 'number';
    const bNum = typeof bi === 'number';
    if (aNum && bNum) return (ai as number) < (bi as number) ? -1 : 1;
    // Numeric identifiers always have lower precedence than non-numeric identifiers per SemVer 2.0.0 §11.4.3
    if (aNum !== bNum) return aNum ? -1 : 1;
    return String(ai) < String(bi) ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const cmp = compareSemver(candidate, current);
  return cmp === 1;
}

export function stripLeadingV(version: string): string {
  return version.trim().replace(/^v/i, '');
}

// ---------------------------------------------------------------------------
// Strict HTTPS URL Allowlist & Manifest Validation
// ---------------------------------------------------------------------------

export function isAllowedUpdateUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\u0000-\u001F\s\\"'`<>]/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    if (host === 'desk2d.com' || host === 'www.desk2d.com') return true;
    if (host === 'github.com' && u.pathname.startsWith('/owskov/Desk2D/')) return true;
    return false;
  } catch {
    return false;
  }
}

function safeAllowlistedUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return isAllowedUpdateUrl(trimmed) ? trimmed : undefined;
}

function safeInlineText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function parseVersionManifest(raw: unknown): VersionManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const versionRaw = typeof obj.version === 'string' ? stripLeadingV(obj.version) : '';
  if (!parseSemver(versionRaw)) return null;

  const statusRaw = obj.status === 'pre-release' ? 'pre-release' : 'released';
  const date = safeInlineText(obj.date, 32);
  const headlineEn = safeInlineText(obj.headlineEn, 240);
  const headlineDa = safeInlineText(obj.headlineDa, 240) || headlineEn;
  const summaryEn = safeInlineText(obj.summaryEn, 800);
  const summaryDa = safeInlineText(obj.summaryDa, 800) || summaryEn;
  const changelogUrl = safeAllowlistedUrl(obj.changelogUrl) ?? DESK2D_CHANGELOG_URL_EN;
  const changelogUrlDa = safeAllowlistedUrl(obj.changelogUrlDa) ?? DESK2D_CHANGELOG_URL_DA;

  const highlights: VersionManifestHighlight[] = [];
  if (Array.isArray(obj.highlights)) {
    for (const entry of obj.highlights.slice(0, 8)) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const en = safeInlineText(rec.en, 360);
      const da = safeInlineText(rec.da, 360) || en;
      if (!en && !da) continue;
      const tagEn = safeInlineText(rec.tagEn, 60);
      const tagDa = safeInlineText(rec.tagDa, 60) || tagEn;
      highlights.push({ tagEn, tagDa, en, da });
    }
  }

  const dlRaw =
    obj.downloads && typeof obj.downloads === 'object' && !Array.isArray(obj.downloads)
      ? (obj.downloads as Record<string, unknown>)
      : {};
  const downloads: VersionManifestDownloads = {
    ...(safeAllowlistedUrl(dlRaw.windowsSetup) ? { windowsSetup: safeAllowlistedUrl(dlRaw.windowsSetup) } : {}),
    ...(safeAllowlistedUrl(dlRaw.windowsPortable) ? { windowsPortable: safeAllowlistedUrl(dlRaw.windowsPortable) } : {}),
    ...(safeAllowlistedUrl(dlRaw.windowsMsi) ? { windowsMsi: safeAllowlistedUrl(dlRaw.windowsMsi) } : {}),
    ...(safeAllowlistedUrl(dlRaw.macosDmg) ? { macosDmg: safeAllowlistedUrl(dlRaw.macosDmg) } : {}),
    ...(safeAllowlistedUrl(dlRaw.linuxAppImage) ? { linuxAppImage: safeAllowlistedUrl(dlRaw.linuxAppImage) } : {}),
    ...(safeAllowlistedUrl(dlRaw.linuxDeb) ? { linuxDeb: safeAllowlistedUrl(dlRaw.linuxDeb) } : {}),
    ...(safeAllowlistedUrl(dlRaw.releasesPage) ? { releasesPage: safeAllowlistedUrl(dlRaw.releasesPage) } : {}),
  };

  return {
    schemaVersion: typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 1,
    version: versionRaw,
    date,
    status: statusRaw,
    headlineEn,
    headlineDa,
    summaryEn,
    summaryDa,
    changelogUrl,
    changelogUrlDa,
    highlights,
    downloads,
  };
}

// ---------------------------------------------------------------------------
// Platform & Download Resolution
// ---------------------------------------------------------------------------

export function normalizeDesktopPlatform(raw: unknown): DesktopPlatform {
  const s = String(raw ?? '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin')) return 'macos';
  if (s.includes('linux')) return 'linux';
  return 'unknown';
}

export function detectDesktopPlatform(nav?: { platform?: string; userAgent?: string } | null): DesktopPlatform {
  const source = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
  if (!source) return 'unknown';
  const combined = `${source.platform ?? ''} ${source.userAgent ?? ''}`;
  return normalizeDesktopPlatform(combined);
}

export function selectManifestDownload(
  manifest: VersionManifest,
  platform: DesktopPlatform,
  bundleKind: string,
): { url: string; labelEn: string; labelDa: string } {
  const dl = manifest.downloads;
  const fallback = dl.releasesPage ?? DESK2D_RELEASES_URL;

  if (bundleKind === 'portable') {
    if (dl.windowsPortable) {
      return {
        url: dl.windowsPortable,
        labelEn: `Download Portable ZIP (v${manifest.version})`,
        labelDa: `Hent Portabel ZIP (v${manifest.version})`,
      };
    }
  }

  if (bundleKind === 'deb') {
    if (dl.linuxDeb) {
      return {
        url: dl.linuxDeb,
        labelEn: `Download Linux .deb (v${manifest.version})`,
        labelDa: `Hent Linux .deb (v${manifest.version})`,
      };
    }
  }

  if (platform === 'windows') {
    if (dl.windowsSetup) {
      return {
        url: dl.windowsSetup,
        labelEn: `Download Windows Installer (v${manifest.version})`,
        labelDa: `Hent Windows-installer (v${manifest.version})`,
      };
    }
    if (dl.windowsPortable) {
      return {
        url: dl.windowsPortable,
        labelEn: `Download Windows Portable ZIP (v${manifest.version})`,
        labelDa: `Hent Windows Portabel ZIP (v${manifest.version})`,
      };
    }
  }

  if (platform === 'macos' && dl.macosDmg) {
    return {
      url: dl.macosDmg,
      labelEn: `Download macOS .dmg (v${manifest.version})`,
      labelDa: `Hent macOS .dmg (v${manifest.version})`,
    };
  }

  if (platform === 'linux') {
    if (bundleKind === 'appimage' && dl.linuxAppImage) {
      return {
        url: dl.linuxAppImage,
        labelEn: `Download Linux AppImage (v${manifest.version})`,
        labelDa: `Hent Linux AppImage (v${manifest.version})`,
      };
    }
    if (dl.linuxAppImage) {
      return {
        url: dl.linuxAppImage,
        labelEn: `Download Linux AppImage (v${manifest.version})`,
        labelDa: `Hent Linux AppImage (v${manifest.version})`,
      };
    }
    if (dl.linuxDeb) {
      return {
        url: dl.linuxDeb,
        labelEn: `Download Linux .deb (v${manifest.version})`,
        labelDa: `Hent Linux .deb (v${manifest.version})`,
      };
    }
  }

  return {
    url: fallback,
    labelEn: `Download Desk2D v${manifest.version}`,
    labelDa: `Hent Desk2D v${manifest.version}`,
  };
}

export async function openAllowedUpdateUrl(url: string, win?: Window | null): Promise<boolean> {
  const trimmed = url.trim();
  if (!isAllowedUpdateUrl(trimmed)) return false;
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null;
  const tauriInvoke = getTauriInvoke(targetWin);
  if (tauriInvoke) {
    try {
      const ok = await tauriInvoke('open_external_url', { url: trimmed });
      if (ok === true) return true;
    } catch {
      // Fall through to browser open fallback
    }
  }
  if (targetWin && typeof targetWin.open === 'function') {
    targetWin.open(trimmed, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tauri IPC Helpers (zero extra npm dependencies)
// ---------------------------------------------------------------------------

function normalizeCapabilities(raw: unknown, fallbackVersion: string): TauriUpdaterCapabilities | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  return {
    configured: Boolean(obj.configured),
    inAppSupported: Boolean(obj.inAppSupported),
    platform: normalizeDesktopPlatform(obj.platform),
    arch: typeof obj.arch === 'string' ? obj.arch : 'unknown',
    bundleKind: typeof obj.bundleKind === 'string' ? obj.bundleKind : 'unknown',
    currentVersion:
      typeof obj.currentVersion === 'string' && obj.currentVersion.trim()
        ? stripLeadingV(obj.currentVersion)
        : stripLeadingV(fallbackVersion),
  };
}

function normalizeCheckResult(raw: unknown, fallbackVersion: string): TauriUpdateCheckResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const available = Boolean(obj.available);
  const version = typeof obj.version === 'string' && obj.version.trim() ? stripLeadingV(obj.version) : undefined;
  return {
    available: available && Boolean(version),
    currentVersion:
      typeof obj.currentVersion === 'string' && obj.currentVersion.trim()
        ? stripLeadingV(obj.currentVersion)
        : stripLeadingV(fallbackVersion),
    ...(version ? { version } : {}),
    ...(typeof obj.date === 'string' && obj.date.trim() ? { date: obj.date.trim() } : {}),
    ...(typeof obj.body === 'string' && obj.body.trim() ? { body: obj.body.trim() } : {}),
  };
}

function normalizeProgress(raw: unknown): TauriUpdateProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const phaseRaw = typeof obj.phase === 'string' ? obj.phase : 'idle';
  const phase: TauriUpdateProgress['phase'] =
    phaseRaw === 'downloading' || phaseRaw === 'downloaded' || phaseRaw === 'installing' || phaseRaw === 'error'
      ? phaseRaw
      : 'idle';
  const downloaded = typeof obj.downloaded === 'number' && Number.isFinite(obj.downloaded) ? Math.max(0, obj.downloaded) : 0;
  const total = typeof obj.total === 'number' && Number.isFinite(obj.total) && obj.total > 0 ? obj.total : null;
  return {
    phase,
    downloaded,
    total,
    version: typeof obj.version === 'string' ? obj.version : null,
    error: typeof obj.error === 'string' ? obj.error : null,
  };
}

// ---------------------------------------------------------------------------
// Unified Reactive Updater Coordinator
// ---------------------------------------------------------------------------

type UpdateListener = (state: AppUpdateState) => void;

export interface InitAppUpdaterOptions {
  currentVersion: string;
  runtime?: AppUpdateRuntime;
  storage?: PreferenceStorageLike | null;
  fetchFn?: typeof fetch;
  tauriInvoke?: TauriInvokeFn | null;
  platform?: DesktopPlatform;
  /** Override startup delay in ms (tests can pass 0 or Infinity to disable auto timer). */
  startupDelayMs?: number;
}

const listeners = new Set<UpdateListener>();

let initialized = false;
let storageRef: PreferenceStorageLike | null | undefined = undefined;
let fetchImpl: typeof fetch | null = null;
let tauriInvokeOverride: TauriInvokeFn | null | undefined = undefined;
let hasUnsavedWork = false;
let hasUserDrawingOpen = false;
let loopbackLauncherReady = false;
let swUpdateWaiting = false;
let checkInFlight: Promise<AppUpdateState> | null = null;
let autoDownloadTriggeredVersion: string | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let periodicTimer: ReturnType<typeof setInterval> | null = null;
let visibilityHandler: (() => void) | null = null;

function createInitialState(
  currentVersion = '1.0.0',
  runtime: AppUpdateRuntime = 'unknown',
  platform: DesktopPlatform = 'unknown',
): AppUpdateState {
  return {
    runtime,
    mode: getDefaultAppUpdateMode(runtime),
    status: 'idle',
    currentVersion: stripLeadingV(currentVersion),
    availableVersion: null,
    updateSource: 'none',
    nativeUpdaterConfigured: false,
    nativeInstallSupported: false,
    bundleKind: runtime === 'web' ? 'web' : runtime === 'desktop-loopback' ? 'portable' : 'unknown',
    platform,
    downloadProgress: null,
    downloadedBytes: 0,
    totalBytes: null,
    releaseNotes: null,
    skippedVersion: null,
    lastCheckedAt: null,
    error: null,
    autoUpdateDeferredReason: null,
  };
}

let state: AppUpdateState = createInitialState();

function emit(): void {
  const snapshot: AppUpdateState = {
    ...state,
    releaseNotes: state.releaseNotes ? { ...state.releaseNotes, highlights: [...state.releaseNotes.highlights] } : null,
  };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Isolate subscriber errors
    }
  }
}

function patchState(patch: Partial<AppUpdateState>): void {
  state = { ...state, ...patch };
  emit();
}

function getActiveFetch(): typeof fetch | null {
  if (fetchImpl) return fetchImpl;
  if (typeof fetch === 'function') return fetch;
  return null;
}

function getActiveTauriInvoke(): TauriInvokeFn | null {
  if (tauriInvokeOverride !== undefined) return tauriInvokeOverride;
  return getTauriInvoke();
}

async function fetchManifestFromUrl(url: string): Promise<VersionManifest | null> {
  const doFetch = getActiveFetch();
  if (!doFetch) return null;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), MANIFEST_FETCH_TIMEOUT_MS) : null;
  try {
    const res = await doFetch(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: ctrl?.signal,
    });
    if (!res.ok) return null;
    const raw = await res.json();
    return parseVersionManifest(raw);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildReleaseNotesFromManifest(
  manifest: VersionManifest,
  platform: DesktopPlatform,
  bundleKind: string,
  fallbackBody?: string,
): AppUpdateReleaseNotes {
  const dl = selectManifestDownload(manifest, platform, bundleKind);
  return {
    version: manifest.version,
    date: manifest.date,
    headlineEn: manifest.headlineEn,
    headlineDa: manifest.headlineDa,
    summaryEn: manifest.summaryEn,
    summaryDa: manifest.summaryDa,
    highlights: manifest.highlights,
    changelogUrl: manifest.changelogUrl,
    changelogUrlDa: manifest.changelogUrlDa,
    downloadUrl: dl.url,
    downloadLabelEn: dl.labelEn,
    downloadLabelDa: dl.labelDa,
    ...(fallbackBody ? { rawBody: fallbackBody } : {}),
  };
}

function buildFallbackReleaseNotes(version: string, date?: string, body?: string): AppUpdateReleaseNotes {
  return {
    version,
    date: date ?? '',
    headlineEn: `Desk2D v${version} is ready`,
    headlineDa: `Desk2D v${version} er klar`,
    summaryEn: body?.trim() || 'Includes the latest 2D CAD improvements and fixes.',
    summaryDa: body?.trim() || 'Indeholder de nyeste 2D CAD-forbedringer og fejlrettelser.',
    highlights: [],
    changelogUrl: DESK2D_CHANGELOG_URL_EN,
    changelogUrlDa: DESK2D_CHANGELOG_URL_DA,
    downloadUrl: DESK2D_RELEASES_URL,
    downloadLabelEn: `Download Desk2D v${version}`,
    downloadLabelDa: `Hent Desk2D v${version}`,
    ...(body ? { rawBody: body } : {}),
  };
}

function shouldSuppressForSkipped(version: string, manual: boolean): boolean {
  if (manual) return false;
  return Boolean(state.skippedVersion && compareSemver(version, state.skippedVersion) === 0);
}

async function runNativeAutoDownloadAndMaybeInstall(version: string): Promise<void> {
  if (autoDownloadTriggeredVersion === version) return;
  autoDownloadTriggeredVersion = version;
  const invoke = getActiveTauriInvoke();
  if (!invoke || !state.nativeUpdaterConfigured || !state.nativeInstallSupported) return;

  patchState({
    status: 'downloading',
    downloadProgress: 0,
    downloadedBytes: 0,
    totalBytes: null,
    error: null,
  });

  const pollId = setInterval(() => {
    void invoke('get_desktop_update_progress')
      .then((raw) => {
        const prog = normalizeProgress(raw);
        if (!prog) return;
        const pct = prog.total ? Math.min(100, Math.round((prog.downloaded / prog.total) * 100)) : null;
        patchState({
          downloadedBytes: prog.downloaded,
          totalBytes: prog.total,
          downloadProgress: pct,
        });
      })
      .catch(() => undefined);
  }, PROGRESS_POLL_INTERVAL_MS);

  try {
    await invoke('download_desktop_update');
    clearInterval(pollId);

    // Safety invariant: only auto-restart on a clean, untouched workspace.
    if (state.mode === 'auto' && !hasUnsavedWork && !hasUserDrawingOpen) {
      patchState({
        status: 'installing',
        downloadProgress: 100,
        autoUpdateDeferredReason: null,
        error: null,
      });
      await invoke('install_desktop_update');
      return;
    }

    patchState({
      status: 'ready-to-restart',
      downloadProgress: 100,
      autoUpdateDeferredReason: hasUnsavedWork ? 'unsaved-work' : 'drawing-open',
      error: null,
    });
  } catch (err) {
    clearInterval(pollId);
    // Keep the update cleanly actionable as 'available' (don't trap the user in an error state on background auto-download)
    patchState({
      status: 'available',
      downloadProgress: null,
      error: err instanceof Error ? err.message : 'Background update download failed.',
    });
  }
}

export function getAppUpdateState(): AppUpdateState {
  return {
    ...state,
    releaseNotes: state.releaseNotes ? { ...state.releaseNotes, highlights: [...state.releaseNotes.highlights] } : null,
  };
}

export function subscribeAppUpdate(listener: UpdateListener): () => void {
  listeners.add(listener);
  listener(getAppUpdateState());
  return () => {
    listeners.delete(listener);
  };
}

export function setAppUpdateSafetyContext(ctx: {
  hasUnsavedWork: boolean;
  hasUserDrawingOpen: boolean;
}): void {
  hasUnsavedWork = Boolean(ctx.hasUnsavedWork);
  hasUserDrawingOpen = Boolean(ctx.hasUserDrawingOpen);
  if (state.status === 'ready-to-restart' && state.autoUpdateDeferredReason) {
    const nextReason = hasUnsavedWork ? 'unsaved-work' : hasUserDrawingOpen ? 'drawing-open' : null;
    if (nextReason !== state.autoUpdateDeferredReason) {
      patchState({ autoUpdateDeferredReason: nextReason });
    }
  }
}

export function syncSwUpdateToAppUpdater(swState: SwUpdateState): void {
  swUpdateWaiting = Boolean(swState.updateAvailable);
  if (state.runtime !== 'web') return;
  if (swUpdateWaiting) {
    patchState({
      status: 'ready-to-restart',
      updateSource: 'sw',
      autoUpdateDeferredReason: hasUnsavedWork ? 'unsaved-work' : null,
      error: null,
    });
  }
}

export function notifyLoopbackLauncherAvailable(supported: boolean): void {
  const prev = loopbackLauncherReady;
  loopbackLauncherReady = Boolean(supported);
  if (!prev && loopbackLauncherReady && initialized && state.runtime === 'desktop-loopback' && state.mode !== 'off') {
    void checkForAppUpdates({ manual: false });
  }
}

export function setAppUpdateMode(mode: AppUpdateMode): AppUpdateMode {
  const normalized = writeAppUpdateMode(normalizeAppUpdateMode(mode, getDefaultAppUpdateMode(state.runtime)), storageRef);
  setSwUpdateMode(normalized);
  patchState({ mode: normalized });
  if (normalized === 'auto' && state.status === 'available' && state.updateSource === 'tauri-native' && state.availableVersion) {
    void runNativeAutoDownloadAndMaybeInstall(state.availableVersion);
  }
  return normalized;
}

export function skipAvailableAppUpdate(): void {
  if (!state.availableVersion) return;
  const skipped = writeSkippedUpdateVersion(state.availableVersion, storageRef);
  patchState({
    skippedVersion: skipped,
    status: 'up-to-date',
    availableVersion: null,
    updateSource: 'none',
    autoUpdateDeferredReason: null,
    error: null,
  });
}

async function performCheckForAppUpdates(manual: boolean): Promise<AppUpdateState> {
  if (!manual && state.mode === 'off') {
    return getAppUpdateState();
  }

  // Never make loopback update requests unless the Portable ZIP launcher confirmed it is running
  // (protects Test Lab static server & Suite 01 zero-network / zero-console-error gates).
  if (state.runtime === 'desktop-loopback' && !loopbackLauncherReady && !manual) {
    return getAppUpdateState();
  }

  // Do not interrupt an active download/install with a background re-check.
  if (!manual && (state.status === 'downloading' || state.status === 'installing' || state.status === 'ready-to-restart')) {
    return getAppUpdateState();
  }

  const prevStatus = state.status;
  patchState({ status: 'checking', error: null });

  const now = Date.now();
  const invoke = getActiveTauriInvoke();

  // 1) Native Tauri Desktop path
  if (state.runtime === 'tauri' && invoke) {
    let caps = {
      configured: state.nativeUpdaterConfigured,
      inAppSupported: state.nativeInstallSupported,
      platform: state.platform,
      arch: 'unknown',
      bundleKind: state.bundleKind,
      currentVersion: state.currentVersion,
    };
    try {
      const rawCaps = await invoke('get_updater_capabilities');
      const parsedCaps = normalizeCapabilities(rawCaps, state.currentVersion);
      if (parsedCaps) {
        caps = parsedCaps;
        patchState({
          nativeUpdaterConfigured: parsedCaps.configured,
          nativeInstallSupported: parsedCaps.inAppSupported,
          platform: parsedCaps.platform !== 'unknown' ? parsedCaps.platform : state.platform,
          bundleKind: parsedCaps.bundleKind,
          currentVersion: parsedCaps.currentVersion,
        });
      }
    } catch {
      // Older or custom Tauri host without updater commands -> fall back to manifest check
    }

    // Fetch bilingual release notes & download fallbacks from desk2d.com/version.json (allowed by Tauri CSP)
    const manifestPromise = fetchManifestFromUrl(DESK2D_VERSION_MANIFEST_URL);

    // 1a) Native signed Tauri updater check (when configured & supported for this bundle)
    if (caps.configured && caps.inAppSupported) {
      try {
        const rawCheck = await invoke('check_desktop_update');
        const result = normalizeCheckResult(rawCheck, caps.currentVersion);
        const manifest = await manifestPromise;

        if (result?.available && result.version && isNewerVersion(result.version, caps.currentVersion)) {
          if (shouldSuppressForSkipped(result.version, manual)) {
            patchState({ status: 'up-to-date', lastCheckedAt: now, error: null });
            return getAppUpdateState();
          }
          const notes =
            manifest && compareSemver(manifest.version, result.version) === 0
              ? buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind, result.body)
              : buildFallbackReleaseNotes(result.version, result.date, result.body);

          patchState({
            status: 'available',
            availableVersion: result.version,
            updateSource: 'tauri-native',
            releaseNotes: notes,
            lastCheckedAt: now,
            error: null,
          });

          if (state.mode === 'auto' && !manual) {
            void runNativeAutoDownloadAndMaybeInstall(result.version);
          }
          return getAppUpdateState();
        }

        // If native updater says up-to-date, also check if version.json announces a newer release
        // (e.g. if GitHub latest.json hasn't propagated yet or platform artifact is download-only)
        if (manifest && isNewerVersion(manifest.version, caps.currentVersion)) {
          if (shouldSuppressForSkipped(manifest.version, manual)) {
            patchState({ status: 'up-to-date', lastCheckedAt: now, error: null });
            return getAppUpdateState();
          }
          patchState({
            status: 'available',
            availableVersion: manifest.version,
            updateSource: 'manifest-download',
            releaseNotes: buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind),
            lastCheckedAt: now,
            error: null,
          });
          return getAppUpdateState();
        }

        patchState({
          status: 'up-to-date',
          availableVersion: null,
          updateSource: 'none',
          releaseNotes: manifest ? buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind) : null,
          lastCheckedAt: now,
          error: null,
        });
        return getAppUpdateState();
      } catch (err) {
        const manifest = await manifestPromise;
        if (manifest && isNewerVersion(manifest.version, caps.currentVersion)) {
          if (!shouldSuppressForSkipped(manifest.version, manual)) {
            patchState({
              status: 'available',
              availableVersion: manifest.version,
              updateSource: 'manifest-download',
              releaseNotes: buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind),
              lastCheckedAt: now,
              error: null,
            });
            return getAppUpdateState();
          }
        }
        patchState({
          status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
          lastCheckedAt: now,
          error: manual
            ? err instanceof Error
              ? err.message
              : 'Could not check for updates (offline or server unreachable).'
            : null,
        });
        return getAppUpdateState();
      }
    }

    // 1b) Tauri fallback (Linux .deb or unsigned local build): check desk2d.com/version.json
    const manifest = await manifestPromise;
    if (!manifest) {
      patchState({
        status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'Could not reach desk2d.com to check for updates (offline?).' : null,
      });
      return getAppUpdateState();
    }
    if (isNewerVersion(manifest.version, caps.currentVersion) && !shouldSuppressForSkipped(manifest.version, manual)) {
      patchState({
        status: 'available',
        availableVersion: manifest.version,
        updateSource: 'manifest-download',
        releaseNotes: buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind),
        lastCheckedAt: now,
        error: null,
      });
      return getAppUpdateState();
    }
    patchState({
      status: 'up-to-date',
      availableVersion: null,
      updateSource: 'none',
      releaseNotes: buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind),
      lastCheckedAt: now,
      error: null,
    });
    return getAppUpdateState();
  }

  // 2) Portable ZIP / Windows loopback launcher path (`/__check-update`)
  if (state.runtime === 'desktop-loopback') {
    if (!loopbackLauncherReady) {
      patchState({
        status: manual ? 'up-to-date' : 'idle',
        lastCheckedAt: now,
        error: null,
      });
      return getAppUpdateState();
    }
    const manifest = await fetchManifestFromUrl('/__check-update');
    if (!manifest) {
      patchState({
        status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'Could not check for updates right now (offline or launcher unavailable).' : null,
      });
      return getAppUpdateState();
    }
    if (isNewerVersion(manifest.version, state.currentVersion) && !shouldSuppressForSkipped(manifest.version, manual)) {
      patchState({
        status: 'available',
        availableVersion: manifest.version,
        updateSource: 'manifest-download',
        releaseNotes: buildReleaseNotesFromManifest(manifest, state.platform, 'portable'),
        lastCheckedAt: now,
        error: null,
      });
      return getAppUpdateState();
    }
    patchState({
      status: 'up-to-date',
      availableVersion: null,
      updateSource: 'none',
      releaseNotes: buildReleaseNotesFromManifest(manifest, state.platform, 'portable'),
      lastCheckedAt: now,
      error: null,
    });
    return getAppUpdateState();
  }

  // 3) Online Web / PWA path (`desk2d.com/app/`) — strictly same-origin (`/version.json` + `./sw.js`)
  if (state.runtime === 'web') {
    const [swHasUpdate, manifest] = await Promise.all([
      checkSwUpdateNow(),
      fetchManifestFromUrl('/version.json'),
    ]);

    const manifestIsNewer = Boolean(manifest && isNewerVersion(manifest.version, state.currentVersion));
    if (swHasUpdate || swUpdateWaiting) {
      patchState({
        status: 'ready-to-restart',
        availableVersion: manifestIsNewer && manifest ? manifest.version : state.availableVersion,
        updateSource: 'sw',
        releaseNotes: manifest ? buildReleaseNotesFromManifest(manifest, state.platform, 'web') : state.releaseNotes,
        lastCheckedAt: now,
        autoUpdateDeferredReason: hasUnsavedWork ? 'unsaved-work' : null,
        error: null,
      });
      return getAppUpdateState();
    }

    if (manifestIsNewer && manifest && !shouldSuppressForSkipped(manifest.version, manual)) {
      patchState({
        status: 'available',
        availableVersion: manifest.version,
        updateSource: 'sw',
        releaseNotes: buildReleaseNotesFromManifest(manifest, state.platform, 'web'),
        lastCheckedAt: now,
        error: null,
      });
      return getAppUpdateState();
    }

    if (!manifest && manual) {
      patchState({
        status: 'up-to-date',
        lastCheckedAt: now,
        error: null,
      });
      return getAppUpdateState();
    }

    patchState({
      status: 'up-to-date',
      availableVersion: null,
      updateSource: 'none',
      releaseNotes: manifest ? buildReleaseNotesFromManifest(manifest, state.platform, 'web') : state.releaseNotes,
      lastCheckedAt: now,
      error: null,
    });
    return getAppUpdateState();
  }

  patchState({ status: 'up-to-date', lastCheckedAt: now, error: null });
  return getAppUpdateState();
}

export function checkForAppUpdates(options?: { manual?: boolean }): Promise<AppUpdateState> {
  const manual = Boolean(options?.manual);
  if (checkInFlight) return checkInFlight;
  const run = performCheckForAppUpdates(manual).finally(() => {
    checkInFlight = null;
  });
  checkInFlight = run;
  return run;
}

/**
 * Execute the primary update action when the user clicks "Update Now" / "Download & Install" / "Restart":
 * - Web PWA: activates waiting SW (or reloads cleanly to fetch the newest bundle).
 * - Native Tauri updater: downloads (if not yet staged), verifies Ed25519 signature, installs & restarts.
 * - Manifest download fallback (Portable ZIP, Linux .deb, unsigned Tauri): opens the allowlisted download URL.
 */
export async function applyAppUpdate(): Promise<{ ok: boolean; action: 'reloaded' | 'installed' | 'opened-download' | 'noop'; error?: string }> {
  // 1) Web PWA reload
  if (state.runtime === 'web' || state.updateSource === 'sw') {
    patchState({ status: 'installing', error: null });
    applyPendingSwUpdate();
    return { ok: true, action: 'reloaded' };
  }

  // 2) Native Tauri in-app updater
  const invoke = getActiveTauriInvoke();
  if (state.updateSource === 'tauri-native' && invoke && state.nativeUpdaterConfigured && state.nativeInstallSupported) {
    const needsDownload = state.status !== 'ready-to-restart';
    let pollId: ReturnType<typeof setInterval> | null = null;
    try {
      if (needsDownload) {
        patchState({
          status: 'downloading',
          downloadProgress: 0,
          downloadedBytes: 0,
          totalBytes: null,
          error: null,
        });
        pollId = setInterval(() => {
          void invoke('get_desktop_update_progress')
            .then((raw) => {
              const prog = normalizeProgress(raw);
              if (!prog) return;
              const pct = prog.total ? Math.min(100, Math.round((prog.downloaded / prog.total) * 100)) : null;
              patchState({
                downloadedBytes: prog.downloaded,
                totalBytes: prog.total,
                downloadProgress: pct,
              });
            })
            .catch(() => undefined);
        }, PROGRESS_POLL_INTERVAL_MS);
        await invoke('download_desktop_update');
        clearInterval(pollId);
        pollId = null;
      }

      patchState({
        status: 'installing',
        downloadProgress: 100,
        error: null,
      });
      await invoke('install_desktop_update');
      return { ok: true, action: 'installed' };
    } catch (err) {
      if (pollId) clearInterval(pollId);
      const msg = err instanceof Error ? err.message : 'Update installation failed.';
      patchState({
        status: 'error',
        downloadProgress: null,
        error: msg,
      });
      return { ok: false, action: 'noop', error: msg };
    }
  }

  // 3) Direct download fallback (Portable ZIP, Linux .deb, unsigned Tauri)
  const dlUrl = state.releaseNotes?.downloadUrl ?? DESK2D_RELEASES_URL;
  const opened = await openAllowedUpdateUrl(dlUrl);
  if (opened) {
    return { ok: true, action: 'opened-download' };
  }
  const msg = 'Could not open the download link in your browser.';
  patchState({ error: msg });
  return { ok: false, action: 'noop', error: msg };
}

export function initAppUpdater(options: InitAppUpdaterOptions): void {
  if (initialized) return;
  initialized = true;

  storageRef = options.storage;
  fetchImpl = options.fetchFn ?? null;
  tauriInvokeOverride = options.tauriInvoke;

  const runtime = options.runtime ?? detectRuntimeMode();
  const platform = options.platform ?? detectDesktopPlatform();
  const defaultMode = getDefaultAppUpdateMode(runtime);
  const mode = readAppUpdateMode(defaultMode, storageRef);
  const skippedVersion = readSkippedUpdateVersion(storageRef);

  setSwUpdateMode(mode);

  state = {
    ...createInitialState(options.currentVersion, runtime, platform),
    mode,
    skippedVersion,
  };
  emit();

  // Automatically check in Tauri & Web (NOT desktop-loopback until Portable ZIP launcher confirms active!)
  const delay = options.startupDelayMs ?? AUTO_CHECK_STARTUP_DELAY_MS;
  if (mode !== 'off' && Number.isFinite(delay) && (runtime === 'tauri' || runtime === 'web')) {
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (state.mode !== 'off') {
        void checkForAppUpdates({ manual: false });
      }
    }, Math.max(0, delay));
  }

  if (Number.isFinite(delay) && (runtime === 'tauri' || runtime === 'web' || runtime === 'desktop-loopback')) {
    periodicTimer = setInterval(() => {
      if (state.mode !== 'off') {
        void checkForAppUpdates({ manual: false });
      }
    }, AUTO_CHECK_INTERVAL_MS);

    if (typeof document !== 'undefined') {
      visibilityHandler = () => {
        if (document.visibilityState !== 'visible' || state.mode === 'off') return;
        const last = state.lastCheckedAt ?? 0;
        if (Date.now() - last >= AUTO_CHECK_INTERVAL_MS) {
          void checkForAppUpdates({ manual: false });
        }
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
  }
}

export function hasActionableAppUpdate(s: AppUpdateState): boolean {
  return (
    s.status === 'available' ||
    s.status === 'downloading' ||
    s.status === 'ready-to-restart' ||
    s.status === 'installing'
  );
}

/** Test-only reset helper (no-op in production runtime). */
export function _resetAppUpdaterForTest(): void {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (periodicTimer) {
    clearInterval(periodicTimer);
    periodicTimer = null;
  }
  if (visibilityHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
  initialized = false;
  storageRef = undefined;
  fetchImpl = null;
  tauriInvokeOverride = undefined;
  hasUnsavedWork = false;
  hasUserDrawingOpen = false;
  loopbackLauncherReady = false;
  swUpdateWaiting = false;
  checkInFlight = null;
  autoDownloadTriggeredVersion = null;
  state = createInitialState();
  listeners.clear();
}
