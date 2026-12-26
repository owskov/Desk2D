/**
 * Desktop window-close guard coordinator (pure, unit-testable state machine).
 *
 * Coordinates between the native Tauri `WindowCloseGuardState` (Rust) and the
 * React editor UI so closing a desktop window with unsaved drawings, an open
 * Block Editor (BEDIT), or a running script always prompts in Desk2D's own UI
 * (Save / Close without saving / Stay, Esc = Stay), flushes the recovery copy
 * immediately, keeps the app open on cancelled/failed save, and never triggers
 * an install-on-exit update before the user answers.
 */

export interface UnsavedWindowTab {
  readonly tabId: string;
  readonly index: number;
  readonly docName: string;
  readonly displayFileName: string;
  readonly entityCount: number;
  readonly layoutCount: number;
  readonly dirty: boolean;
  readonly beditBlockName?: string | null;
  readonly beditDirty?: boolean;
}

export interface UnsavedCloseState {
  readonly hasUnsavedWork: boolean;
  readonly unsavedTabs: readonly UnsavedWindowTab[];
  readonly hasDirtyBedit: boolean;
  readonly scriptRunning: boolean;
}

export interface WindowClosePromptState {
  readonly seq: number;
  readonly unsavedTabs: readonly UnsavedWindowTab[];
  readonly hasDirtyBedit: boolean;
  readonly scriptRunning: boolean;
  readonly focusNonce: number;
}

export type StoreCloseOutcome = 'submitted' | 'noop' | 'blocked' | 'none';

export type WindowCloseInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface WindowCloseControllerDeps {
  readonly invoke: WindowCloseInvokeFn | null;
  readonly getState: () => UnsavedCloseState;
  readonly flushRecoveryCopy: () => void;
  readonly clearRecoveryCopy: () => void | Promise<void>;
  readonly openPrompt: (prompt: WindowClosePromptState) => void;
  readonly closePrompt: () => void;
  readonly focusPrompt: () => void;
  readonly saveBeforeClose: (prompt: WindowClosePromptState) => Promise<boolean>;
  readonly canDiscardPrompt: (prompt: WindowClosePromptState) => boolean;
  readonly onTabsChangedWhileOpen: () => void;
  readonly tryStoreUpdateOnClose: () => Promise<StoreCloseOutcome>;
  readonly onStoreUpdateBlocked: () => void;
  readonly onAllowBrowserBeforeUnload: (allow: boolean) => void;
}

export interface WindowCloseController {
  handleCloseRequested: (seq: number, focusOnly?: boolean) => Promise<void>;
  handleStay: () => Promise<void>;
  handleDiscardAndClose: () => Promise<void>;
  handleSaveAndClose: () => Promise<void>;
  isBusy: () => boolean;
}

export function computeUnsavedCloseState(
  tabs: ReadonlyArray<UnsavedWindowTab>,
  scriptRunning: boolean,
): UnsavedCloseState {
  const unsavedTabs = tabs.filter(
    (t) => t.dirty || Boolean(t.beditBlockName) || Boolean(t.beditDirty),
  );
  const hasDirtyBedit = unsavedTabs.some((t) => Boolean(t.beditDirty));
  return {
    hasUnsavedWork: unsavedTabs.length > 0 || scriptRunning,
    unsavedTabs,
    hasDirtyBedit,
    scriptRunning,
  };
}

export function createWindowCloseController(deps: WindowCloseControllerDeps): WindowCloseController {
  let activePrompt: WindowClosePromptState | null = null;
  let saveInProgress = false;
  let focusCounter = 0;

  const safeInvoke = async (cmd: string, args?: Record<string, unknown>): Promise<void> => {
    if (!deps.invoke) return;
    try {
      await deps.invoke(cmd, args);
    } catch {
      // Host may not support command (older build or pure browser test harness).
    }
  };

  const confirmClose = async (seq: number): Promise<void> => {
    deps.onAllowBrowserBeforeUnload(true);
    await safeInvoke('confirm_window_close', { seq });
  };

  const cancelPrompt = async (seq: number): Promise<void> => {
    await safeInvoke('cancel_window_close_prompt', { seq });
  };

  const handleCloseRequested = async (seq: number, focusOnly = false): Promise<void> => {
    if (saveInProgress) return;
    if (focusOnly && activePrompt) {
      deps.focusPrompt();
      return;
    }
    if (activePrompt && activePrompt.seq === seq) {
      deps.focusPrompt();
      return;
    }

    const state = deps.getState();
    if (!state.hasUnsavedWork) {
      const storeRes = await deps.tryStoreUpdateOnClose();
      if (storeRes === 'submitted') return;
      if (storeRes === 'blocked') {
        await cancelPrompt(seq);
        deps.onStoreUpdateBlocked();
        return;
      }
      await confirmClose(seq);
      return;
    }

    // Acknowledge immediately so Rust's unresponsive-renderer watchdog knows the page is alive.
    void safeInvoke('ack_window_close_prompt', { seq });

    focusCounter += 1;
    const prompt: WindowClosePromptState = {
      seq,
      unsavedTabs: state.unsavedTabs,
      hasDirtyBedit: state.hasDirtyBedit,
      scriptRunning: state.scriptRunning,
      focusNonce: focusCounter,
    };
    activePrompt = prompt;
    deps.openPrompt(prompt);

    // Write the recovery copy immediately so work is protected even if Windows shuts down
    // or power fails while the confirmation dialog is open.
    deps.flushRecoveryCopy();
  };

  const handleStay = async (): Promise<void> => {
    if (!activePrompt || saveInProgress) return;
    const { seq } = activePrompt;
    activePrompt = null;
    deps.closePrompt();
    await cancelPrompt(seq);
  };

  const handleDiscardAndClose = async (): Promise<void> => {
    if (!activePrompt || saveInProgress) return;
    const prompt = activePrompt;
    if (!deps.canDiscardPrompt(prompt)) {
      activePrompt = null;
      deps.closePrompt();
      deps.onTabsChangedWhileOpen();
      await cancelPrompt(prompt.seq);
      return;
    }
    activePrompt = null;
    deps.closePrompt();
    try {
      await deps.clearRecoveryCopy();
    } catch {
      // Never block an explicitly confirmed discard-and-close on storage errors.
    }
    await confirmClose(prompt.seq);
  };

  const handleSaveAndClose = async (): Promise<void> => {
    if (!activePrompt || saveInProgress) return;
    const prompt = activePrompt;
    saveInProgress = true;
    activePrompt = null;
    deps.closePrompt();

    let saved = false;
    try {
      saved = await deps.saveBeforeClose(prompt);
    } catch {
      saved = false;
    } finally {
      saveInProgress = false;
    }

    if (!saved) {
      await cancelPrompt(prompt.seq);
      return;
    }

    // Re-check live state: if anything is still unsaved (e.g. an open BEDIT draft, a tab edited
    // while saving, or a running script), keep the app open and ask again on next close.
    const after = deps.getState();
    if (after.hasUnsavedWork) {
      await cancelPrompt(prompt.seq);
      return;
    }

    const storeRes = await deps.tryStoreUpdateOnClose();
    if (storeRes === 'submitted') return;
    if (storeRes === 'blocked') {
      await cancelPrompt(prompt.seq);
      deps.onStoreUpdateBlocked();
      return;
    }

    await confirmClose(prompt.seq);
  };

  return {
    handleCloseRequested,
    handleStay,
    handleDiscardAndClose,
    handleSaveAndClose,
    isBusy: () => saveInProgress,
  };
}
