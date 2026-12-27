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

/** Esc clears a measurement or refusal while keeping committed results with Undo/Move. */
export function outcomeAfterEscape<T extends OutcomeLifecycleInfo>(prev: T | null): T | null {
  return prev?.cmd === 'DIST' || isRefusedCommandOutcome(prev) ? null : prev;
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

/** A new non-transparent command dismisses the same notices as Esc. */
export function outcomeAfterCommandStart<T extends OutcomeLifecycleInfo>(prev: T | null): T | null {
  return outcomeAfterEscape(prev);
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

/** A new click clears the last measurement or trim/extend notice while keeping Undo banners. */
export function outcomeAfterCanvasClick<T extends OutcomeLifecycleInfo>(prev: T | null): T | null {
  if (!prev) return prev;
  if (prev.cmd === 'DIST' || prev.cmd === 'TRIM' || prev.cmd === 'EXTEND') return null;
  return prev;
}

export interface OutcomeAutoDismissInput {
  hasOutcome: boolean;
  persistent?: boolean;
  zero?: boolean;
  showDetails: boolean;
  hovered: boolean;
  keyboardFocused: boolean;
}

/**
 * Returns the auto-dismiss delay in milliseconds, or `null` when the outcome bar must stay open
 * (persistent warning, open details list, pointer over the list or buttons, or keyboard focus inside).
 * Once the blocking condition ends (for example closing the details list), the caller starts a fresh timer
 * for the full returned duration.
 */
export function outcomeAutoDismissDelayMs(input: OutcomeAutoDismissInput): number | null {
  if (!input.hasOutcome || input.persistent || input.showDetails || input.hovered || input.keyboardFocused) {
    return null;
  }
  return input.zero ? 5500 : 8000;
}

export interface OutcomeSelectionLike {
  isCollapsed: boolean;
  anchorNode: Node | null;
  focusNode: Node | null;
  toString(): string;
}

/**
 * True when the browser currently has a non-empty text selection inside a connected `.command-outcome-details`
 * element so Ctrl+C / Cmd+C copies the selected text instead of running COPYCLIP on drawing objects.
 */
export function hasOutcomeDetailsTextSelection(sel: OutcomeSelectionLike | null | undefined): boolean {
  if (!sel || sel.isCollapsed || sel.toString().length === 0) return false;
  const inConnectedDetails = (node: Node | null): boolean => {
    if (!node) return false;
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!el || ('isConnected' in el && !el.isConnected)) return false;
    return Boolean(el.closest?.('.command-outcome-details'));
  };
  return inConnectedDetails(sel.anchorNode) || inConnectedDetails(sel.focusNode);
}

export interface OutcomeRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface OutcomeBarClearanceInput {
  viewport: OutcomeRectLike;
  barLeft: number;
  barRight: number;
  baseBottom?: number;
  gap?: number;
  /** Bottom-anchored notices (such as the save/file notice in `.cad-cli`) that can rise into the viewport. */
  notices: readonly OutcomeRectLike[];
}

/**
 * Computes the CSS `bottom` offset (px inside `.cad-viewport`) and max details list height for
 * `.command-outcome-bar` so an open details list never covers a tall save banner rising above `.cad-cli`.
 */
export function computeOutcomeBarBottom(input: OutcomeBarClearanceInput): { bottom: number; maxDetailsHeight: number } {
  const baseBottom = input.baseBottom ?? 12;
  const gap = input.gap ?? 8;
  let bottom = baseBottom;
  for (const n of input.notices) {
    if (n.right <= n.left || n.bottom <= n.top) continue;
    if (!(n.left < input.barRight && n.right > input.barLeft)) continue;
    const intrusion = input.viewport.bottom - n.top;
    if (intrusion > 0) {
      bottom = Math.max(bottom, Math.ceil(intrusion + gap));
    }
  }
  const viewportHeight = Math.max(0, input.viewport.bottom - input.viewport.top);
  const maxBottom = Math.max(baseBottom, Math.floor(viewportHeight - 96));
  bottom = Math.min(bottom, maxBottom);
  const roomForDetails = Math.max(48, Math.floor(viewportHeight - bottom - 76));
  const maxDetailsHeight = Math.min(96, roomForDetails);
  return { bottom, maxDetailsHeight };
}

/**
 * True when the result bar, placed `bottom` px above the viewport's bottom edge, would cover one of `points` (screen
 * px). A DIST / AREA result must never hide the point just measured to (stregtype-indgang-01); the bar then moves up.
 */
export function outcomeBarCoversPoint(input: {
  viewport: { top: number; bottom: number };
  bar: { left: number; right: number; height: number };
  bottom: number;
  points: readonly { x: number; y: number }[];
  margin?: number;
}): boolean {
  const m = input.margin ?? 12;
  const barBottom = input.viewport.bottom - input.bottom;
  const barTop = barBottom - input.bar.height;
  return input.points.some(
    (p) => p.x >= input.bar.left - m && p.x <= input.bar.right + m && p.y >= barTop - m && p.y <= barBottom + m,
  );
}
