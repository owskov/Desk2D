import { describe, expect, it } from 'vitest';
import { nestPartRowLabel } from './nestPartRowLabel';

// User Test core-pladerest-01 R2: at 1366×768 a part from an open tab showed as
// "worksho / p-job-…" and "Scheibe #4 (90,0×90,0, 1 Loc…" was cut mid-word.
describe('nestPartRowLabel', () => {
  it('a part from another file shows its own name, the file on its own line', () => {
    expect(nestPartRowLabel({ shown: 'workshop-job-mm.dxf · BRACKET A', raw: 'workshop-job-mm.dxf · BRACKET A', custom: false, sourceName: 'workshop-job-mm.dxf' }))
      .toEqual({ name: 'BRACKET A', file: 'workshop-job-mm.dxf' });
  });
  it('a numbered part from another file reads "Part #3" in the UI language', () => {
    expect(nestPartRowLabel({ shown: 'brackets-inch.dxf #3', raw: 'brackets-inch.dxf #3', custom: false, sourceName: 'brackets-inch.dxf', partWord: 'Teil' }))
      .toEqual({ name: 'Teil #3', file: 'brackets-inch.dxf' });
  });
  it('a file with one part keeps the file name as the name', () => {
    expect(nestPartRowLabel({ shown: 'flange.dxf', raw: 'flange.dxf', custom: false, sourceName: 'flange.dxf' })).toEqual({ name: 'flange.dxf' });
  });
  it('a generated name drops the size ending, which stands on the line below', () => {
    expect(nestPartRowLabel({ shown: 'Scheibe #4 (90,0×90,0, 1 Loch)', raw: 'Disc #4 (90.0×90.0, 1H)', custom: false })).toEqual({ name: 'Scheibe #4' });
    expect(nestPartRowLabel({ shown: 'Part #1 (100.0×60.0)', raw: 'Part #1 (100.0×60.0)', custom: false })).toEqual({ name: 'Part #1' });
  });
  it('a name from the drawing text or the user is kept as written', () => {
    expect(nestPartRowLabel({ shown: 'FLANGE (100×50)', raw: 'FLANGE (100×50)', custom: false })).toEqual({ name: 'FLANGE (100×50)' });
    expect(nestPartRowLabel({ shown: 'Plate (2×3)', raw: 'Part #2 (2.0×3.0)', custom: true })).toEqual({ name: 'Plate (2×3)' });
  });
});
