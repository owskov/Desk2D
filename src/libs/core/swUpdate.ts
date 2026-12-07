/**
 * Service Worker update coordinator for the standalone web / online PWA build.
 *
 * Guarantees returning users receive newly deployed versions promptly without
 * ever discarding unsaved CAD edits:
 * - Registers `./sw.js` with `{ updateViaCache: 'none' }` and checks for updates
 *   on page load + when the tab becomes visible again (throttled).
 * - If a new worker is waiting and the user has NO unsaved drawing changes,
 *   automatically activates it (`DESK2D_SKIP_WAITING`) and reloads once
 *   (loop-guarded via sessionStorage).
 * - If the user DOES have unsaved edits, exposes `updateAvailable: true` so the
 *   UI renders a non-blocking "Reload to update" banner.
 */

import type { AppUpdateMode } from './appPreferences';

export const SW_SKIP_WAITING_MESSAGE = { type: 'DESK2D_SKIP_WAITING' } as const;
const AUTO_RELOAD_GUARD_KEY = 'desk2d_sw_auto_reloaded_at';
const AUTO_RELOAD_COOLDOWN_MS = 15_000;
const VISIBILITY_UPDATE_INTERVAL_MS = 60_000;

export interface SwUpdateState {
  updateAvailable: boolean;
  dismissed: boolean;
}

type Listener = (state: SwUpdateState) => void;

let hasUnsavedWork = false;
let updateMode: AppUpdateMode = 'auto';
let activeRegistration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let updateAvailable = false;
let dismissed = false;
let reloadRequested = false;
let userRequestedReload = false;
let reloading = false;
let initialized = false;
let lastUpdateCheckAt = 0;
let reloadFn: () => void = () => {
  if (typeof window !== 'undefined') window.location.reload();
};

const listeners = new Set<Listener>();

function emit(): void {
  const snapshot: SwUpdateState = { updateAvailable, dismissed };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Isolate listener errors
    }
  }
}

function canAutoReloadNow(): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return true;
    const raw = sessionStorage.getItem(AUTO_RELOAD_GUARD_KEY);
    if (!raw) return true;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return true;
    return Date.now() - ts > AUTO_RELOAD_COOLDOWN_MS;
  } catch {
    return true;
  }
}

function markAutoReloaded(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(AUTO_RELOAD_GUARD_KEY, String(Date.now()));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function triggerReloadOnce(): void {
  if (reloading) return;
  reloading = true;
  reloadFn();
}

function handleWaitingWorker(worker: ServiceWorker | null): void {
  if (!worker) return;
  waitingWorker = worker;

  // Auto-apply immediately ONLY when auto mode is active and the user has no unsaved edits,
  // guarded against reload loops via sessionStorage.
  if (updateMode === 'auto' && !hasUnsavedWork && canAutoReloadNow()) {
    markAutoReloaded();
    reloadRequested = true;
    try {
      worker.postMessage(SW_SKIP_WAITING_MESSAGE);
      return;
    } catch {
      // Fall back to showing the manual update banner / button
    }
  }

  updateAvailable = true;
  dismissed = false;
  emit();
}

export function setSwUpdateHasUnsavedWork(dirty: boolean): void {
  hasUnsavedWork = Boolean(dirty);
}

export function setSwUpdateMode(mode: AppUpdateMode): void {
  updateMode = mode;
}

export function getSwUpdateMode(): AppUpdateMode {
  return updateMode;
}

export async function checkSwUpdateNow(): Promise<boolean> {
  if (!activeRegistration) return updateAvailable;
  lastUpdateCheckAt = Date.now();
  try {
    await activeRegistration.update();
    if (activeRegistration.waiting) {
      handleWaitingWorker(activeRegistration.waiting);
    }
    return updateAvailable || Boolean(activeRegistration.waiting || activeRegistration.installing);
  } catch {
    return updateAvailable;
  }
}

export function getSwUpdateState(): SwUpdateState {
  return { updateAvailable, dismissed };
}

export function subscribeSwUpdate(listener: Listener): () => void {
  listeners.add(listener);
  listener(getSwUpdateState());
  return () => {
    listeners.delete(listener);
  };
}

export function applyPendingSwUpdate(): void {
  userRequestedReload = true;
  reloadRequested = true;
  if (waitingWorker) {
    try {
      waitingWorker.postMessage(SW_SKIP_WAITING_MESSAGE);
      return;
    } catch {
      // Fall through to direct reload
    }
  }
  triggerReloadOnce();
}

export function dismissSwUpdateBanner(): void {
  dismissed = true;
  emit();
}

export interface InitSwUpdateOptions {
  swContainer?: ServiceWorkerContainer;
  onReload?: () => void;
}

export function initServiceWorkerUpdates(options?: InitSwUpdateOptions): void {
  if (initialized) return;
  const sw =
    options?.swContainer ??
    (typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : undefined);
  if (!sw) return;

  initialized = true;
  if (options?.onReload) reloadFn = options.onReload;

  const hadControllerAtStart = Boolean(sw.controller);

  sw.addEventListener('controllerchange', () => {
    // Never reload on first-ever SW activation (no previous controller).
    if (!hadControllerAtStart && !userRequestedReload) return;
    if (reloadRequested || userRequestedReload || (updateMode === 'auto' && !hasUnsavedWork)) {
      if (!userRequestedReload && !canAutoReloadNow() && !reloadRequested) return;
      if (!reloadRequested) markAutoReloaded();
      triggerReloadOnce();
    } else {
      updateAvailable = true;
      dismissed = false;
      emit();
    }
  });

  const bindRegistration = (reg: ServiceWorkerRegistration) => {
    activeRegistration = reg;
    const checkForUpdate = () => {
      if (updateMode === 'off') return;
      const now = Date.now();
      if (now - lastUpdateCheckAt < VISIBILITY_UPDATE_INTERVAL_MS) return;
      lastUpdateCheckAt = now;
      reg.update().catch(() => {
        // Ignore offline/network failures during background update checks
      });
    };

    if (reg.waiting && sw.controller) {
      handleWaitingWorker(reg.waiting);
    }

    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && sw.controller) {
          handleWaitingWorker(reg.waiting || installing);
        }
      });
    });

    if (updateMode !== 'off') {
      lastUpdateCheckAt = Date.now();
      reg.update().catch(() => {
        // Ignore offline/network failures on initial check
      });
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
    }
  };

  sw.register('./sw.js', { updateViaCache: 'none' })
    .then(bindRegistration)
    .catch(() => {
      // Ignore SW registration failure on non-HTTPS intranet hosts
    });
}

/** Test-only reset helper (no-op in app runtime). */
export function _resetSwUpdateForTest(): void {
  hasUnsavedWork = false;
  updateMode = 'auto';
  activeRegistration = null;
  waitingWorker = null;
  updateAvailable = false;
  dismissed = false;
  reloadRequested = false;
  userRequestedReload = false;
  reloading = false;
  initialized = false;
  lastUpdateCheckAt = 0;
  reloadFn = () => {
    if (typeof window !== 'undefined') window.location.reload();
  };
  listeners.clear();
}
