import { describe, expect, it } from 'vitest';
import { DEFAULT_FIELD_EXPR, FIELD_SHORTCUTS, insertFieldAtCursor } from './fieldExprInsert';

describe('FIELD shortcut cursor insertion', () => {
  it('inserts bare field token at end of typed prefix without deleting it', () => {
    const units = FIELD_SHORTCUTS.find((s) => s.label === 'Units')!;
    const res = insertFieldAtCursor('MY PREFIX: ', 11, 11, units.token, units.defaultExpr, false);
    expect(res.value).toBe('MY PREFIX: %<\\AcVar Units>%');
    expect(res.cursor).toBe('MY PREFIX: %<\\AcVar Units>%'.length);
  });

  it('inserts at cursor in the middle of existing text and advances cursor right after token', () => {
    const layers = FIELD_SHORTCUTS.find((s) => s.label === 'Layers')!;
    const res = insertFieldAtCursor('A  B', 2, 2, layers.token, layers.defaultExpr, false);
    expect(res.value).toBe('A %<\\AcVar LayerCount>% B');
    expect(res.cursor).toBe(2 + layers.token.length);
  });

  it('replaces selected range inside existing text', () => {
    const date = FIELD_SHORTCUTS.find((s) => s.label === 'Date')!;
    const res = insertFieldAtCursor('REV OLD END', 4, 7, date.token, date.defaultExpr, false);
    expect(res.value).toBe('REV %<\\AcVar Date>% END');
    expect(res.cursor).toBe(4 + date.token.length);
  });

  it('replaces untouched default or empty expression with defaultExpr, then appends bare token on next click', () => {
    const units = FIELD_SHORTCUTS.find((s) => s.label === 'Units')!;
    const date = FIELD_SHORTCUTS.find((s) => s.label === 'Date')!;
    const first = insertFieldAtCursor(DEFAULT_FIELD_EXPR, 0, 0, units.token, units.defaultExpr, true);
    expect(first.value).toBe('Units: %<\\AcVar Units>%');
    expect(first.cursor).toBe(first.value.length);

    const second = insertFieldAtCursor(first.value, first.cursor, first.cursor, date.token, date.defaultExpr, false);
    expect(second.value).toBe('Units: %<\\AcVar Units>%%<\\AcVar Date>%');

    const fromEmpty = insertFieldAtCursor('', 0, 0, units.token, units.defaultExpr, false);
    expect(fromEmpty.value).toBe('Units: %<\\AcVar Units>%');
  });

  it('clamps missing or out-of-range selection bounds safely', () => {
    const fn = FIELD_SHORTCUTS.find((s) => s.label === 'Filename')!;
    const nullSel = insertFieldAtCursor('DOC: ', null, null, fn.token, fn.defaultExpr, false);
    expect(nullSel.value).toBe('DOC: %<\\AcVar Filename>%');
    const clamped = insertFieldAtCursor('AB', 99, 120, fn.token, fn.defaultExpr, false);
    expect(clamped.value).toBe('AB%<\\AcVar Filename>%');
  });
});
