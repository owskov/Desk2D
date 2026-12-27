import { describe, expect, it } from 'vitest';
import { isReplaceableOnlyTab, isUntouchedStartTab, placeOpenedTab, type StartTabLike } from './startDrawingTab';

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

describe('opening a file while the only tab is a new, empty drawing (faner-samme-navn)', () => {
  // Quick setup's "Empty drawing", or closing the last tab, makes a new tab that already carries the name of its
  // first save (Drawing1.f2d). It is no file, so the opened file takes its place, exactly as after "Skip".
  const fresh = tab('fresh', { newDrawing: true, sourceFileName: 'Drawing1.f2d' });

  it('still offers recovery over a blank startup tab with a suggested file name', () => {
    expect(isUntouchedStartTab([fresh], 'fresh')).toBe(true);
    expect(isUntouchedStartTab([{ ...fresh, newDrawing: undefined }], 'fresh')).toBe(false);
    expect(isUntouchedStartTab([{ ...fresh, fromTemplate: 'Plan' }], 'fresh')).toBe(false);
  });

  it('lets the opened file take the place of the untouched new drawing', () => {
    const opened = tab('opened', { sourceFileName: 'Drawing1.f2d' });
    expect(isReplaceableOnlyTab([fresh], 'start')).toBe(true);
    expect(placeOpenedTab([fresh], opened, 'start')).toEqual([opened]);
  });

  it.each([
    ['edited', { editRevision: 1 }],
    ['unsaved', { dirty: true }],
    ['with undo history', { undoStack: [{}] }],
    ['in the Block Editor', { beditSession: {} }],
    ['holding an opened source file', { openedSourceFile: {} }],
  ] as const)('keeps a new drawing that is %s, so no work is lost', (_label, change) => {
    const worked = { ...fresh, ...change };
    const opened = tab('opened', { sourceFileName: 'Drawing1.f2d' });
    expect(isReplaceableOnlyTab([worked], 'start')).toBe(false);
    expect(placeOpenedTab([worked], opened, 'start')).toEqual([worked, opened]);
  });

  it('keeps a new drawing that is not the only tab', () => {
    const other = tab('other', { sourceFileName: 'Plan.dxf' });
    const opened = tab('opened', { sourceFileName: 'Drawing1.f2d' });
    expect(placeOpenedTab([fresh, other], opened, 'start')).toEqual([fresh, other, opened]);
  });
});

describe('opening a file next to a template tab (skabelon-faner-gem-01)', () => {
  const fromFileTemplate = tab('tpl-file', {
    newDrawing: true,
    sourceFileName: 'Drawing1.f2d',
    fromTemplate: 'CompanyA2.f2dt',
  });
  const fromDwtTemplate = tab('tpl-dwt', {
    newDrawing: true,
    sourceFileName: 'Drawing1.f2d',
    fromTemplate: 'CompanySheet.dwt',
  });
  const fromChosenTemplate = tab('tpl-chosen', {
    newDrawing: true,
    sourceFileName: 'Drawing1.f2d',
    fromTemplate: 'Empty Floor Plan Sheet (mm, 1:50)',
  });
  const fromStartupTemplate = tab('start', {
    fromTemplate: 'Empty Floor Plan Sheet (mm, 1:50)',
  });

  it.each([
    ['.f2dt template', fromFileTemplate],
    ['.dwt template', fromDwtTemplate],
    ['chosen built-in template (A3 floor plan)', fromChosenTemplate],
    ['startup chosen built-in template', fromStartupTemplate],
  ] as const)('never replaces an untouched tab from a %s when opening another drawing', (_label, tplTab) => {
    const opened = tab('opened', { sourceFileName: 'SecondDrawing.dxf' });
    expect(isReplaceableOnlyTab([tplTab], 'start')).toBe(false);
    expect(placeOpenedTab([tplTab], opened, 'start')).toEqual([tplTab, opened]);
  });

  it('keeps both tabs when opening a template file and a drawing together from an untouched blank start', () => {
    const blank = tab('fresh', { newDrawing: true, sourceFileName: 'Drawing1.f2d' });
    const second = tab('second', { sourceFileName: 'SecondDrawing.dxf' });
    const afterTemplate = placeOpenedTab([blank], fromFileTemplate, 'start');
    expect(afterTemplate).toEqual([fromFileTemplate]);
    expect(placeOpenedTab(afterTemplate, second, 'start')).toEqual([fromFileTemplate, second]);
  });
});
