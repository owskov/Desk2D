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
  applyPendingSwUpdate,
  checkSwUpdateNow,
  getSwUpdateState,
  initServiceWorkerUpdates,
  setSwUpdateHasUnsavedWork,
  setSwUpdateMode,
  setSwUpdateSafetyContext,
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
    // Strict SemVer 2.0.0: reject leading zeros on core or numeric prerelease identifiers
    expect(parseSemver('01.0.0')).toBeNull();
    expect(parseSemver('1.00.0')).toBeNull();
    expect(parseSemver('1.0.0-01')).toBeNull();
    expect(parseSemver('1.0.0-beta.01')).toBeNull();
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
      allowMultipleInstances: false,
    });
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
        allowMultipleInstances: false,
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
      allowMultipleInstances: false,
    });
  });

  it('blocks auto-install and manual install when another Desk2D instance is running unless explicitly confirmed', async () => {
    const store = makeMemoryStorage();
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
          runningInstanceCount: 2,
          otherInstancesRunning: true,
        };
      }
      if (cmd === 'get_running_instance_count') return 2;
      if (cmd === 'check_desktop_update') {
        return {
          available: true,
          currentVersion: '1.0.0-beta.5',
          version: '1.0.0-beta.6',
          runningInstanceCount: 2,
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
    expect(getAppUpdateState().autoUpdateDeferredReason).toBe('other-instances');
    expect(getAppUpdateState().runningInstanceCount).toBe(2);
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // Manual apply without allowMultipleInstances is blocked
    const blocked = await applyAppUpdate();
    expect(blocked).toEqual({ ok: false, action: 'blocked-multi-instance' });
    expect(invoke).not.toHaveBeenCalledWith('install_desktop_update', expect.anything());

    // Explicit multi-instance confirmation proceeds
    const ok = await applyAppUpdate({ allowMultipleInstances: true });
    expect(ok).toEqual({ ok: true, action: 'installed' });
    expect(invoke).toHaveBeenCalledWith('install_desktop_update', {
      expectedVersion: '1.0.0-beta.6',
      allowMultipleInstances: true,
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

  it('recovers from web installing state if beforeunload cancels the page reload', async () => {
    vi.useFakeTimers();
    try {
      const swListeners = new Map<string, Array<() => void>>();
      const waitingWorker = {
        state: 'installed',
        postMessage: vi.fn(() => {
          // Simulate browser activating worker and firing controllerchange
          for (const cb of swListeners.get('controllerchange') ?? []) cb();
        }),
        addEventListener: vi.fn(),
      };
      const reg = {
        waiting: waitingWorker as unknown as ServiceWorker,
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
      // Reload is called, but user clicks "Stay" on browser beforeunload prompt so page stays alive!
      const onReload = vi.fn();
      const store = makeMemoryStorage();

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

      const res = await applyAppUpdate();
      expect(res).toEqual({ ok: true, action: 'reloaded' });
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(getAppUpdateState().status).toBe('installing');

      // After recovery window passes with page still alive, status MUST recover back to ready-to-restart
      await vi.advanceTimersByTimeAsync(2600);
      expect(getAppUpdateState().status).toBe('ready-to-restart');
    } finally {
      vi.useRealTimers();
    }
  });
});
