import { describe, expect, it } from 'vitest';
import {
  appendHistory,
  clearHistory,
  commitHistory,
  correctedScroll,
  readPosition,
  requestFollow,
  resolvePosition,
  type LogEntry,
} from './commandHistory';

function source() {
  let serial = 100;
  return (lines: string[]) => lines.map(raw => ({ id: ++serial, raw }));
}
const ids = (entries: LogEntry[]) => entries.map(e => e.id);

describe('command history occurrences', () => {
  it.each([9, 10, 11, 39, 40, 41, 499, 500, 501])('retains the right occurrences across %i rows', count => {
    const make = source();
    const prior = make(Array(count).fill('same'));
    const group = make(['one', 'two', 'one']);
    const expected = [...prior];
    while (expected.length > 500) expected.shift();
    expected.push(...group);
    const result = appendHistory(prior, group);
    expect(result).toEqual(expected);
    for (const limit of [10, 40]) {
      const tail = [...expected];
      while (tail.length > limit) tail.shift();
      expect(ids(result.slice(-limit))).toEqual(ids(tail));
    }
    expect(appendHistory(prior, [])).toBe(prior);
    expect(prior).toHaveLength(count);
  });

  it('keeps dispatch boundaries even with 501 identical strings', () => {
    const make = source();
    const prior = make(Array(501).fill('same'));
    const next = appendHistory(prior, make(['same']));
    expect(next.map(e => e.raw)).toEqual(prior.map(e => e.raw));
    expect(next[0]).toBe(prior[1]);
    expect(next[500].id).not.toBe(prior[500].id);
    const a = make(['a', 'b']), b = make(['c', 'd', 'e']);
    const both = appendHistory(appendHistory(prior, a), b);
    expect(both).toHaveLength(503);
    expect(both.slice(-5)).toEqual([...a, ...b]);
    expect(appendHistory(prior, [...a, ...b])).toHaveLength(505);
    expect(appendHistory(prior, prior.map(e => make([e.raw])[0]))).toHaveLength(1001);
  });

  it('filters only exact old sample prefixes before trimming and keeps import order', () => {
    const make = source();
    const sample = 'Loaded sample "x"';
    const prior = make(['first', sample, ' ' + sample, sample.toLowerCase(), ...Array(497).fill('x')]);
    const svg = make(['opened', 'warning', 'warning']);
    expect(appendHistory(prior, svg, true)).toEqual([prior[0], ...prior.slice(2), ...svg]);
    const recovered = make(['recovery', 'opened']);
    expect(appendHistory(prior, recovered, true).slice(-2)).toEqual(recovered);
    expect(appendHistory([], make([sample]), true)[0].raw).toBe(sample);
    expect(appendHistory(prior, svg)[0]).toBe(prior[1]);
  });
});

describe('independent history scroll positions', () => {
  it('skips older rows revealed when opening a file filters out the entire compact window', () => {
    const make = source();
    const prior = make([...Array(500).fill('warning'), ...Array(40).fill('Loaded sample "x"')]);
    const batch = make(['Opened "drawing.svg"', ...Array(23).fill('warning')]);
    const next = appendHistory(prior, batch, true);
    const compact = next.slice(-40);
    const anchor = { id: prior[501].id, top: -5 };

    expect(next).toHaveLength(524);
    expect(resolvePosition(anchor, ids(prior), ids(next))).toEqual({ kind: 'lost', index: 499, top: 0 });
    expect(next[499]).toBe(prior[499]);
    expect(compact[0]).toBe(prior[484]);
    expect(resolvePosition(anchor, ids(prior.slice(-40)), ids(compact))).toEqual({ kind: 'lost', index: 16, top: 0 });
    expect(compact[16]).toBe(batch[0]);
  });

  it('finds the first visible addition across ID gaps and identical messages', () => {
    const make = source();
    const prior = make(['same', ...Array(40).fill('Loaded sample "x"')]);
    const before = ids(prior.slice(-40));
    const anchor = { id: before[1], top: -3 };
    const batch = make(Array(43).fill('same')).map(entry => ({ ...entry, id: entry.id * 2 }));
    const short = appendHistory(prior, batch.slice(0, 2), true).slice(-40);
    const long = appendHistory(prior, batch, true).slice(-40);

    expect(resolvePosition(anchor, before, ids(short))).toEqual({ kind: 'lost', index: 1, top: 0 });
    expect(short[1]).toBe(batch[0]);
    expect(resolvePosition(anchor, before, ids(long))).toEqual({ kind: 'lost', index: 0, top: 0 });
    expect(long[0]).toBe(batch[3]);
  });

  it('holds the middle LIST through a two-row append after scrolling away from the bottom', () => {
    const make = source();
    const report = ['> LIST', 'report', ...Array(6).fill('details')];
    const rows = make([...Array(6).fill('setup'), ...report, '> REGEN', 'done', ...report,
      '> SELECTALL', 'selected', ...report, ...Array(6).fill('tail')]);
    const next = appendHistory(appendHistory(rows, make(['> REGEN'])), make(['done']));
    const compact = ids(next.slice(-40));
    const height = 15.390625;
    const bounds = (i: number) => ({ top: 4 + i * height - 233, bottom: 4 + (i + 1) * height - 233 });
    const drawer = readPosition(ids(rows), 571, 571, bounds);
    const manual = readPosition(ids(rows), 233, 571, bounds);
    expect(resolvePosition(drawer, ids(rows), ids(next))).toEqual({ kind: 'bottom' });
    expect(manual).toEqual({ id: rows[14].id, top: -13.53125 });
    const target = resolvePosition(manual, ids(rows), compact);
    if (target.kind !== 'retained') throw Error('lost reading position');
    expect(target.index).toBe(12);
    expect(compact[14]).toBe(rows[16].id);
    for (const scroll of [233, 571, 202]) {
      const top = 4 + target.index * height - scroll;
      const adjusted = Math.round(correctedScroll(scroll, { top, height }, target.top));
      expect(Math.abs(4 + 14 * height - adjusted - 17.25)).toBeLessThanOrEqual(1);
    }
  });

  it('uses the latest manual position across rewraps and tracks bottom again on return', () => {
    const keys = [90, 12, 17, 81, 5];
    const read = (scroll: number) => readPosition(keys, scroll, 50, i => ({
      top: 20 * i - scroll, bottom: 20 * (i + 1) - scroll,
    }));
    expect(read(5)).toEqual({ id: 90, top: -5 });
    const latest = read(25);
    expect(resolvePosition(latest, keys, keys)).toEqual({ kind: 'retained', index: 1, top: -5 });
    // The first row gained a line in another language.
    expect(correctedScroll(25, { top: 15, height: 20 }, latest!.top)).toBe(45);
    expect(correctedScroll(45, { top: -5, height: 20 }, latest!.top)).toBe(45);
    expect(correctedScroll(45, { top: -25, height: 20 }, -25)).toBe(20);
    expect(read(50)).toBeNull();
    // Fractional DPI / browser zoom can leave scrollTop ~1.5 px shy of rounded scrollHeight - clientHeight at bottom.
    expect(read(48.5)).toBeNull();
  });

  it('distinguishes a surviving drawer row from lost compact, filtered and cleared positions', () => {
    const keys = [90, 12, 17, 81, 5];
    const anchor = { id: 12, top: 2 };
    expect(resolvePosition(anchor, keys, [...keys, 6])).toEqual({ kind: 'retained', index: 1, top: 2 });
    expect(resolvePosition(anchor, keys, [90, 81, 5])).toEqual({ kind: 'lost', index: 1, top: 0 });
    expect(resolvePosition(anchor, keys, [90, 6])).toEqual({ kind: 'lost', index: 0, top: 0 });
    expect(resolvePosition(anchor, keys, [6, 7])).toEqual({ kind: 'lost', index: 0, top: 0 });
    expect(resolvePosition(anchor, keys, [])).toEqual({ kind: 'bottom' });
    expect(resolvePosition(null, keys, [6, 7])).toEqual({ kind: 'bottom' });
  });

  it('returns to the newest line on user actions and responses while holding manual scroll on passive lines', () => {
    const make = source();
    const initial = { entries: make(['welcome', 'ready']), follow: 0 };

    // Passive/background lines keep the same follow token so a scrolled-up pane stays anchored.
    const afterPassive = commitHistory(initial, make(['AI agent connected']), { origin: 'passive' });
    expect(afterPassive.entries).toHaveLength(3);
    expect(afterPassive.follow).toBe(0);

    // Default user-triggered log writes advance follow so the pane jumps back to the newest line.
    const afterUser = commitHistory(afterPassive, make(['> DIST', 'Distance = 33.00 mm']));
    expect(afterUser.entries).toHaveLength(5);
    expect(afterUser.follow).toBe(1);

    // Explicit follow request (e.g. clicking a tool or submitting an empty line) advances follow without adding rows.
    const afterTool = requestFollow(afterUser);
    expect(afterTool.entries).toBe(afterUser.entries);
    expect(afterTool.follow).toBe(2);

    // Empty batches are a no-op and never bump follow.
    expect(commitHistory(afterTool, [])).toBe(afterTool);

    // Clearing history empties rows and resets to bottom.
    const cleared = clearHistory(afterTool);
    expect(cleared.entries).toEqual([]);
    expect(cleared.follow).toBe(3);
  });
});
