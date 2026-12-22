import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from './index';
import { changesSavedContentWithoutUndo, fileWriteSeq, matchesSavedCopy, noteFileWrite, sameDrawingContent, withConfirmedCopy, withSavedCopies, type SavedDrawingCopy } from './savedDrawing';

interface Tab {
  tabId: string;
  doc: CadDocument;
  dirty: boolean;
  sourceFileName?: string;
  beditSession?: { dirty: boolean } | null;
  savedCopy?: SavedDrawingCopy | null;
  undo: CadDocument[];
  redo: CadDocument[];
}

let nextId = 0;
const line = (): CadEntity => ({ id: `L${++nextId}`, type: 'line', layer: '0', start: { x: 0, y: 0 }, end: { x: 10, y: nextId } } as unknown as CadEntity);

// The same transitions App.tsx makes: every list change passes withSavedCopies, an edit marks the tab unsaved,
// and Undo/Redo clear the mark only when matchesSavedCopy holds for the resulting tab.
const apply = (tabs: Tab[], id: string, change: (t: Tab) => Tab) => withSavedCopies(tabs.map(t => (t.tabId === id ? change(t) : t)));
const edit = (t: Tab): Tab => ({ ...t, doc: { ...t.doc, entities: [...t.doc.entities, line()] }, undo: [...t.undo, t.doc], redo: [], dirty: true });
const settle = (t: Tab): Tab => { const r = { ...t, dirty: true }; return matchesSavedCopy(r) ? { ...r, dirty: false } : r; };
const undo = (t: Tab): Tab => settle({ ...t, doc: { ...t.undo[t.undo.length - 1], camera: t.doc.camera, activeTraceId: null }, undo: t.undo.slice(0, -1), redo: [...t.redo, t.doc] });
const redo = (t: Tab): Tab => settle({ ...t, doc: { ...t.redo[t.redo.length - 1], camera: t.doc.camera, activeTraceId: null }, redo: t.redo.slice(0, -1), undo: [...t.undo, t.doc] });
const save = (t: Tab, name = t.sourceFileName!): Tab => { noteFileWrite(name); return { ...t, dirty: false, sourceFileName: name }; };
const opened = (name: string): Tab[] => withSavedCopies([{ tabId: name, doc: createBlankDocument(name.replace(/\..*/, ''), 'mm'), dirty: false, sourceFileName: name, undo: [], redo: [] }]);
const tab = (tabs: Tab[], id: string) => tabs.find(t => t.tabId === id)!;

describe('unsaved mark after Undo and Redo', () => {
  it('edit, undo: clean again; redo: unsaved again', () => {
    let tabs = opened('a.f2d');
    tabs = apply(tabs, 'a.f2d', edit);
    expect(tab(tabs, 'a.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'a.f2d', undo);
    expect(tab(tabs, 'a.f2d').dirty).toBe(false);
    tabs = apply(tabs, 'a.f2d', redo);
    expect(tab(tabs, 'a.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'a.f2d', undo);
    expect(tab(tabs, 'a.f2d').dirty).toBe(false);
  });

  it('the saved copy follows the current drawing once it is clean again, so the older object is not kept', () => {
    let tabs = opened('m.f2d');
    tabs = apply(tabs, 'm.f2d', edit);
    tabs = apply(tabs, 'm.f2d', undo);
    const t = tab(tabs, 'm.f2d');
    expect(t.dirty).toBe(false);
    expect(t.savedCopy?.doc).toBe(t.doc);
    tabs = apply(tabs, 'm.f2d', redo);
    expect(tab(tabs, 'm.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'm.f2d', undo);
    expect(tab(tabs, 'm.f2d').dirty).toBe(false);
  });

  it('edit, save, undo: unsaved, because the file holds the edit; redo returns to the file', () => {
    let tabs = opened('b.dxf');
    tabs = apply(tabs, 'b.dxf', edit);
    tabs = apply(tabs, 'b.dxf', t => save(t));
    expect(tab(tabs, 'b.dxf').dirty).toBe(false);
    tabs = apply(tabs, 'b.dxf', undo);
    expect(tab(tabs, 'b.dxf').dirty).toBe(true);
    tabs = apply(tabs, 'b.dxf', redo);
    expect(tab(tabs, 'b.dxf').dirty).toBe(false);
  });

  it('Save As keeps the new file as reference', () => {
    let tabs = opened('c.f2d');
    tabs = apply(tabs, 'c.f2d', edit);
    tabs = apply(tabs, 'c.f2d', t => save(t, 'c-copy.f2d'));
    tabs = apply(tabs, 'c.f2d', undo);
    expect(tab(tabs, 'c.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'c.f2d', redo);
    expect(tab(tabs, 'c.f2d').dirty).toBe(false);
  });

  it('a write to the file that did not settle the tab means the file may differ: no clean mark from Undo', () => {
    let tabs = opened('d.dxf');
    tabs = apply(tabs, 'd.dxf', edit);
    noteFileWrite('C:/work/d.dxf'); // e.g. lossy copy or export over the original, tab stays unsaved
    tabs = apply(tabs, 'd.dxf', undo);
    expect(tab(tabs, 'd.dxf').dirty).toBe(true);
  });

  it('two tabs: saving one does not change the reference of the other', () => {
    let tabs = [...opened('e.f2d'), ...opened('f.f2d')];
    tabs = apply(tabs, 'e.f2d', edit);
    tabs = apply(tabs, 'f.f2d', edit);
    tabs = apply(tabs, 'f.f2d', t => save(t));
    tabs = apply(tabs, 'e.f2d', undo);
    expect(tab(tabs, 'e.f2d').dirty).toBe(false);
    tabs = apply(tabs, 'f.f2d', undo);
    expect(tab(tabs, 'f.f2d').dirty).toBe(true);
  });

  it('a change without undo history (rename, settings, imported content) keeps the mark after undoing a later edit', () => {
    for (const change of [
      (t: Tab): Tab => ({ ...t, doc: { ...t.doc, name: 'Renamed' }, sourceFileName: 'Renamed.f2d', dirty: true }),
      (t: Tab): Tab => ({ ...t, doc: { ...t.doc, settings: { ...t.doc.settings, ltscale: 7 } }, dirty: true }),
      (t: Tab): Tab => ({ ...t, doc: { ...t.doc, namedViews: [...t.doc.namedViews, { id: 'v', name: 'V' } as never] }, dirty: true }),
      (t: Tab): Tab => ({ ...t, doc: { ...t.doc, entities: [...t.doc.entities, line()] }, undo: [], redo: [], dirty: true }),
    ]) {
      let tabs = opened('g.f2d');
      tabs = apply(tabs, 'g.f2d', change);
      tabs = apply(tabs, 'g.f2d', edit);
      tabs = apply(tabs, 'g.f2d', undo);
      expect(tab(tabs, 'g.f2d').dirty).toBe(true);
    }
  });

  it('an open block editor or a tab without a saved copy never becomes clean', () => {
    const [base] = opened('h.f2d');
    expect(matchesSavedCopy({ ...base, beditSession: { dirty: false } })).toBe(false);
    expect(matchesSavedCopy({ ...base, savedCopy: null })).toBe(false);
    expect(matchesSavedCopy(base)).toBe(true);
  });

  it('a tab that starts unsaved (restored or split parts) has no saved copy', () => {
    const [restored] = withSavedCopies([{ ...opened('i.f2d')[0], savedCopy: undefined, dirty: true }]);
    expect(restored.savedCopy).toBeUndefined();
    expect(matchesSavedCopy(restored)).toBe(false);
  });
});

describe('a download confirmed after later edits', () => {
  // Save downloads the drawing; the user undoes, confirms the download, then redoes back to what was downloaded.
  it('makes the downloaded drawing the reference, so Redo back to it clears the mark', () => {
    let tabs = opened('d1.f2d');
    tabs = apply(tabs, 'd1.f2d', edit);
    const downloaded = tab(tabs, 'd1.f2d').doc;
    noteFileWrite('d1.f2d');
    const seq = fileWriteSeq();
    tabs = apply(tabs, 'd1.f2d', undo);
    expect(tab(tabs, 'd1.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'd1.f2d', t => withConfirmedCopy(t, downloaded, 'd1.f2d', seq));
    expect(tab(tabs, 'd1.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'd1.f2d', redo);
    expect(tab(tabs, 'd1.f2d').dirty).toBe(false);
    tabs = apply(tabs, 'd1.f2d', undo);
    expect(tab(tabs, 'd1.f2d').dirty).toBe(true);
  });

  it('clears the mark at once when the drawing is already back at the download', () => {
    let tabs = opened('d2.f2d');
    tabs = apply(tabs, 'd2.f2d', edit);
    const downloaded = tab(tabs, 'd2.f2d').doc;
    noteFileWrite('d2.f2d');
    const seq = fileWriteSeq();
    tabs = apply(tabs, 'd2.f2d', undo);
    tabs = apply(tabs, 'd2.f2d', redo);
    expect(tab(tabs, 'd2.f2d').dirty).toBe(true);
    tabs = apply(tabs, 'd2.f2d', t => withConfirmedCopy(t, downloaded, 'd2.f2d', seq));
    expect(tab(tabs, 'd2.f2d').dirty).toBe(false);
  });

  it('is not trusted after a later write to the same file, another file name or an open block editor', () => {
    let tabs = opened('d3.f2d');
    tabs = apply(tabs, 'd3.f2d', edit);
    const downloaded = tab(tabs, 'd3.f2d').doc;
    noteFileWrite('d3.f2d');
    const seq = fileWriteSeq();
    noteFileWrite('D3.F2D');
    tabs = apply(tabs, 'd3.f2d', undo);
    tabs = apply(tabs, 'd3.f2d', t => withConfirmedCopy(t, downloaded, 'd3.f2d', seq));
    tabs = apply(tabs, 'd3.f2d', redo);
    expect(tab(tabs, 'd3.f2d').dirty).toBe(true);
    const t = tab(tabs, 'd3.f2d');
    expect(withConfirmedCopy(t, t.doc, 'other.f2d', fileWriteSeq())).toBe(t);
    const bedit = { ...t, beditSession: { dirty: false } };
    expect(withConfirmedCopy(bedit, t.doc, 'd3.f2d', fileWriteSeq())).toBe(bedit);
  });
});

describe('changes without undo history', () => {
  const base = createBlankDocument('s', 'mm');
  it('units, scale-like settings and named views are unsaved work', () => {
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, units: 'cm' } })).toBe(true);
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, ltscale: 2 } })).toBe(true);
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, precision: base.settings.precision + 1 } })).toBe(true);
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, gridSpacing: base.settings.gridSpacing * 2 } })).toBe(true);
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, snapSpacing: base.settings.snapSpacing * 2 } })).toBe(true);
    const view = { id: 'v1', name: 'Front', camera: base.camera } as unknown as CadDocument['namedViews'][number];
    expect(changesSavedContentWithoutUndo(base, { ...base, namedViews: [view] })).toBe(true);
  });
  it('drafting aids, tool defaults and the view are not', () => {
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, gridVisible: !base.settings.gridVisible } })).toBe(false);
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings, ortho: !base.settings.ortho, filletRadius: 7 } })).toBe(false);
    expect(changesSavedContentWithoutUndo(base, { ...base, settings: { ...base.settings } })).toBe(false);
    expect(changesSavedContentWithoutUndo(base, { ...base, camera: { ...base.camera, zoom: base.camera.zoom * 2 } })).toBe(false);
    expect(changesSavedContentWithoutUndo(base, { ...base, namedViews: [...base.namedViews] })).toBe(false);
  });
});

describe('sameDrawingContent', () => {
  const doc = createBlankDocument('Plan', 'mm');
  it('ignores the view but not the drawing', () => {
    expect(sameDrawingContent(doc, { ...doc, camera: { x: 5, y: 5, zoom: 9 } })).toBe(true);
    expect(sameDrawingContent(doc, { ...doc, activeTraceId: null })).toBe(true);
    expect(sameDrawingContent(doc, { ...doc, layers: doc.layers.map(l => ({ ...l })) })).toBe(true);
    expect(sameDrawingContent(doc, { ...doc, layers: doc.layers.map(l => ({ ...l, visible: !l.visible })) })).toBe(false);
    expect(sameDrawingContent(doc, { ...doc, currentLayer: 'Other' })).toBe(false);
    expect(sameDrawingContent(doc, { ...doc, entities: [line()] })).toBe(false);
    expect(sameDrawingContent(doc, { ...doc, activeTraceId: 't1' })).toBe(false);
    expect(sameDrawingContent(doc, { ...doc, customProperties: {} })).toBe(false);
    expect(sameDrawingContent(doc, { ...doc, customProperties: undefined })).toBe(true);
  });
  it('treats values it cannot compare as different', () => {
    const withMap = { ...doc, blocks: new Map() as never };
    expect(sameDrawingContent(withMap, { ...withMap, blocks: new Map() as never })).toBe(false);
    expect(sameDrawingContent(withMap, withMap)).toBe(true);
  });
});
