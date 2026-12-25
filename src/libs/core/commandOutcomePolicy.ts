export interface OutcomeLifecycleInfo {
  cmd: string;
  tone: 'success' | 'info' | 'warn';
  zero?: boolean;
  undoDepth?: number;
}

/**
 * True when an outcome banner reports a refused or zero-result command (for example HATCH / GRADIENT /
 * ROOMTAG boundary not found, locked-layer refusal, Paper Space refusal, Preview gate, or held grip)
 * rather than a committed drawing change carrying Undo or Move to current layer.
 */
export function isRefusedCommandOutcome(outcome: OutcomeLifecycleInfo | null | undefined): boolean {
  if (!outcome) return false;
  if (outcome.undoDepth !== undefined) return false;
  return Boolean(outcome.zero || outcome.tone === 'warn');
}

/** Esc on the canvas clears any refused-command notice while keeping committed results with Undo/Move. */
export function outcomeAfterEscape<T extends OutcomeLifecycleInfo>(prev: T | null): T | null {
  return prev && isRefusedCommandOutcome(prev) ? null : prev;
}

/**
 * Starting another command or ending the command that emitted a refusal clears that refusal notice.
 * Keeping the same active command (for example ROOMTAG updating its gap marks, or LINE staying active
 * while a typed Preview command is refused) leaves the current refusal visible.
 */
export function outcomeAfterActiveCommandChange<T extends OutcomeLifecycleInfo>(
  prev: T | null,
  previousCommandName: string | undefined,
  nextCommandName: string | undefined,
): T | null {
  if (!prev || !isRefusedCommandOutcome(prev)) return prev;
  if (previousCommandName === nextCommandName) return prev;
  if (nextCommandName !== undefined) {
    return prev.cmd === nextCommandName ? prev : null;
  }
  return previousCommandName && prev.cmd === previousCommandName ? null : prev;
}

/** A new non-transparent command starting clears any earlier refused-command notice. */
export function outcomeAfterCommandStart<T extends OutcomeLifecycleInfo>(prev: T | null): T | null {
  return prev && isRefusedCommandOutcome(prev) ? null : prev;
}

/** A committed change with no new outcome clears an earlier refusal from the same command (e.g. HATCH succeeding on a later click). */
export function outcomeAfterCommandSuccess<T extends OutcomeLifecycleInfo>(
  prev: T | null,
  activeCommandName: string | undefined,
): T | null {
  if (!prev) return prev;
  if (activeCommandName && prev.cmd === activeCommandName && (isRefusedCommandOutcome(prev) || prev.cmd === 'TRIM' || prev.cmd === 'EXTEND')) {
    return null;
  }
  return prev;
}

/** A command step that advances without emitting a new outcome (e.g. picking a TRIM/EXTEND boundary) clears an earlier refusal of that command. */
export function outcomeAfterCommandStep<T extends OutcomeLifecycleInfo>(
  prev: T | null,
  activeCommandName: string | undefined,
): T | null {
  if (!prev || !activeCommandName || prev.cmd !== activeCommandName) return prev;
  if (isRefusedCommandOutcome(prev) || prev.cmd === 'TRIM' || prev.cmd === 'EXTEND') return null;
  return prev;
}

/** A new click on the drawing clears any transient TRIM or EXTEND notice while keeping other Undo banners (e.g. OVERKILL). */
export function outcomeAfterCanvasClick<T extends OutcomeLifecycleInfo>(prev: T | null): T | null {
  if (!prev) return prev;
  if (prev.cmd === 'TRIM' || prev.cmd === 'EXTEND') return null;
  return prev;
}
