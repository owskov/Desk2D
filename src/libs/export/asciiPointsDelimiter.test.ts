import { describe, expect, it } from 'vitest';
import { parseAsciiPoints } from './asciiPoints';

// billede-placering-01: IMPORTPOINTS reads files with a less common delimiter, found or chosen.
describe('ASCII points with other delimiters', () => {
  it('finds a pipe delimiter by itself', () => {
    const r = parseAsciiPoints('ID|X|Y|Z\nP1|10|20|1.5\nP2|30|40|2\nP3|50|60|2.5');
    expect(r.detectedDelimiter).toBe('|');
    expect(r.points.map((p) => [p.id, p.x, p.y, p.z])).toEqual([
      ['P1', 10, 20, 1.5],
      ['P2', 30, 40, 2],
      ['P3', 50, 60, 2.5],
    ]);
  });

  it('reads decimal commas between pipes', () => {
    const r = parseAsciiPoints('P1|10,5|20,25\nP2|30|40');
    expect(r.detectedDelimiter).toBe('|');
    expect(r.points[0]).toMatchObject({ x: 10.5, y: 20.25 });
  });

  it('uses a chosen character such as a slash', () => {
    const r = parseAsciiPoints('10/20\n30/40', { delimiter: '/' });
    expect(r.detectedDelimiter).toBe('/');
    expect(r.points.map((p) => [p.x, p.y])).toEqual([[10, 20], [30, 40]]);
  });

  it('ignores a chosen character that is part of a number and says so', () => {
    const r = parseAsciiPoints('10,20\n30,40', { delimiter: '.' });
    expect(r.detectedDelimiter).toBe(',');
    expect(r.points).toHaveLength(2);
    expect(r.warnings.join(' ')).toMatch(/cannot be used as a delimiter/);
  });

  it('still prefers a semicolon over decimal commas', () => {
    const r = parseAsciiPoints('10,5;20\n30,5;40');
    expect(r.detectedDelimiter).toBe(';');
    expect(r.points[0].x).toBe(10.5);
  });
});
