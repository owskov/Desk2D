import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetSwUpdateForTest,
  applyPendingSwUpdate,
  dismissSwUpdateBanner,
  getSwUpdateMode,
  getSwUpdateState,
  initServiceWorkerUpdates,
  setSwUpdateHasUnsavedWork,
  setSwUpdateMode,
  setSwUpdateTelemetryConsent,
  subscribeSwUpdate,
  SW_SKIP_WAITING_MESSAGE,
} from './swUpdate';

class FakeEventTarget {
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  dispatch(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
}

function makeFakeSwEnv(initialController: boolean) {
  const containerTarget = new FakeEventTarget();
  const regTarget = new FakeEventTarget();
  const workerTarget = new FakeEventTarget();

  const waitingWorker = {
    state: 'installed',
    postMessage: vi.fn(),
    addEventListener: workerTarget.addEventListener.bind(workerTarget),
  };

  const registration = {
    waiting: null as unknown,
    installing: null as unknown,
    update: vi.fn().mockResolvedValue(undefined),
    addEventListener: regTarget.addEventListener.bind(regTarget),
  };

  const swContainer = {
    controller: initialController ? ({ state: 'activated' } as unknown) : null,
    register: vi.fn().mockResolvedValue(registration),
    addEventListener: containerTarget.addEventListener.bind(containerTarget),
  };

  return {
    containerTarget,
    regTarget,
    workerTarget,
    waitingWorker,
    registration,
    swContainer: swContainer as unknown as ServiceWorkerContainer,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('swUpdate coordinator', () => {
  beforeEach(() => {
    _resetSwUpdateForTest();
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.clear();
    }
  });

  it('registers ./sw.js with updateViaCache: none and does not reload on first install', async () => {
    const env = makeFakeSwEnv(false);
    const onReload = vi.fn();

    initServiceWorkerUpdates({ swContainer: env.swContainer, onReload });
    await flushMicrotasks();

    expect(env.swContainer.register).toHaveBeenCalledWith('./sw.js', { updateViaCache: 'none' });
    expect(env.registration.update).toHaveBeenCalledTimes(1);

    // First-ever activation fires controllerchange -> must NOT reload
    env.containerTarget.dispatch('controllerchange');
    expect(onReload).not.toHaveBeenCalled();
    expect(getSwUpdateState()).toEqual({ updateAvailable: false, dismissed: false });
  });

  it('auto-activates waiting worker and reloads once when consent is enabled and there is no unsaved work', async () => {
    const env = makeFakeSwEnv(true);
    env.registration.waiting = env.waitingWorker;
    const onReload = vi.fn();

    setSwUpdateTelemetryConsent(true);
    setSwUpdateMode('auto');
    setSwUpdateHasUnsavedWork(false);
    initServiceWorkerUpdates({ swContainer: env.swContainer, onReload });
    await flushMicrotasks();

    expect(env.waitingWorker.postMessage).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);
    expect(onReload).not.toHaveBeenCalled();

    env.containerTarget.dispatch('controllerchange');
    expect(onReload).toHaveBeenCalledTimes(1);

    // Duplicate controllerchange does not double-reload
    env.containerTarget.dispatch('controllerchange');
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('auto-reloads a clean workspace without update statistics consent, and opting out of statistics never changes the mode', async () => {
    const env = makeFakeSwEnv(true);
    env.registration.waiting = env.waitingWorker;
    const onReload = vi.fn();

    // Automatic updates do not depend on the statistics opt-in
    setSwUpdateTelemetryConsent(false);
    setSwUpdateMode('auto');
    expect(getSwUpdateMode()).toBe('auto');

    setSwUpdateHasUnsavedWork(false);
    initServiceWorkerUpdates({ swContainer: env.swContainer, onReload });
    await flushMicrotasks();

    expect(env.waitingWorker.postMessage).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);
    env.containerTarget.dispatch('controllerchange');
    expect(onReload).toHaveBeenCalledTimes(1);

    // Turning statistics on and off again leaves the update mode untouched
    setSwUpdateTelemetryConsent(true);
    expect(getSwUpdateMode()).toBe('auto');
    setSwUpdateTelemetryConsent(false);
    expect(getSwUpdateMode()).toBe('auto');
  });

  it('allows 1-click SW activation without update statistics consent (Save Gate still applies)', async () => {
    const env = makeFakeSwEnv(true);
    env.registration.waiting = env.waitingWorker;
    const onReload = vi.fn();

    setSwUpdateTelemetryConsent(false);
    setSwUpdateMode('notify');
    setSwUpdateHasUnsavedWork(false);
    initServiceWorkerUpdates({ swContainer: env.swContainer, onReload });
    await flushMicrotasks();

    // Notify mode never auto-applies
    expect(env.waitingWorker.postMessage).not.toHaveBeenCalled();
    expect(getSwUpdateState()).toEqual({ updateAvailable: true, dismissed: false });

    expect(applyPendingSwUpdate({ allowReloadWithoutWaiting: false })).toBe(true);
    expect(env.waitingWorker.postMessage).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);
  });

  it('shows non-blocking update banner instead of auto-reloading when drawing has unsaved work', async () => {
    const env = makeFakeSwEnv(true);
    const onReload = vi.fn();
    const seen: Array<{ updateAvailable: boolean; dismissed: boolean }> = [];
    const unsub = subscribeSwUpdate((s) => seen.push(s));

    setSwUpdateTelemetryConsent(true);
    setSwUpdateMode('auto');
    setSwUpdateHasUnsavedWork(true);
    initServiceWorkerUpdates({ swContainer: env.swContainer, onReload });
    await flushMicrotasks();

    // Simulate background updatefound -> installed
    env.registration.installing = env.waitingWorker;
    env.registration.waiting = env.waitingWorker;
    env.regTarget.dispatch('updatefound');
    env.workerTarget.dispatch('statechange');

    expect(env.waitingWorker.postMessage).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();
    expect(getSwUpdateState()).toEqual({ updateAvailable: true, dismissed: false });
    expect(seen.at(-1)).toEqual({ updateAvailable: true, dismissed: false });

    dismissSwUpdateBanner();
    expect(getSwUpdateState()).toEqual({ updateAvailable: true, dismissed: true });

    // Unconfirmed reload while dirty is blocked (CAD Save Gate fail-closed)
    expect(applyPendingSwUpdate()).toBe(false);
    expect(env.waitingWorker.postMessage).not.toHaveBeenCalled();

    // User explicitly confirms reload -> sends DESK2D_SKIP_WAITING and reloads on controllerchange
    expect(applyPendingSwUpdate({ allowDiscardUnsaved: true })).toBe(true);
    expect(env.waitingWorker.postMessage).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE);
    env.containerTarget.dispatch('controllerchange');
    expect(onReload).toHaveBeenCalledTimes(1);
    unsub();
  });
});
