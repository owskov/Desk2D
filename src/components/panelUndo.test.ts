import { describe, expect, it, vi } from 'vitest';
import { createBlankDocument } from '@core/index';
import { PanelUndo } from './panelUndo';

describe('Command panel history', () => {
  it('restores a multi-field action together, then selection, then stops at the opening snapshot', async () => {
    const stack = [createBlankDocument()];
    const history = new PanelUndo('ARRAY', stack);
    const selection = new Set(['a', 'b']);
    const restoreX = vi.fn(), restoreY = vi.fn(), restoreMode = vi.fn();
    history.record(restoreMode);
    await Promise.resolve();
    history.record(restoreX);
    history.record(restoreY);
    expect(history.undo(stack, selection)?.selection).toBeUndefined();
    expect(restoreX).toHaveBeenCalledOnce();
    expect(restoreY).toHaveBeenCalledOnce();
    expect(restoreMode).not.toHaveBeenCalled();
    history.undo(stack, selection);
    expect(restoreMode).toHaveBeenCalledOnce();
    expect(history.undo(stack, selection)?.selection).toEqual(new Set());
    expect(history.undo(stack, new Set())?.logs[0]).toContain('Nothing to undo');
    expect(history.canUndoDocument(stack)).toBe(false);
  });

  it('keeps an empty laser plan silent without swallowing an Apply or losing Redo', () => {
    const stack = [createBlankDocument()];
    const history = new PanelUndo('AITOLASER', stack);
    const selection = new Set(['part']);
    const restore = vi.fn(), replay = vi.fn();
    expect(history.undo(stack, selection)?.logs).toEqual([]);
    history.record(restore, replay);
    history.undo(stack, selection);
    expect(restore).toHaveBeenCalledOnce();
    expect(history.undo(stack, selection)?.logs).toEqual([]);
    expect(history.canUndoDocument(stack)).toBe(false);
    expect(history.redoDraft([])).toBe(true);
    expect(replay).toHaveBeenCalledOnce();
    const applied = [...stack, createBlankDocument()];
    history.sync(applied);
    expect(history.undo(applied, selection)).toBeNull();
  });

  it('can undo its own two edits at a capped depth but never a pre-existing edit', () => {
    const a = createBlankDocument(), b = createBlankDocument(), c = createBlankDocument(), d = createBlankDocument();
    const history = new PanelUndo('CAMSTUDIO', [a, b]);
    for (const stack of [[c, d], [c]]) {
      history.sync(stack);
      expect(history.undo(stack, new Set())).toBeNull();
    }
    for (const stack of [[a, b], [a], []]) {
      history.sync(stack);
      expect(history.undo(stack, new Set())?.logs[0]).toContain('Nothing to undo');
    }
  });

  it('undoes later options first, then a plot repair and its form change as one', async () => {
    const stack = [createBlankDocument()];
    const history = new PanelUndo('PLOT', stack);
    const after = [...stack, createBlankDocument()];
    const restoreFit = vi.fn(), restoreOption = vi.fn();
    history.record(restoreFit);
    history.sync(after);
    await Promise.resolve();
    history.record(restoreOption);
    expect(history.undo(after, new Set())).not.toBeNull();
    expect(restoreOption).toHaveBeenCalledOnce();
    expect(restoreFit).not.toHaveBeenCalled();
    expect(history.undo(after, new Set())).toBeNull();
    expect(restoreFit).toHaveBeenCalledOnce();
    history.sync(stack);
    expect(history.undo(stack, new Set())?.logs[0]).toContain('Nothing to undo');
  });
});
