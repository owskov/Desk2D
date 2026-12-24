// broek-indtastning-01: 6-3/4 typed as a length. Facit from the reference CAD console (synthetic drawing, every
// LUNITS setting): 6-3/4 = 6.75, 3/4 = 0.75, -6-3/4 = -6.75, 100-3/4 = 100.75, @1-1/2,2-1/4 = (+1.5, +2.25);
// only proper fractions after a whole number (6-5/4 and 6.5-3/4 are refused); 10-3 and 6+3/4 are refused there
// (no arithmetic), and a space ends the input. Desk2D keeps its arithmetic, so a metric drawing reads 100-3/4
// as 100 minus 3/4 and says so; an inch or foot drawing reads it as a fraction and says so.
import { describe, expect, it } from 'vitest';
import { parseCadInput, parseNumberExpr, withInputUnits } from './coords';
import { spaceSplitFraction } from './lengthFractions';

const base = { x: 100, y: 100 };
const inch = <T>(fn: () => T) => withInputUnits('in', fn);
const mm = <T>(fn: () => T) => withInputUnits('mm', fn);
const pointOf = (raw: string, units: 'in' | 'mm') => {
  const r = withInputUnits(units, () => parseCadInput(raw, base)).result;
  if (r.kind !== 'point') throw new Error(`${raw} is not a point: ${JSON.stringify(r)}`);
  return r.point;
};
const numberOf = (raw: string, units: 'in' | 'mm') => {
  const r = withInputUnits(units, () => parseCadInput(raw, base)).result;
  return r.kind === 'number' ? r.value : null;
};

describe('fractions in an inch drawing', () => {
  it('reads a whole number, a hyphen and a proper fraction as one length', () => {
    expect(numberOf('6-3/4', 'in')).toBeCloseTo(6.75, 12);
    expect(numberOf('+6-3/4', 'in')).toBeCloseTo(6.75, 12);
    expect(numberOf('0-3/4', 'in')).toBeCloseTo(0.75, 12);
    expect(numberOf('3/4', 'in')).toBeCloseTo(0.75, 12);
    expect(numberOf('-6-3/4', 'in')).toBeCloseTo(-6.75, 12);
    expect(numberOf('100-3/4', 'in')).toBeCloseTo(100.75, 12);
  });

  it('reads relative, polar and negative coordinates with fractions', () => {
    const polar = pointOf('@6-3/4<0', 'in');
    expect(polar.x).toBeCloseTo(106.75, 9);
    expect(polar.y).toBeCloseTo(100, 9);
    const rel = pointOf('@1-1/2,2-1/4', 'in');
    expect(rel.x).toBeCloseTo(101.5, 9);
    expect(rel.y).toBeCloseTo(102.25, 9);
    expect(pointOf('1-1/2,2-1/4', 'in')).toEqual({ x: 1.5, y: 2.25 });
    expect(pointOf('@-6-3/4,0', 'in').x).toBeCloseTo(93.25, 9);
    const diag = pointOf('@6-3/4<45', 'in');
    expect(diag.x).toBeCloseTo(100 + 6.75 * Math.SQRT1_2, 9);
    expect(pointOf('@1-1/2;2-1/4', 'in').y).toBeCloseTo(102.25, 9);
  });

  it('reads 6 3/4 written with a space as 6.75 when it arrives as one text (field at the cursor, paste)', () => {
    expect(numberOf('6 3/4', 'in')).toBeCloseTo(6.75, 12);
    expect(pointOf('@6 3/4<0', 'in').x).toBeCloseTo(106.75, 9);
    expect(pointOf('@1 1/2,2 1/4', 'in').y).toBeCloseTo(102.25, 9);
    // An improper fraction after a space has no meaning: refused, never a wrong number.
    expect(numberOf('6 5/4', 'in')).toBeNull();
  });

  it('keeps clear arithmetic: 10-3, 6+3/4, 27/4, parentheses, improper fractions, decimals and angles', () => {
    expect(numberOf('10-3', 'in')).toBe(7);
    expect(numberOf('6+3/4', 'in')).toBeCloseTo(6.75, 12);
    expect(numberOf('27/4', 'in')).toBeCloseTo(6.75, 12);
    expect(numberOf('(6)-3/4', 'in')).toBeCloseTo(5.25, 12);
    expect(numberOf('(6-3/4)*2', 'in')).toBeCloseTo(10.5, 12);
    expect(numberOf('6-5/4', 'in')).toBeCloseTo(4.75, 12);
    expect(numberOf('6.5-3/4', 'in')).toBeCloseTo(5.75, 12);
    expect(numberOf('2-1/2-1/4', 'in')).toBeCloseTo(1.25, 12);
    // Angles take degrees as before: 45-1/2 is 44.5 degrees.
    const p = pointOf('@10<45-1/2', 'in');
    expect(Math.atan2(p.y - 100, p.x - 100) * 180 / Math.PI).toBeCloseTo(44.5, 9);
  });

  it('says which number was used for each fraction', () => {
    const r = inch(() => parseCadInput('@1-1/2,2-1/4', base));
    expect(r.readings).toEqual([
      { raw: '1-1/2', as: 'fraction', value: 1.5 },
      { raw: '2-1/4', as: 'fraction', value: 2.25 },
    ]);
    expect(inch(() => parseNumberExpr('6 3/4')).readings).toEqual([{ raw: '6 3/4', as: 'fraction', value: 6.75 }]);
    // Same value both ways: nothing to say.
    expect(inch(() => parseNumberExpr('-6-3/4')).readings).toEqual([]);
    expect(inch(() => parseNumberExpr('10-3')).readings).toEqual([]);
    expect(inch(() => parseNumberExpr('6-5/4')).readings).toEqual([{ raw: '6-5/4', as: 'subtraction', value: 4.75 }]);
  });

  it('treats a foot drawing like an inch drawing', () => {
    expect(withInputUnits('ft', () => parseNumberExpr('6-3/4')).result).toBeCloseTo(6.75, 12);
  });
});

describe('the same text in a millimetre drawing', () => {
  it('keeps 100-3/4 as 100 minus 3/4 and reports it, so the number is never changed unseen', () => {
    const r = mm(() => parseCadInput('100-3/4', base));
    expect(r.result).toEqual({ kind: 'number', value: 99.25 });
    expect(r.readings).toEqual([{ raw: '100-3/4', as: 'subtraction', value: 99.25 }]);
    expect(pointOf('@6-3/4<0', 'mm').x).toBeCloseTo(105.25, 9);
    expect(pointOf('@1-1/2,2-1/4', 'mm')).toEqual({ x: 100.5, y: 101.75 });
  });

  it('reads 6 3/4 with a space as 6.75 (it has no other meaning) and says so', () => {
    const r = mm(() => parseNumberExpr('6 3/4'));
    expect(r.result).toBeCloseTo(6.75, 12);
    expect(r.readings).toEqual([{ raw: '6 3/4', as: 'fraction', value: 6.75 }]);
  });

  it('leaves clear arithmetic, decimal commas and points alone without a note', () => {
    for (const [raw, v] of [['10-3', 7], ['6+3/4', 6.75], ['27/4', 6.75], ['-6-3/4', -6.75], ['12,5', 12.5], ['-(2,5+1)', -3.5]] as const) {
      const r = mm(() => parseNumberExpr(raw));
      expect(r.result).toBeCloseTo(v, 12);
      expect(r.readings).toEqual([]);
    }
    expect(mm(() => parseCadInput('12,5')).result).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
  });

  it('scripts, LISP and tests without a drawing keep the old reading', () => {
    expect(parseNumberExpr('6-3/4')).toBeCloseTo(5.25, 12);
    expect(parseNumberExpr('100-3/4')).toBeCloseTo(99.25, 12);
  });
});

describe('a space typed between the whole number and the fraction', () => {
  it('finds 3/4 typed right after 6 and a space, and gives the right way to write it', () => {
    expect(spaceSplitFraction('6', '3/4', 'in')).toEqual({ whole: '6', rest: '3/4', suggestion: '6-3/4' });
    expect(spaceSplitFraction('@6', '3/4<0', 'in')).toEqual({ whole: '@6', rest: '3/4<0', suggestion: '@6-3/4<0' });
    expect(spaceSplitFraction('@1', '1/2,2-1/4', 'in')?.suggestion).toBe('@1-1/2,2-1/4');
    expect(spaceSplitFraction('6', '3/4', 'mm')?.suggestion).toBe('6+3/4');
  });

  it('leaves everything else alone', () => {
    expect(spaceSplitFraction('0,0', '3/4', 'in')).toBeNull(); // CIRCLE 0,0 then radius 3/4
    expect(spaceSplitFraction('6', '4', 'in')).toBeNull();
    expect(spaceSplitFraction('6.5', '3/4', 'in')).toBeNull();
    expect(spaceSplitFraction('6', '5/4', 'in')).toBeNull();
    expect(spaceSplitFraction('C', '3/4', 'in')).toBeNull();
    expect(spaceSplitFraction('6', '27/4', 'in')).toBeNull();
  });
});

describe('a negative whole number before the space', () => {
  it('suggests -6-3/4 in every unit, because -6+3/4 would be -5.25', () => {
    expect(spaceSplitFraction('-6', '3/4', 'mm')?.suggestion).toBe('-6-3/4');
    expect(spaceSplitFraction('@-6', '3/4,0', 'mm')?.suggestion).toBe('@-6-3/4,0');
    expect(spaceSplitFraction('-6', '3/4', 'in')?.suggestion).toBe('-6-3/4');
  });
});
