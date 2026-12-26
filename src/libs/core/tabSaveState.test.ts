import { describe, expect, it } from 'vitest';
import { canCloseSavedTabs, applyDrawingSave } from './tabSaveState';

const a = { tabId: 'A', editRevision: 1, sourceFileName: 'A.dxf', dirty: true };
const b = { tabId: 'B', editRevision: 3, sourceFileName: 'B.f2d', dirty: true };
const receipt = { snapshot: b, fileName: 'Picked.f2d', confirmed: true, lossless: true };

describe('Drawing saves and closing', () => {
  it('only updates the saved tab, including after a reorder', () => {
    expect(applyDrawingSave(a, receipt)).toBe(a);
    const saved = applyDrawingSave(b, receipt);
    expect(saved).toMatchObject({ dirty: false, sourceFileName: 'Picked.f2d' });
    expect(canCloseSavedTabs([saved, a], [b])).toBe(true);
    expect(canCloseSavedTabs([saved, a], [b], true)).toBe(false);
  });

  it('makes a new drawing a file once its save has settled (faner-samme-navn)', () => {
    const fresh = { ...b, newDrawing: true };
    expect(applyDrawingSave(fresh, { ...receipt, snapshot: fresh }).newDrawing).toBeUndefined();
    expect(applyDrawingSave(fresh, { ...receipt, snapshot: fresh, confirmed: false }).newDrawing).toBe(true);
  });

  it('clears the fromTemplate mark once a lossless save settles, and keeps it otherwise (skabelon-faner-gem-01)', () => {
    const tpl = { ...b, newDrawing: true, fromTemplate: 'CompanyA2.f2dt' };
    const settled = applyDrawingSave(tpl, { ...receipt, snapshot: tpl });
    expect(settled.fromTemplate).toBeUndefined();
    expect(settled.newDrawing).toBeUndefined();
    expect(settled.dirty).toBe(false);
    expect(applyDrawingSave(tpl, { ...receipt, snapshot: tpl, confirmed: false }).fromTemplate).toBe('CompanyA2.f2dt');
    expect(applyDrawingSave(tpl, { ...receipt, snapshot: tpl, lossless: false }).fromTemplate).toBe('CompanyA2.f2dt');
    expect(applyDrawingSave({ ...tpl, editRevision: tpl.editRevision + 1 }, { ...receipt, snapshot: tpl }).fromTemplate).toBe('CompanyA2.f2dt');
  });

  it('keeps recovery for unconfirmed downloads, lossy files and pending block edits', () => {
    for (const change of [{ confirmed: false }, { lossless: false }]) {
      const after = applyDrawingSave(b, { ...receipt, ...change });
      expect(after).toBe(b);
      expect(canCloseSavedTabs([after], [b])).toBe(false);
    }
    const block = { ...b, beditSession: { dirty: true } };
    expect(applyDrawingSave(block, receipt)).toBe(block);
    expect(canCloseSavedTabs([{ ...block, dirty: false }], [b])).toBe(false);
  });

  it('never applies an old write to a newer edit, renamed, missing or replaced tab', () => {
    for (const latest of [{ ...b, editRevision: 4 }, { ...b, sourceFileName: 'C.dwg' }, a]) {
      expect(applyDrawingSave(latest, receipt)).toBe(latest);
      expect(canCloseSavedTabs([latest], [b])).toBe(false);
    }
    expect(canCloseSavedTabs([], [b])).toBe(false);
    expect(canCloseSavedTabs([{ ...b, dirty: false, editRevision: 4 }], [b])).toBe(false);
  });
});

// bank-f-052-01: after a save the duplicate check (same name + same bytes) must see the bytes now on disk, and
// never the bytes of a file the tab has left.
describe('fingerprint after a save', () => {
  const tab = { tabId: 't1', editRevision: 4, dirty: true, sourceFileName: 'plan-a.dxf', openedContentHash: 'opened' };
  const save = (extra: object) => ({ snapshot: tab, fileName: 'plan-a.dxf', confirmed: true, lossless: true, ...extra });

  it('takes the fingerprint of the bytes written into the tab\'s own file', () => {
    expect(applyDrawingSave(tab, save({ contentHash: 'written' }))).toMatchObject({ dirty: false, openedContentHash: 'written' });
  });

  it('forgets the old fingerprint when the written bytes are not known to be the tab\'s file', () => {
    expect(applyDrawingSave(tab, save({})).openedContentHash).toBeUndefined();
    expect(applyDrawingSave(tab, save({ contentHash: null })).openedContentHash).toBeUndefined();
  });

  it('keeps the tab (and its fingerprint) when the save did not settle it', () => {
    expect(applyDrawingSave({ ...tab, editRevision: 5 }, save({ contentHash: 'written' })).openedContentHash).toBe('opened');
    expect(applyDrawingSave(tab, save({ lossless: false, contentHash: 'written' })).openedContentHash).toBe('opened');
    expect(applyDrawingSave(tab, save({ confirmed: false, contentHash: 'written' })).openedContentHash).toBe('opened');
  });
});
