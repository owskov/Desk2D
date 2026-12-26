import { describe, expect, it, vi } from 'vitest';
import { createBlankDocument } from '@core/index';
import { PanelUndo } from './panelUndo';
import type { ActiveDialog } from './Dialogs';
import type { ToolPanelId } from './ToolDock';

const panels = [
  'find', 'spell', 'array', 'count', 'preflight', 'views', 'purge', 'qselect', 'trace', 'styles',
  'workingDrawing', 'plot', 'v4Studio', 'camStudio', 'v5Studio', 'dataLink', 'nesting', 'engrave',
  'splitParts', 'laserClean', 'fingerBox', 'aiToLaser', 'block', 'insert', 'bedit', 'hatch', 'mtext',
  'table', 'superhatch', 'package', 'scripting', 'compare', 'extract', 'palettes', 'tolerance',
  'xref', 'layouts', 'aliases', 'field', 'attributes', 'wireReport', 'wblock',
] satisfies (ActiveDialog | ToolPanelId)[];

describe.each(panels)('%s history', name => {
  it('resumes only in the original tab or block session after a round trip', () => {
    const before = createBlankDocument(), after = createBlankDocument();
    const block = Symbol();
    for (const owner of ['tab-a', block]) {
      const panel = new PanelUndo(name.toUpperCase(), [before], [after], owner);
      const restore = vi.fn(), replay = vi.fn();
      panel.record(restore, replay);
      expect(panel.forOwner('tab-b')).toBeNull();
      expect(panel.forOwner(Symbol())).toBeNull();
      expect(panel.forOwner(owner === block ? 'tab-a' : block)).toBeNull();
      const back = panel.forOwner(owner)!;
      expect(back.canUndoDocument([before])).toBe(false);
      expect(back.canRedoDocument([after])).toBe(false);
      back.undo([before], new Set());
      expect(restore).toHaveBeenCalledOnce();
      expect(back.redoDraft([after])).toBe(true);
      expect(replay).toHaveBeenCalledOnce();
      expect(back.canRedoDocument([after])).toBe(false);
      expect(back.forOwner('new-tab-in-same-slot')).toBeNull();
    }
  });
});

it('can redo the ARRAY selection before the options without touching older drawing history', () => {
  const drawing = createBlankDocument();
  const panel = new PanelUndo('ARRAY', [drawing], [drawing]);
  const selected = new Set(['a', 'b']);
  const select = vi.fn(), replay = vi.fn();
  panel.record(() => {}, replay);
  panel.undo([drawing], selected);
  expect(panel.undo([drawing], selected)?.selection).toEqual(new Set());
  expect(panel.redoDraft([drawing], select)).toBe(true);
  expect(select).toHaveBeenCalledWith(selected);
  expect(replay).not.toHaveBeenCalled();
  expect(panel.redoDraft([drawing], select)).toBe(true);
  expect(replay).toHaveBeenCalledOnce();
  expect(panel.canRedoDocument([drawing])).toBe(false);
});

it('keeps form and document order across a combined Plot edit, Undo and Redo', async () => {
  const a = createBlankDocument(), b = createBlankDocument(), c = createBlankDocument();
  const p = new PanelUndo('PLOT', [a]);
  const calls: string[] = [];
  p.record(() => calls.push('-fit'), () => calls.push('+fit'));
  p.sync([a, b], []);
  await Promise.resolve();
  p.record(() => calls.push('-title'), () => calls.push('+title'));
  p.undo([a, b], new Set());
  expect(p.undo([a, b], new Set())).toBeNull();
  p.sync([a], [c]);
  expect(p.redoDraft([c])).toBe(false);
  expect(p.canRedoDocument([c])).toBe(true);
  p.sync([a, b], []);
  expect(p.redoDraft([])).toBe(true);
  expect(calls).toEqual(['-title', '-fit', '+fit', '+title']);
  p.undo([a, b], new Set());
  p.record(() => {});
  expect(p.redoDraft([])).toBe(false);
});
