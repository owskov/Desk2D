/**
 * Consent-gated, privacy-first in-app update telemetry sender.
 *
 * Privacy Guarantees:
 * - Strictly opt-in: makes ZERO network calls and writes ZERO telemetry state while
 *   `readUpdateTelemetryConsent()` is `false` (the default).
 * - Sends ONLY allowlisted, non-PII technical fields (OS, CPU arch, runtime/bundle kind,
 *   manual vs automatic trigger, sanitized SemVer from/to versions, UI language, viewport width,
 *   and sanitized error enum on failure).
 * - Never sends drawings, filenames, email addresses, IP addresses, or raw User-Agent strings.
 * - Automatically skips loopback (`127.0.0.1` / `localhost`), `file:`, `desktop-loopback`,
 *   and automated test browsers (`navigator.webdriver`) unless explicitly enabled in unit tests.
 * - Fire-and-forget (`keepalive: true`, bounded timeout, silent failure) so telemetry can never
 *   block or break a CAD workflow or app update.
 */
import {
  PreferenceStorageLike,
  readUpdateTelemetryConsent,
} from './appPreferences';
import { AppLanguage, readAppLanguage } from './i18n';

export type UpdateTelemetryEvent =
  | 'app_update_started'
  | 'app_update_completed'
  | 'app_update_failed';

export type UpdateTelemetryTrigger = 'manual' | 'auto';
export type UpdateTelemetryRuntime = 'tauri' | 'web' | 'desktop-loopback' | 'unknown';
export type UpdateTelemetryBundleKind =
  | 'nsis'
  | 'msi'
  | 'dmg'
  | 'appimage'
  | 'deb'
  | 'msix'
  | 'portable'
  | 'pwa'
  | 'unknown';
export type UpdateTelemetryOs = 'windows' | 'macos' | 'linux' | 'unknown';
export type UpdateTelemetryArch = 'x64' | 'arm64' | 'unknown';
export type UpdateTelemetryErrorCode =
  | 'offline'
  | 'busy'
  | 'unsaved-work'
  | 'other-instances'
  | 'other-sessions'
  | 'instance-probe-failed'
  | 'sw-not-ready'
  | 'download-failed'
  | 'install-failed'
  | 'check-failed'
  | 'generic';

export interface UpdateTelemetryPayload {
  event: UpdateTelemetryEvent;
  trigger: UpdateTelemetryTrigger;
  runtime: UpdateTelemetryRuntime;
  bundleKind: UpdateTelemetryBundleKind;
  os: UpdateTelemetryOs;
  arch: UpdateTelemetryArch;
  fromVersion: string;
  toVersion: string;
  lang: AppLanguage;
  vw: number;
  errorCode?: UpdateTelemetryErrorCode;
}

export interface PendingUpdateTransition {
  fromVersion: string;
  toVersion: string;
  trigger: UpdateTelemetryTrigger;
  runtime: UpdateTelemetryRuntime;
  bundleKind: UpdateTelemetryBundleKind;
  os: UpdateTelemetryOs;
  arch: UpdateTelemetryArch;
  startedAt: number;
}

export interface UpdateTelemetryEnvironmentOptions {
  storage?: PreferenceStorageLike | null;
  fetchFn?: typeof fetch | null;
  endpoint?: string;
  allowLoopback?: boolean;
  windowLike?: {
    innerWidth?: number;
    location?: { origin?: string; hostname?: string; protocol?: string };
  } | null;
  navigatorLike?: {
    userAgent?: string;
    platform?: string;
    webdriver?: boolean;
    userAgentData?: { architecture?: string };
  } | null;
}

export interface SendUpdateTelemetryInput {
  event: UpdateTelemetryEvent;
  trigger: UpdateTelemetryTrigger;
  runtime: UpdateTelemetryRuntime;
  bundleKind?: string | null;
  os?: string | null;
  arch?: string | null;
  fromVersion?: string | null;
  toVersion?: string | null;
  lang?: AppLanguage;
  vw?: number;
  errorCode?: string | null;
  /** Optional per-session deduplication key (prevents duplicate beacons for the same transition). */
  dedupeKey?: string;
}

export interface BootUpdateCompletionResult {
  reported: boolean;
  fromVersion?: string;
  toVersion?: string;
  trigger?: UpdateTelemetryTrigger;
}

export const DESK2D_TRACK_ENDPOINT = 'https://desk2d.com/api/track';
export const UPDATE_TELEMETRY_PENDING_STORAGE_KEY = 'desk2d_update_telemetry_pending_v1';
export const UPDATE_TELEMETRY_LAST_VERSION_STORAGE_KEY = 'desk2d_update_telemetry_last_version_v1';

const PENDING_TRANSITION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const TELEMETRY_FETCH_TIMEOUT_MS = 4_000;

const STRICT_SEMVER_CORE_RE =
  /^[vV]?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const ALLOWED_ERROR_CODES: ReadonlySet<UpdateTelemetryErrorCode> = new Set([
  'offline',
  'busy',
  'unsaved-work',
  'other-instances',
  'other-sessions',
  'instance-probe-failed',
  'sw-not-ready',
  'download-failed',
  'install-failed',
  'check-failed',
  'generic',
]);

const sentDedupeKeys = new Set<string>();

function getDefaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return null;
}

function removeOrClearStorageKey(store: PreferenceStorageLike, key: string): void {
  try {
    if (typeof store.removeItem === 'function') {
      store.removeItem(key);
    } else {
      store.setItem(key, '');
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Sanitize a SemVer 2.0.0 version string (strips leading `v` and build metadata `+...`).
 * Returns `''` for anything that is not valid strict SemVer or exceeds 48 chars.
 */
export function sanitizeTelemetrySemver(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return '';
  const match = STRICT_SEMVER_CORE_RE.exec(trimmed);
  if (!match) return '';
  const core = match[1];
  return core.length <= 48 ? core : '';
}

function compareTelemetrySemver(aRaw: string, bRaw: string): -1 | 0 | 1 | null {
  const aClean = sanitizeTelemetrySemver(aRaw);
  const bClean = sanitizeTelemetrySemver(bRaw);
  if (!aClean || !bClean) return null;

  const parse = (s: string) => {
    const dash = s.indexOf('-');
    const [maj, min, pat] = (dash < 0 ? s : s.slice(0, dash)).split('.').map((n) => BigInt(n));
    const pre =
      dash < 0
        ? []
        : s
            .slice(dash + 1)
            .split('.')
            .map((part) => (/^(0|[1-9]\d*)$/.test(part) ? BigInt(part) : part));
    return { maj, min, pat, pre };
  };

  const a = parse(aClean);
  const b = parse(bClean);
  if (a.maj !== b.maj) return a.maj < b.maj ? -1 : 1;
  if (a.min !== b.min) return a.min < b.min ? -1 : 1;
  if (a.pat !== b.pat) return a.pat < b.pat ? -1 : 1;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;

  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    const ai = a.pre[i];
    const bi = b.pre[i];
    if (ai === bi) continue;
    const aNum = typeof ai === 'bigint';
    const bNum = typeof bi === 'bigint';
    if (aNum && bNum) return (ai as bigint) < (bi as bigint) ? -1 : 1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return String(ai) < String(bi) ? -1 : 1;
  }
  return 0;
}

export function normalizeTelemetryOs(raw: unknown): UpdateTelemetryOs {
  const s = String(raw ?? '').trim().toLowerCase();
  // Check macOS/Darwin BEFORE Windows because "darwin" contains the substring "win".
  if (s.includes('mac') || s.includes('darwin')) return 'macos';
  if (s.includes('win')) return 'windows';
  if (s.includes('linux')) return 'linux';
  return 'unknown';
}

export function normalizeTelemetryArch(raw: unknown): UpdateTelemetryArch {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (
    s === 'x64' ||
    s === 'x86_64' ||
    s === 'amd64' ||
    s === 'win64' ||
    s === 'wow64' ||
    /\b(x86_64|amd64|x64|win64|wow64)\b/.test(s)
  ) {
    return 'x64';
  }
  if (s === 'arm64' || s === 'aarch64' || /\b(arm64|aarch64)\b/.test(s)) {
    return 'arm64';
  }
  return 'unknown';
}

export function detectTelemetryArch(
  nav?: { userAgent?: string; platform?: string; userAgentData?: { architecture?: string } } | null,
): UpdateTelemetryArch {
  const source =
    nav !== undefined
      ? nav
      : typeof navigator !== 'undefined'
        ? (navigator as Navigator & { userAgentData?: { architecture?: string } })
        : null;
  if (!source) return 'unknown';
  const uaArch = source.userAgentData?.architecture?.toLowerCase() ?? '';
  if (uaArch === 'arm' || uaArch === 'arm64') return 'arm64';
  const combined = `${source.platform ?? ''} ${source.userAgent ?? ''}`;
  const fromCombined = normalizeTelemetryArch(combined);
  if (fromCombined !== 'unknown') return fromCombined;
  if (uaArch === 'x86') return 'x64';
  return 'unknown';
}

export function normalizeTelemetryBundleKind(
  raw: unknown,
  runtime: UpdateTelemetryRuntime = 'unknown',
): UpdateTelemetryBundleKind {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'nsis') return 'nsis';
  if (s === 'msi') return 'msi';
  if (s === 'dmg' || s === 'macos' || s === 'app') return 'dmg';
  if (s === 'appimage') return 'appimage';
  if (s === 'deb' || s === 'rpm') return 'deb';
  if (s === 'msix') return 'msix';
  if (s === 'portable') return 'portable';
  if (s === 'pwa' || s === 'web') return 'pwa';
  if (runtime === 'web') return 'pwa';
  if (runtime === 'desktop-loopback') return 'portable';
  return 'unknown';
}

export function normalizeTelemetryErrorCode(raw: unknown): UpdateTelemetryErrorCode {
  const s = String(raw ?? '').trim().toLowerCase() as UpdateTelemetryErrorCode;
  return ALLOWED_ERROR_CODES.has(s) ? s : 'generic';
}

export function normalizeTelemetryRuntime(raw: unknown): UpdateTelemetryRuntime {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'tauri' || s === 'web' || s === 'desktop-loopback') return s;
  return 'unknown';
}

export function resolveUpdateTelemetryEndpoint(
  runtime: UpdateTelemetryRuntime,
  win?: { location?: { origin?: string; hostname?: string } } | null,
  overrideEndpoint?: string,
): string {
  if (overrideEndpoint) return overrideEndpoint;
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null;
  if (runtime === 'web' && targetWin?.location?.origin) {
    const host = (targetWin.location.hostname ?? '').toLowerCase();
    if (host === 'desk2d.com' || host === 'www.desk2d.com') {
      return `${targetWin.location.origin}/api/track`;
    }
  }
  return DESK2D_TRACK_ENDPOINT;
}

export function shouldSkipTelemetryEnvironment(
  runtime: UpdateTelemetryRuntime,
  opts?: {
    allowLoopback?: boolean;
    hasCustomFetch?: boolean;
    windowLike?: UpdateTelemetryEnvironmentOptions['windowLike'];
    navigatorLike?: UpdateTelemetryEnvironmentOptions['navigatorLike'];
  },
): boolean {
  if (opts?.allowLoopback === true) return false;
  if (runtime === 'desktop-loopback' || runtime === 'unknown') return true;

  const nav =
    opts?.navigatorLike !== undefined
      ? opts.navigatorLike
      : typeof navigator !== 'undefined'
        ? navigator
        : null;
  if (nav?.webdriver === true) return true;

  const win =
    opts?.windowLike !== undefined
      ? opts.windowLike
      : typeof window !== 'undefined'
        ? window
        : null;

  if (!win) {
    // Non-browser (Node / Vitest) environment: never make accidental real HTTP calls unless fetch is mocked
    return !opts?.hasCustomFetch;
  }

  const proto = (win.location?.protocol ?? '').toLowerCase();
  if (proto === 'file:') return true;

  const host = (win.location?.hostname ?? '').toLowerCase();
  // Note: Tauri desktop runs on `tauri.localhost`, which is NOT a local dev loopback host.
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
    return true;
  }

  return false;
}

export function buildUpdateTelemetryPayload(
  input: SendUpdateTelemetryInput,
  opts?: UpdateTelemetryEnvironmentOptions,
): UpdateTelemetryPayload {
  const runtime = normalizeTelemetryRuntime(input.runtime);
  const win =
    opts?.windowLike !== undefined
      ? opts.windowLike
      : typeof window !== 'undefined'
        ? window
        : null;
  const nav =
    opts?.navigatorLike !== undefined
      ? opts.navigatorLike
      : typeof navigator !== 'undefined'
        ? (navigator as Navigator & { userAgentData?: { architecture?: string } })
        : null;

  const rawVw = input.vw ?? win?.innerWidth ?? 0;
  const vw = typeof rawVw === 'number' && Number.isFinite(rawVw) && rawVw > 0 ? Math.round(rawVw) : 0;

  const os = input.os ? normalizeTelemetryOs(input.os) : normalizeTelemetryOs(`${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`);
  const arch =
    input.arch && normalizeTelemetryArch(input.arch) !== 'unknown'
      ? normalizeTelemetryArch(input.arch)
      : detectTelemetryArch(nav);
  const bundleKind = normalizeTelemetryBundleKind(input.bundleKind, runtime);
  const lang = input.lang ?? readAppLanguage(opts?.storage);

  const payload: UpdateTelemetryPayload = {
    event: input.event,
    trigger: input.trigger === 'auto' ? 'auto' : 'manual',
    runtime,
    bundleKind,
    os,
    arch,
    fromVersion: sanitizeTelemetrySemver(input.fromVersion),
    toVersion: sanitizeTelemetrySemver(input.toVersion),
    lang: lang === 'da' ? 'da' : 'en',
    vw,
  };

  if (input.event === 'app_update_failed') {
    payload.errorCode = normalizeTelemetryErrorCode(input.errorCode);
  }

  return payload;
}

/**
 * Emit a single consent-gated update telemetry event (fire-and-forget).
 * Resolves to `true` if sent and acknowledged (2xx), `false` if skipped, denied by consent, or failed.
 */
export async function sendUpdateTelemetryEvent(
  input: SendUpdateTelemetryInput,
  opts?: UpdateTelemetryEnvironmentOptions,
): Promise<boolean> {
  // 1) Hard opt-in consent gate — zero network calls when OFF!
  if (!readUpdateTelemetryConsent(opts?.storage)) {
    return false;
  }

  const runtime = normalizeTelemetryRuntime(input.runtime);
  const hasCustomFetch = typeof opts?.fetchFn === 'function';

  // 2) Skip loopback / dev / automated test environments unless explicitly opted in for testing
  if (
    shouldSkipTelemetryEnvironment(runtime, {
      allowLoopback: opts?.allowLoopback,
      hasCustomFetch,
      windowLike: opts?.windowLike,
      navigatorLike: opts?.navigatorLike,
    })
  ) {
    return false;
  }

  const doFetch = opts?.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return false;

  const payload = buildUpdateTelemetryPayload(input, opts);

  if (input.dedupeKey) {
    if (sentDedupeKeys.has(input.dedupeKey)) {
      return false;
    }
    sentDedupeKeys.add(input.dedupeKey);
  }

  const endpoint = resolveUpdateTelemetryEndpoint(runtime, opts?.windowLike, opts?.endpoint);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TELEMETRY_FETCH_TIMEOUT_MS) : null;

  try {
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function readPendingUpdateTransition(
  storage?: PreferenceStorageLike | null,
): PendingUpdateTransition | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(UPDATE_TELEMETRY_PENDING_STORAGE_KEY);
    if (!raw || !raw.trim()) return null;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const fromVersion = sanitizeTelemetrySemver(obj.fromVersion);
    if (!fromVersion) return null;
    const runtime = normalizeTelemetryRuntime(obj.runtime);
    return {
      fromVersion,
      toVersion: sanitizeTelemetrySemver(obj.toVersion),
      trigger: obj.trigger === 'auto' ? 'auto' : 'manual',
      runtime,
      bundleKind: normalizeTelemetryBundleKind(obj.bundleKind, runtime),
      os: normalizeTelemetryOs(obj.os),
      arch: normalizeTelemetryArch(obj.arch),
      startedAt: typeof obj.startedAt === 'number' && Number.isFinite(obj.startedAt) ? obj.startedAt : 0,
    };
  } catch {
    return null;
  }
}

export function clearPendingUpdateTransition(storage?: PreferenceStorageLike | null): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;
  removeOrClearStorageKey(store, UPDATE_TELEMETRY_PENDING_STORAGE_KEY);
}

/**
 * Record an in-flight update transition so the first boot of the new version can reliably report
 * `app_update_completed` (with accurate `trigger` and `fromVersion -> toVersion`).
 * No-op while consent is OFF.
 */
export function recordPendingUpdateTransition(
  input: {
    fromVersion: string;
    toVersion?: string | null;
    trigger: UpdateTelemetryTrigger;
    runtime: UpdateTelemetryRuntime;
    bundleKind?: string | null;
    os?: string | null;
    arch?: string | null;
    nowMs?: number;
  },
  storage?: PreferenceStorageLike | null,
): PendingUpdateTransition | null {
  if (!readUpdateTelemetryConsent(storage)) return null;
  const fromVersion = sanitizeTelemetrySemver(input.fromVersion);
  if (!fromVersion) return null;
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return null;

  const runtime = normalizeTelemetryRuntime(input.runtime);
  const record: PendingUpdateTransition = {
    fromVersion,
    toVersion: sanitizeTelemetrySemver(input.toVersion),
    trigger: input.trigger === 'auto' ? 'auto' : 'manual',
    runtime,
    bundleKind: normalizeTelemetryBundleKind(input.bundleKind, runtime),
    os: normalizeTelemetryOs(input.os),
    arch: normalizeTelemetryArch(input.arch),
    startedAt: typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now(),
  };

  try {
    store.setItem(UPDATE_TELEMETRY_PENDING_STORAGE_KEY, JSON.stringify(record));
    return record;
  } catch {
    return null;
  }
}

export function readTelemetryLastSeenVersion(storage?: PreferenceStorageLike | null): string {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return '';
  try {
    return sanitizeTelemetrySemver(store.getItem(UPDATE_TELEMETRY_LAST_VERSION_STORAGE_KEY));
  } catch {
    return '';
  }
}

function writeTelemetryLastSeenVersion(version: string, storage?: PreferenceStorageLike | null): void {
  const clean = sanitizeTelemetrySemver(version);
  if (!clean) return;
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;
  try {
    store.setItem(UPDATE_TELEMETRY_LAST_VERSION_STORAGE_KEY, clean);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Synchronize local telemetry helper keys whenever the user toggles consent:
 * - Turning ON seeds `lastSeenVersion` with the current version so future upgrades are detected cleanly.
 * - Turning OFF immediately wipes pending transition and last-seen version keys.
 */
export function syncUpdateTelemetryConsentState(
  enabled: boolean,
  currentVersion: string,
  storage?: PreferenceStorageLike | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;
  if (enabled) {
    if (!readTelemetryLastSeenVersion(store)) {
      writeTelemetryLastSeenVersion(currentVersion, store);
    }
  } else {
    removeOrClearStorageKey(store, UPDATE_TELEMETRY_PENDING_STORAGE_KEY);
    removeOrClearStorageKey(store, UPDATE_TELEMETRY_LAST_VERSION_STORAGE_KEY);
  }
}

/**
 * Check on startup whether Desk2D just booted into a newer version after an update and,
 * if the user opted in, emit a single `app_update_completed` event.
 *
 * Guarantees:
 * - Zero storage writes and zero network calls when consent is OFF.
 * - Clears pending state & updates last-seen version synchronously before sending so a transition
 *   is never double-reported.
 */
export async function reportBootUpdateCompletionIfNeeded(
  ctx: {
    currentVersion: string;
    runtime: UpdateTelemetryRuntime;
    bundleKind?: string | null;
    os?: string | null;
    arch?: string | null;
    fallbackTrigger?: UpdateTelemetryTrigger;
    nowMs?: number;
  },
  opts?: UpdateTelemetryEnvironmentOptions,
): Promise<BootUpdateCompletionResult> {
  if (!readUpdateTelemetryConsent(opts?.storage)) {
    return { reported: false };
  }

  const currentVersion = sanitizeTelemetrySemver(ctx.currentVersion);
  if (!currentVersion) {
    return { reported: false };
  }

  const nowMs = typeof ctx.nowMs === 'number' && Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now();
  const pending = readPendingUpdateTransition(opts?.storage);

  if (pending) {
    if (compareTelemetrySemver(currentVersion, pending.fromVersion) === 1) {
      clearPendingUpdateTransition(opts?.storage);
      writeTelemetryLastSeenVersion(currentVersion, opts?.storage);

      const resolvedRuntime = ctx.runtime !== 'unknown' ? ctx.runtime : pending.runtime;
      const resolvedBundle =
        ctx.bundleKind && normalizeTelemetryBundleKind(ctx.bundleKind, resolvedRuntime) !== 'unknown'
          ? ctx.bundleKind
          : pending.bundleKind;
      const resolvedOs =
        ctx.os && normalizeTelemetryOs(ctx.os) !== 'unknown' ? ctx.os : pending.os;
      const resolvedArch =
        ctx.arch && normalizeTelemetryArch(ctx.arch) !== 'unknown' ? ctx.arch : pending.arch;

      const sent = await sendUpdateTelemetryEvent(
        {
          event: 'app_update_completed',
          trigger: pending.trigger,
          runtime: resolvedRuntime,
          bundleKind: resolvedBundle,
          os: resolvedOs,
          arch: resolvedArch,
          fromVersion: pending.fromVersion,
          toVersion: currentVersion,
          dedupeKey: `completed:${pending.fromVersion}->${currentVersion}`,
        },
        opts,
      );
      return {
        reported: sent,
        fromVersion: pending.fromVersion,
        toVersion: currentVersion,
        trigger: pending.trigger,
      };
    }

    // Current version did not advance yet: clear stale pending entries after 24 hours
    if (pending.startedAt > 0 && nowMs - pending.startedAt > PENDING_TRANSITION_TTL_MS) {
      clearPendingUpdateTransition(opts?.storage);
    }
    if (!readTelemetryLastSeenVersion(opts?.storage)) {
      writeTelemetryLastSeenVersion(currentVersion, opts?.storage);
    }
    return { reported: false };
  }

  const lastSeen = readTelemetryLastSeenVersion(opts?.storage);
  if (lastSeen && compareTelemetrySemver(currentVersion, lastSeen) === 1) {
    writeTelemetryLastSeenVersion(currentVersion, opts?.storage);
    const trigger: UpdateTelemetryTrigger = ctx.fallbackTrigger === 'auto' ? 'auto' : 'manual';
    const sent = await sendUpdateTelemetryEvent(
      {
        event: 'app_update_completed',
        trigger,
        runtime: ctx.runtime,
        bundleKind: ctx.bundleKind,
        os: ctx.os,
        arch: ctx.arch,
        fromVersion: lastSeen,
        toVersion: currentVersion,
        dedupeKey: `completed:${lastSeen}->${currentVersion}`,
      },
      opts,
    );
    return {
      reported: sent,
      fromVersion: lastSeen,
      toVersion: currentVersion,
      trigger,
    };
  }

  if (lastSeen !== currentVersion) {
    writeTelemetryLastSeenVersion(currentVersion, opts?.storage);
  }
  return { reported: false };
}

/** Test-only reset helper for deduplication cache. */
export function _resetUpdateTelemetryForTest(): void {
  sentDedupeKeys.clear();
}
