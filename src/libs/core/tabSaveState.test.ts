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
