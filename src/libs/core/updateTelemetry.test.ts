import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetUsageCounterPreferenceMemoryForTest,
  PreferenceStorageLike,
  readUpdateTelemetryConsent,
  readUsageCounterEnabled,
  UPDATE_TELEMETRY_CONSENT_STORAGE_KEY,
  USAGE_COUNTER_ENABLED_STORAGE_KEY,
  writeUpdateTelemetryConsent,
  writeUsageCounterEnabled,
} from './appPreferences';
import {
  _resetUpdateTelemetryForTest,
  buildUpdateTelemetryPayload,
  DESK2D_TRACK_ENDPOINT,
  detectTelemetryArch,
  detectTelemetryOs,
  formatIsoUtcWeekKey,
  formatUtcDayKey,
  formatUtcMonthKey,
  isTelemetrySuppressedByQueryOrSession,
  normalizeTelemetryArch,
  normalizeTelemetryBundleKind,
  normalizeTelemetryErrorCode,
  normalizeTelemetryOs,
  readPendingUpdateTransition,
  readTelemetryLastSeenVersion,
  readUsageCounterPeriods,
  recordPendingUpdateTransition,
  reportBootUpdateCompletionIfNeeded,
  reportDailyActiveUsageIfNeeded,
  resolveUpdateTelemetryEndpoint,
  sanitizeTelemetrySemver,
  sendUpdateTelemetryEvent,
  shouldSkipTelemetryEnvironment,
  syncUpdateTelemetryConsentState,
  syncUsageCounterState,
  TELEMETRY_NOTRACK_SESSION_STORAGE_KEY,
  UPDATE_TELEMETRY_LAST_VERSION_STORAGE_KEY,
  UPDATE_TELEMETRY_PENDING_STORAGE_KEY,
  USAGE_COUNTER_PERIODS_STORAGE_KEY,
} from './updateTelemetry';
import {
  _resetAppUpdaterForTest,
  applyAppUpdate,
  checkForAppUpdates,
  flushAppUsageSummary,
  getAppUpdateState,
  getManualDownloadSectionUrl,
  initAppUpdater,
  openManualAppUpdateDownload,
  setAppUpdateMode,
  setAppUpdateSafetyContext,
  setAppUpdateTelemetryConsent,
  setAppUsageCounterEnabled,
  syncSwUpdateToAppUpdater,
} from './appUpdater';
import {
  _resetSwUpdateForTest,
  getSwUpdateMode,
  initServiceWorkerUpdates,
} from './swUpdate';
import { writeAppUpdateMode } from './appPreferences';
import { writeAppLanguage } from './i18n';

function makeMemoryStorage(): PreferenceStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeOkResponse(body: unknown = { ok: true }, status = 202): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const SAMPLE_MANIFEST = {
  schemaVersion: 1,
  version: '1.0.0-beta.7',
  date: '2026-12-08',
  status: 'released',
  headlineEn: 'Opt-in update stats',
  headlineDa: 'Valgfri opdateringsstatistik',
  summaryEn: 'Privacy-first update telemetry.',
  summaryDa: 'Privatlivsvenlig opdateringsstatistik.',
  changelogUrl: 'https://desk2d.com/changelog/',
  changelogUrlDa: 'https://desk2d.com/da/changelog/',
  highlights: [],
  downloads: {
    windowsSetup: 'https://desk2d.com/dl/win-setup',
    releasesPage: 'https://github.com/owskov/Desk2D/releases/latest',
  },
};

describe('updateTelemetry consent persistence & sanitizers', () => {
  beforeEach(() => {
    _resetUpdateTelemetryForTest();
  });

  it('defaults updateTelemetryConsent strictly to false and persists safely', () => {
    const store = makeMemoryStorage();
    expect(readUpdateTelemetryConsent(store)).toBe(false);
    expect(readUpdateTelemetryConsent(null)).toBe(false);

    writeUpdateTelemetryConsent(true, store);
    expect(store.getItem(UPDATE_TELEMETRY_CONSENT_STORAGE_KEY)).toBe('1');
    expect(readUpdateTelemetryConsent(store)).toBe(true);

    writeUpdateTelemetryConsent(false, store);
    expect(store.getItem(UPDATE_TELEMETRY_CONSENT_STORAGE_KEY)).toBe('0');
    expect(readUpdateTelemetryConsent(store)).toBe(false);

    // Throwing storage falls back safely to false without throwing
    const brokenStore: PreferenceStorageLike = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    expect(readUpdateTelemetryConsent(brokenStore)).toBe(false);
    expect(writeUpdateTelemetryConsent(true, brokenStore)).toBe(true);
  });

  it('sanitizes SemVer, OS, arch, bundleKind, and errorCode strictly', () => {
    expect(sanitizeTelemetrySemver('v1.0.0-beta.6+sha123')).toBe('1.0.0-beta.6');
    expect(sanitizeTelemetrySemver('1.2.3')).toBe('1.2.3');
    expect(sanitizeTelemetrySemver('01.0.0')).toBe('');
    expect(sanitizeTelemetrySemver('/workspace/secret/1.0.0')).toBe('');
    expect(sanitizeTelemetrySemver('')).toBe('');

    expect(normalizeTelemetryOs('Win32')).toBe('windows');
    expect(normalizeTelemetryOs('darwin')).toBe('macos');
    expect(normalizeTelemetryOs('Linux x86_64')).toBe('linux');
    expect(normalizeTelemetryOs('FreeBSD')).toBe('unknown');

    expect(normalizeTelemetryArch('x86_64')).toBe('x64');
    expect(normalizeTelemetryArch('aarch64')).toBe('arm64');
    expect(normalizeTelemetryArch('Win64; x64')).toBe('x64');
    expect(normalizeTelemetryArch('mips')).toBe('unknown');
    expect(detectTelemetryArch({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' })).toBe('x64');
    expect(detectTelemetryArch({ userAgentData: { architecture: 'arm' }, platform: 'MacIntel' })).toBe('arm64');

    expect(normalizeTelemetryBundleKind('nsis', 'tauri')).toBe('nsis');
    expect(normalizeTelemetryBundleKind('macos', 'tauri')).toBe('dmg');
    expect(normalizeTelemetryBundleKind('web', 'web')).toBe('pwa');
    expect(normalizeTelemetryBundleKind('unknown', 'web')).toBe('pwa');
    expect(normalizeTelemetryBundleKind('unknown', 'desktop-loopback')).toBe('portable');
    expect(normalizeTelemetryBundleKind('deb', 'tauri')).toBe('deb');
    expect(normalizeTelemetryBundleKind('evil', 'tauri')).toBe('unknown');

    expect(normalizeTelemetryErrorCode('sw-not-ready')).toBe('sw-not-ready');
    expect(normalizeTelemetryErrorCode('download-failed')).toBe('download-failed');
    expect(normalizeTelemetryErrorCode('Error at /workspace/secret/plan.dwg')).toBe('generic');
  });

  it('resolves same-origin /api/track on desk2d.com and absolute endpoint on Tauri', () => {
    expect(
      resolveUpdateTelemetryEndpoint('web', { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com' } }),
    ).toBe('https://desk2d.com/api/track');
    expect(
      resolveUpdateTelemetryEndpoint('web', { location: { origin: 'https://www.desk2d.com', hostname: 'www.desk2d.com' } }),
    ).toBe('https://www.desk2d.com/api/track');
    expect(
      resolveUpdateTelemetryEndpoint('tauri', { location: { origin: 'http://tauri.localhost', hostname: 'tauri.localhost' } }),
    ).toBe(DESK2D_TRACK_ENDPOINT);
  });

  it('skips loopback, file:, desktop-loopback, and webdriver environments while allowing Tauri & desk2d.com', () => {
    expect(
      shouldSkipTelemetryEnvironment('desktop-loopback', {
        windowLike: { location: { hostname: '127.0.0.1', protocol: 'http:' } },
      }),
    ).toBe(true);
    expect(
      shouldSkipTelemetryEnvironment('web', {
        windowLike: { location: { hostname: 'localhost', protocol: 'http:' } },
      }),
    ).toBe(true);
    expect(
      shouldSkipTelemetryEnvironment('web', {
        windowLike: { location: { hostname: 'desk2d.com', protocol: 'https:' } },
        navigatorLike: { webdriver: true },
      }),
    ).toBe(true);
    expect(
      shouldSkipTelemetryEnvironment('web', {
        windowLike: { location: { hostname: 'desk2d.com', protocol: 'https:' } },
        navigatorLike: { webdriver: false },
      }),
    ).toBe(false);
    expect(
      shouldSkipTelemetryEnvironment('tauri', {
        windowLike: { location: { hostname: 'tauri.localhost', protocol: 'http:' } },
        navigatorLike: { webdriver: false },
      }),
    ).toBe(false);
  });
});

describe('updateTelemetry sender & boot-completion tracking', () => {
  beforeEach(() => {
    _resetUpdateTelemetryForTest();
  });

  it('makes ZERO network calls and ZERO storage writes when consent is OFF', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse());

    const sent = await sendUpdateTelemetryEvent(
      {
        event: 'app_update_started',
        trigger: 'manual',
        runtime: 'tauri',
        bundleKind: 'nsis',
        os: 'windows',
        arch: 'x64',
        fromVersion: '1.0.0-beta.6',
        toVersion: '1.0.0-beta.7',
      },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const pending = recordPendingUpdateTransition(
      {
        fromVersion: '1.0.0-beta.6',
        toVersion: '1.0.0-beta.7',
        trigger: 'manual',
        runtime: 'tauri',
        bundleKind: 'nsis',
        os: 'windows',
        arch: 'x64',
      },
      store,
    );
    expect(pending).toBeNull();
    expect(store.map.size).toBe(0);

    const bootRes = await reportBootUpdateCompletionIfNeeded(
      {
        currentVersion: '1.0.0-beta.7',
        runtime: 'tauri',
        bundleKind: 'nsis',
        os: 'windows',
        arch: 'x64',
      },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(bootRes.reported).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.map.size).toBe(0);
  });

  it('sends sanitized payload with keepalive & omit credentials when consent is ON, and deduplicates per session', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppLanguage('da', store);

    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse());
    const ok1 = await sendUpdateTelemetryEvent(
      {
        event: 'app_update_started',
        trigger: 'auto',
        runtime: 'tauri',
        bundleKind: 'nsis',
        os: 'windows',
        arch: 'x86_64',
        fromVersion: 'v1.0.0-beta.6',
        toVersion: '1.0.0-beta.7',
        vw: 1440,
        dedupeKey: 'started:1.0.0-beta.6->1.0.0-beta.7:auto',
      },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(ok1).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(DESK2D_TRACK_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(init.keepalive).toBe(true);
    expect(init.referrerPolicy).toBe('no-referrer');
    expect(JSON.parse(String(init.body))).toEqual({
      event: 'app_update_started',
      trigger: 'auto',
      runtime: 'tauri',
      bundleKind: 'nsis',
      os: 'windows',
      arch: 'x64',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
      lang: 'da',
      vw: 1440,
    });

    // Duplicate dedupeKey in same session is suppressed
    const ok2 = await sendUpdateTelemetryEvent(
      {
        event: 'app_update_started',
        trigger: 'auto',
        runtime: 'tauri',
        fromVersion: '1.0.0-beta.6',
        toVersion: '1.0.0-beta.7',
        dedupeKey: 'started:1.0.0-beta.6->1.0.0-beta.7:auto',
      },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(ok2).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('detects boot completion from pending transition (manual/auto) and clears state so it never double-fires', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse());

    recordPendingUpdateTransition(
      {
        fromVersion: '1.0.0-beta.6',
        toVersion: '1.0.0-beta.7',
        trigger: 'auto',
        runtime: 'tauri',
        bundleKind: 'nsis',
        os: 'windows',
        arch: 'x64',
        nowMs: 1_000,
      },
      store,
    );
    expect(readPendingUpdateTransition(store)?.trigger).toBe('auto');

    // Boot into same version does NOT report completion
    const sameBoot = await reportBootUpdateCompletionIfNeeded(
      { currentVersion: '1.0.0-beta.6', runtime: 'tauri', os: 'windows', nowMs: 2_000 },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(sameBoot.reported).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    // Boot into newer version reports app_update_completed with trigger: 'auto' and clears pending
    const upgradedBoot = await reportBootUpdateCompletionIfNeeded(
      { currentVersion: '1.0.0-beta.7', runtime: 'tauri', os: 'windows', nowMs: 3_000 },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(upgradedBoot).toEqual({
      reported: true,
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
      trigger: 'auto',
    });
    expect(readPendingUpdateTransition(store)).toBeNull();
    expect(readTelemetryLastSeenVersion(store)).toBe('1.0.0-beta.7');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const sentPayload = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(sentPayload).toMatchObject({
      event: 'app_update_completed',
      trigger: 'auto',
      runtime: 'tauri',
      bundleKind: 'nsis',
      os: 'windows',
      arch: 'x64',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
    });

    // Second boot on same new version does NOT fire again
    const secondBoot = await reportBootUpdateCompletionIfNeeded(
      { currentVersion: '1.0.0-beta.7', runtime: 'tauri', os: 'windows', nowMs: 4_000 },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(secondBoot.reported).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('detects out-of-band upgrade via lastSeenVersion and wipes keys when user opts out', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    syncUpdateTelemetryConsentState(true, '1.0.0-beta.6', store);
    expect(readTelemetryLastSeenVersion(store)).toBe('1.0.0-beta.6');

    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse());
    const res = await reportBootUpdateCompletionIfNeeded(
      {
        currentVersion: '1.0.0-beta.7',
        runtime: 'web',
        bundleKind: 'pwa',
        os: 'linux',
        arch: 'x64',
      },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(res).toEqual({
      reported: true,
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
      trigger: 'manual',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Turning consent OFF immediately clears all local telemetry helper keys
    writeUpdateTelemetryConsent(false, store);
    syncUpdateTelemetryConsentState(false, '1.0.0-beta.7', store);
    expect(store.getItem(UPDATE_TELEMETRY_PENDING_STORAGE_KEY)).toBeNull();
    expect(store.getItem(UPDATE_TELEMETRY_LAST_VERSION_STORAGE_KEY)).toBeNull();
  });

  it('omits errorCode on non-failure events and includes sanitized errorCode on failure', () => {
    const started = buildUpdateTelemetryPayload({
      event: 'app_update_started',
      trigger: 'manual',
      runtime: 'web',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
      errorCode: 'download-failed',
    });
    expect('errorCode' in started).toBe(false);

    const failed = buildUpdateTelemetryPayload({
      event: 'app_update_failed',
      trigger: 'manual',
      runtime: 'tauri',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
      errorCode: 'install-failed',
    });
    expect(failed.errorCode).toBe('install-failed');
  });
});

describe('appUpdater + swUpdate end-to-end telemetry integration', () => {
  beforeEach(() => {
    _resetAppUpdaterForTest();
    _resetSwUpdateForTest();
    _resetUpdateTelemetryForTest();
  });

  it('auto mode downloads with statistics OFF (zero telemetry), arms install-on-exit while a drawing is open, and 1-click install needs no consent', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      if (String(url).includes('/api/track')) return makeOkResponse({ ok: true }, 202);
      return makeOkResponse(SAMPLE_MANIFEST, 200);
    });
    const tauriInvoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.6',
          runningInstanceCount: 1,
        };
      }
      if (cmd === 'check_desktop_update') {
        return { available: true, currentVersion: '1.0.0-beta.6', version: '1.0.0-beta.7', runningInstanceCount: 1 };
      }
      if (cmd === 'get_running_instance_count') return 1;
      if (cmd === 'download_desktop_update' || cmd === 'install_desktop_update') return true;
      if (cmd === 'set_desktop_update_install_on_exit') return Boolean(args?.enabled);
      if (cmd === 'open_external_url') return true;
      return null;
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.6',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke,
      startupDelayMs: Infinity,
    });

    // Automatic is the default and does not need the statistics opt-in
    expect(getAppUpdateState().mode).toBe('auto');
    expect(getAppUpdateState().telemetryConsent).toBe(false);

    // A drawing is open: the background check downloads but must not restart over it
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
    await checkForAppUpdates({ manual: false });
    await vi.waitFor(() => {
      expect(getAppUpdateState().status).toBe('ready-to-restart');
    });
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('drawing-open');
    expect(tauriInvoke.mock.calls.filter(([c]) => c === 'download_desktop_update')).toHaveLength(1);
    expect(tauriInvoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // ...and instead installs when the user closes Desk2D
    expect(tauriInvoke).toHaveBeenCalledWith('set_desktop_update_install_on_exit', {
      enabled: true,
      expectedVersion: '1.0.0-beta.7',
    });
    await vi.waitFor(() => {
      expect(getAppUpdateState().installOnExitArmed).toBe(true);
    });

    // Leaving automatic mode disarms it; returning re-arms it
    expect(setAppUpdateMode('notify')).toBe('notify');
    expect(tauriInvoke).toHaveBeenLastCalledWith('set_desktop_update_install_on_exit', {
      enabled: false,
      expectedVersion: null,
    });
    expect(getAppUpdateState().installOnExitArmed).toBe(false);
    expect(setAppUpdateMode('auto')).toBe('auto');
    await vi.waitFor(() => {
      expect(getAppUpdateState().installOnExitArmed).toBe(true);
    });

    // Statistics consent never changes the update mode
    expect(setAppUpdateTelemetryConsent(true)).toBe(true);
    expect(setAppUpdateTelemetryConsent(false)).toBe(false);
    expect(getAppUpdateState().mode).toBe('auto');
    expect(getSwUpdateMode()).toBe('auto');

    // The manual download link always works
    const fakeWin = { open: vi.fn() } as unknown as Window;
    const manualDl = await openManualAppUpdateDownload(fakeWin, 'en');
    expect(manualDl).toEqual({ ok: true, action: 'opened-download' });
    expect(fakeWin.open).toHaveBeenCalledWith(
      'https://desk2d.com/#download',
      '_blank',
      'noopener,noreferrer',
    );
    const manualDlDa = await openManualAppUpdateDownload(fakeWin, 'da');
    expect(manualDlDa).toEqual({ ok: true, action: 'opened-download' });
    expect(fakeWin.open).toHaveBeenCalledWith(
      'https://desk2d.com/da/#download',
      '_blank',
      'noopener,noreferrer',
    );

    // 1-click "Restart to finish" installs without any statistics consent, and sends zero telemetry
    const installed = await applyAppUpdate();
    expect(installed).toEqual({ ok: true, action: 'installed' });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'))).toHaveLength(0);
    expect(readPendingUpdateTransition(store)).toBeNull();
  });

  it('lets 1-click Web SW reload proceed without consent while keeping zero-telemetry manual web & manifest downloads working', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse(SAMPLE_MANIFEST, 200));

    initAppUpdater({
      currentVersion: '1.0.0-beta.6',
      runtime: 'web',
      platform: 'linux',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });
    expect(getAppUpdateState().mode).toBe('auto');
    syncSwUpdateToAppUpdater({ updateAvailable: true, dismissed: false });

    // No statistics gate: the reload goes on to the Service Worker readiness check
    const webRes = await applyAppUpdate();
    expect(webRes.action).toBe('sw-not-ready');
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'))).toHaveLength(0);

    // Web manual escape hatch opens /app/ cleanly with zero telemetry
    const fakeWin = { open: vi.fn() } as unknown as Window;
    const manualWeb = await openManualAppUpdateDownload(fakeWin);
    expect(manualWeb).toEqual({ ok: true, action: 'opened-download' });
    expect(fakeWin.open).toHaveBeenCalledWith('/app/', '_blank', 'noopener,noreferrer');
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'))).toHaveLength(0);

    // Desktop manifest-download fallback (e.g. Linux .deb / Windows MSI) works directly via applyAppUpdate without consent & zero telemetry
    _resetAppUpdaterForTest();
    const tauriNoNative = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: false,
          inAppSupported: false,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'msi',
          currentVersion: '1.0.0-beta.6',
        };
      }
      if (cmd === 'open_external_url') return true;
      return null;
    });
    const prevWin = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { open: vi.fn() };
    try {
      initAppUpdater({
        currentVersion: '1.0.0-beta.6',
        runtime: 'tauri',
        platform: 'windows',
        storage: store,
        fetchFn: fetchMock as unknown as typeof fetch,
        tauriInvoke: tauriNoNative,
        startupDelayMs: Infinity,
      });
      await checkForAppUpdates({ manual: true });
      expect(getAppUpdateState().updateSource).toBe('manifest-download');
      const dlRes = await applyAppUpdate();
      expect(dlRes).toEqual({ ok: true, action: 'opened-download' });
      expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'))).toHaveLength(0);
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWin;
    }
  });

  it('tracks Tauri manual update start -> boot completion and failure with sanitized errorCode when consent is ON', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      if (String(url).includes('/api/track')) return makeOkResponse({ ok: true }, 202);
      return makeOkResponse(SAMPLE_MANIFEST, 200);
    });
    let shouldFailInstall = false;
    const tauriInvoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.6',
          runningInstanceCount: 1,
        };
      }
      if (cmd === 'check_desktop_update') {
        return { available: true, currentVersion: '1.0.0-beta.6', version: '1.0.0-beta.7', runningInstanceCount: 1 };
      }
      if (cmd === 'get_running_instance_count') return 1;
      if (cmd === 'download_desktop_update') return true;
      if (cmd === 'install_desktop_update') {
        if (shouldFailInstall) throw new Error('Installer failed at /workspace/secret/Desk2D.exe');
        return true;
      }
      return null;
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.6',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke,
      startupDelayMs: Infinity,
    });
    setAppUpdateTelemetryConsent(true);

    await checkForAppUpdates({ manual: true });
    const res = await applyAppUpdate();
    expect(res.ok).toBe(true);

    const startedCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'));
    expect(startedCalls).toHaveLength(1);
    const startedBody = JSON.parse(String(startedCalls[0][1]?.body));
    expect(startedBody).toMatchObject({
      event: 'app_update_started',
      trigger: 'manual',
      runtime: 'tauri',
      bundleKind: 'nsis',
      os: 'windows',
      arch: 'x64',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
    });

    // Simulate restart into v1.0.0-beta.7
    _resetAppUpdaterForTest();
    initAppUpdater({
      currentVersion: '1.0.0-beta.7',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke,
      startupDelayMs: Infinity,
    });
    await Promise.resolve();
    await Promise.resolve();

    const trackCallsAfterBoot = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'));
    expect(trackCallsAfterBoot).toHaveLength(2);
    const completedBody = JSON.parse(String(trackCallsAfterBoot[1][1]?.body));
    expect(completedBody).toMatchObject({
      event: 'app_update_completed',
      trigger: 'manual',
      runtime: 'tauri',
      bundleKind: 'nsis',
      os: 'windows',
      arch: 'x64',
      fromVersion: '1.0.0-beta.6',
      toVersion: '1.0.0-beta.7',
    });

    // Test failure path emits sanitized errorCode (never raw Windows path!)
    _resetAppUpdaterForTest();
    shouldFailInstall = true;
    initAppUpdater({
      currentVersion: '1.0.0-beta.6',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke,
      startupDelayMs: Infinity,
    });
    await checkForAppUpdates({ manual: true });
    const failRes = await applyAppUpdate();
    expect(failRes.ok).toBe(false);

    const trackCallsAfterFail = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'));
    const failedBody = JSON.parse(String(trackCallsAfterFail[trackCallsAfterFail.length - 1][1]?.body));
    expect(failedBody).toMatchObject({
      event: 'app_update_failed',
      trigger: 'manual',
      errorCode: 'install-failed',
    });
    expect(JSON.stringify(failedBody)).not.toContain('secret');
  });

  it('tracks automatic Web PWA SW reload as trigger="auto" from start through next boot', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse({ ok: true }, 202));

    const swListeners = new Map<string, () => void>();
    const waitingWorker = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
    } as unknown as ServiceWorker;
    const reg = {
      waiting: waitingWorker,
      installing: null,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;
    const swContainer = {
      controller: {} as ServiceWorker,
      register: vi.fn().mockResolvedValue(reg),
      addEventListener: vi.fn((ev: string, cb: () => void) => {
        swListeners.set(ev, cb);
      }),
    } as unknown as ServiceWorkerContainer;
    const reloadSpy = vi.fn();

    vi.stubGlobal('navigator', {
      webdriver: false,
      platform: 'MacIntel',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    });
    try {
      initAppUpdater({
        currentVersion: '1.0.0-beta.6',
        runtime: 'web',
        platform: 'macos',
        storage: store,
        fetchFn: fetchMock as unknown as typeof fetch,
        startupDelayMs: Infinity,
      });
      setAppUpdateMode('auto');

      initServiceWorkerUpdates({ swContainer, onReload: reloadSpy });
      await Promise.resolve();
      await Promise.resolve();

      expect(waitingWorker.postMessage).toHaveBeenCalled();
      swListeners.get('controllerchange')?.();
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      const startedCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'));
      expect(startedCalls).toHaveLength(1);
      const startedBody = JSON.parse(String(startedCalls[0][1]?.body));
      expect(startedBody).toMatchObject({
        event: 'app_update_started',
        trigger: 'auto',
        runtime: 'web',
        bundleKind: 'pwa',
        os: 'macos',
        fromVersion: '1.0.0-beta.6',
      });

      // Boot into new web version -> emits app_update_completed with trigger: 'auto'
      _resetAppUpdaterForTest();
      _resetSwUpdateForTest();
      initAppUpdater({
        currentVersion: '1.0.0-beta.7',
        runtime: 'web',
        platform: 'macos',
        storage: store,
        fetchFn: fetchMock as unknown as typeof fetch,
        startupDelayMs: Infinity,
      });
      await Promise.resolve();
      await Promise.resolve();

      const allTrackCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'));
      expect(allTrackCalls).toHaveLength(2);
      const completedBody = JSON.parse(String((allTrackCalls[1] as [string, RequestInit])[1].body));
      expect(completedBody).toMatchObject({
        event: 'app_update_completed',
        trigger: 'auto',
        runtime: 'web',
        bundleKind: 'pwa',
        os: 'macos',
        fromVersion: '1.0.0-beta.6',
        toVersion: '1.0.0-beta.7',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('atomically saves the chosen mode when applyAppUpdate is confirmed via UpdateDialog, without statistics consent (no duplicate auto-download race)', async () => {
    const store = makeMemoryStorage();
    writeAppUpdateMode('notify', store);
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/version.json')) return makeOkResponse(SAMPLE_MANIFEST, 200);
      return makeOkResponse({ ok: true }, 202);
    });
    const tauriInvoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.6',
          runningInstanceCount: 1,
        };
      }
      if (cmd === 'check_desktop_update') {
        return { available: true, currentVersion: '1.0.0-beta.6', version: '1.0.0-beta.7', runningInstanceCount: 1 };
      }
      if (cmd === 'get_running_instance_count') return 1;
      if (cmd === 'download_desktop_update' || cmd === 'install_desktop_update') return true;
      return null;
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.6',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke,
      startupDelayMs: Infinity,
    });
    await checkForAppUpdates({ manual: false });
    expect(getAppUpdateState().telemetryConsent).toBe(false);
    expect(getAppUpdateState().mode).toBe('notify');

    const res = await applyAppUpdate({ nextMode: 'auto' });
    expect(res).toEqual({ ok: true, action: 'installed' });
    expect(getAppUpdateState().telemetryConsent).toBe(false);
    expect(getAppUpdateState().mode).toBe('auto');
    expect(tauriInvoke.mock.calls.filter(([c]) => c === 'download_desktop_update')).toHaveLength(1);
    expect(tauriInvoke.mock.calls.filter(([c]) => c === 'install_desktop_update')).toHaveLength(1);
    expect(getManualDownloadSectionUrl('en')).toBe('https://desk2d.com/#download');
    expect(getManualDownloadSectionUrl('da')).toBe('https://desk2d.com/da/#download');
  });
});

describe('Model 2A: ID-free daily active usage counter (DAU / WAU / MAU + platform × channel)', () => {
  beforeEach(() => {
    _resetUpdateTelemetryForTest();
    _resetAppUpdaterForTest();
  });

  it('defaults usageCounterEnabled to true, persists opt-out, and wipes local period markers when disabled', () => {
    const store = makeMemoryStorage();
    expect(readUsageCounterEnabled(store)).toBe(true);
    expect(readUsageCounterEnabled(null)).toBe(true);

    store.setItem(USAGE_COUNTER_PERIODS_STORAGE_KEY, JSON.stringify({ day: '2026-12-09', week: '2026-W50', month: '2026-12' }));
    expect(readUsageCounterPeriods(store)).toEqual({ day: '2026-12-09', week: '2026-W50', month: '2026-12' });

    expect(writeUsageCounterEnabled(false, store)).toBe(false);
    expect(store.getItem(USAGE_COUNTER_ENABLED_STORAGE_KEY)).toBe('0');
    expect(readUsageCounterEnabled(store)).toBe(false);

    syncUsageCounterState(false, store);
    expect(readUsageCounterPeriods(store)).toBeNull();
  });

  it('classifies iOS, Android, ChromeOS before macOS/Linux so mobile browsers are never miscounted as desktop macOS/Linux', () => {
    expect(normalizeTelemetryOs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(normalizeTelemetryOs('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe('ios');
    expect(normalizeTelemetryOs('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android');
    expect(normalizeTelemetryOs('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)')).toBe('chromeos');
    expect(normalizeTelemetryOs('Darwin arm64')).toBe('macos');
    expect(normalizeTelemetryOs('Win32 Windows NT 10.0')).toBe('windows');
    expect(normalizeTelemetryOs('Linux x86_64')).toBe('linux');
    expect(
      detectTelemetryOs({
        platform: 'MacIntel',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        userAgentData: { platform: 'macOS' },
      }),
    ).toBe('macos');
  });

  it('computes exact UTC day, ISO week, and month keys across week/year boundaries', () => {
    expect(formatUtcDayKey(new Date('2026-12-09T07:00:00Z'))).toBe('2026-12-09');
    expect(formatIsoUtcWeekKey(new Date('2026-12-09T07:00:00Z'))).toBe('2026-W50');
    expect(formatUtcMonthKey(new Date('2026-12-09T07:00:00Z'))).toBe('2026-12');
    // Sunday Dec 13 is still W50, Monday Dec 14 starts W51
    expect(formatIsoUtcWeekKey(new Date('2026-12-13T23:59:59Z'))).toBe('2026-W50');
    expect(formatIsoUtcWeekKey(new Date('2026-12-14T00:00:01Z'))).toBe('2026-W51');
  });

  it('emits at most one ID-free app_active_ping per UTC day with accurate newDay/newWeek/newMonth flags and respects opt-out/loopback', async () => {
    const store = makeMemoryStorage();
    writeAppLanguage('da', store);
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse({ ok: true }, 202));

    // Loopback / webdriver makes ZERO calls and ZERO storage writes
    const skippedLoopback = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', os: 'macos', nowMs: Date.parse('2026-12-09T08:00:00Z') },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch, windowLike: { location: { hostname: '127.0.0.1', protocol: 'http:' } } },
    );
    expect(skippedLoopback).toEqual({ sent: false, skipped: 'environment' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readUsageCounterPeriods(store)).toBeNull();

    const prodOpts = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      windowLike: { innerWidth: 1440, location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { webdriver: false, platform: 'MacIntel', userAgent: 'Macintosh' },
    };

    // Day 1 (Wed Dec 9): newDay + newWeek + newMonth
    const r1 = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', bundleKind: 'pwa', os: 'macos', arch: 'arm64', nowMs: Date.parse('2026-12-09T08:00:00Z') },
      prodOpts,
    );
    expect(r1).toMatchObject({ sent: true, newDay: true, newWeek: true, newMonth: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const p1 = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(p1).toEqual({
      event: 'app_active_ping',
      newDay: true,
      newWeek: true,
      newMonth: true,
      runtime: 'web',
      bundleKind: 'pwa',
      os: 'macos',
      arch: 'arm64',
      version: '1.0.0-beta.8',
      lang: 'da',
    });
    expect('vw' in p1).toBe(false);
    expect('sid' in p1).toBe(false);
    expect('userId' in p1).toBe(false);

    // Same UTC day: suppressed (0 extra network calls)
    const rSame = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', os: 'macos', nowMs: Date.parse('2026-12-09T20:00:00Z') },
      prodOpts,
    );
    expect(rSame).toMatchObject({ sent: false, skipped: 'already-reported-today' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Day 2 (Thu Dec 10, same week & month): newDay only
    const r2 = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', os: 'macos', nowMs: Date.parse('2026-12-10T09:00:00Z') },
      prodOpts,
    );
    expect(r2).toMatchObject({ sent: true, newDay: true, newWeek: false, newMonth: false });

    // Next Monday (Dec 14, new ISO week, same month): newDay + newWeek
    const r3 = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', os: 'macos', nowMs: Date.parse('2026-12-14T09:00:00Z') },
      prodOpts,
    );
    expect(r3).toMatchObject({ sent: true, newDay: true, newWeek: true, newMonth: false });

    // Next month (Jan 2 2027, still W53 of 2026, new month): newDay + newMonth
    const r4 = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', os: 'macos', nowMs: Date.parse('2027-01-02T09:00:00Z') },
      prodOpts,
    );
    expect(r4).toMatchObject({ sent: true, newDay: true, newMonth: true });

    // Turning OFF via setAppUsageCounterEnabled immediately blocks future pings & clears periods
    initAppUpdater({ currentVersion: '1.0.0-beta.8', runtime: 'web', storage: store, startupDelayMs: Infinity });
    expect(setAppUsageCounterEnabled(false)).toBe(false);
    expect(readUsageCounterPeriods(store)).toBeNull();

    const rDisabled = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', os: 'macos', nowMs: Date.parse('2027-01-05T09:00:00Z') },
      prodOpts,
    );
    expect(rDisabled).toEqual({ sent: false, skipped: 'disabled' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('does not mark the day as reported when offline/failed and retries after backoff', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network offline'))
      .mockResolvedValueOnce(makeOkResponse({ ok: true }, 202));

    const opts = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
    };

    const failRes = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'tauri', bundleKind: 'dmg', os: 'macos', nowMs: Date.parse('2026-12-09T08:00:00Z') },
      opts,
    );
    expect(failRes).toMatchObject({ sent: false, skipped: 'failed' });
    expect(readUsageCounterPeriods(store)).toBeNull();

    // Immediate retry within 30 min backoff is skipped
    const backoffRes = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'tauri', bundleKind: 'dmg', os: 'macos', nowMs: Date.parse('2026-12-09T08:10:00Z') },
      opts,
    );
    expect(backoffRes).toMatchObject({ sent: false, skipped: 'backoff' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Retry after 31 minutes succeeds and persists local markers
    const okRes = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'tauri', bundleKind: 'dmg', os: 'macos', nowMs: Date.parse('2026-12-09T08:31:00Z') },
      opts,
    );
    expect(okRes).toMatchObject({ sent: true, newDay: true, newWeek: true, newMonth: true });
    expect(readUsageCounterPeriods(store)).toEqual({ day: '2026-12-09', week: '2026-W50', month: '2026-12' });
  });

  it('allows packaged macOS/Linux Tauri (tauri://localhost) and official desk2d.com hosts while skipping tauri dev and self-hosted/LAN/preview web hosts', () => {
    // Packaged macOS & Linux Tauri v2 uses tauri://localhost
    expect(
      shouldSkipTelemetryEnvironment('tauri', {
        windowLike: { location: { protocol: 'tauri:', hostname: 'localhost' } },
        navigatorLike: { webdriver: false },
      }),
    ).toBe(false);
    // Packaged Windows Tauri v2 uses http://tauri.localhost
    expect(
      shouldSkipTelemetryEnvironment('tauri', {
        windowLike: { location: { protocol: 'http:', hostname: 'tauri.localhost' } },
        navigatorLike: { webdriver: false },
      }),
    ).toBe(false);
    // Tauri dev server (http://localhost:5173) stays skipped
    expect(
      shouldSkipTelemetryEnvironment('tauri', {
        windowLike: { location: { protocol: 'http:', hostname: 'localhost' } },
        navigatorLike: { webdriver: false },
      }),
    ).toBe(true);
    // Official web hosts allowed
    for (const host of ['desk2d.com', 'www.desk2d.com', 'app.desk2d.com']) {
      expect(
        shouldSkipTelemetryEnvironment('web', {
          windowLike: { location: { protocol: 'https:', hostname: host } },
          navigatorLike: { webdriver: false },
        }),
      ).toBe(false);
    }
    // Self-hosted GPL-3.0 web deployments, LAN hosts, and Cloudflare Pages previews are skipped
    for (const [protocol, hostname] of [
      ['https:', 'cad.company.internal'],
      ['http:', '192.168.1.42'],
      ['https:', 'preview-123.desk2d.pages.dev'],
    ]) {
      expect(
        shouldSkipTelemetryEnvironment('web', {
          windowLike: { location: { protocol, hostname } },
          navigatorLike: { webdriver: false },
        }),
      ).toBe(true);
    }
  });

  it('honors explicit opt-out and prevents duplicate pings even when storage throws or is unavailable', async () => {
    _resetUsageCounterPreferenceMemoryForTest();
    const throwingStore: PreferenceStorageLike = {
      getItem: () => {
        throw new Error('storage read blocked');
      },
      setItem: () => {
        throw new Error('storage write blocked');
      },
      removeItem: () => {
        throw new Error('storage remove blocked');
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse({ ok: true }, 202));

    // Explicit opt-out with throwing storage must hold in memory & emit 0 requests
    expect(writeUsageCounterEnabled(false, throwingStore)).toBe(false);
    expect(readUsageCounterEnabled(throwingStore)).toBe(false);
    const blocked = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T09:00:00Z') },
      { storage: throwingStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );
    expect(blocked).toEqual({ sent: false, skipped: 'disabled' });
    expect(fetchMock).not.toHaveBeenCalled();

    // Even when enabled on null/throwing storage, sequential calls in the same session do not double-send
    expect(writeUsageCounterEnabled(true, throwingStore)).toBe(true);
    const first = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T09:05:00Z') },
      { storage: throwingStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );
    expect(first).toMatchObject({ sent: true, newDay: true, newWeek: true, newMonth: true });
    const second = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T10:05:00Z') },
      { storage: throwingStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );
    expect(second).toMatchObject({ sent: false, skipped: 'already-reported-today' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Null storage opt-out also holds via runtime state
    expect(writeUsageCounterEnabled(false, null)).toBe(false);
    expect(readUsageCounterEnabled(null)).toBe(false);
    const blockedNull = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-10T09:00:00Z') },
      { storage: null, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );
    expect(blockedNull).toEqual({ sent: false, skipped: 'disabled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    _resetUsageCounterPreferenceMemoryForTest();
  });

  it('deduplicates concurrent usage pings across isolated contexts sharing storage and handles backward clock skew', async () => {
    const sharedStore = makeMemoryStorage();
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T11:00:00Z') },
      { storage: sharedStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );

    // Simulate a second isolated context/tab starting before p1 resolves by clearing only module-local in-flight state
    _resetUpdateTelemetryForTest();
    const p2 = reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T11:00:01Z') },
      { storage: sharedStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );

    expect(await p2).toMatchObject({ sent: false, skipped: 'in-flight' });
    resolveFetch(makeOkResponse({ ok: true }, 202));
    expect(await p1).toMatchObject({ sent: true, newDay: true, newWeek: true, newMonth: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Backward clock skew after failure should not stall future retries
    _resetUpdateTelemetryForTest();
    const store2 = makeMemoryStorage();
    const fetchFailThenOk = vi
      .fn()
      .mockResolvedValueOnce(makeOkResponse({ ok: false }, 503))
      .mockResolvedValueOnce(makeOkResponse({ ok: true }, 202));

    const rFail = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T12:00:00Z') },
      { storage: store2, fetchFn: fetchFailThenOk as unknown as typeof fetch, allowLoopback: true },
    );
    expect(rFail).toMatchObject({ sent: false, skipped: 'failed' });

    // System clock jumps backward 5 minutes — backoff must NOT treat negative delta as still within 30 min
    const rSkew = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T11:55:00Z') },
      { storage: store2, fetchFn: fetchFailThenOk as unknown as typeof fetch, allowLoopback: true },
    );
    expect(rSkew).toMatchObject({ sent: true });
    expect(fetchFailThenOk).toHaveBeenCalledTimes(2);
  });

  it('reports iOS, Android, and ChromeOS accurately through initAppUpdater web runtime without desktop-platform shadowing', async () => {
    const cases: Array<{ label: string; nav: Record<string, unknown>; expectedOs: string }> = [
      {
        label: 'iPhone',
        nav: {
          webdriver: false,
          platform: 'iPhone',
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
        },
        expectedOs: 'ios',
      },
      {
        label: 'Android',
        nav: {
          webdriver: false,
          platform: 'Linux armv8l',
          userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0',
        },
        expectedOs: 'android',
      },
      {
        label: 'ChromeOS',
        nav: {
          webdriver: false,
          platform: 'Linux x86_64',
          userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/131.0',
        },
        expectedOs: 'chromeos',
      },
    ];

    for (const tc of cases) {
      _resetAppUpdaterForTest();
      const store = makeMemoryStorage();
      const fetchMock = vi.fn().mockResolvedValue(makeOkResponse({ ok: true }, 202));
      vi.stubGlobal('navigator', tc.nav);
      try {
        initAppUpdater({
          currentVersion: '1.0.0-beta.8',
          runtime: 'web',
          storage: store,
          fetchFn: fetchMock as unknown as typeof fetch,
          allowTelemetryInTests: true,
          startupDelayMs: 0,
        });
        await vi.waitFor(() => {
          const pingCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/api/track'));
          expect(pingCall).toBeDefined();
        });
        const pingCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/api/track'))!;
        const body = JSON.parse(String(pingCall[1]?.body));
        expect(body.event).toBe('app_active_ping');
        expect(body.os, tc.label).toBe(tc.expectedOs);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });

  it('defers SW auto-reload in applyAppUpdate(nextMode: auto) so flush runs first and only one manual app_update_started fires', async () => {
    _resetAppUpdaterForTest();
    _resetSwUpdateForTest();
    const store = makeMemoryStorage();
    // Start with ALREADY saved consent + auto mode (the hardest case: SW updatefound/statechange
    // listener would otherwise auto-reload before flush!)
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('auto', store);
    const events: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/api/track')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        events.push(`track:${body.event}:${body.trigger}`);
        return makeOkResponse({ ok: true }, 202);
      }
      return makeOkResponse(SAMPLE_MANIFEST, 200);
    });

    let updateCalls = 0;
    const regListeners = new Map<string, () => void>();
    const swListeners = new Map<string, () => void>();
    const workerListeners = new Map<string, () => void>();
    const installingWorker = {
      state: 'installing',
      addEventListener: vi.fn((ev: string, cb: () => void) => {
        workerListeners.set(ev, cb);
      }),
      postMessage: vi.fn(() => {
        events.push('sw:skip_waiting');
      }),
    };
    const fakeReg = {
      waiting: null as unknown,
      installing: null as unknown,
      addEventListener: vi.fn((ev: string, cb: () => void) => {
        regListeners.set(ev, cb);
      }),
      update: vi.fn(async () => {
        updateCalls += 1;
        // 1st update() on bindRegistration, 2nd on checkForAppUpdates, 3rd inside applyAppUpdate -> checkSwUpdateNow
        if (updateCalls >= 3) {
          fakeReg.installing = installingWorker;
          regListeners.get('updatefound')?.();
          installingWorker.state = 'installed';
          fakeReg.waiting = installingWorker;
          workerListeners.get('statechange')?.();
        }
      }),
    };
    const fakeSwContainer = {
      register: vi.fn().mockResolvedValue(fakeReg),
      ready: Promise.resolve(fakeReg),
      getRegistration: vi.fn().mockResolvedValue(fakeReg),
      addEventListener: vi.fn((ev: string, cb: () => void) => {
        swListeners.set(ev, cb);
      }),
      removeEventListener: vi.fn(),
      controller: {},
    } as unknown as ServiceWorkerContainer;
    const reloadSpy = vi.fn(() => {
      events.push('sw:reload');
    });
    vi.stubGlobal('window', {
      location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:', reload: reloadSpy },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', {
      webdriver: false,
      platform: 'MacIntel',
      maxTouchPoints: 0,
      userAgent: 'Macintosh',
      serviceWorker: fakeSwContainer,
    });
    try {
      initServiceWorkerUpdates({ swContainer: fakeSwContainer, onReload: reloadSpy });
      await Promise.resolve();
      await Promise.resolve();
      initAppUpdater({
        currentVersion: '1.0.0-beta.6',
        runtime: 'web',
        storage: store,
        fetchFn: fetchMock as unknown as typeof fetch,
        allowTelemetryInTests: true,
        startupDelayMs: Infinity,
        onBeforeInstallFlush: async () => {
          // Even if controllerchange fires during flush, suppression must hold until manual handoff
          swListeners.get('controllerchange')?.();
          events.push('flush');
        },
      });
      await checkForAppUpdates({ manual: true });
      expect(getAppUpdateState().status).toBe('available');

      const res = await applyAppUpdate({ enableTelemetryConsent: true, nextMode: 'auto' });
      expect(res).toEqual({ ok: true, action: 'reloaded' });
      // Flush MUST happen BEFORE reload/skip_waiting, and only ONE manual app_update_started (zero auto duplicates)
      expect(events.indexOf('flush')).toBeGreaterThanOrEqual(0);
      expect(events.indexOf('sw:reload')).toBeGreaterThan(events.indexOf('flush'));
      expect(events.filter((e) => e.startsWith('track:app_update_started'))).toEqual([
        'track:app_update_started:manual',
      ]);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prefers in-memory period fallback over stale readable storage when setItem fails', async () => {
    const staleMap = new Map<string, string>([
      [
        USAGE_COUNTER_PERIODS_STORAGE_KEY,
        JSON.stringify({ day: '2026-12-08', week: '2026-W50', month: '2026-12' }),
      ],
    ]);
    const readOnlyStore: PreferenceStorageLike = {
      getItem: (k) => (staleMap.has(k) ? staleMap.get(k)! : null),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse({ ok: true }, 202));

    // Call 1 on Dec 9 sends newDay: true and records Dec 9 in memory because setItem throws
    const r1 = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T09:00:00Z') },
      { storage: readOnlyStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );
    expect(r1).toMatchObject({ sent: true, newDay: true, newWeek: false, newMonth: false });
    expect(readUsageCounterPeriods(readOnlyStore)).toEqual({
      day: '2026-12-09',
      week: '2026-W50',
      month: '2026-12',
    });

    // Call 2 on Dec 9 must see the newer in-memory marker (NOT stale Dec 8) and skip cleanly
    const r2 = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: Date.parse('2026-12-09T10:00:00Z') },
      { storage: readOnlyStore, fetchFn: fetchMock as unknown as typeof fetch, allowLoopback: true },
    );
    expect(r2).toMatchObject({ sent: false, skipped: 'already-reported-today' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('classifies iPadOS desktop-mode Safari as ios while keeping regular macOS and Windows touchscreens accurate', () => {
    // iPadOS 13+ desktop Safari reports MacIntel + macOS Safari UA + maxTouchPoints: 5
    expect(
      detectTelemetryOs({
        platform: 'MacIntel',
        maxTouchPoints: 5,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      }),
    ).toBe('ios');
    // Regular macOS desktop/MacBook reports maxTouchPoints: 0 (or omitted)
    expect(
      detectTelemetryOs({
        platform: 'MacIntel',
        maxTouchPoints: 0,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      }),
    ).toBe('macos');
    expect(
      detectTelemetryOs({
        platform: 'MacIntel',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      }),
    ).toBe('macos');
    // Windows touchscreen laptop must stay windows (not ios!)
    expect(
      detectTelemetryOs({
        platform: 'Win32',
        maxTouchPoints: 10,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      }),
    ).toBe('windows');
  });

  it('suppresses all telemetry on ?notrack=1 / #notrack=1 and persists suppression in sessionStorage across reloads', async () => {
    const store = makeMemoryStorage();
    const sessionStore = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    const fetchMock = vi.fn(async () => makeOkResponse({ ok: true }, 202));

    const winWithQuery = {
      innerWidth: 1440,
      location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:', search: '?notrack=1', hash: '' },
      sessionStorage: sessionStore,
    };

    expect(isTelemetrySuppressedByQueryOrSession(winWithQuery)).toBe(true);
    expect(sessionStore.getItem(TELEMETRY_NOTRACK_SESSION_STORAGE_KEY)).toBe('1');
    expect(shouldSkipTelemetryEnvironment('web', { windowLike: winWithQuery, navigatorLike: { webdriver: false } })).toBe(true);

    // Subsequent page reload without ?notrack=1 stays suppressed via sessionStorage
    const winAfterReload = {
      innerWidth: 1440,
      location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:', search: '', hash: '' },
      sessionStorage: sessionStore,
    };
    const pingRes = await reportDailyActiveUsageIfNeeded(
      { currentVersion: '1.0.0-beta.11', runtime: 'web', bundleKind: 'pwa', os: 'windows', arch: 'x64' },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch, windowLike: winAfterReload, navigatorLike: { webdriver: false } },
    );
    expect(pingRes).toEqual({ sent: false, skipped: 'environment' });

    const updSent = await sendUpdateTelemetryEvent(
      { event: 'app_update_started', trigger: 'manual', runtime: 'web', fromVersion: '1.0.0-beta.10', toVersion: '1.0.0-beta.11' },
      { storage: store, fetchFn: fetchMock as unknown as typeof fetch, windowLike: winAfterReload, navigatorLike: { webdriver: false } },
    );
    expect(updSent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    // Hash variant #notrack=true also suppresses
    const sessionStore2 = makeMemoryStorage();
    const winWithHash = {
      location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:', search: '', hash: '#notrack=true' },
      sessionStorage: sessionStore2,
    };
    expect(isTelemetrySuppressedByQueryOrSession(winWithHash)).toBe(true);
    expect(sessionStore2.getItem(TELEMETRY_NOTRACK_SESSION_STORAGE_KEY)).toBe('1');

    // Explicit ?notrack=0 clears session suppression
    const winClear = {
      location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:', search: '?notrack=0', hash: '' },
      sessionStorage: sessionStore,
    };
    expect(isTelemetrySuppressedByQueryOrSession(winClear)).toBe(false);
    expect(sessionStore.getItem(TELEMETRY_NOTRACK_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('suppresses all Tauri desktop telemetry (pings, usage summaries, and update events) when DESK2D_NO_TELEMETRY=1 is reported by host', async () => {
    vi.useFakeTimers();
    try {
      const store = makeMemoryStorage();
      writeUpdateTelemetryConsent(true, store);
      recordPendingUpdateTransition(
        {
          fromVersion: '1.0.0-beta.10',
          toVersion: '1.0.0-beta.11',
          trigger: 'manual',
          runtime: 'tauri',
          bundleKind: 'nsis',
          os: 'windows',
          arch: 'x64',
        },
        store,
      );
      const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => makeOkResponse({ ok: true }, 202));
      const tauriInvoke = vi.fn(async (cmd: string) => {
        if (cmd === 'get_updater_capabilities') {
          return {
            configured: true,
            inAppSupported: true,
            platform: 'windows',
            arch: 'x86_64',
            bundleKind: 'nsis',
            currentVersion: '1.0.0-beta.11',
            telemetryDisabledByEnv: true,
          };
        }
        return null;
      });

      initAppUpdater({
        currentVersion: '1.0.0-beta.11',
        runtime: 'tauri',
        platform: 'windows',
        storage: store,
        fetchFn: fetchMock as unknown as typeof fetch,
        tauriInvoke,
        allowTelemetryInTests: true,
        startupDelayMs: 100,
      });

      await vi.advanceTimersByTimeAsync(200);
      flushAppUsageSummary('background');
      await Promise.resolve();
      await Promise.resolve();

      expect(tauriInvoke).toHaveBeenCalledWith('get_updater_capabilities');
      const trackCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/track'));
      expect(trackCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['macos', 'macos', 'aarch64', 'tauri:', 'localhost', 'tauri://localhost'],
    ['linux', 'deb', 'x86_64', 'tauri:', 'localhost', 'tauri://localhost'],
    ['linux', 'appimage', 'x86_64', 'tauri:', 'localhost', 'tauri://localhost'],
    ['windows', 'msi', 'x86_64', 'http:', 'tauri.localhost', 'http://tauri.localhost'],
  ] as const)(
    'gates app_progress, app_active_ping and app_usage_summary via DESK2D_NO_TELEMETRY on %s (%s)',
    async (platform, bundleKind, arch, protocol, hostname, origin) => {
      const runScenario = async (telemetryDisabledByEnv: boolean): Promise<string[]> => {
        vi.resetModules();
        vi.useFakeTimers();
        const storeMap = new Map<string, string>();
        const storage = {
          getItem: (k: string) => storeMap.get(k) ?? null,
          setItem: (k: string, v: string) => { storeMap.set(k, v); },
          removeItem: (k: string) => { storeMap.delete(k); },
        };
        const sentEvents: string[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
          if (String(url).includes('/api/track') && typeof init?.body === 'string') {
            const parsed = JSON.parse(init.body) as { event?: string };
            if (parsed.event) sentEvents.push(parsed.event);
          }
          return makeOkResponse({ ok: true }, 202);
        });
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('window', {
          location: { protocol, hostname, origin, search: '', hash: '' },
          localStorage: storage,
          sessionStorage: makeMemoryStorage(),
          innerWidth: 1440,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          setInterval: vi.fn(() => 1),
        });
        vi.stubGlobal('document', {
          visibilityState: 'visible',
          hidden: false,
          hasFocus: () => true,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        });
        vi.stubGlobal('innerWidth', 1440);
        vi.stubGlobal('navigator', {
          webdriver: false,
          userAgent: platform === 'macos' ? 'Macintosh' : platform === 'linux' ? 'Linux x86_64' : 'Windows NT 10.0',
          locks: { request: async (...a: unknown[]) => (a.at(-1) as (lock: object) => unknown)({}) },
        });
        vi.stubGlobal('fetch', fetchMock);

        try {
          const updater = await import('./appUpdater');
          const analytics = await import('./usageAnalytics');
          const tauriInvoke = vi.fn(async (cmd: string) => {
            if (cmd === 'get_updater_capabilities') {
              return {
                configured: false,
                inAppSupported: false,
                platform,
                arch,
                bundleKind,
                currentVersion: '1.0.0-beta.38',
                telemetryDisabledByEnv,
              };
            }
            return null;
          });

          updater.initAppUpdater({
            currentVersion: '1.0.0-beta.38',
            runtime: 'tauri',
            platform,
            storage,
            fetchFn: fetchMock as unknown as typeof fetch,
            tauriInvoke,
            startupDelayMs: 100,
          });

          await vi.advanceTimersByTimeAsync(150);
          analytics.recordUsageCommand('LINE', 'ribbon');
          updater.flushAppUsageSummary('background');
          await vi.advanceTimersByTimeAsync(150);
          updater._resetAppUpdaterForTest();
          return sentEvents;
        } finally {
          vi.unstubAllGlobals();
          vi.useRealTimers();
        }
      };

      const withoutEnv = await runScenario(false);
      expect(withoutEnv).toContain('app_progress');
      expect(withoutEnv).toContain('app_active_ping');
      expect(withoutEnv).toContain('app_usage_summary');

      const withEnv = await runScenario(true);
      expect(withEnv).toEqual([]);
    },
  );
});
