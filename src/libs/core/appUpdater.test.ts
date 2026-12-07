import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetAppUpdaterForTest,
  applyAppUpdate,
  checkForAppUpdates,
  compareSemver,
  getAppUpdateState,
  hasActionableAppUpdate,
  initAppUpdater,
  isAllowedUpdateUrl,
  isNewerVersion,
  notifyLoopbackLauncherAvailable,
  parseSemver,
  parseVersionManifest,
  selectManifestDownload,
  setAppUpdateMode,
  setAppUpdateSafetyContext,
  skipAvailableAppUpdate,
  subscribeAppUpdate,
  syncSwUpdateToAppUpdater,
} from './appUpdater';
import {
  _resetSwUpdateForTest,
  getSwUpdateState,
  initServiceWorkerUpdates,
  setSwUpdateHasUnsavedWork,
  setSwUpdateMode,
  SW_SKIP_WAITING_MESSAGE,
} from './swUpdate';
import {
  APP_UPDATE_MODE_STORAGE_KEY,
  getDefaultAppUpdateMode,
  PreferenceStorageLike,
  readAppUpdateMode,
  readSkippedUpdateVersion,
  writeAppUpdateMode,
  writeSkippedUpdateVersion,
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
    expect(parseSemver('v1.0.0-beta.5')).toEqual({ major: 1, minor: 0, patch: 0, prerelease: ['beta', 5] });
    expect(parseSemver('not-a-version')).toBeNull();
    expect(compareSemver('1.0.0-beta.5', '1.0.0-beta.6')).toBe(-1);
    expect(compareSemver('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1);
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
      'https://desk2d.com:8443/dl/win-setup',
      'https://user@desk2d.com/dl/win-setup',
      'https://desk2d.com/dl/win-setup bad',
    ]) {
      expect(isAllowedUpdateUrl(bad), `should reject ${bad}`).toBe(false);
    }
  });

  it('sanitizes manifest URLs and selects the right download per OS/bundle', () => {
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
    expect(selectManifestDownload(clean, 'windows', 'windows').url).toBe('https://desk2d.com/dl/win-setup');
    expect(selectManifestDownload(clean, 'macos', 'macos').url).toBe('https://desk2d.com/dl/macos-dmg');
    expect(selectManifestDownload(clean, 'linux', 'deb').url).toBe('https://desk2d.com/dl/linux-deb');
    expect(selectManifestDownload(clean, 'linux', 'appimage').url).toBe('https://desk2d.com/dl/linux-appimage');
  });

  it('persists update mode and skipped version safely', () => {
    const store = makeMemoryStorage();
    expect(getDefaultAppUpdateMode('web')).toBe('auto');
    expect(getDefaultAppUpdateMode('tauri')).toBe('notify');
    expect(readAppUpdateMode('notify', store)).toBe('notify');
    writeAppUpdateMode('auto', store);
    expect(store.getItem(APP_UPDATE_MODE_STORAGE_KEY)).toBe('auto');
    expect(readAppUpdateMode('notify', store)).toBe('auto');
    writeAppUpdateMode('off', store);
    expect(readAppUpdateMode('notify', store)).toBe('off');

    expect(readSkippedUpdateVersion(store)).toBeNull();
    writeSkippedUpdateVersion('1.0.0-beta.6', store);
    expect(readSkippedUpdateVersion(store)).toBe('1.0.0-beta.6');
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
      startupDelayMs: Infinity,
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

    expect(invoke).toHaveBeenCalledWith('download_desktop_update');
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update');
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('unsaved-work');
    expect(getAppUpdateState().updateSource).toBe('tauri-native');

    // User clicks "Restart to Finish Update" -> installs immediately without re-downloading
    const res = await applyAppUpdate();
    expect(res).toEqual({ ok: true, action: 'installed' });
    expect(invoke).toHaveBeenCalledWith('install_desktop_update');
  });

  it('auto-installs on Tauri when mode is auto and workspace is clean & empty', async () => {
    const store = makeMemoryStorage();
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
        return { available: true, currentVersion: '1.0.0-beta.5', version: '1.0.0-beta.6' };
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
      expect(invoke).toHaveBeenCalledWith('install_desktop_update');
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
});
