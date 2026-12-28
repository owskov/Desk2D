import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLinetypeEdit, checkLinetypeTransition, checkSelectedLinetype, openSweepLinetype } from './linetypeSweep.mjs';

vi.mock('../harness/browser.mjs', () => ({
  startBlankDrawing: () => {},
  submitCli: (page, word) => page.command(word),
  worldToPagePoint: (_, x, y) => ({ x, y }),
}));

afterEach(() => vi.unstubAllGlobals());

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
  const before = { entities: lines, current: 'CONTINUOUS', selection: ['line-150'], undo: 2, redo: 0 };
  const dashed = (line) => ({ ...line, linetype: 'DASHED' });
  const edited = { entities: [lines[0], dashed(lines[1])], current: before.current, undo: 3, redo: 0 };
  const restored = { entities: lines, current: before.current, undo: 2, redo: 1 };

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

// Exercise the actual sequence of reads, clicks and keyboard actions without launching a browser.
function syntheticPage(fault) {
  const entities = [];
  let currentLinetype = 'CONTINUOUS';
  let selectionIds = [], undoDepth = 0, redoDepth = 0, open = false;
  let lastLogs = ['Unknown command "OLD"', 'ready'];
  const option = {
    closest: (selector) => fault === 'disabled' && selector.includes(':disabled') ? option : null,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 24 }),
    contains: (node) => node === option,
    getAttribute: () => 'BYLAYER',
  };
  const list = {
    id: 'choices', getAttribute: () => 'listbox',
    querySelector: () => option, querySelectorAll: () => ({ length: 12 }),
  };
  vi.stubGlobal('document', {
    querySelector(selector) {
      if (!open) return null;
      if (selector.includes('aria-selected')) return option;
      return selector.includes('-list') ? list : { getAttribute: () => list.id };
    },
    elementFromPoint: () => option,
  });
  vi.stubGlobal('window', { __DESK2D_TEST__: {
    getStateSummary: () => ({ lastLogs, selectionIds, undoDepth, redoDepth }),
    serializeActiveProject: () => JSON.stringify({ document: { entities, settings: { currentLinetype } } }),
  } });
  const apply = () => {
    entities.find(e => e.id === selectionIds[0]).linetype = 'DASHED';
    undoDepth++;
  };
  return {
    evaluate: (fn, arg) => structuredClone(fn(arg)),
    waitForFunction: (fn, arg) => {
      if (!fn(arg)) throw Error('condition not met: ' + fn.name);
      if (open && fault === 'late unknown') lastLogs.push('Unknown command "LINETYPE"', 'ready');
    },
    command(word) {
      if (word.startsWith('200,')) {
        const y = Number(word.split(',')[1]);
        const x = fault === 'wrong endpoint' ? 220 : 200;
        entities.push({ type: 'line', id: 'id' + y, p1: { x: 0, y }, p2: { x, y }, linetype: 'BYLAYER', weight: 2 });
        undoDepth++;
      }
      if (word === 'E') {
        if (fault === 'preselected') selectionIds = ['id150'];
        if (fault === 'missing current' || fault === 'default') currentLinetype = undefined;
        if (fault === 'invalid current') currentLinetype = 'INVALID';
        if (fault === 'duplicate ids') entities[0].id = entities[1].id;
        if (fault === 'reversed' || fault === 'reversed wrong hit') entities.reverse();
      }
      if (word === 'LINETYPE') {
        open = true;
        lastLogs = fault === 'masked unknown'
          ? ['ready', '> LINETYPE', 'Unknown command "LINETYPE"', 'ready']
          : [...lastLogs, '> LINETYPE'];
        if (fault === 'early edit') apply();
      }
    },
    mouse: { click(x, y) {
      expect([x, y]).toEqual([100, 150]);
      if (fault !== 'preselected') selectionIds = [fault === 'reversed wrong hit' ? 'id100' : 'id150'];
      if (fault === 'mouse drift') entities[0].weight = 99;
      if (fault === 'mouse current') currentLinetype = 'DOT';
    } },
    locator: selector => ({ click() {
      if (selector.includes('CONTINUOUS')) {
        if (fault !== 'missing current') currentLinetype = 'CONTINUOUS';
      } else {
        expect(selector).toContain('DASHED');
        if (fault !== 'early edit') apply();
      }
      open = false;
    } }),
    getByTestId: () => ({ waitFor: () => expect(open).toBe(false) }),
    keyboard: { press(key) {
      if (key !== 'Control+z') return;
      for (const entity of entities) entity.linetype = 'BYLAYER';
      undoDepth--;
      redoDepth++;
    } },
  };
}

describe('LINETYPE log windows', () => {
  const cycle = ['> LINETYPE', 'Unknown command LINETYPE', 'ready'];
  const full = ['ready', ...cycle, ...cycle, ...cycle];

  function openWithLogs(previous, submitted, final = submitted) {
    const page = syntheticPage('normal');
    const samples = [previous, submitted, final];
    window.__DESK2D_TEST__.getStateSummary = () => ({ lastLogs: samples.shift() });
    return openSweepLinetype(page);
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('cannot date a visible diagnostic followed by %i new lines', async count => {
    const old = [...Array.from({ length: 7 }, (_, i) => 'entry ' + i), ...cycle.slice(0, 2)];
    const tail = Array.from({ length: count }, (_, i) => 'status ' + i);
    const shifted = [...old, ...tail].slice(-10);
    // A wholly new batch can reproduce the same prefix as the retained old entries.
    const replaced = [...old, ...old.slice(count - 10), ...tail].slice(-10);
    expect(replaced).toEqual(shifted);
    for (const final of [shifted, replaced]) {
      await expect(openWithLogs(old, old, final)).rejects.toThrow(/inconclusive.*LINETYPE/i);
    }
  });

  it('cannot date a shifted diagnostic already visible at submission', async () => {
    const shifted = [...full, ...cycle, 'status'].slice(-10);
    await expect(openWithLogs(full, shifted, Array(10).fill('ready'))).rejects.toThrow(/inconclusive.*LINETYPE/i);
  });

  it('allows a shifted window when the previous diagnostic has left it', async () => {
    const old = [cycle[1], ...Array(9).fill('ready')];
    const next = [...old.slice(1), cycle[0]];
    await expect(openWithLogs(old, next)).resolves.toMatchObject({ usable: true });
  });

  it('rejects repeat-window even when the new error leaves the same ten lines', async () => {
    const repeated = [...full, ...cycle].slice(-10);
    expect(repeated).toEqual(full);
    await expect(openWithLogs(full, repeated)).rejects.toThrow(/Unknown command LINETYPE/);
  });

  it('rejects a repeated error while waiting for the list', async () => {
    const pair = ['Unknown command "LINETYPE"', 'ready'];
    const submitted = [...pair, ...pair, ...pair, ...pair, ...pair];
    const previous = ['old', ...submitted.slice(0, -1)];
    await expect(openWithLogs(previous, submitted, [...submitted, ...pair].slice(-10))).rejects.toThrow(/Unknown command "LINETYPE"/);
  });

  it.each(['Unknown command "OLD". Did you mean LINETYPE?', 'Unknown command LINETYPE2'])(
    'ignores an unrelated old error in full unchanged and shifted windows (%s)', async (old) => {
      const logs = full.map(line => line === cycle[1] ? old : line);
      await expect(openWithLogs(logs, [...logs])).resolves.toMatchObject({ usable: true });
      await expect(openWithLogs(logs, [...logs.slice(1), '> LINETYPE'])).resolves.toMatchObject({ usable: true });
    },
  );

  it('keeps an old error out of a growing log but rejects a new identical message', async () => {
    const old = [...cycle];
    const submitted = [...old, '> LINETYPE'];
    await expect(openWithLogs(old, submitted)).resolves.toMatchObject({ usable: true });
    await expect(openWithLogs(old, submitted, [...submitted, cycle[1], 'ready'])).rejects.toThrow(/Unknown command LINETYPE/);
  });
});

describe('LINETYPE actions in order', () => {
  it.each(['normal', 'default', 'reversed'])('edits the line at y=150 (%s)', async (mode) => {
    const result = await checkSelectedLinetype(syntheticPage(mode));
    expect(result.undo).toEqual([2, 3, 2]);
    expect(result.redo).toBe(1);
    expect(result.current).toBe('CONTINUOUS');
    expect(result.targetId).toBe('id150');
    expect(result.types).toEqual(mode === 'reversed' ? ['DASHED', 'BYLAYER'] : ['BYLAYER', 'DASHED']);
  });

  it.each([
    ['preselected', /not be selected before the click/],
    ['wrong endpoint', /Unexpected end point/],
    ['duplicate ids', /distinct line ids/],
    ['reversed wrong hit', /Click must only select/],
    ['mouse drift', /Click must only select/],
    ['mouse current', /Click must only select/],
    ['early edit', /Opening the list must not edit/],
    ['missing current', /explicit current linetype/],
    ['invalid current', /explicit current linetype/],
  ])('rejects %s', async (fault, reason) => {
    await expect(checkSelectedLinetype(syntheticPage(fault))).rejects.toThrow(reason);
  });

  it('rejects a natively disabled option without a selection', async () => {
    await expect(openSweepLinetype(syntheticPage('disabled'))).rejects.toThrow(/condition not met: linetypeList/);
  });

  it.each(['masked unknown', 'late unknown'])('rejects %s without a selection', async fault => {
    await expect(openSweepLinetype(syntheticPage(fault))).rejects.toThrow(/Unknown command "LINETYPE"/);
  });
});
