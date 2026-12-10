import { describe, expect, it } from 'vitest';
import type { PreferenceStorageLike } from './appPreferences';
import {
  DESKTOP_NUDGE_ACTIVE_MS,
  DESKTOP_NUDGE_COOLDOWN_MS,
  DESKTOP_NUDGE_STORAGE_KEY,
  DESKTOP_NUDGE_URLS,
  DesktopNudgeController,
  detectDesktopNudgePlatform,
  isDesktopNudgeEnvironmentEligible,
  isDesktopNudgeInCooldown,
  readDesktopNudgeCooldownUntil,
  resolveDesktopNudgeAllPlatformsUrl,
  resolveDesktopNudgeUrl,
  writeDesktopNudgeCooldown,
} from './desktopAppNudge';
import { UI_TRANSLATIONS } from './i18n';

function createMemoryStorage(): PreferenceStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('desktopAppNudge', () => {
  it('detects supported desktop OSes and rejects mobile/tablet devices', () => {
    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
        platform: 'Win32',
        maxTouchPoints: 0,
      }),
    ).toBe('windows');

    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      }),
    ).toBe('macos');

    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0',
        platform: 'Linux x86_64',
        maxTouchPoints: 0,
      }),
    ).toBe('linux');

    // Mobile & tablet UAs must be rejected
    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
        platform: 'iPhone',
        maxTouchPoints: 5,
      }),
    ).toBe('unsupported');

    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
      }),
    ).toBe('unsupported');

    // iPadOS desktop-mode Safari reports MacIntel + touch points > 1
    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe('unsupported');

    // ChromeOS & empty UA rejected
    expect(
      detectDesktopNudgePlatform({
        userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/131.0.0.0',
        platform: 'Linux x86_64',
      }),
    ).toBe('unsupported');
    expect(detectDesktopNudgePlatform({ userAgent: '', platform: '' })).toBe('unsupported');
  });

  it('maps each desktop platform to the right download URL and localized fallback', () => {
    expect(resolveDesktopNudgeUrl('windows', 'en')).toBe(DESKTOP_NUDGE_URLS.windows);
    expect(resolveDesktopNudgeUrl('macos', 'da')).toBe(DESKTOP_NUDGE_URLS.macos);
    expect(resolveDesktopNudgeUrl('linux', 'en')).toBe(DESKTOP_NUDGE_URLS.linux);
    expect(resolveDesktopNudgeUrl('unsupported', 'en')).toBe(DESKTOP_NUDGE_URLS.fallbackEn);
    expect(resolveDesktopNudgeUrl('unsupported', 'da')).toBe(DESKTOP_NUDGE_URLS.fallbackDa);
    expect(resolveDesktopNudgeAllPlatformsUrl('en')).toBe(DESKTOP_NUDGE_URLS.fallbackEn);
    expect(resolveDesktopNudgeAllPlatformsUrl('da')).toBe(DESKTOP_NUDGE_URLS.fallbackDa);
  });

  it('never enables the nudge in Tauri, desktop-loopback, mobile, or automated test browsers', () => {
    const baseDesktop = {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
      platform: 'Win32',
      maxTouchPoints: 0,
      webdriver: false,
      testHooksEnabled: false,
      hasTestBridge: false,
    };

    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'web' })).toBe(true);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'tauri' })).toBe(false);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'desktop-loopback', pathname: '/' })).toBe(false);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'desktop-loopback', pathname: '/app/' })).toBe(true);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'unknown' })).toBe(false);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'web', webdriver: true })).toBe(false);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'web', testHooksEnabled: true })).toBe(false);
    expect(isDesktopNudgeEnvironmentEligible({ ...baseDesktop, runtime: 'web', hasTestBridge: true })).toBe(false);
    expect(
      isDesktopNudgeEnvironmentEligible({
        ...baseDesktop,
        runtime: 'web',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile',
        platform: 'Linux armv8l',
      }),
    ).toBe(false);
  });

  it('never shows on startup and triggers calmly after 12 minutes of active usage', () => {
    const storage = createMemoryStorage();
    let now = 1_700_000_000_000;
    const ctrl = new DesktopNudgeController({
      runtime: 'web',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
      platform: 'Win32',
      webdriver: false,
      testHooksEnabled: false,
      hasTestBridge: false,
      storage,
      now: () => now,
    });

    expect(ctrl.getState().visible).toBe(false);
    expect(ctrl.recordActiveTime(0)).toBe(false);
    expect(ctrl.recordActiveTime(-1000)).toBe(false);
    expect(ctrl.recordActiveTime(DESKTOP_NUDGE_ACTIVE_MS - 1)).toBe(false);
    expect(ctrl.getState().visible).toBe(false);

    expect(ctrl.recordActiveTime(1)).toBe(true);
    expect(ctrl.getState().visible).toBe(true);
    expect(ctrl.getState().trigger).toBe('active-usage');
  });

  it('triggers on first save/export, stays hidden after dismiss for session + 72h cooldown, and re-arms after cooldown', () => {
    const storage = createMemoryStorage();
    let now = 1_700_000_000_000;
    const makeCtrl = () =>
      new DesktopNudgeController({
        runtime: 'web',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0',
        platform: 'MacIntel',
        maxTouchPoints: 0,
        webdriver: false,
        testHooksEnabled: false,
        hasTestBridge: false,
        storage,
        now: () => now,
      });

    const session1 = makeCtrl();
    expect(session1.getState().visible).toBe(false);
    expect(session1.recordSaveOrExport()).toBe(true);
    expect(session1.getState().visible).toBe(true);
    expect(session1.getState().trigger).toBe('save-export');

    // Dismissing hides for rest of session and persists 72h cooldown
    const until = session1.dismiss();
    expect(until).toBe(now + DESKTOP_NUDGE_COOLDOWN_MS);
    expect(readDesktopNudgeCooldownUntil(storage)).toBe(until);
    expect(isDesktopNudgeInCooldown(now, storage)).toBe(true);
    expect(session1.getState().visible).toBe(false);
    expect(session1.getState().dismissedThisSession).toBe(true);
    expect(session1.recordSaveOrExport()).toBe(false);
    expect(session1.recordActiveTime(DESKTOP_NUDGE_ACTIVE_MS * 2)).toBe(false);

    // New session 24h later: still inside 72h cooldown -> must not trigger
    now += 24 * 60 * 60 * 1000;
    const session2 = makeCtrl();
    expect(session2.recordSaveOrExport()).toBe(false);
    expect(session2.recordActiveTime(DESKTOP_NUDGE_ACTIVE_MS * 2)).toBe(false);
    expect(session2.getState().visible).toBe(false);

    // New session 72h+ after dismissal: cooldown expired -> triggers again cleanly (no permanent opt-out)
    now = until + 1000;
    expect(isDesktopNudgeInCooldown(now, storage)).toBe(false);
    const session3 = makeCtrl();
    expect(session3.recordSaveOrExport()).toBe(true);
    expect(session3.getState().visible).toBe(true);
  });

  it('never triggers in Tauri or mobile controllers even on save/export or long active time', () => {
    const storage = createMemoryStorage();
    const tauriCtrl = new DesktopNudgeController({
      runtime: 'tauri',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      platform: 'Win32',
      webdriver: false,
      testHooksEnabled: false,
      hasTestBridge: false,
      storage,
    });
    expect(tauriCtrl.getState().eligible).toBe(false);
    expect(tauriCtrl.recordSaveOrExport()).toBe(false);
    expect(tauriCtrl.recordActiveTime(DESKTOP_NUDGE_ACTIVE_MS * 3)).toBe(false);

    const mobileCtrl = new DesktopNudgeController({
      runtime: 'web',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
      platform: 'iPhone',
      maxTouchPoints: 5,
      webdriver: false,
      testHooksEnabled: false,
      hasTestBridge: false,
      storage,
    });
    expect(mobileCtrl.getState().eligible).toBe(false);
    expect(mobileCtrl.recordSaveOrExport()).toBe(false);
  });

  it('handles throwing localStorage gracefully without breaking dismissal', () => {
    const brokenStorage: PreferenceStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    const ctrl = new DesktopNudgeController({
      runtime: 'web',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0',
      platform: 'Linux x86_64',
      webdriver: false,
      testHooksEnabled: false,
      hasTestBridge: false,
      storage: brokenStorage,
    });
    expect(ctrl.recordSaveOrExport()).toBe(true);
    expect(() => ctrl.dismiss()).not.toThrow();
    expect(ctrl.getState().visible).toBe(false);
    expect(ctrl.recordSaveOrExport()).toBe(false);
    expect(() => writeDesktopNudgeCooldown(Date.now(), DESKTOP_NUDGE_COOLDOWN_MS, brokenStorage)).not.toThrow();
    expect(readDesktopNudgeCooldownUntil(brokenStorage)).toBe(0);
    expect(DESKTOP_NUDGE_STORAGE_KEY).toBe('desk2d_desktop_nudge_cooldown_until_v1');
  });

  it('provides complete EN and DA translations for the desktop app nudge', () => {
    const keys = [
      'desktopNudge.ariaLabel',
      'desktopNudge.title',
      'desktopNudge.body',
      'desktopNudge.ctaWindows',
      'desktopNudge.ctaMacos',
      'desktopNudge.ctaLinux',
      'desktopNudge.ctaGeneric',
      'desktopNudge.allPlatforms',
      'desktopNudge.closeAria',
    ];
    for (const k of keys) {
      expect(UI_TRANSLATIONS.en[k]?.trim().length).toBeGreaterThan(0);
      expect(UI_TRANSLATIONS.da[k]?.trim().length).toBeGreaterThan(0);
    }
  });
});
