import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetAppUpdaterForTest,
  applyAppUpdate,
  canDirectRestartAppUpdate,
  checkForAppUpdates,
  compareSemver,
  DESK2D_MS_STORE_APP_URL,
  DESK2D_MS_STORE_WEB_URL,
  getAppUpdateState,
  hasActionableAppUpdate,
  initAppUpdater,
  isAllowedUpdateUrl,
  isNewerVersion,
  notifyLoopbackLauncherAvailable,
  openAllowedUpdateUrl,
  openManualAppUpdateDownload,
  parseSemver,
  parseVersionManifest,
  refreshAppUpdateSafetyStatus,
  selectManifestDownload,
  setAppUpdateMode,
  setAppUpdateSafetyContext,
  setAppUsageCounterEnabled,
  skipAvailableAppUpdate,
  subscribeAppUpdate,
  syncSwUpdateToAppUpdater,
  triggerRibbonAppUpdateAction,
} from './appUpdater';
import {
  _resetSwUpdateForTest,
  applyPendingSwUpdate,
  checkSwUpdateNow,
  getSwUpdateState,
  initServiceWorkerUpdates,
  setSwUpdateHasUnsavedWork,
  setSwUpdateMode,
  setSwUpdateSafetyContext,
  setSwUpdateTelemetryConsent,
  SW_SKIP_WAITING_MESSAGE,
} from './swUpdate';
import {
  APP_UPDATE_MODE_STORAGE_KEY,
  UPDATE_TELEMETRY_CONSENT_STORAGE_KEY,
  LEGACY_APP_UPDATE_MODE_STORAGE_KEY,
  migrateLegacyAppUpdateMode,
  getDefaultAppUpdateMode,
  PreferenceStorageLike,
  readAppUpdateMode,
  readSkippedUpdateVersion,
  resolveEffectiveAppUpdateMode,
  writeAppUpdateMode,
  writeSkippedUpdateVersion,
  writeUpdateTelemetryConsent,
} from './appPreferences';

function makeMemoryStorage(): PreferenceStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

const SAMPLE_MANIFEST = {
  schemaVersion: 1,
  version: '1.0.0-beta.6',
  date: '2026-12-08',
  status: 'released',
  headlineEn: 'In-app updater & auto-update support',
  headlineDa: 'Indbygget opdatering & auto-opdatering',
  summaryEn: 'Adds one-click updates across web and desktop.',
  summaryDa: 'Tilføjer 1-kliks opdateringer på web og desktop.',
  changelogUrl: 'https://desk2d.com/changelog/',
  changelogUrlDa: 'https://desk2d.com/da/changelog/',
  highlights: [
    {
      tagEn: 'Updater',
      tagDa: 'Opdatering',
      en: 'Compact top-bar update button with optional auto-update.',
      da: 'Lille opdateringsknap i topbaren med valgfri auto-opdatering.',
    },
  ],
  downloads: {
    windowsSetup: 'https://desk2d.com/dl/win-setup',
    windowsPortable: 'https://desk2d.com/dl/win-portable',
    windowsMsi: 'https://desk2d.com/dl/win-msi',
    macosDmg: 'https://desk2d.com/dl/macos-dmg',
    linuxAppImage: 'https://desk2d.com/dl/linux-appimage',
    linuxDeb: 'https://desk2d.com/dl/linux-deb',
    releasesPage: 'https://github.com/owskov/Desk2D/releases/latest',
  },
};

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('appUpdater SemVer, manifest & URL allowlist', () => {
  it('compares SemVer 2.0.0 versions accurately including numeric prereleases', () => {
    expect(parseSemver('v1.0.0-beta.5')).toEqual({ major: 1n, minor: 0n, patch: 0n, prerelease: ['beta', 5n] });
    expect(parseSemver('V1.0.0-beta.5')).toEqual({ major: 1n, minor: 0n, patch: 0n, prerelease: ['beta', 5n] });
    expect(compareSemver('V1.0.0', '1.0.0')).toBe(0);
    expect(parseSemver('not-a-version')).toBeNull();
    // Strict SemVer 2.0.0: reject leading zeros and empty build metadata
    expect(parseSemver('01.0.0')).toBeNull();
    expect(parseSemver('1.00.0')).toBeNull();
    expect(parseSemver('1.0.0-01')).toBeNull();
    expect(parseSemver('1.0.0-beta.01')).toBeNull();
    expect(parseSemver('1.0.0-beta.5+')).toBeNull();
    expect(compareSemver('1.0.0-beta.5', '1.0.0-beta.6')).toBe(-1);
    expect(compareSemver('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1);
    expect(compareSemver('1.0.0-beta.9007199254740992', '1.0.0-beta.9007199254740993')).toBe(-1);
    expect(compareSemver('1.0.0', '1.0.0-beta.99')).toBe(1);
    expect(compareSemver('1.0.0-rc.1', '1.0.0-beta.9')).toBe(1);
    expect(compareSemver('1.0.1', '1.0.0')).toBe(1);
    expect(compareSemver('1.0.0-beta.5', 'v1.0.0-beta.5+build123')).toBe(0);
    expect(isNewerVersion('1.0.0-beta.6', '1.0.0-beta.5')).toBe(true);
    expect(isNewerVersion('1.0.0-beta.5', '1.0.0-beta.5')).toBe(false);
    expect(isNewerVersion('1.0.0-beta.4', '1.0.0-beta.5')).toBe(false);
  });

  it('strictly allowlists only HTTPS desk2d.com and owskov/Desk2D GitHub URLs', () => {
    expect(isAllowedUpdateUrl('https://desk2d.com/dl/win-setup')).toBe(true);
    expect(isAllowedUpdateUrl('https://www.desk2d.com/changelog/')).toBe(true);
    expect(isAllowedUpdateUrl('https://github.com/owskov/Desk2D/releases/latest')).toBe(true);

    for (const bad of [
      '',
      'http://desk2d.com/dl/win-setup',
      'javascript:alert(1)',
      'https://evil.example/payload.exe',
      'https://github.com/other/repo/releases',
      'https://github.com/owskov/Desk2D-evil/releases',
      'https://github.com/owskov/Desk2D/releases/../../other/repo',
      'https://github.com/owskov/Desk2D/releases/%2e%2e/other',
      'https://desk2d.com:8443/dl/win-setup',
      'https://user@desk2d.com/dl/win-setup',
      'https://desk2d.com/dl/win-setup bad',
    ]) {
      expect(isAllowedUpdateUrl(bad), `should reject ${bad}`).toBe(false);
    }
  });

  it('sanitizes manifest URLs, enforces strict schemaVersion/status, and selects the right download per OS/bundle', () => {
    expect(parseVersionManifest({ ...SAMPLE_MANIFEST, schemaVersion: 2 })).toBeNull();
    expect(parseVersionManifest({ ...SAMPLE_MANIFEST, status: 'draft' })).toBeNull();

    const tampered = {
      ...SAMPLE_MANIFEST,
      changelogUrl: 'https://evil.example/phish',
      downloads: {
        ...SAMPLE_MANIFEST.downloads,
        windowsSetup: 'javascript:alert(1)',
      },
    };
    const parsed = parseVersionManifest(tampered)!;
    expect(parsed).not.toBeNull();
    expect(parsed.changelogUrl).toBe('https://desk2d.com/changelog/');
    expect(parsed.downloads.windowsSetup).toBeUndefined();

    const clean = parseVersionManifest(SAMPLE_MANIFEST)!;
    expect(selectManifestDownload(clean, 'windows', 'portable').url).toBe('https://desk2d.com/dl/win-portable');
    expect(selectManifestDownload(clean, 'windows', 'msi').url).toBe('https://desk2d.com/dl/win-msi');
    expect(selectManifestDownload(clean, 'windows', 'nsis').url).toBe('https://desk2d.com/dl/win-setup');
    expect(selectManifestDownload(clean, 'windows', 'windows').url).toBe('https://desk2d.com/dl/win-setup');
    expect(selectManifestDownload(clean, 'macos', 'macos').url).toBe('https://desk2d.com/dl/macos-dmg');
    expect(selectManifestDownload(clean, 'linux', 'deb').url).toBe('https://desk2d.com/dl/linux-deb');
    expect(selectManifestDownload(clean, 'linux', 'appimage').url).toBe('https://desk2d.com/dl/linux-appimage');
  });

  it('persists update mode and skipped version safely', () => {
    const store = makeMemoryStorage();
    // Automatic is the default everywhere and never depends on the statistics opt-in
    expect(getDefaultAppUpdateMode('web')).toBe('auto');
    expect(getDefaultAppUpdateMode('web', true)).toBe('auto');
    expect(getDefaultAppUpdateMode('tauri')).toBe('auto');
    expect(getDefaultAppUpdateMode('desktop-loopback')).toBe('auto');
    expect(resolveEffectiveAppUpdateMode('auto', false)).toBe('auto');
    expect(resolveEffectiveAppUpdateMode('auto', true)).toBe('auto');
    expect(resolveEffectiveAppUpdateMode('off', false)).toBe('off');
    expect(readAppUpdateMode('notify', store)).toBe('notify');
    expect(readAppUpdateMode(undefined, store)).toBe('auto');
    writeAppUpdateMode('auto', store);
    expect(store.getItem(APP_UPDATE_MODE_STORAGE_KEY)).toBe('auto');
    expect(readAppUpdateMode('notify', store)).toBe('auto');
    writeAppUpdateMode('off', store);
    expect(readAppUpdateMode('notify', store)).toBe('off');

    expect(readSkippedUpdateVersion(store)).toBeNull();
    writeSkippedUpdateVersion('1.0.0-beta.6', store);
    expect(readSkippedUpdateVersion(store)).toBe('1.0.0-beta.6');
  });

  it('migrates the v1 update mode once: notify without statistics consent becomes auto, explicit choices stay', () => {
    // v1 "notify" without consent was never a free choice (Automatic required statistics) -> auto
    const a = makeMemoryStorage();
    a.setItem(LEGACY_APP_UPDATE_MODE_STORAGE_KEY, 'notify');
    expect(readAppUpdateMode('auto', a)).toBe('auto');
    expect(a.getItem(APP_UPDATE_MODE_STORAGE_KEY)).toBe('auto');
    // Persisted: granting statistics later does not re-run the migration
    a.setItem(UPDATE_TELEMETRY_CONSENT_STORAGE_KEY, '1');
    expect(readAppUpdateMode('auto', a)).toBe('auto');

    // v1 "notify" WITH consent was an explicit "1-click / ask me first" choice -> kept
    const b = makeMemoryStorage();
    b.setItem(LEGACY_APP_UPDATE_MODE_STORAGE_KEY, 'notify');
    b.setItem(UPDATE_TELEMETRY_CONSENT_STORAGE_KEY, '1');
    expect(readAppUpdateMode('auto', b)).toBe('notify');

    // v1 "off" and "auto" are kept; no v1 value -> default
    const c = makeMemoryStorage();
    c.setItem(LEGACY_APP_UPDATE_MODE_STORAGE_KEY, 'off');
    expect(readAppUpdateMode('auto', c)).toBe('off');
    const d = makeMemoryStorage();
    d.setItem(LEGACY_APP_UPDATE_MODE_STORAGE_KEY, 'auto');
    expect(readAppUpdateMode('notify', d)).toBe('auto');
    expect(readAppUpdateMode('auto', makeMemoryStorage())).toBe('auto');

    // A v2 value always wins over v1
    const e = makeMemoryStorage();
    e.setItem(LEGACY_APP_UPDATE_MODE_STORAGE_KEY, 'off');
    e.setItem(APP_UPDATE_MODE_STORAGE_KEY, 'notify');
    expect(readAppUpdateMode('auto', e)).toBe('notify');
    expect(migrateLegacyAppUpdateMode(null, false)).toBeNull();
  });
});

describe('appUpdater coordinator across Web, Tauri & Portable runtimes', () => {
  beforeEach(() => {
    _resetAppUpdaterForTest();
    _resetSwUpdateForTest();
  });

  it('makes zero network requests on desktop-loopback until Portable launcher is confirmed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));
    const store = makeMemoryStorage();

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'desktop-loopback',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: 0,
    });

    await checkForAppUpdates({ manual: false });
    expect(fetchMock).not.toHaveBeenCalled();

    // Once the local Portable ZIP launcher confirms active, update check uses same-origin /__check-update
    notifyLoopbackLauncherAvailable(true);
    await vi.waitFor(() => {
      expect(getAppUpdateState().status).toBe('available');
    });
    expect(fetchMock).toHaveBeenCalledWith('/__check-update', expect.objectContaining({ method: 'GET' }));
    expect(getAppUpdateState().availableVersion).toBe('1.0.0-beta.6');
    expect(getAppUpdateState().releaseNotes?.downloadUrl).toBe('https://desk2d.com/dl/win-portable');
    expect(hasActionableAppUpdate(getAppUpdateState())).toBe(true);
  });

  it('supports native Tauri updater check, download, install, and auto-update safety guard', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('auto', store);

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'windows',
          currentVersion: '1.0.0-beta.5',
        };
      }
      if (cmd === 'check_desktop_update') {
        return {
          available: true,
          currentVersion: '1.0.0-beta.5',
          version: '1.0.0-beta.6',
          date: '2026-12-08',
          body: 'Signed release notes',
        };
      }
      if (cmd === 'download_desktop_update') {
        return { ok: true, version: '1.0.0-beta.6', bytes: 3200000 };
      }
      if (cmd === 'get_desktop_update_progress') {
        return { phase: 'downloading', downloaded: 1600000, total: 3200000, version: '1.0.0-beta.6', error: null };
      }
      if (cmd === 'install_desktop_update') {
        return null;
      }
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    // Simulate an open drawing with unsaved edits: auto-update MUST download in background but NEVER auto-restart!
    setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });

    await checkForAppUpdates({ manual: false });
    await vi.waitFor(() => {
      expect(getAppUpdateState().status).toBe('ready-to-restart');
    });

    expect(invoke).toHaveBeenCalledWith('download_desktop_update', { expectedVersion: '1.0.0-beta.6' });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('unsaved-work');
    expect(getAppUpdateState().updateSource).toBe('tauri-native');

    // Shared CAD Save Gate MUST block manual install while unsaved unless allowDiscardUnsaved is explicit!
    const blocked = await applyAppUpdate();
    expect(blocked).toEqual({ ok: false, action: 'blocked-unsaved' });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // Once user explicitly confirms discard (or saves), install proceeds without re-downloading
    const res = await applyAppUpdate({ allowDiscardUnsaved: true });
    expect(res).toEqual({ ok: true, action: 'installed' });
    expect(invoke).toHaveBeenCalledWith('install_desktop_update', {
      expectedVersion: '1.0.0-beta.6',
    });
  });

  it('auto-installs on Tauri when mode is auto and workspace is clean & empty', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('auto', store);

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.5',
          runningInstanceCount: 1,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'get_running_instance_count') return 1;
      if (cmd === 'check_desktop_update') {
        return {
          available: true,
          currentVersion: '1.0.0-beta.5',
          version: '1.0.0-beta.6',
          runningInstanceCount: 1,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'download_desktop_update') return { ok: true, version: '1.0.0-beta.6', bytes: 100 };
      if (cmd === 'install_desktop_update') return null;
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    await checkForAppUpdates({ manual: false });
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('install_desktop_update', {
        expectedVersion: '1.0.0-beta.6',
      });
    });
  });

  it('falls back cleanly to manifest download on Linux .deb or unsigned Tauri build and supports Skip Version', async () => {
    const store = makeMemoryStorage();
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: false,
          inAppSupported: false,
          platform: 'linux',
          arch: 'x86_64',
          bundleKind: 'deb',
          currentVersion: '1.0.0-beta.5',
        };
      }
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'linux',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    await checkForAppUpdates({ manual: false });
    expect(getAppUpdateState().status).toBe('available');
    expect(getAppUpdateState().updateSource).toBe('manifest-download');
    expect(getAppUpdateState().releaseNotes?.downloadUrl).toBe('https://desk2d.com/dl/linux-deb');

    // Skipping hides background notification until a newer version comes out, while manual check still reveals it
    skipAvailableAppUpdate();
    expect(getAppUpdateState().status).toBe('up-to-date');
    await checkForAppUpdates({ manual: false });
    expect(getAppUpdateState().status).toBe('up-to-date');

    await checkForAppUpdates({ manual: true });
    expect(getAppUpdateState().status).toBe('available');
  });

  it('still offers the update as a manual download when the native shell reports an unknown install kind (dev build)', async () => {
    // A Tauri binary without the bundler's bundle-type marker reports bundleKind `unknown` and
    // inAppSupported false (src-tauri bundle_kind_from_signals). It must never install in-app.
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return { configured: true, inAppSupported: false, platform: 'windows', arch: 'x64', bundleKind: 'unknown', currentVersion: '1.0.0-beta.5' };
      }
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));
    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: makeMemoryStorage(),
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    await checkForAppUpdates({ manual: true });
    expect(getAppUpdateState().bundleKind).toBe('unknown');
    expect(getAppUpdateState().status).toBe('available');
    expect(getAppUpdateState().updateSource).toBe('manifest-download');
    expect(getAppUpdateState().releaseNotes?.downloadUrl).toBe('https://desk2d.com/dl/win-setup');
    expect(invoke).not.toHaveBeenCalledWith('check_desktop_update');
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());
  });

  it('respects Off mode (blocks background checks, still allows explicit manual check)', async () => {
    const store = makeMemoryStorage();
    writeAppUpdateMode('off', store);
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'web',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });

    await checkForAppUpdates({ manual: false });
    expect(fetchMock).not.toHaveBeenCalled();

    await checkForAppUpdates({ manual: true });
    expect(fetchMock).toHaveBeenCalledWith('/version.json', expect.objectContaining({ method: 'GET' }));
    expect(getAppUpdateState().status).toBe('available');
  });

  it('syncs Web SW waiting update to topbar state and respects notify mode without auto-reloading', async () => {
    const store = makeMemoryStorage();
    const seen: string[] = [];
    const unsub = subscribeAppUpdate((s) => seen.push(s.status));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'web',
      storage: store,
      startupDelayMs: Infinity,
    });
    setAppUpdateMode('notify');
    syncSwUpdateToAppUpdater({ updateAvailable: true, dismissed: true });
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(seen.at(-1)).toBe('ready-to-restart');
    unsub();

    // Verify swUpdate itself honors 'notify' mode (does NOT post DESK2D_SKIP_WAITING even when clean)
    const waitingWorker = { state: 'installed', postMessage: vi.fn(), addEventListener: vi.fn() };
    const reg = { waiting: waitingWorker, installing: null, update: vi.fn().mockResolvedValue(undefined), addEventListener: vi.fn() };
    const sw = { controller: { state: 'activated' }, register: vi.fn().mockResolvedValue(reg), addEventListener: vi.fn() };
    const onReload = vi.fn();

    setSwUpdateHasUnsavedWork(false);
    setSwUpdateMode('notify');
    initServiceWorkerUpdates({ swContainer: sw as unknown as ServiceWorkerContainer, onReload });
    await Promise.resolve();
    await Promise.resolve();

    expect(waitingWorker.postMessage).not.toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);
    expect(onReload).not.toHaveBeenCalled();
    expect(getSwUpdateState().updateAvailable).toBe(true);
  });

  it('aborts native install handoff if drawing becomes dirty DURING download, and awaits onBeforeInstallFlush', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('notify', store);
    let flushCompleted = false;

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.5',
          runningInstanceCount: 1,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'get_running_instance_count') return 1;
      if (cmd === 'check_desktop_update') {
        return { available: true, currentVersion: '1.0.0-beta.5', version: '1.0.0-beta.6' };
      }
      if (cmd === 'download_desktop_update') {
        // User makes a CAD edit while download is in progress!
        setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
        return { ok: true, version: '1.0.0-beta.6', bytes: 2048 };
      }
      if (cmd === 'install_desktop_update') {
        // Flush MUST have completed before install IPC is invoked
        expect(flushCompleted).toBe(true);
        return null;
      }
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
      onBeforeInstallFlush: async () => {
        await Promise.resolve();
        flushCompleted = true;
      },
    });

    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    await checkForAppUpdates({ manual: true });
    expect(getAppUpdateState().status).toBe('available');

    // Starts clean, becomes dirty mid-download -> MUST NOT install!
    const aborted = await applyAppUpdate();
    expect(aborted).toEqual({ ok: false, action: 'blocked-unsaved' });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('unsaved-work');

    // Explicit discard confirmation proceeds without re-downloading and awaits autosave flush first
    const installed = await applyAppUpdate({ allowDiscardUnsaved: true });
    expect(installed).toEqual({ ok: true, action: 'installed' });
    expect(flushCompleted).toBe(true);
    expect(invoke).toHaveBeenCalledWith('install_desktop_update', {
      expectedVersion: '1.0.0-beta.6',
    });
  });

  it('hard-blocks native install for extra windows, RDS sessions, and failed probes, and unlocks cleanly on refresh', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('auto', store);

    let currentProbe = {
      totalCount: 2,
      sameSessionCount: 1,
      otherSessionCount: 1,
      probeFailed: false,
    };

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.5',
          runningInstanceCount: currentProbe.totalCount,
          sameSessionInstanceCount: currentProbe.sameSessionCount,
          otherSessionInstanceCount: currentProbe.otherSessionCount,
          instanceProbeFailed: currentProbe.probeFailed,
          otherInstancesRunning: true,
        };
      }
      if (cmd === 'get_running_instance_count') return currentProbe;
      if (cmd === 'check_desktop_update') {
        return {
          available: true,
          currentVersion: '1.0.0-beta.5',
          version: '1.0.0-beta.6',
          runningInstanceCount: currentProbe.totalCount,
          sameSessionInstanceCount: currentProbe.sameSessionCount,
          otherSessionInstanceCount: currentProbe.otherSessionCount,
          instanceProbeFailed: currentProbe.probeFailed,
          otherInstancesRunning: true,
        };
      }
      if (cmd === 'download_desktop_update') return { ok: true, version: '1.0.0-beta.6', bytes: 1024 };
      if (cmd === 'install_desktop_update') return null;
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    await checkForAppUpdates({ manual: false });
    await vi.waitFor(() => {
      expect(getAppUpdateState().status).toBe('ready-to-restart');
    });
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('other-sessions');
    expect(getAppUpdateState().otherSessionInstanceCount).toBe(1);
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // Hard-blocked while another RDS session is running
    expect(await applyAppUpdate()).toEqual({ ok: false, action: 'blocked-multi-instance' });

    // Failed process snapshot MUST also fail closed
    currentProbe = { totalCount: 0, sameSessionCount: 0, otherSessionCount: 0, probeFailed: true };
    expect(await applyAppUpdate()).toEqual({ ok: false, action: 'blocked-multi-instance' });
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('instance-probe-failed');
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // Once other sessions/windows close, refreshAppUpdateSafetyStatus() (and manual check) unlocks ready-to-restart immediately!
    currentProbe = { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false };
    await refreshAppUpdateSafetyStatus();
    expect(getAppUpdateState().otherInstancesRunning).toBe(false);
    expect(getAppUpdateState().status).toBe('ready-to-restart');

    const ok = await applyAppUpdate();
    expect(ok).toEqual({ ok: true, action: 'installed' });
    expect(invoke).toHaveBeenCalledWith('install_desktop_update', {
      expectedVersion: '1.0.0-beta.6',
    });
  });

  it('polls Portable ZIP loopback /__check-update through 202 Accepted with X-Free2dCad-Action header', async () => {
    const store = makeMemoryStorage();
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['X-Free2dCad-Action']).toBe('1');
      if (calls === 1) {
        return makeJsonResponse({ pending: true }, true, 202);
      }
      return makeJsonResponse(SAMPLE_MANIFEST, true, 200);
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'desktop-loopback',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: 0,
    });

    notifyLoopbackLauncherAvailable(true);
    await vi.waitFor(
      () => {
        expect(getAppUpdateState().status).toBe('available');
      },
      { timeout: 3000 },
    );
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(getAppUpdateState().releaseNotes?.downloadUrl).toBe('https://desk2d.com/dl/win-portable');
  });

  it('a timed-out manual web check ends in a check error', async () => {
    vi.useFakeTimers();
    try {
      initAppUpdater({
        currentVersion: '1.0.0-beta.5',
        runtime: 'web',
        storage: makeMemoryStorage(),
        fetchFn: (_, init) => new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
        }),
        startupDelayMs: Infinity,
      });
      const result = checkForAppUpdates({ manual: true });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toMatchObject({ status: 'error', errorPhase: 'check', errorCode: 'offline' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports honest offline error on manual check and separates manual checks from skipped background checks', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network offline'));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'web',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });

    // Manual offline check MUST report error (never falsely 'up-to-date')
    const offlineState = await checkForAppUpdates({ manual: true });
    expect(offlineState.status).toBe('error');
    expect(offlineState.errorPhase).toBe('check');
    expect(offlineState.errorCode).toBe('offline');

    // Manual check while a background check is in flight MUST NOT inherit background skip suppression
    writeSkippedUpdateVersion('1.0.0-beta.6', store);
    let resolveBg!: (res: Response) => void;
    const slowFetch = vi.fn(() => new Promise<Response>((resolve) => {
      resolveBg = resolve;
    }));

    _resetAppUpdaterForTest();
    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'web',
      storage: store,
      fetchFn: slowFetch as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });

    const bgPromise = checkForAppUpdates({ manual: false });
    const manualPromise = checkForAppUpdates({ manual: true });
    resolveBg(makeJsonResponse(SAMPLE_MANIFEST));
    await bgPromise;
    // Trigger resolution for the manual fetch call too
    resolveBg(makeJsonResponse(SAMPLE_MANIFEST));
    const manualRes = await manualPromise;
    expect(manualRes.status).toBe('available');
  });

  it('guards PWA controllerchange against mid-handoff dirty/off races, respects hasUserDrawingOpen, and recovers if reload is cancelled', async () => {
    const swListeners = new Map<string, Array<() => void>>();
    const waitingWorker = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
    };
    const reg = {
      waiting: waitingWorker as unknown as ServiceWorker | null,
      installing: null as unknown as ServiceWorker | null,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    };
    const sw = {
      controller: { state: 'activated' },
      register: vi.fn().mockResolvedValue(reg),
      addEventListener: vi.fn((evt: string, cb: () => void) => {
        const list = swListeners.get(evt) ?? [];
        list.push(cb);
        swListeners.set(evt, list);
      }),
    };
    const onReload = vi.fn();

    // 1) Clean non-empty user drawing open -> MUST NOT auto-reload even in auto mode
    setSwUpdateTelemetryConsent(true);
    setSwUpdateMode('auto');
    setSwUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
    initServiceWorkerUpdates({ swContainer: sw as unknown as ServiceWorkerContainer, onReload });
    await Promise.resolve();
    await Promise.resolve();
    expect(waitingWorker.postMessage).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();
    expect(getSwUpdateState().updateAvailable).toBe(true);

    // 2) Race: auto-reload posts SKIP_WAITING, then drawing becomes dirty BEFORE controllerchange fires -> MUST NOT reload!
    _resetSwUpdateForTest();
    swListeners.clear();
    waitingWorker.postMessage.mockClear();
    onReload.mockClear();
    reg.waiting = waitingWorker as unknown as ServiceWorker;
    setSwUpdateTelemetryConsent(true);
    setSwUpdateMode('auto');
    setSwUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    initServiceWorkerUpdates({ swContainer: sw as unknown as ServiceWorkerContainer, onReload });
    await Promise.resolve();
    await Promise.resolve();
    expect(waitingWorker.postMessage).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);

    // Drawing becomes dirty (and waiting worker becomes null as browser activates it) BEFORE controllerchange fires
    setSwUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
    reg.waiting = null;
    for (const cb of swListeners.get('controllerchange') ?? []) cb();
    expect(onReload).not.toHaveBeenCalled();
    expect(getSwUpdateState().updateAvailable).toBe(true);

    // User saves and clicks Reload later -> reloads directly without getting stuck waiting for SKIP_WAITING!
    setSwUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    expect(applyPendingSwUpdate({ allowReloadWithoutWaiting: false })).toBe(true);
    expect(onReload).toHaveBeenCalledTimes(1);

    // 3) Check that an installing (not yet installed) SW is NOT treated as ready to reload
    _resetSwUpdateForTest();
    swListeners.clear();
    onReload.mockClear();
    const installingWorker = { state: 'installing', postMessage: vi.fn(), addEventListener: vi.fn() };
    reg.waiting = null;
    reg.installing = installingWorker as unknown as ServiceWorker;
    setSwUpdateMode('notify');
    initServiceWorkerUpdates({ swContainer: sw as unknown as ServiceWorkerContainer, onReload });
    await Promise.resolve();
    await Promise.resolve();
    expect(applyPendingSwUpdate({ allowReloadWithoutWaiting: false })).toBe(false);
    expect(onReload).not.toHaveBeenCalled();

    // If installing transitions to installed during checkSwUpdateNow, it becomes waiting!
    installingWorker.addEventListener.mockImplementation((evt: string, cb: () => void) => {
      if (evt === 'statechange') {
        queueMicrotask(() => {
          installingWorker.state = 'installed';
          reg.waiting = installingWorker as unknown as ServiceWorker;
          reg.installing = null;
          cb();
        });
      }
    });
    const swRes = await checkSwUpdateNow();
    expect(swRes.waiting).toBe(true);
    expect(swRes.installing).toBe(false);
  });

  it('recovers from web installing state if beforeunload cancels the page reload AND succeeds on 2nd click', async () => {
    vi.useFakeTimers();
    try {
      const swListeners = new Map<string, Array<() => void>>();
      const reg = {
        waiting: null as unknown as ServiceWorker | null,
        installing: null,
        update: vi.fn().mockResolvedValue(undefined),
        addEventListener: vi.fn(),
      };
      const waitingWorker = {
        state: 'installed',
        postMessage: vi.fn(() => {
          // Simulate browser activating worker (reg.waiting becomes null) and firing controllerchange
          waitingWorker.state = 'activated';
          reg.waiting = null;
          for (const cb of swListeners.get('controllerchange') ?? []) cb();
        }),
        addEventListener: vi.fn(),
      };
      reg.waiting = waitingWorker as unknown as ServiceWorker;
      const sw = {
        controller: { state: 'activated' },
        register: vi.fn().mockResolvedValue(reg),
        addEventListener: vi.fn((evt: string, cb: () => void) => {
          const list = swListeners.get(evt) ?? [];
          list.push(cb);
          swListeners.set(evt, list);
        }),
      };
      // Reload is called, but user clicks "Stay" on browser beforeunload prompt so page stays alive!
      const onReload = vi.fn();
      const store = makeMemoryStorage();
      writeUpdateTelemetryConsent(true, store);

      setSwUpdateTelemetryConsent(true);
      setSwUpdateMode('notify');
      initServiceWorkerUpdates({ swContainer: sw as unknown as ServiceWorkerContainer, onReload });
      await Promise.resolve();
      await Promise.resolve();

      initAppUpdater({
        currentVersion: '1.0.0-beta.5',
        runtime: 'web',
        storage: store,
        startupDelayMs: Infinity,
      });
      setAppUpdateMode('notify');
      syncSwUpdateToAppUpdater({ updateAvailable: true, dismissed: false });

      const res1 = await applyAppUpdate();
      expect(res1).toEqual({ ok: true, action: 'reloaded' });
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(getAppUpdateState().status).toBe('installing');

      // After recovery window passes with page still alive, status MUST recover back to ready-to-restart
      await vi.advanceTimersByTimeAsync(2600);
      expect(getAppUpdateState().status).toBe('ready-to-restart');

      // Second click MUST trigger reload directly (even though reg.waiting is null & worker is already activated!)
      const res2 = await applyAppUpdate();
      expect(res2).toEqual({ ok: true, action: 'reloaded' });
      expect(onReload).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts native manual/auto install and PWA reload if drawing becomes dirty or mode flips to Off during flush or handoff', async () => {
    // 1) Native manual install: drawing becomes dirty DURING async onBeforeInstallFlush -> MUST abort!
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('notify', store);
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.5',
          runningInstanceCount: 1,
          sameSessionInstanceCount: 1,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'get_running_instance_count') {
        return { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false };
      }
      if (cmd === 'check_desktop_update') {
        return { available: true, currentVersion: '1.0.0-beta.5', version: '1.0.0-beta.6' };
      }
      if (cmd === 'download_desktop_update') return { ok: true, version: '1.0.0-beta.6', bytes: 512 };
      if (cmd === 'install_desktop_update') return null;
      return null;
    });
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
      onBeforeInstallFlush: async () => {
        await Promise.resolve();
        // User edits drawing while autosave flush is awaiting!
        setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
      },
    });
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    await checkForAppUpdates({ manual: true });
    const manualRes = await applyAppUpdate();
    expect(manualRes).toEqual({ ok: false, action: 'blocked-unsaved' });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());
    expect(getAppUpdateState().status).toBe('ready-to-restart');

    // 2) Native auto-install: user switches mode to 'off' during onBeforeInstallFlush -> MUST abort!
    _resetAppUpdaterForTest();
    invoke.mockClear();
    const store2 = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store2);
    writeAppUpdateMode('auto', store2);
    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store2,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
      onBeforeInstallFlush: async () => {
        await Promise.resolve();
        setAppUpdateMode('off');
      },
    });
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    await checkForAppUpdates({ manual: false });
    await vi.waitFor(() => {
      expect(getAppUpdateState().status).toBe('ready-to-restart');
    });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('mode-changed');

    // 3) PWA user-requested reload: drawing becomes dirty between SKIP_WAITING and controllerchange -> MUST NOT reload!
    _resetAppUpdaterForTest();
    _resetSwUpdateForTest();
    const swListeners = new Map<string, Array<() => void>>();
    const waitingWorker = { state: 'installed', postMessage: vi.fn(), addEventListener: vi.fn() };
    const reg = {
      waiting: waitingWorker as unknown as ServiceWorker | null,
      installing: null,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    };
    const sw = {
      controller: { state: 'activated' },
      register: vi.fn().mockResolvedValue(reg),
      addEventListener: vi.fn((evt: string, cb: () => void) => {
        const list = swListeners.get(evt) ?? [];
        list.push(cb);
        swListeners.set(evt, list);
      }),
    };
    const onReload = vi.fn();
    const webStore = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, webStore);
    setSwUpdateTelemetryConsent(true);
    setSwUpdateMode('notify');
    initServiceWorkerUpdates({ swContainer: sw as unknown as ServiceWorkerContainer, onReload });
    await Promise.resolve();
    await Promise.resolve();

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'web',
      storage: webStore,
      startupDelayMs: Infinity,
    });
    setAppUpdateMode('notify');
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    syncSwUpdateToAppUpdater({ updateAvailable: true, dismissed: false });

    const pwaRes = await applyAppUpdate();
    expect(pwaRes).toEqual({ ok: true, action: 'reloaded' });
    expect(waitingWorker.postMessage).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);

    // Drawing becomes dirty BEFORE controllerchange arrives (no discard consent was given!)
    setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
    reg.waiting = null;
    for (const cb of swListeners.get('controllerchange') ?? []) cb();
    expect(onReload).not.toHaveBeenCalled();
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('unsaved-work');
  });

  it('hydrates Web PWA release notes even when SW waiting arrives first, and syncs SW upgrades on Portable ZIP loopback', async () => {
    // 1) Web PWA: SW waiting arrives BEFORE /version.json -> checkForAppUpdates still hydrates notes & version!
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));
    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'web',
      storage: makeMemoryStorage(),
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });
    setAppUpdateMode('notify');
    syncSwUpdateToAppUpdater({ updateAvailable: true, dismissed: false });
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(getAppUpdateState().releaseNotes).toBeNull();

    await checkForAppUpdates({ manual: false });
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(getAppUpdateState().availableVersion).toBe('1.0.0-beta.6');
    expect(getAppUpdateState().releaseNotes?.headlineEn).toContain('In-app updater');

    // 2) Portable ZIP (desktop-loopback): unzipping a newer build triggers waiting SW -> MUST surface ready-to-restart!
    _resetAppUpdaterForTest();
    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'desktop-loopback',
      platform: 'windows',
      storage: makeMemoryStorage(),
      fetchFn: fetchMock as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });
    setAppUpdateMode('notify');
    syncSwUpdateToAppUpdater({ updateAvailable: true, dismissed: false });
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(getAppUpdateState().updateSource).toBe('sw');
  });

  it('aborts native manual install if drawing becomes dirty during the final post-flush instance probe IPC', async () => {
    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('notify', store);
    let probeCalls = 0;

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.5',
          runningInstanceCount: 1,
          sameSessionInstanceCount: 1,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'get_running_instance_count') {
        probeCalls += 1;
        // On the 2nd (post-flush) probe, user makes a CAD edit while IPC is awaiting!
        if (probeCalls >= 2) {
          setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
        }
        return { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false };
      }
      if (cmd === 'check_desktop_update') {
        return { available: true, currentVersion: '1.0.0-beta.5', version: '1.0.0-beta.6' };
      }
      if (cmd === 'download_desktop_update') return { ok: true, version: '1.0.0-beta.6', bytes: 512 };
      if (cmd === 'install_desktop_update') return null;
      return null;
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST)) as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
    await checkForAppUpdates({ manual: true });

    const res = await applyAppUpdate();
    expect(res).toEqual({ ok: false, action: 'blocked-unsaved' });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());
    expect(getAppUpdateState().status).toBe('ready-to-restart');
  });

  it('downgrades cleanly to manual download fallback if Rust reports WIX_INSTALL_CONFLICT or INSTALL_SCOPE_MISMATCH', async () => {
    for (const errCode of ['WIX_INSTALL_CONFLICT', 'INSTALL_SCOPE_MISMATCH']) {
      _resetAppUpdaterForTest();
      const store = makeMemoryStorage();
      writeUpdateTelemetryConsent(true, store);
      writeAppUpdateMode('notify', store);

      const invoke = vi.fn(async (cmd: string) => {
        if (cmd === 'get_updater_capabilities') {
          return {
            configured: true,
            inAppSupported: true,
            platform: 'windows',
            arch: 'x86_64',
            bundleKind: 'nsis',
            currentVersion: '1.0.0-beta.5',
            runningInstanceCount: 1,
            sameSessionInstanceCount: 1,
            otherSessionInstanceCount: 0,
            instanceProbeFailed: false,
            otherInstancesRunning: false,
          };
        }
        if (cmd === 'get_running_instance_count') {
          return { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false };
        }
        if (cmd === 'check_desktop_update') {
          return { available: true, currentVersion: '1.0.0-beta.5', version: '1.0.0-beta.6' };
        }
        if (cmd === 'download_desktop_update') return { ok: true, version: '1.0.0-beta.6', bytes: 512 };
        if (cmd === 'install_desktop_update') throw new Error(errCode);
        return null;
      });

      initAppUpdater({
        currentVersion: '1.0.0-beta.5',
        runtime: 'tauri',
        platform: 'windows',
        storage: store,
        fetchFn: vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST)) as unknown as typeof fetch,
        tauriInvoke: invoke,
        startupDelayMs: Infinity,
      });

      setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: false });
      await checkForAppUpdates({ manual: true });
      expect(getAppUpdateState().updateSource).toBe('tauri-native');

      const res = await applyAppUpdate();
      expect(res.ok).toBe(false);
      expect(getAppUpdateState().nativeInstallSupported).toBe(false);
      expect(getAppUpdateState().updateSource).toBe('manifest-download');
      expect(getAppUpdateState().status).toBe('available');
    }
  });

  it('wipes usage analytics keys before persisting opt-out so disabling telemetry succeeds even when localStorage is at quota', () => {
    const backing = new Map<string, string>();
    const MAX_KEYS = 2;
    const quotaStore = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        if (!backing.has(k) && backing.size >= MAX_KEYS) {
          throw new Error('QuotaExceededError');
        }
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    // Fill storage to exact quota with usage summary spill/log keys before opting out
    backing.set('desk2d_usage_spill_v1_tab1_2026-12-09', '[{"day":"2026-12-09"}]');
    backing.set('desk2d_usage_log_v1_tab1_1', '{"kind":"drain"}');

    initAppUpdater({
      currentVersion: '1.0.0-beta.8',
      runtime: 'web',
      storage: quotaStore,
      fetchFn: vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST)) as unknown as typeof fetch,
      startupDelayMs: Infinity,
    });

    const saved = setAppUsageCounterEnabled(false);
    expect(saved).toBe(false);
    // Opt-out flag MUST be durably persisted in storage (surviving reload) because spill/log keys were wiped first
    expect(backing.get('desk2d_usage_counter_enabled_v1')).toBe('0');
    expect(backing.has('desk2d_usage_spill_v1_tab1_2026-12-09')).toBe(false);
    expect(backing.has('desk2d_usage_log_v1_tab1_1')).toBe(false);
  });

  it('validates Microsoft Store URLs strictly and routes MSIX builds through Microsoft Store instead of NSIS', async () => {
    expect(isAllowedUpdateUrl(DESK2D_MS_STORE_APP_URL)).toBe(true);
    expect(isAllowedUpdateUrl(DESK2D_MS_STORE_WEB_URL)).toBe(true);
    expect(isAllowedUpdateUrl(`${DESK2D_MS_STORE_WEB_URL}?hl=da-dk`)).toBe(true);
    expect(isAllowedUpdateUrl('ms-windows-store://pdp/?productid=9OTHERAPP000')).toBe(false);
    expect(isAllowedUpdateUrl('ms-windows-store://pdp/?productid=9PDX50LBDZB5&extra=1')).toBe(false);
    expect(isAllowedUpdateUrl('https://apps.microsoft.com/detail/9OTHERAPP000')).toBe(false);
    expect(isAllowedUpdateUrl('https://apps.microsoft.com/store/apps')).toBe(false);

    const parsed = parseVersionManifest(SAMPLE_MANIFEST);
    expect(parsed).not.toBeNull();
    const storeDl = selectManifestDownload(parsed!, 'windows', 'msix');
    expect(storeDl.url).toBe(DESK2D_MS_STORE_APP_URL);
    expect(storeDl.labelEn).toContain('Microsoft Store');
    expect(storeDl.labelDa).toContain('Microsoft Store');

    const store = makeMemoryStorage();
    writeUpdateTelemetryConsent(true, store);
    writeAppUpdateMode('auto', store);

    let failProtocolOnce = true;
    const openedUrls: string[] = [];
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: false,
          platform: 'windows',
          arch: 'x86_64',
          bundleKind: 'msix',
          currentVersion: '1.0.0-beta.5',
          runningInstanceCount: 1,
          sameSessionInstanceCount: 1,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'get_running_instance_count') {
        return { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false };
      }
      if (cmd === 'open_external_url') {
        const url = String(args?.url ?? '');
        openedUrls.push(url);
        if (url === DESK2D_MS_STORE_APP_URL && failProtocolOnce) {
          failProtocolOnce = false;
          throw new Error('protocol unavailable');
        }
        return true;
      }
      return null;
    });

    const fetchManifest = vi.fn().mockResolvedValue(makeJsonResponse(SAMPLE_MANIFEST));
    initAppUpdater({
      currentVersion: '1.0.0-beta.5',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: fetchManifest as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    const state = await checkForAppUpdates({ manual: true });
    expect(state.bundleKind).toBe('msix');
    expect(state.nativeInstallSupported).toBe(false);
    // An unexpected Store reply must not send the user to the website manifest.
    expect(fetchManifest).not.toHaveBeenCalled();
    expect(state.updateSource).toBe('store');
    expect(state.status).toBe('error');
    expect(state.error).toBe('STORE_UNAVAILABLE');
    expect(invoke).not.toHaveBeenCalledWith('check_desktop_update', expect.anything());
    expect(invoke).not.toHaveBeenCalledWith('download_desktop_update', expect.anything());
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // First manual download call attempts native Store protocol, then falls back cleanly to Store web PDP
    const openedFallback = await openManualAppUpdateDownload();
    expect(openedFallback).toEqual({ ok: true, action: 'opened-download' });
    expect(openedUrls).toEqual([DESK2D_MS_STORE_APP_URL, DESK2D_MS_STORE_WEB_URL]);

    // Subsequent Store launch succeeds directly via ms-windows-store:// protocol
    openedUrls.length = 0;
    const openedDirect = await openAllowedUpdateUrl(DESK2D_MS_STORE_APP_URL);
    expect(openedDirect).toBe(true);
    expect(openedUrls).toEqual([DESK2D_MS_STORE_APP_URL]);
  });

  it('resolves the Microsoft Store (MSIX) install type at startup, before any update check (D2D-20261211-E87B9C)', async () => {
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return { configured: false, inAppSupported: false, platform: 'windows', arch: 'x64', bundleKind: 'msix', currentVersion: '1.0.0-beta.11' };
      }
      return null;
    });
    const fetchMock = vi.fn();
    initAppUpdater({
      currentVersion: '1.0.0-beta.11',
      runtime: 'tauri',
      platform: 'windows',
      storage: null,
      fetchFn: fetchMock as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });
    await vi.waitFor(() => {
      expect(getAppUpdateState().bundleKind).toBe('msix');
    });
    // Local IPC only: no manifest fetch and no telemetry before the user (or the timer) checks.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith('check_desktop_update');
  });

  it('marks an MSI install as manual-download only at startup, so Settings never offers Automatic (user-test R1)', async () => {
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return { configured: true, inAppSupported: false, platform: 'windows', arch: 'x64', bundleKind: 'msi', currentVersion: '1.0.0-beta.11' };
      }
      return null;
    });
    initAppUpdater({
      currentVersion: '1.0.0-beta.11',
      runtime: 'tauri',
      platform: 'windows',
      storage: null,
      fetchFn: vi.fn() as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });
    await vi.waitFor(() => {
      expect(getAppUpdateState().bundleKind).toBe('msi');
    });
    expect(getAppUpdateState().nativeInstallSupported).toBe(false);
    expect(getAppUpdateState().nativeUpdaterConfigured).toBe(true);
  });

  it('top-bar Restart button installs directly when staged and safe, and falls back to the dialog when blocked', async () => {
    const store = makeMemoryStorage();
    let runningCount = 1;
    let installCalls = 0;

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.16',
          runningInstanceCount: runningCount,
          sameSessionInstanceCount: runningCount,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: runningCount > 1,
        };
      }
      if (cmd === 'check_desktop_update') {
        return {
          available: true,
          currentVersion: '1.0.0-beta.16',
          version: '1.0.0-beta.17',
          runningInstanceCount: runningCount,
          sameSessionInstanceCount: runningCount,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: runningCount > 1,
        };
      }
      if (cmd === 'download_desktop_update') {
        return { ok: true, version: '1.0.0-beta.17', bytes: 1024 };
      }
      if (cmd === 'get_running_instance_count') {
        return {
          totalCount: runningCount,
          sameSessionCount: runningCount,
          otherSessionCount: 0,
          probeFailed: false,
        };
      }
      if (cmd === 'set_desktop_update_install_on_exit') {
        return true;
      }
      if (cmd === 'install_desktop_update') {
        installCalls += 1;
        return null;
      }
      return null;
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.16',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: vi.fn().mockResolvedValue(makeJsonResponse({ ...SAMPLE_MANIFEST, version: '1.0.0-beta.17' })) as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });

    // Open saved drawing defers automatic restart to ready-to-restart + install-on-exit.
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
    await checkForAppUpdates({ manual: false });
    await vi.waitFor(() => {
      expect(getAppUpdateState().status).toBe('ready-to-restart');
    });
    expect(canDirectRestartAppUpdate(getAppUpdateState())).toBe(true);

    // 1) Unsaved edits -> opens dialog (Save Gate) without installing
    const openDialog = vi.fn();
    setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog: openDialog })).toBe('opened-dialog');
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(installCalls).toBe(0);

    // 2) Another instance from the same install -> opens dialog without installing
    openDialog.mockClear();
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
    runningCount = 2;
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog: openDialog })).toBe('opened-dialog');
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(installCalls).toBe(0);

    // 3) All clear (saved drawing, single instance) -> installs & restarts directly without opening the dialog!
    openDialog.mockClear();
    runningCount = 1;
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog: openDialog })).toBe('direct-applied');
    expect(openDialog).not.toHaveBeenCalled();
    expect(installCalls).toBe(1);

    // 4) While installing -> ignores repeat clicks without opening the dialog
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog: openDialog })).toBe('busy');
    expect(openDialog).not.toHaveBeenCalled();
  });

  it('top-bar Update button opens the dialog when an update is only available (not yet downloaded)', async () => {
    const store = makeMemoryStorage();
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return {
          configured: true,
          inAppSupported: true,
          platform: 'windows',
          arch: 'x64',
          bundleKind: 'nsis',
          currentVersion: '1.0.0-beta.16',
          runningInstanceCount: 1,
          sameSessionInstanceCount: 1,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: false,
        };
      }
      if (cmd === 'check_desktop_update') {
        return {
          available: true,
          currentVersion: '1.0.0-beta.16',
          version: '1.0.0-beta.17',
          runningInstanceCount: 1,
          sameSessionInstanceCount: 1,
          otherSessionInstanceCount: 0,
          instanceProbeFailed: false,
          otherInstancesRunning: false,
        };
      }
      return null;
    });

    initAppUpdater({
      currentVersion: '1.0.0-beta.16',
      runtime: 'tauri',
      platform: 'windows',
      storage: store,
      fetchFn: vi.fn().mockResolvedValue(makeJsonResponse({ ...SAMPLE_MANIFEST, version: '1.0.0-beta.17' })) as unknown as typeof fetch,
      tauriInvoke: invoke,
      startupDelayMs: Infinity,
    });
    setAppUpdateMode('notify');
    await checkForAppUpdates({ manual: false });
    expect(getAppUpdateState().status).toBe('available');
    expect(canDirectRestartAppUpdate(getAppUpdateState())).toBe(false);

    const openDialog = vi.fn();
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog: openDialog })).toBe('opened-dialog');
    expect(openDialog).toHaveBeenCalledTimes(1);
  });
});
