import { COMMAND_CATALOG } from './commands';

/**
 * Names for the Undo/Redo history lines ("UNDO: Join (2 → 1)", "REDO: Line"), kept beside the history snapshots without changing them.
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

const CATALOG_LABEL_BY_CMD = new Map<string, string>(
  COMMAND_CATALOG.map((meta) => [meta.name.toUpperCase(), meta.label]),
);

const COMMAND_UNDO_ALIASES: Readonly<Record<string, string>> = {
  '-ARRAY': 'ARRAY',
  '-LAYER': 'LAYER',
  PLACEBLOCK: 'INSERT',
  PLACETABLE: 'TABLE',
  PASTEPLACE: 'PASTECLIP',
  ENGRAVEPLACE: 'ENGRAVETEXT',
  HELIX: 'SPIRAL',
};

const CONSTRAINT_KIND_COMMANDS: Readonly<Record<string, string>> = {
  horizontal: 'GCHORIZONTAL',
  vertical: 'GCVERTICAL',
  parallel: 'GCPARALLEL',
  perpendicular: 'GCPERPENDICULAR',
  equal: 'GCEQUAL',
  tangent: 'GCTANGENT',
  concentric: 'GCCONCENTRIC',
  coincident: 'GCCOINCIDENT',
  collinear: 'GCCOLLINEAR',
  fix: 'GCFIX',
  smooth: 'GCSMOOTH',
  symmetric: 'GCSYMMETRIC',
  distance: 'DCDISTANCE',
  horizontal_distance: 'DCHORIZ',
  vertical_distance: 'DCVERT',
  radius: 'DCRADIUS',
  diameter: 'DCDIAMETER',
  angle: 'DCANGLE',
};

/** Rejects empty strings, empty parentheses, and raw internal ALL_CAPS_UNDERSCORE codes. Resolves bare command codes via COMMAND_CATALOG. */
export function sanitizeUndoLabel(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim().replace(/\s*\(\s*\)/g, '').trim();
  if (!cleaned) return undefined;
  const direct = CATALOG_LABEL_BY_CMD.get(cleaned.toUpperCase());
  if (direct && cleaned === cleaned.toUpperCase() && /^[A-Z0-9_-]+$/.test(cleaned)) {
    return direct;
  }
  // Never leak raw internal ALL_CAPS_UNDERSCORE identifiers (e.g. UX_PICK, BLOCK_PICK, INTERNAL_CODE).
  if (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(cleaned)) return undefined;
  return cleaned;
}

/**
 * Resolves a command's canonical name to its existing human-readable label from COMMAND_CATALOG.
 * Returns undefined when no known user-facing name exists, so Undo/Redo falls back to plain text.
 */
export function resolveCommandUndoLabel(
  cmdName: string | undefined | null,
  context?: { pendingText?: string; constraintKind?: string },
): string | undefined {
  if (!cmdName) return undefined;
  const key = cmdName.trim().toUpperCase();
  if (!key) return undefined;
  if (key === 'PLACEENTITIES' || key === 'PLACEENTS') {
    const inner = context?.pendingText?.trim().toUpperCase();
    if (!inner) return undefined;
    if (inner === 'PASTE') return CATALOG_LABEL_BY_CMD.get('PASTECLIP');
    return resolveCommandUndoLabel(inner);
  }
  if (key === 'CONSTRAIN_PICK' || key === 'CONSTRAINT_RESOLVE') {
    const mapped = context?.constraintKind ? CONSTRAINT_KIND_COMMANDS[context.constraintKind] : undefined;
    return (mapped && CATALOG_LABEL_BY_CMD.get(mapped)) || 'Constraints';
  }
  const canonical = COMMAND_UNDO_ALIASES[key] ?? key;
  return CATALOG_LABEL_BY_CMD.get(canonical);
}

/** Human-readable undo label for COPY: "Copy" for 1 copy, "Copy (N copies)" for multiple. */
export function formatCopyUndoLabel(count: number): string {
  return count > 1 ? `Copy (${count} copies)` : 'Copy';
}

function put(names: WeakMap<object, string>, snapshot: object, label: string | undefined): void {
  const safe = sanitizeUndoLabel(label);
  if (safe) names.set(snapshot, safe);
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

/**
 * Collapses the contiguous top snapshots of a single repeating session (e.g. COPY with N copies) into one undo step,
 * naming the retained pre-command snapshot with `collapsedLabel`. Unrelated edits interleaved between copies are never
 * touched. Marks and group indices are pruned to the resulting stack length.
 */
export function collapseUndoSessionSnapshots<T extends object>(
  undoStack: readonly T[],
  sessionSnapshots: readonly T[],
  undoGroupStarts: readonly number[],
  undoMarks: readonly number[],
  labelForCount: (count: number) => string,
): { undoStack: T[]; undoGroupStarts: number[]; undoMarks: number[]; collapsedCount: number } {
  if (undoStack.length === 0 || sessionSnapshots.length === 0) {
    return {
      undoStack: undoStack as T[],
      undoGroupStarts: undoGroupStarts as number[],
      undoMarks: undoMarks as number[],
      collapsedCount: 0,
    };
  }
  const sessionSet = new Set<object>(sessionSnapshots);
  let contiguous = 0;
  for (let i = undoStack.length - 1; i >= 0; i--) {
    if (sessionSet.has(undoStack[i])) contiguous++;
    else break;
  }
  if (contiguous === 0) {
    return {
      undoStack: undoStack as T[],
      undoGroupStarts: undoGroupStarts as number[],
      undoMarks: undoMarks as number[],
      collapsedCount: 0,
    };
  }
  const retainedIndex = undoStack.length - contiguous;
  const retainedSnapshot = undoStack[retainedIndex];
  nameUndoStep(retainedSnapshot, labelForCount(contiguous));
  if (contiguous === 1) {
    return {
      undoStack: undoStack as T[],
      undoGroupStarts: undoGroupStarts as number[],
      undoMarks: undoMarks as number[],
      collapsedCount: 1,
    };
  }
  const collapsed = undoStack.slice(0, retainedIndex + 1);
  const maxLen = collapsed.length;
  return {
    undoStack: collapsed,
    undoGroupStarts: undoGroupStarts.filter((idx) => idx >= 0 && idx <= maxLen),
    undoMarks: undoMarks.filter((idx) => idx >= 0 && idx <= maxLen),
    collapsedCount: contiguous,
  };
}
