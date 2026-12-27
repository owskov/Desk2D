import { describe, expect, it } from 'vitest';
import { checkLinetypeEdit, checkLinetypeTransition } from './linetypeSweep.mjs';

describe('LINETYPE command response', () => {
  const closed = { closed: true, usable: false };
  const open = { closed: false, usable: true };

  it('requires a new usable list, even if a different handler signal changed', () => {
    expect(() => checkLinetypeTransition(closed, open)).not.toThrow();
    expect(() => checkLinetypeTransition(closed, { ...closed, lastLogs: ['> LINETYPE'] })).toThrow();
    expect(() => checkLinetypeTransition(closed, { ...closed, paint0: 42 })).toThrow();
    expect(() => checkLinetypeTransition(open, open)).toThrow();
    expect(() => checkLinetypeTransition(closed, { ...open, usable: false })).toThrow();
  });
});

describe('LINETYPE on the second of two lines', () => {
  const lines = [100, 150].map((y) => ({
    id: 'line-' + y, type: 'line', p1: { x: 0, y }, p2: { x: 200, y }, linetype: 'BYLAYER',
  }));
  const before = { entities: lines, selection: ['line-150'], undo: 2, redo: 0 };
  const dashed = (line) => ({ ...line, linetype: 'DASHED' });
  const edited = { entities: [lines[0], dashed(lines[1])], undo: 3, redo: 0 };
  const restored = { entities: lines, undo: 2, redo: 1 };

  it('accepts one targeted change and exact Undo', () => {
    expect(() => checkLinetypeEdit(before, edited, restored)).not.toThrow();
  });

  it('rejects a change on the wrong object or both objects', () => {
    for (const entities of [[dashed(lines[0]), lines[1]], lines.map(dashed)]) {
      expect(() => checkLinetypeEdit(before, { ...edited, entities }, restored)).toThrow();
    }
  });

  it('rejects missing Undo, stale history and geometry drift', () => {
    expect(() => checkLinetypeEdit(before, edited, edited)).toThrow();
    expect(() => checkLinetypeEdit(before, edited, { ...restored, redo: 0 })).toThrow();
    expect(() => checkLinetypeEdit(before, { ...edited, undo: 4 }, restored)).toThrow();
    const shifted = { ...lines[1], p2: { x: 201, y: 150 } };
    expect(() => checkLinetypeEdit(before, edited, { ...restored, entities: [lines[0], shifted] })).toThrow();
  });
});
