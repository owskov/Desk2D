/**
 * Names for the Undo/Redo history lines ("UNDO: Join (2 → 1)"), kept beside the history snapshots without changing them.
 *
 * An undo snapshot is named after the change that followed it; a redo snapshot after the change that leads to it.
 * Undo moves the name to the new redo snapshot and Redo moves it back to the new undo snapshot, so the name follows its
 * step through any number of Undo/Redo steps (Ctrl+Z, Ctrl+Y, UNDO n, UNDO Back). When a new change clears the redo
 * stack, its snapshots and their names go with it. Snapshots without a name (steps that never had one) stay unnamed.
 *
 * Keyed by snapshot identity, so every call is idempotent (safe inside React state updaters, which StrictMode runs twice).
 */
const undoNames = new WeakMap<object, string>();
const redoNames = new WeakMap<object, string>();

function put(names: WeakMap<object, string>, snapshot: object, label: string | undefined): void {
  if (label) names.set(snapshot, label);
  else names.delete(snapshot);
}

/** A change pushed `undoSnapshot` onto the undo stack; `label` names that change (undefined: no name). */
export function nameUndoStep(undoSnapshot: object, label: string | undefined): void {
  put(undoNames, undoSnapshot, label);
}

/** The name of the change that followed `undoSnapshot`, if it has one. */
export function undoStepName(undoSnapshot: object | undefined): string | undefined {
  return undoSnapshot ? undoNames.get(undoSnapshot) : undefined;
}

/** Undo restored `undoneSnapshot` and pushed `redoSnapshot`: the step keeps its name for a later Redo. Returns the name. */
export function moveUndoNameToRedo(undoneSnapshot: object, redoSnapshot: object): string | undefined {
  const label = undoNames.get(undoneSnapshot);
  put(redoNames, redoSnapshot, label);
  return label;
}

/** Redo restored `redoneSnapshot` and pushed `undoSnapshot`: the step keeps its name for the next Undo. Returns the name. */
export function moveRedoNameToUndo(redoneSnapshot: object, undoSnapshot: object): string | undefined {
  const label = redoNames.get(redoneSnapshot);
  put(undoNames, undoSnapshot, label);
  return label;
}
