import { describe, expect, it } from 'vitest';
import { dialogTabCheck, discardMatchesQuestion } from './tabTargets';

describe('dialogTabCheck (gns-gem-gendan-01)', () => {
  it('binds a newly opened dialog to the active tab', () => {
    expect(dialogTabCheck(null, 'package', 'A')).toBe('bind');
    expect(dialogTabCheck({ dialog: 'plot', tabId: 'A' }, 'package', 'B')).toBe('bind');
  });
  it('returns to the dialog\'s own drawing when another drawing becomes active behind it', () => {
    for (const dlg of ['package', 'plot', 'renameDrawing', 'units', 'wblock', 'mtext', 'layouts', 'feedback']) {
      expect(dialogTabCheck({ dialog: dlg, tabId: 'A' }, dlg, 'B')).toBe('return');
    }
  });
  it('keeps the dialog while its own drawing stays active', () => {
    expect(dialogTabCheck({ dialog: 'package', tabId: 'A' }, 'package', 'A')).toBe('keep');
    expect(dialogTabCheck(null, null, 'A')).toBe('keep');
  });
  it('keeps dialogs that hold their own tab or no drawing', () => {
    for (const dlg of ['saveAs', 'engrave', 'batchExport', 'compare', 'splitParts', 'help', 'parameters', 'constraints', 'scripting']) {
      expect(dialogTabCheck({ dialog: dlg, tabId: 'A' }, dlg, 'B')).toBe('keep');
    }
  });
});

describe('discardMatchesQuestion (gns-gem-gendan-01)', () => {
  const tabs = [
    { tabId: 'A', dirty: false },
    { tabId: 'B', dirty: true },
    { tabId: 'C', dirty: true },
  ];
  it('allows discarding exactly the listed unsaved tabs', () => {
    expect(discardMatchesQuestion([{ tabId: 'B' }, { tabId: 'C' }], tabs)).toBe(true);
    expect(discardMatchesQuestion([{ tabId: 'B' }], tabs, 'C')).toBe(true);
  });
  it('refuses when an unsaved tab was not listed (opened or edited after the question)', () => {
    expect(discardMatchesQuestion([{ tabId: 'B' }], tabs)).toBe(false);
    expect(discardMatchesQuestion([{ tabId: 'B' }, { tabId: 'C' }], [...tabs, { tabId: 'D', beditSession: { dirty: true } }])).toBe(false);
  });
  it('refuses when the tab to keep is gone', () => {
    expect(discardMatchesQuestion([{ tabId: 'B' }], [{ tabId: 'A' }, { tabId: 'B', dirty: true }], 'C')).toBe(false);
  });
});
