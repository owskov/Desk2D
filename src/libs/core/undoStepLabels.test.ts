import { describe, expect, it } from 'vitest';
import { moveRedoNameToUndo, moveUndoNameToRedo, nameUndoStep, undoStepName } from './undoStepLabels';

/** The stack moves of App.tsx (commit, applyUndoOnTab, handleRedo) on plain snapshot objects. */
function history() {
  let current: object = { v: 0 };
  let undo: object[] = [];
  let redo: object[] = [];
  return {
    change(label?: string) {
      nameUndoStep(current, label);
      undo = [...undo, current];
      redo = [];
      current = { v: undo.length };
    },
    undo(): string | undefined {
      const previous = undo[undo.length - 1];
      const redoSnapshot = current;
      const label = moveUndoNameToRedo(previous, redoSnapshot);
      undo = undo.slice(0, -1);
      redo = [...redo, redoSnapshot];
      current = { ...previous };
      return label;
    },
    redo() {
      const next = redo[redo.length - 1];
      const undoSnapshot = current;
      moveRedoNameToUndo(next, undoSnapshot);
      undo = [...undo, undoSnapshot];
      redo = redo.slice(0, -1);
      current = { ...next };
    },
    get redoDepth() {
      return redo.length;
    },
  };
}

describe('undo step labels', () => {
  it('keeps the name through Undo → Redo → Undo', () => {
    const h = history();
    h.change('A');
    h.change('B');
    expect(h.undo()).toBe('B');
    h.redo();
    expect(h.undo()).toBe('B');
    expect(h.undo()).toBe('A');
  });

  it('keeps both names through two steps back and forth', () => {
    const h = history();
    h.change('A');
    h.change('B');
    expect(h.undo()).toBe('B');
    expect(h.undo()).toBe('A');
    h.redo();
    h.redo();
    expect(h.undo()).toBe('B');
    h.redo();
    expect(h.undo()).toBe('B');
    expect(h.undo()).toBe('A');
    h.redo();
    expect(h.undo()).toBe('A');
  });

  it('drops the redo names when a new change clears the redo stack', () => {
    const h = history();
    h.change('A');
    h.change('B');
    expect(h.undo()).toBe('B');
    h.change();
    expect(h.redoDepth).toBe(0);
    expect(h.undo()).toBeUndefined();
    expect(h.undo()).toBe('A');
    h.redo();
    h.redo();
    expect(h.undo()).toBeUndefined();
    expect(h.undo()).toBe('A');
  });

  it('leaves unnamed steps unnamed instead of borrowing a neighbour', () => {
    const h = history();
    h.change('A');
    h.change();
    h.change('C');
    expect(h.undo()).toBe('C');
    expect(h.undo()).toBeUndefined();
    h.redo();
    expect(h.undo()).toBeUndefined();
    expect(h.undo()).toBe('A');
  });

  it('is idempotent when a state updater runs twice', () => {
    const before = {};
    nameUndoStep(before, 'A');
    nameUndoStep(before, 'A');
    const redoSnapshot = {};
    expect(moveUndoNameToRedo(before, redoSnapshot)).toBe('A');
    expect(moveUndoNameToRedo(before, redoSnapshot)).toBe('A');
    const again = {};
    expect(moveRedoNameToUndo(redoSnapshot, again)).toBe('A');
    expect(moveRedoNameToUndo(redoSnapshot, again)).toBe('A');
    expect(undoStepName(again)).toBe('A');
    nameUndoStep(again, undefined);
    expect(undoStepName(again)).toBeUndefined();
  });
});
