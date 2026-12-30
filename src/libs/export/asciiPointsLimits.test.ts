import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { importAsciiPointsToDocument, parseAsciiPoints } from './asciiPoints';

describe('point file limits', () => {
  const rows = '1,2\n'.repeat(1_000_000);
  it('reserves the extra line only for an actual header and ignores comments and empty lines', () => {
    const data = '\ufeff\r\n # survey\r// start\nY,X\r\n' + rows + '\n // end';
    const result = parseAsciiPoints(data);
    expect(result.points.length).toBe(1_000_000);
    expect(result.points.at(-1)).toMatchObject({ index: 1_000_000, x: 2, y: 1 });
    expect(result.skippedLines).toBe(1);
    expect(parseAsciiPoints(data + '\n3,4').limit).toBe('rows');
    expect(parseAsciiPoints('X,Y\n' + rows, { skipHeader: false }).limit).toBe('rows');
  }, 20_000);

  it('rejects the first extra data row without adding a partial drawing or layer', () => {
    const doc = createBlankDocument('Control');
    const over = rows + '3,4';
    const result = importAsciiPointsToDocument(doc, over);
    expect(result.doc).toBe(doc);
    expect(result.pointCount).toBe(0);
    expect(result.warnings[0]).toMatch(/1000000.*split/i);
    expect(parseAsciiPoints(over, { skipHeader: true, format: 'xy' }).points.at(-1))
      .toMatchObject({ index: 1_000_000, x: 3, y: 4 });
  }, 20_000);

  it('counts decoded UTF-16 units including comments, independent of the UTF-8 byte count', () => {
    const text = '1,2\n#' + 'ø'.repeat(20 * 1024 * 1024 - 5);
    expect(parseAsciiPoints(text).points.length).toBe(1);
    expect(parseAsciiPoints(text + 'x').limit).toBe('chars');
  });

  it('refuses oversized pre-parsed lists before creating points, labels or layers', () => {
    const doc = createBlankDocument('Control');
    const points = Array(750_001).fill({ index: 1, x: 10, y: 20 });
    const result = importAsciiPointsToDocument(doc, points, { mode: 'points-and-labels' });
    expect(result.doc).toBe(doc);
    expect(result.warnings[0]).toMatch(/750000.*without labels/i);
    expect(importAsciiPointsToDocument(doc, Array(1_000_001).fill(points[0])).doc).toBe(doc);
  });

  it('keeps physical line numbers and rejects a late ambiguous survey row', () => {
    const parsed = parseAsciiPoints('# start\r\n\r\n1,2\r// comment\n3,4\nP1,5,6,7');
    expect(parsed.points).toEqual([]);
    expect(parsed.warnings[0]).toMatch(/line 6\b/);
  });
});
