import { startProgress, setProgressOptIn } from './progressMetrics';
/**
 * Unified Desk2D App Updater Coordinator (Web PWA + Native Tauri 2 + Portable ZIP).
 *
 * Privacy & Safety Guarantees:
 * - Zero cookies, zero user identifiers, zero third-party telemetry.
 * - Strictly honors user preference (`notify` | `auto` | `off`).
 * - Strict HTTPS allowlist + strict SemVer 2.0.0 + strict schema validation for release manifests.
 * - Shared CAD Save Gate: never restarts/reloads/installs over unsaved CAD edits unless the user
 *   explicitly confirms discarding unsaved edits, and re-checks drawing state right before handoff
 *   (including after background/foreground downloads finish).
 * - Multi-instance Windows/RDS safety: never auto-installs while another Desk2D window is running,
 *   and requires explicit confirmation before closing sibling instances.
 * - Makes ZERO network calls on loopback (`127.0.0.1` / `localhost`) unless the local
 *   Portable ZIP launcher endpoint is confirmed active or the user explicitly triggers a check.
 */
import {
  _resetUsageCounterPreferenceMemoryForTest,
  AppUpdateMode,
  getDefaultAppUpdateMode,
  getTauriInvoke,
  normalizeAppUpdateMode,
  PreferenceStorageLike,
  readAppUpdateMode,
  readSkippedUpdateVersion,
  readUpdateTelemetryConsent,
  readUsageCounterEnabled,
  resolveEffectiveAppUpdateMode,
  TauriInvokeFn,
  writeAppUpdateMode,
  writeSkippedUpdateVersion,
  writeUpdateTelemetryConsent,
  writeUsageCounterEnabled,
} from './appPreferences';
import { AppLanguage, readAppLanguage } from './i18n';
import { detectRuntimeMode } from './diagnostics';
import {
  applyPendingSwUpdate,
  beginSwManualUpdateHandoff,
  checkSwUpdateNow,
  hasWaitingSwWorker,
  setSwBeforeAutoReloadHandler,
  setSwReloadAbortedHandler,
  setSwUpdateMode,
  setSwUpdateSafetyContext,
  setSwUpdateTelemetryConsent,
  SwUpdateState,
} from './swUpdate';
import {
  _resetUpdateTelemetryForTest,
  clearPendingUpdateTransition,
  detectTelemetryArch,
  normalizeTelemetryArch,
  readPendingUpdateTransition,
  readTelemetryLastSeenVersion,
  recordPendingUpdateTransition,
  reportBootUpdateCompletionIfNeeded,
  reportDailyActiveUsageIfNeeded,
  sendUpdateTelemetryEvent,
  syncUpdateTelemetryConsentState,
  syncUsageCounterState,
  UpdateTelemetryArch,
  UpdateTelemetryEnvironmentOptions,
  UpdateTelemetryErrorCode,
  UpdateTelemetryOs,
  UpdateTelemetryTrigger,
} from './updateTelemetry';
import {
  _resetUsageAnalyticsForTest,
  configureUsageAnalyticsRuntime,
  flushUsageSummaryIfNeeded,
  syncUsageSummaryState,
  UsageFlushMode,
} from './usageAnalytics';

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

export type AppUpdateSource = 'none' | 'sw' | 'store' | 'tauri-native' | 'manifest-download';
export type AppUpdateErrorPhase = 'check' | 'download' | 'install' | null;
export type AppUpdateErrorCode =
  | 'installation-type-unavailable'
  | 'offline'
  | 'busy'
  | 'unsaved-work'
  | 'other-instances'
  | 'other-sessions'
  | 'instance-probe-failed'
  | 'sw-not-ready'
  | 'generic'
  | null;
export type AppUpdateDeferredReason =
  | 'unsaved-work'
  | 'drawing-open'
  | 'other-instances'
  | 'other-sessions'
  | 'instance-probe-failed'
  | 'mode-changed'
  | null;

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
  schemaVersion: 1;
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

export interface RunningInstanceProbe {
  totalCount: number;
  sameSessionCount: number;
  otherSessionCount: number;
  probeFailed: boolean;
}

export interface TauriUpdaterCapabilities {
  configured: boolean;
  inAppSupported: boolean;
  platform: DesktopPlatform;
  arch: string;
  bundleKind: string;
  currentVersion: string;
  runningInstanceCount: number;
  sameSessionInstanceCount: number;
  otherSessionInstanceCount: number;
  instanceProbeFailed: boolean;
  otherInstancesRunning: boolean;
  windowsBuild?: number;
  telemetryDisabledByEnv?: boolean;
}

export interface TauriUpdateCheckResult {
  available: boolean;
  currentVersion: string;
  runningInstanceCount: number;
  sameSessionInstanceCount: number;
  otherSessionInstanceCount: number;
  instanceProbeFailed: boolean;
  otherInstancesRunning: boolean;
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
  telemetryConsent: boolean;
  status: AppUpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  updateSource: AppUpdateSource;
  nativeUpdaterConfigured: boolean;
  nativeInstallSupported: boolean;
  bundleKind: string;
  platform: DesktopPlatform;
  runningInstanceCount: number;
  sameSessionInstanceCount: number;
  otherSessionInstanceCount: number;
  instanceProbeFailed: boolean;
  otherInstancesRunning: boolean;
  downloadProgress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  releaseNotes: AppUpdateReleaseNotes | null;
  skippedVersion: string | null;
  lastCheckedAt: number | null;
  error: string | null;
  errorPhase: AppUpdateErrorPhase;
  errorCode: AppUpdateErrorCode;
  autoUpdateDeferredReason: AppUpdateDeferredReason;
  /** Desktop: the downloaded update installs automatically when the user closes Desk2D. */
  installOnExitArmed?: boolean;
  storeReceipt?: 'verified' | 'unchanged' | 'submitted';
  windowsBuild?: number;
}

export interface ApplyAppUpdateOptions {
  /** Closing the app is an explicit choice to stay closed after the Store install. */
  storeOnClose?: boolean;
  allowDiscardUnsaved?: boolean;
  /** Explicitly opt into anonymous update statistics as part of confirming a 1-click/auto update choice. */
  enableTelemetryConsent?: boolean;
  /** Atomically save the user's chosen update mode (`auto` or `notify`) without triggering a competing background download. */
  nextMode?: AppUpdateMode;
}

export interface ApplyAppUpdateResult {
  ok: boolean;
  action:
    | 'reloaded'
    | 'submitted'
    | 'installed'
    | 'opened-download'
    | 'blocked-unsaved'
    | 'blocked-multi-instance'
    | 'sw-not-ready'
    | 'noop';
  error?: string;
}

export const DESK2D_VERSION_MANIFEST_URL = 'https://desk2d.com/version.json';
export const DESK2D_CHANGELOG_URL_EN = 'https://desk2d.com/changelog/';
export const DESK2D_CHANGELOG_URL_DA = 'https://desk2d.com/da/changelog/';
export const DESK2D_DOWNLOAD_SECTION_URL_EN = 'https://desk2d.com/#download';
export const DESK2D_DOWNLOAD_SECTION_URL_DA = 'https://desk2d.com/da/#download';
export const DESK2D_RELEASES_URL = 'https://desk2d.com/changelog/';
export const DESK2D_MS_STORE_WEB_URL = 'https://apps.microsoft.com/detail/9PDX50LBDZB5';
export const DESK2D_MS_STORE_APP_URL = 'ms-windows-store://pdp/?productid=9PDX50LBDZB5';

export function getManualDownloadSectionUrl(lang?: AppLanguage): string {
  const effectiveLang = lang ?? readAppLanguage(storageRef);
  return effectiveLang === 'da' ? DESK2D_DOWNLOAD_SECTION_URL_DA : DESK2D_DOWNLOAD_SECTION_URL_EN;
}

const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const USAGE_SUMMARY_ACTIVE_FLUSH_INTERVAL_MS = 3 * 60 * 1000; // 3 minutes (no-op when idle; cooldown-gated)
const AUTO_CHECK_STARTUP_DELAY_MS = 4_000;
const MANIFEST_FETCH_TIMEOUT_MS = 8_000;
const PROGRESS_POLL_INTERVAL_MS = 250;
const LOOPBACK_PENDING_POLL_MS = 350;
const LOOPBACK_PENDING_MAX_POLLS = 16;

// ---------------------------------------------------------------------------
// Strict SemVer 2.0.0 Parsing & Comparison (rejects leading zeros!)
// ---------------------------------------------------------------------------

export interface ParsedSemver {
  major: bigint;
  minor: bigint;
  patch: bigint;
  prerelease: Array<bigint | string>;
}

const STRICT_SEMVER_RE =
  /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseSemver(raw: unknown): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = STRICT_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = BigInt(match[1]);
  const minor = BigInt(match[2]);
  const patch = BigInt(match[3]);
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^(0|[1-9]\d*)$/.test(part) ? BigInt(part) : part))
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
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = typeof ai === 'bigint';
    const bNum = typeof bi === 'bigint';
    if (aNum && bNum) return (ai as bigint) < (bi as bigint) ? -1 : 1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return String(ai) < String(bi) ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) === 1;
}

export function stripLeadingV(version: string): string {
  return version.trim().replace(/^v/i, '');
}

// ---------------------------------------------------------------------------
// Strict HTTPS URL Allowlist & Manifest Schema Validation
// ---------------------------------------------------------------------------

export function isAllowedUpdateUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\u0000-\u001F\s\\"'`<>]/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower.includes('..') || lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    return false;
  }
  if (lower === DESK2D_MS_STORE_APP_URL.toLowerCase()) {
    return true;
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    if (host === 'desk2d.com' || host === 'www.desk2d.com') return true;
    if (host === 'apps.microsoft.com' && u.pathname.toLowerCase() === '/detail/9pdx50lbdzb5') {
      return true;
    }
    if (
      host === 'github.com' &&
      (u.pathname === '/owskov/Desk2D/releases' || u.pathname.startsWith('/owskov/Desk2D/releases/'))
    ) {
      return true;
    }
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
  // Strict schema version & release status contract
  if (obj.schemaVersion !== 1) return null;
  if (obj.status !== 'released' && obj.status !== 'pre-release') return null;

  const versionRaw = typeof obj.version === 'string' ? stripLeadingV(obj.version) : '';
  if (!parseSemver(versionRaw)) return null;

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
    schemaVersion: 1,
    version: versionRaw,
    date,
    status: obj.status,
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
  if (s.includes('mac') || s.includes('darwin')) return 'macos';
  if (s.includes('win')) return 'windows';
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

  if (bundleKind === 'msix') {
    return {
      url: DESK2D_MS_STORE_APP_URL,
      labelEn: `Update via Microsoft Store (v${manifest.version})`,
      labelDa: `Opdatér via Microsoft Store (v${manifest.version})`,
    };
  }

  if (bundleKind === 'portable' && dl.windowsPortable) {
    return {
      url: dl.windowsPortable,
      labelEn: `Download Portable ZIP (v${manifest.version})`,
      labelDa: `Hent Portabel ZIP (v${manifest.version})`,
    };
  }

  if (bundleKind === 'msi' && dl.windowsMsi) {
    return {
      url: dl.windowsMsi,
      labelEn: `Download Windows MSI (v${manifest.version})`,
      labelDa: `Hent Windows MSI (v${manifest.version})`,
    };
  }

  if (bundleKind === 'deb' && dl.linuxDeb) {
    return {
      url: dl.linuxDeb,
      labelEn: `Download Linux .deb (v${manifest.version})`,
      labelDa: `Hent Linux .deb (v${manifest.version})`,
    };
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
  const isStoreProtocol = trimmed.toLowerCase().startsWith('ms-windows-store://');
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null;
  const tauriInvoke = win !== undefined ? getTauriInvoke(targetWin) : getActiveTauriInvoke();
  if (tauriInvoke) {
    try {
      const ok = await tauriInvoke('open_external_url', { url: trimmed });
      if (ok === true) return true;
    } catch {
      // Fall through to fallback
    }
    if (isStoreProtocol) {
      try {
        const webOk = await tauriInvoke('open_external_url', { url: DESK2D_MS_STORE_WEB_URL });
        if (webOk === true) return true;
      } catch {
        // Fall through to browser open fallback
      }
    }
  }
  const browserTarget = isStoreProtocol ? DESK2D_MS_STORE_WEB_URL : trimmed;
  if (targetWin && typeof targetWin.open === 'function') {
    targetWin.open(browserTarget, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tauri IPC Normalizers
// ---------------------------------------------------------------------------

function normalizeInstanceProbeFields(obj: Record<string, unknown>): RunningInstanceProbe {
  const probeFailed = Boolean(obj.instanceProbeFailed ?? obj.probeFailed);
  const rawTotal = obj.runningInstanceCount ?? obj.totalCount;
  const totalCount =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0
      ? Math.floor(rawTotal)
      : probeFailed
        ? 0
        : 1;
  const rawSame = obj.sameSessionInstanceCount ?? obj.sameSessionCount;
  const sameSessionCount =
    typeof rawSame === 'number' && Number.isFinite(rawSame) && rawSame >= 0
      ? Math.floor(rawSame)
      : totalCount;
  const rawOther = obj.otherSessionInstanceCount ?? obj.otherSessionCount;
  const otherSessionCount =
    typeof rawOther === 'number' && Number.isFinite(rawOther) && rawOther >= 0
      ? Math.floor(rawOther)
      : 0;
  return { totalCount, sameSessionCount, otherSessionCount, probeFailed };
}

function isInstanceProbeBlocking(probe: RunningInstanceProbe): boolean {
  return probe.probeFailed || probe.otherSessionCount > 0 || probe.sameSessionCount > 1 || probe.totalCount > 1;
}

function normalizeCapabilities(raw: unknown, fallbackVersion: string): TauriUpdaterCapabilities | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const probe = normalizeInstanceProbeFields(obj);
  return {
    windowsBuild: typeof obj.windowsBuild === "number" ? obj.windowsBuild : undefined,
    configured: Boolean(obj.configured),
    inAppSupported: Boolean(obj.inAppSupported),
    platform: normalizeDesktopPlatform(obj.platform),
    arch: typeof obj.arch === 'string' ? obj.arch : 'unknown',
    bundleKind: typeof obj.bundleKind === 'string' ? obj.bundleKind : 'unknown',
    currentVersion:
      typeof obj.currentVersion === 'string' && obj.currentVersion.trim()
        ? stripLeadingV(obj.currentVersion)
        : stripLeadingV(fallbackVersion),
    runningInstanceCount: probe.totalCount,
    sameSessionInstanceCount: probe.sameSessionCount,
    otherSessionInstanceCount: probe.otherSessionCount,
    instanceProbeFailed: probe.probeFailed,
    otherInstancesRunning: Boolean(obj.otherInstancesRunning) || isInstanceProbeBlocking(probe),
    telemetryDisabledByEnv: Boolean(obj.telemetryDisabledByEnv),
  };
}

function normalizeCheckResult(raw: unknown, fallbackVersion: string): TauriUpdateCheckResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const available = Boolean(obj.available);
  const version = typeof obj.version === 'string' && obj.version.trim() ? stripLeadingV(obj.version) : undefined;
  const probe = normalizeInstanceProbeFields(obj);
  return {
    available: available && Boolean(version),
    currentVersion:
      typeof obj.currentVersion === 'string' && obj.currentVersion.trim()
        ? stripLeadingV(obj.currentVersion)
        : stripLeadingV(fallbackVersion),
    runningInstanceCount: probe.totalCount,
    sameSessionInstanceCount: probe.sameSessionCount,
    otherSessionInstanceCount: probe.otherSessionCount,
    instanceProbeFailed: probe.probeFailed,
    otherInstancesRunning: Boolean(obj.otherInstancesRunning) || isInstanceProbeBlocking(probe),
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
  /** Flush hook invoked right before native install / web reload to flush pending autosave writes (bounded timeout). */
  onBeforeInstallFlush?: () => void | Promise<void>;
  /** Optional test-only telemetry overrides (still strictly gated by opt-in consent). */
  allowTelemetryInTests?: boolean;
  telemetryEndpoint?: string;
}

const FLUSH_BEFORE_INSTALL_TIMEOUT_MS = 5_000;
const listeners = new Set<UpdateListener>();
/**
 * Raw `messages` list from the latest valid update manifest (see `appMessages.ts`). It arrives with the
 * existing update check, so update mode Off also means no messages.
 */
let appMessagesFeed: unknown[] = [];
const appMessagesFeedListeners = new Set<(feed: unknown[]) => void>();

let initialized = false;
let storageRef: PreferenceStorageLike | null | undefined = undefined;
let fetchImpl: typeof fetch | null = null;
let tauriInvokeOverride: TauriInvokeFn | null | undefined = undefined;
let onBeforeInstallFlushCb: (() => void | Promise<void>) | null = null;
let detectedArch: UpdateTelemetryArch = 'unknown';
let allowTelemetryInTests = false;
let telemetryEndpointOverride: string | undefined = undefined;
let usageCounterEnabledRuntime: boolean | null = null;

/**
 * Only pass `state.platform` (desktop-only classifier) for native Tauri desktop builds.
 * On Web (`/app/`), omit the override so `detectTelemetryOs(navigator)` accurately
 * distinguishes iOS, Android, ChromeOS, macOS, Windows, and Linux.
 */
function resolveTelemetryOsOverride(
  runtime: AppUpdateRuntime = state.runtime,
  platform: DesktopPlatform = state.platform,
): UpdateTelemetryOs | undefined {
  if (runtime === 'tauri' && platform !== 'unknown') {
    return platform;
  }
  return undefined;
}

let telemetryDisabledByHostEnv = false;
let tauriCapsResolved = false;

function applyTauriCapabilitiesTelemetry(parsed: TauriUpdaterCapabilities | null): void {
  tauriCapsResolved = true;
  if(parsed) startProgress(state.runtime,telemetryDisabledByHostEnv || !!parsed.telemetryDisabledByEnv,parsed.bundleKind);
  if (parsed?.telemetryDisabledByEnv) {
    telemetryDisabledByHostEnv = true;
    configureUsageAnalyticsRuntime(state.runtime, getTelemetryOptions());
    syncUsageSummaryState(false, storageRef);
  }
}

function getTelemetryOptions(): UpdateTelemetryEnvironmentOptions {
  return {
    storage: storageRef,
    fetchFn: fetchImpl,
    ...(allowTelemetryInTests ? { allowLoopback: true } : {}),
    ...(telemetryDisabledByHostEnv ? { telemetryDisabledByEnv: true } : {}),
    ...(telemetryEndpointOverride ? { endpoint: telemetryEndpointOverride } : {}),
  };
}

function emitUpdateStartedTelemetry(trigger: UpdateTelemetryTrigger, toVersion: string | null): void {
  if (!readUpdateTelemetryConsent(storageRef)) return;
  const telemetryOs = resolveTelemetryOsOverride();
  recordPendingUpdateTransition(
    {
      fromVersion: state.currentVersion,
      toVersion: toVersion ?? '',
      trigger,
      runtime: state.runtime,
      bundleKind: state.bundleKind,
      os: telemetryOs,
      arch: detectedArch,
    },
    storageRef,
  );
  void sendUpdateTelemetryEvent(
    {
      event: 'app_update_started',
      trigger,
      runtime: state.runtime,
      bundleKind: state.bundleKind,
      os: telemetryOs,
      arch: detectedArch,
      fromVersion: state.currentVersion,
      toVersion: toVersion ?? '',
      dedupeKey: `started:${state.currentVersion}->${toVersion ?? ''}:${trigger}`,
    },
    getTelemetryOptions(),
  );
}

function emitUpdateFailedTelemetry(
  trigger: UpdateTelemetryTrigger,
  toVersion: string | null,
  errorCode: UpdateTelemetryErrorCode,
): void {
  clearPendingUpdateTransition(storageRef);
  if (!readUpdateTelemetryConsent(storageRef)) return;
  void sendUpdateTelemetryEvent(
    {
      event: 'app_update_failed',
      trigger,
      runtime: state.runtime,
      bundleKind: state.bundleKind,
      os: resolveTelemetryOsOverride(),
      arch: detectedArch,
      fromVersion: state.currentVersion,
      toVersion: toVersion ?? '',
      errorCode,
    },
    getTelemetryOptions(),
  );
}

async function runBeforeInstallFlush(): Promise<void> {
  if (!onBeforeInstallFlushCb) return;
  try {
    await Promise.race([
      Promise.resolve(onBeforeInstallFlushCb()),
      new Promise<void>((resolve) => setTimeout(resolve, FLUSH_BEFORE_INSTALL_TIMEOUT_MS)),
    ]);
  } catch {
    // Ignore flush errors so an explicitly confirmed update install is never blocked
  }
}
let startupDelayMsSetting = AUTO_CHECK_STARTUP_DELAY_MS;
let hasUnsavedWork = false;
let hasUserDrawingOpen = false;
let loopbackLauncherReady = false;
let swUpdateWaiting = false;
let bgCheckInFlight: Promise<AppUpdateState> | null = null;
let manualCheckInFlight: Promise<AppUpdateState> | null = null;
let applyInFlight = false;
let autoDownloadTriggeredVersion: string | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let periodicTimer: ReturnType<typeof setInterval> | null = null;
let usageFlushTimer: ReturnType<typeof setInterval> | null = null;
let visibilityHandler: (() => void) | null = null;
let pagehideHandler: (() => void) | null = null;
let blurHandler: (() => void) | null = null;

function createInitialState(
  currentVersion = '1.0.0',
  runtime: AppUpdateRuntime = 'unknown',
  platform: DesktopPlatform = 'unknown',
): AppUpdateState {
  return {
    runtime,
    mode: getDefaultAppUpdateMode(runtime, false),
    telemetryConsent: false,
    status: 'idle',
    currentVersion: stripLeadingV(currentVersion),
    availableVersion: null,
    updateSource: 'none',
    nativeUpdaterConfigured: false,
    nativeInstallSupported: false,
    bundleKind: runtime === 'web' ? 'web' : runtime === 'desktop-loopback' ? 'portable' : 'unknown',
    platform,
    runningInstanceCount: 1,
    sameSessionInstanceCount: 1,
    otherSessionInstanceCount: 0,
    instanceProbeFailed: false,
    otherInstancesRunning: false,
    downloadProgress: null,
    downloadedBytes: 0,
    totalBytes: null,
    releaseNotes: null,
    skippedVersion: null,
    lastCheckedAt: null,
    error: null,
    errorPhase: null,
    errorCode: null,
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
  syncInstallOnExit();
}

/** Version the desktop host was last asked to install on exit ('' = disarmed), to avoid repeat IPC. */
let installOnExitRequestedVersion = '';

/**
 * Automatic mode on desktop: when an update is downloaded but could not install right away
 * (a drawing is open, unsaved edits, another window), ask the host to install it when Desk2D exits.
 * Disarms as soon as the update is no longer staged or the user leaves automatic mode.
 */
function syncInstallOnExit(): void {
  if (state.runtime !== 'tauri') return;
  const wanted =
    state.mode === 'auto' &&
    state.status === 'ready-to-restart' &&
    state.updateSource === 'tauri-native' &&
    state.nativeInstallSupported &&
    state.availableVersion
      ? state.availableVersion
      : '';
  if (wanted === installOnExitRequestedVersion) return;
  installOnExitRequestedVersion = wanted;
  const invoke = getActiveTauriInvoke();
  if (!invoke) return;
  void invoke('set_desktop_update_install_on_exit', {
    enabled: wanted !== '',
    expectedVersion: wanted || null,
  })
    .then((armed) => {
      const nextArmed = wanted !== '' && armed === true && installOnExitRequestedVersion === wanted;
      if (Boolean(state.installOnExitArmed) !== nextArmed) patchState({ installOnExitArmed: nextArmed });
    })
    .catch(() => {
      // Older host without the command: the update still installs on the next start.
      if (state.installOnExitArmed) patchState({ installOnExitArmed: false });
    });
  if (wanted === '' && state.installOnExitArmed) {
    state = { ...state, installOnExitArmed: false };
    emit();
  }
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

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchManifestFromUrl(
  url: string,
  opts?: { loopbackProxy?: boolean },
): Promise<VersionManifest | null> {
  const doFetch = getActiveFetch();
  if (!doFetch) return null;

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts?.loopbackProxy) {
    headers['X-Free2dCad-Action'] = '1';
  }

  const maxAttempts = opts?.loopbackProxy ? LOOPBACK_PENDING_MAX_POLLS : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), MANIFEST_FETCH_TIMEOUT_MS) : null;
    try {
      const res = await doFetch(url, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        headers,
        signal: ctrl?.signal,
      });
      if (opts?.loopbackProxy && res.status === 202) {
        if (timer) clearTimeout(timer);
        if (attempt + 1 < maxAttempts) {
          await delayMs(LOOPBACK_PENDING_POLL_MS);
          continue;
        }
        return null;
      }
      if (!res.ok) return null;
      const raw = await res.json();
      const manifest = parseVersionManifest(raw);
      if (manifest && state.mode !== 'off' && state.bundleKind !== 'msix') setAppMessagesFeed((raw as { messages?: unknown }).messages);
      return manifest;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return null;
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

function shouldSuppressForSkipped(version: string | null, manual: boolean): boolean {
  if (manual || !version) return false;
  return Boolean(state.skippedVersion && compareSemver(version, state.skippedVersion) === 0);
}

function currentInstanceProbeFromState(): RunningInstanceProbe {
  return {
    totalCount: state.runningInstanceCount,
    sameSessionCount: state.sameSessionInstanceCount,
    otherSessionCount: state.otherSessionInstanceCount,
    probeFailed: state.instanceProbeFailed,
  };
}

function computeInstanceDeferredReason(probe: RunningInstanceProbe): AppUpdateDeferredReason {
  if (probe.probeFailed) return 'instance-probe-failed';
  if (probe.otherSessionCount > 0) return 'other-sessions';
  if (probe.sameSessionCount > 1 || probe.totalCount > 1) return 'other-instances';
  return null;
}

function computeDeferredReason(probe: RunningInstanceProbe, mode: AppUpdateMode): AppUpdateDeferredReason {
  if (hasUnsavedWork) return 'unsaved-work';
  const instReason = computeInstanceDeferredReason(probe);
  if (instReason) return instReason;
  if (hasUserDrawingOpen) return 'drawing-open';
  if (mode !== 'auto') return 'mode-changed';
  return null;
}

function instanceProbePatch(probe: RunningInstanceProbe): Partial<AppUpdateState> {
  return {
    runningInstanceCount: probe.totalCount,
    sameSessionInstanceCount: probe.sameSessionCount,
    otherSessionInstanceCount: probe.otherSessionCount,
    instanceProbeFailed: probe.probeFailed,
    otherInstancesRunning: isInstanceProbeBlocking(probe),
  };
}

async function refreshRunningInstanceProbe(invoke: TauriInvokeFn): Promise<RunningInstanceProbe> {
  try {
    const raw = await invoke('get_running_instance_count');
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      const count = Math.floor(raw);
      const probe: RunningInstanceProbe = {
        totalCount: count,
        sameSessionCount: count,
        otherSessionCount: 0,
        probeFailed: count === 0,
      };
      patchState(instanceProbePatch(probe));
      return probe;
    }
    if (raw && typeof raw === 'object') {
      const probe = normalizeInstanceProbeFields(raw as Record<string, unknown>);
      patchState(instanceProbePatch(probe));
      return probe;
    }
  } catch {
    // Keep existing probe if command is unavailable on older host
  }
  return currentInstanceProbeFromState();
}

/**
 * Lightweight safety refresh (called when UpdateDialog opens or window regains focus)
 * so closing another Desk2D window immediately unlocks a staged update without re-checking the network.
 */
export async function refreshAppUpdateSafetyStatus(): Promise<AppUpdateState> {
  const invoke = getActiveTauriInvoke();
  if (state.runtime === 'tauri' && invoke) {
    const probe = await refreshRunningInstanceProbe(invoke);
    if (state.status === 'ready-to-restart') {
      patchState({
        autoUpdateDeferredReason: computeDeferredReason(probe, state.mode),
      });
    }
  }
  return getAppUpdateState();
}

async function runNativeAutoDownloadAndMaybeInstall(version: string): Promise<void> {
  if (autoDownloadTriggeredVersion === version || applyInFlight) return;
  autoDownloadTriggeredVersion = version;
  const invoke = getActiveTauriInvoke();
  if (!invoke || !state.nativeUpdaterConfigured || !state.nativeInstallSupported) return;

  patchState({
    status: 'downloading',
    downloadProgress: 0,
    downloadedBytes: 0,
    totalBytes: null,
    error: null,
    errorPhase: null,
    errorCode: null,
  });
  emitUpdateStartedTelemetry('auto', version);

  let autoDownloadDone = false;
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
    await invoke('download_desktop_update', { expectedVersion: version });
    clearInterval(pollId);
    autoDownloadDone = true;

    const probe = await refreshRunningInstanceProbe(invoke);
    let deferred = computeDeferredReason(probe, state.mode);

    // Safety invariant: ONLY auto-install when mode is STILL 'auto', the workspace is completely
    // clean & empty, AND no other Desk2D windows or RDS sessions are running!
    if (deferred === null && state.mode === 'auto') {
      await runBeforeInstallFlush();
      // Re-check CAD safety & update mode AFTER async flush completes (user may have edited or switched to Off!).
      const postFlushProbe = await refreshRunningInstanceProbe(invoke);
      deferred = computeDeferredReason(postFlushProbe, state.mode);
      if (deferred === null && state.mode === 'auto') {
        patchState({
          status: 'installing',
          downloadProgress: 100,
          autoUpdateDeferredReason: null,
          error: null,
          errorPhase: null,
          errorCode: null,
        });
        await invoke('install_desktop_update', {
          expectedVersion: version,
        });
        return;
      }
    }

    clearPendingUpdateTransition(storageRef);
    patchState({
      status: 'ready-to-restart',
      downloadProgress: 100,
      autoUpdateDeferredReason: deferred,
      error: null,
      errorPhase: null,
      errorCode: null,
    });
  } catch (err) {
    clearInterval(pollId);
    // Reset guard so manual retry or subsequent auto attempt is never permanently blocked.
    autoDownloadTriggeredVersion = null;
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (rawMsg.includes('WIX_INSTALL_CONFLICT') || rawMsg.includes('INSTALL_SCOPE_MISMATCH')) {
      clearPendingUpdateTransition(storageRef);
      patchState({
        status: 'available',
        nativeInstallSupported: false,
        updateSource: 'manifest-download',
        downloadProgress: null,
        autoUpdateDeferredReason: null,
        error: null,
        errorPhase: null,
        errorCode: null,
      });
      return;
    }
    if (
      rawMsg.includes('OTHER_INSTANCES_RUNNING') ||
      rawMsg.includes('OTHER_SESSIONS_RUNNING') ||
      rawMsg.includes('INSTANCE_PROBE_FAILED')
    ) {
      clearPendingUpdateTransition(storageRef);
      const reason: AppUpdateDeferredReason = rawMsg.includes('INSTANCE_PROBE_FAILED')
        ? 'instance-probe-failed'
        : rawMsg.includes('OTHER_SESSIONS_RUNNING')
          ? 'other-sessions'
          : 'other-instances';
      patchState({
        status: 'ready-to-restart',
        otherInstancesRunning: true,
        instanceProbeFailed: reason === 'instance-probe-failed',
        otherSessionInstanceCount: reason === 'other-sessions' ? Math.max(1, state.otherSessionInstanceCount) : state.otherSessionInstanceCount,
        runningInstanceCount: reason === 'instance-probe-failed' ? 0 : Math.max(2, state.runningInstanceCount),
        downloadProgress: 100,
        autoUpdateDeferredReason: reason,
        error: null,
        errorPhase: null,
        errorCode: null,
      });
      return;
    }
    const telemetryCode: UpdateTelemetryErrorCode = rawMsg.includes('UPDATER_BUSY')
      ? 'busy'
      : autoDownloadDone
        ? 'install-failed'
        : 'download-failed';
    emitUpdateFailedTelemetry('auto', version, telemetryCode);
    patchState({
      status: 'available',
      downloadProgress: null,
      error: rawMsg || 'Background update download failed.',
      errorPhase: 'download',
      errorCode: rawMsg.includes('UPDATER_BUSY') ? 'busy' : 'generic',
    });
  }
}

export function getAppUpdateState(): AppUpdateState {
  return {
    ...state,
    releaseNotes: state.releaseNotes ? { ...state.releaseNotes, highlights: [...state.releaseNotes.highlights] } : null,
  };
}

function setAppMessagesFeed(raw: unknown): void {
  // A manifest without messages clears earlier ones, so a withdrawn message disappears at the next check.
  appMessagesFeed = Array.isArray(raw) ? raw.slice(0, 50) : [];
  for (const listener of appMessagesFeedListeners) listener(appMessagesFeed);
}

/** Subscribe to the raw message list from the update manifest. Parse it with `parseAppMessages`. */
export function subscribeAppMessagesFeed(listener: (feed: unknown[]) => void): () => void {
  appMessagesFeedListeners.add(listener);
  listener(appMessagesFeed);
  return () => {
    appMessagesFeedListeners.delete(listener);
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
  setSwUpdateSafetyContext({ hasUnsavedWork, hasUserDrawingOpen });

  if (state.status === 'ready-to-restart') {
    const nextReason = computeDeferredReason(currentInstanceProbeFromState(), state.mode);
    if (nextReason !== state.autoUpdateDeferredReason) {
      patchState({ autoUpdateDeferredReason: nextReason });
    }
  }
}

export function syncSwUpdateToAppUpdater(swState: SwUpdateState): void {
  swUpdateWaiting = Boolean(swState.updateAvailable);
  // Allow both online Web PWA and Portable ZIP loopback (whose fixed localhost port caches an SW across upgrades!).
  if (state.runtime !== 'web' && state.runtime !== 'desktop-loopback') return;
  if (!swUpdateWaiting) return;
  // Honor Off mode for unsolicited background SW notifications (manual checks still update state).
  if (state.mode === 'off' && state.status === 'idle') return;
  // Respect skippedVersion when we already know this exact release version was skipped.
  if (shouldSuppressForSkipped(state.availableVersion, false)) return;
  if (state.status === 'installing') return;

  patchState({
    status: 'ready-to-restart',
    updateSource: 'sw',
    autoUpdateDeferredReason: computeDeferredReason(
      { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false },
      state.mode,
    ),
    error: null,
    errorPhase: null,
    errorCode: null,
  });
}

/** True once the Portable ZIP loopback launcher has answered `/__file-associations` (not a guess from the host name). */
export function isLoopbackLauncherConfirmed(): boolean {
  return loopbackLauncherReady;
}

export function notifyLoopbackLauncherAvailable(supported: boolean): void {
  const prev = loopbackLauncherReady;
  loopbackLauncherReady = Boolean(supported);
  if (!prev && loopbackLauncherReady && initialized && state.runtime === 'desktop-loopback' && state.mode !== 'off') {
    if (Number.isFinite(startupDelayMsSetting) && startupDelayMsSetting > 0) {
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = setTimeout(() => {
        startupTimer = null;
        if (state.mode !== 'off') {
          void checkForAppUpdates({ manual: false });
        }
      }, startupDelayMsSetting);
    } else if (Number.isFinite(startupDelayMsSetting)) {
      void checkForAppUpdates({ manual: false });
    }
  }
}

export function setAppUpdateMode(mode: AppUpdateMode): AppUpdateMode {
  const consent = readUpdateTelemetryConsent(storageRef);
  const requested = normalizeAppUpdateMode(mode, getDefaultAppUpdateMode(state.runtime, consent));
  const effective = resolveEffectiveAppUpdateMode(requested, consent);
  const saved = writeAppUpdateMode(effective, storageRef);
  setSwUpdateTelemetryConsent(consent);
  setSwUpdateMode(saved);
  if (saved === 'off') setAppMessagesFeed([]);
  const nextDeferred =
    state.status === 'ready-to-restart'
      ? computeDeferredReason(currentInstanceProbeFromState(), saved)
      : state.autoUpdateDeferredReason;
  patchState({
    mode: saved,
    telemetryConsent: consent,
    autoUpdateDeferredReason: nextDeferred,
  });
  if (
    saved === 'auto' &&
    state.status === 'available' &&
    state.updateSource === 'tauri-native' &&
    state.availableVersion
  ) {
    void runNativeAutoDownloadAndMaybeInstall(state.availableVersion);
  }
  if (state.updateSource === 'store' && state.status === 'available' && saved === 'auto') {
    const invoke = getActiveTauriInvoke();
    if (invoke) void downloadStoreUpdate(invoke, true);
  }
  if (state.updateSource === 'store' && state.status === 'ready-to-restart') {
    void armStoreUpdateOnClose(saved === 'auto');
  }
  return saved;
}

export function setAppUpdateTelemetryConsent(enabled: boolean): boolean {
  const saved = writeUpdateTelemetryConsent(enabled, storageRef);
  syncUpdateTelemetryConsentState(saved, state.currentVersion, storageRef);
  setSwUpdateTelemetryConsent(saved);

  // Statistics consent is independent of the update mode: turning it off never changes how updates arrive.
  patchState({ telemetryConsent: saved });
  return saved;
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
    errorPhase: null,
    errorCode: null,
  });
}

// Store availability belongs to the device's Store account / rollout ring, not version.json.
// StorePackageUpdate describes the installed package, not the offered semantic version.
const STORE_ATTEMPT = 'desk2d_store_install_from_v1';
function storeAttempt(action: 'begin' | 'clear' | 'read'): AppUpdateState['storeReceipt'] {
  try {
    const storage = storageRef === undefined ? window.localStorage : storageRef;
    if (action === 'begin') storage?.setItem(STORE_ATTEMPT, state.currentVersion);
    else {
      const from = storage?.getItem(STORE_ATTEMPT);
      if (from) storage?.removeItem?.(STORE_ATTEMPT);
      if (action === 'read' && from && /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/i.test(from)) {
        return isNewerVersion(state.currentVersion, from) ? 'verified' : 'unchanged';
      }
    }
  } catch { /* An optional local receipt must never prevent an update. */ }
}

function storeFailureCode(value: unknown): string {
  const code = String(value);
  return /^(?:0x[0-9a-f]{8}|STORE_(?:BATTERY|CANCELED|WIFI|PACKAGE|WINDOW|INCOMPLETE|UNAVAILABLE)|UPDATER_BUSY|OTHER_(?:SESSIONS|INSTANCES)_RUNNING|INSTANCE_PROBE_FAILED)$/i.test(code)
    ? code.toUpperCase().replace(/^0X/, '0x') : 'STORE_UNAVAILABLE';
}

function storeFailed(phase: NonNullable<AppUpdateErrorPhase>, error: unknown) {
  patchState({ status: 'error', updateSource: 'store', errorPhase: phase,
    errorCode: 'generic', error: storeFailureCode(error), downloadProgress: null, installOnExitArmed: false });
}

async function downloadStoreUpdate(invoke: TauriInvokeFn, background: boolean) {
  patchState({ status: 'downloading', downloadProgress: null, downloadedBytes: 0, totalBytes: null,
    error: null, errorCode: null, errorPhase: null });
  const poll = setInterval(() => {
    void invoke('get_desktop_update_progress').then(raw => {
      const p = normalizeProgress(raw);
      if (!p || state.status !== 'downloading' || p.phase !== 'downloading') return;
      patchState({ downloadedBytes: p.downloaded, totalBytes: p.total,
        downloadProgress: p.total ? Math.min(100, Math.round(100 * p.downloaded / p.total)) : null });
    }).catch(() => undefined);
  }, PROGRESS_POLL_INTERVAL_MS);
  try {
    const result = await invoke('store_update', { action: background ? 'prefetch' : 'download' });
    if (result === 'ready') {
      patchState({ status: 'ready-to-restart', downloadProgress: 100 });
      if (background && state.mode === 'auto') await armStoreUpdateOnClose(true);
    }
    else if (result === 'current') patchState({ status: 'up-to-date', availableVersion: null });
    else if (result === 'interactive') patchState({ status: 'available' });
    else throw new Error();
  } catch (e) {
    // Silent downloads can be denied on metered networks. Keep a user-initiated retry.
    if (background) patchState({ status: 'available', error: storeFailureCode(e), errorPhase: 'download', errorCode: 'generic' });
    else storeFailed('download', e);
  } finally { clearInterval(poll); }
}

// The host consumes the flag once. Never re-arm on a failed or cancelled close.
let storeArmRequest = 0;
async function armStoreUpdateOnClose(armed: boolean) {
  const invoke = getActiveTauriInvoke();
  if (!invoke || state.updateSource !== 'store' || state.status !== 'ready-to-restart') return;
  const request = ++storeArmRequest;
  if (!armed) patchState({ installOnExitArmed: false });
  try {
    await invoke('store_install_on_close', { armed });
    if (request === storeArmRequest && state.status === 'ready-to-restart') {
      patchState({ installOnExitArmed: armed });
    }
  } catch {
    // Keep the staged update available for a direct click on older hosts.
    if (request === storeArmRequest) patchState({ installOnExitArmed: false });
  }
}

async function applyStoreUpdate(invoke: TauriInvokeFn, onClose = false): Promise<ApplyAppUpdateResult> {
  if (state.status === 'available') {
    await downloadStoreUpdate(invoke, false);
    if (getAppUpdateState().status === 'up-to-date') return { ok: true, action: 'noop' };
  }
  if (state.status !== 'ready-to-restart') return { ok: false, action: 'noop' };
  if (!onClose) await armStoreUpdateOnClose(false);
  if (state.status !== 'ready-to-restart') return { ok: false, action: 'noop' };
  await runBeforeInstallFlush();
  const probe = await refreshRunningInstanceProbe(invoke);
  if (onClose && state.mode !== 'auto') return { ok: false, action: 'noop' };
  if (hasUnsavedWork) {
    patchState({ autoUpdateDeferredReason: 'unsaved-work' });
    return { ok: false, action: 'blocked-unsaved' };
  }
  const reason = computeInstanceDeferredReason(probe);
  if (reason) {
    patchState({ autoUpdateDeferredReason: reason });
    return { ok: false, action: 'blocked-multi-instance' };
  }
  // Existing global install shield blocks edits until Store returns or restarts the app.
  patchState({ status: 'installing', error: null, errorPhase: null, errorCode: null, storeReceipt: undefined });
  storeAttempt('begin');
  try {
    const result = await invoke('store_update', { action: onClose ? 'installOnClose' : 'install' });
    if (result === 'submitted') {
      patchState({ status: 'idle', storeReceipt: onClose ? undefined : 'submitted' });
      return { ok: true, action: 'submitted' };
    }
    if (result !== 'current') throw new Error();
    storeAttempt('clear');
    patchState({ status: 'up-to-date', availableVersion: null });
    return { ok: true, action: 'noop' };
  } catch (e) {
    storeAttempt('clear');
    storeFailed('install', e);
    return { ok: false, action: 'noop' };
  }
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

  // Never clobber an active download or installation!
  if (state.status === 'downloading' || state.status === 'installing') {
    return getAppUpdateState();
  }

  const now = Date.now();
  const invoke = getActiveTauriInvoke();

  // Keep already-staged 'ready-to-restart' intact, while STILL refreshing stale multi-instance counts (Tauri)
  // and populating missing release notes / version metadata (Web PWA & Portable ZIP SW upgrade)!
  if (state.status === 'ready-to-restart' && state.updateSource === 'store') {
    return refreshAppUpdateSafetyStatus();
  }
  if (state.status === 'ready-to-restart') {
    if (state.runtime === 'tauri' && invoke) {
      const probe = await refreshRunningInstanceProbe(invoke);
      patchState({
        lastCheckedAt: now,
        autoUpdateDeferredReason: computeDeferredReason(probe, state.mode),
      });
      return getAppUpdateState();
    }
    if (
      (state.runtime === 'web' || (state.runtime === 'desktop-loopback' && loopbackLauncherReady)) &&
      (manual || !state.releaseNotes || !state.availableVersion)
    ) {
      const manifestUrl = state.runtime === 'desktop-loopback' ? '/__check-update' : '/version.json';
      const manifest = await fetchManifestFromUrl(manifestUrl, {
        loopbackProxy: state.runtime === 'desktop-loopback',
      });
      if (manifest) {
        patchState({
          availableVersion: state.availableVersion || manifest.version,
          releaseNotes: buildReleaseNotesFromManifest(
            manifest,
            state.platform,
            state.runtime === 'desktop-loopback' ? 'portable' : 'web',
          ),
          lastCheckedAt: now,
        });
      }
    }
    return getAppUpdateState();
  }

  const prevStatus = state.status;
  patchState({ status: 'checking', error: null, errorPhase: null, errorCode: null });

  // 1) Native Tauri Desktop path
  if (state.runtime === 'tauri' && invoke) {
    let receivedBundle = false;
    let caps: TauriUpdaterCapabilities = {
      configured: state.nativeUpdaterConfigured,
      inAppSupported: state.nativeInstallSupported,
      platform: state.platform,
      arch: 'unknown',
      bundleKind: state.bundleKind,
      currentVersion: state.currentVersion,
      runningInstanceCount: state.runningInstanceCount,
      sameSessionInstanceCount: state.sameSessionInstanceCount,
      otherSessionInstanceCount: state.otherSessionInstanceCount,
      instanceProbeFailed: state.instanceProbeFailed,
      otherInstancesRunning: state.otherInstancesRunning,
    };
    try {
      const rawCaps = await invoke('get_updater_capabilities');
      const parsedCaps = normalizeCapabilities(rawCaps, state.currentVersion);
      // A Windows Store installation must never fall back to the public manifest.
      // An explicit 'unknown' from a dev build differs from a missing host reply.
      if (parsedCaps && rawCaps && typeof rawCaps === 'object' && 'bundleKind' in rawCaps &&
          typeof rawCaps.bundleKind === 'string' && rawCaps.bundleKind.trim() &&
          (state.bundleKind !== 'msix' || parsedCaps.bundleKind === 'msix')) {
        receivedBundle = true;
        caps = parsedCaps;
        applyTauriCapabilitiesTelemetry(parsedCaps);
        const capArch = normalizeTelemetryArch(parsedCaps.arch);
        if (capArch !== 'unknown') {
          detectedArch = capArch;
        }
        patchState({
          nativeUpdaterConfigured: parsedCaps.configured,
          nativeInstallSupported: parsedCaps.inAppSupported,
          platform: parsedCaps.platform !== 'unknown' ? parsedCaps.platform : state.platform,
          windowsBuild: parsedCaps.windowsBuild,
          bundleKind: parsedCaps.bundleKind,
          currentVersion: parsedCaps.currentVersion,
          runningInstanceCount: parsedCaps.runningInstanceCount,
          sameSessionInstanceCount: parsedCaps.sameSessionInstanceCount,
          otherSessionInstanceCount: parsedCaps.otherSessionInstanceCount,
          instanceProbeFailed: parsedCaps.instanceProbeFailed,
          otherInstancesRunning: parsedCaps.otherInstancesRunning,
        });
      }
    } catch {
      // Keep the installation type already established at startup, if any.
    }

    // The startup query may have completed while this request was in flight.
    if (!receivedBundle) caps.bundleKind = state.bundleKind;
    if (!receivedBundle && caps.bundleKind === 'unknown' && (state.platform === 'windows' || state.platform === 'unknown')) {
      patchState({
        status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'INSTALLATION_TYPE_UNAVAILABLE' : null,
        errorPhase: manual ? 'check' : null,
        errorCode: manual ? 'installation-type-unavailable' : null,
      });
      return getAppUpdateState();
    }
    if (caps.bundleKind === 'msix') {
      try {
        const result = await invoke('store_update', { action: 'check' });
        if (result === 'available' || result === 'current') {
          patchState({ status: result === 'available' ? 'available' : 'up-to-date',
            updateSource: 'store', lastCheckedAt: now, availableVersion: null, releaseNotes: null,
            autoUpdateDeferredReason: null, downloadProgress: null });
          if (result === 'available' && state.mode === 'auto') await downloadStoreUpdate(invoke, true);
          return getAppUpdateState();
        }
        // Never consult the website for a Store installation, even on an unexpected IPC reply.
        // The user can still open the Store product page manually.
        storeFailed('check', 'STORE_UNAVAILABLE');
        return getAppUpdateState();
      } catch (e) {
        storeFailed('check', e);
        return getAppUpdateState();
      }
    }

    const manifestPromise = fetchManifestFromUrl(DESK2D_VERSION_MANIFEST_URL);
    // 1a) Native signed Tauri updater check (when configured & supported for this bundle)
    if (caps.configured && caps.inAppSupported) {
      try {
        const rawCheck = await invoke('check_desktop_update');
        const result = normalizeCheckResult(rawCheck, caps.currentVersion);
        const manifest = await manifestPromise;

        const instancePatch: Partial<AppUpdateState> = {
          runningInstanceCount: result?.runningInstanceCount ?? caps.runningInstanceCount,
          sameSessionInstanceCount: result?.sameSessionInstanceCount ?? caps.sameSessionInstanceCount,
          otherSessionInstanceCount: result?.otherSessionInstanceCount ?? caps.otherSessionInstanceCount,
          instanceProbeFailed: result?.instanceProbeFailed ?? caps.instanceProbeFailed,
          otherInstancesRunning: result?.otherInstancesRunning ?? caps.otherInstancesRunning,
        };

        if (result?.available && result.version && isNewerVersion(result.version, caps.currentVersion)) {
          if (shouldSuppressForSkipped(result.version, manual)) {
            patchState({
              status: 'up-to-date',
              ...instancePatch,
              lastCheckedAt: now,
              error: null,
              errorPhase: null,
              errorCode: null,
            });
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
            ...instancePatch,
            releaseNotes: notes,
            lastCheckedAt: now,
            error: null,
            errorPhase: null,
            errorCode: null,
          });

          if (state.mode === 'auto' && !manual) {
            void runNativeAutoDownloadAndMaybeInstall(result.version);
          }
          return getAppUpdateState();
        }

        if (manifest && isNewerVersion(manifest.version, caps.currentVersion)) {
          if (shouldSuppressForSkipped(manifest.version, manual)) {
            patchState({ status: 'up-to-date', lastCheckedAt: now, error: null, errorPhase: null, errorCode: null });
            return getAppUpdateState();
          }
          patchState({
            status: 'available',
            availableVersion: manifest.version,
            updateSource: 'manifest-download',
            ...instancePatch,
            releaseNotes: buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind),
            lastCheckedAt: now,
            error: null,
            errorPhase: null,
            errorCode: null,
          });
          return getAppUpdateState();
        }

        patchState({
          status: 'up-to-date',
          availableVersion: null,
          updateSource: 'none',
          ...instancePatch,
          releaseNotes: manifest ? buildReleaseNotesFromManifest(manifest, caps.platform, caps.bundleKind) : null,
          lastCheckedAt: now,
          error: null,
          errorPhase: null,
          errorCode: null,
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
              errorPhase: null,
              errorCode: null,
            });
            return getAppUpdateState();
          }
        }
        const rawErr = err instanceof Error ? err.message : String(err ?? '');
        patchState({
          status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
          lastCheckedAt: now,
          error: manual ? rawErr || 'Could not reach the update server.' : null,
          errorPhase: manual ? 'check' : null,
          errorCode: manual ? (rawErr.includes('UPDATER_BUSY') ? 'busy' : 'offline') : null,
        });
        return getAppUpdateState();
      }
    }

    // 1b) Tauri fallback (Windows MSI, Linux .deb, or unsigned local build): check desk2d.com/version.json
    const manifest = await manifestPromise;
    if (!manifest) {
      patchState({
        status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'Could not reach desk2d.com to check for updates.' : null,
        errorPhase: manual ? 'check' : null,
        errorCode: manual ? 'offline' : null,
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
        errorPhase: null,
        errorCode: null,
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
      errorPhase: null,
      errorCode: null,
    });
    return getAppUpdateState();
  }

  // 2) Portable ZIP / Windows loopback launcher path (`/__check-update`)
  if (state.runtime === 'desktop-loopback') {
    if (!loopbackLauncherReady) {
      // Honest error on manual check when launcher proxy is not running (never claim "up to date" without checking!).
      patchState({
        status: manual ? 'error' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'Local launcher update endpoint is unavailable in this session.' : null,
        errorPhase: manual ? 'check' : null,
        errorCode: manual ? 'offline' : null,
      });
      return getAppUpdateState();
    }
    const manifest = await fetchManifestFromUrl('/__check-update', { loopbackProxy: true });
    if (!manifest) {
      patchState({
        status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'Could not reach desk2d.com to check for updates.' : null,
        errorPhase: manual ? 'check' : null,
        errorCode: manual ? 'offline' : null,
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
        errorPhase: null,
        errorCode: null,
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
      errorPhase: null,
      errorCode: null,
    });
    return getAppUpdateState();
  }

  // 3) Online Web / PWA path (`desk2d.com/app/`) — strictly same-origin (`/version.json` + `./sw.js`)
  if (state.runtime === 'web') {
    const [swRes, manifest] = await Promise.all([
      checkSwUpdateNow(),
      fetchManifestFromUrl('/version.json'),
    ]);

    const manifestIsNewer = Boolean(manifest && isNewerVersion(manifest.version, state.currentVersion));
    const swIsWaiting = swRes.waiting || swUpdateWaiting || hasWaitingSwWorker();

    if (swIsWaiting) {
      const targetVer = manifestIsNewer && manifest ? manifest.version : state.availableVersion;
      if (shouldSuppressForSkipped(targetVer, manual)) {
        patchState({ status: 'up-to-date', lastCheckedAt: now, error: null, errorPhase: null, errorCode: null });
        return getAppUpdateState();
      }
      patchState({
        status: 'ready-to-restart',
        availableVersion: targetVer,
        updateSource: 'sw',
        releaseNotes: manifest ? buildReleaseNotesFromManifest(manifest, state.platform, 'web') : state.releaseNotes,
        lastCheckedAt: now,
        autoUpdateDeferredReason: computeDeferredReason(
          { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false },
          state.mode,
        ),
        error: null,
        errorPhase: null,
        errorCode: null,
      });
      return getAppUpdateState();
    }

    if (manifestIsNewer && manifest) {
      if (shouldSuppressForSkipped(manifest.version, manual)) {
        patchState({ status: 'up-to-date', lastCheckedAt: now, error: null, errorPhase: null, errorCode: null });
        return getAppUpdateState();
      }
      // Manifest announces a newer build while SW is still installing or not yet fetched.
      // Keep status 'available' (NOT 'ready-to-restart') so applyAppUpdate verifies SW readiness first.
      patchState({
        status: 'available',
        availableVersion: manifest.version,
        updateSource: 'sw',
        releaseNotes: buildReleaseNotesFromManifest(manifest, state.platform, 'web'),
        lastCheckedAt: now,
        error: swRes.installing ? 'Service worker is still preparing the new version.' : null,
        errorPhase: swRes.installing ? 'download' : null,
        errorCode: swRes.installing ? 'sw-not-ready' : null,
      });
      return getAppUpdateState();
    }

    // Honest offline detection on manual Web check: if both manifest fetch and SW check failed/unavailable, report error!
    if (!manifest && (swRes.failed || !swRes.checked)) {
      patchState({
        status: manual ? 'error' : prevStatus === 'available' ? 'available' : 'idle',
        lastCheckedAt: now,
        error: manual ? 'Could not reach the server to check for updates (offline?).' : null,
        errorPhase: manual ? 'check' : null,
        errorCode: manual ? 'offline' : null,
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
      errorPhase: null,
      errorCode: null,
    });
    return getAppUpdateState();
  }

  patchState({
    status: manual ? 'error' : 'idle',
    lastCheckedAt: now,
    error: manual ? 'Update checks are unavailable in this environment.' : null,
    errorPhase: manual ? 'check' : null,
    errorCode: manual ? 'offline' : null,
  });
  return getAppUpdateState();
}

export function checkForAppUpdates(options?: { manual?: boolean }): Promise<AppUpdateState> {
  const manual = Boolean(options?.manual);
  if (manual) {
    if (manualCheckInFlight) return manualCheckInFlight;
    const run = (async () => {
      // If a background check is already running, wait for it to settle before performing a fresh manual check
      // so errors and skipped versions are NEVER hidden by the background run.
      if (bgCheckInFlight) {
        try {
          await bgCheckInFlight;
        } catch {
          // ignore
        }
      }
      return performCheckForAppUpdates(true);
    })().finally(() => {
      manualCheckInFlight = null;
    });
    manualCheckInFlight = run;
    return run;
  }

  if (manualCheckInFlight) return manualCheckInFlight;
  if (bgCheckInFlight) return bgCheckInFlight;
  const run = performCheckForAppUpdates(false).finally(() => {
    bgCheckInFlight = null;
  });
  bgCheckInFlight = run;
  return run;
}

/**
 * Execute the primary update action when the user clicks "Update Now" / "Download & Install" / "Restart":
 * - Enforces the shared CAD Save Gate BEFORE starting AND right before handoff (even if edited during download!).
 * - Enforces multi-instance Windows check before native install.
 * - Flushes autosave synchronously before exiting/reloading.
 */
export async function applyAppUpdate(options?: ApplyAppUpdateOptions): Promise<ApplyAppUpdateResult> {
  if (applyInFlight || state.status === 'downloading' || state.status === 'installing') {
    return { ok: false, action: 'noop', error: 'Update already in progress.' };
  }
  const allowDiscard = Boolean(options?.allowDiscardUnsaved);

  const requiresRestartOrReload =
    state.runtime === 'web' || state.updateSource === 'sw' || state.updateSource === 'tauri-native';

  // Shared CAD Save Gate (pre-check BEFORE mutating consent/mode when blocked)
  if (requiresRestartOrReload && hasUnsavedWork && !allowDiscard) {
    patchState({
      autoUpdateDeferredReason: 'unsaved-work',
      error: null,
      errorPhase: null,
      errorCode: 'unsaved-work',
    });
    return { ok: false, action: 'blocked-unsaved' };
  }

  // Atomic opt-in + mode persistence when confirmed via the Update Dialog mode selector
  if (options?.enableTelemetryConsent) {
    const savedConsent = writeUpdateTelemetryConsent(true, storageRef);
    syncUpdateTelemetryConsentState(savedConsent, state.currentVersion, storageRef);
    setSwUpdateTelemetryConsent(savedConsent);
    patchState({ telemetryConsent: savedConsent });
  }

  let deferredWebSwMode: AppUpdateMode | null = null;
  if (options?.nextMode) {
    const consentNow = readUpdateTelemetryConsent(storageRef);
    const requested = normalizeAppUpdateMode(options.nextMode, getDefaultAppUpdateMode(state.runtime, consentNow));
    const effective = resolveEffectiveAppUpdateMode(requested, consentNow);
    const savedMode = writeAppUpdateMode(effective, storageRef);
    if (state.runtime === 'web' || state.updateSource === 'sw') {
      // Defer updating SW auto-reload mode until after checkSwUpdateNow() so applyAppUpdate
      // owns the flush + single 'manual' reload handoff without triggering a premature auto-reload.
      deferredWebSwMode = savedMode;
    } else {
      setSwUpdateMode(savedMode);
    }
    patchState({ mode: savedMode, telemetryConsent: consentNow });
  }

  applyInFlight = true;
  try {
    if (state.bundleKind === 'msix' && state.updateSource === 'store') {
      const host = getActiveTauriInvoke();
      if (!host) return { ok: false, action: 'noop' };
      if (options?.storeOnClose) {
        if (state.mode !== 'auto' || !state.installOnExitArmed || state.status !== 'ready-to-restart') {
          return { ok: false, action: 'noop' };
        }
        ++storeArmRequest;
        patchState({ installOnExitArmed: false });
      }
      if (hasUnsavedWork) return { ok: false, action: 'blocked-unsaved' };
      return await applyStoreUpdate(host, options?.storeOnClose);
    }
    // 1) Web PWA or Portable ZIP Service Worker reload
    if (state.runtime === 'web' || state.updateSource === 'sw') {
      // Keep SW auto-reload suppressed across checkSwUpdateNow (including updatefound/statechange
      // and controllerchange listeners), runBeforeInstallFlush, and the single manual handoff.
      const releaseManualSwHandoff = beginSwManualUpdateHandoff();
      try {
        // Ensure a waiting SW is genuinely ready before reloading so we don't reload into the stale cache-first shell!
        if (!hasWaitingSwWorker()) {
          const swRes = await checkSwUpdateNow({ suppressAutoReload: true });
          if (!swRes.waiting && !hasWaitingSwWorker()) {
            if (deferredWebSwMode) setSwUpdateMode(deferredWebSwMode);
            patchState({
              status: 'available',
              error: 'New browser version is still preparing in the background. Please try again shortly.',
              errorPhase: 'download',
              errorCode: 'sw-not-ready',
            });
            return { ok: false, action: 'sw-not-ready' };
          }
        }
        if (deferredWebSwMode) setSwUpdateMode(deferredWebSwMode);

        // Re-check CAD Save Gate after SW check
        if (hasUnsavedWork && !allowDiscard) {
          patchState({
            status: 'ready-to-restart',
            autoUpdateDeferredReason: 'unsaved-work',
            error: null,
            errorPhase: null,
            errorCode: 'unsaved-work',
          });
          return { ok: false, action: 'blocked-unsaved' };
        }

        await runBeforeInstallFlush();

        // CRITICAL: Re-check CAD Save Gate AFTER async autosave flush completes (last line before handoff!)
        if (hasUnsavedWork && !allowDiscard) {
          patchState({
            status: 'ready-to-restart',
            autoUpdateDeferredReason: 'unsaved-work',
            error: null,
            errorPhase: null,
            errorCode: 'unsaved-work',
          });
          return { ok: false, action: 'blocked-unsaved' };
        }

        setSwReloadAbortedHandler(() => {
          clearPendingUpdateTransition(storageRef);
          if (state.status === 'installing') {
            patchState({
              status: 'ready-to-restart',
              autoUpdateDeferredReason: computeDeferredReason(
                { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false },
                state.mode,
              ),
              ...(hasUnsavedWork ? { errorCode: 'unsaved-work' as AppUpdateErrorCode } : {}),
            });
          }
        });

        patchState({ status: 'installing', error: null, errorPhase: null, errorCode: null });
        emitUpdateStartedTelemetry('manual', state.availableVersion);
        const applied = applyPendingSwUpdate({
          allowReloadWithoutWaiting: false,
          allowDiscardUnsaved: allowDiscard,
        });
        if (!applied) {
          if (hasUnsavedWork && !allowDiscard) {
            clearPendingUpdateTransition(storageRef);
            patchState({
              status: 'ready-to-restart',
              autoUpdateDeferredReason: 'unsaved-work',
              error: null,
              errorPhase: null,
              errorCode: 'unsaved-work',
            });
            return { ok: false, action: 'blocked-unsaved' };
          }
          emitUpdateFailedTelemetry('manual', state.availableVersion, 'sw-not-ready');
          patchState({
            status: 'available',
            error: 'New browser version is not yet ready to activate.',
            errorPhase: 'download',
            errorCode: 'sw-not-ready',
          });
          return { ok: false, action: 'sw-not-ready' };
        }
        return { ok: true, action: 'reloaded' };
      } finally {
        releaseManualSwHandoff();
      }
    }

    // 2) Native Tauri in-app updater
    const invoke = getActiveTauriInvoke();
    if (state.updateSource === 'tauri-native' && invoke && state.nativeUpdaterConfigured && state.nativeInstallSupported) {
      const targetVersion = state.availableVersion;
      const needsDownload = state.status !== 'ready-to-restart';
      let downloadDone = !needsDownload;
      let pollId: ReturnType<typeof setInterval> | null = null;
      try {
        if (needsDownload) {
          patchState({
            status: 'downloading',
            downloadProgress: 0,
            downloadedBytes: 0,
            totalBytes: null,
            error: null,
            errorPhase: null,
            errorCode: null,
          });
          emitUpdateStartedTelemetry('manual', targetVersion);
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
          await invoke('download_desktop_update', { expectedVersion: targetVersion });
          clearInterval(pollId);
          pollId = null;
          downloadDone = true;
        }

        // CRITICAL: Re-check CAD Save Gate after download completes!
        if (hasUnsavedWork && !allowDiscard) {
          clearPendingUpdateTransition(storageRef);
          patchState({
            status: 'ready-to-restart',
            downloadProgress: 100,
            autoUpdateDeferredReason: 'unsaved-work',
            error: null,
            errorPhase: null,
            errorCode: 'unsaved-work',
          });
          return { ok: false, action: 'blocked-unsaved' };
        }

        // CRITICAL: Hard-block if ANY other Desk2D window/RDS session is open or process probe fails!
        const preFlushProbe = await refreshRunningInstanceProbe(invoke);
        const preFlushInstBlock = computeInstanceDeferredReason(preFlushProbe);
        if (preFlushInstBlock) {
          clearPendingUpdateTransition(storageRef);
          patchState({
            status: 'ready-to-restart',
            downloadProgress: 100,
            ...instanceProbePatch(preFlushProbe),
            autoUpdateDeferredReason: preFlushInstBlock,
            error: null,
            errorPhase: null,
            errorCode: preFlushInstBlock as AppUpdateErrorCode,
          });
          return { ok: false, action: 'blocked-multi-instance' };
        }

        await runBeforeInstallFlush();

        // CRITICAL: Re-check CAD Save Gate AND running instances AFTER async autosave flush completes!
        if (hasUnsavedWork && !allowDiscard) {
          clearPendingUpdateTransition(storageRef);
          patchState({
            status: 'ready-to-restart',
            downloadProgress: 100,
            autoUpdateDeferredReason: 'unsaved-work',
            error: null,
            errorPhase: null,
            errorCode: 'unsaved-work',
          });
          return { ok: false, action: 'blocked-unsaved' };
        }

        const postFlushProbe = await refreshRunningInstanceProbe(invoke);
        const postFlushInstBlock = computeInstanceDeferredReason(postFlushProbe);
        if (postFlushInstBlock) {
          clearPendingUpdateTransition(storageRef);
          patchState({
            status: 'ready-to-restart',
            downloadProgress: 100,
            ...instanceProbePatch(postFlushProbe),
            autoUpdateDeferredReason: postFlushInstBlock,
            error: null,
            errorPhase: null,
            errorCode: postFlushInstBlock as AppUpdateErrorCode,
          });
          return { ok: false, action: 'blocked-multi-instance' };
        }

        // FINAL synchronous CAD Save Gate check after the last await (zero awaits before install IPC!)
        if (hasUnsavedWork && !allowDiscard) {
          clearPendingUpdateTransition(storageRef);
          patchState({
            status: 'ready-to-restart',
            downloadProgress: 100,
            autoUpdateDeferredReason: 'unsaved-work',
            error: null,
            errorPhase: null,
            errorCode: 'unsaved-work',
          });
          return { ok: false, action: 'blocked-unsaved' };
        }

        if (!needsDownload) {
          emitUpdateStartedTelemetry('manual', targetVersion);
        }
        patchState({
          status: 'installing',
          downloadProgress: 100,
          error: null,
          errorPhase: null,
          errorCode: null,
        });
        await invoke('install_desktop_update', {
          expectedVersion: targetVersion,
        });
        return { ok: true, action: 'installed' };
      } catch (err) {
        if (pollId) clearInterval(pollId);
        const msg = err instanceof Error ? err.message : String(err ?? 'Update installation failed.');
        if (msg.includes('WIX_INSTALL_CONFLICT') || msg.includes('INSTALL_SCOPE_MISMATCH')) {
          clearPendingUpdateTransition(storageRef);
          patchState({
            status: 'available',
            nativeInstallSupported: false,
            updateSource: 'manifest-download',
            downloadProgress: null,
            autoUpdateDeferredReason: null,
            error: null,
            errorPhase: null,
            errorCode: null,
          });
          return { ok: false, action: 'noop', error: msg };
        }
        if (
          msg.includes('OTHER_INSTANCES_RUNNING') ||
          msg.includes('OTHER_SESSIONS_RUNNING') ||
          msg.includes('INSTANCE_PROBE_FAILED')
        ) {
          clearPendingUpdateTransition(storageRef);
          const reason: AppUpdateDeferredReason = msg.includes('INSTANCE_PROBE_FAILED')
            ? 'instance-probe-failed'
            : msg.includes('OTHER_SESSIONS_RUNNING')
              ? 'other-sessions'
              : 'other-instances';
          patchState({
            status: 'ready-to-restart',
            downloadProgress: 100,
            otherInstancesRunning: true,
            instanceProbeFailed: reason === 'instance-probe-failed',
            otherSessionInstanceCount: reason === 'other-sessions' ? Math.max(1, state.otherSessionInstanceCount) : state.otherSessionInstanceCount,
            runningInstanceCount: reason === 'instance-probe-failed' ? 0 : Math.max(2, state.runningInstanceCount),
            autoUpdateDeferredReason: reason,
            error: null,
            errorPhase: null,
            errorCode: reason as AppUpdateErrorCode,
          });
          return { ok: false, action: 'blocked-multi-instance' };
        }
        const phase: AppUpdateErrorPhase = !downloadDone ? 'download' : 'install';
        const telemetryCode: UpdateTelemetryErrorCode = msg.includes('UPDATER_BUSY')
          ? 'busy'
          : !downloadDone
            ? 'download-failed'
            : 'install-failed';
        emitUpdateFailedTelemetry('manual', targetVersion, telemetryCode);
        patchState({
          status: !downloadDone ? 'available' : 'ready-to-restart',
          downloadProgress: phase === 'download' ? null : 100,
          error: msg,
          errorPhase: phase,
          errorCode: msg.includes('UPDATER_BUSY') ? 'busy' : 'generic',
        });
        return { ok: false, action: 'noop', error: msg };
      }
    }

    // 3) Direct download fallback (Windows MSI, Portable ZIP, Linux .deb, unsigned Tauri)
    const dlUrl = state.releaseNotes?.downloadUrl ?? DESK2D_RELEASES_URL;
    const opened = await openAllowedUpdateUrl(dlUrl);
    if (opened) {
      emitUpdateStartedTelemetry('manual', state.availableVersion);
      return { ok: true, action: 'opened-download' };
    }
    emitUpdateFailedTelemetry('manual', state.availableVersion, 'download-failed');
    const msg = 'Could not open the download link in your browser.';
    patchState({ error: msg, errorPhase: 'download', errorCode: 'generic' });
    return { ok: false, action: 'noop', error: msg };
  } finally {
    applyInFlight = false;
  }
}

/**
 * Always-available manual download action (zero update statistics):
 * - Opens the website download section (`https://desk2d.com/#download` / `/da/#download`)
 *   so the user chooses and downloads the installer from desk2d.com themselves.
 * - On web (`/app/`), opens `/app/` when no explicit website link is requested.
 * Never sends update statistics and never blocks on update telemetry consent.
 */
export async function openManualAppUpdateDownload(
  win?: Window | null,
  lang?: AppLanguage,
): Promise<ApplyAppUpdateResult> {
  if (state.runtime === 'web') {
    const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null;
    if (targetWin && typeof targetWin.open === 'function') {
      targetWin.open('/app/', '_blank', 'noopener,noreferrer');
      return { ok: true, action: 'opened-download' };
    }
    const openedFallback = await openAllowedUpdateUrl(getManualDownloadSectionUrl(lang), win);
    return openedFallback
      ? { ok: true, action: 'opened-download' }
      : { ok: false, action: 'noop', error: 'Could not open the manual update link in your browser.' };
  }

  const dlPageUrl = state.bundleKind === 'msix' ? DESK2D_MS_STORE_APP_URL : getManualDownloadSectionUrl(lang);
  const opened = await openAllowedUpdateUrl(dlPageUrl, win);
  if (opened) {
    return { ok: true, action: 'opened-download' };
  }
  const msg = 'Could not open the download link in your browser.';
  patchState({ error: msg, errorPhase: 'download', errorCode: 'generic' });
  return { ok: false, action: 'noop', error: msg };
}

function isUsageCounterEnabledNow(): boolean {
  if (usageCounterEnabledRuntime === false) return false;
  return readUsageCounterEnabled(storageRef);
}

function triggerDailyUsagePingIfEnabled(): void {
  if (!isUsageCounterEnabledNow() || telemetryDisabledByHostEnv) return;
  if (state.runtime !== 'tauri' && state.runtime !== 'web') return;

  const invoke = getActiveTauriInvoke();
  if (state.runtime === 'tauri' && (!tauriCapsResolved || state.bundleKind === 'unknown') && invoke) {
    void invoke('get_updater_capabilities')
      .then((raw) => {
        const parsed = normalizeCapabilities(raw, state.currentVersion);
        applyTauriCapabilitiesTelemetry(parsed);
        if (!isUsageCounterEnabledNow() || telemetryDisabledByHostEnv) return;
        const opts = getTelemetryOptions();
        if (parsed) {
          const capArch = normalizeTelemetryArch(parsed.arch);
          if (capArch !== 'unknown') detectedArch = capArch;
          return reportDailyActiveUsageIfNeeded(
            {
              currentVersion: parsed.currentVersion,
              runtime: state.runtime,
              bundleKind: parsed.bundleKind,
              os: parsed.platform !== 'unknown' ? parsed.platform : resolveTelemetryOsOverride(),
              arch: capArch !== 'unknown' ? capArch : detectedArch,
            },
            opts,
          );
        }
        return reportDailyActiveUsageIfNeeded(
          {
            currentVersion: state.currentVersion,
            runtime: state.runtime,
            bundleKind: state.bundleKind,
            os: resolveTelemetryOsOverride(),
            arch: detectedArch,
          },
          opts,
        );
      })
      .catch(() => {
        if (!isUsageCounterEnabledNow() || telemetryDisabledByHostEnv) return;
        return reportDailyActiveUsageIfNeeded(
          {
            currentVersion: state.currentVersion,
            runtime: state.runtime,
            bundleKind: state.bundleKind,
            os: resolveTelemetryOsOverride(),
            arch: detectedArch,
          },
          getTelemetryOptions(),
        );
      });
    return;
  }

  void reportDailyActiveUsageIfNeeded(
    {
      currentVersion: state.currentVersion,
      runtime: state.runtime,
      bundleKind: state.bundleKind,
      os: resolveTelemetryOsOverride(),
      arch: detectedArch,
    },
    getTelemetryOptions(),
  );
}

function triggerUsageSummaryFlushIfEnabled(mode: UsageFlushMode): void {
  if (!isUsageCounterEnabledNow() || telemetryDisabledByHostEnv) return;
  if (state.runtime !== 'tauri' && state.runtime !== 'web') return;
  const invoke = getActiveTauriInvoke();
  if (state.runtime === 'tauri' && !tauriCapsResolved && invoke) {
    void invoke('get_updater_capabilities')
      .then((raw) => {
        applyTauriCapabilitiesTelemetry(normalizeCapabilities(raw, state.currentVersion));
        if (!isUsageCounterEnabledNow() || telemetryDisabledByHostEnv) return;
        return flushUsageSummaryIfNeeded(
          {
            mode,
            currentVersion: state.currentVersion,
            runtime: state.runtime,
            os: resolveTelemetryOsOverride(),
          },
          getTelemetryOptions(),
        );
      })
      .catch(() => {
        if (!isUsageCounterEnabledNow() || telemetryDisabledByHostEnv) return;
        return flushUsageSummaryIfNeeded(
          {
            mode,
            currentVersion: state.currentVersion,
            runtime: state.runtime,
            os: resolveTelemetryOsOverride(),
          },
          getTelemetryOptions(),
        );
      });
    return;
  }
  void flushUsageSummaryIfNeeded(
    {
      mode,
      currentVersion: state.currentVersion,
      runtime: state.runtime,
      os: resolveTelemetryOsOverride(),
    },
    getTelemetryOptions(),
  );
}

export function flushAppUsageSummary(mode: UsageFlushMode = 'background'): void {
  triggerUsageSummaryFlushIfEnabled(mode);
}

export function setAppUsageCounterEnabled(enabled: boolean): boolean {
  const next = Boolean(enabled);
  usageCounterEnabledRuntime = next;
  if(!next) setProgressOptIn(false);
  if (!next) {
    // Wipe analytics/telemetry keys FIRST to free localStorage quota before persisting the opt-out flag,
    // so opting out never fails silently with QuotaExceededError and re-enables on reload.
    syncUsageCounterState(false, storageRef);
    syncUsageSummaryState(false, storageRef);
  }
  const saved = writeUsageCounterEnabled(next, storageRef);
  syncUsageCounterState(saved, storageRef);
  syncUsageSummaryState(saved, storageRef);
  if (saved && initialized && Number.isFinite(startupDelayMsSetting)) {
    triggerDailyUsagePingIfEnabled();
    triggerUsageSummaryFlushIfEnabled('rollover');
  }
  return saved;
}

/** Sync in-memory runtime usage-counter override when another tab updates localStorage. */
export function syncAppUsageCounterEnabledFromStorage(): boolean {
  const current = readUsageCounterEnabled(storageRef);
  usageCounterEnabledRuntime = current;
  syncUsageSummaryState(current, storageRef);
  return current;
}

export function initAppUpdater(options: InitAppUpdaterOptions): void {
  if (initialized) return;
  initialized = true;

  storageRef = options.storage;
  fetchImpl = options.fetchFn ?? null;
  tauriInvokeOverride = options.tauriInvoke;
  onBeforeInstallFlushCb = options.onBeforeInstallFlush ?? null;
  allowTelemetryInTests = Boolean(options.allowTelemetryInTests);
  telemetryEndpointOverride = options.telemetryEndpoint;
  startupDelayMsSetting = options.startupDelayMs ?? AUTO_CHECK_STARTUP_DELAY_MS;
  detectedArch = detectTelemetryArch();

  const runtime = options.runtime ?? detectRuntimeMode();
  const platform = options.platform ?? detectDesktopPlatform();
  const telemetryConsent = readUpdateTelemetryConsent(storageRef);
  const defaultMode = getDefaultAppUpdateMode(runtime, telemetryConsent);
  const rawMode = readAppUpdateMode(defaultMode, storageRef);
  const mode = resolveEffectiveAppUpdateMode(rawMode, telemetryConsent);
  const skippedVersion = readSkippedUpdateVersion(storageRef);

  setSwUpdateTelemetryConsent(telemetryConsent);
  setSwUpdateMode(mode);
  setSwBeforeAutoReloadHandler(() => {
    emitUpdateStartedTelemetry('auto', state.availableVersion);
  });

  state = {
    ...createInitialState(options.currentVersion, runtime, platform),
    mode,
    telemetryConsent,
    skippedVersion,
  };
  configureUsageAnalyticsRuntime(runtime, getTelemetryOptions());
  if(runtime==='web') startProgress(runtime,telemetryDisabledByHostEnv);
  emit();

  // Resolve the install type (e.g. Microsoft Store MSIX) right away via local IPC — no network, no
  // telemetry — so Settings and the Update dialog show the correct options even before the first
  // update check runs (or when checks are Off).
  if (runtime === 'tauri') {
    const capsInvoke = getActiveTauriInvoke();
    if (capsInvoke) {
      void capsInvoke('get_updater_capabilities')
        .then((raw) => {
          const parsed = normalizeCapabilities(raw, state.currentVersion);
          if(parsed) applyTauriCapabilitiesTelemetry(parsed);
          if (parsed?.bundleKind === 'msix') {
            patchState({ windowsBuild: parsed.windowsBuild, storeReceipt: storeAttempt('read') });
          }
          if (parsed && state.bundleKind === 'unknown' && parsed.bundleKind !== 'unknown') {
            patchState({
              bundleKind: parsed.bundleKind,
              nativeUpdaterConfigured: parsed.configured,
              nativeInstallSupported: parsed.inAppSupported,
            });
          }
        })
        .catch(() => {
          // Older host without updater commands: keep 'unknown' (manifest fallback handles it).
        });
    }
  }

  // Strictly opt-in boot-completion reporting (zero network/IPC/storage writes when consent is OFF).
  if (readUpdateTelemetryConsent(storageRef)) {
    const bootOptions = getTelemetryOptions();
    const pending = readPendingUpdateTransition(storageRef);
    const lastSeen = readTelemetryLastSeenVersion(storageRef);
    const needsTauriCapsForOutOfBand =
      runtime === 'tauri' &&
      !pending &&
      Boolean(lastSeen) &&
      isNewerVersion(state.currentVersion, lastSeen);
    const invoke = getActiveTauriInvoke();
    if (runtime === 'tauri' && invoke && (needsTauriCapsForOutOfBand || !tauriCapsResolved)) {
      void invoke('get_updater_capabilities')
        .then((raw) => {
          const parsed = normalizeCapabilities(raw, state.currentVersion);
          applyTauriCapabilitiesTelemetry(parsed);
          if (telemetryDisabledByHostEnv) return;
          const refreshedOptions = getTelemetryOptions();
          if (parsed) {
            const capArch = normalizeTelemetryArch(parsed.arch);
            if (capArch !== 'unknown') detectedArch = capArch;
            return reportBootUpdateCompletionIfNeeded(
              {
                currentVersion: needsTauriCapsForOutOfBand ? parsed.currentVersion : state.currentVersion,
                runtime,
                bundleKind: parsed.bundleKind,
                os: parsed.platform !== 'unknown' ? parsed.platform : resolveTelemetryOsOverride(runtime, platform),
                arch: capArch !== 'unknown' ? capArch : detectedArch,
              },
              refreshedOptions,
            );
          }
          return reportBootUpdateCompletionIfNeeded(
            {
              currentVersion: state.currentVersion,
              runtime,
              bundleKind: state.bundleKind,
              os: resolveTelemetryOsOverride(runtime, platform),
              arch: detectedArch,
            },
            refreshedOptions,
          );
        })
        .catch(() =>
          reportBootUpdateCompletionIfNeeded(
            {
              currentVersion: state.currentVersion,
              runtime,
              bundleKind: state.bundleKind,
              os: resolveTelemetryOsOverride(runtime, platform),
              arch: detectedArch,
            },
            bootOptions,
          ),
        );
    } else {
      void reportBootUpdateCompletionIfNeeded(
        {
          currentVersion: state.currentVersion,
          runtime,
          bundleKind: state.bundleKind,
          os: resolveTelemetryOsOverride(runtime, platform),
          arch: detectedArch,
        },
        bootOptions,
      );
    }
  }

  if (Number.isFinite(startupDelayMsSetting) && (runtime === 'tauri' || runtime === 'web')) {
    startupTimer = setTimeout(() => {
      startupTimer = null;
      triggerDailyUsagePingIfEnabled();
      triggerUsageSummaryFlushIfEnabled('rollover');
      if (state.mode !== 'off') {
        void checkForAppUpdates({ manual: false });
      }
    }, Math.max(0, startupDelayMsSetting));
  }

  if (Number.isFinite(startupDelayMsSetting) && (runtime === 'tauri' || runtime === 'web' || runtime === 'desktop-loopback')) {
    periodicTimer = setInterval(() => {
      triggerDailyUsagePingIfEnabled();
      triggerUsageSummaryFlushIfEnabled('rollover');
      if (state.mode !== 'off') {
        void checkForAppUpdates({ manual: false });
      }
    }, AUTO_CHECK_INTERVAL_MS);

    if (typeof document !== 'undefined') {
      visibilityHandler = () => {
        if (document.visibilityState === 'hidden') {
          triggerUsageSummaryFlushIfEnabled('background');
          return;
        }
        if (document.visibilityState !== 'visible') return;
        triggerDailyUsagePingIfEnabled();
        triggerUsageSummaryFlushIfEnabled('rollover');
        if (state.mode === 'off') return;
        const last = state.lastCheckedAt ?? 0;
        if (Date.now() - last >= AUTO_CHECK_INTERVAL_MS) {
          void checkForAppUpdates({ manual: false });
        }
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }

    if (runtime === 'tauri' || runtime === 'web') {
      usageFlushTimer = setInterval(() => {
        triggerUsageSummaryFlushIfEnabled('background');
      }, USAGE_SUMMARY_ACTIVE_FLUSH_INTERVAL_MS);
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      pagehideHandler = () => {
        triggerUsageSummaryFlushIfEnabled('exit');
      };
      window.addEventListener('pagehide', pagehideHandler);
      if (runtime === 'tauri') {
        blurHandler = () => {
          triggerUsageSummaryFlushIfEnabled('background');
        };
        window.addEventListener('blur', blurHandler);
      }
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

/**
 * True when clicking the top-bar "Restart" button can apply the already-staged update directly
 * without opening the Update settings dialog first (the Save Gate and multi-instance probe still
 * run inside `applyAppUpdate()`, opening the dialog only if something blocks or fails).
 */
export function canDirectRestartAppUpdate(s: AppUpdateState): boolean {
  if (s.bundleKind === 'msix') {
    return s.status === 'ready-to-restart' && s.updateSource === 'store';
  }
  return (
    s.status === 'ready-to-restart' &&
    (s.updateSource === 'tauri-native' || s.updateSource === 'sw' || s.runtime === 'web')
  );
}

/**
 * Top-bar update button click coordinator:
 * - When an update is already staged (`ready-to-restart`) and supports in-app restart/reload,
 *   applies it directly without interrupting the user with the Update dialog.
 * - Automatically opens the Update dialog if the Save Gate, another running instance, or an
 *   error prevents the direct restart, or when the update still needs review/download.
 */
export async function triggerRibbonAppUpdateAction(callbacks: {
  openUpdateDialog: () => void;
}): Promise<'direct-applied' | 'opened-dialog' | 'busy'> {
  if (state.status === 'installing') {
    return 'busy';
  }
  if (canDirectRestartAppUpdate(state)) {
    const res = await applyAppUpdate();
    if (res.ok) {
      return 'direct-applied';
    }
    if (res.action === 'noop' && res.error === 'Update already in progress.') {
      return 'busy';
    }
    callbacks.openUpdateDialog();
    return 'opened-dialog';
  }
  callbacks.openUpdateDialog();
  return 'opened-dialog';
}

/** Test-only reset helper (no-op in production runtime). */
export function _resetAppUpdaterForTest(): void {
  ++storeArmRequest;
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (periodicTimer) {
    clearInterval(periodicTimer);
    periodicTimer = null;
  }
  if (usageFlushTimer) {
    clearInterval(usageFlushTimer);
    usageFlushTimer = null;
  }
  if (visibilityHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
  if (pagehideHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('pagehide', pagehideHandler);
    pagehideHandler = null;
  }
  if (blurHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('blur', blurHandler);
    blurHandler = null;
  }
  setSwReloadAbortedHandler(null);
  setSwBeforeAutoReloadHandler(null);
  _resetUpdateTelemetryForTest();
  _resetUsageAnalyticsForTest();
  _resetUsageCounterPreferenceMemoryForTest();
  initialized = false;
  installOnExitRequestedVersion = '';
  storageRef = undefined;
  fetchImpl = null;
  tauriInvokeOverride = undefined;
  onBeforeInstallFlushCb = null;
  detectedArch = 'unknown';
  allowTelemetryInTests = false;
  telemetryDisabledByHostEnv = false;
  tauriCapsResolved = false;
  telemetryEndpointOverride = undefined;
  usageCounterEnabledRuntime = null;
  startupDelayMsSetting = AUTO_CHECK_STARTUP_DELAY_MS;
  hasUnsavedWork = false;
  hasUserDrawingOpen = false;
  loopbackLauncherReady = false;
  swUpdateWaiting = false;
  bgCheckInFlight = null;
  manualCheckInFlight = null;
  applyInFlight = false;
  autoDownloadTriggeredVersion = null;
  state = createInitialState();
  listeners.clear();
  appMessagesFeed = [];
  appMessagesFeedListeners.clear();
}
