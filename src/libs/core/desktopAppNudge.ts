/**
 * Discreet, non-blocking Desktop App Nudge controller for the online web edition (/app/).
 *
 * Design & Privacy Guarantees:
 * - Zero cookies, zero user IDs, zero network calls.
 * - Stores only a single numeric cooldown timestamp in localStorage (`desk2d_desktop_nudge_cooldown_until_v1`).
 * - Strictly web-only (`runtime === 'web'`) on desktop OSes (Windows, macOS, Linux).
 *   Never shown in Tauri desktop, desktop loopback launcher, mobile/tablet, or automated test browsers.
 * - Never shown on startup: triggers only after calm active usage (12 min) or a real save/export,
 *   whichever comes first, and respects a 72-hour cooldown after dismissal (no permanent opt-out).
 */
import type { PreferenceStorageLike } from './appPreferences';
import { detectRuntimeMode } from './diagnostics';
import type { AppLanguage } from './i18n';

export type DesktopNudgePlatform = 'windows' | 'macos' | 'linux' | 'unsupported';
export type DesktopNudgeTrigger = 'active-usage' | 'save-export';

export const DESKTOP_NUDGE_STORAGE_KEY = 'desk2d_desktop_nudge_cooldown_until_v1';
export const DESKTOP_NUDGE_ACTIVE_MS = 12 * 60 * 1000; // 12 minutes of active visible use
export const DESKTOP_NUDGE_COOLDOWN_MS = 72 * 60 * 60 * 1000; // 72 hours (3 days)

export const DESKTOP_NUDGE_URLS = {
  windows: 'https://desk2d.com/dl/win-setup',
  macos: 'https://desk2d.com/dl/macos-dmg',
  linux: 'https://desk2d.com/dl/linux-appimage',
  fallbackEn: 'https://desk2d.com/#download',
  fallbackDa: 'https://desk2d.com/da/#download',
} as const;

export interface DesktopNudgeEnvironment {
  runtime?: 'web' | 'tauri' | 'desktop-loopback' | 'unknown';
  pathname?: string;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  webdriver?: boolean;
  testHooksEnabled?: boolean;
  hasTestBridge?: boolean;
  storage?: PreferenceStorageLike | null;
  now?: () => number;
}

const MOBILE_OR_TABLET_UA =
  /android|iphone|ipad|ipod|windows phone|iemobile|mobile|tablet|blackberry|bb10|silk|kindle|playbook|opera mini|opera mobi|cros/i;

/**
 * Detect whether the browser runs on a supported desktop OS (Windows, macOS, Linux).
 * Explicitly rejects mobile/tablet devices (including iPadOS reporting MacIntel with touch points).
 */
export function detectDesktopNudgePlatform(env?: Pick<DesktopNudgeEnvironment, 'userAgent' | 'platform' | 'maxTouchPoints'>): DesktopNudgePlatform {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = (env?.userAgent ?? nav?.userAgent ?? '').trim();
  const plat = (env?.platform ?? nav?.platform ?? '').trim();
  const touchPoints = env?.maxTouchPoints ?? (typeof nav?.maxTouchPoints === 'number' ? nav.maxTouchPoints : 0);

  if (!ua && !plat) return 'unsupported';
  if (MOBILE_OR_TABLET_UA.test(ua) || MOBILE_OR_TABLET_UA.test(plat)) return 'unsupported';

  // iPadOS 13+ desktop-mode Safari reports MacIntel + maxTouchPoints > 1
  if (/mac/i.test(plat) && touchPoints > 1) return 'unsupported';
  if (/macintosh/i.test(ua) && touchPoints > 1) return 'unsupported';

  if (/win/i.test(plat) || /windows/i.test(ua)) return 'windows';
  if (/mac/i.test(plat) || /macintosh|mac os x/i.test(ua)) return 'macos';
  if (/linux|x11/i.test(plat) || /linux/i.test(ua)) return 'linux';
  return 'unsupported';
}

export function resolveDesktopNudgeUrl(platform: DesktopNudgePlatform, lang: AppLanguage = 'en'): string {
  if (platform === 'windows') return DESKTOP_NUDGE_URLS.windows;
  if (platform === 'macos') return DESKTOP_NUDGE_URLS.macos;
  if (platform === 'linux') return DESKTOP_NUDGE_URLS.linux;
  return lang === 'da' ? DESKTOP_NUDGE_URLS.fallbackDa : DESKTOP_NUDGE_URLS.fallbackEn;
}

export function resolveDesktopNudgeAllPlatformsUrl(lang: AppLanguage = 'en'): string {
  return lang === 'da' ? DESKTOP_NUDGE_URLS.fallbackDa : DESKTOP_NUDGE_URLS.fallbackEn;
}

function getStorage(override?: PreferenceStorageLike | null): PreferenceStorageLike | null {
  if (override !== undefined) return override;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readDesktopNudgeCooldownUntil(storage?: PreferenceStorageLike | null): number {
  const store = getStorage(storage);
  if (!store) return 0;
  try {
    const raw = store.getItem(DESKTOP_NUDGE_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writeDesktopNudgeCooldown(
  nowMs = Date.now(),
  cooldownMs = DESKTOP_NUDGE_COOLDOWN_MS,
  storage?: PreferenceStorageLike | null,
): number {
  const until = Math.max(0, Math.floor(nowMs + cooldownMs));
  const store = getStorage(storage);
  if (store) {
    try {
      store.setItem(DESKTOP_NUDGE_STORAGE_KEY, String(until));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return until;
}

export function isDesktopNudgeInCooldown(nowMs = Date.now(), storage?: PreferenceStorageLike | null): boolean {
  const until = readDesktopNudgeCooldownUntil(storage);
  return until > nowMs;
}

/**
 * Determine if the current runtime + device is eligible to ever show the web desktop-app nudge.
 * Allows `runtime === 'web'` (e.g. desk2d.com/app/) and local website previews served under `/app/`
 * (while keeping the Portable ZIP desktop launcher at `http://127.0.0.1:<port>/` strictly excluded).
 */
export function isDesktopNudgeEnvironmentEligible(env?: DesktopNudgeEnvironment): boolean {
  const runtime = env?.runtime ?? detectRuntimeMode();
  const pathname = env?.pathname ?? (typeof window !== 'undefined' ? window.location?.pathname || '' : '');
  const isLocalWebEditionPreview =
    runtime === 'desktop-loopback' && (pathname === '/app' || pathname.startsWith('/app/'));
  if (runtime !== 'web' && !isLocalWebEditionPreview) return false;

  if (env?.testHooksEnabled) return false;

  // Guard the `__DESK2D_TEST__` probe behind compile-time `__FREE2DCAD_TEST_HOOKS__`
  // so Rollup completely tree-shakes the test-hook identifier out of clean v1 builds.
  const hasTestBridge =
    env?.hasTestBridge ??
    (typeof __FREE2DCAD_TEST_HOOKS__ !== 'undefined' &&
      __FREE2DCAD_TEST_HOOKS__ &&
      typeof window !== 'undefined' &&
      Boolean((window as unknown as { __DESK2D_TEST__?: unknown }).__DESK2D_TEST__));
  if (hasTestBridge) return false;

  const webdriver =
    env?.webdriver ?? (typeof navigator !== 'undefined' && Boolean((navigator as Navigator & { webdriver?: boolean }).webdriver));
  if (webdriver) return false;

  return detectDesktopNudgePlatform(env) !== 'unsupported';
}

export interface DesktopNudgeControllerOptions extends DesktopNudgeEnvironment {
  activeThresholdMs?: number;
  cooldownMs?: number;
}

export interface DesktopNudgeState {
  eligible: boolean;
  platform: DesktopNudgePlatform;
  visible: boolean;
  trigger: DesktopNudgeTrigger | null;
  dismissedThisSession: boolean;
  activeElapsedMs: number;
}

/**
 * Pure, framework-agnostic state controller for the Desktop App Nudge.
 * Tracks active visible time, save/export triggers, session dismissal, and 72h localStorage cooldown.
 */
export class DesktopNudgeController {
  private readonly eligible: boolean;
  private readonly platform: DesktopNudgePlatform;
  private readonly storage: PreferenceStorageLike | null | undefined;
  private readonly now: () => number;
  private readonly activeThresholdMs: number;
  private readonly cooldownMs: number;

  private visible = false;
  private trigger: DesktopNudgeTrigger | null = null;
  private dismissedThisSession = false;
  private activeElapsedMs = 0;

  constructor(options?: DesktopNudgeControllerOptions) {
    this.storage = options?.storage;
    this.now = options?.now ?? (() => Date.now());
    this.activeThresholdMs = options?.activeThresholdMs ?? DESKTOP_NUDGE_ACTIVE_MS;
    this.cooldownMs = options?.cooldownMs ?? DESKTOP_NUDGE_COOLDOWN_MS;
    this.platform = detectDesktopNudgePlatform(options);
    this.eligible = isDesktopNudgeEnvironmentEligible(options);
  }

  getState(): DesktopNudgeState {
    return {
      eligible: this.eligible,
      platform: this.platform,
      visible: this.visible,
      trigger: this.trigger,
      dismissedThisSession: this.dismissedThisSession,
      activeElapsedMs: this.activeElapsedMs,
    };
  }

  canTriggerNow(): boolean {
    if (!this.eligible || this.visible || this.dismissedThisSession) return false;
    return !isDesktopNudgeInCooldown(this.now(), this.storage);
  }

  /** Advance active visible usage timer by `deltaMs`. Returns true if the nudge became visible. */
  recordActiveTime(deltaMs: number): boolean {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return false;
    if (!this.canTriggerNow()) return false;
    this.activeElapsedMs += deltaMs;
    if (this.activeElapsedMs >= this.activeThresholdMs) {
      this.visible = true;
      this.trigger = 'active-usage';
      return true;
    }
    return false;
  }

  /** Notify that the user just completed a drawing save or export. Returns true if the nudge became visible. */
  recordSaveOrExport(): boolean {
    if (!this.canTriggerNow()) return false;
    this.visible = true;
    this.trigger = 'save-export';
    return true;
  }

  /** Dismiss the toast for the rest of this session and persist the calm cooldown. */
  dismiss(): number {
    this.visible = false;
    this.trigger = null;
    this.dismissedThisSession = true;
    return writeDesktopNudgeCooldown(this.now(), this.cooldownMs, this.storage);
  }
}
