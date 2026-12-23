import { describe, expect, it } from 'vitest';
import { isUntouchedStartTab, placeOpenedTab, type StartTabLike } from './startDrawingTab';

const tab = (tabId: string, extra: Partial<StartTabLike> = {}): StartTabLike => ({
  tabId,
  dirty: false,
  editRevision: 0,
  beditSession: null,
  undoStack: [],
  ...extra,
});

describe('opening a file next to the start drawing (bank-f-035)', () => {
  const start = tab('start');

  it('replaces the untouched start drawing, the same way for every way of opening (Open, drop, OS)', () => {
    const opened = tab('opened', { sourceFileName: 'plan.dxf' });
    expect(placeOpenedTab([start], opened, 'start')).toEqual([opened]);
  });

  it('opens several files in one go: the first replaces the start drawing, the rest are added', () => {
    const a = tab('a', { sourceFileName: 'a.dxf' });
    const b = tab('b', { sourceFileName: 'b.dxf' });
    const afterFirst = placeOpenedTab([start], a, 'start');
    expect(placeOpenedTab(afterFirst, b, 'start')).toEqual([a, b]);
  });

  it.each([
    ['edited', { editRevision: 1 }],
    ['unsaved', { dirty: true }],
    ['edited and then undone', { editRevision: 2 }],
    ['with undo history', { undoStack: [{}] }],
    ['in the Block Editor', { beditSession: {} }],
    ['opened from a file', { sourceFileName: 'mine.f2d' }],
    ['holding an opened source file', { openedSourceFile: {} }],
  ] as const)('keeps a start drawing that is %s', (_label, change) => {
    const touched = tab('start', change);
    const opened = tab('opened');
    expect(isUntouchedStartTab([touched], 'start')).toBe(false);
    expect(placeOpenedTab([touched], opened, 'start')).toEqual([touched, opened]);
  });

  it('never replaces when other tabs are open or the only tab is not the start drawing', () => {
    const other = tab('other');
    const opened = tab('opened');
    expect(placeOpenedTab([start, other], opened, 'start')).toEqual([start, other, opened]);
    expect(placeOpenedTab([other], opened, 'start')).toEqual([other, opened]);
  });
});
