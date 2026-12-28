/**
 * How many Undo steps a drawing keeps (fortryd-graense, skabelon-indgange-01).
 *
 * A step is a whole-drawing snapshot, but objects a step did not change are shared with its neighbours. So a step
 * costs one reference per object plus the objects it changed. Measured in Edge (26/12, synthetic drawings): about
 * 12 KB a step on the 130-object sample and 243 KB a step on a drawing with 31,000 objects. The history keeps as many
 * of the newest steps as fit in UNDO_MEMORY_BUDGET_BYTES, never fewer than MIN_UNDO_STEPS (the old fixed limit, so
 * heavy drawings use no more memory than before) and never more than MAX_UNDO_STEPS.
 */

export const MIN_UNDO_STEPS = 80;
export const MAX_UNDO_STEPS = 1000;
/** About what 80 steps of the 31,000-object drawing took before (19 MB): such drawings stay at 80. */
export const UNDO_MEMORY_BUDGET_BYTES = 20_000_000;

const REFERENCE_BYTES = 8;
const STEP_BASE_BYTES = 8_192;
const CHANGED_OBJECT_BYTES = 240;

interface UndoSnapshotLike {
  readonly entities: readonly unknown[];
}

const stepBytes = new WeakMap<object, number>();

/**
 * Estimated memory of `snapshot` on top of the step before it: references to all its objects, plus the objects that
 * differ from `older` at the same position. Cached per snapshot (they never change). No allocation.
 */
export function undoStepBytes(snapshot: UndoSnapshotLike, older?: UndoSnapshotLike): number {
  const cached = stepBytes.get(snapshot);
  if (cached !== undefined) return cached;
  const now = snapshot.entities;
  let changed = 0;
  if (older && older.entities !== now) {
    const before = older.entities;
    for (let i = 0; i < now.length; i++) if (now[i] !== before[i]) changed++;
  }
  const bytes = STEP_BASE_BYTES + now.length * REFERENCE_BYTES + changed * CHANGED_OBJECT_BYTES;
  stepBytes.set(snapshot, bytes);
  return bytes;
}

/** How many of the newest snapshots of `stack` (oldest first) to keep. */
export function undoStepsToKeep(stack: readonly UndoSnapshotLike[]): number {
  if (stack.length <= MIN_UNDO_STEPS) return stack.length;
  let total = 0;
  let kept = 0;
  for (let i = stack.length - 1; i >= 0 && kept < MAX_UNDO_STEPS; i--) {
    total += undoStepBytes(stack[i], stack[i - 1]);
    if (kept >= MIN_UNDO_STEPS && total > UNDO_MEMORY_BUDGET_BYTES) break;
    kept++;
  }
  return kept;
}

/** Undo stacks that lost their oldest steps when they were made (read once per tab to tell the user). */
const trimmedStacks = new WeakSet<object>();

export function markTrimmedUndoStack(stack: readonly unknown[]): void {
  trimmedStacks.add(stack);
}

export function isTrimmedUndoStack(stack: readonly unknown[]): boolean {
  return trimmedStacks.has(stack);
}

/** The history line shown the first time a drawing loses its oldest Undo step. */
export function undoTrimmedLine(kept: number): string {
  return `UNDO: Desk2D keeps the last ${kept} steps of this drawing. Older steps are removed as you work; the drawing itself does not change.`;
}

/** Undo with nothing left, in a drawing that lost old steps. */
export function undoExhaustedLine(kept: number): string {
  return `Nothing more to undo: only the last ${kept} steps of this drawing are kept. Older steps were removed.`;
}
