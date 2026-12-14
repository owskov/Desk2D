import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  _resetAppUpdaterForTest, applyAppUpdate, checkForAppUpdates,
  getAppUpdateState, initAppUpdater, setAppUpdateMode, setAppUpdateSafetyContext,
  triggerRibbonAppUpdateAction, canDirectRestartAppUpdate,
} from './appUpdater';
import { APP_UPDATE_MODE_STORAGE_KEY, type AppUpdateMode } from './appPreferences';
import { storeGuidance, updateSupportText } from './updateSupport';

function host(mode: AppUpdateMode, settings: {
  answer?: (action: string) => unknown;
  flush?: () => Promise<void>;
  store?: Map<string, string>;
  version?: string;
} = {}) {
  const values = settings.store ?? new Map<string, string>();
  values.set(APP_UPDATE_MODE_STORAGE_KEY, mode);
  const version = settings.version ?? '1.0.0-beta.16';
  const actions: string[] = [];
  const probe = { totalCount: 1, sameSessionCount: 1, otherSessionCount: 0, probeFailed: false };
  const fetchFn = vi.fn();
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'get_updater_capabilities') return { bundleKind: 'msix', currentVersion: version,
      platform: 'windows', windowsBuild: 26100, telemetryDisabledByEnv: true, runningInstanceCount: 1 };
    if (cmd === 'get_running_instance_count') return probe;
    if (cmd === 'store_install_on_close') return;
    if (cmd === 'store_update') {
      const action = String(args?.action);
      actions.push(action);
      return settings.answer?.(action) ?? (action === 'check' ? 'available' : action.startsWith('install') ? 'submitted' : 'ready');
    }
    throw new Error('Unexpected command ' + cmd);
  });
  initAppUpdater({ currentVersion: version, runtime: 'tauri', platform: 'windows', startupDelayMs: Infinity,
    storage: { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) },
    fetchFn, tauriInvoke: invoke, onBeforeInstallFlush: settings.flush });
  return { actions, probe, fetchFn, invoke, values };
}

afterEach(() => _resetAppUpdaterForTest());

describe('Microsoft Store update channel', () => {
  it('installs a staged update directly from the ribbon only after the save gate', async () => {
    const { actions } = host('auto');
    await checkForAppUpdates();
    const openUpdateDialog = vi.fn();
    setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog })).toBe('opened-dialog');
    expect(actions).toEqual(['check', 'prefetch']);
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
    expect(await triggerRibbonAppUpdateAction({ openUpdateDialog })).toBe('direct-applied');
    expect(openUpdateDialog).toHaveBeenCalledTimes(1);
    expect(actions).toEqual(['check', 'prefetch', 'install']);
    expect(getAppUpdateState().storeReceipt).toBe('submitted');
  });
  it('does not request a restart for install on close', async () => {
    const { actions } = host('auto');
    await checkForAppUpdates();
    expect(getAppUpdateState().installOnExitArmed).toBe(true);
    expect(canDirectRestartAppUpdate(getAppUpdateState())).toBe(true);
    await applyAppUpdate({storeOnClose: true});
    expect(actions).toEqual(['check', 'prefetch', 'installOnClose']);
  });
  it('uses the Store rollout, even if a newer EXE might exist', async () => {
    const { actions, fetchFn } = host('auto', { answer: () => 'current' });
    expect((await checkForAppUpdates()).status).toBe('up-to-date');
    expect(actions).toEqual(['check']);
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('leaves automatic downloads interactive when the Store requires permission', async () => {
    const { actions } = host('auto', { answer: a => a === 'prefetch' ? 'interactive' : undefined });
    expect((await checkForAppUpdates()).status).toBe('available');
    expect(actions).toEqual(['check', 'prefetch']);
    expect(await applyAppUpdate()).toMatchObject({ ok: true, action: 'submitted' });
    expect(actions).toEqual(['check', 'prefetch', 'download', 'install']);
  });
  it('honors manual mode and does not infer a Store version from the website', async () => {
    const { actions } = host('off');
    await checkForAppUpdates();
    expect(actions).toEqual([]);
    const s = await checkForAppUpdates({ manual: true });
    expect(s).toMatchObject({ status: 'available', availableVersion: null, updateSource: 'store' });
    expect(actions).toEqual(['check']);
  });
  it.each(['notify', 'off'] as const)('disarms on switching to %s and ignores stale close events', async mode => {
    const { actions, invoke } = host('auto');
    expect((await checkForAppUpdates()).status).toBe('ready-to-restart');
    expect(actions).toEqual(['check', 'prefetch']);
    expect(invoke).toHaveBeenCalledWith('store_install_on_close', { armed: true });
    expect(getAppUpdateState().installOnExitArmed).toBe(true);
    setAppUpdateMode(mode);
    await Promise.resolve();
    expect(invoke).toHaveBeenLastCalledWith('store_install_on_close', { armed: false });
    expect(getAppUpdateState().installOnExitArmed).toBe(false);
    expect((await applyAppUpdate({ storeOnClose: true })).ok).toBe(false);
    expect(actions).toEqual(['check', 'prefetch']);
    setAppUpdateMode('auto');
    await Promise.resolve();
    expect(getAppUpdateState().installOnExitArmed).toBe(true);
  });
  it('respects a mode change during a background download', async () => {
    const { invoke } = host('auto', { answer: action => {
      if (action === 'prefetch') setAppUpdateMode('notify');
    } });
    expect((await checkForAppUpdates()).status).toBe('ready-to-restart');
    expect(invoke).not.toHaveBeenCalledWith('store_install_on_close', { armed: true });
  });
  it('consumes close once and never discards unsaved work', async () => {
    const { actions } = host('auto');
    await checkForAppUpdates();
    setAppUpdateSafetyContext({ hasUnsavedWork: true, hasUserDrawingOpen: true });
    expect((await applyAppUpdate({ storeOnClose: true })).action).toBe('blocked-unsaved');
    expect(getAppUpdateState().installOnExitArmed).toBe(false);
    setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
    expect((await applyAppUpdate({ storeOnClose: true })).ok).toBe(false);
    expect(actions).toEqual(['check', 'prefetch']);
    expect((await applyAppUpdate()).ok).toBe(true);
    expect(actions.at(-1)).toBe('install');
  });
  it('blocks before download and after flush, including requests to discard', async () => {
    const dirty = (value: boolean) => setAppUpdateSafetyContext({ hasUnsavedWork: value, hasUserDrawingOpen: true });
    const { actions } = host('notify', { flush: async () => dirty(true) });
    await checkForAppUpdates();
    dirty(true);
    expect((await applyAppUpdate({ allowDiscardUnsaved: true })).action).toBe('blocked-unsaved');
    expect(actions).toEqual(['check']);
    dirty(false);
    expect((await applyAppUpdate()).action).toBe('blocked-unsaved');
    expect(actions).toEqual(['check', 'download']);
  });
  it.each([{ totalCount: 2 }, { otherSessionCount: 1 }, { probeFailed: true }])('preserves staged data when blocked by %j', async reason => {
    const { actions, probe } = host('auto');
    await checkForAppUpdates();
    Object.assign(probe, reason);
    expect((await applyAppUpdate()).action).toBe('blocked-multi-instance');
    expect(getAppUpdateState().status).toBe('ready-to-restart');
    expect(actions).toEqual(['check', 'prefetch']);
  });
  it.each([['1.0.0-beta.17', 'verified'], ['1.0.0-beta.16', 'unchanged']])('verifies at next startup %s', async (version, result) => {
    const { values } = host('notify');
    await checkForAppUpdates();
    await applyAppUpdate();
    expect(getAppUpdateState().storeReceipt).toBe('submitted');
    _resetAppUpdaterForTest();
    host('off', { store: values, version });
    await Promise.resolve();
    expect(getAppUpdateState().storeReceipt).toBe(result);
  });
  it.each(['check','download','install'])('exposes a sanitized, reviewable failure at %s', async phase => {
    host('notify', { answer: a => { if (a === phase) throw '0x80070005'; } });
    await checkForAppUpdates();
    if (phase !== 'check') await applyAppUpdate();
    const s = getAppUpdateState();
    expect(s).toMatchObject({ status: 'error', errorPhase: phase, error: '0x80070005' });
    expect(storeGuidance(s.error, true)).toContain('Adgang');
    expect(updateSupportText(s)).toContain('0x80070005');
    expect(updateSupportText({ ...s, currentVersion: 'private', error: 'secret', bundleKind: 'personal' }))
      .not.toMatch(/secret|private|personal/);
  });
  it('does not expose arbitrary host errors', async () => {
    host('auto', { answer: () => { throw new Error('untrusted path'); } });
    expect((await checkForAppUpdates()).error).toBe('STORE_UNAVAILABLE');
  });
});
