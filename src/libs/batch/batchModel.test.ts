import { describe, expect, it } from 'vitest';
import {
  appendBatchSources,
  baseBatchReportRow,
  batchItemMatchesFilter,
  batchItemOutputName,
  buildBatchCsv,
  buildBatchOutputFileName,
  countUnsavedOutput,
  requeueBatchItem,
  createBatchItem,
  nextBatchIndex,
  sortBatchItems,
  summarizeBatch,
  batchReportSummary,
  uniquifyBatchFileNames,
  type BatchSource,
} from './batchModel';

function fileSrc(name: string, body = 'x', relPath?: string): BatchSource {
  const f = new Blob([body]) as Blob & { name: string; lastModified: number };
  Object.defineProperty(f, 'name', { value: name });
  Object.defineProperty(f, 'lastModified', { value: 1 });
  return { kind: 'file', file: f, relPath };
}

describe('batchModel', () => {
  it('appends sources, skipping duplicates and unsupported extensions', () => {
    const first = appendBatchSources([], [fileSrc('a.dxf'), fileSrc('b.DXF'), fileSrc('c.txt')], '.dxf,.dwg');
    expect(first.items.map((i) => i.fileName)).toEqual(['a.dxf', 'b.DXF']);
    expect(first.skippedUnsupported).toEqual(['c.txt']);
    const second = appendBatchSources(first.items, [fileSrc('a.dxf'), fileSrc('d.dxf')], '.dxf');
    expect(second.skippedDuplicate).toEqual(['a.dxf']);
    expect(second.items).toHaveLength(3);
  });

  it('handles 150 files with natural sort', () => {
    const srcs = Array.from({ length: 150 }, (_, i) => fileSrc(`part${150 - i}.dxf`));
    const { items } = appendBatchSources([], srcs, '.dxf');
    const sorted = sortBatchItems(items, (it) => it.fileName, 'asc');
    expect(sorted[0].fileName).toBe('part1.dxf');
    expect(sorted[1].fileName).toBe('part2.dxf');
    expect(sorted[149].fileName).toBe('part150.dxf');
    const desc = sortBatchItems(items, (it) => it.fileName, 'desc');
    expect(desc[0].fileName).toBe('part150.dxf');
  });

  it('filters by status and searches file, note and warnings', () => {
    const a = { ...createBatchItem(fileSrc('flange.dxf')), status: 'warning' as const, warnings: ['2 open contours'] };
    const b = { ...createBatchItem(fileSrc('bracket.dxf')), status: 'ready' as const, note: 'customer rev B', reviewed: true };
    const c = { ...createBatchItem(fileSrc('bad.dxf')), status: 'error' as const, error: 'parse failed', include: false };
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'warnings', '')).map((i) => i.fileName)).toEqual(['flange.dxf']);
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'errors', '')).map((i) => i.fileName)).toEqual(['bad.dxf']);
    // laser-heal-ux-01: the error file has no result to review, so only the warning file is left.
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'unreviewed', '')).map((i) => i.fileName)).toEqual(['flange.dxf']);
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'excluded', '')).map((i) => i.fileName)).toEqual(['bad.dxf']);
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'noted', '')).map((i) => i.fileName)).toEqual(['bracket.dxf']);
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'all', 'rev b')).map((i) => i.fileName)).toEqual(['bracket.dxf']);
    expect([a, b, c].filter((i) => batchItemMatchesFilter(i, 'all', 'open contour')).map((i) => i.fileName)).toEqual(['flange.dxf']);
  });

  it('searches per-file editable fields too', () => {
    const a = { ...createBatchItem(fileSrc('p1.dxf')), fields: { text: 'ORDER 4711' } };
    const b = createBatchItem(fileSrc('p2.dxf'));
    expect(b.fields).toEqual({});
    expect([a, b].filter((i) => batchItemMatchesFilter(i, 'all', '4711')).map((i) => i.fileName)).toEqual(['p1.dxf']);
  });

  it('keyboard navigation clamps to the list', () => {
    expect(nextBatchIndex(-1, 5, 'ArrowDown')).toBe(0);
    expect(nextBatchIndex(4, 5, 'ArrowDown')).toBe(4);
    expect(nextBatchIndex(0, 5, 'ArrowUp')).toBe(0);
    expect(nextBatchIndex(2, 50, 'PageDown')).toBe(12);
    expect(nextBatchIndex(2, 50, 'End')).toBe(49);
    expect(nextBatchIndex(2, 0, 'ArrowDown')).toBe(-1);
  });

  it('builds safe, unique output names', () => {
    expect(buildBatchOutputFileName('plate.DXF', { mode: 'suffix', suffix: '_laser', ext: '.dxf' })).toBe('plate_laser.dxf');
    expect(buildBatchOutputFileName('sub/dir/plate.dxf', { mode: 'same', suffix: '_x' })).toBe('plate.dxf');
    expect(buildBatchOutputFileName('a.dxf', { mode: 'suffix', suffix: 'bad:/name' })).toBe('abad__name.dxf');
    expect(uniquifyBatchFileNames(['a.dxf', 'A.dxf', 'a.dxf', 'b.dxf'])).toEqual(['a.dxf', 'A (2).dxf', 'a (3).dxf', 'b.dxf']);
  });

  it('summarizes and writes an injection-safe CSV report', () => {
    const a = { ...createBatchItem(fileSrc('=cmd.dxf')), status: 'ready' as const, note: 'has, comma "quote"', reviewed: true };
    const b = { ...createBatchItem(fileSrc('b.dxf')), status: 'error' as const, error: 'x' };
    const s = summarizeBatch([a, b]);
    expect(s).toMatchObject({ total: 2, ready: 1, error: 1, saveable: 1, reviewed: 1 });
    const csv = buildBatchCsv([{ ...baseBatchReportRow(a), removedText: 3 }, baseBatchReportRow(b)]);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('file,status,included,reviewed,savedAs,warnings,error,note,overrides,removedText');
    expect(lines[1].startsWith("'=cmd.dxf,ready,yes")).toBe(true);
    expect(lines[1]).toContain('"has, comma ""quote"""');
    expect(lines[1].endsWith(',3')).toBe(true);
    expect(lines[2].endsWith(',')).toBe(true);
  });

  // laser-heal-ux-01: a file with an error has no result to look at, so it is neither counted as reviewable nor listed
  // under »Not reviewed«.
  it('counts reviewed files out of the files that have a result', () => {
    const ok = { ...createBatchItem(fileSrc('a.dxf')), status: 'ready' as const, reviewed: true };
    const warn = { ...createBatchItem(fileSrc('b.dxf')), status: 'warning' as const };
    const bad = { ...createBatchItem(fileSrc('c.dxf')), status: 'error' as const, error: 'x' };
    const summary = summarizeBatch([ok, warn, bad]);
    expect(batchReportSummary(summary)).toEqual({
      total: 3, ready: 1, warning: 1, error: 1, pending: 0, included: 3, reviewed: 1, saveable: 2,
    });
    expect(summary).toMatchObject({ total: 3, reviewable: 2, reviewed: 1 });
    expect(batchItemMatchesFilter(warn, 'unreviewed', '')).toBe(true);
    expect(batchItemMatchesFilter(bad, 'unreviewed', '')).toBe(false);
    expect(batchItemMatchesFilter(ok, 'unreviewed', '')).toBe(false);
  });

  it('counts only saveable files without a current save as unsaved', () => {
    const done = (name: string, extra: object = {}) => ({ ...createBatchItem(fileSrc(name)), status: 'ready' as const, ...extra });
    const saved = ['a', 'b', 'c', 'd', 'e'].map((n) => done(`${n}.dxf`, { savedAs: `laser-clean-5-files.zip` }));
    const fresh = done('f.dxf');
    expect(countUnsavedOutput([...saved, fresh])).toBe(1);
    expect(countUnsavedOutput(saved)).toBe(0);
    // Left out, failed, first processing pass or refused by the operation: nothing to warn about.
    const other = [
      done('g.dxf', { include: false }),
      done('h.dxf', { status: 'error' as const }),
      done('i.dxf', { status: 'processing' as const }),
      done('j.dxf', { status: 'warning' as const }),
    ];
    expect(countUnsavedOutput(other)).toBe(1);
    expect(countUnsavedOutput(other, (it) => it.fileName !== 'j.dxf')).toBe(0);
  });

  it.each(['queued', 'processing'] as const)('protects the previous result while %s without enabling Save', (status) => {
    const file = { ...createBatchItem(fileSrc('plate.svg')), status: 'warning' as const, result: { cuts: 2 } };
    const canSave = (item: { result?: { cuts: number } }) => Boolean(item.result?.cuts);
    const pending = { ...requeueBatchItem(file, true, canSave), status };
    expect(countUnsavedOutput([file], canSave)).toBe(1);
    expect(summarizeBatch([pending], canSave)).toMatchObject({ pending: 1, saveable: 0 });
    expect(countUnsavedOutput([pending], canSave)).toBe(1);
    expect(countUnsavedOutput([requeueBatchItem(pending, true, canSave)])).toBe(1);
    expect(countUnsavedOutput([
      requeueBatchItem(file, false, canSave),
      requeueBatchItem({ ...file, savedAs: 'plate.dxf' }, true, canSave),
      { ...pending, include: false },
      requeueBatchItem({ ...file, result: { cuts: 0 } }, true, canSave),
      { ...pending, status: 'error' },
    ], canSave)).toBe(0);
    expect(countUnsavedOutput([{ ...pending, status: 'ready' }], canSave)).toBe(1);
  });

  it('names the open drawing\'s file after the drawing, not after the list label (laser-keep-felt-01)', () => {
    const custom = createBatchItem({ kind: 'custom', label: 'Aktuel tegning — Tegning1', outputName: 'Tegning1.dxf', data: null });
    expect(custom.fileName).toBe('Aktuel tegning — Tegning1');
    const name = buildBatchOutputFileName(batchItemOutputName(custom), { mode: 'suffix', suffix: '_laser', ext: '.dxf' });
    expect(name).toBe('Tegning1_laser.dxf');
    // A file the user added keeps its own name; a custom source without an output name keeps the old behaviour.
    expect(batchItemOutputName(createBatchItem(fileSrc('plate.dxf')))).toBe('plate.dxf');
    expect(batchItemOutputName(createBatchItem({ kind: 'custom', label: 'drawing.dxf', data: null }))).toBe('drawing.dxf');
  });
});
