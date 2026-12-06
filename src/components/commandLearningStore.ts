import { useSyncExternalStore } from 'react';
import {
  getVisibleRibbonTargets,
  readCommandLearningHints,
  RibbonTabId,
} from '@core/index';

export type RibbonHighlightPhase = 'preview' | 'spotlight';

export interface RibbonHighlightState {
  readonly cmd: string;
  readonly phase: RibbonHighlightPhase;
  readonly seq: number;
}

export interface CliHintState {
  readonly cmd: string;
  readonly keepWhileActive: boolean;
  /** First non-null active command adopted after click (e.g. ZW -> ZOOM, INSERT -> PLACEBLOCK). */
  readonly latchedActiveCmd: string | null;
  readonly modalHold: boolean;
  readonly seq: number;
}

interface CommandLearningSnapshot {
  enabled: boolean;
  ribbonHighlight: RibbonHighlightState | null;
  cliHint: CliHintState | null;
}

const SPOTLIGHT_DURATION_MS = 1400;
const CLI_HINT_INSTANT_MS = 4500;
const CLI_HINT_POST_COMMAND_MS = 2000;
const CLI_HINT_POST_MODAL_MS = 4000;

/**
 * Explicit Ribbon-command -> Engine activeCommand.name mapping for tools whose interactive
 * engine state uses a different canonical name than the Ribbon button that launched it.
 */
const RIBBON_TO_ENGINE_ACTIVE_CMDS: Readonly<Record<string, readonly string[]>> = {
  ZW: ['ZOOM'],
  INSERT: ['PLACEBLOCK'],
  TOOLPALETTES: ['PLACEBLOCK'],
  STDPART: ['PLACEBLOCK'],
  BLOCK: ['BLOCK_PICK'],
  GEOMCONSTRAINT: ['CONSTRAIN_PICK'],
  DIMCONSTRAINT: ['CONSTRAIN_PICK'],
};

function matchesRibbonEngineActiveCmd(ribbonCmd: string, engineActiveCmd: string): boolean {
  if (engineActiveCmd === ribbonCmd) return true;
  const mapped = RIBBON_TO_ENGINE_ACTIVE_CMDS[ribbonCmd];
  return Boolean(mapped && mapped.includes(engineActiveCmd));
}

let state: CommandLearningSnapshot = {
  enabled: readCommandLearningHints(),
  ribbonHighlight: null,
  cliHint: null,
};

let currentActiveCmd: string | null = null;
let currentModalOpen = false;
let seqCounter = 0;
let previewCancelVersion = 0;
let spotlightTimer: ReturnType<typeof setTimeout> | null = null;
let cliHintTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<() => void>();
const previewCancelListeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function emitPreviewCancel(): void {
  previewCancelVersion++;
  for (const listener of previewCancelListeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Subscribe to external highlight cancellations (e.g. Escape outside CLI) so pending debounce timers abort. */
export function subscribePreviewCancel(listener: () => void): () => void {
  previewCancelListeners.add(listener);
  return () => {
    previewCancelListeners.delete(listener);
  };
}

function clearSpotlightTimer(): void {
  if (spotlightTimer !== null) {
    clearTimeout(spotlightTimer);
    spotlightTimer = null;
  }
}

function clearCliHintTimer(): void {
  if (cliHintTimer !== null) {
    clearTimeout(cliHintTimer);
    cliHintTimer = null;
  }
}

function scheduleCliHintClear(expectedSeq: number, delayMs: number): void {
  clearCliHintTimer();
  cliHintTimer = setTimeout(() => {
    cliHintTimer = null;
    if (state.cliHint && state.cliHint.seq === expectedSeq) {
      state = { ...state, cliHint: null };
      emit();
    }
  }, delayMs);
}

export function setCommandLearningEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  if (state.enabled === next) return;
  if (!next) {
    clearSpotlightTimer();
    clearCliHintTimer();
    emitPreviewCancel();
    state = { enabled: false, ribbonHighlight: null, cliHint: null };
  } else {
    state = { ...state, enabled: true };
  }
  emit();
}

export function setCliPreviewCommand(cmd: string | null): void {
  const normalized = cmd ? cmd.trim().toUpperCase() : null;
  if (!state.enabled) {
    if (state.ribbonHighlight !== null) {
      clearSpotlightTimer();
      state = { ...state, ribbonHighlight: null };
      emit();
    }
    return;
  }
  // Do not interrupt an active post-submit spotlight with a null preview clear
  if (!normalized && state.ribbonHighlight?.phase === 'spotlight') {
    return;
  }
  if (
    state.ribbonHighlight?.phase === 'preview' &&
    state.ribbonHighlight.cmd === normalized
  ) {
    return;
  }
  if (!normalized && state.ribbonHighlight === null) {
    return;
  }
  clearSpotlightTimer();
  state = {
    ...state,
    ribbonHighlight: normalized
      ? { cmd: normalized, phase: 'preview', seq: ++seqCounter }
      : null,
  };
  emit();
}

export function triggerCliRibbonSpotlight(cmd: string): void {
  if (!state.enabled) return;
  const normalized = cmd.trim().toUpperCase();
  if (!normalized) return;
  clearSpotlightTimer();
  emitPreviewCancel();
  const seq = ++seqCounter;
  state = {
    ...state,
    ribbonHighlight: { cmd: normalized, phase: 'spotlight', seq },
  };
  emit();
  spotlightTimer = setTimeout(() => {
    spotlightTimer = null;
    if (state.ribbonHighlight && state.ribbonHighlight.seq === seq) {
      state = { ...state, ribbonHighlight: null };
      emit();
    }
  }, SPOTLIGHT_DURATION_MS);
}

export function clearRibbonHighlight(): void {
  clearSpotlightTimer();
  emitPreviewCancel();
  if (state.ribbonHighlight === null) return;
  state = { ...state, ribbonHighlight: null };
  emit();
}

export function notifyRibbonToolActivated(
  cmd: string | null | undefined,
  options?: { keepWhileActive?: boolean },
): void {
  if (!state.enabled) return;
  const normalized = cmd ? cmd.trim().toUpperCase() : '';
  if (!normalized) {
    clearCliHint();
    return;
  }
  clearCliHintTimer();
  if (state.ribbonHighlight !== null) {
    clearSpotlightTimer();
  }
  emitPreviewCancel();

  const seq = ++seqCounter;
  const keepWhileActive =
    Boolean(options?.keepWhileActive) || Boolean(RIBBON_TO_ENGINE_ACTIVE_CMDS[normalized]);
  // If user clicked a Ribbon tool whose engine command is already running (e.g. clicking Line while
  // LINE is active, or clicking Zoom Window while ZW/ZOOM was started from CLI or Ribbon),
  // preserve the hold immediately without arming the 4.5s timeout.
  const alreadyRunningSame =
    keepWhileActive &&
    currentActiveCmd !== null &&
    matchesRibbonEngineActiveCmd(normalized, currentActiveCmd);

  state = {
    ...state,
    ribbonHighlight: null,
    cliHint: {
      cmd: normalized,
      keepWhileActive,
      latchedActiveCmd: alreadyRunningSame ? currentActiveCmd : null,
      modalHold: currentModalOpen,
      seq,
    },
  };
  emit();

  if (!alreadyRunningSame && !currentModalOpen) {
    // Arm a fallback timer for instant actions (PURGE, ZE, OVERKILL, toggles);
    // `notifyActiveCommandChanged` or `notifyModalStateChanged(true)` will cancel it automatically
    // if the click starts an interactive command or opens any modal dialog.
    scheduleCliHintClear(seq, CLI_HINT_INSTANT_MS);
  }
}

export function notifyActiveCommandChanged(activeCmdName: string | null): void {
  const activeUpper = activeCmdName ? activeCmdName.trim().toUpperCase() : null;
  currentActiveCmd = activeUpper;
  const hint = state.cliHint;
  if (!hint || !hint.keepWhileActive) return;

  if (activeUpper !== null) {
    // Only adopt/latch engine active commands that genuinely belong to this Ribbon button
    // (exact match or explicit RIBBON_TO_ENGINE_ACTIVE_CMDS entry like ZW -> ZOOM, INSERT -> PLACEBLOCK).
    if (!hint.latchedActiveCmd) {
      if (matchesRibbonEngineActiveCmd(hint.cmd, activeUpper)) {
        clearCliHintTimer();
        state = {
          ...state,
          cliHint: { ...hint, latchedActiveCmd: activeUpper },
        };
        emit();
        return;
      }
      // An unrelated command started while a previous instant hint was lingering — clear it immediately
      clearCliHint();
      return;
    }
    if (activeUpper === hint.latchedActiveCmd) {
      clearCliHintTimer();
      return;
    }
    // User moved on to a genuinely different command — clear the old Ribbon hint immediately
    clearCliHint();
    return;
  }

  // Active command ended or was cancelled cleanly
  if (hint.latchedActiveCmd && !hint.modalHold) {
    scheduleCliHintClear(hint.seq, CLI_HINT_POST_COMMAND_MS);
  }
}

export function notifyModalStateChanged(isModalOpen: boolean): void {
  currentModalOpen = Boolean(isModalOpen);
  const hint = state.cliHint;
  if (!hint) return;

  if (currentModalOpen) {
    // Auto-hold ANY Ribbon-triggered hint while a modal is open (direct onOpenDialog OR engine-opened
    // dialogs like BLOCK, INSERT, TOOLPALETTES, QSELECT, BEDIT, ARRAY, STDPART, TILEDPLOT, etc.)!
    clearCliHintTimer();
    if (!hint.modalHold) {
      state = { ...state, cliHint: { ...hint, modalHold: true } };
      emit();
    }
    return;
  }

  if (hint.modalHold) {
    const updated: CliHintState = { ...hint, modalHold: false };
    state = { ...state, cliHint: updated };
    emit();
    // If closing the modal transitioned into an active latched command (e.g. INSERT -> PLACEBLOCK),
    // keep holding until that command finishes; otherwise show briefly for 4s so user sees the hint!
    const stillActiveCommand = Boolean(updated.latchedActiveCmd && currentActiveCmd === updated.latchedActiveCmd);
    if (!stillActiveCommand) {
      scheduleCliHintClear(updated.seq, CLI_HINT_POST_MODAL_MS);
    }
  }
}

export function clearCliHint(): void {
  clearCliHintTimer();
  if (state.cliHint === null) return;
  state = { ...state, cliHint: null };
  emit();
}

/** Read-only snapshot helper (used in unit tests). */
export function getCommandLearningSnapshot(): Readonly<CommandLearningSnapshot> {
  return state;
}

/** Read-only cancel version counter (used in unit tests). */
export function getPreviewCancelVersion(): number {
  return previewCancelVersion;
}

/** Reset store state (used in unit tests). */
export function resetCommandLearningStore(enabled = true): void {
  clearSpotlightTimer();
  clearCliHintTimer();
  currentActiveCmd = null;
  currentModalOpen = false;
  state = { enabled, ribbonHighlight: null, cliHint: null };
  emit();
}

/** Per-button subscription so only the 1–2 matching Ribbon/QAT buttons re-render on highlight changes. */
export function useRibbonButtonHighlight(cmd: string | null): RibbonHighlightPhase | null {
  const normalized = cmd ? cmd.trim().toUpperCase() : null;
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!state.enabled || !normalized || !state.ribbonHighlight) return null;
      return state.ribbonHighlight.cmd === normalized ? state.ribbonHighlight.phase : null;
    },
    () => null,
  );
}

/** Per-tab subscription for calm off-tab indicator (strictly suppressed when button is already visible). */
export function useRibbonTabHighlight(
  tab: RibbonTabId,
  activeTab: RibbonTabId,
  visibleTabs: readonly RibbonTabId[],
  showPreviewFeatures: boolean,
  aiEnabled: boolean,
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!state.enabled || !state.ribbonHighlight || tab === activeTab) return false;
      const targets = getVisibleRibbonTargets(
        state.ribbonHighlight.cmd,
        activeTab,
        visibleTabs,
        showPreviewFeatures,
        aiEnabled,
      );
      return !targets.hasVisibleButton && targets.highlightTabs.includes(tab);
    },
    () => false,
  );
}

export function useCliCommandHint(): CliHintState | null {
  return useSyncExternalStore(
    subscribe,
    () => (state.enabled ? state.cliHint : null),
    () => null,
  );
}

export function useCommandLearningEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => state.enabled,
    () => true,
  );
}
