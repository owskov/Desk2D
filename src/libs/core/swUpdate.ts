/**
 * Service Worker update coordinator for the standalone web / online PWA build.
 *
 * Guarantees returning users receive newly deployed versions promptly without
 * ever discarding unsaved CAD edits or interrupting an open drawing:
 * - Registers `./sw.js` with `{ updateViaCache: 'none' }` and checks for updates
 *   on page load + when the tab becomes visible again (throttled), honoring `AppUpdateMode`.
 * - If a new worker is waiting, mode is `'auto'`, and the user has NO unsaved edits
 *   and NO active user drawing open, automatically activates it (`DESK2D_SKIP_WAITING`)
 *   and reloads once (loop-guarded via sessionStorage).
 * - Otherwise exposes `updateAvailable: true` so the UI renders the compact top-bar
 *   update button and opens the save-gated Update dialog.
 */
import { resolveEffectiveAppUpdateMode, type AppUpdateMode } from './appPreferences';

export const SW_SKIP_WAITING_MESSAGE = { type: 'DESK2D_SKIP_WAITING' } as const;
const AUTO_RELOAD_GUARD_KEY = 'desk2d_sw_auto_reloaded_at';
const AUTO_RELOAD_COOLDOWN_MS = 15_000;
const VISIBILITY_UPDATE_INTERVAL_MS = 60_000;
const RELOAD_ABORT_RECOVERY_MS = 2_500;
const ACTIVATION_WAIT_RECOVERY_MS = 8_000;
const INSTALL_WAIT_TIMEOUT_MS = 4_000;

export interface SwUpdateState {
  updateAvailable: boolean;
  dismissed: boolean;
}

export interface SwCheckResult {
  supported: boolean;
  checked: boolean;
  waiting: boolean;
  installing: boolean;
  failed: boolean;
}

type Listener = (state: SwUpdateState) => void;

let hasUnsavedWork = false;
let hasUserDrawingOpen = false;
let telemetryConsent = false;
let updateMode: AppUpdateMode = 'notify';
let activeRegistration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let controllerChangedAwaitingReload = false;
let suppressAutoReloadDepth = 0;

/**
 * Suppress background SW auto-reload across `updatefound`, `statechange`, `handleWaitingWorker`,
 * and `controllerchange` while a manual update flow owns check + autosave flush + reload handoff.
 * Returns an idempotent release callback.
 */
export function beginSwManualUpdateHandoff(): () => void {
  suppressAutoReloadDepth += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    suppressAutoReloadDepth = Math.max(0, suppressAutoReloadDepth - 1);
  };
}
let updateAvailable = false;
let dismissed = false;
let reloadRequested = false;
let userRequestedReload = false;
let userReloadAllowedDiscard = false;
let reloading = false;
let reloadAbortTimer: ReturnType<typeof setTimeout> | null = null;
let onReloadAbortedCb: (() => void) | null = null;
let onBeforeAutoReloadCb: (() => void) | null = null;
let autoReloadNotified = false;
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

function isSafeForAutoReload(): boolean {
  return updateMode === 'auto' && telemetryConsent && !hasUnsavedWork && !hasUserDrawingOpen;
}

function scheduleReloadAbortRecovery(delayMs = RELOAD_ABORT_RECOVERY_MS): void {
  if (reloadAbortTimer) {
    clearTimeout(reloadAbortTimer);
    reloadAbortTimer = null;
  }
  // If the user cancels the browser `beforeunload` prompt (or controllerchange never arrives),
  // recover cleanly instead of locking out future clicks.
  reloadAbortTimer = setTimeout(() => {
    reloadAbortTimer = null;
    reloading = false;
    reloadRequested = false;
    userRequestedReload = false;
    userReloadAllowedDiscard = false;
    if (onReloadAbortedCb) {
      try {
        onReloadAbortedCb();
      } catch {
        // Ignore callback errors
      }
    }
  }, delayMs);
}

function triggerReloadOnce(): void {
  if (reloading) return;
  reloading = true;
  scheduleReloadAbortRecovery();
  reloadFn();
}

function handleWaitingWorker(worker: ServiceWorker | null, suppressAutoReload = false): void {
  if (!worker) return;
  waitingWorker = worker;

  // Auto-apply immediately ONLY when auto mode is active, no manual update handoff is active,
  // and the workspace is clean & empty, guarded against reload loops via sessionStorage.
  if (!suppressAutoReload && suppressAutoReloadDepth === 0 && isSafeForAutoReload() && canAutoReloadNow()) {
    markAutoReloaded();
    reloadRequested = true;
    notifyBeforeAutoReloadOnce();
    try {
      worker.postMessage(SW_SKIP_WAITING_MESSAGE);
      return;
    } catch {
      reloadRequested = false;
      autoReloadNotified = false;
      // Fall back to showing the manual update button
    }
  }

  updateAvailable = true;
  dismissed = false;
  emit();
}

export function setSwUpdateHasUnsavedWork(dirty: boolean): void {
  hasUnsavedWork = Boolean(dirty);
}

export function setSwUpdateSafetyContext(ctx: {
  hasUnsavedWork: boolean;
  hasUserDrawingOpen: boolean;
}): void {
  hasUnsavedWork = Boolean(ctx.hasUnsavedWork);
  hasUserDrawingOpen = Boolean(ctx.hasUserDrawingOpen);
}

export function setSwUpdateMode(mode: AppUpdateMode): void {
  updateMode = resolveEffectiveAppUpdateMode(mode, telemetryConsent);
}

export function getSwUpdateMode(): AppUpdateMode {
  return updateMode;
}

export function setSwUpdateTelemetryConsent(enabled: boolean): void {
  telemetryConsent = Boolean(enabled);
  if (!telemetryConsent && updateMode === 'auto') {
    updateMode = 'notify';
  }
}

export function getSwUpdateTelemetryConsent(): boolean {
  return telemetryConsent;
}

function notifyBeforeAutoReloadOnce(): void {
  if (autoReloadNotified) return;
  autoReloadNotified = true;
  if (onBeforeAutoReloadCb) {
    try {
      onBeforeAutoReloadCb();
    } catch {
      // Ignore telemetry/callback errors so auto-reload is never disrupted
    }
  }
}

export function setSwReloadAbortedHandler(cb: (() => void) | null): void {
  onReloadAbortedCb = cb;
}

export function setSwBeforeAutoReloadHandler(cb: (() => void) | null): void {
  onBeforeAutoReloadCb = cb;
}

export function hasWaitingSwWorker(): boolean {
  return Boolean(controllerChangedAwaitingReload || waitingWorker || activeRegistration?.waiting);
}

function waitForInstallingWorker(installing: ServiceWorker): Promise<boolean> {
  if (installing.state === 'installed') return Promise.resolve(true);
  if (installing.state === 'redundant') return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (installed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(installed);
    };
    const timer = setTimeout(() => finish(false), INSTALL_WAIT_TIMEOUT_MS);
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed') finish(true);
      else if (installing.state === 'redundant' || installing.state === 'activated') finish(false);
    });
  });
}

export async function checkSwUpdateNow(options?: { suppressAutoReload?: boolean }): Promise<SwCheckResult> {
  if (!activeRegistration) {
    return {
      supported: false,
      checked: false,
      waiting: Boolean(waitingWorker),
      installing: false,
      failed: false,
    };
  }
  const suppressAutoReload = Boolean(options?.suppressAutoReload);
  const releaseSuppression = suppressAutoReload ? beginSwManualUpdateHandoff() : null;
  lastUpdateCheckAt = Date.now();
  try {
    await activeRegistration.update();
    if (activeRegistration.waiting) {
      handleWaitingWorker(activeRegistration.waiting, suppressAutoReload);
      return { supported: true, checked: true, waiting: true, installing: false, failed: false };
    }
    if (activeRegistration.installing) {
      const becameInstalled = await waitForInstallingWorker(activeRegistration.installing);
      if (becameInstalled && activeRegistration.waiting) {
        handleWaitingWorker(activeRegistration.waiting, suppressAutoReload);
        return { supported: true, checked: true, waiting: true, installing: false, failed: false };
      }
      return {
        supported: true,
        checked: true,
        waiting: Boolean(waitingWorker || activeRegistration.waiting),
        installing: !becameInstalled && Boolean(activeRegistration.installing),
        failed: false,
      };
    }
    return {
      supported: true,
      checked: true,
      waiting: Boolean(waitingWorker),
      installing: false,
      failed: false,
    };
  } catch {
    return {
      supported: true,
      checked: false,
      waiting: Boolean(waitingWorker),
      installing: false,
      failed: true,
    };
  } finally {
    releaseSuppression?.();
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

/**
 * Activate a waiting Service Worker and reload cleanly.
 * Returns `true` if a waiting worker (or explicit reload) was activated, or `false` if
 * no waiting worker is ready and `allowReloadWithoutWaiting` is false.
 */
export function applyPendingSwUpdate(options?: {
  allowReloadWithoutWaiting?: boolean;
  allowDiscardUnsaved?: boolean;
}): boolean {
  // 1-click in-app SW reload requires explicit anonymous update statistics opt-in.
  if (!telemetryConsent) {
    return false;
  }
  const allowDiscard = Boolean(options?.allowDiscardUnsaved);
  // Enforce CAD Save Gate right before activation/reload.
  if (hasUnsavedWork && !allowDiscard) {
    return false;
  }

  // If a new SW already took control (either after deferred auto-reload or after a cancelled beforeunload prompt),
  // reload directly rather than posting SKIP_WAITING to an already-active worker.
  if (controllerChangedAwaitingReload) {
    userRequestedReload = true;
    userReloadAllowedDiscard = allowDiscard;
    reloadRequested = true;
    triggerReloadOnce();
    return true;
  }
  const targetWorker = waitingWorker ?? activeRegistration?.waiting ?? null;
  if (targetWorker) {
    if (targetWorker.state === 'activating' || targetWorker.state === 'activated') {
      waitingWorker = null;
      controllerChangedAwaitingReload = true;
      userRequestedReload = true;
      userReloadAllowedDiscard = allowDiscard;
      reloadRequested = true;
      triggerReloadOnce();
      return true;
    }
    waitingWorker = targetWorker;
    userRequestedReload = true;
    userReloadAllowedDiscard = allowDiscard;
    reloadRequested = true;
    scheduleReloadAbortRecovery(ACTIVATION_WAIT_RECOVERY_MS);
    try {
      targetWorker.postMessage(SW_SKIP_WAITING_MESSAGE);
      return true;
    } catch {
      // Fall through to direct reload below
    }
  }
  if (!targetWorker && options?.allowReloadWithoutWaiting === false) {
    return false;
  }
  userRequestedReload = true;
  userReloadAllowedDiscard = allowDiscard;
  reloadRequested = true;
  triggerReloadOnce();
  return true;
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
    if (reloadAbortTimer) {
      clearTimeout(reloadAbortTimer);
      reloadAbortTimer = null;
    }
    // Never reload on first-ever SW activation (no previous controller).
    if (!hadControllerAtStart && !userRequestedReload) return;

    // Record immediately that the new SW now controls the page so any later retry reloads directly
    // (fixes both cancelled beforeunload prompts and deferred mid-handoff edits!).
    waitingWorker = null;
    controllerChangedAwaitingReload = true;

    // User explicitly requested reload -> STILL re-check CAD Save Gate in case the user edited a drawing
    // between clicking Update (clean) and controllerchange firing!
    if (userRequestedReload) {
      if (hasUnsavedWork && !userReloadAllowedDiscard) {
        reloadRequested = false;
        userRequestedReload = false;
        userReloadAllowedDiscard = false;
        updateAvailable = true;
        dismissed = false;
        emit();
        if (onReloadAbortedCb) {
          try {
            onReloadAbortedCb();
          } catch {
            // Ignore callback errors
          }
        }
        return;
      }
      triggerReloadOnce();
      return;
    }
    // Re-check CAD safety, manual-handoff suppression & mode at handoff time (drawing may have become
    // dirty, a manual flush may still be running, or mode switched to Off before controllerchange fired).
    if (suppressAutoReloadDepth === 0 && isSafeForAutoReload() && (reloadRequested || canAutoReloadNow())) {
      if (!reloadRequested) markAutoReloaded();
      notifyBeforeAutoReloadOnce();
      triggerReloadOnce();
    } else {
      reloadRequested = false;
      autoReloadNotified = false;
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
  if (reloadAbortTimer) {
    clearTimeout(reloadAbortTimer);
    reloadAbortTimer = null;
  }
  hasUnsavedWork = false;
  hasUserDrawingOpen = false;
  telemetryConsent = false;
  updateMode = 'notify';
  activeRegistration = null;
  waitingWorker = null;
  controllerChangedAwaitingReload = false;
  suppressAutoReloadDepth = 0;
  updateAvailable = false;
  dismissed = false;
  reloadRequested = false;
  userRequestedReload = false;
  userReloadAllowedDiscard = false;
  reloading = false;
  onReloadAbortedCb = null;
  onBeforeAutoReloadCb = null;
  autoReloadNotified = false;
  initialized = false;
  lastUpdateCheckAt = 0;
  reloadFn = () => {
    if (typeof window !== 'undefined') window.location.reload();
  };
  listeners.clear();
}
